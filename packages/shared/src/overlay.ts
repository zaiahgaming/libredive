import { z } from 'zod';
import {
  ComputerActionSchema,
  GuideHighlightShapeSchema,
  MouseButtonSchema,
  PointSchema,
  RectSchema,
} from './actions.js';
import {
  DEFAULT_BLACKOUT_APPS,
  DEFAULT_BLACKOUT_DOMAINS,
  DEFAULT_HOTKEYS,
  DEFAULT_NEVER_LIST_PATTERNS,
} from './constants.js';
import {
  BlackoutZoneSchema,
  ControlModeSchema,
  FocusPolicySchema,
  ModelSpeedSchema,
  MouseSpeedSchema,
  VoiceActivationModeSchema,
} from './driver.js';
import {
  ProviderConfigSchema,
  RouterPresetIdSchema,
} from './providers.js';

// ============================================================================
// 1. Floating HUD & Spatial Overlay State Machine
// ============================================================================

export const HudVisualStateSchema = z.enum([
  'hidden',
  'expanded-idle',
  'expanded-typing',
  'expanded-submitting',
  'expanded-acting',
  'expanded-voice',
  'morphing-to-compact',
  'compact-listening',
  'compact-acting',
  'morphing-to-expanded',
  'paused-takeover',
  'confirming',
]);
export type HudVisualState = z.infer<typeof HudVisualStateSchema>;

export const HudAnchorPositionSchema = z.enum([
  'top-center',
  'top-left',
  'top-right',
]);
export type HudAnchorPosition = z.infer<typeof HudAnchorPositionSchema>;

export const ThemeModeSchema = z.enum(['system', 'light', 'dark']);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

// ============================================================================
// 2. Guide Mode & Spatial Annotations (Streaming Cards, Arrows, Bands, Circles)
// ============================================================================

export const GuideAnnotationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('callout'),
    id: z.string().min(1),
    text: z.string(),
    isStreaming: z.boolean().default(false),
    x: z.number(),
    y: z.number(),
    bgColor: z.string().optional(),
    textColor: z.string().optional(),
    showSeedDot: z.boolean().default(true),
    showTrailingDot: z.boolean().default(true),
    dismissible: z.boolean().default(true),
    autoDismissMs: z.number().int().positive().optional(),
    arrowTo: PointSchema.optional(),
    stepNumber: z.number().int().positive().optional(),
    completed: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal('arrow'),
    id: z.string().min(1),
    from: PointSchema,
    to: PointSchema,
    color: z.string().optional(),
    strokeWidth: z.number().positive().default(4.5),
    dismissible: z.boolean().default(true),
  }),
  z.object({
    kind: z.literal('highlight'),
    id: z.string().min(1),
    bounds: RectSchema,
    label: z.string().optional(),
    stepNumber: z.number().int().positive().optional(),
    color: z.string().optional(),
    shape: GuideHighlightShapeSchema.optional(),
    pulse: z.boolean().default(true),
    completed: z.boolean().default(false),
    dismissible: z.boolean().default(true),
  }),
  z.object({
    kind: z.literal('chart_band'),
    id: z.string().min(1),
    bounds: RectSchema,
    label: z.string(),
    sublabel: z.string().optional(),
    color: z.string(),
    opacity: z.number().min(0).max(1).default(0.24),
    dismissible: z.boolean().default(true),
  }),
  z.object({
    kind: z.literal('circle'),
    id: z.string().min(1),
    cx: z.number(),
    cy: z.number(),
    rx: z.number().positive(),
    ry: z.number().positive(),
    color: z.string().optional(),
    dismissible: z.boolean().default(true),
  }),
  z.object({
    kind: z.literal('checklist'),
    id: z.string().min(1),
    title: z.string(),
    x: z.number(),
    y: z.number(),
    items: z.array(
      z.object({
        id: z.string(),
        text: z.string(),
        done: z.boolean(),
      }),
    ),
    dismissible: z.boolean().default(true),
  }),
]);
export type GuideAnnotation = z.infer<typeof GuideAnnotationSchema>;

// ============================================================================
// 3. AI Cursor, Click Ripples, Safety Confirmations, Usage Notices & Tasks
// ============================================================================

export const CursorStateSchema = z.object({
  visible: z.boolean(),
  x: z.number(),
  y: z.number(),
  label: z.string().optional(),
  mode: z.enum(['idle', 'moving', 'clicking', 'dragging', 'typing']).default('idle'),
  targetX: z.number().optional(),
  targetY: z.number().optional(),
  durationMs: z.number().nonnegative().optional(),
});
export type CursorState = z.infer<typeof CursorStateSchema>;

export const ClickRippleEventSchema = z.object({
  id: z.string().min(1),
  x: z.number(),
  y: z.number(),
  button: MouseButtonSchema.default('left'),
  clicks: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
  timestampMs: z.number().int(),
});
export type ClickRippleEvent = z.infer<typeof ClickRippleEventSchema>;

