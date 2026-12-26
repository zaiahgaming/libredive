import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  createInitialOverlayState,
  DEFAULT_DAEMON_HTTP_URL,
  DEFAULT_DAEMON_WS_URL,
  parseDaemonMessage,
  type ClientToDaemonMessage,
  type DaemonToClientMessage,
  type OverlayState,
  type Rect,
} from '@libredive/shared';
import WebSocket from 'ws';
import type { DaemonApiFetchRequest, DaemonApiFetchResponse } from '../shared-types.js';

export const DEFAULT_DAEMON_TOKEN_FILE = path.join(homedir(), '.libredive', 'daemon-token');

export interface DaemonBridgeOptions {
  wsUrl?: string;
  httpUrl?: string;
  autoSpawn?: boolean;
  demoMode?: boolean;
  workspaceRoot?: string;
  isPackaged?: boolean;
  resourcesPath?: string;
  execPath?: string;
  /** Explicit daemon bearer token (overrides env and ~/.libredive/daemon-token). */
  authToken?: string | null;
  /** Path to 0600 daemon token file written by `@libredive/core` (default `~/.libredive/daemon-token`). */
  tokenFilePath?: string | null;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

export interface DaemonLaunchSpec {
  command: string;
  args: string[];
  cwd: string;
  runAsNode: boolean;
  source: 'packaged-resources' | 'workspace-dist' | 'workspace-tsx';
  /** Extra environment variables for the spawned daemon (e.g. `LIBREDIVE_AUTH_TOKEN`). Never passed in `args`. */
  env?: Record<string, string>;
}

export function generateDaemonAuthToken(): string {
  return randomBytes(32).toString('hex');
}

/**
 * Reads an existing daemon bearer token from explicit config, env (`LIBREDIVE_AUTH_TOKEN` /
 * `LIBREDIVE_DAEMON_TOKEN`), or the `0600` token file (`~/.libredive/daemon-token`).
 */
export function resolveDaemonAuthToken(params?: {
  authToken?: string | null;
  tokenFilePath?: string | null;
  env?: Record<string, string | undefined>;
  readFileSync?: (target: string, encoding: 'utf8') => string;
}): string | null {
  const explicit = params?.authToken?.trim();
  if (explicit) return explicit;

  const env = params?.env ?? process.env;
  const fromEnv = (env.LIBREDIVE_AUTH_TOKEN ?? env.LIBREDIVE_DAEMON_TOKEN)?.trim();
  if (fromEnv) return fromEnv;

  const tokenFile =
    params?.tokenFilePath ?? env.LIBREDIVE_TOKEN_FILE ?? DEFAULT_DAEMON_TOKEN_FILE;
  if (tokenFile) {
    try {
      const read = params?.readFileSync ?? ((p: string, enc: 'utf8') => fs.readFileSync(p, enc));
      const fromFile = read(tokenFile, 'utf8').trim();
      if (fromFile) return fromFile;
    } catch {
      // Token file may not exist yet before first daemon launch.
    }
  }

  return null;
}

/**
 * Builds an authenticated WebSocket URL by appending `?token=<token>` when an auth token is set.
 */
export function buildAuthenticatedWsUrl(wsUrl: string, authToken?: string | null): string {
  const token = authToken?.trim();
  if (!token) return wsUrl;
  try {
    const parsed = new URL(wsUrl);
    parsed.searchParams.set('token', token);
    return parsed.toString();
  } catch {
    const sep = wsUrl.includes('?') ? '&' : '?';
    return `${wsUrl}${sep}token=${encodeURIComponent(token)}`;
  }
}

/**
 * Builds HTTP headers including `Authorization: Bearer <token>` when an auth token is set.
 */
export function buildDaemonAuthHeaders(
  authToken?: string | null,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  const token = authToken?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Redacts daemon bearer tokens from both `args` (`--auth-token`) and `env` (`LIBREDIVE_AUTH_TOKEN` /
 * `LIBREDIVE_DAEMON_TOKEN`) in a `DaemonLaunchSpec` so tokens are NEVER logged to stdout/diagnostics.
 */
export function redactDaemonLaunchSpec(spec: DaemonLaunchSpec | null): DaemonLaunchSpec | null {
  if (!spec) return null;
  const safeArgs: string[] = [];
  for (let i = 0; i < spec.args.length; i += 1) {
    const arg = spec.args[i] ?? '';
    if (arg === '--auth-token') {
      safeArgs.push(arg);
      if (i + 1 < spec.args.length) {
        safeArgs.push('[REDACTED]');
        i += 1;
      }
    } else if (arg.startsWith('--auth-token=')) {
      safeArgs.push('--auth-token=[REDACTED]');
    } else {
      safeArgs.push(arg);
    }
  }
  let safeEnv: Record<string, string> | undefined;
  if (spec.env) {
    safeEnv = {};
    for (const [key, value] of Object.entries(spec.env)) {
      if (key === 'LIBREDIVE_AUTH_TOKEN' || key === 'LIBREDIVE_DAEMON_TOKEN') {
        safeEnv[key] = '[REDACTED]';
      } else {
        safeEnv[key] = value;
      }
    }
  }
  return safeEnv ? { ...spec, args: safeArgs, env: safeEnv } : { ...spec, args: safeArgs };
}

/**
 * Resolves how `@libredive/desktop` spawns the bundled `@libredive/core` daemon:
 * 1. Packaged app (`app.isPackaged === true`): uses `process.resourcesPath/daemon/cli.js`
 *    (populated by `electron-builder.yml` `extraResources` alongside `demo-mcp-server.js`
 *    and `atspi_dump.py`), running with `cwd` outside `app.asar` and `ELECTRON_RUN_AS_NODE=1`.
 * 2. Development / monorepo workspace: uses `packages/core/dist/cli.js` (or `tsx packages/core/src/cli.ts`).
 *
 * Security (defense-in-depth): the daemon bearer token is NEVER placed in `args` (which is
 * world-readable via `ps aux` / `/proc/<pid>/cmdline`); it is passed strictly via child `env`
 * (`LIBREDIVE_AUTH_TOKEN`).
 */
export function resolveDaemonLaunchSpec(params: {
  isPackaged?: boolean;
  resourcesPath?: string;
  workspaceRoot: string;
  execPath?: string;
  authToken?: string | null;
  platform?: NodeJS.Platform;
  existsSync?: (target: string) => boolean;
}): DaemonLaunchSpec | null {
  const exists = params.existsSync ?? fs.existsSync;
  const execPath = params.execPath ?? process.execPath;
  const platform = params.platform ?? process.platform;
  const token = params.authToken?.trim();
  const authEnv = token ? { env: { LIBREDIVE_AUTH_TOKEN: token } } : {};

  if (params.isPackaged && params.resourcesPath) {
    const packagedCandidates = [
      path.join(params.resourcesPath, 'daemon', 'cli.js'),
      path.join(params.resourcesPath, 'core', 'dist', 'cli.js'),
    ];
    for (const candidate of packagedCandidates) {
      if (exists(candidate)) {
        return {
          command: execPath,
          args: [candidate],
          cwd: path.dirname(candidate),
          runAsNode: true,
          source: 'packaged-resources',
          ...authEnv,
        };
      }
    }
  }

  const coreDistCli = path.join(params.workspaceRoot, 'packages', 'core', 'dist', 'cli.js');
  if (exists(coreDistCli)) {
    return {
      command: execPath,
      args: [coreDistCli],
      cwd: params.workspaceRoot,
      runAsNode: true,
      source: 'workspace-dist',
      ...authEnv,
    };
  }

  const coreSrcCli = path.join(params.workspaceRoot, 'packages', 'core', 'src', 'cli.ts');
  if (exists(coreSrcCli)) {
    const tsxBin = path.join(
      params.workspaceRoot,
      'node_modules',
      '.bin',
      platform === 'win32' ? 'tsx.cmd' : 'tsx',
    );
    if (exists(tsxBin)) {
      return {
        command: tsxBin,
        args: [coreSrcCli],
        cwd: params.workspaceRoot,
        runAsNode: false,
        source: 'workspace-tsx',
        ...authEnv,
      };
    }
  }

  return null;
}

export type StateListener = (state: OverlayState) => void;
export type DaemonEventListener = (event: DaemonToClientMessage) => void;

/**
 * Pure reducer applying incremental `DaemonToClientMessage` events onto `OverlayState`
 * so all 3 Electron windows stay in lockstep with `@libredive/core`.
 */
export function reduceOverlayState(
  prev: OverlayState,
  message: DaemonToClientMessage,
): OverlayState {
  switch (message.type) {
    case 'state_snapshot':
      return {
        ...message.state,
        settingsOpen: prev.settingsOpen,
        daemonConnected: true,
      };

    case 'hud_state_changed':
      return {
        ...prev,
        hudState: message.hudState,
        liveTaskTitle: message.liveTaskTitle ?? prev.liveTaskTitle,
      };

    case 'task_title_updated':
      return {
        ...prev,
        liveTaskTitle: message.title,
      };

    case 'voice_levels':
      return {
        ...prev,
        voiceLevels: message.levels,
      };

    case 'transcript_delta':
      if (message.role === 'user') {
        return {
          ...prev,
          inputText: message.isFinal ? message.delta : `${prev.inputText}${message.delta}`,
        };
      }
      return {
        ...prev,
        lastReplyText: message.isFinal
          ? message.delta
          : `${prev.lastReplyText ?? ''}${message.delta}`,
      };

    case 'callout_stream_start': {
      const withoutExisting = prev.annotations.filter((ann) => ann.id !== message.id);
      return {
        ...prev,
        annotations: [
          ...withoutExisting,
          {
            kind: 'callout',
            id: message.id,
            text: '',
            isStreaming: true,
            x: message.x,
            y: message.y,
            bgColor: message.bgColor,
            textColor: message.textColor,
            showSeedDot: true,
            showTrailingDot: true,
            dismissible: true,
            arrowTo: message.arrowTo,
            stepNumber: message.stepNumber,
            completed: false,
          },
        ],
      };
    }

    case 'callout_stream_delta':
      return {
        ...prev,
        annotations: prev.annotations.map((ann) =>
          ann.kind === 'callout' && ann.id === message.id
            ? { ...ann, text: `${ann.text}${message.delta}`, isStreaming: true }
            : ann,
        ),
      };

    case 'callout_stream_end':
      return {
        ...prev,
        annotations: prev.annotations.map((ann) =>
          ann.kind === 'callout' && ann.id === message.id ? { ...ann, isStreaming: false } : ann,
        ),
      };

    case 'annotation_upsert': {
      const exists = prev.annotations.some((ann) => ann.id === message.annotation.id);
      const annotations = exists
        ? prev.annotations.map((ann) =>
            ann.id === message.annotation.id ? message.annotation : ann,
          )
        : [...prev.annotations, message.annotation];
      return { ...prev, annotations };
    }

    case 'annotation_remove':
      return {
        ...prev,
        annotations: prev.annotations.filter((ann) => ann.id !== message.annotationId),
      };

    case 'annotations_clear':
      return {
        ...prev,
        annotations: [],
      };

    case 'cursor_update':
      return {
        ...prev,
        cursor: message.cursor,
      };

    case 'click_ripple':
      return {
        ...prev,
        ripples: [...prev.ripples.slice(-11), message.ripple],
      };

    case 'safety_confirm_request':
      return {
        ...prev,
        hudState: 'confirming',
        pendingConfirm: message.request,
      };

    case 'safety_confirm_resolved':
      return {
        ...prev,
        pendingConfirm:
          prev.pendingConfirm?.id === message.requestId ? null : prev.pendingConfirm,
        hudState: prev.hudState === 'confirming' ? 'expanded-idle' : prev.hudState,
      };

    case 'usage_notice':
      return {
        ...prev,
        usageNotice: message.notice,
      };

    case 'settings_updated':
      return {
        ...prev,
        settings: message.settings,
        controlMode: message.settings.controlMode,
        anchor: message.settings.hudAnchor,
      };

    case 'takeover_triggered':
      return {
        ...prev,
        hudState: 'paused-takeover',
        liveTaskTitle: 'Paused (you took over)',
      };

    case 'action_executed':
      return {
        ...prev,
        metrics: {
          ...prev.metrics,
          lastLatencyMs: message.latencyMs,
        },
      };

    case 'providers_discovered':
    case 'audio_output_chunk':
    case 'error':
    case 'pong':
    default:
      return prev;
  }
}

/**
 * Creates a rich visual demo state for `--demo` / `--smoke-screenshot` headless verification.
 */
export function createDemoOverlayState(): OverlayState {
  return createInitialOverlayState({
    hudState: 'expanded-voice',
    controlMode: 'guide',
    anchor: 'top-center',
    voiceConnected: true,
    micMuted: false,
    voiceLevels: [0.35, 0.78, 0.62, 0.44],
    liveTaskTitle: 'Guide Mode ready',
    lastReplyText: 'LibreDive 3-window Liquid Glass overlay active.',
    cursor: {
      visible: true,
      x: 560,
      y: 340,
      label: 'Ready',
      mode: 'idle',
    },
    annotations: [
      {
        kind: 'callout',
        id: 'demo-callout-1',
        text: 'Press Ctrl+Shift+Space to toggle Skydive or ⌘D for voice.',
        isStreaming: false,
        x: 390,
        y: 230,
        showSeedDot: true,
        showTrailingDot: true,
        dismissible: true,
        arrowTo: { x: 560, y: 340 },
        stepNumber: 1,
        completed: false,
      },
    ],
    daemonConnected: false,
  });
}

/**
 * Manages the WebSocket connection to `@libredive/core` (`ws://127.0.0.1:43120/ws`),
 * optionally auto-spawns the local daemon child process if unreachable, and provides
 * resilient local state reduction + offline/demo fallback for all 3 Electron windows.
 */
export class DaemonBridge {
  private readonly wsUrl: string;
  private readonly httpUrl: string;
  private readonly autoSpawn: boolean;
  private readonly demoMode: boolean;
  private readonly workspaceRoot: string;
  private readonly isPackaged: boolean;
  private readonly resourcesPath?: string;
  private readonly execPath: string;
  private readonly tokenFilePath?: string | null;
  private readonly explicitAuthToken?: string | null;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;

  private authToken: string | null;
  private ws: WebSocket | null = null;
  private childProcess: ChildProcess | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private stopped = false;

  private state: OverlayState;
  private readonly stateListeners = new Set<StateListener>();
  private readonly eventListeners = new Set<DaemonEventListener>();
  private latestWhitelistRects: Rect[] = [];

  constructor(options: DaemonBridgeOptions = {}) {
    this.wsUrl = options.wsUrl ?? DEFAULT_DAEMON_WS_URL;
    this.httpUrl = (options.httpUrl ?? DEFAULT_DAEMON_HTTP_URL).replace(/\/$/, '');
    this.autoSpawn = options.autoSpawn ?? true;
    this.demoMode = options.demoMode ?? false;
    this.workspaceRoot = options.workspaceRoot ?? path.resolve(process.cwd(), '../..');
    this.isPackaged = options.isPackaged ?? false;
    this.resourcesPath = options.resourcesPath;
    this.execPath = options.execPath ?? process.execPath;
    this.tokenFilePath = options.tokenFilePath;
    this.explicitAuthToken = options.authToken;
    this.authToken = resolveDaemonAuthToken({
      authToken: options.authToken,
      tokenFilePath: options.tokenFilePath,
    });
    this.reconnectBaseMs = options.reconnectBaseMs ?? 500;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 5000;
    this.state = this.demoMode ? createDemoOverlayState() : createInitialOverlayState();
  }

  getAuthToken(): string | null {
    return this.authToken;
  }

  /**
   * Re-reads the daemon token file when connecting to an externally managed daemon
   * whose per-boot CSPRNG token may have rotated.
   */
  refreshAuthTokenFromFile(): string | null {
    if (this.explicitAuthToken?.trim()) {
      this.authToken = this.explicitAuthToken.trim();
      return this.authToken;
    }
    const resolved = resolveDaemonAuthToken({
      tokenFilePath: this.tokenFilePath,
    });
    if (resolved) {
      this.authToken = resolved;
    }
    return this.authToken;
  }

  getDaemonLaunchSpec(): DaemonLaunchSpec | null {
    return resolveDaemonLaunchSpec({
      isPackaged: this.isPackaged,
      resourcesPath: this.resourcesPath,
      workspaceRoot: this.workspaceRoot,
      execPath: this.execPath,
      authToken: this.authToken,
    });
  }

  getState(): OverlayState {
    return this.state;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  onState(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  onEvent(listener: DaemonEventListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  async start(): Promise<void> {
    this.stopped = false;

    const healthy = await this.checkDaemonHealth();
    if (!healthy && this.autoSpawn && !this.demoMode) {
      await this.spawnManagedDaemon();
    } else if (healthy) {
      this.refreshAuthTokenFromFile();
    }

    if (!this.demoMode) {
      this.connectWebSocket();
    } else if (healthy) {
      // Even in demo mode, if a real daemon is already listening, connect cleanly.
      this.connectWebSocket();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.whitelistSyncTimer) {
      clearTimeout(this.whitelistSyncTimer);
      this.whitelistSyncTimer = null;
    }

    if (this.ws) {
      try {
        this.ws.close(1000, 'desktop-shutdown');
      } catch {
        // Ignore close errors.
      }
      this.ws = null;
    }

    if (this.childProcess && !this.childProcess.killed) {
      try {
        this.childProcess.kill('SIGTERM');
      } catch {
        // Ignore kill errors.
      }
      this.childProcess = null;
    }
  }

  /**
   * Sends a ClientToDaemonMessage over WS when connected, and applies optimistic local HUD
   * updates (or full standalone handling in --demo / offline mode) so UI remains instant.
   */
  sendCommand(message: ClientToDaemonMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(message));
      } catch (error) {
        console.warn('[desktop/daemon-bridge] Failed sending WS command:', error);
      }
    }

    // Apply immediate optimistic local state update so HUD responds with 0ms lag
    // and stays fully functional when running standalone / before daemon connects.
    this.applyLocalCommand(message);
  }

  setSettingsOpen(open: boolean): void {
    if (this.state.settingsOpen === open) return;
    this.updateState({ ...this.state, settingsOpen: open });
  }

  /**
   * Executes an authenticated HTTP request to `@libredive/core` from the Electron main process
   * (`Authorization: Bearer <token>`, `Content-Type: application/json`, no `Origin: null` header).
   * Used both internally and by renderer IPC proxy (`daemonFetch`).
   */
  async fetchApi(request: DaemonApiFetchRequest): Promise<DaemonApiFetchResponse> {
    const normalizedPath = request.path.startsWith('/') ? request.path : `/${request.path}`;
    // Guard against SSRF / non-local path traversal from renderer IPC.
    if (normalizedPath.startsWith('//') || normalizedPath.includes('://')) {
      return { ok: false, status: 400 };
    }

    const token = this.authToken ?? this.refreshAuthTokenFromFile();
    const method = request.method ?? 'GET';
    const hasBody = request.body !== undefined;
    const headers = buildDaemonAuthHeaders(
      token,
      hasBody ? { 'content-type': 'application/json' } : undefined,
    );

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs ?? 4000);
    try {
      const res = await fetch(`${this.httpUrl}${normalizedPath}`, {
        method,
        headers,
        body: hasBody ? JSON.stringify(request.body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      let data: unknown;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = undefined;
        }
      }
      return { ok: res.ok, status: res.status, data, text };
    } catch {
      return { ok: false, status: 0 };
    } finally {
      clearTimeout(timeout);
    }
  }

  private whitelistSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPostedWhitelistJson = '';

  /**
   * Synchronizes visible PillWindow and ConfirmWindow bounds to the daemon's takeover monitor
   * whitelist so clicking Approve/Deny or Pill buttons NEVER triggers physical takeover.
   * Deduplicated and debounced (120ms) so dragging/resizing never floods HTTP POSTs.
   */
  async syncTakeoverWhitelistRects(rects: Rect[]): Promise<void> {
    this.latestWhitelistRects = rects;
    if (this.demoMode && !this.isConnected()) {
      return;
    }

    const serialized = JSON.stringify(rects);
    if (serialized === this.lastPostedWhitelistJson) {
      return;
    }

    if (this.whitelistSyncTimer) {
      clearTimeout(this.whitelistSyncTimer);
    }

    return new Promise<void>((resolve) => {
      this.whitelistSyncTimer = setTimeout(() => {
        this.whitelistSyncTimer = null;
        if (this.stopped) {
          resolve();
          return;
        }
        const current = JSON.stringify(this.latestWhitelistRects);
        if (current === this.lastPostedWhitelistJson) {
          resolve();
          return;
        }
        this.lastPostedWhitelistJson = current;
        void this.fetchApi({
          path: '/api/whitelist-rects',
          method: 'POST',
          body: { rects: this.latestWhitelistRects },
          timeoutMs: 800,
        })
          .catch(() => {
            // Non-fatal if daemon is offline or route not mounted yet.
          })
          .finally(resolve);
      }, 120);
    });
  }

  getLatestWhitelistRects(): Rect[] {
    return this.latestWhitelistRects;
  }

  async checkDaemonHealth(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 600);
      const res = await fetch(`${this.httpUrl}/health`, {
        headers: buildDaemonAuthHeaders(this.authToken),
        signal: controller.signal,
      });
      clearTimeout(timer);
      return res.ok;
    } catch {
      return false;
    }
  }

