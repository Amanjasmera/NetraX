#!/usr/bin/env python3
"""
NETRA X — Standalone Training & Split Conformal Calibration Script (Colab / Kaggle T4 GPU)
===========================================================================================

Self-contained pipeline requiring only standard libraries + numpy, opencv-python, torch, and timm
(plus optional `huggingface_hub` when using `--hf-retfound-repo`).
Designed to run directly on a free Kaggle or Google Colab T4 GPU and export drop-in artifacts
for `backend/models/`:
  1. `best_dr_model.pth`     -> Checkpoint with `state_dict` + metadata (`architecture`, `img_size`, `val_qwk`)
  2. `conformal_config.json` -> Split Conformal Prediction calibration config (`alpha=0.10`)

Usage Examples
--------------
1. Fine-tune RETFound-DINOv2 directly from HuggingFace (`YukunZhou/RETFound_dinov2_meh`):
   HF_TOKEN=hf_xxx python train_and_calibrate_colab.py \\
     --csv /kaggle/input/aptos2019-blindness-detection/train.csv \\
     --images-dir /kaggle/input/aptos2019-blindness-detection/train_images \\
     --hf-retfound-repo YukunZhou/RETFound_dinov2_meh \\
     --epochs 15 --batch-size 16 --output-dir ./outputs

2. Fine-tune from local RETFound-DINOv2 or RETFound-MAE checkpoint:
   python train_and_calibrate_colab.py \\
     --csv /data/aptos/train.csv /data/idrid/labels.csv /data/ddr/labels.csv \\
     --images-dir /data/aptos/images /data/idrid/images /data/ddr/images \\
     --retfound-weights /data/weights/RETFound_dinov2_shanghai.pth \\
     --epochs 15 --batch-size 16 --output-dir ./outputs

3. Fine-tune EfficientNet-B3 (300x300) on APTOS 2019:
   python train_and_calibrate_colab.py \\
     --csv /kaggle/input/aptos2019-blindness-detection/train.csv \\
     --images-dir /kaggle/input/aptos2019-blindness-detection/train_images \\
     --backbone efficientnet_b3 --epochs 15 --batch-size 32 --output-dir ./outputs

4. Local offline verification:
   python train_and_calibrate_colab.py --synthetic-demo --epochs 2 --no-pretrained --img-size 160 --output-dir ./tmp_out
"""

import argparse
import csv
import json
import math
import os
import random
import re
import tempfile
import time
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np
import timm
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

NUM_CLASSES = 5
IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp")

DINOV2_TIMM_NAME = "vit_large_patch14_dinov2.lvd142m"
MAE_TIMM_NAME = "vit_large_patch16_224"

DEFAULT_IMG_SIZE_BY_ARCH = {
    "retfound_dinov2": 224,
    "retfound_mae": 224,
    "efficientnet_b3": 300,
    "efficientnet_b0": 160,
}


# =============================================================================
# 1. REPRODUCIBILITY & DATASET INGESTION
# =============================================================================


@dataclass(frozen=True)
class SampleRecord:
    image_path: Path
    label: int
    source: str = "dataset"


def seed_everything(seed: int = 42) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.cuda.manual_seed_all(seed)


def _resolve_image_file(images_dir: Path, id_code: str) -> Optional[Path]:
    raw_path = Path(id_code)
    candidates = [images_dir / raw_path]
    if raw_path.suffix == "":
        for ext in IMAGE_EXTENSIONS:
            candidates.append(images_dir / f"{id_code}{ext}")
    for cand in candidates:
        if cand.is_file():
            return cand
    stem = raw_path.stem
    for ext in IMAGE_EXTENSIONS:
        matches = list(images_dir.rglob(f"{stem}{ext}"))
        if matches:
            return matches[0]
    return None


def _pick_column(fieldnames: Optional[Sequence[str]], preferred: str, fallbacks: Sequence[str]) -> str:
    if not fieldnames:
        raise ValueError("CSV file has no header row.")
    lowered = {f.strip().lower(): f for f in fieldnames}
    if preferred.lower() in lowered:
        return lowered[preferred.lower()]
    for fb in fallbacks:
        if fb.lower() in lowered:
            return lowered[fb.lower()]
    raise ValueError(f"Could not find column '{preferred}' (or any of {fallbacks}) in CSV headers: {fieldnames}")


def load_dataset_records(
    csv_paths: Sequence[Path],
    image_dirs: Sequence[Path],
    id_col: str = "id_code",
    label_col: str = "diagnosis",
) -> List[SampleRecord]:
    """Loads one or multiple DR CSVs (APTOS 2019, IDRiD, DDR) paired with image directories."""
    if len(image_dirs) == 1 and len(csv_paths) > 1:
        paired_dirs = [image_dirs[0]] * len(csv_paths)
    elif len(image_dirs) == len(csv_paths):
        paired_dirs = list(image_dirs)
    else:
        raise ValueError(
            f"Pass either 1 shared --images-dir or match the number of --csv files "
            f"(got {len(csv_paths)} CSVs and {len(image_dirs)} image dirs)."
        )

    records: List[SampleRecord] = []
    skipped = 0
    for csv_path, img_dir in zip(csv_paths, paired_dirs):
        if not csv_path.is_file():
            raise FileNotFoundError(f"CSV file not found: {csv_path}")
        if not img_dir.is_dir():
            raise NotADirectoryError(f"Images directory not found: {img_dir}")

        with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            resolved_id_col = _pick_column(reader.fieldnames, id_col, ("image_id", "image", "filename", "id"))
            resolved_label_col = _pick_column(reader.fieldnames, label_col, ("level", "grade", "label", "dr_grade"))

            for row in reader:
                id_val = (row.get(resolved_id_col) or "").strip()
                raw_label = (row.get(resolved_label_col) or "").strip()
                if not id_val or raw_label == "":
                    skipped += 1
                    continue
                try:
                    label = int(float(raw_label))
                except ValueError:
                    skipped += 1
                    continue
                if label < 0 or label >= NUM_CLASSES:
                    skipped += 1
                    continue

                img_path = _resolve_image_file(img_dir, id_val)
                if img_path is None:
                    skipped += 1
                    continue
                records.append(SampleRecord(image_path=img_path, label=label, source=csv_path.stem))

    if not records:
        raise RuntimeError("No valid (image, label) records resolved from the supplied CSV(s) and image directories.")

    print(f"[Data] Loaded {len(records)} samples (skipped {skipped} missing/invalid rows).")
    return records


