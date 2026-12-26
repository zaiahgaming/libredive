import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ClientToDaemonMessage, ProviderHealthStatus } from '@libredive/shared';
import { describe, expect, it } from 'vitest';
import { DaemonBridge, generateDaemonAuthToken } from '../src/main/daemon-bridge.js';
import {
  applyDesktopRecommendedPreset,
  discoverDesktopProviders,
  mapDaemonDiscoveryResponse,
  normalizeRecommendedPresetId,
} from '../src/renderer/provider-discovery.js';

describe('Desktop Auto-Discover & Auto-Apply Wiring (Wave 19A)', () => {
  it('maps GET /api/providers/discover into ProviderDiscoverySummary with strictly ZERO leaked secrets', () => {
    const canarySecret = 'sk-canary-super-secret-wave19a-99887766';
    const rawPayload = {
      ok: true,
      localHealth: [
        {
          providerId: 'llama-cpp-local',
          kind: 'llama-cpp',
          ok: true,
          latencyMs: 14,
          modelsCount: 2,
          checkedAtMs: 1700000000000,
          secretToken: canarySecret, // injected hostile field must NEVER surface
        },
        {
          providerId: 'ollama-local',
          kind: 'ollama',
          ok: false,
          latencyMs: 8,
          modelsCount: 0,
          checkedAtMs: 1700000000000,
        },
      ],
      models: [
        {
          id: 'LFM3-Omni-2B',
          providerId: 'llama-cpp-local',
          displayName: 'LFM3-Omni-2B',
          modalities: ['text', 'vision', 'audio-in', 'audio-out'],
          supportsTools: true,
          isLocal: true,
          isFreeTier: true,
        },
      ],
      cloudProviders: [
        { providerId: 'gemini', configured: true, apiKey: canarySecret, envVar: 'GEMINI_API_KEY' },
        { providerId: 'groq', hasApiKey: true, token: canarySecret, envVar: 'GROQ_API_KEY' },
        { providerId: 'openai', configured: false, envVar: 'OPENAI_API_KEY' },
      ],
      recommendedPreset: {
        presetId: 'free-local-lfm3-omni',
        label: '100% Free Local LFM3-Omni-2B',
        estimatedMonthlyCostLabel: '$0/mo · Free',
        reason: 'Detected live local llama.cpp server on :9931',
        rawKey: canarySecret,
      },
    };

    const mapped = mapDaemonDiscoveryResponse(rawPayload);

    expect(mapped.summary).toEqual({
      localRuntimes: [
        {
          id: 'llama-cpp-local',
          label: 'llama.cpp (llama serve)',
          online: true,
          latencyMs: 14,
          modelsCount: 2,
        },
        {
          id: 'ollama-local',
          label: 'Ollama (Local)',
          online: false,
          latencyMs: 8,
          modelsCount: 0,
        },
      ],
      configuredCloudEnvCount: 2,
      recommendedPresetId: 'free-local-lfm3-omni',
      recommendedPresetLabel: '100% Free Local LFM3-Omni-2B',
      estimatedMonthlyCostLabel: '$0/mo · Free',
      reason: 'Detected live local llama.cpp server on :9931',
    });

    // Strict zero-secret guarantee: no canary bytes anywhere in the UI summary
    expect(JSON.stringify(mapped.summary)).not.toContain(canarySecret);
    expect(JSON.stringify(mapped.summary)).not.toContain('GEMINI_API_KEY');
    expect(mapped.models).toHaveLength(1);
  });

  it('normalizes invalid preset IDs safely to free-local-lfm3-omni', () => {
    expect(normalizeRecommendedPresetId('free-cloud-turbo')).toBe('free-cloud-turbo');
    expect(normalizeRecommendedPresetId('byok-frontier-hybrid')).toBe('byok-frontier-hybrid');
    expect(normalizeRecommendedPresetId('__invalid_preset__')).toBe('free-local-lfm3-omni');
  });

  it('routes discoverDesktopProviders & applyDesktopRecommendedPreset through authenticated DaemonBridge.fetchApi (401-enforcing daemon)', async () => {
    const token = generateDaemonAuthToken();
    const canaryCloudKey = 'AIzaSy-CANARY-WAVE19A-NEVER-EXPOSE';
    const seenRequests: Array<{ method: string; url: string; auth: string; contentType: string; body: string }> = [];

    const server = http.createServer((req, res) => {
      const auth = req.headers.authorization ?? '';
      const contentType = req.headers['content-type'] ?? '';
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const bodyStr = Buffer.concat(chunks).toString('utf8');
        seenRequests.push({
          method: req.method ?? 'GET',
          url: req.url ?? '',
          auth,
          contentType,
          body: bodyStr,
        });

        if (auth !== `Bearer ${token}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
          return;
        }

        if (req.method === 'GET' && req.url === '/api/providers/discover') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              localHealth: [
                {
                  providerId: 'llama-cpp-local',
                  kind: 'llama-cpp',
                  ok: true,
                  latencyMs: 9,
                  modelsCount: 1,
                  checkedAtMs: Date.now(),
                },
              ],
              models: [],
              cloudProviders: [
                { providerId: 'gemini', configured: true, rawSecretIgnored: canaryCloudKey },
              ],
              recommendedPreset: {
                presetId: 'free-local-lfm3-omni',
                label: '100% Free Local LFM3-Omni-2B',
                estimatedMonthlyCostLabel: '$0/mo · Free',
                reason: 'Local llama.cpp (:9931) online',
              },
            }),
          );
          return;
        }

        if (req.method === 'POST' && req.url === '/api/providers/auto-apply') {
          const parsed = JSON.parse(bodyStr) as { presetId?: string };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              presetId: parsed.presetId ?? 'free-local-lfm3-omni',
            }),
          );
          return;
        }

        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const bridge = new DaemonBridge({
      httpUrl: `http://127.0.0.1:${port}`,
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      autoSpawn: false,
      authToken: token,
    });

    try {
      const sentCommands: ClientToDaemonMessage[] = [];
      const discovered = await discoverDesktopProviders(
        (req) => bridge.fetchApi(req),
        [],
        (msg) => sentCommands.push(msg),
      );

      expect(discovered.summary.recommendedPresetId).toBe('free-local-lfm3-omni');
      expect(discovered.summary.configuredCloudEnvCount).toBe(1);
      expect(discovered.summary.localRuntimes[0]?.online).toBe(true);
      expect(JSON.stringify(discovered.summary)).not.toContain(canaryCloudKey);
      expect(JSON.stringify(discovered.summary)).not.toContain(token);
      expect(sentCommands).toHaveLength(0);

      const applied = await applyDesktopRecommendedPreset(
        'free-cloud-turbo',
        (req) => bridge.fetchApi(req),
        (msg) => sentCommands.push(msg),
      );

      expect(applied.ok).toBe(true);
      expect(applied.presetId).toBe('free-cloud-turbo');
      expect(sentCommands).toHaveLength(0);

      expect(seenRequests).toEqual([
        {
          method: 'GET',
          url: '/api/providers/discover',
          auth: `Bearer ${token}`,
          contentType: '',
          body: '',
        },
        {
          method: 'POST',
          url: '/api/providers/auto-apply',
          auth: `Bearer ${token}`,
          contentType: 'application/json',
          body: JSON.stringify({ presetId: 'free-cloud-turbo' }),
        },
      ]);
    } finally {
      await bridge.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('falls back cleanly to WS commands when daemon HTTP is offline', async () => {
    const sentCommands: ClientToDaemonMessage[] = [];
    const offlineApi = async () => ({ ok: false, status: 0 });
    const cachedHealth: ProviderHealthStatus[] = [
      {
        providerId: 'ollama-local',
        kind: 'ollama',
        ok: true,
        latencyMs: 12,
        modelsCount: 3,
        checkedAtMs: Date.now(),
      },
    ];

    const discovered = await discoverDesktopProviders(offlineApi, cachedHealth, (msg) =>
      sentCommands.push(msg),
    );
    expect(discovered.summary.localRuntimes).toHaveLength(1);
    expect(discovered.summary.recommendedPresetId).toBe('free-local-lfm3-omni');
    expect(sentCommands).toContainEqual({
      type: 'discover_providers',
      includeCloudCatalogs: true,
    });

    const applied = await applyDesktopRecommendedPreset('free-cloud-turbo', offlineApi, (msg) =>
      sentCommands.push(msg),
    );
    expect(applied.ok).toBe(false);
    expect(applied.presetId).toBe('free-cloud-turbo');
    expect(sentCommands).toContainEqual({
      type: 'select_preset',
      presetId: 'free-cloud-turbo',
    });
  });
});
