import { z } from 'zod';
import {
  AccessibilityElementSchema,
  BlackoutZoneSchema,
  DEFAULT_BLACKOUT_DOMAINS,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  DEFAULT_DAEMON_WS_URL,
  ModifierKeySchema,
  MouseButtonSchema,
  PointSchema,
  RectSchema,
  ScrollDirectionSchema,
  type AccessibilityElement,
  type ClientToDaemonMessage,
} from '@libredive/shared';

// ============================================================================
// 1. Canonical Browser Bridge Constants & Origin Privacy Policy
// ============================================================================

export const BROWSER_BRIDGE_PROTOCOL_VERSION = '1.0.0' as const;
export const BROWSER_BRIDGE_WS_PATH = '/ws/browser' as const;
export const DEFAULT_BROWSER_BRIDGE_WS_URL =
  `ws://${DEFAULT_DAEMON_HOST}:${DEFAULT_DAEMON_PORT}${BROWSER_BRIDGE_WS_PATH}` as const;
export const DEFAULT_DAEMON_FALLBACK_WS_URL = DEFAULT_DAEMON_WS_URL;

/**
 * Browser-internal or privileged schemes that MUST NEVER be grounded or controlled.
 */
export const DEFAULT_BLOCKED_SCHEMES = [
  'chrome:',
  'chrome-extension:',
  'chrome-search:',
  'chrome-untrusted:',
  'edge:',
  'brave:',
  'vivaldi:',
  'opera:',
  'about:',
  'devtools:',
  'view-source:',
  'moz-extension:',
  'javascript:',
  'data:',
] as const;

/**
 * High-sensitivity banking, payment, crypto, and password-vault domains
 * automatically blacked out by LibreDive's Privacy Shield.
 */
export const DEFAULT_SENSITIVE_DOMAIN_PATTERNS: readonly string[] = [
  ...DEFAULT_BLACKOUT_DOMAINS,
  '*.americanexpress.com',
  '*.capitalone.com',
  '*.schwab.com',
  '*.fidelity.com',
  '*.vanguard.com',
  '*.venmo.com',
  '*.coinbase.com',
  '*.wise.com',
  '*.revolut.com',
  '*.lastpass.com',
  '*.dashlane.com',
  '*.discover.com',
  '*.usbank.com',
  '*.pnc.com',
  '*.ally.com',
  '*.hsbc.com',
  '*.barclays.co.uk',
  '*.td.com',
  '*.rbcroyalbank.com',
  '*.icicibank.com',
  '*.nordpass.com',
  'pass.proton.me',
  'accounts.google.com',
];

export interface OriginPolicy {
  /** Glob-style host patterns automatically blacked out (e.g., '*.chase.com'). */
  blocklist?: readonly string[];
  /**
   * Optional allowlist of host patterns. When non-empty, any origin NOT matching
   * at least one allowlist entry is denied (blocklist still takes precedence!).
   */
  allowlist?: readonly string[];
  /** Blocked URL schemes (default: chrome:, edge:, brave:, about:, etc.). */
  blockedSchemes?: readonly string[];
  /** Whether file:// URLs are permitted (default: false for security). */
  allowFileUrls?: boolean;
  /** Additional user-configured custom blocked domain patterns. */
  extraBlocklist?: readonly string[];
}

export interface OriginPrivacyDecision {
  allowed: boolean;
  blackedOut: boolean;
  reason?: string;
  matchedPattern?: string;
  origin?: string;
  hostname?: string;
}

/**
 * Matches a hostname (case-insensitive) against a domain pattern supporting:
 * - exact match: 'vault.bitwarden.com'
 * - wildcard subdomain: '*.chase.com' (matches BOTH 'chase.com' and 'secure.chase.com')
 * - wildcard prefix/suffix glob: '*bank*'
 */
