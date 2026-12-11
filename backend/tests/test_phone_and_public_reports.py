import sys
import uuid
from pathlib import Path

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.core.auth import seed_default_users  # noqa: E402
from app.core.phone_utils import (  # noqa: E402
    create_public_report_token,
    format_display_phone,
    normalize_e164_phone,
    to_whatsapp_digits,
    verify_public_report_token,
)
from app.database import SessionLocal, init_db  # noqa: E402
from app.main import app  # noqa: E402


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


def test_e164_phone_normalization_and_whatsapp_digits():
    assert normalize_e164_phone("9876543210") == "+919876543210"
    assert normalize_e164_phone("09876543210") == "+919876543210"
    assert normalize_e164_phone("+91 98765-43210") == "+919876543210"
    assert normalize_e164_phone("919876543210") == "+919876543210"
    assert normalize_e164_phone("+9109876543210") == "+919876543210"
    assert normalize_e164_phone("+1 (415) 555-0199") == "+14155550199"
    assert normalize_e164_phone("   ") is None

    assert to_whatsapp_digits("+91 98765 43210") == "919876543210"
    assert to_whatsapp_digits("9876543210") == "919876543210"
    assert format_display_phone("+919876543210") == "+91 98765 43210"


def test_patient_create_update_e164_and_public_signed_report_endpoint():
    init_db()
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_moderate_grade2.jpg"
    sample_bytes = sample_path.read_bytes()
    suffix = uuid.uuid4().hex[:5].upper()
    code = f"NX-2026-WA-{suffix}"

    with TestClient(app) as client:
        headers = _get_doctor_headers(client)

        # 1. Patient registration normalizes domestic Indian mobile into E.164
        create_res = client.post(
            "/api/patients",
            json={
                "patient_code": code,
                "full_name": "Meera Sharma",
                "age": 55,
                "gender": "Female",
                "phone": "98111 22334",
                "diabetes_years": 9,
            },
        )
        assert create_res.status_code == 201, create_res.text
        pat = create_res.json()
        assert pat["phone"] == "+919811122334"

        # Patch update also normalizes updated phone numbers
        patch_res = client.patch(
            f"/api/patients/{pat['id']}",
            json={"phone": "09811122335"},
        )
        assert patch_res.status_code == 200, patch_res.text
        assert patch_res.json()["phone"] == "+919811122335"

        # 2. Submit screening linked to patient & verify visit
        an_res = client.post(
            "/api/v1/screenings/analyze",
            data={
                "patient_id": str(pat["id"]),
                "patient_name": "Meera Sharma",
                "age": "55",
                "gender": "Female",
                "eye_side": "RIGHT",
                "patient_phone": "+919811122335",
            },
            files={"file": ("wa_od.jpg", sample_bytes, "image/jpeg")},
        )
        assert an_res.status_code in (200, 201), an_res.text
        visit_id = an_res.json()["visit_id"]
        scan_id = an_res.json()["scan_id"]

        ver_res = client.patch(
            f"/api/scans/{scan_id}/verify",
            json={
                "doctor_override_grade": 2,
                "doctor_notes": "Verified moderate NPDR; advise 3-month repeat check.",
                "recommended_action": "Follow-up in 3 months",
                "next_followup_date": "2027-03-15",
                "review_status": "REVIEWED",
            },
            headers=headers,
        )
        assert ver_res.status_code == 200, ver_res.text

        # 3. Verify report_token exposed on doctor queue and follow-ups
        expected_token = create_public_report_token(visit_id)
        assert verify_public_report_token(visit_id, expected_token) is True
        assert verify_public_report_token(visit_id, "tampered-invalid-signature") is False

        queue_res = client.get("/api/doctor/queue", params={"search": code}, headers=headers)
        assert queue_res.status_code == 200
        q_item = next((q for q in queue_res.json() if q["visit_id"] == visit_id), None)
        assert q_item is not None
        assert q_item["report_token"] == expected_token

        fu_res = client.get("/api/followups", headers=headers)
        assert fu_res.status_code == 200
        fu_item = next((f for f in fu_res.json() if f["visit_id"] == visit_id), None)
        assert fu_item is not None
        assert fu_item["report_token"] == expected_token

        # 4. Unauthenticated public PDF access succeeds ONLY with valid HMAC token
        bad_res = client.get(f"/api/public/reports/{visit_id}?token=invalidtoken12345678")
        assert bad_res.status_code == 403

        good_res = client.get(f"/api/public/reports/{visit_id}?token={expected_token}")
        assert good_res.status_code == 200, good_res.text
        assert good_res.headers.get("content-type", "").startswith("application/pdf")
        disp = good_res.headers.get("content-disposition", "")
        assert "inline" in disp.lower()
        assert f"NETRA_X_Report_{code}.pdf" in disp
        assert good_res.content[:5] == b"%PDF-"

