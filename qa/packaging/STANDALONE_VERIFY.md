# LibreDive Wave 15A — Standalone Packaging & Docker Verification Report

- **Date (UTC):** 2026-12-26
- **Verifier:** `packaging-verifier`
- **Repository:** `/home/antigravity/skydive-alt/libredive`
- **Release Tarball:** `apps/desktop/release/libredive-linux-x64.tar.gz` (106,768,867 bytes)
- **Docker Engine:** Docker Engine Community `29.10.0` (Buildx `v0.39.0`, Compose `v5.8.0`, active daemon)
- **Overall Result:** **PASS (15/15 checks passed, 0 uncaught errors, 0 process/container leftovers)**

---

## Executive Pass/Fail Scorecard

| # | Check | Target | Expected | Observed | Result |
|---|-------|--------|----------|----------|--------|
| 1 | Release SHA256 checksums | `apps/desktop/release/SHA256SUMS.txt` | All 4 entries `OK` | `libredive-linux-x64.tar.gz`, `libredive`, `app.asar`, `daemon/cli.js`: all `OK` | **PASS** |
| 2 | Isolated tarball extraction | `/tmp/libredive-standalone-verify` | 0 symlinks, 0 monorepo refs | 0 symlinks (`find -type l`), 0 `/home/antigravity` refs in `resources/daemon/`, bundled `ws` inside `resources/daemon/node_modules/ws` | **PASS** |
| 3 | Packaged Electron boot on `Xvfb :100` | `linux-unpacked/libredive` (`1440×900×24`) | `isPackaged: true`, 0 uncaught JS errors | Booted in `2500 ms`; `LIBREDIVE_DESKTOP_READY` logged `isPackaged: true`, `pillBounds: 368×84`, `overlayBounds: 1439×899`, 0 uncaught main/renderer errors | **PASS** |
| 4 | Bundled daemon runtime & isolation | `resources/daemon/cli.js` | Spawned via `ELECTRON_RUN_AS_NODE=1` from `packaged-resources` | `DAEMON_PID=358861`; `/proc/358861/environ` confirmed `ELECTRON_RUN_AS_NODE=1`; `source: "packaged-resources"` | **PASS** |
| 5 | Localhost-only bind & `0600` token | `127.0.0.1:43120` & `~/.libredive/daemon-token` | Bind `127.0.0.1:43120`; token file mode `0600` | `ss -tlpn` confirmed `127.0.0.1:43120`; `stat` confirmed `mode=600`, `size=65`, 64-char CSPRNG hex token | **PASS** |
| 6 | Authenticated daemon status & state | `GET /health` & `GET /api/state` | HTTP `200` with Bearer auth; `clients: 1` | `GET /health` (auth) `200` (`version: 0.1.0`, `clients: 1`, `visionStats.running: true`); `GET /api/state` (auth) `200` (`daemonConnected: true`). *(Note: `/api/status` is not a daemon route — returns `401` unauth / `404` auth; canonical status routes are `/health` & `/api/state`.)* | **PASS** |
| 7 | Authenticated provider catalog | `GET /api/providers` | HTTP `200` with 29 providers | HTTP `200`, `count: 29` (`llama-cpp-local` through `custom-openai`) | **PASS** |
| 8 | Unauthenticated request rejection | `GET /api/*` & `POST /api/*` | HTTP `401 Unauthorized` | `GET /api/state` `401`, `GET /api/providers` `401`, `POST /api/settings` `401`, `POST /api/tools/call` `401` | **PASS** |
| 9 | Bundled stdio MCP server | `resources/daemon/demo-mcp-server.js` | JSON-RPC `initialize` + `tools/list` (+ `tools/call`) | Responded cleanly via `ELECTRON_RUN_AS_NODE=1` (`libredive-demo-mcp` v0.1.0, `protocolVersion: 2025-03-26`, 3 tools, `calculate_expression` -> `56`) | **PASS** |
| 10 | Standalone cleanup & process hygiene | `/tmp/libredive-standalone-verify`, `Xvfb :100` | 0 temp dirs, 0 leftover procs, `:99` untouched | Temp dir removed; `ps aux` shows 0 standalone/Electron/daemon/`:100` processes; `:99` untouched | **PASS** |
| 11 | Docker static & compose validation | `docker/entrypoint.sh`, `docker-compose.yml`, `Dockerfile` | Syntax OK, Compose OK, 0 missing `COPY` paths | `bash -n` OK; `docker compose config` (default + `--profile lfm3`) OK; 17/17 `COPY` paths exist | **PASS** |
| 12 | Docker image build | `docker/Dockerfile` | Full production build exits `0` | Built `libredive-verify:wave15a` (`26/26` steps, `vite build` + monorepo `npm run build` clean, exit `0`) | **PASS** |
| 13 | Docker container live smoke test | `libredive-verify:wave15a` | Non-root `libredive`, `Xvfb :100`, daemon `:43120`, sandbox `:4173`, noVNC `:6080` | All 3 HTTP services ready in `1000 ms`; `uid=1001(libredive)`; `Xvfb :100 1280×800`; token `0600`; `/health` `200`; `/api/providers` `200` (29); unauth `POST` `401`; sandbox `200`; noVNC `200` | **PASS** |
| 14 | Docker cleanup | Smoke container & temporary image tag | 0 running/stopped containers | Container stopped & auto-removed; temp tag `libredive-verify:wave15a` untagged; `docker ps -a` empty | **PASS** |
| 15 | Baseline host display safety | `Xvfb :99` | Never touched | PID `1035` (`Xvfb :99`) remained running uninterrupted | **PASS** |

