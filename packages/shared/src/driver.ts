import { z } from 'zod';
import type { AccessibilityElement, MouseButton, Point, Rect } from './actions.js';
import { RectSchema } from './actions.js';

export const PlatformKindSchema = z.enum(['darwin', 'win32', 'linux', 'sandbox']);
export type PlatformKind = z.infer<typeof PlatformKindSchema>;

export const ControlModeSchema = z.enum(['auto', 'act', 'guide', 'background', 'dry-run']);
export type ControlMode = z.infer<typeof ControlModeSchema>;

/** Matches exact Skydive UI dropdown values: Automatic / Always / Never */
export const KeepFocusModeSchema = z.enum(['automatic', 'always', 'never']);
export type KeepFocusMode = z.infer<typeof KeepFocusModeSchema>;
export const FocusPolicySchema = KeepFocusModeSchema;
export type FocusPolicy = KeepFocusMode;

/** Matches Skydive's Deliberate / Balanced / Fast + LibreDive Step-by-Step / Instant */
export const MouseSpeedSchema = z.enum([
  'step-by-step',
  'deliberate',
  'balanced',
  'fast',
  'instant',
]);
export type MouseSpeed = z.infer<typeof MouseSpeedSchema>;

/** Matches exact Skydive UI dropdown values: Default / Fastest */
export const ModelSpeedSchema = z.enum(['default', 'fastest']);
export type ModelSpeed = z.infer<typeof ModelSpeedSchema>;

export const VoiceActivationModeSchema = z.enum([
  'push-to-talk',
  'vad-wake-word',
  'smart-turn-end',
  'speculative-duplex',
]);
export type VoiceActivationMode = z.infer<typeof VoiceActivationModeSchema>;

export const BlackoutZoneSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['app', 'domain', 'region', 'password-field']),
  label: z.string().min(1),
  pattern: z.string().optional(),
  rect: RectSchema.optional(),
  enabled: z.boolean().default(true),
});
export type BlackoutZone = z.infer<typeof BlackoutZoneSchema>;

export const DirtyRectSchema = RectSchema.extend({
  madScore: z.number().nonnegative(),
});
export type DirtyRect = z.infer<typeof DirtyRectSchema>;

export interface CapturedFrame {
  id: string;
  timestampMs: number;
  base64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  width: number;
  height: number;
  logicalWidth: number;
  logicalHeight: number;
  dpiScale: number;
  /** 64-bit hex perceptual dHash for ultra-fast duplicate frame suppression. */
  dHash: string;
  /** Ratio [0..1] of 64x36 tiles changed since previous frame. */
  diffRatio: number;
  dirtyRects: DirtyRect[];
  /** Screen rects masked out in solid black before leaving capture memory. */
  redactedZones: Rect[];
  /** Optional raw 64x36 grayscale luminance buffer (2,304 bytes) for sub-ms diffing. */
  lumaGrid64x36?: Uint8Array;
}

export interface ForegroundWindowInfo {
  pid: number;
  windowId: string;
  title: string;
  appName: string;
  isSensitive: boolean;
  url?: string;
  bounds?: Rect;
}

export interface PermissionsReport {
  screen: boolean;
  accessibility: boolean;
  microphone: boolean;
  notes: string[];
}

export type ActionDeliveryPath = 'a11y' | 'background' | 'foreground' | 'cdp' | 'sandbox';

export interface ActionResult {
  ok: boolean;
  actionKind: string;
  latencyMs: number;
  delivery?: ActionDeliveryPath;
  error?: string;
  staleAborted?: boolean;
  cursorPosition?: Point;
}

export interface TakeoverEvent {
  reason: 'mouse-move' | 'keyboard-input' | 'double-esc' | 'emergency-hotkey';
  timestampMs: number;
  displacementPx?: number;
  key?: string;
}

export interface CaptureFrameOptions {
  excludeWindows?: number[];
  roi?: Rect;
  maxDim?: number;
  quality?: number;
  blackoutZones?: BlackoutZone[];
}

/**
 * Unified OS DesktopDriver contract implemented per platform:
 * - macOS: AXUIElement + CGEventPostToPid + ScreenCaptureKit
 * - Windows: IUIAutomation + SendInput/PostMessage + WGC/DXGI
 * - Linux: AT-SPI2 + XTest/xdotool + CDP + ffmpeg/mss + Wayland portal
 * - Sandbox: Deterministic virtual DOM desktop driver for Web Sandbox & tests
 *
 * CRITICAL INVARIANT: All synthetic mouse/keyboard events MUST be tagged with
 * AGENT_EVENT_MAGIC (0x534B5944) or tracked in expectedCursorState on X11.
 */
export interface DesktopDriver {
  readonly platform: PlatformKind;
  checkPermissions(): Promise<PermissionsReport>;

  // Perception
  captureFrame(opts?: CaptureFrameOptions): Promise<CapturedFrame>;
  getAccessibilityTree(opts?: { pid?: number; maxDepth?: number }): Promise<AccessibilityElement[]>;
  getForegroundWindow(): Promise<ForegroundWindowInfo>;
  getCursorPosition(): Promise<Point>;

  // Actuation
  invokeElement(
    elementId: number,
    action: 'press' | 'focus' | 'setValue',
    value?: string,
  ): Promise<ActionResult>;
  click(
    x: number,
    y: number,
    opts?: {
      button?: MouseButton;
      clicks?: 1 | 2 | 3;
      delivery?: 'background' | 'foreground';
      targetPid?: number;
    },
  ): Promise<ActionResult>;
  moveCursor(x: number, y: number): Promise<ActionResult>;
  drag(from: Point, to: Point, opts?: { durationMs?: number }): Promise<ActionResult>;
  scroll(
    x: number,
    y: number,
    dx: number,
    dy: number,
    opts?: { targetPid?: number },
  ): Promise<ActionResult>;
  typeText(
    text: string,
    opts?: { targetPid?: number; useClipboardPaste?: boolean },
  ): Promise<ActionResult>;
  hotkey(keys: string[], opts?: { targetPid?: number }): Promise<ActionResult>;
  launchApp(appOrUrl: string): Promise<ActionResult>;

  // Focus, Safety & Whitelisting
  focusWindow(windowId: string | number): Promise<void>;
  setTakeoverWhitelistRects?(rects: Rect[]): void;
  onPhysicalTakeover?(handler: (event: TakeoverEvent) => void): () => void;
  releaseAllHeldInputs(): Promise<void>;
}
