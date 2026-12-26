import { deflateSync, inflateSync } from 'node:zlib';
import type { Rect } from '@libredive/shared';

export interface RawRgbaImage {
  readonly width: number;
  readonly height: number;
  /** Tightly packed RGBA bytes (length === width * height * 4). */
  readonly data: Uint8Array;
}

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

/** Precomputed IEEE 802.3 CRC-32 lookup table for PNG chunk checksums. */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    const b = bytes[i] ?? 0;
    c = (CRC32_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readUint32BE(buf: Uint8Array, offset: number): number {
  return (
    (((buf[offset] ?? 0) << 24) |
      ((buf[offset + 1] ?? 0) << 16) |
      ((buf[offset + 2] ?? 0) << 8) |
      (buf[offset + 3] ?? 0)) >>>
    0
  );
}

function writeUint32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeUint32BE(chunk, 0, data.length);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const checksum = crc32(chunk, 4, 8 + data.length);
  writeUint32BE(chunk, 8 + data.length, checksum);
  return chunk;
}

export function hexToRgba(hex: string, alpha = 255): RgbaColor {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = Number.parseInt((clean[0] ?? '0') + (clean[0] ?? '0'), 16);
    const g = Number.parseInt((clean[1] ?? '0') + (clean[1] ?? '0'), 16);
    const b = Number.parseInt((clean[2] ?? '0') + (clean[2] ?? '0'), 16);
    return { r, g, b, a: alpha };
  }
  if (clean.length === 6 || clean.length === 8) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    const a = clean.length === 8 ? Number.parseInt(clean.slice(6, 8), 16) : alpha;
    return { r, g, b, a };
  }
  throw new Error(`Invalid hex color: "${hex}"`);
}

