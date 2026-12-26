import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import {
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  parseDaemonMessage,
  type ClientToDaemonMessage,
  type ComputerAction,
  type ControlMode,
  type DaemonToClientMessage,
  type DiscoveredModel,
  type OverlayState,
  type ProviderConfig,
  type ProviderHealthStatus,
  type RouterPresetId,
  type RouterProfile,
  type SafetyRiskLevel,
  type SkydiveSettings,
} from '@libredive/shared';
import { redactSecrets } from './format.js';

export interface DaemonConnectionOptions {
  url?: string;
  host?: string;
  port?: number;
  token?: string;
  tokenFile?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface ResolvedDaemonConnection {
  httpUrl: string;
  wsUrl: string;
  token: string | undefined;
  tokenSource: 'flag' | 'env' | 'file' | 'none';
  tokenFilePath: string;
}

export interface DaemonHealthResponse {
  ok: boolean;
  authRequired?: boolean;
  version?: string;
  uptimeMs?: number;
  clients?: number;
  hudState?: string;
  phase?: string;
  controlMode?: ControlMode;
  platform?: string;
  port?: number;
  visionStats?: {
    running: boolean;
    effectiveFps: number;
    bufferedFrames: number;
  };
  voiceStats?: {
    connected: boolean;
    muted: boolean;
    mode?: string;
  };
}

export interface DaemonStatusResponse {
  ok: boolean;
  daemonConnected: boolean;
  version: string;
  uptimeMs: number;
  mode: ControlMode;
  hudState: string;
  phase: string;
  activeProvider: string;
  providerCount: number;
  clients: number;
  browserClients: number;
  platform: string;
  port: number;
}

export interface DaemonProvidersResponse {
  activePresetId: RouterPresetId;
  roleAssignments: SkydiveSettings['roleAssignments'];
  providers: ProviderConfig[];
  presets: RouterProfile[];
  health: ProviderHealthStatus[];
  models: DiscoveredModel[];
}

export interface DaemonDiscoveryResponse {
  ok: boolean;
  health: ProviderHealthStatus[];
  models: DiscoveredModel[];
}

export interface DaemonBrowserResponse {
  wsPath: string;
  connectedClients: number;
  latestSnapshot: {
    tabId: number;
    url: string;
    title: string;
    pageBlackedOut: boolean;
    pageBlackoutReason?: string;
    elements: unknown[];
  } | null;
}

export interface DaemonDisplayInfo {
  id: string;
  name: string;
  primary: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  dpiScale: number;
  connected?: boolean;
}

export interface DaemonDisplaysResponse {
  platform: string;
  displays: DaemonDisplayInfo[];
}

export interface DaemonAppProfile {
  id: string;
  name: string;
  appPatterns?: string[];
  defaultMode?: ControlMode;
  builtIn?: boolean;
}

export interface DaemonProfilesResponse {
  profiles: DaemonAppProfile[];
  activeProfile: DaemonAppProfile | null;
}

export interface DaemonToolServer {
  id: string;
  name: string;
  transport: string;
  commandOrUrl?: string;
  connected: boolean;
  toolCount: number;
  error?: string;
}

export interface DaemonToolDescriptor {
  name: string;
  serverId: string;
  serverName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  riskLevel?: SafetyRiskLevel;
  category?: string;
  readOnly?: boolean;
}

export interface DaemonToolsResponse {
  servers: DaemonToolServer[];
  tools: DaemonToolDescriptor[];
}

export interface DaemonToolCallResponse {
  ok: boolean;
  toolName: string;
  serverId?: string;
  output?: unknown;
  error?: string;
  latencyMs: number;
  blockedBySafety?: boolean;
  safetyVerdict?: string;
  matchedRule?: string;
}

export interface DaemonRoutine {
  id: string;
  name: string;
  description: string;
  voiceTrigger: string;
  mode: ControlMode;
  builtIn?: boolean;
  appName?: string;
  tags?: string[];
  defaultParams?: Record<string, string>;
  actions: ComputerAction[];
}

export interface DaemonRoutinesResponse {
  routines: DaemonRoutine[];
}

export interface DaemonRoutineRunResponse {
  ok: boolean;
  routineId: string;
  routineName: string;
  mode: ControlMode;
  actionsExecuted: number;
  actionsBlocked: number;
  aborted: boolean;
  summary: string;
  error?: string;
}

export interface DaemonRoutineCompileResponse {
  ok: boolean;
  routine: DaemonRoutine;
  extractedVariables: string[];
  safetyPreview: {
    overallVerdict: 'safe' | 'requires-confirmation' | 'blocked';
    safeCount: number;
    confirmCount: number;
    blockedCount: number;
    stepChecks: Array<{
      stepIndex: number;
      action: ComputerAction;
      verdict: string;
      riskLevel: SafetyRiskLevel;
      matchedRule: string;
      title: string;
      description: string;
    }>;
  };
  warnings: string[];
}

export interface DaemonRoutineTemplate {
  id: string;
  title: string;
  description: string;
  triggerPhrase: string;
  voiceTriggers: string[];
  mode: 'guide' | 'act';
  category: string;
  icon: string;
  safetyBadge: string;
  safetySummary: string;
  appName?: string;
  tags?: string[];
  stepDescriptions: string[];
  defaultParams?: Record<string, string>;
  speak?: string;
  actions: ComputerAction[];
  installed?: boolean;
}

export interface DaemonRoutineTemplatesResponse {
  ok: boolean;
  templates: DaemonRoutineTemplate[];
}

export interface DaemonInstallTemplateResponse {
  ok: boolean;
  alreadyInstalled?: boolean;
  routine?: DaemonRoutine;
  error?: string;
}

export interface DaemonMemoryResetResponse {
  ok: boolean;
  clearedMemories: number;
  clearedTurns: number;
  resetCount: number;
}

export interface DaemonSessionBundle {
  version: number;
  sessionId: string;
  exportedAtMs: number;
  redacted?: boolean;
  timeline?: unknown[];
  [key: string]: unknown;
}

export interface DaemonRankedProvider {
  providerId: string;
  providerKind: ProviderConfig['kind'];
  model: string;
  score: number;
  estimatedTtftMs: number;
  estimatedTokensPerSec: number;
  isFree: boolean;
  isLocal: boolean;
  estimatedCostPer1kTurnsUsd: number;
  successRate: number;
  rateLimitRate: number;
  reasons: string[];
}

export interface DaemonSkydiveTierComparison {
  tier: 'pro-100' | 'pro-200' | 'pro-500';
  label: string;
  skydiveMonthlyUsd: number;
  skydiveCreditsPerMin: number;
  creditsAvoided: number;
  monthlySavingsUsd: number;
  annualSavingsUsd: number;
  savingsPercent: number;
}

export interface DaemonSkydiveSavingsReport {
  libreDiveSessionCostUsd: number;
  libreDiveProjectedMonthlyCostUsd: number;
  totalMinutesAnalyzed: number;
  zeroSilentBurnMinutesSaved: number;
  tiers: {
    pro100: DaemonSkydiveTierComparison;
    pro200: DaemonSkydiveTierComparison;
    pro500: DaemonSkydiveTierComparison;
  };
  headline: string;
}

export interface DaemonProviderRuntimeStats {
  providerId: string;
  providerKind: ProviderConfig['kind'];
  lastModel?: string;
  emaTtftMs: number | null;
  emaTokensPerSec: number | null;
  emaTotalLatencyMs: number | null;
  totalCalls: number;
  successCount: number;
  errorCount: number;
  rateLimit429Count: number;
  successRate: number;
  rateLimitRate: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  audioMinutes: number;
  totalCostUsd: number;
  lastUpdatedMs: number;
}

export interface DaemonAdvisorRoleRanking {
  best: DaemonRankedProvider | null;
  ranked: DaemonRankedProvider[];
}

export interface DaemonAdvisorResponse {
  ok?: boolean;
  rankings: {
    voice: DaemonAdvisorRoleRanking | DaemonRankedProvider[];
    planner: DaemonAdvisorRoleRanking | DaemonRankedProvider[];
    grounder: DaemonAdvisorRoleRanking | DaemonRankedProvider[];
  };
  savings: DaemonSkydiveSavingsReport | null;
  providerStats: DaemonProviderRuntimeStats[] | Record<string, DaemonProviderRuntimeStats>;
  sessionSummary?: Record<string, unknown> | null;
}

export class DaemonApiError extends Error {
  public readonly statusCode: number;
  public readonly body?: unknown;

