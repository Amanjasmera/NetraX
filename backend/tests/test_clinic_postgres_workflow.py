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

        # 2. Verify self-signup & general user login are disabled, then log in as Doctor
        reg_disabled = client.post(
            "/api/auth/register",
            json={
                "full_name": f"Blocked User {uid}",
                "email": f"blocked_{uid}@netrax.ai",
                "password": "Password123!",
                "role": "user",
            },
        )
        assert reg_disabled.status_code in (404, 405)

        user_login_blocked = client.post(
            "/api/auth/login",
            json={"email": "user@netrax.ai", "password": "user123"},
        )
        assert user_login_blocked.status_code == 403

        doc_login = client.post(
            "/api/auth/login",
            json={"email": "doctor@netrax.ai", "password": "doctor123"},
        )
        assert doc_login.status_code == 200
        doc_token = doc_login.json()["access_token"]
        tech_token = doc_token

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
        assert v_body["quality_status"] == "PASS"
        assert 0.0 <= v_body["quality_score"] <= 1.0
        assert v_body["needs_doctor_review"] is False
        assert isinstance(v_body["prediction_set"], list)
        assert v_body["llm_clinical_summary"]

        # Verify database row persisted in retinal_scans and visits
        db_check = SessionLocal()
        try:
            saved_scan = db_check.query(RetinalScan).filter(RetinalScan.id == od_scan_id).first()
            saved_visit = db_check.query(Visit).filter(Visit.id == visit_id).first()
            assert saved_scan.doctor_override_grade == 3
            assert saved_scan.doctor_notes == "Confirmed severe NPDR with venous beading. Refer within 72h."
            assert saved_scan.verified_at is not None
            assert saved_scan.quality_status == "PASS"
            assert 0.0 <= saved_scan.quality_score <= 1.0
            assert saved_scan.predicted_grade is not None
            assert isinstance(saved_scan.prediction_set, list) and len(saved_scan.prediction_set) >= 1
            assert saved_scan.llm_clinical_summary is not None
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


