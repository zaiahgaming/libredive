# LibreDive

**The Free, Open-Source, Multi-Provider Alternative to OpenAI Skydive.**

Control, guide, and annotate any desktop or browser app in real time with voice + vision — featuring a **pixel-exact Liquid Glass floating HUD (`9.55–9.80/10` · `0` P0/P1/P2 · `5.80:1` WCAG AA in Light & Dark)**, **100% local voice+vision via Liquid AI `LFM3-Omni-2B` + `LFM3-VL-2B` (CPU or AMD/NVIDIA Vulkan GPU)**, **32 built-in local, zero-key local-auth (`Antigravity ACP`, `OpenAI Codex CLI`, `Chrome Built-in AI`), free-cloud, and BYOK providers** (`discoverAllProviders()` auto-setup), **pure-GUI Skydive agency** (closed-loop multi-step execution, live in-place callout restyling, stacked frosted summary cards, silent-by-default UX with ambient side-talk `[IGNORE]`), a **`0.76–0.88 ms` Manifest V3 Chrome Companion Extension** with Privacy Auto-Blackout Domain Editor, **`p50 4.03–4.80 ms` pure-TS Classical CV Canvas UI detection**, **`92.08 dB` Blackman-sinc Audio DSP + `+9 dB` Echo Gate + Wake-Word**, a **13-command developer CLI (`@libredive/cli`)** with secret-free `config export/import` & **6 curated Starter Routines**, **hardened deterministic safety gates (`145/145` Red-Team defended + `303`-payload MCP fuzzing, `0` open issues)**, **`100%` WCAG 2.2 AA accessibility**, and native support for **macOS, Windows, Linux, Web Sandbox, and Docker noVNC**. Licensed under **MIT**.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Tests: 432/432 PASS](https://img.shields.io/badge/Tests-63%20files%20%C2%B7%20432%2F432%20PASS-16A34A.svg)](./CHANGELOG.md)
[![Security: 145/145 + 303 Fuzz](https://img.shields.io/badge/Security-145%2F145%20%2B%20303%20Fuzz%20(0%20Open)-15803D.svg)](./qa/security/SECURITY_REDTEAM_ROUND4.md)
[![Master E2E: 6/6 Suites PASS](https://img.shields.io/badge/Master%20E2E-6%2F6%20Suites%20PASS-10B981.svg)](./qa/e2e/MASTER_E2E_REPORT.md)
[![LibreDive-Arena: 10/10 PASS](https://img.shields.io/badge/LibreDive--Arena-10%2F10%20PASS-0EA5E9.svg)](./qa/arena/LIBREDIVE_ARENA_REPORT.md)
[![Visual Fidelity: 16/16 · 9.6–9.8/10](https://img.shields.io/badge/Visual%20Fidelity-16%2F16%20%C2%B7%209.6--9.8%2F10-216EE9.svg)](./qa/visual/FINAL_16_SCENE_MATRIX.md)
[![WCAG 2.2 AA: 100% PASS](https://img.shields.io/badge/WCAG%202.2%20AA-100%25%20PASS-7C3AED.svg)](./qa/a11y/WCAG_AUDIT_REPORT.md)

---

## Showcase Demo Reel & Live Proofs

- **Master Verification & Evidence Index (All 11 `qa/` Suites & Reproducible Commands):** [`qa/VERIFICATION_INDEX.md`](./qa/VERIFICATION_INDEX.md)
- **Unbroken Real-Time Voice → Guide Sketch → `5.4 px` VL → 24 kHz TTS Video Proof (`106.5 s` MP4):** [`qa/lfm3/libredive_lfm3_voice_guide_proof.mp4`](./qa/lfm3/libredive_lfm3_voice_guide_proof.mp4) (`1440×900` H.264 + real `24 kHz` AAC speech), [`qa/lfm3/lfm3_voice_guide_storyboard.png`](./qa/lfm3/lfm3_voice_guide_storyboard.png), & [`qa/lfm3/LFM3_VOICE_GUIDE_VIDEO_PROOF.md`](./qa/lfm3/LFM3_VOICE_GUIDE_VIDEO_PROOF.md)
- **6-Act Showcase Demo Reel & 1-Click Guided Demo Tour:** [`qa/demo/libredive_demo_reel.mp4`](./qa/demo/libredive_demo_reel.mp4) (`70.58 s`, `1440×900`, H.264 `24 fps`, `0` console/page/network errors) & [`qa/demo/libredive_demo_storyboard.png`](./qa/demo/libredive_demo_storyboard.png) — plus a 4-step Top-Layer Guided Demo Tour verified across **5 viewports (`30/30` PASS)** in [`qa/visual/MULTI_VIEWPORT_MATRIX.md`](./qa/visual/MULTI_VIEWPORT_MATRIX.md)
- **Capstone Unified Live Hardware Benchmark (`5/5` Gates PASS):** [`qa/lfm3/LFM3_CAPSTONE_BENCHMARK.md`](./qa/lfm3/LFM3_CAPSTONE_BENCHMARK.md) — real `LFM3-Omni-2B` (`:9931`) + `LFM3-VL-2B` (`:9932`) in **`5.09 GiB`** RSS (`9/9` `libredive doctor`, `10/10` `--all-local`, `3` native Guide annotations, `0.0%` `#0A0B0E` VLM leakage, `30 ms` `HTTP 403` SafetyGate block)
- **Live Flat-Tool 2B Guide Mode & Starter Routine Proof (`0 → 3` Native Annotations):** [`qa/lfm3/LFM3_FLAT_GUIDE_TOOLS_PROOF.md`](./qa/lfm3/LFM3_FLAT_GUIDE_TOOLS_PROOF.md) — real `LFM3-Omni-2B` emitted `3` native `annotation_upsert` WS events (`spotlight` + streaming callout, `0` mutations) + live 6-template install (`4 ms`) & run (`313 ms`, `+4` annotations)
- **Live Packaged Electron + Real `LFM3-Omni-2B` + `LFM3-VL-2B` Full-Loop Proof (`ALL PASS`):** [`qa/lfm3/ELECTRON_LFM3_LIVE_PROOF.md`](./qa/lfm3/ELECTRON_LFM3_LIVE_PROOF.md) & [`qa/lfm3/electron_lfm3_live_proof.png`](./qa/lfm3/electron_lfm3_live_proof.png) — self-contained `linux-unpacked/libredive` (`1,657 ms` boot, `4.75 GiB` combined RSS, `71 ms` discovery, `30 ms` `auto-apply`, live Guide turn, `403` SafetyGate block, `0` leaks)
- **Wave 16 Live Diverse `LFM3-Omni-2B` + `LFM3-VL-2B` Scenarios (`4/4 PASS`):** [`qa/lfm3/LFM3_DIVERSE_SCENARIOS_REPORT.md`](./qa/lfm3/LFM3_DIVERSE_SCENARIOS_REPORT.md) & [`qa/lfm3/lfm3_diverse_proof.png`](./qa/lfm3/lfm3_diverse_proof.png) — `1.0 px` Guide sketch grounding, **`80.0%`** small-target `768×768` ROI zoom gain, **`0.0%`** live VLM blackout leakage, and **`120.7 ms`** live mid-speech barge-in quiescence
- **Live 3-Turn Multi-Step `LFM3` Workflow (`26.9×` KV-Cache Speedup):** [`qa/lfm3/LFM3_MULTITURN_REPORT.md`](./qa/lfm3/LFM3_MULTITURN_REPORT.md) — `555 ms` warm TTFT (`97.6%` token cache hit), physical `xdotool` click (`isTrusted: true`), distant screenshot folding (`<= 2` active frames), and `155 ms` barge-in quiescence
- **Live Zero-Mock Linux X11 + `LFM3-Omni-2B` Video Proof (`10/10 PASS`):** [`qa/lfm3/live_lfm3_desktop_demo.mp4`](./qa/lfm3/live_lfm3_desktop_demo.mp4) (`32.93 s`, `1280×800`), [`qa/lfm3/live_lfm3_desktop_proof.png`](./qa/lfm3/live_lfm3_desktop_proof.png), & [`qa/lfm3/LIVE_DESKTOP_PROOF_REPORT.md`](./qa/lfm3/LIVE_DESKTOP_PROOF_REPORT.md)

---

## Why LibreDive? (OpenAI Skydive vs. LibreDive)

| Capability | OpenAI Skydive | **LibreDive v1.0 (MIT, Free)** |
| :--- | :--- | :--- |
| **Pricing & Usage Limits** | `$100–$500/mo` (`Pro` / `Pro 500`), shared 5-hr/wk quota, `50–500 credits/min` | **`$0` Free & Open Source** — unlimited local execution, live **"Savings vs. OpenAI Skydive"** advisor (`Up to $500/mo saved`), or transparent BYOK |
| **AI Models & Auto-Setup** | Proprietary `GPT-6.1 Terra` only (OpenAI cloud lock-in) | **`LFM3-Omni-2B` + `LFM3-VL-2B` local Vulkan/CPU cascade + 32 providers** (incl. zero-key **Antigravity ACP `agy-acp`**, **OpenAI Codex CLI `codex-cli`**, **Chrome Built-in AI**, Gemini Live 1 FPS video, Groq, OpenRouter + `discoverAllProviders()`) |
| **Browser & Canvas Grounding** | Cloud-only pixel clicking | **Auto Tier 0B Chrome MV3 Extension (`p50 0.76–0.91 ms` DOM + Privacy Auto-Blackout Editor)** + **Auto Tier 1B Classical CV (`p50 4.03–4.95 ms`, `100%` recall)** + **2-Stage `768×768` ROI Zoom (`80%` small-target gain)** + **`0.0 px` HiDPI Topology** |
| **Voice DSP, Echo Gate & Idle Burn** | Text-only replies; always-hot mic burns credits in silence | **Full-Duplex 24 kHz TTS + `92.08 dB` 20-Lobe Blackman-Sinc DSP + `+9 dB` Echo Gate (`0` false barge-ins) + `400 ms` Noise Calibrator (`99.50%` VAD F1, `100%` keyboard-clack rejection) + Wake-Word + `81.47%` silence burn saved** |
| **Privacy & Screen Redaction** | Streams full desktop to cloud; 30-day flagged logs; no blackout zones | **100% Local-First + On-Device `#0A0B0E` Blackout Zones** — **`0 / 894,960` leaked pixels** + **`0.0%` live VLM extraction leakage** + Chrome Shadow-DOM Privacy Curtain + Show-Password `WeakSet` |
| **Safety Guardrails** | Cloud LLM monitor (probabilistic recall; 25% red-team repro; blocked benign YubiKey logins) | **Deterministic `SafetyGate` (`100.0% F1`, `41 µs/eval`) + `145/145` Red-Team Defended + `303`-Payload MCP Fuzzing (`0` open P0/P1/P2)** — env-first CSPRNG auth (`0600`), `400`/`413` guards, `10/10` `EMBEDDED_SECRETS_DETECTED` config refusal, ANSI-C shell decoding, pinned-IP SSRF, 16-hop symlink jail |
| **Guide Mode Visuals & Lock** | No hard read-only lock | **Hard Read-Only `Guide Mode` Lock** (`0 / 12` OS mutations) + flat top-level `guide_highlight`/`guide_callout` tools (`0 → 3` native annotations on 2B local) + hand-drawn `circle`, dual-pass `underline`, `spotlight` vignette (`9.8/10`) |
| **Structured Execution & CLI** | Pixel-clicking only (no CLI, filesystem, or MCP tools) | **Real MCP Client (stdio + Streamable HTTP/SSE) — `507×–635×` faster than GUI clicking** + **13-command `@libredive/cli`** (incl. 10-point cross-platform `doctor`, `config export/import`, & `routines templates/install`) |
| **Workflow Intelligence** | No per-app profiles, routine library, macro compiler, or undo | **Starter Routine Library (6 curated 1-click routines)**, **9 Per-App Smart Profiles**, **Natural-Language Routine Compiler** (`$0` replay), **Action Timeline & Step Undo**, and **Privacy-Safe `.libredive-session.json` Export/Replay** |
| **Accessibility & Platforms** | macOS 26+ & Windows 10/11 only; text-only | **`100%` WCAG 2.2 AA** (`5.80:1` CTAs in Light & Dark, `0` unlabeled controls, `6/6` reduced-motion clean) · **macOS 14+ + Windows 10/11 + Linux + Chrome/Edge/Brave + Web Sandbox (w/ 4-Step Guided Tour) + Docker noVNC** |

---

## Verified Engineering & QA Scorecard (Zero Fabricated Stats)

Every number below is **live-measured** across LibreDive's **13 workspaces** (`10` packages + `3` apps) — see the complete master index in [`qa/VERIFICATION_INDEX.md`](./qa/VERIFICATION_INDEX.md):

| Verification Suite | Verified Result | Report & Evidence |
| :--- | :---: | :--- |
| **Monorepo Build, Typecheck & Test Gate** | **`63` test files · `432 / 432` tests PASS** (`78/78` 29-provider live wire matrix) · `13/13` workspaces `0` TS errors · `5/5` build targets | `npm run typecheck && npm run build && npm test` |
| **10-Task LibreDive-Arena (`npm run arena`)** | **`10 / 10` PASS** (`2.7 s` runtime): `p50 4.03–4.95 ms` CV · `0.0 px` HiDPI · `p50 0.76–0.91 ms` DOM · **`507×–635×`** MCP speedup · **`100.0% F1`** SafetyGate · **`0 / 894,960`** blackout leaks · **`81.47%`** silence saved | [`qa/arena/LIBREDIVE_ARENA_REPORT.md`](./qa/arena/LIBREDIVE_ARENA_REPORT.md) |
| **Performance, Cold-Start & Bundle Budget** | **`148.66 ms`** daemon cold start · **`58.73 MiB`** idle RSS · **`38.95 ms`** MCP cold start · **`101.40 KB`** gzip CLI · **`250.44 KB`** gzip Web Sandbox · **`130.06 KB`** Chrome MV3 `.zip` | [`qa/perf/PERFORMANCE_BUDGET_REPORT.md`](./qa/perf/PERFORMANCE_BUDGET_REPORT.md) |
| **Security Red-Team (Rounds 1–4) & MCP Fuzzing** | **`145 / 145` Red-Team controls defended (`100%` · `71/71` R1 + `17/17` R2 + `30/30` R3 + `27/27` R4 · `0` P0/P1/P2)** + **`303 / 303` MCP fuzz payloads blocked** | [`qa/security/SECURITY_REDTEAM_ROUND4.md`](./qa/security/SECURITY_REDTEAM_ROUND4.md), [`SECURITY_REDTEAM_ROUND3.md`](./qa/security/SECURITY_REDTEAM_ROUND3.md), [`security-fuzz.test.ts`](./packages/mcp-tools/src/__tests__/security-fuzz.test.ts) |
| **5-Minute Endurance & Chaos Soaks** | **`26,755` mixed ops (`302.6 s`, `12` clients)** · `p50 1.14 ms` / **`p95 5.98 ms`** · **`1,653 / 1,653`** hostile rejections · **`Δ = 0` FD drift** · `0` leaks/crashes (+ `4,835`-op `p95 4.27 ms` chaos soak) | [`qa/e2e/ENDURANCE_SOAK_5M_REPORT.md`](./qa/e2e/ENDURANCE_SOAK_5M_REPORT.md), [`SOAK_CHAOS_REPORT.md`](./qa/e2e/SOAK_CHAOS_REPORT.md) |
| **Master Authenticated E2E (`run_all_e2e.mjs`)** | **`6 / 6` suites PASS** (`126.6 s`, `0` console/page errors, `0` zombies, Wave 15–18 Suite 6 incl. `guide_spotlight`, Auto-Discover UI, CLI 10-runtime sweep & MV3 Push/Blackout) | [`qa/e2e/MASTER_E2E_REPORT.md`](./qa/e2e/MASTER_E2E_REPORT.md) |
| **Visual Fidelity, 5-Viewport & 16-Scene Matrices** | **`30 / 30` 5-Viewport Matrix (`1024×768 → 2560×1440`, `Δ = 0.0px`)** · **`16 / 16` Studio scenes + 4-Step Guided Tour (`0` errors)** · **`9.6–9.8 / 10`** Round 7 (`5.80:1` Light & Dark AA · **`0` P0/P1/P2**) | [`qa/visual/MULTI_VIEWPORT_MATRIX.md`](./qa/visual/MULTI_VIEWPORT_MATRIX.md), [`FINAL_16_SCENE_MATRIX.md`](./qa/visual/FINAL_16_SCENE_MATRIX.md), [`VISUAL_CRITIQUE_ROUND7.md`](./qa/visual/VISUAL_CRITIQUE_ROUND7.md) |
| **Real Audio DSP Pipeline (`@libredive/audio`)** | **`92.08 dB` SNR** (`20`-lobe Blackman-sinc, `123.43 dB` stopband) · **`99.50%` F1** VAD (`100%` keyboard-clack rejection) · **`0`** echo false barge-ins · **`0.187 ms`** stop call · `7/7` click-free chimes | [`qa/audio/AUDIO_DSP_REPORT.md`](./qa/audio/AUDIO_DSP_REPORT.md) |
| **WCAG 2.2 Level AA Accessibility Audit** | **`100%` PASS** — `0` unlabeled controls (`170+` audited across 18 surfaces), `0` dangling ARIA, `6/6` reduced-motion clean, modal focus restoration, `@media (prefers-contrast: more)` | [`qa/a11y/WCAG_AUDIT_REPORT.md`](./qa/a11y/WCAG_AUDIT_REPORT.md) |
| **Standalone Packaging & Docker Verification** | **`15 / 15` PASS** — isolated Linux tarball (`ELECTRON_RUN_AS_NODE=1`, `0` token bytes in `ps aux`) + live Ubuntu 24.04 Docker noVNC smoke (`13/13` workspace layers) | [`qa/packaging/STANDALONE_VERIFY.md`](./qa/packaging/STANDALONE_VERIFY.md) |
| **Live `LFM3-Omni-2B` + `LFM3-VL-2B` Local Proofs** | **Unbroken `106.5 s` Voice→Guide→`5.4 px` VL→24 kHz TTS MP4** · **Capstone (`5/5` gates, `5.09 GiB`)** · **Flat-Tool 2B Guide (`0 → 3`)** · **`4/4` Diverse Scenarios** (`1.0 px`, `80%` ROI, `0.0%` leakage, `120.7 ms` barge-in) | [`qa/lfm3/LFM3_VOICE_GUIDE_VIDEO_PROOF.md`](./qa/lfm3/LFM3_VOICE_GUIDE_VIDEO_PROOF.md), [`LFM3_CAPSTONE_BENCHMARK.md`](./qa/lfm3/LFM3_CAPSTONE_BENCHMARK.md), [`LFM3_FLAT_GUIDE_TOOLS_PROOF.md`](./qa/lfm3/LFM3_FLAT_GUIDE_TOOLS_PROOF.md), [`LFM3_DIVERSE_SCENARIOS_REPORT.md`](./qa/lfm3/LFM3_DIVERSE_SCENARIOS_REPORT.md) |

---

## 60-Second Quickstart

Choose any setup path below — every path runs free out of the box.

### Option 1: 100% Free Local (`LFM3-Omni-2B` + Optional `LFM3-VL-2B` Vulkan/CPU Cascade)
**macOS & Linux:**
```bash
git clone https://github.com/zaiahgaming/libredive.git && cd libredive
./scripts/install.sh --with-lfm3     # Installs deps, builds workspaces, caches LFM3-Omni-2B (~1.33 GiB)
./scripts/setup-lfm3.sh --vulkan     # Runs LFM3-Omni (:9931) on Vulkan GPU (or omit --vulkan for CPU)
npm run dev                          # Starts authenticated daemon (:43120) + Web Sandbox (:5173)
```

### Option 1B: Zero-Key Local Auth (`Antigravity ACP` or `OpenAI Codex CLI`)
If you already have **`agy`** (Google Antigravity CLI) or **`codex`** (OpenAI Codex CLI) signed in locally, LibreDive auto-discovers them with **zero API keys**:
- **Antigravity ACP (`agy-acp`)**: Keeps a persistent `agy acp --stdio` JSON-RPC session with native multimodal screenshots and instant model switching (`gemini-4-hydrogen-low`, `gemini-helium-low`, `gemini-4-carbon-low`, `gemini-4-neon-low`, `claude-sonnet-5-5-low`).
- **OpenAI Codex CLI (`codex-cli`)**: Reuses your existing `codex login` session without reading or storing auth tokens.

Open **Settings → Providers** (or click **Auto-Discover**) and select `agy-acp` or `codex-cli` for Role B (Planner) & Role C (Grounder).

**Windows (PowerShell):**
```powershell
git clone https://github.com/libredive/libredive.git; cd libredive
.\scripts\install.ps1 -WithLfm3
npm run dev
```

### Option 2: Power-User Developer CLI (`@libredive/cli` — 13 Commands)
```bash
node packages/cli/dist/bin.js init --auto                 # Zero-leak auto-discovery + 0600 starter config
node packages/cli/dist/bin.js providers discover          # Scan local runtimes + 20 cloud env vars
node packages/cli/dist/bin.js providers test --all-local  # Live latency probe across all 10 local runtimes
node packages/cli/dist/bin.js routines templates          # Browse the 6 curated Starter Routine Templates
node packages/cli/dist/bin.js routines install morning-inbox-triage
node packages/cli/dist/bin.js config export --out profile.json  # Strictly secret-free portable config
node packages/cli/dist/bin.js doctor                      # Full system, token, model & MV3 diagnostics
node packages/cli/dist/bin.js advisor                     # Fastest healthy providers + savings vs Skydive Pro
node packages/cli/dist/bin.js arena                       # Run the 10-task LibreDive-Arena benchmark suite
node packages/cli/dist/bin.js guide "Show me the export button"
node packages/cli/dist/bin.js ask "Boost photo warmth" --mode act
```
Full 13-command reference & `jq` automation recipes: [`docs/CLI_GUIDE.md`](./docs/CLI_GUIDE.md).

### Option 3: Free Cloud Turbo (Google Gemini Live + Groq `450 tok/s`) or OpenRouter `:free`
```bash
# Free Cloud Turbo
export GEMINI_API_KEY="your-free-aistudio-key"
export GROQ_API_KEY="your-free-groq-key"
node scripts/libredive.mjs dev --preset=free-cloud-turbo

# Or OpenRouter Zero-Cost (:free vision models)
export OPENROUTER_API_KEY="your-openrouter-key"
node scripts/libredive.mjs dev --preset=openrouter-free
```

### Option 4: Interactive Web Sandbox & Chrome MV3 Companion Extension
```bash
npm install && npm run build && npm run build:extension
npm run dev
# Open http://localhost:5173 (auto-paired with per-run CSPRNG daemon token)
# Load unpacked Chrome/Edge/Brave extension from: apps/chrome-extension/dist/
```

### Option 5: Native Desktop 3-Window Electron App (macOS / Windows / Linux)
```bash
node scripts/libredive.mjs desktop
# Auto-starts the hardened local daemon (:43120, env-first token) and launches the top-center Liquid Glass HUD
```

### Option 6: Docker Sandboxed Desktop + noVNC (Zero Host Risk)
```bash
# Core sandboxed Ubuntu 24.04 desktop + daemon + web sandbox + noVNC
docker compose -f docker/docker-compose.yml up --build

# Or include the local LFM3-Omni-2B llama.cpp sidecar (100% offline inside Docker):
docker compose -f docker/docker-compose.yml --profile lfm3 up --build
```
Then open **noVNC Desktop** (`http://localhost:6080/vnc.html`), **Web Sandbox** (`http://localhost:4173`), or **Daemon Health** (`http://localhost:43120/health`).

---

## Hotkeys & Controls Reference

Press **`⌘/`** (macOS) or **`Ctrl+/`** (Windows/Linux) anytime to open the Liquid Glass **Keyboard Shortcut Cheatsheet**.

| Action | macOS | Windows / Linux | Behavior |
| :--- | :--- | :--- | :--- |
| **Summon / Hide HUD** | `⌃Space` (`Control+Space`) | `Ctrl+Shift+Space` | Opens or hides the top-center Liquid Glass pill (live-customizable via interactive Hotkey Recorder in Settings) |
| **Voice ↔ Typing Toggle** | `⌘D` | `Ctrl+D` | Switches seamlessly between live microphone input and text prompt mid-session |
| **Push-to-Talk (PTT)** | `⌥Space` (`Alt+Space`) | `Alt+Space` | Hold to speak with zero idle audio streaming (or enable local Wake-Word `"hey skydive"` / `"hey libredive"`) |
| **Keyboard Shortcut Cheatsheet** | `⌘/` | `Ctrl+/` | Opens the native `<dialog>` Liquid Glass cheatsheet |
| **Open Settings** | `⌘,` | `Ctrl+,` | Opens Settings (6 official Skydive rows + Providers, Voice/Echo Gate, Advisor, Safety & Privacy) |
| **Emergency Hard Stop** | **`Esc` × 2** (within `1000 ms`) | **`Esc` × 2** (within `1000 ms`) | OS-level global stop regardless of text-box focus; cancels actions & releases all held keys/buttons |
| **Emergency Stop Fallback** | `⌘⇧.` or `⌘⇧Esc` | `Ctrl+Shift+.` or `Ctrl+Shift+Esc` | Alternate global kill-switch accelerator |
| **Physical Human Takeover** | Move physical mouse `> 24 px` | Move physical mouse `> 24 px` | Immediately hard-pauses agent execution until resumed; ignores synthetic `0x534B5944` agent events and whitelisted `PillWindow` / `ConfirmWindow` clicks |
| **Dismiss Guide Annotation** | Hover card → click `×` | Hover card → click `×` | Clears individual floating callouts, checklists, or highlight rings without stopping the session |

---

## Documentation Guides

- **[CLI Guide (`docs/CLI_GUIDE.md`)](./docs/CLI_GUIDE.md)** — All **13 `@libredive/cli` commands** (`status`, `ask`, `guide`, `providers list|discover|preset|test`, `routines list|run|compile|templates|install`, `config export|import`, `mcp`, `session`, `memory`, `doctor`, `advisor`, `init --auto`, `arena`), `0600` daemon token auth, interactive `SafetyGate` prompts, and `jq` automation recipes.
- **[Providers Guide (`docs/PROVIDERS_GUIDE.md`)](./docs/PROVIDERS_GUIDE.md)** — Zero-leak `discoverAllProviders()` auto-setup, RFC 7231 HTTP-date `Retry-After` circuit breaker, zero-leak error redaction, and setup for all **29 built-in providers** + 5 presets + 3-role routing.
- **[LFM3-Omni & 2-Model Cascade Guide (`docs/LFM3_OMNI_GUIDE.md`)](./docs/LFM3_OMNI_GUIDE.md)** — Exact `llama.cpp >= v0.8.0` (`b13368`) flags (`--reasoning off --temp 0`), `--with-vl` 2-Model Local Cascade (`:9931` + `:9932`), Wave 16 `4/4` live diverse scenarios (`1.0 px` Guide sketch, `80.0%` small-target ROI zoom gain, `0.0%` VLM blackout leakage, `120.7 ms` barge-in), `26.9×` KV-cache warmup, Ollama/LM Studio caveat, Apple Silicon MLX, and WebGPU ONNX notes.
- **[Security & Privacy Architecture (`docs/SECURITY_AND_PRIVACY.md`)](./docs/SECURITY_AND_PRIVACY.md)** — Final zero-open-issues Red-Team Verification (**`145/145` controls defended across Rounds 1–4**), `303`-payload MCP fuzzing, env-first `LIBREDIVE_AUTH_TOKEN`, `400`/`413` guards, `10/10` `EMBEDDED_SECRETS_DETECTED` config refusal, deterministic `SafetyGate` (`100.0% F1`), live `#0A0B0E` `0.0%` VLM leakage proof, Chrome MV3 dynamic Privacy Auto-Blackout Editor + Show-Password `WeakSet`, pinned-IP SSRF defense, and 16-hop symlink jail.
- **[System Architecture (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)** — Mermaid diagrams and deep dives for the **13-workspace monorepo**, 3-Window Electron shell, Auto Tier 0B Chrome MV3 `/ws/browser` fast-path, Auto Tier 1B Classical CV fallback, `92.08 dB` DSP + Echo Gate + Wake-Word audio stack, and Workflow Intelligence engines.
- **[Chrome Companion Extension (`apps/chrome-extension/README.md`)](./apps/chrome-extension/README.md)** — Loading, daemon token pairing, dynamic Privacy Auto-Blackout Editor, one-click snapshot push, and Chromium verification.
- **[Changelog (`CHANGELOG.md`)](./CHANGELOG.md)** & **[Contributing (`CONTRIBUTING.md`)](./CONTRIBUTING.md)**

---

## License

LibreDive is open-source software licensed under the [MIT License](./LICENSE).
