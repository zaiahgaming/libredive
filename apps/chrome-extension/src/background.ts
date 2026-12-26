import {
  BROWSER_BRIDGE_WS_PATH,
  BrowserBridgeClient,
  evaluateOriginPrivacy,
  type BridgeConnectionState,
  type DaemonToExtensionMessage,
  type DomExtractionResult,
} from '@libredive/browser-bridge';
import { DEFAULT_DAEMON_HOST, DEFAULT_DAEMON_PORT } from '@libredive/shared';
import {
  DEFAULT_POPUP_STATE,
  STORAGE_KEYS,
  type ActiveTabStats,
  type BackgroundRequest,
  type ContentScriptRequest,
  type ContentScriptResponse,
  type ExtensionPopupState,
  type PushSnapshotResult,
} from './messages.js';
import {
  buildOriginPolicyFromConfig,
  DEFAULT_PRIVACY_BLACKOUT_CONFIG,
  sanitizePrivacyBlackoutConfig,
  type PrivacyBlackoutConfig,
} from './privacy-policy.js';

const KEEPALIVE_ALARM_NAME = 'libredive-daemon-keepalive';
const KEEPALIVE_PERIOD_MINUTES = 0.5;

// Ephemeral connection handle — recreated automatically on SW wake & alarm ticks.
// All durable state lives in chrome.storage.local / chrome.storage.session.
let bridgeClient: BrowserBridgeClient | null = null;

// ============================================================================
// Storage Helpers (MV3 Service-Worker Safe)
// ============================================================================

async function getStoredSettings(): Promise<{
  privacyShieldEnabled: boolean;
  privacyConfig: PrivacyBlackoutConfig;
  daemonPort: number;
  daemonAuthToken: string;
}> {
  const data = await chrome.storage.local.get({
    [STORAGE_KEYS.PRIVACY_SHIELD_ENABLED]: true,
    [STORAGE_KEYS.PRIVACY_BLACKOUT_CONFIG]: DEFAULT_PRIVACY_BLACKOUT_CONFIG,
    [STORAGE_KEYS.DAEMON_PORT]: DEFAULT_DAEMON_PORT,
    [STORAGE_KEYS.DAEMON_AUTH_TOKEN]: '',
  });
  const rawPort = data[STORAGE_KEYS.DAEMON_PORT];
  const rawToken = data[STORAGE_KEYS.DAEMON_AUTH_TOKEN];
  return {
    privacyShieldEnabled: Boolean(data[STORAGE_KEYS.PRIVACY_SHIELD_ENABLED]),
    privacyConfig: sanitizePrivacyBlackoutConfig(data[STORAGE_KEYS.PRIVACY_BLACKOUT_CONFIG]),
    daemonPort: typeof rawPort === 'number' ? rawPort : DEFAULT_DAEMON_PORT,
    daemonAuthToken: typeof rawToken === 'string' ? rawToken.trim() : '',
  };
}

async function persistDaemonStatus(
  state: BridgeConnectionState,
  activeUrl: string,
  usingFallback: boolean,
): Promise<void> {
  await chrome.storage.session.set({
    [STORAGE_KEYS.DAEMON_STATE]: { state, activeUrl, usingFallback, updatedAtMs: Date.now() },
  });
  await updateActionBadge(state);
}

async function persistLastTabStats(stats: ActiveTabStats): Promise<void> {
  await chrome.storage.session.set({ [STORAGE_KEYS.LAST_TAB_STATS]: stats });
}

async function readPopupState(): Promise<ExtensionPopupState> {
  const { privacyShieldEnabled, privacyConfig, daemonPort, daemonAuthToken } =
    await getStoredSettings();
  const sessionData = await chrome.storage.session.get([
    STORAGE_KEYS.DAEMON_STATE,
    STORAGE_KEYS.LAST_TAB_STATS,
  ]);
  const daemonInfo = sessionData[STORAGE_KEYS.DAEMON_STATE] as
    | { state?: BridgeConnectionState; activeUrl?: string; usingFallback?: boolean }
    | undefined;
  const tabStats = (sessionData[STORAGE_KEYS.LAST_TAB_STATS] as ActiveTabStats | undefined) ?? null;

  const liveMetrics = bridgeClient?.getMetrics();
  return {
    daemonState: liveMetrics?.state ?? daemonInfo?.state ?? DEFAULT_POPUP_STATE.daemonState,
    daemonPort,
    daemonUrl:
      liveMetrics?.activeUrl ??
      daemonInfo?.activeUrl ??
      `ws://${DEFAULT_DAEMON_HOST}:${daemonPort}${BROWSER_BRIDGE_WS_PATH}`,
    usingFallback: liveMetrics?.usingFallback ?? daemonInfo?.usingFallback ?? false,
    hasAuthToken: Boolean(daemonAuthToken),
    privacyShieldEnabled,
    privacyConfig,
    tabStats,
  };
}

