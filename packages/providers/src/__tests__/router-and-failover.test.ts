import { describe, expect, it } from 'vitest';
import type { ModelAdapter, StreamChunk, StreamTurnParams } from '@libredive/shared';
import {
  ModularVoiceCascadeAdapter,
  ProviderCircuitBreaker,
  UnifiedProviderRouter,
  createDefaultProviderConfig,
  type FailoverEvent,
} from '../index.js';

function makeFakeAdapter(
  id: string,
  kind: 'gemini' | 'groq' | 'openrouter' | 'ollama',
  handler: (params: StreamTurnParams) => AsyncIterable<StreamChunk>,
): ModelAdapter {
  return {
    config: createDefaultProviderConfig(kind, { id }),
    listModels: async () => [],
    healthCheck: async () => ({ ok: true, latencyMs: 1 }),
    streamTurn: handler,
  };
}

async function collect(iter: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const c of iter) out.push(c);
  return out;
}

describe('UnifiedProviderRouter, Circuit Breaker Failover & Hot-Switching', () => {
  it('trips circuit breaker immediately on HTTP 429, fails over seamlessly, and recovers after cooldown', async () => {
    let clockMs = 1_000_000;
    const breaker = new ProviderCircuitBreaker({ now: () => clockMs });
    const failovers: FailoverEvent[] = [];

    let geminiCalls = 0;
    const geminiRateLimited = makeFakeAdapter('gemini', 'gemini', async function* () {
      geminiCalls++;
      yield {
        type: 'error',
        error: {
          code: 'RATE_LIMITED',
          message: 'HTTP 429 (Retry-After: 30s): Free tier RPD exhausted',
          retryable: true,
          statusCode: 429,
        },
      };
    });

    const groqHealthy = makeFakeAdapter('groq', 'groq', async function* (params) {
      yield { type: 'text_delta', text: `Served by Groq (${params.model})` };
      yield { type: 'done' };
    });

    const router = new UnifiedProviderRouter({
      initialPreset: 'free-cloud-turbo',
      circuitBreaker: breaker,
      adapters: {
        gemini: geminiRateLimited,
        groq: groqHealthy,
      },
      onFailover: (ev) => failovers.push(ev),
    });

    // Override fallbacks so second hop is directly groq
    router.switchRoleB('gemini', 'gemini-helium', {
      fallbacks: [{ providerId: 'groq', model: 'qwen/qwen3.8-27b' }],
    });

    const firstTurn = await collect(
      router.streamPlannerTurn({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Click Export' }] }],
      }),
    );

    expect(firstTurn.some((c) => c.text?.includes('Served by Groq'))).toBe(true);
    expect(failovers).toHaveLength(1);
    expect(failovers[0]?.from.providerId).toBe('gemini');
    expect(failovers[0]?.to.providerId).toBe('groq');
    expect(breaker.getState('gemini', 'gemini-helium').state).toBe('OPEN');

    // Second turn skips Gemini completely while circuit is OPEN!
    const secondTurn = await collect(
      router.streamPlannerTurn({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Click Save' }] }],
      }),
    );
    expect(secondTurn.some((c) => c.text?.includes('Served by Groq'))).toBe(true);
    expect(geminiCalls).toBe(1); // Did NOT hammer rate-limited Gemini!

    // Advance clock past Retry-After (30s) -> circuit transitions to HALF_OPEN
    clockMs += 31_000;
    expect(breaker.getState('gemini', 'gemini-helium').state).toBe('HALF_OPEN');
  });

  it('supports mid-session hot-switching across presets and roles', async () => {
    const orAdapter = makeFakeAdapter('openrouter', 'openrouter', async function* (p) {
      yield { type: 'text_delta', text: `OR:${p.model}` };
      yield { type: 'done' };
    });
    const groqAdapter = makeFakeAdapter('groq', 'groq', async function* (p) {
      yield { type: 'text_delta', text: `GROQ:${p.model}` };
      yield { type: 'done' };
    });

    const router = new UnifiedProviderRouter({
      initialPreset: 'openrouter-free',
      adapters: { openrouter: orAdapter, groq: groqAdapter },
    });

    const r1 = await collect(
      router.streamPlannerTurn({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      }),
    );
    expect(r1.find((c) => c.type === 'text_delta')?.text).toBe('OR:google/gemma-4-31b-it:free');

    // Hot-switch mid-session to Groq
    router.switchRoleB('groq', 'openai/gpt-oss-120b');
    const r2 = await collect(
      router.streamPlannerTurn({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      }),
    );
    expect(r2.find((c) => c.type === 'text_delta')?.text).toBe('GROQ:openai/gpt-oss-120b');

    // Hot-switch via preset alias
    const profile = router.selectPreset('ultra-accuracy-hybrid');
    expect(profile.id).toBe('byok-frontier-hybrid');
    expect(profile.roles.roleB_planner.model).toBe('claude-sonnet-5-6');
  });

  it('auto-wraps Ollama lfm3-omni in ModularVoiceCascadeAdapter since Ollama is text-out only', () => {
    const router = new UnifiedProviderRouter({
      initialPreset: 'free-local-lfm3-omni',
      providers: [createDefaultProviderConfig('ollama', { id: 'ollama-local' })],
    });
    router.switchRoleA({
      mode: 'native-realtime-ws',
      providerId: 'ollama-local',
      model: 'lfm3-omni',
    });

    const roleA = router.resolveRoleA();
    expect(roleA).toBeInstanceOf(ModularVoiceCascadeAdapter);
  });

  it('falls back cleanly to zero-key DemoMockAdapter when zero providers are configured', async () => {
    const router = new UnifiedProviderRouter({
      initialPreset: 'free-local-lfm3-omni',
      enableDemoFallback: true,
    });

    const chunks = await collect(
      router.streamPlannerTurn({
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Send this email to the client' }] },
        ],
      }),
    );

    const action = chunks.find((c) => c.type === 'computer_action');
    expect(action?.safetyDecision).toBe('require_confirmation');
    expect(action?.action?.kind).toBe('click');
  });

  it('auto-configures 2-Model Local Cascade when both llama-cpp-local (:9931) and llama-cpp-vl (:9932) are registered', async () => {
    let omniGroundCalls = 0;
    let vlGroundCalls = 0;

    const omniAdapter: ModelAdapter = {
      config: createDefaultProviderConfig('llama-cpp', {
        id: 'llama-cpp-local',
        baseUrl: 'http://127.0.0.1:9931/v1',
      }),
      listModels: async () => [],
      healthCheck: async () => ({ ok: true, latencyMs: 1 }),
      async *streamTurn() {
        omniGroundCalls++;
        yield { type: 'text_delta', text: '{"x": 100, "y": 100}' };
        yield { type: 'done' };
      },
    };

    const vlAdapter: ModelAdapter = {
      config: createDefaultProviderConfig('llama-cpp', {
        id: 'llama-cpp-vl',
        baseUrl: 'http://127.0.0.1:9932/v1',
      }),
      listModels: async () => [],
      healthCheck: async () => ({ ok: true, latencyMs: 1 }),
      async *streamTurn() {
        vlGroundCalls++;
        yield { type: 'text_delta', text: '{"x":[315,163],"y":[165],"confidence":0.94}' };
        yield { type: 'done' };
      },
    };

    const router = new UnifiedProviderRouter({
      initialPreset: 'free-local-lfm3-omni',
      adapters: {
        'llama-cpp-local': omniAdapter,
        'llama-cpp-vl': vlAdapter,
      },
    });

    const grounded = await router.ground({
      targetDescription: 'Recipe Ideas',
      screenshot: { base64: 'ZmFrZQ==', width: 1024, height: 576 },
      logicalScreen: { width: 1024, height: 576, dpiScale: 1 },
      a11yElements: [],
    });

    expect(omniGroundCalls).toBe(0);
    expect(vlGroundCalls).toBeGreaterThanOrEqual(1);
    expect(grounded.method).toBe('visual-grounder');
  });
});
