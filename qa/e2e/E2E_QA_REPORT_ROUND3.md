# LibreDive Wave 5/6 E2E + Adversarial Stress/Fuzz Soak Audit Report (Round 3)

- **Tested Commit:** `02c60ab` (Wave 5.5 desktop/web-sandbox integration + Wave 6 29-provider hardening)
- **QA Critic:** `e2e-qa-critic` (fresh eyes — zero production code authored)
- **Harnesses Created & Executed:**
  1. `qa/e2e/e2e_wave5_features.mjs` + `qa/e2e/pw_wave5_driver.py` — Live Wired Daemon (`:43193`, `--demo-mcp --driver=simulated --no-vision`) + Web Sandbox (`:43194`) Playwright Journeys H & I + Wave 5 REST/MCP/SafetyGate APIs + `@libredive/audio` SFX & `<5ms` barge-in verification + closed-stdin survival check.
  2. `qa/e2e/stress_soak.mjs` — 8-client, 256-message mixed valid/fuzz/256KB-oversized/barge-in/preset WS storm + 25-way concurrent `POST /api/settings` secret-injection race audit (`:43199`) with p50/p95 latency & RSS memory telemetry.
- **Evidence Artifacts:** `qa/e2e/artifacts/` (`wave5_features_e2e_results.json`, `stress_soak_results.json`, `wave5_onboarding_wizard.png`, `wave5_timeline_drawer.png`, `wave5_settings_tools.png`).
- **Process Cleanup Verification:** `0` leaked processes (`ALL_ROUND3_E2E_CLEAN`).

---

## Executive Scorecard

| Suite / Journey | Result | Sub-Checks Passed | Key Evidence / Findings |
| --- | :---: | :---: | --- |
| **Daemon Closed-`stdin` Survival (`cli.js`, Electron/Docker)** | **FAIL (P0)** | 0 / 1 | **`P0-R3-1`:** Bundled `packages/core/dist/cli.js` immediately exits `0` when spawned with `stdio: ['ignore', 'pipe', 'pipe']` (inlined `demo-mcp-server.ts` `isDirectRun` triggers inside `cli.js`!). |
| **Journey H: Onboarding Wizard, WCAG A11y & Arrow-Key Tabs** | **PARTIAL / FAIL (P1)** | 10 / 11 | Onboarding 3-step `:modal` flow (`6/6` PASS), WCAG 2.2 AA `aria-live="polite"` & `"assertive"` announcements (`3/3` PASS), 5 Settings tabs (`1/1` PASS). **FAIL (`P1-R3-2`):** Arrow-key tab navigation updates `activeTab` without moving DOM `.focus()`, trapping keyboard focus on Tab 0! |
| **Journey I (UI): Timeline Drawer & Settings Tab 5 Tools/MCP** | **PASS** | 10 / 10 | Timeline Drawer Routines/Timeline/Tools tabs, latency waterfall steps, Undo button, Shell Fast-Path card, and Settings Tab 5 runtime UI Add & Remove MCP server all PASS. `0` console errors & `0` `pageerror`s. *(Note: Tab 5 `'P'` clip already fixed in `#93`.)* |
| **Journey I (Live Daemon `--demo-mcp` APIs, `:43193`)** | **PASS** | 17 / 17 | Routines `GET`/`POST 201`/`run 200`/`DELETE 200`; Timeline `GET` + `POST /api/timeline/undo 200`; live stdio MCP `mcp__demo__calculate_expression("(19 + 23) * 2")` → **`84` (`2 ms`)**; SafetyGate HTTP **`403`** on `shell_exec("rm -rf /")`, `rm -r -f /important`, `base64 -d \| sh`; `fs_read("../../../../etc/passwd")` path-traversal jail denied (`400`); runtime `POST/DELETE /api/mcp/servers` registered second live stdio MCP server & calculated `6 * 7 = 42` (`1 ms`) then cleanly removed it! |
| **`@libredive/audio` SFX & `<5 ms` Barge-In** | **PASS** | 8 / 8 | All 7 SFX cues (`listenStart`, `listenStop`, `cloudBudSubmit`, `actionClick`, `guideCallout`, `safetyConfirm`, `emergencyStop`) render finite click-free PCM `<= -12 dBFS` (`peak 0.180–0.235`). `PcmStreamPlayer.stopImmediately()` flushed 3 queued chunks in **`0.165 ms`** wall-clock (`0.080 ms` internal, `3 ms` fade < `5 ms`). |
| **Adversarial Stress, Fuzz & Concurrency Soak (`:43199`)** | **PASS** | 11 / 11 | `8` concurrent WS clients, `256` mixed valid/fuzz/256KB-oversized/barge-in/preset WS msgs (`3,070` frames, `66` invalid safely rejected); `25` concurrent `POST /api/settings` secret injections + `40` concurrent GETs → **`0` API key leaks under concurrency (`leaks: []`)**; WS ping **`p50=20ms / p95=98ms`** (`52` samples); HTTP **`p50=141.88ms / p95=215.54ms`** (`65` reqs); bounded RSS **`58.54 MB → 74.72 MB`** (`+16.18 MB`); clean `exit 0`, `0` zombies. |

