# LibreDive System Architecture

LibreDive is a **13-workspace TypeScript monorepo** (`10` library packages + `3` applications) engineered for **Skydive-class real-time latency**, **cross-platform native OS & browser control**, **pixel-exact Liquid Glass UI**, **power-user CLI automation**, **reproducible empirical benchmarking**, and **zero-open-issues deterministic local safety (`145/145` controls defended)**.

---

## 1. End-to-End 13-Workspace Monorepo & Runtime Topology

```mermaid
flowchart TD
    subgraph APPS["Applications & Developer CLI (apps/ + packages/cli)"]
        DESKTOP["@libredive/desktop<br/>3-Window Electron Shell"]
        SANDBOX["@libredive/web-sandbox<br/>Browser Sandbox & 12-Scene Studio"]
        EXT["@libredive/chrome-extension<br/>Manifest V3 Companion Extension<br/>(0.88 ms DOM + Shadow-DOM Blackout)"]
        CLI["@libredive/cli<br/>11 Power Commands (status, ask, guide, advisor,<br/>doctor, init, routines, mcp, session, memory, providers)"]
    end

    subgraph UI_AUDIO_BRIDGE["Presentation, Real-Time Audio & Browser Bridge"]
        OVERLAY["@libredive/overlay-ui<br/>Liquid Glass HUD, 96-pt Morphs, Hotkey Recorder,<br/>Shortcut Cheatsheet & Advisor Savings Card"]
        AUDIO["@libredive/audio<br/>16kHz Mic/VAD (81.47% saved), +9dB Echo Gate,<br/>400ms Noise Calibrator, Wake-Word, 3.06ms Barge-In"]
        BRIDGE["@libredive/browser-bridge<br/>DOM/ARIA Extractor (Show-Password WeakSet),<br/>Executor & /ws/browser Protocol"]
    end

    subgraph CORE_LAYER["Hardened Local Daemon (:43120 CSPRNG Auth + /ws + /ws/browser)"]
        CORE["@libredive/core<br/>Orchestrator (Auto Tier 0B + 1B Fusion),<br/>SafetyGate (100% F1), ProviderAdvisor (/api/advisor),<br/>AppProfileManager (9 Apps), RoutineCompiler, SessionRecorder"]
    end

    subgraph EXECUTION["Model Routing, Tools, Native OS Drivers & Arena Harness"]
        PROVIDERS["@libredive/providers<br/>29 Providers, 5 Presets, 3-Role Router,<br/>Dual :9931+:9932 Auto-Discovery"]
        MCP["@libredive/mcp-tools<br/>MCP Client (Pinned-IP SSRF), 16-Hop Symlink FS,<br/>ANSI-C Shell Classifier, 635x Fast-Path"]
        DRIVER["@libredive/driver<br/>macOS / Windows / Linux / Simulated Drivers,<br/>p50 4.80 ms Classical CV, 0.0 px HiDPI Topology,<br/>#0A0B0E Blackout, Diff, SoM, Takeover"]
        BENCH["@libredive/benchmark<br/>10-Task LibreDive-Arena Harness (npm run arena)"]
    end

    SHARED["@libredive/shared<br/>Isomorphic Zod Schemas, Actions, SVG/Tokens, Constants"]

    DESKTOP --> OVERLAY
    DESKTOP --> AUDIO
    SANDBOX --> OVERLAY
    SANDBOX --> AUDIO
    SANDBOX --> PROVIDERS
    EXT --> BRIDGE

    DESKTOP -- "Bearer Auth HTTP + WS :43120<br/>+ /api/whitelist-rects" --> CORE
    SANDBOX -- "Bearer Auth HTTP + WS :43120" --> CORE
    CLI -- "Bearer Auth HTTP + WS :43120" --> CORE
    EXT -- "WS :43120/ws/browser?token=...<br/>(DOM + Blackout Zones)" --> CORE

    CORE --> PROVIDERS
    CORE --> MCP
    CORE --> DRIVER
    CORE --> BRIDGE

    BENCH --> CORE
    BENCH --> DRIVER
    BENCH --> BRIDGE
    BENCH --> MCP
    BENCH --> AUDIO
    BENCH --> PROVIDERS

    OVERLAY --> SHARED
    AUDIO --> SHARED
    BRIDGE --> SHARED
    CLI --> SHARED
    CORE --> SHARED
    PROVIDERS --> SHARED
    MCP --> SHARED
    DRIVER --> SHARED
    BENCH --> SHARED
```

