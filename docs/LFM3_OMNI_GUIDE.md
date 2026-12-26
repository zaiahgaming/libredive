# Liquid AI `LFM3-Omni-2B` & 2-Model Local Cascade Guide

**`LiquidAI/LFM3-Omni-2B`** (2.17B parameters, 32K context, LFM Open License v1.0) is LibreDive's default **100% free, offline, single-model omni engine**: one `1.33 GiB` local model handles **16 kHz speech in**, **screen vision + Accessibility Tree**, **tool calling**, and **24 kHz LiquidCodec speech out** — even on a CPU-only machine with zero GPU.

For maximum pixel-exact accuracy on dense canvases (Photoshop, Premiere, spreadsheets, legacy UIs), pair it with **`LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0`** (`1.19 GiB`) in LibreDive's **2-Model Local Cascade** — both run simultaneously in **`5.14–5.43 GiB` combined RSS**, achieve **`1.0–3.0 px`** pure pixel grounding error, **`80.0%`** tighter small-target precision with 2-stage `768×768` ROI zoom, **`100%` (3/3)** AX+SoM tool accuracy, and **`26.9×`** warm KV-cache speedup (`555 ms` warm TTFT)!

---

## 1. One-Command Setup (Single Model or 2-Model Local Cascade)

LibreDive ships a turnkey installer/launcher that downloads `ggml-org/llama.cpp` (`b13368` / `v1.2.0-dev`) and GGUF weights into `~/.cache/libredive-lfm3/` (outside git) and verifies `/health` and `/props`:

```bash
# Single-model LFM3-Omni-2B (:9931 — 1.33 GiB disk, 2.18 GiB peak RSS)
./scripts/setup-lfm3.sh

# 2-Model Local Cascade: LFM3-Omni-2B (:9931) + LFM3-VL-2B-QAD-Q4_0 (:9932)
# (2.52 GiB total disk, 5.14–5.43 GiB combined peak RSS — auto-discovered by LibreDive!)
./scripts/setup-lfm3.sh --with-vl

./scripts/setup-lfm3.sh --vl-only       # Start ONLY LFM3-VL-2B (:9932)
./scripts/setup-lfm3.sh --status        # Verify /health, /props, modalities & voices (both ports)
./scripts/setup-lfm3.sh --foreground    # Run primary server attached in foreground (Ctrl+C to stop)
./scripts/setup-lfm3.sh --download-only # Pre-fetch binaries & weights without starting
./scripts/setup-lfm3.sh --stop          # Cleanly stop ALL managed llama-server instances (0 RAM pinned)
```

Verify auto-discovery & live latency anytime from the CLI (empirically verified end-to-end against live `:9931` + `:9932` in [`qa/lfm3/LFM3_AUTODISCOVERY_LIVE_PROOF.md`](../qa/lfm3/LFM3_AUTODISCOVERY_LIVE_PROOF.md) — **`31 ms`** dual-model discovery in **`4.40 GiB`** combined RSS, **`12 ms`** `POST /api/providers/auto-apply`, `0600` config, and `0` leaked secrets):
```bash
libredive providers discover            # Detects :9931 + :9932 in 31 ms -> recommends 2-Model Local Cascade ($0/mo)
libredive providers test --all-local    # Live latency probe across all local runtimes
libredive init --auto                   # Writes 0600 starter config targeting discovered local models
```

Environment overrides supported by `setup-lfm3.sh`:
- `QUANT=Q4_K_M` (Omni quant: `Q4_0`, `Q4_K_M`, `Q8_0`), `VL_QUANT=QAD-Q4_0` (VL quant: `QAD-Q4_0`, `Q4_K_M`, `Q8_0`)
- `HOST=127.0.0.1`, `PORT=9931`, `VL_PORT=9932`, `CTX_SIZE=8192`, `THREADS=<auto>`, `LIBREDIVE_LFM3_CACHE=~/.cache/libredive-lfm3`

---

## 2. Exact `llama.cpp >= v0.8.0` / `b13368` Launch Flags

