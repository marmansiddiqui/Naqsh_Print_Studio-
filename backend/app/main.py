"""FastAPI entry point for NAQSH Print Studio (public anonymous session architecture).

Endpoints:
- GET    /health                          Public runtime & package probe
- POST   /session                         Issue short-lived anonymous visitor session token
- DELETE /session                         Delete all artifacts owned by the current session
- POST   /uploads                         Validated multipart JPG/PNG/WebP upload (session required)
- GET    /uploads/{image_id}              Temporary upload metadata (owner session only)
- GET    /uploads/{image_id}/original     Raw source image bytes (owner session only)
- DELETE /uploads/{image_id}              Delete upload & linked extractions (owner session only)
- POST   /uploads/cleanup                 Sweep expired temporary artifacts (session required)
- POST   /extract                         Classical OpenCV extraction (session + concurrency limit)
- GET    /extractions/{id}/preview        Transparent RGBA PNG preview (owner session only)
- GET    /extractions/{id}/mask           Grayscale alpha mask PNG (owner session only)
- POST   /refine                          Mask edits, perspective warp, rotate/flip & tight crop
- POST   /export                          Lossless RGBA PNG print export with PPI metadata
- GET    /exports/{export_id}/download    Download final transparent print-ready PNG
"""

from __future__ import annotations

import asyncio
import importlib.metadata
import importlib.util
import platform
from collections.abc import Callable
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from typing import TypeVar

from fastapi import Depends, FastAPI, File, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from app.config import Settings
from app.config import settings as default_settings
from app.export import ExportInputError, export_print_png, load_rgba_artifact
from app.extraction import ExtractionInputError, extract_artwork_from_rgb, load_source_rgb
from app.refinement import (
    RefinementInputError,
    load_mask_grayscale,
    refine_artwork_from_arrays,
)
from app.schemas import (
    CleanupResponse,
    DeleteSessionResponse,
    DeleteUploadResponse,
    DependencyStatus,
    ExportRequest,
    ExportResponse,
    ExtractionStatsSchema,
    ExtractRequest,
    ExtractResponse,
    HealthResponse,
    RefineRequest,
    RefineResponse,
    ServiceInfoResponse,
    SessionResponse,
    UploadImageResponse,
)
from app.security import (
    SESSION_HEADER,
    ProcessingLimiter,
    RateLimiter,
    SessionAuthError,
    SessionManager,
    get_client_key,
)
from app.storage import (
    StorageQuotaError,
    StoredUpload,
    TempUploadStore,
    UploadNotFoundError,
    UploadValidationError,
)

T = TypeVar("T")

_RUNTIME_DEPENDENCIES: tuple[tuple[str, str, str], ...] = (
    ("FastAPI", "fastapi", "fastapi"),
    ("OpenCV", "cv2", "opencv-python-headless"),
    ("NumPy", "numpy", "numpy"),
    ("Pillow", "PIL", "pillow"),
    ("python-multipart", "multipart", "python-multipart"),
    ("Pydantic", "pydantic", "pydantic"),
)
_READ_CHUNK_SIZE = 1024 * 1024


def _inspect_dependency(display_name: str, import_name: str, dist_name: str) -> DependencyStatus:
    spec = importlib.util.find_spec(import_name)
    if spec is None:
        return DependencyStatus(
            name=display_name,
            import_name=import_name,
            available=False,
            version=None,
        )

    version: str | None = None
    try:
        version = importlib.metadata.version(dist_name)
    except importlib.metadata.PackageNotFoundError:
        if dist_name == "opencv-python-headless":
            for alt_dist in (
                "opencv-python",
                "opencv-contrib-python",
                "opencv-contrib-python-headless",
            ):
                try:
                    version = importlib.metadata.version(alt_dist)
                    break
                except importlib.metadata.PackageNotFoundError:
                    continue

    return DependencyStatus(
        name=display_name,
        import_name=import_name,
        available=True,
        version=version,
    )