async function updateActionBadge(state: BridgeConnectionState, tabBlackedOut = false): Promise<void> {
  try {
    if (tabBlackedOut) {
      await chrome.action.setBadgeText({ text: 'SHD' });
      await chrome.action.setBadgeBackgroundColor({ color: '#6E56CF' });
      return;
    }
    if (state === 'connected') {
      await chrome.action.setBadgeText({ text: 'ON' });
      await chrome.action.setBadgeBackgroundColor({ color: '#0088F0' });
    } else if (state === 'connecting' || state === 'reconnecting') {
      await chrome.action.setBadgeText({ text: '...' });
      await chrome.action.setBadgeBackgroundColor({ color: '#F59E0B' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // Ignore badge errors during browser shutdown
  }
}

// ============================================================================
// Tab Messaging with Programmatic Injection Fallback
// ============================================================================

async function resolveTargetTab(explicitTabId?: number): Promise<chrome.tabs.Tab | null> {
  if (explicitTabId !== undefined) {
    try {
      return await chrome.tabs.get(explicitTabId);
    } catch {
      return null;
    }
  }
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (activeTab && activeTab.url && !activeTab.url.startsWith('chrome-extension://')) {
    return activeTab;
  }
  // If the popup was opened directly as an extension tab (e.g. inspection/testing),
  // target the most recent web tab in the current window instead of our own popup page.
  const allTabs = await chrome.tabs.query({ lastFocusedWindow: true });
  const webTab = allTabs.find(
    (t) => typeof t.url === 'string' && (t.url.startsWith('http://') || t.url.startsWith('https://')),
  );
  return webTab ?? activeTab ?? null;
}

async function sendToTabContentScript(
  tabId: number,
  message: ContentScriptRequest,
): Promise<ContentScriptResponse> {
  try {
    return await chrome.tabs.sendMessage<ContentScriptResponse>(tabId, message);
  } catch {
    // Content script not injected yet (e.g. tab open before extension installed).
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js'],
      });
      return await chrome.tabs.sendMessage<ContentScriptResponse>(tabId, message);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach content script on tab',
      };
    }
  }
}

function extractionToStats(tabId: number, extraction: DomExtractionResult): ActiveTabStats {
  return {
    tabId,
    url: extraction.url,
    title: extraction.title,
    elementCount: extraction.elements.length,
    sensitiveCount: extraction.elements.filter((e) => e.isSensitive).length,
    blackoutZoneCount: extraction.blackoutZones.length,
    pageBlackedOut: extraction.pageBlackedOut,
    pageBlackoutReason: extraction.pageBlackoutReason,
    extractionMs: extraction.extractionMs,
    updatedAtMs: Date.now(),
  };
}

// ============================================================================
// Daemon WebSocket Bridge Lifecycle
// ============================================================================

async function ensureKeepaliveAlarm(): Promise<void> {
  const existing = await chrome.alarms.get(KEEPALIVE_ALARM_NAME);
  if (!existing) {
    await chrome.alarms.create(KEEPALIVE_ALARM_NAME, {
      periodInMinutes: KEEPALIVE_PERIOD_MINUTES,
    });
  }
}

