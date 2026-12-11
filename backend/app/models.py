import uuid
from datetime import datetime, date
from typing import Optional, Dict, Any, List, Union, Literal
from sqlalchemy import (
    Column,
    String,
    Integer,
    Float,
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Text,
    JSON,
    event,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import relationship, synonym
from pydantic import BaseModel, Field, field_validator

from app.database import Base

# Use native JSONB on PostgreSQL while preserving SQLite JSON compatibility for local tests
JSONBCompat = JSON().with_variant(JSONB(), "postgresql")
QualityStatusLiteral = Literal["PASS", "RETAKE_BLUR", "RETAKE_DARK", "RETAKE_GLARE"]


# =====================================================================
# NORMALIZED RELATIONAL CLINIC & SCREENING SCHEMA (PostgreSQL)
# =====================================================================

class User(Base):
    """
    1. users table (Relational Clinic RBAC Schema):
       id (PK), full_name, email (unique), password_hash,
       role ('technician' | 'doctor' | 'admin' | compatibility 'user'), created_at.
    """
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    full_name = Column(String(120), nullable=False)
    email = Column(String(120), unique=True, nullable=False, index=True)
    password_hash = Column(String(255), nullable=False)
    role = Column(String(20), nullable=False, default="technician")
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow, index=True)

    # Compatibility / clinician licensing & digital signature attributes
    license_id = Column(String(60), nullable=True)
    username = Column(String(60), unique=True, nullable=True, index=True)
    license_number = Column(String(60), nullable=True)
    signature_data = Column(Text, nullable=True)
    is_verified = Column(Boolean, default=True)

    # ORM synonym so legacy code referencing User.hashed_password resolves cleanly
    hashed_password = synonym("password_hash")

    # Relationships
    created_visits = relationship(
        "Visit",
        foreign_keys="[Visit.technician_id]",
        back_populates="technician",
    )
    verified_scans = relationship(
        "RetinalScan",
        foreign_keys="[RetinalScan.doctor_id]",
        back_populates="doctor",
    )
    uploaded_screenings = relationship(
        "Screening",
        foreign_keys="[Screening.uploaded_by_id]",
        back_populates="uploaded_by",
    )
    reviewed_screenings = relationship(
        "Screening",
        foreign_keys="[Screening.reviewed_by_doctor_id]",
        back_populates="reviewed_by_doctor",
    )

    def __init__(self, **kwargs):
        if "hashed_password" in kwargs and "password_hash" not in kwargs:
            kwargs["password_hash"] = kwargs.pop("hashed_password")
        if "license_id" in kwargs and "license_number" not in kwargs:
            kwargs["license_number"] = kwargs["license_id"]
        elif "license_number" in kwargs and "license_id" not in kwargs:
            kwargs["license_id"] = kwargs["license_number"]

        if "name" in kwargs and "full_name" not in kwargs:
            kwargs["full_name"] = kwargs.pop("name")

        if "username" not in kwargs:
            if "email" in kwargs and kwargs["email"]:
                kwargs["username"] = kwargs["email"].split("@")[0]
            elif "full_name" in kwargs:
                kwargs["username"] = kwargs["full_name"].lower().replace(" ", "_")

        if "id" in kwargs and isinstance(kwargs["id"], str) and not kwargs["id"].isdigit():
            kwargs.pop("id")

        super().__init__(**kwargs)

    @property
    def name(self):
        return self.full_name


class Patient(Base):
    """
    2. patients table (Normalized Clinic Schema):
       id (PK), patient_code (NX-YYYY-XXXX), full_name, age, gender,
       phone (indexed), address_or_village, diabetes_years, blood_sugar,
       blood_pressure, has_hypertension, eye_symptoms, prior_eye_treatment, created_at.
    """
    __tablename__ = "patients"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    patient_code = Column(
        String(32),
        unique=True,
        nullable=False,
        index=True,
        default=lambda: f"NX-TMP-{uuid.uuid4().hex[:10]}",
    )
    full_name = Column(String(120), nullable=False, index=True)
    age = Column(Integer, nullable=False)
    gender = Column(String(20), nullable=False)
    phone = Column(String(30), nullable=True, index=True)
    address_or_village = Column(String(255), nullable=True)
    diabetes_years = Column(Float, nullable=True)
    blood_sugar = Column(String(50), nullable=True)
    blood_pressure = Column(String(50), nullable=True)
    has_hypertension = Column(Boolean, nullable=False, default=False)
    eye_symptoms = Column(Text, nullable=True)
    prior_eye_treatment = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow, index=True)

    # Compatibility summary column
    diabetes_history = Column(String(255), default="Type 2 Diabetes")

    # Synonyms keeping existing Python callers working cleanly
    name = synonym("full_name")
    symptoms = synonym("eye_symptoms")

    # Relationships
    visits = relationship("Visit", back_populates="patient", cascade="all, delete-orphan")
    screenings = relationship("Screening", back_populates="patient", cascade="all, delete-orphan")

    def __init__(self, **kwargs):
        if "name" in kwargs and "full_name" not in kwargs:
            kwargs["full_name"] = kwargs.pop("name")
        if "symptoms" in kwargs and "eye_symptoms" not in kwargs:
            kwargs["eye_symptoms"] = kwargs.pop("symptoms")
        if "blood_sugar" in kwargs and kwargs["blood_sugar"] is not None:
            kwargs["blood_sugar"] = str(kwargs["blood_sugar"])
        if "diabetes_history" not in kwargs:
            parts = []
            if kwargs.get("diabetes_years") is not None:
                parts.append(f"Diabetes {kwargs['diabetes_years']} yrs")
            if kwargs.get("has_hypertension"):
                parts.append("Hypertension")
            if kwargs.get("prior_eye_treatment"):
                parts.append(f"Prior Tx: {kwargs['prior_eye_treatment']}")
            kwargs["diabetes_history"] = " | ".join(parts) if parts else "Type 2 Diabetes"
        super().__init__(**kwargs)


