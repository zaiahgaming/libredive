# Changelog

All notable milestones in **LibreDive** are documented in this file.

---

## [1.1.0] — 2026-12-26

Major upgrade bringing **32 built-in providers** (adding native **Antigravity ACP `agy-acp`** persistent JSON-RPC stdio support), **pure-GUI Skydive parity**, **live 1 FPS video streaming**, and **AMD Polaris / Vulkan GPU acceleration**.

### Added
- **Antigravity ACP Provider (`agy-acp` — 32nd Built-In Provider)**:
  - Persistent `agy acp --stdio` JSON-RPC runner (`NodeAgyAcpRunner`) with zero per-turn CLI startup overhead, native base64 image prompt blocks, instant `session/set_model` switching (`gemini-4-hydrogen-low`, `gemini-helium-low`, `gemini-4-carbon-low`, `gemini-4-neon-low`, `claude-sonnet-5-5-low`), `session/cancel` abort on Emergency Stop, and automatic cancellation of `session/request_permission` so desktop agency stays strictly inside LibreDive's GUI driver.
  - Auto-discovered via `GET /api/discovery` with live model enumeration and browser/Vite-safe adapter (`AgyAcpAdapter`).
- **Skydive Launch-Video Parity & Pure-GUI Agency**:
  - **Pure-GUI App Launcher**: Launching apps uses the desktop App Drawer (`Super -> type -> Return`) rather than spawning background shell processes.
  - **Silent-by-Default UX**: `voiceReplies` now defaults to `'off'` (visual-first Skydive mode), with `[IGNORE]` ambient/side-talk filtering and a continuous voice prompt queue so spoken instructions chain while acting.
  - **Closed-Loop Multi-Step Execution**: `Observe -> Act -> Re-Observe` up to 5 autonomous steps when `continuePreviousTask: true` / `done: false`.
  - **Live In-Place Callout Restyling & Stacked Summary Cards**: Requests like *"change the background of the text to green"* mutate existing callouts, arrows, and highlights in place (~2 ms); multiple callouts auto-stack cleanly without overlapping.
  - **One-Click Minimal Skydive Mode**: Added a dedicated mini Cloud Orb collapse toggle in the pill toolbar and automatic morphing into compact mode during active tasks.
- **Live 1 FPS Diff-Gated Video Streaming**: Streams live X11 PNG/JPEG frames to realtime adapters (including Gemini Live) while voice mode is connected.

### Fixed & Optimized
- **Voice Barge-In Loop & Stop Button**: Eliminated infinite `pumpRealtimeEvents()` ↔ `handleBargeIn()` loops (`suppressRealtimeInterruptedUntilMs` + `safeReleaseAllHeldInputs()` coalescing), wired desktop `MicCaptureStreamer` (`audio_chunk`) + `commitAudio()`, raised ambient VAD noise floor (`rms < 0.015`), and fixed the Stop (`■`) button to cleanly exit live voice mode.
- **Linux X11 Multi-Monitor & Vulkan GPU Speed**: Native `ffmpeg` `768px` downscaling on HiDPI dual-monitor spans, `800 ms` AT-SPI2 timeout with 60 s backoff, multi-monitor viewport clamping for callouts, Electron hardware GPU flags, and Vulkan `llama-server` offload (`--mmproj-offload -fa on -ctk q8_0 -ctv q8_0 --repeat-penalty 1.15`).
- **Canvas Drag Compatibility**: Extended `translator.ts` `drag` action handling to accept both `{ startX, startY, endX, endY }` and `{ from: { x, y }, to: { x, y } }` (verified live on Excalidraw).

---

## [1.0.0] — 2026-12-26

Initial production release of **LibreDive** — the free, MIT-licensed, multi-provider, cross-platform alternative to OpenAI Skydive across **13 workspaces** (`10` library packages + `3` applications), verified by **`63` test files / `432 / 432` unit & integration tests passing** (`0` typecheck errors across `13/13` workspaces, `5/5` builds, `10/10` LibreDive-Arena).

