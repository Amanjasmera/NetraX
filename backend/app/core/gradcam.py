"""
RetinaVision-AI: Grad-CAM Explainability Module
Gradient-weighted Class Activation Mapping for EfficientNet-B0 retinal fundus classification.

Implements:
  1. Standard Grad-CAM (Selvaraju et al. 2017) targeting backbone.blocks[-1]
  2. Absolute-Gradient Grad-CAM fallback when all weighted activations are negative
  3. EigenCAM fallback when gradient flow is completely degenerate
  4. Gaussian-smoothed heatmap compositing for clinical-quality overlay

References:
  - Selvaraju et al. "Grad-CAM: Visual Explanations from Deep Networks via
    Gradient-based Localization." ICCV 2017.
  - Wang et al. "Score-CAM: Score-Weighted Visual Explanations for Convolutional
    Neural Networks." CVPR Workshop 2020.
"""

import math
import cv2
import numpy as np
import torch
import torch.nn.functional as F
from typing import Tuple, Optional


def reshape_vit_tokens_to_spatial(
    tokens: torch.Tensor,
    model: Optional[torch.nn.Module] = None,
) -> Optional[torch.Tensor]:
    """
    Reshapes ViT token tensor (B, T, C) -> spatial feature map (B, C, grid, grid).
    Dynamically computes `grid = int(math.sqrt(num_patch_tokens))` so both 16x16 grids
    (224/14 RETFound-DINOv2) and 14x14 grids (224/16 RETFound-MAE) work cleanly
    while skipping CLS and any register tokens.
    """
    if tokens.ndim != 3:
        return None
    b, total_tokens, c = tokens.shape
    if total_tokens <= 1:
        return None

    backbone = getattr(model, "backbone", model) if model is not None else None
    prefix_tokens: Optional[int] = None
    if backbone is not None:
        n_prefix = getattr(backbone, "num_prefix_tokens", None)
        reg_tok = getattr(backbone, "reg_token", None)
        n_reg = int(reg_tok.shape[1]) if isinstance(reg_tok, torch.Tensor) and reg_tok.ndim >= 2 else 0
        for cand in (n_prefix, (int(n_prefix) + n_reg) if n_prefix is not None else None):
            if cand is not None and (total_tokens - int(cand)) >= 1:
                rem = total_tokens - int(cand)
                g = int(math.sqrt(rem))
                if g * g == rem:
                    prefix_tokens = int(cand)
                    break

    if prefix_tokens is None:
        # Infer CLS + optional register tokens count by picking the largest square patch grid <= total_tokens - 1
        grid = int(math.sqrt(total_tokens - 1))
        while grid > 0:
            rem = total_tokens - (grid * grid)
            if rem >= 1:
                prefix_tokens = rem
                break
            grid -= 1
        else:
            return None

    num_patch_tokens = total_tokens - prefix_tokens
    grid = int(math.sqrt(num_patch_tokens))
    if grid <= 0 or grid * grid != num_patch_tokens:
        return None

    return tokens[:, prefix_tokens:, :].transpose(1, 2).reshape(b, c, grid, grid)


