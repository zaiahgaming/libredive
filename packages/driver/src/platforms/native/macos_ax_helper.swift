#!/usr/bin/env swift
// LibreDive macOS Native Accessibility & Multi-Monitor Display Helper
// Uses ApplicationServices (AXUIElement) + AppKit (NSWorkspace, NSScreen)
// Outputs canonical JSON conforming to @libredive/shared AccessibilityElement[] and DisplayInfo.

import ApplicationServices
import AppKit
import Foundation

struct RectDTO: Codable {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
}

struct AccessibilityElementDTO: Codable {
    let id: Int
    let role: String
    let name: String
    let value: String?
    let bounds: RectDTO
    let enabled: Bool
    let focused: Bool
    let actions: [String]
    let pid: Int32
    let appName: String
    let isSensitive: Bool
}

struct ForegroundWindowDTO: Codable {
    let pid: Int32
    let windowId: String
    let title: String
    let appName: String
    let bounds: RectDTO?
}

struct DisplayDTO: Codable {
    let id: String
    let name: String
    let primary: Bool
    let frame: RectDTO
    let visibleFrame: RectDTO
    let backingScaleFactor: Double
}

struct PermissionsDTO: Codable {
    let screen: Bool
    let accessibility: Bool
}

let interactiveRoles: [String: String] = [
    "AXButton": "button",
    "AXRadioButton": "radio",
    "AXCheckBox": "checkbox",
    "AXPopUpButton": "combobox",
    "AXComboBox": "combobox",
    "AXTextField": "textfield",
    "AXTextArea": "textfield",
    "AXSearchField": "textfield",
    "AXSecureTextField": "password",
    "AXMenuItem": "menuitem",
    "AXMenuBarItem": "menuitem",
    "AXLink": "link",
    "AXTab": "tab",
    "AXSlider": "slider",
    "AXIncrementor": "spinbutton",
    "AXRow": "listitem",
    "AXCell": "cell"
]

func copyAttribute(_ element: AXUIElement, _ attr: String) -> CFTypeRef? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    if err == .success {
        return value
    }
    return nil
}

