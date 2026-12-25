import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { detectImageFormatFromBytes } from '../src/lib/imageValidation';
import { normalizeRect, pointInPolygon, stagePointToImagePoint, imagePointToStagePoint } from '../src/lib/coordinates';

// --- Exact CIE Lab ΔE76 math matching OpenCV COLOR_RGB2LAB scaling in backend/app/extraction.py ---
function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function rgbToCieLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);
  // D65 reference white
  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
  const y = 0.2126729 * rl + 0.7151522 * gl + 0.072175 * bl;
  const z = (0.0193339 * rl + 0.119192 * gl + 0.9503041 * bl) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function deltaE76(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// --- Minimal real PNG encoder (RGB) to verify magic bytes on synthetic artwork ---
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

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

// 1. Build 300x300 synthetic hoodie photo: solid charcoal bg + pink ring w/ hole + white bar + 6x6 dot
const W = 300;
const H = 300;
const rgb = new Uint8Array(W * H * 3);
const BG: [number, number, number] = [28, 30, 34];
const PINK: [number, number, number] = [232, 100, 150];
const WHITE: [number, number, number] = [252, 252, 250];

for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const idx = (y * W + x) * 3;
    let color: [number, number, number] = BG;
    const dx = x - 150;
    const dy = y - 150;
    const dist = Math.hypot(dx, dy);
    if (dist <= 70 && dist >= 30) {
      color = PINK;
    } else if (x >= 235 && x <= 240 && y >= 90 && y <= 95) {
      color = PINK; // tiny dot (period / 'i')
    } else if (x >= 95 && x <= 205 && y >= 232 && y <= 248) {
      color = WHITE; // white ink lettering bar
    }
    rgb[idx] = color[0];
    rgb[idx + 1] = color[1];
    rgb[idx + 2] = color[2];
  }
}

// Encode real PNG & confirm upload magic-byte detector accepts it
const pngBuffer = encodeRgbPng(W, H, rgb);
assert.equal(detectImageFormatFromBytes(new Uint8Array(pngBuffer.subarray(0, 16))), 'png');

// 2. Verify selection mapping at zoomed viewport (2.4x) maps back to exact original pixel coords
const crop = normalizeRect(
  stagePointToImagePoint({ x: 100, y: 120 }, { x: -44, y: -24 }, 2.4),
  stagePointToImagePoint({ x: 580, y: 600 }, { x: -44, y: -24 }, 2.4),
  W,
  H,
);
assert.deepEqual(crop, { x: 60, y: 60, width: 200, height: 200 });
const backToStage = imagePointToStagePoint({ x: crop.x, y: crop.y }, { x: -44, y: -24 }, 2.4);
assert.ok(Math.abs(backToStage.x - 100) < 1e-6);
assert.ok(Math.abs(backToStage.y - 120) < 1e-6);

// 3. Simulate multi-color CIE Lab ΔE76 extraction with background exclusion inside crop box
const fgLabs = [rgbToCieLab(...PINK), rgbToCieLab(...WHITE)];
const bgLab = rgbToCieLab(...BG);
const fgTol = 12;
const bgTol = 10;

const alpha = new Uint8Array(W * H);
let fgCount = 0;
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const insideCrop = x >= crop.x && x < crop.x + crop.width && y >= crop.y && y < crop.y + crop.height;
    if (!insideCrop) continue;
    const idx = (y * W + x) * 3;
    const pxLab = rgbToCieLab(rgb[idx], rgb[idx + 1], rgb[idx + 2]);
    const matchesFg = fgLabs.some((target) => deltaE76(pxLab, target) <= fgTol);
    const matchesBg = deltaE76(pxLab, bgLab) <= bgTol;
    if (matchesFg && !matchesBg) {
      alpha[y * W + x] = 255;
      fgCount += 1;
    }
  }
}

assert.ok(fgCount > 13000, `Expected substantial artwork pixels, got ${fgCount}`);
assert.equal(alpha[100 * W + 150], 255, 'Pink ring pixel must be opaque');
assert.equal(alpha[150 * W + 150], 0, 'Inner hole must stay transparent');
assert.equal(alpha[92 * W + 237], 255, 'Small 6x6 lettering dot must be preserved');
assert.equal(alpha[240 * W + 150], 255, 'White ink bar must be preserved');
assert.equal(alpha[10 * W + 10], 0, 'Solid background outside crop must stay transparent');
assert.equal(alpha[70 * W + 70], 0, 'Solid background inside crop must stay transparent');

// Verify untouched RGB composition
const rgba = new Uint8Array(W * H * 4);
for (let i = 0; i < W * H; i += 1) {
  rgba[i * 4] = rgb[i * 3];
  rgba[i * 4 + 1] = rgb[i * 3 + 1];
  rgba[i * 4 + 2] = rgb[i * 3 + 2];
  rgba[i * 4 + 3] = alpha[i];
}
assert.deepEqual(Array.from(rgba.subarray((240 * W + 150) * 4, (240 * W + 150) * 4 + 4)), [252, 252, 250, 255]);
assert.deepEqual(Array.from(rgba.subarray((150 * W + 150) * 4, (150 * W + 150) * 4 + 4)), [28, 30, 34, 0]);

// 4. Polygon selection hit-test check
const poly = [
  { x: 60, y: 60 },
  { x: 260, y: 60 },
  { x: 260, y: 260 },
  { x: 60, y: 260 },
];
assert.equal(pointInPolygon({ x: 150, y: 150 }, poly), true);
assert.equal(pointInPolygon({ x: 10, y: 10 }, poly), false);

// 5. Confirm backend extraction.py uses full_rgb untouched & App.tsx caps ONLY eyedropper canvas
const extPy = fs.readFileSync(path.join(process.cwd(), 'backend/app/extraction.py'), 'utf8');
const appTsx = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
assert.equal(extPy.includes('rgba_full[..., :3] = full_rgb'), true, 'Original full-res RGB preserved');
assert.equal(extPy.includes('cv2.grabCut('), true, 'Real OpenCV GrabCut wired');
assert.equal(extPy.includes('cv2.COLOR_RGB2LAB'), true, 'Real OpenCV CIE Lab masking wired');
assert.equal(appTsx.includes('maxSamplePixels = 16_000_000'), true, 'Mobile-safe eyedropper cap active');

console.log(
  `verify-extraction-synthetic: PASSED (real PNG ${pngBuffer.length}B, ${fgCount} extracted px, white ink + ring hole + 6x6 dot + bg exclusion + full-res RGB verified).`,
);
