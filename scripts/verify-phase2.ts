/**
 * Pure frontend logic verification script for Phase 2:
 * - Canvas <-> original image pixel coordinate mapping across zoom levels
 * - Rectangular crop normalization, clamping, and handle resizing
 * - Polygon bounding box and area math
 * - Selection undo / redo / reset immutable history
 * - File header magic-byte detection (JPG, PNG, WebP, invalid)
 *
 * Run with: npx tsx scripts/verify-phase2.ts
 */

import {
  clampRectPosition,
  getPolygonBoundingBox,
  imagePointToStagePoint,
  normalizeRect,
  polygonArea,
  resizeCropRectByHandle,
  stagePointToImagePoint,
} from '../src/lib/coordinates';
import { detectImageFormatFromBytes } from '../src/lib/imageValidation';
import {
  createInitialSelectionHistory,
  pushSelectionHistory,
  redoSelectionHistory,
  resetSelectionHistory,
  undoSelectionHistory,
} from '../src/lib/selectionHistory';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertNear(actual: number, expected: number, message: string, eps = 1e-6): void {
  if (Math.abs(actual - expected) > eps) {
    throw new Error(`Assertion failed: ${message} (expected ${expected}, got ${actual})`);
  }
}

// 1. Coordinate mapping round-trip across zoom levels & pan offsets
const zooms = [0.1, 0.25, 0.75, 1, 2.5, 8];
const offsets = [
  { x: 0, y: 0 },
  { x: 142.5, y: -88.25 },
  { x: -320, y: 210 },
];
for (const scale of zooms) {
  for (const pos of offsets) {
    const imgPt = { x: 1920, y: 1080 };
    const stagePt = imagePointToStagePoint(imgPt, pos, scale);
    const back = stagePointToImagePoint(stagePt, pos, scale);
    assertNear(back.x, imgPt.x, `round-trip x at scale=${scale}`);
    assertNear(back.y, imgPt.y, `round-trip y at scale=${scale}`);
  }
}

// 2. Rectangular crop normalization & clamping
const normalized = normalizeRect({ x: 900, y: 1200 }, { x: -40, y: 300 }, 1000, 1000);
assert(
  normalized.x === 0 &&
    normalized.y === 300 &&
    normalized.width === 900 &&
    normalized.height === 700,
  'normalizeRect should reorder reversed drags and clamp to image bounds',
);

const moved = clampRectPosition({ x: 950, y: -20, width: 200, height: 150 }, 1000, 800);
assert(moved.x === 800 && moved.y === 0, 'clampRectPosition should keep crop inside image');

const resized = resizeCropRectByHandle(
  { x: 100, y: 100, width: 300, height: 200 },
  'nw',
  { x: 50, y: 60 },
  1000,
  1000,
);
assert(
  resized.x === 50 && resized.y === 60 && resized.width === 350 && resized.height === 240,
  'resizeCropRectByHandle(nw) should anchor bottom-right corner',
);

const invertedPrevented = resizeCropRectByHandle(
  { x: 100, y: 100, width: 100, height: 100 },
  'nw',
  { x: 900, y: 900 },
  1000,
  1000,
);
assert(
  invertedPrevented.width >= 4 && invertedPrevented.height >= 4,
  'resizeCropRectByHandle should enforce minimum crop size',
);

// 3. Polygon bounding box and area
const square = {
  points: [
    { x: 100, y: 200 },
    { x: 300, y: 200 },
    { x: 300, y: 500 },
    { x: 100, y: 500 },
  ],
  closed: true,
};
const bbox = getPolygonBoundingBox(square);
assert(
  bbox !== null && bbox.x === 100 && bbox.y === 200 && bbox.width === 200 && bbox.height === 300,
  'polygon bounding box mismatch',
);
assertNear(polygonArea(square.points), 60000, 'polygon area mismatch');

// 4. Undo / Redo / Reset history
let hist = createInitialSelectionHistory();
assert(hist.past.length === 0 && hist.future.length === 0, 'initial history must be empty');

hist = pushSelectionHistory(hist, {
  cropRect: { x: 10, y: 20, width: 100, height: 200 },
  polygon: null,
});
hist = pushSelectionHistory(hist, {
  cropRect: { x: 10, y: 20, width: 100, height: 200 },
  polygon: square,
});
assert(hist.past.length === 2, 'history should have 2 past states');

hist = undoSelectionHistory(hist);
assert(hist.present.polygon === null && hist.present.cropRect !== null, 'undo should restore crop');

hist = redoSelectionHistory(hist);
assert(hist.present.polygon !== null && hist.present.polygon.closed, 'redo should restore polygon');

hist = resetSelectionHistory(hist);
assert(
  hist.present.cropRect === null && hist.present.polygon === null,
  'reset should clear crop and polygon selections',
);

hist = undoSelectionHistory(hist);
assert(hist.present.polygon !== null, 'undo after reset should restore previous selection');

// 5. Magic byte format validation
assert(
  detectImageFormatFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])) === 'jpg',
  'should detect JPEG magic bytes',
);
assert(
  detectImageFormatFromBytes(
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ) === 'png',
  'should detect PNG magic bytes',
);
assert(
  detectImageFormatFromBytes(
    new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]),
  ) === 'webp',
  'should detect WebP magic bytes',
);
assert(
  detectImageFormatFromBytes(new Uint8Array([0x3c, 0x73, 0x76, 0x67, 0x20, 0x3e])) === null,
  'should reject SVG/XML bytes',
);

console.log('Phase 2 frontend verification passed: coordinates, crop, polygon, history, and magic bytes OK.');
