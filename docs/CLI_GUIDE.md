# LibreDive CLI Guide (`@libredive/cli`)

`@libredive/cli` is the power-user developer CLI for scripting, diagnosing, benchmarking, and automating the hardened LibreDive desktop & voice daemon (`127.0.0.1:43120`) directly from your terminal or CI pipelines.

---

## 1. Running the CLI & Global Options

Build once (`npm run build --workspace=@libredive/cli`), then invoke via `node packages/cli/dist/bin.js` (or `libredive` when linked onto `PATH` via `npm link --workspace=@libredive/cli`):

```bash
libredive --help
libredive --version
```

### Global Flags & Environment Variables

| Flag | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--url <http://host:port>` | `LIBREDIVE_URL` | `http://127.0.0.1:43120` | Full daemon base URL |
| `--host <host>` | `LIBREDIVE_HOST` | `127.0.0.1` | Daemon bind host |
| `--port <port>` | `LIBREDIVE_PORT` | `43120` | Daemon HTTP/WS port |
| `--token <token>` | `LIBREDIVE_AUTH_TOKEN` | *(auto-loaded)* | Explicit CSPRNG bearer token (env-first recommended!) |
| `--token-file <path>` | — | `~/.libredive/daemon-token` | Path to `0600` per-boot daemon token file |
| `--json` | — | `false` | Emit clean machine-readable JSON for `jq` / scripts |
| `--no-color` | `NO_COLOR` | `false` | Disable ANSI terminal colors |

### Daemon Token Authentication (`~/.libredive/daemon-token` & `LIBREDIVE_AUTH_TOKEN`)
LibreDive's hardened daemon generates a fresh 32-byte CSPRNG bearer token on every boot (or accepts `LIBREDIVE_AUTH_TOKEN` via environment variable — keeping `ps aux` / `/proc/<pid>/cmdline` 100% free of secret args) and writes it to `~/.libredive/daemon-token` with strict `0600` permissions:
- **HTTP REST calls (`/api/*`):** `@libredive/cli` automatically reads `~/.libredive/daemon-token` (or `LIBREDIVE_AUTH_TOKEN` / `--token`) and sends **`Authorization: Bearer <token>`** strictly via HTTP headers (never in HTTP query URLs).
- **WebSocket streams (`/ws`):** Uses `?token=<token>` strictly on WebSocket upgrades for streaming `ask` / `guide` turns and interactive SafetyGate confirmations.
- **Zero-Leak Secret Redaction:** Every CLI output formatter scrubs API keys (`sk-*`, `AIza*`, `AKIA*`, `ghp_*`, `Bearer *`, JWTs) before writing to `stdout`, `stderr`, JSON, or config files.

---

## 2. Complete Command Reference (13 Commands)

### 1. `libredive status`
Displays daemon health, active control mode, active provider preset, connected displays, Chrome MV3 extension bridge status, active smart app profile, and registered MCP/local tools.
```bash
libredive status
libredive status --json
```

### 2. `libredive ask "<prompt>"`
Streams a live turn over `/ws` — rendering transcript deltas, callouts, executed `ComputerAction`s, and interactive terminal `SafetyGate` approval boxes.
```bash
# Default mode (auto)
libredive ask "Boost photo vibrance and warmth in Photo Studio"

# Explicit mode: auto | act | guide | dry-run
libredive ask "Send the quarterly draft email to Leah" --mode act

# Non-interactive CI / unattended script (auto-deny any SafetyGate prompt)
libredive ask "Clean build artifacts" --mode act --auto-deny --json
```
**Options:** `--mode auto|act|guide|dry-run`, `--auto-deny`, `--auto-approve`, `--timeout <ms>`, `--json`.

### 3. `libredive guide "<prompt>"`
Shorthand for `libredive ask "<prompt>" --mode guide`. Enforces LibreDive's **Hard Read-Only Guide Mode Lock** (zero OS mutations allowed; renders on-screen callouts, arrows, chart bands, visual sketches, and checklists only).
```bash
libredive guide "Show me where the export quality slider is"
libredive guide "Highlight Day 3 on the budget table" --json
```

### 4. `libredive providers` (`list` · `discover` · `preset` · `test`)
Manage all 29 built-in local, free-cloud, and BYOK providers, run zero-leak auto-discovery, probe live latency across all 10 local runtimes (including both `:9931` `LFM3-Omni-2B` and `:9932` `LFM3-VL-2B`), and switch router presets without restarting the daemon.
```bash
# List all 29 providers with [Local] / [Free] / [BYOK] badges & live status
libredive providers list
libredive providers list --json

# Zero-leak scan of all local runtimes (:9931 LFM3-Omni, :9932 LFM3-VL, Ollama, LM Studio...)
# + 20 cloud env vars (configured: true/false only — ZERO secrets printed!),
# returning `recommendedPreset` + synthesized multi-tier `routingChain`!
# Calls authenticated GET /api/providers/discover when daemon is live, or runs offline fallback.
libredive providers discover
libredive providers discover --include-cloud --json

# Probe a single provider or all 10 local runtimes (incl. :9931 & :9932) for live latency (ms)
libredive providers test llama-cpp-local
libredive providers test --all-local --json

# Switch active router preset live (supports aliases: lfm3, local, modular, turbo, openrouter, byok, hybrid)
libredive providers preset free-local-lfm3-omni
libredive providers preset turbo --json
```