@event.listens_for(Patient, "after_insert")
def _assign_patient_code(mapper, connection, target):
    """Auto-generates deterministic human-readable patient_code like NX-2026-0001."""
    if not target.patient_code or str(target.patient_code).startswith("NX-TMP-"):
        year = (target.created_at.year if target.created_at else datetime.utcnow().year)
        code = f"NX-{year}-{int(target.id):04d}"
        connection.execute(
            Patient.__table__.update()
            .where(Patient.__table__.c.id == target.id)
            .values(patient_code=code)
        )
        target.patient_code = code


class Visit(Base):
    """
    3. visits table (Clinic Visit Workflow):
       id (PK), patient_id (FK -> patients.id), technician_id (FK -> users.id),
       visit_date, priority_level ('high'|'moderate'|'normal'|'uncertain'),
       status ('pending_review'|'verified'), next_followup_date, created_at.
    """
    __tablename__ = "visits"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    patient_id = Column(Integer, ForeignKey("patients.id", ondelete="CASCADE"), nullable=False, index=True)
    technician_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    visit_date = Column(DateTime(timezone=True), default=datetime.utcnow, nullable=False, index=True)
    priority_level = Column(String(20), nullable=False, default="normal", index=True)
    status = Column(String(30), nullable=False, default="pending_review", index=True)
    next_followup_date = Column(Date, nullable=True)
    reminder_called = Column(Boolean, nullable=False, default=False)
    reminded_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow, index=True)

    # Relationships
    patient = relationship("Patient", back_populates="visits")
    technician = relationship("User", foreign_keys=[technician_id], back_populates="created_visits")
    retinal_scans = relationship("RetinalScan", back_populates="visit", cascade="all, delete-orphan")
    screenings = relationship("Screening", back_populates="visit")


class RetinalScan(Base):
    """
    4. retinal_scans table (Normalized Eye-Level AI Inference, Quality, Conformal Uncertainty & Summary):
       id (PK), visit_id (FK -> visits.id), eye_side ('OD'|'OS'),
       original_image_path, gradcam_image_path, image_quality_ok,
       quality_status ('PASS'|'RETAKE_BLUR'|'RETAKE_DARK'|'RETAKE_GLARE'), quality_score (0.0-1.0),
       ai_icdr_grade (0-4), predicted_grade (0-4, nullable on retake),
       prediction_set (JSONB/JSON array of ints e.g. [2, 3]), uncertainty_score,
       is_uncertain, needs_doctor_review, llm_clinical_summary,
       doctor_id (FK -> users.id, nullable), doctor_override_grade (0-4, nullable),
       doctor_notes, recommended_action, verified_at.
    """
    __tablename__ = "retinal_scans"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    visit_id = Column(Integer, ForeignKey("visits.id", ondelete="CASCADE"), nullable=False, index=True)
    eye_side = Column(String(10), nullable=False, default="OD")
    original_image_path = Column(String(500), nullable=False)
    gradcam_image_path = Column(String(500), nullable=True)
    image_quality_ok = Column(Boolean, nullable=False, default=True)
    quality_status = Column(String(32), nullable=False, default="PASS", index=True)
    quality_score = Column(Float, nullable=False, default=1.0)
    ai_icdr_grade = Column(Integer, nullable=False, default=0, index=True)
    predicted_grade = Column(Integer, nullable=True, default=None, index=True)
    prediction_set = Column(JSONBCompat, nullable=True, default=list)
    uncertainty_score = Column(Float, nullable=False, default=0.0)
    is_uncertain = Column(Boolean, nullable=False, default=False, index=True)
    needs_doctor_review = Column(Boolean, nullable=False, default=False, index=True)
    llm_clinical_summary = Column(Text, nullable=True)
    doctor_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    doctor_override_grade = Column(Integer, nullable=True)
    doctor_notes = Column(Text, nullable=True)
    recommended_action = Column(Text, nullable=True)
    verified_at = Column(DateTime(timezone=True), nullable=True)

    def __init__(self, **kwargs):
        q_status = kwargs.get("quality_status")
        if q_status is None:
            q_status = "PASS" if kwargs.get("image_quality_ok", True) else "RETAKE_BLUR"
            kwargs["quality_status"] = q_status

        if "image_quality_ok" not in kwargs:
            kwargs["image_quality_ok"] = (q_status == "PASS")

        if "quality_score" not in kwargs:
            kwargs["quality_score"] = 1.0 if q_status == "PASS" else 0.0

        # Synchronize legacy `ai_icdr_grade` <-> new `predicted_grade` cleanly
        if "predicted_grade" not in kwargs:
            if q_status == "PASS" and "ai_icdr_grade" in kwargs and kwargs["ai_icdr_grade"] is not None:
                kwargs["predicted_grade"] = kwargs["ai_icdr_grade"]
        elif "ai_icdr_grade" not in kwargs:
            kwargs["ai_icdr_grade"] = int(kwargs["predicted_grade"]) if kwargs["predicted_grade"] is not None else 0

        if "prediction_set" not in kwargs:
            pg = kwargs.get("predicted_grade")
            kwargs["prediction_set"] = [int(pg)] if pg is not None else []
        elif kwargs["prediction_set"] is None:
            kwargs["prediction_set"] = []

        if "needs_doctor_review" not in kwargs:
            kwargs["needs_doctor_review"] = bool(
                kwargs.get("is_uncertain", False) or (q_status != "PASS")
            )

        super().__init__(**kwargs)

    # Relationships
    visit = relationship("Visit", back_populates="retinal_scans")
    doctor = relationship("User", foreign_keys=[doctor_id], back_populates="verified_scans")
    screening = relationship("Screening", uselist=False, back_populates="retinal_scan")


