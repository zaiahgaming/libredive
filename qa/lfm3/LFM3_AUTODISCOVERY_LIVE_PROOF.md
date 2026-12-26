# Wave 18 Live Dual-Model Auto-Discovery & Compiled CLI Proof (`LFM3-Omni-2B` + `LFM3-VL-2B`)

> **Verification Date:** December 26, 2026 (`2026-12-26T09:30:05.136Z`)  
> **Overall Result:** **`ALL PASSED (allPassed: true)`** — 100% Real Local Inference + Real Compiled Hardened Daemon (`:43197`) + Real Compiled CLI (`packages/cli/dist/bin.js`)  
> **Live Local Models (`./scripts/setup-lfm3.sh --with-vl`, total boot `13.4 s`):**
> - **Port `:9931` (`LFM3-Omni-2B-GGUF:Q4_K_M`):** Ready in **5 s**, peak RSS **2,267.6 MiB (`2.21 GiB`)** — `vision: true`, `video: true`, `audio: true`, `voices: ["female","male"]`
> - **Port `:9932` (`LFM3-VL-2B-GGUF:QAD-Q4_0`):** Ready in **10 s**, peak RSS **2,233.3 MiB (`2.18 GiB`)** — `vision: true`, `video: true`, `audio: false`
> - **Combined Dual-Model Peak RSS:** **4,500.9 MiB (`4.40 GiB`)** (`0` RAM pinned post-run)  
> **Live Daemon & Security Isolation:** Compiled `packages/core/dist/cli.js` on isolated port **`:43197`** with `LIBREDIVE_AUTH_TOKEN` passed strictly via environment + isolated temp `HOME` / `LIBREDIVE_HOME` + 2 canary cloud API keys (`GROQ_API_KEY`, `OPENAI_API_KEY`) for zero-leak verification.  
> **Reproducible Artifacts (`qa/lfm3/`):**
> - Runner script: [`qa/lfm3/run_autodiscovery_live_proof.mjs`](./run_autodiscovery_live_proof.mjs) (`node qa/lfm3/run_autodiscovery_live_proof.mjs`)
> - Raw JSON telemetry: [`qa/lfm3/autodiscovery-live-results.json`](./autodiscovery-live-results.json)
> - Full stdout capture: [`qa/lfm3/autodiscovery-live-run.log`](./autodiscovery-live-run.log)

---

## 1. End-to-End Scorecard

| Verification Step | Real Binary / Endpoint Executed | Measured Latency / Telemetry | Verified Proof | Verdict |
| :--- | :--- | :--- | :--- | :---: |
| **1. Dual-Model Local Boot** | `./scripts/setup-lfm3.sh --with-vl` | `:9931` ready in **`5 s`** (`2.21 GiB`); `:9932` ready in **`10 s`** (`2.18 GiB`); combined **`4.40 GiB`** | Both `/health` `{"status":"ok"}` & `/props` verified | **PASS** |
| **2. Hardened Daemon & Auth Hygiene** | `packages/core/dist/cli.js --port=43197` (`env LIBREDIVE_AUTH_TOKEN`) | `/proc/<pid>/cmdline`: `0` token bytes; `daemon-token`: **`0600`** | Unauth `GET /api/status` -> **`401`**, `GET /api/providers/discover` -> **`401`**, `POST /api/providers/auto-apply` -> **`401`** | **PASS** |
| **3. Compiled CLI `providers discover`** | `packages/cli/dist/bin.js providers discover --url http://127.0.0.1:43197 --json` | Daemon scan **`31 ms`** (`176 ms` CLI end-to-end); Omni `:9931` **`29 ms`**, VL `:9932` **`25 ms`** | Live-detected BOTH `LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M` & `LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0`; recommended **`"LFM3-Omni + LFM3-VL Local Cascade ($0/mo)"`** (`isDualLocalCascade: true`, `$0/mo`); `configuredCloudCount: 2`; **`0` secret bytes leaked** | **PASS** |
| **4. Compiled CLI `providers test`** | `providers test --all-local --url http://127.0.0.1:43197 --json` + `providers test llama-cpp-vl --url http://127.0.0.1:43197 --json` + live streaming TTFT | CLI health probes: Omni `:9931` **`7 ms`** (`ok: true`), VL `:9932` **`1 ms`** (`ok: true`); live `/v1/chat/completions` streaming TTFT: Omni **`2,125 ms`** (`850 ms` warm), VL **`2,915 ms`** (`1,515 ms` warm) | Both live models probed & answered `"OK."`; **`0` secret bytes leaked** | **PASS** |
| **5. Compiled CLI `init --auto`** | `packages/cli/dist/bin.js init --auto --url http://127.0.0.1:43197 --json` | **`144 ms`** total; wrote `$HOME/.libredive/config.json` with POSIX mode **`0600`** | Persisted `preset: "free-local-lfm3-omni"`, `autoSetup.recommendedPresetTitle: "LFM3-Omni + LFM3-VL Local Cascade ($0/mo)"`, `isDualLocalCascade: true`, `routingChainCount: 4`; **`0` secret bytes in stdout or file** | **PASS** |
| **6. Live `POST /api/providers/auto-apply` + `GET /api/status`** | Authenticated `POST /api/providers/auto-apply` + `GET /api/status` on `:43197` | `auto-apply` HTTP `200` in **`12 ms`**; `/api/status` HTTP `200` in **`4 ms`** | Applied `appliedPresetId: "free-local-lfm3-omni"`, `isDualLocalCascade: true`, **`roleAssignments.grounderProviderId: "llama-cpp-vl"`**, **`grounderModel: "LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0"`**, `providerCount: 30`; **`0` secret leaks in responses or daemon logs** | **PASS** |
| **7. Clean Process & Temp Teardown** | `./scripts/setup-lfm3.sh --stop` + daemon `SIGTERM` + `rm -rf` temp `HOME` | Verified directly via `ps aux`, `ps -eo stat`, and `ls /tmp/` | **`0` `llama-server`**, **`0` `:43197` daemon**, **`0` zombies**, **`0` temp dirs**, **`0 MiB` RAM pinned** | **PASS** |

