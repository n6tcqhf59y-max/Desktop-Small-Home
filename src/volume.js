/* ================= 水瓶音量（全局） =================
 * 在任何地方长按鼠标中键（滚轮按下去）→ 一只装着水的玻璃瓶从鼠标所在屏幕的顶边正中滑下来，瓶里的水位就是音量。
 * 瓶子出来以后：滚轮在哪滚都调音量（一格 2%，滚轮被 native/MouseHook.exe 吞掉，不会滚到下面的程序）；
 * 也可以在瓶上按住左键上下拖，水面跟到哪。瓶里不放数字和图标，只有水。
 * 松开中键后一段时间没碰（没滚、没悬停、没拖），或点了别处，瓶子缩回屏幕上沿。
 * 中键普通点击 / 中键拖动 / 全屏游戏时，MouseHook 原样放行，不影响原来的用法。
 *
 * 几个关键决定：
 * - 桌面主窗口嵌在 Progman 底下，盖不到别的程序上面，所以这是独立的置顶小窗，
 *   不抢焦点（showInactive + focusable:false）。
 * - 窗口平时点击穿透（setIgnoreMouseEvents），只有光标正好在水滴 / 瓶子上才接点击——
 *   鼠标常去屏幕顶上点浏览器标签，不能被一个透明窗口挡住。水滴还在往下滑的时候也是穿透的。
 * - 拖动 / 点击由主进程自己判定（每 16ms 读光标 + GetAsyncKeyState 左键），不靠页面收鼠标事件：
 *   focusable:false 的窗口在用户机器上收不到真实鼠标的拖动。页面只负责画。
 * - 玻璃的折射底图：探出瓶底之前（窗口还藏着）用 desktopCapturer 截下这一块屏幕，之后一直用这张。
 *   窗口出来以后不能再截：试过 WDA_EXCLUDEFROMCAPTURE，GetWindowDisplayAffinity 也确认设上了，
 *   desktopCapturer 照样拍得到这个窗口，玻璃会折射自己，整块发黑。
 * 读写系统音量走常驻的 native/VolumeCtl.exe（Core Audio），协议见那个文件头部。 */
const { BrowserWindow, ipcMain, screen, desktopCapturer } = require('electron');
const path = require('path');
const { spawn } = require('child_process');

const LEAVE_MS = 1500;     // 中键松开后，多久没碰瓶子（没滚、没悬停、没拖）就收起
const WHEEL_STEP = .02;    // 滚轮一格调多少
const MARGIN = 24;         // 瓶子四周的「仍算在上面」的余量
const PAD = 40;            // 截图比窗口四周多截一圈，折射往外偏的采样还有真像素

// 几何（DIP，相对窗口左上角，窗口顶贴屏幕顶）。窗口比瓶子大一圈，留给弹簧过冲、阴影和水滴下落。页面按这里的数摆元素
const W = 200, H = 350;
const PANEL = { x: 40, y: 14, w: 120, h: 280 };          // 玻璃瓶
const PEEK = 38;           // 探出来时瓶底离屏幕顶多远（这一截就是能点的地方）
const PEEK_HOVER = 8;      // 鼠标移到瓶底上再往下多探这么多
const INSET = 10;   // 水位 0% / 100% 对应瓶子内壁上下各留的这点距离
const LAYOUT = { W, H, PANEL, PEEK, PEEK_HOVER, INSET };

let ROOT, log = () => {};
let win = null, loaded = null;
let mode = 'idle';          // idle | peek | panel | closing
let modeT = 0, place = null, lastInside = 0, midHeld = false;

