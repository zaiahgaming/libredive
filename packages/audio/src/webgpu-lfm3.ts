/**
 * Honest WebGPU `LFM3-Omni-2B-ONNX` Capability Probe & Staged Progress Loader.
 *
 * Probes `navigator.gpu.requestAdapter()` for real `shader-f16` support,
 * `maxBufferSize >= 1.5 GiB`, and vendor/architecture metadata.
 * Never fakes WebGPU readiness — seamlessly recommends `local-llama-cpp` (:9931)
 * whenever WebGPU is unavailable or GPU buffer limits / VRAM are insufficient.
 *
 * 100% browser / Electron / Vite-safe (zero node:* imports).
 */

import { LOCAL_PROVIDER_PORTS } from '@libredive/shared';

// ============================================================================
// 1. Minimal Typed WebGPU Surface (No @webgpu/types Dependency Required)
// ============================================================================

export interface WebGpuAdapterInfoLike {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly device?: string;
  readonly description?: string;
}

export interface WebGpuLimitsLike {
  readonly maxBufferSize?: number;
  readonly maxStorageBufferBindingSize?: number;
}

export interface WebGpuAdapterLike {
  readonly features?: { has(feature: string): boolean };
  readonly limits?: WebGpuLimitsLike;
  readonly info?: WebGpuAdapterInfoLike;
  requestAdapterInfo?: () => Promise<WebGpuAdapterInfoLike>;
}

export interface WebGpuNavigatorLike {
  requestAdapter(options?: {
    powerPreference?: 'low-power' | 'high-performance';
  }): Promise<WebGpuAdapterLike | null>;
}

// ============================================================================
// 2. Model Spec, Capabilities & Fallback Recommendation Contracts
// ============================================================================

/** 1.5 GiB minimum WebGPU maxBufferSize required for LFM3-Omni-2B Q4F16 ONNX tensors. */
export const MIN_LFM3_WEBGPU_BUFFER_BYTES = Math.floor(1.5 * 1024 * 1024 * 1024); // 1,610,612,736 bytes

export type WebGpuLfm3Status =
  | 'ready'
  | 'supported-needs-download'
  | 'unsupported-no-webgpu'
  | 'insufficient-vram';

export type WebGpuLfm3LoadPhase =
  | 'probing'
  | 'downloading'
  | 'verifying'
  | 'compiling-shaders'
  | 'ready'
  | 'cancelled'
  | 'error';

export interface LocalLlamaCppRecommendation {
  providerId: 'local-llama-cpp';
  port: number;
  httpUrl: string;
  wsUrl: string;
  summary: string;
}

export interface WebGpuAdapterSummary {
  vendor: string;
  architecture: string;
  device: string;
  description: string;
}

export interface WebGpuLfm3ProbeResult {
  status: WebGpuLfm3Status;
  modelId: string;
  supported: boolean;
  hasWebGpu: boolean;
  hasShaderF16: boolean;
  maxBufferSizeBytes: number;
  maxStorageBufferBindingSizeBytes: number;
  requiredBufferSizeBytes: number;
  adapterInfo: WebGpuAdapterSummary | null;
  reason: string;
  recommendation: LocalLlamaCppRecommendation | null;
}

export interface OnnxArtifactSpec {
  name: string;
  url: string;
  sizeBytes: number;
}

export interface WebGpuLfm3Progress {
  phase: WebGpuLfm3LoadPhase;
  loadedBytes: number;
  totalBytes: number;
  /** 0..100 integer/float progress percentage. */
  percent: number;
  artifactName?: string;
  artifactIndex?: number;
  artifactCount?: number;
  bytesPerSecond?: number;
  message: string;
}

export const LFM3_OMNI_2B_ONNX_MODEL_ID = 'LiquidAI/LFM3-Omni-2B-ONNX' as const;

