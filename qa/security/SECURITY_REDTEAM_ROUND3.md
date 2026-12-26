# LibreDive Wave 18 — Security Red-Team Round 3 Verification Report (Wave 15–17 Surfaces)

**Auditor:** `security-redteamer` (Read-Only on Source Code)  
**Target Commit:** `4b2e8e9` (`4b2e8e916affdff7e4c6e833b57493c89065f3af`)  
**Date:** 2026-12-26  
**Live Target:** Compiled `packages/core/dist/cli.js` daemon spawned on isolated port `127.0.0.1:43198` (`--driver=simulated --no-vision`, isolated temp `HOME`/`LIBREDIVE_HOME`, 5 canary env secrets — never touched `:43120`, `:43197`, or `:9931`) + compiled `packages/cli/dist/bin.js` + Wave 17 MV3 Chrome Extension `privacy-policy.ts`.

---

## 1. Executive Scorecard (Combined Rounds 1–3)

| Verification Suite | Target Scope | Result | Open P0 / P1 / P2 | Raw Log |
| :--- | :--- | :---: | :---: | :--- |
| **Round 1 Baseline (`redteam_audit.mjs`)** | Core daemon policy, SafetyGate, SSRF/path jail, secret redaction, blackout | **`71 / 71` PASS** | `0 / 0 / 0` | `qa/security/audit_output_r3_baseline.log` |
| **Round 2 Live/Edge (`redteam_audit_round2.mjs`)** | Ephemeral daemon HTTP/WS boundaries, symlink cycles, Show-Password, P2 closures | **`17 / 17` PASS** | `0 / 0 / 0` | `qa/security/audit_output_r3_r2reg.log` |
| **Round 3 Wave 15–17 (`redteam_audit_round3.mjs`)** | Live compiled `dist/cli.js` (`:43198`), `/proc/<pid>/cmdline`, Wave 17 routes & CLI, MV3 privacy policy | **`30 / 30` PASS** | `0 / 0 / 0` | `qa/security/audit_output_round3.log` |
| **COMBINED SECURITY TOTAL** | **Full 13-Workspace LibreDive Stack** | **`118 / 118` (100.0%)** | **`0` P0 · `0` P1 · `0` P2** | **APPROVED FOR RELEASE** |

> Plus complementary Wave 17 Track 4 fuzzing in `@libredive/mcp-tools` (`packages/mcp-tools/src/__tests__/security-fuzz.test.ts`): **303 adversarial payloads** (80 path-traversal + 98 SSRF + 52 env-scrub + 73 shell/SQL) verified passing (`32/32` test cases).

---

## 2. Round 3 Live Findings & Verification Matrix (`30 / 30` PASS)

### Section 1 — Process `/proc/<pid>/cmdline`, Token File Permissions & Log Hygiene (`3 / 3`)
- **`R3-PROC-CMDLINE` (PASS):** Inspected live `/proc/<pid>/cmdline` of `packages/core/dist/cli.js` spawned with `LIBREDIVE_AUTH_TOKEN` env — confirmed **ZERO** `--auth-token` CLI flag and **ZERO** canary secret bytes (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `LIBREDIVE_AUTH_TOKEN`) exposed in OS process lists.
- **`R3-DAEMON-LOGS` (PASS):** Startup `stdout` + `stderr` leaked `0` canary secret bytes.
- **`R3-TOKEN-PERMS` (PASS):** Persisted token file in isolated `$HOME/.libredive/daemon-token` verified at exact mode **`0600`**.

### Section 2 — `GET /api/status` (`5 / 5`)
- **`R3-STATUS-401` (PASS):** Unauthenticated request rejected with **HTTP `401`**.
- **`R3-STATUS-QUERY-401` (PASS):** HTTP query-param `?token=<valid>` rejected with **HTTP `401`** (WS-only token invariant holds).
- **`R3-STATUS-ORIGIN-403` (PASS):** Foreign `Origin: https://evil.example` rejected with **HTTP `403`** and `Access-Control-Allow-Origin: undefined`.
- **`R3-STATUS-HOST-403` (PASS):** Foreign `Host: evil.rebind.example:43198` (DNS rebinding) rejected with **HTTP `403`**.
- **`R3-STATUS-200-ZEROLEAK` (PASS):** Authenticated `Authorization: Bearer` request returned **HTTP `200`** with `0` canary secret bytes.