class RealGradCAM:
    """
    Gradient-weighted Class Activation Mapping (Grad-CAM)
    Targeting EfficientNet-B0's final convolutional block (`model.backbone.blocks[-1]`).

    Implements three-tier fallback strategy:
      1. Standard Grad-CAM: Global Average Pooled (GAP) gradients × activations
      2. AbsGrad-CAM: When all standard CAM values are negative post-ReLU
      3. EigenCAM: SVD-based spatial pattern extraction when gradients are degenerate
    """

    def __init__(self, model: torch.nn.Module, target_layer: torch.nn.Module):
        self.model = model
        self.model.eval()
        self.gradients: Optional[torch.Tensor] = None
        self.activations: Optional[torch.Tensor] = None
        self._hooks = []

        h1 = target_layer.register_forward_hook(self._save_activation)
        h2 = target_layer.register_full_backward_hook(self._save_gradient)
        self._hooks.extend([h1, h2])

    def _save_activation(self, module, input, output):
        self.activations = output.detach()

    def _save_gradient(self, module, grad_input, grad_output):
        self.gradients = grad_output[0].detach()

    def generate(self, input_tensor: torch.Tensor, class_idx: Optional[int] = None) -> np.ndarray:
        """
        Computes the gradient of the predicted class score with respect to
        the target convolutional feature maps. Returns a normalized 2D CAM
        array in [0.0, 1.0].

        Falls back to AbsGrad-CAM then EigenCAM if standard Grad-CAM produces
        a degenerate (all-zero) heatmap.
        """
        output = self.model(input_tensor)

        if class_idx is None:
            class_idx = int(output.argmax(dim=1).item())

        self.model.zero_grad(set_to_none=True)
        one_hot = torch.zeros_like(output)
        one_hot[0, class_idx] = 1.0
        output.backward(gradient=one_hot)

        if self.gradients is None or self.activations is None:
            del output, one_hot
            return np.zeros((input_tensor.shape[2], input_tensor.shape[3]), dtype=np.float32)

        grads = self.gradients
        acts = self.activations
        # Handle ViT sequence tokens (e.g., 16x16 DINOv2 or 14x14 MAE, skipping CLS + register tokens)
        if acts.ndim == 3 and grads.ndim == 3:
            acts_sp = reshape_vit_tokens_to_spatial(acts, self.model)
            grads_sp = reshape_vit_tokens_to_spatial(grads, self.model)
            if acts_sp is not None and grads_sp is not None:
                acts = acts_sp
                grads = grads_sp
            else:
                del output, one_hot, grads, acts
                return np.full((input_tensor.shape[2], input_tensor.shape[3]), 0.5, dtype=np.float32)

        # --- Strategy 1: Standard Grad-CAM ---
        weights = grads.mean(dim=[2, 3], keepdim=True)  # (1, C, 1, 1)
        cam = (weights * acts).sum(dim=1, keepdim=True)
        cam_relu = F.relu(cam)
        cam_np = cam_relu.squeeze().detach().cpu().numpy()
        del output, one_hot, weights, cam, cam_relu

        if cam_np.max() > 1e-8:
            cam_np = (cam_np - cam_np.min()) / (cam_np.max() - cam_np.min() + 1e-12)
            return cam_np

        # --- Strategy 2: AbsGrad-CAM (handles all-negative weighted activations) ---
        weights_abs = torch.abs(grads).mean(dim=[2, 3], keepdim=True)
        cam_abs = (weights_abs * acts).sum(dim=1, keepdim=True)
        cam_abs_np = cam_abs.squeeze().detach().cpu().numpy()
        cam_abs_np = np.abs(cam_abs_np)
        del weights_abs, cam_abs

        if cam_abs_np.max() > 1e-8:
            cam_abs_np = (cam_abs_np - cam_abs_np.min()) / (cam_abs_np.max() - cam_abs_np.min() + 1e-12)
            return cam_abs_np

        # --- Strategy 3: EigenCAM (gradient-free, SVD on activation maps) ---
        act_2d = acts.squeeze(0).view(acts.shape[1], -1)  # (C, H*W)
        try:
            _, _, Vh = torch.linalg.svd(act_2d, full_matrices=False)
            h_feat = acts.shape[2]
            w_feat = acts.shape[3]
            cam_eigen = Vh[0].view(h_feat, w_feat).detach().cpu().numpy()
            del Vh
            cam_eigen = np.abs(cam_eigen)
            if cam_eigen.max() > 1e-8:
                cam_eigen = (cam_eigen - cam_eigen.min()) / (cam_eigen.max() - cam_eigen.min() + 1e-12)
                return cam_eigen
        except Exception:
            pass

        # Final fallback: uniform medium activation
        h_feat = acts.shape[2]
        w_feat = acts.shape[3]
        return np.full((h_feat, w_feat), 0.5, dtype=np.float32)

    def cleanup(self):
        for h in self._hooks:
            h.remove()
        self._hooks.clear()
        self.activations = None
        self.gradients = None
        try:
            self.model.zero_grad(set_to_none=True)
        except Exception:
            pass


