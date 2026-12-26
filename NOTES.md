# LibreDive — Critical Engineering Notes & Verified Pitfalls

> Seeded by Wave 0 (`repo-architect`) from Wave 1 research & `VERIFICATION_REPORT.md` (#13),
> and consolidated with all Wave 2 & Wave 3 empirical findings (#21, #22, #23, #24, #26, #27, #28, #30).
> Every contributor MUST read the section relevant to their package before coding!

---

## 1. Local Models & `LFM3-Omni-2B` Wire Gotchas (`packages/providers`, `packages/core`)

1. **`llama.cpp` `/v1/realtime` Audio Sample Rate Mismatch (CRITICAL!):**
   - `llama-server` / `llama serve` (`v0.8.0` / `b11960+`) expects **16 kHz mono PCM16** in `input_audio_buffer.append` — **NOT** OpenAI's 24 kHz default! Sending 24 kHz audio corrupts ASR/pitch even if `session.update` says `24000`.
   - Output audio from `LFM3-Omni-2B` (LiquidCodec) IS **24 kHz mono PCM16**. Always resample mic input to `16,000 Hz` and play output chunks at `24,000 Hz` (`AUDIO_SAMPLE_RATES.lfm3OmniInputHz` / `lfm3OmniOutputHz`).
2. **`LFM3-Omni-2B` is Non-Reasoning:**
   - Always pass `--reasoning off --temp 0` when spawning `llama serve -hf LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M --port 9931`.
   - Context window is **32K tokens** (smaller than `LFM3-VL-2B` 128K). Enforce **distant screenshot folding** (keep max 2 most recent screenshots as image tokens; fold older turns to 1-line action summaries) so 32K never overflows.
3. **Ollama / LM Studio / SGLang Speech Output Limitation:**
   - `ollama run lfm3-omni`, LM Studio, and SGLang currently produce **text output ONLY** (no 24 kHz LiquidCodec speech output). Only `llama.cpp >= v0.8.0`, `transformers >= 5.20.2`, `mlx-vlm == 0.8.0`, and `onnxruntime-web/webgpu` output native speech. Automatically pair Ollama/LM Studio with modular TTS (`Kokoro-82M` / `Piper` / Web Speech) when `voiceReplies !== 'off'`.
   - Ollama `/v1/chat/completions` does NOT fetch remote HTTP `image_url`s — ALWAYS send `data:image/jpeg;base64,...`, and serialize requests (`maxConcurrency: 1`).
4. **WebGPU Browser Adapter (`LFM3-Omni-2B-ONNX`):**
   - `LiquidAI/LFM3-Omni-2B-ONNX` uses plain ONNX graphs from `Liquid4All/onnx-export` — **NOT** `onnxruntime-genai` and **NOT** standard `Transformers.js` auto-loader!
   - Use `onnxruntime-web/webgpu` with `Lfm3OmniForConditionalGeneration` (or graceful fallback to modular browser voice: `@ricky0123/vad-web` + Moonshine/Web Speech + `kokoro-js`). In `kokoro-js`, always instantiate and explicitly `.close()` a `TextSplitterStream`.
5. **Cloud Provider Wire Quirks:**
   - **Gemini Live WS:** Enforces a strict **120-second client inactivity timeout** (closes with WS code `1008`, no `GoAway`, ping/pong does NOT reset it). Track `lastClientActivityMs` and cleanly close (`1000`) at 90s idle, auto-reconnecting on next VAD trigger.
   - **Groq:** Use exact model IDs `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`, `whisper-large-v3-turbo`. Keep free-tier AX prompts concise (<2K tokens) to stay under TPM limits.
   - **Anthropic Claude 5.x:** Uses `computer_toolset_20260801` with **NO** beta header and rejects legacy `display_width_px`/`display_height_px`. Every `tool_result` MUST echo `"toolset_name": "computer"`.
6. **`@libredive/providers` Browser / Vite Bundle Safety (Verified #26):**
   - Keep **zero** top-level `node:*` or `ws` imports inside `packages/providers/src/`.
   - Use `globalThis.WebSocket` in browser builds and lazy-load `ws` via dynamic `import(/* @vite-ignore */ 'ws')` only in Node when custom HTTP upgrade headers are needed. This guarantees both `apps/web-sandbox` and `packages/core` can import `@libredive/providers` directly without Vite bundler errors.
7. **Live-Verified `llama.cpp v1.2.0-dev (b13368)` + `LFM3-Omni-2B` Wire Notes (Verified #34):**
   - Verified live on 4-core AVX-512 CPU (2.18 GiB RSS, ~21 tok/s decode, 13 ms discovery, 1.5s warm vision+tool call, 1.01× real-time 24 kHz TTS via `scripts/setup-lfm3.sh`).
   - `/v1/realtime` rejects `conversation.item.create` with `type: "input_image"` — route image+audio turns via HTTP `/v1/chat/completions` or inject compact AX text over WS; only `voices: ["female", "male"]` are accepted in `session.update`; barge-in emits `response.done` with `response.status === "cancelled"`; pass `stream_options: { include_usage: true }` for SSE token usage; never call `.trim()` on per-delta streaming text chunks.

---

## 2. Electron 3-Window Overlay, Click-Through & Content Protection (`apps/desktop`, `packages/overlay-ui`)

1. **Linux Has NO `{ forward: true }` on `setIgnoreMouseEvents`:**
   - Never build a single fullscreen interactive+click-through window! On Linux X11/XWayland, `win.setIgnoreMouseEvents(true, { forward: true })` is unsupported and makes the pill permanently unclickable.
   - Always use the **3-Window Architecture**: `OverlayWindow` (`setIgnoreMouseEvents(true)` ALWAYS, `focusable: false`), `PillWindow` (interactive floating capsule), and `ConfirmWindow` (on-demand safety popover).
2. **Self-Exclusion (`setContentProtection(true)`):**
   - Call `win.setContentProtection(true)` on ALL 3 windows (`OverlayWindow`, `PillWindow`, `ConfirmWindow`) so Windows (`WDA_EXCLUDEFROMCAPTURE` `0x11`) and macOS (`NSWindowSharingNone`) exclude LibreDive from screenshots.
   - **macOS SkyLight Pitfall:** Always set `hasShadow: false` on transparent panel windows and NEVER call raw `CGSSetWindowTags` (which wipes bit `0x20` / `NSWindowSharingNone`).
   - **Linux X11 Self-Exclusion:** Electron's `setContentProtection(true)` is a no-op on X11. Mask out `PillWindow` bounds in the perceptual diff and, when capturing frames with active annotations on `OverlayWindow`, exclude our PID via XComposite or use atomic `<8 ms` overlay clear → grab → redraw sync.
3. **Top-Center Placement & Pixel-Exact Visual Parity (#24, #28):**
   - Official Skydive ALWAYS floats at **top-center** (`top: 12px` macOS, `top: 16px` Win/Linux), draggable to `top-left` / `top-center` / `top-right`.
   - Light idle bar microphone stroke MUST be dark **`#111820`** (not white). Dark voice bar uses vivid **`#4AA8FF`** specular rim over dark frosted glass.
   - Perimeter screen-edge glow MUST default to **`false`** (`settings.showPerimeterAura === false`).
   - Always extract official SVG/morph shapes from `packages/shared/src/skydive-tokens.ts` (sourced from intact `learn_skydive_official.css`, NEVER truncated `skydive_css_pretty.css`).
4. **Electron Multi-Window Renderer Wiring & Shadow Clipping (#21, #27, #28):**
   - Inside `apps/desktop`'s dedicated `PillWindow`, pass `positioning="relative"` and `draggable={false}` to `SkydivePill` so OS-level Electron window dragging & edge-snapping IPC owns window motion cleanly.
   - Inside dedicated `ConfirmWindow` / Settings windows, pass `modal={false}` to `SafetyConfirmPopover` and `SkydiveSettingsPanel` and size `ConfirmWindow` to at least `420×280` + shadow padding so Liquid Glass drop shadows never clip.
   - In Vite configs (`apps/web-sandbox/vite.config.ts` and `apps/desktop/vite.config.ts`), alias `@libredive/overlay-ui/styles/skydive.css` explicitly to `packages/overlay-ui/src/styles/skydive.css` before the base `@libredive/overlay-ui` alias so `@import "@libredive/overlay-ui/styles/skydive.css"` resolves in both dev and production builds.
5. **Core Daemon Auto-Spawn Contract (#21, Wave 3):**
   - `apps/desktop`'s `DaemonBridge` checks `http://127.0.0.1:43120/health` and auto-spawns `packages/core/dist/cli.js` (using `ELECTRON_RUN_AS_NODE=1`) or falls back to `tsx packages/core/src/cli.ts`.
   - Always run `npm run build --workspace=@libredive/core` (which bundles `dist/cli.js` and copies `dist/atspi_dump.py` alongside it) before launching or packaging `apps/desktop`.

---

## 3. Bulletproof Takeover Detection, Safety Gate & Wired Daemon (`packages/driver`, `packages/core`)

1. **Tagged Synthetic Events (`AGENT_EVENT_MAGIC = 0x534B5944`):**
   - Prevents the infamous "Dive Makeup #32" bug where the agent mistakes its own clicks/scrolls for human takeover.
   - macOS: stamp `kCGEventSourceUserData = 0x534B5944` on every synthetic `CGEvent`.
   - Windows: stamp `dwExtraInfo = 0x534B5944` on every `SendInput` struct.
   - Linux X11: maintain `expectedCursorState = { x, y, untilMs: now + 80 }` before every `xdotool`/XTest dispatch and ignore displacements `<= 14 px` during the 80 ms grace window; declare takeover on `> 24 px` physical movement.
2. **ConfirmWindow & PillWindow Takeover Whitelisting (`POST /api/whitelist-rects`, #21, #22):**
   - Prevents the infamous "DeskDive #299" bug where moving the mouse to click **Approve** on the safety modal triggers human takeover and cancels the approved action!
   - `apps/desktop`'s `DaemonBridge.syncTakeoverWhitelistRects(rects)` POSTs `{ rects }` to `http://127.0.0.1:43120/api/whitelist-rects` (respecting the locked `@libredive/shared` Zod WS schema), which `SkydiveDaemon` validates with `RectSchema` and forwards to `driver.setTakeoverWhitelistRects(rects)`.
3. **Emergency Stop (`Esc`×2 within `1000 ms`):**
   - Must work via OS-level global hook regardless of whether focus is in the pill text box or a target app.
   - Must immediately call `driver.releaseAllHeldInputs()` (sending `keyup` for Shift/Ctrl/Alt/Meta and `mouseup` for Left/Right buttons) so modifier keys never stick!
4. **Deterministic Pre-Execution Safety Gate:**
   - Runs in TypeScript outside the LLM prompt (immune to indirect prompt injection).
   - Auto-redacts blackout apps (`1Password`, `Bitwarden`, `KeePassXC`, `Keychain Access`), banking domains, and `AXSecureTextField` / `PasswordBox` rects *before* frames leave capture memory.
5. **Wired Daemon Provider Discovery & Secret Redaction (Wave 3 Empirical Fix):**
   - `packages/core/src/wired-daemon.ts` registers all 29 providers from `PROVIDER_CATALOG` and all 5 `ROUTER_PRESETS` into `UnifiedProviderRouter`, keeping runtime API keys in memory only and stripping `apiKey` from all public `/api/providers` and `/api/state` responses.
   - When `ProviderDiscoveryService` discovers live local endpoints (e.g. `llama.cpp` on `:9931`), sync the updated `providerConfigs` into orchestrator settings and fingerprint-diff `onSettingsPersisted` so unrelated setting patches (`voiceReplies`, `select_preset`) never clobber live discovered local URLs!
   - `VoicePipeline` enforces a `96 ms` `minSpeechMs` VAD gate (`zero-silent-burn`) before forwarding PCM16 audio frames to realtime voice adapters — automated audio tests must send at least `>= 100 ms` of speech audio (`>= 1600` samples @ 16 kHz) to trigger forwarding.

---

## 4. Ubuntu 24.04 Linux X11 & DevBox VM E2E Testing Gotchas (Live Verified #23, #28)

1. **`DISPLAY=:99` Is Already Active — Always Use `:100` WITH `-noreset` (CRITICAL!):**
   - Do **NOT** launch `Xvfb :99` — it collides with the VM's pre-running display!
   - **ALWAYS pass `-noreset` to `Xvfb :100`:** Without `-noreset`, Xvfb resets the X server (and snaps the pointer back to screen center) the moment a short-lived `xdotool` client disconnects when no window manager is running!
   - Recommended command:
     ```bash
     Xvfb :100 -screen 0 1280x800x24 +extension COMPOSITE +extension RANDR -ac -noreset &
     ```
   - Avoid launching two concurrent `Xvfb :100` processes with different screen geometries (e.g., `1280x800` vs `1440x900`); serialize X11 tests or allocate a distinct display number (`:101`) when running parallel screenshot harnesses.
2. **NEVER Pass `--sync` to `xdotool mousemove` (Live Verified #23):**
   - `xdotool mousemove --sync X Y` hangs indefinitely on Xvfb if the pointer is already at `(X, Y)`. Always use plain `xdotool mousemove X Y`.
3. **Ubuntu 24.04 Python `gi` / AT-SPI2 Path (Live Verified #23):**
   - Ubuntu's `python3-gi` (`gi.repository.Atspi`) is installed under system `/usr/bin/python3`, NOT pyenv shims. `LinuxDesktopDriver` explicitly prefers `/usr/bin/python3` when spawning `atspi_dump.py`.
   - Because `packages/driver/src/platforms/linux.ts` resolves `atspi_dump.py` relative to `import.meta.url`, `packages/core`'s `build` script copies `packages/driver/src/platforms/atspi_dump.py` into `packages/core/dist/atspi_dump.py` so the bundled `dist/cli.js` finds it automatically.
4. **No `/dev/snd` Audio Hardware in VM:**
   - Pass `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` for Chromium/Playwright browser audio tests, or inject PCM16 audio frames directly over the daemon WebSocket (`audio_chunk`).
5. **CPU-Only VM Requires SwiftShader/ANGLE Flags for Electron:**
   - Launch Electron in VM E2E tests with:
     ```bash
     electron apps/desktop --no-sandbox --ozone-platform=x11 --enable-transparent-visuals --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader
     ```
6. **Vitest Monorepo vs Workspace Config Nuance (#22, #23, #26):**
   - Root `npm test` runs Vitest once from the repo root using root `vitest.config.ts`, covering all 7 workspaces (`packages/*` + `apps/*`).
   - Running `npm test --workspace=@libredive/<pkg>` invokes Vitest from inside the package subdir, which requires a local `<pkg>/vitest.config.ts` with package-relative `include` globs.
7. **npm 12 `allowScripts` Note:**
   - npm 12 blocks `postinstall` scripts by default unless approved (`esbuild`, `electron`). If `electron` binary is missing on a fresh install, run `node node_modules/electron/install.js` (or `npm install-scripts approve electron esbuild`).
8. **Optional Real `LFM3-Omni-2B` CPU Smoke Test:**
   - This VM has ~14 GiB free RAM and AVX-512 support, which is verified sufficient to run `LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M` (~1.4 GB) on CPU for real local smoke testing if desired.

---

## 5. Wave 5 Architecture Notes (`@libredive/mcp-tools`, `@libredive/audio`, Routines & Timeline)

1. **9-Workspace Monorepo:**
   - All 9 workspaces (`packages/shared`, `packages/providers`, `packages/driver`, `packages/mcp-tools`, `packages/audio`, `packages/core`, `packages/overlay-ui`, `apps/desktop`, `apps/web-sandbox`) are wired in root `package.json`, `tsconfig.json`, and `vitest.config.ts` so `npm run typecheck`, `npm test`, and `npm run build` validate every package in one pass.
2. **MCP Tools & `--demo-mcp` Standalone Bundling (`packages/core`, `packages/mcp-tools`):**
   - `packages/core/package.json`'s `build` script bundles `packages/mcp-tools/src/demo-mcp-server.ts` into `packages/core/dist/demo-mcp-server.js` alongside `dist/cli.js` and `dist/atspi_dump.py` so `node packages/core/dist/cli.js --demo-mcp` spawns the real stdio MCP server with plain Node (no `tsx` required in packaged builds).
   - Every tool invoked through `POST /api/tools/call` (both local fast-path `shell_exec`/`fs_*`/`http_fetch_safe`/`clipboard_*` and prefixed `mcp__<server>__<tool>` calls) passes through `SkydiveOrchestrator.callTool()` -> deterministic `SafetyGate` BEFORE execution, and is logged to `ActionTimeline` + `SafetyAuditEntry[]`.
   - Runtime MCP servers can be registered/connected via `POST /api/mcp/servers` and cleanly disconnected/removed via `DELETE /api/mcp/servers/:id`; `wired.stop()` calls `mcpRegistry.disconnectAll()` to prevent orphan stdio subprocesses.
3. **`@libredive/audio` Browser/Vite Safety:**
   - `packages/audio/src/` uses zero `node:*` imports (pure-TS RFC 4648 base64↔PCM16 codecs, inline Blob-URL `AudioWorkletProcessor`, Blackman-windowed sinc 48k→16k anti-aliased resampler, 24kHz micro-fade `PcmStreamPlayer`, procedural `SkydiveSfxEngine`, and honest `WebGpuLfm3Loader` probing) so both `apps/web-sandbox` and `apps/desktop` renderers can import it directly.

---

## 6. Wave 8 Architecture Notes (11 Workspaces, Chrome MV3 `/ws/browser`, Dual `:9931`+`:9932` Cascade)

1. **11-Workspace Monorepo:**
   - Added `packages/browser-bridge` (`@libredive/browser-bridge`) and `apps/chrome-extension` (`@libredive/chrome-extension`, Manifest V3) alongside the existing 9 workspaces. `npm run build` automatically builds `apps/chrome-extension/dist/` (`npm run build:extension`).
2. **Bundled Entrypoint Guard (`P0-R3-1`):**
   - Never rely solely on `import.meta.url === process.argv[1]` for CLI auto-start inside a module imported by another bundle! `packages/mcp-tools/src/demo-mcp-server.ts` uses `isDirectDemoMcpServerRun()` checking BOTH resolved path equality AND basename `/^demo-mcp-server\.(?:ts|js|mjs|cjs)$/` so bundling into `packages/core/dist/cli.js` never hijacks daemon `stdin` EOF or `SIGTERM`.
3. **Chrome MV3 Extension Bridge (`/ws/browser` & `GET /api/browser`):**
   - `SkydiveDaemon` mounts `/ws/browser` alongside `/ws` using `parseExtensionMessage` and `DaemonToExtensionMessageSchema` from `@libredive/browser-bridge`.
   - Incoming `dom_snapshot` messages stream interactive DOM elements (`sandbox_state_sync`) AND merge sensitive-field `blackoutZones` (passwords, credit cards, SSNs, banking domains) directly into `SkydiveOrchestrator`'s active `blackoutZones` for on-device `#0A0B0E` redaction.
4. **Dual `:9931` + `:9932` 2-Model Local Cascade:**
   - `scripts/setup-lfm3.sh --with-vl` runs `LFM3-Omni-2B` on `:9931` and `LFM3-VL-2B-QAD-Q4_0` on `:9932` (`5.42 GiB` combined RSS, `1.0–3.0 px` pure pixel grounding error).
   - `ProviderDiscoveryService` probes both `:9931` (`llama-cpp-local`) and `:9932` (`llama-cpp-vl`); `wired-daemon.ts` automatically registers both and updates `roleAssignments.grounderProviderId = 'llama-cpp-vl'` so Role C visual grounding uses `LFM3-VL-2B` automatically.
5. **Multi-Monitor & Classical CV Canvas Detection (`GET /api/displays`):**
   - `SkydiveDaemon` exposes `GET /api/displays` backed by `driver.getDisplays?.()` (`xrandr` on Linux, macOS/Windows display descriptors, and multi-monitor `SimulatedDesktopDriver`).

---

## 7. Wave 10 Security Hardening Architecture (`@libredive/core`, `@libredive/mcp-tools`, `@libredive/browser-bridge`, Clients)

1. **Per-Boot CSPRNG Bearer Authentication (`P0-CORE-1`):**
   - `SkydiveDaemon` generates a 32-byte CSPRNG hex `authToken` per boot (overridable via `--auth-token` / `LIBREDIVE_AUTH_TOKEN`, persisted with `0600` mode to `~/.libredive/daemon-token` or `--token-file`) and verifies every `/api/*` request (`Authorization: Bearer <token>`) and WebSocket upgrade (`/ws`, `/ws/browser` via `?token=` or `Authorization` header) using `crypto.timingSafeEqual`.
   - Unauthenticated `GET /health` returns only `{ ok: true, authRequired: true }` (no internal telemetry).
   - Desktop (`DaemonBridge`), Web Sandbox (`VITE_LIBREDIVE_TOKEN` / `?token=` / masked Studio input), Chrome Extension (`chrome.storage.local`), and `scripts/libredive.mjs dev` all wire the token automatically and NEVER print or log raw tokens.
2. **Strict Localhost `Origin`, `Host`, and `Content-Type` Enforcement (`P0-CORE-1`):**
   - Replaced `Access-Control-Allow-Origin: *` with a strict localhost/extension Origin allowlist (`http(s)://127.0.0.1(:port)`, `localhost`, `[::1]`, `chrome-extension://*`, `app://*`); foreign Origins and unauthenticated `Origin: null` are rejected with HTTP `403` on both HTTP and WS upgrades (blocking CSRF & CSWSH).
   - Strict `Host` header validation blocks DNS rebinding (`403`). Non-empty `POST`/`PUT`/`PATCH` bodies require `Content-Type: application/json` (`415 Unsupported Media Type` blocks `text/plain` and HTML form CSRF).
3. **Runtime MCP & Provider Redirect Defenses (`P0-CORE-2`, `P0-CORE-3`):**
   - `POST /api/mcp/servers` is deterministically gated by `SafetyGate` (hard-blocked in Guide Mode; requires `critical` confirmation before spawning `stdio` or connecting `http` servers).
   - Changing a provider's `baseUrl` or `wsUrl` without supplying a new `apiKey` drops the cached secret and inherited `extraHeaders` so an endpoint redirect can never exfiltrate a stored API key; sensitive `extraHeaders` and URL credentials are redacted from all public snapshots.
4. **Hardened `SafetyGate`, Deep Secret Scrubbing & Prompt-Injection Isolation (`P0-CORE-4`, `P1-CORE-5`, `P1-CORE-6`):**
   - `yubikeySafeLoginMode` runs AFTER Credential/Password, Blackout, Never List, and built-in destructive/financial/send detectors (never trusting LLM-supplied `intent` alone).
   - `normalizeShellCommand()` strips quote-splitting (`r''m`), backslash escapes (`\rm`), and SQL block comments (`DROP/**/TABLE`) before evaluating destructive shell/interpreter/subshell/exfiltration patterns; `always-allow-session` is disallowed on `critical` rules and requires exact non-wildcard keys; AX context is sanitized and isolated inside `<untrusted_screen_context>` tags.
   - `SessionRecorder`, `GET /api/timeline`, and `GET /api/audit` deep-scrub AWS/GitHub/Stripe/Slack/JWT/PEM/URI secrets.
5. **Pinned-IP SSRF Defense & Recursive Symlink Workspace Jail (`@libredive/mcp-tools`):**
   - `http_fetch_safe` resolves DNS, validates all IPv4/IPv6/octal/hex/decimal/mapped/link-local addresses, rejects redirects to blocked hosts, and pins connections to the validated IP to defeat DNS rebinding.
   - `fs_*` tools enforce canonical `realpath` checks on every path segment (including dangling symlinks and prefix-collision paths like `/workspace-evil`) and reject null bytes / traversal unconditionally.

---

## 8. Wave 11 Architecture Notes (12 Workspaces, `LibreDive-Arena`, Auto Tier 0B/1B, Final P2 Hardening)

1. **12-Workspace Monorepo (`@libredive/benchmark` + `npm run arena`):**
   - Added `packages/benchmark` (`@libredive/benchmark`) and root script `npm run arena` (`tsx scripts/run-arena.mjs`) executing the 10-task reproducible **LibreDive-Arena** suite (`qa/arena/LIBREDIVE_ARENA_REPORT.md` — CV canvas detection, multi-monitor HiDPI precision, Chrome MV3 DOM fast-path, stdio MCP vs GUI speedup, SafetyGate F1, on-device `#0A0B0E` blackout leak check, VAD silence burn, `<5 ms` barge-in, LFM3-VL grounding).
2. **Automatic Tier 0B (Chrome MV3) & Tier 1B (Classical CV Canvas) Grounding Hooks:**
   - `SkydiveOrchestrator` automatically routes browser DOM actions via `browserActionHook` (when Chrome MV3 extension is connected and page is not blacked out) and invokes `cvDetectHook` (`detectUiElements()`, `p50 ~4.8 ms`) whenever OS Accessibility elements are sparse (`< 3` elements in canvas-heavy apps like Photoshop/Premiere).
3. **Interactive Hotkey Recorder & Dynamic Callout Color Swatches:**
   - Settings Row 1 supports live hotkey recording (`rebindOpenShortcut()` in Electron `apps/desktop` with graceful OS-rejection rollback; `matchesShortcutEvent()` in `apps/web-sandbox`), and callout accent color propagates live over Electron IPC (`SET_CALLOUT_COLOR` / `CALLOUT_COLOR_UPDATED`) and Web Sandbox state.
4. **Final P2 Security Closures (`P2-R2-1..3`):**
   - Raw `action.text` scrubbed in audit/timeline logs on credential/blackout rules (`P2-R2-1`); query-string `?token=` restricted to WebSocket upgrades only (`P2-R2-2`); ANSI-C `$'...'` hex/octal escapes and `xargs ... rm` normalized & detected in `SafetyGate` (`P2-R2-3`).

---

## 9. Wave 12 Architecture Notes (13 Workspaces, `@libredive/cli`, Audio Calibration & Provider Advisor)

1. **13-Workspace Monorepo (`@libredive/cli` + `npm run cli` / `npm run build:cli`):**
   - Added `packages/cli` (`@libredive/cli`, standalone executable `packages/cli/dist/bin.js`) providing headless terminal control (`status`, `ask`, `guide`, `providers`, `routines`, `mcp`, `session export`, `memory reset`) authenticated via `--token` / `LIBREDIVE_AUTH_TOKEN` / `0600` `~/.libredive/daemon-token` with strict token scrubbing across stdout/stderr/errors.
2. **Real-Time Audio Calibration, Echo Gate & Wake Word (`@libredive/audio`):**
   - Added ambient noise-floor calibrator, speaker-playback echo gate (preventing 24 kHz TTS self-triggering), and local wake-word detection.
3. **Provider Advisor & Speculative Failover Race (`@libredive/providers`):**
   - Added hardware/network-aware provider advisor and hedged speculative failover racing across configured provider tiers.
4. **Interactive Showcase Video Reel (`qa/demo/`):**
   - Recorded 6-act `1440×900` H.264 showcase reel (`qa/demo/libredive_demo_reel.mp4`, `70.58 s`, `2.01 MB`) and 3×2 storyboard sheet (`qa/demo/libredive_demo_storyboard.png`) with zero console/page/network errors.
