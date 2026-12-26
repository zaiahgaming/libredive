import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ComputerActionSchema,
  ControlModeSchema,
  DEFAULT_BLACKOUT_APPS,
  DEFAULT_BLACKOUT_DOMAINS,
  HudVisualStateSchema,
  type ComputerAction,
  type ControlMode,
  type DaemonToClientMessage,
} from '@libredive/shared';
import type { ActionTimeline } from './timeline.js';
import type { TimelineEntry } from './types.js';

export const SESSION_BUNDLE_FORMAT = 'libredive-session' as const;
export const SESSION_BUNDLE_VERSION = 1 as const;

export const RecordedPhaseTransitionSchema = z.object({
  timestampMs: z.number().int(),
  hudState: HudVisualStateSchema,
  liveTaskTitle: z.string().optional(),
});
export type RecordedPhaseTransition = z.infer<typeof RecordedPhaseTransitionSchema>;

export const RecordedTimelineStepSchema = z.object({
  seq: z.number().int().positive(),
  timestampMs: z.number().int(),
  taskTitle: z.string().optional(),
  routineId: z.string().optional(),
  toolName: z.string().optional(),
  action: ComputerActionSchema,
  mode: ControlModeSchema,
  status: z.enum(['executed', 'blocked', 'denied', 'dry-run', 'failed', 'undone']),
  providerLabel: z.string(),
  modelId: z.string(),
  latencyTotalMs: z.number().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  safetyVerdict: z.enum(['allow', 'confirm', 'block', 'dry-run-preview']),
  matchedRule: z.string(),
  appName: z.string().optional(),
  summary: z.string(),
  redacted: z.boolean().default(false),
});
export type RecordedTimelineStep = z.infer<typeof RecordedTimelineStepSchema>;

export const RecordedEventEntrySchema = z.object({
  timestampMs: z.number().int(),
  type: z.string(),
  summary: z.string(),
  redacted: z.boolean().default(false),
});
export type RecordedEventEntry = z.infer<typeof RecordedEventEntrySchema>;

export const LibreDiveSessionBundleSchema = z.object({
  format: z.literal(SESSION_BUNDLE_FORMAT),
  version: z.literal(SESSION_BUNDLE_VERSION),
  sessionId: z.string().min(1),
  exportedAtMs: z.number().int(),
  platform: z.string(),
  redactedCount: z.number().int().nonnegative(),
  stats: z.object({
    totalTimelineSteps: z.number().int().nonnegative(),
    totalPhaseTransitions: z.number().int().nonnegative(),
    totalEvents: z.number().int().nonnegative(),
    totalCostUsd: z.number().nonnegative(),
  }),
  phaseTransitions: z.array(RecordedPhaseTransitionSchema),
  timeline: z.array(RecordedTimelineStepSchema),
  events: z.array(RecordedEventEntrySchema),
});
export type LibreDiveSessionBundle = z.infer<typeof LibreDiveSessionBundleSchema>;

export interface SessionReplayResult {
  ok: boolean;
  sessionId: string;
  mode: ControlMode;
  replayedSteps: number;
  skippedRedactedSteps: number;
  blockedSteps: number;
  summary: string;
}

