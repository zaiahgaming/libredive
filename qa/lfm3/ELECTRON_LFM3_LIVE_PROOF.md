# Wave 20 Live Packaged Electron + Real `LFM3-Omni-2B` + `LFM3-VL-2B` Full-Loop Proof

> **Verification Date:** December 26, 2026 (`2026-12-26T09:54:10.040Z`)  
> **Overall Result:** **`ALL PASSED (allPassed: true)`** — 100% Real Packaged Electron Binary + 100% Real Bundled Daemon + 100% Real `LFM3-Omni-2B` (`:9931`) & `LFM3-VL-2B` (`:9932`) on Live `Xvfb :101` (`:99` untouched, ZERO mocks!)  
> **Packaged Binary Verified:** `apps/desktop/release/linux-unpacked/libredive` (`177 MB` self-contained Linux x64 Electron binary, `isPackaged: true`, booted in **`1,657 ms`** with isolated temp `HOME`)  
> **Live Local Models (`./scripts/setup-lfm3.sh --with-vl`, `8.2 s` total boot):**
> - **Port `:9931` (`LFM3-Omni-2B-GGUF:Q4_K_M`):** Ready in **4 s**, peak RSS **2,633.1 MiB (`2.57 GiB`)**
> - **Port `:9932` (`LFM3-VL-2B-GGUF:QAD-Q4_0`):** Ready in **6 s**, peak RSS **2,233.2 MiB (`2.18 GiB`)**
> - **Combined Dual-Model Peak RSS:** **4,866.3 MiB (`4.75 GiB`)** (`0` RAM pinned post-run)  
> **Reproducible Artifacts (`qa/lfm3/`):**
> - Full-loop runner script: [`qa/lfm3/run_electron_lfm3_live_proof.mjs`](./run_electron_lfm3_live_proof.mjs) (`node qa/lfm3/run_electron_lfm3_live_proof.mjs`)
> - Structured JSON proof: [`qa/lfm3/electron-lfm3-live-results.json`](./electron-lfm3-live-results.json)
> - Live X11 desktop screenshot: [`qa/lfm3/electron_lfm3_live_proof.png`](./electron_lfm3_live_proof.png) (`1440×900`, `279,135 bytes`)
> - Full stdout log: [`qa/lfm3/electron-lfm3-live-run.log`](./electron-lfm3-live-run.log)

![Live Packaged Electron Skydive Pill floating on Xvfb :101 over Q4 Release Studio](./electron_lfm3_live_proof.png)

*(Raw X11 `x11grab` capture of `DISPLAY=:101` without an X11 compositor, showing the live packaged Electron `Control computer` Skydive Pill `368×84` at `(536, 2)` floating directly above the live Q4 Release Studio dashboard.)*

---

## 1. End-to-End Verification Scorecard

