import { z } from 'zod';
import { AccessibilityElementSchema, ComputerActionSchema, PointSchema } from './actions.js';
import { ControlModeSchema } from './driver.js';
import {
  ClickRippleEventSchema,
  CursorStateSchema,
  GuideAnnotationSchema,
  HudAnchorPositionSchema,
  HudVisualStateSchema,
  OverlayStateSchema,
  SafetyConfirmDecisionSchema,
  SafetyConfirmRequestSchema,
  SkydiveSettingsSchema,
  UsageNoticeSchema,
} from './overlay.js';
import {
  DiscoveredModelSchema,
  ProviderHealthStatusSchema,
  RouterPresetIdSchema,
} from './providers.js';

// ============================================================================
// 1. Client (Electron / Web Sandbox) -> Core Daemon Protocol Messages
// ============================================================================

export const ClientToDaemonMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('submit_prompt'),
    prompt: z.string().min(1),
    mode: ControlModeSchema.optional(),
    source: z.enum(['text', 'voice', 'demo']).default('text'),
  }),
  z.object({
    type: z.literal('start_voice'),
    sampleRateHz: z.number().int().positive().default(16_000),
  }),
  z.object({
    type: z.literal('stop_voice'),
  }),
  z.object({
    type: z.literal('toggle_voice'),
  }),
  z.object({
    type: z.literal('set_mic_muted'),
    muted: z.boolean(),
  }),
  z.object({
    type: z.literal('audio_chunk'),
    /** Base64-encoded PCM16 mono audio (16 kHz for LFM3-Omni / Gemini Live). */
    pcm16Base64: z.string(),
    sampleRateHz: z.number().int().positive().default(16_000),
  }),
  z.object({
    type: z.literal('stop_action'),
    /** Keep voice connected when stopping only the active action (matches Skydive). */
    keepVoiceConnected: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('emergency_stop'),
    reason: z.enum(['double-esc', 'hotkey', 'button', 'takeover']).default('hotkey'),
  }),
  z.object({
    type: z.literal('resume_from_takeover'),
  }),
  z.object({
    type: z.literal('set_control_mode'),
    mode: ControlModeSchema,
  }),
  z.object({
    type: z.literal('set_hud_state'),
    hudState: HudVisualStateSchema,
  }),
  z.object({
    type: z.literal('set_hud_anchor'),
    anchor: HudAnchorPositionSchema,
  }),
  z.object({
    type: z.literal('dismiss_annotation'),
    annotationId: z.string().min(1),
  }),
  z.object({
    type: z.literal('clear_annotations'),
  }),
  z.object({
    type: z.literal('safety_decision'),
    decision: SafetyConfirmDecisionSchema,
  }),
  z.object({
    type: z.literal('usage_continue'),
    action: z.enum(['continue', 'continue-voice', 'stop']),
  }),
  z.object({
    type: z.literal('update_settings'),
    patch: SkydiveSettingsSchema.partial(),
  }),
  z.object({
    type: z.literal('reset_memory'),
  }),
  z.object({
    type: z.literal('discover_providers'),
    includeCloudCatalogs: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('select_preset'),
    presetId: RouterPresetIdSchema,
  }),
  z.object({
    type: z.literal('test_provider'),
    providerId: z.string().min(1),
  }),
  z.object({
    type: z.literal('undo_last_action'),
  }),
  z.object({
    type: z.literal('sandbox_state_sync'),
    activeApp: z.string(),
    elements: z.array(AccessibilityElementSchema),
    screenshotBase64: z.string().optional(),
    logicalWidth: z.number().positive(),
    logicalHeight: z.number().positive(),
  }),
  z.object({
    type: z.literal('test_ai_cursor'),
  }),
  z.object({
    type: z.literal('ping'),
    ts: z.number().int(),
  }),
]);
export type ClientToDaemonMessage = z.infer<typeof ClientToDaemonMessageSchema>;

// ============================================================================
// 2. Core Daemon -> Client (Electron / Web Sandbox) Protocol Messages
// ============================================================================

export const DaemonToClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('state_snapshot'),
    state: OverlayStateSchema,
  }),
  z.object({
    type: z.literal('hud_state_changed'),
    hudState: HudVisualStateSchema,
    liveTaskTitle: z.string().optional(),
  }),
  z.object({
    type: z.literal('task_title_updated'),
    title: z.string(),
  }),
  z.object({
    type: z.literal('voice_levels'),
    levels: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  }),
  z.object({
    type: z.literal('transcript_delta'),
    role: z.enum(['user', 'assistant']),
    delta: z.string(),
    isFinal: z.boolean().default(false),
  }),
  z.object({
    type: z.literal('callout_stream_start'),
    id: z.string().min(1),
    x: z.number(),
    y: z.number(),
    bgColor: z.string().optional(),
    textColor: z.string().optional(),
    arrowTo: PointSchema.optional(),
    stepNumber: z.number().int().positive().optional(),
  }),
  z.object({
    type: z.literal('callout_stream_delta'),
    id: z.string().min(1),
    delta: z.string(),
  }),
  z.object({
    type: z.literal('callout_stream_end'),
    id: z.string().min(1),
  }),
  z.object({
    type: z.literal('annotation_upsert'),
    annotation: GuideAnnotationSchema,
  }),
  z.object({
    type: z.literal('annotation_remove'),
    annotationId: z.string().min(1),
  }),
  z.object({
    type: z.literal('annotations_clear'),
  }),
  z.object({
    type: z.literal('cursor_update'),
    cursor: CursorStateSchema,
  }),
  z.object({
    type: z.literal('click_ripple'),
    ripple: ClickRippleEventSchema,
  }),
  z.object({
    type: z.literal('safety_confirm_request'),
    request: SafetyConfirmRequestSchema,
  }),
  z.object({
    type: z.literal('safety_confirm_resolved'),
    requestId: z.string().min(1),
    decision: z.enum(['approve', 'deny', 'always-allow-session']),
  }),
  z.object({
    type: z.literal('usage_notice'),
    notice: UsageNoticeSchema.nullable(),
  }),
  z.object({
    type: z.literal('providers_discovered'),
    health: z.array(ProviderHealthStatusSchema),
    models: z.array(DiscoveredModelSchema),
  }),
  z.object({
    type: z.literal('settings_updated'),
    settings: SkydiveSettingsSchema,
  }),
  z.object({
    type: z.literal('action_executed'),
    action: ComputerActionSchema,
    ok: z.boolean(),
    latencyMs: z.number().nonnegative(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal('takeover_triggered'),
    reason: z.enum(['mouse-move', 'keyboard-input', 'double-esc', 'emergency-hotkey']),
    timestampMs: z.number().int(),
  }),
  z.object({
    type: z.literal('audio_output_chunk'),
    /** Base64-encoded PCM16 audio output (24 kHz for LFM3-Omni / Gemini / Kokoro). */
    pcm16Base64: z.string(),
    sampleRateHz: z.number().int().positive().default(24_000),
  }),
  z.object({
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
    recoverable: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('pong'),
    ts: z.number().int(),
  }),
]);
export type DaemonToClientMessage = z.infer<typeof DaemonToClientMessageSchema>;

// ============================================================================
// 3. Safe Runtime Parsers
// ============================================================================

export function parseClientMessage(raw: unknown): ClientToDaemonMessage {
  const input = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return ClientToDaemonMessageSchema.parse(input);
}

export function parseDaemonMessage(raw: unknown): DaemonToClientMessage {
  const input = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return DaemonToClientMessageSchema.parse(input);
}
