# LibreDive — Architecture Contracts & Wave 2 Ownership Boundaries

> **Status:** LOCKED by Wave 0 (`repo-architect`) & aligned with Wave 1 Research Verification (#13).  
> **Rule:** Wave 2 parallel builders MUST strictly respect file ownership boundaries below and build against `@libredive/shared` without altering locked contract shapes unilaterally. If a shared type genuinely needs a new field, coordinate via the board before editing `packages/shared`.

---

## 1. Wave 2 File Ownership Matrix (Zero Merge Conflicts)

| Wave 2 Builder | Exclusively Owned Paths | Must NOT Modify |
| :--- | :--- | :--- |
| **`providers-builder`** | `packages/providers/**` | `packages/shared/**`, `package-lock.json`, other packages/apps |
| **`driver-builder`** | `packages/driver/**` | `packages/shared/**`, `package-lock.json`, other packages/apps |
| **`core-builder`** | `packages/core/**` | `packages/shared/**`, `package-lock.json`, other packages/apps |
| **`overlay-ui-builder`** | `packages/overlay-ui/**` | `packages/shared/**`, `package-lock.json`, other packages/apps |
| **`desktop-builder`** | `apps/desktop/**` | `packages/shared/**`, `package-lock.json`, other packages/apps |
| **`sandbox-builder`** | `apps/web-sandbox/**` | `packages/shared/**`, `package-lock.json`, other packages/apps |

> **Pre-Installed Shared Dependencies:** All core dependencies (`typescript`, `vitest`, `tsx`, `esbuild`, `zod`, `ws`, `eventsource-parser`, `react`, `react-dom`, `zustand`, `lucide-react`, `clsx`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `electron`) are ALREADY installed in Wave 0 so Wave 2 builders do NOT race on `package-lock.json`.

---

## 2. Locked Shared Contracts (`@libredive/shared`)

All packages import canonical contracts from `@libredive/shared` (100% isomorphic — zero Node built-ins, safe for both Node/Electron main and Browser/Vite).

### 2.1 Core Action & Grounding Contracts (`packages/shared/src/actions.ts`)
- **Geometry:** `Point { x, y }`, `Rect { x, y, width, height }`, `ScreenDimensions`, `mapToLogicalScreen(...)`, `getRectCenter(...)`, `pointInRect(...)`.
- **`CoordinateSpace`:** `'screenshot-pixels' | 'normalized-1000' | 'normalized-1' | 'som-element-id' | 'none'`.
- **`AccessibilityElement`:** Sequential SoM index `id: number`, `role`, `name`, `value?` (redacted when `isSensitive`), `bounds: Rect`, `enabled`, `focused?`, `actions?`, `pid?`, `windowId?`, `appName?`, `isSensitive?`.
- **`ComputerAction` (Discriminated Union):**
  - Input & Observation: `screenshot`, `zoom`, `click`, `move`, `drag`, `mouse_down`, `mouse_up`, `scroll`, `type`, `key`, `wait`, `cursor_position`, `open_url`, `focus_app`.
  - Guide / Spatial Overlays: `guide_highlight`, `guide_callout` (custom `bgColor`/`textColor` + `arrowTo`), `guide_chart_bands`, `guide_checklist`, `guide_clear`.
- **`ActionBatch`:** `{ actions: ComputerAction[], speak?: string, taskTitle?: string, continuePreviousTask?: boolean }` — supports optimistic multi-step batching (`computer_act`) for 2B models.

### 2.2 Multi-Provider & 3-Role Router Contracts (`packages/shared/src/providers.ts`)
- **`ProviderKind` (29 built-ins):** `llama-cpp`, `ollama`, `lm-studio`, `mlx`, `vllm`, `sglang`, `localai`, `jan`, `webgpu-browser`, `liquid-cloud`, `gemini`, `openai`, `anthropic`, `xai-grok`, `openrouter`, `groq`, `huggingface`, `mistral`, `nvidia-nim`, `together`, `fireworks`, `deepseek`, `cerebras`, `sambanova`, `cohere`, `azure-openai`, `aws-bedrock`, `google-vertex`, `custom-openai`.
- **6 Core Wire Adapters (`packages/providers/src/adapters/`):**
  1. `openai-compat.ts` (handles 18+ OpenAI-compatible providers via declarative config)
  2. `anthropic.ts` (Messages API + `computer_toolset_20260801`, NO beta header needed for Claude 5.x)
  3. `gemini.ts` (REST + Interactions API `computer_use` 0..1000 + `BidiGenerateContent` Live WS 16 kHz in / 24 kHz out)
  4. `realtime-ws.ts` (`llama.cpp` `/v1/realtime` 16 kHz PCM16 in / 24 kHz out, OpenAI GPT-Live 24 kHz, Grok Voice 3.0)
  5. `enterprise.ts` (Azure OpenAI, AWS Bedrock Converse/Mantle, Google Vertex AI)
  6. `webgpu-browser.ts` (`onnxruntime-web/webgpu` + `Lfm3OmniForConditionalGeneration` — NOT Transformers.js auto-loader!)
- **Browser Compatibility Rule for `@libredive/providers`:** Keep `packages/providers/src/index.ts` safe for Vite browser bundles (`apps/web-sandbox`) by using `globalThis.WebSocket` when available and lazy-loading Node `ws` only in Node environments!
- **3-Role Composable Interfaces:** `ModelAdapter` (Role B), `RealtimeVoiceAdapter` / `STTAdapter` / `TTSAdapter` (Role A), `GrounderAdapter` (Role C: Tier 0 A11y → Tier 1 SoM → Tier 2 Native CUA → Tier 3 Visual Grounder `LFM3-VL-2B` / `Holo2-4B` / `Holo2-8B` / `UI-TARS-1.5-7B`).
- **5 Preset Profiles (`RouterPresetId`):** `free-local-lfm3-omni`, `free-local-modular`, `free-cloud-turbo`, `openrouter-free`, `byok-frontier-hybrid` (+ `custom`).
- **Dynamic Catalog Hydration:** Fetch `/models` dynamically for OpenRouter, Ollama (`/api/tags` + `/api/show`), llama.cpp (`/props` + `/v1/models`), Groq (use exact IDs `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`), Gemini, etc.

### 2.3 Cross-Platform OS Driver Contracts (`packages/shared/src/driver.ts`)
- **`DesktopDriver` Interface:** `platform`, `checkPermissions()`, `captureFrame()`, `getAccessibilityTree()`, `getForegroundWindow()`, `getCursorPosition()`, `invokeElement()`, `click()`, `moveCursor()`, `drag()`, `scroll()`, `typeText()`, `hotkey()`, `launchApp()`, `focusWindow()`, `setTakeoverWhitelistRects?()`, `onPhysicalTakeover?()`, `releaseAllHeldInputs()`.
- **Canonical Enums (Locked across UI, Core & Driver):**
  - `ControlMode`: `'auto' | 'act' | 'guide' | 'background' | 'dry-run'` (default `'auto'`)
  - `ModelSpeed`: `'default' | 'fastest'`
  - `MouseSpeed`: `'step-by-step' | 'deliberate' | 'balanced' | 'fast' | 'instant'` (glide durations: `320 / 280 / 130 / 45 / 0 ms`)
  - `KeepFocusMode` (alias `FocusPolicy`): `'automatic' | 'always' | 'never'`
  - `VoiceActivationMode`: `'push-to-talk' | 'vad-wake-word' | 'smart-turn-end' | 'speculative-duplex'`
  - `VoiceRepliesMode`: `'off' | 'confirmations-only' | 'on'` (default `'confirmations-only'`)
- **Safety & Takeover Invariants:**
  - Every synthetic event stamped with `AGENT_EVENT_MAGIC = 0x534B5944` (`macOS` `CGEventSourceUserData`, `Windows` `dwExtraInfo`).
  - Linux X11 uses expected-trajectory window (`80 ms` grace + `14 px` deadband).
  - Physical takeover threshold: `24 px` mouse displacement, `1000 ms` double-`Esc` window.
  - `ConfirmWindow` and `PillWindow` rects are passed via `setTakeoverWhitelistRects()` so clicking "Approve" NEVER triggers human takeover!

### 2.4 Pixel-Exact UI & Design Tokens (`packages/shared/src/overlay.ts` & `skydive-tokens.ts`)
- **Placement (Verified across 22 official frames):** **Top-center** (`top: 12px` macOS / `16px` Win+Linux), draggable horizontally to `top-left`, `top-center`, `top-right`. **NEVER bottom-center.**
- **Dimensions:**
  - Expanded Bar: `320 × 48 px` (`radius: 24px`), auto-widens smoothly to `600px` while typing.
  - Compact Mode: `48px` 6-lobed glowing Cloud Orb overlapping a `32px`-tall frosted status pill (`min-width: 112px`, `max-width: 220px`) by `7px`.
  - Hanging Sub-Pill: `26px` height (`radius: 13px`, `4px` below bar).
- **Exact SVG & Morph Geometry (`SKYDIVE_SVG`, `SKYDIVE_MORPH_SHAPES`):**
  - All 4 official 96-point morph paths (`long`, `narrow`, `bud`, `flower`) extracted directly from `learn_skydive_official.css` for 60fps 380ms CSS path morphing.
  - Exact official 6-lobed cloud outline, monochrome cutout (`viewBox="107 108 809 809"`), rounded triangular AI cursor (`viewBox="0 0 18 18"`), mic glyph (`#111820` dark stroke on light idle bar!), and 4-bar voice waveform.
- **Click Ripple & Aura:**
  - Click ripple: `#216EE9` (light) / `#83C7FF` (dark), `350ms ease-out`, `scale(0.33 → 1.12 → 2.37 → 3.15)`.
  - Perimeter screen-edge aura: **disabled by default (`showPerimeterAura: false`)** for authentic Skydive visual fidelity; optional toggle in Settings.
- **Settings Panel (`OFFICIAL_SKYDIVE_SETTINGS_ROWS`):**
  - Exact 6 Skydive rows (`Open Skydive`, `Custom instructions`, `Model speed`, `Mouse speed`, `Keep focus in Skydive`, `Memory`) + LibreDive tabs (`Providers`, `Models`, `Voice`, `Blackout & Safety`).

### 2.5 Core Daemon HTTP + WebSocket & Electron IPC Protocol (`packages/shared/src/protocol.ts`)
- **Default Endpoint:** `http://127.0.0.1:43120` (REST health/status/settings) & `ws://127.0.0.1:43120/ws` (full-duplex JSON messages).
- **Client → Daemon (`ClientToDaemonMessage`):** `submit_prompt`, `start_voice`, `stop_voice`, `toggle_voice`, `set_mic_muted`, `audio_chunk`, `stop_action`, `emergency_stop`, `resume_from_takeover`, `set_control_mode`, `set_hud_state`, `set_hud_anchor`, `dismiss_annotation`, `clear_annotations`, `safety_decision`, `usage_continue`, `update_settings`, `reset_memory`, `discover_providers`, `select_preset`, `test_provider`, `undo_last_action`, `sandbox_state_sync`, `ping`.
- **Daemon → Client (`DaemonToClientMessage`):** `state_snapshot`, `hud_state_changed`, `task_title_updated`, `voice_levels`, `transcript_delta`, `callout_stream_start`, `callout_stream_delta`, `callout_stream_end`, `annotation_upsert`, `annotation_remove`, `annotations_clear`, `cursor_update`, `click_ripple`, `safety_confirm_request`, `safety_confirm_resolved`, `usage_notice`, `providers_discovered`, `settings_updated`, `action_executed`, `takeover_triggered`, `audio_output_chunk`, `error`, `pong`.
- **Electron IPC (`IPC_CHANNELS`):** Preload exposes a typed `window.libredive` bridge forwarding `SEND_TO_DAEMON` / `DAEMON_EVENT` + window controls (`RESIZE_PILL_WINDOW`, `MOVE_PILL_ANCHOR`, `MINIMIZE_HUD`, `SHOW_HUD`, `OPEN_SETTINGS`, `CLOSE_SETTINGS`, `SUBMIT_SAFETY_DECISION`, `QUIT_APP`).

---

## 3. Three-Window Electron Architecture (`apps/desktop`)

1. **`OverlayWindow`:** Full-screen transparent (`focusable: false`, `hasShadow: false`, `skipTaskbar: true`, `setIgnoreMouseEvents(true)` ALWAYS on all 3 OSes, `setAlwaysOnTop(true, 'screen-saver')`, `setContentProtection(true)`). Renders 60fps AI cursor, click ripples, streaming callouts, vector arrows, chart bands, and optional perimeter aura.
2. **`PillWindow`:** Top-center compact/expanded Liquid Glass HUD (`macOS type: 'panel'`, `hasShadow: false`, `transparent: true`, `frame: false`, `setContentProtection(true)`). Resizes cleanly for Expanded Bar (`320→600 × 48` + hanging sub-pill / reply bubble) or Compact Orb (`48px` orb + `32px` status pill) or Settings sheet.
3. **`ConfirmWindow`:** On-demand Safety Confirmation popover (`380 × 210`, `alwaysOnTop: true`, `setContentProtection(true)`). Bounds MUST be registered via `driver.setTakeoverWhitelistRects()` while open so clicking Approve/Deny never triggers physical takeover!

---

## 4. Verification Gates for Wave 2 & Wave 3

- Every package must pass `npm run typecheck` and `npm test` from repo root.
- `apps/web-sandbox` must build cleanly (`npm run build --workspace=@libredive/web-sandbox`) and serve all UI states, simulated desktop apps (Image Editor, Spreadsheet, Browser, Terminal, Email Composer with Safety Gate, Video Timeline), Guide overlays, Act cursor/ripples, multi-provider switcher, and local daemon connector.
- `apps/desktop` must launch on Ubuntu 24.04 Xvfb (`DISPLAY=:100` — see `NOTES.md`) and pass live 3-window click-through, self-exclusion, safety confirmation, and takeover tests.
