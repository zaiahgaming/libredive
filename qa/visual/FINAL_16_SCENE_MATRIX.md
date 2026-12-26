# LibreDive Final 16-Scene Visual QA Matrix (Wave 22C)

- **Date (UTC):** 2026-12-26
- **Commit / Build:** `e3618e4` (`apps/web-sandbox/dist/` — `index-oSVB8B3A.js`, `index-DCL0oQI-.css`)
- **Browser & Viewport:** Playwright Chromium (headless) · `1440×900` logical viewport · `device_scale_factor=2` (`2880×1800` physical @2× Retina)
- **Server:** Temporary Python `ThreadingHTTPServer` bound to ephemeral `http://127.0.0.1:44339` (stopped cleanly on exit; verified `0` leftover server/browser processes)
- **Scene Source:** All 16 scenes from [`apps/web-sandbox/src/studio/scenes.ts`](../../apps/web-sandbox/src/studio/scenes.ts) loaded via `?scene=<id>&clean=1`

## Aggregate Verdict: **16 / 16 PASS (100%)**

| Gate | Target | Measured | Result |
| :--- | :---: | :---: | :---: |
| Studio scenes passing | `16 / 16` | **`16 / 16`** | **PASS** |
| Console errors | `0` | **`0`** (`0` warnings) | **PASS** |
| Page errors | `0` | **`0`** | **PASS** |
| Uncaught promise rejections | `0` | **`0`** | **PASS** |
| Failed local asset requests (≥400 / failed) | `0` | **`0`** (`0` total failed requests) | **PASS** |
| Document horizontal overflow (`scrollWidth <= innerWidth`) | `0` | **`0`** (`1440 / 1440` on all 16 scenes) | **PASS** |
| Panel / tablist horizontal overflow | `0` | **`0`** | **PASS** |
| Top-center HUD pill/orb alignment (`\|centerX - 720\| <= 1px`) | `16 / 16` | **`16 / 16`** (`720.0px`, `Δ = 0.0px` exact) | **PASS** |
| Native Top-Layer `:modal` centering (6 modal scenes) | `6 / 6` | **`6 / 6`** (`720.0px`, `Δ = 0.0px`, `:modal = true`) | **PASS** |
| WCAG `aria-live` polite & assertive regions | `16 / 16` | **`16 / 16`** | **PASS** |
| Leftover HTTP server / browser processes | `0` | **`0`** | **PASS** |

---

## Exact 16-Row Pass/Fail Scorecard

| # | Scene ID | Category | HUD / Surface | Console Err | Page Err | Unhandled Rej | Failed Local | `scrollWidth / innerWidth` | HUD `centerX` (`Δ` vs 720) | Modal `:modal` / `centerX` | `aria-live` | Load (ms) | Status |
| :---: | :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 01 | `ps_idle_light` | Light Bar | Expanded Pill | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | — | `✓` | 1007.0 | **PASS** |
| 02 | `ps_voice_light` | Light Bar | Expanded Voice Pill | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | — | `✓` | 1008.7 | **PASS** |
| 03 | `ps_bud_submit` | Light Bar | Expanded Pill + Bud | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | — | `✓` | 1001.9 | **PASS** |
| 04 | `orb_listening` | Compact Orb | Cloud Orb + Pill | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | — | `✓` | 1003.5 | **PASS** |
| 05 | `orb_acting` | Compact Orb | Cloud Orb + Cursor | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | — | `✓` | 995.9 | **PASS** |
| 06 | `pr_dark_voice` | Dark Premiere | Dark Voice Pill | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | — | `✓` | 998.8 | **PASS** |
| 07 | `pr_dark_subpill` | Dark Premiere | Dark Pill + Sub-Pill | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | — | `✓` | 990.5 | **PASS** |
| 08 | `guide_callouts` | Guide & Safety | Cloud Orb + Callouts | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | — | `✓` | 996.0 | **PASS** |
| 09 | `safety_confirm` | Guide & Safety | Confirm Modal | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | `true` / `720.0` | `✓` | 999.4 | **PASS** |
| 10 | `settings_general` | Settings | Settings Modal | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | `true` / `720.0` | `✓` | 998.7 | **PASS** |
| 11 | `settings_providers` | Settings | Settings Modal | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | `true` / `720.0` | `✓` | 995.5 | **PASS** |
| 12 | `settings_privacy` | Settings | Settings Modal (Dark) | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | `true` / `720.0` | `✓` | 1001.4 | **PASS** |
| 13 | `settings_tools` | Wave 5 | Settings Modal (MCP) | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | `true` / `720.0` | `✓` | 996.6 | **PASS** |
| 14 | `onboarding` | Wave 5 | Setup Wizard Modal | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | `true` / `720.0` | `✓` | 999.4 | **PASS** |
| 15 | `timeline_drawer` | Wave 5 | Slide-Over Drawer | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | — | `✓` | 995.6 | **PASS** |
| 16 | `guide_spotlight` | Guide & Safety | Cloud Orb + Spotlight | `0` | `0` | `0` | `0` | `1440 / 1440` (0 ovf) | `720.0` (`±0.0px`) | — | `✓` | 997.8 | **PASS** |

---

## Representative @2× Visual Inspection (Zero Regressions Confirmed)

All representative `2880×1800` (`1440×900 @2×`) screenshots were inspected directly:

1. **`04 orb_listening`** (`?scene=orb_listening&clean=1`) — **PASS (0 regressions)**
   - Glowing 6-lobed translucent blue Cloud Orb overlaps the frosted Liquid Glass `"Listening [■]"` pill dead-center at `centerX = 720.0px`.
   - Light sky wallpaper, Photo Studio window (Cherry Blossoms RAW, Color & Light sliders, Layers panel), top menu bar, and bottom dock all render crisply with balanced spacing and zero clipping.