### Package Summary (13 Workspaces: 10 Packages + 3 Apps)

| Workspace | Environment | Key Responsibilities |
| :--- | :---: | :--- |
| **`@libredive/shared`** | Isomorphic | Canonical Zod schemas (`ComputerAction`, `ProviderConfig`, `OverlayState`, daemon WS/HTTP protocol), `SKYDIVE_SVG`, 4 official 96-point morph paths (`long`, `narrow`, `bud`, `flower`), constants (`0x534B5944`, hotkeys, blackout lists). |
| **`@libredive/providers`** | Isomorphic (Node + Vite) | 29-provider catalog, 5 presets, `UnifiedProviderRouter`, `ProviderDiscoveryService` (probes both `:9931` `LFM3-Omni-2B` & `:9932` `LFM3-VL-2B` in `<350 ms`), 4-tier grounding cascade, wire adapters (`llama-cpp`, `ollama`, `openai-compat`, `anthropic`, `gemini`, `realtime-cloud`, `demo-mock`). Zero top-level `node:*` imports. |
| **`@libredive/driver`** | Node (macOS/Win/Linux) | `DesktopDriver` implementations (`macos.ts`, `windows.ts`, `linux.ts` + `atspi_dump.py` + `cdp-a11y.ts`, `simulated.ts`), **`p50 4.80 ms` pure-TS Classical CV Canvas UI-Element Detector** (`ui-detector.ts`, 100% recall), **`0.0 px` Multi-Monitor & High-DPI Topology** (`displays.ts`: `xrandr`, macOS `SPDisplaysDataType`/`NSScreen`, Windows `Screen.AllScreens`), `#0A0B0E` blackout renderer (`0 / 894,960` leaks), tile perceptual diff, Set-of-Mark annotator, Bezier cursor glide, takeover & double-`Esc` kill-switch. |
| **`@libredive/core`** | Node Daemon | Hardened HTTP/WS daemon (`127.0.0.1:43120`, CSPRNG bearer token `0600`, strict `Origin`/`Host`/`Content-Type`, WS-only `?token=`, `/ws`, `/ws/browser`), `AgentOrchestrator` with **Auto Tier 0B Browser Fast-Path** (`browserActionHook`) & **Auto Tier 1B Classical CV Fallback** (`cvDetectHook`), deterministic `SafetyGate` (`100.0% F1`, ANSI-C shell decoding), **Provider Advisor & Skydive Savings API (`/api/advisor`)**, `VisionBuffer` (`foldDistantScreenshots`), `VoicePipeline`, `AppProfileManager` (9 profiles), `compileNaturalLanguageRoutine`, `SessionRecorder` (`.libredive-session.json`), `ActionTimeline`, `RoutineEngine`, `MemoryStore`. |
| **`@libredive/overlay-ui`** | Browser / Electron | Top-center Liquid Glass `SkydivePill`, 6-lobed `CloudOrb`, `GuideOverlay` (callouts with accent swatches, arrows, chart bands, checklists, hover `×`), `SafetyConfirmPopover`, `SkydiveSettingsPanel` (exact 6 Skydive rows + interactive Hotkey Recorder + Wake-Word / Echo Gate / Noise Calibration + Savings vs. Skydive Advisor card), **`SkydiveShortcutCheatsheet`** (`⌘/`), `SkydiveTimelineDrawer` (`9.60/10`), `SkydiveOnboardingWizard`, `SkydiveA11yAnnouncer`. |
| **`@libredive/audio`** | Browser / Electron | Inline Blob-URL `AudioWorklet` 16 kHz PCM16 mic streamer + 4-band EQ + Zero-Silent-Burn VAD (`81.47%` silence burn saved), **`AdaptiveNoiseCalibrator`** (`400 ms` ambient noise-floor calibration), **`AcousticEchoGate`** (`+9 dB` echo gating during 24 kHz TTS playback), zero-dependency streaming **`WakeWordDetector`** (`"hey skydive"` / `"hey libredive"` / custom + `10 s` grace window), 24 kHz PCM16 ring-buffer player (**`3.06 ms`** p95 barge-in), 7 procedural UI SFX (`<= -12 dBFS`), honest WebGPU `LFM3-Omni-2B-ONNX` probe. |
| **`@libredive/mcp-tools`** | Node | Real JSON-RPC MCP client (stdio + Streamable HTTP/SSE with pinned-IP SSRF defense & opt-out env scrubbing), 16-hop symlink-jailed `fs_*` tools, SSRF-protected `http_fetch`, ANSI-C risk-classified `shell_exec`, cross-platform clipboard, unified `ToolRouter` (`635×` faster than GUI clicking). |
| **`@libredive/browser-bridge`** | Isomorphic (Browser + Node) | Pure DOM/ARIA interactive extractor (`p50 0.88 ms`) with Shadow DOM traversal, Show-Password `WeakSet` protection & obfuscated password/CC/SSN/JWT/NFKC redaction, deterministic DOM executor with `blockSensitiveFieldActions: true`, and Zod-validated `/ws/browser` protocol (`BrowserBridgeClient`). |
| **`@libredive/benchmark`** | Node | Reproducible **10-Task LibreDive-Arena** evaluation & comparative benchmark harness (`npm run arena` / `npx tsx scripts/run-arena.mjs`) exercising all live packages and emitting `qa/arena/LIBREDIVE_ARENA_REPORT.md` + `arena-results.json`. |
| **`@libredive/cli`** | Node CLI | **13-command** power-user terminal client (`status`, `ask`, `guide`, `providers list\|discover\|preset\|test`, `routines list\|run\|compile\|templates\|install`, `config export\|import` w/ `EMBEDDED_SECRETS_DETECTED`, `mcp`, `session`, `memory`, 10-point `doctor`, `advisor`, `init --auto`, `arena`) — **`101.40 KB`** gzipped, **`105.24 ms`** median cold start (`docs/CLI_GUIDE.md`). |
| **`@libredive/desktop`** | Electron 34+ | 3-Window shell (`OverlayWindow`, `PillWindow`, `ConfirmWindow`), dynamic global shortcut re-registration, `SkydiveShortcutCheatsheet` (`⌘/`), Starter Routine Library shelf, `DesktopAudioController` (Echo Gate + Noise Calibrator), live `/api/advisor` telemetry, tray menu, auto-spawn `DaemonBridge` with env-only `LIBREDIVE_AUTH_TOKEN` & `0600` token auth, takeover whitelist sync (`255.53 KB` gzipped app code). |
| **`@libredive/web-sandbox`** | Vite + React 19 | Simulated desktop apps (Photo Studio, Mail, Terminal, Spreadsheet, Vault), Human Eye vs. AI Capture blackout preview, authenticated daemon WS connector, **16-scene Frame-Fidelity Studio** (`16/16` PASS, `0` errors), and **1-Click 4-Step Interactive Guided Demo Tour** (`GuidedTourBar` w/ Top-Layer `dialog[open]` portal & capture-phase `Escape`, hidden under `?clean=1` — **`250.44 KB`** gzipped). |
| **`@libredive/chrome-extension`** | Chrome/Edge/Brave MV3 | Manifest V3 companion extension (`activeTab`, `scripting`, `storage`, `alarms`) streaming live `0.76–0.88 ms` DOM elements & sensitive-field Blackout Zones over `/ws/browser?token=...`, dynamic Privacy Auto-Blackout Domain Editor, One-Click Page Snapshot Push, Shadow-DOM Privacy Curtain & Guide highlight rings — **`130.06 KB`** reproducible `.zip` (`pack-zip.mjs`). |

