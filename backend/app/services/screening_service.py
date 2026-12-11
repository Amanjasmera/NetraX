import ctypes
import gc
import json
import threading
import uuid
import cv2
import numpy as np
from pathlib import Path
from typing import Dict, Any, Optional
from sqlalchemy.orm import Session
from sqlalchemy import cast, String as SqlString, or_

from app.config import UPLOAD_DIR
from app.models import (
    Patient,
    Visit,
    RetinalScan,
    Screening,
    Prediction,
    Lesion,
    AuditLog,
    DoctorReview,
    ActiveLearningLog,
)
from app.core.iqa import ImageQualityAssessor
from app.core.phone_utils import normalize_e164_phone
from app.ml.clinical_llm import generate_clinical_summary, parse_stored_clinical_summary
from app.ml.conformal import predict_conformal
from app.ml.quality_gate import evaluate_quality_gate_detailed
from app.core.preprocessor import RetinalPreprocessor
from app.core.classifier import DiabeticRetinopathyClassifier, ModelStatus
from app.services.inference import RetinalInferencePipeline
from app.core.gradcam import generate_gradcam_visuals, align_crop_map_to_frame
from app.core.lesion_detector import MicrovasculatureLesionDetector
from app.core.triage import get_triage_info, get_iqa_rejection_triage
from app.core.report_generator import PDFReportGenerator


_INFERENCE_LOCK = threading.Lock()
MAX_INPUT_DIMENSION = int(__import__("os").environ.get("MAX_INPUT_IMAGE_DIM", "640"))


def resize_max_dimension(img_bgr: np.ndarray, max_dim: int = MAX_INPUT_DIMENSION) -> np.ndarray:
    """Cap incoming image dimensions to avoid multi-megapixel NumPy spikes on low-RAM hosts."""
    h, w = img_bgr.shape[:2]
    longest = max(h, w)
    if longest <= max_dim or longest == 0:
        return img_bgr
    scale = max_dim / float(longest)
    new_w = max(1, int(round(w * scale)))
    new_h = max(1, int(round(h * scale)))
    return cv2.resize(img_bgr, (new_w, new_h), interpolation=cv2.INTER_AREA)


def release_inference_memory() -> bool:
    """Trigger Python garbage collection and trim freed heap arenas on glibc/Linux."""
    gc.collect()
    try:
        libc = ctypes.CDLL("libc.so.6")
        if hasattr(libc, "malloc_trim"):
            libc.malloc_trim(0)
            return True
    except OSError:
        pass
    except Exception:
        pass
    return False


def _normalize_eye_code(eye_side: Optional[str]) -> str:
    raw = (eye_side or "OD").upper()
    if raw in ("LEFT", "OS", "L") or "LEFT" in raw or "(OS)" in raw:
        return "OS"
    return "OD"


def _resolve_or_create_visit(
    db: Session,
    patient_id: int,
    visit_id: Optional[int],
    uploaded_by_id: Optional[int],
) -> Visit:
    """Reuses matching patient visit when visit_id is passed, or opens a fresh clinic visit."""
    visit = None
    if visit_id is not None:
        visit = db.query(Visit).filter(Visit.id == int(visit_id), Visit.patient_id == patient_id).first()
    if visit is None:
        visit = Visit(
            patient_id=patient_id,
            technician_id=uploaded_by_id,
            priority_level="normal",
            status="pending_review",
        )
        db.add(visit)
        db.flush()
    return visit


def _compute_visit_priority(scans: list[RetinalScan]) -> str:
    if not scans:
        return "normal"
    effective_grades = [
        (
            s.doctor_override_grade
            if s.doctor_override_grade is not None
            else (s.predicted_grade if s.predicted_grade is not None else s.ai_icdr_grade)
        )
        for s in scans
    ]
    max_grade = max(effective_grades)
    if max_grade >= 3:
        return "high"
    if any(bool(s.is_uncertain or s.needs_doctor_review) for s in scans):
        return "uncertain"
    if max_grade == 2:
        return "moderate"
    return "normal"


