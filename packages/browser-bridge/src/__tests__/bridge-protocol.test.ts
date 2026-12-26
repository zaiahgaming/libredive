import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClientToDaemonMessageSchema, DEFAULT_DAEMON_PORT } from '@libredive/shared';
import {
  BrowserBridgeClient,
  computeBackoffDelayMs,
  DEFAULT_BROWSER_BRIDGE_WS_URL,
  domSnapshotToSandboxSyncMessage,
  evaluateOriginPrivacy,
  matchDomainPattern,
  parseDaemonBridgeMessage,
  parseExtensionMessage,
  WS_READY_STATE,
  type WebSocketLike,
} from '../bridge-protocol.js';

class MockWebSocket implements WebSocketLike {
  public readyState: number = WS_READY_STATE.CONNECTING;
  public onopen: ((event: unknown) => void) | null = null;
  public onmessage: ((event: { data: unknown }) => void) | null = null;
  public onerror: ((event: unknown) => void) | null = null;
  public onclose: ((event: { code?: number; reason?: string }) => void) | null = null;
  public readonly sent: string[] = [];

  constructor(public readonly url: string) {}

  public open(): void {
    this.readyState = WS_READY_STATE.OPEN;
    this.onopen?.({});
  }

  public receive(payload: unknown): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    this.onmessage?.({ data });
  }

  public failAndClose(code = 1006, reason = 'connection_failed'): void {
    this.onerror?.(new Error(reason));
    this.readyState = WS_READY_STATE.CLOSED;
    this.onclose?.({ code, reason });
  }

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(code = 1000, reason = 'normal'): void {
    this.readyState = WS_READY_STATE.CLOSED;
    this.onclose?.({ code, reason });
  }
}

describe('bridge-protocol: origin privacy & Zod schemas', () => {
  it('blocks chrome://, edge://, banking domains, and password vaults automatically', () => {
    expect(DEFAULT_BROWSER_BRIDGE_WS_URL).toBe(`ws://127.0.0.1:${DEFAULT_DAEMON_PORT}/ws/browser`);

    expect(matchDomainPattern('secure.chase.com', '*.chase.com')).toBe(true);
    expect(matchDomainPattern('chase.com', '*.chase.com')).toBe(true);
    expect(matchDomainPattern('notchase.com', '*.chase.com')).toBe(false);

    expect(evaluateOriginPrivacy('chrome://extensions').blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('edge://settings').blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('brave://wallet').blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('https://www.paypal.com/myaccount').blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('https://dashboard.stripe.com/payments').blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('https://vault.bitwarden.com/').blackedOut).toBe(true);

    // Regular web pages are permitted
    const ok = evaluateOriginPrivacy('https://docs.github.com/en/actions');
    expect(ok.allowed).toBe(true);
    expect(ok.blackedOut).toBe(false);

    // Allowlist mode restricts to matching origins while blocklist still wins
    const allowlistRes = evaluateOriginPrivacy('https://example.org/app', {
      allowlist: ['*.example.com'],
    });
    expect(allowlistRes.blackedOut).toBe(true);

    const blocklistOverridesAllowlist = evaluateOriginPrivacy('https://secure.chase.com', {
      allowlist: ['*.chase.com'],
    });
    expect(blocklistOverridesAllowlist.blackedOut).toBe(true);
  });

  it('validates extension & daemon bridge messages with Zod and rejects malformed frames', () => {
    const hello = parseExtensionMessage({
      type: 'browser_hello',
      extensionVersion: '0.1.0',
      browserName: 'chrome',
    });
    expect(hello.type).toBe('browser_hello');

    const snapshot = parseExtensionMessage({
      type: 'dom_snapshot',
      requestId: 'req-1',
      tabId: 12,
      url: 'https://example.com',
      title: 'Example',
      viewport: { width: 1280, height: 800 },
      elements: [
        {
          id: 1,
          role: 'password',
          name: 'Password',
          value: '[REDACTED]',
          bounds: { x: 10, y: 20, width: 200, height: 36 },
          enabled: true,
          isSensitive: true,
        },
      ],
      blackoutZones: [
        {
          id: 'dom-sensitive-1',
          kind: 'password-field',
          label: 'Password',
          rect: { x: 10, y: 20, width: 200, height: 36 },
          enabled: true,
        },
      ],
      extractionMs: 2.4,
      timestampMs: 1735190000000,
    });
    expect(snapshot.type).toBe('dom_snapshot');

    // Compatibility adapter produces valid @libredive/shared sandbox_state_sync frame
    if (snapshot.type === 'dom_snapshot') {
      const syncMsg = domSnapshotToSandboxSyncMessage(snapshot);
      expect(() => ClientToDaemonMessageSchema.parse(syncMsg)).not.toThrow();
      expect(syncMsg.elements[0]?.value).toBe('[REDACTED]');
    }

    const req = parseDaemonBridgeMessage({
      type: 'execute_dom_action',
      requestId: 'act-1',
      action: { kind: 'click', selector: '#save', button: 'left' },
    });
    expect(req.type).toBe('execute_dom_action');

    expect(() => parseDaemonBridgeMessage({ type: 'unknown_cmd' })).toThrow();
    expect(() =>
      parseDaemonBridgeMessage({
        type: 'execute_dom_action',
        requestId: '',
        action: { kind: 'click' },
      }),
    ).toThrow();
  });

  it('computes bounded exponential reconnect backoff with jitter', () => {
    const d0 = computeBackoffDelayMs(0, { initialDelayMs: 500, maxDelayMs: 10_000, jitterRatio: 0 }, 0.5);
    const d1 = computeBackoffDelayMs(1, { initialDelayMs: 500, maxDelayMs: 10_000, jitterRatio: 0 }, 0.5);
    const d5 = computeBackoffDelayMs(5, { initialDelayMs: 500, maxDelayMs: 10_000, jitterRatio: 0 }, 0.5);
    expect(d0).toBe(500);
    expect(d1).toBe(1000);
    expect(d5).toBe(10_000);
  });
});