If you run `llama-server` or `llama serve` manually, **minimum version is `llama.cpp v0.8.0 (b11960+)`** (live-verified on **`b13368`**):

```bash
# Role A (Voice + Fast Intent + 24 kHz TTS) on :9931
llama serve \
  -hf LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M \
  --reasoning off \
  --temp 0 \
  --host 127.0.0.1 \
  --port 9931 \
  -c 8192

# Role C (Optional Dense Pixel Grounder) on :9932
llama-server \
  -m ~/.cache/libredive-lfm3/models/LFM3-VL-2B-QAD-Q4_0.gguf \
  --mmproj ~/.cache/libredive-lfm3/models/mmproj-LFM3-VL-2B-Q8_0.gguf \
  --alias LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0 \
  --reasoning off \
  --temp 0 \
  --host 127.0.0.1 \
  --port 9932 \
  -c 8192 \
  -t $(nproc)
```

### Critical Flags & Why Each Matters

| Flag / Setting | Required Value | Why |
| :--- | :--- | :--- |
| **`--reasoning off`** | Mandatory | `LFM3-Omni-2B` is a **non-reasoning** model (`supports_reasoning_effort: false` in `/props`). Without `--reasoning off`, `llama.cpp` may inject unwanted thinking-tag wrappers that slow down or corrupt tool calls. |
| **`--temp 0`** | Recommended | Deterministic greedy decoding for reliable `desktop_click` / `element_id` tool arguments and pixel coordinates. |
| **`cache_prompt: true`** | Enabled by `LlamaCppAdapter` | Reuses KV cache across turns! Verified live to deliver a **`26.9×` speedup** on consecutive `1280×800` multimodal turns (`14,943 ms` cold → **`555 ms`** warm TTFT, **`97.6%`** token cache hit `1,097/1,124`), and **`93 ms`** warm TTFT on `800×500` OCR. |
| **`stream_options: { include_usage: true }`** | Enabled by `LlamaCppAdapter` | Required so streaming SSE turns return `prompt_tokens`, `completion_tokens`, `cached_tokens`, and `timings` instead of `usage: null`. |
| **`--mmproj`** | Matching projector (`mmproj-LFM3-Omni-2B-Q4_K_M.gguf` / `mmproj-LFM3-VL-2B-Q8_0.gguf`) | Loads vision + audio encoder + LiquidCodec audio decoder (`modalities: { vision: true, video: true, audio: true }` on Omni; `{ vision: true, video: true, audio: false }` on VL). |

---

## 3. Wave 16 Live Diverse Real-World Scenarios (`4 / 4 PASS`, Zero Mocks)

Executed 100% live (`npx tsx qa/lfm3/run_diverse_lfm3_scenarios.mjs`) on 4-core AVX-512 CPU (`5.43 GiB` combined peak RSS for `:9931` + `:9932`). Full report & 4-panel visual proof: [`qa/lfm3/LFM3_DIVERSE_SCENARIOS_REPORT.md`](../qa/lfm3/LFM3_DIVERSE_SCENARIOS_REPORT.md) & [`qa/lfm3/lfm3_diverse_proof.png`](../qa/lfm3/lfm3_diverse_proof.png).