# =====================================================================
# EXTENDED CLINICAL AUDIT & ACTIVE LEARNING TABLES
# =====================================================================

class Screening(Base):
    """
    Extended clinical screening record table linking Patient/Visit/RetinalScan
    with Predictions, Lesions, Active Learning logs, and Clinic Devices.
    """
    __tablename__ = "screenings"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    record_id = Column(String(64), unique=True, index=True, default=lambda: str(uuid.uuid4()))
    patient_id = Column(Integer, ForeignKey("patients.id", ondelete="CASCADE"), nullable=False, index=True)
    visit_id = Column(Integer, ForeignKey("visits.id", ondelete="SET NULL"), nullable=True, index=True)
    retinal_scan_id = Column(Integer, ForeignKey("retinal_scans.id", ondelete="SET NULL"), nullable=True, index=True)
    eye_side = Column(String(50), nullable=False, default="Right Eye (OD)")
    icdr_grade = Column(Integer, nullable=False, default=0, index=True)
    stage_label = Column(String(80), nullable=False, default="No DR")
    model_confidence = Column(Float, nullable=False, default=0.0)
    entropy = Column(Float, default=0.0)
    epistemic_uncertainty = Column(Float, default=0.0)
    aleatoric_uncertainty = Column(Float, default=0.0)
    hard_exudates = Column(Integer, default=0)
    soft_exudates = Column(Integer, default=0)
    approval_status = Column(String(50), default="AUTO_APPROVED", index=True)
    clinician_notes = Column(Text, nullable=True)
    raw_image_url = Column(String(500), nullable=True)
    heatmap_image_url = Column(String(500), nullable=True)
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow, index=True)

    # RBAC Audit Links
    uploaded_by_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    reviewed_by_doctor_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    device_id = Column(Integer, ForeignKey("clinic_devices.id", ondelete="SET NULL"), nullable=True, index=True)

    # Doctor Review & Contact Workflow
    patient_phone = Column(String(30), nullable=True)
    patient_email = Column(String(120), nullable=True)
    review_requested = Column(Boolean, default=False, index=True)
    review_status = Column(String(50), default="NOT_REQUESTED", index=True)
    doctor_suggestion = Column(Text, nullable=True)
    doctor_contact_info = Column(String(120), nullable=True)
    reviewed_at = Column(DateTime(timezone=True), nullable=True)
    doctor_final_grade = Column(Integer, nullable=True)
    ai_overridden = Column(Boolean, default=False, index=True)

    # Pipeline & audit columns
    raw_image_path = Column(String(500), nullable=True)
    preprocessed_image_path = Column(String(500), nullable=True)
    iqa_passed = Column(Boolean, default=False, index=True)
    blur_score = Column(Float, default=0.0)
    illumination_score = Column(Float, default=0.0)
    contrast_score = Column(Float, default=0.0)
    fov_score = Column(Float, default=0.0)
    iqa_error_codes = Column(JSON, default=list)
    iqa_feedback = Column(String(500), default="")
    recapture_instructions = Column(String(500), default="")
    predicted_grade = Column(Integer, nullable=True, index=True)
    grade_name = Column(String(80), nullable=True)
    confidence = Column(Float, nullable=True)
    uncertainty_score = Column(Float, default=0.0)
    requires_manual_doctor_review = Column(Boolean, default=False, index=True)
    referral_urgency = Column(String(50), default="ROUTINE", index=True)
    status = Column(String(50), default="ANALYZED", index=True)
    doctor_notes = Column(Text, nullable=True)
    systemic_risk = Column(String(120), default="Low Systemic Risk")
    next_screening_interval = Column(String(120), default="12 Months")

    # Relationships
    patient = relationship("Patient", back_populates="screenings")
    visit = relationship("Visit", back_populates="screenings")
    retinal_scan = relationship("RetinalScan", back_populates="screening")
    prediction = relationship(
        "Prediction",
        uselist=False,
        back_populates="screening",
        cascade="all, delete-orphan",
        primaryjoin="Screening.record_id == Prediction.screening_id",
        foreign_keys="[Prediction.screening_id]",
    )
    lesion = relationship(
        "Lesion",
        uselist=False,
        back_populates="screening",
        cascade="all, delete-orphan",
        primaryjoin="Screening.record_id == Lesion.screening_id",
        foreign_keys="[Lesion.screening_id]",
    )
    doctor_review = relationship(
        "DoctorReview",
        uselist=False,
        back_populates="screening",
        cascade="all, delete-orphan",
        primaryjoin="Screening.record_id == DoctorReview.screening_id",
        foreign_keys="[DoctorReview.screening_id]",
    )
    active_learning_logs = relationship(
        "ActiveLearningLog",
        back_populates="screening",
        cascade="all, delete-orphan",
        primaryjoin="Screening.record_id == ActiveLearningLog.screening_id",
        foreign_keys="[ActiveLearningLog.screening_id]",
    )
    audit_logs = relationship(
        "AuditLog",
        back_populates="screening",
        cascade="all, delete-orphan",
        primaryjoin="Screening.record_id == AuditLog.screening_id",
        foreign_keys="[AuditLog.screening_id]",
    )
    uploaded_by = relationship("User", foreign_keys=[uploaded_by_id], back_populates="uploaded_screenings")
    reviewed_by_doctor = relationship("User", foreign_keys=[reviewed_by_doctor_id], back_populates="reviewed_screenings")

    def __init__(self, **kwargs):
        if "record_id" not in kwargs:
            if "id" in kwargs and isinstance(kwargs["id"], str):
                kwargs["record_id"] = kwargs.pop("id")
            else:
                kwargs["record_id"] = str(uuid.uuid4())
        elif "id" in kwargs and isinstance(kwargs["id"], str):
            kwargs["record_id"] = kwargs.pop("id")

        if "icdr_grade" in kwargs and "predicted_grade" not in kwargs:
            kwargs["predicted_grade"] = kwargs["icdr_grade"]
        elif "predicted_grade" in kwargs and "icdr_grade" not in kwargs:
            kwargs["icdr_grade"] = kwargs["predicted_grade"]

        if "stage_label" in kwargs and "grade_name" not in kwargs:
            kwargs["grade_name"] = kwargs["stage_label"]
        elif "grade_name" in kwargs and "stage_label" not in kwargs:
            kwargs["stage_label"] = kwargs["grade_name"]

        if "model_confidence" in kwargs and "confidence" not in kwargs:
            kwargs["confidence"] = kwargs["model_confidence"]
        elif "confidence" in kwargs and "model_confidence" not in kwargs:
            kwargs["model_confidence"] = kwargs["confidence"]

        if "entropy" in kwargs and "uncertainty_score" not in kwargs:
            kwargs["uncertainty_score"] = kwargs["entropy"]
        elif "uncertainty_score" in kwargs and "entropy" not in kwargs:
            kwargs["entropy"] = kwargs["uncertainty_score"]

        if "clinician_notes" in kwargs and "doctor_notes" not in kwargs:
            kwargs["doctor_notes"] = kwargs["clinician_notes"]
        elif "doctor_notes" in kwargs and "clinician_notes" not in kwargs:
            kwargs["clinician_notes"] = kwargs["doctor_notes"]

        if "approval_status" not in kwargs:
            if kwargs.get("requires_manual_doctor_review"):
                kwargs["approval_status"] = "MANUAL_REVIEW_REQUIRED"
            elif kwargs.get("status") == "Doctor Verified":
                kwargs["approval_status"] = "CLINICIAN_SIGNED_OFF"
            else:
                kwargs["approval_status"] = "AUTO_APPROVED"

        super().__init__(**kwargs)

    @property
    def lesion_summary(self):
        """Backward compatibility alias for lesion relationship."""
        return self.lesion


