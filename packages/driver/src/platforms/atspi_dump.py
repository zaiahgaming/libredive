#!/usr/bin/env python3
"""
LibreDive Linux AT-SPI2 Accessibility Tree Extractor.

Queries interactive visible UI elements via gi.repository.Atspi (AT-SPI2 over D-Bus)
and falls back cleanly to xdotool/xprop window geometry when the AT-SPI2 bus is
unavailable (e.g., minimal headless Xvfb test sessions).

Outputs a compact JSON array conforming to @libredive/shared AccessibilityElement[].
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from typing import Any, Dict, List, Optional

INTERACTIVE_ROLES = {
    "push button": "button",
    "toggle button": "button",
    "check box": "checkbox",
    "radio button": "radio",
    "text": "textfield",
    "entry": "textfield",
    "password text": "password",
    "menu item": "menuitem",
    "check menu item": "menuitem",
    "radio menu item": "menuitem",
    "link": "link",
    "page tab": "tab",
    "combo box": "combobox",
    "list item": "listitem",
    "spin button": "spinbutton",
    "slider": "slider",
    "scroll bar": "scrollbar",
    "table cell": "cell",
    "tree item": "treeitem",
    "icon": "icon",
    "document web": "document",
}

SENSITIVE_ROLES = {"password text", "password"}


def _safe_str(value: Any) -> str:
    if value is None:
        return ""
    return str(value).strip()


def _extract_atspi(target_pid: Optional[int], max_depth: int, max_elements: int) -> List[Dict[str, Any]]:
    import gi  # type: ignore

    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi  # type: ignore

    desktop = Atspi.get_desktop(0)
    if desktop is None:
        return []

    elements: List[Dict[str, Any]] = []
    next_id = 1

    def walk(node: Any, depth: int, app_name: str, app_pid: int) -> None:
        nonlocal next_id
        if node is None or depth > max_depth or len(elements) >= max_elements:
            return

        try:
            role_name = _safe_str(node.get_role_name()).lower()
        except Exception:
            role_name = ""

        try:
            state_set = node.get_state_set()
            visible = state_set.contains(Atspi.StateType.VISIBLE)
            showing = state_set.contains(Atspi.StateType.SHOWING)
            enabled = state_set.contains(Atspi.StateType.ENABLED)
            focused = state_set.contains(Atspi.StateType.FOCUSED)
        except Exception:
            visible = True
            showing = True
            enabled = True
            focused = False

        if not visible and depth > 1:
            return

        if role_name in INTERACTIVE_ROLES and showing:
            bounds = None
            try:
                comp = node.get_component_iface()
                if comp is not None:
                    ext = comp.get_extents(Atspi.CoordType.SCREEN)
                    if ext.width > 0 and ext.height > 0 and ext.x >= -10 and ext.y >= -10:
                        bounds = {
                            "x": int(max(0, ext.x)),
                            "y": int(max(0, ext.y)),
                            "width": int(ext.width),
                            "height": int(ext.height),
                        }
            except Exception:
                bounds = None

            if bounds is not None:
                try:
                    name = _safe_str(node.get_name())
                except Exception:
                    name = ""
                if not name:
                    try:
                        name = _safe_str(node.get_description())
                    except Exception:
                        name = ""

                is_sensitive = role_name in SENSITIVE_ROLES or "password" in name.lower()
                value: Optional[str] = None
                if not is_sensitive:
                    try:
                        text_iface = node.get_text_iface()
                        if text_iface is not None:
                            count = min(200, text_iface.get_character_count())
                            if count > 0:
                                value = _safe_str(text_iface.get_text(0, count))
                    except Exception:
                        value = None

                actions: List[str] = []
                try:
                    act_iface = node.get_action_iface()
                    if act_iface is not None:
                        n_act = act_iface.get_n_actions()
                        for idx in range(min(n_act, 6)):
                            aname = _safe_str(act_iface.get_action_name(idx))
                            if aname:
                                actions.append(aname)
                except Exception:
                    pass

                entry: Dict[str, Any] = {
                    "id": next_id,
                    "role": INTERACTIVE_ROLES[role_name],
                    "name": name or INTERACTIVE_ROLES[role_name],
                    "bounds": bounds,
                    "enabled": bool(enabled),
                    "focused": bool(focused),
                    "actions": actions or ["press"],
                    "pid": int(app_pid),
                    "appName": app_name,
                    "isSensitive": bool(is_sensitive),
                }
                if value and not is_sensitive:
                    entry["value"] = value

                elements.append(entry)
                next_id += 1

        try:
            child_count = node.get_child_count()
        except Exception:
            child_count = 0

        for idx in range(min(child_count, 250)):
            if len(elements) >= max_elements:
                break
            try:
                child = node.get_child_at_index(idx)
                walk(child, depth + 1, app_name, app_pid)
            except Exception:
                continue

    try:
        app_count = desktop.get_child_count()
    except Exception:
        app_count = 0

    for i in range(app_count):
        if len(elements) >= max_elements:
            break
        try:
            app = desktop.get_child_at_index(i)
            if app is None:
                continue
            app_pid = int(app.get_process_id())
            if target_pid is not None and app_pid != target_pid:
                continue
            app_name = _safe_str(app.get_name()) or f"pid-{app_pid}"
            walk(app, 0, app_name, app_pid)
        except Exception:
            continue

    return elements


def _run_cmd(args: List[str]) -> str:
    try:
        proc = subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=1.5,
            check=False,
        )
        return proc.stdout.strip()
    except Exception:
        return ""


def _fallback_xdotool(target_pid: Optional[int], max_elements: int) -> List[Dict[str, Any]]:
    args = ["xdotool", "search", "--onlyvisible", "--name", ".*"]
    if target_pid is not None:
        args = ["xdotool", "search", "--onlyvisible", "--pid", str(target_pid)]
    out = _run_cmd(args)
    if not out:
        return []

    wids = [line.strip() for line in out.splitlines() if line.strip()][:max_elements]
    active_wid = _run_cmd(["xdotool", "getactivewindow"])
    elements: List[Dict[str, Any]] = []
    next_id = 1

    for wid in wids:
        geom = _run_cmd(["xdotool", "getwindowgeometry", "--shell", wid])
        if not geom:
            continue
        kv: Dict[str, str] = {}
        for line in geom.splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                kv[k.strip()] = v.strip()
        try:
            x = int(kv.get("X", "0"))
            y = int(kv.get("Y", "0"))
            width = int(kv.get("WIDTH", "0"))
            height = int(kv.get("HEIGHT", "0"))
        except ValueError:
            continue
        if width <= 1 or height <= 1:
            continue

        title = _run_cmd(["xdotool", "getwindowname", wid]) or f"Window {wid}"
        pid_str = _run_cmd(["xdotool", "getwindowpid", wid])
        pid = int(pid_str) if pid_str.isdigit() else 0

        app_name = title
        xprop_out = _run_cmd(["xprop", "-id", wid, "WM_CLASS"])
        if "=" in xprop_out:
            parts = [p.strip().strip('"') for p in xprop_out.split("=", 1)[1].split(",")]
            if parts and parts[-1]:
                app_name = parts[-1]

        elements.append(
            {
                "id": next_id,
                "role": "window",
                "name": title,
                "bounds": {"x": max(0, x), "y": max(0, y), "width": width, "height": height},
                "enabled": True,
                "focused": wid == active_wid,
                "actions": ["focus"],
                "pid": pid,
                "windowId": wid,
                "appName": app_name,
                "isSensitive": False,
            }
        )
        next_id += 1

    return elements


def main() -> int:
    parser = argparse.ArgumentParser(description="LibreDive AT-SPI2 accessibility dumper")
    parser.add_argument("--pid", type=int, default=None, help="Filter by process ID")
    parser.add_argument("--max-depth", type=int, default=8, help="Maximum traversal depth")
    parser.add_argument("--max-elements", type=int, default=120, help="Maximum elements returned")
    args = parser.parse_args()

    elements: List[Dict[str, Any]] = []
    try:
        elements = _extract_atspi(args.pid, args.max_depth, args.max_elements)
    except Exception:
        elements = []

    if not elements and os.environ.get("DISPLAY"):
        elements = _fallback_xdotool(args.pid, args.max_elements)

    sys.stdout.write(json.dumps(elements))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
