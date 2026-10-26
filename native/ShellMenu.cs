// ShellMenu.exe "<文件路径>"
//   在鼠标位置弹出该文件的 Windows 原生右键菜单（和资源管理器里一样，含第三方扩展）。
// ShellMenu.exe --verb <properties|runas> "<文件路径>"
//   直接执行某个 shell 动词：属性对话框 / 以管理员身份运行。
// ShellMenu.exe --copy "<文件路径>" ["<文件路径>" ...]
//   把文件本身（可多个）放进剪贴板（资源管理器里能直接粘贴）。
// ShellMenu.exe --empty-bin
//   清空回收站，走系统自己的确认框 / 进度 / 提示音。退出码 0 = 清了，1 = 取消或本来就空。
// 由 Electron 主进程按需启动，做完自动退出。
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length < 1) return 1;
        try
        {
            if (args[0] == "--copy" && args.Length >= 2)
            {
                var list = new System.Collections.Specialized.StringCollection();
                for (int i = 1; i < args.Length; i++) list.Add(args[i]);
                Clipboard.SetFileDropList(list);
                return 0;
            }
            if (args[0] == "--empty-bin") return Native.SHEmptyRecycleBin(IntPtr.Zero, null, 0) == 0 ? 0 : 1;
            if (args[0] == "--verb" && args.Length >= 3) return new MenuHost().Verb(args[1], args[2]);
            return new MenuHost().Show(args[0]);
        }
        catch (Exception e) { Console.Error.WriteLine(e); return 2; }
    }
}

class MenuHost : Form
{
    IContextMenu cm; IContextMenu2 cm2; IContextMenu3 cm3;

    public MenuHost()
    {
        ShowInTaskbar = false; FormBorderStyle = FormBorderStyle.None;
        Size = new System.Drawing.Size(1, 1); StartPosition = FormStartPosition.Manual;
        Location = new System.Drawing.Point(-32000, -32000); Opacity = 0;
    }

    public int Show(string path)
    {
        IntPtr pidl, child, folderPtr;
        uint attrs;
        Native.Check(Native.SHParseDisplayName(path, IntPtr.Zero, out pidl, 0, out attrs));
        Guid iidFolder = typeof(IShellFolder).GUID;
        Native.Check(Native.SHBindToParent(pidl, ref iidFolder, out folderPtr, out child));
        var folder = (IShellFolder)Marshal.GetObjectForIUnknown(folderPtr);

        Guid iidCm = typeof(IContextMenu).GUID;
        IntPtr cmPtr;
        folder.GetUIObjectOf(IntPtr.Zero, 1, new[] { child }, ref iidCm, IntPtr.Zero, out cmPtr);
        cm = (IContextMenu)Marshal.GetObjectForIUnknown(cmPtr);
        cm2 = cm as IContextMenu2; cm3 = cm as IContextMenu3;

        CreateHandle(); Show(); // 需要一个可前台的窗口，菜单才能在点别处时正常关闭
        IntPtr menu = Native.CreatePopupMenu();
        const uint CMF_NORMAL = 0, CMF_EXTENDEDVERBS = 0x100;
        uint flags = CMF_NORMAL | ((Control.ModifierKeys & Keys.Shift) != 0 ? CMF_EXTENDEDVERBS : 0);
        cm.QueryContextMenu(menu, 0, 1, 0x7FFF, flags);

        Native.POINT pt; Native.GetCursorPos(out pt);
        Native.SetForegroundWindow(Handle);
        const uint TPM_RETURNCMD = 0x100, TPM_RIGHTBUTTON = 0x2;
        int cmd = Native.TrackPopupMenuEx(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, pt.X, pt.Y, Handle, IntPtr.Zero);
        Native.PostMessage(Handle, 0, IntPtr.Zero, IntPtr.Zero);

        if (cmd > 0)
        {
            var ci = new CMINVOKECOMMANDINFOEX();
            ci.cbSize = Marshal.SizeOf(typeof(CMINVOKECOMMANDINFOEX));
            ci.fMask = 0x4000 | 0x20000000; // CMIC_MASK_UNICODE | CMIC_MASK_PTINVOKE
            ci.hwnd = Handle;
            ci.lpVerb = (IntPtr)(cmd - 1); ci.lpVerbW = (IntPtr)(cmd - 1);
            ci.lpDirectoryW = System.IO.Path.GetDirectoryName(path);
            ci.nShow = 1; ci.ptInvoke = pt;
            cm.InvokeCommand(ref ci);
            // 某些命令（属性对话框）在本进程里异步弹窗，给它们留时间
            var t = new Timer { Interval = 1000 };
            int ticks = 0;
            t.Tick += (s, e) => { if (++ticks > 600 || !HasOtherWindows()) { t.Stop(); Close(); } };
            t.Start();
            Application.Run(this);
        }
        Native.DestroyMenu(menu);
        Marshal.FreeCoTaskMem(pidl);
        return 0;
    }

