/**
 * NAQSH Print Studio — 100% browser-side OpenCV.js engine controller.
 * Runs all extraction, GrabCut, mask refinement, perspective correction,
 * and print PNG export locally inside a dedicated Web Worker.
 * Photos never leave the visitor's browser. Zero servers, API keys, or AI.
 */

import { encodeRgbaPngWithPpi } from '@/src/lib/pngEncoder';
import type {
  BrushStroke,
  CropRect,
  DependencyStatus,
  ExportConfig,
  ExportResponse,
  ExtractionMode,
  ExtractionSettings,
  ExtractResponse,
  HealthResponse,
  MaskEditStroke,
  PerspectiveState,
  Point2D,
  RefineResponse,
  SampledColor,
  TightCropState,
  TransformState,
  UploadImageResponse,
} from '@/src/types/studio';

export const MAX_EXPORT_DIM = 8192;
export const MAX_EXPORT_PIXELS = 36_000_000;

export interface LocalEngineCapabilities {
  ready: boolean;
  grabCut: boolean;
  labColor: boolean;
  morphology: boolean;
  connectedComponents: boolean;
  contours: boolean;
  feathering: boolean;
  perspective: boolean;
  resize: boolean;
  transform: boolean;
}

export interface HealthCheckResult {
  data: HealthResponse;
  latencyMs: number;
  endpoint: string;
  capabilities: LocalEngineCapabilities;
}

export class EngineError extends Error {
  readonly latencyMs: number;
  readonly endpoint: string;
  readonly statusCode: number | null;

  constructor(
    message: string,
    latencyMs = 0,
    endpoint = 'local://opencv-worker',
    statusCode: number | null = null,
  ) {
    super(message);
    this.name = 'EngineError';
    this.latencyMs = latencyMs;
    this.endpoint = endpoint;
    this.statusCode = statusCode;
  }
}

interface StoredSourceImage {
  imageId: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

interface StoredArtifact {
  id: string;
  imageId: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  mask: Uint8Array;
}

const sourceStore = new Map<string, StoredSourceImage>();
const artifactStore = new Map<string, StoredArtifact>();
let cachedCapabilities: LocalEngineCapabilities | null = null;
let cachedVersion = '5.0.0';

let workerInstance: Worker | null = null;
let requestCounter = 1;
const pendingRequests = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (reason?: unknown) => void;
    timer: number;
  }
>();

function makeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

function rejectAllPending(message: string): void {
  for (const [, pending] of pendingRequests) {
    window.clearTimeout(pending.timer);
    pending.reject(new EngineError(message, 0, 'local://opencv-worker'));
  }
  pendingRequests.clear();
}

function getWorker(): Worker {
  if (typeof window === 'undefined' || typeof Worker !== 'function') {
    throw new EngineError(
      'Web Workers are not supported by this browser. Please use a recent version of Chrome, Edge, Firefox, or Safari.',
      0,
      'local://opencv-worker',
    );
  }
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.instantiate !== 'function') {
    throw new EngineError(
      'WebAssembly is disabled or unsupported in this browser. OpenCV.js requires WebAssembly to run on your device.',
      0,
      'local://opencv-worker',
    );
  }

  if (!workerInstance) {
    const worker = new Worker('/cv-worker.js');
    worker.onmessage = (event: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const msg = event.data;
      if (!msg || typeof msg.id !== 'number') return;
      const pending = pendingRequests.get(msg.id);
      if (!pending) return;
      pendingRequests.delete(msg.id);
      window.clearTimeout(pending.timer);
      if (msg.ok) {
        pending.resolve(msg.result);
      } else {
        pending.reject(new EngineError(msg.error || 'OpenCV.js processing failed.'));
      }
    };
    worker.onerror = (event) => {
      workerInstance = null;
      rejectAllPending(
        event.message
          ? `OpenCV worker error: ${event.message}`
          : 'OpenCV.js worker crashed (possibly due to low device memory). Try a smaller photo.',
      );
    };
    workerInstance = worker;
  }
  return workerInstance;
}