def generate_synthetic_dataset(root_dir: Path, n_samples: int = 120, seed: int = 42) -> Tuple[List[SampleRecord], Path]:
    """Creates a synthetic stratified fundus dataset on disk for local dry-run verification."""
    rng = np.random.default_rng(seed)
    img_dir = root_dir / "synthetic_images"
    img_dir.mkdir(parents=True, exist_ok=True)
    csv_path = root_dir / "synthetic_labels.csv"

    records: List[SampleRecord] = []
    class_probs = [0.40, 0.15, 0.25, 0.10, 0.10]
    labels = rng.choice(NUM_CLASSES, size=n_samples, p=class_probs)

    with csv_path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["id_code", "diagnosis"])
        for idx, grade in enumerate(labels):
            grade_int = int(grade)
            canvas = np.zeros((256, 256, 3), dtype=np.uint8)
            base_bgr = (30, 75 + grade_int * 8, 150 + grade_int * 15)
            cv2.circle(canvas, (128, 128), 108, base_bgr, -1)
            cv2.circle(canvas, (168, 128), 18, (85, 165, 225), -1)
            for _ in range(grade_int * 4 + 1):
                px = int(rng.integers(55, 200))
                py = int(rng.integers(55, 200))
                radius = int(rng.integers(2, 4 + grade_int))
                color = (20, 25, 180) if grade_int <= 2 else (40, 215, 235)
                cv2.circle(canvas, (px, py), radius, color, -1)

            id_code = f"syn_{idx:04d}"
            img_path = img_dir / f"{id_code}.png"
            cv2.imwrite(str(img_path), canvas)
            writer.writerow([id_code, grade_int])
            records.append(SampleRecord(image_path=img_path, label=grade_int, source="synthetic"))

    print(f"[Synthetic] Generated {len(records)} stratified fundus samples at {root_dir}")
    return records, csv_path


def stratified_split_70_15_15(
    records: Sequence[SampleRecord],
    train_ratio: float = 0.70,
    val_ratio: float = 0.15,
    cal_ratio: float = 0.15,
    seed: int = 42,
) -> Tuple[List[SampleRecord], List[SampleRecord], List[SampleRecord]]:
    """Deterministic stratified 3-way split (70% train / 15% val / 15% held-out calibration)."""
    if not math.isclose(train_ratio + val_ratio + cal_ratio, 1.0, abs_tol=1e-4):
        raise ValueError("Split ratios must sum to 1.0")

    rng = random.Random(seed)
    by_class: Dict[int, List[SampleRecord]] = defaultdict(list)
    for rec in records:
        by_class[rec.label].append(rec)

    train_set: List[SampleRecord] = []
    val_set: List[SampleRecord] = []
    cal_set: List[SampleRecord] = []

    for grade in sorted(by_class.keys()):
        bucket = list(by_class[grade])
        rng.shuffle(bucket)
        n = len(bucket)
        n_val = max(1, int(round(n * val_ratio))) if n >= 3 else 0
        n_cal = max(1, int(round(n * cal_ratio))) if n >= 3 else 0
        n_train = n - n_val - n_cal
        if n_train < 1 and n >= 1:
            n_train = 1
            remaining = n - 1
            n_val = remaining // 2
            n_cal = remaining - n_val

        train_set.extend(bucket[:n_train])
        val_set.extend(bucket[n_train:n_train + n_val])
        cal_set.extend(bucket[n_train + n_val:])

    rng.shuffle(train_set)
    rng.shuffle(val_set)
    rng.shuffle(cal_set)

    def _dist(items: Sequence[SampleRecord]) -> Dict[int, int]:
        counts = Counter(r.label for r in items)
        return {k: counts.get(k, 0) for k in range(NUM_CLASSES)}

    print(
        f"[Split] Train={len(train_set)} ({len(train_set)/len(records):.1%}) {_dist(train_set)} | "
        f"Val={len(val_set)} ({len(val_set)/len(records):.1%}) {_dist(val_set)} | "
        f"Cal={len(cal_set)} ({len(cal_set)/len(records):.1%}) {_dist(cal_set)}"
    )
    return train_set, val_set, cal_set


# =============================================================================
# 2. PREPROCESSING & DATASET LOADER (MATCHES app/core/preprocessor.py)
# =============================================================================


def crop_retina_circle(image_bgr: np.ndarray, tolerance: int = 15) -> np.ndarray:
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    mask = gray > tolerance
    if not np.any(mask):
        return image_bgr
    valid_rows = np.where(np.sum(mask, axis=1) > 0)[0]
    valid_cols = np.where(np.sum(mask, axis=0) > 0)[0]
    if len(valid_rows) == 0 or len(valid_cols) == 0:
        return image_bgr

    y_min, y_max = int(valid_rows[0]), int(valid_rows[-1])
    x_min, x_max = int(valid_cols[0]), int(valid_cols[-1])
    h, w = image_bgr.shape[:2]
    margin_y = int((y_max - y_min) * 0.02)
    margin_x = int((x_max - x_min) * 0.02)
    return image_bgr[
        max(0, y_min - margin_y):min(h, y_max + margin_y),
        max(0, x_min - margin_x):min(w, x_max + margin_x),
    ]


def ben_graham_preprocess_rgb(image_bgr: np.ndarray, img_size: int = 224) -> np.ndarray:
    cropped = crop_retina_circle(image_bgr)
    resized = cv2.resize(cropped, (img_size, img_size), interpolation=cv2.INTER_AREA)
    sigma = img_size / 30.0
    blurred = cv2.GaussianBlur(resized, (0, 0), sigmaX=sigma)
    enhanced = cv2.addWeighted(resized, 4.0, blurred, -4.0, 128)

    mask = np.zeros((img_size, img_size), dtype=np.uint8)
    cx, cy = img_size // 2, img_size // 2
    radius = int(img_size * 0.45)
    cv2.circle(mask, (cx, cy), radius, 255, -1)
    mask_blurred = cv2.GaussianBlur(mask, (15, 15), 0).astype(np.float32) / 255.0

    result_bgr = (
        enhanced.astype(np.float32) * mask_blurred[:, :, np.newaxis]
        + 128.0 * (1.0 - mask_blurred[:, :, np.newaxis])
    )
    result_bgr = np.clip(result_bgr, 0, 255).astype(np.uint8)
    return cv2.cvtColor(result_bgr, cv2.COLOR_BGR2RGB)


def augment_fundus_rgb(img_rgb: np.ndarray, seed_rng: Optional[np.random.Generator] = None) -> np.ndarray:
    rng = seed_rng or np.random.default_rng()
    out = img_rgb
    if rng.random() < 0.5:
        out = np.ascontiguousarray(out[:, ::-1, :])
    if rng.random() < 0.5:
        out = np.ascontiguousarray(out[::-1, :, :])
    k_rot = int(rng.integers(0, 4))
    if k_rot > 0:
        out = np.ascontiguousarray(np.rot90(out, k=k_rot))
    if rng.random() < 0.7:
        alpha = float(rng.uniform(0.90, 1.10))
        beta = float(rng.uniform(-10.0, 10.0))
        out = np.clip(out.astype(np.float32) * alpha + beta, 0.0, 255.0).astype(np.uint8)
    return out


