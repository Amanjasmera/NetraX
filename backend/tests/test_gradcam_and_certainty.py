import sys
from pathlib import Path

import cv2
import numpy as np

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.core.classifier import DiabeticRetinopathyClassifier  # noqa: E402
from app.core.gradcam import generate_gradcam_visuals  # noqa: E402
from app.core.preprocessor import RetinalPreprocessor  # noqa: E402
from app.ml.clinical_llm import generate_clinical_summary  # noqa: E402


def test_gradcam_circular_masking_keeps_corners_pure_black_and_focuses_hotspots():
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_severe_grade3.jpg"
    raw_bgr = cv2.imread(str(sample_path))
    assert raw_bgr is not None

    # Create letterboxed circular fundus with dark pure-black borders on left & right corners
    padded_bgr = np.zeros((480, 640, 3), dtype=np.uint8)
    resized_disc = cv2.resize(raw_bgr, (420, 420), interpolation=cv2.INTER_AREA)
    padded_bgr[30:450, 110:530] = resized_disc
    # Enforce clean dark corners outside central circle
    yy, xx = np.ogrid[:480, :640]
    outside_disc = ((xx - 320) ** 2 + (yy - 240) ** 2) > (205 ** 2)
    padded_bgr[outside_disc] = 0

    crop_bounds = RetinalPreprocessor.get_retina_crop_bounds(padded_bgr)
    model_rgb_160 = RetinalPreprocessor.process_for_model(padded_bgr, target_size=(160, 160))
    raw_rgb = cv2.cvtColor(padded_bgr, cv2.COLOR_BGR2RGB)

    clf = DiabeticRetinopathyClassifier()
    assert clf.model is not None

    heatmap_rgb, overlay_rgb = generate_gradcam_visuals(
        clf.model,
        model_rgb_160,
        target_dim=(640, 480),
        class_idx=3,
        overlay_base_rgb=raw_rgb,
        crop_bounds=crop_bounds,
    )

    assert heatmap_rgb.shape == (480, 640, 3)
    assert overlay_rgb.shape == (480, 640, 3)

    # Outer dark corners MUST remain 100% pure black (never green/teal fog)
    assert np.all(heatmap_rgb[:20, :20] == 0)
    assert np.all(overlay_rgb[:20, :20] == 0)
    assert np.all(heatmap_rgb[-20:, -20:] == 0)
    assert np.all(overlay_rgb[-20:, -20:] == 0)

    # Focal hotspots inside the retina must be non-empty, while suppressed (<0.35) areas remain black in heatmap_rgb
    active_hot_pixels = int(np.count_nonzero(heatmap_rgb.sum(axis=2) > 0))
    total_disc_pixels = int(np.sum(~outside_disc))
    assert active_hot_pixels > 0
    assert active_hot_pixels < total_disc_pixels  # Background noise (< 0.35) suppressed rather than flooding entire eye


def test_clinical_llm_plain_english_certainty_without_entropy_contradictions(monkeypatch):
    monkeypatch.setenv("LOCAL_LLM_ENABLED", "false")

    high_cert = generate_clinical_summary(
        predicted_grade=0,
        prediction_set=[0],
        uncertainty_score=0.698,
        needs_doctor_review=False,
        eye_side="OD",
    )
    assert "shannon" not in high_cert["clinical_impression"].lower()
    assert "entropy" not in high_cert["clinical_impression"].lower()
    assert "high single-grade certainty" in high_cert["clinical_impression"].lower()

    uncertain = generate_clinical_summary(
        predicted_grade=2,
        prediction_set=[2, 3],
        uncertainty_score=0.698,
        needs_doctor_review=True,
        eye_side="OS",
    )
    assert "shannon" not in uncertain["clinical_impression"].lower()
    assert "entropy" not in uncertain["clinical_impression"].lower()
    assert "borderline features" in uncertain["clinical_impression"].lower()
    assert "[2, 3]" in uncertain["clinical_impression"]
    assert "clinician verification recommended" in uncertain["clinical_impression"].lower()

