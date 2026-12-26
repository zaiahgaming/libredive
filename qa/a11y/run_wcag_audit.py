#!/usr/bin/env python3
"""
LibreDive Wave 16 — Full WCAG 2.2 AA Keyboard, Focus, ARIA, Reduced-Motion & Contrast Audit
Audits ALL interactive LibreDive UI surfaces in apps/web-sandbox/dist/:
  - SkydivePill (light idle, light voice, dark voice, dark subpill, compact orb)
  - SkydiveSettingsPanel (all 5 tabs, light & dark)
  - SafetyConfirmPopover
  - SkydiveOnboardingWizard (Steps 1, 2, 3)
  - SkydiveTimelineDrawer (all 3 tabs: Routines, Timeline, Tools & MCP)
  - SkydiveShortcutCheatsheet (Control+/)
  - SkydiveOverlay + Wave 15 GuideHighlight shapes (box, circle, underline, spotlight)

Outputs strictly inside qa/a11y/:
  - wcag_audit_results.json
  - reduced_motion_guide_spotlight.png
"""

import json
import os
import subprocess
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

A11Y_DIR = Path(__file__).resolve().parent
REPO_ROOT = A11Y_DIR.parent.parent
WEB_SANDBOX = REPO_ROOT / "apps" / "web-sandbox"
A11Y_DIR.mkdir(parents=True, exist_ok=True)

PORT = int(os.environ.get("LIBREDIVE_A11Y_PORT", "4184"))
BASE_URL = f"http://127.0.0.1:{PORT}"


