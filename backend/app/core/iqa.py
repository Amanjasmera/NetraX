from enum import Enum
from typing import Any, Dict

import numpy as np

from app.ml.quality_gate import (
    evaluate_quality_gate,
    evaluate_quality_gate_detailed,
    get_quality_gate_config,
)


class IqaErrorCode(str, Enum):
    IMAGE_TOO_BLURRY = "IMAGE_TOO_BLURRY"
    IMAGE_UNDEREXPOSED = "IMAGE_UNDEREXPOSED"
    IMAGE_OVEREXPOSED = "IMAGE_OVEREXPOSED"
    LOW_CONTRAST = "LOW_CONTRAST"
    INVALID_IMAGE = "INVALID_IMAGE"
    NON_RETINAL_IMAGE = "NON_RETINAL_IMAGE"


class ImageQualityAssessor:
    """
    OpenCV/NumPy Image Quality Assessment (IQA) wrapper backed by `app.ml.quality_gate`.
    Performs circular fundus aperture masking, HSV dark/glare detection, and
    interior Variance-of-Laplacian blur checks before DL inference.
    """

    BLUR_THRESHOLD = 80.0
    MIN_LUMINANCE = 60.0
    MAX_LUMINANCE = 235.0
    MIN_CONTRAST = 8.0

    @classmethod
    def check_quality_gate(cls, image_bgr: np.ndarray) -> Dict[str, Any]:
        """Returns strict schema gate dict: {'status', 'score', 'reason'}."""
        return evaluate_quality_gate(image_bgr)

    @classmethod
    def assess_image(cls, image_bgr: np.ndarray) -> Dict[str, Any]:
        """Returns full IQA response including legacy keys plus {'status', 'score', 'reason'}."""
        _ = get_quality_gate_config()
        return evaluate_quality_gate_detailed(image_bgr)
