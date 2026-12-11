import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.core.auth import seed_default_users  # noqa: E402
from app.core.classifier import DiabeticRetinopathyClassifier  # noqa: E402
from app.core.gradcam import (  # noqa: E402
    RealGradCAM,
    align_crop_map_to_frame,
    generate_gradcam_visuals,
)
from app.database import SessionLocal, init_db  # noqa: E402
from app.ml.conformal import predict_conformal  # noqa: E402
from app.models import User  # noqa: E402
from app.api.routes_doctor_portal import get_doctor_review_queue  # noqa: E402
from app.services.inference import RetinalInferencePipeline  # noqa: E402
from app.services.screening_service import ScreeningService  # noqa: E402


def _make_fundus_with_bright_disc_and_peripheral_lesion(h: int = 480, w: int = 640) -> np.ndarray:
    """Synthetic circular fundus with healthy bright optic disc at (380, 240) and lesion at (200, 240)."""
    img = np.zeros((h, w, 3), dtype=np.uint8)
    cv2.circle(img, (320, 240), 210, (130, 55, 25), -1)  # Reddish-orange retinal background (RGB)
    cv2.circle(img, (380, 240), 34, (245, 225, 175), -1)  # Bright physiological optic disc
    cv2.circle(img, (200, 240), 16, (75, 20, 12), -1)     # Dark blot hemorrhage + exudate rim
    cv2.circle(img, (215, 228), 6, (235, 210, 95), -1)
    return img


def test_conformal_and_inference_expose_confidence_and_uncertainty_percentages():
    conf = predict_conformal([0.02, 0.03, 0.884, 0.046, 0.02])
    assert conf["confidence_pct"] == 88.4
    expected_unc_pct = round(conf["uncertainty_score"] * 100.0, 1)
    assert conf["uncertainty_pct"] == expected_unc_pct
    assert 0.0 <= conf["confidence_pct"] <= 100.0
    assert 0.0 <= conf["uncertainty_pct"] <= 100.0

    pipeline = RetinalInferencePipeline()
    rgb_160 = np.random.randint(40, 210, (160, 160, 3), dtype=np.uint8)
    out = pipeline.run_inference(rgb_160)
    assert "confidence_pct" in out
    assert "uncertainty_pct" in out
    assert 0.0 <= out["confidence_pct"] <= 100.0
    assert out["uncertainty_pct"] == round(out["uncertainty_score"] * 100.0, 1)


def test_gradcam_suppresses_healthy_optic_disc_and_fuses_peripheral_lesions(monkeypatch):
    clf = DiabeticRetinopathyClassifier()
    assert clf.model is not None

    fundus_rgb = _make_fundus_with_bright_disc_and_peripheral_lesion(480, 640)
    img_160 = cv2.resize(fundus_rgb, (160, 160), interpolation=cv2.INTER_AREA)

    # Synthetic raw Grad-CAM map peaking strongly on healthy optic disc (380, 240)
    # and moderately over peripheral hemorrhage (200, 240)
    def _fake_generate(self, tensor, class_idx=None):
        cam = np.zeros((160, 160), dtype=np.float32)
        cv2.circle(cam, (int(380 * 160 / 640), int(240 * 160 / 480)), 14, 0.95, -1)
        cv2.circle(cam, (int(200 * 160 / 640), int(240 * 160 / 480)), 12, 0.52, -1)
        return cv2.resize(cam, (256, 256), interpolation=cv2.INTER_LINEAR)

    monkeypatch.setattr(RealGradCAM, "generate", _fake_generate)

    # Case A: Lesions present ONLY at (200, 240), healthy optic disc at (380, 240)
    lesion_map_peripheral = np.zeros((480, 640), dtype=np.uint8)
    cv2.circle(lesion_map_peripheral, (200, 240), 18, 255, -1)

    heatmap_suppressed, _ = generate_gradcam_visuals(
        clf.model,
        img_160,
        target_dim=(640, 480),
        class_idx=3,
        overlay_base_rgb=fundus_rgb,
        lesion_map=lesion_map_peripheral,
    )

    disc_patch_a = heatmap_suppressed[225:255, 365:395]
    lesion_patch_a = heatmap_suppressed[225:255, 185:215]
    assert int(np.count_nonzero(lesion_patch_a)) > 0
    assert int(disc_patch_a.mean()) < int(lesion_patch_a.mean())
    # Pure black corners outside circular fundus
    assert np.all(heatmap_suppressed[:20, :20] == 0)

    # Case B: Peripapillary pathology surrounding disc -> preserve disc activation
    lesion_map_with_disc_neovasc = lesion_map_peripheral.copy()
    cv2.circle(lesion_map_with_disc_neovasc, (380, 240), 26, 255, -1)

    heatmap_preserved, _ = generate_gradcam_visuals(
        clf.model,
        img_160,
        target_dim=(640, 480),
        class_idx=3,
        overlay_base_rgb=fundus_rgb,
        lesion_map=lesion_map_with_disc_neovasc,
    )
    disc_patch_b = heatmap_preserved[225:255, 365:395]
    assert int(np.count_nonzero(disc_patch_b)) > int(np.count_nonzero(disc_patch_a))