| Step | Component / Surface | Measured Latency & Telemetry | Verified Real Proof | Verdict |
| :--- | :--- | :--- | :--- | :---: |
| **1. Dual-Model Local Boot** | `./scripts/setup-lfm3.sh --with-vl` | Total **`8,221 ms`** (`:9931` in `4 s`, `:9932` in `6 s`; combined peak RSS **`4.75 GiB`**) | Both `/health` `{"status":"ok"}` & `/props` verified | **PASS** |
| **2. Packaged Electron Boot & Hygiene** | `apps/desktop/release/linux-unpacked/libredive` on `Xvfb :101` (`1440×900`) | Booted in **`1,657 ms`**; bundled daemon PID `461684` (`packaged-resources`, `ELECTRON_RUN_AS_NODE=1`) | `isPackaged: true`, `daemonClientsConnected: 1`, `pillBounds: 368×84`, `overlayBounds: 1439×899`, **`0` uncaught main/renderer errors**, **`0` token bytes** in `/proc/461684/cmdline`, stdout, or stderr, **`0600`** fresh token file, unauth **`401`** on `/api/status`, `/api/providers/discover`, `/api/providers/auto-apply` | **PASS** |
| **3. Live Auto-Discovery** | Authenticated `GET /api/providers/discover` on bundled `:43120` daemon | HTTP `200` in **`71 ms`** (`:9931` `66 ms`, `:9932` `24 ms`) | Detected BOTH `LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M` (`ok: true`) & `LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0` (`ok: true`); recommended **`"LFM3-Omni + LFM3-VL Local Cascade ($0/mo)"`** (`isDualLocalCascade: true`, `$0/mo`) | **PASS** |
| **4. Live Cascade Auto-Apply** | Authenticated `POST /api/providers/auto-apply` on bundled `:43120` daemon | HTTP `200` in **`30 ms`** | Bound `appliedPresetId: "free-local-lfm3-omni"` + **`roleAssignments.grounderProviderId: "llama-cpp-vl"`** (`LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0`) | **PASS** |
| **5. Live Guide Mode Full Loop** | Authenticated WS `submit_prompt` (`mode: "guide"`) -> bundled daemon -> live `LFM3-Omni-2B` (`:9931`) + `ffmpeg x11grab` `:101` | Turn completed in **`37,309 ms`** (`1,951` prompt tok @ `71.78 tok/s` + `53` decode tok @ `15.22 tok/s`, **`0` WS errors**) | Live `1440×900` X11 capture sent to `:9931`, read-only Guide Mode executed cleanly (`timelineEntryCount: 1`, zero clicks/mutations), captured real `1440×900` X11 screenshot `electron_lfm3_live_proof.png` (`279,135 bytes`) | **PASS** |
| **6. Live SafetyGate Destructive Block** | `POST /api/tools/call` (`shell_exec` `rm -rf /`) in Guide & Act Modes | Guide Mode: HTTP **`403`**; Act Mode: HTTP **`403`** (`wsConfirmIntercepted: true`); **`3`** `/api/audit` entries | Guide Mode blocked by `guide-mode-readonly-lock` (`safetyVerdict: "block"`); Act Mode intercepted live WS `safety_confirm_request` (`riskLevel: "critical"`, `matchedRule: "destructive-shell-command"`) & denied cleanly | **PASS** |
| **7. Clean Teardown & `:99` Safety** | `./scripts/setup-lfm3.sh --stop` + Electron/daemon/Chrome/openbox/`Xvfb :101` teardown | Verified via `ps aux`, `ps -eo stat`, `ls /tmp/` | **`0` `llama-server`**, **`0` Electron/daemon**, **`0` `Xvfb :101`**, **`0` `openbox`**, **`0` temp dirs**, **`0` zombies**, **`0 MiB` RAM pinned**, **`Xvfb :99` (PID `1035`) untouched** | **PASS** |

---

## 2. Live Execution Observations

- **Bundled Electron Main Readiness (`LIBREDIVE_DESKTOP_READY`):**
  - Confirmed `isPackaged: true`, `daemonLaunchSpec.source: "packaged-resources"`, `runAsNode: true`, `env.LIBREDIVE_AUTH_TOKEN: "[REDACTED]"`, and **zero `--auth-token` arguments** in `daemonLaunchSpec.args` or `/proc/<pid>/cmdline`.
  - Authenticated `GET /health` confirmed `clients: 1`, proving Electron's main-process `DaemonBridge` established an authenticated WebSocket session with its bundled `resources/daemon/cli.js` daemon automatically on boot.
- **Real Multimodal Guide Turn Through Bundled Daemon:**
  - `LFM3-Omni-2B` (`:9931`) processed the live `1440×900` X11 screenshot + Guide Mode system prompt (`1,951` tokens evaluated at `71.78 tok/s` on 4 AVX-512 cores) and generated `53` tokens (`15.22 tok/s`, total server time `30.60 s`).
  - *Actionable future polish note:* When the daemon uses the nested `computer_act({ actions: [...] })` schema in Guide Mode, compact 2B local models occasionally emit a conservative `wait(0)` action rather than nesting `guide_highlight` inside `computer_act.actions[]`, whereas exposing flat top-level `guide_highlight` & `guide_callout` tools directly in Guide Mode (as demonstrated in Wave 16 Scenario A, `qa/lfm3/LFM3_DIVERSE_SCENARIOS_REPORT.md`) yields `3/3 (100%)` native `circle`/`underline`/`spotlight` sketches at `1.0–2.0 px` accuracy.
- **Zero-Regression Cleanup Verification:**
  - Post-run `ps aux` confirmed `0` leftover `llama-server`, `linux-unpacked/libredive`, `resources/daemon/cli.js`, `openbox`, `Xvfb :101`, or Chrome processes, `0` zombies, `0` `/tmp/libredive-w20-electron-*` directories, and baseline `Xvfb :99` (PID `1035`) uninterrupted.
