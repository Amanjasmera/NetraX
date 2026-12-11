from pathlib import Path
import re
from typing import List, Optional, Tuple
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import asc, desc, or_, func
from sqlalchemy.orm import Session, joinedload

from app.core.phone_utils import normalize_e164_phone
from app.database import get_db
from app.models import (
    Patient,
    Visit,
    RetinalScan,
    Screening,
    PatientCreate,
    PatientUpdate,
    PatientResponse,
    PatientVisitScanSummary,
    PatientVisitSummary,
)

router = APIRouter(prefix="/patients", tags=["Patients & Clinic Intake"])


def _normalize_phone_digits(phone: Optional[str]) -> str:
    if not phone:
        return ""
    return re.sub(r"\D+", "", phone)


def _strip_sql_phone_chars(column):
    cleaned = func.coalesce(column, "")
    for ch in (" ", "-", "+", "(", ")", "."):
        cleaned = func.replace(cleaned, ch, "")
    return cleaned


def _extract_diabetes_type(history: Optional[str]) -> str:
    if not history:
        return "Type 2 Diabetes"
    low = history.lower()
    if "type 1" in low:
        return "Type 1 Diabetes"
    if "gestational" in low:
        return "Gestational Diabetes"
    if "pre-diab" in low or "prediab" in low:
        return "Pre-Diabetes"
    return "Type 2 Diabetes"


def _build_visit_history_payload(patient: Patient, db: Session) -> Tuple[int, List[PatientVisitSummary]]:
    visits = (
        db.query(Visit)
        .options(joinedload(Visit.retinal_scans))
        .filter(Visit.patient_id == patient.id)
        .order_by(asc(Visit.visit_date), asc(Visit.id))
        .all()
    )
    summaries: List[PatientVisitSummary] = []
    for idx, v in enumerate(visits, start=1):
        scans_payload: List[PatientVisitScanSummary] = []
        for sc in sorted(v.retinal_scans or [], key=lambda s: (0 if str(s.eye_side).upper() == "OD" else 1, s.id)):
            verified_grade = (
                sc.doctor_override_grade
                if sc.doctor_override_grade is not None
                else (sc.predicted_grade if sc.predicted_grade is not None else sc.ai_icdr_grade)
            )
            scans_payload.append(
                PatientVisitScanSummary(
                    scan_id=sc.id,
                    eye_side=sc.eye_side,
                    quality_status=sc.quality_status or ("PASS" if sc.image_quality_ok else "RETAKE_BLUR"),
                    ai_icdr_grade=int(sc.ai_icdr_grade or 0),
                    verified_grade=int(verified_grade or 0),
                    doctor_override_grade=sc.doctor_override_grade,
                    doctor_notes=sc.doctor_notes,
                    recommended_action=sc.recommended_action,
                    next_step_action=sc.recommended_action,
                    verified_at=sc.verified_at,
                    original_image_url=f"/api/v1/files/{Path(sc.original_image_path).name}" if sc.original_image_path else None,
                    gradcam_image_url=f"/api/v1/files/{Path(sc.gradcam_image_path).name}" if sc.gradcam_image_path else None,
                )
            )
        summaries.append(
            PatientVisitSummary(
                visit_id=v.id,
                visit_number=idx,
                visit_date=v.visit_date,
                status=v.status,
                priority_level=v.priority_level,
                next_followup_date=v.next_followup_date,
                scans=scans_payload,
            )
        )

    # Return newest-first chronological list while preserving ascending 1..N visit_number labels
    summaries.reverse()
    return len(visits), summaries


def _serialize_patient(patient: Patient, db: Session, include_visits: bool = True) -> PatientResponse:
    if include_visits:
        visit_count, ordered_visits = _build_visit_history_payload(patient, db)
        latest_date = ordered_visits[0].visit_date if ordered_visits else None
    else:
        visit_count = db.query(func.count(Visit.id)).filter(Visit.patient_id == patient.id).scalar() or 0
        latest_visit = (
            db.query(Visit.visit_date)
            .filter(Visit.patient_id == patient.id)
            .order_by(desc(Visit.visit_date))
            .first()
        )
        ordered_visits = []
        latest_date = latest_visit[0] if latest_visit else None

    return PatientResponse(
        id=patient.id,
        patient_code=patient.patient_code,
        full_name=patient.full_name,
        age=patient.age,
        gender=patient.gender,
        phone=patient.phone,
        address_or_village=patient.address_or_village,
        diabetes_type=_extract_diabetes_type(patient.diabetes_history),
        diabetes_years=patient.diabetes_years,
        diabetes_duration_years=patient.diabetes_years,
        blood_sugar=patient.blood_sugar,
        blood_sugar_mg_dl=patient.blood_sugar,
        blood_pressure=patient.blood_pressure,
        has_hypertension=bool(patient.has_hypertension),
        eye_symptoms=patient.eye_symptoms,
        prior_eye_treatment=patient.prior_eye_treatment,
        prior_treatment=patient.prior_eye_treatment,
        diabetes_history=patient.diabetes_history,
        visit_count=int(visit_count),
        latest_visit_date=latest_date,
        visits=ordered_visits,
        created_at=patient.created_at,
    )


