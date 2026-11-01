// 任务管理器模块的数据：CPU / 内存 / 磁盘 / 网速 + 进程列表 + 打开的窗口（窗口标题里就是打开的文件）。
//
// 只在模块挂在桌面上时采集（renderer 调 watch(间隔) 开、watch(0) 关），按间隔主动推 'sys' 事件给渲染层。
// · CPU 总占用、内存：os 模块，零开销
// · 磁盘：fs.statfs，每 30 秒一次
// · 进程（CPU 时间、内存）+ 网卡字节数 + 资源管理器打开的文件夹：一个常驻 PowerShell，
//   主进程每拍往它 stdin 写一行，它回一段文本，省掉每次启动 PowerShell 的半秒
// · 打开的窗口：koffi 直接 EnumWindows，规则跟 Alt+Tab 差不多（可见、无 owner、非工具窗、没被 DWM 隐藏）
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
const dwmapi = koffi.load('dwmapi.dll');

const EnumProc = koffi.proto('bool __stdcall SysEnumProc(intptr h, intptr l)');
const EnumWindows = user32.func('bool __stdcall EnumWindows(SysEnumProc *cb, intptr l)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr h)');
const IsIconic = user32.func('bool __stdcall IsIconic(intptr h)');
const GetWindow = user32.func('intptr __stdcall GetWindow(intptr h, uint32 cmd)');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(intptr h, void *buf, int n)');
const GetWindowLongPtrW = user32.func('intptr __stdcall GetWindowLongPtrW(intptr h, int idx)');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr h, _Out_ uint32 *pid)');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(intptr h)');
const GetForegroundWindow = user32.func('intptr __stdcall GetForegroundWindow()');
const ShowWindow = user32.func('bool __stdcall ShowWindow(intptr h, int cmd)');
const PostMessageW = user32.func('bool __stdcall PostMessageW(intptr h, uint32 msg, uintptr w, intptr l)');
const keybd_event = user32.func('void __stdcall keybd_event(uint8 vk, uint8 scan, uint32 flags, uintptr extra)');
const IsWindow = user32.func('bool __stdcall IsWindow(intptr h)');
const DwmGetWindowAttribute = dwmapi.func('int32 __stdcall DwmGetWindowAttribute(intptr h, uint32 attr, _Out_ int32 *v, uint32 size)');
const OpenProcess = kernel32.func('intptr __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)');
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(intptr h)');
const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(intptr h, uint32 flags, void *buf, _Inout_ uint32 *size)');

const GW_OWNER = 4, GWL_EXSTYLE = -20, WS_EX_TOOLWINDOW = 0x80, WS_EX_NOACTIVATE = 0x08000000, DWMWA_CLOAKED = 14;
const SW_RESTORE = 9, WM_CLOSE = 0x10, VK_MENU = 0x12, KEYEVENTF_KEYUP = 2;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

/* ---------- 进程路径（拿图标用），按 pid 缓存 ---------- */
const exeCache = new Map();
function exePath(pid) {
  if (exeCache.has(pid)) return exeCache.get(pid);
  let p = '';
  const h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (h) {
    const buf = Buffer.alloc(2048), size = [1024];
    if (QueryFullProcessImageNameW(h, 0, buf, size)) p = buf.toString('utf16le', 0, size[0] * 2);
    CloseHandle(h);
  }
  exeCache.set(pid, p);
  return p;
}

/* ---------- 打开的窗口 ---------- */
const titleBuf = Buffer.alloc(1024);
function listWindows(skipPids) {
  const out = [];
  const cb = koffi.register(h => {
    try {
      if (!IsWindowVisible(h) || GetWindow(h, GW_OWNER)) return true;
      const ex = Number(GetWindowLongPtrW(h, GWL_EXSTYLE));
      if (ex & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)) return true;
      const cloaked = [0];
      if (DwmGetWindowAttribute(h, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked[0]) return true;   // 别的虚拟桌面 / 挂起的 UWP
      const n = GetWindowTextW(h, titleBuf, 512);
      if (n <= 0) return true;
      const title = titleBuf.toString('utf16le', 0, n * 2);
      const pid = [0]; GetWindowThreadProcessId(h, pid);
      if (skipPids.has(pid[0]) || title === 'Program Manager') return true;
      out.push({ h: String(h), pid: pid[0], title, min: !!IsIconic(h) });
    } catch { /* 单个窗口出错不影响别的 */ }
    return true;
  }, koffi.pointer(EnumProc));
  try { EnumWindows(cb, 0); } finally { koffi.unregister(cb); }
  return out;
}

