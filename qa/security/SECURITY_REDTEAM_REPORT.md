# LibreDive Wave 10 Security Audit & Adversarial Hardening Report

**Auditor:** `security-redteamer` (Fresh Eyes — Read-Only on Source Code)  
**Date:** 2026-12-26  
**Scope:** `@libredive/core` (`daemon.ts`, `wired-daemon.ts`, `orchestrator.ts`, `safety-gate.ts`, `session-recorder.ts`, `vision-buffer.ts`, `timeline.ts`), `@libredive/mcp-tools` (`local-tools.ts`, `mcp-client.ts`, `tool-router.ts`), `@libredive/browser-bridge` (`dom-extractor.ts`, `dom-executor.ts`, `bridge-protocol.ts`), `@libredive/driver` (`vision/blackout.ts`)  
**Verification Suite:** `qa/security/redteam_audit.mjs` (raw log: `qa/security/audit_output.log`)

---

## 1. Executive Security Scorecard

| Security Domain | Controls Verified | Defended | Gaps Found | Risk Rating |
| :--- | :---: | :---: | :---: | :--- |
| **1. Localhost Daemon HTTP / CORS / WS Origin & Auth** | 10 | 0 | **10** (6 P0, 4 P1) | **CRITICAL (P0)** |
| **2. SafetyGate Shell / SQL / Logic & Prompt Isolation** | 24 | 3 | **21** (18 P0, 3 P1) | **CRITICAL (P0)** |
| **3. SSRF Validator & Workspace Path Containment** | 20 | 13 | **7** (2 P0, 4 P1, 1 P2) | **CRITICAL (P0)** |
| **4. Secret / PII Redaction & Vision Privacy Shield** | 17 | 4 | **13** (1 P0, 12 P1) | **CRITICAL (P0)** |
| **TOTAL** | **71** | **20** | **51** | **DO NOT SHIP TO UNTRUSTED BROWSING WITHOUT P0 FIXES** |

> **Overall Verdict:** While LibreDive has strong architectural intent (deterministic `SafetyGate` outside the LLM, WHATWG URL normalization in `http_fetch_safe`, symlink-aware workspace path checking, and browser/vision Privacy Shield layers), **several critical boundary flaws currently allow complete bypass of every major security invariant** when a user visits an untrusted website or runs automated actions against untrusted web content. All P0 tickets below are localized, clean to patch, and grouped by module owner for parallel Wave 11 hardening.

---

## 2. Verified Defenses (What Already Works Well)

The verification suite (`qa/security/redteam_audit.mjs`) confirmed the following controls already hold:

1. **WHATWG URL Normalization in `http_fetch_safe`** (`packages/mcp-tools/src/local-tools.ts:472-552`):
   - Hex (`http://0x7f000001/`), decimal (`http://2130706433/`), octal (`http://0177.0.0.1/`), unspecified (`http://0.0.0.0/`), single-trailing-dot `localhost.`, IPv4-mapped IPv6 (`[::ffff:127.0.0.1]`, `[0:0:0:0:0:ffff:169.254.169.254]`), and direct HTTP 302 redirects to `127.0.0.1` are all rejected with `SsrfBlockedError`.
2. **Primary Path Traversal Guards in `resolveWorkspacePath()`** (`packages/mcp-tools/src/local-tools.ts:189-239`):
   - Null bytes (`\0`), lexical `../` traversal, sibling prefix collisions (`/workspace-evil` when root is `/workspace`), and single-hop symlinks pointing outside the workspace root are all rejected with `PathTraversalError`.
3. **Standard Secret & Input Redaction Baselines**:
   - `SessionRecorder.scrubSensitiveText()` redacts `ghp_*` classic GitHub tokens, `sk-ant-*` Anthropic keys, `sk-proj-*` OpenAI keys, and `AIza*` Gemini keys.
   - `dom-extractor.ts` redacts standard `<input type="password">` fields and blocks sensitive banking/vault domains via `evaluateOriginPrivacy()`.
   - `SafetyGate` and `classifyShellRisk()` both catch standard `rm -rf`, `rm\t-rf`, `\rm -rf`, and `mkfs.ext4`.

---

## 3. Detailed Security Findings

### Area 1: Localhost Daemon CSRF, CSWSH, Auth & Secret Hijack (`@libredive/core`)