  private async spawnManagedDaemon(): Promise<void> {
    // Generate a fresh 32-byte CSPRNG bearer token if none was provided before auto-spawning.
    if (!this.authToken) {
      this.authToken = generateDaemonAuthToken();
    }

    const spec = this.getDaemonLaunchSpec();
    if (!spec) {
      return;
    }

    try {
      this.childProcess = spawn(spec.command, spec.args, {
        cwd: spec.cwd,
        stdio: 'ignore',
        env: {
          ...process.env,
          ...(spec.env ?? {}),
          LIBREDIVE_AUTH_TOKEN: this.authToken,
          ELECTRON_RUN_AS_NODE: spec.runAsNode ? '1' : undefined,
        },
      });
      this.childProcess.unref();

      // Wait briefly (up to 2.5s) for daemon /health endpoint to come online.
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline && !this.stopped) {
        if (await this.checkDaemonHealth()) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    } catch (error) {
      console.warn('[desktop/daemon-bridge] Could not spawn @libredive/core daemon:', error);
    }
  }

  private connectWebSocket(): void {
    if (this.stopped) return;

    try {
      if (!this.authToken) {
        this.refreshAuthTokenFromFile();
      }
      const authenticatedWsUrl = buildAuthenticatedWsUrl(this.wsUrl, this.authToken);
      const wsHeaders = buildDaemonAuthHeaders(this.authToken);
      const ws = new WebSocket(authenticatedWsUrl, {
        headers: Object.keys(wsHeaders).length > 0 ? wsHeaders : undefined,
      });
      this.ws = ws;

      ws.on('open', () => {
        this.reconnectAttempt = 0;
        this.updateState({ ...this.state, daemonConnected: true });
        if (this.latestWhitelistRects.length > 0) {
          this.lastPostedWhitelistJson = '';
          void this.syncTakeoverWhitelistRects(this.latestWhitelistRects);
        }
      });

      ws.on('message', (rawData) => {
        try {
          const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
          const parsed = parseDaemonMessage(text);
          this.handleDaemonEvent(parsed);
        } catch (error) {
          console.warn('[desktop/daemon-bridge] Ignoring malformed daemon message:', error);
        }
      });

      ws.on('close', () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        if (this.state.daemonConnected) {
          this.updateState({ ...this.state, daemonConnected: false });
        }
        this.scheduleReconnect();
      });

      ws.on('error', () => {
        // Error events are always followed by close; reconnect is handled there.
      });
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delayMs = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * Math.pow(1.6, this.reconnectAttempt),
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectWebSocket();
    }, delayMs);
  }

  private handleDaemonEvent(event: DaemonToClientMessage): void {
    const prevState = this.state;
    const nextState = reduceOverlayState(prevState, event);
    this.state = nextState;
    for (const listener of this.eventListeners) {
      listener(event);
    }
    if (nextState !== prevState) {
      this.emitState();
    }
  }

  private applyLocalCommand(message: ClientToDaemonMessage): void {
    switch (message.type) {
      case 'set_hud_state':
        this.updateState({ ...this.state, hudState: message.hudState });
        break;
      case 'set_hud_anchor':
        this.updateState({
          ...this.state,
          anchor: message.anchor,
          settings: { ...this.state.settings, hudAnchor: message.anchor },
        });
        break;
      case 'set_control_mode':
        this.updateState({
          ...this.state,
          controlMode: message.mode,
          settings: { ...this.state.settings, controlMode: message.mode },
        });
        break;
      case 'toggle_voice': {
        const nextConnected = !this.state.voiceConnected;
        this.updateState({
          ...this.state,
          voiceConnected: nextConnected,
          hudState: nextConnected ? 'expanded-voice' : 'expanded-idle',
          liveTaskTitle: nextConnected ? 'Listening' : this.state.liveTaskTitle,
        });
        break;
      }
      case 'start_voice':
        this.updateState({
          ...this.state,
          voiceConnected: true,
          micMuted: false,
          hudState: 'expanded-voice',
          liveTaskTitle: 'Listening',
        });
        break;
      case 'stop_voice':
        this.updateState({
          ...this.state,
          voiceConnected: false,
          hudState: 'expanded-idle',
        });
        break;
      case 'set_mic_muted':
        this.updateState({ ...this.state, micMuted: message.muted });
        break;
      case 'stop_action':
        this.updateState({
          ...this.state,
          hudState:
            message.keepVoiceConnected && this.state.voiceConnected
              ? 'expanded-voice'
              : 'expanded-idle',
          pendingConfirm: null,
        });
        break;
      case 'emergency_stop':
        this.updateState({
          ...this.state,
          hudState: 'expanded-idle',
          voiceConnected: false,
          pendingConfirm: null,
          cursor: { ...this.state.cursor, visible: false, mode: 'idle' },
          liveTaskTitle: 'Stopped',
        });
        break;
      case 'resume_from_takeover':
        this.updateState({
          ...this.state,
          hudState: this.state.voiceConnected ? 'expanded-voice' : 'expanded-idle',
        });
        break;
      case 'dismiss_annotation':
        this.updateState({
          ...this.state,
          annotations: this.state.annotations.filter((ann) => ann.id !== message.annotationId),
        });
        break;
      case 'clear_annotations':
        this.updateState({ ...this.state, annotations: [] });
        break;
      case 'safety_decision':
        if (this.state.pendingConfirm?.id === message.decision.requestId) {
          this.updateState({
            ...this.state,
            pendingConfirm: null,
            hudState: 'expanded-idle',
          });
        }
        break;
      case 'update_settings': {
        const merged = { ...this.state.settings, ...message.patch };
        this.updateState({
          ...this.state,
          settings: merged,
          controlMode: merged.controlMode,
          anchor: merged.hudAnchor,
        });
        break;
      }
      case 'submit_prompt':
        if (!this.isConnected()) {
          // Provide immediate helpful offline/demo feedback when daemon isn't connected.
          this.updateState({
            ...this.state,
            hudState: 'expanded-acting',
            inputText: '',
            liveTaskTitle: message.prompt.slice(0, 28),
            lastReplyText: this.demoMode
              ? `Demo mode received: "${message.prompt}"`
              : `Queued for daemon: "${message.prompt}"`,
          });
        }
        break;
      default:
        break;
    }
  }

  private updateState(next: OverlayState): void {
    this.state = next;
    this.emitState();
  }

  private emitState(): void {
    for (const listener of this.stateListeners) {
      listener(this.state);
    }
  }
}
