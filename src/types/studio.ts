export interface DependencyStatus {
  name: string;
  import_name: string;
  available: boolean;
  version: string | null;
}

export interface HealthResponse {
  status: 'ok' | 'degraded' | string;
  service: string;
  version: string;
  phase: number;
  timestamp_utc: string;
  python_version: string;
  processing_mode: string;
  ai_enabled: boolean;
  upload_implemented?: boolean;
  extraction_implemented: boolean;
  refinement_implemented?: boolean;
  export_implemented?: boolean;
  supported_formats: string[];
  max_upload_mb: number;
  max_image_dim?: number;
  min_image_dim?: number;
  upload_ttl_seconds?: number;
  active_uploads?: number;
  default_export_dpi: number;
  dependencies: DependencyStatus[];
}

export interface UploadImageResponse {
  image_id: string;
  format: 'jpg' | 'png' | 'webp' | string;
  mime_type: string;
  width: number;
  height: number;
  size_bytes: number;
  has_alpha: boolean;
  color_mode: string;
  exif_orientation: number;
  created_at_utc: string;
  expires_at_utc: string;
  image_url: string;
}

export type BackendConnectionState =
  | {
      status: 'checking';
      endpoint: string;
      lastCheckedAt: number | null;
    }
  | {
      status: 'connected';
      endpoint: string;
      latencyMs: number;
      lastCheckedAt: number;
      data: HealthResponse;
    }
  | {
      status: 'offline';
      endpoint: string;
      latencyMs: number | null;
      lastCheckedAt: number;
      error: string;
    };

export type ActiveCanvasTool =
  | 'select'
  | 'pan'
  | 'crop'
  | 'polygon'
  | 'sample_fg'
  | 'sample_bg'
  | 'brush_fg'
  | 'brush_bg'
  | 'mask_restore'
  | 'mask_erase'
  | 'perspective';

export type ExtractionMode = 'color' | 'grabcut';
export type MorphOperation = 'none' | 'open' | 'close';
export type PreviewViewMode = 'source' | 'extracted' | 'mask' | 'overlay' | 'compare';
export type PreviewBackdrop = 'checkerboard' | 'dark' | 'light';
export type RotationDegrees = 0 | 90 | 180 | 270;

export interface WorkflowStep {
  id: string;
  label: string;
  phase: number;
  active: boolean;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PolygonSelection {
  points: Point2D[];
  closed: boolean;
}

export interface SelectionState {
  cropRect: CropRect | null;
  polygon: PolygonSelection | null;
}

export interface SelectionHistory {
  past: SelectionState[];
  present: SelectionState;
  future: SelectionState[];
}

export type CropHandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export interface SampledColor {
  id: string;
  r: number;
  g: number;
  b: number;
  hex: string;
  x: number;
  y: number;
}

export interface BrushStroke {
  id: string;
  label: 'fg' | 'bg';
  radius: number;
  points: Point2D[];
}

export interface ExtractionSettings {
  foregroundTolerance: number;
  backgroundTolerance: number;
  grabcutIterations: number;
  featherRadius: number;
  minComponentArea: number;
  morphOperation: MorphOperation;
  morphKernelSize: number;
  fillHolesMaxArea: number;
}

export interface ExtractionStats {
  foreground_pixels: number;
  region_pixels: number;
  foreground_ratio: number;
  component_count: number;
  result_bbox: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
}

export interface ExtractResponse {
  extraction_id: string;
  image_id: string;
  mode: ExtractionMode;
  width: number;
  height: number;
  confidence: 'high' | 'uncertain' | 'empty';
  warnings: string[];
  stats: ExtractionStats;
  preview_url: string;
  mask_url: string;
  created_at_utc: string;
  expires_at_utc: string;
}

export interface ExtractionPreviewAsset {
  meta: ExtractResponse;
  previewObjectUrl: string;
  previewElement: HTMLImageElement;
  maskObjectUrl: string;
  maskElement: HTMLImageElement;
}

export interface MaskEditStroke {
  id: string;
  mode: 'erase' | 'restore';
  radius: number;
  points: Point2D[];
}

export interface MaskEditHistory {
  past: MaskEditStroke[][];
  present: MaskEditStroke[];
  future: MaskEditStroke[][];
}

export interface PerspectiveState {
  enabled: boolean;
  corners: [Point2D, Point2D, Point2D, Point2D] | null;
}

export interface TransformState {
  rotation: RotationDegrees;
  flipHorizontal: boolean;
  flipVertical: boolean;
}

export interface TightCropState {
  enabled: boolean;
  paddingPx: number;
}

export interface RefineResponse {
  refinement_id: string;
  image_id: string;
  extraction_id: string;
  width: number;
  height: number;
  original_width: number;
  original_height: number;
  foreground_pixels: number;
  is_empty: boolean;
  result_bbox: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
  warnings: string[];
  preview_url: string;
  mask_url: string;
  created_at_utc: string;
  expires_at_utc: string;
}

export interface RefinedPreviewAsset {
  meta: RefineResponse;
  previewObjectUrl: string;
  previewElement: HTMLImageElement;
  maskObjectUrl: string;
  maskElement: HTMLImageElement;
}

export type ServerUploadSync =
  | { status: 'uploading' }
  | {
      status: 'synced';
      imageId: string;
      expiresAtUtc: string;
      mimeType: string;
      hasAlpha: boolean;
      colorMode: string;
      width: number;
      height: number;
      imageUrl: string;
    }
  | {
      status: 'failed';
      error: string;
    };

export interface LoadedImageAsset {
  file: File;
  objectUrl: string;
  element: HTMLImageElement;
  displayName: string;
  format: 'jpg' | 'png' | 'webp';
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  hasAlpha: boolean;
  serverSync: ServerUploadSync;
}

export type ExportUnit = 'in' | 'cm' | 'px';
export type ExportAlignX = 'left' | 'center' | 'right';
export type ExportAlignY = 'top' | 'center' | 'bottom';

export interface ExportConfig {
  unit: ExportUnit;
  width: number;
  height: number;
  ppi: number;
  lockAspect: boolean;
  paddingPx: number;
  alignX: ExportAlignX;
  alignY: ExportAlignY;
  allowUpscale: boolean;
  trimTransparent: boolean;
}

export interface ExportResponse {
  export_id: string;
  artifact_id: string;
  width_px: number;
  height_px: number;
  width_in: number;
  height_in: number;
  width_cm: number;
  height_cm: number;
  ppi: number;
  source_width_px: number;
  source_height_px: number;
  artwork_width_px: number;
  artwork_height_px: number;
  placement: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  padding_px: number;
  align_x: ExportAlignX;
  align_y: ExportAlignY;
  scale_factor: number;
  interpolated: boolean;
  upscaled: boolean;
  resampling_method: string;
  effective_ppi: number;
  has_transparency: boolean;
  file_size_bytes: number;
  warnings: string[];
  download_url: string;
  created_at_utc: string;
  expires_at_utc: string;
}

export interface ExportPreviewAsset {
  meta: ExportResponse;
  previewObjectUrl: string;
  configSnapshot: ExportConfig;
}