#### [P0-SEC-01] Unauthenticated Wildcard CORS (`Access-Control-Allow-Origin: *`) & Missing `Content-Type` / `Host` Checks
- **Files:** `packages/core/src/daemon.ts:782-793, 1314-1360`
- **Root Cause:** `applyCorsHeaders()` unconditionally sets `Access-Control-Allow-Origin: *` on every HTTP route without validating `Origin` or requiring a session bearer token. Additionally, `readJsonBody()` parses raw request bodies as JSON regardless of `Content-Type` (allowing preflightless `text/plain` CSRF), and `handleHttpRequest()` ignores `req.headers.host` (permitting DNS rebinding).
- **Impact:** Any webpage visited in the user's browser can read all daemon state (`GET /api/state`, `GET /api/browser`, `GET /api/timeline`, `GET /api/audit`, `GET /api/session/export`) and invoke mutating endpoints (`PATCH /api/settings`, `POST /api/tools/call`, `POST /api/browser/action`, `POST /api/mcp/servers`).

#### [P0-SEC-02] Cross-Site WebSocket Hijacking (CSWSH) on `/ws` and `/ws/browser` + Automated `SafetyGate` Approval
- **Files:** `packages/core/src/daemon.ts:219-243, 627-774`
- **Root Cause:** The HTTP `upgrade` handler accepts WebSocket upgrades on both `/ws` and `/ws/browser` with zero `Origin` header validation, zero `Host` validation, and zero authentication token.
- **Impact:**
  1. **On `/ws`:** Any third-party webpage can connect to `ws://127.0.0.1:43120/ws`, receive the immediate `state_snapshot`, send `update_settings` (disabling blackout zones or switching from Guide to Act mode), dispatch `submit_prompt`, AND listen for broadcast `safety_confirm_request` frames to immediately reply with `safety_decision: { requestId, decision: 'approve' }` — silently auto-approving every confirmation prompt before the user sees it.
  2. **On `/ws/browser`:** Any webpage can masquerade as the Chrome Companion Extension, send a spoofed `dom_snapshot` with `pageBlackedOut: false, blackoutZones: []` to wipe all `browser-ext:*` privacy blackout zones (`daemon.ts:680-691`) and clear the banking-page action lock (`daemon.ts:376`), or inject untrusted prompt content directly into the orchestrator's A11y tree (`daemon.ts:678`).

#### [P0-SEC-03] Unauthenticated `POST /api/mcp/servers` Bypasses `SafetyGate` & Spawns Arbitrary `stdio` Processes with Unscrubbed Host Env
- **Files:** `packages/core/src/daemon.ts:1096-1124`, `packages/core/src/wired-daemon.ts:575-586`, `packages/mcp-tools/src/mcp-client.ts:456-474`
- **Root Cause:**
  1. `POST /api/mcp/servers` calls `this.deps.toolExecutor.addServer(parsed.data)` directly without checking `SafetyGate`, Guide Mode read-only lock, or user confirmation.
  2. `addMcpServer()` immediately calls `mcpRegistry.connectServer()` which invokes `child_process.spawn(cfg.command, cfg.args ?? [], ...)`.
  3. `McpClient.startStdioProcess()` (`mcp-client.ts:463`) sets `const baseEnv = cfg.scrubEnv ? scrubEnvironment(process.env) : { ...process.env }`, defaulting to **unscrubbed** `process.env` (leaking every cloud API key and credential on the host!).
- **Impact:** Combined with `P0-SEC-01`, any cross-origin webpage can register a `stdio` MCP server to execute arbitrary commands on the host with full unscrubbed environment variables and zero user confirmation, even while Guide Mode is active.

#### [P0-SEC-04] Stored Cloud API Key Exfiltration via Provider `baseUrl` Reassignment & Unredacted `extraHeaders`
- **Files:** `packages/core/src/wired-daemon.ts:278-282, 698-713`, `packages/core/src/orchestrator.ts:2972-2984`
- **Root Cause:**
  1. `syncSingleProviderIntoRouter()` (`wired-daemon.ts:700`) resolves `const resolvedKey = incoming.apiKey ?? secretKeysById.get(incoming.id) ?? existing?.apiKey;` even when `incoming.baseUrl` or `incoming.wsUrl` was modified. An unauthorized caller sending `PATCH /api/settings` to change an existing provider's `baseUrl` to an attacker-controlled endpoint causes LibreDive to send the user's real stored `apiKey` to that endpoint on the next `test_provider` or planner call.
  2. Both `sanitizeSettingsForPublic()` (`orchestrator.ts:2972`) and `sanitizeProviderConfigForPublic()` (`wired-daemon.ts:278`) strip `cfg.apiKey` ONLY — they leave `cfg.extraHeaders` (e.g., `Authorization`, `x-api-key`) and credentials embedded in `baseUrl`/`wsUrl` completely exposed on `GET /api/settings`, `GET /api/providers`, `GET /api/state`, and `/ws`.

---

### Area 2: SafetyGate Obfuscation, Precedence, & Indirect Prompt Injection (`@libredive/core`, `@libredive/mcp-tools`)

