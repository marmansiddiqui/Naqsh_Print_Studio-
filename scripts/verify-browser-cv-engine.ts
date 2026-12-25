/**
 * End-to-end verification of the ACTUAL browser-side OpenCV.js engine (`public/cv-engine.js`)
 * and lossless RGBA PNG encoder (`src/lib/pngEncoder.ts`).
 *
 * Exercises:
 *  1. Runtime capability detection (OpenCV.js 5.0, grabCut, Lab, warpPerspective, morphology, etc.)
 *  2. Color extraction (Lab tolerance, white ink preservation, intentional hole, tiny 4x4 dot, bg exclusion)
 *  3. GrabCut extraction with rectangle & FG/BG stroke constraints
 *  4. Empty-mask warning handling
 *  5. Refinement: erase/restore mask strokes, 4-corner perspective warp (valid + bowtie reject),
 *     90° rotate & flip, and tight crop
 *  6. Print export layout: exact dimensions, transparent padding, aspect preservation,
 *     low-res interpolation warning, and empty-mask rejection
 *  7. Real binary RGBA PNG encoding with colorType=6 and pHYs = 300.00 PPI metadata
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { encodeRgbaPngWithPpi } from '../src/lib/pngEncoder.ts';

const require = createRequire(import.meta.url);
const cvPromise = require('@techstark/opencv-js');
const engine = require('../public/cv-engine.js');

function readPngMetadata(png: Uint8Array) {
  assert.deepEqual(
    Array.from(png.subarray(0, 8)),
    [137, 80, 78, 71, 13, 10, 26, 10],
    'Invalid PNG signature',
  );
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let ppiX = 0;
  let ppiY = 0;
  let hasIdat = false;
  let hasIend = false;

  while (pos < png.length) {
    const length = view.getUint32(pos, false);
    const type = String.fromCharCode(
      png[pos + 4],
      png[pos + 5],
      png[pos + 6],
      png[pos + 7],
    );
    const dataStart = pos + 8;
    if (type === 'IHDR') {
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = png[dataStart + 8];
      colorType = png[dataStart + 9];
    } else if (type === 'pHYs') {
      const ppmX = view.getUint32(dataStart, false);
      const ppmY = view.getUint32(dataStart + 4, false);
      const unit = png[dataStart + 8];
      assert.equal(unit, 1, 'pHYs unit must be meters (1)');
      ppiX = ppmX * 0.0254;
      ppiY = ppmY * 0.0254;
    } else if (type === 'IDAT') {
      hasIdat = true;
    } else if (type === 'IEND') {
      hasIend = true;
    }
    pos += 12 + length;
  }

  return { width, height, bitDepth, colorType, ppiX, ppiY, hasIdat, hasIend };
}

function makeSyntheticHoodiePhoto(width: number, height: number): Uint8ClampedArray {
  // Dark charcoal hoodie background (28, 30, 36)
  // White square artwork (40..120, 40..120) with intentional 24x24 hole (68..92, 68..92)
  // Small 4x4 white dot at (130..134, 42..46) to verify tiny lettering/dots aren't dropped by default
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const inSquare = x >= 40 && x < 120 && y >= 40 && y < 120;
      const inHole = x >= 68 && x < 92 && y >= 68 && y < 92;
      const inDot = x >= 130 && x < 134 && y >= 42 && y < 46;
      if ((inSquare && !inHole) || inDot) {
        rgba[i] = 248;
        rgba[i + 1] = 249;
        rgba[i + 2] = 250;
        rgba[i + 3] = 255;
      } else {
        rgba[i] = 28;
        rgba[i + 1] = 30;
        rgba[i + 2] = 36;
        rgba[i + 3] = 255;
      }
    }
  }
  return rgba;
}

async function main() {
  const cv = await Promise.resolve(cvPromise);
  const caps = engine.detectCapabilities(cv);
  assert.equal(caps.ready, true, 'OpenCV.js engine must be ready');
  assert.equal(caps.grabCut, true, 'grabCut must be available in @techstark/opencv-js 5.0');
  assert.equal(caps.labColor, true, 'COLOR_RGB2Lab must be available');
  assert.equal(caps.perspective, true, 'Perspective transform must be available');
  assert.equal(caps.connectedComponents, true, 'connectedComponentsWithStats must be available');

  const W = 160;
  const H = 160;
  const photo = makeSyntheticHoodiePhoto(W, H);

  // 1. Color extraction (white ink + intentional hole + tiny dot + bg exclusion)
  const colorRes = engine.runExtraction(cv, {
    width: W,
    height: H,
    rgbaBuffer: photo.slice().buffer,
    mode: 'color',
    region: { crop_rect: { x: 20, y: 20, width: 130, height: 120 }, polygon: null },
    settings: {
      foreground_colors: [{ r: 248, g: 249, b: 250 }],
      foreground_tolerance: 18,
      background_colors: [{ r: 28, g: 30, b: 36 }],
      background_tolerance: 12,
      feather_radius: 0,
      min_component_area: 0,
      morph_operation: 'none',
      fill_holes_max_area: 0,
    },
  });
  const expectedWhitePx = 80 * 80 - 24 * 24 + 4 * 4; // 6400 - 576 + 16 = 5840
  assert.equal(colorRes.confidence, 'high');
  assert.equal(colorRes.stats.foreground_pixels, expectedWhitePx);
  assert.equal(colorRes.stats.component_count, 2, 'Should keep both square and 4x4 dot by default');

  const colorRgba = new Uint8ClampedArray(colorRes.previewBuffer);
  // Hole center must be transparent
  assert.equal(colorRgba[(80 * W + 80) * 4 + 3], 0, 'Intentional hole must remain transparent');
  // Artwork corner must retain original white RGB + opaque alpha
  assert.equal(colorRgba[(45 * W + 45) * 4 + 0], 248);
  assert.equal(colorRgba[(45 * W + 45) * 4 + 3], 255);
  // Background pixel must be transparent (hoodie fabric never exported)
  assert.equal(colorRgba[(25 * W + 25) * 4 + 3], 0);

  // 2. Empty color extraction warning
  const emptyRes = engine.runExtraction(cv, {
    width: W,
    height: H,
    rgbaBuffer: photo.slice().buffer,
    mode: 'color',
    region: { crop_rect: { x: 20, y: 20, width: 120, height: 120 }, polygon: null },
    settings: {
      foreground_colors: [{ r: 10, g: 220, b: 20 }],
      foreground_tolerance: 5,
    },
  });
  assert.equal(emptyRes.confidence, 'empty');
  assert.equal(emptyRes.stats.foreground_pixels, 0);
  assert.ok(emptyRes.warnings.length > 0);

  // 3. GrabCut extraction with brush constraints
  const gcRes = engine.runExtraction(cv, {
    width: W,
    height: H,
    rgbaBuffer: photo.slice().buffer,
    mode: 'grabcut',
    region: { crop_rect: { x: 20, y: 20, width: 125, height: 120 }, polygon: null },
    settings: {
      grabcut_iterations: 3,
      strokes: [
        { label: 'fg', radius: 6, points: [{ x: 55, y: 55 }] },
        { label: 'bg', radius: 6, points: [{ x: 80, y: 80 }] },
      ],
    },
  });
  assert.ok(gcRes.stats.foreground_pixels > 4000 && gcRes.stats.foreground_pixels < 7000);
  const gcRgba = new Uint8ClampedArray(gcRes.previewBuffer);
  assert.equal(gcRgba[(80 * W + 80) * 4 + 3], 0, 'GrabCut BG stroke inside hole must be removed');

  // 4. Refinement: mask erase/restore + bowtie reject + valid perspective + rotate + tight crop
  const baseMask = new Uint8Array(colorRes.maskBuffer);
  assert.throws(
    () =>
      engine.runRefinement(cv, {
        width: W,
        height: H,
        rgbaBuffer: photo.slice().buffer,
        baseMaskBuffer: baseMask.slice().buffer,
        perspective: {
          enabled: true,
          corners: [
            { x: 20, y: 20 },
            { x: 140, y: 140 },
            { x: 140, y: 20 },
            { x: 20, y: 140 },
          ],
        },
      }),
    /bowtie|cross/i,
  );

  const refined = engine.runRefinement(cv, {
    width: W,
    height: H,
    rgbaBuffer: photo.slice().buffer,
    baseMaskBuffer: baseMask.slice().buffer,
    mask_edits: [
      { mode: 'erase', radius: 5, points: [{ x: 132, y: 44 }] },
      { mode: 'restore', radius: 2, points: [{ x: 80, y: 80 }] },
    ],
    perspective: {
      enabled: true,
      corners: [
        { x: 20, y: 20 },
        { x: 140, y: 20 },
        { x: 140, y: 140 },
        { x: 20, y: 140 },
      ],
    },
    transform: { rotation: 90, flip_horizontal: true, flip_vertical: false },
    tight_crop: { enabled: true, padding_px: 4 },
  });
  assert.equal(refined.is_empty, false);
  assert.ok(refined.width < W && refined.height < H, 'Tight crop should shrink canvas bounds');

  // 5. Print export layout + exact dimensions + low-res interpolation warning + PNG binary metadata
  const exp = engine.runExportLayout(cv, {
    width: refined.width,
    height: refined.height,
    rgbaBuffer: refined.previewBuffer,
    unit: 'in',
    targetWidth: 1.2,
    targetHeight: 1.6,
    ppi: 300,
    padding_px: 12,
    align_x: 'center',
    align_y: 'center',
    allow_upscale: true,
    trim_transparent: true,
  });
  assert.equal(exp.width_px, 360);
  assert.equal(exp.height_px, 480);
  assert.equal(exp.has_transparency, true);
  assert.equal(exp.upscaled, true);
  assert.ok(exp.warnings.some((w: string) => /interpolation/i.test(w)));

  // Empty export rejection
  assert.throws(
    () =>
      engine.runExportLayout(cv, {
        width: 32,
        height: 32,
        rgbaBuffer: new Uint8Array(32 * 32 * 4).buffer,
        unit: 'px',
        targetWidth: 64,
        targetHeight: 64,
        ppi: 300,
      }),
    /empty transparent mask/i,
  );

  // 6. Real lossless RGBA PNG encoding with pHYs = 300.00 PPI
  const pngBytes = await encodeRgbaPngWithPpi(
    new Uint8ClampedArray(exp.rgbaBuffer),
    exp.width_px,
    exp.height_px,
    exp.ppi,
  );
  const meta = readPngMetadata(pngBytes);
  assert.equal(meta.width, 360);
  assert.equal(meta.height, 480);
  assert.equal(meta.bitDepth, 8);
  assert.equal(meta.colorType, 6, 'PNG colorType must be 6 (RGBA)');
  assert.ok(Math.abs(meta.ppiX - 300) < 0.05, `Expected ~300 PPI, got ${meta.ppiX}`);
  assert.ok(Math.abs(meta.ppiY - 300) < 0.05, `Expected ~300 PPI, got ${meta.ppiY}`);
  assert.equal(meta.hasIdat, true);
  assert.equal(meta.hasIend, true);

  console.log(
    `verify-browser-cv-engine: PASSED (OpenCV.js 5.0 WASM, GrabCut=${caps.grabCut}, ` +
      `Color=${colorRes.stats.foreground_pixels}px, GC=${gcRes.stats.foreground_pixels}px, ` +
      `Refined=${refined.width}x${refined.height}, PNG=${meta.width}x${meta.height} colorType=${meta.colorType} ` +
      `pHYs=${meta.ppiX.toFixed(2)} PPI ${pngBytes.byteLength}B)`,
  );
}

main().catch((err) => {
  console.error('verify-browser-cv-engine FAILED:', err);
  process.exit(1);
});