### 5. `libredive routines` (`list` · `run` · `compile` · `templates` · `install`)
List, browse and install from the **6 curated Starter Routine Templates**, compile plain English into validated macros, and execute `$0` zero-token replayable workflows through `SafetyGate`.
```bash
# List built-in & saved routines
libredive routines list

# Browse the 6 curated Starter Routine Templates (works with live daemon or offline!)
libredive routines templates
libredive routines templates --json

# Install a curated starter routine idempotently (via POST /api/routines/install-template)
libredive routines install morning-inbox-triage
libredive routines install local-lfm3-health --json

# Compile plain English into a validated WorkflowRoutine with SafetyGate dry-run preview
libredive routines compile "Open Photo Studio, boost warmth, and click Export" --save --name "Quick Export"

# Run a saved routine with template parameters
libredive routines run photo-warmth-zoom --mode act --param warmthLabel="Warmth Slider"
```
**6 Curated Starter Routine Template IDs:** `morning-inbox-triage` (Morning Inbox Triage), `photo-color-balance` (Photo Exposure & Color Balance Guide), `budget-outlier-audit` (Spreadsheet Budget & Outlier Audit), `screenshot-to-markdown` (Screenshot-to-Markdown Notes), `safe-tab-declutter` (Safe Browser Tab Declutter), and `local-lfm3-health` (Local LFM3-Omni Health Check).  
**Compile options:** `--save`, `--name <name>`, `--id <id>`, `--trigger <phrase>`, `--app <appName>`, `--mode <mode>`, `--json`.

### 6. `libredive config` (`export` · `import`)
Portably back up or share your LibreDive preset, safety rules, blackout patterns, and routines across machines with **strict zero-secret guarantees**:
- **`config export [--out <file>] [--json]`:** Exports a strictly secret-free configuration bundle (written with `0600` permissions when `--out <file>` is provided; zero API keys, zero bearer tokens, zero `Authorization` headers).
- **`config import <file> [--json]`:** Validates the bundle schema and **refuses import with `EMBEDDED_SECRETS_DETECTED`** if any embedded API key, bearer token, or secret pattern is detected anywhere in the file!
```bash
# Export a strictly secret-free portable config bundle (0600)
libredive config export --out ./libredive-profile.json
libredive config export --json

# Validate & import on another machine (hard-rejects any embedded secrets with EMBEDDED_SECRETS_DETECTED)
libredive config import ./libredive-profile.json
libredive config import ./libredive-profile.json --json
```

### 7. `libredive mcp` (`list` · `call`)
Inspect connected MCP servers (stdio + Streamable HTTP/SSE) and sandboxed local fast-path tools (`fs_*`, `shell_exec`, `http_fetch`, `clipboard_*`), and invoke tools through `SafetyGate`.
```bash
# List all MCP servers & local fast-path tools with risk badges
libredive mcp list

# Invoke a tool with JSON arguments through SafetyGate
libredive mcp call mcp__demo__calculate_expression --args '{"expression":"(42 * 100) + 7"}' --json
libredive mcp call fs_search --args '{"pattern":"SafetyGate","path":"packages/core/src"}' --json
```

### 8. `libredive session export [out.json]`
Downloads a privacy-scrubbed `.libredive-session.json` replay bundle from `GET /api/session/export` (with all API keys, passwords, emails, credit cards, SSNs, and blackout titles redacted).
```bash
libredive session export ./my-workflow.libredive-session.json
libredive session export --json
```

### 9. `libredive memory reset`
Clears local session memory and resets scoped session-level `SafetyGate` allowlists.
```bash
libredive memory reset
libredive memory reset --json
```

