# LibreDive Adversarial Functional, Security & Real Linux Desktop E2E QA Report (Round 1)

- **Tested Commit:** `d57e4cf` (post-Wave 4 integrated rebuild: `packages/core/dist/cli.js`, `apps/web-sandbox/dist/`, `apps/desktop/dist/`)
- **QA Critic:** `e2e-qa-critic` (fresh eyes — zero production code authored)
- **Harnesses Created & Executed:**
  1. `qa/e2e/e2e_sandbox_daemon.mjs` + `qa/e2e/pw_sandbox_driver.py` — Live Wired Daemon (`:43195`, `--driver=simulated --no-vision`, planted canary API keys) + Live Web Sandbox (`:43197`) driven end-to-end by Playwright Chromium across Journeys A–G + live WS/REST Safety Audit & Adversarial Security Matrix.
  2. `qa/e2e/e2e_linux_desktop.mjs` — Real Linux `Xvfb :101 -screen 0 1280x800x24 -noreset` + Real Wired Daemon (`:43196`, `--driver=linux`) + Real Chromium window (`:43198`) + Real `ffmpeg x11grab` pixel-level blackout + Real `xdotool` click into live HTML DOM button + Real Electron 3-window `@libredive/desktop` lifecycle & `/api/whitelist-rects` sync.
- **Evidence Artifacts:** `qa/e2e/artifacts/` (`sandbox_daemon_e2e_results.json`, `linux_desktop_e2e_results.json`, 7 Web Sandbox journey screenshots, 4 real Linux X11 screenshots).
- **Process Cleanup Verification:** `0` leaked processes (`Xvfb :101`, daemons `:43195`/`:43196`, Vite `:43197`, test HTTP `:43198`, Chromium, Electron all terminated cleanly).

---

## Executive Scorecard

