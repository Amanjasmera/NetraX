import os
import re
import smtplib
from datetime import date, datetime, timedelta
from email.message import EmailMessage
from pathlib import Path
from typing import List, Optional
from urllib.parse import quote
import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import FileResponse
from sqlalchemy import asc
from sqlalchemy.orm import Session, joinedload

from app.config import REPORT_DIR
from app.core.auth import require_doctor
from app.core.phone_utils import (
    create_public_report_token,
    format_display_phone,
    to_whatsapp_digits,
    verify_public_report_token,
)
from app.core.signature_utils import generate_fallback_signature_data_uri
from app.core.report_generator import PDFReportGenerator
from app.core.triage import get_triage_info
from app.database import get_db
from app.ml.clinical_llm import parse_stored_clinical_summary
from app.models import (
    ActiveLearningLog,
    DoctorReview,
    FollowUpItem,
    Patient,
    RetinalScan,
    RetinalScanCreate,
    RetinalScanResponse,
    ScanVerifyPayload,
    Screening,
    User,
    Visit,
    VisitReminderUpdatePayload,
    VisitSendReportPayload,
    VisitSendWhatsAppPayload,
)
from app.services.active_learning import DEFAULT_DATASET_VERSION_TAG
from app.services.screening_service import ScreeningService

router = APIRouter(tags=["Clinic Scans & Visits"])


def _to_file_url(path_str: Optional[str]) -> Optional[str]:
    if not path_str:
        return None
    return f"/api/v1/files/{Path(path_str).name}"


def _serialize_scan(scan: RetinalScan) -> RetinalScanResponse:
    return RetinalScanResponse(
        id=scan.id,
        visit_id=scan.visit_id,
        eye_side=scan.eye_side,
        original_image_path=scan.original_image_path,
        gradcam_image_path=scan.gradcam_image_path,
        original_image_url=_to_file_url(scan.original_image_path),
        gradcam_image_url=_to_file_url(scan.gradcam_image_path),
        image_quality_ok=bool(scan.image_quality_ok),
        quality_status=scan.quality_status or ("PASS" if scan.image_quality_ok else "RETAKE_BLUR"),
        quality_score=float(scan.quality_score) if scan.quality_score is not None else (1.0 if scan.image_quality_ok else 0.0),
        ai_icdr_grade=scan.ai_icdr_grade,
        predicted_grade=scan.predicted_grade,
        prediction_set=list(scan.prediction_set or []),
        uncertainty_score=float(scan.uncertainty_score or 0.0),
        is_uncertain=bool(scan.is_uncertain),
        needs_doctor_review=bool(scan.needs_doctor_review),
        llm_clinical_summary=scan.llm_clinical_summary,
        clinical_summary=parse_stored_clinical_summary(scan.llm_clinical_summary),
        doctor_id=scan.doctor_id,
        doctor_override_grade=scan.doctor_override_grade,
        doctor_notes=scan.doctor_notes,
        recommended_action=scan.recommended_action,
        verified_at=scan.verified_at,
        screening_record_id=scan.screening.record_id if scan.screening else None,
    )


@router.post(
    "/scans",
    response_model=RetinalScanResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create Retinal Scan Record (IQA, Conformal Prediction Set & AI Summary)",
)
def create_retinal_scan(payload: RetinalScanCreate, db: Session = Depends(get_db)):
    visit = db.query(Visit).filter(Visit.id == payload.visit_id).first()
    if not visit:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Visit {payload.visit_id} not found.",
        )

    is_pass = payload.quality_status == "PASS"
    effective_ai_grade = (
        payload.ai_icdr_grade
        if payload.ai_icdr_grade is not None
        else (payload.predicted_grade if payload.predicted_grade is not None else 0)
    )
    scan = RetinalScan(
        visit_id=payload.visit_id,
        eye_side=payload.eye_side.strip().upper(),
        original_image_path=payload.original_image_path.strip(),
        gradcam_image_path=payload.gradcam_image_path,
        image_quality_ok=payload.image_quality_ok if payload.image_quality_ok is not None else is_pass,
        quality_status=payload.quality_status,
        quality_score=payload.quality_score,
        ai_icdr_grade=effective_ai_grade,
        predicted_grade=payload.predicted_grade,
        prediction_set=payload.prediction_set,
        uncertainty_score=payload.uncertainty_score,
        is_uncertain=payload.is_uncertain if payload.is_uncertain is not None else payload.needs_doctor_review,
        needs_doctor_review=payload.needs_doctor_review,
        llm_clinical_summary=payload.llm_clinical_summary,
    )
    db.add(scan)
    db.commit()
    db.refresh(scan)
    return _serialize_scan(scan)


