"""Application configuration for NAQSH Print Studio (local & public deployment)."""

from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass, field
from pathlib import Path


def _parse_bool(raw: str | None, default: bool) -> bool:
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _parse_positive_int(raw: str | None, default: int) -> int:
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip())
    except ValueError:
        return default
    return value if value > 0 else default


def _parse_positive_float(raw: str | None, default: float) -> float:
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw.strip())
    except ValueError:
        return default
    return value if value > 0 else default


def _parse_app_env(raw: str | None) -> str:
    if raw and raw.strip().lower() == "production":
        return "production"
    return "development"


def _parse_allowed_origins(raw: str | None, app_env: str) -> list[str]:
    dev_defaults = [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]
    if not raw or not raw.strip():
        # In production, never silently fall back to localhost origins.
        return [] if app_env == "production" else dev_defaults
    parsed = [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]
    # Never allow wildcard origins in this API configuration.
    safe_origins = [origin for origin in parsed if origin != "*"]
    if app_env == "production":
        # Reject plain HTTP origins for public production deployments unless explicitly local.
        return [origin for origin in safe_origins if origin.startswith("https://")]
    return safe_origins or dev_defaults


def _default_upload_dir() -> Path:
    raw = os.getenv("UPLOAD_DIR")
    if raw and raw.strip():
        return Path(raw.strip()).expanduser().resolve()
    return (Path(tempfile.gettempdir()) / "naqsh_print_studio_uploads").resolve()


@dataclass(frozen=True)
class Settings:
    app_name: str = "NAQSH Print Studio API"
    version: str = "0.6.0"
    phase: int = 6
    app_env: str = field(default_factory=lambda: _parse_app_env(os.getenv("APP_ENV")))
    processing_mode: str = "classical_cv"
    storage_mode: str = "ephemeral_single_instance"
    supported_formats: tuple[str, ...] = ("jpg", "jpeg", "png", "webp")
    allowed_mime_types: tuple[str, ...] = ("image/jpeg", "image/png", "image/webp")
    max_upload_mb: int = field(
        default_factory=lambda: _parse_positive_int(os.getenv("MAX_UPLOAD_MB"), 25)
    )
    min_image_dim: int = 16
    max_image_dim: int = field(
        default_factory=lambda: _parse_positive_int(os.getenv("MAX_IMAGE_DIM"), 12000)
    )
    max_image_pixels: int = field(
        default_factory=lambda: _parse_positive_int(os.getenv("MAX_IMAGE_PIXELS"), 64_000_000)
    )
    max_total_storage_mb: int = field(
        default_factory=lambda: _parse_positive_int(os.getenv("MAX_TOTAL_STORAGE_MB"), 512)
    )
    upload_ttl_seconds: int = field(
        default_factory=lambda: _parse_positive_int(
            os.getenv("UPLOAD_TTL_SECONDS"),
            1800 if _parse_app_env(os.getenv("APP_ENV")) == "production" else 3600,
        )
    )
    cleanup_interval_seconds: int = field(
        default_factory=lambda: _parse_positive_int(os.getenv("CLEANUP_INTERVAL_SECONDS"), 300)
    )
    session_ttl_seconds: int = field(
        default_factory=lambda: _parse_positive_int(os.getenv("SESSION_TTL_SECONDS"), 3600)
    )
    session_secret: str | None = field(default_factory=lambda: os.getenv("SESSION_SECRET"))
    trust_proxy_headers: bool = field(
        default_factory=lambda: _parse_bool(
            os.getenv("TRUST_PROXY_HEADERS"),
            _parse_app_env(os.getenv("APP_ENV")) == "production",
        )
    )
    enable_docs: bool = field(
        default_factory=lambda: _parse_bool(
            os.getenv("ENABLE_DOCS"),
            _parse_app_env(os.getenv("APP_ENV")) != "production",
        )
    )
    max_concurrent_jobs: int = field(
        default_factory=lambda: _parse_positive_int(os.getenv("MAX_CONCURRENT_JOBS"), 2)
    )
    processing_queue_timeout_seconds: float = field(
        default_factory=lambda: _parse_positive_float(
            os.getenv("PROCESSING_QUEUE_TIMEOUT_SECONDS"), 10.0
        )
    )
    processing_timeout_seconds: float = field(
        default_factory=lambda: _parse_positive_float(
            os.getenv("PROCESSING_TIMEOUT_SECONDS"), 90.0
        )
    )
    rate_limit_per_minute: int = field(
        default_factory=lambda: _parse_positive_int(os.getenv("RATE_LIMIT_PER_MINUTE"), 120)
    )
    rate_limit_uploads_per_minute: int = field(
        default_factory=lambda: _parse_positive_int(
            os.getenv("RATE_LIMIT_UPLOADS_PER_MINUTE"), 20
        )
    )
    rate_limit_processing_per_minute: int = field(
        default_factory=lambda: _parse_positive_int(
            os.getenv("RATE_LIMIT_PROCESSING_PER_MINUTE"), 24
        )
    )
    upload_dir: Path = field(default_factory=_default_upload_dir)
    default_export_dpi: int = 300
    allowed_origins: list[str] = field(
        default_factory=lambda: _parse_allowed_origins(
            os.getenv("ALLOWED_ORIGINS"),
            _parse_app_env(os.getenv("APP_ENV")),
        )
    )

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    @property
    def max_total_storage_bytes(self) -> int:
        return self.max_total_storage_mb * 1024 * 1024


settings = Settings()
