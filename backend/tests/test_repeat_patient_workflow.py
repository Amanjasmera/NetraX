import sys
import uuid
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.core.auth import seed_default_users  # noqa: E402
from app.database import SessionLocal, init_db  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Patient  # noqa: E402


def _get_doctor_headers(client: TestClient) -> dict:
    db = SessionLocal()
    try:
        seed_default_users(db)
    finally:
        db.close()
    res = client.post(
        "/api/v1/auth/login",
        json={"email": "doctor@netrax.ai", "password": "doctor123", "role": "doctor"},
    )
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_repeat_patient_search_auto_fill_fields_and_multi_visit_history():
    init_db()
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_moderate_grade2.jpg"
    sample_bytes = sample_path.read_bytes()
    unique_suffix = uuid.uuid4().hex[:4].upper()
    custom_code = f"NX-2026-RPT-{unique_suffix}"
    formatted_phone = "+91 98260-44551"

    with TestClient(app) as client:
        headers = _get_doctor_headers(client)

        # 1. Register Patient once with formatted phone, vitals & prior treatment
        pat_res = client.post(
            "/api/patients",
            json={
                "patient_code": custom_code,
                "full_name": "Kiran Mehta RepeatTest",
                "age": 59,
                "gender": "Female",
                "phone": formatted_phone,
                "diabetes_years": 11.0,
                "blood_sugar": "192 mg/dL",
                "blood_pressure": "138/86 mmHg",
                "prior_eye_treatment": "Prior PRP Laser OS",
                "diabetes_history": "Type 2 Diabetes | 11 yrs",
            },
        )
        assert pat_res.status_code == 201, pat_res.text
        pat_id = pat_res.json()["id"]

        # 2. Submit Visit #1 linked to existing patient_id and verify via Doctor endpoint
        v1_res = client.post(
            "/api/v1/screenings/analyze",
            data={
                "patient_id": str(pat_id),
                "patient_name": "Kiran Mehta RepeatTest",
                "age": "59",
                "gender": "Female",
                "eye_side": "RIGHT",
                "patient_phone": formatted_phone,
                "diabetes_years": "11",
                "blood_sugar": "192 mg/dL",
                "blood_pressure": "138/86 mmHg",
                "prior_eye_treatment": "Prior PRP Laser OS",
            },
            files={"file": ("visit1_od.jpg", sample_bytes, "image/jpeg")},
        )
        assert v1_res.status_code in (200, 201), v1_res.text
        v1_body = v1_res.json()
        v1_scan_id = v1_body["scan_id"]
        v1_visit_id = v1_body["visit_id"]

        ver_res = client.patch(
            f"/api/scans/{v1_scan_id}/verify",
            json={
                "doctor_override_grade": 2,
                "doctor_notes": "Baseline moderate NPDR in OD.",
                "recommended_action": "Follow-up in 3 months",
                "next_followup_date": "2027-03-11",
                "review_status": "REVIEWED",
            },
            headers=headers,
        )
        assert ver_res.status_code == 200, ver_res.text

        # 3. Search via flexible normalized phone variants, case-insensitive patient_code, and name
        for query in (
            "9826044551",
            "+919826044551",
            "98260 44551",
            "44551",
            custom_code.lower(),
            "Kiran Mehta RepeatTest",
        ):
            search_res = client.get("/api/patients/search", params={"phone": query})
            assert search_res.status_code == 200
            matches = [row for row in search_res.json() if row["id"] == pat_id]
            assert len(matches) == 1, f"Search query '{query}' did not return patient {pat_id}"
            matched = matches[0]
            assert matched["diabetes_type"] == "Type 2 Diabetes"
            assert matched["diabetes_duration_years"] == 11.0
            assert matched["blood_sugar_mg_dl"] == "192 mg/dL"
            assert matched["blood_pressure"] == "138/86 mmHg"
            assert matched["prior_treatment"] == "Prior PRP Laser OS"
            assert matched["visit_count"] == 1
            assert len(matched["visits"]) == 1
            assert matched["visits"][0]["visit_number"] == 1
            assert matched["visits"][0]["scans"][0]["verified_grade"] == 2
            assert matched["visits"][0]["scans"][0]["next_step_action"] == "Follow-up in 3 months"
            assert matched["visits"][0]["scans"][0]["doctor_notes"] == "Baseline moderate NPDR in OD."

        # 4. Submit Visit #2 for the SAME returning patient_id (zero duplicate Patient rows)
        v2_res = client.post(
            "/api/v1/screenings/analyze",
            data={
                "patient_id": str(pat_id),
                "patient_name": "Kiran Mehta RepeatTest",
                "age": "59",
                "gender": "Female",
                "eye_side": "RIGHT",
                "patient_phone": "9826044551",
            },
            files={"file": ("visit2_od.jpg", sample_bytes, "image/jpeg")},
        )
        assert v2_res.status_code in (200, 201), v2_res.text
        v2_visit_id = v2_res.json()["visit_id"]
        assert v2_visit_id != v1_visit_id

        db = SessionLocal()
        try:
            dup_count = db.query(Patient).filter(Patient.patient_code == custom_code).count()
            assert dup_count == 1
        finally:
            db.close()

        # 5. History endpoint works seamlessly with BOTH numeric id and string patient_code
        for ident in (str(pat_id), custom_code, custom_code.lower()):
            hist_res = client.get(f"/api/patients/{ident}/history")
            assert hist_res.status_code == 200, hist_res.text
            hist = hist_res.json()
            assert hist["visit_count"] == 2
            assert [v["visit_number"] for v in hist["visits"]] == [2, 1]
            v1_hist = hist["visits"][1]
            assert v1_hist["visit_id"] == v1_visit_id
            assert v1_hist["scans"][0]["verified_grade"] == 2
            assert v1_hist["scans"][0]["doctor_notes"] == "Baseline moderate NPDR in OD."
            assert "/api/v1/files/" in (v1_hist["scans"][0]["original_image_url"] or "")

