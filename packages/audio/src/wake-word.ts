/**
 * Zero-Dependency Streaming Local Wake-Phrase Detector (`@libredive/audio`).
 *
 * Supports:
 * - Built-in wake phrases: `"hey skydive"`, `"hey libredive"` + arbitrary custom user phrases
 * - Fuzzy Damerau-Levenshtein + phonetic tolerance (`"hay sky dive"`, `"hey libre dive"`, `"hey lee bra dive"`)
 * - 10-second active-window follow-up grace period (no need to repeat wake phrase on back-to-back commands)
 * - Instant, punctuation-clean wake prefix stripping preserving original capitalization, paths, and URLs
 *   so ONLY the user's actual command reaches the model!
 *
 * 100% browser / Electron / Vite-safe (zero node:* imports, zero external deps).
 */

export const DEFAULT_WAKE_PHRASES = ['hey skydive', 'hey libredive'] as const;

export interface WakePhraseDetectorOptions {
  /** Custom or built-in wake phrases. Defaults to `["hey skydive", "hey libredive"]`. */
  phrases?: readonly string[];
  /** Follow-up grace period (ms) after a wake match during which commands pass without re-waking. Default: 10000 ms. */
  activeWindowMs?: number;
  /** Minimum combined fuzzy/phonetic similarity [0..1] required to trigger wake match. Default: 0.78. */
  minSimilarity?: number;
  /** Whether receiving a valid follow-up command extends the active grace window. Default: true. */
  refreshActiveWindowOnCommand?: boolean;
  /** Optional deterministic clock (ms) for testing. Defaults to `Date.now`. */
  now?: () => number;
}

export type WakeMatchSource = 'none' | 'wake-phrase' | 'active-window';

export interface WakePhraseMatchResult {
  /** True if a wake phrase was matched OR the active follow-up grace window is open. */
  matched: boolean;
  /** True when the caller should forward `command` to the LLM/orchestrator (matched & non-empty command). */
  shouldDispatch: boolean;
  /** True specifically when a wake phrase was detected in this transcript (even if active window was already open). */
  wakePhraseDetected: boolean;
  /** How this utterance matched (`'wake-phrase' | 'active-window' | 'none'`). */
  matchSource: WakeMatchSource;
  /** Canonical wake phrase that matched (null if matched via active window or unmatched). */
  matchedPhrase: string | null;
  /** Raw prefix slice stripped from the transcript (empty string if none stripped). */
  strippedPrefix: string;
  /** Clean user command with wake prefix + leading punctuation removed; original casing preserved! */
  command: string;
  /** Similarity score [0..1] of the wake-phrase match (1.0 on exact match, 0 on no phrase match). */
  similarity: number;
  /** True if the 10s follow-up active window is currently open after evaluating this transcript. */
  inActiveWindow: boolean;
  /** Remaining ms in the active follow-up window (0 when closed). */
  activeWindowRemainingMs: number;
}

interface TokenSpan {
  raw: string;
  normalized: string;
  start: number;
  end: number;
}

interface CompiledPhrase {
  canonical: string;
  compact: string;
  phonetic: string;
  wordCount: number;
}

// ============================================================================
// 1. Normalization, Phonetic Key & Damerau-Levenshtein Distance
// ============================================================================

