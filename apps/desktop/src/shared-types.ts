import type {
  ClientToDaemonMessage,
  DaemonToClientMessage,
  HudAnchorPosition,
  OverlayState,
  PermissionsReport,
  PlatformKind,
  Rect,
  SafetyConfirmDecision,
} from '@libredive/shared';

export type DesktopWindowKind = 'overlay' | 'pill' | 'confirm';

export type PillDragPhase = 'start' | 'move' | 'end';

export interface PillDragPayload {
  phase: PillDragPhase;
  /** Screen X coordinate of pointer during drag. */
  screenX: number;
  /** Screen Y coordinate of pointer during drag. */
  screenY: number;
}

export interface PillResizePayload {
  width: number;
  height: number;
  /** Optional smooth animation hint for macOS/Win bounds updates. */
  animate?: boolean;
}

export type DesktopActivePanel = 'pill' | 'settings' | 'onboarding' | 'timeline' | 'shortcuts';

export interface HotkeyEventPayload {
  action:
    | 'toggle-hud'
    | 'toggle-voice'
    | 'emergency-stop'
    | 'open-settings'
    | 'open-onboarding'
    | 'open-timeline'
    | 'open-shortcuts';
  accelerator: string;
  timestampMs: number;
}

export interface WindowBoundsPayload {
  window: DesktopWindowKind;
  bounds: Rect;
  visible: boolean;
  whitelistRects: Rect[];
}

export interface DesktopPlatformInfo {
  platform: PlatformKind;
  arch: string;
  electronVersion: string;
  isWayland: boolean;
  isXvfb: boolean;
  softwareGl: boolean;
  contentProtectionMode: 'wda-exclude-from-capture' | 'ns-window-sharing-none' | 'x11-mask-fallback';
  hasNonActivatingPanel: boolean;
  openShortcut: string;
  voiceShortcut: string;
  emergencyStopShortcut: string;
  permissions: PermissionsReport;
  daemonWsUrl: string;
  daemonHttpUrl: string;
  demoMode: boolean;
}

export interface DaemonApiFetchRequest {
  /** Daemon REST path starting with `/` (e.g. `/api/tools`, `/api/routines`). */
  path: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  timeoutMs?: number;
}

export interface DaemonApiFetchResponse {
  ok: boolean;
  status: number;
  data?: unknown;
  text?: string;
}

/**
 * Typed bridge exposed by `src/preload/index.ts` via `contextBridge.exposeInMainWorld`
 * under `window.librediveDesktop` (and aliased as `window.libredive`).
 */
export interface LibreDiveDesktopBridge {
  readonly windowKind: DesktopWindowKind;
  sendCommand(message: ClientToDaemonMessage): Promise<void>;
  getInitialState(): Promise<OverlayState>;
  onState(listener: (state: OverlayState) => void): () => void;
  onDaemonEvent(listener: (event: DaemonToClientMessage) => void): () => void;
  onHotkey(listener: (event: HotkeyEventPayload) => void): () => void;
  onWindowBounds(listener: (payload: WindowBoundsPayload) => void): () => void;
  resizePill(payload: PillResizePayload): Promise<Rect>;
  dragPill(payload: PillDragPayload): Promise<{ bounds: Rect; anchor: HudAnchorPosition }>;
  movePillAnchor(anchor: HudAnchorPosition): Promise<Rect>;
  minimizeHud(): Promise<void>;
  showHud(): Promise<void>;
  openSettings(): Promise<void>;
  closeSettings(): Promise<void>;
  setActivePanel(panel: DesktopActivePanel): Promise<Rect>;
  submitSafetyDecision(decision: SafetyConfirmDecision): Promise<void>;
  getPlatformInfo(): Promise<DesktopPlatformInfo>;
  getAuthToken(): Promise<string | null>;
  daemonFetch(request: DaemonApiFetchRequest): Promise<DaemonApiFetchResponse>;
  getDefaultCalloutColor(): Promise<string | null>;
  setDefaultCalloutColor(color: string | null): Promise<string | null>;
  onCalloutColorChanged(listener: (color: string | null) => void): () => void;
  reportBounds(windowKind: DesktopWindowKind, rect: Rect): Promise<void>;
  quitApp(): Promise<void>;
}

/**
 * Additional desktop-internal IPC channels complementing locked `IPC_CHANNELS`
 * in `@libredive/shared`.
 */
export const DESKTOP_EXTRA_IPC_CHANNELS = {
  STATE_UPDATED: 'libredive:state:updated',
  DRAG_PILL: 'libredive:pill:drag',
  REPORT_BOUNDS: 'libredive:window:report-bounds',
  SET_ACTIVE_PANEL: 'libredive:panel:set',
  GET_AUTH_TOKEN: 'libredive:daemon:auth-token',
  DAEMON_FETCH: 'libredive:daemon:fetch',
  GET_CALLOUT_COLOR: 'libredive:callout-color:get',
  SET_CALLOUT_COLOR: 'libredive:callout-color:set',
  CALLOUT_COLOR_UPDATED: 'libredive:callout-color:updated',
} as const;

declare global {
  interface Window {
    librediveDesktop?: LibreDiveDesktopBridge;
    libredive?: LibreDiveDesktopBridge;
  }
}