---

## 1. Tarball Integrity, Extraction & Isolation Audit

### Commands
```bash
cd /home/antigravity/skydive-alt/libredive/apps/desktop/release
rm -rf /tmp/libredive-standalone-verify && mkdir -p /tmp/libredive-standalone-verify
sha256sum -c SHA256SUMS.txt
tar -xzf libredive-linux-x64.tar.gz -C /tmp/libredive-standalone-verify
find /tmp/libredive-standalone-verify -type l -ls
ls -la /tmp/libredive-standalone-verify/linux-unpacked/resources/daemon/
ls -la /tmp/libredive-standalone-verify/linux-unpacked/resources/daemon/node_modules/
rg -l "/home/antigravity" /tmp/libredive-standalone-verify/linux-unpacked/resources/daemon/ || true
```

### Observed Output
```text
libredive-linux-x64.tar.gz: OK
linux-unpacked/libredive: OK
linux-unpacked/resources/app.asar: OK
linux-unpacked/resources/daemon/cli.js: OK
65c28d4d592b458c91518ade35914a7a975291695c28f187cee9faee33f7a095  libredive-linux-x64.tar.gz
1ecf98fd158abad5d3a823b597024c03ac658bd28dbe029614a9cbdc7e0ba3e5  linux-unpacked/libredive
15c80088c9c249b9904e5e1affb71c74b617ae27b7c82788f66684d21012f5fd  linux-unpacked/resources/app.asar
55ead81ad2398f01b1375d2b2c3fc8fdee90076ef6ac6f9290bd4b835e71b4e7  linux-unpacked/resources/daemon/cli.js
```
- **Symlinks inside extracted directory:** `0`
- **Hardcoded `/home/antigravity` monorepo paths in `resources/daemon/`:** `0`
- **Bundled `extraResources` (`resources/daemon/`):**
  - `cli.js` (1,072,301 bytes, executable)
  - `demo-mcp-server.js` (18,085 bytes, executable)
  - `atspi_dump.py` (9,694 bytes, executable)
  - `node_modules/ws` (self-contained WebSocket dependency)
- **Bundled Electron app archive:** `resources/app.asar` (1,082,730 bytes) + standalone Electron binary `libredive` (184,689,720 bytes).

---

## 2. Standalone Packaged Electron + Bundled Daemon Verification (`Xvfb :100`)

### Command Summary
Executed with `cwd=/tmp/libredive-standalone-verify` after deleting `~/.libredive/daemon-token` to prove fresh `0600` token creation:
```bash
Xvfb :100 -screen 0 1440x900x24 -ac -noreset >/tmp/libredive-xvfb-100.log 2>&1 &
DISPLAY=:100 LIBREDIVE_ALLOW_MULTI_INSTANCE=1 ELECTRON_ENABLE_LOGGING=1 \
  /tmp/libredive-standalone-verify/linux-unpacked/libredive \
  --no-sandbox --disable-gpu-sandbox \
  --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader \
  >/tmp/libredive-standalone-electron.out.log \
  2>/tmp/libredive-standalone-electron.err.log &
```

