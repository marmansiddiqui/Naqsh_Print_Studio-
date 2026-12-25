"""Synthetic tests for OpenCV mask refinement, perspective correction, transform, and tight crop."""

from __future__ import annotations

import io

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.main import app
from app.refinement import (
    RefinementInputError,
    apply_mask_edit_strokes,
    apply_perspective_warp,
    apply_tight_crop,
    apply_transform,
    refine_artwork_from_arrays,
    validate_perspective_quad,
)
from app.schemas import (
    MaskEditStrokeSchema,
    PerspectiveConfigSchema,
    Point2DSchema,
    TightCropConfigSchema,
    TransformConfigSchema,
)

client = TestClient(app)
client.headers.update({"X-Session-Token": client.post("/session").json()["session_token"]})


def _decode_rgba(png_bytes: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(png_bytes)) as img:
        return np.asarray(img.convert("RGBA"), dtype=np.uint8)


def _decode_gray(png_bytes: bytes) -> np.ndarray:
    with Image.open(io.BytesIO(png_bytes)) as img:
        return np.asarray(img.convert("L"), dtype=np.uint8)


def _encode_png(rgb: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgb, mode="RGB").save(buf, format="PNG")
    return buf.getvalue()


def test_mask_edit_strokes_erase_and_restore_preserve_source_rgb() -> None:
    rgb = np.full((120, 120, 3), (30, 40, 50), dtype=np.uint8)
    rgb[30:90, 30:90] = (230, 90, 140)
    base_mask = np.zeros((120, 120), dtype=np.uint8)
    base_mask[30:90, 30:90] = 255

    strokes = [
        MaskEditStrokeSchema(
            mode="erase",
            radius=6,
            points=[Point2DSchema(x=50, y=50), Point2DSchema(x=70, y=50)],
        ),
        MaskEditStrokeSchema(
            mode="restore",
            radius=5,
            points=[Point2DSchema(x=15, y=15)],
        ),
    ]

    edited = apply_mask_edit_strokes(base_mask, strokes)
    assert edited[50, 60] == 0
    assert edited[15, 15] == 255
    assert base_mask[50, 60] == 255  # original base mask untouched

    out = refine_artwork_from_arrays(
        full_rgb=rgb,
        base_mask=base_mask,
        mask_edits=strokes,
        perspective=PerspectiveConfigSchema(enabled=False),
        transform=TransformConfigSchema(),
        tight_crop=TightCropConfigSchema(enabled=False),
    )
    rgba = _decode_rgba(out.rgba_png_bytes)
    assert tuple(rgba[15, 15]) == (30, 40, 50, 255)
    assert rgba[50, 60, 3] == 0
    # Original RGB values are preserved beneath erased alpha too
    assert tuple(rgba[50, 60, :3]) == (230, 90, 140)