/* ---------- VolumeCtl 常驻进程 ---------- */
let ctl = null, waiters = [], state = { v: 0, muted: false };
function getCtl() {
  if (ctl) return ctl;
  ctl = spawn(path.join(ROOT, 'native', 'VolumeCtl.exe'), [], { windowsHide: true });
  let buf = '';
  ctl.stdout.setEncoding('utf8');
  ctl.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      const m = line.match(/^v ([\d.]+) ([01])$/);
      if (m) state = { v: +m[1], muted: m[2] === '1' };
      else if (line) log('[volume]', line);
      const r = waiters.shift(); if (r) r(state);
    }
  });
  ctl.on('error', e => log('[volume] 启动失败', e.message));
  ctl.on('exit', () => { ctl = null; waiters.forEach(r => r(state)); waiters = []; });
  return ctl;
}
function cmd(s) {
  return new Promise(res => {
    const c = getCtl();
    if (!c.stdin.writable) return res(state);
    waiters.push(res);
    c.stdin.write(s + '\n');
  });
}
// 拖动时很密：同一时间只在路上一条 set，后来的只保留最新值
let setBusy = false, setNext = null;
async function setVolume(v) {
  setNext = v;
  if (setBusy) return;
  setBusy = true;
  while (setNext !== null) { const x = setNext; setNext = null; await cmd('set ' + x.toFixed(3)); }
  setBusy = false;
}