### Observed Outputs

#### A. Electron Main Readiness (`LIBREDIVE_DESKTOP_READY`)
```json
{
  "event": "LIBREDIVE_DESKTOP_READY",
  "platform": "linux",
  "isPackaged": true,
  "daemonLaunchSpec": {
    "command": "/tmp/libredive-standalone-verify/linux-unpacked/libredive",
    "args": [
      "/tmp/libredive-standalone-verify/linux-unpacked/resources/daemon/cli.js",
      "--auth-token",
      "[REDACTED]"
    ],
    "cwd": "/tmp/libredive-standalone-verify/linux-unpacked/resources/daemon",
    "runAsNode": true,
    "source": "packaged-resources"
  },
  "hasAuthToken": true,
  "demo": false,
  "xvfbTest": false,
  "pillBounds": { "x": 536, "y": 2, "width": 368, "height": 84 },
  "overlayBounds": { "x": 0, "y": 0, "width": 1439, "height": 899 },
  "whitelistRects": [{ "x": 528, "y": 0, "width": 384, "height": 94 }]
}
```
- Booted & ready in **2,500 ms** (`isPackaged: true`, token redacted in stdout log).

#### B. Bundled Daemon Process, `ELECTRON_RUN_AS_NODE=1`, Socket & `0600` Token
```text
DAEMON_PID=358861
DISPLAY=:100
ELECTRON_RUN_AS_NODE=1
LISTEN 0      0          127.0.0.1:43120      0.0.0.0:*    users:(("libredive",pid=358861,fd=33))
mode=600 owner=antigravity:antigravity size=65 path=/home/antigravity/.libredive/daemon-token
token_len=64
```

#### C. HTTP Auth, Status/State & 29-Provider Catalog Checks
```text
[1] GET /health (unauth):
{"ok":true,"authRequired":true} [HTTP 200]

[2] GET /health (auth):
{"ok":true,"authRequired":true,"version":"0.1.0","uptimeMs":2191,"clients":1,"hudState":"expanded-idle","phase":"idle","controlMode":"auto","platform":"linux","port":43120,"visionStats":{"running":true,"active":false,"targetFps":1,"effectiveFps":0.2,"bufferedFrames":1,"capturedFrames":2,"skippedUnchangedFrames":1,"lastCaptureAtMs":1798274119954},"voiceStats":{"mode":"smart-turn-end","connected":false,"muted":false,"vadState":"IDLE","framesProcessed":0,"framesSuppressedSilent":0,"framesForwardedToBrain":0,"bargeInCount":0,"speculativePrefillCount":0,"lastClientActivityMs":1798274118273}} [HTTP 200]

[3] GET /api/state (unauth -> 401):
{"ok":false,"error":"Unauthorized: missing or invalid daemon auth token"} [HTTP 401]

[4] GET /api/state (auth -> 200):
{"hudState":"expanded-idle","controlMode":"auto","anchor":"top-center","daemonConnected":true,"provider":null}
HTTP_CODE=200

[5] GET /api/status (unauth -> 401, auth -> 404; daemon exposes /health & /api/state):
{"ok":false,"error":"Unauthorized: missing or invalid daemon auth token"} [HTTP 401]
{"ok":false,"error":"Not found: GET /api/status"} [HTTP 404]

[6] GET /api/providers (unauth -> 401):
{"ok":false,"error":"Unauthorized: missing or invalid daemon auth token"} [HTTP 401]

[7] GET /api/providers (auth -> 200 & 29 providers):
HTTP_CODE=200
{"count":29,"ids":["llama-cpp-local","ollama-local","lm-studio-local","mlx-local","vllm-local","sglang-local","localai-local","jan-local","webgpu-browser","liquid-cloud","gemini","openai","anthropic","xai-grok","openrouter","groq","huggingface","mistral","nvidia-nim","together","fireworks","deepseek","cerebras","sambanova","cohere","azure-openai","aws-bedrock","google-vertex","custom-openai"]}

[8] POST /api/settings (unauth -> 401):
{"ok":false,"error":"Unauthorized: missing or invalid daemon auth token"} [HTTP 401]

[9] POST /api/tools/call (unauth -> 401):
{"ok":false,"error":"Unauthorized: missing or invalid daemon auth token"} [HTTP 401]
```
- Note `clients: 1` in authenticated `GET /health` confirms the packaged Electron renderer/main `DaemonBridge` completed an authenticated WebSocket handshake against the bundled daemon.