  constructor(message: string, statusCode: number, body?: unknown, token?: string) {
    super(redactSecrets(message, [token]));
    this.name = 'DaemonApiError';
    this.statusCode = statusCode;
    this.body = body;
  }
}

export function getDefaultTokenFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.LIBREDIVE_TOKEN_FILE?.trim();
  if (fromEnv) return fromEnv;
  const home = env.HOME || env.USERPROFILE || homedir();
  return join(home, '.libredive', 'daemon-token');
}

export function resolveDaemonConnection(
  opts: DaemonConnectionOptions = {},
): ResolvedDaemonConnection {
  const env = opts.env ?? process.env;
  const tokenFilePath = opts.tokenFile?.trim() || getDefaultTokenFilePath(env);

  let httpUrl: string;
  const rawUrl = opts.url?.trim() || env.LIBREDIVE_URL?.trim();
  if (rawUrl) {
    httpUrl = rawUrl.replace(/\/+$/, '');
  } else {
    const host = opts.host?.trim() || env.LIBREDIVE_HOST?.trim() || DEFAULT_DAEMON_HOST;
    const envPort = env.LIBREDIVE_PORT ? Number(env.LIBREDIVE_PORT) : undefined;
    const port =
      opts.port !== undefined && Number.isFinite(opts.port)
        ? opts.port
        : envPort !== undefined && Number.isFinite(envPort)
          ? envPort
          : DEFAULT_DAEMON_PORT;
    httpUrl = `http://${host}:${port}`;
  }

  const parsedHttp = new URL(httpUrl);
  const wsProtocol = parsedHttp.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${wsProtocol}//${parsedHttp.host}/ws`;

  let token: string | undefined;
  let tokenSource: ResolvedDaemonConnection['tokenSource'] = 'none';

  const flagToken = opts.token?.trim();
  const envToken = (env.LIBREDIVE_AUTH_TOKEN ?? env.LIBREDIVE_DAEMON_TOKEN)?.trim();

  if (flagToken) {
    token = flagToken;
    tokenSource = 'flag';
  } else if (envToken) {
    token = envToken;
    tokenSource = 'env';
  } else if (existsSync(tokenFilePath)) {
    try {
      const fileContent = readFileSync(tokenFilePath, 'utf8').trim();
      if (fileContent) {
        token = fileContent;
        tokenSource = 'file';
      }
    } catch {
      // Non-fatal: caller will get 401 if daemon requires auth
    }
  }

  return {
    httpUrl,
    wsUrl,
    token,
    tokenSource,
    tokenFilePath,
  };
}

