import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgyAcpAdapter, createDefaultProviderConfig } from '@libredive/providers';
import { buildAgyAcpPromptBlocks, NodeAgyAcpRunner } from '../agy-acp-runner.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
});

function createMockAgyBinary(): string {
  const dir = mkdtempSync(join(tmpdir(), 'libredive-agy-mock-'));
  tempDirs.push(dir);
  const binPath = join(dir, 'mock-agy');
  const script = `#!/usr/bin/env node
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let currentModel = 'gemini-4-neon-high';

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { promptCapabilities: { image: true, audio: true } },
        agentInfo: { name: 'Mock Antigravity ACP', version: '1.6.4' },
      },
    });
    return;
  }

  if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'sess-mock-1',
        models: {
          currentModelId: currentModel,
          availableModels: [
            { modelId: 'gemini-4-hydrogen-low', name: 'Gemini Hydrogen (Low)' },
            { modelId: 'gemini-4-neon-high', name: 'Gemini Neon (High)' },
          ],
        },
      },
    });
    return;
  }

  if (msg.method === 'session/set_model') {
    currentModel = msg.params?.modelId || currentModel;
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }

  if (msg.method === 'session/prompt') {
    const blocks = msg.params?.prompt || [];
    const hasImage = blocks.some((b) => b.type === 'image');
    const sid = msg.params?.sessionId || 'sess-mock-1';

    // Verify client cancels server tool permission requests
    send({
      jsonrpc: '2.0',
      id: 'perm-1',
      method: 'session/request_permission',
      params: { sessionId: sid, toolCall: { title: 'run_command' } },
    });

    const reply = hasImage
      ? 'Seen screenshot on ' + currentModel + '.\\n\`\`\`json\\n{"actions":[{"kind":"click","x":420,"y":280}],"speak":"Clicked."}\\n\`\`\`'
      : 'Hello from ' + currentModel;

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: reply },
        },
      },
    });
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { stopReason: 'end_turn' },
    });
  }
});
`;
  writeFileSync(binPath, script, 'utf8');
  chmodSync(binPath, 0o755);
  return binPath;
}

describe('NodeAgyAcpRunner & AgyAcpAdapter', () => {
  it('builds native ACP image + text content blocks and keeps last 2 screenshots', () => {
    const blocks = buildAgyAcpPromptBlocks(
      [
        {
          role: 'user',
          content: [
            { type: 'image', mimeType: 'image/png', base64: 'AAA', width: 640, height: 480 },
            { type: 'image', mimeType: 'image/png', base64: 'BBB', width: 640, height: 480 },
            { type: 'image', mimeType: 'image/png', base64: 'CCC', width: 640, height: 480 },
            { type: 'text', text: 'Click the button' },
          ],
        },
      ],
      true,
    );

    const images = blocks.filter((b) => b.type === 'image');
    expect(images).toHaveLength(2);
    expect(images[0]).toEqual({ type: 'image', data: 'BBB', mimeType: 'image/png' });
    expect(images[1]).toEqual({ type: 'image', data: 'CCC', mimeType: 'image/png' });
    const textBlock = blocks.find((b) => b.type === 'text');
    expect(textBlock?.type === 'text' && textBlock.text).toContain('LIBREDIVE GUI BRIDGE');
  });

  it('connects over stdio JSON-RPC, switches model, streams text, and parses GUI actions', async () => {
    const mockBin = createMockAgyBinary();
    const runner = new NodeAgyAcpRunner({ binaryPath: mockBin });
    const adapter = new AgyAcpAdapter(createDefaultProviderConfig('agy-acp'), runner);

    try {
      const health = await adapter.healthCheck();
      expect(health.ok).toBe(true);

      const chunks = [];
      for await (const chunk of adapter.streamTurn({
        model: 'gemini-4-hydrogen-low',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', mimeType: 'image/png', base64: 'iVBORw0KGgo=', width: 640, height: 480 },
              { type: 'text', text: 'Click the target' },
            ],
          },
        ],
        tools: [{ name: 'computer_act', description: 'act', parameters: {} }],
      })) {
        chunks.push(chunk);
      }

      const text = chunks
        .filter((c) => c.type === 'text_delta')
        .map((c) => c.text)
        .join('');
      expect(text).toContain('Seen screenshot on gemini-4-hydrogen-low');

      const actions = chunks.filter((c) => c.type === 'computer_action');
      expect(actions).toHaveLength(1);
      expect(actions[0]?.type === 'computer_action' && actions[0].action).toMatchObject({
        kind: 'click',
        x: 420,
        y: 280,
      });
      expect(chunks.some((c) => c.type === 'done')).toBe(true);
    } finally {
      await runner.dispose();
    }
  });
});
