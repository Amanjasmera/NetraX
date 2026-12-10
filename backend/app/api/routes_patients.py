from pathlib import Path
import re
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc, or_, func
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Patient, Visit, RetinalScan, PatientCreate, PatientUpdate, PatientResponse

router = APIRouter(prefix="/patients", tags=["Patients & Clinic Intake"])


def _normalize_phone_digits(phone: Optional[str]) -> str:
    if not phone:
        return ""
    return re.sub(r"\D+", "", phone)


def _serialize_patient(patient: Patient, db: Session) -> PatientResponse:
    visit_count = db.query(func.count(Visit.id)).filter(Visit.patient_id == patient.id).scalar() or 0
    latest_visit = (
        db.query(Visit.visit_date)
        .filter(Visit.patient_id == patient.id)
        .order_by(desc(Visit.visit_date))
        .first()
    )
    return PatientResponse(
        id=patient.id,
        patient_code=patient.patient_code,
        full_name=patient.full_name,
        age=patient.age,
        gender=patient.gender,
        phone=patient.phone,
        address_or_village=patient.address_or_village,
        diabetes_years=patient.diabetes_years,
        blood_sugar=patient.blood_sugar,
        blood_pressure=patient.blood_pressure,
        has_hypertension=bool(patient.has_hypertension),
        eye_symptoms=patient.eye_symptoms,
        prior_eye_treatment=patient.prior_eye_treatment,
        diabetes_history=patient.diabetes_history,
        visit_count=int(visit_count),
        latest_visit_date=latest_visit[0] if latest_visit else None,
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

    clean_phone = payload.phone.strip() if payload.phone else None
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
    """Searches patients in PostgreSQL by phone number (for repeat clinic visits), name, or patient code."""
    query = db.query(Patient)

    if phone and phone.strip():
        raw_phone = phone.strip()
        digits = _normalize_phone_digits(raw_phone)
        filters = [
            Patient.phone.ilike(f"%{raw_phone}%"),
            Patient.patient_code.ilike(f"%{raw_phone}%"),
            Patient.full_name.ilike(f"%{raw_phone}%"),
        ]
        if digits and len(digits) >= 4:
            tail = digits[-10:] if len(digits) > 10 else digits
            filters.append(Patient.phone.ilike(f"%{tail}%"))
            filters.append(Patient.phone.ilike(f"%{digits[-4:]}%"))
        query = query.filter(or_(*filters))

    if q and q.strip():
        term = f"%{q.strip()}%"
        query = query.filter(
            or_(
                Patient.full_name.ilike(term),
                Patient.phone.ilike(term),
                Patient.patient_code.ilike(term),
                Patient.address_or_village.ilike(term),
            )
        )

    patients = query.order_by(desc(Patient.created_at)).limit(limit).all()

    if phone and phone.strip():
        search_digits = _normalize_phone_digits(phone)
        if len(search_digits) >= 6:
            exact = [
                p for p in patients
                if _normalize_phone_digits(p.phone).endswith(search_digits[-10:])
                or search_digits in _normalize_phone_digits(p.phone)
            ]
            if exact:
                patients = exact

    return [_serialize_patient(p, db) for p in patients]


@router.get(
    "/search",
    response_model=List[PatientResponse],
    summary="Lookup Repeat Patients by Phone or Patient ID"
)
def search_patients_alias(
    phone: Optional[str] = Query(None, description="Phone number or Unique Patient ID"),
    q: Optional[str] = Query(None, description="Search by name, phone, or patient_code"),
    limit: int = Query(25, ge=1, le=100),
    db: Session = Depends(get_db),
):
    return search_patients(phone=phone, q=q, limit=limit, db=db)


@router.get(
    "/{patient_id}/history",
    summary="Retrieve Chronological Visit & Scan History for Repeat-Patient Comparison"
)
def get_patient_visit_history(patient_id: int, db: Session = Depends(get_db)):
    patient = db.query(Patient).filter(Patient.id == patient_id).first()
    if not patient:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Patient {patient_id} not found.")

    visits = (
        db.query(Visit)
        .filter(Visit.patient_id == patient.id)
        .order_by(desc(Visit.visit_date), desc(Visit.id))
        .all()
    )

    visit_items = []
    for v in visits:
        scans_payload = []
        for sc in sorted(v.retinal_scans or [], key=lambda s: (0 if s.eye_side == "OD" else 1, s.id)):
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
                "verified_at": sc.verified_at.isoformat() if sc.verified_at else None,
            })

        visit_items.append({
            "visit_id": v.id,
            "visit_date": v.visit_date.isoformat() if v.visit_date else None,
            "status": v.status,
            "priority_level": v.priority_level,
            "next_followup_date": v.next_followup_date.isoformat() if v.next_followup_date else None,
            "reminder_called": bool(v.reminder_called),
            "reminded_at": v.reminded_at.isoformat() if v.reminded_at else None,
            "scans": scans_payload,
        })

    return {
        "patient": _serialize_patient(patient, db).model_dump(),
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
        if field == "blood_sugar" and val is not None:
            val = str(val).strip() or None
        elif isinstance(val, str):
            val = val.strip() or None
        setattr(patient, field, val)

    db.commit()
    db.refresh(patient)
    return _serialize_patient(patient, db)