export function matchDomainPattern(hostname: string, rawPattern: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  const pattern = rawPattern.trim().toLowerCase().replace(/\.$/, '');
  if (!host || !pattern) return false;

  if (pattern.startsWith('*.')) {
    const baseDomain = pattern.slice(2);
    return host === baseDomain || host.endsWith(`.${baseDomain}`);
  }

  if (pattern.includes('*')) {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`, 'i').test(host);
  }

  return host === pattern;
}

/**
 * Evaluates whether a page URL is permitted for DOM grounding/actuation or must
 * be automatically blacked out (e.g. chrome:// internal pages, banking domains,
 * password vaults, or outside an explicit origin allowlist).
 */
export function evaluateOriginPrivacy(
  rawUrl: string,
  policy: OriginPolicy = {},
): OriginPrivacyDecision {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      allowed: false,
      blackedOut: true,
      reason: 'Empty or unknown page URL',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      allowed: false,
      blackedOut: true,
      reason: `Unparseable URL: ${trimmed}`,
    };
  }

  const scheme = parsed.protocol.toLowerCase();
  const blockedSchemes = policy.blockedSchemes ?? DEFAULT_BLOCKED_SCHEMES;
  if (blockedSchemes.includes(scheme)) {
    return {
      allowed: false,
      blackedOut: true,
      reason: `Privileged browser scheme blocked (${scheme})`,
      matchedPattern: scheme,
      origin: parsed.origin,
      hostname: parsed.hostname,
    };
  }

  if (scheme === 'file:' && !policy.allowFileUrls) {
    return {
      allowed: false,
      blackedOut: true,
      reason: 'Local file:// URLs are blocked by default',
      matchedPattern: 'file:',
      origin: parsed.origin,
      hostname: parsed.hostname,
    };
  }

  if (scheme !== 'http:' && scheme !== 'https:' && !(scheme === 'file:' && policy.allowFileUrls)) {
    return {
      allowed: false,
      blackedOut: true,
      reason: `Unsupported URL scheme (${scheme})`,
      matchedPattern: scheme,
      origin: parsed.origin,
      hostname: parsed.hostname,
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  const effectiveBlocklist = [
    ...(policy.blocklist ?? DEFAULT_SENSITIVE_DOMAIN_PATTERNS),
    ...(policy.extraBlocklist ?? []),
  ];

  // Blocklist ALWAYS wins over allowlist (defense-in-depth).
  for (const pattern of effectiveBlocklist) {
    if (matchDomainPattern(hostname, pattern)) {
      return {
        allowed: false,
        blackedOut: true,
        reason: `Sensitive financial/vault domain automatically blacked out (${pattern})`,
        matchedPattern: pattern,
        origin: parsed.origin,
        hostname,
      };
    }
  }

  if (policy.allowlist && policy.allowlist.length > 0) {
    const allowedMatch = policy.allowlist.find((pattern) => matchDomainPattern(hostname, pattern));
    if (!allowedMatch) {
      return {
        allowed: false,
        blackedOut: true,
        reason: `Origin '${hostname}' is not in configured allowlist`,
        origin: parsed.origin,
        hostname,
      };
    }
  }

  return {
    allowed: true,
    blackedOut: false,
    origin: parsed.origin,
    hostname,
  };
}

// ============================================================================
// 2. Deterministic DOM Action Schema
// ============================================================================

export const DomTargetSchema = z.object({
  selector: z.string().min(1).optional(),
  elementId: z.number().int().positive().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
});
export type DomTarget = z.infer<typeof DomTargetSchema>;

export const DomActionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('click'),
    selector: z.string().min(1).optional(),
    elementId: z.number().int().positive().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    button: MouseButtonSchema.default('left'),
    modifiers: z.array(ModifierKeySchema).optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('double_click'),
    selector: z.string().min(1).optional(),
    elementId: z.number().int().positive().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    button: MouseButtonSchema.default('left'),
    modifiers: z.array(ModifierKeySchema).optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('type'),
    selector: z.string().min(1).optional(),
    elementId: z.number().int().positive().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    text: z.string(),
    clearFirst: z.boolean().default(false),
    pressEnter: z.boolean().default(false),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('scroll'),
    selector: z.string().min(1).optional(),
    elementId: z.number().int().positive().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    direction: ScrollDirectionSchema,
    amount: z.number().positive(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('focus'),
    selector: z.string().min(1).optional(),
    elementId: z.number().int().positive().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('select_option'),
    selector: z.string().min(1).optional(),
    elementId: z.number().int().positive().optional(),
    value: z.string().optional(),
    label: z.string().optional(),
    index: z.number().int().nonnegative().optional(),
    intent: z.string().optional(),
  }),
  z.object({
    kind: z.literal('key'),
    selector: z.string().min(1).optional(),
    elementId: z.number().int().positive().optional(),
    combo: z.string().min(1),
    intent: z.string().optional(),
  }),
]);
export type DomAction = z.infer<typeof DomActionSchema>;

// ============================================================================
// 3. Extension <-> Daemon WebSocket Protocol Schemas (Zod Validated)
// ============================================================================

export const ViewportMetricsSchema = z.object({
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
  scrollX: z.number().default(0),
  scrollY: z.number().default(0),
  devicePixelRatio: z.number().positive().default(1),
});
export type ViewportMetrics = z.infer<typeof ViewportMetricsSchema>;

export const ExtensionToDaemonMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('browser_hello'),
    protocolVersion: z.string().default(BROWSER_BRIDGE_PROTOCOL_VERSION),
    extensionVersion: z.string().min(1),
    browserName: z.string().default('chrome'),
    capabilities: z
      .array(z.enum(['dom-grounding', 'dom-actions', 'privacy-shield', 'guide-highlights']))
      .default(['dom-grounding', 'dom-actions', 'privacy-shield', 'guide-highlights']),
  }),
  z.object({
    type: z.literal('dom_snapshot'),
    requestId: z.string().optional(),
    tabId: z.number().int().nonnegative(),
    url: z.string(),
    title: z.string(),
    viewport: ViewportMetricsSchema,
    elements: z.array(AccessibilityElementSchema),
    /** Map from stringified AccessibilityElement.id -> stable CSS/ARIA selector. */
    selectors: z.record(z.string()).default({}),
    blackoutZones: z.array(BlackoutZoneSchema).default([]),
    pageBlackedOut: z.boolean().default(false),
    pageBlackoutReason: z.string().optional(),
    extractionMs: z.number().nonnegative(),
    timestampMs: z.number().int(),
  }),
  z.object({
    type: z.literal('dom_action_result'),
    requestId: z.string().min(1),
    tabId: z.number().int().nonnegative(),
    ok: z.boolean(),
    actionKind: z.string().min(1),
    latencyMs: z.number().nonnegative(),
    error: z.string().optional(),
    cursorPosition: PointSchema.optional(),
  }),
  z.object({
    type: z.literal('privacy_shield_status'),
    tabId: z.number().int().nonnegative().optional(),
    url: z.string().optional(),
    enabled: z.boolean(),
    pageBlackedOut: z.boolean().default(false),
    blackoutZoneCount: z.number().int().nonnegative().default(0),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal('browser_heartbeat'),
    ts: z.number().int(),
    activeTabId: z.number().int().nonnegative().optional(),
    privacyShieldEnabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('browser_pong'),
    ts: z.number().int(),
  }),
]);
export type ExtensionToDaemonMessage = z.infer<typeof ExtensionToDaemonMessageSchema>;

export const DaemonToExtensionMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('daemon_welcome'),
    daemonVersion: z.string().min(1),
    sessionId: z.string().min(1),
    heartbeatIntervalMs: z.number().int().positive().default(15_000),
  }),
  z.object({
    type: z.literal('request_dom_snapshot'),
    requestId: z.string().min(1),
    tabId: z.number().int().nonnegative().optional(),
    includeShadowDom: z.boolean().default(true),
    maxElements: z.number().int().positive().default(250),
  }),
  z.object({
    type: z.literal('execute_dom_action'),
    requestId: z.string().min(1),
    tabId: z.number().int().nonnegative().optional(),
    action: DomActionSchema,
  }),
  z.object({
    type: z.literal('highlight_element'),
    tabId: z.number().int().nonnegative().optional(),
    selector: z.string().optional(),
    elementId: z.number().int().positive().optional(),
    bounds: RectSchema.optional(),
    label: z.string().optional(),
    stepNumber: z.number().int().positive().optional(),
    color: z.string().optional(),
    durationMs: z.number().int().positive().optional(),
  }),
  z.object({
    type: z.literal('clear_highlights'),
    tabId: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('set_privacy_shield'),
    enabled: z.boolean(),
    tabId: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('browser_ping'),
    ts: z.number().int(),
  }),
]);
export type DaemonToExtensionMessage = z.infer<typeof DaemonToExtensionMessageSchema>;

export function parseExtensionMessage(raw: unknown): ExtensionToDaemonMessage {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return ExtensionToDaemonMessageSchema.parse(parsed);
}

export function parseDaemonBridgeMessage(raw: unknown): DaemonToExtensionMessage {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return DaemonToExtensionMessageSchema.parse(parsed);
}

/**
 * Converts a browser `dom_snapshot` into a canonical `@libredive/shared`
 * `sandbox_state_sync` message so the extension can also stream grounded web
 * elements into an unmodified `/ws` daemon endpoint.
 */
export function domSnapshotToSandboxSyncMessage(
  snapshot: Extract<ExtensionToDaemonMessage, { type: 'dom_snapshot' }>,
): Extract<ClientToDaemonMessage, { type: 'sandbox_state_sync' }> {
  const safeElements: AccessibilityElement[] = snapshot.pageBlackedOut
    ? []
    : snapshot.elements.map((el) =>
        el.isSensitive ? { ...el, value: '[REDACTED]' } : el,
      );

  return {
    type: 'sandbox_state_sync',
    activeApp: snapshot.title || snapshot.url || 'Chrome',
    elements: safeElements,
    logicalWidth: Math.max(1, Math.round(snapshot.viewport.width || 1280)),
    logicalHeight: Math.max(1, Math.round(snapshot.viewport.height || 800)),
  };
}

// ============================================================================
// 4. WebSocket Bridge Client with Exponential Backoff & Fallback
// ============================================================================

export type BridgeConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export const WS_READY_STATE = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
} as const;

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface ReconnectBackoffOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  factor?: number;
  jitterRatio?: number;
  maxRetries?: number;
}

export interface BrowserBridgeClientOptions {
  /** Primary WebSocket URL (default: ws://127.0.0.1:43120/ws/browser). */
  url?: string;
  /** Optional fallback WebSocket URL (default: ws://127.0.0.1:43120/ws). */
  fallbackUrl?: string | null;
  /** Optional per-boot LibreDive daemon bearer token appended as `?token=<token>`. */
  authToken?: string | null;
  extensionVersion?: string;
  browserName?: string;
  autoReconnect?: boolean;
  backoff?: ReconnectBackoffOptions;
  webSocketFactory?: WebSocketFactory;
  onStateChange?: (state: BridgeConnectionState, activeUrl: string) => void;
  onMessage?: (message: DaemonToExtensionMessage) => void;
  onRawMessage?: (data: unknown) => void;
  onError?: (error: Error) => void;
}

export interface BridgeClientMetrics {
  state: BridgeConnectionState;
  activeUrl: string;
  usingFallback: boolean;
  hasAuthToken: boolean;
  reconnectAttempts: number;
  messagesSent: number;
  messagesReceived: number;
  lastConnectedAtMs: number | null;
  lastError: string | null;
}

/**
 * Safely appends `?token=<authToken>` to a WebSocket URL when a non-empty token is provided.
 */
export function appendAuthTokenToWsUrl(baseUrl: string, authToken?: string | null): string {
  const trimmed = authToken?.trim();
  if (!trimmed) return baseUrl;
  try {
    const parsed = new URL(baseUrl);
    parsed.searchParams.set('token', trimmed);
    return parsed.toString();
  } catch {
    const sep = baseUrl.includes('?') ? '&' : '?';
    return `${baseUrl}${sep}token=${encodeURIComponent(trimmed)}`;
  }
}

/**
 * Strips any `token` query parameter from a WebSocket URL before logging or displaying in UI.
 */
export function redactWsUrlToken(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.searchParams.has('token')) {
      parsed.searchParams.set('token', '[REDACTED]');
      return parsed.toString();
    }
    return rawUrl;
  } catch {
    return rawUrl.replace(/([?&]token=)[^&]*/gi, '$1[REDACTED]');
  }
}

export function computeBackoffDelayMs(
  attempt: number,
  options: ReconnectBackoffOptions = {},
  randomValue = Math.random(),
): number {
  const initialDelayMs = options.initialDelayMs ?? 500;
  const maxDelayMs = options.maxDelayMs ?? 30_000;
  const factor = options.factor ?? 2;
  const jitterRatio = options.jitterRatio ?? 0.2;

  const base = Math.min(maxDelayMs, initialDelayMs * Math.pow(factor, Math.max(0, attempt)));
  const clampedRand = Math.max(0, Math.min(1, randomValue));
  const jitter = base * jitterRatio * (clampedRand * 2 - 1);
  return Math.max(50, Math.round(base + jitter));
}

export class BrowserBridgeClient {
  private readonly primaryUrl: string;
  private readonly fallbackUrl: string | null;
  private readonly extensionVersion: string;
  private readonly browserName: string;
  private readonly autoReconnect: boolean;
  private readonly backoff: ReconnectBackoffOptions;
  private readonly wsFactory: WebSocketFactory;
  private readonly onStateChange?: (state: BridgeConnectionState, activeUrl: string) => void;
  private readonly onMessage?: (message: DaemonToExtensionMessage) => void;
  private readonly onRawMessage?: (data: unknown) => void;
  private readonly onError?: (error: Error) => void;

  private authToken: string | null;
  private socket: WebSocketLike | null = null;
  private state: BridgeConnectionState = 'disconnected';
  private activeUrl: string;
  private usingFallback = false;
  private manuallyClosed = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private messagesSent = 0;
  private messagesReceived = 0;
  private lastConnectedAtMs: number | null = null;
  private lastError: string | null = null;
  private openedOnceOnCurrentSocket = false;

  constructor(options: BrowserBridgeClientOptions = {}) {
    this.primaryUrl = options.url ?? DEFAULT_BROWSER_BRIDGE_WS_URL;
    this.fallbackUrl =
      options.fallbackUrl === undefined ? DEFAULT_DAEMON_FALLBACK_WS_URL : options.fallbackUrl;
    this.authToken = options.authToken?.trim() || null;
    this.extensionVersion = options.extensionVersion ?? '0.1.0';
    this.browserName = options.browserName ?? 'chrome';
    this.autoReconnect = options.autoReconnect ?? true;
    this.backoff = options.backoff ?? {};
    this.wsFactory =
      options.webSocketFactory ??
      ((url: string) => {
        if (typeof WebSocket === 'undefined') {
          throw new Error('Global WebSocket is unavailable; pass webSocketFactory.');
        }
        return new WebSocket(url) as unknown as WebSocketLike;
      });
    this.onStateChange = options.onStateChange;
    this.onMessage = options.onMessage;
    this.onRawMessage = options.onRawMessage;
    this.onError = options.onError;
    this.activeUrl = redactWsUrlToken(this.primaryUrl);
  }

  public setAuthToken(token: string | null): void {
    this.authToken = token?.trim() || null;
  }

  public getState(): BridgeConnectionState {
    return this.state;
  }

  public isConnected(): boolean {
    return this.state === 'connected' && this.socket?.readyState === WS_READY_STATE.OPEN;
  }

  public getMetrics(): BridgeClientMetrics {
    return {
      state: this.state,
      activeUrl: this.activeUrl,
      usingFallback: this.usingFallback,
      hasAuthToken: Boolean(this.authToken),
      reconnectAttempts: this.reconnectAttempts,
      messagesSent: this.messagesSent,
      messagesReceived: this.messagesReceived,
      lastConnectedAtMs: this.lastConnectedAtMs,
      lastError: this.lastError,
    };
  }

  public connect(): void {
    this.manuallyClosed = false;
    this.clearReconnectTimer();

    if (
      this.socket &&
      (this.socket.readyState === WS_READY_STATE.OPEN ||
        this.socket.readyState === WS_READY_STATE.CONNECTING)
    ) {
      return;
    }

    const baseTargetUrl =
      this.usingFallback && this.fallbackUrl ? this.fallbackUrl : this.primaryUrl;
    const dialUrl = appendAuthTokenToWsUrl(baseTargetUrl, this.authToken);
    const safeDisplayUrl = redactWsUrlToken(baseTargetUrl);
    this.activeUrl = safeDisplayUrl;
    this.openedOnceOnCurrentSocket = false;
    this.setState(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    let ws: WebSocketLike;
    try {
      ws = this.wsFactory(dialUrl);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.recordError(error);
      this.scheduleReconnect();
      return;
    }

    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.openedOnceOnCurrentSocket = true;
      this.reconnectAttempts = 0;
      this.lastConnectedAtMs = Date.now();
      this.lastError = null;
      this.setState('connected');

      if (!this.usingFallback) {
        this.send({
          type: 'browser_hello',
          protocolVersion: BROWSER_BRIDGE_PROTOCOL_VERSION,
          extensionVersion: this.extensionVersion,
          browserName: this.browserName,
          capabilities: ['dom-grounding', 'dom-actions', 'privacy-shield', 'guide-highlights'],
        });
      }
    };

    ws.onmessage = (event) => {
      if (this.socket !== ws) return;
      this.messagesReceived += 1;
      const rawData = typeof event.data === 'string' ? event.data : String(event.data);
      this.onRawMessage?.(rawData);

      try {
        const parsed = parseDaemonBridgeMessage(rawData);
        if (parsed.type === 'browser_ping') {
          this.send({ type: 'browser_pong', ts: parsed.ts });
        }
        this.onMessage?.(parsed);
      } catch (err) {
        // Ignore non-bridge daemon messages when connected to fallback /ws channel.
        if (!this.usingFallback) {
          const error = err instanceof Error ? err : new Error(String(err));
          this.recordError(error);
        }
      }
    };

    ws.onerror = () => {
      if (this.socket !== ws) return;
      this.recordError(new Error(`WebSocket error on ${safeDisplayUrl}`));
    };

    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;

      if (this.manuallyClosed) {
        this.setState('disconnected');
        return;
      }

      // If primary /ws/browser failed before opening and fallback /ws exists, try fallback next!
      if (!this.openedOnceOnCurrentSocket && !this.usingFallback && this.fallbackUrl) {
        this.usingFallback = true;
      } else if (this.usingFallback) {
        // Alternate back to primary on subsequent retries so we upgrade automatically once available.
        this.usingFallback = false;
      }

      this.scheduleReconnect();
    };
  }

  public disconnect(): void {
    this.manuallyClosed = true;
    this.clearReconnectTimer();
    const ws = this.socket;
    this.socket = null;
    if (ws) {
      try {
        ws.close(1000, 'client_disconnect');
      } catch {
        // Ignore close errors on already-closed sockets.
      }
    }
    this.setState('disconnected');
  }

  /**
   * Sends a Zod-validated ExtensionToDaemonMessage over the bridge WebSocket.
   * When connected to the fallback `/ws` daemon endpoint, `dom_snapshot` messages
   * are automatically adapted into `sandbox_state_sync` frames.
   */
  public send(message: ExtensionToDaemonMessage): boolean {
    if (!this.isConnected() || !this.socket) {
      return false;
    }

    const validated = ExtensionToDaemonMessageSchema.parse(message);

    try {
      if (this.usingFallback) {
        if (validated.type === 'dom_snapshot') {
          const adapted = domSnapshotToSandboxSyncMessage(validated);
          this.socket.send(JSON.stringify(adapted));
          this.messagesSent += 1;
          return true;
        }
        if (validated.type === 'browser_heartbeat') {
          this.socket.send(JSON.stringify({ type: 'ping', ts: validated.ts }));
          this.messagesSent += 1;
          return true;
        }
        return false;
      }

      this.socket.send(JSON.stringify(validated));
      this.messagesSent += 1;
      return true;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.recordError(error);
      return false;
    }
  }

  /** Sends a raw JSON payload (e.g., `set_hud_state` to focus Skydive HUD). */
  public sendRawJson(payload: Record<string, unknown>): boolean {
    if (!this.isConnected() || !this.socket) {
      return false;
    }
    try {
      this.socket.send(JSON.stringify(payload));
      this.messagesSent += 1;
      return true;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.recordError(error);
      return false;
    }
  }

  private scheduleReconnect(): void {
    if (!this.autoReconnect || this.manuallyClosed) {
      this.setState('disconnected');
      return;
    }

    const maxRetries = this.backoff.maxRetries;
    if (maxRetries !== undefined && this.reconnectAttempts >= maxRetries) {
      this.setState('disconnected');
      return;
    }

    const delayMs = computeBackoffDelayMs(this.reconnectAttempts, this.backoff);
    this.reconnectAttempts += 1;
    this.setState('reconnecting');

    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manuallyClosed) {
        this.connect();
      }
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private setState(next: BridgeConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange?.(next, this.activeUrl);
  }

  private recordError(error: Error): void {
    this.lastError = error.message;
    this.onError?.(error);
  }
}
