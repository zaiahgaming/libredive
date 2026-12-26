# LibreDive Multi-Viewport Responsive Scaling Matrix (Wave 25)

- **Date (UTC):** 2026-12-26
- **Frozen Release-Candidate Commit:** `f145ab6` (`apps/web-sandbox/dist/` — read-only verification, `0` source modifications)
- **Browser & Server:** Headless Playwright Chromium against temporary Python `ThreadingHTTPServer` bound to ephemeral `http://127.0.0.1:33627` (stopped cleanly on exit; verified `0` leftover processes)
- **Viewports Tested (5 Real Desktop / Laptop Breakpoints):**
  1. `1024×768` (Compact Laptop · `targetCenterX = 512.0px`, `dpr=2`)
  2. `1280×720` (720p HD · `targetCenterX = 640.0px`, `dpr=2`)
  3. `1440×900` (MacBook Air/Pro Canonical · `targetCenterX = 720.0px`, `dpr=2`)
  4. `1920×1080` (Full HD 1080p · `targetCenterX = 960.0px`, `dpr=2`)
  5. `2560×1440` (QHD 1440p · `targetCenterX = 1280.0px`, `dpr=1`)

## Aggregate Verdict: **30 / 30 PASS (100%)**

| Gate | Target | Measured | Result |
| :--- | :---: | :---: | :---: |
| Total viewport × scene checks (`5 × 6`) | `30 / 30` | **`30 / 30`** | **PASS** |
| Console errors / warnings | `0 / 0` | **`0 / 0`** | **PASS** |
| Page errors / unhandled promise rejections | `0 / 0` | **`0 / 0`** | **PASS** |
| Failed local asset requests | `0` | **`0`** | **PASS** |
| Document & panel/tablist horizontal overflow | `0` | **`0`** (`scrollWidth === innerWidth` on all 30 checks) | **PASS** |
| Exact horizontal centering (`\|centerX - vw/2\| <= 1px`) | `30 / 30` | **`30 / 30`** (`Δ = 0.0px` exact on every HUD, modal & tour bar) | **PASS** |
| Clipped HUD / modal / Guided Tour controls | `0` | **`0`** | **PASS** |
| Top-Layer `dialog[open]` Tour Bar Portal + `Escape` exit | `5 / 5` viewports | **`5 / 5`** | **PASS** |
| `?clean=1` Tour Isolation across all 5 viewports | `25 / 25` clean scenes | **`25 / 25`** | **PASS** |
| Leftover temporary HTTP server / browser processes | `0` | **`0`** | **PASS** |

---

## Exact 30-Check Multi-Viewport Scorecard