@router.get(
    "/scans/{scan_id}",
    response_model=RetinalScanResponse,
    summary="Retrieve Single Retinal Scan Record",
)
def get_retinal_scan(scan_id: int, db: Session = Depends(get_db)):
    scan = db.query(RetinalScan).filter(RetinalScan.id == scan_id).first()
    if not scan:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Retinal scan {scan_id} not found.")
    return _serialize_scan(scan)


def _parse_followup_date(raw_val) -> Optional[date]:
    if raw_val is None or raw_val == "":
        return None
    if isinstance(raw_val, date) and not isinstance(raw_val, datetime):
        return raw_val
    if isinstance(raw_val, datetime):
        return raw_val.date()
    return date.fromisoformat(str(raw_val).strip()[:10])


@router.patch("/scans/{scan_id}/verify", summary="Verify or Override Retinal Scan & Save Clinical Notes")
def verify_retinal_scan(
    scan_id: int,
    payload: ScanVerifyPayload,
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db),
):
    """
    Doctor verification endpoint for normalized `retinal_scans` & `visits`:
    - Persists `doctor_id`, `doctor_override_grade`, `doctor_notes`, `recommended_action`, `verified_at`
    - Updates parent `visits.next_followup_date` & `visits.status`
    - Synchronizes linked legacy `screenings`, `doctor_reviews`, and `active_learning_logs`
    """
    scan = db.query(RetinalScan).filter(RetinalScan.id == scan_id).first()
    if not scan:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Retinal scan {scan_id} not found.",
        )

    visit = db.query(Visit).filter(Visit.id == scan.visit_id).first()
    if not visit:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Parent visit for scan {scan_id} not found.",
        )

    now_utc = datetime.utcnow()
    try:
        followup_dt = _parse_followup_date(payload.next_followup_date)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid next_followup_date format. Use YYYY-MM-DD.",
        )

    effective_grade = (
        payload.doctor_override_grade
        if payload.doctor_override_grade is not None
        else scan.ai_icdr_grade
    )
    was_overridden = bool(
        payload.doctor_override_grade is not None
        and payload.doctor_override_grade != scan.ai_icdr_grade
    )

    # 1. Update normalized retinal_scan row
    scan.doctor_id = current_user.id
    scan.doctor_override_grade = effective_grade
    scan.doctor_notes = payload.doctor_notes.strip()
    scan.recommended_action = (
        payload.recommended_action.strip()
        if payload.recommended_action and payload.recommended_action.strip()
        else get_triage_info(effective_grade)["action_en"]
    )
    if payload.llm_clinical_summary is not None:
        scan.llm_clinical_summary = payload.llm_clinical_summary.strip() or scan.llm_clinical_summary
    if payload.needs_doctor_review is not None:
        scan.needs_doctor_review = bool(payload.needs_doctor_review)
    else:
        scan.needs_doctor_review = (payload.review_status == "PENDING_REVIEW")
    scan.verified_at = now_utc

    # 2. Update parent visit row
    if followup_dt is not None:
        visit.next_followup_date = followup_dt
    visit.status = "verified"

    # Recompute visit priority reflecting clinician-confirmed severity if upgraded
    max_grade = max(
        [
            (s.doctor_override_grade if s.doctor_override_grade is not None else s.ai_icdr_grade)
            for s in visit.retinal_scans
        ]
        or [effective_grade]
    )
    any_uncertain = any(bool(s.is_uncertain and s.verified_at is None) for s in visit.retinal_scans)
    if max_grade >= 3:
        visit.priority_level = "high"
    elif any_uncertain:
        visit.priority_level = "uncertain"
    elif max_grade == 2:
        visit.priority_level = "moderate"
    else:
        visit.priority_level = "normal"

    # Ensure doctor has a persisted PNG signature before generating signed PDFs
    doc_name = current_user.full_name or current_user.username or "Doctor"
    doc_license = current_user.license_id or "MCI-CLINICAL"
    if not getattr(current_user, "signature_data", None):
        current_user.signature_data = generate_fallback_signature_data_uri(doc_name)
    target_review_status = payload.review_status or (
        "URGENT_FOLLOWUP" if effective_grade >= 3 else "REVIEWED"
    )

    screening = db.query(Screening).filter(Screening.retinal_scan_id == scan.id).first()
    if screening:
        triage_info = get_triage_info(effective_grade)
        target_record_id = screening.record_id or str(screening.id)
        screening.doctor_final_grade = effective_grade
        screening.ai_overridden = was_overridden
        screening.icdr_grade = effective_grade
        screening.stage_label = triage_info["title_en"]
        screening.grade_name = triage_info["title_en"]
        screening.referral_urgency = triage_info["urgency"]
        screening.doctor_suggestion = scan.doctor_notes
        screening.clinician_notes = scan.doctor_notes
        screening.doctor_notes = scan.doctor_notes
        screening.review_status = target_review_status
        screening.approval_status = "CLINICIAN_SIGNED_OFF"
        screening.status = "Doctor Verified"
        screening.reviewed_by_doctor_id = current_user.id
        screening.reviewed_at = now_utc
        screening.requires_manual_doctor_review = False
        if payload.doctor_contact_info is not None:
            screening.doctor_contact_info = payload.doctor_contact_info.strip() or None

        review = db.query(DoctorReview).filter(DoctorReview.screening_id == target_record_id).first()
        if not review:
            review = DoctorReview(
                screening_id=target_record_id,
                doctor_name=doc_name,
                doctor_license=doc_license,
                confirmed_grade=effective_grade,
                was_overridden=was_overridden,
                referral_recommendation=scan.recommended_action or "Specialist clinical review complete.",
                clinical_notes=scan.doctor_notes,
                reviewed_at=now_utc,
            )
            db.add(review)
        else:
            review.doctor_name = doc_name
            review.doctor_license = doc_license
            review.confirmed_grade = effective_grade
            review.was_overridden = was_overridden
            review.referral_recommendation = scan.recommended_action or review.referral_recommendation
            review.clinical_notes = scan.doctor_notes
            review.reviewed_at = now_utc

        al_log = (
            db.query(ActiveLearningLog)
            .filter(ActiveLearningLog.screening_id == target_record_id)
            .first()
        )
        if not al_log:
            al_log = ActiveLearningLog(
                screening_id=target_record_id,
                verified_label=effective_grade,
                dataset_tag=DEFAULT_DATASET_VERSION_TAG,
                ai_predicted_grade=scan.ai_icdr_grade,
                was_overridden=was_overridden,
                doctor_name=doc_name,
                clinical_notes=scan.doctor_notes,
                uncertainty_score=scan.uncertainty_score,
                image_path=scan.original_image_path,
                updated_at=now_utc,
            )
            db.add(al_log)
        else:
            al_log.verified_label = effective_grade
            al_log.was_overridden = was_overridden
            al_log.doctor_name = doc_name
            al_log.clinical_notes = scan.doctor_notes
            al_log.updated_at = now_utc

    db.commit()
    db.refresh(scan)
    db.refresh(visit)

    screening_dict = (
        ScreeningService.get_screening_dict(db, screening.record_id) if screening else None
    )

    return {
        "status": "success",
        "scan_id": scan.id,
        "visit_id": visit.id,
        "visit_status": visit.status,
        "priority_level": visit.priority_level,
        "next_followup_date": visit.next_followup_date.isoformat() if visit.next_followup_date else None,
        "eye_side": scan.eye_side,
        "quality_status": scan.quality_status,
        "quality_score": float(scan.quality_score or 0.0),
        "ai_icdr_grade": scan.ai_icdr_grade,
        "predicted_grade": scan.predicted_grade,
        "prediction_set": list(scan.prediction_set or []),
        "uncertainty_score": float(scan.uncertainty_score or 0.0),
        "needs_doctor_review": bool(scan.needs_doctor_review),
        "llm_clinical_summary": scan.llm_clinical_summary,
        "doctor_override_grade": scan.doctor_override_grade,
        "ai_overridden": was_overridden,
        "doctor_notes": scan.doctor_notes,
        "recommended_action": scan.recommended_action,
        "verified_at": scan.verified_at.isoformat() if scan.verified_at else None,
        "reviewed_by_doctor_name": doc_name,
        "review_status": target_review_status,
        "approval_status": "CLINICIAN_SIGNED_OFF",
        "screening": screening_dict,
    }


