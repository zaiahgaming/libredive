import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  SsrfBlockedError,
  assertUrlSafeForFetchWithResolution,
  pinnedNodeHttpFetch,
  scrubEnvironment,
  stripCrossOriginHeaders,
  type SsrfValidationOptions,
} from './local-tools.js';
import {
  MCP_PROTOCOL_VERSION,
  type JsonRpcErrorResponse,
  type JsonRpcId,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type JsonRpcSuccessResponse,
  type McpConnectionStatus,
  type McpHttpServerConfig,
  type McpImplementationInfo,
  type McpInitializeResult,
  type McpResourceDescriptor,
  type McpResourceReadResult,
  type McpServerCapabilities,
  type McpServerConfig,
  type McpServerStatus,
  type McpStdioServerConfig,
  type McpToolCallResult,
  type McpToolDescriptor,
  type RegisteredMcpTool,
} from './types.js';

// ============================================================================
// 1. Errors & Helpers
// ============================================================================

export class McpError extends Error {
  public readonly code: number;
  public readonly data?: unknown;
  public readonly serverId?: string;

  constructor(message: string, code = -32000, data?: unknown, serverId?: string) {
    super(message);
    this.name = 'McpError';
    this.code = code;
    this.data = data;
    this.serverId = serverId;
  }
}

export interface ParsedSseEvent {
  event?: string;
  id?: string;
  data: string;
}

/**
 * Parses Server-Sent Events (`text/event-stream`) payload into discrete events.
 * Handles both LF (`\n\n`) and CRLF (`\r\n\r\n`) delimiters and multi-line `data:` blocks.
 */
export function parseSseEvents(rawText: string): ParsedSseEvent[] {
  const events: ParsedSseEvent[] = [];
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split('\n\n');

  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName: string | undefined;
    let eventId: string | undefined;
    const dataLines: string[] = [];

    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue; // SSE comment
      const colonIdx = line.indexOf(':');
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
      let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
      if (value.startsWith(' ')) value = value.slice(1);

      if (field === 'event') {
        eventName = value;
      } else if (field === 'id') {
        eventId = value;
      } else if (field === 'data') {
        dataLines.push(value);
      }
    }

    if (dataLines.length > 0) {
      events.push({
        event: eventName,
        id: eventId,
        data: dataLines.join('\n'),
      });
    }
  }

  return events;
}

function isJsonRpcResponse(msg: unknown): msg is JsonRpcResponse {
  if (!msg || typeof msg !== 'object') return false;
  const obj = msg as Record<string, unknown>;
  return obj['jsonrpc'] === '2.0' && ('result' in obj || 'error' in obj);
}

function isJsonRpcErrorResponse(msg: JsonRpcResponse): msg is JsonRpcErrorResponse {
  return 'error' in msg;
}

function isJsonRpcNotification(msg: unknown): msg is JsonRpcNotification {
  if (!msg || typeof msg !== 'object') return false;
  const obj = msg as Record<string, unknown>;
  return obj['jsonrpc'] === '2.0' && typeof obj['method'] === 'string' && !('id' in obj);
}

export const MCP_TOOL_PREFIX = 'mcp__' as const;

export function sanitizeServerId(id: string): string {
  const cleaned = id.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!cleaned) {
    throw new Error(`Invalid MCP server id: "${id}"`);
  }
  return cleaned;
}

export function formatMcpToolName(serverId: string, toolName: string): string {
  return `${MCP_TOOL_PREFIX}${sanitizeServerId(serverId)}__${toolName}`;
}

export function parseMcpToolName(
  fullName: string,
): { serverId: string; toolName: string } | null {
  if (!fullName.startsWith(MCP_TOOL_PREFIX)) return null;
  const rest = fullName.slice(MCP_TOOL_PREFIX.length);
  const sepIdx = rest.indexOf('__');
  if (sepIdx <= 0) return null;
  const serverId = rest.slice(0, sepIdx);
  const toolName = rest.slice(sepIdx + 2);
  if (!toolName) return null;
  return { serverId, toolName };
}

// ============================================================================
// 2. Real MCP Protocol Client (stdio + Streamable HTTP / SSE)
// ============================================================================

