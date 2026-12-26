import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { ALL_PROVIDER_KINDS } from '@libredive/providers';
import { SimulatedDesktopDriver } from '@libredive/driver';
import {
  AUDIO_SAMPLE_RATES,
  parseDaemonMessage,
  type DaemonToClientMessage,
  type OverlayState,
  type ProviderConfig,
  type RouterProfile,
} from '@libredive/shared';
import {
  createWiredDaemon,
  resolveDemoMcpServerSpawn,
  type WiredDaemonHandle,
} from '../wired-daemon.js';
import { encodePcm16Base64 } from '../voice-pipeline.js';

interface WsTestClient {
  ws: WebSocket;
  messages: DaemonToClientMessage[];
  waitFor: (
    predicate: (msg: DaemonToClientMessage) => boolean,
    timeoutMs?: number,
  ) => Promise<DaemonToClientMessage>;
  close: () => void;
}

function openWsClient(wsUrl: string, token: string): Promise<WsTestClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
    const messages: DaemonToClientMessage[] = [];
    const waiters: Array<{
      predicate: (m: DaemonToClientMessage) => boolean;
      resolve: (m: DaemonToClientMessage) => void;
    }> = [];

    ws.on('message', (data) => {
      const parsed = parseDaemonMessage(data.toString('utf8'));
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i]!;
        if (w.predicate(parsed)) {
          waiters.splice(i, 1);
          w.resolve(parsed);
        }
      }
    });

    ws.once('open', () => {
      resolve({
        ws,
        messages,
        waitFor: (predicate, timeoutMs = 4000) => {
          const existing = messages.find(predicate);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(
              () => rej(new Error('Timed out waiting for daemon WS message')),
              timeoutMs,
            );
            waiters.push({
              predicate,
              resolve: (m) => {
                clearTimeout(timer);
                res(m);
              },
            });
          });
        },
        close: () => {
          try {
            ws.close();
          } catch {
            // ignore
          }
        },
      });
    });

    ws.once('error', reject);
  });
}

/**
 * Spawns a tiny local fake `llama-server` supporting `/props`, `/v1/models`, and
 * `/v1/realtime` WebSocket so we test REAL `ProviderDiscoveryService` +
 * `Lfm3OmniRealtimeAdapter` wire streaming without external network dependencies!
 */