function sendWorkerMessage<T>(
  type: string,
  payload: Record<string, unknown>,
  transferables: Transferable[],
  timeoutMs: number,
): Promise<T> {
  const worker = getWorker();
  const id = requestCounter++;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pendingRequests.delete(id);
      if (workerInstance === worker) {
        worker.terminate();
        workerInstance = null;
      }
      rejectAllPending('OpenCV.js worker timed out and was restarted. Try cropping closer to the artwork.');
      reject(
        new EngineError(
          `Processing timed out after ${Math.round(timeoutMs / 1000)}s. Try narrowing the crop region or reducing GrabCut iterations.`,
        ),
      );
    }, timeoutMs);

    pendingRequests.set(id, {
      resolve: (value) => resolve(value as T),
      reject,
      timer,
    });
    worker.postMessage({ id, type, payload }, transferables);
  });
}

function bufferToCanvasObjectUrl(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<{ objectUrl: string; element: HTMLImageElement }> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      reject(new Error('Could not create 2D Canvas context for preview rendering.'));
      return;
    }
    const copy = new Uint8ClampedArray(rgba.length);
    copy.set(rgba);
    const imgData = new ImageData(copy, width, height);
    ctx.putImageData(imgData, 0, 0);
    canvas.toBlob((blob) => {
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) {
        reject(new Error('Failed to render preview PNG in browser canvas.'));
        return;
      }
      const objectUrl = URL.createObjectURL(blob);
      const element = new Image();
      element.onload = () => resolve({ objectUrl, element });
      element.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Failed to decode generated preview PNG.'));
      };
      element.src = objectUrl;
    }, 'image/png');
  });
}

function grayMaskToPreviewObjectUrl(
  mask: Uint8Array,
  width: number,
  height: number,
): Promise<{ objectUrl: string; element: HTMLImageElement }> {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < mask.length; i++) {
    const v = mask[i];
    const o = i * 4;
    rgba[o] = v;
    rgba[o + 1] = v;
    rgba[o + 2] = v;
    rgba[o + 3] = 255;
  }
  return bufferToCanvasObjectUrl(rgba, width, height);
}

function cloneRgbaBuffer(src: Uint8ClampedArray): ArrayBuffer {
  const copy = new Uint8ClampedArray(src.byteLength);
  copy.set(src);
  return copy.buffer;
}

function cloneMaskBuffer(src: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(src.byteLength);
  copy.set(src);
  return copy.buffer;
}

function capArtifactStore(maxItems = 4): void {
  while (artifactStore.size > maxItems) {
    const firstKey = artifactStore.keys().next().value;
    if (!firstKey) break;
    artifactStore.delete(firstKey);
  }
}

export function getCachedCapabilities(): LocalEngineCapabilities | null {
  return cachedCapabilities;
}

export async function checkLocalEngineHealth(timeoutMs = 30000): Promise<HealthCheckResult> {
  const startedAt = performance.now();
  const result = await sendWorkerMessage<{
    version: string;
    capabilities: LocalEngineCapabilities;
  }>('init', {}, [], timeoutMs);

  const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
  cachedCapabilities = result.capabilities;
  cachedVersion = result.version || '5.0.0';

  const caps = result.capabilities;
  const dependencies: DependencyStatus[] = [
    { name: 'OpenCV.js (WASM)', import_name: 'cv', available: caps.ready, version: cachedVersion },
    { name: 'GrabCut', import_name: 'cv.grabCut', available: caps.grabCut, version: caps.grabCut ? cachedVersion : null },
    { name: 'CIELAB Color', import_name: 'COLOR_RGB2Lab', available: caps.labColor, version: caps.labColor ? cachedVersion : null },
    { name: 'Perspective Warp', import_name: 'warpPerspective', available: caps.perspective, version: caps.perspective ? cachedVersion : null },
    { name: 'Morphology & Holes', import_name: 'morphologyEx', available: caps.morphology && caps.contours, version: caps.morphology ? cachedVersion : null },
    { name: 'Web Worker', import_name: 'Worker', available: typeof Worker === 'function', version: 'browser' },
  ];

  const health: HealthResponse = {
    status: caps.ready ? 'ok' : 'degraded',
    service: 'NAQSH Browser CV Engine',
    version: cachedVersion,
    phase: 6,
    timestamp_utc: new Date().toISOString(),
    python_version: 'On-device WASM',
    processing_mode: 'browser_opencv_wasm',
    ai_enabled: false,
    upload_implemented: true,
    extraction_implemented: caps.ready,
    refinement_implemented: caps.perspective && caps.transform,
    export_implemented: true,
    supported_formats: ['jpg', 'png', 'webp'],
    max_upload_mb: 25,
    max_image_dim: 8192,
    min_image_dim: 16,
    default_export_dpi: 300,
    dependencies,
  };

  return {
    data: health,
    latencyMs,
    endpoint: 'local://opencv-worker',
    capabilities: caps,
  };
}