/** Tokenizes a transcript into normalized alphanumeric words while preserving original char offsets. */
function tokenizeWithSpans(input: string): TokenSpan[] {
  const spans: TokenSpan[] = [];
  const regex = /[A-Za-z0-9']+/g;
  let match: RegExpExecArray | null = regex.exec(input);
  while (match !== null) {
    const raw = match[0];
    const normalized = raw.toLowerCase().replace(/'/g, '');
    if (normalized.length > 0) {
      spans.push({
        raw,
        normalized,
        start: match.index,
        end: match.index + raw.length,
      });
    }
    match = regex.exec(input);
  }
  return spans;
}

/**
 * Lightweight English phonetic canonicalizer tailored for STT wake-word drift:
 * maps `"hay sky dive"` -> `"haskidif"` and `"hey skydive"` -> `"haskidif"`,
 * `"hey libre dive"` / `"hey lee bra dive"` -> `"halibridif"` / `"halibradif"`.
 */
export function phoneticKey(text: string): string {
  let s = text.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s) return '';

  // Common English vowel & consonant sound equivalences
  s = s
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/q/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/v/g, 'f')
    .replace(/ey|ay|ei|ai/g, 'a')
    .replace(/ee|ea|ie/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/y/g, 'i')
    // Trailing silent 'e' (e.g. dive -> dif, libre -> libr)
    .replace(/e$/g, '')
    // Collapse consecutive duplicate letters (e.g. skyydive -> skidif)
    .replace(/(.)\1+/g, '$1');

  return s;
}

/** Optimal String Alignment (Damerau-Levenshtein) edit distance (handles adjacent transpositions). */
export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (a === b) return 0;

  const stride = n + 1;
  const dp = new Int32Array((m + 1) * stride);

  for (let i = 0; i <= m; i++) dp[i * stride] = i;
  for (let j = 0; j <= n; j++) dp[j] = j;

  for (let i = 1; i <= m; i++) {
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const bj = b.charCodeAt(j - 1);
      const cost = ai === bj ? 0 : 1;

      const del = (dp[(i - 1) * stride + j] ?? 0) + 1;
      const ins = (dp[i * stride + (j - 1)] ?? 0) + 1;
      const sub = (dp[(i - 1) * stride + (j - 1)] ?? 0) + cost;
      let best = del < ins ? del : ins;
      if (sub < best) best = sub;

      if (
        i > 1 &&
        j > 1 &&
        ai === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === bj
      ) {
        const trans = (dp[(i - 2) * stride + (j - 2)] ?? 0) + 1;
        if (trans < best) best = trans;
      }

      dp[i * stride + j] = best;
    }
  }

  return dp[m * stride + n] ?? Math.max(m, n);
}

function normalizedSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  const dist = damerauLevenshtein(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

function compilePhrase(phrase: string): CompiledPhrase | null {
  const tokens = tokenizeWithSpans(phrase);
  if (tokens.length === 0) return null;
  const canonical = tokens.map((t) => t.normalized).join(' ');
  const compact = tokens.map((t) => t.normalized).join('');
  return {
    canonical,
    compact,
    phonetic: phoneticKey(compact),
    wordCount: tokens.length,
  };
}

function stripLeadingSeparators(text: string): string {
  return text.replace(/^[\s,.;:!?—–-]+/, '').trim();
}

// ============================================================================
// 2. Streaming WakePhraseDetector
// ============================================================================

export class WakePhraseDetector {
  private readonly activeWindowMs: number;
  private readonly minSimilarity: number;
  private readonly refreshActiveWindowOnCommand: boolean;
  private readonly nowFn: () => number;

  private compiledPhrases: CompiledPhrase[] = [];
  private activeUntilMs = 0;
  private lastPartial = '';

  constructor(options: WakePhraseDetectorOptions = {}) {
    this.activeWindowMs = Math.max(0, options.activeWindowMs ?? 10_000);
    this.minSimilarity = Math.max(0.5, Math.min(1, options.minSimilarity ?? 0.78));
    this.refreshActiveWindowOnCommand = options.refreshActiveWindowOnCommand ?? true;
    this.nowFn = options.now ?? (() => Date.now());

    this.setPhrases(options.phrases ?? DEFAULT_WAKE_PHRASES);
  }

  getPhrases(): string[] {
    return this.compiledPhrases.map((p) => p.canonical);
  }

  setPhrases(phrases: readonly string[]): void {
    const unique = new Map<string, CompiledPhrase>();
    for (const raw of phrases) {
      const compiled = compilePhrase(raw);
      if (compiled && !unique.has(compiled.compact)) {
        unique.set(compiled.compact, compiled);
      }
    }
    this.compiledPhrases = Array.from(unique.values());
  }

  addPhrase(phrase: string): boolean {
    const compiled = compilePhrase(phrase);
    if (!compiled) return false;
    if (this.compiledPhrases.some((p) => p.compact === compiled.compact)) return false;
    this.compiledPhrases.push(compiled);
    return true;
  }

  removePhrase(phrase: string): boolean {
    const compiled = compilePhrase(phrase);
    if (!compiled) return false;
    const before = this.compiledPhrases.length;
    this.compiledPhrases = this.compiledPhrases.filter((p) => p.compact !== compiled.compact);
    return this.compiledPhrases.length < before;
  }

  isActiveWindowOpen(nowMs: number = this.nowFn()): boolean {
    return this.activeUntilMs > 0 && nowMs <= this.activeUntilMs;
  }

  getActiveWindowRemainingMs(nowMs: number = this.nowFn()): number {
    if (!this.isActiveWindowOpen(nowMs)) return 0;
    return Math.max(0, this.activeUntilMs - nowMs);
  }

  /** Manually opens (or refreshes) the follow-up grace window, e.g. after push-to-talk click. */
  openActiveWindow(nowMs: number = this.nowFn()): void {
    this.activeUntilMs = nowMs + this.activeWindowMs;
  }

  /** Immediately closes the follow-up grace window (e.g. user says "stop" or dismisses HUD). */
  closeActiveWindow(): void {
    this.activeUntilMs = 0;
    this.lastPartial = '';
  }

  reset(): void {
    this.closeActiveWindow();
  }

  private findBestPrefixMatch(transcript: string): {
    phrase: CompiledPhrase;
    similarity: number;
    endCharIdx: number;
  } | null {
    const tokens = tokenizeWithSpans(transcript);
    if (tokens.length === 0 || this.compiledPhrases.length === 0) return null;

    let best: { phrase: CompiledPhrase; similarity: number; endCharIdx: number } | null = null;

    for (const phrase of this.compiledPhrases) {
      // Allow up to wordCount + 2 tokens so split compounds like
      // "hey skydive" -> "hay sky dive" or "hey libredive" -> "hey lee bra dive" match seamlessly!
      const maxSpanTokens = Math.min(tokens.length, phrase.wordCount + 2);
      for (let count = 1; count <= maxSpanTokens; count++) {
        // Build compact string of prefix tokens[0..count-1]
        let compactCandidate = '';
        for (let i = 0; i < count; i++) {
          compactCandidate += tokens[i]?.normalized ?? '';
        }

        // Guard against wildly different lengths matching accidentally
        const lenDiffRatio =
          Math.abs(compactCandidate.length - phrase.compact.length) /
          Math.max(1, phrase.compact.length);
        if (lenDiffRatio > 0.45) continue;

        const rawSim = normalizedSimilarity(compactCandidate, phrase.compact);
        const phonSim = normalizedSimilarity(phoneticKey(compactCandidate), phrase.phonetic);

        // Require raw edit similarity to stay reasonable so unrelated words with similar vowel skeletons never false-trigger
        const effectiveSim =
          rawSim >= 0.55 ? Math.max(rawSim, rawSim * 0.35 + phonSim * 0.65) : rawSim;

        if (effectiveSim >= this.minSimilarity) {
          const lastTok = tokens[count - 1];
          const endCharIdx = lastTok ? lastTok.end : 0;
          if (
            !best ||
            effectiveSim > best.similarity + 0.01 ||
            (Math.abs(effectiveSim - best.similarity) <= 0.01 &&
              endCharIdx > best.endCharIdx)
          ) {
            best = { phrase, similarity: Math.min(1, effectiveSim), endCharIdx };
          }
        }
      }
    }

    return best;
  }

  private evaluateTranscript(
    transcript: string,
    commitWindow: boolean,
    nowMs: number,
  ): WakePhraseMatchResult {
    const trimmed = transcript.trim();
    const wasActive = this.isActiveWindowOpen(nowMs);

    if (trimmed.length === 0) {
      return {
        matched: wasActive,
        shouldDispatch: false,
        wakePhraseDetected: false,
        matchSource: wasActive ? 'active-window' : 'none',
        matchedPhrase: null,
        strippedPrefix: '',
        command: '',
        similarity: 0,
        inActiveWindow: wasActive,
        activeWindowRemainingMs: this.getActiveWindowRemainingMs(nowMs),
      };
    }

    const prefixMatch = this.findBestPrefixMatch(transcript);

    if (prefixMatch) {
      const strippedPrefix = transcript.slice(0, prefixMatch.endCharIdx).trim();
      const command = stripLeadingSeparators(transcript.slice(prefixMatch.endCharIdx));

      if (commitWindow) {
        this.activeUntilMs = nowMs + this.activeWindowMs;
      }

      const inActiveWindow = commitWindow
        ? this.activeWindowMs > 0
        : wasActive || this.activeWindowMs > 0;
      const remaining = commitWindow
        ? this.getActiveWindowRemainingMs(nowMs)
        : Math.max(this.getActiveWindowRemainingMs(nowMs), this.activeWindowMs);

      return {
        matched: true,
        shouldDispatch: command.length > 0,
        wakePhraseDetected: true,
        matchSource: 'wake-phrase',
        matchedPhrase: prefixMatch.phrase.canonical,
        strippedPrefix,
        command,
        similarity: Math.round(prefixMatch.similarity * 1000) / 1000,
        inActiveWindow,
        activeWindowRemainingMs: remaining,
      };
    }

    if (wasActive) {
      if (commitWindow && this.refreshActiveWindowOnCommand) {
        this.activeUntilMs = nowMs + this.activeWindowMs;
      }
      return {
        matched: true,
        shouldDispatch: trimmed.length > 0,
        wakePhraseDetected: false,
        matchSource: 'active-window',
        matchedPhrase: null,
        strippedPrefix: '',
        command: trimmed,
        similarity: 0,
        inActiveWindow: this.isActiveWindowOpen(nowMs),
        activeWindowRemainingMs: this.getActiveWindowRemainingMs(nowMs),
      };
    }

    return {
      matched: false,
      shouldDispatch: false,
      wakePhraseDetected: false,
      matchSource: 'none',
      matchedPhrase: null,
      strippedPrefix: '',
      command: '',
      similarity: 0,
      inActiveWindow: false,
      activeWindowRemainingMs: 0,
    };
  }

  /**
   * Evaluates a live streaming partial STT hypothesis (e.g. `"hey"` -> `"hey sky dive open..."`)
   * without finalizing the utterance.
   */
  feedPartial(partialTranscript: string, nowMs: number = this.nowFn()): WakePhraseMatchResult {
    this.lastPartial = partialTranscript;
    return this.evaluateTranscript(partialTranscript, false, nowMs);
  }

  /**
   * Evaluates and commits a finalized utterance, opening or refreshing the 10-second
   * follow-up active window and stripping any wake-word prefix so ONLY the user's command
   * is dispatched to the model.
   */
  commitFinal(finalTranscript: string, nowMs: number = this.nowFn()): WakePhraseMatchResult {
    this.lastPartial = '';
    return this.evaluateTranscript(finalTranscript, true, nowMs);
  }

  /** Alias for `commitFinal` for ergonomic one-shot transcript matching. */
  match(transcript: string, nowMs: number = this.nowFn()): WakePhraseMatchResult {
    return this.commitFinal(transcript, nowMs);
  }

  getLastPartial(): string {
    return this.lastPartial;
  }
}
