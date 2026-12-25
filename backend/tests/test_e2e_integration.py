"""End-to-end integration test covering the complete NAQSH Print Studio workflow.

Exercises:
1. CORS origin restrictions (configured origin allowed, arbitrary origin rejected).
2. Path traversal rejection on upload, extraction, and export routes.
3. Synthetic hoodie photo upload (tilted white trapezoid artwork + hole + speck).
4. Original pixel fetch with nosniff security header.
5. Color Lab extraction (white foreground, crop region, dark background exclusion)
   AND GrabCut extraction (rect + FG/BG brush strokes).
6. Refinement pipeline: mask erase + restore strokes, 4-corner perspective warp,
   rotate 90 degrees / flip horizontal, and tight crop with padding.
7. Print PNG export at 12 x 16 in @ 300 PPI (3600 x 4800 RGBA PNG) with padding,
   alignment, trimming, and pHYs metadata check.
8. Download route headers, exact canvas dimensions, transparent corners, opaque
   artwork pixels, DPI metadata, and empty-mask HTTP 422 rejection.
9. Immediate deletion of upload and linked extraction artifacts.
"""

from __future__ import annotations

import io
from pathlib import Path

import cv2
import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.main import create_app


def _make_client(tmp_path: Path) -> TestClient:
    cfg = Settings(
        upload_dir=tmp_path / "uploads",
        allowed_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    )
    client = TestClient(create_app(cfg))
    session_resp = client.post("/session")
    assert session_resp.status_code == 201
    client.headers.update({"X-Session-Token": session_resp.json()["session_token"]})
    return client


def _make_synthetic_hoodie_png() -> tuple[bytes, np.ndarray]:
    """Create a 480x480 charcoal hoodie photo with a tilted white artwork quad, hole, and speck."""
    h, w = 480, 480
    canvas = np.full((h, w, 3), (38, 42, 48), dtype=np.uint8)

    # Tilted white trapezoid graphic
    quad = np.array(
        [[140, 120], [340, 105], [365, 345], [115, 360]],
        dtype=np.int32,
    )
    cv2.fillConvexPoly(canvas, quad, (246, 246, 244))

    # Intentional cutout hole showing dark hoodie fabric
    cv2.circle(canvas, (240, 235), 28, (38, 42, 48), thickness=-1)

    # Stray speck outside the main artwork inside crop area
    cv2.rectangle(canvas, (88, 92), (96, 100), (246, 246, 244), thickness=-1)

    buf = io.BytesIO()
    Image.fromarray(canvas, mode="RGB").save(buf, format="PNG")
    return buf.getvalue(), quad


