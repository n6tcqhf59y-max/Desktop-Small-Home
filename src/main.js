const { app, BrowserWindow, ipcMain, screen, shell, nativeImage, Tray, Menu, clipboard, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const data = require('./data');
const newsData = require('./news');
const sports = require('./sports');

const WINDOW_MODE = process.argv.includes('--window');   // 调试：普通窗口，不嵌桌面
const ROOT = path.join(__dirname, '..');
const APP_ICON = path.join(ROOT, 'appicon.ico');   // 窗口 + 托盘图标；exe 本身的图标由 scripts/brand-dev-exe.js 写入

// 输入法：我们嵌在 explorer 的桌面窗口下面，前台窗口是 explorer 的 Progman，我们只是拿到键盘焦点。
// Chromium 默认走 TSF 输入法通道，它认「前台线程」，在这种跨进程挂接下会间歇失灵，表现为只能打出英文字母；
// 关掉 TSF 走 IMM32（输入法按焦点窗口所在线程处理按键），中文输入法照样能用
app.commandLine.appendSwitch('disable-features', 'TSFImeSupport');

// 自动测试用独立配置目录，不碰用户正在用的布局
if (process.env.DESK_USERDATA) app.setPath('userData', process.env.DESK_USERDATA);
// 截图调试实例（DESK_SHOT）不抢单实例锁，免得把正在用的桌面弄进编辑态
if (!process.env.DESK_SHOT && !app.requestSingleInstanceLock()) { app.quit(); return; }

/* ================= 配置 ================= */
const CONFIG_FILE = path.join(app.getPath('userData'), 'config.json');
let config = {};
function loadConfig() {
  try { config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { config = {}; }
}
function saveConfig() {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
  fs.renameSync(tmp, CONFIG_FILE);   // 先写临时文件再改名，断电也不会写坏
}

/* ================= 桌面文件 ================= */
const DESKTOP_DIRS = [app.getPath('desktop'), path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop')];
const SKIP = new Set(['desktop.ini', 'thumbs.db']);
// 裸 .exe 归到「桌面文件」（安装包等）；进「应用」的是快捷方式 / .url / ClickOnce
const APP_EXT = new Set(['.lnk', '.url', '.appref-ms']);

function classify(full, isDir) {
  if (isDir) return 'files';
  const ext = path.extname(full).toLowerCase();
  if (ext === '.exe') return 'files';
  if (!APP_EXT.has(ext)) return 'files';
  if (ext === '.lnk') {
    // 指向文件夹/文档的快捷方式归到文件模块
    try {
      const t = shell.readShortcutLink(full).target;
      if (t && fs.existsSync(t)) {
        if (fs.statSync(t).isDirectory()) return 'files';
        if (!['.exe', '.bat', '.cmd', '.com', '.msc'].includes(path.extname(t).toLowerCase())) return 'files';
      }
    } catch {}
  }
  return 'apps';
}

function displayName(file, kind) {
  const ext = path.extname(file);
  return kind === 'apps' && APP_EXT.has(ext.toLowerCase()) ? file.slice(0, -ext.length) : file;
}

/* 此电脑 / 回收站不是桌面文件夹里的文件，是 shell 命名空间里的虚拟项，readdir 读不到。
 * 归到软件模块（跟应用快捷方式放一起）。按系统「桌面图标设置」决定显不显示：HideDesktopIcons\NewStartPanel 下值为 1 = 隐藏；
 * 没有这个值时此电脑默认不显示、回收站默认显示（跟 Windows 一致）。路径用 "::{CLSID}"，
 * SHCreateItemFromParsingName / SHParseDisplayName / explorer 都认这种写法。 */
const VIRTUAL_ITEMS = [
  { path: '::{20D04FE0-3AEA-1069-A2D8-08002B30309D}', name: '此电脑', defaultShown: false },
  { path: '::{645FF040-5081-101B-9F08-00AA002F954E}', name: '回收站', defaultShown: true },
];
const isVirtual = p => typeof p === 'string' && VIRTUAL_ITEMS.some(v => v.path === p);
function virtualShown(v) {
  const hide = regGetDwordHKCU('Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\NewStartPanel', v.path.slice(2));
  return hide === null ? v.defaultShown : hide === 0;
}

function listDesktop() {
  const items = VIRTUAL_ITEMS.filter(virtualShown).map(v => ({ path: v.path, name: v.name, kind: 'apps', isDir: true, virtual: true }));
  for (const dir of DESKTOP_DIRS) {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of names) {
      if (SKIP.has(d.name.toLowerCase()) || d.name.startsWith('~$')) continue;
      const full = path.join(dir, d.name);
      const kind = classify(full, d.isDirectory());
      items.push({ path: full, name: displayName(d.name, kind), kind, isDir: d.isDirectory() });
    }
  }
  return applyStoreBox(items);
}
/* ================= 收纳盒：按「真正在用电脑」的累计时长自动收起久未打开的图标 =================
 * 应用超过 140 小时、文件超过 70 小时没用过（从桌面小家打开算一次使用）就进该面的收纳盒。
 * 只在有键鼠操作时累加；锁屏、睡眠、关机、以及超过 3 分钟没有任何输入都不计，
 * 免得电脑挂一整夜把额度耗掉，出差关机的那些天也不计。
 * 状态写在 userData/config.json 的 storeBox，不进项目目录。 */
const STORE_LIMIT_MS = { apps: 140 * 3600 * 1000, files: 70 * 3600 * 1000 };
const IDLE_LIMIT_SEC = 180;
const USE_TICK_MS = 15000;

function ensureStoreBox() {
  if (!config.storeBox || typeof config.storeBox !== 'object') {
    config.storeBox = { useMs: 0, lastUsed: {}, stored: { apps: [], files: [] } };
  } else {
    if (typeof config.storeBox.useMs !== 'number' || !isFinite(config.storeBox.useMs) || config.storeBox.useMs < 0)
      config.storeBox.useMs = 0;
    if (!config.storeBox.lastUsed || typeof config.storeBox.lastUsed !== 'object') config.storeBox.lastUsed = {};
    if (!config.storeBox.stored || typeof config.storeBox.stored !== 'object') config.storeBox.stored = { apps: [], files: [] };
    if (!Array.isArray(config.storeBox.stored.apps)) config.storeBox.stored.apps = [];
    if (!Array.isArray(config.storeBox.stored.files)) config.storeBox.stored.files = [];
  }
  return config.storeBox;
}

let saveBoxTimer = null;
function saveStoreSoon() {
  clearTimeout(saveBoxTimer);
  saveBoxTimer = setTimeout(() => { saveBoxTimer = null; saveConfig(); }, 800);
}
function saveStoreNow() {
  clearTimeout(saveBoxTimer);
  saveBoxTimer = null;
  saveConfig();
}

function applyStoreBox(items) {
  const sb = ensureStoreBox();
  const alive = new Set(items.map(i => i.path));
  let dirty = false;
  for (const p of Object.keys(sb.lastUsed)) {
    if (!alive.has(p)) { delete sb.lastUsed[p]; dirty = true; }
  }
  for (const kind of ['apps', 'files']) {
    const before = sb.stored[kind] || [];
    const next = before.filter(p => alive.has(p));
    if (next.length !== before.length) { sb.stored[kind] = next; dirty = true; }
  }
  const useMs = sb.useMs;
  for (const it of items) {
    if (it.virtual) { it.stored = false; continue; }
    if (!Object.prototype.hasOwnProperty.call(sb.lastUsed, it.path)) {
      sb.lastUsed[it.path] = useMs;   // 第一次见到：从现在起给满额宽限，避免一启用就把旧图标全收走
      dirty = true;
    }
    const manual = (sb.stored[it.kind] || []).includes(it.path);
    const unused = useMs - sb.lastUsed[it.path];
    const limit = STORE_LIMIT_MS[it.kind] || STORE_LIMIT_MS.files;
    it.stored = !!(manual || unused > limit);
  }
  if (dirty) saveStoreSoon();
  return items;
}

function markUsed(p) {
  if (!p || isVirtual(p)) return;
  const sb = ensureStoreBox();
  sb.lastUsed[p] = sb.useMs;
  for (const kind of ['apps', 'files']) {
    const arr = sb.stored[kind] || [];
    if (arr.includes(p)) sb.stored[kind] = arr.filter(x => x !== p);
  }
  saveStoreNow();
}

function remapStoreBoxPath(from, to) {
  if (!from || !to || from === to || !config.storeBox) return;
  const sb = config.storeBox;
  let dirty = false;
  if (Object.prototype.hasOwnProperty.call(sb.lastUsed || {}, from)) {
    if (!Object.prototype.hasOwnProperty.call(sb.lastUsed, to)) sb.lastUsed[to] = sb.lastUsed[from];
    delete sb.lastUsed[from];
    dirty = true;
  }
  for (const kind of ['apps', 'files']) {
    const arr = (sb.stored && sb.stored[kind]) || [];
    if (arr.includes(from)) {
      sb.stored[kind] = arr.map(x => x === from ? to : x).filter((x, i, a) => a.indexOf(x) === i);
      dirty = true;
    }
  }
  if (dirty) saveStoreNow();
}

function storePathsOf(p) { return (Array.isArray(p) ? p : [p]).filter(x => typeof x === 'string'); }

let useSuspended = false;
let lastUseSample = 0;
let unsavedUseMs = 0;
let lastStoredSig = '';

function computerInUse() {
  if (useSuspended) return false;
  try {
    return powerMonitor.getSystemIdleState(IDLE_LIMIT_SEC) === 'active';
  } catch {
    try { return powerMonitor.getSystemIdleTime() < IDLE_LIMIT_SEC; } catch { return false; }
  }
}

function tickUse() {
  const now = Date.now();
  const dt = now - lastUseSample;
  lastUseSample = now;
  if (dt <= 0 || !computerInUse()) return;
  // 漏掉的心跳（睡眠没报到、进程卡住）最多只记 3 个间隔，避免一次补上好几个小时
  const add = Math.min(dt, USE_TICK_MS * 3);
  const sb = ensureStoreBox();
  sb.useMs += add;
  unsavedUseMs += add;
  if (unsavedUseMs >= 60000) {
    unsavedUseMs = 0;
    saveStoreSoon();
    emitStoreIfChanged();
  }
}

function emitStoreIfChanged() {
  try {
    const sig = listDesktop().filter(i => i.stored).map(i => i.path).sort().join('|');
    if (sig !== lastStoredSig) {
      lastStoredSig = sig;
      send('store-changed');
    }
  } catch (e) { log('[storeBox]', e && e.message || e); }
}

function currentUseMs() {
  const sb = ensureStoreBox();
  if (!lastUseSample || !computerInUse()) return sb.useMs;
  const extra = Math.min(Math.max(0, Date.now() - lastUseSample), USE_TICK_MS * 3);
  return sb.useMs + extra;
}

function remainFor(p) {
  if (!p || isVirtual(p)) return null;
  const it = listDesktop().find(i => i.path === p);
  if (!it || it.virtual || it.stored) return null;
  const sb = ensureStoreBox();
  const last = sb.lastUsed[it.path];
  if (typeof last !== 'number' || !isFinite(last)) return null;
  const limit = STORE_LIMIT_MS[it.kind] || STORE_LIMIT_MS.files;
  return { remainMs: Math.max(0, Math.round(limit - (currentUseMs() - last))), limitMs: limit };
}

function startUseClock() {
  ensureStoreBox();
  lastUseSample = Date.now();
  try {
    lastStoredSig = listDesktop().filter(i => i.stored).map(i => i.path).sort().join('|');
  } catch (e) { log('[storeBox] init', e && e.message || e); }
  setInterval(tickUse, USE_TICK_MS);
  try {
    powerMonitor.on('suspend', () => { useSuspended = true; });
    powerMonitor.on('resume', () => { useSuspended = false; lastUseSample = Date.now(); });
    powerMonitor.on('lock-screen', () => { lastUseSample = Date.now(); });
    powerMonitor.on('unlock-screen', () => { lastUseSample = Date.now(); });
  } catch (e) { log('[storeBox] powerMonitor', e && e.message || e); }
}



/* 图标：交给常驻的 IconExtract.exe 取 128px 带透明通道的图标，缓存成 png。
 * （Electron 的 createThumbnailFromPath 对 .lnk 会丢 alpha 变黑块；getFileIcon 最大 32px 会糊） */
const ICON_DIR = path.join(app.getPath('userData'), 'icons');
const THUMB_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.heic', '.mp4', '.mkv', '.mov', '.avi']);
const iconCache = new Map();      // 源路径 -> Promise<url>
const iconWaiters = new Map();    // 输出路径 -> resolve
let extractor = null;

function getExtractor() {
  if (extractor) return extractor;
  fs.mkdirSync(ICON_DIR, { recursive: true });
  extractor = spawn(path.join(ROOT, 'native', 'IconExtract.exe'), ['128'], { windowsHide: true });
  let buf = '';
  extractor.stdout.setEncoding('utf8');
  extractor.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const [st, out] = buf.slice(0, i).trim().split('\t');
      buf = buf.slice(i + 1);
      const r = iconWaiters.get(out);
      if (r) { iconWaiters.delete(out); r(st === 'ok'); }
    }
  });
  extractor.on('exit', () => { extractor = null; iconWaiters.forEach(r => r(false)); iconWaiters.clear(); });
  return extractor;
}

