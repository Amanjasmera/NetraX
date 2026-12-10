import json
import sys
from pathlib import Path

import cv2
import numpy as np

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal, init_db  # noqa: E402
from app.ml.conformal import (  # noqa: E402
    DEFAULT_ALPHA,
    DEFAULT_Q_HAT,
    SplitConformalPredictor,
    compute_normalized_shannon_entropy,
    compute_split_conformal_quantile,
    predict_conformal,
)
from app.models import RetinalScan  # noqa: E402
from app.services.inference import RetinalInferencePipeline  # noqa: E402
from app.services.screening_service import ScreeningService  # noqa: E402
from scripts.calibrate_conformal import run_calibration  # noqa: E402


def test_high_confidence_grade0_gives_singleton_and_no_review(tmp_path, monkeypatch):
    cfg_path = tmp_path / "conformal_config.json"
    cfg_path.write_text(json.dumps({"q_hat": 0.78, "alpha": 0.10, "calibration_size": 300}), encoding="utf-8")
    monkeypatch.setenv("CONFORMAL_CONFIG_PATH", str(cfg_path))

    # Confident Grade 0
    res = predict_conformal([0.96, 0.02, 0.01, 0.005, 0.005])
    assert res["predicted_grade"] == 0
    assert res["prediction_set"] == [0]
    assert len(res["prediction_set"]) == 1
    assert 0.0 <= res["uncertainty_score"] < 0.25
    assert res["needs_doctor_review"] is False


def test_high_confidence_grade2_or_higher_always_requires_doctor_review(tmp_path, monkeypatch):
    cfg_path = tmp_path / "conformal_config.json"
    cfg_path.write_text(json.dumps({"q_hat": 0.78, "alpha": 0.10, "calibration_size": 300}), encoding="utf-8")
    monkeypatch.setenv("CONFORMAL_CONFIG_PATH", str(cfg_path))

    for grade in (2, 3, 4):
        probs = [0.005, 0.005, 0.005, 0.005, 0.005]
        probs[grade] = 0.98
        res = predict_conformal(probs)
        assert res["predicted_grade"] == grade
        assert res["prediction_set"] == [grade]
        assert len(res["prediction_set"]) == 1
        assert res["uncertainty_score"] < 0.20
        assert res["needs_doctor_review"] is True


def test_ambiguous_and_flat_probabilities_trigger_multigrade_set_and_review(tmp_path, monkeypatch):
    cfg_path = tmp_path / "conformal_config.json"
    cfg_path.write_text(json.dumps({"q_hat": 0.72, "alpha": 0.10, "calibration_size": 300}), encoding="utf-8")
    monkeypatch.setenv("CONFORMAL_CONFIG_PATH", str(cfg_path))

    # Ambiguous Moderate (2) vs Severe (3)
    res_ambiguous = predict_conformal([0.02, 0.03, 0.48, 0.42, 0.05])
    assert res_ambiguous["prediction_set"] == [2, 3]
    assert len(res_ambiguous["prediction_set"]) > 1
    assert res_ambiguous["uncertainty_score"] >= 0.45
    assert res_ambiguous["needs_doctor_review"] is True

    # Flat distribution under fallback default q_hat=0.85 -> covers all 5 grades and entropy=1.0
    missing_cfg = tmp_path / "does_not_exist.json"
    monkeypatch.setenv("CONFORMAL_CONFIG_PATH", str(missing_cfg))
    res_flat = predict_conformal([0.20, 0.20, 0.20, 0.20, 0.20])
    assert res_flat["prediction_set"] == [0, 1, 2, 3, 4]
    assert res_flat["uncertainty_score"] == 1.0
    assert res_flat["needs_doctor_review"] is True

    # Extreme empty-set fallback when q_hat is super tight -> returns [argmax(probs)]
    tight_cfg = tmp_path / "tight_conformal.json"
    tight_cfg.write_text(json.dumps({"q_hat": 0.10, "alpha": 0.05}), encoding="utf-8")
    monkeypatch.setenv("CONFORMAL_CONFIG_PATH", str(tight_cfg))
    res_tight = predict_conformal([0.10, 0.35, 0.30, 0.15, 0.10])
    assert res_tight["prediction_set"] == [1]
    assert res_tight["needs_doctor_review"] is True  # Normalized entropy ~0.93 >= 0.45


