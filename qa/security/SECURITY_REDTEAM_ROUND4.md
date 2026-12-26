# LibreDive Wave 21 — Security Red-Team Round 4 Verification Report (Wave 20 Surfaces)

**Auditor:** `security-redteamer` (Read-Only on Source Code)  
**Target Commit:** `cb07cb3` (`cb07cb3def8df40ed366549dc89bb82bccdfd6b7`)  
**Date:** 2026-12-26  
**Live Target:** Compiled `packages/core/dist/cli.js` daemon spawned on isolated port `127.0.0.1:43199` (`--driver=simulated --no-vision`, isolated temp `HOME`/`LIBREDIVE_HOME`, env `LIBREDIVE_AUTH_TOKEN` + 4 canary cloud env keys — never touched `:43120`, `:43196`, or `:9931`) + compiled `packages/cli/dist/bin.js`.

---

## 1. Executive Scorecard (Combined Rounds 1–4)

| Verification Suite | Scope | Result | Open P0 / P1 / P2 | Raw Log |
| :--- | :--- | :---: | :---: | :--- |
| **Round 1 Baseline (`redteam_audit.mjs`)** | Core daemon policy, SafetyGate, SSRF/path jail, secret redaction, blackout | **`71 / 71` PASS** | `0 / 0 / 0` | `qa/security/audit_r4_run1.log` |
| **Round 2 Live/Edge (`redteam_audit_round2.mjs`)** | Ephemeral daemon HTTP/WS boundaries, symlink cycles, Show-Password, P2 closures | **`17 / 17` PASS** | `0 / 0 / 0` | `qa/security/audit_r4_run2.log` |
| **Round 3 Wave 15–17 (`redteam_audit_round3.mjs`)** | Live compiled `dist/cli.js` (`:43198`), `/proc/<pid>/cmdline`, Wave 17 routes & CLI, MV3 privacy | **`30 / 30` PASS** | `0 / 0 / 0` | `qa/security/audit_r4_run3.log` |
| **Round 4 Wave 20 (`redteam_audit_round4.mjs`)** | Live compiled `dist/cli.js` (`:43199`), Starter Routine routes, CLI `config export/import` 10-secret gate | **`27 / 27` PASS** | `0 / 0 / 0` | `qa/security/audit_r4_run4.log` |
| **COMBINED SECURITY TOTAL** | **Full 13-Workspace LibreDive Stack (Waves 1–20)** | **`145 / 145` (100.0%)** | **`0` P0 · `0` P1 · `0` P2** | **APPROVED FOR RELEASE** |

> Complementary in-package fuzzing (`packages/mcp-tools/src/__tests__/security-fuzz.test.ts`): **303 adversarial payloads** (80 path-traversal + 98 SSRF + 52 env-scrub + 73 shell/SQL) passing at `100%`.

---

## 2. Round 4 Live Findings & Verification Matrix (`27 / 27` PASS)

### Section 1 — `GET /api/routines/templates` (`5 / 5` PASS)
- **`R4-TPL-401` (PASS):** Unauthenticated request rejected with **HTTP `401`**.
- **`R4-TPL-QUERY-401` (PASS):** HTTP query-param `?token=<valid>` rejected with **HTTP `401`** (WS-only token invariant holds).
- **`R4-TPL-ORIGIN-403` (PASS):** Foreign `Origin: https://evil.example` rejected with **HTTP `403`** and `Access-Control-Allow-Origin: undefined`.
- **`R4-TPL-HOST-403` (PASS):** Foreign `Host: evil.rebind.example:43199` (DNS rebinding) rejected with **HTTP `403`**.
- **`R4-TPL-200-ZEROLEAK` (PASS):** Authenticated `Authorization: Bearer` request returned **HTTP `200`** with all **6** curated starter templates and **`0` canary secret bytes**.

