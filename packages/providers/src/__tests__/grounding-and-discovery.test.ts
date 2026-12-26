import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AccessibilityElement, ModelAdapter, StreamChunk, StreamTurnParams } from '@libredive/shared';
import {
  DEFAULT_LOCAL_PROBE_TARGETS,
  GrounderCascade,
  ProviderDiscoveryService,
  VisualGrounderAdapter,
  computeRoiCropBox,
  createDefaultProviderConfig,
  parseVisualCoordinates,
  renderSomSvgOverlay,
} from '../index.js';

describe('4-Tier Role C Grounding Cascade & Parallel 350ms Local Auto-Discovery', () => {
  const sampleElements: AccessibilityElement[] = [
    {
      id: 1,
      role: 'button',
      name: 'Export PNG',
      bounds: { x: 1000, y: 40, width: 120, height: 36 },
      enabled: true,
    },
    {
      id: 14,
      role: 'textfield',
      name: 'Recipient Email Address',
      bounds: { x: 240, y: 180, width: 420, height: 32 },
      enabled: true,
    },
  ];

  const baseReq = {
    screenshot: { base64: 'ZmFrZQ==', width: 2560, height: 1440 },
    logicalScreen: { width: 1280, height: 720, dpiScale: 2 },
    a11yElements: sampleElements,
  };

  it('resolves Tier 0 (A11y exact ID & fuzzy), Tier 1 (SoM badge), and Tier 2 (Native CUA DPI-safe)', async () => {
    const cascade = new GrounderCascade();

    // Tier 0A: Exact elementId
    const t0Id = await cascade.ground({
      ...baseReq,
      elementId: 1,
      targetDescription: 'Export button',
    });
    expect(t0Id.method).toBe('a11y-id');
    expect(t0Id.x).toBe(1060);
    expect(t0Id.y).toBe(58);
    expect(t0Id.confidence).toBe(1);

    // Tier 1: Set-of-Mark badge reference [14]
    const t1Som = await cascade.ground({
      ...baseReq,
      targetDescription: 'Click input [14] to enter recipient',
    });
    expect(t1Som.method).toBe('som-tag');
    expect(t1Som.x).toBe(450);
    expect(t1Som.y).toBe(196);

    // Tier 0B: Fuzzy semantic match on A11y tree
    const t0Fuzzy = await cascade.ground({
      ...baseReq,
      targetDescription: 'Export PNG',
    });
    expect(t0Fuzzy.method).toBe('a11y-fuzzy');
    expect(t0Fuzzy.x).toBe(1060);
    expect(t0Fuzzy.y).toBe(58);

    // Tier 2: Native CUA coordinates (2x Retina screenshot-pixels -> logical screen)
    const t2Pixels = await cascade.ground({
      ...baseReq,
      targetDescription: 'Opaque WebGL canvas knob',
      rawCoords: { x: 1280, y: 720, space: 'screenshot-pixels' },
    });
    expect(t2Pixels.method).toBe('native-cua');
    expect(t2Pixels.x).toBe(640);
    expect(t2Pixels.y).toBe(360);

    // Tier 2: Gemini normalized-1000 coordinates
    const t2Norm = await cascade.ground({
      ...baseReq,
      targetDescription: 'Opaque canvas icon',
      rawCoords: { x: 250, y: 500, space: 'normalized-1000' },
    });
    expect(t2Norm.method).toBe('native-cua');
    expect(t2Norm.x).toBe(320);
    expect(t2Norm.y).toBe(360);

    // Verify SoM SVG overlay renderer
    const svg = renderSomSvgOverlay(sampleElements, 1280, 720);
    expect(svg).toContain('<svg');
    expect(svg).toContain('>14</text>');
  });

  it('performs Tier 3 Visual Grounder 2-stage 768x768 ROI zoom refinement accurately', async () => {
    // 4K screen: 3840x2160
    const roi = computeRoiCropBox({ x: 2000, y: 1000 }, 3840, 2160, 768);
    expect(roi).toEqual({ x: 1616, y: 616, width: 768, height: 768 });

    let stageCall = 0;
    const mockVisualModel: ModelAdapter = {
      config: createDefaultProviderConfig('llama-cpp'),
      listModels: async () => [],
      healthCheck: async () => ({ ok: true, latencyMs: 1 }),
      async *streamTurn(_params: StreamTurnParams): AsyncIterable<StreamChunk> {
        stageCall++;
        if (stageCall === 1) {
          // Stage 1 coarse normalized-1000 prediction around (500, 500) -> (1920, 1080) on 3840x2160
          yield { type: 'text_delta', text: '{"x": 500, "y": 500, "confidence": 0.82}' };
        } else {
          // Stage 2 refined normalized-1000 prediction inside the 768x768 ROI crop (at 750, 250)
          // ROI origin = (1920 - 384, 1080 - 384) = (1536, 696)
          // Refined point = (1536 + round(0.75 * 768), 696 + round(0.25 * 768)) = (2112, 888)
          yield { type: 'text_delta', text: '{"x": 750, "y": 250, "confidence": 0.91}' };
        }
        yield { type: 'done' };
      },
    };

    const visualGrounder = new VisualGrounderAdapter({
      adapter: mockVisualModel,
      model: 'Hcompany/Holo2-4B',
      enableRoiZoomRefinement: true,
      roiSizePx: 768,
    });
    const cascade = new GrounderCascade({ visualGrounder });

    const res = await cascade.ground({
      targetDescription: 'Tiny 12px brush opacity icon',
      screenshot: { base64: 'ZmFrZQ==', width: 3840, height: 2160 },
      logicalScreen: { width: 3840, height: 2160, dpiScale: 1 },
      a11yElements: [],
    });

    expect(stageCall).toBe(2);
    expect(res.method).toBe('visual-grounder');
    expect(res.x).toBe(2112);
    expect(res.y).toBe(888);
    expect(res.confidence).toBeGreaterThan(0.9);
  });

  describe('Parallel Local Auto-Discovery (350ms budget)', () => {
    let llamaSrv: http.Server;
    let ollamaSrv: http.Server;
    let lmStudioSrv: http.Server;
    let slowSrv: http.Server;
    let openRouterSrv: http.Server;

    let llamaPort = 0;
    let ollamaPort = 0;
    let lmStudioPort = 0;
    let slowPort = 0;
    let openRouterPort = 0;

    async function startServer(handler: http.RequestListener): Promise<{ server: http.Server; port: number }> {
      const s = http.createServer(handler);
      await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', () => resolve()));
      const addr = s.address();
      return { server: s, port: typeof addr === 'object' && addr ? addr.port : 0 };
    }

    beforeAll(async () => {
      ({ server: llamaSrv, port: llamaPort } = await startServer((req, res) => {
        if (req.url === '/props') {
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
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M' }] }));
      }));

      ({ server: ollamaSrv, port: ollamaPort } = await startServer((req, res) => {
        if (req.url === '/api/tags') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ models: [{ name: 'qwen3-vl:8b' }] }));
          return;
        }
        if (req.url === '/api/show') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ capabilities: ['completion', 'vision', 'tools'] }));
          return;
        }
        res.writeHead(404);
        res.end();
      }));

      ({ server: lmStudioSrv, port: lmStudioPort } = await startServer((req, res) => {
        if (req.url === '/api/v0/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: [{ id: 'LiquidAI/LFM3-VL-2B-GGUF', type: 'vlm', state: 'loaded' }],
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'LiquidAI/LFM3-VL-2B-GGUF' }] }));
      }));

      // Intentionally stalls 2 seconds to verify 350ms timeout aborts cleanly
      ({ server: slowSrv, port: slowPort } = await startServer((_req, res) => {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200);
            res.end('{}');
          }
        }, 2_000);
      }));

      ({ server: openRouterSrv, port: openRouterPort } = await startServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'google/gemma-4-31b-it:free',
                name: 'Gemma 4 31B',
                architecture: { input_modalities: ['text', 'image'] },
                pricing: { prompt: '0', completion: '0' },
                supported_parameters: ['tools'],
              },
              {
                id: 'liquid/lfm-3-1.7b:free',
                name: 'LFM3 1.7B',
                architecture: { input_modalities: ['text'] },
                pricing: { prompt: '0', completion: '0' },
                supported_parameters: ['tools'],
              },
            ],
          }),
        );
      }));
    });

    afterAll(async () => {
      await Promise.all(
        [llamaSrv, ollamaSrv, lmStudioSrv, slowSrv, openRouterSrv].map((s) => {
          s.closeAllConnections();
          return new Promise<void>((resolve) => s.close(() => resolve()));
        }),
      );
    });

    it('discovers running local runtimes in parallel and times out slow hosts within budget', async () => {
      const discovery = new ProviderDiscoveryService();
      const report = await discovery.discoverLocal({
        timeoutMs: 250,
        includeWebGpu: false,
        targets: [
          { kind: 'llama-cpp', id: 'llama-cpp-local', baseUrl: `http://127.0.0.1:${llamaPort}/v1` },
          { kind: 'ollama', id: 'ollama-local', baseUrl: `http://127.0.0.1:${ollamaPort}/v1` },
          { kind: 'lm-studio', id: 'lm-studio-local', baseUrl: `http://127.0.0.1:${lmStudioPort}/v1` },
          { kind: 'sglang', id: 'sglang-slow', baseUrl: `http://127.0.0.1:${slowPort}/v1` },
        ],
      });

      expect(report.durationMs).toBeLessThan(900);
      expect(report.detectedProviders.map((p) => p.kind).sort()).toEqual([
        'llama-cpp',
        'lm-studio',
        'ollama',
      ]);
      expect(report.models.map((m) => m.id)).toEqual(
        expect.arrayContaining([
          'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
          'qwen3-vl:8b',
          'LiquidAI/LFM3-VL-2B-GGUF',
        ]),
      );
      expect(report.health.find((h) => h.providerId === 'sglang-slow')?.ok).toBe(false);

      const orCatalog = await discovery.hydrateOpenRouterCatalog(
        `http://127.0.0.1:${openRouterPort}`,
      );
      expect(orCatalog.health.ok).toBe(true);
      expect(orCatalog.freeVisionModels.map((m) => m.id)).toEqual(['google/gemma-4-31b-it:free']);
      expect(orCatalog.freeTextModels.map((m) => m.id)).toEqual(['liquid/lfm-3-1.7b:free']);
    });

    it('includes llama-cpp-vl (:9932) in DEFAULT_LOCAL_PROBE_TARGETS and discovers dual :9931 + :9932 cascade', async () => {
      const vlTarget = DEFAULT_LOCAL_PROBE_TARGETS.find((t) => t.id === 'llama-cpp-vl');
      expect(vlTarget).toEqual({
        kind: 'llama-cpp',
        id: 'llama-cpp-vl',
        baseUrl: 'http://127.0.0.1:9932/v1',
      });

      const vlSrv = await startServer((req, res) => {
        if (req.url === '/props') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model_alias: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0',
              modalities: { vision: true, audio: false },
              default_generation_settings: { n_ctx: 128000 },
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0' }] }));
      });

      try {
        const discovery = new ProviderDiscoveryService();
        const report = await discovery.discoverLocal({
          timeoutMs: 350,
          includeWebGpu: false,
          targets: [
            { kind: 'llama-cpp', id: 'llama-cpp-local', baseUrl: `http://127.0.0.1:${llamaPort}/v1` },
            { kind: 'llama-cpp', id: 'llama-cpp-vl', baseUrl: `http://127.0.0.1:${vlSrv.port}/v1` },
          ],
        });

        expect(report.detectedProviders.map((p) => p.id)).toEqual([
          'llama-cpp-local',
          'llama-cpp-vl',
        ]);
        expect(report.models.map((m) => m.id)).toEqual([
          'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
          'LiquidAI/LFM3-VL-2B-GGUF:Q4_0',
        ]);
      } finally {
        vlSrv.server.closeAllConnections();
        await new Promise<void>((resolve) => vlSrv.server.close(() => resolve()));
      }
    });
  });

  it('unwraps 1-2 element numeric arrays from LFM3-VL-2B JSON outputs cleanly', async () => {
    // Real live LFM3-VL-2B output observed on Official Skydive Recipe Ideas frame: {"x":[315,163],"y":[165]}
    const lfmLive = parseVisualCoordinates('{"x":[315,163],"y":[165]}');
    expect(lfmLive).toMatchObject({ x: 315, y: 165 });

    // Single-element arrays: {"x":[420],"y":[280]}
    expect(parseVisualCoordinates('{"x":[420],"y":[280],"confidence":0.9}')).toMatchObject({
      x: 420,
      y: 280,
      confidence: 0.9,
    });

    // Two-element span arrays: {"x":[300,340],"y":[150,180]} -> center (320, 165) + box
    expect(parseVisualCoordinates('{"x":[300,340],"y":[150,180]}')).toMatchObject({
      x: 320,
      y: 165,
      box: [300, 150, 340, 180],
    });

    // End-to-end VisualGrounderAdapter on 1024x576 maps {"x":[315,163],"y":[165]} -> (323, 95)
    const mockVl: ModelAdapter = {
      config: createDefaultProviderConfig('llama-cpp', { id: 'llama-cpp-vl' }),
      listModels: async () => [],
      healthCheck: async () => ({ ok: true, latencyMs: 1 }),
      async *streamTurn() {
        yield { type: 'text_delta', text: '{"x":[315,163],"y":[165]}' };
        yield { type: 'done' };
      },
    };
    const grounder = new VisualGrounderAdapter({
      adapter: mockVl,
      model: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0',
      enableRoiZoomRefinement: false,
    });
    const result = await grounder.ground({
      targetDescription: 'Recipe Ideas',
      screenshot: { base64: 'ZmFrZQ==', width: 1024, height: 576 },
      logicalScreen: { width: 1024, height: 576, dpiScale: 1 },
      a11yElements: [],
    });
    expect(result.x).toBe(323);
    expect(result.y).toBe(95);
    expect(result.method).toBe('visual-grounder');

    // Quoted numeric strings from live LFM3-VL-2B multi-turn runs (#207):
    expect(parseVisualCoordinates('{"x": "801", "y": "851", "confidence": "0.92"}')).toMatchObject({
      x: 801,
      y: 851,
      confidence: 0.92,
    });
    expect(parseVisualCoordinates('{"x": [" 801 "], "y": [" 851 "]}')).toMatchObject({
      x: 801,
      y: 851,
    });
    expect(parseVisualCoordinates('{"x": "not-a-number", "y": "851"}')).toBeNull();
  });
});
