import type { CapturedFrame, DirtyRect, Rect } from '@libredive/shared';
import { ensureRgbaImage, type RawRgbaImage } from './png.js';

export const LUMA_GRID_COLS = 64 as const;
export const LUMA_GRID_ROWS = 36 as const;
export const LUMA_GRID_SIZE = LUMA_GRID_COLS * LUMA_GRID_ROWS;

export interface FrameDiffOptions {
  /** Per-tile L1 luminance MAD (0..255) required to consider a 64x36 tile changed. Default: 8. */
  tileMadThreshold?: number;
  /** Minimum changed tile ratio [0..1] to mark the frame as changed. Default: 0.004 (0.4%). */
  diffRatioThreshold?: number;
  /** Optional minimum MSE across tiles to mark the frame as changed. Default: 12. */
  mseThreshold?: number;
  /** Optional minimum 64-bit dHash Hamming distance to mark changed even for subtle shifts. Default: 4. */
  dHashThreshold?: number;
  /** Screen rects to ignore in diffing (e.g., PillWindow on Linux X11). */
  excludeRects?: readonly Rect[];
}

export interface FrameDiffResult {
  /** True when the frame changed enough to warrant a model call. */
  readonly changed: boolean;
  /** Ratio [0..1] of non-excluded 64x36 tiles exceeding tileMadThreshold. */
  readonly diffRatio: number;
  /** Mean L1 absolute difference across all non-excluded tiles (0..255). */
  readonly meanMad: number;
  /** Mean Squared Error across all non-excluded tiles (0..65025). */
  readonly mse: number;
  /** 16-char 64-bit hex perceptual dHash of the current frame. */
  readonly dHash: string;
  /** Hamming distance (0..64) between previous and current dHash. */
  readonly dHashDistance: number;
  /** Merged dirty bounding boxes in frame pixel coordinates. */
  readonly dirtyRects: DirtyRect[];
  /** Current 64x36 (2,304-byte) grayscale luminance grid. */
  readonly lumaGrid64x36: Uint8Array;
}

export type DiffableFrameInput =
  | RawRgbaImage
  | Uint8Array
  | Buffer
  | {
      readonly width: number;
      readonly height: number;
      readonly lumaGrid64x36: Uint8Array;
      readonly dHash?: string;
    };

function isPrecomputedGrid(
  input: DiffableFrameInput,
): input is {
  readonly width: number;
  readonly height: number;
  readonly lumaGrid64x36: Uint8Array;
  readonly dHash?: string;
} {
  return (
    !(input instanceof Uint8Array) &&
    'lumaGrid64x36' in input &&
    input.lumaGrid64x36 instanceof Uint8Array
  );
}

/**
 * Downsamples an RGBA image into a 64x36 (2,304-byte) grayscale luminance grid
 * via area-averaged block sampling (<0.5ms for 1080p in V8).
 */
export function computeLumaGrid64x36(input: RawRgbaImage | Uint8Array | Buffer): Uint8Array {
  const image = ensureRgbaImage(input);
  const { width, height, data } = image;
  const grid = new Uint8Array(LUMA_GRID_SIZE);

  for (let ty = 0; ty < LUMA_GRID_ROWS; ty += 1) {
    const y0 = Math.floor((ty * height) / LUMA_GRID_ROWS);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * height) / LUMA_GRID_ROWS));
    const stepY = Math.max(1, Math.floor((y1 - y0) / 4));

    for (let tx = 0; tx < LUMA_GRID_COLS; tx += 1) {
      const x0 = Math.floor((tx * width) / LUMA_GRID_COLS);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * width) / LUMA_GRID_COLS));
      const stepX = Math.max(1, Math.floor((x1 - x0) / 4));

      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y += stepY) {
        const rowOff = y * width;
        for (let x = x0; x < x1; x += stepX) {
          const idx = (rowOff + x) * 4;
          const r = data[idx] ?? 0;
          const g = data[idx + 1] ?? 0;
          const b = data[idx + 2] ?? 0;
          // Fast integer Rec.601 luma approximation
          sum += (77 * r + 150 * g + 29 * b) >>> 8;
          count += 1;
        }
      }
      grid[ty * LUMA_GRID_COLS + tx] = count > 0 ? Math.round(sum / count) : 0;
    }
  }

  return grid;
}

