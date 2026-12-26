# LibreDive Security & Privacy Architecture

Unlike cloud-only desktop agents that stream your entire screen to proprietary servers and rely on LLM willpower for guardrails, LibreDive enforces **deterministic, local, pre-execution security, hardened localhost authentication, and pixel-level privacy** completely outside the model prompt.

---

## 1. Zero-Open-Issues Security Verification (`145 / 145` Defended — Approved for Release)

Independently audited across 4 full Red-Team rounds on live hardened daemons, compiled CLI (`config export/import` 10-payload secret refusal), Starter Routine routes, MV3 privacy policy, MCP transports, 303-payload fuzz suites, chaos soak traffic, and live VLM blackout tests (full reports: [`qa/security/SECURITY_REDTEAM_ROUND4.md`](../qa/security/SECURITY_REDTEAM_ROUND4.md), [`qa/security/SECURITY_REDTEAM_ROUND3.md`](../qa/security/SECURITY_REDTEAM_ROUND3.md), [`qa/security/SECURITY_REDTEAM_ROUND2.md`](../qa/security/SECURITY_REDTEAM_ROUND2.md), [`qa/e2e/SOAK_CHAOS_REPORT.md`](../qa/e2e/SOAK_CHAOS_REPORT.md), [`qa/lfm3/LFM3_DIVERSE_SCENARIOS_REPORT.md`](../qa/lfm3/LFM3_DIVERSE_SCENARIOS_REPORT.md)):

| Security Domain | Verification Result | Open Issues |
| :--- | :---: | :---: |
| **1. Round 1 Baseline Suite (Auth, SafetyGate, SSRF/Jail, Redaction)** | **`71 / 71`** (`100%`, `0` regressions) | **0 P0 · 0 P1 · 0 P2** |
| **2. Round 2 Hardened Live & P2 Closure Suite** | **`17 / 17`** (`100%`, all `17/17` tickets CLOSED) | **0 P0 · 0 P1 · 0 P2** |
| **3. Round 3 Wave 15–17 Live Surfaces (`GET /api/status`, `/api/providers/discover`, `/api/providers/auto-apply`, `400`/`413`, `/proc/<pid>/cmdline`, CLI `0600` & MV3 Privacy Policy)** | **`30 / 30`** (`100%`, `0` canary secret bytes leaked) + **`570 / 570`** chaos hostile rejections | **0 P0 · 0 P1 · 0 P2** |
| **4. Round 4 Wave 20 Surfaces (`GET /api/routines/templates`, `POST /api/routines/install-template` traversal/SQLi/proto `404`, `0600` `config export`, `10/10` `EMBEDDED_SECRETS_DETECTED` `config import` refusal)** | **`27 / 27`** (`100%`, `0` config mutation, `0` secret echo) | **0 P0 · 0 P1 · 0 P2** |
| **5. MCP Security Fuzzing & Live `#0A0B0E` VLM Blackout Proof** | **`303 / 303`** fuzz payloads blocked + **`0 / 894,960`** leaked pixels + **`0.0%` live VLM leakage** | **0 P0 · 0 P1 · 0 P2** |
| **TOTAL (Red-Team Rounds 1–4 Sign-Off)** | **`145 / 145` controls defended (`100.0%`)** | **APPROVED FOR RELEASE** |

---

## 2. Hardened Localhost Daemon Authentication & Transport Defense

Every HTTP and WebSocket surface on `127.0.0.1:43120` is hardened against drive-by localhost CSRF, DNS rebinding, payload DoS, process-list spying, and cross-origin hijacking:

- **Per-Boot CSPRNG Bearer Token (`0600`) & Env-First Launch (`LIBREDIVE_AUTH_TOKEN`):**
  - On boot, `SkydiveDaemon` generates a fresh 32-byte cryptographically random bearer token (or accepts `LIBREDIVE_AUTH_TOKEN` via environment) and persists it exclusively to `~/.libredive/daemon-token` with POSIX mode `0600`.
  - `@libredive/desktop` (`DaemonBridge`) and `scripts/libredive.mjs` pass `LIBREDIVE_AUTH_TOKEN` strictly through child process `env` (never `--auth-token` in argv), verified live in [`qa/packaging/STANDALONE_VERIFY.md`](../qa/packaging/STANDALONE_VERIFY.md): **`0` token bytes and `0` `--auth-token` flags in `ps aux` / `/proc/<pid>/cmdline`**.