function iconFor(p) {
  if (iconCache.has(p)) return iconCache.get(p);
  const job = (async () => {
    // 虚拟项（回收站空/满图标会变）不走磁盘缓存，每次重取，url 加时间戳防浏览器缓存
    const virt = isVirtual(p);
    let st; if (!virt) { try { st = fs.statSync(p); } catch { return ''; } }
    const key = require('crypto').createHash('sha1').update('v3|' + (virt ? p : `${p}|${st.mtimeMs}|${st.size}`)).digest('hex');
    const out = path.join(ICON_DIR, key + '.png');
    const toUrl = () => 'file:///' + out.replace(/\\/g, '/') + (virt ? '?t=' + Date.now() : '');
    if (!virt && fs.existsSync(out)) return toUrl();
    const mode = THUMB_EXT.has(path.extname(p).toLowerCase()) ? 'thumb' : 'icon';
    const ok = await new Promise(res => {
      iconWaiters.set(out, res);
      getExtractor().stdin.write(`${p}\t${out}\t${mode}\n`);
    });
    if (ok) return toUrl();
    if (virt) return '';
    try { return (await app.getFileIcon(p, { size: 'large' })).toDataURL(); } catch { return ''; }
  })();
  iconCache.set(p, job);
  return job;
}

let watchTimer = null;
function watchDesktop() {
  for (const dir of DESKTOP_DIRS) {
    try {
      fs.watch(dir, () => {
        clearTimeout(watchTimer);
        watchTimer = setTimeout(() => { iconCache.clear(); send('desktop-changed'); }, 400);
      });
    } catch {}
  }
}

/* ================= 壁纸：直接用系统当前壁纸 ================= */
const WALLPAPER = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper');
let wallMtime = 0;
function wallpaperUrl() {
  try { wallMtime = fs.statSync(WALLPAPER).mtimeMs; } catch { return ''; }
  // TranscodedWallpaper 没有扩展名，加 mtime 防缓存
  return 'file:///' + WALLPAPER.replace(/\\/g, '/') + '?t=' + Math.round(wallMtime);
}
setInterval(() => {   // Bing 每日壁纸会换图，轮询 mtime
  try { if (fs.statSync(WALLPAPER).mtimeMs !== wallMtime) send('wallpaper', wallpaperUrl()); } catch {}
}, 15000);

/* 壁纸部件 / 定时换壁纸（代替 Bing 壁纸 App，原因见 wallpaper.js）。状态在 config.wp。
 * 开机 15 秒后看一次要不要换（等网络起来），之后每 5 分钟看一次；换上后马上推给渲染进程（不等上面的 mtime 轮询） */
