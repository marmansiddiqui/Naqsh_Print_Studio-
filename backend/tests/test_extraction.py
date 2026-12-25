"""Synthetic-shape tests for the classical OpenCV extraction pipeline and POST /extract."""

from __future__ import annotations

import io
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.config import Settings
from app.extraction import ExtractionInputError, extract_artwork_from_rgb
from app.main import create_app
from app.schemas import (
    BrushStrokeSchema,
    CropRectSchema,
    ExtractionRegionSchema,
    ExtractionSettingsSchema,
    Point2DSchema,
    SampleColorSchema,
)


def _decode_png(png_bytes: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(png_bytes)) as img:
        return np.asarray(img)


def _encode_png(rgb: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgb, mode="RGB").save(buf, format="PNG")
    return buf.getvalue()


def _synthetic_hoodie_with_pink_ring_and_dot() -> np.ndarray:
    """300x300 charcoal hoodie with a pink ring (inner hole) and a tiny lettering dot."""
    bg = (28, 30, 34)
    fg = (232, 100, 150)
    img = Image.new("RGB", (300, 300), bg)
    draw = ImageDraw.Draw(img)
    # Outer circle & inner hole (simulates letter 'O')
    draw.ellipse((80, 80, 220, 220), fill=fg)
    draw.ellipse((120, 120, 180, 180), fill=bg)
    # Tiny dot (simulates period or dot on 'i' — 6x6 px)
    draw.rectangle((235, 90, 240, 95), fill=fg)
    return np.asarray(img, dtype=np.uint8)


def test_color_extraction_preserves_original_rgb_holes_and_small_dot() -> None:
    rgb = _synthetic_hoodie_with_pink_ring_and_dot()
    region = ExtractionRegionSchema(crop_rect=CropRectSchema(x=60, y=60, width=200, height=200))
    cfg = ExtractionSettingsSchema(
        foreground_colors=[SampleColorSchema(r=232, g=100, b=150)],
        foreground_tolerance=12.0,
    )

    out = extract_artwork_from_rgb(rgb, mode="color", region=region, settings=cfg)
    rgba = _decode_png(out.rgba_png_bytes)
    mask = _decode_png(out.mask_png_bytes)

    assert rgba.shape == (300, 300, 4)
    assert mask.shape == (300, 300)
    assert out.confidence == "high"
    # Original RGB pixels must be untouched
    assert np.array_equal(rgba[..., :3], rgb)
    # Ring foreground kept
    assert rgba[100, 150, 3] == 255
    # Inner hole preserved transparent by default
    assert rgba[150, 150, 3] == 0
    # Outside crop box stays transparent (hoodie background never exported)
    assert rgba[10, 10, 3] == 0
    # Tiny dot preserved with default min_component_area=0
    assert rgba[92, 237, 3] == 255


def test_color_extraction_preserves_white_artwork_on_dark_hoodie() -> None:
    bg = (24, 24, 28)
    white = (255, 255, 255)
    img = Image.new("RGB", (240, 240), bg)
    draw = ImageDraw.Draw(img)
    draw.rectangle((70, 70, 170, 170), fill=white)
    rgb = np.asarray(img, dtype=np.uint8)

    region = ExtractionRegionSchema(crop_rect=CropRectSchema(x=40, y=40, width=160, height=160))
    cfg = ExtractionSettingsSchema(
        foreground_colors=[SampleColorSchema(r=255, g=255, b=255)],
        foreground_tolerance=15.0,
    )

    out = extract_artwork_from_rgb(rgb, mode="color", region=region, settings=cfg)
    rgba = _decode_png(out.rgba_png_bytes)

    assert rgba[120, 120, 3] == 255
    assert rgba[50, 50, 3] == 0
    assert tuple(rgba[120, 120, :3]) == white
    assert out.confidence == "high"


def test_multi_color_and_background_exclusion() -> None:
    bg = (40, 52, 70)
    yellow = (240, 200, 40)
    white = (250, 250, 248)
    exclude = (238, 198, 44)  # Very close to yellow, explicitly excluded

    img = Image.new("RGB", (240, 240), bg)
    draw = ImageDraw.Draw(img)
    draw.rectangle((40, 40, 100, 140), fill=yellow)
    draw.rectangle((120, 40, 180, 140), fill=white)
    draw.rectangle((60, 160, 160, 200), fill=exclude)
    rgb = np.asarray(img, dtype=np.uint8)

    region = ExtractionRegionSchema(crop_rect=CropRectSchema(x=20, y=20, width=200, height=200))
    cfg = ExtractionSettingsSchema(
        foreground_colors=[
            SampleColorSchema(r=240, g=200, b=40, tolerance=12.0),
            SampleColorSchema(r=250, g=250, b=248, tolerance=12.0),
        ],
        background_colors=[
            SampleColorSchema(r=238, g=198, b=44, tolerance=3.5),
        ],
    )

    out = extract_artwork_from_rgb(rgb, mode="color", region=region, settings=cfg)
    rgba = _decode_png(out.rgba_png_bytes)

    assert rgba[80, 70, 3] == 255
    assert rgba[80, 150, 3] == 255
    assert rgba[180, 100, 3] == 0
    assert rgba[30, 30, 3] == 0