export function createSolidRgba(
  width: number,
  height: number,
  color: RgbaColor = { r: 0, g: 0, b: 0, a: 255 },
): RawRgbaImage {
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid image dimensions: ${width}x${height}`);
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = color.r;
    data[i + 1] = color.g;
    data[i + 2] = color.b;
    data[i + 3] = color.a;
  }
  return { width, height, data };
}

export function cloneRgba(image: RawRgbaImage): RawRgbaImage {
  return {
    width: image.width,
    height: image.height,
    data: new Uint8Array(image.data),
  };
}

export function getPixelRgba(image: RawRgbaImage, x: number, y: number): RgbaColor {
  const cx = Math.max(0, Math.min(image.width - 1, Math.floor(x)));
  const cy = Math.max(0, Math.min(image.height - 1, Math.floor(y)));
  const idx = (cy * image.width + cx) * 4;
  return {
    r: image.data[idx] ?? 0,
    g: image.data[idx + 1] ?? 0,
    b: image.data[idx + 2] ?? 0,
    a: image.data[idx + 3] ?? 255,
  };
}

export function setPixelRgba(image: RawRgbaImage, x: number, y: number, color: RgbaColor): void {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= image.width || iy >= image.height) return;
  const idx = (iy * image.width + ix) * 4;
  if (color.a >= 255) {
    image.data[idx] = color.r;
    image.data[idx + 1] = color.g;
    image.data[idx + 2] = color.b;
    image.data[idx + 3] = 255;
    return;
  }
  if (color.a <= 0) return;
  const alpha = color.a / 255;
  const inv = 1 - alpha;
  image.data[idx] = Math.round(color.r * alpha + (image.data[idx] ?? 0) * inv);
  image.data[idx + 1] = Math.round(color.g * alpha + (image.data[idx + 1] ?? 0) * inv);
  image.data[idx + 2] = Math.round(color.b * alpha + (image.data[idx + 2] ?? 0) * inv);
  image.data[idx + 3] = Math.min(255, Math.round(color.a + (image.data[idx + 3] ?? 255) * inv));
}

export function drawFilledRect(image: RawRgbaImage, rect: Rect, color: RgbaColor): void {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(image.width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(image.height, Math.ceil(rect.y + rect.height));
  if (x1 <= x0 || y1 <= y0) return;

  if (color.a >= 255) {
    for (let y = y0; y < y1; y += 1) {
      let idx = (y * image.width + x0) * 4;
      for (let x = x0; x < x1; x += 1) {
        image.data[idx] = color.r;
        image.data[idx + 1] = color.g;
        image.data[idx + 2] = color.b;
        image.data[idx + 3] = 255;
        idx += 4;
      }
    }
    return;
  }

  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      setPixelRgba(image, x, y, color);
    }
  }
}

export function drawRectOutline(
  image: RawRgbaImage,
  rect: Rect,
  color: RgbaColor,
  thickness = 2,
): void {
  const t = Math.max(1, Math.round(thickness));
  // Top & Bottom edges
  drawFilledRect(image, { x: rect.x, y: rect.y, width: rect.width, height: t }, color);
  drawFilledRect(
    image,
    { x: rect.x, y: rect.y + rect.height - t, width: rect.width, height: t },
    color,
  );
  // Left & Right edges
  drawFilledRect(image, { x: rect.x, y: rect.y, width: t, height: rect.height }, color);
  drawFilledRect(
    image,
    { x: rect.x + rect.width - t, y: rect.y, width: t, height: rect.height },
    color,
  );
}

export function cropRgba(image: RawRgbaImage, rect: Rect): RawRgbaImage {
  const x0 = Math.max(0, Math.min(image.width - 1, Math.floor(rect.x)));
  const y0 = Math.max(0, Math.min(image.height - 1, Math.floor(rect.y)));
  const width = Math.max(1, Math.min(image.width - x0, Math.round(rect.width)));
  const height = Math.max(1, Math.min(image.height - y0, Math.round(rect.height)));

  const out = new Uint8Array(width * height * 4);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y += 1) {
    const srcStart = ((y0 + y) * image.width + x0) * 4;
    out.set(image.data.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
  }
  return { width, height, data: out };
}

export function resizeRgba(
  image: RawRgbaImage,
  targetWidth: number,
  targetHeight: number,
): RawRgbaImage {
  const w = Math.max(1, Math.round(targetWidth));
  const h = Math.max(1, Math.round(targetHeight));
  if (w === image.width && h === image.height) {
    return cloneRgba(image);
  }

  const out = new Uint8Array(w * h * 4);
  const scaleX = image.width / w;
  const scaleY = image.height / h;

  for (let y = 0; y < h; y += 1) {
    const srcY = Math.min(image.height - 1, Math.floor((y + 0.5) * scaleY));
    const srcRow = srcY * image.width;
    const dstRow = y * w;
    for (let x = 0; x < w; x += 1) {
      const srcX = Math.min(image.width - 1, Math.floor((x + 0.5) * scaleX));
      const sIdx = (srcRow + srcX) * 4;
      const dIdx = (dstRow + x) * 4;
      out[dIdx] = image.data[sIdx] ?? 0;
      out[dIdx + 1] = image.data[sIdx + 1] ?? 0;
      out[dIdx + 2] = image.data[sIdx + 2] ?? 0;
      out[dIdx + 3] = image.data[sIdx + 3] ?? 255;
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Encodes an RGBA image into a valid RFC 2083 PNG buffer using built-in node:zlib.
 * Uses filter type 1 (Sub) for fast compression without native dependencies.
 */
export function encodePng(image: RawRgbaImage, compressionLevel = 1): Buffer {
  const { width, height, data } = image;
  const expectedBytes = width * height * 4;
  if (data.length !== expectedBytes) {
    throw new Error(`RGBA buffer size mismatch: got ${data.length}, expected ${expectedBytes}`);
  }

  const ihdr = new Uint8Array(13);
  writeUint32BE(ihdr, 0, width);
  writeUint32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression method
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace none

  const stride = width * 4;
  const filtered = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const srcOff = y * stride;
    const dstOff = y * (stride + 1);
    filtered[dstOff] = 1; // Sub filter
    for (let i = 0; i < stride; i += 1) {
      const curr = data[srcOff + i] ?? 0;
      const left = i >= 4 ? (data[srcOff + i - 4] ?? 0) : 0;
      filtered[dstOff + 1 + i] = (curr - left) & 0xff;
    }
  }

  const compressed = deflateSync(filtered, { level: compressionLevel });
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressed);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  return Buffer.concat([PNG_SIGNATURE, ihdrChunk, idatChunk, iendChunk]);
}

/**
 * Decodes an 8-bit non-interlaced PNG (RGBA, RGB, Grayscale, Grayscale+Alpha, Indexed)
 * into a tightly packed RawRgbaImage without native dependencies.
 */
export function decodePng(pngBytes: Uint8Array | Buffer): RawRgbaImage {
  if (pngBytes.length < 33) {
    throw new Error('Invalid PNG: buffer too short');
  }
  for (let i = 0; i < 8; i += 1) {
    if (pngBytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('Invalid PNG signature');
    }
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatParts: Uint8Array[] = [];

  let offset = 8;
  while (offset + 12 <= pngBytes.length) {
    const length = readUint32BE(pngBytes, offset);
    const type = String.fromCharCode(
      pngBytes[offset + 4] ?? 0,
      pngBytes[offset + 5] ?? 0,
      pngBytes[offset + 6] ?? 0,
      pngBytes[offset + 7] ?? 0,
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBytes.length) {
      throw new Error(`Truncated PNG chunk "${type}"`);
    }
    const chunkData = pngBytes.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      width = readUint32BE(chunkData, 0);
      height = readUint32BE(chunkData, 4);
      bitDepth = chunkData[8] ?? 0;
      colorType = chunkData[9] ?? 0;
      interlace = chunkData[12] ?? 0;
    } else if (type === 'PLTE') {
      palette = chunkData;
    } else if (type === 'tRNS') {
      trns = chunkData;
    } else if (type === 'IDAT') {
      idatParts.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0) {
    throw new Error('PNG missing valid IHDR chunk');
  }
  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth: ${bitDepth} (expected 8)`);
  }
  if (interlace !== 0) {
    throw new Error('Interlaced PNG decoding is not supported');
  }

  let channels: number;
  switch (colorType) {
    case 0:
      channels = 1; // Grayscale
      break;
    case 2:
      channels = 3; // RGB
      break;
    case 3:
      channels = 1; // Indexed palette
      break;
    case 4:
      channels = 2; // Grayscale + Alpha
      break;
    case 6:
      channels = 4; // RGBA
      break;
    default:
      throw new Error(`Unsupported PNG color type: ${colorType}`);
  }

  const compressed = Buffer.concat(idatParts);
  const inflated = inflateSync(compressed);
  const stride = width * channels;
  const expectedRaw = (stride + 1) * height;
  if (inflated.length < expectedRaw) {
    throw new Error(`Inflated PNG data too short: ${inflated.length} < ${expectedRaw}`);
  }

  const reconstructed = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filterType = inflated[y * (stride + 1)] ?? 0;
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[srcRow + x] ?? 0;
      const a = x >= channels ? (reconstructed[dstRow + x - channels] ?? 0) : 0;
      const b = y > 0 ? (reconstructed[prevRow + x] ?? 0) : 0;
      const c = y > 0 && x >= channels ? (reconstructed[prevRow + x - channels] ?? 0) : 0;

      let val: number;
      switch (filterType) {
        case 0:
          val = raw;
          break;
        case 1:
          val = (raw + a) & 0xff;
          break;
        case 2:
          val = (raw + b) & 0xff;
          break;
        case 3:
          val = (raw + ((a + b) >>> 1)) & 0xff;
          break;
        case 4:
          val = (raw + paethPredictor(a, b, c)) & 0xff;
          break;
        default:
          throw new Error(`Unknown PNG scanline filter: ${filterType}`);
      }
      reconstructed[dstRow + x] = val;
    }
  }

  if (colorType === 6) {
    return { width, height, data: reconstructed };
  }

  const rgba = new Uint8Array(width * height * 4);
  const pixelCount = width * height;
  for (let p = 0; p < pixelCount; p += 1) {
    const d = p * 4;
    if (colorType === 2) {
      const s = p * 3;
      rgba[d] = reconstructed[s] ?? 0;
      rgba[d + 1] = reconstructed[s + 1] ?? 0;
      rgba[d + 2] = reconstructed[s + 2] ?? 0;
      rgba[d + 3] = 255;
    } else if (colorType === 0) {
      const g = reconstructed[p] ?? 0;
      rgba[d] = g;
      rgba[d + 1] = g;
      rgba[d + 2] = g;
      rgba[d + 3] = 255;
    } else if (colorType === 4) {
      const s = p * 2;
      const g = reconstructed[s] ?? 0;
      rgba[d] = g;
      rgba[d + 1] = g;
      rgba[d + 2] = g;
      rgba[d + 3] = reconstructed[s + 1] ?? 255;
    } else if (colorType === 3) {
      const idx = reconstructed[p] ?? 0;
      const pOff = idx * 3;
      rgba[d] = palette?.[pOff] ?? 0;
      rgba[d + 1] = palette?.[pOff + 1] ?? 0;
      rgba[d + 2] = palette?.[pOff + 2] ?? 0;
      rgba[d + 3] = trns && idx < trns.length ? (trns[idx] ?? 255) : 255;
    }
  }
  return { width, height, data: rgba };
}

