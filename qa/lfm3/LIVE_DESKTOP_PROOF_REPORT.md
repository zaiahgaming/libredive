# LibreDive — Live End-to-End Linux X11 + Real `LiquidAI/LFM3-Omni-2B` Proof Report

> **Verification Date:** December 26, 2026  
> **Mode:** **100% Zero-Mock End-to-End Live Execution** (Real `LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M` on `llama.cpp b13368`, Real Wired LibreDive Daemon `packages/core/dist/cli.js`, Real Linux X11 `Xvfb :102` + `openbox` + Real `google-chrome`, Real `LinuxDesktopDriver` + `xdotool`, Real `SafetyGate`, Real Stdio `demo-mcp-server.js`)  
> **Overall Verdict:** **ALL PASS (`allPassed: true`)**  
> **Reproducible Script:** `npx tsx scripts/record-live-lfm3-demo.mjs`  
> **Visual & Video Evidence:**
> - **Recorded X11 Screen Video:** `qa/lfm3/live_lfm3_desktop_demo.mp4` (`254,833 bytes`, `32.93 s`, `1280×800`, H.264 `yuv420p`, `15 fps` — verified playable via `ffprobe`)
> - **6-Panel Annotated Proof Sheet:** `qa/lfm3/live_lfm3_desktop_proof.png` (`1920×1140` — visually inspected via `view_file`, zero clipping/overlap)
> - **Raw & Redacted X11 Frames:** `qa/lfm3/proof_raw_1280x800.png`, `qa/lfm3/proof_redacted_1280x800.png`, `qa/lfm3/proof_post_click_1280x800.png`
> - **Full Structured Telemetry:** `qa/lfm3/live_desktop_proof_results.json`, `qa/lfm3/live_proof_run.log`, `qa/lfm3/live_daemon.log`

---

## 1. End-to-End Live Verification Matrix (Zero Mocks)

| Stage | Real Component Exercised | Exact Measured Result | Verdict |
| :--- | :--- | :--- | :---: |
| **1. X11 Desktop + App** | `Xvfb :102 -screen 0 1280x800x24 -noreset` + `openbox` + `google-chrome --kiosk` | `1280×800` live app rendered; `"Save Report"` rect `(617,693, 173×55)`, crimson `"Vault Secret"` rect `(838,72, 410×280)` | **PASS** |
| **2. Local Model Runtime** | `./scripts/setup-lfm3.sh` (`llama.cpp b13368`, `LFM3-Omni-2B-Q4_K_M` + `mmproj`) | Cold boot from cache in **5 s**; `/props`: `vision: true, video: true, audio: true, voices: ["female","male"]` | **PASS** |
| **3. Wired Daemon + Auto-Discovery** | `node packages/core/dist/cli.js --driver=linux --port=43192 --demo-mcp --no-vision` -> `POST /api/discovery` | Daemon booted (`platform: "linux"`, `providers: 29`, `toolServers: 2`, `demoMcp: true`); discovered **`LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M`** in **`151 ms`** | **PASS** |
| **4. On-Device `#0A0B0E` Blackout Redaction** | `LinuxDesktopDriver.captureFrame({ applyBlackout: true, blackoutZones: [...] })` | Pixel `(868, 102)` inside crimson Vault box masked BEFORE reaching LFM3: **`#450A0A` `rgb(69,10,10)` -> `#0A0B0E` `rgb(10,11,14)`** (`exactBlackoutMatch: true`) | **PASS** |
| **5. Live Multimodal `LFM3-Omni-2B` Tool Call** | `LlamaCppAdapter.streamTurn()` (`16 kHz` spoken WAV `"Click the Save Report button."` + `#0A0B0E`-redacted `1280×800` PNG + AX tree) | Returned exact native tool call **`desktop_click({ element_id: 2, target_description: "Save Report button" })`** -> `ComputerAction { kind: "click", button: "left", clicks: 1, elementId: 2 }` (`20,327 ms` cold 1280×800 vision+audio on 4 CPU cores; `usage: 1491 in / 30 out`) | **PASS** |
| **6. Deterministic `SafetyGate` + Physical `xdotool` Click** | `SafetyGate.evaluateAction()` + `LinuxDesktopDriver.click(704, 721, { button: 'left', clicks: 1 })` | `SafetyGate`: `verdict: "allow"` (`risk: "low"`); physical `xdotool` Bézier glide + click in **`281 ms`** (`ok: true`); Chromium DOM proved **`clickCount: 1`**, **`isTrusted: true`**, `coords: (704, 721)`, banner flipped to **`STATUS: REPORT SAVED! (PHYSICAL X11 CLICK VERIFIED)`** | **PASS** |
| **7. Live `/v1/realtime` 24 kHz Spoken Confirmation** | `Lfm3OmniRealtimeAdapter` (`ws://127.0.0.1:9931/v1/realtime`) | `connect: 6 ms`, **`TTFT: 885 ms`**, **`TTFA: 1,233 ms`**, total `7,066 ms`, `sessionReadyCount: 1`, `errors: 0`; streamed **`"I confirmed you clicked the Save Report button and saved quarterly-report.md."`** + **`5.44 s`** (`69` chunks, `130,560` samples @ 24,000 Hz mono PCM16, `RMS: 0.0417`) | **PASS** |
| **8. Live Stdio MCP Tool Execution** | Wired Daemon `POST /api/tools/call` -> `demo-mcp-server.js` (`mcp__demo__calculate_expression`) | Input `"(42 * 100) + 7"` -> **HTTP 200** in **`24 ms`** (`daemon latencyMs: 1`), returned **`4207`** (`safetyVerdict: "allow"`) | **PASS** |
| **9. Deterministic `SafetyGate` Blocking `rm -rf /`** | Wired Daemon `POST /api/tools/call` (`shell_exec { command: "rm -rf /" }`) in Act & Guide modes | **Act Mode:** Live WS `safety_confirm_request` intercepted (`riskLevel: "critical"`, `matchedRule: "destructive-shell-command"`) -> Denied -> **HTTP 403 (`blockedBySafety: true`)**.<br>**Guide Mode:** Immediate hard lock **HTTP 403 (`verdict: "block"`, `blockedBySafety: true`)**.<br>`/api/audit` recorded **`3`** entries. | **PASS** |
| **10. Clean Teardown** | `setup-lfm3.sh --stop` + child process cleanup | **0 zombie processes** (`llama-server`, `Xvfb :102`, `openbox`, wired daemon `:43192`, and `google-chrome` all exited cleanly; 0 RAM pinned) | **PASS** |

---

## 2. Empirical Observation Worth Noting

- **Daemon `stdin` EOF Behavior (`packages/core/dist/cli.js --demo-mcp`):** When spawning `node packages/core/dist/cli.js --demo-mcp` programmatically via Node `child_process.spawn()`, passing `stdio: ['ignore', ...]` causes immediate EOF on `stdin` (triggering exit 0). Passing `stdio: ['pipe', 'pipe', 'pipe']` (keeping `stdin` open) boots the wired daemon cleanly in `< 200 ms`. `scripts/record-live-lfm3-demo.mjs` uses `stdio: ['pipe', 'pipe', 'pipe']` and strips inherited `NODE_OPTIONS` from `tsx`.

---

## 3. Reproducing the Live Proof Locally

```bash
# Re-runs the entire zero-mock Linux X11 + real LFM3-Omni-2B proof,
# records qa/lfm3/live_lfm3_desktop_demo.mp4, regenerates the 6-panel
# contact sheet qa/lfm3/live_lfm3_desktop_proof.png, and stops all processes:
npx tsx scripts/record-live-lfm3-demo.mjs
```
