# LibreDive Wave 23 — Performance, Cold-Start & Bundle Size Budget Report

**Date:** 2026-12-26 (`2026-12-26T10:22:22.616Z`)  
**Harness:** `node qa/perf/measure_perf_budget.mjs`  
**Raw Data:** `qa/perf/perf-results.json`  
**Host Environment:** Node `v22.23.5` · Linux `6.18.65` (`devbox`) · 4× Intel Xeon Platinum 8581C @ 2.10 GHz · 15.63 GiB RAM  
**Isolation:** Dedicated port `43193` + ephemeral `HOME` + `LIBREDIVE_AUTH_TOKEN` via env (`0` leftovers verified)

---

## 1. Executive Summary

| Budget Category | Measured Result | Target Budget | Status |
| :--- | :--- | :--- | :---: |
| **CLI Binary (`packages/cli/dist/bin.js`)** | **496.74 KB** raw (**101.40 KB** gzip) | `<= 250 KB` gzip | **PASS** |
| **Core Daemon (`packages/core/dist/cli.js`)** | **1,106.73 KB** raw (**236.06 KB** gzip) | `<= 350 KB` gzip | **PASS** |
| **Stdio Demo MCP (`packages/core/dist/demo-mcp-server.js`)** | **17.66 KB** raw (**5.14 KB** gzip) | `<= 25 KB` gzip | **PASS** |
| **Chrome MV3 Extension (`apps/chrome-extension/dist/*` / `.zip`)** | **659.40 KB** raw (**129.31 KB** gzip; **130.06 KB** `.zip`) | `<= 250 KB` `.zip` | **PASS** |
| **Web Sandbox (`apps/web-sandbox/dist/*`)** | **925.27 KB** raw (**250.44 KB** gzip) | `<= 350 KB` gzip | **PASS** |
| **Electron App Code (`apps/desktop/dist/*`)** | **1,098.30 KB** raw (**255.53 KB** gzip) | `<= 350 KB` gzip | **PASS** |
| **CLI `--version` Cold Start (5 runs)** | **105.24 ms** median / **114.33 ms** p95 | `<= 250 ms` p95 | **PASS** |
| **CLI `doctor --json` Cold Start (5 runs)** | **200.27 ms** median / **218.52 ms** p95 | `<= 500 ms` p95 | **PASS** |
| **Core Daemon Spawn -> `GET /health 200` (5 runs)** | **148.66 ms** median / **149.64 ms** p95 | `<= 500 ms` p95 | **PASS** |
| **Stdio MCP Spawn -> `initialize` + `tools/list` (5 runs)** | **38.95 ms** median / **43.96 ms** p95 | `<= 150 ms` p95 | **PASS** |
| **Idle Daemon Footprint (`VmRSS` / Open FDs)** | **58.73 MiB** RSS · **23** open FDs · **7** threads | `<= 100 MiB` / `<= 64` FDs | **PASS** |

---

## 2. Artifact & Bundle Size Breakdown (Raw vs. Gzip Level 9)

### 2.1 Core & CLI Node Bundles

| Artifact | Raw Bytes | Raw Size | Gzip Bytes | Gzip Size |
| :--- | ---: | ---: | ---: | ---: |
| `packages/cli/dist/bin.js` | 508,657 | 496.74 KB | 103,835 | 101.40 KB |
| `packages/core/dist/cli.js` | 1,133,289 | 1,106.73 KB | 241,727 | 236.06 KB |
| `packages/core/dist/demo-mcp-server.js` | 18,085 | 17.66 KB | 5,265 | 5.14 KB |

### 2.2 Chrome MV3 Companion Extension (`apps/chrome-extension/`)

| File | Raw Bytes | Raw Size | Gzip Bytes | Gzip Size |
| :--- | ---: | ---: | ---: | ---: |
| `apps/chrome-extension/dist/content.js` | 248,918 | 243.08 KB | 43,954 | 42.92 KB |
| `apps/chrome-extension/dist/background.js` | 208,385 | 203.50 KB | 36,458 | 35.60 KB |
| `apps/chrome-extension/dist/popup.js` | 185,023 | 180.69 KB | 31,330 | 30.60 KB |
| `apps/chrome-extension/dist/icons/icon-128.png` | 10,990 | 10.73 KB | 11,013 | 10.75 KB |
| `apps/chrome-extension/dist/popup.css` | 9,539 | 9.32 KB | 2,365 | 2.31 KB |
| `apps/chrome-extension/dist/popup.html` | 6,862 | 6.70 KB | 2,376 | 2.32 KB |
| `apps/chrome-extension/dist/icons/icon-48.png` | 3,523 | 3.44 KB | 3,546 | 3.46 KB |
| `apps/chrome-extension/dist/manifest.json` | 1,153 | 1.13 KB | 520 | 0.51 KB |
| `apps/chrome-extension/dist/icons/icon-16.png` | 833 | 0.81 KB | 856 | 0.84 KB |
| **Total Unpacked `dist/` (9 files)** | **675,226** | **659.40 KB** | **132,418** | **129.31 KB** |
| `apps/chrome-extension/release/libredive-chrome-extension-mv3.zip` | **133,177** | **130.06 KB** | 132,891 | 129.78 KB |

### 2.3 Web Sandbox (`apps/web-sandbox/dist/`)

