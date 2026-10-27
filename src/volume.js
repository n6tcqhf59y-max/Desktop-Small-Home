/* ================= 顶边水瓶音量（全局） =================
 * 鼠标路过任意屏幕最上沿的正中间那一段 → 一只装着水的玻璃瓶从屏幕顶边正中探出瓶底（能看见里面的水）。
 * 鼠标在瓶底上停 0.5 秒（或直接点一下）→ 整只瓶子滑下来，瓶里的水位就是音量：在瓶上按住上下拖，水面跟到哪；滚轮微调。
 * 瓶里不放数字和图标，只有水。探出来没人碰，过一会儿缩回去。瓶子在鼠标离开一会儿、或点别处后缩回屏幕上沿。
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

const PEEK_LIFE = 1500;    // 瓶底探出来多久没人点就缩回去（鼠标停在瓶底上不算）
const PEEK_READY = 150;    // 探出来多久之后才能点（之前还在往下弹，点击穿透）
const DWELL_MS = 500;      // 鼠标在瓶底上停这么久就自动整只滑下来，不用点
// 没有按时间的冷却：缩回去之后，鼠标只要离开过顶边再碰到，就马上再探出来（armed）
const ZONE_HALF = 150;     // 只有屏幕顶边正中间左右各这么宽（DIP）的一段能触发，瓶子固定从屏幕正中探出来
const NEAR_TOP = 140;      // 鼠标离屏幕顶这么近就先把这块屏幕截好，碰到顶边时不用再等截图
const GRAB_FRESH = 2500;   // 预截的图多久算旧，旧了在靠近顶边时重截
const LEAVE_MS = 700;      // 鼠标离开瓶子多久收起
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
let modeT = 0, armed = true, place = null, lastInside = 0, overSince = 0;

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
// 截整块屏幕（慢，100~200ms）。截好的图先存着，碰到顶边时按窗口位置裁一块（快）
let grab = null, grabbing = null;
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
function prefetch(disp) {
  if (grabbing || (grab && grab.id === disp.id && Date.now() - grab.t < GRAB_FRESH)) return;
  grabbing = grabDisplay(disp).then(g => (grab = g || grab, g)).finally(() => { grabbing = null; });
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

// 1) 路过顶边：探出瓶底
async function spawnPeek(cursor) {
  mode = 'peek';
  if (!win || win.isDestroyed()) createWin();
  place = placeFor(cursor);
  // 用靠近顶边时预截好的图；没有（鼠标是瞬间甩上来的）才现截。音量先用上次的值，回头再刷新
  let g = grab;
  if (!g || g.id !== place.disp.id || Date.now() - g.t > GRAB_FRESH * 2) {
    if (grabbing) await grabbing;
    g = grab && grab.id === place.disp.id ? grab : await grabDisplay(place.disp);
  }
  await loaded;
  if (mode !== 'peek' || !win || win.isDestroyed()) return;
  let bg = null;
  try { bg = g && cropFor(g, place.bounds); } catch (e) { log('[volume] 裁图失败', e.message); }
  send('vol:peek', { layout: LAYOUT, bg, state });
  cmd('get').then(s => { if (mode === 'peek' || mode === 'panel') sendUi({ state: s }); });
  clickable(false);
  win.setBounds(place.bounds);
  win.showInactive();
  win.setBounds(place.bounds);   // 跨不同缩放的屏幕时第一次 setBounds 会按旧屏的 DPI 算，再设一次校正
  modeT = Date.now(); overSince = 0;
  startLoop();
}

// 2) 在瓶底上停够 DWELL_MS（或点了瓶底）：整只滑下来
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

function loop() {
  if (!win || win.isDestroyed()) return;
  const c = screen.getCursorScreenPoint(), b = win.getBounds();
  const p = { x: c.x - b.x, y: c.y - b.y };
  const now = Date.now();
  const down = leftDown(), press = down && !wasDown, release = !down && wasDown;
  wasDown = down;

  if (mode === 'peek') {
    // 能点的就是露出来的那截瓶底（悬停时它会再往下探 PEEK_HOVER，判定区一开始就算上）
    const ready = now - modeT >= PEEK_READY;
    const over = ready && p.x >= PANEL.x && p.x < PANEL.x + PANEL.w && p.y >= -2 && p.y < PEEK + PEEK_HOVER;
    clickable(over);
    const h = over ? 'peek' : null;
    if (h !== hover) { hover = h; sendUi({}); }
    if (press && over) return openPanel();
    // 停留计时：移开就清零，回来重新算
    if (!over) overSince = 0;
    else if (!overSince) overSince = now;
    else if (now - overSince >= DWELL_MS && !down) return openPanel();
    if (!over && now - modeT > PEEK_LIFE) finish('vol:retract', 380);
    return;
  }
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
  if (near || drag) lastInside = now;
  else if (now - lastInside > LEAVE_MS) return finish('vol:hide', 420);

  // 每秒同步一次，键盘音量键 / 别处改了音量也能跟上
  if (!drag && ++pollN % 60 === 0) cmd('get').then(s => { if (mode === 'panel' && !drag) sendUi({ state: s }); });
}

/* ---------- 平时：等鼠标路过顶边 ---------- */
function tick() {
  const p = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(p), top = disp.bounds.y;
  const inZone = Math.abs(p.x - (disp.bounds.x + disp.bounds.width / 2)) <= ZONE_HALF;
  const atTop = p.y <= top + 1 && inZone;
  if (!atTop) armed = true;                       // 离开过顶边，下次碰到就能再探出来
  if (mode !== 'idle') return;
  if (p.y <= top + NEAR_TOP && Math.abs(p.x - (disp.bounds.x + disp.bounds.width / 2)) <= ZONE_HALF + 200) prefetch(disp);   // 窗口藏着才截，截不到自己
  if (atTop && armed && !leftDown()) { armed = false; spawnPeek(p); }   // 按着左键（拖窗口去顶边吸附）不算
}

function init(opts) {
  ROOT = opts.root; log = opts.log || log;
  // 滚轮页面收得到就用（一格 2%）；收不到也不影响拖动
  ipcMain.handle('vol:wheel', (_e, dir) => {
    if (mode !== 'panel') return;
    state = { v: Math.max(0, Math.min(1, Math.round((state.v + (dir > 0 ? .02 : -.02)) * 100) / 100)), muted: false };
    setVolume(state.v); sendUi({ state });
  });
  setInterval(tick, 40);
}
function dispose() { if (ctl) { const c = ctl; ctl = null; c.kill(); } }

module.exports = { init, dispose };
