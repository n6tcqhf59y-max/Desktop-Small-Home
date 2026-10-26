// 把 Electron 窗口嵌进桌面层（Progman / WorkerW），这样 Win+D 不会把它藏掉，
// 也不会出现在任务栏和 Alt+Tab 里。
//
// Windows 11 24H2 起的结构：Progman > { SHELLDLL_DefView(系统图标), WorkerW(壁纸) }
// 更早的结构：      WorkerW > SHELLDLL_DefView，壁纸在另一个顶层 WorkerW
// 两种都处理：找到「装着 SHELLDLL_DefView 的那个窗口」，把我们挂成它的子窗口并放到最上层，
// 盖住系统图标（我们自己画壁纸，所以窗口是不透明的）。
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const HWND = koffi.pointer('HWND', koffi.opaque());

const FindWindowW = user32.func('HWND __stdcall FindWindowW(const char16_t *cls, const char16_t *title)');
const FindWindowExW = user32.func('HWND __stdcall FindWindowExW(HWND parent, HWND after, const char16_t *cls, const char16_t *title)');
const SendMessageTimeoutW = user32.func('intptr __stdcall SendMessageTimeoutW(HWND h, uint32 msg, uintptr w, intptr l, uint32 flags, uint32 timeout, _Out_ uintptr *result)');
const SetParent = user32.func('HWND __stdcall SetParent(HWND child, HWND parent)');
const SetWindowPos = user32.func('bool __stdcall SetWindowPos(HWND h, HWND after, int x, int y, int cx, int cy, uint32 flags)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int idx)');
const GetWindowLongPtrW = user32.func('intptr __stdcall GetWindowLongPtrW(HWND h, int idx)');
const SetWindowLongPtrW = user32.func('intptr __stdcall SetWindowLongPtrW(HWND h, int idx, intptr v)');
const AllowSetForegroundWindow = user32.func('bool __stdcall AllowSetForegroundWindow(uint32 pid)');

const EnumProc = koffi.proto('bool __stdcall EnumProc(HWND h, intptr l)');
const EnumWindows = user32.func('bool __stdcall EnumWindows(EnumProc *cb, intptr l)');

const GWL_STYLE = -16, WS_CHILD = 0x40000000, WS_VISIBLE = 0x10000000, WS_CLIPSIBLINGS = 0x04000000, WS_CLIPCHILDREN = 0x02000000;
const SWP_NOACTIVATE = 0x10, SWP_SHOWWINDOW = 0x40, SWP_FRAMECHANGED = 0x20;
const HWND_TOP = null;

function hwndFromBuffer(buf) {
  // getNativeWindowHandle() 返回装着 HWND 的 Buffer
  // koffi 3 的指针就是 BigInt，可直接传
  return buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0));
}

/** 找到装着系统图标层(SHELLDLL_DefView)的窗口，我们挂到它下面 */
function findDesktopHost(quiet = false) {
  const progman = FindWindowW('Progman', null);
  if (!progman) return null;
  // 让 explorer 生成 WorkerW（老版本必须；新版本无害）。看门狗只是来查，不发
  if (!quiet) SendMessageTimeoutW(progman, 0x052C, 0xD, 0x1, 0, 1000, [0]);

  if (FindWindowExW(progman, null, 'SHELLDLL_DefView', null)) return progman;

  let host = null;
  const cb = koffi.register((h) => {
    if (FindWindowExW(h, null, 'SHELLDLL_DefView', null)) { host = h; return false; }
    return true;
  }, koffi.pointer(EnumProc));
  EnumWindows(cb, 0);
  koffi.unregister(cb);
  return host || progman;
}

/**
 * @param {Buffer} handleBuf   win.getNativeWindowHandle()
 * @param {{x,y,width,height}} physRect  屏幕物理像素坐标
 */
function embed(handleBuf, physRect) {
  const me = hwndFromBuffer(handleBuf);
  const host = findDesktopHost();
  if (!host) return false;

  // 直接设成纯子窗口样式：只去 WS_POPUP 的话会残留 WS_THICKFRAME，客户区四周少一圈（实测 16×8px）
  SetWindowLongPtrW(me, GWL_STYLE, WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN);
  SetParent(me, host);

  // 子窗口坐标相对于宿主；宿主原点是虚拟屏幕左上角（多屏时可能为负）
  const vx = GetSystemMetrics(76), vy = GetSystemMetrics(77);
  SetWindowPos(me, HWND_TOP, physRect.x - vx, physRect.y - vy, physRect.width, physRect.height,
    SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED);
  return true;
}

