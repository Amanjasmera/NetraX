import json
import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Union

import numpy as np

# Default location: <backend_dir>/models/conformal_config.json
_BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
DEFAULT_CONFORMAL_CONFIG_PATH = _BACKEND_DIR / "models" / "conformal_config.json"

# Safe fallback defaults so local dev / Docker never crash if calibration file is missing
DEFAULT_Q_HAT = 0.85
DEFAULT_ALPHA = 0.10
DEFAULT_UNCERTAINTY_THRESHOLD = 0.45
NUM_ICDR_CLASSES = 5
_EPS = 1e-12


def get_conformal_config_path(explicit_path: Optional[Union[str, Path]] = None) -> Path:
    """Resolves conformal config file path from explicit arg, env var, or default."""
    if explicit_path is not None:
        return Path(explicit_path)
    env_path = os.environ.get("CONFORMAL_CONFIG_PATH", "").strip()
    if env_path:
        return Path(env_path)
    if DEFAULT_CONFORMAL_CONFIG_PATH.exists():
        return DEFAULT_CONFORMAL_CONFIG_PATH
    cwd_candidate = Path("models") / "conformal_config.json"
    if cwd_candidate.exists():
        return cwd_candidate
    return DEFAULT_CONFORMAL_CONFIG_PATH


def get_conformal_uncertainty_threshold() -> float:
    raw = os.environ.get("CONFORMAL_UNCERTAINTY_THRESHOLD", "").strip()
    if raw:
        try:
            return max(0.0, min(1.0, float(raw)))
        except ValueError:
            pass
    return DEFAULT_UNCERTAINTY_THRESHOLD


@dataclass
class ConformalPredictionResult:
    predicted_grade: int
    prediction_set: List[int]
    uncertainty_score: float
    needs_doctor_review: bool
    q_hat: float
    alpha: float
    calibration_size: int
    model_name: str
    updated_at: Optional[str]
    config_source: str
    confidence_pct: float = 0.0
    uncertainty_pct: float = 0.0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "predicted_grade": self.predicted_grade,
            "prediction_set": self.prediction_set,
            "uncertainty_score": self.uncertainty_score,
            "confidence_pct": self.confidence_pct,
            "uncertainty_pct": self.uncertainty_pct,
            "needs_doctor_review": self.needs_doctor_review,
            "q_hat": self.q_hat,
            "alpha": self.alpha,
            "calibration_size": self.calibration_size,
            "model_name": self.model_name,
            "updated_at": self.updated_at,
            "config_source": self.config_source,
        }


def _coerce_probs_vector(probs: Union[Sequence[float], np.ndarray, Dict[str, float]]) -> np.ndarray:
    """Normalizes list/ndarray/dict class probabilities into a valid 5-element distribution."""
    if isinstance(probs, dict):
        vec = [float(probs.get(f"Grade_{k}", probs.get(str(k), probs.get(k, 0.0)))) for k in range(NUM_ICDR_CLASSES)]
    else:
        arr_in = list(probs) if not isinstance(probs, np.ndarray) else probs.reshape(-1).tolist()
        if len(arr_in) != NUM_ICDR_CLASSES:
            raise ValueError(f"Expected {NUM_ICDR_CLASSES} class probabilities for ICDR 0..4, got {len(arr_in)}.")
        vec = [float(x) for x in arr_in]

    arr = np.clip(np.asarray(vec, dtype=np.float64), 0.0, None)
    total = float(arr.sum())
    if total <= 0.0:
        return np.full(NUM_ICDR_CLASSES, 1.0 / NUM_ICDR_CLASSES, dtype=np.float64)
    return arr / total


def compute_normalized_shannon_entropy(probs: np.ndarray) -> float:
    """Computes normalized Shannon entropy H(p) / log(5) bounded strictly in [0.0, 1.0]."""
    safe_p = np.clip(probs, _EPS, 1.0)
    safe_p = safe_p / float(safe_p.sum())
    entropy = float(-np.sum(safe_p * np.log(safe_p)))
    max_entropy = math.log(float(NUM_ICDR_CLASSES))
    normalized = max(0.0, min(1.0, entropy / max_entropy))
    return round(normalized, 4)


