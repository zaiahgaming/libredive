import type {
  AccessibilityElement,
  CapturedFrame,
  CaptureFrameOptions,
  ChatMessage,
  ContentPart,
  DesktopDriver,
  ForegroundWindowInfo,
} from '@libredive/shared';
import type {
  FoldedContextResult,
  TurnHistoryEntry,
  VisionBufferConfig,
  VisionBufferStats,
  VisionFrameEntry,
} from './types.js';

const DEFAULT_CAPACITY = 16;
const DEFAULT_IDLE_FPS = 1;
const DEFAULT_ACTIVE_FPS = 6;
const DEFAULT_DIFF_THRESHOLD = 0.015;
const DEFAULT_HAMMING_THRESHOLD = 3;
const DEFAULT_MAX_RECENT_IMAGES = 2;
const DEFAULT_ACTIVE_COOLDOWN_MS = 5_000;

/** Approximate tokens per 1280x720 screenshot when folded to a 1-line summary. */
const APPROX_TOKENS_PER_SCREENSHOT = 1_150;
const APPROX_TOKENS_PER_FOLDED_LINE = 28;

/**
 * Computes bitwise Hamming distance between two hex-encoded 64-bit perceptual dHashes.
 */
export function computeDHashHammingDistance(hashA: string, hashB: string): number {
  if (!hashA || !hashB) return 64;
  if (hashA === hashB) return 0;

  const cleanA = hashA.replace(/^0x/i, '').padStart(16, '0').slice(-16);
  const cleanB = hashB.replace(/^0x/i, '').padStart(16, '0').slice(-16);

  try {
    let xor = BigInt(`0x${cleanA}`) ^ BigInt(`0x${cleanB}`);
    let bits = 0;
    while (xor > 0n) {
      bits += Number(xor & 1n);
      xor >>= 1n;
    }
    return bits;
  } catch {
    // Non-hex fallback: compare character differences scaled to 64 bits
    const len = Math.max(hashA.length, hashB.length);
    let diffs = 0;
    for (let i = 0; i < len; i++) {
      if (hashA[i] !== hashB[i]) diffs++;
    }
    return Math.min(64, diffs * 4);
  }
}

/**
 * Computes mean absolute difference [0..255] between two optional 64x36 luma grids.
 */
export function computeLumaGridMad(a?: Uint8Array, b?: Uint8Array): number | null {
  if (!a || !b || a.length === 0 || a.length !== b.length) return null;
  let total = 0;
  for (let i = 0; i < a.length; i++) {
    total += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  }
  return total / a.length;
}

/**
 * Sanitizes untrusted screen/DOM strings (strips CR/LF & control characters, escapes quotes,
 * strips closing delimiter tags, and caps length) to mitigate indirect prompt injection.
 */