interface PendingRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface McpClientOptions {
  clientInfo?: McpImplementationInfo;
  onNotification?: (notification: JsonRpcNotification) => void;
  onStatusChange?: (status: McpConnectionStatus, serverId: string) => void;
  onStderrLine?: (line: string, serverId: string) => void;
}

const MAX_STDERR_LINES = 200;

export class McpClient {
  public readonly config: McpServerConfig;
  public readonly id: string;
  public readonly name: string;

  private readonly clientInfo: McpImplementationInfo;
  private readonly onNotification?: (notification: JsonRpcNotification) => void;
  private readonly onStatusChange?: (status: McpConnectionStatus, serverId: string) => void;
  private readonly onStderrLine?: (line: string, serverId: string) => void;

  private status: McpConnectionStatus = 'disconnected';
  private nextRequestId = 1;
  private pending = new Map<JsonRpcId, PendingRequest>();

  // Stdio transport state
  private child: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuffer = '';
  private stderrBuffer = '';
  private stderrLines: string[] = [];
  private closingIntentionally = false;

  // HTTP transport state
  private sessionId: string | undefined;

  // Negotiated server state
  private protocolVersion: string | undefined;
  private serverInfo: McpImplementationInfo | undefined;
  private capabilities: McpServerCapabilities | undefined;
  private lastError: string | undefined;
  private connectedAtMs: number | undefined;
  private cachedToolCount = 0;
  private cachedResourceCount = 0;

  constructor(config: McpServerConfig, options: McpClientOptions = {}) {
    this.config = config;
    this.id = sanitizeServerId(config.id);
    this.name = config.name ?? config.id;
    this.clientInfo = options.clientInfo ?? { name: 'libredive', version: '0.1.0' };
    this.onNotification = options.onNotification;
    this.onStatusChange = options.onStatusChange;
    this.onStderrLine = options.onStderrLine;
  }

  public getStatus(): McpServerStatus {
    return {
      id: this.id,
      name: this.name,
      transport: this.config.transport,
      status: this.status,
      protocolVersion: this.protocolVersion,
      serverInfo: this.serverInfo,
      capabilities: this.capabilities,
      sessionId: this.sessionId,
      toolCount: this.cachedToolCount,
      resourceCount: this.cachedResourceCount,
      lastError: this.lastError,
      stderrLines: [...this.stderrLines],
      connectedAtMs: this.connectedAtMs,
    };
  }

  public getConnectionStatus(): McpConnectionStatus {
    return this.status;
  }

  public getSessionId(): string | undefined {
    return this.sessionId;
  }

  public getStderrLines(): string[] {
    return [...this.stderrLines];
  }

  /**
   * Connects the transport and executes the full MCP 2025-03-26 handshake:
   * `initialize` -> `notifications/initialized`.
   */
  public async connect(): Promise<McpInitializeResult> {
    if (this.status === 'connected' && this.serverInfo && this.protocolVersion) {
      return {
        protocolVersion: this.protocolVersion,
        capabilities: this.capabilities ?? {},
        serverInfo: this.serverInfo,
      };
    }

    this.lastError = undefined;
    this.setStatus('connecting');

    try {
      if (this.config.transport === 'stdio') {
        this.startStdioProcess(this.config);
      }

      const initResult = (await this.sendRequest('initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          roots: { listChanged: false },
        },
        clientInfo: this.clientInfo,
      })) as McpInitializeResult;

      if (!initResult || typeof initResult !== 'object' || !initResult.protocolVersion) {
        throw new McpError(
          `Invalid initialize response from MCP server "${this.id}"`,
          -32603,
          initResult,
          this.id,
        );
      }

      this.protocolVersion = initResult.protocolVersion;
      this.serverInfo = initResult.serverInfo;
      this.capabilities = initResult.capabilities ?? {};

      await this.sendNotification('notifications/initialized');