---

## Prioritized Bug Tickets (New in Round 3)

### `P0-R3-1` (`@core-builder`) — Bundled `packages/core/dist/cli.js` Immediately Commits Suicide (`exit 0`) on Closed `stdin` (`stdio: 'ignore'`) & Hijacks `SIGTERM`
- **Severity:** **P0 (CRITICAL — Breaks Electron `DaemonBridge` Auto-Spawn, Docker, & Background Execution!)**
- **Empirical Evidence:**
  - `qa/e2e/artifacts/wave5_features_e2e_results.json` → `closedStdinDaemonCheck: { survivedClosedStdin: false, exitedEarly: true, exitCode: 0 }`.
  - Spawning `node packages/core/dist/cli.js --port=43191 --driver=simulated --no-vision` with `stdio: ['ignore', 'pipe', 'pipe']` (the exact stdio mode used by Electron's `apps/desktop/src/main/daemon-bridge.ts` and non-interactive Docker/background runners) causes the daemon to exit `0` within milliseconds **before even binding HTTP**!
- **Exact Root Cause:**
  - `packages/mcp-tools/src/demo-mcp-server.ts` has a top-level direct-run check comparing `fileURLToPath(import.meta.url) === path.resolve(process.argv[1])`, which esbuild inlines verbatim into **`packages/core/dist/cli.js:20173-20191`**:
    ```js
    if (isDirectRun) {
      const server = startDemoMcpServer();
      const shutdown = () => { server.close(); process.exit(0); };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
      process.stdin.on("end", shutdown);
    }
    ```
  - When `packages/core/dist/cli.js` is executed directly, `import.meta.url` IS `cli.js === process.argv[1]`, so `isDirectRun` evaluates to **`true` inside the main daemon**! It starts a rogue `DemoMcpServer` on the daemon's own `stdin`/`stdout`, kills the daemon immediately on `stdin` EOF (`process.exit(0)`), and fires `process.exit(0)` synchronously on `SIGTERM` before `cli.ts`'s `await wired.stop()` can cleanly close child MCP servers!
- **Required Fix (1-line root fix in `packages/mcp-tools/src/demo-mcp-server.ts` + rebuild `@libredive/core`):**
  1. Tighten `isDirectRun` in `packages/mcp-tools/src/demo-mcp-server.ts` to also require the entrypoint basename to match `demo-mcp-server`:
     ```ts
     const base = path.basename(entryArg);
     return currentFile === entryArg && (base === 'demo-mcp-server.ts' || base === 'demo-mcp-server.js');
     ```
  2. Rebuild `packages/core/dist/cli.js` and add a regression test spawning `packages/core/dist/cli.js` with `stdio: ['ignore', 'pipe', 'pipe']` asserting `/health` returns `200` and stays alive!

### `P1-R3-2` (`@overlay-ui-builder`) — WAI-ARIA Arrow-Key Tab Navigation in `SkydiveSettingsPanel.tsx` Fails to Move DOM `.focus()` to the Newly Active Tab
- **Severity:** **P1 (WCAG 2.2 AA Keyboard Accessibility Defect)**
- **Empirical Evidence:**
  - `qa/e2e/artifacts/wave5_features_e2e_results.json` → `H_onboarding_a11y_keyboard.details.arrow_nav`:
    - Focused Tab 0 (`Skydive`), pressed `ArrowRight` #1 → `Models & Providers` (`hasProvidersPanel: true`).
    - Pressed `ArrowRight` #2 → **stuck on `Models & Providers`** (`hasSafetyPanel: false`).
    - Pressed `ArrowLeft` → jumped directly to **`Tools & MCP`** (index 4, wraparound from Tab 0!).
- **Exact Root Cause:**
  - `packages/overlay-ui/src/components/SkydiveSettingsPanel.tsx:271-285` (`handleTabKeyDown`) calls `setTab(nextTab)` without calling `.focus()` on the newly selected `[role="tab"]` button element, leaving keyboard focus trapped on Tab 0!
- **Required Fix:**
  - Attach `ref={(el) => { tabRefs.current[idx] = el; }}` to the 5 `[role="tab"]` buttons in `SkydiveSettingsPanel.tsx`, call `tabRefs.current[nextIndex]?.focus()` inside `handleTabKeyDown` (and handle `Home` → index `0`, `End` → last tab per WAI-ARIA Tabs Pattern).

---

## Verified Stress, Fuzz & Concurrency Telemetry (`qa/e2e/artifacts/stress_soak_results.json`)

- **Workload:** 8 simultaneous WS clients × 32 mixed frames = **256 WS messages** (valid `ping`, `select_preset`, `set_hud_anchor`, `clear_annotations`, 40× `emergency_stop`/`stop_action` barge-in storm, malformed JSON, invalid Zod payloads with `__proto__` pollution attempts, 256 KB oversized frames) + **25 concurrent `POST /api/settings`** injecting 25 unique canary API keys + **40 concurrent `GET`** reads (`/api/settings`, `/api/state`, `/api/providers`).
- **Broadcast Integrity:** `3,070` WS frames received across 8 clients; `66` malformed/fuzz frames cleanly rejected with `INVALID_MESSAGE`; `0` daemon stderr errors; `0` crashes.
- **Race-Condition Secret Audit:** **`0` API key leaks** across all `3,070` WS frames + all `65` HTTP responses + final sweep (`leaks: []`).
- **Latency:**
  - WS `ping → pong` (under load): **`p50 = 20 ms`**, **`p95 = 98 ms`**, `max = 120 ms` (`52` samples).
  - HTTP `/api/settings` + `/api/state` + `/api/providers` (under load): **`p50 = 141.88 ms`**, **`p95 = 215.54 ms`**, `max = 216 ms` (`65` requests).
- **Memory & Shutdown:** RSS `58.54 MB` start → `74.72 MB` peak/end (`+16.18 MB`, well under `250 MB` bound); clean `SIGTERM` exit (`exitCode: 0`), `0` zombie processes.


---

## Round 3 Final Re-Verification Addendum (Commit `7c77e73` — ALL PASS, 0 OPEN TICKETS)

Both Round 3 tickets were fixed (`#101`, `#102`, `#104`), rebuilt (`#105`), and empirically re-verified on commit `7c77e73`:

| Ticket | Owner | Verification on Commit `7c77e73` | Status |
| --- | --- | --- | :---: |
| **`P0-R3-1`** | `@mcp-tools-builder` + `@core-builder` | Spawning bundled `node packages/core/dist/cli.js --port=43191 --driver=simulated --no-vision` with `stdio: ['ignore', 'pipe', 'pipe']` stays alive cleanly, returns `GET /health` → **`200 OK`**, logs `[libredive-core] Received SIGTERM, shutting down...`, and exits cleanly (`exitCode: 0`, `0` zombies). Both `e2e_wave5_features.mjs` (`--demo-mcp`) and `stress_soak.mjs` (`--demo-mcp`) now boot and complete cleanly using native `stdio: ['ignore', 'pipe', 'pipe']`! | **CLOSED (PASS)** |
| **`P1-R3-2`** | `@overlay-ui-builder` | Journey H `settings_arrow_key_tab_navigation`: **PASS** — `ArrowRight` #1 → `Models & Providers` (`hasProvidersPanel: true`), `ArrowRight` #2 → `Safety & Privacy` (`hasSafetyPanel: true`), `ArrowLeft` → `Models & Providers` (`hasProvidersPanel: true`). | **CLOSED (PASS)** |

### Final Commit `7c77e73` Totals
- **Journey H (Onboarding Wizard, WCAG A11y, Arrow-Key Tabs):** **11 / 11 PASS**
- **Journey I UI (Timeline Drawer + Settings Tab 5 Tools & MCP):** **10 / 10 PASS** (`wave5_settings_tools.png` visually confirmed zero `'P'` clipping!)
- **Journey I Live Daemon `--demo-mcp` APIs (`:43193`, closed `stdin`):** **17 / 17 PASS**
- **`@libredive/audio` SFX & `<5 ms` Barge-In:** **8 / 8 PASS** (`0.135 ms` wall-clock / `0.048 ms` internal cutoff, `3 ms` fade)
- **Closed-`stdin` Daemon Survival (`cli.js`, `stdio: 'ignore'`):** **PASS** (`200 OK`, clean `SIGTERM` `exit 0`)
- **Stress/Fuzz/Concurrency Soak (`:43199`, closed `stdin`, 256 WS msgs + 25 secret POSTs + 40 GETs):** **0 API key leaks**, `3,070` WS frames, `66` invalid frames safely rejected, WS `p50=17ms`, HTTP `p95=245.5ms`, RSS `58.27 MB → 75.19 MB` (`+16.92 MB`), clean `exit 0`, **`0` zombie processes**!
- **Console / Page Errors:** **`0` console errors, `0` `pageerror`s**.
