import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StreamChunk } from '@libredive/shared';
import {
  DemoMockAdapter,
  GeminiAdapter,
  UnifiedProviderRouter,
  createDefaultProviderConfig,
} from '../index.js';

describe('LibreDive v1.0.1 provider fixes (Gemini + DemoMock + disableDemoFallback)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('DemoMockAdapter replies to "hello" with a green talk bubble instead of clicking center-screen', async () => {
    const mock = new DemoMockAdapter();
    const chunks: StreamChunk[] = [];
    for await (const ch of mock.streamTurn({
      model: 'libredive-demo-omni',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      screenContext: { width: 1440, height: 900, screenshotWidth: 1440, screenshotHeight: 900 },
    })) {
      chunks.push(ch);
    }
    const actions = chunks.filter((c) => c.type === 'computer_action').map((c) => c.action);
    expect(actions).toHaveLength(1);
    expect(actions[0]?.kind).toBe('guide_callout');
    expect(actions[0]?.kind === 'guide_callout' && actions[0].bgColor).toBe('#33C557');
  });

  it('GeminiAdapter falls back from /interactions HTTP 400 to :streamGenerateContent and strips additionalProperties', async () => {
    const seenUrls: string[] = [];
    let seenToolsBody = '';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.includes('/interactions')) {
          return new Response(
            JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'Bad interactions body' } }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          );
        }
        seenToolsBody = String(init?.body ?? '');
        const sse =
          'data: ' +
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Hello from Gemini!' }] } }],
          }) +
          '\n\n';
        return new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }),
    );

    const adapter = new GeminiAdapter({ apiKey: ['AIza', 'Fake', 'Key123'].join('') });
    const chunks: StreamChunk[] = [];
    for await (const ch of adapter.streamTurn({
      model: 'gemini-3.8-flash',
      enableNativeComputerUse: true,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      tools: [
        {
          name: 'test_tool',
          description: 'Test',
          parameters: {
            type: 'object',
            additionalProperties: false,
            $schema: 'http://json-schema.org/draft-07/schema#',
            properties: {
              text: { type: 'string', default: 'hi' },
            },
          },
        },
      ],
    })) {
      chunks.push(ch);
    }

    expect(seenUrls.some((u) => u.includes('/interactions'))).toBe(true);
    expect(seenUrls.some((u) => u.includes(':streamGenerateContent'))).toBe(true);
    expect(seenToolsBody).not.toContain('additionalProperties');
    expect(seenToolsBody).not.toContain('$schema');
    expect(chunks.some((c) => c.type === 'text_delta' && c.text === 'Hello from Gemini!')).toBe(
      true,
    );
  });

  it('router surfaces real Gemini HTTP error when disableDemoFallback: true', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'API key not valid.' } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );

    const router = new UnifiedProviderRouter({
      enableDemoFallback: true,
      providers: [createDefaultProviderConfig('gemini', { apiKey: 'bad-key', enabled: true })],
    });
    const chunks: StreamChunk[] = [];
    for await (const ch of router.streamPlannerTurn({
      providerId: 'gemini',
      model: 'gemini-3.8-flash',
      disableDemoFallback: true,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    })) {
      chunks.push(ch);
    }

    const err = chunks.find((c) => c.type === 'error');
    expect(err).toBeDefined();
    expect(err?.error?.message).toContain('API key not valid.');
  });
});