class Lesion(Base):
    """Microvasculature suspected lesion summary table."""
    __tablename__ = "lesions"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    screening_id = Column(String(64), ForeignKey("screenings.record_id", ondelete="CASCADE"), nullable=False, unique=True, index=True)
    microaneurysm_count = Column(Integer, default=0)
    hemorrhage_count = Column(Integer, default=0)
    hard_exudate_count = Column(Integer, default=0)
    soft_exudate_count = Column(Integer, default=0)
    mask_url = Column(String(500), nullable=True)

    mask_path = Column(String(500), nullable=True)
    classification_note = Column(String(255), default="Suspected lesion candidates")
    method = Column(String(80), default="OPENCV_MORPHOLOGICAL_FALLBACK")
    is_verified_model = Column(Boolean, default=False)

    screening = relationship(
        "Screening",
        back_populates="lesion",
        primaryjoin="Screening.record_id == Lesion.screening_id",
        foreign_keys="[Lesion.screening_id]",
    )


LesionSummary = Lesion


class DoctorReview(Base):
    """Ophthalmologist clinical verification log."""
    __tablename__ = "doctor_reviews"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    screening_id = Column(String(64), ForeignKey("screenings.record_id", ondelete="CASCADE"), nullable=False, unique=True, index=True)
    doctor_name = Column(String(120), nullable=False)
    doctor_license = Column(String(60), default="MCI-REG-AI")
    confirmed_grade = Column(Integer, nullable=False)
    was_overridden = Column(Boolean, default=False)
    referral_recommendation = Column(String(255), default="Specialist ophthalmologist consultation")
    clinical_notes = Column(Text, default="")
    reviewed_at = Column(DateTime, default=datetime.utcnow)

    screening = relationship(
        "Screening",
        back_populates="doctor_review",
        primaryjoin="Screening.record_id == DoctorReview.screening_id",
        foreign_keys="[DoctorReview.screening_id]",
    )


