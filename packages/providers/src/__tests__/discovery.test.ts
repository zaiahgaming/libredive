import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCAL_PROBE_TARGETS,
  discoverAllProviders,
  inspectCloudProviderEnv,
} from '../index.js';

async function startMockServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  return { server, port: typeof addr === 'object' && addr ? addr.port : 0 };
}

describe('discoverAllProviders() Auto-Setup & Zero-Leak Scanner (Wave 17)', () => {
  let omniSrv: http.Server;
  let vlSrv: http.Server;
  let ollamaSrv: http.Server;
  let lmStudioSrv: http.Server;
  let vllmSrv: http.Server;
  let localAiSrv: http.Server;
  let janSrv: http.Server;
  let sglangSrv: http.Server;

  let omniPort = 0;
  let vlPort = 0;
  let ollamaPort = 0;
  let lmStudioPort = 0;
  let vllmPort = 0;
  let localAiPort = 0;
  let janPort = 0;
  let sglangPort = 0;

  beforeAll(async () => {
    ({ server: omniSrv, port: omniPort } = await startMockServer((req, res) => {
      if (req.url === '/props') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model_alias: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
            modalities: { vision: true, audio: true },
            default_generation_settings: { n_ctx: 32768 },
          }),
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M' }] }));
    }));

    ({ server: vlSrv, port: vlPort } = await startMockServer((req, res) => {
      if (req.url === '/props') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model_alias: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0',
            modalities: { vision: true, audio: false },
            default_generation_settings: { n_ctx: 128000 },
          }),
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0' }] }));
    }));

    ({ server: ollamaSrv, port: ollamaPort } = await startMockServer((req, res) => {
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen3-vl:8b' }] }));
        return;
      }
      if (req.url === '/api/show') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ capabilities: ['completion', 'vision', 'tools'] }));
        return;
      }
      res.writeHead(404);
      res.end();
    }));

    ({ server: lmStudioSrv, port: lmStudioPort } = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'LiquidAI/LFM3-VL-2B-GGUF', type: 'vlm', state: 'loaded' }] }));
    }));

    ({ server: vllmSrv, port: vllmPort } = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'Qwen/Qwen3-VL-8B-Instruct', owned_by: 'vllm' }] }));
    }));

    ({ server: localAiSrv, port: localAiPort } = await startMockServer((req, res) => {
      if (req.url === '/readyz') {
        res.writeHead(200);
        res.end('ok');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'localai-vlm' }] }));
    }));

    ({ server: janSrv, port: janPort } = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'jan-local-vlm' }] }));
    }));

    ({ server: sglangSrv, port: sglangPort } = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'LiquidAI/LFM3-Omni-2B' }] }));
    }));
  });

  afterAll(async () => {
    await Promise.all(
      [omniSrv, vlSrv, ollamaSrv, lmStudioSrv, vllmSrv, localAiSrv, janSrv, sglangSrv].map((s) => {
        s.closeAllConnections();
        return new Promise<void>((resolve) => s.close(() => resolve()));
      }),
    );
  });

  it('probes all default local ports (:9931, :9932, :11434, :1234, :8000, :8080, :1337, :30000) and recommends Dual LFM3 Local Cascade ($0/mo)', async () => {
    const defaultUrls = DEFAULT_LOCAL_PROBE_TARGETS.map((t) => t.baseUrl);
    for (const port of [9931, 9932, 11434, 1234, 8000, 8080, 1337, 30000]) {
      expect(defaultUrls.some((u) => u.includes(`:${port}/`))).toBe(true);
    }

    const report = await discoverAllProviders({
      timeoutMs: 350,
      includeWebGpu: false,
      env: {},
      targets: [
        { kind: 'llama-cpp', id: 'llama-cpp-local', baseUrl: `http://127.0.0.1:${omniPort}/v1` },
        { kind: 'llama-cpp', id: 'llama-cpp-vl', baseUrl: `http://127.0.0.1:${vlPort}/v1` },
        { kind: 'ollama', id: 'ollama-local', baseUrl: `http://127.0.0.1:${ollamaPort}/v1` },
        { kind: 'lm-studio', id: 'lm-studio-local', baseUrl: `http://127.0.0.1:${lmStudioPort}/v1` },
        { kind: 'vllm', id: 'vllm-local', baseUrl: `http://127.0.0.1:${vllmPort}/v1` },
        { kind: 'localai', id: 'localai-local', baseUrl: `http://127.0.0.1:${localAiPort}/v1` },
        { kind: 'jan', id: 'jan-local', baseUrl: `http://127.0.0.1:${janPort}/v1` },
        { kind: 'sglang', id: 'sglang-local', baseUrl: `http://127.0.0.1:${sglangPort}/v1` },
      ],
    });

    expect(report.detectedProviders).toHaveLength(8);
    expect(report.recommendedPreset.presetId).toBe('free-local-lfm3-omni');
    expect(report.recommendedPreset.isDualLocalCascade).toBe(true);
    expect(report.recommendedPreset.title).toContain('LFM3-Omni + LFM3-VL Local Cascade');
    expect(report.recommendedPreset.estimatedMonthlyCostUsd).toBe(0);
    expect(report.recommendedPreset.profile.roles.roleC_grounder.visualFallback?.providerId).toBe(
      'llama-cpp-vl',
    );
    expect(report.routingChain[0]).toMatchObject({
      rank: 1,
      providerId: 'llama-cpp-local',
      role: 'omni',
      source: 'local-live',
    });
    expect(report.routingChain[1]).toMatchObject({
      rank: 2,
      providerId: 'llama-cpp-vl',
      role: 'grounder',
      source: 'local-live',
    });
  });

  it('scans all 20 cloud/enterprise providers with ZERO raw secret leakage', async () => {
    const canaryEnv = {
      GEMINI_API_KEY: 'AIzaSy-CANARY-SECRET-DO-NOT-LEAK-111',
      ANTHROPIC_API_KEY: 'sk-ant-CANARY-SECRET-DO-NOT-LEAK-222',
      OPENROUTER_API_KEY: 'sk-or-v1-CANARY-SECRET-DO-NOT-LEAK-333',
      OPENAI_API_KEY: '   ', // whitespace-only must report configured: false!
      AWS_BEARER_TOKEN_BEDROCK: 'aws-bedrock-CANARY-SECRET-444',
    };

    const statuses = inspectCloudProviderEnv(canaryEnv);
    expect(statuses).toHaveLength(20);
    expect(statuses.find((s) => s.kind === 'gemini')?.configured).toBe(true);
    expect(statuses.find((s) => s.kind === 'anthropic')?.configured).toBe(true);
    expect(statuses.find((s) => s.kind === 'openrouter')?.configured).toBe(true);
    expect(statuses.find((s) => s.kind === 'aws-bedrock')?.configured).toBe(true);
    expect(statuses.find((s) => s.kind === 'openai')?.configured).toBe(false);
    expect(statuses.find((s) => s.kind === 'groq')?.configured).toBe(false);

    const report = await discoverAllProviders({
      timeoutMs: 100,
      includeWebGpu: false,
      targets: [],
      env: canaryEnv,
    });

    // Serialize the ENTIRE report and prove ZERO canary secrets exist anywhere in it!
    const serialized = JSON.stringify(report);
    for (const secret of Object.values(canaryEnv)) {
      if (secret.trim().length > 0) {
        expect(serialized).not.toContain(secret);
      }
    }

    expect(report.cloudProviders).toHaveLength(20);
    expect(report.configuredCloudProviders).toHaveLength(4);
    expect(report.recommendedPreset.presetId).toBe('free-cloud-turbo');
    expect(report.recommendedPreset.estimatedMonthlyCostUsd).toBe(0);
    // Free cloud tiers rank ahead of paid BYOK in routingChain
    expect(report.routingChain[0]?.isFree).toBe(true);
  });

  it('synthesizes tailored recommendedPreset for Ollama Local, OpenRouter Free, BYOK Frontier, and Zero-Key Offline Demo', async () => {
    // 1. Ollama Local only
    const ollamaOnly = await discoverAllProviders({
      timeoutMs: 350,
      includeWebGpu: false,
      env: {},
      targets: [{ kind: 'ollama', id: 'ollama-local', baseUrl: `http://127.0.0.1:${ollamaPort}/v1` }],
    });
    expect(ollamaOnly.recommendedPreset.presetId).toBe('free-local-modular');
    expect(ollamaOnly.recommendedPreset.title).toBe('Ollama Local ($0/mo)');
    expect(ollamaOnly.recommendedPreset.profile.roles.roleB_planner.model).toBe('qwen3-vl:8b');

    // 2. OpenRouter Free only
    const orOnly = await discoverAllProviders({
      timeoutMs: 100,
      includeWebGpu: false,
      targets: [],
      env: { OPENROUTER_API_KEY: 'sk-or-v1-testkey' },
    });
    expect(orOnly.recommendedPreset.presetId).toBe('openrouter-free');
    expect(orOnly.recommendedPreset.estimatedMonthlyCostUsd).toBe(0);

    // 3. Paid BYOK Frontier only (Anthropic)
    const byokOnly = await discoverAllProviders({
      timeoutMs: 100,
      includeWebGpu: false,
      targets: [],
      env: { ANTHROPIC_API_KEY: 'sk-ant-testkey' },
    });
    expect(byokOnly.recommendedPreset.presetId).toBe('byok-frontier-hybrid');
    expect(byokOnly.recommendedPreset.estimatedMonthlyCostUsd).toBeGreaterThan(0);

    // 4. Nothing live and zero env keys -> graceful zero-key offline demo
    const offlineOnly = await discoverAllProviders({
      timeoutMs: 100,
      includeWebGpu: false,
      targets: [],
      env: {},
    });
    expect(offlineOnly.recommendedPreset.title).toContain('Offline Demo');
    expect(offlineOnly.recommendedPreset.estimatedMonthlyCostUsd).toBe(0);
    expect(offlineOnly.routingChain[0]).toMatchObject({
      providerId: 'demo-mock',
      source: 'offline-demo',
    });
  });
});
