"""Tests for the Phase 6 public-deployment FastAPI app, /health, and CORS."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_root_returns_service_metadata() -> None:
    response = client.get("/")
    assert response.status_code == 200
    body = response.json()
    assert body["service"] == "NAQSH Print Studio API"
    assert body["health_endpoint"] == "/health"
    assert body["uploads_endpoint"] == "/uploads"
    assert body["extract_endpoint"] == "/extract"
    assert body["refine_endpoint"] == "/refine"
    assert body["export_endpoint"] == "/export"


def test_health_endpoint_reports_real_runtime_state() -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.headers.get("x-content-type-options") == "nosniff"
    assert response.headers.get("x-frame-options") == "DENY"
    assert response.headers.get("referrer-policy") == "no-referrer"

    body = response.json()
    assert body["status"] in {"ok", "degraded"}
    assert body["service"] == "NAQSH Print Studio API"
    assert body["version"] == "0.6.0"
    assert body["phase"] == 6
    assert body["processing_mode"] == "classical_cv"
    assert body["storage_mode"] == "ephemeral_single_instance"
    assert body["session_isolation"] is True
    assert body["ai_enabled"] is False
    assert body["upload_implemented"] is True
    assert body["extraction_implemented"] is True
    assert body["refinement_implemented"] is True
    assert body["export_implemented"] is True
    assert body["supported_formats"] == ["jpg", "jpeg", "png", "webp"]
    assert body["max_upload_mb"] == 25
    assert body["default_export_dpi"] == 300
    assert isinstance(body["python_version"], str)
    assert isinstance(body["dependencies"], list)

    dep_names = {dep["name"] for dep in body["dependencies"]}
    assert {"FastAPI", "OpenCV", "NumPy", "Pillow", "python-multipart", "Pydantic"} <= dep_names


def test_cors_does_not_allow_arbitrary_origin() -> None:
    response = client.options(
        "/uploads",
        headers={
            "Origin": "https://untrusted.example.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "X-Session-Token",
        },
    )
    assert response.headers.get("access-control-allow-origin") != "*"
    assert response.headers.get("access-control-allow-origin") != "https://untrusted.example.com"


def test_cors_allows_local_vite_origin_with_session_header() -> None:
    response = client.options(
        "/uploads",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Content-Type, X-Session-Token",
        },
    )
    assert response.status_code == 200
    assert response.headers.get("access-control-allow-origin") == "http://localhost:3000"
    allowed_headers = response.headers.get("access-control-allow-headers", "").lower()
    assert "x-session-token" in allowed_headers