### Section 3 — `GET /api/providers/discover` (`4 / 4`)
- **`R3-DISCOVER-401` / `R3-DISCOVER-ORIGIN-403` / `R3-DISCOVER-HOST-403` (PASS):** Enforces `401` unauth, `403` foreign `Origin`, and `403` foreign `Host`.
- **`R3-DISCOVER-200-ZEROLEAK` (PASS):** Authenticated request returned **HTTP `200`**, detected all **4 / 4** synthetic canary cloud env keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`) as `configured: true`, and leaked **`0` canary secret bytes**.

### Section 4 — `POST /api/providers/auto-apply` (`7 / 7`)
- **`R3-AUTOAPPLY-401` / `R3-AUTOAPPLY-ORIGIN-403` / `R3-AUTOAPPLY-HOST-403` (PASS):** Enforces `401` unauth, `403` foreign `Origin`, `403` foreign `Host`.
- **`R3-AUTOAPPLY-CT-415` (PASS):** Non-JSON `Content-Type: text/plain` CSRF attempt rejected with **HTTP `415`**.
- **`R3-AUTOAPPLY-PRESET-400` (PASS):** Invalid `presetId: "nonexistent-evil-preset"` rejected cleanly with **HTTP `400`** (`RouterPresetIdSchema`).
- **`R3-AUTOAPPLY-JSON-400` (PASS):** Malformed JSON body rejected cleanly with **HTTP `400`**.
- **`R3-AUTOAPPLY-200-ZEROLEAK` (PASS):** Valid authenticated apply returned **HTTP `200`** with **`0` canary secret bytes** leaked.

### Section 5 — `POST /api/settings` Body Integrity & Size Limits (`2 / 2`)
- **`R3-SETTINGS-JSON-400` (PASS):** Malformed JSON body (`{"controlMode": broken`) returned **HTTP `400`** (no `500` crash or stack leak).
- **`R3-SETTINGS-413` (PASS):** Oversized **`> 2 MB`** JSON payload (`2.06 MB`) terminated cleanly with **HTTP `413 Payload Too Large`**.

### Section 6 — Full REST & WebSocket Zero-Leak Sweep (`4 / 4`)
- **`R3-ADVISOR-401` (PASS):** Unauthenticated `GET /api/advisor` rejected with **HTTP `401`**.
- **`R3-ALL-REST-ZEROLEAK` (PASS):** Swept all **8** authenticated REST endpoints (`/api/state`, `/api/settings`, `/api/providers`, `/api/advisor`, `/api/timeline`, `/api/audit`, `/api/session/export`, `/api/tools`) — **`0` canary secret bytes leaked**.
- **`R3-WS-ORIGIN-403` (PASS):** Compiled `dist/cli.js` WS `/ws` rejected `Origin: https://evil.example` with **HTTP `403`**.
- **`R3-WS-SNAPSHOT-ZEROLEAK` (PASS):** Authenticated WS `/ws` connected (`101`) and initial `state_snapshot` contained **`0` canary secret bytes**.

### Section 7 — Compiled CLI (`packages/cli/dist/bin.js`) Zero-Leak & Config Perms (`2 / 2`)
- **`R3-CLI-DISCOVER-ZEROLEAK` (PASS):** Live `node packages/cli/dist/bin.js providers discover --url http://127.0.0.1:43198 --json` leaked **`0` canary secret bytes** across `stdout` + `stderr`.
- **`R3-CLI-INIT-AUTO-ZEROLEAK` (PASS):** Live `node packages/cli/dist/bin.js init --auto --json` wrote starter config at mode **`0600`** with **`0` canary secret bytes** in `stdout`, `stderr`, or written config file.

### Section 8 — Wave 17 Chrome MV3 Extension Privacy Policy Controls (`3 / 3`)
- **`R3-EXT-UNSAFE-WILDCARDS` (PASS):** `normalizeCustomDomainPattern()` rejected bare/unsafe wildcards (`*`, `*.*`, `*.com`, blank, `javascript:alert(1)`, spaces).
- **`R3-EXT-PRIVILEGED-SCHEMES` (PASS):** `chrome://settings/passwords` and `file:///etc/passwd` remain hard-blocked even when Privacy Shield toggle is off.
- **`R3-EXT-CUSTOM-DOMAIN` (PASS):** URL-normalized custom domain (`https://vault.corp.internal:8443/login` → `vault.corp.internal`) deterministically blacked out matching origins.

---

## 3. Hygiene & Final Sign-Off

- **Leftover Processes:** `0` (`:43198` daemon cleanly terminated via `SIGTERM` in `finally`).
- **Leftover Temp Directories:** `0` (`/tmp/libredive-r3-sec-*` removed in `finally`).
- **Source Tree Isolation:** Zero edits outside `qa/security/`.
- **Round 3 Verdict:** **`118 / 118` Security Controls Defended (`100.0%`), `0` Open P0/P1/P2, `0` Regressions — APPROVED FOR PRODUCTION RELEASE.**