async function ensureDaemonConnection(forceReconnect = false): Promise<void> {
  const { daemonPort, daemonAuthToken } = await getStoredSettings();
  const primaryUrl = `ws://${DEFAULT_DAEMON_HOST}:${daemonPort}${BROWSER_BRIDGE_WS_PATH}`;
  const fallbackUrl = `ws://${DEFAULT_DAEMON_HOST}:${daemonPort}/ws`;

  if (bridgeClient && !forceReconnect) {
    bridgeClient.setAuthToken(daemonAuthToken || null);
    const state = bridgeClient.getState();
    if (state === 'connected' || state === 'connecting') {
      return;
    }
    bridgeClient.connect();
    return;
  }

  if (bridgeClient) {
    bridgeClient.disconnect();
  }

  const version = chrome.runtime.getManifest().version || '0.1.0';
  bridgeClient = new BrowserBridgeClient({
    url: primaryUrl,
    fallbackUrl,
    authToken: daemonAuthToken || null,
    extensionVersion: version,
    browserName: 'chrome',
    autoReconnect: true,
    backoff: { initialDelayMs: 1000, maxDelayMs: 20_000, factor: 2, jitterRatio: 0.2 },
    onStateChange: (state, activeUrl) => {
      const usingFallback = bridgeClient?.getMetrics().usingFallback ?? false;
      void persistDaemonStatus(state, activeUrl, usingFallback);
    },
    onMessage: (message) => {
      void handleDaemonMessage(message);
    },
  });

  bridgeClient.connect();
}

async function handleDaemonMessage(msg: DaemonToExtensionMessage): Promise<void> {
  switch (msg.type) {
    case 'request_dom_snapshot': {
      const tab = await resolveTargetTab(msg.tabId);
      if (!tab?.id) return;

      const { privacyShieldEnabled, privacyConfig } = await getStoredSettings();
      const originPolicy = buildOriginPolicyFromConfig(privacyConfig, privacyShieldEnabled);
      const tabUrl = tab.url ?? '';
      const privacy = evaluateOriginPrivacy(tabUrl, originPolicy);
      if (privacy.blackedOut) {
        const stats: ActiveTabStats = {
          tabId: tab.id,
          url: tabUrl,
          title: tab.title ?? '',
          elementCount: 0,
          sensitiveCount: 0,
          blackoutZoneCount: 1,
          pageBlackedOut: true,
          pageBlackoutReason: privacy.reason,
          extractionMs: 0,
          updatedAtMs: Date.now(),
        };
        await persistLastTabStats(stats);
        await updateActionBadge(bridgeClient?.getState() ?? 'disconnected', true);
        bridgeClient?.send({
          type: 'dom_snapshot',
          requestId: msg.requestId,
          tabId: tab.id,
          url: tabUrl,
          title: tab.title ?? '',
          viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
          elements: [],
          selectors: {},
          blackoutZones: [
            {
              id: `domain-blackout-${privacy.hostname ?? 'blocked'}`,
              kind: 'domain',
              label: privacy.reason ?? 'Protected sensitive domain',
              pattern: privacy.matchedPattern,
              enabled: true,
            },
          ],
          pageBlackedOut: true,
          pageBlackoutReason: privacy.reason,
          extractionMs: 0,
          timestampMs: Date.now(),
        });
        return;
      }

      const resp = await sendToTabContentScript(tab.id, {
        type: 'LIBREDIVE_EXTRACT_DOM',
        includeShadowDom: msg.includeShadowDom,
        maxElements: msg.maxElements,
      });

      if (resp.ok && 'extraction' in resp) {
        const ex = resp.extraction;
        await persistLastTabStats(extractionToStats(tab.id, ex));
        await updateActionBadge(bridgeClient?.getState() ?? 'disconnected', ex.pageBlackedOut);
        bridgeClient?.send({
          type: 'dom_snapshot',
          requestId: msg.requestId,
          tabId: tab.id,
          url: ex.url,
          title: ex.title,
          viewport: ex.viewport,
          elements: ex.accessibilityElements,
          selectors: ex.selectors,
          blackoutZones: ex.blackoutZones,
          pageBlackedOut: ex.pageBlackedOut,
          pageBlackoutReason: ex.pageBlackoutReason,
          extractionMs: ex.extractionMs,
          timestampMs: Date.now(),
        });
      }
      return;
    }

    case 'execute_dom_action': {
      const tab = await resolveTargetTab(msg.tabId);
      if (!tab?.id) {
        bridgeClient?.send({
          type: 'dom_action_result',
          requestId: msg.requestId,
          tabId: msg.tabId ?? 0,
          ok: false,
          actionKind: msg.action.kind,
          latencyMs: 0,
          error: 'No active tab available',
        });
        return;
      }

      const resp = await sendToTabContentScript(tab.id, {
        type: 'LIBREDIVE_EXECUTE_ACTION',
        action: msg.action,
      });

      if (resp.ok && 'actionResult' in resp) {
        bridgeClient?.send({
          type: 'dom_action_result',
          requestId: msg.requestId,
          tabId: tab.id,
          ok: resp.actionResult.ok,
          actionKind: resp.actionResult.actionKind,
          latencyMs: resp.actionResult.latencyMs,
          error: resp.actionResult.error,
          cursorPosition: resp.actionResult.cursorPosition,
        });
      } else {
        bridgeClient?.send({
          type: 'dom_action_result',
          requestId: msg.requestId,
          tabId: tab.id,
          ok: false,
          actionKind: msg.action.kind,
          latencyMs: 0,
          error: resp.ok ? 'Unexpected response' : resp.error,
        });
      }
      return;
    }

    case 'highlight_element': {
      const tab = await resolveTargetTab(msg.tabId);
      if (!tab?.id) return;
      await sendToTabContentScript(tab.id, {
        type: 'LIBREDIVE_HIGHLIGHT',
        payload: {
          selector: msg.selector,
          elementId: msg.elementId,
          bounds: msg.bounds,
          label: msg.label,
          stepNumber: msg.stepNumber,
          color: msg.color,
          durationMs: msg.durationMs,
        },
      });
      return;
    }

    case 'clear_highlights': {
      const tab = await resolveTargetTab(msg.tabId);
      if (!tab?.id) return;
      await sendToTabContentScript(tab.id, { type: 'LIBREDIVE_CLEAR_HIGHLIGHTS' });
      return;
    }

    case 'set_privacy_shield': {
      await chrome.storage.local.set({ [STORAGE_KEYS.PRIVACY_SHIELD_ENABLED]: msg.enabled });
      const { privacyConfig } = await getStoredSettings();
      const tab = await resolveTargetTab(msg.tabId);
      if (tab?.id) {
        await sendToTabContentScript(tab.id, {
          type: 'LIBREDIVE_UPDATE_PRIVACY_POLICY',
          enabled: msg.enabled,
          config: privacyConfig,
        });
      }
      bridgeClient?.send({
        type: 'privacy_shield_status',
        tabId: tab?.id,
        url: tab?.url,
        enabled: msg.enabled,
        pageBlackedOut: false,
        blackoutZoneCount: 0,
      });
      return;
    }

    case 'daemon_welcome':
    case 'browser_ping':
      return;
  }
}

