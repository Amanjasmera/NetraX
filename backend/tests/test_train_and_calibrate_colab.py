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
from app.core.classifier import DINOV2_TIMM_NAME, DiabeticRetinopathyClassifier, ModelStatus  # noqa: E402
from app.core.gradcam import generate_gradcam_visuals, reshape_vit_tokens_to_spatial  # noqa: E402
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


def test_retfound_dinov2_detection_unwrapping_interpolation_and_hf_download(tmp_path, monkeypatch):
    import sys
    import types
    import timm

    # Build authentic RETFound-DINOv2 (vit_large_patch14_dinov2.lvd142m, 14x14 patch) encoder keys
    real_dinov2 = timm.create_model(
        DINOV2_TIMM_NAME,
        pretrained=False,
        num_classes=0,
        global_pool="avg",
        img_size=224,
        dynamic_img_size=True,
    )
    src_state = real_dinov2.state_dict()

    # Simulate a 518x518 Meta/RETFound DINOv2 checkpoint wrapped inside `teacher` + `backbone.` prefix
    # where pos_embed has grid 37x37 (1 + 1369 = 1370 tokens) and includes non-encoder keys
    wrapped_teacher = {}
    for k, v in src_state.items():
        if k == "pos_embed":
            wrapped_teacher["backbone.pos_embed"] = torch.randn(1, 1 + 37 * 37, 1024)
        else:
            wrapped_teacher[f"backbone.{k}"] = v.clone() + 0.01
    wrapped_teacher["dino_head.mlp.0.weight"] = torch.randn(64, 1024)

    ckpt_path = tmp_path / "RETFound_dinov2_meh.pth"
    torch.save({"teacher": wrapped_teacher}, str(ckpt_path))

    # 1. Verify HuggingFace repo auto-discovery passes HF_TOKEN cleanly
    called = {}
    fake_hf = types.ModuleType("huggingface_hub")
    fake_hf.list_repo_files = lambda repo_id, token=None: (
        called.update({"repo_id": repo_id, "list_token": token})
        or ["README.md", "config.json", "RETFound_dinov2_meh.pth"]
    )
    fake_hf.hf_hub_download = lambda repo_id, filename, token=None: (
        called.update({"filename": filename, "dl_token": token}) or str(ckpt_path)
    )
    monkeypatch.setitem(sys.modules, "huggingface_hub", fake_hf)
    monkeypatch.setenv("HF_TOKEN", "hf_test_token_123")

    resolved = colab_script.resolve_retfound_weights_path(hf_retfound_repo="YukunZhou/RETFound_dinov2_meh")
    assert resolved == ckpt_path
    assert called == {
        "repo_id": "YukunZhou/RETFound_dinov2_meh",
        "list_token": "hf_test_token_123",
        "filename": "RETFound_dinov2_meh.pth",
        "dl_token": "hf_test_token_123",
    }

    # 2. Verify unwrapping, normalization, 14x14 DINOv2 detection, and pos_embed interpolation (37x37 -> 16x16)
    raw = colab_script._load_checkpoint_file(resolved)
    unwrapped, meta = colab_script._unwrap_checkpoint_state_dict(raw)
    normalized = colab_script._normalize_vit_state_keys(unwrapped)
    assert "dino_head.mlp.0.weight" not in normalized
    arch_label, timm_name = colab_script.detect_retfound_architecture(normalized, metadata=meta)
    assert arch_label == "retfound_dinov2"
    assert timm_name == DINOV2_TIMM_NAME

    target_dinov2 = timm.create_model(
        timm_name,
        pretrained=False,
        num_classes=0,
        global_pool="avg",
        img_size=224,
        dynamic_img_size=True,
    )
    matched, expected = colab_script.load_retfound_backbone_strictly(
        target_dinov2,
        normalized,
        weights_label="YukunZhou/RETFound_dinov2_meh",
    )
    assert matched == expected
    assert tuple(target_dinov2.pos_embed.shape) == (1, 257, 1024)

    # 3. Verify strict safety guard raises RuntimeError on mismatched random/empty weights
    bad_exc = None
    try:
        colab_script.load_retfound_backbone_strictly(target_dinov2, {"unrelated.weight": torch.zeros(1)}, weights_label="bad")
    except RuntimeError as exc:
        bad_exc = exc
    assert bad_exc is not None and "mismatch" in str(bad_exc).lower()