const WP_DIR = path.join(app.getPath('userData'), 'wallpapers');
const wpm = require('./wallpaper');
let wpBusy = null, wpBooted = true;
const wpState = () => (config.wp = wpm.normalize(config.wp, config.bingWallpaper === false));
// Wallhaven 按物理像素筛「至少这么大」
const screenPx = () => { const d = screen.getPrimaryDisplay(); return { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) }; };
const fileUrl = f => 'file:///' + f.replace(/\\/g, '/');
function wpView() {
  const st = wpState();
  return {
    source: st.source, q: st.q, every: st.every, cur: st.cur, busy: !!wpBusy,
    sources: Object.entries(wpm.SOURCES).map(([k, v]) => [k, v.n]), everys: Object.entries(wpm.EVERY),
    items: st.items.map(it => ({ id: it.id, title: it.title, src: it.src, at: it.at, thumb: fileUrl(it.thumb), fav: st.fav.includes(it.id) })),
  };
}
// 所有换图动作串行：同一时间只跑一个，结果推给渲染进程
function wpRun(job, why) {
  if (wpBusy) return Promise.resolve({ error: '正在换壁纸，稍等' });
  const st = wpState();
  wpBusy = (async () => {
    await null;   // 先让外面把 wpBusy 赋上值，推出去的状态才是 busy=true
    send('wp', wpView());
    try {
      const it = await job(st);
      if (it) {
        config.wp = st; saveConfig();
        log('[wp]', why, it.id, it.title);
        setTimeout(() => send('wallpaper', wallpaperUrl()), 300);
      }
      return { ok: true };
    } catch (e) { log('[wp] 失败', why, e && e.message || e); return { error: String(e && e.message || e) }; }
  })();
  return wpBusy.finally(() => { wpBusy = null; send('wp', wpView()); });
}
function wpAuto() {
  const st = wpState();
  if (!wpm.due(st, wpBooted)) return;
  // 成功了才记时间 / 清开机标记；失败（开机时网络还没起来）5 分钟后再试
  wpRun(async s => { const it = await wpm.next(s, WP_DIR, screenPx(), true); s.last = Date.now(); wpBooted = false; config.wp = s; saveConfig(); return it; }, '定时');
}
ipcMain.handle('wp:get', () => wpView());
ipcMain.handle('wp:next', () => wpRun(s => wpm.next(s, WP_DIR, screenPx()), '换一张'));
ipcMain.handle('wp:apply', (_e, id) => wpRun(s => wpm.apply(s, id), '换回'));
ipcMain.handle('wp:fav', (_e, id) => {
  const st = wpState();
  st.fav = st.fav.includes(id) ? st.fav.filter(x => x !== id) : [...st.fav, id];
  saveConfig(); send('wp', wpView());
});
ipcMain.handle('wp:set', (_e, patch) => {
  const st = wpState();
  ['source', 'q', 'every'].forEach(k => { if (patch && typeof patch[k] === 'string') st[k] = patch[k]; });
  wpm.normalize(st); saveConfig(); send('wp', wpView());
});
ipcMain.handle('wp:open', (_e, id) => { const it = wpState().items.find(x => x.id === id); if (it && /^https?:/.test(it.page)) shell.openExternal(it.page); });

/* ================= 窗口 ================= */
let win = null, tray = null, quitting = false;
const send = (ch, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); };

function createWindow() {
  const d = screen.getPrimaryDisplay();
  const b = WINDOW_MODE ? { x: 80, y: 60, width: 1600, height: 900 } : d.bounds;
  win = new BrowserWindow({
    ...b,
    show: false, frame: WINDOW_MODE, skipTaskbar: !WINDOW_MODE, resizable: WINDOW_MODE,
    movable: WINDOW_MODE, minimizable: WINDOW_MODE, maximizable: WINDOW_MODE, fullscreenable: false,
    backgroundColor: '#000000', title: '桌面小家', icon: APP_ICON,
    thickFrame: WINDOW_MODE,   // 否则 Chromium 给无边框窗口预留缩放边，嵌入后四周少 7px
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // 调试：DESK_SHOT=xxx.png 时 N 秒后截图并退出（自动验证用）
  if (process.env.DESK_SHOT) {
    win.webContents.on('console-message', (_e, ...a) => console.log('[renderer]', a.map(String).join(' ')));
    setTimeout(async () => {
      if (process.env.DESK_EVAL) await win.webContents.executeJavaScript(process.env.DESK_EVAL).catch(e => console.log('[eval]', e));
      await new Promise(r => setTimeout(r, 400));
      fs.writeFileSync(process.env.DESK_SHOT, (await win.webContents.capturePage()).toPNG());
      quitting = true; app.quit();
    }, +(process.env.DESK_SHOT_DELAY || 6000));
  }

  // 渲染进程崩了 / 卡死了：自动重载，不然整个桌面点什么都没反应只能重启
  win.webContents.on('render-process-gone', (_e, d) => {
    log('[renderer] gone', d.reason, d.exitCode);
    if (!quitting && d.reason !== 'clean-exit') setTimeout(() => win && !win.isDestroyed() && win.reload(), 1000);
  });
  win.on('unresponsive', () => { log('[renderer] unresponsive，重载'); win.webContents.forcefullyCrashRenderer(); });   // 随后走上面的 gone → reload

  win.once('ready-to-show', () => {
    if (WINDOW_MODE) { win.show(); return; }
    placeOnDesktop();
    win.showInactive();
  });
  win.on('closed', () => {
    win = null;
    // explorer 重启时 Progman 会被销毁，连带我们这个子窗口。不是用户主动退出就重建
    if (!quitting) setTimeout(createWindow, 2000);
  });
}

function placeOnDesktop() {
  if (!win || WINDOW_MODE) return;
  const d = screen.getPrimaryDisplay();
  const phys = screen.dipToScreenRect(null, d.bounds);
  try {
    if (!require('./embed').embed(win.getNativeWindowHandle(), phys)) throw new Error('找不到桌面窗口');
  } catch (e) {
    // 嵌入失败就退化成普通的置底窗口（看门狗会接着重试嵌入）
    log('[embed] 失败', e && e.message || e);
    win.setBounds(d.bounds);
  }
}

/* 看门狗：开机时 explorer / Bing 壁纸这些比我们晚初始化的，会把系统图标层顶到我们上面（点什么都没反应），
 * 或者开机太早 Progman 还没建好、只能退化成普通窗口。每 2 秒查一次，被盖住就抬回来，没嵌进去就重嵌 */
let lastWatch = 'ok';
setInterval(() => {
  if (!win || win.isDestroyed() || WINDOW_MODE || !win.isVisible()) return;
  let r;
  try { r = require('./embed').check(win.getNativeWindowHandle()); } catch (e) { r = 'error ' + e.message; }
  if (r !== lastWatch) log('[watchdog]', r);   // 只记状态变化，持续异常不刷屏
  lastWatch = r;
  // 鼠标被系统图标层吞了：整套重嵌（重设子窗口样式 + SetParent + 放回最上层）
  if (r === 'lost' || r.startsWith('unhittable')) placeOnDesktop();
}, 2000);

// 诊断日志：从 vbs 启动没有控制台，出问题时看 userData\desk.log（超过 256KB 从头写）
const LOG_FILE = path.join(app.getPath('userData'), 'desk.log');
function log(...a) {
  console.error(...a);
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 256 * 1024) fs.unlinkSync(LOG_FILE);
    fs.appendFileSync(LOG_FILE, `${new Date().toLocaleString('zh-CN', { hour12: false })} ${a.map(String).join(' ')}\n`);
  } catch {}
}

