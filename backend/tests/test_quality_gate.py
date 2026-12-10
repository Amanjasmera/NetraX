import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.core.iqa import ImageQualityAssessor, IqaErrorCode  # noqa: E402
from app.database import SessionLocal, init_db  # noqa: E402
from app.ml.quality_gate import evaluate_quality_gate, evaluate_quality_gate_detailed, extract_fundus_mask  # noqa: E402
from app.models import RetinalScan  # noqa: E402
from app.services.screening_service import ScreeningService  # noqa: E402


def _make_synthetic_fundus(
    size: int = 512,
    radius: int = 210,
    blur: bool = False,
    dark: bool = False,
    glare: bool = False,
    sharp_vignette_after_blur: bool = False,
) -> np.ndarray:
    """
    Creates synthetic circular retinal fundus images inside a pure black background
    so black corner masking, interior blur, HSV dark, and HSV glare checks can be isolated.
    """
    img = np.zeros((size, size, 3), dtype=np.uint8)
    center = (size // 2, size // 2)

    # Retinal background (rich hemoglobin orange-red in BGR)
    cv2.circle(img, center, radius, (20, 72, 185), -1)

    # Crisp internal vasculature & lesions for realistic Laplacian sharpness inside mask
    rng = np.random.default_rng(7)
    noise = rng.integers(-18, 18, (size, size, 3), dtype=np.int16)
    mask = np.zeros((size, size), dtype=np.uint8)
    cv2.circle(mask, center, radius - 4, 255, -1)
    textured = np.clip(img.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    img[mask == 255] = textured[mask == 255]

    # Optic disc (bright oval) + macula + branching vessels
    cv2.circle(img, (center[0] - 75, center[1]), 34, (135, 220, 245), -1)
    cv2.circle(img, (center[0] + 65, center[1] + 6), 22, (12, 42, 130), -1)
    cv2.line(img, (center[0] - 75, center[1]), (center[0] + 95, center[1] - 65), (8, 28, 95), 3)
    cv2.line(img, (center[0] - 75, center[1]), (center[0] + 100, center[1] + 70), (8, 28, 95), 3)
    cv2.line(img, (center[0] - 75, center[1]), (center[0] - 10, center[1] - 120), (8, 28, 95), 2)

    if glare:
        # Large camera flash / reflection saturated patch inside the retina (>25% area, HSV V >= 252)
        cv2.circle(img, (center[0] + 20, center[1] - 20), int(radius * 0.55), (255, 255, 255), -1)

    if dark:
        # Scale down illumination heavily inside fundus (~V=42 inside circle)
        img = (img * 0.22).astype(np.uint8)

    if blur:
        img = cv2.GaussianBlur(img, (35, 35), 0)
        if sharp_vignette_after_blur:
            # Re-apply hard black outer vignette ring so ONLY an interior eroded mask avoids edge false-positives
            vignette = np.zeros((size, size), dtype=np.uint8)
            cv2.circle(vignette, center, radius, 255, -1)
            img[vignette == 0] = 0

    return img


def test_fundus_circular_masking_excludes_black_borders():
    normal = _make_synthetic_fundus()
    full_mask, inner_mask, fov_pct = extract_fundus_mask(normal)

    assert 40.0 < fov_pct < 75.0
    # Corner pixel (0, 0) must be masked out (0)
    assert full_mask[0, 0] == 0
    # Retinal center must be included (255)
    assert full_mask[256, 256] == 255
    # Inner mask must be strictly smaller than full mask to avoid vignette rim edge artifacts
    assert np.count_nonzero(inner_mask) < np.count_nonzero(full_mask)

    detailed = evaluate_quality_gate_detailed(normal)
    assert detailed["status"] == "PASS"
    # Masked HSV V mean (~185) should NOT be dragged down to ~95 by black corners
    assert detailed["illumination_score"] > 150.0


def test_quality_gate_all_four_outcomes_and_contract():
    # 1. Normal crisp fundus -> PASS
    normal = _make_synthetic_fundus()
    res_pass = evaluate_quality_gate(normal)
    assert set(res_pass.keys()) == {"status", "score", "reason"}
    assert res_pass["status"] == "PASS"
    assert isinstance(res_pass["score"], float)
    assert 0.5 <= res_pass["score"] <= 1.0
    assert isinstance(res_pass["reason"], str) and len(res_pass["reason"]) > 5

    # 2. Blurry fundus (even with razor-sharp outer vignette border!) -> RETAKE_BLUR
    blurry = _make_synthetic_fundus(blur=True, sharp_vignette_after_blur=True)
    res_blur = evaluate_quality_gate(blurry)
    assert set(res_blur.keys()) == {"status", "score", "reason"}
    assert res_blur["status"] == "RETAKE_BLUR"
    assert 0.0 <= res_blur["score"] < 0.5
    assert "blur" in res_blur["reason"].lower()

    # 3. Dark/underexposed fundus -> RETAKE_DARK
    dark = _make_synthetic_fundus(dark=True)
    res_dark = evaluate_quality_gate(dark)
    assert res_dark["status"] == "RETAKE_DARK"
    assert 0.0 <= res_dark["score"] < 0.5
    assert "dark" in res_dark["reason"].lower() or "underexposed" in res_dark["reason"].lower()

    # 4. Flash glare/overexposed fundus -> RETAKE_GLARE
    glare = _make_synthetic_fundus(glare=True)
    res_glare = evaluate_quality_gate(glare)
    assert res_glare["status"] == "RETAKE_GLARE"
    assert 0.0 <= res_glare["score"] < 0.5
    assert "glare" in res_glare["reason"].lower() or "overexposure" in res_glare["reason"].lower()

    # Wrapper parity
    legacy_glare = ImageQualityAssessor.assess_image(glare)
    assert legacy_glare["passed"] is False
    assert legacy_glare["status"] == "RETAKE_GLARE"
    assert IqaErrorCode.IMAGE_OVEREXPOSED.value in legacy_glare["error_codes"]


def test_quality_gate_env_var_thresholds(monkeypatch):
    normal = _make_synthetic_fundus()
    assert evaluate_quality_gate(normal)["status"] == "PASS"

    # Raise blur threshold impossibly high -> triggers RETAKE_BLUR cleanly
    monkeypatch.setenv("IQA_BLUR_THRESHOLD", "5000")
    assert evaluate_quality_gate(normal)["status"] == "RETAKE_BLUR"
    monkeypatch.delenv("IQA_BLUR_THRESHOLD")

    # Raise dark threshold above normal V mean -> triggers RETAKE_DARK
    monkeypatch.setenv("IQA_DARK_THRESHOLD", "220")
    assert evaluate_quality_gate(normal)["status"] == "RETAKE_DARK"
    monkeypatch.delenv("IQA_DARK_THRESHOLD")

    # Lower glare pixel + percent thresholds -> triggers RETAKE_GLARE
    monkeypatch.setenv("IQA_GLARE_PIXEL_THRESHOLD", "180")
    monkeypatch.setenv("IQA_GLARE_PERCENT_THRESHOLD", "5")
    assert evaluate_quality_gate(normal)["status"] == "RETAKE_GLARE"


@pytest.mark.parametrize(
    "case_kwargs,expected_status",
    [
        ({"blur": True, "sharp_vignette_after_blur": True}, "RETAKE_BLUR"),
        ({"dark": True}, "RETAKE_DARK"),
        ({"glare": True}, "RETAKE_GLARE"),
    ],
)
def test_screening_service_skips_pytorch_and_persists_retake_on_iqa_fail(
    monkeypatch, case_kwargs, expected_status
):
    init_db()
    service = ScreeningService()

    calls = {"count": 0}

    def _forbidden_inference(*args, **kwargs):
        calls["count"] += 1
        raise AssertionError("PyTorch DR inference must be skipped when Quality Gate fails!")

    monkeypatch.setattr(service.inference_pipeline, "run_inference", _forbidden_inference)

    bad_img = _make_synthetic_fundus(**case_kwargs)
    ok, buf = cv2.imencode(".jpg", bad_img)
    assert ok

    db = SessionLocal()
    try:
        res = service.process_screening(
            db=db,
            image_bytes=buf.tobytes(),
            patient_name=f"Retake Gate {expected_status}",
            age=55,
            gender="Male",
            eye_side="RIGHT",
        )

        # Strict assertion: PyTorch inference never invoked!
        assert calls["count"] == 0

        assert res["iqa"]["passed"] is False
        assert res["iqa"]["status"] == expected_status
        assert res["quality_status"] == expected_status
        assert 0.0 <= res["quality_score"] < 0.5
        assert res["predicted_grade"] is None
        assert res["prediction_set"] == []
        assert res["needs_doctor_review"] is False
        assert res["prediction"] is None

        # Verify persisted PostgreSQL/SQLite RetinalScan row
        scan_row = db.query(RetinalScan).filter(RetinalScan.id == res["scan_id"]).first()
        assert scan_row is not None
        assert scan_row.image_quality_ok is False
        assert scan_row.quality_status == expected_status
        assert 0.0 <= scan_row.quality_score < 0.5
        assert scan_row.predicted_grade is None
        assert list(scan_row.prediction_set or []) == []
        assert scan_row.needs_doctor_review is False
    finally:
        db.close()


def test_screening_service_passes_valid_fundus_through_quality_gate():
    init_db()
    service = ScreeningService()
    good_img = _make_synthetic_fundus()
    ok, buf = cv2.imencode(".jpg", good_img)
    assert ok

    db = SessionLocal()
    try:
        res = service.process_screening(
            db=db,
            image_bytes=buf.tobytes(),
            patient_name="Quality Gate Pass Patient",
            age=49,
            gender="Female",
            eye_side="LEFT",
        )
        assert res["iqa"]["passed"] is True
        assert res["iqa"]["status"] == "PASS"
        assert res["quality_status"] == "PASS"
        assert 0.5 <= res["quality_score"] <= 1.0
        assert res["predicted_grade"] is not None
        assert isinstance(res["prediction_set"], list) and len(res["prediction_set"]) >= 1
        assert res["prediction"] is not None
    finally:
        db.close()

