#!/usr/bin/env python3
"""
LibreDive Wave 9 Live Chrome MV3 Extension <-> Live Wired Daemon (/ws/browser) Playwright Driver
Loads the real built MV3 extension (apps/chrome-extension/dist) in real Chromium,
points it at live wired daemon ws://127.0.0.1:43194/ws/browser, and verifies:
1. Live /ws/browser connection & GET /api/browser DOM snapshot sync
2. 100% redaction of password, credit card, CVV, and SSN fields ([REDACTED]) + browser-ext:* BlackoutZones
3. Shadow-DOM Privacy Blackout Curtain rendered over all 4 sensitive fields
4. Banking domain blackout (https://online.chase.com/accounts via local Playwright route interception)
5. Live extension DOM action execution (type + click) mutating real DOM input & button counter
6. Extension popup.html status rendering
"""

import json
import os
import shutil
import tempfile
import time
import urllib.error
import urllib.request
from playwright.sync_api import sync_playwright

EXT_DIR = os.environ.get(
    "LIBREDIVE_EXT_DIR",
    "/home/antigravity/skydive-alt/libredive/apps/chrome-extension/dist",
)
DAEMON_PORT = int(os.environ.get("LIBREDIVE_DAEMON_PORT", "43194"))
DAEMON_HTTP = f"http://127.0.0.1:{DAEMON_PORT}"
AUTH_TOKEN = os.environ.get("LIBREDIVE_AUTH_TOKEN", "")
TEST_PAGE_URL = os.environ.get("LIBREDIVE_TEST_PAGE_URL", "http://127.0.0.1:43188/")
ARTIFACTS_DIR = os.environ.get(
    "LIBREDIVE_QA_ARTIFACTS",
    "/home/antigravity/skydive-alt/libredive/qa/e2e/artifacts",
)

SECRETS = [
    "SuperSecretPass!99",
    "4111-2222-3333-4444",
    "842",
    "123-45-6789",
]

os.makedirs(ARTIFACTS_DIR, exist_ok=True)


def auth_headers():
    return {"Authorization": f"Bearer {AUTH_TOKEN}"} if AUTH_TOKEN else {}


def http_json(url: str, auth: bool = True):
    req = urllib.request.Request(url, headers=auth_headers() if auth else {})
    with urllib.request.urlopen(req, timeout=5) as r:
        return json.loads(r.read().decode("utf-8"))


def http_text(url: str, auth: bool = True):
    req = urllib.request.Request(url, headers=auth_headers() if auth else {})
    with urllib.request.urlopen(req, timeout=5) as r:
        return r.read().decode("utf-8")