| Live Scenario | Models & Real Packages Exercised | Measured Result (CPU-Only) | Verdict |
| :--- | :--- | :--- | :---: |
| **(a) Guide Mode Visual Sketch Grounding** | `LFM3-Omni-2B` (`:9931`) + `LFM3-VL-2B` (`:9932`) + `@libredive/shared` | **3/3 (`100%`) PASS** across `circle`, `underline`, `spotlight` + parallel `guide_callout`: **`1.0 px`** on Budget `Total $720` (`circle`), **`2.0 px`** on Premiere `Export` (`spotlight`), `100%` inside GT box & Zod schema-valid | **PASS** |
| **(b) Small-Target (`~24×24`) 2-Stage `768×768` ROI Zoom** | `LFM3-VL-2B` (`:9932`) + `extractRoiZoomCrop` + `VisualGrounderAdapter` | Mean error on `2880×1800` Retina `~24×24` targets dropped **`9.4 px → 6.6 px`** (**`29.8%` reduction**); on `23×23` Premiere Lumetri slider knob: **`11.0 px → 2.2 px` (`1.1 pt` logical — `80.0%` tighter!)** | **PASS** |
| **(c) Live `#0A0B0E` Blackout Zone Privacy Proof** | `redactBlackoutZones` (`54 ms`) + `LFM3-Omni-2B` + `LFM3-VL-2B` | Positive control (unredacted) extracted **`3/3` (`100%`)** secrets; after `#0A0B0E` redaction, BOTH `LFM3-Omni-2B` and `LFM3-VL-2B` extracted **`0/3` (`0.0%` leakage)** while reading visible public text | **PASS** |
| **(d) Live `/v1/realtime` 16 kHz Voice & Mid-Speech Barge-In** | `LFM3-Omni-2B` (`ws://.../v1/realtime`) + `Lfm3OmniRealtimeAdapter` | **3/3 diverse 16 kHz speech prompts PASS** — mean WS connect **`3.3 ms`**, mean mid-speech `response.cancel` quiescence **`120.7 ms`** (`81–144 ms`), **`0/3` spurious `turn_complete`**, **`0` errors** | **PASS** |

---

## 4. Live 3-Turn Multi-Step Workflow Proof (`26.9×` KV-Cache + `155 ms` Barge-In)

Executed 100% live (`npx tsx scripts/benchmark-multiturn-lfm3.mjs`) on 4-core AVX-512 CPU (`5.14 GiB` combined RSS) driving real Google Chrome on `Xvfb :102`. Full report: [`qa/lfm3/LFM3_MULTITURN_REPORT.md`](../qa/lfm3/LFM3_MULTITURN_REPORT.md).

| Turn / Stage | Live Models & Runtime | Exact Measured Result | Verdict |
| :--- | :--- | :--- | :---: |
| **Turn 1 — Cold Voice+Vision Read** | `LFM3-Omni-2B` (`:9931`, `cache_prompt: true`) | Pure 16 kHz WAV + `1280×800` PNG (zero text hint): `TTFT 14,943 ms`, `1,092` prompt tok → **`"quarterly-report.md"`** | **PASS** |
| **Turn 1 — Warm KV-Cache Follow-Up** | `LFM3-Omni-2B` (`:9931`, prefix reuse) | **`TTFT 555 ms`** (**`26.9×` faster!**), **`1,097 / 1,124` cached tokens (`97.6%` hit)** → `"STATUS: UNSAVED CHANGES PENDING SAVE"` | **PASS** |
| **Turn 2 — 2-Model Cascade → Physical Click** | `LFM3-Omni-2B` (`:9931`) → `LFM3-VL-2B` (`:9932`) → `xdotool` | Spoken WAV → native `desktop_click({ target_description: "Save Report" })` (`3,550 ms`) → `LFM3-VL-2B` hit `(1072, 704)` inside button → physical click (`287 ms`), DOM confirmed `clickCount: 1, isTrusted: true, "STATUS: REPORT SAVED!"` | **PASS** |
| **Turn 3A — Distant Screenshot Folding** | `foldDistantScreenshots(history, 2)` + `LFM3-Omni-2B` | Folded `3` raw `1280×800` PNGs → **`2` active PNGs (`<= 2`)**; read post-click banner → **`"Saved! isTrusted: true"`** | **PASS** |
| **Turn 3B — Mid-Speech 24 kHz Barge-In** | `Lfm3OmniRealtimeAdapter` (`ws://.../v1/realtime`) | `connect 6 ms`, `TTFT 1,097 ms`, `TTFA 1,457 ms`; injected `response.cancel` mid-speech after `17` audio chunks (`1.52 s` @ 24 kHz) → **`0 ms` local interrupt**, **`155 ms` server audio quiescence** (`2` in-flight chunks drained, **`0` spurious `turn_complete`**) | **PASS** |

---

