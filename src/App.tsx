/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ExportModal } from '@/src/components/ExportModal';
import { LeftToolbar } from '@/src/components/LeftToolbar';
import { RightInspector } from '@/src/components/RightInspector';
import {
  ARTBOARD_HEIGHT,
  ARTBOARD_WIDTH,
  StudioCanvas,
} from '@/src/components/StudioCanvas';
import { StudioHeader } from '@/src/components/StudioHeader';
import {
  BackendError,
  deleteBackendUpload,
  fetchBackendHealth,
  fetchPngAssetAsImage,
  HEALTH_ENDPOINT,
  runBackendExport,
  runBackendExtraction,
  runBackendRefinement,
  uploadImageToBackend,
} from '@/src/lib/api';
import { validateAndDecodeImageFile } from '@/src/lib/imageValidation';
import {
  createInitialMaskHistory,
  hasMaskEdits,
  pushMaskStroke,
  redoMaskHistory,
  resetMaskHistory,
  undoMaskHistory,
} from '@/src/lib/maskHistory';
import { createDefaultPerspectiveCorners } from '@/src/lib/perspective';
import {
  createInitialSelectionHistory,
  hasAnySelection,
  pushSelectionHistory,
  redoSelectionHistory,
  resetSelectionHistory,
  undoSelectionHistory,
} from '@/src/lib/selectionHistory';
import type {
  ActiveCanvasTool,
  BackendConnectionState,
  BrushStroke,
  CropRect,
  ExportConfig,
  ExportPreviewAsset,
  ExtractionMode,
  ExtractionPreviewAsset,
  ExtractionSettings,
  LoadedImageAsset,
  MaskEditHistory,
  MaskEditStroke,
  PerspectiveState,
  Point2D,
  PolygonSelection,
  PreviewBackdrop,
  PreviewViewMode,
  RefinedPreviewAsset,
  RotationDegrees,
  SampledColor,
  SelectionHistory,
  TightCropState,
  TransformState,
} from '@/src/types/studio';

const MIN_SCALE = 0.08;
const MAX_SCALE = 12;

const DEFAULT_EXTRACTION_SETTINGS: ExtractionSettings = {
  foregroundTolerance: 22,
  backgroundTolerance: 16,
  grabcutIterations: 5,
  featherRadius: 0,
  minComponentArea: 0,
  morphOperation: 'none',
  morphKernelSize: 3,
  fillHolesMaxArea: 0,
};

const DEFAULT_TRANSFORM: TransformState = {
  rotation: 0,
  flipHorizontal: false,
  flipVertical: false,
};

const DEFAULT_TIGHT_CROP: TightCropState = {
  enabled: false,
  paddingPx: 16,
};

