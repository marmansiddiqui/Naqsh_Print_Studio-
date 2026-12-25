import type { CropHandleId, CropRect, Point2D, PolygonSelection } from '@/src/types/studio';

export const MIN_CROP_SIZE = 4;

/**
 * Map a pointer coordinate in Konva Stage/viewport space (CSS px)
 * to exact original image pixel space at any zoom scale and pan offset.
 */
export function stagePointToImagePoint(
  pointer: Point2D,
  position: Point2D,
  scale: number,
): Point2D {
  const safeScale = scale > 0 ? scale : 1;
  return {
    x: (pointer.x - position.x) / safeScale,
    y: (pointer.y - position.y) / safeScale,
  };
}

/**
 * Inverse transform: map an original image pixel coordinate to Stage/viewport CSS pixels.
 */
export function imagePointToStagePoint(
  imagePoint: Point2D,
  position: Point2D,
  scale: number,
): Point2D {
  return {
    x: imagePoint.x * scale + position.x,
    y: imagePoint.y * scale + position.y,
  };
}

export function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

export function clampToImageBounds(
  point: Point2D,
  imageWidth: number,
  imageHeight: number,
): Point2D {
  return {
    x: clamp(point.x, 0, imageWidth),
    y: clamp(point.y, 0, imageHeight),
  };
}

export function roundPoint(point: Point2D): Point2D {
  return {
    x: Math.round(point.x),
    y: Math.round(point.y),
  };
}

export function normalizeRect(
  start: Point2D,
  end: Point2D,
  imageWidth: number,
  imageHeight: number,
): CropRect {
  const p1 = clampToImageBounds(start, imageWidth, imageHeight);
  const p2 = clampToImageBounds(end, imageWidth, imageHeight);

  const x = Math.round(Math.min(p1.x, p2.x));
  const y = Math.round(Math.min(p1.y, p2.y));
  const maxX = Math.round(Math.max(p1.x, p2.x));
  const maxY = Math.round(Math.max(p1.y, p2.y));

  return {
    x,
    y,
    width: Math.max(0, maxX - x),
    height: Math.max(0, maxY - y),
  };
}

export function isValidCropRect(rect: CropRect | null, minSize = MIN_CROP_SIZE): rect is CropRect {
  return rect !== null && rect.width >= minSize && rect.height >= minSize;
}

export function clampRectPosition(
  rect: CropRect,
  imageWidth: number,
  imageHeight: number,
): CropRect {
  const width = Math.min(Math.max(MIN_CROP_SIZE, Math.round(rect.width)), imageWidth);
  const height = Math.min(Math.max(MIN_CROP_SIZE, Math.round(rect.height)), imageHeight);
  return {
    x: Math.round(clamp(rect.x, 0, Math.max(0, imageWidth - width))),
    y: Math.round(clamp(rect.y, 0, Math.max(0, imageHeight - height))),
    width,
    height,
  };
}

export function resizeCropRectByHandle(
  rect: CropRect,
  handle: CropHandleId,
  imagePoint: Point2D,
  imageWidth: number,
  imageHeight: number,
  minSize = MIN_CROP_SIZE,
): CropRect {
  const clamped = clampToImageBounds(imagePoint, imageWidth, imageHeight);
  let left = rect.x;
  let top = rect.y;
  let right = rect.x + rect.width;
  let bottom = rect.y + rect.height;

  const effectiveMinW = Math.min(minSize, imageWidth);
  const effectiveMinH = Math.min(minSize, imageHeight);

  if (handle.includes('w')) {
    left = clamp(clamped.x, 0, right - effectiveMinW);
  }
  if (handle.includes('e')) {
    right = clamp(clamped.x, left + effectiveMinW, imageWidth);
  }
  if (handle.includes('n')) {
    top = clamp(clamped.y, 0, bottom - effectiveMinH);
  }
  if (handle.includes('s')) {
    bottom = clamp(clamped.y, top + effectiveMinH, imageHeight);
  }

  const x = Math.round(left);
  const y = Math.round(top);
  return {
    x,
    y,
    width: Math.max(effectiveMinW, Math.round(right) - x),
    height: Math.max(effectiveMinH, Math.round(bottom) - y),
  };
}

export function distanceBetweenPoints(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function getPolygonBoundingBox(polygon: PolygonSelection | null): CropRect | null {
  if (!polygon || polygon.points.length === 0) return null;
  let minX = polygon.points[0].x;
  let minY = polygon.points[0].y;
  let maxX = polygon.points[0].x;
  let maxY = polygon.points[0].y;

  for (const pt of polygon.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  const x = Math.round(minX);
  const y = Math.round(minY);
  return {
    x,
    y,
    width: Math.max(0, Math.round(maxX) - x),
    height: Math.max(0, Math.round(maxY) - y),
  };
}

export function pointInPolygon(point: Point2D, polygon: Point2D[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi + Number.EPSILON) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function polygonArea(points: Point2D[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const curr = points[i];
    const next = points[(i + 1) % points.length];
    sum += curr.x * next.y - next.x * curr.y;
  }
  return Math.abs(sum) / 2;
}
