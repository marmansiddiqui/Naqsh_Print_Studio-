export const MAX_UPLOAD_MB = 25;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
export const MIN_IMAGE_DIM = 16;
export const MAX_IMAGE_DIM = 8192;
export const MAX_IMAGE_PIXELS = 24_000_000;

export type SupportedFormat = 'jpg' | 'png' | 'webp';

const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Inspect leading magic bytes of a file buffer to detect real JPG, PNG, or WebP signatures.
 */
export function detectImageFormatFromBytes(bytes: Uint8Array): SupportedFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg';
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return 'webp';
  }

  return null;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatMimeForFormat(format: SupportedFormat): string {
  if (format === 'jpg') return 'image/jpeg';
  if (format === 'png') return 'image/png';
  return 'image/webp';
}

export function getExtension(filename: string): string {
  const parts = filename.toLowerCase().split('.');
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

/**
 * Sample decoded image alpha channel on a small offscreen canvas strictly for display metadata.
 * Does not modify or overwrite the original full-resolution source image or File.
 */
function detectTransparencySample(img: HTMLImageElement, format: SupportedFormat): boolean {
  if (format === 'jpg') return false;
  try {
    const sampleSize = 128;
    const scale = Math.min(1, sampleSize / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 255) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export interface ValidatedLocalImage {
  file: File;
  objectUrl: string;
  element: HTMLImageElement;
  format: SupportedFormat;
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
  hasAlpha: boolean;
}

export async function validateAndDecodeImageFile(file: File): Promise<ValidatedLocalImage> {
  if (file.size === 0) {
    throw new Error('This file is empty. Please choose a valid JPG, PNG, or WebP image.');
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(
      `File size is ${formatFileSize(file.size)}, which exceeds the ${MAX_UPLOAD_MB} MB limit.`,
    );
  }

  const ext = getExtension(file.name);
  if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported file extension (.${ext}). Only JPG, PNG, and WebP images are supported.`,
    );
  }

  const normalizedMime = file.type ? file.type.split(';', 1)[0].trim().toLowerCase() : '';
  if (normalizedMime && !ALLOWED_MIME_TYPES.has(normalizedMime)) {
    throw new Error(
      `Unsupported file type (${file.type}). Only JPG, PNG, and WebP images are supported.`,
    );
  }

  // Verify actual file header signature before trusting browser decode
  const headerSlice = await file.slice(0, 16).arrayBuffer();
  const detectedFormat = detectImageFormatFromBytes(new Uint8Array(headerSlice));
  if (!detectedFormat) {
    throw new Error(
      'File signature does not match a valid JPG, PNG, or WebP image. Rename or re-export the file and try again.',
    );
  }

  const objectUrl = URL.createObjectURL(file);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.decoding = 'async';
      element.onload = () => resolve(element);
      element.onerror = () =>
        reject(new Error('Could not decode this image file. It may be corrupted or incomplete.'));
      element.src = objectUrl;
    });

    const width = img.naturalWidth;
    const height = img.naturalHeight;

    if (!width || !height || width <= 0 || height <= 0) {
      throw new Error('Decoded image has invalid dimensions.');
    }

    if (width < MIN_IMAGE_DIM || height < MIN_IMAGE_DIM) {
      throw new Error(
        `Image is too small (${width} × ${height} px). Minimum size is ${MIN_IMAGE_DIM} px per side.`,
      );
    }

    if (width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM || width * height > MAX_IMAGE_PIXELS) {
      throw new Error(
        `Image resolution (${width} × ${height} px) exceeds the safe browser limit (${MAX_IMAGE_DIM} px max side, 24 MP max).`,
      );
    }

    return {
      file,
      objectUrl,
      element: img,
      format: detectedFormat,
      mimeType: formatMimeForFormat(detectedFormat),
      width,
      height,
      sizeBytes: file.size,
      hasAlpha: detectTransparencySample(img, detectedFormat),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}
