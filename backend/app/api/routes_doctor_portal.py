"""
Doctor Portal API Router
Provides dedicated endpoints for verified ophthalmologists/clinicians:
- Doctor KPI Summary Statistics (GET /api/doctor/stats)
- Review Queue with filtering (GET /api/doctor/queue)
- Clinical Review, Advice & Contact Sign-Off (PATCH /api/doctor/screenings/{record_id}/review)
Strictly guarded by RBAC: 401 Unauthorized if unauthenticated, 403 Forbidden if not doctor.
"""

from datetime import datetime
import uuid
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status, UploadFile, File, Form, Header
from starlette.concurrency import run_in_threadpool
from sqlalchemy.orm import Session
from sqlalchemy import or_, and_, not_, desc, case, cast, func, String as SqlString

from app.database import get_db
from app.ml.clinical_llm import parse_stored_clinical_summary
from app.models import Screening, Patient, Visit, RetinalScan, DoctorReview, User, ClinicDevice
from app.core.auth import require_doctor, get_optional_current_user
from app.core.phone_utils import create_public_report_token
from app.core.signature_utils import (
    generate_fallback_signature_data_uri,
    validate_signature_data_uri,
)
from app.models import DoctorSignatureUpdatePayload, UserResponse
from app.schemas import (
    DoctorStatsResponse,
    DoctorQueueItem,
    DoctorQueuePatient,
    DoctorQueueScanItem,
    DoctorReviewActionPayload,
    ClinicDeviceCreate,
    ClinicDeviceResponse
)
from app.services.screening_service import ScreeningService

router = APIRouter(prefix="/doctor", tags=["Doctor Portal"])
service = ScreeningService()


def _normalize_file_url(path_str: Optional[str]) -> Optional[str]:
    if not path_str:
        return None
    from pathlib import Path
    return f"/api/v1/files/{Path(path_str).name}"


def _derive_priority_level(screening: Screening, visit: Optional[Visit], scan: Optional[RetinalScan]) -> str:
    if visit and visit.priority_level:
        return visit.priority_level
    grade_val = (
        scan.ai_icdr_grade
        if scan is not None
        else (screening.icdr_grade if screening.icdr_grade is not None else (screening.predicted_grade or 0))
    )
    uncertain = bool(scan.is_uncertain or scan.needs_doctor_review) if scan is not None else bool(screening.requires_manual_doctor_review)
    if grade_val >= 3:
        return "high"
    if uncertain:
        return "uncertain"
    if grade_val == 2:
        return "moderate"
    return "normal"


def _completed_screening_expr():
    """
    Canonical mutually exclusive predicate classifying Completed Reviews.
    Uses COALESCE so SQL NULL comparisons evaluate deterministically and
    Pending Reviews + Completed Reviews == Total Screenings is strictly preserved.
    """
    return or_(
        func.coalesce(Screening.approval_status, "") == "CLINICIAN_SIGNED_OFF",
        func.coalesce(Screening.status, "") == "Doctor Verified",
        and_(
            func.coalesce(Screening.review_status, "").in_(["REVIEWED", "URGENT_FOLLOWUP"]),
            func.coalesce(Screening.approval_status, "") != "RETAKE_REQUESTED",
        ),
    )


def _high_risk_screening_expr():
    """Stage 3-4 severe/proliferative classifications."""
    return func.coalesce(Screening.icdr_grade, Screening.predicted_grade, 0) >= 3


@router.get("/stats", response_model=DoctorStatsResponse, summary="Doctor Portal KPI Statistics")
def get_doctor_portal_stats(
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db)
):
    """
    Returns deduplicated KPI metrics computed from live Screening rows:
    - Pending Reviews + Completed Reviews === Total Screenings
    - Urgent / High-Risk Cases (Stage 3-4)
    """
    completed_expr = _completed_screening_expr()
    count_q = db.query(func.count(func.distinct(Screening.id)))

    total_screenings = count_q.scalar() or 0
    completed_reviews = count_q.filter(completed_expr).scalar() or 0
    pending_reviews = count_q.filter(not_(completed_expr)).scalar() or 0
    high_risk_cases = count_q.filter(_high_risk_screening_expr()).scalar() or 0

    return DoctorStatsResponse(
        pending_reviews=pending_reviews,
        high_risk_cases=high_risk_cases,
        completed_reviews=completed_reviews,
        total_screenings=total_screenings
    )


