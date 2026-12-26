/**
 * @libredive/desktop — Electron 34+ 3-Window Desktop Shell Entrypoint.
 *
 * - Window 1: OverlayWindow (fullscreen, transparent, focusable:false, setIgnoreMouseEvents(true), setContentProtection(true))
 * - Window 2: PillWindow (top-center floating capsule, macOS type:'panel', dynamic setBounds, drag-to-corner, setContentProtection(true))
 * - Window 3: ConfirmWindow (on-demand safety popover, auto-whitelisted in Takeover Monitor, setContentProtection(true))
 */
import { DEFAULT_DAEMON_WS_URL, IPC_CHANNELS } from '@libredive/shared';
import { startDesktopApp } from './main/index.js';

export const DESKTOP_BOOTSTRAP_INFO = {
  daemonWsUrl: DEFAULT_DAEMON_WS_URL,
  ipcChannels: IPC_CHANNELS,
} as const;

// Auto-start only when running inside the Electron runtime (safe to import in Node tests).
if (typeof process !== 'undefined' && process.versions?.electron) {
  void startDesktopApp(process.argv).catch((error) => {
    console.error('[desktop] Fatal startup error:', error);
    process.exit(1);
  });
}