export class DaemonClient {
  public readonly connection: ResolvedDaemonConnection;
  private readonly timeoutMs: number;

  constructor(opts: DaemonConnectionOptions = {}) {
    this.connection = resolveDaemonConnection(opts);
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  /** Redacts the active daemon auth token (and any Bearer / ?token= strings) from arbitrary text. */
  public redact(text: string): string {
    return redactSecrets(text, [this.connection.token]);
  }

  public async requestJson<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    opts?: { allowStatusCodes?: number[]; timeoutMs?: number },
  ): Promise<{ status: number; data: T }> {
    const url = `${this.connection.httpUrl}${path}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    if (this.connection.token) {
      headers.Authorization = `Bearer ${this.connection.token}`;
    }

    let payload: string | undefined;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), opts?.timeoutMs ?? this.timeoutMs);
    if (typeof timeout.unref === 'function') {
      timeout.unref();
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: payload,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timeout);
      const msg = err instanceof Error ? err.message : String(err);
      throw new DaemonApiError(
        `Failed to reach LibreDive daemon at ${this.connection.httpUrl}: ${msg}`,
        0,
        undefined,
        this.connection.token,
      );
    } finally {
      clearTimeout(timeout);
    }

    const rawText = await response.text();
    let parsed: unknown;
    try {
      parsed = rawText ? JSON.parse(rawText) : {};
    } catch {
      parsed = { raw: rawText };
    }

    const allowed = opts?.allowStatusCodes ?? [];
    if (!response.ok && !allowed.includes(response.status)) {
      const serverErr =
        parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
          ? (parsed as { error: string }).error
          : `HTTP ${response.status}`;

      if (response.status === 401) {
        throw new DaemonApiError(
          `Unauthorized (401): ${serverErr}. Provide --token, set LIBREDIVE_AUTH_TOKEN, or ensure ${this.connection.tokenFilePath} matches the running daemon.`,
          401,
          parsed,
          this.connection.token,
        );
      }

      throw new DaemonApiError(
        `${method} ${path} failed (${response.status}): ${serverErr}`,
        response.status,
        parsed,
        this.connection.token,
      );
    }

    return { status: response.status, data: parsed as T };
  }

  public async getHealth(): Promise<DaemonHealthResponse> {
    const { data } = await this.requestJson<DaemonHealthResponse>('GET', '/health');
    return data;
  }

  public async getStatus(): Promise<DaemonStatusResponse> {
    const { data } = await this.requestJson<DaemonStatusResponse>('GET', '/api/status');
    return data;
  }

  public async getState(): Promise<OverlayState> {
    const { data } = await this.requestJson<OverlayState>('GET', '/api/state');
    return data;
  }

  public async getProviders(): Promise<DaemonProvidersResponse> {
    const { data } = await this.requestJson<DaemonProvidersResponse>('GET', '/api/providers');
    return data;
  }

  public async discoverProviders(includeCloud = false): Promise<DaemonDiscoveryResponse> {
    const query = includeCloud ? '' : '?includeCloud=false';
    const { data } = await this.requestJson<DaemonDiscoveryResponse>(
      'POST',
      `/api/discovery${query}`,
      undefined,
      { timeoutMs: 20_000 },
    );
    return data;
  }

  public async discoverAllProviders(opts?: {
    includeCloud?: boolean;
    timeoutMs?: number;
  }): Promise<Record<string, unknown>> {
    const params = new URLSearchParams();
    if (opts?.includeCloud === true) params.set('includeOpenRouterCatalog', 'true');
    if (opts?.timeoutMs !== undefined) params.set('timeoutMs', String(opts.timeoutMs));
    const qs = params.toString();
    const { data } = await this.requestJson<Record<string, unknown>>(
      'GET',
      `/api/providers/discover${qs ? `?${qs}` : ''}`,
      undefined,
      { timeoutMs: 20_000 },
    );
    return data;
  }

  public async getBrowser(): Promise<DaemonBrowserResponse> {
    const { data } = await this.requestJson<DaemonBrowserResponse>('GET', '/api/browser');
    return data;
  }

  public async getDisplays(): Promise<DaemonDisplaysResponse> {
    const { data } = await this.requestJson<DaemonDisplaysResponse>('GET', '/api/displays');
    return data;
  }

  public async getProfiles(): Promise<DaemonProfilesResponse> {
    const { data } = await this.requestJson<DaemonProfilesResponse>('GET', '/api/profiles');
    return data;
  }

  public async getTools(): Promise<DaemonToolsResponse> {
    const { data } = await this.requestJson<DaemonToolsResponse>('GET', '/api/tools');
    return data;
  }

  public async callTool(params: {
    name: string;
    args?: Record<string, unknown>;
    mode?: ControlMode;
  }): Promise<{ status: number; result: DaemonToolCallResponse }> {
    const { status, data } = await this.requestJson<DaemonToolCallResponse>(
      'POST',
      '/api/tools/call',
      {
        name: params.name,
        args: params.args ?? {},
        ...(params.mode ? { mode: params.mode } : {}),
      },
      { allowStatusCodes: [400, 403], timeoutMs: 60_000 },
    );
    return { status, result: data };
  }

  public async getRoutines(): Promise<DaemonRoutinesResponse> {
    const { data } = await this.requestJson<DaemonRoutinesResponse>('GET', '/api/routines');
    return data;
  }

  public async createRoutine(
    body: Record<string, unknown>,
  ): Promise<{ ok: boolean; routine: DaemonRoutine }> {
    const { data } = await this.requestJson<{ ok: boolean; routine: DaemonRoutine }>(
      'POST',
      '/api/routines',
      body,
    );
    return data;
  }

  public async getRoutineTemplates(): Promise<DaemonRoutineTemplatesResponse> {
    const { data } = await this.requestJson<DaemonRoutineTemplatesResponse>(
      'GET',
      '/api/routines/templates',
    );
    return data;
  }

  public async installRoutineTemplate(
    templateId: string,
  ): Promise<{ status: number; result: DaemonInstallTemplateResponse }> {
    const { status, data } = await this.requestJson<DaemonInstallTemplateResponse>(
      'POST',
      '/api/routines/install-template',
      { templateId },
      { allowStatusCodes: [400, 404] },
    );
    return { status, result: data };
  }

  public async getSettings(): Promise<SkydiveSettings> {
    const { data } = await this.requestJson<SkydiveSettings>('GET', '/api/settings');
    return data;
  }

  public async runRoutine(
    id: string,
    params?: { params?: Record<string, string>; mode?: ControlMode },
  ): Promise<DaemonRoutineRunResponse> {
    const { data } = await this.requestJson<DaemonRoutineRunResponse>(
      'POST',
      `/api/routines/${encodeURIComponent(id)}/run`,
      params ?? {},
      { timeoutMs: 60_000 },
    );
    return data;
  }

  public async compileRoutine(body: {
    description: string;
    id?: string;
    name?: string;
    voiceTrigger?: string;
    mode?: ControlMode;
    appName?: string;
    save?: boolean;
  }): Promise<DaemonRoutineCompileResponse> {
    const { data } = await this.requestJson<DaemonRoutineCompileResponse>(
      'POST',
      '/api/routines/compile',
      body,
    );
    return data;
  }

  public async exportSession(): Promise<DaemonSessionBundle> {
    const { data } = await this.requestJson<DaemonSessionBundle>('GET', '/api/session/export');
    return data;
  }

  public async resetMemory(): Promise<DaemonMemoryResetResponse> {
    const { data } = await this.requestJson<DaemonMemoryResetResponse>('POST', '/api/memory/reset');
    return data;
  }

  public async getAdvisor(): Promise<DaemonAdvisorResponse> {
    const { data } = await this.requestJson<DaemonAdvisorResponse>('GET', '/api/advisor');
    return data;
  }

  public async updateSettings(
    patch: Partial<SkydiveSettings>,
  ): Promise<{ ok: boolean; settings: SkydiveSettings }> {
    const { data } = await this.requestJson<{ ok: boolean; settings: SkydiveSettings }>(
      'PATCH',
      '/api/settings',
      patch,
    );
    return data;
  }

  /**
   * Opens an authenticated WebSocket session to `/ws?token=...` (and Bearer header).
   * Any error message is strictly scrubbed to ensure the raw token is never exposed.
   */
  public async connectWs(timeoutMs = 10_000): Promise<DaemonWsSession> {
    const wsUrlObj = new URL(this.connection.wsUrl);
    if (this.connection.token) {
      wsUrlObj.searchParams.set('token', this.connection.token);
    }

    const headers: Record<string, string> = {};
    if (this.connection.token) {
      headers.Authorization = `Bearer ${this.connection.token}`;
    }

    return new Promise<DaemonWsSession>((resolve, reject) => {
      const ws = new WebSocket(wsUrlObj.toString(), { headers });
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.terminate();
        } catch {
          // Ignore close error
        }
        reject(
          new DaemonApiError(
            `Timed out connecting to LibreDive WebSocket at ${this.connection.wsUrl}`,
            0,
            undefined,
            this.connection.token,
          ),
        );
      }, timeoutMs);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }

      ws.once('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(new DaemonWsSession(ws, this.connection.token));
      });

      ws.once('unexpected-response', (_req, res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const code = res.statusCode ?? 0;
        const msg =
          code === 401
            ? `WebSocket authentication failed (401). Provide --token, set LIBREDIVE_AUTH_TOKEN, or ensure ${this.connection.tokenFilePath} matches the running daemon.`
            : `WebSocket upgrade rejected with HTTP ${code} at ${this.connection.wsUrl}`;
        reject(new DaemonApiError(msg, code, undefined, this.connection.token));
      });

      ws.once('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(
          new DaemonApiError(
            `WebSocket connection error at ${this.connection.wsUrl}: ${err.message}`,
            0,
            undefined,
            this.connection.token,
          ),
        );
      });
    });
  }
}

export class DaemonWsSession {
  private readonly ws: WebSocket;
  private readonly token: string | undefined;

  constructor(ws: WebSocket, token?: string) {
    this.ws = ws;
    this.token = token;
  }

  public send(message: ClientToDaemonMessage): void {
    if (this.ws.readyState !== WebSocket.OPEN) {
      throw new DaemonApiError('WebSocket is not open', 0, undefined, this.token);
    }
    this.ws.send(JSON.stringify(message));
  }

  public onMessage(handler: (msg: DaemonToClientMessage) => void): () => void {
    const listener = (data: WebSocket.RawData) => {
      try {
        const parsed = parseDaemonMessage(data.toString('utf8'));
        handler(parsed);
      } catch {
        // Ignore malformed daemon frames
      }
    };
    this.ws.on('message', listener);
    return () => {
      this.ws.off('message', listener);
    };
  }

  public onClose(handler: (code: number, reason: string) => void): () => void {
    const listener = (code: number, reason: Buffer) => {
      handler(code, redactSecrets(reason.toString('utf8'), [this.token]));
    };
    this.ws.on('close', listener);
    return () => {
      this.ws.off('close', listener);
    };
  }

  public onError(handler: (err: Error) => void): () => void {
    const listener = (err: Error) => {
      handler(new Error(redactSecrets(err.message, [this.token])));
    };
    this.ws.on('error', listener);
    return () => {
      this.ws.off('error', listener);
    };
  }

  public async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      this.ws.once('close', done);
      try {
        this.ws.close(1000, 'CLI complete');
      } catch {
        resolve();
      }
      const force = setTimeout(() => {
        try {
          this.ws.terminate();
        } catch {
          // Ignore
        }
        resolve();
      }, 500);
      if (typeof force.unref === 'function') {
        force.unref();
      }
    });
  }
}
