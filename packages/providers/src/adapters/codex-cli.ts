import {
  type DiscoveredModel,
  type ModelAdapter,
  type ProviderConfig,
  type StreamChunk,
  type StreamTurnParams,
} from '@libredive/shared';
import { createDefaultProviderConfig, getProviderCatalogEntry } from '../catalog.js';

export interface CodexCliStatus {
  installed: boolean;
  authenticated: boolean;
  authMode?: 'chatgpt' | 'api-key' | 'unknown';
  binaryPath?: string;
  summary?: string;
  error?: string;
}

export interface CodexCliRunner {
  checkStatus(signal?: AbortSignal): Promise<CodexCliStatus>;
  streamTurn(
    params: StreamTurnParams,
    config: ProviderConfig,
  ): AsyncIterable<StreamChunk>;
}

let globalCodexCliRunner: CodexCliRunner | null = null;

/**
 * Registers the Node-only Codex CLI runner (`@libredive/core`) so `packages/providers`
 * stays 100% browser/Vite-safe with zero `node:*` imports.
 */
export function setCodexCliRunner(runner: CodexCliRunner | null): void {
  globalCodexCliRunner = runner;
}

export function getCodexCliRunner(): CodexCliRunner | null {
  return globalCodexCliRunner;
}

/**
 * Local Authenticated OpenAI Codex CLI Adapter (`codex-cli`):
 * Reuses the user's existing local `codex` CLI login (`codex login status` — ChatGPT OAuth
 * or API key) via the official non-interactive `codex exec --json --skip-git-repo-check --sandbox read-only`
 * command. Never reads, stores, or leaks `~/.codex/auth.json` tokens.
 */
export class CodexCliAdapter implements ModelAdapter {
  readonly config: ProviderConfig;
  private readonly runnerOverride?: CodexCliRunner;

  constructor(config?: Partial<ProviderConfig>, runner?: CodexCliRunner) {
    this.config = createDefaultProviderConfig('codex-cli', config);
    this.runnerOverride = runner;
  }

  private getRunner(): CodexCliRunner | null {
    return this.runnerOverride ?? globalCodexCliRunner;
  }

  async listModels(): Promise<DiscoveredModel[]> {
    return getProviderCatalogEntry('codex-cli').defaultModels.map((m) => ({
      ...m,
      providerId: this.config.id,
    }));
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
          'Codex CLI local runner is only available in the LibreDive Desktop / Daemon (not browser sandbox).',
      };
    }

    try {
      const status = await runner.checkStatus(signal);
      if (!status.installed) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: status.error ?? 'Codex CLI (`codex`) not found on PATH.',
        };
      }
      if (!status.authenticated) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error:
            status.error ?? 'Codex CLI is installed but not signed in. Run `codex login` first.',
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
          code: 'CODEX_CLI_UNAVAILABLE',
          message:
            'OpenAI Codex CLI local auth requires the LibreDive Desktop daemon (not browser-direct mode).',
          retryable: false,
        },
      };
      return;
    }

    yield* runner.streamTurn(params, this.config);
  }
}
