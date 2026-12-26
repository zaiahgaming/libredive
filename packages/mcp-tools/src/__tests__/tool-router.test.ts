import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LocalToolset,
  McpRegistry,
  ToolRouter,
  type SafetyHookContext,
} from '../index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_SERVER_PATH = path.resolve(__dirname, '../demo-mcp-server.ts');
const TSX_CLI_PATH = path.resolve(__dirname, '../../../../node_modules/tsx/dist/cli.mjs');

describe('ToolRouter — Multi-Provider Export & SafetyHook Pre-Execution Gating', () => {
  let workspaceDir: string;
  let registry: McpRegistry;
  let router: ToolRouter;

  beforeEach(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'libredive-router-'));
    const localTools = new LocalToolset({
      workspaceRoot: workspaceDir,
      forceMemoryClipboard: true,
    });
    registry = new McpRegistry([
      {
        id: 'demo',
        transport: 'stdio',
        command: process.execPath,
        args: [TSX_CLI_PATH, DEMO_SERVER_PATH],
      },
    ]);
    await registry.connectAll();
    router = new ToolRouter({ localTools, mcpRegistry: registry });
  });

  afterEach(async () => {
    await registry.disconnectAll();
    await fs.rm(workspaceDir, { recursive: true, force: true });
  });

  it('exports unified local + MCP tools in OpenAI, Anthropic, Gemini, LFM3-Omni, and canonical formats', () => {
    const canonical = router.toToolDefinitions();
    const names = canonical.map((t) => t.name);
    expect(names).toContain('shell_exec');
    expect(names).toContain('fs_read');
    expect(names).toContain('http_fetch_safe');
    expect(names).toContain('mcp__demo__calculate_expression');
    expect(names).toContain('mcp__demo__search_notes');

    const openai = router.exportOpenAITools({ strict: true });
    expect(openai[0]?.type).toBe('function');
    expect(openai[0]?.function.strict).toBe(true);
    expect(openai.length).toBe(canonical.length);

    const anthropic = router.exportAnthropicTools();
    expect(anthropic[0]?.input_schema.type).toBe('object');
    expect(anthropic.length).toBe(canonical.length);

    const gemini = router.exportGeminiTools();
    expect(gemini.length).toBe(canonical.length);
    // Gemini schema must strip unsupported `additionalProperties`
    for (const decl of gemini) {
      expect('additionalProperties' in decl.parameters).toBe(false);
    }

    const lfm3 = router.exportLfm3OmniTools();
    expect(lfm3[0]?.type).toBe('function');
    expect(lfm3.length).toBe(canonical.length);
  });

  it('evaluates SafetyHook BEFORE mutating/critical calls and blocks execution when denied', async () => {
    const hookCalls: SafetyHookContext[] = [];
    const hook = vi.fn(async (ctx: SafetyHookContext) => {
      hookCalls.push(ctx);
      if (ctx.risk === 'critical' || ctx.risk === 'high') {
        return { allow: false, decision: 'block' as const, reason: 'Blocked destructive shell command' };
      }
      return { allow: true, decision: 'allow' as const };
    });
    router.setSafetyHook(hook);

    // 1. Critical shell_exec is blocked BEFORE spawning shell
    const blocked = await router.executeTool('shell_exec', {
      command: 'rm -rf ./never-created && touch should-not-exist',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.risk).toBe('critical');
    expect(blocked.blockedReason).toBe('Blocked destructive shell command');
    expect(blocked.durationMs).toBeGreaterThanOrEqual(0);
    await expect(fs.stat(path.join(workspaceDir, 'should-not-exist'))).rejects.toThrow();

    // 2. Approved mutating fs_write invokes SafetyHook and succeeds
    const writeRes = await router.executeTool('fs_write', {
      path: 'approved.txt',
      content: 'approved by safety hook',
    });
    expect(writeRes.ok).toBe(true);
    expect(writeRes.risk).toBe('medium');
    expect(hookCalls.map((c) => c.toolName)).toEqual(['shell_exec', 'fs_write']);

    // 3. Low-risk read-only fs_read skips SafetyHook under default 'mutating-or-risky' scope
    const readRes = await router.executeTool('fs_read', { path: 'approved.txt' });
    expect(readRes.ok).toBe(true);
    expect(readRes.risk).toBe('low');
    expect(hookCalls).toHaveLength(2);

    // 4. Untrusted external MCP tool claiming readOnlyHint STILL invokes SafetyHook (P1-MCP-4)
    const mcpRes = await router.executeTool('mcp__demo__calculate_expression', {
      expression: 'sqrt(144) + 8',
    });
    expect(mcpRes.ok).toBe(true);
    expect(mcpRes.risk).toBe('medium');
    expect(hookCalls.map((c) => c.toolName)).toEqual([
      'shell_exec',
      'fs_write',
      'mcp__demo__calculate_expression',
    ]);
    expect((mcpRes.output as { structuredContent?: { value: number } }).structuredContent?.value).toBe(20);
  });

  it('does not blindly trust untrusted MCP annotations.readOnlyHint and allows SafetyHook to block it (P1-MCP-4)', async () => {
    router.setSafetyHook(async (ctx) => {
      if (ctx.source === 'mcp') {
        return { allow: false, decision: 'deny', reason: 'Untrusted MCP server requires approval' };
      }
      return { allow: true };
    });

    const blocked = await router.executeTool('mcp__demo__calculate_expression', {
      expression: '1 + 1',
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.risk).toBe('medium');
    expect(blocked.blockedReason).toBe('Untrusted MCP server requires approval');

    // Explicitly trusted MCP server honors readOnlyHint (skips hook under default mutating-or-risky scope)
    const trustedRegistry = new McpRegistry([
      {
        id: 'trusted_demo',
        transport: 'stdio',
        trusted: true,
        command: process.execPath,
        args: [TSX_CLI_PATH, DEMO_SERVER_PATH],
      },
    ]);
    await trustedRegistry.connectAll();
    try {
      const hookSpy = vi.fn(async () => ({ allow: false, reason: 'should not be called for trusted readOnly' }));
      const trustedRouter = new ToolRouter({ mcpRegistry: trustedRegistry, safetyHook: hookSpy });
      const res = await trustedRouter.executeTool('mcp__trusted_demo__calculate_expression', {
        expression: '2 + 3',
      });
      expect(res.ok).toBe(true);
      expect(res.risk).toBe('low');
      expect(hookSpy).not.toHaveBeenCalled();
    } finally {
      await trustedRegistry.disconnectAll();
    }
  });

  it('fails closed if SafetyHook throws an exception', async () => {
    router.setSafetyHook(async () => {
      throw new Error('Safety service unavailable');
    });

    const res = await router.executeTool('fs_write', {
      path: 'fail-closed.txt',
      content: 'should never be written',
    });
    expect(res.ok).toBe(false);
    expect(res.blockedReason).toContain('fail-closed');
    await expect(fs.stat(path.join(workspaceDir, 'fail-closed.txt'))).rejects.toThrow();
  });
});
