# Wave 21 Live Flat-Tool 2B Guide Mode & Starter Routine Templates Proof (`LFM3-Omni-2B` + `LFM3-VL-2B`)

> **Verification Date:** December 26, 2026 (`2026-12-26T10:06:33.399Z`)  
> **Overall Result:** **`ALL PASSED (allPassed: true)`** — 100% Real Local Inference + Real Compiled Hardened Daemon (`:43196`, `--driver=linux` on `Xvfb :103`, `:99` untouched, ZERO mocks!)  
> **Live Local Models (`./scripts/setup-lfm3.sh --with-vl`, total boot `8.2 s`):**
> - **Port `:9931` (`LFM3-Omni-2B-GGUF:Q4_K_M`):** Ready in **4 s**, peak RSS **2,628.3 MiB (`2.57 GiB`)**
> - **Port `:9932` (`LFM3-VL-2B-GGUF:QAD-Q4_0`):** Ready in **6 s**, peak RSS **2,233.3 MiB (`2.18 GiB`)**
> - **Combined Dual-Model Peak RSS:** **4,861.6 MiB (`4.75 GiB`)** (`0` RAM pinned post-run)  
> **Reproducible Artifacts (`qa/lfm3/`):**
> - Live proof runner: [`qa/lfm3/run_flat_guide_tools_proof.mjs`](./run_flat_guide_tools_proof.mjs) (`node qa/lfm3/run_flat_guide_tools_proof.mjs`)
> - Structured JSON telemetry: [`qa/lfm3/flat-guide-tools-results.json`](./flat-guide-tools-results.json)
> - Full stdout capture: [`qa/lfm3/flat-guide-tools-run.log`](./flat-guide-tools-run.log)

---

## 1. Before-vs-After Impact of Wave 20 Flat Guide Tool Schemas

Exposing flat top-level `GUIDE_HIGHLIGHT_TOOL` and `GUIDE_CALLOUT_TOOL` schemas via `getPlannerToolsForMode('guide')` in `packages/core/src/orchestrator.ts` (commit `cb07cb3`) transformed live 2B local Guide Mode execution on the hardened daemon:

| Metric (Live `LFM3-Omni-2B` `:9931` on `1440×900` X11 Frame) | Before Wave 20 (Nested `computer_act` Only) | After Wave 20 (Flat `GUIDE_HIGHLIGHT_TOOL` + `GUIDE_CALLOUT_TOOL`) |
| :--- | :---: | :---: |
| **Emitted Guide Tool Calls** | `0` (conservative `wait(0)` fallback) | **`3` native Guide actions** (`2× guide_highlight` + `1× guide_callout`) |
| **Live `annotation_upsert` WS Events** | `0` | **`3` live `annotation_upsert` events** (`highlight: true`, `callout: true`) |
| **Visual Sketch Shape Emitted** | none | **`shape: "spotlight"`** (`pulse: true`, `dismissible: true`) |
| **Streaming Callout Lifecycle** | none | **`callout_stream_start` -> `callout_stream_delta` -> `callout_stream_end`** |
| **WS Errors / Mutations** | `0` / `0` | **`0` WS errors / `0` clicks or mutations (strict read-only Guide lock)** |

---

## 2. Full End-to-End Scorecard

| Step | Real Endpoint / Surface | Measured Latency | Verified Output | Verdict |
| :--- | :--- | :---: | :--- | :---: |
| **1. Security Hygiene (`:43196`)** | Hardened `packages/core/dist/cli.js --driver=linux --port=43196` (env `LIBREDIVE_AUTH_TOKEN`, isolated temp `HOME`) | Boot `< 1 s` | `/proc/<pid>/cmdline`: `0` token bytes; `daemon-token`: **`0600`**; daemon logs: `0` leaked bytes; unauth `GET /api/routines/templates`: **`401`** | **PASS** |
| **2. Live Dual-Model Auto-Apply** | Authenticated `POST /api/providers/auto-apply` | **`68 ms`** (HTTP `200`) | Applied `free-local-lfm3-omni`, `isDualLocalCascade: true`, bound `roleAssignments.grounderProviderId: "llama-cpp-vl"` (`LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0`) | **PASS** |
| **3. Live Flat-Tool 2B Guide Mode** | Authenticated WS `submit_prompt` (`mode: "guide"`) on live `1440×900` Premiere UI (`Xvfb :103`) -> `:9931` `LFM3-Omni-2B` | **`35,612 ms`** (`0` WS errors) | Emitted **`3` live `annotation_upsert` WS events**: `hl-2b6953f8` (`kind: "highlight"`, **`shape: "spotlight"`**, `bounds: {x:852, y:152, width:110, height:30}`, `label: "Export button in top right of Timeline Studio"`), `hl-afa2bc1b` (`kind: "highlight"`), and `callout-9eebe81e` (`kind: "callout"`, **`"Click Export to render your video timeline."`**) | **PASS** |
| **4. Live Starter Routine Templates** | `GET /api/routines/templates` -> `POST /api/routines/install-template` -> `POST /api/routines/:id/run` | List **`3 ms`**, install **`4 ms`** (`201` -> idempotent `200`), run **`313 ms`** (`200`) | Listed all **6** curated starter templates (`morning-inbox-triage`, `photo-color-balance`, `budget-outlier-audit`, `screenshot-to-markdown`, `safe-tab-declutter`, `local-lfm3-health`); installed `photo-color-balance` (HTTP `201`, idempotent re-install HTTP `200` `alreadyInstalled: true`); executed live in read-only Guide Mode (**`actionsExecuted: 3`**, **`actionsBlocked: 0`**, **`+4` `annotation_upsert` events** with `shape: "circle"`, `shape: "underline"`, and callout!) | **PASS** |
| **5. Clean Teardown & `:99` Safety** | `./scripts/setup-lfm3.sh --stop` + `:43196` daemon, Chrome, openbox, `Xvfb :103`, temp `HOME` cleanup | Verified via `ps aux` & `ps -eo stat` | **`0` `llama-server`**, **`0` `:43196` daemon**, **`0` `Xvfb :103`**, **`0` zombies**, **`0` temp dirs**, **`0 MiB` RAM pinned**, **`Xvfb :99` (PID `1035`) untouched** | **PASS** |