@router.get("/visits/{visit_id}/report.pdf", summary="Generate Printable Clinic PDF Report for Visit (OD/OS)")
def download_visit_pdf_report(visit_id: int, db: Session = Depends(get_db)):
    """Generates and returns a fresh printable PDF report directly from PostgreSQL visit + OD/OS scans."""
    visit = db.query(Visit).filter(Visit.id == visit_id).first()
    if not visit:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Visit {visit_id} not found.")

    pdf_filename = f"NETRA_X_Visit_{visit_id}_Report.pdf"
    pdf_path = REPORT_DIR / pdf_filename
    PDFReportGenerator.generate_visit_report(visit_id=visit_id, output_filename=pdf_filename, db=db)

    return FileResponse(
        str(pdf_path),
        media_type="application/pdf",
        filename=pdf_filename,
        content_disposition_type="inline",
        headers={"Cache-Control": "no-store"},
    )


@router.get(
    "/visits/{visit_id}/public-link",
    summary="Generate Signed Public Report Path & HMAC Token for WhatsApp/Patient Sharing",
)
def get_public_report_link_token(
    visit_id: int,
    request: Request,
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db),
):
    visit = db.query(Visit).filter(Visit.id == visit_id).first()
    if not visit:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Visit {visit_id} not found.")
    token = create_public_report_token(visit.id)
    public_base = os.environ.get("PUBLIC_BACKEND_URL", "").strip().rstrip("/") or str(request.base_url).rstrip("/")
    return {
        "visit_id": visit.id,
        "report_token": token,
        "public_path": f"/api/public/reports/{visit.id}?token={token}",
        "public_url": f"{public_base}/api/public/reports/{visit.id}?token={token}",
    }