def test_align_crop_map_to_frame_matches_native_dimensions():
    overlay_bgra = np.zeros((512, 512, 4), dtype=np.uint8)
    cv2.circle(overlay_bgra, (256, 256), 30, (0, 215, 255, 255), 2)
    aligned = align_crop_map_to_frame(overlay_bgra, (480, 640), crop_bounds=(30, 450, 110, 530))
    assert aligned.shape == (480, 640, 4)
    assert np.all(aligned[:, :110, 3] == 0)
    assert np.count_nonzero(aligned[30:450, 110:530, 3]) > 0


def test_screening_pipeline_and_doctor_queue_expose_percentages_and_aligned_mask_url():
    init_db()
    db = SessionLocal()
    try:
        seed_default_users(db)
        doctor_user = db.query(User).filter(User.role.ilike("doctor")).first()
        assert doctor_user is not None

        sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_severe_grade3.jpg"
        raw_bgr = cv2.imread(str(sample_path))
        assert raw_bgr is not None
        resized_bgr = cv2.resize(raw_bgr, (560, 420), interpolation=cv2.INTER_AREA)
        ok, enc = cv2.imencode(".jpg", resized_bgr)
        assert ok

        service = ScreeningService()
        body = service.process_screening(
            db=db,
            image_bytes=enc.tobytes(),
            patient_name="Explainability Verify Patient",
            age=59,
            gender="Male",
            eye_side="OS",
            diabetes_history="12 years",
        )

        assert body["iqa"]["passed"] is True
        assert 0.0 <= body["confidence_pct"] <= 100.0
        assert 0.0 <= body["uncertainty_pct"] <= 100.0
        assert body["prediction"]["confidence_pct"] == body["confidence_pct"]
        assert body["prediction"]["uncertainty_pct"] == body["uncertainty_pct"]

        mask_path = body["lesions"]["mask_path"]
        assert mask_path and Path(mask_path).exists()
        mask_rgba = cv2.imread(mask_path, cv2.IMREAD_UNCHANGED)
        assert mask_rgba is not None
        assert mask_rgba.shape[:2] == resized_bgr.shape[:2]
        assert mask_rgba.shape[2] == 4

        queue = get_doctor_review_queue(
            status_filter="ALL",
            icdr_grade=None,
            search=body["record_id"],
            limit=50,
            current_user=doctor_user,
            db=db,
        )
        matched = next((q for q in queue if q.record_id == body["record_id"]), None)
        assert matched is not None
        assert 0.0 <= matched.confidence_pct <= 100.0
        assert matched.uncertainty_pct == body["uncertainty_pct"]
        assert matched.lesion_mask_url is not None
        assert "/api/v1/files/" in matched.lesion_mask_url
        assert len(matched.visit_scans) >= 1
        assert matched.visit_scans[0].lesion_mask_url == matched.lesion_mask_url
        assert matched.visit_scans[0].confidence_pct == matched.confidence_pct
        assert matched.visit_scans[0].uncertainty_pct == matched.uncertainty_pct
    finally:
        db.close()