export const SafetyRiskLevelSchema = z.enum(['low', 'medium', 'high', 'critical']);
export type SafetyRiskLevel = z.infer<typeof SafetyRiskLevelSchema>;

export const SafetyConfirmRequestSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string(),
  action: ComputerActionSchema,
  riskLevel: SafetyRiskLevelSchema,
  matchedRule: z.string(),
  targetApp: z.string().optional(),
  targetElementLabel: z.string().optional(),
  countdownSeconds: z.number().int().nonnegative().optional(),
  createdAtMs: z.number().int(),
});
export type SafetyConfirmRequest = z.infer<typeof SafetyConfirmRequestSchema>;

export const SafetyConfirmDecisionSchema = z.object({
  requestId: z.string().min(1),
  decision: z.enum(['approve', 'deny', 'always-allow-session']),
  source: z.enum(['click', 'keyboard', 'voice']).default('click'),
});
export type SafetyConfirmDecision = z.infer<typeof SafetyConfirmDecisionSchema>;

export const UsageNoticeSchema = z.object({
  id: z.string().min(1),
  level: z.enum(['info', 'warning', 'pause-50', 'error']),
  message: z.string(),
  percentUsed: z.number().min(0).max(100).optional(),
  autoDismissMs: z.number().int().positive().optional(),
  requiresContinue: z.boolean().default(false),
});
export type UsageNotice = z.infer<typeof UsageNoticeSchema>;

export const TaskItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  status: z.enum(['completed', 'working', 'on-deck', 'needs-attention']),
  startedAtMs: z.number().int().optional(),
  completedAtMs: z.number().int().optional(),
  detail: z.string().optional(),
});
export type TaskItem = z.infer<typeof TaskItemSchema>;

export const SessionMetricsSchema = z.object({
  sessionStartedAtMs: z.number().int().nullable(),
  activeSeconds: z.number().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  lastLatencyMs: z.number().nonnegative().nullable(),
  currentFps: z.number().nonnegative(),
  providerLabel: z.string(),
  modelId: z.string(),
});
export type SessionMetrics = z.infer<typeof SessionMetricsSchema>;

// ============================================================================
// 4. Complete Skydive Settings (6 Official Rows + Multi-Provider/Safety Ext)
// ============================================================================

export const SafetyPresetSchema = z.enum(['strict', 'balanced', 'power-user']);
export type SafetyPreset = z.infer<typeof SafetyPresetSchema>;

export const VoiceRepliesModeSchema = z.enum(['off', 'confirmations-only', 'on']);
export type VoiceRepliesMode = z.infer<typeof VoiceRepliesModeSchema>;

export const SkydiveSettingsSchema = z.object({
  // --- Exact 6 Official OpenAI Skydive Settings Rows ---
  /** Row 1: Open Skydive shortcut (⌃Space Mac / Ctrl+Shift+Space Win/Linux) */
  openShortcut: z.string().default(DEFAULT_HOTKEYS.openMac),
  /** Row 2: Custom instructions textarea */
  customInstructions: z.string().default(''),
  /** Row 3: Model speed ("Default" | "Fastest", applies next time you stop) */
  modelSpeed: ModelSpeedSchema.default('default'),
  /** Row 4: Mouse speed ("Deliberate" | "Balanced" | "Fast" + LibreDive modes) */
  mouseSpeed: MouseSpeedSchema.default('balanced'),
  /** Row 5: Keep focus in Skydive ("Automatic" | "Always" | "Never") */
  keepFocus: FocusPolicySchema.default('automatic'),
  /** Row 6: Memory enabled flag (plus explicit Reset Skydive's memory action) */
  memoryEnabled: z.boolean().default(true),

  // --- LibreDive "Exceed Skydive" Extensions ---
  theme: ThemeModeSchema.default('system'),
  controlMode: ControlModeSchema.default('auto'),
  hudAnchor: HudAnchorPositionSchema.default('top-center'),
  showTaskSidebar: z.boolean().default(false),
  /** Authentic Skydive has no perimeter edge glow by default; optional user toggle. */
  showPerimeterAura: z.boolean().default(false),

  // Voice & Audio
  voiceActivationMode: VoiceActivationModeSchema.default('smart-turn-end'),
  voiceToggleShortcut: z.string().default(DEFAULT_HOTKEYS.toggleVoice),
  pushToTalkShortcut: z.string().default(DEFAULT_HOTKEYS.pushToTalk),
  turnEndDebounceMs: z.number().int().min(150).max(2000).default(350),
  /** Reconciles visual-only official Skydive ('off') with LFM3-Omni 24 kHz TTS ('on' / 'confirmations-only'). */
  voiceReplies: VoiceRepliesModeSchema.default('confirmations-only'),
  ttsVoice: z.string().default('af_heart'),
  idleAutoDisconnectSeconds: z.number().int().min(0).max(3600).default(30),

  // Multi-Provider & Models
  activePresetId: RouterPresetIdSchema.default('free-local-lfm3-omni'),
  providerConfigs: z.array(ProviderConfigSchema).default([]),
  roleAssignments: z
    .object({
      voiceProviderId: z.string().default('llama-cpp-local'),
      voiceModel: z.string().default('LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M'),
      plannerProviderId: z.string().default('llama-cpp-local'),
      plannerModel: z.string().default('LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M'),
      grounderProviderId: z.string().default('llama-cpp-local'),
      grounderModel: z.string().default('LiquidAI/LFM3-VL-2B-GGUF:Q4_0'),
    })
    .default({}),

  // Safety, Privacy Blackout & Cost Guardrails
  safetyPreset: SafetyPresetSchema.default('balanced'),
  neverListUiPatterns: z.array(z.string()).default([...DEFAULT_NEVER_LIST_PATTERNS.uiLabels]),
  neverListShellPatterns: z
    .array(z.string())
    .default([...DEFAULT_NEVER_LIST_PATTERNS.shellCommands]),
  yubikeySafeLoginMode: z.boolean().default(true),
  hardTakeoverLock: z.boolean().default(true),
  blackoutZones: z.array(BlackoutZoneSchema).default([]),
  perAppInstructions: z.record(z.string()).default({}),
  sessionBudgetUsd: z.number().nonnegative().default(1.0),
});
export type SkydiveSettings = z.infer<typeof SkydiveSettingsSchema>;

