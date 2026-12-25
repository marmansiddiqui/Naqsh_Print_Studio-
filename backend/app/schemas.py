"""Pydantic schemas for NAQSH Print Studio API (Phases 1–5)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator


class DependencyStatus(BaseModel):
    name: str
    import_name: str
    available: bool
    version: str | None = None


class SessionResponse(BaseModel):
    session_token: str = Field(description="Opaque short-lived anonymous session token.")
    expires_at_utc: str
    ttl_seconds: int


class DeleteSessionResponse(BaseModel):
    cleared: bool
    deleted_uploads: int
    deleted_extractions: int
    deleted_exports: int


class HealthResponse(BaseModel):
    status: str = Field(description="Service health state ('ok' or 'degraded').")
    service: str
    version: str
    phase: int
    app_env: str = "development"
    timestamp_utc: str
    python_version: str
    processing_mode: str = Field(description="Always 'classical_cv' (no AI or cloud inference).")
    storage_mode: str = Field(default="ephemeral_single_instance")
    session_isolation: bool = True
    session_ttl_seconds: int = 3600
    max_concurrent_jobs: int = 2
    ai_enabled: bool = False
    upload_implemented: bool = True
    extraction_implemented: bool = True
    refinement_implemented: bool = True
    export_implemented: bool = True
    supported_formats: list[str]
    max_upload_mb: int
    max_image_dim: int
    min_image_dim: int
    upload_ttl_seconds: int
    active_uploads: int = 0
    default_export_dpi: int
    dependencies: list[DependencyStatus]


class ServiceInfoResponse(BaseModel):
    service: str
    version: str
    health_endpoint: str = "/health"
    uploads_endpoint: str = "/uploads"
    extract_endpoint: str = "/extract"
    refine_endpoint: str = "/refine"
    export_endpoint: str = "/export"
    docs_endpoint: str = "/docs"
    note: str


class UploadImageResponse(BaseModel):
    image_id: str = Field(description="Opaque server-generated identifier (UUID4 hex).")
    format: str = Field(description="Verified decoded format: jpg, png, or webp.")
    mime_type: str
    width: int
    height: int
    size_bytes: int
    has_alpha: bool
    color_mode: str
    exif_orientation: int = 1
    created_at_utc: str
    expires_at_utc: str
    image_url: str


class DeleteUploadResponse(BaseModel):
    deleted: bool
    image_id: str


class CleanupResponse(BaseModel):
    deleted_count: int
    active_uploads: int


class Point2DSchema(BaseModel):
    x: float
    y: float


class CropRectSchema(BaseModel):
    x: float = Field(ge=0)
    y: float = Field(ge=0)
    width: float = Field(gt=0)
    height: float = Field(gt=0)


class SampleColorSchema(BaseModel):
    r: int = Field(ge=0, le=255)
    g: int = Field(ge=0, le=255)
    b: int = Field(ge=0, le=255)
    tolerance: float | None = Field(default=None, ge=1.0, le=120.0)


class BrushStrokeSchema(BaseModel):
    label: Literal["fg", "bg"]
    radius: float = Field(default=16.0, ge=1.0, le=250.0)
    points: list[Point2DSchema] = Field(min_length=1, max_length=2000)


class MaskEditStrokeSchema(BaseModel):
    mode: Literal["erase", "restore"]
    radius: float = Field(default=20.0, ge=1.0, le=300.0)
    points: list[Point2DSchema] = Field(min_length=1, max_length=2000)


class ExtractionRegionSchema(BaseModel):
    crop_rect: CropRectSchema | None = None
    polygon: list[Point2DSchema] | None = Field(default=None, max_length=500)

    @field_validator("polygon")
    @classmethod
    def validate_polygon(cls, value: list[Point2DSchema] | None) -> list[Point2DSchema] | None:
        if value is not None and len(value) > 0 and len(value) < 3:
            raise ValueError("Polygon selection must contain at least 3 vertices.")
        return value


class ExtractionSettingsSchema(BaseModel):
    foreground_colors: list[SampleColorSchema] = Field(default_factory=list, max_length=24)
    foreground_tolerance: float = Field(default=22.0, ge=1.0, le=120.0)
    background_colors: list[SampleColorSchema] = Field(default_factory=list, max_length=24)
    background_tolerance: float = Field(default=16.0, ge=1.0, le=120.0)

    grabcut_iterations: int = Field(default=5, ge=1, le=12)
    strokes: list[BrushStrokeSchema] = Field(default_factory=list, max_length=200)

    feather_radius: float = Field(default=0.0, ge=0.0, le=12.0)
    min_component_area: int = Field(default=0, ge=0, le=50000)
    morph_operation: Literal["none", "open", "close"] = "none"
    morph_kernel_size: int = Field(default=3, ge=1, le=15)
    fill_holes_max_area: int = Field(default=0, ge=0, le=50000)

    @field_validator("morph_kernel_size")
    @classmethod
    def ensure_odd_kernel(cls, value: int) -> int:
        if value % 2 == 0:
            return min(15, value + 1)
        return value


class ExtractRequest(BaseModel):
    image_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    mode: Literal["color", "grabcut"]
    region: ExtractionRegionSchema = Field(default_factory=ExtractionRegionSchema)
    settings: ExtractionSettingsSchema = Field(default_factory=ExtractionSettingsSchema)


class ResultBBoxSchema(BaseModel):
    x: int
    y: int
    width: int
    height: int


class ExtractionStatsSchema(BaseModel):
    foreground_pixels: int
    region_pixels: int
    foreground_ratio: float
    component_count: int
    result_bbox: ResultBBoxSchema | None = None


class ExtractResponse(BaseModel):
    extraction_id: str
    image_id: str
    mode: Literal["color", "grabcut"]
    width: int
    height: int
    confidence: Literal["high", "uncertain", "empty"]
    warnings: list[str]
    stats: ExtractionStatsSchema
    preview_url: str
    mask_url: str
    created_at_utc: str
    expires_at_utc: str


class PerspectiveConfigSchema(BaseModel):
    enabled: bool = False
    corners: list[Point2DSchema] | None = Field(default=None, min_length=4, max_length=4)


class TransformConfigSchema(BaseModel):
    rotation: Literal[0, 90, 180, 270] = 0
    flip_horizontal: bool = False
    flip_vertical: bool = False


class TightCropConfigSchema(BaseModel):
    enabled: bool = False
    padding_px: int = Field(default=16, ge=0, le=400)


class RefineRequest(BaseModel):
    image_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    extraction_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    mask_edits: list[MaskEditStrokeSchema] = Field(default_factory=list, max_length=500)
    perspective: PerspectiveConfigSchema = Field(default_factory=PerspectiveConfigSchema)
    transform: TransformConfigSchema = Field(default_factory=TransformConfigSchema)
    tight_crop: TightCropConfigSchema = Field(default_factory=TightCropConfigSchema)


class RefineResponse(BaseModel):
    refinement_id: str
    image_id: str
    extraction_id: str
    width: int
    height: int
    original_width: int
    original_height: int
    foreground_pixels: int
    is_empty: bool
    result_bbox: ResultBBoxSchema | None = None
    warnings: list[str]
    preview_url: str
    mask_url: str
    created_at_utc: str
    expires_at_utc: str


class ExportPlacementSchema(BaseModel):
    x: int
    y: int
    width: int
    height: int


class ExportRequest(BaseModel):
    artifact_id: str = Field(
        pattern=r"^[a-f0-9]{32}$",
        description="Opaque extraction_id or refinement_id to export.",
    )
    unit: Literal["in", "cm", "px"] = "in"
    width: float = Field(gt=0, le=12000)
    height: float = Field(gt=0, le=12000)
    ppi: int = Field(default=300, ge=72, le=1200)
    padding_px: int = Field(default=0, ge=0, le=4000)
    align_x: Literal["left", "center", "right"] = "center"
    align_y: Literal["top", "center", "bottom"] = "center"
    allow_upscale: bool = True
    trim_transparent: bool = True


class ExportResponse(BaseModel):
    export_id: str
    artifact_id: str
    width_px: int
    height_px: int
    width_in: float
    height_in: float
    width_cm: float
    height_cm: float
    ppi: int
    source_width_px: int
    source_height_px: int
    artwork_width_px: int
    artwork_height_px: int
    placement: ExportPlacementSchema
    padding_px: int
    align_x: Literal["left", "center", "right"]
    align_y: Literal["top", "center", "bottom"]
    scale_factor: float
    interpolated: bool
    upscaled: bool
    resampling_method: str
    effective_ppi: float
    has_transparency: bool
    file_size_bytes: int
    warnings: list[str]
    download_url: str
    created_at_utc: str
    expires_at_utc: str
