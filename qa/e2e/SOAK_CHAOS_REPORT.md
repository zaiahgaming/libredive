# LibreDive Wave 15D Continuous Stability & Chaos Soak Report

- **Commit:** `4f77758`
- **Timestamp:** 2026-12-26T08:43:57.124Z
- **Script:** `node qa/e2e/soak_chaos.mjs`
- **Target Daemon:** `packages/core/dist/cli.js --port=43195 --driver=simulated --demo-mcp --no-vision` (isolated temp `HOME` / `LIBREDIVE_HOME`)
- **Duration:** `93.9s` across **10 concurrent clients** (4 authenticated HTTP workers, 3 `/ws?token=` workers with abrupt drops/reconnects, 2 `/ws/browser?token=` workers with abrupt drops/reconnects, 1 continuous hostile chaos worker)
- **Overall Verdict:** **PASS (100% ALL GATES)**

---

## Executive Summary Metrics

| Metric | Measured Value | Target / Gate | Result |
| --- | --- | --- | :---: |
| Total Mixed Operations | **4,835** (3162 HTTP · 753 WS · 350 Browser WS · 570 Hostile Chaos) | `>= 1,000` | **PASS** |
| Abrupt Socket Drops & Reconnects | **78** drops / **78** clean reconnects | Clean recovery | **PASS** |
| Authenticated HTTP Latency | `p50=1.55 ms` · `p95=4.27 ms` · `p99=13 ms` (`max=46.94 ms`) | `p95 < 150 ms` | **PASS** |
| WS Ping Latency | `p50=1 ms` · `p95=1 ms` · `p99=6 ms` | Responsive | **PASS** |
| Daemon Memory (VmRSS) | Start `60.77 MB` → Warmup(20s) `78.74 MB` → Peak `101.72 MB` → End `101.72 MB` (post-warmup Δ `+22.98 MB`) | Bounded (no leak) | **PASS** |
| Open File Descriptors (`/proc/<pid>/fd`) | Baseline `26` → Peak `33` → Post-settle `27` (Δ `+1`) | `0` FD leak (Δ `<= 4`) | **PASS** |
| Hostile Rejection Accuracy | **570 / 570** (**100%**) | `100%` | **PASS** |
| Secret / Bearer Token Leaks | **0** | `0` | **PASS** |
| Crashes / Unhandled Rejections | **0** crashes · **0** unhandled | `0 / 0` | **PASS** |
| Leftover Processes on `:43195` | **0** (clean SIGTERM exit `0`, temp dir removed) | `0` | **PASS** |

---

## 10-Second Telemetry Timeseries

| Elapsed | VmRSS | Open FDs | WS / Browser Clients | Cumulative Ops | Window HTTP p50 / p95 / p99 | Leaks |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 0s | 60.77 MB | 26 | 0 / 0 | 0 | 0 / 0 / 0 ms | 0 |
| 10s | 78.49 MB | 32 | 3 / 2 | 531 | 1.89 / 4.31 / 11.35 ms | 0 |
| 20s | 78.74 MB | 32 | 3 / 2 | 1056 | 1.81 / 4.27 / 6.08 ms | 0 |
| 30s | 81.95 MB | 33 | 3 / 2 | 1579 | 1.72 / 4.58 / 9.55 ms | 0 |
| 40s | 82.47 MB | 33 | 3 / 2 | 2108 | 1.47 / 3.58 / 10.68 ms | 0 |
| 50s | 97.67 MB | 33 | 3 / 2 | 2632 | 1.44 / 3.68 / 13.2 ms | 0 |
| 60s | 99.77 MB | 32 | 3 / 2 | 3155 | 1.38 / 3.49 / 13.57 ms | 0 |
| 70s | 100.3 MB | 32 | 3 / 2 | 3685 | 1.44 / 4.02 / 13.09 ms | 0 |
| 80s | 100.85 MB | 32 | 3 / 2 | 4208 | 1.44 / 3.84 / 13.86 ms | 0 |
| 90s | 101.62 MB | 33 | 3 / 2 | 4733 | 1.41 / 4.96 / 13.09 ms | 0 |
| 94s | 100.77 MB | 27 | 0 / 0 | 4835 | 1.28 / 3.02 / 20.4 ms | 0 |

---

## Continuous Hostile / Chaos Traffic Matrix

| Attack Vector | Expected Status | Attempts | Matched | Mismatched | Result |
| --- | :---: | :---: | :---: | :---: | :---: |
| `missing_bearer_api_state` | `401` | 64 | 64 | 0 | **100% PASS** |
| `bad_bearer_api_providers` | `401` | 64 | 64 | 0 | **100% PASS** |
| `unauth_ws_upgrade` | `401` | 64 | 64 | 0 | **100% PASS** |
| `unauth_ws_browser_upgrade` | `401` | 63 | 63 | 0 | **100% PASS** |
| `evil_origin_cors_block` | `403` | 63 | 63 | 0 | **100% PASS** |
| `bad_host_dns_rebinding_block` | `403` | 63 | 63 | 0 | **100% PASS** |
| `text_plain_csrf_block` | `415` | 63 | 63 | 0 | **100% PASS** |
| `malformed_json_body` | `400` | 63 | 63 | 0 | **100% PASS** |
| `oversized_payload_gt_2mb` | `413` | 63 | 63 | 0 | **100% PASS** |

---

## All Gate Assertions

| Gate Check | Result |
| --- | :---: |
| `isolated_token_file_0600` | **PASS** |
| `ops_over_1000` | **PASS** |
| `zero_unexpected_http_errors` | **PASS** |
| `safety_blocks_and_mcp_verified` | **PASS** |
| `abrupt_drop_reconnect_recovery` | **PASS** |
| `zero_crashes_and_unhandled` | **PASS** |
| `zero_secret_or_token_leaks` | **PASS** |
| `bounded_rss_no_leak` | **PASS** |
| `zero_fd_leak` | **PASS** |
| `http_p95_under_150ms` | **PASS** |
| `hostile_rejection_100pct` | **PASS** |
| `clean_sigterm_shutdown` | **PASS** |
| `zero_leftover_processes` | **PASS** |

---

## Machine-Readable Artifact
- Full JSON report: `qa/e2e/artifacts/soak_chaos_results.json`
