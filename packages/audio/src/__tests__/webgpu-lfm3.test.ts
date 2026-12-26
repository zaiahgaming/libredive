import { describe, expect, it, vi } from 'vitest';
import {
  MIN_LFM3_WEBGPU_BUFFER_BYTES,
  type OnnxArtifactSpec,
  type WebGpuAdapterLike,
  WebGpuLfm3Loader,
  type WebGpuLfm3Progress,
  type WebGpuNavigatorLike,
  probeWebGpuLfm3,
} from '../index.js';

function makeMockGpu(adapter: WebGpuAdapterLike | null): WebGpuNavigatorLike {
  return {
    requestAdapter: vi.fn(async () => adapter),
  };
}

const HIGH_END_ADAPTER: WebGpuAdapterLike = {
  features: new Set(['shader-f16', 'subgroups']),
  limits: {
    maxBufferSize: 2 * 1024 * 1024 * 1024, // 2 GiB >= 1.5 GiB
    maxStorageBufferBindingSize: 2 * 1024 * 1024 * 1024,
  },
  info: {
    vendor: 'apple',
    architecture: 'metal-3',
    device: 'Apple M3 Max',
    description: 'Apple M3 Max GPU',
  },
};

const TEST_ARTIFACTS: readonly OnnxArtifactSpec[] = [
  { name: 'tokenizer.json', url: 'https://example.invalid/tokenizer.json', sizeBytes: 100 },
  { name: 'audio_encoder.onnx', url: 'https://example.invalid/audio.onnx', sizeBytes: 300 },
  { name: 'lfm3_omni_2b.onnx', url: 'https://example.invalid/model.onnx', sizeBytes: 600 },
];

describe('WebGPU LFM3-Omni-2B-ONNX Capability Probe', () => {
  it('reports unsupported-no-webgpu and recommends local-llama-cpp (:9931) when navigator.gpu is absent', async () => {
    const res = await probeWebGpuLfm3({ gpu: null });
    expect(res.status).toBe('unsupported-no-webgpu');
    expect(res.supported).toBe(false);
    expect(res.hasWebGpu).toBe(false);
    expect(res.recommendation).not.toBeNull();
    expect(res.recommendation?.providerId).toBe('local-llama-cpp');
    expect(res.recommendation?.port).toBe(9931);
    expect(res.recommendation?.httpUrl).toBe('http://127.0.0.1:9931');
    expect(res.recommendation?.wsUrl).toBe('ws://127.0.0.1:9931/v1/realtime');
  });

  it('reports unsupported-no-webgpu when requestAdapter returns null', async () => {
    const res = await probeWebGpuLfm3({ gpu: makeMockGpu(null) });
    expect(res.status).toBe('unsupported-no-webgpu');
    expect(res.hasWebGpu).toBe(true);
    expect(res.recommendation?.providerId).toBe('local-llama-cpp');
  });

  it('reports insufficient-vram when maxBufferSize < 1.5 GiB and exposes vendor/arch metadata', async () => {
    const lowMemAdapter: WebGpuAdapterLike = {
      features: new Set(['shader-f16']),
      limits: {
        maxBufferSize: 512 * 1024 * 1024, // 512 MiB < 1.5 GiB
        maxStorageBufferBindingSize: 256 * 1024 * 1024,
      },
      requestAdapterInfo: async () => ({
        vendor: 'intel',
        architecture: 'gen-12lp',
        device: 'Iris Xe',
        description: 'Integrated GPU',
      }),
    };

    const res = await probeWebGpuLfm3({ gpu: makeMockGpu(lowMemAdapter) });
    expect(res.status).toBe('insufficient-vram');
    expect(res.supported).toBe(false);
    expect(res.hasShaderF16).toBe(true);
    expect(res.maxBufferSizeBytes).toBeLessThan(MIN_LFM3_WEBGPU_BUFFER_BYTES);
    expect(res.adapterInfo?.vendor).toBe('intel');
    expect(res.adapterInfo?.architecture).toBe('gen-12lp');
    expect(res.recommendation?.providerId).toBe('local-llama-cpp');
    expect(res.recommendation?.port).toBe(9931);
  });

  it('reports unsupported-no-webgpu when shader-f16 is missing even with >= 1.5 GiB buffer', async () => {
    const noF16Adapter: WebGpuAdapterLike = {
      features: new Set([]),
      limits: { maxBufferSize: 2 * 1024 * 1024 * 1024 },
      info: { vendor: 'nvidia', architecture: 'pascal' },
    };

    const res = await probeWebGpuLfm3({ gpu: makeMockGpu(noF16Adapter) });
    expect(res.status).toBe('unsupported-no-webgpu');
    expect(res.hasShaderF16).toBe(false);
    expect(res.recommendation?.providerId).toBe('local-llama-cpp');
  });

  it('reports supported-needs-download when capable & uncached, and ready when cached', async () => {
    const needsDl = await probeWebGpuLfm3({
      gpu: makeMockGpu(HIGH_END_ADAPTER),
      isModelCached: () => false,
    });
    expect(needsDl.status).toBe('supported-needs-download');
    expect(needsDl.supported).toBe(true);
    expect(needsDl.hasShaderF16).toBe(true);
    expect(needsDl.adapterInfo?.vendor).toBe('apple');
    expect(needsDl.adapterInfo?.architecture).toBe('metal-3');
    expect(needsDl.recommendation).toBeNull();

    const ready = await probeWebGpuLfm3({
      gpu: makeMockGpu(HIGH_END_ADAPTER),
      isModelCached: () => true,
    });
    expect(ready.status).toBe('ready');
    expect(ready.supported).toBe(true);
    expect(ready.recommendation).toBeNull();
  });
});

