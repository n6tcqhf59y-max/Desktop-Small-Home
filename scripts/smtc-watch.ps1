# 持续输出系统媒体会话状态（SMTC），每行一个 JSON：{"playing":bool,"type":"music|video|unknown","title":"","artist":"","app":""}
# 供 src/media.js 读取。播放类型只看正在 Playing 的会话；有视频就算视频。
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, $t) {
  $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op))
  [void]$task.Wait(4000)
  if ($task.IsCompleted) { $task.Result } else { $null }
}
$tMgr = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$tProps = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$mgr = Await ($tMgr::RequestAsync()) $tMgr

# 音频会话：哪些进程此刻在出声（网易云等不接入 SMTC 的播放器靠这个识别）
Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class AudioPeek {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCls {}
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator { int EnumAudioEndpoints(int f, int m, out IntPtr d); int GetDefaultAudioEndpoint(int f, int r, out IMMDevice d); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 { int a(); int b(); int GetSessionEnumerator(out IAudioSessionEnumerator e); }
  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator { int GetCount(out int n); int GetSession(int i, out IAudioSessionControl2 s); }
  [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    int GetState(out int s); int a1(); int a2(); int a3(); int a4(); int a5(); int a6(); int a7(); int a8();
    int GetSessionIdentifier(out IntPtr s); int GetSessionInstanceIdentifier(out IntPtr s); int GetProcessId(out uint pid); }
  [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioMeterInformation { int GetPeakValue(out float v); }
  // 返回 "pid:peak" 列表，只含状态为 Active 的会话
  public static List<string> Active() {
    var res = new List<string>();
    var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCls();
    IMMDevice dev; en.GetDefaultAudioEndpoint(0, 1, out dev);
    Guid iid = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"); object o; dev.Activate(ref iid, 23, IntPtr.Zero, out o);
    IAudioSessionEnumerator se; ((IAudioSessionManager2)o).GetSessionEnumerator(out se);
    int n; se.GetCount(out n);
    for (int i = 0; i < n; i++) {
      IAudioSessionControl2 c; se.GetSession(i, out c);
      int st; c.GetState(out st); if (st != 1) continue;
      uint pid; c.GetProcessId(out pid); if (pid == 0) continue;
      float pk = 0; ((IAudioMeterInformation)c).GetPeakValue(out pk);
      res.Add(pid + ":" + pk.ToString("0.0000", System.Globalization.CultureInfo.InvariantCulture));
    }
    return res;
  }
}
"@
$MusicRe = 'music|spotify|kugou|kuwo|kwmusic|foobar|aimp|itunes|musicbee|listen1|netease|qqmusic|cloudmusic|winamp|groove|ttplayer'
function Get-AudioMusic {
  # 取几次采样里的最大峰值，避免正好落在过零点上误判静音
  $best = @{}
  for ($i = 0; $i -lt 4; $i++) {
    try { foreach ($x in [AudioPeek]::Active()) { $a = $x.Split(':'); $v = [double]$a[1]; if (-not $best[$a[0]] -or $best[$a[0]] -lt $v) { $best[$a[0]] = $v } } } catch {}
    Start-Sleep -Milliseconds 60
  }
  foreach ($k in $best.Keys) {
    if ($best[$k] -lt 0.002) { continue }
    $pr = Get-Process -Id ([int]$k) -ErrorAction SilentlyContinue
    if ($pr -and $pr.ProcessName -match $MusicRe) { return @{ name = $pr.ProcessName; title = $pr.MainWindowTitle } }
  }
  $null
}
# 浏览器（Chromium 系往 SMTC 报的类型一律是 Music，B 站 / YouTube 也一样）和视频软件来的会话一律当视频
$VideoRe = 'chrome|msedge|firefox|opera|brave|vivaldi|360se|360chrome|qqbrowser|sogouexplorer|liebao|quark|bilibili|iqiyi|youku|qqlive|tencentvideo|potplayer|vlc|mpc-hc|mpv'
$Rank = @{ unknown = 1; music = 2; video = 3 }
while ($true) {
  $out = @{ playing = $false; type = 'unknown'; title = ''; artist = ''; app = '' }
  try {
    foreach ($s in $mgr.GetSessions()) {
      $pb = $s.GetPlaybackInfo()
      if ([int]$pb.PlaybackStatus -ne 4) { continue }     # 4 = Playing
      $ty = if ($pb.PlaybackType) { [int]$pb.PlaybackType.Value } else { 0 }   # 1 Unknown 2 Music 3 Video 4 Image
      $app = [string]$s.SourceAppUserModelId
      $kind = if ($ty -eq 3 -or $app -match $VideoRe) { 'video' } elseif ($ty -eq 2 -or $app -match $MusicRe) { 'music' } else { 'unknown' }
      if ($out.playing -and $Rank[$out.type] -ge $Rank[$kind]) { continue }   # 有视频就算视频，其次音乐
      $p = Await ($s.TryGetMediaPropertiesAsync()) $tProps
      $out = @{ playing = $true; type = $kind; title = [string]$p.Title; artist = [string]$p.Artist; app = $app }
    }
  } catch {}
  if (-not $out.playing -or $out.type -eq 'unknown') {
    $m = Get-AudioMusic
    if ($m) { $out = @{ playing = $true; type = 'music'; title = [string]$m.title; artist = ''; app = [string]$m.name } }
  }
  [Console]::Out.WriteLine(($out | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 1500
}