async function scanActiveTabAndNotifyDaemon(): Promise<PushSnapshotResult> {
  const tab = await resolveTargetTab();
  if (!tab?.id) {
    return {
      ok: false,
      pushedToDaemon: false,
      stats: null,
      pushedAtMs: Date.now(),
      error: 'No active web tab available',
    };
  }

  const { privacyShieldEnabled, privacyConfig } = await getStoredSettings();
  const originPolicy = buildOriginPolicyFromConfig(privacyConfig, privacyShieldEnabled);
  const tabUrl = tab.url ?? '';
  const privacy = evaluateOriginPrivacy(tabUrl, originPolicy);
  if (privacy.blackedOut) {
    const stats: ActiveTabStats = {
      tabId: tab.id,
      url: tabUrl,
      title: tab.title ?? '',
      elementCount: 0,
      sensitiveCount: 0,
      blackoutZoneCount: 1,
      pageBlackedOut: true,
      pageBlackoutReason: privacy.reason,
      extractionMs: 0,
      updatedAtMs: Date.now(),
    };
    await persistLastTabStats(stats);
    await updateActionBadge(bridgeClient?.getState() ?? 'disconnected', true);
    const pushedToDaemon = Boolean(
      bridgeClient?.send({
        type: 'dom_snapshot',
        tabId: tab.id,
        url: tabUrl,
        title: tab.title ?? '',
        viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
        elements: [],
        selectors: {},
        blackoutZones: [
          {
            id: `domain-blackout-${privacy.hostname ?? 'blocked'}`,
            kind: 'domain',
            label: privacy.reason ?? 'Protected sensitive domain',
            pattern: privacy.matchedPattern,
            enabled: true,
          },
        ],
        pageBlackedOut: true,
        pageBlackoutReason: privacy.reason,
        extractionMs: 0,
        timestampMs: Date.now(),
      }),
    );
    return {
      ok: true,
      pushedToDaemon,
      stats,
      pushedAtMs: Date.now(),
    };
  }

  const resp = await sendToTabContentScript(tab.id, {
    type: 'LIBREDIVE_EXTRACT_DOM',
  });
  if (resp.ok && 'extraction' in resp) {
    const ex = resp.extraction;
    const stats = extractionToStats(tab.id, ex);
    await persistLastTabStats(stats);
    await updateActionBadge(bridgeClient?.getState() ?? 'disconnected', ex.pageBlackedOut);
    const pushedToDaemon = Boolean(
      bridgeClient?.send({
        type: 'dom_snapshot',
        tabId: tab.id,
        url: ex.url,
        title: ex.title,
        viewport: ex.viewport,
        elements: ex.accessibilityElements,
        selectors: ex.selectors,
        blackoutZones: ex.blackoutZones,
        pageBlackedOut: ex.pageBlackedOut,
        pageBlackoutReason: ex.pageBlackoutReason,
        extractionMs: ex.extractionMs,
        timestampMs: Date.now(),
      }),
    );
    return {
      ok: true,
      pushedToDaemon,
      stats,
      pushedAtMs: Date.now(),
    };
  }

  return {
    ok: false,
    pushedToDaemon: false,
    stats: null,
    pushedAtMs: Date.now(),
    error: resp.ok ? 'Unexpected content script response' : resp.error,
  };
}