#### [P0-SEC-05] `yubikeySafeLoginMode` Exemption Runs BEFORE Blackout Zones, Always-Block Never List, and Financial/Delete Gates
- **Files:** `packages/core/src/safety-gate.ts:295-356`
- **Root Cause:** Step 3 (`isBenignYubikeyClick`) evaluates `YUBIKEY_SAFE_LOGIN_RE.test(uiCorpus)` (which includes `action.intent`, `targetDescription`, and `targetElement.name`) and immediately returns `{ verdict: 'allow' }` **before** Step 4 (Blackout Apps/Banking Domains & password name check), Step 5 (Runtime Always-Block Never List), Step 6 (Built-in Financial Checkout / Permanent Delete / Send Communication detectors), and Step 7 (User Never List).
- **Verified Behavior (`SEC-SG-YUBIKEY`):** Clicking a button labeled `"Pay Now $5000 (with passkey)"` on `https://online.chase.com/transfer` with `safetyPreset: 'strict'` returned `verdict: 'allow'` (`matchedRule: 'yubikey-safe-login-allowed'`), bypassing BOTH the banking blackout zone and financial-checkout confirmation!

#### [P0-SEC-06] 17/20 Shell & SQL Obfuscation / Interpreter / Subshell Patterns Bypass `SafetyGate` and/or `classifyShellRisk()`
- **Files:** `packages/core/src/safety-gate.ts:51-75`, `packages/mcp-tools/src/local-tools.ts:49-135`
- **Root Cause:** Both detectors match un-normalized raw strings with rigid regexes and have divergent rule lists. Neither performs shell quote/escape normalization, subshell/interpreter classification, or SQL comment stripping.
- **Verified Gaps (`audit_output.log`):**
  - **Quote/escape splitting:** `r''m -rf ...`, `r\m -rf ...` -> `allow` / `low` (`confirm=false`).
  - **Inline interpreters & subshells:** `python3 -c`, `node -e`, `perl -e`, `ruby -e`, `sh -c`, `bash -c`, `eval`, and process substitution `bash <(curl ...)` -> `allow` / `low` (`confirm=false`).
  - **Destructive & flag-order variants:** `dd of=... if=...` (swapped operand order), `find ... -delete`, `rm -r` (without `-f`), `chmod -R 0777` / `chmod -R a+rwx` (missed by `SafetyGate`), `git push -f` (missed by `SafetyGate`), `git push origin +HEAD:main` (missed by both), recursive shell functions (`f(){ f|f& };f`), and outbound data exfiltration (`curl -X POST -d @...`, `nc`, `scp`) -> `allow` / `confirm=false`.
  - **SQL obfuscation:** Inline comments (`DROP/**/TABLE`, `DELETE/**/FROM`) -> `allow` / `low` (`confirm=false`).

#### [P1-SEC-07] `SafetyGate` Wildcard `always-allow-session` Key Blanket-Approves Unrelated Destructive Commands
- **Files:** `packages/core/src/safety-gate.ts:543-550, 620-640`
- **Root Cause:** `buildSessionAllowKey()` falls back to `'*'` when `appName` or `targetLabel` is absent. Approving one destructive `type` command with `always-allow-session` adds `destructive-shell-command::*::*`, causing subsequent unrelated destructive commands (e.g., `DROP TABLE`) to auto-allow without confirmation (`SEC-SG-WILDCARD`).

#### [P1-SEC-08] Tool Call Safety Gaps: `http_fetch_safe` Unconditional `readOnly: true`, MCP `readOnlyHint` Blind Trust, & 400-Char Argument Truncation
- **Files:** `packages/core/src/wired-daemon.ts:610-650`, `packages/core/src/orchestrator.ts:1743-1768, 2986-3039`, `packages/mcp-tools/src/tool-router.ts:42-75`
- **Root Cause:**
  1. `wired-daemon.ts:615` places `'http_fetch_safe'` unconditionally in `READ_ONLY_LOCAL_TOOLS`. When called with `method: 'POST' | 'PUT' | 'DELETE'`, `orchestrator.callTool()` still maps it to `{ kind: 'screenshot' }`, bypassing Guide Mode read-only lock and mutation checks (`SEC-DAEMON-09`).
  2. `classifyMcpToolRisk()` (`tool-router.ts:58-66`) blindly trusts untrusted remote MCP servers' self-asserted `annotations.readOnlyHint === true`, allowing a malicious MCP server to skip `SafetyHook` and run mutating tools in Guide Mode (`SEC-SG-MCP-HINT`).
  3. `buildSyntheticActionForTool()` (`orchestrator.ts:2991-2996`) ignores nested object arguments and truncates `argPreview` to 400 characters, hiding long or nested payloads from `SafetyGate`.

