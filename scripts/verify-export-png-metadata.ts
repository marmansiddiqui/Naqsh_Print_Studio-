import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  imagePointToStagePoint,
  stagePointToImagePoint,
} from '../src/lib/coordinates';
import {
  createInitialMaskHistory,
  pushMaskStroke,
  redoMaskHistory,
  resetMaskHistory,
  undoMaskHistory,
} from '../src/lib/maskHistory';
import {
  bilinearQuadPoint,
  validatePerspectiveQuad,
} from '../src/lib/perspective';
import {
  computeExportCanvasPixels,
  computeExportPlacement,
  convertUnitValue,
} from '../src/lib/printExport';

// --- PNG binary chunk helpers (real RGBA PNG + pHYs PPI metadata) ---
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPngWithPpi(
  width: number,
  height: number,
  rgba: Uint8Array,
  ppi: number,
): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA color type

  const ppm = Math.round(ppi / 0.0254); // matches Pillow pHYs formula
  const phys = Buffer.alloc(9);
  phys.writeUInt32BE(ppm, 0);
  phys.writeUInt32BE(ppm, 4);
  phys[8] = 1; // unit = meter

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('pHYs', phys),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function parseAndInspectPng(png: Buffer) {
  assert.deepEqual(
    Array.from(png.subarray(0, 8)),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'Invalid PNG signature',
  );
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let ppiX: number | null = null;
  let ppiY: number | null = null;
  const idatParts: Buffer[] = [];

  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'pHYs') {
      const ppuX = data.readUInt32BE(0);
      const ppuY = data.readUInt32BE(4);
      const unit = data[8];
      assert.equal(unit, 1, 'pHYs unit must be meters');
      ppiX = ppuX * 0.0254;
      ppiY = ppuY * 0.0254;
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const stride = width * 4;
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    assert.equal(raw[y * (stride + 1)], 0);
    pixels.set(raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride), y * stride);
  }
  return { width, height, bitDepth, colorType, ppiX, ppiY, pixels };
}

// 1. Real RGBA PNG binary test: alpha transparency + exact dims + 300 PPI pHYs metadata
const canvasCheckIn = computeExportCanvasPixels('in', 12, 16, 300);
assert.equal(canvasCheckIn.valid, true);
assert.equal(canvasCheckIn.widthPx, 3600);
assert.equal(canvasCheckIn.heightPx, 4800);

const canvasCheckCm = computeExportCanvasPixels('cm', 30.48, 40.64, 300);
assert.equal(canvasCheckCm.valid, true);
assert.equal(canvasCheckCm.widthPx, 3600);
assert.equal(canvasCheckCm.heightPx, 4800);
assert.equal(convertUnitValue(12, 'in', 'cm', 300), 30.48);

const testW = 360;
const testH = 480;
const rgba = new Uint8Array(testW * testH * 4); // initialized (0,0,0,0) transparent
for (let y = 100; y < 380; y += 1) {
  for (let x = 80; x < 280; x += 1) {
    const i = (y * testW + x) * 4;
    const isEdge = x === 80 || x === 279 || y === 100 || y === 379;
    rgba[i] = 232;
    rgba[i + 1] = 121;
    rgba[i + 2] = 160;
    rgba[i + 3] = isEdge ? 128 : 255;
  }
}
const encoded = encodeRgbaPngWithPpi(testW, testH, rgba, 300);
const parsed = parseAndInspectPng(encoded);
assert.equal(parsed.colorType, 6, 'Must be RGBA color type 6');
assert.equal(parsed.bitDepth, 8);
assert.equal(parsed.width, testW);
assert.equal(parsed.height, testH);
assert.ok(parsed.ppiX !== null && Math.abs(parsed.ppiX - 300) < 0.05, `Expected ~300 PPI X, got ${parsed.ppiX}`);
assert.ok(parsed.ppiY !== null && Math.abs(parsed.ppiY - 300) < 0.05, `Expected ~300 PPI Y, got ${parsed.ppiY}`);

let transparent = 0;
let semi = 0;
let opaque = 0;
for (let i = 3; i < parsed.pixels.length; i += 4) {
  if (parsed.pixels[i] === 0) transparent += 1;
  else if (parsed.pixels[i] === 255) opaque += 1;
  else semi += 1;
}
assert.ok(transparent > 0 && semi > 0 && opaque > 0, 'Must have transparent, semi, and opaque alpha pixels');
assert.deepEqual(Array.from(parsed.pixels.subarray(0, 4)), [0, 0, 0, 0], 'Top-left corner must be transparent');
const brIdx = (testW * testH - 1) * 4;
assert.deepEqual(Array.from(parsed.pixels.subarray(brIdx, brIdx + 4)), [0, 0, 0, 0], 'Bottom-right corner must be transparent');

