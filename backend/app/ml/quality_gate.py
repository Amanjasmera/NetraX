import os
from dataclasses import dataclass
from typing import Any, Dict, List, Literal, Tuple

import cv2
import numpy as np

QualityStatus = Literal["PASS", "RETAKE_BLUR", "RETAKE_DARK", "RETAKE_GLARE"]


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        return float(raw.strip())
    except ValueError:
        return default


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        return int(float(raw.strip()))
    except ValueError:
        return default


def get_quality_gate_config() -> Dict[str, float]:
    """
    Loads configurable thresholds from environment variables with sensible
    clinical defaults calibrated for circular retinal fundus photography.
    """
    return {
        "blur_threshold": _env_float("IQA_BLUR_THRESHOLD", 80.0),
        "dark_threshold": _env_float("IQA_DARK_THRESHOLD", 60.0),
        "glare_pixel_threshold": _env_int("IQA_GLARE_PIXEL_THRESHOLD", 252),
        "glare_percent_threshold": _env_float("IQA_GLARE_PERCENT_THRESHOLD", 8.0),
        "max_brightness": _env_float("IQA_MAX_BRIGHTNESS", 235.0),
        "min_contrast": _env_float("IQA_MIN_CONTRAST", 8.0),
        "mask_threshold": _env_int("IQA_MASK_THRESHOLD", 15),
        "mask_erosion_ratio": _env_float("IQA_MASK_EROSION_RATIO", 0.03),
        "min_fov_pct": _env_float("IQA_MIN_FOV_PCT", 5.0),
    }


@dataclass
class QualityGateResult:
    status: QualityStatus
    score: float
    reason: str

    def to_dict(self) -> Dict[str, Any]:
        return {
            "status": self.status,
            "score": self.score,
            "reason": self.reason,
        }


