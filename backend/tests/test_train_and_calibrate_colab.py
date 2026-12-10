import csv
import json
import sys
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn as nn

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))
sys.path.insert(0, str(BACKEND_DIR / "scripts"))

import train_and_calibrate_colab as colab_script  # noqa: E402
from app.core.classifier import DiabeticRetinopathyClassifier, ModelStatus  # noqa: E402
from app.core.gradcam import generate_gradcam_visuals  # noqa: E402
from app.ml.conformal import SplitConformalPredictor  # noqa: E402
from app.services.inference import RetinalInferencePipeline  # noqa: E402


def test_qwk_and_stratified_split_70_15_15():
    assert abs(colab_script.compute_qwk([0, 1, 2, 3, 4], [0, 1, 2, 3, 4]) - 1.0) < 1e-9
    assert colab_script.compute_qwk([0, 0, 4, 4], [4, 4, 0, 0]) <= 0.0

    # 100 stratified records (20 per grade) -> exact 70 / 15 / 15 split
    records = [
        colab_script.SampleRecord(image_path=Path(f"img_{i}.png"), label=i % 5)
        for i in range(100)
    ]
    train_r, val_r, cal_r = colab_script.stratified_split_70_15_15(records, seed=42)
    assert len(train_r) == 70
    assert len(val_r) == 15
    assert len(cal_r) == 15
    assert {r.label for r in train_r} == {0, 1, 2, 3, 4}
    assert {r.label for r in val_r} == {0, 1, 2, 3, 4}
    assert {r.label for r in cal_r} == {0, 1, 2, 3, 4}


def test_combined_aptos_idrid_ddr_csv_loading(tmp_path):
    aptos_dir = tmp_path / "aptos_imgs"
    idrid_dir = tmp_path / "idrid_imgs"
    aptos_dir.mkdir()
    idrid_dir.mkdir()

    dummy = np.full((64, 64, 3), 140, dtype=np.uint8)
    cv2.imwrite(str(aptos_dir / "apt_001.png"), dummy)
    cv2.imwrite(str(idrid_dir / "IDRiD_001.jpg"), dummy)

    csv1 = tmp_path / "aptos.csv"
    with csv1.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["id_code", "diagnosis"])
        w.writerow(["apt_001", "2"])

    csv2 = tmp_path / "idrid.csv"
    with csv2.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["image_id", "grade"])
        w.writerow(["IDRiD_001.jpg", "4"])

    records = colab_script.load_dataset_records([csv1, csv2], [aptos_dir, idrid_dir])
    assert len(records) == 2
    assert [(r.image_path.name, r.label) for r in records] == [
        ("apt_001.png", 2),
        ("IDRiD_001.jpg", 4),
    ]


def test_retfound_encoder_weight_unwrapping(tmp_path):
    class _MiniEncoder(nn.Module):
        def __init__(self):
            super().__init__()
            self.patch_embed = nn.Conv2d(3, 8, kernel_size=3, padding=1)
            self.norm = nn.LayerNorm(8)

    model_enc = _MiniEncoder()
    ckpt_path = tmp_path / "retfound_mock.pth"
    torch.save(
        {
            "model": {
                "encoder.patch_embed.weight": torch.ones_like(model_enc.patch_embed.weight),
                "encoder.patch_embed.bias": torch.zeros_like(model_enc.patch_embed.bias),
                "decoder_pred.weight": torch.randn(4, 8),
                "head.weight": torch.randn(5, 8),
            }
        },
        str(ckpt_path),
    )

    colab_script._load_retfound_encoder_weights(model_enc, ckpt_path)
    assert torch.allclose(model_enc.patch_embed.weight, torch.ones_like(model_enc.patch_embed.weight))


def test_synthetic_end_to_end_training_conformal_and_inference_compatibility(tmp_path):
    out_dir = tmp_path / "colab_outputs"
    args = colab_script.parse_args([
        "--synthetic-demo",
        "--synthetic-count", "45",
        "--backbone", "efficientnet_b3",
        "--img-size", "160",
        "--epochs", "1",
        "--batch-size", "8",
        "--alpha", "0.10",
        "--no-pretrained",
        "--output-dir", str(out_dir),
    ])
    summary = colab_script.run_training_and_calibration(args)

    ckpt_path = Path(summary["checkpoint_path"])
    conf_path = Path(summary["conformal_config_path"])
    assert ckpt_path.is_file() and ckpt_path.name == "best_dr_model.pth"
    assert conf_path.is_file() and conf_path.name == "conformal_config.json"

    conf_data = json.loads(conf_path.read_text(encoding="utf-8"))
    assert conf_data["alpha"] == 0.10
    assert conf_data["calibration_size"] > 0
    assert conf_data["empirical_coverage"] >= 0.85
    assert conf_data["avg_set_size"] >= 1.0
    assert conf_data["backbone"] == "efficientnet_b3"

    # Verify compatibility directly with DiabeticRetinopathyClassifier, RetinalInferencePipeline, and Grad-CAM
    classifier = DiabeticRetinopathyClassifier(weights_path=str(ckpt_path))
    assert classifier.model_status == ModelStatus.VERIFIED_TRAINED_CHECKPOINT
    assert classifier.backbone_name == "efficientnet_b3"

    conformal = SplitConformalPredictor(config_path=str(conf_path))
    pipeline = RetinalInferencePipeline(
        classifier=classifier,
        conformal_predictor=conformal,
        num_mc_samples=2,
    )

    rgb_160 = np.random.randint(40, 210, (160, 160, 3), dtype=np.uint8)
    pred = pipeline.run_inference(rgb_160)
    assert pred["is_verified_checkpoint"] is True
    assert 0 <= pred["predicted_grade"] <= 4
    assert isinstance(pred["prediction_set"], list) and len(pred["prediction_set"]) >= 1
    assert 0.0 <= pred["uncertainty_score"] <= 1.0
    assert "efficientnet_b3" in pred["model_provenance"]

    heatmap_rgb, overlay_rgb = generate_gradcam_visuals(classifier.model, rgb_160, target_dim=(160, 160))
    assert heatmap_rgb.shape == (160, 160, 3)
    assert overlay_rgb.shape == (160, 160, 3)

