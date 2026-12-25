import type { CropRect, Point2D } from '@/src/types/studio';

export const PERSPECTIVE_CORNER_LABELS = ['TL', 'TR', 'BR', 'BL'] as const;

export interface QuadValidationResult {
  valid: boolean;
  error: string | null;
  area: number;
}

/**
 * Creates 4 default corner handles (TL, TR, BR, BL) framed around a crop region or full image.
 */
export function createDefaultPerspectiveCorners(
  width: number,
  height: number,
  cropRect?: CropRect | null,
): [Point2D, Point2D, Point2D, Point2D] {
  if (cropRect && cropRect.width >= 24 && cropRect.height >= 24) {
    const x0 = Math.max(0, Math.round(cropRect.x));
    const y0 = Math.max(0, Math.round(cropRect.y));
    const x1 = Math.min(width, Math.round(cropRect.x + cropRect.width));
    const y1 = Math.min(height, Math.round(cropRect.y + cropRect.height));
    return [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ];
  }

  const insetX = Math.max(8, Math.round(width * 0.06));
  const insetY = Math.max(8, Math.round(height * 0.06));
  const x0 = Math.min(insetX, Math.max(0, Math.floor(width * 0.25)));
  const y0 = Math.min(insetY, Math.max(0, Math.floor(height * 0.25)));
  const x1 = Math.max(x0 + 16, width - x0);
  const y1 = Math.max(y0 + 16, height - y0);

  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

/**
 * Mirrors backend OpenCV validate_perspective_quad rules:
 * finite coordinates, reasonable margin, min edge length 12 px, strict convexity, area >= 400 px².
 */
export function validatePerspectiveQuad(
  corners: Point2D[],
  width: number,
  height: number,
): QuadValidationResult {
  if (corners.length !== 4) {
    return { valid: false, error: 'Perspective correction requires exactly 4 corners.', area: 0 };
  }

  const maxMargin = Math.max(width, height) * 0.5;
  for (const pt of corners) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      return { valid: false, error: 'Perspective corners must be finite numbers.', area: 0 };
    }
    if (
      pt.x < -maxMargin ||
      pt.x > width + maxMargin ||
      pt.y < -maxMargin ||
      pt.y > height + maxMargin
    ) {
      return {
        valid: false,
        error: 'Perspective corners are too far outside the image bounds.',
        area: 0,
      };
    }
  }

  const minEdge = 12;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < minEdge) {
      return {
        valid: false,
        error: 'Two perspective corners are too close together. Space all 4 corners apart.',
        area: 0,
      };
    }
  }

  let expectedSign = 0;
  for (let i = 0; i < 4; i++) {
    const p0 = corners[i];
    const p1 = corners[(i + 1) % 4];
    const p2 = corners[(i + 2) % 4];
    const v1x = p1.x - p0.x;
    const v1y = p1.y - p0.y;
    const v2x = p2.x - p1.x;
    const v2y = p2.y - p1.y;
    const cross = v1x * v2y - v1y * v2x;
    if (Math.abs(cross) < 1e-3) {
      return {
        valid: false,
        error: 'Perspective corners cannot lie on a straight line. Form a convex quad.',
        area: 0,
      };
    }
    const sign = cross > 0 ? 1 : -1;
    if (expectedSign === 0) {
      expectedSign = sign;
    } else if (sign !== expectedSign) {
      return {
        valid: false,
        error:
          'Invalid perspective shape (concave or twisted). Ensure corners form a convex 4-sided frame.',
        area: 0,
      };
    }
  }

  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    sum += a.x * b.y - b.x * a.y;
  }
  const area = Math.abs(sum) / 2;
  if (area < 400) {
    return {
      valid: false,
      error: 'Perspective selection area is too small. Expand the corner handles around the artwork.',
      area,
    };
  }

  return { valid: true, error: null, area };
}

/**
 * Computes bilinear interpolated interior point inside a quad (u, v in [0, 1]) for guide grid lines.
 */
export function bilinearQuadPoint(
  corners: [Point2D, Point2D, Point2D, Point2D],
  u: number,
  v: number,
): Point2D {
  const [tl, tr, br, bl] = corners;
  const topX = tl.x + (tr.x - tl.x) * u;
  const topY = tl.y + (tr.y - tl.y) * u;
  const botX = bl.x + (br.x - bl.x) * u;
  const botY = bl.y + (br.y - bl.y) * u;
  return {
    x: topX + (botX - topX) * v,
    y: topY + (botY - topY) * v,
  };
}

/**
 * Computes padded tight-crop bounding box clamped strictly within image dimensions.
 */
export function computeTightCropBounds(
  bbox: CropRect | null,
  imageWidth: number,
  imageHeight: number,
  paddingPx: number,
): CropRect | null {
  if (!bbox || bbox.width <= 0 || bbox.height <= 0) return null;
  const pad = Math.max(0, Math.round(paddingPx));
  const x0 = Math.max(0, bbox.x - pad);
  const y0 = Math.max(0, bbox.y - pad);
  const x1 = Math.min(imageWidth, bbox.x + bbox.width + pad);
  const y1 = Math.min(imageHeight, bbox.y + bbox.height + pad);
  return {
    x: x0,
    y: y0,
    width: Math.max(1, x1 - x0),
    height: Math.max(1, y1 - y0),
  };
}