/* ================= 托盘 ================= */
function trayIcon() {
  const ico = nativeImage.createFromPath(APP_ICON);
  if (!ico.isEmpty()) return ico;
  // 图标文件丢了的兜底：16x16 圆角方块，BGRA
  const s = 16, buf = Buffer.alloc(s * s * 4);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const corner = (x < 2 || x > 13) && (y < 2 || y > 13);
    const i = (y * s + x) * 4;
    if (!corner) { buf[i] = 255; buf[i + 1] = 162; buf[i + 2] = 122; buf[i + 3] = 255; }
  }
  return nativeImage.createFromBitmap(buf, { width: s, height: s });
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip('桌面小家');
  const build = () => Menu.buildFromTemplate([
    { label: '编辑桌面布局', click: () => send('edit', true) },
    { label: '刷新', click: () => { iconCache.clear(); win && win.reload(); } },
    { type: 'separator' },
    { label: '换一张壁纸', click: () => wpRun(s => wpm.next(s, WP_DIR, screenPx()), '托盘') },
    { label: '音乐沉浸模式', type: 'checkbox', checked: config.immersive !== false,
      click: m => { config.immersive = m.checked; saveConfig(); send('immersive', m.checked); } },
    { label: '开机自动启动', type: 'checkbox', checked: app.getLoginItemSettings(loginArgs()).openAtLogin,
      click: m => app.setLoginItemSettings({ ...loginArgs(), openAtLogin: m.checked }) },
    { label: '打开配置文件夹', click: () => shell.openPath(path.dirname(CONFIG_FILE)) },
    { type: 'separator' },
    { label: '退出（恢复系统桌面）', click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(build());
  tray.on('right-click', () => tray.setContextMenu(build()));
  tray.on('double-click', () => send('edit', true));
}
// 开发态 exe 是 DeskHome.exe（见 scripts/brand-dev-exe.js）。Electron 据此把
// app.isPackaged 判成 true，若因此省略参数，Run 里就只有 exe，开机进入欢迎页。
// process.defaultApp 才表示「把项目目录交给 electron 启动」。详见 login-item.js。
// login-item.js 会检查 exe 和项目目录都是绝对路径。
const { loginItemOptions } = require('./login-item');
const loginArgs = () => loginItemOptions({ defaultApp: process.defaultApp, execPath: process.execPath, appRoot: ROOT });
// 自愈：Run 项存在但缺项目目录参数时，开机会弹 Electron 欢迎页而不是桌面，这里每次启动自动补全
// 按 Windows 命令行规则拆成 [程序, ...参数]，去掉外层引号
function splitWinCmd(cmd) {
  return (String(cmd || '').match(/"[^"]*"|\S+/g) || []).map(s => s.replace(/^"|"$/g, ''));
}
const normWinPath = p => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
// 启动项指向本 exe、且参数里没有项目目录 ROOT 时，才需要补全（大小写、斜杠、结尾反斜杠、引号都忽略）
function loginItemNeedsHeal(cmd, exe, root) {
  const s = String(cmd || '').trim();
  let parts = splitWinCmd(s);
  if (!parts.length) return false;
  if (normWinPath(parts[0]) !== normWinPath(exe)) {
    // exe 没加引号而路径里有空格时，按空格拆会拆坏，改按「以本 exe 路径开头」判断
    const ns = s.replace(/\//g, '\\').toLowerCase(), ne = normWinPath(exe);
    if (!ns.startsWith(ne) || (ns.length > ne.length && !/\s/.test(ns[ne.length]))) return false;
    parts = [exe, ...splitWinCmd(s.slice(ne.length))];
  }
  return !parts.slice(1).some(a => normWinPath(a) === normWinPath(root));
}
function healLoginItem() {
  if ((app.isPackaged && !process.defaultApp) || process.platform !== 'win32') return;
  // 测试/调试窗口不写开机启动项：工作副本和主仓库共用 DeskHome.exe，测试进程一旦补全，会把真实启动项改成工作副本路径
  if (WINDOW_MODE || process.env.DESK_USERDATA || process.env.DESK_SHOT) return;
  // 再加一道：只有主仓库自己启动时才补全，工作副本目录一律不写
  if (normWinPath(ROOT) !== normWinPath('C:\\projects-grok\\Desktop Small Home')) return;
  try {
    // Electron 44 的 getLoginItemSettings().launchItems 实测一直是空数组，原来的判断永远不成立。
    // 改为直接读注册表 Run 项。值名是 AppUserModelID（electron.app.<exe 的 ProductName>，即 electron.app.桌面小家），
    // 不是 package.json 的 name，所以按名字读不到时，再试 electron.app.<app.getName()>。
    const sub = 'Software\\Microsoft\\Windows\\CurrentVersion\\Run';
    let name = 'electron.app.桌面小家';
    let cmd = regGetHKCU(sub, name);
    if (cmd == null) {
      name = 'electron.app.' + app.getName();
      cmd = regGetHKCU(sub, name);
    }
    if (cmd == null || !loginItemNeedsHeal(cmd, process.execPath, ROOT)) return;   // 不存在、不是本 exe、或已带目录：不动
    // 用户在任务管理器「启动应用」里禁用过（StartupApproved 首字节不是 02/00）就不写回，免得被重新启用
    const bin = regGetBinaryHKCU('Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run', name);
    if (bin && bin.length && bin[0] !== 0x02 && bin[0] !== 0x00) return;
    app.setLoginItemSettings({ ...loginArgs(), openAtLogin: true });
    log('healLoginItem', '已补全开机启动项的项目目录参数');
  } catch (e) { log('healLoginItem', e.message); }
}

/* ================= IPC ================= */
ipcMain.handle('config:get', () => config);
// 输入调试：userData 里放一个 debug-input 文件就打开，渲染进程把鼠标事件落到 desk.log（排查「点不动」用）
ipcMain.handle('debug:input', () => fs.existsSync(path.join(app.getPath('userData'), 'debug-input')));
ipcMain.handle('debug:log', (_e, s) => log('[input]', String(s).slice(0, 500)));
ipcMain.handle('config:set', (_e, patch) => {
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'storeBox')) {
    patch = { ...patch };
    delete patch.storeBox;   // 收纳状态只由主进程写，避免渲染进程回写把累计时长冲掉
  }
  Object.assign(config, patch); saveConfig();
});
ipcMain.handle('desktop:list', () => listDesktop());
ipcMain.handle('desktop:icon', (_e, p) => iconFor(p));
ipcMain.handle('desktop:open', (_e, p) => openItem(p));

/* ================= 打开文件夹：走用户设的默认文件管理器 =================
 * shell.openPath 开文件夹不查 HKCU\Software\Classes\Directory\shell\open\command，
 * 直接起资源管理器。装了第三方文件管理器（Nook）时，就成了先闪一个原生窗口、
 * 再被 Nook 的后台监听抓走替换。这里自己读那条命令直接执行，没设就照旧。 */
let regGetValueW = null;
try {
  regGetValueW = require('koffi').load('advapi32.dll').func(
    'long __stdcall RegGetValueW(intptr_t hkey, str16 sub, str16 val, uint32_t flags, _Out_ uint32_t *type, _Out_ uint8_t *data, _Inout_ uint32_t *cb)');
} catch {}
// 用 RegGetValueW 而不是 reg query：中文 Windows 下 reg.exe 输出 GBK，命令里的中文路径会读坏
function regGetHKCU(sub, name) {
  if (!regGetValueW) return null;
  const cb = [64 * 1024], buf = Buffer.alloc(cb[0]);
  // HKCU = (HKEY)0x80000001 符号扩展；RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ
  if (regGetValueW(-2147483647, sub, name, 0x2 | 0x4, [0], buf, cb) !== 0) return null;
  return buf.toString('utf16le', 0, Math.max(0, cb[0] - 2));
}
// 读 DWORD，没有这个值返回 null（RRF_RT_REG_DWORD = 0x10）
function regGetDwordHKCU(sub, name) {
  if (!regGetValueW) return null;
  const cb = [4], buf = Buffer.alloc(4);
  if (regGetValueW(-2147483647, sub, name, 0x10, [0], buf, cb) !== 0) return null;
  return buf.readUInt32LE(0);
}
// 读 REG_BINARY，没有这个值返回 null（RRF_RT_REG_BINARY = 0x08）
function regGetBinaryHKCU(sub, name) {
  if (!regGetValueW) return null;
  const cb = [256], buf = Buffer.alloc(cb[0]);
  if (regGetValueW(-2147483647, sub, name, 0x08, [0], buf, cb) !== 0) return null;
  return buf.subarray(0, cb[0]);
}
// 默认动词被改成 open 且 open\command 不是 explorer 本身，才算设了第三方文件管理器
function folderHandler(isDrive) {
  const base = `Software\\Classes\\${isDrive ? 'Drive' : 'Directory'}\\shell`;
  if ((regGetHKCU(base, null) || '').toLowerCase() !== 'open') return null;
  const cmd = regGetHKCU(`${base}\\open\\command`, null);
  if (!cmd || /(^|\\|")explorer(\.exe)?"?(\s|$)/i.test(cmd)) return null;
  const argv = cmd.match(/"[^"]*"|\S+/g).map(s => s.replace(/^"|"$/g, ''));
  return argv.length ? argv : null;
}
/* 没开注册表接管、只靠后台监听的 Nook：它在跑就把路径直接塞给它（单实例，
 * second-instance 会把路径转给已开的窗口）。在不在跑看 tasklist（userData 里的
 * lockfile 实测 Nook 开着时 existsSync 也是 false，不可靠）。
 * 只取进程的 ExecutablePath，不抄 CommandLine：开机自启那条命令曾经没给
 * "C:\projects-claude\File Manager" 加引号，按空格一拆就成了 "...\File"，
 * 拉起的 Nook 报 "Unable to find Electron app"；还会把 --hidden 一起抄过来。
 * 开发态的 exe 在 <app>\node_modules\electron\dist\ 下，app 目录由此倒推。 */
function nookRunning() {
  return new Promise(resolve => execFile('tasklist', ['/FI', 'IMAGENAME eq Nook.exe', '/NH'], { windowsHide: true },
    (err, out) => resolve(!err && /nook\.exe/i.test(String(out)))));
}
let nookArgv = null, nookQuery = null;
function queryNook() {
  if (nookQuery) return nookQuery;
  nookQuery = new Promise(resolve => {
    const ps = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
      "(Get-CimInstance Win32_Process -Filter \"Name='Nook.exe'\" | ? { $_.CommandLine -notmatch ' --type=' } | select -First 1).ExecutablePath";
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true });
    let out = '';
    p.stdout.on('data', d => out += d.toString('utf8'));
    p.on('error', () => resolve(null));
    p.on('close', () => {
      const exe = out.trim();
      if (exe && fs.existsSync(exe)) {
        const m = /^(.*)\\node_modules\\electron\\dist\\[^\\]+$/i.exec(exe);
        nookArgv = m ? [exe, m[1]] : [exe];
      }
      nookQuery = null;
      resolve(nookArgv);
    });
  });
  return nookQuery;
}
async function nookHandler() {
  if (!await nookRunning()) return null;
  if (nookArgv && fs.existsSync(nookArgv[0])) return nookArgv;
  return queryNook();
}
async function openFolder(dir) {
  const argv = folderHandler(/^[a-z]:\\?$/i.test(dir)) || await nookHandler();
  if (!argv) return shell.openPath(dir);
  const args = argv.slice(1).map(a => a.replace(/%[VvLl1]/g, dir));
  if (!argv.slice(1).some(a => /%[VvLl1]/.test(a))) args.push(dir);
  try {
    try { require('./embed').allowForeground(); } catch {}   // 让它的窗口能抢到前台
    spawn(argv[0], args, { detached: true, stdio: 'ignore' }).unref();
    return '';
  } catch { return shell.openPath(dir); }
}
function openItem(p) {
  markUsed(p);
  if (isVirtual(p)) {
    try { require('./embed').allowForeground(); } catch {}
    spawn('explorer.exe', [p], { detached: true, stdio: 'ignore' }).unref();
    return '';
  }
  let target = p;
  // 指向文件夹的快捷方式同样要转给文件管理器
  if (/\.lnk$/i.test(p)) { try { target = shell.readShortcutLink(p).target || p; } catch {} }
  try { if (fs.statSync(target).isDirectory()) return openFolder(target); } catch {}
  return shell.openPath(p);
}
// 系统原生右键菜单（自绘菜单里的「更多选项」）
const shellMenu = (...args) => {
  try { require('./embed').allowForeground(); } catch {}
  spawn(path.join(ROOT, 'native', 'ShellMenu.exe'), args, { detached: true, stdio: 'ignore' }).unref();
};
ipcMain.handle('desktop:menu', (_e, p) => shellMenu(p));   // 虚拟项也行：回收站的原生菜单里有「清空回收站」
// 清空回收站：等系统确认框结束，清了就让回收站图标重取（满 → 空）
ipcMain.handle('desktop:emptyBin', () => new Promise(res => {
  try { require('./embed').allowForeground(); } catch {}
  const c = spawn(path.join(ROOT, 'native', 'ShellMenu.exe'), ['--empty-bin'], { stdio: 'ignore' });
  c.on('error', () => res(false));
  c.on('exit', code => {
    if (code === 0) { iconCache.clear(); send('desktop-changed'); }
    res(code === 0);
  });
}));

/* ---- 自绘右键菜单的各项动作 ---- */
// 只接受桌面目录下的路径，渲染进程传别的路径一律拒绝
const onDesktop = p => typeof p === 'string' && DESKTOP_DIRS.some(d => path.dirname(p).toLowerCase() === d.toLowerCase());
function storeItems(p) {
  const sb = ensureStoreBox();
  const byPath = new Map(listDesktop().map(i => [i.path, i]));
  let n = 0;
  for (const x of storePathsOf(p)) {
    if (!onDesktop(x)) continue;
    const it = byPath.get(x);
    if (!it || it.virtual) continue;
    const arr = sb.stored[it.kind] || (sb.stored[it.kind] = []);
    if (!arr.includes(x)) { arr.push(x); n++; }
  }
  if (n) saveStoreNow();
  return n;
}
function restoreItems(p) {
  let n = 0;
  for (const x of storePathsOf(p)) {
    if (isVirtual(x) || !onDesktop(x)) continue;
    markUsed(x);
    n++;
  }
  return n;
}
ipcMain.handle('desktop:store', (_e, p) => storeItems(p));
ipcMain.handle('desktop:restore', (_e, p) => restoreItems(p));
ipcMain.handle('desktop:storeRemain', (_e, p) => remainFor(p));
const errText = e => (e && (e.code === 'EPERM' || e.code === 'EACCES')) ? '没有权限（公共桌面的图标要管理员权限）'
  : (e && e.code === 'EBUSY') ? '文件正被占用' : (e && e.message) || '操作失败';

// 桌面上的快捷方式带一个额外参数启动（右键「新建笔记」= 笔记收纳的 --new-note）：读出 .lnk 的目标和原有参数，再追加 arg
ipcMain.handle('desktop:launchWith', (_e, p, arg) => {
  if (!onDesktop(p) || !/^--[\w-]+$/.test(arg) || !/\.lnk$/i.test(p)) return false;
  try {
    const l = shell.readShortcutLink(p);
    const args = (l.args || '').match(/"[^"]*"|\S+/g) || [];
    spawn(l.target, [...args.map(a => a.replace(/^"|"$/g, '')), arg], { cwd: l.cwd || path.dirname(l.target), detached: true, stdio: 'ignore' }).unref();
    markUsed(p);
    return true;
  } catch (e) { log('[launchWith]', e.message); return false; }
});
ipcMain.handle('desktop:runas', (_e, p) => { if (onDesktop(p)) { markUsed(p); shellMenu('--verb', 'runas', p); } });
ipcMain.handle('desktop:props', (_e, p) => { if (onDesktop(p) || isVirtual(p)) shellMenu('--verb', 'properties', p); });
// p 可以是单个路径或路径数组（多选）
const asList = p => (Array.isArray(p) ? p : [p]).filter(onDesktop);
ipcMain.handle('desktop:copy', (_e, p) => { const l = asList(p); if (l.length) shellMenu('--copy', ...l); });
ipcMain.handle('desktop:copyPath', (_e, p) => clipboard.writeText((Array.isArray(p) ? p : [p]).join('\r\n')));

/* ---- 压缩 / 解压：用系统自带的 bsdtar（Win10 1803+ 自带，能读 zip/7z/rar/tar.*），装了 7-Zip 就优先用 7-Zip 解压 ---- */
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const SEVEN_ZIP = ['ProgramFiles', 'ProgramFiles(x86)'].map(k => process.env[k] && path.join(process.env[k], '7-Zip', '7z.exe'))
  .find(f => f && fs.existsSync(f));
const ARCHIVE_RE = /\.(zip|7z|rar|tar|tgz|tbz2?|txz|tzst|cab|iso|tar\.(gz|bz2|xz|zst))$/i;
// 「a.zip」已存在就用「a (2).zip」
function uniquePath(dir, base, ext = '') {
  let p = path.join(dir, base + ext);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}
function runTool(exe, args, cwd) {
  return new Promise(res => {
    let err = '';
    const c = spawn(exe, args, { cwd, windowsHide: true });
    c.stderr.on('data', d => { err += d; });
    c.on('error', e => res({ error: e.message }));
    c.on('close', code => res(code === 0 ? { ok: true } : { error: (err.trim().split(/\r?\n/).pop() || `退出码 ${code}`).replace(/^tar\.exe:\s*/, '') }));
  });
}
// 多个文件压缩到一起：都在同一个目录才行（公共桌面和个人桌面的混选时按第一个的目录算，另一边的跳过）
ipcMain.handle('desktop:zip', async (_e, p) => {
  const l = asList(p);
  if (!l.length) return { error: '路径不在桌面上' };
  const dir = path.dirname(l[0]);
  const names = l.filter(x => path.dirname(x) === dir).map(x => path.basename(x));
  const one = names.length === 1;
  const base = one ? (fs.statSync(l[0]).isDirectory() ? names[0] : path.parse(names[0]).name) : '新建压缩文件';
  const out = uniquePath(dir, base, '.zip');
  // hdrcharset=UTF-8：中文文件名在资源管理器 / 别的解压软件里不乱码
  const r = await runTool(TAR, ['-a', '-c', '--options', 'hdrcharset=UTF-8', '-f', out, '--', ...names], dir);
  if (r.error) { try { fs.unlinkSync(out); } catch {} return { error: '压缩失败：' + r.error }; }
  return { ok: true, path: out };
});
// here=true 解压到当前位置（不覆盖已有文件）；否则解压到以压缩包命名的新文件夹
ipcMain.handle('desktop:unzip', async (_e, p, here) => {
  if (!onDesktop(p)) return { error: '路径不在桌面上' };
  if (!ARCHIVE_RE.test(p)) return { error: '不是支持的压缩包' };
  const dir = path.dirname(p);
  const dest = here ? dir : uniquePath(dir, path.basename(p).replace(ARCHIVE_RE, ''));
  try { fs.mkdirSync(dest, { recursive: true }); } catch (e) { return { error: errText(e) }; }
  const r = SEVEN_ZIP
    ? await runTool(SEVEN_ZIP, ['x', p, '-o' + dest, here ? '-aos' : '-aoa', '-y'], dir)
    : await runTool(TAR, ['-x', ...(here ? ['-k'] : []), '-f', p, '-C', dest], dir);
  if (r.error && !here) { try { if (!fs.readdirSync(dest).length) fs.rmdirSync(dest); } catch {} }
  return r.error ? { error: '解压失败：' + r.error } : { ok: true, path: dest };
});
// 快捷方式 → 定位到它指向的目标；其它 → 在资源管理器里选中它本身
ipcMain.handle('desktop:reveal', (_e, p) => {
  if (!onDesktop(p)) return;
  if (path.extname(p).toLowerCase() === '.lnk') {
    try { const t = shell.readShortcutLink(p).target; if (t && fs.existsSync(t)) return shell.showItemInFolder(t); } catch {}
  }
  shell.showItemInFolder(p);
});
ipcMain.handle('desktop:trash', async (_e, p) => {
  if (!onDesktop(p)) return { error: '路径不在桌面上' };
  try { await shell.trashItem(p); return { ok: true }; } catch (e) { return { error: errText(e) }; }
});
// name 是用户输入的新名字；keepExt=true 时（软件图标隐藏了 .lnk 等扩展名）自动补回原扩展名
ipcMain.handle('desktop:rename', (_e, p, name, keepExt) => {
  if (!onDesktop(p)) return { error: '路径不在桌面上' };
  name = String(name || '').trim().replace(/[. ]+$/, '');
  if (!name) return { error: '名字不能为空' };
  if (/[\\/:*?"<>|]/.test(name)) return { error: '名字里不能有 \\ / : * ? " < > |' };
  if (keepExt) name += path.extname(p);
  const dest = path.join(path.dirname(p), name);
  if (dest === p) return { ok: true, path: p };
  // 只改大小写时 Windows 认为目标已存在，要放行
  if (dest.toLowerCase() !== p.toLowerCase() && fs.existsSync(dest)) return { error: '已有同名文件' };
  try { fs.renameSync(p, dest); remapStoreBoxPath(p, dest); return { ok: true, path: dest }; } catch (e) { return { error: errText(e) }; }
});
/* ---- 空白处右键「新建」：只建在个人桌面里 ----
 * Office 文件不能建 0 字节（打开会报损坏），所以按资源管理器的做法复制 HKCR\.ext\*\ShellNew 里登记的模板（装了 Office / WPS 才有） */
const NEW_TYPES = {
  folder: { base: '新建文件夹' },
  txt:  { base: '新建文本文档', ext: '.txt' },
  md:   { base: '新建 Markdown 文档', ext: '.md' },
  csv:  { base: '新建 CSV 文件', ext: '.csv', data: '﻿' },   // 带 BOM，Excel 打开中文不乱码
  docx: { base: '新建 Word 文档', ext: '.docx', tpl: true },
  xlsx: { base: '新建 Excel 工作表', ext: '.xlsx', tpl: true },
  pptx: { base: '新建 PowerPoint 演示文稿', ext: '.pptx', tpl: true },
};
function shellNewTemplate(ext) {
  return new Promise(res => {
    execFile('reg', ['query', 'HKCR\\' + ext, '/s', '/v', 'FileName'], { windowsHide: true, encoding: 'buffer' }, (err, out) => {
      if (err) return res(null);
      const m = String(out && out.toString('latin1')).match(/FileName\s+REG_(?:EXPAND_)?SZ\s+(.+)/);
      if (!m) return res(null);
      // reg 输出按系统代码页（GBK），路径里可能有中文：重新按 GBK 解码这一行
      const line = new TextDecoder('gbk').decode(Buffer.from(m[1].trim(), 'latin1'));
      const f = line.replace(/%([^%]+)%/g, (_, k) => process.env[k] || '');
      res(fs.existsSync(f) ? f : null);
    });
  });
}
ipcMain.handle('desktop:create', async (_e, type) => {
  const t = NEW_TYPES[type];
  if (!t) return { error: '不支持的类型' };
  const dir = DESKTOP_DIRS[0];
  try {
    const dest = uniquePath(dir, t.base, t.ext || '');
    if (!t.ext) fs.mkdirSync(dest);
    else if (t.tpl) {
      const tpl = await shellNewTemplate(t.ext);
      if (!tpl) return { error: `没找到 ${t.ext} 的新建模板（需要安装 Office / WPS）` };
      fs.copyFileSync(tpl, dest, fs.constants.COPYFILE_EXCL);
    } else fs.writeFileSync(dest, t.data || '', { flag: 'wx' });
    return { ok: true, path: dest };
  } catch (e) { return { error: errText(e) }; }
});
/* ---- 卸载：快捷方式 → 目标 exe → 在注册表「卸载」项里找对应软件 → 运行它的卸载程序 ----
 * 匹配优先级：安装目录包含目标 exe > 图标 / 卸载程序和目标同目录 > 软件名与快捷方式名互相包含；
 * 找不到（绿色软件、商店应用）就打开系统「已安装的应用」页，让用户在那里卸载 */
const UNINSTALL_PS = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
  "$k='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*';" +
  "@(Get-ItemProperty $k -ErrorAction SilentlyContinue | ? { $_.DisplayName -and $_.UninstallString -and -not $_.SystemComponent } | " +
  "select DisplayName,UninstallString,InstallLocation,DisplayIcon) | ConvertTo-Json -Compress";
function readUninstallEntries() {
  return new Promise(res => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', UNINSTALL_PS], { windowsHide: true, maxBuffer: 16 << 20 }, (err, out) => {
      try { const j = JSON.parse(String(out || '[]')); res(Array.isArray(j) ? j : [j]); } catch { res([]); }
    });
  });
}
const normP = s => String(s || '').replace(/^"|"$/g, '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const exeOf = s => { const m = String(s || '').trim().match(/^"([^"]+)"|^(\S+\.(?:exe|ico))/i); return normP(m && (m[1] || m[2])); };
function matchUninstall(entries, target, lnkName) {
  const t = normP(target), tDir = t.replace(/\\[^\\]*$/, '');
  const name = lnkName.toLowerCase();
  let best = null, bestScore = 0;
  for (const e of entries) {
    let s = 0;
    const loc = normP(e.InstallLocation);
    if (t && loc.length > 3 && (t + '\\').startsWith(loc + '\\')) s = Math.max(s, 100 + loc.length);
    const ic = exeOf(e.DisplayIcon), un = exeOf(e.UninstallString);
    if (t && ic && (ic === t || ic.replace(/\\[^\\]*$/, '') === tDir)) s = Math.max(s, 90);
    if (t && un && un.replace(/\\[^\\]*$/, '') === tDir) s = Math.max(s, 80);
    const dn = String(e.DisplayName).toLowerCase();
    if (name.length > 2 && (dn === name || dn.includes(name) || name.includes(dn))) s = Math.max(s, 50);
    if (s > bestScore) { best = e; bestScore = s; }
  }
  return best;
}
ipcMain.handle('desktop:uninstall', async (_e, p) => {
  if (!onDesktop(p)) return { error: '路径不在桌面上' };
  let target = p;
  if (/\.lnk$/i.test(p)) { try { target = shell.readShortcutLink(p).target || ''; } catch { target = ''; } }
  const hit = matchUninstall(await readUninstallEntries(), target, path.basename(p, path.extname(p)));
  try { require('./embed').allowForeground(); } catch {}
  if (!hit) { shell.openExternal('ms-settings:appsfeatures'); return { fallback: true }; }
  try {
    spawn(hit.UninstallString, { shell: true, detached: true, stdio: 'ignore', windowsHide: false }).unref();
    return { ok: true, name: hit.DisplayName };
  } catch (e) { return { error: '启动卸载程序失败：' + e.message }; }
});
ipcMain.handle('open-url', (_e, u) => { if (/^https?:\/\//.test(u)) shell.openExternal(u); });
ipcMain.handle('wallpaper', () => wallpaperUrl());
// 天气模块的玻璃效果要把壁纸当 WebGL 纹理用：file:// 图片会被判跨域，所以缩成 1536x864 的 JPEG data URL 给过去
ipcMain.handle('wallpaper:data', () => {
  try {
    const img = nativeImage.createFromBuffer(fs.readFileSync(WALLPAPER));
    if (img.isEmpty()) return null;
    return 'data:image/jpeg;base64,' + img.resize({ width: 1536, height: 864, quality: 'good' }).toJPEG(88).toString('base64');
  } catch { return null; }
});
// 壁纸缩成 96px 宽的灰度网格给渲染进程判断明暗（渲染进程读 file:// 图片会被 canvas 跨域污染，读不了像素）
ipcMain.handle('wallpaper:luma', () => {
  try {
    const img = nativeImage.createFromBuffer(fs.readFileSync(WALLPAPER));
    const { width: iw, height: ih } = img.getSize();
    if (!iw) return null;
    const w = 96, h = Math.max(1, Math.round(96 * ih / iw));
    const bmp = img.resize({ width: w, height: h, quality: 'good' }).toBitmap();   // BGRA
    const l = new Array(w * h);
    for (let i = 0; i < w * h; i++) l[i] = (0.0722 * bmp[i * 4] + 0.7152 * bmp[i * 4 + 1] + 0.2126 * bmp[i * 4 + 2]) / 255;
    return { iw, ih, w, h, l };
  } catch { return null; }
});
/* 天气白噪音：桌面「天气白噪音」文件夹，按天气分子文件夹放音频；子文件夹名 ↔ glassfx 的天气 kind */
const WXSND_DIR = path.join(app.getPath('desktop'), '天气白噪音');
const WXSND_KINDS = { sunny: '晴天', night: '晴夜', partly: '多云', cloudy: '阴天', fog: '雾', drizzle: '毛毛雨', rain: '下雨', thunder: '雷雨', snow: '下雪' };
ipcMain.handle('wxsound:list', () => {
  const r = {};
  for (const [k, zh] of Object.entries(WXSND_KINDS)) {
    try { r[k] = fs.readdirSync(path.join(WXSND_DIR, zh)).filter(f => /\.(mp3|ogg|wav|m4a|flac|opus)$/i.test(f)).sort(); } catch { r[k] = []; }
  }
  return { names: WXSND_KINDS, files: r };
});
// 只读该文件夹里的文件：name 必须是纯文件名
ipcMain.handle('wxsound:read', (_e, kind, name) => {
  if (!WXSND_KINDS[kind] || path.basename(name) !== name) return null;
  try { return fs.readFileSync(path.join(WXSND_DIR, WXSND_KINDS[kind], name)); } catch { return null; }
});
ipcMain.handle('wxsound:open', (_e, kind) => {
  const d = WXSND_KINDS[kind] ? path.join(WXSND_DIR, WXSND_KINDS[kind]) : WXSND_DIR;
  fs.mkdirSync(d, { recursive: true });
  return shell.openPath(d);
});
ipcMain.handle('weather', async () => data.weather(config.city || null));
// 多城市：loc 为 null = 自动定位，否则 {name,lat,lon}
ipcMain.handle('weather:get', (_e, loc) => data.weather(loc || null));
ipcMain.handle('weather:trend', (_e, loc) => data.weatherTrend(loc));
ipcMain.handle('weather:geocode', (_e, name) => data.geocode(name));
ipcMain.handle('weather:search', (_e, q) => data.searchCity(q));
// 输入框获得焦点时调用：嵌入桌面后键盘焦点要手动要过来，否则打不了字
ipcMain.handle('desktop:minimizeAll', () => { try { return require('./embed').minimizeAll(); } catch (e) { console.error('[minimizeAll]', e); return 0; } });
// 输入法候选框跟着光标走：渲染进程报来光标的客户区坐标（CSS 像素），换成物理像素交给 embed.setImePos
ipcMain.on('ime:caret', (_e, x, y, h) => {
  if (!win || win.isDestroyed() || WINDOW_MODE) return;
  const k = screen.getPrimaryDisplay().scaleFactor * win.webContents.getZoomFactor();
  try { require('./embed').setImePos(win.getNativeWindowHandle(), x * k, y * k, h * k); } catch (e) { log('[ime:caret]', e.message); }
});
ipcMain.handle('kb-focus', () => {
  if (!win || win.isDestroyed()) return null;
  let r = null;
  if (!WINDOW_MODE) { try { r = require('./embed').focusKeyboard(win.getNativeWindowHandle()); } catch (e) { r = { error: String(e) }; } }
  win.webContents.focus();
  // 只记异常：拿不到焦点、或输入法上下文被关着（恢复前 / 恢复后），方便下次「打不了中文」时对日志
  if (r && (r.error || !r.focused || !r.imeBefore || !r.imeAfter)) log('[kb-focus]', JSON.stringify(r));
  return r;
});
ipcMain.handle('weather:city', async (_e, name) => {
  config.city = name ? await data.geocode(name) : null;
  saveConfig();
  return data.weather(config.city);
});
ipcMain.handle('stock:quotes', (_e, items) => data.quotes(items || []));
ipcMain.handle('stock:search', (_e, q) => data.searchStock(q));
ipcMain.handle('stock:kline', (_e, item, tf, before) => data.kline(item, tf, before));
// 打开 Windows 天气应用，带上桌面上显示的那个城市的坐标
ipcMain.handle('weather:open', async (_e, lat, lon) => {
  try { await shell.openExternal(`msnweather://forecast?la=${lat}&lo=${lon}`); }
  catch { shell.openExternal('https://www.msn.cn/zh-cn/weather'); }
});
ipcMain.handle('news', (_e, cat, range) => newsData.news(cat, range));
ipcMain.handle('sports:lol', (_e, src) => sports.lol(src));
ipcMain.handle('sports:nba', (_e, src) => sports.nba(src));
ipcMain.handle('econ:quotes', (_e, items, oilLast) => data.econ(items || [], oilLast || {}));
ipcMain.handle('econ:kline', (_e, item, tf, before) => data.econKline(item, tf, before));
ipcMain.handle('econ:province', () => data.econProvince().catch(() => null));

/* 任务管理器模块：采集在 src/sysmon.js，模块挂上时开、卸下时关；自己这几个进程不进窗口列表、不给结束 */
const sysmon = require('./sysmon');
const ownPids = () => new Set([process.pid, ...app.getAppMetrics().map(m => m.pid)]);
ipcMain.handle('sys:watch', (_e, ms) => sysmon.watch(+ms || 0, r => send('sys', r), ownPids));
ipcMain.handle('sys:kill', (_e, pids) => sysmon.kill(pids, ownPids()));
ipcMain.handle('sys:focus', (_e, h) => sysmon.focusWindow(h));
ipcMain.handle('sys:close', (_e, h) => sysmon.closeWindow(h));
ipcMain.handle('sys:taskmgr', () => spawn('taskmgr.exe', [], { detached: true, stdio: 'ignore' }).unref());

/* ================= 音乐沉浸模式 =================
 * 主进程负责三件事：① 常驻一个 PowerShell 读系统媒体会话（谁在放、是音乐还是视频）；
 * ② 回答「桌面前面有没有别的窗口挡着」；③ 给渲染进程的 getDisplayMedia 提供系统声音回环（频谱用） */
let mediaProc = null, mediaState = { playing: false, type: 'unknown', title: '', artist: '', app: '' };
function startMediaWatch() {
  if (mediaProc) return;
  const script = path.join(ROOT, 'scripts', 'smtc-watch.ps1');
  mediaProc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true });
  let buf = '';
  mediaProc.stdout.on('data', d => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      try {
        const s = JSON.parse(line);
        if (s.playing !== mediaState.playing || s.type !== mediaState.type || s.title !== mediaState.title) { mediaState = s; send('media', s); }
      } catch {}
    }
  });
  mediaProc.on('exit', () => { mediaProc = null; setTimeout(startMediaWatch, 5000); });
}
app.on('will-quit', () => { if (mediaProc) { const p = mediaProc; mediaProc = null; p.kill(); } });
// 沉浸模式藏任务栏；崩溃 / 重载 / 退出时一律放回来，绝不能让任务栏丢在隐藏状态
const taskbar = hide => { try { require('./embed').setTaskbarHidden(hide); } catch (e) { log('[taskbar]', e.message); } };
ipcMain.handle('taskbar:hide', (_e, hide) => { if (!WINDOW_MODE) taskbar(!!hide); });
app.on('will-quit', () => taskbar(false));
ipcMain.handle('media:get', () => mediaState);
// 桌面前面没有任何可最小化的窗口 = 桌面是露出来的
ipcMain.handle('desktop:clear', () => { try { return require('./embed').minimizeAll(true).length === 0; } catch { return false; } });
function setupLoopbackAudio() {
  taskbar(false);   // 上次崩溃时可能还藏着
  win.webContents.on('did-start-loading', () => taskbar(false));
  win.webContents.on('render-process-gone', () => taskbar(false));
  const { desktopCapturer } = require('electron');
  win.webContents.session.setDisplayMediaRequestHandler((_req, cb) => {
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
      .then(src => cb({ video: src[0], audio: 'loopback' }), () => cb({}));
  });
}

