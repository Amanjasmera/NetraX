import re
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc, or_, func
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Patient, Visit, PatientCreate, PatientUpdate, PatientResponse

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
    history_parts = []
    if payload.diabetes_years is not None:
        history_parts.append(f"Diabetes {payload.diabetes_years:g} yrs")
    if payload.has_hypertension:
        history_parts.append("Hypertension")
    if payload.prior_eye_treatment:
        history_parts.append(f"Prior Tx: {payload.prior_eye_treatment.strip()}")
    history_str = payload.diabetes_history or (" | ".join(history_parts) if history_parts else "Type 2 Diabetes")

    patient = Patient(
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
    phone: Optional[str] = Query(None, description="Exact or partial phone search for repeat patients"),
    q: Optional[str] = Query(None, description="Search by name, phone, or patient_code"),
    limit: int = Query(25, ge=1, le=100),
    db: Session = Depends(get_db),
):
    """Searches patients in PostgreSQL by phone number (for repeat clinic visits), name, or patient code."""
    query = db.query(Patient)

    if phone and phone.strip():
        raw_phone = phone.strip()
        digits = _normalize_phone_digits(raw_phone)
        filters = [Patient.phone.ilike(f"%{raw_phone}%")]
        if digits and len(digits) >= 4:
            # Also match stored formatted numbers by last 4-10 digits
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

    # Exact digit match refinement if a full phone search was provided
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

