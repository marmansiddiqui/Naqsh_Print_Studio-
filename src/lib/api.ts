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

const RAW_BASE_URL =
  ((import.meta as { env?: { VITE_API_BASE_URL?: string } }).env?.VITE_API_BASE_URL) ?? '/api';
export const API_BASE_URL = RAW_BASE_URL.trim().replace(/\/+$/, '') || '/api';
export const SESSION_HEADER = 'X-Session-Token';
export const HEALTH_ENDPOINT = `${API_BASE_URL}/health`;
export const SESSION_ENDPOINT = `${API_BASE_URL}/session`;
export const UPLOADS_ENDPOINT = `${API_BASE_URL}/uploads`;
export const EXTRACT_ENDPOINT = `${API_BASE_URL}/extract`;
export const REFINE_ENDPOINT = `${API_BASE_URL}/refine`;
export const EXPORT_ENDPOINT = `${API_BASE_URL}/export`;

const SESSION_STORAGE_KEY = 'naqsh_session_token_v1';
const SESSION_EXPIRY_KEY = 'naqsh_session_expiry_v1';
const SESSION_SAFETY_BUFFER_MS = 30_000;

let cachedSessionToken: string | null = null;
let cachedSessionExpiryMs = 0;
let pendingSessionPromise: Promise<string> | null = null;

function readStoredSession(): { token: string; expiryMs: number } | null {
  if (cachedSessionToken && Date.now() + SESSION_SAFETY_BUFFER_MS < cachedSessionExpiryMs) {
    return { token: cachedSessionToken, expiryMs: cachedSessionExpiryMs };
  }
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const token = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    const rawExpiry = window.sessionStorage.getItem(SESSION_EXPIRY_KEY);
    const expiryMs = rawExpiry ? Number(rawExpiry) : 0;
    if (token && Number.isFinite(expiryMs) && Date.now() + SESSION_SAFETY_BUFFER_MS < expiryMs) {
      cachedSessionToken = token;
      cachedSessionExpiryMs = expiryMs;
      return { token, expiryMs };
    }
  } catch {
    // Ignore storage access errors (private browsing, restricted frames).
  }
  return null;
}

function writeStoredSession(token: string, expiryMs: number): void {
  cachedSessionToken = token;
  cachedSessionExpiryMs = expiryMs;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, token);
      window.sessionStorage.setItem(SESSION_EXPIRY_KEY, String(expiryMs));
    }
  } catch {
    // In-memory session still works for the current page lifetime.
  }
}

export function clearCachedSession(): void {
  cachedSessionToken = null;
  cachedSessionExpiryMs = 0;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
      window.sessionStorage.removeItem(SESSION_EXPIRY_KEY);
    }
  } catch {
    // Ignore storage errors.
  }
}