describe('WebGpuLfm3Loader (Staged ONNX Download & State Transitions)', () => {
  it('transitions probing -> downloading -> verifying -> compiling-shaders -> ready with monotonic progress', async () => {
    const events: WebGpuLfm3Progress[] = [];
    const compileSpy = vi.fn(async () => undefined);

    const loader = new WebGpuLfm3Loader({
      gpu: makeMockGpu(HIGH_END_ADAPTER),
      artifacts: TEST_ARTIFACTS,
      fetcher: async (artifact, onChunkBytes) => {
        const half = Math.floor(artifact.sizeBytes / 2);
        onChunkBytes(half);
        onChunkBytes(artifact.sizeBytes - half);
        return { byteLength: artifact.sizeBytes };
      },
      compileShaders: compileSpy,
    });

    expect(loader.getStatus()).toBe('unprobed');

    const res = await loader.load({ onProgress: (p) => events.push(p) });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('ready');
    expect(res.loadedBytes).toBe(1000);
    expect(res.totalBytes).toBe(1000);
    expect(res.recommendation).toBeNull();
    expect(loader.getStatus()).toBe('ready');
    expect(compileSpy).toHaveBeenCalledTimes(1);

    const phases = events.map((e) => e.phase);
    expect(phases[0]).toBe('probing');
    expect(phases).toContain('downloading');
    expect(phases).toContain('verifying');
    expect(phases).toContain('compiling-shaders');
    expect(phases[phases.length - 1]).toBe('ready');

    // Progress percentages must be monotonic from 0 -> 100
    for (let i = 1; i < events.length; i++) {
      expect(events[i]?.percent ?? 0).toBeGreaterThanOrEqual(events[i - 1]?.percent ?? 0);
    }
    expect(events[events.length - 1]?.percent).toBe(100);

    // Second load hits cache directly without re-downloading
    const secondEvents: WebGpuLfm3Progress[] = [];
    const res2 = await loader.load({ onProgress: (p) => secondEvents.push(p) });
    expect(res2.ok).toBe(true);
    expect(res2.status).toBe('ready');
    expect(secondEvents.some((e) => e.phase === 'downloading')).toBe(false);
  });

  it('refuses fake loading on unsupported GPUs and surfaces local-llama-cpp recommendation', async () => {
    const fetcher = vi.fn();
    const loader = new WebGpuLfm3Loader({
      gpu: null,
      artifacts: TEST_ARTIFACTS,
      fetcher,
    });

    const res = await loader.load();
    expect(res.ok).toBe(false);
    expect(res.status).toBe('unsupported-no-webgpu');
    expect(res.recommendation?.providerId).toBe('local-llama-cpp');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('handles AbortSignal cancellation cleanly without corrupting cache state', async () => {
    const ac = new AbortController();
    const phases: string[] = [];

    const loader = new WebGpuLfm3Loader({
      gpu: makeMockGpu(HIGH_END_ADAPTER),
      artifacts: TEST_ARTIFACTS,
      fetcher: async (artifact, onChunkBytes) => {
        onChunkBytes(50);
        if (artifact.name === 'audio_encoder.onnx') {
          ac.abort();
        }
        return { byteLength: 50 };
      },
    });

    const res = await loader.load({
      signal: ac.signal,
      onProgress: (p) => phases.push(p.phase),
    });

    expect(res.ok).toBe(false);
    expect(res.status).toBe('supported-needs-download');
    expect(loader.isCached()).toBe(false);
    expect(phases[phases.length - 1]).toBe('cancelled');
    expect(res.recommendation?.providerId).toBe('local-llama-cpp');
  });
});
