import {
  IPC_CHANNELS,
  type ClientToDaemonMessage,
  type DaemonToClientMessage,
  type HudAnchorPosition,
  type OverlayState,
  type Rect,
  type SafetyConfirmDecision,
} from '@libredive/shared';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  DESKTOP_EXTRA_IPC_CHANNELS,
  type DaemonApiFetchRequest,
  type DaemonApiFetchResponse,
  type DesktopActivePanel,
  type DesktopPlatformInfo,
  type DesktopWindowKind,
  type HotkeyEventPayload,
  type LibreDiveDesktopBridge,
  type PillDragPayload,
  type PillResizePayload,
  type WindowBoundsPayload,
} from '../shared-types.js';

function resolveWindowKind(): DesktopWindowKind {
  const arg = process.argv.find((item) => item.startsWith('--libredive-window='));
  const value = arg?.slice('--libredive-window='.length);
  if (value === 'overlay' || value === 'pill' || value === 'confirm') {
    return value;
  }
  return 'pill';
}

function subscribeIpc<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, payload: T) => {
    listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const desktopBridge: LibreDiveDesktopBridge = {
  windowKind: resolveWindowKind(),

  sendCommand(message: ClientToDaemonMessage): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.SEND_TO_DAEMON, message);
  },

  getInitialState(): Promise<OverlayState> {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_INITIAL_STATE);
  },

  onState(listener: (state: OverlayState) => void): () => void {
    return subscribeIpc<OverlayState>(DESKTOP_EXTRA_IPC_CHANNELS.STATE_UPDATED, listener);
  },

  onDaemonEvent(listener: (event: DaemonToClientMessage) => void): () => void {
    return subscribeIpc<DaemonToClientMessage>(IPC_CHANNELS.DAEMON_EVENT, listener);
  },

  onHotkey(listener: (event: HotkeyEventPayload) => void): () => void {
    return subscribeIpc<HotkeyEventPayload>(IPC_CHANNELS.HOTKEY_TRIGGERED, listener);
  },

  onWindowBounds(listener: (payload: WindowBoundsPayload) => void): () => void {
    return subscribeIpc<WindowBoundsPayload>(IPC_CHANNELS.WINDOW_BOUNDS_UPDATED, listener);
  },

  resizePill(payload: PillResizePayload): Promise<Rect> {
    return ipcRenderer.invoke(IPC_CHANNELS.RESIZE_PILL_WINDOW, payload);
  },

  dragPill(payload: PillDragPayload): Promise<{ bounds: Rect; anchor: HudAnchorPosition }> {
    return ipcRenderer.invoke(DESKTOP_EXTRA_IPC_CHANNELS.DRAG_PILL, payload);
  },

  movePillAnchor(anchor: HudAnchorPosition): Promise<Rect> {
    return ipcRenderer.invoke(IPC_CHANNELS.MOVE_PILL_ANCHOR, anchor);
  },

  minimizeHud(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.MINIMIZE_HUD);
  },

  showHud(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.SHOW_HUD);
  },

  openSettings(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.OPEN_SETTINGS);
  },

  closeSettings(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.CLOSE_SETTINGS);
  },

  setActivePanel(panel: DesktopActivePanel): Promise<Rect> {
    return ipcRenderer.invoke(DESKTOP_EXTRA_IPC_CHANNELS.SET_ACTIVE_PANEL, panel);
  },

  submitSafetyDecision(decision: SafetyConfirmDecision): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.SUBMIT_SAFETY_DECISION, decision);
  },

  getPlatformInfo(): Promise<DesktopPlatformInfo> {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_PLATFORM_INFO);
  },

  getAuthToken(): Promise<string | null> {
    return ipcRenderer.invoke(DESKTOP_EXTRA_IPC_CHANNELS.GET_AUTH_TOKEN);
  },

  daemonFetch(request: DaemonApiFetchRequest): Promise<DaemonApiFetchResponse> {
    return ipcRenderer.invoke(DESKTOP_EXTRA_IPC_CHANNELS.DAEMON_FETCH, request);
  },

  getDefaultCalloutColor(): Promise<string | null> {
    return ipcRenderer.invoke(DESKTOP_EXTRA_IPC_CHANNELS.GET_CALLOUT_COLOR);
  },

  setDefaultCalloutColor(color: string | null): Promise<string | null> {
    return ipcRenderer.invoke(DESKTOP_EXTRA_IPC_CHANNELS.SET_CALLOUT_COLOR, color);
  },

  onCalloutColorChanged(listener: (color: string | null) => void): () => void {
    return subscribeIpc<string | null>(DESKTOP_EXTRA_IPC_CHANNELS.CALLOUT_COLOR_UPDATED, listener);
  },

  reportBounds(windowKind: DesktopWindowKind, rect: Rect): Promise<void> {
    return ipcRenderer.invoke(DESKTOP_EXTRA_IPC_CHANNELS.REPORT_BOUNDS, { windowKind, rect });
  },

  quitApp(): Promise<void> {
    return ipcRenderer.invoke(IPC_CHANNELS.QUIT_APP);
  },
};

contextBridge.exposeInMainWorld('librediveDesktop', desktopBridge);
contextBridge.exposeInMainWorld('libredive', desktopBridge);
