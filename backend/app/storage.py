"""Private temporary image & artifact storage isolated by anonymous session hash.

- Never derives filesystem paths from user-supplied filenames.
- Stores only SHA-256 hashes of session tokens (never raw tokens).
- Enforces constant-time owner verification on every upload, extraction, and export read/delete.
- Validates real decoded image bytes (JPEG, PNG, WebP) and pixel bounds via Pillow.
- Enforces total ephemeral disk quota and TTL expiration cleanup.
- Single-instance ephemeral design: does not promise persistence across restarts or replicas.
"""

from __future__ import annotations

import hmac
import io
import json
import os
import re
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps, UnidentifiedImageError

from app.config import Settings

_OPAQUE_ID_PATTERN = re.compile(r"^[a-f0-9]{32}$")
_FORMAT_MAP: dict[str, tuple[str, str]] = {
    "JPEG": ("jpg", "image/jpeg"),
    "PNG": ("png", "image/png"),
    "WEBP": ("webp", "image/webp"),
}
_EXT_TO_MIME: dict[str, str] = {
    "jpg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
}


class UploadValidationError(Exception):
    """Raised when an uploaded file fails size, format, or decode validation."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


class UploadNotFoundError(Exception):
    """Raised when an artifact does not exist, has expired, or belongs to another session."""


class StorageQuotaError(Exception):
    """Raised when the server's ephemeral temporary storage quota is full."""


@dataclass(frozen=True)
class StoredUpload:
    image_id: str
    owner_session_hash: str
    format: str
    mime_type: str
    width: int
    height: int
    size_bytes: int
    has_alpha: bool
    color_mode: str
    exif_orientation: int
    created_at_utc: str
    expires_at_utc: str
    expires_at_epoch: float

    def to_dict(self) -> dict[str, Any]:
        return {
            "image_id": self.image_id,
            "owner_session_hash": self.owner_session_hash,
            "format": self.format,
            "mime_type": self.mime_type,
            "width": self.width,
            "height": self.height,
            "size_bytes": self.size_bytes,
            "has_alpha": self.has_alpha,
            "color_mode": self.color_mode,
            "exif_orientation": self.exif_orientation,
            "created_at_utc": self.created_at_utc,
            "expires_at_utc": self.expires_at_utc,
            "expires_at_epoch": self.expires_at_epoch,
        }


@dataclass(frozen=True)
class StoredExtraction:
    extraction_id: str
    image_id: str
    owner_session_hash: str
    width: int
    height: int
    created_at_utc: str
    expires_at_utc: str
    expires_at_epoch: float


@dataclass(frozen=True)
class StoredExport:
    export_id: str
    owner_session_hash: str
    width_px: int
    height_px: int
    ppi: int
    file_size_bytes: int
    created_at_utc: str
    expires_at_utc: str
    expires_at_epoch: float


def _image_has_alpha(img: Image.Image) -> bool:
    if img.mode in {"RGBA", "LA", "PA", "RGBa", "La"}:
        return True
    if img.mode == "P" and "transparency" in img.info:
        return True
    return False


def _validate_opaque_id(value: str, label: str = "upload") -> str:
    if not _OPAQUE_ID_PATTERN.fullmatch(value):
        raise UploadValidationError(f"Invalid {label} identifier.", status_code=400)
    return value


def _owner_matches(stored_hash: str, requesting_hash: str) -> bool:
    if not stored_hash or not requesting_hash:
        return False
    return hmac.compare_digest(stored_hash, requesting_hash)


def _read_exif_orientation(img: Image.Image) -> int:
    try:
        exif = img.getexif()
        if not exif:
            return 1
        value = exif.get(274, 1)
        if isinstance(value, int) and 1 <= value <= 8:
            return value
    except Exception:
        return 1
    return 1


def _effective_dimensions(width: int, height: int, exif_orientation: int) -> tuple[int, int]:
    if exif_orientation in {5, 6, 7, 8}:
        return height, width
    return width, height


def _restrict_dir_mode(path: Path) -> None:
    try:
        os.chmod(path, 0o700)
    except OSError:
        pass