class ScreeningService:
    def __init__(self):
        self.classifier = DiabeticRetinopathyClassifier()
        self.inference_pipeline = RetinalInferencePipeline(classifier=self.classifier)

    def process_screening(
        self,
        db: Session,
        image_bytes: bytes,
        patient_name: str,
        age: int,
        gender: str,
        eye_side: str = "RIGHT",
        diabetes_history: str = "Type 2 Diabetes",
        symptoms: Optional[str] = None,
        uploaded_by_id: Optional[int] = None,
        patient_phone: Optional[str] = None,
        patient_email: Optional[str] = None,
        patient_id: Optional[int] = None,
        visit_id: Optional[int] = None,
        address_or_village: Optional[str] = None,
        diabetes_years: Optional[float] = None,
        blood_sugar: Optional[str] = None,
        blood_pressure: Optional[str] = None,
        has_hypertension: bool = False,
        prior_eye_treatment: Optional[str] = None,
    ) -> Dict[str, Any]:
        try:
            return self._execute_screening_pipeline(
                db=db,
                image_bytes=image_bytes,
                patient_name=patient_name,
                age=age,
                gender=gender,
                eye_side=eye_side,
                diabetes_history=diabetes_history,
                symptoms=symptoms,
                uploaded_by_id=uploaded_by_id,
                patient_phone=patient_phone,
                patient_email=patient_email,
                patient_id=patient_id,
                visit_id=visit_id,
                address_or_village=address_or_village,
                diabetes_years=diabetes_years,
                blood_sugar=blood_sugar,
                blood_pressure=blood_pressure,
                has_hypertension=has_hypertension,
                prior_eye_treatment=prior_eye_treatment,
            )
        finally:
            release_inference_memory()

    def _execute_screening_pipeline(
        self,
        db: Session,
        image_bytes: bytes,
        patient_name: str,
        age: int,
        gender: str,
        eye_side: str = "RIGHT",
        diabetes_history: str = "Type 2 Diabetes",
        symptoms: Optional[str] = None,
        uploaded_by_id: Optional[int] = None,
        patient_phone: Optional[str] = None,
        patient_email: Optional[str] = None,
        patient_id: Optional[int] = None,
        visit_id: Optional[int] = None,
        address_or_village: Optional[str] = None,
        diabetes_years: Optional[float] = None,
        blood_sugar: Optional[str] = None,
        blood_pressure: Optional[str] = None,
        has_hypertension: bool = False,
        prior_eye_treatment: Optional[str] = None,
    ) -> Dict[str, Any]:
        screening_id = str(uuid.uuid4())

        # 1. Decode image bytes to OpenCV BGR and cap dimensions at 640px before heavy ops
        np_arr = np.frombuffer(image_bytes, np.uint8)
        img_bgr = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
        del np_arr
        if img_bgr is None:
            raise ValueError("Invalid image file format. Supported: JPG, PNG, TIFF.")
        img_bgr = resize_max_dimension(img_bgr, max_dim=MAX_INPUT_DIMENSION)

        # 2. Save raw image
        raw_filename = f"{screening_id}_raw.jpg"
        raw_path = UPLOAD_DIR / raw_filename
        cv2.imwrite(str(raw_path), img_bgr)

        # 3. Strict Pre-Inference Image Quality Gate (Masked Fundus OpenCV + HSV)
        iqa = evaluate_quality_gate_detailed(img_bgr)
        quality_status = iqa["status"]
        quality_score = float(iqa["score"])
        gate_reason = iqa["reason"]

        # 4. Resolve existing clinic Patient or create a new patient record in PostgreSQL
        clean_phone = normalize_e164_phone(patient_phone) if isinstance(patient_phone, str) else None
        clean_email = (patient_email.strip() or None) if isinstance(patient_email, str) else None
        patient = None
        if patient_id is not None:
            patient = db.query(Patient).filter(Patient.id == int(patient_id)).first()
            if patient:
                if patient_name and patient_name.strip():
                    patient.full_name = patient_name.strip()
                if age is not None:
                    patient.age = age
                if gender:
                    patient.gender = gender
                if clean_phone:
                    patient.phone = clean_phone
                if address_or_village and address_or_village.strip():
                    patient.address_or_village = address_or_village.strip()
                if diabetes_years is not None:
                    patient.diabetes_years = diabetes_years
                if blood_sugar and str(blood_sugar).strip():
                    patient.blood_sugar = str(blood_sugar).strip()
                if blood_pressure and blood_pressure.strip():
                    patient.blood_pressure = blood_pressure.strip()
                patient.has_hypertension = bool(has_hypertension or patient.has_hypertension)
                if symptoms and symptoms.strip():
                    patient.eye_symptoms = symptoms.strip()
                if prior_eye_treatment and prior_eye_treatment.strip():
                    patient.prior_eye_treatment = prior_eye_treatment.strip()
                if diabetes_history and diabetes_history != "Not specified":
                    patient.diabetes_history = diabetes_history

        if patient is None:
            patient = Patient(
                full_name=patient_name.strip() if patient_name else "Patient",
                age=age,
                gender=gender,
                phone=clean_phone,
                address_or_village=address_or_village.strip() if address_or_village else None,
                diabetes_years=diabetes_years,
                blood_sugar=str(blood_sugar).strip() if blood_sugar and str(blood_sugar).strip() else None,
                blood_pressure=blood_pressure.strip() if blood_pressure else None,
                has_hypertension=bool(has_hypertension),
                eye_symptoms=symptoms.strip() if symptoms else None,
                prior_eye_treatment=prior_eye_treatment.strip() if prior_eye_treatment else None,
                diabetes_history=diabetes_history,
            )
            db.add(patient)
        db.flush()

        prep_filename = f"{screening_id}_prep.jpg"
        prep_path = UPLOAD_DIR / prep_filename
        gradcam_filename = f"{screening_id}_gradcam.jpg"
        gradcam_path = UPLOAD_DIR / gradcam_filename
        mask_filename = f"{screening_id}_mask.png"
        mask_path = UPLOAD_DIR / mask_filename

        eye_code = _normalize_eye_code(eye_side)
        raw_url = f"/api/v1/files/{raw_filename}"
        normalized_eye = "Right Eye (OD)" if eye_code == "OD" else "Left Eye (OS)"

        # Strict Image Quality Gate BEFORE running PyTorch DR grading:
        # When status != "PASS", skip DL inference/Grad-CAM, set predicted_grade=None,
        # prediction_set=[], needs_doctor_review=False, and persist quality metrics cleanly.
        if quality_status != "PASS" or not iqa["passed"]:
            visit = _resolve_or_create_visit(db, patient.id, visit_id, uploaded_by_id)

            retinal_scan = RetinalScan(
                visit_id=visit.id,
                eye_side=eye_code,
                original_image_path=str(raw_path),
                gradcam_image_path=None,
                image_quality_ok=False,
                quality_status=quality_status,
                quality_score=quality_score,
                ai_icdr_grade=0,
                predicted_grade=None,
                prediction_set=[],
                uncertainty_score=0.0,
                is_uncertain=False,
                needs_doctor_review=False,
                llm_clinical_summary=None,
                recommended_action=iqa.get("recapture_instructions") or gate_reason,
            )
            db.add(retinal_scan)
            db.flush()

            visit.priority_level = _compute_visit_priority(list(visit.retinal_scans) + [retinal_scan])
            retake_triage = get_iqa_rejection_triage(
                error_codes=iqa.get("error_codes", []),
                feedback=gate_reason,
                recapture_instructions=iqa.get("recapture_instructions", gate_reason),
            )

            screening = Screening(
                record_id=screening_id,
                patient_id=patient.id,
                visit_id=visit.id,
                retinal_scan_id=retinal_scan.id,
                eye_side=normalized_eye,
                icdr_grade=0,
                stage_label=retake_triage["title_en"],
                model_confidence=0.0,
                entropy=0.0,
                epistemic_uncertainty=0.0,
                aleatoric_uncertainty=0.0,
                hard_exudates=0,
                soft_exudates=0,
                approval_status="IQA_RETAKE_REQUIRED",
                clinician_notes=None,
                uploaded_by_id=uploaded_by_id,
                patient_phone=clean_phone,
                patient_email=clean_email,
                review_requested=False,
                review_status="NOT_REQUESTED",
                raw_image_url=raw_url,
                heatmap_image_url=None,
                raw_image_path=str(raw_path),
                preprocessed_image_path=None,
                iqa_passed=False,
                iqa_error_codes=iqa.get("error_codes", []),
                blur_score=float(iqa["blur_score"]),
                illumination_score=float(iqa["illumination_score"]),
                contrast_score=float(iqa["contrast_score"]),
                fov_score=float(iqa.get("fov_score", 0.0)),
                iqa_feedback=gate_reason,
                recapture_instructions=iqa.get("recapture_instructions", gate_reason),
                predicted_grade=None,
                grade_name=retake_triage["title_en"],
                confidence=0.0,
                uncertainty_score=0.0,
                requires_manual_doctor_review=False,
                referral_urgency="RETAKE",
                status="IQA_RETAKE_REQUIRED",
                systemic_risk=retake_triage["systemic_risk"],
                next_screening_interval=retake_triage["next_interval"],
            )
            db.add(screening)
            db.flush()

            db.add(
                AuditLog(
                    screening_id=screening_id,
                    event_type="IQA_GATE_RETAKE",
                    details=f"Quality gate blocked DL inference ({quality_status}, score={quality_score:.4f}): {gate_reason}",
                )
            )
            db.commit()
            db.refresh(screening)
            return self.get_screening_dict(db, screening_id)

        # 5. IQA Passed: Proceed with Full AI Diagnostic Pipeline (serialized to bound peak RAM)
        display_bgr = None
        model_rgb_160 = None
        overlay_bgra = None
        combined_mask = None
        heatmap_rgb = None
        overlay_rgb = None
        overlay_bgr = None

        with _INFERENCE_LOCK:
            crop_bounds = RetinalPreprocessor.get_retina_crop_bounds(img_bgr)
            gradcam_target_dim = (int(img_bgr.shape[1]), int(img_bgr.shape[0]))
            raw_rgb_for_overlay = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)

            # High-res display preprocessing (512x512)
            display_bgr = RetinalPreprocessor.process_for_display(img_bgr, target_size=(512, 512))
            cv2.imwrite(str(prep_path), display_bgr)

            # 160x160 RGB preprocessing for trained model
            model_rgb_160 = RetinalPreprocessor.process_for_model(img_bgr, target_size=(160, 160))
            del img_bgr

            # Lesion Segmentation: Detect Suspected Lesion Candidates
            lesion_data, overlay_bgra, combined_mask = MicrovasculatureLesionDetector.detect_lesions(display_bgr)
            native_hw = (raw_rgb_for_overlay.shape[0], raw_rgb_for_overlay.shape[1])
            full_overlay_bgra = align_crop_map_to_frame(overlay_bgra, native_hw, crop_bounds=crop_bounds)
            full_lesion_mask = align_crop_map_to_frame(combined_mask, native_hw, crop_bounds=crop_bounds)
            cv2.imwrite(str(mask_path), full_overlay_bgra)
            del overlay_bgra, combined_mask, full_overlay_bgra

            # Deep Learning Classification with Bayesian MC Dropout Uncertainty Estimation
            prediction_result = self.inference_pipeline.run_inference(model_rgb_160, suspected_lesions=lesion_data)
            grade = prediction_result["predicted_grade"]

            heatmap_rgb = None
            overlay_rgb = None
            overlay_bgr = None
            # Grad-CAM Explainability aligned natively to the cropped retinal aperture over crisp raw fundus
            if self.classifier.model is not None and prediction_result["is_verified_checkpoint"]:
                heatmap_rgb, overlay_rgb = generate_gradcam_visuals(
                    self.classifier.model,
                    model_rgb_160,
                    target_dim=gradcam_target_dim,
                    class_idx=grade,
                    overlay_base_rgb=raw_rgb_for_overlay,
                    crop_bounds=crop_bounds,
                    lesion_map=full_lesion_mask,
                )
                overlay_bgr = cv2.cvtColor(overlay_rgb, cv2.COLOR_RGB2BGR)
                cv2.imwrite(str(gradcam_path), overlay_bgr)
            else:
                # Fallback overlay
                cv2.imwrite(str(gradcam_path), cv2.cvtColor(raw_rgb_for_overlay, cv2.COLOR_RGB2BGR))

            del display_bgr, model_rgb_160, raw_rgb_for_overlay, full_lesion_mask, heatmap_rgb, overlay_rgb, overlay_bgr

        # Clinical Triage Matrix
        triage = get_triage_info(grade)

        # Split Conformal Uncertainty Quantification & Safety Gate outputs from pipeline
        uncertainty_score = float(prediction_result["uncertainty_score"])
        prediction_set = [int(k) for k in prediction_result["prediction_set"]]
        needs_doctor_review = bool(prediction_result["needs_doctor_review"])
        requires_manual_doctor_review = bool(
            prediction_result.get("requires_manual_doctor_review", needs_doctor_review)
        )
        # Generate grounded clinical summary strictly from structured vision outputs (never pixels/PII)
        clinical_summary_obj = generate_clinical_summary(
            predicted_grade=grade,
            prediction_set=prediction_set,
            uncertainty_score=uncertainty_score,
            needs_doctor_review=needs_doctor_review,
            eye_side=eye_code,
            lesion_summary=lesion_data,
        )
        llm_clinical_summary = json.dumps(clinical_summary_obj, ensure_ascii=False)

        # Enforce clinical validation: if uncertainty exceeds safe threshold (entropy > 0.50),
        # prevent automated diagnosis from being finalized without doctor review.
        referral_urgency = triage["urgency"]
        if requires_manual_doctor_review:
            screening_status = "DOCTOR_REVIEW_REQUIRED"
            if referral_urgency == "ROUTINE":
                referral_urgency = "NON_URGENT"
        else:
            screening_status = "ANALYZED"

        # Persist Visit & RetinalScan in normalized PostgreSQL clinic tables
        prep_url = f"/api/v1/files/{prep_filename}"
        heatmap_url = f"/api/v1/files/{gradcam_filename}"
        approval_status = "MANUAL_REVIEW_REQUIRED" if requires_manual_doctor_review else "AUTO_APPROVED"

        visit = _resolve_or_create_visit(db, patient.id, visit_id, uploaded_by_id)

        retinal_scan = RetinalScan(
            visit_id=visit.id,
            eye_side=eye_code,
            original_image_path=str(raw_path),
            gradcam_image_path=str(gradcam_path),
            image_quality_ok=True,
            quality_status=quality_status,
            quality_score=quality_score,
            ai_icdr_grade=grade,
            predicted_grade=grade if quality_status == "PASS" else None,
            prediction_set=prediction_set,
            uncertainty_score=uncertainty_score,
            is_uncertain=requires_manual_doctor_review,
            needs_doctor_review=needs_doctor_review,
            llm_clinical_summary=llm_clinical_summary,
        )
        db.add(retinal_scan)
        db.flush()

        visit.priority_level = _compute_visit_priority(list(visit.retinal_scans) + [retinal_scan])
        visit.status = "pending_review"

        screening = Screening(
            record_id=screening_id,
            patient_id=patient.id,
            visit_id=visit.id,
            retinal_scan_id=retinal_scan.id,
            eye_side=normalized_eye,
            icdr_grade=grade,
            stage_label=prediction_result["grade_name"],
            model_confidence=float(prediction_result["confidence"]),
            entropy=float(prediction_result.get("entropy", 0.0)),
            epistemic_uncertainty=float(prediction_result.get("epistemic_uncertainty", 0.0)),
            aleatoric_uncertainty=float(prediction_result.get("aleatoric_uncertainty", 0.0)),
            hard_exudates=int(lesion_data.get("hard_exudate_count", 0)),
            soft_exudates=int(lesion_data.get("soft_exudate_count", 0)),
            approval_status=approval_status,
            clinician_notes=None,
            uploaded_by_id=uploaded_by_id,
            patient_phone=clean_phone,
            patient_email=clean_email,
            review_requested=True,
            review_status="PENDING_REVIEW",
            raw_image_url=raw_url,
            heatmap_image_url=heatmap_url,
            raw_image_path=str(raw_path),
            preprocessed_image_path=str(prep_path),
            iqa_passed=True,
            iqa_error_codes=[],
            blur_score=float(iqa["blur_score"]),
            illumination_score=float(iqa["illumination_score"]),
            contrast_score=float(iqa["contrast_score"]),
            fov_score=float(iqa.get("fov_score", 0.0)),
            iqa_feedback=iqa.get("feedback", ""),
            recapture_instructions=iqa.get("recapture_instructions", ""),
            predicted_grade=grade,
            grade_name=prediction_result["grade_name"],
            confidence=float(prediction_result["confidence"]),
            uncertainty_score=uncertainty_score,
            requires_manual_doctor_review=requires_manual_doctor_review,
            referral_urgency=referral_urgency,
            status=screening_status,
            systemic_risk=triage["systemic_risk"],
            next_screening_interval=triage["next_interval"]
        )
        db.add(screening)
        db.flush()

        prediction = Prediction(
            screening_id=screening_id,
            predicted_grade=grade,
            grade_name=prediction_result["grade_name"],
            confidence=prediction_result["confidence"],
            class_probabilities=prediction_result["class_probabilities"],
            entropy=prediction_result["entropy"],
            uncertainty_score=uncertainty_score,
            requires_manual_doctor_review=requires_manual_doctor_review,
            epistemic_uncertainty=prediction_result.get("epistemic_uncertainty", 0.0),
            aleatoric_uncertainty=prediction_result.get("aleatoric_uncertainty", 0.0),
            confidence_interval=prediction_result["confidence_interval"],
            inference_time_ms=prediction_result["inference_time_ms"],
            temperature=prediction_result["temperature"],
            gradcam_path=str(gradcam_path),
            model_status=prediction_result["model_status"],
            model_provenance=prediction_result["model_provenance"],
            is_verified_checkpoint=prediction_result["is_verified_checkpoint"]
        )
        db.add(prediction)

        lesion_record = Lesion(
            screening_id=screening_id,
            microaneurysm_count=lesion_data["microaneurysms"],
            hemorrhage_count=lesion_data["hemorrhages"],
            hard_exudate_count=lesion_data["hard_exudates"],
            soft_exudate_count=lesion_data["soft_exudates"],
            mask_url=f"/api/v1/files/{mask_filename}",
            mask_path=str(mask_path),
            classification_note=lesion_data["classification_note"],
            method=lesion_data["method"],
            is_verified_model=lesion_data["is_verified_model"]
        )
        db.add(lesion_record)

        safety_note = " [BAYESIAN ALERT: Entropy > 0.50 -> Auto-approval blocked, Doctor review mandated]" if requires_manual_doctor_review else " [Auto-Approved]"
        audit = AuditLog(
            screening_id=screening_id,
            event_type="SCREENING_COMPLETE",
            details=f"Analyzed in {prediction_result['inference_time_ms']}ms: Grade {grade} ({prediction_result['grade_name']}). Uncertainty: {uncertainty_score:.4f}{safety_note}."
        )
        db.add(audit)

        db.commit()
        db.refresh(screening)

        # Build full screening payload (including Grad-CAM, lesion mask, conformal set & summary)
        # and generate the clinic PDF report on disk.
        screening_payload = self.get_screening_dict(db, screening_id)
        PDFReportGenerator.generate_report(screening_payload, db=db)

        return screening_payload

    @staticmethod
    def get_screening_dict(db: Session, screening_id: str) -> Optional[Dict[str, Any]]:
        screening = db.query(Screening).filter(
            or_(
                Screening.record_id == str(screening_id),
                cast(Screening.id, SqlString) == str(screening_id)
            )
        ).first()
        if not screening:
            return None

        p = screening.patient
        pred = screening.prediction
        lesions = screening.lesion
        doctor = screening.doctor_review
        scan = screening.retinal_scan
        visit = screening.visit

        # Resolve clinical triage & risk
        if not screening.iqa_passed:
            triage = get_iqa_rejection_triage(
                error_codes=screening.iqa_error_codes or [],
                feedback=screening.iqa_feedback or "",
                recapture_instructions=screening.recapture_instructions or ""
            )
        else:
            override_grade = scan.doctor_override_grade if scan and scan.doctor_override_grade is not None else None
            current_grade = (
                override_grade
                if override_grade is not None
                else (doctor.confirmed_grade if doctor else (screening.predicted_grade if screening.predicted_grade is not None else (screening.icdr_grade or 0)))
            )
            triage = get_triage_info(current_grade)

        systemic_risk = screening.systemic_risk or triage["systemic_risk"]
        next_screening_interval = screening.next_screening_interval or triage["next_interval"]

        record_uuid = screening.record_id or str(screening.id)

        return {
            "id": record_uuid,
            "record_id": record_uuid,
            "patient_id": p.id if p else None,
            "visit_id": screening.visit_id or (visit.id if visit else None),
            "scan_id": screening.retinal_scan_id or (scan.id if scan else None),
            "priority_level": visit.priority_level if visit else None,
            "next_followup_date": visit.next_followup_date.isoformat() if visit and visit.next_followup_date else None,
            "recommended_action": scan.recommended_action if scan else None,
            "doctor_override_grade": scan.doctor_override_grade if scan else None,
            "is_uncertain": bool(scan.is_uncertain) if scan else bool(screening.requires_manual_doctor_review),
            "quality_status": scan.quality_status if scan and scan.quality_status else ("PASS" if screening.iqa_passed else "RETAKE_BLUR"),
            "quality_score": float(scan.quality_score) if scan and scan.quality_score is not None else (1.0 if screening.iqa_passed else 0.0),
            "predicted_grade": scan.predicted_grade if scan else (screening.predicted_grade if screening.predicted_grade is not None else screening.icdr_grade),
            "prediction_set": list(scan.prediction_set) if scan and scan.prediction_set is not None else ([screening.icdr_grade] if screening.iqa_passed and screening.icdr_grade is not None else []),
            "needs_doctor_review": bool(scan.needs_doctor_review) if scan else bool(screening.requires_manual_doctor_review),
            "llm_clinical_summary": scan.llm_clinical_summary if scan else None,
            "clinical_summary": parse_stored_clinical_summary(scan.llm_clinical_summary) if scan else None,
            "patient": {
                "id": p.id,
                "patient_code": p.patient_code,
                "name": p.full_name,
                "full_name": p.full_name,
                "age": p.age,
                "gender": p.gender,
                "phone": p.phone,
                "address_or_village": p.address_or_village,
                "diabetes_years": p.diabetes_years,
                "blood_sugar": p.blood_sugar,
                "blood_pressure": p.blood_pressure,
                "has_hypertension": bool(p.has_hypertension),
                "eye_symptoms": p.eye_symptoms,
                "prior_eye_treatment": p.prior_eye_treatment,
                "diabetes_history": p.diabetes_history,
                "symptoms": p.eye_symptoms,
                "created_at": p.created_at.isoformat() if p.created_at else None
            } if p else None,
            "eye_side": screening.eye_side,
            "icdr_grade": screening.icdr_grade if screening.icdr_grade is not None else (pred.predicted_grade if pred else 0),
            "stage_label": screening.stage_label or (pred.grade_name if pred else "No DR"),
            "model_confidence": screening.model_confidence if screening.model_confidence is not None else (pred.confidence if pred else 0.0),
            "entropy": screening.entropy if screening.entropy is not None else (pred.entropy if pred else 0.0),
            "epistemic_uncertainty": screening.epistemic_uncertainty if screening.epistemic_uncertainty is not None else 0.0,
            "aleatoric_uncertainty": screening.aleatoric_uncertainty if screening.aleatoric_uncertainty is not None else 0.0,
            "hard_exudates": screening.hard_exudates if screening.hard_exudates is not None else (lesions.hard_exudate_count if lesions else 0),
            "soft_exudates": screening.soft_exudates if screening.soft_exudates is not None else (lesions.soft_exudate_count if lesions else 0),
            "approval_status": screening.approval_status or ("CLINICIAN_SIGNED_OFF" if doctor else "AUTO_APPROVED"),
            "clinician_notes": screening.clinician_notes or (doctor.clinical_notes if doctor else None),
            "raw_image_path": screening.raw_image_path,
            "preprocessed_image_path": screening.preprocessed_image_path,
            "raw_image_url": screening.raw_image_url or (f"/api/v1/files/{Path(screening.raw_image_path).name}" if screening.raw_image_path else None),
            "preprocessed_image_url": f"/api/v1/files/{Path(screening.preprocessed_image_path).name}" if screening.preprocessed_image_path else None,
            "heatmap_image_url": screening.heatmap_image_url or (f"/api/v1/files/{Path(pred.gradcam_path).name}" if pred and pred.gradcam_path else None),
            "iqa": {
                "status": scan.quality_status if scan and scan.quality_status else ("PASS" if screening.iqa_passed else "RETAKE_BLUR"),
                "score": float(scan.quality_score) if scan and scan.quality_score is not None else (1.0 if screening.iqa_passed else 0.0),
                "reason": screening.iqa_feedback or "",
                "passed": screening.iqa_passed,
                "error_codes": screening.iqa_error_codes or [],
                "blur_score": screening.blur_score,
                "illumination_score": screening.illumination_score,
                "contrast_score": screening.contrast_score,
                "fov_score": screening.fov_score,
                "feedback": screening.iqa_feedback,
                "recapture_instructions": screening.recapture_instructions
            },
            "prediction": {
                "predicted_grade": pred.predicted_grade if pred else (screening.predicted_grade if screening.predicted_grade is not None else 0),
                "grade_name": pred.grade_name if pred else (screening.grade_name or "N/A"),
                "confidence": pred.confidence if pred else (screening.confidence or 0.0),
                "confidence_pct": round(
                    min(
                        max(
                            (float(pred.confidence if pred else (screening.confidence or 0.0)) * 100.0)
                            if float(pred.confidence if pred else (screening.confidence or 0.0)) <= 1.0
                            else float(pred.confidence if pred else (screening.confidence or 0.0)),
                            0.0,
                        ),
                        100.0,
                    ),
                    1,
                ),
                "class_probabilities": pred.class_probabilities if pred else {},
                "entropy": pred.entropy if pred else 0.0,
                "uncertainty_score": round(pred.uncertainty_score, 4) if pred and hasattr(pred, "uncertainty_score") and pred.uncertainty_score is not None else (round(pred.entropy, 4) if pred else 0.0),
                "uncertainty_pct": round(
                    min(
                        max(
                            float(
                                pred.uncertainty_score
                                if pred and hasattr(pred, "uncertainty_score") and pred.uncertainty_score is not None
                                else (pred.entropy if pred else 0.0)
                            )
                            * 100.0,
                            0.0,
                        ),
                        100.0,
                    ),
                    1,
                ),
                "prediction_set": (
                    list(scan.prediction_set)
                    if scan and scan.prediction_set is not None
                    else (
                        predict_conformal(pred.class_probabilities)["prediction_set"]
                        if pred and pred.class_probabilities
                        else [int(pred.predicted_grade if pred else 0)]
                    )
                ),
                "requires_manual_doctor_review": bool(pred.requires_manual_doctor_review) if pred and hasattr(pred, "requires_manual_doctor_review") else False,
                "needs_doctor_review": bool(scan.needs_doctor_review) if scan else bool(pred.requires_manual_doctor_review if pred else False),
                "epistemic_uncertainty": round(pred.epistemic_uncertainty, 4) if pred and hasattr(pred, "epistemic_uncertainty") and pred.epistemic_uncertainty is not None else 0.0,
                "aleatoric_uncertainty": round(pred.aleatoric_uncertainty, 4) if pred and hasattr(pred, "aleatoric_uncertainty") and pred.aleatoric_uncertainty is not None else 0.0,
                "confidence_interval": pred.confidence_interval if pred else None,
                "inference_time_ms": pred.inference_time_ms if pred else 0.0,
                "temperature": pred.temperature if pred else 1.0,
                "gradcam_path": pred.gradcam_path if pred else None,
                "gradcam_url": f"/api/v1/files/{Path(pred.gradcam_path).name}" if pred and pred.gradcam_path else None,
                "model_status": pred.model_status if pred else "MODEL_UNAVAILABLE",
                "model_provenance": pred.model_provenance if pred else "EfficientNet-B0 (APTOS 2019 / Indore Hub v2)",
                "is_verified_checkpoint": pred.is_verified_checkpoint if pred else False
            } if pred else None,
            "lesions": {
                "microaneurysm_count": lesions.microaneurysm_count if lesions else 0,
                "hemorrhage_count": lesions.hemorrhage_count if lesions else 0,
                "hard_exudate_count": lesions.hard_exudate_count if lesions else 0,
                "soft_exudate_count": lesions.soft_exudate_count if lesions else 0,
                "mask_path": lesions.mask_path if lesions else None,
                "mask_url": lesions.mask_url or (f"/api/v1/files/{Path(lesions.mask_path).name}" if lesions and lesions.mask_path else None),
                "classification_note": lesions.classification_note if lesions else "Suspected lesion candidates",
                "method": lesions.method if lesions else "OPENCV_MORPHOLOGICAL_FALLBACK",
                "is_verified_model": lesions.is_verified_model if lesions else False
            } if lesions else None,
            "doctor_review": {
                "id": doctor.id,
                "doctor_name": doctor.doctor_name,
                "doctor_license": doctor.doctor_license,
                "confirmed_grade": doctor.confirmed_grade,
                "was_overridden": doctor.was_overridden,
                "referral_recommendation": doctor.referral_recommendation,
                "clinical_notes": doctor.clinical_notes,
                "reviewed_at": doctor.reviewed_at.isoformat()
            } if doctor else None,
            "referral_urgency": screening.referral_urgency,
            "status": screening.status,
            "confidence_pct": round(
                min(
                    max(
                        (float(pred.confidence if pred else (screening.confidence or 0.0)) * 100.0)
                        if float(pred.confidence if pred else (screening.confidence or 0.0)) <= 1.0
                        else float(pred.confidence if pred else (screening.confidence or 0.0)),
                        0.0,
                    ),
                    100.0,
                ),
                1,
            ),
            "uncertainty_score": round(screening.uncertainty_score, 4) if hasattr(screening, "uncertainty_score") and screening.uncertainty_score is not None else 0.0,
            "uncertainty_pct": round(
                min(
                    max(
                        float(screening.uncertainty_score if hasattr(screening, "uncertainty_score") and screening.uncertainty_score is not None else 0.0)
                        * 100.0,
                        0.0,
                    ),
                    100.0,
                ),
                1,
            ),
            "requires_manual_doctor_review": bool(screening.requires_manual_doctor_review) if hasattr(screening, "requires_manual_doctor_review") else False,
            "created_at": screening.created_at.isoformat(),
            "report_pdf_url": f"/api/v1/screenings/{record_uuid}/report.pdf",
            "systemic_risk": systemic_risk,
            "next_screening_interval": next_screening_interval,
            "uploaded_by_id": screening.uploaded_by_id,
            "reviewed_by_doctor_id": screening.reviewed_by_doctor_id,
            "reviewed_by_doctor_name": (
                (screening.reviewed_by_doctor.full_name or screening.reviewed_by_doctor.username)
                if getattr(screening, "reviewed_by_doctor", None)
                else (
                    (scan.doctor.full_name or scan.doctor.username)
                    if scan and getattr(scan, "doctor", None)
                    else (doctor.doctor_name if doctor else None)
                )
            ),
            "doctor_license": (
                getattr(screening.reviewed_by_doctor, "license_id", None)
                if getattr(screening, "reviewed_by_doctor", None)
                else (
                    getattr(scan.doctor, "license_id", None)
                    if scan and getattr(scan, "doctor", None)
                    else (doctor.doctor_license if doctor else None)
                )
            ),
            "doctor_signature_data": (
                getattr(screening.reviewed_by_doctor, "signature_data", None)
                if getattr(screening, "reviewed_by_doctor", None)
                else (
                    getattr(scan.doctor, "signature_data", None)
                    if scan and getattr(scan, "doctor", None)
                    else None
                )
            ),
            "patient_phone": getattr(screening, "patient_phone", None),
            "patient_email": getattr(screening, "patient_email", None),
            "review_requested": bool(getattr(screening, "review_requested", False)),
            "review_status": getattr(screening, "review_status", "NOT_REQUESTED") or "NOT_REQUESTED",
            "doctor_suggestion": getattr(screening, "doctor_suggestion", None) or (doctor.clinical_notes if doctor else None),
            "doctor_contact_info": getattr(screening, "doctor_contact_info", None),
            "reviewed_at": screening.reviewed_at.isoformat() if getattr(screening, "reviewed_at", None) else (doctor.reviewed_at.isoformat() if doctor and doctor.reviewed_at else None),
            "doctor_final_grade": getattr(screening, "doctor_final_grade", None) if getattr(screening, "doctor_final_grade", None) is not None else (doctor.confirmed_grade if doctor else None),
            "ai_overridden": bool(getattr(screening, "ai_overridden", False)) or (doctor.was_overridden if doctor else False),
            "bilingual_explanation": {
                "en": triage.get("patient_explanation_en", ""),
                "hi": triage.get("patient_explanation_hi", "")
            }
        }