def _to_upload_response(record: StoredUpload) -> UploadImageResponse:
    return UploadImageResponse(
        image_id=record.image_id,
        format=record.format,
        mime_type=record.mime_type,
        width=record.width,
        height=record.height,
        size_bytes=record.size_bytes,
        has_alpha=record.has_alpha,
        color_mode=record.color_mode,
        exif_orientation=record.exif_orientation,
        created_at_utc=record.created_at_utc,
        expires_at_utc=record.expires_at_utc,
        image_url=f"/uploads/{record.image_id}/original",
    )


async def _read_upload_bounded(file: UploadFile, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(_READ_CHUNK_SIZE)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise UploadValidationError(
                f"File exceeds the {max_bytes // (1024 * 1024)} MB upload limit.",
                status_code=413,
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _enforce_rate_limit(
    request: Request,
    rate_limiter: RateLimiter,
    cfg: Settings,
    bucket: str,
    limit: int,
) -> None:
    client_key = get_client_key(request, cfg.trust_proxy_headers)
    allowed, retry_after = rate_limiter.check(bucket, client_key, limit)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=f"Too many requests. Please wait {retry_after} seconds and try again.",
            headers={"Retry-After": str(retry_after)},
        )


async def _run_cv_job(
    limiter: ProcessingLimiter,
    timeout_seconds: float,
    fn: Callable[[], T],
) -> T:
    acquired = await limiter.acquire()
    if not acquired:
        raise HTTPException(
            status_code=503,
            detail="Server is busy processing other images right now. Please retry in a few seconds.",
            headers={"Retry-After": "5"},
        )
    try:
        return await asyncio.wait_for(asyncio.to_thread(fn), timeout=timeout_seconds)
    except TimeoutError as exc:
        raise HTTPException(
            status_code=504,
            detail="Image processing timed out. Try cropping closer to the artwork and retry.",
        ) from exc
    finally:
        limiter.release()


def create_app(app_settings: Settings | None = None) -> FastAPI:
    cfg = app_settings or default_settings
    store = TempUploadStore(cfg)
    sessions = SessionManager(cfg.session_secret, cfg.session_ttl_seconds)
    rate_limiter = RateLimiter(window_seconds=60)
    processing_limiter = ProcessingLimiter(
        max_concurrent=cfg.max_concurrent_jobs,
        wait_timeout_seconds=cfg.processing_queue_timeout_seconds,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        store.cleanup_expired()

        async def _periodic_cleanup() -> None:
            while True:
                await asyncio.sleep(cfg.cleanup_interval_seconds)
                with suppress(Exception):
                    await asyncio.to_thread(store.cleanup_expired)

        cleanup_task = asyncio.create_task(_periodic_cleanup())
        try:
            yield
        finally:
            cleanup_task.cancel()
            with suppress(asyncio.CancelledError):
                await cleanup_task

    docs_url = "/docs" if cfg.enable_docs else None
    redoc_url = "/redoc" if cfg.enable_docs else None
    openapi_url = "/openapi.json" if cfg.enable_docs else None

    application = FastAPI(
        title=cfg.app_name,
        version=cfg.version,
        description=(
            "Classical computer vision API for extracting visible artwork from customer "
            "hoodie photos and exporting transparent PNGs for print-on-demand production. "
            "No AI models, external APIs, or cloud inference."
        ),
        docs_url=docs_url,
        redoc_url=redoc_url,
        openapi_url=openapi_url,
        lifespan=lifespan,
    )
    application.state.upload_store = store
    application.state.session_manager = sessions
    application.state.rate_limiter = rate_limiter
    application.state.processing_limiter = processing_limiter

    @application.middleware("http")
    async def security_headers_and_rate_limit(request: Request, call_next):
        if request.method != "OPTIONS" and request.url.path != "/health":
            client_key = get_client_key(request, cfg.trust_proxy_headers)
            allowed, retry_after = rate_limiter.check("global", client_key, cfg.rate_limit_per_minute)
            if not allowed:
                return JSONResponse(
                    status_code=429,
                    content={"detail": f"Rate limit exceeded. Try again in {retry_after} seconds."},
                    headers={"Retry-After": str(retry_after), "X-Content-Type-Options": "nosniff"},
                )

        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault(
            "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
        )
        if "cache-control" not in response.headers:
            response.headers["Cache-Control"] = "no-store"
        return response

    # Register CORSMiddleware last so it executes outermost and attaches CORS headers
    # (including Expose-Headers: Retry-After) even on global 429 rate-limit responses.
    application.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.allowed_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Accept", SESSION_HEADER],
        expose_headers=["Retry-After"],
    )

    @application.exception_handler(Exception)
    async def unhandled_exception_handler(_request: Request, _exc: Exception) -> JSONResponse:
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal server error."},
        )

    def require_session(
        x_session_token: str | None = Header(default=None, alias=SESSION_HEADER),
    ) -> str:
        try:
            return sessions.verify_header(x_session_token)
        except SessionAuthError as exc:
            raise HTTPException(status_code=401, detail=exc.message) from exc

    @application.get("/", response_model=ServiceInfoResponse, tags=["meta"])
    def read_root() -> ServiceInfoResponse:
        return ServiceInfoResponse(
            service=cfg.app_name,
            version=cfg.version,
            note=(
                "Public classical CV extraction, refinement, perspective warp, and print PNG "
                "export API with anonymous session isolation is active."
            ),
        )

    @application.get("/health", response_model=HealthResponse, tags=["health"])
    def read_health() -> HealthResponse:
        deps = [
            _inspect_dependency(display_name, import_name, dist_name)
            for display_name, import_name, dist_name in _RUNTIME_DEPENDENCIES
        ]
        all_ready = all(dep.available for dep in deps)

        return HealthResponse(
            status="ok" if all_ready else "degraded",
            service=cfg.app_name,
            version=cfg.version,
            phase=cfg.phase,
            app_env=cfg.app_env,
            timestamp_utc=datetime.now(UTC).isoformat(),
            python_version=platform.python_version(),
            processing_mode=cfg.processing_mode,
            storage_mode=cfg.storage_mode,
            session_isolation=True,
            session_ttl_seconds=cfg.session_ttl_seconds,
            max_concurrent_jobs=cfg.max_concurrent_jobs,
            ai_enabled=False,
            upload_implemented=True,
            extraction_implemented=True,
            refinement_implemented=True,
            export_implemented=True,
            supported_formats=list(cfg.supported_formats),
            max_upload_mb=cfg.max_upload_mb,
            max_image_dim=cfg.max_image_dim,
            min_image_dim=cfg.min_image_dim,
            upload_ttl_seconds=cfg.upload_ttl_seconds,
            active_uploads=store.count_active(),
            default_export_dpi=cfg.default_export_dpi,
            dependencies=deps,
        )

    @application.post("/session", response_model=SessionResponse, status_code=201, tags=["session"])
    def create_session(request: Request) -> SessionResponse:
        _enforce_rate_limit(request, rate_limiter, cfg, "session", max(10, cfg.rate_limit_uploads_per_minute))
        issued = sessions.issue_session()
        return SessionResponse(
            session_token=issued.token,
            expires_at_utc=issued.expires_at_utc,
            ttl_seconds=issued.ttl_seconds,
        )

    @application.delete("/session", response_model=DeleteSessionResponse, tags=["session"])
    def clear_session(owner_hash: str = Depends(require_session)) -> DeleteSessionResponse:
        del_uploads, del_extractions, del_exports = store.delete_session_artifacts(owner_hash)
        return DeleteSessionResponse(
            cleared=True,
            deleted_uploads=del_uploads,
            deleted_extractions=del_extractions,
            deleted_exports=del_exports,
        )

    @application.post(
        "/uploads",
        response_model=UploadImageResponse,
        status_code=201,
        tags=["uploads"],
    )
    async def upload_image(
        request: Request,
        file: UploadFile = File(...),
        owner_hash: str = Depends(require_session),
    ) -> UploadImageResponse:
        _enforce_rate_limit(request, rate_limiter, cfg, "upload", cfg.rate_limit_uploads_per_minute)
        if file.content_type:
            normalized_mime = file.content_type.split(";", 1)[0].strip().lower()
            if normalized_mime and normalized_mime not in {
                *cfg.allowed_mime_types,
                "application/octet-stream",
            }:
                raise HTTPException(
                    status_code=415,
                    detail="Unsupported file type. Upload a JPG, PNG, or WebP image.",
                )

        try:
            raw_bytes = await _read_upload_bounded(file, cfg.max_upload_bytes)
            record = await asyncio.to_thread(store.save_upload, raw_bytes, owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except StorageQuotaError as exc:
            raise HTTPException(status_code=507, detail=str(exc)) from exc
        finally:
            await file.close()

        return _to_upload_response(record)

    @application.post(
        "/uploads/cleanup",
        response_model=CleanupResponse,
        tags=["uploads"],
    )
    def cleanup_uploads(_owner_hash: str = Depends(require_session)) -> CleanupResponse:
        deleted_count = store.cleanup_expired()
        return CleanupResponse(
            deleted_count=deleted_count,
            active_uploads=store.count_active(),
        )

    @application.get(
        "/uploads/{image_id}",
        response_model=UploadImageResponse,
        tags=["uploads"],
    )
    def get_upload_metadata(
        image_id: str,
        owner_hash: str = Depends(require_session),
    ) -> UploadImageResponse:
        try:
            record = store.get_upload(image_id, owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except UploadNotFoundError as exc:
            raise HTTPException(
                status_code=404,
                detail="Upload not found or has expired.",
            ) from exc
        return _to_upload_response(record)

    @application.get("/uploads/{image_id}/original", tags=["uploads"])
    def get_original_upload(
        image_id: str,
        owner_hash: str = Depends(require_session),
    ) -> FileResponse:
        try:
            record, file_path = store.get_original_file(image_id, owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except UploadNotFoundError as exc:
            raise HTTPException(
                status_code=404,
                detail="Upload not found or has expired.",
            ) from exc

        return FileResponse(
            path=file_path,
            media_type=record.mime_type,
            headers={
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, max-age=300",
            },
        )

    @application.delete(
        "/uploads/{image_id}",
        response_model=DeleteUploadResponse,
        tags=["uploads"],
    )
    def delete_upload(
        image_id: str,
        owner_hash: str = Depends(require_session),
    ) -> DeleteUploadResponse:
        try:
            deleted = store.delete_upload(image_id, owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        if not deleted:
            raise HTTPException(status_code=404, detail="Upload not found.")
        return DeleteUploadResponse(deleted=True, image_id=image_id)

    @application.post(
        "/extract",
        response_model=ExtractResponse,
        tags=["extraction"],
    )
    async def extract_artwork(
        request: Request,
        payload: ExtractRequest,
        owner_hash: str = Depends(require_session),
    ) -> ExtractResponse:
        _enforce_rate_limit(
            request, rate_limiter, cfg, "processing", cfg.rate_limit_processing_per_minute
        )
        try:
            _record, image_path = store.get_original_file(payload.image_id, owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except UploadNotFoundError as exc:
            raise HTTPException(
                status_code=404,
                detail="Uploaded image not found or has expired. Re-upload and try again.",
            ) from exc

        def _work():
            source_rgb = load_source_rgb(image_path)
            result = extract_artwork_from_rgb(
                full_rgb=source_rgb,
                mode=payload.mode,
                region=payload.region,
                settings=payload.settings,
            )
            stored = store.save_extraction_artifacts(
                image_id=payload.image_id,
                owner_session_hash=owner_hash,
                width=result.width,
                height=result.height,
                preview_png_bytes=result.rgba_png_bytes,
                mask_png_bytes=result.mask_png_bytes,
            )
            return result, stored

        try:
            result, stored = await _run_cv_job(
                processing_limiter, cfg.processing_timeout_seconds, _work
            )
        except ExtractionInputError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except StorageQuotaError as exc:
            raise HTTPException(status_code=507, detail=str(exc)) from exc

        return ExtractResponse(
            extraction_id=stored.extraction_id,
            image_id=payload.image_id,
            mode=payload.mode,
            width=result.width,
            height=result.height,
            confidence=result.confidence,
            warnings=result.warnings,
            stats=ExtractionStatsSchema(
                foreground_pixels=result.foreground_pixels,
                region_pixels=result.region_pixels,
                foreground_ratio=result.foreground_ratio,
                component_count=result.component_count,
                result_bbox=result.result_bbox,
            ),
            preview_url=f"/extractions/{stored.extraction_id}/preview",
            mask_url=f"/extractions/{stored.extraction_id}/mask",
            created_at_utc=stored.created_at_utc,
            expires_at_utc=stored.expires_at_utc,
        )

    @application.get("/extractions/{extraction_id}/preview", tags=["extraction"])
    def get_extraction_preview(
        extraction_id: str,
        owner_hash: str = Depends(require_session),
    ) -> FileResponse:
        try:
            path = store.get_extraction_artifact(extraction_id, "preview", owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except UploadNotFoundError as exc:
            raise HTTPException(
                status_code=404,
                detail="Extraction preview not found or has expired.",
            ) from exc

        return FileResponse(
            path=path,
            media_type="image/png",
            headers={
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, max-age=300",
            },
        )

    @application.get("/extractions/{extraction_id}/mask", tags=["extraction"])
    def get_extraction_mask(
        extraction_id: str,
        owner_hash: str = Depends(require_session),
    ) -> FileResponse:
        try:
            path = store.get_extraction_artifact(extraction_id, "mask", owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except UploadNotFoundError as exc:
            raise HTTPException(
                status_code=404,
                detail="Extraction mask not found or has expired.",
            ) from exc

        return FileResponse(
            path=path,
            media_type="image/png",
            headers={
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, max-age=300",
            },
        )

    @application.post(
        "/refine",
        response_model=RefineResponse,
        tags=["refinement"],
    )
    async def refine_artwork(
        request: Request,
        payload: RefineRequest,
        owner_hash: str = Depends(require_session),
    ) -> RefineResponse:
        _enforce_rate_limit(
            request, rate_limiter, cfg, "processing", cfg.rate_limit_processing_per_minute
        )
        try:
            _record, image_path = store.get_original_file(payload.image_id, owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except UploadNotFoundError as exc:
            raise HTTPException(
                status_code=404,
                detail="Uploaded source image not found or has expired.",
            ) from exc

        try:
            base_mask_path = store.get_extraction_artifact(payload.extraction_id, "mask", owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except UploadNotFoundError as exc:
            raise HTTPException(
                status_code=404,
                detail="Base extraction mask not found or has expired. Rerun extraction first.",
            ) from exc

        def _work():
            source_rgb = load_source_rgb(image_path)
            orig_h, orig_w = source_rgb.shape[:2]
            base_mask = load_mask_grayscale(base_mask_path, orig_w, orig_h)
            result = refine_artwork_from_arrays(
                full_rgb=source_rgb,
                base_mask=base_mask,
                mask_edits=payload.mask_edits,
                perspective=payload.perspective,
                transform=payload.transform,
                tight_crop=payload.tight_crop,
                max_output_dim=cfg.max_image_dim,
            )
            stored = store.save_extraction_artifacts(
                image_id=payload.image_id,
                owner_session_hash=owner_hash,
                width=result.width,
                height=result.height,
                preview_png_bytes=result.rgba_png_bytes,
                mask_png_bytes=result.mask_png_bytes,
            )
            return result, stored

        try:
            result, stored = await _run_cv_job(
                processing_limiter, cfg.processing_timeout_seconds, _work
            )
        except RefinementInputError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except StorageQuotaError as exc:
            raise HTTPException(status_code=507, detail=str(exc)) from exc

        return RefineResponse(
            refinement_id=stored.extraction_id,
            image_id=payload.image_id,
            extraction_id=payload.extraction_id,
            width=result.width,
            height=result.height,
            original_width=result.original_width,
            original_height=result.original_height,
            foreground_pixels=result.foreground_pixels,
            is_empty=result.is_empty,
            result_bbox=result.result_bbox,
            warnings=result.warnings,
            preview_url=f"/extractions/{stored.extraction_id}/preview",
            mask_url=f"/extractions/{stored.extraction_id}/mask",
            created_at_utc=stored.created_at_utc,
            expires_at_utc=stored.expires_at_utc,
        )

    @application.post(
        "/export",
        response_model=ExportResponse,
        tags=["export"],
    )
    async def export_artwork(
        request: Request,
        payload: ExportRequest,
        owner_hash: str = Depends(require_session),
    ) -> ExportResponse:
        _enforce_rate_limit(
            request, rate_limiter, cfg, "processing", cfg.rate_limit_processing_per_minute
        )
        try:
            artifact_path = store.get_extraction_artifact(payload.artifact_id, "preview", owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except UploadNotFoundError as exc:
            raise HTTPException(
                status_code=404,
                detail="Extracted or refined artwork not found or has expired. Rerun extraction first.",
            ) from exc

        def _work():
            source_rgba = load_rgba_artifact(artifact_path)
            result = export_print_png(
                source_rgba=source_rgba,
                unit=payload.unit,
                width=payload.width,
                height=payload.height,
                ppi=payload.ppi,
                padding_px=payload.padding_px,
                align_x=payload.align_x,
                align_y=payload.align_y,
                allow_upscale=payload.allow_upscale,
                trim_transparent=payload.trim_transparent,
                min_dim=cfg.min_image_dim,
                max_dim=cfg.max_image_dim,
                max_pixels=cfg.max_image_pixels,
            )
            stored = store.save_export_artifact(
                owner_session_hash=owner_hash,
                width_px=result.width_px,
                height_px=result.height_px,
                ppi=result.ppi,
                png_bytes=result.png_bytes,
            )
            return result, stored

        try:
            result, stored = await _run_cv_job(
                processing_limiter, cfg.processing_timeout_seconds, _work
            )
        except ExportInputError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except StorageQuotaError as exc:
            raise HTTPException(status_code=507, detail=str(exc)) from exc

        return ExportResponse(
            export_id=stored.export_id,
            artifact_id=payload.artifact_id,
            width_px=result.width_px,
            height_px=result.height_px,
            width_in=result.width_in,
            height_in=result.height_in,
            width_cm=result.width_cm,
            height_cm=result.height_cm,
            ppi=result.ppi,
            source_width_px=result.source_width_px,
            source_height_px=result.source_height_px,
            artwork_width_px=result.artwork_width_px,
            artwork_height_px=result.artwork_height_px,
            placement=result.placement,
            padding_px=result.padding_px,
            align_x=result.align_x,
            align_y=result.align_y,
            scale_factor=result.scale_factor,
            interpolated=result.interpolated,
            upscaled=result.upscaled,
            resampling_method=result.resampling_method,
            effective_ppi=result.effective_ppi,
            has_transparency=result.has_transparency,
            file_size_bytes=stored.file_size_bytes,
            warnings=result.warnings,
            download_url=f"/exports/{stored.export_id}/download",
            created_at_utc=stored.created_at_utc,
            expires_at_utc=stored.expires_at_utc,
        )

    @application.get("/exports/{export_id}/download", tags=["export"])
    def download_export(
        export_id: str,
        owner_hash: str = Depends(require_session),
    ) -> FileResponse:
        try:
            file_path = store.get_export_artifact(export_id, owner_hash)
        except UploadValidationError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
        except UploadNotFoundError as exc:
            raise HTTPException(
                status_code=404,
                detail="Exported PNG not found or has expired. Generate the export again.",
            ) from exc

        safe_name = f"naqsh-print-{export_id[:8]}.png"
        return FileResponse(
            path=file_path,
            media_type="image/png",
            filename=safe_name,
            headers={
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, max-age=300",
            },
        )

    return application


app = create_app()
