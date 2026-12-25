import assert from 'node:assert/strict';
import { isRefineResponse } from '../src/lib/api.ts';
import { imagePointToStagePoint, stagePointToImagePoint } from '../src/lib/coordinates.ts';
import {
  createInitialMaskHistory,
  hasMaskEdits,
  pushMaskStroke,
  redoMaskHistory,
  resetMaskHistory,
  undoMaskHistory,
} from '../src/lib/maskHistory.ts';
import {
  bilinearQuadPoint,
  computeTightCropBounds,
  createDefaultPerspectiveCorners,
  validatePerspectiveQuad,
} from '../src/lib/perspective.ts';
import type { MaskEditStroke } from '../src/types/studio.ts';

// 1. Mask edit history (push, undo, redo, branch overwrite, reset-to-extraction + undo)
let mh = createInitialMaskHistory();
assert.equal(hasMaskEdits(mh.present), false);

const s1: MaskEditStroke = {
  id: 'm1',
  mode: 'erase',
  radius: 16,
  points: [{ x: 100, y: 120 }, { x: 140, y: 120 }],
};
const s2: MaskEditStroke = {
  id: 'm2',
  mode: 'restore',
  radius: 12,
  points: [{ x: 200, y: 210 }],
};
const s3: MaskEditStroke = {
  id: 'm3',
  mode: 'erase',
  radius: 24,
  points: [{ x: 300, y: 310 }],
};

mh = pushMaskStroke(mh, s1);
mh = pushMaskStroke(mh, s2);
assert.equal(mh.present.length, 2);
assert.equal(hasMaskEdits(mh.present), true);

mh = undoMaskHistory(mh);
assert.equal(mh.present.length, 1);
assert.equal(mh.present[0].id, 'm1');
assert.equal(mh.future.length, 1);

// Redo restores s2
mh = redoMaskHistory(mh);
assert.equal(mh.present.length, 2);
assert.equal(mh.present[1].id, 'm2');

// Undo then push branches history and clears redo stack
mh = undoMaskHistory(mh);
mh = pushMaskStroke(mh, s3);
assert.equal(mh.present.length, 2);
assert.equal(mh.present[1].id, 'm3');
assert.equal(mh.future.length, 0);

// Reset to extraction is reversible via undo
mh = resetMaskHistory(mh);
assert.equal(mh.present.length, 0);
mh = undoMaskHistory(mh);
assert.equal(mh.present.length, 2);
assert.equal(mh.present[1].id, 'm3');

// 2. Perspective quad helpers & validation
const defaults = createDefaultPerspectiveCorners(1000, 800);
assert.equal(defaults.length, 4);
const defaultCheck = validatePerspectiveQuad(defaults, 1000, 800);
assert.equal(defaultCheck.valid, true);
assert.ok(defaultCheck.area > 100000);

// Crop-framed default corners
const cropFramed = createDefaultPerspectiveCorners(1000, 800, {
  x: 100,
  y: 120,
  width: 400,
  height: 300,
});
assert.deepEqual(cropFramed[0], { x: 100, y: 120 });
assert.deepEqual(cropFramed[2], { x: 500, y: 420 });

// Valid tilted trapezoid
const trapezoidCheck = validatePerspectiveQuad(
  [
    { x: 150, y: 80 },
    { x: 450, y: 80 },
    { x: 520, y: 420 },
    { x: 80, y: 420 },
  ],
  600,
  500,
);
assert.equal(trapezoidCheck.valid, true);

// Reject twisted/bowtie quad
const twisted = validatePerspectiveQuad(
  [
    { x: 20, y: 20 },
    { x: 200, y: 200 },
    { x: 200, y: 20 },
    { x: 20, y: 200 },
  ],
  400,
  400,
);
assert.equal(twisted.valid, false);
assert.ok(twisted.error?.toLowerCase().includes('twisted'));

// Reject concave quad
const concave = validatePerspectiveQuad(
  [
    { x: 20, y: 20 },
    { x: 300, y: 20 },
    { x: 140, y: 90 },
    { x: 20, y: 300 },
  ],
  400,
  400,
);
assert.equal(concave.valid, false);

// Reject collinear points
const collinear = validatePerspectiveQuad(
  [
    { x: 10, y: 100 },
    { x: 80, y: 100 },
    { x: 160, y: 100 },
    { x: 240, y: 100 },
  ],
  400,
  400,
);
assert.equal(collinear.valid, false);

// Reject collapsed corners
const collapsed = validatePerspectiveQuad(
  [
    { x: 50, y: 50 },
    { x: 54, y: 54 },
    { x: 200, y: 200 },
    { x: 50, y: 200 },
  ],
  400,
  400,
);
assert.equal(collapsed.valid, false);

// Bilinear grid midpoint sanity
const mid = bilinearQuadPoint(defaults, 0.5, 0.5);
assert.equal(Math.round(mid.x), 500);
assert.equal(Math.round(mid.y), 400);

// 3. Tight crop padding & clamping
assert.equal(computeTightCropBounds(null, 500, 400, 16), null);
assert.deepEqual(
  computeTightCropBounds({ x: 100, y: 100, width: 200, height: 150 }, 500, 400, 0),
  { x: 100, y: 100, width: 200, height: 150 },
);
assert.deepEqual(
  computeTightCropBounds({ x: 100, y: 100, width: 200, height: 150 }, 500, 400, 20),
  { x: 80, y: 80, width: 240, height: 190 },
);
assert.deepEqual(
  computeTightCropBounds({ x: 5, y: 10, width: 490, height: 385 }, 500, 400, 25),
  { x: 0, y: 0, width: 500, height: 400 },
);

// 4. Coordinate mapping round-trip across zoom levels for perspective corners & mask strokes
for (const zoom of [0.25, 0.5, 1, 2.5, 6]) {
  const pos = { x: 112.5, y: -48.25 };
  const imgPt = { x: 1840, y: 960 };
  const stagePt = imagePointToStagePoint(imgPt, pos, zoom);
  const back = stagePointToImagePoint(stagePt, pos, zoom);
  assert.ok(Math.abs(back.x - imgPt.x) < 1e-6);
  assert.ok(Math.abs(back.y - imgPt.y) < 1e-6);
}

// 5. RefineResponse runtime guard
assert.equal(
  isRefineResponse({
    refinement_id: 'a'.repeat(32),
    image_id: 'b'.repeat(32),
    extraction_id: 'c'.repeat(32),
    width: 400,
    height: 300,
    original_width: 1200,
    original_height: 900,
    foreground_pixels: 45200,
    is_empty: false,
    result_bbox: { x: 0, y: 0, width: 400, height: 300 },
    warnings: [],
    preview_url: '/extractions/' + 'a'.repeat(32) + '/preview',
    mask_url: '/extractions/' + 'a'.repeat(32) + '/mask',
    created_at_utc: '2026-12-25T00:00:00+00:00',
    expires_at_utc: '2026-12-25T01:00:00+00:00',
  }),
  true,
);
assert.equal(isRefineResponse({ bad: true }), false);

console.log('Phase 4 verification passed: mask history, perspective quad validation, tight crop bounds, zoom mapping, and API guard.');