      this.connectedAtMs = Date.now();
      this.setStatus('connected');
      return initResult;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.setStatus('error');
      await this.teardownTransport(false);
      throw err;
    }
  }

  /**
   * Gracefully shuts down the transport (SIGTERM -> SIGKILL for stdio,
   * optional session DELETE for Streamable HTTP).
   */
  public async disconnect(): Promise<void> {
    this.closingIntentionally = true;
    try {
      await this.teardownTransport(true);
    } finally {
      this.closingIntentionally = false;
      this.setStatus('disconnected');
    }
  }

  /**
   * Cleanly disconnects and re-establishes the MCP session.
   */
  public async reconnect(): Promise<McpInitializeResult> {
    await this.disconnect();
    return this.connect();
  }

  public async ping(): Promise<Record<string, unknown>> {
    this.ensureConnectedOrConnecting();
    const res = await this.sendRequest('ping');
    return (res && typeof res === 'object' ? res : {}) as Record<string, unknown>;
  }

  public async listTools(): Promise<McpToolDescriptor[]> {
    this.ensureConnectedOrConnecting();
    const allTools: McpToolDescriptor[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < 50; page++) {
      const params = cursor ? { cursor } : undefined;
      const result = (await this.sendRequest('tools/list', params)) as {
        tools?: McpToolDescriptor[];
        nextCursor?: string;
      };
      if (Array.isArray(result?.tools)) {
        allTools.push(...result.tools);
      }
      if (!result?.nextCursor) break;
      cursor = result.nextCursor;
    }

    this.cachedToolCount = allTools.length;
    return allTools;
  }

  public async callTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<McpToolCallResult> {
    this.ensureConnectedOrConnecting();
    const result = (await this.sendRequest('tools/call', {
      name,
      arguments: args,
    })) as McpToolCallResult;

    if (!result || typeof result !== 'object' || !Array.isArray(result.content)) {
      throw new McpError(
        `Invalid tools/call response from "${this.id}" for tool "${name}"`,
        -32603,
        result,
        this.id,
      );
    }
    return result;
  }

  public async listResources(): Promise<McpResourceDescriptor[]> {
    this.ensureConnectedOrConnecting();
    const allResources: McpResourceDescriptor[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < 50; page++) {
      const params = cursor ? { cursor } : undefined;
      const result = (await this.sendRequest('resources/list', params)) as {
        resources?: McpResourceDescriptor[];
        nextCursor?: string;
      };
      if (Array.isArray(result?.resources)) {
        allResources.push(...result.resources);
      }
      if (!result?.nextCursor) break;
      cursor = result.nextCursor;
    }

    this.cachedResourceCount = allResources.length;
    return allResources;
  }

  public async readResource(uri: string): Promise<McpResourceReadResult> {
    this.ensureConnectedOrConnecting();
    const result = (await this.sendRequest('resources/read', { uri })) as McpResourceReadResult;
    if (!result || typeof result !== 'object' || !Array.isArray(result.contents)) {
      throw new McpError(
        `Invalid resources/read response from "${this.id}" for "${uri}"`,
        -32603,
        result,
        this.id,
      );
    }
    return result;
  }

  // ---- Internal Transport Plumbing ----

  private setStatus(next: McpConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.onStatusChange?.(next, this.id);
  }

  private ensureConnectedOrConnecting(): void {
    if (this.status !== 'connected' && this.status !== 'connecting') {
      throw new McpError(
        `MCP server "${this.id}" is not connected (status: ${this.status})`,
        -32002,
        undefined,
        this.id,
      );
    }
  }

  private async sendRequest(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    const id = this.nextRequestId++;
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    if (this.config.transport === 'stdio') {
      return this.sendStdioRequest(request);
    }
    return this.sendHttpRequest(this.config, request);
  }

  private async sendNotification(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<void> {
    const notification: JsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    };

    if (this.config.transport === 'stdio') {
      if (!this.child || this.child.killed || !this.child.stdin.writable) {
        throw new McpError(
          `Cannot send stdio notification "${method}": child process stdin is closed`,
          -32001,
          undefined,
          this.id,
        );
      }
      this.child.stdin.write(`${JSON.stringify(notification)}\n`, 'utf8');
      return;
    }

    await this.sendHttpNotification(this.config, notification);
  }

  // ---- Stdio Transport ----

  private startStdioProcess(cfg: McpStdioServerConfig): void {
    if (this.child && !this.child.killed) return;

    this.stdoutBuffer = '';
    this.stderrBuffer = '';
    this.stderrLines = [];

    const baseEnv = cfg.scrubEnv !== false ? scrubEnvironment(process.env) : { ...process.env };
    const env: NodeJS.ProcessEnv = {
      ...baseEnv,
      ...(cfg.env ?? {}),
    };

    const child = spawn(cfg.command, cfg.args ?? [], {
      cwd: cfg.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.stdoutBuffer += chunk;
      let newlineIdx = this.stdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = this.stdoutBuffer.slice(0, newlineIdx).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIdx + 1);
        if (line.length > 0) {
          this.handleIncomingLine(line);
        }
        newlineIdx = this.stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.stderrBuffer += chunk;
      let newlineIdx = this.stderrBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = this.stderrBuffer.slice(0, newlineIdx).replace(/\r$/, '');
        this.stderrBuffer = this.stderrBuffer.slice(newlineIdx + 1);
        this.recordStderrLine(line);
        newlineIdx = this.stderrBuffer.indexOf('\n');
      }
    });

    child.on('error', (err) => {
      this.lastError = err.message;
      this.rejectAllPending(
        new McpError(`Stdio spawn error for "${this.id}": ${err.message}`, -32001, undefined, this.id),
      );
      if (!this.closingIntentionally) {
        this.setStatus('error');
      }
    });

    child.on('close', (code, signal) => {
      if (this.stderrBuffer.trim()) {
        this.recordStderrLine(this.stderrBuffer.trim());
        this.stderrBuffer = '';
      }
      if (this.child === child) {
        this.child = null;
      }
      const stderrTail = this.stderrLines.slice(-5).join(' | ');
      const detail = `exit code ${code ?? 'null'}, signal ${signal ?? 'null'}${stderrTail ? `; stderr: ${stderrTail}` : ''}`;
      this.rejectAllPending(
        new McpError(`MCP stdio server "${this.id}" exited unexpectedly (${detail})`, -32001, undefined, this.id),
      );
      if (!this.closingIntentionally && this.status === 'connected') {
        this.lastError = `Process exited (${detail})`;
        this.setStatus('error');
      }
    });
  }

  private recordStderrLine(line: string): void {
    this.stderrLines.push(line);
    if (this.stderrLines.length > MAX_STDERR_LINES) {
      this.stderrLines.shift();
    }
    this.onStderrLine?.(line, this.id);
  }

  private handleIncomingLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // Ignore stray non-JSON stdout debug lines gracefully
      this.recordStderrLine(`[non-json stdout] ${line}`);
      return;
    }

    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        this.dispatchIncomingMessage(item);
      }
      return;
    }

    this.dispatchIncomingMessage(parsed);
  }

  private dispatchIncomingMessage(msg: unknown): void {
    if (isJsonRpcResponse(msg)) {
      const id = msg.id;
      if (id === null || id === undefined) return;
      const entry = this.pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(id);

      if (isJsonRpcErrorResponse(msg)) {
        entry.reject(
          new McpError(
            msg.error.message || `JSON-RPC error ${msg.error.code}`,
            msg.error.code,
            msg.error.data,
            this.id,
          ),
        );
      } else {
        entry.resolve((msg as JsonRpcSuccessResponse).result);
      }
      return;
    }

    if (isJsonRpcNotification(msg)) {
      this.onNotification?.(msg);
    }
  }

  private sendStdioRequest(request: JsonRpcRequest): Promise<unknown> {
    if (!this.child || this.child.killed || !this.child.stdin.writable) {
      return Promise.reject(
        new McpError(`MCP stdio process "${this.id}" is not running`, -32001, undefined, this.id),
      );
    }

    const timeoutMs = this.config.requestTimeoutMs ?? 30_000;

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request.id);
        reject(
          new McpError(
            `MCP request "${request.method}" to "${this.id}" timed out after ${timeoutMs}ms`,
            -32003,
            undefined,
            this.id,
          ),
        );
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(request.id, {
        method: request.method,
        resolve,
        reject,
        timer,
      });

      this.child!.stdin.write(`${JSON.stringify(request)}\n`, 'utf8', (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(request.id);
          reject(
            new McpError(
              `Failed to write request "${request.method}" to "${this.id}": ${err.message}`,
              -32001,
              undefined,
              this.id,
            ),
          );
        }
      });
    });
  }

  // ---- Streamable HTTP / SSE Transport ----

  private buildHttpHeaders(cfg: McpHttpServerConfig): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': this.protocolVersion ?? MCP_PROTOCOL_VERSION,
      ...(cfg.headers ?? {}),
    };
    if (this.sessionId) {
      headers['Mcp-Session-Id'] = this.sessionId;
    }
    return headers;
  }

  private captureSessionHeader(response: Response): void {
    const sid = response.headers.get('mcp-session-id');
    if (sid) {
      this.sessionId = sid;
    }
  }

  private buildSsrfOptions(cfg: McpHttpServerConfig): SsrfValidationOptions {
    return {
      allowlistedHosts: cfg.allowlistedHosts,
      allowPrivateIps: cfg.allowPrivateIps,
      dnsLookup: cfg.dnsLookup,
    };
  }

  private async executeSafeMcpHttpFetch(
    cfg: McpHttpServerConfig,
    method: string,
    headers: Record<string, string>,
    body: string | undefined,
    signal?: AbortSignal,
  ): Promise<Response> {
    const ssrfOpts = this.buildSsrfOptions(cfg);
    const customFetchImpl = cfg.fetchImpl;
    let resolvedTarget = await assertUrlSafeForFetchWithResolution(cfg.url, ssrfOpts);
    let currentUrl = resolvedTarget.url.toString();
    let activeMethod = method.toUpperCase();
    let activeHeaders: Record<string, string> = { ...headers };
    let activeBody = body;
    const maxRedirects = 5;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const effectiveBody =
        activeMethod === 'GET' || activeMethod === 'HEAD' ? undefined : activeBody;

      let response: Response;
      if (!customFetchImpl && resolvedTarget.pinnedAddress) {
        response = await pinnedNodeHttpFetch(resolvedTarget.url, resolvedTarget.pinnedAddress, {
          method: activeMethod,
          headers: activeHeaders,
          body: effectiveBody,
          signal,
        });
      } else {
        const fetchImpl = customFetchImpl ?? globalThis.fetch;
        response = await fetchImpl(currentUrl, {
          method: activeMethod,
          headers: activeHeaders,
          body: effectiveBody,
          redirect: 'manual',
          signal,
        });
      }

      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.get('location')
      ) {
        if (hop === maxRedirects) {
          throw new McpError(
            `MCP HTTP server "${this.id}" exceeded maximum redirects (>${maxRedirects})`,
            -32004,
            undefined,
            this.id,
          );
        }
        const prevOrigin = resolvedTarget.url.origin;
        const nextUrlStr = new URL(response.headers.get('location')!, currentUrl).toString();
        await response.body?.cancel().catch(() => {});

        const nextResolved = await assertUrlSafeForFetchWithResolution(nextUrlStr, ssrfOpts);
        if (nextResolved.url.origin !== prevOrigin) {
          activeHeaders = stripCrossOriginHeaders(activeHeaders, ['mcp-session-id']);
        }
        if (
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && activeMethod === 'POST')
        ) {
          activeMethod = 'GET';
          activeBody = undefined;
          activeHeaders = stripCrossOriginHeaders(activeHeaders, [
            'content-type',
            'content-length',
          ]);
        }

        resolvedTarget = nextResolved;
        currentUrl = nextResolved.url.toString();
        continue;
      }

      return response;
    }

    throw new McpError(`No HTTP response received from "${this.id}"`, -32004, undefined, this.id);
  }

  private async sendHttpRequest(
    cfg: McpHttpServerConfig,
    request: JsonRpcRequest,
  ): Promise<unknown> {
    const timeoutMs = cfg.requestTimeoutMs ?? 30_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    try {
      const response = await this.executeSafeMcpHttpFetch(
        cfg,
        'POST',
        this.buildHttpHeaders(cfg),
        JSON.stringify(request),
        controller.signal,
      );

      this.captureSessionHeader(response);

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        throw new McpError(
          `MCP HTTP error ${response.status} ${response.statusText} from "${this.id}"${errBody ? `: ${errBody.slice(0, 300)}` : ''}`,
          -32004,
          { status: response.status, body: errBody },
          this.id,
        );
      }

      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

      if (contentType.includes('text/event-stream')) {
        const sseText = await response.text();
        const events = parseSseEvents(sseText);
        let matchedResponse: JsonRpcResponse | null = null;

        for (const ev of events) {
          let payload: unknown;
          try {
            payload = JSON.parse(ev.data);
          } catch {
            continue;
          }
          const items = Array.isArray(payload) ? payload : [payload];
          for (const item of items) {
            if (isJsonRpcNotification(item)) {
              this.onNotification?.(item);
            } else if (isJsonRpcResponse(item) && item.id === request.id) {
              matchedResponse = item;
            }
          }
        }

        if (!matchedResponse) {
          throw new McpError(
            `SSE stream from "${this.id}" ended without a JSON-RPC response for id=${String(request.id)}`,
            -32603,
            undefined,
            this.id,
          );
        }

        if (isJsonRpcErrorResponse(matchedResponse)) {
          throw new McpError(
            matchedResponse.error.message,
            matchedResponse.error.code,
            matchedResponse.error.data,
            this.id,
          );
        }
        return matchedResponse.result;
      }

      // Standard application/json response
      const rawBody = await response.text();
      if (!rawBody.trim()) {
        throw new McpError(
          `Empty HTTP JSON response from "${this.id}" for "${request.method}"`,
          -32603,
          undefined,
          this.id,
        );
      }
      const parsed: unknown = JSON.parse(rawBody);
      const candidates = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of candidates) {
        if (isJsonRpcNotification(item)) {
          this.onNotification?.(item);
        } else if (isJsonRpcResponse(item) && (item.id === request.id || item.id === null)) {
          if (isJsonRpcErrorResponse(item)) {
            throw new McpError(
              item.error.message,
              item.error.code,
              item.error.data,
              this.id,
            );
          }
          return item.result;
        }
      }

      throw new McpError(
        `No matching JSON-RPC response for id=${String(request.id)} from "${this.id}"`,
        -32603,
        parsed,
        this.id,
      );
    } catch (err) {
      if (err instanceof McpError || err instanceof SsrfBlockedError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new McpError(
          `MCP HTTP request "${request.method}" to "${this.id}" timed out after ${timeoutMs}ms`,
          -32003,
          undefined,
          this.id,
        );
      }
      throw new McpError(
        `MCP HTTP transport error for "${this.id}": ${err instanceof Error ? err.message : String(err)}`,
        -32004,
        undefined,
        this.id,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async sendHttpNotification(
    cfg: McpHttpServerConfig,
    notification: JsonRpcNotification,
  ): Promise<void> {
    const timeoutMs = cfg.requestTimeoutMs ?? 30_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    try {
      const response = await this.executeSafeMcpHttpFetch(
        cfg,
        'POST',
        this.buildHttpHeaders(cfg),
        JSON.stringify(notification),
        controller.signal,
      );
      this.captureSessionHeader(response);
      // 200, 202, 204 are all valid for MCP notifications
      if (!response.ok && response.status !== 202 && response.status !== 204) {
        const text = await response.text().catch(() => '');
        throw new McpError(
          `MCP HTTP notification "${notification.method}" failed (${response.status}): ${text.slice(0, 200)}`,
          -32004,
          undefined,
          this.id,
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(err);
    }
  }

  private async teardownTransport(sendHttpDelete: boolean): Promise<void> {
    this.rejectAllPending(
      new McpError(`MCP client "${this.id}" disconnected`, -32001, undefined, this.id),
    );

    if (this.config.transport === 'stdio' && this.child) {
      const child = this.child;
      this.child = null;
      const graceMs = this.config.shutdownTimeoutMs ?? 2_000;

      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          clearTimeout(killTimer);
          resolve();
        };

        child.once('close', done);
        child.once('exit', done);

        try {
          child.stdin.end();
        } catch {
          // ignore
        }
        try {
          child.kill('SIGTERM');
        } catch {
          done();
          return;
        }

        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          done();
        }, graceMs);
        killTimer.unref?.();
      });
    } else if (this.config.transport === 'http' && sendHttpDelete && this.sessionId) {
      const cfg = this.config;
      const sid = this.sessionId;
      this.sessionId = undefined;
      try {
        await this.executeSafeMcpHttpFetch(
          cfg,
          'DELETE',
          {
            'Mcp-Session-Id': sid,
            ...(cfg.headers ?? {}),
          },
          undefined,
        );
      } catch {
        // Best-effort session cleanup
      }
    } else if (this.config.transport === 'http') {
      this.sessionId = undefined;
    }
  }
}