export function createDefaultBlackoutZones() {
  return [
    ...DEFAULT_BLACKOUT_APPS.map((app) => ({
      id: `app-${app.toLowerCase().replace(/\s+/g, '-')}`,
      kind: 'app' as const,
      label: app,
      pattern: app,
      enabled: true,
    })),
    ...DEFAULT_BLACKOUT_DOMAINS.map((domain, idx) => ({
      id: `domain-${idx + 1}`,
      kind: 'domain' as const,
      label: domain,
      pattern: domain,
      enabled: true,
    })),
    {
      id: 'password-fields-global',
      kind: 'password-field' as const,
      label: 'All OS Password Fields (AXSecureTextField / PasswordBox)',
      enabled: true,
    },
  ];
}

export const DEFAULT_SKYDIVE_SETTINGS: SkydiveSettings = SkydiveSettingsSchema.parse({
  blackoutZones: createDefaultBlackoutZones(),
});

// ============================================================================
// 5. Complete Reactive OverlayState Snapshot
// ============================================================================

export const OverlayStateSchema = z.object({
  hudState: HudVisualStateSchema,
  controlMode: ControlModeSchema,
  anchor: HudAnchorPositionSchema,
  voiceConnected: z.boolean(),
  micMuted: z.boolean(),
  /** 4 normalized RMS/FFT levels [0..1] driving the 4-bar equalizer. */
  voiceLevels: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  /** Live 2-4 word task summary displayed in compact pill or hanging sub-pill. */
  liveTaskTitle: z.string(),
  /** Current draft or live user transcript inside the bar. */
  inputText: z.string(),
  /** Optional short reply bubble beneath the expanded bar. */
  lastReplyText: z.string().nullable(),
  /** Spatial annotations currently rendered on the click-through overlay. */
  annotations: z.array(GuideAnnotationSchema),
  cursor: CursorStateSchema,
  ripples: z.array(ClickRippleEventSchema),
  pendingConfirm: SafetyConfirmRequestSchema.nullable(),
  usageNotice: UsageNoticeSchema.nullable(),
  tasks: z.array(TaskItemSchema),
  metrics: SessionMetricsSchema,
  settingsOpen: z.boolean(),
  settings: SkydiveSettingsSchema,
  daemonConnected: z.boolean(),
});
export type OverlayState = z.infer<typeof OverlayStateSchema>;

export function createInitialOverlayState(
  overrides?: Partial<OverlayState>,
): OverlayState {
  return {
    hudState: 'expanded-idle',
    controlMode: 'auto',
    anchor: 'top-center',
    voiceConnected: false,
    micMuted: false,
    voiceLevels: [0.05, 0.08, 0.06, 0.04],
    liveTaskTitle: 'Listening',
    inputText: '',
    lastReplyText: null,
    annotations: [],
    cursor: {
      visible: false,
      x: 640,
      y: 400,
      mode: 'idle',
    },
    ripples: [],
    pendingConfirm: null,
    usageNotice: null,
    tasks: [],
    metrics: {
      sessionStartedAtMs: null,
      activeSeconds: 0,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      lastLatencyMs: null,
      currentFps: 1,
      providerLabel: 'Local llama.cpp (LFM3-Omni-2B)',
      modelId: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
    },
    settingsOpen: false,
    settings: DEFAULT_SKYDIVE_SETTINGS,
    daemonConnected: false,
    ...overrides,
  };
}
