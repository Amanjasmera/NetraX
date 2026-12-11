import json
import sys
from pathlib import Path

import cv2
import httpx

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal, init_db  # noqa: E402
from app.ml.clinical_llm import (  # noqa: E402
    SYSTEM_PROMPT,
    generate_clinical_summary,
    parse_stored_clinical_summary,
)
from app.models import RetinalScan  # noqa: E402
from app.services.screening_service import ScreeningService  # noqa: E402


class _MockResponse:
    def __init__(self, json_data, status_code: int = 200):
        self._json_data = json_data
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise httpx.HTTPStatusError("HTTP error", request=None, response=None)

    def json(self):
        return self._json_data


def test_local_llm_ollama_and_openai_valid_json_responses(monkeypatch):
    monkeypatch.setenv("LOCAL_LLM_ENABLED", "true")
    monkeypatch.setenv("LOCAL_LLM_URL", "http://127.0.0.1:11434/api/generate")
    monkeypatch.setenv("LOCAL_LLM_MODEL", "medgemma2:e4b")

    captured = {}

    class _FakeOllamaClient:
        def __init__(self, timeout):
            captured["timeout"] = timeout

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, json):
            captured["url"] = url
            captured["payload"] = json
            return _MockResponse({
                "response": (
                    '{"clinical_impression": "OD Grade 2 Moderate NPDR (set [2, 3]); 2 suspected exudates.", '
                    '"patient_explanation": "Mild-to-moderate retinal blood vessel changes were seen; specialist follow-up is advised.", '
                    '"recommended_next_step": "Refer to an ophthalmologist within 4 weeks for OCT evaluation."}'
                )
            })

    monkeypatch.setattr(httpx, "Client", _FakeOllamaClient)
    out = generate_clinical_summary(
        predicted_grade=2,
        prediction_set=[2, 3],
        uncertainty_score=0.58,
        needs_doctor_review=True,
        eye_side="OD",
        lesion_summary={"hard_exudates": 2, "microaneurysms": 1, "hemorrhages": 0, "soft_exudates": 0},
    )

    assert out["source"] == "local_llm"
    assert "Grade 2" in out["clinical_impression"]
    assert len(out["patient_explanation"]) > 10
    assert "ophthalmologist" in out["recommended_next_step"].lower()
    assert captured["payload"]["model"] == "medgemma2:e4b"
    assert captured["payload"]["system"] == SYSTEM_PROMPT

    # Verify OpenAI-compatible endpoint support with fenced JSON response
    monkeypatch.setenv("LOCAL_LLM_URL", "http://127.0.0.1:8080/v1/chat/completions")

    class _FakeOpenAIClient:
        def __init__(self, timeout):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, json):
            assert json["messages"][0]["role"] == "system"
            return _MockResponse({
                "choices": [{
                    "message": {
                        "content": '```json\n{"clinical_impression": "OS Grade 0 clear.", "patient_explanation": "No signs seen.", "recommended_next_step": "Annual retinal exam in 12 months."}\n```'
                    }
                }]
            })

    monkeypatch.setattr(httpx, "Client", _FakeOpenAIClient)
    out_openai = generate_clinical_summary(
        predicted_grade=0,
        prediction_set=[0],
        uncertainty_score=0.12,
        needs_doctor_review=False,
        eye_side="OS",
    )
    assert out_openai["source"] == "local_llm"
    assert out_openai["recommended_next_step"] == "Annual retinal exam in 12 months."