def test_cors_and_path_traversal_guards(tmp_path: Path) -> None:
    client = _make_client(tmp_path)

    # Allowed origin receives matching CORS header
    allowed_resp = client.options(
        "/health",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert allowed_resp.headers.get("access-control-allow-origin") == "http://localhost:3000"
    assert allowed_resp.headers.get("access-control-allow-credentials") != "true"

    # Untrusted origin is NOT reflected or wildcarded
    blocked_resp = client.options(
        "/health",
        headers={
            "Origin": "https://untrusted.example",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert blocked_resp.headers.get("access-control-allow-origin") is None

    # Path traversal and invalid IDs rejected
    for bad_id in ("../../etc/passwd", "not-a-valid-id", "a" * 31):
        assert client.get(f"/uploads/{bad_id}").status_code in (400, 404)
        assert client.get(f"/extractions/{bad_id}/preview").status_code in (400, 404)
        assert client.get(f"/exports/{bad_id}/download").status_code in (400, 404)


def test_full_end_to_end_print_workflow(tmp_path: Path) -> None:
    client = _make_client(tmp_path)
    png_bytes, quad = _make_synthetic_hoodie_png()

    # 1. Upload
    upload_resp = client.post(
        "/uploads",
        files={"file": ("customer-hoodie.png", png_bytes, "image/png")},
    )
    assert upload_resp.status_code == 201
    upload_data = upload_resp.json()
    image_id = upload_data["image_id"]
    assert len(image_id) == 32
    assert upload_data["width"] == 480
    assert upload_data["height"] == 480
    assert upload_data["image_url"] == f"/uploads/{image_id}/original"

    # 2. Fetch original source pixels with nosniff header
    orig_resp = client.get(upload_data["image_url"])
    assert orig_resp.status_code == 200
    assert orig_resp.headers.get("x-content-type-options") == "nosniff"
    assert orig_resp.content == png_bytes

    # 3a. Color Lab extraction (white foreground, dark background exclusion)
    color_extract_resp = client.post(
        "/extract",
        json={
            "image_id": image_id,
            "mode": "color",
            "region": {
                "crop_rect": {"x": 70, "y": 70, "width": 340, "height": 330},
                "polygon": None,
            },
            "settings": {
                "foreground_colors": [{"r": 246, "g": 246, "b": 244}],
                "foreground_tolerance": 22.0,
                "background_colors": [{"r": 38, "g": 42, "b": 48}],
                "background_tolerance": 16.0,
                "grabcut_iterations": 5,
                "strokes": [],
                "feather_radius": 0.0,
                "min_component_area": 0,
                "morph_operation": "none",
                "morph_kernel_size": 3,
                "fill_holes_max_area": 0,
            },
        },
    )
    assert color_extract_resp.status_code == 200
    ext_data = color_extract_resp.json()
    extraction_id = ext_data["extraction_id"]
    assert ext_data["stats"]["foreground_pixels"] > 20_000
    assert ext_data["stats"]["result_bbox"] is not None

    # Preview & mask PNGs are readable and preserve intentional hole
    ext_preview_resp = client.get(ext_data["preview_url"])
    assert ext_preview_resp.status_code == 200
    assert ext_preview_resp.headers.get("x-content-type-options") == "nosniff"
    ext_rgba = np.array(Image.open(io.BytesIO(ext_preview_resp.content)).convert("RGBA"))
    assert ext_rgba.shape == (480, 480, 4)
    # Corner (hoodie fabric) is transparent; quad top region is opaque; center hole is transparent
    assert ext_rgba[10, 10, 3] == 0
    assert ext_rgba[160, 240, 3] == 255
    assert ext_rgba[235, 240, 3] == 0

    # 3b. GrabCut extraction with rectangle + FG/BG strokes
    gc_resp = client.post(
        "/extract",
        json={
            "image_id": image_id,
            "mode": "grabcut",
            "region": {
                "crop_rect": {"x": 100, "y": 90, "width": 290, "height": 290},
                "polygon": None,
            },
            "settings": {
                "grabcut_iterations": 3,
                "strokes": [
                    {
                        "label": "fg",
                        "radius": 12,
                        "points": [{"x": 180, "y": 170}, {"x": 300, "y": 170}],
                    },
                    {
                        "label": "bg",
                        "radius": 10,
                        "points": [{"x": 240, "y": 235}],
                    },
                ],
                "feather_radius": 0.0,
                "min_component_area": 0,
                "morph_operation": "none",
                "morph_kernel_size": 3,
                "fill_holes_max_area": 0,
            },
        },
    )
    assert gc_resp.status_code == 200
    assert gc_resp.json()["stats"]["foreground_pixels"] > 15_000

    # 4. Refinement: erase stray speck, restore pixel, perspective warp, rotate/flip, tight crop
    refine_resp = client.post(
        "/refine",
        json={
            "image_id": image_id,
            "extraction_id": extraction_id,
            "mask_edits": [
                {
                    "mode": "erase",
                    "radius": 14,
                    "points": [{"x": 92, "y": 96}],
                },
                {
                    "mode": "restore",
                    "radius": 8,
                    "points": [{"x": 240, "y": 160}],
                },
            ],
            "perspective": {
                "enabled": True,
                "corners": [{"x": float(p[0]), "y": float(p[1])} for p in quad],
            },
            "transform": {
                "rotation": 90,
                "flip_horizontal": True,
                "flip_vertical": False,
            },
            "tight_crop": {
                "enabled": True,
                "padding_px": 12,
            },
        },
    )
    assert refine_resp.status_code == 200
    ref_data = refine_resp.json()
    refinement_id = ref_data["refinement_id"]
    assert ref_data["is_empty"] is False
    assert ref_data["foreground_pixels"] > 10_000
    assert ref_data["width"] > 0
    assert ref_data["height"] > 0

    # 5. Export lossless RGBA PNG at 12 x 16 in @ 300 PPI (3600 x 4800)
    export_resp = client.post(
        "/export",
        json={
            "artifact_id": refinement_id,
            "unit": "in",
            "width": 12,
            "height": 16,
            "ppi": 300,
            "padding_px": 80,
            "align_x": "center",
            "align_y": "top",
            "allow_upscale": True,
            "trim_transparent": True,
        },
    )
    assert export_resp.status_code == 200
    exp_data = export_resp.json()
    export_id = exp_data["export_id"]
    assert exp_data["width_px"] == 3600
    assert exp_data["height_px"] == 4800
    assert exp_data["ppi"] == 300
    assert exp_data["has_transparency"] is True
    assert exp_data["upscaled"] is True
    assert exp_data["interpolated"] is True
    assert any("interpolat" in w.lower() or "small" in w.lower() for w in exp_data["warnings"])

    # 6. Download final PNG and verify headers, exact size, alpha & DPI metadata
    dl_resp = client.get(exp_data["download_url"])
    assert dl_resp.status_code == 200
    assert dl_resp.headers.get("content-type") == "image/png"
    assert dl_resp.headers.get("x-content-type-options") == "nosniff"
    disposition = dl_resp.headers.get("content-disposition", "")
    assert f"naqsh-print-{export_id[:8]}.png" in disposition

    with Image.open(io.BytesIO(dl_resp.content)) as exported_img:
        assert exported_img.format == "PNG"
        assert exported_img.mode == "RGBA"
        assert exported_img.size == (3600, 4800)
        dpi = exported_img.info.get("dpi")
        assert dpi is not None
        assert abs(float(dpi[0]) - 300.0) < 1.5
        assert abs(float(dpi[1]) - 300.0) < 1.5
        arr = np.array(exported_img)
        assert tuple(arr[0, 0].tolist()) == (0, 0, 0, 0)
        assert tuple(arr[4799, 3599].tolist()) == (0, 0, 0, 0)
        assert int((arr[:, :, 3] > 200).sum()) > 1_000_000

    # 7. Empty mask export is rejected with HTTP 422
    empty_refine = client.post(
        "/refine",
        json={
            "image_id": image_id,
            "extraction_id": extraction_id,
            "mask_edits": [
                {
                    "mode": "erase",
                    "radius": 280,
                    "points": [{"x": 240, "y": 240}],
                }
            ],
            "perspective": {"enabled": False, "corners": None},
            "transform": {"rotation": 0, "flip_horizontal": False, "flip_vertical": False},
            "tight_crop": {"enabled": False, "padding_px": 0},
        },
    )
    assert empty_refine.status_code == 200
    assert empty_refine.json()["is_empty"] is True
    empty_export = client.post(
        "/export",
        json={
            "artifact_id": empty_refine.json()["refinement_id"],
            "unit": "px",
            "width": 1000,
            "height": 1000,
            "ppi": 300,
        },
    )
    assert empty_export.status_code == 422

    # 8. Delete upload removes upload AND linked extraction artifacts immediately
    delete_resp = client.delete(f"/uploads/{image_id}")
    assert delete_resp.status_code == 200
    assert delete_resp.json()["deleted"] is True
    assert client.get(f"/uploads/{image_id}").status_code == 404
    assert client.get(f"/extractions/{extraction_id}/preview").status_code == 404
    assert client.get(f"/extractions/{refinement_id}/preview").status_code == 404