#### D. Electron Main/Renderer Error Audit
- Total stderr lines: `22` (only expected headless Xvfb Chromium DBus/GTK accelerator/DRI3 warnings).
- `grep -E "Uncaught|TypeError|ReferenceError|SyntaxError|CONSOLE|FATAL|Segmentation|Error:"`: **`0` matches** (0 uncaught main/renderer errors).

---

## 3. Standalone Bundled Stdio MCP Server Verification

### Command
```bash
printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"standalone-verifier","version":"1.0.0"}}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}\n{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"calculate_expression","arguments":{"expression":"(12 + 8) * 3 - sqrt(16)"}}}\n' \
  | ELECTRON_RUN_AS_NODE=1 /tmp/libredive-standalone-verify/linux-unpacked/libredive \
      /tmp/libredive-standalone-verify/linux-unpacked/resources/daemon/demo-mcp-server.js
```

### Observed Output
```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{"listChanged":false},"resources":{"subscribe":false,"listChanged":false}},"serverInfo":{"name":"libredive-demo-mcp","version":"0.1.0"}}}
{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"get_system_info","description":"Return host OS platform, CPU count, memory usage, uptime, and Node.js runtime info.","inputSchema":{"type":"object","properties":{"includeEnvSummary":{"type":"boolean","description":"Include safe non-secret runtime summary fields (NODE_ENV, SHELL)."}},"additionalProperties":false},"annotations":{"title":"Get System Info","readOnlyHint":true,"destructiveHint":false,"idempotentHint":true}},{"name":"search_notes","description":"Search built-in LibreDive knowledge notes by keyword and optional tag filter.","inputSchema":{"type":"object","properties":{"query":{"type":"string","description":"Search keyword or phrase."},"tag":{"type":"string","description":"Optional tag filter."},"limit":{"type":"number","description":"Maximum results to return (default 10)."}},"required":["query"],"additionalProperties":false},"annotations":{"title":"Search Notes","readOnlyHint":true,"destructiveHint":false,"idempotentHint":true}},{"name":"calculate_expression","description":"Safely evaluate a mathematical expression supporting +, -, *, /, %, ^, parentheses, pi/e, and sqrt/abs/sin/cos/tan/log/ln/floor/ceil/round/min/max/pow.","inputSchema":{"type":"object","properties":{"expression":{"type":"string","description":"Mathematical expression to evaluate, e.g. \"(12 + 8) * 3 - sqrt(16)\"."}},"required":["expression"],"additionalProperties":false},"annotations":{"title":"Calculate Expression","readOnlyHint":true,"destructiveHint":false,"idempotentHint":true}}]}}
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"{\"expression\":\"(12 + 8) * 3 - sqrt(16)\",\"value\":56}"}],"structuredContent":{"expression":"(12 + 8) * 3 - sqrt(16)","value":56}}}
```
- Verified **100% standalone** execution using the packaged Electron runtime (`ELECTRON_RUN_AS_NODE=1`) with zero monorepo dependencies.

---

## 4. Docker Static Audit, Live Image Build & Container Smoke Test

### A. Static Validation
```bash
docker info                                                      # Active: Docker Engine 29.10.0
bash -n docker/entrypoint.sh                                     # OK
docker compose -f docker/docker-compose.yml config --quiet       # OK
docker compose -f docker/docker-compose.yml --profile lfm3 config --quiet  # OK
```
- **Dockerfile `COPY` path audit:** `17/17` copied files/directories exist (`missing: []`).
- **Package scripts audit:** Root `npm run build` and `apps/web-sandbox` `preview` script both exist and match `docker/Dockerfile` (`RUN npm run build`) and `docker/entrypoint.sh` (`npm run preview --workspace=@libredive/web-sandbox`).
- **Workspace cache-layer note (non-blocking):** `docker/Dockerfile` lines 64–72 pre-copy 9 workspace `package.json` manifests before `npm ci`, while 4 newer workspaces (`packages/benchmark`, `packages/browser-bridge`, `packages/cli`, `apps/chrome-extension`) are copied later at line 82–83 (`COPY packages ./packages`, `COPY apps ./apps`). Because their runtime dependencies are already satisfied by root `package-lock.json`, the Docker build succeeds cleanly, though adding those 4 `package.json` lines before `npm ci` would keep Docker layer caching exact if those packages add new dependencies later.

