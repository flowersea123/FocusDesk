# Read-only diagnostics for a failed recording of the synthetic CoastalReader window.
param([Parameter(Mandatory)][int]$FixturePid, [Parameter(Mandatory)][string]$ProductRuntime)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SmokeDesktopInfo {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    delegate bool ChildVisitor(IntPtr hwnd, IntPtr state);
    [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern bool SystemParametersInfo(uint action, uint param, out RECT rect, uint flags);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int i, StringBuilder text, int bytes, out int required);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT rect);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd, ChildVisitor callback, IntPtr state);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(POINT point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr child, uint flag);
    public static string InputDesktop() {
        var h = OpenInputDesktop(0,false,1);
        if (h == IntPtr.Zero) return "missing";
        try {
            var name = new StringBuilder(256); int required;
            if (!GetUserObjectInformation(h,2,name,name.Capacity*2,out required)) return "missing";
            return String.Equals(name.ToString(),"Default",StringComparison.OrdinalIgnoreCase) ? "Default" : "other";
        } finally { CloseDesktop(h); }
    }
    public static string CenterHit(IntPtr window, bool stopButton) {
        if (window == IntPtr.Zero) return "missing";
        if (!IsWindowVisible(window)) return "hidden";
        var target = window;
        if (stopButton) {
            target = IntPtr.Zero;
            EnumChildWindows(window,delegate(IntPtr child,IntPtr unused) {
                var name = new StringBuilder(128);
                if (GetClassName(child,name,name.Capacity)>0 && name.ToString().IndexOf("BUTTON",StringComparison.OrdinalIgnoreCase)>=0) {
                    target=child; return false;
                }
                return true;
            },IntPtr.Zero);
            if (target == IntPtr.Zero) return "missing";
        }
        RECT rect;
        if (!GetWindowRect(target,out rect) || rect.Right<=rect.Left || rect.Bottom<=rect.Top) return "empty";
        var point = new POINT {X=rect.Left+(rect.Right-rect.Left)/2,Y=rect.Top+(rect.Bottom-rect.Top)/2};
        return GetAncestor(WindowFromPhysicalPoint(point),2) == window ? "hit" : "miss";
    }
}
'@
# Physical-pixel window/monitor measurements, including mixed-DPI displays.
[void][SmokeDesktopInfo]::SetThreadDpiAwarenessContext([IntPtr](-4))
$session = (Get-Process -Id $PID).SessionId
$fixture = Get-Process -Id $FixturePid -ErrorAction SilentlyContinue
$fixtureHwnd = [IntPtr]::Zero
if ($fixture -and $fixture.ProcessName -eq 'CoastalReader' -and $fixture.SessionId -eq $session) {
    $fixtureHwnd = $fixture.MainWindowHandle
}
$indicatorHwnd = [IntPtr]::Zero
foreach ($helper in @(Get-CimInstance Win32_Process -Filter "Name='FocusDeskCapture.exe'" -ErrorAction SilentlyContinue)) {
    if ($helper.SessionId -ne $session) { continue }
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($helper.ParentProcessId)" -ErrorAction SilentlyContinue
    if ($parent.ExecutablePath -ine $ProductRuntime) { continue }
    $process = Get-Process -Id $helper.ProcessId -ErrorAction SilentlyContinue
    if ($process) { $indicatorHwnd = $process.MainWindowHandle; break }
}
$area = New-Object SmokeDesktopInfo+RECT
$size = 'unavailable'
if ([SmokeDesktopInfo]::SystemParametersInfo(48,0,[ref]$area,0)) {
    $size = "$($area.Right-$area.Left)x$($area.Bottom-$area.Top)"
}
[ordered]@{
    session=$session
    activeConsole=[SmokeDesktopInfo]::WTSGetActiveConsoleSessionId()
    inputDesktop=[SmokeDesktopInfo]::InputDesktop()
    monitors=[SmokeDesktopInfo]::GetSystemMetrics(80)
    workArea=$size
    fixtureCenter=[SmokeDesktopInfo]::CenterHit($fixtureHwnd,$false)
    stopButtonCenter=[SmokeDesktopInfo]::CenterHit($indicatorHwnd,$true)
} | ConvertTo-Json -Compress