/* ---------- 鼠标左键是否按着 ---------- */
let u32 = null;
function user32() {
  if (!u32) {
    const lib = require('koffi').load('user32.dll');
    u32 = {
      GetAsyncKeyState: lib.func('short __stdcall GetAsyncKeyState(int vk)'),
    };
  }
  return u32;
}
function leftDown() {
  try { return (user32().GetAsyncKeyState(0x01) & 0x8000) !== 0; } catch { return false; }
}
/* ---------- 折射底图：截下窗口后面那块屏幕 ---------- */
function placeFor(cursor) {
  const disp = screen.getDisplayNearestPoint(cursor), db = disp.bounds;
  return { disp, bounds: { x: Math.round(db.x + db.width / 2 - W / 2), y: db.y, width: W, height: H } };
}
// 截整块屏幕（100~200ms）。必须在窗口藏着的时候截，截不到自己
async function grabDisplay(disp) {
  try {
    const sf = disp.scaleFactor, db = disp.bounds;
    const want = { width: Math.round(db.width * sf), height: Math.round(db.height * sf) };
    const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: want });
    const src = srcs.find(s => s.display_id === String(disp.id)) || (srcs.length === 1 && srcs[0]);
    if (!src) return null;
    // thumbnailSize 只是上限，实际返回的尺寸要按真值换算
    return { id: disp.id, sf, db, img: src.thumbnail, k: src.thumbnail.getSize().width / want.width, t: Date.now() };
  } catch (e) { log('[volume] 截图失败', e.message); return null; }
}
// 返回 { url, org:[x,y], size:[w,h] }：org/size 是截图在「窗口物理像素坐标系」里的位置和大小
function cropFor(g, bounds) {
  const { sf, db, img, k } = g, real = img.getSize();
  const wx = (bounds.x - db.x) * sf, wy = (bounds.y - db.y) * sf, p = PAD * sf;
  const x0 = Math.max(0, Math.floor((wx - p) * k)), y0 = Math.max(0, Math.floor((wy - p) * k));
  const x1 = Math.min(real.width, Math.ceil((wx + W * sf + p) * k)), y1 = Math.min(real.height, Math.ceil((wy + H * sf + p) * k));
  if (x1 <= x0 || y1 <= y0) return null;
  const crop = img.crop({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  return { url: crop.toDataURL(), org: [x0 / k - wx, y0 / k - wy], size: [(x1 - x0) / k, (y1 - y0) / k] };
}

/* ---------- 窗口 ---------- */
let clickOn = true;
function clickable(on) {
  if (on === clickOn || !win || win.isDestroyed()) return;
  clickOn = on;
  win.setIgnoreMouseEvents(!on);
}
function createWin() {
  win = new BrowserWindow({
    width: W, height: H, show: false, transparent: true, backgroundColor: '#00000000',
    titleBarStyle: 'hidden', resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, focusable: false, hasShadow: false, alwaysOnTop: true,
    webPreferences: { preload: path.join(__dirname, 'volume-preload.js'), backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setMenu(null);
  clickOn = true; clickable(false);
  // 第一次弹出要等页面加载完，不然发过去的消息会丢
  loaded = win.loadFile(path.join(__dirname, 'renderer', 'volume.html')).catch(() => {});
  win.on('closed', () => { win = null; mode = 'idle'; stopLoop(); });
}
const send = (ch, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); };

// 1) 中键长按：先摆到屏幕顶边正中（页面从 peek 起步），紧接着整只滑下来
async function summon(cursor) {
  mode = 'peek';
  if (!win || win.isDestroyed()) createWin();
  if (win.isVisible()) win.hide();   // 上一只还在收的路上：先藏起来再截图，不然截到自己
  place = placeFor(cursor);
  const g = await grabDisplay(place.disp);   // 音量先用上次的值，回头再刷新
  await loaded;
  if (mode !== 'peek' || !win || win.isDestroyed()) return;
  let bg = null;
  try { bg = g && cropFor(g, place.bounds); } catch (e) { log('[volume] 裁图失败', e.message); }
  send('vol:peek', { layout: LAYOUT, bg, state });
  cmd('get').then(s => { if (mode === 'peek' || mode === 'panel') sendUi({ state: s }); });
  clickable(false);
  win.setBounds(place.bounds);
  win.showInactive();
  raise();
  win.setBounds(place.bounds);   // 跨不同缩放的屏幕时第一次 setBounds 会按旧屏的 DPI 算，再设一次校正
  modeT = Date.now();
  startLoop();
  openPanel();
}

// 2) 整只滑下来
function openPanel() {
  mode = 'panel'; modeT = lastInside = Date.now();
  drag = false; hover = null;
  clickable(true);
  send('vol:open', { state });
  cmd('get').then(s => { if (mode === 'panel') sendUi({ state: s }); });
}

// 3) 收场：缩回屏幕上沿
function finish(ch, ms) {
  mode = 'closing';
  hookCmd('capture 0');
  stopLoop();
  clickable(false);
  send(ch);
  setTimeout(() => {
    if (mode !== 'closing') return;
    if (win && !win.isDestroyed()) win.hide();
    mode = 'idle';
  }, ms);
}

/* ---------- 瓶子出来期间：主进程判定悬停、点击、拖动 ---------- */
let loopTimer = null, wasDown = false, drag = false, hover = null, pollN = 0;
const inRect = (p, r) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
function startLoop() {
  stopLoop();
  wasDown = leftDown();   // 出来那一刻已经按着的不算
  loopTimer = setInterval(loop, 16);
}
function stopLoop() {
  clearInterval(loopTimer); loopTimer = null;
  drag = false; hover = null;
}
function sendUi(extra) { send('vol:ui', { hover, drag, ...extra }); }
// 竖直方向定水位：瓶底 = 0，瓶口 = 1
function levelAt(ry) { return Math.max(0, Math.min(1, Math.round((PANEL.y + PANEL.h - INSET - ry) / (PANEL.h - INSET * 2) * 100) / 100)); }
const relX = rx => Math.max(0, Math.min(1, (rx - PANEL.x) / PANEL.w));   // 水花落点

// 别的置顶窗口（被激活后）会盖住我们：重新声明最高置顶层级并 moveTop
function raise() {
  if (!win || win.isDestroyed()) return;
  win.setAlwaysOnTop(true, 'screen-saver', 1);
  win.moveTop();
}
let lastRaise = 0;
function loop() {
  if (!win || win.isDestroyed()) return;
  const c = screen.getCursorScreenPoint(), b = win.getBounds();
  const p = { x: c.x - b.x, y: c.y - b.y };
  const now = Date.now();
  if (now - lastRaise > 300) { lastRaise = now; raise(); }
  const down = leftDown(), press = down && !wasDown, release = !down && wasDown;
  wasDown = down;

  if (mode !== 'panel') return;

  const onPanel = inRect(p, PANEL);
  const target = onPanel ? 'water' : null;
  clickable(onPanel || drag);

  if (press) {
    if (target === 'water') { drag = true; state = { v: levelAt(p.y), muted: false }; setVolume(state.v); sendUi({ state, px: relX(p.x) }); }
    else return finish('vol:hide', 420);       // 点在别处 = 不用了（这一下照常穿透给下面的程序）
  } else if (down && drag) {                    // 拖动中（出了瓶子也跟手）
    const v = levelAt(p.y);
    if (v !== state.v) { state = { v, muted: false }; setVolume(v); sendUi({ state, px: relX(p.x) }); }
  } else if (release) {
    drag = false; sendUi({});
  }

  if (target !== hover) { hover = target; sendUi({}); }

  const near = p.x >= PANEL.x - MARGIN && p.x <= PANEL.x + PANEL.w + MARGIN && p.y >= -MARGIN && p.y <= PANEL.y + PANEL.h + MARGIN;
  if (near || drag || midHeld) lastInside = now;
  else if (now - lastInside > LEAVE_MS) return finish('vol:hide', 420);

  // 每秒同步一次，键盘音量键 / 别处改了音量也能跟上
  if (!drag && ++pollN % 60 === 0) cmd('get').then(s => { if (mode === 'panel' && !drag) sendUi({ state: s }); });
}

/* ---------- 平时：等 MouseHook 报中键长按 ---------- */
// 滚 n 格（向上为正，高精度滚轮会有小数）
function wheel(n) {
  if (mode !== 'peek' && mode !== 'panel') return;
  lastInside = Date.now();
  state = { v: Math.max(0, Math.min(1, Math.round((state.v + n * WHEEL_STEP) * 100) / 100)), muted: false };
  setVolume(state.v);
  if (mode === 'panel') sendUi({ state });
}

let hookProc = null, hookRetry = 0;
function hookCmd(s) { if (hookProc && hookProc.stdin.writable) hookProc.stdin.write(s + '\n'); }
function startHook() {
  const proc = hookProc = spawn(path.join(ROOT, 'native', 'MouseHook.exe'), [], { windowsHide: true });
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line === 'hold') {
        midHeld = true; lastInside = Date.now();
        if (mode === 'idle' || mode === 'closing') summon(screen.getCursorScreenPoint());
      } else if (line === 'up') {
        midHeld = false; lastInside = Date.now();
        if (mode === 'idle') hookCmd('capture 0');   // 瓶子没出来（比如截图还没好就被收了）：别一直吞滚轮
      } else if (line.startsWith('wheel ')) wheel(+line.slice(6) || 0);
      else if (line) log('[volume] hook', line);
    }
  });
  proc.on('error', e => log('[volume] MouseHook 启动失败', e.message));
  proc.on('exit', code => {
    if (hookProc !== proc) return;
    hookProc = null;
    if (disposed) return;
    log('[volume] MouseHook 退出', code);
    if (++hookRetry <= 5) setTimeout(startHook, 2000);   // 意外退出就重启，最多 5 次
  });
}

let disposed = false;
function init(opts) {
  ROOT = opts.root; log = opts.log || log;
  // 页面收到的滚轮（MouseHook 没跑起来时的兜底）
  ipcMain.handle('vol:wheel', (_e, dir) => { if (mode === 'panel') wheel(dir > 0 ? 1 : -1); });
  startHook();
}
function dispose() {
  disposed = true;
  if (ctl) { const c = ctl; ctl = null; c.kill(); }
  if (hookProc) { const h = hookProc; hookProc = null; h.kill(); }
}

module.exports = { init, dispose };
