import base64
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import pypdf
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.core.auth import seed_default_users  # noqa: E402
from app.core.report_generator import PDFReportGenerator  # noqa: E402
from app.database import SessionLocal, init_db  # noqa: E402
from app.main import app  # noqa: E402
from app.services.screening_service import ScreeningService  # noqa: E402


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
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_pdf_generator_fixes_hindi_boxes_long_summary_wrapping_and_diagnostic_images():
    init_db()
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_moderate_grade2.jpg"
    sample_bytes = sample_path.read_bytes()
    b64_uri = "data:image/jpeg;base64," + base64.b64encode(sample_bytes).decode("ascii")

    db = SessionLocal()
    created_pdfs = []
    try:
        service = ScreeningService()
        res = service.process_screening(
            db=db,
            image_bytes=sample_bytes,
            patient_name="PDF Bugfix Patient",
            age=61,
            gender="Male",
            eye_side="RIGHT",
        )
        assert res["quality_status"] == "PASS"

        # 1. Verify get_screening_dict PDF resolves all Page 1 Diagnostic Maps with zero "Image Unavailable"
        # and zero "(Hindi):" / "000" Devanagari placeholder text.
        long_summary = {
            "clinical_impression": (
                "Grade 2 (Moderate NPDR) confirmed with scattered microaneurysms and dot hemorrhages; "
                "long sentence repeated to ensure clean Paragraph wrapping inside narrow PDF cells without horizontal overflow."
            ),
            "patient_explanation": (
                "Mild-to-moderate retinal blood vessel changes are visible. Keeping blood glucose, blood pressure, "
                "and cholesterol well controlled helps prevent progression to sight-threatening retinopathy."
            ),
            "recommended_next_step": (
                "Schedule comprehensive dilated retinal examination and OCT macula scan within 3 months."
            ),
            "source": "Clinical Protocol",
        }

        payload = dict(res)
        # Deliberately pass URL refs + Docker-style missing local paths + base64 URI to verify robust resolver
        payload["raw_image_path"] = f"/app/backend/uploads/{Path(res['raw_image_url']).name}"
        payload["preprocessed_image_path"] = None
        payload["prediction"] = {
            **(res.get("prediction") or {}),
            "gradcam_path": b64_uri,
        }
        payload["lesions"] = {
            **(res.get("lesions") or {}),
            "mask_path": None,
        }
        payload["clinical_summary"] = long_summary

        pdf_path = PDFReportGenerator.generate_report(
            payload,
            output_filename="test_pdf_bugfixes_verify.pdf",
            db=db,
        )
        created_pdfs.append(pdf_path)

        reader = pypdf.PdfReader(pdf_path)
        pdf_text = "\n".join(page.extract_text() or "" for page in reader.pages)
        normalized_pdf_text = " ".join(pdf_text.split())

        assert "(Hindi)" not in pdf_text
        assert "Image Unavailable" not in pdf_text
        assert "Multi-Modal Diagnostic Imaging & Explainability Maps" in normalized_pdf_text
        assert "Grounded Clinical Summary" in normalized_pdf_text
        assert "without horizontal overflow" in normalized_pdf_text
        assert "dilated retinal examination" in normalized_pdf_text
        # Confirm 4 XObject images exist on Page 1+ (Raw, CLAHE, Grad-CAM, Lesion Mask)
        total_images = sum(len(page.images) for page in reader.pages)
        assert total_images >= 4
    finally:
        db.close()
        for p in created_pdfs:
            Path(p).unlink(missing_ok=True)


