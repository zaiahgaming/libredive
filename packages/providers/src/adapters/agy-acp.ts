import {
  type DiscoveredModel,
  type ModelAdapter,
  type ProviderConfig,
  type StreamChunk,
  type StreamTurnParams,
} from '@libredive/shared';
import { createDefaultProviderConfig, getProviderCatalogEntry } from '../catalog.js';

export interface AgyAcpStatus {
  installed: boolean;
  authenticated: boolean;
  binaryPath?: string;
  version?: string;
  availableModels?: Array<{ id: string; name: string }>;
  summary?: string;
  error?: string;
}

export interface AgyAcpRunner {
  checkStatus(signal?: AbortSignal): Promise<AgyAcpStatus>;
  streamTurn(
    params: StreamTurnParams,
    config: ProviderConfig,
  ): AsyncIterable<StreamChunk>;
  dispose?(): Promise<void> | void;
}

let globalAgyAcpRunner: AgyAcpRunner | null = null;

/**
 * Registers the Node-only Antigravity ACP runner (`@libredive/core`) so `packages/providers`
 * stays 100% browser/Vite-safe with zero `node:*` imports.
 */
export function setAgyAcpRunner(runner: AgyAcpRunner | null): void {
  globalAgyAcpRunner = runner;
}

export function getAgyAcpRunner(): AgyAcpRunner | null {
  return globalAgyAcpRunner;
}

/**
 * Local Authenticated Antigravity ACP Adapter (`agy-acp`):
 * Connects to the local `agy acp --stdio` Agent Client Protocol server over a persistent
 * JSON-RPC stdio session with native image/audio multimodal prompts and zero extra API keys.
 */
export class AgyAcpAdapter implements ModelAdapter {
  readonly config: ProviderConfig;
  private readonly runnerOverride?: AgyAcpRunner;

  constructor(config?: Partial<ProviderConfig>, runner?: AgyAcpRunner) {
    this.config = createDefaultProviderConfig('agy-acp', config);
    this.runnerOverride = runner;
  }

  private getRunner(): AgyAcpRunner | null {
    return this.runnerOverride ?? globalAgyAcpRunner;
  }

  async listModels(): Promise<DiscoveredModel[]> {
    const baseModels = getProviderCatalogEntry('agy-acp').defaultModels.map((m) => ({
      ...m,
      providerId: this.config.id,
    }));
    const runner = this.getRunner();
    if (!runner) return baseModels;
    try {
      const status = await runner.checkStatus();
      if (status.availableModels && status.availableModels.length > 0) {
        const knownIds = new Set(baseModels.map((m) => m.id));
        const extra: DiscoveredModel[] = status.availableModels
          .filter((m) => !knownIds.has(m.id))
          .map((m) => ({
            id: m.id,
            providerId: this.config.id,
            providerKind: 'agy-acp' as const,
            displayName: `Antigravity ACP — ${m.name}`,
            capabilities: getProviderCatalogEntry('agy-acp').defaultCapabilities,
            tags: ['local-auth', 'acp', 'antigravity'],
          }));
        return [...baseModels, ...extra];
      }
    } catch {
      // Fall back to catalog defaults
    }
    return baseModels;
  }

  async healthCheck(
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    const runner = this.getRunner();
    if (!runner) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error:
          'Antigravity ACP local runner is only available in the LibreDive Desktop / Daemon (not browser sandbox).',
      };
    }

    try {
      const status = await runner.checkStatus(signal);
      if (!status.installed) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: status.error ?? 'Antigravity CLI (`agy`) not found on PATH.',
        };
      }
      if (!status.authenticated) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error:
            status.error ?? 'Antigravity CLI is installed but not signed in. Run `agy login` first.',
        };
      }
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async *streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk> {
    const runner = this.getRunner();
    if (!runner) {
      yield {
        type: 'error',
        error: {
          code: 'AGY_ACP_UNAVAILABLE',
          message:
            'Antigravity ACP local auth requires the LibreDive Desktop daemon (not browser-direct mode).',
          retryable: false,
        },
      };
      return;
    }

    yield* runner.streamTurn(params, this.config);
  }
}
