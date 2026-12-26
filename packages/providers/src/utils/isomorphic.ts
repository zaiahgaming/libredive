import { createParser, type EventSourceMessage } from 'eventsource-parser';
import type { ProviderConfig } from '@libredive/shared';

// ============================================================================
// Pure Isomorphic Base64 & Binary Helpers (Node 22 + Browser / Vite Safe)
// ============================================================================

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_LOOKUP = new Uint8Array(128).fill(255);
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  // Use globalThis.Buffer in Node if present (fast path) without importing node:buffer
  const maybeBuffer = (globalThis as { Buffer?: { from(u: Uint8Array): { toString(enc: string): string } } }).Buffer;
  if (maybeBuffer && typeof maybeBuffer.from === 'function') {
    return maybeBuffer.from(bytes).toString('base64');
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >> 18) & 63];
    out += BASE64_ALPHABET[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triple >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triple & 63] : '=';
  }
  return out;
}

export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/[\r\n\s]/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  const maybeBuffer = (
    globalThis as {
      Buffer?: { from(str: string, enc: string): Uint8Array };
    }
  ).Buffer;
  if (maybeBuffer && typeof maybeBuffer.from === 'function') {
    const buf = maybeBuffer.from(cleaned, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  let pad = 0;
  if (cleaned.endsWith('==')) pad = 2;
  else if (cleaned.endsWith('=')) pad = 1;

  const byteLen = Math.floor((cleaned.length * 3) / 4) - pad;
  const out = new Uint8Array(Math.max(0, byteLen));
  let outIdx = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = BASE64_LOOKUP[cleaned.charCodeAt(i)] ?? 0;
    const c1 = BASE64_LOOKUP[cleaned.charCodeAt(i + 1)] ?? 0;
    const c2 = cleaned[i + 2] === '=' ? 0 : (BASE64_LOOKUP[cleaned.charCodeAt(i + 2)] ?? 0);
    const c3 = cleaned[i + 3] === '=' ? 0 : (BASE64_LOOKUP[cleaned.charCodeAt(i + 3)] ?? 0);
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < out.length) out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < out.length) out[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < out.length) out[outIdx++] = triple & 0xff;
  }
  return out;
}

export function pcm16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return bytesToBase64(bytes);
}

export function base64ToPcm16(base64: string): Int16Array {
  const bytes = base64ToBytes(base64);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const out = new Int16Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true);
  }
  return out;
}

/**
 * Encodes mono/multi-channel PCM16 little-endian audio into a standard RIFF WAVE byte buffer.
 */
export function encodeWavFromPcm16(
  pcm: Int16Array,
  sampleRateHz: number,
  channels = 1,
): Uint8Array {
  const bytesPerSample = 2;
  const dataByteLength = pcm.length * bytesPerSample;
  const totalLength = 44 + dataByteLength;
  const buffer = new ArrayBuffer(totalLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRateHz, true);
  view.setUint32(28, sampleRateHz * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, 16, true); // Bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(offset, pcm[i] ?? 0, true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

/**
 * Decodes a 16-bit PCM RIFF WAVE byte buffer into Int16Array + sampleRateHz.
 * Falls back to interpreting raw bytes as 24kHz PCM16 if no RIFF header is present.
 */
export function decodeWavToPcm16(
  bytes: Uint8Array,
  fallbackSampleRateHz = 24_000,
): { pcm: Int16Array; sampleRateHz: number } {
  if (bytes.byteLength >= 44) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const riff =
      String.fromCharCode(
        view.getUint8(0),
        view.getUint8(1),
        view.getUint8(2),
        view.getUint8(3),
      ) === 'RIFF';
    const wave =
      String.fromCharCode(
        view.getUint8(8),
        view.getUint8(9),
        view.getUint8(10),
        view.getUint8(11),
      ) === 'WAVE';

    if (riff && wave) {
      let sampleRateHz = fallbackSampleRateHz;
      let offset = 12;
      let dataOffset = 44;
      let dataLength = bytes.byteLength - 44;

      while (offset + 8 <= bytes.byteLength) {
        const chunkId = String.fromCharCode(
          view.getUint8(offset),
          view.getUint8(offset + 1),
          view.getUint8(offset + 2),
          view.getUint8(offset + 3),
        );
        const chunkSize = view.getUint32(offset + 4, true);
        if (chunkId === 'fmt ' && offset + 16 <= bytes.byteLength) {
          sampleRateHz = view.getUint32(offset + 12, true);
        } else if (chunkId === 'data') {
          dataOffset = offset + 8;
          dataLength = Math.min(chunkSize, bytes.byteLength - dataOffset);
          break;
        }
        offset += 8 + chunkSize + (chunkSize % 2);
      }

      const sampleCount = Math.floor(dataLength / 2);
      const pcm = new Int16Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        pcm[i] = view.getInt16(dataOffset + i * 2, true);
      }
      return { pcm, sampleRateHz };
    }
  }

  // Raw PCM16 fallback
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const pcm = new Int16Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    pcm[i] = view.getInt16(i * 2, true);
  }
  return { pcm, sampleRateHz: fallbackSampleRateHz };
}

