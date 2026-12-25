import type { ExportAlignX, ExportAlignY, ExportUnit } from '@/src/types/studio';

export const CM_PER_INCH = 2.54;
export const DEFAULT_EXPORT_PPI = 300;
export const MIN_EXPORT_DIM = 16;
export const MAX_EXPORT_DIM = 8192;
export const MAX_EXPORT_PIXELS = 36_000_000;

export interface PrintPreset {
  id: string;
  label: string;
  description: string;
  unit: ExportUnit;
  width: number;
  height: number;
  ppi: number;
}

export const PRINT_PRESETS: PrintPreset[] = [
  {
    id: 'pod-12x16',
    label: '12 × 16 in @ 300 PPI',
    description: '3600 × 4800 px standard chest/back',
    unit: 'in',
    width: 12,
    height: 16,
    ppi: 300,
  },
  {
    id: 'pod-4500x5400',
    label: '4500 × 5400 px',
    description: '15 × 18 in @ 300 PPI POD standard',
    unit: 'px',
    width: 4500,
    height: 5400,
    ppi: 300,
  },
];

export function convertUnitValue(
  value: number,
  fromUnit: ExportUnit,
  toUnit: ExportUnit,
  ppi: number,
): number {
  if (!Number.isFinite(value) || value <= 0 || fromUnit === toUnit) return value;
  const safePpi = Math.max(72, Math.min(1200, Math.round(ppi) || DEFAULT_EXPORT_PPI));

  let px: number;
  if (fromUnit === 'in') px = value * safePpi;
  else if (fromUnit === 'cm') px = (value / CM_PER_INCH) * safePpi;
  else px = value;

  if (toUnit === 'in') return Number((px / safePpi).toFixed(2));
  if (toUnit === 'cm') return Number(((px / safePpi) * CM_PER_INCH).toFixed(2));
  return Math.round(px);
}

export function computeExportCanvasPixels(
  unit: ExportUnit,
  width: number,
  height: number,
  ppi: number,
): { widthPx: number; heightPx: number; valid: boolean; error: string | null } {
  const safePpi = Math.round(ppi);
  if (!Number.isFinite(safePpi) || safePpi < 72 || safePpi > 1200) {
    return {
      widthPx: 0,
      heightPx: 0,
      valid: false,
      error: 'PPI must be between 72 and 1200.',
    };
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return {
      widthPx: 0,
      heightPx: 0,
      valid: false,
      error: 'Width and height must be greater than zero.',
    };
  }

  let widthPx: number;
  let heightPx: number;
  if (unit === 'in') {
    widthPx = Math.round(width * safePpi);
    heightPx = Math.round(height * safePpi);
  } else if (unit === 'cm') {
    widthPx = Math.round((width / CM_PER_INCH) * safePpi);
    heightPx = Math.round((height / CM_PER_INCH) * safePpi);
  } else {
    widthPx = Math.round(width);
    heightPx = Math.round(height);
  }

  if (widthPx < MIN_EXPORT_DIM || heightPx < MIN_EXPORT_DIM) {
    return {
      widthPx,
      heightPx,
      valid: false,
      error: `Canvas too small (${widthPx}×${heightPx} px). Minimum is ${MIN_EXPORT_DIM} px per side.`,
    };
  }
  if (widthPx > MAX_EXPORT_DIM || heightPx > MAX_EXPORT_DIM) {
    return {
      widthPx,
      heightPx,
      valid: false,
      error: `Canvas too large (${widthPx}×${heightPx} px). Maximum is ${MAX_EXPORT_DIM} px per side.`,
    };
  }
  if (widthPx * heightPx > MAX_EXPORT_PIXELS) {
    return {
      widthPx,
      heightPx,
      valid: false,
      error: `Canvas (${widthPx}×${heightPx} px) exceeds the safe 36 MP browser export limit.`,
    };
  }

  return { widthPx, heightPx, valid: true, error: null };
}

export interface PlacementPreviewResult {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
  upscaled: boolean;
  interpolated: boolean;
  effectivePpi: number;
  paddingValid: boolean;
  error: string | null;
}

/**
 * Mirrors OpenCV.js worker placement math for live canvas preview and pre-export warnings.
 * Always preserves artwork aspect ratio — never stretches silently.
 */
export function computeExportPlacement(
  artworkW: number,
  artworkH: number,
  canvasW: number,
  canvasH: number,
  ppi: number,
  paddingPx: number,
  alignX: ExportAlignX,
  alignY: ExportAlignY,
  allowUpscale: boolean,
): PlacementPreviewResult {
  const pad = Math.max(0, Math.round(paddingPx));
  const innerW = canvasW - pad * 2;
  const innerH = canvasH - pad * 2;

  if (artworkW <= 0 || artworkH <= 0) {
    return {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      scaleFactor: 1,
      upscaled: false,
      interpolated: false,
      effectivePpi: 0,
      paddingValid: true,
      error: 'No artwork pixels available to place.',
    };
  }

  if (innerW < MIN_EXPORT_DIM || innerH < MIN_EXPORT_DIM) {
    return {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      scaleFactor: 1,
      upscaled: false,
      interpolated: false,
      effectivePpi: 0,
      paddingValid: false,
      error: `Padding (${pad} px) leaves too little room inside ${canvasW}×${canvasH} px.`,
    };
  }

  const rawScale = Math.min(innerW / artworkW, innerH / artworkH);
  const scale = allowUpscale ? rawScale : Math.min(1, rawScale);
  const fitW = Math.max(1, Math.min(innerW, Math.round(artworkW * scale)));
  const fitH = Math.max(1, Math.min(innerH, Math.round(artworkH * scale)));

  const x =
    alignX === 'left'
      ? pad
      : alignX === 'right'
        ? pad + (innerW - fitW)
        : pad + Math.floor((innerW - fitW) / 2);

  const y =
    alignY === 'top'
      ? pad
      : alignY === 'bottom'
        ? pad + (innerH - fitH)
        : pad + Math.floor((innerH - fitH) / 2);

  const upscaled = fitW > artworkW || fitH > artworkH;
  const downscaled = fitW < artworkW || fitH < artworkH;
  const effectivePpi = Math.min(artworkW / (fitW / ppi), artworkH / (fitH / ppi));

  return {
    x,
    y,
    width: fitW,
    height: fitH,
    scaleFactor: scale,
    upscaled,
    interpolated: upscaled || downscaled,
    effectivePpi,
    paddingValid: true,
    error: null,
  };
}