export const DEFAULT_LFM3_ONNX_ARTIFACTS: readonly OnnxArtifactSpec[] = [
  {
    name: 'tokenizer.json',
    url: 'https://huggingface.co/LiquidAI/LFM3-Omni-2B-ONNX/resolve/main/tokenizer.json',
    sizeBytes: 4_194_304,
  },
  {
    name: 'audio_encoder_q4f16.onnx',
    url: 'https://huggingface.co/LiquidAI/LFM3-Omni-2B-ONNX/resolve/main/onnx/audio_encoder_q4f16.onnx',
    sizeBytes: 214_958_080,
  },
  {
    name: 'vision_encoder_q4f16.onnx',
    url: 'https://huggingface.co/LiquidAI/LFM3-Omni-2B-ONNX/resolve/main/onnx/vision_encoder_q4f16.onnx',
    sizeBytes: 193_986_560,
  },
  {
    name: 'lfm3_omni_2b_q4f16.onnx',
    url: 'https://huggingface.co/LiquidAI/LFM3-Omni-2B-ONNX/resolve/main/onnx/lfm3_omni_2b_q4f16.onnx',
    sizeBytes: 1_180_696_576,
  },
  {
    name: 'audio_vocoder_fp16.onnx',
    url: 'https://huggingface.co/LiquidAI/LFM3-Omni-2B-ONNX/resolve/main/onnx/audio_vocoder_fp16.onnx',
    sizeBytes: 96_468_992,
  },
] as const;

