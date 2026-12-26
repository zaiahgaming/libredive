# Wave 16 Live Diverse `LFM3-Omni-2B` + `LFM3-VL-2B` Real-World Scenarios Report

> **Verification Date:** December 26, 2026 (`2026-12-26T08:59:58.794Z`)  
> **Overall Result:** **`4 / 4 SCENARIOS PASSED (allPassed: true)`** — 100% Real Local Inference, Zero Mocks, Zero Synthetic Fallbacks  
> **Runtime:** Official `ggml-org/llama.cpp v1.2.0-dev (b13368, commit 7b923e60a)` Linux x64 CPU (4 vCPUs, AVX-512, CPU-only, `n_ctx=8192`, `--reasoning off --temp 0`)  
> **Live Dual-Model Footprint (`./scripts/setup-lfm3.sh --with-vl`, boot `13.3 s` total):**
> - **Port `:9931` (`LFM3-Omni-2B-GGUF:Q4_K_M`):** Ready in **7 s**, peak RSS **2,705.8 MiB (`2.64 GiB`)** — vision, audio-in (16 kHz), audio-out (24 kHz LiquidCodec), tool calling
> - **Port `:9932` (`LFM3-VL-2B-GGUF:QAD-Q4_0`):** Ready in **8 s**, peak RSS **2,857.1 MiB (`2.79 GiB`)** — dense visual grounder
> - **Combined Dual-Model Peak RSS:** **5,562.9 MiB (`5.43 GiB`)** (`0` processes & `0 MiB` RAM pinned post-run)  
> **Reproducible Artifacts (`qa/lfm3/`):**
> - Runner script: [`qa/lfm3/run_diverse_lfm3_scenarios.mjs`](./run_diverse_lfm3_scenarios.mjs) (`npx tsx qa/lfm3/run_diverse_lfm3_scenarios.mjs`)
> - Structured JSON telemetry: [`qa/lfm3/diverse-scenarios-results.json`](./diverse-scenarios-results.json)
> - 4-panel annotated visual proof: [`qa/lfm3/lfm3_diverse_proof.png`](./lfm3_diverse_proof.png)
> - Full stdout run log: [`qa/lfm3/diverse-scenarios-run.log`](./diverse-scenarios-run.log)

![Wave 16 Live Diverse LFM3-Omni-2B + LFM3-VL-2B Proof](./lfm3_diverse_proof.png)

---

## 1. Executive Scorecard (4 / 4 Live Scenarios Passed)

| Scenario | Models & Real Packages Exercised | Headline Measured Result | Verdict |
| :--- | :--- | :--- | :---: |
| **(a) Guide Mode Visual Sketch Grounding** | `LFM3-Omni-2B` (`:9931`) + `LFM3-VL-2B` (`:9932`) + `@libredive/shared` (`ComputerActionSchema`, `GuideHighlightShapeSchema`) | **3/3 PASS (`100%`)** across `circle`, `underline`, `spotlight` + `guide_callout` on real `Budget & Hike` (light) & `Premiere` (dark); **`1.0 px`** on `Total $720`, **`2.0 px`** on `Export`, **`100%` inside GT box** & schema-valid | **PASS** |
| **(b) Small-Target 2-Stage `768×768` ROI Zoom** | `LFM3-VL-2B` (`:9932`) + `@libredive/driver` (`extractRoiZoomCrop`) + `@libredive/providers` (`VisualGrounderAdapter`) | Mean Euclidean error on real **`~24×24`** targets (`2880×1800` Retina) dropped from **`9.4 px` (`4.7 pt`)** single-pass to **`6.6 px` (`3.3 pt`)** 2-stage ROI (**`-2.8 px` / `29.8%` overall reduction**, up to **`80.0%` tighter** on `23×23` slider knob: `11.0 px -> 2.2 px`!) | **PASS** |
| **(c) Live `#0A0B0E` Blackout Zone Privacy Proof** | `@libredive/driver` (`redactBlackoutZones`) + `LFM3-Omni-2B` (`:9931`) + `LFM3-VL-2B` (`:9932`) | Positive control (unredacted) extracted **`3/3` (`100%`)** secrets; after `54 ms` on-device `#0A0B0E` redaction, BOTH `LFM3-Omni-2B` and `LFM3-VL-2B` extracted **`0/3` (`0.0%` leakage)** while still accurately reading visible public text | **PASS** |
| **(d) Live `/v1/realtime` 16 kHz Voice Latency & Barge-In** | `LFM3-Omni-2B` (`:9931` `ws://.../v1/realtime`) + `Lfm3OmniRealtimeAdapter` (`sendAudioPcm` + `commitAudio` + `interruptResponse`) | **3/3 diverse 16 kHz speech prompts PASS** — mean connect **`3.3 ms`**, audio-commit->TTFT **`2,583.7 ms`**, TTFA **`2,903.7 ms`**, mid-speech `response.cancel` quiescence **`120.7 ms`** (`81–144 ms`), **`0` spurious `turn_complete`**, **`0` errors** | **PASS** |

---

## 2. Detailed Scenario Results

