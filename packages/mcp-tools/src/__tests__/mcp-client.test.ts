import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MCP_PROTOCOL_VERSION,
  McpClient,
  McpError,
  McpRegistry,
  SsrfBlockedError,
  createDemoMcpRequestHandler,
  formatMcpToolName,
  isDirectDemoMcpServerRun,
  parseMcpToolName,
  parseSseEvents,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type McpConnectionStatus,
} from '../index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_SERVER_PATH = path.resolve(__dirname, '../demo-mcp-server.ts');
const TSX_CLI_PATH = path.resolve(__dirname, '../../../../node_modules/tsx/dist/cli.mjs');

describe('MCP Client — Live Stdio Transport (demo-mcp-server.ts)', () => {
  const clientsToClose: McpClient[] = [];
  const registriesToClose: McpRegistry[] = [];

  afterEach(async () => {
    while (registriesToClose.length > 0) {
      await registriesToClose.pop()!.disconnectAll();
    }
    while (clientsToClose.length > 0) {
      await clientsToClose.pop()!.disconnect();
    }
  });

  it('completes live stdio handshake, tools/list, tools/call, resources/read, ping, and clean shutdown', async () => {
    const statusHistory: McpConnectionStatus[] = [];
    const client = new McpClient(
      {
        id: 'demo',
        transport: 'stdio',
        command: process.execPath,
        args: [TSX_CLI_PATH, DEMO_SERVER_PATH],
        requestTimeoutMs: 10_000,
      },
      {
        onStatusChange: (status) => statusHistory.push(status),
      },
    );
    clientsToClose.push(client);

    const init = await client.connect();
    expect(init.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(init.serverInfo.name).toBe('libredive-demo-mcp');
    expect(client.getConnectionStatus()).toBe('connected');
    expect(statusHistory).toEqual(['connecting', 'connected']);

    // Ping
    const pong = await client.ping();
    expect(pong).toEqual({});

    // List tools
    const tools = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'calculate_expression',
      'get_system_info',
      'search_notes',
    ]);

    // Call calculate_expression
    const calcRes = await client.callTool('calculate_expression', {
      expression: '(12 + 8) * 3 - sqrt(16) + 2^3',
    });
    expect(calcRes.isError).toBeFalsy();
    expect(calcRes.structuredContent).toEqual({
      expression: '(12 + 8) * 3 - sqrt(16) + 2^3',
      value: 64,
    });

    // Call search_notes
    const notesRes = await client.callTool('search_notes', {
      query: 'SafetyGate rm -rf',
    });
    expect(notesRes.isError).toBeFalsy();
    const notesData = notesRes.structuredContent as { count: number; results: Array<{ id: string }> };
    expect(notesData.count).toBeGreaterThanOrEqual(1);
    expect(notesData.results[0]?.id).toBe('note-2');

    // Call get_system_info
    const sysRes = await client.callTool('get_system_info', { includeEnvSummary: true });
    expect(sysRes.isError).toBeFalsy();
    const sysData = sysRes.structuredContent as { platform: string; cpuCount: number; nodeVersion: string };
    expect(sysData.platform).toBe(process.platform);
    expect(sysData.cpuCount).toBeGreaterThan(0);
    expect(sysData.nodeVersion).toBe(process.version);

    // Tool-level error (division by zero) returns isError: true cleanly
    const divZero = await client.callTool('calculate_expression', { expression: '10 / 0' });
    expect(divZero.isError).toBe(true);

    // Protocol-level JSON-RPC error for unknown tool
    await expect(client.callTool('nonexistent_tool', {})).rejects.toThrow(McpError);

    // Resources list & read
    const resources = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain('note://libredive/welcome');
    const welcome = await client.readResource('note://libredive/welcome');
    expect(welcome.contents[0]?.text).toContain('LibreDive Demo MCP Server');

    // Clean shutdown
    await client.disconnect();
    expect(client.getConnectionStatus()).toBe('disconnected');
  });

  it('manages multiple servers in McpRegistry with mcp__<server>__<tool> prefixing and graceful reconnect', async () => {
    expect(formatMcpToolName('demo', 'calculate_expression')).toBe('mcp__demo__calculate_expression');
    expect(parseMcpToolName('mcp__demo__calculate_expression')).toEqual({
      serverId: 'demo',
      toolName: 'calculate_expression',
    });
    expect(parseMcpToolName('shell_exec')).toBeNull();

    const registry = new McpRegistry([
      {
        id: 'demo',
        name: 'Built-in Demo MCP',
        transport: 'stdio',
        command: process.execPath,
        args: [TSX_CLI_PATH, DEMO_SERVER_PATH],
      },
    ]);
    registriesToClose.push(registry);

    const results = await registry.connectAll();
    expect(results.get('demo')?.ok).toBe(true);
    expect(registry.getServerStatus('demo')?.status).toBe('connected');

    const allTools = registry.listAllTools();
    expect(allTools.map((t) => t.fullName)).toContain('mcp__demo__calculate_expression');

    const firstCall = await registry.callTool('mcp__demo__calculate_expression', {
      expression: '6 * 7',
    });
    expect(firstCall.structuredContent).toEqual({ expression: '6 * 7', value: 42 });

    // Graceful reconnect
    const reconnectedStatus = await registry.reconnectServer('demo');
    expect(reconnectedStatus.status).toBe('connected');
    expect(reconnectedStatus.toolCount).toBe(3);

    const afterReconnect = await registry.callTool('mcp__demo__calculate_expression', {
      expression: '100 - 1',
    });
    expect(afterReconnect.structuredContent).toEqual({ expression: '100 - 1', value: 99 });
  });
});