/* 看门狗：嵌进去之后别的进程还会往同一个宿主里塞子窗口 / 调层级（开机时 explorer 晚初始化的
 * SHELLDLL_DefView、Bing 壁纸的 BingWallpaper_Widget_Visual 都挂在 Progman 下）。系统图标层一旦被顶到
 * 我们上面，画面还是我们的（它透明），但鼠标全落在它的 SysListView32 上——点什么都没反应。
 * 返回 'ok' | 'raised'（被盖住了，已抬回最上层）| 'lost'（不在桌面宿主下了，要重新嵌入）| 'unhittable …'（见 hitTest） */
const GetParent = user32.func('HWND __stdcall GetParent(HWND h)');
const GW_CHILD = 5, SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2;

function check(handleBuf) {
  const me = hwndFromBuffer(handleBuf);
  const parent = GetParent(me);
  if (!parent || parent !== findDesktopHost(true)) return 'lost';
  if (GetWindow(parent, GW_CHILD) !== me) {
    SetWindowPos(me, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    return 'raised';
  }
  return hitTest(me, parent);
}

/* 层级是对的也不代表鼠标能到我们这：开机自启后实测出现过「我们排在 Progman 子窗口第一位，
 * WindowFromPoint 却落到系统图标层 SysListView32」，表现为整个桌面点什么都没反应。
 * 在窗口里撒 3×3 个点：某个点上没有别的程序挡着（命中的是桌面宿主自己的窗口），却不是我们 → 鼠标被吞了。
 * 返回 'ok' 或 'unhittable <诊断信息>'（顺手先把窗口重新启用，其余修复由调用方重新嵌入） */
const RECT = koffi.struct('RECT', { l: 'int32', t: 'int32', r: 'int32', b: 'int32' });
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(HWND h, _Out_ RECT *r)');
const WindowFromPoint = user32.func('__stdcall', 'WindowFromPoint', 'HWND', [koffi.struct({ x: 'int32', y: 'int32' })]);
const IsWindowEnabled = user32.func('bool __stdcall IsWindowEnabled(HWND h)');
const EnableWindow = user32.func('bool __stdcall EnableWindow(HWND h, bool on)');

function hitTest(me, parent) {
  const r = {};
  if (!GetWindowRect(me, r) || r.r - r.l < 10) return 'ok';
  let blockedBy = null;
  for (const fx of [0.15, 0.5, 0.85]) for (const fy of [0.15, 0.5, 0.85]) {
    const h = WindowFromPoint({ x: Math.round(r.l + (r.r - r.l) * fx), y: Math.round(r.t + (r.b - r.t) * fy) });
    if (!h || h === me || IsChild(me, h)) continue;
    if (h === parent || IsChild(parent, h)) { blockedBy = h; break; }   // 别的程序的窗口挡着不算
  }
  if (!blockedBy) return 'ok';
  const cls = h => { const b = Buffer.alloc(512); GetClassNameW(h, b, 256); return b.toString('utf16le').replace(/\0.*$/s, ''); };
  const info = `blockedBy=${cls(blockedBy)} style=0x${(Number(GetWindowLongPtrW(me, GWL_STYLE)) >>> 0).toString(16)}` +
    ` ex=0x${(Number(GetWindowLongPtrW(me, GWL_EXSTYLE)) >>> 0).toString(16)} enabled=${IsWindowEnabled(me)}` +
    ` rect=${r.l},${r.t},${r.r},${r.b} order=${childOrder(parent).join('>')}`;
  EnableWindow(me, true);
  return 'unhittable ' + info;
}
function childOrder(parent) {
  const out = [], b = Buffer.alloc(512);
  for (let h = GetWindow(parent, GW_CHILD); h && out.length < 10; h = GetWindow(h, 2)) {
    GetClassNameW(h, b, 256); out.push(b.toString('utf16le').replace(/\0.*$/s, ''));
  }
  return out;
}

/* 键盘焦点：嵌进桌面后我们是 explorer 窗口的子窗口，系统不会自动把键盘焦点给我们，
 * 输入框点了也打不了字。需要输入时：把宿主（桌面）设为前台，再把焦点设到我们的窗口。
 * 跨进程父子窗口的输入队列是系统自动关联的，所以在本线程调 SetFocus 有效。 */
const GetAncestor = user32.func('HWND __stdcall GetAncestor(HWND h, uint32 flags)');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(HWND h)');
const GetForegroundWindow = user32.func('HWND __stdcall GetForegroundWindow()');
const SetFocus = user32.func('HWND __stdcall SetFocus(HWND h)');
const GetFocus = user32.func('HWND __stdcall GetFocus()');
const IsChild = user32.func('bool __stdcall IsChild(HWND parent, HWND child)');

/* 输入法上下文：Chromium 在焦点离开可编辑元素时会给窗口挂一个空的输入法上下文（= 关掉输入法），
 * 回到输入框时再挂回来。但我们是跨进程的子窗口，收不到正常的激活消息，偶尔挂不回来 → 只能打英文。
 * 每次点进输入框都把我们窗口及其子窗口（真正收按键的 Chrome_RenderWidgetHostHWND）恢复成默认上下文。
 * 这些调用必须在窗口所属线程（主进程 UI 线程）里做，main.js 的 ipc 回调正好在这个线程上 */
const imm32 = koffi.load('imm32.dll');
const ImmGetContext = imm32.func('void * __stdcall ImmGetContext(HWND h)');
const ImmReleaseContext = imm32.func('bool __stdcall ImmReleaseContext(HWND h, void *ctx)');
const ImmAssociateContextEx = imm32.func('bool __stdcall ImmAssociateContextEx(HWND h, void *ctx, uint32 flags)');
const IACE_CHILDREN = 0x1, IACE_DEFAULT = 0x10;

function focusKeyboard(handleBuf) {
  const me = hwndFromBuffer(handleBuf);
  const root = GetAncestor(me, 2);            // GA_ROOT：嵌入时是 Progman，没嵌入时就是自己
  if (root) SetForegroundWindow(root);
  SetFocus(me);
  const f = GetFocus();
  const target = f && (f === me || IsChild(me, f)) ? f : me;
  // 先看恢复前有没有上下文（诊断用：null = 输入法被关着，正是「只能打英文」的状态）
  const before = ImmGetContext(target);
  if (before) ImmReleaseContext(target, before);
  ImmAssociateContextEx(me, null, IACE_CHILDREN | IACE_DEFAULT);
  if (target !== me) ImmAssociateContextEx(target, null, IACE_DEFAULT);
  const after = ImmGetContext(target);
  if (after) ImmReleaseContext(target, after);
  return {
    foreground: !!root && GetForegroundWindow() === root,
    focused: !!f && (f === me || IsChild(me, f)),
    imeBefore: !!before, imeAfter: !!after,
  };
}

/* 点桌面空白处：把主屏上挡在桌面前面的窗口全部最小化（类似 Win+M，但只管主屏，且不是 Win+D 那种再按一次会恢复的开关）。
 * 只收「任务栏上能看到、本来就能最小化」的窗口：可见、未最小化、没被 DWM 隐藏、无 owner、非工具窗口、带最小化按钮 */
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(HWND h)');
const IsIconic = user32.func('bool __stdcall IsIconic(HWND h)');
const GetWindow = user32.func('HWND __stdcall GetWindow(HWND h, uint32 cmd)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(HWND h, _Out_ char16_t *buf, int max)');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(HWND h, _Out_ uint32 *pid)');
const ShowWindowAsync = user32.func('bool __stdcall ShowWindowAsync(HWND h, int cmd)');
const MonitorFromWindow = user32.func('void * __stdcall MonitorFromWindow(HWND h, uint32 flags)');
const POINT = koffi.struct('POINT', { x: 'int32', y: 'int32' });
const MonitorFromPoint = user32.func('void * __stdcall MonitorFromPoint(POINT pt, uint32 flags)');
const DwmGetWindowAttribute = koffi.load('dwmapi.dll').func('int32 __stdcall DwmGetWindowAttribute(HWND h, uint32 attr, _Out_ uint32 *v, uint32 size)');

const GWL_EXSTYLE = -20, WS_EX_TOOLWINDOW = 0x80, WS_MINIMIZEBOX = 0x20000, GW_OWNER = 4, SW_MINIMIZE = 6, DWMWA_CLOAKED = 14;
const SKIP_CLASS = new Set(['Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Progman', 'WorkerW']);

// dry=true 只返回会被收起的窗口类名，不真的最小化（调试用）
function minimizeAll(dry = false) {
  const primary = MonitorFromPoint({ x: 0, y: 0 }, 1);   // MONITOR_DEFAULTTOPRIMARY
  const targets = [];
  const cb = koffi.register((h) => {
    if (!IsWindowVisible(h) || IsIconic(h) || GetWindow(h, GW_OWNER)) return true;
    if (!(Number(GetWindowLongPtrW(h, GWL_STYLE)) & WS_MINIMIZEBOX)) return true;
    if (Number(GetWindowLongPtrW(h, GWL_EXSTYLE)) & WS_EX_TOOLWINDOW) return true;
    const pid = [0]; GetWindowThreadProcessId(h, pid);
    if (pid[0] === process.pid) return true;                // 自己（调试窗口模式 / 托盘菜单）
    const cloaked = [0];
    if (DwmGetWindowAttribute(h, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked[0]) return true;   // 别的虚拟桌面 / 后台 UWP
    const buf = Buffer.alloc(512); GetClassNameW(h, buf, 256);
    const cls = buf.toString('utf16le').replace(/\0.*$/s, '');
    if (SKIP_CLASS.has(cls)) return true;
    if (koffi.address(MonitorFromWindow(h, 2)) !== koffi.address(primary)) return true;   // 只管主屏
    targets.push([h, cls]);
    return true;
  }, koffi.pointer(EnumProc));
  EnumWindows(cb, 0);
  koffi.unregister(cb);
  // Async：卡死的程序不会把我们也卡住
  if (dry) return targets.map(t => t[1]);
  targets.forEach(([h]) => ShowWindowAsync(h, SW_MINIMIZE));
  return targets.length;
}

/* 音乐沉浸模式时把任务栏（主屏 + 副屏的）藏起来，退出时放回。
 * 我们嵌在桌面层，盖不住任务栏，只能让它自己隐藏；main.js 在启动 / 退出 / 页面重载时都会调一次 false 兜底 */
function setTaskbarHidden(hide) {
  const bars = [FindWindowW('Shell_TrayWnd', null)];
  for (let h = null; (h = FindWindowExW(null, h, 'Shell_SecondaryTrayWnd', null));) bars.push(h);
  bars.filter(Boolean).forEach(h => ShowWindowAsync(h, hide ? 0 : 8));   // SW_HIDE / SW_SHOWNA（不抢焦点）
}

/* 输入法候选框位置：Chromium 认为我们的窗口没激活（跨进程子窗口收不到激活消息），不会把光标位置报给输入法，
 * 候选框就落在默认的 (0,0) = 屏幕左上角。渲染进程算出光标位置（客户区物理像素）后由这里直接设给输入法：
 * 组字窗口放在光标处，候选窗口用 CFS_EXCLUDE 排开光标那一行（放不下时输入法自己翻到上面）。
 * 有的输入法（搜狗等）看系统光标，顺手把系统光标也挪过去 */
const COMPOSITIONFORM = koffi.struct('COMPOSITIONFORM', { dwStyle: 'uint32', ptCurrentPos: POINT, rcArea: RECT });
const CANDIDATEFORM = koffi.struct('CANDIDATEFORM', { dwIndex: 'uint32', dwStyle: 'uint32', ptCurrentPos: POINT, rcArea: RECT });
const ImmSetCompositionWindow = imm32.func('bool __stdcall ImmSetCompositionWindow(void *ctx, COMPOSITIONFORM *f)');
const ImmSetCandidateWindow = imm32.func('bool __stdcall ImmSetCandidateWindow(void *ctx, CANDIDATEFORM *f)');
const SetCaretPos = user32.func('bool __stdcall SetCaretPos(int x, int y)');
const CFS_POINT = 0x2, CFS_EXCLUDE = 0x80;

function setImePos(handleBuf, x, y, h) {
  const me = hwndFromBuffer(handleBuf);
  const f = GetFocus();
  const target = f && (f === me || IsChild(me, f)) ? f : me;
  x = Math.round(x); y = Math.round(y); h = Math.max(1, Math.round(h));
  const ctx = ImmGetContext(target);
  if (!ctx) return false;
  ImmSetCompositionWindow(ctx, { dwStyle: CFS_POINT, ptCurrentPos: { x, y }, rcArea: { l: 0, t: 0, r: 0, b: 0 } });
  for (let i = 0; i < 4; i++)
    ImmSetCandidateWindow(ctx, { dwIndex: i, dwStyle: CFS_EXCLUDE, ptCurrentPos: { x, y: y + h }, rcArea: { l: x, t: y, r: x + 1, b: y + h } });
  ImmReleaseContext(target, ctx);
  SetCaretPos(x, y);
  return true;
}

module.exports = { embed, check, focusKeyboard, setImePos, minimizeAll, setTaskbarHidden, allowForeground: () => AllowSetForegroundWindow(0xFFFFFFFF) };
