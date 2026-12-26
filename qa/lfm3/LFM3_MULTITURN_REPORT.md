# Wave 13B Real 3-Turn Live Multi-Step Workflow, KV-Cache Warmup & Mid-Speech Barge-In Proof

> **Verification Date:** December 26, 2026 (`2026-12-26T08:15:04.257Z`)  
> **Overall Result:** **`ALL PASSED (true)`** — 100% Real Local Inference + 100% Real Linux X11 + Zero Mocks + Zero Fallbacks  
> **Runtime:** Official `ggml-org/llama.cpp v1.2.0-dev (b13368, commit 7b923e60a)` Linux x64 CPU (4 vCPUs, AVX-512, CPU-only, `n_ctx=8192`, `--reasoning off --temp 0`)  
> **Live Models Booted Simultaneously (`./scripts/setup-lfm3.sh --with-vl`):**
> - **Port `:9931` (Omni Voice / Multimodal Planner / 24 kHz Realtime TTS):** `LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M` — booted from cache in **3 s**, peak RSS **2,746.9 MiB (`2.68 GiB`)**
> - **Port `:9932` (Dense Pixel Grounder):** `LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0` — booted from cache in **6 s**, peak RSS **2,512.7 MiB (`2.45 GiB`)**
> - **Combined Dual-Model Footprint:** **5,259.6 MiB (`5.14 GiB`) peak RSS** (`0` RAM pinned post-run)  
> **Live OS & Browser Stack:** Real `Xvfb :102` (`1280×800×24`) + `openbox` + live Google Chrome kiosk app (`http://127.0.0.1:43199/`) + real `@libredive/driver` (`LinuxDesktopDriver` `x11grab` capture & physical `xdotool` Bézier mouse click) + real `@libredive/providers` (`LlamaCppAdapter`, `Lfm3OmniRealtimeAdapter`, `VisualGrounderAdapter`, `foldDistantScreenshots`)  
> **Reproducible Artifacts:**
> - Runner script: [`scripts/benchmark-multiturn-lfm3.mjs`](../../scripts/benchmark-multiturn-lfm3.mjs) (`npx tsx scripts/benchmark-multiturn-lfm3.mjs`)
> - Structured JSON proof: [`qa/lfm3/multiturn-results.json`](./multiturn-results.json)
> - Full stdout capture: [`qa/lfm3/multiturn-run.log`](./multiturn-run.log)

---

## 1. Executive Summary

LibreDive executed a **consecutive 3-turn multimodal desktop workflow** end-to-end on real cached `LFM3-Omni-2B` + `LFM3-VL-2B` and real Chromium on `Xvfb :102` with **zero mocks and zero hardcoded fallbacks**:

| Stage | Models / Components Exercised | Key Measured Latencies & Tokens | Verified Real Output | Verdict |
| :--- | :--- | :--- | :--- | :---: |
| **Dual-Model Boot** | `./scripts/setup-lfm3.sh --with-vl` | Omni `:9931` ready in **`3 s`** (`2.68 GiB` RSS); VL `:9932` ready in **`6 s`** (`2.45 GiB` RSS) | Both `/health` `ok`, full `/props` verified | **PASS** |
| **Turn 1 — Cold Read** | `LFM3-Omni-2B` (`:9931`, `cache_prompt: true`, `temp: 0`) | **TTFT `14,943 ms`** / total `15,237 ms` (`1,092` prompt tok, `0` cached, `6` out tok) | Pure 16 kHz WAV (`"What is the report title on screen?"`) + `1280×800` PNG (zero text hint) -> **`"quarterly-report.md"`** | **PASS** |
| **Turn 1 — Warm KV-Cache** | `LFM3-Omni-2B` (`:9931`, prefix reuse on same slot) | **TTFT `555 ms`** / total `1,406 ms` (**`26.9×` speedup!**, **`1,097 / 1,124` cached tokens = `97.6%` hit**) | Follow-up banner check -> **`"STATUS: UNSAVED CHANGES PENDING SAVE"`** | **PASS** |
| **Turn 2A — Voice Intent** | `LFM3-Omni-2B` (`:9931`) + `UNIVERSAL_DESKTOP_TOOLS` | Total **`3,550 ms`** (`273` prompt tok, `21` out tok) | 16 kHz WAV (`"Click the Save Report button."`) -> native OpenAI tool call **`desktop_click({ target_description: "Save Report" })`** | **PASS** |
| **Turn 2B — Pixel Grounding** | `LFM3-VL-2B` (`:9932`) + `VisualGrounderAdapter` | Total **`20,884 ms`** (CPU-only `1280×800` dense frame) | Grounded **`(1072, 704)`** inside Save Report rect `[929..1122, 653..712]` (`gtCenter: (1026, 683)`, `dist: 50.6 px`, **`insideBtn: true`**) | **PASS** |
| **Turn 2C — Physical X11 Click** | `LinuxDesktopDriver.click(1072, 704)` (`xdotool`) | Click latency **`287 ms`** (`driverOk: true`) | Live Chromium DOM verified **`clickCount: 1`**, **`isTrusted: true`**, **`lastClickCoords: (1072, 704)`**, banner **`"STATUS: REPORT SAVED!"`** | **PASS** |
| **Turn 3 — Context Folding** | `foldDistantScreenshots(history, 2)` | `3` raw `1280×800` PNGs -> **`2` active PNGs (`<= 2`)** | Turn 1 image folded to `"[Earlier screenshot 1280x800 folded to preserve context window]"` | **PASS** |
| **Turn 3A — Post-Click Verify** | `LFM3-Omni-2B` (`:9931`) on folded 3-turn history | **TTFT `28,979 ms`** / total `29,453 ms` (`2,205` prompt tok, `9` out tok) | 16 kHz WAV (`"Confirm it saved out loud."`) + post-click PNG -> **`"Saved! isTrusted: true"`** | **PASS** |
| **Turn 3B — 24 kHz Speech + Barge-In** | `Lfm3OmniRealtimeAdapter` (`ws://127.0.0.1:9931/v1/realtime`) | Connect **`6 ms`**, TTFT **`1,097 ms`**, TTFA **`1,457 ms`**, **`interrupted` in `0 ms`**, **audio quiescence `155 ms`** (`2` in-flight chunks) | Cancelled mid-speech after **`17` audio chunks (`3` voiced, `1.52 s` @ 24 kHz, RMS `0.0168`)**: `"I confirmed that quarterly-report.md is saved by checking the"` — **`interruptedCount: 1`**, **`spuriousTurnComplete: false`**, **`errors: []`** | **PASS** |
| **Process & RAM Cleanup** | `./scripts/setup-lfm3.sh --stop` + child teardown | Verified via `ps aux` & `ps -eo stat` | **`0` `llama-server`**, **`0` `Xvfb :102`**, **`0` `openbox`**, **`0` Chrome**, **`0` zombies**, **`0` RAM pinned** | **PASS** |

---

## 2. Detailed Turn-by-Turn Proof

### 2.1 Turn 1 — Pure Voice + Vision Comprehension & 26.9× KV-Cache Speedup

- **Live X11 Screen:** Google Chrome kiosk (`1280×800`) on `DISPLAY=:102` displaying `Report Title: quarterly-report.md`, amber banner `STATUS: UNSAVED CHANGES`, click telemetry (`0` clicks), and blue `Save Report` button at `{ x: 929, y: 653, width: 193, height: 59 }`.
- **Live Audio Input:** Real 16,000 Hz mono PCM16 WAV (`turn1_title_16k.wav`, `2.56 s`): *"What is the report title on screen?"* — sent alongside the raw `1280×800` PNG with **zero text hint** in the user message.
- **Cold Prefill (`cache_prompt: true`, `temp: 0`):**
  - `TTFT`: **`14,943 ms`** | `Total`: **`15,237 ms`** | `Prompt tokens`: **`1,092`** (`cachedInputTokens: 0`) | `Output tokens`: **`6`**
  - Exact model output: **`"quarterly-report.md"`** (`readTitleOk: true`)
