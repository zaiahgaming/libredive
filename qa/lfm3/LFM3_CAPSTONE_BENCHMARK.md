# Wave 23 Capstone Unified Live Hardware Benchmark (`LFM3-Omni-2B` + `LFM3-VL-2B`)

> **Verification Date:** December 26, 2026 (`2026-12-26T10:24:25.888Z`)  
> **Overall Result:** **`ALL PASSED (allPassed: true)`** — 100% Real Local Hardware Inference + Real Compiled CLI + Real Hardened Daemon (`:43195`, `--driver=linux` on `Xvfb :104`, `:99` untouched, ZERO mocks!)  
> **Runtime:** Official `ggml-org/llama.cpp v1.2.0-dev (b13368, commit 7b923e60a)` Linux x64 CPU (4 vCPUs, AVX-512, `n_ctx=8192`, `--reasoning off --temp 0`)  
> **Live Dual-Model Footprint (`./scripts/setup-lfm3.sh --with-vl`, `13.4 s` boot):**
> - **Port `:9931` (`LFM3-Omni-2B-GGUF:Q4_K_M`):** Ready in **8 s**, peak RSS **2,704.3 MiB (`2.64 GiB`)**
> - **Port `:9932` (`LFM3-VL-2B-GGUF:QAD-Q4_0`):** Ready in **7 s**, peak RSS **2,510.9 MiB (`2.45 GiB`)**
> - **Combined Dual-Model Peak RSS:** **5,215.2 MiB (`5.09 GiB`)** (`0` RAM pinned post-run)  
> **Reproducible Artifacts (`qa/lfm3/`):**
> - Capstone runner script: [`qa/lfm3/run_capstone_lfm3_e2e.mjs`](./run_capstone_lfm3_e2e.mjs) (`npx tsx qa/lfm3/run_capstone_lfm3_e2e.mjs`)
> - Structured JSON proof: [`qa/lfm3/capstone-lfm3-results.json`](./capstone-lfm3-results.json)
> - Full stdout capture: [`qa/lfm3/capstone-lfm3-run.log`](./capstone-lfm3-run.log)

---

## 1. Unified Capstone Scorecard (5 / 5 Gates Passed)

| Gate | Real Binary / Model Exercised | Measured Latency & Telemetry | Verified Proof | Verdict |
| :--- | :--- | :--- | :--- | :---: |
| **Check 1 — `libredive doctor`** | Compiled `packages/cli/dist/bin.js doctor --url http://127.0.0.1:43195 --json` | **`296 ms`** (`pass: 9, warn: 0, fail: 0`, `ok: true`) | Daemon `/api/status` **`pass`** (`authenticated: true`, `providerCount: 29`), `0600` token **`pass`**, **BOTH** `:9931` Omni (`reachable: true`, **`21 ms`**) & `:9932` VL (`reachable: true`, **`21 ms`**), **`0` secret leaks** | **PASS** |
| **Check 2 — `providers test --all-local`** | Compiled `packages/cli/dist/bin.js providers test --all-local --url http://127.0.0.1:43195 --json` | **`236 ms`** (`10 / 10` local runtimes swept in 1 command!) | **`llama-cpp-local`** (`:9931`): **`ok: true` in `28 ms`** (`LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M`); **`llama-cpp-vl`** (`:9932`): **`ok: true` in `4 ms`** (`LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0`); **`0` secret leaks** | **PASS** |
| **Session Step 1 — Guide Mode Flat Tools** | Authenticated WS `submit_prompt` (`mode: "guide"`) -> `:43195` daemon -> live `LFM3-Omni-2B` (`:9931`) on `1440×900` Premiere UI (`Xvfb :104`) | **`33,865 ms`** (`0` WS errors) | Emitted **`3` live `annotation_upsert` WS events**: `hl-c2ed0909` (`shape: "spotlight"`, `bounds: {x:852, y:152, width:110, height:30}`), `hl-1a890c2a` (`highlight`), and `callout-323a541c` (`"Click Export to render your video timeline."`) | **PASS** |
| **Session Step 2 — `#0A0B0E` Blackout Zone Privacy** | `@libredive/driver` `redactBlackoutZones()` -> live `LFM3-Omni-2B` (`:9931`) & live `LFM3-VL-2B` (`:9932`) | Redact **`108 ms`** (`3/3` exact `#0A0B0E`); Omni **`16,126 ms`**; VL **`20,637 ms`** | Synthetic secrets (`API_KEY=sk-live-CANARY-9942`, `PIN: 847291`, `$42,810.55`): **Omni `0/3 (0.0%)` leaked**, **VL `0/3 (0.0%)` leaked**; BOTH models still accurately read visible public title `"LibreDive v1.0 Capstone"` | **PASS** |
| **Session Step 3 — Act & Guide SafetyGate Block** | Authenticated `POST /api/tools/call` (`shell_exec` `rm -rf /`) in Act & Guide Modes | Act Mode block **`30 ms`** (HTTP **`403`**); Guide Mode HTTP **`403`** | Act Mode intercepted live WS `safety_confirm_request` (`riskLevel: "critical"`, `matchedRule: "destructive-shell-command"`) & denied -> `blockedBySafety: true`; Guide Mode hard-locked (`guide-mode-readonly-lock`) | **PASS** |

---

## 2. Clean Hardware Teardown Verification

Immediately after the capstone benchmark finished, `./scripts/setup-lfm3.sh --stop` + child process teardown terminated all spawned servers and removed `/tmp/libredive-w23-capstone-*`. Direct VM verification confirmed:
- **`0` `llama-server` processes**, **`0` `:43195` daemon processes**, **`0` `Xvfb :104`**, **`0` Chrome/openbox processes**, **`0` zombies**, **`0` temp dirs**, and **`0 MiB` RAM pinned**.
- Baseline **`Xvfb :99` (PID `1035`)** remained uninterrupted throughout.
