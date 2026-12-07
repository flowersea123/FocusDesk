// This desktop helper draws its own persistent Stop button. PrintWindow asks
// the selected HWND to paint into an in-memory bitmap, without sampling a monitor.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class Recorder : Form {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int size; public Rect monitor, work; public uint flags; }
    delegate void EventHook(IntPtr hook, uint evt, IntPtr window, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
    [DllImport("user32.dll", EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, uint attribute, out int value, int size);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr target, uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    // POINT is exactly two signed 32-bit coordinates passed as one 8-byte
    // integer aggregate on Windows x64/ARM64. Avoid System.Drawing.Point's
    // managed struct marshalling at this native hit-test boundary.
    [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(long point);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromRect(ref Rect rect, uint flags);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flag);
    [DllImport("user32.dll", SetLastError=true)] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder value, int length, out int needed);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, EventHook callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);

    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1500000 };
    static readonly object Output = new object();
    static Regex sensitive, ownPage;
    static int ourSession;
    static int ourPid;
    readonly Button stop = new Button();
    readonly System.Windows.Forms.Timer bootstrap = new System.Windows.Forms.Timer { Interval=60 };
    IntPtr windowHandle, stopHandle, hook;
    EventHook onForeground;
    int changed, busy, protectedEnding;
    volatile bool ended;
    string blocker="none", blockerGroup="unknown";
    bool protectedBlocker;
    const string protectedNotice="Windows 正在显示首次设置、隐私或安全提示。完成提示后，请再次点击「开始记录」。";

    static void Emit(object message) {
        lock (Output) {
            try { Console.WriteLine(Json.Serialize(message)); Console.Out.Flush(); }
            catch (IOException) { Environment.Exit(0); }
        }
    }
    static string DesktopIssue() {
        if (!Environment.UserInteractive) return "录制进程没有连接到可交互的 Windows 用户桌面。请从本机应用窗口重新开始。";
        if (ourSession != WTSGetActiveConsoleSessionId()) return "录制进程不在当前本机控制台会话中。请回到已登录的本机桌面重新开始。";
        IntPtr desktop = OpenInputDesktop(0, false, 0x0001); // DESKTOP_READOBJECTS
        if (desktop == IntPtr.Zero) return "Windows 不允许读取当前输入桌面。请解锁桌面并关闭系统安全提示后重新开始。";
        try {
            StringBuilder name = new StringBuilder(256);
            int needed;
            if (!GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed)) return "无法确认当前 Windows 输入桌面，录制未开始。";
            return String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase) ? null :
                "当前是锁屏或系统安全桌面。请回到已解锁的普通桌面重新开始。";
        } finally { CloseDesktop(desktop); }
    }
    static bool UnlockedDesktop() { return DesktopIssue() == null; }
    static IntPtr PhysicalCoordinates() {
        try {
            IntPtr previous=SetThreadDpiAwarenessContext(new IntPtr(-4)); // PER_MONITOR_AWARE_V2
            return previous!=IntPtr.Zero ? previous : SetThreadDpiAwarenessContext(new IntPtr(-3));
        } catch (EntryPointNotFoundException) { return IntPtr.Zero; }
    }
    static void RestoreCoordinates(IntPtr previous) { if(previous!=IntPtr.Zero) SetThreadDpiAwarenessContext(previous); }
    static bool MonitorArea(IntPtr monitor, out MonitorInfo info) {
        info=new MonitorInfo(); info.size=Marshal.SizeOf(typeof(MonitorInfo));
        return monitor!=IntPtr.Zero && GetMonitorInfo(monitor,ref info);
    }
    static long PackedPoint(int x,int y) { return unchecked((long)(((ulong)(uint)y<<32)|(uint)x)); }
    static bool ProtectedWindow(IntPtr window) {
        if(window==IntPtr.Zero)return false;
        IntPtr root=GetAncestor(window,2); if(root==IntPtr.Zero)root=window;
        uint affinity; if(GetWindowDisplayAffinity(root,out affinity) && affinity!=0)return true;
        uint pid; if(GetWindowThreadProcessId(root,out pid)==0 || pid==0)return false;
        try {
            using(Process process=Process.GetProcessById((int)pid)) {
                string app=process.ProcessName;
                // WWAHost is an opaque Windows HTML application host used by
                // OOBE privacy on the hosted Arm desktop. Treat that host as a
                // protected system surface rather than trying to cover it.
                if(Regex.IsMatch(app,"^(?:msoobe|oobe|oobeldr|UserOOBEBroker|CloudExperienceHost(?:Broker)?|OOBENetworkConnectionFlow|WWAHost|LogonUI|LockApp|CredentialUIBroker|consent)$",RegexOptions.IgnoreCase))return true;
                if(Regex.IsMatch(app,"^(?:RuntimeBroker|ApplicationFrameHost|SystemSettings|ShellExperienceHost)$",RegexOptions.IgnoreCase)) {
                    StringBuilder title=new StringBuilder(512); GetWindowText(root,title,title.Capacity);
                    return Regex.IsMatch(title.ToString(),"^(?:Choose privacy settings for your device|Let.?s finish setting up your (?:PC|device)|Windows (?:Setup|Security)|为你的设备选择隐私设置|让我们完成设备设置|Windows (?:设置|安全中心))$",RegexOptions.IgnoreCase);
                }
            }
        } catch (System.ComponentModel.Win32Exception) { return true; }
        catch (InvalidOperationException) { /* A closed window is not an attested protected surface. */ }
        catch (ArgumentException) { }
        return false;
    }
    void BlockerAt(IntPtr hit) {
        blocker="none";blockerGroup="unknown";protectedBlocker=false;
        if(hit==IntPtr.Zero)return;
        IntPtr root=GetAncestor(hit,2); if(root==IntPtr.Zero)root=hit;
        uint pid;GetWindowThreadProcessId(root,out pid);
        if(root==windowHandle || pid==(uint)ourPid) {blocker="self";return;}
        blocker="other";
        if(ProtectedWindow(root)) {blockerGroup="system-protected";protectedBlocker=true;return;}
        StringBuilder name=new StringBuilder(256);GetClassName(root,name,name.Capacity);
        if(Regex.IsMatch(name.ToString(),"^(?:Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd|DV2ControlHost)$",RegexOptions.IgnoreCase)) {blockerGroup="shell";return;}
        try {
            using(Process process=Process.GetProcessById((int)pid)) {
                string app=process.ProcessName;
                if(Regex.IsMatch(app,"^(?:explorer|StartMenuExperienceHost|ShellExperienceHost|SearchHost|SearchApp)$",RegexOptions.IgnoreCase))blockerGroup="shell";
                else if(Regex.IsMatch(app,"^(?:chrome|msedge|firefox|brave|opera|vivaldi|arc)$",RegexOptions.IgnoreCase))blockerGroup="browser";
            }
        } catch { /* Emit only broad, nonidentifying classifications. */ }
    }
    string IndicatorIssue() {
        blocker="none";blockerGroup="unknown";protectedBlocker=false;
        IntPtr previous=PhysicalCoordinates();
        if(previous==IntPtr.Zero)return "无法确认停止按钮的物理屏幕坐标，录制未开始。";
        try { return PhysicalIndicatorIssue(); }
        finally {RestoreCoordinates(previous);}
    }
    string PhysicalIndicatorIssue() {
        Rect area;
        if (!IsWindowVisible(windowHandle) || IsIconic(windowHandle)) return "录制状态窗口尚未显示或已最小化。";
        if (!IsWindowVisible(stopHandle) || !IsWindowEnabled(stopHandle)) return "停止录制按钮尚未显示或不可点击。";
        if (!GetWindowRect(stopHandle, out area) || area.right <= area.left || area.bottom <= area.top) return "无法确认停止录制按钮的屏幕位置。";
        Rectangle button = Rectangle.FromLTRB(area.left,area.top,area.right,area.bottom);
        MonitorInfo monitor;
        if (!MonitorArea(MonitorFromRect(ref area,0),out monitor) || area.left<monitor.monitor.left || area.top<monitor.monitor.top ||
            area.right>monitor.monitor.right || area.bottom>monitor.monitor.bottom) return "停止录制按钮未完整位于可见屏幕内。请调整显示器布局后重新开始。";
        int inset = Math.Max(1, Math.Min(6, Math.Min(button.Width,button.Height)/4));
        Point[] points = {new Point((area.left+area.right)/2,(area.top+area.bottom)/2),
            new Point(area.left+inset,area.top+inset),new Point(area.right-inset-1,area.top+inset),
            new Point(area.left+inset,area.bottom-inset-1),new Point(area.right-inset-1,area.bottom-inset-1)};
        foreach (Point point in points) {
            IntPtr hit = WindowFromPhysicalPoint(PackedPoint(point.X,point.Y));
            if (hit == IntPtr.Zero || GetAncestor(hit,2) != windowHandle || (hit != stopHandle && !IsChild(stopHandle,hit))) {
                BlockerAt(hit);
                return "停止录制按钮的可点击区域尚不可见或被其他窗口遮挡。";
            }
        }
        return null;
    }
    bool IndicatorVisible() { return IndicatorIssue() == null; }
    class Target {
        public IntPtr handle;
        public uint pid;
        public string app, title;
        public int width, height;
        public bool Matches(Target b) {
            return b != null && handle == b.handle && pid == b.pid && app == b.app && title == b.title && width == b.width && height == b.height;
        }
    }
    Target Front() {
        if (ended || !UnlockedDesktop()) return null;
        IntPtr h = GetForegroundWindow();
        if(ProtectedWindow(h)) {StopForProtectedSurface();return null;}
        if(!IndicatorVisible()) {if(protectedBlocker)StopForProtectedSurface();return null;}
        if (h == IntPtr.Zero || h == windowHandle || h == GetDesktopWindow() || h == GetShellWindow() ||
            h != GetAncestor(h,2) || !IsWindowVisible(h) || IsIconic(h)) return null;
        int cloaked;
        if (DwmGetWindowAttribute(h,14,out cloaked,4) != 0 || cloaked != 0) return null;
        uint affinity;
        bool affinityKnown = GetWindowDisplayAffinity(h,out affinity);
        if (affinityKnown ? affinity != 0 : (GetWindowLong(h,-20) & 0x00080000) != 0) return null;
        uint pid;
        if (GetWindowThreadProcessId(h,out pid) == 0 || pid == 0) return null;
        StringBuilder className = new StringBuilder(256), title = new StringBuilder(4097);
        if (GetClassName(h,className,className.Capacity) == 0 || GetWindowText(h,title,title.Capacity) == 0 || title.Length >= 4096) return null;
        if (Regex.IsMatch(className.ToString(), "^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd)$")) return null;
        using (Process process = Process.GetProcessById((int)pid)) {
            string app = process.ProcessName;
            string caption = Regex.Replace(title.ToString(), @"[\p{Cc}\p{Zl}\p{Zp}]", " ").Trim();
            if (process.SessionId != ourSession || caption.Length == 0 || sensitive.IsMatch(app+" "+className+" "+caption) ||
                ownPage.IsMatch(caption) || Regex.IsMatch(app,"^FocusDesk(?:Capture|Recorder|Host|Hub)?$",RegexOptions.IgnoreCase)) return null;
            Rect client;
            if (!GetClientRect(h,out client) || client.right < 32 || client.bottom < 32 ||
                client.right > 8192 || client.bottom > 8192 || (long)client.right * client.bottom > 18000000L) return null;
            return new Target {handle=h,pid=pid,app=app,title=caption,width=client.right,height=client.bottom};
        }
    }
    static bool ValidIdentityText(string text) {
        if (String.IsNullOrEmpty(text)) return false;
        int count = 0;
        for (int i = 0; i < text.Length; i += Char.IsSurrogatePair(text,i) ? 2 : 1) {
            if (++count > 60) return false;
            switch (CharUnicodeInfo.GetUnicodeCategory(text,i)) {
                case UnicodeCategory.Control: case UnicodeCategory.Format: case UnicodeCategory.Surrogate:
                case UnicodeCategory.PrivateUse: case UnicodeCategory.OtherNotAssigned:
                case UnicodeCategory.LineSeparator: case UnicodeCategory.ParagraphSeparator: return false;
            }
        }
        return true;
    }

    static string CaptureAppKey(string app) {
        if (!ValidIdentityText(app)) return null;
        string normalized = app.Normalize(NormalizationForm.FormKC).Trim();
        // The Hub uses full Unicode lowercase. Legacy .NET's simple invariant
        // casing cannot determine contextual Greek sigma or supplementary capitals.
        for (int i=0; i<normalized.Length; i++) {
            if (normalized[i] == '\u03a3' || (Char.IsSurrogatePair(normalized,i) &&
                CharUnicodeInfo.GetUnicodeCategory(normalized,i) == UnicodeCategory.UppercaseLetter)) return null;
        }
        string key = normalized.Replace("\u0130","i\u0307").ToLowerInvariant();
        return ValidIdentityText(key) ? key : null;
    }
    public class CaptureRule { public string app {get;set;} public string mode {get;set;} }
    public class CaptureRequest { public CaptureRule[] capture {get;set;} }
    object CaptureFrame(CaptureRule[] rules) {
        int epoch = Volatile.Read(ref changed);
        Target first = Front();
        if (first == null) return null;
        string key = CaptureAppKey(first.app);
        if (key == null) return null;
        CaptureRule rule = Array.Find(rules, r => String.Equals(r.app, key, StringComparison.Ordinal));
        if (rule != null && rule.mode != "detail") {
            if (rule.mode != "time-only" || epoch != Volatile.Read(ref changed) || !first.Matches(Front())) return null;
            return new {kind="app-only", app=first.app, reason="policy"};
        }
        using (Bitmap raw = new Bitmap(first.width, first.height, PixelFormat.Format24bppRgb)) {
            using (Graphics surface = Graphics.FromImage(raw)) {
                surface.Clear(Color.Black);
                IntPtr dc = surface.GetHdc();
                bool success;
                try { success = PrintWindow(first.handle,dc,3); } // CLIENTONLY | RENDERFULLCONTENT
                finally { surface.ReleaseHdc(dc); }
                if (!success) {
                    if (epoch != Volatile.Read(ref changed) || !first.Matches(Front())) return null;
                    return new {kind="app-only", app=first.app, reason="obscured"};
                }
            }
            if (epoch != Volatile.Read(ref changed) || !first.Matches(Front())) return null;
            double scale = Math.Min(1.0,1440.0/Math.Max(raw.Width,raw.Height));
            using (Bitmap resized = new Bitmap(Math.Max(1,(int)(raw.Width*scale)),Math.Max(1,(int)(raw.Height*scale)))) {
                using (Graphics g = Graphics.FromImage(resized)) {
                    g.InterpolationMode = InterpolationMode.HighQualityBilinear;
                    g.DrawImage(raw,0,0,resized.Width,resized.Height);
                }
                // Some GPU and protected windows respond successfully with a blank surface.
                bool varied = false;
                int firstColor = resized.GetPixel(0,0).ToArgb();
                for (int y=0; y<resized.Height && !varied; y+=Math.Max(1,resized.Height/32))
                    for (int x=0; x<resized.Width && !varied; x+=Math.Max(1,resized.Width/32))
                        varied = resized.GetPixel(x,y).ToArgb() != firstColor;
                if (!varied) {
                    if (epoch != Volatile.Read(ref changed) || !first.Matches(Front())) return null;
                    return new {kind="app-only", app=first.app, reason="obscured"};
                }
                ImageCodecInfo codec = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
                using (MemoryStream bytes = new MemoryStream())
                using (EncoderParameters parameters = new EncoderParameters(1)) {
                    parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality,72L);
                    resized.Save(bytes,codec,parameters);
                    if (bytes.Length > 1048576 || epoch != Volatile.Read(ref changed) || !first.Matches(Front())) return null;
                    return new {image="data:image/jpeg;base64,"+Convert.ToBase64String(bytes.ToArray()),
                        app=first.app,windowId=first.pid+"/"+first.handle.ToInt64(),pageTitle=first.title};
                }
            }
        }
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    void FailStart(string message) { Emit(new {type="error",message=message,buttonHit=blocker,obstruction=blockerGroup}); Close(); }
    void StopForProtectedSurface() {
        if(ended || Interlocked.CompareExchange(ref protectedEnding,1,0)!=0)return;
        try {BeginInvoke((Action)delegate {if(!ended)FailStart(protectedNotice);});}
        catch (InvalidOperationException) { /* Closing is already in progress. */ }
    }
    bool PlaceIndicator(int corner, IntPtr monitor) {
        // Use the final native window size, after WinForms' DPI/font layout, on
        // the current foreground monitor. Never activate or steal input focus.
        IntPtr previous=PhysicalCoordinates();if(previous==IntPtr.Zero)return false;
        try {
            MonitorInfo screen;Rect window;
            if(!MonitorArea(monitor,out screen)||!GetWindowRect(windowHandle,out window))return false;
            int width=window.right-window.left,height=window.bottom-window.top;
            if(width<=0||height<=0||width>screen.work.right-screen.work.left||height>screen.work.bottom-screen.work.top)return false;
            int left=screen.work.left+16,right=screen.work.right-width-16,top=screen.work.top+16,bottom=screen.work.bottom-height-16;
            int x=Math.Max(screen.work.left,(corner==1||corner==3)?left:right);
            int y=Math.Max(screen.work.top,corner>=2?top:bottom);
            return SetWindowPos(windowHandle,new IntPtr(-1),x,y,0,0,0x0001|0x0010|0x0040); // NOSIZE | NOACTIVATE | SHOWWINDOW, TOPMOST
        } finally {RestoreCoordinates(previous);}
    }
    void StartReader() {
        // No stdin command or pixel worker exists until the visible Stop
        // button has passed real desktop/hit-test checks on two UI turns.
        Emit(new {type="ready"});
        Thread reader=new Thread(delegate() {
            try {
                string command;
                while ((command=Console.ReadLine()) != null) {
                    var request = Json.Deserialize<CaptureRequest>(command);
                    if (request == null || request.capture == null) break;
                    CaptureRule[] rules = request.capture;
                    if (Interlocked.CompareExchange(ref busy,1,0) != 0) continue;
                    ThreadPool.QueueUserWorkItem(delegate {
                        object frame=null;
                        try { frame=CaptureFrame(rules); } catch { /* A window may close at any point. */ }
                        Interlocked.Exchange(ref busy,0);
                        if (!ended) Emit(new {type="frame",frame=frame});
                    });
                }
                if (!ended) BeginInvoke((Action)Close);
            } catch { if (!ended) Environment.Exit(0); }
        });
        reader.IsBackground=true; reader.Start();
    }
    Recorder() {
        Text="FocusDesk 正在记录前台窗口"; TopMost=true; ShowInTaskbar=true;
        FormBorderStyle=FormBorderStyle.FixedToolWindow; MinimizeBox=false; MaximizeBox=false;
        StartPosition=FormStartPosition.Manual; ClientSize=new Size(300,54);
        Rectangle screen=Screen.FromHandle(GetForegroundWindow()).WorkingArea;
        Location=new Point(screen.Right-Width-16,screen.Bottom-Height-16);
        Label label=new Label {Text="●  正在记录前台窗口",AutoSize=true,Left=14,Top=18};
        stop.Text="停止 / Stop"; stop.SetBounds(203,10,86,34); stop.Click += delegate { Close(); };
        Controls.Add(label); Controls.Add(stop);
        Shown += delegate {
            windowHandle=Handle; stopHandle=stop.Handle;
            onForeground=delegate { Interlocked.Increment(ref changed); };
            hook=SetWinEventHook(3,3,IntPtr.Zero,onForeground,0,0,0); // EVENT_SYSTEM_FOREGROUND
            if (hook == IntPtr.Zero) { FailStart("Windows 无法监听前台窗口切换（代码 " + Marshal.GetLastWin32Error() + "），录制未开始。"); return; }
            string desktopIssue = DesktopIssue();
            if (desktopIssue != null) { FailStart(desktopIssue); return; }
            if(ProtectedWindow(GetForegroundWindow())) {FailStart(protectedNotice);return;}
            IntPtr monitor=MonitorFromWindow(GetForegroundWindow(),2);
            if(!PlaceIndicator(0,monitor)) {FailStart("无法将停止录制按钮放入当前显示器的工作区域。");return;}
            Stopwatch waiting = Stopwatch.StartNew(); int visibleTurns=0,corner=0;long placedAt=0;
            bootstrap.Tick += delegate {
                if (ended) { bootstrap.Stop(); return; }
                string issue = DesktopIssue();
                if (issue != null) { bootstrap.Stop(); FailStart(issue); return; }
                if(ProtectedWindow(GetForegroundWindow())) {bootstrap.Stop();FailStart(protectedNotice);return;}
                issue = IndicatorIssue();
                if(protectedBlocker) {bootstrap.Stop();FailStart(protectedNotice);return;}
                visibleTurns = issue == null ? visibleTurns+1 : 0;
                if (visibleTurns >= 2) { bootstrap.Stop(); StartReader(); return; }
                if(issue!=null && corner<3 && waiting.ElapsedMilliseconds-placedAt>=500) {
                    corner++;placedAt=waiting.ElapsedMilliseconds;
                    if(!PlaceIndicator(corner,monitor)) {bootstrap.Stop();FailStart("无法在当前显示器的工作区域显示停止按钮。");}
                    return;
                }
                if (waiting.ElapsedMilliseconds >= 2500) {
                    bootstrap.Stop(); FailStart((issue ?? "停止按钮未能保持可见。")+"请回到普通桌面，再点击「开始记录」。");
                }
            };
            bootstrap.Start();
        };
        FormClosing += delegate { ended=true; bootstrap.Stop(); bootstrap.Dispose(); if (hook!=IntPtr.Zero) UnhookWinEvent(hook); Emit(new {type="stopped"}); };
    }
    [STAThread] static void Main(string[] args) {
        try {
            Console.InputEncoding=new UTF8Encoding(false); Console.OutputEncoding=new UTF8Encoding(false);
            sensitive=new Regex(File.ReadAllText(args[0]).Trim(),RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
            ownPage=new Regex(File.ReadAllText(Path.Combine(Path.GetDirectoryName(args[0]),"focusdesk-pages.txt")).Trim(),RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
            using (Process current=Process.GetCurrentProcess()) {ourSession=current.SessionId;ourPid=current.Id;}
            string issue = DesktopIssue();
            if (issue != null) { Emit(new {type="error",message=issue}); return; }
            if(ProtectedWindow(GetForegroundWindow())) {Emit(new {type="error",message=protectedNotice});return;}
            SetProcessDPIAware(); Application.EnableVisualStyles(); Application.Run(new Recorder());
        } catch { Emit(new {type="error",message="Windows 无法启动可见录制窗口。"}); }
    }
}
