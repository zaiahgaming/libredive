#!/usr/bin/env swift
// LibreDive macOS Native CGEvent Input Dispatcher
// Stamps EVERY synthetic event with kCGEventSourceUserData = 0x534B5944 (AGENT_EVENT_MAGIC)
// and supports CGEventPostToPid for true non-activating Keep Focus delivery.
// Supports both --text-base64 and --text-stdin for 100% shell-injection-proof Unicode typing,
// surrogate-pair-safe UTF-16 chunking, and real virtualKey Return/Tab dispatch for \n/\r/\t.

import ApplicationServices
import CoreGraphics
import Foundation

/// Canonical LibreDive synthetic event magic tag ("SKYD" = 0x534B5944).
let AGENT_EVENT_MAGIC: Int64 = 0x534B5944

func postTaggedEvent(_ event: CGEvent, targetPid: Int32?) {
    // Stamp kCGEventSourceUserData so PhysicalTakeoverDetector ignores our own synthetic input
    event.setIntegerValueField(.eventSourceUserData, value: AGENT_EVENT_MAGIC)
    if let pid = targetPid, pid > 0 {
        // Non-activating process-targeted delivery ("Keep Focus in Skydive")
        event.postToPid(pid_t(pid))
    } else {
        event.post(tap: .cghidEventTap)
    }
}

func mouseButtonParams(_ button: String) -> (CGMouseButton, CGEventType, CGEventType, CGEventType) {
    switch button.lowercased() {
    case "right":
        return (.right, .rightMouseDown, .rightMouseUp, .rightMouseDragged)
    case "middle":
        return (.center, .otherMouseDown, .otherMouseUp, .otherMouseDragged)
    default:
        return (.left, .leftMouseDown, .leftMouseUp, .leftMouseDragged)
    }
}

func getCursorLocation() {
    let pt = CGEvent(source: nil)?.location ?? CGPoint.zero
    print("{\"x\":\(Int(round(pt.x))),\"y\":\(Int(round(pt.y)))}")
}

func sendMouseMove(x: Double, y: Double, targetPid: Int32?) {
    let pt = CGPoint(x: x, y: y)
    if let ev = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
        postTaggedEvent(ev, targetPid: targetPid)
    }
}

func sendMouseButton(op: String, x: Double, y: Double, button: String, clicks: Int, targetPid: Int32?) {
    let pt = CGPoint(x: x, y: y)
    let (btn, downType, upType, _) = mouseButtonParams(button)

    if op == "down" {
        if let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: pt, mouseButton: btn) {
            postTaggedEvent(down, targetPid: targetPid)
        }
        return
    }
    if op == "up" {
        if let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: pt, mouseButton: btn) {
            postTaggedEvent(up, targetPid: targetPid)
        }
        return
    }

    for clickIndex in 1...max(1, clicks) {
        if let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: pt, mouseButton: btn) {
            down.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
            postTaggedEvent(down, targetPid: targetPid)
        }
        if let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: pt, mouseButton: btn) {
            up.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
            postTaggedEvent(up, targetPid: targetPid)
        }
    }
}

func sendScroll(x: Double, y: Double, dx: Int32, dy: Int32, targetPid: Int32?) {
    sendMouseMove(x: x, y: y, targetPid: targetPid)
    if let ev = CGEvent(
        scrollWheelEvent2Source: nil,
        units: .line,
        wheelCount: 2,
        wheel1: -dy,
        wheel2: dx,
        wheel3: 0
    ) {
        postTaggedEvent(ev, targetPid: targetPid)
    }
}

func sendVirtualKey(_ keyCode: CGKeyCode, flags: CGEventFlags = [], targetPid: Int32?) {
    if let down = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: true),
       let up = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: false) {
        if !flags.isEmpty {
            down.flags = flags
            up.flags = flags
        }
        postTaggedEvent(down, targetPid: targetPid)
        postTaggedEvent(up, targetPid: targetPid)
    }
}

func flushUtf16Buffer(_ utf16: [UInt16], targetPid: Int32?) {
    guard !utf16.isEmpty else { return }
    var offset = 0
    while offset < utf16.count {
        var end = min(utf16.count, offset + 16)
        // Never split a UTF-16 surrogate pair (e.g. emoji) across CGEvent packet boundaries
        if end < utf16.count && end > offset + 1 {
            let lastUnit = utf16[end - 1]
            if lastUnit >= 0xD800 && lastUnit <= 0xDBFF {
                end -= 1
            }
        }
        var slice = Array(utf16[offset..<end])
        if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
           let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
            down.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
            up.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
            postTaggedEvent(down, targetPid: targetPid)
            postTaggedEvent(up, targetPid: targetPid)
        }
        offset = end
    }
}