def wait_http(url: str, timeout: float = 20.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen(url, timeout=1.5) as r:
                if r.status == 200:
                    return
        except Exception:
            pass
        time.sleep(0.2)
    raise RuntimeError(f"Timed out waiting for {url}")


# Shared in-browser WCAG 2.2 AA Contrast + ARIA + Label Auditor
JS_AUDIT_SURFACE = r"""(rootSelector) => {
  function parseColor(str) {
    if (!str || str === 'transparent') return [0, 0, 0, 0];
    const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
    if (!m) return null;
    return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), m[4] !== undefined ? parseFloat(m[4]) : 1];
  }
  function blendOver(fg, bg) {
    const a = fg[3];
    return [
      fg[0] * a + bg[0] * (1 - a),
      fg[1] * a + bg[1] * (1 - a),
      fg[2] * a + bg[2] * (1 - a),
      1,
    ];
  }
  function relLum(rgb) {
    const [r, g, b] = rgb.slice(0, 3).map(v => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrastRatio(c1, c2) {
    const l1 = relLum(c1);
    const l2 = relLum(c2);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }
  function parseGradientAvg(bgImg) {
    if (!bgImg || bgImg === 'none' || !bgImg.includes('gradient')) return null;
    const matches = Array.from(bgImg.matchAll(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/gi));
    if (!matches.length) return null;
    let r = 0, g = 0, b = 0, a = 0;
    for (const m of matches) {
      r += parseFloat(m[1]);
      g += parseFloat(m[2]);
      b += parseFloat(m[3]);
      a += m[4] !== undefined ? parseFloat(m[4]) : 1;
    }
    const n = matches.length;
    return [r / n, g / n, b / n, a / n];
  }
  function effectiveBg(el, fallbackBg) {
    const layers = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const cs = getComputedStyle(cur);
      const bg = parseColor(cs.backgroundColor);
      if (bg && bg[3] > 0.01) {
        layers.push(bg);
        if (bg[3] >= 0.99) break;
      } else {
        const grad = parseGradientAvg(cs.backgroundImage);
        if (grad && grad[3] > 0.01) {
          layers.push(grad);
          if (grad[3] >= 0.99) break;
        }
      }
      cur = cur.parentElement;
    }
    let acc = fallbackBg;
    for (let i = layers.length - 1; i >= 0; i--) {
      acc = blendOver(layers[i], acc);
    }
    return acc;
  }
  function isVisible(el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    // Skip sr-only regions
    if (r.width <= 2 && r.height <= 2 && cs.overflow === 'hidden') return false;
    return true;
  }
  function getAccessibleName(el) {
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const parts = labelledBy.split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim() || '').filter(Boolean);
      if (parts.length) return parts.join(' ');
    }
    if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') {
      if (el.id) {
        const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lbl && lbl.textContent?.trim()) return lbl.textContent.trim();
      }
      const wrapLabel = el.closest('label');
      if (wrapLabel && wrapLabel.textContent?.trim()) return wrapLabel.textContent.trim();
      const ph = el.getAttribute('placeholder');
      if (ph && ph.trim()) return `[placeholder:${ph.trim()}]`;
    }
    const txt = (el.innerText || el.textContent || '').trim();
    if (txt) return txt.slice(0, 80);
    const title = el.getAttribute('title');
    if (title && title.trim()) return title.trim();
    return '';
  }

  const roots = Array.from(document.querySelectorAll(rootSelector)).filter(isVisible);
  const darkPage = document.documentElement.querySelector('meta[name="color-scheme"]')?.getAttribute('content') === 'dark';
  const fallbackBg = darkPage ? [15, 18, 24, 1] : [68, 178, 255, 1];

  const unlabeledControls = [];
  const placeholderOnlyInputs = [];
  const danglingAriaRefs = [];
  const contrastFailures = [];
  const contrastSamples = [];
  let totalControls = 0;

  const seenControls = new Set();
  const seenTextEls = new Set();

  for (const root of roots) {
    // 1. Check all interactive controls for accessible names & valid ARIA refs
    const controls = [root, ...root.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="checkbox"], [role="switch"]')];
    for (const el of controls) {
      if (seenControls.has(el) || !isVisible(el)) continue;
      if (!el.matches('button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="checkbox"], [role="switch"]')) continue;
      seenControls.add(el);
      totalControls++;
      const name = getAccessibleName(el);
      if (!name) {
        unlabeledControls.push({
          tag: el.tagName,
          role: el.getAttribute('role'),
          testId: el.getAttribute('data-testid'),
          className: String(el.className || '').slice(0, 60),
          html: el.outerHTML.slice(0, 140),
        });
      } else if (name.startsWith('[placeholder:')) {
        placeholderOnlyInputs.push({
          tag: el.tagName,
          name,
          testId: el.getAttribute('data-testid'),
        });
      }
    }

    // 2. Check ARIA ID references across root
    for (const el of [root, ...root.querySelectorAll('[aria-labelledby], [aria-describedby], [aria-controls]')]) {
      if (!isVisible(el)) continue;
      for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
        const val = el.getAttribute(attr);
        if (!val) continue;
        for (const id of val.trim().split(/\s+/)) {
          if (id && !document.getElementById(id)) {
            danglingAriaRefs.push({ tag: el.tagName, attr, missingId: id, text: (el.textContent || '').trim().slice(0, 40) });
          }
        }
      }
    }

    // 3. Contrast audit on leaf text elements inside root
    const allEls = [root, ...root.querySelectorAll('*')];
    for (const el of allEls) {
      if (seenTextEls.has(el) || !isVisible(el)) continue;
      // Only check elements with direct non-empty text nodes (or input value/placeholder)
      let directText = '';
      for (const node of el.childNodes) {
        if (node.nodeType === 3 && node.textContent && node.textContent.trim()) {
          directText += node.textContent.trim() + ' ';
        }
      }
      directText = directText.trim();
      if (!directText) continue;
      seenTextEls.add(el);

      const cs = getComputedStyle(el);
      const fgRaw = parseColor(cs.color);
      if (!fgRaw) continue;
      const bg = effectiveBg(el, fallbackBg);
      const fg = fgRaw[3] < 0.99 ? blendOver(fgRaw, bg) : fgRaw;
      const ratio = contrastRatio(fg, bg);
      const fontSize = parseFloat(cs.fontSize) || 14;
      const fontWeight = parseInt(cs.fontWeight, 10) || 400;
      const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const minReq = isLarge ? 3.0 : 4.5;

      const entry = {
        text: directText.slice(0, 50),
        ratio: Math.round(ratio * 100) / 100,
        minReq,
        pass: ratio >= minReq,
        fontSize: Math.round(fontSize * 10) / 10,
        fontWeight,
        fg: `rgb(${Math.round(fg[0])},${Math.round(fg[1])},${Math.round(fg[2])})`,
        bg: `rgb(${Math.round(bg[0])},${Math.round(bg[1])},${Math.round(bg[2])})`,
        tag: el.tagName,
      };
      contrastSamples.push(entry);
      if (!entry.pass) {
        contrastFailures.push(entry);
      }
    }
  }

  return {
    rootCount: roots.length,
    totalControls,
    unlabeledControls,
    placeholderOnlyInputs,
    danglingAriaRefs,
    totalTextChecks: contrastSamples.length,
    contrastFailures,
    minContrastRatio: contrastSamples.length ? Math.min(...contrastSamples.map(s => s.ratio)) : null,
  };
}"""


def main():
    vite_bin = REPO_ROOT / "node_modules" / "vite" / "bin" / "vite.js"
    server = subprocess.Popen(
        ["node", str(vite_bin), "preview", "--host", "127.0.0.1", "--port", str(PORT), "--strictPort"],
        cwd=str(WEB_SANDBOX),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )

    report = {
        "commit": "b262799",
        "surfaces": {},
        "keyboardFlows": {},
        "reducedMotion": {},
        "ariaLive": {},
        "consoleErrors": [],
        "pageErrors": [],
    }

    try:
        wait_http(BASE_URL, 20.0)
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
            page = ctx.new_page()
            page.on("console", lambda m: report["consoleErrors"].append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: report["pageErrors"].append(str(e)))

            # ================================================================
            # 1. Surface-by-Surface Contrast, Labels & ARIA Reference Audit
            # ================================================================
            surface_cases = [
                ("pill_idle_light", "ps_idle_light", '.skydive-pill-shell'),
                ("pill_voice_light", "ps_voice_light", '.skydive-pill-shell'),
                ("pill_orb_listening", "orb_listening", '.skydive-pill-shell'),
                ("pill_dark_voice", "pr_dark_voice", '.skydive-pill-shell'),
                ("pill_dark_subpill", "pr_dark_subpill", '.skydive-pill-shell'),
                ("safety_confirm", "safety_confirm", 'dialog[open]'),
                ("onboarding_step1", "onboarding", 'dialog[open]'),
                ("settings_general_light", "settings_general", '.skydive-settings-panel'),
                ("settings_providers_light", "settings_providers", '.skydive-settings-panel'),
                ("settings_privacy_dark", "settings_privacy", '.skydive-settings-panel'),
                ("settings_tools_light", "settings_tools", '.skydive-settings-panel'),
                ("timeline_drawer_routines", "timeline_drawer", '[data-testid="skydive-timeline-drawer"]'),
                ("guide_callouts", "guide_callouts", '[data-testid="skydive-overlay-root"]'),
                ("guide_spotlight", "guide_spotlight", '[data-testid="skydive-overlay-root"]'),
            ]

            for name, scene_id, sel in surface_cases:
                page.goto(f"{BASE_URL}/?scene={scene_id}&clean=1", wait_until="networkidle", timeout=20000)
                page.wait_for_timeout(450)
                if scene_id == "timeline_drawer":
                    page.locator('[data-testid="skydive-timeline-drawer"]').wait_for(state="visible", timeout=5000)
                res = page.evaluate(JS_AUDIT_SURFACE, sel)
                report["surfaces"][name] = res
                if scene_id in ("settings_providers", "safety_confirm", "ps_idle_light"):
                    page.screenshot(path=str(A11Y_DIR / f"r2_verify_{scene_id}.png"))
                print(
                    f"[Surface] {name:26s} | ctrls={res['totalControls']:2d} unlbl={len(res['unlabeledControls'])} "
                    f"phOnly={len(res['placeholderOnlyInputs'])} badRef={len(res['danglingAriaRefs'])} "
                    f"txt={res['totalTextChecks']:2d} contrastFail={len(res['contrastFailures'])} minCR={res['minContrastRatio']}"
                )

            # Settings Tab 4: Usage & Telemetry
            page.goto(f"{BASE_URL}/?scene=settings_general&clean=1", wait_until="networkidle", timeout=20000)
            page.wait_for_timeout(300)
            page.locator('button[role="tab"]:has-text("Usage & Telemetry")').first.click()
            page.wait_for_timeout(250)
            res_tel = page.evaluate(JS_AUDIT_SURFACE, '.skydive-settings-panel')
            report["surfaces"]["settings_telemetry_light"] = res_tel
            print(
                f"[Surface] {'settings_telemetry_light':26s} | ctrls={res_tel['totalControls']:2d} unlbl={len(res_tel['unlabeledControls'])} "
                f"phOnly={len(res_tel['placeholderOnlyInputs'])} badRef={len(res_tel['danglingAriaRefs'])} "
                f"txt={res_tel['totalTextChecks']:2d} contrastFail={len(res_tel['contrastFailures'])} minCR={res_tel['minContrastRatio']}"
            )

            # Timeline Drawer: Timeline tab & Tools & MCP tab
            page.goto(f"{BASE_URL}/?scene=timeline_drawer&clean=1", wait_until="networkidle", timeout=20000)
            page.wait_for_timeout(300)
            for tab_lbl, key_name in [("Timeline", "timeline_drawer_timeline"), ("Tools", "timeline_drawer_tools")]:
                page.locator(f'button[role="tab"]:has-text("{tab_lbl}")').first.click()
                page.wait_for_timeout(250)
                r_tab = page.evaluate(JS_AUDIT_SURFACE, '[data-testid="skydive-timeline-drawer"]')
                report["surfaces"][key_name] = r_tab
                print(
                    f"[Surface] {key_name:26s} | ctrls={r_tab['totalControls']:2d} unlbl={len(r_tab['unlabeledControls'])} "
                    f"phOnly={len(r_tab['placeholderOnlyInputs'])} badRef={len(r_tab['danglingAriaRefs'])} "
                    f"txt={r_tab['totalTextChecks']:2d} contrastFail={len(r_tab['contrastFailures'])} minCR={r_tab['minContrastRatio']}"
                )

            # Shortcut Cheatsheet (opened via Control+/)
            page.goto(f"{BASE_URL}/?scene=ps_idle_light&clean=1", wait_until="networkidle", timeout=20000)
            page.wait_for_timeout(300)
            page.keyboard.press("Control+/")
            page.wait_for_timeout(300)
            r_cs = page.evaluate(JS_AUDIT_SURFACE, 'dialog[open]')
            report["surfaces"]["shortcut_cheatsheet"] = r_cs
            print(
                f"[Surface] {'shortcut_cheatsheet':26s} | ctrls={r_cs['totalControls']:2d} unlbl={len(r_cs['unlabeledControls'])} "
                f"phOnly={len(r_cs['placeholderOnlyInputs'])} badRef={len(r_cs['danglingAriaRefs'])} "
                f"txt={r_cs['totalTextChecks']:2d} contrastFail={len(r_cs['contrastFailures'])} minCR={r_cs['minContrastRatio']}"
            )

            # ================================================================
            # 2. Keyboard-Only Flows, Roving Tab Focus, Escape & Focus Restore
            # ================================================================

            # 2A. Settings 5-tab roving ArrowRight/ArrowLeft/Home/End + Tab focus ring + Escape close
            page.goto(f"{BASE_URL}/?scene=settings_general&clean=1", wait_until="networkidle", timeout=20000)
            page.wait_for_timeout(300)
            tab0 = page.locator('[role="tablist"] [role="tab"]').first
            tab0.focus()
            roving_trace = []
            for key in ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft", "Home", "End"]:
                page.keyboard.press(key)
                page.wait_for_timeout(60)
                st = page.evaluate("""() => {
                  const ae = document.activeElement;
                  const sel = document.querySelector('[role="tablist"] [role="tab"][aria-selected="true"]');
                  return {
                    activeText: ae ? ae.textContent.trim() : null,
                    selectedText: sel ? sel.textContent.trim() : null,
                    focusMatchesSelected: ae === sel,
                  };
                }""")
                roving_trace.append({"key": key, **st})
            # Check visible focus ring on focused tab after keyboard nav
            focus_ring_check = page.evaluate("""() => {
              const ae = document.activeElement;
              if (!ae) return null;
              const cs = getComputedStyle(ae);
              return {
                matchesFocusVisible: ae.matches(':focus-visible'),
                outlineStyle: cs.outlineStyle,
                outlineWidth: cs.outlineWidth,
                outlineColor: cs.outlineColor,
              };
            }""")
            # Press Escape -> verify Settings closes
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)
            settings_closed_on_esc = page.evaluate("() => !document.querySelector('dialog[open]')")
            report["keyboardFlows"]["settingsRovingTabs"] = {
                "allFocusMatchedSelected": all(t["focusMatchesSelected"] for t in roving_trace),
                "trace": roving_trace,
                "focusRing": focus_ring_check,
                "closedOnEscape": settings_closed_on_esc,
            }

            # 2B. Settings focus restoration when opened via Control+, from focused pill input
            page.goto(f"{BASE_URL}/?scene=ps_idle_light&clean=1", wait_until="networkidle", timeout=20000)
            page.wait_for_timeout(300)
            page.locator(".skydive-bar-input").first.focus()
            page.keyboard.press("Control+,")
            page.wait_for_timeout(250)
            opened_via_hotkey = page.evaluate("() => Boolean(document.querySelector('dialog')?.matches(':modal'))")
            page.keyboard.press("Escape")
            page.wait_for_timeout(250)
            restored_after_settings = page.evaluate("""() => {
              const ae = document.activeElement;
              return {
                closed: !document.querySelector('dialog[open]'),
                activeTag: ae ? ae.tagName : null,
                activeClass: ae ? String(ae.className || '') : null,
                restoredToTrigger: Boolean(ae && ae.classList?.contains('skydive-bar-input')),
              };
            }""")
            report["keyboardFlows"]["settingsOpenEscapeRestore"] = {
                "openedViaCtrlComma": opened_via_hotkey,
                **restored_after_settings,
            }

            # 2C. Shortcut Cheatsheet open via Control+/, Escape close + focus restoration
            page.locator(".skydive-bar-input").first.focus()
            page.keyboard.press("Control+/")
            page.wait_for_timeout(250)
            cs_opened = page.evaluate("() => Boolean(document.querySelector('dialog')?.matches(':modal'))")
            page.keyboard.press("Escape")
            page.wait_for_timeout(250)
            cs_restored = page.evaluate("""() => {
              const ae = document.activeElement;
              return {
                closed: !document.querySelector('dialog[open]'),
                activeTag: ae ? ae.tagName : null,
                activeClass: ae ? String(ae.className || '') : null,
                restoredToTrigger: Boolean(ae && ae.classList?.contains('skydive-bar-input')),
              };
            }""")
            report["keyboardFlows"]["cheatsheetOpenEscapeRestore"] = {
                "openedViaCtrlSlash": cs_opened,
                **cs_restored,
            }

            # 2D. TimelineDrawer 3-tab keyboard roving focus (ArrowRight/ArrowLeft) + Escape close
            page.goto(f"{BASE_URL}/?scene=timeline_drawer&clean=1", wait_until="networkidle", timeout=20000)
            page.wait_for_timeout(300)
            drawer_tab0 = page.locator('[data-testid="skydive-timeline-drawer"] [role="tab"]').first
            drawer_tab0.focus()
            drawer_roving = []
            for key in ["ArrowRight", "ArrowRight", "ArrowLeft"]:
                page.keyboard.press(key)
                page.wait_for_timeout(60)
                st = page.evaluate("""() => {
                  const ae = document.activeElement;
                  const sel = document.querySelector('[data-testid="skydive-timeline-drawer"] [role="tab"][aria-selected="true"]');
                  return {
                    activeText: ae ? ae.textContent.trim() : null,
                    selectedText: sel ? sel.textContent.trim() : null,
                    focusMatchesSelected: ae === sel,
                  };
                }""")
                drawer_roving.append({"key": key, **st})
            # Check Tab traversal inside drawer and Escape to close drawer
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)
            drawer_closed_on_esc = page.evaluate("() => !document.querySelector('[data-testid=\"skydive-timeline-drawer\"]')")
            report["keyboardFlows"]["timelineDrawerKeyboard"] = {
                "rovingTabsSupported": all(t["focusMatchesSelected"] for t in drawer_roving) and drawer_roving[0]["selectedText"] != "Routines",
                "trace": drawer_roving,
                "closedOnEscape": drawer_closed_on_esc,
            }

            # 2E. SafetyConfirmPopover keyboard focus (Deny default) + Tab + Escape
            page.goto(f"{BASE_URL}/?scene=safety_confirm&clean=1", wait_until="networkidle", timeout=20000)
            page.wait_for_timeout(300)
            safety_initial = page.evaluate("""() => {
              const ae = document.activeElement;
              const d = document.querySelector('dialog');
              return {
                isModal: d ? d.matches(':modal') : false,
                initialFocusText: ae ? ae.textContent.trim() : null,
                initialFocusIsDeny: Boolean(ae && ae.textContent.trim() === 'Deny'),
              };
            }""")
            page.keyboard.press("Tab")
            page.wait_for_timeout(60)
            safety_after_tab = page.evaluate("() => document.activeElement ? document.activeElement.textContent.trim() : null")
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)
            safety_closed = page.evaluate("() => !document.querySelector('[data-testid=\"skydive-safety-confirm-card\"]')")
            report["keyboardFlows"]["safetyConfirmKeyboard"] = {
                **safety_initial,
                "afterTabText": safety_after_tab,
                "closedOnEscape": safety_closed,
            }

            # 2F. Onboarding Wizard keyboard navigation (Steps 1 -> 2 -> 3 + Escape)
            page.goto(f"{BASE_URL}/?scene=onboarding&clean=1", wait_until="networkidle", timeout=20000)
            page.wait_for_timeout(300)
            ob_is_modal = page.evaluate("() => Boolean(document.querySelector('dialog')?.matches(':modal'))")
            page.locator('dialog button:has-text("Continue")').first.focus()
            page.keyboard.press("Enter")
            page.wait_for_timeout(200)
            step2_ok = page.evaluate("() => document.querySelector('dialog')?.innerText.includes('Step 2 of 3') || false")
            page.locator('dialog button:has-text("Continue")').first.focus()
            page.keyboard.press("Enter")
            page.wait_for_timeout(200)
            step3_ok = page.evaluate("() => document.querySelector('dialog')?.innerText.includes('Step 3 of 3') || false")
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)
            ob_closed_esc = page.evaluate("() => !document.querySelector('dialog[open]')")
            report["keyboardFlows"]["onboardingKeyboard"] = {
                "isModal": ob_is_modal,
                "step2ViaEnter": step2_ok,
                "step3ViaEnter": step3_ok,
                "closedOnEscape": ob_closed_esc,
            }

            # ================================================================
            # 3. ARIA Live Region Audit (SkydiveA11yAnnouncer)
            # ================================================================
            page.goto(f"{BASE_URL}/?scene=safety_confirm&clean=1", wait_until="networkidle", timeout=20000)
            page.wait_for_timeout(350)
            live_info = page.evaluate("""() => {
              const polite = Array.from(document.querySelectorAll('[aria-live="polite"]')).map(el => ({
                role: el.getAttribute('role'),
                atomic: el.getAttribute('aria-atomic'),
                text: (el.textContent || '').trim(),
              }));
              const assertive = Array.from(document.querySelectorAll('[aria-live="assertive"]')).map(el => ({
                role: el.getAttribute('role'),
                atomic: el.getAttribute('aria-atomic'),
                text: (el.textContent || '').trim(),
              }));
              return { polite, assertive };
            }""")
            report["ariaLive"] = live_info

            # ================================================================
            # 4. prefers-reduced-motion: reduce Audit across all animated surfaces
            # ================================================================
            ctx_rm = browser.new_context(
                viewport={"width": 1440, "height": 900},
                device_scale_factor=2,
                reduced_motion="reduce",
            )
            p_rm = ctx_rm.new_page()
            rm_scenes = [
                ("orb_listening", "orb_listening"),
                ("orb_acting", "orb_acting"),
                ("ps_voice_light", "ps_voice_light"),
                ("ps_bud_submit", "ps_bud_submit"),
                ("guide_callouts", "guide_callouts"),
                ("guide_spotlight", "guide_spotlight"),
            ]
            for key, scene_id in rm_scenes:
                p_rm.goto(f"{BASE_URL}/?scene={scene_id}&clean=1", wait_until="networkidle", timeout=20000)
                p_rm.wait_for_timeout(350)
                rm_check = p_rm.evaluate("""() => {
                  const runningAnims = [];
                  const targets = document.querySelectorAll(
                    '.skydive-root, .skydive-root *, [data-testid^="skydive-"], [data-testid^="skydive-"] *'
                  );
                  for (const el of targets) {
                    const cs = getComputedStyle(el);
                    if (cs.animationName && cs.animationName !== 'none') {
                      runningAnims.push({
                        className: String(el.className || '').slice(0, 60),
                        testId: el.getAttribute('data-testid'),
                        animationName: cs.animationName,
                        duration: cs.animationDuration,
                        iterationCount: cs.animationIterationCount,
                      });
                    }
                  }
                  // Verify sketch SVG paths aren't hidden (stroke-dashoffset !== stroke-dasharray or opacity === 0)
                  const hiddenSketches = [];
                  for (const el of document.querySelectorAll('.skydive-sketch-stroke, .skydive-arrow-stroke, .skydive-highlight-spotlight-mask')) {
                    const cs = getComputedStyle(el);
                    if (parseFloat(cs.opacity) < 0.5) {
                      hiddenSketches.push({ cls: String(el.className), opacity: cs.opacity });
                    }
                    if (cs.strokeDasharray && cs.strokeDasharray !== 'none' && cs.strokeDashoffset === cs.strokeDasharray) {
                      hiddenSketches.push({ cls: String(el.className), dasharray: cs.strokeDasharray, dashoffset: cs.strokeDashoffset });
                    }
                  }
                  return {
                    prefersReducedMotionMatches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
                    runningAnimationCount: runningAnims.length,
                    runningAnims,
                    hiddenSketches,
                  };
                }""")
                report["reducedMotion"][key] = rm_check
                if scene_id == "guide_spotlight":
                    p_rm.screenshot(path=str(A11Y_DIR / "reduced_motion_guide_spotlight.png"))
                print(
                    f"[ReducedMotion] {key:18s} | activeAnims={rm_check['runningAnimationCount']} "
                    f"hiddenSketches={len(rm_check['hiddenSketches'])}"
                )
            ctx_rm.close()
            ctx.close()
            browser.close()

    finally:
        try:
            os.killpg(os.getpgid(server.pid), 9)
        except Exception:
            try:
                server.kill()
            except Exception:
                pass

    (A11Y_DIR / "wcag_audit_results.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print("A11Y AUDIT COMPLETE -> qa/a11y/wcag_audit_results.json")
    print(f"Console errors: {len(report['consoleErrors'])}, Page errors: {len(report['pageErrors'])}")


if __name__ == "__main__":
    main()
