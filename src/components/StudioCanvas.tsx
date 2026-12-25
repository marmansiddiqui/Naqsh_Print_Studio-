import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Circle, Group, Image as KonvaImage, Layer, Line, Rect, Stage, Text } from 'react-konva';
import type Konva from 'konva';
import {
  AlertCircle,
  Grid3X3,
  Maximize2,
  Minus,
  Plus,
  Upload,
  X,
} from 'lucide-react';
import {
  clamp,
  clampRectPosition,
  clampToImageBounds,
  distanceBetweenPoints,
  isValidCropRect,
  normalizeRect,
  resizeCropRectByHandle,
  roundPoint,
  stagePointToImagePoint,
} from '@/src/lib/coordinates';
import {
  bilinearQuadPoint,
  PERSPECTIVE_CORNER_LABELS,
  validatePerspectiveQuad,
} from '@/src/lib/perspective';
import type {
  ActiveCanvasTool,
  BrushStroke,
  CropHandleId,
  CropRect,
  ExtractionPreviewAsset,
  LoadedImageAsset,
  MaskEditStroke,
  PerspectiveState,
  Point2D,
  PolygonSelection,
  PreviewBackdrop,
  PreviewViewMode,
  RefinedPreviewAsset,
  SampledColor,
  TransformState,
} from '@/src/types/studio';

export const ARTBOARD_WIDTH = 540;
export const ARTBOARD_HEIGHT = 720;
const MIN_SCALE = 0.08;
const MAX_SCALE = 12;
const CLOSE_SNAP_SCREEN_PX = 14;
const PREVIEW_MAX_DIM = 1400;

const CROP_HANDLES: { id: CropHandleId; cursor: string }[] = [
  { id: 'nw', cursor: 'nwse-resize' },
  { id: 'n', cursor: 'ns-resize' },
  { id: 'ne', cursor: 'nesw-resize' },
  { id: 'e', cursor: 'ew-resize' },
  { id: 'se', cursor: 'nwse-resize' },
  { id: 's', cursor: 'ns-resize' },
  { id: 'sw', cursor: 'nesw-resize' },
  { id: 'w', cursor: 'ew-resize' },
];

const VIEW_MODES: { id: PreviewViewMode; label: string }[] = [
  { id: 'source', label: 'Source' },
  { id: 'extracted', label: 'PNG' },
  { id: 'mask', label: 'Mask' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'compare', label: 'Compare' },
];

const BACKDROP_MODES: { id: PreviewBackdrop; label: string }[] = [
  { id: 'checkerboard', label: 'Check' },
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
];

function getHandleCenter(rect: CropRect, handle: CropHandleId): Point2D {
  const mx = rect.x + rect.width / 2;
  const my = rect.y + rect.height / 2;
  switch (handle) {
    case 'nw':
      return { x: rect.x, y: rect.y };
    case 'n':
      return { x: mx, y: rect.y };
    case 'ne':
      return { x: rect.x + rect.width, y: rect.y };
    case 'e':
      return { x: rect.x + rect.width, y: my };
    case 'se':
      return { x: rect.x + rect.width, y: rect.y + rect.height };
    case 's':
      return { x: mx, y: rect.y + rect.height };
    case 'sw':
      return { x: rect.x, y: rect.y + rect.height };
    case 'w':
      return { x: rect.x, y: my };
  }
}

function buildCheckerTileCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const tile = document.createElement('canvas');
  tile.width = 24;
  tile.height = 24;
  const ctx = tile.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#1f1f24';
  ctx.fillRect(0, 0, 24, 24);
  ctx.fillStyle = '#2d2d35';
  ctx.fillRect(0, 0, 12, 12);
  ctx.fillRect(12, 12, 12, 12);
  return tile;
}

function flattenPoints(points: Point2D[]): number[] {
  const arr: number[] = [];
  for (const pt of points) arr.push(pt.x, pt.y);
  return arr;
}

function fitRectInside(
  srcW: number,
  srcH: number,
  boxW: number,
  boxH: number,
): { x: number; y: number; width: number; height: number } {
  if (srcW <= 0 || srcH <= 0) return { x: 0, y: 0, width: boxW, height: boxH };
  const s = Math.min(boxW / srcW, boxH / srcH);
  const w = srcW * s;
  const h = srcH * s;
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, width: w, height: h };
}

interface LiveMaskBuffers {
  rgbaCanvas: HTMLCanvasElement;
  maskCanvas: HTMLCanvasElement;
}

/**
 * Builds fast interactive RGBA and mask preview canvases by applying non-destructive
 * erase/restore brush strokes over a scaled preview copy of original RGB + base extraction mask.
 * Full-resolution processing always happens on the FastAPI OpenCV backend via POST /refine.
 */
function buildLiveMaskPreview(
  sourceImg: HTMLImageElement,
  baseMaskImg: HTMLImageElement,
  sourceW: number,
  sourceH: number,
  edits: MaskEditStroke[],
): LiveMaskBuffers | null {
  if (typeof document === 'undefined' || edits.length === 0) return null;
  const scale = Math.min(1, PREVIEW_MAX_DIM / Math.max(sourceW, sourceH));
  const w = Math.max(1, Math.round(sourceW * scale));
  const h = Math.max(1, Math.round(sourceH * scale));

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = w;
  maskCanvas.height = h;
  const mCtx = maskCanvas.getContext('2d', { willReadFrequently: true });
  if (!mCtx) return null;

  mCtx.drawImage(baseMaskImg, 0, 0, w, h);

  // Replay non-destructive mask strokes directly onto mask copy
  mCtx.lineCap = 'round';
  mCtx.lineJoin = 'round';
  for (const stroke of edits) {
    if (stroke.points.length === 0) continue;
    const color = stroke.mode === 'restore' ? '#ffffff' : '#000000';
    const radiusPx = Math.max(1, stroke.radius * scale);
    if (stroke.points.length === 1) {
      mCtx.fillStyle = color;
      mCtx.beginPath();
      mCtx.arc(stroke.points[0].x * scale, stroke.points[0].y * scale, radiusPx, 0, Math.PI * 2);
      mCtx.fill();
    } else {
      mCtx.strokeStyle = color;
      mCtx.lineWidth = radiusPx * 2;
      mCtx.beginPath();
      mCtx.moveTo(stroke.points[0].x * scale, stroke.points[0].y * scale);
      for (let i = 1; i < stroke.points.length; i++) {
        mCtx.lineTo(stroke.points[i].x * scale, stroke.points[i].y * scale);
      }
      mCtx.stroke();
    }
  }

  const rgbaCanvas = document.createElement('canvas');
  rgbaCanvas.width = w;
  rgbaCanvas.height = h;
  const rCtx = rgbaCanvas.getContext('2d', { willReadFrequently: true });
  if (!rCtx) return null;

  rCtx.drawImage(sourceImg, 0, 0, w, h);
  const srcData = rCtx.getImageData(0, 0, w, h);
  const maskData = mCtx.getImageData(0, 0, w, h);
  const sPx = srcData.data;
  const mPx = maskData.data;
  for (let i = 0; i < sPx.length; i += 4) {
    sPx[i + 3] = mPx[i];
  }
  rCtx.putImageData(srcData, 0, 0);

  return { rgbaCanvas, maskCanvas };
}

