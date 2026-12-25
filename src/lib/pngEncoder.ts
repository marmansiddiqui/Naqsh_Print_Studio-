/**
 * Pure TypeScript lossless RGBA PNG encoder with embedded pHYs PPI metadata.
 * Works in both browsers (using native CompressionStream) and Node.js fallback.
 * Never strips alpha or adds a background.
 */

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  writeUint32BE(out, 0, data.length);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  writeUint32BE(out, 8 + data.length, crc);
  return out;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function zlibStore(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  let pos = 0;
  out[pos++] = 0x78;
  out[pos++] = 0x01;
  let offset = 0;
  for (let i = 0; i < blockCount; i++) {
    const len = Math.min(maxBlock, raw.length - offset);
    const isFinal = i === blockCount - 1 ? 1 : 0;
    out[pos++] = isFinal;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(offset, offset + len), pos);
    pos += len;
    offset += len;
  }
  writeUint32BE(out, pos, adler32(raw));
  return out;
}

async function zlibDeflate(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'function') {
    try {
      const stream = new CompressionStream('deflate');
      const writer = stream.writable.getWriter();
      const copy = new Uint8Array(raw.byteLength);
      copy.set(raw);
      void writer.write(copy).then(() => writer.close());
      const reader = stream.readable.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      const merged = new Uint8Array(total);
      let cursor = 0;
      for (const chunk of chunks) {
        merged.set(chunk, cursor);
        cursor += chunk.byteLength;
      }
      return merged;
    } catch {
      // Fall back to lossless stored zlib blocks if CompressionStream fails.
    }
  }
  return zlibStore(raw);
}

/**
 * Encode raw RGBA pixel bytes into a lossless PNG with colorType=6 (RGBA) and pHYs DPI metadata.
 */
export async function encodeRgbaPngWithPpi(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  ppi = 300,
): Promise<Uint8Array> {
  if (width <= 0 || height <= 0 || rgba.length !== width * height * 4) {
    throw new Error('Invalid RGBA pixel buffer passed to PNG encoder.');
  }

  // Filter byte 0 (None) before each scanline ensures lossless RGBA encoding.
  const stride = width * 4;
  const rawScanlines = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    rawScanlines[rowStart] = 0;
    const srcStart = y * stride;
    rawScanlines.set(rgba.subarray(srcStart, srcStart + stride), rowStart + 1);
  }

  const ihdrData = new Uint8Array(13);
  writeUint32BE(ihdrData, 0, width);
  writeUint32BE(ihdrData, 4, height);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // color type 6 = RGBA (truecolor with alpha)
  ihdrData[10] = 0; // compression method: deflate
  ihdrData[11] = 0; // filter method: adaptive
  ihdrData[12] = 0; // interlace: none

  // pHYs chunk: pixels per meter (unit specifier = 1)
  const pixelsPerMeter = Math.max(1, Math.round(ppi / 0.0254));
  const physData = new Uint8Array(9);
  writeUint32BE(physData, 0, pixelsPerMeter);
  writeUint32BE(physData, 4, pixelsPerMeter);
  physData[8] = 1; // meters

  const compressed = await zlibDeflate(rawScanlines);

  const ihdr = makeChunk('IHDR', ihdrData);
  const phys = makeChunk('pHYs', physData);
  const idat = makeChunk('IDAT', compressed);
  const iend = makeChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(
    PNG_SIGNATURE.length + ihdr.length + phys.length + idat.length + iend.length,
  );
  let pos = 0;
  out.set(PNG_SIGNATURE, pos);
  pos += PNG_SIGNATURE.length;
  out.set(ihdr, pos);
  pos += ihdr.length;
  out.set(phys, pos);
  pos += phys.length;
  out.set(idat, pos);
  pos += idat.length;
  out.set(iend, pos);
  return out;
}