| Viewport | Target `centerX` | Check / Scene | `scrollWidth / innerWidth` | HUD `centerX` (`Δ`) | Modal / Bar `centerX` (`Δ`) | Clipped | Errors (C/W/P/R/F) | Result |
| :--- | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`1024×768`** (Compact Laptop) | `512.0` | `ps_idle_light` (`?clean=1`) | `1024 / 1024` | `512.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1024×768`** (Compact Laptop) | `512.0` | `orb_listening` (`?clean=1`) | `1024 / 1024` | `512.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1024×768`** (Compact Laptop) | `512.0` | `settings_providers` (`?clean=1`) | `1024 / 1024` | `512.0` (`±0.0px`) | Modal `512.0` (`±0.0px`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1024×768`** (Compact Laptop) | `512.0` | `safety_confirm` (`?clean=1`) | `1024 / 1024` | `512.0` (`±0.0px`) | Modal `512.0` (`±0.0px`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1024×768`** (Compact Laptop) | `512.0` | `guide_spotlight` (`?clean=1`) | `1024 / 1024` | `512.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1024×768`** (Compact Laptop) | `512.0` | `4-Step Guided Tour + Esc` | `1024 / 1024` | `512.0` (`±0.0px`) | Bar `512.0` (`portal=✓/✓, esc=✓`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1280×720`** (720p HD) | `640.0` | `ps_idle_light` (`?clean=1`) | `1280 / 1280` | `640.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1280×720`** (720p HD) | `640.0` | `orb_listening` (`?clean=1`) | `1280 / 1280` | `640.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1280×720`** (720p HD) | `640.0` | `settings_providers` (`?clean=1`) | `1280 / 1280` | `640.0` (`±0.0px`) | Modal `640.0` (`±0.0px`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1280×720`** (720p HD) | `640.0` | `safety_confirm` (`?clean=1`) | `1280 / 1280` | `640.0` (`±0.0px`) | Modal `640.0` (`±0.0px`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1280×720`** (720p HD) | `640.0` | `guide_spotlight` (`?clean=1`) | `1280 / 1280` | `640.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1280×720`** (720p HD) | `640.0` | `4-Step Guided Tour + Esc` | `1280 / 1280` | `640.0` (`±0.0px`) | Bar `640.0` (`portal=✓/✓, esc=✓`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1440×900`** (MacBook Canonical) | `720.0` | `ps_idle_light` (`?clean=1`) | `1440 / 1440` | `720.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1440×900`** (MacBook Canonical) | `720.0` | `orb_listening` (`?clean=1`) | `1440 / 1440` | `720.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1440×900`** (MacBook Canonical) | `720.0` | `settings_providers` (`?clean=1`) | `1440 / 1440` | `720.0` (`±0.0px`) | Modal `720.0` (`±0.0px`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1440×900`** (MacBook Canonical) | `720.0` | `safety_confirm` (`?clean=1`) | `1440 / 1440` | `720.0` (`±0.0px`) | Modal `720.0` (`±0.0px`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1440×900`** (MacBook Canonical) | `720.0` | `guide_spotlight` (`?clean=1`) | `1440 / 1440` | `720.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1440×900`** (MacBook Canonical) | `720.0` | `4-Step Guided Tour + Esc` | `1440 / 1440` | `720.0` (`±0.0px`) | Bar `720.0` (`portal=✓/✓, esc=✓`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1920×1080`** (Full HD 1080p) | `960.0` | `ps_idle_light` (`?clean=1`) | `1920 / 1920` | `960.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1920×1080`** (Full HD 1080p) | `960.0` | `orb_listening` (`?clean=1`) | `1920 / 1920` | `960.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1920×1080`** (Full HD 1080p) | `960.0` | `settings_providers` (`?clean=1`) | `1920 / 1920` | `960.0` (`±0.0px`) | Modal `960.0` (`±0.0px`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1920×1080`** (Full HD 1080p) | `960.0` | `safety_confirm` (`?clean=1`) | `1920 / 1920` | `960.0` (`±0.0px`) | Modal `960.0` (`±0.0px`) | `No` | `0/0/0/0/0` | **PASS** |
| **`1920×1080`** (Full HD 1080p) | `960.0` | `guide_spotlight` (`?clean=1`) | `1920 / 1920` | `960.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`1920×1080`** (Full HD 1080p) | `960.0` | `4-Step Guided Tour + Esc` | `1920 / 1920` | `960.0` (`±0.0px`) | Bar `960.0` (`portal=✓/✓, esc=✓`) | `No` | `0/0/0/0/0` | **PASS** |
| **`2560×1440`** (QHD 1440p) | `1280.0` | `ps_idle_light` (`?clean=1`) | `2560 / 2560` | `1280.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`2560×1440`** (QHD 1440p) | `1280.0` | `orb_listening` (`?clean=1`) | `2560 / 2560` | `1280.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`2560×1440`** (QHD 1440p) | `1280.0` | `settings_providers` (`?clean=1`) | `2560 / 2560` | `1280.0` (`±0.0px`) | Modal `1280.0` (`±0.0px`) | `No` | `0/0/0/0/0` | **PASS** |
| **`2560×1440`** (QHD 1440p) | `1280.0` | `safety_confirm` (`?clean=1`) | `2560 / 2560` | `1280.0` (`±0.0px`) | Modal `1280.0` (`±0.0px`) | `No` | `0/0/0/0/0` | **PASS** |
| **`2560×1440`** (QHD 1440p) | `1280.0` | `guide_spotlight` (`?clean=1`) | `2560 / 2560` | `1280.0` (`±0.0px`) | — | `No` | `0/0/0/0/0` | **PASS** |
| **`2560×1440`** (QHD 1440p) | `1280.0` | `4-Step Guided Tour + Esc` | `2560 / 2560` | `1280.0` (`±0.0px`) | Bar `1280.0` (`portal=✓/✓, esc=✓`) | `No` | `0/0/0/0/0` | **PASS** |

*(Errors columns: `C` = console errors, `W` = console warnings, `P` = page errors, `R` = unhandled rejections, `F` = failed local requests.)*

---

## Visual Inspection Notes (Narrowest `1024×768` & Widest `2560×1440`)

1. **Narrowest Viewport — `1024×768` (Compact Laptop, `2×` Retina):**
   - `orb_listening`: Cloud Orb + `"Listening [■]"` pill centered dead-on (`512.0px`), Photo Studio workspace (sliders + Layers panel), top menu bar, and bottom dock all fit cleanly with zero overlap or truncation.
   - `settings_providers`: Native Top-Layer `:modal` dialog (`512.0px`) fits comfortably within `1024×768`; single-row 5-tab bar has zero wrap/overflow; all 5 presets, Local Runtimes Auto-Discovery, and 3-Role Routing render cleanly.
   - `guided_tour` (Step 2): `740px` floating Guided Tour bar sits dead-center (`512.0px`) with zero clipped controls (`Auto-Play`, `Back`, `Next`, `×`, step dots all crisp). *(Non-blocking static fixture note: `guide_spotlight` in `scenes.ts` uses hardcoded canonical `1440×900` absolute demo pixel coordinates for its spotlight/circle fixtures, so at `1024px` width the static fixture overlay clips cleanly at the right edge via `overflow: hidden` with `scrollWidth === 1024` and `0` layout overflow; in live desktop sessions annotations use active display coordinates.)*
2. **Widest Viewport — `2560×1440` (QHD 1440p):**
   - `orb_listening`: Top menu bar, Cloud Orb + `"Listening [■]"` pill (`1280.0px`), Photo Studio window, and bottom dock scale cleanly with balanced sky-wallpaper framing.
   - `guided_tour` (Step 4 `settings_providers`): Settings Top-Layer `:modal` (`1280.0px`) and portaled Guided Tour bar (`1280.0px`) stack cleanly with generous vertical clearance and zero blur/clipping.

## Cleanup Verification

- Ephemeral HTTP server (`127.0.0.1:33627`) stopped cleanly via `httpd.shutdown()` / `httpd.server_close()`.
- Post-run `ps aux` confirmed **`0` leftover** temporary server or browser processes.