def _write_private_bytes(path: Path, data: bytes) -> None:
    path.write_bytes(data)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _write_private_text(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


class TempUploadStore:
    """Confined, session-isolated temporary file store with quota and TTL cleanup."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.base_dir = settings.upload_dir.resolve()
        self.base_dir.mkdir(parents=True, exist_ok=True)
        self.extractions_dir = (self.base_dir / "extractions").resolve()
        self.extractions_dir.mkdir(parents=True, exist_ok=True)
        self.exports_dir = (self.base_dir / "exports").resolve()
        self.exports_dir.mkdir(parents=True, exist_ok=True)
        _restrict_dir_mode(self.base_dir)
        _restrict_dir_mode(self.extractions_dir)
        _restrict_dir_mode(self.exports_dir)
        Image.MAX_IMAGE_PIXELS = settings.max_image_pixels

    def _safe_path(self, directory: Path, filename: str) -> Path:
        candidate = (directory / filename).resolve()
        if candidate.parent != directory:
            raise UploadValidationError("Invalid storage path.", status_code=400)
        return candidate

    def _meta_path(self, image_id: str) -> Path:
        safe_id = _validate_opaque_id(image_id, "upload")
        return self._safe_path(self.base_dir, f"{safe_id}.json")

    def _image_path(self, image_id: str, ext: str) -> Path:
        safe_id = _validate_opaque_id(image_id, "upload")
        if ext not in _EXT_TO_MIME:
            raise UploadValidationError("Unsupported image format.", status_code=415)
        return self._safe_path(self.base_dir, f"{safe_id}.{ext}")

    def _extraction_meta_path(self, extraction_id: str) -> Path:
        safe_id = _validate_opaque_id(extraction_id, "extraction")
        return self._safe_path(self.extractions_dir, f"{safe_id}.json")

    def _extraction_artifact_path(self, extraction_id: str, kind: str) -> Path:
        safe_id = _validate_opaque_id(extraction_id, "extraction")
        if kind not in {"preview", "mask"}:
            raise UploadValidationError("Invalid artifact kind.", status_code=400)
        return self._safe_path(self.extractions_dir, f"{safe_id}_{kind}.png")

    def _export_meta_path(self, export_id: str) -> Path:
        safe_id = _validate_opaque_id(export_id, "export")
        return self._safe_path(self.exports_dir, f"{safe_id}.json")

    def _export_file_path(self, export_id: str) -> Path:
        safe_id = _validate_opaque_id(export_id, "export")
        return self._safe_path(self.exports_dir, f"{safe_id}.png")

    def _total_storage_bytes(self) -> int:
        total = 0
        for directory in (self.base_dir, self.extractions_dir, self.exports_dir):
            if not directory.exists():
                continue
            for entry in directory.iterdir():
                if entry.is_file():
                    try:
                        total += entry.stat().st_size
                    except OSError:
                        continue
        return total

    def _ensure_quota(self, incoming_bytes: int) -> None:
        if self._total_storage_bytes() + incoming_bytes > self.settings.max_total_storage_bytes:
            raise StorageQuotaError(
                "Temporary server storage is currently full. Please wait a few minutes and try again."
            )

    def validate_image_bytes(self, raw_bytes: bytes) -> dict[str, Any]:
        if not raw_bytes:
            raise UploadValidationError("Uploaded file is empty.", status_code=400)

        if len(raw_bytes) > self.settings.max_upload_bytes:
            raise UploadValidationError(
                f"File exceeds the {self.settings.max_upload_mb} MB upload limit.",
                status_code=413,
            )

        try:
            with Image.open(io.BytesIO(raw_bytes)) as img:
                pil_format = (img.format or "").upper()
                if pil_format not in _FORMAT_MAP:
                    raise UploadValidationError(
                        "Unsupported image format. Please upload a valid JPG, PNG, or WebP file.",
                        status_code=415,
                    )

                raw_w, raw_h = img.size
                if raw_w <= 0 or raw_h <= 0:
                    raise UploadValidationError("Image has invalid dimensions.", status_code=400)

                if raw_w * raw_h > self.settings.max_image_pixels:
                    raise UploadValidationError(
                        "Image resolution is too large to process safely.",
                        status_code=400,
                    )

                img.load()

                exif_orientation = _read_exif_orientation(img)
                width, height = _effective_dimensions(raw_w, raw_h, exif_orientation)

                if width < self.settings.min_image_dim or height < self.settings.min_image_dim:
                    raise UploadValidationError(
                        f"Image is too small ({width}x{height}px). "
                        f"Minimum size is {self.settings.min_image_dim}px per side.",
                        status_code=400,
                    )

                if width > self.settings.max_image_dim or height > self.settings.max_image_dim:
                    raise UploadValidationError(
                        f"Image is too large ({width}x{height}px). "
                        f"Maximum dimension is {self.settings.max_image_dim}px.",
                        status_code=400,
                    )

                if exif_orientation != 1:
                    _ = ImageOps.exif_transpose(img).size

                ext, mime_type = _FORMAT_MAP[pil_format]
                return {
                    "format": ext,
                    "mime_type": mime_type,
                    "width": width,
                    "height": height,
                    "size_bytes": len(raw_bytes),
                    "has_alpha": _image_has_alpha(img),
                    "color_mode": str(img.mode),
                    "exif_orientation": exif_orientation,
                }
        except UploadValidationError:
            raise
        except Image.DecompressionBombError as exc:
            raise UploadValidationError(
                "Image exceeds the safe maximum pixel limit.",
                status_code=400,
            ) from exc
        except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
            raise UploadValidationError(
                "The file could not be decoded as a valid JPG, PNG, or WebP image.",
                status_code=400,
            ) from exc

    def save_upload(self, raw_bytes: bytes, owner_session_hash: str) -> StoredUpload:
        self.cleanup_expired()
        meta = self.validate_image_bytes(raw_bytes)
        self._ensure_quota(len(raw_bytes))

        image_id = uuid.uuid4().hex
        now_epoch = time.time()
        expires_epoch = now_epoch + self.settings.upload_ttl_seconds
        created_at_utc = datetime.fromtimestamp(now_epoch, tz=UTC).isoformat()
        expires_at_utc = datetime.fromtimestamp(expires_epoch, tz=UTC).isoformat()

        record = StoredUpload(
            image_id=image_id,
            owner_session_hash=owner_session_hash,
            format=meta["format"],
            mime_type=meta["mime_type"],
            width=meta["width"],
            height=meta["height"],
            size_bytes=meta["size_bytes"],
            has_alpha=meta["has_alpha"],
            color_mode=meta["color_mode"],
            exif_orientation=meta["exif_orientation"],
            created_at_utc=created_at_utc,
            expires_at_utc=expires_at_utc,
            expires_at_epoch=expires_epoch,
        )

        img_path = self._image_path(image_id, record.format)
        meta_path = self._meta_path(image_id)
        try:
            _write_private_bytes(img_path, raw_bytes)
            _write_private_text(meta_path, json.dumps(record.to_dict()))
        except OSError:
            self._remove_id_files(image_id)
            raise
        return record

    def save_extraction_artifacts(
        self,
        image_id: str,
        owner_session_hash: str,
        width: int,
        height: int,
        preview_png_bytes: bytes,
        mask_png_bytes: bytes,
    ) -> StoredExtraction:
        self.cleanup_expired()
        self._ensure_quota(len(preview_png_bytes) + len(mask_png_bytes))
        extraction_id = uuid.uuid4().hex
        now_epoch = time.time()
        expires_epoch = now_epoch + self.settings.upload_ttl_seconds
        created_at_utc = datetime.fromtimestamp(now_epoch, tz=UTC).isoformat()
        expires_at_utc = datetime.fromtimestamp(expires_epoch, tz=UTC).isoformat()

        preview_path = self._extraction_artifact_path(extraction_id, "preview")
        mask_path = self._extraction_artifact_path(extraction_id, "mask")
        meta_path = self._extraction_meta_path(extraction_id)

        try:
            _write_private_bytes(preview_path, preview_png_bytes)
            _write_private_bytes(mask_path, mask_png_bytes)
            _write_private_text(
                meta_path,
                json.dumps(
                    {
                        "extraction_id": extraction_id,
                        "image_id": image_id,
                        "owner_session_hash": owner_session_hash,
                        "width": width,
                        "height": height,
                        "created_at_utc": created_at_utc,
                        "expires_at_utc": expires_at_utc,
                        "expires_at_epoch": expires_epoch,
                    }
                ),
            )
        except OSError:
            self._remove_extraction_files(extraction_id)
            raise

        return StoredExtraction(
            extraction_id=extraction_id,
            image_id=image_id,
            owner_session_hash=owner_session_hash,
            width=width,
            height=height,
            created_at_utc=created_at_utc,
            expires_at_utc=expires_at_utc,
            expires_at_epoch=expires_epoch,
        )

    def get_extraction_artifact(
        self,
        extraction_id: str,
        kind: str,
        owner_session_hash: str,
    ) -> Path:
        self.cleanup_expired()
        meta_path = self._extraction_meta_path(extraction_id)
        if not meta_path.is_file():
            raise UploadNotFoundError(extraction_id)
        try:
            data = json.loads(meta_path.read_text(encoding="utf-8"))
            if time.time() >= float(data["expires_at_epoch"]):
                self._remove_extraction_files(extraction_id)
                raise UploadNotFoundError(extraction_id)
            if not _owner_matches(str(data.get("owner_session_hash", "")), owner_session_hash):
                raise UploadNotFoundError(extraction_id)
        except UploadNotFoundError:
            raise
        except (OSError, KeyError, ValueError, json.JSONDecodeError) as exc:
            self._remove_extraction_files(extraction_id)
            raise UploadNotFoundError(extraction_id) from exc

        artifact_path = self._extraction_artifact_path(extraction_id, kind)
        if not artifact_path.is_file():
            self._remove_extraction_files(extraction_id)
            raise UploadNotFoundError(extraction_id)
        return artifact_path

    def save_export_artifact(
        self,
        owner_session_hash: str,
        width_px: int,
        height_px: int,
        ppi: int,
        png_bytes: bytes,
    ) -> StoredExport:
        self.cleanup_expired()
        self._ensure_quota(len(png_bytes))
        export_id = uuid.uuid4().hex
        now_epoch = time.time()
        expires_epoch = now_epoch + self.settings.upload_ttl_seconds
        created_at_utc = datetime.fromtimestamp(now_epoch, tz=UTC).isoformat()
        expires_at_utc = datetime.fromtimestamp(expires_epoch, tz=UTC).isoformat()

        file_path = self._export_file_path(export_id)
        meta_path = self._export_meta_path(export_id)

        try:
            _write_private_bytes(file_path, png_bytes)
            _write_private_text(
                meta_path,
                json.dumps(
                    {
                        "export_id": export_id,
                        "owner_session_hash": owner_session_hash,
                        "width_px": width_px,
                        "height_px": height_px,
                        "ppi": ppi,
                        "file_size_bytes": len(png_bytes),
                        "created_at_utc": created_at_utc,
                        "expires_at_utc": expires_at_utc,
                        "expires_at_epoch": expires_epoch,
                    }
                ),
            )
        except OSError:
            self._remove_export_files(export_id)
            raise
        return StoredExport(
            export_id=export_id,
            owner_session_hash=owner_session_hash,
            width_px=width_px,
            height_px=height_px,
            ppi=ppi,
            file_size_bytes=len(png_bytes),
            created_at_utc=created_at_utc,
            expires_at_utc=expires_at_utc,
            expires_at_epoch=expires_epoch,
        )

    def get_export_artifact(self, export_id: str, owner_session_hash: str) -> Path:
        self.cleanup_expired()
        meta_path = self._export_meta_path(export_id)
        if not meta_path.is_file():
            raise UploadNotFoundError(export_id)
        try:
            data = json.loads(meta_path.read_text(encoding="utf-8"))
            if time.time() >= float(data["expires_at_epoch"]):
                self._remove_export_files(export_id)
                raise UploadNotFoundError(export_id)
            if not _owner_matches(str(data.get("owner_session_hash", "")), owner_session_hash):
                raise UploadNotFoundError(export_id)
        except UploadNotFoundError:
            raise
        except (OSError, KeyError, ValueError, json.JSONDecodeError) as exc:
            self._remove_export_files(export_id)
            raise UploadNotFoundError(export_id) from exc

        file_path = self._export_file_path(export_id)
        if not file_path.is_file():
            self._remove_export_files(export_id)
            raise UploadNotFoundError(export_id)
        return file_path

    def _load_record(self, image_id: str, owner_session_hash: str) -> StoredUpload:
        meta_path = self._meta_path(image_id)
        if not meta_path.is_file():
            raise UploadNotFoundError(image_id)

        try:
            data = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            self._remove_id_files(image_id)
            raise UploadNotFoundError(image_id) from exc

        stored_owner = str(data.get("owner_session_hash", ""))
        if not _owner_matches(stored_owner, owner_session_hash):
            raise UploadNotFoundError(image_id)

        record = StoredUpload(
            image_id=str(data["image_id"]),
            owner_session_hash=stored_owner,
            format=str(data["format"]),
            mime_type=str(data["mime_type"]),
            width=int(data["width"]),
            height=int(data["height"]),
            size_bytes=int(data["size_bytes"]),
            has_alpha=bool(data["has_alpha"]),
            color_mode=str(data.get("color_mode", "RGB")),
            exif_orientation=int(data.get("exif_orientation", 1)),
            created_at_utc=str(data["created_at_utc"]),
            expires_at_utc=str(data["expires_at_utc"]),
            expires_at_epoch=float(data["expires_at_epoch"]),
        )

        if time.time() >= record.expires_at_epoch:
            self._remove_id_files(image_id)
            raise UploadNotFoundError(image_id)

        img_path = self._image_path(record.image_id, record.format)
        if not img_path.is_file():
            self._remove_id_files(image_id)
            raise UploadNotFoundError(image_id)

        return record

    def get_upload(self, image_id: str, owner_session_hash: str) -> StoredUpload:
        self.cleanup_expired()
        return self._load_record(image_id, owner_session_hash)

    def get_original_file(
        self,
        image_id: str,
        owner_session_hash: str,
    ) -> tuple[StoredUpload, Path]:
        record = self.get_upload(image_id, owner_session_hash)
        return record, self._image_path(record.image_id, record.format)

    def _remove_id_files(self, image_id: str) -> bool:
        if not _OPAQUE_ID_PATTERN.fullmatch(image_id):
            return False
        removed = False
        for suffix in ("json", "jpg", "png", "webp"):
            target = self._safe_path(self.base_dir, f"{image_id}.{suffix}")
            try:
                target.unlink()
                removed = True
            except FileNotFoundError:
                continue
        return removed

    def _remove_extraction_files(self, extraction_id: str) -> bool:
        if not _OPAQUE_ID_PATTERN.fullmatch(extraction_id):
            return False
        removed = False
        for suffix in ("json", "preview.png", "mask.png"):
            filename = f"{extraction_id}.json" if suffix == "json" else f"{extraction_id}_{suffix}"
            target = self._safe_path(self.extractions_dir, filename)
            try:
                target.unlink()
                removed = True
            except FileNotFoundError:
                continue
        return removed

    def _remove_export_files(self, export_id: str) -> bool:
        if not _OPAQUE_ID_PATTERN.fullmatch(export_id):
            return False
        removed = False
        for suffix in ("json", "png"):
            target = self._safe_path(self.exports_dir, f"{export_id}.{suffix}")
            try:
                target.unlink()
                removed = True
            except FileNotFoundError:
                continue
        return removed

    def delete_upload(self, image_id: str, owner_session_hash: str) -> bool:
        safe_id = _validate_opaque_id(image_id, "upload")
        meta_path = self._meta_path(safe_id)
        if not meta_path.is_file():
            return False
        try:
            data = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return False
        if not _owner_matches(str(data.get("owner_session_hash", "")), owner_session_hash):
            return False

        removed = self._remove_id_files(safe_id)
        if self.extractions_dir.exists():
            for ext_meta_path in list(self.extractions_dir.glob("*.json")):
                stem = ext_meta_path.stem
                if not _OPAQUE_ID_PATTERN.fullmatch(stem):
                    continue
                try:
                    ext_data = json.loads(ext_meta_path.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                if ext_data.get("image_id") == safe_id and _owner_matches(
                    str(ext_data.get("owner_session_hash", "")), owner_session_hash
                ):
                    self._remove_extraction_files(stem)
        return removed

    def delete_session_artifacts(self, owner_session_hash: str) -> tuple[int, int, int]:
        """Delete every upload, extraction, and export owned by a specific session hash."""
        deleted_uploads = 0
        deleted_extractions = 0
        deleted_exports = 0

        if self.base_dir.exists():
            for meta_path in list(self.base_dir.glob("*.json")):
                stem = meta_path.stem
                if not _OPAQUE_ID_PATTERN.fullmatch(stem):
                    continue
                try:
                    data = json.loads(meta_path.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                if _owner_matches(str(data.get("owner_session_hash", "")), owner_session_hash):
                    if self._remove_id_files(stem):
                        deleted_uploads += 1

        if self.extractions_dir.exists():
            for meta_path in list(self.extractions_dir.glob("*.json")):
                stem = meta_path.stem
                if not _OPAQUE_ID_PATTERN.fullmatch(stem):
                    continue
                try:
                    data = json.loads(meta_path.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                if _owner_matches(str(data.get("owner_session_hash", "")), owner_session_hash):
                    if self._remove_extraction_files(stem):
                        deleted_extractions += 1

        if self.exports_dir.exists():
            for meta_path in list(self.exports_dir.glob("*.json")):
                stem = meta_path.stem
                if not _OPAQUE_ID_PATTERN.fullmatch(stem):
                    continue
                try:
                    data = json.loads(meta_path.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                if _owner_matches(str(data.get("owner_session_hash", "")), owner_session_hash):
                    if self._remove_export_files(stem):
                        deleted_exports += 1

        return deleted_uploads, deleted_extractions, deleted_exports

    def cleanup_expired(self) -> int:
        now = time.time()
        deleted = 0

        if self.base_dir.exists():
            for meta_path in list(self.base_dir.glob("*.json")):
                stem = meta_path.stem
                if not _OPAQUE_ID_PATTERN.fullmatch(stem):
                    continue
                try:
                    data = json.loads(meta_path.read_text(encoding="utf-8"))
                    expires_at = float(data.get("expires_at_epoch", 0))
                except (OSError, ValueError, json.JSONDecodeError):
                    if self._remove_id_files(stem):
                        deleted += 1
                    continue
                if now >= expires_at and self._remove_id_files(stem):
                    deleted += 1

            for ext in _EXT_TO_MIME:
                for img_path in list(self.base_dir.glob(f"*.{ext}")):
                    stem = img_path.stem
                    if not _OPAQUE_ID_PATTERN.fullmatch(stem):
                        continue
                    meta_path = self._safe_path(self.base_dir, f"{stem}.json")
                    if not meta_path.exists():
                        try:
                            if now - img_path.stat().st_mtime >= self.settings.upload_ttl_seconds:
                                img_path.unlink(missing_ok=True)
                                deleted += 1
                        except OSError:
                            continue

        if self.extractions_dir.exists():
            for meta_path in list(self.extractions_dir.glob("*.json")):
                stem = meta_path.stem
                if not _OPAQUE_ID_PATTERN.fullmatch(stem):
                    continue
                try:
                    data = json.loads(meta_path.read_text(encoding="utf-8"))
                    expires_at = float(data.get("expires_at_epoch", 0))
                except (OSError, ValueError, json.JSONDecodeError):
                    if self._remove_extraction_files(stem):
                        deleted += 1
                    continue
                if now >= expires_at and self._remove_extraction_files(stem):
                    deleted += 1

            for ext_png in list(self.extractions_dir.glob("*.png")):
                name = ext_png.name
                stem = name.split("_", 1)[0]
                if not _OPAQUE_ID_PATTERN.fullmatch(stem):
                    continue
                meta_path = self._safe_path(self.extractions_dir, f"{stem}.json")
                if not meta_path.exists():
                    try:
                        if now - ext_png.stat().st_mtime >= self.settings.upload_ttl_seconds:
                            ext_png.unlink(missing_ok=True)
                            deleted += 1
                    except OSError:
                        continue

        if self.exports_dir.exists():
            for meta_path in list(self.exports_dir.glob("*.json")):
                stem = meta_path.stem
                if not _OPAQUE_ID_PATTERN.fullmatch(stem):
                    continue
                try:
                    data = json.loads(meta_path.read_text(encoding="utf-8"))
                    expires_at = float(data.get("expires_at_epoch", 0))
                except (OSError, ValueError, json.JSONDecodeError):
                    if self._remove_export_files(stem):
                        deleted += 1
                    continue
                if now >= expires_at and self._remove_export_files(stem):
                    deleted += 1

            for exp_png in list(self.exports_dir.glob("*.png")):
                stem = exp_png.stem
                if not _OPAQUE_ID_PATTERN.fullmatch(stem):
                    continue
                meta_path = self._safe_path(self.exports_dir, f"{stem}.json")
                if not meta_path.exists():
                    try:
                        if now - exp_png.stat().st_mtime >= self.settings.upload_ttl_seconds:
                            exp_png.unlink(missing_ok=True)
                            deleted += 1
                    except OSError:
                        continue

        return deleted

    def count_active(self) -> int:
        self.cleanup_expired()
        return sum(
            1
            for meta_path in self.base_dir.glob("*.json")
            if _OPAQUE_ID_PATTERN.fullmatch(meta_path.stem)
        )
