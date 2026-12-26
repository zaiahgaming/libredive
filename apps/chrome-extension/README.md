# LibreDive Browser Bridge (Chrome / Edge / Brave — Manifest V3)

Sub-8 ms, 100%-accurate DOM/ARIA grounding, deterministic browser action execution, Guide Mode highlight rings, and multi-layer password/credit-card/banking Privacy Blackout Shield — **without requiring `--remote-debugging-port`**.

---

## 3-Step "Load Unpacked" Install

1. **Build the MV3 bundle** (or unzip a release archive `release/libredive-chrome-extension-mv3.zip`):
   ```bash
   node apps/chrome-extension/scripts/build.mjs
   ```
2. **Open your browser extensions page** (`chrome://extensions`, `edge://extensions`, or `brave://extensions`) and toggle **Developer mode** ON in the top-right corner.
3. **Click "Load unpacked"** and select `apps/chrome-extension/dist/` (or the extracted release directory).

---

## Daemon Auth Token Pairing (`P0-CORE-1`)

LibreDive's local daemon (`127.0.0.1:43120`) enforces strict `Origin`/`Host` validation and a per-boot 32-byte CSPRNG bearer token on all `/api/*`, `/ws`, and `/ws/browser` endpoints so untrusted websites cannot hijack your local daemon.

1. **Start the LibreDive daemon** (it generates a fresh token per boot or honors `--auth-token` / `LIBREDIVE_AUTH_TOKEN`, writing it with `0600` permissions to `~/.libredive/daemon-token` when configured):
   ```bash
   cat ~/.libredive/daemon-token
   ```
2. **Open the LibreDive Browser Bridge popup** in your browser toolbar.
3. **Paste the token into the "Daemon Auth Token" card and click Save.**
   - The extension stores the token locally in `chrome.storage.local`, connects to `ws://127.0.0.1:43120/ws/browser?token=<token>` (with `Authorization: Bearer <token>` on HTTP probes), redacts the token from all UI metrics/error logs, and turns the status pill green (**`Connected :43120`**) with a sky-blue **`ON`** toolbar badge.

---

## Privacy Shield Architecture Summary

LibreDive's Browser Bridge enforces defense-in-depth across extraction, execution, visual overlay, and daemon screenshot redaction:

- **Obfuscation-Resistant Field Detection (`P1-BRIDGE-1`):** Every input's `name`, `id`, `placeholder`, `aria-label`, `autocomplete`, and `<label>` text is normalized via Unicode `NFKC`, stripped of zero-width/bidi/format characters (`\u200B–\u200F`, `\u202A–\u202E`, `\u2060–\u206F`, `\uFEFF`, `\u00AD`), and split across camelCase/PascalCase boundaries (`userPassword`, `cardCvv`, `userSsn`, `openaiApiKey`, `P\u200Bassword`, `Ｐａｓｓｗｏｒｄ`).
- **Show-Password Protection (`WeakSet`):** Any element ever observed as `<input type="password">` remains permanently tracked so clicking a page's "Show Password" toggle (`type="text"`) never leaks plaintext.
- **Defense-in-Depth Secret Value Scanning:** Generic `<input>`, `<textarea>`, and `[contenteditable]` values are scanned for Luhn-valid credit card numbers, SSNs, AWS keys (`AKIA`/`ASIA`), GitHub PATs (`ghp_`/`github_pat_`), Stripe keys (`sk_live_`/`rk_live_`), Anthropic/OpenAI/Gemini keys (`sk-ant-`, `sk-`, `AIza`), Slack tokens, JWTs (`eyJ...`), and PEM private keys — replacing them with `value: "[REDACTED]"` and `isSensitive: true`.
- **Sensitive-Field Action Lock (`P1-BRIDGE-2`):** `executeDomAction()` blocks automated `click`/`type`/`focus` actions on sensitive fields by default (`blockSensitiveFieldActions: true`) in both `@libredive/browser-bridge` and `content.ts`.
- **Shadow-DOM Privacy Curtain & Banking Domain Blackout:** Sensitive inputs render frosted `Redacted` overlays in an isolated Shadow DOM and stream `BlackoutZone` rects (`browser-ext:*`) to the daemon so captured screenshots are painted solid `#0A0B0E`. Banking sites (`*.chase.com`, `*.bankofamerica.com`, `*.wellsfargo.com`, `*.paypal.com`, `*.stripe.com`, etc.), password vaults (`vault.bitwarden.com`, `my.1password.com`), and browser-internal schemes (`chrome://`, `edge://`, `brave://`) are automatically blacked out at the page level with zero DOM leakage and push `pageBlackedOut: true` to the daemon immediately on tab navigation.
- **Indirect Prompt Injection Guard:** All extracted accessible names (including `aria-label`) strip newlines/control characters and cap at 120 characters.

---

## Permissions Justification

| Manifest Entry | Plain-English Justification |
|---|---|
| `activeTab` | Grants on-demand access to the currently active tab when the user invokes LibreDive or clicks **Scan Page**. |
| `scripting` | Injects the bundled local content script into already-open tabs when first scanning or highlighting elements (zero remote code). |
| `storage` | Persists the Privacy Blackout Shield toggle, daemon port (`43120`), daemon auth token, and ephemeral tab telemetry across MV3 service worker restarts. |
| `alarms` | Runs a 30-second MV3 keepalive alarm to maintain and reconnect the local daemon WebSocket cleanly. |
| `host_permissions`: `http://127.0.0.1:43120/*` | Connects exclusively to the user's local LibreDive daemon on loopback port `43120`. |
| `host_permissions`: `https://*/*`, `http://*/*` | Enables sub-8 ms DOM grounding, Guide Mode highlight overlays, and automatic Privacy Blackout Shield masking on standard web pages (explicitly excluding `chrome://`, `edge://`, `brave://`, and `file://`). |

---

## Build, Release Packaging & Verification

```bash
# Typecheck extension TypeScript sources
npx tsc --noEmit -p apps/chrome-extension/tsconfig.json

# Build unpacked extension into apps/chrome-extension/dist/
node apps/chrome-extension/scripts/build.mjs

# Package reproducible release archive + SHA256SUMS.txt into apps/chrome-extension/release/
node apps/chrome-extension/scripts/pack-zip.mjs

# Verify real MV3 extension load, DOM extraction, redaction, P1-BRIDGE-2 blocking, and popup UI in Chromium
python3 apps/chrome-extension/scripts/verify-chromium.py
```