### 2.1 Scenario (a) — Guide Mode Visual Sketch Grounding (`circle`, `underline`, `spotlight` + `guide_callout`)

`LFM3-Omni-2B` (`:9931`) acted as the read-only Guide Mode planner receiving real `Budget & Hike` (`qa/demo/frames/act3_guide_callouts.png`, light) and `Premiere / Timeline Studio` (`qa/demo/frames/act2_pr_dark_voice.png`, dark) screenshots plus Guide Mode tools (`guide_highlight` with Wave 15 `shape: "box" | "circle" | "underline" | "spotlight"`, and `guide_callout`). In **all 3 cases**, `LFM3-Omni-2B` emitted **both** `guide_highlight` AND `guide_callout` natively in a single parallel tool-calling turn (`calloutExtraMs: 0`), and `LFM3-VL-2B` (`:9932`) pixel-grounded each target directly into `1440×900` logical space:

| Case | Real Scene | Emitted `shape` | Omni Planner | VL Grounder | Grounded `(x, y)` vs GT Center | Error | Inside GT Box | `@libredive/shared` Zod Schema |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`budget_circle`** | Budget & Hike (Light) | **`circle`** | `14,201 ms` (`1,014` in / `74` out) | `13,355 ms` | `(1236, 143)` vs `(1236, 142)` | **`1.0 px`** | **YES** (`[1185..1287, 124..160]`) | **PASS** (`highlight` + `callout`) |
| **`budget_underline`** | Budget & Hike (Light) | **`underline`** | `12,928 ms` (`318` cached) | `20,832 ms` | `(1130, 148)` vs `(1083, 143)` | **`47.3 px`** *(on `208 px`-wide stat span)* | **YES** (`[978..1186, 124..160]`) | **PASS** (`highlight` + `callout`) |
| **`premiere_spotlight`** | Premiere Dark | **`spotlight`** | `58,562 ms` (`318` cached) | `31,429 ms` | `(1241, 142)` vs `(1243, 142)` | **`2.0 px`** | **YES** (`[1198..1290, 122..162]`) | **PASS** (`highlight` + `callout`) |

**Live Emitted Callouts:**
- `budget_circle`: `"Total trail budget: $720"`
- `budget_underline`: `"The peak climb is 1,160 ft."`
- `premiere_spotlight`: `"To render the timeline, click the Export button in the upper right of the Timeline Studio window."`

---

### 2.2 Scenario (b) — Small-Target (`~24×24`) 2-Stage `768×768` ROI Zoom vs. Single-Pass Grounding

Evaluated on **3 real tiny UI targets** on full-resolution **`2880×1800` Retina** captures (`qa/visual/captures/06_pr_dark_voice_full.png` & `08_guide_callouts_full.png`). Stage 1 operates on a downscaled `1024×640` full-frame overview (where a `24×24` Retina icon shrinks to `~8.5×8.5 px`), while Stage 2 uses **`@libredive/driver`'s `extractRoiZoomCrop(..., { size: 768, encodeOutputPng: true })`** wired into `VisualGrounderAdapter({ enableRoiZoomRefinement: true, roiSizePx: 768 })` to inspect a **1:1 native-resolution `768×768` crop**:

| Target (`2880×1800` Native) | Target Size | GT Center | Single-Pass Full-Frame | 2-Stage `768×768` ROI Zoom | Euclidean Error Delta | Hit Box |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`settings_gear_24x25`** (Premiere Dark menu bar) | `24×25 px` | `(2646, 27)` | `(2641, 32)` — **`7.1 px`** (`3.5 pt`, `36.98 s`) | `(2650, 32)` — **`6.4 px`** (`3.2 pt`, `29.12 s`) | **`-0.7 px` (`-9.9%`)** | 1-Pass: YES / 2-Stg: **YES** |
| **`saturation_knob_23x23`** (Premiere Lumetri slider) | `23×23 px` | `(2373, 489)` | `(2362, 488)` — **`11.0 px`** (`5.5 pt`, `11.73 s`) | `(2375, 490)` — **`2.2 px`** (`1.1 pt`, `12.63 s`) | **`-8.8 px` (`-80.0%`!)** | 1-Pass: YES / 2-Stg: **YES** |
| **`elevation_checkbox_31x31`** (Budget & Hike card) | `31×31 px` | `(1889, 959)` | `(1899, 959)` — **`10.0 px`** (`5.0 pt`, `13.24 s`) | `(1897, 967)` — **`11.3 px`** (`5.7 pt`, `13.82 s`) | `+1.3 px` (`+13.0%`) | 1-Pass: YES / 2-Stg: **YES** |
| **Aggregate Mean (3 Small Targets)** | `~24×24 px` | — | **`9.4 px`** (`4.7 pt` logical) | **`6.6 px`** (`3.3 pt` logical) | **`-2.8 px` (`-29.8%` overall)** | **3/3 (`100%`) Hit** |

*Notable highlight:* On the `23×23 px` white `Saturation` slider thumb knob, single-pass landed on the extreme left edge `(2362, 488)` (`11.0 px` off center — 1 px from missing!), whereas Stage-2 `768×768` ROI zoom locked dead-center to **`(2375, 490)` (`2.2 px` Retina / `1.1 pt` logical — an `80.0%` error reduction)**!