@router.get(
    "/public/reports/{visit_id}",
    summary="Tokenized Public Clinic PDF Report (For WhatsApp / Patient Mobile Opening)",
)
def download_public_signed_visit_report(
    visit_id: int,
    token: str = Query(..., min_length=16, description="HMAC signature token for patient report access"),
    db: Session = Depends(get_db),
):
    """
    Validates HMAC signature for `visit_id` without requiring doctor cookies so patients
    tapping a WhatsApp report link open their inline PDF immediately.
    """
    if not verify_public_report_token(visit_id, token):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid or missing report signature token.",
        )

    visit = (
        db.query(Visit)
        .options(joinedload(Visit.patient))
        .filter(Visit.id == visit_id)
        .first()
    )
    if not visit:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Visit {visit_id} not found.")

    patient_code = (
        visit.patient.patient_code
        if visit.patient and visit.patient.patient_code
        else f"Visit_{visit.id}"
    )
    safe_code = re.sub(r"[^A-Za-z0-9_-]+", "_", patient_code).strip("_") or f"Visit_{visit.id}"
    public_filename = f"NETRA_X_Report_{safe_code}.pdf"
    storage_filename = f"NETRA_X_Visit_{visit.id}_Report.pdf"
    pdf_path = Path(
        PDFReportGenerator.generate_visit_report(
            visit_id=visit.id,
            output_filename=storage_filename,
            db=db,
        )
    )

    return FileResponse(
        str(pdf_path),
        media_type="application/pdf",
        filename=public_filename,
        content_disposition_type="inline",
        headers={"Cache-Control": "no-store"},
    )