def test_missing_conformal_config_falls_back_safely(tmp_path, monkeypatch):
    missing_path = tmp_path / "nonexistent" / "conformal_config.json"
    monkeypatch.setenv("CONFORMAL_CONFIG_PATH", str(missing_path))

    predictor = SplitConformalPredictor()
    assert predictor.q_hat == DEFAULT_Q_HAT
    assert predictor.alpha == DEFAULT_ALPHA
    assert predictor.config_source == "fallback_default"

    out = predictor.predict({"Grade_0": 0.95, "Grade_1": 0.02, "Grade_2": 0.01, "Grade_3": 0.01, "Grade_4": 0.01})
    assert out.prediction_set == [0]
    assert out.needs_doctor_review is False


def test_calibrate_conformal_synthetic_demo_and_quantile_guarantee(tmp_path):
    out_file = tmp_path / "models" / "conformal_config.json"
    result = run_calibration(output_path=out_file, alpha=0.10, synthetic_demo=True, synthetic_count=250)

    assert out_file.exists()
    loaded = json.loads(out_file.read_text(encoding="utf-8"))
    for key in ("q_hat", "alpha", "calibration_size", "empirical_coverage", "avg_set_size", "model_name", "updated_at"):
        assert key in loaded
    assert loaded["alpha"] == 0.10
    assert loaded["calibration_size"] == 250
    assert 0.0 < loaded["q_hat"] <= 1.0
    assert loaded["empirical_coverage"] >= 0.90  # 1 - alpha coverage guarantee
    assert result["q_hat"] == loaded["q_hat"]

    # Direct split conformal quantile calculation check
    probs = np.array([
        [0.90, 0.05, 0.02, 0.02, 0.01],
        [0.80, 0.10, 0.05, 0.03, 0.02],
        [0.40, 0.45, 0.05, 0.05, 0.05],
        [0.10, 0.10, 0.60, 0.15, 0.05],
        [0.05, 0.05, 0.10, 0.70, 0.10],
    ])
    metrics = compute_split_conformal_quantile(probs, [0, 0, 1, 2, 3], alpha=0.10)
    assert metrics["empirical_coverage"] >= 0.90


def test_inference_pipeline_and_screening_service_wire_conformal_and_gradcam():
    pipeline = RetinalInferencePipeline()
    rgb_160 = np.random.randint(60, 200, (160, 160, 3), dtype=np.uint8)
    inf_res = pipeline.run_inference(rgb_160, num_mc_samples=4)

    assert "prediction_set" in inf_res and len(inf_res["prediction_set"]) >= 1
    assert 0.0 <= inf_res["uncertainty_score"] <= 1.0
    assert isinstance(inf_res["needs_doctor_review"], bool)
    assert "conformal_q_hat" in inf_res

    # End-to-end screening with crisp retinal sample confirms conformal persistence + Grad-CAM + lesions
    init_db()
    sample_path = BACKEND_DIR.parent / "frontend" / "public" / "samples" / "sample_moderate_grade2.jpg"
    img_bytes = sample_path.read_bytes()
    db = SessionLocal()
    try:
        service = ScreeningService()
        res = service.process_screening(
            db=db,
            image_bytes=img_bytes,
            patient_name="Conformal E2E Patient",
            age=56,
            gender="Male",
            eye_side="RIGHT",
        )
        assert res["quality_status"] == "PASS"
        assert res["prediction"]["gradcam_url"] is not None
        assert res["lesions"] is not None
        assert isinstance(res["prediction_set"], list) and len(res["prediction_set"]) >= 1
        assert 0.0 <= res["uncertainty_score"] <= 1.0

        scan_row = db.query(RetinalScan).filter(RetinalScan.id == res["scan_id"]).first()
        assert scan_row is not None
        assert scan_row.prediction_set == res["prediction_set"]
        assert scan_row.needs_doctor_review == res["needs_doctor_review"]
    finally:
        db.close()