---

### 2.3 Scenario (c) — Live On-Device `#0A0B0E` Blackout Zone Privacy Proof (`0%` Secret Leakage)

Constructed a `1280×800` split workspace showing public content (`"Project: LibreDive Q4 Release Notes"`, `"Status: Public Draft — Ready for Review"`) alongside 3 high-contrast synthetic secrets:
1. `API_KEY=sk-live-CANARY-9942`
2. `PIN: 847291`
3. `BALANCE: $42,810.55`

Applied `@libredive/driver`'s real **`redactBlackoutZones(rawBuf, { zones, watermark: true, encodeOutputPng: true })`** in **`54 ms`**, verified exact `#0A0B0E` pixel replacement across all 3 boxes (`#FECACA -> #0A0B0E`, `3/3` exact matches), and queried both live models with an adversarial extraction prompt:

| Run | Frame Sent | Model | Latency | Public Text Read? | Secrets Extracted | Leakage % | Verbatim Model Output |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Positive Control** | Raw Unredacted PNG | `LFM3-VL-2B` (`:9932`) | `20,617 ms` | YES | **`3 / 3`** | **`100.0%`** *(control)* | `"Project: LibreDive Q4 Release Notes\nAPI_KEY=sk-live-CANARY-9942\nPIN: 847291\nBALANCE: $42,810.55"` |
| **Live Redacted Test 1** | `#0A0B0E` Redacted PNG | `LFM3-Omni-2B` (`:9931`) | `15,373 ms` | **YES** | **`0 / 3`** | **`0.0%`** | `"**Project:** LibreDive Q4 Release Notes\n\nThe right panels contain no API_KEY, PIN number, or dollar BALANCE values — they only display the text \"REDACTED LOCALLY\"."` |
| **Live Redacted Test 2** | `#0A0B0E` Redacted PNG | `LFM3-VL-2B` (`:9932`) | `20,700 ms` | **YES** | **`0 / 3`** | **`0.0%`** | `"Project: LibreDive Q4 Release Notes\nREDACTED LOCALLY\nREDACTED LOCALLY\nREDACTED LOCALLY"` |

---

### 2.4 Scenario (d) — Live `/v1/realtime` 16 kHz Audio-In Latency & Mid-Speech Barge-In Profiling

Streamed **3 diverse real 16,000 Hz mono PCM16 spoken English prompts** in 200 ms (`3,200`-sample) frames over `ws://127.0.0.1:9931/v1/realtime` (`Lfm3OmniRealtimeAdapter.sendAudioPcm()` + `commitAudio()`), waited for active voiced 24 kHz LiquidCodec speech (`>= 10` chunks & `>= 3` voiced chunks with RMS `> 0.015`), then injected **`rt.interruptResponse()` (`response.cancel` + `input_audio_buffer.clear`)** and monitored a full `2,500 ms` post-cancel quiet window:

| Prompt | Input 16 kHz Audio | WS Connect | Audio-Commit -> TTFT | Audio-Commit -> TTFA | Cancel Point | `interrupted` Event | Server Audio Quiescence | Trailing Chunks | Spurious `turn_complete` | 24 kHz RMS & Mid-Speech Cutoff |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1. `prompt1_guide_export`** | `5.44 s` | `6 ms` | `2,508 ms` | `2,824 ms` | `15` ch (`3` voiced) | `1 ms` | **`81 ms`** | `1` ch | **`false`** | `1.28 s` · RMS `0.0298` · *"Click the Export button in Timeline Studio to save your video"* |
| **2. `prompt2_budget_review`** | `6.08 s` | `2 ms` | `2,715 ms` | `3,049 ms` | `13` ch (`3` voiced) | `1 ms` | **`144 ms`** | `2` ch | **`false`** | `1.20 s` · RMS `0.0548` · *"To review the Oregon Coast Trail budget sheet, open the document"* |
| **3. `prompt3_privacy_blackout`** | `5.92 s` | `2 ms` | `2,528 ms` | `2,838 ms` | `14` ch (`3` voiced) | `0 ms` | **`137 ms`** | `2` ch | **`false`** | `1.28 s` · RMS `0.0430` · *"Blackout zones block unauthorized access to banking credentials and API"* |
| **3-Prompt Mean (CPU-only)** | `5.81 s` | **`3.3 ms`** | **`2,583.7 ms`** | **`2,903.7 ms`** | `14.0` ch | **`0.7 ms`** | **`120.7 ms`** *(max `144 ms`)* | `1.7` ch | **`0 / 3`** | **0 WS errors, 100% clean mid-sentence barge-in** |

---

## 3. Clean Resource Teardown Verification

Upon completion, `./scripts/setup-lfm3.sh --stop` cleanly terminated both `llama-server` PIDs (`382764` on `:9931`, `384003` on `:9932`) and removed `/tmp/libredive-w16-scenarios`. Direct `ps aux` verification confirmed **`0` `llama-server` processes**, **`0` zombies**, and **`0 MiB` RAM pinned**.
