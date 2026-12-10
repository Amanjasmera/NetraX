import os
import re
import sys
import uuid
from datetime import date, datetime
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.core.auth import hash_password  # noqa: E402
from app.database import SessionLocal, init_db, resolve_database_url  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Patient, RetinalScan, User, Visit  # noqa: E402


def _load_sample_fundus_bytes(filename: str = "sample_moderate_grade2.jpg") -> bytes:
    """Loads a realistic retinal sample image (fallback to crisp synthetic texture if absent)."""
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / filename
    if sample_path.exists():
        return sample_path.read_bytes()

    img = np.zeros((512, 512, 3), dtype=np.uint8)
    rng = np.random.default_rng(42)
    noise = rng.integers(-25, 25, (512, 512, 3), dtype=np.int16)
    cv2.circle(img, (256, 256), 215, (25, 85, 195), -1)
    mask = img[:, :, 2] > 0
    textured = np.clip(img.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    img[mask] = textured[mask]
    cv2.circle(img, (185, 250), 38, (180, 235, 255), -1)
    cv2.circle(img, (325, 258), 26, (5, 25, 95), -1)
    cv2.line(img, (185, 250), (350, 195), (5, 20, 80), 3)
    cv2.line(img, (185, 250), (355, 315), (5, 20, 80), 3)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def test_require_postgres_blocks_sqlite_in_docker(monkeypatch):
    monkeypatch.setenv("REQUIRE_POSTGRES", "true")
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with pytest.raises(RuntimeError, match="DATABASE_URL"):
        resolve_database_url()

    monkeypatch.setenv("DATABASE_URL", "sqlite:///tmp/illegal.db")
    with pytest.raises(RuntimeError, match="SQLite fallback is disabled"):
        resolve_database_url()

    monkeypatch.setenv("DATABASE_URL", "postgresql://postgres:postgres@db:5432/netrax_db")
    resolved = resolve_database_url()
    assert resolved.startswith("postgresql")


def test_clinic_patient_visit_od_os_priority_verify_pdf():
    init_db()
    uid = uuid.uuid4().hex[:6]
    phone_digits = f"9876{int(uid, 16) % 1000000:06d}"

    with TestClient(app) as client:
        # 1. Live DB health check
        health_res = client.get("/api/health/db")
        assert health_res.status_code == 200
        health_body = health_res.json()
        assert health_body["connected"] is True
        assert isinstance(health_body["total_patients"], int)

        # 2. Register + login technician & doctor
        tech_email = f"tech_{uid}@netrax.ai"
        doc_email = f"doc_{uid}@netrax.ai"
        reg_tech = client.post(
            "/api/auth/register",
            json={
                "full_name": f"Tech Operator {uid}",
                "email": tech_email,
                "password": "Password123!",
                "role": "technician",
            },
        )
        assert reg_tech.status_code == 201
        tech_token = reg_tech.json()["access_token"]

        reg_doc = client.post(
            "/api/auth/register",
            json={
                "full_name": f"Dr Clinic {uid}",
                "email": doc_email,
                "password": "Password123!",
                "role": "doctor",
                "license_id": f"MCI-{uid.upper()}",
            },
        )
        assert reg_doc.status_code == 201
        doc_token = reg_doc.json()["access_token"]

        tech_headers = {"Authorization": f"Bearer {tech_token}"}
        doc_headers = {"Authorization": f"Bearer {doc_token}"}

        # 3. Create normalized patient via POST /api/patients
        create_pat = client.post(
            "/api/patients",
            json={
                "full_name": f"Savitri Devi {uid}",
                "age": 59,
                "gender": "Female",
                "phone": f"+91-{phone_digits}",
                "address_or_village": "Sevagram PHC, Wardha",
                "diabetes_years": 9.5,
                "blood_sugar": "210 mg/dL",
                "blood_pressure": "142/88 mmHg",
                "has_hypertension": True,
                "eye_symptoms": "Mild floaters in right eye",
                "prior_eye_treatment": "None",
            },
        )
        assert create_pat.status_code == 201
        pat_data = create_pat.json()
        patient_id = pat_data["id"]
        assert re.match(r"^NX-\d{4}-\d{4}$", pat_data["patient_code"])
        assert pat_data["address_or_village"] == "Sevagram PHC, Wardha"
        assert pat_data["has_hypertension"] is True

        # 4. Lookup repeat patient by phone digits
        lookup_res = client.get(f"/api/patients?phone={phone_digits[-6:]}")
        assert lookup_res.status_code == 200
        matches = lookup_res.json()
        assert any(m["id"] == patient_id and m["patient_code"] == pat_data["patient_code"] for m in matches)

        # 5. Upload OD scan and attach OS scan to the same visit_id
        od_bytes = _load_sample_fundus_bytes("sample_moderate_grade2.jpg")
        os_bytes = _load_sample_fundus_bytes("sample_severe_grade3.jpg")
        od_res = client.post(
            "/api/v1/screenings/analyze",
            headers=tech_headers,
            files={"file": (f"od_{uid}.jpg", od_bytes, "image/jpeg")},
            data={
                "patient_id": str(patient_id),
                "patient_name": pat_data["full_name"],
                "age": "59",
                "gender": "Female",
                "eye_side": "RIGHT",
                "diabetes_history": "Diabetes 9.5 yrs, Hypertension",
            },
        )
        assert od_res.status_code in (200, 201), od_res.text
        od_body = od_res.json()
        visit_id = od_body["visit_id"]
        od_scan_id = od_body["scan_id"]
        assert visit_id is not None
        assert od_scan_id is not None

        os_res = client.post(
            "/api/v1/screenings/analyze",
            headers=tech_headers,
            files={"file": (f"os_{uid}.jpg", os_bytes, "image/jpeg")},
            data={
                "patient_id": str(patient_id),
                "visit_id": str(visit_id),
                "patient_name": pat_data["full_name"],
                "age": "59",
                "gender": "Female",
                "eye_side": "LEFT",
                "diabetes_history": "Diabetes 9.5 yrs, Hypertension",
            },
        )
        assert os_res.status_code in (200, 201), os_res.text
        os_body = os_res.json()
        assert os_body["visit_id"] == visit_id
        os_scan_id = os_body["scan_id"]
        assert os_scan_id != od_scan_id

        # 6. Verify priority sorting (high first, uncertain second, moderate/normal after)
        # Seed one explicit high-priority screening & one uncertain screening on DB visit rows
        db = SessionLocal()
        try:
            high_pat = Patient(full_name=f"High Priority {uid}", age=63, gender="Male", diabetes_history="T2DM 15y")
            unc_pat = Patient(full_name=f"Uncertain Priority {uid}", age=52, gender="Female", diabetes_history="T2DM 6y")
            db.add_all([high_pat, unc_pat])
            db.commit()
            db.refresh(high_pat)
            db.refresh(unc_pat)

            from app.models import Screening
            from app.core.auth import get_current_user_from_token

            high_visit = Visit(patient_id=high_pat.id, priority_level="high", status="pending_review")
            unc_visit = Visit(patient_id=unc_pat.id, priority_level="uncertain", status="pending_review")
            db.add_all([high_visit, unc_visit])
            db.commit()
            db.refresh(high_visit)
            db.refresh(unc_visit)

            high_scan = RetinalScan(
                visit_id=high_visit.id,
                eye_side="OD",
                original_image_path="uploads/test_high.png",
                image_quality_ok=True,
                ai_icdr_grade=4,
                uncertainty_score=0.22,
                is_uncertain=False,
            )
            unc_scan = RetinalScan(
                visit_id=unc_visit.id,
                eye_side="OS",
                original_image_path="uploads/test_unc.png",
                image_quality_ok=True,
                ai_icdr_grade=1,
                uncertainty_score=0.71,
                is_uncertain=True,
            )
            db.add_all([high_scan, unc_scan])
            db.commit()
            db.refresh(high_scan)
            db.refresh(unc_scan)

            db.add_all([
                Screening(
                    record_id=f"high_{uid}",
                    patient_id=high_pat.id,
                    visit_id=high_visit.id,
                    retinal_scan_id=high_scan.id,
                    eye_side="Right Eye (OD)",
                    icdr_grade=4,
                    predicted_grade=4,
                    stage_label="Proliferative DR",
                    grade_name="Proliferative DR",
                    model_confidence=0.91,
                    confidence=0.91,
                    entropy=0.22,
                    uncertainty_score=0.22,
                    approval_status="MANUAL_REVIEW_REQUIRED",
                    review_requested=True,
                    review_status="PENDING_REVIEW",
                ),
                Screening(
                    record_id=f"unc_{uid}",
                    patient_id=unc_pat.id,
                    visit_id=unc_visit.id,
                    retinal_scan_id=unc_scan.id,
                    eye_side="Left Eye (OS)",
                    icdr_grade=1,
                    predicted_grade=1,
                    stage_label="Mild NPDR",
                    grade_name="Mild NPDR",
                    model_confidence=0.58,
                    confidence=0.58,
                    entropy=0.71,
                    uncertainty_score=0.71,
                    requires_manual_doctor_review=True,
                    approval_status="MANUAL_REVIEW_REQUIRED",
                    review_requested=True,
                    review_status="PENDING_REVIEW",
                ),
            ])
            db.commit()
        finally:
            db.close()

        queue_res = client.get("/api/doctor/queue?status=PENDING_REVIEW&limit=100", headers=doc_headers)
        assert queue_res.status_code == 200
        q_items = queue_res.json()
        priorities = [item["priority_level"] for item in q_items]
        if "high" in priorities and "uncertain" in priorities:
            assert priorities.index("high") < priorities.index("uncertain")
        if "uncertain" in priorities and "normal" in priorities:
            assert priorities.index("uncertain") < priorities.index("normal")

        visit_entry = next((i for i in q_items if i["visit_id"] == visit_id), None)
        assert visit_entry is not None
        assert len(visit_entry["visit_scans"]) == 2
        assert {s["eye_side"] for s in visit_entry["visit_scans"]} == {"OD", "OS"}

        # 7. Verify scan via PATCH /api/scans/{scan_id}/verify
        verify_res = client.patch(
            f"/api/scans/{od_scan_id}/verify",
            headers=doc_headers,
            json={
                "doctor_override_grade": 3,
                "doctor_notes": "Confirmed severe NPDR with venous beading. Refer within 72h.",
                "recommended_action": "Urgent retina specialist referral & OCT",
                "next_followup_date": "2026-12-24",
                "review_status": "URGENT_FOLLOWUP",
            },
        )
        assert verify_res.status_code == 200, verify_res.text
        v_body = verify_res.json()
        assert v_body["doctor_override_grade"] == 3
        assert v_body["visit_status"] == "verified"
        assert v_body["priority_level"] == "high"
        assert v_body["next_followup_date"] == "2026-12-24"
        assert v_body["verified_at"] is not None
        assert "Severe" in v_body["screening"]["stage_label"]
        assert v_body["screening"]["referral_urgency"] == "URGENT"

        # Verify database row persisted in retinal_scans and visits
        db_check = SessionLocal()
        try:
            saved_scan = db_check.query(RetinalScan).filter(RetinalScan.id == od_scan_id).first()
            saved_visit = db_check.query(Visit).filter(Visit.id == visit_id).first()
            assert saved_scan.doctor_override_grade == 3
            assert saved_scan.doctor_notes == "Confirmed severe NPDR with venous beading. Refer within 72h."
            assert saved_scan.verified_at is not None
            assert saved_visit.status == "verified"
            assert saved_visit.next_followup_date == date(2026, 12, 24)
        finally:
            db_check.close()

        # 8. Download Printable Clinic PDF Report backed by live PostgreSQL OD/OS + Visit data
        pdf_res = client.get(f"/api/visits/{visit_id}/report.pdf")
        assert pdf_res.status_code == 200
        assert "application/pdf" in pdf_res.headers.get("content-type", "")
        assert pdf_res.content[:4] == b"%PDF"
        assert len(pdf_res.content) > 1000

