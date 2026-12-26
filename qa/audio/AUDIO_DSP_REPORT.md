# `@libredive/audio` — Real DSP Pipeline Verification Report (Wave 17)

- **Harness:** `qa/audio/verify_dsp_pipeline.mjs` (raw metrics saved in `qa/audio/dsp-results.json`)
- **Bundle Verification:** Bundled `packages/audio/src/index.ts` via `esbuild` targeting strict `platform: 'browser'` (`264,062` bytes ESM, **0 `node:*` imports**, zero mocks).
- **Overall Result:** **100% PASS** — all DSP benchmarks, unit tests (`43/43`), and strict TypeScript checks (`0` errors) verified.

---

## 1. Real DSP Defect Found & Fixed During Wave 17

### Defect: Upper-Passband Droop (4.5–6.5 kHz) in 8-Lobe Blackman-Sinc Resampler
During initial execution of `verify_dsp_pipeline.mjs`, the real multi-tone (`300 + 1000 + 3000 + 5500 Hz`) and logarithmic passband chirp (`100 Hz → 6500 Hz`) measurements exposed upper-band roll-off caused by the original 8-lobe Blackman-sinc transition bandwidth (`L = 49` taps at 48 kHz, transition half-width `±2.69 kHz` around `7040 Hz` started attenuating sibilant consonants above `4.35 kHz`):

| Metric | Before Fix (`lobes=8, fc=0.88·Nyq`) | After Fix (`lobes=20, fc=0.925·Nyq`) | Delta |
| --- | ---: | ---: | ---: |
| `48k → 16k` Multi-Tone Batch SNR (`300/1k/3k/5.5k Hz`) | `36.82 dB` | **`92.08 dB`** | **+55.26 dB** |
| `48k → 16k` Streaming 128-Sample Quanta SNR | `36.82 dB` | **`92.08 dB`** | **+55.26 dB** |
| `48k → 16k` Passband Log Chirp (`100 Hz → 6.5 kHz`) SNR | `33.11 dB` | **`92.52 dB`** | **+59.41 dB** |
| `44.1k → 16k` Non-Integer Ratio Multi-Tone SNR | `38.33 dB` | **`90.55 dB`** | **+52.22 dB** |
| Stopband Aliasing Rejection @ `9.5 kHz` | `58.03 dB` | **`81.91 dB`** | **+23.88 dB** |
| Stopband Aliasing Rejection @ `11.0 kHz` | `75.48 dB` | **`92.61 dB`** | **+17.13 dB** |
| Stopband Aliasing Rejection @ `12.0 kHz` | `79.33 dB` | **`120.64 dB`** | **+41.31 dB** |
| Stopband Aliasing Rejection @ `15.0 kHz` | `90.08 dB` | **`111.57 dB`** | **+21.49 dB** |
| Stopband Aliasing Rejection @ `19.0 kHz` | `99.66 dB` | **`123.43 dB`** | **+23.77 dB** |
| Stopband Log Chirp (`9 kHz → 22 kHz`) Rejection | `58.99 dB` | **`91.92 dB`** | **+32.93 dB** |

**Fix Applied:** Upgraded default filter order in `packages/audio/src/pcm-utils.ts` (`resampleFloat32AntiAliased`, `StreamingAntiAliasedResampler`) and inline Blob-URL `AudioWorkletProcessor` in `packages/audio/src/mic-capture.ts` from `sincLobes = 8, cutoffFraction = 0.88` to `sincLobes = 20, cutoffFraction = 0.925` (`7400 Hz` `-6 dB` cutoff for `16 kHz`), plus added regression test coverage in `packages/audio/src/__tests__/mic-capture.test.ts`.

---

## 2. Zero-Silent-Burn VAD & `AdaptiveNoiseCalibrator` (24-Second Realistic Mix)

Synthesized a continuous 24-second `48 kHz` recording containing ambient room HVAC + modulated background music (`-38.44 dBFS`), 3 multi-syllable human speech utterances, natural pauses, and **58 mechanical keyboard clacks** (including rapid `~7.7 keys/sec` typing bursts), streamed live through `StreamingAntiAliasedResampler` (128-sample Web Audio quanta) → `AdaptiveNoiseCalibrator` (`400 ms` window) → `VoiceActivityDetector` (`20 ms` frames):