export async function storeLocalSourceImage(params: {
  file: File;
  element: HTMLImageElement;
  width: number;
  height: number;
  format: 'jpg' | 'png' | 'webp';
  mimeType: string;
  hasAlpha: boolean;
}): Promise<UploadImageResponse> {
  const canvas = document.createElement('canvas');
  canvas.width = params.width;
  canvas.height = params.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new EngineError(
      'Your browser could not allocate a Canvas buffer for this image. Try a smaller resolution photo.',
    );
  }

  let rgba: Uint8ClampedArray;
  try {
    ctx.drawImage(params.element, 0, 0, params.width, params.height);
    const imgData = ctx.getImageData(0, 0, params.width, params.height);
    rgba = new Uint8ClampedArray(imgData.data);
  } catch {
    throw new EngineError(
      'Insufficient browser memory to decode full-resolution pixels. Try resizing the photo under 24 MP.',
    );
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }

  // Keep only the active source photo in memory to avoid tab OOM.
  sourceStore.clear();
  artifactStore.clear();

  const imageId = makeId('img');
  sourceStore.set(imageId, {
    imageId,
    width: params.width,
    height: params.height,
    rgba,
  });

  const now = new Date().toISOString();
  return {
    image_id: imageId,
    format: params.format,
    mime_type: params.mimeType,
    width: params.width,
    height: params.height,
    size_bytes: params.file.size,
    has_alpha: params.hasAlpha,
    color_mode: params.hasAlpha ? 'RGBA' : 'RGB',
    exif_orientation: 1,
    created_at_utc: now,
    expires_at_utc: now,
    image_url: `local://${imageId}`,
  };
}

export function deleteLocalSourceImage(imageId: string): void {
  sourceStore.delete(imageId);
  for (const [key, artifact] of artifactStore) {
    if (artifact.imageId === imageId) artifactStore.delete(key);
  }
}

export interface RunExtractionParams {
  imageId: string;
  mode: ExtractionMode;
  cropRect: CropRect | null;
  polygonPoints: Point2D[] | null;
  fgColors: SampledColor[];
  bgColors: SampledColor[];
  strokes: BrushStroke[];
  settings: ExtractionSettings;
}

export interface LocalExtractionResult {
  meta: ExtractResponse;
  previewObjectUrl: string;
  previewElement: HTMLImageElement;
  maskObjectUrl: string;
  maskElement: HTMLImageElement;
}

export async function runLocalExtraction(
  params: RunExtractionParams,
  timeoutMs = 120000,
): Promise<LocalExtractionResult> {
  const source = sourceStore.get(params.imageId);
  if (!source) {
    throw new EngineError('Source image is no longer in browser memory. Please re-upload your photo.');
  }

  const rgbaCopy = cloneRgbaBuffer(source.rgba);
  const workerRes = await sendWorkerMessage<{
    width: number;
    height: number;
    confidence: 'high' | 'uncertain' | 'empty';
    warnings: string[];
    stats: ExtractResponse['stats'];
    previewBuffer: ArrayBuffer;
    maskBuffer: ArrayBuffer;
  }>(
    'extract',
    {
      width: source.width,
      height: source.height,
      rgbaBuffer: rgbaCopy,
      mode: params.mode,
      region: {
        crop_rect: params.cropRect,
        polygon:
          params.polygonPoints && params.polygonPoints.length >= 3
            ? params.polygonPoints
            : null,
      },
      settings: {
        foreground_colors: params.fgColors.map((c) => ({ r: c.r, g: c.g, b: c.b })),
        foreground_tolerance: params.settings.foregroundTolerance,
        background_colors: params.bgColors.map((c) => ({ r: c.r, g: c.g, b: c.b })),
        background_tolerance: params.settings.backgroundTolerance,
        grabcut_iterations: params.settings.grabcutIterations,
        strokes: params.strokes.map((s) => ({
          label: s.label,
          radius: s.radius,
          points: s.points,
        })),
        feather_radius: params.settings.featherRadius,
        min_component_area: params.settings.minComponentArea,
        morph_operation: params.settings.morphOperation,
        morph_kernel_size: params.settings.morphKernelSize,
        fill_holes_max_area: params.settings.fillHolesMaxArea,
      },
    },
    [rgbaCopy],
    timeoutMs,
  );

  const extractionId = makeId('ext');
  const previewRgba = new Uint8ClampedArray(workerRes.previewBuffer);
  const maskGray = new Uint8Array(workerRes.maskBuffer);

  artifactStore.set(extractionId, {
    id: extractionId,
    imageId: params.imageId,
    width: workerRes.width,
    height: workerRes.height,
    rgba: previewRgba,
    mask: maskGray,
  });
  capArtifactStore(4);

  const [previewImg, maskImg] = await Promise.all([
    bufferToCanvasObjectUrl(previewRgba, workerRes.width, workerRes.height),
    grayMaskToPreviewObjectUrl(maskGray, workerRes.width, workerRes.height),
  ]);

  const now = new Date().toISOString();
  return {
    meta: {
      extraction_id: extractionId,
      image_id: params.imageId,
      mode: params.mode,
      width: workerRes.width,
      height: workerRes.height,
      confidence: workerRes.confidence,
      warnings: workerRes.warnings,
      stats: workerRes.stats,
      preview_url: previewImg.objectUrl,
      mask_url: maskImg.objectUrl,
      created_at_utc: now,
      expires_at_utc: now,
    },
    previewObjectUrl: previewImg.objectUrl,
    previewElement: previewImg.element,
    maskObjectUrl: maskImg.objectUrl,
    maskElement: maskImg.element,
  };
}

