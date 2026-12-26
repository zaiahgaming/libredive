# Wave 25 Live Voice-to-Guide-Sketch + 24 kHz TTS Video Proof (`Xvfb :105`)

> **Verification Date:** December 26, 2026 (`2026-12-26T10:52:56.575Z`)  
> **Frozen Product Commit:** `f145ab6` (ZERO product source modifications!)  
> **Overall Result:** **`ALL PASSED (allPassed: true)`** — 100% Real Unbroken End-to-End Recording (`H.264 1440×900` + Real `24 kHz` AAC Spoken Audio Track!)  
> **Live Local Models (`./scripts/setup-lfm3.sh --with-vl`, `8.2 s` total boot):**
> - **Port `:9931` (`LFM3-Omni-2B-GGUF:Q4_K_M`):** Ready in **4 s**, peak RSS **2,672.0 MiB (`2.61 GiB`)** — 16 kHz speech-in, flat-tool Guide Mode planner, 24 kHz LiquidCodec `/v1/realtime` TTS
> - **Port `:9932` (`LFM3-VL-2B-GGUF:QAD-Q4_0`):** Ready in **6 s**, peak RSS **2,460.7 MiB (`2.40 GiB`)** — dense visual grounder
> - **Combined Dual-Model Peak RSS:** **5,132.7 MiB (`5.01 GiB`)** (`0` RAM pinned post-run)  
> **Reproducible Artifacts (`qa/lfm3/`):**
> - Live H.264 + AAC video proof: [`qa/lfm3/libredive_lfm3_voice_guide_proof.mp4`](./libredive_lfm3_voice_guide_proof.mp4) (`1,090,521 bytes` / `1,065.0 KB`, `106.47 s`, `1440×900` `h264` + `24,000 Hz` `aac`)
> - 6-panel visual storyboard (visually inspected via `view_file`): [`qa/lfm3/lfm3_voice_guide_storyboard.png`](./lfm3_voice_guide_storyboard.png) (`1920×1140`)
> - Structured JSON telemetry: [`qa/lfm3/voice-guide-video-results.json`](./voice-guide-video-results.json)
> - Runner script: [`qa/lfm3/run_voice_guide_video_proof.mjs`](./run_voice_guide_video_proof.mjs) (`npx tsx qa/lfm3/run_voice_guide_video_proof.mjs`)

![Wave 25 6-Panel Live Voice-to-Guide-Sketch + 24 kHz TTS Storyboard](./lfm3_voice_guide_storyboard.png)

---

## 1. Unbroken Live End-to-End Pipeline Scorecard

| Phase | Real Component / Model | Measured Latency & Telemetry | Verified Live Proof | Verdict |
| :--- | :--- | :--- | :--- | :---: |
| **Phase 1 — 16 kHz Voice Input** | Real `7.04 s` @ `16,000 Hz` PCM16 WAV -> live `LFM3-Omni-2B` (`:9931`) | **`5,048 ms`** (zero external ASR) | Omni natively understood the spoken request targeting `Export Report` and `Total $720` | **PASS** |
| **Phase 2 — Hardened Daemon Flat-Tool Guide Turn** | Compiled `packages/core/dist/cli.js --driver=linux --port=43195` (`DISPLAY=:105`, env `LIBREDIVE_AUTH_TOKEN`, `auto-apply` 2-Model Cascade) | **`38,860 ms`** (`0` WS errors) | Emitted **`3` live `annotation_upsert` WS events** (`hl-474bbb76` `shape: "spotlight"`, `hl-7d0cec7f` `highlight`, `callout-dee2b03a` `"Click Export Report to save and package the Q4 engineering release."`) | **PASS** |
| **Phase 3 — Dual Pixel Grounding (`LFM3-VL-2B :9932`)** | Live `VisualGrounderAdapter` on captured `1440×900` X11 frame | `Export Report`: **`17,641 ms`**; `Total $720`: **`16,344 ms`** | **`Export Report`** (Spotlight): `(1202, 269)` vs `(1197, 271)` — **`5.4 px` error (`hit: true`)**; **`Total $720`** (Circle): `(1053, 275)` vs `(1031, 271)` — **`22.4 px` error (`hit: true`)** | **PASS** |
| **Phase 4 — Visual Sketches + Streaming Callout** | Live Chromium Studio + Skydive Guide Overlay on `Xvfb :105` | Recorded continuously at `15 fps` (`1440×900` H.264) | Dimmed spotlight cutout locked on `Export Report`, organic dashed circle around `Total $720`, and word-by-word streaming `GUIDE MODE CALLOUT` with curved pointer arrow | **PASS** |
| **Phase 5 — Live 24 kHz LiquidCodec TTS & MP4 Mux** | `Lfm3OmniRealtimeAdapter` (`ws://127.0.0.1:9931/v1/realtime`) + `ffmpeg` AAC mux | Connect **`7 ms`**, **TTFT `1,604 ms`**, **TTFA `2,238 ms`**, total `18,646 ms` | Spoke **`"I've highlighted the Export Report button with a spotlight and circled Total 720 in read-only Guide Mode."`** (`176,640` samples = **`7.36 s` @ 24,000 Hz**, **RMS `0.0404`**, **`0` errors**); muxed into `libredive_lfm3_voice_guide_proof.mp4` (`1,090,521 bytes`, `106.47 s`, `h264 + aac`) | **PASS** |
| **Phase 6 — Clean Teardown & `:99` Safety** | `./scripts/setup-lfm3.sh --stop` + `:43195` daemon, Chrome, openbox, `Xvfb :105`, temp `HOME` cleanup | Verified directly via `ps aux` & `ps -eo stat` | **`0` `llama-server`**, **`0` `:43195` daemon**, **`0` `Xvfb :105`**, **`0` zombies**, **`0` temp dirs**, **`0 MiB` RAM pinned**, **`Xvfb :99` (PID `1035`) untouched** | **PASS** |