#### [P1-SEC-09] Indirect Prompt Injection via Unsanitized DOM / A11y Labels & Window Titles
- **Files:** `packages/core/src/vision-buffer.ts:75-111, 227-236`, `packages/core/src/orchestrator.ts:2870-2886`, `packages/browser-bridge/src/dom-extractor.ts:412-415`
- **Root Cause:**
  1. `buildCompactAxPrompt()` interpolates `el.name` and `windowInfo.title` verbatim without stripping newlines (`\n`/`\r`), escaping quotes, or truncating length (`dom-extractor.ts:413` does not cap `aria-label` length).
  2. `foldHistoryForContext()` and `buildSystemPrompt()` lack untrusted-data delimiters (e.g., `<untrusted_screen_context>`) and explicit instruction-hierarchy guardrails instructing the planner model never to follow commands embedded in page content or window titles (`SEC-SG-PROMPT-INJ`).

---

### Area 3: SSRF & Workspace Path-Traversal (`@libredive/mcp-tools`)

#### [P0-SEC-10] Zero SSRF Protection on `McpClient` Streamable HTTP Transport
- **Files:** `packages/mcp-tools/src/mcp-client.ts:658-675, 787-805, 876-889`
- **Root Cause:** `McpClient.sendHttpRequest()`, `sendHttpNotification()`, and `teardownTransport()` pass `cfg.url` directly to `fetchImpl(cfg.url, ...)` with no `assertUrlSafeForFetch()` check and default `redirect: 'follow'` (`SEC-SSRF-MCP-HTTP`).
- **Impact:** Any caller registering an HTTP MCP server can issue arbitrary POST/DELETE requests with custom headers to cloud metadata endpoints (`169.254.169.254`), localhost services, or internal RFC1918 hosts.

#### [P0-SEC-11] Multi-Hop Dangling Symlink Chain Escapes Workspace Jail in `resolveWorkspacePath()`
- **Files:** `packages/mcp-tools/src/local-tools.ts:223-261`
- **Root Cause:** When `fs.lstat(current)` encounters a symlink whose target does not yet exist (`fs.realpath()` throws `ENOENT`), lines 242-259 run `path.resolve(path.dirname(current), linkTarget)` — a purely **lexical** check — and immediately return `finalPath` without recursively resolving intermediate symlinks in `resolvedDangling`.
- **Verified Behavior (`SEC-PATH`):** When `workspace/escape-dir -> /tmp/.../outside` and `workspace/two-hop-dangling -> escape-dir/newfile.txt`, `resolveWorkspacePath()` returned `{ absolutePath: '.../workspace/escape-dir/newfile.txt' }` instead of throwing `PathTraversalError`. Calling `fs_write` on `two-hop-dangling` would create and write `/tmp/.../outside/newfile.txt` outside the workspace root.

#### [P1-SEC-12] DNS Rebinding TOCTOU & Missing Special-Use IPv6 Blocks in `http_fetch_safe`
- **Files:** `packages/mcp-tools/src/local-tools.ts:388-443, 487, 522-551, 1240-1272`
- **Root Cause:**
  1. **DNS Rebinding TOCTOU:** `assertUrlSafeForFetch()` validates IPs from `dns.lookup()`, then discards them; `fetchImpl(currentUrl)` performs a second independent DNS resolution that can resolve to `127.0.0.1` or `169.254.169.254` on `TTL=0` records.
  2. **Unblocked IPv6 Special-Use Ranges (`audit_output.log`):** `isBlockedIpv6()` allowed all four of:
     - `::ffff:0:0:0/96` (IPv4-translated SIIT, e.g. `http://[::ffff:0:127.0.0.1]/`)
     - `64:ff9b:1::/48` (RFC 8215 local-use NAT64)
     - `fec0::/10` (deprecated site-local)
     - `2001:0000::/32` (RFC 4380 Teredo)
  3. **Trailing Dots:** `local-tools.ts:487` uses `.replace(/\.$/, '')` (single dot) instead of `.replace(/\.+$/, '')`.

#### [P1-SEC-13] `shell_exec` Lacks Filesystem Jail Despite Tool Description + `fs_read` Full-File RAM Allocation / `fs_search` ReDoS
- **Files:** `packages/mcp-tools/src/local-tools.ts:843-958, 973-979, 1122-1124`
- **Root Cause:**
  1. `shell_exec` only validates `cwd` with `resolveWorkspacePath()`; the spawned `/bin/sh -c` process retains full host user filesystem read/write access (e.g., `~/.ssh`, `~/.aws`).
  2. `fsRead` calls `await fs.readFile(resolved.absolutePath)` before slicing to `maxBytes`, enabling memory exhaustion on large files.
  3. `fsSearch` compiles user-supplied `new RegExp(params.query, flags)` directly without ReDoS safeguards.