def _to_confidence_pct(val: Optional[float]) -> float:
    if val is None:
        return 0.0
    v = float(val)
    if v <= 0.0:
        return 0.0
    pct = v * 100.0 if v <= 1.0 else v
    return round(min(max(pct, 0.0), 100.0), 1)


def _to_uncertainty_pct(val: Optional[float]) -> float:
    if val is None:
        return 0.0
    v = float(val)
    pct = v * 100.0 if v <= 1.0 else v
    return round(min(max(pct, 0.0), 100.0), 1)


@router.get("/queue", response_model=List[DoctorQueueItem], summary="Doctor Review Queue")
def get_doctor_review_queue(
    status_filter: Optional[str] = Query(None, alias="status", description="Filter: PENDING_REVIEW, HIGH_RISK, REVIEWED, ALL"),
    icdr_grade: Optional[int] = Query(None, ge=0, le=4, description="Filter by ICDR Grade 0-4"),
    search: Optional[str] = Query(None, description="Search by patient name, phone, email, or record ID"),
    limit: int = Query(100, ge=1, le=500),
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db)
):
    """
    Returns list of screening cases for clinician review.
    Uses the exact same mutually exclusive status predicates as /stats.
    """
    completed_expr = _completed_screening_expr()
    query = (
        db.query(Screening)
        .join(Patient, Screening.patient_id == Patient.id, isouter=True)
        .outerjoin(Visit, Screening.visit_id == Visit.id)
        .outerjoin(RetinalScan, Screening.retinal_scan_id == RetinalScan.id)
    )

    if status_filter:
        normalized_status = status_filter.upper()
        if normalized_status == "PENDING_REVIEW":
            query = query.filter(not_(completed_expr))
        elif normalized_status == "HIGH_RISK":
            query = query.filter(_high_risk_screening_expr())
        elif normalized_status == "REVIEWED":
            query = query.filter(completed_expr)

    if icdr_grade is not None:
        query = query.filter(
            or_(
                Screening.icdr_grade == icdr_grade,
                Screening.predicted_grade == icdr_grade
            )
        )

    if search:
        search_term = f"%{search}%"
        query = query.filter(
            or_(
                Patient.full_name.ilike(search_term),
                Patient.patient_code.ilike(search_term),
                Patient.phone.ilike(search_term),
                Patient.address_or_village.ilike(search_term),
                Screening.patient_phone.ilike(search_term),
                Screening.patient_email.ilike(search_term),
                Screening.record_id.ilike(search_term)
            )
        )

    # Sort strictly by clinical urgency & review state:
    # 1. Pending High Risk (Grade 3-4)
    # 2. Pending Low Confidence / Uncertain (needs_doctor_review)
    # 3. Pending Routine (Grade 0-2)
    # 4. Verified / Completed cases
    is_uncertain_expr = or_(
        func.coalesce(Screening.requires_manual_doctor_review, False) == True,
        func.coalesce(RetinalScan.is_uncertain, False) == True,
        func.coalesce(RetinalScan.needs_doctor_review, False) == True,
        func.coalesce(Visit.priority_level, "") == "uncertain",
    )
    is_high_risk_expr = or_(
        func.coalesce(Screening.icdr_grade, Screening.predicted_grade, 0) >= 3,
        func.coalesce(Visit.priority_level, "") == "high",
    )
    priority_rank_expr = case(
        (and_(not_(completed_expr), is_high_risk_expr), 1),
        (and_(not_(completed_expr), is_uncertain_expr), 2),
        (not_(completed_expr), 3),
        else_=4,
    )

    screenings = query.order_by(
        priority_rank_expr.asc(),
        desc(func.coalesce(Screening.icdr_grade, Screening.predicted_grade, 0)),
        desc(Screening.created_at)
    ).limit(limit).all()

    items = []
    for s in screenings:
        p = s.patient
        visit = s.visit
        scan = s.retinal_scan
        doctor = s.doctor_review
        rec_id = s.record_id or str(s.id)
        pat_name = p.full_name if p else "Unnamed Patient"

        grade_val = s.icdr_grade if s.icdr_grade is not None else (s.predicted_grade if s.predicted_grade is not None else 0)
        stage_str = s.stage_label or s.grade_name or "No DR"
        conf_val = s.model_confidence if s.model_confidence is not None else (s.confidence or 0.0)
        conf_pct_val = _to_confidence_pct(conf_val)
        uncert_score_val = float(scan.uncertainty_score) if (scan and scan.uncertainty_score is not None) else float(s.uncertainty_score or 0.0)
        uncert_pct_val = _to_uncertainty_pct(uncert_score_val)

        raw_url = s.raw_image_url or _normalize_file_url(s.raw_image_path)
        heatmap_url = s.heatmap_image_url or (_normalize_file_url(scan.gradcam_image_path) if scan else None)
        primary_lesion_obj = s.lesion
        lesion_mask_url = (
            (primary_lesion_obj.mask_url or _normalize_file_url(primary_lesion_obj.mask_path))
            if primary_lesion_obj
            else None
        )

        doc_name = None
        if s.reviewed_by_doctor:
            doc_name = s.reviewed_by_doctor.full_name or s.reviewed_by_doctor.username
        elif scan and scan.doctor:
            doc_name = scan.doctor.full_name or scan.doctor.username
        elif doctor:
            doc_name = doctor.doctor_name

        is_row_completed = (
            (visit is not None and visit.status == "verified" and scan is not None and scan.verified_at is not None)
            or (s.approval_status or "") == "CLINICIAN_SIGNED_OFF"
            or (s.status or "") == "Doctor Verified"
            or (
                (s.review_status or "") in ("REVIEWED", "URGENT_FOLLOWUP")
                and (s.approval_status or "") != "RETAKE_REQUESTED"
            )
        )
        effective_review_status = (
            s.review_status
            if (is_row_completed and s.review_status in ("REVIEWED", "URGENT_FOLLOWUP"))
            else ("REVIEWED" if is_row_completed else "PENDING_REVIEW")
        )

        sibling_scans: List[DoctorQueueScanItem] = []
        if visit and visit.retinal_scans:
            for sc in sorted(visit.retinal_scans, key=lambda x: (0 if x.eye_side == "OD" else 1, x.id)):
                sc_screening = sc.screening
                sc_conf_raw = (
                    (sc_screening.model_confidence if sc_screening.model_confidence is not None else sc_screening.confidence)
                    if sc_screening
                    else (conf_val if scan and sc.id == scan.id else 0.0)
                ) or 0.0
                sc_lesion = sc_screening.lesion if sc_screening else (primary_lesion_obj if scan and sc.id == scan.id else None)
                sc_mask_url = (
                    (sc_lesion.mask_url or _normalize_file_url(sc_lesion.mask_path))
                    if sc_lesion
                    else None
                )
                sibling_scans.append(DoctorQueueScanItem(
                    scan_id=sc.id,
                    visit_id=sc.visit_id,
                    eye_side=sc.eye_side,
                    original_image_url=_normalize_file_url(sc.original_image_path),
                    gradcam_image_url=_normalize_file_url(sc.gradcam_image_path),
                    lesion_mask_url=sc_mask_url,
                    image_quality_ok=bool(sc.image_quality_ok),
                    quality_status=sc.quality_status or ("PASS" if sc.image_quality_ok else "RETAKE_BLUR"),
                    quality_score=float(sc.quality_score) if sc.quality_score is not None else (1.0 if sc.image_quality_ok else 0.0),
                    ai_icdr_grade=sc.ai_icdr_grade,
                    predicted_grade=sc.predicted_grade if sc.predicted_grade is not None else (sc.ai_icdr_grade if sc.image_quality_ok else None),
                    prediction_set=list(sc.prediction_set) if sc.prediction_set is not None else ([sc.ai_icdr_grade] if sc.image_quality_ok else []),
                    confidence=float(sc_conf_raw),
                    confidence_pct=_to_confidence_pct(sc_conf_raw),
                    uncertainty_score=sc.uncertainty_score,
                    uncertainty_pct=_to_uncertainty_pct(sc.uncertainty_score),
                    is_uncertain=bool(sc.is_uncertain),
                    needs_doctor_review=bool(sc.needs_doctor_review) if sc.needs_doctor_review is not None else bool(sc.is_uncertain),
                    llm_clinical_summary=sc.llm_clinical_summary,
                    clinical_summary=parse_stored_clinical_summary(sc.llm_clinical_summary),
                    doctor_id=sc.doctor_id,
                    doctor_override_grade=sc.doctor_override_grade,
                    doctor_notes=sc.doctor_notes,
                    recommended_action=sc.recommended_action,
                    verified_at=sc.verified_at.isoformat() if sc.verified_at else None,
                    screening_record_id=sc.screening.record_id if sc.screening else None,
                ))

        priority_val = _derive_priority_level(s, visit, scan)

        items.append(DoctorQueueItem(
            id=rec_id,
            record_id=rec_id,
            visit_id=visit.id if visit else s.visit_id,
            scan_id=scan.id if scan else s.retinal_scan_id,
            priority_level=priority_val,
            visit_status=visit.status if visit else ("verified" if is_row_completed else "pending_review"),
            next_followup_date=visit.next_followup_date.isoformat() if visit and visit.next_followup_date else None,
            recommended_action=scan.recommended_action if scan else (doctor.referral_recommendation if doctor else None),
            is_uncertain=bool(scan.is_uncertain) if scan else bool(s.requires_manual_doctor_review),
            quality_status=(scan.quality_status if scan and scan.quality_status else ("PASS" if s.iqa_passed else "RETAKE_BLUR")),
            quality_score=float(scan.quality_score) if scan and scan.quality_score is not None else 1.0,
            predicted_grade=(scan.predicted_grade if scan else (s.predicted_grade if s.predicted_grade is not None else grade_val)),
            prediction_set=list(scan.prediction_set) if scan and scan.prediction_set is not None else ([grade_val] if grade_val is not None else []),
            needs_doctor_review=bool(scan.needs_doctor_review) if scan and scan.needs_doctor_review is not None else bool(s.requires_manual_doctor_review),
            llm_clinical_summary=scan.llm_clinical_summary if scan else None,
            clinical_summary=parse_stored_clinical_summary(scan.llm_clinical_summary) if scan else None,
            patient=DoctorQueuePatient(
                id=p.id if p else None,
                patient_code=p.patient_code if p else None,
                name=pat_name,
                age=p.age if p else None,
                gender=p.gender if p else None,
                phone=s.patient_phone or (p.phone if p else None),
                email=s.patient_email,
                address_or_village=p.address_or_village if p else None,
                diabetes_years=p.diabetes_years if p else None,
                blood_sugar=p.blood_sugar if p else None,
                blood_pressure=p.blood_pressure if p else None,
                has_hypertension=bool(p.has_hypertension) if p else False,
                eye_symptoms=p.eye_symptoms if p else None,
                prior_eye_treatment=p.prior_eye_treatment if p else None,
                diabetes_history=(p.diabetes_history if p and p.diabetes_history else "Not specified"),
                symptoms=(p.eye_symptoms if p else None)
            ),
            patient_name=pat_name,
            age=p.age if p else None,
            gender=p.gender if p else None,
            eye_side=s.eye_side or ("Right Eye (OD)" if (scan and scan.eye_side == "OD") else "Left Eye (OS)"),
            icdr_grade=grade_val,
            stage_label=stage_str,
            model_confidence=conf_val,
            confidence=conf_val,
            confidence_pct=conf_pct_val,
            entropy=s.entropy or 0.0,
            epistemic_uncertainty=s.epistemic_uncertainty or 0.0,
            aleatoric_uncertainty=s.aleatoric_uncertainty or 0.0,
            uncertainty_pct=uncert_pct_val,
            hard_exudates=s.hard_exudates or 0,
            soft_exudates=s.soft_exudates or 0,
            raw_image_url=raw_url,
            heatmap_image_url=heatmap_url,
            lesion_mask_url=lesion_mask_url,
            review_requested=bool(s.review_requested),
            review_status=effective_review_status,
            doctor_suggestion=(scan.doctor_notes if scan and scan.doctor_notes else None) or s.doctor_suggestion or (doctor.clinical_notes if doctor else None),
            doctor_contact_info=s.doctor_contact_info,
            reviewed_at=(scan.verified_at.isoformat() if scan and scan.verified_at else None) or (s.reviewed_at.isoformat() if s.reviewed_at else (doctor.reviewed_at.isoformat() if doctor and doctor.reviewed_at else None)),
            reviewed_by_doctor_name=doc_name,
            doctor_final_grade=(scan.doctor_override_grade if scan and scan.doctor_override_grade is not None else None) if (scan and scan.doctor_override_grade is not None) else (s.doctor_final_grade if s.doctor_final_grade is not None else (doctor.confirmed_grade if doctor else None)),
            ai_overridden=bool(s.ai_overridden) if s.ai_overridden is not None else (doctor.was_overridden if doctor else False),
            created_at=s.created_at.isoformat() if s.created_at else None,
            referral_urgency=s.referral_urgency or "ROUTINE",
            status=s.status or "ANALYZED",
            report_token=create_public_report_token(visit.id) if visit else None,
            visit_scans=sibling_scans,
        ))

    return items


