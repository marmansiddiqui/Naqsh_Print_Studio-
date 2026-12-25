"""Tests for lossless Pillow RGBA PNG print export, PPI metadata, alignment, and empty masks."""

from __future__ import annotations

import io

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.export import ExportInputError, compute_canvas_dimensions, export_print_png
from app.main import app

client = TestClient(app)
client.headers.update({"X-Session-Token": client.post("/session").json()["session_token"]})


def _make_sample_rgba(
    canvas_size: tuple[int, int] = (400, 300),
    rect: tuple[int, int, int, int] = (100, 50, 300, 200),
    color: tuple[int, int, int, int] = (232, 121, 160, 255),
) -> Image.Image:
    w, h = canvas_size
    arr = np.zeros((h, w, 4), dtype=np.uint8)
    x0, y0, x1, y1 = rect
    arr[y0:y1, x0:x1] = color
    return Image.fromarray(arr, mode="RGBA")


def _encode_png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_compute_canvas_dimensions_for_inches_cm_and_presets() -> None:
    # 12 x 16 inches at 300 PPI
    assert compute_canvas_dimensions("in", 12, 16, 300) == (3600, 4800)
    # 4500 x 5400 px preset
    assert compute_canvas_dimensions("px", 4500, 5400, 300) == (4500, 5400)
    # 25.4 cm == 10 inches at 300 PPI
    assert compute_canvas_dimensions("cm", 25.4, 30.48, 300) == (3000, 3600)

    with pytest.raises(ExportInputError):
        compute_canvas_dimensions("in", 0, 10, 300)
    with pytest.raises(ExportInputError):
        compute_canvas_dimensions("in", 10, 10, 50)  # below 72 PPI
    with pytest.raises(ExportInputError):
        compute_canvas_dimensions("px", 15000, 15000, 300)  # exceeds max dim


def test_export_preserves_exact_dimensions_alpha_transparency_and_ppi_metadata() -> None:
    src = _make_sample_rgba(canvas_size=(400, 300), rect=(80, 60, 280, 210))
    # Artwork is 200 x 150 (4:3 ratio)
    out = export_print_png(
        source_rgba=src,
        unit="in",
        width=4.0,
        height=6.0,
        ppi=300,
        padding_px=60,
        align_x="center",
        align_y="top",
        allow_upscale=True,
        trim_transparent=True,
    )

    assert out.width_px == 1200
    assert out.height_px == 1800
    assert out.ppi == 300
    assert out.has_transparency is True
    assert out.upscaled is True
    assert out.interpolated is True
    assert out.resampling_method == "bicubic_interpolation"
    assert any("interpolation" in w.lower() for w in out.warnings)

    # Decode actual exported PNG bytes and inspect pixels + pHYs DPI metadata
    with Image.open(io.BytesIO(out.png_bytes)) as exported:
        assert exported.format == "PNG"
        assert exported.mode == "RGBA"
        assert exported.size == (1200, 1800)

        dpi = exported.info.get("dpi")
        assert dpi is not None
        assert abs(dpi[0] - 300.0) < 1.0
        assert abs(dpi[1] - 300.0) < 1.0

        arr = np.asarray(exported, dtype=np.uint8)
        # Corners and bottom padding must be strictly transparent (no white background!)
        assert tuple(arr[0, 0]) == (0, 0, 0, 0)
        assert tuple(arr[1799, 1199]) == (0, 0, 0, 0)
        assert tuple(arr[1750, 600]) == (0, 0, 0, 0)

        # Artwork top starts at padding_px (60) and never stretches aspect ratio
        assert out.placement.y == 60
        assert abs((out.placement.width / out.placement.height) - (200 / 150)) < 0.02
        # Center of placed artwork is opaque pink
        cx = out.placement.x + out.placement.width // 2
        cy = out.placement.y + out.placement.height // 2
        assert arr[cy, cx, 3] == 255
        assert arr[cy, cx, 0] > 220