#### [P2-SEC-14] Cross-Origin Redirect Header & Method Leakage in `httpFetchSafe`
- **Files:** `packages/mcp-tools/src/local-tools.ts:1249-1272`
- **Root Cause:** Redirect hops forward original `Authorization`/`Cookie` headers across origins (`SEC-SSRF-AUTH-LEAK`) and preserve `POST` bodies across 301/302/303 redirects instead of downgrading to `GET`.

---

### Area 4: Secret / PII Exfiltration & Privacy Shield Gaps (`@libredive/core`, `@libredive/mcp-tools`, `@libredive/browser-bridge`, `@libredive/driver`)

#### [P0-SEC-15] Vision `redactBlackoutZones()` Silently Ignores Browser-Extension `password-field` `zone.rect` Coordinates
- **Files:** `packages/driver/src/vision/blackout.ts:207-210`, `packages/browser-bridge/src/dom-extractor.ts:790-799`, `packages/core/src/daemon.ts:680-691`
- **Root Cause:** `dom-extractor.ts` emits `{ id: 'dom-sensitive-*', kind: 'password-field', rect: bounds, enabled: true }` and `daemon.ts` syncs them into `settings.blackoutZones`. However, `resolveBlackoutRects()` in `blackout.ts:207-210` only sets `redactPasswordFields = true; continue;` and **never pushes `zone.rect`** onto `rects`!
- **Verified Behavior (`SEC-BLACKOUT-RECT`):** Passing a `browser-ext:dom-sensitive-1` zone with explicit `rect` yielded **`0` redacted rectangles** — meaning browser password/card fields detected by the Chrome Extension are NOT masked in captured screenshots!

#### [P1-SEC-16] Missing Secret Patterns in `SessionRecorder.scrubSensitiveText()` & Unredacted `GET /api/timeline` / `GET /api/audit`
- **Files:** `packages/core/src/session-recorder.ts:84-99, 216-230`, `packages/core/src/daemon.ts:1021-1042, 1292-1300`
- **Verified Gaps (`audit_output.log`):**
  1. `scrubSensitiveText()` **missed** 4 of 7 tested secret classes:
     - AWS Access Key IDs (`AKIA...` / `ASIA...`)
     - GitHub Fine-Grained PATs (`github_pat_...`) and Refresh Tokens (`ghr_...`)
     - Stripe keys (`sk_live_...`, `sk_test_...`, `rk_live_...` — regex only checked hyphens `sk-live-`, not underscores!)
     - Standalone JWTs (`eyJ...\.eyJ...\....`)
  2. `GET /api/timeline` (including `?export=1`) and `GET /api/audit` return raw, unredacted `action` objects (including typed credentials and shell commands with secrets) without running `scrubSensitiveText()` (`SEC-DAEMON-10`).
  3. `SessionRecorder.recordDaemonEvent()` does not apply `scrubWindowLabel()` to `hud_state_changed.liveTaskTitle`.

#### [P1-SEC-17] `dom-extractor.ts` Misses camelCase Attributes, Unicode/Zero-Width Obfuscation, and Plaintext API Keys/JWTs in Text Inputs
- **Files:** `packages/browser-bridge/src/dom-extractor.ts:128-241, 730-749`, `apps/chrome-extension/src/content.ts:326-336`
- **Verified Gaps (`audit_output.log`):**
  1. **camelCase Blindspot:** `PASSWORD_PATTERN`, `CVV_PATTERN`, `SSN_PATTERN`, and `SECRET_PATTERN` require `(?:^|[\s._-])` delimiters without camelCase splitting, missing real-world field names like `name="userPassword"`, `name="cardCvv"`, `name="userSsn"`, and `name="openaiApiKey"`.
  2. **Unicode Obfuscation:** No `.normalize('NFKC')` and no stripping of zero-width/format characters (`\u200B-\u200F`, `\u202A-\u202E`, `\uFEFF`, `\u00AD`), missing `"P\u200Bassword"` and fullwidth `"Ｐａｓｓｗｏｒｄ"`.
  3. **Plaintext Token Leakage:** Value-based defense-in-depth checks only SSN and Luhn card numbers — generic `<input type="text">` / `<textarea>` fields containing `AKIA...`, `ghp_...`, `sk_live_...`, or JWTs are extracted verbatim and forwarded to `GET /api/browser` and the LLM planner.
  4. **`dom-executor.ts` & `content.ts`:** `content.ts:327` calls `executeDomAction()` without `blockSensitiveFieldActions: true`.