export function sanitizeUntrustedScreenText(raw: string, maxLen = 120): string {
  return raw
    .replace(/[\x00-\x1F\x7F\u2028\u2029]+/g, ' ')
    .replace(/<\/?untrusted_screen_context>/gi, '')
    .replace(/"/g, '\\"')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Formats the OS Accessibility / CDP element table in the ultra-compact token format
 * designed for 2B models (150-600 tokens per step). Sensitive values are ALWAYS redacted
 * and untrusted screen text is sanitized and wrapped in `<untrusted_screen_context>` delimiters.
 */
export function buildCompactAxPrompt(
  elements: AccessibilityElement[],
  windowInfo?: ForegroundWindowInfo | null,
  maxElements = 80,
): string {
  const lines: string[] = [];
  if (windowInfo) {
    const dims = windowInfo.bounds
      ? ` (${Math.round(windowInfo.bounds.width)}x${Math.round(windowInfo.bounds.height)})`
      : '';
    const sensitiveTag = windowInfo.isSensitive ? ' [SENSITIVE]' : '';
    const safeApp = sanitizeUntrustedScreenText(windowInfo.appName, 80);
    const safeTitle = sanitizeUntrustedScreenText(windowInfo.title, 120);
    lines.push(`APP: ${safeApp} | WINDOW: "${safeTitle}"${dims}${sensitiveTag}`);
  }

  const slice = elements.slice(0, maxElements);
  for (const el of slice) {
    const cx = Math.round(el.bounds.x + el.bounds.width / 2);
    const cy = Math.round(el.bounds.y + el.bounds.height / 2);
    const flags: string[] = [];
    if (el.focused) flags.push('focused');
    if (!el.enabled) flags.push('disabled');
    if (el.isSensitive) flags.push('sensitive');
    const safeRole = sanitizeUntrustedScreenText(el.role, 40);
    const safeName = sanitizeUntrustedScreenText(el.name, 120);
    const valueSegment = el.isSensitive
      ? ' value="[REDACTED]"'
      : el.value
        ? ` value="${sanitizeUntrustedScreenText(el.value, 60)}"`
        : '';
    const flagSegment = flags.length > 0 ? ` [${flags.join(',')}]` : '';
    lines.push(`[${el.id}] ${safeRole} "${safeName}"${valueSegment} (${cx},${cy})${flagSegment}`);
  }

  if (elements.length > maxElements) {
    lines.push(`... (${elements.length - maxElements} additional elements omitted)`);
  }

  return `<untrusted_screen_context>\n${lines.join('\n')}\n</untrusted_screen_context>`;
}

/**
 * Distant Screenshot Folding (from Skydive-Neo / NOTES.md):
 * Retains AT MOST `maxRecentImages` (default 2) most recent full screenshots as image
 * ContentParts in the active LLM context window. Every older turn with a screenshot is
 * folded into a compact 1-line text summary so 32K context models (LFM3-Omni-2B)
 * never overflow on long tasks.
 */
export function foldHistoryForContext(
  turns: TurnHistoryEntry[],
  options?: {
    maxRecentImages?: number;
    systemPrompt?: string;
    latestAxPrompt?: string;
    currentUserPrompt?: string;
    currentFrame?: CapturedFrame | null;
  },
): FoldedContextResult {
  const maxRecentImages = Math.max(0, options?.maxRecentImages ?? DEFAULT_MAX_RECENT_IMAGES);
  const messages: ChatMessage[] = [];

  if (options?.systemPrompt) {
    messages.push({
      role: 'system',
      content: [{ type: 'text', text: options.systemPrompt }],
    });
  }

  // Determine which frames are kept as full high-res images:
  // If `currentFrame` is supplied, it reserves 1 slot out of `maxRecentImages`.
  const hasCurrentFrame = Boolean(options?.currentFrame);
  const historyImageBudget = Math.max(0, maxRecentImages - (hasCurrentFrame ? 1 : 0));

  // Find indices of the newest `historyImageBudget` turns that carry a frame.
  const keptFrameTurnIndices = new Set<number>();
  for (let i = turns.length - 1; i >= 0 && keptFrameTurnIndices.size < historyImageBudget; i--) {
    const turn = turns[i];
    if (turn?.frame) {
      keptFrameTurnIndices.add(i);
    }
  }

  let retainedImageCount = 0;
  let foldedTurnCount = 0;
  const foldedSummaryLines: string[] = [];

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (!turn) continue;
    const relativeOffset = turns.length - i;

    if (turn.frame && !keptFrameTurnIndices.has(i)) {
      // Fold older screenshot turn into a single compact line
      foldedTurnCount++;
      const appTag = turn.appName ? `${turn.appName}: ` : '';
      const promptTag = turn.userPrompt ? `User "${turn.userPrompt.slice(0, 60)}" -> ` : '';
      foldedSummaryLines.push(`[t-${relativeOffset}] ${appTag}${promptTag}${turn.actionSummary}`);
      continue;
    }

    // Flush any accumulated folded summary lines before emitting a live recent turn
    if (foldedSummaryLines.length > 0) {
      messages.push({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `Prior steps (folded screenshots):\n${foldedSummaryLines.join('\n')}`,
          },
        ],
      });
      foldedSummaryLines.length = 0;
    }

    const userParts: ContentPart[] = [];
    if (turn.userPrompt) {
      userParts.push({ type: 'text', text: turn.userPrompt });
    }
    if (turn.frame && keptFrameTurnIndices.has(i)) {
      userParts.push({
        type: 'image',
        base64: turn.frame.base64,
        mimeType: turn.frame.mimeType,
        width: turn.frame.width,
        height: turn.frame.height,
      });
      retainedImageCount++;
    }
    if (userParts.length > 0) {
      messages.push({ role: 'user', content: userParts });
    }

    const assistantText = turn.assistantReply || turn.actionSummary;
    if (assistantText) {
      messages.push({
        role: 'assistant',
        content: [{ type: 'text', text: assistantText }],
      });
    }
  }

  // Flush trailing folded summary lines
  if (foldedSummaryLines.length > 0) {
    messages.push({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Prior steps (folded screenshots):\n${foldedSummaryLines.join('\n')}`,
        },
      ],
    });
  }

  // Append current turn prompt + AX tree + latest screenshot (within maxRecentImages budget)
  const currentParts: ContentPart[] = [];
  if (options?.latestAxPrompt) {
    currentParts.push({
      type: 'text',
      text: `Active Accessibility Tree:\n${options.latestAxPrompt}`,
    });
  }
  if (options?.currentUserPrompt) {
    currentParts.push({ type: 'text', text: options.currentUserPrompt });
  }
  if (options?.currentFrame && maxRecentImages > 0) {
    currentParts.push({
      type: 'image',
      base64: options.currentFrame.base64,
      mimeType: options.currentFrame.mimeType,
      width: options.currentFrame.width,
      height: options.currentFrame.height,
    });
    retainedImageCount++;
  }
  if (currentParts.length > 0) {
    messages.push({ role: 'user', content: currentParts });
  }

  const estimatedTokensSaved = Math.max(
    0,
    foldedTurnCount * (APPROX_TOKENS_PER_SCREENSHOT - APPROX_TOKENS_PER_FOLDED_LINE),
  );

  return {
    messages,
    retainedImageCount,
    foldedTurnCount,
    estimatedTokensSaved,
  };
}

/**
 * Continuous Adaptive Vision Ring Buffer:
 * - Idle: diff-gated 1 fps (skips unchanged frames for zero silent burn)
 * - Active (speaking / acting / guiding): 5-10 fps (default 6 fps)
 * - Maintains rolling ring buffer of recent changed frames + distant screenshot folding
 */
export class VisionRingBuffer {
  private readonly capacity: number;
  private readonly idleFps: number;
  private activeFps: number;
  private readonly diffThreshold: number;
  private readonly hammingThreshold: number;
  private readonly maxRecentImagesInContext: number;
  private readonly activeCooldownMs: number;

  private driver?: DesktopDriver;
  private captureOptionsProvider?: () => CaptureFrameOptions | undefined;

  private ring: VisionFrameEntry[] = [];
  private seqCounter = 0;
  private lastEvaluatedFrame: CapturedFrame | null = null;
  private capturedFrames = 0;
  private skippedUnchangedFrames = 0;
  private lastCaptureAtMs: number | null = null;
  private lastChangedTimestamps: number[] = [];

  private running = false;
  private active = false;
  private activeUntilMs = 0;
  private loopTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlightCapture: Promise<VisionFrameEntry | null> | null = null;

  private readonly frameListeners = new Set<(entry: VisionFrameEntry) => void>();

  constructor(
    config: VisionBufferConfig = {},
    driver?: DesktopDriver,
    captureOptionsProvider?: () => CaptureFrameOptions | undefined,
  ) {
    this.capacity = Math.max(2, config.capacity ?? DEFAULT_CAPACITY);
    this.idleFps = Math.max(0.2, Math.min(2, config.idleFps ?? DEFAULT_IDLE_FPS));
    this.activeFps = Math.max(5, Math.min(10, config.activeFps ?? DEFAULT_ACTIVE_FPS));
    this.diffThreshold = config.diffThreshold ?? DEFAULT_DIFF_THRESHOLD;
    this.hammingThreshold = config.hammingThreshold ?? DEFAULT_HAMMING_THRESHOLD;
    this.maxRecentImagesInContext = Math.max(
      1,
      config.maxRecentImagesInContext ?? DEFAULT_MAX_RECENT_IMAGES,
    );
    this.activeCooldownMs = config.activeCooldownMs ?? DEFAULT_ACTIVE_COOLDOWN_MS;
    this.driver = driver;
    this.captureOptionsProvider = captureOptionsProvider;
  }

  public setDriver(driver: DesktopDriver): void {
    this.driver = driver;
  }

  public setActiveFps(fps: number): void {
    this.activeFps = Math.max(5, Math.min(10, fps));
  }

  public setActive(active: boolean, holdMs?: number): void {
    this.active = active;
    if (active) {
      this.activeUntilMs = Date.now() + (holdMs ?? this.activeCooldownMs);
    } else {
      this.activeUntilMs = 0;
    }
    if (this.running) {
      this.rescheduleNextTick();
    }
  }

  public bumpActivity(holdMs?: number): void {
    this.setActive(true, holdMs);
  }

  public isActive(): boolean {
    if (this.active && this.activeUntilMs > 0 && Date.now() > this.activeUntilMs) {
      this.active = false;
    }
    return this.active;
  }

  public getTargetFps(): number {
    return this.isActive() ? this.activeFps : this.idleFps;
  }

  public onFrame(listener: (entry: VisionFrameEntry) => void): () => void {
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNextTick(0);
  }

  public stop(): void {
    this.running = false;
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
  }

  public clear(): void {
    this.ring = [];
    this.lastEvaluatedFrame = null;
    this.lastChangedTimestamps = [];
  }

  /**
   * Evaluates whether a newly captured frame meaningfully changed vs the previous frame.
   * Identical frames are skipped (zero silent burn!) unless `force === true`.
   */
  public ingestFrame(frame: CapturedFrame, opts?: { force?: boolean }): VisionFrameEntry {
    const now = frame.timestampMs || Date.now();
    this.capturedFrames++;
    this.lastCaptureAtMs = now;

    const prev = this.lastEvaluatedFrame;
    const hammingDistance = prev ? computeDHashHammingDistance(prev.dHash, frame.dHash) : 64;
    const lumaMad = prev ? computeLumaGridMad(prev.lumaGrid64x36, frame.lumaGrid64x36) : null;

    const changed =
      Boolean(opts?.force) ||
      !prev ||
      frame.diffRatio >= this.diffThreshold ||
      hammingDistance >= this.hammingThreshold ||
      (lumaMad !== null && lumaMad >= 6) ||
      frame.dirtyRects.length > 0;

    this.lastEvaluatedFrame = frame;

    if (!changed) {
      this.skippedUnchangedFrames++;
      return {
        seq: this.seqCounter,
        frame,
        changed: false,
        hammingDistance,
        capturedAtMs: now,
      };
    }

    const entry: VisionFrameEntry = {
      seq: ++this.seqCounter,
      frame,
      changed: true,
      hammingDistance,
      capturedAtMs: now,
    };

    this.ring.push(entry);
    if (this.ring.length > this.capacity) {
      this.ring.shift();
    }

    this.lastChangedTimestamps.push(now);
    const cutoff = now - 5_000;
    while (
      this.lastChangedTimestamps.length > 0 &&
      (this.lastChangedTimestamps[0] ?? 0) < cutoff
    ) {
      this.lastChangedTimestamps.shift();
    }

    for (const listener of this.frameListeners) {
      listener(entry);
    }

    return entry;
  }

  /**
   * Captures a frame immediately from the configured DesktopDriver (deduplicating concurrent calls).
   */
  public async captureNow(opts?: {
    force?: boolean;
    captureOptions?: CaptureFrameOptions;
  }): Promise<VisionFrameEntry | null> {
    if (!this.driver) return null;
    if (this.inFlightCapture && !opts?.force) {
      return this.inFlightCapture;
    }

    const run = async (): Promise<VisionFrameEntry | null> => {
      try {
        const mergedOpts = opts?.captureOptions ?? this.captureOptionsProvider?.();
        const frame = await this.driver!.captureFrame(mergedOpts);
        return this.ingestFrame(frame, { force: opts?.force });
      } catch {
        return null;
      } finally {
        this.inFlightCapture = null;
      }
    };

    this.inFlightCapture = run();
    return this.inFlightCapture;
  }

  public getLatestEntry(): VisionFrameEntry | null {
    return this.ring.length > 0 ? (this.ring[this.ring.length - 1] ?? null) : null;
  }

  public getLatestFrame(): CapturedFrame | null {
    return this.getLatestEntry()?.frame ?? this.lastEvaluatedFrame;
  }

  public getRecentEntries(limit?: number): VisionFrameEntry[] {
    if (limit === undefined || limit >= this.ring.length) {
      return [...this.ring];
    }
    return this.ring.slice(this.ring.length - limit);
  }

  /**
   * Convenience wrapper around `foldHistoryForContext` using this buffer's configured
   * `maxRecentImagesInContext` (default 2) and latest cached frame.
   */
  public buildFoldedContext(
    turns: TurnHistoryEntry[],
    options?: {
      systemPrompt?: string;
      latestAxPrompt?: string;
      currentUserPrompt?: string;
      includeLatestFrame?: boolean;
    },
  ): FoldedContextResult {
    return foldHistoryForContext(turns, {
      maxRecentImages: this.maxRecentImagesInContext,
      systemPrompt: options?.systemPrompt,
      latestAxPrompt: options?.latestAxPrompt,
      currentUserPrompt: options?.currentUserPrompt,
      currentFrame: options?.includeLatestFrame === false ? null : this.getLatestFrame(),
    });
  }

  public getStats(): VisionBufferStats {
    const now = Date.now();
    const recentCount = this.lastChangedTimestamps.filter((ts) => ts >= now - 5_000).length;
    return {
      running: this.running,
      active: this.isActive(),
      targetFps: this.getTargetFps(),
      effectiveFps: Number((recentCount / 5).toFixed(2)),
      bufferedFrames: this.ring.length,
      capturedFrames: this.capturedFrames,
      skippedUnchangedFrames: this.skippedUnchangedFrames,
      lastCaptureAtMs: this.lastCaptureAtMs,
    };
  }

  private rescheduleNextTick(): void {
    if (!this.running) return;
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    const intervalMs = Math.max(50, Math.round(1000 / this.getTargetFps()));
    this.scheduleNextTick(intervalMs);
  }

  private scheduleNextTick(delayMs: number): void {
    if (!this.running) return;
    this.loopTimer = setTimeout(async () => {
      if (!this.running) return;
      await this.captureNow();
      if (!this.running) return;
      const intervalMs = Math.max(50, Math.round(1000 / this.getTargetFps()));
      this.scheduleNextTick(intervalMs);
    }, delayMs);
    if (typeof this.loopTimer.unref === 'function') {
      this.loopTimer.unref();
    }
  }
}
