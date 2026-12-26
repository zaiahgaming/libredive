#!/usr/bin/env python3
"""
Real Chromium Playwright E2E verification for LibreDive Chrome Extension (MV3).

Verifies:
1. Unpacked MV3 extension loads cleanly in real Chromium with an active Service Worker.
2. Content script injects automatically on an HTTP test page and renders Shadow DOM
   Privacy Blackout Curtains over password, credit-card, CVV, and SSN inputs.
3. LIBREDIVE_EXTRACT_DOM executes in <8ms with strict "[REDACTED]" masking and
   BlackoutZone emission (zero leaked secrets).
4. LIBREDIVE_HIGHLIGHT renders the Guide Mode highlight ring & step pill.
5. LIBREDIVE_EXECUTE_ACTION dispatches real DOM click, type, and select_option events.
6. popup.html renders cleanly with zero console/page errors and reflects live tab stats.
"""
from __future__ import annotations

import http.server
import json
import socketserver
import sys
import tempfile
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

EXT_DIST = Path(__file__).resolve().parent.parent / "dist"

TEST_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>LibreDive Checkout Test Page</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 32px; max-width: 520px; }
    .row { margin-bottom: 14px; display: flex; flex-direction: column; gap: 4px; }
    input, select, button { padding: 8px 10px; font-size: 14px; }
  </style>
</head>
<body>
  <h1>Checkout Demo</h1>
  <div class="row">
    <label for="email">Work Email</label>
    <input id="email" type="email" value="initial@example.com" />
  </div>
  <div class="row">
    <label for="pwd">Account Password</label>
    <input id="pwd" type="password" value="TopSecretPassword!99" />
  </div>
  <div class="row">
    <label for="cc">Card Number</label>
    <input id="cc" type="text" autocomplete="billing cc-number" value="4111 1111 1111 1111" />
  </div>
  <div class="row">
    <label for="cvv">CVV</label>
    <input id="cvv" name="cvv" type="text" value="842" />
  </div>
  <div class="row">
    <label for="ssn">Social Security Number</label>
    <input id="ssn" aria-label="Social Security Number" type="text" value="123-45-6789" />
  </div>
  <div class="row">
    <label for="plan">Subscription Plan</label>
    <select id="plan" aria-label="Subscription Plan">
      <option value="starter">Starter</option>
      <option value="pro">Pro</option>
      <option value="team">Team</option>
    </select>
  </div>
  <div class="row">
    <label><input id="agree" type="checkbox" /> Accept Terms</label>
  </div>
  <button id="complete-btn" type="button">Complete Order</button>
  <p id="click-log">clicks:0</p>
  <script>
    let clicks = 0;
    document.getElementById('complete-btn').addEventListener('click', () => {
      clicks += 1;
      document.getElementById('click-log').textContent = 'clicks:' + clicks;
    });
  </script>