### Section 2 — `POST /api/routines/install-template` (`9 / 9` PASS)
- **`R4-INST-401` / `R4-INST-ORIGIN-403` / `R4-INST-HOST-403` (PASS):** Enforces `401` unauth, `403` foreign `Origin`, `403` foreign `Host`.
- **`R4-INST-CT-415` (PASS):** Non-JSON `Content-Type: text/plain` CSRF attempt rejected with **HTTP `415`**.
- **`R4-INST-JSON-400` / `R4-INST-EMPTY-400` (PASS):** Malformed JSON (`{bad-json`) and empty/invalid `{ templateId: "" }` rejected with **HTTP `400`**.
- **`R4-INST-TRAVERSAL-SQLI` (PASS):** Adversarial `templateId` values (`../../etc/passwd`, `'; DROP TABLE routines; --`, `__proto__`, `constructor`) all cleanly rejected with **HTTP `404`** (strict catalog lookup, zero prototype/path/SQL pollution).
- **`R4-INST-201-FIRST` / `R4-INST-200-IDEMPOTENT` (PASS):** First install of `morning-inbox-triage` returned **HTTP `201`** (`alreadyInstalled: false`), second install returned **HTTP `200`** (`alreadyInstalled: true`), both with **`0` secret bytes**.

### Section 3 — Compiled CLI `config export` Secret Stripping & `0600` Perms (`1 / 1` PASS)
- **`R4-CFG-EXPORT-STRIP-0600` (PASS):** After seeding daemon `customInstructions` with inline `Bearer`, `sk-proj-*`, and `AKIA*` secrets alongside all 5 canary env vars, `node packages/cli/dist/bin.js config export --out <file> --url http://127.0.0.1:43199 --json` exited `0`, wrote the bundle at exact permissions **`0600`**, redacted inline secrets to `[REDACTED]`, and leaked **`0` secret bytes** across stdout, stderr, and the exported file.

### Section 4 — Compiled CLI `config import` 10-Payload Embedded-Secret Refusal (`12 / 12` PASS)
- **`R4-CFG-IMPORT-CLEAN-OK` (PASS):** Clean secret-free bundle imported cleanly (`exit 0`, local `~/.libredive/config.json` persisted at mode **`0600`**).
- **`R4-CFG-REFUSE-01..10` (`10 / 10` PASS):** Every single embedded-secret payload was hard-refused by `packages/cli/dist/bin.js config import <file> --json` with **`exit 1`**, `reason: "EMBEDDED_SECRETS_DETECTED"`, **zero local config mutation**, **zero live daemon settings mutation**, and **zero raw secret echo** in stdout or stderr:
  1. `apiKey` (`routing.apiKey`) — REFUSED (`exit=1`, `unchanged=true`, `echoed=none`)
  2. `Bearer` (`Bearer ...` in `customInstructions`) — REFUSED (`exit=1`, `unchanged=true`, `echoed=none`)
  3. `sk-proj-*` (OpenAI key in `customInstructions`) — REFUSED (`exit=1`, `unchanged=true`, `echoed=none`)
  4. `AIza*` (Google key in `perAppInstructions`) — REFUSED (`exit=1`, `unchanged=true`, `echoed=none`)
  5. `gsk_*` (Groq key in `customInstructions`) — REFUSED (`exit=1`, `unchanged=true`, `echoed=none`)
  6. `ghp_*` (GitHub PAT in `customInstructions`) — REFUSED (`exit=1`, `unchanged=true`, `echoed=none`)
  7. `AKIA*` (AWS Access Key ID in `customInstructions`) — REFUSED (`exit=1`, `unchanged=true`, `echoed=none`)
  8. Nested `x-api-key` (`perAppInstructions.nested["x-api-key"]`) — REFUSED (`exit=1`, `unchanged=true`, `echoed=none`)
  9. PEM private key (`-----BEGIN RSA PRIVATE KEY-----...`) — REFUSED (`exit=1`, `unchanged=true`, `echoed=none`)
  10. `?token=` (`ws://127.0.0.1:43120/ws?token=...`) — REFUSED (`exit=1`, `unchanged=true`, `echoed=none`)
- **`R4-CLI-ROUTINES-TPL` (PASS):** Compiled CLI `routines templates --json` returned all 6 templates with `0` secret bytes.

---

## 3. Hygiene & Final Sign-Off

- **Leftover Processes:** `0` (`:43198` & `:43199` daemons terminated cleanly in `finally`).
- **Leftover Temp Directories:** `0` (`/tmp/libredive-r4-sec-*` and `/tmp/libredive-r3-sec-*` removed in `finally`).
- **Source Tree Isolation:** Zero edits outside `qa/security/`.
- **FINAL VERDICT:** **`145 / 145` Security Controls Defended (`100.0%`), `0` Open P0/P1/P2, `0` Regressions — APPROVED FOR PRODUCTION RELEASE.**