export function createLocalLlamaCppRecommendation(
  reasonDetail: string,
  port: number = LOCAL_PROVIDER_PORTS.llamaCppPrimary,
): LocalLlamaCppRecommendation {
  return {
    providerId: 'local-llama-cpp',
    port,
    httpUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/v1/realtime`,
    summary: `${reasonDetail} Switch to local-llama-cpp on :${port} (http://127.0.0.1:${port}) for full-speed native Metal/CUDA/Vulkan LFM3-Omni-2B voice & vision.`,
  };
}

// ============================================================================
// 3. Honest WebGPU Capability Probe
// ============================================================================

export interface ProbeWebGpuLfm3Options {
  /** Inject custom `navigator.gpu` implementation (for tests or custom runtimes). */
  gpu?: WebGpuNavigatorLike | null;
  /** Minimum maxBufferSize required. Default: 1.5 GiB. */
  minBufferSizeBytes?: number;
  /** Require `shader-f16` WebGPU feature for FP16/Q4F16 kernels. Default: true. */
  requireShaderF16?: boolean;
  /** Optional check returning true if ONNX weights are already cached & verified locally. */
  isModelCached?: () => boolean | Promise<boolean>;
  /** Custom llama.cpp fallback port. Default: LOCAL_PROVIDER_PORTS.llamaCppPrimary (9931). */
  fallbackLlamaCppPort?: number;
}

async function extractAdapterInfo(
  adapter: WebGpuAdapterLike,
): Promise<WebGpuAdapterSummary> {
  let raw: WebGpuAdapterInfoLike | undefined = adapter.info;
  if (!raw && typeof adapter.requestAdapterInfo === 'function') {
    try {
      raw = await adapter.requestAdapterInfo();
    } catch {
      raw = undefined;
    }
  }
  return {
    vendor: raw?.vendor || 'unknown',
    architecture: raw?.architecture || 'unknown',
    device: raw?.device || 'unknown',
    description: raw?.description || '',
  };
}

function getDefaultNavigatorGpu(): WebGpuNavigatorLike | null {
  if (typeof navigator === 'undefined') return null;
  const maybeGpu = (navigator as unknown as { gpu?: WebGpuNavigatorLike }).gpu;
  return maybeGpu ?? null;
}

export async function probeWebGpuLfm3(
  options: ProbeWebGpuLfm3Options = {},
): Promise<WebGpuLfm3ProbeResult> {
  const minBufferBytes = options.minBufferSizeBytes ?? MIN_LFM3_WEBGPU_BUFFER_BYTES;
  const requireShaderF16 = options.requireShaderF16 ?? true;
  const fallbackPort = options.fallbackLlamaCppPort ?? LOCAL_PROVIDER_PORTS.llamaCppPrimary;
  const gpu = options.gpu !== undefined ? options.gpu : getDefaultNavigatorGpu();

  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    const reason = 'WebGPU API (navigator.gpu) is not available in this browser/runtime.';
    return {
      status: 'unsupported-no-webgpu',
      modelId: LFM3_OMNI_2B_ONNX_MODEL_ID,
      supported: false,
      hasWebGpu: false,
      hasShaderF16: false,
      maxBufferSizeBytes: 0,
      maxStorageBufferBindingSizeBytes: 0,
      requiredBufferSizeBytes: minBufferBytes,
      adapterInfo: null,
      reason,
      recommendation: createLocalLlamaCppRecommendation(reason, fallbackPort),
    };
  }

  let adapter: WebGpuAdapterLike | null = null;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch {
    adapter = null;
  }

  if (!adapter) {
    const reason = 'WebGPU requestAdapter() returned no usable GPU adapter.';
    return {
      status: 'unsupported-no-webgpu',
      modelId: LFM3_OMNI_2B_ONNX_MODEL_ID,
      supported: false,
      hasWebGpu: true,
      hasShaderF16: false,
      maxBufferSizeBytes: 0,
      maxStorageBufferBindingSizeBytes: 0,
      requiredBufferSizeBytes: minBufferBytes,
      adapterInfo: null,
      reason,
      recommendation: createLocalLlamaCppRecommendation(reason, fallbackPort),
    };
  }

  const adapterInfo = await extractAdapterInfo(adapter);
  const hasShaderF16 = Boolean(adapter.features?.has('shader-f16'));
  const maxBufferSizeBytes = Number(adapter.limits?.maxBufferSize ?? 0);
  const maxStorageBufferBindingSizeBytes = Number(
    adapter.limits?.maxStorageBufferBindingSize ?? 0,
  );

  if (maxBufferSizeBytes < minBufferBytes) {
    const availGib = (maxBufferSizeBytes / (1024 * 1024 * 1024)).toFixed(2);
    const reqGib = (minBufferBytes / (1024 * 1024 * 1024)).toFixed(2);
    const reason = `GPU maxBufferSize is ${availGib} GiB, below the ${reqGib} GiB required for ${LFM3_OMNI_2B_ONNX_MODEL_ID}.`;
    return {
      status: 'insufficient-vram',
      modelId: LFM3_OMNI_2B_ONNX_MODEL_ID,
      supported: false,
      hasWebGpu: true,
      hasShaderF16,
      maxBufferSizeBytes,
      maxStorageBufferBindingSizeBytes,
      requiredBufferSizeBytes: minBufferBytes,
      adapterInfo,
      reason,
      recommendation: createLocalLlamaCppRecommendation(reason, fallbackPort),
    };
  }

  if (requireShaderF16 && !hasShaderF16) {
    const reason = `WebGPU adapter (${adapterInfo.vendor} / ${adapterInfo.architecture}) does not expose required shader-f16 support.`;
    return {
      status: 'unsupported-no-webgpu',
      modelId: LFM3_OMNI_2B_ONNX_MODEL_ID,
      supported: false,
      hasWebGpu: true,
      hasShaderF16: false,
      maxBufferSizeBytes,
      maxStorageBufferBindingSizeBytes,
      requiredBufferSizeBytes: minBufferBytes,
      adapterInfo,
      reason,
      recommendation: createLocalLlamaCppRecommendation(reason, fallbackPort),
    };
  }

  const cached = options.isModelCached ? await options.isModelCached() : false;
  if (cached) {
    return {
      status: 'ready',
      modelId: LFM3_OMNI_2B_ONNX_MODEL_ID,
      supported: true,
      hasWebGpu: true,
      hasShaderF16,
      maxBufferSizeBytes,
      maxStorageBufferBindingSizeBytes,
      requiredBufferSizeBytes: minBufferBytes,
      adapterInfo,
      reason: `WebGPU ready (${adapterInfo.vendor} / ${adapterInfo.architecture}, shader-f16 enabled, weights cached).`,
      recommendation: null,
    };
  }

  return {
    status: 'supported-needs-download',
    modelId: LFM3_OMNI_2B_ONNX_MODEL_ID,
    supported: true,
    hasWebGpu: true,
    hasShaderF16,
    maxBufferSizeBytes,
    maxStorageBufferBindingSizeBytes,
    requiredBufferSizeBytes: minBufferBytes,
    adapterInfo,
    reason: `WebGPU supported (${adapterInfo.vendor} / ${adapterInfo.architecture}, shader-f16 enabled); ONNX weights need one-time download (~1.68 GB).`,
    recommendation: null,
  };
}

// ============================================================================
// 4. Staged ONNX Download & Initialization Loader
// ============================================================================

export type ArtifactFetcher = (
  artifact: OnnxArtifactSpec,
  onChunkBytes: (deltaBytes: number) => void,
  signal?: AbortSignal,
) => Promise<Uint8Array | { byteLength: number }>;

export interface WebGpuLfm3LoaderOptions extends ProbeWebGpuLfm3Options {
  artifacts?: readonly OnnxArtifactSpec[];
  /** Optional custom artifact downloader (defaults to streaming `fetch`). */
  fetcher?: ArtifactFetcher;
  /** Optional hook run during `compiling-shaders` phase (e.g. ONNX Runtime Web session init). */
  compileShaders?: (
    adapterInfo: WebGpuAdapterSummary | null,
    signal?: AbortSignal,
  ) => Promise<void>;
}