class ActiveLearningLog(Base):
    """Clinician-verified samples logged for continual PyTorch fine-tuning."""
    __tablename__ = "active_learning_logs"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    screening_id = Column(String(64), ForeignKey("screenings.record_id", ondelete="CASCADE"), nullable=False, index=True)
    verified_label = Column(Integer, nullable=False)
    dataset_tag = Column(String(100), default="Indore_Hub_Active_v1.1", nullable=False)
    ai_predicted_grade = Column(Integer, nullable=True)
    was_overridden = Column(Boolean, default=False)
    doctor_name = Column(String(120), nullable=True)
    clinical_notes = Column(Text, default="")
    uncertainty_score = Column(Float, default=0.0)
    image_path = Column(String(500), nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow, index=True)

    screening = relationship(
        "Screening",
        back_populates="active_learning_logs",
        primaryjoin="Screening.record_id == ActiveLearningLog.screening_id",
        foreign_keys="[ActiveLearningLog.screening_id]",
    )


class Prediction(Base):
    """Deep Learning Model Prediction details & probability distribution."""
    __tablename__ = "predictions"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    screening_id = Column(String(64), ForeignKey("screenings.record_id", ondelete="CASCADE"), nullable=False, unique=True)
    predicted_grade = Column(Integer, nullable=False, index=True)
    grade_name = Column(String(80), nullable=False)
    confidence = Column(Float, nullable=False)
    class_probabilities = Column(JSON, nullable=False)
    entropy = Column(Float, default=0.0)
    uncertainty_score = Column(Float, default=0.0)
    requires_manual_doctor_review = Column(Boolean, default=False)
    epistemic_uncertainty = Column(Float, default=0.0)
    aleatoric_uncertainty = Column(Float, default=0.0)
    confidence_interval = Column(JSON, nullable=True)
    inference_time_ms = Column(Float, default=0.0)
    temperature = Column(Float, default=1.0)
    gradcam_path = Column(String(500), nullable=True)
    model_status = Column(String(80), default="VERIFIED_TRAINED_CHECKPOINT")
    model_provenance = Column(String(200), default="EfficientNet-B0 (APTOS 2019 Checkpoint)")
    is_verified_checkpoint = Column(Boolean, default=True)

    screening = relationship(
        "Screening",
        back_populates="prediction",
        primaryjoin="Screening.record_id == Prediction.screening_id",
        foreign_keys="[Prediction.screening_id]",
    )


class AuditLog(Base):
    """Audit log for traceability and clinical regulatory governance."""
    __tablename__ = "audit_logs"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    screening_id = Column(String(64), ForeignKey("screenings.record_id", ondelete="CASCADE"), nullable=False, index=True)
    event_type = Column(String(50), nullable=False)
    details = Column(String(500), default="")
    timestamp = Column(DateTime, default=datetime.utcnow, index=True)

    screening = relationship(
        "Screening",
        back_populates="audit_logs",
        primaryjoin="Screening.record_id == AuditLog.screening_id",
        foreign_keys="[AuditLog.screening_id]",
    )


class ClinicDevice(Base):
    """Registered clinic imaging hardware linked to doctor user accounts."""
    __tablename__ = "clinic_devices"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    doctor_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    device_name = Column(String(120), nullable=False)
    device_model = Column(String(120), nullable=False)
    connection_type = Column(String(40), nullable=False, default="USB_LIVE_CAMERA")
    device_api_key = Column(String(80), unique=True, nullable=False, index=True)
    status = Column(String(20), nullable=False, default="ONLINE")
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow, index=True)

    doctor = relationship("User", backref="clinic_devices")