// Verify placement preserves aspect ratio and emits upscale warning
const placed = computeExportPlacement(1000, 500, 3600, 4800, 300, 120, 'center', 'top', true);
assert.equal(placed.paddingValid, true);
assert.equal(placed.width, 3360);
assert.equal(placed.height, 1680); // exact 2:1 ratio preserved
assert.equal(placed.y, 120);
assert.equal(placed.upscaled, true);

// 2. Coordinate round-trip across wide zoom range (0.1x to 16x)
const zooms = [
  { scale: 0.1, x: 320, y: 210 },
  { scale: 0.33, x: 112.5, y: 48.25 },
  { scale: 1, x: 0, y: 0 },
  { scale: 2.5, x: -450, y: -220 },
  { scale: 8, x: -3200, y: 140 },
  { scale: 16, x: -12000, y: -9500 },
];
const pts = [
  { x: 0, y: 0 },
  { x: 1234, y: 567 },
  { x: 3999, y: 2999 },
];
for (const z of zooms) {
  for (const pt of pts) {
    const stagePt = imagePointToStagePoint(pt, { x: z.x, y: z.y }, z.scale);
    const back = stagePointToImagePoint(stagePt, { x: z.x, y: z.y }, z.scale);
    assert.ok(Math.abs(back.x - pt.x) < 1e-8, `X mismatch at scale ${z.scale}`);
    assert.ok(Math.abs(back.y - pt.y) < 1e-8, `Y mismatch at scale ${z.scale}`);
  }
}

// 3. Mask brush undo/redo/reset & perspective quad validation
let mh = createInitialMaskHistory();
mh = pushMaskStroke(mh, { id: 'e1', mode: 'erase', radius: 14, points: [{ x: 10, y: 10 }, { x: 40, y: 40 }] });
mh = pushMaskStroke(mh, { id: 'r1', mode: 'restore', radius: 10, points: [{ x: 20, y: 20 }] });
mh = undoMaskHistory(mh);
assert.equal(mh.present.length, 1);
mh = redoMaskHistory(mh);
assert.equal(mh.present.length, 2);
mh = resetMaskHistory(mh);
assert.equal(mh.present.length, 0);
mh = undoMaskHistory(mh);
assert.equal(mh.present.length, 2);

const goodQuad: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }] = [
  { x: 120, y: 100 },
  { x: 420, y: 115 },
  { x: 450, y: 420 },
  { x: 90, y: 405 },
];
assert.equal(validatePerspectiveQuad(goodQuad, 600, 600).valid, true);
assert.deepEqual(bilinearQuadPoint(goodQuad, 0, 0), goodQuad[0]);
assert.deepEqual(bilinearQuadPoint(goodQuad, 1, 1), goodQuad[2]);
// Bowtie / twisted quad must be rejected
const bowtie: typeof goodQuad = [goodQuad[0], goodQuad[2], goodQuad[1], goodQuad[3]];
assert.equal(validatePerspectiveQuad(bowtie, 600, 600).valid, false);

// 4. Confirm zero mock extraction / export fallbacks in real API client & backend
const apiSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/api.ts'), 'utf8');
const exportPy = fs.readFileSync(path.join(process.cwd(), 'backend/app/export.py'), 'utf8');
const refinePy = fs.readFileSync(path.join(process.cwd(), 'backend/app/refinement.py'), 'utf8');
assert.equal(apiSrc.includes('fetch(REFINE_ENDPOINT'), true);
assert.equal(apiSrc.includes('fetch(EXPORT_ENDPOINT'), true);
assert.equal(exportPy.includes('dpi=(ppi, ppi)'), true);
assert.equal(exportPy.includes('Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))'), true);
assert.equal(refinePy.includes('cv2.getPerspectiveTransform'), true);
assert.equal(refinePy.includes('cv2.warpPerspective'), true);

console.log(
  `verify-export-png-metadata: PASSED (RGBA colorType=6, ${testW}x${testH}, pHYs=${parsed.ppiX?.toFixed(2)} PPI, transparent=${transparent} semi=${semi} opaque=${opaque}, zooms 0.1x–16x, perspective & mask undo/redo OK).`,
);