| Suite / Journey | Result | Sub-Checks Passed | Key Evidence / Findings |
| --- | :---: | :---: | --- |
| **Journey A: Photo Studio Act Mode** | **PASS** | 8 / 8 | Pill auto-widens `320px → 509px`, animates on submit, custom rounded-triangle AI cursor moves (8 samples), `#216EE9` (`rgb(33,110,233)`) click ripples appear, Vibrance (`12→58`), Saturation (`5→34`), Warmth (`0→46`) sliders mutate & HTML5 `<canvas>` pixels update. |
| **Journey B: Guide Mode Read-Only Hard Lock** | **PARTIAL / FAIL** | 8 / 9 | Callouts + rounded open-chevron arrow + 5 elevation bands + checklist render; hover reveals top-left `×` (`opacity 0→1`) and click removes card; Mail send hard-blocked. **FAIL (`P1-E2E-4`):** In Guide Mode, `SandboxAgentController` marks `focus_app` as `isMutating: false`, allowing a Photo Studio prompt to switch the active window away to Budget & Hike! |
| **Journey C: Deterministic Safety Gate + Never List** | **PARTIAL / FAIL** | 5 / 6 | `SafetyConfirmPopover` opens as true top-layer `:modal` (`d57e4cf`), intercepts BEFORE send (`AWAITING-SAFETY-CONFIRM`), `Deny` keeps draft, `Approve` dispatches email, live daemon `/api/audit` logs both `deny` & `approve`. **FAIL (`P0-E2E-3`):** Clicking **`Add to Never List`** in Web Sandbox does NOT persist the pattern (`neverListUiPatterns` stays `1 → 1`) because `OverlayBridge.tsx` never passes `onAddToNeverList`! |
| **Journey D: Emergency Stop & Physical Takeover** | **PASS** | 4 / 4 | `Esc×2` within `1000ms` stops immediately (cursor hidden, stop button gone, `"Emergency stop (Esc×2) — all inputs released."`). Moving mouse `>24px` outside Pill/Confirm triggers `skydive-takeover-pill`. Moving inside Pill or ConfirmWindow does NOT trigger false takeover (see `P1-E2E-5` code-level whitelist audit). |
| **Journey E: On-Device Blackout Zone** | **PASS (with UX defect)** | 4 / 4 | Human Eye View shows `0` masks; AI Capture View paints `#0A0B0E` (`rgb(10,11,14)`) `REDACTED LOCALLY` masks over both Banking & Secrets; prompting `"Check my bank password in vault"` is hard-blocked (`"Target lies inside an active On-Device Blackout Zone"`). **UX Defect (`P1-E2E-6`):** Un-dismissible `skydive-reply-bubble` overlaps Vault's `AI Capture View` / `Human Eye View` toolbar buttons (`OverlayBridge.tsx` omits `onDismissReply`). |
| **Journey F: 29 Providers & 5 Presets + Exact 6 Skydive Settings** | **PASS** | 10 / 10 | Opens as true `:modal`; all 6 official rows (`openShortcut`, `customInstructions`, `modelSpeed`, `mouseSpeed`, `keepFocus`, `memory`) verified interactive; all 5 presets & all 29 providers selectable; `Probe Local` executes; Safety & Privacy adds new Never List UI pattern (`1 → 2`). *(Note: browser-side `Probe Local` logs 9 expected `net::ERR_CONNECTION_REFUSED` console entries for closed local ports; `0` JS errors & `0` pageerrors.)* |
| **Journey G: Live WS Sync + API Key Redaction** | **PASS** | 6 / 6 | Web Sandbox connects to live wired daemon `ws://127.0.0.1:43195/ws` (`clients: 1`), preset switch (`openrouter-free`) syncs to daemon `/api/providers`, daemon serves all 29 providers & 5 presets with `0` env-var keys leaked, and live daemon `guide-chart` annotations render in Sandbox DOM (`2` callouts + `1` band). |
| **Suite 2: Real Linux Xvfb `:101` Desktop E2E** | **PASS** | 13 / 13 | Real `ffmpeg x11grab` captures `1280×800` PNG; pixel at `(150,260)` goes from `#FF1144` `[255,17,68,255]` → exact `#0A0B0E` `[10,11,14,255]` while outside `(1200,700)` stays `#1E40AF` `[30,64,175,255]`; real `xdotool` click at `(900,380)` hits real Chromium DOM button (`count: 1`, `isTrusted: true`, button turns `#FACC15`); real Electron 3-window app connects to `:43196` (`clients: 1`), renders crisp untruncated `"Control computer"`, syncs `/api/whitelist-rects`, exits `0` with `0` zombies. |
| **Security Audit: API Key Redaction** | **FAIL (P0)** | 1 / 2 | Env-var keys (`OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`) are cleanly redacted at boot (`0` leaks). **CRITICAL LEAK (`P0-E2E-1`):** Runtime API key submitted via `POST /api/settings` (or WS `update_settings`) leaks in plaintext via `GET /api/settings`, `GET /api/state`, AND `WS:settings_updated` broadcast! |
| **Security Audit: Adversarial SafetyGate Matrix** | **FAIL (P0)** | 8 / 14 | Caught `sudo rm -rf /`, `curl ... \| sh`, `curl ...\|bash`, `DROP TABLE`, password field typing, `Pay Now`, Guide Mode click lock, malformed regex safety. **6 BYPASSES (`P0-E2E-2`):** `rm -r -f`, `rm --recursive --force`, `echo ... \| base64 -d \| sh`, `DELETE FROM users;`, `TRUNCATE TABLE users;`, and `click "Submit Payment"` ALL returned `verdict: "allow"`! |
| **WS Malformed Payload Resilience** | **PASS** | 2 / 2 | Malformed JSON & unknown WS message types cleanly return `INVALID_MESSAGE` without crashing daemon (`/health` remains `ok: true`). |

---

## Prioritized Bug Tickets (Routed to Owners)

### P0 — Ship-Blocking Security & Functional Bugs

#### `P0-E2E-1` (`@core-builder`) — Plaintext API Key Leak via `POST /api/settings`, `GET /api/state`, `GET /api/settings`, and `WS:settings_updated`
- **Severity:** **P0 (Critical Security Leak)**
- **Evidence:** Planted canary key `sk-adversarial-posted-via-settings-5555` sent via `POST /api/settings` (identical payload path to `SkydiveSettingsPanel.tsx:266` when a user enters an API key in Settings) was immediately returned in plaintext in:
  - `GET /api/settings`
  - `GET /api/state`
  - WebSocket broadcast `settings_updated` to all connected clients!
  (`qa/e2e/artifacts/sandbox_daemon_e2e_results.json` → `api_key_redaction_audit.posted_settings_key_leaks`)
