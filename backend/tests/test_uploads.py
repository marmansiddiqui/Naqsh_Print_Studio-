"""Tests for validated multipart image uploads, temp storage, and cleanup."""

from __future__ import annotations

import io
import json
import re
import time
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.main import create_app


def _make_image_bytes(
    fmt: str,
    size: tuple[int, int] = (240, 320),
    mode: str = "RGB",
    color: tuple[int, ...] = (210, 90, 140),
) -> bytes:
    buf = io.BytesIO()
    img = Image.new(mode, size, color)
    img.save(buf, format=fmt)
    return buf.getvalue()


def _build_client(tmp_path: Path, ttl_seconds: int = 3600) -> tuple[TestClient, Path]:
    upload_dir = tmp_path / "uploads"
    cfg = Settings(upload_dir=upload_dir, upload_ttl_seconds=ttl_seconds)
    client = TestClient(create_app(cfg))
    session_resp = client.post("/session")
    assert session_resp.status_code == 201
    client.headers.update({"X-Session-Token": session_resp.json()["session_token"]})
    return client, upload_dir


def test_upload_png_with_alpha_preserves_dimensions_and_uses_generated_id(tmp_path: Path) -> None:
    client, upload_dir = _build_client(tmp_path)
    png_bytes = _make_image_bytes("PNG", size=(512, 640), mode="RGBA", color=(232, 121, 160, 0))

    response = client.post(
        "/uploads",
        files={"file": ("../../evil name.png", png_bytes, "image/png")},
    )
    assert response.status_code == 201
    body = response.json()

    assert re.fullmatch(r"[a-f0-9]{32}", body["image_id"])
    assert body["format"] == "png"
    assert body["mime_type"] == "image/png"
    assert body["width"] == 512
    assert body["height"] == 640
    assert body["has_alpha"] is True
    assert body["size_bytes"] == len(png_bytes)
    assert "evil" not in body["image_url"]

    # Stored strictly using generated ID inside upload_dir
    stored_files = {p.name for p in upload_dir.iterdir()}
    assert stored_files == {f"{body['image_id']}.png", f"{body['image_id']}.json"}

    original = client.get(body["image_url"])
    assert original.status_code == 200
    assert original.content == png_bytes
    assert original.headers["x-content-type-options"] == "nosniff"


def test_upload_jpeg_and_webp_succeed(tmp_path: Path) -> None:
    client, _ = _build_client(tmp_path)

    for fmt, mime, expected_ext in (
        ("JPEG", "image/jpeg", "jpg"),
        ("WEBP", "image/webp", "webp"),
    ):
        payload = _make_image_bytes(fmt, size=(300, 200))
        response = client.post(
            "/uploads",
            files={"file": (f"sample.{expected_ext}", payload, mime)},
        )
        assert response.status_code == 201
        body = response.json()
        assert body["format"] == expected_ext
        assert body["width"] == 300
        assert body["height"] == 200
        assert body["has_alpha"] is False


def test_rejects_spoofed_and_unsupported_files(tmp_path: Path) -> None:
    client, _ = _build_client(tmp_path)

    # Plain text masquerading as JPEG
    fake_jpg = client.post(
        "/uploads",
        files={"file": ("hoodie.jpg", b"not actually a jpeg image", "image/jpeg")},
    )
    assert fake_jpg.status_code == 400

    # Unsupported GIF format
    gif_bytes = _make_image_bytes("GIF", size=(64, 64), mode="P", color=(0,))
    gif_resp = client.post(
        "/uploads",
        files={"file": ("anim.gif", gif_bytes, "image/gif")},
    )
    assert gif_resp.status_code == 415

    # Too-small image dimensions
    tiny_png = _make_image_bytes("PNG", size=(8, 8))
    tiny_resp = client.post(
        "/uploads",
        files={"file": ("tiny.png", tiny_png, "image/png")},
    )
    assert tiny_resp.status_code == 400


def test_rejects_oversized_upload(tmp_path: Path) -> None:
    client, _ = _build_client(tmp_path)
    oversized = b"\x00" * (25 * 1024 * 1024 + 1)
    response = client.post(
        "/uploads",
        files={"file": ("huge.png", oversized, "image/png")},
    )
    assert response.status_code == 413


def test_invalid_id_and_delete_and_expired_cleanup(tmp_path: Path) -> None:
    client, upload_dir = _build_client(tmp_path)

    # Path traversal attempt rejected cleanly
    bad_get = client.get("/uploads/not-a-valid-id")
    assert bad_get.status_code == 400

    # Upload then delete
    png_bytes = _make_image_bytes("PNG", size=(120, 120))
    created = client.post(
        "/uploads",
        files={"file": ("hoodie.png", png_bytes, "image/png")},
    ).json()
    image_id = created["image_id"]

    deleted = client.delete(f"/uploads/{image_id}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    assert client.get(f"/uploads/{image_id}").status_code == 404

    # Expired upload is swept by cleanup
    created2 = client.post(
        "/uploads",
        files={"file": ("hoodie2.png", png_bytes, "image/png")},
    ).json()
    id2 = created2["image_id"]
    meta_path = upload_dir / f"{id2}.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    meta["expires_at_epoch"] = time.time() - 5
    meta_path.write_text(json.dumps(meta), encoding="utf-8")

    cleanup = client.post("/uploads/cleanup")
    assert cleanup.status_code == 200
    assert cleanup.json()["deleted_count"] == 1
    assert not meta_path.exists()
    assert not (upload_dir / f"{id2}.png").exists()