def test_retfound_differential_lr_warmup_classifier_autodetect_and_gradcam_tokens(tmp_path):
    # Test Grad-CAM token reshaping across DINOv2 (16x16), DINOv2+registers (5 prefix), MAE (14x14), and MAE+registers
    t_dinov2 = torch.randn(1, 257, 64)
    assert tuple(reshape_vit_tokens_to_spatial(t_dinov2).shape) == (1, 64, 16, 16)
    t_dinov2_reg = torch.randn(1, 261, 64)
    assert tuple(reshape_vit_tokens_to_spatial(t_dinov2_reg).shape) == (1, 64, 16, 16)
    t_mae = torch.randn(1, 197, 64)
    assert tuple(reshape_vit_tokens_to_spatial(t_mae).shape) == (1, 64, 14, 14)
    t_mae_reg = torch.randn(1, 201, 64)
    assert tuple(reshape_vit_tokens_to_spatial(t_mae_reg).shape) == (1, 64, 14, 14)

    # Instantiate DRGrader with RETFound-DINOv2 and verify differential LR + 2-epoch warmup + cosine schedule
    grader = colab_script.DRGrader(
        model_name=DINOV2_TIMM_NAME,
        pretrained=False,
        dropout=0.3,
        img_size=224,
    )
    optimizer, scheduler = colab_script.build_optimizer_and_scheduler(
        model=grader,
        epochs=6,
        is_retfound=True,
    )
    assert len(optimizer.param_groups) == 2
    assert optimizer.param_groups[0]["name"] == "backbone"
    assert optimizer.param_groups[1]["name"] == "head"
    # Warmup starts at 0.1 * base_lr (1e-6 backbone, 3e-5 head) then reaches 1e-5 / 3e-4 after epoch 2
    assert abs(optimizer.param_groups[0]["lr"] - 1e-6) < 1e-9
    assert abs(optimizer.param_groups[1]["lr"] - 3e-5) < 1e-9
    scheduler.step()
    scheduler.step()
    assert abs(optimizer.param_groups[0]["lr"] - 1e-5) < 1e-9
    assert abs(optimizer.param_groups[1]["lr"] - 3e-4) < 1e-9
    scheduler.step()
    assert optimizer.param_groups[0]["lr"] < 1e-5
    assert optimizer.param_groups[1]["lr"] < 3e-4

    # Save raw state_dict checkpoint (no metadata hint) and confirm classifier.py auto-detects retfound_dinov2 (14x14)
    ckpt_path = tmp_path / "best_dr_model.pth"
    torch.save({k: v.cpu() for k, v in grader.state_dict().items()}, str(ckpt_path))

    classifier = DiabeticRetinopathyClassifier(weights_path=str(ckpt_path))
    assert classifier.model_status == ModelStatus.VERIFIED_TRAINED_CHECKPOINT
    assert classifier.architecture == "retfound_dinov2"
    assert classifier.backbone_name == DINOV2_TIMM_NAME
    assert classifier.input_size == 224

    pipeline = RetinalInferencePipeline(classifier=classifier, num_mc_samples=2)
    rgb_160 = np.random.randint(40, 210, (160, 160, 3), dtype=np.uint8)
    pred = pipeline.run_inference(rgb_160)
    assert pred["is_verified_checkpoint"] is True
    assert pred["architecture"] == "retfound_dinov2"
    assert 0 <= pred["predicted_grade"] <= 4
    assert isinstance(pred["prediction_set"], list) and len(pred["prediction_set"]) >= 1

    # Verify full RealGradCAM backward & 16x16 patch heatmap generation on RETFound-DINOv2
    heatmap_rgb, overlay_rgb = generate_gradcam_visuals(classifier.model, rgb_160, target_dim=(224, 224))
    assert heatmap_rgb.shape == (224, 224, 3)
    assert overlay_rgb.shape == (224, 224, 3)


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
    assert colab_script.DEFAULT_IMG_SIZE_BY_ARCH["efficientnet_b3"] == 300
    assert colab_script.DEFAULT_IMG_SIZE_BY_ARCH["retfound_dinov2"] == 224
    assert colab_script.DEFAULT_IMG_SIZE_BY_ARCH["retfound_mae"] == 224

    raw_saved = torch.load(str(ckpt_path), map_location="cpu", weights_only=False)
    assert raw_saved["architecture"] == "efficientnet_b3"
    assert raw_saved["img_size"] == 160
    assert "val_qwk" in raw_saved and isinstance(raw_saved["state_dict"], dict)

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

