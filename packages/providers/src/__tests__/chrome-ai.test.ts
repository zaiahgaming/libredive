import { describe, expect, it, vi } from 'vitest';
import {
  ChromeBuiltInAiAdapter,
  probeChromeAiAvailability,
  type ChromeLanguageModelCreateOptions,
  type ChromeLanguageModelPromptOptions,
  type ChromeLanguageModelStatic,
} from '../adapters/chrome-ai.js';
import type { StreamChunk } from '@libredive/shared';

async function collect(iter: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of iter) out.push(chunk);
  return out;
}

describe('Chrome Built-in AI (Gemini Nano / Prompt API)', () => {
  it('gracefully reports unavailable when LanguageModel global is missing', async () => {
    const probe = await probeChromeAiAvailability({ languageModel: null });
    expect(probe.apiPresent).toBe(false);
    expect(probe.status).toBe('unavailable');
    expect(probe.supportsImage).toBe(false);
    expect(probe.supportsAudio).toBe(false);

    const adapter = new ChromeBuiltInAiAdapter({}, { languageModel: null });
    const health = await adapter.healthCheck();
    expect(health.ok).toBe(false);
    expect(health.error).toContain('LanguageModel');

    const chunks = await collect(
      adapter.streamTurn({
        model: 'gemini-nano',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      }),
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.type).toBe('error');
    expect(chunks[0]?.error?.code).toBe('CHROME_AI_UNAVAILABLE');
  });

  it('probes text, image, and audio availability independently', async () => {
    const mockLm: ChromeLanguageModelStatic = {
      async availability(opts) {
        const types = (opts?.expectedInputs ?? []).map((i) => i.type);
        if (types.includes('audio')) return 'unavailable';
        if (types.includes('image')) return 'available';
        return 'available';
      },
      async create() {
        throw new Error('unused');
      },
    };

    const probe = await probeChromeAiAvailability({ languageModel: mockLm });
    expect(probe.apiPresent).toBe(true);
    expect(probe.status).toBe('available');
    expect(probe.supportsImage).toBe(true);
    expect(probe.supportsAudio).toBe(false);
  });

  it('streams text deltas, handles cumulative chunks, monitors downloads, and destroys session', async () => {
    const destroy = vi.fn();
    const progressValues: number[] = [];
    let capturedCreateOpts: ChromeLanguageModelCreateOptions | undefined;

    const mockLm: ChromeLanguageModelStatic = {
      async availability() {
        return 'downloadable';
      },
      async create(opts) {
        capturedCreateOpts = opts;
        opts?.monitor?.({
          addEventListener(_type, listener) {
            listener({ loaded: 0.45 });
            listener({ loaded: 1 });
          },
        });
        return {
          async prompt() {
            return 'Hello from Nano!';
          },
          promptStreaming() {
            return (async function* () {
              // Simulate legacy cumulative streaming chunks to verify delta deduplication.
              yield 'Hello ';
              yield 'Hello from ';
              yield 'Hello from Nano!';
            })();
          },
          destroy,
        };
      },
    };

    const adapter = new ChromeBuiltInAiAdapter(
      {},
      {
        languageModel: mockLm,
        onDownloadProgress: (p) => progressValues.push(p),
      },
    );

    const chunks = await collect(
      adapter.streamTurn({
        model: 'gemini-nano',
        messages: [
          { role: 'system', content: [{ type: 'text', text: 'Be brief.' }] },
          { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        ],
      }),
    );

    const text = chunks
      .filter((c) => c.type === 'text_delta')
      .map((c) => c.text)
      .join('');
    expect(text).toBe('Hello from Nano!');
    expect(chunks.at(-1)?.type).toBe('done');
    expect(progressValues).toEqual([0.45, 1]);
    expect(capturedCreateOpts?.initialPrompts?.[0]).toEqual({
      role: 'system',
      content: 'Be brief.',
    });
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('passes JSON-schema responseConstraint and extracts structured tool calls', async () => {
    const destroy = vi.fn();
    let capturedPromptOpts: ChromeLanguageModelPromptOptions | undefined;

    const mockLm: ChromeLanguageModelStatic = {
      async availability() {
        return 'available';
      },
      async create() {
        return {
          async prompt(_input, opts) {
            capturedPromptOpts = opts;
            return JSON.stringify({
              text: 'Opening Settings.',
              toolCall: { name: 'open_settings', argumentsJson: '{"tab":"providers"}' },
            });
          },
          destroy,
        };
      },
    };

    const adapter = new ChromeBuiltInAiAdapter({}, { languageModel: mockLm });
    const chunks = await collect(
      adapter.streamTurn({
        model: 'gemini-nano',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'open settings' }] }],
        tools: [
          {
            name: 'open_settings',
            description: 'Open Settings dialog',
            parameters: { type: 'object', properties: { tab: { type: 'string' } } },
          },
        ],
      }),
    );

    expect(capturedPromptOpts?.responseConstraint).toBeDefined();
    expect(chunks.find((c) => c.type === 'text_delta')?.text).toBe('Opening Settings.');
    const tc = chunks.find((c) => c.type === 'tool_call')?.toolCall;
    expect(tc?.name).toBe('open_settings');
    expect(tc?.arguments).toEqual({ tab: 'providers' });
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('maps NotAllowedError to a clear user-gesture message and still destroys nothing', async () => {
    const mockLm: ChromeLanguageModelStatic = {
      async availability() {
        return 'downloadable';
      },
      async create() {
        const err = new Error('User activation required');
        err.name = 'NotAllowedError';
        throw err;
      },
    };

    const adapter = new ChromeBuiltInAiAdapter({}, { languageModel: mockLm });
    const chunks = await collect(
      adapter.streamTurn({
        model: 'gemini-nano',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      }),
    );
    expect(chunks[0]?.type).toBe('error');
    expect(chunks[0]?.error?.code).toBe('CHROME_AI_USER_GESTURE_REQUIRED');
    expect(chunks[0]?.error?.message).toContain('direct user click');
  });
});
