/**
 * @libredive/audio
 *
 * 100% browser / Electron / Vite-safe real-time audio engine for LibreDive:
 * - Real-time 16 kHz PCM16 mic streamer (inline Blob-URL AudioWorklet + anti-aliased resampler + 4-band EQ + zero-silent-burn VAD)
 * - Adaptive ambient noise-floor calibrator (400 ms window) & +9 dB acoustic echo gate for 24 kHz TTS playback
 * - Zero-dependency streaming fuzzy/phonetic wake-phrase detector ("hey skydive" / "hey libredive" / custom + 10s grace window)
 * - Zero-glitch 24 kHz streaming speech playback ring buffer (<5 ms barge-in cutoff)
 * - 7 procedural Skydive Liquid-Glass UI sound effects (<= -12 dBFS, click-free, pure-TS offline renderer)
 * - Honest WebGPU LFM3-Omni-2B-ONNX capability probe & staged progress loader
 */

export * from './pcm-utils.js';
export * from './mic-capture.js';
export * from './pcm-player.js';
export * from './sfx.js';
export * from './webgpu-lfm3.js';
export * from './calibrator.js';
export * from './wake-word.js';