describe('BrowserBridgeClient', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects to /ws/browser, sends browser_hello, auto-replies to browser_ping, and falls back to /ws with backoff', () => {
    vi.useFakeTimers();
    const createdSockets: MockWebSocket[] = [];
    const received: unknown[] = [];

    const client = new BrowserBridgeClient({
      url: 'ws://127.0.0.1:43120/ws/browser',
      fallbackUrl: 'ws://127.0.0.1:43120/ws',
      backoff: { initialDelayMs: 200, maxDelayMs: 2000, jitterRatio: 0 },
      webSocketFactory: (url) => {
        const sock = new MockWebSocket(url);
        createdSockets.push(sock);
        return sock;
      },
      onMessage: (msg) => received.push(msg),
    });

    client.connect();
    expect(createdSockets).toHaveLength(1);
    expect(createdSockets[0]?.url).toBe('ws://127.0.0.1:43120/ws/browser');

    // Primary /ws/browser open & ping/pong handshake
    createdSockets[0]!.open();
    expect(client.isConnected()).toBe(true);
    expect(createdSockets[0]!.sent).toHaveLength(1);
    expect(JSON.parse(createdSockets[0]!.sent[0]!).type).toBe('browser_hello');

    createdSockets[0]!.receive({ type: 'browser_ping', ts: 123456 });
    expect(received).toHaveLength(1);
    expect(JSON.parse(createdSockets[0]!.sent[1]!).type).toBe('browser_pong');

    // Disconnect and simulate primary rejection -> fallback to /ws
    createdSockets[0]!.failAndClose();
    expect(client.getState()).toBe('reconnecting');

    vi.advanceTimersByTime(250);
    expect(createdSockets).toHaveLength(2);
    expect(createdSockets[1]?.url).toBe('ws://127.0.0.1:43120/ws/browser');

    // Fail before open -> next attempt switches to fallback /ws
    createdSockets[1]!.failAndClose();
    vi.advanceTimersByTime(450);
    expect(createdSockets).toHaveLength(3);
    expect(createdSockets[2]?.url).toBe('ws://127.0.0.1:43120/ws');

    createdSockets[2]!.open();
    expect(client.isConnected()).toBe(true);
    expect(client.getMetrics().usingFallback).toBe(true);

    // Sending dom_snapshot on fallback adapts to sandbox_state_sync
    const ok = client.send({
      type: 'dom_snapshot',
      tabId: 1,
      url: 'https://example.com',
      title: 'Example',
      viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
      elements: [],
      selectors: {},
      blackoutZones: [],
      pageBlackedOut: false,
      extractionMs: 1.5,
      timestampMs: Date.now(),
    });
    expect(ok).toBe(true);
    expect(JSON.parse(createdSockets[2]!.sent[0]!).type).toBe('sandbox_state_sync');

    client.disconnect();
    expect(client.getState()).toBe('disconnected');
  });

  it('appends ?token=<authToken> on WebSocket connect while redacting token from metrics and errors', () => {
    const dialedUrls: string[] = [];
    const errors: string[] = [];
    const sockets: MockWebSocket[] = [];

    const client = new BrowserBridgeClient({
      url: 'ws://127.0.0.1:43120/ws/browser',
      fallbackUrl: 'ws://127.0.0.1:43120/ws',
      authToken: 'super-secret-boot-token-xyz',
      autoReconnect: false,
      webSocketFactory: (url) => {
        dialedUrls.push(url);
        const sock = new MockWebSocket(url);
        sockets.push(sock);
        return sock;
      },
      onError: (err) => errors.push(err.message),
    });

    client.connect();
    expect(dialedUrls).toEqual(['ws://127.0.0.1:43120/ws/browser?token=super-secret-boot-token-xyz']);
    expect(client.getMetrics().hasAuthToken).toBe(true);
    expect(client.getMetrics().activeUrl).toBe('ws://127.0.0.1:43120/ws/browser');
    expect(JSON.stringify(client.getMetrics())).not.toContain('super-secret-boot-token-xyz');

    sockets[0]!.failAndClose();
    expect(errors.join(' ')).not.toContain('super-secret-boot-token-xyz');
  });
});