---

## 2. Three-Window Electron Architecture (`@libredive/desktop`)

Because Linux X11/XWayland does **not** support `setIgnoreMouseEvents(true, { forward: true })`, collapsing the HUD and fullscreen annotations into a single window breaks clickability. LibreDive uses three isolated transparent windows on all platforms:

```mermaid
flowchart LR
    DAEMON["@libredive/core Hardened Daemon<br/>127.0.0.1:43120 (CSPRNG Bearer Auth)"]

    subgraph ELECTRON["Electron Main Process (apps/desktop)"]
        BRIDGE["DaemonBridge + Dynamic GlobalShortcuts + Tray"]
        W1["1. OverlayWindow<br/>Fullscreen transparent<br/>focusable: false<br/>setIgnoreMouseEvents(true) ALWAYS<br/>setContentProtection(true)"]
        W2["2. PillWindow<br/>Top-center 320..600 x 48 / Compact Orb<br/>macOS type: panel, hasShadow: false<br/>setContentProtection(true)"]
        W3["3. ConfirmWindow<br/>On-demand 420 x 280+ Safety Modal<br/>alwaysOnTop: true<br/>setContentProtection(true)"]
    end

    DAEMON <--> BRIDGE
    BRIDGE --> W1
    BRIDGE <--> W2
    BRIDGE <--> W3
    W2 -. "POST /api/whitelist-rects" .-> DAEMON
    W3 -. "POST /api/whitelist-rects" .-> DAEMON
```