</body>
</html>
"""


class QuietHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802
        body = TEST_HTML.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: object) -> None:
        return


def main() -> int:
    if not (EXT_DIST / "manifest.json").exists():
        print(f"ERROR: Missing built extension at {EXT_DIST}", file=sys.stderr)
        return 1

    httpd = socketserver.TCPServer(("127.0.0.1", 0), QuietHandler)
    port = httpd.server_address[1]
    server_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    server_thread.start()

    console_errors: list[str] = []
    page_errors: list[str] = []

    try:
        with tempfile.TemporaryDirectory(prefix="libredive-chrome-profile-") as user_data_dir:
            with sync_playwright() as p:
                context = p.chromium.launch_persistent_context(
                    user_data_dir,
                    headless=False,
                    args=[
                        "--headless=new",
                        f"--disable-extensions-except={EXT_DIST}",
                        f"--load-extension={EXT_DIST}",
                        "--no-sandbox",
                    ],
                )
                try:
                    # 1. Wait for MV3 Service Worker
                    sw = (
                        context.service_workers[0]
                        if context.service_workers
                        else context.wait_for_event("serviceworker", timeout=15000)
                    )
                    ext_id = sw.url.split("/")[2]
                    print(f"[PASS] MV3 Service Worker active: extension_id={ext_id}")

                    # 2. Load test checkout page & confirm content script injects Privacy Blackout Curtain
                    page = context.new_page()
                    page.on("pageerror", lambda err: page_errors.append(str(err)))
                    page.goto(f"http://127.0.0.1:{port}/checkout", wait_until="networkidle")
                    page.wait_for_timeout(400)

                    curtain_count = page.evaluate(
                        """() => {
                          const host = document.getElementById('libredive-extension-overlay-host');
                          if (!host || !host.shadowRoot) return -1;
                          return host.shadowRoot.querySelectorAll('.ld-blackout-box').length;
                        }"""
                    )
                    assert curtain_count == 4, f"Expected 4 privacy curtain boxes, got {curtain_count}"
                    print(f"[PASS] Shadow DOM Privacy Blackout Curtain active over {curtain_count} sensitive fields")

                    # 3. Query content script from MV3 Service Worker for DOM extraction
                    extract_resp = sw.evaluate(
                        """async () => {
                          const tabs = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
                          const tab = tabs[0];
                          if (!tab || !tab.id) throw new Error('Test tab not found');
                          // Warm once, then capture timed extraction
                          await chrome.tabs.sendMessage(tab.id, { type: 'LIBREDIVE_EXTRACT_DOM' });
                          return await chrome.tabs.sendMessage(tab.id, { type: 'LIBREDIVE_EXTRACT_DOM' });
                        }"""
                    )
                    assert extract_resp["ok"] is True, f"Extraction failed: {extract_resp}"
                    extraction = extract_resp["extraction"]
                    serialized = json.dumps(extraction)
                    for secret in ("TopSecretPassword!99", "4111 1111 1111 1111", "842", "123-45-6789"):
                        assert secret not in serialized, f"SECRET LEAKED: {secret}"
                    assert extraction["pageBlackedOut"] is False
                    assert len(extraction["elements"]) == 8, f"Expected 8 elements, got {len(extraction['elements'])}"
                    assert len(extraction["blackoutZones"]) == 4
                    assert extraction["extractionMs"] < 8.0, f"Too slow: {extraction['extractionMs']}ms"
                    print(
                        f"[PASS] DOM extraction: {len(extraction['elements'])} elements, "
                        f"{len(extraction['blackoutZones'])} blackout zones, "
                        f"{extraction['extractionMs']} ms (<8ms), zero leaked secrets"
                    )

                    # 4. Trigger Guide Mode highlight ring overlay
                    hl_resp = sw.evaluate(
                        """async () => {
                          const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
                          return await chrome.tabs.sendMessage(tab.id, {
                            type: 'LIBREDIVE_HIGHLIGHT',
                            payload: { selector: '#complete-btn', label: 'Review & Submit', stepNumber: 1 }
                          });
                        }"""
                    )
                    assert hl_resp["ok"] is True and hl_resp["highlighted"] is True
                    ring_present = page.evaluate(
                        """() => {
                          const host = document.getElementById('libredive-extension-overlay-host');
                          return Boolean(host?.shadowRoot?.querySelector('[data-testid="libredive-guide-ring"]'));
                        }"""
                    )
                    assert ring_present is True, "Guide highlight ring missing"
                    print("[PASS] Guide Mode highlight ring & step pill rendered in Shadow DOM")

                    # 5. Execute deterministic DOM actions (type, select_option, click)
                    act_resp = sw.evaluate(
                        """async () => {
                          const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
                          const r1 = await chrome.tabs.sendMessage(tab.id, {
                            type: 'LIBREDIVE_EXECUTE_ACTION',
                            action: { kind: 'type', selector: '#email', text: 'verified@libredive.dev', clearFirst: true, pressEnter: false }
                          });
                          const r2 = await chrome.tabs.sendMessage(tab.id, {
                            type: 'LIBREDIVE_EXECUTE_ACTION',
                            action: { kind: 'select_option', selector: '#plan', value: 'team' }
                          });
                          const r3 = await chrome.tabs.sendMessage(tab.id, {
                            type: 'LIBREDIVE_EXECUTE_ACTION',
                            action: { kind: 'click', selector: '#complete-btn', button: 'left' }
                          });
                          const r4 = await chrome.tabs.sendMessage(tab.id, {
                            type: 'LIBREDIVE_EXECUTE_ACTION',
                            action: { kind: 'type', selector: '#pwd', text: 'injected', clearFirst: true, pressEnter: false }
                          });
                          return { r1, r2, r3, r4 };
                        }"""
                    )
                    assert act_resp["r1"]["actionResult"]["ok"] is True
                    assert act_resp["r2"]["actionResult"]["ok"] is True
                    assert act_resp["r3"]["actionResult"]["ok"] is True
                    assert act_resp["r4"]["actionResult"]["ok"] is False, (
                        f"Expected sensitive password field action to be blocked, got {act_resp['r4']}"
                    )
                    assert "Blocked action on sensitive field" in act_resp["r4"]["actionResult"]["error"]

                    dom_state = page.evaluate(
                        """() => ({
                          email: document.getElementById('email').value,
                          pwd: document.getElementById('pwd').value,
                          plan: document.getElementById('plan').value,
                          clickLog: document.getElementById('click-log').textContent
                        })"""
                    )
                    assert dom_state == {
                        "email": "verified@libredive.dev",
                        "pwd": "TopSecretPassword!99",
                        "plan": "team",
                        "clickLog": "clicks:1",
                    }, f"Unexpected DOM state: {dom_state}"
                    print(f"[PASS] Deterministic DOM actions + P1-BRIDGE-2 password-action block verified in Chromium")

                    # 6. Verify popup.html renders cleanly with zero errors
                    popup = context.new_page()
                    popup.on(
                        "console",
                        lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
                    )
                    popup.on("pageerror", lambda err: page_errors.append(str(err)))
                    popup.goto(f"chrome-extension://{ext_id}/popup.html", wait_until="networkidle")
                    popup.wait_for_timeout(300)

                    popup_ui = popup.evaluate(
                        """() => ({
                          title: document.querySelector('.title')?.textContent?.trim(),
                          statusText: document.getElementById('status-text')?.textContent?.trim(),
                          openBtn: document.getElementById('open-skydive-btn')?.textContent?.trim(),
                          pushBtn: document.getElementById('push-snapshot-btn')?.textContent?.trim(),
                          privacyChecked: document.getElementById('privacy-toggle')?.checked,
                          catBanking: document.getElementById('cat-banking')?.getAttribute('aria-pressed'),
                          catPasswords: document.getElementById('cat-passwords')?.getAttribute('aria-pressed'),
                          catAuth: document.getElementById('cat-auth')?.getAttribute('aria-pressed'),
                          hasCustomDomainInput: Boolean(document.getElementById('custom-domain-input')),
                          hasAuthTokenInput: Boolean(document.getElementById('auth-token-input')),
                          authBadge: document.getElementById('auth-token-badge')?.textContent?.trim(),
                        })"""
                    )
                    assert popup_ui["title"] == "LibreDive"
                    assert popup_ui["openBtn"] == "Open Skydive"
                    assert popup_ui["pushBtn"] == "Push Page Snapshot to LibreDive"
                    assert popup_ui["privacyChecked"] is True
                    assert popup_ui["catBanking"] == "true"
                    assert popup_ui["catPasswords"] == "true"
                    assert popup_ui["catAuth"] == "true"
                    assert popup_ui["hasCustomDomainInput"] is True
                    assert popup_ui["hasAuthTokenInput"] is True
                    assert popup_ui["authBadge"] == "Not set"

                    # 7. Test One-Click "Push Page Snapshot to LibreDive" button
                    popup.click("#push-snapshot-btn")
                    popup.wait_for_timeout(350)
                    push_state = popup.evaluate(
                        """() => ({
                          elements: document.getElementById('element-count')?.textContent?.trim(),
                          redacted: document.getElementById('redacted-count')?.textContent?.trim(),
                          feedback: document.getElementById('push-feedback')?.textContent?.trim(),
                        })"""
                    )
                    assert push_state["elements"] == "8", f"Expected 8 elements after push, got {push_state}"
                    assert push_state["redacted"] == "4", f"Expected 4 redacted after push, got {push_state}"
                    assert "8 elements" in (push_state["feedback"] or ""), f"Unexpected feedback: {push_state}"
                    print(f"[PASS] One-Click Push Page Snapshot verified: {push_state}")

                    # 8. Test dynamic Privacy Auto-Blackout custom domain add -> live blackout -> remove
                    popup.fill("#custom-domain-input", "127.0.0.1")
                    popup.click("#custom-domain-add-btn")
                    popup.wait_for_timeout(400)

                    custom_blackout = page.evaluate(
                        """() => {
                          const host = document.getElementById('libredive-extension-overlay-host');
                          return Boolean(host?.shadowRoot?.querySelector('[data-testid="libredive-domain-blackout"]'));
                        }"""
                    )
                    assert custom_blackout is True, "Expected dynamic custom domain blackout banner on 127.0.0.1 tab"
                    popup_after_add = popup.evaluate(
                        """() => ({
                          elements: document.getElementById('element-count')?.textContent?.trim(),
                          chips: Array.from(document.querySelectorAll('#custom-domain-list .domain-chip')).map(el => el.getAttribute('data-domain')),
                        })"""
                    )
                    assert popup_after_add["elements"] == "0", f"Expected 0 elements while blacked out: {popup_after_add}"
                    assert popup_after_add["chips"] == ["127.0.0.1"], f"Expected custom domain chip: {popup_after_add}"

                    # Remove custom domain and confirm grounding restores immediately
                    popup.click('#custom-domain-list .domain-remove-btn')
                    popup.wait_for_timeout(400)
                    restored_elements = popup.evaluate(
                        """() => document.getElementById('element-count')?.textContent?.trim()"""
                    )
                    assert restored_elements == "8", f"Expected 8 elements restored after removing custom domain, got {restored_elements}"
                    print("[PASS] Dynamic custom blackout domain add/remove verified live in Chromium")

                    assert not page_errors, f"Page errors detected: {page_errors}"
                    assert not console_errors, f"Popup console errors: {console_errors}"
                    print(f"[PASS] Skydive Liquid Glass popup verified cleanly: {popup_ui}")
                finally:
                    context.close()
    finally:
        httpd.shutdown()
        httpd.server_close()

    print("\nALL CHROMIUM MV3 EXTENSION VERIFICATIONS PASSED!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
