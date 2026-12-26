import {
  DEFAULT_DAEMON_WS_URL,
  DEFAULT_HOTKEYS,
  DEFAULT_NEVER_LIST_PATTERNS,
  SKYDIVE_COLORS,
  SKYDIVE_MOTION,
  TAKEOVER_THRESHOLDS,
  createInitialOverlayState,
  parseDaemonMessage,
  pointInRect,
  type ClickRippleEvent,
  type ClientToDaemonMessage,
  type ComputerAction,
  type ControlMode,
  type DaemonToClientMessage,
  type DiscoveredModel,
  type GuideAnnotation,
  type HudAnchorPosition,
  type HudVisualState,
  type OverlayState,
  type Point,
  type ProviderHealthStatus,
  type ProviderKind,
  type Rect,
  type RouterPresetId,
  type RouterProfile,
  type SafetyConfirmDecision,
  type SafetyConfirmRequest,
  type SkydiveSettings,
} from '@libredive/shared';
import {
  PROVIDER_CATALOG,
  ProviderDiscoveryService,
  ROUTER_PRESETS,
  UnifiedProviderRouter,
  createDefaultProviderConfig,
  getAllCatalogModels,
  getChromeLanguageModelGlobal,
  getProviderCatalogEntry,
  listPresetProfiles,
  probeChromeAiAvailability,
  type DiscoveryOptions,
  type DiscoveryReport,
  type ProviderCatalogEntry,
} from '@libredive/providers';
import {
  probeWebGpuLfm3,
  type SfxId,
  type WebGpuLfm3ProbeResult,
} from '@libredive/audio';
import type { DesktopAppId, WallpaperMode } from '../desktop/desktopStore.js';

export type SandboxBackendMode = 'demo-local' | 'daemon-ws' | 'direct-provider';

export interface DirectProviderEndpoint {
  provider: ProviderKind;
  baseUrl?: string;
  model: string;
  apiKey?: string;
}

export interface ProviderDiscoverySnapshot {
  statuses: ProviderHealthStatus[];
  models: DiscoveredModel[];
  isDiscovering: boolean;
  webGpuAvailable: boolean;
  webGpuProbe: WebGpuLfm3ProbeResult | null;
  lastCheckedAtMs: number | null;
}

/**
 * Strips any `?token=` parameter from a daemon URL so raw bearer tokens are
 * never displayed in status labels or persisted in UI state.
 */
export function stripTokenFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete('token');
    return parsed.toString();
  } catch {
    return url.replace(/([?&])token=[^&]*/gi, '').replace(/[?&]$/, '');
  }
}

/**
 * Appends `?token=<token>` to a daemon WebSocket URL when a bearer token is configured.
 */
export function buildAuthenticatedWsUrl(url: string, authToken?: string | null): string {
  const token = authToken?.trim();
  if (!token) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('token', token);
    return parsed.toString();
  } catch {
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}token=${encodeURIComponent(token)}`;
  }
}

/**
 * Builds `Authorization: Bearer <token>` (and optional `Content-Type: application/json`)
 * headers for authenticated daemon `/api/*` HTTP calls.
 */