def test_feathering_and_small_component_removal() -> None:
    rgb = _synthetic_hoodie_with_pink_ring_and_dot()
    region = ExtractionRegionSchema(crop_rect=CropRectSchema(x=60, y=60, width=200, height=200))
    cfg = ExtractionSettingsSchema(
        foreground_colors=[SampleColorSchema(r=232, g=100, b=150)],
        foreground_tolerance=12.0,
        min_component_area=100,  # Removes the 6x6 (36px) dot while keeping the ring
        feather_radius=1.5,
    )

    out = extract_artwork_from_rgb(rgb, mode="color", region=region, settings=cfg)
    rgba = _decode_png(out.rgba_png_bytes)
    alpha = rgba[..., 3]

    # Small dot removed by min_component_area
    assert alpha[92, 237] == 0
    # Ring center kept
    assert alpha[100, 150] >= 200
    # Feathering produces soft intermediate edge alpha pixels
    assert np.any((alpha > 0) & (alpha < 255))
    # Original RGB pixels remain untouched even with feathering
    assert np.array_equal(rgba[..., :3], rgb)


def test_grabcut_rectangle_and_polygon_with_strokes() -> None:
    bg = (30, 34, 42)
    fg = (235, 92, 130)
    img = Image.new("RGB", (260, 260), bg)
    draw = ImageDraw.Draw(img)
    draw.rectangle((70, 70, 190, 190), fill=fg)
    rgb = np.asarray(img, dtype=np.uint8)

    # Rectangle initialization
    rect_out = extract_artwork_from_rgb(
        rgb,
        mode="grabcut",
        region=ExtractionRegionSchema(crop_rect=CropRectSchema(x=45, y=45, width=170, height=170)),
        settings=ExtractionSettingsSchema(grabcut_iterations=4),
    )
    rect_rgba = _decode_png(rect_out.rgba_png_bytes)
    assert rect_rgba[130, 130, 3] == 255
    assert rect_rgba[50, 50, 3] == 0
    assert rect_rgba[10, 10, 3] == 0

    # Polygon initialization + definite FG and BG brush strokes
    poly = [
        Point2DSchema(x=40, y=40),
        Point2DSchema(x=220, y=40),
        Point2DSchema(x=220, y=220),
        Point2DSchema(x=40, y=220),
    ]
    stroke_out = extract_artwork_from_rgb(
        rgb,
        mode="grabcut",
        region=ExtractionRegionSchema(polygon=poly),
        settings=ExtractionSettingsSchema(
            grabcut_iterations=4,
            strokes=[
                BrushStrokeSchema(
                    label="fg",
                    radius=8,
                    points=[Point2DSchema(x=110, y=130), Point2DSchema(x=150, y=130)],
                ),
                BrushStrokeSchema(
                    label="bg",
                    radius=6,
                    points=[Point2DSchema(x=52, y=52), Point2DSchema(x=62, y=52)],
                ),
            ],
        ),
    )
    stroke_rgba = _decode_png(stroke_out.rgba_png_bytes)
    assert stroke_rgba[130, 130, 3] == 255
    assert stroke_rgba[55, 55, 3] == 0


def test_empty_and_high_coverage_warnings_and_missing_sample_error() -> None:
    rgb = _synthetic_hoodie_with_pink_ring_and_dot()
    region = ExtractionRegionSchema(crop_rect=CropRectSchema(x=0, y=0, width=50, height=50))

    # Missing foreground colors raises clear input error
    with pytest.raises(ExtractionInputError):
        extract_artwork_from_rgb(
            rgb,
            mode="color",
            region=region,
            settings=ExtractionSettingsSchema(),
        )

    # Sample nonexistent green -> empty warning
    empty_out = extract_artwork_from_rgb(
        rgb,
        mode="color",
        region=region,
        settings=ExtractionSettingsSchema(
            foreground_colors=[SampleColorSchema(r=0, g=255, b=0)],
            foreground_tolerance=8.0,
        ),
    )
    assert empty_out.confidence == "empty"
    assert empty_out.foreground_pixels == 0
    assert any("No artwork pixels" in msg for msg in empty_out.warnings)

    # Sample hoodie background inside empty corner -> >92% uncertain warning
    bg_out = extract_artwork_from_rgb(
        rgb,
        mode="color",
        region=region,
        settings=ExtractionSettingsSchema(
            foreground_colors=[SampleColorSchema(r=28, g=30, b=34)],
            foreground_tolerance=10.0,
        ),
    )
    assert bg_out.confidence == "uncertain"
    assert any("92%" in msg for msg in bg_out.warnings)