### 10. `libredive doctor [--json]`
Runs a **10-point cross-platform pre-flight checklist** (verified `200.27 ms` median cold start; `296 ms` full live dual-LFM3 check):
1. **Node.js & OS/Arch:** Verifies Node.js version (`>= 20`, recommended `>= 22.0.0`) and host OS/architecture.
2. **Daemon Health (`/health`):** Verifies local daemon reachability on `127.0.0.1:43120`.
3. **Authenticated Daemon Status (`/api/status`):** Verifies CSPRNG bearer authentication, active mode, and `29`-provider catalog readiness.
4. **Token File & `0600` Permissions:** Checks `~/.libredive/daemon-token` existence and strict POSIX `0600` mode (warns with exact `chmod 600 ~/.libredive/daemon-token` remediation if group/world-readable!).
5. **Local Inference Probes (Parallel):** Probes `:9931` (`LFM3-Omni-2B`), `:9932` (`LFM3-VL-2B`), `:11434` (`Ollama`), and `:1234` (`LM Studio`), printing `./scripts/setup-lfm3.sh --with-vl` setup guidance when none are running.
6. **Zero-Leak Cloud Env Summary:** Reports count of configured cloud provider env vars (**strictly `0` secret bytes printed**).
7. **OS Desktop-Driver Prerequisites:** Checks Linux `xdotool` / `ffmpeg` / `python3` (+ AT-SPI2), macOS TCC Accessibility & Screen Recording permissions hint, or Windows UIAutomation readiness.
8. **Chrome MV3 Extension Build:** Verifies built `apps/chrome-extension/dist/manifest.json` (`manifest_version: 3`).
9. **Electron Desktop Runtime:** Checks packaged/installed Electron binary readiness.
10. **Display Topology (`GET /api/displays`):** Reports detected multi-monitor geometry and HiDPI scale factors.
```bash
libredive doctor
libredive doctor --json
```

### 11. `libredive advisor [--json]`
Queries authenticated `GET /api/advisor` and prints a live terminal table of the **fastest healthy providers per role** (`Voice`, `Planner`, `Grounder`) alongside exact **monthly & annual savings vs. OpenAI Skydive Pro 100 / 200 / 500** (`$1,200–$6,000/yr` saved on local/free tiers).
```bash
libredive advisor
libredive advisor --json
```

### 12. `libredive init [--auto] [--preset <id>] [--non-interactive]`
Generates a clean starter configuration at `~/.libredive/config.json` (`0600` POSIX permissions, or `--config-file <path>`) with your chosen router preset, wake-word / echo-gate audio defaults, and safety settings:
- **`--auto` (Recommended):** Runs zero-leak `discoverAllProviders()` across all local runtimes and 20 cloud env vars, automatically selects `recommendedPreset.presetId`, writes zero-secret `autoSetup` `routingChain` metadata into the `0600` config file, and prints tailored next-step commands!
```bash
# Zero-leak auto-discovery & automatic preset selection (works with or without running daemon)
libredive init --auto
libredive init --auto --json

# Explicit non-interactive CI / dotfiles provisioning
libredive init --preset free-local-lfm3-omni --non-interactive --config-file ~/.libredive/config.json
```

### 13. `libredive arena [--task <id>] [--write] [--json]`
Runs the reproducible **10-Task LibreDive-Arena** evaluation benchmark harness (`@libredive/benchmark`) directly from the CLI, optionally filtering to a single task (`--task 1..10`) or regenerating `qa/arena/LIBREDIVE_ARENA_REPORT.md` (`--write`).
```bash
# Run all 10 live LibreDive-Arena benchmarks
libredive arena

# Run a single Arena task (e.g. Task 5: MCP Fast-Path speedup) as JSON
libredive arena --task 5 --json

# Run full suite and write updated report + JSON artifacts
libredive arena --write
```

---

## 3. Interactive `SafetyGate` Prompts in the Terminal

When `libredive ask` or `libredive mcp call` triggers a deterministic `SafetyGate` rule (`destructive-shell-command`, `financial-checkout`, `send-communication`, `permanent-delete`, etc.), the CLI pauses execution and renders a bordered confirmation box with the risk level (`CRITICAL` / `HIGH`), target summary, and matched rule:

- **`a`** — Approve once
- **`d`** (or `Enter`) — Deny (safe default)
- **`s`** — Allow this exact scoped action for the current session
- **`n`** — Deny and permanently add pattern to the user's **Never List**

In non-TTY environments (scripts, pipelines, cron), `libredive` **fails closed** (auto-denies) unless you explicitly opt in, ensuring unattended scripts can never accidentally execute destructive commands.

---

## 4. JSON Automation Recipes (`jq`)

```bash
# 1. Zero-leak auto-discover local runtimes & cloud env vars and print recommended preset
libredive providers discover --json | jq '{preset: .recommendedPreset, routingChain: .routingChain}'

# 2. Probe all 9 local inference ports and display live latencies
libredive providers test --all-local --json | jq '.results[] | select(.ok) | {id, latencyMs, modelsCount}'

# 3. Fail CI if any local doctor check fails or Arena drops below 10/10
libredive doctor --json | jq -e '.ok == true'
libredive arena --json | jq -e '.passed == 10 and .total == 10'

# 4. Print fastest recommended local/cloud planner from live telemetry
libredive advisor --json | jq -r '.recommendations.planner.providerId + " / " + .recommendations.planner.model'

# 5. Compile, save, and verify a routine in one pipeline
libredive routines compile "Click Vibrance, increase warmth, click Export" --save --json \
  | jq '{id: .routine.id, steps: (.routine.actions | length), safety: .safetyPreview}'
```