export interface RunRefinementParams {
  imageId: string;
  extractionId: string;
  maskEdits: MaskEditStroke[];
  perspective: PerspectiveState;
  transform: TransformState;
  tightCrop: TightCropState;
}

export interface LocalRefinementResult {
  meta: RefineResponse;
  previewObjectUrl: string;
  previewElement: HTMLImageElement;
  maskObjectUrl: string;
  maskElement: HTMLImageElement;
}

export async function runLocalRefinement(
  params: RunRefinementParams,
  timeoutMs = 120000,
): Promise<LocalRefinementResult> {
  const source = sourceStore.get(params.imageId);
  const baseArtifact = artifactStore.get(params.extractionId);
  if (!source) {
    throw new EngineError('Source image is no longer in browser memory. Please re-upload your photo.');
  }
  if (!baseArtifact) {
    throw new EngineError('Base extraction mask is unavailable. Rerun extraction first.');
  }

  const rgbaCopy = cloneRgbaBuffer(source.rgba);
  const maskCopy = cloneMaskBuffer(baseArtifact.mask);

  const workerRes = await sendWorkerMessage<{
    width: number;
    height: number;
    original_width: number;
    original_height: number;
    foreground_pixels: number;
    is_empty: boolean;
    result_bbox: RefineResponse['result_bbox'];
    warnings: string[];
    previewBuffer: ArrayBuffer;
    maskBuffer: ArrayBuffer;
  }>(
    'refine',
    {
      width: source.width,
      height: source.height,
      rgbaBuffer: rgbaCopy,
      baseMaskBuffer: maskCopy,
      maxOutputDim: MAX_EXPORT_DIM,
      mask_edits: params.maskEdits.map((s) => ({
        mode: s.mode,
        radius: s.radius,
        points: s.points,
      })),
      perspective: {
        enabled: params.perspective.enabled,
        corners: params.perspective.enabled ? params.perspective.corners : null,
      },
      transform: {
        rotation: params.transform.rotation,
        flip_horizontal: params.transform.flipHorizontal,
        flip_vertical: params.transform.flipVertical,
      },
      tight_crop: {
        enabled: params.tightCrop.enabled,
        padding_px: params.tightCrop.paddingPx,
      },
    },
    [rgbaCopy, maskCopy],
    timeoutMs,
  );

  const refinementId = makeId('ref');
  const previewRgba = new Uint8ClampedArray(workerRes.previewBuffer);
  const maskGray = new Uint8Array(workerRes.maskBuffer);

  artifactStore.set(refinementId, {
    id: refinementId,
    imageId: params.imageId,
    width: workerRes.width,
    height: workerRes.height,
    rgba: previewRgba,
    mask: maskGray,
  });
  capArtifactStore(4);

  const [previewImg, maskImg] = await Promise.all([
    bufferToCanvasObjectUrl(previewRgba, workerRes.width, workerRes.height),
    grayMaskToPreviewObjectUrl(maskGray, workerRes.width, workerRes.height),
  ]);

  const now = new Date().toISOString();
  return {
    meta: {
      refinement_id: refinementId,
      image_id: params.imageId,
      extraction_id: params.extractionId,
      width: workerRes.width,
      height: workerRes.height,
      original_width: workerRes.original_width,
      original_height: workerRes.original_height,
      foreground_pixels: workerRes.foreground_pixels,
      is_empty: workerRes.is_empty,
      result_bbox: workerRes.result_bbox,
      warnings: workerRes.warnings,
      preview_url: previewImg.objectUrl,
      mask_url: maskImg.objectUrl,
      created_at_utc: now,
      expires_at_utc: now,
    },
    previewObjectUrl: previewImg.objectUrl,
    previewElement: previewImg.element,
    maskObjectUrl: maskImg.objectUrl,
    maskElement: maskImg.element,
  };
}