func copyStringAttribute(_ element: AXUIElement, _ attr: String) -> String? {
    guard let raw = copyAttribute(element, attr) else { return nil }
    if let str = raw as? String {
        let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
    return nil
}

func copyBoolAttribute(_ element: AXUIElement, _ attr: String, defaultValue: Bool) -> Bool {
    guard let raw = copyAttribute(element, attr) else { return defaultValue }
    if let num = raw as? NSNumber {
        return num.boolValue
    }
    return defaultValue
}

func copyRect(_ element: AXUIElement) -> RectDTO? {
    guard let posVal = copyAttribute(element, kAXPositionAttribute),
          let sizeVal = copyAttribute(element, kAXSizeAttribute),
          CFGetTypeID(posVal) == AXValueGetTypeID(),
          CFGetTypeID(sizeVal) == AXValueGetTypeID() else {
        return nil
    }
    var point = CGPoint.zero
    var size = CGSize.zero
    let gotPos = AXValueGetValue(posVal as! AXValue, .cgPoint, &point)
    let gotSize = AXValueGetValue(sizeVal as! AXValue, .cgSize, &size)
    guard gotPos, gotSize, size.width > 0, size.height > 0 else {
        return nil
    }
    return RectDTO(
        x: Int(round(point.x)),
        y: Int(round(point.y)),
        width: Int(round(size.width)),
        height: Int(round(size.height))
    )
}

func copyActions(_ element: AXUIElement) -> [String] {
    var actionsRef: CFArray?
    guard AXUIElementCopyActionNames(element, &actionsRef) == .success,
          let names = actionsRef as? [String] else {
        return ["press", "focus"]
    }
    let mapped = names.prefix(6).map { name -> String in
        switch name {
        case kAXPressAction as String: return "press"
        case kAXConfirmAction as String: return "press"
        case kAXShowMenuAction as String: return "contextMenu"
        default: return name.replacingOccurrences(of: "AX", with: "").lowercased()
        }
    }
    return mapped.isEmpty ? ["press", "focus"] : mapped
}

func isSensitiveNode(role: String, subrole: String?, name: String) -> Bool {
    if role == "AXSecureTextField" { return true }
    if let sr = subrole, sr == "AXSecureTextField" || sr.lowercased().contains("secure") {
        return true
    }
    let lowerName = name.lowercased()
    return lowerName.contains("password") || lowerName.contains("passcode")
}

func dumpAccessibilityTree(targetPid: Int32?, maxDepth: Int, maxElements: Int) -> [AccessibilityElementDTO] {
    guard AXIsProcessTrusted() else {
        return []
    }

    let targetApp: NSRunningApplication?
    if let pid = targetPid, pid > 0 {
        targetApp = NSRunningApplication(processIdentifier: pid)
    } else {
        targetApp = NSWorkspace.shared.frontmostApplication
    }

    let rootElement: AXUIElement
    let appName: String
    let appPid: Int32

    if let app = targetApp {
        appPid = app.processIdentifier
        appName = app.localizedName ?? "Application"
        rootElement = AXUIElementCreateApplication(appPid)
    } else {
        appPid = 0
        appName = "System"
        rootElement = AXUIElementCreateSystemWide()
    }

    // Prefer focused window on the target application for compact, high-signal trees
    let startNode: AXUIElement
    if let focusedWin = copyAttribute(rootElement, kAXFocusedWindowAttribute),
       CFGetTypeID(focusedWin) == AXUIElementGetTypeID() {
        startNode = focusedWin as! AXUIElement
    } else {
        startNode = rootElement
    }

    var results: [AccessibilityElementDTO] = []
    var nextId = 1

    func walk(_ node: AXUIElement, depth: Int) {
        if depth > maxDepth || results.count >= maxElements { return }

        let role = copyStringAttribute(node, kAXRoleAttribute) ?? ""
        let subrole = copyStringAttribute(node, kAXSubroleAttribute)

        if let mappedRole = interactiveRoles[role], let bounds = copyRect(node) {
            let name = copyStringAttribute(node, kAXTitleAttribute)
                ?? copyStringAttribute(node, kAXDescriptionAttribute)
                ?? copyStringAttribute(node, kAXHelpAttribute)
                ?? mappedRole

            let sensitive = isSensitiveNode(role: role, subrole: subrole, name: name)
            // CRITICAL PRIVACY INVARIANT: Never emit AXValue for AXSecureTextField or password inputs!
            let safeValue: String? = sensitive
                ? nil
                : copyStringAttribute(node, kAXValueAttribute).map { String($0.prefix(160)) }

            let enabled = copyBoolAttribute(node, kAXEnabledAttribute, defaultValue: true)
            let focused = copyBoolAttribute(node, kAXFocusedAttribute, defaultValue: false)

            results.append(AccessibilityElementDTO(
                id: nextId,
                role: sensitive ? "password" : mappedRole,
                name: name,
                value: safeValue,
                bounds: bounds,
                enabled: enabled,
                focused: focused,
                actions: copyActions(node),
                pid: appPid,
                appName: appName,
                isSensitive: sensitive
            ))
            nextId += 1
        }

        guard depth < maxDepth, results.count < maxElements else { return }
        if let childrenRef = copyAttribute(node, kAXChildrenAttribute),
           let children = childrenRef as? [AXUIElement] {
            for child in children.prefix(120) {
                if results.count >= maxElements { break }
                walk(child, depth: depth + 1)
            }
        }
    }

    walk(startNode, depth: 0)
    return results
}

func dumpForegroundWindow() -> ForegroundWindowDTO {
    guard let app = NSWorkspace.shared.frontmostApplication else {
        return ForegroundWindowDTO(pid: 0, windowId: "0", title: "", appName: "Finder", bounds: nil)
    }
    let pid = app.processIdentifier
    let appName = app.localizedName ?? "Application"
    let appEl = AXUIElementCreateApplication(pid)

    var title = appName
    var bounds: RectDTO? = nil

    if AXIsProcessTrusted(),
       let focusedWin = copyAttribute(appEl, kAXFocusedWindowAttribute),
       CFGetTypeID(focusedWin) == AXUIElementGetTypeID() {
        let winEl = focusedWin as! AXUIElement
        title = copyStringAttribute(winEl, kAXTitleAttribute) ?? appName
        bounds = copyRect(winEl)
    }

    return ForegroundWindowDTO(
        pid: pid,
        windowId: String(pid),
        title: title,
        appName: appName,
        bounds: bounds
    )
}

func dumpDisplays() -> [DisplayDTO] {
    let screens = NSScreen.screens
    let primaryHeight = screens.first?.frame.height ?? 0
    return screens.enumerated().map { (idx, screen) in
        let displayNum = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? UInt32(idx + 1)
        let f = screen.frame
        let vf = screen.visibleFrame
        // Convert AppKit bottom-left origin to top-left global screen coordinates
        let topY = Int(round(primaryHeight - (f.origin.y + f.size.height)))
        let visTopY = Int(round(primaryHeight - (vf.origin.y + vf.size.height)))
        return DisplayDTO(
            id: String(displayNum),
            name: screen.localizedName,
            primary: idx == 0 || (f.origin.x == 0 && f.origin.y == 0),
            frame: RectDTO(
                x: Int(round(f.origin.x)),
                y: topY,
                width: Int(round(f.size.width)),
                height: Int(round(f.size.height))
            ),
            visibleFrame: RectDTO(
                x: Int(round(vf.origin.x)),
                y: visTopY,
                width: Int(round(vf.size.width)),
                height: Int(round(vf.size.height))
            ),
            backingScaleFactor: Double(screen.backingScaleFactor)
        )
    }
}

func printJson<T: Encodable>(_ value: T) {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(value), let str = String(data: data, encoding: .utf8) {
        print(str)
    } else {
        print("null")
    }
}

// Parse CLI arguments cleanly
var mode = "tree"
var targetPid: Int32? = nil
var maxDepth = 8
var maxElements = 120

var i = 1
let args = CommandLine.arguments
while i < args.count {
    switch args[i] {
    case "--mode":
        if i + 1 < args.count { mode = args[i + 1]; i += 1 }
    case "--pid":
        if i + 1 < args.count { targetPid = Int32(args[i + 1]); i += 1 }
    case "--max-depth":
        if i + 1 < args.count { maxDepth = Int(args[i + 1]) ?? maxDepth; i += 1 }
    case "--max-elements":
        if i + 1 < args.count { maxElements = Int(args[i + 1]) ?? maxElements; i += 1 }
    default:
        break
    }
    i += 1
}

switch mode {
case "foreground":
    printJson(dumpForegroundWindow())
case "displays":
    printJson(dumpDisplays())
case "permissions":
    printJson(PermissionsDTO(
        screen: CGPreflightScreenCaptureAccess(),
        accessibility: AXIsProcessTrusted()
    ))
default:
    printJson(dumpAccessibilityTree(targetPid: targetPid, maxDepth: maxDepth, maxElements: maxElements))
}
