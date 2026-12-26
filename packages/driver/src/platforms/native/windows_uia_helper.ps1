# LibreDive Windows Native UIAutomation, Foreground Window, Multi-DPI Display & Capture Helper
# Uses .NET System.Windows.Automation (with strict IsPassword redaction) + Win32 per-monitor DPI.

param(
    [ValidateSet('tree', 'foreground', 'displays', 'capture')]
    [string]$Mode = 'tree',
    [int]$TargetPid = 0,
    [int]$MaxElements = 120,
    [string]$OutPath = ''
)

$ErrorActionPreference = 'Stop'

function Get-UiaTree {
    param([int]$PidFilter, [int]$Limit)

    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes

    $root = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $root) {
        $root = [System.Windows.Automation.AutomationElement]::RootElement
    }

    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $win = $root
    while ($null -ne $win -and $win.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window) {
        $parent = $walker.GetParent($win)
        if ($null -eq $parent -or $parent -eq [System.Windows.Automation.AutomationElement]::RootElement) {
            break
        }
        $win = $parent
    }

    $cond = [System.Windows.Automation.Condition]::TrueCondition
    $nodes = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    $list = New-Object System.Collections.ArrayList
    $id = 1
    $allowed = @('button', 'edit', 'hyperlink', 'menuitem', 'checkbox', 'radiobutton', 'tabitem', 'combobox', 'listitem', 'slider', 'spinner', 'document')

    foreach ($n in $nodes) {
        if ($list.Count -ge $Limit) { break }
        try {
            $c = $n.Current
            if ($PidFilter -gt 0 -and [int]$c.ProcessId -ne $PidFilter) { continue }
            $r = $c.BoundingRectangle
            if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0) { continue }

            $rawRole = $c.ControlType.ProgrammaticName.Replace('ControlType.', '').ToLower()
            if ($rawRole -notin $allowed) { continue }

            $nameStr = if ($c.Name) { [string]$c.Name } else { $rawRole }
            # CRITICAL PRIVACY INVARIANT: Redact IsPassword controls & password-labeled inputs!
            $isSensitive = [bool]$c.IsPassword -or ($nameStr -match '(?i)\b(password|passcode|pin|cvv)\b')
            $mappedRole = if ($isSensitive) {
                'password'
            } elseif ($rawRole -eq 'edit') {
                'textfield'
            } elseif ($rawRole -eq 'hyperlink') {
                'link'
            } elseif ($rawRole -eq 'tabitem') {
                'tab'
            } elseif ($rawRole -eq 'radiobutton') {
                'radio'
            } else {
                $rawRole
            }

            $valueStr = $null
            if (-not $isSensitive) {
                $valPattern = $null
                if ($n.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valPattern)) {
                    $v = [string]$valPattern.Current.Value
                    if ($v.Length -gt 160) { $v = $v.Substring(0, 160) }
                    if ($v.Length -gt 0) { $valueStr = $v }
                }
            }

            $obj = [ordered]@{
                id          = $id
                role        = $mappedRole
                name        = $nameStr
                bounds      = @{ x = [int]$r.X; y = [int]$r.Y; width = [int]$r.Width; height = [int]$r.Height }
                enabled     = [bool]$c.IsEnabled
                focused     = [bool]$c.HasKeyboardFocus
                actions     = if ($mappedRole -eq 'textfield') { @('focus', 'setValue') } else { @('press', 'focus') }
                pid         = [int]$c.ProcessId
                isSensitive = $isSensitive
            }
            if ($null -ne $valueStr -and -not $isSensitive) {
                $obj.value = $valueStr
            }

            [void]$list.Add([PSCustomObject]$obj)
            $id++
        } catch {
            # Skip detached/off-screen elements cleanly
        }
    }

    if ($list.Count -eq 0) {
        Write-Output '[]'
    } else {
        ConvertTo-Json -InputObject @($list) -Depth 5 -Compress
    }
}

