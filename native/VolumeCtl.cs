// VolumeCtl.exe —— 常驻进程，读写系统默认播放设备的主音量（Core Audio IAudioEndpointVolume）。
// stdin 每行一条命令，stdout 每条命令回一行当前状态 "v <0~1> <静音0/1>"：
//   get            只查询
//   set 0.42       设音量（0~1），顺带取消静音
//   mute 1|0       静音 / 取消静音
// 每条命令都重新取默认设备：插拔耳机、切换输出设备后不用重启本进程。
// 由 Electron 主进程（src/volume.js）启动，stdin 关闭即退出。
// 编译：csc /nologo /target:exe /out:native\VolumeCtl.exe native\VolumeCtl.cs
using System;
using System.Globalization;
using System.Runtime.InteropServices;

static class Program
{
    static int Main()
    {
        var inv = CultureInfo.InvariantCulture;
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            line = line.Trim();
            if (line.Length == 0) continue;
            try
            {
                var ep = Endpoint();
                var g = Guid.Empty;
                if (line.StartsWith("set "))
                {
                    float v = Math.Max(0f, Math.Min(1f, float.Parse(line.Substring(4), inv)));
                    ep.SetMasterVolumeLevelScalar(v, ref g);
                    ep.SetMute(false, ref g);
                }
                else if (line.StartsWith("mute ")) ep.SetMute(line.Substring(5) == "1", ref g);
                float cur; bool muted;
                ep.GetMasterVolumeLevelScalar(out cur);
                ep.GetMute(out muted);
                Console.WriteLine("v " + cur.ToString("0.000", inv) + " " + (muted ? 1 : 0));
                Marshal.ReleaseComObject(ep);
            }
            catch (Exception e) { Console.WriteLine("e " + e.Message.Replace('\n', ' ')); }
            Console.Out.Flush();
        }
        return 0;
    }

    static IAudioEndpointVolume Endpoint()
    {
        var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCls();
        IMMDevice dev;
        Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0 /*eRender*/, 1 /*eMultimedia*/, out dev));
        var iid = typeof(IAudioEndpointVolume).GUID;
        object o;
        Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23 /*CLSCTX_ALL*/, IntPtr.Zero, out o));
        Marshal.ReleaseComObject(dev);
        Marshal.ReleaseComObject(en);
        return (IAudioEndpointVolume)o;
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCls { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
        int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice dev);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    }

    // 方法顺序必须和 endpointvolume.h 的 vtable 一致，没用到的占位
    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioEndpointVolume
    {
        int RegisterControlChangeNotify(IntPtr n);
        int UnregisterControlChangeNotify(IntPtr n);
        int GetChannelCount(out uint n);
        int SetMasterVolumeLevel(float db, ref Guid ctx);
        int SetMasterVolumeLevelScalar(float v, ref Guid ctx);
        int GetMasterVolumeLevel(out float db);
        int GetMasterVolumeLevelScalar(out float v);
        int SetChannelVolumeLevel(uint ch, float db, ref Guid ctx);
        int SetChannelVolumeLevelScalar(uint ch, float v, ref Guid ctx);
        int GetChannelVolumeLevel(uint ch, out float db);
        int GetChannelVolumeLevelScalar(uint ch, out float v);
        int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
        int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }
}