# =====================================================================
# PYDANTIC DATA TRANSFER OBJECTS (SCHEMAS)
# =====================================================================

class PatientCreate(BaseModel):
    patient_code: Optional[str] = None
    full_name: str
    age: int = Field(..., ge=0, le=125)
    gender: str
    phone: Optional[str] = None
    address_or_village: Optional[str] = None
    diabetes_years: Optional[float] = Field(None, ge=0, le=100)
    blood_sugar: Optional[Union[str, float]] = None
    blood_pressure: Optional[str] = None
    has_hypertension: bool = False
    eye_symptoms: Optional[str] = None
    prior_eye_treatment: Optional[str] = None
    diabetes_history: Optional[str] = "Type 2 Diabetes"


class PatientUpdate(BaseModel):
    patient_code: Optional[str] = None
    full_name: Optional[str] = None
    age: Optional[int] = Field(None, ge=0, le=125)
    gender: Optional[str] = None
    phone: Optional[str] = None
    address_or_village: Optional[str] = None
    diabetes_years: Optional[float] = Field(None, ge=0, le=100)
    blood_sugar: Optional[Union[str, float]] = None
    blood_pressure: Optional[str] = None
    has_hypertension: Optional[bool] = None
    eye_symptoms: Optional[str] = None
    prior_eye_treatment: Optional[str] = None
    diabetes_history: Optional[str] = None


class PatientVisitScanSummary(BaseModel):
    scan_id: int
    eye_side: str
    quality_status: str = "PASS"
    ai_icdr_grade: int = 0
    verified_grade: int = 0
    doctor_override_grade: Optional[int] = None
    doctor_notes: Optional[str] = None
    recommended_action: Optional[str] = None
    next_step_action: Optional[str] = None
    verified_at: Optional[datetime] = None
    original_image_url: Optional[str] = None
    gradcam_image_url: Optional[str] = None


class PatientVisitSummary(BaseModel):
    visit_id: int
    visit_number: int
    visit_date: datetime
    status: str
    priority_level: str
    next_followup_date: Optional[date] = None
    scans: List[PatientVisitScanSummary] = []


class PatientResponse(BaseModel):
    id: Union[str, int]
    patient_code: Optional[str] = None
    full_name: str
    age: int
    gender: str
    phone: Optional[str] = None
    address_or_village: Optional[str] = None
    diabetes_type: Optional[str] = "Type 2 Diabetes"
    diabetes_years: Optional[float] = None
    diabetes_duration_years: Optional[float] = None
    blood_sugar: Optional[str] = None
    blood_sugar_mg_dl: Optional[str] = None
    blood_pressure: Optional[str] = None
    has_hypertension: bool = False
    eye_symptoms: Optional[str] = None
    prior_eye_treatment: Optional[str] = None
    prior_treatment: Optional[str] = None
    diabetes_history: Optional[str] = "Type 2 Diabetes"
    visit_count: Optional[int] = None
    latest_visit_date: Optional[datetime] = None
    visits: List[PatientVisitSummary] = []
    created_at: datetime

    class Config:
        from_attributes = True


class IqaResult(BaseModel):
    status: str = "PASS"
    score: float = 1.0
    reason: str = ""
    passed: bool
    error_codes: List[str] = []
    blur_score: float
    illumination_score: float
    contrast_score: float
    fov_score: float = 0.0
    glare_pct: float = 0.0
    feedback: str
    recapture_instructions: str


class PredictionResponse(BaseModel):
    predicted_grade: int
    grade_name: str
    confidence: float
    confidence_pct: float = 0.0
    class_probabilities: Dict[str, float]
    entropy: float
    uncertainty_score: float = 0.0
    uncertainty_pct: float = 0.0
    prediction_set: Optional[List[int]] = None
    requires_manual_doctor_review: bool = False
    needs_doctor_review: bool = False
    epistemic_uncertainty: float = 0.0
    aleatoric_uncertainty: float = 0.0
    confidence_interval: Optional[Dict[str, Any]] = None
    inference_time_ms: float
    temperature: float
    gradcam_url: Optional[str] = None
    model_status: str
    model_provenance: str
    is_verified_checkpoint: bool


class LesionResponse(BaseModel):
    microaneurysm_count: int
    hemorrhage_count: int
    hard_exudate_count: int
    soft_exudate_count: int
    mask_url: Optional[str] = None
    classification_note: str = "Suspected lesion candidates"
    method: str = "OPENCV_MORPHOLOGICAL_FALLBACK"
    is_verified_model: bool = False


class DoctorReviewCreate(BaseModel):
    doctor_name: str
    doctor_license: Optional[str] = "MCI-REG-AI"
    confirmed_grade: int
    referral_recommendation: Optional[str] = "Specialist ophthalmologist consultation"
    clinical_notes: Optional[str] = ""
    dataset_tag: Optional[str] = "Indore_Hub_Active_v1.1"


