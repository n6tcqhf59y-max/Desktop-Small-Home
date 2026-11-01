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
        Bitmap bmp;
        try { bmp = ToBitmap(hbmp); }
        finally { DeleteObject(hbmp); }

        // 图标资源里没有 256 等标准大尺寸时，Shell 会把 32/48 的小图居中放进大画布，外面再垫一圈
        // 铺满画布的半透明方框底板（alpha ≤ 65 左右），显示出来就是一个很小的图标。
        // 所以按 alpha > 128 判断图标本体大小，底板不算。这种情况直接从图标源文件按目标尺寸取最大帧；还不行就裁边放大。
        if (!thumb)
        {
            Rectangle box = OpaqueBox(bmp);
            if (Math.Max(box.Width, box.Height) < size * 0.6)
            {
                Bitmap alt = null;
                try { alt = FromIconSource(src, size); } catch { }
                Rectangle abox = alt != null ? OpaqueBox(alt) : Rectangle.Empty;
                if (alt != null && Math.Max(abox.Width, abox.Height) > Math.Max(box.Width, box.Height))
                {
                    bmp.Dispose(); bmp = alt; box = abox;
                }
                else if (alt != null) alt.Dispose();
                if (Math.Max(box.Width, box.Height) < size * 0.6 && box.Width > 0)
                {
                    var up = FitTo(bmp, box, size);
                    bmp.Dispose(); bmp = up;
                }
            }
        }
        using (bmp) bmp.Save(dst, ImageFormat.Png);
        return true;
    }

    // 图标本体（alpha > 128）的包围盒；Shell 垫的半透明底板不算
    static Rectangle OpaqueBox(Bitmap bmp)
    {
        int w = bmp.Width, h = bmp.Height;
        var data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        var buf = new byte[Math.Abs(data.Stride) * h];
        Marshal.Copy(data.Scan0, buf, 0, buf.Length);
        int stride = Math.Abs(data.Stride);
        bmp.UnlockBits(data);
        int x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (int y = 0; y < h; y++)
            for (int x = 0; x < w; x++)
                if (buf[y * stride + x * 4 + 3] > 128)
                {
                    if (x < x0) x0 = x; if (x > x1) x1 = x;
                    if (y < y0) y0 = y; if (y > y1) y1 = y;
                }
        return x1 < 0 ? Rectangle.Empty : new Rectangle(x0, y0, x1 - x0 + 1, y1 - y0 + 1);
    }

    // 把 box 区域等比放大到 size 画布的 ~88%，居中
    static Bitmap FitTo(Bitmap src, Rectangle box, int size)
    {
        box.Inflate(2, 2);   // 本体按 alpha>128 算，边缘的抗锯齿像素留住
        box.Intersect(new Rectangle(0, 0, src.Width, src.Height));
        float target = size * 0.88f;
        float k = target / Math.Max(box.Width, box.Height);
        int w = (int)Math.Round(box.Width * k), h = (int)Math.Round(box.Height * k);
        var dst = new Bitmap(size, size, PixelFormat.Format32bppPArgb);
        using (var g = Graphics.FromImage(dst))
        {
            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
            g.DrawImage(src, new Rectangle((size - w) / 2, (size - h) / 2, w, h), box, GraphicsUnit.Pixel);
        }
        return dst;
    }

    // 找到图标源（.lnk 取 IconLocation，没有就取目标；其它文件取自身），按 size 取最合适的帧
    static Bitmap FromIconSource(string src, int size)
    {
        string file = src; int index = 0;
        if (src.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase))
        {
            var link = (IShellLinkW)new ShellLink();
            ((IPersistFile)link).Load(src, 0);
            var sb = new System.Text.StringBuilder(1024);
            int idx;
            link.GetIconLocation(sb, sb.Capacity, out idx);
            if (sb.Length > 0) { file = sb.ToString(); index = idx; }
            else
            {
                sb.Clear();
                link.GetPath(sb, sb.Capacity, IntPtr.Zero, 0);
                if (sb.Length == 0) return null;
                file = sb.ToString(); index = 0;
            }
            Marshal.ReleaseComObject(link);
        }
        file = Environment.ExpandEnvironmentVariables(file);
        if (!File.Exists(file)) return null;
        var icons = new IntPtr[1]; var ids = new int[1];
        uint n = PrivateExtractIcons(file, index, size, size, icons, ids, 1, 0);
        if (n == 0 || n == 0xFFFFFFFF || icons[0] == IntPtr.Zero) return null;
        try
        {
            using (var ico = Icon.FromHandle(icons[0]))
            {
                var b = ico.ToBitmap();
                var r = new Bitmap(size, size, PixelFormat.Format32bppPArgb);
                using (var g = Graphics.FromImage(r))
                {
                    g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                    g.DrawImage(b, new Rectangle(0, 0, size, size));
                }
                b.Dispose();
                return r;
            }
        }
        finally { DestroyIcon(icons[0]); }
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons, int[] ids, uint n, uint flags);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")] class ShellLink { }
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellLinkW
    {
        void GetPath([MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder file, int cch, IntPtr fd, int flags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder name, int cch);
        void SetDescription(string name);
        void GetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder dir, int cch);
        void SetWorkingDirectory(string dir);
        void GetArguments([MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder args, int cch);
        void SetArguments(string args);
        void GetHotkey(out short key);
        void SetHotkey(short key);
        void GetShowCmd(out int cmd);
        void SetShowCmd(int cmd);
        void GetIconLocation([MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder path, int cch, out int index);
        void SetIconLocation(string path, int index);
        void SetRelativePath(string path, int reserved);
        void Resolve(IntPtr hwnd, int flags);
        void SetPath(string file);
    }
    [ComImport, Guid("0000010b-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPersistFile
    {
        void GetClassID(out Guid id);
        [PreserveSig] int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string file, int mode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string file, bool remember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string file);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string file);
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
