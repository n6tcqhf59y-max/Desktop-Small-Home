// MouseHook.exe —— 常驻进程，全局低级鼠标钩子（WH_MOUSE_LL），给水瓶音量用。
// 中键长按判定：
//   中键按下先吞掉，不给下面的程序（不然浏览器会进自动滚动 / 中键点标签会关掉标签）。
//   · 按住 HOLD_MS 没怎么动              → 输出 "hold"，从此滚轮被吞（capture），这次中键的抬起也吞掉
//   · 没到时间就抬起（普通中键点击）      → 用 SendInput 补发 中键按下+抬起，照常生效
//   · 没到时间就移动超过 MOVE_PX（中键拖动，比如 CAD / Blender 平移）→ 立即补发按下，之后原样放行
//   · 有程序全屏（游戏 / 全屏视频 / 演示）→ 中键完全不管，原样放行
// stdout 每行一个事件：
//   hold          中键长按成立
//   up            长按之后中键抬起
//   wheel <n>     capture 期间的滚轮，n = 格数（向上为正，可为小数，高精度滚轮）
// stdin 每行一条命令：
//   capture 1|0   开 / 关 吞滚轮（hold 时本进程自己先开，瓶子收起时主进程发 0）
// stdin 关闭即退出。由 Electron 主进程（src/volume.js）启动。
// 编译：C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:exe /out:native\MouseHook.exe native\MouseHook.cs
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class Program
{
    const int HOLD_MS = 350;
    const int MOVE_PX = 6;
    static readonly IntPtr MAGIC = new IntPtr(0x564F4C31);   // 自己补发的事件打上这个标记，钩子里直接放行

    const int WH_MOUSE_LL = 14;
    const int WM_MOUSEMOVE = 0x0200, WM_MBUTTONDOWN = 0x0207, WM_MBUTTONUP = 0x0208, WM_MOUSEWHEEL = 0x020A;

    // 中键状态：idle 没按 / pending 按下吞着、等判定 / hold 长按成立 / pass 已放行（拖动或全屏）
    enum M { Idle, Pending, Hold, Pass }
    static M mstate = M.Idle;
    static int downX, downY, downT;
    static volatile bool capture = false;

    static LowLevelMouseProc proc = Hook;   // 留住引用，免得被 GC
    static IntPtr hook;
    static System.Windows.Forms.Timer timer;
    static readonly object outLock = new object();

    static void Emit(string s)
    {
        lock (outLock) { try { Console.Out.Write(s + "\n"); Console.Out.Flush(); } catch { Environment.Exit(0); } }
    }

    [STAThread]
    static int Main()
    {
        hook = SetWindowsHookEx(WH_MOUSE_LL, proc, GetModuleHandle(null), 0);
        if (hook == IntPtr.Zero) { Emit("err hook " + Marshal.GetLastWin32Error()); return 1; }

        // 长按计时放在消息循环线程上，和钩子回调同一线程，不用加锁
        timer = new System.Windows.Forms.Timer { Interval = 20 };
        timer.Tick += (s, e) =>
        {
            if (mstate != M.Pending) { timer.Stop(); return; }
            if (Environment.TickCount - downT >= HOLD_MS)
            {
                timer.Stop();
                mstate = M.Hold;
                capture = true;
                Emit("hold");
            }
        };

        var reader = new Thread(() =>
        {
            string line;
            try
            {
                while ((line = Console.In.ReadLine()) != null)
                {
                    line = line.Trim();
                    if (line == "capture 1") capture = true;
                    else if (line == "capture 0") capture = false;
                }
            }
            catch { }
            Environment.Exit(0);
        }) { IsBackground = true };
        reader.Start();

        Application.Run();
        UnhookWindowsHookEx(hook);
        return 0;
    }

    static IntPtr Hook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode < 0) return CallNextHookEx(hook, nCode, wParam, lParam);
        var d = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
        if (d.dwExtraInfo == MAGIC) return CallNextHookEx(hook, nCode, wParam, lParam);
        int msg = wParam.ToInt32();

        if (msg == WM_MBUTTONDOWN)
        {
            if (FullscreenBusy()) { mstate = M.Pass; return CallNextHookEx(hook, nCode, wParam, lParam); }
            mstate = M.Pending;
            downX = d.pt.x; downY = d.pt.y; downT = Environment.TickCount;
            timer.Start();
            return (IntPtr)1;                       // 先吞
        }
        if (msg == WM_MBUTTONUP)
        {
            var s = mstate; mstate = M.Idle; timer.Stop();
            if (s == M.Pending) { Send(0x0020, 0x0040); return (IntPtr)1; }   // 普通中键点击：补发 按下+抬起
            if (s == M.Hold) { Emit("up"); return (IntPtr)1; }
            return CallNextHookEx(hook, nCode, wParam, lParam);
        }
        if (msg == WM_MOUSEMOVE && mstate == M.Pending)
        {
            if (Math.Abs(d.pt.x - downX) > MOVE_PX || Math.Abs(d.pt.y - downY) > MOVE_PX)
            {
                mstate = M.Pass; timer.Stop();
                Send(0x0020, 0);                    // 中键拖动：补发按下，后面的移动和抬起原样放行
            }
            return CallNextHookEx(hook, nCode, wParam, lParam);
        }
        if (msg == WM_MOUSEWHEEL && capture)
        {
            short delta = (short)((d.mouseData >> 16) & 0xFFFF);
            Emit("wheel " + (delta / 120.0).ToString(System.Globalization.CultureInfo.InvariantCulture));
            return (IntPtr)1;
        }
        return CallNextHookEx(hook, nCode, wParam, lParam);
    }

    // 补发中键：flags1 必发，flags2 为 0 就只发一个
    static void Send(uint flags1, uint flags2)
    {
        var arr = new INPUT[flags2 != 0 ? 2 : 1];
        arr[0] = Mouse(flags1);
        if (flags2 != 0) arr[1] = Mouse(flags2);
        SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
    }
    static INPUT Mouse(uint flags)
    {
        return new INPUT { type = 0, mi = new MOUSEINPUT { dwFlags = flags, dwExtraInfo = MAGIC } };
    }

    // SHQueryUserNotificationState：2=全屏程序 3=D3D 独占全屏 4=演示模式。500ms 内复用上次结果
    static int fsAt = int.MinValue; static bool fsCache;
    static bool FullscreenBusy()
    {
        int now = Environment.TickCount;
        if (now - fsAt < 500) return fsCache;
        fsAt = now;
        int st;
        try { fsCache = SHQueryUserNotificationState(out st) == 0 && (st == 2 || st == 3 || st == 4); }
        catch { fsCache = false; }
        return fsCache;
    }

    delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
    [StructLayout(LayoutKind.Sequential)]
    struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData, flags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public MOUSEINPUT mi; }

    [DllImport("user32.dll", SetLastError = true)]
    static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc fn, IntPtr hMod, uint threadId);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
}
