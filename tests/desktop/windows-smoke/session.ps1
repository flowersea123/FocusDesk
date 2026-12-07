Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class ClientDesktop {
    [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("user32.dll")] public static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr h, int i, StringBuilder s, int bytes, out int needed);
    [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
    public static string InputDesktop() {
        var h = OpenInputDesktop(0, false, 1);
        if (h == IntPtr.Zero) return "";
        try { var s = new StringBuilder(256); int needed; return GetUserObjectInformation(h, 2, s, s.Capacity * 2, out needed) ? s.ToString() : ""; }
        finally { CloseDesktop(h); }
    }
}
'@
$session = (Get-Process -Id $PID).SessionId
$tray = $session -gt 0 -and [ClientDesktop]::GetShellWindow() -ne [IntPtr]::Zero
$capture = $tray -and $session -eq [ClientDesktop]::WTSGetActiveConsoleSessionId() -and [ClientDesktop]::InputDesktop() -eq 'Default'
[pscustomobject]@{ tray = [bool]$tray; capture = [bool]$capture; session = $session }
