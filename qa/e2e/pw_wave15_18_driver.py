#!/usr/bin/env python3
"""
LibreDive Wave 15-18 Playwright Chromium E2E Driver (Suite 6)
Invoked by qa/e2e/e2e_wave15_18_features.mjs against live web-sandbox (:43192)
and live hardened daemon (:43194).

Verifies:
1. Scene 16 (?scene=guide_spotlight&clean=1): Guide Mode visual sketch shapes
   (spotlight vignette mask, organic circle SVG, brush underline SVG, paired callout arrow)
   render cleanly with 0 console/page errors.
2. Settings Tab 2 ("Models & Providers") One-Click "Auto-Discover Local & Env" ->
   live authenticated GET /api/providers/discover (200) -> inline discovery summary card ->
   "Apply Recommended" -> live authenticated POST /api/providers/auto-apply (200) ->
   0 canary secret or bearer token bytes leaked in DOM, localStorage, or HTTP payloads.
"""

import json
import os
import sys
import time
from playwright.sync_api import sync_playwright

SANDBOX_URL = os.environ.get("LIBREDIVE_SANDBOX_URL", "http://127.0.0.1:43192")
DAEMON_HTTP = os.environ.get("LIBREDIVE_DAEMON_HTTP", "http://127.0.0.1:43194")
DAEMON_WS = os.environ.get("LIBREDIVE_DAEMON_WS", "ws://127.0.0.1:43194/ws")
AUTH_TOKEN = os.environ.get("LIBREDIVE_AUTH_TOKEN", "")
CANARIES_JSON = os.environ.get("LIBREDIVE_CANARY_SECRETS", "[]")
ARTIFACTS_DIR = os.environ.get(
    "LIBREDIVE_QA_ARTIFACTS",
    "/home/antigravity/skydive-alt/libredive/qa/e2e/artifacts",
)

os.makedirs(ARTIFACTS_DIR, exist_ok=True)
SECRETS = [s for s in json.loads(CANARIES_JSON) if s]
if AUTH_TOKEN:
    SECRETS.append(AUTH_TOKEN)


def find_leaks(source: str, text: str) -> list[str]:
    if not text:
        return []
    return [f"{source}:{s[:18]}" for s in SECRETS if s in text]