### Release Verification Scorecard (All Metrics Live-Measured — Full Index: [`qa/VERIFICATION_INDEX.md`](./qa/VERIFICATION_INDEX.md))

| Verification Pillar | Result | Evidence |
| :--- | :---: | :--- |
| **Monorepo Test & Typecheck Gate** | **`63` test files · `432 / 432` PASS** (`78/78` 29-provider live wire matrix) · `13/13` workspaces `0` TS errors · `5/5` builds | `npm run typecheck && npm run build && npm test` |
| **Security Red-Team (Rounds 1–4) & MCP Fuzzing** | **`145 / 145` Red-Team controls defended (`100%` · `71/71` R1 + `17/17` R2 + `30/30` R3 + `27/27` R4 · `0` open P0/P1/P2)** + **`303 / 303` MCP fuzz payloads blocked** + **`0.0%` live VLM blackout leakage** | [`qa/security/SECURITY_REDTEAM_ROUND4.md`](./qa/security/SECURITY_REDTEAM_ROUND4.md), [`SECURITY_REDTEAM_ROUND3.md`](./qa/security/SECURITY_REDTEAM_ROUND3.md), [`packages/mcp-tools/src/__tests__/security-fuzz.test.ts`](./packages/mcp-tools/src/__tests__/security-fuzz.test.ts) |
| **10-Task LibreDive-Arena Benchmark Suite** | **`10 / 10` PASS** (`npm run arena` / `libredive arena`) | [`qa/arena/LIBREDIVE_ARENA_REPORT.md`](./qa/arena/LIBREDIVE_ARENA_REPORT.md) |
| **Performance, Cold-Start & Bundle Budget** | **`148.66 ms`** daemon cold start · **`58.73 MiB`** idle RSS · **`38.95 ms`** MCP cold start · **`101.40 KB`** gzip CLI · **`250.44 KB`** gzip Web Sandbox · **`130.06 KB`** Chrome MV3 `.zip` | [`qa/perf/PERFORMANCE_BUDGET_REPORT.md`](./qa/perf/PERFORMANCE_BUDGET_REPORT.md) |
| **5-Minute Endurance & Chaos Soaks** | **`26,755` mixed ops (`302.6 s`, `12` clients)** · `p50 1.14 ms` / **`p95 5.98 ms`** · **`1,653 / 1,653`** hostile rejections · **`Δ = 0` FD drift** · `0` leaks/crashes (+ `4,835`-op `p95 4.27 ms` chaos soak) | [`qa/e2e/ENDURANCE_SOAK_5M_REPORT.md`](./qa/e2e/ENDURANCE_SOAK_5M_REPORT.md), [`SOAK_CHAOS_REPORT.md`](./qa/e2e/SOAK_CHAOS_REPORT.md) |
| **Master Authenticated E2E Regression** | **`6 / 6` suites PASS** (`126.6 s`, `0` console/page errors, `0` zombies, Wave 15–18 Suite 6 included) | [`qa/e2e/MASTER_E2E_REPORT.md`](./qa/e2e/MASTER_E2E_REPORT.md) |
| **Visual Fidelity, 5-Viewport & 16-Scene Matrices** | **`30 / 30` 5-Viewport Matrix (`1024×768 → 2560×1440`, `Δ = 0.0px`)** · **`16 / 16` Studio scenes + 4-Step Guided Tour (`0` errors)** · **`9.6–9.8 / 10`** Round 7 (`5.80:1` Light & Dark AA · `0` P0/P1/P2) | [`qa/visual/MULTI_VIEWPORT_MATRIX.md`](./qa/visual/MULTI_VIEWPORT_MATRIX.md), [`FINAL_16_SCENE_MATRIX.md`](./qa/visual/FINAL_16_SCENE_MATRIX.md), [`VISUAL_CRITIQUE_ROUND7.md`](./qa/visual/VISUAL_CRITIQUE_ROUND7.md) |
| **WCAG 2.2 Level AA Accessibility Audit** | **`100%` PASS** (`0` unlabeled controls across `170+` / 18 surfaces, `0` dangling ARIA, `6/6` reduced-motion clean, all P1s & P2 closed) | [`qa/a11y/WCAG_AUDIT_REPORT.md`](./qa/a11y/WCAG_AUDIT_REPORT.md) |
| **Real Audio DSP Pipeline Verification** | **`92.08 dB` SNR** (`20`-lobe Blackman-sinc, `+55.26 dB` gain) · **`99.50%` F1** VAD (`100%` keyboard-clack rejection) · **`0`** echo false barge-ins · **`0.187 ms`** stop call | [`qa/audio/AUDIO_DSP_REPORT.md`](./qa/audio/AUDIO_DSP_REPORT.md) |
| **Standalone Packaging & Docker Verification** | **`15 / 15` checks PASS** (isolated Linux tarball `ELECTRON_RUN_AS_NODE=1` + `0` token in `ps aux` + Ubuntu 24.04 Docker noVNC smoke) | [`qa/packaging/STANDALONE_VERIFY.md`](./qa/packaging/STANDALONE_VERIFY.md) |
| **Live `LFM3-Omni-2B` + `LFM3-VL-2B` Local Proofs** | **Unbroken `106.5 s` Voice→Guide→`5.4 px` VL→24 kHz TTS MP4** · **Capstone (`5 / 5` gates in `5.09 GiB` RSS)** · **Flat-Tool 2B Guide (`0 → 3` annotations)** · **`4 / 4` Diverse Scenarios** (`1.0 px`, **`80.0%`** ROI, **`0.0%`** leakage, **`120.7 ms`** barge-in) · **`26.9×` KV-cache** | [`qa/lfm3/LFM3_VOICE_GUIDE_VIDEO_PROOF.md`](./qa/lfm3/LFM3_VOICE_GUIDE_VIDEO_PROOF.md), [`LFM3_CAPSTONE_BENCHMARK.md`](./qa/lfm3/LFM3_CAPSTONE_BENCHMARK.md), [`LFM3_FLAT_GUIDE_TOOLS_PROOF.md`](./qa/lfm3/LFM3_FLAT_GUIDE_TOOLS_PROOF.md), [`ELECTRON_LFM3_LIVE_PROOF.md`](./qa/lfm3/ELECTRON_LFM3_LIVE_PROOF.md), [`LFM3_DIVERSE_SCENARIOS_REPORT.md`](./qa/lfm3/LFM3_DIVERSE_SCENARIOS_REPORT.md) |
| **6-Act Showcase Demo Reel** | **`70.58 s` H.264 `1440×900` @ 24 fps** (`0` console/page/network errors) | [`qa/demo/libredive_demo_reel.mp4`](./qa/demo/libredive_demo_reel.mp4) & [`libredive_demo_storyboard.png`](./qa/demo/libredive_demo_storyboard.png) |