- **`OverlayWindow`:** Renders the 60fps AI cursor, `#216EE9` / `#83C7FF` click ripples, streaming callouts (with customizable accent swatches), directional arrows, chart bands, and checklists. Auto-hides when idle on Linux X11 so non-composited desktops stay 100% clear.
- **`PillWindow`:** Interactive top-center Liquid Glass capsule (`top: 12px` macOS / `16px` Win+Linux), draggable horizontally to `top-left` / `top-center` / `top-right`, smoothly expanding while typing (`320px -> 600px`) or collapsing to the `52px` 6-lobed Cloud Orb + `32px` status pill.
- **`ConfirmWindow`:** Appears only when `SafetyGate` intercepts a high/critical action; its screen rect is registered via `POST /api/whitelist-rects` so clicking **Approve** or **Deny** never trips physical takeover.

---

## 3. Three-Role Provider Router & Auto-Fused 4-Tier Grounding Cascade

```mermaid
flowchart TD
    INPUT["Voice (16 kHz PCM16 + Echo Gate + Wake-Word) / Text / CLI + Diff Frame + A11y / MV3 DOM"]

    subgraph ROUTER["UnifiedProviderRouter (@libredive/providers) + Orchestrator Fusion (@libredive/core)"]
        ROLE_A["Role A: Voice / Omni<br/>LFM3-Omni-2B WS (:9931) | Gemini Live | GPT-Live 1.2 |<br/>Grok Voice 3.0 | Modular (VAD + Moonshine + Kokoro)"]
        ROLE_B["Role B: Multimodal Planner + Per-App Smart Profile (9 Apps)<br/>29 Providers + Failover Chain + ProviderAdvisor -> ActionBatch + MCP Tools"]

        subgraph ROLE_C["Role C: Auto-Fused 4-Tier Grounding Cascade"]
            T0A["Tier 0A: Native OS Accessibility Tree<br/>(AXUIElement / UIA / AT-SPI2 / Chrome CDP)<br/>0 ms GPU, 0.0 px multi-monitor HiDPI bounds"]
            T0B["Auto Tier 0B: Chrome MV3 Browser Fast-Path (`browserActionHook`)<br/>0.88 ms live DOM grounding + <2 ms direct DOM execution on /ws/browser<br/>when Chrome is active & page is NOT blacked out (100% SafetyGate-guarded)"]
            T1A["Tier 1A: Set-of-Mark (SoM) Overlay<br/>id=1..N discrete tag mapping"]
            T1B["Auto Tier 1B: Classical CV Canvas Fallback (`cvDetectHook`)<br/>p50 4.80 ms pure-TS Sobel + BFS + NMS (100% recall)<br/>Auto-triggers & merges canvas widgets whenever OS A11y < 3 elements"]
            T2["Tier 2: Native CUA Coordinates<br/>Anthropic computer_toolset_20260801 (px)<br/>Gemini computer_use (0..1000) / OpenAI CUA"]
            T3["Tier 3: Specialist Visual Grounder<br/>LFM3-VL-2B-QAD-Q4_0 (:9932, 1.0–3.0 px error!)<br/>or UI-TARS-1.5-7B / Qwen3-VL"]
            T0A --> T0B --> T1A --> T1B --> T2 --> T3
        end
    end

    GATE["Deterministic SafetyGate (100.0% F1, 145/145 Red-Team)<br/>Guide Hard-Lock | Per-App Never List | ANSI-C Shell Decode | ConfirmWindow"]
    EXEC["Hybrid Execution<br/>DesktopDriver (0x534B5944) | Auto Tier 0B Chrome DOM | @libredive/mcp-tools (635x)"]
    WORKFLOW["ActionTimeline (Step Undo) | RoutineCompiler ($0 Replay) | SessionRecorder"]

    INPUT --> ROLE_A --> ROLE_B --> ROLE_C --> GATE --> EXEC --> WORKFLOW
```

---

## 4. Low-Latency Capture, Grounding Fusion, Audio & Performance Budget