export function resolveApiAssetUrl(path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalized}`;
}

function isDependencyStatus(value: unknown): value is DependencyStatus {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.name === 'string' &&
    typeof item.import_name === 'string' &&
    typeof item.available === 'boolean' &&
    (item.version === null || typeof item.version === 'string')
  );
}

function isHealthResponse(value: unknown): value is HealthResponse {
  if (typeof value !== 'object' || value === null) return false;
  const data = value as Record<string, unknown>;
  return (
    typeof data.status === 'string' &&
    typeof data.service === 'string' &&
    typeof data.version === 'string' &&
    typeof data.phase === 'number' &&
    typeof data.timestamp_utc === 'string' &&
    typeof data.python_version === 'string' &&
    typeof data.processing_mode === 'string' &&
    typeof data.ai_enabled === 'boolean' &&
    typeof data.extraction_implemented === 'boolean' &&
    Array.isArray(data.supported_formats) &&
    data.supported_formats.every((fmt) => typeof fmt === 'string') &&
    typeof data.max_upload_mb === 'number' &&
    typeof data.default_export_dpi === 'number' &&
    Array.isArray(data.dependencies) &&
    data.dependencies.every(isDependencyStatus)
  );
}

function isUploadImageResponse(value: unknown): value is UploadImageResponse {
  if (typeof value !== 'object' || value === null) return false;
  const data = value as Record<string, unknown>;
  return (
    typeof data.image_id === 'string' &&
    typeof data.format === 'string' &&
    typeof data.mime_type === 'string' &&
    typeof data.width === 'number' &&
    typeof data.height === 'number' &&
    typeof data.size_bytes === 'number' &&
    typeof data.has_alpha === 'boolean' &&
    typeof data.color_mode === 'string' &&
    typeof data.exif_orientation === 'number' &&
    typeof data.created_at_utc === 'string' &&
    typeof data.expires_at_utc === 'string' &&
    typeof data.image_url === 'string'
  );
}

function isExtractResponse(value: unknown): value is ExtractResponse {
  if (typeof value !== 'object' || value === null) return false;
  const data = value as Record<string, unknown>;
  const stats = data.stats as Record<string, unknown> | undefined;
  return (
    typeof data.extraction_id === 'string' &&
    typeof data.image_id === 'string' &&
    (data.mode === 'color' || data.mode === 'grabcut') &&
    typeof data.width === 'number' &&
    typeof data.height === 'number' &&
    (data.confidence === 'high' || data.confidence === 'uncertain' || data.confidence === 'empty') &&
    Array.isArray(data.warnings) &&
    typeof data.preview_url === 'string' &&
    typeof data.mask_url === 'string' &&
    typeof stats === 'object' &&
    stats !== null &&
    typeof stats.foreground_pixels === 'number' &&
    typeof stats.region_pixels === 'number' &&
    typeof stats.foreground_ratio === 'number' &&
    typeof stats.component_count === 'number'
  );
}

export interface HealthCheckResult {
  data: HealthResponse;
  latencyMs: number;
  endpoint: string;
}

export class BackendError extends Error {
  readonly latencyMs: number;
  readonly endpoint: string;
  readonly statusCode: number | null;

  constructor(
    message: string,
    latencyMs: number,
    endpoint: string,
    statusCode: number | null = null,
  ) {
    super(message);
    this.name = 'BackendError';
    this.latencyMs = latencyMs;
    this.endpoint = endpoint;
    this.statusCode = statusCode;
  }
}

async function extractErrorDetail(response: Response, fallback: string): Promise<string> {
  if (response.status === 429) {
    const retryAfter = response.headers.get('Retry-After');
    return retryAfter
      ? `Too many requests right now. Please wait ${retryAfter} seconds and try again.`
      : 'Too many requests right now. Please wait a moment and try again.';
  }
  if (response.status === 503) {
    return 'Processing server is temporarily at capacity. Please wait a few seconds and retry.';
  }
  if (response.status === 504) {
    return 'Image processing timed out. Try cropping closer to the artwork and retry.';
  }
  if (response.status === 507) {
    return 'Temporary server storage is full right now. Please wait a few minutes and try again.';
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      const payload = (await response.json()) as { detail?: unknown };
      if (typeof payload.detail === 'string' && payload.detail.trim()) {
        return payload.detail;
      }
      if (Array.isArray(payload.detail) && payload.detail.length > 0) {
        const first = payload.detail[0] as { msg?: unknown };
        if (typeof first?.msg === 'string') {
          return first.msg;
        }
      }
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export async function ensureSessionToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh) {
    const existing = readStoredSession();
    if (existing) return existing.token;
  } else {
    clearCachedSession();
  }

  if (pendingSessionPromise) return pendingSessionPromise;

  pendingSessionPromise = (async () => {
    const startedAt = performance.now();
    const response = await fetch(SESSION_ENDPOINT, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (!response.ok) {
      const detail = await extractErrorDetail(
        response,
        `Could not start a private session (HTTP ${response.status}).`,
      );
      throw new BackendError(detail, latencyMs, SESSION_ENDPOINT, response.status);
    }
    const payload = (await response.json()) as {
      session_token?: unknown;
      ttl_seconds?: unknown;
    };
    if (typeof payload.session_token !== 'string' || !payload.session_token) {
      throw new BackendError(
        'Session endpoint returned an invalid response.',
        latencyMs,
        SESSION_ENDPOINT,
        response.status,
      );
    }
    const ttlSeconds =
      typeof payload.ttl_seconds === 'number' && payload.ttl_seconds > 0
        ? payload.ttl_seconds
        : 3600;
    writeStoredSession(payload.session_token, Date.now() + ttlSeconds * 1000);
    return payload.session_token;
  })().finally(() => {
    pendingSessionPromise = null;
  });

  return pendingSessionPromise;
}

export async function clearBackendSession(): Promise<void> {
  const existing = readStoredSession();
  clearCachedSession();
  if (!existing) return;
  try {
    await fetch(SESSION_ENDPOINT, {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
        [SESSION_HEADER]: existing.token,
      },
    });
  } catch {
    // Best-effort cleanup when backend is unreachable.
  }
}

export async function fetchBackendHealth(timeoutMs = 8000): Promise<HealthCheckResult> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = performance.now();

  try {
    const response = await fetch(HEALTH_ENDPOINT, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    });

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

    if (!response.ok) {
      const hint =
        response.status >= 500
          ? 'The image processing backend is currently unreachable or starting up.'
          : `Unexpected HTTP ${response.status} response.`;
      throw new BackendError(
        `Health check returned HTTP ${response.status}. ${hint}`,
        latencyMs,
        HEALTH_ENDPOINT,
        response.status,
      );
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      throw new BackendError(
        'Received a non-JSON response from /health. Check VITE_API_BASE_URL or the proxy settings.',
        latencyMs,
        HEALTH_ENDPOINT,
        response.status,
      );
    }

    const payload: unknown = await response.json();
    if (!isHealthResponse(payload)) {
      throw new BackendError(
        'The /health endpoint responded with an unexpected payload format.',
        latencyMs,
        HEALTH_ENDPOINT,
        response.status,
      );
    }

    return {
      data: payload,
      latencyMs,
      endpoint: HEALTH_ENDPOINT,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (err instanceof BackendError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new BackendError(
        `Request to ${HEALTH_ENDPOINT} timed out after ${timeoutMs / 1000}s.`,
        latencyMs,
        HEALTH_ENDPOINT,
      );
    }
    throw new BackendError(
      `Cannot connect to ${HEALTH_ENDPOINT}. Configure VITE_API_BASE_URL or ensure the backend service is running.`,
      latencyMs,
      HEALTH_ENDPOINT,
    );
  } finally {
    window.clearTimeout(timer);
  }
}

export async function uploadImageToBackend(
  file: File,
  timeoutMs = 45000,
): Promise<UploadImageResponse> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = performance.now();

  try {
    const attemptUpload = async (forceNewSession: boolean) => {
      const token = await ensureSessionToken(forceNewSession);
      const formData = new FormData();
      formData.append('file', file, file.name);
      return fetch(UPLOADS_ENDPOINT, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          [SESSION_HEADER]: token,
        },
        body: formData,
        signal: controller.signal,
      });
    };

    let response = await attemptUpload(false);
    if (response.status === 401) {
      response = await attemptUpload(true);
    }

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

    if (!response.ok) {
      const fallback =
        response.status >= 500
          ? 'Image processing server is unreachable right now.'
          : `Upload rejected with HTTP ${response.status}.`;
      const detail = await extractErrorDetail(response, fallback);
      throw new BackendError(detail, latencyMs, UPLOADS_ENDPOINT, response.status);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      throw new BackendError(
        'Unexpected non-JSON response from upload endpoint.',
        latencyMs,
        UPLOADS_ENDPOINT,
        response.status,
      );
    }

    const payload: unknown = await response.json();
    if (!isUploadImageResponse(payload)) {
      throw new BackendError(
        'Upload endpoint returned an unexpected response shape.',
        latencyMs,
        UPLOADS_ENDPOINT,
        response.status,
      );
    }

    return payload;
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (err instanceof BackendError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new BackendError(
        `Upload timed out after ${timeoutMs / 1000}s.`,
        latencyMs,
        UPLOADS_ENDPOINT,
      );
    }
    throw new BackendError(
      'Backend unavailable — image is loaded locally in the canvas until the processing server is online.',
      latencyMs,
      UPLOADS_ENDPOINT,
    );
  } finally {
    window.clearTimeout(timer);
  }
}

export async function deleteBackendUpload(imageId: string): Promise<void> {
  const existing = readStoredSession();
  if (!existing) return;
  try {
    await fetch(`${UPLOADS_ENDPOINT}/${encodeURIComponent(imageId)}`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
        [SESSION_HEADER]: existing.token,
      },
    });
  } catch {
    // Best-effort cleanup when backend is offline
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

export async function runBackendExtraction(
  params: RunExtractionParams,
  timeoutMs = 120000,
): Promise<ExtractResponse> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = performance.now();

  const body = {
    image_id: params.imageId,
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
  };

  try {
    const token = await ensureSessionToken();
    const response = await fetch(EXTRACT_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        [SESSION_HEADER]: token,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

    if (response.status === 401) {
      clearCachedSession();
      throw new BackendError(
        'Your temporary session expired. Please re-upload your photo to continue.',
        latencyMs,
        EXTRACT_ENDPOINT,
        401,
      );
    }

    if (!response.ok) {
      const fallback =
        response.status >= 500
          ? 'OpenCV extraction backend is temporarily unavailable.'
          : `Extraction failed with HTTP ${response.status}.`;
      const detail = await extractErrorDetail(response, fallback);
      throw new BackendError(detail, latencyMs, EXTRACT_ENDPOINT, response.status);
    }

    const payload: unknown = await response.json();
    if (!isExtractResponse(payload)) {
      throw new BackendError(
        'Extraction endpoint returned an unexpected payload.',
        latencyMs,
        EXTRACT_ENDPOINT,
        response.status,
      );
    }

    return payload;
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (err instanceof BackendError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new BackendError(
        'Extraction timed out. Try narrowing the crop region or reducing GrabCut iterations.',
        latencyMs,
        EXTRACT_ENDPOINT,
      );
    }
    throw new BackendError(
      'Image processing backend is currently offline. Please try again once it is running.',
      latencyMs,
      EXTRACT_ENDPOINT,
    );
  } finally {
    window.clearTimeout(timer);
  }
}

export function isRefineResponse(value: unknown): value is RefineResponse {
  if (typeof value !== 'object' || value === null) return false;
  const data = value as Record<string, unknown>;
  return (
    typeof data.refinement_id === 'string' &&
    typeof data.image_id === 'string' &&
    typeof data.extraction_id === 'string' &&
    typeof data.width === 'number' &&
    typeof data.height === 'number' &&
    typeof data.original_width === 'number' &&
    typeof data.original_height === 'number' &&
    typeof data.foreground_pixels === 'number' &&
    typeof data.is_empty === 'boolean' &&
    Array.isArray(data.warnings) &&
    typeof data.preview_url === 'string' &&
    typeof data.mask_url === 'string'
  );
}

export interface RunRefinementParams {
  imageId: string;
  extractionId: string;
  maskEdits: MaskEditStroke[];
  perspective: PerspectiveState;
  transform: TransformState;
  tightCrop: TightCropState;
}

export async function runBackendRefinement(
  params: RunRefinementParams,
  timeoutMs = 120000,
): Promise<RefineResponse> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = performance.now();

  const body = {
    image_id: params.imageId,
    extraction_id: params.extractionId,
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
  };

  try {
    const token = await ensureSessionToken();
    const response = await fetch(REFINE_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        [SESSION_HEADER]: token,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

    if (response.status === 401) {
      clearCachedSession();
      throw new BackendError(
        'Your temporary session expired. Please re-upload your photo to continue.',
        latencyMs,
        REFINE_ENDPOINT,
        401,
      );
    }

    if (!response.ok) {
      const fallback =
        response.status >= 500
          ? 'OpenCV refinement backend is temporarily unavailable.'
          : `Refinement failed with HTTP ${response.status}.`;
      const detail = await extractErrorDetail(response, fallback);
      throw new BackendError(detail, latencyMs, REFINE_ENDPOINT, response.status);
    }

    const payload: unknown = await response.json();
    if (!isRefineResponse(payload)) {
      throw new BackendError(
        'Refinement endpoint returned an unexpected payload.',
        latencyMs,
        REFINE_ENDPOINT,
        response.status,
      );
    }

    return payload;
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (err instanceof BackendError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new BackendError(
        'Refinement timed out. Try reducing mask stroke count or image dimensions.',
        latencyMs,
        REFINE_ENDPOINT,
      );
    }
    throw new BackendError(
      'Image processing backend is currently offline. Please try again once it is running.',
      latencyMs,
      REFINE_ENDPOINT,
    );
  } finally {
    window.clearTimeout(timer);
  }
}

export function isExportResponse(value: unknown): value is ExportResponse {
  if (typeof value !== 'object' || value === null) return false;
  const data = value as Record<string, unknown>;
  return (
    typeof data.export_id === 'string' &&
    typeof data.artifact_id === 'string' &&
    typeof data.width_px === 'number' &&
    typeof data.height_px === 'number' &&
    typeof data.ppi === 'number' &&
    typeof data.artwork_width_px === 'number' &&
    typeof data.artwork_height_px === 'number' &&
    typeof data.has_transparency === 'boolean' &&
    typeof data.interpolated === 'boolean' &&
    typeof data.upscaled === 'boolean' &&
    typeof data.file_size_bytes === 'number' &&
    Array.isArray(data.warnings) &&
    typeof data.download_url === 'string'
  );
}

export async function runBackendExport(
  artifactId: string,
  config: ExportConfig,
  timeoutMs = 120000,
): Promise<ExportResponse> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = performance.now();

  const body = {
    artifact_id: artifactId,
    unit: config.unit,
    width: config.width,
    height: config.height,
    ppi: config.ppi,
    padding_px: config.paddingPx,
    align_x: config.alignX,
    align_y: config.alignY,
    allow_upscale: config.allowUpscale,
    trim_transparent: config.trimTransparent,
  };

  try {
    const token = await ensureSessionToken();
    const response = await fetch(EXPORT_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        [SESSION_HEADER]: token,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

    if (response.status === 401) {
      clearCachedSession();
      throw new BackendError(
        'Your temporary session expired. Please re-upload your photo to continue.',
        latencyMs,
        EXPORT_ENDPOINT,
        401,
      );
    }

    if (!response.ok) {
      const fallback =
        response.status >= 500
          ? 'Print export backend is temporarily unavailable.'
          : `Export failed with HTTP ${response.status}.`;
      const detail = await extractErrorDetail(response, fallback);
      throw new BackendError(detail, latencyMs, EXPORT_ENDPOINT, response.status);
    }

    const payload: unknown = await response.json();
    if (!isExportResponse(payload)) {
      throw new BackendError(
        'Export endpoint returned an unexpected payload.',
        latencyMs,
        EXPORT_ENDPOINT,
        response.status,
      );
    }

    return payload;
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (err instanceof BackendError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new BackendError(
        'Print export timed out. Try reducing the canvas dimensions or padding.',
        latencyMs,
        EXPORT_ENDPOINT,
      );
    }
    throw new BackendError(
      'Image processing backend is currently offline. Please try again once it is running.',
      latencyMs,
      EXPORT_ENDPOINT,
    );
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchPngAssetAsImage(
  apiPath: string,
): Promise<{ objectUrl: string; element: HTMLImageElement }> {
  const url = resolveApiAssetUrl(apiPath);
  const token = await ensureSessionToken();
  const response = await fetch(url, {
    cache: 'no-store',
    headers: { [SESSION_HEADER]: token },
  });
  if (response.status === 401) {
    clearCachedSession();
    throw new Error('Your temporary session expired. Please re-upload your photo.');
  }
  if (!response.ok) {
    const detail = await extractErrorDetail(
      response,
      `Could not load processed PNG (HTTP ${response.status}).`,
    );
    throw new Error(detail);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const element = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode processed PNG.'));
      img.src = objectUrl;
    });
    return { objectUrl, element };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}