// ============================================================================
// 3. Multi-Server MCP Registry
// ============================================================================

export interface McpRegistryOptions {
  clientInfo?: McpImplementationInfo;
  onStatusChange?: (status: McpConnectionStatus, serverId: string) => void;
  onNotification?: (serverId: string, notification: JsonRpcNotification) => void;
}

interface RegistryEntry {
  config: McpServerConfig;
  client: McpClient;
  tools: McpToolDescriptor[];
  resources: McpResourceDescriptor[];
}

export class McpRegistry {
  private readonly options: McpRegistryOptions;
  private readonly entries = new Map<string, RegistryEntry>();

  constructor(configs: McpServerConfig[] = [], options: McpRegistryOptions = {}) {
    this.options = options;
    for (const cfg of configs) {
      this.registerServer(cfg);
    }
  }

  public registerServer(config: McpServerConfig): McpClient {
    const id = sanitizeServerId(config.id);
    const client = new McpClient(config, {
      clientInfo: this.options.clientInfo,
      onStatusChange: this.options.onStatusChange,
      onNotification: (notification) => this.options.onNotification?.(id, notification),
    });
    this.entries.set(id, {
      config,
      client,
      tools: [],
      resources: [],
    });
    return client;
  }

  public async unregisterServer(serverId: string): Promise<boolean> {
    const id = sanitizeServerId(serverId);
    const entry = this.entries.get(id);
    if (!entry) return false;
    await entry.client.disconnect();
    this.entries.delete(id);
    return true;
  }