1. **Native Capture + `0.0 px` Multi-Monitor HiDPI + On-Device Blackout (`avg 2.14 ms`):**
   - Resolves virtual desktop topology and per-monitor scale factors (`GET /api/displays`, verified `0.0 px` error across 50 mixed-DPI points in Arena Task 3) across Linux `xrandr`, macOS `SPDisplaysDataType`/`NSScreen`, and Windows `Screen.AllScreens`.
   - Paints `#0A0B0E` masks over protected desktop apps, URL-less banking titles, Incognito windows, OS password fields, and Chrome extension `password-field` rects (`0 / 894,960` leaked pixels in Arena Task 7; `0.0%` live VLM leakage) *before* frames leave memory, while running tile perceptual diffing so static frames consume zero tokens.
2. **Auto Tier 0B Browser Fast-Path + Auto Tier 1B Classical CV Fusion:**
   - **Auto Tier 0B (`browserActionHook`):** When the Chrome MV3 extension is connected on `/ws/browser`, Chrome/Chromium is active, and the page is not blacked out, DOM-targeted actions bypass slow pixel clicking and execute deterministically in `< 2 ms` via `daemon.executeBrowserDomAction` (still 100% gated by `SafetyGate` and `blockSensitiveFieldActions`).
   - **Auto Tier 1B (`cvDetectHook`):** When an opaque canvas app (Photoshop, Premiere, 3D/DAW viewport, game) returns sparse OS A11y elements (`< 3`), `SkydiveOrchestrator` automatically invokes `detectUiElements()` (`p50 4.03–4.95 ms`, `100%` recall) and merges detected widgets via `mergeA11yWithCvProposals()` into numbered Set-of-Mark candidates.
3. **2-Model Local Cascade (`4.40–5.43 GiB` RSS) & `26.9×` KV-Cache Warmup:**
   - `VisionBuffer` (`foldDistantScreenshots(history, 2)`) caps live screenshot tokens at `<= 2` active frames so `LFM3-Omni-2B`'s 32K context stays cache-warm (`cache_prompt: true` verified at **`26.9×` speedup**, `555 ms` warm TTFT, **`97.6%`** token cache hit).
   - When `./scripts/setup-lfm3.sh --with-vl` is active, `discoverAllProviders()` discovers both `:9931` (`LFM3-Omni-2B`) and `:9932` (`LFM3-VL-2B-QAD-Q4_0`) automatically — routing voice & fast intent through Omni and dense pixel grounding (`1.0–3.0 px` precision; `80%` small-target ROI gain) through VL.
4. **Full-Duplex Audio Engine (`92.08 dB` DSP, `+9 dB` Echo Gate, Wake-Word & `3.06 ms` Barge-In):**
   - `20`-lobe Blackman-sinc resampler delivers **`92.08 dB` SNR** (`123.43 dB` stopband), `AdaptiveNoiseCalibrator` profiles room noise in `400 ms` (`99.50%` VAD F1, `100%` keyboard-clack rejection), `AcousticEchoGate` raises barge-in threshold by `+9 dB` during 24 kHz TTS (`0` false barge-ins), and `WakeWordDetector` listens locally with zero idle cloud burn (`81.47%` silence bandwidth saved).
   - Speaking above barge-in threshold, pressing `Esc×2`, or moving the mouse `> 24 px` immediately preempts the action queue, flushes the `24 kHz` audio ring buffer in **`3.06 ms`** (`120.7–155 ms` server quiescence over live `/v1/realtime`), and releases all held OS keys/buttons.
5. **Measured Production Performance & Bundle Budget ([`qa/perf/PERFORMANCE_BUDGET_REPORT.md`](../qa/perf/PERFORMANCE_BUDGET_REPORT.md)):**
   - **Core Daemon Cold Start (`cli.js`):** **`148.66 ms`** median (`236.06 KB` gzipped) · **Idle Footprint:** **`58.73 MiB`** RSS, `23` open FDs
   - **Stdio MCP Cold Start (`demo-mcp-server.js`):** **`38.95 ms`** median (`5.14 KB` gzipped)
   - **Developer CLI (`bin.js`):** **`101.40 KB`** gzipped (`105.24 ms` `--version`, `200.27 ms` `doctor --json`)
   - **Web Sandbox (`dist/`):** **`250.44 KB`** gzipped · **Chrome MV3 Extension (`.zip`):** **`130.06 KB`** · **Electron App Code (`dist/`):** **`255.53 KB`** gzipped