def test_retinal_scan_quality_conformal_summary_schemas_and_migration(tmp_path):
    """
    Verifies:
    1. POST/GET /api/scans supports PASS conformal prediction_set [2, 3], RETAKE_* with nullable predicted_grade,
       and validates bounds with HTTP 422.
    2. Backward-compatible defaults for legacy RetinalScan ORM instantiation.
    3. Safe idempotent SQL migration upgrading a pre-migration retinal_scans schema without data loss.
    """
    from sqlalchemy import create_engine, inspect, text
    from app.core.migrations import apply_retinal_scans_migration

    init_db()
    with TestClient(app) as client:
        pat_res = client.post(
            "/api/patients",
            json={"full_name": "Conformal Migration Patient", "age": 50, "gender": "Male"},
        )
        assert pat_res.status_code == 201
        pat_id = pat_res.json()["id"]

        db = SessionLocal()
        try:
            visit = Visit(patient_id=pat_id, priority_level="normal", status="pending_review")
            db.add(visit)
            db.commit()
            db.refresh(visit)
            visit_id = visit.id

            # Backward-compatible legacy ORM instantiation without new columns
            legacy_scan = RetinalScan(
                visit_id=visit_id,
                eye_side="OD",
                original_image_path="uploads/legacy_od.jpg",
                image_quality_ok=True,
                ai_icdr_grade=2,
                uncertainty_score=0.18,
                is_uncertain=False,
            )
            db.add(legacy_scan)
            db.commit()
            db.refresh(legacy_scan)
            assert legacy_scan.quality_status == "PASS"
            assert legacy_scan.quality_score == 1.0
            assert legacy_scan.predicted_grade == 2
            assert legacy_scan.prediction_set == [2]
            assert legacy_scan.needs_doctor_review is False
            assert legacy_scan.llm_clinical_summary is None
        finally:
            db.close()

        # Conformal uncertainty PASS scan with prediction_set=[2, 3]
        pass_scan = client.post(
            "/api/scans",
            json={
                "visit_id": visit_id,
                "eye_side": "OS",
                "original_image_path": "uploads/conformal_os.jpg",
                "quality_status": "PASS",
                "quality_score": 0.91,
                "predicted_grade": 2,
                "prediction_set": [2, 3],
                "uncertainty_score": 0.64,
                "needs_doctor_review": True,
                "llm_clinical_summary": "Borderline Moderate/Severe NPDR; specialist OCT recommended.",
            },
        )
        assert pass_scan.status_code == 201, pass_scan.text
        p_body = pass_scan.json()
        assert p_body["quality_status"] == "PASS"
        assert p_body["quality_score"] == 0.91
        assert p_body["predicted_grade"] == 2
        assert p_body["prediction_set"] == [2, 3]
        assert p_body["needs_doctor_review"] is True
        assert "Borderline Moderate/Severe NPDR" in p_body["llm_clinical_summary"]

        # Retake scan with nullable predicted_grade
        retake_scan = client.post(
            "/api/scans",
            json={
                "visit_id": visit_id,
                "eye_side": "OD",
                "original_image_path": "uploads/blur_od.jpg",
                "quality_status": "RETAKE_BLUR",
                "quality_score": 0.22,
                "predicted_grade": None,
                "prediction_set": [],
                "uncertainty_score": 0.0,
                "needs_doctor_review": True,
                "llm_clinical_summary": "Motion blur detected; retake fundus image.",
            },
        )
        assert retake_scan.status_code == 201, retake_scan.text
        r_body = retake_scan.json()
        assert r_body["quality_status"] == "RETAKE_BLUR"
        assert r_body["predicted_grade"] is None
        assert r_body["prediction_set"] == []
        assert r_body["image_quality_ok"] is False

        fetched = client.get(f"/api/scans/{p_body['id']}")
        assert fetched.status_code == 200
        assert fetched.json()["prediction_set"] == [2, 3]

        # Reject invalid payloads cleanly via Pydantic validation
        bad_status = client.post(
            "/api/scans",
            json={
                "visit_id": visit_id,
                "original_image_path": "uploads/bad.jpg",
                "quality_status": "INVALID_STATUS",
                "quality_score": 0.8,
            },
        )
        assert bad_status.status_code == 422

        bad_score = client.post(
            "/api/scans",
            json={
                "visit_id": visit_id,
                "original_image_path": "uploads/bad2.jpg",
                "quality_status": "RETAKE_GLARE",
                "quality_score": 1.5,
            },
        )
        assert bad_score.status_code == 422

        bad_set = client.post(
            "/api/scans",
            json={
                "visit_id": visit_id,
                "original_image_path": "uploads/bad3.jpg",
                "quality_status": "PASS",
                "quality_score": 0.9,
                "prediction_set": [2, 9],
            },
        )
        assert bad_set.status_code == 422

    # Verify idempotent SQLite migration against an old pre-migration retinal_scans table
    legacy_db_path = tmp_path / "legacy_pre_migration.db"
    legacy_engine = create_engine(f"sqlite:///{legacy_db_path}", connect_args={"check_same_thread": False})
    with legacy_engine.begin() as conn:
        conn.execute(text("""
            CREATE TABLE retinal_scans (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                visit_id INTEGER NOT NULL,
                eye_side VARCHAR(10) NOT NULL DEFAULT 'OD',
                original_image_path VARCHAR(500) NOT NULL,
                gradcam_image_path VARCHAR(500),
                image_quality_ok BOOLEAN NOT NULL DEFAULT 1,
                ai_icdr_grade INTEGER NOT NULL DEFAULT 0,
                uncertainty_score FLOAT NOT NULL DEFAULT 0.0,
                is_uncertain BOOLEAN NOT NULL DEFAULT 0,
                doctor_id INTEGER,
                doctor_override_grade INTEGER,
                doctor_notes TEXT,
                recommended_action TEXT,
                verified_at TIMESTAMP
            )
        """))
        conn.execute(text("""
            INSERT INTO retinal_scans (visit_id, eye_side, original_image_path, image_quality_ok, ai_icdr_grade, uncertainty_score, is_uncertain)
            VALUES (1, 'OD', 'uploads/old_scan.jpg', 1, 3, 0.72, 1)
        """))

    status_1 = apply_retinal_scans_migration(target_engine=legacy_engine)
    status_2 = apply_retinal_scans_migration(target_engine=legacy_engine)
    assert status_1.startswith("applied_sqlite:")
    assert status_2.startswith("applied_sqlite:")

    insp = inspect(legacy_engine)
    cols = {c["name"] for c in insp.get_columns("retinal_scans")}
    for expected in (
        "quality_status",
        "quality_score",
        "predicted_grade",
        "prediction_set",
        "uncertainty_score",
        "needs_doctor_review",
        "llm_clinical_summary",
    ):
        assert expected in cols, f"Missing migrated column: {expected}"

    with legacy_engine.connect() as conn:
        row = conn.execute(text(
            "SELECT quality_status, quality_score, predicted_grade, prediction_set, needs_doctor_review FROM retinal_scans WHERE id = 1"
        )).fetchone()
        assert row[0] == "PASS"
        assert row[1] == 1.0
        assert row[2] == 3
        assert row[3] == "[3]"
        assert row[4] in (1, True)
    legacy_engine.dispose()


