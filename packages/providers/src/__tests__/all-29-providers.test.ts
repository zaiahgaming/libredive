import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProviderKind, StreamChunk } from '@libredive/shared';
import {
  ALL_PROVIDER_KINDS,
  AnthropicAdapter,
  AwsBedrockAdapter,
  AzureOpenAIAdapter,
  GeminiAdapter,
  GoogleVertexAdapter,
  PROVIDER_CATALOG,
  ProviderCircuitBreaker,
  UNIVERSAL_DESKTOP_TOOLS,
  UnifiedProviderRouter,
  WebGpuLfm3OmniAdapter,
  createDefaultProviderConfig,
  createModelAdapter,
  type FailoverEvent,
} from '../index.js';

interface CapturedRequest {
  provider: string;
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

async function collect(iter: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of iter) out.push(chunk);
  return out;
}

describe('All 29 ProviderKinds — Wire-Compatibility, Auth, Vision, Tools, Coordinates & Failover Matrix', () => {
  let server: http.Server;
  let baseUrl = '';
  const captured = new Map<string, CapturedRequest>();

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = req.url ?? '/';
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

        // Route format: /p/<providerKind>/<rest...>
        const match = /^\/p\/([^/]+)(\/.*)$/.exec(url);
        const provider = match?.[1] ?? 'unknown';
        const subPath = match?.[2] ?? url;

        captured.set(provider, {
          provider,
          method: req.method ?? 'GET',
          path: subPath,
          headers: req.headers,
          body,
        });

        // Dedicated HTTP 429 endpoints for real multi-provider failover chain testing
        if (provider === 'failover-gemini' || provider === 'failover-anthropic') {
          const retryAfter = provider === 'failover-gemini' ? '45' : '20';
          res.writeHead(429, {
            'Content-Type': 'application/json',
            'Retry-After': retryAfter,
          });
          res.end(JSON.stringify({ error: { message: `${provider} rate limit reached` } }));
          return;
        }
        if (provider === 'failover-groq') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: 'Recovered on Groq LPU!' } }],
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        // Anthropic Messages SSE + native computer_toolset_20260801 (2576px coordinate space)
        if (provider === 'anthropic' && subPath === '/messages') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `event: message_start\ndata: ${JSON.stringify({
              type: 'message_start',
              message: { usage: { input_tokens: 200, cache_read_input_tokens: 100 } },
            })}\n\n`,
          );
          res.write(
            `event: content_block_start\ndata: ${JSON.stringify({
              type: 'content_block_start',
              index: 0,
              content_block: {
                type: 'tool_use',
                id: 'toolu_anth_1',
                name: 'left_click',
                toolset_name: 'computer',
                input: {},
              },
            })}\n\n`,
          );
          res.write(
            `event: content_block_delta\ndata: ${JSON.stringify({
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'input_json_delta', partial_json: '{"coordinate":[1288,724]}' },
            })}\n\n`,
          );
          res.write(
            `event: content_block_stop\ndata: ${JSON.stringify({
              type: 'content_block_stop',
              index: 0,
            })}\n\n`,
          );
          res.write(
            `event: message_delta\ndata: ${JSON.stringify({
              type: 'message_delta',
              usage: { output_tokens: 22 },
            })}\n\n`,
          );
          res.end();
          return;
        }

        // Gemini Interactions Computer Use (0..1000 normalized coords) & REST SSE
        if (provider === 'gemini' && subPath.startsWith('/interactions')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              outputs: [
                { type: 'text', text: 'Clicking via Gemini CUA.' },
                {
                  type: 'computer_use_call',
                  id: 'gem_cu_1',
                  name: 'click',
                  arguments: { x: 500, y: 500, intent: 'Click center' },
                  safety_decision: 'allowed',
                },
              ],
            }),
          );
          return;
        }
        if (provider === 'gemini' && subPath.includes(':streamGenerateContent')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              candidates: [{ content: { parts: [{ text: 'Gemini REST SSE ok' }] } }],
            })}\n\n`,
          );
          res.end();
          return;
        }

        // OpenAI Responses API CUA (screenshot pixels)
        if (provider === 'openai' && subPath === '/responses') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              output: [
                { type: 'message', content: [{ type: 'output_text', text: 'OpenAI CUA click' }] },
                {
                  type: 'computer_call',
                  action: { type: 'click', x: 640, y: 360, button: 'left' },
                },
              ],
              usage: { input_tokens: 90, output_tokens: 16 },
            }),
          );
          return;
        }

        // Cohere v2 `/chat` SSE `content-delta` + JSON-action fallback
        if (provider === 'cohere' && subPath === '/chat') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              type: 'content-delta',
              delta: {
                message: {
                  content: {
                    text: 'Cohere v2 ready.\n```json\n{"action":"click","element_id":3}\n```',
                  },
                },
              },
            })}\n\n`,
          );
          res.end();
          return;
        }

        // Standard OpenAI-compatible SSE `/chat/completions` for all remaining providers
        if (subPath === '/chat/completions') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: `OK from ${provider}. ` } }],
            })}\n\n`,
          );
          if (provider === 'json-fallback-custom') {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      content: '```json\n{"action":"click","element_id":11,"intent":"Fallback click"}\n```',
                    },
                  },
                ],
              })}\n\n`,
            );
          } else {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: `call_${provider}`,
                          function: {
                            name: 'desktop_click',
                            arguments: JSON.stringify({ element_id: 2, intent: `Act via ${provider}` }),
                          },
                        },
                      ],
                    },
                  },
                ],
                usage: { prompt_tokens: 64, completion_tokens: 16 },
              })}\n\n`,
            );
          }
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        res.writeHead(404);
        res.end(`Unhandled mock route: ${url}`);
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

  it('instantiates and wire-verifies EVERY SINGLE ONE of the 29 ProviderKinds', async () => {
    expect(ALL_PROVIDER_KINDS).toHaveLength(32);
    const verifiedProviders: ProviderKind[] = [];

    for (const kind of ALL_PROVIDER_KINDS) {
      const entry = PROVIDER_CATALOG[kind];
      const defaultModel = entry.defaultModels[0]?.id ?? 'custom-vlm-1';

      // Chrome Built-in AI (Gemini Nano via Prompt API — zero API key, on-device)
      if (kind === 'chrome-ai') {
        const { ChromeBuiltInAiAdapter } = await import('../adapters/chrome-ai.js');
        const nanoAdapter = new ChromeBuiltInAiAdapter(
          {},
          {
            languageModel: {
              async availability() {
                return 'available';
              },
              async create() {
                return {
                  async prompt() {
                    return 'Gemini Nano ok.';
                  },
                  promptStreaming() {
                    return (async function* () {
                      yield 'Gemini Nano ok.';
                    })();
                  },
                  destroy() {},
                };
              },
            },
          },
        );
        const chunks = await collect(
          nanoAdapter.streamTurn({
            model: defaultModel,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
          }),
        );
        expect(chunks.some((c) => c.type === 'text_delta')).toBe(true);
        expect(chunks.some((c) => c.type === 'done')).toBe(true);
        verifiedProviders.push(kind);
        continue;
      }

      // Local authenticated Antigravity ACP (`agy acp --stdio`)
      if (kind === 'agy-acp') {
        const { AgyAcpAdapter } = await import('../adapters/agy-acp.js');
        const acpAdapter = new AgyAcpAdapter(
          {},
          {
            async checkStatus() {
              return { installed: true, authenticated: true, version: '1.6.4' };
            },
            async *streamTurn() {
              yield { type: 'text_delta', text: 'Antigravity ACP ok.' };
              yield {
                type: 'computer_action',
                action: { kind: 'click', button: 'left', clicks: 1, x: 500, y: 500 },
              };
              yield { type: 'done' };
            },
          },
        );
        const chunks = await collect(
          acpAdapter.streamTurn({
            model: defaultModel,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
          }),
        );
        expect(chunks.some((c) => c.type === 'text_delta')).toBe(true);
        expect(chunks.some((c) => c.type === 'computer_action')).toBe(true);
        expect(chunks.some((c) => c.type === 'done')).toBe(true);
        verifiedProviders.push(kind);
        continue;
      }

      // Local authenticated OpenAI Codex CLI (uses Node runner instead of direct HTTP endpoint)
      if (kind === 'codex-cli') {
        const { CodexCliAdapter } = await import('../adapters/codex-cli.js');
        const cliAdapter = new CodexCliAdapter(
          {},
          {
            async checkStatus() {
              return { installed: true, authenticated: true, authMode: 'chatgpt' };
            },
            async *streamTurn() {
              yield { type: 'text_delta', text: 'Codex CLI ok.' };
              yield {
                type: 'computer_action',
                action: { kind: 'click', button: 'left', clicks: 1, x: 500, y: 500 },
              };
              yield { type: 'done' };
            },
          },
        );
        const chunks = await collect(
          cliAdapter.streamTurn({
            model: defaultModel,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
          }),
        );
        expect(chunks.some((c) => c.type === 'text_delta')).toBe(true);
        expect(chunks.some((c) => c.type === 'computer_action')).toBe(true);
        verifiedProviders.push(kind);
        continue;
      }

      // Special in-browser WebGPU provider (no HTTP endpoint)
      if (kind === 'webgpu-browser') {
        const wg = new WebGpuLfm3OmniAdapter(
          {},
          {
            modelFactory: async (modelId) => ({
              modelId,
              runtimeBackend: 'onnxruntime-web/webgpu',
              async *generate() {
                yield {
                  textDelta: 'WebGPU click.\n```json\n{"action":"click","x":500,"y":500}\n```',
                  audioPcm24k: new Int16Array([250, -250]),
                  done: true,
                };
              },
            }),
          },
        );
        const chunks = await collect(
          wg.streamTurn({
            model: defaultModel,
            responseModalities: ['text', 'audio'],
            screenContext: { width: 1280, height: 720, screenshotWidth: 1280, screenshotHeight: 720 },
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image', base64: 'ZmFrZQ==', mimeType: 'image/jpeg', width: 1280, height: 720 },
                  { type: 'text', text: 'Click center' },
                ],
              },
            ],
          }),
        );
        expect(chunks.some((c) => c.type === 'audio_delta')).toBe(true);
        expect(chunks.find((c) => c.type === 'computer_action')?.action).toMatchObject({
          kind: 'click',
          x: 640,
          y: 360,
        });
        verifiedProviders.push(kind);
        continue;
      }

      // Pass intentional trailing slashes + whitespace on baseUrl to verify normalization on all 28 HTTP providers!
      const cfg = createDefaultProviderConfig(kind, {
        baseUrl: `  ${baseUrl}/p/${kind}///  `,
        apiKey: entry.isLocal ? undefined : `test_key_${kind}`,
        region: kind === 'aws-bedrock' || kind === 'google-vertex' ? 'us-east-1' : undefined,
        projectId: kind === 'google-vertex' ? 'libredive-prod' : undefined,
      });

      const adapter = createModelAdapter(cfg);
      const enableNativeCua =
        kind === 'anthropic' || kind === 'gemini' || kind === 'openai';

      const chunks = await collect(
        adapter.streamTurn({
          model: defaultModel,
          enableNativeComputerUse: enableNativeCua,
          tools: UNIVERSAL_DESKTOP_TOOLS,
          screenContext:
            kind === 'anthropic'
              ? { width: 1920, height: 1080, screenshotWidth: 3840, screenshotHeight: 2160 }
              : { width: 1280, height: 720, screenshotWidth: 1280, screenshotHeight: 720 },
          messages: [
            { role: 'system', content: [{ type: 'text', text: 'You are LibreDive.' }] },
            {
              role: 'user',
              content: [
                {
                  type: 'image',
                  base64: 'ZmFrZV9qcGVn',
                  mimeType: 'image/jpeg',
                  width: 1280,
                  height: 720,
                },
                { type: 'text', text: 'Click the Save button' },
              ],
            },
          ],
        }),
      );

      // Verify zero error chunks and a valid ComputerAction emitted
      expect(
        chunks.filter((c) => c.type === 'error'),
        `Unexpected error for provider ${kind}: ${JSON.stringify(chunks.filter((c) => c.type === 'error'))}`,
      ).toHaveLength(0);
      expect(chunks.some((c) => c.type === 'done')).toBe(true);
      const actionChunk = chunks.find((c) => c.type === 'computer_action');
      expect(actionChunk, `Missing computer_action for ${kind}`).toBeDefined();

      const req = captured.get(kind);
      expect(req, `No HTTP request captured for ${kind}`).toBeDefined();
      if (!req) continue;

      // Verify exact endpoint path, auth headers, vision payload, tool schema, and coordinate scaling
      if (kind === 'anthropic') {
        expect(req.path).toBe('/messages');
        expect(req.headers['x-api-key']).toBe('test_key_anthropic');
        expect(req.headers['anthropic-version']).toBe('2023-06-01');
        expect(req.headers['anthropic-beta']).toBeUndefined();
        const tools = req.body.tools as Array<Record<string, unknown>>;
        expect(tools[0]?.type).toBe('computer_toolset_20260801');
        // 2576px long-edge coordinate scaling (1288,724 in 2576x1449 -> 960,540 in 1920x1080)
        expect(actionChunk?.action).toMatchObject({ kind: 'click', x: 960, y: 540 });
      } else if (kind === 'gemini') {
        expect(req.path).toBe('/interactions');
        expect(req.headers['x-goog-api-key']).toBe('test_key_gemini');
        // 0..1000 normalized coords (500,500 -> 640,360 on 1280x720)
        expect(actionChunk?.action).toMatchObject({ kind: 'click', x: 640, y: 360 });
      } else if (kind === 'openai') {
        expect(req.path).toBe('/responses');
        expect(req.headers.authorization).toBe('Bearer test_key_openai');
        expect(actionChunk?.action).toMatchObject({ kind: 'click', x: 640, y: 360 });
      } else if (kind === 'cohere') {
        expect(req.path).toBe('/chat');
        expect(req.headers.authorization).toBe('Bearer test_key_cohere');
        expect(req.body.stream_options).toBeUndefined();
        expect(actionChunk?.action).toMatchObject({ kind: 'click', elementId: 3 });
      } else {
        expect(req.path).toBe('/chat/completions');
        if (kind === 'azure-openai') {
          expect(req.headers['api-key']).toBe('test_key_azure-openai');
          expect(req.headers.authorization).toBeUndefined();
        } else if (kind === 'openrouter') {
          expect(req.headers.authorization).toBe('Bearer test_key_openrouter');
          expect(req.headers['http-referer']).toBe('https://github.com/libredive/libredive');
          expect(req.headers['x-title']).toBe('LibreDive');
        } else if (kind === 'ollama') {
          expect(req.headers.authorization).toBe('Bearer ollama');
        } else if (!entry.isLocal) {
          expect(req.headers.authorization).toBe(`Bearer test_key_${kind}`);
        }

        // Vision payload check: image_url for vision models, graceful A11y text placeholder for text-only models
        const messages = req.body.messages as Array<{ role: string; content: unknown }>;
        const userMsg = messages.find((m) => m.role === 'user');
        const userContent = JSON.stringify(userMsg?.content ?? '');
        const defaultCaps = entry.defaultModels[0]?.capabilities ?? entry.defaultCapabilities;
        if (defaultCaps.supportsVision) {
          expect(userContent, `${kind} should encode base64 image_url`).toContain(
            'data:image/jpeg;base64,ZmFrZV9qcGVn',
          );
        } else {
          expect(userContent, `${kind} text-only model should degrade image gracefully`).toContain(
            'omitted — use Accessibility Tree elements',
          );
        }

        // Tool schema export check
        if (defaultCaps.supportsToolCalling) {
          const tools = req.body.tools as Array<{ type?: string; function?: { name?: string } }>;
          expect(tools?.[0]?.type).toBe('function');
          expect(tools?.[0]?.function?.name).toBe('desktop_click');
        }

        expect(actionChunk?.action).toMatchObject({ kind: 'click', elementId: 2 });
      }

      verifiedProviders.push(kind);
    }

    expect(verifiedProviders).toHaveLength(32);
    expect(new Set(verifiedProviders).size).toBe(32);
  });

  it('enforces cloud/enterprise API key & config validation while permitting zero-key local & custom providers', async () => {
    // 1. Every cloud/enterprise provider (non-local, non-custom-openai) MUST fail fast with MISSING_API_KEY
    const prevEnv: Record<string, string | undefined> = {};
    for (const kind of ALL_PROVIDER_KINDS) {
      const envVar = PROVIDER_CATALOG[kind].apiKeyEnvVar;
      if (envVar) {
        prevEnv[envVar] = process.env[envVar];
        delete process.env[envVar];
      }
    }

    try {
      for (const kind of ALL_PROVIDER_KINDS) {
        const entry = PROVIDER_CATALOG[kind];
        if (entry.isLocal || kind === 'custom-openai') continue;

        const adapter = createModelAdapter(
          createDefaultProviderConfig(kind, {
            baseUrl: `${baseUrl}/p/${kind}`,
            apiKey: '   ', // Whitespace-only must be rejected!
            region: kind === 'aws-bedrock' || kind === 'google-vertex' ? 'us-east-1' : undefined,
            projectId: kind === 'google-vertex' ? 'proj-1' : undefined,
          }),
        );
        const chunks = await collect(
          adapter.streamTurn({
            model: entry.defaultModels[0]?.id ?? 'test-model',
            messages: [{ role: 'user', content: [{ type: 'text', text: 'Ping' }] }],
          }),
        );
        expect(chunks[0]?.type, `${kind} should yield error chunk when API key missing`).toBe('error');
        expect(chunks[0]?.error?.code, `${kind} error code`).toBe('MISSING_API_KEY');
        expect(chunks[0]?.error?.statusCode).toBe(401);
        expect(chunks[0]?.error?.message).toContain(entry.apiKeyEnvVar ?? 'API');
      }

      // 2. Enterprise helpful config errors for missing template/region/projectId
      const badAzure = new AzureOpenAIAdapter({ apiKey: 'az_key' });
      const azChunks = await collect(
        badAzure.streamTurn({
          model: 'gpt-6.2-sol',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        }),
      );
      expect(azChunks[0]?.error?.code).toBe('INVALID_CONFIG');
      expect(azChunks[0]?.error?.message).toContain('{resource}');

      const badBedrock = new AwsBedrockAdapter({ region: '', apiKey: 'bedrock_tok' });
      const brChunks = await collect(
        badBedrock.streamTurn({
          model: 'anthropic.claude-sonnet-5-6-v1:0',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        }),
      );
      expect(brChunks[0]?.error?.code).toBe('INVALID_CONFIG');
      expect(brChunks[0]?.error?.message).toContain('region');

      const badVertex = new GoogleVertexAdapter({ apiKey: 'ya29.token' });
      const vxChunks = await collect(
        badVertex.streamTurn({
          model: 'google/gemini-helium',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        }),
      );
      expect(vxChunks[0]?.error?.code).toBe('INVALID_CONFIG');
      expect(vxChunks[0]?.error?.message).toContain('projectId');

      // 3. Azure Entra ID JWT (eyJ...) MUST use Authorization: Bearer and NOT api-key
      const entraAzure = new AzureOpenAIAdapter({
        baseUrl: `${baseUrl}/p/azure-entra`,
        apiKey: 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
      });
      await collect(
        entraAzure.streamTurn({
          model: 'gpt-6.2-sol',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Entra check' }] }],
        }),
      );
      const entraReq = captured.get('azure-entra');
      expect(entraReq?.headers.authorization).toMatch(/^Bearer eyJ/);
      expect(entraReq?.headers['api-key']).toBeUndefined();

      // 4. custom-openai with empty API key + JSON-action fallback works cleanly
      const custom = createModelAdapter(
        createDefaultProviderConfig('custom-openai', {
          baseUrl: `${baseUrl}/p/json-fallback-custom///`,
          apiKey: '',
        }),
      );
      const customChunks = await collect(
        custom.streamTurn({
          model: 'tiny-local-model',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'Click item 11' }] }],
        }),
      );
      expect(customChunks.find((c) => c.type === 'computer_action')?.action).toMatchObject({
        kind: 'click',
        elementId: 11,
      });
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v !== undefined) process.env[k] = v;
      }
    }
  });

  it('fails over across real HTTP 429 Retry-After chain (Gemini -> Anthropic -> Groq) via UnifiedProviderRouter', async () => {
    let clockMs = 5_000_000;
    const breaker = new ProviderCircuitBreaker({ now: () => clockMs });
    const failovers: FailoverEvent[] = [];

    const router = new UnifiedProviderRouter({
      initialPreset: 'free-cloud-turbo',
      circuitBreaker: breaker,
      enableDemoFallback: false,
      onFailover: (ev) => failovers.push(ev),
      adapters: {
        gemini: new GeminiAdapter({
          baseUrl: `${baseUrl}/p/failover-gemini`,
          apiKey: 'g_key',
        }),
        anthropic: new AnthropicAdapter({
          baseUrl: `${baseUrl}/p/failover-anthropic`,
          apiKey: 'a_key',
        }),
        groq: createModelAdapter(
          createDefaultProviderConfig('groq', {
            baseUrl: `${baseUrl}/p/failover-groq`,
            apiKey: 'q_key',
          }),
        ),
      },
    });

    router.switchRoleB('gemini', 'gemini-helium', {
      enableNativeComputerUse: true,
      fallbacks: [
        { providerId: 'anthropic', model: 'claude-sonnet-5-6' },
        { providerId: 'groq', model: 'qwen/qwen3.8-27b' },
      ],
    });

    const chunks = await collect(
      router.streamPlannerTurn({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Export chart' }] }],
      }),
    );

    expect(chunks.some((c) => c.type === 'text_delta' && c.text?.includes('Recovered on Groq LPU!'))).toBe(
      true,
    );
    expect(failovers).toHaveLength(2);
    expect(failovers[0]?.from.providerId).toBe('gemini');
    expect(failovers[0]?.to.providerId).toBe('anthropic');
    expect(failovers[0]?.statusCode).toBe(429);
    expect(failovers[1]?.from.providerId).toBe('anthropic');
    expect(failovers[1]?.to.providerId).toBe('groq');
    expect(failovers[1]?.statusCode).toBe(429);

    // Verify per-provider Retry-After cooldowns were honored precisely (45s for Gemini, 20s for Anthropic)
    const gemState = breaker.getState('gemini', 'gemini-helium');
    const antState = breaker.getState('anthropic', 'claude-sonnet-5-6');
    expect(gemState.state).toBe('OPEN');
    expect(gemState.cooldownUntilMs).toBe(clockMs + 45_000);
    expect(antState.state).toBe('OPEN');
    expect(antState.cooldownUntilMs).toBe(clockMs + 20_000);

    // After 25s: Anthropic enters HALF_OPEN while Gemini remains OPEN!
    clockMs += 25_000;
    expect(breaker.getState('anthropic', 'claude-sonnet-5-6').state).toBe('HALF_OPEN');
    expect(breaker.getState('gemini', 'gemini-helium').state).toBe('OPEN');
  });
});