def run():
    results = {
        "checks": {},
        "details": {},
        "console_errors": [],
        "page_errors": [],
    }

    # Verify unauthenticated GET /api/browser returns 401
    unauth_browser_401 = False
    try:
        urllib.request.urlopen(f"{DAEMON_HTTP}/api/browser", timeout=5)
    except urllib.error.HTTPError as e:
        unauth_browser_401 = e.code == 401
    results["checks"]["unauth_api_browser_401"] = unauth_browser_401

    user_data_dir = tempfile.mkdtemp(prefix="libredive-mv3-e2e-")
    try:
        with sync_playwright() as p:
            context = p.chromium.launch_persistent_context(
                user_data_dir,
                headless=False,
                args=[
                    "--headless=new",
                    "--no-sandbox",
                    "--disable-dev-shm-usage",
                    f"--disable-extensions-except={EXT_DIR}",
                    f"--load-extension={EXT_DIR}",
                ],
                viewport={"width": 1280, "height": 800},
            )

            # Intercept https://online.chase.com/** locally so banking-domain privacy shield is tested with 0 external traffic
            context.route(
                "https://online.chase.com/**",
                lambda route: route.fulfill(
                    status=200,
                    content_type="text/html; charset=utf-8",
                    body="""<!doctype html><html><head><title>Chase Online Banking</title></head>
                    <body style="background:#0f172a;color:#fff;font-family:system-ui;padding:40px">
                      <h1>Chase Online Banking</h1>
                      <p>Checking Balance: $99,123.45</p>
                      <button id="wire-btn">Send Wire Transfer</button>
                    </body></html>""",
                ),
            )

            # Wait for MV3 service worker to boot
            sw = None
            if len(context.service_workers) > 0:
                sw = context.service_workers[0]
            else:
                try:
                    sw = context.wait_for_event("serviceworker", timeout=10000)
                except Exception:
                    sw = context.service_workers[0] if context.service_workers else None

            results["checks"]["mv3_service_worker_loaded"] = sw is not None
            ext_id = sw.url.split("/")[2] if sw else None
            results["details"]["extensionId"] = ext_id

            # Open extension popup.html to configure daemon port + Bearer auth token & connect cleanly
            popup_page = context.new_page()
            popup_page.on(
                "console",
                lambda m: results["console_errors"].append(f"[popup] {m.text}")
                if m.type == "error"
                else None,
            )
            popup_page.on("pageerror", lambda e: results["page_errors"].append(f"[popup] {e}"))

            if ext_id:
                popup_page.goto(f"chrome-extension://{ext_id}/popup.html", wait_until="domcontentloaded")
                time.sleep(0.5)
                popup_reconnect = popup_page.evaluate(
                    f"""async () => {{
                    await chrome.storage.local.set({{
                        libredive_daemon_port: {DAEMON_PORT},
                        libredive_daemon_auth_token: {json.dumps(AUTH_TOKEN)},
                        libredive_privacy_shield_enabled: true,
                    }});
                    await new Promise((resolve) => {{
                        chrome.runtime.sendMessage({{ type: 'LIBREDIVE_SET_AUTH_TOKEN', token: {json.dumps(AUTH_TOKEN)} }}, (r) => resolve(r));
                    }});
                    return await new Promise((resolve) => {{
                        chrome.runtime.sendMessage({{ type: 'LIBREDIVE_RECONNECT_DAEMON' }}, (resp) => resolve(resp));
                    }});
                }}"""
                )
                results["details"]["popupReconnect"] = popup_reconnect

            # Wait for live daemon GET /api/browser to show connectedClients >= 1
            browser_api = {}
            for _ in range(30):
                browser_api = http_json(f"{DAEMON_HTTP}/api/browser")
                if browser_api.get("connectedClients", 0) >= 1:
                    break
                time.sleep(0.2)
            results["checks"]["extension_connected_to_live_ws_browser"] = (
                browser_api.get("connectedClients", 0) >= 1
            )

            # Open interactive test page with 4 sensitive fields (password, CC, CVV, SSN)
            page = context.new_page()
            page.on(
                "console",
                lambda m: results["console_errors"].append(f"[page] {m.text}")
                if m.type == "error"
                else None,
            )
            page.on("pageerror", lambda e: results["page_errors"].append(f"[page] {e}"))

            page.goto(TEST_PAGE_URL, wait_until="networkidle")
            page.bring_to_front()
            time.sleep(0.6)

            # Trigger explicit active-tab scan via extension popup/runtime so DOM snapshot pushes to daemon
            if ext_id:
                scan_resp = popup_page.evaluate(
                    """async () => {
                    return await new Promise((resolve) => {
                        chrome.runtime.sendMessage({ type: 'LIBREDIVE_SCAN_ACTIVE_TAB' }, (resp) => resolve(resp));
                    });
                }"""
                )
                results["details"]["scanResp"] = scan_resp

            # Poll GET /api/browser until latestSnapshot arrives
            snap = None
            for _ in range(25):
                browser_api = http_json(f"{DAEMON_HTTP}/api/browser")
                if browser_api.get("latestSnapshot") and browser_api["latestSnapshot"].get("url", "").startswith(TEST_PAGE_URL):
                    snap = browser_api["latestSnapshot"]
                    break
                time.sleep(0.2)

            results["checks"]["daemon_received_dom_snapshot"] = snap is not None
            elements = snap.get("elements", []) if snap else []
            element_names = [e.get("name", "") for e in elements]
            sensitive_els = [e for e in elements if e.get("isSensitive")]
            results["checks"]["interactive_elements_extracted"] = (
                len(elements) >= 6
                and any("Submit Note" in n or "Action Button" in n for n in element_names)
            )
            results["checks"]["all_4_sensitive_fields_flagged"] = len(sensitive_els) >= 4

            # Verify ZERO raw secrets leaked in /api/browser, /api/state, /api/settings AND sensitive values are [REDACTED]
            raw_browser_txt = http_text(f"{DAEMON_HTTP}/api/browser")
            raw_state_txt = http_text(f"{DAEMON_HTTP}/api/state")
            raw_settings_txt = http_text(f"{DAEMON_HTTP}/api/settings")
            leaked = []
            for s in SECRETS:
                if s in raw_browser_txt:
                    leaked.append(f"/api/browser:{s}")
                if s in raw_state_txt:
                    leaked.append(f"/api/state:{s}")
                if s in raw_settings_txt:
                    leaked.append(f"/api/settings:{s}")
            all_redacted_vals = all(
                (e.get("value") in ("[REDACTED]", None, "")) for e in sensitive_els
            )
            results["checks"]["zero_sensitive_values_leaked_to_daemon"] = (
                len(leaked) == 0 and all_redacted_vals and len(sensitive_els) >= 4
            )
            results["details"]["leakedSecrets"] = leaked
            results["details"]["sensitiveElements"] = [
                {"id": e.get("id"), "name": e.get("name"), "role": e.get("role"), "value": e.get("value"), "isSensitive": e.get("isSensitive")}
                for e in sensitive_els
            ]

            # Verify browser-ext:* BlackoutZones merged into daemon settings!
            settings_json = json.loads(raw_settings_txt)
            browser_zones = [
                z for z in settings_json.get("blackoutZones", [])
                if str(z.get("id", "")).startswith("browser-ext:")
            ]
            results["checks"]["browser_ext_blackout_zones_in_daemon"] = len(browser_zones) >= 4
            results["details"]["browserExtZonesCount"] = len(browser_zones)

            # Verify Shadow-DOM Privacy Blackout Curtain rendered on the live Chromium page!
            curtain_info = page.evaluate(
                """() => {
                const host = document.getElementById('libredive-extension-overlay-host');
                if (!host || !host.shadowRoot) return { hasHost: false, boxCount: 0 };
                const boxes = host.shadowRoot.querySelectorAll('.ld-blackout-box');
                return {
                    hasHost: true,
                    boxCount: boxes.length,
                    chips: Array.from(host.shadowRoot.querySelectorAll('.ld-blackout-chip')).map(el => el.textContent),
                };
            }"""
            )
            results["checks"]["shadow_dom_blackout_curtain_rendered"] = (
                curtain_info.get("hasHost") and curtain_info.get("boxCount", 0) >= 4
            )
            results["details"]["curtainInfo"] = curtain_info
            page.screenshot(path=os.path.join(ARTIFACTS_DIR, "wave9_extension_blackout_curtain.png"))

            # P1-R4-1: Verify LIVE bidirectional daemon -> /ws/browser -> Chromium tab via POST /api/browser/action!
            def http_post_json(url: str, payload: dict):
                headers = {"Content-Type": "application/json", **auth_headers()}
                req = urllib.request.Request(
                    url,
                    data=json.dumps(payload).encode("utf-8"),
                    headers=headers,
                    method="POST",
                )
                try:
                    with urllib.request.urlopen(req, timeout=8) as r:
                        return r.status, json.loads(r.read().decode("utf-8"))
                except urllib.error.HTTPError as e:
                    return e.code, json.loads(e.read().decode("utf-8"))

            tab_id = snap.get("tabId") if snap else None
            s_type, r_type = http_post_json(
                f"{DAEMON_HTTP}/api/browser/action",
                {
                    "tabId": tab_id,
                    "mode": "act",
                    "action": {"kind": "type", "selector": "#note-input", "text": "Hello from LibreDive Bridge!"},
                },
            )
            s_sel, r_sel = http_post_json(
                f"{DAEMON_HTTP}/api/browser/action",
                {
                    "tabId": tab_id,
                    "mode": "act",
                    "action": {"kind": "select_option", "selector": "#priority-select", "value": "high"},
                },
            )
            s_click, r_click = http_post_json(
                f"{DAEMON_HTTP}/api/browser/action",
                {
                    "tabId": tab_id,
                    "mode": "act",
                    "action": {"kind": "click", "selector": "#submit-note-btn"},
                },
            )
            # Also verify Guide Mode 403 hard-block on POST /api/browser/action!
            s_guide, r_guide = http_post_json(
                f"{DAEMON_HTTP}/api/browser/action",
                {
                    "tabId": tab_id,
                    "mode": "guide",
                    "action": {"kind": "click", "selector": "#submit-note-btn"},
                },
            )

            time.sleep(0.25)
            dom_after = page.evaluate(
                """() => ({
                noteVal: document.getElementById('note-input')?.value || '',
                priorityVal: document.getElementById('priority-select')?.value || '',
                clickCount: Number(document.getElementById('click-count')?.textContent || '0'),
                lastSubmitted: document.getElementById('last-submitted')?.textContent || '',
            })"""
            )
            results["checks"]["daemon_bidirectional_browser_action_200"] = (
                s_type == 200 and r_type.get("ok") is True
                and s_sel == 200 and r_sel.get("ok") is True
                and s_click == 200 and r_click.get("ok") is True
            )
            results["checks"]["extension_dom_type_and_click_executed"] = (
                dom_after["noteVal"] == "Hello from LibreDive Bridge!"
                and dom_after["priorityVal"] == "high"
                and dom_after["clickCount"] == 1
                and "Hello from LibreDive Bridge! [high]" in dom_after["lastSubmitted"]
            )
            results["checks"]["daemon_browser_action_guide_mode_403"] = (
                s_guide == 403 and r_guide.get("blockedBySafety") is True
            )
            results["details"]["domExecRes"] = {
                "type": {"status": s_type, "body": r_type},
                "select": {"status": s_sel, "body": r_sel},
                "click": {"status": s_click, "body": r_click},
                "guideBlock": {"status": s_guide, "body": r_guide},
            }
            results["details"]["domAfter"] = dom_after

            # Also verify popup.html renders Connected status & element count
            if ext_id:
                popup_page.reload(wait_until="domcontentloaded")
                time.sleep(0.4)
                popup_text = popup_page.evaluate("() => document.body.innerText")
                results["checks"]["popup_shows_connected_status"] = (
                    "Connected" in popup_text or str(DAEMON_PORT) in popup_text
                )
                results["details"]["popupText"] = popup_text[:300]
                popup_page.screenshot(path=os.path.join(ARTIFACTS_DIR, "wave9_extension_popup.png"))

            # P2-R4-2: Navigate to /clean (no sensitive fields) and verify stale browser-ext:* BlackoutZones are cleared!
            page.goto(f"{TEST_PAGE_URL}clean", wait_until="networkidle")
            page.bring_to_front()
            time.sleep(0.6)
            stale_zones_after_clean = None
            for _ in range(15):
                st = http_json(f"{DAEMON_HTTP}/api/settings")
                stale_zones_after_clean = [
                    z for z in st.get("blackoutZones", [])
                    if str(z.get("id", "")).startswith("browser-ext:")
                ]
                if len(stale_zones_after_clean) == 0:
                    break
                time.sleep(0.2)
            results["checks"]["stale_browser_ext_zones_cleared_on_clean_page"] = (
                stale_zones_after_clean is not None and len(stale_zones_after_clean) == 0
            )
            results["details"]["browserExtZonesAfterClean"] = len(stale_zones_after_clean or [])

            # P2-R4-3: Passive Banking Domain Navigation (https://online.chase.com/accounts)
            # WITHOUT clicking Scan Page -> verify daemon /api/browser automatically receives pageBlackedOut=true
            # AND POST /api/browser/action is hard-blocked with HTTP 403!
            bank_page = context.new_page()
            bank_page.goto("https://online.chase.com/accounts", wait_until="networkidle")
            bank_page.bring_to_front()
            time.sleep(0.7)

            bank_curtain = bank_page.evaluate(
                """() => {
                const host = document.getElementById('libredive-extension-overlay-host');
                if (!host || !host.shadowRoot) return { hasHost: false, hasBanner: false, bannerText: '' };
                const banner = host.shadowRoot.querySelector('[data-testid="libredive-domain-blackout"]');
                return {
                    hasHost: true,
                    hasBanner: Boolean(banner),
                    bannerText: banner ? banner.textContent : '',
                };
            }"""
            )
            passive_bank_snap = None
            for _ in range(20):
                bapi = http_json(f"{DAEMON_HTTP}/api/browser")
                ls = bapi.get("latestSnapshot")
                if ls and "chase.com" in str(ls.get("url", "")) and ls.get("pageBlackedOut") is True:
                    passive_bank_snap = ls
                    break
                time.sleep(0.2)

            s_bank_act, r_bank_act = http_post_json(
                f"{DAEMON_HTTP}/api/browser/action",
                {
                    "mode": "act",
                    "action": {"kind": "click", "selector": "#wire-btn"},
                },
            )
            bank_page.screenshot(path=os.path.join(ARTIFACTS_DIR, "wave9_extension_banking_blackout.png"))

            results["checks"]["banking_domain_blackout_banner_rendered"] = bool(
                bank_curtain.get("hasBanner")
            )
            results["checks"]["banking_domain_passive_push_to_daemon"] = (
                passive_bank_snap is not None
                and passive_bank_snap.get("pageBlackedOut") is True
                and len(passive_bank_snap.get("elements", [])) == 0
            )
            results["checks"]["banking_domain_browser_action_blocked_403"] = (
                s_bank_act == 403 and r_bank_act.get("blockedBySafety") is True
            )
            results["details"]["bankCurtain"] = bank_curtain
            results["details"]["passiveBankSnap"] = passive_bank_snap
            results["details"]["bankActionBlock"] = {"status": s_bank_act, "body": r_bank_act}

            context.close()
    finally:
        shutil.rmtree(user_data_dir, ignore_errors=True)

    results["zero_console_errors"] = len(results["console_errors"]) == 0
    results["zero_page_errors"] = len(results["page_errors"]) == 0
    results["passed"] = all(results["checks"].values())
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    run()
