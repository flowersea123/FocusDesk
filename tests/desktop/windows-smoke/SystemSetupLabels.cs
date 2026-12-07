// Query only predeclared Windows setup labels on an already verified Microsoft
// system host. No arbitrary accessible names or titles are returned or logged.
using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;
public static class SystemSetupLabels {
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window,StringBuilder text,int length);
    static readonly Dictionary<IntPtr,Task<bool>> queries=new Dictionary<IntPtr,Task<bool>>();
    static readonly Dictionary<IntPtr,DateTime> retried=new Dictionary<IntPtr,DateTime>();
    static readonly string[] known={
        "Choose privacy settings for your device","Let's finish setting up your device",
        "Let’s finish setting up your device","Let's finish setting up your PC","Let’s finish setting up your PC",
        "为你的设备选择隐私设置","为你的设备选择隐私设置。","让我们完成设备设置"
    };
    public static string Match(IntPtr window) {
        if (window==IntPtr.Zero) return "none";
        var caption=new StringBuilder(256);
        if (GetWindowText(window,caption,caption.Capacity)>0 && Array.IndexOf(known,caption.ToString())>=0) return "fixed-window-label";
        Task<bool> result;
        var now=DateTime.UtcNow;
        if (!queries.TryGetValue(window,out result) ||
            (result.IsCompleted && result.Status==TaskStatus.RanToCompletion && !result.Result && (now-retried[window]).TotalSeconds>=5)) {
            result=Task.Factory.StartNew(delegate {
                try {
                    var root=AutomationElement.FromHandle(window);
                    var tests=new List<Condition>();
                    foreach (string name in known) tests.Add(new PropertyCondition(AutomationElement.NameProperty,name));
                    return root!=null && root.FindFirst(TreeScope.Subtree,new OrCondition(tests.ToArray()))!=null;
                } catch { return false; }
            });
            queries[window]=result;
            retried[window]=now;
        }
        return result.Status==TaskStatus.RanToCompletion && result.Result ? "fixed-accessibility-label" : "none";
    }
}