class DoctorReviewResponse(DoctorReviewCreate):
    id: str
    was_overridden: bool
    reviewed_at: datetime
    dataset_tag: Optional[str] = "Indore_Hub_Active_v1.1"

    class Config:
        from_attributes = True


class ActiveLearningLogResponse(BaseModel):
    id: str
    screening_id: str
    verified_label: int
    dataset_tag: str
    ai_predicted_grade: Optional[int] = None
    was_overridden: bool = False
    doctor_name: Optional[str] = None
    clinical_notes: Optional[str] = ""
    uncertainty_score: Optional[float] = 0.0
    image_path: Optional[str] = None
    updated_at: datetime

    class Config:
        from_attributes = True


class BilingualExplanation(BaseModel):
    en: str
    hi: str


def _normalize_prediction_set(value: Any) -> List[int]:
    """Ensures prediction_set is always returned as a deduplicated sorted list of ICDR grades [0..4]."""
    if value is None:
        return []
    if not isinstance(value, (list, tuple)):
        raise ValueError("prediction_set must be a list of ICDR grade integers (0-4).")
    normalized: List[int] = []
    for item in value:
        grade = int(item)
        if grade < 0 or grade > 4:
            raise ValueError(f"prediction_set grade {grade} must be between 0 and 4.")
        if grade not in normalized:
            normalized.append(grade)
    return normalized


class ClinicalSummaryOutput(BaseModel):
    clinical_impression: str
    patient_explanation: str
    recommended_next_step: str
    source: str = "template_fallback"


class RetinalScanCreate(BaseModel):
    """Request schema for creating a retinal_scans record with IQA, conformal prediction set & AI summary."""
    visit_id: int
    eye_side: str = Field("OD", description="'OD' or 'OS'")
    original_image_path: str
    gradcam_image_path: Optional[str] = None
    image_quality_ok: Optional[bool] = None
    quality_status: QualityStatusLiteral = "PASS"
    quality_score: float = Field(1.0, ge=0.0, le=1.0)
    ai_icdr_grade: Optional[int] = Field(None, ge=0, le=4)
    predicted_grade: Optional[int] = Field(None, ge=0, le=4)
    prediction_set: List[int] = Field(default_factory=list)
    uncertainty_score: float = Field(0.0, ge=0.0)
    is_uncertain: Optional[bool] = None
    needs_doctor_review: bool = False
    llm_clinical_summary: Optional[str] = None

    @field_validator("prediction_set", mode="before")
    @classmethod
    def validate_prediction_set(cls, v: Any) -> List[int]:
        return _normalize_prediction_set(v)


class RetinalScanSummary(BaseModel):
    id: int
    visit_id: int
    eye_side: str
    original_image_path: str
    gradcam_image_path: Optional[str] = None
    original_image_url: Optional[str] = None
    gradcam_image_url: Optional[str] = None
    image_quality_ok: bool = True
    quality_status: QualityStatusLiteral = "PASS"
    quality_score: float = Field(1.0, ge=0.0, le=1.0)
    ai_icdr_grade: int = 0
    predicted_grade: Optional[int] = Field(None, ge=0, le=4)
    prediction_set: List[int] = Field(default_factory=list)
    uncertainty_score: float = 0.0
    is_uncertain: bool = False
    needs_doctor_review: bool = False
    llm_clinical_summary: Optional[str] = None
    clinical_summary: Optional[ClinicalSummaryOutput] = None
    doctor_id: Optional[int] = None
    doctor_override_grade: Optional[int] = None
    doctor_notes: Optional[str] = None
    recommended_action: Optional[str] = None
    verified_at: Optional[datetime] = None
    screening_record_id: Optional[str] = None

    @field_validator("quality_status", mode="before")
    @classmethod
    def default_quality_status(cls, v: Any) -> str:
        allowed = {"PASS", "RETAKE_BLUR", "RETAKE_DARK", "RETAKE_GLARE"}
        if isinstance(v, str) and v in allowed:
            return v
        return "PASS"

    @field_validator("quality_score", mode="before")
    @classmethod
    def default_quality_score(cls, v: Any) -> float:
        if v is None:
            return 1.0
        return max(0.0, min(1.0, float(v)))

    @field_validator("prediction_set", mode="before")
    @classmethod
    def validate_prediction_set(cls, v: Any) -> List[int]:
        return _normalize_prediction_set(v)

    @field_validator("needs_doctor_review", mode="before")
    @classmethod
    def default_needs_doctor_review(cls, v: Any) -> bool:
        return bool(v) if v is not None else False

    class Config:
        from_attributes = True


RetinalScanResponse = RetinalScanSummary


class VisitResponse(BaseModel):
    id: int
    patient_id: int
    technician_id: Optional[int] = None
    visit_date: datetime
    priority_level: str
    status: str
    next_followup_date: Optional[date] = None
    reminder_called: bool = False
    reminded_at: Optional[datetime] = None
    created_at: datetime
    scans: List[RetinalScanSummary] = []

    class Config:
        from_attributes = True