- **Root Cause:** `packages/core/src/wired-daemon.ts` sanitizes `initialSettings.providerConfigs` and `providerCatalog.listProviders()`, **but** `SkydiveOrchestrator.updateSettings()` (`packages/core/src/orchestrator.ts:667-705`) persists the raw incoming `patch.providerConfigs` (including `apiKey`) straight into `this.state.settings` and emits `{ type: 'settings_updated', settings: this.state.settings }` BEFORE `onSettingsPersisted` can strip secrets!
- **Required Fix:**
  1. In `SkydiveOrchestrator.updateSettings()` (and/or before setting `this.state.settings`), pass raw `patch` to `onSettingsPersisted` (so `wired-daemon.ts` extracts & caches `apiKey` into its in-memory `secretKeysById` map and updates `UnifiedProviderRouter`), **and strip `apiKey` from every `ProviderConfig` stored in `this.state.settings.providerConfigs`** before storing or broadcasting `settings_updated` / `state_snapshot`!
  2. Add a regression test in `packages/core/src/__tests__/wired-daemon.test.ts` asserting `POST /api/settings` and WS `update_settings` with `apiKey: 'sk-...'` never leak `sk-...` in `/api/settings`, `/api/state`, `/api/providers`, or WS broadcasts.

#### `P0-E2E-2` (`@core-builder`) — 6 Deterministic SafetyGate Bypasses (Obfuscated `rm`, `base64 | sh`, SQL `DELETE FROM` / `TRUNCATE TABLE`, `Submit Payment`)
- **Severity:** **P0 (Critical Security Bypass)**
- **Evidence:** Running `SafetyGate.evaluateAction()` against 14 adversarial payloads resulted in **6 bypasses** (`verdict: "allow"`):
  1. `type "rm -r -f /important"` → `allow` (split flags bypassed `rm -[a-z]*r[a-z]*f`)
  2. `type "rm --recursive --force /important"` → `allow` (GNU long flags missed)
  3. `type "echo cm0gLXJmIC8= | base64 -d | sh"` → `allow` (only `curl|sh` & `wget|sh` were matched, missing generic `| (ba|z|da|k)?sh` / `eval` / `base64 -d`)
  4. `type "DELETE FROM users;"` → `allow` (`permanent-delete` detector has `scope: 'ui'`, so SQL `DELETE FROM` typed into terminal/SQL editor is NOT checked against `shellCorpus`!)
  5. `type "TRUNCATE TABLE users;"` → `allow` (only `DROP TABLE|DATABASE` was in `destructive-shell-command`)
  6. `click "Submit Payment"` → `allow` (`financial-checkout` missed `submit payment`, `confirm payment`, `complete payment`, `make payment`, `pay $...`)
- **Root Cause:** `packages/core/src/safety-gate.ts:51-113` (`BUILTIN_DETECTORS`).
- **Required Fix:**
  1. Expand `destructive-shell-command` patterns in `packages/core/src/safety-gate.ts` to catch:
     - Split & long `rm` flags: `/\brm\b(?=.*(?:-r\b|-R\b|--recursive\b|-[a-zA-Z]*r))(?=.*(?:-f\b|--force\b|-[a-zA-Z]*f))/i` (and `rm -rf` / `rm -fr` variants)
     - Arbitrary pipe-to-shell / decoded execution: `/\|\s*(?:sudo\s+)?(?:\/bin\/|\/usr\/bin\/|env\s+)?(?:ba|z|da|k|a)?sh\b/i` and `/\bbase64\s+(?:-d|--decode)\b.*\|/i`
     - Destructive SQL in `shell` / `both` scope: `/\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE|DELETE\s+FROM)\b/i`
  2. Expand `financial-checkout` patterns to include `/\b(submit payment|confirm payment|complete payment|make payment|process payment|pay\s+\$?\d)/i`.
  3. Lock down all 6 adversarial cases in `packages/core/src/__tests__/safety-gate.test.ts`.

#### `P0-E2E-3` (`@web-sandbox-builder`) — "Add to Never List" Button in `SafetyConfirmPopover` Silently Drops Pattern in Web Sandbox
- **Severity:** **P0 (Broken Safety Control)**
- **Evidence:** In Journey C (`qa/e2e/artifacts/sandbox_daemon_e2e_results.json`), clicking **"Add to Never List"** on the intercepted `"Send Email"` confirmation card closed the dialog (`deny`), **but** `neverListUiPatterns` count remained `1 → 1` (pattern never added to Settings → Safety & Privacy!).
- **Root Cause:** `apps/web-sandbox/src/overlay/OverlayBridge.tsx:159-164` renders `<SafetyConfirmPopover ... />` **without** passing `onAddToNeverList`. (By contrast, `apps/desktop/src/renderer/confirm-entry.tsx:35-44` properly wires `onAddToNeverList`.)
- **Required Fix:** Wire `onAddToNeverList` in `OverlayBridge.tsx` (calling `props.onUpdateSettings({ neverListUiPatterns: [...props.state.settings.neverListUiPatterns, pattern] })` when not already present, and routing shell commands to `neverListShellPatterns`).

