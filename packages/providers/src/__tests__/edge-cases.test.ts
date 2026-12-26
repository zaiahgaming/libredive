import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModelAdapter, StreamChunk } from '@libredive/shared';
import {
  ALL_PROVIDER_KINDS,
  AnthropicAdapter,
  GeminiAdapter,
  GeminiLiveRealtimeAdapter,
  GrounderCascade,
  OpenAICompatAdapter,
  PROVIDER_CATALOG,
  ProviderCircuitBreaker,
  UnifiedProviderRouter,
  VisualGrounderAdapter,
  createDefaultProviderConfig,
  createModelAdapter,
  formatRetryAfterTag,
  parseRetryAfterMs,
  parseVisualCoordinates,
  redactSecrets,
} from '../index.js';

async function collect(iter: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of iter) out.push(chunk);
  return out;
}

/**
 * Writes a UTF-8 string in deliberately misaligned 1-to-3 byte chunks so multi-byte
 * emoji (4-byte) and CJK (3-byte) codepoints are split mid-character across TCP frames.
 */
async function writeMisalignedUtf8(res: http.ServerResponse, text: string): Promise<void> {
  const buf = Buffer.from(text, 'utf8');
  let offset = 0;
  let step = 0;
  while (offset < buf.length) {
    const chunkLen = (step % 3) + 1; // 1, 2, 3 byte chunks -> splits every multi-byte char!
    res.write(buf.subarray(offset, Math.min(buf.length, offset + chunkLen)));
    offset += chunkLen;
    step++;
    if (step % 25 === 0) {
      await new Promise((r) => setTimeout(r, 1));
    }
  }
  res.end();
}

