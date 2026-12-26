import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import {
  discoverAllProviders,
  type DiscoverAllProvidersReport,
} from '@libredive/providers';
import {
  BROWSER_BRIDGE_WS_PATH,
  DaemonToExtensionMessageSchema,
  DomActionSchema,
  domSnapshotToSandboxSyncMessage,
  parseExtensionMessage,
  type DaemonToExtensionMessage,
  type DomAction,
  type ExtensionToDaemonMessage,
} from '@libredive/browser-bridge';
import {
  ControlModeSchema,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  parseClientMessage,
  RectSchema,
  RouterPresetIdSchema,
  SkydiveSettingsSchema,
  type AccessibilityElement,
  type BlackoutZone,
  type ComputerAction,
  type ControlMode,
  type DaemonToClientMessage,
  type ProviderConfig,
  type RouterProfile,
} from '@libredive/shared';
import { UpsertAppProfileInputSchema } from './app-profiles.js';
import { SkydiveOrchestrator, type OrchestratorOptions } from './orchestrator.js';
import { CreateRoutineInputSchema, InstallRoutineTemplateInputSchema } from './routines.js';
import { LibreDiveSessionBundleSchema, scrubValueDeep } from './session-recorder.js';
import type { CoreDependencies, DemoScenarioId, TimelineStepStatus } from './types.js';

export const CORE_DAEMON_VERSION = '0.1.0';

export type BrowserDomSnapshotMessage = Extract<ExtensionToDaemonMessage, { type: 'dom_snapshot' }>;
export type BrowserDomActionResultMessage = Extract<
  ExtensionToDaemonMessage,
  { type: 'dom_action_result' }
>;

const BrowserActionRequestSchema = z.object({
  action: DomActionSchema,
  tabId: z.number().int().nonnegative().optional(),
  mode: ControlModeSchema.optional(),
  timeoutMs: z.number().int().min(200).max(30_000).default(5_000),
});

const DemoScenarioRequestSchema = z.object({
  scenarioId: z.enum(['guide-chart', 'email-safety', 'act-spreadsheet', 'terminal-danger']),
});

const CompileRoutineRequestSchema = z.object({
  description: z.string().min(1),
  id: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  voiceTrigger: z.string().min(1).optional(),
  mode: ControlModeSchema.optional(),
  appName: z.string().optional(),
  defaultParams: z.record(z.string()).optional(),
  save: z.boolean().optional(),
});

const ReplaySessionRequestSchema = z.object({
  bundle: LibreDiveSessionBundleSchema,
  mode: ControlModeSchema.optional(),
});

const WhitelistRectsRequestSchema = z.object({
  rects: z.array(RectSchema),
});

const RecordRoutineFromTimelineSchema = z.object({
  fromTimeline: z.literal(true),
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  voiceTrigger: z.string().min(1).optional(),
  turnId: z.string().optional(),
  limit: z.number().int().positive().optional(),
  mode: ControlModeSchema.optional(),
  tags: z.array(z.string()).optional(),
});

const RunRoutineRequestSchema = z.object({
  params: z.record(z.string()).optional(),
  mode: ControlModeSchema.optional(),
  async: z.boolean().optional(),
});

const CallToolRequestSchema = z.object({
  name: z.string().min(1),
  args: z.record(z.unknown()).default({}),
  mode: ControlModeSchema.optional(),
  async: z.boolean().optional(),
});

const RegisterMcpServerRequestSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1).optional(),
    transport: z.enum(['stdio', 'http']),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    cwd: z.string().optional(),
    env: z.record(z.string()).optional(),
    url: z.string().url().optional(),
    headers: z.record(z.string()).optional(),
    enabled: z.boolean().optional(),
    requestTimeoutMs: z.number().int().positive().optional(),
    autoReconnect: z.boolean().optional(),
    scrubEnv: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.transport === 'stdio' && !val.command) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['command'],
        message: 'command is required when transport is "stdio"',
      });
    }
    if (val.transport === 'http' && !val.url) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['url'],
        message: 'url is required when transport is "http"',
      });
    }
  });

export interface SkydiveDaemonOptions extends OrchestratorOptions {
  host?: string;
  port?: number;
  /** Explicit per-boot bearer token (defaults to env LIBREDIVE_AUTH_TOKEN or 32-byte CSPRNG hex). */
  authToken?: string;
  /** Optional file path to persist the daemon auth token with 0600 permissions. */
  tokenFilePath?: string;
  orchestrator?: SkydiveOrchestrator;
}

export interface DaemonListenInfo {
  host: string;
  port: number;
  httpUrl: string;
  wsUrl: string;
}

/**
 * Local HTTP + WebSocket Core Daemon (`127.0.0.1:43120` default).
 * Serves REST control/status endpoints and full-duplex Zod-validated `/ws` pub/sub
 * for simultaneous clients (Electron OverlayWindow + PillWindow + ConfirmWindow + Web Sandbox).
 */
export class SkydiveDaemon {
  public readonly orchestrator: SkydiveOrchestrator;

  private readonly host: string;
  private requestedPort: number;
  private boundPort: number | null = null;
  private readonly startedAtMs = Date.now();
  private readonly deps: CoreDependencies;
  private readonly authToken: string;
  private readonly tokenFilePath?: string;

