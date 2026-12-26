import {
  DEFAULT_POPUP_STATE,
  type ExtensionPopupState,
  type PushSnapshotResult,
} from './messages.js';
import {
  addCustomBlackoutDomain,
  removeCustomBlackoutDomain,
  togglePrivacyCategory,
  type PrivacyBlackoutConfig,
  type PrivacyCategoryId,
} from './privacy-policy.js';
import {
  formatBlackoutRuleCount,
  formatPushFeedback,
  formatTabDomainNote,
} from './popup/privacy-controls.js';

let currentState: ExtensionPopupState = DEFAULT_POPUP_STATE;

function getElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Popup missing required element #${id}`);
  }
  return el as T;
}

function renderPushFeedback(result: PushSnapshotResult | null): void {
  const feedbackEl = getElement<HTMLParagraphElement>('push-feedback');
  const formatted = formatPushFeedback(result);
  feedbackEl.classList.remove('tone-idle', 'tone-success', 'tone-warning', 'tone-error');
  feedbackEl.classList.add(`tone-${formatted.tone}`);
  feedbackEl.textContent = formatted.text;
}

function showDomainError(message: string | null): void {
  const errEl = getElement<HTMLParagraphElement>('custom-domain-error');
  if (!message) {
    errEl.hidden = true;
    errEl.textContent = '';
  } else {
    errEl.hidden = false;
    errEl.textContent = message;
  }
}

function renderCustomDomainList(config: PrivacyBlackoutConfig): void {
  const listEl = getElement<HTMLUListElement>('custom-domain-list');
  listEl.innerHTML = '';

  for (const domain of config.customDomains) {
    const li = document.createElement('li');
    li.className = 'domain-chip';
    li.setAttribute('data-domain', domain);

    const label = document.createElement('span');
    label.textContent = domain;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'domain-remove-btn';
    removeBtn.textContent = '×';
    removeBtn.setAttribute('aria-label', `Remove ${domain}`);
    removeBtn.addEventListener('click', () => {
      void persistPrivacyConfig(removeCustomBlackoutDomain(currentState.privacyConfig, domain));
    });

    li.appendChild(label);
    li.appendChild(removeBtn);
    listEl.appendChild(li);
  }
}

function renderPopupState(state: ExtensionPopupState): void {
  currentState = state;

  const statusPill = getElement<HTMLButtonElement>('status-pill');
  const statusText = getElement<HTMLSpanElement>('status-text');
  const elementCount = getElement<HTMLSpanElement>('element-count');
  const redactedCount = getElement<HTMLSpanElement>('redacted-count');
  const latencyMs = getElement<HTMLSpanElement>('latency-ms');
  const domainNote = getElement<HTMLParagraphElement>('tab-domain-note');
  const privacyToggle = getElement<HTMLInputElement>('privacy-toggle');
  const ruleCountBadge = getElement<HTMLSpanElement>('blackout-rule-count');
  const authTokenBadge = getElement<HTMLSpanElement>('auth-token-badge');

  statusPill.classList.remove(
    'status-connected',
    'status-connecting',
    'status-reconnecting',
    'status-disconnected',
  );
  statusPill.classList.add(`status-${state.daemonState}`);

  if (state.daemonState === 'connected') {
    statusText.textContent = `Connected :${state.daemonPort}`;
  } else if (state.daemonState === 'connecting' || state.daemonState === 'reconnecting') {
    statusText.textContent = `Connecting :${state.daemonPort}…`;
  } else {
    statusText.textContent = 'Disconnected';
  }

  privacyToggle.checked = state.privacyShieldEnabled;
  ruleCountBadge.textContent = state.privacyShieldEnabled
    ? formatBlackoutRuleCount(state.privacyConfig)
    : 'Paused';

  // Category chips
  const categoryButtons: Array<[string, PrivacyCategoryId]> = [
    ['cat-banking', 'banking'],
    ['cat-passwords', 'passwordManagers'],
    ['cat-auth', 'authOAuth'],
  ];
  for (const [id, catId] of categoryButtons) {
    const btn = getElement<HTMLButtonElement>(id);
    const active = state.privacyConfig.categories[catId];
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.disabled = !state.privacyShieldEnabled;
  }

  renderCustomDomainList(state.privacyConfig);

  authTokenBadge.classList.toggle('configured', state.hasAuthToken);
  authTokenBadge.textContent = state.hasAuthToken ? 'Configured' : 'Not set';

  if (state.tabStats) {
    elementCount.textContent = String(state.tabStats.elementCount);
    redactedCount.textContent = String(state.tabStats.sensitiveCount);
    latencyMs.textContent = `${state.tabStats.extractionMs.toFixed(1)} ms`;
  } else {
    elementCount.textContent = '0';
    redactedCount.textContent = '0';
    latencyMs.textContent = '—';
  }

  const note = formatTabDomainNote(state.tabStats);
  domainNote.classList.toggle('blacked-out', note.blackedOut);
  domainNote.textContent = note.text;
}

async function persistPrivacyConfig(nextConfig: PrivacyBlackoutConfig): Promise<void> {
  showDomainError(null);
  const resp = await chrome.runtime.sendMessage<{
    ok: boolean;
    state?: ExtensionPopupState;
    pushResult?: PushSnapshotResult;
  }>({
    type: 'LIBREDIVE_UPDATE_PRIVACY_CONFIG',
    config: nextConfig,
  });
  if (resp?.ok && resp.state) {
    renderPopupState(resp.state);
  }
}

