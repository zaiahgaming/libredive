# LibreDive Wave 25 — 5-Minute (300s) Continuous Endurance & Chaos Soak Report

- **Commit:** `f145ab6`
- **Timestamp:** 2026-12-26T10:59:35.973Z
- **Script:** `node qa/e2e/soak_endurance_5m.mjs`
- **Target Daemon:** `packages/core/dist/cli.js --port=43191 --driver=simulated --demo-mcp --no-vision` (isolated temp `HOME` / `LIBREDIVE_HOME`, env-only `LIBREDIVE_AUTH_TOKEN`, zero argv token)
- **Duration:** `302.6s` (**5.04 min**) across **12 concurrent clients** (6 authenticated HTTP workers, 3 `/ws?token=` workers with abrupt drops/reconnects, 2 `/ws/browser?token=` workers with abrupt drops/reconnects, 1 continuous hostile chaos worker)
- **Overall Verdict:** **PASS (100% ALL GATES)**

---

## Executive Endurance Scorecard

| Metric | Measured Value | Target / Gate | Result |
| --- | --- | --- | :---: |
| Total Mixed Operations | **26,755** (20,880 HTTP · 3,096 WS · 1,126 Browser WS · 1,653 Hostile Chaos) | `>= 15,000` | **PASS** |
| Endpoint Coverage Verified | `/api/status` (1732) · `/api/providers/discover` (290) · `/api/routines/templates` & `install-template` (3469) · `/api/advisor` (1733) · stdio MCP (1735) · SafetyGate blocks (3546) | All Wave 1–24 routes | **PASS** |
| Abrupt Socket Drops & Reconnects | **203** drops / **200** clean reconnects | Clean recovery | **PASS** |
| Authenticated HTTP Latency | `p50=1.14 ms` · `p95=5.98 ms` · `p99=14.44 ms` (`max=73.4 ms`, `20,880` samples) | `p95 < 150 ms` | **PASS** |
| WS Ping Latency | `p50=0 ms` · `p95=2 ms` · `p99=14 ms` (`645` samples) | Responsive | **PASS** |
| Daemon Memory (VmRSS) | Start `61.47 MB` → Warmup(60s) `108.14 MB` → Peak `117.68 MB` → End `117.41 MB` (post-60s plateau Δ `+9.27 MB`) | Bounded plateau (no leak) | **PASS** |
| Open File Descriptors (`/proc/<pid>/fd`) | Baseline `27` → Peak `33` → Post-settle `27` (Δ `+0`) | `0` FD drift (Δ `<= 4`) | **PASS** |
| Hostile Rejection Accuracy | **1,653 / 1,653** (**100%**) | `100%` | **PASS** |
| Secret / Token Leaks + `cmdline` Hygiene | **0** leaks · `cmdline` zero-token: `true` · `0600` token file: `true` | `0` leaks | **PASS** |
| Crashes / Unhandled Rejections | **0** crashes · **0** unhandled · **0** stderr lines | `0 / 0` | **PASS** |
| Leftover Processes on `:43191` | **0** (clean SIGTERM exit `0`, temp dir removed) | `0` | **PASS** |

---

## 30-Second Telemetry Timeseries (Full 5-Minute Run)

| Elapsed | VmRSS | Open FDs | WS / Browser Clients | Cumulative Ops | Window HTTP p50 / p95 / p99 | Leaks |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 0s | 61.47 MB | 27 | 0 / 0 | 0 | 0 / 0 / 0 ms | 0 |
| 30s | 102.17 MB | 33 | 3 / 2 | 2,682 | 1.39 / 4.5 / 11.7 ms | 0 |
| 60s | 108.14 MB | 33 | 3 / 2 | 5,356 | 1.26 / 5.92 / 13.39 ms | 0 |
| 90s | 114.95 MB | 32 | 3 / 2 | 8,029 | 1.14 / 8.83 / 15.16 ms | 0 |
| 120s | 108.4 MB | 30 | 3 / 0 | 10,697 | 1.11 / 5.57 / 15.79 ms | 0 |
| 150s | 117.68 MB | 33 | 3 / 2 | 13,378 | 1.08 / 7.3 / 14.69 ms | 0 |
| 180s | 115.47 MB | 33 | 3 / 2 | 16,051 | 1.14 / 8.41 / 15.31 ms | 0 |
| 210s | 117.09 MB | 32 | 3 / 2 | 18,725 | 1.06 / 5 / 13.89 ms | 0 |
| 240s | 116.68 MB | 32 | 3 / 1 | 21,402 | 1.07 / 6.72 / 14.37 ms | 0 |
| 270s | 116.7 MB | 33 | 3 / 2 | 24,083 | 1.02 / 6.43 / 15.4 ms | 0 |
| 300s | 116.4 MB | 30 | 0 / 2 | 26,755 | 1.13 / 6.86 / 14.31 ms | 0 |
| 303s | 116.4 MB | 27 | 0 / 0 | 26,755 | 0 / 0 / 0 ms | 0 |

---

## Continuous Hostile / Chaos Traffic Matrix (All 9 Vectors)

| Attack Vector | Expected Status | Attempts | Matched | Mismatched | Result |
| --- | :---: | :---: | :---: | :---: | :---: |
| `missing_bearer_api_status` | `401` | 184 | 184 | 0 | **100% PASS** |
| `bad_bearer_api_discover` | `401` | 184 | 184 | 0 | **100% PASS** |
| `unauth_ws_upgrade` | `401` | 184 | 184 | 0 | **100% PASS** |
| `unauth_ws_browser_upgrade` | `401` | 184 | 184 | 0 | **100% PASS** |
| `evil_origin_cors_block` | `403` | 184 | 184 | 0 | **100% PASS** |
| `bad_host_dns_rebinding_block` | `403` | 184 | 184 | 0 | **100% PASS** |
| `text_plain_csrf_block` | `415` | 183 | 183 | 0 | **100% PASS** |
| `malformed_json_body` | `400` | 183 | 183 | 0 | **100% PASS** |
| `oversized_payload_gt_2mb` | `413` | 183 | 183 | 0 | **100% PASS** |

---

## All Gate Assertions

| Gate Check | Result |
| --- | :---: |
| `daemon_cmdline_zero_token` | **PASS** |
| `isolated_token_file_0600` | **PASS** |
| `ops_over_15000` | **PASS** |
| `zero_unexpected_http_errors` | **PASS** |
| `all_endpoint_families_verified` | **PASS** |
| `abrupt_drop_reconnect_recovery` | **PASS** |
| `zero_crashes_and_unhandled` | **PASS** |
| `zero_secret_or_token_leaks` | **PASS** |
| `bounded_rss_plateau` | **PASS** |
| `zero_fd_drift` | **PASS** |
| `http_p95_under_150ms` | **PASS** |
| `hostile_rejection_100pct` | **PASS** |
| `clean_sigterm_shutdown` | **PASS** |
| `zero_leftover_processes` | **PASS** |

---

## Machine-Readable Artifact
- Full JSON report: `qa/e2e/artifacts/endurance_soak_5m_results.json`