- **Warm KV-Cache Follow-Up (immediately reusing Turn 1's multimodal prefix on the same `llama-server` slot):**
  - `TTFT`: **`555 ms`** (**`26.9×` faster** than cold prefill!) | `Total`: **`1,406 ms`**
  - `Prompt tokens`: **`1,124`** | **`cachedInputTokens`: `1,097`** (**`97.6%` KV-cache hit rate** — only `27` incremental tokens evaluated!)
  - Exact model output: **`"STATUS: UNSAVED CHANGES PENDING SAVE"`**

### 2.2 Turn 2 — 2-Model Local Cascade (`LFM3-Omni-2B` -> `LFM3-VL-2B`) -> Physical `xdotool` Click

1. **Stage 2A — Spoken Command to Native Tool Call (`LFM3-Omni-2B :9931`):**
   - Input: Real 16 kHz WAV (`turn2_save_16k.wav`): *"Click the Save Report button."* + `UNIVERSAL_DESKTOP_TOOLS` (`desktop_click`).
   - Output (`3,550 ms`, `273` in / `21` out tokens):
     ```json
     {
       "id": "8LQu9oDSj1eFLSYKOpHefsMDu7HsuclN",
       "name": "desktop_click",
       "arguments": {
         "target_description": "Save Report"
       }
     }
     ```
   - Zero hardcoded fallback — `target_description` (`"Save Report"`) flowed directly into Stage 2B as `"blue Save Report button"`.
2. **Stage 2B — Pure Pixel Grounding (`LFM3-VL-2B :9932` via `VisualGrounderAdapter`):**
   - Input: Live `1280×800` X11 PNG + `"blue Save Report button"` (`normalized-1000` coordinate space, no AX tree).
   - Output (`20,884 ms` on 4-core CPU): **`(1072, 704)`** — cleanly inside the live `Save Report` button bounding box `[929..1122, 653..712]` (`gtCenter: (1026, 683)`, distance `50.6 px`, **`insideBtn: true`**).
3. **Stage 2C — Physical OS Actuation (`LinuxDesktopDriver` + Live Chromium DOM):**
   - Dispatched real `driver.click(1072, 704, { button: 'left', clicks: 1 })` via `xdotool` Bézier motion on `DISPLAY=:102` in **`287 ms`** (`driverOk: true`).
   - Verified directly from Chromium's live `/dom-state` event listener:
     ```json
     {
       "ready": true,
       "clickCount": 1,
       "lastClickTrusted": true,
       "statusText": "STATUS: REPORT SAVED!",
       "lastClickCoords": { "x": 1072, "y": 704 },
       "lastClickAtIso": "2026-12-26T08:14:27.929Z"
     }
     ```

### 2.3 Turn 3 — Distant Screenshot Folding (`<= 2` Active Frames) + Live `/v1/realtime` 24 kHz Mid-Speech Barge-In

1. **Distant Screenshot Folding (`foldDistantScreenshots(history, 2)`):**
   - After appending Turn 3's post-click `1280×800` screenshot, raw message history contained **`3`** full `1280×800` PNG images.
   - `foldDistantScreenshots(history, 2)` folded Turn 1's oldest frame into `"[Earlier screenshot 1280x800 folded to preserve context window]"`, strictly capping active screenshots at **`2` (`<= 2` verified)** before sending the 3-turn history to `LFM3-Omni-2B`.
2. **Stage 3A — Post-Click Visual + Spoken Confirmation Read (`LFM3-Omni-2B :9931`):**
   - Input: Folded 3-turn history + real 16 kHz WAV (`turn3_confirm_16k.wav`): *"Confirm it saved out loud."* + updated post-click `1280×800` PNG showing green `"STATUS: REPORT SAVED!"`, `"isTrusted: true"`, and `"Saved ✓"`.
   - Output (`TTFT: 28,979 ms`, `total: 29,453 ms`, `2,205` prompt tokens, `9` output tokens): **`"Saved! isTrusted: true"`** (`sawSaved: true`).
3. **Stage 3B — Live `/v1/realtime` 24 kHz LiquidCodec Speech & Mid-Speech Barge-In (`response.cancel`):**
   - Connected to `ws://127.0.0.1:9931/v1/realtime` in **`6 ms`** (`sessionReadyCount: 1`, `errors: []`).
   - First output text delta (`TTFT`): **`1,097 ms`**; first 24 kHz PCM16 audio chunk (`TTFA`): **`1,457 ms`**.
   - Streamed real 24,000 Hz mono PCM16 confirmation speech until **`17` audio chunks (`>= 10`)** and **`3` voiced chunks** (RMS `> 0.015`) were actively playing, then injected **`rt.interruptResponse()`** (`response.cancel` + `input_audio_buffer.clear`).
   - **Exact Barge-In Telemetry (observed across a full `2,500 ms` post-cancel quiet window):**
     - Local `interrupted` event latency: **`0 ms`** (`interruptedCount: 1`)
     - Server audio quiescence latency (last in-flight chunk -> complete silence): **`155 ms`** (`2` in-flight WebSocket chunks drained, `0` thereafter)
     - Spurious `turn_complete` emitted after cancel: **`false` (`0` spurious events!)**
     - Clean mid-sentence cutoff transcript: **`"I confirmed that quarterly-report.md is saved by checking the"`**
     - Captured 24 kHz PCM16 before stop: **`36,480` samples (`1.52 s` @ 24,000 Hz)**, **RMS `0.0168`** (verified active audible vocal waveform).

---

## 3. Production Insights Uncovered by Live Multi-Turn Testing

Running 100% real inference on `llama.cpp b13368` surfaced three subtle behaviors that mocked tests never encounter:

1. **Multimodal Part Order on `LFM3-Omni-2B` (`[audio, image]` vs `[image, audio]`):** When a user turn contains `[image, audio]` with no trailing text part, `LFM3-Omni-2B` can prematurely emit EOS after `"The report title on screen is"` (`8` tokens). Ordering `[audio, image]` (or appending a short text cue) resolves this completely — yielding exact `"quarterly-report.md"` with zero text hints and preserving **97.6% (`1,097/1,124`) KV-cache reuse** on follow-ups.
2. **Native `desktop_click` Tool Calling Eliminates `<tool_call>` XML Stripping:** Asking `LFM3-Omni-2B` for raw action JSON without a `tools` schema causes it to wrap output in `<tool_call><function=click>...</tool_call>`, which `LlamaCppAdapter`'s spoken-text XML stripper removes. Passing `UNIVERSAL_DESKTOP_TOOLS` (`desktop_click`) triggers clean, native OpenAI `tool_calls` (`desktop_click({ target_description: "Save Report" })`) every time.
3. **Follow-Up Improvement for `VisualGrounderAdapter` (`packages/providers/src/grounding/cascade.ts`):** When a target description includes inner double quotes (e.g., `blue "Save Report" button`), `LFM3-VL-2B` returned `{"x": "801", "y": "851", "confidence": 0.9}` — which decodes to **`(1025.3, 680.8)` (`2.3 px` from dead center `(1026, 683)`!)**, but `cascade.ts` currently rejects string-quoted numbers. Coercing numeric strings (`Number(val)`) in `VisualGrounderAdapter` will unlock even tighter (`~2 px`) accuracy across arbitrary quoted button labels.

---

## 4. Post-Run Resource & Process Cleanup Verification

Immediately after `scripts/benchmark-multiturn-lfm3.mjs` completed, cleanup was verified directly on the VM:

- `./scripts/setup-lfm3.sh --stop` terminated both `llama-server` PIDs (`313634` on `:9931`, `313664` on `:9932`).
- `Xvfb :102`, `openbox`, Google Chrome (`--user-data-dir=/tmp/libredive-multiturn-chrome`), and temp profile directory were cleanly torn down.
- Post-run audit confirmed: **`0` `llama-server` processes**, **`0` `Xvfb :102`**, **`0` `openbox`**, **`0` Chrome processes**, **`0` zombie processes**, and **`0 MiB` RAM pinned**.