/* ================= 外部推送模拟买入 =================
 * gupiao 投资方案页面的「更新桌面小家价格」按钮：往 userData\inbox\sksim.json 投一个
 * { group: '个人', items: { usFN: { p 买入价, a 金额, q 股数 }, ... } }。
 * 读到就把这几只在该分组里的模拟买入整条替换（每只一笔），存配置、通知渲染层重画股票模块，然后删掉文件。
 * 不让外部直接改 config.json：运行时配置在内存里，外部改了会被下一次 saveConfig 盖掉 */
const INBOX = path.join(app.getPath('userData'), 'inbox');
const SIM_PUSH = path.join(INBOX, 'sksim.json');
function applySimPush() {
  let j;
  try { j = JSON.parse(fs.readFileSync(SIM_PUSH, 'utf8')); } catch { return; }   // 还没写完 / 没有文件
  try { fs.unlinkSync(SIM_PUSH); } catch {}
  if (!j || !j.group || !j.items) return;
  const all = { ...(config.skSimG || {}) }, m = { ...(all[j.group] || {}) };
  let id = Date.now();
  for (const [c, v] of Object.entries(j.items)) {
    const p = +v.p, a = +v.a, q = +v.q;
    if (p > 0) m[c] = [{ id: id++, p, ...(a > 0 ? { a, q: q > 0 ? q : a / p } : {}) }];
  }
  all[j.group] = m;
  config.skSimG = all;
  saveConfig();
  send('sksim-push', all);
  log('[sksim-push]', j.group, Object.keys(j.items).join(','));
}
let inboxTimer = null;
function watchInbox() {
  try {
    fs.mkdirSync(INBOX, { recursive: true });
    // 告诉推送方「我是能收件的版本」：gupiao 那边据此区分「没在运行」和「在运行但是旧版本，要重启」
    fs.writeFileSync(path.join(INBOX, 'ready.json'), JSON.stringify({ pid: process.pid, at: Date.now() }));
    applySimPush();   // 没开的时候投进来的，启动时补上
    fs.watch(INBOX, (_ev, name) => {
      if (name && name !== 'sksim.json') return;   // 忽略 .tmp
      clearTimeout(inboxTimer);
      inboxTimer = setTimeout(applySimPush, 150);
    });
  } catch (e) { log('[inbox] 监听失败', e.message); }
}