---

## 2. Live CLI & Daemon Proof Details

### 2.1 `providers discover --url http://127.0.0.1:43197 --json`

The compiled CLI queried the live hardened daemon (`source: "daemon"`), scanned all local runtimes in **`31 ms`** (well inside the `350 ms` local discovery budget), detected both local Liquid AI servers simultaneously alongside 2 canary cloud env vars (`GROQ_API_KEY`, `OPENAI_API_KEY`), and prioritized the `$0/mo` 2-Model Local Cascade at Ranks 1 & 2:

```json
{
  "source": "daemon",
  "reportDurationMs": 31,
  "omniRuntime": { "providerId": "llama-cpp-local", "ok": true, "latencyMs": 29, "modelsCount": 1 },
  "vlRuntime":   { "providerId": "llama-cpp-vl",    "ok": true, "latencyMs": 25, "modelsCount": 1 },
  "recommendedPreset": {
    "presetId": "free-local-lfm3-omni",
    "title": "LFM3-Omni + LFM3-VL Local Cascade ($0/mo)",
    "isDualLocalCascade": true,
    "estimatedMonthlyCostUsd": 0
  },
  "routingChainTop3": [
    { "rank": 1, "providerId": "llama-cpp-local", "model": "LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M", "role": "omni",     "source": "local-live", "estimatedMonthlyCostUsd": 0 },
    { "rank": 2, "providerId": "llama-cpp-vl",    "model": "LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0", "role": "grounder", "source": "local-live", "estimatedMonthlyCostUsd": 0 },
    { "rank": 3, "providerId": "groq",            "model": "qwen/qwen3.8-27b",                  "role": "planner",  "source": "cloud-env",  "estimatedMonthlyCostUsd": 0 }
  ]
}
```

### 2.2 `providers test --all-local` + `providers test llama-cpp-vl` + Live TTFT

- `providers test --all-local --url http://127.0.0.1:43197 --json` (`165 ms` total): probed all 9 base local runtimes, reporting `llama-cpp-local` (`http://127.0.0.1:9931/v1`) **`ok: true` in `7 ms`** with `discoveredModels: ["LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M"]` and full omni capabilities (`vision: true, voice: true, tools: true, local: true`).
- `providers test llama-cpp-vl --url http://127.0.0.1:43197 --json` (`141 ms` total): probed `llama-cpp-vl` (`http://127.0.0.1:9932/v1`) **`ok: true` in `1 ms`** with `discoveredModels: ["LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0"]` (`vision: true, voice: false, tools: true, local: true`).
- **Direct Live Streaming Inference TTFT** (`POST /v1/chat/completions`, `stream: true`, `temp: 0`, `"Say OK."`):
  - **LFM3-Omni-2B (`:9931`):** `TTFT = 2,125 ms` (warm uncontended run: **`850 ms`**), output `"OK."`
  - **LFM3-VL-2B (`:9932`):** `TTFT = 2,915 ms` (warm uncontended run: **`1,515 ms`**), output `"OK."`
- *Minor DX Observation:* `ALL_LOCAL_PROVIDER_IDS` in `packages/cli/src/wave15-commands.ts` currently enumerates the 9 base local runtimes (so `providers test --all-local` sweeps `:9931` but skips `:9932` unless `providers test llama-cpp-vl` is called explicitly, even though `llama-cpp-vl` is already defined in `PROVIDER_PROBE_CATALOG`). Adding `'llama-cpp-vl'` to `ALL_LOCAL_PROVIDER_IDS` would make `--all-local` surface both cascade ports in one command.

### 2.3 `init --auto --json` & Zero-Leak Starter Config (`0600`)

- Executed in **`144 ms`**, writing `$HOME/.libredive/config.json` with strict **`0600`** POSIX mode.
- Recorded `preset: "free-local-lfm3-omni"`, `autoSetup.recommendedPresetTitle: "LFM3-Omni + LFM3-VL Local Cascade ($0/mo)"`, `autoSetup.isDualLocalCascade: true`, and `4` ranked `routingChain` entries.
- Verified **`0` canary secret bytes** (`LIBREDIVE_AUTH_TOKEN`, `GROQ_API_KEY`, `OPENAI_API_KEY`) in CLI stdout, stderr, or the persisted `config.json` file.

### 2.4 Live `POST /api/providers/auto-apply` + `GET /api/status`

- Authenticated `POST /api/providers/auto-apply` returned **HTTP `200` in `12 ms`**, cleanly switching the live daemon to `appliedPresetId: "free-local-lfm3-omni"` AND automatically binding Role C visual grounding to `llama-cpp-vl` (`LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0`)!
- Authenticated `GET /api/status` returned **HTTP `200` in `4 ms`** (`ok: true`, `mode: "auto"`, `providerCount: 30`, `driver: "sandbox"`), with **`0` secret bytes** across all HTTP responses and daemon logs.
