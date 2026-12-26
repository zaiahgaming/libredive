# LibreDive Master Authenticated E2E Regression Report (Wave 19)

- **Commit:** `f145ab6`
- **Timestamp:** 2026-12-26T10:45:20.706Z
- **Runner:** `node qa/e2e/run_all_e2e.mjs`
- **Auth Mode:** Per-boot explicit bearer auth (env `LIBREDIVE_AUTH_TOKEN` / `--auth-token`) enforced across ALL 6 suites (verifying **HTTP `401`** & **WS `401`** when unauthenticated and **`200`/`101`** when authenticated!)
- **Overall Verdict:** **100% PASS (6 / 6 SUITES)**
- **Totals:** `0` console errors · `0` page errors · `0` zombie processes · Total wall-clock: `128.7s`

---

## Master Suite Scorecard

| Suite | Result | Duration | Console / Page Errors | Zombies | Verified Coverage & Metrics |
| --- | :---: | :---: | :---: | :---: | --- |
| Suite 1: Interactive Web Sandbox + Live Wired Daemon + Security Matrix | **PASS** | 55.9s | 0 / 0 | 0 | Journeys 7/7, Auth 401/200 PASS, SafetyGate 14/14, KeyLeaks=0 |
| Suite 2: Real Linux Xvfb :101 Desktop + Chromium + xdotool + Electron 3-Window | **PASS** | 4.9s | 0 / 0 | 0 | 16/16 checks (1280×800 x11grab, #0A0B0E pixel blackout, xdotool DOM click, Electron 3-window + Bearer auth) |
| Suite 3: Wave 5/6 Onboarding, WCAG A11y, Timeline/Routines, Live stdio MCP & Audio | **PASS** | 33.1s | 0 / 0 | 0 | Journey H 11/11, Journey I UI 10/10, Daemon MCP/Routines/Safety 23/23, Audio barge-in 0.201ms, Closed-stdin=true |
| Suite 4: Real Chrome MV3 Extension <-> Authenticated /ws/browser + Wave 8 REST APIs | **PASS** | 8.2s | 0 / 0 | 0 | MV3 Ext <-> /ws/browser 17/17, Wave 8 APIs 14/14, 0 PII/secret leaks |
| Suite 5: 8-Client 256-Message Adversarial Stress, Fuzz & Secret-Race Soak | **PASS** | 2.2s | 0 / 0 | 0 | 15/15 checks (256 WS msgs, 3070 frames, 0 leaks, WS p50=19ms/p95=123ms, HTTP p95=133.33ms, RSS 59.55→73.87MB) |
| Suite 6: Wave 15–18 Guide Shapes, Live Auto-Discover UI, Compiled CLI & MV3 Push/Blackout | **PASS** | 24.2s | 0 / 0 | 0 | Playwright guide_spotlight+AutoDiscover 9/9, Compiled CLI+Auth 12/12 (10 local runtimes, 10/10 Arena, 0600 init), MV3 Push/Blackout 4/4, 0 leaks |

---

## Security & Auth Verification Highlights

- **Bearer Auth Enforcement (`P0-CORE-1`):** Every suite verified unauthenticated `/api/*` requests and unauthenticated `/ws` / `/ws/browser` handshakes return **HTTP `401 Unauthorized`**, while authenticated `Authorization: Bearer <token>` and `?token=<token>` requests succeed cleanly across Web Sandbox, Electron Desktop, Chrome MV3 Extension, Compiled CLI, MCP tools, and Stress Soak clients.
- **Zero Secret / PII / Token Leakage:** Verified across env-var API keys, runtime `POST /api/settings` canary keys under 25-way concurrent race storm, live `GET /api/providers/discover` & `POST /api/providers/auto-apply` UI + CLI, Chrome extension 4-field redaction (`[REDACTED]` for password, CC, CVV, SSN), banking-domain & dynamic custom blackout domains, `/proc/<pid>/cmdline` zero-token hygiene, and exported `.libredive-session.json` replay bundles.
- **Zero Zombie Processes:** Audited `ps aux` after every single suite and at final runner exit (`0` leaked Xvfb, Chromium, Electron, Vite, daemon, or stdio MCP processes).

## Machine-Readable Output
- Full aggregated JSON: `qa/e2e/master-e2e-results.json`
- Per-suite JSON & visual evidence PNGs: `qa/e2e/artifacts/`