---

### Added Across All 13 Workspaces

#### Core Platform, Drivers & 3-Window Desktop Shell
- **`@libredive/shared`**: Isomorphic Zod schemas, `ComputerAction`, Wave 15 Guide visual sketch shapes (`box`, `circle`, `underline`, `spotlight`), 29 `ProviderKind`s, official 96-point CSS morph paths (`long`, `narrow`, `bud`, `flower`), `SKYDIVE_SVG`, and `AGENT_EVENT_MAGIC = 0x534B5944`.
- **`@libredive/driver`**: Cross-platform native drivers (`macOS`, `Windows`, `Linux X11 + AT-SPI2 + Chrome CDP`, `Simulated`), **`p50 4.03–4.95 ms`** pure-TS Classical CV Canvas UI-Element Detector (`100%` recall), 2-stage **`768×768` ROI zoom cropper** (`extractRoiZoomCrop`), **`0.0 px`** Multi-Monitor & High-DPI Topology (`xrandr`, macOS `SPDisplaysDataType`/`NSScreen`, Windows `Screen.AllScreens`), on-device **`#0A0B0E`** pixel blackout redaction (**`0 / 894,960` leaked pixels**), Set-of-Mark stamping, Bezier cursor glides, and physical takeover + `Esc×2` kill-switch.
- **`@libredive/desktop`**: 3-Window transparent Electron shell (`OverlayWindow`, `PillWindow`, `ConfirmWindow`) with `setContentProtection(true)`, dynamic global shortcut re-registration, `SkydiveShortcutCheatsheet` (`⌘/`), Starter Routine Library shelf, `DesktopAudioController` (Echo Gate + Noise Calibrator), env-only `LIBREDIVE_AUTH_TOKEN` daemon launch (`0` token bytes in `ps aux` / `/proc/<pid>/cmdline`), `0600` token pairing, and self-contained standalone Linux tarball packaging (`15/15` + live Electron+LFM3 full-loop verified).