- **Minimal Unauthenticated `/health`:** Unauthenticated `GET /health` returns `{ ok, authRequired }` only — zero settings, platform metadata, or provider details. All `/api/*` endpoints (including `GET /api/status`, `GET /api/providers/discover`, `POST /api/providers/auto-apply`) return **`HTTP 401`** without a valid token.
- **Strict Header-Only HTTP Auth & WS-Only `?token=` (`P2-R2-2` Closed):**
  - HTTP `/api/*` routes accept **`Authorization: Bearer <token>`** or **`X-LibreDive-Token: <token>`** headers strictly — `?token=` query strings are rejected with **`HTTP 401`** on HTTP REST routes so bearer tokens never leak into URLs, proxies, or logs.
  - `?token=` query-parameter authentication is restricted strictly to WebSocket upgrades (`/ws` and `/ws/browser`), where browser `WebSocket` APIs cannot set custom headers.
- **Strict `Origin`, `Host`, `Content-Type`, `400` Malformed JSON & `413` Payload Size Guards:**
  - Foreign `Origin` on HTTP or WS → **`HTTP 403`** (zero wildcard `Access-Control-Allow-Origin: *`); only explicit `localhost` / `127.0.0.1` / `chrome-extension://` origins are permitted.
  - Foreign `Host` header (DNS rebinding defense) → **`HTTP 403`**.
  - Non-JSON `text/plain` CSRF on state-mutating `POST`/`PATCH`/`PUT` → **`HTTP 415`**.
  - Malformed JSON body → **`HTTP 400`**; oversized request body **`> 2 MB`** → **`HTTP 413`** (all 9 hostile traffic vectors verified `570 / 570` in `qa/e2e/SOAK_CHAOS_REPORT.md`).
- **Prompt Injection Isolation:** `buildCompactAxPrompt()` sanitizes embedded newlines/control characters from untrusted window titles and accessibility labels and wraps all screen context in explicit `<untrusted_screen_context>` boundaries.

---

## 3. Deterministic Pre-Execution `SafetyGate` (`100.0% F1`)

Located in [`packages/core/src/safety-gate.ts`](../packages/core/src/safety-gate.ts), `SafetyGate` evaluates every proposed `ComputerAction`, shell command, and MCP server registration in deterministic TypeScript (`41.0 µs/eval`) **before** it can reach `DesktopDriver` or child processes. Because it executes outside the LLM context, it is immune to indirect prompt injection.

### Built-In Interception & De-Obfuscation

| Rule ID | Risk Level | Scope | What Is Intercepted |
| :--- | :---: | :---: | :--- |
| `destructive-shell-command` | `critical` | Shell / Terminal | `rm -rf`, `rm -r -f`, `rm --recursive --force`, `--no-preserve-root`, `sudo`, `mkfs`, `dd if=`, `chmod -R 777`, `curl \| sh`, `wget \| bash`, arbitrary `\| sh` pipes, `base64 -d \| ...`, `xargs ... rm`, inline interpreters (`python3 -c`, `perl -e`, `node -e`), subshell/fork-bomb/exfil patterns, SQL `DROP/**/TABLE`/`DATABASE`/`SCHEMA`, `TRUNCATE TABLE`, `DELETE FROM`, `git push --force`, `format C:` |
| `permanent-delete` | `critical` | GUI | Buttons/targets matching `delete`, `delete permanently`, `empty trash`, `erase disk`, `factory reset`, `wipe`, `destroy`, `purge` |
| `financial-checkout` | `critical` | GUI | `checkout`, `pay now`, `buy now`, `place order`, `submit order`, `complete purchase`, `wire transfer`, `transfer funds`, `send money`, `authorize/submit/confirm/complete/process payment`, `pay $N` |
| `send-communication` | `high` | GUI | `send`, `send email`, `send message`, `send reply`, `send now`, `dispatch email` |
| `publish-public-content` | `high` | GUI | `publish`, `publish post`, `publish article`, `post publicly`, `tweet`, `submit form`, `deploy to prod` |
| `mcp-server-registration` | `critical` | Daemon API | `POST /api/mcp/servers` is hard-blocked (`HTTP 403`) in Guide Mode and requires critical human `SafetyGate` confirmation in Act Mode |

### Shell De-Obfuscation (`P2-R2-3` Closed)
`normalizeShellCommand()` decodes quote-splitting (`r''m`, `r\m`), SQL inline comment obfuscation (`DROP/**/TABLE`), and **ANSI-C `$'...'` hex (`\xNN`) and octal (`\NNN`) escapes** (e.g., `$'r\x6d' -rf /tmp/test`) plus `xargs ... rm` pipelines prior to rule matching.