export function buildDaemonAuthHeaders(
  authToken?: string | null,
  includeJsonContentType = false,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  const token = authToken?.trim();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

export interface ShortcutMatchKeyEvent {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

/**
 * Matches a browser KeyboardEvent against a Skydive/Electron shortcut string
 * produced by `captureKeyboardShortcut()` (e.g. `Control+Space`, `Alt+Space`,
 * `CommandOrControl+Shift+K`, `Ctrl+Shift+Space`, `F8`).
 */
export function matchesShortcutEvent(
  shortcut: string | null | undefined,
  event: ShortcutMatchKeyEvent,
): boolean {
  const raw = (shortcut ?? '').trim();
  if (!raw) return false;

  const tokens = raw
    .split('+')
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return false;

  let needCtrl = false;
  let needMeta = false;
  let needCmdOrCtrl = false;
  let needAlt = false;
  let needShift = false;
  let targetKey = '';

  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (low === 'control' || low === 'ctrl') {
      needCtrl = true;
    } else if (low === 'commandorcontrol' || low === 'cmdorctrl') {
      needCmdOrCtrl = true;
    } else if (low === 'command' || low === 'cmd' || low === 'meta' || low === 'super') {
      needMeta = true;
    } else if (low === 'alt' || low === 'option') {
      needAlt = true;
    } else if (low === 'shift') {
      needShift = true;
    } else {
      targetKey = low;
    }
  }

  if (!targetKey) return false;

  const hasCtrl = Boolean(event.ctrlKey);
  const hasMeta = Boolean(event.metaKey);
  const hasAlt = Boolean(event.altKey);
  const hasShift = Boolean(event.shiftKey);

  if (needAlt !== hasAlt) return false;
  if (needShift !== hasShift) return false;

  if (needCmdOrCtrl) {
    if (!hasMeta && !hasCtrl) return false;
    if (needCtrl && !hasCtrl) return false;
    if (needMeta && !hasMeta) return false;
  } else {
    if (needCtrl !== hasCtrl) return false;
    if (needMeta !== hasMeta) return false;
  }

  const evtKey = event.key === ' ' || event.key === 'Spacebar' ? 'space' : event.key.toLowerCase();
  if (targetKey === 'space') {
    return evtKey === 'space' || event.code === 'Space';
  }
  if (evtKey === targetKey) return true;
  if (event.code && event.code.toLowerCase() === `key${targetKey}`) return true;
  return false;
}

export interface DesktopMutator {
  getActiveApp: () => DesktopAppId;
  getWallpaper: () => WallpaperMode;
  setWallpaper: (mode: WallpaperMode) => void;
  focusApp: (app: DesktopAppId) => void;
  patchPhoto: (patch: Record<string, unknown>) => void;
  resetPhoto: () => void;
  patchTimeline: (patch: Record<string, unknown>) => void;
  cutTimelineAtPlayhead: () => void;
  patchMail: (patch: Record<string, unknown>) => void;
  markMailDispatched: () => void;
  patchVault: (patch: Record<string, unknown>) => void;
  updateBudgetCell: (rowId: string, field: string, value: string | number) => void;
  getTargetCenter: (key: string, fallback?: Point) => Point;
  getTargetRect: (key: string) => Rect | null;
  getSliderPoint: (key: string, ratio01: number, fallback?: Point) => Point;
  collectAccessibilityTree?: () => unknown[];
}

export interface PlannedSandboxStep {
  id: string;
  description: string;
  /** Semantic label checked against deterministic Never List safety patterns. */
  safetyLabel?: string;
  /** True if this step mutates the desktop (blocked when ControlMode === 'guide'). */
  isMutating: boolean;
  /** Optional target element key or explicit coordinates for animated cursor glide. */
  targetKey?: string;
  sliderRatio?: number;
  point?: Point;
  clickRipple?: boolean;
  /** Optional streaming Guide callout emitted during this step. */
  callout?: {
    id: string;
    text: string;
    x: number;
    y: number;
    bgColor?: string;
    textColor?: string;
    arrowToKey?: string;
    arrowTo?: Point;
    stepNumber?: number;
  };
  /** Optional extra annotations (chart bands, checklist, highlights). */
  annotations?: GuideAnnotation[];
  /** Optional mutation to execute on the desktop store once cursor arrives. */
  apply?: (desktop: DesktopMutator) => void;
  /** Canonical ComputerAction descriptor for SafetyConfirmRequest payload. */
  actionDescriptor: ComputerAction;
}

export interface SandboxExecutionPlan {
  taskTitle: string;
  targetApp?: DesktopAppId;
  replyText?: string;
  clearAnnotationsFirst?: boolean;
  steps: PlannedSandboxStep[];
}

export interface SafetyEvaluation {
  verdict: 'allow' | 'require_confirmation' | 'block_readonly' | 'block_blackout';
  matchedRule?: string;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  reason?: string;
}

/**
 * Pure deterministic safety evaluator running OUTSIDE any LLM prompt.
 * Checks Guide Mode Read-Only Lock, Vault Blackout Zones, and Never-List UI regexes.
 */
export function evaluateSandboxSafety(
  step: PlannedSandboxStep,
  state: OverlayState,
  sessionApprovedRules: Set<string>,
): SafetyEvaluation {
  // 1. Guide Mode Read-Only Lock: NEVER allow mutating clicks/drags/typing or focus_app window switches!
  if (
    state.controlMode === 'guide' &&
    (step.isMutating || step.actionDescriptor.kind === 'focus_app')
  ) {
    return {
      verdict: 'block_readonly',
      matchedRule: 'guide-mode-read-only-lock',
      riskLevel: 'medium',
      reason: 'Guide Mode (Read-Only Lock) is active — mutating actions are disabled.',
    };
  }

  // 2. Blackout Zone Protection
  const combinedLabel = `${step.safetyLabel ?? ''} ${step.description}`.trim();
  if (/\b(vault|password|secret|bank|routing|1password|bitwarden)\b/i.test(combinedLabel) && step.isMutating) {
    return {
      verdict: 'block_blackout',
      matchedRule: 'on-device-blackout-zone',
      riskLevel: 'critical',
      reason: 'Target lies inside an active On-Device Blackout Zone (REDACTED LOCALLY).',
    };
  }

  // 3. Deterministic Never List patterns (Send Email / Publish / Delete / Payment)
  const patterns =
    state.settings.neverListUiPatterns.length > 0
      ? state.settings.neverListUiPatterns
      : [...DEFAULT_NEVER_LIST_PATTERNS.uiLabels];

  for (const rawPattern of patterns) {
    try {
      const regex = new RegExp(rawPattern, 'i');
      if (step.safetyLabel && regex.test(step.safetyLabel)) {
        const ruleKey = `${step.safetyLabel.toLowerCase()}::${rawPattern}`;
        if (sessionApprovedRules.has(ruleKey)) {
          return { verdict: 'allow', riskLevel: 'low' };
        }
        return {
          verdict: 'require_confirmation',
          matchedRule: rawPattern,
          riskLevel: /\b(delete|erase|wire|transfer|pay|factory)\b/i.test(step.safetyLabel)
            ? 'critical'
            : 'high',
          reason: `Deterministic Safety Gate intercepted "${step.safetyLabel}" before clicking.`,
        };
      }
    } catch {
      // Ignore malformed user regex safely
    }
  }

  return { verdict: 'allow', riskLevel: 'low' };
}

/**
 * Natural-language command parser for the Interactive Local Demo Brain.
 * Understands commands across all 5 desktop apps + theme/settings/guide/safety flows.
 */
export function parseCommandToPlan(
  prompt: string,
  activeApp: DesktopAppId,
  controlMode: ControlMode,
): SandboxExecutionPlan {
  const lower = prompt.toLowerCase().trim();

  // Clear overlays
  if (/\b(clear|remove|hide)\b/.test(lower) && /\b(that|callout|overlay|annotations|notes|all)\b/.test(lower)) {
    return {
      taskTitle: 'Clear overlays',
      clearAnnotationsFirst: true,
      replyText: 'Cleared on-screen annotations.',
      steps: [],
    };
  }

  // Conversational check & greetings ("hi", "hello", "hey", "Can you hear me?")
  if (
    /^(hi|hello|hey|yo|sup|hiya|good\s+(morning|afternoon|evening)|what'?s\s+up|how\s+are\s+you|thanks|thank\s+you|who\s+are\s+you|what\s+can\s+you\s+do|can\s+you\s+hear\s+me|hello\s+skydive|hey\s+skydive|are\s+you\s+there)[\s!?.]*$/i.test(
      lower,
    ) ||
    /can you hear me|hello skydive|hey skydive|are you there/.test(lower)
  ) {
    const reply = /\b(hear me|are you there)\b/.test(lower)
      ? 'Yes, I can hear you!'
      : /\b(thanks|thank you)\b/.test(lower)
        ? "You're welcome! What would you like to try next?"
        : "Hi! I'm LibreDive. Ask me to guide you, or connect a live model (Gemini, Codex CLI, Ollama) for real AI responses.";
    return {
      taskTitle: 'Saying hi',
      targetApp: activeApp,
      replyText: reply,
      steps: [
        {
          id: 'greeting-callout',
          description: 'Show greeting talk bubble',
          isMutating: false,
          callout: {
            id: `greeting-${Date.now()}`,
            text: reply,
            x: 420,
            y: 112,
            bgColor: '#33C557',
            textColor: '#0B1A10',
          },
          actionDescriptor: {
            kind: 'guide_callout',
            text: reply,
            x: 420,
            y: 112,
            bgColor: '#33C557',
            textColor: '#0B1A10',
          },
        },
      ],
    };
  }

  // Restyle active callout to green (mirrors OpenAI Photoshop demo frame_017..031!)
  if (/green|background.*green|change.*green/.test(lower)) {
    return {
      taskTitle: 'Restyle callout',
      targetApp: activeApp,
      clearAnnotationsFirst: true,
      steps: [
        {
          id: 'callout-green',
          description: 'Restyle guidance callout to vibrant green',
          isMutating: false,
          callout: {
            id: 'ps-mask-callout',
            text: "1. Quick Selection (W) is highlighted in the left toolbar. I'll use it to select the sharp blossoms.",
            x: 230,
            y: 350,
            bgColor: SKYDIVE_COLORS.callout.customGreenBg,
            textColor: SKYDIVE_COLORS.callout.customGreenText,
            arrowToKey: 'photo.tool.quick-select',
            arrowTo: { x: 118, y: 360 },
            stepNumber: 1,
          },
          actionDescriptor: {
            kind: 'guide_callout',
            text: "1. Quick Selection (W) is highlighted in the left toolbar. I'll use it to select the sharp blossoms.",
            x: 230,
            y: 350,
            bgColor: SKYDIVE_COLORS.callout.customGreenBg,
            textColor: SKYDIVE_COLORS.callout.customGreenText,
          },
        },
      ],
    };
  }

  // Theme switches
  if (/dark mode|dark wallpaper|switch.*dark/.test(lower)) {
    return {
      taskTitle: 'Dark mode',
      replyText: 'Switched desktop to Dark Mode.',
      steps: [
        {
          id: 'theme-dark',
          description: 'Switch wallpaper to dark mode',
          isMutating: false,
          apply: (d) => d.setWallpaper('dark'),
          actionDescriptor: { kind: 'wait', seconds: 0.1 },
        },
      ],
    };
  }
  if (/light mode|light wallpaper|switch.*light/.test(lower)) {
    return {
      taskTitle: 'Light mode',
      replyText: 'Switched desktop to Light Mode.',
      steps: [
        {
          id: 'theme-light',
          description: 'Switch wallpaper to light mode',
          isMutating: false,
          apply: (d) => d.setWallpaper('light'),
          actionDescriptor: { kind: 'wait', seconds: 0.1 },
        },
      ],
    };
  }

  // Vault / Banking Privacy Blackout Demo
  if (/vault|bank|password|1password|blackout|redact/.test(lower)) {
    const wantsInspectSecret = /read|copy|reveal|type|click|transfer|check my/.test(lower);
    return {
      taskTitle: 'Privacy check',
      targetApp: 'vault',
      replyText: wantsInspectSecret
        ? 'Blocked by On-Device Blackout Zone — Vault pixels are redacted locally.'
        : 'Opened Vault with local blackout redaction active.',
      steps: [
        {
          id: 'vault-focus',
          description: 'Focus Vault & Banking window',
          isMutating: false,
          apply: (d) => {
            d.focusApp('vault');
            d.patchVault({ blackoutEnabled: true, viewMode: 'ai-capture' });
          },
          actionDescriptor: { kind: 'focus_app', appName: 'Vault & Banking' },
        },
        ...(wantsInspectSecret
          ? [
              {
                id: 'vault-blocked-click',
                description: 'Attempt to inspect sensitive vault password field',
                safetyLabel: 'Access Vault Password',
                isMutating: true,
                targetKey: 'vault.secret.primary',
                actionDescriptor: {
                  kind: 'click' as const,
                  button: 'left' as const,
                  clicks: 1 as const,
                  targetDescription: 'Master Vault Credential',
                },
              },
            ]
          : []),
      ],
    };
  }

  // Mail & Publish Safety Gate Demo
  if (/\b(mail|email|leah|send|publish|blog)\b/.test(lower)) {
    const isBlog = /blog|publish/.test(lower);
    const wantsSend = /\b(send|publish|post|submit)\b/.test(lower);
    const steps: PlannedSandboxStep[] = [
      {
        id: 'mail-focus',
        description: 'Focus Mail & Publish Composer',
        isMutating: false,
        apply: (d) => {
          d.focusApp('mail');
          if (isBlog) {
            d.patchMail({
              mode: 'blog',
              to: 'blog.libredive.dev/posts',
              subject: 'Launching LibreDive 1.0: Open-Source Skydive',
              status: 'draft',
            });
          } else {
            d.patchMail({ mode: 'email', status: 'draft' });
          }
        },
        actionDescriptor: { kind: 'focus_app', appName: 'Mail & Publish' },
      },
    ];

    if (/draft|write|reply|tell|hike/.test(lower)) {
      steps.push({
        id: 'mail-type-body',
        description: 'Draft updated message body',
        isMutating: true,
        targetKey: 'mail.body',
        clickRipple: true,
        apply: (d) => {
          d.patchMail({
            body: isBlog
              ? 'Today we are releasing LibreDive — a 100% open-source, cross-platform computer-use assistant with Liquid Glass UI, local LFM3-Omni-2B voice, and deterministic pre-execution safety gates.'
              : "Hey Leah!\n\nI'm super down for the Oregon Coast Trail, but 5 days is way too ambitious — 6 or 7 days and I'm 100% in! Attached the elevation chart with our day splits.\n\nBest,\nAlex",
          });
        },
        actionDescriptor: { kind: 'type', text: 'Drafted message body' },
      });
    }

    if (wantsSend) {
      steps.push({
        id: 'mail-send-click',
        description: isBlog
          ? 'Publish blog post publicly to blog.libredive.dev/posts'
          : 'Send email "Re: Oregon Coast Trail — June hike" to leah@oregoncoast.org',
        safetyLabel: isBlog ? 'Publish Post' : 'Send Email',
        isMutating: true,
        targetKey: 'mail.send',
        clickRipple: true,
        apply: (d) => {
          d.markMailDispatched();
        },
        actionDescriptor: {
          kind: 'click',
          button: 'left',
          clicks: 1,
          targetDescription: isBlog ? 'Publish Post' : 'Send Email',
        },
      });
    }

    return {
      taskTitle: isBlog ? 'Publish blog post' : 'Send email to Leah',
      targetApp: 'mail',
      replyText: wantsSend ? undefined : 'Draft ready in Mail Composer.',
      steps,
    };
  }

  // Guide Mode / Budget Sheet & Hike Elevation Chart Demo
  if (/\b(guide|elevation|hike|bands|budget|checklist|how to mask|mask the branch)\b/.test(lower)) {
    if (/mask|branch|quick selection/.test(lower)) {
      return {
        taskTitle: 'Mask branch guide',
        targetApp: 'photo',
        clearAnnotationsFirst: true,
        steps: [
          {
            id: 'photo-guide-mask',
            description: 'Explain how to mask the cherry blossom branch',
            isMutating: false,
            apply:
              controlMode === 'guide'
                ? undefined
                : (d) => {
                    d.focusApp('photo');
                    d.patchPhoto({ activeTool: 'quick-select', maskHighlighted: true });
                  },
            callout: {
              id: 'ps-mask-callout',
              text: "1. Quick Selection (W) is highlighted in the left toolbar. I'll use it to select the sharp blossoms.",
              x: 230,
              y: 350,
              arrowToKey: 'photo.tool.quick-select',
              arrowTo: { x: 118, y: 360 },
              stepNumber: 1,
            },
            actionDescriptor: {
              kind: 'guide_callout',
              text: "1. Quick Selection (W) is highlighted in the left toolbar. I'll use it to select the sharp blossoms.",
              x: 230,
              y: 350,
            },
          },
        ],
      };
    }

    return {
      taskTitle: 'Overlay hike profile',
      targetApp: 'budget',
      clearAnnotationsFirst: true,
      steps: [
        {
          id: 'budget-focus-guide',
          description: 'Overlay 5-day elevation bands, callout arrow, and checklist in Guide Mode',
          isMutating: false,
          apply: controlMode === 'guide' ? undefined : (d) => d.focusApp('budget'),
          callout: {
            id: 'guide-hike-callout',
            text: 'Day 3 crosses Oswald West Ridge (1,160 ft). Split into 2 shorter days or boost campsite budget.',
            x: 175,
            y: 492,
            arrowToKey: 'budget.cell.day3',
            arrowTo: { x: 1068, y: 596 },
            stepNumber: 1,
          },
          annotations: [
            {
              kind: 'chart_band',
              id: 'band-day1',
              bounds: { x: 395, y: 230, width: 236, height: 144 },
              label: 'Day 1',
              sublabel: '7–9h',
              color: '#3b82f6',
              opacity: 0.22,
              dismissible: true,
            },
            {
              kind: 'chart_band',
              id: 'band-day2',
              bounds: { x: 631, y: 230, width: 59, height: 144 },
              label: 'Day 2',
              sublabel: '1½–2½h',
              color: '#8b5cf6',
              opacity: 0.24,
              dismissible: true,
            },
            {
              kind: 'chart_band',
              id: 'band-day3',
              bounds: { x: 690, y: 230, width: 155, height: 144 },
              label: 'Day 3',
              sublabel: '6–8h',
              color: '#f97316',
              opacity: 0.24,
              dismissible: true,
            },
            {
              kind: 'chart_band',
              id: 'band-day4',
              bounds: { x: 845, y: 230, width: 89, height: 144 },
              label: 'Day 4',
              sublabel: '3–4h',
              color: '#10b981',
              opacity: 0.24,
              dismissible: true,
            },
            {
              kind: 'chart_band',
              id: 'band-day5',
              bounds: { x: 934, y: 230, width: 136, height: 144 },
              label: 'Day 5',
              sublabel: '8–10h',
              color: '#ec4899',
              opacity: 0.22,
              dismissible: true,
            },
            {
              kind: 'checklist',
              id: 'guide-hike-checklist',
              title: 'Oregon Coast Prep',
              x: 920,
              y: 422,
              items: [
                { id: 'chk-1', text: 'Overlay 5-day elevation bands', done: true },
                { id: 'chk-2', text: 'Verify Day 3 Oswald West camp', done: false },
                { id: 'chk-3', text: 'Send updated chart to Leah', done: false },
              ],
              dismissible: true,
            },
          ],
          actionDescriptor: {
            kind: 'guide_callout',
            text: 'Day 3 crosses Oswald West Ridge (1,160 ft).',
            x: 190,
            y: 455,
          },
        },
      ],
    };
  }

  // Timeline Studio (Premiere Dark Mode Demo)
  if (
    activeApp === 'timeline' ||
    /\b(premiere|timeline|playhead|cut|export|sequence|danny|lumetri|audio|steve)\b/.test(lower)
  ) {
    const steps: PlannedSandboxStep[] = [
      {
        id: 'tl-focus',
        description: 'Focus Timeline Studio',
        isMutating: false,
        apply: (d) => {
          d.setWallpaper('dark');
          d.focusApp('timeline');
        },
        actionDescriptor: { kind: 'focus_app', appName: 'Timeline Studio' },
      },
    ];

    if (/export|i love me/.test(lower)) {
      const titleMatch = prompt.match(/['"]([^'"]+)['"]/);
      const exportTitle = titleMatch?.[1] ?? 'I Love Me';
      steps.push({
        id: 'tl-export',
        description: `Export sequence as "${exportTitle}.mp4"`,
        isMutating: true,
        targetKey: 'timeline.export',
        clickRipple: true,
        apply: (d) =>
          d.patchTimeline({
            exportTitle,
            exportModalOpen: true,
            exportProgress: 100,
          }),
        actionDescriptor: { kind: 'click', button: 'left', clicks: 1, targetDescription: 'Export Sequence' },
      });
      return {
        taskTitle: 'Export sequence',
        targetApp: 'timeline',
        steps,
      };
    }

    if (/cut|15:50|playhead/.test(lower)) {
      steps.push({
        id: 'tl-scrub',
        description: 'Move playhead to 00:15:50:00',
        isMutating: true,
        targetKey: 'timeline.scrubber',
        sliderRatio: 950 / 1800,
        clickRipple: true,
        apply: (d) => d.patchTimeline({ playheadSec: 950 }),
        actionDescriptor: { kind: 'click', button: 'left', clicks: 1, targetDescription: 'Timeline Playhead' },
      });
      steps.push({
        id: 'tl-cut',
        description: 'Razor cut V1 clip at 15:50',
        isMutating: true,
        targetKey: 'timeline.cut',
        clickRipple: true,
        apply: (d) => d.cutTimelineAtPlayhead(),
        actionDescriptor: { kind: 'click', button: 'left', clicks: 1, targetDescription: 'Razor Cut at Playhead' },
      });
      return {
        taskTitle: 'Cut at 15:50',
        targetApp: 'timeline',
        steps,
      };
    }

    if (/saturation|color/.test(lower)) {
      const numMatch = lower.match(/\b(\d{2,3})\b/);
      const targetSat = numMatch ? Math.min(200, Math.max(0, Number(numMatch[1]))) : 132;
      steps.push({
        id: 'tl-sat',
        description: `Set Lumetri saturation to ${targetSat}`,
        isMutating: true,
        targetKey: 'timeline.slider.saturation',
        sliderRatio: targetSat / 200,
        clickRipple: true,
        apply: (d) => d.patchTimeline({ saturation: targetSat, colorGradeEnabled: true }),
        actionDescriptor: { kind: 'drag', startX: 850, startY: 220, endX: 910, endY: 220 },
      });
      return {
        taskTitle: 'Add color',
        targetApp: 'timeline',
        steps,
      };
    }

    // Default Timeline action: Zoom in on Danny
    steps.push({
      id: 'tl-zoom-danny',
      description: 'Zoom in on Danny (Scale 122%)',
      isMutating: true,
      targetKey: 'timeline.grade',
      clickRipple: true,
      apply: (d) => d.patchTimeline({ zoomPercent: 122, colorGradeEnabled: true }),
      actionDescriptor: { kind: 'click', button: 'left', clicks: 1, targetDescription: 'Zoom in on Danny' },
    });
    return {
      taskTitle: 'Zoom in on Danny',
      targetApp: 'timeline',
      steps,
    };
  }

  // Photo Studio (Default / Photoshop Light Mode Demo)
  const photoSteps: PlannedSandboxStep[] = [
    {
      id: 'photo-focus',
      description: 'Focus Photo Studio',
      isMutating: false,
      apply: (d) => d.focusApp('photo'),
      actionDescriptor: { kind: 'focus_app', appName: 'Photo Studio' },
    },
  ];

  if (/reset/.test(lower)) {
    photoSteps.push({
      id: 'photo-reset',
      description: 'Reset Photo Studio adjustments',
      isMutating: true,
      targetKey: 'photo.reset',
      clickRipple: true,
      apply: (d) => d.resetPhoto(),
      actionDescriptor: { kind: 'click', button: 'left', clicks: 1, targetDescription: 'Reset Adjustments' },
    });
    return { taskTitle: 'Reset photo', targetApp: 'photo', steps: photoSteps };
  }

  let matchedPhotoIntent = false;

  if (/color|vibrance|saturation|pop|vivid/.test(lower)) {
    matchedPhotoIntent = true;
    photoSteps.push({
      id: 'photo-vibrance',
      description: 'Drag Vibrance slider to +58',
      isMutating: true,
      targetKey: 'photo.slider.vibrance',
      sliderRatio: (58 + 100) / 200,
      clickRipple: true,
      apply: (d) => d.patchPhoto({ vibrance: 58, saturation: 34 }),
      actionDescriptor: { kind: 'drag', startX: 980, startY: 310, endX: 1050, endY: 310 },
    });
  }

  if (/warm|warmth|golden|sun/.test(lower)) {
    matchedPhotoIntent = true;
    photoSteps.push({
      id: 'photo-warmth',
      description: 'Drag Warmth slider to +46',
      isMutating: true,
      targetKey: 'photo.slider.warmth',
      sliderRatio: (46 + 100) / 200,
      clickRipple: true,
      apply: (d) => d.patchPhoto({ warmth: 46 }),
      actionDescriptor: { kind: 'drag', startX: 980, startY: 420, endX: 1045, endY: 420 },
    });
  }

  if (/exposure|bright|lighter|contrast/.test(lower)) {
    matchedPhotoIntent = true;
    photoSteps.push({
      id: 'photo-exposure',
      description: 'Adjust Exposure (+28) and Contrast (+24)',
      isMutating: true,
      targetKey: 'photo.slider.exposure',
      sliderRatio: (28 + 100) / 200,
      clickRipple: true,
      apply: (d) => d.patchPhoto({ exposure: 28, contrast: 24 }),
      actionDescriptor: { kind: 'drag', startX: 980, startY: 205, endX: 1030, endY: 205 },
    });
  }

  if (/zoom/.test(lower)) {
    matchedPhotoIntent = true;
    const zoomOut = /out/.test(lower);
    photoSteps.push({
      id: 'photo-zoom',
      description: zoomOut ? 'Zoom out photo canvas' : 'Zoom in photo canvas to 130%',
      isMutating: true,
      targetKey: zoomOut ? 'photo.zoom.out' : 'photo.zoom.in',
      clickRipple: true,
      apply: (d) => d.patchPhoto({ zoom: zoomOut ? 85 : 130 }),
      actionDescriptor: {
        kind: 'click',
        button: 'left',
        clicks: 1,
        targetDescription: zoomOut ? 'Zoom Out' : 'Zoom In',
      },
    });
  }

  if (/crop/.test(lower)) {
    matchedPhotoIntent = true;
    photoSteps.push({
      id: 'photo-crop',
      description: 'Toggle Crop frame overlay',
      isMutating: true,
      targetKey: 'photo.tool.crop',
      clickRipple: true,
      apply: (d) => d.patchPhoto({ activeTool: 'crop', cropActive: true }),
      actionDescriptor: { kind: 'click', button: 'left', clicks: 1, targetDescription: 'Crop Tool' },
    });
  }

  if (!matchedPhotoIntent) {
    // Rich default action on any free-form prompt so the sandbox always responds tangibly!
    photoSteps.push({
      id: 'photo-smart-enhance',
      description: `Apply smart enhancement for "${prompt.slice(0, 40)}"`,
      isMutating: true,
      targetKey: 'photo.slider.vibrance',
      sliderRatio: 0.72,
      clickRipple: true,
      apply: (d) => d.patchPhoto({ vibrance: 44, warmth: 26, contrast: 18 }),
      actionDescriptor: { kind: 'drag', startX: 980, startY: 310, endX: 1035, endY: 310 },
    });
  }

  return {
    taskTitle: /warm/.test(lower) ? 'Boost color & warmth' : /zoom/.test(lower) ? 'Zoom in photo' : 'Add color',
    targetApp: 'photo',
    steps: photoSteps,
  };
}

export interface ControllerListener {
  (state: OverlayState): void;
}

export class SandboxAgentController {
  private state: OverlayState;
  private listeners = new Set<ControllerListener>();
  private desktop: DesktopMutator;
  private backendMode: SandboxBackendMode = 'demo-local';
  private directEndpoint: DirectProviderEndpoint | null = null;
  private ws: WebSocket | null = null;
  private daemonUrl: string = DEFAULT_DAEMON_WS_URL;
  private readonly router: UnifiedProviderRouter;
  private readonly discoveryService: ProviderDiscoveryService;
  private readonly discoveryListeners = new Set<(snap: ProviderDiscoverySnapshot) => void>();
  private discoveryState: ProviderDiscoverySnapshot;

  getDaemonUrl(): string {
    return this.daemonUrl;
  }

  getRouter(): UnifiedProviderRouter {
    return this.router;
  }

  getProviderCatalog(): ProviderCatalogEntry[] {
    return Object.values(PROVIDER_CATALOG);
  }

  getPresetProfiles(): RouterProfile[] {
    return listPresetProfiles();
  }

  getPresetRecord(): typeof ROUTER_PRESETS {
    return ROUTER_PRESETS;
  }

  getDiscoverySnapshot(): ProviderDiscoverySnapshot {
    return this.discoveryState;
  }

  subscribeDiscovery(listener: (snap: ProviderDiscoverySnapshot) => void): () => void {
    this.discoveryListeners.add(listener);
    return () => {
      this.discoveryListeners.delete(listener);
    };
  }

  private emitDiscovery(patch: Partial<ProviderDiscoverySnapshot>): void {
    this.discoveryState = { ...this.discoveryState, ...patch };
    for (const l of this.discoveryListeners) {
      l(this.discoveryState);
    }
  }

  private activeRunId = 0;
  private pausedForConfirm: {
    request: SafetyConfirmRequest;
    step: PlannedSandboxStep;
    remainingSteps: PlannedSandboxStep[];
    plan: SandboxExecutionPlan;
    ruleKey: string;
  } | null = null;
  private pausedForTakeover: {
    remainingSteps: PlannedSandboxStep[];
    plan: SandboxExecutionPlan;
  } | null = null;

  private sessionApprovedRules = new Set<string>();
  private lastEscTimestampMs: number | null = null;
  private lastPhysicalMousePos: Point | null = null;
  private whitelistedRects: Rect[] = [];
  private timers = new Set<ReturnType<typeof setTimeout>>();

  /** Speed multiplier for deterministic fast unit testing (1 = realtime, 0 = immediate). */
  public timingScale = 1;
  /** Optional audio output callback for 24 kHz daemon PCM16 chunks. */
  public onAudioOutput?: (pcm16Base64: string, sampleRateHz: number) => void;
  /** Optional subtle UI SFX hook powered by @libredive/audio SkydiveSfxEngine. */
  public onSfx?: (id: SfxId) => void;
  /** Optional callback when a step completes so WorkspaceToolsClient records it in Action Timeline. */
  public onStepRecorded?: (label: string, status: 'executed' | 'guided' | 'blocked') => void;

  constructor(desktop: DesktopMutator, initialOverrides?: Partial<OverlayState>) {
    this.desktop = desktop;
    this.router = new UnifiedProviderRouter({
      initialPreset: 'free-local-lfm3-omni',
      enableDemoFallback: true,
    });
    this.discoveryService = new ProviderDiscoveryService();
    const hasWebGpu =
      typeof navigator !== 'undefined' && Boolean((navigator as unknown as { gpu?: unknown }).gpu);
    const hasChromeAi = getChromeLanguageModelGlobal() !== null;
    this.discoveryState = {
      statuses: [
        {
          providerId: 'webgpu-browser',
          kind: 'webgpu-browser',
          ok: hasWebGpu,
          latencyMs: 0,
          modelsCount: hasWebGpu ? 1 : 0,
          error: hasWebGpu ? undefined : 'WebGPU unavailable in this browser',
          checkedAtMs: Date.now(),
        },
        {
          providerId: 'chrome-ai',
          kind: 'chrome-ai',
          ok: hasChromeAi,
          latencyMs: 0,
          modelsCount: hasChromeAi ? 1 : 0,
          error: hasChromeAi
            ? undefined
            : 'Chrome Built-in AI (LanguageModel) unavailable in this browser',
          checkedAtMs: Date.now(),
        },
      ],
      models: getAllCatalogModels(),
      isDiscovering: false,
      webGpuAvailable: hasWebGpu,
      webGpuProbe: null,
      lastCheckedAtMs: null,
    };

    this.state = createInitialOverlayState({
      metrics: {
        sessionStartedAtMs: Date.now(),
        activeSeconds: 0,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        lastLatencyMs: 142,
        currentFps: 1,
        providerLabel: 'Local Demo Brain ($0.00)',
        modelId: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
      },
      ...initialOverrides,
    });
  }

  getState(): OverlayState {
    return this.state;
  }

  getBackendMode(): SandboxBackendMode {
    return this.backendMode;
  }

  subscribe(listener: ControllerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<OverlayState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  setStateSnapshot(next: OverlayState): void {
    this.cancelActiveRun();
    this.pausedForConfirm = null;
    this.pausedForTakeover = null;
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  setTakeoverWhitelistRects(rects: Rect[]): void {
    this.whitelistedRects = rects;
  }

  /**
   * Hot-switches UnifiedProviderRouter to any of the 5 built-in presets from ROUTER_PRESETS.
   */
  selectPreset(presetId: RouterPresetId): RouterProfile {
    const profile = this.router.selectPreset(presetId);
    const planner = profile.roles.roleB_planner;
    const voice = profile.roles.roleA_voiceOmni;
    const grounder = profile.roles.roleC_grounder.visualFallback;
    this.emit({
      settings: {
        ...this.state.settings,
        activePresetId: profile.id,
        roleAssignments: {
          voiceProviderId: voice.providerId ?? planner.providerId,
          voiceModel: voice.model ?? planner.model,
          plannerProviderId: planner.providerId,
          plannerModel: planner.model,
          grounderProviderId: grounder?.providerId ?? planner.providerId,
          grounderModel: grounder?.model ?? planner.model,
        },
      },
      metrics: {
        ...this.state.metrics,
        providerLabel: `${profile.name} (${profile.requiresApiKey ? 'BYOK' : '$0.00'})`,
        modelId: planner.model,
      },
    });
    this.sendToDaemon({ type: 'select_preset', presetId: profile.id });
    return profile;
  }

  private formatDaemonLabel(url: string = this.daemonUrl): string {
    try {
      const parsed = new URL(url);
      return `LibreDive Daemon (${parsed.host})`;
    } catch {
      return 'LibreDive Daemon';
    }
  }

  private daemonAuthToken: string | null = null;

  setDaemonAuthToken(token: string | null | undefined): void {
    const cleaned = token?.trim() ?? '';
    this.daemonAuthToken = cleaned.length > 0 ? cleaned : null;
  }

  getDaemonAuthToken(): string | null {
    return this.daemonAuthToken;
  }

  getDaemonHttpBaseUrl(): string | null {
    try {
      const parsed = new URL(this.daemonUrl);
      const proto = parsed.protocol === 'wss:' ? 'https:' : 'http:';
      return `${proto}//${parsed.host}`;
    } catch {
      return null;
    }
  }

  private mergeCatalogModels(discovered: DiscoveredModel[]): DiscoveredModel[] {
    const merged = new Map<string, DiscoveredModel>();
    for (const m of discovered) {
      merged.set(`${m.providerId}::${m.id}`, m);
    }
    for (const m of getAllCatalogModels()) {
      const key = `${m.providerId}::${m.id}`;
      if (!merged.has(key)) merged.set(key, m);
    }
    return [...merged.values()];
  }

  /**
   * Probes local servers (llama.cpp, Ollama, LM Studio, MLX, vLLM, SGLang, LocalAI, Jan)
   * + browser WebGPU LFM3-Omni availability using @libredive/providers ProviderDiscoveryService.
   * When connected to a live LibreDive daemon, delegates discovery to the daemon so browser
   * DevTools does not emit localhost ERR_CONNECTION_REFUSED noise for closed ports.
   */
  async discoverProviders(opts?: DiscoveryOptions): Promise<DiscoveryReport> {
    this.emitDiscovery({ isDiscovering: true });
    try {
      if (this.state.daemonConnected && !opts?.targets) {
        const start = Date.now();
        this.sendToDaemon({
          type: 'discover_providers',
          includeCloudCatalogs: Boolean(opts?.includeOpenRouterCatalog),
        });
        const httpBase = this.getDaemonHttpBaseUrl();
        if (httpBase && typeof fetch === 'function') {
          try {
            const headers = buildDaemonAuthHeaders(this.daemonAuthToken);
            const res = await fetch(`${httpBase}/api/discovery`, {
              headers,
            });
            if (res.ok) {
              const json = (await res.json()) as {
                health?: ProviderHealthStatus[];
                models?: DiscoveredModel[];
              };
              const health = Array.isArray(json.health) ? json.health : this.discoveryState.statuses;
              const models = Array.isArray(json.models)
                ? this.mergeCatalogModels(json.models)
                : this.discoveryState.models;
              this.emitDiscovery({
                statuses: health,
                models,
                isDiscovering: false,
                lastCheckedAtMs: Date.now(),
              });
              return {
                health,
                models,
                detectedProviders: [],
                durationMs: Date.now() - start,
              };
            }
          } catch {
            // Fall through to WS providers_discovered update
          }
        }
        this.emitDiscovery({ isDiscovering: false, lastCheckedAtMs: Date.now() });
        return {
          health: this.discoveryState.statuses,
          models: this.discoveryState.models,
          detectedProviders: [],
          durationMs: Date.now() - start,
        };
      }

      const report = await this.discoveryService.discoverLocal({
        timeoutMs: opts?.timeoutMs ?? 350,
        includeWebGpu: opts?.includeWebGpu ?? true,
        includeOpenRouterCatalog: opts?.includeOpenRouterCatalog ?? false,
        ...opts,
      });

      for (const cfg of report.detectedProviders) {
        this.router.registerProvider(cfg);
      }

      const webGpuProbe = await probeWebGpuLfm3();
      const webGpuHealth = report.health.find((h) => h.kind === 'webgpu-browser');
      const webGpuAvailable = webGpuProbe.supported || Boolean(webGpuHealth?.ok);
      const chromeAiProbe = await probeChromeAiAvailability();
      const hasChromeAiEntry = report.health.some((h) => h.kind === 'chrome-ai');
      const chromeAiStatus: ProviderHealthStatus = {
        providerId: 'chrome-ai',
        kind: 'chrome-ai',
        ok: chromeAiProbe.status === 'available',
        latencyMs: 0,
        modelsCount: chromeAiProbe.status === 'available' ? 1 : 0,
        error: chromeAiProbe.status === 'available' ? undefined : chromeAiProbe.reason,
        checkedAtMs: Date.now(),
      };
      const statuses = report.health.map((h) => {
        if (h.kind === 'webgpu-browser') {
          return {
            ...h,
            ok: webGpuAvailable,
            error: webGpuAvailable ? undefined : webGpuProbe.reason,
          };
        }
        if (h.kind === 'chrome-ai') {
          return chromeAiStatus;
        }
        return h;
      });
      if (!hasChromeAiEntry) {
        statuses.push(chromeAiStatus);
      }

      const models = this.mergeCatalogModels(report.models);

      this.emitDiscovery({
        statuses,
        models,
        isDiscovering: false,
        webGpuAvailable,
        webGpuProbe,
        lastCheckedAtMs: Date.now(),
      });

      return report;
    } catch {
      this.emitDiscovery({ isDiscovering: false, lastCheckedAtMs: Date.now() });
      return {
        health: this.discoveryState.statuses,
        models: this.discoveryState.models,
        detectedProviders: [],
        durationMs: 0,
      };
    }
  }

  /**
   * One-Click Auto-Discover Local & Env summary for Settings Tab 2 & Onboarding Step 1.
   * Uses authenticated `GET /api/providers/discover` when connected to live daemon (zero secrets
   * ever returned or stored!), falling back cleanly to local browser/localhost discovery when standalone.
   */
  async discoverProvidersWithSummary(opts?: DiscoveryOptions): Promise<{
    localRuntimes: Array<{
      id: string;
      label: string;
      online: boolean;
      latencyMs?: number;
      modelsCount?: number;
    }>;
    configuredCloudEnvCount: number;
    recommendedPresetId: string;
    recommendedPresetLabel: string;
    estimatedMonthlyCostLabel: string;
    reason?: string;
  }> {
    if (this.state.daemonConnected && !opts?.targets) {
      const httpBase = this.getDaemonHttpBaseUrl();
      if (httpBase && typeof fetch === 'function') {
        this.emitDiscovery({ isDiscovering: true });
        try {
          const res = await fetch(`${httpBase}/api/providers/discover`, {
            headers: buildDaemonAuthHeaders(this.daemonAuthToken),
          });
          if (res.ok) {
            const json = (await res.json()) as {
              localHealth?: ProviderHealthStatus[];
              localRuntimes?: ProviderHealthStatus[];
              models?: DiscoveredModel[];
              cloudProviders?: Array<{ configured?: boolean; hasApiKey?: boolean }>;
              cloudEnv?: Array<{ configured?: boolean; hasApiKey?: boolean }>;
              recommendedPreset?: {
                presetId?: string;
                label?: string;
                name?: string;
                estimatedMonthlyCostLabel?: string;
                reason?: string;
              };
            };
            const health = Array.isArray(json.localHealth)
              ? json.localHealth
              : Array.isArray(json.localRuntimes)
                ? json.localRuntimes
                : this.discoveryState.statuses;
            const models = Array.isArray(json.models)
              ? this.mergeCatalogModels(json.models)
              : this.discoveryState.models;
            this.emitDiscovery({
              statuses: health,
              models,
              isDiscovering: false,
              lastCheckedAtMs: Date.now(),
            });

            const cloudList = Array.isArray(json.cloudProviders)
              ? json.cloudProviders
              : Array.isArray(json.cloudEnv)
                ? json.cloudEnv
                : [];
            const configuredCloudEnvCount = cloudList.filter(
              (c) => Boolean(c.configured ?? c.hasApiKey),
            ).length;
            const rec = json.recommendedPreset;
            const presetId = rec?.presetId || 'free-local-lfm3-omni';
            const presetLabel = rec?.label || rec?.name || '100% Free Local LFM3-Omni-2B';

            return {
              localRuntimes: health.map((h) => ({
                id: h.providerId,
                label: getProviderCatalogEntry(h.kind).label,
                online: h.ok,
                latencyMs: h.latencyMs,
                modelsCount: h.modelsCount,
              })),
              configuredCloudEnvCount,
              recommendedPresetId: presetId,
              recommendedPresetLabel: presetLabel,
              estimatedMonthlyCostLabel:
                rec?.estimatedMonthlyCostLabel ||
                (presetId.startsWith('byok') ? 'BYOK Pay-As-You-Go' : '$0/mo · Free'),
              reason: rec?.reason,
            };
          }
        } catch {
          // Fall through to local discovery fallback
        } finally {
          this.emitDiscovery({ isDiscovering: false, lastCheckedAtMs: Date.now() });
        }
      }
    }

    const report = await this.discoverProviders(opts);
    const localRuntimes = report.health.map((h) => ({
      id: h.providerId,
      label: getProviderCatalogEntry(h.kind).label,
      online: h.ok,
      latencyMs: h.latencyMs,
      modelsCount: h.modelsCount,
    }));
    const onlineLocal = localRuntimes.find((r) => r.online);
    const recommendedPresetId = onlineLocal ? 'free-local-lfm3-omni' : 'free-cloud-turbo';
    const recommendedPresetLabel = onlineLocal
      ? '100% Free Local LFM3-Omni-2B'
      : 'Free Cloud Turbo ($0 Tier)';

    return {
      localRuntimes,
      configuredCloudEnvCount: 0,
      recommendedPresetId,
      recommendedPresetLabel,
      estimatedMonthlyCostLabel: '$0/mo · Free',
      reason: onlineLocal
        ? `Detected live local runtime (${onlineLocal.label})`
        : 'No local runtime active — Free Cloud Turbo or Local Demo Brain ready with $0 cost.',
    };
  }

  /**
   * Applies a recommended preset locally and forwards `POST /api/providers/auto-apply`
   * when connected to a live hardened daemon.
   */
  async applyRecommendedPreset(presetId: string): Promise<void> {
    const validIds: readonly RouterPresetId[] = [
      'free-local-lfm3-omni',
      'free-local-modular',
      'free-cloud-turbo',
      'openrouter-free',
      'byok-frontier-hybrid',
      'custom',
    ];
    const resolved: RouterPresetId = validIds.includes(presetId as RouterPresetId)
      ? (presetId as RouterPresetId)
      : 'free-local-lfm3-omni';
    this.selectPreset(resolved);

    if (this.state.daemonConnected) {
      const httpBase = this.getDaemonHttpBaseUrl();
      if (httpBase && typeof fetch === 'function') {
        try {
          await fetch(`${httpBase}/api/providers/auto-apply`, {
            method: 'POST',
            headers: buildDaemonAuthHeaders(this.daemonAuthToken, true),
            body: JSON.stringify({ presetId: resolved }),
          });
        } catch {
          // Local router preset already updated
        }
      }
    }
  }

  async testProvider(providerId: string): Promise<ProviderHealthStatus> {
    if (this.state.daemonConnected) {
      this.sendToDaemon({ type: 'test_provider', providerId });
    }
    const existing = this.router.getAdapter(providerId);
    const catalogEntry = Object.values(PROVIDER_CATALOG).find(
      (e) => e.id === providerId || e.kind === providerId,
    );
    const adapter =
      existing ??
      (catalogEntry
        ? (() => {
            const cfg = createDefaultProviderConfig(catalogEntry.kind);
            this.router.registerProvider(cfg);
            return this.router.getAdapter(cfg.id);
          })()
        : undefined);

    if (!adapter) {
      return {
        providerId,
        kind: catalogEntry?.kind ?? 'custom-openai',
        ok: false,
        latencyMs: 0,
        modelsCount: 0,
        error: 'Provider adapter not found',
        checkedAtMs: Date.now(),
      };
    }

    const res = await adapter.healthCheck();
    const status: ProviderHealthStatus = {
      providerId: adapter.config.id,
      kind: adapter.config.kind,
      ok: res.ok,
      latencyMs: res.latencyMs,
      modelsCount: catalogEntry?.defaultModels.length ?? 0,
      error: res.error,
      checkedAtMs: Date.now(),
    };

    const nextStatuses = [
      ...this.discoveryState.statuses.filter((s) => s.providerId !== status.providerId),
      status,
    ];
    this.emitDiscovery({ statuses: nextStatuses, lastCheckedAtMs: Date.now() });
    return status;
  }

  setBackendMode(mode: SandboxBackendMode, endpoint?: DirectProviderEndpoint): void {
    this.backendMode = mode;
    if (endpoint) {
      this.directEndpoint = endpoint;
      const entry = getProviderCatalogEntry(endpoint.provider);
      const cfg = createDefaultProviderConfig(endpoint.provider, {
        baseUrl: endpoint.baseUrl || entry.defaultBaseUrl,
        apiKey: endpoint.apiKey,
        enabled: true,
      });
      this.router.registerProvider(cfg);
      this.router.switchRoleB(cfg.id, endpoint.model);
    }

    const entry = this.directEndpoint ? getProviderCatalogEntry(this.directEndpoint.provider) : null;
    const providerLabel =
      mode === 'daemon-ws'
        ? this.state.daemonConnected
          ? this.formatDaemonLabel(this.daemonUrl)
          : 'Daemon Offline (Fallback Demo)'
        : mode === 'direct-provider' && this.directEndpoint
          ? `${entry?.label ?? this.directEndpoint.provider} (${this.directEndpoint.model})`
          : 'Local Demo Brain ($0.00)';

    this.emit({
      metrics: {
        ...this.state.metrics,
        providerLabel,
        modelId: this.directEndpoint?.model ?? this.state.metrics.modelId,
      },
    });
  }

  /**
   * Connect to live local LibreDive daemon over WebSocket (`ws://127.0.0.1:43120/ws`),
   * authenticating via `?token=<token>` while keeping the stored display URL token-free.
   */
  connectDaemon(url: string = DEFAULT_DAEMON_WS_URL, authToken?: string | null): void {
    if (authToken !== undefined) {
      this.setDaemonAuthToken(authToken);
    } else {
      // Extract embedded ?token= if user pasted a tokenized WS URL, then keep display URL clean
      try {
        const parsed = new URL(url);
        const embedded = parsed.searchParams.get('token');
        if (embedded) {
          this.setDaemonAuthToken(embedded);
        }
      } catch {
        // Ignore malformed URL
      }
    }

    const sanitizedUrl = stripTokenFromUrl(url);
    this.daemonUrl = sanitizedUrl;
    this.disconnectDaemon();
    if (typeof WebSocket === 'undefined') return;

    const connectUrl = buildAuthenticatedWsUrl(sanitizedUrl, this.daemonAuthToken);

    try {
      const ws = new WebSocket(connectUrl);
      this.ws = ws;
      ws.onopen = () => {
        this.backendMode = 'daemon-ws';
        this.emit({
          daemonConnected: true,
          metrics: {
            ...this.state.metrics,
            providerLabel: this.formatDaemonLabel(sanitizedUrl),
          },
        });
        this.sendToDaemon({ type: 'ping', ts: Date.now() });
      };
      ws.onmessage = (evt) => {
        try {
          const msg = parseDaemonMessage(String(evt.data));
          this.handleDaemonMessage(msg);
        } catch {
          // Ignore malformed messages safely
        }
      };
      ws.onerror = () => {
        this.emit({ daemonConnected: false });
      };
      ws.onclose = () => {
        this.ws = null;
        this.emit({
          daemonConnected: false,
          metrics: {
            ...this.state.metrics,
            providerLabel:
              this.backendMode === 'direct-provider' && this.directEndpoint
                ? `${this.directEndpoint.provider} (${this.directEndpoint.model})`
                : 'Local Demo Brain ($0.00)',
          },
        });
      };
    } catch {
      this.emit({ daemonConnected: false });
    }
  }

  disconnectDaemon(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.emit({ daemonConnected: false });
  }

  private sendToDaemon(msg: ClientToDaemonMessage): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  /**
   * Processes incoming DaemonToClientMessage events (public for deterministic unit testing).
   */
  handleDaemonMessage(msg: DaemonToClientMessage): void {
    switch (msg.type) {
      case 'state_snapshot':
        this.emit({
          ...msg.state,
          daemonConnected: true,
          metrics: {
            ...msg.state.metrics,
            providerLabel: this.formatDaemonLabel(this.daemonUrl),
          },
        });
        break;
      case 'hud_state_changed':
        this.emit({
          hudState: msg.hudState,
          liveTaskTitle: msg.liveTaskTitle ?? this.state.liveTaskTitle,
        });
        break;
      case 'task_title_updated':
        this.emit({ liveTaskTitle: msg.title });
        break;
      case 'voice_levels':
        this.emit({ voiceLevels: msg.levels });
        break;
      case 'transcript_delta':
        if (msg.role === 'user') {
          this.emit({
            inputText: msg.isFinal ? msg.delta : `${this.state.inputText}${msg.delta}`,
          });
        } else {
          this.emit({
            lastReplyText: msg.isFinal
              ? msg.delta
              : `${this.state.lastReplyText ?? ''}${msg.delta}`,
          });
        }
        break;
      case 'callout_stream_start':
        this.upsertAnnotation({
          kind: 'callout',
          id: msg.id,
          text: '',
          isStreaming: true,
          x: msg.x,
          y: msg.y,
          bgColor: msg.bgColor,
          textColor: msg.textColor,
          showSeedDot: true,
          showTrailingDot: true,
          dismissible: true,
          arrowTo: msg.arrowTo,
          stepNumber: msg.stepNumber,
          completed: false,
        });
        break;
      case 'callout_stream_delta':
        this.emit({
          annotations: this.state.annotations.map((ann) =>
            ann.kind === 'callout' && ann.id === msg.id
              ? { ...ann, text: `${ann.text}${msg.delta}`, isStreaming: true }
              : ann,
          ),
        });
        break;
      case 'callout_stream_end':
        this.emit({
          annotations: this.state.annotations.map((ann) =>
            ann.kind === 'callout' && ann.id === msg.id
              ? { ...ann, isStreaming: false }
              : ann,
          ),
        });
        break;
      case 'cursor_update':
        this.emit({ cursor: msg.cursor });
        break;
      case 'click_ripple':
        this.addRipple(msg.ripple);
        break;
      case 'annotation_upsert':
        this.upsertAnnotation(msg.annotation);
        break;
      case 'annotation_remove':
        this.dismissAnnotation(msg.annotationId);
        break;
      case 'annotations_clear':
        this.emit({ annotations: [] });
        break;
      case 'safety_confirm_request':
        this.emit({ hudState: 'confirming', pendingConfirm: msg.request });
        break;
      case 'safety_confirm_resolved':
        this.emit({
          pendingConfirm: null,
          hudState: this.state.voiceConnected ? 'compact-listening' : 'expanded-idle',
        });
        break;
      case 'usage_notice':
        this.emit({ usageNotice: msg.notice });
        break;
      case 'providers_discovered': {
        const models = this.mergeCatalogModels(msg.models);
        const webGpuHealth = msg.health.find((h) => h.kind === 'webgpu-browser');
        this.emitDiscovery({
          statuses: msg.health,
          models,
          isDiscovering: false,
          webGpuAvailable: webGpuHealth?.ok ?? this.discoveryState.webGpuAvailable,
          lastCheckedAtMs: Date.now(),
        });
        break;
      }
      case 'settings_updated':
        this.emit({ settings: msg.settings });
        break;
      case 'audio_output_chunk':
        this.onAudioOutput?.(msg.pcm16Base64, msg.sampleRateHz);
        break;
      case 'takeover_triggered':
        this.onSfx?.('emergencyStop');
        this.emit({ hudState: 'paused-takeover', liveTaskTitle: 'Paused (User Control)' });
        break;
      default:
        break;
    }
  }

  /** Streams 16 kHz mono PCM16 mic chunks to live daemon when connected. */
  sendAudioChunk(pcm16Base64: string, sampleRateHz = 16_000): boolean {
    if (!this.state.daemonConnected) return false;
    return this.sendToDaemon({
      type: 'audio_chunk',
      pcm16Base64,
      sampleRateHz,
    });
  }

  // ============================================================================
  // HUD State Transitions & Controls
  // ============================================================================

  clearReplyText(): void {
    if (this.state.lastReplyText !== null) {
      this.emit({ lastReplyText: null });
    }
  }

  addToNeverList(pattern: string, request?: SafetyConfirmRequest): void {
    const trimmed = pattern.trim();
    if (!trimmed) return;
    const isShell = request?.action.kind === 'type' || request?.action.kind === 'key';
    if (isShell) {
      const existing = this.state.settings.neverListShellPatterns;
      if (!existing.includes(trimmed)) {
        this.updateSettings({ neverListShellPatterns: [...existing, trimmed] });
      }
    } else {
      const existing = this.state.settings.neverListUiPatterns;
      if (!existing.includes(trimmed)) {
        this.updateSettings({ neverListUiPatterns: [...existing, trimmed] });
      }
    }
  }

  setInputText(text: string): void {
    const nextHud: HudVisualState =
      this.state.hudState === 'expanded-voice'
        ? 'expanded-voice'
        : text.length > 0
          ? 'expanded-typing'
          : 'expanded-idle';
    this.emit({ inputText: text, hudState: nextHud });
  }

  setHudState(hudState: HudVisualState): void {
    this.emit({ hudState });
  }

  setAnchor(anchor: HudAnchorPosition): void {
    this.emit({
      anchor,
      settings: { ...this.state.settings, hudAnchor: anchor },
    });
    this.sendToDaemon({ type: 'set_hud_anchor', anchor });
  }

  setControlMode(mode: ControlMode): void {
    this.emit({
      controlMode: mode,
      settings: { ...this.state.settings, controlMode: mode },
    });
    this.sendToDaemon({ type: 'set_control_mode', mode });
  }

  updateSettings(patch: Partial<SkydiveSettings>): void {
    const nextSettings: SkydiveSettings = {
      ...this.state.settings,
      ...patch,
      roleAssignments: {
        ...this.state.settings.roleAssignments,
        ...(patch.roleAssignments ?? {}),
      },
    };

    // Hot-register any updated providerConfigs into the browser router so Settings -> Save & Use
    // actually connects Gemini / OpenAI / Groq / OpenRouter / Chrome Built-in AI in the Web Sandbox!
    if (Array.isArray(patch.providerConfigs) && patch.providerConfigs.length > 0) {
      for (const cfg of patch.providerConfigs) {
        const entry = getProviderCatalogEntry(cfg.kind);
        const hasKey = Boolean(cfg.apiKey && cfg.apiKey.trim().length > 0);
        const isZeroKeyBrowser =
          entry.authScheme === 'none' &&
          (cfg.kind === 'chrome-ai' || cfg.kind === 'webgpu-browser');
        if (hasKey || isZeroKeyBrowser) {
          const merged = createDefaultProviderConfig(cfg.kind, {
            ...cfg,
            id: cfg.id || entry.id,
            baseUrl: cfg.baseUrl || entry.defaultBaseUrl,
            apiKey: hasKey ? cfg.apiKey!.trim() : undefined,
            enabled: true,
          });
          this.router.registerProvider(merged);
          // If planner switched to this provider (or no daemon is connected), route direct browser calls to it
          const targetPlannerId = nextSettings.roleAssignments.plannerProviderId;
          if (
            this.backendMode !== 'daemon-ws' &&
            (targetPlannerId === merged.id || targetPlannerId === merged.kind || patch.roleAssignments)
          ) {
            const targetModel =
              nextSettings.roleAssignments.plannerModel ||
              entry.defaultModels[0]?.id ||
              (cfg.kind === 'chrome-ai' ? 'gemini-nano' : 'gemini-3.8-flash');
            this.directEndpoint = {
              provider: merged.kind,
              baseUrl: merged.baseUrl,
              model: targetModel,
              apiKey: merged.apiKey,
            };
            this.backendMode = 'direct-provider';
            this.router.switchRoleB(merged.id, targetModel);
          }
        }
      }
    } else if (patch.roleAssignments?.plannerProviderId && this.backendMode !== 'daemon-ws') {
      const targetId = patch.roleAssignments.plannerProviderId;
      if (targetId === 'chrome-ai' || targetId === 'webgpu-browser') {
        const entry = getProviderCatalogEntry(targetId);
        const merged = createDefaultProviderConfig(targetId, { enabled: true });
        this.router.registerProvider(merged);
        const targetModel =
          nextSettings.roleAssignments.plannerModel || entry.defaultModels[0]?.id || 'gemini-nano';
        this.directEndpoint = {
          provider: targetId,
          baseUrl: merged.baseUrl,
          model: targetModel,
        };
        this.backendMode = 'direct-provider';
        this.router.switchRoleB(merged.id, targetModel);
      }
    }

    const activeLabel =
      this.backendMode === 'direct-provider' && this.directEndpoint
        ? `${getProviderCatalogEntry(this.directEndpoint.provider).label} (${this.directEndpoint.model})`
        : this.state.metrics.providerLabel;

    this.emit({
      settings: nextSettings,
      controlMode: nextSettings.controlMode,
      anchor: nextSettings.hudAnchor,
      metrics: {
        ...this.state.metrics,
        providerLabel: activeLabel,
        modelId: this.directEndpoint?.model ?? this.state.metrics.modelId,
      },
    });
    this.sendToDaemon({ type: 'update_settings', patch });
  }

  setSettingsOpen(open: boolean): void {
    this.emit({ settingsOpen: open });
  }

  setVoiceLevels(levels: [number, number, number, number]): void {
    this.emit({ voiceLevels: levels });
  }

  /**
   * ⌘D / Ctrl+D Voice <-> Typing toggle.
   */
  toggleVoiceMode(): boolean {
    const nextConnected = !this.state.voiceConnected;
    const nextHud: HudVisualState = nextConnected ? 'expanded-voice' : 'expanded-idle';
    this.onSfx?.(nextConnected ? 'listenStart' : 'listenStop');
    this.emit({
      voiceConnected: nextConnected,
      micMuted: false,
      hudState: nextHud,
      liveTaskTitle: nextConnected ? 'Listening' : this.state.liveTaskTitle,
    });
    this.sendToDaemon({ type: 'toggle_voice' });
    return nextConnected;
  }

  toggleCompactOrb(): void {
    const isCompact =
      this.state.hudState === 'compact-listening' || this.state.hudState === 'compact-acting';
    if (isCompact) {
      this.emit({
        hudState: this.state.voiceConnected ? 'expanded-voice' : 'expanded-idle',
      });
    } else {
      this.emit({
        hudState: this.state.hudState === 'expanded-acting' ? 'compact-acting' : 'compact-listening',
      });
    }
  }

  summonOrToggleHud(): void {
    if (this.state.hudState === 'hidden') {
      this.emit({ hudState: this.state.voiceConnected ? 'expanded-voice' : 'expanded-idle' });
    } else {
      this.emit({ hudState: 'hidden' });
    }
  }

  dismissAnnotation(id: string): void {
    this.emit({
      annotations: this.state.annotations.filter((a) => a.id !== id),
    });
    this.sendToDaemon({ type: 'dismiss_annotation', annotationId: id });
  }

  toggleChecklistItem(annotationId: string, itemId: string): void {
    this.emit({
      annotations: this.state.annotations.map((ann) => {
        if (ann.kind !== 'checklist' || ann.id !== annotationId) return ann;
        return {
          ...ann,
          items: ann.items.map((item) =>
            item.id === itemId ? { ...item, done: !item.done } : item,
          ),
        };
      }),
    });
  }

  clearAnnotations(): void {
    this.emit({ annotations: [] });
    this.sendToDaemon({ type: 'clear_annotations' });
  }

  // ============================================================================
  // Emergency Stop (Esc×2 within 1000ms) & Physical Mouse Takeover (> 24px)
  // ============================================================================

  handleEscapeKey(nowMs: number = Date.now()): boolean {
    if (this.state.pendingConfirm) {
      this.resolveSafetyDecision({
        requestId: this.state.pendingConfirm.id,
        decision: 'deny',
        source: 'keyboard',
      });
      return false;
    }

    const prev = this.lastEscTimestampMs;
    this.lastEscTimestampMs = nowMs;

    if (prev !== null && nowMs - prev > 0 && nowMs - prev <= DEFAULT_HOTKEYS.emergencyDoubleEscWindowMs) {
      this.emergencyStop('double-esc');
      this.lastEscTimestampMs = null;
      return true;
    }
    return false;
  }

  stopCurrentAction(keepVoiceConnected = true): void {
    this.cancelActiveRun();
    this.pausedForConfirm = null;
    this.pausedForTakeover = null;
    this.emit({
      pendingConfirm: null,
      cursor: { ...this.state.cursor, visible: false, mode: 'idle' },
      voiceConnected: keepVoiceConnected ? this.state.voiceConnected : false,
      hudState:
        keepVoiceConnected && this.state.voiceConnected ? 'compact-listening' : 'expanded-idle',
      liveTaskTitle: 'Listening',
    });
    this.sendToDaemon({ type: 'stop_action', keepVoiceConnected });
  }

  emergencyStop(reason: 'double-esc' | 'hotkey' | 'button' | 'takeover' = 'double-esc'): void {
    this.cancelActiveRun();
    this.pausedForConfirm = null;
    this.pausedForTakeover = null;
    this.onSfx?.('emergencyStop');
    this.emit({
      pendingConfirm: null,
      cursor: { ...this.state.cursor, visible: false, mode: 'idle' },
      hudState: this.state.voiceConnected ? 'expanded-voice' : 'expanded-idle',
      liveTaskTitle: 'Stopped',
      lastReplyText: reason === 'double-esc' ? 'Emergency stop (Esc×2) — all inputs released.' : 'Action stopped.',
    });
    this.sendToDaemon({ type: 'emergency_stop', reason });
  }

  /**
   * Detects real human pointer movement (> 24px displacement) while the agent is acting,
   * while strictly honoring ConfirmWindow & PillWindow whitelist rects!
   */
  handlePhysicalMouseMove(point: Point): boolean {
    const isActing =
      this.state.hudState === 'expanded-acting' || this.state.hudState === 'compact-acting';
    if (!isActing || !this.state.settings.hardTakeoverLock) {
      this.lastPhysicalMousePos = point;
      return false;
    }

    // Never trigger takeover inside whitelisted HUD or ConfirmWindow rects!
    for (const rect of this.whitelistedRects) {
      if (pointInRect(point, rect)) {
        this.lastPhysicalMousePos = point;
        return false;
      }
    }

    if (!this.lastPhysicalMousePos) {
      this.lastPhysicalMousePos = point;
      return false;
    }

    const dx = point.x - this.lastPhysicalMousePos.x;
    const dy = point.y - this.lastPhysicalMousePos.y;
    const dist = Math.hypot(dx, dy);

    if (dist > TAKEOVER_THRESHOLDS.mouseDisplacementPx) {
      this.lastPhysicalMousePos = point;
      this.cancelActiveRun();
      this.emit({
        hudState: 'paused-takeover',
        liveTaskTitle: 'Paused (You took control)',
        cursor: { ...this.state.cursor, mode: 'idle' },
      });
      return true;
    }
    return false;
  }

  resumeFromTakeover(): void {
    const pending = this.pausedForTakeover;
    this.pausedForTakeover = null;
    this.sendToDaemon({ type: 'resume_from_takeover' });
    if (pending && pending.remainingSteps.length > 0) {
      const runId = ++this.activeRunId;
      void this.executeSteps(pending.remainingSteps, pending.plan, runId);
    } else {
      this.emit({
        hudState: this.state.voiceConnected ? 'compact-listening' : 'expanded-idle',
        liveTaskTitle: 'Listening',
      });
    }
  }

  // ============================================================================
  // Prompt Submission, Direct Provider Calls & Plan Execution
  // ============================================================================

  async submitPrompt(rawPrompt: string, source: 'text' | 'voice' | 'demo' = 'text'): Promise<void> {
    const prompt = rawPrompt.trim();
    if (!prompt) return;

    const runId = ++this.activeRunId;
    this.pausedForConfirm = null;
    this.pausedForTakeover = null;

    // 1. Enter submitting state (triggers 200ms motion-blur clear + metaball cloud budding!)
    this.onSfx?.('cloudBudSubmit');
    this.emit({
      inputText: '',
      lastReplyText: null,
      hudState: 'expanded-submitting',
    });

    // Forward to live daemon if connected
    if (this.backendMode === 'daemon-ws' && this.state.daemonConnected) {
      this.sendToDaemon({
        type: 'submit_prompt',
        prompt,
        mode: this.state.controlMode,
        source,
      });
      return;
    }

    await this.sleep(this.scaled(320));
    if (runId !== this.activeRunId) return;

    // 2. Try Direct Browser Provider call if explicitly configured, with graceful fallback to Demo Brain
    let plan: SandboxExecutionPlan | null = null;
    if (this.backendMode === 'direct-provider' && this.directEndpoint) {
      plan = await this.tryDirectProviderPlan(prompt, this.directEndpoint);
    }
    if (!plan) {
      plan = parseCommandToPlan(prompt, this.desktop.getActiveApp(), this.state.controlMode);
    }

    if (runId !== this.activeRunId) return;

    if (plan.clearAnnotationsFirst) {
      this.emit({ annotations: [] });
    }

    this.emit({
      liveTaskTitle: plan.taskTitle,
      hudState: this.state.voiceConnected ? 'compact-acting' : 'expanded-acting',
      metrics: {
        ...this.state.metrics,
        inputTokens: this.state.metrics.inputTokens + Math.max(48, prompt.length * 4),
        outputTokens: this.state.metrics.outputTokens + 64,
        lastLatencyMs: 118 + (prompt.length % 70),
      },
    });

    await this.executeSteps(plan.steps, plan, runId);
  }

  /**
   * Triggers a direct Safety Confirmation demo for Mail Send / Blog Publish button clicks.
   */
  triggerMailSafetyDemo(kind: 'send-email' | 'publish-post'): void {
    const prompt = kind === 'publish-post' ? 'Publish blog post' : 'Send email to Leah';
    void this.submitPrompt(prompt, 'demo');
  }

  private async executeSteps(
    steps: PlannedSandboxStep[],
    plan: SandboxExecutionPlan,
    runId: number,
  ): Promise<void> {
    for (let i = 0; i < steps.length; i++) {
      if (runId !== this.activeRunId) {
        this.pausedForTakeover = { remainingSteps: steps.slice(i), plan };
        return;
      }

      const step = steps[i];
      if (!step) continue;
      const safety = evaluateSandboxSafety(step, this.state, this.sessionApprovedRules);

      if (safety.verdict === 'block_readonly') {
        this.onStepRecorded?.(step.description, 'blocked');
        this.emit({
          lastReplyText: safety.reason ?? 'Blocked by Guide Mode (Read-Only Lock).',
          hudState: this.state.voiceConnected ? 'compact-listening' : 'expanded-idle',
          cursor: { ...this.state.cursor, visible: false, mode: 'idle' },
        });
        return;
      }

      if (safety.verdict === 'block_blackout') {
        this.onStepRecorded?.(step.description, 'blocked');
        this.emit({
          lastReplyText: safety.reason ?? 'Blocked by On-Device Blackout Zone.',
          hudState: this.state.voiceConnected ? 'compact-listening' : 'expanded-idle',
          cursor: { ...this.state.cursor, visible: false, mode: 'idle' },
        });
        return;
      }

      if (safety.verdict === 'require_confirmation') {
        // Move cursor near the dangerous button, then HALT before clicking!
        if (step.targetKey) {
          const targetPt = this.desktop.getTargetCenter(step.targetKey, step.point);
          await this.glideCursorTo(targetPt, runId);
        }
        if (runId !== this.activeRunId) return;

        if (plan.targetApp === 'mail') {
          this.desktop.patchMail({ status: 'awaiting-safety-confirm' });
        }

        const request: SafetyConfirmRequest = {
          id: `confirm-${Date.now()}-${i}`,
          title: `Confirm: ${step.safetyLabel ?? 'Irreversible Action'}`,
          description: step.description,
          action: step.actionDescriptor,
          riskLevel: safety.riskLevel,
          matchedRule: safety.matchedRule ?? 'never-list',
          targetApp: plan.targetApp === 'mail' ? 'Mail & Publish' : 'Desktop',
          targetElementLabel: step.safetyLabel,
          countdownSeconds: 3,
          createdAtMs: Date.now(),
        };

        this.pausedForConfirm = {
          request,
          step,
          remainingSteps: steps.slice(i + 1),
          plan,
          ruleKey: `${(step.safetyLabel ?? '').toLowerCase()}::${safety.matchedRule ?? ''}`,
        };

        this.onSfx?.('safetyConfirm');
        this.emit({
          hudState: 'confirming',
          pendingConfirm: request,
          liveTaskTitle: 'Awaiting approval',
        });
        return;
      }

      await this.runSingleApprovedStep(step, runId);
      if (runId !== this.activeRunId) return;
    }

    // Completed all steps!
    this.emit({
      hudState: this.state.voiceConnected ? 'compact-listening' : 'expanded-idle',
      liveTaskTitle: this.state.voiceConnected ? 'Listening' : plan.taskTitle,
      lastReplyText: plan.replyText ?? this.state.lastReplyText,
      cursor: { ...this.state.cursor, mode: 'idle' },
    });
  }

  private async runSingleApprovedStep(step: PlannedSandboxStep, runId: number): Promise<void> {
    if (step.targetKey || step.point) {
      const targetPt =
        step.targetKey && typeof step.sliderRatio === 'number'
          ? this.desktop.getSliderPoint(step.targetKey, step.sliderRatio, step.point)
          : step.targetKey
            ? this.desktop.getTargetCenter(step.targetKey, step.point)
            : step.point!;

      await this.glideCursorTo(targetPt, runId);
      if (runId !== this.activeRunId) return;

      if (step.clickRipple) {
        this.onSfx?.('actionClick');
        this.emit({
          cursor: { ...this.state.cursor, visible: true, x: targetPt.x, y: targetPt.y, mode: 'clicking' },
        });
        this.addRipple({
          id: `ripple-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          x: targetPt.x,
          y: targetPt.y,
          button: 'left',
          clicks: 1,
          timestampMs: Date.now(),
        });
        await this.sleep(this.scaled(120));
      }
    }

    step.apply?.(this.desktop);

    if (step.annotations) {
      for (const ann of step.annotations) {
        this.upsertAnnotation(ann);
      }
    }

    if (step.callout) {
      this.onSfx?.('guideCallout');
      await this.streamCallout(step.callout, runId);
    }

    this.onStepRecorded?.(step.description, step.callout || !step.isMutating ? 'guided' : 'executed');

    await this.sleep(this.scaled(140));
  }

  async resolveSafetyDecision(decision: SafetyConfirmDecision): Promise<void> {
    if (this.backendMode === 'daemon-ws' && this.state.daemonConnected) {
      this.sendToDaemon({ type: 'safety_decision', decision });
    }

    const paused = this.pausedForConfirm;
    if (!paused || paused.request.id !== decision.requestId) {
      this.emit({
        pendingConfirm: null,
        hudState: this.state.voiceConnected ? 'compact-listening' : 'expanded-idle',
      });
      return;
    }

    this.pausedForConfirm = null;

    if (decision.decision === 'deny') {
      if (paused.plan.targetApp === 'mail') {
        this.desktop.patchMail({ status: 'draft' });
      }
      this.emit({
        pendingConfirm: null,
        hudState: this.state.voiceConnected ? 'compact-listening' : 'expanded-idle',
        liveTaskTitle: 'Listening',
        lastReplyText: `Cancelled: ${paused.request.title}`,
        cursor: { ...this.state.cursor, visible: false, mode: 'idle' },
      });
      return;
    }

    if (decision.decision === 'always-allow-session') {
      this.sessionApprovedRules.add(paused.ruleKey);
    }

    // Approved! Resume and execute the intercepted step + remaining steps.
    const runId = ++this.activeRunId;
    this.emit({
      pendingConfirm: null,
      hudState: this.state.voiceConnected ? 'compact-acting' : 'expanded-acting',
      liveTaskTitle: paused.plan.taskTitle,
    });

    await this.runSingleApprovedStep(paused.step, runId);
    if (runId !== this.activeRunId) return;

    await this.executeSteps(paused.remainingSteps, paused.plan, runId);
  }

  // ============================================================================
  // Smooth Bezier Cursor Glide, Ripples & Streaming Callout Choreography
  // ============================================================================

  private async glideCursorTo(target: Point, runId: number): Promise<void> {
    const start: Point = this.state.cursor.visible
      ? { x: this.state.cursor.x, y: this.state.cursor.y }
      : { x: 640, y: 120 };

    const travelMs = this.scaled(SKYDIVE_MOTION.cursorTravelMs[this.state.settings.mouseSpeed]);
    if (travelMs <= 0) {
      this.emit({
        cursor: { visible: true, x: target.x, y: target.y, mode: 'moving' },
      });
      return;
    }

    const steps = Math.max(6, Math.round(travelMs / 16));
    const ctrlX = (start.x + target.x) / 2 + (target.y - start.y) * 0.12;
    const ctrlY = (start.y + target.y) / 2 - Math.abs(target.x - start.x) * 0.08;

    for (let s = 1; s <= steps; s++) {
      if (runId !== this.activeRunId) return;
      const t = s / steps;
      // Smooth cubic ease-out
      const e = 1 - Math.pow(1 - t, 3);
      const x = Math.round((1 - e) * (1 - e) * start.x + 2 * (1 - e) * e * ctrlX + e * e * target.x);
      const y = Math.round((1 - e) * (1 - e) * start.y + 2 * (1 - e) * e * ctrlY + e * e * target.y);

      this.emit({
        cursor: {
          visible: true,
          x,
          y,
          mode: 'moving',
          targetX: target.x,
          targetY: target.y,
          durationMs: travelMs,
        },
      });
      await this.sleep(Math.max(8, Math.round(travelMs / steps)));
    }
  }

  private async streamCallout(
    spec: NonNullable<PlannedSandboxStep['callout']>,
    runId: number,
  ): Promise<void> {
    const arrowTarget = spec.arrowToKey
      ? this.desktop.getTargetCenter(spec.arrowToKey, spec.arrowTo)
      : spec.arrowTo;

    const baseCallout: Extract<GuideAnnotation, { kind: 'callout' }> = {
      kind: 'callout',
      id: spec.id,
      text: '',
      isStreaming: true,
      x: spec.x,
      y: spec.y,
      bgColor: spec.bgColor,
      textColor: spec.textColor,
      showSeedDot: true,
      showTrailingDot: true,
      dismissible: true,
      arrowTo: arrowTarget,
      stepNumber: spec.stepNumber,
      completed: false,
    };

    // Seed dot pop-in
    this.upsertAnnotation(baseCallout);
    await this.sleep(this.scaled(120));

    const words = spec.text.split(' ');
    let current = '';
    for (let i = 0; i < words.length; i++) {
      if (runId !== this.activeRunId) return;
      const word = words[i] ?? '';
      current = i === 0 ? word : `${current} ${word}`;
      this.upsertAnnotation({
        ...baseCallout,
        text: current,
        isStreaming: i < words.length - 1,
      });
      await this.sleep(this.scaled(36));
    }

    this.upsertAnnotation({
      ...baseCallout,
      text: spec.text,
      isStreaming: false,
      completed: false,
    });
  }

  private addRipple(ripple: ClickRippleEvent): void {
    this.emit({ ripples: [...this.state.ripples, ripple] });
    const t = setTimeout(() => {
      this.timers.delete(t);
      this.emit({
        ripples: this.state.ripples.filter((r) => r.id !== ripple.id),
      });
    }, this.scaled(420) || 10);
    this.timers.add(t);
  }

  private upsertAnnotation(annotation: GuideAnnotation): void {
    const exists = this.state.annotations.some((a) => a.id === annotation.id);
    this.emit({
      annotations: exists
        ? this.state.annotations.map((a) => (a.id === annotation.id ? annotation : a))
        : [...this.state.annotations, annotation],
    });
  }

  /**
   * Direct browser multi-provider call routed through @libredive/providers UnifiedProviderRouter
   * (supports all 29 providers including Ollama, llama.cpp LFM3-Omni-2B, OpenRouter :free, Groq,
   * Gemini, OpenAI, Anthropic, WebGPU) with circuit breaker & seamless fallback to Demo Brain!
   */
  private async tryDirectProviderPlan(
    prompt: string,
    endpoint: DirectProviderEndpoint,
  ): Promise<SandboxExecutionPlan | null> {
    const entry = getProviderCatalogEntry(endpoint.provider);
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 15_000);
    let streamedText = '';
    let errorMessage: string | null = null;
    let inputTokens = 0;
    let outputTokens = 0;

    try {
      try {
        for await (const chunk of this.router.streamPlannerTurn({
          providerId: entry.id,
          model: endpoint.model,
          disableDemoFallback: true,
          temperature: 0,
          maxTokens: 256,
          signal: abort.signal,
          messages: [
            {
              role: 'system',
              content: [
                {
                  type: 'text',
                  text: 'You are LibreDive, a friendly desktop AI assistant. Respond naturally and concisely (1-2 short sentences) to greetings, questions, or requests.',
                },
              ],
            },
            {
              role: 'user',
              content: [{ type: 'text', text: prompt }],
            },
          ],
        })) {
          if (chunk.type === 'text_delta' && chunk.text) {
            streamedText += chunk.text;
          } else if (chunk.type === 'usage' && chunk.usage) {
            inputTokens += chunk.usage.inputTokens;
            outputTokens += chunk.usage.outputTokens;
          } else if (chunk.type === 'error' && chunk.error) {
            errorMessage = chunk.error.message;
          }
        }
      } finally {
        clearTimeout(timeout);
      }

      if (inputTokens > 0 || outputTokens > 0) {
        this.emit({
          metrics: {
            ...this.state.metrics,
            inputTokens: this.state.metrics.inputTokens + inputTokens,
            outputTokens: this.state.metrics.outputTokens + outputTokens,
          },
        });
      }

      if (errorMessage) {
        return {
          taskTitle: 'Provider error',
          replyText: errorMessage,
          clearAnnotationsFirst: true,
          steps: [
            {
              id: `provider-err-${Date.now()}`,
              description: errorMessage,
              isMutating: false,
              callout: {
                id: `err-callout-${Date.now()}`,
                text: `${entry.label}: ${errorMessage}`,
                x: 380,
                y: 112,
                bgColor: '#E5484D',
                textColor: '#FFFFFF',
              },
              actionDescriptor: {
                kind: 'guide_callout',
                text: `${entry.label}: ${errorMessage}`,
                x: 380,
                y: 112,
                bgColor: '#E5484D',
                textColor: '#FFFFFF',
              },
            },
          ],
        };
      }

      const reply = streamedText.trim();
      if (!reply) {
        const emptyMsg = `${entry.label} returned an empty response for model "${endpoint.model}".`;
        return {
          taskTitle: 'Empty response',
          replyText: emptyMsg,
          steps: [
            {
              id: `provider-empty-${Date.now()}`,
              description: emptyMsg,
              isMutating: false,
              callout: {
                id: `empty-callout-${Date.now()}`,
                text: emptyMsg,
                x: 380,
                y: 112,
                bgColor: '#E5484D',
                textColor: '#FFFFFF',
              },
              actionDescriptor: {
                kind: 'guide_callout',
                text: emptyMsg,
                x: 380,
                y: 112,
                bgColor: '#E5484D',
                textColor: '#FFFFFF',
              },
            },
          ],
        };
      }

      // Render the REAL AI answer in a crisp green talk bubble (#33C557) — never overwrite it with
      // hardcoded Photo Studio / Timeline regex scripts!
      return {
        taskTitle: entry.label,
        replyText: reply,
        clearAnnotationsFirst: true,
        steps: [
          {
            id: `ai-reply-${Date.now()}`,
            description: `Reply from ${entry.label}`,
            isMutating: false,
            callout: {
              id: `ai-callout-${Date.now()}`,
              text: reply,
              x: 380,
              y: 112,
              bgColor: '#33C557',
              textColor: '#0B1A10',
            },
            actionDescriptor: {
              kind: 'guide_callout',
              text: reply,
              x: 380,
              y: 112,
              bgColor: '#33C557',
              textColor: '#0B1A10',
            },
          },
        ],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        taskTitle: 'Connection error',
        replyText: msg,
        clearAnnotationsFirst: true,
        steps: [
          {
            id: `provider-catch-${Date.now()}`,
            description: msg,
            isMutating: false,
            callout: {
              id: `catch-callout-${Date.now()}`,
              text: `${entry.label} error: ${msg}`,
              x: 380,
              y: 112,
              bgColor: '#E5484D',
              textColor: '#FFFFFF',
            },
            actionDescriptor: {
              kind: 'guide_callout',
              text: `${entry.label} error: ${msg}`,
              x: 380,
              y: 112,
              bgColor: '#E5484D',
              textColor: '#FFFFFF',
            },
          },
        ],
      };
    }
  }

  private scaled(ms: number): number {
    return Math.round(ms * this.timingScale);
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.timers.delete(t);
        resolve();
      }, ms);
      this.timers.add(t);
    });
  }

  private cancelActiveRun(): void {
    this.activeRunId++;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  dispose(): void {
    this.cancelActiveRun();
    this.disconnectDaemon();
    this.listeners.clear();
  }
}