| File | Raw Bytes | Raw Size | Gzip Bytes | Gzip Size |
| :--- | ---: | ---: | ---: | ---: |
| `apps/web-sandbox/dist/assets/index-oSVB8B3A.js` | 865,620 | 845.33 KB | 239,709 | 234.09 KB |
| `apps/web-sandbox/dist/assets/index-DCL0oQI-.css` | 80,864 | 78.97 KB | 16,199 | 15.82 KB |
| `apps/web-sandbox/dist/index.html` | 990 | 0.97 KB | 539 | 0.53 KB |
| **Total Web Sandbox `dist/` (3 files)** | **947,474** | **925.27 KB** | **256,447** | **250.44 KB** |

### 2.4 Electron Desktop (`apps/desktop/dist/` & Release Tarball)

| File | Raw Bytes | Raw Size | Gzip Bytes | Gzip Size |
| :--- | ---: | ---: | ---: | ---: |
| `apps/desktop/dist/renderer/assets/styles-DKewzc_u.js` | 548,886 | 536.02 KB | 149,783 | 146.27 KB |
| `apps/desktop/dist/main.js` | 377,313 | 368.47 KB | 71,692 | 70.01 KB |
| `apps/desktop/dist/preload.cjs` | 163,257 | 159.43 KB | 28,363 | 27.70 KB |
| `apps/desktop/dist/renderer/assets/styles-m5E3xE0Z.css` | 26,068 | 25.46 KB | 7,567 | 7.39 KB |
| `apps/desktop/dist/renderer/assets/pill-C9WSLMcL.js` | 5,759 | 5.62 KB | 2,228 | 2.18 KB |
| `apps/desktop/dist/renderer/assets/confirm-DKHCKOM2.js` | 944 | 0.92 KB | 551 | 0.54 KB |
| `apps/desktop/dist/renderer/confirm.html` | 702 | 0.69 KB | 413 | 0.40 KB |
| `apps/desktop/dist/renderer/overlay.html` | 690 | 0.67 KB | 406 | 0.40 KB |
| `apps/desktop/dist/renderer/pill.html` | 681 | 0.67 KB | 404 | 0.39 KB |
| `apps/desktop/dist/renderer/assets/overlay-DhKB1qVJ.js` | 360 | 0.35 KB | 258 | 0.25 KB |
| **Total Desktop App Code `dist/` (10 files)** | **1,124,660** | **1,098.30 KB** | **261,665** | **255.53 KB** |
| `apps/desktop/release/libredive-linux-x64.tar.gz` *(full Electron runtime)* | **106,787,507** | **101.84 MiB** | *(pre-compressed)* | — |

---

## 3. Cold-Start Latency Benchmarks (5 Consecutive Cold Spawns Each)

| Benchmark | Min (ms) | Median (ms) | Mean (ms) | p95 (ms) | Max (ms) | Raw Samples (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **CLI `--version`** (`libredive 0.1.0`) | 89.74 | **105.24** | 103.95 | **114.33** | 114.33 | `105.30, 105.24, 89.74, 105.13, 114.33` |
| **CLI `doctor --json`** *(against live `:43193` daemon)* | 195.07 | **200.27** | 203.87 | **218.52** | 218.52 | `195.07, 200.27, 218.52, 206.35, 199.12` |
| **Core Daemon Spawn -> `GET /health 200`** | 123.78 | **148.66** | 139.86 | **149.64** | 149.64 | `128.23, 123.78, 148.66, 149.64, 148.97` |
| **Stdio MCP Spawn -> `initialize`** | 36.92 | **38.52** | 39.16 | **43.42** | 43.42 | `43.42, 39.54, 38.52, 37.40, 36.92` |
| **Stdio MCP Spawn -> `initialize` + `tools/list` (3 tools)** | 37.16 | **38.95** | 39.57 | **43.96** | 43.96 | `43.96, 39.74, 38.95, 38.01, 37.16` |

---

## 4. Idle Daemon Memory & File Descriptor Footprint (`packages/core/dist/cli.js` on `:43193`)

Measured directly from Linux `/proc/<pid>/status` and `/proc/<pid>/fd`:

| Lifecycle Phase | `VmRSS` | `VmHWM` (Peak RSS) | Open FDs | OS Threads |
| :--- | ---: | ---: | ---: | ---: |
| **Immediate Boot (`GET /health 200`)** | 58.72 MiB (60,128 kB) | 58.72 MiB | 23 | 7 |
| **Settled Idle (+1,500 ms)** | **58.73 MiB** (60,140 kB) | **58.73 MiB** | **23** | **7** |
| **After 5× Authenticated CLI `doctor --json` Probes** | **59.11 MiB** (60,524 kB) | **59.11 MiB** | **23** | **7** |

- **Memory Stability:** `+0.01 MiB` idle drift over 1.5s and only `+0.38 MiB` after 5 full CLI diagnostic sweeps.
- **File Descriptor Hygiene:** Strictly flat at **23 open FDs** across boot, idle settle, and 5 authenticated HTTP probe bursts (`0` leaked sockets or file handles).
- **Cleanup Verification:** `ps aux | grep -E "43193|demo-mcp-server" | grep -v grep` returned **`ZERO_LEFTOVERS`**; temporary `HOME` directory removed cleanly in `finally`.
