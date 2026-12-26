import type {
  ChatMessage,
  ContentPart,
  DiscoveredModel,
  ModelAdapter,
  ProviderConfig,
  StreamChunk,
  StreamTurnParams,
} from '@libredive/shared';
import {
  createDefaultProviderConfig,
  getProviderCatalogEntry,
  inferModelCapabilities,
  validateProviderRuntimeConfig,
} from '../catalog.js';
import {
  translateAnthropicComputerToolUse,
  translateToolCallToComputerActions,
  type ScreenContext,
} from '../translator.js';
import {
  createTimeoutSignal,
  formatRetryAfterTag,
  joinUrl,
  normalizeBaseUrl,
  readSseEvents,
  redactSecrets,
  resolveApiKey,
} from '../utils/isomorphic.js';

export const ANTHROPIC_MAX_LONG_EDGE_PX = 2576;

interface AnthropicToolBlockBuilder {
  id: string;
  name: string;
  toolsetName?: string;
  rawJson: string;
}

/**
 * Computes the effective screenshot dimensions after respecting Claude 5.x's 2576px long-edge limit.
 */
export function computeAnthropicScaledDimensions(
  screenshotWidth: number,
  screenshotHeight: number,
  maxLongEdge = ANTHROPIC_MAX_LONG_EDGE_PX,
): { scaledWidth: number; scaledHeight: number; scaleFactor: number } {
  const longEdge = Math.max(screenshotWidth, screenshotHeight);
  if (longEdge <= maxLongEdge || longEdge <= 0) {
    return {
      scaledWidth: screenshotWidth,
      scaledHeight: screenshotHeight,
      scaleFactor: 1,
    };
  }
  const scaleFactor = maxLongEdge / longEdge;
  return {
    scaledWidth: Math.round(screenshotWidth * scaleFactor),
    scaledHeight: Math.round(screenshotHeight * scaleFactor),
    scaleFactor,
  };
}

/**
 * Anthropic Claude Messages API Adapter:
 * - Native `computer_toolset_20260801` (with `zoom: { enabled: true }` and `cache_control`).
 * - **NO** `anthropic-beta` header required for Claude 5.x (and NO legacy `display_width_px` / `display_height_px`).
 * - Echoes `"toolset_name": "computer"` on every computer `tool_result` block.
 * - Supports sequential batch `tool_use` blocks in one turn, zoom regions, and 2576px coordinate scaling.
 */
export class AnthropicAdapter implements ModelAdapter {
  readonly config: ProviderConfig;

  constructor(config?: Partial<ProviderConfig>) {
    this.config = createDefaultProviderConfig('anthropic', config);
  }

