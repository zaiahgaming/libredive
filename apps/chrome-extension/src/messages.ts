import type {
  BridgeConnectionState,
  DomAction,
  DomActionResult,
  DomExtractionResult,
} from '@libredive/browser-bridge';
import type { Rect } from '@libredive/shared';
import { DEFAULT_DAEMON_PORT } from '@libredive/shared';
import {
  DEFAULT_PRIVACY_BLACKOUT_CONFIG,
  type PrivacyBlackoutConfig,
} from './privacy-policy.js';

export const STORAGE_KEYS = {
  PRIVACY_SHIELD_ENABLED: 'libredive_privacy_shield_enabled',
  PRIVACY_BLACKOUT_CONFIG: 'libredive_privacy_blackout_config',
  DAEMON_PORT: 'libredive_daemon_port',
  DAEMON_AUTH_TOKEN: 'libredive_daemon_auth_token',
  DAEMON_STATE: 'libredive_daemon_state',
  LAST_TAB_STATS: 'libredive_last_tab_stats',
} as const;

export interface ActiveTabStats {
  tabId: number | null;
  url: string;
  title: string;
  elementCount: number;
  sensitiveCount: number;
  blackoutZoneCount: number;
  pageBlackedOut: boolean;
  pageBlackoutReason?: string;
  extractionMs: number;
  updatedAtMs: number;
}

export interface PushSnapshotResult {
  ok: boolean;
  pushedToDaemon: boolean;
  stats: ActiveTabStats | null;
  pushedAtMs: number;
  error?: string;
}

export interface ExtensionPopupState {
  daemonState: BridgeConnectionState;
  daemonPort: number;
  daemonUrl: string;
  usingFallback: boolean;
  hasAuthToken: boolean;
  privacyShieldEnabled: boolean;
  privacyConfig: PrivacyBlackoutConfig;
  tabStats: ActiveTabStats | null;
}

export const DEFAULT_POPUP_STATE: ExtensionPopupState = {
  daemonState: 'disconnected',
  daemonPort: DEFAULT_DAEMON_PORT,
  daemonUrl: `ws://127.0.0.1:${DEFAULT_DAEMON_PORT}/ws/browser`,
  usingFallback: false,
  hasAuthToken: false,
  privacyShieldEnabled: true,
  privacyConfig: DEFAULT_PRIVACY_BLACKOUT_CONFIG,
  tabStats: null,
};

export interface HighlightPayload {
  selector?: string;
  elementId?: number;
  bounds?: Rect;
  label?: string;
  stepNumber?: number;
  color?: string;
  durationMs?: number;
}

/** Messages sent from background SW or popup -> content script */
export type ContentScriptRequest =
  | { type: 'LIBREDIVE_EXTRACT_DOM'; includeShadowDom?: boolean; maxElements?: number }
  | { type: 'LIBREDIVE_EXECUTE_ACTION'; action: DomAction }
  | { type: 'LIBREDIVE_HIGHLIGHT'; payload: HighlightPayload }
  | { type: 'LIBREDIVE_CLEAR_HIGHLIGHTS' }
  | { type: 'LIBREDIVE_SET_PRIVACY_SHIELD'; enabled: boolean }
  | {
      type: 'LIBREDIVE_UPDATE_PRIVACY_POLICY';
      enabled: boolean;
      config: PrivacyBlackoutConfig;
    }
  | { type: 'LIBREDIVE_GET_PAGE_STATS' };

/** Messages sent from popup or content script -> background SW */
export type BackgroundRequest =
  | { type: 'LIBREDIVE_GET_STATUS' }
  | { type: 'LIBREDIVE_RECONNECT_DAEMON' }
  | { type: 'LIBREDIVE_SET_AUTH_TOKEN'; token: string }
  | { type: 'LIBREDIVE_TOGGLE_PRIVACY_SHIELD'; enabled: boolean }
  | { type: 'LIBREDIVE_UPDATE_PRIVACY_CONFIG'; config: PrivacyBlackoutConfig }
  | { type: 'LIBREDIVE_SCAN_ACTIVE_TAB' }
  | { type: 'LIBREDIVE_PUSH_PAGE_SNAPSHOT' }
  | { type: 'LIBREDIVE_OPEN_SKYDIVE' }
  | { type: 'LIBREDIVE_CONTENT_READY'; stats: ActiveTabStats };

export type ContentScriptResponse =
  | { ok: true; extraction: DomExtractionResult }
  | { ok: true; actionResult: DomActionResult }
  | { ok: true; stats: ActiveTabStats }
  | { ok: true; highlighted?: boolean; cleared?: boolean; privacyShieldEnabled?: boolean }
  | { ok: false; error: string };