@router.post(
    "",
    response_model=PatientResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create Clinic Patient Record (Auto-generates NX-YYYY-XXXX Code)"
)
def create_patient(payload: PatientCreate, db: Session = Depends(get_db)):
    """Persists a new clinic patient record into PostgreSQL with structured vitals and history."""
    clean_name = payload.full_name.strip()
    if not clean_name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Patient full_name is required.")

    clean_phone = normalize_e164_phone(payload.phone)
    custom_code = payload.patient_code.strip() if payload.patient_code else None
    if custom_code:
        existing_code = db.query(Patient).filter(Patient.patient_code == custom_code).first()
        if existing_code:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Unique Patient ID '{custom_code}' is already registered.",
            )

    history_parts = []
    if payload.diabetes_years is not None:
        history_parts.append(f"Diabetes {payload.diabetes_years:g} yrs")
    if payload.has_hypertension:
        history_parts.append("Hypertension")
    if payload.prior_eye_treatment:
        history_parts.append(f"Prior Tx: {payload.prior_eye_treatment.strip()}")
    history_str = payload.diabetes_history or (" | ".join(history_parts) if history_parts else "Type 2 Diabetes")

    patient_kwargs = dict(
        full_name=clean_name,
        age=payload.age,
        gender=payload.gender.strip(),
        phone=clean_phone,
        address_or_village=payload.address_or_village.strip() if payload.address_or_village else None,
        diabetes_years=payload.diabetes_years,
        blood_sugar=str(payload.blood_sugar).strip() if payload.blood_sugar is not None and str(payload.blood_sugar).strip() else None,
        blood_pressure=payload.blood_pressure.strip() if payload.blood_pressure else None,
        has_hypertension=bool(payload.has_hypertension),
        eye_symptoms=payload.eye_symptoms.strip() if payload.eye_symptoms else None,
        prior_eye_treatment=payload.prior_eye_treatment.strip() if payload.prior_eye_treatment else None,
        diabetes_history=history_str,
    )
    if custom_code:
        patient_kwargs["patient_code"] = custom_code

    patient = Patient(**patient_kwargs)
    db.add(patient)
    db.commit()
    db.refresh(patient)
    return _serialize_patient(patient, db)


@router.get(
    "",
    response_model=List[PatientResponse],
    summary="Search Repeat Patients by Phone Number, Code, or Name"
)
def search_patients(
    phone: Optional[str] = Query(None, description="Exact or partial phone or patient_code search for repeat patients"),
    q: Optional[str] = Query(None, description="Search by name, phone, or patient_code"),
    limit: int = Query(25, ge=1, le=100),
    db: Session = Depends(get_db),
):
    """Searches patients in PostgreSQL by normalized phone digits (stripping +91/spaces/hyphens), case-insensitive patient_code, or patient name."""
    query = db.query(Patient)
    stripped_phone = _strip_sql_phone_chars(Patient.phone)

    search_input = (phone or "").strip() or (q or "").strip()
    if search_input:
        digits = _normalize_phone_digits(search_input)
        filters = [
            Patient.phone.ilike(f"%{search_input}%"),
            func.lower(Patient.patient_code).ilike(f"%{search_input.lower()}%"),
            Patient.full_name.ilike(f"%{search_input}%"),
            Patient.address_or_village.ilike(f"%{search_input}%"),
        ]
        if digits and len(digits) >= 3:
            tail10 = digits[-10:] if len(digits) > 10 else digits
            filters.append(stripped_phone.ilike(f"%{digits}%"))
            filters.append(stripped_phone.ilike(f"%{tail10}%"))
            if len(tail10) >= 6:
                filters.append(stripped_phone.ilike(f"%{tail10[-6:]}%"))
        query = query.filter(or_(*filters))

    patients = query.order_by(desc(Patient.created_at)).limit(limit).all()

    if search_input:
        search_digits = _normalize_phone_digits(search_input)
        is_phone_query = (
            search_input.replace("+", "")
            .replace("-", "")
            .replace(" ", "")
            .replace("(", "")
            .replace(")", "")
            .replace(".", "")
            .isdigit()
        )
        if len(search_digits) >= 6 and is_phone_query:
            tail = search_digits[-10:]
            exact_phone_matches = [
                p for p in patients
                if _normalize_phone_digits(p.phone).endswith(tail)
                or tail in _normalize_phone_digits(p.phone)
                or search_digits in _normalize_phone_digits(p.phone)
            ]
            if exact_phone_matches:
                patients = exact_phone_matches

    return [_serialize_patient(p, db, include_visits=True) for p in patients]


