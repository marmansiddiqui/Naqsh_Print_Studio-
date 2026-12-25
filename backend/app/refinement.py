"""Non-destructive full-resolution mask refinement, perspective warp, transform, and tight crop.

Uses pure OpenCV + NumPy + Pillow (no AI models or external services).

Processing order (always on full-resolution original RGB pixels + extraction alpha mask):
1. Replay mask erase/restore brush strokes directly onto the alpha mask.
2. Optional 4-corner perspective correction using cv2.getPerspectiveTransform
   and cv2.warpPerspective (same 3x3 homography applied to RGB and alpha).
3. Optional 90-degree-step rotation and horizontal/vertical flip applied
   identically to RGB and alpha.
4. Optional tight crop to non-transparent pixels (alpha > 0) with padding.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from app.schemas import (
    MaskEditStrokeSchema,
    PerspectiveConfigSchema,
    Point2DSchema,
    ResultBBoxSchema,
    TightCropConfigSchema,
    TransformConfigSchema,
)


class RefinementInputError(Exception):
    """Raised when perspective corners, mask edits, or crop parameters are invalid."""


@dataclass(frozen=True)
class RefinementOutput:
    rgba_png_bytes: bytes
    mask_png_bytes: bytes
    width: int
    height: int
    original_width: int
    original_height: int
    foreground_pixels: int
    is_empty: bool
    result_bbox: ResultBBoxSchema | None
    warnings: list[str]


def load_mask_grayscale(mask_path: Path, expected_width: int, expected_height: int) -> np.ndarray:
    """Load grayscale alpha mask matching full source dimensions."""
    with Image.open(mask_path) as img:
        mask = img.convert("L")
        arr = np.asarray(mask, dtype=np.uint8)
    if arr.shape != (expected_height, expected_width):
        raise RefinementInputError(
            "Extraction mask dimensions do not match the original source image."
        )
    return arr.copy()


def apply_mask_edit_strokes(
    base_mask: np.ndarray,
    strokes: list[MaskEditStrokeSchema],
) -> np.ndarray:
    """Replay erase/restore brush strokes non-destructively onto a copy of base_mask."""
    mask = base_mask.copy()
    h, w = mask.shape

    for stroke in strokes:
        target_val = 255 if stroke.mode == "restore" else 0
        radius = max(1, int(round(stroke.radius)))
        thickness = max(1, int(round(stroke.radius * 2.0)))
        pts = [
            (
                max(0, min(w - 1, int(round(p.x)))),
                max(0, min(h - 1, int(round(p.y)))),
            )
            for p in stroke.points
        ]
        if not pts:
            continue

        if len(pts) == 1:
            cv2.circle(mask, pts[0], radius, target_val, thickness=-1)
        else:
            arr = np.array(pts, dtype=np.int32)
            cv2.polylines(mask, [arr], isClosed=False, color=target_val, thickness=thickness)
            cv2.circle(mask, pts[0], radius, target_val, thickness=-1)
            cv2.circle(mask, pts[-1], radius, target_val, thickness=-1)

    return mask


def validate_perspective_quad(
    corners: list[Point2DSchema],
    width: int,
    height: int,
) -> np.ndarray:
    """Validate 4 ordered quad corners (TL, TR, BR, BL) are convex, non-degenerate, and separated."""
    if len(corners) != 4:
        raise RefinementInputError("Perspective correction requires exactly 4 corner points.")

    pts = np.array([[p.x, p.y] for p in corners], dtype=np.float32)

    # Reject NaN/Inf or wildly out-of-range coordinates
    if not np.all(np.isfinite(pts)):
        raise RefinementInputError("Perspective corners must be finite numbers.")
    max_margin = max(width, height) * 0.5
    if (
        np.any(pts[:, 0] < -max_margin)
        or np.any(pts[:, 0] > width + max_margin)
        or np.any(pts[:, 1] < -max_margin)
        or np.any(pts[:, 1] > height + max_margin)
    ):
        raise RefinementInputError("Perspective corners are too far outside the image bounds.")

    # Check minimum edge lengths (prevents duplicate/collapsed corners)
    min_edge = 12.0
    for i in range(4):
        a = pts[i]
        b = pts[(i + 1) % 4]
        if float(np.linalg.norm(b - a)) < min_edge:
            raise RefinementInputError(
                "Two perspective corners are too close together. Space all 4 corners apart."
            )

    # Check strict convexity via cross products (also catches self-intersecting / bowtie quads)
    signs: list[int] = []
    for i in range(4):
        p0 = pts[i]
        p1 = pts[(i + 1) % 4]
        p2 = pts[(i + 2) % 4]
        v1 = p1 - p0
        v2 = p2 - p1
        cross = float(v1[0] * v2[1] - v1[1] * v2[0])
        if abs(cross) < 1e-3:
            raise RefinementInputError(
                "Perspective corners cannot lie on a straight line. Drag corners into a convex quad."
            )
        signs.append(1 if cross > 0 else -1)

    if len(set(signs)) != 1:
        raise RefinementInputError(
            "Invalid perspective shape (concave or twisted). Ensure corners form a convex 4-sided frame."
        )

    # Shoelace area check
    x = pts[:, 0]
    y = pts[:, 1]
    area = 0.5 * abs(float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))))
    if area < 400.0:
        raise RefinementInputError(
            "Perspective selection area is too small. Expand the corner handles around the artwork."
        )

    return pts


def apply_perspective_warp(
    rgb: np.ndarray,
    alpha: np.ndarray,
    corners: list[Point2DSchema],
    max_output_dim: int = 12000,
) -> tuple[np.ndarray, np.ndarray]:
    """Warp full-resolution RGB and alpha using the exact same OpenCV homography matrix."""
    h, w = rgb.shape[:2]
    src = validate_perspective_quad(corners, w, h)
    tl, tr, br, bl = src

    width_top = float(np.linalg.norm(tr - tl))
    width_bottom = float(np.linalg.norm(br - bl))
    height_left = float(np.linalg.norm(bl - tl))
    height_right = float(np.linalg.norm(br - tr))

    out_w = max(16, int(round(max(width_top, width_bottom))))
    out_h = max(16, int(round(max(height_left, height_right))))

    if out_w > max_output_dim or out_h > max_output_dim:
        scale = min(max_output_dim / out_w, max_output_dim / out_h)
        out_w = max(16, int(round(out_w * scale)))
        out_h = max(16, int(round(out_h * scale)))

    dst = np.array(
        [
            [0.0, 0.0],
            [float(out_w - 1), 0.0],
            [float(out_w - 1), float(out_h - 1)],
            [0.0, float(out_h - 1)],
        ],
        dtype=np.float32,
    )

    matrix = cv2.getPerspectiveTransform(src, dst)
    warped_rgb = cv2.warpPerspective(
        rgb,
        matrix,
        (out_w, out_h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(0, 0, 0),
    )
    warped_alpha = cv2.warpPerspective(
        alpha,
        matrix,
        (out_w, out_h),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=0,
    )
    return warped_rgb, warped_alpha


def apply_transform(
    rgb: np.ndarray,
    alpha: np.ndarray,
    transform: TransformConfigSchema,
) -> tuple[np.ndarray, np.ndarray]:
    """Apply identical rotation and flip operations to both RGB artwork and alpha mask."""
    out_rgb = rgb
    out_alpha = alpha

    if transform.rotation == 90:
        out_rgb = cv2.rotate(out_rgb, cv2.ROTATE_90_CLOCKWISE)
        out_alpha = cv2.rotate(out_alpha, cv2.ROTATE_90_CLOCKWISE)
    elif transform.rotation == 180:
        out_rgb = cv2.rotate(out_rgb, cv2.ROTATE_180)
        out_alpha = cv2.rotate(out_alpha, cv2.ROTATE_180)
    elif transform.rotation == 270:
        out_rgb = cv2.rotate(out_rgb, cv2.ROTATE_90_COUNTERCLOCKWISE)
        out_alpha = cv2.rotate(out_alpha, cv2.ROTATE_90_COUNTERCLOCKWISE)

    if transform.flip_horizontal:
        out_rgb = cv2.flip(out_rgb, 1)
        out_alpha = cv2.flip(out_alpha, 1)

    if transform.flip_vertical:
        out_rgb = cv2.flip(out_rgb, 0)
        out_alpha = cv2.flip(out_alpha, 0)

    return out_rgb, out_alpha


def apply_tight_crop(
    rgb: np.ndarray,
    alpha: np.ndarray,
    padding_px: int,
) -> tuple[np.ndarray, np.ndarray, ResultBBoxSchema]:
    """Crop RGB and alpha identically to the tight bounding box of non-transparent pixels."""
    ys, xs = np.nonzero(alpha > 0)
    if ys.size == 0 or xs.size == 0:
        raise RefinementInputError(
            "Cannot tight-crop an empty mask. Restore artwork pixels or rerun extraction first."
        )

    h, w = alpha.shape
    pad = max(0, int(padding_px))
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(w, int(xs.max()) + 1 + pad)
    y1 = min(h, int(ys.max()) + 1 + pad)

    bbox = ResultBBoxSchema(x=x0, y=y0, width=x1 - x0, height=y1 - y0)
    return rgb[y0:y1, x0:x1], alpha[y0:y1, x0:x1], bbox


def _encode_png(array: np.ndarray, mode: str) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(array, mode=mode).save(buf, format="PNG", optimize=False)
    return buf.getvalue()


def refine_artwork_from_arrays(
    full_rgb: np.ndarray,
    base_mask: np.ndarray,
    mask_edits: list[MaskEditStrokeSchema],
    perspective: PerspectiveConfigSchema,
    transform: TransformConfigSchema,
    tight_crop: TightCropConfigSchema,
    max_output_dim: int = 12000,
) -> RefinementOutput:
    """Execute non-destructive refinement pipeline on full-resolution RGB and alpha arrays."""
    if full_rgb.ndim != 3 or full_rgb.shape[2] != 3:
        raise RefinementInputError("Expected an RGB source array.")
    orig_h, orig_w = full_rgb.shape[:2]
    if base_mask.shape != (orig_h, orig_w):
        raise RefinementInputError("Base mask dimensions must match source image dimensions.")

    warnings: list[str] = []

    # 1. Non-destructive mask brush edits (erase / restore)
    working_rgb = full_rgb
    working_alpha = apply_mask_edit_strokes(base_mask, mask_edits)

    # 2. Optional perspective correction using OpenCV homography
    if perspective.enabled:
        if not perspective.corners or len(perspective.corners) != 4:
            raise RefinementInputError("Perspective correction requires 4 corner points.")
        working_rgb, working_alpha = apply_perspective_warp(
            working_rgb,
            working_alpha,
            perspective.corners,
            max_output_dim=max_output_dim,
        )
        warnings.append(
            "Perspective correction straightens flat tilt only — it cannot recover hidden artwork "
            "or completely remove fabric folds."
        )

    # 3. Rotate and flip identically for artwork & alpha
    working_rgb, working_alpha = apply_transform(working_rgb, working_alpha, transform)

    # 4. Compute non-transparent pixel stats (and optional tight crop)
    fg_pixels = int(np.count_nonzero(working_alpha > 0))
    is_empty = fg_pixels == 0

    result_bbox: ResultBBoxSchema | None = None
    if tight_crop.enabled:
        if is_empty:
            raise RefinementInputError(
                "Cannot tight-crop an empty mask. Restore artwork pixels or rerun extraction first."
            )
        working_rgb, working_alpha, result_bbox = apply_tight_crop(
            working_rgb,
            working_alpha,
            tight_crop.padding_px,
        )
    elif not is_empty:
        ys, xs = np.nonzero(working_alpha > 0)
        x0, y0 = int(xs.min()), int(ys.min())
        x1, y1 = int(xs.max()) + 1, int(ys.max()) + 1
        result_bbox = ResultBBoxSchema(x=x0, y=y0, width=x1 - x0, height=y1 - y0)
    else:
        warnings.append(
            "The refined alpha mask is completely empty (no visible artwork pixels). "
            "Use the Restore brush or reset to the last extraction."
        )

    out_h, out_w = working_alpha.shape
    rgba_out = np.empty((out_h, out_w, 4), dtype=np.uint8)
    rgba_out[..., :3] = working_rgb
    rgba_out[..., 3] = working_alpha

    return RefinementOutput(
        rgba_png_bytes=_encode_png(rgba_out, mode="RGBA"),
        mask_png_bytes=_encode_png(working_alpha, mode="L"),
        width=out_w,
        height=out_h,
        original_width=orig_w,
        original_height=orig_h,
        foreground_pixels=fg_pixels,
        is_empty=is_empty,
        result_bbox=result_bbox,
        warnings=warnings,
    )