class RetinalGradingDataset(Dataset):
    def __init__(self, records: Sequence[SampleRecord], img_size: int = 224, is_train: bool = False):
        self.records = list(records)
        self.img_size = int(img_size)
        self.is_train = bool(is_train)

    def __len__(self) -> int:
        return len(self.records)

    def __getitem__(self, idx: int) -> Tuple[torch.Tensor, torch.Tensor]:
        rec = self.records[idx]
        img_bgr = cv2.imread(str(rec.image_path))
        if img_bgr is None:
            img_bgr = np.full((self.img_size, self.img_size, 3), 128, dtype=np.uint8)

        img_rgb = ben_graham_preprocess_rgb(img_bgr, img_size=self.img_size)
        if self.is_train:
            img_rgb = augment_fundus_rgb(img_rgb)

        img_norm = img_rgb.astype(np.float32) / 255.0
        img_norm = (img_norm - IMAGENET_MEAN) / IMAGENET_STD
        tensor = torch.from_numpy(np.ascontiguousarray(img_norm)).permute(2, 0, 1).float()
        return tensor, torch.tensor(rec.label, dtype=torch.long)


# =============================================================================
# 3. RETFOUND-DINOV2 / MAE SMART LOADER & UNIFIED DRGrader ARCHITECTURE
# =============================================================================


def resolve_retfound_weights_path(
    retfound_weights: Optional[str] = None,
    hf_retfound_repo: Optional[str] = None,
    hf_retfound_filename: Optional[str] = None,
) -> Optional[Path]:
    """Resolves local RETFound path or downloads checkpoint via HuggingFace Hub using HF_TOKEN."""
    if retfound_weights:
        p = Path(retfound_weights).resolve()
        if not p.is_file():
            raise FileNotFoundError(f"RETFound weights file not found: {p}")
        return p

    if not hf_retfound_repo:
        return None

    try:
        from huggingface_hub import hf_hub_download, list_repo_files
    except ImportError as exc:
        raise ImportError(
            "Install `huggingface_hub` (`pip install huggingface_hub`) to download RETFound from HuggingFace."
        ) from exc

    hf_token = (
        os.environ.get("HF_TOKEN")
        or os.environ.get("HUGGINGFACE_HUB_TOKEN")
        or None
    )

    chosen_file = hf_retfound_filename
    if not chosen_file:
        try:
            repo_files = list(list_repo_files(repo_id=hf_retfound_repo, token=hf_token))
        except Exception as exc:
            raise RuntimeError(
                f"Unable to access HuggingFace repo '{hf_retfound_repo}'. If it is gated, accept the license terms "
                f"on HuggingFace and export `HF_TOKEN=hf_...` before retrying. Underlying error: {exc}"
            ) from exc

        priority_patterns = (
            lambda n: n.lower().endswith(".pth") and "retfound" in n.lower(),
            lambda n: n.lower().endswith(".pth"),
            lambda n: n.lower().endswith(".pt"),
            lambda n: Path(n).name.lower() in ("pytorch_model.bin", "model.safetensors"),
            lambda n: n.lower().endswith((".bin", ".safetensors")),
        )
        for pred in priority_patterns:
            matches = [f for f in repo_files if pred(f)]
            if matches:
                chosen_file = matches[0]
                break

        if not chosen_file:
            raise FileNotFoundError(
                f"No .pth/.pt/.bin/.safetensors checkpoint found in HuggingFace repo '{hf_retfound_repo}': {repo_files}"
            )

    print(f"[HuggingFace] Downloading '{chosen_file}' from '{hf_retfound_repo}'...")
    downloaded_path = hf_hub_download(
        repo_id=hf_retfound_repo,
        filename=chosen_file,
        token=hf_token,
    )
    return Path(downloaded_path)


def _unwrap_checkpoint_state_dict(raw_ckpt: Any) -> Tuple[Dict[str, torch.Tensor], Dict[str, Any]]:
    """Extracts raw state_dict and optional metadata from nested teacher/student/model dicts."""
    metadata: Dict[str, Any] = {}
    current = raw_ckpt
    for _ in range(3):
        if not isinstance(current, dict):
            break
        for meta_key in ("architecture", "backbone", "model_name", "img_size"):
            if meta_key in current and meta_key not in metadata:
                metadata[meta_key] = current[meta_key]

        selected = None
        for wrapper_key in ("teacher", "model", "state_dict", "model_state_dict", "student"):
            candidate = current.get(wrapper_key)
            if isinstance(candidate, dict):
                selected = candidate
                break
        if selected is not None:
            current = selected
        else:
            break

    if not isinstance(current, dict):
        raise ValueError(f"Unsupported checkpoint format: expected dict/OrderedDict, got {type(raw_ckpt)}")

    # Keep only tensor entries (skip non-tensor config entries mixed inside flat checkpoints)
    tensor_dict = {k: v for k, v in current.items() if isinstance(v, torch.Tensor)}
    if not tensor_dict:
        raise ValueError("Checkpoint contains zero tensor weights after unwrapping.")
    return tensor_dict, metadata


def _normalize_vit_state_keys(raw_state: Dict[str, torch.Tensor]) -> Dict[str, torch.Tensor]:
    """Strips wrapper prefixes (`module.`, `backbone.`, `encoder.`, `teacher.`, `student.`) and flattens chunked DINOv2 blocks."""
    normalized: Dict[str, torch.Tensor] = {}
    prefixes = ("module.", "backbone.", "encoder.", "teacher.", "student.")
    for orig_k, tensor in raw_state.items():
        clean_k = orig_k
        changed = True
        while changed:
            changed = False
            for pref in prefixes:
                if clean_k.startswith(pref):
                    clean_k = clean_k[len(pref):]
                    changed = True
                    break

        # Flatten Meta DINOv2 chunked blocks (`blocks.<chunk>.<block_idx>.` -> `blocks.<block_idx>.`)
        clean_k = re.sub(r"^blocks\.\d+\.(\d+\.)", r"blocks.\1", clean_k)
        # Skip training-only heads / MAE decoder / masking tokens
        if clean_k.startswith(("decoder", "mask_token", "head.", "classifier.", "dino_head.")):
            continue
        normalized[clean_k] = tensor
    return normalized