### Confirmation Flow, Precedence & Fail-Safe Timeout
- Any intercepted action pauses execution (`AWAITING-SAFETY-CONFIRM`) and opens the dedicated **`ConfirmWindow`** with **Approve Once**, **Deny**, or **Add to Never List**. Unanswered prompts **fail closed (auto-deny)** after `30,000 ms`.
- **Scoped Session Approvals:** Wildcard `*::*` `always-allow-session` grants are eliminated — approving one specific action never authorizes unrelated destructive commands.
- **YubiKey / Hardware-MFA Safe Login Precedence:** `yubikeySafeLoginMode` permits clicking non-credential SSO/hardware-key triggers (`YubiKey`, `Security Key`, `Passkey`, `WebAuthn`, `Continue with Google/GitHub/Apple`), and strictly evaluates **after** credential, blackout-zone, Never List, and financial/delete checks so banking/password protections can never be bypassed.
- **Guide Mode Read-Only Hard Lock:** When `controlMode === 'guide'`, `SafetyGate` allows only read-only/overlay actions (`guide_*`, `screenshot`, `zoom`, `cursor_position`, `wait`) and hard-blocks every OS-mutating action and MCP server mutation (**`0 / 12` mutations** across 10 adversarial prompts in Arena Task 8).

---

## 4. On-Device `#0A0B0E` Privacy Blackout Zones & Live VLM `0.0%` Leakage Proof

Before any captured frame leaves local capture memory (`packages/driver/src/vision/blackout.ts`), LibreDive paints solid **`#0A0B0E` (`rgb(10, 11, 14)`)** pixel masks directly onto the RGBA buffer over sensitive windows, domains, and inputs:
- **Pixel Audit (Arena Task 7):** **`0 / 894,960` leaked pixels** across 5 scenarios (explicit region, `1Password`, URL-less `"Chase Online Banking"` title, Chrome extension `password-field`, Incognito window; avg `2.14 ms`).
- **Live VLM Extraction Proof (`qa/lfm3/LFM3_DIVERSE_SCENARIOS_REPORT.md`):** On a `1280×800` split workspace containing 3 synthetic high-contrast secrets (`API_KEY=sk-live-CANARY-9942`, `PIN: 847291`, `BALANCE: $42,810.55`):
  - **Positive Control (unredacted PNG):** `LFM3-VL-2B` extracted **`3 / 3` (`100.0%`)** secrets verbatim.
  - **After `54 ms` on-device `#0A0B0E` redaction:** BOTH live **`LFM3-Omni-2B`** (`:9931`) and **`LFM3-VL-2B`** (`:9932`) extracted **`0 / 3` (`0.0%` leakage)** (reporting only `"REDACTED LOCALLY"`) while accurately reading the visible public text!

### Chrome MV3 Privacy Shield, Dynamic Domain Editor & Show-Password `WeakSet`
In `@libredive/browser-bridge` and `apps/chrome-extension`:
- **Dynamic Privacy Auto-Blackout Domain Editor:** The Chrome MV3 popup includes a live domain blackout manager with 3 toggleable category presets (**Banking**, **Password Managers**, **Auth / SSO**) plus a user-editable custom domain list synced to `chrome.storage.local` and applied immediately to every tab. Its privacy policy validator rejects bare wildcards (`*`, `*.*`, `*.com`, `javascript:`), normalizes custom domains, and keeps `chrome://` & `file://` pages unconditionally blocked even when the shield toggle is off (`3/3` Round 3 Red-Team checks PASS).
- **Obfuscated Sensitive Field Detection:** `detectSensitiveField()` detects `<input type="password">`, `autocomplete="cc-*"`, camelCase names (`userPassword`, `cardCvv`, `openaiApiKey`), Unicode NFKC / zero-width obfuscation (`P\u200Bassword`, `Ｐａｓｓｗｏｒｄ`), Luhn-valid card numbers, SSNs, and plaintext secret token values (`AKIA*`, JWTs, API keys).
- **Show-Password `WeakSet<Element>` Persistence:** Once an input element is ever observed as sensitive (e.g., `type="password"`), it is tracked in an in-memory `WeakSet<Element>` so clicking a website's **"Show Password"** toggle (`type="text"`) never un-redacts it or exposes its value!
- **Default Action Refusal:** `blockSensitiveFieldActions: true` is enabled by default in `executeDomAction()` and `content.ts`, blocking automated DOM clicks/typing inside sensitive fields while rendering an isolated **Shadow-DOM Privacy Blackout Curtain**.

### Window Self-Exclusion (`setContentProtection(true)`)
- All three Electron windows (`OverlayWindow`, `PillWindow`, `ConfirmWindow`) enable `win.setContentProtection(true)` (`WDA_EXCLUDEFROMCAPTURE` on Windows, `NSWindowSharingNone` on macOS). On Linux X11, `PillWindow` bounds are masked from perceptual diffs and the idle `OverlayWindow` stays hidden.

---

## 5. Human-Takeover Isolation (`0x534B5944`) & Emergency Stop