def test_clinic_search_history_followups_reminder_and_branded_pdf(tmp_path):
    """Verifies Reception search alias, custom patient_code, repeat-patient history (>=2 visits),
    follow-up window filtering (all|3m|6m|overdue), reminder toggle, and branded Clinic PDF."""
    import io
    from datetime import timedelta
    import pypdf

    init_db()
    uid = uuid.uuid4().hex[:6].upper()
    custom_code = f"NX-2026-{uid}"
    with TestClient(app) as client:
        # 1. Create patient with custom patient_code + unique phone
        res_pat = client.post(
            "/api/patients",
            json={
                "patient_code": custom_code,
                "full_name": "Sunita Devi",
                "age": 59,
                "gender": "Female",
                "phone": "+91 9811122233",
                "diabetes_years": 9.5,
                "blood_sugar": "178 mg/dL",
                "blood_pressure": "134/84 mmHg",
            },
        )
        assert res_pat.status_code == 201
        pat_id = res_pat.json()["id"]
        assert res_pat.json()["patient_code"] == custom_code

        # 2. Instant phone & patient_code lookup via /api/patients/search
        res_search = client.get("/api/patients/search?phone=9811122233")
        assert res_search.status_code == 200
        assert any(p["patient_code"] == custom_code for p in res_search.json())

        # 3. Create 2 visits with different follow-up windows (overdue vs 3m vs 6m)
        db = SessionLocal()
        try:
            today = date.today()
            v1 = Visit(
                patient_id=pat_id,
                priority_level="normal",
                status="verified",
                next_followup_date=today - timedelta(days=5),
            )
            v2 = Visit(
                patient_id=pat_id,
                priority_level="high",
                status="pending_review",
                next_followup_date=today + timedelta(days=75),
            )
            db.add_all([v1, v2])
            db.commit()
            db.refresh(v1)
            db.refresh(v2)
            v1_id, v2_id = v1.id, v2.id

            sample_ok = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_severe_grade3.jpg"
            s1 = RetinalScan(
                visit_id=v1_id,
                eye_side="OD",
                original_image_path=str(sample_ok),
                image_quality_ok=True,
                quality_status="PASS",
                ai_icdr_grade=1,
                predicted_grade=1,
                doctor_override_grade=1,
                recommended_action="Follow-up in 6 months",
                doctor_notes="Baseline mild NPDR",
            )
            s2 = RetinalScan(
                visit_id=v2_id,
                eye_side="OD",
                original_image_path=str(sample_ok),
                image_quality_ok=True,
                quality_status="PASS",
                ai_icdr_grade=3,
                predicted_grade=3,
                recommended_action="Urgent OCT Scan",
            )
            s2_os = RetinalScan(
                visit_id=v2_id,
                eye_side="OS",
                original_image_path=str(sample_ok),
                image_quality_ok=True,
                quality_status="PASS",
                ai_icdr_grade=2,
                predicted_grade=2,
                recommended_action="Follow-up in 3 months",
            )
            db.add_all([s1, s2, s2_os])
            db.commit()
        finally:
            db.close()

        # 4. Repeat-patient history returns >= 2 chronological visits with verified grades
        hist_res = client.get(f"/api/patients/{pat_id}/history")
        assert hist_res.status_code == 200
        hist = hist_res.json()
        assert hist["visit_count"] >= 2
        assert len(hist["visits"]) >= 2

        # 5. Follow-up window queries (`overdue`, `3m`, `6m`, `all`) & reminder toggle
        overdue = client.get("/api/followups?window=overdue").json()
        assert any(f["visit_id"] == v1_id and f["is_overdue"] is True for f in overdue)
        win_3m = client.get("/api/followups?window=3m").json()
        assert any(f["visit_id"] == v2_id and f["is_overdue"] is False for f in win_3m)

        rem_res = client.patch(f"/api/visits/{v1_id}/reminder-status", json={"reminder_called": True})
        assert rem_res.status_code == 200
        assert rem_res.json()["reminder_called"] is True

        # 6. Verify Branded NETRA X Retina Clinic PDF renders OD/OS & Clinician Signature space
        from app.core.report_generator import PDFReportGenerator
        from app.services.screening_service import ScreeningService

        sample_ok = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_severe_grade3.jpg"
        svc = ScreeningService()
        scr = svc.process_screening(
            db=SessionLocal(),
            image_bytes=sample_ok.read_bytes(),
            patient_name="PDF Clinic Brand Check",
            age=62,
            gender="Male",
            eye_side="RIGHT",
            patient_id=pat_id,
            visit_id=v2_id,
        )
        pdf_path = PDFReportGenerator.generate_report(
            scr["record_id"],
            output_filename="test_branded_clinic_report.pdf",
            db=SessionLocal(),
        )
        try:
            pdf_text = "\n".join(
                p.extract_text() or "" for p in pypdf.PdfReader(pdf_path).pages
            )
            assert "NETRA X Retina Clinic" in pdf_text
            assert "Side-by-Side Retinal Fundus Photographs (OD / OS)" in pdf_text
            assert "Clinician Name:" in pdf_text
            assert "Signature:" in pdf_text
        finally:
            Path(pdf_path).unlink(missing_ok=True)