2. **`11 settings_providers`** (`?scene=settings_providers&clean=1`, Settings Panel) — **PASS (0 regressions)**
   - Native Top-Layer `:modal` dialog (`centerX = 720.0px`) floats cleanly above the blurred Photo Studio backdrop.
   - Header (`Settings → Integrations → Skydive`, `$0.00 FREE` badge, close button) and single-row 5-tab bar (`Skydive`, `Models & Providers`, `Safety & Privacy`, `Usage & Telemetry`, `Tools & MCP`) have zero horizontal overflow or text wrap.
   - All 5 One-Click Composable Presets, Local Runtimes Auto-Discovery badges (`llama.cpp Server`, `Ollama`, `LM Studio`, `Apple MLX Server`, `WebGPU In-Browser (ONNX) 0ms · 1`), and Independent 3-Role Routing selectors (29 built-in providers) render cleanly.
3. **`16 guide_spotlight`** (`?scene=guide_spotlight&clean=1`) — **PASS (0 regressions)**
   - Top-center Cloud Orb + `"Highlight hike budget [■]"` pill (`centerX = 720.0px`) remains fully illuminated above the spotlight focus dimmer.
   - Bright spotlight cutout cleanly isolates the Elevation Profile card (`#216EE9` outline + `"Elevation Profile ×"` badge), amber `#FF9F0A` hand-drawn circle frames `"Total $720"`, green `#33C557` brush underline sits beneath `"5-Day Hike Itinerary & Budget Sheet"`, and the frosted Guide callout with trailing dot and open-chevron arrow points cleanly to the elevation ridge.
4. **Spot-check `02 ps_voice_light`** (`?scene=ps_voice_light&clean=1`) — **PASS (0 regressions)**
   - Expanded `"Talk or type"` Liquid Glass voice bar with 4-bar equalizer and white Stop control renders crisply at `centerX = 720.0px` with zero clipping.

## Cleanup Verification

- Temporary ephemeral server (`127.0.0.1:44339`) stopped cleanly via `httpd.shutdown()` and `httpd.server_close()`.
- Post-run process audit confirmed `0` leftover `http.server`, `vite`, `playwright`, or `chromium` processes.

---

## Wave 23 Addendum: 1-Click Interactive Guided Demo Tour QA

- **Build Verified:** `apps/web-sandbox/dist/` (`index-Byr2R6wW.js`, `index-gjNe2Re6.css`) via ephemeral `http://127.0.0.1:40747` at `1440×900` (`device_scale_factor=2`)
- **Screenshot Captured & Inspected:** [`qa/visual/shots_r7/r7_07_guided_tour.png`](shots_r7/r7_07_guided_tour.png) (Step 2 — `Guide Mode Visual Sketching`) plus `@2×` verification shots for Steps 1, 3, 3-alt (`safety_confirm`), and 4 (`settings_providers`)

| Check | Expected | Measured | Result |
| :--- | :---: | :---: | :---: |
| Studio `/` without `?clean=1` shows `Guided Tour` CTA (`[data-testid="studio-guided-tour-btn"]`) | Visible | Visible (`scrollWidth=1440/1440`) | **PASS** |
| Step 1 — `Voice Listening Orb` (`orb_listening`) | Centered bar, `0` ovf | `barCX = 720.0px`, `hudCX = 720.0px`, `0` ovf | **PASS** |
| Step 2 — `Guide Mode Visual Sketching` (`guide_spotlight`, `r7_07_guided_tour.png`) | Centered bar, `0` ovf | `barCX = 720.0px`, `hudCX = 720.0px`, `0` ovf | **PASS** |
| Step 3 — `Autonomous Act Cursor & Safety Gate` (`orb_acting` + `Preview Safety Gate` -> `safety_confirm`) | Unblurred above Top-Layer `:modal`, clickable | Portaled inside `dialog[open]`, `barCX = 720.0px`, real mouse click `Next -> Step 4` OK | **PASS** |
| Step 4 — `29-Provider Router & Zero-Cost Auto-Discover` (`settings_providers`) | Unblurred above Top-Layer `:modal`, `Finish` exits cleanly | Portaled inside `dialog[open]`, `barCX = 720.0px`, real mouse click `Finish -> barCount=0, modalCount=0` | **PASS** |
| `Escape` key closes tour bar (and tour-opened modal on Step 3-alt / Step 4) | `tourBarVisible=false`, `openModal=false` | Verified on Step 1, Step 3-alt, and Step 4 (`1` press closes both) | **PASS** |
| Zero runtime errors across full 4-step walkthrough | `0` console / page / unhandled / failed local | **`0` / `0` / `0` / `0`** (`0` warnings) | **PASS** |
| Clean-mode spot-check (`?scene=orb_listening&clean=1`) | `Guided Tour` CTA & bar 100% hidden | `tourBtnVisible=false`, `tourBarVisible=false`, `hudCX = 720.0px`, `0` ovf, `0` errs | **PASS** |

- **Bug Caught & Verified Fixed During QA:** Initial sweep caught that native Top-Layer `<dialog open>` (`showModal()`) on Step 3-alt (`safety_confirm`) and Step 4 (`settings_providers`) blurred and inert-blocked the floating tour bar, and `Escape` left the modal open. After `@web-sandbox-builder` portaled `GuidedTourBar` inside the active `dialog[open]` and wired capture-phase `Escape` modal dismissal, re-verification confirmed razor-sharp unblurred rendering, live hit-testing (`elementFromPoint` + real mouse clicks on `Next` & `Finish`), and single-key `Escape` teardown.
- **Process Cleanup:** Confirmed `0` leftover HTTP server / browser processes after QA.