## 5. Live 2-Model Local Cascade Head-to-Head (`:9931` + `:9932` Simultaneously)

Measured live on 4-core `Intel Xeon Platinum 8581C` AVX-512 (**CPU-only, zero GPU**) across 3 real hard desktop screenshots (`Photo Studio 1024×640`, `Budget & Hike 1024×640`, `OpenAI Skydive macOS 1024×576`). Reproduce with `npx tsx scripts/benchmark-lfm3-vl.mjs`; full report in [`qa/lfm3/LFM3_CASCADE_BENCHMARK.md`](../qa/lfm3/LFM3_CASCADE_BENCHMARK.md).

| Metric | `LFM3-Omni-2B-GGUF:Q4_K_M` (`:9931`) | `LFM3-VL-2B-GGUF:QAD-Q4_0` (`:9932`) |
| :--- | :---: | :---: |
| **Disk Footprint (GGUF + mmproj)** | `1.33 GiB` (`1.05 GiB + 278 MiB`) | `1.19 GiB` (`1,001 MB + 194 MB`) |
| **Peak RSS (Both Live Together = `5.42 GiB`)** | `2.74 GiB` (`2,804.3 MiB`) | `2.68 GiB` (`2,742.9 MiB`) |
| **Pure Pixel Grounding — Budget & Hike (`Total $720`)** | HIT `8.1 px` err `(871, 100)` | **HIT `1.0 px` err `(878, 101)`** (**8.1× tighter**) |
| **Pure Pixel Grounding — Photo Studio (`Reset` link)** | HIT `20.0 px` err `(882, 130)` | **HIT `3.0 px` err `(902, 132)`** (**6.7× tighter**) |
| **AX + SoM Tool Calling (`desktop_click`)** | `2/3` (`67%`) | **`3/3` (`100%`)** |
| **Visual OCR Comprehension** | `2/3` (`67%`) | **`3/3` (`100%`)** |
| **Voice I/O (16 kHz ASR + 24 kHz LiquidCodec TTS)** | **Native (`/v1/realtime` + `/tts`)** | *(Visual specialist only)* |

### Wave 25 Unbroken Live Voice-to-Guide-Sketch + 24 kHz TTS Video Proof (`ALL PASS`)
Recorded continuously on frozen RC `f145ab6` (`npx tsx qa/lfm3/run_voice_guide_video_proof.mjs`) over real `Xvfb :105`, compiled `:43195` hardened daemon, and live `:9931` Omni + `:9932` VL (**`5.01 GiB`** combined RSS):
- **Artifacts:** [`qa/lfm3/LFM3_VOICE_GUIDE_VIDEO_PROOF.md`](../qa/lfm3/LFM3_VOICE_GUIDE_VIDEO_PROOF.md) · [`qa/lfm3/libredive_lfm3_voice_guide_proof.mp4`](../qa/lfm3/libredive_lfm3_voice_guide_proof.mp4) (`106.47 s`, `1440×900` H.264 + real `24,000 Hz` AAC spoken track) · [`qa/lfm3/lfm3_voice_guide_storyboard.png`](../qa/lfm3/lfm3_voice_guide_storyboard.png) (`1920×1140` 6-panel storyboard).
- **Verified Full Loop:** `7.04 s` @ `16 kHz` WAV understood natively in **`5,048 ms`** (zero external ASR) → hardened daemon emitted **`3` live `annotation_upsert` WS events** (`shape: "spotlight"`, highlight, callout) → `LFM3-VL-2B` (`:9932`) grounded `Export Report` at **`5.4 px`** error & `Total $720` at **`22.4 px`** error → live `/v1/realtime` spoke **`7.36 s` @ 24,000 Hz** confirmation (`TTFT 1,604 ms` / `TTFA 2,238 ms`, RMS `0.0404`, `0` errors), muxed directly into the MP4!

