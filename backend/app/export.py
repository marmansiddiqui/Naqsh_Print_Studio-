"""Lossless RGBA PNG print-on-demand export engine built with Pillow.

Guarantees:
- Exact output canvas pixel dimensions matching requested print size and PPI.
- Preserves full RGBA transparency (pure (0, 0, 0, 0) canvas — never white fill,
  watermark, or hoodie photo background).
- Never stretches artwork silently (uniform aspect-ratio-preserving fit inside padded bounds).
- Writes standard PNG pHYs resolution metadata via Pillow dpi=(ppi, ppi).
- Rejects empty alpha masks with a clear validation error.
- Reports honest interpolation / upscale warnings when source artwork is smaller than requested.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from PIL import Image

from app.schemas import ExportPlacementSchema

CM_PER_INCH = 2.54


class ExportInputError(Exception):
    """Raised when export dimensions, padding, or artwork mask are invalid."""


@dataclass(frozen=True)
class ExportOutput:
    png_bytes: bytes
    width_px: int
    height_px: int
    width_in: float
    height_in: float
    width_cm: float
    height_cm: float
    ppi: int
    source_width_px: int
    source_height_px: int
    artwork_width_px: int
    artwork_height_px: int
    placement: ExportPlacementSchema
    padding_px: int
    align_x: Literal["left", "center", "right"]
    align_y: Literal["top", "center", "bottom"]
    scale_factor: float
    interpolated: bool
    upscaled: bool
    resampling_method: str
    effective_ppi: float
    has_transparency: bool
    warnings: list[str]


def compute_canvas_dimensions(
    unit: Literal["in", "cm", "px"],
    width: float,
    height: float,
    ppi: int,
    min_dim: int = 16,
    max_dim: int = 12000,
    max_pixels: int = 64_000_000,
) -> tuple[int, int]:
    """Convert physical print units or pixel dimensions into exact integer canvas pixels."""
    if ppi < 72 or ppi > 1200:
        raise ExportInputError("PPI must be between 72 and 1200.")
    if width <= 0 or height <= 0:
        raise ExportInputError("Export width and height must be greater than zero.")

    if unit == "in":
        width_px = int(round(width * ppi))
        height_px = int(round(height * ppi))
    elif unit == "cm":
        width_px = int(round((width / CM_PER_INCH) * ppi))
        height_px = int(round((height / CM_PER_INCH) * ppi))
    else:
        width_px = int(round(width))
        height_px = int(round(height))

    if width_px < min_dim or height_px < min_dim:
        raise ExportInputError(
            f"Export canvas is too small ({width_px}×{height_px} px). Minimum is {min_dim} px per side."
        )
    if width_px > max_dim or height_px > max_dim:
        raise ExportInputError(
            f"Export canvas is too large ({width_px}×{height_px} px). Maximum dimension is {max_dim} px."
        )
    if width_px * height_px > max_pixels:
        raise ExportInputError(
            f"Export canvas ({width_px}×{height_px} px) exceeds the safe maximum pixel limit "
            f"({max_pixels // 1_000_000} MP)."
        )
    return width_px, height_px


def load_rgba_artifact(artifact_path: Path) -> Image.Image:
    """Load an extraction or refinement PNG as an RGBA Pillow Image."""
    with Image.open(artifact_path) as img:
        return img.convert("RGBA")


def export_print_png(
    source_rgba: Image.Image,
    unit: Literal["in", "cm", "px"],
    width: float,
    height: float,
    ppi: int = 300,
    padding_px: int = 0,
    align_x: Literal["left", "center", "right"] = "center",
    align_y: Literal["top", "center", "bottom"] = "center",
    allow_upscale: bool = True,
    trim_transparent: bool = True,
    min_dim: int = 16,
    max_dim: int = 12000,
    max_pixels: int = 64_000_000,
) -> ExportOutput:
    """Composite extracted artwork onto an exact transparent print canvas with PPI metadata."""
    if source_rgba.mode != "RGBA":
        source_rgba = source_rgba.convert("RGBA")

    source_w, source_h = source_rgba.size
    alpha = source_rgba.getchannel("A")
    alpha_bbox = alpha.getbbox()
    if alpha_bbox is None:
        raise ExportInputError(
            "Cannot export an empty mask. Restore artwork pixels or rerun extraction first."
        )

    canvas_w, canvas_h = compute_canvas_dimensions(
        unit=unit,
        width=width,
        height=height,
        ppi=ppi,
        min_dim=min_dim,
        max_dim=max_dim,
        max_pixels=max_pixels,
    )

    pad = max(0, int(padding_px))
    inner_w = canvas_w - (pad * 2)
    inner_h = canvas_h - (pad * 2)
    if inner_w < min_dim or inner_h < min_dim:
        raise ExportInputError(
            f"Padding ({pad} px per side) leaves too little room inside a {canvas_w}×{canvas_h} px canvas. "
            "Reduce padding or increase canvas size."
        )

    artwork = source_rgba.crop(alpha_bbox) if trim_transparent else source_rgba
    art_w, art_h = artwork.size

    # Strictly uniform scaling — NEVER stretch artwork silently
    raw_scale = min(inner_w / art_w, inner_h / art_h)
    scale = raw_scale if allow_upscale else min(1.0, raw_scale)

    fit_w = max(1, min(inner_w, int(round(art_w * scale))))
    fit_h = max(1, min(inner_h, int(round(art_h * scale))))

    # Preserve exact aspect ratio on the unconstrained side if rounding shifted by 1 px
    if abs(fit_w / art_w - fit_h / art_h) > 0.01:
        fit_h = max(1, min(inner_h, int(round(art_h * (fit_w / art_w)))))

    upscaled = fit_w > art_w or fit_h > art_h
    downscaled = fit_w < art_w or fit_h < art_h
    interpolated = upscaled or downscaled

    if upscaled:
        resampling_enum = Image.Resampling.BICUBIC
        resampling_method = "bicubic_interpolation"
        placed_art = artwork.resize((fit_w, fit_h), resample=resampling_enum)
    elif downscaled:
        resampling_enum = Image.Resampling.LANCZOS
        resampling_method = "lanczos_interpolation"
        placed_art = artwork.resize((fit_w, fit_h), resample=resampling_enum)
    else:
        resampling_method = "none"
        placed_art = artwork

    # Alignment inside padded safe area
    if align_x == "left":
        paste_x = pad
    elif align_x == "right":
        paste_x = pad + (inner_w - fit_w)
    else:
        paste_x = pad + ((inner_w - fit_w) // 2)

    if align_y == "top":
        paste_y = pad
    elif align_y == "bottom":
        paste_y = pad + (inner_h - fit_h)
    else:
        paste_y = pad + ((inner_h - fit_h) // 2)

    # Pure transparent canvas — never white fill, watermark, or hoodie background
    canvas = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
    canvas.alpha_composite(placed_art, dest=(paste_x, paste_y))

    # Effective PPI of the actual source artwork pixels at the placed print size
    placed_width_in = fit_w / ppi
    placed_height_in = fit_h / ppi
    effective_ppi = min(art_w / placed_width_in, art_h / placed_height_in)

    warnings: list[str] = []
    if upscaled:
        warnings.append(
            f"Source artwork ({art_w}×{art_h} px) is smaller than the target print area "
            f"({fit_w}×{fit_h} px, {effective_ppi:.0f} effective PPI). Resized via bicubic "
            f"interpolation ({scale:.2f}×) — interpolation enlarges pixels and does not add real detail."
        )
    elif not allow_upscale and raw_scale > 1.001:
        warnings.append(
            f"Source artwork ({art_w}×{art_h} px) is smaller than the padded canvas "
            f"({inner_w}×{inner_h} px). Kept at native pixel size (no interpolation) with transparent margins."
        )

    if effective_ppi < 150 and upscaled:
        warnings.append(
            f"Low print resolution ({effective_ppi:.0f} effective PPI). Printing at this size "
            "may appear soft or pixelated. Consider a smaller print size or higher-resolution photo."
        )

    # Lossless RGBA PNG with pHYs PPI metadata
    buf = io.BytesIO()
    canvas.save(buf, format="PNG", dpi=(ppi, ppi), compress_level=6)
    png_bytes = buf.getvalue()

    alpha_extrema = canvas.getchannel("A").getextrema()
    has_transparency = alpha_extrema is not None and alpha_extrema[0] < 255

    return ExportOutput(
        png_bytes=png_bytes,
        width_px=canvas_w,
        height_px=canvas_h,
        width_in=round(canvas_w / ppi, 3),
        height_in=round(canvas_h / ppi, 3),
        width_cm=round((canvas_w / ppi) * CM_PER_INCH, 2),
        height_cm=round((canvas_h / ppi) * CM_PER_INCH, 2),
        ppi=ppi,
        source_width_px=source_w,
        source_height_px=source_h,
        artwork_width_px=art_w,
        artwork_height_px=art_h,
        placement=ExportPlacementSchema(
            x=paste_x,
            y=paste_y,
            width=fit_w,
            height=fit_h,
        ),
        padding_px=pad,
        align_x=align_x,
        align_y=align_y,
        scale_factor=round(scale, 4),
        interpolated=interpolated,
        upscaled=upscaled,
        resampling_method=resampling_method,
        effective_ppi=round(effective_ppi, 1),
        has_transparency=has_transparency,
        warnings=warnings,
    )