@router.get(
    "/search",
    response_model=List[PatientResponse],
    summary="Lookup Repeat Patients by Phone or Patient ID"
)
def search_patients_alias(
    phone: Optional[str] = Query(None, description="Phone number, Unique Patient ID, or Name"),
    q: Optional[str] = Query(None, description="Search by name, phone, or patient_code"),
    limit: int = Query(25, ge=1, le=100),
    db: Session = Depends(get_db),
):
    return search_patients(phone=phone, q=q, limit=limit, db=db)


@router.get(
    "/{patient_identifier}/history",
    summary="Retrieve Chronological Visit & Scan History for Repeat-Patient Comparison"
)
def get_patient_visit_history(patient_identifier: str, db: Session = Depends(get_db)):
    ident = str(patient_identifier).strip()
    patient = None
    if ident.isdigit():
        patient = db.query(Patient).filter(Patient.id == int(ident)).first()
    if patient is None:
        patient = (
            db.query(Patient)
            .filter(func.lower(Patient.patient_code) == ident.lower())
            .first()
        )
    if patient is None:
        linked_screening = db.query(Screening).filter(Screening.record_id == ident).first()
        if linked_screening and linked_screening.patient_id:
            patient = db.query(Patient).filter(Patient.id == linked_screening.patient_id).first()

    if not patient:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Patient {patient_identifier} not found.")

    visits = (
        db.query(Visit)
        .options(joinedload(Visit.retinal_scans))
        .filter(Visit.patient_id == patient.id)
        .order_by(asc(Visit.visit_date), asc(Visit.id))
        .all()
    )

    visit_items = []
    for visit_num, v in enumerate(visits, start=1):
        scans_payload = []
        for sc in sorted(v.retinal_scans or [], key=lambda s: (0 if str(s.eye_side).upper() == "OD" else 1, s.id)):
            verified_grade = (
                sc.doctor_override_grade
                if sc.doctor_override_grade is not None
                else (sc.predicted_grade if sc.predicted_grade is not None else sc.ai_icdr_grade)
            )
            scans_payload.append({
                "scan_id": sc.id,
                "visit_id": sc.visit_id,
                "eye_side": sc.eye_side,
                "original_image_url": f"/api/v1/files/{Path(sc.original_image_path).name}" if sc.original_image_path else None,
                "gradcam_image_url": f"/api/v1/files/{Path(sc.gradcam_image_path).name}" if sc.gradcam_image_path else None,
                "quality_status": sc.quality_status or ("PASS" if sc.image_quality_ok else "RETAKE_BLUR"),
                "quality_score": float(sc.quality_score) if sc.quality_score is not None else 1.0,
                "ai_icdr_grade": sc.ai_icdr_grade,
                "predicted_grade": sc.predicted_grade,
                "prediction_set": list(sc.prediction_set or []),
                "uncertainty_score": float(sc.uncertainty_score or 0.0),
                "needs_doctor_review": bool(sc.needs_doctor_review),
                "doctor_override_grade": sc.doctor_override_grade,
                "verified_grade": verified_grade,
                "doctor_notes": sc.doctor_notes,
                "recommended_action": sc.recommended_action,
                "next_step_action": sc.recommended_action,
                "verified_at": sc.verified_at.isoformat() if sc.verified_at else None,
            })

        visit_items.append({
            "visit_id": v.id,
            "visit_number": visit_num,
            "visit_date": v.visit_date.isoformat() if v.visit_date else None,
            "status": v.status,
            "priority_level": v.priority_level,
            "next_followup_date": v.next_followup_date.isoformat() if v.next_followup_date else None,
            "reminder_called": bool(v.reminder_called),
            "reminded_at": v.reminded_at.isoformat() if v.reminded_at else None,
            "scans": scans_payload,
        })

    # Return newest-first chronological list while keeping accurate 1-based visit_number
    visit_items.reverse()

    return {
        "patient": _serialize_patient(patient, db, include_visits=True).model_dump(),
        "visit_count": len(visit_items),
        "visits": visit_items,
    }


@router.get(
    "/{patient_id}",
    response_model=PatientResponse,
    summary="Get Patient Details by ID"
)
def get_patient(patient_id: int, db: Session = Depends(get_db)):
    patient = db.query(Patient).filter(Patient.id == patient_id).first()
    if not patient:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Patient {patient_id} not found.")
    return _serialize_patient(patient, db)


@router.patch(
    "/{patient_id}",
    response_model=PatientResponse,
    summary="Update Existing Repeat Patient Vitals & History"
)
def update_patient(patient_id: int, payload: PatientUpdate, db: Session = Depends(get_db)):
    patient = db.query(Patient).filter(Patient.id == patient_id).first()
    if not patient:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Patient {patient_id} not found.")

    update_data = payload.model_dump(exclude_unset=True)
    for field, val in update_data.items():
        if field == "phone":
            val = normalize_e164_phone(val)
        elif field == "blood_sugar" and val is not None:
            val = str(val).strip() or None
        elif isinstance(val, str):
            val = val.strip() or None
        setattr(patient, field, val)

    db.commit()
    db.refresh(patient)
    return _serialize_patient(patient, db)