@router.post(
    "/visits/{visit_id}/send-report",
    summary="Email Final Verified PDF Report to Patient (SMTP with mailto Fallback)",
)
def send_visit_report_email(
    visit_id: int,
    payload: VisitSendReportPayload,
    request: Request,
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db),
):
    recipient_email = payload.recipient_email.strip()
    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", recipient_email):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Please enter a valid patient email address.",
        )

    visit = (
        db.query(Visit)
        .options(
            joinedload(Visit.patient),
            joinedload(Visit.retinal_scans).joinedload(RetinalScan.screening),
            joinedload(Visit.screenings),
        )
        .filter(Visit.id == visit_id)
        .first()
    )
    if not visit:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Visit {visit_id} not found.",
        )

    # Generate fresh PDF bytes directly from latest PostgreSQL state
    pdf_filename = f"NETRA_X_Visit_{visit_id}_Report.pdf"
    pdf_path = Path(
        PDFReportGenerator.generate_visit_report(
            visit_id=visit_id,
            output_filename=pdf_filename,
            db=db,
        )
    )
    pdf_bytes = pdf_path.read_bytes()

    # Persist patient_email onto visit screenings if not set
    for scr in list(visit.screenings or []):
        if not scr.patient_email:
            scr.patient_email = recipient_email
    db.commit()

    patient_name = visit.patient.full_name if visit.patient else "Patient"
    patient_code = (
        visit.patient.patient_code
        if visit.patient and visit.patient.patient_code
        else f"VISIT-{visit.id}"
    )
    doc_name = current_user.full_name or current_user.username or "Ophthalmologist"
    followup_str = (
        visit.next_followup_date.isoformat()
        if visit.next_followup_date
        else "As clinically advised"
    )

    scans_sorted = sorted(
        list(visit.retinal_scans or []),
        key=lambda sc: (0 if str(sc.eye_side).upper() == "OD" else 1, sc.id),
    )
    eye_lines = []
    for sc in scans_sorted:
        grade_val = (
            sc.doctor_override_grade
            if sc.doctor_override_grade is not None
            else (sc.predicted_grade if sc.predicted_grade is not None else sc.ai_icdr_grade)
        )
        q_status = str(sc.quality_status or "PASS").upper()
        if q_status != "PASS":
            eye_lines.append(f"- {sc.eye_side}: Retake Required ({q_status})")
        else:
            triage_info = get_triage_info(grade_val)
            line = f"- {sc.eye_side}: Grade {grade_val} ({triage_info['title_en']})"
            if sc.recommended_action:
                line += f" | Plan: {sc.recommended_action}"
            if sc.doctor_notes:
                line += f" | Notes: {sc.doctor_notes}"
            eye_lines.append(line)

    public_base = os.environ.get("PUBLIC_BACKEND_URL", "").strip().rstrip("/") or str(request.base_url).rstrip("/")
    report_token = create_public_report_token(visit.id)
    report_url = f"{public_base}/api/public/reports/{visit.id}?token={report_token}"

    subject = f"NETRA X Retina Clinic - Final Screening Report ({patient_code})"
    summary_parts = [
        f"Dear {patient_name},",
        "",
        f"Your verified Diabetic Retinopathy screening report from NETRA X Retina Clinic (ID: {patient_code}, Visit #{visit.id}) is ready.",
        "",
        "Clinical Findings:",
        *(eye_lines or ["- Retinal evaluation completed."]),
        f"Next Follow-Up Date: {followup_str}",
        f"Reviewing Doctor: {doc_name}",
    ]
    if payload.custom_message and payload.custom_message.strip():
        summary_parts.extend(["", f"Clinic Message: {payload.custom_message.strip()}"])
    summary_parts.extend(["", f"Clinic Report Link: {report_url}", "", "Regards,", "NETRA X Retina Clinic"])
    summary_text = "\n".join(summary_parts)

    smtp_host = os.environ.get("SMTP_HOST", "").strip()
    if smtp_host:
        smtp_port = int(os.environ.get("SMTP_PORT", "587"))
        smtp_user = os.environ.get("SMTP_USER", "").strip()
        smtp_password = os.environ.get("SMTP_PASSWORD", "").strip()
        smtp_from = os.environ.get("SMTP_FROM", "").strip() or smtp_user or "noreply@netrax.clinic"
        smtp_use_ssl = os.environ.get("SMTP_USE_SSL", "false").strip().lower() in ("1", "true", "yes")
        smtp_use_tls = os.environ.get("SMTP_USE_TLS", "true").strip().lower() in ("1", "true", "yes")

        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = smtp_from
        msg["To"] = recipient_email
        msg.set_content(summary_text)
        msg.add_attachment(
            pdf_bytes,
            maintype="application",
            subtype="pdf",
            filename=pdf_filename,
        )

        try:
            if smtp_use_ssl:
                with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=15) as server:
                    if smtp_user and smtp_password:
                        server.login(smtp_user, smtp_password)
                    server.send_message(msg)
            else:
                with smtplib.SMTP(smtp_host, smtp_port, timeout=15) as server:
                    if smtp_use_tls:
                        server.starttls()
                    if smtp_user and smtp_password:
                        server.login(smtp_user, smtp_password)
                    server.send_message(msg)
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"SMTP email delivery failed: {exc}",
            )

        return {
            "status": "sent",
            "delivery_method": "smtp",
            "visit_id": visit.id,
            "recipient_email": recipient_email,
            "subject": subject,
            "message": f"Final PDF report attached and sent via email to {recipient_email}.",
            "summary_text": summary_text,
            "report_url": report_url,
            "mailto_url": None,
        }

    mailto_url = (
        f"mailto:{quote(recipient_email)}"
        f"?subject={quote(subject)}"
        f"&body={quote(summary_text)}"
    )
    return {
        "status": "fallback",
        "delivery_method": "mailto_fallback",
        "visit_id": visit.id,
        "recipient_email": recipient_email,
        "subject": subject,
        "message": "SMTP is not configured on this server. Launching email client with your verified clinical summary.",
        "summary_text": summary_text,
        "report_url": report_url,
        "mailto_url": mailto_url,
    }