### B. Live Docker Image Build
```bash
docker build --progress=plain -f docker/Dockerfile -t libredive-verify:wave15a .
```
- **Result:** Exit `0`; all 26 BuildKit stages succeeded (`@libredive/desktop` renderer + `@libredive/web-sandbox` Vite production bundle + `@libredive/core` built cleanly inside Ubuntu 24.04 + Node 22).

### C. Live Container Smoke Test
```bash
docker run -d --rm --name libredive-smoke-wave15a \
  -p 127.0.0.1:14320:43120 \
  -p 127.0.0.1:14173:4173 \
  -p 127.0.0.1:16080:6080 \
  libredive-verify:wave15a
```

#### Observed Outputs
```text
All 3 HTTP services ready in 1000ms
uid=1001(libredive) gid=1001(libredive) groups=1001(libredive)
name of display:    :100
  dimensions:    1280x800 pixels (325x203 millimeters)
mode=600 owner=libredive:libredive size=65 path=/home/libredive/.libredive/daemon-token
container_token_len=64

[1] GET :14320/health (unauth):
{"ok":true,"authRequired":true} [HTTP 200]
[2] GET :14320/health (auth):
{"ok":true,"authRequired":true,"version":"0.1.0","uptimeMs":671,"clients":0,"hudState":"expanded-idle","phase":"idle","controlMode":"auto","platform":"linux","port":43120,"visionStats":{"running":true,"active":false,"targetFps":1,"effectiveFps":0.2,"bufferedFrames":1,"capturedFrames":1,"skippedUnchangedFrames":0,...},...} [HTTP 200]
[3] GET :14320/api/providers (auth -> 29 providers):
HTTP_CODE=200 count=29
[4] POST :14320/api/settings (unauth -> 401):
{"ok":false,"error":"Unauthorized: missing or invalid daemon auth token"} [HTTP 401]
[5] GET :14173/ (Web Sandbox UI):
HTTP_CODE=200 title=<title>LibreDive — Interactive Desktop Simulator & Frame Fidelity Studio</title>
[6] GET :16080/vnc.html (noVNC):
HTTP_CODE=200 title=<title>noVNC</title>
```
- **Container process tree:** `bash /usr/local/bin/libredive-entrypoint.sh`, `Xvfb :100`, `openbox`, `x11vnc :5900`, `websockify :6080`, `vite preview :4173`, `node /app/packages/core/dist/cli.js --host=0.0.0.0 --port=43120` — all running as non-root `libredive` (`uid=1001`).

---

## 5. Cleanup & Zero-Leftover Verification

### Commands
```bash
rm -rf /tmp/libredive-standalone-verify /tmp/libredive-standalone-electron.*.log /tmp/libredive-xvfb-100.log
docker rmi libredive-verify:wave15a
docker ps -a
ps aux | grep -E "Xvfb|libredive|resources/daemon|electron" | grep -v grep
```

### Observed Output
```text
Removed /tmp/libredive-standalone-verify cleanly
Untagged: libredive-verify:wave15a
CONTAINER ID   IMAGE     COMMAND   CREATED   STATUS    PORTS     NAMES
antigra+    1035  0.0  0.2 203656 40084 ?        Ss   04:04   0:00 /usr/bin/Xvfb :99 -screen 0 1280x1024x24 -ac +extension GLX +render -noreset
```
- **Leftover standalone processes / `Xvfb :100` / Electron / daemon:** `0`
- **Leftover Docker containers:** `0`
- **Host `Xvfb :99`:** Untouched (`PID 1035`).

---

## 6. Wave 15E Defense-in-Depth Hardening & Repackage Re-Verification (ALL 3 RESOLVED)

All three non-blocking hardening items identified in Wave 15A were implemented and re-verified end-to-end:

1. **Zero-Token `ps aux` / `/proc/<pid>/cmdline` (`apps/desktop/src/main/daemon-bridge.ts` + `packages/core/src/cli.ts`):**
   - `resolveDaemonLaunchSpec` now passes `LIBREDIVE_AUTH_TOKEN` strictly via child `env` (never `--auth-token` in `args`), and `redactDaemonLaunchSpec` scrubs both `env.LIBREDIVE_AUTH_TOKEN` and any legacy `--auth-token` argv entries.
   - Desktop verification: `npm run typecheck --workspace=@libredive/desktop` **PASS** (0 errors); `npm test --workspace=@libredive/desktop` **PASS** (`5 passed (5)`, `31 passed (31)` in `975 ms`).
2. **Authenticated `GET /api/status` (`packages/core/src/daemon.ts`):**
   - Unauthenticated `GET /api/status` -> `401 Unauthorized`; authenticated `GET /api/status` -> `200` with `{ ok: true, daemonConnected: true, mode: "auto", activeProvider: "llama-cpp-local", providerCount: 29, clients: 1, visionStats }`.
3. **Complete Workspace Pre-`npm ci` Layer (`docker/Dockerfile`):**
   - Added `COPY --chown=libredive:libredive` for `packages/cli/package.json`, `packages/benchmark/package.json`, `packages/browser-bridge/package.json`, and `apps/chrome-extension/package.json` before `RUN npm ci`.
   - Static audit: `COPY checked: 21`, `missing: []`, `uncopied_ws: []` (13/13 workspaces covered).

### Repackaged Release Checksums (`apps/desktop/release/SHA256SUMS.txt`)
```text
92a325d4109ae05f501f23c8e8c4ba6573c1ef889782cbc3c9255dbcb552a3db  libredive-linux-x64.tar.gz
1ecf98fd158abad5d3a823b597024c03ac658bd28dbe029614a9cbdc7e0ba3e5  linux-unpacked/libredive
3a5f9e533369b8c80a9275bd9d722004e61724d306a1d1c87d2923233000b5a9  linux-unpacked/resources/app.asar
c7fa7e552cc31ad7ed96e89e651cdf85e81d8d6d1196e41e8693d5a578cc93fe  linux-unpacked/resources/daemon/cli.js
```

### Live Standalone Smoke Proof of Repackaged Tarball (`Xvfb :100`, isolated `/tmp/libredive-standalone-verify`)
```text
Ready in 1500ms (Electron PID=370522)
PS_LINE:  370617  370522 /tmp/libredive-standalone-verify/linux-unpacked/libredive /tmp/libredive-standalone-verify/linux-unpacked/resources/daemon/cli.js
CMDLINE: /tmp/libredive-standalone-verify/linux-unpacked/libredive /tmp/libredive-standalone-verify/linux-unpacked/resources/daemon/cli.js
PASS: ZERO token and ZERO --auth-token in ps aux / /proc/370617/cmdline
ENV_HAS_RUN_AS_NODE=1 ENV_HAS_MATCHING_TOKEN=1
mode=600 owner=antigravity:antigravity size=65 path=/home/antigravity/.libredive/daemon-token
LISTEN 0      0          127.0.0.1:43120      0.0.0.0:*    users:(("libredive",pid=370617,fd=33))
[unauth GET /api/status -> 401]: {"ok":false,"error":"Unauthorized: missing or invalid daemon auth token"} [HTTP 401]
[auth GET /api/status -> 200]: {"ok":true,"daemonConnected":true,"version":"0.1.0","mode":"auto","hudState":"expanded-idle","activeProvider":"llama-cpp-local","providerCount":29,"clients":1,"platform":"linux","port":43120,...} [HTTP 200]
[auth GET /api/providers -> 200 & 29]: HTTP_CODE=200 count=29
[unauth POST /api/settings -> 401]: {"ok":false,"error":"Unauthorized: missing or invalid daemon auth token"} [HTTP 401]
(0 uncaught JS/renderer errors)
```
- Post-test cleanup confirmed `/tmp/libredive-standalone-verify` removed and `0` leftover `Xvfb :100` / Electron / daemon processes (`Xvfb :99` and `:43195` untouched).

---

## 7. Wave 22 Final Portable Tarball & Live Docker Smoke Re-Verification (Commit `e3618e4`+)

