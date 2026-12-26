# LibreDive Windows Native Win32 SendInput / PostMessage / WDA_EXCLUDEFROMCAPTURE Helper
# Stamps EVERY synthetic SendInput event with dwExtraInfo = 0x534B5944 (AGENT_EVENT_MAGIC).
# Accepts UTF-8 Base64 (-TextBase64) or stdin (-TextStdin) for 100% shell-injection-proof Unicode typing & app launch.

param(
    [ValidateSet('cursor', 'move', 'click', 'drag', 'scroll', 'type', 'hotkey', 'focus', 'launch', 'exclude-capture', 'release')]
    [string]$Op = 'cursor',
    [int]$X = 0,
    [int]$Y = 0,
    [int]$ToX = 0,
    [int]$ToY = 0,
    [int]$Dx = 0,
    [int]$Dy = 0,
    [ValidateSet('left', 'right', 'middle')]
    [string]$Button = 'left',
    [int]$Clicks = 1,
    [ValidateSet('foreground', 'background')]
    [string]$Delivery = 'foreground',
    [long]$Hwnd = 0,
    [string]$TextBase64 = '',
    [switch]$TextStdin,
    [string]$Keys = ''
)

$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class LibreDiveWin32 {
    /// Canonical LibreDive synthetic event magic tag ("SKYD" = 0x534B5944).
    public const ulong AGENT_EVENT_MAGIC = 0x534B5944UL;
    /// Win32 SetWindowDisplayAffinity constant excluding overlay/pill windows from screen capture.
    public const uint WDA_EXCLUDEFROMCAPTURE = 0x11;

    public const uint INPUT_MOUSE = 0;
    public const uint INPUT_KEYBOARD = 1;

    public const uint MOUSEEVENTF_MOVE = 0x0001;
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint MOUSEEVENTF_HWHEEL = 0x1000;

    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    public const ushort VK_TAB = 0x09;
    public const ushort VK_RETURN = 0x0D;

    public const uint WM_MOUSEMOVE = 0x0200;
    public const uint WM_LBUTTONDOWN = 0x0201;
    public const uint WM_LBUTTONUP = 0x0202;
    public const uint WM_RBUTTONDOWN = 0x0204;
    public const uint WM_RBUTTONUP = 0x0205;
    public const uint WM_MBUTTONDOWN = 0x0207;
    public const uint WM_MBUTTONUP = 0x0208;
    public const uint WM_CHAR = 0x0102;

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx, dy;
        public uint mouseData, dwFlags, time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk, wScan;
        public uint dwFlags, time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public InputUnion u;
    }

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out POINT pt);

    [DllImport("user32.dll")]
    public static extern bool ScreenToClient(IntPtr hWnd, ref POINT pt);

    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    public static void EnablePerMonitorDpiV2() {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
    }

    public static IntPtr MakeLParam(int loWord, int hiWord) {
        return (IntPtr)(((hiWord & 0xFFFF) << 16) | (loWord & 0xFFFF));
    }

    public static void SendTaggedMouse(uint flags, uint mouseData) {
        var input = new INPUT {
            type = INPUT_MOUSE,
            u = new InputUnion {
                mi = new MOUSEINPUT {
                    dwFlags = flags,
                    mouseData = mouseData,
                    dwExtraInfo = new UIntPtr(AGENT_EVENT_MAGIC)
                }
            }
        };
        SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendTaggedKey(ushort vk, ushort scan, uint flags) {
        var input = new INPUT {
            type = INPUT_KEYBOARD,
            u = new InputUnion {
                ki = new KEYBDINPUT {
                    wVk = vk,
                    wScan = scan,
                    dwFlags = flags,
                    dwExtraInfo = new UIntPtr(AGENT_EVENT_MAGIC)
                }
            }
        };
        SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendBackgroundClick(IntPtr hWnd, int screenX, int screenY, string button, int clicks) {
        var pt = new POINT { X = screenX, Y = screenY };
        ScreenToClient(hWnd, ref pt);
        var lParam = MakeLParam(pt.X, pt.Y);
        uint downMsg = WM_LBUTTONDOWN;
        uint upMsg = WM_LBUTTONUP;
        IntPtr wParamDown = (IntPtr)0x0001;
        if (button == "right") { downMsg = WM_RBUTTONDOWN; upMsg = WM_RBUTTONUP; wParamDown = (IntPtr)0x0002; }
        else if (button == "middle") { downMsg = WM_MBUTTONDOWN; upMsg = WM_MBUTTONUP; wParamDown = (IntPtr)0x0010; }

        PostMessage(hWnd, WM_MOUSEMOVE, IntPtr.Zero, lParam);
        for (int i = 0; i < Math.Max(1, clicks); i++) {
            PostMessage(hWnd, downMsg, wParamDown, lParam);
            PostMessage(hWnd, upMsg, IntPtr.Zero, lParam);
        }
    }

    public static void SendUnicodeString(string text) {
        if (string.IsNullOrEmpty(text)) return;
        // Normalize CRLF -> LF and strip NUL bytes cleanly
        string normalized = text.Replace("\r\n", "\n").Replace("\r", "\n").Replace("\0", "");
        foreach (char ch in normalized) {
            if (ch == '\n') {
                SendTaggedKey(VK_RETURN, 0, 0);
                SendTaggedKey(VK_RETURN, 0, KEYEVENTF_KEYUP);
            } else if (ch == '\t') {
                SendTaggedKey(VK_TAB, 0, 0);
                SendTaggedKey(VK_TAB, 0, KEYEVENTF_KEYUP);
            } else {
                SendTaggedKey(0, (ushort)ch, KEYEVENTF_UNICODE);
                SendTaggedKey(0, (ushort)ch, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
            }
        }
    }

    public static void ReleaseAllHeldInputs() {
        // VK_CONTROL (0x11), VK_SHIFT (0x10), VK_MENU/Alt (0x12), VK_LWIN (0x5B), VK_RWIN (0x5C)
        ushort[] mods = { 0x11, 0x10, 0x12, 0x5B, 0x5C };
        foreach (ushort vk in mods) {
            SendTaggedKey(vk, 0, KEYEVENTF_KEYUP);
        }
        SendTaggedMouse(MOUSEEVENTF_LEFTUP, 0);
        SendTaggedMouse(MOUSEEVENTF_RIGHTUP, 0);
        SendTaggedMouse(MOUSEEVENTF_MIDDLEUP, 0);
    }
}
"@

[LibreDiveWin32]::EnablePerMonitorDpiV2()

function Decode-PayloadText {
    if ($TextStdin) {
        return [Console]::In.ReadToEnd()
    }
    if (-not [string]::IsNullOrEmpty($TextBase64)) {
        $bytes = [Convert]::FromBase64String($TextBase64)
        return [System.Text.Encoding]::UTF8.GetString($bytes)
    }
    return ''
}

switch ($Op) {
    'cursor' {
        $pt = New-Object LibreDiveWin32+POINT
        [void][LibreDiveWin32]::GetCursorPos([ref]$pt)
        ConvertTo-Json -InputObject @{ x = $pt.X; y = $pt.Y } -Compress
    }
    'move' {
        [void][LibreDiveWin32]::SetCursorPos($X, $Y)
    }
    'click' {
        if ($Delivery -eq 'background' -and $Hwnd -gt 0) {
            [LibreDiveWin32]::SendBackgroundClick([IntPtr]$Hwnd, $X, $Y, $Button, $Clicks)
        } else {
            [void][LibreDiveWin32]::SetCursorPos($X, $Y)
            $downFlag = switch ($Button) {
                'right'  { [LibreDiveWin32]::MOUSEEVENTF_RIGHTDOWN }
                'middle' { [LibreDiveWin32]::MOUSEEVENTF_MIDDLEDOWN }
                default  { [LibreDiveWin32]::MOUSEEVENTF_LEFTDOWN }
            }
            $upFlag = switch ($Button) {
                'right'  { [LibreDiveWin32]::MOUSEEVENTF_RIGHTUP }
                'middle' { [LibreDiveWin32]::MOUSEEVENTF_MIDDLEUP }
                default  { [LibreDiveWin32]::MOUSEEVENTF_LEFTUP }
            }
            for ($i = 0; $i -lt [Math]::Max(1, $Clicks); $i++) {
                [LibreDiveWin32]::SendTaggedMouse($downFlag, 0)
                [LibreDiveWin32]::SendTaggedMouse($upFlag, 0)
            }
        }
    }
    'drag' {
        [void][LibreDiveWin32]::SetCursorPos($X, $Y)
        [LibreDiveWin32]::SendTaggedMouse([LibreDiveWin32]::MOUSEEVENTF_LEFTDOWN, 0)
        [void][LibreDiveWin32]::SetCursorPos($ToX, $ToY)
        [LibreDiveWin32]::SendTaggedMouse([LibreDiveWin32]::MOUSEEVENTF_LEFTUP, 0)
    }
    'scroll' {
        [void][LibreDiveWin32]::SetCursorPos($X, $Y)
        if ($Dy -ne 0) {
            $delta = [uint32]([BitConverter]::ToUInt32([BitConverter]::GetBytes([int](-$Dy * 120)), 0))
            [LibreDiveWin32]::SendTaggedMouse([LibreDiveWin32]::MOUSEEVENTF_WHEEL, $delta)
        }
        if ($Dx -ne 0) {
            $hDelta = [uint32]([BitConverter]::ToUInt32([BitConverter]::GetBytes([int]($Dx * 120)), 0))
            [LibreDiveWin32]::SendTaggedMouse([LibreDiveWin32]::MOUSEEVENTF_HWHEEL, $hDelta)
        }
    }
    'type' {
        $decoded = Decode-PayloadText
        if (-not [string]::IsNullOrEmpty($decoded)) {
            [LibreDiveWin32]::SendUnicodeString($decoded)
        }
    }
    'hotkey' {
        if (-not [string]::IsNullOrWhiteSpace($Keys)) {
            $vks = $Keys.Split(',') | ForEach-Object { [uint16]$_.Trim() }
            foreach ($vk in $vks) {
                [LibreDiveWin32]::SendTaggedKey($vk, 0, 0)
            }
            for ($i = $vks.Count - 1; $i -ge 0; $i--) {
                [LibreDiveWin32]::SendTaggedKey($vks[$i], 0, [LibreDiveWin32]::KEYEVENTF_KEYUP)
            }
        }
    }
    'focus' {
        if ($Hwnd -gt 0) {
            [void][LibreDiveWin32]::SetForegroundWindow([IntPtr]$Hwnd)
        }
    }
    'launch' {
        $target = (Decode-PayloadText).Trim()
        if (-not [string]::IsNullOrWhiteSpace($target)) {
            Start-Process -FilePath $target
        }
    }
    'exclude-capture' {
        if ($Hwnd -gt 0) {
            $ok = [LibreDiveWin32]::SetWindowDisplayAffinity([IntPtr]$Hwnd, [LibreDiveWin32]::WDA_EXCLUDEFROMCAPTURE)
            ConvertTo-Json -InputObject @{ ok = [bool]$ok; hwnd = $Hwnd; affinity = [LibreDiveWin32]::WDA_EXCLUDEFROMCAPTURE } -Compress
        }
    }
    'release' {
        [LibreDiveWin32]::ReleaseAllHeldInputs()
    }
}
