import {
  executeDomAction,
  extractInteractiveDomElements,
  findElementByTarget,
  type DomExtractionResult,
} from '@libredive/browser-bridge';
import type { BlackoutZone, Rect } from '@libredive/shared';
import {
  STORAGE_KEYS,
  type ActiveTabStats,
  type ContentScriptRequest,
  type ContentScriptResponse,
  type HighlightPayload,
} from './messages.js';
import {
  buildOriginPolicyFromConfig,
  DEFAULT_PRIVACY_BLACKOUT_CONFIG,
  sanitizePrivacyBlackoutConfig,
  type PrivacyBlackoutConfig,
} from './privacy-policy.js';

// Guard against duplicate programmatic injections on the same page
const GLOBAL_GUARD_KEY = '__LIBREDIVE_CONTENT_BRIDGE_LOADED__';
const winAny = window as unknown as Record<string, unknown>;

if (!winAny[GLOBAL_GUARD_KEY]) {
  winAny[GLOBAL_GUARD_KEY] = true;
  initLibreDiveContentScript();
}

function initLibreDiveContentScript(): void {
  let privacyShieldEnabled = true;
  let privacyConfig: PrivacyBlackoutConfig = DEFAULT_PRIVACY_BLACKOUT_CONFIG;
  let rafScheduled = false;
  let lastExtraction: DomExtractionResult | null = null;
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;

  // Shadow-DOM isolated overlay root so page CSS can never break our curtain or rings
  const OVERLAY_HOST_ID = 'libredive-extension-overlay-host';
  let shadowRoot: ShadowRoot | null = null;
  let curtainLayer: HTMLDivElement | null = null;
  let highlightLayer: HTMLDivElement | null = null;

  function ensureOverlayLayers(): { curtain: HTMLDivElement; highlight: HTMLDivElement } {
    if (shadowRoot && curtainLayer && highlightLayer) {
      return { curtain: curtainLayer, highlight: highlightLayer };
    }

    let host = document.getElementById(OVERLAY_HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = OVERLAY_HOST_ID;
      host.setAttribute('data-libredive-overlay', 'true');
      host.setAttribute('aria-hidden', 'true');
      host.style.cssText = [
        'position: fixed',
        'inset: 0',
        'width: 0',
        'height: 0',
        'pointer-events: none',
        'z-index: 2147483646',
      ].join('; ');
      (document.documentElement || document.body).appendChild(host);
    }

    shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    shadowRoot.innerHTML = '';

    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
      }
      .ld-layer {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483646;
      }
      .ld-blackout-box {
        position: fixed;
        border-radius: 8px;
        background: rgba(15, 23, 36, 0.72);
        backdrop-filter: blur(10px) saturate(140%);
        -webkit-backdrop-filter: blur(10px) saturate(140%);
        border: 1.5px solid rgba(88, 217, 251, 0.55);
        box-shadow: 0 4px 16px rgba(0, 16, 56, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.16);
        display: flex;
        align-items: center;
        justify-content: flex-end;
        padding: 0 8px;
        box-sizing: border-box;
        pointer-events: none;
        overflow: hidden;
      }
      .ld-blackout-chip {
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
        font-size: 10px;
        font-weight: 600;
        letter-spacing: 0.02em;
        color: #E6F7FF;
        background: rgba(0, 136, 240, 0.32);
        border: 1px solid rgba(142, 197, 252, 0.45);
        border-radius: 999px;
        padding: 2px 7px;
        white-space: nowrap;
      }
      .ld-domain-banner {
        position: fixed;
        top: 12px;
        right: 12px;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
        font-size: 12px;
        font-weight: 600;
        color: #F4FAFF;
        background: linear-gradient(135deg, rgba(16, 24, 40, 0.92), rgba(26, 42, 74, 0.9));
        backdrop-filter: blur(16px);
        border: 1px solid rgba(88, 217, 251, 0.6);
        border-radius: 999px;
        padding: 6px 14px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
        pointer-events: none;
      }
      @keyframes ld-ring-pulse {
        0%, 100% { box-shadow: 0 0 0 2px rgba(88, 217, 251, 0.55), 0 0 18px rgba(0, 136, 240, 0.45); }
        50% { box-shadow: 0 0 0 5px rgba(88, 217, 251, 0.22), 0 0 26px rgba(0, 136, 240, 0.68); }
      }
      .ld-guide-ring {
        position: fixed;
        border-radius: 10px;
        border: 2.5px solid #0088F0;
        background: rgba(88, 217, 251, 0.10);
        box-sizing: border-box;
        animation: ld-ring-pulse 1.5s ease-in-out infinite;
        pointer-events: none;
      }
      .ld-guide-pill {
        position: fixed;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
        font-size: 12px;
        font-weight: 600;
        color: #FFFFFF;
        background: linear-gradient(180deg, rgba(0, 136, 240, 0.94), rgba(38, 92, 255, 0.94));
        border: 1px solid rgba(202, 224, 247, 0.85);
        border-radius: 999px;
        padding: 4px 10px;
        box-shadow: 0 6px 18px rgba(0, 47, 109, 0.35);
        white-space: nowrap;
        pointer-events: none;
      }
    `;

    curtainLayer = document.createElement('div');
    curtainLayer.className = 'ld-layer';
    curtainLayer.setAttribute('data-layer', 'privacy-curtain');

    highlightLayer = document.createElement('div');
    highlightLayer.className = 'ld-layer';
    highlightLayer.setAttribute('data-layer', 'guide-highlights');

    shadowRoot.appendChild(style);
    shadowRoot.appendChild(curtainLayer);
    shadowRoot.appendChild(highlightLayer);
    return { curtain: curtainLayer, highlight: highlightLayer };
  }

  function renderPrivacyCurtain(extraction: DomExtractionResult): void {
    const { curtain } = ensureOverlayLayers();
    curtain.innerHTML = '';

    if (!privacyShieldEnabled) {
      return;
    }

    if (extraction.pageBlackedOut) {
      const banner = document.createElement('div');
      banner.className = 'ld-domain-banner';
      banner.setAttribute('data-testid', 'libredive-domain-blackout');
      banner.textContent = 'Privacy Shield Active · Sensitive Page Redacted';
      curtain.appendChild(banner);
      return;
    }

    const fieldZones: BlackoutZone[] = extraction.blackoutZones.filter(
      (z) => z.enabled && z.kind === 'password-field' && z.rect,
    );

    for (const zone of fieldZones) {
      const r = zone.rect;
      if (!r || r.width <= 0 || r.height <= 0) continue;
      const box = document.createElement('div');
      box.className = 'ld-blackout-box';
      box.setAttribute('data-zone-id', zone.id);
      box.style.left = `${r.x}px`;
      box.style.top = `${r.y}px`;
      box.style.width = `${r.width}px`;
      box.style.height = `${r.height}px`;

      const chip = document.createElement('span');
      chip.className = 'ld-blackout-chip';
      chip.textContent = 'Redacted';
      box.appendChild(chip);
      curtain.appendChild(box);
    }
  }

  function renderGuideHighlight(payload: HighlightPayload): boolean {
    const { highlight } = ensureOverlayLayers();
    highlight.innerHTML = '';

    let rect: Rect | null = payload.bounds ?? null;
    if (!rect) {
      const el = findElementByTarget(document, {
        elementId: payload.elementId,
        selector: payload.selector,
      });
      if (!el) return false;
      const domRect = el.getBoundingClientRect();
      rect = {
        x: Math.round(domRect.left),
        y: Math.round(domRect.top),
        width: Math.round(domRect.width),
        height: Math.round(domRect.height),
      };
    }

    const pad = 4;
    const ring = document.createElement('div');
    ring.className = 'ld-guide-ring';
    ring.setAttribute('data-testid', 'libredive-guide-ring');
    ring.style.left = `${Math.max(0, rect.x - pad)}px`;
    ring.style.top = `${Math.max(0, rect.y - pad)}px`;
    ring.style.width = `${rect.width + pad * 2}px`;
    ring.style.height = `${rect.height + pad * 2}px`;
    if (payload.color) {
      ring.style.borderColor = payload.color;
    }
    highlight.appendChild(ring);

    if (payload.label || payload.stepNumber !== undefined) {
      const pill = document.createElement('div');
      pill.className = 'ld-guide-pill';
      const prefix = payload.stepNumber !== undefined ? `${payload.stepNumber} · ` : '';
      pill.textContent = `${prefix}${payload.label ?? 'Target'}`;
      pill.style.left = `${Math.max(8, rect.x)}px`;
      pill.style.top = `${Math.max(8, rect.y - 34)}px`;
      highlight.appendChild(pill);
    }

    if (highlightTimer !== null) {
      clearTimeout(highlightTimer);
      highlightTimer = null;
    }
    if (payload.durationMs && payload.durationMs > 0) {
      highlightTimer = setTimeout(() => {
        highlight.innerHTML = '';
        highlightTimer = null;
      }, payload.durationMs);
    }

    return true;
  }

  function clearGuideHighlights(): void {
    if (highlightTimer !== null) {
      clearTimeout(highlightTimer);
      highlightTimer = null;
    }
    if (highlightLayer) {
      highlightLayer.innerHTML = '';
    }
  }

  function buildStats(extraction: DomExtractionResult): ActiveTabStats {
    return {
      tabId: null,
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

  function getCurrentOriginPolicy() {
    return buildOriginPolicyFromConfig(privacyConfig, privacyShieldEnabled);
  }

  function performExtraction(opts?: { includeShadowDom?: boolean; maxElements?: number }): DomExtractionResult {
    const extraction = extractInteractiveDomElements(document, {
      includeShadowDom: opts?.includeShadowDom ?? true,
      maxElements: opts?.maxElements ?? 250,
      originPolicy: getCurrentOriginPolicy(),
    });
    lastExtraction = extraction;
    renderPrivacyCurtain(extraction);
    return extraction;
  }

  // Batch privacy curtain refreshes with requestAnimationFrame (never block main thread)
  function scheduleCurtainRefresh(): void {
    if (rafScheduled || !privacyShieldEnabled) return;
    rafScheduled = true;
    requestAnimationFrame(() => {
      rafScheduled = false;
      performExtraction();
    });
  }

  // Listen for messages from background service worker & popup
  chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
    const msg = rawMessage as ContentScriptRequest | undefined;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      return;
    }

    if (!msg.type.startsWith('LIBREDIVE_')) {
      return;
    }

    (async () => {
      try {
        switch (msg.type) {
          case 'LIBREDIVE_EXTRACT_DOM': {
            const extraction = performExtraction({
              includeShadowDom: msg.includeShadowDom,
              maxElements: msg.maxElements,
            });
            const resp: ContentScriptResponse = { ok: true, extraction };
            sendResponse(resp);
            return;
          }

          case 'LIBREDIVE_EXECUTE_ACTION': {
            const actionResult = await executeDomAction(document, msg.action, {
              showRipple: true,
              scrollIntoView: true,
              blockSensitiveFieldActions: true,
              originPolicy: getCurrentOriginPolicy(),
            });
            // Refresh curtain after DOM mutation
            scheduleCurtainRefresh();
            const resp: ContentScriptResponse = { ok: true, actionResult };
            sendResponse(resp);
            return;
          }

          case 'LIBREDIVE_HIGHLIGHT': {
            const highlighted = renderGuideHighlight(msg.payload);
            const resp: ContentScriptResponse = { ok: true, highlighted };
            sendResponse(resp);
            return;
          }

          case 'LIBREDIVE_CLEAR_HIGHLIGHTS': {
            clearGuideHighlights();
            const resp: ContentScriptResponse = { ok: true, cleared: true };
            sendResponse(resp);
            return;
          }

          case 'LIBREDIVE_SET_PRIVACY_SHIELD': {
            privacyShieldEnabled = msg.enabled;
            if (privacyShieldEnabled) {
              performExtraction();
            } else if (curtainLayer) {
              curtainLayer.innerHTML = '';
            }
            const resp: ContentScriptResponse = {
              ok: true,
              privacyShieldEnabled,
            };
            sendResponse(resp);
            return;
          }

          case 'LIBREDIVE_UPDATE_PRIVACY_POLICY': {
            privacyShieldEnabled = msg.enabled;
            privacyConfig = sanitizePrivacyBlackoutConfig(msg.config);
            const extraction = performExtraction();
            if (!privacyShieldEnabled && curtainLayer) {
              curtainLayer.innerHTML = '';
            }
            const resp: ContentScriptResponse = {
              ok: true,
              stats: buildStats(extraction),
            };
            sendResponse(resp);
            return;
          }

          case 'LIBREDIVE_GET_PAGE_STATS': {
            const extraction = performExtraction();
            const resp: ContentScriptResponse = {
              ok: true,
              stats: buildStats(extraction),
            };
            sendResponse(resp);
            return;
          }
        }
      } catch (err) {
        const resp: ContentScriptResponse = {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
        sendResponse(resp);
      }
    })();

    return true;
  });

  // Dynamically sync privacy policy updates across all tabs via chrome.storage.onChanged
  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      let changed = false;
      if (STORAGE_KEYS.PRIVACY_SHIELD_ENABLED in changes) {
        privacyShieldEnabled = Boolean(changes[STORAGE_KEYS.PRIVACY_SHIELD_ENABLED]?.newValue);
        changed = true;
      }
      if (STORAGE_KEYS.PRIVACY_BLACKOUT_CONFIG in changes) {
        privacyConfig = sanitizePrivacyBlackoutConfig(
          changes[STORAGE_KEYS.PRIVACY_BLACKOUT_CONFIG]?.newValue,
        );
        changed = true;
      }
      if (changed) {
        if (privacyShieldEnabled) {
          performExtraction();
        } else if (curtainLayer) {
          curtainLayer.innerHTML = '';
        }
      }
    });
  }

  // Load persisted Privacy Shield + Auto-Blackout Domain config and perform initial scan
  (async () => {
    try {
      const stored = await chrome.storage.local.get({
        [STORAGE_KEYS.PRIVACY_SHIELD_ENABLED]: true,
        [STORAGE_KEYS.PRIVACY_BLACKOUT_CONFIG]: DEFAULT_PRIVACY_BLACKOUT_CONFIG,
      });
      privacyShieldEnabled = Boolean(stored[STORAGE_KEYS.PRIVACY_SHIELD_ENABLED]);
      privacyConfig = sanitizePrivacyBlackoutConfig(
        stored[STORAGE_KEYS.PRIVACY_BLACKOUT_CONFIG],
      );
    } catch {
      privacyShieldEnabled = true;
      privacyConfig = DEFAULT_PRIVACY_BLACKOUT_CONFIG;
    }

    const extraction = performExtraction();
    try {
      await chrome.runtime.sendMessage({
        type: 'LIBREDIVE_CONTENT_READY',
        stats: buildStats(extraction),
      });
    } catch {
      // Service worker may not be awake yet; ignore silently.
    }
  })();

  window.addEventListener('scroll', scheduleCurtainRefresh, { passive: true });
  window.addEventListener('resize', scheduleCurtainRefresh, { passive: true });

  // Observe dynamic inputs (SPAs rendering login/checkout modals)
  const observer = new MutationObserver((mutations) => {
    if (!privacyShieldEnabled) return;
    for (const m of mutations) {
      if (m.target instanceof Element && m.target.getAttribute('data-libredive-overlay') === 'true') {
        return;
      }
    }
    if (lastExtraction && (lastExtraction.blackoutZones.length > 0 || mutations.length > 0)) {
      scheduleCurtainRefresh();
    }
  });

  if (document.body) {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['type', 'autocomplete', 'style', 'hidden'],
    });
  }
}