  private getBaseUrl(): string {
    return normalizeBaseUrl(
      this.config.baseUrl ??
        getProviderCatalogEntry('anthropic').defaultBaseUrl ??
        'https://api.anthropic.com/v1',
    );
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      ...(this.config.extraHeaders ?? {}),
    };
    const apiKey = resolveApiKey(this.config);
    if (apiKey) {
      headers['x-api-key'] = apiKey;
    }
    // Explicitly NEVER send legacy computer-use beta headers for Claude 5.x toolset
    delete headers['anthropic-beta'];
    return headers;
  }

  async listModels(signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const { signal: timeoutSignal, cleanup } = createTimeoutSignal(
      this.config.timeoutMs ?? 10_000,
      signal,
    );
    try {
      const res = await fetch(joinUrl(this.getBaseUrl(), '/models'), {
        headers: this.buildHeaders(),
        signal: timeoutSignal,
      });
      if (!res.ok) return getProviderCatalogEntry('anthropic').defaultModels;
      const json = (await res.json()) as {
        data?: Array<{ id: string; display_name?: string }>;
      };
      if (!Array.isArray(json.data)) {
        return getProviderCatalogEntry('anthropic').defaultModels;
      }
      return json.data.map((m) => ({
        id: m.id,
        displayName: m.display_name ?? m.id,
        providerId: this.config.id,
        providerKind: 'anthropic',
        capabilities: inferModelCapabilities('anthropic', m.id),
        tags: ['frontier', 'cua'],
      }));
    } catch {
      return getProviderCatalogEntry('anthropic').defaultModels;
    } finally {
      cleanup();
    }
  }

  async healthCheck(
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    const { signal: timeoutSignal, cleanup } = createTimeoutSignal(5_000, signal);
    try {
      const res = await fetch(joinUrl(this.getBaseUrl(), '/models'), {
        headers: this.buildHeaders(),
        signal: timeoutSignal,
      });
      if (!res.ok) {
        return { ok: false, latencyMs: Date.now() - start, error: `HTTP ${res.status}` };
      }
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      cleanup();
    }
  }

  async *streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk> {
    const validation = validateProviderRuntimeConfig(this.config, resolveApiKey(this.config));
    if (!validation.ok) {
      yield {
        type: 'error',
        error: {
          code: validation.code,
          message: validation.message,
          retryable: false,
          statusCode: validation.statusCode,
        },
      };
      return;
    }

    const { systemBlocks, messages } = this.serializeMessages(params.messages);
    const tools: Array<Record<string, unknown>> = [];

    if (params.enableNativeComputerUse) {
      // Verified Claude 5.x native toolset: NO display_width_px/display_height_px, NO beta header!
      tools.push({
        type: 'computer_toolset_20260801',
        configs: { zoom: { enabled: true } },
        cache_control: { type: 'ephemeral' },
      });
    }

    if (params.tools && params.tools.length > 0) {
      for (const t of params.tools) {
        tools.push({
          name: t.name,
          description: t.description,
          input_schema: t.parameters,
        });
      }
    }

    const body: Record<string, unknown> = {
      model: params.model,
      max_tokens: params.maxTokens ?? 4096,
      messages,
      stream: true,
      ...(systemBlocks.length > 0 ? { system: systemBlocks } : {}),
      ...(tools.length > 0 ? { tools } : {}),
      ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
    };

    // Scale coordinates back cleanly if the outbound screenshot exceeded Claude's 2576px long edge
    const effectiveScreenContext: ScreenContext | undefined = params.screenContext
      ? (() => {
          const scaled = computeAnthropicScaledDimensions(
            params.screenContext.screenshotWidth,
            params.screenContext.screenshotHeight,
          );
          return {
            width: params.screenContext.width,
            height: params.screenContext.height,
            screenshotWidth: scaled.scaledWidth,
            screenshotHeight: scaled.scaledHeight,
          };
        })()
      : undefined;

    const { signal, cleanup } = createTimeoutSignal(
      this.config.timeoutMs ?? 60_000,
      params.signal,
    );

    try {
      const res = await fetch(joinUrl(this.getBaseUrl(), '/messages'), {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
        signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const retryTag = formatRetryAfterTag(res.headers.get('retry-after'));
        const safeErr = redactSecrets(errText || res.statusText, [
          this.config.apiKey,
          resolveApiKey(this.config),
        ]);
        const msg = `Anthropic HTTP ${res.status}${retryTag}: ${safeErr}`;
        yield {
          type: 'error',
          error: {
            code: res.status === 429 ? 'RATE_LIMITED' : `HTTP_${res.status}`,
            message: msg,
            retryable: res.status === 429 || res.status >= 500,
            statusCode: res.status,
          },
        };
        return;
      }

      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.includes('text/event-stream')) {
        const json = (await res.json()) as {
          content?: Array<{
            type: string;
            text?: string;
            thinking?: string;
            id?: string;
            name?: string;
            toolset_name?: string;
            input?: Record<string, unknown>;
          }>;
          usage?: {
            input_tokens?: number;
            output_tokens?: number;
            cache_read_input_tokens?: number;
          };
        };
        for (const block of json.content ?? []) {
          if (block.type === 'text' && block.text) {
            yield { type: 'text_delta', text: block.text };
          } else if (block.type === 'thinking' && block.thinking) {
            yield { type: 'thinking_delta', text: block.thinking };
          } else if (block.type === 'tool_use' && block.name) {
            yield* this.emitToolUse(
              block.id ?? 'toolu_1',
              block.name,
              block.input ?? {},
              block.toolset_name,
              effectiveScreenContext,
            );
          }
        }
        if (json.usage) {
          yield {
            type: 'usage',
            usage: {
              inputTokens: json.usage.input_tokens ?? 0,
              outputTokens: json.usage.output_tokens ?? 0,
              cachedInputTokens: json.usage.cache_read_input_tokens,
            },
          };
        }
        yield { type: 'done' };
        return;
      }

      const activeToolBlocks = new Map<number, AnthropicToolBlockBuilder>();
      let inputTokens = 0;
      let outputTokens = 0;
      let cachedInputTokens: number | undefined;

      for await (const ev of readSseEvents(res.body, signal)) {
        const raw = ev.data.trim();
        if (!raw) continue;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          continue;
        }

        const eventType = String(data.type ?? ev.event ?? '');
        switch (eventType) {
          case 'message_start': {
            const msg = data.message as
              | { usage?: { input_tokens?: number; cache_read_input_tokens?: number } }
              | undefined;
            if (msg?.usage) {
              inputTokens = msg.usage.input_tokens ?? 0;
              cachedInputTokens = msg.usage.cache_read_input_tokens;
            }
            break;
          }

          case 'content_block_start': {
            const idx = Number(data.index ?? 0);
            const block = data.content_block as
              | {
                  type?: string;
                  id?: string;
                  name?: string;
                  toolset_name?: string;
                  input?: Record<string, unknown>;
                }
              | undefined;
            if (block?.type === 'tool_use' && block.name) {
              activeToolBlocks.set(idx, {
                id: block.id ?? `toolu_${idx + 1}`,
                name: block.name,
                toolsetName: block.toolset_name,
                rawJson:
                  block.input && Object.keys(block.input).length > 0
                    ? JSON.stringify(block.input)
                    : '',
              });
            }
            break;
          }

          case 'content_block_delta': {
            const idx = Number(data.index ?? 0);
            const delta = data.delta as
              | { type?: string; text?: string; thinking?: string; partial_json?: string }
              | undefined;
            if (delta?.type === 'text_delta' && delta.text) {
              yield { type: 'text_delta', text: delta.text };
            } else if (delta?.type === 'thinking_delta' && delta.thinking) {
              yield { type: 'thinking_delta', text: delta.thinking };
            } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
              const builder = activeToolBlocks.get(idx);
              if (builder) {
                builder.rawJson += delta.partial_json;
              }
            }
            break;
          }

          case 'content_block_stop': {
            const idx = Number(data.index ?? 0);
            const builder = activeToolBlocks.get(idx);
            if (builder) {
              activeToolBlocks.delete(idx);
              let parsedInput: Record<string, unknown> = {};
              if (builder.rawJson.trim().length > 0) {
                try {
                  parsedInput = JSON.parse(builder.rawJson) as Record<string, unknown>;
                } catch {
                  parsedInput = {};
                }
              }
              yield* this.emitToolUse(
                builder.id,
                builder.name,
                parsedInput,
                builder.toolsetName,
                effectiveScreenContext,
              );
            }
            break;
          }

          case 'message_delta': {
            const usage = data.usage as { output_tokens?: number } | undefined;
            if (usage?.output_tokens !== undefined) {
              outputTokens = usage.output_tokens;
            }
            break;
          }

          case 'error': {
            const err = data.error as { type?: string; message?: string } | undefined;
            yield {
              type: 'error',
              error: {
                code: err?.type ?? 'ANTHROPIC_STREAM_ERROR',
                message: redactSecrets(err?.message ?? 'Anthropic stream error', [
                  this.config.apiKey,
                  resolveApiKey(this.config),
                ]),
                retryable: err?.type === 'overloaded_error' || err?.type === 'rate_limit_error',
              },
            };
            return;
          }

          default:
            break;
        }
      }

      if (inputTokens > 0 || outputTokens > 0) {
        yield {
          type: 'usage',
          usage: { inputTokens, outputTokens, cachedInputTokens },
        };
      }
      yield { type: 'done' };
    } catch (err) {
      if (params.signal?.aborted) return;
      yield {
        type: 'error',
        error: {
          code: 'NETWORK_ERROR',
          message: redactSecrets(err instanceof Error ? err.message : String(err), [
            this.config.apiKey,
            resolveApiKey(this.config),
          ]),
          retryable: true,
        },
      };
    } finally {
      cleanup();
    }
  }

  private *emitToolUse(
    id: string,
    name: string,
    input: Record<string, unknown>,
    toolsetName: string | undefined,
    screenContext: ScreenContext | undefined,
  ): Iterable<StreamChunk> {
    yield {
      type: 'tool_call',
      toolCall: {
        id,
        name,
        arguments: input,
        toolsetName,
      },
    };

    if (toolsetName === 'computer') {
      const action = translateAnthropicComputerToolUse(name, input, screenContext);
      if (action) {
        yield { type: 'computer_action', action };
      }
      return;
    }

    const actions = translateToolCallToComputerActions(
      name,
      input,
      screenContext,
      'screenshot-pixels',
    );
    for (const action of actions) {
      yield { type: 'computer_action', action };
    }
  }

  private serializeMessages(messages: readonly ChatMessage[]): {
    systemBlocks: Array<Record<string, unknown>>;
    messages: Array<Record<string, unknown>>;
  } {
    const systemBlocks: Array<Record<string, unknown>> = [];
    const out: Array<Record<string, unknown>> = [];

    for (const msg of messages) {
      if (msg.role === 'system') {
        const text = msg.content
          .filter((p): p is Extract<ContentPart, { type: 'text' }> => p.type === 'text')
          .map((p) => p.text)
          .join('\n\n');
        if (text) {
          systemBlocks.push({
            type: 'text',
            text,
            cache_control: { type: 'ephemeral' },
          });
        }
        continue;
      }

      const blocks: Array<Record<string, unknown>> = [];
      for (const part of msg.content) {
        if (part.type === 'text') {
          blocks.push({ type: 'text', text: part.text });
        } else if (part.type === 'image') {
          blocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: part.mimeType,
              data: part.base64,
            },
          });
        } else if (part.type === 'tool_call') {
          blocks.push({
            type: 'tool_use',
            id: part.id,
            name: part.name,
            input: part.arguments,
            ...(part.toolsetName ? { toolset_name: part.toolsetName } : {}),
          });
        } else if (part.type === 'tool_result') {
          const resultContent =
            typeof part.content === 'string'
              ? part.content
              : part.content.map((inner) => {
                  if (inner.type === 'image') {
                    return {
                      type: 'image',
                      source: {
                        type: 'base64',
                        media_type: inner.mimeType,
                        data: inner.base64,
                      },
                    };
                  }
                  return { type: 'text', text: inner.type === 'text' ? inner.text : '' };
                });
          blocks.push({
            type: 'tool_result',
            tool_use_id: part.toolCallId,
            content: resultContent,
            ...(part.isError ? { is_error: true } : {}),
            // CRITICAL: Echo toolset_name ("computer") for Anthropic computer_toolset_20260801!
            ...(part.toolsetName ? { toolset_name: part.toolsetName } : {}),
          });
        }
      }

      const mappedRole = msg.role === 'assistant' ? 'assistant' : 'user';
      const prev = out[out.length - 1];
      if (prev && prev.role === mappedRole && Array.isArray(prev.content)) {
        (prev.content as Array<Record<string, unknown>>).push(...blocks);
      } else {
        out.push({
          role: mappedRole,
          content: blocks,
        });
      }
    }

    return { systemBlocks, messages: out };
  }
}
