#!/usr/bin/env python3
"""
Split Conformal Calibration Script for NETRA X (ICDR Grades 0-4).

Computes finite-sample quantile `q_hat` at level ceil((n + 1) * (1 - alpha)) / n
using non-conformity score (1 - P(y_true | x)) over either:
  1. A held-out clinical CSV + image directory (--csv & --images-dir, APTOS/IDRiD/DDR format: id_code,diagnosis)
  2. A reproducible synthetic calibration cohort (--synthetic-demo) for local verification.

Saves calibration metadata to `backend/models/conformal_config.json` (or `--output`).
"""

import argparse
import csv
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional, Tuple

import cv2
import numpy as np

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.ml.conformal import (  # noqa: E402
    DEFAULT_CONFORMAL_CONFIG_PATH,
    NUM_ICDR_CLASSES,
    compute_split_conformal_quantile,
)


def _resolve_image_file(images_dir: Path, id_code: str) -> Optional[Path]:
    direct = images_dir / id_code
    if direct.is_file():
        return direct
    for ext in (".png", ".jpg", ".jpeg", ".tif", ".tiff"):
        candidate = images_dir / f"{id_code}{ext}"
        if candidate.is_file():
            return candidate
    return None


def _calibrate_from_dataset(
    csv_path: Path,
    images_dir: Path,
    num_mc_samples: int = 10,
) -> Tuple[np.ndarray, List[int], str]:
    from app.core.preprocessor import RetinalPreprocessor
    from app.services.inference import RetinalInferencePipeline

    pipeline = RetinalInferencePipeline()
    probs_rows: List[List[float]] = []
    labels: List[int] = []

    with csv_path.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            id_code = (row.get("id_code") or "").strip()
            diag_raw = row.get("diagnosis")
            if not id_code or diag_raw is None or str(diag_raw).strip() == "":
                continue
            y_true = int(float(str(diag_raw).strip()))
            if y_true < 0 or y_true >= NUM_ICDR_CLASSES:
                continue

            img_path = _resolve_image_file(images_dir, id_code)
            if img_path is None:
                continue

            img_bgr = cv2.imread(str(img_path))
            if img_bgr is None:
                continue

            rgb_160 = RetinalPreprocessor.process_for_model(img_bgr, target_size=(160, 160))
            res = pipeline.run_inference(rgb_160, num_mc_samples=num_mc_samples)
            class_probs = res["class_probabilities"]
            probs_rows.append([float(class_probs[f"Grade_{k}"]) for k in range(NUM_ICDR_CLASSES)])
            labels.append(y_true)

    if not probs_rows:
        raise RuntimeError(f"No valid image rows matched between {csv_path} and {images_dir}.")

    return np.asarray(probs_rows, dtype=np.float64), labels, "EfficientNet-B0 (APTOS 2019 + MC Dropout)"


def _generate_synthetic_calibration_cohort(
    n_samples: int = 300,
    seed: int = 42,
) -> Tuple[np.ndarray, List[int], str]:
    """
    Generates a stratified realistic Dirichlet calibration cohort across ICDR grades 0..4
    mimicking calibrated EfficientNet-B0 confidence & clinical boundary ambiguity (e.g. Grade 2 vs 3).
    """
    rng = np.random.default_rng(seed)
    probs_rows: List[List[float]] = []
    labels: List[int] = []

    for i in range(n_samples):
        y_true = i % NUM_ICDR_CLASSES
        # Mix confident retinal findings (~70%) and ambiguous adjacent-stage scans (~30%)
        alpha_vec = np.full(NUM_ICDR_CLASSES, 0.20, dtype=np.float64)
        if i % 10 < 3:
            alpha_vec[y_true] = 2.6
            if y_true > 0:
                alpha_vec[y_true - 1] = 1.1
            if y_true < NUM_ICDR_CLASSES - 1:
                alpha_vec[y_true + 1] = 1.4
        else:
            alpha_vec[y_true] = 8.0 if y_true in (0, 4) else 5.5
            if y_true > 0:
                alpha_vec[y_true - 1] = 0.55
            if y_true < NUM_ICDR_CLASSES - 1:
                alpha_vec[y_true + 1] = 0.65
        sample_p = rng.dirichlet(alpha_vec)
        probs_rows.append(sample_p.tolist())
        labels.append(y_true)

    return np.asarray(probs_rows, dtype=np.float64), labels, "EfficientNet-B0 (Synthetic Calibration Cohort)"


def run_calibration(
    output_path: Path = DEFAULT_CONFORMAL_CONFIG_PATH,
    alpha: float = 0.10,
    csv_path: Optional[Path] = None,
    images_dir: Optional[Path] = None,
    synthetic_demo: bool = False,
    synthetic_count: int = 300,
    num_mc_samples: int = 10,
) -> dict:
    if synthetic_demo:
        probs_matrix, labels, model_name = _generate_synthetic_calibration_cohort(n_samples=synthetic_count)
    else:
        if csv_path is None or images_dir is None:
            raise ValueError("Provide both --csv and --images-dir, or pass --synthetic-demo.")
        probs_matrix, labels, model_name = _calibrate_from_dataset(
            csv_path=csv_path,
            images_dir=images_dir,
            num_mc_samples=num_mc_samples,
        )

    metrics = compute_split_conformal_quantile(probs_matrix=probs_matrix, labels=labels, alpha=alpha)
    payload = {
        "q_hat": metrics["q_hat"],
        "alpha": metrics["alpha"],
        "calibration_size": metrics["calibration_size"],
        "empirical_coverage": metrics["empirical_coverage"],
        "avg_set_size": metrics["avg_set_size"],
        "model_name": model_name,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def main():
    parser = argparse.ArgumentParser(description="Calibrate Split Conformal q_hat for NETRA X (ICDR 0-4).")
    parser.add_argument("--csv", type=Path, default=None, help="Calibration labels CSV (columns: id_code,diagnosis)")
    parser.add_argument("--images-dir", type=Path, default=None, help="Directory with calibration fundus images")
    parser.add_argument("--alpha", type=float, default=0.10, help="Miscoverage rate alpha (default: 0.10 -> 90%% coverage)")
    parser.add_argument("--synthetic-demo", action="store_true", help="Run synthetic 5-class calibration demo")
    parser.add_argument("--synthetic-count", type=int, default=300, help="Number of synthetic samples when using --synthetic-demo")
    parser.add_argument("--num-mc-samples", type=int, default=10, help="MC Dropout passes for image dataset calibration")
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_CONFORMAL_CONFIG_PATH,
        help="Output JSON config path (default: backend/models/conformal_config.json)",
    )

    args = parser.parse_args()
    result = run_calibration(
        output_path=args.output,
        alpha=args.alpha,
        csv_path=args.csv,
        images_dir=args.images_dir,
        synthetic_demo=args.synthetic_demo,
        synthetic_count=args.synthetic_count,
        num_mc_samples=args.num_mc_samples,
    )
    print(f"Saved conformal calibration config to {args.output}")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