async function startMockLlamaServer(): Promise<{
  server: Server;
  wss: WebSocketServer;
  httpBaseUrl: string;
  wsUrl: string;
  receivedAudioMessages: number;
  close: () => Promise<void>;
}> {
  let receivedAudioMessages = 0;

  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/props') {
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
    if (url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M', object: 'model' }],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if ((req.url ?? '').startsWith('/v1/realtime')) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'session.created', session: { id: 'lfm3-test-session' } }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as { type?: string };
      if (msg.type === 'input_audio_buffer.append') {
        receivedAudioMessages++;
        if (receivedAudioMessages === 1) {
          // Emit realistic 24 kHz LiquidCodec audio delta + assistant transcript delta
          const outPcm = new Int16Array(240);
          for (let i = 0; i < outPcm.length; i++) {
            outPcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 24000) * 6000);
          }
          ws.send(
            JSON.stringify({
              type: 'response.audio_transcript.delta',
              delta: 'LFM3-Omni live audio ready.',
            }),
          );
          ws.send(
            JSON.stringify({
              type: 'response.audio.delta',
              delta: encodePcm16Base64(outPcm),
            }),
          );
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    server,
    wss,
    httpBaseUrl: `http://127.0.0.1:${port}/v1`,
    wsUrl: `ws://127.0.0.1:${port}/v1/realtime`,
    get receivedAudioMessages() {
      return receivedAudioMessages;
    },
    close: async () => {
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('Wired LibreDive Daemon End-to-End Integration', () => {
  let handle: WiredDaemonHandle | null = null;
  let mockLlama: Awaited<ReturnType<typeof startMockLlamaServer>> | null = null;

  afterEach(async () => {
    if (handle) {
      await handle.stop();
      handle = null;
    }
    if (mockLlama) {
      await mockLlama.close();
      mockLlama = null;
    }
  });

  it('boots wired daemon with SimulatedDesktopDriver + 29 providers, discovers local server, hot-switches presets, and runs full WS command -> safety gate -> approval -> execution -> telemetry roundtrip', async () => {
    mockLlama = await startMockLlamaServer();

    handle = createWiredDaemon({
      port: 0,
      driverChoice: 'simulated',
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
      confirmTimeoutMs: 5000,
      enableDemoFallback: true,
      autoStartVision: false,
      providerOverrides: [
        {
          id: 'openai',
          kind: 'openai',
          label: 'OpenAI',
          enabled: true,
          apiKey: 'sk-secret-should-never-leak',
        },
        {
          // Force llama-cpp-local to a dead local port first so planner cleanly exercises DemoMockAdapter fallback
          id: 'llama-cpp-local',
          kind: 'llama-cpp',
          label: 'llama.cpp (llama serve)',
          enabled: true,
          baseUrl: 'http://127.0.0.1:1/v1',
          wsUrl: 'ws://127.0.0.1:1/v1/realtime',
          timeoutMs: 200,
        },
      ],
      discoveryOptions: {
        timeoutMs: 500,
        includeWebGpu: false,
        includeOpenRouterCatalog: false,
        targets: [
          {
            kind: 'llama-cpp',
            id: 'llama-cpp-local',
            baseUrl: mockLlama.httpBaseUrl,
            wsUrl: mockLlama.wsUrl,
          },
        ],
      },
    });

    expect(handle.driver).toBeInstanceOf(SimulatedDesktopDriver);
    const addr = await handle.start();
    const token = handle.getAuthToken();
    const authHeaders = { Authorization: `Bearer ${token}` };

    // 1. Verify /health (unauthed returns minimal { ok, authRequired }, authed returns full status)
    const unauthedHealthRes = await fetch(`${addr.httpUrl}/health`);
    expect(unauthedHealthRes.status).toBe(200);
    expect(await unauthedHealthRes.json()).toEqual({ ok: true, authRequired: true });

    const healthRes = await fetch(`${addr.httpUrl}/health`, { headers: authHeaders });
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      platform: string;
      port: number;
    };
    expect(health.ok).toBe(true);
    expect(health.platform).toBe('sandbox');
    expect(health.port).toBe(addr.port);

    // 2. Verify /api/providers exposes ALL 29 providers + all 5 presets and redacts API keys
    const providersRes = await fetch(`${addr.httpUrl}/api/providers`, { headers: authHeaders });
    expect(providersRes.status).toBe(200);
    const providersBody = (await providersRes.json()) as {
      activePresetId: string;
      providers: ProviderConfig[];
      presets: RouterProfile[];
    };
    expect(providersBody.activePresetId).toBe('free-local-lfm3-omni');
    expect(providersBody.providers).toHaveLength(ALL_PROVIDER_KINDS.length);
    expect(providersBody.providers).toHaveLength(29);
    expect(providersBody.presets).toHaveLength(5);

    const openaiPublic = providersBody.providers.find((p) => p.id === 'openai');
    expect(openaiPublic).toBeDefined();
    expect(openaiPublic?.apiKey).toBeUndefined();

    // 3. Verify /api/whitelist-rects reaches SimulatedDesktopDriver (DeskDive #299 protection)
    const wlRes = await fetch(`${addr.httpUrl}/api/whitelist-rects`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rects: [
          { x: 520, y: 12, width: 320, height: 48 },
          { x: 510, y: 80, width: 420, height: 280 },
        ],
      }),
    });
    expect(wlRes.status).toBe(200);
    expect(((await wlRes.json()) as { count: number }).count).toBe(2);

    // 4. Connect WS client and verify full roundtrip
    const client = await openWsClient(addr.wsUrl, token);
    try {
      const snap = await client.waitFor((m) => m.type === 'state_snapshot');
      expect(snap.type).toBe('state_snapshot');

      // 4a. WS command -> DemoMockAdapter fallback -> safety gate -> approval -> execution -> telemetry
      client.ws.send(
        JSON.stringify({
          type: 'submit_prompt',
          prompt: 'Send an email to Alex about the Q3 report',
          mode: 'act',
          source: 'text',
        }),
      );

      // Deterministic safety gate MUST pause before clicking "Send Email"
      const confirmReq = await client.waitFor((m) => m.type === 'safety_confirm_request', 5000);
      expect(confirmReq.type).toBe('safety_confirm_request');
      if (confirmReq.type === 'safety_confirm_request') {
        expect(confirmReq.request.riskLevel).toBe('high');
        client.ws.send(
          JSON.stringify({
            type: 'safety_decision',
            decision: {
              requestId: confirmReq.request.id,
              decision: 'approve',
              source: 'click',
            },
          }),
        );
      }

      const resolved = await client.waitFor((m) => m.type === 'safety_confirm_resolved');
      expect(resolved.type === 'safety_confirm_resolved' && resolved.decision).toBe('approve');

      const clickRipple = await client.waitFor((m) => m.type === 'click_ripple');
      expect(clickRipple.type).toBe('click_ripple');

      const clickExecuted = await client.waitFor(
        (m) => m.type === 'action_executed' && m.action.kind === 'click' && m.ok,
      );
      expect(clickExecuted.type).toBe('action_executed');

      // Verify telemetry + safety audit log updated
      const stateRes = await fetch(`${addr.httpUrl}/api/state`, { headers: authHeaders });
      const finalState = (await stateRes.json()) as OverlayState;
      expect(finalState.metrics.inputTokens).toBeGreaterThan(0);
      expect(finalState.metrics.outputTokens).toBeGreaterThan(0);
      expect(finalState.metrics.lastLatencyMs).not.toBeNull();
      expect(handle.getFailoverHistory().length).toBeGreaterThan(0);

      const auditRes = await fetch(`${addr.httpUrl}/api/audit`, { headers: authHeaders });
      const auditBody = (await auditRes.json()) as {
        entries: Array<{ decision?: string; verdict: string }>;
      };
      expect(auditBody.entries.some((e) => e.verdict === 'confirm' && e.decision === 'approve')).toBe(
        true,
      );

      // 4b. Verify /api/discovery discovers our live mock llama.cpp server and hot-registers it
      const discRes = await fetch(`${addr.httpUrl}/api/discovery?includeCloud=false`, {
        headers: authHeaders,
      });
      expect(discRes.status).toBe(200);
      const disc = (await discRes.json()) as {
        ok: boolean;
        health: Array<{ providerId: string; ok: boolean; modelsCount: number }>;
        models: Array<{ id: string }>;
      };
      expect(disc.ok).toBe(true);
      expect(disc.health.some((h) => h.providerId === 'llama-cpp-local' && h.ok)).toBe(true);
      expect(disc.models.some((m) => m.id.includes('LFM3-Omni-2B'))).toBe(true);

      // 4c. Hot-switch preset over WS (`select_preset`)
      client.ws.send(JSON.stringify({ type: 'select_preset', presetId: 'free-cloud-turbo' }));
      const presetUpdated = await client.waitFor(
        (m) => m.type === 'settings_updated' && m.settings.activePresetId === 'free-cloud-turbo',
      );
      expect(presetUpdated.type).toBe('settings_updated');
      expect(handle.router.getActiveProfile().id).toBe('free-cloud-turbo');

      // 4d. Switch back to `free-local-lfm3-omni` and test live `/v1/realtime` streaming!
      client.ws.send(JSON.stringify({ type: 'select_preset', presetId: 'free-local-lfm3-omni' }));
      await client.waitFor(
        (m) =>
          m.type === 'settings_updated' && m.settings.activePresetId === 'free-local-lfm3-omni',
      );

      // Test `test_provider` over WS against our discovered mock llama.cpp server
      client.ws.send(JSON.stringify({ type: 'test_provider', providerId: 'llama-cpp-local' }));
      const tested = await client.waitFor(
        (m) =>
          m.type === 'providers_discovered' &&
          m.health.some((h) => h.providerId === 'llama-cpp-local' && h.ok),
      );
      expect(tested.type).toBe('providers_discovered');

      // Enable voiceReplies so daemon forwards 24 kHz audio_output_chunk over WS
      client.ws.send(
        JSON.stringify({
          type: 'update_settings',
          patch: { voiceReplies: 'on' },
        }),
      );
      await client.waitFor(
        (m) => m.type === 'settings_updated' && m.settings.voiceReplies === 'on',
      );

      // Start live voice session -> connects Lfm3OmniRealtimeAdapter to mockLlama.wsUrl!
      client.ws.send(JSON.stringify({ type: 'start_voice', sampleRateHz: 16000 }));
      await client.waitFor(
        (m) => m.type === 'state_snapshot' && m.state.voiceConnected === true,
      );
      expect(handle.realtimeProxy.isUsingDemoFallback()).toBe(false);

      // Stream 160ms of 16 kHz PCM16 speech (4 x 40ms chunks > 96ms VAD minSpeechMs gate)
      const speechPcm = new Int16Array(640);
      for (let i = 0; i < speechPcm.length; i++) {
        speechPcm[i] = Math.round(Math.sin((2 * Math.PI * 520 * i) / 16000) * 16000);
      }
      const chunkPayload = JSON.stringify({
        type: 'audio_chunk',
        pcm16Base64: encodePcm16Base64(speechPcm),
        sampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
      });
      for (let c = 0; c < 4; c++) {
        client.ws.send(chunkPayload);
      }

      const audioOut = await client.waitFor((m) => m.type === 'audio_output_chunk', 4000);
      expect(audioOut.type).toBe('audio_output_chunk');
      if (audioOut.type === 'audio_output_chunk') {
        expect(audioOut.sampleRateHz).toBe(AUDIO_SAMPLE_RATES.lfm3OmniOutputHz);
      }

      const assistantDelta = await client.waitFor(
        (m) =>
          m.type === 'transcript_delta' &&
          m.role === 'assistant' &&
          m.delta.includes('LFM3-Omni live audio ready'),
      );
      expect(assistantDelta.type).toBe('transcript_delta');
      expect(mockLlama.receivedAudioMessages).toBeGreaterThanOrEqual(1);

      // Cleanly disconnect voice
      client.ws.send(JSON.stringify({ type: 'stop_voice' }));
      await client.waitFor(
        (m) => m.type === 'state_snapshot' && m.state.voiceConnected === false,
      );
    } finally {
      client.close();
    }
  });

  it('supports hot provider config updates and graceful DemoMockRealtimeAdapter fallback when no local server is running', async () => {
    handle = createWiredDaemon({
      port: 0,
      driverChoice: 'simulated',
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
      enableDemoFallback: true,
      autoStartVision: false,
      providerOverrides: [
        {
          id: 'llama-cpp-local',
          kind: 'llama-cpp',
          label: 'llama.cpp (llama serve)',
          enabled: true,
          baseUrl: 'http://127.0.0.1:1/v1',
          wsUrl: 'ws://127.0.0.1:1/v1/realtime',
          timeoutMs: 150,
        },
      ],
    });

    const addr = await handle.start();
    const client = await openWsClient(addr.wsUrl, handle.getAuthToken());
    try {
      await client.waitFor((m) => m.type === 'state_snapshot');

      // Hot-update custom OpenAI-compatible provider config
      const updated = await handle.updateProviderConfig({
        id: 'custom-openai',
        kind: 'custom-openai',
        label: 'My LAN Inference Box',
        baseUrl: 'http://127.0.0.1:8899/v1',
        apiKey: 'sk-lan-secret',
        enabled: true,
      });
      expect(updated.label).toBe('My LAN Inference Box');
      expect(updated.apiKey).toBeUndefined(); // redacted from public output
      expect(handle.router.getAdapter('custom-openai')?.config.apiKey).toBe('sk-lan-secret');

      // Start voice while llama.cpp :1 is unreachable -> falls back gracefully to DemoMockRealtimeAdapter
      client.ws.send(JSON.stringify({ type: 'start_voice', sampleRateHz: 16000 }));
      await client.waitFor(
        (m) => m.type === 'state_snapshot' && m.state.voiceConnected === true,
      );
      expect(handle.realtimeProxy.isUsingDemoFallback()).toBe(true);

      // Guide mode command runs read-only overlays cleanly without mutating OS state
      client.ws.send(
        JSON.stringify({
          type: 'submit_prompt',
          prompt: 'Show me how to export this chart',
          mode: 'guide',
          source: 'text',
        }),
      );
      const callout = await client.waitFor((m) => m.type === 'callout_stream_end', 4000);
      expect(callout.type).toBe('callout_stream_end');
    } finally {
      client.close();
    }
  });

  it('never leaks API keys submitted via POST /api/settings or WS update_settings (P0-E2E-1)', async () => {
    handle = createWiredDaemon({
      port: 0,
      driverChoice: 'simulated',
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
      autoStartVision: false,
    });
    const addr = await handle.start();
    const token = handle.getAuthToken();
    const authHeaders = { Authorization: `Bearer ${token}` };
    const client = await openWsClient(addr.wsUrl, token);

    try {
      await client.waitFor((m) => m.type === 'state_snapshot');

      // 1. Submit canary key via POST /api/settings
      const restKey = 'sk-adversarial-posted-via-settings-5555';
      const postRes = await fetch(`${addr.httpUrl}/api/settings`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerConfigs: [
            {
              id: 'openai',
              kind: 'openai',
              label: 'OpenAI',
              enabled: true,
              apiKey: restKey,
            },
          ],
        }),
      });
      expect(postRes.status).toBe(200);
      const postRaw = await postRes.text();
      expect(postRaw).not.toContain(restKey);

      // Router MUST still receive the key internally for live inference
      expect(handle.router.getAdapter('openai')?.config.apiKey).toBe(restKey);

      // Verify GET /api/settings, GET /api/state, GET /api/providers, and WS broadcasts contain zero leaks
      const settingsRaw = await (
        await fetch(`${addr.httpUrl}/api/settings`, { headers: authHeaders })
      ).text();
      const stateRaw = await (
        await fetch(`${addr.httpUrl}/api/state`, { headers: authHeaders })
      ).text();
      const providersRaw = await (
        await fetch(`${addr.httpUrl}/api/providers`, { headers: authHeaders })
      ).text();
      expect(settingsRaw).not.toContain(restKey);
      expect(stateRaw).not.toContain(restKey);
      expect(providersRaw).not.toContain(restKey);

      const wsUpdated = await client.waitFor((m) => m.type === 'settings_updated');
      expect(JSON.stringify(wsUpdated)).not.toContain(restKey);

      // 2. Submit second canary key via WS update_settings
      const wsKey = 'sk-adversarial-sent-via-ws-9999';
      const prevMsgCount = client.messages.length;
      client.ws.send(
        JSON.stringify({
          type: 'update_settings',
          patch: {
            providerConfigs: [
              {
                id: 'openrouter',
                kind: 'openrouter',
                label: 'OpenRouter',
                enabled: true,
                apiKey: wsKey,
              },
            ],
          },
        }),
      );

      await client.waitFor(
        (m) =>
          m.type === 'settings_updated' &&
          m.settings.providerConfigs.some((c) => c.id === 'openrouter'),
      );

      expect(handle.router.getAdapter('openrouter')?.config.apiKey).toBe(wsKey);
      const newMessagesJson = JSON.stringify(client.messages.slice(prevMsgCount));
      expect(newMessagesJson).not.toContain(wsKey);
      expect(
        await (await fetch(`${addr.httpUrl}/api/settings`, { headers: authHeaders })).text(),
      ).not.toContain(wsKey);
      expect(
        await (await fetch(`${addr.httpUrl}/api/state`, { headers: authHeaders })).text(),
      ).not.toContain(wsKey);
      expect(
        await (await fetch(`${addr.httpUrl}/api/providers`, { headers: authHeaders })).text(),
      ).not.toContain(wsKey);
    } finally {
      client.close();
    }
  });

  it('wires Wave 5 routines, timeline+undo, live stdio MCP demo server (/api/tools, /api/mcp/servers), and SafetyGate blocking shell_exec rm -rf /', async () => {
    handle = createWiredDaemon({
      port: 0,
      driverChoice: 'simulated',
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
      confirmTimeoutMs: 120,
      enableDemoMcp: true,
      autoStartVision: false,
    });
    const addr = await handle.start();
    const authHeaders = { Authorization: `Bearer ${handle.getAuthToken()}` };

    // 1. Verify GET /api/routines lists the 4 built-in routines + POST /api/routines/:id/run executes cleanly
    const routinesRes = await fetch(`${addr.httpUrl}/api/routines`, { headers: authHeaders });
    expect(routinesRes.status).toBe(200);
    const routinesBody = (await routinesRes.json()) as {
      routines: Array<{ id: string; name: string; mode: string }>;
    };
    expect(routinesBody.routines.length).toBeGreaterThanOrEqual(4);
    const guideRoutine = routinesBody.routines.find((r) => r.mode === 'guide') ?? routinesBody.routines[0]!;

    const runRoutineRes = await fetch(
      `${addr.httpUrl}/api/routines/${encodeURIComponent(guideRoutine.id)}/run`,
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    expect(runRoutineRes.status).toBe(200);
    const runRoutineBody = (await runRoutineRes.json()) as {
      ok: boolean;
      actionsExecuted: number;
    };
    expect(runRoutineBody.ok).toBe(true);
    expect(runRoutineBody.actionsExecuted).toBeGreaterThanOrEqual(1);

    // 2. Verify GET /api/timeline records steps + POST /api/timeline/undo undoes the last step
    const timelineRes = await fetch(`${addr.httpUrl}/api/timeline`, { headers: authHeaders });
    expect(timelineRes.status).toBe(200);
    const timelineBody = (await timelineRes.json()) as {
      entries: Array<{ id: string; status: string }>;
      summary: { totalSteps: number; executedCount: number; zeroCostSteps: number };
    };
    expect(timelineBody.summary.executedCount).toBeGreaterThanOrEqual(1);
    expect(timelineBody.summary.zeroCostSteps).toBeGreaterThanOrEqual(1);

    const undoRes = await fetch(`${addr.httpUrl}/api/timeline/undo`, {
      method: 'POST',
      headers: authHeaders,
    });
    expect(undoRes.status).toBe(200);
    const undoBody = (await undoRes.json()) as {
      ok: boolean;
      undoneEntry: { id: string; status: string } | null;
    };
    expect(undoBody.ok).toBe(true);
    expect(undoBody.undoneEntry?.status).toBe('undone');

    // 3. Verify GET /api/tools exposes both sandboxed local tools AND live stdio demo MCP server tools
    const toolsRes = await fetch(`${addr.httpUrl}/api/tools`, { headers: authHeaders });
    expect(toolsRes.status).toBe(200);
    const toolsBody = (await toolsRes.json()) as {
      servers: Array<{ id: string; connected: boolean; toolCount: number }>;
      tools: Array<{ name: string; serverId: string; readOnly?: boolean }>;
    };
    expect(toolsBody.servers.some((s) => s.id === 'local-tools' && s.connected)).toBe(true);
    expect(toolsBody.servers.some((s) => s.id === 'demo' && s.connected && s.toolCount >= 3)).toBe(
      true,
    );
    expect(toolsBody.tools.some((t) => t.name === 'shell_exec')).toBe(true);
    expect(toolsBody.tools.some((t) => t.name === 'mcp__demo__calculate_expression')).toBe(true);

    // 4. Execute LIVE stdio MCP tool call (`mcp__demo__calculate_expression`) via POST /api/tools/call
    const calcRes = await fetch(`${addr.httpUrl}/api/tools/call`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'mcp__demo__calculate_expression',
        args: { expression: '(12 + 8) * 3 - sqrt(16) + 2^3' },
      }),
    });
    expect(calcRes.status).toBe(200);
    const calcBody = (await calcRes.json()) as {
      ok: boolean;
      toolName: string;
      output?: { structuredContent?: { value?: number } };
    };
    expect(calcBody.ok).toBe(true);
    expect(calcBody.toolName).toBe('mcp__demo__calculate_expression');
    expect(calcBody.output?.structuredContent?.value).toBe(64);

    // 5. Verify SafetyGate deterministically blocks `shell_exec` with `rm -rf /` (HTTP 403, never executes!)
    const dangerRes = await fetch(`${addr.httpUrl}/api/tools/call`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'shell_exec',
        args: { command: 'rm -rf /' },
        mode: 'act',
      }),
    });
    expect(dangerRes.status).toBe(403);
    const dangerBody = (await dangerRes.json()) as {
      ok: boolean;
      blockedBySafety?: boolean;
      matchedRule?: string;
    };
    expect(dangerBody.ok).toBe(false);
    expect(dangerBody.blockedBySafety).toBe(true);
    expect(dangerBody.matchedRule).toBe('destructive-shell-command');

    // Also verify Guide mode hard-blocks mutating shell_exec immediately without waiting on timeout
    const guideBlockRes = await fetch(`${addr.httpUrl}/api/tools/call`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'shell_exec',
        args: { command: 'echo hi' },
        mode: 'guide',
      }),
    });
    expect(guideBlockRes.status).toBe(403);
    const guideBlockBody = (await guideBlockRes.json()) as { ok: boolean; blockedBySafety?: boolean };
    expect(guideBlockBody.ok).toBe(false);
    expect(guideBlockBody.blockedBySafety).toBe(true);

    // 6. Runtime MCP server management (P0-CORE-2 SafetyGate-gated!):
    const demoSpawn = resolveDemoMcpServerSpawn();
    const unsubAutoApprove = handle.orchestrator.subscribe((msg) => {
      if (
        msg.type === 'safety_confirm_request' &&
        msg.request.matchedRule.includes('mcp-server-register')
      ) {
        handle!.orchestrator.submitSafetyDecision({
          requestId: msg.request.id,
          decision: 'approve',
          source: 'click',
        });
      }
    });
    const addRes = await fetch(`${addr.httpUrl}/api/mcp/servers`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'runtime-demo',
        name: 'Runtime Added Demo MCP',
        transport: 'stdio',
        command: demoSpawn.command,
        args: demoSpawn.args,
      }),
    });
    unsubAutoApprove();
    expect(addRes.status).toBe(201);
    const addBody = (await addRes.json()) as {
      ok: boolean;
      server: { id: string; connected: boolean; toolCount: number };
    };
    expect(addBody.ok).toBe(true);
    expect(addBody.server.id).toBe('runtime-demo');
    expect(addBody.server.connected).toBe(true);
    expect(addBody.server.toolCount).toBeGreaterThanOrEqual(3);

    const toolsAfterAdd = (await (
      await fetch(`${addr.httpUrl}/api/tools`, { headers: authHeaders })
    ).json()) as {
      tools: Array<{ name: string }>;
    };
    expect(toolsAfterAdd.tools.some((t) => t.name === 'mcp__runtime-demo__calculate_expression')).toBe(
      true,
    );

    const delRes = await fetch(`${addr.httpUrl}/api/mcp/servers/runtime-demo`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { ok: boolean; removed: boolean };
    expect(delBody.ok).toBe(true);
    expect(delBody.removed).toBe(true);

    const toolsAfterDel = (await (
      await fetch(`${addr.httpUrl}/api/tools`, { headers: authHeaders })
    ).json()) as {
      tools: Array<{ name: string }>;
    };
    expect(toolsAfterDel.tools.some((t) => t.name === 'mcp__runtime-demo__calculate_expression')).toBe(
      false,
    );
  }, 15_000);

  it('bundled dist/cli.js survives closed stdin (stdio: ignore) and shuts down gracefully on SIGTERM (P0-R3-1)', async () => {
    const cliDistPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../dist/cli.js',
    );
    if (!fs.existsSync(cliDistPath)) {
      // Only runs when dist/cli.js has been built; build step always runs before CI/E2E
      return;
    }

    const cliToken = 'test-cli-survival-token-1234567890';
    const child = spawn(
      process.execPath,
      [cliDistPath, '--port=0', '--driver=simulated', '--no-vision'],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          LIBREDIVE_AUTH_TOKEN: cliToken,
        },
      },
    );

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
      },
    );

    try {
      // Wait for daemon startup banner
      const listeningUrl = await new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for cli.js startup. stdout=${stdout} stderr=${stderr}`));
        }, 6_000);

        const check = () => {
          const match = stdout.match(/daemon listening on (http:\/\/127\.0\.0\.1:\d+)/i);
          if (match?.[1]) {
            clearTimeout(timeout);
            resolve(match[1]);
          }
        };

        child.stdout?.on('data', check);
        check();
        child.once('exit', (code, signal) => {
          clearTimeout(timeout);
          reject(
            new Error(
              `cli.js exited prematurely on closed stdin (code=${code}, signal=${signal}). stdout=${stdout} stderr=${stderr}`,
            ),
          );
        });
      });

      // Confirm daemon remains alive across closed stdin (does NOT exit on stdin EOF)
      await new Promise((r) => setTimeout(r, 300));
      expect(child.exitCode).toBeNull();

      // Confirm unauthenticated HTTP /health returns minimal { ok: true, authRequired: true }
      const unauthedHealth = await fetch(`${listeningUrl}/health`);
      expect(unauthedHealth.status).toBe(200);
      expect(await unauthedHealth.json()).toEqual({ ok: true, authRequired: true });

      // Confirm authenticated HTTP /health returns full status
      const healthRes = await fetch(`${listeningUrl}/health`, {
        headers: { Authorization: `Bearer ${cliToken}` },
      });
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as { ok: boolean; platform: string };
      expect(health.ok).toBe(true);
      expect(health.platform).toBe('sandbox');

      // Send SIGTERM and verify graceful shutdown (not hijacked by demo-mcp-server)
      child.kill('SIGTERM');
      const exitInfo = await exitPromise;
      expect(exitInfo.code).toBe(0);
      expect(stdout).toContain('Received SIGTERM, shutting down...');
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }
  }, 15_000);

  it('supports Wave 8.5 /ws/browser DOM+blackout sync, /api/profiles, /api/routines/compile, /api/session/export, /api/displays, and dual :9931+:9932 LFM3 cascade discovery', async () => {
    // Spawn TWO mock llama.cpp servers simulating :9931 (LFM3-Omni-2B) and :9932 (LFM3-VL-2B)
    const omniServer = await startMockLlamaServer();
    const vlServer = createServer((req, res) => {
      if (req.url === '/props') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model_alias: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0',
            modalities: { vision: true, audio: false },
            default_generation_settings: { n_ctx: 32768 },
          }),
        );
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            object: 'list',
            data: [{ id: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0', object: 'model' }],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => vlServer.listen(0, '127.0.0.1', resolve));
    const vlPort = (vlServer.address() as AddressInfo).port;
    const vlHttpBaseUrl = `http://127.0.0.1:${vlPort}/v1`;

    try {
      handle = createWiredDaemon({
        port: 0,
        driverChoice: 'simulated',
        driverOptions: {
          simulated: {
            displays: [
              {
                id: 'DP-1',
                name: 'Primary 2K',
                primary: true,
                bounds: { x: 0, y: 0, width: 2560, height: 1440 },
                workArea: { x: 0, y: 28, width: 2560, height: 1412 },
                physicalBounds: { x: 0, y: 0, width: 5120, height: 2880 },
                dpiScale: 2,
                rotation: 0,
                connected: true,
              },
              {
                id: 'HDMI-1',
                name: 'Side 1080p',
                primary: false,
                bounds: { x: 2560, y: 0, width: 1920, height: 1080 },
                workArea: { x: 2560, y: 0, width: 1920, height: 1080 },
                physicalBounds: { x: 2560, y: 0, width: 1920, height: 1080 },
                dpiScale: 1,
                rotation: 0,
                connected: true,
              },
            ],
          },
        },
        actionDelayScale: 0,
        calloutStreamIntervalMs: 0,
        autoStartVision: false,
        discoveryOptions: {
          timeoutMs: 500,
          includeWebGpu: false,
          includeOpenRouterCatalog: false,
          targets: [
            {
              kind: 'llama-cpp',
              id: 'llama-cpp-local',
              baseUrl: omniServer.httpBaseUrl,
              wsUrl: omniServer.wsUrl,
            },
            {
              kind: 'llama-cpp',
              id: 'llama-cpp-vl',
              baseUrl: vlHttpBaseUrl,
            },
          ],
        },
      });
      const addr = await handle.start();
      const token = handle.getAuthToken();
      const authHeaders = { Authorization: `Bearer ${token}` };

      // 1. Verify GET /api/displays returns multi-monitor topology from SimulatedDesktopDriver
      const displaysRes = await fetch(`${addr.httpUrl}/api/displays`, { headers: authHeaders });
      expect(displaysRes.status).toBe(200);
      const displaysBody = (await displaysRes.json()) as {
        platform: string;
        displays: Array<{ id: string; dpiScale: number; primary: boolean }>;
      };
      expect(displaysBody.platform).toBe('sandbox');
      expect(displaysBody.displays).toHaveLength(2);
      expect(displaysBody.displays[0]?.id).toBe('DP-1');
      expect(displaysBody.displays[0]?.dpiScale).toBe(2);

      // 2. Verify dual :9931 (LFM3-Omni-2B) + :9932 (LFM3-VL-2B) auto-discovery activates 2-Model Local Cascade
      const discRes = await fetch(`${addr.httpUrl}/api/discovery?includeCloud=false`, {
        headers: authHeaders,
      });
      expect(discRes.status).toBe(200);
      const discBody = (await discRes.json()) as {
        ok: boolean;
        health: Array<{ providerId: string; ok: boolean }>;
        models: Array<{ id: string; providerId: string }>;
      };
      expect(discBody.ok).toBe(true);
      expect(discBody.health.some((h) => h.providerId === 'llama-cpp-local' && h.ok)).toBe(true);
      expect(discBody.health.some((h) => h.providerId === 'llama-cpp-vl' && h.ok)).toBe(true);
      expect(discBody.models.some((m) => m.providerId === 'llama-cpp-vl')).toBe(true);

      const settingsAfterDisc = (await (
        await fetch(`${addr.httpUrl}/api/settings`, { headers: authHeaders })
      ).json()) as {
        roleAssignments: { grounderProviderId: string; grounderModel: string };
      };
      expect(settingsAfterDisc.roleAssignments.grounderProviderId).toBe('llama-cpp-vl');
      expect(settingsAfterDisc.roleAssignments.grounderModel).toContain('LFM3-VL-2B');

      // 3. Verify /ws/browser Chrome MV3 extension handshake + DOM & sensitive BlackoutZone sync
      const browserWs = new WebSocket(
        `ws://${addr.host}:${addr.port}/ws/browser?token=${encodeURIComponent(token)}`,
      );
      const browserMsgs: Array<{ type: string; [k: string]: unknown }> = [];
      try {
        await new Promise<void>((resolve, reject) => {
          browserWs.once('error', reject);
          browserWs.on('message', (data) => {
            const msg = JSON.parse(data.toString('utf8')) as { type: string };
            browserMsgs.push(msg);
            if (msg.type === 'daemon_welcome') resolve();
          });
        });

        browserWs.send(
          JSON.stringify({
            type: 'browser_hello',
            extensionVersion: '0.1.0',
            browserName: 'chrome',
          }),
        );

        browserWs.send(
          JSON.stringify({
            type: 'dom_snapshot',
            tabId: 42,
            url: 'https://app.example.com/checkout',
            title: 'Checkout — Example Store',
            viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 2 },
            elements: [
              {
                id: 1,
                role: 'button',
                name: 'Continue to Review',
                bounds: { x: 400, y: 500, width: 180, height: 42 },
                enabled: true,
              },
              {
                id: 2,
                role: 'textbox',
                name: 'Card Number',
                value: '[REDACTED]',
                bounds: { x: 400, y: 320, width: 260, height: 36 },
                isSensitive: true,
                enabled: true,
              },
            ],
            selectors: { '1': '#continue-btn', '2': 'input[autocomplete="cc-number"]' },
            blackoutZones: [
              {
                id: 'cc-number-field',
                kind: 'password-field',
                label: 'Card Number (Redacted)',
                rect: { x: 400, y: 320, width: 260, height: 36 },
                enabled: true,
              },
            ],
            pageBlackedOut: false,
            extractionMs: 0.4,
            timestampMs: Date.now(),
          }),
        );

        // Wait briefly for daemon async snapshot processing
        await new Promise((r) => setTimeout(r, 80));

        const browserState = (await (
          await fetch(`${addr.httpUrl}/api/browser`, { headers: authHeaders })
        ).json()) as {
          wsPath: string;
          connectedClients: number;
          latestSnapshot: { tabId: number; elements: unknown[]; blackoutZones: unknown[] } | null;
        };
        expect(browserState.wsPath).toBe('/ws/browser');
        expect(browserState.connectedClients).toBe(1);
        expect(browserState.latestSnapshot?.tabId).toBe(42);
        expect(browserState.latestSnapshot?.elements).toHaveLength(2);

        const settingsWithBlackout = (await (
          await fetch(`${addr.httpUrl}/api/settings`, { headers: authHeaders })
        ).json()) as {
          blackoutZones: Array<{ id: string }>;
        };
        expect(
          settingsWithBlackout.blackoutZones.some((z) => z.id === 'browser-ext:cc-number-field'),
        ).toBe(true);
      } finally {
        browserWs.close();
      }

      // 4. Verify GET /api/profiles + POST /api/profiles
      const profilesRes = await fetch(`${addr.httpUrl}/api/profiles`, { headers: authHeaders });
      expect(profilesRes.status).toBe(200);
      const profilesBody = (await profilesRes.json()) as {
        profiles: Array<{ id: string; name: string }>;
      };
      expect(profilesBody.profiles.length).toBeGreaterThanOrEqual(9);

      // 5. Verify POST /api/routines/compile (Natural-Language Routine Compiler + SafetyGate preview)
      const compileRes = await fetch(`${addr.httpUrl}/api/routines/compile`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          description: 'Open {{app}}, wait 500ms, click Export, type {{filename}}',
          name: 'Quick Export Macro',
        }),
      });
      expect(compileRes.status).toBe(200);
      const compileBody = (await compileRes.json()) as {
        ok: boolean;
        routine: { name: string; actions: unknown[] };
        safetyPreview: { overallRisk: string };
      };
      expect(compileBody.ok).toBe(true);
      expect(compileBody.routine.actions.length).toBeGreaterThanOrEqual(3);
      expect(compileBody.safetyPreview).toBeDefined();

      // 6. Verify GET /api/session/export (.libredive-session.json privacy-redacted bundle)
      const exportRes = await fetch(`${addr.httpUrl}/api/session/export`, { headers: authHeaders });
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers.get('content-disposition')).toContain('.libredive-session.json');
      const bundle = (await exportRes.json()) as {
        schemaVersion: string;
        sessionId: string;
        timeline: unknown[];
      };
      expect(bundle.sessionId).toBeTruthy();
      expect(Array.isArray(bundle.timeline)).toBe(true);
    } finally {
      await omniServer.close();
      await new Promise<void>((resolve) => vlServer.close(() => resolve()));
    }
  }, 15_000);

  it('Wave 13A: records live telemetry into ProviderSpeedCostAdvisor (GET /api/advisor + $100-$500/mo Skydive savings) and runs SpeculativeRaceGrounder in fastest mode', async () => {
    const simDriver = new SimulatedDesktopDriver();
    handle = createWiredDaemon({
      port: 0,
      driver: simDriver,
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
      autoStartVision: false,
      initialSettings: {
        modelSpeed: 'fastest',
      },
      providerOverrides: [
        {
          id: 'llama-cpp-local',
          kind: 'llama-cpp',
          label: 'Local LFM3-Omni',
          enabled: true,
          baseUrl: 'http://127.0.0.1:1/v1',
          wsUrl: 'ws://127.0.0.1:1/v1/realtime',
          timeoutMs: 150,
        },
      ],
    });
    const addr = await handle.start();
    const token = handle.getAuthToken();
    const authHeaders = { Authorization: `Bearer ${token}` };

    // 1. Unauthenticated GET /api/advisor MUST be rejected with 401
    const unauthedRes = await fetch(`${addr.httpUrl}/api/advisor`);
    expect(unauthedRes.status).toBe(401);

    // 2. Run a real planner turn so RouterBackedModelAdapter records live TTFT/tok/s/tokens into advisor
    const turnRes = await handle.orchestrator.submitPrompt('Show me how to export this chart', {
      mode: 'guide',
      source: 'text',
    });
    expect(turnRes.ok).toBe(true);

    // Also record a 429 rate-limit sample on a cloud provider to verify rate-limit tracking
    handle.advisor.recordError({
      providerId: 'groq',
      providerKind: 'groq',
      model: 'llama-3.3-70b-versatile',
      statusCode: 429,
      code: 'RATE_LIMITED',
    });

    const advisorRes = await fetch(
      `${addr.httpUrl}/api/advisor?activeMinutes=45&idleMinutes=15&sessionsPerMonth=30`,
      { headers: authHeaders },
    );
    expect(advisorRes.status).toBe(200);
    const advisorBody = (await advisorRes.json()) as {
      ok: boolean;
      rankings: {
        voice: { best: { providerId: string } | null; ranked: unknown[] };
        planner: { best: { providerId: string } | null; ranked: unknown[] };
        grounder: { best: { providerId: string } | null; ranked: unknown[] };
      };
      savings: {
        libreDiveProjectedMonthlyCostUsd: number;
        zeroSilentBurnMinutesSaved: number;
        headline: string;
        tiers: {
          pro100: { skydiveMonthlyUsd: number; monthlySavingsUsd: number };
          pro200: { skydiveMonthlyUsd: number; monthlySavingsUsd: number };
          pro500: { skydiveMonthlyUsd: number; monthlySavingsUsd: number };
        };
      };
      providerStats: Array<{
        providerId: string;
        totalCalls: number;
        rateLimit429Count: number;
      }>;
    };

    expect(advisorBody.ok).toBe(true);
    expect(advisorBody.rankings.voice.best).not.toBeNull();
    expect(advisorBody.rankings.planner.best).not.toBeNull();
    expect(advisorBody.rankings.grounder.best).not.toBeNull();
    expect(advisorBody.rankings.planner.ranked.length).toBeGreaterThan(0);

    // Verify exact $100-$500/mo OpenAI Skydive Pro savings math
    expect(advisorBody.savings.libreDiveProjectedMonthlyCostUsd).toBe(0);
    expect(advisorBody.savings.zeroSilentBurnMinutesSaved).toBe(15);
    expect(advisorBody.savings.tiers.pro100.skydiveMonthlyUsd).toBe(100);
    expect(advisorBody.savings.tiers.pro100.monthlySavingsUsd).toBe(100);
    expect(advisorBody.savings.tiers.pro200.monthlySavingsUsd).toBe(200);
    expect(advisorBody.savings.tiers.pro500.monthlySavingsUsd).toBe(500);
    expect(advisorBody.savings.headline).toContain('$500');

    // Verify live planner turn + 429 error were recorded into providerStats
    expect(advisorBody.providerStats.some((s) => s.providerId === 'llama-cpp-local' && s.totalCalls >= 1)).toBe(
      true,
    );
    expect(advisorBody.providerStats.some((s) => s.providerId === 'groq' && s.rateLimit429Count === 1)).toBe(
      true,
    );

    // 3. Verify SpeculativeRaceGrounder races Tier 0/1B vs Tier 3 VLM in 'fastest' mode and aborts slower branch!
    const captured = await simDriver.captureFrame();
    const raceExec = await handle.orchestrator.executeActionBatch(
      {
        actions: [
          {
            kind: 'click',
            button: 'left',
            clicks: 1,
            targetDescription: 'Export Video',
          },
        ],
      },
      'act',
      {
        frame: captured,
        foregroundWindow: {
          pid: 1,
          windowId: 'w1',
          title: 'Timeline Studio',
          appName: 'Timeline Studio',
          isSensitive: false,
        },
        a11yElements: [
          {
            id: 11,
            role: 'button',
            name: 'Export Video',
            bounds: { x: 820, y: 40, width: 120, height: 36 },
            enabled: true,
          },
        ],
      },
    );
    expect(raceExec.executedCount).toBe(1);

    const raceOutcome = handle.speculativeGrounder.getLastOutcome();
    expect(raceOutcome).toBeDefined();
    expect(raceOutcome?.winner).toBe('primary');
    expect(raceOutcome?.abortedBranch).toBe('secondary');
    expect(raceOutcome?.result.x).toBe(880);
    expect(raceOutcome?.result.y).toBe(58);
    expect(raceOutcome?.result.confidence).toBeGreaterThanOrEqual(0.72);
  }, 15_000);

  it('Wave 17A: exposes authenticated zero-leak GET /api/providers/discover and POST /api/providers/auto-apply', async () => {
    const canaryGroqKey = 'gsk_wave17_canary_secret_value_never_leak_9988';
    const prevGroq = process.env.GROQ_API_KEY;
    const prevGemini = process.env.GEMINI_API_KEY;
    process.env.GROQ_API_KEY = canaryGroqKey;
    delete process.env.GEMINI_API_KEY;

    try {
      handle = createWiredDaemon({
        port: 0,
        driverChoice: 'simulated',
        initialPreset: 'free-local-lfm3-omni',
        autoStartVision: false,
        discoveryOptions: {
          timeoutMs: 120,
          includeWebGpu: false,
          includeOpenRouterCatalog: false,
          // Point probes at unreachable port so only cloud env (GROQ_API_KEY) is live
          targets: [
            {
              kind: 'llama-cpp',
              id: 'llama-cpp-local',
              baseUrl: 'http://127.0.0.1:1/v1',
            },
          ],
        },
      });
      const addr = await handle.start();
      const authHeaders = {
        Authorization: `Bearer ${handle.getAuthToken()}`,
        'Content-Type': 'application/json',
      };

      // 1. Unauthenticated requests MUST be rejected with 401
      expect((await fetch(`${addr.httpUrl}/api/providers/discover`)).status).toBe(401);
      expect(
        (
          await fetch(`${addr.httpUrl}/api/providers/auto-apply`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          })
        ).status,
      ).toBe(401);

      // 2. Authenticated GET /api/providers/discover returns zero-leak discovery report
      const discRes = await fetch(`${addr.httpUrl}/api/providers/discover`, {
        headers: authHeaders,
      });
      expect(discRes.status).toBe(200);
      const discRaw = await discRes.text();
      // ZERO secret leakage!
      expect(discRaw).not.toContain(canaryGroqKey);

      const discBody = JSON.parse(discRaw) as {
        ok: boolean;
        localRuntimes: Array<{ providerId: string; ok: boolean }>;
        cloudEnv: Array<{ providerId: string; envVar: string | null; configured: boolean }>;
        recommendedPreset: { presetId: string; title: string };
        routingChain: Array<{ providerId: string; role: string }>;
      };
      expect(discBody.ok).toBe(true);
      expect(Array.isArray(discBody.localRuntimes)).toBe(true);
      expect(discBody.cloudEnv.some((c) => c.providerId === 'groq' && c.configured === true)).toBe(
        true,
      );
      expect(discBody.recommendedPreset.presetId).toBe('free-cloud-turbo');
      expect(discBody.routingChain.length).toBeGreaterThan(0);

      // 3. Authenticated POST /api/providers/auto-apply applies recommended preset cleanly
      const applyRes = await fetch(`${addr.httpUrl}/api/providers/auto-apply`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      expect(applyRes.status).toBe(200);
      const applyRaw = await applyRes.text();
      expect(applyRaw).not.toContain(canaryGroqKey);

      const applyBody = JSON.parse(applyRaw) as {
        ok: boolean;
        appliedPresetId: string;
        settings: { activePresetId: string };
      };
      expect(applyBody.ok).toBe(true);
      expect(applyBody.appliedPresetId).toBe('free-cloud-turbo');
      expect(applyBody.settings.activePresetId).toBe('free-cloud-turbo');

      const settingsAfter = (await (
        await fetch(`${addr.httpUrl}/api/settings`, { headers: authHeaders })
      ).json()) as { activePresetId: string };
      expect(settingsAfter.activePresetId).toBe('free-cloud-turbo');
    } finally {
      if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = prevGroq;
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
    }
  }, 15_000);
});