class SplitConformalPredictor:
    """
    Split Conformal Predictor for 5-class ICDR Diabetic Retinopathy grading (0-4).
    Includes every grade k whose non-conformity score (1.0 - p_k) <= q_hat.
    """

    def __init__(self, config_path: Optional[Union[str, Path]] = None):
        self.explicit_path = Path(config_path) if config_path is not None else None
        self.q_hat: float = DEFAULT_Q_HAT
        self.alpha: float = DEFAULT_ALPHA
        self.calibration_size: int = 0
        self.model_name: str = "EfficientNet-B0 (APTOS 2019)"
        self.updated_at: Optional[str] = None
        self.config_source: str = "fallback_default"
        self.load_config()

    def load_config(self) -> Dict[str, Any]:
        cfg_path = get_conformal_config_path(self.explicit_path)
        if cfg_path.exists():
            try:
                data = json.loads(cfg_path.read_text(encoding="utf-8"))
                self.q_hat = float(data.get("q_hat", DEFAULT_Q_HAT))
                self.alpha = float(data.get("alpha", DEFAULT_ALPHA))
                self.calibration_size = int(data.get("calibration_size", 0))
                self.model_name = str(data.get("model_name", "EfficientNet-B0 (APTOS 2019)"))
                self.updated_at = data.get("updated_at")
                self.config_source = str(cfg_path)
                return data
            except Exception:
                pass

        self.q_hat = DEFAULT_Q_HAT
        self.alpha = DEFAULT_ALPHA
        self.calibration_size = 0
        self.model_name = "EfficientNet-B0 (APTOS 2019)"
        self.updated_at = None
        self.config_source = "fallback_default"
        return {
            "q_hat": self.q_hat,
            "alpha": self.alpha,
            "calibration_size": self.calibration_size,
            "model_name": self.model_name,
            "updated_at": self.updated_at,
            "config_source": self.config_source,
        }

    def predict(
        self,
        probs: Union[Sequence[float], np.ndarray, Dict[str, float]],
        uncertainty_threshold: Optional[float] = None,
    ) -> ConformalPredictionResult:
        p = _coerce_probs_vector(probs)
        predicted_grade = int(np.argmax(p))

        # Split conformal inclusion rule: (1.0 - p[k]) <= q_hat
        prediction_set = sorted(
            k for k in range(NUM_ICDR_CLASSES) if (1.0 - float(p[k])) <= self.q_hat
        )
        if not prediction_set:
            prediction_set = [predicted_grade]

        uncertainty_score = compute_normalized_shannon_entropy(p)
        threshold = (
            float(uncertainty_threshold)
            if uncertainty_threshold is not None
            else get_conformal_uncertainty_threshold()
        )
        needs_doctor_review = bool(
            len(prediction_set) != 1
            or predicted_grade >= 2
            or uncertainty_score >= threshold
        )

        confidence_pct = round(max(0.0, min(100.0, float(p[predicted_grade]) * 100.0)), 1)
        uncertainty_pct = round(max(0.0, min(100.0, float(uncertainty_score) * 100.0)), 1)

        return ConformalPredictionResult(
            predicted_grade=predicted_grade,
            prediction_set=prediction_set,
            uncertainty_score=uncertainty_score,
            confidence_pct=confidence_pct,
            uncertainty_pct=uncertainty_pct,
            needs_doctor_review=needs_doctor_review,
            q_hat=round(self.q_hat, 6),
            alpha=round(self.alpha, 4),
            calibration_size=self.calibration_size,
            model_name=self.model_name,
            updated_at=self.updated_at,
            config_source=self.config_source,
        )


def predict_conformal(
    probs: Union[Sequence[float], np.ndarray, Dict[str, float]],
    config_path: Optional[Union[str, Path]] = None,
    uncertainty_threshold: Optional[float] = None,
) -> Dict[str, Any]:
    """Convenience function returning a conformal uncertainty dict for 5-class probabilities."""
    predictor = SplitConformalPredictor(config_path=config_path)
    return predictor.predict(probs, uncertainty_threshold=uncertainty_threshold).to_dict()


def compute_split_conformal_quantile(
    probs_matrix: np.ndarray,
    labels: Sequence[int],
    alpha: float = DEFAULT_ALPHA,
) -> Dict[str, Any]:
    """
    Computes finite-sample split conformal quantile q_hat using non-conformity scores
    s_i = 1 - P(y_true | x_i) at level ceil((n + 1) * (1 - alpha)) / n.
    """
    probs_arr = np.asarray(probs_matrix, dtype=np.float64)
    y_arr = np.asarray(labels, dtype=np.int64)
    n = len(y_arr)
    if n == 0 or probs_arr.shape != (n, NUM_ICDR_CLASSES):
        raise ValueError(f"Expected non-empty probs_matrix of shape (n, 5), got {probs_arr.shape} and {n} labels.")
    if not (0.0 < alpha < 1.0):
        raise ValueError(f"alpha must be strictly between 0 and 1, got {alpha}.")

    # Normalize each row defensively
    row_sums = np.clip(probs_arr.sum(axis=1, keepdims=True), _EPS, None)
    probs_arr = np.clip(probs_arr, 0.0, None) / row_sums

    true_probs = probs_arr[np.arange(n), y_arr]
    nonconformity_scores = 1.0 - true_probs

    q_level = min(1.0, math.ceil((n + 1) * (1.0 - alpha)) / float(n))
    try:
        q_hat = float(np.quantile(nonconformity_scores, q_level, method="higher"))
    except TypeError:
        q_hat = float(np.quantile(nonconformity_scores, q_level, interpolation="higher"))

    # Evaluate empirical coverage & average prediction set size on calibration set
    covered = 0
    total_size = 0
    for i in range(n):
        pred_set = [k for k in range(NUM_ICDR_CLASSES) if (1.0 - float(probs_arr[i, k])) <= q_hat]
        if not pred_set:
            pred_set = [int(np.argmax(probs_arr[i]))]
        if int(y_arr[i]) in pred_set:
            covered += 1
        total_size += len(pred_set)

    return {
        "q_hat": round(q_hat, 6),
        "alpha": round(float(alpha), 4),
        "calibration_size": int(n),
        "empirical_coverage": round(covered / float(n), 4),
        "avg_set_size": round(total_size / float(n), 4),
    }

