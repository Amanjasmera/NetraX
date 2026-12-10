import sys
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.config import UPLOAD_DIR  # noqa: E402
from app.core.classifier import DiabeticRetinopathyClassifier, ModelStatus  # noqa: E402
from app.database import SessionLocal, init_db  # noqa: E402
from app.services.screening_service import (  # noqa: E402
    MAX_INPUT_DIMENSION,
    ScreeningService,
    release_inference_memory,
    resize_max_dimension,
)


def test_classifier_and_screening_service_defer_weight_loading_until_first_use():
    service = ScreeningService()
    assert service.classifier.is_loaded is False
    assert service.classifier._model is None
    assert service.classifier._load_attempted is False

    # Accessing model_status / model triggers lazy checkpoint loading once
    status = service.classifier.model_status
    if service.classifier.weights_path.exists():
        assert status == ModelStatus.VERIFIED_TRAINED_CHECKPOINT
        assert service.classifier.is_loaded is True
    else:
        assert status == ModelStatus.MODEL_UNAVAILABLE


def test_lazy_classifier_runs_inference_mode_cleanly():
    clf = DiabeticRetinopathyClassifier(lazy=True)
    assert clf.is_loaded is False

    rgb = np.full((160, 160, 3), 120, dtype=np.uint8)
    result = clf.predict(rgb)
    assert clf.is_loaded is clf.weights_path.exists()
    assert result["predicted_grade"] in range(5)
    assert len(result["class_probabilities"]) == 5


def test_resize_max_dimension_caps_large_images_and_preserves_small():
    oversized = np.zeros((960, 1280, 3), dtype=np.uint8)
    resized = resize_max_dimension(oversized, max_dim=640)
    assert max(resized.shape[:2]) == 640
    assert resized.shape == (480, 640, 3)

    already_small = np.zeros((512, 512, 3), dtype=np.uint8)
    unchanged = resize_max_dimension(already_small, max_dim=640)
    assert unchanged.shape == (512, 512, 3)


def test_release_inference_memory_cross_platform_and_non_crashing():
    with patch("app.services.screening_service.gc.collect", wraps=__import__("gc").collect) as mock_gc:
        trimmed = release_inference_memory()
        assert mock_gc.called
        assert isinstance(trimmed, bool)


def test_screening_service_caps_oversized_upload_and_runs_memory_cleanup():
    init_db()
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_moderate_grade2.jpg"
    base_bgr = cv2.imread(str(sample_path))
    assert base_bgr is not None

    # Upscale clean sample to simulate high-resolution mobile/camera fundus upload (> 1200px)
    big_bgr = cv2.resize(base_bgr, (1400, 1050), interpolation=cv2.INTER_CUBIC)
    ok, enc = cv2.imencode(".jpg", big_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 95])
    assert ok
    big_bytes = enc.tobytes()

    db = SessionLocal()
    try:
        service = ScreeningService()
        assert service.classifier.is_loaded is False

        with patch("app.services.screening_service.release_inference_memory", wraps=release_inference_memory) as spy_trim:
            res = service.process_screening(
                db=db,
                image_bytes=big_bytes,
                patient_name="Memory Hardening Test Patient",
                age=58,
                gender="Female",
                eye_side="RIGHT",
            )
            assert spy_trim.called

        assert res["quality_status"] == "PASS"
        assert res["prediction"]["gradcam_url"] is not None

        # Saved raw image on disk must already be capped at MAX_INPUT_DIMENSION (640px)
        raw_filename = Path(res["raw_image_url"]).name
        raw_disk_path = UPLOAD_DIR / raw_filename
        assert raw_disk_path.exists()
        saved_raw = cv2.imread(str(raw_disk_path))
        assert saved_raw is not None
        assert max(saved_raw.shape[:2]) <= MAX_INPUT_DIMENSION
    finally:
        db.close()