def test_post_extract_endpoint_returns_real_png_and_mask(tmp_path: Path) -> None:
    cfg = Settings(upload_dir=tmp_path / "uploads")
    client = TestClient(create_app(cfg))
    session_resp = client.post("/session")
    assert session_resp.status_code == 201
    client.headers.update({"X-Session-Token": session_resp.json()["session_token"]})

    rgb = _synthetic_hoodie_with_pink_ring_and_dot()
    upload_resp = client.post(
        "/uploads",
        files={"file": ("hoodie.png", _encode_png(rgb), "image/png")},
    )
    assert upload_resp.status_code == 201
    image_id = upload_resp.json()["image_id"]

    extract_resp = client.post(
        "/extract",
        json={
            "image_id": image_id,
            "mode": "color",
            "region": {
                "crop_rect": {"x": 60, "y": 60, "width": 200, "height": 200},
            },
            "settings": {
                "foreground_colors": [{"r": 232, "g": 100, "b": 150}],
                "foreground_tolerance": 12.0,
            },
        },
    )
    assert extract_resp.status_code == 200
    body = extract_resp.json()
    assert body["width"] == 300
    assert body["height"] == 300
    assert body["confidence"] == "high"
    assert body["stats"]["foreground_pixels"] > 0

    preview_resp = client.get(body["preview_url"])
    assert preview_resp.status_code == 200
    assert preview_resp.headers["content-type"] == "image/png"
    assert preview_resp.headers["x-content-type-options"] == "nosniff"
    preview_rgba = _decode_png(preview_resp.content)
    assert preview_rgba.shape == (300, 300, 4)
    assert preview_rgba[100, 150, 3] == 255
    assert preview_rgba[10, 10, 3] == 0

    mask_resp = client.get(body["mask_url"])
    assert mask_resp.status_code == 200
    assert mask_resp.headers["content-type"] == "image/png"
    mask_arr = _decode_png(mask_resp.content)
    assert mask_arr.shape == (300, 300)
    assert mask_arr[100, 150] == 255
    assert mask_arr[10, 10] == 0


def test_solid_background_full_resolution_grabcut_and_cleanup(tmp_path: Path) -> None:
    """High-res synthetic artwork on solid background via GrabCut + session isolation + cleanup."""
    cfg = Settings(upload_dir=tmp_path / "uploads")
    client = TestClient(create_app(cfg))

    session_a = client.post("/session")
    assert session_a.status_code == 201
    headers_a = {"X-Session-Token": session_a.json()["session_token"]}

    session_b = client.post("/session")
    assert session_b.status_code == 201
    headers_b = {"X-Session-Token": session_b.json()["session_token"]}

    # 1200 x 900 solid charcoal background with crisp white + pink geometric emblem
    bg = (26, 28, 34)
    img = Image.new("RGB", (1200, 900), bg)
    draw = ImageDraw.Draw(img)
    draw.rectangle((360, 180, 840, 680), fill=(248, 248, 246))
    draw.ellipse((460, 280, 740, 560), fill=(232, 100, 150))
    draw.ellipse((550, 370, 650, 470), fill=bg)
    raw_png = _encode_png(np.asarray(img, dtype=np.uint8))

    up = client.post(
        "/uploads",
        files={"file": ("solid-bg-hoodie.png", raw_png, "image/png")},
        headers=headers_a,
    )
    assert up.status_code == 201
    image_id = up.json()["image_id"]

    # GrabCut with crop rect + explicit FG & BG strokes at full 1200x900 coordinates
    gc_resp = client.post(
        "/extract",
        json={
            "image_id": image_id,
            "mode": "grabcut",
            "region": {"crop_rect": {"x": 300, "y": 130, "width": 600, "height": 610}},
            "settings": {
                "grabcut_iterations": 4,
                "strokes": [
                    {
                        "label": "fg",
                        "radius": 18,
                        "points": [{"x": 420, "y": 240}, {"x": 780, "y": 240}],
                    },
                    {
                        "label": "bg",
                        "radius": 18,
                        "points": [{"x": 600, "y": 420}],
                    },
                ],
            },
        },
        headers=headers_a,
    )
    assert gc_resp.status_code == 200
    body = gc_resp.json()
    assert body["width"] == 1200
    assert body["height"] == 900
    assert body["confidence"] == "high"

    # Visitor B must be denied access to Visitor A's preview & mask PNGs
    assert client.get(body["preview_url"], headers=headers_b).status_code == 404
    assert client.get(body["mask_url"], headers=headers_b).status_code == 404

    # Visitor A receives untouched full-resolution RGBA PNG
    preview_resp = client.get(body["preview_url"], headers=headers_a)
    assert preview_resp.status_code == 200
    rgba = _decode_png(preview_resp.content)
    assert rgba.shape == (900, 1200, 4)
    assert rgba[240, 600, 3] == 255  # White emblem preserved
    assert rgba[320, 600, 3] == 255  # Pink inner ring preserved
    assert rgba[420, 600, 3] == 0  # Center cutout excluded
    assert rgba[20, 20, 3] == 0  # Solid background excluded

    # Deleting the upload immediately removes linked extraction preview & mask
    del_resp = client.delete(f"/uploads/{image_id}", headers=headers_a)
    assert del_resp.status_code == 200
    assert client.get(body["preview_url"], headers=headers_a).status_code == 404
    assert client.get(body["mask_url"], headers=headers_a).status_code == 404

