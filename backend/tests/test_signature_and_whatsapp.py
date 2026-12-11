import base64
import io
import sys
import uuid
from pathlib import Path
from unittest.mock import MagicMock

import httpx
import pypdf
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.core.auth import seed_default_users  # noqa: E402
from app.core.report_generator import PDFReportGenerator  # noqa: E402
from app.core.signature_utils import (  # noqa: E402
    decode_signature_bytes,
    generate_fallback_signature_data_uri,
    validate_signature_data_uri,
)
from app.database import SessionLocal, init_db  # noqa: E402
from app.main import app  # noqa: E402
from app.models import User  # noqa: E402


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


def _make_sample_signature_data_uri() -> str:
    img = Image.new("RGBA", (240, 80), (255, 255, 255, 0))
    draw = ImageDraw.Draw(img)
    draw.line([(20, 50), (95, 22), (160, 55), (215, 28)], fill=(15, 38, 72, 255), width=4)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def test_signature_utils_validation_and_fallback_png():
    sig_uri = _make_sample_signature_data_uri()
    normalized = validate_signature_data_uri(sig_uri)
    assert normalized.startswith("data:image/png;base64,")
    raw = decode_signature_bytes(normalized)
    assert raw is not None and raw[:8] == b"\x89PNG\r\n\x1a\n"

    fallback = generate_fallback_signature_data_uri("Rajesh Verma, MD")
    assert fallback.startswith("data:image/png;base64,")
    fb_bytes = decode_signature_bytes(fallback)
    assert fb_bytes is not None and fb_bytes[:8] == b"\x89PNG\r\n\x1a\n"


def test_doctor_signature_put_me_auto_fallback_and_pdf_embedding():
    init_db()
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_moderate_grade2.jpg"
    sample_bytes = sample_path.read_bytes()
    suffix = uuid.uuid4().hex[:5].upper()
    code = f"NX-2026-SIG-{suffix}"
    created_pdfs = []

    try:
        with TestClient(app) as client:
            headers = _get_doctor_headers(client)

            # Clear doctor's existing signature first to verify auto-fallback on /verify
            db = SessionLocal()
            try:
                doc = db.query(User).filter(User.email == "doctor@netrax.ai").first()
                assert doc is not None
                doc.signature_data = None
                db.commit()
            finally:
                db.close()

            # 1. Create patient + run screening scan
            pat_res = client.post(
                "/api/patients",
                json={
                    "patient_code": code,
                    "full_name": "Signature Verify Patient",
                    "age": 59,
                    "gender": "Male",
                    "phone": "9876501234",
                    "diabetes_years": 7.5,
                },
            )
            assert pat_res.status_code == 201, pat_res.text
            pat_id = pat_res.json()["id"]

            an_res = client.post(
                "/api/v1/screenings/analyze",
                data={
                    "patient_id": str(pat_id),
                    "patient_name": "Signature Verify Patient",
                    "age": "59",
                    "gender": "Male",
                    "eye_side": "RIGHT",
                    "patient_phone": "+919876501234",
                },
                files={"file": ("sig_od.jpg", sample_bytes, "image/jpeg")},
            )
            assert an_res.status_code in (200, 201), an_res.text
            visit_id = an_res.json()["visit_id"]
            scan_id = an_res.json()["scan_id"]

            # 2. Verify scan while doctor has no saved signature -> triggers backend calligraphic auto-fallback
            ver_res = client.patch(
                f"/api/scans/{scan_id}/verify",
                json={
                    "doctor_override_grade": 2,
                    "doctor_notes": "Moderate NPDR confirmed; digital signature auto-applied.",
                    "recommended_action": "Follow-up in 3 months",
                    "next_followup_date": "2027-03-20",
                    "review_status": "REVIEWED",
                },
                headers=headers,
            )
            assert ver_res.status_code == 200, ver_res.text

            me_auto = client.get("/api/v1/auth/me", headers=headers)
            assert me_auto.status_code == 200, me_auto.text
            assert (me_auto.json().get("signature_data") or "").startswith("data:image/png;base64,")

            # 3. Unauthenticated or invalid PUT /api/doctor/signature rejected
            unauth = client.put("/api/doctor/signature", json={"signature_data": _make_sample_signature_data_uri()})
            assert unauth.status_code in (401, 403)

            bad_sig = client.put(
                "/api/doctor/signature",
                json={"signature_data": "not-a-valid-uri"},
                headers=headers,
            )
            assert bad_sig.status_code in (400, 422)

            # 4. Save explicit custom signature PNG -> persists cleanly on UserResponse (/me)
            custom_sig = _make_sample_signature_data_uri()
            put_res = client.put(
                "/api/doctor/signature",
                json={"signature_data": custom_sig},
                headers=headers,
            )
            assert put_res.status_code == 200, put_res.text
            put_body = put_res.json()
            assert (put_body.get("signature_data") or "").startswith("data:image/png;base64,")

            me_res = client.get("/api/auth/me", headers=headers)
            assert me_res.status_code == 200
            assert me_res.json().get("signature_data") == put_body["signature_data"]

            # 5. Generate Clinic PDF Report & confirm Page 2 embeds signature PNG + stamp cleanly
            db2 = SessionLocal()
            try:
                pdf_path = PDFReportGenerator.generate_visit_report(
                    visit_id=visit_id,
                    output_filename=f"test_visit_sig_{suffix}.pdf",
                    db=db2,
                )
                created_pdfs.append(pdf_path)
            finally:
                db2.close()

            pdf_bytes = Path(pdf_path).read_bytes()
            assert pdf_bytes[:5] == b"%PDF-"
            reader = pypdf.PdfReader(pdf_path)
            assert len(reader.pages) >= 2
            page2_text = " ".join((reader.pages[-1].extract_text() or "").split())
            assert "VERIFIED & SIGNED" in page2_text
            assert "Signature:" in page2_text
            # Page 2 contains the decoded doctor signature PNG XObject image
            assert len(reader.pages[-1].images) >= 1
    finally:
        for p in created_pdfs:
            Path(p).unlink(missing_ok=True)