interface StudioCanvasProps {
  activeTool: ActiveCanvasTool;
  spacePanActive: boolean;
  showGrid: boolean;
  scale: number;
  position: Point2D;
  imageAsset: LoadedImageAsset | null;
  extractionPreview: ExtractionPreviewAsset | null;
  refinedPreview: RefinedPreviewAsset | null;
  hasPendingRefinement: boolean;
  viewMode: PreviewViewMode;
  backdrop: PreviewBackdrop;
  compareSplit: number;
  cropRect: CropRect | null;
  polygon: PolygonSelection | null;
  fgColors: SampledColor[];
  bgColors: SampledColor[];
  strokes: BrushStroke[];
  brushRadius: number;
  maskEdits: MaskEditStroke[];
  maskBrushRadius: number;
  perspective: PerspectiveState;
  transform: TransformState;
  uploadError: string | null;
  isDecoding: boolean;
  onDismissError: () => void;
  onFileDrop: (file: File) => void;
  onOpenFilePicker: () => void;
  onViewportChange: (nextScale: number, nextPos: Point2D) => void;
  onContainerSizeChange: (size: { width: number; height: number }) => void;
  onCommitCropRect: (rect: CropRect | null) => void;
  onCommitPolygon: (polygon: PolygonSelection | null) => void;
  onSamplePixel: (label: 'fg' | 'bg', point: Point2D) => void;
  onAddBrushStroke: (stroke: BrushStroke) => void;
  onAddMaskEditStroke: (stroke: MaskEditStroke) => void;
  onChangePerspectiveCorner: (index: number, point: Point2D) => void;
  onChangeCompareSplit: (split: number) => void;
  onChangeViewMode: (mode: PreviewViewMode) => void;
  onChangeBackdrop: (backdrop: PreviewBackdrop) => void;
  onCursorImageChange: (point: Point2D | null) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitView: () => void;
  onToggleGrid: () => void;
}

type CropDragMode =
  | { kind: 'draw'; start: Point2D }
  | { kind: 'move'; startPointer: Point2D; origin: CropRect }
  | { kind: 'resize'; handle: CropHandleId; origin: CropRect };