  public getClient(serverId: string): McpClient | undefined {
    return this.entries.get(sanitizeServerId(serverId))?.client;
  }

  public isServerTrusted(serverId: string): boolean {
    return this.entries.get(sanitizeServerId(serverId))?.config.trusted === true;
  }

  public async connectServer(serverId: string): Promise<McpServerStatus> {
    const id = sanitizeServerId(serverId);
    const entry = this.entries.get(id);
    if (!entry) {
      throw new McpError(`Unknown MCP server "${serverId}"`, -32002, undefined, serverId);
    }
    if (entry.config.enabled === false) {
      return entry.client.getStatus();
    }

    await entry.client.connect();
    await this.refreshServerCatalog(entry);
    return entry.client.getStatus();
  }

  public async connectAll(): Promise<Map<string, { ok: boolean; status: McpServerStatus; error?: string }>> {
    const results = new Map<string, { ok: boolean; status: McpServerStatus; error?: string }>();
    await Promise.all(
      [...this.entries.entries()].map(async ([id, entry]) => {
        if (entry.config.enabled === false) {
          results.set(id, { ok: true, status: entry.client.getStatus() });
          return;
        }
        try {
          const status = await this.connectServer(id);
          results.set(id, { ok: true, status });
        } catch (err) {
          results.set(id, {
            ok: false,
            status: entry.client.getStatus(),
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }),
    );
    return results;
  }

  public async disconnectServer(serverId: string): Promise<void> {
    const entry = this.entries.get(sanitizeServerId(serverId));
    if (!entry) return;
    entry.tools = [];
    entry.resources = [];
    await entry.client.disconnect();
  }

  public async disconnectAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.disconnectServer(id)));
  }