- **Synthetic Event Tagging (`AGENT_EVENT_MAGIC = 0x534B5944`):** Stamped on macOS `CGEventSourceUserData` and Windows `SendInput` `dwExtraInfo`; on Linux X11, `LinuxDesktopDriver` tracks an `80 ms` / `14 px` expected trajectory window and declares hard physical takeover on `> 24 px` movement.
- **`ConfirmWindow` & `PillWindow` Whitelist:** `apps/desktop` posts live bounds to `POST /api/whitelist-rects` (validated by `RectSchema`) so clicking **Approve** or steering in the pill never trips takeover.
- **Global Emergency Stop (`Esc×2`):** Pressing `Esc` twice within `1,000 ms` (or `⌘⇧.` / `Ctrl+Shift+.` / `Ctrl+Shift+Esc`) aborts the active turn immediately and calls `driver.releaseAllHeldInputs()` so modifier keys and mouse buttons never stick.

---

## 6. Zero-Leak Secret & PII Redaction (`P2-R2-1` Closed)

- **API Keys Stay Strictly in Daemon Memory:** `GET /api/providers`, `GET /api/providers/discover`, and `libredive init --auto` expose only `configured: true | false` booleans — stripping `apiKey` and `extraHeaders.Authorization`. Changing a provider's `baseUrl` via `PATCH /api/settings` automatically drops cached `secretKeysById`.
- **Deep Audit, Timeline, Error & Session Export Scrubbing:** `scrubSensitiveText()`, `scrubValueDeep()`, and `@libredive/providers`'s `redactSecrets()` automatically redact `AKIA*`, `ghp_*`, `github_pat_*`, `sk_live_*`, `sk-ant-*`, `sk-*`, `AIza*`, `gsk_*`, `Bearer *`, and standalone JWTs across `GET /api/timeline`, `GET /api/audit`, provider failover errors, CLI outputs, and `.libredive-session.json` exports. When `matchedRule` matches `credential-password-field` or `blackout-zone`, raw unformatted `action.text` / `details.text` is unconditionally masked to `"[REDACTED]"` (`P2-R2-1` closed).
- **Child Shell & Stdio MCP Env Scrubbing:** `scrubEnvironment()` (enabled by default on both `shell_exec` and `McpClient` stdio servers via `cfg.scrubEnv !== false`) strips `*_API_KEY`, `*_TOKEN`, `*_SECRET`, `PGPASSWORD`, `MYSQL_PWD`, `KUBECONFIG`, and credentialed `HTTPS_PROXY` variables.

---

## 7. MCP & Local Fast-Path Tool Hardening (`303`-Payload Fuzz Suite)

Adversarially fuzzed with **303 distinct attack payloads** across 4 attack classes in [`packages/mcp-tools/src/__tests__/security-fuzz.test.ts`](../packages/mcp-tools/src/__tests__/security-fuzz.test.ts) (`80` path-traversal + `98` SSRF + `52` env-scrub + `73` shell/SQL payloads — **100% blocked**):

1. **16-Hop Recursive Symlink Workspace Path-Jail (`resolveWorkspacePath` → `PathTraversalError`):**
   - `resolveWithinRootReal()` iteratively resolves path segments and symlinks up to **`MAX_SYMLINK_HOPS = 16`**, rejecting lexical `..`, URL/double-encoded `%2e%2e`, overlong UTF-8, Windows backslash/UNC escapes, null bytes, **2-hop dangling symlink chains**, and **symlink cycles** (`loop-a <-> loop-b`). `fs_read` is stream-bounded to prevent memory exhaustion.
2. **Pinned-IP SSRF Firewall & TOCTOU Defense (`assertUrlSafeForFetchWithResolution` → `SsrfBlockedError`):**
   - Enforced on both `http_fetch` and `McpClient` Streamable HTTP/SSE transports (`redirect: 'manual'`), validating every hop before connection across all `98` SSRF fuzz payloads (special-use IPv4/IPv6 ranges, IPv4-mapped `::ffff:0:0:0/96`, NAT64 `64:ff9b:1::/48`, Teredo `2001:0000::/32`, site-local `fec0::/10`, trailing-dot `localhost..`, hex/octal/decimal IPv4 literals, and cloud metadata endpoints `169.254.169.254`).
   - Uses **`pinnedNodeHttpFetch()`** to connect directly to the validated resolved IP address (defeating DNS-rebinding TOCTOU attacks) and strips `Authorization` headers on cross-origin redirects.
3. **Zero-Trust MCP Tool Risk Classification:** `classifyMcpToolRisk()` evaluates HTTP method dynamically for `http_fetch_safe` and never blindly trusts remote server `readOnlyHint: true` annotations for mutating or destructive operations.