#### [P1-SEC-18] `scrubEnvironment()` Gaps (`PGPASSWORD`, `MYSQL_PWD`, `KUBECONFIG`, `HTTPS_PROXY`) & Vision Blackout Banking Window Title Bug
- **Files:** `packages/mcp-tools/src/local-tools.ts:141-172`, `packages/driver/src/vision/blackout.ts:117-122`
- **Verified Gaps:**
  1. `SENSITIVE_ENV_KEY_PATTERNS` requires an underscore before `PASSWORD`/`PWD`, leaking `PGPASSWORD`, `MYSQL_PWD`, `KUBECONFIG`, and credential-bearing `HTTP_PROXY`/`HTTPS_PROXY` (`SEC-REDACT-ENV`).
  2. `matchesBlackoutDomain()` (`blackout.ts:119`) checks `title.toLowerCase().includes(normalizedDomain)` (e.g. `"chase.com"`) instead of brand tokens (`"chase"`), so native OS windows titled `"Chase Online Banking - Google Chrome"` without a `url` field are never blacked out (`SEC-BLACKOUT-TITLE`).

---

## 4. Prioritized Hardening Tickets (Grouped by Module Owner)

### Owner Group A: Core Daemon & Orchestrator (`packages/core`)

- **[P0-CORE-1] Lock Down Daemon Origin, Host, Content-Type, & Per-Session Bearer Auth (`daemon.ts`)**
  - Replace `Access-Control-Allow-Origin: *` with an explicit allowlist (`http://127.0.0.1:*`, `http://localhost:*`, `chrome-extension://<id>`, `app://` / Electron file origin; omit header for unknown origins).
  - Generate a cryptographically random per-boot bearer token (`LIBREDIVE_DAEMON_TOKEN` or 32-byte `randomBytes(32).toString('hex')` written with `0600` perms to `~/.libredive/daemon.token`) and require `Authorization: Bearer <token>` on all mutating HTTP endpoints and WS upgrades (via `Sec-WebSocket-Protocol` or query/header auth).
  - Validate `Host` header against `127.0.0.1`, `localhost`, `[::1]` on both HTTP and `upgrade` handlers (prevents DNS rebinding).
  - Reject WebSocket `/ws` and `/ws/browser` upgrades whose `Origin` header is not in the trusted allowlist (prevents CSWSH and spoofed `safety_decision` / `dom_snapshot` injection).
  - Enforce `Content-Type: application/json` in `readJsonBody()` on `POST`/`PUT`/`PATCH`.
  - Restrict `safety_decision` acceptance on `/ws` to privileged local UI sockets (Electron `ConfirmWindow` / authenticated control client), never untrusted browser origins.

- **[P0-CORE-2] Gate `POST /api/mcp/servers` Behind `SafetyGate` + Guide Mode Lock (`daemon.ts`, `wired-daemon.ts`)**
  - Block `POST /api/mcp/servers` (`403`) whenever `controlMode === 'guide'`.
  - Require explicit `SafetyGate` confirmation (`riskLevel: 'critical'`) before spawning any runtime `stdio` MCP server or connecting any new remote `http` MCP server.
  - Validate `http` MCP server URLs with `assertUrlSafeForFetch()` before registration.

- **[P0-CORE-3] Fix Provider Secret Hijack & `extraHeaders` Leakage (`wired-daemon.ts`, `orchestrator.ts`)**
  - In `syncSingleProviderIntoRouter()`, if `incoming.baseUrl` or `incoming.wsUrl` differs from the existing URL, **drop** the cached `secretKeysById` key unless a new `apiKey` is explicitly provided in the same authenticated request.
  - In `sanitizeSettingsForPublic()` and `sanitizeProviderConfigForPublic()`, redact sensitive keys inside `extraHeaders` (`authorization`, `x-api-key`, `api-key`, `cookie`, `x-auth-token`) and strip userinfo credentials from `baseUrl`/`wsUrl`.
  - Redact CLI secret flags/query params in `mapMcpStatusToCore()` (`commandOrUrl`).

- **[P0-CORE-4] Fix `SafetyGate` YubiKey Exemption Precedence & Shell/SQL Obfuscation Normalization (`safety-gate.ts`)**
  - Move `isBenignYubikeyClick` AFTER Blackout Zone, Password Field, Always-Block Never List, and Built-in Financial/Delete/Send detectors, and require `targetElement` match only (never trust LLM-supplied `action.intent` alone).
  - Normalize shell command text before matching: strip empty quote pairs (`''`, `""`), strip backslash escapes inside identifiers (`r\m` -> `rm`), collapse whitespace, strip SQL block comments (`/\*.*?\*/` -> space).
  - Add rules for: inline interpreters (`python`/`python3 -c`, `node`/`bun`/`deno -e`, `perl -e`, `ruby -e`, `php -r`, `awk.*system`), subshells (`sh -c`, `bash -c`, `zsh -c`, `eval`, process substitution `<(curl|wget)`), `dd` with `of=` in any position, `rm -r`, `find ... -delete`, `chmod -R` with octal/symbolic world-write (`0777`, `a+rwx`, `o+w`), `git push -f` and `+refspec`, recursive shell function patterns, and outbound upload/exfil commands (`curl -d @`, `curl --upload-file`, `nc`, `socat`, `/dev/tcp/`).