  private httpServer: Server | null = null;
  private wss: WebSocketServer | null = null;
  private browserWss: WebSocketServer | null = null;
  private readonly clients = new Set<WebSocket>();
  private readonly browserClients = new Set<WebSocket>();
  private latestBrowserSnapshot: BrowserDomSnapshotMessage | null = null;
  private readonly pendingBrowserActions = new Map<
    string,
    {
      resolve: (result: BrowserDomActionResultMessage) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private unsubscribeOrchestrator: (() => void) | null = null;

  constructor(options: SkydiveDaemonOptions = {}) {
    this.host = options.host ?? DEFAULT_DAEMON_HOST;
    this.requestedPort = options.port ?? DEFAULT_DAEMON_PORT;
    this.deps = options.deps ?? {};
    this.authToken =
      options.authToken?.trim() ||
      process.env.LIBREDIVE_AUTH_TOKEN?.trim() ||
      process.env.LIBREDIVE_DAEMON_TOKEN?.trim() ||
      randomBytes(32).toString('hex');
    this.tokenFilePath = options.tokenFilePath;
    this.orchestrator = options.orchestrator ?? new SkydiveOrchestrator(options);
  }

  public getAuthToken(): string {
    return this.authToken;
  }

  public getClientCount(): number {
    return this.clients.size;
  }

  public getBrowserClientCount(): number {
    return this.browserClients.size;
  }

  public getLatestBrowserSnapshot(): BrowserDomSnapshotMessage | null {
    return this.latestBrowserSnapshot;
  }

  public getAddress(): DaemonListenInfo | null {
    if (this.boundPort === null) return null;
    return {
      host: this.host,
      port: this.boundPort,
      httpUrl: `http://${this.host}:${this.boundPort}`,
      wsUrl: `ws://${this.host}:${this.boundPort}/ws`,
    };
  }

  public async start(): Promise<DaemonListenInfo> {
    if (this.httpServer) {
      const addr = this.getAddress();
      if (addr) return addr;
    }

    if (this.tokenFilePath) {
      try {
        mkdirSync(dirname(this.tokenFilePath), { recursive: true, mode: 0o700 });
        writeFileSync(this.tokenFilePath, `${this.authToken}\n`, { encoding: 'utf8', mode: 0o600 });
        chmodSync(this.tokenFilePath, 0o600);
      } catch {
        // Non-fatal in read-only environments
      }
    }

    const server = createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    const wss = new WebSocketServer({ noServer: true });
    const browserWss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (request, socket, head) => {
      // 1. Strict Host validation (prevents DNS rebinding on WS upgrades)
      if (!isAllowedHostHeader(request.headers.host)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const url = new URL(request.url ?? '/', `http://${this.host}`);
      const authed = this.isRequestAuthenticated(request, url, true);

      // 2. Strict Origin allowlist (prevents Cross-Site WebSocket Hijacking / CSWSH)
      const originHeader = request.headers.origin;
      if (originHeader !== undefined) {
        const originAllowed =
          isAllowedOriginHeader(originHeader) || (originHeader === 'null' && authed);
        if (!originAllowed) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
      }

      // 3. Per-boot Bearer token auth required on ALL WS upgrades (/ws and /ws/browser)
      if (!authed) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      if (url.pathname === '/ws') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
        return;
      }
      if (url.pathname === BROWSER_BRIDGE_WS_PATH) {
        browserWss.handleUpgrade(request, socket, head, (ws) => {
          browserWss.emit('connection', ws, request);
        });
        return;
      }
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
    });

    wss.on('connection', (ws) => {
      this.handleWsConnection(ws);
    });

    browserWss.on('connection', (ws) => {
      this.handleBrowserWsConnection(ws);
    });

    this.unsubscribeOrchestrator = this.orchestrator.subscribe((msg) => {
      this.broadcast(msg);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.requestedPort, this.host, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const addr = server.address() as AddressInfo | null;
    this.boundPort = addr?.port ?? this.requestedPort;
    this.httpServer = server;
    this.wss = wss;
    this.browserWss = browserWss;

    return {
      host: this.host,
      port: this.boundPort,
      httpUrl: `http://${this.host}:${this.boundPort}`,
      wsUrl: `ws://${this.host}:${this.boundPort}/ws`,
    };
  }

  public async stop(): Promise<void> {
    if (this.unsubscribeOrchestrator) {
      this.unsubscribeOrchestrator();
      this.unsubscribeOrchestrator = null;
    }

    for (const ws of [...this.clients]) {
      try {
        ws.close(1001, 'Daemon shutting down');
      } catch {
        // Ignore close error
      }
    }
    this.clients.clear();

    for (const ws of [...this.browserClients]) {
      try {
        ws.close(1001, 'Daemon shutting down');
      } catch {
        // Ignore close error
      }
    }
    this.browserClients.clear();

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
    }

    for (const [reqId, pending] of this.pendingBrowserActions) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Daemon shutting down'));
      this.pendingBrowserActions.delete(reqId);
    }

    if (this.browserWss) {
      await new Promise<void>((resolve) => {
        this.browserWss!.close(() => resolve());
      });
      this.browserWss = null;
    }

    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer!.close(() => resolve());
      });
      this.httpServer = null;
    }

    this.boundPort = null;
    await this.orchestrator.dispose();
  }

  public broadcast(message: DaemonToClientMessage): void {
    if (this.clients.size === 0) return;
    const payload = JSON.stringify(message);
    for (const ws of this.clients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      }
    }
  }

  public sendToBrowserExtension(message: DaemonToExtensionMessage): number {
    const validated = DaemonToExtensionMessageSchema.parse(message);
    const payload = JSON.stringify(validated);
    let sent = 0;
    for (const ws of this.browserClients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
        sent++;
      }
    }
    return sent;
  }

  /**
   * SafetyGate-checked bidirectional DOM action dispatcher (`Daemon -> /ws/browser -> Chrome MV3 Extension`)
   * with correlated `requestId` promise resolution on `dom_action_result` (fixes P1-R4-1).
   */
  public async executeBrowserDomAction(params: {
    action: DomAction;
    tabId?: number;
    mode?: ControlMode;
    timeoutMs?: number;
    /** Internal: true ONLY when SkydiveOrchestrator already evaluated & approved SafetyGate for this action. */
    skipSafetyConfirm?: boolean;
  }): Promise<{
    ok: boolean;
    statusCode: number;
    requestId?: string;
    result?: BrowserDomActionResultMessage;
    dryRun?: boolean;
    blockedBySafety?: boolean;
    safetyVerdict?: string;
    matchedRule?: string;
    error?: string;
  }> {
    const startedMs = Date.now();
    const mode = params.mode ?? this.orchestrator.getState().controlMode;
    const snapshot = this.latestBrowserSnapshot;
    const targetElement = resolveBrowserDomTargetElement(params.action, snapshot);
    const syntheticAction = domActionToComputerAction(params.action, targetElement);

    // Hard-block actions when the active browser tab itself is blacked out (e.g. banking domain)
    if (snapshot?.pageBlackedOut) {
      const blockedEval = {
        verdict: 'block' as const,
        riskLevel: 'critical' as const,
        matchedRule: 'blackout-zone:browser-page',
        title: 'Protected Privacy Blackout Page',
        description:
          snapshot.pageBlackoutReason ??
          'Active browser tab is protected by LibreDive Privacy Shield.',
        targetApp: 'Chrome',
        targetElementLabel: targetElement?.name,
      };
      this.orchestrator.safetyGate.recordAudit(syntheticAction, blockedEval);
      this.orchestrator.timeline.record({
        action: syntheticAction,
        mode,
        status: 'blocked',
        providerLabel: 'chrome-extension',
        modelId: 'dom-bridge',
        latency: { execMs: 0, totalMs: Math.max(0, Date.now() - startedMs) },
        estimatedCostUsd: 0,
        safety: {
          verdict: blockedEval.verdict,
          riskLevel: blockedEval.riskLevel,
          matchedRule: blockedEval.matchedRule,
        },
        appName: 'Chrome',
        summary: `Blocked browser DOM ${params.action.kind} on blacked-out page`,
        error: blockedEval.description,
      });
      return {
        ok: false,
        statusCode: 403,
        blockedBySafety: true,
        safetyVerdict: 'block',
        matchedRule: blockedEval.matchedRule,
        error: blockedEval.description,
      };
    }

    const foregroundWindow = snapshot
      ? {
          pid: 0,
          windowId: `tab-${snapshot.tabId}`,
          title: snapshot.title,
          appName: 'Google Chrome',
          isSensitive: snapshot.pageBlackedOut,
          url: snapshot.url,
        }
      : await this.orchestrator.driver.getForegroundWindow().catch(() => null);

    const evaluation = this.orchestrator.safetyGate.evaluateAction(syntheticAction, {
      controlMode: mode,
      settings: this.orchestrator.getState().settings,
      foregroundWindow,
      targetElement,
      activeElements: snapshot?.elements ?? [],
    });

    if (evaluation.verdict === 'block') {
      this.orchestrator.safetyGate.recordAudit(syntheticAction, evaluation);
      this.orchestrator.timeline.record({
        action: syntheticAction,
        mode,
        status: 'blocked',
        providerLabel: 'chrome-extension',
        modelId: 'dom-bridge',
        latency: { execMs: 0, totalMs: Math.max(0, Date.now() - startedMs) },
        estimatedCostUsd: 0,
        safety: {
          verdict: evaluation.verdict,
          riskLevel: evaluation.riskLevel,
          matchedRule: evaluation.matchedRule,
        },
        appName: 'Google Chrome',
        summary: `Blocked browser DOM ${params.action.kind} (${evaluation.matchedRule})`,
        error: evaluation.description,
      });
      return {
        ok: false,
        statusCode: 403,
        blockedBySafety: true,
        safetyVerdict: evaluation.verdict,
        matchedRule: evaluation.matchedRule,
        error: evaluation.description,
      };
    }

    if (evaluation.verdict === 'dry-run-preview') {
      this.orchestrator.safetyGate.recordAudit(syntheticAction, evaluation);
      this.orchestrator.timeline.record({
        action: syntheticAction,
        mode,
        status: 'dry-run',
        providerLabel: 'chrome-extension',
        modelId: 'dom-bridge',
        latency: { execMs: 0, totalMs: Math.max(0, Date.now() - startedMs) },
        estimatedCostUsd: 0,
        safety: {
          verdict: evaluation.verdict,
          riskLevel: evaluation.riskLevel,
          matchedRule: evaluation.matchedRule,
        },
        appName: 'Google Chrome',
        summary: `Dry-run preview for browser DOM ${params.action.kind}`,
      });
      return {
        ok: true,
        statusCode: 200,
        dryRun: true,
        safetyVerdict: 'dry-run-preview',
        matchedRule: evaluation.matchedRule,
      };
    }

    let safetyDecision: 'approve' | 'deny' | 'always-allow-session' | 'always-block' | undefined;
    if (evaluation.verdict === 'confirm' && !params.skipSafetyConfirm) {
      const resolution = await this.orchestrator.safetyGate.requestConfirmation(
        syntheticAction,
        evaluation,
      );
      safetyDecision = resolution.decision;
      this.orchestrator.safetyGate.recordAudit(syntheticAction, evaluation, resolution);

      if (resolution.decision !== 'approve' && resolution.decision !== 'always-allow-session') {
        const errText = resolution.timedOut
          ? 'Browser DOM action confirmation timed out (default deny)'
          : 'Browser DOM action denied by user';
        this.orchestrator.timeline.record({
          action: syntheticAction,
          mode,
          status: 'denied',
          providerLabel: 'chrome-extension',
          modelId: 'dom-bridge',
          latency: { execMs: 0, totalMs: Math.max(0, Date.now() - startedMs) },
          estimatedCostUsd: 0,
          safety: {
            verdict: evaluation.verdict,
            riskLevel: evaluation.riskLevel,
            matchedRule: evaluation.matchedRule,
            decision: safetyDecision,
          },
          appName: 'Google Chrome',
          summary: `Denied browser DOM ${params.action.kind}`,
          error: errText,
        });
        return {
          ok: false,
          statusCode: 403,
          blockedBySafety: true,
          safetyVerdict: 'confirm',
          matchedRule: evaluation.matchedRule,
          error: errText,
        };
      }
    } else {
      this.orchestrator.safetyGate.recordAudit(syntheticAction, evaluation);
    }

    if (this.browserClients.size === 0) {
      return {
        ok: false,
        statusCode: 503,
        safetyVerdict: evaluation.verdict,
        matchedRule: evaluation.matchedRule,
        error: 'No Chrome Companion Extension connected to /ws/browser',
      };
    }

    const requestId = `bact-${randomUUID().slice(0, 8)}`;
    const timeoutMs = params.timeoutMs ?? 5_000;

    const resultPromise = new Promise<BrowserDomActionResultMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingBrowserActions.delete(requestId);
        reject(new Error(`Timed out waiting for dom_action_result (${timeoutMs}ms)`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
      this.pendingBrowserActions.set(requestId, { resolve, reject, timer });
    });

    const sent = this.sendToBrowserExtension({
      type: 'execute_dom_action',
      requestId,
      tabId: params.tabId ?? snapshot?.tabId,
      action: params.action,
    });

    if (sent === 0) {
      const pending = this.pendingBrowserActions.get(requestId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingBrowserActions.delete(requestId);
      }
      return {
        ok: false,
        statusCode: 503,
        requestId,
        error: 'No open Chrome Companion Extension socket available',
      };
    }

    try {
      const result = await resultPromise;
      this.orchestrator.timeline.record({
        action: syntheticAction,
        mode,
        status: result.ok ? 'executed' : 'failed',
        providerLabel: 'chrome-extension',
        modelId: 'dom-bridge',
        latency: {
          execMs: Math.round(result.latencyMs),
          totalMs: Math.max(0, Date.now() - startedMs),
        },
        estimatedCostUsd: 0,
        safety: {
          verdict: evaluation.verdict,
          riskLevel: evaluation.riskLevel,
          matchedRule: evaluation.matchedRule,
          decision: safetyDecision,
        },
        appName: 'Google Chrome',
        summary: result.ok
          ? `Executed browser DOM ${result.actionKind}`
          : `Browser DOM ${result.actionKind} failed: ${result.error ?? 'error'}`,
        error: result.error,
      });

      return {
        ok: result.ok,
        statusCode: result.ok ? 200 : 400,
        requestId,
        result,
        safetyVerdict: evaluation.verdict,
        matchedRule: evaluation.matchedRule,
        error: result.error,
      };
    } catch (err) {
      return {
        ok: false,
        statusCode: 504,
        requestId,
        safetyVerdict: evaluation.verdict,
        matchedRule: evaluation.matchedRule,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private handleBrowserWsConnection(ws: WebSocket): void {
    this.browserClients.add(ws);

    const welcome = DaemonToExtensionMessageSchema.parse({
      type: 'daemon_welcome',
      daemonVersion: CORE_DAEMON_VERSION,
      sessionId: `browser-${randomUUID().slice(0, 8)}`,
      heartbeatIntervalMs: 15_000,
    });
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(welcome));
    }

    ws.on('message', (data) => {
      void this.handleBrowserWsRawMessage(ws, data.toString('utf8'));
    });

    ws.on('close', () => {
      this.browserClients.delete(ws);
    });

    ws.on('error', () => {
      this.browserClients.delete(ws);
    });
  }

  private async handleBrowserWsRawMessage(ws: WebSocket, raw: string): Promise<void> {
    let parsed: ExtensionToDaemonMessage;
    try {
      parsed = parseExtensionMessage(raw);
    } catch {
      return;
    }

    switch (parsed.type) {
      case 'browser_hello': {
        const welcome = DaemonToExtensionMessageSchema.parse({
          type: 'daemon_welcome',
          daemonVersion: CORE_DAEMON_VERSION,
          sessionId: `browser-${randomUUID().slice(0, 8)}`,
          heartbeatIntervalMs: 15_000,
        });
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(welcome));
        }
        return;
      }

      case 'dom_snapshot': {
        this.latestBrowserSnapshot = parsed;
        // 1. Forward DOM AccessibilityElement[] into orchestrator via standard sandbox_state_sync
        await this.orchestrator.handleClientMessage(domSnapshotToSandboxSyncMessage(parsed));
        // 2. Replace browser-ext:* BlackoutZones cleanly (clearing stale zones on clean pages — fixes P2-R4-2!)
        const currentZones = this.orchestrator.getState().settings.blackoutZones;
        const nonBrowserZones = currentZones.filter((z) => !z.id.startsWith('browser-ext:'));
        const hadBrowserZones = nonBrowserZones.length !== currentZones.length;
        const browserZones: BlackoutZone[] = parsed.blackoutZones.map((zone) => ({
          ...zone,
          id: zone.id.startsWith('browser-ext:') ? zone.id : `browser-ext:${zone.id}`,
        }));
        if (browserZones.length > 0 || hadBrowserZones) {
          await this.orchestrator.updateSettings({
            blackoutZones: [...nonBrowserZones, ...browserZones],
          });
        }
        return;
      }

      case 'browser_heartbeat': {
        const ping = DaemonToExtensionMessageSchema.parse({
          type: 'browser_ping',
          ts: parsed.ts,
        });
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(ping));
        }
        return;
      }

      case 'dom_action_result': {
        const pending = this.pendingBrowserActions.get(parsed.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingBrowserActions.delete(parsed.requestId);
          pending.resolve(parsed);
        }
        return;
      }

      case 'privacy_shield_status':
      case 'browser_pong':
        return;
    }
  }

  private handleWsConnection(ws: WebSocket): void {
    this.clients.add(ws);

    // Send immediate full state snapshot upon connect
    this.sendToClient(ws, {
      type: 'state_snapshot',
      state: this.orchestrator.getState(),
    });

    ws.on('message', (data) => {
      void this.handleWsRawMessage(ws, data.toString('utf8'));
    });

    ws.on('close', () => {
      this.clients.delete(ws);
    });

    ws.on('error', () => {
      this.clients.delete(ws);
    });
  }

  private async handleWsRawMessage(ws: WebSocket, raw: string): Promise<void> {
    let parsed;
    try {
      parsed = parseClientMessage(raw);
    } catch (err) {
      this.sendToClient(ws, {
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: err instanceof Error ? err.message : 'Invalid client message payload',
        recoverable: true,
      });
      return;
    }

    // Handle ping directly per-socket to avoid broadcasting pongs to unrelated clients
    if (parsed.type === 'ping') {
      this.sendToClient(ws, { type: 'pong', ts: parsed.ts });
      return;
    }

    try {
      await this.orchestrator.handleClientMessage(parsed);
    } catch (err) {
      this.sendToClient(ws, {
        type: 'error',
        code: 'HANDLER_ERROR',
        message: err instanceof Error ? err.message : String(err),
        recoverable: true,
      });
    }
  }

  private sendToClient(ws: WebSocket, message: DaemonToClientMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();

    // 1. Strict Host header check (defends against DNS rebinding attacks)
    if (!isAllowedHostHeader(req.headers.host)) {
      this.sendJson(res, 403, { ok: false, error: 'Forbidden: untrusted Host header' });
      return;
    }

    const url = new URL(req.url ?? '/', `http://${this.host}`);
    const pathname = url.pathname;
    const authed = this.isRequestAuthenticated(req, url);

    // 2. Strict Origin allowlist (replaces wildcard CORS; blocks foreign sites & unauthed Origin: null)
    const originHeader = req.headers.origin;
    if (originHeader !== undefined) {
      if (isAllowedOriginHeader(originHeader)) {
        this.applyCorsHeaders(res, originHeader);
      } else if (originHeader === 'null' && authed) {
        // Authenticated Electron file:// renderer — do NOT emit wildcard or 'null' ACAO
        res.setHeader('Vary', 'Origin');
      } else {
        this.sendJson(res, 403, { ok: false, error: 'Forbidden: untrusted Origin header' });
        return;
      }
    }

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // GET /health — unauthenticated callers receive ONLY minimal { ok: true, authRequired: true }
      if (method === 'GET' && pathname === '/health') {
        if (!authed) {
          this.sendJson(res, 200, {
            ok: true,
            authRequired: true,
          });
          return;
        }
        const state = this.orchestrator.getState();
        this.sendJson(res, 200, {
          ok: true,
          authRequired: true,
          version: CORE_DAEMON_VERSION,
          uptimeMs: Date.now() - this.startedAtMs,
          clients: this.clients.size,
          hudState: state.hudState,
          phase: this.orchestrator.getPhase(),
          controlMode: state.controlMode,
          platform: this.orchestrator.driver.platform,
          port: this.boundPort ?? this.requestedPort,
          visionStats: this.orchestrator.visionBuffer.getStats(),
          voiceStats: this.orchestrator.voicePipeline.getStats(),
        });
        return;
      }

      // 3. Per-boot Bearer auth required on ALL /api/* routes (P0-CORE-1)
      if (pathname.startsWith('/api/') && !authed) {
        this.sendJson(res, 401, {
          ok: false,
          error: 'Unauthorized: missing or invalid daemon auth token',
        });
        return;
      }

      // 4. Enforce Content-Type: application/json on POST/PUT/PATCH requests with bodies (anti-CSRF)
      if (
        (method === 'POST' || method === 'PUT' || method === 'PATCH') &&
        hasNonEmptyBodySignal(req) &&
        !isJsonContentType(req.headers['content-type'])
      ) {
        this.sendJson(res, 415, {
          ok: false,
          error: 'Unsupported Media Type: Content-Type must be application/json',
        });
        return;
      }

      // GET /api/state
      if (method === 'GET' && pathname === '/api/state') {
        this.sendJson(res, 200, this.orchestrator.getState());
        return;
      }

      // GET /api/status (authenticated lightweight status summary for CLI/desktop/packaging probes)
      if (method === 'GET' && pathname === '/api/status') {
        const state = this.orchestrator.getState();
        const catalogProviders = this.deps.providerCatalog?.listProviders?.();
        const providerCount = catalogProviders
          ? catalogProviders.length
          : state.settings.providerConfigs.length;
        this.sendJson(res, 200, {
          ok: true,
          daemonConnected: true,
          version: CORE_DAEMON_VERSION,
          uptimeMs: Date.now() - this.startedAtMs,
          mode: state.controlMode,
          hudState: state.hudState,
          phase: this.orchestrator.getPhase(),
          activeProvider: state.settings.roleAssignments.plannerProviderId,
          providerCount,
          clients: this.clients.size,
          browserClients: this.browserClients.size,
          platform: this.orchestrator.driver.platform,
          port: this.boundPort ?? this.requestedPort,
          visionStats: this.orchestrator.visionBuffer.getStats(),
          voiceStats: this.orchestrator.voicePipeline.getStats(),
        });
        return;
      }

      // GET /api/settings
      if (method === 'GET' && pathname === '/api/settings') {
        this.sendJson(res, 200, this.orchestrator.getState().settings);
        return;
      }

      // POST | PATCH | PUT /api/settings
      if (
        (method === 'POST' || method === 'PATCH' || method === 'PUT') &&
        pathname === '/api/settings'
      ) {
        const body = await this.readJsonBody(req);
        const parsedPatch = SkydiveSettingsSchema.partial().safeParse(body);
        if (!parsedPatch.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid settings patch',
            issues: parsedPatch.error.issues,
          });
          return;
        }
        const updated = await this.orchestrator.updateSettings(parsedPatch.data);
        this.sendJson(res, 200, { ok: true, settings: updated });
        return;
      }

      // GET /api/providers
      if (method === 'GET' && pathname === '/api/providers') {
        const state = this.orchestrator.getState();
        const catalogProviders: ProviderConfig[] =
          this.deps.providerCatalog?.listProviders?.() ?? state.settings.providerConfigs;
        const presets: RouterProfile[] = this.deps.providerCatalog?.listPresets?.() ?? [];
        const discovery = this.orchestrator.getLastDiscovery();
        this.sendJson(res, 200, {
          activePresetId: state.settings.activePresetId,
          roleAssignments: state.settings.roleAssignments,
          providers: catalogProviders,
          presets,
          health: discovery.health,
          models: discovery.models,
        });
        return;
      }

      // GET /api/providers/discover (Wave 17A zero-leak local + cloud env auto-setup scanner)
      if (method === 'GET' && pathname === '/api/providers/discover') {
        const timeoutParam = Number(url.searchParams.get('timeoutMs') ?? '');
        const timeoutMs =
          Number.isFinite(timeoutParam) && timeoutParam >= 50 && timeoutParam <= 5_000
            ? timeoutParam
            : undefined;
        const includeOpenRouterCatalog = url.searchParams.get('includeOpenRouterCatalog') === 'true';

        const report = (
          this.deps.providerCatalog?.discoverAll
            ? await this.deps.providerCatalog.discoverAll({
                timeoutMs,
                includeOpenRouterCatalog,
              })
            : await discoverAllProviders({
                env: process.env,
                timeoutMs,
                includeOpenRouterCatalog,
              })
        ) as DiscoverAllProvidersReport;

        this.sendJson(res, 200, {
          ok: true,
          localRuntimes: report.localHealth,
          cloudEnv: report.cloudProviders,
          ...report,
        });
        return;
      }

      // POST /api/providers/test (returns live healthCheck status + exact error details)
      if (method === 'POST' && pathname === '/api/providers/test') {
        const body = (await this.readJsonBody(req)) as { providerId?: string };
        const providerId = typeof body?.providerId === 'string' ? body.providerId.trim() : '';
        if (!providerId) {
          this.sendJson(res, 400, { ok: false, error: 'providerId is required' });
          return;
        }
        const status = await this.orchestrator.testProvider(providerId);
        this.sendJson(res, status.ok ? 200 : 502, { ok: status.ok, status });
        return;
      }

      // POST /api/cursor/test (glides separate AI cursor + click ripple without moving OS mouse)
      if (method === 'POST' && pathname === '/api/cursor/test') {
        const result = await this.orchestrator.testSeparateCursor();
        this.sendJson(res, 200, result);
        return;
      }

      // POST /api/providers/auto-apply (Wave 17A: discover & apply recommended routing preset cleanly)
      if (method === 'POST' && pathname === '/api/providers/auto-apply') {
        const body = (await this.readJsonBody(req)) as {
          timeoutMs?: number;
          presetId?: string;
        };
        const timeoutMs =
          typeof body?.timeoutMs === 'number' && body.timeoutMs >= 50 && body.timeoutMs <= 5_000
            ? body.timeoutMs
            : undefined;

        const report = (
          this.deps.providerCatalog?.discoverAll
            ? await this.deps.providerCatalog.discoverAll({
                timeoutMs,
                includeOpenRouterCatalog: false,
              })
            : await discoverAllProviders({
                env: process.env,
                timeoutMs,
                includeOpenRouterCatalog: false,
              })
        ) as DiscoverAllProvidersReport;

        let targetPresetId = report.recommendedPreset.presetId;
        if (body?.presetId !== undefined) {
          const parsedPreset = RouterPresetIdSchema.safeParse(body.presetId);
          if (!parsedPreset.success) {
            this.sendJson(res, 400, {
              ok: false,
              error: 'Invalid presetId',
              issues: parsedPreset.error.issues,
            });
            return;
          }
          targetPresetId = parsedPreset.data;
        }

        await this.orchestrator.handleClientMessage({
          type: 'select_preset',
          presetId: targetPresetId,
        });

        // If dual-local LFM3-Omni + LFM3-VL cascade was detected, ensure Role C grounder targets llama-cpp-vl
        if (report.recommendedPreset.isDualLocalCascade) {
          const vlModel =
            report.models.find((m) => m.providerId === 'llama-cpp-vl')?.id ??
            'LiquidAI/LFM3-VL-2B-GGUF:Q4_0';
          const current = this.orchestrator.getState().settings;
          await this.orchestrator.updateSettings({
            roleAssignments: {
              ...current.roleAssignments,
              grounderProviderId: 'llama-cpp-vl',
              grounderModel: vlModel,
            },
          });
        }

        this.sendJson(res, 200, {
          ok: true,
          appliedPresetId: this.orchestrator.getState().settings.activePresetId,
          recommendedPreset: report.recommendedPreset,
          routingChain: report.routingChain,
          localRuntimes: report.localHealth,
          cloudEnv: report.cloudProviders,
          settings: this.orchestrator.getState().settings,
        });
        return;
      }

      // GET | POST /api/discovery
      if ((method === 'GET' || method === 'POST') && pathname === '/api/discovery') {
        const includeCloud = url.searchParams.get('includeCloud') !== 'false';
        const discovery = await this.orchestrator.discoverProviders(includeCloud);
        this.sendJson(res, 200, {
          ok: true,
          ...discovery,
        });
        return;
      }

      // POST /api/memory/reset
      if (method === 'POST' && pathname === '/api/memory/reset') {
        const result = this.orchestrator.resetMemory();
        this.sendJson(res, 200, {
          ok: true,
          ...result,
        });
        return;
      }

      // POST /api/demo/scenario
      if (method === 'POST' && pathname === '/api/demo/scenario') {
        const body = await this.readJsonBody(req);
        const parsed = DemoScenarioRequestSchema.safeParse(body);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid demo scenarioId',
            supported: ['guide-chart', 'email-safety', 'act-spreadsheet', 'terminal-danger'],
          });
          return;
        }
        const scenarioId: DemoScenarioId = parsed.data.scenarioId;
        // For interactive confirmation scenarios (email-safety / terminal-danger), allow async fire-and-return when `async: true`
        const runAsync = Boolean(
          body && typeof body === 'object' && 'async' in body && (body as { async?: unknown }).async,
        );
        if (runAsync) {
          void this.orchestrator.runDemoScenario(scenarioId);
          this.sendJson(res, 202, { ok: true, scenarioId, started: true });
          return;
        }
        const result = await this.orchestrator.runDemoScenario(scenarioId);
        this.sendJson(res, 200, result);
        return;
      }

      // POST /api/whitelist-rects (Desktop ConfirmWindow + PillWindow takeover whitelist)
      if (method === 'POST' && pathname === '/api/whitelist-rects') {
        const body = await this.readJsonBody(req);
        const parsed = WhitelistRectsRequestSchema.safeParse(body);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid rects payload',
            issues: parsed.error.issues,
          });
          return;
        }
        this.orchestrator.driver.setTakeoverWhitelistRects?.(parsed.data.rects);
        this.sendJson(res, 200, {
          ok: true,
          count: parsed.data.rects.length,
        });
        return;
      }

      // GET /api/routines
      if (method === 'GET' && pathname === '/api/routines') {
        this.sendJson(res, 200, {
          routines: this.orchestrator.routines.list(),
        });
        return;
      }

      // GET /api/routines/templates (Wave 20 curated Starter Routine Library)
      if (method === 'GET' && pathname === '/api/routines/templates') {
        this.sendJson(res, 200, {
          ok: true,
          templates: this.orchestrator.routines.listTemplates(),
        });
        return;
      }

      // POST /api/routines/install-template (idempotent starter routine install)
      if (method === 'POST' && pathname === '/api/routines/install-template') {
        const body = await this.readJsonBody(req);
        const parsed = InstallRoutineTemplateInputSchema.safeParse(body);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid template install payload',
            issues: parsed.error.issues,
          });
          return;
        }
        const installed = this.orchestrator.routines.installTemplate(parsed.data.templateId);
        if (!installed) {
          this.sendJson(res, 404, {
            ok: false,
            error: `Starter routine template "${parsed.data.templateId}" not found`,
          });
          return;
        }
        this.sendJson(res, installed.alreadyInstalled ? 200 : 201, {
          ok: true,
          alreadyInstalled: installed.alreadyInstalled,
          routine: installed.routine,
        });
        return;
      }

      // POST /api/routines (create/save custom routine OR record from ActionTimeline)
      if (method === 'POST' && pathname === '/api/routines') {
        const body = await this.readJsonBody(req);
        const fromTimelineParsed = RecordRoutineFromTimelineSchema.safeParse(body);
        if (fromTimelineParsed.success) {
          try {
            const routine = this.orchestrator.routines.recordFromTimeline(
              this.orchestrator.timeline,
              fromTimelineParsed.data,
            );
            this.sendJson(res, 201, { ok: true, routine });
          } catch (err) {
            this.sendJson(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          return;
        }

        const parsed = CreateRoutineInputSchema.safeParse(body);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid routine payload',
            issues: parsed.error.issues,
          });
          return;
        }
        const routine = this.orchestrator.routines.save(parsed.data);
        this.sendJson(res, 201, { ok: true, routine });
        return;
      }

      // POST /api/routines/:id/run
      const routineRunMatch = pathname.match(/^\/api\/routines\/([^/]+)\/run$/);
      if (method === 'POST' && routineRunMatch && routineRunMatch[1]) {
        const routineId = decodeURIComponent(routineRunMatch[1]);
        if (!this.orchestrator.routines.get(routineId)) {
          this.sendJson(res, 404, { ok: false, error: `Routine "${routineId}" not found` });
          return;
        }
        const body = await this.readJsonBody(req);
        const parsed = RunRoutineRequestSchema.safeParse(body);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid routine execution payload',
            issues: parsed.error.issues,
          });
          return;
        }
        if (parsed.data.async) {
          void this.orchestrator.executeRoutine(routineId, parsed.data.params, parsed.data.mode);
          this.sendJson(res, 202, { ok: true, routineId, started: true });
          return;
        }
        const result = await this.orchestrator.executeRoutine(
          routineId,
          parsed.data.params,
          parsed.data.mode,
        );
        this.sendJson(res, 200, result);
        return;
      }

      // DELETE /api/routines/:id
      const routineDeleteMatch = pathname.match(/^\/api\/routines\/([^/]+)$/);
      if (method === 'DELETE' && routineDeleteMatch && routineDeleteMatch[1]) {
        const routineId = decodeURIComponent(routineDeleteMatch[1]);
        const deleted = this.orchestrator.routines.delete(routineId);
        if (!deleted) {
          this.sendJson(res, 404, { ok: false, error: `Routine "${routineId}" not found` });
          return;
        }
        this.sendJson(res, 200, { ok: true, id: routineId, deleted: true });
        return;
      }

      // GET /api/timeline (scrubbed for PII/secrets — P1-CORE-6)
      if (method === 'GET' && pathname === '/api/timeline') {
        if (url.searchParams.get('export') === '1') {
          const parsedExport = JSON.parse(this.orchestrator.timeline.exportJson()) as unknown;
          const exported = JSON.stringify(scrubValueDeep(parsedExport), null, 2);
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(exported),
          });
          res.end(exported);
          return;
        }
        const limitParam = Number(url.searchParams.get('limit') ?? '200');
        const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 200;
        const statusParam = url.searchParams.get('status') as TimelineStepStatus | null;
        this.sendJson(res, 200, {
          entries: scrubValueDeep(
            this.orchestrator.timeline.list({
              limit,
              status: statusParam ?? undefined,
            }),
          ),
          summary: this.orchestrator.timeline.getSummary(),
        });
        return;
      }

      // POST /api/timeline/undo
      if (method === 'POST' && pathname === '/api/timeline/undo') {
        const result = await this.orchestrator.undoLastStep();
        this.sendJson(res, result.ok ? 200 : 404, result);
        return;
      }

      // GET /api/tools
      if (method === 'GET' && pathname === '/api/tools') {
        const [servers, tools] = await Promise.all([
          this.orchestrator.listToolServers(),
          this.orchestrator.listTools(),
        ]);
        this.sendJson(res, 200, { servers, tools });
        return;
      }

      // POST /api/tools/call (ALWAYS evaluated through deterministic SafetyGate!)
      if (method === 'POST' && pathname === '/api/tools/call') {
        const body = await this.readJsonBody(req);
        const parsed = CallToolRequestSchema.safeParse(body);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid tool call payload',
            issues: parsed.error.issues,
          });
          return;
        }
        if (parsed.data.async) {
          void this.orchestrator.callTool(parsed.data.name, parsed.data.args, {
            mode: parsed.data.mode,
          });
          this.sendJson(res, 202, { ok: true, toolName: parsed.data.name, started: true });
          return;
        }
        const result = await this.orchestrator.callTool(parsed.data.name, parsed.data.args, {
          mode: parsed.data.mode,
        });
        const statusCode = result.blockedBySafety ? 403 : result.ok ? 200 : 400;
        this.sendJson(res, statusCode, result);
        return;
      }

      // GET /api/mcp/servers
      if (method === 'GET' && pathname === '/api/mcp/servers') {
        const servers = await this.orchestrator.listToolServers();
        this.sendJson(res, 200, { servers });
        return;
      }

      // POST /api/mcp/servers (ALWAYS gated by SafetyGate + Guide Mode hard lock — P0-CORE-2!)
      if (method === 'POST' && pathname === '/api/mcp/servers') {
        if (!this.deps.toolExecutor?.addServer) {
          this.sendJson(res, 501, {
            ok: false,
            error: 'Runtime MCP server registration is not supported by the active tool executor',
          });
          return;
        }
        const body = await this.readJsonBody(req);
        const parsed = RegisterMcpServerRequestSchema.safeParse(body);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid MCP server configuration',
            issues: parsed.error.issues,
          });
          return;
        }

        const currentMode = this.orchestrator.getState().controlMode;
        const syntheticAction: ComputerAction =
          parsed.data.transport === 'stdio'
            ? {
                kind: 'type',
                text: [parsed.data.command ?? '', ...(parsed.data.args ?? [])].join(' ').trim(),
                pressEnter: true,
                intent: `Register stdio MCP server "${parsed.data.id}"`,
              }
            : {
                kind: 'open_url',
                url: parsed.data.url ?? '',
                intent: `Register HTTP MCP server "${parsed.data.id}"`,
              };

        // 1. Hard-block in Guide Mode (Read-Only Lock)
        if (currentMode === 'guide') {
          const guideEval = {
            verdict: 'block' as const,
            riskLevel: 'critical' as const,
            matchedRule: 'guide-mode-readonly-lock',
            title: 'Blocked by Guide Mode Read-Only Lock',
            description: 'Registering or spawning an MCP server is hard-blocked in Guide Mode.',
            targetElementLabel: parsed.data.name,
          };
          this.orchestrator.safetyGate.recordAudit(syntheticAction, guideEval);
          this.sendJson(res, 403, {
            ok: false,
            blockedBySafety: true,
            matchedRule: guideEval.matchedRule,
            error: guideEval.description,
          });
          return;
        }

        // 2. Deterministic SafetyGate confirmation (CRITICAL risk for spawning stdio / connecting remote HTTP MCP)
        const baseEval = this.orchestrator.safetyGate.evaluateAction(syntheticAction, {
          controlMode: currentMode,
          settings: this.orchestrator.getState().settings,
        });
        if (baseEval.verdict === 'block') {
          this.orchestrator.safetyGate.recordAudit(syntheticAction, baseEval);
          this.sendJson(res, 403, {
            ok: false,
            blockedBySafety: true,
            matchedRule: baseEval.matchedRule,
            error: baseEval.description,
          });
          return;
        }

        const confirmEval = {
          verdict: 'confirm' as const,
          riskLevel: 'critical' as const,
          matchedRule:
            baseEval.verdict === 'confirm'
              ? baseEval.matchedRule
              : `mcp-server-register:${parsed.data.transport}`,
          title: `Confirm Runtime MCP Server (${parsed.data.transport})`,
          description:
            parsed.data.transport === 'stdio'
              ? `Spawn local stdio MCP command "${parsed.data.command}" for server "${parsed.data.name}".`
              : `Connect runtime HTTP MCP server "${parsed.data.name}" at ${parsed.data.url}.`,
          targetElementLabel: parsed.data.name,
        };

        const runAsync = Boolean(
          body && typeof body === 'object' && 'async' in body && (body as { async?: unknown }).async,
        );

        const performRegistration = async () => {
          const resolution = await this.orchestrator.safetyGate.requestConfirmation(
            syntheticAction,
            confirmEval,
          );
          this.orchestrator.safetyGate.recordAudit(syntheticAction, confirmEval, resolution);
          if (resolution.decision !== 'approve' && resolution.decision !== 'always-allow-session') {
            return {
              ok: false as const,
              statusCode: 403,
              error: resolution.timedOut
                ? 'MCP server registration confirmation timed out (default deny)'
                : 'MCP server registration denied by user',
              blockedBySafety: true,
              matchedRule: confirmEval.matchedRule,
            };
          }
          try {
            const server = await this.deps.toolExecutor!.addServer!(parsed.data);
            return { ok: true as const, statusCode: 201, server };
          } catch (err) {
            return {
              ok: false as const,
              statusCode: 400,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        };

        if (runAsync) {
          void performRegistration();
          this.sendJson(res, 202, {
            ok: true,
            id: parsed.data.id,
            awaitingConfirmation: true,
          });
          return;
        }

        const outcome = await performRegistration();
        const { statusCode, ...restBody } = outcome;
        this.sendJson(res, statusCode, restBody);
        return;
      }

      // DELETE /api/mcp/servers/:id (disconnect & remove runtime MCP server)
      const mcpDeleteMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)$/);
      if (method === 'DELETE' && mcpDeleteMatch && mcpDeleteMatch[1]) {
        if (!this.deps.toolExecutor?.removeServer) {
          this.sendJson(res, 501, {
            ok: false,
            error: 'Runtime MCP server removal is not supported by the active tool executor',
          });
          return;
        }
        const serverId = decodeURIComponent(mcpDeleteMatch[1]);
        const removed = await this.deps.toolExecutor.removeServer(serverId);
        if (!removed) {
          this.sendJson(res, 404, { ok: false, error: `MCP server "${serverId}" not found` });
          return;
        }
        this.sendJson(res, 200, { ok: true, id: serverId, removed: true });
        return;
      }

      // GET /api/profiles
      if (method === 'GET' && pathname === '/api/profiles') {
        const activeProfile = await this.orchestrator.getActiveAppProfile();
        this.sendJson(res, 200, {
          profiles: this.orchestrator.appProfiles.list(),
          activeProfile,
        });
        return;
      }

      // POST /api/profiles (create or update a Per-App Smart Profile)
      if (method === 'POST' && pathname === '/api/profiles') {
        const body = await this.readJsonBody(req);
        const parsed = UpsertAppProfileInputSchema.safeParse(body);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid app profile payload',
            issues: parsed.error.issues,
          });
          return;
        }
        const profile = this.orchestrator.appProfiles.upsert(parsed.data);
        this.sendJson(res, 201, { ok: true, profile });
        return;
      }

      // POST /api/routines/compile (Natural-Language Routine Compiler + SafetyGate preview)
      if (method === 'POST' && pathname === '/api/routines/compile') {
        const body = await this.readJsonBody(req);
        const parsed = CompileRoutineRequestSchema.safeParse(body);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid routine compile payload',
            issues: parsed.error.issues,
          });
          return;
        }
        try {
          const compiled = this.orchestrator.compileRoutine(parsed.data.description, parsed.data);
          this.sendJson(res, 200, { ok: true, ...compiled });
        } catch (err) {
          this.sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      // GET /api/session/export (portable privacy-redacted .libredive-session.json bundle)
      if (method === 'GET' && pathname === '/api/session/export') {
        const bundle = this.orchestrator.exportSessionBundle();
        const payload = JSON.stringify(bundle, null, 2);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${bundle.sessionId}.libredive-session.json"`,
          'Content-Length': Buffer.byteLength(payload),
        });
        res.end(payload);
        return;
      }

      // POST /api/session/replay (replays validated .libredive-session.json bundle safely)
      if (method === 'POST' && pathname === '/api/session/replay') {
        const body = await this.readJsonBody(req);
        // Support either `{ bundle, mode }` OR direct raw `.libredive-session.json` object
        const wrapped = ReplaySessionRequestSchema.safeParse(body);
        if (wrapped.success) {
          const result = await this.orchestrator.replaySession(wrapped.data.bundle, {
            mode: wrapped.data.mode,
          });
          this.sendJson(res, 200, result);
          return;
        }
        const direct = LibreDiveSessionBundleSchema.safeParse(body);
        if (direct.success) {
          const result = await this.orchestrator.replaySession(direct.data);
          this.sendJson(res, 200, result);
          return;
        }
        this.sendJson(res, 400, {
          ok: false,
          error: 'Invalid .libredive-session.json replay payload',
          issues: wrapped.error.issues,
        });
        return;
      }

      // GET /api/browser (Chrome MV3 Companion Extension bridge state + latest DOM snapshot)
      if (method === 'GET' && pathname === '/api/browser') {
        this.sendJson(res, 200, {
          wsPath: BROWSER_BRIDGE_WS_PATH,
          connectedClients: this.browserClients.size,
          latestSnapshot: this.latestBrowserSnapshot,
        });
        return;
      }

      // POST /api/browser/action (SafetyGate-checked bidirectional DOM action dispatch over /ws/browser)
      if (method === 'POST' && pathname === '/api/browser/action') {
        const body = await this.readJsonBody(req);
        const parsed = BrowserActionRequestSchema.safeParse(body);
        if (!parsed.success) {
          this.sendJson(res, 400, {
            ok: false,
            error: 'Invalid browser DOM action payload',
            issues: parsed.error.issues,
          });
          return;
        }
        const outcome = await this.executeBrowserDomAction(parsed.data);
        const { statusCode, ...responseBody } = outcome;
        this.sendJson(res, statusCode, responseBody);
        return;
      }

      // GET /api/displays (multi-monitor & high-DPI display topology via driver.getDisplays)
      if (method === 'GET' && pathname === '/api/displays') {
        const driverWithDisplays = this.orchestrator.driver as {
          platform: string;
          getDisplays?: () => Promise<unknown[]> | unknown[];
        };
        const displays = driverWithDisplays.getDisplays
          ? await driverWithDisplays.getDisplays()
          : [
              {
                id: 'display-1',
                name: 'Primary Display',
                primary: true,
                bounds: { x: 0, y: 0, width: 1280, height: 800 },
                workArea: { x: 0, y: 0, width: 1280, height: 800 },
                physicalBounds: { x: 0, y: 0, width: 1280, height: 800 },
                dpiScale: 1,
                rotation: 0,
                connected: true,
              },
            ];
        this.sendJson(res, 200, {
          platform: this.orchestrator.driver.platform,
          displays,
        });
        return;
      }

      // GET /api/advisor (ProviderSpeedCostAdvisor rankings + Skydive $100-$500/mo savings + runtime stats)
      if (method === 'GET' && pathname === '/api/advisor') {
        const parseOptionalNum = (key: string): number | undefined => {
          const raw = url.searchParams.get(key);
          if (raw === null) return undefined;
          const n = Number(raw);
          return Number.isFinite(n) && n >= 0 ? n : undefined;
        };
        const activeMinutes = parseOptionalNum('activeMinutes');
        const idleMinutes = parseOptionalNum('idleMinutes');
        const sessionsPerMonth = parseOptionalNum('sessionsPerMonth');

        if (this.deps.advisorHook) {
          const snapshot = this.deps.advisorHook.getSnapshot({
            activeMinutes,
            idleMinutes,
            sessionsPerMonth,
          });
          this.sendJson(res, 200, {
            ok: true,
            ...snapshot,
          });
          return;
        }

        // Graceful fallback when running standalone SkydiveDaemon without wired advisorHook
        this.sendJson(res, 200, {
          ok: true,
          rankings: {
            voice: { best: null, ranked: [] },
            planner: { best: null, ranked: [] },
            grounder: { best: null, ranked: [] },
          },
          savings: null,
          providerStats: [],
          sessionSummary: null,
        });
        return;
      }

      // GET /api/audit (scrubbed for PII/secrets — P1-CORE-6)
      if (method === 'GET' && pathname === '/api/audit') {
        const limitParam = Number(url.searchParams.get('limit') ?? '200');
        const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 200;
        this.sendJson(res, 200, {
          entries: scrubValueDeep(this.orchestrator.getSafetyAuditLog(limit)),
        });
        return;
      }

      this.sendJson(res, 404, {
        ok: false,
        error: `Not found: ${method} ${pathname}`,
      });
    } catch (err) {
      if (err instanceof InvalidJsonBodyError) {
        this.sendJson(res, 400, {
          ok: false,
          error: err.message,
        });
        return;
      }
      if (err instanceof PayloadTooLargeError) {
        const payload = JSON.stringify({ ok: false, error: err.message });
        if (!res.headersSent) {
          res.writeHead(413, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(payload),
            Connection: 'close',
          });
        }
        res.end(payload);
        return;
      }
      if (err instanceof UnsupportedMediaTypeError) {
        this.sendJson(res, 415, {
          ok: false,
          error: err.message,
        });
        return;
      }
      this.sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private isRequestAuthenticated(
    req: IncomingMessage,
    url: URL,
    allowQueryToken = false,
  ): boolean {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string') {
      const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
      if (bearerMatch?.[1] && safeTokenEquals(bearerMatch[1].trim(), this.authToken)) {
        return true;
      }
    }

    const tokenHeader = req.headers['x-libredive-token'];
    if (typeof tokenHeader === 'string' && safeTokenEquals(tokenHeader.trim(), this.authToken)) {
      return true;
    }

    // P2-R2-2: ?token= query-parameter auth is STRICTLY restricted to WebSocket upgrades (/ws, /ws/browser)
    if (allowQueryToken) {
      const queryToken = url.searchParams.get('token');
      if (queryToken && safeTokenEquals(queryToken.trim(), this.authToken)) {
        return true;
      }

      const wsProtocol = req.headers['sec-websocket-protocol'];
      if (typeof wsProtocol === 'string') {
        for (const proto of wsProtocol.split(',').map((p) => p.trim())) {
          if (proto.startsWith('libredive.auth.')) {
            const candidate = proto.slice('libredive.auth.'.length);
            if (safeTokenEquals(candidate, this.authToken)) {
              return true;
            }
          }
        }
      }
    }

    return false;
  }

  private applyCorsHeaders(res: ServerResponse, allowedOrigin: string): void {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-LibreDive-Token',
    );
  }

  private sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
    const payload = JSON.stringify(body);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
    });
    res.end(payload);
  }

  private readJsonBody(req: IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const maxBytes = 2 * 1024 * 1024; // 2 MB guard

      // Upfront Content-Length check avoids buffering oversized payloads and cleanly returns 413
      const declaredLenHeader = req.headers['content-length'];
      if (typeof declaredLenHeader === 'string') {
        const declaredLen = Number(declaredLenHeader);
        if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
          req.resume();
          reject(new PayloadTooLargeError('Request body exceeds 2 MB limit'));
          return;
        }
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let rejected = false;

      req.on('data', (chunk: Buffer) => {
        if (rejected) return;
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          rejected = true;
          chunks.length = 0;
          req.resume();
          reject(new PayloadTooLargeError('Request body exceeds 2 MB limit'));
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', () => {
        if (rejected) return;
        if (chunks.length === 0) {
          resolve({});
          return;
        }
        const text = Buffer.concat(chunks).toString('utf8').trim();
        if (!text) {
          resolve({});
          return;
        }
        if (!isJsonContentType(req.headers['content-type'])) {
          reject(
            new UnsupportedMediaTypeError(
              'Unsupported Media Type: Content-Type must be application/json',
            ),
          );
          return;
        }
        try {
          resolve(JSON.parse(text));
        } catch (err) {
          reject(
            new InvalidJsonBodyError(
              err instanceof Error ? `Invalid JSON body: ${err.message}` : 'Invalid JSON body',
            ),
          );
        }
      });

      req.on('error', (err) => {
        if (!rejected) reject(err);
      });
    });
  }
}

