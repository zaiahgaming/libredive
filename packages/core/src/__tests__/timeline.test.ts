import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCoreDaemon, type SkydiveDaemon } from '../daemon.js';
import { VirtualDesktopDriver } from '../fallback-driver.js';
import { SkydiveOrchestrator } from '../orchestrator.js';
import type { ToolExecutorHook } from '../types.js';

describe('ActionTimeline Ledger, Step-by-Step Undo & SafetyGate-Guarded MCP Tool Hook', () => {
  let daemon: SkydiveDaemon | null = null;

  afterEach(async () => {
    if (daemon) {
      await daemon.stop();
      daemon = null;
    }
  });

  it('records full latency waterfall, provider/model, $0.00 cost, safety verdicts, and exports JSON', async () => {
    const driver = new VirtualDesktopDriver();
    const orchestrator = new SkydiveOrchestrator({
      deps: { driver },
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });

    await orchestrator.executeActionBatch(
      {
        taskTitle: 'Updating sheet',
        actions: [
          { kind: 'click', button: 'left', clicks: 1, x: 400, y: 250, targetDescription: 'Cell B2' },
          { kind: 'type', text: '42', pressEnter: true },
        ],
      },
      'act',
      undefined,
      undefined,
      {
        turnId: 'turn-1',
        taskTitle: 'Updating sheet',
        latencyPrefix: { vadMs: 280, prefillMs: 14, modelMs: 95 },
        estimatedCostUsd: 0,
      },
    );

    const entries = orchestrator.timeline.list();
    expect(entries).toHaveLength(2);
    expect(entries[0]?.latency.vadMs).toBe(280);
    expect(entries[0]?.latency.prefillMs).toBe(14);
    expect(entries[0]?.latency.modelMs).toBe(95);
    expect(entries[0]?.latency.totalMs).toBeGreaterThanOrEqual(389);
    expect(entries[0]?.estimatedCostUsd).toBe(0);
    expect(entries[0]?.safety.verdict).toBe('allow');
    expect(entries[0]?.providerLabel).toBe('llama-cpp-local');

    const exported = JSON.parse(orchestrator.timeline.exportJson()) as {
      version: number;
      summary: { totalSteps: number; executedCount: number; totalCostUsd: number; zeroCostSteps: number };
      entries: unknown[];
    };
    expect(exported.version).toBe(1);
    expect(exported.summary.totalSteps).toBe(2);
    expect(exported.summary.executedCount).toBe(2);
    expect(exported.summary.totalCostUsd).toBe(0);
    expect(exported.summary.zeroCostSteps).toBe(2);
    expect(exported.entries).toHaveLength(2);
  });

  it('supports step-by-step undoLastStep() for both Guide annotations and OS mutation actions', async () => {
    const driver = new VirtualDesktopDriver();
    const hotkeySpy = vi.spyOn(driver, 'hotkey');

    const orchestrator = new SkydiveOrchestrator({
      deps: { driver },
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });

    // Step 1: OS mutation (type)
    await orchestrator.executeActionBatch(
      { actions: [{ kind: 'type', text: 'Hello LibreDive' }] },
      'act',
    );
    // Step 2: Guide callout + arrow
    await orchestrator.executeActionBatch(
      {
        actions: [
          {
            kind: 'guide_callout',
            text: 'Check this field',
            x: 300,
            y: 200,
            arrowTo: { x: 420, y: 260 },
          },
        ],
      },
      'guide',
    );

    expect(orchestrator.getState().annotations).toHaveLength(2); // callout + arrow

    // Undo #1 -> dismisses callout + paired arrow without firing OS hotkey
    const undo1 = await orchestrator.undoLastStep();
    expect(undo1.ok).toBe(true);
    expect(undo1.undoneEntry?.status).toBe('undone');
    expect(undo1.undoneEntry?.action.kind).toBe('guide_callout');
    expect(orchestrator.getState().annotations).toHaveLength(0);
    expect(hotkeySpy).not.toHaveBeenCalled();

    // Undo #2 -> dispatches OS Undo shortcut (Control+z on sandbox/linux) for the type step
    const undo2 = await orchestrator.undoLastStep();
    expect(undo2.ok).toBe(true);
    expect(undo2.undoneEntry?.action.kind).toBe('type');
    expect(hotkeySpy).toHaveBeenCalledWith(['Control', 'z']);

    // Undo #3 -> nothing left to undo
    const undo3 = await orchestrator.undoLastStep();
    expect(undo3.ok).toBe(false);
    expect(orchestrator.timeline.getSummary().undoneCount).toBe(2);
  });

  it('enforces SafetyGate on MCP / Fast-Path ToolExecutorHook calls (Guide lock + destructive shell confirmation)', async () => {
    const execSpy = vi.fn(async (name: string, args: Record<string, unknown>) => ({
      ok: true,
      toolName: name,
      serverId: 'local-shell',
      output: { ran: name, args },
      latencyMs: 3,
    }));

    const toolExecutor: ToolExecutorHook = {
      listServers: () => [
        {
          id: 'local-shell',
          name: 'Sandboxed Shell Fast-Path',
          transport: 'builtin',
          connected: true,
          toolCount: 2,
        },
      ],
      listTools: () => [
        {
          name: 'fs_read_file',
          serverId: 'local-shell',
          serverName: 'Sandboxed Shell Fast-Path',
          description: 'Read a local text file',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
          category: 'filesystem',
          readOnly: true,
          riskLevel: 'low',
        },
        {
          name: 'shell_exec',
          serverId: 'local-shell',
          serverName: 'Sandboxed Shell Fast-Path',
          description: 'Run a shell command',
          inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
          category: 'shell',
          readOnly: false,
          riskLevel: 'medium',
        },
      ],
      callTool: execSpy,
    };

    const orchestrator = new SkydiveOrchestrator({
      deps: { toolExecutor },
      confirmTimeoutMs: 5000,
    });

    // 1. Read-only tool IS allowed in Guide Mode
    const readRes = await orchestrator.callTool(
      'fs_read_file',
      { path: '/tmp/notes.txt' },
      { mode: 'guide' },
    );
    expect(readRes.ok).toBe(true);
    expect(execSpy).toHaveBeenCalledTimes(1);

    // 2. Mutating tool is HARD-BLOCKED in Guide Mode
    const guideBlocked = await orchestrator.callTool(
      'shell_exec',
      { command: 'ls -la' },
      { mode: 'guide' },
    );
    expect(guideBlocked.ok).toBe(false);
    expect(guideBlocked.blockedBySafety).toBe(true);
    expect(guideBlocked.matchedRule).toBe('guide-mode-readonly-lock');
    expect(execSpy).toHaveBeenCalledTimes(1);

    // 3. Destructive shell command (`rm -r -f /important`) pauses for SafetyGate confirmation!
    let pendingId: string | null = null;
    orchestrator.subscribe((msg) => {
      if (msg.type === 'safety_confirm_request') {
        pendingId = msg.request.id;
      }
    });

    const dangerousPromise = orchestrator.callTool(
      'shell_exec',
      { command: 'rm -r -f /important' },
      { mode: 'act' },
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(pendingId).not.toBeNull();
    expect(execSpy).toHaveBeenCalledTimes(1);

    // Deny -> tool MUST NOT execute
    orchestrator.submitSafetyDecision({
      requestId: pendingId!,
      decision: 'deny',
      source: 'click',
    });
    const deniedRes = await dangerousPromise;
    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.blockedBySafety).toBe(true);
    expect(execSpy).toHaveBeenCalledTimes(1);

    // Safe command in Act Mode executes cleanly
    const safeRes = await orchestrator.callTool(
      'shell_exec',
      { command: 'echo hello' },
      { mode: 'act' },
    );
    expect(safeRes.ok).toBe(true);
    expect(execSpy).toHaveBeenCalledTimes(2);
  });

  it('serves GET /api/timeline, POST /api/timeline/undo, GET /api/tools, and POST /api/tools/call over HTTP', async () => {
    const toolExecutor: ToolExecutorHook = {
      listServers: () => [
        {
          id: 'mcp-github',
          name: 'GitHub MCP',
          transport: 'stdio',
          commandOrUrl: 'npx @modelcontextprotocol/server-github',
          connected: true,
          toolCount: 1,
        },
      ],
      listTools: () => [
        {
          name: 'list_issues',
          serverId: 'mcp-github',
          serverName: 'GitHub MCP',
          description: 'List open repository issues',
          inputSchema: { type: 'object' },
          category: 'mcp',
          readOnly: true,
          riskLevel: 'low',
        },
      ],
      callTool: async (name, args) => ({
        ok: true,
        toolName: name,
        serverId: 'mcp-github',
        output: { issues: ['#101'], args },
        latencyMs: 4,
      }),
    };

    daemon = createCoreDaemon({
      port: 0,
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
      deps: { toolExecutor },
    });
    const addr = await daemon.start();
    const authHeaders = { Authorization: `Bearer ${daemon.getAuthToken()}` };

    // Run a demo scenario to populate timeline
    await fetch(`${addr.httpUrl}/api/demo/scenario`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenarioId: 'guide-chart' }),
    });

    // GET /api/timeline & ?export=1
    const tlRes = await fetch(`${addr.httpUrl}/api/timeline`, { headers: authHeaders });
    expect(tlRes.status).toBe(200);
    const tlBody = (await tlRes.json()) as {
      entries: Array<{ status: string }>;
      summary: { totalSteps: number };
    };
    expect(tlBody.summary.totalSteps).toBe(2);

    const exportRes = await fetch(`${addr.httpUrl}/api/timeline?export=1`, { headers: authHeaders });
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as { version: number; entries: unknown[] };
    expect(exported.version).toBe(1);
    expect(exported.entries).toHaveLength(2);

    // POST /api/timeline/undo
    const undoRes = await fetch(`${addr.httpUrl}/api/timeline/undo`, {
      method: 'POST',
      headers: authHeaders,
    });
    expect(undoRes.status).toBe(200);
    const undoBody = (await undoRes.json()) as { ok: boolean; undoneEntry: { status: string } };
    expect(undoBody.ok).toBe(true);
    expect(undoBody.undoneEntry.status).toBe('undone');

    // GET /api/tools
    const toolsRes = await fetch(`${addr.httpUrl}/api/tools`, { headers: authHeaders });
    expect(toolsRes.status).toBe(200);
    const toolsBody = (await toolsRes.json()) as {
      servers: Array<{ id: string }>;
      tools: Array<{ name: string }>;
    };
    expect(toolsBody.servers[0]?.id).toBe('mcp-github');
    expect(toolsBody.tools[0]?.name).toBe('list_issues');

    // POST /api/tools/call
    const callRes = await fetch(`${addr.httpUrl}/api/tools/call`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'list_issues', args: { repo: 'libredive' } }),
    });
    expect(callRes.status).toBe(200);
    const callBody = (await callRes.json()) as { ok: boolean; output: { issues: string[] } };
    expect(callBody.ok).toBe(true);
    expect(callBody.output.issues).toEqual(['#101']);
  });
});
