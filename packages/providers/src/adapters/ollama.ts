import {
  LOCAL_PROVIDER_PORTS,
  type DiscoveredModel,
  type ProviderConfig,
  type StreamChunk,
  type StreamTurnParams,
} from '@libredive/shared';
import {
  createDefaultProviderConfig,
  inferModelCapabilities,
} from '../catalog.js';
import {
  AsyncSemaphore,
  createTimeoutSignal,
  joinUrl,
} from '../utils/isomorphic.js';
import { OpenAICompatAdapter } from './openai-compat.js';

interface OllamaTagModel {
  name: string;
  size?: number;
  details?: {
    families?: string[];
    parameter_size?: string;
    quantization_level?: string;
  };
}

interface OllamaShowResponse {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
}

/**
 * Local Ollama adapter (`http://127.0.0.1:11434`):
 * - Uses `/api/tags` + `/api/show` for ground-truth capability inspection (`vision`, `tools`, `thinking`).
 * - Enforces serialized request queue (`maxConcurrency: 1` default) matching Ollama's `OLLAMA_NUM_PARALLEL=1`.
 * - Enforces base64 `data:image/...;base64,...` image URIs (Ollama does not fetch remote URLs).
 * - Explicitly flags `lfm3-omni` on Ollama as text-out only (`supportsAudioOut: false`) so the
 *   router automatically pairs it with modular TTS (Kokoro-82M / Pocket-TTS / Web Speech).
 */
export class OllamaAdapter extends OpenAICompatAdapter {
  private readonly semaphore: AsyncSemaphore;

  constructor(config?: Partial<ProviderConfig>) {
    const fullConfig = createDefaultProviderConfig('ollama', {
      baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.ollama}/v1`,
      maxConcurrency: 1,
      ...config,
    });
    super(fullConfig);
    this.semaphore = new AsyncSemaphore(fullConfig.maxConcurrency ?? 1);
  }

  get inFlightRequests(): number {
    return this.semaphore.inFlightCount;
  }

  get queuedRequests(): number {
    return this.semaphore.queuedCount;
  }

  private getNativeRootUrl(): string {
    return this.getBaseUrl().replace(/\/v1$/, '');
  }

  override async listModels(signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const rootUrl = this.getNativeRootUrl();
    const { signal: timeoutSignal, cleanup } = createTimeoutSignal(
      this.config.timeoutMs ?? 8_000,
      signal,
    );

    try {
      const tagsRes = await fetch(joinUrl(rootUrl, '/api/tags'), {
        signal: timeoutSignal,
      });
      if (!tagsRes.ok) {
        return super.listModels(signal);
      }

      const tagsData = (await tagsRes.json()) as { models?: OllamaTagModel[] };
      const models = Array.isArray(tagsData.models) ? tagsData.models : [];

      const inspected = await Promise.all(
        models.map(async (m): Promise<DiscoveredModel> => {
          let ollamaCapabilities: string[] | undefined;
          let contextLength: number | undefined;
          try {
            const showRes = await fetch(joinUrl(rootUrl, '/api/show'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: m.name }),
              signal: timeoutSignal,
            });
            if (showRes.ok) {
              const showData = (await showRes.json()) as OllamaShowResponse;
              if (Array.isArray(showData.capabilities)) {
                ollamaCapabilities = showData.capabilities;
              }
              if (showData.model_info) {
                for (const [k, v] of Object.entries(showData.model_info)) {
                  if (k.endsWith('.context_length') && typeof v === 'number') {
                    contextLength = v;
                    break;
                  }
                }
              }
            }
          } catch {
            // Fall back to heuristic capabilities if /api/show fails
          }

          const capabilities = inferModelCapabilities('ollama', m.name, {
            ollamaCapabilities,
            contextLength,
          });
          // Enforce verified runtime rule: Ollama never outputs LiquidCodec 24kHz audio
          capabilities.supportsAudioOut = false;
          capabilities.supportsRealtimeWS = false;

          const tags: string[] = ['free', 'local'];
          if (capabilities.supportsVision) tags.push('vision');
          if (capabilities.supportsToolCalling) tags.push('tools');
          if (capabilities.supportsThinking) tags.push('thinking');
          if (/lfm3[-_]?omni/i.test(m.name)) tags.push('text-out-only');

          return {
            id: m.name,
            displayName: m.name,
            providerId: this.config.id,
            providerKind: 'ollama',
            capabilities,
            quantization: m.details?.quantization_level,
            sizeBytes: m.size,
            tags,
          };
        }),
      );

      return inspected;
    } catch {
      return [];
    } finally {
      cleanup();
    }
  }

  override async healthCheck(
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    const { signal: timeoutSignal, cleanup } = createTimeoutSignal(
      Math.min(this.config.timeoutMs ?? 4_000, 4_000),
      signal,
    );
    try {
      const res = await fetch(joinUrl(this.getNativeRootUrl(), '/api/tags'), {
        signal: timeoutSignal,
      });
      if (!res.ok) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: `HTTP ${res.status}`,
        };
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

  /**
   * Serializes concurrent turns through the `maxConcurrency: 1` semaphore so
   * Ollama's llama.cpp backend never drops or thrashes parallel requests.
   */
  override async *streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk> {
    const release = await this.semaphore.acquire();
    try {
      for await (const chunk of super.streamTurn(params)) {
        yield chunk;
      }
    } finally {
      release();
    }
  }
}