| Metric | Measured Result | Target | Status |
| --- | ---: | ---: | :---: |
| Calibrated Ambient Floor | `-38.44 dBFS` | — | — |
| Adapted Speech Threshold | `0.0396 RMS` | — | — |
| Frame-Level Precision | **`100.00%`** (`TP=296, FP=0`) | `>= 94%` | PASS |
| Frame-Level Recall | **`99.00%`** (`FN=3`, onset frames only) | `>= 92%` | PASS |
| F1 Score | **`99.50%`** | `>= 93%` | PASS |
| Mechanical Keyboard-Clack Rejection | **`100.00%`** (`0 / 169` clack frames FP) | `>= 95%` | PASS |
| Silence-Burn Token Reduction | **`74.89%`** (`296 / 1179` frames sent) | `>= 60%` | PASS |

---

## 3. `AcousticEchoGate` (+9 dB) & Human Barge-In Cutoff Latency (`< 5 ms`)

Synthesized `2.0 s` of formant-rich `24 kHz` AI TTS speech, passed it through a 4-tap acoustic room impulse response (`10 ms` direct path + `22 ms` desk bounce + `45 ms` wall reflection + `80 ms` late tail, downsampled to `16 kHz`), and evaluated `AcousticEchoGate` + `PcmStreamPlayer.stopImmediately()`:

| Metric | Measured Result | Target | Status |
| --- | ---: | ---: | :---: |
| AI TTS Echo Frames Evaluated | `108` | — | — |
| False Barge-Ins During TTS + Reverb Tail | **`0`** (`100.00%` rejected) | `0` | PASS |
| Real Loud Human Barge-In Detected | **`true`** (at `t = 860 ms`, `+25.25 dB` margin) | `true` | PASS |
| `stopImmediately()` Wall-Clock Latency | **`0.187 ms`** | `< 5 ms` | PASS |
| Exponential Gain Ramp Fade Duration | **`3.000 ms`** (`→ 0.0001` `-80 dB`) | `< 5 ms` | PASS |
| Max Queued Source Hard-Stop Delta | **`3.500 ms`** (`44 / 44` sources flushed) | `< 5 ms` | PASS |
| Post-Barge-In Active Sources | **`0`** | `0` | PASS |

---

## 4. Procedural Skydive Liquid-Glass Chimes (All 7 Offline Waveforms @ `44.1 kHz`)

| Chime ID | Duration | Peak (Linear) | Peak (dBFS) | RMS (dBFS) | DC Offset | Max Step Δ | Spectral Centroid | Click-Free & Non-Clipped |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| `listenStart` | `280.0 ms` | `0.2200` | `-13.15 dBFS` | `-26.75 dBFS` | `+1.98e-6` | `0.0421` | `1013.7 Hz` | PASS |
| `listenStop` | `250.0 ms` | `0.2000` | `-13.98 dBFS` | `-26.79 dBFS` | `-1.50e-7` | `0.0227` | `524.7 Hz` | PASS |
| `cloudBudSubmit` | `280.0 ms` | `0.2100` | `-13.56 dBFS` | `-28.29 dBFS` | `+2.48e-6` | `0.0270` | `1607.2 Hz` | PASS |
| `actionClick` | `22.0 ms` | `0.1800` | `-14.89 dBFS` | `-28.03 dBFS` | `-4.56e-5` | `0.0340` | `1097.6 Hz` | PASS |
| `guideCallout` | `240.0 ms` | `0.2100` | `-13.56 dBFS` | `-29.22 dBFS` | `-2.48e-6` | `0.0321` | `883.7 Hz` | PASS |
| `safetyConfirm` | `340.0 ms` | `0.2300` | `-12.77 dBFS` | `-26.11 dBFS` | `+3.93e-7` | `0.0373` | `893.8 Hz` | PASS |
| `emergencyStop` | `180.0 ms` | `0.2350` | `-12.58 dBFS` | `-28.29 dBFS` | `-3.04e-4` | `0.0063` | `76.4 Hz` | PASS |

All 7 chimes satisfy: peak `<= -12 dBFS`, `|DC offset| < 0.00031`, `0` NaN/Infinity, `0` clipping, `startSample === 0`, `endSample === 0`, and smooth raised-cosine attack/release envelopes.

---

## 5. Streaming Wake-Phrase Sanity Check

- `"Hay sky dive, boost Vibrance to +35"` → matched `hey skydive` (`similarity = 0.965`), stripped cleanly to `"boost Vibrance to +35"`.
- Follow-up `"now zoom in 200 percent"` at `t + 4.5 s` → matched via `active-window` (`10 s` grace period).
- Post-expiry `"hey google play jazz"` at `t + 15.0 s` → rejected (`matched = false`).

---

## 6. Verification Commands Executed

```bash
node qa/audio/verify_dsp_pipeline.mjs
npm run typecheck --workspace=@libredive/audio
npm test --workspace=@libredive/audio
```