const DEFAULT_EXPORT_CONFIG: ExportConfig = {
  unit: 'in',
  width: 12,
  height: 16,
  ppi: 300,
  lockAspect: true,
  paddingPx: 0,
  alignX: 'center',
  alignY: 'center',
  allowUpscale: true,
  trimTransparent: true,
};

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export default function App() {
  const [activeTool, setActiveTool] = useState<ActiveCanvasTool>('pan');
  const [spacePanActive, setSpacePanActive] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [scale, setScale] = useState(0.8);
  const [position, setPosition] = useState<Point2D>({ x: 140, y: 56 });
  const [imageAsset, setImageAsset] = useState<LoadedImageAsset | null>(null);
  const [isDecoding, setIsDecoding] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [cursorImage, setCursorImage] = useState<Point2D | null>(null);
  const [history, setHistory] = useState<SelectionHistory>(() =>
    createInitialSelectionHistory(),
  );

  // Phase 3 extraction state
  const [extractionMode, setExtractionMode] = useState<ExtractionMode>('color');
  const [extractionSettings, setExtractionSettings] = useState<ExtractionSettings>(
    DEFAULT_EXTRACTION_SETTINGS,
  );
  const [fgColors, setFgColors] = useState<SampledColor[]>([]);
  const [bgColors, setBgColors] = useState<SampledColor[]>([]);
  const [strokes, setStrokes] = useState<BrushStroke[]>([]);
  const [brushRadius, setBrushRadius] = useState(20);
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractionError, setExtractionError] = useState<string | null>(null);
  const [extractionPreview, setExtractionPreview] = useState<ExtractionPreviewAsset | null>(null);
  const [viewMode, setViewMode] = useState<PreviewViewMode>('source');

  // Phase 4 non-destructive refinement state
  const [maskHistory, setMaskHistory] = useState<MaskEditHistory>(() =>
    createInitialMaskHistory(),
  );
  const [maskBrushRadius, setMaskBrushRadius] = useState(22);
  const [backdrop, setBackdrop] = useState<PreviewBackdrop>('checkerboard');
  const [compareSplit, setCompareSplit] = useState(0.5);
  const [perspective, setPerspective] = useState<PerspectiveState>({
    enabled: false,
    corners: null,
  });
  const [transform, setTransform] = useState<TransformState>(DEFAULT_TRANSFORM);
  const [tightCrop, setTightCrop] = useState<TightCropState>(DEFAULT_TIGHT_CROP);
  const [isRefining, setIsRefining] = useState(false);
  const [refinementError, setRefinementError] = useState<string | null>(null);
  const [refinedPreview, setRefinedPreview] = useState<RefinedPreviewAsset | null>(null);
  const [hasPendingRefinement, setHasPendingRefinement] = useState(false);

  // Phase 5 print export state
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [exportConfig, setExportConfig] = useState<ExportConfig>(DEFAULT_EXPORT_CONFIG);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportPreview, setExportPreview] = useState<ExportPreviewAsset | null>(null);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  const containerSizeRef = useRef({ width: 800, height: 600 });
  const didInitialFitRef = useRef(false);
  const connectionSectionRef = useRef<HTMLElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  const previewUrlsRef = useRef<{ preview: string | null; mask: string | null }>({
    preview: null,
    mask: null,
  });
  const refinedUrlsRef = useRef<{ preview: string | null; mask: string | null }>({
    preview: null,
    mask: null,
  });
  const exportUrlRef = useRef<string | null>(null);
  const sourcePixelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sourcePixelScaleRef = useRef<number>(1);
  const uploadTokenRef = useRef(0);

  const [connection, setConnection] = useState<BackendConnectionState>({
    status: 'checking',
    endpoint: HEALTH_ENDPOINT,
    lastCheckedAt: null,
  });

  const revokePreviewUrls = useCallback(() => {
    if (previewUrlsRef.current.preview) URL.revokeObjectURL(previewUrlsRef.current.preview);
    if (previewUrlsRef.current.mask) URL.revokeObjectURL(previewUrlsRef.current.mask);
    previewUrlsRef.current = { preview: null, mask: null };
  }, []);

  const revokeRefinedUrls = useCallback(() => {
    if (refinedUrlsRef.current.preview) URL.revokeObjectURL(refinedUrlsRef.current.preview);
    if (refinedUrlsRef.current.mask) URL.revokeObjectURL(refinedUrlsRef.current.mask);
    refinedUrlsRef.current = { preview: null, mask: null };
  }, []);

  const revokeExportUrl = useCallback(() => {
    if (exportUrlRef.current) URL.revokeObjectURL(exportUrlRef.current);
    exportUrlRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      if (activeObjectUrlRef.current) URL.revokeObjectURL(activeObjectUrlRef.current);
      revokePreviewUrls();
      revokeRefinedUrls();
      revokeExportUrl();
    };
  }, [revokeExportUrl, revokePreviewUrls, revokeRefinedUrls]);

  const checkHealth = useCallback(async () => {
    setConnection((prev) => ({
      status: 'checking',
      endpoint: HEALTH_ENDPOINT,
      lastCheckedAt: prev.lastCheckedAt,
    }));

    try {
      const result = await fetchBackendHealth();
      setConnection({
        status: 'connected',
        endpoint: result.endpoint,
        latencyMs: result.latencyMs,
        lastCheckedAt: Date.now(),
        data: result.data,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to reach the FastAPI /health endpoint.';
      const latencyMs = err instanceof BackendError ? err.latencyMs : null;
      setConnection({
        status: 'offline',
        endpoint: HEALTH_ENDPOINT,
        latencyMs,
        lastCheckedAt: Date.now(),
        error: message,
      });
    }
  }, []);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  const fitContent = useCallback(
    (targetW?: number, targetH?: number) => {
      const { width, height } = containerSizeRef.current;
      const w = targetW ?? imageAsset?.width ?? ARTBOARD_WIDTH;
      const h = targetH ?? imageAsset?.height ?? ARTBOARD_HEIGHT;
      const padX = width < 520 ? 32 : 110;
      const padY = height < 520 ? 72 : 120;
      const maxFitScale = imageAsset || targetW ? 2 : 1.1;
      const nextScale = Math.min(
        maxFitScale,
        Math.max(MIN_SCALE, Math.min((width - padX) / w, (height - padY) / h)),
      );
      setScale(nextScale);
      setPosition({
        x: Math.round((width - w * nextScale) / 2),
        y: Math.round((height - h * nextScale) / 2),
      });
    },
    [imageAsset],
  );

  const handleContainerSizeChange = useCallback(
    (size: { width: number; height: number }) => {
      containerSizeRef.current = size;
      if (!didInitialFitRef.current) {
        didInitialFitRef.current = true;
        fitContent();
      }
    },
    [fitContent],
  );

  const syncFileToBackend = useCallback(
    async (file: File, token: number) => {
      try {
        const uploaded = await uploadImageToBackend(file);
        if (uploadTokenRef.current !== token) {
          void deleteBackendUpload(uploaded.image_id);
          return;
        }
        setImageAsset((prev) => {
          if (!prev || prev.file !== file) return prev;
          return {
            ...prev,
            hasAlpha: uploaded.has_alpha,
            serverSync: {
              status: 'synced',
              imageId: uploaded.image_id,
              expiresAtUtc: uploaded.expires_at_utc,
              mimeType: uploaded.mime_type,
              hasAlpha: uploaded.has_alpha,
              colorMode: uploaded.color_mode,
              width: uploaded.width,
              height: uploaded.height,
              imageUrl: uploaded.image_url,
            },
          };
        });
        void checkHealth();
      } catch (err) {
        if (uploadTokenRef.current !== token) return;
        const message =
          err instanceof Error ? err.message : 'Could not upload file to the FastAPI backend.';
        setImageAsset((prev) => {
          if (!prev || prev.file !== file) return prev;
          return {
            ...prev,
            serverSync: { status: 'failed', error: message },
          };
        });
      }
    },
    [checkHealth],
  );

  const resetRefinementState = useCallback(
    (width?: number, height?: number) => {
      revokeRefinedUrls();
      revokeExportUrl();
      setMaskHistory(createInitialMaskHistory());
      setRefinedPreview(null);
      setRefinementError(null);
      setHasPendingRefinement(false);
      setExportPreview(null);
      setExportError(null);
      setIsExportOpen(false);
      setTransform(DEFAULT_TRANSFORM);
      setTightCrop(DEFAULT_TIGHT_CROP);
      setPerspective({
        enabled: false,
        corners: width && height ? createDefaultPerspectiveCorners(width, height) : null,
      });
    },
    [revokeExportUrl, revokeRefinedUrls],
  );

  const handleFileSelected = useCallback(
    async (file: File) => {
      setUploadError(null);
      setExtractionError(null);
      setIsDecoding(true);

      try {
        const validated = await validateAndDecodeImageFile(file);

        // Cache RGB pixels for eyedropper sampling (cap offscreen canvas at 16 MP for mobile
        // Safari compatibility while keeping the uploaded File untouched at full resolution).
        const maxSamplePixels = 16_000_000;
        const totalPixels = validated.width * validated.height;
        const sampleScale =
          totalPixels > maxSamplePixels ? Math.sqrt(maxSamplePixels / totalPixels) : 1;
        const sampleW = Math.max(1, Math.round(validated.width * sampleScale));
        const sampleH = Math.max(1, Math.round(validated.height * sampleScale));
        const pixelCanvas = document.createElement('canvas');
        pixelCanvas.width = sampleW;
        pixelCanvas.height = sampleH;
        const ctx = pixelCanvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(validated.element, 0, 0, sampleW, sampleH);
          sourcePixelCanvasRef.current = pixelCanvas;
          sourcePixelScaleRef.current = sampleScale;
        } else {
          sourcePixelCanvasRef.current = null;
          sourcePixelScaleRef.current = 1;
        }

        if (imageAsset?.serverSync.status === 'synced') {
          void deleteBackendUpload(imageAsset.serverSync.imageId);
        }
        if (activeObjectUrlRef.current) URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = validated.objectUrl;
        revokePreviewUrls();
        resetRefinementState(validated.width, validated.height);

        const token = uploadTokenRef.current + 1;
        uploadTokenRef.current = token;

        setImageAsset({
          file: validated.file,
          objectUrl: validated.objectUrl,
          element: validated.element,
          displayName: file.name,
          format: validated.format,
          mimeType: validated.mimeType,
          sizeBytes: validated.sizeBytes,
          width: validated.width,
          height: validated.height,
          hasAlpha: validated.hasAlpha,
          serverSync: { status: 'uploading' },
        });
        setHistory(createInitialSelectionHistory());
        setFgColors([]);
        setBgColors([]);
        setStrokes([]);
        setExtractionPreview(null);
        setViewMode('source');
        setActiveTool('crop');
        fitContent(validated.width, validated.height);

        void syncFileToBackend(validated.file, token);
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'Invalid image file. Please select a valid JPG, PNG, or WebP under 25 MB.';
        setUploadError(message);
      } finally {
        setIsDecoding(false);
      }
    },
    [fitContent, imageAsset, resetRefinementState, revokePreviewUrls, syncFileToBackend],
  );

  const handleFileInputChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) void handleFileSelected(file);
    },
    [handleFileSelected],
  );

  const handleOpenFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleRetryServerUpload = useCallback(() => {
    if (!imageAsset) return;
    const token = uploadTokenRef.current + 1;
    uploadTokenRef.current = token;
    setImageAsset((prev) => (prev ? { ...prev, serverSync: { status: 'uploading' } } : prev));
    void syncFileToBackend(imageAsset.file, token);
  }, [imageAsset, syncFileToBackend]);

  const handleRemoveImage = useCallback(() => {
    uploadTokenRef.current += 1;
    if (imageAsset?.serverSync.status === 'synced') {
      void deleteBackendUpload(imageAsset.serverSync.imageId);
      void checkHealth();
    }
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
    revokePreviewUrls();
    resetRefinementState();
    sourcePixelCanvasRef.current = null;
    setImageAsset(null);
    setUploadError(null);
    setExtractionError(null);
    setExtractionPreview(null);
    setViewMode('source');
    setFgColors([]);
    setBgColors([]);
    setStrokes([]);
    setCursorImage(null);
    setHistory(createInitialSelectionHistory());
    setActiveTool('pan');
    fitContent(ARTBOARD_WIDTH, ARTBOARD_HEIGHT);
  }, [checkHealth, fitContent, imageAsset, resetRefinementState, revokePreviewUrls]);

  const handleSamplePixel = useCallback(
    (label: 'fg' | 'bg', point: Point2D) => {
      const pixelCanvas = sourcePixelCanvasRef.current;
      if (!pixelCanvas || !imageAsset) return;
      const ctx = pixelCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      const x = Math.max(0, Math.min(imageAsset.width - 1, Math.round(point.x)));
      const y = Math.max(0, Math.min(imageAsset.height - 1, Math.round(point.y)));
      const s = sourcePixelScaleRef.current;
      const sx = Math.max(0, Math.min(pixelCanvas.width - 1, Math.round(x * s)));
      const sy = Math.max(0, Math.min(pixelCanvas.height - 1, Math.round(y * s)));
      const [r, g, b] = ctx.getImageData(sx, sy, 1, 1).data;
      const hex = rgbToHex(r, g, b);
      const sample: SampledColor = {
        id: `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        r,
        g,
        b,
        hex,
        x,
        y,
      };
      if (label === 'fg') {
        setFgColors((prev) => [...prev.slice(-11), sample]);
      } else {
        setBgColors((prev) => [...prev.slice(-11), sample]);
      }
      setExtractionError(null);
    },
    [imageAsset],
  );

  const handleRunExtraction = useCallback(async () => {
    if (!imageAsset || imageAsset.serverSync.status !== 'synced') {
      setExtractionError(
        'Upload must be synced with the FastAPI OpenCV backend before extracting artwork.',
      );
      return;
    }

    setIsExtracting(true);
    setExtractionError(null);
    setRefinementError(null);

    try {
      const polyPts =
        history.present.polygon && history.present.polygon.closed
          ? history.present.polygon.points
          : null;

      const meta = await runBackendExtraction({
        imageId: imageAsset.serverSync.imageId,
        mode: extractionMode,
        cropRect: history.present.cropRect,
        polygonPoints: polyPts,
        fgColors,
        bgColors,
        strokes,
        settings: extractionSettings,
      });

      const [previewImg, maskImg] = await Promise.all([
        fetchPngAssetAsImage(meta.preview_url),
        fetchPngAssetAsImage(meta.mask_url),
      ]);

      revokePreviewUrls();
      revokeRefinedUrls();
      previewUrlsRef.current = {
        preview: previewImg.objectUrl,
        mask: maskImg.objectUrl,
      };

      setExtractionPreview({
        meta,
        previewObjectUrl: previewImg.objectUrl,
        previewElement: previewImg.element,
        maskObjectUrl: maskImg.objectUrl,
        maskElement: maskImg.element,
      });
      setRefinedPreview(null);
      setMaskHistory(createInitialMaskHistory());
      setHasPendingRefinement(false);
      setViewMode(meta.confidence === 'empty' ? 'overlay' : 'extracted');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'OpenCV extraction request failed.';
      setExtractionError(message);
    } finally {
      setIsExtracting(false);
    }
  }, [
    bgColors,
    extractionMode,
    extractionSettings,
    fgColors,
    history.present.cropRect,
    history.present.polygon,
    imageAsset,
    revokePreviewUrls,
    revokeRefinedUrls,
    strokes,
  ]);

  const handleApplyRefinement = useCallback(async () => {
    if (!imageAsset || imageAsset.serverSync.status !== 'synced' || !extractionPreview) {
      setRefinementError(
        'Run extraction with the FastAPI OpenCV backend before applying refinement.',
      );
      return;
    }

    setIsRefining(true);
    setRefinementError(null);

    try {
      const meta = await runBackendRefinement({
        imageId: imageAsset.serverSync.imageId,
        extractionId: extractionPreview.meta.extraction_id,
        maskEdits: maskHistory.present,
        perspective,
        transform,
        tightCrop,
      });

      const [previewImg, maskImg] = await Promise.all([
        fetchPngAssetAsImage(meta.preview_url),
        fetchPngAssetAsImage(meta.mask_url),
      ]);

      revokeRefinedUrls();
      refinedUrlsRef.current = {
        preview: previewImg.objectUrl,
        mask: maskImg.objectUrl,
      };

      setRefinedPreview({
        meta,
        previewObjectUrl: previewImg.objectUrl,
        previewElement: previewImg.element,
        maskObjectUrl: maskImg.objectUrl,
        maskElement: maskImg.element,
      });
      setHasPendingRefinement(false);
      if (meta.is_empty) {
        setViewMode('overlay');
      } else if (viewMode === 'source') {
        setViewMode('extracted');
      }
      if (activeTool === 'perspective' || activeTool === 'mask_erase' || activeTool === 'mask_restore') {
        setActiveTool('pan');
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'OpenCV refinement request failed.';
      setRefinementError(message);
    } finally {
      setIsRefining(false);
    }
  }, [
    activeTool,
    extractionPreview,
    imageAsset,
    maskHistory.present,
    perspective,
    revokeRefinedUrls,
    tightCrop,
    transform,
    viewMode,
  ]);

  const activeExportArtifactId = refinedPreview
    ? refinedPreview.meta.refinement_id
    : extractionPreview
      ? extractionPreview.meta.extraction_id
      : null;

  const handleGenerateExport = useCallback(async () => {
    if (!activeExportArtifactId) {
      setExportError('Extract artwork before generating a print PNG.');
      return;
    }

    setIsExporting(true);
    setExportError(null);
    try {
      const meta = await runBackendExport(activeExportArtifactId, exportConfig);
      const previewAsset = await fetchPngAssetAsImage(meta.download_url);
      revokeExportUrl();
      exportUrlRef.current = previewAsset.objectUrl;
      setExportPreview({
        meta,
        previewObjectUrl: previewAsset.objectUrl,
        configSnapshot: { ...exportConfig },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Print PNG export failed.';
      setExportError(message);
    } finally {
      setIsExporting(false);
    }
  }, [activeExportArtifactId, exportConfig, revokeExportUrl]);

  const handleViewportChange = useCallback((nextScale: number, nextPos: Point2D) => {
    setScale(nextScale);
    setPosition(nextPos);
  }, []);

  const zoomAroundCenter = useCallback((factor: number) => {
    const { width, height } = containerSizeRef.current;
    const cx = width / 2;
    const cy = height / 2;
    setScale((prevScale) => {
      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, prevScale * factor));
      setPosition((prevPos) => {
        const worldX = (cx - prevPos.x) / prevScale;
        const worldY = (cy - prevPos.y) / prevScale;
        return { x: cx - worldX * nextScale, y: cy - worldY * nextScale };
      });
      return nextScale;
    });
  }, []);

  const handleZoomIn = useCallback(() => zoomAroundCenter(1.18), [zoomAroundCenter]);
  const handleZoomOut = useCallback(() => zoomAroundCenter(1 / 1.18), [zoomAroundCenter]);
  const handleToggleGrid = useCallback(() => setShowGrid((prev) => !prev), []);

  const handleCommitCropRect = useCallback((cropRect: CropRect | null) => {
    setHistory((prev) => pushSelectionHistory(prev, { ...prev.present, cropRect }));
  }, []);

  const handleCommitPolygon = useCallback((polygon: PolygonSelection | null) => {
    setHistory((prev) => pushSelectionHistory(prev, { ...prev.present, polygon }));
  }, []);

  const handleClosePolygon = useCallback(() => {
    setHistory((prev) => {
      const current = prev.present.polygon;
      if (!current || current.closed || current.points.length < 3) return prev;
      return pushSelectionHistory(prev, {
        ...prev.present,
        polygon: { points: current.points, closed: true },
      });
    });
  }, []);

  // Mask edit handlers
  const handleAddMaskEditStroke = useCallback((stroke: MaskEditStroke) => {
    setMaskHistory((prev) => pushMaskStroke(prev, stroke));
    setHasPendingRefinement(true);
    setRefinementError(null);
  }, []);

  const handleUndoMask = useCallback(() => {
    if (maskHistory.past.length === 0) return;
    setMaskHistory((prev) => undoMaskHistory(prev));
    setHasPendingRefinement(true);
  }, [maskHistory.past.length]);

  const handleRedoMask = useCallback(() => {
    if (maskHistory.future.length === 0) return;
    setMaskHistory((prev) => redoMaskHistory(prev));
    setHasPendingRefinement(true);
  }, [maskHistory.future.length]);

  const handleResetMaskToExtraction = useCallback(() => {
    if (maskHistory.present.length === 0 && maskHistory.past.length === 0) return;
    setMaskHistory((prev) => resetMaskHistory(prev));
    setHasPendingRefinement(true);
    setRefinementError(null);
  }, [maskHistory.past.length, maskHistory.present.length]);

  // Perspective handlers
  const handleTogglePerspective = useCallback(
    (enabled: boolean) => {
      setPerspective((prev) => ({
        enabled,
        corners:
          prev.corners ??
          (imageAsset
            ? createDefaultPerspectiveCorners(
                imageAsset.width,
                imageAsset.height,
                history.present.cropRect,
              )
            : null),
      }));
      setHasPendingRefinement(true);
      setRefinementError(null);
    },
    [history.present.cropRect, imageAsset],
  );

  const handleChangePerspectiveCorner = useCallback((index: number, point: Point2D) => {
    setPerspective((prev) => {
      if (!prev.corners) return prev;
      const next = [...prev.corners] as [Point2D, Point2D, Point2D, Point2D];
      next[index] = point;
      return { ...prev, corners: next };
    });
    setHasPendingRefinement(true);
  }, []);

  const handleResetPerspectiveCorners = useCallback(() => {
    if (!imageAsset) return;
    setPerspective((prev) => ({
      ...prev,
      corners: createDefaultPerspectiveCorners(
        imageAsset.width,
        imageAsset.height,
        history.present.cropRect,
      ),
    }));
    setHasPendingRefinement(true);
    setRefinementError(null);
  }, [history.present.cropRect, imageAsset]);

  // Transform handlers
  const handleRotateLeft = useCallback(() => {
    setTransform((prev) => ({
      ...prev,
      rotation: (((prev.rotation - 90) % 360) + 360) % 360 as RotationDegrees,
    }));
    setHasPendingRefinement(true);
  }, []);

  const handleRotateRight = useCallback(() => {
    setTransform((prev) => ({
      ...prev,
      rotation: ((prev.rotation + 90) % 360) as RotationDegrees,
    }));
    setHasPendingRefinement(true);
  }, []);

  const handleToggleFlipH = useCallback(() => {
    setTransform((prev) => ({ ...prev, flipHorizontal: !prev.flipHorizontal }));
    setHasPendingRefinement(true);
  }, []);

  const handleToggleFlipV = useCallback(() => {
    setTransform((prev) => ({ ...prev, flipVertical: !prev.flipVertical }));
    setHasPendingRefinement(true);
  }, []);

  const handleResetTransform = useCallback(() => {
    setTransform(DEFAULT_TRANSFORM);
    setHasPendingRefinement(true);
  }, []);

  const handleUpdateTightCrop = useCallback((patch: Partial<TightCropState>) => {
    setTightCrop((prev) => ({ ...prev, ...patch }));
    setHasPendingRefinement(true);
  }, []);

  // Context-aware undo/redo: prioritize mask history only on mask brush or neutral tools
  const isMaskHistoryActive =
    activeTool === 'mask_restore' ||
    activeTool === 'mask_erase' ||
    ((activeTool === 'pan' || activeTool === 'select') &&
      extractionPreview !== null &&
      (maskHistory.past.length > 0 || maskHistory.future.length > 0));

  const handleUndo = useCallback(() => {
    if (isMaskHistoryActive && maskHistory.past.length > 0) {
      handleUndoMask();
    } else {
      setHistory((prev) => undoSelectionHistory(prev));
    }
  }, [handleUndoMask, isMaskHistoryActive, maskHistory.past.length]);

  const handleRedo = useCallback(() => {
    if (isMaskHistoryActive && maskHistory.future.length > 0) {
      handleRedoMask();
    } else {
      setHistory((prev) => redoSelectionHistory(prev));
    }
  }, [handleRedoMask, isMaskHistoryActive, maskHistory.future.length]);

  const handleResetSelections = useCallback(
    () => setHistory((prev) => resetSelectionHistory(prev)),
    [],
  );

  const handleFocusConnection = useCallback(() => {
    setMobileInspectorOpen(true);
    window.setTimeout(() => {
      connectionSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<ExtractionSettings>) => {
    setExtractionSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleAddBrushStroke = useCallback((stroke: BrushStroke) => {
    setStrokes((prev) => [...prev, stroke]);
  }, []);

  const handleUndoStroke = useCallback(() => {
    setStrokes((prev) => prev.slice(0, -1));
  }, []);

  const handleSelectTool = useCallback(
    (tool: ActiveCanvasTool) => {
      setActiveTool(tool);
      if (tool === 'perspective' && imageAsset && !perspective.corners) {
        setPerspective((prev) => ({
          ...prev,
          corners: createDefaultPerspectiveCorners(
            imageAsset.width,
            imageAsset.height,
            history.present.cropRect,
          ),
        }));
      }
      const isEditTool =
        tool === 'crop' ||
        tool === 'polygon' ||
        tool === 'sample_fg' ||
        tool === 'sample_bg' ||
        tool === 'brush_fg' ||
        tool === 'brush_bg' ||
        tool === 'perspective';
      if (isEditTool && extractionPreview) {
        setViewMode((prev) =>
          prev === 'extracted' || prev === 'mask' || prev === 'compare' ? 'overlay' : prev,
        );
      } else if ((tool === 'mask_restore' || tool === 'mask_erase') && extractionPreview) {
        setViewMode((prev) => (prev === 'source' || prev === 'compare' ? 'extracted' : prev));
      }
    },
    [extractionPreview, history.present.cropRect, imageAsset, perspective.corners],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileInspectorOpen(false);
      }
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        handleRedo();
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.code === 'Space') {
        event.preventDefault();
        setSpacePanActive(true);
        return;
      }

      switch (event.key.toLowerCase()) {
        case 'u':
          handleOpenFilePicker();
          break;
        case 'v':
          handleSelectTool('select');
          break;
        case 'h':
          handleSelectTool('pan');
          break;
        case 'c':
          if (imageAsset) handleSelectTool('crop');
          break;
        case 'p':
          if (imageAsset) handleSelectTool('polygon');
          break;
        case 's':
          if (imageAsset) {
            setExtractionMode('color');
            handleSelectTool('sample_fg');
          }
          break;
        case 'b':
          if (imageAsset) {
            setExtractionMode('color');
            handleSelectTool('sample_bg');
          }
          break;
        case 'f':
          if (imageAsset) {
            setExtractionMode('grabcut');
            handleSelectTool('brush_fg');
          }
          break;
        case 'e':
          if (imageAsset) {
            setExtractionMode('grabcut');
            handleSelectTool('brush_bg');
          }
          break;
        case 'r':
          if (extractionPreview) handleSelectTool('mask_restore');
          break;
        case 'x':
          if (extractionPreview) handleSelectTool('mask_erase');
          break;
        case 'q':
          if (imageAsset) handleSelectTool('perspective');
          break;
        case 'g':
          setShowGrid((prev) => !prev);
          break;
        case '0':
          fitContent();
          break;
        case '=':
        case '+':
          event.preventDefault();
          zoomAroundCenter(1.18);
          break;
        case '-':
          event.preventDefault();
          zoomAroundCenter(1 / 1.18);
          break;
        default:
          break;
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePanActive(false);
    };
    const onWindowBlur = () => setSpacePanActive(false);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [
    extractionPreview,
    fitContent,
    handleOpenFilePicker,
    handleRedo,
    handleSelectTool,
    handleUndo,
    imageAsset,
    zoomAroundCenter,
  ]);

  const canUndo =
    (isMaskHistoryActive && maskHistory.past.length > 0) || history.past.length > 0;
  const canRedo =
    (isMaskHistoryActive && maskHistory.future.length > 0) || history.future.length > 0;
  const hasSelection = hasAnySelection(history.present);

  return (
    <div className="h-[100dvh] w-screen overflow-hidden flex flex-col bg-studio-bg text-ink-primary">
      <input
        ref={fileInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
        onChange={handleFileInputChange}
        className="hidden"
        aria-hidden="true"
      />

      <StudioHeader
        connection={connection}
        hasImage={imageAsset !== null}
        hasSelection={hasSelection}
        hasExtraction={extractionPreview !== null}
        hasMaskEdits={hasMaskEdits(maskHistory.present)}
        perspectiveEnabled={perspective.enabled}
        hasExport={exportPreview !== null}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onResetSelections={handleResetSelections}
        onRefreshHealth={() => void checkHealth()}
        onFocusConnection={handleFocusConnection}
        mobileInspectorOpen={mobileInspectorOpen}
        onToggleMobileInspector={() => setMobileInspectorOpen((prev) => !prev)}
      />

      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        <LeftToolbar
          activeTool={activeTool}
          showGrid={showGrid}
          hasImage={imageAsset !== null}
          hasExtraction={extractionPreview !== null}
          onSelectTool={handleSelectTool}
          onOpenFilePicker={handleOpenFilePicker}
          onOpenExport={() => {
            setExportError(null);
            setIsExportOpen(true);
          }}
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
          onFitView={() => fitContent()}
          onToggleGrid={handleToggleGrid}
        />

        <StudioCanvas
          activeTool={activeTool}
          spacePanActive={spacePanActive}
          showGrid={showGrid}
          scale={scale}
          position={position}
          imageAsset={imageAsset}
          extractionPreview={extractionPreview}
          refinedPreview={refinedPreview}
          hasPendingRefinement={hasPendingRefinement}
          viewMode={viewMode}
          backdrop={backdrop}
          compareSplit={compareSplit}
          cropRect={history.present.cropRect}
          polygon={history.present.polygon}
          fgColors={fgColors}
          bgColors={bgColors}
          strokes={strokes}
          brushRadius={brushRadius}
          maskEdits={maskHistory.present}
          maskBrushRadius={maskBrushRadius}
          perspective={perspective}
          transform={transform}
          uploadError={uploadError}
          isDecoding={isDecoding}
          onDismissError={() => setUploadError(null)}
          onFileDrop={(file) => void handleFileSelected(file)}
          onOpenFilePicker={handleOpenFilePicker}
          onViewportChange={handleViewportChange}
          onContainerSizeChange={handleContainerSizeChange}
          onCommitCropRect={handleCommitCropRect}
          onCommitPolygon={handleCommitPolygon}
          onSamplePixel={handleSamplePixel}
          onAddBrushStroke={handleAddBrushStroke}
          onAddMaskEditStroke={handleAddMaskEditStroke}
          onChangePerspectiveCorner={handleChangePerspectiveCorner}
          onChangeCompareSplit={setCompareSplit}
          onChangeViewMode={setViewMode}
          onChangeBackdrop={setBackdrop}
          onCursorImageChange={setCursorImage}
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
          onFitView={() => fitContent()}
          onToggleGrid={handleToggleGrid}
        />

        <RightInspector
          connection={connection}
          connectionSectionRef={connectionSectionRef}
          activeTool={activeTool}
          imageAsset={imageAsset}
          cropRect={history.present.cropRect}
          polygon={history.present.polygon}
          cursorImage={cursorImage}
          isDecoding={isDecoding}
          extractionMode={extractionMode}
          extractionSettings={extractionSettings}
          fgColors={fgColors}
          bgColors={bgColors}
          strokes={strokes}
          brushRadius={brushRadius}
          isExtracting={isExtracting}
          extractionError={extractionError}
          extractionPreview={extractionPreview}
          maskEdits={maskHistory.present}
          maskBrushRadius={maskBrushRadius}
          canUndoMask={maskHistory.past.length > 0}
          canRedoMask={maskHistory.future.length > 0}
          perspective={perspective}
          transform={transform}
          tightCrop={tightCrop}
          backdrop={backdrop}
          isRefining={isRefining}
          refinementError={refinementError}
          refinedPreview={refinedPreview}
          hasPendingRefinement={hasPendingRefinement}
          viewMode={viewMode}
          onSelectTool={handleSelectTool}
          onOpenFilePicker={handleOpenFilePicker}
          onRetryServerUpload={handleRetryServerUpload}
          onRemoveImage={handleRemoveImage}
          onClearCrop={() => handleCommitCropRect(null)}
          onClosePolygon={handleClosePolygon}
          onClearPolygon={() => handleCommitPolygon(null)}
          onChangeMode={setExtractionMode}
          onUpdateSettings={handleUpdateSettings}
          onRemoveFgColor={(id) => setFgColors((prev) => prev.filter((c) => c.id !== id))}
          onRemoveBgColor={(id) => setBgColors((prev) => prev.filter((c) => c.id !== id))}
          onUndoStroke={handleUndoStroke}
          onClearStrokes={() => setStrokes([])}
          onChangeBrushRadius={setBrushRadius}
          onRunExtraction={() => void handleRunExtraction()}
          onChangeMaskBrushRadius={setMaskBrushRadius}
          onUndoMask={handleUndoMask}
          onRedoMask={handleRedoMask}
          onResetMaskToExtraction={handleResetMaskToExtraction}
          onTogglePerspective={handleTogglePerspective}
          onResetPerspectiveCorners={handleResetPerspectiveCorners}
          onRotateLeft={handleRotateLeft}
          onRotateRight={handleRotateRight}
          onToggleFlipH={handleToggleFlipH}
          onToggleFlipV={handleToggleFlipV}
          onResetTransform={handleResetTransform}
          onUpdateTightCrop={handleUpdateTightCrop}
          onApplyRefinement={() => void handleApplyRefinement()}
          onChangeViewMode={setViewMode}
          onChangeBackdrop={setBackdrop}
          onOpenExport={() => {
            setExportError(null);
            setIsExportOpen(true);
          }}
          onRefreshHealth={() => void checkHealth()}
          isMobileOpen={mobileInspectorOpen}
          onCloseMobile={() => setMobileInspectorOpen(false)}
        />
        {mobileInspectorOpen && (
          <div
            className="fixed inset-0 z-30 bg-black/55 lg:hidden"
            onClick={() => setMobileInspectorOpen(false)}
            aria-hidden="true"
          />
        )}
      </div>

      <ExportModal
        isOpen={isExportOpen}
        artifactId={activeExportArtifactId}
        sourceLabel={refinedPreview ? 'Refined artwork' : 'Extracted artwork'}
        sourceWidthPx={refinedPreview ? refinedPreview.meta.width : extractionPreview?.meta.width ?? 0}
        sourceHeightPx={refinedPreview ? refinedPreview.meta.height : extractionPreview?.meta.height ?? 0}
        artworkWidthPx={
          refinedPreview
            ? refinedPreview.meta.is_empty
              ? 0
              : refinedPreview.meta.result_bbox?.width ?? refinedPreview.meta.width
            : extractionPreview && extractionPreview.meta.confidence !== 'empty'
              ? extractionPreview.meta.stats.result_bbox?.width ?? extractionPreview.meta.width
              : 0
        }
        artworkHeightPx={
          refinedPreview
            ? refinedPreview.meta.is_empty
              ? 0
              : refinedPreview.meta.result_bbox?.height ?? refinedPreview.meta.height
            : extractionPreview && extractionPreview.meta.confidence !== 'empty'
              ? extractionPreview.meta.stats.result_bbox?.height ?? extractionPreview.meta.height
              : 0
        }
        resultBbox={
          refinedPreview
            ? refinedPreview.meta.is_empty
              ? null
              : refinedPreview.meta.result_bbox
            : extractionPreview && extractionPreview.meta.confidence !== 'empty'
              ? extractionPreview.meta.stats.result_bbox ?? null
              : null
        }
        previewImageUrl={
          refinedPreview
            ? refinedPreview.previewObjectUrl
            : extractionPreview?.previewObjectUrl ?? null
        }
        hasPendingRefinement={hasPendingRefinement}
        config={exportConfig}
        backdrop={backdrop}
        isExporting={isExporting}
        exportError={exportError}
        exportPreview={exportPreview}
        onChangeConfig={setExportConfig}
        onChangeBackdrop={setBackdrop}
        onGenerateExport={() => void handleGenerateExport()}
        onClose={() => setIsExportOpen(false)}
      />
    </div>
  );
}