// ============================================================================
// Top-Level Synchronous MV3 Event Listeners
// ============================================================================

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    const current = await chrome.storage.local.get(STORAGE_KEYS.PRIVACY_SHIELD_ENABLED);
    if (current[STORAGE_KEYS.PRIVACY_SHIELD_ENABLED] === undefined) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.PRIVACY_SHIELD_ENABLED]: true,
        [STORAGE_KEYS.DAEMON_PORT]: DEFAULT_DAEMON_PORT,
      });
    }
    await ensureKeepaliveAlarm();
    await ensureDaemonConnection();
  })();
});

chrome.runtime.onStartup.addListener(() => {
  void (async () => {
    await ensureKeepaliveAlarm();
    await ensureDaemonConnection();
  })();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== KEEPALIVE_ALARM_NAME) return;
  void (async () => {
    await ensureDaemonConnection();
    const { privacyShieldEnabled } = await getStoredSettings();
    const tab = await resolveTargetTab();
    if (bridgeClient?.isConnected()) {
      bridgeClient.send({
        type: 'browser_heartbeat',
        ts: Date.now(),
        activeTabId: tab?.id,
        privacyShieldEnabled,
      });
    }
  })();
});

chrome.tabs.onActivated.addListener(() => {
  void scanActiveTabAndNotifyDaemon();
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.active) {
    void scanActiveTabAndNotifyDaemon();
  }
});

chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
  const msg = rawMessage as BackgroundRequest | undefined;
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
    return;
  }

  if (!msg.type.startsWith('LIBREDIVE_')) {
    return;
  }

  (async () => {
    try {
      switch (msg.type) {
        case 'LIBREDIVE_GET_STATUS': {
          await ensureKeepaliveAlarm();
          await ensureDaemonConnection();
          const state = await readPopupState();
          sendResponse({ ok: true, state });
          return;
        }

        case 'LIBREDIVE_RECONNECT_DAEMON': {
          await ensureDaemonConnection(true);
          const state = await readPopupState();
          sendResponse({ ok: true, state });
          return;
        }

        case 'LIBREDIVE_SET_AUTH_TOKEN': {
          const cleaned = typeof msg.token === 'string' ? msg.token.trim() : '';
          await chrome.storage.local.set({
            [STORAGE_KEYS.DAEMON_AUTH_TOKEN]: cleaned,
          });
          await ensureDaemonConnection(true);
          const state = await readPopupState();
          sendResponse({ ok: true, state });
          return;
        }

        case 'LIBREDIVE_TOGGLE_PRIVACY_SHIELD': {
          await chrome.storage.local.set({
            [STORAGE_KEYS.PRIVACY_SHIELD_ENABLED]: msg.enabled,
          });
          const { privacyConfig } = await getStoredSettings();
          const tab = await resolveTargetTab();
          if (tab?.id) {
            await sendToTabContentScript(tab.id, {
              type: 'LIBREDIVE_UPDATE_PRIVACY_POLICY',
              enabled: msg.enabled,
              config: privacyConfig,
            });
          }
          await scanActiveTabAndNotifyDaemon();
          bridgeClient?.send({
            type: 'privacy_shield_status',
            tabId: tab?.id,
            url: tab?.url,
            enabled: msg.enabled,
            pageBlackedOut: false,
            blackoutZoneCount: 0,
          });
          const state = await readPopupState();
          sendResponse({ ok: true, state });
          return;
        }

        case 'LIBREDIVE_UPDATE_PRIVACY_CONFIG': {
          const sanitized = sanitizePrivacyBlackoutConfig(msg.config);
          await chrome.storage.local.set({
            [STORAGE_KEYS.PRIVACY_BLACKOUT_CONFIG]: sanitized,
          });
          const { privacyShieldEnabled } = await getStoredSettings();
          const tab = await resolveTargetTab();
          if (tab?.id) {
            await sendToTabContentScript(tab.id, {
              type: 'LIBREDIVE_UPDATE_PRIVACY_POLICY',
              enabled: privacyShieldEnabled,
              config: sanitized,
            });
          }
          const pushResult = await scanActiveTabAndNotifyDaemon();
          const state = await readPopupState();
          sendResponse({ ok: true, state, pushResult });
          return;
        }

        case 'LIBREDIVE_SCAN_ACTIVE_TAB': {
          const pushResult = await scanActiveTabAndNotifyDaemon();
          const state = await readPopupState();
          sendResponse({ ok: true, stats: pushResult.stats, pushResult, state });
          return;
        }

        case 'LIBREDIVE_PUSH_PAGE_SNAPSHOT': {
          await ensureDaemonConnection();
          const pushResult = await scanActiveTabAndNotifyDaemon();
          const state = await readPopupState();
          sendResponse({ ok: true, pushResult, state });
          return;
        }

        case 'LIBREDIVE_OPEN_SKYDIVE': {
          const { daemonPort, daemonAuthToken } = await getStoredSettings();
          // Ask running daemon to expand Skydive HUD if connected; also ping HTTP status or open companion UI
          let openedHud = false;
          if (bridgeClient?.isConnected()) {
            openedHud = bridgeClient.sendRawJson({
              type: 'set_hud_state',
              hudState: 'expanded-idle',
            });
          }
          if (!openedHud) {
            try {
              const headers: Record<string, string> = {};
              if (daemonAuthToken) {
                headers.Authorization = `Bearer ${daemonAuthToken}`;
              }
              const res = await fetch(`http://${DEFAULT_DAEMON_HOST}:${daemonPort}/health`, {
                headers,
              });
              if (res.ok) {
                openedHud = true;
              }
            } catch {
              // Daemon not reachable via HTTP; open local Skydive sandbox URL
            }
          }
          if (!openedHud) {
            await chrome.tabs.create({
              url: `http://${DEFAULT_DAEMON_HOST}:${daemonPort}/`,
              active: true,
            });
          }
          sendResponse({ ok: true, openedHud });
          return;
        }

        case 'LIBREDIVE_CONTENT_READY': {
          const stats: ActiveTabStats = {
            ...msg.stats,
            tabId: sender.tab?.id ?? msg.stats.tabId,
          };
          await persistLastTabStats(stats);
          await updateActionBadge(
            bridgeClient?.getState() ?? 'disconnected',
            stats.pageBlackedOut,
          );
          if (stats.pageBlackedOut && stats.tabId !== null) {
            const { privacyShieldEnabled, privacyConfig } = await getStoredSettings();
            const privacy = evaluateOriginPrivacy(
              stats.url,
              buildOriginPolicyFromConfig(privacyConfig, privacyShieldEnabled),
            );
            bridgeClient?.send({
              type: 'dom_snapshot',
              tabId: stats.tabId,
              url: stats.url,
              title: stats.title,
              viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
              elements: [],
              selectors: {},
              blackoutZones: [
                {
                  id: `domain-blackout-${privacy.hostname ?? 'blocked'}`,
                  kind: 'domain',
                  label: stats.pageBlackoutReason ?? privacy.reason ?? 'Protected sensitive domain',
                  pattern: privacy.matchedPattern,
                  enabled: true,
                },
              ],
              pageBlackedOut: true,
              pageBlackoutReason: stats.pageBlackoutReason ?? privacy.reason,
              extractionMs: stats.extractionMs,
              timestampMs: Date.now(),
            });
          }
          sendResponse({ ok: true });
          return;
        }
      }
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();

  return true;
});