async function refreshStatus(): Promise<void> {
  try {
    const resp = await chrome.runtime.sendMessage<{ ok: boolean; state?: ExtensionPopupState }>({
      type: 'LIBREDIVE_GET_STATUS',
    });
    if (resp?.ok && resp.state) {
      renderPopupState(resp.state);
    }
  } catch (err) {
    console.warn('LibreDive popup status error:', err);
  }
}

async function triggerScan(): Promise<void> {
  const scanBtn = getElement<HTMLButtonElement>('scan-btn');
  scanBtn.disabled = true;
  scanBtn.textContent = 'Scanning…';
  try {
    const resp = await chrome.runtime.sendMessage<{ ok: boolean; state?: ExtensionPopupState }>({
      type: 'LIBREDIVE_SCAN_ACTIVE_TAB',
    });
    if (resp?.ok && resp.state) {
      renderPopupState(resp.state);
    }
  } finally {
    scanBtn.disabled = false;
    scanBtn.textContent = 'Scan Page';
  }
}

async function triggerPushSnapshot(): Promise<void> {
  const pushBtn = getElement<HTMLButtonElement>('push-snapshot-btn');
  pushBtn.disabled = true;
  pushBtn.textContent = 'Pushing Snapshot…';
  try {
    const resp = await chrome.runtime.sendMessage<{
      ok: boolean;
      pushResult?: PushSnapshotResult;
      state?: ExtensionPopupState;
    }>({
      type: 'LIBREDIVE_PUSH_PAGE_SNAPSHOT',
    });
    if (resp?.state) {
      renderPopupState(resp.state);
    }
    if (resp?.pushResult) {
      renderPushFeedback(resp.pushResult);
    } else if (!resp?.ok) {
      renderPushFeedback({
        ok: false,
        pushedToDaemon: false,
        stats: null,
        pushedAtMs: Date.now(),
        error: 'Unable to push snapshot',
      });
    }
  } finally {
    pushBtn.disabled = false;
    pushBtn.textContent = 'Push Page Snapshot to LibreDive';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const statusPill = getElement<HTMLButtonElement>('status-pill');
  const scanBtn = getElement<HTMLButtonElement>('scan-btn');
  const pushSnapshotBtn = getElement<HTMLButtonElement>('push-snapshot-btn');
  const privacyToggle = getElement<HTMLInputElement>('privacy-toggle');
  const customDomainInput = getElement<HTMLInputElement>('custom-domain-input');
  const customDomainAddBtn = getElement<HTMLButtonElement>('custom-domain-add-btn');
  const authTokenInput = getElement<HTMLInputElement>('auth-token-input');
  const authTokenSaveBtn = getElement<HTMLButtonElement>('auth-token-save-btn');
  const openSkydiveBtn = getElement<HTMLButtonElement>('open-skydive-btn');

  statusPill.addEventListener('click', () => {
    void (async () => {
      const resp = await chrome.runtime.sendMessage<{ ok: boolean; state?: ExtensionPopupState }>({
        type: 'LIBREDIVE_RECONNECT_DAEMON',
      });
      if (resp?.ok && resp.state) {
        renderPopupState(resp.state);
      }
    })();
  });

  scanBtn.addEventListener('click', () => {
    void triggerScan();
  });

  pushSnapshotBtn.addEventListener('click', () => {
    void triggerPushSnapshot();
  });

  privacyToggle.addEventListener('change', () => {
    void (async () => {
      const resp = await chrome.runtime.sendMessage<{ ok: boolean; state?: ExtensionPopupState }>({
        type: 'LIBREDIVE_TOGGLE_PRIVACY_SHIELD',
        enabled: privacyToggle.checked,
      });
      if (resp?.ok && resp.state) {
        renderPopupState(resp.state);
      }
    })();
  });

  const categoryButtons: Array<[string, PrivacyCategoryId]> = [
    ['cat-banking', 'banking'],
    ['cat-passwords', 'passwordManagers'],
    ['cat-auth', 'authOAuth'],
  ];
  for (const [id, catId] of categoryButtons) {
    const btn = getElement<HTMLButtonElement>(id);
    btn.addEventListener('click', () => {
      const nextEnabled = !currentState.privacyConfig.categories[catId];
      const nextConfig = togglePrivacyCategory(currentState.privacyConfig, catId, nextEnabled);
      void persistPrivacyConfig(nextConfig);
    });
  }

  const handleAddCustomDomain = (): void => {
    const res = addCustomBlackoutDomain(currentState.privacyConfig, customDomainInput.value);
    if (!res.added) {
      showDomainError(res.error ?? 'Invalid domain');
      return;
    }
    customDomainInput.value = '';
    showDomainError(null);
    void persistPrivacyConfig(res.config);
  };

  customDomainAddBtn.addEventListener('click', handleAddCustomDomain);
  customDomainInput.addEventListener('keydown', (evt) => {
    if (evt.key === 'Enter') {
      evt.preventDefault();
      handleAddCustomDomain();
    }
  });

  authTokenSaveBtn.addEventListener('click', () => {
    void (async () => {
      const token = authTokenInput.value.trim();
      authTokenSaveBtn.disabled = true;
      try {
        const resp = await chrome.runtime.sendMessage<{ ok: boolean; state?: ExtensionPopupState }>({
          type: 'LIBREDIVE_SET_AUTH_TOKEN',
          token,
        });
        authTokenInput.value = '';
        if (resp?.ok && resp.state) {
          renderPopupState(resp.state);
        }
      } finally {
        authTokenSaveBtn.disabled = false;
      }
    })();
  });

  openSkydiveBtn.addEventListener('click', () => {
    void (async () => {
      await chrome.runtime.sendMessage({ type: 'LIBREDIVE_OPEN_SKYDIVE' });
    })();
  });

  void (async () => {
    await refreshStatus();
    await triggerScan();
  })();
});