@router.post(
    "/visits/{visit_id}/send-whatsapp",
    summary="Send Signed Clinic PDF Directly via WhatsApp Cloud API (or Instant Client Handoff)",
)
def send_visit_report_whatsapp(
    visit_id: int,
    request: Request,
    payload: Optional[VisitSendWhatsAppPayload] = None,
    current_user: User = Depends(require_doctor),
    db: Session = Depends(get_db),
):
    visit = (
        db.query(Visit)
        .options(
            joinedload(Visit.patient),
            joinedload(Visit.retinal_scans).joinedload(RetinalScan.screening),
            joinedload(Visit.screenings),
        )
        .filter(Visit.id == visit_id)
        .first()
    )
    if not visit:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Visit {visit_id} not found.",
        )

    # Ensure clinician signature PNG is populated before rendering signed PDF
    doc_name = current_user.full_name or current_user.username or "Ophthalmologist"
    if not getattr(current_user, "signature_data", None):
        current_user.signature_data = generate_fallback_signature_data_uri(doc_name)
        db.commit()

    patient_name = visit.patient.full_name if visit.patient else "Patient"
    patient_code = (
        visit.patient.patient_code
        if visit.patient and visit.patient.patient_code
        else f"Visit_{visit.id}"
    )
    safe_code = re.sub(r"[^A-Za-z0-9_-]+", "_", patient_code).strip("_") or f"Visit_{visit.id}"
    public_filename = f"NETRA_X_Report_{safe_code}.pdf"
    storage_filename = f"NETRA_X_Visit_{visit.id}_Report.pdf"

    pdf_path = Path(
        PDFReportGenerator.generate_visit_report(
            visit_id=visit.id,
            output_filename=storage_filename,
            db=db,
        )
    )
    pdf_bytes = pdf_path.read_bytes()

    raw_phone = (
        payload.phone_number
        if payload and payload.phone_number and payload.phone_number.strip()
        else (
            (visit.patient.phone if visit.patient else None)
            or next((s.patient_phone for s in (visit.screenings or []) if s.patient_phone), None)
        )
    )
    wa_digits = to_whatsapp_digits(raw_phone)
    display_phone = format_display_phone(raw_phone) or (f"+{wa_digits}" if wa_digits else "")

    followup_str = (
        visit.next_followup_date.isoformat()
        if visit.next_followup_date
        else "As clinically advised"
    )
    scans_sorted = sorted(
        list(visit.retinal_scans or []),
        key=lambda sc: (0 if str(sc.eye_side).upper() == "OD" else 1, sc.id),
    )
    eye_lines = []
    rec_steps = []
    for sc in scans_sorted:
        grade_val = (
            sc.doctor_override_grade
            if sc.doctor_override_grade is not None
            else (sc.predicted_grade if sc.predicted_grade is not None else sc.ai_icdr_grade)
        )
        q_status = str(sc.quality_status or "PASS").upper()
        if q_status != "PASS":
            eye_lines.append(f"{sc.eye_side}: Retake Required ({q_status})")
        else:
            triage_info = get_triage_info(grade_val)
            line = f"{sc.eye_side}: Grade {grade_val} ({triage_info['title_en']})"
            if sc.recommended_action:
                line += f" ({sc.recommended_action})"
                rec_steps.append(sc.recommended_action)
            eye_lines.append(line)

    token = create_public_report_token(visit.id)
    public_path = f"/api/public/reports/{visit.id}?token={token}"
    public_base = os.environ.get("PUBLIC_BACKEND_URL", "").strip().rstrip("/") or str(request.base_url).rstrip("/")
    report_pdf_url = f"{public_base}{public_path}"

    caption_parts = [
        f"*NETRA X Retina Clinic — Signed Diagnostic Report*",
        f"Reviewing Doctor: {doc_name}",
        f"Patient: {patient_name} ({patient_code})",
        *(eye_lines or ["Retinal Screening Evaluation Completed"]),
        f"Recommended Next Step: {rec_steps[-1]}" if rec_steps else "",
        f"Next Follow-Up Date: {followup_str}",
        f"Signed PDF Report: {report_pdf_url}",
    ]
    handoff_message = "\n".join(p for p in caption_parts if p)

    wa_token = os.environ.get("WHATSAPP_ACCESS_TOKEN", "").strip()
    wa_phone_id = os.environ.get("WHATSAPP_PHONE_NUMBER_ID", "").strip()

    if wa_token and wa_phone_id:
        if not wa_digits:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Patient WhatsApp phone number is required to send PDF via WhatsApp Cloud API.",
            )
        auth_headers = {"Authorization": f"Bearer {wa_token}"}
        media_url = f"https://graph.facebook.com/v20.0/{wa_phone_id}/media"
        messages_url = f"https://graph.facebook.com/v20.0/{wa_phone_id}/messages"
        try:
            with httpx.Client(timeout=20.0) as client:
                media_resp = client.post(
                    media_url,
                    headers=auth_headers,
                    data={"messaging_product": "whatsapp", "type": "application/pdf"},
                    files={"file": (public_filename, pdf_bytes, "application/pdf")},
                )
                media_resp.raise_for_status()
                media_id = media_resp.json().get("id")
                if not media_id:
                    raise RuntimeError("WhatsApp Media API response did not include media id.")

                msg_payload = {
                    "messaging_product": "whatsapp",
                    "to": wa_digits,
                    "type": "document",
                    "document": {
                        "id": media_id,
                        "filename": public_filename,
                        "caption": f"NETRA X Retina Clinic signed report for {patient_name} ({patient_code}). Next follow-up: {followup_str}.",
                    },
                }
                msg_resp = client.post(
                    messages_url,
                    headers={**auth_headers, "Content-Type": "application/json"},
                    json=msg_payload,
                )
                msg_resp.raise_for_status()
                msg_data = msg_resp.json()
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"WhatsApp Cloud API delivery failed: {exc}",
            )

        msg_ids = [m.get("id") for m in (msg_data.get("messages") or []) if isinstance(m, dict)]
        return {
            "status": "sent_via_api",
            "whatsapp_number": wa_digits,
            "display_phone": display_phone,
            "media_id": media_id,
            "message_id": msg_ids[0] if msg_ids else None,
            "filename": public_filename,
            "report_pdf_url": report_pdf_url,
            "public_path": public_path,
            "report_token": token,
            "message": f"Signed PDF Sent Directly to Patient's WhatsApp ({display_phone})",
        }

    return {
        "status": "client_handoff",
        "whatsapp_number": wa_digits,
        "display_phone": display_phone,
        "report_pdf_url": report_pdf_url,
        "public_path": public_path,
        "report_token": token,
        "filename": public_filename,
        "message": handoff_message,
    }