function Get-ForegroundWindowInfo {
    Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class LibreDiveWinFg {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
}
"@
    $hwnd = [LibreDiveWinFg]::GetForegroundWindow()
    $sb = New-Object System.Text.StringBuilder 512
    [void][LibreDiveWinFg]::GetWindowText($hwnd, $sb, 512)
    $wpid = [uint32]0
    [void][LibreDiveWinFg]::GetWindowThreadProcessId($hwnd, [ref]$wpid)
    $rect = New-Object LibreDiveWinFg+RECT
    $hasRect = [LibreDiveWinFg]::GetWindowRect($hwnd, [ref]$rect)
    $proc = Get-Process -Id $wpid -ErrorAction SilentlyContinue

    $out = [ordered]@{
        pid      = [int]$wpid
        windowId = $hwnd.ToString()
        title    = $sb.ToString()
        appName  = if ($proc) { $proc.ProcessName } else { 'Windows' }
    }
    if ($hasRect -and ($rect.Right -gt $rect.Left) -and ($rect.Bottom -gt $rect.Top)) {
        $out.bounds = @{
            x      = [int]$rect.Left
            y      = [int]$rect.Top
            width  = [int]($rect.Right - $rect.Left)
            height = [int]($rect.Bottom - $rect.Top)
        }
    }
    ConvertTo-Json -InputObject $out -Depth 4 -Compress
}

function Get-AllDisplays {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type @"
using System;
using System.Runtime.InteropServices;

public static class LibreDiveWinDpi {
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X, Y; }

    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT pt, uint dwFlags);
    [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);

    public static void EnablePerMonitorDpiV2() {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
    }

    public static uint QueryDpiX(int x, int y) {
        try {
            var hmon = MonitorFromPoint(new POINT { X = x, Y = y }, 2);
            uint dx = 96, dy = 96;
            if (GetDpiForMonitor(hmon, 0, out dx, out dy) == 0 && dx > 0) return dx;
        } catch {}
        return 96;
    }
}
"@
    [LibreDiveWinDpi]::EnablePerMonitorDpiV2()
    $screens = [System.Windows.Forms.Screen]::AllScreens
    $list = New-Object System.Collections.ArrayList
    foreach ($s in $screens) {
        $cx = [int]($s.Bounds.X + ($s.Bounds.Width / 2))
        $cy = [int]($s.Bounds.Y + ($s.Bounds.Height / 2))
        $dpiX = [int][LibreDiveWinDpi]::QueryDpiX($cx, $cy)
        $item = [ordered]@{
            DeviceName  = $s.DeviceName
            Primary     = [bool]$s.Primary
            Bounds      = @{ X = $s.Bounds.X; Y = $s.Bounds.Y; Width = $s.Bounds.Width; Height = $s.Bounds.Height }
            WorkingArea = @{ X = $s.WorkingArea.X; Y = $s.WorkingArea.Y; Width = $s.WorkingArea.Width; Height = $s.WorkingArea.Height }
            DpiX        = $dpiX
            DpiScale    = [Math]::Round($dpiX / 96.0, 3)
        }
        [void]$list.Add([PSCustomObject]$item)
    }
    ConvertTo-Json -InputObject @($list) -Depth 5 -Compress
}

function Invoke-ScreenCapture {
    param([string]$FilePath)
    if ([string]::IsNullOrWhiteSpace($FilePath)) {
        throw 'OutPath is required for -Mode capture'
    }
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class LibreDiveCapDpi {
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
}
"@
    try { [void][LibreDiveCapDpi]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
        $bmp.Save($FilePath, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $g.Dispose()
        $bmp.Dispose()
    }
}

switch ($Mode) {
    'tree'       { Get-UiaTree -PidFilter $TargetPid -Limit $MaxElements }
    'foreground' { Get-ForegroundWindowInfo }
    'displays'   { Get-AllDisplays }
    'capture'    { Invoke-ScreenCapture -FilePath $OutPath }
}