def test_local_llm_fallback_on_timeout_connection_error_and_malformed_json(monkeypatch):
    monkeypatch.setenv("LOCAL_LLM_ENABLED", "true")
    monkeypatch.setenv("LOCAL_LLM_TIMEOUT_SEC", "2.5")

    # 1. Timeout
    class _TimeoutClient:
        def __init__(self, timeout):
            assert timeout == 2.5

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, json):
            raise httpx.ReadTimeout("Timed out")

    monkeypatch.setattr(httpx, "Client", _TimeoutClient)
    res_timeout = generate_clinical_summary(2, [2, 3], 0.61, True, "OD")
    assert res_timeout["source"] == "template_fallback"
    assert "[2, 3]" in res_timeout["clinical_impression"]

    # 2. Connection refused
    class _ConnErrClient:
        def __init__(self, timeout):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, json):
            raise httpx.ConnectError("Connection refused")

    monkeypatch.setattr(httpx, "Client", _ConnErrClient)
    res_conn = generate_clinical_summary(1, [1], 0.22, False, "OS")
    assert res_conn["source"] == "template_fallback"
    assert "clinical_impression" in res_conn and "patient_explanation" in res_conn and "recommended_next_step" in res_conn

    # 3. Malformed / incomplete JSON returned by LLM
    class _MalformedClient:
        def __init__(self, timeout):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, json):
            return _MockResponse({"response": "Not JSON at all -- incomplete {"})

    monkeypatch.setattr(httpx, "Client", _MalformedClient)
    res_bad = generate_clinical_summary(3, [3], 0.30, True, "OD")
    assert res_bad["source"] == "template_fallback"
    assert "Grade 3" in res_bad["clinical_impression"]


def test_deterministic_fallback_guidance_grade0_vs_grade2_and_ambiguous(monkeypatch):
    monkeypatch.setenv("LOCAL_LLM_ENABLED", "false")

    # Confident Grade 0 -> annual screening guidance
    g0 = generate_clinical_summary(
        predicted_grade=0,
        prediction_set=[0],
        uncertainty_score=0.08,
        needs_doctor_review=False,
        eye_side="OD",
        lesion_summary={"microaneurysms": 0, "hemorrhages": 0, "hard_exudates": 0, "soft_exudates": 0},
    )
    assert g0["source"] == "template_fallback"
    assert "annual" in g0["recommended_next_step"].lower() or "12 months" in g0["recommended_next_step"].lower()
    assert "ophthalmologist referral" not in g0["recommended_next_step"].lower()

    # Grade 2 -> ophthalmologist referral
    g2 = generate_clinical_summary(
        predicted_grade=2,
        prediction_set=[2],
        uncertainty_score=0.19,
        needs_doctor_review=True,
        eye_side="OS",
        lesion_summary={"microaneurysms": 4, "hemorrhages": 2, "hard_exudates": 5, "soft_exudates": 0},
    )
    assert g2["source"] == "template_fallback"
    assert "ophthalmologist" in g2["recommended_next_step"].lower()
    assert "microaneurysms" in g2["clinical_impression"].lower()
    assert "4 suspected" not in g2["clinical_impression"]

    # Grade 1 with ambiguous conformal set [1, 2] & needs_doctor_review=True -> ophthalmologist confirmation + mentions prediction set
    g_ambig = generate_clinical_summary(
        predicted_grade=1,
        prediction_set=[1, 2],
        uncertainty_score=0.62,
        needs_doctor_review=True,
        eye_side="RIGHT",
    )
    assert g_ambig["source"] == "template_fallback"
    assert "[1, 2]" in g_ambig["clinical_impression"]
    assert "ophthalmologist" in g_ambig["recommended_next_step"].lower()


def test_screening_service_persists_llm_summary_on_pass_and_skips_on_retake(monkeypatch):
    init_db()
    monkeypatch.setenv("LOCAL_LLM_ENABLED", "false")
    service = ScreeningService()

    # 1. Valid PASS scan generates and persists grounded clinical summary
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_severe_grade3.jpg"
    db = SessionLocal()
    try:
        res_pass = service.process_screening(
            db=db,
            image_bytes=sample_path.read_bytes(),
            patient_name="Clinical LLM Pass Patient",
            age=61,
            gender="Male",
            eye_side="RIGHT",
        )
        assert res_pass["quality_status"] == "PASS"
        assert res_pass["llm_clinical_summary"] is not None
        parsed = parse_stored_clinical_summary(res_pass["llm_clinical_summary"])
        assert parsed is not None
        assert parsed["source"] == "template_fallback"
        assert res_pass["clinical_summary"] == parsed

        scan_row = db.query(RetinalScan).filter(RetinalScan.id == res_pass["scan_id"]).first()
        assert scan_row is not None
        stored = json.loads(scan_row.llm_clinical_summary)
        assert set(stored.keys()) >= {"clinical_impression", "patient_explanation", "recommended_next_step", "source"}

        # 2. Failed RETAKE scan skips clinical summary generation (llm_clinical_summary is None)
        blurry_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_blurry_fail.jpg"
        res_blur = service.process_screening(
            db=db,
            image_bytes=blurry_path.read_bytes(),
            patient_name="Clinical LLM Retake Patient",
            age=54,
            gender="Female",
            eye_side="LEFT",
        )
        assert res_blur["quality_status"] == "RETAKE_BLUR"
        assert res_blur["llm_clinical_summary"] is None
        assert res_blur["clinical_summary"] is None
    finally:
        db.close()


