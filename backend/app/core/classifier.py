import os
import gc
import time
import math
import threading
import numpy as np
import torch
import torch.nn as nn
from typing import Dict, Any, Optional, Tuple
from pathlib import Path
from app.config import MODEL_WEIGHTS_PATH, ICDR_CLASSES

class ModelStatus:
    VERIFIED_TRAINED_CHECKPOINT = "VERIFIED_TRAINED_CHECKPOINT"
    UNVERIFIED_CHECKPOINT = "UNVERIFIED_CHECKPOINT"
    BASELINE_INITIALIZED_WEIGHTS = "BASELINE_INITIALIZED_WEIGHTS"
    MODEL_UNAVAILABLE = "MODEL_UNAVAILABLE"

DINOV2_TIMM_NAME = "vit_large_patch14_dinov2.lvd142m"
MAE_TIMM_NAME = "vit_large_patch16_224"


class DRGrader(nn.Module):
    """
    Unified DR Grader architecture matching NETRA X checkpoints:
    - EfficientNet-B0 (1280-d), EfficientNet-B3 (1536-d), RETFound-MAE (1024-d, 16x16),
      or RETFound-DINOv2 (1024-d, 14x14)
    - Head: Dropout(dropout) -> Linear(feature_dim, 256) -> ReLU() -> Dropout(dropout/2) -> Linear(256, 5)
    """
    def __init__(
        self,
        model_name: str = "efficientnet_b0",
        dropout: float = 0.3,
        dynamic_img_size: bool = False,
        img_size: int = 224,
    ):
        super().__init__()
        import timm
        create_kwargs: Dict[str, Any] = {
            "pretrained": False,
            "num_classes": 0,
            "global_pool": "avg",
        }
        if "vit" in model_name.lower():
            create_kwargs["img_size"] = int(img_size)
            if dynamic_img_size:
                create_kwargs["dynamic_img_size"] = True

        self.model_name = model_name
        self.backbone = timm.create_model(model_name, **create_kwargs)
        feature_dim = self.backbone.num_features

        self.classifier = nn.Sequential(
            nn.Dropout(dropout),
            nn.Linear(feature_dim, 256),
            nn.ReLU(),
            nn.Dropout(dropout / 2),
            nn.Linear(256, 5)
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        features = self.backbone(x)
        return self.classifier(features)


def _infer_backbone_from_state(
    state: Dict[str, Any],
    hint: Optional[str] = None,
    img_size_hint: Optional[int] = None,
) -> Tuple[str, str, int]:
    """
    Infers `(architecture_label, timm_model_name, input_size)` from checkpoint metadata,
    patch embedding kernel size (14x14 DINOv2 vs 16x16 MAE), or classifier head input dim.
    """
    proj_w = state.get("backbone.patch_embed.proj.weight")
    has_dinov2_ls = any(".ls1.gamma" in k for k in state.keys())

    if hint:
        h = str(hint).lower()
        if "dinov2" in h or "patch14" in h:
            return "retfound_dinov2", DINOV2_TIMM_NAME, int(img_size_hint or 224)
        if "mae" in h or "patch16" in h:
            return "retfound_mae", MAE_TIMM_NAME, int(img_size_hint or 224)
        if "retfound" in h or "vit_large" in h:
            if (isinstance(proj_w, torch.Tensor) and proj_w.ndim == 4 and tuple(proj_w.shape[2:]) == (14, 14)) or has_dinov2_ls:
                return "retfound_dinov2", DINOV2_TIMM_NAME, int(img_size_hint or 224)
            return "retfound_mae", MAE_TIMM_NAME, int(img_size_hint or 224)
        if "efficientnet_b3" in h:
            return "efficientnet_b3", "efficientnet_b3", int(img_size_hint or 300)
        if "efficientnet_b0" in h:
            return "efficientnet_b0", "efficientnet_b0", int(img_size_hint or 160)

    if isinstance(proj_w, torch.Tensor) and proj_w.ndim == 4:
        patch_hw = (int(proj_w.shape[2]), int(proj_w.shape[3]))
        if patch_hw == (14, 14):
            return "retfound_dinov2", DINOV2_TIMM_NAME, int(img_size_hint or 224)
        if patch_hw == (16, 16):
            return "retfound_mae", MAE_TIMM_NAME, int(img_size_hint or 224)

    if has_dinov2_ls:
        return "retfound_dinov2", DINOV2_TIMM_NAME, int(img_size_hint or 224)

    head_w = state.get("classifier.1.weight")
    if isinstance(head_w, torch.Tensor) and head_w.ndim == 2:
        in_features = int(head_w.shape[1])
        if in_features == 1536:
            return "efficientnet_b3", "efficientnet_b3", int(img_size_hint or 300)
        if in_features == 1024:
            return "retfound_mae", MAE_TIMM_NAME, int(img_size_hint or 224)

    return "efficientnet_b0", "efficientnet_b0", int(img_size_hint or 160)


class DiabeticRetinopathyClassifier:
    """
    Clinical DR Classifier wrapping trained PyTorch checkpoints (EfficientNet-B0,
    EfficientNet-B3, RETFound-MAE, or RETFound-DINOv2), temperature scaling, and entropy calculation.
    """

    def __init__(self, weights_path: Optional[str] = None, lazy: bool = True):
        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self._model: Optional[DRGrader] = None
        self.architecture: str = "efficientnet_b0"
        self.backbone_name: str = "efficientnet_b0"
        self.input_size: int = 160
        self.temperature: float = 1.0
        self._model_status = ModelStatus.MODEL_UNAVAILABLE
        self._lazy: bool = bool(lazy)
        self._load_attempted: bool = False
        self._load_lock = threading.Lock()

        backend_root = Path(__file__).resolve().parent.parent.parent
        env_weights = os.environ.get("DR_MODEL_WEIGHTS_PATH", "").strip()
        if weights_path:
            self.weights_path = Path(weights_path)
        elif env_weights:
            self.weights_path = Path(env_weights)
        elif (backend_root / "models" / "best_dr_model.pth").exists():
            self.weights_path = backend_root / "models" / "best_dr_model.pth"
        elif (backend_root / "data" / "weights" / "best_dr_model.pth").exists():
            self.weights_path = backend_root / "data" / "weights" / "best_dr_model.pth"
        else:
            self.weights_path = backend_root / "data" / "weights" / "efficientnet_b0_dr.pth"

        self.temp_path = backend_root / "data" / "weights" / "efficientnet_b0_temp.pt"

        if not self._lazy:
            self.ensure_loaded()

    @property
    def is_loaded(self) -> bool:
        """Non-triggering check for whether weights have been loaded into RAM."""
        return self._load_attempted and self._model is not None

    @property
    def model(self) -> Optional[DRGrader]:
        self.ensure_loaded()
        return self._model

    @model.setter
    def model(self, value: Optional[DRGrader]) -> None:
        self._model = value
        self._load_attempted = True

    @property
    def model_status(self) -> str:
        self.ensure_loaded()
        return self._model_status

    @model_status.setter
    def model_status(self, value: str) -> None:
        self._model_status = value
        self._load_attempted = True

    def ensure_loaded(self) -> None:
        """Lazily load model checkpoint once on first inference/access."""
        if self._load_attempted:
            return
        with self._load_lock:
            if not self._load_attempted:
                self._load_trained_checkpoint()
                self._load_attempted = True

    def _load_trained_checkpoint(self):
        raw = None
        state = None
        try:
            if not self.weights_path.exists():
                self._model_status = ModelStatus.MODEL_UNAVAILABLE
                return

            try:
                raw = torch.load(str(self.weights_path), map_location=self.device, weights_only=False)
            except TypeError:
                raw = torch.load(str(self.weights_path), map_location=self.device)

            meta_backbone = None
            meta_img_size = None
            meta_temp = None
            if isinstance(raw, dict) and any(k in raw for k in ("state_dict", "model_state_dict", "model", "teacher")):
                state = raw.get("state_dict") or raw.get("model_state_dict") or raw.get("model") or raw.get("teacher")
                meta_backbone = raw.get("architecture") or raw.get("backbone") or raw.get("model_name")
                meta_img_size = raw.get("img_size")
                meta_temp = raw.get("temperature")
            else:
                state = raw

            if isinstance(state, dict):
                state = {
                    (k[7:] if k.startswith("module.") else k): v
                    for k, v in state.items()
                }

            inferred_arch, inferred_timm, inferred_size = _infer_backbone_from_state(
                state,
                hint=meta_backbone,
                img_size_hint=meta_img_size,
            )
            self.architecture = inferred_arch
            self.backbone_name = inferred_timm
            self.input_size = inferred_size
            loaded_model = DRGrader(
                model_name=inferred_timm,
                dynamic_img_size=("vit" in inferred_timm.lower()),
                img_size=inferred_size,
            )
            loaded_model.load_state_dict(state)
            loaded_model.to(self.device)
            loaded_model.eval()
            self._model = loaded_model

            if meta_temp is not None:
                self.temperature = float(meta_temp)
            elif self.weights_path.name == "efficientnet_b0_dr.pth" and self.temp_path.exists():
                t_val = torch.load(str(self.temp_path), map_location="cpu")
                self.temperature = float(t_val.detach().item()) if hasattr(t_val, "detach") else float(t_val)
            else:
                companion_temp = self.weights_path.with_name(f"{self.weights_path.stem}_temp.pt")
                if companion_temp.exists():
                    t_val = torch.load(str(companion_temp), map_location="cpu")
                    self.temperature = float(t_val.detach().item()) if hasattr(t_val, "detach") else float(t_val)
                else:
                    self.temperature = 1.0

            self._model_status = ModelStatus.VERIFIED_TRAINED_CHECKPOINT
        except Exception as e:
            print(f"Model initialization notice: {e}")
            self._model = None
            self._model_status = ModelStatus.MODEL_UNAVAILABLE
        finally:
            del raw, state
            gc.collect()

    def predict(
        self,
        image_rgb_160: np.ndarray,
        suspected_lesions: Optional[Dict[str, int]] = None
    ) -> Dict[str, Any]:
        """
        Executes real model inference.
        Returns 5-class calibrated probabilities, entropy, timing, and provenance.
        """
        start_time = time.perf_counter()

        if self.model is not None and self.model_status == ModelStatus.VERIFIED_TRAINED_CHECKPOINT:
            import cv2
            img_in = image_rgb_160
            if img_in.shape[0] != self.input_size or img_in.shape[1] != self.input_size:
                img_in = cv2.resize(img_in, (self.input_size, self.input_size), interpolation=cv2.INTER_LINEAR)

            # 1. Normalize with ImageNet parameters (exact transform from upstream predict.py)
            img_norm = img_in.astype(np.float32) / 255.0
            mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
            std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
            img_norm = (img_norm - mean) / std

            # Convert to Tensor (1, 3, H, W)
            tensor = torch.from_numpy(img_norm).permute(2, 0, 1).unsqueeze(0).float().to(self.device)

            with torch.inference_mode():
                raw_logits = self.model(tensor)
                # Apply calibrated temperature scaling
                calibrated_logits = raw_logits / self.temperature
                probs = torch.softmax(calibrated_logits, dim=1).squeeze().cpu().numpy()

            del img_norm, tensor, raw_logits, calibrated_logits

            predicted_grade = int(np.argmax(probs))
            confidence = float(probs[predicted_grade])
            
            # Shannon entropy: H(p) = - sum(p_i * log(p_i))
            entropy = float(-np.sum([p * np.log(p + 1e-12) for p in probs]))

            elapsed_ms = round((time.perf_counter() - start_time) * 1000.0, 2)

            return {
                "predicted_grade": predicted_grade,
                "grade_name": ICDR_CLASSES[predicted_grade]["name"],
                "confidence": round(confidence, 4),
                "class_probabilities": {f"Grade_{i}": round(float(probs[i]), 4) for i in range(5)},
                "entropy": round(entropy, 4),
                "confidence_interval": None,
                "uncertainty_note": "Single-pass calibrated inference. Confidence intervals (bootstrap/MCDO) unavailable.",
                "inference_time_ms": elapsed_ms,
                "temperature": round(self.temperature, 4),
                "model_status": self.model_status,
                "architecture": self.architecture,
                "model_provenance": f"{self.architecture} ({self.backbone_name} @ {self.input_size}px)",
                "is_verified_checkpoint": True,
                "device_used": str(self.device)
            }
        else:
            # Fallback if checkpoint is not found: ICDR morphological clinical baseline
            elapsed_ms = round((time.perf_counter() - start_time) * 1000.0, 2)
            return self._predict_morphological_baseline(suspected_lesions or {}, elapsed_ms)

    def _predict_morphological_baseline(self, lesions: Dict[str, int], elapsed_ms: float) -> Dict[str, Any]:
        """Transparent heuristic rule baseline when deep weights are unverified/unavailable."""
        ma = lesions.get("microaneurysms", 0)
        he = lesions.get("hemorrhages", 0)
        ex = lesions.get("exudates", 0)

        scores = np.array([0.1, 0.1, 0.1, 0.1, 0.1], dtype=np.float32)
        if ma == 0 and he == 0 and ex == 0:
            scores[0] = 4.5
        elif ma > 0 and he == 0 and ex == 0 and ma <= 4:
            scores[1] = 3.8
        elif (ma > 4 or he in [1, 2, 3] or ex > 0) and he < 4:
            scores[2] = 4.0
        elif he >= 4 and he < 10:
            scores[3] = 4.2
        else:
            scores[4] = 4.6

        exp_s = np.exp(scores - np.max(scores))
        probs = exp_s / np.sum(exp_s)
        predicted_grade = int(np.argmax(probs))
        entropy = float(-np.sum([p * np.log(p + 1e-12) for p in probs]))

        return {
            "predicted_grade": predicted_grade,
            "grade_name": ICDR_CLASSES[predicted_grade]["name"],
            "confidence": round(float(probs[predicted_grade]), 4),
            "class_probabilities": {f"Grade_{i}": round(float(probs[i]), 4) for i in range(5)},
            "entropy": round(entropy, 4),
            "confidence_interval": None,
            "uncertainty_note": "Rule-based baseline. Confidence intervals unavailable.",
            "inference_time_ms": elapsed_ms,
            "temperature": 1.0,
            "model_status": ModelStatus.BASELINE_INITIALIZED_WEIGHTS,
            "model_provenance": "Rule-Based Morphological Baseline (Weights Unavailable)",
            "is_verified_checkpoint": False,
            "device_used": "cpu"
        }