class FollowUpItem(BaseModel):
    visit_id: int
    patient_id: int
    patient_code: Optional[str] = None
    full_name: str
    phone: Optional[str] = None
    patient_email: Optional[str] = None
    last_verified_grade: Optional[int] = None
    recommended_action: Optional[str] = None
    next_followup_date: date
    is_overdue: bool = False
    reminder_called: bool = False
    reminded_at: Optional[datetime] = None
    visit_status: str
    is_reviewed: bool = False
    report_token: Optional[str] = None
    scans: List[RetinalScanSummary] = []


class VisitReminderUpdatePayload(BaseModel):
    reminder_called: Optional[bool] = None


class VisitSendReportPayload(BaseModel):
    recipient_email: str = Field(..., min_length=5, max_length=160)
    custom_message: Optional[str] = Field(None, max_length=2000)


class VisitSendWhatsAppPayload(BaseModel):
    phone_number: Optional[str] = Field(None, max_length=32)


class DoctorSignatureUpdatePayload(BaseModel):
    signature_data: str = Field(..., min_length=20)


class ScanVerifyPayload(BaseModel):
    doctor_override_grade: Optional[int] = Field(None, ge=0, le=4)
    doctor_notes: str = Field(..., min_length=2)
    recommended_action: Optional[str] = None
    next_followup_date: Optional[Union[date, str]] = None
    review_status: Optional[str] = None
    doctor_contact_info: Optional[str] = None
    needs_doctor_review: Optional[bool] = None
    llm_clinical_summary: Optional[str] = None


class ScreeningDetailResponse(BaseModel):
    id: str
    record_id: Optional[str] = None
    patient: PatientResponse
    visit_id: Optional[int] = None
    scan_id: Optional[int] = None
    priority_level: Optional[str] = None
    next_followup_date: Optional[Union[date, str]] = None
    recommended_action: Optional[str] = None
    doctor_override_grade: Optional[int] = None
    is_uncertain: bool = False
    quality_status: QualityStatusLiteral = "PASS"
    quality_score: float = Field(1.0, ge=0.0, le=1.0)
    predicted_grade: Optional[int] = Field(None, ge=0, le=4)
    prediction_set: List[int] = Field(default_factory=list)
    needs_doctor_review: bool = False
    llm_clinical_summary: Optional[str] = None
    clinical_summary: Optional[ClinicalSummaryOutput] = None
    eye_side: str
    raw_image_url: str
    preprocessed_image_url: Optional[str] = None
    iqa: IqaResult
    prediction: Optional[PredictionResponse] = None
    lesions: Optional[LesionResponse] = None
    doctor_review: Optional[DoctorReviewResponse] = None
    referral_urgency: str
    status: str
    created_at: datetime
    report_pdf_url: Optional[str] = None

    # Clinical Stratification & Uncertainty Fields
    confidence_pct: float = 0.0
    uncertainty_score: float = 0.0
    uncertainty_pct: float = 0.0
    requires_manual_doctor_review: bool = False
    systemic_risk: str = "Low Systemic Risk"
    next_screening_interval: str = "12 Months (Annual Screening)"
    bilingual_explanation: Optional[BilingualExplanation] = None
    patient_phone: Optional[str] = None
    patient_email: Optional[str] = None
    review_requested: bool = False
    review_status: str = "NOT_REQUESTED"
    doctor_suggestion: Optional[str] = None
    doctor_contact_info: Optional[str] = None
    reviewed_at: Optional[Union[datetime, str]] = None
    reviewed_by_doctor_name: Optional[str] = None
    doctor_final_grade: Optional[int] = None
    ai_overridden: bool = False

    class Config:
        from_attributes = True


class UserRegisterRequest(BaseModel):
    full_name: str
    email: str
    password: str
    role: str = "technician"
    license_id: Optional[str] = None
    username: Optional[str] = None
    license_number: Optional[str] = None


class UserLoginRequest(BaseModel):
    password: str
    email: Optional[str] = None
    username: Optional[str] = None
    role: Optional[str] = None


class UserProfileUpdateRequest(BaseModel):
    full_name: Optional[str] = None
    email: Optional[str] = None
    role: Optional[str] = None
    license_id: Optional[str] = None
    license_number: Optional[str] = None
    current_password: Optional[str] = None
    new_password: Optional[str] = None


class UserResponse(BaseModel):
    id: Union[int, str]
    full_name: str
    email: str
    role: str
    license_id: Optional[str] = None
    license_number: Optional[str] = None
    username: Optional[str] = None
    signature_data: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


class AuthResponse(BaseModel):
    access_token: str
    token: str
    token_type: str = "bearer"
    role: str
    full_name: str
    user: UserResponse


# Backwards compatibility aliases
ScreeningRecord = Screening
ScreeningRecords = Screening