def test_perspective_warp_straightens_trapezoid_with_aligned_alpha() -> None:
    w, h = 240, 200
    rgb = np.zeros((h, w, 3), dtype=np.uint8)
    alpha = np.zeros((h, w), dtype=np.uint8)

    # Skewed trapezoid (perspective tilt)
    quad = np.array([[60, 30], [180, 30], [210, 170], [30, 170]], dtype=np.int32)
    cv2.fillPoly(rgb, [quad], (240, 240, 240))
    cv2.fillPoly(alpha, [quad], 255)

    corners = [Point2DSchema(x=float(x), y=float(y)) for x, y in quad]
    warped_rgb, warped_alpha = apply_perspective_warp(rgb, alpha, corners)

    assert warped_rgb.shape[:2] == warped_alpha.shape
    assert warped_alpha.shape[0] > 100
    assert warped_alpha.shape[1] > 100

    # Center and near-corner pixels should now be opaque white inside the straightened frame
    wh, ww = warped_alpha.shape
    assert warped_alpha[wh // 2, ww // 2] > 240
    assert warped_alpha[8, 8] > 200
    assert warped_alpha[8, ww - 9] > 200
    assert warped_alpha[wh - 9, 8] > 200
    assert warped_alpha[wh - 9, ww - 9] > 200
    assert warped_rgb[wh // 2, ww // 2, 0] > 230


@pytest.mark.parametrize(
    "bad_corners",
    [
        # Too few points
        [Point2DSchema(x=10, y=10), Point2DSchema(x=100, y=10), Point2DSchema(x=100, y=100)],
        # Collapsed / duplicate corner
        [
            Point2DSchema(x=20, y=20),
            Point2DSchema(x=22, y=22),
            Point2DSchema(x=120, y=120),
            Point2DSchema(x=20, y=120),
        ],
        # Twisted / self-intersecting bowtie quad
        [
            Point2DSchema(x=20, y=20),
            Point2DSchema(x=160, y=160),
            Point2DSchema(x=160, y=20),
            Point2DSchema(x=20, y=160),
        ],
        # Concave dart quad
        [
            Point2DSchema(x=20, y=20),
            Point2DSchema(x=180, y=20),
            Point2DSchema(x=90, y=60),
            Point2DSchema(x=20, y=180),
        ],
        # Collinear / zero-area line
        [
            Point2DSchema(x=10, y=50),
            Point2DSchema(x=60, y=50),
            Point2DSchema(x=110, y=50),
            Point2DSchema(x=160, y=50),
        ],
    ],
)
def test_validate_perspective_quad_rejects_invalid_shapes(
    bad_corners: list[Point2DSchema],
) -> None:
    with pytest.raises(RefinementInputError):
        validate_perspective_quad(bad_corners, 200, 200)


def test_apply_transform_rotates_and_flips_rgb_and_alpha_identically() -> None:
    rgb = np.zeros((40, 60, 3), dtype=np.uint8)
    alpha = np.zeros((40, 60), dtype=np.uint8)

    # Mark unique top-left pixel block
    rgb[2:8, 2:10] = (12, 220, 140)
    alpha[2:8, 2:10] = 255

    r90_rgb, r90_alpha = apply_transform(rgb, alpha, TransformConfigSchema(rotation=90))
    assert r90_rgb.shape == (60, 40, 3)
    assert r90_alpha.shape == (60, 40)
    # Top-left moves to top-right after 90° CW rotation
    assert r90_alpha[5, 34] == 255
    assert tuple(r90_rgb[5, 34]) == (12, 220, 140)

    r180_rgb, r180_alpha = apply_transform(rgb, alpha, TransformConfigSchema(rotation=180))
    assert r180_alpha[35, 53] == 255
    assert tuple(r180_rgb[35, 53]) == (12, 220, 140)

    r270_rgb, r270_alpha = apply_transform(rgb, alpha, TransformConfigSchema(rotation=270))
    assert r270_rgb.shape == (60, 40, 3)
    assert r270_alpha[54, 5] == 255

    fh_rgb, fh_alpha = apply_transform(
        rgb, alpha, TransformConfigSchema(flip_horizontal=True, flip_vertical=True)
    )
    assert fh_alpha[35, 53] == 255
    assert tuple(fh_rgb[35, 53]) == (12, 220, 140)


def test_tight_crop_with_padding_and_empty_mask_handling() -> None:
    rgb = np.zeros((100, 120, 3), dtype=np.uint8)
    alpha = np.zeros((100, 120), dtype=np.uint8)
    rgb[30:50, 40:80] = (255, 100, 150)
    alpha[30:50, 40:80] = 255

    c_rgb, c_alpha, bbox0 = apply_tight_crop(rgb, alpha, padding_px=0)
    assert (bbox0.x, bbox0.y, bbox0.width, bbox0.height) == (40, 30, 40, 20)
    assert c_rgb.shape == (20, 40, 3)
    assert c_alpha.shape == (20, 40)

    _, _, bbox12 = apply_tight_crop(rgb, alpha, padding_px=12)
    assert (bbox12.x, bbox12.y, bbox12.width, bbox12.height) == (28, 18, 64, 44)

    empty_alpha = np.zeros((100, 120), dtype=np.uint8)
    with pytest.raises(RefinementInputError):
        apply_tight_crop(rgb, empty_alpha, padding_px=8)

    # Without tight crop, empty mask succeeds with honest warning
    empty_out = refine_artwork_from_arrays(
        full_rgb=rgb,
        base_mask=empty_alpha,
        mask_edits=[],
        perspective=PerspectiveConfigSchema(enabled=False),
        transform=TransformConfigSchema(),
        tight_crop=TightCropConfigSchema(enabled=False),
    )
    assert empty_out.is_empty is True
    assert empty_out.foreground_pixels == 0
    assert any("empty" in w.lower() for w in empty_out.warnings)


def test_http_refine_endpoint_end_to_end_and_invalid_corners_422() -> None:
    img = np.full((180, 220, 3), (32, 34, 40), dtype=np.uint8)
    quad = np.array([[50, 30], [170, 30], [195, 150], [25, 150]], dtype=np.int32)
    cv2.fillPoly(img, [quad], (240, 240, 240))

    upload_resp = client.post(
        "/uploads",
        files={"file": ("hoodie.png", _encode_png(img), "image/png")},
    )
    assert upload_resp.status_code == 201
    image_id = upload_resp.json()["image_id"]

    extract_resp = client.post(
        "/extract",
        json={
            "image_id": image_id,
            "mode": "color",
            "region": {"crop_rect": None, "polygon": None},
            "settings": {
                "foreground_colors": [{"r": 240, "g": 240, "b": 240}],
                "foreground_tolerance": 20,
                "background_colors": [],
                "background_tolerance": 16,
                "feather_radius": 0,
                "min_component_area": 0,
                "morph_operation": "none",
                "morph_kernel_size": 3,
                "fill_holes_max_area": 0,
            },
        },
    )
    assert extract_resp.status_code == 200
    base_extraction_id = extract_resp.json()["extraction_id"]

    # Invalid twisted corners return HTTP 422
    bad_resp = client.post(
        "/refine",
        json={
            "image_id": image_id,
            "extraction_id": base_extraction_id,
            "mask_edits": [],
            "perspective": {
                "enabled": True,
                "corners": [
                    {"x": 20, "y": 20},
                    {"x": 180, "y": 160},
                    {"x": 180, "y": 20},
                    {"x": 20, "y": 160},
                ],
            },
            "transform": {"rotation": 0, "flip_horizontal": False, "flip_vertical": False},
            "tight_crop": {"enabled": False, "padding_px": 0},
        },
    )
    assert bad_resp.status_code == 422

    # Valid full pipeline: erase dot + perspective warp + rotate 90 + flip H + tight crop
    refine_resp = client.post(
        "/refine",
        json={
            "image_id": image_id,
            "extraction_id": base_extraction_id,
            "mask_edits": [
                {
                    "mode": "erase",
                    "radius": 6,
                    "points": [{"x": 110, "y": 90}],
                }
            ],
            "perspective": {
                "enabled": True,
                "corners": [
                    {"x": 50, "y": 30},
                    {"x": 170, "y": 30},
                    {"x": 195, "y": 150},
                    {"x": 25, "y": 150},
                ],
            },
            "transform": {"rotation": 90, "flip_horizontal": True, "flip_vertical": False},
            "tight_crop": {"enabled": True, "padding_px": 8},
        },
    )
    assert refine_resp.status_code == 200
    body = refine_resp.json()
    assert body["is_empty"] is False
    assert body["foreground_pixels"] > 5000
    assert body["width"] > 0 and body["height"] > 0
    assert any("fabric folds" in w.lower() for w in body["warnings"])

    preview_resp = client.get(body["preview_url"])
    assert preview_resp.status_code == 200
    assert preview_resp.headers.get("x-content-type-options") == "nosniff"
    mask_resp = client.get(body["mask_url"])
    assert mask_resp.status_code == 200
    assert mask_resp.headers.get("x-content-type-options") == "nosniff"

    rgba = _decode_rgba(preview_resp.content)
    mask = _decode_gray(mask_resp.content)
    assert rgba.shape[:2] == mask.shape
    assert rgba.shape[:2] == (body["height"], body["width"])

    # Clean up temporary upload
    client.delete(f"/uploads/{image_id}")
