import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { createInitialOverlayState, type DaemonToClientMessage } from '@libredive/shared';
import {
  buildAuthenticatedWsUrl,
  buildDaemonAuthHeaders,
  DaemonBridge,
  generateDaemonAuthToken,
  redactDaemonLaunchSpec,
  reduceOverlayState,
  resolveDaemonAuthToken,
  resolveDaemonLaunchSpec,
} from '../src/main/daemon-bridge.js';

describe('DaemonBridge & OverlayState Reducer', () => {
  const servers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const cleanup = servers.pop();
      if (cleanup) await cleanup();
    }
  });

  it('reduces streaming callouts, cursor updates, safety confirmation, and takeover events accurately', () => {
    let state = createInitialOverlayState();

    state = reduceOverlayState(state, {
      type: 'callout_stream_start',
      id: 'c1',
      x: 200,
      y: 120,
      stepNumber: 1,
    });
    state = reduceOverlayState(state, {
      type: 'callout_stream_delta',
      id: 'c1',
      delta: 'Click Export',
    });
    state = reduceOverlayState(state, {
      type: 'callout_stream_end',
      id: 'c1',
    });

    expect(state.annotations).toHaveLength(1);
    const ann = state.annotations[0];
    expect(ann?.kind).toBe('callout');
    if (ann?.kind === 'callout') {
      expect(ann.text).toBe('Click Export');
      expect(ann.isStreaming).toBe(false);
    }

    state = reduceOverlayState(state, {
      type: 'safety_confirm_request',
      request: {
        id: 'req-1',
        title: 'Send email?',
        description: 'Click Send in Mail',
        action: { kind: 'click', button: 'left', clicks: 1, x: 400, y: 500 },
        riskLevel: 'high',
        matchedRule: 'send',
        createdAtMs: Date.now(),
      },
    });
    expect(state.hudState).toBe('confirming');
    expect(state.pendingConfirm?.id).toBe('req-1');

    state = reduceOverlayState(state, {
      type: 'safety_confirm_resolved',
      requestId: 'req-1',
      decision: 'approve',
    });
    expect(state.pendingConfirm).toBeNull();
    expect(state.hudState).toBe('expanded-idle');

    state = reduceOverlayState(state, {
      type: 'takeover_triggered',
      reason: 'mouse-move',
      timestampMs: Date.now(),
    });
    expect(state.hudState).toBe('paused-takeover');
  });

  it('connects to a live local WebSocket daemon, exchanges commands/events, and syncs whitelist rects', async () => {
    const receivedClientCommands: unknown[] = [];
    const receivedWhitelistPayloads: unknown[] = [];

    const httpServer = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === '/api/whitelist-rects' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk.toString();
        });
        req.on('end', () => {
          receivedWhitelistPayloads.push(JSON.parse(body));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
    wss.on('connection', (socket) => {
      const snapshot: DaemonToClientMessage = {
        type: 'state_snapshot',
        state: createInitialOverlayState({
          liveTaskTitle: 'Connected live',
          daemonConnected: true,
        }),
      };
      socket.send(JSON.stringify(snapshot));

      socket.on('message', (data) => {
        receivedClientCommands.push(JSON.parse(data.toString('utf8')));
      });
    });

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    const bridge = new DaemonBridge({
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      httpUrl: `http://127.0.0.1:${port}`,
      autoSpawn: false,
    });

    servers.push(async () => {
      await bridge.stop();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    });

    const connectedPromise = new Promise<void>((resolve) => {
      const unsub = bridge.onState((next) => {
        if (next.daemonConnected && next.liveTaskTitle === 'Connected live') {
          unsub();
          resolve();
        }
      });
    });

    await bridge.start();
    await connectedPromise;

    bridge.sendCommand({ type: 'set_control_mode', mode: 'guide' });
    await bridge.syncTakeoverWhitelistRects([{ x: 500, y: 300, width: 420, height: 250 }]);

    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(bridge.getState().controlMode).toBe('guide');
    expect(receivedClientCommands).toContainEqual({ type: 'set_control_mode', mode: 'guide' });
    expect(receivedWhitelistPayloads).toContainEqual({
      rects: [{ x: 500, y: 300, width: 420, height: 250 }],
    });
  });

  it('resolves packaged process.resourcesPath/daemon/cli.js cleanly when app.isPackaged === true', () => {
    const resourcesPath = '/opt/LibreDive/resources';
    const expectedCli = path.join(resourcesPath, 'daemon', 'cli.js');
    const existing = new Set([expectedCli]);

    const spec = resolveDaemonLaunchSpec({
      isPackaged: true,
      resourcesPath,
      workspaceRoot: '/opt/LibreDive/resources/app.asar',
      execPath: '/opt/LibreDive/libredive',
      existsSync: (target) => existing.has(target),
    });

    expect(spec).toEqual({
      command: '/opt/LibreDive/libredive',
      args: [expectedCli],
      cwd: path.join(resourcesPath, 'daemon'),
      runAsNode: true,
      source: 'packaged-resources',
    });

    // Falls back to workspace dist/cli.js when not packaged
    const devWorkspace = '/workspace/libredive';
    const devCli = path.join(devWorkspace, 'packages', 'core', 'dist', 'cli.js');
    const devSpec = resolveDaemonLaunchSpec({
      isPackaged: false,
      resourcesPath,
      workspaceRoot: devWorkspace,
      execPath: '/usr/bin/electron',
      existsSync: (target) => target === devCli,
    });

    expect(devSpec).toEqual({
      command: '/usr/bin/electron',
      args: [devCli],
      cwd: devWorkspace,
      runAsNode: true,
      source: 'workspace-dist',
    });

    // DaemonBridge exposes the same resolved spec when constructed with packaged options
    const packagedBridge = new DaemonBridge({
      autoSpawn: false,
      isPackaged: true,
      resourcesPath: path.resolve(process.cwd(), '../../packages/core/dist'),
      workspaceRoot: '/nonexistent-workspace',
      execPath: '/opt/LibreDive/libredive',
    });
    expect(packagedBridge.getDaemonLaunchSpec()).toBeNull();
  });

  it('resolves authToken from explicit -> env -> tokenFile, passes LIBREDIVE_AUTH_TOKEN via child env (never argv), and redacts logs', () => {
    const generated = generateDaemonAuthToken();
    expect(generated).toMatch(/^[a-f0-9]{64}$/);

    // Priority: explicit > env > file
    expect(
      resolveDaemonAuthToken({
        authToken: 'explicit-tok',
        env: { LIBREDIVE_AUTH_TOKEN: 'env-tok' },
        readFileSync: () => 'file-tok\n',
      }),
    ).toBe('explicit-tok');

    expect(
      resolveDaemonAuthToken({
        env: { LIBREDIVE_AUTH_TOKEN: 'env-tok' },
        readFileSync: () => 'file-tok\n',
      }),
    ).toBe('env-tok');

    expect(
      resolveDaemonAuthToken({
        env: {},
        tokenFilePath: '/tmp/fake-daemon-token',
        readFileSync: () => '  file-tok-123  \n',
      }),
    ).toBe('file-tok-123');

    // URL & header helpers
    expect(buildAuthenticatedWsUrl('ws://127.0.0.1:43120/ws', 'tok_abc')).toBe(
      'ws://127.0.0.1:43120/ws?token=tok_abc',
    );
    expect(buildDaemonAuthHeaders('tok_abc', { 'content-type': 'application/json' })).toEqual({
      'content-type': 'application/json',
      Authorization: 'Bearer tok_abc',
    });

    // Packaged launch spec passes LIBREDIVE_AUTH_TOKEN via env (NEVER in argv/cmdline) and redactDaemonLaunchSpec scrubs it
    const spec = resolveDaemonLaunchSpec({
      isPackaged: true,
      resourcesPath: '/opt/LibreDive/resources',
      workspaceRoot: '/unused',
      execPath: '/opt/LibreDive/libredive',
      authToken: 'super-secret-token-xyz',
      existsSync: (p) => p === '/opt/LibreDive/resources/daemon/cli.js',
    });
    expect(spec?.args).toEqual(['/opt/LibreDive/resources/daemon/cli.js']);
    expect(spec?.args.join(' ')).not.toContain('super-secret-token-xyz');
    expect(spec?.args).not.toContain('--auth-token');
    expect(spec?.env).toEqual({ LIBREDIVE_AUTH_TOKEN: 'super-secret-token-xyz' });

    const redacted = redactDaemonLaunchSpec(spec);
    expect(redacted?.args).toEqual(['/opt/LibreDive/resources/daemon/cli.js']);
    expect(redacted?.env).toEqual({ LIBREDIVE_AUTH_TOKEN: '[REDACTED]' });
    expect(JSON.stringify(redacted)).not.toContain('super-secret-token-xyz');

    // Backward-compatibility: redactDaemonLaunchSpec still scrubs legacy --auth-token argv specs
    const legacyRedacted = redactDaemonLaunchSpec({
      command: '/opt/LibreDive/libredive',
      args: ['/opt/LibreDive/resources/daemon/cli.js', '--auth-token', 'legacy-secret'],
      cwd: '/opt/LibreDive/resources/daemon',
      runAsNode: true,
      source: 'packaged-resources',
    });
    expect(legacyRedacted?.args).toEqual([
      '/opt/LibreDive/resources/daemon/cli.js',
      '--auth-token',
      '[REDACTED]',
    ]);
    expect(JSON.stringify(legacyRedacted)).not.toContain('legacy-secret');
  });

  it('authenticates HTTP fetchApi, whitelist-rects, and WS upgrades against a 401-enforcing daemon', async () => {
    const secretToken = generateDaemonAuthToken();
    const seenAuthHeaders: string[] = [];
    const seenWsTokens: string[] = [];

    const httpServer = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, authRequired: true }));
        return;
      }

      const authHeader = req.headers.authorization ?? '';
      seenAuthHeaders.push(authHeader);
      if (authHeader !== `Bearer ${secretToken}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      if (req.url === '/api/tools' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ servers: [{ id: 'demo', name: 'Demo MCP' }], tools: [] }));
        return;
      }

      if (req.url === '/api/whitelist-rects' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const wss = new WebSocketServer({ noServer: true });
    httpServer.on('upgrade', (req, socket, head) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      const tokenParam = parsed.searchParams.get('token') ?? '';
      seenWsTokens.push(tokenParam);
      if (tokenParam !== secretToken) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.send(
          JSON.stringify({
            type: 'state_snapshot',
            state: createInitialOverlayState({
              liveTaskTitle: 'Authed WS',
              daemonConnected: true,
            }),
          } satisfies DaemonToClientMessage),
        );
      });
    });

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    const bridge = new DaemonBridge({
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      httpUrl: `http://127.0.0.1:${port}`,
      authToken: secretToken,
      autoSpawn: false,
    });

    servers.push(async () => {
      await bridge.stop();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    });

    const connectedPromise = new Promise<void>((resolve) => {
      const unsub = bridge.onState((next) => {
        if (next.daemonConnected && next.liveTaskTitle === 'Authed WS') {
          unsub();
          resolve();
        }
      });
    });

    await bridge.start();
    await connectedPromise;

    const toolsRes = await bridge.fetchApi({ path: '/api/tools' });
    expect(toolsRes.ok).toBe(true);
    expect(toolsRes.status).toBe(200);
    expect((toolsRes.data as { servers: Array<{ id: string }> }).servers[0]?.id).toBe('demo');

    // SSRF guard rejects protocol URLs in renderer IPC proxy
    const blocked = await bridge.fetchApi({ path: 'http://evil.example/steal' });
    expect(blocked.ok).toBe(false);
    expect(blocked.status).toBe(400);

    await bridge.syncTakeoverWhitelistRects([{ x: 10, y: 10, width: 300, height: 60 }]);

    expect(seenWsTokens).toContain(secretToken);
    expect(seenAuthHeaders.every((h) => h === `Bearer ${secretToken}`)).toBe(true);
  });
});