/** 切到某个窗口：最小化的先还原；前台锁拦住时按一下 Alt 再切（系统允许「刚有输入」的进程换前台） */
function focusWindow(hs) {
  const h = BigInt(hs);
  if (!IsWindow(h)) return false;
  if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
  SetForegroundWindow(h);
  if (BigInt(GetForegroundWindow()) !== h) {
    keybd_event(VK_MENU, 0, 0, 0); keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0);
    SetForegroundWindow(h);
  }
  return true;
}
/** 关窗口 = 发 WM_CLOSE，跟点右上角 ✕ 一样，程序会自己问要不要保存 */
function closeWindow(hs) {
  const h = BigInt(hs);
  return IsWindow(h) ? PostMessageW(h, WM_CLOSE, 0, 0) : false;
}

/* ---------- 常驻 PowerShell：进程 + 网卡 + 资源管理器文件夹 ---------- */
// 每收到一行就输出一段：P\tpid\t名字\tCPU秒\t内存字节 / N\t收\t发 / F\t窗口句柄\t文件夹路径，最后一行 END
const PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$sh = New-Object -ComObject Shell.Application
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $sb = New-Object Text.StringBuilder
  foreach ($p in Get-Process) { [void]$sb.Append("P\`t$($p.Id)\`t$($p.ProcessName)\`t$($p.CPU)\`t$($p.WorkingSet64)\`n") }
  $rx = 0; $tx = 0
  foreach ($n in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ($n.OperationalStatus -ne 'Up' -or $n.NetworkInterfaceType -eq 'Loopback') { continue }
    $s = $n.GetIPStatistics(); $rx += $s.BytesReceived; $tx += $s.BytesSent
  }
  [void]$sb.Append("N\`t$rx\`t$tx\`n")
  foreach ($w in $sh.Windows()) {
    $u = $w.LocationURL
    if ($u -like 'file:*') { [void]$sb.Append("F\`t$($w.HWND)\`t$(([Uri]$u).LocalPath)\`n") }
  }
  [void]$sb.Append("END")
  [Console]::Out.WriteLine($sb.ToString())
  [Console]::Out.Flush()
}
`;

let ps = null, psBuf = '', psWait = null;
function psStart() {
  if (ps) return;
  const enc = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
  ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true });
  ps.stdout.setEncoding('utf8');
  ps.stdout.on('data', d => {
    psBuf += d;
    const i = psBuf.indexOf('END');
    if (i < 0) return;
    const text = psBuf.slice(0, i); psBuf = psBuf.slice(psBuf.indexOf('\n', i) + 1 || psBuf.length);
    const w = psWait; psWait = null;
    if (w) w(text);
  });
  ps.on('exit', () => { ps = null; psBuf = ''; const w = psWait; psWait = null; if (w) w(null); });
  ps.on('error', () => {});
  ps.stdin.on('error', () => {});
}
function psStop() { if (ps) { const p = ps; ps = null; try { p.stdin.end(); } catch {} setTimeout(() => { try { p.kill(); } catch {} }, 1500); } }
function psAsk() {
  psStart();
  return new Promise(res => {
    if (psWait) return res(null);   // 上一拍还没回来，这拍跳过
    const t = setTimeout(() => { if (psWait === done) { psWait = null; res(null); } }, 8000);
    const done = text => { clearTimeout(t); res(text); };
    psWait = done;
    ps.stdin.write('go\n');
  });
}

/* ---------- 磁盘 ---------- */
let disks = [], diskT = 0;
function readDisks() {
  if (Date.now() - diskT < 30e3) return disks;
  diskT = Date.now();
  const list = [];
  for (let c = 67; c <= 90; c++) {   // C: ~ Z:
    const root = String.fromCharCode(c) + ':\\';
    try {
      const s = fs.statfsSync(root);
      const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
      if (total > 0) list.push({ d: root.slice(0, 2), total, free });
    } catch { /* 不存在 / 光驱没盘 */ }
  }
  return (disks = list);
}

/* ---------- 采样 ---------- */
const pidName = new Map();   // 上一拍的 pid → 进程名，结束进程前核对用
let prevCpu = null, prevProc = new Map(), prevNet = null, prevT = 0;
const cpuTimes = () => os.cpus().map(c => c.times);
function cpuUsage() {
  const now = cpuTimes();
  let busy = 0, all = 0;
  if (prevCpu) now.forEach((t, i) => {
    const p = prevCpu[i]; if (!p) return;
    const idle = t.idle - p.idle, tot = (t.user + t.nice + t.sys + t.irq + t.idle) - (p.user + p.nice + p.sys + p.irq + p.idle);
    busy += tot - idle; all += tot;
  });
  prevCpu = now;
  return all > 0 ? busy / all * 100 : 0;
}

// 关键系统进程：列表里照常显示，但不给结束
const PROTECTED = new Set(['system', 'idle', 'registry', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'svchost', 'dwm', 'fontdrvhost', 'memory compression', 'secure system', 'lsaiso', 'msmpeng']);

async function sample(ownPids) {
  const text = await psAsk();
  const t = Date.now(), dt = prevT ? (t - prevT) / 1000 : 0;
  const cores = os.cpus().length;
  const cpu = cpuUsage();
  const total = os.totalmem(), free = os.freemem();
  const r = { t, cpu, cores, cpuModel: (os.cpus()[0] || {}).model || '', mem: { total, used: total - free }, uptime: os.uptime(), disks: readDisks(), procs: null, net: null, wins: [] };

  const folders = new Map();
  if (text != null) {
    const cur = new Map(), groups = new Map();
    for (const line of text.split('\n')) {
      const f = line.replace(/\r$/, '').split('\t');
      if (f[0] === 'P') {
        const pid = +f[1], name = f[2], cpuS = parseFloat(f[3]) || 0, ws = +f[4] || 0;
        if (pid === 0) continue;   // Idle
        cur.set(pid, cpuS);
        const prev = prevProc.get(pid);
        const pc = dt && prev != null ? Math.max(0, (cpuS - prev) / dt / cores * 100) : 0;
        let g = groups.get(name.toLowerCase());
        if (!g) groups.set(name.toLowerCase(), g = { name, pids: [], cpu: 0, mem: 0, own: false });
        g.pids.push(pid); g.cpu += pc; g.mem += ws;
        if (ownPids.has(pid)) g.own = true;
      } else if (f[0] === 'N') {
        const rx = +f[1], tx = +f[2];
        if (prevNet && dt) r.net = { rx: Math.max(0, (rx - prevNet.rx) / dt), tx: Math.max(0, (tx - prevNet.tx) / dt) };
        prevNet = { rx, tx };
      } else if (f[0] === 'F') folders.set(String(f[1]), f[2]);
    }
    prevProc = cur;
    pidName.clear(); groups.forEach(g => g.pids.forEach(p => pidName.set(p, g.name.toLowerCase())));
    for (const pid of exeCache.keys()) if (!cur.has(pid)) exeCache.delete(pid);   // 进程没了，pid 可能被复用
    r.procs = [...groups.values()].map(g => ({
      name: g.name, pids: g.pids, cpu: Math.min(100, g.cpu), mem: g.mem,
      lock: g.own || PROTECTED.has(g.name.toLowerCase()) || g.pids.includes(4),
      exe: exePath(g.pids[0]),
    }));
  }
  prevT = t;

  const nameOf = new Map();
  if (r.procs) r.procs.forEach(g => g.pids.forEach(p => nameOf.set(p, g.name)));
  r.wins = listWindows(ownPids).map(w => ({ ...w, app: nameOf.get(w.pid) || '', exe: exePath(w.pid), folder: folders.get(w.h) || '' }));
  return r;
}

/* ---------- 对外 ---------- */
let timer = null, rate = 0, busy = false;
function watch(ms, send, ownPids) {
  rate = ms > 0 ? Math.max(1000, ms) : 0;
  clearTimeout(timer); timer = null;
  if (!rate) { psStop(); prevT = 0; prevProc = new Map(); prevNet = null; return; }
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { send(await sample(ownPids())); } catch (e) { console.error('[sysmon]', e); }
    busy = false;
    if (rate) timer = setTimeout(tick, prevT && prevProc.size ? rate : 800);   // 第一拍只是打底（算不出进程 CPU），很快补第二拍
  };
  tick();
}

/** 结束一组进程。返回 { ok, fail }；fail 多半是没有权限（管理员进程） */
function kill(pids, ownPids) {
  let ok = 0, fail = 0;
  for (const pid of pids || []) {
    if (!Number.isInteger(pid) || pid <= 4 || ownPids.has(pid) || !pidName.has(pid) || PROTECTED.has(pidName.get(pid))) { fail++; continue; }
    try { process.kill(pid); ok++; } catch { fail++; }
  }
  return { ok, fail };
}

module.exports = { watch, kill, focusWindow, closeWindow, PROTECTED, dispose: () => watch(0) };