@router.get(
    "/followups",
    response_model=List[FollowUpItem],
    summary="List Scheduled Patient Follow-Ups for Reception Reminder Tracking"
)
def list_followups(
    window: str = Query("all", pattern="^(all|3m|6m|overdue)$"),
    db: Session = Depends(get_db),
):
    """Returns clinic visits with scheduled follow-up dates filtered by all | 3m | 6m | overdue."""
    today = date.today()
    query = (
        db.query(Visit)
        .options(
            joinedload(Visit.patient),
            joinedload(Visit.retinal_scans).joinedload(RetinalScan.screening),
            joinedload(Visit.screenings),
        )
        .filter(Visit.next_followup_date.isnot(None))
    )

    if window == "overdue":
        query = query.filter(Visit.next_followup_date < today)
    elif window == "3m":
        query = query.filter(
            Visit.next_followup_date >= today,
            Visit.next_followup_date <= today + timedelta(days=92),
        )
    elif window == "6m":
        query = query.filter(
            Visit.next_followup_date >= today,
            Visit.next_followup_date <= today + timedelta(days=183),
        )

    visits = query.order_by(asc(Visit.next_followup_date), asc(Visit.id)).all()
    items: List[FollowUpItem] = []
    for v in visits:
        p: Optional[Patient] = v.patient
        if not p:
            continue
        scans = sorted(
            list(v.retinal_scans or []),
            key=lambda sc: (0 if str(sc.eye_side).upper() == "OD" else 1, sc.id),
        )
        verified_grades = [
            (
                sc.doctor_override_grade
                if sc.doctor_override_grade is not None
                else (sc.predicted_grade if sc.predicted_grade is not None else sc.ai_icdr_grade)
            )
            for sc in scans
            if sc.quality_status == "PASS" or sc.doctor_override_grade is not None
        ]
        last_grade = max(verified_grades) if verified_grades else None
        actions = [sc.recommended_action for sc in scans if sc.recommended_action]
        rec_action = actions[-1] if actions else None
        is_reviewed = bool(v.status == "verified" or any(sc.verified_at is not None for sc in scans))
        patient_email = next((s.patient_email for s in (v.screenings or []) if s.patient_email), None)

        items.append(FollowUpItem(
            visit_id=v.id,
            patient_id=p.id,
            patient_code=p.patient_code,
            full_name=p.full_name,
            phone=p.phone,
            patient_email=patient_email,
            last_verified_grade=last_grade,
            recommended_action=rec_action,
            next_followup_date=v.next_followup_date,
            is_overdue=bool(v.next_followup_date < today),
            reminder_called=bool(v.reminder_called),
            reminded_at=v.reminded_at,
            visit_status=v.status,
            is_reviewed=is_reviewed,
            report_token=create_public_report_token(v.id),
            scans=[_serialize_scan(sc) for sc in scans],
        ))
    return items


@router.patch(
    "/visits/{visit_id}/reminder-status",
    summary="Toggle or Update Called / Reminded Status for Follow-Up Visit"
)
def update_visit_reminder_status(
    visit_id: int,
    payload: Optional[VisitReminderUpdatePayload] = None,
    db: Session = Depends(get_db),
):
    visit = db.query(Visit).filter(Visit.id == visit_id).first()
    if not visit:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Visit {visit_id} not found.",
        )

    if payload is not None and payload.reminder_called is not None:
        next_state = bool(payload.reminder_called)
    else:
        next_state = not bool(visit.reminder_called)

    visit.reminder_called = next_state
    visit.reminded_at = datetime.utcnow() if next_state else None
    db.commit()
    db.refresh(visit)
    return {
        "status": "success",
        "visit_id": visit.id,
        "reminder_called": bool(visit.reminder_called),
        "reminded_at": visit.reminded_at.isoformat() if visit.reminded_at else None,
    }

