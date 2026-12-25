import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  Lock,
  Unlock,
  X,
} from 'lucide-react';
import { formatFileSize } from '@/src/lib/imageValidation';
import {
  CM_PER_INCH,
  computeExportCanvasPixels,
  computeExportPlacement,
  convertUnitValue,
  PRINT_PRESETS,
} from '@/src/lib/printExport';
import type {
  ExportAlignX,
  ExportAlignY,
  ExportConfig,
  ExportPreviewAsset,
  ExportUnit,
  PreviewBackdrop,
} from '@/src/types/studio';

interface ExportModalProps {
  isOpen: boolean;
  artifactId: string | null;
  sourceLabel: string;
  sourceWidthPx: number;
  sourceHeightPx: number;
  artworkWidthPx: number;
  artworkHeightPx: number;
  resultBbox: { x: number; y: number; width: number; height: number } | null;
  previewImageUrl: string | null;
  hasPendingRefinement: boolean;
  config: ExportConfig;
  backdrop: PreviewBackdrop;
  isExporting: boolean;
  exportError: string | null;
  exportPreview: ExportPreviewAsset | null;
  onChangeConfig: (next: ExportConfig) => void;
  onChangeBackdrop: (backdrop: PreviewBackdrop) => void;
  onGenerateExport: () => void;
  onClose: () => void;
}

const ALIGN_ROWS: ExportAlignY[] = ['top', 'center', 'bottom'];
const ALIGN_COLS: ExportAlignX[] = ['left', 'center', 'right'];