### Wave 23 Capstone Unified Live Hardware Benchmark (`5 / 5` Live Gates PASS)
Executed end-to-end on real AVX-512 CPU hardware (`npx tsx qa/lfm3/run_capstone_lfm3_e2e.mjs`) with both cached models running live simultaneously (`:9931` Omni `2.64 GiB` + `:9932` VL `2.45 GiB` = **`5.09 GiB`** combined peak RSS), real compiled `packages/cli/dist/bin.js`, and real hardened `packages/core/dist/cli.js` (`--driver=linux` on `Xvfb :104`):
- **Full Capstone Report:** [`qa/lfm3/LFM3_CAPSTONE_BENCHMARK.md`](../qa/lfm3/LFM3_CAPSTONE_BENCHMARK.md)
  1. `libredive doctor --json`: **`296 ms`** (`pass: 9, warn: 0, fail: 0`), both `:9931` (`21 ms`) & `:9932` (`21 ms`) live, `0600` token verified, `0` leaks.
  2. `libredive providers test --all-local --json`: **`236 ms`** sweeping all **`10 / 10`** local runtimes (`llama-cpp-local` `28 ms`, `llama-cpp-vl` `4 ms`).
  3. Live flat-tool Guide Mode turn: **`3` native `annotation_upsert` WS events** (`shape: "spotlight"` + highlight + callout, `0` WS errors, `0` mutations).
  4. Live `#0A0B0E` blackout privacy proof: **`0 / 3` (`0.0%`)** secrets leaked on BOTH `LFM3-Omni-2B` and `LFM3-VL-2B` while accurately reading visible public text.
  5. Live `SafetyGate` block (`rm -rf /`): **`30 ms`** `HTTP 403` in Act Mode (live WS confirm denied) & immediate `HTTP 403` in Guide Mode (`0` leftovers post-run).

### Live Flat-Tool 2B Guide Mode & Starter Routine Proof (`0 → 3` Native Annotations!)
Executed 100% live (`node qa/lfm3/run_flat_guide_tools_proof.mjs`) against compiled `packages/core/dist/cli.js` (`:43196`, `--driver=linux` on `Xvfb :103`) and live `:9931` `LFM3-Omni-2B` + `:9932` `LFM3-VL-2B` (**`4.75 GiB`** combined RSS):
- **Report:** [`qa/lfm3/LFM3_FLAT_GUIDE_TOOLS_PROOF.md`](../qa/lfm3/LFM3_FLAT_GUIDE_TOOLS_PROOF.md) — exposing flat top-level `GUIDE_HIGHLIGHT_TOOL` + `GUIDE_CALLOUT_TOOL` via `getPlannerToolsForMode('guide')` jumped live 2B Guide Mode output from **`0` annotations** (nested `computer_act` fallback) to **`3` native `annotation_upsert` WS events** (`2× guide_highlight` incl. `shape: "spotlight"` + streaming `guide_callout`, **`0` clicks/mutations**, **`0` WS errors**), alongside live Starter Routine list (`3 ms`), idempotent install (`4 ms`), and execution (`313 ms`, `+4` `circle`/`underline`/callout annotations).

### Live Packaged Electron + `LFM3-Omni-2B` + `LFM3-VL-2B` Full-Loop Proof (`ALL PASS`)
Executed 100% live on `Xvfb :101` (`node qa/lfm3/run_electron_lfm3_live_proof.mjs`) using the self-contained packaged Electron binary (`apps/desktop/release/linux-unpacked/libredive`, booted in **`1,657 ms`**, `ELECTRON_RUN_AS_NODE=1`, `0` uncaught errors, `0` token bytes in `/proc/<pid>/cmdline`) paired with real `:9931` Omni + `:9932` VL (**`4.75 GiB`** combined RSS):
- **Report & Live X11 Screenshot:** [`qa/lfm3/ELECTRON_LFM3_LIVE_PROOF.md`](../qa/lfm3/ELECTRON_LFM3_LIVE_PROOF.md) & [`qa/lfm3/electron_lfm3_live_proof.png`](../qa/lfm3/electron_lfm3_live_proof.png) (`1440×900` showing live floating `Control computer` Skydive Pill over Q4 Release Studio).
- **Verified End-to-End Steps:** `71 ms` authenticated `GET /api/providers/discover` detecting both `:9931` & `:9932` → `30 ms` `POST /api/providers/auto-apply` binding `llama-cpp-vl` → live read-only Guide Mode multimodal turn (`1,951` tokens @ `71.78 tok/s` prefill) → `HTTP 403` `SafetyGate` block of `rm -rf /` in both Guide & Act modes.