export interface LocalExportResult {
  meta: ExportResponse;
  previewObjectUrl: string;
}

export async function runLocalExport(
  artifactId: string,
  config: ExportConfig,
  timeoutMs = 120000,
): Promise<LocalExportResult> {
  const artifact = artifactStore.get(artifactId);
  if (!artifact) {
    throw new EngineError('Artwork mask is no longer in browser memory. Rerun extraction first.');
  }

  const rgbaCopy = cloneRgbaBuffer(artifact.rgba);
  const workerRes = await sendWorkerMessage<{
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
    placement: ExportResponse['placement'];
    padding_px: number;
    align_x: ExportConfig['alignX'];
    align_y: ExportConfig['alignY'];
    scale_factor: number;
    interpolated: boolean;
    upscaled: boolean;
    resampling_method: string;
    effective_ppi: number;
    has_transparency: boolean;
    warnings: string[];
    rgbaBuffer: ArrayBuffer;
  }>(
    'export',
    {
      width: artifact.width,
      height: artifact.height,
      rgbaBuffer: rgbaCopy,
      unit: config.unit,
      targetWidth: config.width,
      targetHeight: config.height,
      ppi: config.ppi,
      padding_px: config.paddingPx,
      align_x: config.alignX,
      align_y: config.alignY,
      allow_upscale: config.allowUpscale,
      trim_transparent: config.trimTransparent,
      maxDim: MAX_EXPORT_DIM,
      maxPixels: MAX_EXPORT_PIXELS,
    },
    [rgbaCopy],
    timeoutMs,
  );

  const exportRgba = new Uint8ClampedArray(workerRes.rgbaBuffer);
  const pngBytes = await encodeRgbaPngWithPpi(
    exportRgba,
    workerRes.width_px,
    workerRes.height_px,
    workerRes.ppi,
  );
  const blobBuffer = new ArrayBuffer(pngBytes.byteLength);
  new Uint8Array(blobBuffer).set(pngBytes);
  const blob = new Blob([blobBuffer], { type: 'image/png' });
  const objectUrl = URL.createObjectURL(blob);
  const exportId = makeId('exp');
  const now = new Date().toISOString();

  return {
    meta: {
      export_id: exportId,
      artifact_id: artifactId,
      width_px: workerRes.width_px,
      height_px: workerRes.height_px,
      width_in: workerRes.width_in,
      height_in: workerRes.height_in,
      width_cm: workerRes.width_cm,
      height_cm: workerRes.height_cm,
      ppi: workerRes.ppi,
      source_width_px: workerRes.source_width_px,
      source_height_px: workerRes.source_height_px,
      artwork_width_px: workerRes.artwork_width_px,
      artwork_height_px: workerRes.artwork_height_px,
      placement: workerRes.placement,
      padding_px: workerRes.padding_px,
      align_x: workerRes.align_x,
      align_y: workerRes.align_y,
      scale_factor: workerRes.scale_factor,
      interpolated: workerRes.interpolated,
      upscaled: workerRes.upscaled,
      resampling_method: workerRes.resampling_method,
      effective_ppi: workerRes.effective_ppi,
      has_transparency: workerRes.has_transparency,
      file_size_bytes: pngBytes.byteLength,
      warnings: workerRes.warnings,
      download_url: objectUrl,
      created_at_utc: now,
      expires_at_utc: now,
    },
    previewObjectUrl: objectUrl,
  };
}
