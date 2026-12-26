# LibreDive Wave 16 — Cross-Platform Native Helper Audit & Hardening Report

**Auditor / Owner:** `driver-builder`  
**Date:** 2026-12-26  
**Scope:**
- `packages/driver/src/platforms/native/macos_ax_helper.swift`
- `packages/driver/src/platforms/native/macos_cgevent.swift`
- `packages/driver/src/platforms/native/windows_uia_helper.ps1`
- `packages/driver/src/platforms/native/windows_sendinput.ps1`
- `packages/driver/src/platforms/atspi_dump.py`
- `packages/driver/src/platforms/{macos.ts,windows.ts,linux.ts,displays.ts}`

*(Note: Native helpers live under `packages/driver/src/platforms/native/` and `packages/driver/src/platforms/atspi_dump.py` rather than a top-level `scripts/` folder, keeping relative `import.meta.url` resolution deterministic across dev & packaged builds.)*

---

## 1. Executive Summary

A line-by-line security, input-encoding, takeover-tag, and HiDPI multi-monitor audit of all three OS driver backends and their standalone native helpers uncovered **9 concrete defects** (2 High, 5 Medium, 2 Low) across JXA/PowerShell/X11 fallback paths, Unicode/newline handling, Per-Monitor DPI awareness, and launch argument hygiene. **All 9 findings were fixed and locked down with automated regression tests** in `packages/driver/src/__tests__/cross-platform-audit.test.ts`.

---

## 2. Findings & Remediation Matrix

| ID | Severity | Component | Defect Found | Hardening Applied |
| :--- | :---: | :--- | :--- | :--- |
| **XP-01** | **HIGH** | `macos.ts` (`typeText` JXA fallback) | JXA fallback used `System Events.keystroke(JSON.stringify(text))` which omitted `kCGEventSourceUserData = 0x534B5944` (triggering false physical keyboard takeover) and mangled `\n`, `\r`, and emoji/Unicode. | Replaced with `buildMacOsJxaTypeTextScript()` using Base64 UTF-8 transport (`NSData` → `NSString`), `CGEventKeyboardSetUnicodeString`, real virtualKey `36`/`48` for Return/Tab, `CGEventPostToPid`, and `kCGEventSourceUserData = 0x534B5944`. |
| **XP-02** | **HIGH** | `macos.ts` (`hotkey` JXA fallback) | JXA fallback ignored `flagsMask` from `mapMacOsHotkeyArgs()`, turning `Cmd+Shift+C` into bare `c` when `swift` wasn't installed. | Replaced with `buildMacOsJxaHotkeyScript()` applying `$.CGEventSetFlags(down/up, flagsMask)` alongside `kCGEventSourceUserData = 0x534B5944` and `CGEventPostToPid`. |
| **XP-03** | **MEDIUM** | `native/macos_cgevent.swift` | 16-unit UTF-16 chunking could split surrogate pairs (emoji `U+10000+`) across packet boundaries; `\n`/`\r`/`\t` were sent as Unicode code units instead of Return/Tab virtual keys; lacked stdin transport for large payloads. | Added surrogate-pair boundary guard (`0xD800..0xDBFF`), CRLF/NUL normalization, virtualKey `36` (`kVK_Return`) & `48` (`kVK_Tab`) dispatch, and `--text-stdin` support. |
| **XP-04** | **MEDIUM** | `native/windows_sendinput.ps1` | `SendUnicodeString()` passed `\r` and `\n` verbatim via `KEYEVENTF_UNICODE` (double-submitting forms or dropping newlines); lacked `-TextStdin`; `MakeLParam` lacked explicit `0xFFFF` masking on `hiWord`. | Added CRLF/NUL normalization, real `VK_RETURN` (`0x0D`) & `VK_TAB` (`0x09`) tagged events, `-TextStdin` switch, unsigned `((hiWord & 0xFFFF) << 16) | (loWord & 0xFFFF)`, and Per-Monitor DPI v2 initialization. |
| **XP-05** | **MEDIUM** | `windows.ts` (`launchApp`) | `launchApp()` invoked inline `powershell.exe -Command ...` instead of standalone `-File` helper, and did not block unsafe Windows URI handlers (`ms-msdt:`, `search-ms:`, `javascript:`, `file:`) or control characters. | Added `-Op launch` to `windows_sendinput.ps1` and `buildWindowsLaunchArgs()` rejecting disallowed URI schemes and control characters; eliminated all inline `-Command` execution from `windows.ts`. |
| **XP-06** | **MEDIUM** | `native/windows_uia_helper.ps1` & `windows.ts` | Missing `SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)` caused Windows to virtualize HiDPI monitors during `Screen.AllScreens` and `CopyFromScreen`; `captureFrame()` hardcoded `dpiScale: 1`. | Enabled `SetProcessDpiAwarenessContext((IntPtr)(-4))` before display enumeration and capture; wired real primary display `dpiScale` into `WindowsDesktopDriver.captureFrame()`. |
| **XP-07** | **MEDIUM** | `linux.ts` (`typeText`, `findWindowByName`, `launchApp`, `hotkey`) | `xdotool search --name <name>` lacked `--` terminator & regex escaping (leading `-` parsed as flag); `xdotool type` lacked NUL stripping & automatic `xclip` routing for non-ASCII/emoji/multiline text; `launchApp` lacked scheme/dash-prefix validation. | Exported & wired `sanitizeLinuxTypeText()`, `shouldUseLinuxClipboardPaste()`, `buildLinuxTypeArgs()`, `buildLinuxWindowSearchArgs()`, `buildLinuxLaunchCommand()`, and `--` terminator on `xdotool key`. |
| **XP-08** | **LOW** | `displays.ts` | `resolveDisplayForPoint()`, `logicalToPhysical()`, and `physicalToLogical()` did not reject `NaN`/`Infinity` coordinates, and lacked a clamping helper for out-of-bounds points. | Guarded non-finite coordinates (`resolveDisplayForPoint` returns `null`; conversion helpers throw `RangeError`) and exported `clampPointToDisplay()`. |
| **XP-09** | **LOW** | `macos.ts`, `windows.ts`, `linux.ts` | Permission-denied diagnostics did not cover Wayland-without-XWayland, `XAUTHORITY`/`xhost` refusal, macOS TCC reset remediation (`tccutil`), or Windows UIPI Administrator target blocking. | Exported & wired `formatMacOsPermissionDiagnostics()`, `formatWindowsPermissionDiagnostics()`, and `formatLinuxPermissionDiagnostics()` into all three `checkPermissions()` implementations. |

