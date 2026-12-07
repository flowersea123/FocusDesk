// This observer emits owners of the foreground and two test-owned hit targets.
// It never samples pixels, window titles, command lines, or keyboard/mouse input.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class DesktopSurface {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    delegate bool Visitor(IntPtr window, IntPtr state);
    [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint rights, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr handle, uint flags, StringBuilder value, ref uint length);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)] static extern int GetPackageFamilyName(IntPtr handle, ref uint length,StringBuilder family);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)] static extern int GetApplicationUserModelId(IntPtr handle, ref uint length,StringBuilder identity);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern bool SystemParametersInfo(uint action, uint param, out RECT rect, uint flags);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint id);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle, int i, StringBuilder text, int bytes, out int required);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr handle);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window,out RECT rect);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window,Visitor visitor,IntPtr state);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window,StringBuilder name,int length);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(POINT point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr child,uint flag);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int length);
    static string ObjectName(IntPtr handle,string expected) {
        var name = new StringBuilder(256); int required;
        if (handle==IntPtr.Zero || !GetUserObjectInformation(handle,2,name,name.Capacity*2,out required)) return "missing";
        return String.Equals(name.ToString(),expected,StringComparison.OrdinalIgnoreCase) ? expected : "other";
    }
    public static string WindowStation() { return ObjectName(GetProcessWindowStation(),"WinSta0"); }
    public static string ThreadDesktop() { return ObjectName(GetThreadDesktop(GetCurrentThreadId()),"Default"); }
    public static string InputDesktop() {
        var handle = OpenInputDesktop(0,false,1);
        if (handle == IntPtr.Zero) return "missing";
        try { return ObjectName(handle,"Default"); }
        finally { CloseDesktop(handle); }
    }
    public static string[] Identity(uint pid) {
        var handle = OpenProcess(0x1000,false,pid);
        if (handle == IntPtr.Zero) return new string[] {"","",""};
        try {
            uint length=32768;
            var image=new StringBuilder((int)length);
            string path=QueryFullProcessImageName(handle,0,image,ref length) ? image.ToString() : "";
            length=256;
            var family=new StringBuilder((int)length);
            string package=GetPackageFamilyName(handle,ref length,family)==0 ? family.ToString() : "";
            length=256;
            var identity=new StringBuilder((int)length);
            return new string[] { path, package, GetApplicationUserModelId(handle,ref length,identity)==0 ? identity.ToString() : "" };
        } finally { CloseHandle(handle); }
    }
    public static string ClassName(IntPtr window) {
        var name=new StringBuilder(128);
        GetClassName(window,name,name.Capacity);
        return name.ToString();
    }
    static bool Visible(IntPtr window) {
        int cloaked;
        return window!=IntPtr.Zero && IsWindowVisible(window) && !IsIconic(window) &&
            (DwmGetWindowAttribute(window,14,out cloaked,4)!=0 || cloaked==0);
    }
    static bool Contains(IntPtr window,POINT point) {
        RECT rect;
        return Visible(window) && GetWindowRect(window,out rect) && point.X>=rect.Left && point.X<rect.Right && point.Y>=rect.Top && point.Y<rect.Bottom;
    }
    public static IntPtr StopButton(IntPtr window) {
        if (window==IntPtr.Zero) return IntPtr.Zero;
        var button=IntPtr.Zero;
        EnumChildWindows(window, delegate(IntPtr child,IntPtr unused) {
            if (ClassName(child).IndexOf("BUTTON",StringComparison.OrdinalIgnoreCase)<0) return true;
            button=child;return false;
        },IntPtr.Zero);
        return button;
    }
    public static IntPtr CenterWindow(IntPtr target) {
        RECT rect;
        if (!Visible(target) || !GetWindowRect(target,out rect) || rect.Left>=rect.Right || rect.Top>=rect.Bottom) return IntPtr.Zero;
        return WindowFromPhysicalPoint(new POINT {X=rect.Left+(rect.Right-rect.Left)/2,Y=rect.Top+(rect.Bottom-rect.Top)/2});
    }
    public static uint Owner(IntPtr window) {
        uint pid; GetWindowThreadProcessId(window,out pid); return pid;
    }
    public static IntPtr Root(IntPtr window) { return GetAncestor(window,2); }
    public static bool OwnButtonHit(IntPtr button) {
        RECT rect;
        if (!Visible(button) || !GetWindowRect(button,out rect)) return false;
        var point=new POINT {X=rect.Left+(rect.Right-rect.Left)/2,Y=rect.Top+(rect.Bottom-rect.Top)/2};
        return WindowFromPhysicalPoint(point)==button;
    }
    public static uint[] Owners(IntPtr target,bool hitTest) {
        if (!Visible(target)) return new uint[0];
        RECT rect;
        if (!GetWindowRect(target,out rect) || rect.Left>=rect.Right || rect.Top>=rect.Bottom) return new uint[0];
        var point=new POINT {X=rect.Left+(rect.Right-rect.Left)/2, Y=rect.Top+(rect.Bottom-rect.Top)/2};
        var window=hitTest ? WindowFromPhysicalPoint(point) : target;
        if (window==IntPtr.Zero) return new uint[0];
        var root=GetAncestor(window,2);
        var owners=new List<uint>();
        uint pid;
        GetWindowThreadProcessId(window,out pid); owners.Add(pid);
        // A shared UWP frame has its own PID. Identify its actually visible app at this point.
        if (ClassName(root)=="ApplicationFrameWindow") {
            EnumChildWindows(root,delegate(IntPtr child,IntPtr unused) {
                if (ClassName(child)=="Windows.UI.Core.CoreWindow" && Contains(child,point)) {
                    uint owner; GetWindowThreadProcessId(child,out owner);
                    if (!owners.Contains(owner)) owners.Add(owner);
                }
                return true;
            },IntPtr.Zero);
        }
        return owners.ToArray();
    }
    public static bool ForegroundCovers(IntPtr target) {
        RECT rect;
        if (!Visible(target) || !GetWindowRect(target,out rect)) return false;
        return Contains(GetForegroundWindow(),new POINT {X=rect.Left+(rect.Right-rect.Left)/2,Y=rect.Top+(rect.Bottom-rect.Top)/2});
    }
}