def _build_retinal_mask(base_rgb: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """
    Detects the circular retinal disc (gray > 12, eroded slightly inward) so dark
    aperture corners stay 100% pure black and border edges cannot introduce false activation.
    Returns (eroded_retinal_mask, raw_foreground_mask).
    """
    h, w = base_rgb.shape[:2]
    gray = cv2.cvtColor(base_rgb, cv2.COLOR_RGB2GRAY)
    fg_raw = gray > 12
    fg_fraction = float(np.mean(fg_raw))

    if fg_fraction < 0.95 and np.any(fg_raw):
        k = max(3, int(round(min(w, h) * 0.03)))
        if k % 2 == 0:
            k += 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        eroded = cv2.erode(fg_raw.astype(np.uint8), kernel, iterations=1) > 0
        if np.any(eroded):
            return eroded, fg_raw
        return fg_raw, fg_raw

    # Fallback inscribed aperture mask for tight rectangular crops / Ben Graham padded inputs
    yy, xx = np.ogrid[:h, :w]
    cx, cy = w / 2.0, h / 2.0
    radius = min(w, h) * 0.44
    circle_mask = ((xx - cx) ** 2 + (yy - cy) ** 2) <= (radius ** 2)
    combined = circle_mask & fg_raw
    if np.any(combined):
        return combined, fg_raw
    return fg_raw if np.any(fg_raw) else np.ones((h, w), dtype=bool), fg_raw


def align_crop_map_to_frame(
    crop_map: np.ndarray,
    target_shape_hw: Tuple[int, int],
    crop_bounds: Optional[Tuple[int, int, int, int]] = None,
) -> np.ndarray:
    """
    Projects a cropped/resized 2D or HxWxC overlay/lesion map back onto the native
    (H, W) camera frame using crop_bounds=(y0, y1, x0, x1) for 1:1 pixel alignment.
    """
    target_h, target_w = int(target_shape_hw[0]), int(target_shape_hw[1])
    if crop_bounds is None:
        return cv2.resize(crop_map, (target_w, target_h), interpolation=cv2.INTER_LINEAR)

    y0, y1, x0, x1 = crop_bounds
    sy0 = max(0, min(target_h - 1, int(y0)))
    sy1 = max(sy0 + 1, min(target_h, int(y1)))
    sx0 = max(0, min(target_w - 1, int(x0)))
    sx1 = max(sx0 + 1, min(target_w, int(x1)))

    if crop_map.ndim == 3:
        canvas = np.zeros((target_h, target_w, crop_map.shape[2]), dtype=crop_map.dtype)
    else:
        canvas = np.zeros((target_h, target_w), dtype=crop_map.dtype)

    resized_crop = cv2.resize(crop_map, (sx1 - sx0, sy1 - sy0), interpolation=cv2.INTER_LINEAR)
    canvas[sy0:sy1, sx0:sx1] = resized_crop
    return canvas


def _suppress_optic_disc_glare(
    cam_grad: np.ndarray,
    base_rgb: np.ndarray,
    retinal_mask: np.ndarray,
    lesion_density: Optional[np.ndarray] = None,
) -> np.ndarray:
    """
    Detects the physiological bright optic nerve head inside retinal_mask and attenuates
    normal optic-disc brightness glare in Grad-CAM unless significant lesion density
    surrounds the disc (e.g., peripapillary neovascularization or hemorrhages).
    """
    if not retinal_mask.any():
        return cam_grad

    h, w = base_rgb.shape[:2]
    gray = cv2.cvtColor(base_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    # Use a disc-scale Gaussian window so small bright exudates do not trigger disc detection
    disc_k = max(15, (min(h, w) // 14) | 1)
    closed = cv2.morphologyEx(
        gray,
        cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (max(9, (min(h, w) // 36) | 1),) * 2),
    )
    smooth_lum = cv2.GaussianBlur(closed, (disc_k, disc_k), 0)

    fg_vals = gray[retinal_mask]
    median_lum = float(np.median(fg_vals))
    masked_smooth = np.where(retinal_mask, smooth_lum, 0.0)
    _, max_smooth, _, max_loc = cv2.minMaxLoc(masked_smooth)

    # Require genuinely bright circular optic disc contrast relative to retinal background
    if max_smooth < max(median_lum + 28.0, 125.0):
        return cam_grad

    disc_cx, disc_cy = int(max_loc[0]), int(max_loc[1])
    disc_r = max(12, int(round(0.085 * min(h, w))))
    yy, xx = np.ogrid[:h, :w]
    dist_sq = (xx - disc_cx).astype(np.float32) ** 2 + (yy - disc_cy).astype(np.float32) ** 2

    if lesion_density is not None:
        peripapillary = (dist_sq >= (0.35 * disc_r) ** 2) & (dist_sq <= (1.65 * disc_r) ** 2) & retinal_mask
        core_disc = (dist_sq <= (disc_r ** 2)) & retinal_mask
        if peripapillary.any():
            peri_lesion_ratio = float(np.mean(lesion_density[peripapillary] >= 0.35))
            core_peak = float(np.percentile(lesion_density[core_disc], 95)) if core_disc.any() else 0.0
            if peri_lesion_ratio >= 0.04 or core_peak >= 0.55:
                # Preserve pathological attention around/over the optic disc
                return cam_grad

    # Smooth spatial attenuation of physiological glare inside optic disc radius
    attenuation = 1.0 - 0.88 * np.exp(-dist_sq / (2.0 * (0.78 * disc_r) ** 2))
    attenuation = np.where(dist_sq <= (1.5 * disc_r) ** 2, attenuation, 1.0).astype(np.float32)
    return (cam_grad * attenuation).astype(np.float32)


def generate_gradcam_visuals(
    model: torch.nn.Module,
    image_rgb_160: np.ndarray,
    target_dim: Tuple[int, int] = (512, 512),
    class_idx: Optional[int] = None,
    overlay_base_rgb: Optional[np.ndarray] = None,
    crop_bounds: Optional[Tuple[int, int, int, int]] = None,
    lesion_map: Optional[np.ndarray] = None,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Executes multi-scale, lesion-guided Grad-CAM and returns:
      1. heatmap_rgb: 3-channel focal lesion heatmap resized to target_dim
         (black outside circular retina and below 0.30 activation threshold)
      2. overlay_rgb: crisp native/base fundus with smooth focal hotspot blend
         (optic-disc glare suppressed; 0.60 Grad-CAM + 0.40 morphological lesion fusion)
    """
    img_in = image_rgb_160
    is_vit = hasattr(model, "backbone") and hasattr(model.backbone, "patch_embed")
    if is_vit and (img_in.shape[0] != 224 or img_in.shape[1] != 224):
        img_in = cv2.resize(img_in, (224, 224), interpolation=cv2.INTER_LINEAR)

    # 1. ImageNet normalize
    img_norm = img_in.astype(np.float32) / 255.0
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    img_norm = (img_norm - mean) / std

    device = next(model.parameters()).device
    tensor = torch.from_numpy(img_norm).permute(2, 0, 1).unsqueeze(0).float().to(device)

    # 2. Target layer: last block of backbone (CNN or ViT)
    target_layer = model.backbone.blocks[-1]
    explainer = RealGradCAM(model, target_layer)

    try:
        cam_raw = explainer.generate(tensor, class_idx=class_idx)
    finally:
        explainer.cleanup()
        del tensor, explainer, img_norm

    target_w, target_h = int(target_dim[0]), int(target_dim[1])
    base_source = overlay_base_rgb if overlay_base_rgb is not None else image_rgb_160
    base_rgb = cv2.resize(base_source, (target_w, target_h), interpolation=cv2.INTER_CUBIC)

    # Map CAM into full image coordinates cleanly when native crop_bounds are provided
    if overlay_base_rgb is not None and crop_bounds is not None:
        orig_h, orig_w = overlay_base_rgb.shape[:2]
        y0, y1, x0, x1 = crop_bounds
        sy0 = max(0, min(target_h - 1, int(round(y0 * target_h / max(1, orig_h)))))
        sy1 = max(sy0 + 1, min(target_h, int(round(y1 * target_h / max(1, orig_h)))))
        sx0 = max(0, min(target_w - 1, int(round(x0 * target_w / max(1, orig_w)))))
        sx1 = max(sx0 + 1, min(target_w, int(round(x1 * target_w / max(1, orig_w)))))
        cam_crop = cv2.resize(cam_raw.astype(np.float32), (sx1 - sx0, sy1 - sy0), interpolation=cv2.INTER_CUBIC)
        cam_canvas = np.zeros((target_h, target_w), dtype=np.float32)
        cam_canvas[sy0:sy1, sx0:sx1] = cam_crop
        del cam_crop
    else:
        cam_canvas = cv2.resize(cam_raw.astype(np.float32), (target_w, target_h), interpolation=cv2.INTER_CUBIC)

    # 3. Strict circular fundus masking (gray > 12, eroded inward)
    retinal_mask, fg_raw = _build_retinal_mask(base_rgb)
    cam_canvas[~retinal_mask] = 0.0

    # 4. Percentile contrast normalization (p5 to p99) inside retinal disc -> cam_grad [0, 1]
    fg_vals = cam_canvas[retinal_mask]
    if fg_vals.size > 0:
        p5 = float(np.percentile(fg_vals, 5))
        p99 = float(np.percentile(fg_vals, 99))
        if (p99 - p5) > 1e-6:
            cam_grad = np.clip((cam_canvas - p5) / (p99 - p5 + 1e-8), 0.0, 1.0)
        else:
            cam_grad = np.clip(cam_canvas, 0.0, 1.0)
    else:
        cam_grad = np.clip(cam_canvas, 0.0, 1.0)
    cam_grad[~retinal_mask] = 0.0

    # 5. Prepare fine-grained morphological lesion density map (if supplied) & suppress disc glare
    lesion_density: Optional[np.ndarray] = None
    if lesion_map is not None:
        l_arr = lesion_map.astype(np.float32)
        if l_arr.max() > 1.0:
            l_arr = l_arr / 255.0
        if l_arr.shape[0] != target_h or l_arr.shape[1] != target_w:
            l_arr = cv2.resize(l_arr, (target_w, target_h), interpolation=cv2.INTER_LINEAR)
        l_blur = cv2.GaussianBlur(l_arr, (9, 9), 0)
        lesion_density = np.clip(np.maximum(l_arr, l_blur * 1.15), 0.0, 1.0)
        lesion_density[~retinal_mask] = 0.0

    if overlay_base_rgb is not None:
        cam_grad = _suppress_optic_disc_glare(cam_grad, base_rgb, retinal_mask, lesion_density=lesion_density)

    # 6. Multi-scale lesion-guided fusion (0.60 Grad-CAM + 0.40 morphological lesion map)
    if lesion_density is not None:
        fused = (0.60 * cam_grad + 0.40 * lesion_density).astype(np.float32)
    else:
        fused = cam_grad.astype(np.float32)
    fused[~retinal_mask] = 0.0

    # 7. Local contrast enhancement + smooth Gaussian blur (11, 11) + suppress noise (< 0.30 -> 0.0)
    cam_smooth = cv2.GaussianBlur(fused, (11, 11), 0)
    broad_bg = cv2.GaussianBlur(cam_smooth, (31, 31), 0)
    cam_enhanced = np.clip(cam_smooth + 0.35 * np.maximum(cam_smooth - broad_bg, 0.0), 0.0, 1.0)
    cam_enhanced[~retinal_mask] = 0.0
    max_act = float(cam_enhanced.max())
    if max_act > 1e-6:
        denom = max(max_act, 0.35) if lesion_density is not None else max_act
        cam_enhanced = np.clip(cam_enhanced / denom, 0.0, 1.0)

    activation = np.where((cam_enhanced >= 0.30) & retinal_mask, cam_enhanced, 0.0).astype(np.float32)

    # 8. High-contrast COLORMAP_TURBO ONLY where activation >= 0.30; pure black outside
    cmap = getattr(cv2, "COLORMAP_TURBO", cv2.COLORMAP_JET)
    hot_mask = (activation >= 0.30) & retinal_mask
    cam_u8 = np.uint8(255 * np.clip(activation, 0.0, 1.0))
    heatmap_bgr = cv2.applyColorMap(cam_u8, cmap)
    heatmap_rgb = cv2.cvtColor(heatmap_bgr, cv2.COLOR_BGR2RGB)
    heatmap_rgb[~hot_mask] = 0

    # 9. Smooth focal hotspot blend preserving healthy retina & retinal vessels
    alpha_3d = np.where(hot_mask, 0.60 * activation, 0.0)[..., np.newaxis].astype(np.float32)
    base_clean = base_rgb.astype(np.float32)
    if np.mean(fg_raw) < 0.95:
        base_clean[~fg_raw] = 0.0
    overlay_f = base_clean * (1.0 - alpha_3d) + heatmap_rgb.astype(np.float32) * alpha_3d
    overlay_rgb = np.clip(overlay_f, 0, 255).astype(np.uint8)
    if np.mean(fg_raw) < 0.95:
        overlay_rgb[~fg_raw] = 0

    del cam_raw, cam_canvas, cam_grad, fused, cam_smooth, broad_bg, cam_enhanced, activation, cam_u8, heatmap_bgr, base_rgb, base_clean, overlay_f, alpha_3d
    return heatmap_rgb, overlay_rgb


def generate_gradcam_heatmap_only(
    model: torch.nn.Module,
    image_rgb_160: np.ndarray,
    target_dim: Tuple[int, int] = (512, 512),
    class_idx: Optional[int] = None
) -> np.ndarray:
    """
    Returns only the pure Grad-CAM heatmap (no overlay) in RGB format.
    Useful for side-by-side comparison with the original fundus image.
    """
    heatmap_rgb, _ = generate_gradcam_visuals(model, image_rgb_160, target_dim, class_idx)
    return heatmap_rgb