def detect_retfound_architecture(
    state: Dict[str, torch.Tensor],
    metadata: Optional[Dict[str, Any]] = None,
    hint: Optional[str] = None,
) -> Tuple[str, str]:
    """
    Auto-detects RETFound-DINOv2 (`vit_large_patch14_dinov2.lvd142m`) vs
    RETFound-MAE (`vit_large_patch16_224`) using `patch_embed.proj.weight` shape or metadata.
    Returns `(architecture_label, timm_model_name)`.
    """
    meta = metadata or {}
    meta_str = " ".join(
        str(x).lower()
        for x in (meta.get("architecture"), meta.get("backbone"), meta.get("model_name"), hint or "")
        if x
    )

    proj_w = state.get("patch_embed.proj.weight")
    if isinstance(proj_w, torch.Tensor) and proj_w.ndim == 4:
        patch_hw = (int(proj_w.shape[2]), int(proj_w.shape[3]))
        if patch_hw == (14, 14):
            return "retfound_dinov2", DINOV2_TIMM_NAME
        if patch_hw == (16, 16):
            return "retfound_mae", MAE_TIMM_NAME

    if "dinov2" in meta_str or any(".ls1.gamma" in k for k in state.keys()):
        return "retfound_dinov2", DINOV2_TIMM_NAME
    if "mae" in meta_str or "vit_large_patch16" in meta_str:
        return "retfound_mae", MAE_TIMM_NAME

    raise RuntimeError(
        "Could not determine RETFound architecture (`retfound_dinov2` 14x14 vs `retfound_mae` 16x16) from checkpoint weights."
    )


def interpolate_pos_embed(
    pos_embed_ckpt: torch.Tensor,
    target_shape: Tuple[int, ...],
    target_num_prefix_tokens: int = 1,
) -> torch.Tensor:
    """Bicubic-interpolates ViT positional embeddings when pretrain grid size differs from target (e.g. 518->224)."""
    if tuple(pos_embed_ckpt.shape) == tuple(target_shape):
        return pos_embed_ckpt

    if pos_embed_ckpt.ndim != 3 or len(target_shape) != 3:
        raise ValueError(f"Expected 3D pos_embed tensors, got {pos_embed_ckpt.shape} vs {target_shape}")

    _, n_ckpt, embed_dim = pos_embed_ckpt.shape
    _, n_tgt, tgt_dim = target_shape
    if embed_dim != tgt_dim:
        raise ValueError(f"pos_embed dim mismatch: checkpoint={embed_dim}, target={tgt_dim}")

    n_patch_tgt = n_tgt - target_num_prefix_tokens
    new_grid = int(math.isqrt(n_patch_tgt))
    if new_grid * new_grid != n_patch_tgt:
        raise ValueError(f"Target patch count {n_patch_tgt} is not a square grid.")

    # Infer checkpoint prefix token count (1 for CLS or 1 + reg_tokens)
    ckpt_prefix_count = None
    for cand_prefix in (target_num_prefix_tokens, 1, 5):
        rem = n_ckpt - cand_prefix
        if rem > 0 and int(math.isqrt(rem)) ** 2 == rem:
            ckpt_prefix_count = cand_prefix
            break
    if ckpt_prefix_count is None:
        # Handle checkpoints saved without CLS in pos_embed (DINOv2 sometimes omits prefix or prepends 1)
        if int(math.isqrt(n_ckpt)) ** 2 == n_ckpt:
            ckpt_prefix_count = 0
        else:
            raise ValueError(f"Unable to factor checkpoint pos_embed length {n_ckpt} into prefix + square grid.")

    n_patch_ckpt = n_ckpt - ckpt_prefix_count
    orig_grid = int(math.isqrt(n_patch_ckpt))

    dtype = pos_embed_ckpt.dtype
    patch_pos = pos_embed_ckpt[:, ckpt_prefix_count:, :].float()
    patch_pos = patch_pos.reshape(1, orig_grid, orig_grid, embed_dim).permute(0, 3, 1, 2)
    patch_pos = F.interpolate(patch_pos, size=(new_grid, new_grid), mode="bicubic", align_corners=False)
    patch_pos = patch_pos.permute(0, 2, 3, 1).reshape(1, new_grid * new_grid, embed_dim).to(dtype)

    if target_num_prefix_tokens == 0:
        return patch_pos

    if ckpt_prefix_count >= target_num_prefix_tokens:
        prefix_tokens = pos_embed_ckpt[:, :target_num_prefix_tokens, :]
    elif ckpt_prefix_count > 0:
        pad = torch.zeros((1, target_num_prefix_tokens - ckpt_prefix_count, embed_dim), dtype=dtype)
        prefix_tokens = torch.cat([pos_embed_ckpt[:, :ckpt_prefix_count, :], pad], dim=1)
    else:
        prefix_tokens = torch.zeros((1, target_num_prefix_tokens, embed_dim), dtype=dtype)

    out = torch.cat([prefix_tokens, patch_pos], dim=1)
    print(f"[RETFound] Interpolated pos_embed grid {orig_grid}x{orig_grid} -> {new_grid}x{new_grid} ({tuple(pos_embed_ckpt.shape)} -> {tuple(out.shape)})")
    return out


def _load_checkpoint_file(weights_path: Path) -> Any:
    if weights_path.suffix.lower() == ".safetensors":
        try:
            from safetensors.torch import load_file
            return load_file(str(weights_path), device="cpu")
        except ImportError as exc:
            raise ImportError("Install `safetensors` to read .safetensors RETFound checkpoints.") from exc
    try:
        return torch.load(str(weights_path), map_location="cpu", weights_only=False)
    except TypeError:
        return torch.load(str(weights_path), map_location="cpu")


def load_retfound_backbone_strictly(
    backbone: nn.Module,
    normalized_state: Dict[str, torch.Tensor],
    weights_label: str = "RETFound",
) -> Tuple[int, int]:
    """
    Interpolates pos_embed if needed and loads RETFound encoder weights into `backbone`.
    Raises RuntimeError if encoder keys fail to match cleanly (prevents silent random initialization).
    """
    backbone_state = backbone.state_dict()
    prepared: Dict[str, torch.Tensor] = {}

    for k, tensor in normalized_state.items():
        if k == "pos_embed" and "pos_embed" in backbone_state:
            target_shape = tuple(backbone_state["pos_embed"].shape)
            prefix_count = int(getattr(backbone, "num_prefix_tokens", 1))
            if tuple(tensor.shape) != target_shape:
                tensor = interpolate_pos_embed(tensor, target_shape, target_num_prefix_tokens=prefix_count)
        if k in backbone_state and tuple(backbone_state[k].shape) == tuple(tensor.shape):
            prepared[k] = tensor

    matched_count = len(prepared)
    expected_count = len(backbone_state)
    match_ratio = matched_count / float(max(1, expected_count))

    # Require substantial overlap (allows minor head-norm/reg_token differences when loading SSL encoders)
    if matched_count == 0 or match_ratio < 0.70:
        sample_ckpt = list(normalized_state.keys())[:8]
        sample_model = list(backbone_state.keys())[:8]
        raise RuntimeError(
            f"[{weights_label}] Checkpoint encoder mismatch! Matched only {matched_count}/{expected_count} "
            f"({match_ratio:.1%}) tensors. Aborting instead of silently falling back to random weights.\n"
            f"  Sample checkpoint keys: {sample_ckpt}\n"
            f"  Sample target keys    : {sample_model}"
        )

    missing, unexpected = backbone.load_state_dict(prepared, strict=False)
    # Only norm/fc_norm may legitimately be freshly initialized on some SSL encoders
    unexpected_blocks = [m for m in missing if m.startswith("blocks.") or m.startswith("patch_embed.")]
    assert not unexpected_blocks, (
        f"[{weights_label}] Critical ViT encoder layers missing from checkpoint: {unexpected_blocks[:10]}"
    )

    print(
        f"[{weights_label}] Loaded {matched_count}/{expected_count} ({match_ratio:.1%}) encoder tensors cleanly "
        f"(missing_noncritical={len(missing)}, ignored={len(unexpected)})"
    )
    return matched_count, expected_count