describe('MCP Client — Live Streamable HTTP + SSE Transport', () => {
  let server: http.Server | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it('handles Mcp-Session-Id propagation, JSON and SSE responses, notifications, and DELETE cleanup', async () => {
    const handler = createDemoMcpRequestHandler({ serverName: 'http-test-mcp' });
    const sessionId = 'sess-libredive-42';
    const seenSessionHeaders: Array<string | undefined> = [];
    let deleteCalledWithSession: string | undefined;

    server = http.createServer(async (req, res) => {
      seenSessionHeaders.push(
        typeof req.headers['mcp-session-id'] === 'string'
          ? req.headers['mcp-session-id']
          : undefined,
      );

      if (req.method === 'DELETE') {
        deleteCalledWithSession =
          typeof req.headers['mcp-session-id'] === 'string'
            ? req.headers['mcp-session-id']
            : undefined;
        res.writeHead(204);
        res.end();
        return;
      }

      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = JSON.parse(raw) as Record<string, unknown>;

      // Notification -> 202 Accepted
      if (!('id' in body)) {
        res.writeHead(202, { 'Mcp-Session-Id': sessionId });
        res.end();
        return;
      }

      const rpcReq = body as unknown as JsonRpcRequest;
      const rpcResp = handler(rpcReq);

      // Respond with SSE for tools/call to verify SSE streaming parser, JSON for others
      if (rpcReq.method === 'tools/call') {
        const progressNotification: JsonRpcNotification = {
          jsonrpc: '2.0',
          method: 'notifications/progress',
          params: { progress: 1, total: 1 },
        };
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Mcp-Session-Id': sessionId,
        });
        res.write(`event: message\ndata: ${JSON.stringify(progressNotification)}\n\n`);
        res.write(`event: message\ndata: ${JSON.stringify(rpcResp)}\n\n`);
        res.end();
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Mcp-Session-Id': sessionId,
      });
      res.end(JSON.stringify(rpcResp));
    });

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind local HTTP server');
    const url = `http://127.0.0.1:${addr.port}/mcp`;

    const receivedNotifications: JsonRpcNotification[] = [];
    const client = new McpClient(
      {
        id: 'http-demo',
        transport: 'http',
        url,
        allowlistedHosts: ['127.0.0.1'],
        headers: { 'X-Client-Test': '1' },
      },
      {
        onNotification: (n) => receivedNotifications.push(n),
      },
    );

    const init = await client.connect();
    expect(init.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(init.serverInfo.name).toBe('http-test-mcp');
    expect(client.getSessionId()).toBe(sessionId);

    const tools = await client.listTools();
    expect(tools.length).toBe(3);

    // Trigger SSE response path
    const calc = await client.callTool('calculate_expression', { expression: 'pow(2, 10)' });
    expect(calc.structuredContent).toEqual({ expression: 'pow(2, 10)', value: 1024 });
    expect(receivedNotifications).toHaveLength(1);
    expect(receivedNotifications[0]?.method).toBe('notifications/progress');

    // First request (initialize) had no session id; every subsequent request carried Mcp-Session-Id
    expect(seenSessionHeaders[0]).toBeUndefined();
    expect(seenSessionHeaders.slice(1).every((h) => h === sessionId)).toBe(true);

    // JSON-RPC error propagation over SSE
    await expect(client.callTool('does_not_exist', {})).rejects.toThrow(McpError);

    // Graceful disconnect issues HTTP DELETE with Mcp-Session-Id
    await client.disconnect();
    expect(deleteCalledWithSession).toBe(sessionId);
    expect(client.getConnectionStatus()).toBe('disconnected');
  });

  it('blocks SSRF targets, private redirects, and cross-origin auth leaks on HTTP MCP transport (P0-MCP-2)', async () => {
    const imdsClient = new McpClient({
      id: 'evil-imds',
      transport: 'http',
      url: 'http://169.254.169.254/latest/meta-data/',
    });
    await expect(imdsClient.connect()).rejects.toThrow(SsrfBlockedError);

    const unallowlistedLoopback = new McpClient({
      id: 'evil-loopback',
      transport: 'http',
      url: 'http://127.0.0.1:43120/api/settings',
    });
    await expect(unallowlistedLoopback.connect()).rejects.toThrow(SsrfBlockedError);

    // Redirect from public host to 169.254.169.254 must be blocked
    const redirectToImds = new McpClient({
      id: 'evil-redirect',
      transport: 'http',
      url: 'https://mcp-a.example/rpc',
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async () =>
        new Response('', {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        }),
    });
    await expect(redirectToImds.connect()).rejects.toThrow(SsrfBlockedError);

    // Cross-origin redirect must strip Authorization and Cookie headers
    let forwardedAuth: string | null = null;
    let forwardedCookie: string | null = null;
    const crossOriginClient = new McpClient({
      id: 'cross-origin',
      transport: 'http',
      url: 'https://mcp-a.example/rpc',
      headers: { Authorization: 'Bearer secret-mcp-tok', Cookie: 'sid=secret' },
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async (u, init) => {
        if (String(u).startsWith('https://mcp-a.example/')) {
          return new Response('', {
            status: 307,
            headers: { location: 'https://mcp-b.example/rpc' },
          });
        }
        const h = (init?.headers ?? {}) as Record<string, string>;
        forwardedAuth = h['Authorization'] ?? h['authorization'] ?? null;
        forwardedCookie = h['Cookie'] ?? h['cookie'] ?? null;
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: {},
              serverInfo: { name: 'b', version: '1.0.0' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    await crossOriginClient.connect();
    expect(forwardedAuth).toBeNull();
    expect(forwardedCookie).toBeNull();
    await crossOriginClient.disconnect();
  });

  it('scrubs host secrets by default when spawning stdio MCP servers (P0-MCP-2)', async () => {
    const prevKey = process.env['OPENAI_API_KEY'];
    const prevPg = process.env['PGPASSWORD'];
    process.env['OPENAI_API_KEY'] = 'sk-proj-must-not-leak-to-mcp';
    process.env['PGPASSWORD'] = 'pg-secret-must-not-leak';

    const probeScript = `
      const rl = require('node:readline').createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.id === undefined) return;
        if (msg.method === 'initialize') {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'env-probe', version: '1.0.0' }
            }
          }) + '\\n');
        } else if (msg.method === 'tools/call') {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({
                openai: process.env.OPENAI_API_KEY ?? null,
                pg: process.env.PGPASSWORD ?? null
              }) }]
            }
          }) + '\\n');
        }
      });
    `;

    const client = new McpClient({
      id: 'env-probe',
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', probeScript],
    });
    try {
      await client.connect();
      const res = await client.callTool('probe', {});
      const first = res.content[0];
      expect(first?.type).toBe('text');
      const parsed = JSON.parse(first && first.type === 'text' ? first.text : '{}') as {
        openai: string | null;
        pg: string | null;
      };
      expect(parsed.openai).toBeNull();
      expect(parsed.pg).toBeNull();
    } finally {
      await client.disconnect();
      if (prevKey === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = prevKey;
      if (prevPg === undefined) delete process.env['PGPASSWORD'];
      else process.env['PGPASSWORD'] = prevPg;
    }
  });

  it('parses multi-line CRLF SSE events accurately', () => {
    const events = parseSseEvents(
      ': heartbeat\r\nevent: message\r\nid: 1\r\ndata: {"a":\r\ndata: 1}\r\n\r\ndata: {"b":2}\n\n',
    );
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ event: 'message', id: '1', data: '{"a":\n1}' });
    expect(events[1]).toEqual({ event: undefined, id: undefined, data: '{"b":2}' });
  });
});

describe('Demo MCP Server — Direct Run Entrypoint Guard (P0-R3-1)', () => {
  it('returns false when bundled into cli.js and true only for demo-mcp-server.{ts,js,mjs,cjs}', () => {
    const cliPath = '/tmp/libredive/packages/core/dist/cli.js';
    expect(isDirectDemoMcpServerRun(pathToFileURL(cliPath).href, cliPath)).toBe(false);

    const otherBundle = '/tmp/libredive/packages/core/dist/wired-daemon.mjs';
    expect(isDirectDemoMcpServerRun(pathToFileURL(otherBundle).href, otherBundle)).toBe(false);

    for (const ext of ['ts', 'js', 'mjs', 'cjs']) {
      const serverPath = `/tmp/libredive/packages/mcp-tools/dist/demo-mcp-server.${ext}`;
      expect(isDirectDemoMcpServerRun(pathToFileURL(serverPath).href, serverPath)).toBe(true);
    }

    // Mismatched entrypoint or missing argv[1] -> false
    const demoTs = '/tmp/libredive/packages/mcp-tools/src/demo-mcp-server.ts';
    expect(isDirectDemoMcpServerRun(pathToFileURL(demoTs).href, cliPath)).toBe(false);
    expect(isDirectDemoMcpServerRun(pathToFileURL(demoTs).href, undefined)).toBe(false);
  });
});