def test_pdf_report_conformal_clinical_summary_and_retake_guard():
    """Verifies generated clinic PDF renders conformal set + 3-part clinical summary on PASS
    and labels RETAKE_* scans as Retake Required without fake grades."""
    import pypdf
    from app.core.report_generator import PDFReportGenerator

    init_db()
    generated_pdfs = []
    db = SessionLocal()
    try:
        sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_severe_grade3.jpg"
        service = ScreeningService()
        res_pass = service.process_screening(
            db=db,
            image_bytes=sample_path.read_bytes(),
            patient_name="PDF Conformal Verify",
            age=58,
            gender="Male",
            eye_side="RIGHT",
        )
        assert res_pass["quality_status"] == "PASS"

        # Verify custom ambiguous conformal set + 3-part summary render accurately on PASS PDF
        pass_payload = dict(res_pass)
        pass_payload["predicted_grade"] = 2
        pass_payload["prediction_set"] = [2, 3]
        pass_payload["uncertainty_score"] = 0.58
        pass_payload["needs_doctor_review"] = True
        pass_payload["clinical_summary"] = {
            "clinical_impression": "Moderate-to-severe NPDR uncertainty requiring specialist review (<72h).",
            "patient_explanation": "Changes spotted in retinal vessels; a specialist check will confirm the stage.",
            "recommended_next_step": "Schedule ophthalmologist dilated exam within 1-2 weeks.",
            "source": "local_llm",
        }
        pass_pdf_path = PDFReportGenerator.generate_report(
            pass_payload,
            output_filename="test_pass_conformal_report.pdf",
            db=db,
        )
        generated_pdfs.append(pass_pdf_path)

        pass_reader = pypdf.PdfReader(pass_pdf_path)
        pass_text = "\n".join(page.extract_text() or "" for page in pass_reader.pages)
        assert "{Grade 2, Grade 3}" in pass_text
        assert "0.580" in pass_text
        assert "DOCTOR REVIEW REQUIRED" in pass_text
        assert "Grounded Clinical Summary (Local AI)" in pass_text
        assert "Moderate-to-severe NPDR uncertainty requiring specialist review" in pass_text
        assert "Changes spotted in retinal vessels" in pass_text
        assert "Schedule ophthalmologist dilated exam within 1-2 weeks." in pass_text

        # Verify RETAKE_BLUR PDF prints Retake Required (RETAKE_BLUR) and skips fake DR grades
        blurry_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_blurry_fail.jpg"
        res_blur = service.process_screening(
            db=db,
            image_bytes=blurry_path.read_bytes(),
            patient_name="PDF Retake Verify",
            age=52,
            gender="Female",
            eye_side="LEFT",
        )
        assert res_blur["quality_status"] == "RETAKE_BLUR"
        retake_pdf_path = PDFReportGenerator.generate_report(
            res_blur["record_id"],
            output_filename="test_retake_blur_report.pdf",
            db=db,
        )
        generated_pdfs.append(retake_pdf_path)

        retake_reader = pypdf.PdfReader(retake_pdf_path)
        retake_text = "\n".join(page.extract_text() or "" for page in retake_reader.pages)
        assert "Retake Required (RETAKE_BLUR)" in retake_text
        assert "Split Conformal Uncertainty" not in retake_text
        assert "Grounded Clinical Summary" not in retake_text
        assert "Grade 0 (" not in retake_text
        assert "Grade 2 (" not in retake_text
    finally:
        db.close()
        for pdf_file in generated_pdfs:
            Path(pdf_file).unlink(missing_ok=True)