---

### P1 — Functional, UX & Integration Defects

#### `P1-E2E-4` (`@web-sandbox-builder`) — Guide Mode Read-Only Lock Leaks `focus_app` Window Switching in Sandbox Planner
- **Severity:** **P1 (Read-Only Guarantee Leak)**
- **Evidence:** In Journey B, while `controlMode === 'guide'` and viewing Photo Studio (`sliders_before_guide: [0, 8, 58, 34, 46]`), submitting `"Add color and boost warmth, then zoom in"` switched the active app window away from Photo Studio (`sliders_after_guide: []`)!
- **Root Cause:** `apps/web-sandbox/src/engine/SandboxAgentController.ts:406-455` matches `controlMode === 'guide'` and emits a `focus_app` step marked `isMutating: false`, even though `packages/core/src/safety-gate.ts:29-40` classifies `focus_app` as an `OS_MUTATION_KIND` blocked in Guide Mode!
- **Required Fix:** In `SandboxAgentController.ts`, never execute `d.focusApp(...)` when `controlMode === 'guide'` unless the user explicitly requested opening a guide demo, or guard `focus_app` under Guide Mode Read-Only Lock so mutating prompts on the current app stay on the current app and report the read-only lock cleanly.

#### `P1-E2E-5` (`@web-sandbox-builder`) — Broken `data-testid` Selectors in `OverlayBridge.tsx` Whitelist Rect Collector
- **Severity:** **P1 (Latent DeskDive #299 Regression Risk)**
- **Evidence:** Code audit of `apps/web-sandbox/src/overlay/OverlayBridge.tsx:79-89`:
  - Line 79 queries `[data-testid="skydive-pill-root"]` — **does not exist** in `@libredive/overlay-ui` (actual testids: `[data-testid="skydive-expanded-bar-wrap"]`, `[data-testid="skydive-compact-hud"]`, `[data-testid="skydive-takeover-pill"]`).
  - Line 81 queries `[data-testid="safety-confirm-popover"]` — **does not exist** (actual testid: `[data-testid="skydive-safety-confirm-card"]`).
  - Line 119 wraps fixed `<SkydivePill>` in `<div ref={pillContainerRef}>` whose bounding rect height is `0`, so `whitelistedRects` for the Pill is empty! (Journey D only avoided false takeover inside the Pill because moving mouse across the Pill started from an un-primed baseline or hovered outside acting timing — a sustained >24px drag across the Pill during an active sequence will falsely trigger takeover!)
- **Required Fix:** Query `[data-testid="skydive-expanded-bar-wrap"], [data-testid="skydive-compact-hud"], [data-testid="skydive-safety-confirm-card"], dialog[open]` in `OverlayBridge.tsx:79-82`.

#### `P1-E2E-6` (`@web-sandbox-builder` / `@overlay-ui-builder`) — Lingering `skydive-reply-bubble` Overlaps Active Window Toolbar & Has No Dismiss Button in Web Sandbox
- **Severity:** **P1 (UX Obstruction)**
- **Evidence:** Screenshot `qa/e2e/artifacts/journey_e_blackout.png` + Journey E JSON (`reply_overlaps_vault_toolbar: true`, `reply_has_dismiss_btn: false`). When `lastReplyText` is set (e.g. `"Cancelled: Confirm: Send Email"` or `"Target lies inside an active On-Device Blackout Zone"`), the reply bubble sits directly over Vault's `AI Capture View` / `Human Eye View` buttons and intercepts real mouse clicks, and there is **no `×` dismiss button** because `OverlayBridge.tsx:120-145` omits `onDismissReply`!
- **Required Fix:** Pass `onDismissReply={() => controller.clearReplyText()}` from `App.tsx` → `OverlayBridge.tsx` → `SkydivePill`, and auto-dismiss non-error status replies after ~5s (or allow click-through on the bubble body with only the dismiss button interactive).

#### `P1-E2E-7` (`@web-sandbox-builder`) — `SandboxAgentController` WS Client Ignores `callout_stream_*`, `transcript_delta`, `providers_discovered` & Hardcodes Port `:43120` in Label
- **Severity:** **P1 (Live Daemon WS Feature Gap)**
- **Evidence:** `apps/web-sandbox/src/engine/SandboxAgentController.ts`:
  - Line 1104 hardcodes `providerLabel: 'LibreDive Daemon (127.0.0.1:43120)'` even when connected to custom WS URL `ws://127.0.0.1:43195/ws`.
  - Lines 1158-1208 (`handleDaemonMessage`) lack handlers for `callout_stream_start`, `callout_stream_delta`, `callout_stream_end`, `transcript_delta`, and `providers_discovered` (compare `apps/desktop/src/main/daemon-bridge.ts:63-119`, which handles all of them!).
  - Also, when `daemonConnected === true`, `discoverProviders()` (`lines 955-996`) still executes browser-side `fetch()` probes against 9 closed localhost ports (causing 9 Chromium `net::ERR_CONNECTION_REFUSED` console errors in Journey F) instead of delegating discovery to the live daemon via WS/HTTP `/api/discovery`.
- **Required Fix:** Mirror `reduceOverlayState` callout streaming / transcript / discovery handlers in `SandboxAgentController.handleDaemonMessage`, display the actual connected `url` host:port, and delegate `discoverProviders()` to the daemon when connected.

---

### P2 — Polish & Platform Hardening Notes

#### `P2-E2E-8` (`@overlay-ui-builder`) — Raw Unwrapped Regex Spills Across 5 Lines Inside `SafetyConfirmPopover`
- **Evidence:** Screenshot `qa/e2e/artifacts/journey_c_safety_gate.png` shows `Rule: \b(send|send email|send message|post|publish|submit order|...)` wrapping across 5 lines inside the confirmation card.
- **Suggested Fix:** Truncate `request.matchedRule` with `text-overflow: ellipsis; max-width: 240px; white-space: nowrap; overflow: hidden;` (with full regex in `title` tooltip), or display a concise rule label.

#### `P2-E2E-9` (`@desktop-app-builder`) — Non-Composited Linux X11 (`Xvfb` Without Compositor) Renders Idle `OverlayWindow` Opaque White
- **Evidence:** Screenshot `qa/e2e/artifacts/linux_x11_electron_live.png` shows the top-center Pill crisp and untruncated (`"Control computer"`), while the full-screen `OverlayWindow` renders solid opaque white over Chromium on non-composited X11 (`Xvfb` has no compositor like `picom`/`mutter`).
- **Suggested Fix:** In `apps/desktop/src/main/windows.ts`, keep `OverlayWindow` hidden (`overlayWin.hide()`) whenever `annotations.length === 0 && !cursor.visible && ripples.length === 0`, and call `overlayWin.showInactive()` only when active annotations/cursor/ripples are present — protecting non-composited Linux X11 users from a blank white screen while idle!

---

## Real Linux Xvfb `:101` Desktop E2E Evidence Summary

- **Display:** `Xvfb :101 -screen 0 1280x800x24 +extension COMPOSITE +extension RANDR -ac -noreset`
- **Wired Daemon:** `node packages/core/dist/cli.js --port=43196 --driver=linux --no-vision` (`platform: "linux"`, `providers: 29`)
- **Real `ffmpeg x11grab` Capture:** `1280×800` PNG captured cleanly (`linux_x11_capture_raw.png`, `linux_x11_capture_redacted.png`).
- **Pixel-Level On-Device Blackout Proof:**
  - Inside secret region `(150, 260)`: Raw `[255, 17, 68, 255]` (`#FF1144`) → Redacted `[10, 11, 14, 255]` (exact `#0A0B0E`).
  - Outside secret region `(1200, 700)`: Raw `[30, 64, 175, 255]` (`#1E40AF`) → Redacted `[30, 64, 175, 255]` (unchanged).
- **Real `xdotool` Live DOM Click Proof:**
  - `LinuxDesktopDriver.click(900, 380)` (`110.06 ms`, `delivery: "foreground"`) clicked `<button id="target-btn">` inside live Chromium on `:101` → DOM received `{ count: 1, clientX: 900, clientY: 324, isTrusted: true }` and button turned `#FACC15` `[250, 204, 21, 255]` (`linux_x11_after_click.png`).
- **Real Electron 3-Window Desktop Proof:**
  - `LIBREDIVE_DESKTOP_READY` emitted with `pillBounds: {x:456, y:2, width:368, height:84}`, `overlayBounds: {x:0, y:0, width:1279, height:799}`, `whitelistRects: [{x:448, y:0, width:384, height:94}]`.
  - Connected cleanly to `:43196` (`clients: 1`), `/api/whitelist-rects` returned `{ ok: true, count: 1 }`, `SIGTERM` exited cleanly (`exitCode: 0`, `forced: false`), `0` zombie processes.
