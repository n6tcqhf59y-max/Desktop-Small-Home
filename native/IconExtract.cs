// IconExtract.exe <size>
// 从 stdin 逐行读 "源路径\t输出png路径\t模式"，模式 icon=只要图标，thumb=有缩略图就用缩略图（图片/视频）。
// 用 IShellItemImageFactory 取大图标并保留透明通道（Electron 的 createThumbnailFromPath 对 .lnk 会丢 alpha 变黑块）。
// 每处理完一行向 stdout 输出 "ok\t输出路径" 或 "err\t输出路径"。
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        int size = args.Length > 0 ? int.Parse(args[0]) : 128;
        Console.OutputEncoding = System.Text.Encoding.UTF8;
        var stdin = new StreamReader(Console.OpenStandardInput(), System.Text.Encoding.UTF8);
        string line;
        while ((line = stdin.ReadLine()) != null)
        {
            var f = line.Split('\t');
            if (f.Length < 3) continue;
            bool ok = false;
            try { ok = Extract(f[0], f[1], size, f[2] == "thumb"); } catch { }
            Console.WriteLine((ok ? "ok\t" : "err\t") + f[1]);
            Console.Out.Flush();
        }
        return 0;
    }

    static bool Extract(string src, string dst, int size, bool thumb)
    {
        Guid iid = typeof(IShellItemImageFactory).GUID;
        IShellItemImageFactory fac;
        if (SHCreateItemFromParsingName(src, IntPtr.Zero, ref iid, out fac) != 0) return false;
        const int SIIGBF_BIGGERSIZEOK = 0x1, SIIGBF_ICONONLY = 0x4;
        IntPtr hbmp;
        int hr = fac.GetImage(new SIZE { cx = size, cy = size }, SIIGBF_BIGGERSIZEOK | (thumb ? 0 : SIIGBF_ICONONLY), out hbmp);
        Marshal.ReleaseComObject(fac);
        if (hr != 0 || hbmp == IntPtr.Zero) return false;
        try
        {
            using (var bmp = ToBitmap(hbmp)) bmp.Save(dst, ImageFormat.Png);
            return true;
        }
        finally { DeleteObject(hbmp); }
    }

    // HBITMAP -> 保留 alpha 的 Bitmap（Image.FromHbitmap 会丢 alpha）
    static Bitmap ToBitmap(IntPtr hbmp)
    {
        BITMAP bm; GetObject(hbmp, Marshal.SizeOf(typeof(BITMAP)), out bm);
        int w = bm.bmWidth, h = bm.bmHeight;
        var bmp = new Bitmap(w, h, PixelFormat.Format32bppPArgb);
        var data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
        var bi = new BITMAPINFOHEADER { biSize = 40, biWidth = w, biHeight = -h, biPlanes = 1, biBitCount = 32 };
        IntPtr dc = GetDC(IntPtr.Zero);
        GetDIBits(dc, hbmp, 0, (uint)h, data.Scan0, ref bi, 0);
        ReleaseDC(IntPtr.Zero, dc);

        // 老式图标没有 alpha 通道（全 0），补成不透明，否则整张透明
        int bytes = Math.Abs(data.Stride) * h;
        var buf = new byte[bytes];
        Marshal.Copy(data.Scan0, buf, 0, bytes);
        bool anyAlpha = false;
        for (int i = 3; i < bytes; i += 4) if (buf[i] != 0) { anyAlpha = true; break; }
        if (!anyAlpha) { for (int i = 3; i < bytes; i += 4) buf[i] = 255; Marshal.Copy(buf, 0, data.Scan0, bytes); }
        bmp.UnlockBits(data);
        return bmp;
    }

    [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; }
    [StructLayout(LayoutKind.Sequential)] struct BITMAP { public int bmType, bmWidth, bmHeight, bmWidthBytes; public ushort bmPlanes, bmBitsPixel; public IntPtr bmBits; }
    [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER
    {
        public int biSize, biWidth, biHeight; public short biPlanes, biBitCount;
        public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
    }

    [ComImport, Guid("BCC18B79-BA16-442F-80C4-8A59C30C463B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr phbm); }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    static extern int SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItemImageFactory item);
    [DllImport("gdi32.dll")] static extern int GetObject(IntPtr h, int size, out BITMAP bm);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
    [DllImport("gdi32.dll")] static extern int GetDIBits(IntPtr dc, IntPtr bmp, uint start, uint lines, IntPtr bits, ref BITMAPINFOHEADER bi, uint usage);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
}