def test_visit_send_whatsapp_cloud_api_and_client_handoff(monkeypatch):
    init_db()
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_moderate_grade2.jpg"
    sample_bytes = sample_path.read_bytes()
    suffix = uuid.uuid4().hex[:5].upper()
    code = f"NX-2026-WAD-{suffix}"

    with TestClient(app) as client:
        headers = _get_doctor_headers(client)

        pat_res = client.post(
            "/api/patients",
            json={
                "patient_code": code,
                "full_name": "WhatsApp PDF Patient",
                "age": 53,
                "gender": "Female",
                "phone": "9876543210",
                "diabetes_years": 5.0,
            },
        )
        assert pat_res.status_code == 201, pat_res.text
        pat_id = pat_res.json()["id"]

        an_res = client.post(
            "/api/v1/screenings/analyze",
            data={
                "patient_id": str(pat_id),
                "patient_name": "WhatsApp PDF Patient",
                "age": "53",
                "gender": "Female",
                "eye_side": "RIGHT",
                "patient_phone": "+919876543210",
            },
            files={"file": ("wa_direct.jpg", sample_bytes, "image/jpeg")},
        )
        assert an_res.status_code in (200, 201), an_res.text
        visit_id = an_res.json()["visit_id"]
        scan_id = an_res.json()["scan_id"]

        ver_res = client.patch(
            f"/api/scans/{scan_id}/verify",
            json={
                "doctor_override_grade": 2,
                "doctor_notes": "Moderate NPDR verified for direct WhatsApp PDF test.",
                "recommended_action": "Follow-up in 3 months",
                "next_followup_date": "2027-03-10",
                "review_status": "REVIEWED",
            },
            headers=headers,
        )
        assert ver_res.status_code == 200, ver_res.text

        # Unauthenticated request must be rejected
        unauth = client.post(
            f"/api/visits/{visit_id}/send-whatsapp",
            json={"phone_number": "+919876543210"},
        )
        assert unauth.status_code in (401, 403)

        # Mode B: Zero-Config client_handoff when WhatsApp Cloud API credentials are unset
        monkeypatch.delenv("WHATSAPP_ACCESS_TOKEN", raising=False)
        monkeypatch.delenv("WHATSAPP_PHONE_NUMBER_ID", raising=False)

        handoff_res = client.post(
            f"/api/visits/{visit_id}/send-whatsapp",
            json={"phone_number": "98765 43210"},
            headers=headers,
        )
        assert handoff_res.status_code == 200, handoff_res.text
        handoff_json = handoff_res.json()
        assert handoff_json["status"] == "client_handoff"
        assert handoff_json["whatsapp_number"] == "919876543210"
        assert handoff_json["report_token"]
        assert "/api/public/reports/" in handoff_json["report_pdf_url"]

        # Public signed URL must serve the valid clinic PDF directly
        pub_pdf = client.get(handoff_json["public_path"])
        assert pub_pdf.status_code == 200
        assert pub_pdf.headers.get("content-type", "").startswith("application/pdf")
        assert pub_pdf.content[:5] == b"%PDF-"

        # Mode A: Official Meta WhatsApp Cloud API delivery when credentials are present
        monkeypatch.setenv("WHATSAPP_ACCESS_TOKEN", "test_meta_wa_token")
        monkeypatch.setenv("WHATSAPP_PHONE_NUMBER_ID", "123456789012345")

        recorded_calls = []

        def fake_post(self_client, url, **kwargs):
            recorded_calls.append((url, kwargs))
            resp = MagicMock()
            if url.endswith("/media"):
                files_arg = kwargs.get("files") or {}
                file_tuple = files_arg.get("file")
                assert file_tuple is not None
                assert file_tuple[2] == "application/pdf"
                assert bytes(file_tuple[1])[:5] == b"%PDF-"
                resp.status_code = 200
                resp.json.return_value = {"id": "media_netrax_999"}
                resp.text = '{"id":"media_netrax_999"}'
                return resp
            elif url.endswith("/messages"):
                payload = kwargs.get("json") or {}
                assert payload["messaging_product"] == "whatsapp"
                assert payload["to"] == "919876543210"
                assert payload["type"] == "document"
                assert payload["document"]["id"] == "media_netrax_999"
                assert payload["document"]["filename"].endswith(".pdf")
                resp.status_code = 200
                resp.json.return_value = {"messages": [{"id": "wamid.netrax.test123"}]}
                resp.text = '{"messages":[{"id":"wamid.netrax.test123"}]}'
                return resp
            raise AssertionError(f"Unexpected WhatsApp Cloud URL: {url}")

        monkeypatch.setattr(httpx.Client, "post", fake_post)

        api_res = client.post(
            f"/api/visits/{visit_id}/send-whatsapp",
            json={"phone_number": "+91 98765-43210"},
            headers=headers,
        )
        assert api_res.status_code == 200, api_res.text
        api_json = api_res.json()
        assert api_json["status"] == "sent_via_api"
        assert api_json["whatsapp_number"] == "919876543210"
        assert "Signed PDF Sent Directly to Patient's WhatsApp" in api_json["message"]
        assert len(recorded_calls) == 2
        assert recorded_calls[0][0].endswith("/123456789012345/media")
        assert recorded_calls[1][0].endswith("/123456789012345/messages")