// ============================================================================
// Environment & URL Helpers
// ============================================================================

export function isNodeRuntime(): boolean {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  return Boolean(proc?.versions?.node);
}

export function resolveEnvVar(name?: string): string | undefined {
  if (!name) return undefined;
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.[name];
}

export function resolveApiKey(config: ProviderConfig): string | undefined {
  if (config.apiKey && config.apiKey.trim().length > 0) {
    return config.apiKey.trim();
  }
  const envVal = resolveEnvVar(config.apiKeyEnvVar);
  return envVal && envVal.trim().length > 0 ? envVal.trim() : undefined;
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function joinUrl(base: string, path: string): string {
  const cleanBase = normalizeBaseUrl(base);
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${cleanBase}${cleanPath}`;
}

/**
 * Redacts API keys, Bearer tokens, query-string credentials, and known runtime secrets
 * from any error message or diagnostic trace so secrets NEVER leak into logs or UI toasts.
 */
export function redactSecrets(
  text: string,
  knownSecrets?: readonly (string | undefined)[],
): string {
  if (!text) return text;
  let safe = text;

  if (knownSecrets) {
    for (const secret of knownSecrets) {
      if (!secret) continue;
      const trimmed = secret.trim();
      if (trimmed.length < 4) continue;
      safe = safe.split(trimmed).join('[REDACTED]');
      const encoded = encodeURIComponent(trimmed);
      if (encoded !== trimmed) {
        safe = safe.split(encoded).join('[REDACTED]');
      }
    }
  }

  // Redact Authorization / Bearer / AWS SigV4 tokens
  safe = safe.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]');
  safe = safe.replace(
    /\b(AWS4-HMAC-SHA256\s+)[^\r\n"'}]+/gi,
    '$1[REDACTED_SIGV4]',
  );
  // Redact query-string keys/tokens (?key=..., &access_token=...)
  safe = safe.replace(
    /([?&](?:key|api_key|apikey|access_token|token)=)[^&\s"'<>]+/gi,
    '$1[REDACTED]',
  );
  // Redact explicit auth header values echoed in error messages
  safe = safe.replace(
    /\b(x-api-key|x-goog-api-key|api-key|authorization|x-amz-security-token)\s*([:=])\s*["']?[^"'\s,;}\]]+["']?/gi,
    '$1$2 [REDACTED]',
  );
  // Redact common provider secret key prefixes
  safe = safe.replace(
    /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-(?:proj-|or-v1-|live-|test-)?[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{8,}|hf_[A-Za-z0-9_-]{8,}|nvapi-[A-Za-z0-9_-]{8,}|xai-[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{16})\b/g,
    '[REDACTED_KEY]',
  );

  return safe;
}

/**
 * Formats an HTTP Retry-After header value (either integer seconds or RFC 7231 HTTP-date)
 * into a standardized tag cleanly parseable by `parseRetryAfterMs()`.
 */
export function formatRetryAfterTag(headerVal: string | null | undefined): string {
  if (!headerVal) return '';
  const trimmed = headerVal.trim();
  if (!trimmed) return '';
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return ` (Retry-After: ${trimmed}s)`;
  }
  return ` (Retry-After: ${trimmed})`;
}

/**
 * Parses a Retry-After duration in milliseconds from either:
 * - Raw header values: `"45"`, `"120"`, `"Sat, 26 Dec 2026 09:00:00 GMT"`
 * - Formatted error messages: `"HTTP 429 (Retry-After: 45s): ..."` or
 *   `"HTTP 429 (Retry-After: Sat, 26 Dec 2026 09:00:00 GMT): ..."`
 */
export function parseRetryAfterMs(
  input?: string | null,
  nowMs: number = Date.now(),
): number | undefined {
  if (!input) return undefined;
  const trimmed = input.trim();
  if (!trimmed) return undefined;

  // Extract from "(Retry-After: ...)" wrapper if present, otherwise inspect raw header value
  const wrapped = /\(\s*retry-after:\s*([^)]+)\)/i.exec(trimmed);
  const candidate = wrapped?.[1]?.trim() ?? (() => {
    const inline = /retry-after:\s*([^\r\n;]+)/i.exec(trimmed);
    return inline?.[1]?.trim() ?? trimmed;
  })();

  // 1. Integer / numeric seconds (e.g., "45", "45s")
  const secMatch = /^(\d+(?:\.\d+)?)s?$/i.exec(candidate);
  if (secMatch?.[1]) {
    const sec = Number.parseFloat(secMatch[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.round(sec * 1000);
    }
    return undefined;
  }

  // 2. RFC 7231 HTTP-date (e.g., "Sat, 26 Dec 2026 09:00:00 GMT")
  const parsedDateMs = Date.parse(candidate);
  if (Number.isFinite(parsedDateMs)) {
    const deltaMs = parsedDateMs - nowMs;
    if (deltaMs > 0) {
      return Math.round(deltaMs);
    }
    // Past or immediate HTTP-date: short minimum 1s cooldown so we don't tight-loop
    return 1_000;
  }

  return undefined;
}

export function createTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('Aborted'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onAbort();
    } else {
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onAbort);
      }
    },
  };
}

// ============================================================================
// Async Event Queue (for WebSocket & Streaming Pipelines)
// ============================================================================

export class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Array<(res: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: item, done: false });
    } else {
      this.buffer.push(item);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined as unknown as T, done: true });
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.buffer.length > 0) {
          const item = this.buffer.shift() as T;
          return Promise.resolve({ value: item, done: false });
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as unknown as T, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      },
      return: (): Promise<IteratorResult<T>> => {
        this.close();
        return Promise.resolve({ value: undefined as unknown as T, done: true });
      },
    };
  }
}

// ============================================================================
// SSE Stream Parser (eventsource-parser v3)
// ============================================================================

export async function* readSseEvents(
  body: ReadableStream<Uint8Array> | null,
  signal?: AbortSignal,
): AsyncIterable<EventSourceMessage> {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const pending: EventSourceMessage[] = [];

  const parser = createParser({
    onEvent(event) {
      pending.push(event);
    },
  });

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        parser.feed(decoder.decode(value, { stream: true }));
        while (pending.length > 0) {
          const ev = pending.shift();
          if (ev) yield ev;
        }
      }
    }
    const tail = decoder.decode();
    if (tail) parser.feed(tail);
    parser.reset({ consume: true });
    while (pending.length > 0) {
      const ev = pending.shift();
      if (ev) yield ev;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors on cancelled stream
    }
  }
}

/**
 * Streams newline-delimited JSON (NDJSON / `application/x-ndjson`) line-by-line
 * using `TextDecoder({ stream: true })` (handles Ollama & custom NDJSON gateways cleanly).
 */
export async function* readNdjsonLines(
  body: ReadableStream<Uint8Array> | null,
  signal?: AbortSignal,
): AsyncIterable<string> {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let carry = '';

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        carry += decoder.decode(value, { stream: true });
        let nl = carry.indexOf('\n');
        while (nl >= 0) {
          const line = carry.slice(0, nl).trim();
          carry = carry.slice(nl + 1);
          if (line.length > 0) yield line;
          nl = carry.indexOf('\n');
        }
      }
    }
    carry += decoder.decode();
    const tail = carry.trim();
    if (tail.length > 0) yield tail;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors
    }
  }
}

// ============================================================================
// Universal Isomorphic WebSocket (Browser globalThis.WebSocket + Lazy Node ws)
// ============================================================================

export interface UniversalWebSocket {
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  onOpen(cb: () => void): void;
  onMessage(cb: (data: string | Uint8Array) => void): void;
  onError(cb: (err: Error) => void): void;
  onClose(cb: (code: number, reason: string) => void): void;
}

export interface UniversalWebSocketOptions {
  headers?: Record<string, string>;
  protocols?: string[];
}

export async function createUniversalWebSocket(
  url: string,
  opts: UniversalWebSocketOptions = {},
): Promise<UniversalWebSocket> {
  const hasHeaders = Boolean(opts.headers && Object.keys(opts.headers).length > 0);

  // In Node, when custom headers are provided (e.g. Authorization: Bearer) or globalThis.WebSocket is absent,
  // lazily load `ws` with an indirect specifier so Vite browser builds never bundle `ws`.
  if (isNodeRuntime() && (hasHeaders || typeof globalThis.WebSocket !== 'function')) {
    const wsModuleSpecifier = 'ws';
    const wsMod = (await import(/* @vite-ignore */ wsModuleSpecifier)) as {
      default?: new (
        addr: string,
        protocols?: string | string[],
        options?: { headers?: Record<string, string> },
      ) => NodeLikeWs;
      WebSocket?: new (
        addr: string,
        protocols?: string | string[],
        options?: { headers?: Record<string, string> },
      ) => NodeLikeWs;
    };
    const WsCtor = wsMod.default ?? wsMod.WebSocket;
    if (!WsCtor) {
      throw new Error('Failed to load Node `ws` WebSocket constructor');
    }
    const raw =
      opts.protocols && opts.protocols.length > 0
        ? new WsCtor(url, opts.protocols, { headers: opts.headers })
        : new WsCtor(url, undefined, { headers: opts.headers });

    return wrapNodeWs(raw);
  }

  if (typeof globalThis.WebSocket !== 'function') {
    throw new Error('No WebSocket implementation available in this runtime');
  }

  const raw =
    opts.protocols && opts.protocols.length > 0
      ? new globalThis.WebSocket(url, opts.protocols)
      : new globalThis.WebSocket(url);
  raw.binaryType = 'arraybuffer';

  return wrapStandardWs(raw);
}

interface NodeLikeWs {
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

function wrapNodeWs(raw: NodeLikeWs): UniversalWebSocket {
  return {
    get readyState() {
      return raw.readyState;
    },
    send(data) {
      raw.send(data);
    },
    close(code, reason) {
      raw.close(code, reason);
    },
    onOpen(cb) {
      raw.on('open', () => cb());
    },
    onMessage(cb) {
      raw.on('message', (data: unknown, isBinary?: unknown) => {
        if (typeof data === 'string') {
          cb(data);
        } else if (data instanceof Uint8Array) {
          if (isBinary) {
            cb(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          } else {
            cb(new TextDecoder('utf-8').decode(data));
          }
        } else if (data instanceof ArrayBuffer) {
          if (isBinary) {
            cb(new Uint8Array(data));
          } else {
            cb(new TextDecoder('utf-8').decode(new Uint8Array(data)));
          }
        } else if (Array.isArray(data)) {
          const total = data.reduce((sum, part) => sum + (part as Uint8Array).byteLength, 0);
          const merged = new Uint8Array(total);
          let offset = 0;
          for (const part of data as Uint8Array[]) {
            merged.set(part, offset);
            offset += part.byteLength;
          }
          cb(isBinary ? merged : new TextDecoder('utf-8').decode(merged));
        }
      });
    },
    onError(cb) {
      raw.on('error', (err: unknown) => {
        cb(err instanceof Error ? err : new Error(String(err)));
      });
    },
    onClose(cb) {
      raw.on('close', (code: unknown, reason: unknown) => {
        const reasonStr =
          reason instanceof Uint8Array
            ? new TextDecoder('utf-8').decode(reason)
            : String(reason ?? '');
        cb(typeof code === 'number' ? code : 1000, reasonStr);
      });
    },
  };
}

function wrapStandardWs(raw: WebSocket): UniversalWebSocket {
  return {
    get readyState() {
      return raw.readyState;
    },
    send(data) {
      raw.send(data);
    },
    close(code, reason) {
      raw.close(code, reason);
    },
    onOpen(cb) {
      raw.addEventListener('open', () => cb());
    },
    onMessage(cb) {
      raw.addEventListener('message', (ev) => {
        if (typeof ev.data === 'string') {
          cb(ev.data);
        } else if (ev.data instanceof ArrayBuffer) {
          cb(new Uint8Array(ev.data));
        } else if (typeof Blob !== 'undefined' && ev.data instanceof Blob) {
          void ev.data.arrayBuffer().then((buf) => cb(new Uint8Array(buf)));
        }
      });
    },
    onError(cb) {
      raw.addEventListener('error', () => {
        cb(new Error('WebSocket transport error'));
      });
    },
    onClose(cb) {
      raw.addEventListener('close', (ev) => {
        cb(ev.code, ev.reason);
      });
    },
  };
}

export function waitForWsOpen(ws: UniversalWebSocket, timeoutMs = 10_000): Promise<void> {
  if (ws.readyState === 1) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`WebSocket open timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    ws.onOpen(() => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    });
    ws.onError((err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    ws.onClose((code, reason) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`WebSocket closed before open (${code}): ${reason}`));
      }
    });
  });
}

// ============================================================================
// Concurrency Semaphore (Used by Ollama maxConcurrency: 1 queue)
// ============================================================================

export class AsyncSemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {
    if (maxConcurrency < 1) {
      throw new Error(`maxConcurrency must be >= 1, received ${maxConcurrency}`);
    }
  }

  async acquire(): Promise<() => void> {
    if (this.active < this.maxConcurrency) {
      this.active++;
      return () => this.release();
    }
    await new Promise<void>((resolve) => {
      this.queue.push(resolve);
    });
    this.active++;
    return () => this.release();
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }

  get inFlightCount(): number {
    return this.active;
  }

  get queuedCount(): number {
    return this.queue.length;
  }
}