export function StudioCanvas({
  activeTool,
  spacePanActive,
  showGrid,
  scale,
  position,
  imageAsset,
  extractionPreview,
  refinedPreview,
  hasPendingRefinement,
  viewMode,
  backdrop,
  compareSplit,
  cropRect,
  polygon,
  fgColors,
  bgColors,
  strokes,
  brushRadius,
  maskEdits,
  maskBrushRadius,
  perspective,
  transform,
  uploadError,
  isDecoding,
  onDismissError,
  onFileDrop,
  onOpenFilePicker,
  onViewportChange,
  onContainerSizeChange,
  onCommitCropRect,
  onCommitPolygon,
  onSamplePixel,
  onAddBrushStroke,
  onAddMaskEditStroke,
  onChangePerspectiveCorner,
  onChangeCompareSplit,
  onChangeViewMode,
  onChangeBackdrop,
  onCursorImageChange,
  onZoomIn,
  onZoomOut,
  onFitView,
  onToggleGrid,
}: StudioCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const dragDepthRef = useRef(0);
  const middlePanRef = useRef<{ startPointer: Point2D; startPos: Point2D } | null>(null);
  const cropDragRef = useRef<CropDragMode | null>(null);
  const vertexDragRef = useRef<number | null>(null);
  const activeStrokeRef = useRef<BrushStroke | null>(null);
  const activeMaskStrokeRef = useRef<MaskEditStroke | null>(null);
  const compareDragRef = useRef(false);

  const [stageSize, setStageSize] = useState({ width: 800, height: 600 });
  const [cursorImage, setCursorImage] = useState<Point2D | null>(null);
  const [cursorRawImage, setCursorRawImage] = useState<Point2D | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [isDraggingStage, setIsDraggingStage] = useState(false);

  const [draftCropRect, setDraftCropRect] = useState<CropRect | null>(null);
  const [draftPolygonPoints, setDraftPolygonPoints] = useState<Point2D[] | null>(null);
  const [draftStroke, setDraftStroke] = useState<BrushStroke | null>(null);
  const [draftMaskStroke, setDraftMaskStroke] = useState<MaskEditStroke | null>(null);
  const [polygonCursor, setPolygonCursor] = useState<Point2D | null>(null);

  const checkerTile = useMemo(() => buildCheckerTileCanvas(), []);
  const canPan = activeTool === 'pan' || spacePanActive;
  const imgW = imageAsset?.width ?? ARTBOARD_WIDTH;
  const imgH = imageAsset?.height ?? ARTBOARD_HEIGHT;

  const isGrabcutBrush = activeTool === 'brush_fg' || activeTool === 'brush_bg';
  const isMaskBrush = activeTool === 'mask_restore' || activeTool === 'mask_erase';
  const isAnyBrushTool = isGrabcutBrush || isMaskBrush;
  const isSampleTool = activeTool === 'sample_fg' || activeTool === 'sample_bg';
  const activeBrushRadius = isMaskBrush ? maskBrushRadius : brushRadius;

  const displayedCrop = draftCropRect ?? cropRect;
  const displayedPolygonPoints = draftPolygonPoints ?? polygon?.points ?? [];
  const isPolygonClosed = polygon?.closed ?? false;

  // Live non-destructive mask composite preview when user paints erase/restore strokes
  const liveMaskBuffers = useMemo(() => {
    if (!imageAsset || !extractionPreview || maskEdits.length === 0) return null;
    return buildLiveMaskPreview(
      imageAsset.element,
      extractionPreview.maskElement,
      imageAsset.width,
      imageAsset.height,
      maskEdits,
    );
  }, [extractionPreview, imageAsset, maskEdits]);

  const showRefinedResult =
    refinedPreview !== null && !hasPendingRefinement && !isMaskBrush && activeTool !== 'perspective';

  const activeResultSource: {
    image: CanvasImageSource;
    width: number;
    height: number;
  } | null = useMemo(() => {
    if (showRefinedResult && refinedPreview) {
      return {
        image: refinedPreview.previewElement,
        width: refinedPreview.meta.width,
        height: refinedPreview.meta.height,
      };
    }
    if (liveMaskBuffers && imageAsset) {
      return {
        image: liveMaskBuffers.rgbaCanvas,
        width: imageAsset.width,
        height: imageAsset.height,
      };
    }
    if (extractionPreview) {
      return {
        image: extractionPreview.previewElement,
        width: extractionPreview.meta.width,
        height: extractionPreview.meta.height,
      };
    }
    return null;
  }, [extractionPreview, imageAsset, liveMaskBuffers, refinedPreview, showRefinedResult]);

  const activeMaskSource: {
    image: CanvasImageSource;
    width: number;
    height: number;
  } | null = useMemo(() => {
    if (showRefinedResult && refinedPreview) {
      return {
        image: refinedPreview.maskElement,
        width: refinedPreview.meta.width,
        height: refinedPreview.meta.height,
      };
    }
    if (liveMaskBuffers && imageAsset) {
      return {
        image: liveMaskBuffers.maskCanvas,
        width: imageAsset.width,
        height: imageAsset.height,
      };
    }
    if (extractionPreview) {
      return {
        image: extractionPreview.maskElement,
        width: extractionPreview.meta.width,
        height: extractionPreview.meta.height,
      };
    }
    return null;
  }, [extractionPreview, imageAsset, liveMaskBuffers, refinedPreview, showRefinedResult]);

  const hasResult = activeResultSource !== null;
  const effectiveViewMode: PreviewViewMode = hasResult ? viewMode : 'source';
  const showOverlays = effectiveViewMode === 'source' || effectiveViewMode === 'overlay';
  const showPerspectiveOverlay =
    imageAsset !== null &&
    perspective.corners !== null &&
    (activeTool === 'perspective' || perspective.enabled) &&
    effectiveViewMode !== 'compare';

  const perspectiveValidation = useMemo(() => {
    if (!imageAsset || !perspective.corners) return null;
    return validatePerspectiveQuad(perspective.corners, imageAsset.width, imageAsset.height);
  }, [imageAsset, perspective.corners]);

  const perspectiveGridLines = useMemo(() => {
    if (!showPerspectiveOverlay || !perspective.corners) return [];
    const lines: { key: string; points: number[] }[] = [];
    for (const t of [0.25, 0.5, 0.75]) {
      const top = bilinearQuadPoint(perspective.corners, t, 0);
      const bot = bilinearQuadPoint(perspective.corners, t, 1);
      lines.push({ key: `pv-${t}`, points: [top.x, top.y, bot.x, bot.y] });
      const left = bilinearQuadPoint(perspective.corners, 0, t);
      const right = bilinearQuadPoint(perspective.corners, 1, t);
      lines.push({ key: `ph-${t}`, points: [left.x, left.y, right.x, right.y] });
    }
    return lines;
  }, [perspective.corners, showPerspectiveOverlay]);

  useEffect(() => {
    setDraftPolygonPoints(null);
    setDraftCropRect(null);
    setDraftStroke(null);
    setDraftMaskStroke(null);
    cropDragRef.current = null;
    vertexDragRef.current = null;
    activeStrokeRef.current = null;
    activeMaskStrokeRef.current = null;
    compareDragRef.current = false;
  }, [imageAsset?.objectUrl]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const next = {
        width: Math.max(200, Math.floor(rect.width)),
        height: Math.max(200, Math.floor(rect.height)),
      };
      setStageSize(next);
      onContainerSizeChange(next);
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onContainerSizeChange]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (!polygon || polygon.closed || polygon.points.length === 0) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        onCommitPolygon(null);
        setPolygonCursor(null);
      } else if (event.key === 'Enter' && polygon.points.length >= 3) {
        event.preventDefault();
        onCommitPolygon({ points: polygon.points, closed: true });
        setPolygonCursor(null);
      } else if (event.key === 'Backspace') {
        event.preventDefault();
        const nextPts = polygon.points.slice(0, -1);
        onCommitPolygon(nextPts.length > 0 ? { points: nextPts, closed: false } : null);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCommitPolygon, polygon]);

  const getPointerInImageSpace = useCallback(
    (clampToBounds: boolean): Point2D | null => {
      const stage = stageRef.current;
      if (!stage) return null;
      const pointer = stage.getPointerPosition();
      if (!pointer) return null;
      const mapped = stagePointToImagePoint(pointer, position, scale);
      return clampToBounds ? clampToImageBounds(mapped, imgW, imgH) : mapped;
    },
    [imgH, imgW, position, scale],
  );

  const gridLines = useMemo(() => {
    if (!showGrid || imageAsset) return [];
    const spacing = 48;
    const extent = 2400;
    const lines: { points: number[]; key: string; major: boolean }[] = [];
    for (let x = -extent; x <= extent; x += spacing) {
      lines.push({
        key: `vx-${x}`,
        points: [x, -extent, x, extent],
        major: x % (spacing * 4) === 0,
      });
    }
    for (let y = -extent; y <= extent; y += spacing) {
      lines.push({
        key: `hy-${y}`,
        points: [-extent, y, extent, y],
        major: y % (spacing * 4) === 0,
      });
    }
    return lines;
  }, [imageAsset, showGrid]);

  const handleWheel = useCallback(
    (e: Konva.KonvaEventObject<WheelEvent>) => {
      e.evt.preventDefault();
      const stage = stageRef.current;
      if (!stage) return;
      const pointer = stage.getPointerPosition();
      if (!pointer) return;

      const scaleBy = 1.1;
      const oldScale = scale;
      const mousePointTo = stagePointToImagePoint(pointer, position, oldScale);
      const direction = e.evt.deltaY > 0 ? -1 : 1;
      const nextScale = Math.min(
        MAX_SCALE,
        Math.max(MIN_SCALE, direction > 0 ? oldScale * scaleBy : oldScale / scaleBy),
      );
      onViewportChange(nextScale, {
        x: pointer.x - mousePointTo.x * nextScale,
        y: pointer.y - mousePointTo.y * nextScale,
      });
    },
    [onViewportChange, position, scale],
  );

  const handleStageMouseDown = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      if (e.evt.button === 1) {
        e.evt.preventDefault();
        const pointer = stageRef.current?.getPointerPosition();
        if (pointer) {
          middlePanRef.current = { startPointer: pointer, startPos: position };
          setIsDraggingStage(true);
        }
        return;
      }

      if (e.evt.button !== 0 || canPan || !imageAsset) return;
      if (e.target.name().startsWith('persp-handle-')) return;
      if (e.target.name() === 'compare-divider') {
        compareDragRef.current = true;
        return;
      }

      const imgPt = getPointerInImageSpace(true);
      if (!imgPt) return;

      if (activeTool === 'sample_fg' || activeTool === 'sample_bg') {
        onSamplePixel(activeTool === 'sample_fg' ? 'fg' : 'bg', roundPoint(imgPt));
        return;
      }

      if (activeTool === 'mask_restore' || activeTool === 'mask_erase') {
        if (!extractionPreview) return;
        const stroke: MaskEditStroke = {
          id: `mask-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          mode: activeTool === 'mask_restore' ? 'restore' : 'erase',
          radius: maskBrushRadius,
          points: [roundPoint(imgPt)],
        };
        activeMaskStrokeRef.current = stroke;
        setDraftMaskStroke(stroke);
        return;
      }

      if (activeTool === 'brush_fg' || activeTool === 'brush_bg') {
        const stroke: BrushStroke = {
          id: `stroke-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          label: activeTool === 'brush_fg' ? 'fg' : 'bg',
          radius: brushRadius,
          points: [roundPoint(imgPt)],
        };
        activeStrokeRef.current = stroke;
        setDraftStroke(stroke);
        return;
      }

      if (activeTool === 'crop') {
        cropDragRef.current = { kind: 'draw', start: imgPt };
        setDraftCropRect({ x: Math.round(imgPt.x), y: Math.round(imgPt.y), width: 0, height: 0 });
      } else if (activeTool === 'polygon') {
        if (e.target.name().startsWith('poly-vertex-')) return;
        const currentPoints = polygon && !polygon.closed ? polygon.points : [];
        if (currentPoints.length >= 3) {
          if (distanceBetweenPoints(imgPt, currentPoints[0]) <= CLOSE_SNAP_SCREEN_PX / scale) {
            onCommitPolygon({ points: currentPoints, closed: true });
            setPolygonCursor(null);
            return;
          }
        }
        const nextPoint = roundPoint(imgPt);
        if (
          currentPoints.length > 0 &&
          distanceBetweenPoints(nextPoint, currentPoints[currentPoints.length - 1]) < 2 / scale
        ) {
          return;
        }
        onCommitPolygon({ points: [...currentPoints, nextPoint], closed: false });
      }
    },
    [
      activeTool,
      brushRadius,
      canPan,
      extractionPreview,
      getPointerInImageSpace,
      imageAsset,
      maskBrushRadius,
      onCommitPolygon,
      onSamplePixel,
      polygon,
      position,
      scale,
    ],
  );

  const handleStageMouseMove = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const pointer = stage.getPointerPosition();
    if (!pointer) {
      setCursorImage(null);
      setCursorRawImage(null);
      onCursorImageChange(null);
      return;
    }

    if (middlePanRef.current) {
      onViewportChange(scale, {
        x: middlePanRef.current.startPos.x + (pointer.x - middlePanRef.current.startPointer.x),
        y: middlePanRef.current.startPos.y + (pointer.y - middlePanRef.current.startPointer.y),
      });
      return;
    }

    const mapped = stagePointToImagePoint(pointer, position, scale);
    const displayPt = imageAsset
      ? { x: Math.round(mapped.x), y: Math.round(mapped.y) }
      : {
          x: Math.round(mapped.x * (3600 / ARTBOARD_WIDTH)),
          y: Math.round(mapped.y * (3600 / ARTBOARD_WIDTH)),
        };

    setCursorImage(displayPt);
    setCursorRawImage(imageAsset ? clampToImageBounds(mapped, imgW, imgH) : null);
    onCursorImageChange(imageAsset ? displayPt : null);

    if (compareDragRef.current && imageAsset) {
      onChangeCompareSplit(clamp(mapped.x / imgW, 0.02, 0.98));
      return;
    }

    if (imageAsset && activeMaskStrokeRef.current) {
      const clamped = roundPoint(clampToImageBounds(mapped, imgW, imgH));
      const pts = activeMaskStrokeRef.current.points;
      const last = pts[pts.length - 1];
      if (!last || distanceBetweenPoints(clamped, last) >= Math.max(1.5, maskBrushRadius * 0.2)) {
        const updated: MaskEditStroke = {
          ...activeMaskStrokeRef.current,
          points: [...pts, clamped],
        };
        activeMaskStrokeRef.current = updated;
        setDraftMaskStroke(updated);
      }
      return;
    }

    if (imageAsset && activeStrokeRef.current) {
      const clamped = roundPoint(clampToImageBounds(mapped, imgW, imgH));
      const pts = activeStrokeRef.current.points;
      const last = pts[pts.length - 1];
      if (!last || distanceBetweenPoints(clamped, last) >= Math.max(1.5, brushRadius * 0.2)) {
        const updated: BrushStroke = {
          ...activeStrokeRef.current,
          points: [...pts, clamped],
        };
        activeStrokeRef.current = updated;
        setDraftStroke(updated);
      }
      return;
    }

    if (imageAsset && cropDragRef.current) {
      const mode = cropDragRef.current;
      const clamped = clampToImageBounds(mapped, imgW, imgH);
      if (mode.kind === 'draw') {
        setDraftCropRect(normalizeRect(mode.start, clamped, imgW, imgH));
      } else if (mode.kind === 'move') {
        setDraftCropRect(
          clampRectPosition(
            {
              x: mode.origin.x + (mapped.x - mode.startPointer.x),
              y: mode.origin.y + (mapped.y - mode.startPointer.y),
              width: mode.origin.width,
              height: mode.origin.height,
            },
            imgW,
            imgH,
          ),
        );
      } else if (mode.kind === 'resize') {
        setDraftCropRect(resizeCropRectByHandle(mode.origin, mode.handle, clamped, imgW, imgH));
      }
    } else if (imageAsset && activeTool === 'polygon' && polygon && !polygon.closed) {
      setPolygonCursor(roundPoint(clampToImageBounds(mapped, imgW, imgH)));
    }
  }, [
    activeTool,
    brushRadius,
    imageAsset,
    imgH,
    imgW,
    maskBrushRadius,
    onChangeCompareSplit,
    onCursorImageChange,
    onViewportChange,
    polygon,
    position,
    scale,
  ]);

  const handleStageMouseUp = useCallback(() => {
    compareDragRef.current = false;

    if (middlePanRef.current) {
      middlePanRef.current = null;
      setIsDraggingStage(false);
    }

    if (activeMaskStrokeRef.current) {
      onAddMaskEditStroke(activeMaskStrokeRef.current);
      activeMaskStrokeRef.current = null;
      setDraftMaskStroke(null);
    }

    if (activeStrokeRef.current) {
      onAddBrushStroke(activeStrokeRef.current);
      activeStrokeRef.current = null;
      setDraftStroke(null);
    }

    if (cropDragRef.current && draftCropRect) {
      const mode = cropDragRef.current;
      cropDragRef.current = null;
      if (mode.kind === 'draw') {
        if (isValidCropRect(draftCropRect)) onCommitCropRect(draftCropRect);
      } else {
        onCommitCropRect(draftCropRect);
      }
      setDraftCropRect(null);
    } else {
      cropDragRef.current = null;
    }

    if (vertexDragRef.current !== null && draftPolygonPoints && polygon) {
      vertexDragRef.current = null;
      onCommitPolygon({ points: draftPolygonPoints, closed: polygon.closed });
      setDraftPolygonPoints(null);
    }
  }, [
    draftCropRect,
    draftPolygonPoints,
    onAddBrushStroke,
    onAddMaskEditStroke,
    onCommitCropRect,
    onCommitPolygon,
    polygon,
  ]);

  useEffect(() => {
    const onWindowMouseUp = () => {
      if (
        cropDragRef.current ||
        middlePanRef.current ||
        activeStrokeRef.current ||
        activeMaskStrokeRef.current ||
        compareDragRef.current
      ) {
        handleStageMouseUp();
      }
    };
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => window.removeEventListener('mouseup', onWindowMouseUp);
  }, [handleStageMouseUp]);

  const handleStageDoubleClick = useCallback(() => {
    if (activeTool === 'polygon' && polygon && !polygon.closed && polygon.points.length >= 3) {
      onCommitPolygon({ points: polygon.points, closed: true });
      setPolygonCursor(null);
      return;
    }
    if (activeTool === 'pan' || !imageAsset) {
      onFitView();
    }
  }, [activeTool, imageAsset, onCommitPolygon, onFitView, polygon]);

  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');

  const handleDragEnter = useCallback((e: React.DragEvent<HTMLElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDraggingFile(true);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent<HTMLElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDraggingFile(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      dragDepthRef.current = 0;
      setIsDraggingFile(false);
      const file = e.dataTransfer.files?.[0];
      if (file) onFileDrop(file);
    },
    [onFileDrop],
  );

  const flatPolygonPoints = useMemo(
    () => flattenPoints(displayedPolygonPoints),
    [displayedPolygonPoints],
  );

  const draftPreviewLine = useMemo(() => {
    if (!polygon || polygon.closed || !polygonCursor || displayedPolygonPoints.length === 0) {
      return null;
    }
    const last = displayedPolygonPoints[displayedPolygonPoints.length - 1];
    return [last.x, last.y, polygonCursor.x, polygonCursor.y];
  }, [displayedPolygonPoints, polygon, polygonCursor]);

  const snappingToClose =
    activeTool === 'polygon' &&
    polygon !== null &&
    !polygon.closed &&
    polygon.points.length >= 3 &&
    polygonCursor !== null &&
    distanceBetweenPoints(polygonCursor, polygon.points[0]) <= CLOSE_SNAP_SCREEN_PX / scale;

  const displayedStrokes = draftStroke ? [...strokes, draftStroke] : strokes;
  const strokeUnit = 1 / scale;
  const cropMarkLen = 18 / (imageAsset ? scale : 1);
  const cropOffset = 10 / (imageAsset ? scale : 1);
  const handleRadius = 5 / scale;

  const stageCursor = isDraggingStage
    ? 'grabbing'
    : canPan
      ? 'grab'
      : isAnyBrushTool
        ? 'none'
        : isSampleTool || activeTool === 'crop' || activeTool === 'polygon'
          ? 'crosshair'
          : 'default';

  const resultFit = activeResultSource
    ? fitRectInside(activeResultSource.width, activeResultSource.height, imgW, imgH)
    : { x: 0, y: 0, width: imgW, height: imgH };

  const maskFit = activeMaskSource
    ? fitRectInside(activeMaskSource.width, activeMaskSource.height, imgW, imgH)
    : { x: 0, y: 0, width: imgW, height: imgH };

  // Live preview of unapplied rotate/flip only in PNG/Mask views
  const previewPendingTransform =
    hasPendingRefinement &&
    (effectiveViewMode === 'extracted' || effectiveViewMode === 'mask') &&
    !isMaskBrush &&
    activeTool !== 'perspective';

  const previewRot = previewPendingTransform ? transform.rotation : 0;
  const previewFlipX = previewPendingTransform && transform.flipHorizontal ? -1 : 1;
  const previewFlipY = previewPendingTransform && transform.flipVertical ? -1 : 1;

  const splitX = Math.round(imgW * compareSplit);

  const renderBackdropRect = (x: number, y: number, width: number, height: number) => {
    if (backdrop === 'dark') {
      return <Rect x={x} y={y} width={width} height={height} fill="#111113" listening={false} />;
    }
    if (backdrop === 'light') {
      return <Rect x={x} y={y} width={width} height={height} fill="#f4f4f6" listening={false} />;
    }
    if (checkerTile) {
      return (
        <Rect
          x={x}
          y={y}
          width={width}
          height={height}
          fillPatternImage={checkerTile as unknown as HTMLImageElement}
          fillPatternRepeat="repeat"
          fillPatternScaleX={strokeUnit}
          fillPatternScaleY={strokeUnit}
          listening={false}
        />
      );
    }
    return <Rect x={x} y={y} width={width} height={height} fill="#1f1f24" listening={false} />;
  };

  return (
    <main
      ref={containerRef}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="flex-1 min-w-0 relative bg-studio-canvas overflow-hidden select-none"
      style={{ cursor: stageCursor }}
    >
      <Stage
        ref={stageRef}
        width={stageSize.width}
        height={stageSize.height}
        x={position.x}
        y={position.y}
        scaleX={scale}
        scaleY={scale}
        draggable={canPan}
        onDragStart={() => setIsDraggingStage(true)}
        onDragEnd={(e) => {
          setIsDraggingStage(false);
          if (e.target === stageRef.current) {
            onViewportChange(scale, { x: e.target.x(), y: e.target.y() });
          }
        }}
        onWheel={handleWheel}
        onMouseDown={handleStageMouseDown}
        onMouseMove={handleStageMouseMove}
        onMouseUp={handleStageMouseUp}
        onMouseLeave={() => {
          setCursorImage(null);
          setCursorRawImage(null);
          setPolygonCursor(null);
          onCursorImageChange(null);
          if (middlePanRef.current) {
            middlePanRef.current = null;
            setIsDraggingStage(false);
          }
        }}
        onDblClick={handleStageDoubleClick}
      >
        <Layer>
          {gridLines.map((line) => (
            <Line
              key={line.key}
              points={line.points}
              stroke={line.major ? '#1e1e24' : '#141418'}
              strokeWidth={strokeUnit}
              listening={false}
            />
          ))}

          <Rect
            x={0}
            y={0}
            width={imgW}
            height={imgH}
            fill="#141417"
            stroke="#34343e"
            strokeWidth={1.25 * strokeUnit}
            shadowColor="#000000"
            shadowBlur={32}
            shadowOpacity={0.55}
            shadowOffsetY={10}
            listening={false}
          />

          {/* Selected backdrop behind transparent artwork */}
          {renderBackdropRect(0, 0, imgW, imgH)}

          {/* Render active view mode */}
          {imageAsset && effectiveViewMode === 'source' && (
            <KonvaImage
              image={imageAsset.element}
              x={0}
              y={0}
              width={imageAsset.width}
              height={imageAsset.height}
              listening={false}
            />
          )}

          {imageAsset && activeResultSource && effectiveViewMode === 'extracted' && (
            <Group
              x={imgW / 2}
              y={imgH / 2}
              offsetX={imgW / 2}
              offsetY={imgH / 2}
              rotation={previewRot}
              scaleX={previewFlipX}
              scaleY={previewFlipY}
              listening={false}
            >
              <KonvaImage
                image={activeResultSource.image as HTMLImageElement}
                x={resultFit.x}
                y={resultFit.y}
                width={resultFit.width}
                height={resultFit.height}
              />
            </Group>
          )}

          {imageAsset && activeMaskSource && effectiveViewMode === 'mask' && (
            <Group
              x={imgW / 2}
              y={imgH / 2}
              offsetX={imgW / 2}
              offsetY={imgH / 2}
              rotation={previewRot}
              scaleX={previewFlipX}
              scaleY={previewFlipY}
              listening={false}
            >
              <KonvaImage
                image={activeMaskSource.image as HTMLImageElement}
                x={maskFit.x}
                y={maskFit.y}
                width={maskFit.width}
                height={maskFit.height}
              />
            </Group>
          )}

          {imageAsset && activeResultSource && effectiveViewMode === 'overlay' && (
            <Group listening={false}>
              <KonvaImage
                image={imageAsset.element}
                x={0}
                y={0}
                width={imageAsset.width}
                height={imageAsset.height}
                opacity={0.38}
              />
              <KonvaImage
                image={activeResultSource.image as HTMLImageElement}
                x={resultFit.x}
                y={resultFit.y}
                width={resultFit.width}
                height={resultFit.height}
              />
            </Group>
          )}

          {/* Split-screen Original vs Result Comparison */}
          {imageAsset && activeResultSource && effectiveViewMode === 'compare' && (
            <Group>
              <Group clipX={0} clipY={0} clipWidth={splitX} clipHeight={imgH} listening={false}>
                <KonvaImage
                  image={imageAsset.element}
                  x={0}
                  y={0}
                  width={imgW}
                  height={imgH}
                />
              </Group>
              <Group
                clipX={splitX}
                clipY={0}
                clipWidth={Math.max(0, imgW - splitX)}
                clipHeight={imgH}
                listening={false}
              >
                {renderBackdropRect(0, 0, imgW, imgH)}
                <KonvaImage
                  image={activeResultSource.image as HTMLImageElement}
                  x={resultFit.x}
                  y={resultFit.y}
                  width={resultFit.width}
                  height={resultFit.height}
                />
              </Group>
              {/* Draggable vertical divider bar */}
              <Line
                points={[splitX, 0, splitX, imgH]}
                stroke="#e879a0"
                strokeWidth={2 * strokeUnit}
                listening={false}
              />
              <Line
                name="compare-divider"
                points={[splitX, 0, splitX, imgH]}
                stroke="rgba(0,0,0,0.01)"
                strokeWidth={22 * strokeUnit}
                onMouseEnter={() => {
                  if (containerRef.current) containerRef.current.style.cursor = 'ew-resize';
                }}
                onMouseLeave={() => {
                  if (containerRef.current) containerRef.current.style.cursor = stageCursor;
                }}
              />
              <Circle
                name="compare-divider"
                x={splitX}
                y={imgH / 2}
                radius={12 * strokeUnit}
                fill="#161619"
                stroke="#e879a0"
                strokeWidth={2 * strokeUnit}
                onMouseEnter={() => {
                  if (containerRef.current) containerRef.current.style.cursor = 'ew-resize';
                }}
                onMouseLeave={() => {
                  if (containerRef.current) containerRef.current.style.cursor = stageCursor;
                }}
              />
              <Text
                x={splitX - 5 * strokeUnit}
                y={imgH / 2 - 5 * strokeUnit}
                text="↔"
                fontFamily="sans-serif"
                fontSize={10 * strokeUnit}
                fill="#e879a0"
                listening={false}
              />
              <Text
                x={10 * strokeUnit}
                y={10 * strokeUnit}
                text="ORIGINAL"
                fontFamily="JetBrains Mono, monospace"
                fontSize={10 * strokeUnit}
                fill="#e4e4e7"
                listening={false}
              />
              <Text
                x={Math.min(imgW - 58 * strokeUnit, splitX + 10 * strokeUnit)}
                y={10 * strokeUnit}
                text="RESULT"
                fontFamily="JetBrains Mono, monospace"
                fontSize={10 * strokeUnit}
                fill={backdrop === 'light' ? '#18181b' : '#e879a0'}
                listening={false}
              />
            </Group>
          )}

          {/* Live preview of in-progress erase/restore mask stroke */}
          {imageAsset && draftMaskStroke && (
            <Group listening={false}>
              {draftMaskStroke.points.length === 1 ? (
                <Circle
                  x={draftMaskStroke.points[0].x}
                  y={draftMaskStroke.points[0].y}
                  radius={draftMaskStroke.radius}
                  fill={
                    draftMaskStroke.mode === 'restore'
                      ? 'rgba(126, 217, 166, 0.5)'
                      : 'rgba(240, 146, 180, 0.5)'
                  }
                />
              ) : (
                <Line
                  points={flattenPoints(draftMaskStroke.points)}
                  stroke={
                    draftMaskStroke.mode === 'restore'
                      ? 'rgba(126, 217, 166, 0.5)'
                      : 'rgba(240, 146, 180, 0.5)'
                  }
                  strokeWidth={draftMaskStroke.radius * 2}
                  lineCap="round"
                  lineJoin="round"
                />
              )}
            </Group>
          )}

          {/* Subtle overlay grid */}
          {imageAsset && showGrid && (
            <Group listening={false}>
              <Rect
                x={0}
                y={0}
                width={imgW}
                height={imgH}
                stroke="rgba(232, 121, 160, 0.25)"
                strokeWidth={strokeUnit}
                dash={[6 * strokeUnit, 6 * strokeUnit]}
              />
              <Line
                points={[imgW / 3, 0, imgW / 3, imgH]}
                stroke="rgba(255,255,255,0.14)"
                strokeWidth={strokeUnit}
              />
              <Line
                points={[(imgW * 2) / 3, 0, (imgW * 2) / 3, imgH]}
                stroke="rgba(255,255,255,0.14)"
                strokeWidth={strokeUnit}
              />
              <Line
                points={[0, imgH / 3, imgW, imgH / 3]}
                stroke="rgba(255,255,255,0.14)"
                strokeWidth={strokeUnit}
              />
              <Line
                points={[0, (imgH * 2) / 3, imgW, (imgH * 2) / 3]}
                stroke="rgba(255,255,255,0.14)"
                strokeWidth={strokeUnit}
              />
            </Group>
          )}

          {!imageAsset && (
            <Rect
              x={22.5}
              y={22.5}
              width={ARTBOARD_WIDTH - 45}
              height={ARTBOARD_HEIGHT - 45}
              stroke="rgba(232, 121, 160, 0.24)"
              strokeWidth={strokeUnit}
              dash={[6 * strokeUnit, 6 * strokeUnit]}
              listening={false}
            />
          )}

          {/* Registration crop marks & dimension header */}
          <Group listening={false}>
            <Line
              points={[-cropOffset - cropMarkLen, 0, -cropOffset, 0]}
              stroke="rgba(232,121,160,0.68)"
              strokeWidth={1.25 * strokeUnit}
            />
            <Line
              points={[0, -cropOffset - cropMarkLen, 0, -cropOffset]}
              stroke="rgba(232,121,160,0.68)"
              strokeWidth={1.25 * strokeUnit}
            />
            <Line
              points={[imgW + cropOffset, 0, imgW + cropOffset + cropMarkLen, 0]}
              stroke="rgba(232,121,160,0.68)"
              strokeWidth={1.25 * strokeUnit}
            />
            <Line
              points={[imgW, -cropOffset - cropMarkLen, imgW, -cropOffset]}
              stroke="rgba(232,121,160,0.68)"
              strokeWidth={1.25 * strokeUnit}
            />
            <Line
              points={[-cropOffset - cropMarkLen, imgH, -cropOffset, imgH]}
              stroke="rgba(232,121,160,0.68)"
              strokeWidth={1.25 * strokeUnit}
            />
            <Line
              points={[0, imgH + cropOffset, 0, imgH + cropOffset + cropMarkLen]}
              stroke="rgba(232,121,160,0.68)"
              strokeWidth={1.25 * strokeUnit}
            />
            <Line
              points={[imgW + cropOffset, imgH, imgW + cropOffset + cropMarkLen, imgH]}
              stroke="rgba(232,121,160,0.68)"
              strokeWidth={1.25 * strokeUnit}
            />
            <Line
              points={[imgW, imgH + cropOffset, imgW, imgH + cropOffset + cropMarkLen]}
              stroke="rgba(232,121,160,0.68)"
              strokeWidth={1.25 * strokeUnit}
            />
            <Text
              x={0}
              y={-24 * strokeUnit}
              text={
                imageAsset
                  ? `${imageAsset.width} × ${imageAsset.height} px  ·  ${imageAsset.format.toUpperCase()}${hasResult ? `  ·  ${effectiveViewMode.toUpperCase()}` : ''}${showRefinedResult && refinedPreview ? `  ·  OUT ${refinedPreview.meta.width}×${refinedPreview.meta.height}` : ''}`
                  : 'Drop JPG, PNG, or WebP  ·  Up to 25 MB'
              }
              fontFamily="JetBrains Mono, monospace"
              fontSize={11 * strokeUnit}
              fill="#a1a1aa"
            />
          </Group>

          {/* GrabCut FG / BG brush constraint strokes */}
          {imageAsset && showOverlays && !isMaskBrush && displayedStrokes.length > 0 && (
            <Group listening={false}>
              {displayedStrokes.map((stroke) => {
                const color =
                  stroke.label === 'fg'
                    ? 'rgba(94, 217, 152, 0.52)'
                    : 'rgba(240, 118, 152, 0.52)';
                if (stroke.points.length === 1) {
                  return (
                    <Circle
                      key={stroke.id}
                      x={stroke.points[0].x}
                      y={stroke.points[0].y}
                      radius={stroke.radius}
                      fill={color}
                    />
                  );
                }
                return (
                  <Line
                    key={stroke.id}
                    points={flattenPoints(stroke.points)}
                    stroke={color}
                    strokeWidth={stroke.radius * 2}
                    lineCap="round"
                    lineJoin="round"
                  />
                );
              })}
            </Group>
          )}

          {/* Rectangular crop selection overlay */}
          {imageAsset &&
            showOverlays &&
            activeTool !== 'perspective' &&
            !isMaskBrush &&
            displayedCrop &&
            displayedCrop.width > 0 &&
            displayedCrop.height > 0 && (
              <Group>
                <Group listening={false}>
                  <Rect
                    x={0}
                    y={0}
                    width={imgW}
                    height={displayedCrop.y}
                    fill="rgba(8,8,10,0.52)"
                  />
                  <Rect
                    x={0}
                    y={displayedCrop.y + displayedCrop.height}
                    width={imgW}
                    height={Math.max(0, imgH - (displayedCrop.y + displayedCrop.height))}
                    fill="rgba(8,8,10,0.52)"
                  />
                  <Rect
                    x={0}
                    y={displayedCrop.y}
                    width={displayedCrop.x}
                    height={displayedCrop.height}
                    fill="rgba(8,8,10,0.52)"
                  />
                  <Rect
                    x={displayedCrop.x + displayedCrop.width}
                    y={displayedCrop.y}
                    width={Math.max(0, imgW - (displayedCrop.x + displayedCrop.width))}
                    height={displayedCrop.height}
                    fill="rgba(8,8,10,0.52)"
                  />
                </Group>

                <Rect
                  x={displayedCrop.x}
                  y={displayedCrop.y}
                  width={displayedCrop.width}
                  height={displayedCrop.height}
                  stroke="#e879a0"
                  strokeWidth={1.75 * strokeUnit}
                  fill="rgba(232,121,160,0.04)"
                  listening={!canPan && (activeTool === 'select' || activeTool === 'crop')}
                  onMouseDown={(e) => {
                    if (e.evt.button !== 0 || canPan) return;
                    if (activeTool !== 'select' && activeTool !== 'crop') return;
                    e.cancelBubble = true;
                    const imgPt = getPointerInImageSpace(false);
                    if (!imgPt) return;
                    cropDragRef.current = {
                      kind: 'move',
                      startPointer: imgPt,
                      origin: displayedCrop,
                    };
                    setDraftCropRect(displayedCrop);
                  }}
                />

                <Text
                  x={displayedCrop.x}
                  y={displayedCrop.y + displayedCrop.height + 6 * strokeUnit}
                  text={`${displayedCrop.width} × ${displayedCrop.height} px`}
                  fontFamily="JetBrains Mono, monospace"
                  fontSize={11 * strokeUnit}
                  fill="#f092b4"
                  listening={false}
                />

                {!canPan &&
                  (activeTool === 'select' || activeTool === 'crop') &&
                  CROP_HANDLES.map(({ id, cursor }) => {
                    const pt = getHandleCenter(displayedCrop, id);
                    const size = 9 * strokeUnit;
                    return (
                      <Rect
                        key={id}
                        x={pt.x - size / 2}
                        y={pt.y - size / 2}
                        width={size}
                        height={size}
                        fill="#161619"
                        stroke="#f092b4"
                        strokeWidth={1.75 * strokeUnit}
                        onMouseEnter={() => {
                          if (containerRef.current) containerRef.current.style.cursor = cursor;
                        }}
                        onMouseLeave={() => {
                          if (containerRef.current) containerRef.current.style.cursor = stageCursor;
                        }}
                        onMouseDown={(e) => {
                          if (e.evt.button !== 0) return;
                          e.cancelBubble = true;
                          cropDragRef.current = {
                            kind: 'resize',
                            handle: id,
                            origin: displayedCrop,
                          };
                          setDraftCropRect(displayedCrop);
                        }}
                      />
                    );
                  })}
              </Group>
            )}

          {/* Polygon selection overlay */}
          {imageAsset &&
            showOverlays &&
            activeTool !== 'perspective' &&
            !isMaskBrush &&
            displayedPolygonPoints.length > 0 && (
              <Group>
                <Line
                  points={flatPolygonPoints}
                  closed={isPolygonClosed}
                  fill={isPolygonClosed ? 'rgba(232, 121, 160, 0.14)' : undefined}
                  stroke="#f092b4"
                  strokeWidth={1.8 * strokeUnit}
                  dash={isPolygonClosed ? undefined : [6 * strokeUnit, 4 * strokeUnit]}
                  listening={false}
                />

                {draftPreviewLine && (
                  <Line
                    points={draftPreviewLine}
                    stroke="rgba(240, 146, 180, 0.72)"
                    strokeWidth={1.25 * strokeUnit}
                    dash={[4 * strokeUnit, 4 * strokeUnit]}
                    listening={false}
                  />
                )}

                {displayedPolygonPoints.map((pt, index) => {
                  const isFirst = index === 0;
                  const highlightSnap = isFirst && snappingToClose;
                  return (
                    <Circle
                      key={`poly-v-${index}`}
                      name={`poly-vertex-${index}`}
                      x={pt.x}
                      y={pt.y}
                      radius={highlightSnap ? 8 * strokeUnit : handleRadius}
                      fill={
                        highlightSnap ? '#e879a0' : isFirst && !isPolygonClosed ? '#f092b4' : '#161619'
                      }
                      stroke="#f092b4"
                      strokeWidth={1.75 * strokeUnit}
                      draggable={
                        !canPan &&
                        (activeTool === 'select' || (activeTool === 'polygon' && isPolygonClosed))
                      }
                      onClick={(e) => {
                        if (
                          isFirst &&
                          activeTool === 'polygon' &&
                          !isPolygonClosed &&
                          displayedPolygonPoints.length >= 3
                        ) {
                          e.cancelBubble = true;
                          onCommitPolygon({ points: displayedPolygonPoints, closed: true });
                          setPolygonCursor(null);
                        }
                      }}
                      onDragStart={(e) => {
                        e.cancelBubble = true;
                        vertexDragRef.current = index;
                        setDraftPolygonPoints(displayedPolygonPoints.map((p) => ({ ...p })));
                      }}
                      onDragMove={(e) => {
                        e.cancelBubble = true;
                        const clamped = roundPoint(
                          clampToImageBounds({ x: e.target.x(), y: e.target.y() }, imgW, imgH),
                        );
                        e.target.x(clamped.x);
                        e.target.y(clamped.y);
                        setDraftPolygonPoints((prev) =>
                          (prev ?? displayedPolygonPoints).map((p, i) => (i === index ? clamped : p)),
                        );
                      }}
                      onDragEnd={(e) => {
                        e.cancelBubble = true;
                        const clamped = roundPoint(
                          clampToImageBounds({ x: e.target.x(), y: e.target.y() }, imgW, imgH),
                        );
                        const nextPoints = (draftPolygonPoints ?? displayedPolygonPoints).map(
                          (p, i) => (i === index ? clamped : p),
                        );
                        vertexDragRef.current = null;
                        setDraftPolygonPoints(null);
                        if (polygon) onCommitPolygon({ points: nextPoints, closed: polygon.closed });
                      }}
                    />
                  );
                })}
              </Group>
            )}

          {/* 4-corner draggable Perspective Correction handles + bilinear guide grid */}
          {showPerspectiveOverlay && perspective.corners && (
            <Group>
              {perspectiveGridLines.map((line) => (
                <Line
                  key={line.key}
                  points={line.points}
                  stroke={
                    perspectiveValidation?.valid
                      ? 'rgba(126, 217, 166, 0.35)'
                      : 'rgba(244, 63, 94, 0.45)'
                  }
                  strokeWidth={strokeUnit}
                  dash={[5 * strokeUnit, 5 * strokeUnit]}
                  listening={false}
                />
              ))}
              <Line
                points={flattenPoints(perspective.corners)}
                closed
                fill={
                  perspectiveValidation?.valid
                    ? 'rgba(126, 217, 166, 0.06)'
                    : 'rgba(244, 63, 94, 0.12)'
                }
                stroke={perspectiveValidation?.valid ? '#7ed9a6' : '#f43f5e'}
                strokeWidth={2 * strokeUnit}
                listening={false}
              />
              {perspective.corners.map((corner, index) => {
                const label = PERSPECTIVE_CORNER_LABELS[index];
                const strokeColor = perspectiveValidation?.valid ? '#7ed9a6' : '#f43f5e';
                return (
                  <Group key={label}>
                    <Circle
                      name={`persp-handle-${index}`}
                      x={corner.x}
                      y={corner.y}
                      radius={8.5 * strokeUnit}
                      fill="#161619"
                      stroke={strokeColor}
                      strokeWidth={2.25 * strokeUnit}
                      draggable={!canPan}
                      onMouseEnter={() => {
                        if (containerRef.current && !canPan) {
                          containerRef.current.style.cursor = 'move';
                        }
                      }}
                      onMouseLeave={() => {
                        if (containerRef.current) containerRef.current.style.cursor = stageCursor;
                      }}
                      onDragStart={(e) => {
                        e.cancelBubble = true;
                      }}
                      onDragMove={(e) => {
                        e.cancelBubble = true;
                        const clamped = roundPoint(
                          clampToImageBounds({ x: e.target.x(), y: e.target.y() }, imgW, imgH),
                        );
                        e.target.x(clamped.x);
                        e.target.y(clamped.y);
                        onChangePerspectiveCorner(index, clamped);
                      }}
                      onDragEnd={(e) => {
                        e.cancelBubble = true;
                        const clamped = roundPoint(
                          clampToImageBounds({ x: e.target.x(), y: e.target.y() }, imgW, imgH),
                        );
                        onChangePerspectiveCorner(index, clamped);
                      }}
                    />
                    <Text
                      x={corner.x + 11 * strokeUnit}
                      y={corner.y - 6 * strokeUnit}
                      text={label}
                      fontFamily="JetBrains Mono, monospace"
                      fontSize={10 * strokeUnit}
                      fill={strokeColor}
                      listening={false}
                    />
                  </Group>
                );
              })}
            </Group>
          )}

          {/* Color sample pins locked to exact image pixels */}
          {imageAsset && showOverlays && activeTool !== 'perspective' && !isMaskBrush && (
            <Group listening={false}>
              {fgColors.map((sample) => (
                <Circle
                  key={sample.id}
                  x={sample.x}
                  y={sample.y}
                  radius={6 * strokeUnit}
                  fill={sample.hex}
                  stroke="#7ed9a6"
                  strokeWidth={2 * strokeUnit}
                />
              ))}
              {bgColors.map((sample) => (
                <Circle
                  key={sample.id}
                  x={sample.x}
                  y={sample.y}
                  radius={6 * strokeUnit}
                  fill={sample.hex}
                  stroke="#f092b4"
                  strokeWidth={2 * strokeUnit}
                />
              ))}
            </Group>
          )}

          {/* Brush radius live cursor ring */}
          {imageAsset && isAnyBrushTool && !canPan && cursorRawImage && (
            <Circle
              x={cursorRawImage.x}
              y={cursorRawImage.y}
              radius={activeBrushRadius}
              stroke={
                activeTool === 'brush_fg' || activeTool === 'mask_restore' ? '#7ed9a6' : '#f092b4'
              }
              strokeWidth={1.5 * strokeUnit}
              listening={false}
            />
          )}
        </Layer>
      </Stage>

      {!imageAsset && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
          <div className="pointer-events-auto max-w-[390px] w-full rounded-lg border border-studio-border bg-studio-panel/92 backdrop-blur-md p-6 text-left shadow-2xl">
            <p className="text-[11px] font-medium tracking-wide text-accent mb-2">
              Upload hoodie photo
            </p>
            <h1
              className="text-lg font-semibold text-ink-primary leading-snug mb-2"
              style={{ fontFamily: 'var(--font-display)', textWrap: 'balance' }}
            >
              Drop an image to begin
            </h1>
            <p className="text-[13px] leading-relaxed text-ink-secondary mb-5">
              Supports JPG, PNG, and WebP up to 25 MB. Select the print area, extract visible
              artwork with classical OpenCV, refine masks, and correct perspective.
            </p>

            <button
              type="button"
              onClick={onOpenFilePicker}
              disabled={isDecoding}
              className="h-9 px-4 rounded-md bg-accent text-[#161013] text-xs font-semibold hover:bg-accent-hover disabled:opacity-60 disabled:cursor-not-allowed flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              {isDecoding ? 'Validating image…' : 'Choose JPG, PNG, or WebP'}
            </button>
          </div>
        </div>
      )}

      {isDraggingFile && (
        <div className="pointer-events-none absolute inset-3 rounded-lg border-2 border-dashed border-accent bg-studio-bg/75 backdrop-blur-[2px] flex flex-col items-center justify-center gap-2 z-20">
          <Upload className="w-7 h-7 text-accent" />
          <p className="text-sm font-semibold text-ink-primary">Drop image to load into studio</p>
          <p className="text-xs text-ink-secondary">
            JPG, PNG, or WebP · Max 25 MB · Full resolution preserved
          </p>
        </div>
      )}

      {uploadError && (
        <div
          role="alert"
          className="absolute top-4 left-1/2 -translate-x-1/2 max-w-[520px] w-[calc(100%-32px)] rounded-md border border-[#5d2f3e] bg-[#25141b]/95 backdrop-blur-md px-3.5 py-2.5 flex items-start gap-2.5 shadow-xl z-30"
        >
          <AlertCircle className="w-4 h-4 text-[#f092b4] shrink-0 mt-0.5" />
          <p className="text-xs leading-relaxed text-[#f7d6e2] flex-1">{uploadError}</p>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Dismiss error message"
            className="text-ink-secondary hover:text-ink-primary shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Subtle contextual tool hint */}
      {imageAsset &&
        !uploadError &&
        (isSampleTool ||
          isAnyBrushTool ||
          activeTool === 'perspective' ||
          (activeTool === 'polygon' && !isPolygonClosed)) && (
          <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded-md border border-studio-border bg-studio-panel/92 backdrop-blur-sm px-3 py-1.5 text-[11px] text-ink-secondary shadow-lg whitespace-nowrap">
            {activeTool === 'perspective'
              ? perspectiveValidation && !perspectiveValidation.valid
                ? perspectiveValidation.error
                : 'Drag TL, TR, BR, and BL corners around the artwork frame, then Apply refinement'
              : activeTool === 'mask_restore'
                ? 'Paint to restore original image pixels · Apply refinement for full-res output'
                : activeTool === 'mask_erase'
                  ? 'Paint to erase unwanted pixels to transparency · Undoable with Ctrl+Z'
                  : activeTool === 'sample_fg'
                    ? 'Click artwork pixels to add a foreground color sample (white supported)'
                    : activeTool === 'sample_bg'
                      ? 'Click hoodie fabric pixels inside the region to exclude that color'
                      : activeTool === 'brush_fg'
                        ? 'Paint over artwork pixels that must stay foreground, then rerun GrabCut'
                        : activeTool === 'brush_bg'
                          ? 'Paint over background fabric that must be removed, then rerun GrabCut'
                          : displayedPolygonPoints.length === 0
                            ? 'Click on the image to place the first polygon vertex'
                            : displayedPolygonPoints.length < 3
                              ? `${displayedPolygonPoints.length} points placed · Add at least ${3 - displayedPolygonPoints.length} more · Esc to cancel`
                              : `${displayedPolygonPoints.length} points · Click first vertex, double-click, or Enter to close`}
          </div>
        )}

      {/* Bottom floating controls: view modes + backdrop + zoom */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1 rounded-md border border-studio-border bg-studio-panel/95 backdrop-blur-sm px-1.5 py-1 shadow-lg max-w-[calc(100%-24px)] overflow-x-auto">
        {imageAsset && hasResult && (
          <>
            <div className="flex items-center gap-0.5 pr-1 mr-1 border-r border-studio-border">
              {VIEW_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onChangeViewMode(m.id)}
                  className={`h-7 px-2 rounded text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    effectiveViewMode === m.id
                      ? 'bg-accent-muted text-accent'
                      : 'text-ink-secondary hover:text-ink-primary hover:bg-studio-hover'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-0.5 pr-1 mr-1 border-r border-studio-border">
              {BACKDROP_MODES.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onChangeBackdrop(b.id)}
                  title={`Preview backdrop: ${b.label}`}
                  className={`h-7 px-1.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    backdrop === b.id
                      ? 'bg-studio-surface text-ink-primary border border-studio-border-strong'
                      : 'text-ink-muted hover:text-ink-primary border border-transparent'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </>
        )}

        <button
          type="button"
          onClick={onZoomOut}
          aria-label="Zoom out"
          title="Zoom Out (-)"
          className="h-7 w-7 rounded flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-studio-hover transition-colors cursor-pointer shrink-0"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>

        <span className="min-w-[46px] text-center font-mono tabular-nums text-[11px] text-ink-primary px-0.5 shrink-0">
          {Math.round(scale * 100)}%
        </span>

        <button
          type="button"
          onClick={onZoomIn}
          aria-label="Zoom in"
          title="Zoom In (+)"
          className="h-7 w-7 rounded flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:bg-studio-hover transition-colors cursor-pointer shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>

        <div className="w-px h-4 bg-studio-border mx-1 shrink-0" aria-hidden="true" />

        <button
          type="button"
          onClick={onFitView}
          aria-label="Fit image to viewport"
          title="Fit View (0)"
          className="h-7 px-2 rounded flex items-center gap-1 text-[11px] font-medium text-ink-secondary hover:text-ink-primary hover:bg-studio-hover transition-colors whitespace-nowrap cursor-pointer shrink-0"
        >
          <Maximize2 className="w-3 h-3" />
          Fit
        </button>

        <button
          type="button"
          onClick={onToggleGrid}
          aria-pressed={showGrid}
          aria-label="Toggle overlay grid"
          title="Toggle Grid (G)"
          className={`h-7 px-2 rounded flex items-center gap-1 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer shrink-0 ${
            showGrid
              ? 'text-accent bg-accent-muted/60'
              : 'text-ink-secondary hover:text-ink-primary hover:bg-studio-hover'
          }`}
        >
          <Grid3X3 className="w-3 h-3" />
          Grid
        </button>
      </div>

      <div className="hidden lg:flex absolute bottom-4 left-4 items-center gap-2 text-[11px] font-mono tabular-nums text-ink-muted pointer-events-none">
        <span>
          {cursorImage
            ? `X ${cursorImage.x}  Y ${cursorImage.y} px`
            : imageAsset
              ? `${imageAsset.width} × ${imageAsset.height} px`
              : 'Ready'}
        </span>
      </div>
    </main>
  );
}