@router.patch("/screenings/{record_id}/review", summary="Clinician Review & Suggestion Sign-Off")
def submit_doctor_portal_review(
    record_id: str,
    payload: DoctorReviewActionPayload,
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db)
):
    """
    Submits doctor's expert review, clinical suggestion/advice, and clinic contact info.
    Transitions status to 'REVIEWED' or 'URGENT_FOLLOWUP', and marks approval_status as 'CLINICIAN_SIGNED_OFF'.
    """
    screening = db.query(Screening).filter(
        or_(
            Screening.record_id == str(record_id),
            cast(Screening.id, SqlString) == str(record_id)
        )
    ).first()
    if not screening:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Screening record {record_id} not found.")

    target_record_id = screening.record_id or str(screening.id)
    now_utc = datetime.utcnow()

    final_grade = payload.doctor_final_grade if payload.doctor_final_grade is not None else payload.confirmed_grade
    ai_grade = screening.predicted_grade if screening.predicted_grade is not None else (screening.icdr_grade or 0)

    if final_grade is not None:
        screening.doctor_final_grade = final_grade
        screening.ai_overridden = bool(final_grade != ai_grade)
        screening.icdr_grade = final_grade
    else:
        screening.doctor_final_grade = ai_grade
        screening.ai_overridden = False

    # Update screening fields
    screening.doctor_suggestion = payload.doctor_suggestion
    screening.review_status = payload.review_status
    screening.doctor_contact_info = (payload.doctor_contact_info or "").strip() or None
    screening.reviewed_by_doctor_id = current_user.id
    screening.reviewed_at = now_utc
    if payload.review_status == "PENDING_REVIEW":
        screening.approval_status = "RETAKE_REQUESTED"
        screening.status = "Retake Requested"
    else:
        screening.approval_status = "CLINICIAN_SIGNED_OFF"
        screening.status = "Doctor Verified"
    screening.clinician_notes = payload.doctor_suggestion
    screening.doctor_notes = payload.doctor_suggestion
    screening.requires_manual_doctor_review = False

    # Ensure verifying clinician always has a persisted signature image for clinic PDFs
    doc_name = current_user.full_name or current_user.username or "Doctor"
    doc_license = current_user.license_id or "MCI-CLINICAL"
    if not getattr(current_user, "signature_data", None):
        current_user.signature_data = generate_fallback_signature_data_uri(doc_name)
    effective_grade = screening.doctor_final_grade if screening.doctor_final_grade is not None else (screening.icdr_grade or 0)

    review = db.query(DoctorReview).filter(DoctorReview.screening_id == target_record_id).first()
    if not review:
        review = DoctorReview(
            screening_id=target_record_id,
            doctor_name=doc_name,
            doctor_license=doc_license,
            confirmed_grade=effective_grade,
            was_overridden=screening.ai_overridden,
            referral_recommendation="Specialist clinical review complete.",
            clinical_notes=payload.doctor_suggestion,
            reviewed_at=now_utc
        )
        db.add(review)
    else:
        review.doctor_name = doc_name
        review.doctor_license = doc_license
        review.confirmed_grade = effective_grade
        review.was_overridden = screening.ai_overridden
        review.clinical_notes = payload.doctor_suggestion
        review.reviewed_at = now_utc

    # Sync normalized RetinalScan & Visit if linked
    if screening.retinal_scan_id:
        scan_row = db.query(RetinalScan).filter(RetinalScan.id == screening.retinal_scan_id).first()
        if scan_row:
            scan_row.doctor_id = current_user.id
            scan_row.doctor_override_grade = effective_grade
            scan_row.doctor_notes = payload.doctor_suggestion
            scan_row.recommended_action = review.referral_recommendation
            scan_row.verified_at = now_utc

    if screening.visit_id:
        visit_row = db.query(Visit).filter(Visit.id == screening.visit_id).first()
        if visit_row:
            visit_row.status = "pending_review" if payload.review_status == "PENDING_REVIEW" else "verified"

    db.commit()
    db.refresh(screening)

    screening_dict = service.get_screening_dict(db, target_record_id)

    return {
        "status": "success",
        "record_id": target_record_id,
        "review_status": screening.review_status,
        "approval_status": screening.approval_status,
        "doctor_suggestion": screening.doctor_suggestion,
        "doctor_contact_info": screening.doctor_contact_info,
        "doctor_final_grade": screening.doctor_final_grade,
        "ai_overridden": screening.ai_overridden,
        "reviewed_by_doctor_name": doc_name,
        "doctor_license": doc_license,
        "doctor_signature_data": current_user.signature_data,
        "reviewed_at": now_utc.isoformat(),
        "screening": screening_dict
    }