#### Multi-Provider AI Engine, Zero-Leak Auto-Discovery & Local `LFM3` 2-Model Cascade
- **`@libredive/providers`**: 29 built-in providers verified by a **`78/78` live wire contract matrix** (`provider-matrix-29.test.ts`, Anthropic strict role-alternation coalescing, NDJSON streaming `readNdjsonLines`, AWS SigV4 preservation/redaction), 5 router presets, 3-role composable router, **`discoverAllProviders()`** unified zero-leak scanner, RFC 7231 HTTP-date & integer-second `Retry-After` circuit-breaker cooldowns, `redactSecrets()` zero-leak error scrubbing, UTF-8 multi-byte SSE safety, and live-verified `llama.cpp b13368` HTTP + `/v1/realtime` + `/tts` adapters.
- **Turnkey Local Setup (`scripts/setup-lfm3.sh --with-vl`)**: Downloads and runs `LFM3-Omni-2B-Q4_K_M` (`:9931`) + `LFM3-VL-2B-QAD-Q4_0` (`:9932`) in **`4.40–5.43 GiB`** combined RSS (`2.52 GiB` total disk) with zero GPU required.

#### Workflow Intelligence, Security Hardening & MCP Fast-Path
- **`@libredive/core`**: Hardened HTTP/WS daemon (`127.0.0.1:43120`, **`148.66 ms`** cold start, **`58.73 MiB`** idle RSS) with env-first `LIBREDIVE_AUTH_TOKEN` + `0600` `~/.libredive/daemon-token`, strict `Origin`/`Host`/`Content-Type: application/json`, `400` malformed JSON & `413` `> 2 MB` payload guards, WS-only `?token=`, `GET /api/status`, `GET /api/providers/discover`, `POST /api/providers/auto-apply`, deterministic `SafetyGate` (**`100.0% F1`**, ANSI-C `$'...'` shell decoding, YubiKey-safe login precedence, hard Guide Mode read-only lock), flat top-level `guide_highlight` & `guide_callout` tool schemas in Guide Mode for 2B local models, Auto Tier 0B Browser Fast-Path + Auto Tier 1B CV Canvas Fallback, **Starter Routine Library (6 curated templates via `GET /api/routines/templates` & `POST /api/routines/install-template`)**, 9 Per-App Smart Profiles (`/api/profiles`), Natural-Language Routine Compiler (`/api/routines/compile`), live Provider Advisor & Savings Calculator (`/api/advisor`), `ActionTimeline` step undo, and privacy-scrubbed `.libredive-session.json` export/replay.
- **`@libredive/mcp-tools`**: Real JSON-RPC MCP client (stdio + Streamable HTTP/SSE, **`38.95 ms`** stdio cold start) achieving **`507×–635×`** speedup over GUI clicking, hardened against **`303` adversarial fuzz payloads** (`80` path-traversal + `98` SSRF + `52` env-scrub + `73` shell/SQL), pinned-IP SSRF TOCTOU firewall, 16-hop iterative/recursive symlink workspace jail, and secret-scrubbed child shell environments.