def extract_fundus_mask(
    image_bgr: np.ndarray,
    mask_threshold: int = 15,
    erosion_ratio: float = 0.03,
) -> Tuple[np.ndarray, np.ndarray, float]:
    """
    Detects and isolates the circular retinal fundus aperture, masking out
    black borders/vignette corners. Returns:
      - full_mask (uint8 0/255): active circular retinal region
      - inner_mask (uint8 0/255): eroded interior mask (excludes vignette rim artifacts)
      - fov_pct (float): percentage of image occupied by the retinal circle
    """
    h, w = image_bgr.shape[:2]
    hsv = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2HSV)
    v_channel = hsv[:, :, 2]

    _, thresh = cv2.threshold(v_channel, int(mask_threshold), 255, cv2.THRESH_BINARY)
    close_kernel = np.ones((5, 5), np.uint8)
    cleaned = cv2.morphologyEx(thresh, cv2.MORPH_CLOSE, close_kernel)
    contours, _ = cv2.findContours(cleaned, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    full_mask = np.zeros((h, w), dtype=np.uint8)
    fov_pct = 0.0
    if contours:
        largest = max(contours, key=cv2.contourArea)
        area = float(cv2.contourArea(largest))
        fov_pct = (area / float(h * w)) * 100.0
        if fov_pct >= 5.0:
            cv2.drawContours(full_mask, [largest], -1, 255, -1)

    if np.count_nonzero(full_mask) == 0:
        # Image is either un-cropped edge-to-edge or completely dark; mask whole frame
        full_mask[:, :] = 255
        if fov_pct < 5.0:
            fov_pct = float(np.mean(v_channel > mask_threshold) * 100.0)

    erode_px = max(3, int(min(h, w) * max(0.0, erosion_ratio)))
    erode_kernel = np.ones((erode_px, erode_px), np.uint8)
    inner_mask = cv2.erode(full_mask, erode_kernel, iterations=1)
    if np.count_nonzero(inner_mask) < 100:
        inner_mask = full_mask

    return full_mask, inner_mask, float(fov_pct)


def _compute_normalized_quality_score(
    status: QualityStatus,
    blur_var: float,
    v_mean: float,
    glare_pct: float,
    contrast_std: float,
    cfg: Dict[str, float],
) -> float:
    """Computes a smooth [0.0, 1.0] quality score aligned with gate decision."""
    blur_ref = max(cfg["blur_threshold"] * 2.5, 200.0)
    sharpness_norm = min(1.0, max(0.0, blur_var / blur_ref))

    # Optimal HSV V mean sits around 110..210
    if v_mean <= cfg["dark_threshold"] * 0.5:
        brightness_norm = 0.0
    elif v_mean < 110.0:
        brightness_norm = min(1.0, max(0.0, (v_mean - 20.0) / 90.0))
    elif v_mean <= 210.0:
        brightness_norm = 1.0
    else:
        brightness_norm = max(0.0, 1.0 - (v_mean - 210.0) / 45.0)

    glare_ref = max(cfg["glare_percent_threshold"] * 2.0, 16.0)
    glare_norm = max(0.0, min(1.0, 1.0 - (glare_pct / glare_ref)))
    contrast_norm = min(1.0, max(0.0, contrast_std / 36.0))

    raw = (
        0.40 * sharpness_norm
        + 0.25 * brightness_norm
        + 0.20 * glare_norm
        + 0.15 * contrast_norm
    )
    if status == "PASS":
        return round(max(0.55, min(1.0, raw)), 4)
    return round(max(0.0, min(0.49, raw)), 4)


def evaluate_quality_gate_detailed(image_bgr: np.ndarray) -> Dict[str, Any]:
    """
    Runs strict circular-masked retinal Image Quality Gate checks BEFORE AI grading:
      1. Circular fundus aperture masking (black corners excluded).
      2. Underexposure check (`RETAKE_DARK`) via masked HSV Value mean.
      3. Glare/overexposure check (`RETAKE_GLARE`) via % high-V saturated pixels & mean ceiling.
      4. Blur check (`RETAKE_BLUR`) via Variance of Laplacian inside eroded fundus mask.

    Returns both schema dict (`status`, `score`, `reason`) and IQA telemetry for API compatibility.
    """
    cfg = get_quality_gate_config()

    if image_bgr is None or image_bgr.size == 0:
        return {
            "status": "RETAKE_BLUR",
            "score": 0.0,
            "reason": "Unable to decode retinal image. File appears empty or corrupted.",
            "passed": False,
            "error_codes": ["INVALID_IMAGE"],
            "blur_score": 0.0,
            "illumination_score": 0.0,
            "contrast_score": 0.0,
            "fov_score": 0.0,
            "glare_pct": 0.0,
            "feedback": "Unable to decode image. Ensure the file is a valid JPG, PNG, or TIFF fundus photo.",
            "recapture_instructions": "Check file integrity and re-upload an uncorrupted image.",
        }

    h, w = image_bgr.shape[:2]
    if h < 120 or w < 120:
        return {
            "status": "RETAKE_BLUR",
            "score": 0.0,
            "reason": f"Image resolution ({w}x{h}) is below minimum 120x120 required for clinical evaluation.",
            "passed": False,
            "error_codes": ["INVALID_IMAGE"],
            "blur_score": 0.0,
            "illumination_score": 0.0,
            "contrast_score": 0.0,
            "fov_score": 0.0,
            "glare_pct": 0.0,
            "feedback": f"Image resolution ({w}x{h}) is too low for clinical evaluation. Minimum recommended is 512x512.",
            "recapture_instructions": "Capture photograph at higher camera resolution.",
        }

    # Chromatic non-retinal domain guard (e.g., blue sky / skin / solid non-fundus capture)
    mean_b = float(np.mean(image_bgr[:, :, 0]))
    mean_r = float(np.mean(image_bgr[:, :, 2]))

    full_mask, inner_mask, fov_pct = extract_fundus_mask(
        image_bgr,
        mask_threshold=int(cfg["mask_threshold"]),
        erosion_ratio=float(cfg["mask_erosion_ratio"]),
    )

    hsv = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2HSV)
    v_channel = hsv[:, :, 2]
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)

    active_v = v_channel[full_mask == 255]
    active_gray = gray[full_mask == 255]

    hsv_v_mean = float(np.mean(active_v)) if active_v.size > 0 else 0.0
    gray_mean = float(np.mean(active_gray)) if active_gray.size > 0 else 0.0
    contrast_std = float(np.std(active_gray)) if active_gray.size > 0 else 0.0
    glare_pct = (
        float(np.mean(active_v >= int(cfg["glare_pixel_threshold"])) * 100.0)
        if active_v.size > 0
        else 0.0
    )

    laplacian = cv2.Laplacian(gray, cv2.CV_64F)
    inner_lap = laplacian[inner_mask == 255]
    blur_var = float(inner_lap.var()) if inner_lap.size > 0 else 0.0

    is_blue_dominated = mean_b > (mean_r * 1.15) and mean_b > 40.0
    if is_blue_dominated:
        return {
            "status": "RETAKE_BLUR",
            "score": 0.05,
            "reason": "Captured photo failed retinal colorimetry check (non-retinal image). Please capture a valid fundus photograph.",
            "passed": False,
            "error_codes": ["NON_RETINAL_IMAGE"],
            "blur_score": round(blur_var, 2),
            "illumination_score": round(hsv_v_mean, 2),
            "contrast_score": round(contrast_std, 2),
            "fov_score": round(fov_pct, 2),
            "glare_pct": round(glare_pct, 2),
            "feedback": "Image does not appear to be a retinal fundus photograph. Optical spectrum and colorimetry mismatch.",
            "recapture_instructions": "Please provide an authentic non-mydriatic or dilated retinal fundus photograph.",
        }

    # Evaluate the 3 quality failure modes strictly inside the circular fundus mask
    error_codes: List[str] = []
    instructions: List[str] = []
    reasons: List[str] = []
    primary_status: QualityStatus = "PASS"

    is_dark = hsv_v_mean < cfg["dark_threshold"]
    is_glare = glare_pct > cfg["glare_percent_threshold"] or hsv_v_mean > cfg["max_brightness"]
    is_blur = blur_var < cfg["blur_threshold"]

    if is_dark:
        error_codes.append("IMAGE_UNDEREXPOSED")
        msg = (
            f"Retinal region too dark / underexposed (masked HSV Value mean {hsv_v_mean:.1f} "
            f"< {cfg['dark_threshold']:.1f})."
        )
        reasons.append(msg)
        instructions.append("Increase illumination light source or camera flash intensity before retaking.")

    if is_glare:
        error_codes.append("IMAGE_OVEREXPOSED")
        msg = (
            f"Excessive flash glare / saturation detected inside retina "
            f"({glare_pct:.1f}% pixels >= {int(cfg['glare_pixel_threshold'])}, "
            f"threshold {cfg['glare_percent_threshold']:.1f}%)."
        )
        reasons.append(msg)
        instructions.append("Reduce camera flash intensity, dim ambient reflection, or re-center pupil alignment.")

    if is_blur:
        error_codes.append("IMAGE_TOO_BLURRY")
        # Report blur reason even if combined, though exposure errors take primary priority
        msg = (
            f"Motion or optical blur detected inside retinal field "
            f"(Laplacian variance {blur_var:.1f} < {cfg['blur_threshold']:.1f})."
        )
        reasons.append(msg)
        instructions.append("Ensure steady eye fixation and lock focus on the optic disc / retinal vessels before capture.")

    # Priority order: Exposure defects (DARK / GLARE) invalidate Laplacian contrast, so check them first
    if is_dark:
        primary_status = "RETAKE_DARK"
    elif is_glare:
        primary_status = "RETAKE_GLARE"
    elif is_blur:
        primary_status = "RETAKE_BLUR"

    passed = primary_status == "PASS"
    score = _compute_normalized_quality_score(
        status=primary_status,
        blur_var=blur_var,
        v_mean=hsv_v_mean,
        glare_pct=glare_pct,
        contrast_std=contrast_std,
        cfg=cfg,
    )

    if passed:
        reason = (
            f"Image quality passed (masked HSV V={hsv_v_mean:.1f}, glare={glare_pct:.2f}%, "
            f"Laplacian variance={blur_var:.1f})."
        )
        feedback = "Image quality meets clinical standards for automated AI screening."
        recapture = "None required."
    else:
        reason = " ".join(reasons)
        feedback = f"Quality gate failed ({primary_status}): {', '.join(error_codes)}."
        recapture = " ".join(instructions)

    return {
        "status": primary_status,
        "score": score,
        "reason": reason,
        "passed": passed,
        "error_codes": error_codes,
        "blur_score": round(blur_var, 2),
        "illumination_score": round(hsv_v_mean, 2),
        "gray_luminance": round(gray_mean, 2),
        "contrast_score": round(contrast_std, 2),
        "fov_score": round(fov_pct, 2),
        "glare_pct": round(glare_pct, 2),
        "feedback": feedback,
        "recapture_instructions": recapture,
    }


def evaluate_quality_gate(image_bgr: np.ndarray) -> Dict[str, Any]:
    """
    Strict Image Quality Gate entry point returning exact retinal_scans dict:
      {"status": "PASS" | "RETAKE_BLUR" | "RETAKE_DARK" | "RETAKE_GLARE",
       "score": float (0.0 to 1.0),
       "reason": str}
    """
    detailed = evaluate_quality_gate_detailed(image_bgr)
    return {
        "status": detailed["status"],
        "score": detailed["score"],
        "reason": detailed["reason"],
    }


def assess_retinal_quality(image_bgr: np.ndarray) -> Dict[str, Any]:
    """Alias for `evaluate_quality_gate`."""
    return evaluate_quality_gate(image_bgr)