/**
 * Computes a 64-bit horizontal-gradient perceptual difference hash (dHash)
 * over a 9x8 downsampled luminance grid, returned as a 16-character lowercase hex string.
 */
export function computeDHash(input: RawRgbaImage | Uint8Array | Buffer): string {
  const image = ensureRgbaImage(input);
  const { width, height, data } = image;
  const cols = 9;
  const rows = 8;
  const samples = new Uint8Array(cols * rows);

  for (let ry = 0; ry < rows; ry += 1) {
    const y = Math.min(height - 1, Math.floor(((ry + 0.5) * height) / rows));
    const rowOff = y * width;
    for (let rx = 0; rx < cols; rx += 1) {
      const x = Math.min(width - 1, Math.floor(((rx + 0.5) * width) / cols));
      const idx = (rowOff + x) * 4;
      const r = data[idx] ?? 0;
      const g = data[idx + 1] ?? 0;
      const b = data[idx + 2] ?? 0;
      samples[ry * cols + rx] = (77 * r + 150 * g + 29 * b) >>> 8;
    }
  }

  return computeDHashFromSamples9x8(samples);
}

/** Computes a 64-bit dHash directly from a precomputed 64x36 luma grid. */
export function computeDHashFromLumaGrid(lumaGrid64x36: Uint8Array): string {
  const cols = 9;
  const rows = 8;
  const samples = new Uint8Array(cols * rows);
  for (let ry = 0; ry < rows; ry += 1) {
    const gy = Math.min(LUMA_GRID_ROWS - 1, Math.floor(((ry + 0.5) * LUMA_GRID_ROWS) / rows));
    for (let rx = 0; rx < cols; rx += 1) {
      const gx = Math.min(LUMA_GRID_COLS - 1, Math.floor(((rx + 0.5) * LUMA_GRID_COLS) / cols));
      samples[ry * cols + rx] = lumaGrid64x36[gy * LUMA_GRID_COLS + gx] ?? 0;
    }
  }
  return computeDHashFromSamples9x8(samples);
}