  public async reconnectServer(serverId: string): Promise<McpServerStatus> {
    const id = sanitizeServerId(serverId);
    const entry = this.entries.get(id);
    if (!entry) {
      throw new McpError(`Unknown MCP server "${serverId}"`, -32002, undefined, serverId);
    }
    await entry.client.reconnect();
    await this.refreshServerCatalog(entry);
    return entry.client.getStatus();
  }

  public getServerStatus(serverId: string): McpServerStatus | undefined {
    return this.entries.get(sanitizeServerId(serverId))?.client.getStatus();
  }

  public listServerStatuses(): McpServerStatus[] {
    return [...this.entries.values()].map((e) => e.client.getStatus());
  }

  public listAllTools(): RegisteredMcpTool[] {
    const out: RegisteredMcpTool[] = [];
    for (const [serverId, entry] of this.entries.entries()) {
      if (entry.client.getConnectionStatus() !== 'connected') continue;
      for (const descriptor of entry.tools) {
        out.push({
          fullName: formatMcpToolName(serverId, descriptor.name),
          serverId,
          toolName: descriptor.name,
          descriptor,
        });
      }
    }
    return out;
  }

  public findTool(fullName: string): RegisteredMcpTool | undefined {
    const parsed = parseMcpToolName(fullName);
    if (!parsed) return undefined;
    const entry = this.entries.get(parsed.serverId);
    if (!entry) return undefined;
    const descriptor = entry.tools.find((t) => t.name === parsed.toolName);
    if (!descriptor) return undefined;
    return {
      fullName: formatMcpToolName(parsed.serverId, descriptor.name),
      serverId: parsed.serverId,
      toolName: descriptor.name,
      descriptor,
    };
  }