func sendUnicodeString(_ rawText: String, targetPid: Int32?) {
    // Normalize CRLF -> LF and strip NUL bytes safely
    let text = rawText
        .replacingOccurrences(of: "\r\n", with: "\n")
        .replacingOccurrences(of: "\r", with: "\n")
        .replacingOccurrences(of: "\0", with: "")

    var buffer: [UInt16] = []
    for scalar in text.unicodeScalars {
        if scalar == "\n" {
            flushUtf16Buffer(buffer, targetPid: targetPid)
            buffer.removeAll(keepingCapacity: true)
            // kVK_Return = 36
            sendVirtualKey(36, targetPid: targetPid)
        } else if scalar == "\t" {
            flushUtf16Buffer(buffer, targetPid: targetPid)
            buffer.removeAll(keepingCapacity: true)
            // kVK_Tab = 48
            sendVirtualKey(48, targetPid: targetPid)
        } else {
            for unit in scalar.utf16 {
                buffer.append(unit)
            }
        }
    }
    flushUtf16Buffer(buffer, targetPid: targetPid)
}

func sendUnicodeText(base64Text: String, useStdin: Bool, targetPid: Int32?) {
    if useStdin {
        let stdinData = FileHandle.standardInput.readDataToEndOfFile()
        if let text = String(data: stdinData, encoding: .utf8) {
            sendUnicodeString(text, targetPid: targetPid)
        }
        return
    }
    guard let data = Data(base64Encoded: base64Text),
          let text = String(data: data, encoding: .utf8) else {
        return
    }
    sendUnicodeString(text, targetPid: targetPid)
}

func sendHotkey(keyCodes: [CGKeyCode], flagsMask: UInt64, targetPid: Int32?) {
    guard let primary = keyCodes.last else { return }
    let flags = CGEventFlags(rawValue: flagsMask)
    sendVirtualKey(primary, flags: flags, targetPid: targetPid)
}

func releaseAllHeldInputs() {
    // Command (55), Shift (56), Option (58), Control (59), Right Shift (60), Right Option (61), Right Control (62)
    let modifierCodes: [CGKeyCode] = [55, 56, 58, 59, 60, 61, 62]
    for code in modifierCodes {
        if let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) {
            postTaggedEvent(up, targetPid: nil)
        }
    }
    let pt = CGEvent(source: nil)?.location ?? CGPoint.zero
    for btn in ["left", "right", "middle"] {
        sendMouseButton(op: "up", x: Double(pt.x), y: Double(pt.y), button: btn, clicks: 1, targetPid: nil)
    }
}

// Parse CLI flags strictly (no shell interpolation)
var op = "cursor"
var x: Double = 0
var y: Double = 0
var dx: Int32 = 0
var dy: Int32 = 0
var button = "left"
var clicks = 1
var targetPid: Int32? = nil
var textBase64 = ""
var textStdin = false
var keyCodes: [CGKeyCode] = []
var flagsMask: UInt64 = 0

let args = CommandLine.arguments
var i = 1
while i < args.count {
    switch args[i] {
    case "--op":
        if i + 1 < args.count { op = args[i + 1]; i += 1 }
    case "--x":
        if i + 1 < args.count { x = Double(args[i + 1]) ?? 0; i += 1 }
    case "--y":
        if i + 1 < args.count { y = Double(args[i + 1]) ?? 0; i += 1 }
    case "--dx":
        if i + 1 < args.count { dx = Int32(args[i + 1]) ?? 0; i += 1 }
    case "--dy":
        if i + 1 < args.count { dy = Int32(args[i + 1]) ?? 0; i += 1 }
    case "--button":
        if i + 1 < args.count { button = args[i + 1]; i += 1 }
    case "--clicks":
        if i + 1 < args.count { clicks = Int(args[i + 1]) ?? 1; i += 1 }
    case "--target-pid":
        if i + 1 < args.count { targetPid = Int32(args[i + 1]); i += 1 }
    case "--text-base64":
        if i + 1 < args.count { textBase64 = args[i + 1]; i += 1 }
    case "--text-stdin":
        textStdin = true
    case "--keys":
        if i + 1 < args.count {
            keyCodes = args[i + 1].split(separator: ",").compactMap { UInt16($0) }
            i += 1
        }
    case "--flags":
        if i + 1 < args.count { flagsMask = UInt64(args[i + 1]) ?? 0; i += 1 }
    default:
        break
    }
    i += 1
}

switch op {
case "cursor":
    getCursorLocation()
case "move":
    sendMouseMove(x: x, y: y, targetPid: targetPid)
case "click", "down", "up":
    sendMouseButton(op: op, x: x, y: y, button: button, clicks: clicks, targetPid: targetPid)
case "scroll":
    sendScroll(x: x, y: y, dx: dx, dy: dy, targetPid: targetPid)
case "type":
    sendUnicodeText(base64Text: textBase64, useStdin: textStdin, targetPid: targetPid)
case "hotkey":
    sendHotkey(keyCodes: keyCodes, flagsMask: flagsMask, targetPid: targetPid)
case "release":
    releaseAllHeldInputs()
default:
    fputs("Unsupported --op: \(op)\n", stderr)
    exit(2)
}