class InvalidJsonBodyError extends Error {}
class PayloadTooLargeError extends Error {}
class UnsupportedMediaTypeError extends Error {}

const ALLOWED_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
const ALLOWED_ORIGIN_PATTERNS = [
  /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i,
  /^chrome-extension:\/\/[a-z0-9_-]+$/i,
  /^app:\/\/[a-z0-9._-]+$/i,
];

function isAllowedHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  return ALLOWED_HOST_RE.test(hostHeader.trim());
}

function isAllowedOriginHeader(originHeader: string): boolean {
  const trimmed = originHeader.trim();
  return ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(trimmed));
}

function hasNonEmptyBodySignal(req: IncomingMessage): boolean {
  const lenHeader = req.headers['content-length'];
  if (typeof lenHeader === 'string' && Number(lenHeader) > 0) return true;
  if (typeof req.headers['transfer-encoding'] === 'string') return true;
  return false;
}

function isJsonContentType(contentType: string | undefined): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(';')[0]?.trim().toLowerCase();
  return mediaType === 'application/json' || Boolean(mediaType?.endsWith('+json'));
}

function safeTokenEquals(candidate: string, expected: string): boolean {
  if (!candidate || !expected) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function resolveBrowserDomTargetElement(
  action: DomAction,
  snapshot: BrowserDomSnapshotMessage | null,
): AccessibilityElement | null {
  if (!snapshot) return null;
  if ('elementId' in action && action.elementId !== undefined) {
    const byId = snapshot.elements.find((e) => e.id === action.elementId);
    if (byId) return byId;
  }
  if ('selector' in action && action.selector) {
    for (const [idStr, sel] of Object.entries(snapshot.selectors)) {
      if (sel === action.selector) {
        const match = snapshot.elements.find((e) => e.id === Number(idStr));
        if (match) return match;
      }
    }
  }
  if ('x' in action && 'y' in action && action.x !== undefined && action.y !== undefined) {
    const hit = snapshot.elements.find(
      (e) =>
        action.x! >= e.bounds.x &&
        action.x! <= e.bounds.x + e.bounds.width &&
        action.y! >= e.bounds.y &&
        action.y! <= e.bounds.y + e.bounds.height,
    );
    if (hit) return hit;
  }
  return null;
}

function domActionToComputerAction(
  action: DomAction,
  targetElement: AccessibilityElement | null,
): ComputerAction {
  const targetLabel =
    targetElement?.name ?? ('selector' in action ? action.selector : undefined) ?? action.intent;

  switch (action.kind) {
    case 'click':
      return {
        kind: 'click',
        button: action.button ?? 'left',
        clicks: 1,
        x: action.x,
        y: action.y,
        elementId: action.elementId,
        targetDescription: targetLabel,
        intent: action.intent,
      };
    case 'double_click':
      return {
        kind: 'click',
        button: action.button ?? 'left',
        clicks: 2,
        x: action.x,
        y: action.y,
        elementId: action.elementId,
        targetDescription: targetLabel,
        intent: action.intent,
      };
    case 'type':
      return {
        kind: 'type',
        text: action.text,
        pressEnter: action.pressEnter,
        intent: action.intent ?? targetLabel,
      };
    case 'scroll':
      return {
        kind: 'scroll',
        direction: action.direction,
        amount: action.amount,
        x: action.x,
        y: action.y,
        elementId: action.elementId,
        intent: action.intent,
      };
    case 'focus':
      return {
        kind: 'click',
        button: 'left',
        clicks: 1,
        x: action.x,
        y: action.y,
        elementId: action.elementId,
        targetDescription: targetLabel,
        intent: action.intent ?? 'focus',
      };
    case 'select_option':
      return {
        kind: 'click',
        button: 'left',
        clicks: 1,
        elementId: action.elementId,
        targetDescription: targetLabel ?? action.label ?? action.value,
        intent: action.intent ?? `select ${action.label ?? action.value ?? ''}`.trim(),
      };
    case 'key':
      return {
        kind: 'key',
        combo: action.combo,
        intent: action.intent,
      };
  }
}

export function createCoreDaemon(options?: SkydiveDaemonOptions): SkydiveDaemon {
  return new SkydiveDaemon(options);
}