function computeDHashFromSamples9x8(samples: Uint8Array): string {
  let hi = 0;
  let lo = 0;
  let bitIndex = 0;
  for (let ry = 0; ry < 8; ry += 1) {
    for (let rx = 0; rx < 8; rx += 1) {
      const left = samples[ry * 9 + rx] ?? 0;
      const right = samples[ry * 9 + rx + 1] ?? 0;
      const bit = left > right ? 1 : 0;
      if (bitIndex < 32) {
        hi = ((hi << 1) | bit) >>> 0;
      } else {
        lo = ((lo << 1) | bit) >>> 0;
      }
      bitIndex += 1;
    }
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}

/** Computes Hamming distance (0..64) between two 16-char 64-bit hex dHashes. */
export function hammingDistance64(hashA: string, hashB: string): number {
  const a = BigInt(`0x${hashA.padStart(16, '0')}`);
  const b = BigInt(`0x${hashB.padStart(16, '0')}`);
  let xor = a ^ b;
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist += 1;
  }
  return dist;
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function extractFrameMetrics(input: DiffableFrameInput): {
  width: number;
  height: number;
  lumaGrid: Uint8Array;
  dHash: string;
} {
  if (isPrecomputedGrid(input)) {
    return {
      width: input.width,
      height: input.height,
      lumaGrid: input.lumaGrid64x36,
      dHash: input.dHash ?? computeDHashFromLumaGrid(input.lumaGrid64x36),
    };
  }
  const rgba = ensureRgbaImage(input);
  const lumaGrid = computeLumaGrid64x36(rgba);
  const dHash = computeDHash(rgba);
  return {
    width: rgba.width,
    height: rgba.height,
    lumaGrid,
    dHash,
  };
}

/**
 * Compares two consecutive frames using a 64x36 tile luminance grid (L1 MAD + block MSE)
 * and 64-bit perceptual dHash, merging adjacent changed tiles into DirtyRect bounding boxes.
 * Supports excludeRects so our own PillWindow on Linux X11 never triggers false diffs.
 */
export function diffFrames(
  prev: DiffableFrameInput | null | undefined,
  curr: DiffableFrameInput,
  opts: FrameDiffOptions = {},
): FrameDiffResult {
  const tileMadThreshold = opts.tileMadThreshold ?? 8;
  const diffRatioThreshold = opts.diffRatioThreshold ?? 0.004;
  const mseThreshold = opts.mseThreshold ?? 12;
  const dHashThreshold = opts.dHashThreshold ?? 4;
  const excludeRects = opts.excludeRects ?? [];

  const currMetrics = extractFrameMetrics(curr);
  if (!prev) {
    return {
      changed: true,
      diffRatio: 1,
      meanMad: 255,
      mse: 65025,
      dHash: currMetrics.dHash,
      dHashDistance: 64,
      dirtyRects: [
        {
          x: 0,
          y: 0,
          width: currMetrics.width,
          height: currMetrics.height,
          madScore: 255,
        },
      ],
      lumaGrid64x36: currMetrics.lumaGrid,
    };
  }

  const prevMetrics = extractFrameMetrics(prev);
  const tileW = currMetrics.width / LUMA_GRID_COLS;
  const tileH = currMetrics.height / LUMA_GRID_ROWS;

  const dirtyMask = new Uint8Array(LUMA_GRID_SIZE);
  const tileMad = new Float32Array(LUMA_GRID_SIZE);

  let activeTiles = 0;
  let changedTiles = 0;
  let totalAbsDiff = 0;
  let totalSqDiff = 0;

  for (let ty = 0; ty < LUMA_GRID_ROWS; ty += 1) {
    const ry = Math.floor(ty * tileH);
    const rh = Math.max(1, Math.ceil((ty + 1) * tileH) - ry);
    for (let tx = 0; tx < LUMA_GRID_COLS; tx += 1) {
      const rx = Math.floor(tx * tileW);
      const rw = Math.max(1, Math.ceil((tx + 1) * tileW) - rx);

      if (excludeRects.length > 0) {
        const tileRect: Rect = { x: rx, y: ry, width: rw, height: rh };
        let excluded = false;
        for (const ex of excludeRects) {
          if (rectsIntersect(tileRect, ex)) {
            excluded = true;
            break;
          }
        }
        if (excluded) continue;
      }

      const idx = ty * LUMA_GRID_COLS + tx;
      const diff = Math.abs(
        (currMetrics.lumaGrid[idx] ?? 0) - (prevMetrics.lumaGrid[idx] ?? 0),
      );
      activeTiles += 1;
      totalAbsDiff += diff;
      totalSqDiff += diff * diff;
      tileMad[idx] = diff;

      if (diff >= tileMadThreshold) {
        dirtyMask[idx] = 1;
        changedTiles += 1;
      }
    }
  }

  const diffRatio = activeTiles > 0 ? changedTiles / activeTiles : 0;
  const meanMad = activeTiles > 0 ? totalAbsDiff / activeTiles : 0;
  const mse = activeTiles > 0 ? totalSqDiff / activeTiles : 0;
  const dHashDistance = hammingDistance64(prevMetrics.dHash, currMetrics.dHash);

  // Connected-component merge of dirty tiles into compact DirtyRects
  const dirtyRects = mergeDirtyTiles(
    dirtyMask,
    tileMad,
    currMetrics.width,
    currMetrics.height,
  );

  // When excludeRects are active, ignore global dHash if zero non-excluded tiles changed
  const dHashTriggered =
    excludeRects.length === 0 ? dHashDistance >= dHashThreshold : false;

  const changed =
    diffRatio >= diffRatioThreshold || mse >= mseThreshold || dHashTriggered;

  return {
    changed,
    diffRatio: Math.round(diffRatio * 10000) / 10000,
    meanMad: Math.round(meanMad * 100) / 100,
    mse: Math.round(mse * 100) / 100,
    dHash: currMetrics.dHash,
    dHashDistance,
    dirtyRects,
    lumaGrid64x36: currMetrics.lumaGrid,
  };
}

function mergeDirtyTiles(
  dirtyMask: Uint8Array,
  tileMad: Float32Array,
  width: number,
  height: number,
): DirtyRect[] {
  const visited = new Uint8Array(LUMA_GRID_SIZE);
  const rects: DirtyRect[] = [];
  const queue = new Int32Array(LUMA_GRID_SIZE);

  for (let ty = 0; ty < LUMA_GRID_ROWS; ty += 1) {
    for (let tx = 0; tx < LUMA_GRID_COLS; tx += 1) {
      const startIdx = ty * LUMA_GRID_COLS + tx;
      if (dirtyMask[startIdx] !== 1 || visited[startIdx] === 1) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let minX = tx;
      let maxX = tx;
      let minY = ty;
      let maxY = ty;
      let madSum = 0;
      let count = 0;

      while (head < tail) {
        const idx = queue[head++] ?? 0;
        const cx = idx % LUMA_GRID_COLS;
        const cy = (idx - cx) / LUMA_GRID_COLS;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        madSum += tileMad[idx] ?? 0;
        count += 1;

        const neighbors = [
          cx > 0 ? idx - 1 : -1,
          cx + 1 < LUMA_GRID_COLS ? idx + 1 : -1,
          cy > 0 ? idx - LUMA_GRID_COLS : -1,
          cy + 1 < LUMA_GRID_ROWS ? idx + LUMA_GRID_COLS : -1,
        ];
        for (const nIdx of neighbors) {
          if (nIdx >= 0 && dirtyMask[nIdx] === 1 && visited[nIdx] === 0) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }

      const px = Math.floor((minX * width) / LUMA_GRID_COLS);
      const py = Math.floor((minY * height) / LUMA_GRID_ROWS);
      const px2 = Math.min(width, Math.ceil(((maxX + 1) * width) / LUMA_GRID_COLS));
      const py2 = Math.min(height, Math.ceil(((maxY + 1) * height) / LUMA_GRID_ROWS));

      rects.push({
        x: px,
        y: py,
        width: Math.max(1, px2 - px),
        height: Math.max(1, py2 - py),
        madScore: Math.round((madSum / Math.max(1, count)) * 100) / 100,
      });
    }
  }

  return rects;
}

/**
 * In-memory adaptive FPS frame ring buffer (default 12 frames, zero disk I/O).
 * Supports settle detection (<0.4% pixel change between consecutive frames).
 */
export class FrameRingBuffer {
  private readonly capacity: number;
  private readonly frames: CapturedFrame[] = [];

  constructor(capacity = 12) {
    this.capacity = Math.max(2, capacity);
  }

  push(frame: CapturedFrame): void {
    this.frames.push(frame);
    if (this.frames.length > this.capacity) {
      this.frames.shift();
    }
  }

  latest(): CapturedFrame | undefined {
    return this.frames[this.frames.length - 1];
  }

  previous(): CapturedFrame | undefined {
    return this.frames.length >= 2 ? this.frames[this.frames.length - 2] : undefined;
  }

  all(): readonly CapturedFrame[] {
    return this.frames;
  }

  get size(): number {
    return this.frames.length;
  }

  /** Returns true when the two most recent frames differ by less than maxDiffRatio (default 0.004). */
  isSettled(maxDiffRatio = 0.004): boolean {
    const latest = this.latest();
    if (!latest || this.frames.length < 2) return false;
    return latest.diffRatio <= maxDiffRatio;
  }

  clear(): void {
    this.frames.length = 0;
  }
}