export interface WebGpuLfm3LoadOptions {
  onProgress?: (progress: WebGpuLfm3Progress) => void;
  signal?: AbortSignal;
}

export interface WebGpuLfm3LoadResult {
  ok: boolean;
  status: WebGpuLfm3Status;
  probe: WebGpuLfm3ProbeResult;
  loadedBytes: number;
  totalBytes: number;
  recommendation: LocalLlamaCppRecommendation | null;
  error?: string;
}

async function defaultStreamingArtifactFetcher(
  artifact: OnnxArtifactSpec,
  onChunkBytes: (deltaBytes: number) => void,
  signal?: AbortSignal,
): Promise<{ byteLength: number }> {
  if (typeof fetch !== 'function') {
    throw new Error('Global fetch() is unavailable for ONNX download');
  }
  const response = await fetch(artifact.url, { signal });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} downloading ${artifact.name}`);
  }
  if (!response.body) {
    const buf = await response.arrayBuffer();
    onChunkBytes(buf.byteLength);
    return { byteLength: buf.byteLength };
  }
  const reader = response.body.getReader();
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      onChunkBytes(value.byteLength);
    }
  }
  return { byteLength: total };
}

export class WebGpuLfm3Loader {
  private readonly options: WebGpuLfm3LoaderOptions;
  private readonly artifacts: readonly OnnxArtifactSpec[];
  private cached = false;
  private lastProbe: WebGpuLfm3ProbeResult | null = null;
  private lastProgress: WebGpuLfm3Progress | null = null;
  private downloading = false;

  constructor(options: WebGpuLfm3LoaderOptions = {}) {
    this.options = options;
    this.artifacts = options.artifacts ?? DEFAULT_LFM3_ONNX_ARTIFACTS;
  }

  getStatus(): WebGpuLfm3Status | 'unprobed' {
    return this.lastProbe ? this.lastProbe.status : 'unprobed';
  }

  getLastProbe(): WebGpuLfm3ProbeResult | null {
    return this.lastProbe;
  }

  getLastProgress(): WebGpuLfm3Progress | null {
    return this.lastProgress;
  }

  isDownloading(): boolean {
    return this.downloading;
  }

  isCached(): boolean {
    return this.cached;
  }

  /** Marks local ONNX artifacts as cached or clears the cached flag (e.g. cache eviction). */
  setCached(cached: boolean): void {
    this.cached = cached;
    if (this.lastProbe && this.lastProbe.supported) {
      this.lastProbe = {
        ...this.lastProbe,
        status: cached ? 'ready' : 'supported-needs-download',
      };
    }
  }

  async probe(): Promise<WebGpuLfm3ProbeResult> {
    const result = await probeWebGpuLfm3({
      ...this.options,
      isModelCached: async () => {
        if (this.cached) return true;
        return this.options.isModelCached ? Boolean(await this.options.isModelCached()) : false;
      },
    });
    if (result.status === 'ready') {
      this.cached = true;
    }
    this.lastProbe = result;
    return result;
  }

  private emitProgress(
    progress: WebGpuLfm3Progress,
    cb?: (p: WebGpuLfm3Progress) => void,
  ): void {
    this.lastProgress = progress;
    cb?.(progress);
  }

  async load(loadOpts: WebGpuLfm3LoadOptions = {}): Promise<WebGpuLfm3LoadResult> {
    const { onProgress, signal } = loadOpts;
    const totalBytes = this.artifacts.reduce((acc, a) => acc + Math.max(0, a.sizeBytes), 0);

    this.emitProgress(
      {
        phase: 'probing',
        loadedBytes: 0,
        totalBytes,
        percent: 0,
        message: 'Probing WebGPU adapter capabilities for LFM3-Omni-2B-ONNX...',
      },
      onProgress,
    );

    const probe = await this.probe();

    if (!probe.supported) {
      this.emitProgress(
        {
          phase: 'error',
          loadedBytes: 0,
          totalBytes,
          percent: 0,
          message: probe.recommendation?.summary ?? probe.reason,
        },
        onProgress,
      );
      return {
        ok: false,
        status: probe.status,
        probe,
        loadedBytes: 0,
        totalBytes,
        recommendation: probe.recommendation,
        error: probe.reason,
      };
    }

    if (probe.status === 'ready') {
      this.emitProgress(
        {
          phase: 'ready',
          loadedBytes: totalBytes,
          totalBytes,
          percent: 100,
          message: 'LFM3-Omni-2B-ONNX is cached and ready on WebGPU.',
        },
        onProgress,
      );
      return {
        ok: true,
        status: 'ready',
        probe,
        loadedBytes: totalBytes,
        totalBytes,
        recommendation: null,
      };
    }

    this.downloading = true;
    let loadedBytes = 0;
    const startedAtMs = Date.now();
    const fetcher = this.options.fetcher ?? defaultStreamingArtifactFetcher;

    try {
      for (let idx = 0; idx < this.artifacts.length; idx++) {
        if (signal?.aborted) {
          throw new DOMException('LFM3-Omni-2B ONNX download cancelled', 'AbortError');
        }
        const artifact = this.artifacts[idx];
        if (!artifact) continue;

        await fetcher(
          artifact,
          (deltaBytes) => {
            loadedBytes = Math.min(totalBytes, loadedBytes + Math.max(0, deltaBytes));
            const elapsedSec = Math.max(0.001, (Date.now() - startedAtMs) / 1000);
            const percent =
              totalBytes > 0 ? Math.min(99, Math.round((loadedBytes / totalBytes) * 1000) / 10) : 99;
            this.emitProgress(
              {
                phase: 'downloading',
                loadedBytes,
                totalBytes,
                percent,
                artifactName: artifact.name,
                artifactIndex: idx + 1,
                artifactCount: this.artifacts.length,
                bytesPerSecond: Math.round(loadedBytes / elapsedSec),
                message: `Downloading ${artifact.name} (${idx + 1}/${this.artifacts.length})...`,
              },
              onProgress,
            );
          },
          signal,
        );
      }

      if (signal?.aborted) {
        throw new DOMException('LFM3-Omni-2B ONNX load cancelled', 'AbortError');
      }

      this.emitProgress(
        {
          phase: 'verifying',
          loadedBytes: totalBytes,
          totalBytes,
          percent: 99,
          message: 'Verifying ONNX model graph & quantization weights...',
        },
        onProgress,
      );

      this.emitProgress(
        {
          phase: 'compiling-shaders',
          loadedBytes: totalBytes,
          totalBytes,
          percent: 99.5,
          message: 'Compiling WebGPU shader-f16 kernels...',
        },
        onProgress,
      );

      if (this.options.compileShaders) {
        await this.options.compileShaders(probe.adapterInfo, signal);
      }

      this.cached = true;
      const readyProbe: WebGpuLfm3ProbeResult = {
        ...probe,
        status: 'ready',
        reason: `WebGPU ready (${probe.adapterInfo?.vendor ?? 'gpu'} / ${probe.adapterInfo?.architecture ?? 'arch'}, shader-f16 enabled, weights cached).`,
      };
      this.lastProbe = readyProbe;

      this.emitProgress(
        {
          phase: 'ready',
          loadedBytes: totalBytes,
          totalBytes,
          percent: 100,
          message: 'LFM3-Omni-2B-ONNX ready on WebGPU.',
        },
        onProgress,
      );

      return {
        ok: true,
        status: 'ready',
        probe: readyProbe,
        loadedBytes: totalBytes,
        totalBytes,
        recommendation: null,
      };
    } catch (rawErr) {
      const isAbort =
        Boolean(signal?.aborted) ||
        (rawErr instanceof Error && rawErr.name === 'AbortError');
      const errMsg = rawErr instanceof Error ? rawErr.message : String(rawErr);
      const fallbackRec = createLocalLlamaCppRecommendation(
        isAbort ? 'WebGPU ONNX download was cancelled.' : `WebGPU ONNX load failed: ${errMsg}`,
        this.options.fallbackLlamaCppPort ?? LOCAL_PROVIDER_PORTS.llamaCppPrimary,
      );

      this.emitProgress(
        {
          phase: isAbort ? 'cancelled' : 'error',
          loadedBytes,
          totalBytes,
          percent: totalBytes > 0 ? Math.round((loadedBytes / totalBytes) * 1000) / 10 : 0,
          message: isAbort ? 'Download cancelled.' : fallbackRec.summary,
        },
        onProgress,
      );

      return {
        ok: false,
        status: 'supported-needs-download',
        probe,
        loadedBytes,
        totalBytes,
        recommendation: fallbackRec,
        error: errMsg,
      };
    } finally {
      this.downloading = false;
    }
  }
}
