import { spawn, type ChildProcess } from 'node:child_process';
import type { AgyAcpRunner, AgyAcpStatus } from '@libredive/providers';
import type { ChatMessage, ProviderConfig, StreamChunk, StreamTurnParams } from '@libredive/shared';
import { parseJsonActionFallback, translateToolCallToComputerActions } from '@libredive/providers';
import { scrubSensitiveText } from './session-recorder.js';

export interface NodeAgyAcpRunnerOptions {
  /** Override `agy` binary path (useful for tests). Default: `'agy'`. */
  binaryPath?: string;
  /** Working directory passed to ACP `session/new`. Default: `process.cwd()`. */
  cwd?: string;
  /** Default timeout in ms for status/init probe. Default: `8000`. */
  statusTimeoutMs?: number;
  /** Default timeout in ms for a single ACP prompt turn. Default: `60000`. */
  turnTimeoutMs?: number;
  /** Max turns before rotating to a fresh ACP session to keep context lean. Default: `10`. */
  maxTurnsPerSession?: number;
}

type AcpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string };

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

const LIBREDIVE_ACP_SYSTEM_APPEND = [
  'You are acting as the visual reasoning and GUI action planner inside LibreDive (an open-source Skydive desktop assistant).',
  'CRITICAL RULES:',
  '1. NEVER call filesystem, shell, terminal, or code-editing tools. All desktop control happens strictly through LibreDive GUI JSON blocks.',
  '2. For pure greetings or conversational questions (e.g., "hi", "what is on my screen?"), reply in 1-2 short, helpful sentences with plain text only.',
  '3. When the user asks you to interact with the desktop, highlight something, draw, or show on-screen cards, output a fenced JSON block directly in your reply:',
  '```json',
  '{"actions":[{"kind":"click","x":500,"y":350}],"speak":"Done.","continuePreviousTask":false}',
  '```',
  'Supported action kinds: click ({x,y}), drag ({from:{x,y},to:{x,y}}), type ({text,pressEnter}), key ({combo}), scroll ({direction:"up"|"down",amount}), wait ({seconds}), guide_highlight ({label,shape:"box"|"circle"|"underline"|"spotlight",bounds:{x,y,width,height}}), guide_callout ({text,x,y,bgColor,textColor}).',
  'For multi-step goals where you need to see the updated screen after acting, set "continuePreviousTask": true and LibreDive will capture a fresh screenshot and call you for the next step.',
].join('\n');

/**
 * Converts LibreDive `ChatMessage[]` into ACP `session/prompt` content blocks
 * (native `image` + `text` blocks, keeping the most recent 2 screenshots).
 */
export function buildAgyAcpPromptBlocks(
  messages: readonly ChatMessage[],
  includeToolBridge: boolean,
): AcpContentBlock[] {
  const sections: string[] = [];
  const images: Array<{ mimeType: string; base64: string }> = [];

  for (const msg of messages) {
    const label =
      msg.role === 'system' ? 'SYSTEM' : msg.role === 'assistant' ? 'ASSISTANT' : 'USER';
    const textParts: string[] = [];
    for (const part of msg.content) {
      if (part.type === 'text' && part.text.trim()) {
        textParts.push(part.text.trim());
      } else if (part.type === 'image' && part.base64) {
        images.push({ mimeType: part.mimeType || 'image/png', base64: part.base64 });
      }
    }
    if (textParts.length > 0) {
      sections.push(`[${label}]\n${textParts.join('\n')}`);
    }
  }

  if (includeToolBridge) {
    sections.push(
      '[LIBREDIVE GUI BRIDGE]\nEmit a fenced ```json {"actions":[...],"speak":"...","continuePreviousTask":false} ``` block when acting, highlighting, or showing callouts. Never invoke CLI/file tools.',
    );
  }

  const blocks: AcpContentBlock[] = [];
  for (const img of images.slice(-2)) {
    blocks.push({
      type: 'image',
      data: img.base64,
      mimeType: img.mimeType,
    });
  }
  blocks.push({
    type: 'text',
    text: sections.join('\n\n') || 'Hello',
  });
  return blocks;
}

/**
 * Node-only persistent JSON-RPC stdio client for Antigravity ACP (`agy acp --stdio`).
 * Keeps one warm ACP process and session across turns so there is zero per-turn CLI startup overhead.
 */