---

## 3. Cross-Platform Security & Safety Invariants Verified

| Invariant | macOS (`darwin`) | Windows (`win32`) | Linux (`linux`) |
| :--- | :--- | :--- | :--- |
| **Synthetic Event Tag (`0x534B5944`)** | `kCGEventSourceUserData = 0x534B5944` in `macos_cgevent.swift` AND JXA fallbacks | `dwExtraInfo = new UIntPtr(0x534B5944UL)` on all `MOUSEINPUT`/`KEYBDINPUT` | `PhysicalTakeoverDetector` 80ms / 14px trajectory deadband + 24px threshold |
| **Overlay Self-Exclusion** | `setContentProtection(true)` (`NSWindowSharingNone`) + `hasShadow: false` | `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE = 0x11)` | `selfExcludeRects` masking in perceptual diff (`diff.ts`) |
| **Keep Focus / Background Delivery** | `CGEventPostToPid(pid, ev)` in Swift + JXA | `PostMessage(hwnd, WM_*, ...)` in `windows_sendinput.ps1` | `KeepFocusMode` (`automatic`/`always`/`never`) focus save/restore + Chrome CDP |
| **Injection-Proof Text Transport** | `--text-base64` / `--text-stdin` (Swift) + Base64 `NSData` (JXA) | `-TextBase64` / `-TextStdin` (`-File` only, zero `-Command`) | `execFile` + `--` terminator + `xclip` stdin pipe for Unicode/emoji/long text |
| **Password Field Redaction** | `AXSecureTextField` scrubbed in Swift + JXA + `parseNativeAccessibilityJson()` | `IsPassword` scrubbed in `windows_uia_helper.ps1` + `parseNativeAccessibilityJson()` | `password text` scrubbed in `atspi_dump.py` + `cdp-a11y.ts` + `blackout.ts` |
| **HiDPI Multi-Monitor Topology** | `NSScreen.screens` (`backingScaleFactor`) + `SPDisplaysDataType` | `SetProcessDpiAwarenessContext(-4)` + `GetDpiForMonitor` + `Screen.AllScreens` | `xrandr --query` (`primary`, negative offsets, rotation, physical mm PPI) |

---

## 4. Verification Results

- **New Audit Test Suite:** `packages/driver/src/__tests__/cross-platform-audit.test.ts` (6 test cases covering hostile payloads `'`, `"`, `` ` ``, `$()`, `\r\n`, `\0`, emoji `🔥🚀日本語`, leading `-`, unsafe URI schemes, magic tag / WDA / DPI awareness v2 source invariants, mixed-DPI `1.25x`/`2.5x` negative-offset coordinate math, and macOS/Windows/Linux permission diagnostics).
- **`npm run typecheck --workspace=@libredive/driver`:** PASS (0 errors).
- **`npm test --workspace=@libredive/driver`:** PASS (8 test files, 43/43 tests including live `Xvfb :100` Linux X11 capture & input smoke test).