export function ExportModal({
  isOpen,
  artifactId,
  sourceLabel,
  sourceWidthPx,
  sourceHeightPx,
  artworkWidthPx,
  artworkHeightPx,
  resultBbox,
  previewImageUrl,
  hasPendingRefinement,
  config,
  backdrop,
  isExporting,
  exportError,
  exportPreview,
  onChangeConfig,
  onChangeBackdrop,
  onGenerateExport,
  onClose,
}: ExportModalProps) {
  const [aspectRatio, setAspectRatio] = useState<number>(() =>
    config.height > 0 ? config.width / config.height : 12 / 16,
  );

  // Sync locked ratio whenever modal opens or user toggles lock on
  useEffect(() => {
    if (isOpen && config.height > 0 && config.width > 0) {
      setAspectRatio(config.width / config.height);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const effectiveArtW = config.trimTransparent ? artworkWidthPx : sourceWidthPx;
  const effectiveArtH = config.trimTransparent ? artworkHeightPx : sourceHeightPx;

  const canvasCheck = useMemo(
    () => computeExportCanvasPixels(config.unit, config.width, config.height, config.ppi),
    [config.height, config.ppi, config.unit, config.width],
  );

  const placement = useMemo(() => {
    if (!canvasCheck.valid) return null;
    return computeExportPlacement(
      effectiveArtW,
      effectiveArtH,
      canvasCheck.widthPx,
      canvasCheck.heightPx,
      config.ppi,
      config.paddingPx,
      config.alignX,
      config.alignY,
      config.allowUpscale,
    );
  }, [
    canvasCheck.heightPx,
    canvasCheck.valid,
    canvasCheck.widthPx,
    config.alignX,
    config.alignY,
    config.allowUpscale,
    config.paddingPx,
    config.ppi,
    effectiveArtH,
    effectiveArtW,
  ]);

  if (!isOpen) return null;

  const handleUnitChange = (nextUnit: ExportUnit) => {
    if (nextUnit === config.unit) return;
    const nextW = convertUnitValue(config.width, config.unit, nextUnit, config.ppi);
    const nextH = convertUnitValue(config.height, config.unit, nextUnit, config.ppi);
    onChangeConfig({ ...config, unit: nextUnit, width: nextW, height: nextH });
    if (nextH > 0) setAspectRatio(nextW / nextH);
  };

  const handleWidthChange = (raw: string) => {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) {
      onChangeConfig({ ...config, width: 0 });
      return;
    }
    if (config.lockAspect && aspectRatio > 0) {
      const nextH =
        config.unit === 'px'
          ? Math.max(1, Math.round(num / aspectRatio))
          : Number((num / aspectRatio).toFixed(2));
      onChangeConfig({ ...config, width: num, height: nextH });
    } else {
      onChangeConfig({ ...config, width: num });
    }
  };

  const handleHeightChange = (raw: string) => {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) {
      onChangeConfig({ ...config, height: 0 });
      return;
    }
    if (config.lockAspect && aspectRatio > 0) {
      const nextW =
        config.unit === 'px'
          ? Math.max(1, Math.round(num * aspectRatio))
          : Number((num * aspectRatio).toFixed(2));
      onChangeConfig({ ...config, width: nextW, height: num });
    } else {
      onChangeConfig({ ...config, height: num });
    }
  };

  const handleToggleLock = () => {
    const nextLock = !config.lockAspect;
    if (nextLock && config.width > 0 && config.height > 0) {
      setAspectRatio(config.width / config.height);
    }
    onChangeConfig({ ...config, lockAspect: nextLock });
  };

  const handleApplyPreset = (presetId: string) => {
    const preset = PRINT_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    onChangeConfig({
      ...config,
      unit: preset.unit,
      width: preset.width,
      height: preset.height,
      ppi: preset.ppi,
    });
    setAspectRatio(preset.width / preset.height);
  };

  const isExportCurrent =
    exportPreview !== null &&
    canvasCheck.valid &&
    exportPreview.meta.artifact_id === artifactId &&
    exportPreview.configSnapshot.unit === config.unit &&
    exportPreview.configSnapshot.width === config.width &&
    exportPreview.configSnapshot.height === config.height &&
    exportPreview.configSnapshot.ppi === config.ppi &&
    exportPreview.configSnapshot.paddingPx === config.paddingPx &&
    exportPreview.configSnapshot.alignX === config.alignX &&
    exportPreview.configSnapshot.alignY === config.alignY &&
    exportPreview.configSnapshot.allowUpscale === config.allowUpscale &&
    exportPreview.configSnapshot.trimTransparent === config.trimTransparent;

  const canGenerate =
    artifactId !== null &&
    canvasCheck.valid &&
    placement !== null &&
    placement.paddingValid &&
    effectiveArtW > 0 &&
    effectiveArtH > 0 &&
    !isExporting;

  const backdropStyle =
    backdrop === 'light'
      ? { backgroundColor: '#f4f4f6' }
      : backdrop === 'dark'
        ? { backgroundColor: '#111113' }
        : {
            backgroundColor: '#1e1e24',
            backgroundImage:
              'linear-gradient(45deg, #2b2b33 25%, transparent 25%), linear-gradient(-45deg, #2b2b33 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #2b2b33 75%), linear-gradient(-45deg, transparent 75%, #2b2b33 75%)',
            backgroundSize: '20px 20px',
            backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0px',
          };

  const canvasRatio =
    canvasCheck.valid && canvasCheck.heightPx > 0
      ? canvasCheck.widthPx / canvasCheck.heightPx
      : 12 / 16;

  const widthIn = canvasCheck.valid ? canvasCheck.widthPx / config.ppi : 0;
  const heightIn = canvasCheck.valid ? canvasCheck.heightPx / config.ppi : 0;
  const widthCm = widthIn * CM_PER_INCH;
  const heightCm = heightIn * CM_PER_INCH;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Print sizing and lossless PNG export"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 lg:p-6"
    >
      <div className="w-full max-w-[1040px] max-h-[92vh] rounded-lg border border-studio-border bg-studio-panel shadow-2xl flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="h-14 shrink-0 px-5 border-b border-studio-border flex items-center justify-between gap-4">
          <div>
            <h2
              className="text-sm font-semibold text-ink-primary"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Print export — Lossless RGBA PNG
            </h2>
            <p className="text-[11px] text-ink-muted">
              No white background, watermark, or hoodie photo added · Exact PPI metadata embedded
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export studio"
            className="w-8 h-8 rounded-md text-ink-secondary hover:text-ink-primary hover:bg-studio-hover flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body: Left live final preview, Right sizing controls */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden studio-scroll">
          {/* Preview stage */}
          <div className="shrink-0 lg:shrink lg:flex-1 min-h-[220px] lg:min-h-[300px] bg-studio-canvas p-4 lg:p-5 flex flex-col items-center justify-between gap-3 overflow-auto">
            <div className="w-full flex items-center justify-between gap-2 text-[11px]">
              <span className="font-mono tabular-nums text-ink-secondary">
                {isExportCurrent && exportPreview
                  ? `Exported PNG · ${exportPreview.meta.width_px} × ${exportPreview.meta.height_px} px @ ${exportPreview.meta.ppi} PPI`
                  : canvasCheck.valid
                    ? `Layout preview · ${canvasCheck.widthPx} × ${canvasCheck.heightPx} px @ ${config.ppi} PPI`
                    : 'Invalid canvas dimensions'}
              </span>
              <div className="flex items-center gap-1">
                {(['checkerboard', 'dark', 'light'] as const).map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => onChangeBackdrop(b)}
                    className={`h-6 px-2 rounded text-[11px] font-medium border cursor-pointer ${
                      backdrop === b
                        ? 'border-accent/45 bg-accent-muted text-accent'
                        : 'border-studio-border bg-studio-surface text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {b === 'checkerboard' ? 'Check' : b === 'dark' ? 'Dark' : 'Light'}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 w-full flex items-center justify-center min-h-[260px]">
              <div
                className="relative shadow-2xl border border-studio-border-strong overflow-hidden"
                style={{
                  ...backdropStyle,
                  aspectRatio: `${Math.max(0.2, Math.min(5, canvasRatio))}`,
                  maxHeight: '56vh',
                  maxWidth: '100%',
                  width: canvasRatio >= 1 ? '100%' : 'auto',
                  height: canvasRatio < 1 ? '56vh' : 'auto',
                }}
              >
                {isExportCurrent && exportPreview ? (
                  <img
                    src={exportPreview.previewObjectUrl}
                    alt="Final exported transparent PNG preview"
                    className="w-full h-full object-contain block"
                  />
                ) : (
                  canvasCheck.valid &&
                  placement &&
                  placement.paddingValid && (
                    <>
                      {config.paddingPx > 0 && (
                        <div
                          className="absolute border border-dashed border-accent/50 pointer-events-none"
                          style={{
                            left: `${(config.paddingPx / canvasCheck.widthPx) * 100}%`,
                            top: `${(config.paddingPx / canvasCheck.heightPx) * 100}%`,
                            right: `${(config.paddingPx / canvasCheck.widthPx) * 100}%`,
                            bottom: `${(config.paddingPx / canvasCheck.heightPx) * 100}%`,
                          }}
                        />
                      )}
                      {previewImageUrl &&
                        (config.trimTransparent && resultBbox && resultBbox.width > 0 && resultBbox.height > 0 ? (
                          <div
                            className="absolute overflow-hidden pointer-events-none select-none"
                            style={{
                              left: `${(placement.x / canvasCheck.widthPx) * 100}%`,
                              top: `${(placement.y / canvasCheck.heightPx) * 100}%`,
                              width: `${(placement.width / canvasCheck.widthPx) * 100}%`,
                              height: `${(placement.height / canvasCheck.heightPx) * 100}%`,
                            }}
                          >
                            <img
                              src={previewImageUrl}
                              alt="Print placement preview"
                              className="absolute max-w-none pointer-events-none select-none"
                              style={{
                                width: `${(sourceWidthPx / resultBbox.width) * 100}%`,
                                height: `${(sourceHeightPx / resultBbox.height) * 100}%`,
                                left: `${(-resultBbox.x / resultBbox.width) * 100}%`,
                                top: `${(-resultBbox.y / resultBbox.height) * 100}%`,
                              }}
                            />
                          </div>
                        ) : (
                          <img
                            src={previewImageUrl}
                            alt="Print placement preview"
                            className="absolute pointer-events-none select-none object-contain"
                            style={{
                              left: `${(placement.x / canvasCheck.widthPx) * 100}%`,
                              top: `${(placement.y / canvasCheck.heightPx) * 100}%`,
                              width: `${(placement.width / canvasCheck.widthPx) * 100}%`,
                              height: `${(placement.height / canvasCheck.heightPx) * 100}%`,
                            }}
                          />
                        ))}
                    </>
                  )
                )}
              </div>
            </div>

            <div className="w-full flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-ink-muted">
              <span>
                Source: {sourceLabel} ({effectiveArtW} × {effectiveArtH} px)
              </span>
              {canvasCheck.valid && (
                <span>
                  {widthIn.toFixed(2)} × {heightIn.toFixed(2)} in · {widthCm.toFixed(1)} ×{' '}
                  {heightCm.toFixed(1)} cm
                </span>
              )}
            </div>
          </div>

          {/* Right settings column */}
          <div className="w-full lg:w-[376px] shrink-0 border-t lg:border-t-0 lg:border-l border-studio-border overflow-y-auto studio-scroll p-5 space-y-4">
            {hasPendingRefinement && (
              <div className="rounded-md border border-[#54401d] bg-[#241c0e] p-2.5 text-[11px] leading-relaxed text-[#f2d89b]">
                You have unapplied mask edits, perspective, or transform changes. Apply refinement
                first if you want them included in the export.
              </div>
            )}

            {/* Presets */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-medium text-ink-secondary">Print presets</span>
              <div className="grid grid-cols-1 gap-1.5">
                {PRINT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset.id)}
                    className="w-full px-3 py-2 rounded-md border border-studio-border bg-studio-surface hover:border-accent/45 hover:bg-studio-hover text-left transition-colors cursor-pointer flex items-center justify-between gap-2"
                  >
                    <span className="text-xs font-medium text-ink-primary">{preset.label}</span>
                    <span className="text-[10px] font-mono text-ink-muted">{preset.description}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Unit + Dimensions + Aspect lock + PPI */}
            <div className="space-y-2.5 pt-2 border-t border-studio-border">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-ink-secondary">Canvas size</span>
                <div className="flex items-center gap-0.5 p-0.5 bg-studio-canvas rounded border border-studio-border">
                  {(['in', 'cm', 'px'] as const).map((u) => (
                    <button
                      key={u}
                      type="button"
                      onClick={() => handleUnitChange(u)}
                      className={`h-6 px-2.5 rounded text-[11px] font-medium cursor-pointer ${
                        config.unit === u
                          ? 'bg-studio-surface text-accent border border-studio-border-strong'
                          : 'text-ink-muted hover:text-ink-primary border border-transparent'
                      }`}
                    >
                      {u}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-ink-muted">Width ({config.unit})</span>
                  <input
                    type="number"
                    min={0.1}
                    step={config.unit === 'px' ? 10 : 0.25}
                    value={config.width || ''}
                    onChange={(e) => handleWidthChange(e.target.value)}
                    className="w-full h-8 px-2.5 rounded bg-studio-canvas border border-studio-border text-xs font-mono tabular-nums text-ink-primary focus:outline-none focus:border-accent"
                  />
                </label>

                <button
                  type="button"
                  onClick={handleToggleLock}
                  aria-pressed={config.lockAspect}
                  title={config.lockAspect ? 'Unlock aspect ratio' : 'Lock aspect ratio'}
                  className={`h-8 w-8 rounded border flex items-center justify-center cursor-pointer ${
                    config.lockAspect
                      ? 'border-accent/45 bg-accent-muted text-accent'
                      : 'border-studio-border bg-studio-surface text-ink-muted hover:text-ink-primary'
                  }`}
                >
                  {config.lockAspect ? (
                    <Lock className="w-3.5 h-3.5" />
                  ) : (
                    <Unlock className="w-3.5 h-3.5" />
                  )}
                </button>

                <label className="block space-y-1">
                  <span className="text-[11px] text-ink-muted">Height ({config.unit})</span>
                  <input
                    type="number"
                    min={0.1}
                    step={config.unit === 'px' ? 10 : 0.25}
                    value={config.height || ''}
                    onChange={(e) => handleHeightChange(e.target.value)}
                    className="w-full h-8 px-2.5 rounded bg-studio-canvas border border-studio-border text-xs font-mono tabular-nums text-ink-primary focus:outline-none focus:border-accent"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-ink-muted">Resolution (PPI)</span>
                  <span className="font-mono tabular-nums text-ink-primary">{config.ppi} PPI</span>
                </div>
                <input
                  type="number"
                  min={72}
                  max={1200}
                  step={10}
                  value={config.ppi || ''}
                  onChange={(e) =>
                    onChangeConfig({
                      ...config,
                      ppi: Math.max(72, Math.min(1200, Math.round(Number(e.target.value) || 300))),
                    })
                  }
                  className="w-full h-8 px-2.5 rounded bg-studio-canvas border border-studio-border text-xs font-mono tabular-nums text-ink-primary focus:outline-none focus:border-accent"
                />
              </label>

              {/* Required vs Original dimensions */}
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums bg-studio-surface rounded-md px-3 py-2 border border-studio-border">
                <dt className="text-ink-muted">Required canvas</dt>
                <dd className="text-right text-ink-primary">
                  {canvasCheck.valid
                    ? `${canvasCheck.widthPx} × ${canvasCheck.heightPx} px`
                    : 'Invalid'}
                </dd>
                <dt className="text-ink-muted">Original extracted</dt>
                <dd className="text-right text-ink-secondary">
                  {effectiveArtW} × {effectiveArtH} px
                </dd>
                {placement && placement.paddingValid && (
                  <>
                    <dt className="text-ink-muted">Effective PPI</dt>
                    <dd
                      className={`text-right ${
                        placement.effectivePpi >= 250
                          ? 'text-[#7ed9a6]'
                          : placement.effectivePpi >= 150
                            ? 'text-[#f2c97d]'
                            : 'text-[#f092b4]'
                      }`}
                    >
                      {Math.round(placement.effectivePpi)} PPI
                    </dd>
                  </>
                )}
              </dl>

              {!canvasCheck.valid && (
                <p className="text-[11px] text-[#f092b4] leading-relaxed">{canvasCheck.error}</p>
              )}
            </div>

            {/* Transparent padding & 9-point alignment */}
            <div className="space-y-2.5 pt-2 border-t border-studio-border">
              <label className="block space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-ink-secondary">Transparent padding</span>
                  <span className="font-mono tabular-nums text-ink-primary">
                    {config.paddingPx} px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={600}
                  step={10}
                  value={config.paddingPx}
                  onChange={(e) =>
                    onChangeConfig({ ...config, paddingPx: Number(e.target.value) })
                  }
                  className="w-full accent-[#e879a0] cursor-pointer"
                />
              </label>

              {placement && !placement.paddingValid && (
                <p className="text-[11px] text-[#f092b4] leading-relaxed">{placement.error}</p>
              )}

              <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] text-ink-secondary">Alignment</span>
                <div
                  role="group"
                  aria-label="Artwork alignment on canvas"
                  className="grid grid-cols-3 gap-1 p-1 rounded bg-studio-canvas border border-studio-border"
                >
                  {ALIGN_ROWS.map((ay) =>
                    ALIGN_COLS.map((ax) => {
                      const active = config.alignX === ax && config.alignY === ay;
                      return (
                        <button
                          key={`${ax}-${ay}`}
                          type="button"
                          onClick={() => onChangeConfig({ ...config, alignX: ax, alignY: ay })}
                          title={`Align ${ay} ${ax}`}
                          aria-label={`Align ${ay} ${ax}`}
                          className={`w-6 h-6 rounded flex items-center justify-center cursor-pointer ${
                            active
                              ? 'bg-accent-muted border border-accent/60'
                              : 'hover:bg-studio-hover border border-transparent'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              active ? 'bg-accent' : 'bg-ink-muted'
                            }`}
                          />
                        </button>
                      );
                    }),
                  )}
                </div>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.trimTransparent}
                  onChange={(e) =>
                    onChangeConfig({ ...config, trimTransparent: e.target.checked })
                  }
                  className="accent-[#e879a0] cursor-pointer"
                />
                Trim empty transparent margins before fitting
              </label>

              <label className="flex items-center gap-2 text-[11px] text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.allowUpscale}
                  onChange={(e) => onChangeConfig({ ...config, allowUpscale: e.target.checked })}
                  className="accent-[#e879a0] cursor-pointer"
                />
                Fit to canvas (upscale via bicubic interpolation)
              </label>
            </div>

            {/* Honest resolution / interpolation warnings */}
            {placement && placement.paddingValid && placement.upscaled && (
              <div className="rounded-md border border-[#54401d] bg-[#241c0e] p-2.5 flex items-start gap-2 text-[11px] leading-relaxed text-[#f2d89b]">
                <AlertTriangle className="w-3.5 h-3.5 text-[#f2c97d] shrink-0 mt-0.5" />
                <span>
                  Source artwork is smaller than this print size ({placement.scaleFactor.toFixed(2)}
                  × upscale). Resizing uses bicubic <strong>interpolation</strong> — it enlarges
                  pixels and does <strong>not</strong> add real detail.
                </span>
              </div>
            )}

            {placement && placement.paddingValid && !config.allowUpscale && effectiveArtW < canvasCheck.widthPx - config.paddingPx * 2 && effectiveArtH < canvasCheck.heightPx - config.paddingPx * 2 && (
              <p className="text-[11px] leading-relaxed text-ink-muted">
                Upscaling is off: artwork stays at native pixel size with transparent margins
                around it (no interpolation blur).
              </p>
            )}

            {exportError && (
              <div className="rounded-md border border-[#5d2f3e] bg-[#25141b] p-2.5 flex items-start gap-2 text-[11px] text-[#f7d6e2]">
                <AlertCircle className="w-3.5 h-3.5 text-[#f092b4] shrink-0 mt-0.5" />
                <span className="leading-relaxed">{exportError}</span>
              </div>
            )}

            {/* Verified backend export summary */}
            {isExportCurrent && exportPreview && (
              <div className="rounded-md border border-[#254434] bg-[#14231b] p-2.5 space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between text-[#7ed9a6] font-medium">
                  <span className="flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Ready to download
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatFileSize(exportPreview.meta.file_size_bytes)}
                  </span>
                </div>
                <p className="font-mono tabular-nums text-[#a8e6c2]">
                  {exportPreview.meta.width_px} × {exportPreview.meta.height_px} px ·{' '}
                  {exportPreview.meta.ppi} PPI · RGBA PNG
                </p>
                {exportPreview.meta.warnings.map((w, i) => (
                  <p key={`ew-${i}`} className="text-[#f2d89b] leading-relaxed">
                    {w}
                  </p>
                ))}
              </div>
            )}

            {/* Actions */}
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={onGenerateExport}
                disabled={!canGenerate}
                className="w-full h-9 rounded-md bg-accent text-[#161013] text-xs font-semibold hover:bg-accent-hover disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                {isExporting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Rendering lossless PNG…
                  </>
                ) : isExportCurrent ? (
                  'Regenerate print PNG'
                ) : (
                  'Generate print PNG'
                )}
              </button>

              {isExportCurrent && exportPreview && (
                <a
                  href={exportPreview.previewObjectUrl}
                  download={`naqsh-print-${exportPreview.meta.width_px}x${exportPreview.meta.height_px}-${exportPreview.meta.ppi}ppi.png`}
                  className="w-full h-9 rounded-md border border-accent/50 bg-accent-muted text-accent text-xs font-semibold hover:bg-accent-muted/80 flex items-center justify-center gap-2 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download PNG
                </a>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