export class NodeAgyAcpRunner implements AgyAcpRunner {
  private readonly binaryPath: string;
  private readonly cwd: string;
  private readonly statusTimeoutMs: number;
  private readonly turnTimeoutMs: number;
  private readonly maxTurnsPerSession: number;

  private child: ChildProcess | null = null;
  private lineBuf = '';
  private nextId = 1;
  private initialized = false;
  private serverVersion: string | undefined;
  private sessionId: string | null = null;
  private currentModelId: string | null = null;
  private turnsInSession = 0;
  private availableModels: Array<{ id: string; name: string }> = [];
  private cachedStatus: { status: AgyAcpStatus; expiresAt: number } | null = null;

  private pendingRequests = new Map<
    number,
    {
      resolve: (msg: JsonRpcMessage) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private notificationListeners = new Set<(msg: JsonRpcMessage) => void>();
  private turnQueue: Promise<void> = Promise.resolve();

  constructor(opts: NodeAgyAcpRunnerOptions = {}) {
    this.binaryPath = opts.binaryPath ?? 'agy';
    this.cwd = opts.cwd ?? process.cwd();
    this.statusTimeoutMs = opts.statusTimeoutMs ?? 8_000;
    this.turnTimeoutMs = opts.turnTimeoutMs ?? 60_000;
    this.maxTurnsPerSession = opts.maxTurnsPerSession ?? 10;
  }

  private resetProcessState(reason: string): void {
    const err = new Error(reason);
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pendingRequests.clear();
    this.child = null;
    this.lineBuf = '';
    this.initialized = false;
    this.sessionId = null;
    this.currentModelId = null;
    this.turnsInSession = 0;
  }

  private writeJsonRpc(payload: Record<string, unknown>): void {
    if (!this.child?.stdin || this.child.killed) {
      throw new Error('Antigravity ACP process is not running.');
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
  }

  private handleIncomingLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      return;
    }

    // Handle server-to-client permission requests by rejecting direct tool execution
    // so all desktop agency stays strictly inside LibreDive's GUI driver.
    if (msg.method === 'session/request_permission' && msg.id !== undefined) {
      try {
        this.writeJsonRpc({
          jsonrpc: '2.0',
          id: msg.id,
          result: { outcome: { outcome: 'cancelled' } },
        });
      } catch {
        // Ignore write failures if process is closing
      }
      return;
    }

    // Response to one of our JSON-RPC requests
    if (msg.id !== undefined && typeof msg.id === 'number' && this.pendingRequests.has(msg.id)) {
      const pending = this.pendingRequests.get(msg.id)!;
      this.pendingRequests.delete(msg.id);
      clearTimeout(pending.timer);
      pending.resolve(msg);
      return;
    }

    // Streaming notifications (e.g. `session/update`)
    for (const listener of this.notificationListeners) {
      try {
        listener(msg);
      } catch {
        // Isolate listener errors
      }
    }
  }

