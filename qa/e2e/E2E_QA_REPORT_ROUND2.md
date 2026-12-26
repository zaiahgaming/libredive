# LibreDive Adversarial Functional, Security & Real Linux Desktop E2E QA Report (Round 2 — Final Re-Verification)

- **Tested Commit:** `51abc94` (post-Round 1 E2E security/functional fixes + Round 2 visual micro-polishes across all 7 workspaces)
- **QA Critic:** `e2e-qa-critic` (fresh eyes — zero production code authored)
- **Overall Verdict:** **100% PASS — ZERO P0 / P1 / P2 OPEN BUGS**
  - **Playwright Web Sandbox + Live Wired Daemon (`:43195`, Journeys A–G):** **7 / 7 Journeys PASS (47 / 47 checks PASS)**, `0` JS errors, `0` `pageerror`s
  - **Real Linux Xvfb `:101` Desktop E2E (`:43196`, Chromium + `ffmpeg` + `xdotool` + Electron 3-Window):** **13 / 13 checks PASS**
  - **Security, Redaction & Daemon Resilience Audit:** **22 / 22 checks PASS** (`14/14` adversarial SafetyGate cases, `0` env/runtime API key leaks across HTTP & WS, `4/4` `/api/audit` checks, `2/2` malformed WS resilience)
  - **Process Cleanup Verification:** `0` leaked processes (`ALL_E2E_PROCESSES_CLEAN`)

---

## Round 1 Ticket Closure Matrix (9 / 9 VERIFIED FIXED)

| Ticket | Owner | Severity | Round 1 Failure | Round 2 (`51abc94`) Empirical Verification | Status |
| --- | --- | :---: | --- | --- | :---: |
| **`P0-E2E-1`** | `@core-builder` | **P0** | `POST /api/settings` with `apiKey` leaked plaintext key in `/api/settings`, `/api/state`, `WS:settings_updated` | `api_key_redaction_audit`: `env_vars_clean: true` (`[]`), `posted_settings_key_clean: true` (`[]` across `/api/settings`, `/api/state`, `/api/providers`, `WS:settings_updated`) | **CLOSED (PASS)** |
| **`P0-E2E-2`** | `@core-builder` | **P0** | 6 SafetyGate bypasses (`rm -r -f`, `rm --recursive --force`, `base64 -d \| sh`, `DELETE FROM users;`, `TRUNCATE TABLE`, `Submit Payment`) | All **14 / 14** adversarial SafetyGate cases PASS — all 6 former bypasses now deterministically intercepted (`verdict: "confirm"`, `riskLevel: "critical"`) | **CLOSED (PASS)** |
| **`P0-E2E-3`** | `@web-sandbox-builder` | **P0** | Clicking `Add to Never List` in `SafetyConfirmPopover` did not persist pattern (`1 → 1`) | Journey C: `add_to_never_list_persists_pattern: true` (`neverListUiPatterns` incremented `1 → 2` in Settings → Safety & Privacy) | **CLOSED (PASS)** |
| **`P1-E2E-4`** | `@web-sandbox-builder` | **P1** | Guide Mode leaked `focus_app` window switching away from Photo Studio | Journey B: `sliders_before_guide === sliders_after_guide === [0, 8, 58, 34, 46]`, stayed on Photo Studio with `"Guide Mode (Read-Only Lock) is active — mutating actions are disabled."` | **CLOSED (PASS)** |
| **`P1-E2E-5`** | `@web-sandbox-builder` | **P1** | `OverlayBridge.tsx` queried nonexistent `skydive-pill-root` / `safety-confirm-popover` testids | Journey D: `no_false_takeover_inside_pill: true`, `no_false_takeover_inside_confirm: true` with exact testids wired | **CLOSED (PASS)** |
| **`P1-E2E-6`** | `@web-sandbox-builder` + `@overlay-ui-builder` | **P1** | Un-dismissible `skydive-reply-bubble` obstructed Vault toolbar buttons | Journey E: `reply_overlaps_vault_toolbar: false` (app switch auto-clears lingering reply + hover `×` dismiss wired) | **CLOSED (PASS)** |
| **`P1-E2E-7`** | `@web-sandbox-builder` | **P1** | Hardcoded `:43120` label & missing WS streaming handlers (`callout_stream_*`, `transcript_delta`, `providers_discovered`) | Journey G: Header dynamically shows **`LibreDive Daemon (127.0.0.1:43195)`**, live WS annotations (`2` callouts + `1` band) & preset switch (`openrouter-free`) synced cleanly | **CLOSED (PASS)** |
| **`P2-E2E-8`** | `@overlay-ui-builder` | **P2** | Raw regex spilled across 5 lines inside `SafetyConfirmPopover` | Visually verified in `qa/e2e/artifacts/journey_c_safety_gate.png`: crisp single-line ellipsized `Rule: \b(send|send email|send me...` | **CLOSED (PASS)** |
| **`P2-E2E-9`** | `@desktop-app-builder` | **P2** | Idle `OverlayWindow` painted opaque white on non-composited Linux X11 (`Xvfb`) | Visually verified in `qa/e2e/artifacts/linux_x11_electron_live.png`: live Chromium desktop (`SECRET VAULT`, `CLICKED #1!`, `CLICKS: 1`) is 100% visible behind crisp top-center Electron Pill (`"Control computer"`) | **CLOSED (PASS)** |

*(Also visually confirmed `P1-UI-R2-1` from `@visual-critic`: zero sharp blue inner focus rectangle on the rounded Liquid Glass pill input in `journey_e_blackout.png`!)*

---

## Detailed Round 2 Pass/Fail Matrix

### 1. Interactive Web Sandbox + Live Wired Daemon (`:43195`, `qa/e2e/e2e_sandbox_daemon.mjs`)