@router.put("/signature", summary="Save Authenticated Doctor Digital Signature (Transparent PNG)")
def update_doctor_signature(
    payload: DoctorSignatureUpdatePayload,
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db),
):
    """
    Validates and persists the doctor's signature PNG (`data:image/png;base64,...`)
    on their PostgreSQL `users.signature_data` column for clinic PDF embedding.
    """
    try:
        clean_uri = validate_signature_data_uri(payload.signature_data)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT if hasattr(status, "HTTP_422_UNPROCESSABLE_CONTENT") else status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        )

    current_user.signature_data = clean_uri
    db.commit()
    db.refresh(current_user)
    user_resp = UserResponse.model_validate(current_user) if hasattr(UserResponse, "model_validate") else UserResponse.from_orm(current_user)
    return {
        "status": "success",
        "signature_data": current_user.signature_data,
        "user": user_resp,
    }


# =====================================================================
# CLINIC IMAGING DEVICES & DIRECT CAMERA CAPTURE (DOCTOR PORTAL)
# =====================================================================

@router.get("/devices", response_model=List[ClinicDeviceResponse], summary="List Registered Imaging Devices")
def list_doctor_devices(
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db)
):
    """
    List all fundus cameras, retinal adapters, and network imaging devices
    registered to the logged-in ophthalmologist.
    """
    devices = db.query(ClinicDevice).filter(
        ClinicDevice.doctor_id == current_user.id
    ).order_by(desc(ClinicDevice.created_at)).all()
    return devices


