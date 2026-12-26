#!/usr/bin/env python3
"""
LibreDive Wave 5/6 Playwright Chromium E2E Driver (Journeys H & I UI checks)
Invoked by qa/e2e/e2e_wave5_features.mjs against live web-sandbox + live wired daemon (--demo-mcp).
"""

import json
import os
import sys
import time
from playwright.sync_api import sync_playwright

SANDBOX_URL = os.environ.get("LIBREDIVE_SANDBOX_URL", "http://127.0.0.1:43194")
DAEMON_WS = os.environ.get("LIBREDIVE_DAEMON_WS", "ws://127.0.0.1:43193/ws")
ARTIFACTS_DIR = os.environ.get(
    "LIBREDIVE_QA_ARTIFACTS",
    "/home/antigravity/skydive-alt/libredive/qa/e2e/artifacts",
)

os.makedirs(ARTIFACTS_DIR, exist_ok=True)


def shot(page, name: str):
    path = os.path.join(ARTIFACTS_DIR, name)
    page.screenshot(path=path)
    return path


def run_all():
    results = {
        "journeys": {},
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
        context = browser.new_context(viewport={"width": 1280, "height": 800})
        page = context.new_page()
        page.set_default_timeout(7000)

        page.on(
            "console",
            lambda msg: results["console_errors"].append(msg.text)
            if msg.type == "error"
            else None,
        )
        page.on("pageerror", lambda err: results["page_errors"].append(str(err)))

        # =====================================================================
        # JOURNEY H: Onboarding Wizard 3-Step Flow + WCAG A11y Announcer + Arrow-Key Settings Tabs
        # =====================================================================
        jh = {"checks": {}, "notes": [], "details": {}}
        try:
            # 1) Onboarding Wizard (?scene=onboarding)
            page.goto(f"{SANDBOX_URL}/?scene=onboarding", wait_until="networkidle")
            wizard = page.locator('[data-testid="skydive-onboarding-wizard"]')
            wizard.wait_for(state="visible", timeout=8000)

            step1_info = page.evaluate(
                """() => {
                const d = document.querySelector('dialog.skydive-native-dialog');
                return {
                    isModal: d ? d.matches(':modal') : null,
                    step1Visible: Boolean(document.querySelector('[data-testid="skydive-onboarding-step-1"]')),
                    engineCards: document.querySelectorAll('[data-testid^="skydive-onboarding-engine-"]').length,
                };
            }"""
            )
            jh["checks"]["onboarding_is_true_modal"] = bool(step1_info["isModal"])
            jh["checks"]["onboarding_step1_visible"] = bool(
                step1_info["step1Visible"] and step1_info["engineCards"] >= 3
            )
            jh["screenshot_onboarding"] = shot(page, "wave5_onboarding_wizard.png")

            # Click Continue -> Step 2
            wizard.locator("button", has_text="Continue").click()
            page.locator('[data-testid="skydive-onboarding-step-2"]').wait_for(state="visible", timeout=4000)
            vad_badge_visible = page.locator('[data-testid="skydive-onboarding-vad-badge"]').is_visible()
            jh["checks"]["onboarding_step2_and_vad_visible"] = vad_badge_visible

            # Click Continue -> Step 3
            wizard.locator("button", has_text="Continue").click()
            page.locator('[data-testid="skydive-onboarding-step-3"]').wait_for(state="visible", timeout=4000)
            starter_count = page.locator('[data-testid^="skydive-starter-prompt-"]').count()
            jh["checks"]["onboarding_step3_and_starters_visible"] = starter_count >= 3

            # Test Back -> Step 2 -> Continue -> Close
            wizard.locator("button", has_text="Back").click()
            page.locator('[data-testid="skydive-onboarding-step-2"]').wait_for(state="visible", timeout=4000)
            jh["checks"]["onboarding_back_navigation"] = True

            page.locator('[aria-label="Close onboarding wizard"]').click()
            time.sleep(0.25)
            jh["checks"]["onboarding_closes_cleanly"] = (
                page.locator('[data-testid="skydive-onboarding-wizard"]').count() == 0
            )
            jh["details"]["step1_info"] = step1_info
            jh["details"]["starter_count"] = starter_count

            # 2) WCAG 2.2 AA SkydiveA11yAnnouncer live announcements
            page.goto(SANDBOX_URL, wait_until="networkidle")
            page.wait_for_selector('[data-testid="skydive-expanded-bar"]', timeout=8000)

            announcer_dom = page.evaluate(
                """() => {
                const polite = document.querySelector('[data-testid="skydive-a11y-polite"]');
                const assertive = document.querySelector('[data-testid="skydive-a11y-assertive"]');
                return {
                    hasPolite: Boolean(polite && polite.getAttribute('aria-live') === 'polite'),
                    hasAssertive: Boolean(assertive && assertive.getAttribute('aria-live') === 'assertive'),
                    initialPolite: polite ? polite.textContent : '',
                    initialAssertive: assertive ? assertive.textContent : '',
                };
            }"""
            )
            jh["checks"]["a11y_live_regions_mounted"] = (
                announcer_dom["hasPolite"] and announcer_dom["hasAssertive"]
            )

            # Trigger an action + safety confirm to verify polite & assertive announcements populate!
            pill_input = page.locator('[data-testid="skydive-expanded-bar"] input').first
            pill_input.click()
            pill_input.fill("Overlay 5-day hike elevation bands")
            pill_input.press("Enter")

            polite_texts = set()
            for _ in range(20):
                txt = page.evaluate(
                    "() => document.querySelector('[data-testid=\"skydive-a11y-polite\"]')?.textContent?.trim() || ''"
                )
                if txt:
                    polite_texts.add(txt)
                time.sleep(0.1)

            # Now trigger SafetyConfirmPopover to test assertive live region!
            pill_input.click()
            pill_input.fill("Send email to Leah")
            pill_input.press("Enter")
            page.locator('[data-testid="skydive-safety-confirm-card"]').wait_for(state="visible", timeout=6000)
            time.sleep(0.2)
            assertive_confirm = page.evaluate(
                "() => document.querySelector('[data-testid=\"skydive-a11y-assertive\"]')?.textContent?.trim() || ''"
            )
            page.locator('[data-testid="skydive-safety-confirm-card"] button', has_text="Deny").click()
            time.sleep(0.2)

            jh["checks"]["a11y_polite_announced_activity"] = len(polite_texts) >= 1
            jh["checks"]["a11y_assertive_announced_safety"] = len(assertive_confirm) > 0
            jh["details"]["a11y"] = {
                "announcer_dom": announcer_dom,
                "polite_samples": sorted(list(polite_texts))[:5],
                "assertive_confirm": assertive_confirm,
            }

            # 3) WAI-ARIA Arrow-Key Tab Navigation in Settings Panel
            page.goto(f"{SANDBOX_URL}/?scene=settings_general", wait_until="networkidle")
            panel = page.locator('[data-testid="skydive-settings-panel"]')
            panel.wait_for(state="visible", timeout=8000)

            tabs = panel.locator('[role="tab"]')
            tab_count = tabs.count()
            jh["checks"]["settings_has_5_tabs"] = tab_count == 5

            # Focus first tab (Skydive) and press ArrowRight twice -> should land on Safety & Privacy (index 2),
            # then ArrowLeft once -> Models & Providers (index 1)!
            tabs.nth(0).focus()
            time.sleep(0.1)
            page.keyboard.press("ArrowRight")
            time.sleep(0.15)
            after_right1 = page.evaluate(
                """() => {
                const active = document.querySelector('[data-testid="skydive-settings-panel"] [role="tab"][aria-selected="true"]');
                return {
                    label: active ? active.textContent?.trim() : '',
                    hasProvidersPanel: Boolean(document.querySelector('[data-testid="skydive-tab-providers"]')),
                };
            }"""
            )
            page.keyboard.press("ArrowRight")
            time.sleep(0.15)
            after_right2 = page.evaluate(
                """() => {
                const active = document.querySelector('[data-testid="skydive-settings-panel"] [role="tab"][aria-selected="true"]');
                return {
                    label: active ? active.textContent?.trim() : '',
                    hasSafetyPanel: Boolean(document.querySelector('[data-testid="skydive-tab-safety"]')),
                };
            }"""
            )
            page.keyboard.press("ArrowLeft")
            time.sleep(0.15)
            after_left = page.evaluate(
                """() => {
                const active = document.querySelector('[data-testid="skydive-settings-panel"] [role="tab"][aria-selected="true"]');
                return {
                    label: active ? active.textContent?.trim() : '',
                    hasProvidersPanel: Boolean(document.querySelector('[data-testid="skydive-tab-providers"]')),
                };
            }"""
            )
            jh["checks"]["settings_arrow_key_tab_navigation"] = (
                after_right1["hasProvidersPanel"]
                and after_right2["hasSafetyPanel"]
                and after_left["hasProvidersPanel"]
            )
            jh["details"]["arrow_nav"] = {
                "tab_count": tab_count,
                "after_right1": after_right1,
                "after_right2": after_right2,
                "after_left": after_left,
            }
            jh["passed"] = all(jh["checks"].values())
        except Exception as exc:
            jh["passed"] = False
            jh["error"] = str(exc)
        results["journeys"]["H_onboarding_a11y_keyboard"] = jh

        # =====================================================================
        # JOURNEY I (UI): Timeline Drawer (?scene=timeline_drawer) + Settings Tab 5 (?scene=settings_tools)
        # =====================================================================
        ji_ui = {"checks": {}, "notes": [], "details": {}}
        try:
            # 1) Timeline & Routines Drawer scene
            page.goto(f"{SANDBOX_URL}/?scene=timeline_drawer", wait_until="networkidle")
            drawer = page.locator('[data-testid="skydive-timeline-drawer"]')
            drawer.wait_for(state="visible", timeout=8000)

            # Check initial timeline/routines/tools tabs inside drawer
            drawer_init = page.evaluate(
                """() => ({
                drawerVisible: Boolean(document.querySelector('[data-testid="skydive-timeline-drawer"]')),
                timelineSteps: document.querySelectorAll('[data-testid^="skydive-timeline-step-"]').length,
                routines: document.querySelectorAll('[data-testid^="skydive-routine-"]').length,
                tabs: Array.from(document.querySelectorAll('[data-testid="skydive-timeline-drawer"] [role="tab"]')).map(el => el.textContent?.trim()),
            })"""
            )
            ji_ui["screenshot_timeline"] = shot(page, "wave5_timeline_drawer.png")

            # Click through Routines, Timeline, Tools tabs inside drawer to verify all 3 sub-views!
            tab_timeline = drawer.locator('[role="tab"]', has_text="Timeline").first
            if tab_timeline.count() > 0:
                tab_timeline.click()
                time.sleep(0.2)
            timeline_steps = page.locator('[data-testid^="skydive-timeline-step-"]').count()
            undo_btn_visible = drawer.locator("button", has_text="Undo").count() >= 1

            tab_routines = drawer.locator('[role="tab"]', has_text="Routines").first
            if tab_routines.count() > 0:
                tab_routines.click()
                time.sleep(0.2)
            routines_count = page.locator('[data-testid^="skydive-routine-"]').count()

            tab_tools = drawer.locator('[role="tab"]', has_text="Tools").first
            if tab_tools.count() > 0:
                tab_tools.click()
                time.sleep(0.2)
            shell_card_visible = page.locator('[data-testid="skydive-shell-fastpath-card"]').is_visible()

            ji_ui["checks"]["timeline_drawer_visible"] = drawer_init["drawerVisible"]
            ji_ui["checks"]["timeline_waterfall_steps_rendered"] = timeline_steps >= 1
            ji_ui["checks"]["timeline_undo_button_present"] = undo_btn_visible
            ji_ui["checks"]["routines_tab_rendered"] = routines_count >= 1
            ji_ui["checks"]["tools_tab_shell_fastpath_rendered"] = shell_card_visible
            ji_ui["details"]["drawer"] = {
                "init": drawer_init,
                "timeline_steps": timeline_steps,
                "routines_count": routines_count,
                "undo_btn_visible": undo_btn_visible,
                "shell_card_visible": shell_card_visible,
            }

            # 2) Settings Tab 5 (?scene=settings_tools) + runtime MCP add/remove form
            page.goto(f"{SANDBOX_URL}/?scene=settings_tools", wait_until="networkidle")
            tools_tab = page.locator('[data-testid="skydive-tab-tools"]')
            tools_tab.wait_for(state="visible", timeout=8000)
            ji_ui["screenshot_settings_tools"] = shot(page, "wave5_settings_tools.png")

            mcp_before = page.locator('[data-testid^="skydive-settings-mcp-"]').count()
            add_form = page.locator('[data-testid="skydive-add-mcp-form"]')
            form_visible = add_form.is_visible()
            ji_ui["checks"]["settings_tab5_tools_visible"] = True
            ji_ui["checks"]["settings_tab5_mcp_servers_listed"] = mcp_before >= 1
            ji_ui["checks"]["settings_tab5_add_mcp_form_visible"] = form_visible

            # Test adding a server via the Settings Tab 5 UI form
            inputs = add_form.locator("input")
            input_count = inputs.count()
            if input_count >= 2:
                inputs.nth(0).fill("qa-ui-mcp")
                inputs.nth(1).fill("node")
                add_form.locator('button[type="submit"], button:has-text("Add")').first.click()
                time.sleep(0.3)
            mcp_after_add = page.locator('[data-testid^="skydive-settings-mcp-"]').count()
            ji_ui["checks"]["settings_tab5_ui_add_mcp_works"] = mcp_after_add > mcp_before

            # Test removing the newly added server via UI button
            remove_btn = page.locator('[aria-label="Remove MCP server qa-ui-mcp"]')
            if remove_btn.count() > 0:
                remove_btn.first.click()
                time.sleep(0.25)
            mcp_after_remove = page.locator('[data-testid^="skydive-settings-mcp-"]').count()
            ji_ui["checks"]["settings_tab5_ui_remove_mcp_works"] = mcp_after_remove == mcp_before

            ji_ui["details"]["settings_tools"] = {
                "mcp_before": mcp_before,
                "mcp_after_add": mcp_after_add,
                "mcp_after_remove": mcp_after_remove,
                "form_input_count": input_count,
            }
            ji_ui["passed"] = all(ji_ui["checks"].values())
        except Exception as exc:
            ji_ui["passed"] = False
            ji_ui["error"] = str(exc)
        results["journeys"]["I_timeline_routines_tools_ui"] = ji_ui

        browser.close()

    results["zero_console_errors"] = len(results["console_errors"]) == 0
    results["zero_page_errors"] = len(results["page_errors"]) == 0
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    run_all()
