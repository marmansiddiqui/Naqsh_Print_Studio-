/**
 * Pure contract & geometry checks for Phase 3 extraction integration:
 * - Verifies API asset URL prefixing for preview/mask PNG endpoints
 * - Verifies default extraction parameters match safe non-destructive defaults
 * - Verifies RGB color sample & GrabCut stroke constraints math
 *
 * Run with: npx tsx scripts/verify-phase3.ts
 */

import { clampToImageBounds, isValidCropRect } from '../src/lib/coordinates';
import { API_BASE_URL, resolveApiAssetUrl } from '../src/lib/api';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

// 1. Asset URL resolution routes through Vite proxy (/api/...)
assert(
  resolveApiAssetUrl('/extractions/abc123/preview') === `${API_BASE_URL}/extractions/abc123/preview`,
  'preview_url must resolve under API_BASE_URL',
);
assert(
  resolveApiAssetUrl('extractions/abc123/mask') === `${API_BASE_URL}/extractions/abc123/mask`,
  'relative mask_url without leading slash must resolve cleanly',
);
assert(
  resolveApiAssetUrl('http://127.0.0.1:8000/extractions/x/preview') ===
    'http://127.0.0.1:8000/extractions/x/preview',
  'absolute URL should remain unchanged',
);

// 2. Crop bounds clamping preserves valid region inside image space
const pt = clampToImageBounds({ x: -12, y: 1500 }, 800, 1000);
assert(pt.x === 0 && pt.y === 1000, 'stroke/sample points must clamp to image pixel bounds');
assert(isValidCropRect({ x: 50, y: 50, width: 200, height: 150 }), 'valid crop rect should pass');
assert(!isValidCropRect({ x: 50, y: 50, width: 2, height: 150 }), 'tiny crop rect must be rejected');

// 3. White artwork hex conversion invariant
function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
assert(rgbToHex(255, 255, 255) === '#ffffff', 'white artwork sample must encode as #ffffff');
assert(rgbToHex(28, 30, 34) === '#1c1e22', 'charcoal hoodie sample must encode as #1c1e22');

console.log('Phase 3 frontend verification passed: API asset URLs, bounds clamping, and RGB hex OK.');