#### Browser Companion Extension, 92.08 dB Audio DSP & WCAG 2.2 AA Liquid Glass UI
- **`@libredive/browser-bridge` & `@libredive/chrome-extension`**: Manifest V3 companion extension (`apps/chrome-extension/`, **`130.06 KB`** `.zip`) with **`p50 0.76–0.91 ms`** DOM/ARIA extraction, **Privacy Auto-Blackout Domain Editor** (Banking / Password Managers / Auth presets + custom domain list), **One-Click `Push Page Snapshot to LibreDive`**, Shadow-DOM Privacy Blackout Curtain, Show-Password `WeakSet<Element>` persistence, Guide highlight rings, `/ws/browser` full-duplex bridge, Vitest suite, and byte-reproducible `.zip` packager (`pack-zip.mjs`).
- **`@libredive/audio`**: Upgraded **`20`-lobe Blackman-sinc anti-aliased resampler (`92.08 dB` SNR, `123.43 dB` stopband rejection)**, 16 kHz `AudioWorklet` mic capture + Zero-Silent-Burn VAD (**`99.50%` F1**, `100%` keyboard-clack rejection, **`81.47%`** silence burn saved), `AdaptiveNoiseCalibrator` (`400 ms`), `+9 dB` `AcousticEchoGate` (`0` false barge-ins), streaming phonetic/fuzzy `WakeWordDetector`, 24 kHz PCM16 ring-buffer player (`0.187 ms` call / `3.06 ms` p95 cutoff), 7 procedural UI SFX (`<= -12 dBFS`), and honest WebGPU `LFM3-Omni-2B-ONNX` probe.
- **`@libredive/overlay-ui` & `@libredive/web-sandbox`**: Pixel-exact Liquid Glass Pill/Orb (**`9.55/10` 12-scene avg**, **`9.75/10`** 300%-zoom `04 orb_listening`), Scene 16 `guide_spotlight` (`circle`, `underline`, `spotlight`, **`9.8/10`**), **1-Click 4-Step Interactive Guided Demo Tour** (Top-Layer `dialog[open]` portal + capture-phase `Escape`, hidden under `?clean=1`), collapsible **Starter Routine Library (6)** shelf (`9.7/10`), One-Click **Auto-Discover Local & Env** cards (`9.6–9.7/10`, **`5.80:1`** WCAG AA in both Light & Dark), Timeline/Routines/MCP Drawer (`9.60/10`), interactive Hotkey Recorder, Guide Callout accent swatches, Savings vs. Skydive Advisor card, `SkydiveShortcutCheatsheet` (`⌘/`), full **WCAG 2.2 AA** compliance (`0` P0/P1/P2 visual or a11y defects), Onboarding Wizard, and **16-scene Frame-Fidelity Studio (`16/16` PASS, `250.44 KB` gzip)**.

#### Developer CLI, Arena Harness, Installers & CI/CD
- **`@libredive/cli`**: 13 developer commands (`status`, `ask`, `guide`, `providers list|discover|preset|test`, `routines list|run|compile|templates|install`, **`config export|import`** with strict `EMBEDDED_SECRETS_DETECTED` refusal, `mcp`, `session`, `memory`, **10-point cross-platform `doctor`**, `advisor`, `init [--auto]`, `arena` — **`101.40 KB`** gzipped) with interactive terminal `SafetyGate` prompts and `--json` automation ([`docs/CLI_GUIDE.md`](./docs/CLI_GUIDE.md)).
- **`@libredive/benchmark`**: Reproducible 10-task LibreDive-Arena harness (`npm run arena` / `libredive arena`).
- **Packaging & CI/CD**: Turnkey `scripts/install.sh` (macOS/Linux), `scripts/install.ps1` (Windows PowerShell), sandboxed Ubuntu 24.04 Docker + noVNC stack (`docker/`, 13/13 workspace cache layers verified), and GitHub Actions CI & cross-platform Release workflows (`.github/workflows/`).
