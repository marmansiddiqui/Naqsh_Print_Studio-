import { useCallback, useState, type RefObject } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Brush,
  Check,
  CheckCircle2,
  Copy,
  Crop,
  Download,
  Eraser,
  FlipHorizontal2,
  FlipVertical2,
  Layers,
  Loader2,
  Paintbrush,
  Pentagon,
  Pipette,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Scan,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { getPolygonBoundingBox } from '@/src/lib/coordinates';
import { formatFileSize } from '@/src/lib/imageValidation';
import { validatePerspectiveQuad } from '@/src/lib/perspective';
import type {
  ActiveCanvasTool,
  BackendConnectionState,
  BrushStroke,
  CropRect,
  ExtractionMode,
  ExtractionPreviewAsset,
  ExtractionSettings,
  LoadedImageAsset,
  MaskEditStroke,
  MorphOperation,
  PerspectiveState,
  Point2D,
  PolygonSelection,
  PreviewBackdrop,
  PreviewViewMode,
  RefinedPreviewAsset,
  SampledColor,
  TightCropState,
  TransformState,
} from '@/src/types/studio';

interface RightInspectorProps {
  connection: BackendConnectionState;
  connectionSectionRef: RefObject<HTMLElement | null>;
  activeTool: ActiveCanvasTool;
  imageAsset: LoadedImageAsset | null;
  cropRect: CropRect | null;
  polygon: PolygonSelection | null;
  cursorImage: Point2D | null;
  isDecoding: boolean;
  extractionMode: ExtractionMode;
  extractionSettings: ExtractionSettings;
  fgColors: SampledColor[];
  bgColors: SampledColor[];
  strokes: BrushStroke[];
  brushRadius: number;
  isExtracting: boolean;
  extractionError: string | null;
  extractionPreview: ExtractionPreviewAsset | null;
  // Phase 4 refinement props
  maskEdits: MaskEditStroke[];
  maskBrushRadius: number;
  canUndoMask: boolean;
  canRedoMask: boolean;
  perspective: PerspectiveState;
  transform: TransformState;
  tightCrop: TightCropState;
  backdrop: PreviewBackdrop;
  isRefining: boolean;
  refinementError: string | null;
  refinedPreview: RefinedPreviewAsset | null;
  hasPendingRefinement: boolean;
  viewMode: PreviewViewMode;
  onSelectTool: (tool: ActiveCanvasTool) => void;
  onOpenFilePicker: () => void;
  onRetryServerUpload: () => void;
  onRemoveImage: () => void;
  onClearCrop: () => void;
  onClosePolygon: () => void;
  onClearPolygon: () => void;
  onChangeMode: (mode: ExtractionMode) => void;
  onUpdateSettings: (patch: Partial<ExtractionSettings>) => void;
  onRemoveFgColor: (id: string) => void;
  onRemoveBgColor: (id: string) => void;
  onUndoStroke: () => void;
  onClearStrokes: () => void;
  onChangeBrushRadius: (radius: number) => void;
  onRunExtraction: () => void;
  onChangeMaskBrushRadius: (radius: number) => void;
  onUndoMask: () => void;
  onRedoMask: () => void;
  onResetMaskToExtraction: () => void;
  onTogglePerspective: (enabled: boolean) => void;
  onResetPerspectiveCorners: () => void;
  onRotateLeft: () => void;
  onRotateRight: () => void;
  onToggleFlipH: () => void;
  onToggleFlipV: () => void;
  onResetTransform: () => void;
  onUpdateTightCrop: (patch: Partial<TightCropState>) => void;
  onApplyRefinement: () => void;
  onChangeViewMode: (mode: PreviewViewMode) => void;
  onChangeBackdrop: (backdrop: PreviewBackdrop) => void;
  onOpenExport: () => void;
  onRefreshHealth: () => void;
  isMobileOpen?: boolean;
  onCloseMobile?: () => void;
}

const SETUP_SNIPPET = `cd backend
python3.11 -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --port 8000`;

const ROADMAP_PHASES = [
  { phase: 1, title: 'Shell, FastAPI app & health check', status: 'Done' },
  { phase: 2, title: 'Upload, crop, polygon & history', status: 'Done' },
  { phase: 3, title: 'OpenCV Color Lab & GrabCut extraction', status: 'Done' },
  { phase: 4, title: 'Mask brush, perspective, rotate & crop', status: 'Done' },
  { phase: 5, title: 'Print sizing, PPI metadata & PNG export', status: 'Current' },
];

