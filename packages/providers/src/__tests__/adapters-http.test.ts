import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StreamChunk } from '@libredive/shared';
import {
  AnthropicAdapter,
  AwsBedrockAdapter,
  AzureOpenAIAdapter,
  DemoMockAdapter,
  GeminiAdapter,
  GoogleVertexAdapter,
  LlamaCppAdapter,
  OllamaAdapter,
  OpenAICompatAdapter,
  OpenAIResponsesAdapter,
  WebGpuLfm3OmniAdapter,
  createDefaultProviderConfig,
  encodeWavFromPcm16,
} from '../index.js';

async function collectChunks(iter: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of iter) out.push(chunk);
  return out;
}

describe('HTTP Wire Adapters (OpenAI-Compat, Ollama, llama.cpp, Anthropic, Gemini, Enterprise, WebGPU, Demo)', () => {
  let server: http.Server;
  let baseUrl = '';

  let lastAnthropicHeaders: http.IncomingHttpHeaders = {};
  let lastAnthropicBody: Record<string, unknown> = {};
  let lastLlamaBody: Record<string, unknown> = {};
  let lastAzureHeaders: http.IncomingHttpHeaders = {};
  let ollamaInFlight = 0;
  let ollamaPeakConcurrency = 0;

  beforeAll(async () => {
    const sampleWav = encodeWavFromPcm16(new Int16Array(480), 24_000, 1);

    server = http.createServer((req, res) => {
      const url = req.url ?? '/';
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const jsonBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

        // 1. OpenRouter dynamic /models
        if (url === '/openrouter/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: [
                {
                  id: 'google/gemma-4-31b-it:free',
                  name: 'Gemma 4 31B Free',
                  context_length: 128000,
                  architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
                  pricing: { prompt: '0', completion: '0' },
                  supported_parameters: ['tools', 'structured_outputs'],
                },
                {
                  id: 'anthropic/claude-opus-5-6',
                  name: 'Claude Opus 5.6',
                  context_length: 1000000,
                  architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
                  pricing: { prompt: '0.000015', completion: '0.000075' },
                  supported_parameters: ['tools'],
                },
              ],
            }),
          );
          return;
        }

        // 2. OpenAI-compat streaming chat completions (tool calls vs JSON fallback)
        if (url.endsWith('/chat/completions')) {
          if (url.startsWith('/llama/')) {
            lastLlamaBody = jsonBody;
          }
          if (url.startsWith('/azure/')) {
            lastAzureHeaders = req.headers;
          }

          if (url.startsWith('/ollama/')) {
            ollamaInFlight++;
            ollamaPeakConcurrency = Math.max(ollamaPeakConcurrency, ollamaInFlight);
            setTimeout(() => {
              ollamaInFlight--;
              res.writeHead(200, { 'Content-Type': 'text/event-stream' });
              res.write(
                `data: ${JSON.stringify({ choices: [{ delta: { content: 'Serialized ok' } }] })}\n\n`,
              );
              res.write('data: [DONE]\n\n');
              res.end();
            }, 60);
            return;
          }

          const model = String(jsonBody.model ?? '');
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });

          if (model.includes('json-fallback')) {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      content: 'Clicking export now.\n```json\n{"action":"click","element_id":7,"intent":"Click Export"}\n```',
                    },
                  },
                ],
              })}\n\n`,
            );
          } else {
            res.write(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: 'Clicking element 4.' } }],
              })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_abc',
                          function: { name: 'desktop_click', arguments: '{"element_id":' },
                        },
                      ],
                    },
                  },
                ],
              })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [{ index: 0, function: { arguments: '4,"intent":"Open settings"}' } }],
                    },
                  },
                ],
                usage: { prompt_tokens: 120, completion_tokens: 24 },
              })}\n\n`,
            );
          }
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        // 3. Ollama /api/tags & /api/show
        if (url === '/ollama/api/tags') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              models: [
                { name: 'qwen3-vl:8b', size: 6200000000, details: { quantization_level: 'Q4_K_M' } },
                { name: 'lfm3-omni', size: 1500000000, details: { quantization_level: 'Q4_K_M' } },
              ],
            }),
          );
          return;
        }
        if (url === '/ollama/api/show') {
          const name = String(jsonBody.name ?? '');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              capabilities:
                name === 'lfm3-omni'
                  ? ['completion', 'vision', 'tools']
                  : ['completion', 'vision', 'tools', 'thinking'],
            }),
          );
          return;
        }

        // 4. llama.cpp /props, /v1/models, /tts
        if (url === '/llama/props') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model_alias: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
              modalities: { vision: true, audio: true },
              default_generation_settings: { n_ctx: 32768 },
            }),
          );
          return;
        }
        if (url === '/llama/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M' }] }));
          return;
        }
        if (url === '/llama/tts') {
          res.writeHead(200, { 'Content-Type': 'audio/wav' });
          res.end(Buffer.from(sampleWav));
          return;
        }

        // 5. Anthropic /v1/messages (native computer_toolset_20260801 batch actions + zoom)
        if (url === '/anthropic/v1/messages') {
          lastAnthropicHeaders = req.headers;
          lastAnthropicBody = jsonBody;
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 500, cache_read_input_tokens: 300 } } })}\n\n`,
          );
          res.write(
            `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'zoom', toolset_name: 'computer', input: {} } })}\n\n`,
          );
          res.write(
            `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"region":[100,100,500,400]}' } })}\n\n`,
          );
          res.write(
            `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
          );
          res.write(
            `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_2', name: 'left_click', toolset_name: 'computer', input: {} } })}\n\n`,
          );
          res.write(
            `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"coordinate":[1288,724]}' } })}\n\n`,
          );
          res.write(
            `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}\n\n`,
          );
          res.write(
            `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', usage: { output_tokens: 45 } })}\n\n`,
          );
          res.end();
          return;
        }

        // 6. Gemini REST SSE & Interactions Computer Use
        if (url.startsWith('/gemini/v1beta/interactions')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              outputs: [
                { type: 'text', text: 'Ready to send email.' },
                {
                  type: 'computer_use_call',
                  id: 'gcu_1',
                  name: 'click',
                  arguments: { x: 500, y: 250, intent: 'Click Send' },
                  safety_decision: 'require_confirmation',
                },
              ],
            }),
          );
          return;
        }
        if (url.includes(':streamGenerateContent')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              candidates: [{ content: { parts: [{ text: 'Gemini streaming ok!' }] } }],
              usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 8 },
            })}\n\n`,
          );
          res.end();
          return;
        }

        // 7. OpenAI Responses API CUA
        if (url === '/openai/v1/responses') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              output: [
                { type: 'message', content: [{ type: 'output_text', text: 'Clicking button' }] },
                { type: 'computer_call', action: { type: 'click', x: 640, y: 360, button: 'left' } },
              ],
              usage: { input_tokens: 80, output_tokens: 15 },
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
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('hydrates OpenRouter :free models and parses SSE tool calls + JSON-action fallback', async () => {
    const adapter = new OpenAICompatAdapter(
      createDefaultProviderConfig('openrouter', {
        baseUrl: `${baseUrl}/openrouter/v1`,
        apiKey: 'or_key',
      }),
    );
    const models = await adapter.listModels();
    const freeModel = models.find((m) => m.id === 'google/gemma-4-31b-it:free');
    const paidModel = models.find((m) => m.id === 'anthropic/claude-opus-5-6');
    expect(freeModel?.capabilities.isFree).toBe(true);
    expect(freeModel?.capabilities.supportsVision).toBe(true);
    expect(paidModel?.capabilities.isFree).toBe(false);

    // SSE tool calls
    const toolChunks = await collectChunks(
      adapter.streamTurn({
        model: 'google/gemma-4-31b-it:free',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Open settings' }] }],
      }),
    );
    const actionChunk = toolChunks.find((c) => c.type === 'computer_action');
    expect(actionChunk?.action).toMatchObject({ kind: 'click', elementId: 4 });

    // JSON-action fallback for non-tool-calling models
    const jsonChunks = await collectChunks(
      adapter.streamTurn({
        model: 'tiny-gguf-json-fallback',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Export file' }] }],
      }),
    );
    const fallbackAction = jsonChunks.find((c) => c.type === 'computer_action');
    expect(fallbackAction?.action).toMatchObject({ kind: 'click', elementId: 7 });
  });

  it('inspects Ollama /api/tags + /api/show, marks lfm3-omni text-out only, and serializes maxConcurrency: 1', async () => {
    const ollama = new OllamaAdapter({ baseUrl: `${baseUrl}/ollama/v1` });
    const models = await ollama.listModels();
    const qwen = models.find((m) => m.id === 'qwen3-vl:8b');
    const lfm = models.find((m) => m.id === 'lfm3-omni');
    expect(qwen?.capabilities.supportsVision).toBe(true);
    expect(qwen?.capabilities.supportsThinking).toBe(true);
    expect(lfm?.capabilities.supportsAudioOut).toBe(false);

    // Fire 3 concurrent turns -> verify peak in-flight concurrency strictly equals 1!
    ollamaPeakConcurrency = 0;
    const results = await Promise.all([
      collectChunks(
        ollama.streamTurn({
          model: 'qwen3-vl:8b',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'A' }] }],
        }),
      ),
      collectChunks(
        ollama.streamTurn({
          model: 'qwen3-vl:8b',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'B' }] }],
        }),
      ),
      collectChunks(
        ollama.streamTurn({
          model: 'qwen3-vl:8b',
          messages: [{ role: 'user', content: [{ type: 'text', text: 'C' }] }],
        }),
      ),
    ]);
    expect(results).toHaveLength(3);
    expect(ollamaPeakConcurrency).toBe(1);
  });

  it('supports llama.cpp /props, cache_prompt: true, stream_options.include_usage, --reasoning off temp=0, and /tts', async () => {
    const llama = new LlamaCppAdapter({ baseUrl: `${baseUrl}/llama/v1` });
    const models = await llama.listModels();
    expect(models[0]?.capabilities.supportsVision).toBe(true);
    expect(models[0]?.capabilities.supportsAudioOut).toBe(true);

    const chunks = await collectChunks(
      llama.streamTurn({
        model: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      }),
    );
    expect(lastLlamaBody.cache_prompt).toBe(true);
    expect(lastLlamaBody.temperature).toBe(0);
    expect(lastLlamaBody.stream_options).toEqual({ include_usage: true });
    const fullText = chunks
      .filter((c) => c.type === 'text_delta')
      .map((c) => c.text ?? '')
      .join('');
    expect(fullText).toBe('Clicking element 4.');

    const speech = await llama.synthesizeSpeech('Done!');
    expect(speech.sampleRateHz).toBe(24_000);
    expect(speech.pcm.length).toBe(480);
  });

  it('uses Anthropic computer_toolset_20260801 with NO beta header, echoes toolset_name, and scales 2576px coords', async () => {
    const anthropic = new AnthropicAdapter({
      baseUrl: `${baseUrl}/anthropic/v1`,
      apiKey: 'sk-ant-test',
    });

    const chunks = await collectChunks(
      anthropic.streamTurn({
        model: 'claude-sonnet-5-6',
        enableNativeComputerUse: true,
        screenContext: {
          width: 1920,
          height: 1080,
          screenshotWidth: 3840, // Scaled down to 2576x1449 for Claude 5.x!
          screenshotHeight: 2160,
        },
        messages: [
          {
            role: 'tool',
            content: [
              {
                type: 'tool_result',
                toolCallId: 'toolu_prev',
                content: 'ok',
                toolsetName: 'computer',
              },
            ],
          },
          { role: 'user', content: [{ type: 'text', text: 'Zoom and click center' }] },
        ],
      }),
    );

    // NO beta header, NO legacy display_width_px
    expect(lastAnthropicHeaders['anthropic-beta']).toBeUndefined();
    expect(lastAnthropicHeaders['anthropic-version']).toBe('2023-06-01');
    const tools = lastAnthropicBody.tools as Array<Record<string, unknown>>;
    expect(tools[0]?.type).toBe('computer_toolset_20260801');
    expect(tools[0]?.display_width_px).toBeUndefined();

    // Verify toolset_name echoed on tool_result
    const sentMsgs = lastAnthropicBody.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(sentMsgs[0]?.content[0]?.toolset_name).toBe('computer');

    // Batch actions: zoom + click scaled from 2576x1449 space -> 1920x1080 logical space
    const actions = chunks.filter((c) => c.type === 'computer_action').map((c) => c.action);
    expect(actions).toHaveLength(2);
    expect(actions[0]?.kind).toBe('zoom');
    expect(actions[1]).toMatchObject({ kind: 'click', x: 960, y: 540 });
  });

  it('handles Gemini REST SSE and Interactions Computer Use 0..1000 coords + safety_decision', async () => {
    const gemini = new GeminiAdapter({
      baseUrl: `${baseUrl}/gemini/v1beta`,
      apiKey: 'AIza_test',
    });

    const restChunks = await collectChunks(
      gemini.streamTurn({
        model: 'gemini-3.8-flash',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
      }),
    );
    expect(restChunks.some((c) => c.type === 'text_delta' && c.text?.includes('Gemini'))).toBe(true);

    const cuChunks = await collectChunks(
      gemini.streamTurn({
        model: 'gemini-helium',
        enableNativeComputerUse: true,
        screenContext: { width: 1440, height: 900, screenshotWidth: 1440, screenshotHeight: 900 },
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Send email' }] }],
      }),
    );
    const cuAction = cuChunks.find((c) => c.type === 'computer_action');
    expect(cuAction?.action).toMatchObject({ kind: 'click', x: 720, y: 225 });
    expect(cuAction?.safetyDecision).toBe('require_confirmation');
  });

  it('supports OpenAI Responses CUA, Azure/Bedrock/Vertex, WebGPU Lfm3OmniForConditionalGeneration, and DemoMockAdapter', async () => {
    const openai = new OpenAIResponsesAdapter({
      baseUrl: `${baseUrl}/openai/v1`,
      apiKey: 'sk-test',
    });
    const cuaChunks = await collectChunks(
      openai.streamTurn({
        model: 'gpt-6.1-terra',
        enableNativeComputerUse: true,
        screenContext: { width: 1280, height: 720, screenshotWidth: 1280, screenshotHeight: 720 },
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Click center' }] }],
      }),
    );
    expect(cuaChunks.find((c) => c.type === 'computer_action')?.action).toMatchObject({
      kind: 'click',
      x: 640,
      y: 360,
    });

    const azure = new AzureOpenAIAdapter({
      baseUrl: `${baseUrl}/azure/v1`,
      apiKey: 'azure_secret_key',
    });
    await collectChunks(
      azure.streamTurn({
        model: 'gpt-6.2-sol',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      }),
    );
    expect(lastAzureHeaders['api-key']).toBe('azure_secret_key');

    expect(new AwsBedrockAdapter({ region: 'us-west-2' }).config.baseUrl).toContain('us-west-2');
    expect(new GoogleVertexAdapter({ projectId: 'my-proj', region: 'us-east4' }).config.baseUrl).toContain(
      'my-proj',
    );

    // WebGPU LFM3-Omni via onnxruntime-web/webgpu interface (NOT Transformers.js!)
    const webgpu = new WebGpuLfm3OmniAdapter(
      {},
      {
        modelFactory: async (modelId) => ({
          modelId,
          runtimeBackend: 'onnxruntime-web/webgpu',
          async *generate() {
            yield {
              textDelta: 'Clicked via WebGPU. ```json\n{"action":"click","x":500,"y":500}\n```',
              audioPcm24k: new Int16Array([100, -100, 200]),
              done: true,
            };
          },
        }),
      },
    );
    const wgChunks = await collectChunks(
      webgpu.streamTurn({
        model: 'LiquidAI/LFM3-Omni-2B-ONNX:q4f16',
        responseModalities: ['text', 'audio'],
        screenContext: { width: 1000, height: 1000, screenshotWidth: 1000, screenshotHeight: 1000 },
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Click center' }] }],
      }),
    );
    expect(wgChunks.some((c) => c.type === 'audio_delta')).toBe(true);
    expect(wgChunks.find((c) => c.type === 'computer_action')?.action).toMatchObject({
      kind: 'click',
      x: 500,
      y: 500,
    });

    // Zero-key DemoMockAdapter covers Photoshop, Premiere, Email safety gate, Guide mode, Browser
    const demo = new DemoMockAdapter();
    const ps = await collectChunks(
      demo.streamTurn({
        model: 'libredive-demo-omni',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Brighten photo in Photoshop' }] }],
      }),
    );
    expect(ps.some((c) => c.action?.kind === 'drag')).toBe(true);

    const pr = await collectChunks(
      demo.streamTurn({
        model: 'libredive-demo-omni',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Export 4K video in Premiere' }] }],
      }),
    );
    expect(pr.filter((c) => c.action?.kind === 'click').length).toBeGreaterThanOrEqual(2);

    const email = await collectChunks(
      demo.streamTurn({
        model: 'libredive-demo-omni',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Send this email to Alex' }] }],
      }),
    );
    expect(email.find((c) => c.type === 'computer_action')?.safetyDecision).toBe(
      'require_confirmation',
    );

    const guide = await collectChunks(
      demo.streamTurn({
        model: 'libredive-demo-omni',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Guide me on how to export' }] }],
      }),
    );
    expect(guide.some((c) => c.action?.kind === 'guide_highlight')).toBe(true);
    expect(guide.some((c) => c.action?.kind === 'click')).toBe(false);

    const browser = await collectChunks(
      demo.streamTurn({
        model: 'libredive-demo-omni',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Open https://example.com' }] }],
      }),
    );
    expect(browser.find((c) => c.action?.kind === 'open_url')?.action).toMatchObject({
      kind: 'open_url',
      url: 'https://example.com',
    });
  });
});