Repackaged `apps/desktop/release/` bundling Wave 21's freshly rebuilt `packages/core/dist/cli.js` (incorporating Anthropic strict role alternation coalescing, NDJSON streaming, explicit AWS SigV4 preservation/redaction, Wave 20 `STARTER_ROUTINE_TEMPLATES`, and flat top-level 2B `guide_highlight`/`guide_callout` tools) plus Wave 19A/20D Electron desktop parity (`Auto-Discover` + `Starter Library (6)`), and ran a fresh live Docker build + full container smoke test.

### A. Final Portable Release Checksums (`apps/desktop/release/SHA256SUMS.txt` — 4/4 `OK`)
```text
e73c7cb79ff972e70f5821a00b3d128cd0150ebf9dda28ca47698ee17fb44c3d  libredive-linux-x64.tar.gz
1ecf98fd158abad5d3a823b597024c03ac658bd28dbe029614a9cbdc7e0ba3e5  linux-unpacked/libredive
9f22d7db0f5d1e4d10a343bae1d058ae53f47b4e1f205b78a764528742f2103e  linux-unpacked/resources/app.asar
11d9efa80fcd8bf643096cc308e08fc97f719406ea13bff880dd65b77e1fc063  linux-unpacked/resources/daemon/cli.js
```
- Verified byte-for-byte SHA-256 identity between `packages/core/dist/cli.js` and `apps/desktop/release/linux-unpacked/resources/daemon/cli.js` (`11d9efa80fcd8bf643096cc308e08fc97f719406ea13bff880dd65b77e1fc063`).

### B. Fresh Live Docker Build & Container Smoke Test (`docker/Dockerfile` -> `libredive-verify:wave22`)
```bash
docker build --progress=plain -f docker/Dockerfile -t libredive-verify:wave22 .
docker run -d --rm --name libredive-smoke-wave22 \
  -e "OPENAI_API_KEY=sk-canary-docker-wave22-never-leak-885522" \
  -p 127.0.0.1:14320:43120 -p 127.0.0.1:14173:4173 -p 127.0.0.1:16080:6080 \
  libredive-verify:wave22
```

#### Observed Live Container Output
```text
All 3 HTTP services ready in 1500ms
uid=1001(libredive) gid=1001(libredive) groups=1001(libredive)
name of display:    :100
  dimensions:    1280x800 pixels (325x203 millimeters)
mode=600 owner=libredive:libredive size=65 path=/home/libredive/.libredive/daemon-token
token_len=64
[unauth GET /health -> 200]: {"ok":true,"authRequired":true} [HTTP 200]
[unauth GET /api/status -> 401]: HTTP 401
[unauth GET /api/providers/discover -> 401]: HTTP 401
[unauth GET /api/routines/templates -> 401]: HTTP 401
[unauth POST /api/settings -> 401]: HTTP 401
[auth GET /api/status]: {"ok":true,"daemonConnected":true,"providerCount":29,"mode":"auto","platform":"linux"}
[auth GET /api/providers]: HTTP 200 count=29
[auth GET /api/providers/discover]: {"ok":true,"localCount":11,"configuredCloudCount":1,"recommended":"byok-frontier-hybrid"}
PASS: zero canary key bytes leaked in /api/providers/discover
[auth GET /api/routines/templates]: HTTP 200 count=6 ids=["morning-inbox-triage","photo-color-balance","budget-outlier-audit","screenshot-to-markdown","safe-tab-declutter","local-lfm3-health"]
[auth POST /api/routines/install-template]: first=HTTP 201 ({"ok":true,"alreadyInstalled":false}), repeat=HTTP 200 ({"ok":true,"alreadyInstalled":true})
[Web Sandbox :14173/]: HTTP 200 <title>LibreDive — Interactive Desktop Simulator & Frame Fidelity Studio</title>
[noVNC :16080/vnc.html]: HTTP 200 <title>noVNC</title>
```

### C. Cleanup & Zero-Leftover Proof
- Stopped & auto-removed `libredive-smoke-wave22`; untagged `libredive-verify:wave22` (`Deleted: sha256:21409327...`).
- `docker ps -a`: empty (`0` running/stopped containers).
- Host `ps aux`: `0` leftover `Xvfb :100` / standalone / daemon processes (`Xvfb :99` untouched).

