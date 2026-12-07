// In a disposable Windows runner, handle only a newly opened system HTTP app
// chooser for the installed shortcut. User defaults and unrelated dialogs are untouched.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

static class BrowserChoice {
    delegate bool Visitor(IntPtr hwnd, IntPtr state);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visitor,IntPtr state);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int length);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint rights,bool inherit,uint pid);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr handle,uint flags,StringBuilder value,ref uint length);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X,Y; }
    [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(POINT point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window,uint flag);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);

    static bool Picker(IntPtr hwnd) {
        if (hwnd==IntPtr.Zero || !IsWindowVisible(hwnd)) return false;
        var name=new StringBuilder(80); GetClassName(hwnd,name,name.Capacity);
        if (name.ToString()!="Shell_SystemDialog") return false;
        uint pid;GetWindowThreadProcessId(hwnd,out pid);
        IntPtr proc=OpenProcess(0x1000,false,pid);
        if (proc==IntPtr.Zero) return false;
        try {
            uint len=32768;var image=new StringBuilder((int)len);
            return QueryFullProcessImageName(proc,0,image,ref len) && String.Equals(image.ToString(),
                Path.Combine(Environment.GetEnvironmentVariable("SystemRoot"),"System32","PickerHost.exe"),StringComparison.OrdinalIgnoreCase);
        } finally { CloseHandle(proc); }
    }
    static bool Click(IntPtr window,AutomationElement element) {
        if (GetForegroundWindow()!=window || !Picker(window) || !element.Current.IsEnabled || element.Current.IsOffscreen) return false;
        System.Windows.Point location;
        if (!element.TryGetClickablePoint(out location)) return false;
        var point=new POINT {X=(int)location.X,Y=(int)location.Y};
        if (GetAncestor(WindowFromPhysicalPoint(point),2)!=window) return false;
        POINT before;
        if (!GetCursorPos(out before) || !SetCursorPos(point.X,point.Y)) return false;
        try {
            if (GetForegroundWindow()!=window || GetAncestor(WindowFromPhysicalPoint(point),2)!=window) return false;
            mouse_event(2,0,0,0,UIntPtr.Zero);mouse_event(4,0,0,0,UIntPtr.Zero);
            return true;
        } finally { SetCursorPos(before.X,before.Y); }
    }
    static string Normalize(string text) {
        return (text??"").Replace('‘','\'').Replace('’','\'').Replace('“','\'').Replace('”','\'').Trim();
    }
    static string Identifier(string value) {
        return Regex.IsMatch(value??"", @"^[A-Za-z0-9_. -]{1,48}$") ? value : "other";
    }
    static string Choose(IntPtr hwnd,bool select) {
        var root=AutomationElement.FromHandle(hwnd);
        var elements=root.FindAll(TreeScope.Subtree,Condition.TrueCondition);
        AutomationElement edge=null,once=null;
        bool http=false, otherProtocol=false, updateNotice=false, appPrompt=false;
        var labels=new HashSet<string>();
        var roles=new HashSet<string>();
        int named=0;
        foreach (AutomationElement element in elements) {
            string label=Normalize(element.Current.Name);
            if (label.Length>0) named++;
            if (roles.Count<10) roles.Add(Identifier(element.Current.ControlType.ProgrammaticName));
            if (Regex.IsMatch(label,@"^(?:Select|Choose) an app to open (?:this|the) ['""]?http['""]? (?:link|protocol)\.?$",RegexOptions.IgnoreCase) ||
                Regex.IsMatch(label,@"^(?:Select|Choose) (?:a default|an) app for ['""]?http['""]? links?\.?$",RegexOptions.IgnoreCase) ||
                Regex.IsMatch(label,@"^选择(?:一个)?应用(?:以|来)?打开(?:此|这个|该)?\s*['""]?http['""]?\s*(?:链接|协议)[。.]?$",RegexOptions.IgnoreCase)) http=true;
            if (Regex.IsMatch(label,@"(?:link|protocol|选择应用|链接)",RegexOptions.IgnoreCase)) appPrompt=true;
            if (Regex.IsMatch(label,@"^(?:Select|Choose|选择).*(?:\bhttps\b|\bms-[a-z]+\b).*(?:link|protocol|链接)",RegexOptions.IgnoreCase)) otherProtocol=true;
            if (Regex.IsMatch(label,@"(?:app is being updated|app can.t open|应用正在更新|此应用无法打开)",RegexOptions.IgnoreCase)) updateNotice=true;
            if (Regex.IsMatch(label,@"^Microsoft Edge(?:, Microsoft Corporation| web browser)?$",RegexOptions.IgnoreCase) && !element.Current.IsOffscreen) {
                if (edge==null || element.Current.ControlType!=ControlType.Text) edge=element;
            }
            if ((String.Equals(label,"Just once",StringComparison.OrdinalIgnoreCase)||label=="仅一次"||label=="仅此一次") &&
                element.Current.ControlType==ControlType.Button && !element.Current.IsOffscreen) once=element;
            if (element.Current.ControlType==ControlType.Button && Regex.IsMatch(label,@"^(?:OK|Cancel|Close|Yes|No|Just once|Always|Browse|Retry)$",RegexOptions.IgnoreCase)) labels.Add(label);
        }
        if (!http || otherProtocol || !appPrompt || edge==null || once==null) {
            return "unrecognized (HTTP="+http+", other protocol="+otherProtocol+", Edge="+(edge!=null)+", Just once="+(once!=null)+
                ", update notice="+updateNotice+", nodes="+elements.Count+", named="+named+", framework="+
                Identifier(root.Current.FrameworkId)+", roles="+String.Join(",",roles)+", known buttons="+String.Join(",",labels)+")";
        }
        if (!select) return "existing HTTP browser chooser was left in place";
        if (GetForegroundWindow()!=hwnd || !Picker(hwnd)) return "changed-before-selection";
        bool selected=false;
        var candidate=edge;
        for(int depth=0;candidate!=null&&depth<5;depth++) {
            object pattern;
            if(candidate.TryGetCurrentPattern(SelectionItemPattern.Pattern,out pattern)) {
                ((SelectionItemPattern)pattern).Select();selected=true;break;
            }
            if (Automation.Compare(candidate,root)) break;
            candidate=TreeWalker.ControlViewWalker.GetParent(candidate);
        }
        if (!selected && !Click(hwnd,edge)) return "Edge-selection-unavailable";
        for (int i=0;i<16&&!once.Current.IsEnabled;i++) Thread.Sleep(100);
        if (GetForegroundWindow()!=hwnd || !Picker(hwnd) || !once.Current.IsEnabled) return "Just-once-unavailable";
        object invoke;
        if (once.TryGetCurrentPattern(InvokePattern.Pattern,out invoke)) ((InvokePattern)invoke).Invoke();
        else if(!Click(hwnd,once)) return "Just-once-unavailable";
        for (int i=0;i<50;i++) {
            if (!IsWindow(hwnd)||!IsWindowVisible(hwnd)) return "selected";
            Thread.Sleep(100);
        }
        return "picker-still-visible";
    }
    [MTAThread]
    static int Main(string[] args) {
        if (Environment.GetEnvironmentVariable("GITHUB_ACTIONS")!="true" ||
            Environment.GetEnvironmentVariable("FOCUSDESK_SMOKE_OS")!="windows-11-arm") return 2;
        try {
            SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (args.Length==1 && args[0]=="before") {
                var values=new List<string>();
                EnumWindows(delegate(IntPtr h,IntPtr unused) { if (Picker(h)) values.Add(h.ToInt64().ToString(CultureInfo.InvariantCulture));return true; },IntPtr.Zero);
                Console.WriteLine(values.Count==0 ? "none" : String.Join(",",values));return 0;
            }
            if (args.Length!=2 || args[0]!="after" || !Regex.IsMatch(args[1],@"^(?:none|[0-9]+(?:,[0-9]+)*)$")) return 2;
            var before=new HashSet<string>(args[1].Split(','));
            for (int i=0;i<20;i++) {
                var hwnd=GetForegroundWindow();
                if (Picker(hwnd)) {
                    bool fresh=!before.Contains(hwnd.ToInt64().ToString(CultureInfo.InvariantCulture));
                    string result=Choose(hwnd,fresh);
                    // XAML can expose the HWND before its accessibility tree has finished loading.
                    var clock=Stopwatch.StartNew();
                    while (fresh && result.StartsWith("unrecognized",StringComparison.Ordinal) && clock.ElapsedMilliseconds<10000 &&
                        GetForegroundWindow()==hwnd && Picker(hwnd)) {
                        Thread.Sleep(400);
                        if (GetForegroundWindow()!=hwnd || !Picker(hwnd)) { result="dialog-changed-during-readiness";break; }
                        result=Choose(hwnd,true);
                    }
                    if (!fresh) { Console.WriteLine("Windows shortcut browser chooser was already present: "+result);return 0; }
                    Console.WriteLine("Windows shortcut browser chooser: "+result);
                    return result=="selected" ? 0 : 3;
                }
                Thread.Sleep(100);
            }
            Console.WriteLine("Windows shortcut browser chooser: no new foreground chooser.");return 0;
        } catch (Exception error) { Console.WriteLine("Windows shortcut browser chooser: "+error.GetType().Name);return 4; }
    }
}
