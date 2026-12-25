import assert from 'node:assert/strict';
import { isExportResponse } from '../src/lib/api.ts';
import {
  computeExportCanvasPixels,
  computeExportPlacement,
  convertUnitValue,
  PRINT_PRESETS,
} from '../src/lib/printExport.ts';

// 1. Presets match exact print-on-demand specifications
const p12x16 = PRINT_PRESETS.find((p) => p.id === 'pod-12x16');
assert.ok(p12x16);
const p12x16Px = computeExportCanvasPixels(p12x16.unit, p12x16.width, p12x16.height, p12x16.ppi);
assert.equal(p12x16Px.valid, true);
assert.equal(p12x16Px.widthPx, 3600);
assert.equal(p12x16Px.heightPx, 4800);

const p4500 = PRINT_PRESETS.find((p) => p.id === 'pod-4500x5400');
assert.ok(p4500);
const p4500Px = computeExportCanvasPixels(p4500.unit, p4500.width, p4500.height, p4500.ppi);
assert.equal(p4500Px.valid, true);
assert.equal(p4500Px.widthPx, 4500);
assert.equal(p4500Px.heightPx, 5400);

// 2. Unit conversion accuracy (inches <-> cm <-> px at 300 PPI)
assert.equal(convertUnitValue(10, 'in', 'cm', 300), 25.4);
assert.equal(convertUnitValue(25.4, 'cm', 'in', 300), 10);
assert.equal(convertUnitValue(12, 'in', 'px', 300), 3600);
assert.equal(convertUnitValue(4500, 'px', 'in', 300), 15);

// 3. Invalid canvas dimension bounds
assert.equal(computeExportCanvasPixels('in', 0, 12, 300).valid, false);
assert.equal(computeExportCanvasPixels('in', 10, 10, 50).valid, false);
assert.equal(computeExportCanvasPixels('px', 14000, 1000, 300).valid, false);

// 4. Placement preserves aspect ratio without silent stretching + alignment & padding
const placeUpscaled = computeExportPlacement(
  800,
  400, // 2:1 aspect ratio
  3600,
  4800,
  300,
  100,
  'center',
  'top',
  true,
);
assert.equal(placeUpscaled.paddingValid, true);
assert.equal(placeUpscaled.upscaled, true);
assert.equal(placeUpscaled.interpolated, true);
assert.equal(placeUpscaled.width, 3400);
assert.equal(placeUpscaled.height, 1700);
assert.equal(placeUpscaled.x, 100);
assert.equal(placeUpscaled.y, 100);
assert.ok(Math.abs(placeUpscaled.width / placeUpscaled.height - 2.0) < 1e-6);
assert.ok(placeUpscaled.effectivePpi < 100);

// No upscale keeps native pixels aligned bottom-right inside padding
const placeNative = computeExportPlacement(
  800,
  400,
  3600,
  4800,
  300,
  100,
  'right',
  'bottom',
  false,
);
assert.equal(placeNative.upscaled, false);
assert.equal(placeNative.interpolated, false);
assert.equal(placeNative.width, 800);
assert.equal(placeNative.height, 400);
assert.equal(placeNative.x, 3600 - 100 - 800);
assert.equal(placeNative.y, 4800 - 100 - 400);

// Excessive padding rejected
const badPad = computeExportPlacement(800, 400, 400, 400, 300, 198, 'center', 'center', true);
assert.equal(badPad.paddingValid, false);

// 5. ExportResponse runtime guard
assert.equal(
  isExportResponse({
    export_id: 'a'.repeat(32),
    artifact_id: 'b'.repeat(32),
    width_px: 3600,
    height_px: 4800,
    width_in: 12,
    height_in: 16,
    width_cm: 30.48,
    height_cm: 40.64,
    ppi: 300,
    source_width_px: 1200,
    source_height_px: 1600,
    artwork_width_px: 1000,
    artwork_height_px: 1200,
    placement: { x: 0, y: 240, width: 3600, height: 4320 },
    padding_px: 0,
    align_x: 'center',
    align_y: 'center',
    scale_factor: 3.6,
    interpolated: true,
    upscaled: true,
    resampling_method: 'bicubic_interpolation',
    effective_ppi: 83.3,
    has_transparency: true,
    file_size_bytes: 512000,
    warnings: ['interpolation warning'],
    download_url: '/exports/' + 'a'.repeat(32) + '/download',
    created_at_utc: '2026-12-25T00:00:00+00:00',
    expires_at_utc: '2026-12-25T01:00:00+00:00',
  }),
  true,
);
assert.equal(isExportResponse({ invalid: true }), false);

console.log('Phase 5 verification passed: presets, unit conversion, aspect-preserving placement, padding bounds, and API guard.');