class DRGrader(nn.Module):
    """
    Unified DR Grader architecture matching `app.core.classifier.DRGrader`
    (`backbone.*` + MC-Dropout `classifier.*` 5-class head).
    """

    def __init__(
        self,
        model_name: str = "efficientnet_b3",
        pretrained: bool = True,
        dropout: float = 0.3,
        img_size: int = 224,
        preloaded_retfound_state: Optional[Dict[str, torch.Tensor]] = None,
        weights_label: str = "RETFound",
    ):
        super().__init__()
        self.model_name = model_name
        is_vit = "vit" in model_name.lower()

        create_kwargs: Dict[str, Any] = {
            "pretrained": bool(pretrained and preloaded_retfound_state is None),
            "num_classes": 0,
            "global_pool": "avg",
        }
        if is_vit:
            create_kwargs["img_size"] = int(img_size)
            create_kwargs["dynamic_img_size"] = True

        self.backbone = timm.create_model(model_name, **create_kwargs)
        if preloaded_retfound_state is not None:
            load_retfound_backbone_strictly(
                self.backbone,
                preloaded_retfound_state,
                weights_label=weights_label,
            )

        feature_dim = self.backbone.num_features
        self.classifier = nn.Sequential(
            nn.Dropout(dropout),
            nn.Linear(feature_dim, 256),
            nn.ReLU(),
            nn.Dropout(dropout / 2),
            nn.Linear(256, NUM_CLASSES),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        features = self.backbone(x)
        return self.classifier(features)


# =============================================================================
# 4. METRICS, CLASS-BALANCED LOSS, DIFFERENTIAL LR & TRAINING LOOP
# =============================================================================


def compute_class_balanced_weights(
    labels: Sequence[int],
    num_classes: int = NUM_CLASSES,
    power: float = 0.5,
) -> torch.Tensor:
    counts = np.bincount(np.asarray(labels, dtype=np.int64), minlength=num_classes).astype(np.float64)
    total = float(counts.sum())
    weights = np.ones(num_classes, dtype=np.float64)
    for c in range(num_classes):
        if counts[c] > 0:
            weights[c] = (total / (num_classes * counts[c])) ** power
        else:
            weights[c] = 1.0
    weights = weights / max(float(weights.mean()), 1e-8)
    return torch.tensor(weights, dtype=torch.float32)


def compute_qwk(y_true: Sequence[int], y_pred: Sequence[int], num_classes: int = NUM_CLASSES) -> float:
    """Computes Cohen's Quadratic Weighted Kappa (QWK) in pure NumPy."""
    yt = np.asarray(y_true, dtype=np.int64)
    yp = np.asarray(y_pred, dtype=np.int64)
    if yt.size == 0:
        return 0.0

    hist_t = np.bincount(yt, minlength=num_classes).astype(np.float64)
    hist_p = np.bincount(yp, minlength=num_classes).astype(np.float64)

    obs = np.zeros((num_classes, num_classes), dtype=np.float64)
    np.add.at(obs, (yt, yp), 1.0)
    exp = np.outer(hist_t, hist_p) / float(yt.size)

    idx = np.arange(num_classes, dtype=np.float64)
    w = ((idx[:, None] - idx[None, :]) ** 2) / float((num_classes - 1) ** 2)

    denom = float(np.sum(w * exp))
    if denom <= 1e-12:
        return 1.0 if np.array_equal(yt, yp) else 0.0
    return float(1.0 - np.sum(w * obs) / denom)


def build_optimizer_and_scheduler(
    model: DRGrader,
    epochs: int,
    is_retfound: bool,
    lr: Optional[float] = None,
    backbone_lr: Optional[float] = None,
    head_lr: Optional[float] = None,
    warmup_epochs: Optional[int] = None,
    weight_decay: float = 1e-2,
) -> Tuple[torch.optim.Optimizer, torch.optim.lr_scheduler.LRScheduler]:
    """
    Configures differential learning rates for RETFound fine-tuning (`backbone_lr=1e-5`,
    `head_lr=3e-4`, 2 linear warmup epochs + cosine decay) or standard CNN optimization.
    """
    if is_retfound:
        eff_backbone_lr = float(backbone_lr if backbone_lr is not None else 1e-5)
        eff_head_lr = float(head_lr if head_lr is not None else 3e-4)
        eff_warmup = int(warmup_epochs if warmup_epochs is not None else 2)
        param_groups = [
            {"params": list(model.backbone.parameters()), "lr": eff_backbone_lr, "name": "backbone"},
            {"params": list(model.classifier.parameters()), "lr": eff_head_lr, "name": "head"},
        ]
    else:
        eff_lr = float(lr if lr is not None else 3e-4)
        eff_backbone_lr = float(backbone_lr) if backbone_lr is not None else eff_lr
        eff_head_lr = float(head_lr) if head_lr is not None else eff_lr
        eff_warmup = int(warmup_epochs if warmup_epochs is not None else 0)
        if backbone_lr is not None or head_lr is not None:
            param_groups = [
                {"params": list(model.backbone.parameters()), "lr": eff_backbone_lr, "name": "backbone"},
                {"params": list(model.classifier.parameters()), "lr": eff_head_lr, "name": "head"},
            ]
        else:
            param_groups = [{"params": list(model.parameters()), "lr": eff_lr, "name": "all"}]

    optimizer = torch.optim.AdamW(param_groups, weight_decay=weight_decay)

    total_epochs = max(1, int(epochs))
    eff_warmup = max(0, min(eff_warmup, total_epochs))
    if eff_warmup > 0 and total_epochs > eff_warmup:
        warmup_sched = torch.optim.lr_scheduler.LinearLR(
            optimizer,
            start_factor=0.1,
            end_factor=1.0,
            total_iters=eff_warmup,
        )
        cosine_sched = torch.optim.lr_scheduler.CosineAnnealingLR(
            optimizer,
            T_max=max(1, total_epochs - eff_warmup),
            eta_min=1e-6,
        )
        scheduler: torch.optim.lr_scheduler.LRScheduler = torch.optim.lr_scheduler.SequentialLR(
            optimizer,
            schedulers=[warmup_sched, cosine_sched],
            milestones=[eff_warmup],
        )
    elif eff_warmup > 0:
        scheduler = torch.optim.lr_scheduler.LinearLR(
            optimizer,
            start_factor=0.1,
            end_factor=1.0,
            total_iters=eff_warmup,
        )
    else:
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(
            optimizer,
            T_max=total_epochs,
            eta_min=1e-6,
        )

    return optimizer, scheduler


@torch.no_grad()
def evaluate_model(
    model: nn.Module,
    loader: DataLoader,
    criterion: Optional[nn.Module],
    device: torch.device,
    use_amp: bool = False,
    mc_samples: int = 1,
) -> Tuple[float, float, float, np.ndarray, np.ndarray]:
    model.eval()
    if mc_samples > 1:
        for m in model.modules():
            if isinstance(m, (nn.Dropout, nn.Dropout2d, nn.Dropout3d)):
                m.train()

    total_loss = 0.0
    total_count = 0
    all_probs: List[np.ndarray] = []
    all_labels: List[int] = []

    amp_ctx = (
        torch.amp.autocast(device_type="cuda", enabled=use_amp)
        if hasattr(torch, "amp")
        else torch.cuda.amp.autocast(enabled=use_amp)
    )

    for xb, yb in loader:
        xb = xb.to(device, non_blocking=True)
        yb = yb.to(device, non_blocking=True)

        with amp_ctx:
            if mc_samples > 1:
                pass_probs = []
                loss_accum = 0.0
                for _ in range(mc_samples):
                    logits = model(xb)
                    if criterion is not None:
                        loss_accum += float(criterion(logits, yb).item())
                    pass_probs.append(torch.softmax(logits.float(), dim=1))
                probs = torch.stack(pass_probs, dim=0).mean(dim=0)
                batch_loss = loss_accum / float(mc_samples) if criterion is not None else 0.0
            else:
                logits = model(xb)
                batch_loss = float(criterion(logits, yb).item()) if criterion is not None else 0.0
                probs = torch.softmax(logits.float(), dim=1)

        bs = int(yb.size(0))
        total_loss += batch_loss * bs
        total_count += bs
        all_probs.append(probs.cpu().numpy())
        all_labels.extend(yb.cpu().tolist())

    probs_mat = np.concatenate(all_probs, axis=0)
    labels_arr = np.asarray(all_labels, dtype=np.int64)
    preds_arr = np.argmax(probs_mat, axis=1)
    acc = float(np.mean(preds_arr == labels_arr))
    qwk = compute_qwk(labels_arr, preds_arr)
    mean_loss = total_loss / max(1, total_count)
    return mean_loss, acc, qwk, probs_mat, labels_arr


# =============================================================================
# 5. FINITE-SAMPLE SPLIT CONFORMAL CALIBRATION (MATCHES app/ml/conformal.py)
# =============================================================================


def compute_split_conformal_quantile(
    probs_matrix: np.ndarray,
    labels: Sequence[int],
    alpha: float = 0.10,
) -> Dict[str, float]:
    n = int(len(labels))
    if n == 0 or probs_matrix.shape != (n, NUM_CLASSES):
        raise ValueError("Invalid calibration probability matrix shape.")

    labels_arr = np.asarray(labels, dtype=np.int64)
    scores = 1.0 - probs_matrix[np.arange(n), labels_arr]
    q_level = math.ceil((n + 1) * (1.0 - float(alpha))) / float(n)
    q_level = min(max(q_level, 0.0), 1.0)

    try:
        q_hat = float(np.quantile(scores, q_level, method="higher"))
    except TypeError:
        q_hat = float(np.quantile(scores, q_level, interpolation="higher"))

    covered = 0
    set_sizes: List[int] = []
    for i in range(n):
        p_row = probs_matrix[i]
        pred_set = [k for k in range(NUM_CLASSES) if (1.0 - float(p_row[k])) <= q_hat]
        if not pred_set:
            pred_set = [int(np.argmax(p_row))]
        set_sizes.append(len(pred_set))
        if int(labels_arr[i]) in pred_set:
            covered += 1

    return {
        "q_hat": round(q_hat, 6),
        "alpha": round(float(alpha), 4),
        "calibration_size": n,
        "empirical_coverage": round(covered / float(n), 4),
        "avg_set_size": round(float(np.mean(set_sizes)), 4),
    }


# =============================================================================
# 6. MAIN TRAINING & CALIBRATION ORCHESTRATOR
# =============================================================================


def run_training_and_calibration(args: argparse.Namespace) -> Dict[str, object]:
    seed_everything(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_amp = bool(device.type == "cuda" and not args.no_amp)

    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    resolved_retfound_path = resolve_retfound_weights_path(
        retfound_weights=args.retfound_weights,
        hf_retfound_repo=args.hf_retfound_repo,
        hf_retfound_filename=args.hf_retfound_filename,
    )

    preloaded_retfound_state: Optional[Dict[str, torch.Tensor]] = None
    weights_label = "RETFound"
    if resolved_retfound_path is not None:
        raw_ckpt = _load_checkpoint_file(resolved_retfound_path)
        unwrapped, meta = _unwrap_checkpoint_state_dict(raw_ckpt)
        preloaded_retfound_state = _normalize_vit_state_keys(unwrapped)
        architecture_label, backbone_name = detect_retfound_architecture(
            preloaded_retfound_state,
            metadata=meta,
            hint=args.hf_retfound_repo or resolved_retfound_path.name,
        )
        weights_label = args.hf_retfound_repo or resolved_retfound_path.name
        is_retfound = True
    else:
        backbone_name = args.backbone
        architecture_label = backbone_name
        is_retfound = False

    img_size = int(args.img_size) if args.img_size is not None else DEFAULT_IMG_SIZE_BY_ARCH.get(architecture_label, 224)

    tmp_ctx: Optional[tempfile.TemporaryDirectory] = None
    try:
        if args.synthetic_demo:
            tmp_ctx = tempfile.TemporaryDirectory(prefix="netrax_colab_syn_")
            records, _ = generate_synthetic_dataset(Path(tmp_ctx.name), n_samples=args.synthetic_count, seed=args.seed)
        else:
            if not args.csv or not args.images_dir:
                raise ValueError("Pass --csv and --images-dir, or run with --synthetic-demo for local verification.")
            records = load_dataset_records(
                csv_paths=[Path(p) for p in args.csv],
                image_dirs=[Path(p) for p in args.images_dir],
                id_col=args.id_col,
                label_col=args.label_col,
            )

        train_recs, val_recs, cal_recs = stratified_split_70_15_15(records, seed=args.seed)

        num_workers = args.num_workers
        if num_workers < 0:
            num_workers = 0 if os.name == "nt" else 2

        train_ds = RetinalGradingDataset(train_recs, img_size=img_size, is_train=True)
        val_ds = RetinalGradingDataset(val_recs, img_size=img_size, is_train=False)
        cal_ds = RetinalGradingDataset(cal_recs, img_size=img_size, is_train=False)

        pin_mem = device.type == "cuda"
        train_loader = DataLoader(train_ds, batch_size=args.batch_size, shuffle=True, num_workers=num_workers, pin_memory=pin_mem)
        val_loader = DataLoader(val_ds, batch_size=args.batch_size, shuffle=False, num_workers=num_workers, pin_memory=pin_mem)
        cal_loader = DataLoader(cal_ds, batch_size=args.batch_size, shuffle=False, num_workers=num_workers, pin_memory=pin_mem)

        model = DRGrader(
            model_name=backbone_name,
            pretrained=not args.no_pretrained,
            dropout=args.dropout,
            img_size=img_size,
            preloaded_retfound_state=preloaded_retfound_state,
            weights_label=weights_label,
        ).to(device)

        class_weights = compute_class_balanced_weights([r.label for r in train_recs]).to(device)
        criterion = nn.CrossEntropyLoss(weight=class_weights, label_smoothing=args.label_smoothing)

        optimizer, scheduler = build_optimizer_and_scheduler(
            model=model,
            epochs=args.epochs,
            is_retfound=is_retfound,
            lr=args.lr,
            backbone_lr=args.backbone_lr,
            head_lr=args.head_lr,
            warmup_epochs=args.warmup_epochs,
            weight_decay=args.weight_decay,
        )

        lr_desc = ", ".join(f"{g.get('name', 'group')}={g['lr']:.1e}" for g in optimizer.param_groups)
        print(
            f"[Config] device={device} (amp={use_amp}) | arch={architecture_label} ({backbone_name}) "
            f"| img_size={img_size} | epochs={args.epochs} | batch_size={args.batch_size} | lrs=[{lr_desc}]"
        )
        print(f"[Loss] Class-balanced CrossEntropy weights: {[round(float(w), 3) for w in class_weights.cpu().tolist()]}")

        scaler = (
            torch.amp.GradScaler("cuda", enabled=use_amp)
            if hasattr(torch, "amp")
            else torch.cuda.amp.GradScaler(enabled=use_amp)
        )
        amp_ctx = (
            torch.amp.autocast(device_type="cuda", enabled=use_amp)
            if hasattr(torch, "amp")
            else torch.cuda.amp.autocast(enabled=use_amp)
        )

        best_ckpt_path = output_dir / "best_dr_model.pth"
        best_val_qwk = -float("inf")
        best_val_loss = float("inf")
        history: List[Dict[str, float]] = []

        for epoch in range(1, args.epochs + 1):
            t0 = time.perf_counter()
            model.train()
            running_loss = 0.0
            seen = 0

            for xb, yb in train_loader:
                xb = xb.to(device, non_blocking=True)
                yb = yb.to(device, non_blocking=True)

                optimizer.zero_grad(set_to_none=True)
                with amp_ctx:
                    logits = model(xb)
                    loss = criterion(logits, yb)

                scaler.scale(loss).backward()
                scaler.unscale_(optimizer)
                torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=1.0)
                scaler.step(optimizer)
                scaler.update()

                bs = int(yb.size(0))
                running_loss += float(loss.item()) * bs
                seen += bs

            scheduler.step()
            train_loss = running_loss / max(1, seen)
            val_loss, val_acc, val_qwk, _, _ = evaluate_model(
                model=model,
                loader=val_loader,
                criterion=criterion,
                device=device,
                use_amp=use_amp,
                mc_samples=1,
            )

            improved = (val_qwk > best_val_qwk) or (math.isclose(val_qwk, best_val_qwk, abs_tol=1e-6) and val_loss < best_val_loss)
            if improved or not best_ckpt_path.exists():
                best_val_qwk = max(best_val_qwk, val_qwk)
                best_val_loss = min(best_val_loss, val_loss)
                cpu_state = {k: v.detach().cpu() for k, v in model.state_dict().items()}
                ckpt_payload = {
                    "state_dict": cpu_state,
                    "architecture": architecture_label,
                    "backbone": backbone_name,
                    "img_size": img_size,
                    "val_qwk": round(float(best_val_qwk), 4),
                    "val_acc": round(float(val_acc), 4),
                    "num_classes": NUM_CLASSES,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
                torch.save(ckpt_payload, str(best_ckpt_path))
                mark = "* [SAVED BEST]"
            else:
                mark = ""

            elapsed = time.perf_counter() - t0
            head_lr_now = optimizer.param_groups[-1]["lr"]
            history.append({
                "epoch": epoch,
                "train_loss": round(train_loss, 4),
                "val_loss": round(val_loss, 4),
                "val_acc": round(val_acc, 4),
                "val_qwk": round(val_qwk, 4),
                "lr": head_lr_now,
            })
            print(
                f"Epoch {epoch:02d}/{args.epochs:02d} ({elapsed:5.1f}s) | "
                f"train_loss={train_loss:.4f} | val_loss={val_loss:.4f} | "
                f"val_acc={val_acc:.4f} | val_qwk={val_qwk:.4f} | lr={head_lr_now:.2e} {mark}"
            )

        # Reload best checkpoint cleanly for finite-sample Split Conformal Calibration
        try:
            loaded_best = torch.load(str(best_ckpt_path), map_location=device, weights_only=False)
        except TypeError:
            loaded_best = torch.load(str(best_ckpt_path), map_location=device)
        best_state = loaded_best["state_dict"] if isinstance(loaded_best, dict) and "state_dict" in loaded_best else loaded_best
        model.load_state_dict(best_state)

        cal_loss, cal_acc, cal_qwk, cal_probs, cal_labels = evaluate_model(
            model=model,
            loader=cal_loader,
            criterion=criterion,
            device=device,
            use_amp=use_amp,
            mc_samples=args.mc_samples,
        )
        conformal_metrics = compute_split_conformal_quantile(
            probs_matrix=cal_probs,
            labels=cal_labels,
            alpha=args.alpha,
        )

        pretty_name = {
            "retfound_dinov2": f"RETFound-DINOv2 ({weights_label})",
            "retfound_mae": f"RETFound-MAE ({weights_label})",
            "efficientnet_b3": "EfficientNet-B3 (APTOS/Combined)",
            "efficientnet_b0": "EfficientNet-B0 (APTOS/Combined)",
        }.get(architecture_label, architecture_label)

        conformal_payload = {
            "q_hat": conformal_metrics["q_hat"],
            "alpha": conformal_metrics["alpha"],
            "calibration_size": conformal_metrics["calibration_size"],
            "empirical_coverage": conformal_metrics["empirical_coverage"],
            "avg_set_size": conformal_metrics["avg_set_size"],
            "model_name": pretty_name,
            "architecture": architecture_label,
            "backbone": backbone_name,
            "img_size": img_size,
            "best_val_qwk": round(float(best_val_qwk), 4),
            "cal_qwk": round(float(cal_qwk), 4),
            "cal_acc": round(float(cal_acc), 4),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        conformal_path = output_dir / "conformal_config.json"
        conformal_path.write_text(json.dumps(conformal_payload, indent=2), encoding="utf-8")

        metrics_path = output_dir / "training_metrics.json"
        metrics_path.write_text(json.dumps({"history": history, "conformal": conformal_payload}, indent=2), encoding="utf-8")

        print("\n=== Split Conformal Calibration Summary (Held-Out 15% Calibration Set) ===")
        print(f"Architecture               : {architecture_label} ({backbone_name}, {img_size}x{img_size})")
        print(f"Best Validation QWK        : {best_val_qwk:.4f}")
        print(f"Target Miscoverage (alpha) : {conformal_payload['alpha']:.2f} (>= {(1.0 - conformal_payload['alpha'])*100:.0f}% target coverage)")
        print(f"Calibration Samples (n)    : {conformal_payload['calibration_size']}")
        print(f"Calibrated Quantile q_hat  : {conformal_payload['q_hat']:.6f}")
        print(f"Empirical Coverage         : {conformal_payload['empirical_coverage']:.4f} ({conformal_payload['empirical_coverage']*100:.2f}%)")
        print(f"Average Prediction Set Size: {conformal_payload['avg_set_size']:.4f} classes")
        print(f"Calibration Acc / QWK      : {cal_acc:.4f} / {cal_qwk:.4f}")
        print(f"Saved Checkpoint           : {best_ckpt_path}")
        print(f"Saved Conformal Config     : {conformal_path}")
        print("\nDrop both files into `backend/models/` (`best_dr_model.pth` & `conformal_config.json`) for production use.")

        return {
            "checkpoint_path": str(best_ckpt_path),
            "conformal_config_path": str(conformal_path),
            "architecture": architecture_label,
            "backbone": backbone_name,
            "img_size": img_size,
            "best_val_qwk": round(float(best_val_qwk), 4),
            "conformal": conformal_payload,
            "history": history,
        }
    finally:
        if tmp_ctx is not None:
            tmp_ctx.cleanup()


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="NETRA X Colab/Kaggle T4 Training & Split Conformal Calibration Script"
    )
    parser.add_argument("--csv", nargs="+", default=None, help="One or more dataset CSV path(s) (id_code,diagnosis).")
    parser.add_argument("--images-dir", nargs="+", default=None, help="Corresponding image folder(s).")
    parser.add_argument("--id-col", default="id_code", help="CSV column name for image filename/id (default: id_code).")
    parser.add_argument("--label-col", default="diagnosis", help="CSV column name for ICDR grade 0-4 (default: diagnosis).")
    parser.add_argument("--backbone", default="efficientnet_b3", choices=["efficientnet_b3", "efficientnet_b0"], help="CNN backbone (ignored when --retfound-weights or --hf-retfound-repo is provided).")
    parser.add_argument("--retfound-weights", default=None, help="Local path to RETFound-DINOv2 or RETFound-MAE checkpoint (.pth).")
    parser.add_argument("--hf-retfound-repo", default=None, help="HuggingFace repo ID (e.g., YukunZhou/RETFound_dinov2_meh or YukunZhou/RETFound_dinov2_shanghai).")
    parser.add_argument("--hf-retfound-filename", default=None, help="Optional checkpoint filename inside HuggingFace repo.")
    parser.add_argument("--img-size", type=int, default=None, help="Input resolution (default: 224 for RETFound, 300 for EfficientNet-B3, 160 for EfficientNet-B0).")
    parser.add_argument("--epochs", type=int, default=15, help="Number of fine-tuning epochs (default: 15).")
    parser.add_argument("--batch-size", type=int, default=32, help="Batch size (default: 32; recommend 16 for RETFound ViT-Large on T4).")
    parser.add_argument("--lr", type=float, default=None, help="Uniform CNN learning rate (default: 3e-4).")
    parser.add_argument("--backbone-lr", type=float, default=None, help="Encoder LR for differential fine-tuning (default: 1e-5 for RETFound).")
    parser.add_argument("--head-lr", type=float, default=None, help="Classification head LR for differential fine-tuning (default: 3e-4 for RETFound).")
    parser.add_argument("--warmup-epochs", type=int, default=None, help="Linear warmup epochs before cosine decay (default: 2 for RETFound, 0 for CNN).")
    parser.add_argument("--weight-decay", type=float, default=1e-2, help="AdamW weight decay (default: 1e-2).")
    parser.add_argument("--dropout", type=float, default=0.3, help="Classifier head MC-Dropout rate (default: 0.3).")
    parser.add_argument("--label-smoothing", type=float, default=0.05, help="CrossEntropy label smoothing (default: 0.05).")
    parser.add_argument("--alpha", type=float, default=0.10, help="Split conformal miscoverage level (default: 0.10 -> 90% coverage).")
    parser.add_argument("--mc-samples", type=int, default=1, help="MC Dropout passes on calibration split (default: 1).")
    parser.add_argument("--output-dir", default="./outputs", help="Directory to save best_dr_model.pth and conformal_config.json.")
    parser.add_argument("--seed", type=int, default=42, help="Random seed (default: 42).")
    parser.add_argument("--num-workers", type=int, default=-1, help="DataLoader workers (-1 = auto).")
    parser.add_argument("--no-pretrained", action="store_true", help="Disable ImageNet pretrained initialization.")
    parser.add_argument("--no-amp", action="store_true", help="Disable CUDA mixed precision (AMP).")
    parser.add_argument("--synthetic-demo", action="store_true", help="Generate synthetic dataset and verify pipeline offline.")
    parser.add_argument("--synthetic-count", type=int, default=120, help="Sample count when --synthetic-demo is set.")
    return parser.parse_args(argv)


if __name__ == "__main__":
    cli_args = parse_args()
    run_training_and_calibration(cli_args)