  public listAllResources(): Array<{ serverId: string; resource: McpResourceDescriptor }> {
    const out: Array<{ serverId: string; resource: McpResourceDescriptor }> = [];
    for (const [serverId, entry] of this.entries.entries()) {
      if (entry.client.getConnectionStatus() !== 'connected') continue;
      for (const resource of entry.resources) {
        out.push({ serverId, resource });
      }
    }
    return out;
  }

  /**
   * Calls an MCP tool by its prefixed name (`mcp__<server>__<tool>`).
   * Automatically attempts a graceful reconnect if the server dropped and
   * `autoReconnect !== false`.
   */
  public async callTool(
    fullName: string,
    args: Record<string, unknown> = {},
  ): Promise<McpToolCallResult> {
    const parsed = parseMcpToolName(fullName);
    if (!parsed) {
      throw new McpError(
        `Invalid prefixed MCP tool name "${fullName}" (expected "mcp__<server>__<tool>")`,
        -32602,
      );
    }

    const entry = this.entries.get(parsed.serverId);
    if (!entry) {
      throw new McpError(
        `MCP server "${parsed.serverId}" is not registered`,
        -32002,
        undefined,
        parsed.serverId,
      );
    }

    const autoReconnect = entry.config.autoReconnect !== false;
    if (entry.client.getConnectionStatus() !== 'connected') {
      if (!autoReconnect) {
        throw new McpError(
          `MCP server "${parsed.serverId}" is not connected`,
          -32002,
          undefined,
          parsed.serverId,
        );
      }
      await this.reconnectServer(parsed.serverId);
    }

    try {
      return await entry.client.callTool(parsed.toolName, args);
    } catch (err) {
      // Retry once after graceful reconnect if transport dropped mid-flight
      if (
        autoReconnect &&
        err instanceof McpError &&
        (err.code === -32001 || err.code === -32004) &&
        entry.client.getConnectionStatus() !== 'connected'
      ) {
        await this.reconnectServer(parsed.serverId);
        return entry.client.callTool(parsed.toolName, args);
      }
      throw err;
    }
  }

  public async readResource(serverId: string, uri: string): Promise<McpResourceReadResult> {
    const id = sanitizeServerId(serverId);
    const entry = this.entries.get(id);
    if (!entry) {
      throw new McpError(`MCP server "${serverId}" is not registered`, -32002, undefined, serverId);
    }
    if (entry.client.getConnectionStatus() !== 'connected' && entry.config.autoReconnect !== false) {
      await this.reconnectServer(id);
    }
    return entry.client.readResource(uri);
  }

  private async refreshServerCatalog(entry: RegistryEntry): Promise<void> {
    const caps = entry.client.getStatus().capabilities;
    if (!caps || caps.tools !== undefined || Object.keys(caps).length === 0) {
      try {
        entry.tools = await entry.client.listTools();
      } catch {
        entry.tools = [];
      }
    }
    if (caps?.resources !== undefined) {
      try {
        entry.resources = await entry.client.listResources();
      } catch {
        entry.resources = [];
      }
    }
  }
}
