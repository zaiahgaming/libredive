import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { parseDaemonMessage, type DaemonToClientMessage } from '@libredive/shared';
import { createCoreDaemon, type SkydiveDaemon } from '../daemon.js';
import { encodePcm16Base64 } from '../voice-pipeline.js';

function openWsClient(wsUrl: string, token: string): Promise<{
  ws: WebSocket;
  messages: DaemonToClientMessage[];
  waitFor: (predicate: (msg: DaemonToClientMessage) => boolean, timeoutMs?: number) => Promise<DaemonToClientMessage>;
}> {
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
        waitFor: (predicate, timeoutMs = 3000) => {
          const existing = messages.find(predicate);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('Timed out waiting for WS message')), timeoutMs);
            waiters.push({
              predicate,
              resolve: (m) => {
                clearTimeout(timer);
                res(m);
              },
            });
          });
        },
      });
    });

    ws.once('error', reject);
  });
}

describe('SkydiveDaemon HTTP REST + Multi-Client WebSocket Pub/Sub', () => {
  let daemon: SkydiveDaemon | null = null;

  afterEach(async () => {
    if (daemon) {
      await daemon.stop();
      daemon = null;
    }
  });

  it('serves REST endpoints with strict localhost CORS allowlist and resets memory cleanly', async () => {
    daemon = createCoreDaemon({
      port: 0,
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
      deps: {
        providerCatalog: {
          discover: async () => ({
            health: [
              {
                providerId: 'llama-cpp-local',
                kind: 'llama-cpp',
                ok: true,
                latencyMs: 4,
                modelsCount: 1,
                checkedAtMs: Date.now(),
              },
            ],
            models: [],
          }),
        },
      },
    });
    const addr = await daemon.start();
    const authHeaders = { Authorization: `Bearer ${daemon.getAuthToken()}` };

    // GET /health with allowlisted localhost Origin echoes exact Origin (never *)
    const healthRes = await fetch(`${addr.httpUrl}/health`, {
      headers: { ...authHeaders, Origin: 'http://127.0.0.1:4173' },
    });
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:4173');
    const health = (await healthRes.json()) as { ok: boolean; authRequired: boolean; port: number };
    expect(health.ok).toBe(true);
    expect(health.authRequired).toBe(true);
    expect(health.port).toBe(addr.port);

    // GET /api/state
    const stateRes = await fetch(`${addr.httpUrl}/api/state`, { headers: authHeaders });
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as { hudState: string; controlMode: string };
    expect(state.hudState).toBe('expanded-idle');

    // POST /api/settings
    const patchRes = await fetch(`${addr.httpUrl}/api/settings`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mouseSpeed: 'fast', customInstructions: 'Use Apple Mail' }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { ok: boolean; settings: { mouseSpeed: string; customInstructions: string } };
    expect(patched.ok).toBe(true);
    expect(patched.settings.mouseSpeed).toBe('fast');
    expect(patched.settings.customInstructions).toBe('Use Apple Mail');

    // GET /api/providers & GET /api/discovery
    const discRes = await fetch(`${addr.httpUrl}/api/discovery`, { headers: authHeaders });
    expect(discRes.status).toBe(200);
    const disc = (await discRes.json()) as { ok: boolean; health: Array<{ providerId: string }> };
    expect(disc.ok).toBe(true);
    expect(disc.health[0]?.providerId).toBe('llama-cpp-local');

    const provRes = await fetch(`${addr.httpUrl}/api/providers`, { headers: authHeaders });
    expect(provRes.status).toBe(200);
    const prov = (await provRes.json()) as { health: Array<{ providerId: string }> };
    expect(prov.health[0]?.providerId).toBe('llama-cpp-local');

    // POST /api/demo/scenario (guide-chart)
    const demoRes = await fetch(`${addr.httpUrl}/api/demo/scenario`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenarioId: 'guide-chart' }),
    });
    expect(demoRes.status).toBe(200);
    const demo = (await demoRes.json()) as { ok: boolean; actionsExecuted: number };
    expect(demo.ok).toBe(true);
    expect(demo.actionsExecuted).toBe(2);

    // POST /api/whitelist-rects (DeskDive #299 ConfirmWindow + PillWindow protection)
    const wlRes = await fetch(`${addr.httpUrl}/api/whitelist-rects`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rects: [{ x: 520, y: 12, width: 320, height: 48 }],
      }),
    });
    expect(wlRes.status).toBe(200);
    const wlBody = (await wlRes.json()) as { ok: boolean; count: number };
    expect(wlBody.ok).toBe(true);
    expect(wlBody.count).toBe(1);

    // POST /api/memory/reset
    daemon.orchestrator.memoryStore.addMemory('Prefer dark mode');
    const resetRes = await fetch(`${addr.httpUrl}/api/memory/reset`, {
      method: 'POST',
      headers: authHeaders,
    });
    expect(resetRes.status).toBe(200);
    const resetBody = (await resetRes.json()) as { ok: boolean; clearedMemories: number };
    expect(resetBody.ok).toBe(true);
    expect(resetBody.clearedMemories).toBe(1);
  });

  it('handles multi-client WebSocket /ws Zod-validated pub/sub, audio chunks, and safety approval roundtrip', async () => {
    daemon = createCoreDaemon({
      port: 0,
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
      confirmTimeoutMs: 5000,
    });
    const addr = await daemon.start();
    const token = daemon.getAuthToken();
    const authHeaders = { Authorization: `Bearer ${token}` };

    // Connect two simultaneous clients (e.g. PillWindow + OverlayWindow)
    const pillClient = await openWsClient(addr.wsUrl, token);
    const overlayClient = await openWsClient(addr.wsUrl, token);

    try {
      // Both clients immediately receive state_snapshot on connect
      const snap1 = await pillClient.waitFor((m) => m.type === 'state_snapshot');
      const snap2 = await overlayClient.waitFor((m) => m.type === 'state_snapshot');
      expect(snap1.type).toBe('state_snapshot');
      expect(snap2.type).toBe('state_snapshot');
      expect(daemon.getClientCount()).toBe(2);

      // Ping -> Pong roundtrip
      pillClient.ws.send(JSON.stringify({ type: 'ping', ts: 123456 }));
      const pong = await pillClient.waitFor((m) => m.type === 'pong');
      expect(pong.type === 'pong' && pong.ts).toBe(123456);

      // Invalid payload returns structured Zod error without disconnecting client
      pillClient.ws.send(JSON.stringify({ type: 'nonexistent_opcode' }));
      const errMsg = await pillClient.waitFor((m) => m.type === 'error');
      expect(errMsg.type === 'error' && errMsg.code).toBe('INVALID_MESSAGE');

      // Send audio_chunk -> both clients receive 4-band voice_levels
      const pcm = new Int16Array(320);
      for (let i = 0; i < pcm.length; i++) {
        pcm[i] = Math.round(Math.sin((2 * Math.PI * 520 * i) / 16000) * 14000);
      }
      pillClient.ws.send(
        JSON.stringify({
          type: 'audio_chunk',
          pcm16Base64: encodePcm16Base64(pcm),
          sampleRateHz: 16000,
        }),
      );
      const levelsMsg = await overlayClient.waitFor((m) => m.type === 'voice_levels');
      expect(levelsMsg.type === 'voice_levels' && levelsMsg.levels).toHaveLength(4);

      // Trigger async email-safety scenario -> overlay/pill receives safety_confirm_request -> approve via WS
      const scenarioRes = await fetch(`${addr.httpUrl}/api/demo/scenario`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenarioId: 'email-safety', async: true }),
      });
      expect(scenarioRes.status).toBe(202);

      const confirmReq = await pillClient.waitFor((m) => m.type === 'safety_confirm_request');
      expect(confirmReq.type).toBe('safety_confirm_request');
      if (confirmReq.type === 'safety_confirm_request') {
        pillClient.ws.send(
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

      const resolved = await overlayClient.waitFor((m) => m.type === 'safety_confirm_resolved');
      expect(resolved.type === 'safety_confirm_resolved' && resolved.decision).toBe('approve');
    } finally {
      pillClient.ws.close();
      overlayClient.ws.close();
    }
  });

  it('dispatches SafetyGate-checked POST /api/browser/action with correlated dom_action_result (P1-R4-1) and clears stale browser-ext blackout zones on clean pages (P2-R4-2)', async () => {
    daemon = createCoreDaemon({
      port: 0,
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });
    const addr = await daemon.start();
    const token = daemon.getAuthToken();
    const authHeaders = { Authorization: `Bearer ${token}` };

    const browserWsUrl = `ws://${addr.host}:${addr.port}/ws/browser?token=${encodeURIComponent(token)}`;
    const browserWs = new WebSocket(browserWsUrl);
    const receivedFromDaemon: Array<Record<string, unknown>> = [];

    await new Promise<void>((resolve, reject) => {
      browserWs.once('open', () => resolve());
      browserWs.once('error', reject);
    });

    browserWs.on('message', (data) => {
      const msg = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
      receivedFromDaemon.push(msg);
      if (msg.type === 'execute_dom_action' && typeof msg.requestId === 'string') {
        const action = msg.action as { kind: string };
        browserWs.send(
          JSON.stringify({
            type: 'dom_action_result',
            requestId: msg.requestId,
            tabId: 42,
            ok: true,
            actionKind: action.kind,
            latencyMs: 1.5,
            cursorPosition: { x: 240, y: 180 },
          }),
        );
      }
    });

    try {
      // 1. Sensitive page snapshot registers browser-ext:pw-1 blackout zone
      browserWs.send(
        JSON.stringify({
          type: 'dom_snapshot',
          tabId: 42,
          url: 'https://app.example.com/settings',
          title: 'Account Settings',
          viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
          elements: [
            {
              id: 1,
              role: 'button',
              name: 'Save Preferences',
              bounds: { x: 200, y: 160, width: 140, height: 36 },
              enabled: true,
            },
            {
              id: 2,
              role: 'password',
              name: 'Account Password',
              value: '[REDACTED]',
              bounds: { x: 200, y: 220, width: 220, height: 32 },
              enabled: true,
              isSensitive: true,
            },
          ],
          selectors: { '1': '#save-prefs', '2': '#account-password' },
          blackoutZones: [
            {
              id: 'pw-1',
              kind: 'password-field',
              label: 'Account Password',
              rect: { x: 200, y: 220, width: 220, height: 32 },
              enabled: true,
            },
          ],
          pageBlackedOut: false,
          extractionMs: 0.6,
          timestampMs: Date.now(),
        }),
      );

      await new Promise((r) => setTimeout(r, 30));
      const zonesAfterSensitive = daemon.orchestrator.getState().settings.blackoutZones;
      expect(zonesAfterSensitive.some((z) => z.id === 'browser-ext:pw-1')).toBe(true);

      // 2. P1-R4-1: Safe DOM action via POST /api/browser/action resolves via correlated dom_action_result
      const actRes = await fetch(`${addr.httpUrl}/api/browser/action`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: { kind: 'click', elementId: 1, selector: '#save-prefs' },
          mode: 'act',
        }),
      });
      expect(actRes.status).toBe(200);
      const actBody = (await actRes.json()) as {
        ok: boolean;
        requestId: string;
        result: { ok: boolean; actionKind: string; latencyMs: number };
      };
      expect(actBody.ok).toBe(true);
      expect(actBody.requestId).toMatch(/^bact-/);
      expect(actBody.result.ok).toBe(true);
      expect(actBody.result.actionKind).toBe('click');
      expect(actBody.result.latencyMs).toBe(1.5);

      // 3. P1-R4-1 SafetyGate check: Guide Mode HARD-BLOCKS mutating DOM action with 403
      const sentBeforeGuide = receivedFromDaemon.filter((m) => m.type === 'execute_dom_action').length;
      const guideRes = await fetch(`${addr.httpUrl}/api/browser/action`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: { kind: 'click', elementId: 1, selector: '#save-prefs' },
          mode: 'guide',
        }),
      });
      expect(guideRes.status).toBe(403);
      const guideBody = (await guideRes.json()) as { ok: boolean; blockedBySafety: boolean; matchedRule: string };
      expect(guideBody.ok).toBe(false);
      expect(guideBody.blockedBySafety).toBe(true);
      expect(guideBody.matchedRule).toBe('guide-mode-readonly-lock');
      expect(receivedFromDaemon.filter((m) => m.type === 'execute_dom_action').length).toBe(
        sentBeforeGuide,
      );

      // 4. P2-R4-2: Navigating to a clean page (blackoutZones: []) MUST clear stale browser-ext:* zones!
      browserWs.send(
        JSON.stringify({
          type: 'dom_snapshot',
          tabId: 42,
          url: 'https://docs.example.com/guide',
          title: 'Public Docs',
          viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 1 },
          elements: [],
          selectors: {},
          blackoutZones: [],
          pageBlackedOut: false,
          extractionMs: 0.4,
          timestampMs: Date.now(),
        }),
      );

      await new Promise((r) => setTimeout(r, 30));
      const zonesAfterClean = daemon.orchestrator.getState().settings.blackoutZones;
      expect(zonesAfterClean.some((z) => z.id.startsWith('browser-ext:'))).toBe(false);
      // Non-browser default blackout zones remain intact
      expect(zonesAfterClean.length).toBeGreaterThan(0);
    } finally {
      browserWs.close();
    }
  });
});