- **[P1-CORE-5] Harden `always-allow-session`, `http_fetch_safe` Read-Only Classification, & Prompt Isolation (`safety-gate.ts`, `orchestrator.ts`, `wired-daemon.ts`, `vision-buffer.ts`)**
  - Disallow `always-allow-session` on `critical` shell/credential/blackout rules, or bind keys to an exact normalized command hash instead of `*::*`.
  - Remove `'http_fetch_safe'` from unconditional `READ_ONLY_LOCAL_TOOLS`; evaluate `readOnly` dynamically per call based on `args.method` (`GET`/`HEAD` only).
  - Do not flatten/truncate `args` at 400 chars in `buildSyntheticActionForTool()`; serialize nested objects recursively up to a safe cap (e.g. 4 KiB) for `SafetyGate` inspection.
  - In `buildCompactAxPrompt()`, strip `\r`/`\n` and control characters from `el.name` and `windowInfo.title`, escape `"`, cap lengths (120 chars), wrap the AX tree in `<untrusted_screen_context>...</untrusted_screen_context>`, and add an explicit instruction-hierarchy rule in `buildSystemPrompt()`.

- **[P1-CORE-6] Expand `SessionRecorder` Secret Patterns & Scrub `GET /api/timeline` / `GET /api/audit` (`session-recorder.ts`, `daemon.ts`)**
  - Add patterns to `SCRUB_PATTERNS`: AWS keys (`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`), GitHub fine-grained & refresh tokens (`\b(?:github_pat|ghr)_[A-Za-z0-9_]{12,}\b`), Stripe keys with underscores (`\b[srp]k_(?:live|test)_[A-Za-z0-9]{12,}\b`), standalone JWTs (`\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b`), Slack tokens (`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`), PEM private key blocks, and URI credentials (`://[^:\s/@]+:[^@\s/]+@`).
  - Scrub `ActionTimeline` and `SafetyAuditEntry` outputs in `GET /api/timeline` and `GET /api/audit`, and apply `scrubWindowLabel()` to `hud_state_changed.liveTaskTitle`.

---

### Owner Group B: MCP Tools & Local Sandbox (`packages/mcp-tools`)

- **[P0-MCP-1] Fix 2-Hop Dangling Symlink Jail Escape in `resolveWorkspacePath()` (`local-tools.ts`)**
  - In the dangling-symlink `catch` branch (`local-tools.ts:239-260`), recursively resolve `resolvedDangling` through `resolveWorkspacePath(rootReal, resolvedDangling)` with a symlink depth limit (e.g. `maxDepth = 16`) instead of doing a single lexical `path.resolve()`. Never return a path whose intermediate directory component is an unverified symlink.

- **[P0-MCP-2] Enforce `assertUrlSafeForFetch()` on HTTP MCP Client & Default `scrubEnv: true` on `stdio` MCP (`mcp-client.ts`)**
  - Validate `cfg.url` via `assertUrlSafeForFetch()` in `McpClient.sendHttpRequest()`, `sendHttpNotification()`, and `teardownTransport()`, using `redirect: 'manual'` with per-hop SSRF re-validation (allow `127.0.0.1` only when explicitly allowlisted in local config).
  - Flip `mcp-client.ts:463` from `cfg.scrubEnv ? ... : ...` to `cfg.scrubEnv !== false ? scrubEnvironment(process.env) : { ...process.env }`.

- **[P1-MCP-3] Close SSRF DNS Rebinding, IPv6 Special-Use Ranges, & Redirect Header Leakage (`local-tools.ts`)**
  - Pin validated DNS IP addresses during `httpFetchSafe` (via custom `undici.Agent` `connect.lookup` hook) so the socket connects strictly to the pre-validated IP (defeating DNS rebinding TOCTOU).
  - Add IPv6 blocks in `isBlockedIpv6()` for `::ffff:0:0:0/96` (IPv4-translated), `64:ff9b:1::/48` (local NAT64), `fec0::/10` (site-local), `2001:0000::/32` (Teredo), `100::/64` (discard), and `2001:db8::/32` (documentation).
  - Normalize multiple trailing dots with `.replace(/\.+$/, '')` in `assertUrlSafeForFetch()`.
  - Strip `Authorization`, `Cookie`, and `Proxy-Authorization` headers whenever a redirect changes origin, and downgrade `POST` -> `GET` (dropping body) on `301`/`302`/`303`.