  private sendRequest(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<JsonRpcMessage> {
    const id = this.nextId++;
    return new Promise<JsonRpcMessage>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Aborted'));
        return;
      }

      const onAbort = () => {
        const pending = this.pendingRequests.get(id);
        if (pending) {
          this.pendingRequests.delete(id);
          clearTimeout(pending.timer);
        }
        reject(new Error('Aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        this.pendingRequests.delete(id);
        reject(new Error(`Antigravity ACP request '${method}' timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      this.pendingRequests.set(id, {
        resolve: (m) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(m);
        },
        reject: (e) => {
          signal?.removeEventListener('abort', onAbort);
          reject(e);
        },
        timer,
      });

      try {
        this.writeJsonRpc({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        signal?.removeEventListener('abort', onAbort);
        clearTimeout(timer);
        this.pendingRequests.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private async ensureInitialized(signal?: AbortSignal): Promise<void> {
    if (this.child && !this.child.killed && this.initialized) {
      return;
    }

    if (!this.child || this.child.killed) {
      const child = spawn(this.binaryPath, ['acp', '--stdio'], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.child = child;
      this.lineBuf = '';

      child.stdout?.on('data', (chunk) => {
        this.lineBuf += String(chunk);
        let idx = this.lineBuf.indexOf('\n');
        while (idx !== -1) {
          const line = this.lineBuf.slice(0, idx);
          this.lineBuf = this.lineBuf.slice(idx + 1);
          this.handleIncomingLine(line);
          idx = this.lineBuf.indexOf('\n');
        }
      });

      child.on('error', (err) => {
        this.resetProcessState(scrubSensitiveText(err.message).text);
      });

      child.on('close', (code) => {
        this.resetProcessState(`Antigravity ACP exited with code ${code ?? 'unknown'}`);
      });
    }

    const resp = await this.sendRequest(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'libredive', version: '1.0.0' },
      },
      this.statusTimeoutMs,
      signal,
    );

    if (resp.error) {
      throw new Error(scrubSensitiveText(resp.error.message ?? 'ACP initialize failed').text);
    }

    const agentInfo = resp.result?.agentInfo as { version?: string } | undefined;
    this.serverVersion = agentInfo?.version;
    this.initialized = true;
  }

  private async ensureSession(
    preferredModel?: string,
    forceNew = false,
    signal?: AbortSignal,
  ): Promise<string> {
    await this.ensureInitialized(signal);

    if (forceNew || !this.sessionId || this.turnsInSession >= this.maxTurnsPerSession) {
      const resp = await this.sendRequest(
        'session/new',
        {
          cwd: this.cwd,
          mcpServers: [],
          _meta: {
            antigravity: {
              systemPrompt: { append: LIBREDIVE_ACP_SYSTEM_APPEND },
            },
          },
        },
        Math.max(this.statusTimeoutMs, 15_000),
        signal,
      );

      if (resp.error) {
        throw new Error(scrubSensitiveText(resp.error.message ?? 'ACP session/new failed').text);
      }

      const sid = resp.result?.sessionId;
      if (typeof sid !== 'string' || !sid) {
        throw new Error('ACP session/new returned no sessionId.');
      }

      this.sessionId = sid;
      this.turnsInSession = 0;

      const modelsObj = resp.result?.models as
        | {
            currentModelId?: string;
            availableModels?: Array<{ modelId?: string; name?: string }>;
          }
        | undefined;
      this.currentModelId = modelsObj?.currentModelId ?? null;
      if (Array.isArray(modelsObj?.availableModels)) {
        this.availableModels = modelsObj.availableModels
          .filter((m): m is { modelId: string; name?: string } => typeof m.modelId === 'string')
          .map((m) => ({ id: m.modelId, name: m.name ?? m.modelId }));
      }
    }

    if (
      preferredModel &&
      preferredModel !== 'default' &&
      preferredModel !== this.currentModelId
    ) {
      const sw = await this.sendRequest(
        'session/set_model',
        { sessionId: this.sessionId, modelId: preferredModel },
        8_000,
        signal,
      );
      if (!sw.error) {
        this.currentModelId = preferredModel;
      }
    }

    return this.sessionId!;
  }

  async checkStatus(signal?: AbortSignal): Promise<AgyAcpStatus> {
    if (this.cachedStatus && Date.now() < this.cachedStatus.expiresAt) {
      return this.cachedStatus.status;
    }

    try {
      await this.ensureSession(undefined, false, signal);
      const status: AgyAcpStatus = {
        installed: true,
        authenticated: true,
        binaryPath: this.binaryPath,
        version: this.serverVersion,
        availableModels: this.availableModels,
        summary: `Antigravity ACP ${this.serverVersion ?? ''} ready (${this.availableModels.length} models)`.trim(),
      };
      this.cachedStatus = { status, expiresAt: Date.now() + 20_000 };
      return status;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const notFound = /ENOENT|not found/i.test(msg);
      const status: AgyAcpStatus = {
        installed: !notFound,
        authenticated: false,
        binaryPath: this.binaryPath,
        error: notFound
          ? 'Antigravity CLI (`agy`) not found on PATH.'
          : scrubSensitiveText(msg).text,
      };
      this.cachedStatus = { status, expiresAt: Date.now() + 5_000 };
      return status;
    }
  }

  async *streamTurn(
    params: StreamTurnParams,
    _config: ProviderConfig,
  ): AsyncIterable<StreamChunk> {
    // Serialize turns so two concurrent prompts never interleave on the shared ACP session
    let releaseTurn!: () => void;
    const prevTurn = this.turnQueue;
    this.turnQueue = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    await prevTurn;

    const deltaQueue: string[] = [];
    let wake: (() => void) | null = null;
    const turnState: {
      done: boolean;
      result: JsonRpcMessage | null;
      error: Error | null;
    } = {
      done: false,
      result: null,
      error: null,
    };

    const notifyWake = () => {
      if (wake) {
        const fn = wake;
        wake = null;
        fn();
      }
    };

    let activeSessionId: string | null = null;
    const onNotification = (msg: JsonRpcMessage) => {
      if (msg.method !== 'session/update') return;
      const p = msg.params as
        | {
            sessionId?: string;
            update?: {
              sessionUpdate?: string;
              content?: { type?: string; text?: string };
            };
          }
        | undefined;
      if (activeSessionId && p?.sessionId && p.sessionId !== activeSessionId) return;
      if (p?.update?.sessionUpdate === 'agent_message_chunk') {
        const content = p.update.content;
        if (content?.type === 'text' && typeof content.text === 'string' && content.text.length > 0) {
          deltaQueue.push(content.text);
          notifyWake();
        }
      }
    };

    const onAbort = () => {
      if (activeSessionId && this.child && !this.child.killed) {
        try {
          this.writeJsonRpc({
            jsonrpc: '2.0',
            method: 'session/cancel',
            params: { sessionId: activeSessionId },
          });
        } catch {
          // Best-effort cancel
        }
      }
      turnState.done = true;
      notifyWake();
    };

    try {
      activeSessionId = await this.ensureSession(params.model, false, params.signal);
      this.notificationListeners.add(onNotification);
      params.signal?.addEventListener('abort', onAbort, { once: true });

      const blocks = buildAgyAcpPromptBlocks(
        params.messages,
        Boolean(params.tools && params.tools.length > 0),
      );

      this.sendRequest(
        'session/prompt',
        { sessionId: activeSessionId, prompt: blocks },
        this.turnTimeoutMs,
        params.signal,
      )
        .then((res) => {
          turnState.result = res;
          turnState.done = true;
          notifyWake();
        })
        .catch((err) => {
          turnState.error = err instanceof Error ? err : new Error(String(err));
          turnState.done = true;
          notifyWake();
        });

      let emittedText = '';
      while (!turnState.done || deltaQueue.length > 0) {
        if (params.signal?.aborted) break;
        if (deltaQueue.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          continue;
        }
        const chunkText = deltaQueue.shift()!;
        emittedText += chunkText;
        yield { type: 'text_delta', text: chunkText };
      }

      if (params.signal?.aborted) {
        yield { type: 'done' };
        return;
      }

      if (turnState.error) {
        // Reset session on transport/timeout errors so next turn recovers cleanly
        this.sessionId = null;
        yield {
          type: 'error',
          error: {
            code: 'AGY_ACP_ERROR',
            message: scrubSensitiveText(turnState.error.message).text,
            retryable: true,
          },
        };
        return;
      }

      if (turnState.result?.error) {
        yield {
          type: 'error',
          error: {
            code: 'AGY_ACP_PROMPT_FAILED',
            message: scrubSensitiveText(
              turnState.result.error.message ?? 'Antigravity ACP prompt failed',
            ).text,
            retryable: false,
          },
        };
        return;
      }

      this.turnsInSession += 1;

      // Extract optional JSON computer actions embedded in ACP's reply
      if (emittedText) {
        const parsedActions = parseJsonActionFallback(emittedText, params.screenContext);
        for (const action of parsedActions) {
          yield { type: 'computer_action', action };
        }
        if (parsedActions.length === 0) {
          const jsonMatch =
            /\{[\s\S]*"name"\s*:\s*"([^"]+)"[\s\S]*"arguments"\s*:\s*(\{[\s\S]*?\})[\s\S]*\}/.exec(
              emittedText,
            );
          if (jsonMatch?.[1] && jsonMatch[2]) {
            try {
              const toolArgs = JSON.parse(jsonMatch[2]) as Record<string, unknown>;
              for (const action of translateToolCallToComputerActions(
                jsonMatch[1],
                toolArgs,
                params.screenContext,
              )) {
                yield { type: 'computer_action', action };
              }
            } catch {
              // Plain conversational reply
            }
          }
        }
      }

      yield { type: 'done' };
    } catch (err) {
      this.sessionId = null;
      yield {
        type: 'error',
        error: {
          code: 'AGY_ACP_INIT_FAILED',
          message: scrubSensitiveText(err instanceof Error ? err.message : String(err)).text,
          retryable: true,
        },
      };
    } finally {
      this.notificationListeners.delete(onNotification);
      params.signal?.removeEventListener('abort', onAbort);
      releaseTurn();
    }
  }

  async dispose(): Promise<void> {
    if (this.child && !this.child.killed) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        // Ignore
      }
    }
    this.resetProcessState('Disposed');
  }
}
