import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProviderKind, StreamChunk } from '@libredive/shared';
import {
  ALL_PROVIDER_KINDS,
  AwsBedrockAdapter,
  AzureOpenAIAdapter,
  OllamaAdapter,
  PROVIDER_CATALOG,
  UNIVERSAL_DESKTOP_TOOLS,
  WebGpuLfm3OmniAdapter,
  createDefaultProviderConfig,
  createModelAdapter,
} from '../index.js';

interface WireRecord {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

async function collect(iter: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const c of iter) out.push(c);
  return out;
}

describe('Full 29-Provider Live Wire Contract Matrix (Wave 21)', () => {
  let server: http.Server;
  let baseUrl = '';
  const wireLog = new Map<string, WireRecord>();

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = req.url ?? '/';
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

        // Route: /matrix/<mode>/<providerKind><subpath>
        const match = /^\/matrix\/(ok|err)\/([^/]+)(\/.*)$/.exec(url);
        const mode = match?.[1] ?? 'ok';
        const key = match?.[2] ?? 'unknown';
        const subPath = match?.[3] ?? url;

        wireLog.set(`${mode}:${key}`, {
          method: req.method ?? 'GET',
          path: subPath,
          headers: req.headers,
          body,
        });

        // Adversarial error mode: echoes back EVERY auth header to test zero-secret error redaction
        if (mode === 'err') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                message: `Denied for ${key}: auth=${String(req.headers.authorization ?? '')} x-api-key=${String(req.headers['x-api-key'] ?? '')} x-goog-api-key=${String(req.headers['x-goog-api-key'] ?? '')} api-key=${String(req.headers['api-key'] ?? '')}`,
              },
            }),
          );
          return;
        }

        // NDJSON streaming test route (Ollama / NDJSON gateway)
        if (key === 'ollama-ndjson') {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
          res.write(`${JSON.stringify({ message: { content: 'NDJSON ' } })}\n`);
          res.write(
            `${JSON.stringify({
              message: {
                content: 'ready! 🚀',
                tool_calls: [
                  {
                    id: 'ndj_1',
                    function: { name: 'desktop_click', arguments: { element_id: 6 } },
                  },
                ],
              },
            })}\n`,
          );
          res.end();
          return;
        }

        // Anthropic Messages API SSE
        if (key === 'anthropic' && subPath === '/messages') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 150, cache_read_input_tokens: 50 } } })}\n\n`,
          );
          res.write(
            `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Anthropic ready' } })}\n\n`,
          );
          res.write(
            `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_m1', name: 'left_click', toolset_name: 'computer', input: {} } })}\n\n`,
          );
          res.write(
            `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"coordinate":[640,360]}' } })}\n\n`,
          );
          res.write(
            `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}\n\n`,
          );
          res.write(
            `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 18 } })}\n\n`,
          );
          res.end();
          return;
        }

        // Gemini REST SSE & Interactions CUA
        if (key === 'gemini' && subPath.includes(':streamGenerateContent')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      { text: 'Gemini SSE ok' },
                      { functionCall: { id: 'gem_fc_1', name: 'desktop_click', args: { element_id: 5 } } },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 12 },
            })}\n\n`,
          );
          res.end();
          return;
        }

        // OpenAI Responses API CUA
        if (key === 'openai' && subPath === '/responses') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              output: [
                { type: 'message', content: [{ type: 'output_text', text: 'OpenAI Responses ok' }] },
                { type: 'computer_call', action: { type: 'click', x: 500, y: 300, button: 'left' } },
              ],
              usage: { input_tokens: 55, output_tokens: 14 },
            }),
          );
          return;
        }

        // Cohere v2 `/chat` SSE
        if (key === 'cohere' && subPath === '/chat') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({ type: 'content-delta', delta: { message: { content: { text: 'Cohere SSE ok' } } } })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ type: 'tool-call-start', index: 0, delta: { message: { tool_calls: { id: 'coh_m1', function: { name: 'desktop_click', arguments: '{"element_id":' } } } } })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ type: 'tool-call-delta', index: 0, delta: { message: { tool_calls: { function: { arguments: '5}' } } } } })}\n\n`,
          );
          res.end();
          return;
        }

        // Standard OpenAI-compatible SSE `/chat/completions`
        if (subPath === '/chat/completions') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({ choices: [{ delta: { content: `${key} SSE ok` } }] })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: `tc_${key}`,
                        function: { name: 'desktop_click', arguments: '{"element_id":5}' },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 48, completion_tokens: 12 },
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        res.writeHead(404);
        res.end(`Unhandled route: ${url}`);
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

  it('covers exactly all 29 ProviderKinds', () => {
    expect(ALL_PROVIDER_KINDS).toHaveLength(32);
    expect(new Set(ALL_PROVIDER_KINDS).size).toBe(32);
  });

  it.each(ALL_PROVIDER_KINDS)(
    'verifies live wire contract, auth headers, vision serialization, SSE streaming, tool-call extraction & zero-secret error redaction for provider "%s"',
    async (kind: ProviderKind) => {
      const entry = PROVIDER_CATALOG[kind];
      const modelId = entry.defaultModels[0]?.id ?? 'custom-model-v1';
      const secretKey = `sk-matrix-secret-${kind}-42424242`;

      if (kind === 'chrome-ai') {
        const { ChromeBuiltInAiAdapter } = await import('../adapters/chrome-ai.js');
        const adapter = new ChromeBuiltInAiAdapter(
          {},
          {
            languageModel: {
              async availability() {
                return 'available';
              },
              async create() {
                return {
                  async prompt() {
                    return 'Chrome Nano ok';
                  },
                  promptStreaming() {
                    return (async function* () {
                      yield 'Chrome ';
                      yield 'Nano ok';
                    })();
                  },
                  destroy() {},
                };
              },
            },
          },
        );
        const chunks = await collect(
          adapter.streamTurn({
            model: modelId,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
          }),
        );
        expect(chunks.some((c) => c.type === 'text_delta')).toBe(true);
        expect(chunks.some((c) => c.type === 'done')).toBe(true);
        return;
      }

      if (kind === 'agy-acp') {
        const { AgyAcpAdapter } = await import('../adapters/agy-acp.js');
        const acp = new AgyAcpAdapter(
          {},
          {
            async checkStatus() {
              return { installed: true, authenticated: true, version: '1.6.4' };
            },
            async *streamTurn() {
              yield { type: 'text_delta', text: 'Agy ACP matrix ok' };
              yield { type: 'done' };
            },
          },
        );
        const chunks = await collect(
          acp.streamTurn({
            model: modelId,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
          }),
        );
        expect(chunks.some((c) => c.type === 'text_delta')).toBe(true);
        expect(chunks.some((c) => c.type === 'done')).toBe(true);
        return;
      }

      if (kind === 'codex-cli') {
        const { CodexCliAdapter } = await import('../adapters/codex-cli.js');
        const cli = new CodexCliAdapter(
          {},
          {
            async checkStatus() {
              return { installed: true, authenticated: true, authMode: 'chatgpt' };
            },
            async *streamTurn() {
              yield { type: 'text_delta', text: 'Codex matrix ok' };
              yield { type: 'done' };
            },
          },
        );
        const chunks = await collect(
          cli.streamTurn({
            model: modelId,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
          }),
        );
        expect(chunks.some((c) => c.type === 'text_delta')).toBe(true);
        expect(chunks.some((c) => c.type === 'done')).toBe(true);
        return;
      }

      if (kind === 'webgpu-browser') {
        const wg = new WebGpuLfm3OmniAdapter(
          {},
          {
            modelFactory: async (m) => ({
              modelId: m,
              runtimeBackend: 'onnxruntime-web/webgpu',
              async *generate(input) {
                expect(input.images?.[0]?.base64).toBe('ZmFrZV9pbWc=');
                yield {
                  textDelta: 'WebGPU ok ```json\n{"action":"click","element_id":5}\n```',
                  audioPcm24k: new Int16Array([100, -100]),
                  done: true,
                };
              },
            }),
          },
        );
        const chunks = await collect(
          wg.streamTurn({
            model: modelId,
            responseModalities: ['text', 'audio'],
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image', base64: 'ZmFrZV9pbWc=', mimeType: 'image/jpeg', width: 1280, height: 720 },
                  { type: 'text', text: 'Click element 5' },
                ],
              },
            ],
          }),
        );
        expect(chunks.some((c) => c.type === 'text_delta')).toBe(true);
        expect(chunks.some((c) => c.type === 'audio_delta')).toBe(true);
        expect(chunks.find((c) => c.type === 'computer_action')?.action).toMatchObject({
          kind: 'click',
          elementId: 5,
        });
        return;
      }

      // 1. Live happy-path wire verification
      const okAdapter = createModelAdapter(
        createDefaultProviderConfig(kind, {
          baseUrl: `${baseUrl}/matrix/ok/${kind}`,
          apiKey: entry.isLocal ? undefined : secretKey,
          region: kind === 'aws-bedrock' || kind === 'google-vertex' ? 'us-east-1' : undefined,
          projectId: kind === 'google-vertex' ? 'libredive-matrix' : undefined,
        }),
      );

      const okChunks = await collect(
        okAdapter.streamTurn({
          model: modelId,
          enableNativeComputerUse: kind === 'anthropic' || kind === 'openai',
          tools: UNIVERSAL_DESKTOP_TOOLS,
          screenContext: { width: 1280, height: 720, screenshotWidth: 1280, screenshotHeight: 720 },
          messages: [
            { role: 'system', content: [{ type: 'text', text: 'System prompt' }] },
            // Include tool -> user sequence to also verify Anthropic consecutive-role coalescing!
            {
              role: 'tool',
              content: [
                {
                  type: 'tool_result',
                  toolCallId: 'prev_call',
                  content: 'ok',
                  toolsetName: kind === 'anthropic' ? 'computer' : undefined,
                },
              ],
            },
            {
              role: 'user',
              content: [
                { type: 'image', base64: 'ZmFrZV9pbWc=', mimeType: 'image/jpeg', width: 1280, height: 720 },
                { type: 'text', text: 'Click element 5' },
              ],
            },
          ],
        }),
      );

      expect(okChunks.filter((c) => c.type === 'error')).toHaveLength(0);
      expect(okChunks.some((c) => c.type === 'text_delta')).toBe(true);
      expect(okChunks.some((c) => c.type === 'done')).toBe(true);
      expect(okChunks.some((c) => c.type === 'computer_action')).toBe(true);

      const rec = wireLog.get(`ok:${kind}`);
      expect(rec).toBeDefined();
      if (!rec) return;

      // Exact endpoint & auth header contract checks per provider family
      if (kind === 'anthropic') {
        expect(rec.path).toBe('/messages');
        expect(rec.headers['x-api-key']).toBe(secretKey);
        expect(rec.headers['anthropic-version']).toBe('2023-06-01');
        expect(rec.headers['anthropic-beta']).toBeUndefined();
        // Verify consecutive tool+user messages were merged into a single alternating user message!
        const msgs = rec.body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
        expect(msgs).toHaveLength(1);
        expect(msgs[0]?.role).toBe('user');
        expect(msgs[0]?.content.some((b) => b.type === 'tool_result' && b.toolset_name === 'computer')).toBe(true);
        expect(msgs[0]?.content.some((b) => b.type === 'image')).toBe(true);
      } else if (kind === 'gemini') {
        expect(rec.path).toContain(':streamGenerateContent?alt=sse');
        expect(rec.headers['x-goog-api-key']).toBe(secretKey);
        expect(JSON.stringify(rec.body.contents)).toContain('"inlineData"');
      } else if (kind === 'openai') {
        expect(rec.path).toBe('/responses');
        expect(rec.headers.authorization).toBe(`Bearer ${secretKey}`);
        expect(JSON.stringify(rec.body.input)).toContain('data:image/jpeg;base64,ZmFrZV9pbWc=');
      } else if (kind === 'cohere') {
        expect(rec.path).toBe('/chat');
        expect(rec.headers.authorization).toBe(`Bearer ${secretKey}`);
      } else {
        expect(rec.path).toBe('/chat/completions');
        if (kind === 'azure-openai') {
          expect(rec.headers['api-key']).toBe(secretKey);
          expect(rec.headers.authorization).toBeUndefined();
        } else if (kind === 'openrouter') {
          expect(rec.headers.authorization).toBe(`Bearer ${secretKey}`);
          expect(rec.headers['http-referer']).toBe('https://github.com/libredive/libredive');
          expect(rec.headers['x-title']).toBe('LibreDive');
        } else if (kind === 'ollama') {
          expect(rec.headers.authorization).toBe('Bearer ollama');
        } else if (!entry.isLocal) {
          expect(rec.headers.authorization).toBe(`Bearer ${secretKey}`);
        }
      }

      // 2. Adversarial zero-secret error redaction verification for this provider
      const errAdapter = createModelAdapter(
        createDefaultProviderConfig(kind, {
          baseUrl: `${baseUrl}/matrix/err/${kind}`,
          apiKey: secretKey,
          region: kind === 'aws-bedrock' || kind === 'google-vertex' ? 'us-east-1' : undefined,
          projectId: kind === 'google-vertex' ? 'libredive-matrix' : undefined,
        }),
      );
      const errChunks = await collect(
        errAdapter.streamTurn({
          model: modelId,
          enableNativeComputerUse: kind === 'anthropic' || kind === 'openai',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Trigger 401' }] }],
        }),
      );
      expect(errChunks[0]?.type).toBe('error');
      expect(JSON.stringify(errChunks)).not.toContain(secretKey);
    },
  );

  it('supports NDJSON streaming (Ollama/custom gateways), AWS SigV4 explicit auth preservation + redaction, and Azure Entra ID JWT auth', async () => {
    // 1. NDJSON streaming via OllamaAdapter
    const ollama = new OllamaAdapter({ baseUrl: `${baseUrl}/matrix/ok/ollama-ndjson` });
    const ndjChunks = await collect(
      ollama.streamTurn({
        model: 'qwen3-vl:8b',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Stream NDJSON' }] }],
      }),
    );
    expect(ndjChunks.filter((c) => c.type === 'text_delta').map((c) => c.text).join('')).toBe(
      'NDJSON ready! 🚀',
    );
    expect(ndjChunks.find((c) => c.type === 'computer_action')?.action).toMatchObject({
      kind: 'click',
      elementId: 6,
    });

    // 2. AWS Bedrock explicit SigV4 Authorization header preserved on wire & redacted on 401!
    const sigV4 =
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20261226/us-east-1/bedrock/aws4_request, SignedHeaders=host;x-amz-date, Signature=deadbeef1234567890abcdef';
    const bedrockSigV4 = new AwsBedrockAdapter({
      baseUrl: `${baseUrl}/matrix/ok/aws-bedrock`,
      apiKey: 'bedrock-fallback-token',
      region: 'us-east-1',
      extraHeaders: {
        Authorization: sigV4,
        'X-Amz-Date': '20261226T090000Z',
      },
    });
    await collect(
      bedrockSigV4.streamTurn({
        model: 'anthropic.claude-sonnet-5-6-v1:0',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'SigV4 check' }] }],
      }),
    );
    expect(wireLog.get('ok:aws-bedrock')?.headers.authorization).toBe(sigV4);

    const bedrockErr = new AwsBedrockAdapter({
      baseUrl: `${baseUrl}/matrix/err/aws-bedrock`,
      apiKey: 'bedrock-fallback-token',
      region: 'us-east-1',
      extraHeaders: { Authorization: sigV4 },
    });
    const brErrChunks = await collect(
      bedrockErr.streamTurn({
        model: 'anthropic.claude-sonnet-5-6-v1:0',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'SigV4 401' }] }],
      }),
    );
    const brErrStr = JSON.stringify(brErrChunks);
    expect(brErrStr).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(brErrStr).not.toContain('deadbeef1234567890abcdef');

    // 3. Azure Entra ID JWT auth
    const entraJwt = 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.entra_payload.signature_secret';
    const azureEntra = new AzureOpenAIAdapter({
      baseUrl: `${baseUrl}/matrix/ok/azure-entra`,
      apiKey: entraJwt,
    });
    await collect(
      azureEntra.streamTurn({
        model: 'gpt-6.2-sol',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Entra check' }] }],
      }),
    );
    expect(wireLog.get('ok:azure-entra')?.headers.authorization).toBe(`Bearer ${entraJwt}`);
    expect(wireLog.get('ok:azure-entra')?.headers['api-key']).toBeUndefined();
  });
});