def test_export_without_upscale_keeps_native_pixels_and_warns() -> None:
    src = _make_sample_rgba(canvas_size=(200, 100), rect=(0, 0, 200, 100))
    out = export_print_png(
        source_rgba=src,
        unit="px",
        width=1000,
        height=800,
        ppi=300,
        padding_px=20,
        align_x="right",
        align_y="bottom",
        allow_upscale=False,
    )

    assert out.width_px == 1000
    assert out.height_px == 800
    assert out.upscaled is False
    assert out.interpolated is False
    assert out.placement.width == 200
    assert out.placement.height == 100
    assert out.placement.x == 1000 - 20 - 200
    assert out.placement.y == 800 - 20 - 100
    assert any("native pixel size" in w.lower() for w in out.warnings)


def test_export_rejects_empty_alpha_mask_and_excessive_padding() -> None:
    empty = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
    with pytest.raises(ExportInputError, match="empty mask"):
        export_print_png(empty, unit="in", width=4, height=4, ppi=300)

    src = _make_sample_rgba(canvas_size=(200, 200), rect=(50, 50, 150, 150))
    with pytest.raises(ExportInputError, match="Padding"):
        export_print_png(src, unit="px", width=400, height=400, ppi=300, padding_px=195)


def test_http_export_and_download_end_to_end() -> None:
    # Build synthetic RGB hoodie photo with bright artwork square
    rgb = np.full((240, 240, 3), (28, 30, 36), dtype=np.uint8)
    rgb[60:180, 60:180] = (245, 245, 245)
    buf = io.BytesIO()
    Image.fromarray(rgb, mode="RGB").save(buf, format="PNG")

    up = client.post("/uploads", files={"file": ("hoodie.png", buf.getvalue(), "image/png")})
    assert up.status_code == 201
    image_id = up.json()["image_id"]

    # Extract artwork
    ext = client.post(
        "/extract",
        json={
            "image_id": image_id,
            "mode": "color",
            "region": {"crop_rect": None, "polygon": None},
            "settings": {
                "foreground_colors": [{"r": 245, "g": 245, "b": 245}],
                "foreground_tolerance": 18,
                "background_colors": [],
                "background_tolerance": 16,
            },
        },
    )
    assert ext.status_code == 200
    extraction_id = ext.json()["extraction_id"]

    # Export at 12 x 16 in @ 150 PPI (1800 x 2400 px for fast test execution)
    exp = client.post(
        "/export",
        json={
            "artifact_id": extraction_id,
            "unit": "in",
            "width": 12,
            "height": 16,
            "ppi": 150,
            "padding_px": 40,
            "align_x": "center",
            "align_y": "center",
            "allow_upscale": True,
            "trim_transparent": True,
        },
    )
    assert exp.status_code == 200
    body = exp.json()
    assert body["width_px"] == 1800
    assert body["height_px"] == 2400
    assert body["ppi"] == 150
    assert body["has_transparency"] is True
    assert body["upscaled"] is True
    assert body["download_url"].startswith("/exports/")

    dl = client.get(body["download_url"])
    assert dl.status_code == 200
    assert dl.headers.get("content-type") == "image/png"
    assert dl.headers.get("x-content-type-options") == "nosniff"
    assert "attachment" in (dl.headers.get("content-disposition") or "")

    with Image.open(io.BytesIO(dl.content)) as exported:
        assert exported.mode == "RGBA"
        assert exported.size == (1800, 2400)
        dpi = exported.info.get("dpi")
        assert dpi is not None and abs(dpi[0] - 150.0) < 1.0
        assert exported.getpixel((0, 0))[3] == 0

    # Empty-mask extraction -> HTTP 422 on /export
    empty_ext = client.post(
        "/extract",
        json={
            "image_id": image_id,
            "mode": "color",
            "region": {"crop_rect": None, "polygon": None},
            "settings": {
                "foreground_colors": [{"r": 0, "g": 255, "b": 0}],
                "foreground_tolerance": 5,
            },
        },
    )
    assert empty_ext.status_code == 200
    empty_id = empty_ext.json()["extraction_id"]
    bad_exp = client.post(
        "/export",
        json={
            "artifact_id": empty_id,
            "unit": "in",
            "width": 12,
            "height": 16,
            "ppi": 300,
        },
    )
    assert bad_exp.status_code == 422
    assert "empty mask" in bad_exp.json()["detail"].lower()

    client.delete(f"/uploads/{image_id}")
