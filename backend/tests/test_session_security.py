"""Security tests for anonymous session isolation, rate limits, quotas, and cleanup."""

from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

from app.config import Settings
from app.main import create_app


def _make_png(color: tuple[int, int, int] = (240, 240, 240)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(buf, format="PNG")
    return buf.getvalue()


def _new_session_headers(client: TestClient) -> tuple[str, dict[str, str]]:
    resp = client.post("/session")
    assert resp.status_code == 201
    token = resp.json()["session_token"]
    return token, {"X-Session-Token": token}


def test_protected_routes_require_valid_session_token(tmp_path: Path) -> None:
    cfg = Settings(upload_dir=tmp_path / "uploads")
    client = TestClient(create_app(cfg))
    png = _make_png()

    # Missing token rejected with 401
    assert client.post("/uploads", files={"file": ("a.png", png, "image/png")}).status_code == 401
    assert client.get("/uploads/" + "a" * 32).status_code == 401
    assert client.delete("/session").status_code == 401

    # Tampered token rejected with 401
    bad_headers = {"X-Session-Token": "0" * 32 + ".9999999999." + "f" * 64}
    assert (
        client.post(
            "/uploads",
            files={"file": ("a.png", png, "image/png")},
            headers=bad_headers,
        ).status_code
        == 401
    )


def test_cross_visitor_isolation_and_hashed_token_storage(tmp_path: Path) -> None:
    upload_dir = tmp_path / "uploads"
    cfg = Settings(upload_dir=upload_dir)
    client = TestClient(create_app(cfg))

    token_a, headers_a = _new_session_headers(client)
    _token_b, headers_b = _new_session_headers(client)

    upload_resp = client.post(
        "/uploads",
        files={"file": ("hoodie.png", _make_png(), "image/png")},
        headers=headers_a,
    )
    assert upload_resp.status_code == 201
    image_id = upload_resp.json()["image_id"]

    # Raw token is never written to metadata JSON; only SHA-256 digest is stored.
    meta_raw = (upload_dir / f"{image_id}.json").read_text(encoding="utf-8")
    assert token_a not in meta_raw
    meta = json.loads(meta_raw)
    assert meta["owner_session_hash"] == hashlib.sha256(token_a.encode("utf-8")).hexdigest()

    # Visitor B cannot read, download, extract, or delete Visitor A's image.
    assert client.get(f"/uploads/{image_id}", headers=headers_b).status_code == 404
    assert client.get(f"/uploads/{image_id}/original", headers=headers_b).status_code == 404
    assert client.delete(f"/uploads/{image_id}", headers=headers_b).status_code == 404
    assert (
        client.post(
            "/extract",
            json={
                "image_id": image_id,
                "mode": "color",
                "settings": {"foreground_colors": [{"r": 240, "g": 240, "b": 240}]},
            },
            headers=headers_b,
        ).status_code
        == 404
    )

    # Visitor A can still access and delete their own image.
    assert client.get(f"/uploads/{image_id}", headers=headers_a).status_code == 200
    assert client.delete("/session", headers=headers_a).json()["deleted_uploads"] == 1
    assert client.get(f"/uploads/{image_id}", headers=headers_a).status_code == 404


def test_rate_limit_returns_429_with_retry_after(tmp_path: Path) -> None:
    cfg = Settings(
        upload_dir=tmp_path / "uploads",
        rate_limit_per_minute=3,
    )
    client = TestClient(create_app(cfg))
    assert client.get("/").status_code == 200
    assert client.get("/").status_code == 200
    assert client.get("/").status_code == 200
    blocked = client.get("/")
    assert blocked.status_code == 429
    assert blocked.headers.get("retry-after") is not None


def test_production_config_rejects_wildcard_and_localhost_defaults() -> None:
    from app.config import _parse_allowed_origins

    assert _parse_allowed_origins(None, "production") == []
    assert _parse_allowed_origins("*", "production") == []
    assert _parse_allowed_origins("http://localhost:3000,https://naqsh.vercel.app/", "production") == [
        "https://naqsh.vercel.app"
    ]