export function RightInspector({
  connection,
  connectionSectionRef,
  activeTool,
  imageAsset,
  cropRect,
  polygon,
  cursorImage,
  isDecoding,
  extractionMode,
  extractionSettings,
  fgColors,
  bgColors,
  strokes,
  brushRadius,
  isExtracting,
  extractionError,
  extractionPreview,
  maskEdits,
  maskBrushRadius,
  canUndoMask,
  canRedoMask,
  perspective,
  transform,
  tightCrop,
  backdrop,
  isRefining,
  refinementError,
  refinedPreview,
  hasPendingRefinement,
  viewMode,
  onSelectTool,
  onOpenFilePicker,
  onRetryServerUpload,
  onRemoveImage,
  onClearCrop,
  onClosePolygon,
  onClearPolygon,
  onChangeMode,
  onUpdateSettings,
  onRemoveFgColor,
  onRemoveBgColor,
  onUndoStroke,
  onClearStrokes,
  onChangeBrushRadius,
  onRunExtraction,
  onChangeMaskBrushRadius,
  onUndoMask,
  onRedoMask,
  onResetMaskToExtraction,
  onTogglePerspective,
  onResetPerspectiveCorners,
  onRotateLeft,
  onRotateRight,
  onToggleFlipH,
  onToggleFlipV,
  onResetTransform,
  onUpdateTightCrop,
  onApplyRefinement,
  onChangeViewMode,
  onChangeBackdrop,
  onOpenExport,
  onRefreshHealth,
  isMobileOpen = false,
  onCloseMobile,
}: RightInspectorProps) {
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const handleCopySetup = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(SETUP_SNIPPET);
      setCopiedSnippet(true);
      window.setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      setCopiedSnippet(false);
    }
  }, []);

  const isChecking = connection.status === 'checking';
  const isConnected = connection.status === 'connected';
  const isHealthy = isConnected && connection.data.status === 'ok';
  const polyBounds = getPolygonBoundingBox(polygon);
  const canExtract =
    imageAsset !== null &&
    imageAsset.serverSync.status === 'synced' &&
    !isExtracting &&
    (extractionMode === 'grabcut' || fgColors.length > 0);

  const fgStrokeCount = strokes.filter((s) => s.label === 'fg').length;
  const bgStrokeCount = strokes.filter((s) => s.label === 'bg').length;
  const restoreCount = maskEdits.filter((s) => s.mode === 'restore').length;
  const eraseCount = maskEdits.filter((s) => s.mode === 'erase').length;

  const perspectiveValidation =
    imageAsset && perspective.corners
      ? validatePerspectiveQuad(perspective.corners, imageAsset.width, imageAsset.height)
      : null;

  const perspectiveBlocked =
    perspective.enabled && (!perspectiveValidation || !perspectiveValidation.valid);

  const canRefine =
    imageAsset !== null &&
    imageAsset.serverSync.status === 'synced' &&
    extractionPreview !== null &&
    !isRefining &&
    !perspectiveBlocked;

  const activeDownloadUrl = refinedPreview
    ? refinedPreview.previewObjectUrl
    : extractionPreview
      ? extractionPreview.previewObjectUrl
      : null;

  const activeDownloadName = refinedPreview
    ? `naqsh-refined-${refinedPreview.meta.refinement_id.slice(0, 8)}.png`
    : extractionPreview
      ? `naqsh-extracted-${extractionPreview.meta.extraction_id.slice(0, 8)}.png`
      : 'naqsh-artwork.png';

  const hasTransform =
    transform.rotation !== 0 || transform.flipHorizontal || transform.flipVertical;

  return (
    <aside
      aria-label="Studio settings and extraction panel"
      className={`${
        isMobileOpen
          ? 'fixed inset-y-0 right-0 z-40 flex w-[min(336px,92vw)] shadow-2xl'
          : 'hidden'
      } lg:static lg:z-auto lg:flex lg:w-[336px] lg:shadow-none shrink-0 border-l border-studio-border bg-studio-panel overflow-y-auto studio-scroll flex-col`}
    >
      {onCloseMobile && (
        <div className="lg:hidden sticky top-0 z-10 h-12 shrink-0 px-4 border-b border-studio-border bg-studio-panel/95 backdrop-blur-sm flex items-center justify-between">
          <span
            className="text-xs font-semibold tracking-wide text-ink-primary"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Controls &amp; Settings
          </span>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close controls panel"
            className="w-8 h-8 rounded-md text-ink-secondary hover:text-ink-primary hover:bg-studio-hover flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {/* 1. Extraction Controls (Real Python OpenCV) */}
      <section className="p-4 border-b border-studio-border space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-ink-primary tracking-wide flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-accent" />
            Artwork extraction
          </h2>
          <span className="text-[11px] font-mono text-ink-muted">OpenCV</span>
        </div>

        {/* Mode segmented switch */}
        <div className="grid grid-cols-2 gap-1 p-1 bg-studio-canvas rounded-md border border-studio-border">
          <button
            type="button"
            onClick={() => onChangeMode('color')}
            className={`h-7 rounded text-xs font-medium transition-colors cursor-pointer ${
              extractionMode === 'color'
                ? 'bg-studio-surface text-accent border border-studio-border-strong'
                : 'text-ink-secondary hover:text-ink-primary border border-transparent'
            }`}
          >
            Color (Lab)
          </button>
          <button
            type="button"
            onClick={() => onChangeMode('grabcut')}
            className={`h-7 rounded text-xs font-medium transition-colors cursor-pointer ${
              extractionMode === 'grabcut'
                ? 'bg-studio-surface text-accent border border-studio-border-strong'
                : 'text-ink-secondary hover:text-ink-primary border border-transparent'
            }`}
          >
            GrabCut
          </button>
        </div>

        {extractionMode === 'color' ? (
          <div className="space-y-3">
            {/* Foreground color samples */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-ink-secondary">
                  Foreground colors ({fgColors.length})
                </span>
                <button
                  type="button"
                  disabled={!imageAsset}
                  onClick={() => onSelectTool('sample_fg')}
                  className={`text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    activeTool === 'sample_fg'
                      ? 'text-[#7ed9a6]'
                      : 'text-accent hover:text-accent-hover'
                  }`}
                >
                  <Pipette className="w-3 h-3" />
                  {activeTool === 'sample_fg' ? 'Sampling…' : 'Sample (S)'}
                </button>
              </div>
              {fgColors.length === 0 ? (
                <p className="text-[11px] text-ink-muted leading-relaxed">
                  Click <span className="text-ink-secondary">Sample</span> then click artwork
                  pixels on the hoodie. White ink is preserved when sampled.
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {fgColors.map((c) => (
                    <span
                      key={c.id}
                      className="inline-flex items-center gap-1.5 pl-1.5 pr-1 py-0.5 rounded bg-studio-surface border border-studio-border text-[11px] font-mono text-ink-primary"
                    >
                      <span
                        className="w-3 h-3 rounded-sm border border-white/20 shrink-0"
                        style={{ backgroundColor: c.hex }}
                      />
                      {c.hex.toUpperCase()}
                      <button
                        type="button"
                        onClick={() => onRemoveFgColor(c.id)}
                        aria-label={`Remove foreground color ${c.hex}`}
                        className="text-ink-muted hover:text-[#f092b4] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <label className="block space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-ink-secondary">Color tolerance (CIE ΔE)</span>
                <span className="font-mono tabular-nums text-ink-primary">
                  {extractionSettings.foregroundTolerance}
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={80}
                step={1}
                value={extractionSettings.foregroundTolerance}
                onChange={(e) =>
                  onUpdateSettings({ foregroundTolerance: Number(e.target.value) })
                }
                className="w-full accent-[#e879a0] cursor-pointer"
              />
            </label>

            {/* Background color exclusions */}
            <div className="space-y-1.5 pt-2 border-t border-studio-border">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-ink-secondary">
                  Exclude background ({bgColors.length})
                </span>
                <button
                  type="button"
                  disabled={!imageAsset}
                  onClick={() => onSelectTool('sample_bg')}
                  className={`text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    activeTool === 'sample_bg'
                      ? 'text-[#f092b4]'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  <Pipette className="w-3 h-3" />
                  {activeTool === 'sample_bg' ? 'Excluding…' : 'Exclude (B)'}
                </button>
              </div>
              {bgColors.length > 0 && (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    {bgColors.map((c) => (
                      <span
                        key={c.id}
                        className="inline-flex items-center gap-1.5 pl-1.5 pr-1 py-0.5 rounded bg-studio-surface border border-[#512a36] text-[11px] font-mono text-ink-primary"
                      >
                        <span
                          className="w-3 h-3 rounded-sm border border-white/20 shrink-0"
                          style={{ backgroundColor: c.hex }}
                        />
                        {c.hex.toUpperCase()}
                        <button
                          type="button"
                          onClick={() => onRemoveBgColor(c.id)}
                          aria-label={`Remove background exclusion ${c.hex}`}
                          className="text-ink-muted hover:text-[#f092b4] cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <label className="block space-y-1 pt-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-ink-secondary">Exclusion tolerance (ΔE)</span>
                      <span className="font-mono tabular-nums text-ink-primary">
                        {extractionSettings.backgroundTolerance}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={80}
                      step={1}
                      value={extractionSettings.backgroundTolerance}
                      onChange={(e) =>
                        onUpdateSettings({ backgroundTolerance: Number(e.target.value) })
                      }
                      className="w-full accent-[#e879a0] cursor-pointer"
                    />
                  </label>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={!imageAsset}
                onClick={() => onSelectTool('brush_fg')}
                className={`h-8 rounded-md border text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  activeTool === 'brush_fg'
                    ? 'border-[#7ed9a6]/50 bg-[#163026] text-[#7ed9a6]'
                    : 'border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary'
                }`}
              >
                <Brush className="w-3.5 h-3.5" />
                FG Brush (F)
              </button>
              <button
                type="button"
                disabled={!imageAsset}
                onClick={() => onSelectTool('brush_bg')}
                className={`h-8 rounded-md border text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  activeTool === 'brush_bg'
                    ? 'border-[#f092b4]/50 bg-[#3a1f28] text-[#f092b4]'
                    : 'border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary'
                }`}
              >
                <Eraser className="w-3.5 h-3.5" />
                BG Brush (E)
              </button>
            </div>

            <label className="block space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-ink-secondary">Brush radius</span>
                <span className="font-mono tabular-nums text-ink-primary">{brushRadius} px</span>
              </div>
              <input
                type="range"
                min={4}
                max={120}
                step={2}
                value={brushRadius}
                onChange={(e) => onChangeBrushRadius(Number(e.target.value))}
                className="w-full accent-[#e879a0] cursor-pointer"
              />
            </label>

            <label className="block space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-ink-secondary">GrabCut iterations</span>
                <span className="font-mono tabular-nums text-ink-primary">
                  {extractionSettings.grabcutIterations}
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={10}
                step={1}
                value={extractionSettings.grabcutIterations}
                onChange={(e) =>
                  onUpdateSettings({ grabcutIterations: Number(e.target.value) })
                }
                className="w-full accent-[#e879a0] cursor-pointer"
              />
            </label>

            <div className="flex items-center justify-between text-[11px] text-ink-muted">
              <span className="font-mono tabular-nums">
                {fgStrokeCount} FG · {bgStrokeCount} BG strokes
              </span>
              {strokes.length > 0 && (
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onUndoStroke}
                    className="text-ink-secondary hover:text-ink-primary cursor-pointer"
                  >
                    Undo stroke
                  </button>
                  <button
                    type="button"
                    onClick={onClearStrokes}
                    className="text-ink-secondary hover:text-[#f092b4] cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Shared cleanup controls (safe defaults) */}
        <div className="pt-2.5 border-t border-studio-border space-y-2.5">
          <p className="text-[11px] font-medium text-ink-secondary">Edge & cleanup settings</p>

          <label className="block space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-ink-muted">Edge feathering</span>
              <span className="font-mono tabular-nums text-ink-primary">
                {extractionSettings.featherRadius.toFixed(1)} px
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={8}
              step={0.5}
              value={extractionSettings.featherRadius}
              onChange={(e) => onUpdateSettings({ featherRadius: Number(e.target.value) })}
              className="w-full accent-[#e879a0] cursor-pointer"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-ink-muted">Remove specks (min area)</span>
              <span className="font-mono tabular-nums text-ink-primary">
                {extractionSettings.minComponentArea} px²
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={2000}
              step={25}
              value={extractionSettings.minComponentArea}
              onChange={(e) => onUpdateSettings({ minComponentArea: Number(e.target.value) })}
              className="w-full accent-[#e879a0] cursor-pointer"
            />
          </label>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-ink-muted">Morphology</span>
            <select
              value={extractionSettings.morphOperation}
              onChange={(e) =>
                onUpdateSettings({ morphOperation: e.target.value as MorphOperation })
              }
              className="h-7 px-2 rounded bg-studio-surface border border-studio-border text-ink-primary text-[11px] cursor-pointer"
            >
              <option value="none">Off (preserve details)</option>
              <option value="open">Open (remove noise)</option>
              <option value="close">Close (bridge gaps)</option>
            </select>
          </div>

          {extractionSettings.morphOperation !== 'none' && (
            <label className="block space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-ink-muted">Kernel size</span>
                <span className="font-mono tabular-nums text-ink-primary">
                  {extractionSettings.morphKernelSize} px
                </span>
              </div>
              <input
                type="range"
                min={3}
                max={9}
                step={2}
                value={extractionSettings.morphKernelSize}
                onChange={(e) => onUpdateSettings({ morphKernelSize: Number(e.target.value) })}
                className="w-full accent-[#e879a0] cursor-pointer"
              />
            </label>
          )}

          <label className="block space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-ink-muted">Fill tiny holes</span>
              <span className="font-mono tabular-nums text-ink-primary">
                {extractionSettings.fillHolesMaxArea === 0
                  ? 'Off'
                  : `${extractionSettings.fillHolesMaxArea} px²`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={600}
              step={20}
              value={extractionSettings.fillHolesMaxArea}
              onChange={(e) => onUpdateSettings({ fillHolesMaxArea: Number(e.target.value) })}
              className="w-full accent-[#e879a0] cursor-pointer"
            />
          </label>
        </div>

        <button
          type="button"
          onClick={onRunExtraction}
          disabled={!canExtract}
          className="w-full h-9 rounded-md bg-accent text-[#161013] text-xs font-semibold hover:bg-accent-hover disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          {isExtracting ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Running OpenCV…
            </>
          ) : extractionPreview ? (
            <>
              <RefreshCw className="w-3.5 h-3.5" />
              Rerun extraction
            </>
          ) : (
            <>
              <Layers className="w-3.5 h-3.5" />
              Extract artwork
            </>
          )}
        </button>

        {imageAsset && imageAsset.serverSync.status !== 'synced' && (
          <p className="text-[11px] leading-relaxed text-[#f2c97d]">
            {imageAsset.serverSync.status === 'uploading'
              ? 'Waiting for backend upload to finish before extraction.'
              : 'Start the FastAPI OpenCV backend and retry upload to run real extraction.'}
          </p>
        )}

        {extractionError && (
          <div className="rounded-md border border-[#5d2f3e] bg-[#25141b] p-2.5 flex items-start gap-2 text-[11px] text-[#f7d6e2]">
            <AlertCircle className="w-3.5 h-3.5 text-[#f092b4] shrink-0 mt-0.5" />
            <span className="leading-relaxed">{extractionError}</span>
          </div>
        )}

        {extractionPreview && (
          <div className="pt-2.5 border-t border-studio-border space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span
                className={`font-medium flex items-center gap-1.5 ${
                  extractionPreview.meta.confidence === 'high'
                    ? 'text-[#7ed9a6]'
                    : extractionPreview.meta.confidence === 'empty'
                      ? 'text-[#f092b4]'
                      : 'text-[#f2c97d]'
                }`}
              >
                {extractionPreview.meta.confidence === 'high' ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5" />
                )}
                {extractionPreview.meta.confidence === 'high'
                  ? 'Extraction complete'
                  : extractionPreview.meta.confidence === 'empty'
                    ? 'Empty mask'
                    : 'Review recommended'}
              </span>
              <span className="font-mono tabular-nums text-[11px] text-ink-secondary">
                {(extractionPreview.meta.stats.foreground_ratio * 100).toFixed(1)}% kept
              </span>
            </div>

            {extractionPreview.meta.warnings.map((warning, idx) => (
              <div
                key={`warn-${idx}`}
                className="rounded-md border border-[#54401d] bg-[#241c0e] p-2 text-[11px] leading-relaxed text-[#f2d89b]"
              >
                {warning}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 2. Phase 4 Mask Refinement, Perspective, Transform & Tight Crop */}
      <section className="p-4 border-b border-studio-border space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-ink-primary tracking-wide flex items-center gap-1.5">
            <Scan className="w-3.5 h-3.5 text-accent" />
            Refine & transform
          </h2>
          {refinedPreview && (
            <span className="text-[11px] font-mono tabular-nums text-[#7ed9a6]">
              {refinedPreview.meta.width}×{refinedPreview.meta.height}
            </span>
          )}
        </div>

        {/* Backdrop & Compare preview switchers */}
        {extractionPreview && (
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: 'checkerboard', label: 'Checker' },
                  { id: 'dark', label: 'Dark' },
                  { id: 'light', label: 'Light' },
                ] as const
              ).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onChangeBackdrop(b.id)}
                  className={`h-7 rounded border text-[11px] font-medium transition-colors cursor-pointer ${
                    backdrop === b.id
                      ? 'border-accent/45 bg-accent-muted text-accent'
                      : 'border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onChangeViewMode(viewMode === 'compare' ? 'extracted' : 'compare')}
                className={`h-7 rounded border text-[11px] font-medium transition-colors cursor-pointer ${
                  viewMode === 'compare'
                    ? 'border-accent/45 bg-accent-muted text-accent'
                    : 'border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {viewMode === 'compare' ? 'Exit compare' : 'Compare split'}
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode(viewMode === 'mask' ? 'extracted' : 'mask')}
                className={`h-7 rounded border text-[11px] font-medium transition-colors cursor-pointer ${
                  viewMode === 'mask'
                    ? 'border-accent/45 bg-accent-muted text-accent'
                    : 'border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {viewMode === 'mask' ? 'Show PNG' : 'View mask'}
              </button>
            </div>
          </div>
        )}

        {/* Erase & Restore mask brushes */}
        <div className="space-y-2.5 pt-2 border-t border-studio-border">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-ink-secondary">Mask brushes</span>
            <span className="font-mono tabular-nums text-ink-muted">
              +{restoreCount} / −{eraseCount}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={!extractionPreview}
              onClick={() => onSelectTool('mask_restore')}
              className={`h-8 rounded-md border text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                activeTool === 'mask_restore'
                  ? 'border-[#7ed9a6]/50 bg-[#163026] text-[#7ed9a6]'
                  : 'border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <Paintbrush className="w-3.5 h-3.5" />
              Restore (R)
            </button>
            <button
              type="button"
              disabled={!extractionPreview}
              onClick={() => onSelectTool('mask_erase')}
              className={`h-8 rounded-md border text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                activeTool === 'mask_erase'
                  ? 'border-[#f092b4]/50 bg-[#3a1f28] text-[#f092b4]'
                  : 'border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <Eraser className="w-3.5 h-3.5" />
              Erase (X)
            </button>
          </div>

          <label className="block space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-ink-muted">Mask brush size</span>
              <span className="font-mono tabular-nums text-ink-primary">{maskBrushRadius} px</span>
            </div>
            <input
              type="range"
              min={4}
              max={150}
              step={2}
              value={maskBrushRadius}
              onChange={(e) => onChangeMaskBrushRadius(Number(e.target.value))}
              className="w-full accent-[#e879a0] cursor-pointer"
            />
          </label>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!canUndoMask}
                onClick={onUndoMask}
                aria-label="Undo mask edit"
                title="Undo mask edit"
                className="h-7 w-7 rounded border border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!canRedoMask}
                onClick={onRedoMask}
                aria-label="Redo mask edit"
                title="Redo mask edit"
                className="h-7 w-7 rounded border border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <button
              type="button"
              disabled={maskEdits.length === 0}
              onClick={onResetMaskToExtraction}
              className="h-7 px-2 rounded text-[11px] text-ink-secondary hover:text-[#f092b4] disabled:opacity-35 disabled:cursor-not-allowed flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Reset to extraction
            </button>
          </div>
        </div>

        {/* Perspective correction */}
        <div className="space-y-2 pt-2.5 border-t border-studio-border">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-[11px] font-medium text-ink-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={perspective.enabled}
                disabled={!imageAsset}
                onChange={(e) => onTogglePerspective(e.target.checked)}
                className="accent-[#e879a0] cursor-pointer"
              />
              Perspective warp
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!imageAsset}
                onClick={() => onSelectTool('perspective')}
                className={`text-[11px] font-medium cursor-pointer disabled:opacity-40 ${
                  activeTool === 'perspective'
                    ? 'text-[#7ed9a6]'
                    : 'text-accent hover:text-accent-hover'
                }`}
              >
                Handles (Q)
              </button>
              <button
                type="button"
                disabled={!imageAsset}
                onClick={onResetPerspectiveCorners}
                className="text-[11px] text-ink-muted hover:text-ink-primary cursor-pointer disabled:opacity-40"
              >
                Reset
              </button>
            </div>
          </div>

          {perspectiveValidation && !perspectiveValidation.valid && (
            <div className="rounded-md border border-[#6e2438] bg-[#2a121a] p-2 text-[11px] leading-relaxed text-[#f7b2c4]">
              {perspectiveValidation.error}
            </div>
          )}

          <p className="text-[11px] leading-relaxed text-ink-muted">
            Perspective correction straightens flat tilt only — it cannot recover hidden artwork
            or fully remove fabric folds.
          </p>
        </div>

        {/* Rotate & Flip */}
        <div className="space-y-2 pt-2.5 border-t border-studio-border">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-ink-secondary">Rotate & flip</span>
            <div className="flex items-center gap-2">
              <span className="font-mono tabular-nums text-ink-muted">
                {transform.rotation}°
                {transform.flipHorizontal ? ' · H' : ''}
                {transform.flipVertical ? ' · V' : ''}
              </span>
              {hasTransform && (
                <button
                  type="button"
                  onClick={onResetTransform}
                  className="text-ink-muted hover:text-ink-primary cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
          <div className="grid grid-cols-4 gap-1">
            <button
              type="button"
              disabled={!extractionPreview}
              onClick={onRotateLeft}
              title="Rotate 90° counter-clockwise"
              className="h-8 rounded border border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary disabled:opacity-40 flex items-center justify-center cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!extractionPreview}
              onClick={onRotateRight}
              title="Rotate 90° clockwise"
              className="h-8 rounded border border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary disabled:opacity-40 flex items-center justify-center cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!extractionPreview}
              onClick={onToggleFlipH}
              title="Flip horizontally"
              className={`h-8 rounded border flex items-center justify-center cursor-pointer disabled:opacity-40 ${
                transform.flipHorizontal
                  ? 'border-accent/45 bg-accent-muted text-accent'
                  : 'border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <FlipHorizontal2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!extractionPreview}
              onClick={onToggleFlipV}
              title="Flip vertically"
              className={`h-8 rounded border flex items-center justify-center cursor-pointer disabled:opacity-40 ${
                transform.flipVertical
                  ? 'border-accent/45 bg-accent-muted text-accent'
                  : 'border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <FlipVertical2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Tight crop to non-transparent pixels */}
        <div className="space-y-2 pt-2.5 border-t border-studio-border">
          <label className="flex items-center gap-2 text-[11px] font-medium text-ink-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={tightCrop.enabled}
              disabled={!extractionPreview}
              onChange={(e) => onUpdateTightCrop({ enabled: e.target.checked })}
              className="accent-[#e879a0] cursor-pointer"
            />
            Tight crop to artwork pixels
          </label>
          {tightCrop.enabled && (
            <label className="block space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-ink-muted">Crop padding</span>
                <span className="font-mono tabular-nums text-ink-primary">
                  {tightCrop.paddingPx} px
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={200}
                step={2}
                value={tightCrop.paddingPx}
                onChange={(e) => onUpdateTightCrop({ paddingPx: Number(e.target.value) })}
                className="w-full accent-[#e879a0] cursor-pointer"
              />
            </label>
          )}
        </div>

        {/* Apply full-res OpenCV refinement */}
        <button
          type="button"
          onClick={onApplyRefinement}
          disabled={!canRefine}
          className="w-full h-9 rounded-md border border-accent/50 bg-accent-muted text-accent text-xs font-semibold hover:bg-accent-muted/80 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          {isRefining ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Processing full resolution…
            </>
          ) : (
            <>
              <Check className="w-3.5 h-3.5" />
              {hasPendingRefinement ? 'Apply refinement' : 'Reapply refinement'}
            </>
          )}
        </button>

        {refinementError && (
          <div className="rounded-md border border-[#5d2f3e] bg-[#25141b] p-2.5 flex items-start gap-2 text-[11px] text-[#f7d6e2]">
            <AlertCircle className="w-3.5 h-3.5 text-[#f092b4] shrink-0 mt-0.5" />
            <span className="leading-relaxed">{refinementError}</span>
          </div>
        )}

        {refinedPreview && (
          <div className="space-y-2">
            {refinedPreview.meta.warnings.map((warning, idx) => (
              <div
                key={`rwarn-${idx}`}
                className="rounded-md border border-[#54401d] bg-[#241c0e] p-2 text-[11px] leading-relaxed text-[#f2d89b]"
              >
                {warning}
              </div>
            ))}
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-ink-secondary bg-studio-surface rounded-md px-2.5 py-2">
              <span>{refinedPreview.meta.foreground_pixels.toLocaleString()} px</span>
              <span>
                {refinedPreview.meta.width} × {refinedPreview.meta.height}
              </span>
            </dl>
          </div>
        )}

        {activeDownloadUrl && (
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={onOpenExport}
              className="w-full h-9 rounded-md bg-accent text-[#161013] text-xs font-semibold hover:bg-accent-hover flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Print export & sizing…
            </button>
            <a
              href={activeDownloadUrl}
              download={activeDownloadName}
              className="w-full h-7 rounded-md bg-studio-surface border border-studio-border text-[11px] font-medium text-ink-secondary hover:text-ink-primary hover:bg-studio-hover flex items-center justify-center gap-1.5"
            >
              {refinedPreview ? 'Download raw refined PNG' : 'Download raw extracted PNG'}
            </a>
          </div>
        )}
      </section>

      {/* 3. Source Image & Active Region */}
      <section className="p-4 border-b border-studio-border space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-ink-primary tracking-wide">
            Source & region
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenFilePicker}
              disabled={isDecoding}
              className="text-[11px] font-medium text-accent hover:text-accent-hover disabled:opacity-50 flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3 h-3" />
              {imageAsset ? 'Replace' : 'Upload'}
            </button>
            {imageAsset && (
              <button
                type="button"
                onClick={onRemoveImage}
                aria-label="Remove loaded image"
                className="text-ink-muted hover:text-[#f092b4] transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {!imageAsset ? (
          <p className="text-xs leading-relaxed text-ink-muted">
            No photo loaded. Drop a JPG, PNG, or WebP (max 25 MB) onto the canvas.
          </p>
        ) : (
          <div className="space-y-2.5 text-xs">
            <dl className="divide-y divide-studio-border">
              <div className="py-1 flex items-center justify-between gap-2">
                <dt className="text-ink-muted">Dimensions</dt>
                <dd className="font-mono tabular-nums text-ink-primary">
                  {imageAsset.width} × {imageAsset.height} px
                </dd>
              </div>
              <div className="py-1 flex items-center justify-between gap-2">
                <dt className="text-ink-muted">File</dt>
                <dd className="font-mono tabular-nums text-ink-secondary">
                  {imageAsset.format.toUpperCase()} · {formatFileSize(imageAsset.sizeBytes)}
                </dd>
              </div>
              <div className="py-1 flex items-center justify-between gap-2">
                <dt className="text-ink-muted">Pointer</dt>
                <dd className="font-mono tabular-nums text-ink-primary">
                  {cursorImage ? `${cursorImage.x}, ${cursorImage.y} px` : '—'}
                </dd>
              </div>
            </dl>

            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="flex items-center gap-1.5 text-ink-secondary">
                  <Crop className="w-3 h-3 text-accent" />
                  Crop: {cropRect ? `${cropRect.width}×${cropRect.height} px` : 'None'}
                </span>
                {cropRect && (
                  <button
                    type="button"
                    onClick={onClearCrop}
                    className="text-ink-muted hover:text-[#f092b4] cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="flex items-center gap-1.5 text-ink-secondary">
                  <Pentagon className="w-3 h-3 text-accent" />
                  Polygon:{' '}
                  {polygon && polygon.points.length > 0
                    ? `${polygon.points.length} pts${polyBounds ? ` (${polyBounds.width}×${polyBounds.height})` : ''}`
                    : 'None'}
                </span>
                <div className="flex items-center gap-2">
                  {polygon && !polygon.closed && polygon.points.length >= 3 && (
                    <button
                      type="button"
                      onClick={onClosePolygon}
                      className="text-accent hover:text-accent-hover cursor-pointer"
                    >
                      Close
                    </button>
                  )}
                  {polygon && polygon.points.length > 0 && (
                    <button
                      type="button"
                      onClick={onClearPolygon}
                      className="text-ink-muted hover:text-[#f092b4] cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            </div>

            {imageAsset.serverSync.status === 'failed' && (
              <div className="pt-2 border-t border-studio-border space-y-1.5">
                <p className="text-[11px] text-[#f092b4] leading-relaxed">
                  {imageAsset.serverSync.error}
                </p>
                <button
                  type="button"
                  onClick={onRetryServerUpload}
                  className="text-[11px] font-medium text-accent hover:text-accent-hover flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  Retry backend upload
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 4. Live FastAPI Backend Status */}
      <section ref={connectionSectionRef} className="p-4 border-b border-studio-border">
        <div className="flex items-center justify-between gap-2 mb-2">
          <h2 className="text-xs font-semibold text-ink-primary tracking-wide">
            Backend connection
          </h2>
          <button
            type="button"
            onClick={onRefreshHealth}
            disabled={isChecking}
            className="text-[11px] font-medium text-accent hover:text-accent-hover disabled:opacity-50 flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${isChecking ? 'animate-spin' : ''}`} />
            Recheck
          </button>
        </div>

        <div className="flex items-center gap-2 mb-1.5 text-xs">
          {isChecking && (
            <>
              <Loader2 className="w-3.5 h-3.5 text-ink-secondary animate-spin shrink-0" />
              <span className="text-ink-secondary">Checking {connection.endpoint}</span>
            </>
          )}
          {isConnected && (
            <>
              {isHealthy ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-[#7ed9a6] shrink-0" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 text-[#f2c97d] shrink-0" />
              )}
              <span
                className={isHealthy ? 'text-[#7ed9a6] font-medium' : 'text-[#f2c97d] font-medium'}
              >
                {isHealthy
                  ? `Connected · v${connection.data.version}`
                  : 'Connected · Missing packages'}
              </span>
            </>
          )}
          {connection.status === 'offline' && (
            <>
              <AlertCircle className="w-3.5 h-3.5 text-[#f092b4] shrink-0" />
              <span className="text-[#f092b4] font-medium">Offline · Backend unreachable</span>
            </>
          )}
        </div>

        {connection.status === 'offline' && (
          <div className="rounded-md bg-studio-canvas border border-studio-border p-2.5 mt-2">
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-[11px] text-ink-secondary">Start locally</span>
              <button
                type="button"
                onClick={handleCopySetup}
                className="text-[11px] text-accent hover:text-accent-hover flex items-center gap-1 cursor-pointer"
              >
                {copiedSnippet ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedSnippet ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="text-[10px] leading-relaxed font-mono text-ink-primary overflow-x-auto whitespace-pre">
              {SETUP_SNIPPET}
            </pre>
          </div>
        )}
      </section>

      {/* 5. Roadmap */}
      <section className="p-4">
        <h2 className="text-xs font-semibold text-ink-primary tracking-wide mb-2.5">
          Build phases
        </h2>
        <ol className="space-y-1.5 text-[11px]">
          {ROADMAP_PHASES.map((item) => (
            <li key={item.phase} className="flex items-baseline justify-between gap-2">
              <span className="flex items-baseline gap-2 min-w-0">
                <span
                  className={`font-mono tabular-nums ${
                    item.phase === 5
                      ? 'text-accent font-semibold'
                      : 'text-[#7ed9a6]'
                  }`}
                >
                  0{item.phase}
                </span>
                <span
                  className={
                    item.phase === 5 ? 'text-ink-primary font-medium' : 'text-ink-secondary'
                  }
                >
                  {item.title}
                </span>
              </span>
              <span
                className={
                  item.phase === 5 ? 'text-accent shrink-0' : 'text-[#7ed9a6] shrink-0'
                }
              >
                {item.status}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </aside>
  );
}