def test_visit_send_report_email_smtp_and_mailto_fallback_plus_followups_reviewed_flag(monkeypatch):
    init_db()
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_severe_grade3.jpg"

    with TestClient(app) as client:
        headers = _get_doctor_headers(client)

        pat_res = client.post(
            "/api/patients",
            json={
                "full_name": "Final Report Modal Patient",
                "age": 64,
                "gender": "Female",
                "phone": "+919811122233",
                "diabetes_years": 9.0,
            },
        )
        assert pat_res.status_code == 201
        pat_id = pat_res.json()["id"]

        analyze_res = client.post(
            "/api/v1/screenings/analyze",
            data={
                "patient_id": str(pat_id),
                "patient_name": "Final Report Modal Patient",
                "age": "64",
                "gender": "Female",
                "eye_side": "RIGHT",
                "patient_phone": "+919811122233",
            },
            files={"file": ("od.jpg", sample_path.read_bytes(), "image/jpeg")},
        )
        assert analyze_res.status_code in (200, 201)
        body = analyze_res.json()
        visit_id = body["visit_id"]
        scan_id = body["scan_id"]

        # Inline PDF response sets Content-Disposition inline
        pdf_res = client.get(f"/api/visits/{visit_id}/report.pdf")
        assert pdf_res.status_code == 200
        assert "inline" in (pdf_res.headers.get("content-disposition") or "").lower()
        assert pdf_res.content[:4] == b"%PDF"

        # Verify scan and assign follow-up date so it appears on Follow-Up List as reviewed
        verify_res = client.patch(
            f"/api/scans/{scan_id}/verify",
            json={
                "doctor_override_grade": 3,
                "doctor_notes": "Confirmed severe NPDR. Schedule Urgent OCT Scan.",
                "recommended_action": "Urgent OCT Scan",
                "next_followup_date": "2026-12-20",
                "review_status": "URGENT_FOLLOWUP",
            },
            headers=headers,
        )
        assert verify_res.status_code == 200

        fu_res = client.get("/api/followups?window=all")
        assert fu_res.status_code == 200
        fu_match = [r for r in fu_res.json() if r["visit_id"] == visit_id]
        assert len(fu_match) == 1
        assert fu_match[0]["is_reviewed"] is True
        assert len(fu_match[0]["scans"]) >= 1
        assert fu_match[0]["scans"][0]["id"] == scan_id

        # Unauthenticated send-report must be rejected
        unauth = client.post(
            f"/api/visits/{visit_id}/send-report",
            json={"recipient_email": "patient@example.com"},
        )
        assert unauth.status_code in (401, 403)

        # Invalid email returns 422
        bad_email = client.post(
            f"/api/visits/{visit_id}/send-report",
            json={"recipient_email": "not-an-email"},
            headers=headers,
        )
        assert bad_email.status_code == 422

        # Without SMTP_HOST configured -> clean mailto_fallback response
        monkeypatch.delenv("SMTP_HOST", raising=False)
        fallback_res = client.post(
            f"/api/visits/{visit_id}/send-report",
            json={"recipient_email": "patient@example.com"},
            headers=headers,
        )
        assert fallback_res.status_code == 200
        fb_json = fallback_res.json()
        assert fb_json["delivery_method"] == "mailto_fallback"
        assert fb_json["mailto_url"].startswith("mailto:patient%40example.com?")
        assert "Urgent OCT Scan" in fb_json["summary_text"]

        # With SMTP_HOST configured -> attaches PDF bytes via smtplib.SMTP
        monkeypatch.setenv("SMTP_HOST", "smtp.example.org")
        monkeypatch.setenv("SMTP_PORT", "587")
        monkeypatch.setenv("SMTP_USE_TLS", "true")
        monkeypatch.setenv("SMTP_USER", "clinic@example.org")
        monkeypatch.setenv("SMTP_PASSWORD", "secret")

        mock_smtp_instance = MagicMock()
        mock_smtp_cls = MagicMock()
        mock_smtp_cls.return_value.__enter__.return_value = mock_smtp_instance

        with patch("app.api.routes_scans.smtplib.SMTP", mock_smtp_cls):
            smtp_res = client.post(
                f"/api/visits/{visit_id}/send-report",
                json={"recipient_email": "patient@example.com"},
                headers=headers,
            )

        assert smtp_res.status_code == 200
        assert smtp_res.json()["delivery_method"] == "smtp"
        mock_smtp_instance.starttls.assert_called_once()
        mock_smtp_instance.login.assert_called_once_with("clinic@example.org", "secret")
        mock_smtp_instance.send_message.assert_called_once()
        sent_msg = mock_smtp_instance.send_message.call_args[0][0]
        attachments = list(sent_msg.iter_attachments())
        assert len(attachments) == 1
        assert attachments[0].get_content_type() == "application/pdf"
        assert attachments[0].get_payload(decode=True)[:4] == b"%PDF"

