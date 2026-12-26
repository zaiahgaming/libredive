import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SKYDIVE_SETTINGS,
  type DaemonToClientMessage,
  type ModelAdapter,
  type StreamChunk,
} from '@libredive/shared';
import { createDefaultProviderConfig } from '@libredive/providers';
import {
  NodeCodexCliRunner,
  SkydiveOrchestrator,
  extractTextFromCodexJsonLine,
  sanitizeSettingsForPublic,
} from '../index.js';

describe('LibreDive v1.0.1 core fixes', () => {
  it('emits an emerald green talk bubble (#33C557) for "hello" without clicking the screen', async () => {
    const events: DaemonToClientMessage[] = [];
    const orch = new SkydiveOrchestrator({
      calloutStreamIntervalMs: 0,
      actionDelayScale: 0,
    });
    orch.subscribe((ev) => events.push(ev));

    const res = await orch.submitPrompt('hello');
    expect(res.ok).toBe(true);
    expect(res.actionsExecuted).toBe(1);

    const callout = orch
      .getState()
      .annotations.find((a) => a.kind === 'callout');
    expect(callout).toBeDefined();
    expect(callout?.kind === 'callout' && callout.bgColor).toBe('#33C557');
    expect(callout?.kind === 'callout' && callout.text.toLowerCase()).toContain('hi');

    const clicks = events.filter(
      (e) => e.type === 'action_executed' && e.action.kind === 'click',
    );
    expect(clicks).toHaveLength(0);
    await orch.dispose();
  });

  it('shows an emerald talk bubble for text-only model replies in auto mode (not only guide mode)', async () => {
    const textOnlyPlanner: ModelAdapter = {
      config: createDefaultProviderConfig('gemini', { enabled: true }),
      listModels: async () => [],
      healthCheck: async () => ({ ok: true, latencyMs: 1 }),
      async *streamTurn(): AsyncIterable<StreamChunk> {
        yield { type: 'text_delta', text: 'Hey Zaiah! Ready whenever you are.' };
        yield { type: 'done' };
      },
    };

    const orch = new SkydiveOrchestrator({
      deps: { planner: textOnlyPlanner },
      initialSettings: { controlMode: 'auto' },
      calloutStreamIntervalMs: 0,
      actionDelayScale: 0,
    });

    await orch.submitPrompt('hello', { mode: 'auto' });
    const callout = orch.getState().annotations.find((a) => a.kind === 'callout');
    expect(callout).toBeDefined();
    expect(callout?.kind === 'callout' && callout.bgColor).toBe('#33C557');
    expect(callout?.kind === 'callout' && callout.text).toContain('Hey Zaiah!');
    await orch.dispose();
  });

  it('testSeparateCursor emits visible cursor glide, click ripple, and green talk bubble', async () => {
    const events: DaemonToClientMessage[] = [];
    const orch = new SkydiveOrchestrator({
      calloutStreamIntervalMs: 0,
      actionDelayScale: 0,
    });
    orch.subscribe((ev) => events.push(ev));

    const res = await orch.testSeparateCursor();
    expect(res.ok).toBe(true);
    expect(res.pathPoints).toBe(3);

    const cursorMoves = events.filter((e) => e.type === 'cursor_update' && e.cursor.visible);
    expect(cursorMoves.length).toBeGreaterThanOrEqual(3);
    expect(events.some((e) => e.type === 'click_ripple')).toBe(true);
    expect(
      orch
        .getState()
        .annotations.some((a) => a.kind === 'callout' && a.bgColor === '#33C557'),
    ).toBe(true);
    await orch.dispose();
  });

  it('preserves hasApiKey boolean while stripping raw secret from public settings', () => {
    const secretKey = ['AIza', 'TestKey', '1234567890'].join('');
    const sanitized = sanitizeSettingsForPublic({
      ...DEFAULT_SKYDIVE_SETTINGS,
      providerConfigs: [
        {
          id: 'gemini',
          kind: 'gemini',
          label: 'Google Gemini',
          enabled: true,
          apiKey: secretKey,
        },
      ],
    });
    expect(sanitized.providerConfigs[0]?.apiKey).toBeUndefined();
    expect(sanitized.providerConfigs[0]?.hasApiKey).toBe(true);
    expect(JSON.stringify(sanitized)).not.toContain(secretKey);
  });

  it('parses Codex CLI JSONL events and runs mock codex login status + codex exec cleanly', async () => {
    const parsed = extractTextFromCodexJsonLine(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: 'Hello from local Codex CLI!' },
      }),
    );
    expect(parsed.text).toBe('Hello from local Codex CLI!');

    const tempDir = mkdtempSync(join(tmpdir(), 'libredive-codex-test-'));
    const mockBin = join(tempDir, 'mock-codex');
    writeFileSync(
      mockBin,
      `#!/usr/bin/env bash
if [ "$1" = "login" ] && [ "$2" = "status" ]; then
  echo "Logged in using ChatGPT"
  exit 0
fi
if [ "$1" = "exec" ]; then
  cat >/dev/null
  echo '{"type":"item.completed","item":{"type":"agent_message","text":"Hi from Codex mock!"}}'
  echo '{"type":"turn.completed","usage":{"input_tokens":12,"output_tokens":5}}'
  exit 0
fi
exit 1
`,
      { mode: 0o755 },
    );
    chmodSync(mockBin, 0o755);

    try {
      const runner = new NodeCodexCliRunner({ binaryPath: mockBin });
      const status = await runner.checkStatus();
      expect(status.installed).toBe(true);
      expect(status.authenticated).toBe(true);
      expect(status.authMode).toBe('chatgpt');

      const chunks: StreamChunk[] = [];
      for await (const ch of runner.streamTurn(
        {
          model: 'default',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
        },
        createDefaultProviderConfig('codex-cli'),
      )) {
        chunks.push(ch);
      }
      expect(chunks.some((c) => c.type === 'text_delta' && c.text === 'Hi from Codex mock!')).toBe(
        true,
      );
      expect(chunks.some((c) => c.type === 'done')).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