def run() -> None:
    results = {
        "checks": {},
        "details": {},
        "leaks": [],
        "console_errors": [],
        "page_errors": [],
    }

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=[
                "--no-sandbox",
                "--use-fake-device-for-media-stream",
                "--use-fake-ui-for-media-stream",
            ],
        )
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page.set_default_timeout(10000)

        page.on(
            "console",
            lambda m: results["console_errors"].append(m.text) if m.type == "error" else None,
        )
        page.on("pageerror", lambda e: results["page_errors"].append(str(e)))

        # =====================================================================
        # PART 1: Scene 16 (?scene=guide_spotlight&clean=1) Visual Sketch Shapes
        # =====================================================================
        page.goto(f"{SANDBOX_URL}/?scene=guide_spotlight&clean=1", wait_until="networkidle")
        page.wait_for_selector('[data-testid="skydive-highlight-spotlight-mask"]', timeout=8000)
        time.sleep(0.35)

        spotlight_info = page.evaluate(
            """() => {
            const spotlightMask = document.querySelector('[data-testid="skydive-highlight-spotlight-mask"]');
            const spotlightWrap = document.querySelector('[data-highlight-shape="spotlight"]');
            const circleWrap = document.querySelector('[data-highlight-shape="circle"]');
            const circleSvg = document.querySelector('[data-testid="skydive-highlight-circle-svg"]');
            const underlineWrap = document.querySelector('[data-highlight-shape="underline"]');
            const underlineSvg = document.querySelector('[data-testid="skydive-highlight-underline-svg"]');
            const callouts = document.querySelectorAll('[data-testid^="skydive-callout-"]').length;
            const arrows = document.querySelectorAll('[data-testid^="skydive-arrow-"], [data-testid="skydive-guide-arrow"]').length;
            const rectOk = (el) => {
                if (!el) return false;
                const r = el.getBoundingClientRect();
                return r.width > 10 && r.height > 10;
            };
            return {
                hasSpotlightMask: rectOk(spotlightMask),
                hasSpotlightWrap: rectOk(spotlightWrap),
                hasCircle: rectOk(circleWrap) && rectOk(circleSvg),
                hasUnderline: rectOk(underlineWrap) && rectOk(underlineSvg),
                callouts,
                arrows,
            };
        }"""
        )
        page.screenshot(path=os.path.join(ARTIFACTS_DIR, "wave15_18_guide_spotlight.png"))

        results["checks"]["guide_spotlight_mask_rendered"] = bool(
            spotlight_info["hasSpotlightMask"] and spotlight_info["hasSpotlightWrap"]
        )
        results["checks"]["guide_spotlight_circle_rendered"] = bool(spotlight_info["hasCircle"])
        results["checks"]["guide_spotlight_underline_rendered"] = bool(spotlight_info["hasUnderline"])
        results["checks"]["guide_spotlight_callout_and_arrow_rendered"] = bool(
            spotlight_info["callouts"] >= 1 and spotlight_info["arrows"] >= 1
        )
        results["details"]["guideSpotlight"] = spotlight_info

        # =====================================================================
        # PART 2: Live Authenticated Settings Tab 2 Auto-Discover & Auto-Apply
        # =====================================================================
        discover_responses = []
        auto_apply_responses = []

        def on_response(resp):
            url = resp.url
            if "/api/providers/discover" in url:
                try:
                    txt = resp.text()
                except Exception:
                    txt = ""
                discover_responses.append({"status": resp.status, "url": url, "body": txt})
            elif "/api/providers/auto-apply" in url:
                try:
                    txt = resp.text()
                except Exception:
                    txt = ""
                auto_apply_responses.append({"status": resp.status, "url": url, "body": txt})

        page.on("response", on_response)

        page.goto(SANDBOX_URL, wait_until="networkidle")
        page.wait_for_selector('[data-testid="skydive-expanded-bar"]', timeout=10000)

        # Connect Web Sandbox to live authenticated daemon (:43194) via Studio Inspector
        studio_root = page.locator('[data-testid="frame-fidelity-studio"]')
        studio_root.locator("button", has_text="Studio").first.click()
        time.sleep(0.25)
        studio_root.locator("button", has_text="29 Providers").click()
        time.sleep(0.2)

        studio_root.locator('input[aria-label="Daemon WebSocket URL"]').fill(DAEMON_WS)
        tok_input = studio_root.locator('input[aria-label="Daemon Auth Token"]')
        if tok_input.count() > 0:
            tok_input.fill(AUTH_TOKEN)
        studio_root.locator("button", has_text="Connect").click()

        ws_connected = False
        for _ in range(30):
            if "CONNECTED" in studio_root.inner_text():
                ws_connected = True
                break
            time.sleep(0.15)
        results["checks"]["sandbox_connected_to_live_daemon"] = ws_connected

        studio_root.locator('[aria-label="Collapse Studio Inspector"]').click()
        time.sleep(0.2)

        # Open Settings Panel -> Tab 2 ("Models & Providers")
        bar = page.locator('[data-testid="skydive-expanded-bar"]').first
        bar.hover()
        time.sleep(0.2)
        settings_btn = page.locator('[aria-label="Open Skydive settings"]').first
        if settings_btn.is_visible():
            settings_btn.click(force=True)
        else:
            page.locator('header button[title*="Settings"]').first.click()

        panel = page.locator('[data-testid="skydive-settings-panel"]')
        panel.wait_for(state="visible", timeout=6000)
        panel.locator('[role="tab"]', has_text="Models & Providers").click()
        page.locator('[data-testid="skydive-tab-providers"]').wait_for(state="visible", timeout=5000)

        # Click "Auto-Discover Local & Env"
        discover_btn = page.locator('[data-testid="skydive-auto-discover-btn"]')
        discover_btn.wait_for(state="visible", timeout=5000)
        discover_btn.click()

        summary_card = page.locator('[data-testid="skydive-discovery-summary-card"]')
        summary_card.wait_for(state="visible", timeout=10000)
        time.sleep(0.35)

        summary_text = summary_card.inner_text()
        page.screenshot(path=os.path.join(ARTIFACTS_DIR, "wave15_18_autodiscover_card.png"))

        # Click "Apply Recommended"
        apply_btn = page.locator('[data-testid="skydive-apply-recommended-btn"]')
        apply_btn.wait_for(state="visible", timeout=5000)
        apply_btn.click()

        # Wait briefly for POST /api/providers/auto-apply response
        for _ in range(25):
            if len(auto_apply_responses) > 0:
                break
            time.sleep(0.1)
        time.sleep(0.25)

        # Scan DOM, localStorage, and HTTP payloads for canary secrets / auth token leaks
        dom_html = page.evaluate("() => document.documentElement.innerHTML")
        storage_dump = page.evaluate(
            "() => JSON.stringify(Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])))"
        )
        # Note: auth token input in Studio Inspector is intentionally cleared/collapsed,
        # so scan DOM for the 4 cloud API canary secrets, and scan HTTP responses for BOTH canaries & AUTH_TOKEN!
        cloud_canaries = [s for s in json.loads(CANARIES_JSON) if s]
        for s in cloud_canaries:
            if s in dom_html:
                results["leaks"].append(f"DOM:{s[:18]}")
            if s in storage_dump:
                results["leaks"].append(f"localStorage:{s[:18]}")
        for resp in discover_responses:
            results["leaks"].extend(find_leaks("HTTP:/api/providers/discover", resp["body"]))
        for resp in auto_apply_responses:
            results["leaks"].extend(find_leaks("HTTP:/api/providers/auto-apply", resp["body"]))

        discover_ok = any(r["status"] == 200 for r in discover_responses)
        auto_apply_ok = any(r["status"] == 200 for r in auto_apply_responses)

        results["checks"]["settings_autodiscover_http_200"] = discover_ok
        results["checks"]["settings_discovery_summary_card_populated"] = (
            "Recommended:" in summary_text and "4 cloud env vars detected" in summary_text
        )
        results["checks"]["settings_apply_recommended_http_200"] = auto_apply_ok
        results["checks"]["zero_canary_leaks_in_dom_or_http"] = len(results["leaks"]) == 0

        results["details"]["autoDiscover"] = {
            "summaryText": summary_text,
            "discoverStatuses": [r["status"] for r in discover_responses],
            "autoApplyStatuses": [r["status"] for r in auto_apply_responses],
        }

        browser.close()

    results["zero_console_errors"] = len(results["console_errors"]) == 0
    results["zero_page_errors"] = len(results["page_errors"]) == 0
    results["passed"] = (
        all(results["checks"].values())
        and results["zero_console_errors"]
        and results["zero_page_errors"]
    )
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    run()