@router.post("/devices", response_model=ClinicDeviceResponse, summary="Register New Clinic Imaging Device")
def register_doctor_device(
    payload: ClinicDeviceCreate,
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db)
):
    """
    Register a new clinic fundus camera or USB live camera adapter.
    Generates a secure API token for direct hardware integrations.
    """
    api_key = f"nx-dev-{uuid.uuid4().hex}"
    device = ClinicDevice(
        doctor_id=current_user.id,
        device_name=payload.device_name.strip(),
        device_model=payload.device_model.strip(),
        connection_type=payload.connection_type.strip(),
        device_api_key=api_key,
        status="ONLINE"
    )
    db.add(device)
    db.commit()
    db.refresh(device)
    return device


@router.delete("/devices/{device_id}", summary="Delete Registered Imaging Device")
def delete_doctor_device(
    device_id: int,
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db)
):
    """
    Removes a registered imaging device belonging to the doctor.
    """
    device = db.query(ClinicDevice).filter(
        ClinicDevice.id == device_id,
        ClinicDevice.doctor_id == current_user.id
    ).first()
    if not device:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Device with ID {device_id} not found or does not belong to you."
        )
    db.delete(device)
    db.commit()
    return {"status": "success", "message": f"Device {device_id} successfully deleted."}


@router.post("/device-capture", summary="Direct Machine & Live Camera Retinal Capture")
def capture_device_screening(
    file: UploadFile = File(..., description="Fundus camera photo or live camera frame"),
    patient_name: str = Form("Patient"),
    patient_age: Optional[int] = Form(50),
    patient_gender: Optional[str] = Form("Other"),
    eye_side: str = Form("Right Eye (OD)"),
    diabetes_history: str = Form("Not specified"),
    symptoms: Optional[str] = Form(None),
    patient_phone: Optional[str] = Form(None),
    patient_email: Optional[str] = Form(None),
    device_id: Optional[int] = Form(None),
    x_device_key: Optional[str] = Header(None, alias="X-Device-Key"),
    current_user: Optional[User] = Depends(get_optional_current_user),
    db: Session = Depends(get_db)
):
    """
    Direct retinal capture endpoint for Doctor Portal.
    Accepts captured eye image from live USB fundus camera viewfinder or machine push,
    runs full AI pipeline (IQA + 5-stage grading + Grad-CAM heatmap), links device,
    sets review_status='PENDING_REVIEW', and returns screening detail for instant inspection.
    """
    device = None
    target_doctor_id = None

    if x_device_key:
        device = db.query(ClinicDevice).filter(ClinicDevice.device_api_key == x_device_key).first()
        if not device:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid X-Device-Key token. Machine registration not found."
            )
        target_doctor_id = device.doctor_id
    elif current_user:
        if (current_user.role or "").lower() not in {"doctor", "clinician", "admin"}:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Doctor Portal access restricted to certified doctors."
            )
        target_doctor_id = current_user.id
        if device_id:
            device = db.query(ClinicDevice).filter(
                ClinicDevice.id == device_id,
                ClinicDevice.doctor_id == current_user.id
            ).first()
    else:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required: Provide Bearer token or X-Device-Key header."
        )

    if hasattr(file, "file") and hasattr(file.file, "read"):
        file.file.seek(0)
        image_bytes = file.file.read()
    elif hasattr(file, "read"):
        image_bytes = file.read()
    else:
        image_bytes = b""

    if not image_bytes:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded eye image is empty.")

    try:
        res = service.process_screening(
            db=db,
            image_bytes=image_bytes,
            patient_name=patient_name,
            age=patient_age or 50,
            gender=patient_gender or "Other",
            eye_side=eye_side,
            diabetes_history=diabetes_history,
            symptoms=symptoms,
            uploaded_by_id=target_doctor_id,
            patient_phone=patient_phone,
            patient_email=patient_email
        )
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    screening_id = res.get("record_id") or res.get("id")
    if screening_id:
        screening = db.query(Screening).filter(Screening.record_id == screening_id).first()
        if screening:
            if device:
                screening.device_id = device.id
            screening.review_requested = True
            screening.review_status = "PENDING_REVIEW"
            screening.requires_manual_doctor_review = True
            db.commit()
            db.refresh(screening)
            return service.get_screening_dict(db, screening_id)

    return res