const SCRUB_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  // PEM private key blocks
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  // URI embedded credentials (https://user:pass@host)
  { pattern: /:\/\/[^:\s/@]+:[^@\s/]+@/g, replacement: '://[REDACTED_CREDENTIALS]@' },
  // AWS Access Keys (AKIA / ASIA)
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: '[REDACTED_AWS_KEY]' },
  // Stripe keys with underscores (sk_live_, sk_test_, rk_live_, pk_live_)
  { pattern: /\b[srp]k_(?:live|test)_[A-Za-z0-9]{12,}\b/g, replacement: '[REDACTED_API_KEY]' },
  // GitHub fine-grained PATs & refresh tokens
  { pattern: /\b(?:github_pat|ghr)_[A-Za-z0-9_]{12,}\b/g, replacement: '[REDACTED_API_KEY]' },
  // Slack tokens
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: '[REDACTED_API_KEY]' },
  // Standalone JWTs (header.payload.signature)
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  // API keys (OpenAI, Anthropic, Gemini, Groq, GitHub classic, HuggingFace, OpenRouter, Bearer)
  { pattern: /\bsk-(?:proj-|ant-|or-v1-|live-|test-)?[A-Za-z0-9_-]{8,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { pattern: /\b(?:gsk|ghp|gho|ghu|ghs|hf|xai)_[A-Za-z0-9_-]{12,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { pattern: /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi, replacement: 'Bearer [REDACTED_API_KEY]' },
  { pattern: /\b(api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*["']?[^\s"',;]+["']?/gi, replacement: '$1=[REDACTED_API_KEY]' },
  // Passwords & secrets
  { pattern: /\b(password|passwd|passphrase|secret|client_secret|pin)\s*[:=]\s*["']?[^\s"',;]+["']?/gi, replacement: '$1=[REDACTED_SECRET]' },
  // Email addresses
  { pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replacement: '[REDACTED_EMAIL]' },
  // Credit card numbers (13-19 digits grouped by spaces or dashes)
  { pattern: /\b(?:\d[ -]*?){13,19}\b/g, replacement: '[REDACTED_CARD]' },
  // US SSN pattern
  { pattern: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: '[REDACTED_SSN]' },
];

const BLACKOUT_TITLE_PATTERNS: RegExp[] = [
  ...DEFAULT_BLACKOUT_APPS.map(
    (app) => new RegExp(app.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
  ),
  ...DEFAULT_BLACKOUT_DOMAINS.map(
    (dom) => new RegExp(dom.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*'), 'i'),
  ),
  /\b(incognito|inprivate|private\s+browsing|vault|online\s+bank|password\s+manager)\b/i,
];

/**
 * Scrubs API keys, passwords, emails, credit cards, SSNs, JWTs, AWS/GitHub/Stripe tokens,
 * and URI credentials from arbitrary text so exported bundles, timelines, and audit logs are safe.
 */
export function scrubSensitiveText(input: string): { text: string; redacted: boolean } {
  if (!input) return { text: input, redacted: false };
  let out = input;
  let redacted = false;

  for (const { pattern, replacement } of SCRUB_PATTERNS) {
    const next = out.replace(pattern, replacement);
    if (next !== out) {
      redacted = true;
      out = next;
    }
  }

  return { text: out, redacted };
}

const CREDENTIAL_OR_BLACKOUT_RULE_RE = /(?:credential-password-field|blackout-zone)/i;

function extractMatchedRule(obj: Record<string, unknown>): string | undefined {
  if (typeof obj.matchedRule === 'string') return obj.matchedRule;
  const safety = obj.safety;
  if (safety && typeof safety === 'object' && typeof (safety as Record<string, unknown>).matchedRule === 'string') {
    return (safety as Record<string, unknown>).matchedRule as string;
  }
  return undefined;
}

/**
 * Recursively scrubs strings inside arbitrary objects/arrays (used to sanitize GET /api/timeline
 * and GET /api/audit responses so raw secrets never leak over HTTP).
 * Also masks raw `action.text` and `details.text` to `"[REDACTED]"` whenever an entry's
 * `matchedRule` contains `credential-password-field` or `blackout-zone` (P2-R2-1).
 */
export function scrubValueDeep<T>(value: T, depth = 0, redactActionText = false): T {
  if (depth > 12 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return scrubSensitiveText(value).text as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubValueDeep(item, depth + 1, redactActionText)) as unknown as T;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const matchedRule = extractMatchedRule(record);
    const shouldRedactText =
      redactActionText || Boolean(matchedRule && CREDENTIAL_OR_BLACKOUT_RULE_RE.test(matchedRule));

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (k === 'appName' && typeof v === 'string') {
        out[k] = scrubWindowLabel(v).text ?? v;
      } else if (shouldRedactText && k === 'text' && typeof v === 'string') {
        out[k] = '[REDACTED]';
      } else if (
        shouldRedactText &&
        (k === 'action' || k === 'details') &&
        v &&
        typeof v === 'object'
      ) {
        out[k] = scrubValueDeep(v, depth + 1, true);
      } else if (shouldRedactText && k === 'summary' && typeof v === 'string') {
        out[k] = scrubSensitiveText(v.replace(/Typed\s+"[^"]*"/g, 'Typed "[REDACTED]"')).text;
      } else {
        out[k] = scrubValueDeep(v, depth + 1, redactActionText);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Redacts blackout app/window names (e.g. 1Password, Bitwarden, Chase, Private Browsing).
 */
export function scrubWindowLabel(label?: string): { text?: string; redacted: boolean } {
  if (!label) return { text: undefined, redacted: false };
  for (const re of BLACKOUT_TITLE_PATTERNS) {
    if (re.test(label)) {
      return { text: '[REDACTED_BLACKOUT_WINDOW]', redacted: true };
    }
  }
  const textScrub = scrubSensitiveText(label);
  return { text: textScrub.text, redacted: textScrub.redacted };
}

function scrubActionForShare(
  action: ComputerAction,
  matchedRule?: string,
): { action: ComputerAction; redacted: boolean } {
  let redacted = false;

  // Completely mask typed content if it targeted a password/credential or blackout zone
  if (
    action.kind === 'type' &&
    matchedRule &&
    /(credential-password-field|blackout-zone)/i.test(matchedRule)
  ) {
    return {
      action: {
        kind: 'type',
        text: '[REDACTED_SECRET]',
        pressEnter: action.pressEnter,
        intent: '[REDACTED_SENSITIVE_ACTION]',
      },
      redacted: true,
    };
  }

  const clone = structuredClone(action) as Record<string, unknown>;
  for (const field of ['text', 'intent', 'targetDescription', 'label', 'url', 'appName', 'title']) {
    if (typeof clone[field] === 'string') {
      const val = clone[field] as string;
      const scrubbed =
        field === 'appName' || field === 'url'
          ? scrubWindowLabel(val)
          : scrubSensitiveText(val);
      if (scrubbed.redacted) {
        redacted = true;
        clone[field] = scrubbed.text ?? '[REDACTED]';
      }
    }
  }

  return { action: ComputerActionSchema.parse(clone), redacted };
}

/**
 * Privacy-Safe Session Recorder & Replay Exporter.
 * Captures phase transitions, daemon events, and timeline steps with automatic PII/secret
 * scrubbing into portable `.libredive-session.json` replay bundles.
 */
export class SessionRecorder {
  private readonly sessionId: string;
  private readonly platform: string;
  private readonly maxEvents: number;
  private readonly phaseTransitions: RecordedPhaseTransition[] = [];
  private readonly events: RecordedEventEntry[] = [];
  private eventRedactedCount = 0;

  constructor(opts?: { sessionId?: string; platform?: string; maxEvents?: number }) {
    this.sessionId = opts?.sessionId ?? `sess-${randomUUID().slice(0, 10)}`;
    this.platform = opts?.platform ?? 'sandbox';
    this.maxEvents = Math.max(50, opts?.maxEvents ?? 1000);
  }

  public getSessionId(): string {
    return this.sessionId;
  }

  /**
   * Records a `DaemonToClientMessage` emitted by `SkydiveOrchestrator`, immediately
   * scrubbing any sensitive tokens or blackout titles.
   */
  public recordDaemonEvent(message: DaemonToClientMessage): void {
    const now = Date.now();

    if (message.type === 'hud_state_changed') {
      const winScrub = scrubWindowLabel(message.liveTaskTitle);
      const textScrub = winScrub.text
        ? scrubSensitiveText(winScrub.text)
        : { text: undefined, redacted: false };
      if (winScrub.redacted || textScrub.redacted) this.eventRedactedCount++;
      this.phaseTransitions.push({
        timestampMs: now,
        hudState: message.hudState,
        liveTaskTitle: textScrub.text,
      });
      if (this.phaseTransitions.length > this.maxEvents) {
        this.phaseTransitions.shift();
      }
      return;
    }

    // Skip ultra-high-frequency telemetry messages (voice_levels, state_snapshot, pong)
    if (
      message.type === 'voice_levels' ||
      message.type === 'state_snapshot' ||
      message.type === 'pong' ||
      message.type === 'audio_output_chunk'
    ) {
      return;
    }

    let rawSummary = '';
    switch (message.type) {
      case 'task_title_updated':
        rawSummary = `Task title: ${message.title}`;
        break;
      case 'transcript_delta':
        rawSummary = `${message.role}: ${message.delta}`;
        break;
      case 'action_executed':
        rawSummary = `${message.action.kind} (${message.ok ? 'ok' : 'failed'})`;
        break;
      case 'safety_confirm_request':
        rawSummary = `Confirm ${message.request.riskLevel}: ${message.request.title} (${message.request.targetApp ?? ''})`;
        break;
      case 'safety_confirm_resolved':
        rawSummary = `Resolved ${message.requestId}: ${message.decision}`;
        break;
      case 'takeover_triggered':
        rawSummary = `Takeover: ${message.reason}`;
        break;
      case 'error':
        rawSummary = `Error ${message.code}: ${message.message}`;
        break;
      default:
        rawSummary = message.type;
        break;
    }

    const winScrub = scrubWindowLabel(rawSummary);
    const textScrub = scrubSensitiveText(winScrub.text ?? rawSummary);
    const wasRedacted = winScrub.redacted || textScrub.redacted;
    if (wasRedacted) this.eventRedactedCount++;

    this.events.push({
      timestampMs: now,
      type: message.type,
      summary: textScrub.text,
      redacted: wasRedacted,
    });
    if (this.events.length > this.maxEvents) {
      this.events.shift();
    }
  }

  /**
   * Builds a strictly redacted, Zod-validated `.libredive-session.json` bundle
   * ready for export, bug reporting, or deterministic replay.
   */
  public exportBundle(timeline?: ActionTimeline): LibreDiveSessionBundle {
    let redactedCount = this.eventRedactedCount;
    const rawEntries: TimelineEntry[] = timeline ? timeline.list() : [];

    const sanitizedTimeline: RecordedTimelineStep[] = rawEntries.map((entry) => {
      const scrubbedAction = scrubActionForShare(entry.action, entry.safety.matchedRule);
      const scrubbedApp = scrubWindowLabel(entry.appName);
      const scrubbedSummary = scrubSensitiveText(entry.summary);
      const scrubbedTitle = entry.taskTitle
        ? scrubSensitiveText(entry.taskTitle)
        : { text: undefined, redacted: false };

      const wasRedacted =
        scrubbedAction.redacted ||
        scrubbedApp.redacted ||
        scrubbedSummary.redacted ||
        scrubbedTitle.redacted;
      if (wasRedacted) redactedCount++;

      return {
        seq: entry.seq,
        timestampMs: entry.timestampMs,
        taskTitle: scrubbedTitle.text,
        routineId: entry.routineId,
        toolName: entry.toolName,
        action: scrubbedAction.action,
        mode: entry.mode,
        status: entry.status,
        providerLabel: entry.providerLabel,
        modelId: entry.modelId,
        latencyTotalMs: entry.latency.totalMs,
        estimatedCostUsd: entry.estimatedCostUsd,
        safetyVerdict: entry.safety.verdict,
        matchedRule: entry.safety.matchedRule,
        appName: scrubbedApp.text,
        summary: scrubbedSummary.text,
        redacted: wasRedacted,
      };
    });

    const totalCostUsd = Number(
      sanitizedTimeline.reduce((acc, s) => acc + s.estimatedCostUsd, 0).toFixed(6),
    );

    return LibreDiveSessionBundleSchema.parse({
      format: SESSION_BUNDLE_FORMAT,
      version: SESSION_BUNDLE_VERSION,
      sessionId: this.sessionId,
      exportedAtMs: Date.now(),
      platform: this.platform,
      redactedCount,
      stats: {
        totalTimelineSteps: sanitizedTimeline.length,
        totalPhaseTransitions: this.phaseTransitions.length,
        totalEvents: this.events.length,
        totalCostUsd,
      },
      phaseTransitions: [...this.phaseTransitions],
      timeline: sanitizedTimeline,
      events: [...this.events],
    });
  }

  public clear(): void {
    this.phaseTransitions.length = 0;
    this.events.length = 0;
    this.eventRedactedCount = 0;
  }
}

/**
 * Replays a validated `.libredive-session.json` bundle safely through an action batch executor
 * (defaulting to `'dry-run'` mode and skipping any redacted/sensitive steps so replayed sessions
 * never inject placeholder secrets!).
 */
export async function replaySessionBundle(
  rawBundle: unknown,
  executor: (
    actions: ComputerAction[],
    mode: ControlMode,
    sessionId: string,
  ) => Promise<{ executedCount: number; blockedCount: number; summary: string }>,
  options?: { mode?: ControlMode },
): Promise<SessionReplayResult> {
  const bundle = LibreDiveSessionBundleSchema.parse(rawBundle);
  const mode: ControlMode = options?.mode ?? 'dry-run';

  const replayableActions: ComputerAction[] = [];
  let skippedRedactedSteps = 0;

  for (const step of bundle.timeline) {
    if (step.status !== 'executed' && step.status !== 'dry-run') continue;
    if (step.redacted) {
      skippedRedactedSteps++;
      continue;
    }
    replayableActions.push(step.action);
  }

  if (replayableActions.length === 0) {
    return {
      ok: true,
      sessionId: bundle.sessionId,
      mode,
      replayedSteps: 0,
      skippedRedactedSteps,
      blockedSteps: 0,
      summary: 'No non-redacted steps to replay',
    };
  }

  const res = await executor(replayableActions, mode, bundle.sessionId);
  return {
    ok: true,
    sessionId: bundle.sessionId,
    mode,
    replayedSteps: res.executedCount,
    skippedRedactedSteps,
    blockedSteps: res.blockedCount,
    summary: res.summary,
  };
}