/* ================= 启动 ================= */
app.whenReady().then(() => {
  healLoginItem();
  loadConfig();
  startUseClock();
  newsData.init(app.getPath('userData'));
  sports.init(app.getPath('userData'));
  createWindow();
  setupLoopbackAudio();
  startMediaWatch();
  createTray();
  require('./volume').init({ root: ROOT, log });   // 长按鼠标中键弹水瓶音量（全局，见 volume.js）
  watchDesktop();
  watchInbox();
  setTimeout(wpAuto, 15000);
  setInterval(wpAuto, 5 * 60 * 1000);
  nookRunning().then(on => on && queryNook());   // 预取，免得第一次点文件夹等 PowerShell
  screen.on('display-metrics-changed', () => setTimeout(placeOnDesktop, 300));
  screen.on('display-added', () => setTimeout(placeOnDesktop, 300));
  screen.on('display-removed', () => setTimeout(placeOnDesktop, 300));
});
/* 已经在跑（开机自启了）又双击「桌面小家」：当成「把桌面恢复正常」——退出编辑态、重新嵌一次。
 * 以前这里是进编辑态，模块里全部 pointer-events:none，表现成图标点不动、股票详情回不去 */
app.on('second-instance', () => {
  log('[second-instance] 已在运行，恢复正常状态');
  send('edit', false);
  if (win && !win.isDestroyed()) placeOnDesktop();
});
app.on('before-quit', () => { quitting = true; saveStoreNow(); });
app.on('will-quit', () => { if (extractor) extractor.kill(); require('./volume').dispose(); require('./sysmon').dispose(); });
app.on('window-all-closed', () => { if (quitting) app.quit(); });