export function isPngBuffer(buf: Uint8Array): boolean {
  if (buf.length < 8) return false;
  for (let i = 0; i < 8; i += 1) {
    if (buf[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

export function ensureRgbaImage(input: RawRgbaImage | Uint8Array | Buffer): RawRgbaImage {
  if (input instanceof Uint8Array) {
    return decodePng(input);
  }
  return input;
}

// ============================================================================
// Crisp 5x7 Bitmap Font (for Set-of-Mark badges and optional Redacted watermark)
// ============================================================================

const FONT_5X7: Record<string, readonly string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
  ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
};

export function measureText5x7(text: string, scale = 1): { width: number; height: number } {
  const s = Math.max(1, Math.round(scale));
  if (text.length === 0) return { width: 0, height: 7 * s };
  return {
    width: (text.length * 6 - 1) * s,
    height: 7 * s,
  };
}

export function drawText5x7(
  image: RawRgbaImage,
  text: string,
  x: number,
  y: number,
  color: RgbaColor,
  scale = 1,
): void {
  const s = Math.max(1, Math.round(scale));
  const upper = text.toUpperCase();
  let cursorX = Math.floor(x);
  const baseY = Math.floor(y);

  for (let i = 0; i < upper.length; i += 1) {
    const ch = upper[i] ?? ' ';
    const glyph = FONT_5X7[ch] ?? FONT_5X7[' ']!;
    for (let row = 0; row < glyph.length; row += 1) {
      const line = glyph[row] ?? '';
      for (let col = 0; col < line.length; col += 1) {
        if (line[col] === '1') {
          for (let sy = 0; sy < s; sy += 1) {
            for (let sx = 0; sx < s; sx += 1) {
              setPixelRgba(image, cursorX + col * s + sx, baseY + row * s + sy, color);
            }
          }
        }
      }
    }
    cursorX += 6 * s;
  }
}