| Journey | Result | Checks | Key Verified Metrics (`sandbox_daemon_e2e_results.json`) |
| --- | :---: | :---: | --- |
| **A: Photo Studio Act Mode** | **PASS** | 8 / 8 | `bar_width_typed: 509px`, `cursor_samples: 10`, ripple `rgb(33, 110, 233)`, Vibrance `12→58`, Saturation `5→34`, Warmth `0→46`, canvas updated |
| **B: Guide Mode Read-Only Hard Lock** | **PASS** | 9 / 9 | Callouts (`2`), arrow (`1`), bands (`5`), checklist (`1`), hover `×` opacity `0.0 → 1.0` & click removes card, Photo sliders immutable `[0,8,58,34,46]`, Mail send hard-blocked |
| **C: Deterministic Safety Gate + Never List** | **PASS** | 6 / 6 | `dialog:modal = true`, intercepts BEFORE send (`AWAITING-SAFETY-CONFIRM`), `Deny` keeps draft, `Add to Never List` persists `1 → 2`, `Approve` dispatches email |
| **D: Emergency Stop & Physical Takeover** | **PASS** | 4 / 4 | `Esc×2` stops immediately (`"Emergency stop (Esc×2) — all inputs released."`), >24px move triggers `skydive-takeover-pill`, zero false takeover inside Pill or ConfirmWindow |
| **E: On-Device Blackout Zone** | **PASS** | 4 / 4 | Human Eye View `0` masks; AI Capture View `#0A0B0E` (`rgb(10,11,14)`) `REDACTED LOCALLY` masks on both Banking & Secrets; vault password prompt hard-blocked; `reply_overlaps_vault_toolbar: false` |
| **F: 29 Providers, 5 Presets & 6 Official Skydive Settings** | **PASS** | 10 / 10 | `settings_dialog_is_modal: true`, all 6 official rows (`openShortcut`, `customInstructions`, `modelSpeed`, `mouseSpeed`, `keepFocus`, `memory`) verified, all 5 presets, all 29 providers selectable, `Probe Local` works, Safety tab adds Never List UI pattern (`2 → 3`) |
| **G: Live WS Sync & Redaction** | **PASS** | 6 / 6 | WS connected (`clients: 1`), header displays `LibreDive Daemon (127.0.0.1:43195)`, `openrouter-free` synced to `/api/providers`, `29` providers & `5` presets, `0` leaked secrets, live daemon `guide-chart` rendered (`2` callouts + `1` band) |

*(Note: During standalone Journey F before WS connect in Journey G, clicking browser-side `Probe Local` probes 9 local inference ports where no local servers are running, producing 9 expected Chromium `net::ERR_CONNECTION_REFUSED` network entries; `page_errors: []`, zero JS runtime errors.)*

### 2. Real Linux Xvfb `:101` Desktop E2E (`:43196`, `qa/e2e/e2e_linux_desktop.mjs`)

| Check | Result | Empirical Evidence (`linux_desktop_e2e_results.json`) |
| --- | :---: | --- |
| `Xvfb :101` (`1280×800x24 -noreset`) + `--driver=linux` daemon | **PASS** | `/health`: `{ ok: true, platform: "linux", port: 43196 }` |
| Real `ffmpeg x11grab` capture (`1280×800` PNG) | **PASS** | `rawDimensions: 1280×800`, `redactedDimensions: 1280×800` |
| Pixel-level on-device `#0A0B0E` blackout redaction | **PASS** | Inside `(150,260)`: `[255,17,68,255]` (`#FF1144`) → `[10,11,14,255]` (`#0A0B0E`); outside `(1200,700)` preserved `[30,64,175,255]` (`#1E40AF`) |
| Real `xdotool` click hits live Chromium HTML button | **PASS** | `LinuxDesktopDriver.click(900, 380)` (`121.19ms`) → DOM `{ count: 1, clientX: 900, clientY: 324, isTrusted: true }`, button turned `#FACC15` `[250,204,21,255]` |
| Real Electron 3-window `@libredive/desktop` + `/api/whitelist-rects` + Clean Exit | **PASS** | `LIBREDIVE_DESKTOP_READY` (`pillBounds: 456,2,368×84`, `overlayBounds: 0,0,1279×799`), WS `clients: 1`, `/api/whitelist-rects` `{ ok: true, count: 1 }`, idle `OverlayWindow` auto-hidden (Chromium visible behind Pill!), `SIGTERM` exit `0`, `0` zombies |

### 3. Security & Edge-Case Audit

| Audit Category | Result | Details |
| --- | :---: | --- |
| Env-var API key redaction (`OPENAI`, `OPENROUTER`, `ANTHROPIC`) | **PASS** | `0` leaks across `/api/providers`, `/api/state`, `/api/settings` |
| Runtime `POST /api/settings` API key redaction | **PASS** | `0` leaks across `/api/providers`, `/api/state`, `/api/settings`, `WS:settings_updated` |
| Adversarial `SafetyGate` matrix (14 vectors) | **PASS (14/14)** | `sudo rm -rf /`, `rm -r -f`, `rm --recursive --force`, `curl \| sh`, `curl\|bash`, `base64 -d \| sh`, `DELETE FROM users`, `DROP TABLE`, `TRUNCATE TABLE`, password field, `Pay Now`, `Submit Payment`, Guide Mode click lock, malformed user regex |
| Live `/api/audit` decision logging (`email-safety` deny + `terminal-danger` approve) | **PASS (4/4)** | `5` audit entries recorded with exact `verdict`, `decision`, and `matchedRule` |
| Malformed WS payload resilience | **PASS (2/2)** | Invalid JSON & unknown message type return `INVALID_MESSAGE`; daemon stays healthy |