### Live Zero-Mock Linux X11 Video Proof
Reproduce with `npx tsx scripts/record-live-lfm3-demo.mjs` (full report: [`qa/lfm3/LIVE_DESKTOP_PROOF_REPORT.md`](../qa/lfm3/LIVE_DESKTOP_PROOF_REPORT.md)):
- Video: [`qa/lfm3/live_lfm3_desktop_demo.mp4`](../qa/lfm3/live_lfm3_desktop_demo.mp4) (`32.93 s`, `1280×800`, H.264 `15 fps`)
- 6-Panel Proof Sheet: [`qa/lfm3/live_lfm3_desktop_proof.png`](../qa/lfm3/live_lfm3_desktop_proof.png)

---

## 6. Verified Wire-Protocol Rules (`b13368` Live Audit)

Every rule below was empirically verified against live `llama-server b13368` (see [`qa/lfm3/LFM3_LIVE_REPORT.md`](../qa/lfm3/LFM3_LIVE_REPORT.md), **8/8 PASS**):

1. **Asymmetric Audio Sample Rates (CRITICAL!):**
   - **Mic Input (`input_audio_buffer.append`):** MUST be **16,000 Hz mono PCM16** (NOT OpenAI's 24 kHz default!). `@libredive/audio` resamples `48k/44.1k → 16k` with a 20-lobe Blackman-sinc filter (**`92.08 dB` SNR**, `123.43 dB` stopband rejection — [`qa/audio/AUDIO_DSP_REPORT.md`](../qa/audio/AUDIO_DSP_REPORT.md)).
   - **Speech Output (`response.output_audio.delta` & `POST /tts`):** Always **24,000 Hz mono PCM16** (LiquidCodec), guarded by `+9 dB` `AcousticEchoGate` and `3.06 ms` p95 ring-buffer cutoff.
2. **Multimodal Part Ordering (`[audio, image]`):**
   - On `LFM3-Omni-2B`, ordering user content parts as `[audio, image]` (rather than `[image, audio]` with no trailing text) prevents premature EOS and yields exact answers with zero text hints while preserving **`97.6%`** KV-cache reuse.
3. **Flat Top-Level Guide Mode Tools for 2B Models (`guide_highlight`, `guide_callout`):**
   - In Guide Mode (`mode === 'guide'`), `@libredive/core` (`getPlannerToolsForMode('guide')`) exposes flat top-level **`guide_highlight`** (`shape: 'box' | 'circle' | 'underline' | 'spotlight'`, `bounds`/`target`, `label`, `color`) and **`guide_callout`** (`text`, `position`, `arrowTo`, `color`) tool schemas alongside `computer_act` — enabling compact 2B models to emit native sketches and callouts directly without deep `actions[]` nesting.
4. **Voice Names (`GET /props.voices`):**
   - `LFM3-Omni-2B` only accepts `voice: "female"` or `voice: "male"` in `session.update`. `Lfm3OmniRealtimeAdapter` automatically clamps unsupported cloud voice IDs (like `"alloy"`).
5. **Images Over `/v1/realtime` vs. HTTP `/v1/chat/completions`:**
   - `llama.cpp b13368` (`server-realtime.cpp`) rejects `conversation.item.create` with `type: "input_image"`. LibreDive injects compact Accessibility Tree context as `input_text` over `/v1/realtime` (`sendScreenContextSummary()`) and routes full multimodal `image_url` + `input_audio` + `tools` turns over HTTP `POST /v1/chat/completions` (verified **`1,487 ms` warm**).
6. **Barge-In Cancellation:**
   - `llama-server` emits `response.done` with `response.status === "cancelled"` (never a separate `response.cancelled` event). LibreDive checks `status === "cancelled"` so mid-speech barge-in reaches quiescence in **`120.7–155 ms`** with **`0` spurious `turn_complete`** events.
7. **Streaming Token Spacing & Resilient Coordinate Parsing:**
   - BPE token deltas carry leading whitespace; LibreDive strips `<tool_call>...</tool_call>` via a stateful streaming filter without calling `.trim()` per chunk.
   - `VisualGrounderAdapter` handles scalar `{"x": 902, "y": 132}`, array `{"x": [315, 163], "y": [165]}`, and quoted numeric string `{"x": "801", "y": "851"}` coordinate JSON emitted by `LFM3-VL-2B`.
8. **2B Model AX-Tree Grounding:**
   - Formatting elements as `id=2 role=button name="Save"` (omitting raw pixel `(x,y)` coordinates by default) achieved **100% accurate `element_id: 2` grounding** across HTTP Vision+AX, Image+Audio+AX, and Realtime Voice turns.

---

## 7. Context Window & Distant Screenshot Folding (32K Guard)

`LFM3-Omni-2B` has a **32K token** maximum context window (compared to 128K on `LFM3-VL-2B`), and LibreDive defaults `llama-server` to `-c 8192` on CPU laptops to keep single-model peak RAM at **`2.18 GiB`** (and dual-model cascade at **`5.14–5.43 GiB`**).

To prevent high-resolution screenshots from exhausting the context window during long sessions, `@libredive/core` enforces **Distant Screenshot Folding** (`foldDistantScreenshots(history, 2)`):
- Keeps at most the **2 most recent screenshots** as live image tokens in the prompt history.
- Folds older screenshot turns into compact 1-line text placeholders (`[Earlier screenshot 1280x800 folded to preserve context window]`).
- Preserves prompt-cache prefix hits (`cache_prompt: true`) while keeping multi-turn sessions fast and bounded.

---

## 8. Alternative Runtimes & Important Caveats

### Ollama / LM Studio / SGLang (Text-Out Only Caveat!)
- `ollama run lfm3-omni`, LM Studio, and SGLang currently produce **text output ONLY** — they do **not** expose LFM3-Omni's 24 kHz LiquidCodec speech output.
- **Only** `llama.cpp >= v0.8.0`, `transformers >= 5.20.2`, `mlx-vlm == 0.8.0`, and `LiquidAI/LFM3-Omni-2B-ONNX` (`onnxruntime-web/webgpu`) output native speech.
- If you run LFM3-Omni or `qwen3-vl:8b` through Ollama/LM Studio, select the `free-local-modular` preset so LibreDive automatically pairs it with local **Kokoro-82M** / **Piper** TTS and **Moonshine v2** STT.

### Apple Silicon (MLX Native Metal)
- Official Liquid AI MLX checkpoints: `LiquidAI/LFM3-Omni-2B-MLX` and `LiquidAI/LFM3-Omni-2B-MLX-bf16`.
- Supported via **`mlx-vlm >= 0.8.0`** for text, image, ASR, and native speech generation, or via `mlx-openai-server` (`http://127.0.0.1:8000/v1`) auto-detected as `mlx-local`.

### In-Browser WebGPU (`LiquidAI/LFM3-Omni-2B-ONNX`)
- `LiquidAI/LFM3-Omni-2B-ONNX` uses plain ONNX graphs from `Liquid4All/onnx-export` — **not** `onnxruntime-genai` and **not** the generic Transformers.js auto-loader.
- `@libredive/audio` (`packages/audio/src/webgpu-lfm3.ts`) provides an honest `navigator.gpu` capability probe (checking `shader-f16`, adapter limits, and memory budget) and staged ONNX progress loader for `onnxruntime-web/webgpu` (`Lfm3OmniForConditionalGeneration`), falling back cleanly to modular browser voice (`Silero VAD` + `Web Speech` / `kokoro-js`) when WebGPU is unavailable.