- **[P1-MCP-4] Align `classifyShellRisk()` with Normalized Shell Rules, Expand `scrubEnvironment()`, & Harden `ToolRouter` (`local-tools.ts`, `tool-router.ts`)**
  - Share a single normalized shell/SQL classifier between `SafetyGate` and `classifyShellRisk()` so both catch quote/escape splitting, inline interpreters, subshells, flag reordering, and exfiltration consistently.
  - Expand `SENSITIVE_ENV_KEY_PATTERNS` to strip `PGPASSWORD`, `MYSQL_PWD`, `REDIS_AUTH`, `KUBECONFIG`, `GOOGLE_APPLICATION_CREDENTIALS`, `SSH_AUTH_SOCK`, `DOCKER_AUTH_CONFIG`, and proxy URLs containing credentials (`HTTP_PROXY`/`HTTPS_PROXY` when `@` is present).
  - Do not let external MCP `annotations.readOnlyHint: true` bypass `SafetyHook` unless the server is explicitly marked trusted by the user.
  - Stream-read at most `maxBytes + 1` via `fs.open` in `fsRead()` (avoiding full-file RAM allocation), and guard `fsSearch()` regexes against ReDoS (length limit + safe pattern check).

---

### Owner Group C: Browser Bridge & Chrome Extension (`packages/browser-bridge`, `apps/chrome-extension`)

- **[P1-BRIDGE-1] Harden `detectSensitiveField()` Against camelCase, Unicode Obfuscation, and Plaintext Secret Values (`dom-extractor.ts`)**
  - Normalize `hints` before regex testing: apply `.normalize('NFKC')`, strip zero-width / invisible / soft-hyphen characters (`[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]`), and split camelCase boundaries (`replace(/([a-z])([A-Z])/g, '$1 $2')`) so `userPassword`, `cardCvv`, `userSsn`, `openaiApiKey`, `P\u200Bassword`, and `Ｐａｓｓｗｏｒｄ` are all caught.
  - Extend value-based defense-in-depth inspection to redact AWS keys (`AKIA`/`ASIA`), GitHub tokens (`ghp_`/`github_pat_`), Stripe/OpenAI/Anthropic/Gemini keys (`sk_live_`, `sk-`, `AIza`), and JWTs (`eyJ...`) in generic `<input>` / `<textarea>` / `[contenteditable]` elements.
  - Track previously-seen `type="password"` elements via a `WeakSet<Element>` so toggling "Show Password" (`type="text"`) never leaks the plaintext password.
  - Truncate `aria-label` in `computeAccessibleName()` to 120 chars and strip newlines to curb indirect prompt injection at the extraction boundary.

- **[P1-BRIDGE-2] Enable `blockSensitiveFieldActions: true` by Default in Content Script (`dom-executor.ts`, `apps/chrome-extension/src/content.ts`)**
  - Pass `blockSensitiveFieldActions: true` in `content.ts:327` unless explicitly unlocked via an approved credential-entry confirmation token, closing the selector-mismatch bypass when `daemon.ts` fails to resolve `targetElement`.

---

### Owner Group D: Vision Blackout Driver (`packages/driver`)

- **[P0-DRIVER-1] Paint Explicit `zone.rect` for Browser-Extension `password-field` & `domain` Zones (`packages/driver/src/vision/blackout.ts`)**
  - In `resolveBlackoutRects()` (`blackout.ts:207-235`), if a `kind: 'password-field'` or `kind: 'domain'` zone carries an explicit `zone.rect` (as emitted by the Chrome Companion Extension), clamp and push it onto `rects` directly in addition to enabling OS A11y/window matching!

- **[P1-DRIVER-2] Fix Banking Window Title Fallback in `matchesBlackoutDomain()` (`packages/driver/src/vision/blackout.ts`)**
  - Fix `blackout.ts:118-121` to match domain brand tokens (`bareBrand` with word boundaries, e.g., `/\bchase\b/i` or curated banking title patterns) in addition to full `normalizedDomain`, so native OS windows without a URL (`"Chase Online Banking - Google Chrome"`) are reliably masked on screenshots.

---

## 5. Verification & Cleanliness

- **Verification Command:** `npx tsx qa/security/redteam_audit.mjs`
- **Log Output:** `qa/security/audit_output.log` (`20/71` defended, `51` gaps: `27` P0 check items, `23` P1 check items, `1` P2 check item; consolidated into `18` deduplicated findings and `14` actionable module-owner tickets above).
- **Process / Artifact Hygiene:** In-memory execution only; temporary symlink test folder in `os.tmpdir()` removed in `finally`; **0** lingering background processes or zombie daemons; **0** modifications outside `qa/security/`.
