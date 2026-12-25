"""Classical computer vision artwork extraction engine (OpenCV + NumPy + Pillow).

No AI models, neural networks, API keys, or external services.

Supported modes:
1. Color extraction in perceptual CIE Lab color space (ΔE76 distance) with
   multi-color foreground combination and optional background exclusion.
   Preserves white artwork cleanly because lightness (L*) is included in ΔE76.
2. GrabCut initialized from a selected rectangle or polygon with optional
   foreground/background brush strokes as definite mask constraints.

Always composes the untouched original RGB pixels with the computed alpha mask.
Defaults protect small lettering and intentional inner holes.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import cv2
import numpy as np
from PIL import Image, ImageOps

from app.schemas import (
    BrushStrokeSchema,
    CropRectSchema,
    ExtractionRegionSchema,
    ExtractionSettingsSchema,
    ResultBBoxSchema,
    SampleColorSchema,
)


class ExtractionInputError(Exception):
    """Raised when extraction parameters are insufficient or invalid."""


@dataclass(frozen=True)
class ExtractionOutput:
    rgba_png_bytes: bytes
    mask_png_bytes: bytes
    width: int
    height: int
    foreground_pixels: int
    region_pixels: int
    foreground_ratio: float
    component_count: int
    result_bbox: ResultBBoxSchema | None
    confidence: Literal["high", "uncertain", "empty"]
    warnings: list[str]


def load_source_rgb(image_path: Path) -> np.ndarray:
    """Decode original image file into exact untouched RGB uint8 array (EXIF oriented)."""
    with Image.open(image_path) as img:
        img = ImageOps.exif_transpose(img)
        rgb = img.convert("RGB")
        return np.asarray(rgb, dtype=np.uint8)


def _rgb_to_cie_lab(rgb: np.ndarray) -> np.ndarray:
    """Convert uint8 RGB image (H, W, 3) to float32 CIE Lab (L:0..100, a:-128..127, b:-128..127)."""
    lab_u8 = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    lab = np.empty_like(lab_u8)
    lab[..., 0] = lab_u8[..., 0] * (100.0 / 255.0)
    lab[..., 1] = lab_u8[..., 1] - 128.0
    lab[..., 2] = lab_u8[..., 2] - 128.0
    return lab


def _sample_rgb_to_cie_lab(sample: SampleColorSchema) -> np.ndarray:
    pixel = np.array([[[sample.r, sample.g, sample.b]]], dtype=np.uint8)
    return _rgb_to_cie_lab(pixel)[0, 0]


def _clamp_crop_rect(rect: CropRectSchema, width: int, height: int) -> tuple[int, int, int, int]:
    x0 = max(0, min(width - 1, int(round(rect.x))))
    y0 = max(0, min(height - 1, int(round(rect.y))))
    x1 = max(x0 + 1, min(width, int(round(rect.x + rect.width))))
    y1 = max(y0 + 1, min(height, int(round(rect.y + rect.height))))
    return x0, y0, x1, y1


def build_region_mask(
    width: int,
    height: int,
    region: ExtractionRegionSchema,
) -> tuple[np.ndarray, tuple[int, int, int, int], bool]:
    """Return (full uint8 mask 0/255, tight ROI bbox (x0,y0,x1,y1), had_explicit_region)."""
    has_rect = region.crop_rect is not None
    has_poly = region.polygon is not None and len(region.polygon) >= 3

    if not has_rect and not has_poly:
        mask = np.full((height, width), 255, dtype=np.uint8)
        return mask, (0, 0, width, height), False

    if has_rect and region.crop_rect is not None:
        rx0, ry0, rx1, ry1 = _clamp_crop_rect(region.crop_rect, width, height)
        rect_mask = np.zeros((height, width), dtype=np.uint8)
        rect_mask[ry0:ry1, rx0:rx1] = 255
    else:
        rect_mask = None

    if has_poly and region.polygon is not None:
        pts = np.array(
            [
                [
                    max(0, min(width - 1, int(round(p.x)))),
                    max(0, min(height - 1, int(round(p.y)))),
                ]
                for p in region.polygon
            ],
            dtype=np.int32,
        )
        poly_mask = np.zeros((height, width), dtype=np.uint8)
        cv2.fillPoly(poly_mask, [pts], 255)
    else:
        poly_mask = None

    if rect_mask is not None and poly_mask is not None:
        region_mask = cv2.bitwise_and(rect_mask, poly_mask)
    elif rect_mask is not None:
        region_mask = rect_mask
    else:
        assert poly_mask is not None
        region_mask = poly_mask

    ys, xs = np.nonzero(region_mask)
    if ys.size == 0 or xs.size == 0:
        raise ExtractionInputError("Selected region is empty. Draw a larger crop box or polygon.")

    bbox = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    return region_mask, bbox, True


def _run_color_extraction(
    roi_rgb: np.ndarray,
    roi_region_mask: np.ndarray,
    settings: ExtractionSettingsSchema,
) -> np.ndarray:
    """Extract foreground mask inside ROI using CIE Lab ΔE76 multi-color sampling."""
    if not settings.foreground_colors:
        raise ExtractionInputError(
            "Sample at least one foreground artwork color before running Color extraction."
        )

    roi_lab = _rgb_to_cie_lab(roi_rgb)
    region_bool = roi_region_mask > 0
    fg_mask = np.zeros(roi_rgb.shape[:2], dtype=bool)

    for sample in settings.foreground_colors:
        tol = float(sample.tolerance if sample.tolerance is not None else settings.foreground_tolerance)
        target_lab = _sample_rgb_to_cie_lab(sample)
        diff = roi_lab - target_lab
        delta_e = np.sqrt(np.sum(diff * diff, axis=2))
        fg_mask |= (delta_e <= tol) & region_bool

    if settings.background_colors:
        bg_mask = np.zeros(roi_rgb.shape[:2], dtype=bool)
        for sample in settings.background_colors:
            tol = float(
                sample.tolerance if sample.tolerance is not None else settings.background_tolerance
            )
            target_lab = _sample_rgb_to_cie_lab(sample)
            diff = roi_lab - target_lab
            delta_e = np.sqrt(np.sum(diff * diff, axis=2))
            bg_mask |= (delta_e <= tol) & region_bool
        fg_mask &= ~bg_mask

    out = np.zeros(roi_rgb.shape[:2], dtype=np.uint8)
    out[fg_mask] = 255
    return out


def _rasterize_strokes(
    mask: np.ndarray,
    strokes: list[BrushStrokeSchema],
    offset_x: int,
    offset_y: int,
    roi_region_mask: np.ndarray,
) -> tuple[bool, bool]:
    """Paint user foreground/background strokes onto GrabCut mask in ROI coordinates."""
    has_fg = False
    has_bg = False
    h, w = mask.shape

    for stroke in strokes:
        value = cv2.GC_FGD if stroke.label == "fg" else cv2.GC_BGD
        thickness = max(1, int(round(stroke.radius * 2.0)))
        radius = max(1, int(round(stroke.radius)))
        pts = [
            (
                max(0, min(w - 1, int(round(p.x - offset_x)))),
                max(0, min(h - 1, int(round(p.y - offset_y)))),
            )
            for p in stroke.points
        ]
        if not pts:
            continue

        stroke_layer = np.zeros((h, w), dtype=np.uint8)
        if len(pts) == 1:
            cv2.circle(stroke_layer, pts[0], radius, 255, thickness=-1)
        else:
            arr = np.array(pts, dtype=np.int32)
            cv2.polylines(stroke_layer, [arr], isClosed=False, color=255, thickness=thickness)
            cv2.circle(stroke_layer, pts[0], radius, 255, thickness=-1)
            cv2.circle(stroke_layer, pts[-1], radius, 255, thickness=-1)

        paint_pixels = (stroke_layer > 0) & (roi_region_mask > 0)
        if np.any(paint_pixels):
            mask[paint_pixels] = value
            if stroke.label == "fg":
                has_fg = True
            else:
                has_bg = True

    return has_fg, has_bg


def _run_grabcut_extraction(
    full_rgb: np.ndarray,
    full_region_mask: np.ndarray,
    roi_bbox: tuple[int, int, int, int],
    has_explicit_region: bool,
    has_polygon: bool,
    settings: ExtractionSettingsSchema,
    warnings: list[str],
) -> np.ndarray:
    """Run OpenCV GrabCut inside a padded ROI so background fabric outside selection is modeled."""
    img_h, img_w = full_rgb.shape[:2]
    rx0, ry0, rx1, ry1 = roi_bbox
    roi_w = rx1 - rx0
    roi_h = ry1 - ry0

    # Add background context ring around the selected region when space exists
    pad_x = max(12, int(round(roi_w * 0.12))) if has_explicit_region else 0
    pad_y = max(12, int(round(roi_h * 0.12))) if has_explicit_region else 0
    wx0 = max(0, rx0 - pad_x)
    wy0 = max(0, ry0 - pad_y)
    wx1 = min(img_w, rx1 + pad_x)
    wy1 = min(img_h, ry1 + pad_y)

    work_rgb = full_rgb[wy0:wy1, wx0:wx1]
    work_bgr = cv2.cvtColor(work_rgb, cv2.COLOR_RGB2BGR)
    work_region = full_region_mask[wy0:wy1, wx0:wx1]
    wh, ww = work_bgr.shape[:2]

    if ww < 4 or wh < 4:
        warnings.append("Selected region is too small for GrabCut. Draw a larger selection.")
        return np.zeros((roi_h, roi_w), dtype=np.uint8)

    gc_mask = np.full((wh, ww), cv2.GC_BGD, dtype=np.uint8)
    bgd_model = np.zeros((1, 65), np.float64)
    fgd_model = np.zeros((1, 65), np.float64)

    has_strokes = len(settings.strokes) > 0
    # Rect inside working window coordinates
    inner_x = rx0 - wx0
    inner_y = ry0 - wy0

    if has_polygon or has_strokes or not has_explicit_region:
        gc_mask[work_region > 0] = cv2.GC_PR_FGD
        # Guarantee at least a thin border of definite background if no outside context exists
        if not np.any(gc_mask == cv2.GC_BGD):
            border = max(1, min(6, min(ww, wh) // 16))
            gc_mask[:border, :] = cv2.GC_BGD
            gc_mask[-border:, :] = cv2.GC_BGD
            gc_mask[:, :border] = cv2.GC_BGD
            gc_mask[:, -border:] = cv2.GC_BGD

        if has_strokes:
            _rasterize_strokes(gc_mask, settings.strokes, wx0, wy0, work_region)

        has_fg_seed = bool(np.any((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD)))
        has_bg_seed = bool(np.any((gc_mask == cv2.GC_BGD) | (gc_mask == cv2.GC_PR_BGD)))
        if not has_fg_seed or not has_bg_seed:
            warnings.append(
                "GrabCut needs both foreground and background regions. "
                "Add a foreground or background brush stroke and rerun."
            )
            return np.zeros((roi_h, roi_w), dtype=np.uint8)

        init_mode = cv2.GC_INIT_WITH_MASK
        rect_arg = (0, 0, 1, 1)
    else:
        # Clamp rect strictly inside work_bgr bounds (OpenCV requires non-zero margins)
        rx = max(1, min(ww - 3, inner_x))
        ry = max(1, min(wh - 3, inner_y))
        rw = max(2, min(ww - rx - 1, roi_w))
        rh = max(2, min(wh - ry - 1, roi_h))
        rect_arg = (rx, ry, rw, rh)
        init_mode = cv2.GC_INIT_WITH_RECT

    try:
        cv2.grabCut(
            work_bgr,
            gc_mask,
            rect_arg,
            bgd_model,
            fgd_model,
            settings.grabcut_iterations,
            init_mode,
        )
    except cv2.error:
        warnings.append(
            "GrabCut could not separate foreground from background on this selection. "
            "Try adding foreground and background brush strokes or switch to Color extraction."
        )
        return np.zeros((roi_h, roi_w), dtype=np.uint8)

    fg_work = np.where((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD), 255, 0).astype(
        np.uint8
    )
    # Never leak pixels outside the user-selected region
    fg_work = cv2.bitwise_and(fg_work, work_region)

    # Slice back strictly to tight ROI bbox
    return fg_work[inner_y : inner_y + roi_h, inner_x : inner_x + roi_w]


def _fill_small_holes(binary_mask: np.ndarray, max_hole_area: int) -> np.ndarray:
    """Fill ONLY enclosed background holes smaller than max_hole_area (off by default)."""
    if max_hole_area <= 0:
        return binary_mask

    h, w = binary_mask.shape
    inv = cv2.bitwise_not(binary_mask)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(inv, connectivity=8)
    result = binary_mask.copy()

    for label_id in range(1, num_labels):
        area = int(stats[label_id, cv2.CC_STAT_AREA])
        if area > max_hole_area:
            continue
        x = int(stats[label_id, cv2.CC_STAT_LEFT])
        y = int(stats[label_id, cv2.CC_STAT_TOP])
        bw = int(stats[label_id, cv2.CC_STAT_WIDTH])
        bh = int(stats[label_id, cv2.CC_STAT_HEIGHT])
        touches_border = x == 0 or y == 0 or x + bw >= w or y + bh >= h
        if not touches_border:
            result[labels == label_id] = 255

    return result


def _postprocess_mask(
    binary_mask: np.ndarray,
    roi_region_mask: np.ndarray,
    settings: ExtractionSettingsSchema,
) -> tuple[np.ndarray, int]:
    """Apply optional cleanup without deleting small lettering or holes by default."""
    cleaned = cv2.bitwise_and(binary_mask, roi_region_mask)

    if settings.morph_operation != "none":
        k = settings.morph_kernel_size
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        if settings.morph_operation == "open":
            cleaned = cv2.morphologyEx(cleaned, cv2.MORPH_OPEN, kernel)
        elif settings.morph_operation == "close":
            cleaned = cv2.morphologyEx(cleaned, cv2.MORPH_CLOSE, kernel)
        cleaned = cv2.bitwise_and(cleaned, roi_region_mask)

    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(cleaned, connectivity=8)
    if settings.min_component_area > 0 and num_labels > 1:
        filtered = np.zeros_like(cleaned)
        kept = 0
        for label_id in range(1, num_labels):
            area = int(stats[label_id, cv2.CC_STAT_AREA])
            if area >= settings.min_component_area:
                filtered[labels == label_id] = 255
                kept += 1
        cleaned = filtered
        component_count = kept
    else:
        component_count = max(0, num_labels - 1)

    if settings.fill_holes_max_area > 0:
        cleaned = _fill_small_holes(cleaned, settings.fill_holes_max_area)
        cleaned = cv2.bitwise_and(cleaned, roi_region_mask)

    alpha = cleaned.astype(np.float32)
    if settings.feather_radius > 0:
        sigma = float(settings.feather_radius)
        ksize = max(3, int(round(sigma * 3)) * 2 + 1)
        alpha = cv2.GaussianBlur(alpha, (ksize, ksize), sigmaX=sigma, sigmaY=sigma)
        # Keep feathered edge confined to the selected region
        alpha = np.where(roi_region_mask > 0, alpha, 0.0)

    alpha_u8 = np.clip(np.round(alpha), 0, 255).astype(np.uint8)
    return alpha_u8, component_count


def _encode_png(array: np.ndarray, mode: str) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(array, mode=mode).save(buf, format="PNG", optimize=False)
    return buf.getvalue()


def extract_artwork_from_rgb(
    full_rgb: np.ndarray,
    mode: Literal["color", "grabcut"],
    region: ExtractionRegionSchema,
    settings: ExtractionSettingsSchema,
) -> ExtractionOutput:
    """Run classical CV artwork extraction on an exact RGB uint8 array and return RGBA + mask PNGs."""
    if full_rgb.ndim != 3 or full_rgb.shape[2] != 3:
        raise ExtractionInputError("Expected an RGB source image array.")

    height, width = full_rgb.shape[:2]
    region_mask, roi_bbox, has_explicit_region = build_region_mask(width, height, region)
    rx0, ry0, rx1, ry1 = roi_bbox
    roi_rgb = full_rgb[ry0:ry1, rx0:rx1]
    roi_region_mask = region_mask[ry0:ry1, rx0:rx1]
    has_polygon = region.polygon is not None and len(region.polygon) >= 3

    warnings: list[str] = []
    if not has_explicit_region:
        warnings.append(
            "No crop box or polygon was selected. Select the print area first to avoid including "
            "the hoodie background."
        )

    if mode == "color":
        raw_roi_mask = _run_color_extraction(roi_rgb, roi_region_mask, settings)
    else:
        raw_roi_mask = _run_grabcut_extraction(
            full_rgb=full_rgb,
            full_region_mask=region_mask,
            roi_bbox=roi_bbox,
            has_explicit_region=has_explicit_region,
            has_polygon=has_polygon,
            settings=settings,
            warnings=warnings,
        )

    alpha_roi, component_count = _postprocess_mask(raw_roi_mask, roi_region_mask, settings)

    # Write computed alpha mask back into exact full-resolution (H, W) space
    alpha_full = np.zeros((height, width), dtype=np.uint8)
    alpha_full[ry0:ry1, rx0:rx1] = alpha_roi

    # Always pair original untouched RGB pixels with computed alpha mask
    rgba_full = np.empty((height, width, 4), dtype=np.uint8)
    rgba_full[..., :3] = full_rgb
    rgba_full[..., 3] = alpha_full

    fg_pixels = int(np.count_nonzero(alpha_full > 0))
    region_pixels = int(np.count_nonzero(region_mask > 0))
    ratio = (fg_pixels / region_pixels) if region_pixels > 0 else 0.0

    ys, xs = np.nonzero(alpha_full > 0)
    if ys.size > 0 and xs.size > 0:
        bx0, by0 = int(xs.min()), int(ys.min())
        bx1, by1 = int(xs.max()) + 1, int(ys.max()) + 1
        result_bbox = ResultBBoxSchema(x=bx0, y=by0, width=bx1 - bx0, height=by1 - by0)
    else:
        result_bbox = None

    confidence: Literal["high", "uncertain", "empty"] = "high"
    if fg_pixels == 0:
        confidence = "empty"
        warnings.append(
            "No artwork pixels were extracted. Try increasing color tolerance, sampling more "
            "artwork colors, or adding foreground brush strokes in GrabCut mode."
        )
    elif ratio > 0.92:
        confidence = "uncertain"
        warnings.append(
            "Over 92% of the selected area was kept. The hoodie background may be included — "
            "tighten tolerance, exclude the background color, or paint background brush strokes."
        )
    elif ratio < 0.005:
        confidence = "uncertain"
        warnings.append(
            "Less than 0.5% of the selected area was extracted. Check your color samples or "
            "lower small-component removal."
        )

    rgba_png_bytes = _encode_png(rgba_full, mode="RGBA")
    mask_png_bytes = _encode_png(alpha_full, mode="L")

    return ExtractionOutput(
        rgba_png_bytes=rgba_png_bytes,
        mask_png_bytes=mask_png_bytes,
        width=width,
        height=height,
        foreground_pixels=fg_pixels,
        region_pixels=region_pixels,
        foreground_ratio=round(ratio, 5),
        component_count=component_count,
        result_bbox=result_bbox,
        confidence=confidence,
        warnings=warnings,
    )