describe('Wave 16 Edge-Case Hardening — UTF-8 SSE Splits, HTTP-Date Retry-After, Coord Clamping & Zero Secret Leakage', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = req.url ?? '/';
      req.resume();
      req.on('end', () => {
        // 1. Multi-byte UTF-8 + split tool-call SSE: OpenAI-compat
        if (url === '/utf8-openai/chat/completions') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          const payload =
            `data: ${JSON.stringify({ choices: [{ delta: { content: 'Launching 🚀 日本語 ' } }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [{ delta: { content: 'editor ✨' } }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'tc_utf8', function: { name: 'desktop_', arguments: '{"text":"' } }] } }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'type', arguments: '東京🎉' } }] } }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '","press_enter":true}' } }] } }] })}\n\n` +
            'data: [DONE]\n\n';
          void writeMisalignedUtf8(res, payload);
          return;
        }

        // 2. Multi-byte UTF-8 + split input_json_delta SSE: Anthropic
        if (url === '/utf8-anthropic/messages') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          const payload =
            `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Styling 🎨 桜' } })}\n\n` +
            `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_u1', name: 'type', toolset_name: 'computer', input: {} } })}\n\n` +
            `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"text":"こんにちは' } })}\n\n` +
            `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '🌍"}' } })}\n\n` +
            `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}\n\n`;
          void writeMisalignedUtf8(res, payload);
          return;
        }

        // 3. Multi-byte UTF-8 SSE: Gemini REST
        if (url.includes('/utf8-gemini/models/')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          const payload =
            `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Gemini ✨東京 ' }] } }] })}\n\n` +
            `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ready 🚀' }] } }] })}\n\n`;
          void writeMisalignedUtf8(res, payload);
          return;
        }

        // 4. Multi-byte UTF-8 + split tool-call-start/delta SSE: Cohere v2
        if (url === '/utf8-cohere/chat') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          const payload =
            `data: ${JSON.stringify({ type: 'content-delta', delta: { message: { content: { text: 'Cohere 🔥確認' } } } })}\n\n` +
            `data: ${JSON.stringify({ type: 'tool-call-start', index: 0, delta: { message: { tool_calls: { id: 'coh_1', function: { name: 'desktop_type', arguments: '{"text":"' } } } } })}\n\n` +
            `data: ${JSON.stringify({ type: 'tool-call-delta', index: 0, delta: { message: { tool_calls: { function: { arguments: '完了✅"}' } } } } })}\n\n`;
          void writeMisalignedUtf8(res, payload);
          return;
        }

        // 5. HTTP 429 with RFC 7231 HTTP-date Retry-After
        if (url === '/retry-date/chat/completions') {
          res.writeHead(429, {
            'Content-Type': 'application/json',
            'Retry-After': 'Sat, 26 Dec 2026 09:01:30 GMT',
          });
          res.end(JSON.stringify({ error: { message: 'Quota exceeded until HTTP-date' } }));
          return;
        }
        if (url === '/retry-fallback/chat/completions') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Fallback succeeded' } }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        // 6. Secret-echoing 401 server (adversarially echoes ALL auth headers back in error body!)
        if (url.startsWith('/leak-test/')) {
          const auth = String(req.headers.authorization ?? '');
          const xApi = String(req.headers['x-api-key'] ?? '');
          const xGoog = String(req.headers['x-goog-api-key'] ?? '');
          const apiKey = String(req.headers['api-key'] ?? '');
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                message: `Auth failed! authorization=${auth} x-api-key=${xApi} x-goog-api-key=${xGoog} api-key=${apiKey}`,
              },
            }),
          );
          return;
        }

        res.writeHead(404);
        res.end('not found');
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('decodes misaligned multi-byte UTF-8 SSE chunks & split JSON tool deltas cleanly across OpenAI, Anthropic, Gemini & Cohere v2', async () => {
    // 1. OpenAI-compat
    const openai = new OpenAICompatAdapter(
      createDefaultProviderConfig('groq', { baseUrl: `${baseUrl}/utf8-openai`, apiKey: 'gsk_validkey123' }),
    );
    const oaChunks = await collect(
      openai.streamTurn({
        model: 'qwen/qwen3.8-27b',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Go' }] }],
      }),
    );
    expect(oaChunks.filter((c) => c.type === 'text_delta').map((c) => c.text).join('')).toBe(
      'Launching 🚀 日本語 editor ✨',
    );
    expect(oaChunks.find((c) => c.type === 'computer_action')?.action).toMatchObject({
      kind: 'type',
      text: '東京🎉',
      pressEnter: true,
    });

    // 2. Anthropic
    const anthropic = new AnthropicAdapter({
      baseUrl: `${baseUrl}/utf8-anthropic`,
      apiKey: 'sk-ant-validkey123',
    });
    const antChunks = await collect(
      anthropic.streamTurn({
        model: 'claude-sonnet-5-6',
        enableNativeComputerUse: true,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Type' }] }],
      }),
    );
    expect(antChunks.filter((c) => c.type === 'text_delta').map((c) => c.text).join('')).toBe(
      'Styling 🎨 桜',
    );
    expect(antChunks.find((c) => c.type === 'computer_action')?.action).toMatchObject({
      kind: 'type',
      text: 'こんにちは🌍',
    });

    // 3. Gemini REST SSE
    const gemini = new GeminiAdapter({
      baseUrl: `${baseUrl}/utf8-gemini`,
      apiKey: 'AIzaSyValidKey123456',
    });
    const gemChunks = await collect(
      gemini.streamTurn({
        model: 'gemini-3.8-flash',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      }),
    );
    expect(gemChunks.filter((c) => c.type === 'text_delta').map((c) => c.text).join('')).toBe(
      'Gemini ✨東京 ready 🚀',
    );

    // 4. Cohere v2 SSE (content-delta + split tool-call-start/delta)
    const cohere = new OpenAICompatAdapter(
      createDefaultProviderConfig('cohere', { baseUrl: `${baseUrl}/utf8-cohere`, apiKey: 'co_validkey123' }),
    );
    const cohChunks = await collect(
      cohere.streamTurn({
        model: 'command-a-vision-07-2025',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Confirm' }] }],
      }),
    );
    expect(cohChunks.filter((c) => c.type === 'text_delta').map((c) => c.text).join('')).toBe(
      'Cohere 🔥確認',
    );
    expect(cohChunks.find((c) => c.type === 'computer_action')?.action).toMatchObject({
      kind: 'type',
      text: '完了✅',
    });
  });

  it('parses BOTH integer seconds and RFC 7231 HTTP-date Retry-After headers in UnifiedProviderRouter', async () => {
    const nowMs = Date.parse('Sat, 26 Dec 2026 09:00:00 GMT');

    expect(formatRetryAfterTag('45')).toBe(' (Retry-After: 45s)');
    expect(formatRetryAfterTag('Sat, 26 Dec 2026 09:01:30 GMT')).toBe(
      ' (Retry-After: Sat, 26 Dec 2026 09:01:30 GMT)',
    );

    expect(parseRetryAfterMs('45', nowMs)).toBe(45_000);
    expect(parseRetryAfterMs('HTTP 429 (Retry-After: 30s): busy', nowMs)).toBe(30_000);
    expect(parseRetryAfterMs('Sat, 26 Dec 2026 09:01:30 GMT', nowMs)).toBe(90_000);
    expect(
      parseRetryAfterMs('HTTP 429 (Retry-After: Sat, 26 Dec 2026 09:01:30 GMT): busy', nowMs),
    ).toBe(90_000);

    // End-to-end UnifiedProviderRouter failover with real HTTP-date Retry-After header
    const breaker = new ProviderCircuitBreaker({ now: () => nowMs });
    const router = new UnifiedProviderRouter({
      initialPreset: 'openrouter-free',
      circuitBreaker: breaker,
      enableDemoFallback: false,
      adapters: {
        openrouter: new OpenAICompatAdapter(
          createDefaultProviderConfig('openrouter', {
            baseUrl: `${baseUrl}/retry-date`,
            apiKey: 'or_validkey123',
          }),
        ),
        groq: new OpenAICompatAdapter(
          createDefaultProviderConfig('groq', {
            baseUrl: `${baseUrl}/retry-fallback`,
            apiKey: 'gsk_validkey123',
          }),
        ),
      },
    });
    router.switchRoleB('openrouter', 'google/gemma-4-31b-it:free', {
      fallbacks: [{ providerId: 'groq', model: 'qwen/qwen3.8-27b' }],
    });

    const chunks = await collect(
      router.streamPlannerTurn({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Run' }] }],
      }),
    );
    expect(chunks.some((c) => c.text?.includes('Fallback succeeded'))).toBe(true);
    const orState = breaker.getState('openrouter', 'google/gemma-4-31b-it:free');
    expect(orState.state).toBe('OPEN');
    expect(orState.cooldownUntilMs).toBe(nowMs + 90_000);
  });

  it('rejects NaN/Infinity and clamps out-of-range coordinates across GrounderCascade and VisualGrounderAdapter', async () => {
    const cascade = new GrounderCascade();
    const screen = { width: 1280, height: 720, dpiScale: 1 };
    const screenshot = { base64: 'ZmFrZQ==', width: 1280, height: 720 };

    // 1. NaN / Infinity rawCoords MUST be rejected cleanly (never emit NaN coordinates!)
    await expect(
      cascade.ground({
        targetDescription: 'Missing target',
        rawCoords: { x: Number.NaN, y: 500, space: 'normalized-1000' },
        screenshot,
        logicalScreen: screen,
        a11yElements: [],
      }),
    ).rejects.toThrow(/no finite rawCoords/i);

    await expect(
      cascade.ground({
        targetDescription: 'Missing target',
        rawCoords: { x: Number.POSITIVE_INFINITY, y: Number.NEGATIVE_INFINITY, space: 'screenshot-pixels' },
        screenshot,
        logicalScreen: screen,
        a11yElements: [],
      }),
    ).rejects.toThrow(/no finite rawCoords/i);

    // 2. Out-of-range normalized-1000 coords (-250, 1500) clamp strictly to [0, 1279] x [0, 719]
    const clampedCua = await cascade.ground({
      targetDescription: 'Edge target',
      rawCoords: { x: -250, y: 1500, space: 'normalized-1000' },
      screenshot,
      logicalScreen: screen,
      a11yElements: [],
    });
    expect(clampedCua.x).toBe(0);
    expect(clampedCua.y).toBe(719);

    // 3. Off-screen A11y element bounds clamp cleanly into screen bounds
    const clampedA11y = await cascade.ground({
      targetDescription: 'Offscreen button',
      elementId: 9,
      screenshot,
      logicalScreen: screen,
      a11yElements: [
        {
          id: 9,
          role: 'button',
          name: 'Offscreen button',
          bounds: { x: -50, y: 2000, width: 20, height: 20 },
          enabled: true,
        },
      ],
    });
    expect(clampedA11y.x).toBe(0);
    expect(clampedA11y.y).toBe(719);

    // 4. VisualGrounderAdapter clamps out-of-bounds [0..1000] VLM predictions cleanly
    const outOfRangeVlm: ModelAdapter = {
      config: createDefaultProviderConfig('llama-cpp'),
      listModels: async () => [],
      healthCheck: async () => ({ ok: true, latencyMs: 1 }),
      async *streamTurn() {
        yield { type: 'text_delta', text: '{"x": 1450, "y": -80, "confidence": 0.9}' };
        yield { type: 'done' };
      },
    };
    const vg = new VisualGrounderAdapter({
      adapter: outOfRangeVlm,
      model: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0',
      enableRoiZoomRefinement: false,
    });
    const vgRes = await vg.ground({
      targetDescription: 'Corner icon',
      screenshot,
      logicalScreen: screen,
      a11yElements: [],
    });
    expect(vgRes.x).toBe(1279);
    expect(vgRes.y).toBe(0);

    // 5. parseVisualCoordinates rejects non-finite garbage
    expect(parseVisualCoordinates('{"x": null, "y": 500}')).toBeNull();
    expect(parseVisualCoordinates('Click(NaN, 500)')).toBeNull();
  });

  it('guarantees ZERO API key / Bearer / x-api-key / ?key= leakage across all 29 providers on errors', async () => {
    // Direct redaction unit checks
    const sampleLeak =
      'Failed wss://example.com/live?key=AIzaSySecretCanary123456 with Bearer eyJsecret.jwt.token, x-api-key: sk-ant-SuperSecret999999, sk-proj-OpenAISecret888888';
    const cleaned = redactSecrets(sampleLeak, ['AIzaSySecretCanary123456', 'sk-ant-SuperSecret999999']);
    expect(cleaned).not.toContain('AIzaSySecretCanary123456');
    expect(cleaned).not.toContain('eyJsecret.jwt.token');
    expect(cleaned).not.toContain('sk-ant-SuperSecret999999');
    expect(cleaned).not.toContain('sk-proj-OpenAISecret888888');

    // Test every single HTTP provider adapter against the adversarial secret-echoing 401 server!
    for (const kind of ALL_PROVIDER_KINDS) {
      if (kind === 'webgpu-browser') continue;
      const secret = `sk-canary-secret-${kind}-987654321`;
      const cfg = createDefaultProviderConfig(kind, {
        baseUrl: `${baseUrl}/leak-test/${kind}`,
        apiKey: secret,
        region: kind === 'aws-bedrock' || kind === 'google-vertex' ? 'us-east-1' : undefined,
        projectId: kind === 'google-vertex' ? 'proj-1' : undefined,
      });
      const adapter = createModelAdapter(cfg);
      const chunks = await collect(
        adapter.streamTurn({
          model: PROVIDER_CATALOG[kind].defaultModels[0]?.id ?? 'test-model',
          enableNativeComputerUse: kind === 'anthropic' || kind === 'gemini' || kind === 'openai',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Trigger 401' }] }],
        }),
      );
      const serialized = JSON.stringify(chunks);
      expect(serialized, `Secret leaked for provider ${kind}!`).not.toContain(secret);
    }

    // Verify GeminiLiveRealtimeAdapter never leaks ?key= when WS connection fails!
    const wsSecret = 'AIzaSyLiveWsCanarySecret999999';
    const gemLive = new GeminiLiveRealtimeAdapter({
      wsUrl: 'ws://127.0.0.1:1/BidiGenerateContent',
      apiKey: wsSecret,
      timeoutMs: 500,
    });
    let thrownMsg = '';
    try {
      await gemLive.connect({ model: 'gemini-live-1', systemPrompt: 'Hi' });
    } catch (err) {
      thrownMsg = err instanceof Error ? err.message : String(err);
    }
    expect(thrownMsg.length).toBeGreaterThan(0);
    expect(thrownMsg).not.toContain(wsSecret);
  });
});