    // 「属性」对话框由 shell 在本进程里另起线程创建，进程得活到对话框关掉为止
    public int Verb(string verb, string path)
    {
        var sei = new SHELLEXECUTEINFO();
        sei.cbSize = Marshal.SizeOf(typeof(SHELLEXECUTEINFO));
        sei.fMask = 0x0000000C; // SEE_MASK_INVOKEIDLIST
        sei.lpVerb = verb; sei.lpFile = path; sei.nShow = 1;
        sei.lpDirectory = System.IO.Path.GetDirectoryName(path);
        if (!Native.ShellExecuteEx(ref sei)) return 3;   // runas 被用户在 UAC 里取消也会走这里
        if (verb != "properties") return 0;

        CreateHandle();
        var t = new Timer { Interval = 500 };
        int ticks = 0; bool seen = false;
        t.Tick += (s, e) =>
        {
            ticks++;
            bool open = HasOtherWindows();
            seen |= open;
            // 对话框出来之前留 5 秒，出来之后一关就退
            if ((seen && !open) || (!seen && ticks > 10) || ticks > 7200) { t.Stop(); Close(); }
        };
        t.Start();
        Application.Run(this);
        return 0;
    }

    // 本进程里是否还有别的可见顶层窗口（例如「属性」对话框）
    bool HasOtherWindows()
    {
        bool found = false; uint myPid = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
        Native.EnumWindows((h, l) =>
        {
            uint pid; Native.GetWindowThreadProcessId(h, out pid);
            if (pid == myPid && h != Handle && Native.IsWindowVisible(h)) { found = true; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    protected override void WndProc(ref Message m)
    {
        // 「打开方式」「发送到」等子菜单要靠这几个消息转发才会填充
        if (m.Msg == 0x117 || m.Msg == 0x2B || m.Msg == 0x2C || m.Msg == 0x120)
        {
            IntPtr r;
            if (cm3 != null && cm3.HandleMenuMsg2((uint)m.Msg, m.WParam, m.LParam, out r) == 0) { m.Result = r; return; }
            if (cm2 != null && cm2.HandleMenuMsg((uint)m.Msg, m.WParam, m.LParam) == 0) { m.Result = IntPtr.Zero; return; }
        }
        base.WndProc(ref m);
    }
}

static class Native
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern int SHEmptyRecycleBin(IntPtr hwnd, string pszRootPath, uint dwFlags);
    public static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    public delegate bool EnumProc(IntPtr h, IntPtr l);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern int SHParseDisplayName(string name, IntPtr pbc, out IntPtr pidl, uint sfgaoIn, out uint sfgaoOut);
    [DllImport("shell32.dll")]
    public static extern int SHBindToParent(IntPtr pidl, ref Guid riid, out IntPtr ppv, out IntPtr ppidlLast);
    [DllImport("user32.dll")] public static extern IntPtr CreatePopupMenu();
    [DllImport("user32.dll")] public static extern bool DestroyMenu(IntPtr h);
    [DllImport("user32.dll")] public static extern int TrackPopupMenuEx(IntPtr h, uint f, int x, int y, IntPtr hwnd, IntPtr p);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern bool ShellExecuteEx(ref SHELLEXECUTEINFO sei);
}

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
struct SHELLEXECUTEINFO
{
    public int cbSize; public uint fMask; public IntPtr hwnd;
    public string lpVerb, lpFile, lpParameters, lpDirectory;
    public int nShow; public IntPtr hInstApp, lpIDList;
    public string lpClass; public IntPtr hkeyClass; public uint dwHotKey;
    public IntPtr hIcon, hProcess;
}

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
struct CMINVOKECOMMANDINFOEX
{
    public int cbSize; public int fMask; public IntPtr hwnd; public IntPtr lpVerb;
    [MarshalAs(UnmanagedType.LPStr)] public string lpParameters;
    [MarshalAs(UnmanagedType.LPStr)] public string lpDirectory;
    public int nShow; public int dwHotKey; public IntPtr hIcon;
    [MarshalAs(UnmanagedType.LPStr)] public string lpTitle;
    public IntPtr lpVerbW;
    [MarshalAs(UnmanagedType.LPWStr)] public string lpParametersW;
    [MarshalAs(UnmanagedType.LPWStr)] public string lpDirectoryW;
    [MarshalAs(UnmanagedType.LPWStr)] public string lpTitleW;
    public Native.POINT ptInvoke;
}

[ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellFolder
{
    void ParseDisplayName(IntPtr hwnd, IntPtr pbc, [MarshalAs(UnmanagedType.LPWStr)] string name, out uint eaten, out IntPtr pidl, ref uint attr);
    void EnumObjects(IntPtr hwnd, int flags, out IntPtr e);
    void BindToObject(IntPtr pidl, IntPtr pbc, ref Guid riid, out IntPtr ppv);
    void BindToStorage(IntPtr pidl, IntPtr pbc, ref Guid riid, out IntPtr ppv);
    [PreserveSig] int CompareIDs(IntPtr l, IntPtr p1, IntPtr p2);
    void CreateViewObject(IntPtr hwnd, ref Guid riid, out IntPtr ppv);
    void GetAttributesOf(uint cidl, [MarshalAs(UnmanagedType.LPArray)] IntPtr[] apidl, ref uint inout);
    void GetUIObjectOf(IntPtr hwnd, uint cidl, [MarshalAs(UnmanagedType.LPArray)] IntPtr[] apidl, ref Guid riid, IntPtr reserved, out IntPtr ppv);
    void GetDisplayNameOf(IntPtr pidl, uint flags, IntPtr name);
    void SetNameOf(IntPtr hwnd, IntPtr pidl, [MarshalAs(UnmanagedType.LPWStr)] string name, uint flags, out IntPtr outPidl);
}

[ComImport, Guid("000214E4-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IContextMenu
{
    [PreserveSig] int QueryContextMenu(IntPtr hmenu, uint index, uint first, uint last, uint flags);
    [PreserveSig] int InvokeCommand(ref CMINVOKECOMMANDINFOEX ici);
    [PreserveSig] int GetCommandString(UIntPtr cmd, uint type, IntPtr reserved, StringBuilder name, int cch);
}

[ComImport, Guid("000214F4-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IContextMenu2
{
    [PreserveSig] int QueryContextMenu(IntPtr hmenu, uint index, uint first, uint last, uint flags);
    [PreserveSig] int InvokeCommand(ref CMINVOKECOMMANDINFOEX ici);
    [PreserveSig] int GetCommandString(UIntPtr cmd, uint type, IntPtr reserved, StringBuilder name, int cch);
    [PreserveSig] int HandleMenuMsg(uint msg, IntPtr w, IntPtr l);
}

[ComImport, Guid("BCFCE0A0-EC17-11D0-8D10-00A0C90F2719"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IContextMenu3
{
    [PreserveSig] int QueryContextMenu(IntPtr hmenu, uint index, uint first, uint last, uint flags);
    [PreserveSig] int InvokeCommand(ref CMINVOKECOMMANDINFOEX ici);
    [PreserveSig] int GetCommandString(UIntPtr cmd, uint type, IntPtr reserved, StringBuilder name, int cch);
    [PreserveSig] int HandleMenuMsg(uint msg, IntPtr w, IntPtr l);
    [PreserveSig] int HandleMenuMsg2(uint msg, IntPtr w, IntPtr l, out IntPtr result);
}
