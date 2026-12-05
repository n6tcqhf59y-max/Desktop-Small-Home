/* global desk, mountClock */
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let config = {};
// 300ms 内多次调用合并成一次保存；键要累积，否则后一次调用会把前一次要存的键丢掉
let saveTimer = null;
const pendingKeys = new Set();
function saveSoon(keys) {
  keys.forEach(k => pendingKeys.add(k));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const patch = {};
    pendingKeys.forEach(k => patch[k] = config[k]);
    pendingKeys.clear();
    desk.setConfig(patch);
  }, 300);
}

/* ===================== 模块注册表 =====================
 * def：默认位置尺寸，单位是屏幕百分比（换分辨率不乱）
 * min：最小像素尺寸 */
const MODULES = {
  clock:   { name: '翻页时钟', emoji: '🕐', def: { x: 25, y: 22.22222222222222, w: 50, h: 33.998842592592595 }, min: [320, 140], mount: b => mountClock(b) },
  desktop: { name: '桌面图标', emoji: '🧩', def: { x: 17.1875, y: 59.25925925925925, w: 63.99963378906251, h: 33.998842592592595 }, min: [300, 200], mount: b => mountDesktop(b) },
  weather: { name: '天气',     emoji: '⛅', def: { x: 1.4990234375, y: 2.9991319444444446, w: 18.0322265625, h: 54.40827546296296 }, min: [300, 260], mount: b => mountWeather(b) },
  stocks:  { name: '股票',     emoji: '📈', def: { x: 82.8125, y: 1.8518518518518516, w: 15.6866455078125, h: 50 }, min: [300, 320], mount: b => mountStocks(b) },
  news:    { name: '新闻',     emoji: '📰', def: { x: 80.5, y: 43, w: 18, h: 50 }, min: [260, 220], mount: b => mountNews(b) },
  econ:    { name: '经济指标', emoji: '💹', def: { x: 38.28125, y: 3.7037037037037033, w: 22.65625, h: 20.37037037037037 }, min: [240, 200], mount: b => mountEcon(b) },
  sports:  { name: '赛事',     emoji: '🏆', def: { x: 20.3125, y: 1.8518518518518516, w: 14.0625, h: 59.25925925925925 }, min: [280, 260], mount: b => mountSports(b) },
  wallpaper: { name: '壁纸',   emoji: '🖼️', def: { x: 82.8125, y: 59.25925925925925, w: 15.4998779296875, h: 33.998842592592595 }, min: [240, 200], mount: b => mountWallpaper(b) },
  tags:    { name: '标签',     emoji: '🏷️', def: { x: 66.40625, y: 1.8518518518518516, w: 15.625, h: 59.25925925925925 }, min: [220, 160], mount: b => mountTags(b) },
  taskmgr: { name: '任务管理器', emoji: '🖥️', def: { x: 1.5625, y: 59.25925925925925, w: 14.84375, h: 35.18518518518518 }, min: [300, 380], mount: b => mountTaskmgr(b) },
};
// 默认出现在桌面上的模块及叠放顺序（「恢复默认布局」和首次启动用）。新闻不在当前默认里，可从添加面板再放上来。
const DEFAULT_LAYOUT_KEYS = ["clock","weather","desktop","stocks","econ","wallpaper","sports","tags","taskmgr"];
const DEFAULT_LAYOUT = () => Object.fromEntries(DEFAULT_LAYOUT_KEYS.map(k => [k, { ...MODULES[k].def }]));

/* ===================== 渲染模块 ===================== */
const deskEl = $('#desk');
const cleanups = {};

function drawAll() {
  Object.values(cleanups).forEach(f => f && f());
  deskEl.innerHTML = '';
  for (const [k, p] of Object.entries(config.layout)) {
    if (!MODULES[k]) continue;
    const el = document.createElement('div');
    el.className = `mod ${k}`;
    el.dataset.k = k;
    el.innerHTML = `<div class="body"></div>
      <div class="rm" title="从桌面移除">✕</div><div class="size"></div>
      ${['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(d => `<div class="h h-${d}" data-d="${d}"></div>`).join('')}`;
    place(el, p);
    deskEl.appendChild(el);
    cleanups[k] = MODULES[k].mount($('.body', el));
  }
  requestAnimationFrame(adaptText);
}
const place = (el, p) => Object.assign(el.style, { left: p.x + '%', top: p.y + '%', width: p.w + '%', height: p.h + '%' });

/* ===================== 图标模块 ===================== */
let desktopItems = null;
const iconUrls = new Map();
const iconViews = {};   // kind -> 重绘函数
const storeViews = {};  // kind -> { open, close, isOpen }
let pendingFocus = null; // 从收纳打开后翻到它所在页并选中

async function refreshDesktop() {
  desktopItems = await desk.listDesktop();
  const alive = new Set(desktopItems.map(i => i.path));
  [...sel].forEach(p => alive.has(p) || sel.delete(p));   // 被删 / 改名的文件不再算选中
  Object.values(iconViews).forEach(f => f());
}

/* ===================== 选中 =====================
 * Ctrl+单击 加选/减选，Shift+单击 连选，面板空白处拖动框选（按住 Ctrl 是追加），
 * Ctrl+A 全选当前面，Esc 取消，Delete 删到回收站，Enter 打开。不带修饰键单击仍然是直接打开。
 * 同一时间只在一个面（应用 / 桌面文件）里选 */
const sel = new Set();
let selKind = null, selAnchor = null;
const isSel = (kind, p) => selKind === kind && sel.has(p);
function selPaint() {
  document.querySelectorAll('.face .icon').forEach(el => el.classList.toggle('sel', isSel(el.closest('.face').dataset.k, el.dataset.path)));
}
function selSet(kind, paths, anchor = selAnchor) {
  sel.clear(); paths.forEach(p => sel.add(p));
  selKind = kind; selAnchor = anchor;
  selPaint();
}
function selClear() { if (!sel.size) return; sel.clear(); selAnchor = null; selPaint(); }
const selItems = () => (desktopItems || []).filter(i => isSel(i.kind, i.path));

// 关键规则：已有图标的顺序永远不变；新出现的追加到末尾；删掉的直接去掉，不影响其他图标的位置
function ordered(kind) {
  const items = (desktopItems || []).filter(i => i.kind === kind);
  const byPath = new Map(items.map(i => [i.path, i]));
  const old = (config.order && config.order[kind]) || [];
  const kept = old.filter(p => byPath.has(p));
  const fresh = items.filter(i => !old.includes(i.path))
    .sort((a, b) => (b.isDir - a.isDir) || a.name.localeCompare(b.name, 'zh-CN'))
    .map(i => i.path);
  const next = [...kept, ...fresh];
  if (next.join('|') !== old.join('|')) {
    config.order = { ...(config.order || {}), [kind]: next };
    saveSoon(['order']);
  }
  return next.map(p => byPath.get(p));
}

// 图标按格子分页显示（像手机桌面），不要滚动条：滚轮 / 点圆点翻页，拖图标到左右边缘自动翻页
const CELL_W = 92, CELL_H = 104;

const STORE_BOX_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 5.5h11v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/><path d="M2.5 5.5 4.1 2.8h7.8L13.5 5.5M6.2 8.5h3.6"/></svg>`;

function visibleItems(kind) { return ordered(kind).filter(i => !i.stored); }
function storedItems(kind) { return ordered(kind).filter(i => i.stored); }
// 把外面的新顺序写回完整顺序，收纳里的项仍留在原来的相对位置，放出来时不跑到末尾
function mergeVisibleOrder(full, visible) {
  const vis = new Set(visible);
  const q = visible.slice();
  const next = full.map(p => vis.has(p) ? q.shift() : p);
  return q.length ? next.concat(q) : next;
}

function formatRemain(ms) {
  if (ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts = [];
  if (d) parts.push(d + '天');
  if (d || h) parts.push(h + '小时');
  if (d || h || m) parts.push(m + '分');
  parts.push(sec + '秒');
  return '剩余：' + parts.join('');
}

let storeTipEl = null, storeTipTimer = null, storeTipIcon = null;
function ensureStoreTip() {
  if (storeTipEl) return storeTipEl;
  storeTipEl = document.createElement('div');
  storeTipEl.id = 'store-tip';
  document.body.appendChild(storeTipEl);
  return storeTipEl;
}
function placeStoreTip(icon) {
  const tip = ensureStoreTip();
  const r = icon.getBoundingClientRect();
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let left = r.left + r.width / 2 - tw / 2;
  let top = r.top - th - 8;
  if (top < 8) top = r.bottom + 8;
  left = Math.max(8, Math.min(left, innerWidth - tw - 8));
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}
async function refreshStoreTip() {
  const icon = storeTipIcon;
  if (!icon || !icon._it) return hideStoreTip();
  const r = await desk.storeRemain(icon._it.path);
  if (storeTipIcon !== icon) return;
  if (!r || typeof r.remainMs !== 'number') { hideStoreTip(); return; }
  const tip = ensureStoreTip();
  tip.textContent = formatRemain(r.remainMs);
  tip.classList.add('show');
  placeStoreTip(icon);
}
function showStoreTip(el) {
  if (storeTipIcon === el) return;
  hideStoreTip();
  storeTipIcon = el;
  refreshStoreTip();
  storeTipTimer = setInterval(refreshStoreTip, 1000);
}
function hideStoreTip() {
  clearInterval(storeTipTimer);
  storeTipTimer = null;
  storeTipIcon = null;
  if (storeTipEl) storeTipEl.classList.remove('show');
}

function mountIcons(body, kind) {
  body.innerHTML = `<div class="store-stage"><div class="store-cube">
      <div class="store-face store-out front">
        <div class="pager"><div class="track"></div></div>
        <div class="desk-foot"><div class="dots"></div><div class="store-box" title="收纳盒"></div></div>
      </div>
      <div class="store-face store-in store-view">
        <div class="store-head"><span class="back">返回</span><span class="title">${kind === 'apps' ? '应用收纳' : '文件收纳'}</span></div>
        <div class="pager store-pager"><div class="track"></div></div>
        <div class="dots store-dots"></div>
      </div>
    </div></div>`;
  const storeStage = $('.store-stage', body), storeCube = $('.store-cube', body);
  const storeOut = $('.store-out', body), storeIn = $('.store-in', body);
  const pager = $('.pager', storeOut), track = $('.track', pager), dots = $('.dots', $('.desk-foot', storeOut));
  const storeView = storeIn, storePager = $('.store-pager', storeIn);
  const storeTrack = $('.track', storePager), storeDots = $('.store-dots', storeIn);
  const boxEl = $('.store-box', storeOut);
  const setStoreHalf = () => storeStage.style.setProperty('--store-half', storeStage.clientHeight / 2 + 'px');
  const storeHalfRo = new ResizeObserver(setStoreHalf);
  storeHalfRo.observe(storeStage); setStoreHalf();
  let page = 0, pages = 1, per = 1, cols = 1, flipTimer = null;
  let storePage = 0, storePages = 1, storePer = 1, storeCols = 1;
  const storeOpen = () => body.classList.contains('store-open');

  const iconEl = it => {
    const el = document.createElement('div');
    el.className = 'icon';
    if (it.virtual || it.stored) el.title = it.name;
    el.dataset.path = it.path;
    el._it = it;
    if (isSel(kind, it.path)) el.classList.add('sel');
    const url = iconUrls.get(it.path);
    el.innerHTML = `${url ? `<img src="${url}" draggable="false">` : '<div class="ph"></div>'}<div class="name">${esc(it.name)}</div>`;
    if (!url) desk.icon(it.path).then(u => {
      if (!u) return;
      iconUrls.set(it.path, u);
      const ph = $('.ph', el);
      if (ph) ph.outerHTML = `<img src="${u}" draggable="false">`;
    });
    if (!it.virtual && !it.stored) {
      el.addEventListener('pointerenter', () => showStoreTip(el));
      el.addEventListener('pointerleave', hideStoreTip);
    }
    return el;
  };

  const go = (p, inStore = false) => {
    if (inStore) {
      storePage = Math.max(0, Math.min(storePages - 1, p));
      storeTrack.style.transform = `translateX(${-storePage * 100}%)`;
      storeDots.querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i === storePage));
    } else {
      page = Math.max(0, Math.min(pages - 1, p));
      track.style.transform = `translateX(${-page * 100}%)`;
      dots.querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i === page));
    }
  };

  const paintBox = () => {
    const n = storedItems(kind).length;
    boxEl.classList.toggle('empty', n === 0);
    boxEl.innerHTML = '<span class="lab">收纳</span>';
  };

  const fillPages = (list, trackEl, dotsEl, inStore, emptyText) => {
    hideStoreTip();
    const host = inStore ? storePager : pager;
    const W = host.clientWidth, H = host.clientHeight;
    const c = Math.max(1, Math.floor(W / CELL_W)), rows = Math.max(1, Math.floor(H / CELL_H));
    const ppp = c * rows;
    const nPages = Math.max(1, Math.ceil(list.length / ppp));
    if (inStore) { storeCols = c; storePer = ppp; storePages = nPages; }
    else { cols = c; per = ppp; pages = nPages; }
    trackEl.innerHTML = '';
    if (!list.length) trackEl.innerHTML = `<div class="empty">${emptyText}</div>`;
    for (let p = 0; p < nPages && list.length; p++) {
      const pg = document.createElement('div');
      pg.className = 'page';
      pg.style.gridTemplateColumns = `repeat(${c}, ${CELL_W}px)`;
      pg.style.gridAutoRows = `${CELL_H}px`;
      list.slice(p * ppp, (p + 1) * ppp).forEach(it => pg.appendChild(iconEl(it)));
      trackEl.appendChild(pg);
    }
    dotsEl.innerHTML = nPages > 1 ? Array.from({ length: nPages }, (_, i) => `<i data-p="${i}"></i>`).join('') : '';
    trackEl.style.transition = 'none';
    go(inStore ? storePage : page, inStore);
    requestAnimationFrame(() => trackEl.style.transition = '');
  };

  const drawStore = () => {
    if (!desktopItems) return;
    fillPages(storedItems(kind), storeTrack, storeDots, true, '收纳盒是空的');
    paintBox();
  };

  const draw = () => {
    if (!desktopItems) return;
    if (lift) { redrawLater = true; return; }      // 正拿着图标时不重建，松手后补一次
    if (renaming) { redrawAfterRename = true; return; }   // 正在改名时重建会把输入框冲掉，改完再补
    const list = visibleItems(kind);
    const storedN = storedItems(kind).length;
    const empty = storedN
      ? (kind === 'apps' ? '没有摆在外面的应用' : '没有摆在外面的文件')
      : (kind === 'apps' ? '桌面上没有软件快捷方式' : '桌面上没有文件或文件夹');
    fillPages(list, track, dots, false, empty);
    paintBox();
    if (pendingFocus) {
      const idx = list.findIndex(i => i.path === pendingFocus);
      if (idx >= 0) {
        go(Math.floor(idx / per));
        selSet(kind, [pendingFocus], pendingFocus);
        pendingFocus = null;
      }
    }
    if (storeOpen()) drawStore();
  };

  let storeFlatTimer = null;
  const flattenStore = () => storeStage.classList.add('flat');
  const unflattenStore = () => { storeCube.style.transition = 'none'; storeStage.classList.remove('flat'); void storeCube.offsetWidth; storeCube.style.transition = ''; };
  const flipStore = (on, anim = true) => {
    clearTimeout(storeFlatTimer);
    if (anim) unflattenStore();
    if (!anim) storeCube.style.transition = 'none';
    body.classList.toggle('store-open', on);
    storeCube.style.setProperty('--store-rot', on ? '90deg' : '0deg');
    storeOut.classList.toggle('front', !on);
    storeIn.classList.toggle('front', on);
    if (!anim) requestAnimationFrame(() => requestAnimationFrame(() => { storeCube.style.transition = ''; flattenStore(); }));
    else storeFlatTimer = setTimeout(() => { if (storeOpen() === on) flattenStore(); }, 900);
  };
  flattenStore();
  const openStore = () => {
    if (storeOpen()) return;
    selClear();
    drawStore();
    flipStore(true);
  };
  const closeStore = () => {
    if (!storeOpen()) return;
    selClear();
    flipStore(false);
  };

  const bindClicks = (trackEl, inStore) => {
    trackEl.addEventListener('click', e => {
      const ic = e.target.closest('.icon');
      if (!ic || e.target.closest('.rename') || swallow) return;
      const p = ic.dataset.path;
      const listFn = inStore ? storedItems : visibleItems;
      if (e.ctrlKey) {
        const next = new Set(selKind === kind ? sel : []);
        next.has(p) ? next.delete(p) : next.add(p);
        return selSet(kind, next, p);
      }
      if (e.shiftKey) {
        const list = listFn(kind).map(i => i.path);
        const a = selKind === kind && selAnchor ? list.indexOf(selAnchor) : -1, b = list.indexOf(p);
        if (a < 0) return selSet(kind, [p], p);
        return selSet(kind, list.slice(Math.min(a, b), Math.max(a, b) + 1));
      }
      selClear();
      launchIcon(ic);
    });
    trackEl.addEventListener('contextmenu', e => {
      const ic = e.target.closest('.icon');
      if (!ic || e.target.closest('.rename')) return;
      e.preventDefault();
      if (!isSel(kind, ic.dataset.path)) selSet(kind, [ic.dataset.path], ic.dataset.path);
      if (e.shiftKey) desk.menu(ic.dataset.path);
      else openIconMenu(e.clientX, e.clientY, ic);
    });
  };
  bindClicks(track, false);
  bindClicks(storeTrack, true);

  // 桌面文件面的空白处右键：新建文件夹 / 常用文件；建好后翻到它所在页、选中并直接进入改名
  const createHere = async type => {
    const r = await desk.create(type);
    if (r.error) return toast(r.error, true);
    await refreshDesktop();
    selSet(kind, [r.path], r.path);
    const ic = [...track.querySelectorAll('.icon')].find(el => el.dataset.path === r.path);
    if (!ic) return;
    go([...track.children].indexOf(ic.closest('.page')));
    setTimeout(() => ic.isConnected && startRename(ic), 260);   // 等翻页动画结束再进改名
  };
  if (kind === 'files') body.addEventListener('contextmenu', e => {
    if (storeOpen() || e.target.closest('.icon,.dots i,.rename,.store-box,.store-view') || document.body.classList.contains('edit')) return;
    e.preventDefault();
    selClear();
    openListMenu(e.clientX, e.clientY, body, NEW_MENU.map(m => m === '-' ? m : { label: m[1], icon: m[2], run: () => createHere(m[0]) }));
  });

  boxEl.addEventListener('click', e => { e.stopPropagation(); openStore(); });
  $('.back', storeView).addEventListener('click', e => { e.stopPropagation(); closeStore(); });

  // 空白处拖框选
  body.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('.icon,.dots i,.store-box,.store-head') || document.body.classList.contains('edit')) return;
    const hostPager = storeOpen() ? storePager : pager;
    const hostTrack = storeOpen() ? storeTrack : track;
    const base = e.ctrlKey && selKind === kind ? new Set(sel) : new Set();
    const sx = e.clientX, sy = e.clientY;
    let box = null;
    body.setPointerCapture(e.pointerId);
    const move = ev => {
      if (!box) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        box = document.createElement('div'); box.className = 'marquee'; document.body.appendChild(box);
      }
      const L = Math.min(sx, ev.clientX), T = Math.min(sy, ev.clientY), R = Math.max(sx, ev.clientX), B = Math.max(sy, ev.clientY);
      Object.assign(box.style, { left: L + 'px', top: T + 'px', width: R - L + 'px', height: B - T + 'px' });
      const pr = hostPager.getBoundingClientRect(), next = new Set(base);
      hostTrack.querySelectorAll('.icon').forEach(el => {
        const r = el.getBoundingClientRect();
        if (r.right < pr.left || r.left > pr.right) return;          // 别的页上的不算
        if (r.left < R && r.right > L && r.top < B && r.bottom > T) next.add(el.dataset.path);
      });
      selSet(kind, next);
    };
    const up = () => {
      body.removeEventListener('pointermove', move); body.removeEventListener('pointerup', up); body.removeEventListener('pointercancel', up);
      if (box) box.remove(); else if (!e.ctrlKey) selClear();      // 点空白 = 取消选择
    };
    body.addEventListener('pointermove', move); body.addEventListener('pointerup', up); body.addEventListener('pointercancel', up);
  });

  // 翻页
  const bindPager = (pg, getPages, inStore) => {
    let wheelLock = 0;
    pg.addEventListener('wheel', e => {
      if (getPages() < 2 || Date.now() < wheelLock) return;
      const d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (Math.abs(d) < 8) return;
      wheelLock = Date.now() + 450;
      go((inStore ? storePage : page) + (d > 0 ? 1 : -1), inStore);
    }, { passive: true });
  };
  bindPager(pager, () => pages, false);
  bindPager(storePager, () => storePages, true);
  dots.addEventListener('click', e => { if (e.target.dataset.p) go(+e.target.dataset.p); });
  storeDots.addEventListener('click', e => { if (e.target.dataset.p) go(+e.target.dataset.p, true); });

  /* 长按拿起排序（像手机桌面）：按住 400ms 不动 → 图标浮起跟着鼠标走，经过的位置其它图标实时让位，
   * 拖到左右边缘停一下翻页，松手落位并保存。按住期间移动超过 6px 视为没长按，松手照常是单击打开 */
  const HOLD = 400;
  let hold = null, lift = null, swallow = false, redrawLater = false;
  const cancelHold = () => { if (hold) { clearTimeout(hold.t); hold = null; } };

  track.addEventListener('pointerdown', e => {
    const ic = e.target.closest('.icon');
    if (!ic || e.button !== 0 || e.ctrlKey || e.shiftKey || e.target.closest('.rename') || lift || storeOpen()) return;
    cancelHold();
    hold = { ic, id: e.pointerId, x: e.clientX, y: e.clientY, t: setTimeout(() => { const h = hold; hold = null; startLift(h, e); }, HOLD) };
  });

  const startLift = (h, e0) => {
    const { ic } = h;
    if (!ic.isConnected || !config.order || !config.order[kind]) return;
    closeMenu();
    const r = ic.getBoundingClientRect();
    const ghost = ic.cloneNode(true);
    ghost.classList.remove('sel', 'launch', 'ctx-on');
    ghost.classList.add('ghost');
    Object.assign(ghost.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    document.body.appendChild(ghost);
    ic.classList.add('lifted');
    body.classList.add('arranging');
    lift = { ic, path: ic.dataset.path, ghost, dx: h.x - r.left, dy: h.y - r.top,
      order: visibleItems(kind).map(i => i.path), full: [...config.order[kind]], x: h.x, y: h.y };
    try { track.setPointerCapture(h.id); } catch {}
    addEventListener('pointerup', drop, true);
    addEventListener('pointercancel', drop, true);
  };

  // 鼠标位置 → 在整体顺序里的下标。按当前页的网格几何算（页内图标居中排布），不靠命中测试，图标缝隙里也稳定
  const slotAt = (x, y) => {
    const pr = pager.getBoundingClientRect();
    if (x < pr.left || x > pr.right || y < pr.top || y > pr.bottom) return -1;
    const n = Math.min(per, lift.order.length - page * per);
    if (n <= 0) return lift.order.length - 1;      // 拖到了最后面的空页（不会出现，兜底）
    const usedRows = Math.ceil(n / cols);
    const gx = pr.left + (pr.width - cols * CELL_W) / 2, gy = pr.top + (pr.height - usedRows * CELL_H) / 2;
    const c = clamp(Math.floor((x - gx) / CELL_W), 0, cols - 1), rw = clamp(Math.floor((y - gy) / CELL_H), 0, usedRows - 1);
    return page * per + Math.min(rw * cols + c, n - 1);
  };

  // 改顺序后把图标按新顺序重新塞进各页，再用 FLIP 让它们从旧位置滑到新位置
  const moveTo = idx => {
    const o = lift.order, from = o.indexOf(lift.path);
    if (idx < 0 || idx === from) return;
    const all = [...track.querySelectorAll('.icon')];
    const before = new Map(all.map(el => [el, el.getBoundingClientRect()]));
    o.splice(from, 1); o.splice(idx, 0, lift.path);
    const byPath = new Map(all.map(el => [el.dataset.path, el]));
    [...track.querySelectorAll('.page')].forEach((pg, p) => o.slice(p * per, (p + 1) * per).forEach(k => byPath.has(k) && pg.appendChild(byPath.get(k))));
    all.forEach(el => { el.style.transition = 'none'; el.style.transform = ''; });
    const pw = pager.clientWidth;
    all.forEach(el => {
      const a = before.get(el), b = el.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      if ((dx || dy) && Math.abs(dx) < pw * 0.8) el.style.transform = `translate(${dx}px,${dy}px)`;   // 跨页的直接出现，不横穿整个面板
    });
    void track.offsetWidth;
    all.forEach(el => { el.style.transition = ''; el.style.transform = ''; });
  };

  const onMove = e => {
    if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 6) cancelHold();
    if (!lift) return;
    lift.x = e.clientX; lift.y = e.clientY;
    lift.ghost.style.left = e.clientX - lift.dx + 'px';
    lift.ghost.style.top = e.clientY - lift.dy + 'px';
    const r = pager.getBoundingClientRect();
    const edge = e.clientY < r.top || e.clientY > r.bottom ? 0 : e.clientX < r.left + 36 ? -1 : e.clientX > r.right - 36 ? 1 : 0;
    if (edge && !flipTimer) flipTimer = setTimeout(() => {
      flipTimer = null;
      if (!lift) return;
      const before = page;
      go(page + edge);
      if (page !== before) setTimeout(() => lift && moveTo(slotAt(lift.x, lift.y)), 430);   // 翻过去后按新页重新落位
    }, 550);
    if (!edge) { clearTimeout(flipTimer); flipTimer = null; }
    if (!edge) moveTo(slotAt(e.clientX, e.clientY));
  };
  addEventListener('pointermove', onMove);

  const drop = () => {
    removeEventListener('pointerup', drop, true);
    removeEventListener('pointercancel', drop, true);
    clearTimeout(flipTimer); flipTimer = null;
    if (!lift) return;
    const { ic, ghost, order, full } = lift;
    lift = null;
    // 这一下松手会紧跟一个 click，别让它把图标打开
    swallow = true; setTimeout(() => { swallow = false; });
    config.order = { ...config.order, [kind]: mergeVisibleOrder(full, order) };
    desk.setConfig({ order: config.order });
    // 副本飞回空位再消失
    const r = ic.getBoundingClientRect();
    ghost.classList.add('drop');
    Object.assign(ghost.style, { left: r.left + 'px', top: r.top + 'px' });
    setTimeout(() => {
      ghost.remove(); ic.classList.remove('lifted');
      body.classList.remove('arranging');
      if (redrawLater) { redrawLater = false; draw(); }
    }, 230);
  };
  addEventListener('pointerup', cancelHold);
  addEventListener('blur', () => { cancelHold(); drop(); });

  // 模块尺寸变了，重新算每页能放几个
  let lastSize = '';
  const ro = new ResizeObserver(() => {
    const host = storeOpen() ? storePager : pager;
    const s = `${host.clientWidth}x${host.clientHeight}x${storeOpen()}`;
    if (s !== lastSize) { lastSize = s; draw(); }
  });
  ro.observe(pager);
  ro.observe(storePager);

  iconViews[kind] = draw;
  storeViews[kind] = { open: openStore, close: closeStore, isOpen: storeOpen };
  draw();
  return () => { ro.disconnect(); storeHalfRo.disconnect(); delete iconViews[kind]; delete storeViews[kind]; removeEventListener('pointermove', onMove); removeEventListener('pointerup', cancelHold); cancelHold(); drop(); };
}

function launchIcon(ic) {
  ic.classList.remove('launch'); void ic.offsetWidth; ic.classList.add('launch');
  openPaths([ic.dataset.path]);
}

function comeOut(it) {
  if (!it || !it.stored) return;
  if (storeViews[it.kind]) storeViews[it.kind].close();
  pendingFocus = it.path;
  refreshDesktop();
}

function openPaths(ps) {
  const stored = (desktopItems || []).filter(i => ps.includes(i.path) && i.stored);
  ps.forEach(p => desk.open(p));
  if (!stored.length) return;
  stored.forEach(it => storeViews[it.kind] && storeViews[it.kind].close());
  pendingFocus = stored.length === 1 ? stored[0].path : null;
  refreshDesktop();
}

async function storeIcons(items) {
  const ps = items.filter(i => i && !i.virtual).map(i => i.path);
  if (!ps.length) return;
  await desk.store(ps);
  ps.forEach(p => sel.delete(p));
  selPaint();
  toast(ps.length > 1 ? `${ps.length} 项已收进收纳盒` : '已收进收纳盒');
  refreshDesktop();
}

async function restoreIcons(items) {
  const ps = items.filter(i => i && !i.virtual).map(i => i.path);
  if (!ps.length) return;
  await desk.restore(ps);
  toast(ps.length > 1 ? `${ps.length} 项已放回桌面` : '已放回桌面');
  refreshDesktop();
}

/* ===================== 自绘右键菜单（替代系统菜单，风格跟面板一致） =====================
 * 加菜单项：在 iconMenuItems 里加一条 { label, icon, run }，图标在 MENU_ICONS 里加一个 svg */
const svg = d => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
// 彩色文件徽标：圆角底色 + 白色字母（「新建」菜单里区分文件类型用）
const badge = (color, ch) => `<svg viewBox="0 0 16 16" stroke="none"><rect x="2" y="1.5" width="12" height="13" rx="2.4" fill="${color}"/><text x="8" y="11.6" text-anchor="middle" font-size="8.5" font-weight="700" font-family="Segoe UI,Arial,sans-serif" fill="#fff">${ch}</text></svg>`;
const MENU_ICONS = {
  open:   svg('<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/>'),
  shield: svg('<path d="M8 1.8 13 3.6v4c0 3-2.2 5.3-5 6.6-2.8-1.3-5-3.6-5-6.6v-4z"/><path d="m5.8 8 1.6 1.6L10.4 6.5"/>'),
  folder: svg('<path d="M1.8 4.2a1 1 0 0 1 1-1h3.4l1.5 1.6h5.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z"/>'),
  newFolder: `<svg viewBox="0 0 16 16" stroke="none"><path d="M1.5 4a1.2 1.2 0 0 1 1.2-1.2h3.3l1.5 1.6h5.8A1.2 1.2 0 0 1 14.5 5.6v6.7a1.2 1.2 0 0 1-1.2 1.2H2.7a1.2 1.2 0 0 1-1.2-1.2z" fill="#f4c542"/><path d="M1.5 6.6h13v5.7a1.2 1.2 0 0 1-1.2 1.2H2.7a1.2 1.2 0 0 1-1.2-1.2z" fill="#ffd866"/></svg>`,
  fTxt:  badge('#8a94a6', 'T'), fMd: badge('#6b7cff', 'M'), fCsv: badge('#2fa66a', 'C'),
  fDocx: badge('#2b6fd6', 'W'), fXlsx: badge('#1f8f4e', 'X'), fPptx: badge('#e0622d', 'P'),
  uninstall: svg('<path d="M3.5 2.5h6l3 3v8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/><path d="M5.6 8.4h4.8"/>'),
  file:   svg('<path d="M3.5 2h6l3 3v8.5a.5.5 0 0 1-.5.5h-8.5a.5.5 0 0 1-.5-.5v-11a.5.5 0 0 1 .5-.5z"/><path d="M9.5 2v3h3"/>'),
  copy:   svg('<rect x="5.2" y="5.2" width="8.3" height="8.3" rx="1.4"/><path d="M10.8 5.2V3.5a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1v6.3a1 1 0 0 0 1 1h1.7"/>'),
  link:   svg('<path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.8.8M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.8-.8"/>'),
  zip:    svg('<path d="M3.5 2.5h6l3 3v8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/><path d="M7 2.5v1.2M7 5v1.2M7 7.5v1.2"/><rect x="5.8" y="9.6" width="2.4" height="2.4" rx=".5"/>'),
  unzip:  svg('<path d="M3.5 2.5h6l3 3v8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/><path d="M8 6.5v5M5.8 9.4 8 11.6l2.2-2.2"/>'),
  clear:  svg('<rect x="2.5" y="2.5" width="11" height="11" rx="2" stroke-dasharray="2 2"/><path d="m6 6 4 4M10 6l-4 4"/>'),
  rename: svg('<path d="M10.6 2.6a1.6 1.6 0 0 1 2.3 2.3L5.6 12.2l-3 .7.7-3z"/><path d="M9.4 3.8l2.3 2.3"/>'),
  trash:  svg('<path d="M2.5 4.2h11M6.2 4.2V2.8a.8.8 0 0 1 .8-.8h2a.8.8 0 0 1 .8.8v1.4M3.8 4.2l.6 8.6a1 1 0 0 0 1 .9h5.2a1 1 0 0 0 1-.9l.6-8.6M6.6 7v4M9.4 7v4"/>'),
  info:   svg('<circle cx="8" cy="8" r="6"/><path d="M8 7.2v4M8 4.9v.1"/>'),
  more:   svg('<circle cx="3.6" cy="8" r=".6" fill="currentColor"/><circle cx="8" cy="8" r=".6" fill="currentColor"/><circle cx="12.4" cy="8" r=".6" fill="currentColor"/>'),
  check:  svg('<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="m5.2 8.2 2 2 3.8-4.2"/>'),
  note:   svg('<path d="M4 2h5.2L12.5 5.3V13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM9 2v3.5h3.5M5.2 8.2h5.1M5.2 10.6h3.4"/>'),
  uncheck: svg('<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.5 8h5"/>'),
  box:    svg('<path d="M2.5 5.5h11v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/><path d="M2.5 5.5 4.1 2.8h7.8L13.5 5.5M6.2 8.5h3.6"/>'),
  unbox:  svg('<path d="M2.5 6.8h11v6.2a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/><path d="M2.5 6.8 4.1 4.1h7.8L13.5 6.8M8 1.8v6.2M5.8 5.8 8 3.6l2.2 2.2"/>'),
};

// 空白处右键的「新建」菜单：[类型, 文字, 图标]，类型对应 main.js 的 NEW_TYPES
const NEW_MENU = [
  ['folder', '新建文件夹', 'newFolder'], '-',
  ['txt', '文本文档 (.txt)', 'fTxt'], ['md', 'Markdown 文档 (.md)', 'fMd'], ['csv', 'CSV 文件 (.csv)', 'fCsv'], '-',
  ['docx', 'Word 文档 (.docx)', 'fDocx'], ['xlsx', 'Excel 工作表 (.xlsx)', 'fXlsx'], ['pptx', 'PowerPoint 演示文稿 (.pptx)', 'fPptx'],
];
const RUNNABLE = /\.(lnk|exe|bat|cmd|msc|appref-ms)$/i;
const ARCHIVE = /\.(zip|7z|rar|tar|tgz|tbz2?|txz|tzst|cab|iso|tar\.(gz|bz2|xz|zst))$/i;   // 跟 main.js 的 ARCHIVE_RE 保持一致

// 压缩 / 解压可能要好几秒，先提示再等结果；做完把新文件选中，一眼能找到
async function zipItems(paths) {
  toast('正在压缩…');
  const r = await desk.zip(paths);
  if (r.error) return toast(r.error, true);
  toast('已压缩为 ' + r.path.split('\\').pop());
  selSet('files', [r.path], r.path);
}
async function unzipItem(p, here) {
  toast('正在解压…');
  const r = await desk.unzip(p, here);
  if (r.error) return toast(r.error, true);
  toast(here ? '已解压到桌面' : '已解压到「' + r.path.split('\\').pop() + '」');
  if (!here) selSet('files', [r.path], r.path);
}
// 找卸载程序要查一遍注册表，要一两秒：先提示再等结果
async function uninstallApp(p) {
  toast('正在查找卸载程序…');
  const r = await desk.uninstall(p);
  if (r.error) return toast(r.error, true);
  toast(r.fallback ? '没找到专属卸载程序，已打开「已安装的应用」' : `已打开「${r.name}」的卸载程序`);
}
async function trashItems(paths) {
  paths = paths.filter(p => !p.startsWith('::'));   // 此电脑 / 回收站删不了，混在多选里就跳过
  if (!paths.length) return;
  const rs = await Promise.all(paths.map(p => desk.trash(p)));
  const bad = rs.filter(r => r.error);
  if (!bad.length) return toast(paths.length > 1 ? `${paths.length} 项已移到回收站` : '已移到回收站');
  toast((paths.length > 1 ? `${bad.length} 项没删掉：` : '') + bad[0].error, true);
}

// 多选时的菜单：只放能批量做的事
function multiMenuItems(items) {
  const ps = items.map(i => i.path);
  if (items.some(i => i.virtual)) return [   // 混了此电脑 / 回收站：只能批量打开
    { label: `打开这 ${ps.length} 项`, icon: 'open', bold: true, run: () => openPaths(ps) },
    '-',
    { label: '取消选择', icon: 'clear', hint: 'Esc', run: selClear },
  ];
  const stored = items.filter(i => i.stored), loose = items.filter(i => !i.stored);
  return [
    { label: `打开这 ${ps.length} 项`, icon: 'open', bold: true, run: () => openPaths(ps) },
    loose.length && { label: loose.length > 1 ? `收进收纳盒（${loose.length} 项）` : '收进收纳盒', icon: 'box', run: () => storeIcons(loose) },
    stored.length && { label: stored.length > 1 ? `放出来（${stored.length} 项）` : '放出来', icon: 'unbox', run: () => restoreIcons(stored) },
    items.every(i => i.kind === 'files') && { label: '压缩为 ZIP', icon: 'zip', run: () => zipItems(ps) },
    '-',
    { label: '复制', icon: 'copy', run: () => { desk.copyFile(ps); toast('已复制，可在资源管理器里粘贴'); } },
    { label: '复制路径', icon: 'link', run: () => { desk.copyPath(ps); toast(`${ps.length} 个路径已复制`); } },
    { label: '删除', icon: 'trash', danger: true, run: () => trashItems(ps) },
    '-',
    { label: '取消选择', icon: 'clear', hint: 'Esc', run: selClear },
  ].filter(Boolean);
}

const RECYCLE_BIN = '::{645FF040-5081-101B-9F08-00AA002F954E}';
function iconMenuItems(ic) {
  const it = ic._it, p = it.path, isLnk = /\.lnk$/i.test(p);
  const isNotes = isLnk && /笔记收纳/.test(p.split('\\').pop());   // 笔记收纳的快捷方式：右键多一项「新建笔记」
  // 此电脑 / 回收站：不是文件，复制、改名、删除都没意义；原生菜单里有「清空回收站」「管理」等
  if (it.virtual) return [
    { label: '打开', icon: 'open', bold: true, run: () => launchIcon(ic) },
    p === RECYCLE_BIN && { label: '清空回收站', icon: 'trash', danger: true, run: () => desk.emptyBin().then(ok => ok && toast('回收站已清空')) },
    '-',
    { label: '属性', icon: 'info', run: () => desk.props(p) },
    { label: '更多选项', icon: 'more', hint: 'Shift+右键', run: () => desk.menu(p) },
  ].filter(Boolean);
  const isArc = !it.isDir && ARCHIVE.test(p), arcName = p.split('\\').pop().replace(ARCHIVE, '');
  return [
    { label: '打开', icon: 'open', bold: true, run: () => launchIcon(ic) },
    it.stored
      ? { label: '放出来', icon: 'unbox', run: () => restoreIcons([it]) }
      : { label: '收进收纳盒', icon: 'box', run: () => storeIcons([it]) },
    isNotes && { label: '新建笔记', icon: 'note', run: () => desk.launchWith(p, '--new-note').then(ok => { if (!ok) return toast('没能启动笔记收纳', true); comeOut(it); }) },
    it.kind === 'apps' && RUNNABLE.test(p) && { label: '以管理员身份运行', icon: 'shield', run: () => { desk.runas(p); comeOut(it); } },
    { label: isLnk ? '打开文件所在的位置' : '在资源管理器中显示', icon: 'folder', run: () => desk.reveal(p) },
    it.kind === 'apps' && RUNNABLE.test(p) && { label: '卸载', icon: 'uninstall', danger: true, run: () => uninstallApp(p) },
    it.kind === 'files' && '-',
    isArc && { label: `解压到「${arcName}」`, icon: 'unzip', run: () => unzipItem(p, false) },
    isArc && { label: '解压到当前位置', icon: 'unzip', run: () => unzipItem(p, true) },
    it.kind === 'files' && { label: '压缩为 ZIP', icon: 'zip', run: () => zipItems([p]) },
    '-',
    { label: '复制', icon: 'copy', run: () => { desk.copyFile(p); toast('已复制，可在资源管理器里粘贴'); } },
    { label: '复制路径', icon: 'link', run: () => { desk.copyPath(p); toast('路径已复制'); } },
    { label: '重命名', icon: 'rename', run: () => startRename(ic) },
    { label: '删除', icon: 'trash', danger: true, run: () => trashItems([p]) },
    '-',
    { label: '属性', icon: 'info', run: () => desk.props(p) },
    { label: '更多选项', icon: 'more', hint: 'Shift+右键', run: () => desk.menu(p) },
  ].filter(Boolean);
}

const ctxEl = document.createElement('div');
ctxEl.id = 'ctx';
document.body.appendChild(ctxEl);
let ctxItems = [], ctxHot = -1, ctxOwner = null;

function openIconMenu(x, y, ic) {
  closeMenu();
  ctxOwner = ic; ic.classList.add('ctx-on');
  const many = selItems();
  const multi = many.length > 1 && sel.has(ic._it.path);
  const all = multi ? multiMenuItems(many) : iconMenuItems(ic);
  const url = iconUrls.get(ic._it.path);
  const title = esc(ic._it.name) + (multi ? ` 等 ${many.length} 项` : '');
  let n = 0;
  ctxEl.innerHTML = `<div class="hd">${url ? `<img src="${url}">` : ''}<span>${title}</span></div>` +
    all.map(m => m === '-' ? '<div class="sep"></div>'
      : `<div class="it${m.bold ? ' bold' : ''}${m.danger ? ' danger' : ''}" data-i="${n++}">${MENU_ICONS[m.icon] || ''}<span>${m.label}</span>${m.hint ? `<small>${m.hint}</small>` : ''}</div>`).join('');
  ctxItems = all.filter(m => m !== '-');
  placeCtx(x, y);
}

// 模块里用的右键菜单：owner = 被右键的元素（菜单开着时挂 .ctx-on），items 同 iconMenuItems 的条目
function openListMenu(x, y, owner, items) {
  closeMenu();
  ctxOwner = owner; owner.classList.add('ctx-on');
  let n = 0;
  ctxEl.innerHTML = items.map(m => m === '-' ? '<div class="sep"></div>'
    : `<div class="it${m.bold ? ' bold' : ''}${m.danger ? ' danger' : ''}" data-i="${n++}">${MENU_ICONS[m.icon] || ''}<span>${m.label}</span></div>`).join('');
  ctxItems = items.filter(m => m !== '-');
  placeCtx(x, y);
}

function placeCtx(x, y) {
  ctxHot = -1;
  // 窗口铺满整屏、任务栏那条也算在 innerHeight 里，所以可放区域要按工作区（扣掉任务栏）算
  const sx = screenX || 0, sy = screenY || 0, M = 8;
  const L = Math.max(0, (screen.availLeft ?? 0) - sx) + M, T = Math.max(0, (screen.availTop ?? 0) - sy) + M;
  const R = Math.min(innerWidth, (screen.availLeft ?? 0) + screen.availWidth - sx) - M;
  const B = Math.min(innerHeight, (screen.availTop ?? 0) + screen.availHeight - sy) - M;
  // 先量尺寸：下面放不下就往上翻，右边放不下就往左翻；两边都放不下就贴着工作区边缘
  ctxEl.classList.remove('show');
  ctxEl.style.maxHeight = ''; ctxEl.style.overflowY = '';
  ctxEl.style.left = '-9999px'; ctxEl.style.top = '0';
  if (ctxEl.offsetHeight > B - T) { ctxEl.style.maxHeight = (B - T) + 'px'; ctxEl.style.overflowY = 'auto'; }   // 比整个工作区还高：限高滚动
  const w = ctxEl.offsetWidth, h = ctxEl.offsetHeight;
  const fx = x + w > R && x - w >= L, fy = y + h > B && y - h >= T;
  ctxEl.style.left = clamp(fx ? x - w : x, L, Math.max(L, R - w)) + 'px';
  ctxEl.style.top = clamp(fy ? y - h : y, T, Math.max(T, B - h)) + 'px';
  ctxEl.style.transformOrigin = `${fx ? 'right' : 'left'} ${fy ? 'bottom' : 'top'}`;
  void ctxEl.offsetWidth;
  ctxEl.classList.add('show');
}

function closeMenu() {
  if (!ctxOwner) return;
  ctxEl.classList.remove('show');
  ctxOwner.classList.remove('ctx-on');
  ctxOwner = null; ctxItems = [];
}

function setHot(i) {
  ctxHot = i;
  ctxEl.querySelectorAll('.it').forEach(el => el.classList.toggle('hot', +el.dataset.i === i));
}
function runHot(i) {
  const m = ctxItems[i];
  closeMenu();
  if (m) m.run();
}

ctxEl.addEventListener('pointermove', e => { const it = e.target.closest('.it'); setHot(it ? +it.dataset.i : -1); });
ctxEl.addEventListener('pointerleave', () => setHot(-1));
ctxEl.addEventListener('click', e => { const it = e.target.closest('.it'); if (it) runHot(+it.dataset.i); });
ctxEl.addEventListener('contextmenu', e => e.preventDefault());
// 菜单开着时点别处：只关菜单，这一下左键不再触发图标打开
let swallowClick = false;
addEventListener('pointerdown', e => {
  if (!ctxOwner || ctxEl.contains(e.target)) return;
  closeMenu();
  if (e.button === 0) swallowClick = true;
}, true);
addEventListener('click', e => { if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
addEventListener('pointerup', () => setTimeout(() => { swallowClick = false; }), true);
addEventListener('keydown', e => {
  if (!ctxOwner) return;
  const n = ctxItems.length;
  if (e.key === 'Escape') closeMenu();
  else if (e.key === 'ArrowDown') setHot((ctxHot + 1) % n);
  else if (e.key === 'ArrowUp') setHot((ctxHot - 1 + n) % n);
  else if (e.key === 'Enter' && ctxHot >= 0) runHot(ctxHot);
  else return;
  e.preventDefault(); e.stopImmediatePropagation();
}, true);
addEventListener('blur', closeMenu);

// 选中相关的键盘操作（菜单开着、正在改名、编辑态时不管）
addEventListener('keydown', e => {
  if (ctxOwner || e.target.closest?.('.rename') || document.body.classList.contains('edit')) return;
  if (e.ctrlKey && e.key.toLowerCase() === 'a') {
    const face = document.querySelector('.face.front');
    if (!face) return;
    e.preventDefault();
    const list = face.classList.contains('store-open') ? storedItems(face.dataset.k) : visibleItems(face.dataset.k);
    selSet(face.dataset.k, list.map(i => i.path));
  } else if (e.key === 'Escape') selClear();
  else if (e.key === 'Delete' && sel.size) trashItems([...sel]);
  else if (e.key === 'Enter' && sel.size) openPaths([...sel]);
});
// 点面板以外的地方 = 取消选择
addEventListener('pointerdown', e => {
  if (sel.size && !e.target.closest('.face') && !ctxEl.contains(e.target)) selClear();
});
addEventListener('resize', closeMenu);
addEventListener('wheel', closeMenu, { passive: true });

/* 就地重命名：名字变成输入框，回车/失焦提交，Esc 取消。
 * 改名期间图标面不重建（新建文件夹后 0.4 秒桌面监听就会触发一次刷新），结束后补画 */
let renaming = false, redrawAfterRename = false;
function startRename(ic) {
  const it = ic._it, nameEl = $('.name', ic);
  if (!nameEl || renaming) return;
  renaming = true;
  const base = it.path.split('\\').pop();
  const keepExt = base !== it.name;          // 软件图标隐藏了 .lnk 等扩展名，改名时自动补回
  const ta = document.createElement('textarea');
  ta.className = 'rename'; ta.spellcheck = false;
  ta.value = ta.defaultValue = keepExt ? it.name : base;
  nameEl.replaceWith(ta);
  ta.focus();
  const dot = ta.value.lastIndexOf('.');
  ta.setSelectionRange(0, !keepExt && !it.isDir && dot > 0 ? dot : ta.value.length);   // 默认不选中扩展名，跟资源管理器一样

  let done = false;
  const restore = () => {
    ta.replaceWith(nameEl);
    renaming = false;
    if (redrawAfterRename) { redrawAfterRename = false; Object.values(iconViews).forEach(f => f()); }
  };
  const finish = async ok => {
    if (done) return; done = true;
    const v = ta.value.trim();
    if (!ok || !v || v === ta.defaultValue) return restore();
    const r = await desk.rename(it.path, v, keepExt);
    if (r.error) { toast(r.error, true); return restore(); }
    // 新路径接替旧路径在排序里的位置，改名后图标不跳到末尾
    for (const k of Object.keys(config.order || {})) config.order[k] = config.order[k].map(x => x === it.path ? r.path : x);
    desk.setConfig({ order: config.order });
    if (iconUrls.has(it.path)) iconUrls.set(r.path, iconUrls.get(it.path));
    nameEl.textContent = keepExt ? v : r.path.split('\\').pop();
    restore();
  };
  ta.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  ta.addEventListener('blur', () => finish(true));
  ta.addEventListener('pointerdown', e => e.stopPropagation());
}

/* 底部小提示 */
const toastEl = document.createElement('div');
toastEl.id = 'toast';
document.body.appendChild(toastEl);
let toastTimer = null;
function toast(msg, bad = false) {
  toastEl.textContent = msg;
  toastEl.classList.toggle('bad', bad);
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), bad ? 3500 : 2000);
}

/* ===================== 桌面图标：应用 / 桌面文件，切换时像立方体一样转过去 ===================== */
const DESK_TABS = [['apps', '应用'], ['files', '桌面文件']];

function mountDesktop(body) {
  body.innerHTML = `<div class="seg">${DESK_TABS.map(([k, n]) => `<i data-k="${k}">${n}</i>`).join('')}</div>
    <div class="stage"><div class="cube">${DESK_TABS.map(([k]) => `<div class="face" data-k="${k}"></div>`).join('')}</div></div>`;
  const stage = $('.stage', body), cube = $('.cube', body);
  const faces = [...body.querySelectorAll('.face')];
  const cleans = faces.map(f => mountIcons(f, f.dataset.k));

  // 立方体的「半个边长」= 面板宽度的一半，面板缩放后跟着变
  const setHalf = () => stage.style.setProperty('--half', stage.clientWidth / 2 + 'px');
  const ro = new ResizeObserver(setHalf);
  ro.observe(stage); setHalf();

  let idx = Math.max(0, DESK_TABS.findIndex(t => t[0] === (config.tabs || {}).desktop));
  let tabFlatTimer = null;
  const flattenTab = () => stage.classList.add('flat');
  const unflattenTab = () => { cube.style.transition = 'none'; stage.classList.remove('flat'); void cube.offsetWidth; cube.style.transition = ''; };
  const show = (i, anim = true) => {
    idx = i;
    clearTimeout(tabFlatTimer);
    if (anim) unflattenTab();
    if (!anim) cube.style.transition = 'none';
    cube.style.setProperty('--rot', -90 * i + 'deg');
    faces.forEach((f, j) => f.classList.toggle('front', j === i));
    body.querySelectorAll('.seg i').forEach((t, j) => t.classList.toggle('on', j === i));
    if (!anim) requestAnimationFrame(() => requestAnimationFrame(() => { cube.style.transition = ''; flattenTab(); }));
    else tabFlatTimer = setTimeout(() => { if (idx === i) flattenTab(); }, 900);
  };
  show(idx, false);

  // 给收纳面的「模糊壁纸」毛玻璃对齐当前壁纸（和股票 glassSync 同一套算法）。
  // 变量写在 .stage 上，两个切面的 .store-face::before 都能继承。
  let deskGlassKey = '', deskGlassRaf = 0;
  const syncDeskGlass = () => {
    deskGlassRaf = requestAnimationFrame(syncDeskGlass);
    if (!wallInfo) return;
    const r = stage.getBoundingClientRect(), W = innerWidth, H = innerHeight;
    const key = `${r.left}|${r.top}|${W}|${H}|${wallInfo.u}`;
    if (key === deskGlassKey) return;
    deskGlassKey = key;
    const bw = W + 32, bh = H + 32, sc = Math.max(bw / wallInfo.iw, bh / wallInfo.ih);
    const gw = wallInfo.iw * sc, gh = wallInfo.ih * sc;
    stage.style.setProperty('--gw', gw + 'px'); stage.style.setProperty('--gh', gh + 'px');
    stage.style.setProperty('--gx', (-16 + (bw - gw) / 2 - (r.left - 40)) + 'px');
    stage.style.setProperty('--gy', (-16 + (bh - gh) / 2 - (r.top - 40)) + 'px');
  };
  syncDeskGlass();

  // 鼠标悬停 120ms 就切换（短暂划过不算，免得路过时误翻）
  let hoverTimer = null;
  const pick = k => {
    const i = DESK_TABS.findIndex(t => t[0] === k);
    if (i < 0 || i === idx) return;
    show(i);
    config.tabs = { ...(config.tabs || {}), desktop: DESK_TABS[i][0] };
    saveSoon(['tabs']);
  };
  body.querySelectorAll('.seg i').forEach(t => {
    t.addEventListener('pointerenter', () => { clearTimeout(hoverTimer); hoverTimer = setTimeout(() => pick(t.dataset.k), 120); });
    t.addEventListener('pointerleave', () => clearTimeout(hoverTimer));
    t.addEventListener('click', () => { clearTimeout(hoverTimer); pick(t.dataset.k); });
  });
  return () => { cancelAnimationFrame(deskGlassRaf); ro.disconnect(); cleans.forEach(c => c && c()); };
}

/* ===================== 天气 ===================== */
function mountWeather(body) {
  let alive = true, cur = null, trend = null, alOpen = -1;   // alOpen：展开详情的那条预警
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  // 城市列表：第 0 个永远是「当前位置」（自动定位），后面是用户添加的
  if (!config.cities) {
    config.cities = config.city ? [config.city] : [];   // 迁移旧版手动设置的单个城市
    saveSoon(['cities']);
  }
  const selIdx = () => Math.min(config.wxSel || 0, config.cities.length);   // 0=当前位置，i=cities[i-1]
  const selLoc = () => selIdx() === 0 ? null : config.cities[selIdx() - 1];

  // 温度 → 颜色：冷蓝 → 暖橙红
  const tempColor = t => `hsl(${220 - (clamp(t, -5, 38) + 5) / 43 * 220}, 85%, 62%)`;
  const md = s => { const d = new Date(s + 'T00:00'); return `${d.getMonth() + 1}/${d.getDate()}`; };
  // 预警颜色按官方四级；某天被哪些预警覆盖（日期列表上标出来）
  const LV = { 蓝色: 'blue', 黄色: 'yellow', 橙色: 'orange', 红色: 'red' };
  const alertsOn = date => (cur.alerts || []).filter(a => a.from <= date && date <= a.to);
  const range = a => a.from === a.to ? md(a.from) : `${md(a.from)}–${md(a.to)}`;
  const alertBar = () => {
    const al = cur.alerts || [];
    if (!al.length) return '';
    return `<div class="wx-alerts"><div class="wx-al-chips">${al.map((a, i) => `<span class="wx-al lv-${LV[a.level] || 'gray'} ${a.kind} ${i === alOpen ? 'on' : ''}" data-i="${i}">${a.icon} ${esc(a.title)}<em>${range(a)}</em></span>`).join('')}</div></div>`;
  };
  // 卡片：图标块 + 标题 / 时间 + 等级牌；官方预警正文开头【……】那句拆出来当副标题
  const KIND_TXT = { official: '官方预警', typhoon: '台风', forecast: '预报推算' };
  const a2html = a => {
    const m = /^【([^】]+)】s*/.exec(a.text || '');
    const meta = a.kind === 'official' ? `${esc((a.issued || '').slice(5).replace('-', '/'))} 发布 · 至 ${md(a.to)}`
      : `${a.kind === 'typhoon' ? '影响时段' : '预报时段'} ${range(a)}`;
    return `<div class="al-top"><div class="al-ico">${a.icon}</div>
        <div class="al-hd"><div class="al-title">${esc(a.title)}</div><div class="al-meta">${meta}</div></div>
        <span class="al-lv">${a.kind === 'official' ? esc(a.level || '') : KIND_TXT[a.kind]}</span></div>
      ${m ? `<div class="al-sub">${esc(m[1])}</div>` : ''}<div class="al-body">${esc(m ? a.text.slice(m[0].length) : a.text)}</div>`;
  };

  /* 主页和城市页是立方体的两个面：点城市名，立方体向左转把城市页转到正面；选好城市再向右转回来 */
  body.innerHTML = `<div class="stage"><div class="cube">
    <div class="face f-main front"><div class="wx-fx"></div><div class="wx-content"></div></div><div class="face f-city"></div></div></div>`;
  const stage = $('.stage', body), cube = $('.cube', body);
  const fMain = $('.f-main', body), fCity = $('.f-city', body);
  const fMainC = $('.wx-content', fMain);
  // 主页底层的天气动态背景：「玻璃窗上的天气」（glassfx.js），跟着当前城市的实况切换
  const fx = createGlassFx($('.wx-fx', fMain));
  window.__wxFx = fx;   // 调试用

  // 右上角的天气白噪音开关：开着就按当前实况播放对应的环境声；滚轮调音量；右键选这种天气用哪段录音。
  // 录音在桌面「天气白噪音\<天气>\」里，选过的记在 config.wxNoisePick[kind]，没选用第一个；文件夹空了退回合成音
  const noiseBtn = document.createElement('div');
  noiseBtn.className = 'wx-noise';
  noiseBtn.innerHTML = `<svg viewBox="0 0 24 24"></svg><span class="eq"><i></i><i></i><i></i></span><span class="vol"></span>`;
  fMain.appendChild(noiseBtn);
  const SPK = '<path d="M4 9v6h4l5 4V5L8 9H4z"/>';
  const SPK_ON = SPK + '<path d="M16 8.5a4.5 4.5 0 0 1 0 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
  const SPK_OFF = SPK + '<path d="m15.5 8.5 6 7m0-7-6 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>';
  const noiseVol = () => (config.wxNoiseVol == null ? 0.5 : config.wxNoiseVol);
  const noiseSync = () => {
    noiseBtn.classList.toggle('on', !!config.wxNoise);
    $('svg', noiseBtn).innerHTML = config.wxNoise ? SPK_ON : SPK_OFF;
  };
  const noiseFiles = async () => { try { return await desk.wxSoundList(); } catch { return { names: {}, files: {} }; } };
  const noisePick = (kind, files) => {
    const p = (config.wxNoisePick || {})[kind];
    return files.includes(p) ? p : files[0] || null;
  };
  // 按当前实况（或 kind 指定的天气，试听用）播放
  const noisePlay = async kind => {
    if (!config.wxNoise) return WxSound.ambient(null);
    kind = kind || fx.kind || 'cloudy';
    const { files } = await noiseFiles();
    WxSound.ambient(kind, noisePick(kind, files[kind] || []));
  };
  noiseBtn.onclick = e => {
    e.stopPropagation();
    config.wxNoise = !config.wxNoise; saveSoon(['wxNoise']);
    WxSound.volume(noiseVol());
    noisePlay();
    noiseSync();
  };
  // 右键：列出这种天气文件夹里的录音，点一条 = 选定并立刻试听；「其它天气」进二级列表
  const noiseMenu = async (x, y, kind) => {
    const { names, files } = await noiseFiles();
    const list = files[kind] || [], pick = noisePick(kind, list);
    const items = list.map(f => ({
      label: (f === pick ? '✓ ' : ' ') + esc(f.replace(/\.[^.]+$/, '')), bold: f === pick,
      run: () => {
        config.wxNoisePick = { ...config.wxNoisePick, [kind]: f }; saveSoon(['wxNoisePick']);
        if (!config.wxNoise) { config.wxNoise = true; saveSoon(['wxNoise']); noiseSync(); }
        WxSound.volume(noiseVol());
        WxSound.ambient(kind, f);
      },
    }));
    if (!list.length) items.push({ label: `「${names[kind] || kind}」文件夹是空的，正在用合成音`, run: () => {} });
    openListMenu(x, y, noiseBtn, [
      { label: `${names[kind] || kind}${kind === fx.kind ? '（当前天气）' : '（试听）'}`, bold: true, run: () => {} },
      '-', ...items, '-',
      { label: '其它天气…', icon: 'more', run: () => openListMenu(x, y, noiseBtn,
        Object.entries(names).map(([k, zh]) => ({ label: `${zh}（${(files[k] || []).length}）${k === fx.kind ? ' · 当前' : ''}`, run: () => noiseMenu(x, y, k) }))) },
      { label: '打开这个文件夹', icon: 'folder', run: () => desk.wxSoundOpen(kind) },
    ]);
  };
  noiseBtn.addEventListener('contextmenu', e => {
    e.preventDefault(); e.stopPropagation();
    noiseMenu(e.clientX, e.clientY, fx.kind || 'cloudy');
  });
  let volTimer = null;
  noiseBtn.addEventListener('wheel', e => {
    e.preventDefault(); e.stopPropagation();
    config.wxNoiseVol = Math.round(clamp(noiseVol() + (e.deltaY < 0 ? 0.05 : -0.05), 0, 1) * 100) / 100;
    saveSoon(['wxNoiseVol']);
    WxSound.volume(config.wxNoiseVol);
    $('.vol', noiseBtn).textContent = Math.round(config.wxNoiseVol * 100) + '%';
    noiseBtn.classList.add('showvol'); clearTimeout(volTimer);
    volTimer = setTimeout(() => noiseBtn.classList.remove('showvol'), 1200);
    noiseSync();
  }, { passive: false });
  WxSound.volume(noiseVol());
  noiseSync();
  const setHalf = () => stage.style.setProperty('--half', stage.clientWidth / 2 + 'px');
  const ro = new ResizeObserver(setHalf);
  ro.observe(stage); setHalf();

  let view = 'main';
  const turn = v => {
    view = v;
    cube.style.setProperty('--rot', v === 'cities' ? '-90deg' : '0deg');
    fMain.classList.toggle('front', v === 'main');
    fCity.classList.toggle('front', v === 'cities');
  };

  // 未来 30 天竖向列表（从明天起）：前 15 天正式预报（第 16 天常不完整，不用），后面接长期趋势；
  // 每行一条温度条，所有行左端对齐，长度 = 当天最高温（按 30 天里的温度范围缩放），上下一比就看出冷热；
  // 条分两段：左段到最低温（淡），右段最低→最高（亮，低温色渐变到高温色）
  const list = () => {
    // 今天的情况顶部已经显示了（实况），列表从明天开始。全天汇总的天气码取的是当天最坏的，
    // 跟实况放在一起会出现「上面晴、下面雷阵雨」的矛盾
    let days = cur.days.slice(1, 15);
    if (trend) days = days.concat(trend.filter(t => t.date > days[days.length - 1].date)).slice(0, 29);
    const lo = Math.min(...days.map(d => d.min)), hi = Math.max(...days.map(d => d.max));
    const base = lo - Math.max((hi - lo) * 0.35, 3);   // 起点比 30 天最低温再低一截，最冷那天的条也不会短到看不见
    const pos = v => (v - base) / (hi - base) * 100;
    return days.map((d, i) => {
      const dt = new Date(d.date + 'T00:00');
      const label = i === 0 ? '明天' : WEEK[dt.getDay()];
      const l = pos(d.min), w = Math.max(pos(d.max) - l, 3);
      const on = alertsOn(d.date), top = on[0];
      const warn = top ? ` warn lv-${LV[top.level] || 'gray'}` : '';
      return `<div class="wx-row ${d.trend ? 'trend' : ''} ${dt.getDay() % 6 === 0 ? 'weekend' : ''}${warn}">
        <span class="lbl">${label}</span><span class="dt">${md(d.date)}</span>
        <span class="ico">${d.icon || ''}</span><span class="txt">${d.text || ''}</span>
        <span class="rng"><span class="track"><span class="low" style="width:${l}%;--a:${tempColor(d.min)}"></span>
          <span class="bar" style="left:${l}%;width:${w}%;--a:${tempColor(d.min)};--b:${tempColor(d.max)}"></span></span>
        <span class="tv"><span class="lo">${d.min}°</span>~<span class="hi">${d.max}°</span></span></span></div>`;
    }).join('');
  };

  let scrollKeep = 0;
  const render = () => {
    if (!cur) return;
    fMainC.classList.remove('switching');
    const old = $('.wx-list', fMain);
    scrollKeep = old ? old.scrollTop : scrollKeep;
    const t = cur.days[0];
    fx.set(weatherKind(cur.now.code, cur.now.isDay));
    if (config.wxNoise) noisePlay();   // 白噪音跟着实况天气换
    fMainC.innerHTML = `
      <div class="wx-page">
      <div class="wx-now">
        <div class="wx-city">${esc(cur.city)}<span class="chev">›</span></div>
        <div class="wx-temp">${cur.now.temp}<span class="deg">°</span></div>
        <div class="wx-cond"><span>${cur.now.icon} ${cur.now.text}</span><span class="wx-hl">${t.text !== cur.now.text ? `今天${t.text}<i></i>` : ''}最低 ${t.min}°<i></i>最高 ${t.max}°</span></div>
      </div>
      ${alertBar()}
      <div class="wx-sheets"><div class="wx-cutbox">
        <div class="wx-under"><svg class="wx-edge"><polyline/></svg><div class="wx-al-card"><div class="wx-al-detail"></div></div></div>
        <div class="wx-lower"><div class="wx-lower-in"><canvas class="wx-mirror"></canvas><div class="wx-list">${list()}</div>
          <svg class="wx-edge"><polyline/></svg></div></div>
      </div></div>
      </div>`;
    // 重绘（例如趋势数据到了）时保持滚动位置
    $('.wx-list', fMain).scrollTop = scrollKeep;
    $('.wx-city', fMain).onclick = () => { renderCities(); turn('cities'); };
    /* 预警 = 主页底下垫着的另一张纸。点胶囊：整张主页从「胶囊 / 每日天气」分界线切成上下两半，
       上半张不动；下半张连同它那块玻璃雨滴背景一起往下滑，露出压在底下的预警卡片。
       背景是 WebGL 实时画的，没法真切开 —— 下半张里放一块 2D 画布，切开期间每帧把背景整帧复制过来，
       按切口位置对齐，滑下去时背景跟着走；合上后停止复制。不整页重绘（会打断动画），只改 --cut */
    const sheets = $('.wx-sheets', fMain), det = $('.wx-al-detail', fMain);
    const lower = $('.wx-lower', fMain), mirror = $('.wx-mirror', fMain);
    const mctx = mirror && mirror.getContext('2d');
    const copyFx = cv => {
      if (mirror.width !== cv.width || mirror.height !== cv.height) { mirror.width = cv.width; mirror.height = cv.height; }
      mctx.drawImage(cv, 0, 0);
    };
    // 切口上的折角：放在点中那颗胶囊的正下方（用屏幕坐标的比例换算，立方体的 3D 缩放不影响）
    const NOTCH_T = 14, NOTCH_W = 20;
    const placeNotch = () => {
      const box = $('.wx-cutbox', fMain), chip = fMain.querySelector('.wx-al.on'), bw = box.offsetWidth;
      const br = box.getBoundingClientRect(), cr = chip ? chip.getBoundingClientRect() : null;
      let px = cr ? ((cr.left + cr.width / 2) - br.left) / br.width * bw : bw / 2;
      px = Math.round(clamp(px, NOTCH_W + 14, bw - NOTCH_W - 14));
      sheets.style.setProperty('--px', px + 'px');
      const pts = `0,${NOTCH_T} ${px - NOTCH_W},${NOTCH_T} ${px - 5},2 ${px},0.6 ${px + 5},2 ${px + NOTCH_W},${NOTCH_T} ${bw},${NOTCH_T}`;
      sheets.querySelectorAll('.wx-edge').forEach(e => { e.setAttribute('viewBox', `0 0 ${bw} ${NOTCH_T + 2}`); e.firstChild.setAttribute('points', pts); });
    };
    const split = on => {
      fx.onFrame = on ? copyFx : null;
      if (on && !sheets.classList.contains('split')) {
        sheets.style.setProperty('--y', fMainC.offsetTop + sheets.offsetTop + 'px');   // 切口离模块顶端多远
        mirror.style.width = fMain.clientWidth + 'px'; mirror.style.height = fMain.clientHeight + 'px';
        placeNotch();   // 只在刚切开时定位；开着换别的预警，折角不跳
      }
      sheets.classList.toggle('split', on);
    };
    const openAl = (anim) => {
      fMain.querySelectorAll('.wx-al').forEach(x => x.classList.toggle('on', +x.dataset.i === alOpen));
      if (!anim) sheets.classList.add('still');
      if (alOpen < 0) {
        sheets.classList.remove('open'); sheets.style.setProperty('--cut', '0px');
        if (!anim) split(false);   // 有动画时等滑回去再撤掉背景复制（transitionend）
      } else {
        split(true);
        const a = cur.alerts[alOpen], under = $('.wx-under', fMain);
        under.className = `wx-under lv-${LV[a.level] || 'gray'}`;
        det.innerHTML = a2html(a);
        det.scrollTop = 0;
        // 拉开到正好露出整张卡片；太长就给下半张留 56px 的边，卡片里自己滚
        const need = det.scrollHeight + 18;
        const h = Math.max(Math.min(need, sheets.clientHeight + 10 - 56), 70) + 'px';
        sheets.style.setProperty('--cut', h); sheets.style.setProperty('--card', h);
        sheets.classList.add('open');
      }
      if (!anim) { void sheets.offsetHeight; sheets.classList.remove('still'); }
    };
    if (sheets) {
      lower.addEventListener('transitionend', e => { if (e.target === lower && alOpen < 0) split(false); });
      openAl(false);
    }
    fMain.querySelectorAll('.wx-al').forEach(c => c.onclick = () => {
      const i = +c.dataset.i, was = alOpen;
      alOpen = i === alOpen ? -1 : i;
      if (was >= 0 && alOpen >= 0) { det.classList.remove('swap'); void det.offsetWidth; det.classList.add('swap'); }   // 换一条：卡片内容淡入
      else WxSound.split(alOpen >= 0);   // 切开 / 合上的音效
      openAl(true);
    });
  };

  /* ---- 城市页：已添加的城市 + 搜索 ---- */
  const back = () => { turn('main'); loadTrend(); };
  const select = i => {
    if (i !== selIdx()) {
      config.wxSel = i; saveSoon(['wxSel']);
      scrollKeep = 0;
      // 先把主页的城市名立刻换掉、旧数据压暗，数据到了再整页重绘 —— 点完马上就是新城市，不用干等
      const nm = i === 0 ? (config.autoCity || '当前位置') : config.cities[i - 1].name;
      const c = $('.wx-city', fMainC);
      if (c && c.firstChild) c.firstChild.textContent = nm;
      fMainC.classList.add('switching');
      load();                // 主页一边转回来一边换数据
    }
    back();
  };

  // 城市列表每行右侧的今日天气：图标 + 最低~最高温。按坐标缓存 20 分钟，翻进城市页不用每次都重拉
  const rowCache = new Map();
  const rowKey = c => c ? `${c.lat.toFixed(2)},${c.lon.toFixed(2)}` : 'auto';
  const rowHtml = w => { const t = w.days[0]; return `<span class="ic">${w.now.icon}</span>${t.min}°~${t.max}°`; };
  const rowWx = c => { const h = rowCache.get(rowKey(c)); return h && Date.now() - h.t < 20 * 60e3 ? rowHtml(h.w) : ''; };
  const fillRowWx = rows => rows.forEach(async (c, i) => {
    const loc = i === 0 ? null : c, key = rowKey(loc);
    const h = rowCache.get(key);
    if (h && Date.now() - h.t < 20 * 60e3) return;
    // 正在显示的那个城市主页已经拉过了，直接用
    let w = cur && (i === 0 ? cur.auto : !cur.auto && rowKey(cur) === key) ? cur : null;
    if (!w) try { w = await desk.weatherOf(loc); } catch { return; }
    if (!alive) return;
    rowCache.set(key, { w, t: Date.now() });
    const el = fCity.querySelector(`.wx-saved .wx-crow[data-wk="${key}"] .wq`);   // 按坐标找行：等数据期间删过城市，序号会变
    if (el) el.innerHTML = rowHtml(w);
  });

  const renderCities = () => {
    const rows = [{ name: config.autoCity || '当前位置', auto: true }, ...config.cities];
    fCity.innerHTML = `
      <div class="wx-page wx-cv">
        <div class="wx-cv-head"><span class="back">‹ 返回</span><span class="title">城市</span><span></span></div>
        <div class="wx-search"><span class="ic">🔍</span><input placeholder="搜索城市，如 杭州 / 广州市 / London"></div>
        <div class="wx-results"></div>
        <div class="wx-saved">${rows.map((c, i) => `
          <div class="wx-crow ${i === selIdx() ? 'on' : ''}" data-i="${i}" data-wk="${rowKey(i === 0 ? null : c)}">
            <span class="nm">${i === 0 ? '📍 ' : ''}${esc(c.name)}</span>
            <span class="sub">${i === 0 ? '当前位置（自动定位）' : esc([c.admin, c.country].filter(Boolean).join(' · '))}</span>
            <span class="wq">${rowWx(i === 0 ? null : c)}</span>
            <span class="ok">${i === selIdx() ? '✓' : ''}</span><span class="x">${i ? '✕' : ''}</span>
          </div>`).join('')}</div>
      </div>`;
    fillRowWx(rows);
    $('.back', fCity).onclick = back;
    fCity.querySelectorAll('.wx-saved .wx-crow').forEach(r => r.onclick = e => {
      const i = +r.dataset.i;
      if (e.target.classList.contains('x')) {
        const wasSel = selIdx() === i;
        config.cities = config.cities.filter((_, j) => j !== i - 1);
        if (wasSel) config.wxSel = 0;
        else if (selIdx() > i) config.wxSel = selIdx() - 1;
        saveSoon(['cities', 'wxSel']);
        if (wasSel) { scrollKeep = 0; load(); }   // 删的是正在显示的城市 → 主页换回当前位置
        renderCities();
        return;
      }
      select(i);
    });

    const inp = $('.wx-search input', fCity), res = $('.wx-results', fCity);
    let timer = null, q = 0;
    inp.oninput = () => {
      clearTimeout(timer);
      const v = inp.value.trim();
      if (!v) { res.innerHTML = ''; return; }
      res.innerHTML = '<div class="hint">搜索中…</div>';
      timer = setTimeout(async () => {
        const my = ++q;
        let found = [];
        try { found = await desk.searchCity(v); } catch { if (my === q) res.innerHTML = '<div class="hint">搜索失败，检查网络</div>'; return; }
        if (my !== q) return;
        res.innerHTML = found.length ? found.map((c, k) => `<div class="wx-crow res" data-k="${k}"><span class="nm">${esc(c.name)}</span>
          <span class="sub">${esc([c.admin, c.country].filter(Boolean).join(' · '))}</span></div>`).join('')
          : '<div class="hint">没找到，换个写法试试（比如去掉「市」「区」）</div>';
        res.querySelectorAll('.res').forEach(r => r.onclick = () => {
          const c = found[+r.dataset.k];
          let i = config.cities.findIndex(x => Math.abs(x.lat - c.lat) < 0.01 && Math.abs(x.lon - c.lon) < 0.01);
          if (i < 0) { config.cities = [...config.cities, c]; i = config.cities.length - 1; saveSoon(['cities']); }
          select(i + 1);
        });
      }, 350);
    };
    inp.onkeydown = e => {
      if (e.key === 'Escape') back();
      if (e.key === 'Enter') { const first = res.querySelector('.res'); if (first) first.click(); }
    };
    setTimeout(() => inp.focus(), 450);   // 等转到一半再聚焦，免得转动时光标闪
  };

  const loadTrend = async () => {
    if (!cur || trend) return;
    const at = cur;
    try { const t = await desk.weatherTrend({ lat: cur.lat, lon: cur.lon }); if (alive && cur === at) { trend = t; render(); } }
    catch {}   // 拿不到就只显示 15 天正式预报
  };

  let seq = 0;
  const load = async () => {
    const my = ++seq;
    try {
      const w = await desk.weatherOf(selLoc());
      if (!alive || my !== seq) return;
      if (!cur || cur.city !== w.city) alOpen = -1;
      cur = w; trend = w.ext && w.ext.length ? w.ext : null;   // 中国天气网自带延伸期预报，就不用再拉 GFS 集合预报
      if (w.auto && config.autoCity !== w.city) { config.autoCity = w.city; saveSoon(['autoCity']); }
      render();
      loadTrend();
    } catch {
      if (alive && my === seq) fMainC.classList.remove('switching');
      if (alive && my === seq && !cur) fMainC.innerHTML = `<div class="empty">天气获取失败，稍后自动重试</div>`;
    }
  };
  // 主页上鼠标在模块任何位置滚轮，都滚动日期列表
  body.addEventListener('wheel', e => {
    if (view !== 'main') return;
    const l = $('.wx-list', fMain);
    if (l && !l.contains(e.target) && !e.target.closest('.wx-under, .wx-al-chips, .wx-noise')) l.scrollTop += e.deltaY;
  }, { passive: true });
  fMainC.innerHTML = `<div class="empty">天气加载中…</div>`;
  load();
  const timer = setInterval(load, 30 * 60 * 1000);
  return () => { alive = false; clearInterval(timer); ro.disconnect(); fx.destroy(); WxSound.ambient(null); };
}

/* ===================== 股票：A股 / 港股 / 美股 / 虚拟币 =====================
 * 跟天气模块一样是个立方体：正面 = 列表（不分市场）；点某一只 → 向左转到右侧面的详情（K 线）；
 * 点「＋」→ 向右转到左侧面的搜索页：点某一行只是打开详情看看（不加），点行尾的 ＋ 才加进当前所在的分组。
 * 自选存在 config.stockWatch = [{ m: 'cn'|'hk'|'us'|'crypto', c: 代码, n: 名字, g: [所在分组…]（至少一个，可以同时在多个分组） }]，
 * 分组存 config.stockGroups（全是普通分组，至少一个），当前看的分组 config.skGroup。
 * 模拟买入按分组各记各的、互不影响：config.skSimG = { 分组名: { 代码: [{ id, p: 买入价, a: 买入金额, q: 股数 = a / p }] } }，
 * 在哪个分组里点进详情就看 / 设哪个分组的，详情页 K 线上画成一条横贯的虚线。绿涨红跌 */
const SK_MKT = { cn: 'A股', hk: '港股', us: '美股', crypto: '币' };
// 详情页的周期：A股有 30 分钟 / 1 小时 K 线，港美股腾讯只给分时和日周月
const SK_TF = {
  crypto: [['1m', '1分钟'], ['30m', '30分钟'], ['1h', '1小时'], ['1d', '1天'], ['1w', '1周'], ['1M', '1月']],
  cn: [['min', '分时'], ['30m', '30分钟'], ['1h', '1小时'], ['1d', '1天'], ['1w', '1周'], ['1M', '1月']],
  hk: [['min', '分时'], ['1d', '1天'], ['1w', '1周'], ['1M', '1月']],
  us: [['min', '分时'], ['1d', '1天'], ['1w', '1周'], ['1M', '1月']],
};
const SK_SESSION = { cn: 241, hk: 331, us: 391 };   // 分时一整天有几分钟，横轴按整天铺开
const SK_PICKS = [   // 搜索框空着时给的常用项
  { m: 'cn', c: 'sh000001', n: '上证指数' }, { m: 'cn', c: 'sz399001', n: '深证成指' }, { m: 'cn', c: 'sz399006', n: '创业板指' },
  { m: 'cn', c: 'sh000300', n: '沪深300' }, { m: 'hk', c: 'hkHSI', n: '恒生指数' }, { m: 'hk', c: 'hkHSTECH', n: '恒生科技指数' },
  { m: 'us', c: 'us.IXIC', n: '纳斯达克' }, { m: 'us', c: 'us.DJI', n: '道琼斯' }, { m: 'us', c: 'us.INX', n: '标普500' },
  { m: 'crypto', c: 'BTCUSDT', n: 'BTC' }, { m: 'crypto', c: 'ETHUSDT', n: 'ETH' }, { m: 'crypto', c: 'SOLUSDT', n: 'SOL' },
];
const SK_DEFAULT = [SK_PICKS[0], SK_PICKS[4], SK_PICKS[6], { m: 'us', c: 'usNVDA', n: '英伟达' }, SK_PICKS[9], SK_PICKS[10]];

// 界面上显示的代码：sh600519 → 600519，usAAPL → AAPL，us.DJI → DJI，BTCUSDT → BTC/USDT
const skCode = it => it.m === 'crypto' ? it.c.replace(/(USDT|USDC|FDUSD)$/, '/$1')
  : it.m === 'us' ? it.c.slice(2).replace(/^\./, '') : it.c.replace(/^(sh|sz|bj|hk)/, '');
const skDec = (m, p) => m === 'crypto' ? (p >= 100 ? 2 : p >= 1 ? 4 : p >= 0.01 ? 5 : 8) : m === 'hk' && p < 100 ? 3 : 2;
const skPrice = (m, p) => p == null ? '--' : p.toLocaleString('en-US', { minimumFractionDigits: skDec(m, Math.abs(p)), maximumFractionDigits: skDec(m, Math.abs(p)) });
const skPct = p => (p > 0 ? '+' : '') + (p || 0).toFixed(2) + '%';
const skCls = p => p > 0 ? 'up' : p < 0 ? 'down' : 'flat';
const skBig = v => !Number.isFinite(v) || !v ? '--' : v >= 1e8 ? (v / 1e8).toFixed(2) + '亿' : v >= 1e4 ? (v / 1e4).toFixed(2) + '万' : (+v.toFixed(2)).toString();

/* 分组：config.stockGroups 里全是普通分组（没有「全部」「默认」这种特殊分组），都能改名、能删，但至少留一个。
 * 每只自选的 g = [所在分组…]，至少一个；模拟买入也按分组各记各的 */
const SK_FIRST_G = '自选';   // 一个分组都没有时（全新安装）建的第一个分组名，之后可以随便改
const skGroups = () => {
  if (!Array.isArray(config.stockGroups) || !config.stockGroups.length) config.stockGroups = [SK_FIRST_G];
  return config.stockGroups;
};
const skGrps = it => { const all = skGroups(); return (Array.isArray(it.g) ? it.g : []).filter(x => all.includes(x)); };
const skSetGrps = (it, l) => { it.g = skGroups().filter(x => l.includes(x)); };   // 按分组顺序排、去重
// 老版本不分组的 config.skSim = { 代码: [...] } 第一次用时整体归到第一个分组
const skSimAll = () => {
  if (!config.skSimG) {
    config.skSimG = config.skSim && Object.keys(config.skSim).length ? { [skGroups()[0]]: config.skSim } : {};
    config.skSim = null;
    saveSoon(['skSimG', 'skSim']);
  }
  return config.skSimG;
};
const skSims = (g, c) => (skSimAll()[g] || {})[c] || [];
const skSetSims = (g, c, l) => {
  const all = { ...skSimAll() }, m = { ...(all[g] || {}) };
  if (l.length) m[c] = l; else delete m[c];
  if (Object.keys(m).length) all[g] = m; else delete all[g];
  config.skSimG = all;
  saveSoon(['skSimG']);
};
// 模拟买入汇总：几条买入价的平均当成本，算现价相对它的涨跌
// 模拟持仓汇总：总股数、成本（按股数加权）、按现价算的总盈亏和盈亏比例。老记录没有股数的按 1 股算
// 金额可以不填：没填金额（没有股数）就只算涨跌比例，amt / qty / pnl 都是 null
function skSimSum(g, c, price) {
  const l = skSims(g, c);
  if (!l.length) return null;
  if (!l.every(x => x.q > 0)) {
    const cost = l.reduce((s, x) => s + x.p, 0) / l.length;
    return { qty: null, cost, amt: null, pnl: null, pct: price != null ? (price - cost) / cost * 100 : null };
  }
  const qty = l.reduce((s, x) => s + x.q, 0), amt = l.reduce((s, x) => s + x.p * x.q, 0);
  const pnl = price != null ? price * qty - amt : null;
  return { qty, cost: amt / qty, amt, pnl, pct: pnl != null ? pnl / amt * 100 : null };
}
// 盈亏金额：带正负号、千分位、两位小数
const skMoney = v => (v > 0 ? '+' : v < 0 ? '-' : '') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const skQty = q => +q.toFixed(6) + '';

// 旧版「行情」模块的自选（config.watch：币安交易对 + 新浪美股代码 gb_xxx）迁移过来
function skMigrate() {
  if (config.stockWatch) return;
  const w = config.watch;
  config.stockWatch = w ? [
    ...(w.crypto || []).map(c => ({ m: 'crypto', c, n: c.replace(/(USDT|USDC|FDUSD)$/, '') })),
    ...(w.us || []).map(c => ({ m: 'us', c: 'us' + c.replace(/^gb_/, '').replace('$', '.').toUpperCase(), n: '' })),
  ] : SK_DEFAULT.map(x => ({ ...x }));
  saveSoon(['stockWatch']);
}
/* 老版本有特殊的「全部」「默认」：「默认」变成一个普通分组（名字照旧，可以改），没写分组的股票都归它；
 * 「全部」取消，它名下的模拟买入也就不要了。只跑一次（skGrpV = 2） */
function skMigrateGroups() {
  if (config.skGrpV === 2) return;
  const old = Array.isArray(config.stockGroups) ? config.stockGroups.filter(x => x !== '全部') : [];
  const def = '默认';
  const orphan = config.stockWatch.some(it => !(Array.isArray(it.g) ? it.g : it.g ? [it.g] : []).length);
  config.stockGroups = old.length ? old : [orphan || !config.stockWatch.length ? def : SK_FIRST_G];
  if (orphan && !config.stockGroups.includes(def)) config.stockGroups.unshift(def);
  config.stockWatch.forEach(it => {
    const l = (Array.isArray(it.g) ? it.g : it.g ? [it.g] : []).filter(x => config.stockGroups.includes(x));
    it.g = l.length ? l : [config.stockGroups.includes(def) ? def : config.stockGroups[0]];
  });
  if (config.skSimG && config.skSimG['全部']) { const { '全部': _, ...rest } = config.skSimG; config.skSimG = rest; }
  if (!config.stockGroups.includes(config.skGroup)) config.skGroup = config.stockGroups[0];
  config.skGrpV = 2;
  saveSoon(['stockGroups', 'stockWatch', 'skSimG', 'skGroup', 'skGrpV']);
}

/* 立方体面里的列表自己接管滚轮：Chromium 对 preserve-3d + backface-visibility 里的滚动容器做合成线程滚动命中时，
 * 窗口被遮挡 / 后台久了 GPU 图层重建后会命中失败，滚轮就再也滚不动（要重载才好）。
 * 所以不靠原生滚动：滚轮一律 preventDefault，按当前正面找到要滚的列表直接改 scrollTop。pick(e) 返回列表元素或 null（null = 不管，交给原生） */
function cubeWheel(body, pick) {
  body.addEventListener('wheel', e => {
    if (e.ctrlKey || !e.deltaY) return;   // 横向滚动 / 缩放照旧交给原生
    const l = pick(e);
    if (!l) return;
    e.preventDefault();
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? l.clientHeight : 1;
    l.scrollTop += e.deltaY * k;
  }, { passive: false });
}

function mountStocks(body) {
  skMigrate();
  skMigrateGroups();
  let alive = true, view = 'main', cur = null, tf = null, chart = null;
  const quotes = new Map();   // 代码 → 行情

  body.innerHTML = `<div class="stage"><div class="cube">
    <div class="face f-main front"></div><div class="face f-detail"></div><div class="face f-search"></div></div></div>`;
  const stage = $('.stage', body), cube = $('.cube', body);
  const fMain = $('.f-main', body), fDet = $('.f-detail', body), fSearch = $('.f-search', body);
  const setHalf = () => stage.style.setProperty('--half', stage.clientWidth / 2 + 'px');
  const ro = new ResizeObserver(setHalf);
  ro.observe(stage); setHalf();
  stage.classList.add('flat');

  /* 毛玻璃：每帧把「模糊壁纸」对齐到模块底下（#wall 是 inset:-16px 的 cover，这里照同样算法算出整张壁纸的大小，
   * 再减去 ::before 的左上角，得到 background 的偏移）。位置没变就不写，缩放 / 加宽 / 全屏动画期间也能跟上 */
  let glassRaf = 0, glassKey = '';
  const glassSync = () => {
    glassRaf = requestAnimationFrame(glassSync);
    if (!wallInfo) return;
    const r = stage.getBoundingClientRect(), W = innerWidth, H = innerHeight;
    const key = `${r.left}|${r.top}|${W}|${H}|${wallInfo.u}`;
    if (key === glassKey) return;
    glassKey = key;
    const bw = W + 32, bh = H + 32, sc = Math.max(bw / wallInfo.iw, bh / wallInfo.ih);
    const gw = wallInfo.iw * sc, gh = wallInfo.ih * sc;
    stage.style.setProperty('--gw', gw + 'px'); stage.style.setProperty('--gh', gh + 'px');
    stage.style.setProperty('--gx', (-16 + (bw - gw) / 2 - (r.left - 40)) + 'px');
    stage.style.setProperty('--gy', (-16 + (bh - gh) / 2 - (r.top - 40)) + 'px');
  };
  glassSync();

  // 详情在右侧面（向左转 -90°），搜索在左侧面（向右转 +90°）
  /* 停在列表页时把立方体压平（去掉 perspective / preserve-3d）：3D 层里的 backdrop-filter 在某些位置会一闪一闪，
   * 只有转场期间才需要 3D。转走前先去掉 .flat 并强制回流，转回来 0.9 秒后再压平 */
  let flatTimer = null;
  const rotate = v => {
    view = v;
    clearTimeout(flatTimer);
    stage.classList.remove('flat'); void cube.offsetWidth;
    if (v === 'main') flatTimer = setTimeout(() => { if (alive && view === 'main') stage.classList.add('flat'); }, 900);
    cube.style.setProperty('--rot', v === 'detail' ? '-90deg' : v === 'search' ? '90deg' : '0deg');
    fMain.classList.toggle('front', v === 'main');
    fDet.classList.toggle('front', v === 'detail');
    fSearch.classList.toggle('front', v === 'search');
  };

  /* 详情页自动横屏：模块是竖的（宽 < 高 × 1.25）就临时加宽到 高 × 1.6（最多屏宽 60%），
   * 模块在屏幕右半边往左长、左半边往右长。只改元素样式，不动保存的布局；回列表 / 进编辑态就还原。
   * 顺序：先加宽再转过去，先转回来再缩回——加宽过程中立方体的转动动画先关掉，否则 --half 变化会让面错位 */
  const modEl = body.parentNode;
  let wide = false, wideTimer = null;
  const setWide = on => {
    const p = config.layout && config.layout.stocks;
    if (!p || on === wide) return false;
    const W = innerWidth, w = p.w / 100 * W, h = p.h / 100 * innerHeight;
    const nw = Math.min(Math.max(h * 1.6, w), W * 0.6);
    if (on && (w >= h * 1.25 || nw <= w + 20)) return false;   // 本来就够横，不用变
    wide = on;
    stage.classList.add('resizing');
    modEl.classList.add('sk-resize');
    if (on) {
      const x = p.x / 100 * W;
      const nx = clamp(x + w / 2 > W / 2 ? x + w - nw : x, 8, W - nw - 8);
      Object.assign(modEl.style, { left: nx / W * 100 + '%', width: nw / W * 100 + '%', zIndex: 20 });
    } else {
      place(modEl, p); modEl.style.zIndex = '';
    }
    clearTimeout(wideTimer);
    wideTimer = setTimeout(() => { stage.classList.remove('resizing'); modEl.classList.remove('sk-resize'); }, 320);
    return true;
  };
  /* 详情页全屏：右下角按钮，模块从当前位置（可能已横屏加宽）动画铺满整个窗口；再点 / Esc / 返回 还原到全屏前的样式。
   * 同样只改元素样式不动保存的布局；动画期间立方体转动照样关掉（--half 跟着尺寸一路变） */
  let full = false, fullPrev = null, fullTimer = null;
  const setFull = on => {
    if (on === full) return;
    full = on;
    stage.classList.add('resizing');
    modEl.classList.add('sk-zoom');
    modEl.classList.toggle('sk-full', on);
    const btn = $('.sk-fs', fDet);
    if (btn) { btn.title = on ? '退出全屏（Esc）' : '全屏'; $('em', btn).textContent = on ? '退出全屏' : '全屏'; }
    if (chart) chart.setBig(on);
    if (on) {
      const s = modEl.style;
      fullPrev = { left: s.left, top: s.top, width: s.width, height: s.height, zIndex: s.zIndex };
      Object.assign(s, { left: '0%', top: '0%', width: '100%', height: '100%', zIndex: 40 });
    } else if (fullPrev) Object.assign(modEl.style, fullPrev);
    clearTimeout(fullTimer);
    fullTimer = setTimeout(() => { stage.classList.remove('resizing'); modEl.classList.remove('sk-zoom'); }, 460);
  };
  const turn = v => {
    const from = view;
    // 全屏中离开详情：先缩回去，缩完再转
    if (full && v !== 'detail') { setFull(false); setTimeout(() => { if (alive && !full) turn(v); }, 460); return; }
    if (v === 'detail' && !document.body.classList.contains('edit') && setWide(true)) {
      view = v;   // 先记下要去详情（行情刷新据此画详情头），等加宽完再转
      setTimeout(() => { if (alive && view === 'detail') rotate('detail'); }, 320);
      return;
    }
    rotate(v);
    if (from === 'detail' && v !== 'detail' && wide) setTimeout(() => { if (alive && view !== 'detail') setWide(false); }, 850);
  };
  // 进编辑态立刻还原，免得拖动 / 缩放时按加宽后的尺寸算布局
  const editMo = new MutationObserver(() => { if (document.body.classList.contains('edit')) { setFull(false); setWide(false); } });
  editMo.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  /* ---------- 正面：分组标签 + 列表 ---------- */
  let lastTime = '', editingTab = false, simShowUntil = 0;
  const curG = () => { const g = config.skGroup; return skGroups().includes(g) ? g : skGroups()[0]; };
  const renderMain = () => {
    if (editingTab) return;   // 正在给分组起名，15 秒刷新别把输入框冲掉
    if (spinning) { spinPending = true; return; }
    const g = curG();
    // 标题栏和分组标签没变（只是 15 秒刷新）就原地更新，不整块重画
    const sig = g + '|' + skGroups().join('|');
    if ($('.sk-groups', fMain) && fMain._sig === sig) {
      $('.sk-head .time', fMain).textContent = lastTime;
      renderList();
      return;
    }
    fMain._sig = sig;
    const keep = $('.sk-list', fMain) ? $('.sk-list', fMain).scrollTop : 0;
    const keepTabs = $('.sk-groups', fMain) ? $('.sk-groups', fMain).scrollLeft : 0;
    fMain.innerHTML = `
      <div class="sk-head"><span class="time">${esc(lastTime)}</span><span class="add" title="添加股票 / 币">＋</span></div>
      <div class="sk-groups">${skGroups().map(n => `<i data-g="${esc(n)}"${n === g ? ' class="on"' : ''} title="双击改名，右键删除">${esc(n)}</i>`).join('')}<i class="new" title="新建分组">＋</i></div>
      <div class="sk-lwrap"><div class="sk-list"></div></div>`;
    renderList();
    $('.sk-list', fMain).scrollTop = keep;
    const tabs = $('.sk-groups', fMain);
    tabs.scrollLeft = keepTabs;
    $('.add', fMain).onclick = openSearch;
    tabs.onwheel = e => { if (!e.deltaY) return; e.preventDefault(); tabs.scrollLeft += e.deltaY; };
    tabs.querySelectorAll('i[data-g]').forEach(t => {
      const n = t.dataset.g;
      // 切分组只转下面的列表，标签不重绘，所以双击任意分组都能改名
      t.onclick = e => {
        if (curG() === n || spinning) return;
        const order = skGroups();
        spinGroup(t, n, order.indexOf(n) > order.indexOf(curG()) ? 1 : -1);
      };
      t.ondblclick = () => editTab(t, n);
      t.oncontextmenu = e => {
        e.preventDefault(); e.stopPropagation();
        const items = [{ label: '改名', icon: 'edit', run: () => editTab(t, n) }];
        if (skGroups().length > 1) items.push({ label: '删除分组', icon: 'trash', danger: true, run: () => delGroup(n) });
        openListMenu(e.clientX, e.clientY, t, items);
      };
      t.onpointerdown = e => holdTab(e, t, tabs);
    });
    $('.new', tabs).onclick = e => editTab(e.currentTarget, '');
  };
  /* 长按分组标签（按住 450ms 不动）= 拿起来左右拖着换位置：越过旁边标签的中线就跟它换，旁边的滑过去让位；
   * 松手按新顺序存 config.stockGroups，这一下的 click 不算切分组。编辑态（拖的是整个模块）、只有一个分组时不管 */
  const SK_HOLD = 450;
  const holdTab = (e, t, tabs) => {
    if (e.button !== 0 || editingTab || spinning || document.body.classList.contains('edit') || skGroups().length < 2) return;
    const id = e.pointerId, x0 = e.clientX, y0 = e.clientY;
    let on = false, lastX = x0, grab = 0, raf = 0;
    const timer = setTimeout(() => {
      on = true; tap = null;   // tap：全局「短按桌面 = 最小化窗口」，长按拖动不算
      grab = x0 - t.getBoundingClientRect().left;
      try { t.setPointerCapture(id); } catch {}
      t.classList.add('lift'); tabs.classList.add('sorting');
    }, SK_HOLD);
    const follow = () => {
      raf = 0;
      t.style.transform = '';
      const others = [...tabs.querySelectorAll('i[data-g]')].filter(x => x !== t);
      const ref = others.find(x => { const r = x.getBoundingClientRect(); return lastX < r.left + r.width / 2; }) || $('.new', tabs);
      if (t.nextElementSibling !== ref) {
        // FLIP：记下换位前的位置，挪完 DOM 后让旁边的标签从旧位置滑过来
        const before = new Map(others.map(x => [x, x.getBoundingClientRect().left]));
        tabs.insertBefore(t, ref);
        others.forEach(x => {
          const d = before.get(x) - x.getBoundingClientRect().left;
          if (d) x.animate([{ transform: `translateX(${d}px)` }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
        });
      }
      t.style.transform = `translateX(${lastX - grab - t.getBoundingClientRect().left}px)`;
    };
    const move = ev => {
      if (ev.pointerId !== id) return;
      if (!on) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 6) end(ev); return; }   // 还没到时间就动了 = 普通点击 / 滚动
      ev.preventDefault();
      lastX = ev.clientX;
      if (!raf) raf = requestAnimationFrame(follow);
    };
    const end = ev => {
      if (ev.pointerId !== id) return;
      clearTimeout(timer); cancelAnimationFrame(raf);
      removeEventListener('pointermove', move, true);
      removeEventListener('pointerup', end, true);
      removeEventListener('pointercancel', end, true);
      if (!on) return;
      t.classList.remove('lift'); tabs.classList.remove('sorting');
      t.style.transform = '';
      const eat = ce => { ce.stopPropagation(); ce.preventDefault(); };
      addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', eat, true), 0);
      const order = [...tabs.querySelectorAll('i[data-g]')].map(x => x.dataset.g);
      if (order.join('|') === skGroups().join('|')) return;
      config.stockGroups = order;
      config.stockWatch.forEach(it => skSetGrps(it, skGrps(it)));   // 每只股票的 g 也按新顺序排
      fMain._sig = curG() + '|' + order.join('|');   // 标签已经是新顺序了，下次刷新不用整块重画
      saveSoon(['stockGroups', 'stockWatch']);
    };
    addEventListener('pointermove', move, true);
    addEventListener('pointerup', end, true);
    addEventListener('pointercancel', end, true);
  };
  /* 切分组的转场：标题栏和分组标签不动（高亮立刻挪到点的分组），只有下面的股票列表像立方体一样转 90°，
   * 转法和时长跟点股票进详情一样。往右边的分组切 = 向左转（新列表在右侧面），往左切 = 向右转。
   * 做法：在列表外层临时搭一个小立方体，旧列表放正面、新列表（事件已绑好）放侧面，转完只留新列表、拆掉立方体。
   * 转动中列表不响应点击，15 秒刷新推迟到转完 */
  let spinning = false, spinPending = false;
  const spinGroup = (t, n, dir) => {
    config.skGroup = n; saveSoon(['skGroup']);
    t.parentNode.querySelectorAll('i[data-g]').forEach(x => x.classList.toggle('on', x === t));
    t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const wrap = $('.sk-lwrap', fMain), oldL = $('.sk-list', wrap), top = oldL.scrollTop;
    const newL = document.createElement('div');
    newL.className = 'sk-list';
    renderList(newL);
    const half = wrap.clientWidth / 2, box = document.createElement('div');
    box.className = 'sk-lcube';
    wrap.style.perspective = half * 4 + 'px';
    oldL.style.transform = `rotateY(0deg) translateZ(${half}px)`;
    newL.style.transform = `rotateY(${dir * 90}deg) translateZ(${half}px)`;
    box.append(oldL, newL);
    wrap.append(box);
    oldL.scrollTop = top;
    spinning = true;
    wrap.classList.add('spinning');
    const anim = box.animate([{ transform: `translateZ(${-half}px) rotateY(0deg)` }, { transform: `translateZ(${-half}px) rotateY(${-dir * 90}deg)` }],
      { duration: 850, easing: 'cubic-bezier(.6,0,.25,1)', fill: 'forwards' });
    anim.onfinish = () => {
      newL.style.transform = '';
      wrap.replaceChildren(newL);
      wrap.style.perspective = '';
      wrap.classList.remove('spinning');
      spinning = false;
      if (spinPending && alive) { spinPending = false; renderMain(); }
    };
  };
  const renderList = (box = $('.sk-list', fMain)) => {
    const g = curG(), list = config.stockWatch.filter(it => skGrps(it).includes(g));
    // 列表最上面：这个分组所有模拟仓的总买入（「总」）、总盈亏（「起伏」）（不分币种，直接按数字加）。跟着列表一起转
    /* 起伏：分组里只要有一只设了模拟买入就显示。都填了金额 → 起伏金额 + 按金额算的比例；
     * 有只填买入价的 → 比例按每只的涨跌平均（每只一样权重），填了金额的那部分金额照样显示。「总」只统计填了金额的 */
    let buy = 0, pnl = 0, nAmt = 0, pcts = [];
    list.forEach(it => {
      const q = quotes.get(it.c), sum = skSimSum(g, it.c, q && q.price);
      if (!sum) return;
      if (sum.pct != null) pcts.push(sum.pct);
      if (sum.amt != null) { nAmt++; buy += sum.amt; pnl += sum.pnl || 0; }
    });
    const allAmt = pcts.length && nAmt === pcts.length;
    const pct = !pcts.length ? null : allAmt && buy ? pnl / buy * 100 : pcts.reduce((x, y) => x + y, 0) / pcts.length;
    const head = !pcts.length && !nAmt ? '' : `<div class="sk-simtot${Date.now() < simShowUntil ? ' show' : ''}">${nAmt ? `<span>总 <b>${skMoney(buy).replace(/^\+/, '')}</b></span>` : ''}<span>起伏 ${
      nAmt ? `<b class="${skCls(pnl)}">${skMoney(pnl)}</b>` : ''}${pct == null ? '' : `<b class="${skCls(pct)}">${nAmt ? '（' + skPct(pct) + '）' : skPct(pct)}</b>`}</span></div>`;
    const html = head + (list.length ? list.map(it => {
        const q = quotes.get(it.c), sum = skSimSum(g, it.c, q && q.price);
        return `<div class="sk-row" data-c="${esc(it.c)}">
          <div class="nm"><b>${esc((q && q.name) || it.n || skCode(it))}</b><small><i class="mk mk-${it.m}">${SK_MKT[it.m]}</i>${esc(skCode(it))}${
            !sum ? '' : sum.amt != null
              ? `<span class="sim ${sum.pnl == null ? 'flat' : skCls(sum.pnl)}" title="模拟持仓 ${skQty(sum.qty)} 股，成本 ${skPrice(it.m, sum.cost)}${sum.pct == null ? '' : '，' + skPct(sum.pct)}">盈亏 ${sum.pnl == null ? '--' : skMoney(sum.pnl)}</span>`
              : `<span class="sim ${sum.pct == null ? 'flat' : skCls(sum.pct)}" title="模拟买入价 ${skPrice(it.m, sum.cost)}">涨跌 ${sum.pct == null ? '--' : skPct(sum.pct)}</span>`}</small></div>
          <div class="p">${q ? skPrice(it.m, q.price) : '--'}${q && q.ext ? `<small class="ext" title="${esc(q.ext.time)}">${q.ext.label} <span class="${skCls(q.ext.pct)}">${skPrice(it.m, q.ext.price)} ${skPct(q.ext.pct)}</span></small>` : ''}</div>
          <div class="chg ${q ? skCls(q.pct) : 'flat'}">${q ? skPct(q.pct) : '--'}</div>
          <div class="del" title="移出「${esc(g)}」">✕</div></div>`;
      }).join('') : '<div class="empty">这个分组还没有股票，点右上角 ＋ 添加</div>');
    if (box._html === html) return;   // 15 秒刷新数据没变就不重画，免得一闪一闪
    box._html = html;
    box.innerHTML = html;
    box.querySelectorAll('.sk-row').forEach(r => r.onclick = e => {
      const it = config.stockWatch.find(x => x.c === r.dataset.c);
      if (!it) return;
      if (e.target.closest('.del')) {
        // ✕ 只移出当前分组（这个分组里它的模拟买入一起删）；它不在别的分组里了就从自选移除
        const g = curG(), rest = skGrps(it).filter(x => x !== g);
        skSetSims(g, it.c, []);
        if (rest.length) skSetGrps(it, rest);
        else { config.stockWatch = config.stockWatch.filter(x => x !== it); quotes.delete(it.c); }
        saveSoon(['stockWatch']); renderList(); return;
      }
      openDetail(it, 'main');
    });
  };

  // 分组标签原地变输入框：old 为空 = 新建，否则改名。回车 / 失焦提交，Esc 取消；空名、跟别的分组重名都算取消
  const editTab = (el, old) => {
    editingTab = true;
    el.classList.add('editing');
    el.innerHTML = `<input value="${esc(old)}" placeholder="分组名" maxlength="12">`;
    const inp = $('input', el);
    /* 先要键盘焦点、再聚焦输入框：双击 / 右键菜单点在标签上，不是点在输入框里，全局的 pointerdown 没替它要过焦点；
     * 输入框先聚焦、窗口后拿到焦点的话输入法挂不上，只能打英文 */
    let done = false;
    const go = () => { if (!done) { inp.focus(); inp.select(); } };
    Promise.resolve(desk.kbFocus()).then(go, go);
    const finish = ok => {
      if (done) return;
      done = true; editingTab = false;
      const n = inp.value.trim(), gs = skGroups();
      if (ok && n && n !== old && !gs.includes(n)) {
        if (!old) config.stockGroups = [...gs, n];
        else {
          config.stockGroups = gs.map(x => x === old ? n : x);
          config.stockWatch.forEach(it => { if (Array.isArray(it.g)) it.g = it.g.map(x => x === old ? n : x); });
          const sims = skSimAll();
          if (sims[old]) { const { [old]: v, ...rest } = sims; config.skSimG = { ...rest, [n]: v }; saveSoon(['skSimG']); }
        }
        if (!old || config.skGroup === old) config.skGroup = n;
        saveSoon(['stockGroups', 'stockWatch', 'skGroup']);
      }
      renderMain();
    };
    inp.onkeydown = e => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;   // 输入法还在组字：回车 / Esc 是给输入法的，不是提交
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    };
    inp.onblur = () => finish(true);
    inp.onclick = e => e.stopPropagation();
    inp.ondblclick = e => e.stopPropagation();
  };
  /* 删分组：右键分组标签 →「删除分组」（只剩一个分组时菜单里没有这项）。
   * 删掉后：这个分组的模拟买入一起删；只在这个分组里的股票从自选移除，同时在别的分组里的不受影响 */
  const delGroup = n => {
    if (skGroups().length <= 1) return;
    config.stockWatch = config.stockWatch.filter(it => { const l = skGrps(it).filter(x => x !== n); if (!l.length) return false; skSetGrps(it, l); return true; });
    config.stockGroups = skGroups().filter(x => x !== n);
    if (skSimAll()[n]) { const { [n]: _, ...rest } = skSimAll(); config.skSimG = rest; saveSoon(['skSimG']); }
    if (config.skGroup === n) config.skGroup = config.stockGroups[0];
    saveSoon(['stockGroups', 'stockWatch', 'skGroup']);
    renderMain();
  };

  const watchOf = it => config.stockWatch.find(x => x.c === it.c);
  const addTarget = () => curG();   // 在哪个分组里点的 ＋，就加到哪个分组
  // 加到分组 g：还没自选就新加一条；已经在别的分组里了就把 g 加进它的分组
  const addWatch = (q, g) => {
    g = g || curG();
    const w = watchOf(q);
    if (w) {
      if (!skGrps(w).includes(g)) { skSetGrps(w, [...skGrps(w), g]); saveSoon(['stockWatch']); }
      return;
    }
    config.stockWatch = [...config.stockWatch, { m: q.m, c: q.c, n: q.name || q.n || '', g: [g] }];
    saveSoon(['stockWatch']);
    if (q.price != null) quotes.set(q.c, q);
    loadQuotes();
  };

  const loadQuotes = async () => {
    try {
      // 从搜索页点进来、还没加自选的那只也要行情
      const extra = view === 'detail' && cur && !watchOf(cur) ? [cur] : [];
      const qs = await desk.stockQuotes([...config.stockWatch, ...extra].map(({ m, c }) => ({ m, c })));
      if (!alive) return;
      qs.forEach(q => quotes.set(q.c, q));
      // 名字回填（迁移来的美股没有中文名）
      let named = false;
      config.stockWatch.forEach(it => { const q = quotes.get(it.c); if (q && q.name && it.n !== q.name) { it.n = q.name; named = true; } });
      if (named) saveSoon(['stockWatch']);
      const d = new Date();
      lastTime = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} 更新`;
    } catch { lastTime = '行情获取失败'; }
    if (!alive) return;
    if (view !== 'search') renderMain();
    if (view === 'detail' && cur) { renderDetailHead(); renderSim(); }
  };

  /* ---------- 右侧面：详情 + K 线 ----------
   * from：从哪进来的（'main' 列表 / 'search' 搜索页），返回时回哪。从搜索页点进来的只是看看，不加自选，
   * 要加点模拟栏右边的「＋ 加自选」 */
  let detailFrom = 'main';
  const openDetail = (it, from) => {
    detailFrom = from || 'main';
    cur = watchOf(it) || { m: it.m, c: it.c, n: it.name || it.n || '' };
    if (it.price != null && !quotes.has(it.c)) quotes.set(it.c, it);
    const tfs = SK_TF[cur.m];
    tf = tfs.some(t => t[0] === (config.skTf || {})[cur.m]) ? config.skTf[cur.m] : '1d';
    fDet.innerHTML = `
      <div class="sk-dhead"><span class="back" title="返回（Esc）">‹</span><div class="hd"></div></div>
      <div class="sk-ext"></div>
      <div class="sk-stats"></div>
      <div class="sk-sim">
        <div class="sk-simbar"><div class="chips"></div><span class="sk-btn sim-add" title="填买入价和买入金额，K 线上画一条虚线，算盈亏（只记在当前分组）">＋ 模拟买入</span><span class="grp"></span></div>
        <div class="sk-simform" hidden>
          <label>买入价<input type="number" step="any" min="0" class="f-p"></label>
          <label>买入金额<input type="number" step="any" min="0" class="f-a" placeholder="可不填"></label>
          <span class="sk-btn pri f-ok">确定</span><span class="sk-btn f-del" hidden>删除</span><span class="sk-btn f-no">取消</span>
        </div>
      </div>
      <div class="sk-tfs">${tfs.map(([k, n]) => `<i data-v="${k}">${n}</i>`).join('')}</div>
      <div class="sk-chart"></div>
      <span class="sk-fs" title="全屏"><svg viewBox="0 0 24 24"><g class="in"><path d="M14 3h7v7M21 3l-7 7M10 21H3v-7M3 21l7-7"/></g><g class="out"><path d="M20 10h-6V4M14 10l7-7M4 14h6v6M10 14l-7 7"/></g></svg><em>全屏</em></span>`;
    $('.back', fDet).onclick = goBack;
    $('.sk-fs', fDet).onclick = () => setFull(!full);
    if (chart) chart.destroy();
    // 拖到最左边时图表自己来要更早的历史（按当前的股票和周期）
    chart = createStockChart($('.sk-chart', fDet), before => desk.stockKline({ m: cur.m, c: cur.c }, tf, before));
    fDet.querySelectorAll('.sk-tfs i').forEach(i => i.onclick = () => {
      if (tf === i.dataset.v) return;
      tf = i.dataset.v;
      config.skTf = { ...(config.skTf || {}), [cur.m]: tf }; saveSoon(['skTf']);
      markTf(); loadKline(false);
    });
    markTf();
    renderDetailHead();
    bindSimForm();
    renderSim();
    renderGrp();
    chart.clear('加载中…');
    turn('detail');
    loadKline(false);
    if (!quotes.has(cur.c)) setTimeout(loadQuotes, 0);   // 等 view 变成 detail 再取，才会带上这只
  };
  const goBack = () => {
    turn(detailFrom);
    if (detailFrom === 'search') refreshSearch(); else renderMain();
  };
  const markTf = () => fDet.querySelectorAll('.sk-tfs i').forEach(i => i.classList.toggle('on', i.dataset.v === tf));

  /* 模拟买入栏：每只股票在每个分组里只有一笔模拟买入（买入价 + 金额）。没有时按钮是「＋ 模拟买入」，
   * 有了就只显示这一笔（✕ 删，再点一次确认），按钮变成「修改」，改的是这一笔，不会再加新的。
   * 修改表单里也有「删除」。删后清掉 K 线虚线，列表的涨跌/起伏和「总」回列表时按新数据重画。
   * 老版本可能存了好几笔：显示时合成一笔（成本按股数加权、金额相加），一改就存成一笔。
   * 记录按当前分组存（skSimG[分组][代码]），换个分组进来是另一套；不跟自选绑：没加自选的也能先记 */
  const delSim = () => {
    const form = $('.sk-simform', fDet), add = $('.sim-add', fDet);
    skSetSims(curG(), cur.c, []);
    if (form && !form.hidden) { form.hidden = true; if (add) add.hidden = false; }
    renderSim();
    toast('已删除模拟买入');
  };
  const renderSim = () => {
    const it = cur, g = curG(), q = quotes.get(it.c), price = q && q.price, sum = skSimSum(g, it.c, price);
    const recTxt = !sum ? '' : sum.amt != null
      ? `买入 <b>${skPrice(it.m, sum.cost)}</b> · 金额 <b>${skMoney(sum.amt).replace(/^\+/, '')}</b>${
        sum.pnl == null ? '' : ` · 起伏 <b class="${skCls(sum.pnl)}">${skMoney(sum.pnl)}（${skPct(sum.pct)}）</b>`}`
      : `买入 <b>${skPrice(it.m, sum.cost)}</b>${sum.pct == null ? '' : ` · 涨跌 <b class="${skCls(sum.pct)}">${skPct(sum.pct)}</b>`}`;
    $('.chips', fDet).innerHTML = !sum ? `<span class="tip">「${esc(g)}」里的模拟买入：填买入价（金额可不填），K 线上画一条虚线</span>` :
      `<span class="rec"${sum.amt != null ? ` title="约 ${skQty(sum.qty)} 股"` : ''}><span class="txt">${recTxt}</span><i class="x" title="删除模拟买入">✕</i></span>`;
    const x = $('.chips .rec .x', fDet);
    if (x) x.onclick = () => {
      if (x.dataset.ok) { delSim(); return; }
      x.dataset.ok = '1';
      x.textContent = '删除';
      x.classList.add('on');
      x.title = '再点一次确认删除';
    };
    const add = $('.sim-add', fDet);
    add.textContent = sum ? '修改' : '＋ 模拟买入';
    add.title = sum ? '修改这笔模拟买入的价格和金额' : '填买入价（金额可不填，不填只算涨跌），K 线上画一条虚线（只记在当前分组）';
    if (chart) chart.setMarks(sum ? [{ p: sum.cost }] : []);
  };
  /* 已自选：详情页不再提供改分组入口（列表页就能管）。
   * 还没自选：「加到 当前分组」 */
  const renderGrp = () => {
    const w = watchOf(cur), box = $('.grp', fDet);
    if (!w) {
      box.innerHTML = `<span class="sk-btn pri add-w">＋ 加到「${esc(addTarget())}」</span>`;
      $('.add-w', box).onclick = () => { addWatch(cur, addTarget()); cur = watchOf(cur) || cur; renderGrp(); };
      return;
    }
    box.innerHTML = '';
  };
  const bindSimForm = () => {
    const form = $('.sk-simform', fDet), add = $('.sim-add', fDet), fP = $('.f-p', form), fA = $('.f-a', form), fDel = $('.f-del', form);
    const close = () => { form.hidden = true; add.hidden = false; };
    add.onclick = () => {
      // 已经有了就带出原来的价格和金额来改；没有就默认现价
      const q = quotes.get(cur.c), sum = skSimSum(curG(), cur.c, null), fix = v => +v.toFixed(skDec(cur.m, Math.abs(v)));
      fP.value = sum ? fix(sum.cost) : q && q.price != null ? fix(q.price) : '';
      fA.value = sum && sum.amt != null ? +sum.amt.toFixed(2) : '';
      if (fDel) fDel.hidden = !sum;
      form.hidden = false; add.hidden = true;
      fP.focus(); fP.select();
    };
    if (fDel) fDel.onclick = () => delSim();
    $('.f-no', form).onclick = close;
    $('.f-ok', form).onclick = () => {
      const p = +fP.value, a = +fA.value;
      if (!(p > 0)) return fP.focus();
      if (fA.value.trim() && !(a > 0)) return fA.focus();
      // 金额可不填：不填就只记买入价、只算涨跌；填了股数按 金额 / 买入价 折算（可以是小数），算盈亏金额。只存一笔，有旧的就覆盖
      skSetSims(curG(), cur.c, [a > 0 ? { id: Date.now(), p, a, q: a / p } : { id: Date.now(), p }]);
      close(); renderSim();
    };
    form.onkeydown = e => {
      e.stopPropagation();   // Esc 只关表单，不退出详情
      if (e.key === 'Enter') $('.f-ok', form).click();
      if (e.key === 'Escape') close();
    };
  };

  const renderDetailHead = () => {
    const it = cur, q = quotes.get(it.c), cr = it.m === 'crypto';
    $('.hd', fDet).innerHTML = `
      <div class="nm"><b>${esc((q && q.name) || it.n || skCode(it))}</b><small><i class="mk mk-${it.m}">${SK_MKT[it.m]}</i>${esc(skCode(it))}${q && q.time ? ' · ' + esc(q.time) : ''}</small></div>
      <div class="px ${q ? skCls(q.pct) : ''}"><b>${q ? skPrice(it.m, q.price) : '--'}</b>
        <span>${q ? (q.chg > 0 ? '+' : '') + skPrice(it.m, q.chg) + '&nbsp;&nbsp;' + skPct(q.pct) : ''}</span></div>`;
    // 美股盘前 / 盘后：单独一行，跟收盘价分开
    $('.sk-ext', fDet).innerHTML = q && q.ext ? `<span class="lb">${q.ext.label}</span>
      <b class="${skCls(q.ext.pct)}">${skPrice(it.m, q.ext.price)}</b>
      <span class="${skCls(q.ext.pct)}">${(q.ext.chg > 0 ? '+' : '') + skPrice(it.m, q.ext.chg)}&nbsp;&nbsp;${skPct(q.ext.pct)}</span>
      <span class="tm">${esc(q.ext.time)}</span>` : '';
    const s = (k, v, x) => `<div${x ? ' class="x"' : ''}><span>${k}</span><b>${v}</b></div>`;
    // x：只在全屏时显示的扩展指标（行情里没有的就不列）
    const amp = q && (q.amp || (q.prev && q.high && q.low ? (q.high - q.low) / q.prev * 100 : null));
    const ext = q ? [
      ['振幅', amp && amp.toFixed(2) + '%'], ['换手率', q.turnover && q.turnover.toFixed(2) + '%'], ['量比', q.volRatio && q.volRatio.toFixed(2)],
      ['市盈率', q.pe && q.pe.toFixed(2)], ['市净率', q.pb && q.pb.toFixed(2)],
      ['总市值', q.mcap && skBig(q.mcap)], ['流通市值', q.floatCap && skBig(q.floatCap)],
      ['涨停', q.limUp && skPrice(it.m, q.limUp)], ['跌停', q.limDown && skPrice(it.m, q.limDown)],
      ['52周高', q.hi52 && skPrice(it.m, q.hi52)], ['52周低', q.lo52 && skPrice(it.m, q.lo52)],
    ].filter(([, v]) => v).map(([k, v]) => s(k, v, true)) : [];
    $('.sk-stats', fDet).innerHTML = q ? [
      s(cr ? '24h高' : '最高', skPrice(it.m, q.high)), s(cr ? '24h低' : '最低', skPrice(it.m, q.low)),
      s(cr ? '24h开' : '今开', skPrice(it.m, q.open)), s(cr ? '前收' : '昨收', skPrice(it.m, q.prev)),
      s(cr ? '24h量' : '成交量', skBig(q.vol) + (q.volUnit || '')), s(cr ? '24h额' : '成交额', skBig(q.amount)),
      ...ext,
    ].join('') : '';
  };

  let kseq = 0;
  const loadKline = async keepView => {
    const my = ++kseq, it = cur, t = tf;
    try {
      const d = await desk.stockKline({ m: it.m, c: it.c }, t);
      if (!alive || my !== kseq || cur !== it || tf !== t) return;
      const q = quotes.get(it.c), last = d.bars[d.bars.length - 1];
      const p = last ? last.c : q ? q.price : 1;
      chart.set(d, { dec: skDec(it.m, p), prev: q && q.prev, session: SK_SESSION[it.m], volUnit: it.m === 'cn' ? '手' : '',
        empty: t === 'min' ? '今天还没有分时数据（未开盘 / 休市）' : '暂无数据' }, keepView);
    } catch (e) {
      if (alive && my === kseq && !keepView) chart.clear('K 线获取失败：' + String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };

  /* ---------- 左侧面：搜索添加 ----------
   * 点行 = 打开详情看看（返回回到这里），点行尾 ＋ = 加进当前所在的分组（在「全部」里就加到「默认」），加完留在本页可以接着加。
   * 已经在别的分组里的股票照样显示 ＋，点了就同时进这个分组 */
  let refreshSearch = () => {};
  const openSearch = () => {
    const addG = addTarget();
    fSearch.innerHTML = `
      <div class="sk-shead"><span class="back">‹ 返回</span><span class="title">添加到「${esc(addG)}」</span><span></span></div>
      <div class="wx-search"><span class="ic">🔍</span><input placeholder="名称 / 代码 / 拼音，如 茅台、00700、AAPL、BTC"></div>
      <div class="sk-results"></div>`;
    $('.back', fSearch).onclick = () => { turn('main'); renderMain(); };
    const inp = $('input', fSearch), res = $('.sk-results', fSearch);
    let found = [], foundTitle = '';
    // ✓ = 已经在「加到」选中的那个分组里；在自选但不在这个分组的照样显示 ＋，点了就加进这个分组
    const has = it => { const w = watchOf(it); return !!w && skGrps(w).includes(addG); };
    const tip = it => { const w = watchOf(it); return has(it) ? `已在「${addG}」` : w ? `已在「${skGrps(w).join('、')}」，点击再加到「${addG}」` : `加到「${addG}」`; };
    const show = (list, title) => {
      found = list; foundTitle = title;
      res.innerHTML = (title ? `<div class="hint">${title}</div>` : '') + list.map((q, k) => `
        <div class="sk-res ${has(q) ? 'added' : ''}" data-k="${k}">
          <div class="nm"><b>${esc(q.name || q.n || skCode(q))}</b><small><i class="mk mk-${q.m}">${SK_MKT[q.m]}</i>${esc(skCode(q))}</small></div>
          ${q.price != null ? `<div class="p">${skPrice(q.m, q.price)}</div><div class="chg ${skCls(q.pct)}">${skPct(q.pct)}</div>` : '<div></div><div></div>'}
          <div class="st" title="${esc(tip(q))}">${has(q) ? '✓' : '＋'}</div></div>`).join('');
      res.querySelectorAll('.sk-res').forEach(r => r.onclick = e => {
        const q = found[+r.dataset.k];
        if (!e.target.closest('.st')) return openDetail(q, 'search');
        if (has(q)) return;
        addWatch(q, addG);
        r.classList.add('added', 'fresh');
        const st = $('.st', r); st.textContent = '✓'; st.title = tip(q);
      });
    };
    refreshSearch = () => { if (res.querySelector('.sk-res')) show(found, foundTitle); };
    show(SK_PICKS, '常用');
    let timer = null, qn = 0;
    inp.oninput = () => {
      clearTimeout(timer);
      const v = inp.value.trim();
      if (!v) { qn++; return show(SK_PICKS, '常用'); }
      res.innerHTML = '<div class="hint">搜索中…</div>';
      timer = setTimeout(async () => {
        const my = ++qn;
        let list;
        try { list = await desk.stockSearch(v); } catch { if (my === qn) res.innerHTML = '<div class="hint">搜索失败，检查网络</div>'; return; }
        if (my !== qn) return;
        if (list.length) show(list);
        else res.innerHTML = '<div class="hint">没找到。A股输 6 位代码，港股 5 位，美股输字母代码，币输币名（如 SOL）</div>';
      }, 300);
    };
    inp.onkeydown = e => {
      if (e.key === 'Escape') { turn('main'); renderMain(); }
      // 回车 = 打开第一条的详情（跟点行一样只看不加）
      if (e.key === 'Enter' && found.length && res.querySelector('.sk-res')) openDetail(found[0], 'search');
    };
    turn('search');
    setTimeout(() => inp.focus(), 450);   // 等转到一半再聚焦
  };

  // Esc 从详情页返回（来自搜索页就回搜索页）
  const onKey = e => { if (e.key === 'Escape' && view === 'detail' && !document.body.classList.contains('edit')) full ? setFull(false) : goBack(); };
  addEventListener('keydown', onKey);

  renderMain();
  // 分组标签那排自己横向滚，这里不管
  cubeWheel(body, e => e.target.closest('.sk-groups') ? null : view === 'main' ? $('.sk-list', fMain) : view === 'search' ? $('.sk-results', fSearch) : null);
  /* 分组的「总 / 起伏」比较敏感，平时收起来：列表已经在最顶上还继续往上滚（累计一小段，防误触）才露出来，4 秒后自己收回去。
   * 往下滚就把累计清零；15 秒刷新重画时按 simShowUntil 保持露出 / 收起 */
  let upAcc = 0, upTimer = null;
  body.addEventListener('wheel', e => {
    if (view !== 'main' || e.ctrlKey || e.target.closest('.sk-groups')) return;
    const l = $('.sk-list', fMain);
    if (!l || e.deltaY >= 0 || l.scrollTop > 0) { upAcc = 0; return; }
    upAcc += -e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    if (upAcc < 200) return;
    upAcc = 0;
    simShowUntil = Date.now() + 4000;
    fMain.querySelectorAll('.sk-simtot').forEach(x => x.classList.add('show'));
    clearTimeout(upTimer);
    upTimer = setTimeout(() => { simShowUntil = 0; fMain.querySelectorAll('.sk-simtot').forEach(x => x.classList.remove('show')); }, 4000);
  }, { passive: true });
  loadQuotes();
  // 列表 15 秒刷新；详情页的 K 线：分钟级 15 秒一次，日线以上 60 秒一次
  let tick = 0;
  const timer = setInterval(() => {
    tick++;
    loadQuotes();
    if (view === 'detail' && cur && (['min', '1m', '30m', '1h'].includes(tf) || tick % 4 === 0)) loadKline(true);
  }, 15 * 1000);
  return () => { alive = false; cancelAnimationFrame(glassRaf); clearInterval(timer); clearTimeout(upTimer); clearTimeout(wideTimer); clearTimeout(fullTimer); ro.disconnect(); editMo.disconnect(); removeEventListener('keydown', onKey); if (chart) chart.destroy(); };
}

/* ===================== 经济指标 =====================
 * 正面 = 一块大玻璃面板，里面一格一个指标（名字 + 单位 | 现价 + 涨跌幅）；点「＋」向左转到添加页（立方体右侧面），
 * 添加页 = 常用指标分组 + 搜索（指数 / 股票 / 币走股票模块的搜索）。
 * 指标存在 config.econWatch = [{ s: 'stock'|'sina'|'oil', c, m?, g?, n: 显示名, u?: 单位 }]，s/c/m/g 含义见 data.js 的 econ()。
 * 油价按省份（config.econProv = { name, c }，第一次按 IP 自动定位）；网页上只有现价，
 * 调价前的价格自己记在 config.econOil = { id: { p, prev } }，见过一次调价之后才有涨跌幅。
 * 外观：config.econCols 列数（0 = 自动），config.econTheme 主题（heat 热力 / ink 墨黑 / paper 纸白 / glass 玻璃）
 * 点某个方块 → 向右转到左侧面的详情（价格 + 走势 K 线，右下角可全屏）。模块太矮 / 太窄时先往下拉高、再左右加宽，
 * 尺寸够了才转过去；回来时反过来：先转回、再收窄、再缩矮。周期记在 config.ecTf = { 来源类别: tf } */
/* ===================== 模块设置条（通用） =====================
 * 模块自己的设置（主题、列数、添加…）一律放这里：挂在模块外面，默认在下方，下面放不下放上方，
 * 上下都放不下（模块几乎占满整屏高）才浮在模块底部。只在编辑态出现，不占模块大小。
 * 用法：const { el, place, dispose } = modCfg(body)；往 el 里填内容后调 place()，卸载时 dispose()。
 * 注意 el 是 body 的子节点，模块重画内容时别整个覆盖 body.innerHTML。 */
function modCfg(body) {
  const el = document.createElement('div');
  el.className = 'ec-cfg mod-cfg edit-live';
  body.appendChild(el);
  const place = () => {
    const r = body.getBoundingClientRect(), h = el.offsetHeight + 16;
    const below = r.bottom + h <= innerHeight, above = !below && r.top - h >= 0;
    el.classList.toggle('above', above);
    el.classList.toggle('inside', !below && !above);
  };
  // 进出编辑态、拖动 / 缩放模块时重新判断（隐藏时量不到高度，等显示出来的下一帧再量）
  const mo = new MutationObserver(() => requestAnimationFrame(place));
  mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  mo.observe(body.parentNode, { attributes: true, attributeFilter: ['style'] });
  return { el, place, dispose: () => mo.disconnect() };
}

/* ===================== 多面旋转（通用） =====================
 * stage = .stage，里面第一个子元素是 .cube，faces = cube 里的 .face。面平均排在一圈上：
 * 4 面是立方体，5 面以上是棱柱（面心到轴的距离 = 宽/2 ÷ tan(π/n)）；2、3 面也按 90° 排，转起来跟其它模块的立方体一样。
 * turn(i)：转到第 i 面，满一圈（≥4 面）时走最近的方向；step(±1)：往后 / 往前转一面，可以一直转下去（壁纸用）。
 * 面的 transform 由这里写在行内，覆盖 .face:nth-child(n) 的通用规则。 */
function spinner(stage, faces) {
  const cube = stage.firstElementChild, n = faces.length, ring = Math.max(n, 4), deg = 360 / ring;
  faces.forEach((f, i) => { f.style.transform = `rotateY(${deg * i}deg) translateZ(var(--half,600px))`; });
  const ro = new ResizeObserver(() => stage.style.setProperty('--half', stage.clientWidth / 2 / Math.tan(Math.PI / ring) + 'px'));
  ro.observe(stage);
  let rot = 0, cur = 0;
  const go = (to, i, anim) => {
    rot = to; cur = i;
    if (!anim) cube.style.transition = 'none';
    cube.style.setProperty('--rot', rot + 'deg');
    faces.forEach((f, j) => f.classList.toggle('front', j === i));
    if (!anim) requestAnimationFrame(() => requestAnimationFrame(() => cube.style.transition = ''));
  };
  return {
    get index() { return cur; },
    turn(i, anim = true) {
      let to = -deg * i;
      if (n >= 4) to += Math.round((rot - to) / 360) * 360;
      go(to, i, anim);
    },
    step(d, anim = true) { go(rot - deg * d, ((cur + d) % n + n) % n, anim); },
    dispose: () => ro.disconnect(),
  };
}

const EC_CATALOG = [
  ['指数', [
    { s: 'stock', m: 'cn', c: 'sh000001', n: '上证指数' }, { s: 'stock', m: 'cn', c: 'sz399001', n: '深证成指' },
    { s: 'stock', m: 'cn', c: 'sz399006', n: '创业板指' }, { s: 'stock', m: 'cn', c: 'sh000300', n: '沪深300' },
    { s: 'stock', m: 'hk', c: 'hkHSI', n: '恒生指数' }, { s: 'stock', m: 'us', c: 'us.IXIC', n: '纳斯达克' },
    { s: 'stock', m: 'us', c: 'us.DJI', n: '道琼斯' }, { s: 'stock', m: 'us', c: 'us.INX', n: '标普500' },
  ]],
  ['贵金属', [
    { s: 'sina', c: 'hf_XAU', n: '黄金', u: '伦敦金 · 美元/盎司' }, { s: 'sina', c: 'gds_AU9999', n: '上海金', u: 'Au99.99 · 元/克' },
    { s: 'sina', c: 'nf_AU0', n: '黄金连续', u: '沪金 AU0 · 元/克' },
    { s: 'sina', c: 'hf_GC', n: '纽约黄金', u: 'COMEX · 美元/盎司' }, { s: 'sina', c: 'hf_XAG', n: '白银', u: '伦敦银 · 美元/盎司' },
  ]],
  ['能源', [
    { s: 'oil', g: '92', n: '92汽油', u: '元/升' }, { s: 'oil', g: '95', n: '95汽油', u: '元/升' },
    { s: 'oil', g: '98', n: '98汽油', u: '元/升' }, { s: 'oil', g: '0', n: '0#柴油', u: '元/升' },
    { s: 'sina', c: 'hf_CL', n: 'WTI原油', u: '美元/桶' }, { s: 'sina', c: 'hf_OIL', n: '布伦特原油', u: '美元/桶' },
    { s: 'sina', c: 'hf_NG', n: '天然气', u: 'NYMEX · 美元/百万英热' },
  ]],
  ['外汇', [
    { s: 'sina', c: 'fx_susdcny', n: '美元/人民币', u: '在岸' }, { s: 'sina', c: 'DINIW', n: '美元指数' },
    { s: 'sina', c: 'fx_seurusd', n: '欧元/美元' }, { s: 'sina', c: 'fx_susdjpy', n: '美元/日元' },
  ]],
  ['其他', [
    { s: 'sina', c: 'hf_HG', n: '铜', u: 'COMEX · 美分/磅' }, { s: 'stock', m: 'crypto', c: 'BTCUSDT', n: '比特币', u: 'USDT' },
  ]],
];
const EC_PROVS = ['北京', '天津', '上海', '重庆', '河北', '山西', '内蒙古', '辽宁', '吉林', '黑龙江', '江苏', '浙江', '安徽', '福建', '江西', '山东',
  '河南', '湖北', '湖南', '广东', '广西', '海南', '四川', '贵州', '云南', '西藏', '陕西', '甘肃', '青海', '宁夏', '新疆'];
const EC_PROV_SLUG = { 北京: 'beijing', 上海: 'shanghai', 天津: 'tianjin', 重庆: 'chongqing', 河北: 'hebei', 山西: 'shanxi', 内蒙古: 'neimenggu',
  辽宁: 'liaoning', 吉林: 'jilin', 黑龙江: 'heilongjiang', 江苏: 'jiangsu', 浙江: 'zhejiang', 安徽: 'anhui', 福建: 'fujian', 江西: 'jiangxi',
  山东: 'shandong', 河南: 'henan', 湖北: 'hubei', 湖南: 'hunan', 广东: 'guangdong', 广西: 'guangxi', 海南: 'hainan', 四川: 'sichuan',
  贵州: 'guizhou', 云南: 'yunnan', 西藏: 'xizang', 陕西: 'shanxi-3', 甘肃: 'gansu', 青海: 'qinghai', 宁夏: 'ningxia', 新疆: 'xinjiang' };
const ecFind = (s, c, g) => EC_CATALOG.flatMap(x => x[1]).find(x => x.s === s && (s === 'oil' ? x.g === g : x.c === c));
const EC_DEFAULT = [ecFind('stock', 'sh000001'), ecFind('stock', 'us.IXIC'), ecFind('sina', 'hf_XAU'), ecFind('oil', null, '92'),
  ecFind('sina', 'fx_susdcny'), ecFind('sina', 'hf_CL')];
const EC_THEMES = [['heat', '热力'], ['ink', '墨黑'], ['paper', '纸白'], ['glass', '玻璃']];
const EC_COLS = [[0, '自动'], [1, '1'], [2, '2'], [3, '3'], [4, '4']];
const ecId = it => it.s === 'oil' ? `oil:${it.c}:${it.g}` : `${it.s}:${it.c}`;
// 同一个指标（不看省份）：添加页里判断「已添加」用
const ecSame = (a, b) => a.s === b.s && (a.s === 'oil' ? a.g === b.g : a.c === b.c);
const ecDec = (it, p) => it.s === 'stock' ? skDec(it.m, Math.abs(p)) : /^fx_/.test(it.c) ? 4 : 2;
const ecPrice = (it, p) => p == null ? '--' : p.toLocaleString('en-US', { minimumFractionDigits: ecDec(it, p), maximumFractionDigits: ecDec(it, p) });
const ecUnit = it => it.s === 'oil' ? `${(config.econProv || {}).name || ''} · 元/升` : it.u || (it.s === 'stock' ? skCode(it) : '');
// 详情页走势的周期：股票同股票模块；新浪的期货 / 外汇有 30 分钟、1 小时、日周月，美元指数只有日线；
// 油价是历次调价（98# 没有历史）；上海金没有走势
const EC_TF_SINA = [['30m', '30分钟'], ['1h', '1小时'], ['1d', '日K'], ['1w', '周K'], ['1M', '月K']];
const EC_TF_OIL = [['1y', '近一年'], ['all', '2009 年至今'], ['adj', '每次调价']];
const ecKind = it => it.s === 'stock' ? it.m : it.s === 'oil' ? 'oil' : it.s !== 'sina' ? '' : /^(nf|hf|fx)_/.test(it.c) ? it.c.slice(0, 2) : it.c === 'DINIW' ? 'DINIW' : '';
const ecTfs = it => it.s === 'stock' ? SK_TF[it.m] : it.s === 'oil' ? (it.g === '98' ? [] : EC_TF_OIL)
  : ['nf', 'hf', 'fx'].includes(ecKind(it)) ? EC_TF_SINA : ecKind(it) === 'DINIW' ? EC_TF_SINA.slice(2) : [];

async function ecInit() {
  if (!config.econProv) {
    config.econProv = (await desk.econProvince().catch(() => null)) || { name: '北京', c: 'beijing' };
    saveSoon(['econProv']);
  }
  if (!config.econWatch) {
    config.econWatch = EC_DEFAULT.map(x => x.s === 'oil' ? { ...x, c: config.econProv.c } : { ...x });
    saveSoon(['econWatch']);
  }
}

function mountEcon(body) {
  let alive = true, view = 'main', cur = null, tf = null, chart = null;
  const quotes = new Map();   // id → 行情

  // 列数 / 主题 / 添加 的工具条挂在模块外面（modCfg），只在编辑态显示，不占模块大小
  body.innerHTML = `<div class="stage"><div class="cube">
    <div class="face f-main front"></div><div class="face f-add edit-live"></div><div class="face f-detail"></div></div></div>`;
  const { el: cfg, place: placeCfg, dispose: disposeCfg } = modCfg(body);
  const stage = $('.stage', body), cube = $('.cube', body);
  const fMain = $('.f-main', body), fAdd = $('.f-add', body), fDet = $('.f-detail', body);
  const setHalf = () => stage.style.setProperty('--half', stage.clientWidth / 2 + 'px');
  const ro = new ResizeObserver(setHalf);
  ro.observe(stage); setHalf();
  // 添加页在右侧面（向左转 -90°），详情在左侧面（向右转 +90°）
  const rotate = v => {
    view = v;
    cube.style.setProperty('--rot', v === 'add' ? '-90deg' : v === 'detail' ? '90deg' : '0deg');
    fMain.classList.toggle('front', v === 'main');
    fAdd.classList.toggle('front', v === 'add');
    fDet.classList.toggle('front', v === 'detail');
  };

  /* 详情页展开：先往下拉高到够放走势图（下面放不下就往上挪），再左右加宽到 高 × 1.6（最多屏宽 60%，
   * 模块在右半屏往左长、左半屏往右长），每步 0.32s，都够了才转过去。只改元素样式，不动保存的布局。
   * 动画期间立方体转动过渡关掉（--half 在变，面会错位） */
  const modEl = body.parentNode, STEP = 320;
  let grown = null, growTimers = [];
  const later = (fn, ms) => growTimers.push(setTimeout(fn, ms));
  const stopTimers = () => { growTimers.forEach(clearTimeout); growTimers = []; };
  const resizing = on => { stage.classList.toggle('resizing', on); modEl.classList.toggle('sk-resize', on); };
  const grow = () => {   // 返回要等多少毫秒再转
    const p = config.layout && config.layout.econ;
    if (!p || grown) return 0;
    const W = innerWidth, H = innerHeight;
    const x = p.x / 100 * W, y = p.y / 100 * H, w = p.w / 100 * W, h = p.h / 100 * H;
    const nh = Math.max(Math.min(Math.max(h, 440), H - 16), h), nw = Math.max(Math.min(Math.max(w, nh * 1.6), W * 0.6), w);
    const tall = nh > h + 20, wide = nw > w + 20;
    if (!tall && !wide) return 0;
    stopTimers();
    grown = { tall, wide };
    resizing(true);
    modEl.style.zIndex = 20;
    let t = 0;
    if (tall) { Object.assign(modEl.style, { top: clamp(y, 8, H - nh - 8) / H * 100 + '%', height: nh / H * 100 + '%' }); t += STEP; }
    if (wide) {
      const nx = clamp(x + w / 2 > W / 2 ? x + w - nw : x, 8, W - nw - 8);
      later(() => Object.assign(modEl.style, { left: nx / W * 100 + '%', width: nw / W * 100 + '%' }), t);
      t += STEP;
    }
    later(() => resizing(false), t);
    return t;
  };
  // 收回：先收窄再缩矮（跟展开反着来）；now = 立刻还原不要动画（进编辑态）
  const shrink = now => {
    const p = config.layout && config.layout.econ;
    if (!grown || !p) return;
    const g = grown;
    grown = null;
    stopTimers();
    if (now) { place(modEl, p); modEl.style.zIndex = ''; resizing(false); return; }
    resizing(true);
    let t = 0;
    if (g.wide) { Object.assign(modEl.style, { left: p.x + '%', width: p.w + '%' }); t += STEP; }
    if (g.tall) { later(() => Object.assign(modEl.style, { top: p.y + '%', height: p.h + '%' }), t); t += STEP; }
    later(() => { resizing(false); modEl.style.zIndex = ''; }, t);
  };
  /* 全屏：同股票模块，详情页右下角按钮，从当前位置动画铺满整个窗口；再点 / Esc / 返回 还原 */
  let full = false, fullPrev = null, fullTimer = null;
  const setFull = on => {
    if (on === full) return;
    full = on;
    stage.classList.add('resizing');
    modEl.classList.add('sk-zoom');
    modEl.classList.toggle('sk-full', on);
    const btn = $('.sk-fs', fDet);
    if (btn) { btn.title = on ? '退出全屏（Esc）' : '全屏'; $('em', btn).textContent = on ? '退出全屏' : '全屏'; }
    if (chart) chart.setBig(on);
    if (on) {
      const st = modEl.style;
      fullPrev = { left: st.left, top: st.top, width: st.width, height: st.height, zIndex: st.zIndex };
      Object.assign(st, { left: '0%', top: '0%', width: '100%', height: '100%', zIndex: 40 });
    } else if (fullPrev) Object.assign(modEl.style, fullPrev);
    clearTimeout(fullTimer);
    fullTimer = setTimeout(() => { stage.classList.remove('resizing'); modEl.classList.remove('sk-zoom'); }, 460);
  };
  const turn = v => {
    const from = view;
    if (full && v !== 'detail') { setFull(false); setTimeout(() => { if (alive && !full) turn(v); }, 460); return; }
    if (v === 'detail' && !document.body.classList.contains('edit')) {
      const wait = grow();
      if (wait) { view = v; later(() => { if (alive && view === 'detail') rotate('detail'); }, wait + 20); return; }
    }
    rotate(v);
    if (from === 'detail' && v !== 'detail' && grown) later(() => { if (alive && view !== 'detail') shrink(); }, 850);
  };
  // 进编辑态：详情页直接还原并转回正面，免得拖动 / 缩放时按展开后的尺寸算布局
  const editMo = new MutationObserver(() => {
    if (!document.body.classList.contains('edit')) return;
    if (full) {
      full = false; clearTimeout(fullTimer);
      modEl.classList.remove('sk-full', 'sk-zoom'); stage.classList.remove('resizing');
      if (chart) chart.setBig(false);
      if (fullPrev) Object.assign(modEl.style, fullPrev);
    }
    shrink(true);
    if (view === 'detail') rotate('main');
  });
  editMo.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  /* ---------- 正面：小方块网格，列数可选（自动 = 按模块宽度排），按住拖动换位置 ---------- */
  let dragging = null;
  const renderMain = () => {
    if (dragging) return;   // 拖动中不重建 DOM，松手后会重画
    const list = config.econWatch || [];
    const theme = config.econTheme || 'heat', cols = config.econCols || 0;
    body.dataset.theme = theme;
    const keep = $('.ec-grid', fMain) ? $('.ec-grid', fMain).scrollTop : 0;
    const seg = (key, opts, cur) => `<div class="ec-seg" data-key="${key}">${opts.map(([v, n]) => `<i data-v="${v}" class="${v === cur ? 'on' : ''}">${n}</i>`).join('')}</div>`;
    cfg.innerHTML = `<span>列数</span>${seg('econCols', EC_COLS, cols)}<span>主题</span>${seg('econTheme', EC_THEMES, theme)}
      <span class="plus">＋ 添加指标</span>`;
    placeCfg();
    fMain.innerHTML = `
      <div class="ec-grid" style="grid-template-columns:${cols ? `repeat(${cols},minmax(0,1fr))` : 'repeat(auto-fill,minmax(140px,1fr))'}">${list.length ? list.map((it, k) => {
        const q = quotes.get(ecId(it));
        const pct = q && !q.noPrev ? q.pct : null, cls = pct == null ? 'flat' : skCls(pct);
        const tip = !q ? '' : it.s === 'oil' ? `${q.sub || ''}${q.noPrev ? '（涨跌幅要等看到一次调价后才有）' : ''}` : `${q.name}${q.time ? ' · ' + q.time : ''}`;
        return `<div class="ec-tile ${cls}" data-k="${k}" style="--i:${pct == null ? 0 : Math.min(Math.abs(pct) / 3, 1).toFixed(2)}" title="${esc(tip)}">
          <div class="top"><b class="nm">${esc(it.n || (q && q.name) || '')}</b><span class="pc">${pct == null ? '--' : skPct(pct)}</span></div>
          <div class="px">${q ? ecPrice(it, q.price) : '--'}</div>
          <small>${esc(ecUnit(it) + (it.s === 'oil' && q && q.time ? ' · ' + q.time : ''))}</small>
          <div class="del" title="移除">✕</div></div>`;
      }).join('') : '<div class="empty">还没有指标。长按桌面进入编辑态，点模块旁的「＋ 添加指标」</div>'}</div>`;
    const grid = $('.ec-grid', fMain);
    grid.scrollTop = keep;
    $('.plus', cfg).onclick = openAdd;
    cfg.querySelectorAll('.ec-seg i').forEach(i => i.onclick = () => {
      const key = i.parentNode.dataset.key;
      config[key] = key === 'econCols' ? +i.dataset.v : i.dataset.v; saveSoon([key]);
      renderMain();
    });
    fMain.querySelectorAll('.ec-tile .del').forEach(d => d.onclick = () => {
      const it = config.econWatch[+d.closest('.ec-tile').dataset.k];
      config.econWatch = config.econWatch.filter(x => x !== it); saveSoon(['econWatch']);
      renderMain();
    });
    grid.onpointerdown = e => startDrag(e, grid);
    // 点一下（不是拖完松手）→ 详情
    grid.onclick = e => {
      const t = e.target.closest('.ec-tile');
      if (!t || e.target.closest('.del') || Date.now() - dragEnd < 300 || document.body.classList.contains('edit')) return;
      const it = config.econWatch[+t.dataset.k];
      if (it) openDetail(it);
    };
  };
  let dragEnd = 0;

  // 拖动：被拖的方块跟着鼠标走，经过别的方块就把它插到那个位置，其余方块用 FLIP 动画滑过去
  const startDrag = (e, grid) => {
    const t = e.target.closest('.ec-tile');
    if (!t || e.button !== 0 || e.target.closest('.del')) return;
    const r0 = t.getBoundingClientRect(), gx = e.clientX - r0.left, gy = e.clientY - r0.top;
    let started = false;
    const flip = change => {
      const others = [...grid.querySelectorAll('.ec-tile')].filter(x => x !== t);
      const before = new Map(others.map(x => [x, x.getBoundingClientRect()]));
      change();
      others.forEach(x => {
        const a = before.get(x), b = x.getBoundingClientRect();
        if (a.left === b.left && a.top === b.top) return;
        x.style.transition = 'none';
        x.style.transform = `translate(${a.left - b.left}px,${a.top - b.top}px)`;
        void x.offsetWidth;
        x.style.transition = 'transform .22s ease';
        x.style.transform = '';
        x.dataset.anim = Date.now();
      });
    };
    const follow = ev => {
      t.style.transform = 'none';
      const r = t.getBoundingClientRect();
      t.style.transform = `translate(${ev.clientX - gx - r.left}px,${ev.clientY - gy - r.top}px) scale(1.05)`;
    };
    const move = ev => {
      if (!started) {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 6) return;
        started = true; dragging = t; t.classList.add('dragging');
      }
      const over = [...grid.querySelectorAll('.ec-tile')].find(x => {
        if (x === t || Date.now() - (+x.dataset.anim || 0) < 220) return false;   // 正在滑动的不算，免得来回抖
        const r = x.getBoundingClientRect();
        return ev.clientX > r.left && ev.clientX < r.right && ev.clientY > r.top && ev.clientY < r.bottom;
      });
      if (over) flip(() => {
        const tiles = [...grid.querySelectorAll('.ec-tile')];
        grid.insertBefore(t, tiles.indexOf(t) < tiles.indexOf(over) ? over.nextSibling : over);
      });
      follow(ev);
    };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      if (!started) return;
      const order = [...grid.querySelectorAll('.ec-tile')].map(x => config.econWatch[+x.dataset.k]);
      config.econWatch = order; saveSoon(['econWatch']);
      dragging = null; dragEnd = Date.now();
      renderMain();
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  };

  const load = async () => {
    const list = config.econWatch || [];
    try {
      const qs = await desk.econQuotes(list.map(({ s, c, m, g }) => ({ s, c, m, g })), config.econOil || {});
      if (!alive) return;
      qs.forEach(q => quotes.set(q.id, q));
      // 记油价：价格变了就把旧价存成「调价前」
      let oilChanged = false;
      const oil = { ...(config.econOil || {}) };
      qs.filter(q => q.id.startsWith('oil:')).forEach(q => {
        const last = oil[q.id];
        if (!last) { oil[q.id] = { p: q.price, prev: null }; oilChanged = true; }
        else if (last.p !== q.price) { oil[q.id] = { p: q.price, prev: last.p }; oilChanged = true; }
      });
      if (oilChanged) { config.econOil = oil; saveSoon(['econOil']); }
    } catch {}   // 取不到就保留上一次的数
    if (alive && view !== 'add') renderMain();
    if (alive && view === 'detail' && cur) renderDetailHead();
  };

  /* ---------- 左侧面：详情 + 走势 ---------- */
  const ecReq = it => ({ s: it.s, c: it.c, m: it.m, g: it.g });
  const openDetail = it => {
    cur = it;
    const tfs = ecTfs(it), kind = ecKind(it);
    tf = tfs.some(t => t[0] === (config.ecTf || {})[kind]) ? config.ecTf[kind] : tfs.some(t => t[0] === '1d') ? '1d' : tfs.length ? tfs[0][0] : null;
    fDet.innerHTML = `
      <div class="sk-dhead"><span class="back" title="返回（Esc）">‹</span><div class="hd"></div></div>
      <div class="sk-stats"></div>
      <div class="sk-tfs">${tfs.map(([k, n]) => `<i data-v="${k}">${n}</i>`).join('')}</div>
      <div class="sk-chart"></div>
      <span class="sk-fs" title="全屏"><svg viewBox="0 0 24 24"><g class="in"><path d="M14 3h7v7M21 3l-7 7M10 21H3v-7M3 21l7-7"/></g><g class="out"><path d="M20 10h-6V4M14 10l7-7M4 14h6v6M10 14l-7 7"/></g></svg><em>全屏</em></span>`;
    $('.back', fDet).onclick = () => turn('main');
    $('.sk-fs', fDet).onclick = () => setFull(!full);
    if (chart) chart.destroy();
    chart = createStockChart($('.sk-chart', fDet), before => desk.econKline(ecReq(cur), tf, before));
    fDet.querySelectorAll('.sk-tfs i').forEach(i => i.onclick = () => {
      if (tf === i.dataset.v) return;
      tf = i.dataset.v;
      config.ecTf = { ...(config.ecTf || {}), [kind]: tf }; saveSoon(['ecTf']);
      markTf(); loadKline(false);
    });
    markTf();
    renderDetailHead();
    if (tf) { chart.clear('加载中…'); loadKline(false); }
    else chart.clear(it.s === 'oil' ? '98#汽油没有历史调价数据，只有现价' : '这个指标暂无走势数据');
    turn('detail');
  };
  const markTf = () => fDet.querySelectorAll('.sk-tfs i').forEach(i => i.classList.toggle('on', i.dataset.v === tf));

  const renderDetailHead = () => {
    const it = cur, q = quotes.get(ecId(it)), noPct = !q || q.noPrev;
    const cls = noPct ? '' : skCls(q.pct), P = v => ecPrice(it, v);
    $('.hd', fDet).innerHTML = `
      <div class="nm"><b>${esc(it.n || (q && q.name) || '')}</b><small>${esc(ecUnit(it))}${q && q.time ? ' · ' + esc(q.time) : ''}</small></div>
      <div class="px ${cls}"><b>${q ? P(q.price) : '--'}</b>
        <span>${noPct ? '' : (q.chg > 0 ? '+' : '') + P(q.chg) + '&nbsp;&nbsp;' + skPct(q.pct)}</span></div>`;
    const s = (k, v) => v == null || v === '' ? '' : `<div><span>${k}</span><b>${v}</b></div>`;
    $('.sk-stats', fDet).innerHTML = !q ? '' : it.s === 'oil'
      ? s('调价', esc(q.time || '--')) + s('预计', esc((q.sub || '').split(' · ')[1] || '--')) + s('调前价', q.prev ? P(q.prev) : '--')
      : [s('最高', q.high && P(q.high)), s('最低', q.low && P(q.low)), s('今开', q.open && P(q.open)),
        s(ecKind(it) === 'nf' ? '昨结算' : '昨收', q.prev && P(q.prev)),
        s('振幅', q.prev && q.high && q.low ? ((q.high - q.low) / q.prev * 100).toFixed(2) + '%' : null)].join('');
  };

  let kseq = 0;
  const loadKline = async keepView => {
    const my = ++kseq, it = cur, t = tf;
    if (!t) return;
    try {
      const d = await desk.econKline(ecReq(it), t);
      if (!alive || my !== kseq || cur !== it || tf !== t) return;
      const q = quotes.get(ecId(it)), last = d.bars[d.bars.length - 1];
      const p = last ? last.c : q ? q.price : 1;
      chart.set(d, { dec: ecDec(it, p), prev: it.s === 'oil' ? null : q && q.prev, session: it.s === 'stock' ? SK_SESSION[it.m] : 0,
        volUnit: it.m === 'cn' ? '手' : '', empty: t === 'min' ? '今天还没有分时数据（未开盘 / 休市）' : '暂无数据' }, keepView);
    } catch (e) {
      if (alive && my === kseq && !keepView) chart.clear('走势获取失败：' + String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };

  /* ---------- 右侧面：添加 ---------- */
  const openAdd = () => {
    const prov = (config.econProv || {}).name || '北京';
    fAdd.innerHTML = `
      <div class="sk-shead"><span class="back">‹ 返回</span><span class="title">添加指标</span><span></span></div>
      <div class="wx-search"><span class="ic">🔍</span><input placeholder="搜索指标，或股票 / 指数 / 币的名称代码"></div>
      <div class="sk-results"></div>`;
    const back = () => { turn('main'); renderMain(); };
    $('.back', fAdd).onclick = back;
    const inp = $('input', fAdd), res = $('.sk-results', fAdd);
    const has = it => (config.econWatch || []).some(x => ecSame(x, it));
    const add = it => {
      if (!has(it)) {
        const item = { ...it };
        if (item.s === 'oil') item.c = config.econProv.c;
        config.econWatch = [...(config.econWatch || []), item];
        saveSoon(['econWatch']);
        load();
      }
      back();
      const tiles = fMain.querySelectorAll('.ec-tile');
      const k = config.econWatch.findIndex(x => ecSame(x, it)), el = tiles[k];
      if (el) { el.scrollIntoView({ block: 'nearest' }); el.classList.add('fresh'); }
    };
    let shown = [];
    const row = (it, k, extra = '') => `<div class="sk-res ec-res ${has(it) ? 'added' : ''}" data-k="${k}">
      <div class="nm"><b>${esc(it.n)}</b><small>${esc(extra || ecUnit(it))}</small></div><div class="st">${has(it) ? '✓' : '＋'}</div></div>`;
    const bind = () => res.querySelectorAll('.ec-res').forEach(r => r.onclick = () => add(shown[+r.dataset.k]));
    const showCatalog = () => {
      shown = [];
      res.innerHTML = EC_CATALOG.map(([g, items]) => `<div class="hint">${g}${g === '能源' ? `
        <select class="ec-prov" title="国内油价按省份">${EC_PROVS.map(p => `<option ${p === prov ? 'selected' : ''}>${p}</option>`).join('')}</select>` : ''}</div>`
        + items.map(it => row(it, shown.push(it) - 1)).join('')).join('');
      bind();
      // 换省份：已添加的油价一起换过去
      $('.ec-prov', res).onchange = e => {
        const name = e.target.value;
        config.econProv = { name, c: EC_PROV_SLUG[name] };
        config.econWatch = (config.econWatch || []).map(x => x.s === 'oil' ? { ...x, c: config.econProv.c } : x);
        saveSoon(['econProv', 'econWatch']);
        load();
        openAdd();
      };
    };
    showCatalog();
    let timer = null, qn = 0;
    inp.oninput = () => {
      clearTimeout(timer);
      const v = inp.value.trim();
      if (!v) { qn++; return showCatalog(); }
      const lv = v.toLowerCase();
      const local = EC_CATALOG.flatMap(x => x[1]).filter(it => `${it.n} ${it.u || ''} ${it.c || ''}`.toLowerCase().includes(lv));
      const draw = (stocks, hint) => {
        shown = [...local];
        res.innerHTML = local.map((it, k) => row(it, k)).join('')
          + stocks.map(q => row({ s: 'stock', m: q.m, c: q.c, n: q.name }, shown.push({ s: 'stock', m: q.m, c: q.c, n: q.name }) - 1,
            `${SK_MKT[q.m]} ${skCode(q)} · ${skPrice(q.m, q.price)}  ${skPct(q.pct)}`)).join('')
          + (hint ? `<div class="hint">${hint}</div>` : '');
        bind();
      };
      draw([], '搜索股票 / 指数 / 币…');
      timer = setTimeout(async () => {
        const my = ++qn;
        let list = [];
        try { list = await desk.stockSearch(v); } catch { if (my === qn) draw([], '股票搜索失败，检查网络'); return; }
        if (my !== qn) return;
        draw(list, !local.length && !list.length ? '没找到' : '');
      }, 300);
    };
    inp.onkeydown = e => {
      if (e.key === 'Escape') back();
      if (e.key === 'Enter') { const first = res.querySelector('.ec-res'); if (first) first.click(); }
    };
    turn('add');
    setTimeout(() => inp.focus(), 450);
  };

  // Esc 从详情页返回（全屏时先退出全屏）
  const onKey = e => { if (e.key === 'Escape' && view === 'detail' && !document.body.classList.contains('edit')) full ? setFull(false) : turn('main'); };
  addEventListener('keydown', onKey);

  cubeWheel(body, () => view === 'main' ? $('.ec-grid', fMain) : view === 'add' ? $('.sk-results', fAdd) : null);
  renderMain();
  ecInit().then(() => { if (alive) { renderMain(); load(); } });
  // 行情 30 秒刷新；详情页的走势：分钟级跟着刷，日线以上 2 分钟一次
  let tick = 0;
  const timer = setInterval(() => {
    tick++;
    load();
    if (view === 'detail' && cur && (['min', '1m', '30m', '1h'].includes(tf) || tick % 4 === 0)) loadKline(true);
  }, 30 * 1000);
  return () => {
    alive = false; clearInterval(timer); clearTimeout(fullTimer); stopTimers(); ro.disconnect(); editMo.disconnect(); disposeCfg();
    removeEventListener('keydown', onKey); if (chart) chart.destroy();
  };
}

/* ===================== 新闻 =====================
 * 只放跟股票有关的（筛选规则在 src/news.js）：上面一排时间段，下面一排话题（美联储 / 财报 / AI / 美国 / 科技 / 宏观 / 行情）。
 * 今日 / 昨日 / 前日的列表最上面是「日程」：议息会议、大厂财报电话会、中期选举、CPI / 非农，带预期 / 前值 / 公布值，点开看前瞻。
 * 设置（编辑态，模块外的设置条）：config.newsTheme 主题、config.newsCal 是否显示日程；话题记在 config.tabs.newsTopic */
const NW_THEMES = [['glass', '玻璃'], ['dark', '深色'], ['ink', '墨黑'], ['paper', '报纸']];
const NW_CAL = [['1', '显示'], ['0', '隐藏']];
const NW_RANGES = [['today', '今日'], ['d1', '昨日'], ['d2', '前日'], ['week', '近一周'], ['month', '近一月']];
const NW_TOPICS = [['all', '全部'], ['fed', '美联储'], ['earn', '财报'], ['ai', 'AI'], ['us', '美国'], ['tech', '科技'], ['macro', '宏观'], ['mkt', '行情']];
const NW_CAL_FOLD = 5;   // 日程默认露几条，其余点「更多」
const nwHm = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const nwMd = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
// 日程的日期：今天 / 明天 / 周几 + 月日
const nwDay = t => {
  const d = new Date(t), a = new Date(); a.setHours(0, 0, 0, 0);
  const diff = Math.round((new Date(d).setHours(0, 0, 0, 0) - a) / 864e5);
  return diff === 0 ? '今天' : diff === 1 ? '明天' : diff === -1 ? '昨天' : '周' + '日一二三四五六'[d.getDay()];
};

function mountNews(body) {
  let alive = true, retry = null;
  const cache = {};   // 「话题|时间段」→ 接口返回
  const open = new Set();   // 展开了摘要的条目（按链接记）
  const calMore = new Set();   // 日程展开了全部的时间段
  const range = () => { const v = (config.tabs || {}).newsRange; return NW_RANGES.some(r => r[0] === v) ? v : 'today'; };
  const topic = () => { const v = (config.tabs || {}).newsTopic; return NW_TOPICS.some(r => r[0] === v) ? v : 'all'; };
  const key = (g, t = topic()) => t + '|' + g;
  const theme = () => NW_THEMES.some(t => t[0] === config.newsTheme) ? config.newsTheme : 'glass';
  const showCal = () => config.newsCal !== false;

  // 两层立方体：外层五个时间段（五面棱柱），每个时间段面里再套一个八面的话题棱柱；每个话题面有自己的列表，滚动位置互不影响
  body.innerHTML = `<div class="nw-main">
    <div class="sk-head"><span class="title">新闻</span><span class="time"></span></div>
    <div class="nw-range">${NW_RANGES.map(([v, n]) => `<i data-r="${v}">${n}</i>`).join('')}</div>
    <div class="nw-topic">${NW_TOPICS.map(([v, n]) => `<i data-t="${v}">${n}</i>`).join('')}</div>
    <div class="stage nw-stage"><div class="cube">${NW_RANGES.map(([v]) => `<div class="face nw-face" data-r="${v}"><div class="stage nw-inner"><div class="cube">${[0, 1, 2, 3].map(() => `<div class="face nw-tface"><ul class="list news"></ul></div>`).join('')}</div></div></div>`).join('')}</div></div></div>`;
  const main = $('.nw-main', body);
  const faces = [...body.querySelectorAll('.nw-face')];
  const spin = spinner($('.nw-stage', body), faces);
  // 话题只用四个面（九十度一转，立方体那种转法；面多了每转一格角度太小，看起来就是平移）：切换时把新话题画到下一个面再转过去。
  // 时间段 → 它里面的四个面 / 立方体 / 每个面现在装的话题
  const tfaces = {}, spinIn = {}, topicIn = {};
  faces.forEach((f, i) => {
    const g = NW_RANGES[i][0];
    tfaces[g] = [...f.querySelectorAll('.nw-tface')];
    spinIn[g] = spinner($('.nw-inner', f), tfaces[g]);
    topicIn[g] = [topic(), null, null, null];
    spinIn[g].turn(0, false);   // 给第 0 面打上 .front（没有 .front 的面 pointer-events:none，滚轮滚不动）
  });
  const { el: cfg, place: placeCfg, dispose: disposeCfg } = modCfg(body);

  const renderCfg = () => {
    const seg = (key, opts, cur) => `<div class="ec-seg" data-key="${key}">${opts.map(([v, n]) => `<i data-v="${v}" class="${v === cur ? 'on' : ''}">${n}</i>`).join('')}</div>`;
    cfg.innerHTML = `<span>主题</span>${seg('newsTheme', NW_THEMES, theme())}<span>日程</span>${seg('newsCal', NW_CAL, showCal() ? '1' : '0')}`;
    cfg.querySelectorAll('.ec-seg i').forEach(i => i.onclick = () => {
      const key = i.parentNode.dataset.key;
      config[key] = key === 'newsCal' ? i.dataset.v === '1' : i.dataset.v; saveSoon([key]);
      renderCfg(); render();
    });
    placeCfg();
  };

  const tagName = k => (NW_TOPICS.find(t => t[0] === k) || [, ''])[1];
  let curT = 'all';   // 正在画的那一面的话题（renderFace 里设置）
  const newsItem = (n, k, g) => {
    const imp = n.w >= 5 ? '<em class="imp big">重大</em>' : n.w >= 3.5 ? '<em class="imp">重要</em>' : '';
    const when = g === 'week' || g === 'month' ? `${nwMd(n.t)} ${nwHm(n.t)}` : nwHm(n.t);
    // 话题标签：选了某个话题时不再重复标它
    const tags = (n.tags || []).filter(x => x !== curT).slice(0, 2).map(t => `<b class="tg">${tagName(t)}</b>`).join('');
    const isOpen = open.has(n.url);
    return `<li class="nw-it ${isOpen ? 'open' : ''}" data-k="${k}">
      <div class="tt">${imp}${esc(n.title)}</div><span>${tags}${esc(n.src)} · ${when}</span>
      ${isOpen ? `<p class="sum">${esc(n.sum)}<a class="go">原文 ↗</a></p>` : ''}</li>`;
  };
  // 日程一行：左边日期 / 时刻，右边事件 + 预期 / 前值（公布了就是公布值）
  const calItem = (c, k) => {
    const u = c.unit && c.unit !== '%' ? '' : c.unit;
    const nums = [c.actual ? `<b class="act">公布 ${esc(c.actual)}${u}</b>` : '', c.forecast ? `预期 ${esc(c.forecast)}${u}` : '',
      c.previous ? `前值 ${esc(c.previous)}${u}` : ''].filter(Boolean).join(' · ');
    const isOpen = open.has('cal' + c.t + c.title);
    return `<li class="nw-cal ${c.t < Date.now() ? 'past' : ''} ${c.star >= 4 ? 'key' : ''} ${isOpen ? 'open' : ''}" data-c="${k}">
      <b class="when">${nwDay(c.t)}<i>${c.allDay ? nwMd(c.t) : nwHm(c.t)}</i></b>
      <div><div class="tt">${esc(c.title)}</div>${nums ? `<span>${nums}</span>` : ''}
      ${isOpen ? `<p class="sum">${esc(c.sum)}<a class="go">详情 ↗</a></p>` : ''}</div></li>`;
  };

  // 画某个时间段那一面（保持它自己的滚动位置）
  const renderFace = (g, t) => {
    const k = key(g, t), r = cache[k];
    const slot = topicIn[g].indexOf(t);
    if (slot < 0) return;   // 这个话题现在不在任何一面上（预取只填缓存）
    const box = $('.list', tfaces[g][slot]);
    const list = r ? r.list : [], calAll = r && showCal() ? r.cal || [] : [];
    const cal = calMore.has(k) ? calAll : calAll.slice(0, NW_CAL_FOLD);
    const keep = box.scrollTop;
    curT = t;
    box.innerHTML = !r ? '<div class="empty">加载中…</div>' : `${
      cal.length ? `<div class="nw-sec">${g === 'today' ? '接下来' : '当天日程'}</div>${cal.map(calItem).join('')}${
        calAll.length > NW_CAL_FOLD ? `<div class="nw-more">${calMore.has(k) ? '收起 ▴' : `更多日程（${calAll.length - NW_CAL_FOLD}）▾`}</div>` : ''}
        <div class="nw-sec">新闻</div>` : ''}${
      r.note ? `<div class="nw-note">${esc(r.note)}</div>` : ''}${
      list.length ? list.map((n, k) => newsItem(n, k, g)).join('') : `<div class="empty">${g === 'today' ? '今天还没有相关新闻' : '这段时间没有记录'}</div>`}`;
    box.scrollTop = keep;
    const more = $('.nw-more', box);
    if (more) more.onclick = () => { calMore.has(k) ? calMore.delete(k) : calMore.add(k); renderFace(g, t); };
    box.querySelectorAll('li.nw-cal').forEach(li => li.onclick = e => {
      const c = cal[+li.dataset.c], id = 'cal' + c.t + c.title;
      if (!c.sum || e.target.closest('.go')) return desk.openUrl(c.url);
      open.has(id) ? open.delete(id) : open.add(id);
      renderFace(g, t);
    });
    box.querySelectorAll('li.nw-it').forEach(li => li.onclick = e => {
      const n = list[+li.dataset.k];
      // 有摘要：点一下展开，再点「原文」才打开网页；没摘要的直接打开
      if (!n.sum || e.target.closest('.go')) return desk.openUrl(n.url);
      open.has(n.url) ? open.delete(n.url) : open.add(n.url);
      renderFace(g, t);
    });
  };
  // 头部和选中的时间段 / 话题；anim = false 时直接摆到位不转
  const show = (anim = true) => {
    const r = cache[key(range())];
    $('.time', main).textContent = r && r.updated ? nwHm(r.updated) + ' 更新' : '';
    // 每个时间段里的话题棱柱都对到当前话题，只有正在看的那个转给你看，其它的悄悄摆好
    // 往话题列表后面的方向转（右边的话题）就往前转一面，反过来往回转；其它时间段里的立方体悄悄摆好
    const ti = x => NW_TOPICS.findIndex(y => y[0] === x);
    NW_RANGES.forEach(([g]) => {
      const sp = spinIn[g], now = topicIn[g][sp.index];
      if (now === topic()) return;
      const d = ti(topic()) > ti(now) ? 1 : -1, next = (sp.index + d + 4) % 4;
      topicIn[g][next] = topic();
      $('.list', tfaces[g][next]).scrollTop = 0;
      renderFace(g, topic());
      sp.step(d, anim && g === range());
    });
    main.querySelectorAll('.nw-range i').forEach(i => i.classList.toggle('on', i.dataset.r === range()));
    main.querySelectorAll('.nw-topic i').forEach(i => i.classList.toggle('on', i.dataset.t === topic()));
    spin.turn(NW_RANGES.findIndex(x => x[0] === range()), anim);
  };
  const render = () => { body.dataset.theme = theme(); NW_RANGES.forEach(([g]) => topicIn[g].forEach(t => t && renderFace(g, t))); show(false); };

  main.querySelectorAll('.nw-range i').forEach(i => i.onclick = () => {
    if (i.dataset.r === range()) return;
    config.tabs = { ...(config.tabs || {}), newsRange: i.dataset.r }; saveSoon(['tabs']);
    show(); load();
  });
  // 换话题：内层棱柱转过去，当前时间段的话题去拉
  main.querySelectorAll('.nw-topic i').forEach(i => i.onclick = () => {
    if (i.dataset.t === topic()) return;
    config.tabs = { ...(config.tabs || {}), newsTopic: i.dataset.t }; saveSoon(['tabs']);
    show(); load();
  });

  // 拉某个「话题 × 时间段」；当前看的那个失败了要自动重试，顺带预取的失败了就算了
  const loadOne = async (t, g) => {
    const k = key(g, t);
    try {
      const r = await desk.news(t, g);
      if (!alive) return null;
      cache[k] = r;
      renderFace(g, t);
      if (k === key(range())) $('.time', main).textContent = r.updated ? nwHm(r.updated) + ' 更新' : '';
      return r;
    } catch {
      if (alive && !cache[k]) { cache[k] = { list: [], note: '获取失败，稍后自动重试' }; renderFace(g, t); }
      return null;
    }
  };
  const load = async () => {
    const g = range(), t = topic();
    clearTimeout(retry);
    const r = await loadOne(t, g);
    if (!alive) return;
    // 后台还在补拉（第一次运行要往回翻一个月）或这次失败了，过一会儿再来
    if (!r) retry = setTimeout(load, 60000);
    else if (r.busy) retry = setTimeout(load, 15000);
    // 当前时间段的其它话题顺手预取（都是主进程内存里现算的，很快），转过去时已经有内容了
    NW_TOPICS.forEach(([x]) => { if (x !== t) loadOne(x, g); });
  };

  renderCfg();
  render();
  load();
  const t = setInterval(load, 10 * 60 * 1000);
  return () => { alive = false; clearInterval(t); clearTimeout(retry); spin.dispose(); Object.values(spinIn).forEach(x => x.dispose()); disposeCfg(); };
}

/* ===================== 赛事 =====================
 * 两页：英雄联盟（全部 / LPL / LCK / 国际赛 = S赛·MSI·First Stand）、NBA，切换时像立方体一样转过去（英雄联盟里的联赛切换是内层立方体）。
 * 按日期分组，打开时定位到今天，头部「今日」随时定位回来。
 * 英雄联盟点整行去看（直播中 / 未开始 → 直播间，已结束 → 回放）；NBA 每场两个按钮：比赛 / 集锦。
 * 数据和观看链接都在主进程拼（src/sports.js）。
 * 设置（编辑态，模块外的设置条）：config.sportsTheme 主题、config.sportsLolSrc（bili / official）、config.sportsNbaSrc（cn / intl） */
const SP_TABS = [['lol', '英雄联盟'], ['nba', 'NBA']];
const SP_LOL_LG = [['all', '全部'], ['lpl', 'LPL'], ['lck', 'LCK'], ['intl', 'S赛 / 国际']];
const SP_THEMES = [['glass', '玻璃'], ['dark', '深色']];
const SP_LOL_SRC = [['bili', 'B站'], ['official', '官网']];
const SP_NBA_SRC = [['cn', '国内'], ['intl', '海外']];
const SP_WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const spDay = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const spDayName = t => {
  const d = new Date(t), diff = Math.round((spDay(t) - spDay(Date.now())) / 864e5);
  const rel = { '-2': '前天', '-1': '昨天', 0: '今天', 1: '明天', 2: '后天' }[diff];
  return `${rel ? rel + ' · ' : ''}${d.getMonth() + 1}月${d.getDate()}日 ${SP_WEEK[d.getDay()]}`;
};
const spPick = (v, opts, def) => opts.some(o => o[0] === v) ? v : def;

function mountSports(body) {
  let alive = true;
  const cache = {};            // 'lol' / 'nba' → 接口返回
  const scrolled = new Set();  // 已经自动定位过「今天」的面
  const tab = () => spPick((config.tabs || {}).sports, SP_TABS, 'lol');
  const lg = () => spPick((config.tabs || {}).sportsLg, SP_LOL_LG, 'all');
  const theme = () => spPick(config.sportsTheme, SP_THEMES, 'glass');
  const src = t => t === 'lol' ? spPick(config.sportsLolSrc, SP_LOL_SRC, 'bili') : spPick(config.sportsNbaSrc, SP_NBA_SRC, 'cn');
  const setTab = patch => { config.tabs = { ...(config.tabs || {}), ...patch }; saveSoon(['tabs']); };

  // 两层立方体：外层 英雄联盟 / NBA 两个面；英雄联盟面里再套一个四面的立方体（全部 / LPL / LCK / 国际）。
  // 每个列表面有自己的 <ul>，切换只转立方体，各面的滚动位置互不影响
  const list = k => `<div class="face sp-face" data-f="${k}"><ul class="list sp-list"></ul></div>`;
  body.innerHTML = `<div class="sp-main">
    <div class="sk-head"><span class="title">赛事</span><span class="time"></span><span class="sp-today" title="定位到今天的比赛">今日</span></div>
    <div class="nw-range">${SP_TABS.map(([v, n]) => `<i data-t="${v}">${n}</i>`).join('')}</div>
    <div class="stage sp-outer"><div class="cube">
      <div class="face sp-face" data-f="lol">
        <div class="sp-lg">${SP_LOL_LG.map(([v, n]) => `<i data-l="${v}">${n}</i>`).join('')}</div>
        <div class="stage sp-inner"><div class="cube">${SP_LOL_LG.map(([v]) => list('lol:' + v)).join('')}</div></div>
      </div>
      ${list('nba')}
    </div></div></div>`;
  const main = $('.sp-main', body);
  const outer = $('.sp-outer', body), inner = $('.sp-inner', body);
  const face = k => $(`.sp-face[data-f="${k}"]`, body);
  const curFace = () => tab() === 'lol' ? 'lol:' + lg() : 'nba';
  const { el: cfg, place: placeCfg, dispose: disposeCfg } = modCfg(body);

  // 外层两面；内层四面是完整立方体，走最近的方向转（从「全部」到「国际」往回转一格，不转三格）
  const spinOuter = spinner(outer, [face('lol'), face('nba')]);
  const spinInner = spinner(inner, SP_LOL_LG.map(([v]) => face('lol:' + v)));
  const show = (anim = true) => {
    spinOuter.turn(SP_TABS.findIndex(t => t[0] === tab()), anim);
    spinInner.turn(SP_LOL_LG.findIndex(t => t[0] === lg()), anim);
    main.querySelectorAll('.nw-range i').forEach(i => i.classList.toggle('on', i.dataset.t === tab()));
    main.querySelectorAll('.sp-lg i').forEach(i => i.classList.toggle('on', i.dataset.l === lg()));
    head();
  };

  const renderCfg = () => {
    const seg = (key, opts, cur) => `<div class="ec-seg" data-key="${key}">${opts.map(([v, n]) => `<i data-v="${v}" class="${v === cur ? 'on' : ''}">${n}</i>`).join('')}</div>`;
    cfg.innerHTML = `<span>主题</span>${seg('sportsTheme', SP_THEMES, theme())}
      <span>英雄联盟观看</span>${seg('sportsLolSrc', SP_LOL_SRC, src('lol'))}
      <span>NBA 观看</span>${seg('sportsNbaSrc', SP_NBA_SRC, src('nba'))}`;
    cfg.querySelectorAll('.ec-seg i').forEach(i => i.onclick = () => {
      const key = i.parentNode.dataset.key;
      config[key] = i.dataset.v; saveSoon([key]);
      renderCfg(); body.dataset.theme = theme();
      if (key !== 'sportsTheme') load(key === 'sportsLolSrc' ? 'lol' : 'nba');   // 换了观看源，链接要重新拼
    });
    placeCfg();
  };

  // 队标加载不出来就换成首字母圆标
  const logo = (u, code) => `<span class="lg"><b>${esc(String(code || '?').slice(0, 1))}</b>${u ? `<img src="${esc(u)}" alt="" loading="lazy">` : ''}</span>`;
  const stateTag = m => m.state === 'live' ? '<em class="live">直播中</em>' : m.state === 'post' ? '<em class="done">已结束</em>' : '';
  const vsRow = (a, b, na, nb, sa, sb, m) => {
    const post = m.state !== 'pre', fin = m.state === 'post';
    const score = post ? `<b class="${a.win ? 'w' : ''}">${sa ?? 0}</b><i>:</i><b class="${b.win ? 'w' : ''}">${sb ?? 0}</b>` : '<i class="vs">VS</i>';
    return `<div class="vsrow"><div class="tm l ${fin && !a.win ? 'lose' : ''}">${logo(a.img, na)}<span>${esc(na)}</span></div>
      <div class="sc">${score}</div>
      <div class="tm r ${fin && !b.win ? 'lose' : ''}"><span>${esc(nb)}</span>${logo(b.img, nb)}</div></div>`;
  };
  const lolRow = (m, k) => {
    const [a, b] = m.teams;
    return `<li class="sp-it ${m.state}" data-k="${k}" title="${m.state === 'post' ? '看回放' : '看直播'}">
      <div class="meta"><span class="lgt lg-${esc(m.lg)}">${esc(m.league)}</span><span>${nwHm(m.t)} · ${esc(m.stage)} · BO${m.bo}</span>${stateTag(m)}</div>
      ${vsRow(a, b, a.code, b.code, a.wins, b.wins, m)}</li>`;
  };
  const nbaRow = (g, k) => `<li class="sp-it nba ${g.state}" data-k="${k}">
      <div class="meta"><span class="lgt lg-nba">${esc(g.tag || 'NBA')}</span><span>${nwHm(g.t)}${g.detail ? ' · ' + esc(g.detail) : ''}</span>${stateTag(g)}</div>
      ${vsRow(g.away, g.home, g.away.name, g.home.name, g.away.score, g.home.score, g)}
      <div class="acts"><a data-go="game">▶ ${g.state === 'post' ? '全场回放' : g.state === 'live' ? '看直播' : '比赛页'}</a><a data-go="hl">✦ 集锦</a></div></li>`;

  const items = k => {
    const [t, l] = k.split(':'), r = cache[t];
    const all = r && r.list || [];
    return !l || l === 'all' ? all : all.filter(m => l === 'intl' ? !/^(lpl|lck)$/.test(m.lg) : m.lg === l);
  };

  // 定位到今天：今天有比赛就滚到「今天」那一组，没有就滚到下一个有比赛的日子（往后都没有就滚到底）
  const toToday = (k, smooth) => {
    const box = $('.sp-list', face(k)), today = spDay(Date.now()), m = items(k).find(x => spDay(x.t) >= today);
    const h = m && box.querySelector(`.sp-day[data-d="${spDay(m.t)}"]`);
    box.scrollTo({ top: h ? h.offsetTop - box.firstElementChild.offsetTop : box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  // 画一个面的列表；第一次有数据时定位到今天，之后保持滚动位置
  const renderList = k => {
    const t = k.split(':')[0], r = cache[t], list = items(k), box = $('.sp-list', face(k));
    let html = '', day = null;
    list.forEach((m, i) => {
      const d = spDay(m.t);
      if (d !== day) { html += `<div class="sp-day ${d === spDay(Date.now()) ? 'today' : ''}" data-d="${d}">${spDayName(m.t)}</div>`; day = d; }
      html += t === 'lol' ? lolRow(m, i) : nbaRow(m, i);
    });
    const empty = !r ? '加载中…' : r.error ? r.error : t === 'nba' ? '半年内没有 NBA 比赛' : '半年内没有比赛';
    const keep = box.scrollTop;
    box.innerHTML = html || `<div class="empty">${esc(empty)}</div>`;
    box.querySelectorAll('img').forEach(img => img.onerror = () => img.remove());
    if (list.length && !scrolled.has(k)) { scrolled.add(k); toToday(k, false); }
    else box.scrollTop = keep;
    box.querySelectorAll('li.sp-it').forEach(li => li.onclick = e => {
      const m = list[+li.dataset.k];
      if (t === 'lol') return desk.openUrl(m.url);
      const go = e.target.closest('[data-go]');
      // NBA 点按钮去对应地方；点行的其它位置：打完了看集锦，没打完去比赛页
      desk.openUrl(go ? m[go.dataset.go] : m.state === 'post' ? m.hl : m.game);
    });
  };
  const renderTab = t => (t === 'lol' ? SP_LOL_LG.map(([v]) => 'lol:' + v) : ['nba']).forEach(renderList);

  // 头部：当前页的更新时间；当前面没数据时不显示「今日」
  const head = () => {
    const r = cache[tab()];
    $('.time', main).textContent = r && r.updated ? nwHm(r.updated) + ' 更新' : '';
    $('.sp-today', main).style.visibility = items(curFace()).length ? '' : 'hidden';
  };

  main.querySelectorAll('.nw-range i').forEach(i => i.onclick = () => { if (i.dataset.t !== tab()) { setTab({ sports: i.dataset.t }); show(); } });
  main.querySelectorAll('.sp-lg i').forEach(i => i.onclick = () => { if (i.dataset.l !== lg()) { setTab({ sportsLg: i.dataset.l }); show(); } });
  $('.sp-today', main).onclick = () => toToday(curFace(), true);

  // 两页各自定时刷新：有比赛在打 1 分钟一次（刷比分），否则 10 分钟
  const timers = {};
  const load = async t => {
    clearTimeout(timers[t]);
    try {
      const r = await (t === 'lol' ? desk.sportsLol(src('lol')) : desk.sportsNba(src('nba')));
      if (!alive) return;
      cache[t] = r;
    } catch {
      if (!alive) return;
      if (!cache[t] || cache[t].error) cache[t] = { list: [], error: '获取失败，稍后自动重试' };
    }
    renderTab(t); head();
    const live = (cache[t].list || []).some(m => m.state === 'live');
    // busy = 主进程还在后台翻更早的赛程，过一会儿再要一次
    timers[t] = setTimeout(() => load(t), cache[t].busy ? 15e3 : live || cache[t].error ? 60e3 : 10 * 60e3);
  };

  body.dataset.theme = theme();
  renderCfg();
  renderTab('lol'); renderTab('nba');
  show(false);
  load('lol'); load('nba');
  return () => { alive = false; Object.values(timers).forEach(clearTimeout); spinOuter.dispose(); spinInner.dispose(); disposeCfg(); };
}

/* ===================== 任务管理器 =====================
 * 上半部分四块：CPU / 内存（带最近一两分钟的走势线）、磁盘（每个盘一条）、网速（下载 / 上传两条线）；
 * 下面两页（立方体转）：
 *   打开的窗口 = 跟 Alt+Tab 差不多的列表，标题里就是打开的文件；资源管理器窗口显示完整文件夹路径。
 *               点一行切过去，✕ 关窗口（跟点右上角一样，没保存的程序会自己问）
 *   进程 = 按进程名合并（chrome ×30 算一行），列头点一下换排序，可搜索；「结束」要点两次确认，
 *          系统关键进程和桌面小家自己不给结束
 * 鼠标停在列表上时只更新数字、不重新排序，免得点到跳走的那一行。
 * 数据在主进程采（src/sysmon.js），模块挂着才采；设置条：config.tmTheme 主题、config.tmRate 刷新间隔（毫秒） */
const TM_TABS = [['win', '打开的窗口'], ['proc', '进程']];
const TM_THEMES = [['glass', '玻璃'], ['dark', '深色']];
const TM_RATES = [['1000', '1 秒'], ['2000', '2 秒'], ['5000', '5 秒']];
const TM_SORTS = [['name', '名称'], ['cpu', 'CPU'], ['mem', '内存']];
const TM_HIST = 60;
const tmB = b => b >= 2 ** 30 ? (b / 2 ** 30).toFixed(b >= 100 * 2 ** 30 ? 0 : 1) + ' GB' : b >= 2 ** 20 ? Math.round(b / 2 ** 20) + ' MB' : Math.max(0, Math.round(b / 1024)) + ' KB';
const tmPct = v => (v >= 10 ? Math.round(v) : v.toFixed(1)) + '%';
const tmUp = s => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d}天${h}小时` : h ? `${h}小时${m}分` : `${m}分钟`; };
// 窗口标题里像「报告.docx - Word」「main.py - VS Code」的，认作打开着一个文件
const TM_FILE = /(^|[\s\\/●*])[^\\/:*?"<>|\s][^\\/:*?"<>|]*\.[a-z0-9]{1,6}(?=$|[\s\])*●-])/i;
const sysListeners = new Set();
desk.on('sys', r => sysListeners.forEach(f => f(r)));   // 只注册一次，模块重挂载时不会越积越多

function mountTaskmgr(body) {
  let alive = true, last = null, armed = null, armT = 0, q = '';
  const hist = { cpu: [], mem: [], rx: [], tx: [] };
  const tab = () => spPick((config.tabs || {}).taskmgr, TM_TABS, 'win');
  const sortKey = () => spPick(config.tmSort, TM_SORTS, 'cpu');
  const theme = () => spPick(config.tmTheme, TM_THEMES, 'glass');
  const rate = () => +spPick(String(config.tmRate || ''), TM_RATES, '2000');
  const tile = (k, lbl) => `<div class="tm-tile" data-k="${k}"><div class="lbl">${lbl}</div><div class="val">—</div><div class="sub"></div><canvas></canvas></div>`;
  body.innerHTML = `<div class="tm-main">
    <div class="sk-head"><span class="title">任务管理器</span><span class="time"></span><span class="tm-sys" title="打开系统的任务管理器">系统 ↗</span></div>
    <div class="tm-stats">${tile('cpu', 'CPU')}${tile('mem', '内存')}
      <div class="tm-tile" data-k="disk"><div class="lbl">磁盘</div><div class="tm-disks"></div></div>
      ${tile('net', '网络')}</div>
    <div class="nw-range">${TM_TABS.map(([v, n]) => `<i data-t="${v}">${n} <b></b></i>`).join('')}</div>
    <div class="stage tm-stage"><div class="cube">
      <div class="face tm-face" data-f="win"><ul class="list tm-list"></ul></div>
      <div class="face tm-face" data-f="proc">
        <div class="tm-cols"><input class="tm-q" placeholder="搜索进程" spellcheck="false">${TM_SORTS.map(([v, n]) => `<span data-s="${v}">${n}</span>`).join('')}</div>
        <ul class="list tm-list"></ul></div>
    </div></div></div>`;
  const main = $('.tm-main', body);
  const face = k => $(`.tm-face[data-f="${k}"]`, body);
  const ulWin = $('.tm-list', face('win')), ulProc = $('.tm-list', face('proc'));
  const spin = spinner($('.tm-stage', body), [face('win'), face('proc')]);
  const { el: cfg, place: placeCfg, dispose: disposeCfg } = modCfg(body);

  const show = (anim = true) => {
    spin.turn(TM_TABS.findIndex(t => t[0] === tab()), anim);
    main.querySelectorAll('.nw-range i').forEach(i => i.classList.toggle('on', i.dataset.t === tab()));
    main.querySelectorAll('.tm-cols span').forEach(s => s.classList.toggle('on', s.dataset.s === sortKey()));
  };
  main.querySelectorAll('.nw-range i').forEach(i => i.onclick = () => {
    if (i.dataset.t === tab()) return;
    config.tabs = { ...(config.tabs || {}), taskmgr: i.dataset.t }; saveSoon(['tabs']); show();
  });
  main.querySelectorAll('.tm-cols span').forEach(s => s.onclick = () => { config.tmSort = s.dataset.s; saveSoon(['tmSort']); show(); renderProcs(true); });
  $('.tm-q', main).oninput = e => { q = e.target.value.trim().toLowerCase(); renderProcs(true); };
  $('.tm-sys', main).onclick = () => desk.sysTaskmgr();

  const renderCfg = () => {
    const seg = (key, opts, cur) => `<div class="ec-seg" data-key="${key}">${opts.map(([v, n]) => `<i data-v="${v}" class="${v === cur ? 'on' : ''}">${n}</i>`).join('')}</div>`;
    cfg.innerHTML = `<span>主题</span>${seg('tmTheme', TM_THEMES, theme())}<span>刷新</span>${seg('tmRate', TM_RATES, String(rate()))}`;
    cfg.querySelectorAll('.ec-seg i').forEach(i => i.onclick = () => {
      const key = i.parentNode.dataset.key;
      config[key] = key === 'tmRate' ? +i.dataset.v : i.dataset.v; saveSoon([key]);
      renderCfg(); body.dataset.theme = theme();
      if (key === 'tmRate') desk.sysWatch(rate());
    });
    placeCfg();
  };

  /* ---- 走势线：canvas 按实际像素画，最近 TM_HIST 个点，右端是最新 ---- */
  const spark = (cv, series, max) => {
    const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
    if (!w || !h) return;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    series.forEach(([data, color]) => {
      if (data.length < 2) return;
      const x = i => w - (data.length - 1 - i) * (w / (TM_HIST - 1)), y = v => h - 1 - Math.min(1, v / max) * (h - 3);
      g.beginPath(); data.forEach((v, i) => i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v)));
      g.strokeStyle = color; g.lineWidth = 1.5; g.lineJoin = 'round'; g.stroke();
      g.lineTo(x(data.length - 1), h); g.lineTo(x(0), h); g.closePath();
      const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, color + '55'); gr.addColorStop(1, color + '00');
      g.fillStyle = gr; g.fill();
    });
  };
  const hot = v => v >= 90 ? 'hot' : v >= 70 ? 'warm' : '';
  const push = (a, v) => { a.push(v); if (a.length > TM_HIST) a.shift(); };

  const renderStats = () => {
    const r = last, T = k => $(`.tm-tile[data-k="${k}"]`, main);
    $('.time', main).textContent = '开机 ' + tmUp(r.uptime);
    const memPct = r.mem.used / r.mem.total * 100;
    const set = (k, val, sub, cls) => { const t = T(k); $('.val', t).textContent = val; $('.val', t).className = 'val ' + (cls || ''); $('.sub', t).textContent = sub; };
    set('cpu', tmPct(r.cpu), `${r.cores} 线程`, hot(r.cpu));
    set('mem', tmPct(memPct), `${tmB(r.mem.used)} / ${tmB(r.mem.total)}`, hot(memPct));
    set('net', r.net ? '↓ ' + tmB(r.net.rx) + '/s' : '—', r.net ? '↑ ' + tmB(r.net.tx) + '/s' : '');
    spark($('canvas', T('cpu')), [[hist.cpu, '#7aa2ff']], 100);
    spark($('canvas', T('mem')), [[hist.mem, '#c08cff']], 100);
    spark($('canvas', T('net')), [[hist.rx, '#5fd38d'], [hist.tx, '#ffb35c']], Math.max(64 * 1024, ...hist.rx, ...hist.tx) * 1.15);
    $('.tm-disks', main).innerHTML = r.disks.map(d => {
      const p = (d.total - d.free) / d.total * 100;
      return `<div class="tm-disk" title="${d.d} 已用 ${tmB(d.total - d.free)}，共 ${tmB(d.total)}"><span>${d.d}</span><i><b class="${hot(p)}" style="width:${p.toFixed(1)}%"></b></i><em>剩 ${tmB(d.free)}</em></div>`;
    }).join('') || '<div class="sub">—</div>';
  };

  /* ---- 列表：按 key 复用行，只在内容变了时重写那一行；鼠标停在列表上时不重排 ---- */
  const icons = new Map();   // exe 路径 → 图标 url（'' = 正在取 / 取不到）
  const iconHtml = (exe, name) => `<span class="ic"><b>${esc((name || '?').slice(0, 1).toUpperCase())}</b>${exe && icons.get(exe) ? `<img src="${esc(icons.get(exe))}" alt="">` : ''}</span>`;
  const wantIcon = exe => {
    if (!exe || icons.has(exe)) return;
    icons.set(exe, '');
    desk.icon(exe).then(u => {
      if (!alive || !u) return;
      icons.set(exe, u);
      body.querySelectorAll('.tm-row').forEach(el => { if (el._exe === exe) el._h = null; });   // 下一拍重画带图标
      if (last) { renderWins(); renderProcs(); }
    }).catch(() => {});
  };
  const sync = (ul, items, keyOf, html, force) => {
    ul.querySelectorAll(':scope>.empty').forEach(e => e.remove());
    const rows = new Map([...ul.querySelectorAll(':scope>.tm-row')].map(el => [el.dataset.key, el]));
    let order = items;
    if (!force && ul.matches(':hover')) {
      const idx = new Map([...rows.keys()].map((k, i) => [k, i]));
      order = [...items].sort((a, b) => (idx.get(keyOf(a)) ?? 1e9) - (idx.get(keyOf(b)) ?? 1e9));
    }
    const keep = new Set();
    order.forEach((it, i) => {
      const k = keyOf(it), h = html(it);
      keep.add(k);
      let el = rows.get(k);
      if (!el) { el = document.createElement('li'); el.className = 'tm-row'; el.dataset.key = k; }
      if (el._h !== h && el !== armed) { el._h = h; el.innerHTML = h; el.querySelectorAll('img').forEach(img => img.onerror = () => img.remove()); }
      el._it = it; el._exe = it.exe;
      wantIcon(it.exe);
      if (ul.children[i] !== el) ul.insertBefore(el, ul.children[i] || null);
    });
    rows.forEach((el, k) => keep.has(k) || el.remove());
  };
  const groupOf = pid => last && last.procs && last.procs.find(g => g.pids.includes(pid));

  const renderWins = () => {
    const wins = last.wins;
    $('.nw-range i[data-t="win"] b', main).textContent = wins.length;
    if (!wins.length) { ulWin.innerHTML = '<div class="empty">没有打开的窗口</div>'; return; }
    sync(ulWin, wins, w => w.h, w => {
      const g = groupOf(w.pid), kind = w.folder ? '<em class="k fd">文件夹</em>' : TM_FILE.test(w.title) ? '<em class="k fl">文件</em>' : '';
      return `${iconHtml(w.exe, w.app || w.title)}<div class="tx"><div class="t">${kind}${esc(w.title)}</div><div class="s">${w.min ? '<em class="min">已最小化</em>' : ''}${esc(w.folder || (g ? g.name : w.app))}</div></div>
        <div class="num">${g ? `<b class="${hot(g.cpu)}">${tmPct(g.cpu)}</b><span>${tmB(g.mem)}</span>` : ''}</div>
        <a class="act x" data-a="close" title="关闭这个窗口（跟点右上角 ✕ 一样）">✕</a>`;
    });
  };

  const renderProcs = force => {
    if (!last || !last.procs) { if (!ulProc.children.length) ulProc.innerHTML = '<div class="empty">正在读取进程…</div>'; return; }
    const s = sortKey();
    const list = last.procs.filter(p => !q || p.name.toLowerCase().includes(q))
      .sort((a, b) => s === 'name' ? a.name.localeCompare(b.name) : (b[s] - a[s]) || a.name.localeCompare(b.name));
    $('.nw-range i[data-t="proc"] b', main).textContent = last.procs.length;
    if (!list.length) { ulProc.innerHTML = `<div class="empty">${q ? '没有匹配的进程' : '没有进程'}</div>`; return; }
    sync(ulProc, list, p => p.name.toLowerCase(), p => `${iconHtml(p.exe, p.name)}<div class="tx"><div class="t">${esc(p.name)}${p.pids.length > 1 ? `<i class="n">×${p.pids.length}</i>` : ''}</div></div>
        <div class="num"><b class="${hot(p.cpu)}">${tmPct(p.cpu)}</b><span>${tmB(p.mem)}</span></div>
        ${p.lock ? '<a class="act lock" title="系统关键进程 / 桌面小家自己，不能在这里结束">🔒</a>' : '<a class="act kill" data-a="kill" title="结束这个进程（同名的全部）">结束</a>'}`, force);
  };

  /* ---- 点击 ---- */
  const disarm = () => {
    clearTimeout(armT);
    if (!armed) return;
    const el = armed; armed = null;
    el.classList.remove('arm'); el._h = null;
    const a = $('[data-a="kill"]', el); if (a) a.textContent = '结束';
  };
  const toast = (li, msg) => { const t = document.createElement('div'); t.className = 'tm-toast'; t.textContent = msg; li.closest('.tm-face').appendChild(t); setTimeout(() => t.remove(), 2600); };
  ulWin.onclick = e => {
    const li = e.target.closest('.tm-row'); if (!li) return;
    if (e.target.closest('[data-a="close"]')) { desk.sysClose(li._it.h); li.classList.add('gone'); return; }
    desk.sysFocus(li._it.h);
  };
  ulProc.onclick = async e => {
    const li = e.target.closest('.tm-row'), a = e.target.closest('[data-a="kill"]');
    if (!li || !a) return;
    if (armed !== li) {   // 第一次点：变成红色「确认结束」，3 秒内再点才真结束
      disarm(); armed = li; li.classList.add('arm'); a.textContent = '确认结束';
      armT = setTimeout(disarm, 3000); return;
    }
    const it = li._it; disarm();
    const r = await desk.sysKill(it.pids);
    if (!alive) return;
    if (r.fail && !r.ok) toast(li, `结束不了 ${it.name}：可能需要管理员权限`);
    else if (r.fail) toast(li, `${it.name}：结束了 ${r.ok} 个，${r.fail} 个没权限`);
    else li.classList.add('gone');
  };

  const onData = r => {
    if (!alive) return;
    last = r;
    push(hist.cpu, r.cpu); push(hist.mem, r.mem.used / r.mem.total * 100);
    if (r.net) { push(hist.rx, r.net.rx); push(hist.tx, r.net.tx); }
    renderStats(); renderWins(); renderProcs();
  };
  sysListeners.add(onData);
  ulWin.innerHTML = '<div class="empty">正在读取…</div>';
  renderProcs();

  body.dataset.theme = theme();
  renderCfg();
  show(false);
  desk.sysWatch(rate());
  return () => { alive = false; sysListeners.delete(onData); desk.sysWatch(0); disarm(); spin.dispose(); disposeCfg(); };
}

/* ===================== 壁纸 =====================
 * 当前壁纸预览 + 标题（点标题打开出处），按钮：上一张 / ♥ 收藏 / 换一张；下面一排最近的缩略图，点一下换回那张。
 * 来源 / 更换频率 / 自定义关键词在设置条（modCfg，编辑态出现）。
 * 状态都在主进程（config.wp，见 src/wallpaper.js），这里只负责显示；有变化主进程推 'wp' 事件过来。 */
const wpListeners = new Set();
desk.on('wp', v => wpListeners.forEach(f => f(v)));   // 只注册一次，模块重挂载时不会越积越多

function mountWallpaper(body) {
  let alive = true, v = null;
  // 预览是一个四面立方体：换到更新的一张往左转、换回更早的往右转，新图先贴在要转过来的那一面上
  body.innerHTML = `<div class="face front wp-face">
    <div class="stage wp-stage"><div class="cube">${'<div class="face wp-side"><div class="wp-pv"></div></div>'.repeat(4)}</div>
      <div class="wp-busy"><i></i>正在换壁纸…</div></div>
    <div class="wp-bar"></div><div class="wp-strip"></div></div>`;
  const main = $('.wp-face', body);
  const sides = [...body.querySelectorAll('.wp-side')];
  const spin = spinner($('.wp-stage', body), sides);
  let shown;   // 预览正面现在是哪张（id；null = 还没有壁纸；undefined = 还没画过）
  const { el: cfg, place: placeCfg, dispose: disposeCfg } = modCfg(body);
  const act = async p => { const r = await p; if (alive && r && r.error) toast(r.error, true); };
  // 历史按下载时间排（不按最近使用），「上一张」才是稳定的往回翻
  const byTime = () => [...v.items].sort((a, b) => b.at - a.at || 0);
  const srcName = () => (v.sources.find(s => s[0] === v.source) || [, ''])[1] + (v.source === 'custom' && v.q ? `「${v.q}」` : '');

  const render = () => {
    if (!v) return;
    const list = byTime(), cur = v.items.find(i => i.id === v.cur), id = cur ? cur.id : null;
    const paint = side => {
      const pv = $('.wp-pv', side);
      pv.style.backgroundImage = cur ? `url('${cur.thumb}')` : '';
      pv.innerHTML = cur ? `<div class="wp-cap" title="查看出处">${esc(cur.title)}</div>` : '<div class="wp-empty">还没有换过壁纸<br>点下面的「换一张」</div>';
      if (cur) $('.wp-cap', pv).onclick = () => desk.wpOpen(cur.id);
    };
    if (shown === undefined || id === shown) paint(sides[spin.index]);
    else {
      // 列表按时间新→旧：新的这张排在原来那张前面 = 往后换（左转），否则 = 往回翻（右转）
      const a = list.findIndex(it => it.id === shown), b = list.findIndex(it => it.id === id);
      const d = a < 0 || (b >= 0 && b < a) ? 1 : -1;
      paint(sides[((spin.index + d) % 4 + 4) % 4]);
      spin.step(d);
    }
    shown = id;
    $('.wp-busy', main).style.display = v.busy ? '' : 'none';
    $('.wp-bar', main).innerHTML = `
        <span class="src">${esc(srcName())}</span>
        <i class="prev" title="上一张">‹</i>
        <i class="fav ${cur && cur.fav ? 'on' : ''}" title="${cur && cur.fav ? '取消收藏' : '收藏'}">♥</i>
        <i class="next" title="按当前来源换一张">换一张 ›</i>`;
    $('.wp-strip', main).innerHTML = list.slice(0, 16).map(it => `<b data-id="${esc(it.id)}" class="${it.id === v.cur ? 'on' : ''}" title="${esc(it.title)}" style="background-image:url('${it.thumb}')">${it.fav ? '<em>♥</em>' : ''}</b>`).join('');
    $('.next', main).onclick = () => act(desk.wpNext());
    $('.fav', main).onclick = () => cur && desk.wpFav(cur.id);
    $('.prev', main).onclick = () => {
      const i = list.findIndex(it => it.id === v.cur), older = list[i + 1];
      older ? act(desk.wpApply(older.id)) : toast('已经是最早的一张了');
    };
    main.querySelectorAll('.wp-strip b').forEach(b => b.onclick = () => b.dataset.id !== v.cur && act(desk.wpApply(b.dataset.id)));
    const on = $('.wp-strip b.on', main);
    if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  let cfgKey = '';
  const renderCfg = () => {
    const key = v.source + '|' + v.every;
    if (key === cfgKey && cfg.contains(document.activeElement)) return;   // 正在输关键词时别把输入框重建掉
    cfgKey = key;
    const seg = (k, opts, curV) => `<div class="ec-seg wrap" data-key="${k}">${opts.map(([x, n]) => `<i data-v="${x}" class="${x === curV ? 'on' : ''}">${n}</i>`).join('')}</div>`;
    cfg.innerHTML = `<span>来源</span>${seg('source', v.sources, v.source)}` +
      (v.source === 'custom' ? `<span>关键词</span><input class="wp-q" placeholder="英文更准，如 mountain lake" value="${esc(v.q)}">` : '') +
      `<span>更换</span>${seg('every', v.everys, v.every)}`;
    cfg.querySelectorAll('.ec-seg i').forEach(i => i.onclick = () => desk.wpSet({ [i.parentNode.dataset.key]: i.dataset.v }));
    const q = $('.wp-q', cfg);
    if (q) {
      const save = () => q.value.trim() !== v.q && desk.wpSet({ q: q.value.trim() });
      q.onkeydown = e => { if (e.key === 'Enter') { save(); q.blur(); } };
      q.onblur = save;
    }
    placeCfg();
  };

  const onWp = nv => { if (!alive) return; v = nv; render(); renderCfg(); };
  wpListeners.add(onWp);
  desk.wpGet().then(onWp);
  return () => { alive = false; wpListeners.delete(onWp); spin.dispose(); disposeCfg(); };
}

/* ===================== 标签 =====================
 * 交互照搬 Claude Code 外壳（玻璃CC）顶栏的标签面板：
 *   · 顶部输入框：回车添加（新的排最上面），Shift / Ctrl+回车换行，截图可直接粘贴到光标处，点别处也会把写了的内容存进去；Esc 放弃
 *   · 点前面的方框 = 完成：打勾弹一下 → 这条从吊牌上「撕下来」（撕纸声）→ 飘进「已完成」（折叠区，保留两天自动清掉）
 *     点已完成里的 ✓ = 恢复：那条从已完成里揭起来，飞回列表最上面「啪」地贴上
 *   · 列表里每条最多显示 3 行。点文字 = 这条展开成一张大纸（先往下盖住下面的标签，再往左 / 右拉宽成横的长方形），
 *     在里面看全文、直接改（已完成的也能改）：回车保存（点别处也存），Ctrl+回车换行，清空 = 删除，Esc 放弃
 *   · 按住一条不动 0.22 秒再拖 = 调整顺序；右键 = 删除；点缩略图放大 / 缩小
 * 数据存在 config.tagNotes = { active: [{ id, ts, parts: [{ t: 'text'|'img', v }] }], done: [ …, doneAt ] }，
 * 第一次从旧版 config.tags（[{ id, t }]）迁移过来，旧键不删。
 * 外观固定吊牌（牛皮纸 + 金属扣眼 + 棉绳），旧的 config.tagTheme 不再读。 */
const TG_KEEP = 2 * 86400e3, TG_HOLD = 220, TG_SLOP = 6;

/* 标签的音效，WebAudio 现场合成（用到才建 AudioContext）：
 *   tear(len, vol)  撕纸：一串越来越密、越来越响的纤维断裂"颗粒"，垫一层往高处扫的"嘶——"，最后脱开那一下
 *   stick()         贴回：闷的一声"啪"（短促低频 + 中频噪声），再跟一下抹平的轻擦 */
const TgSound = (() => {
  let ctx = null, bus = null, noise = null;
  const ac = () => {
    if (!ctx) {
      ctx = new AudioContext();
      bus = ctx.createGain(); bus.gain.value = .6; bus.connect(ctx.destination);
      noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };
  const grain = (t, dur, freq, q, amp) => {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noise; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(amp, t + .002); g.gain.exponentialRampToValueAtTime(.001, t + dur);
    s.connect(f); f.connect(g); g.connect(bus);
    s.start(t, Math.random() * .9, dur + .02);
  };
  function tear(len = .42, vol = 1) {
    ac();
    const t0 = ctx.currentTime + .01;
    for (let t = t0; t < t0 + len;) {
      const k = (t - t0) / len;
      grain(t, .01 + Math.random() * .03, 1600 + Math.random() * 3800, 1 + Math.random() * 2.5, vol * (.12 + .5 * k) * (.4 + Math.random() * .6));
      t += .003 + Math.random() * .014 * (1 - k * .6);
    }
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noise; f.type = 'bandpass'; f.Q.value = .8;
    f.frequency.setValueAtTime(1300, t0); f.frequency.linearRampToValueAtTime(3400, t0 + len);
    g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(.16 * vol, t0 + len * .8); g.gain.exponentialRampToValueAtTime(.001, t0 + len + .08);
    s.connect(f); f.connect(g); g.connect(bus); s.start(t0, 0, len + .12);
    grain(t0 + len, .07, 2600, .9, .7 * vol);
  }
  function stick() {
    ac();
    const t = ctx.currentTime + .005, o = ctx.createOscillator(), g = ctx.createGain();
    grain(t, .05, 850, .7, .9);
    o.frequency.setValueAtTime(170, t); o.frequency.exponentialRampToValueAtTime(65, t + .08);
    g.gain.setValueAtTime(.5, t); g.gain.exponentialRampToValueAtTime(.001, t + .1);
    o.connect(g); g.connect(bus); o.start(t); o.stop(t + .12);
    grain(t + .06, .13, 3000, .6, .12);
  }
  return { tear, stick };
})();

function mountTags(body) {
  let alive = true, doneOpen = false, seq = 0, dragEndedAt = 0, press = null, drag = null;
  const data = () => {
    if (!config.tagNotes) {
      config.tagNotes = { active: (config.tags || []).map(x => ({ id: x.id, ts: Date.now(), parts: [{ t: 'text', v: x.t }] })), done: [] };
      saveSoon(['tagNotes']);
    }
    return config.tagNotes;
  };
  const save = () => saveSoon(['tagNotes']);
  const uid = () => 't' + Date.now().toString(36) + (seq++).toString(36);

  // 棉绳画在卡片外面（卡片用 mask 打孔切角，里面的东西出不了卡片边）；绳子从扣眼穿出去往左上甩
  body.innerHTML = `<div class="tg-wrap">
    <svg class="tg-string" viewBox="0 0 120 90" preserveAspectRatio="none"><path d="M112 66 C 92 62, 70 70, 52 52 S 22 10, 2 4"/><path class="tw" d="M112 66 C 92 62, 70 70, 52 52 S 22 10, 2 4"/></svg>
    <div class="tg-card"><i class="tg-hole"></i>
      <div class="sk-head"><span class="tg-back" title="返回（Esc 放弃修改）">‹ 返回</span><span class="title">标签</span><span class="time tg-n"></span></div>
      <div class="tg-add"><div class="tg-input empty" contenteditable="true" spellcheck="false" data-ph="写一条，回车添加 · 可粘贴截图"></div></div>
      <div class="tg-body"></div>
    </div></div>`;
  const list = $('.tg-body', body), input = $('.tg-input', body), addWrap = $('.tg-add', body);
  // 返回键：展开一条时才露出来（按下那一刻 pointerdown 已经算点到外面、存了收起，这里兜个底）
  $('.tg-back', body).onclick = () => { if (solo) solo.close(true); };
  body.dataset.theme = 'tag';

  /* ---------- 列表 ---------- */
  const purge = () => {
    const d = data(), n = d.done.length;
    d.done = d.done.filter(it => Date.now() - (it.doneAt || 0) < TG_KEEP);
    return d.done.length !== n;
  };
  /* 勾选框：存在文字里，行首「☐ 」= 没勾、「☑ 」= 勾了（旧数据、复制出去都还是普通文字）。
   * 画的时候这种行包成 .tg-li（勾了加 .on 划横线），行首换成 .tg-ck 方框（不可编辑，点它切换） */
  const CK_RE = /^([☐☑]) ?/;
  const ckEl = () => {
    const b = document.createElement('i');
    b.className = 'tg-ck'; b.contentEditable = 'false';
    return b;
  };
  const paintText = (el, v) => {
    const lines = v.split('\n');
    let buf = '';
    const flush = () => { if (!buf) return; const sp = document.createElement('span'); sp.className = 'tg-tx'; sp.textContent = buf; el.appendChild(sp); buf = ''; };
    lines.forEach((ln, i) => {
      const nl = i < lines.length - 1 ? '\n' : '', m = ln.match(CK_RE);
      if (!m) { buf += ln + nl; return; }
      flush();
      const li = document.createElement('span');
      li.className = 'tg-li' + (m[1] === '☑' ? ' on' : '');
      li.append(ckEl(), document.createTextNode(ln.slice(m[0].length)));
      el.appendChild(li);
      buf += nl;
    });
    flush();
  };
  const paint = (el, parts) => {
    el.innerHTML = '';
    for (const p of parts) {
      if (p.t === 'img') { const im = document.createElement('img'); im.className = 'tg-img'; im.src = p.v; el.appendChild(im); }
      else paintText(el, p.v);
    }
  };
  // 点方框：切换这一行勾没勾（只改画面，存不存由调用方定）
  const toggleCk = ck => { const li = ck.closest('.tg-li'); if (li) li.classList.toggle('on'); };

  const render = () => {
    if (purge()) save();
    const { active, done } = data();
    $('.tg-n', body).textContent = active.length ? `${active.length} 条` : '';
    const prev = snap(), sy = list.scrollTop;
    list.innerHTML = '';
    if (!active.length && !done.length) list.innerHTML = '<div class="tg-empty">还没有标签，在上面写一条，回车添加</div>';
    active.forEach(it => list.appendChild(rowEl(it, false)));
    if (done.length) {
      const sec = document.createElement('div');
      sec.className = 'tg-sec' + (doneOpen ? ' open' : '');
      sec.dataset.fid = 'sec:done';
      sec.innerHTML = `<span class="chev">▶</span><span>已完成 · ${done.length}</span>`;
      sec.onclick = () => { doneOpen = !doneOpen; render(); };
      list.appendChild(sec);
      if (doneOpen) done.forEach(it => list.appendChild(rowEl(it, true)));
    }
    list.scrollTop = Math.min(sy, Math.max(0, list.scrollHeight - list.clientHeight));
    flip(prev);
  };

  const rowEl = (it, isDone) => {
    const row = document.createElement('div');
    row.className = 'tg-row' + (isDone ? ' is-done' : '');
    row.dataset.fid = it.id;
    const cb = document.createElement('b');
    cb.className = 'tg-cb' + (isDone ? ' on' : '');
    cb.textContent = isDone ? '✓' : '';
    cb.title = isDone ? '取消完成' : '完成';
    cb.onclick = e => {
      e.stopPropagation();
      if (row.classList.contains('busy') || main.isContentEditable) return;
      row.classList.add('busy');
      if (isDone) return restick(it, row);
      cb.classList.add('on', 'pop'); cb.textContent = '✓';
      setTimeout(() => { if (alive) tearOff(it, row); }, 220);
    };
    const main = document.createElement('div');
    main.className = 'tg-main clip' + (isDone ? ' done' : '');
    paint(main, it.parts);
    const clamped = () => main.classList.contains('clip') && main.scrollHeight > main.clientHeight + 1;
    main.onclick = e => {
      if (Date.now() - dragEndedAt < 250) return;
      // 列表里直接点方框也能勾，不用先展开
      if (e.target.classList.contains('tg-ck')) { toggleCk(e.target); it.parts = serialize(main); save(); return; }
      openSolo(it, isDone, row, main);
    };
    row.append(cb, main);
    row.oncontextmenu = e => {
      if (main.isContentEditable) return;
      e.preventDefault(); e.stopPropagation(); cancelPress();
      openListMenu(e.clientX, e.clientY, row, [{ label: '删除', icon: 'trash', danger: true, run: () => remove(it.id, isDone) }]);
    };
    // 按住不动一会儿再拖 = 排序（已完成的不排，它们自己会过期）
    if (!isDone) row.onpointerdown = e => {
      if (e.button !== 0 || main.isContentEditable || e.target.closest('.tg-cb')) return;
      cancelPress();
      press = { el: row, x: e.clientX, y: e.clientY, timer: setTimeout(() => beginDrag(), TG_HOLD) };
    };
    requestAnimationFrame(() => { main.title = clamped() ? '点击展开看全文 / 编辑' : '点击编辑'; });
    return row;
  };

  const move = (id, from, to) => {
    const d = data(), i = d[from].findIndex(x => x.id === id);
    if (i < 0) return;
    const [it] = d[from].splice(i, 1);
    if (to === 'done') it.doneAt = Date.now(); else delete it.doneAt;
    d[to].unshift(it);
    save(); render();
  };
  const remove = (id, isDone) => {
    const arr = data()[isDone ? 'done' : 'active'], i = arr.findIndex(x => x.id === id);
    if (i >= 0) { arr.splice(i, 1); save(); render(); }
  };

  /* ---------- 长按拖动排序 ---------- */
  const cancelPress = () => { if (press) { clearTimeout(press.timer); press = null; } };
  const dragOk = el => !!el && el.classList.contains('tg-row') && !el.classList.contains('is-done');
  const beginDrag = () => {
    if (!press) return;
    drag = { el: press.el, startY: press.y, moved: false };
    press = null;
    drag.el.classList.add('dragging');
    document.body.classList.add('tg-dragging');
  };
  const onMove = e => {
    if (press && (Math.abs(e.clientX - press.x) > TG_SLOP || Math.abs(e.clientY - press.y) > TG_SLOP)) cancelPress();
    if (!drag) return;
    e.preventDefault();
    const d = drag;
    d.moved = true;
    d.el.style.transform = `translateY(${e.clientY - d.startY}px)`;
    // 中线越过邻居就换位，同时把起点挪掉邻居的高度，行才粘在指针上
    const r = d.el.getBoundingClientRect(), mid = r.top + r.height / 2;
    const p = d.el.previousElementSibling, n = d.el.nextElementSibling;
    if (dragOk(p)) { const pr = p.getBoundingClientRect(); if (mid < pr.top + pr.height / 2) { list.insertBefore(d.el, p); d.startY -= pr.height; } }
    if (dragOk(n)) { const nr = n.getBoundingClientRect(); if (mid > nr.top + nr.height / 2) { list.insertBefore(d.el, n.nextElementSibling); d.startY += nr.height; } }
    d.el.style.transform = `translateY(${e.clientY - d.startY}px)`;
  };
  const endDrag = commit => {
    cancelPress();
    const d = drag;
    if (!d) return;
    drag = null;
    d.el.style.transform = '';
    d.el.classList.remove('dragging');
    document.body.classList.remove('tg-dragging');
    if (commit && d.moved) {
      const ids = [...list.querySelectorAll('.tg-row:not(.is-done)')].map(el => el.dataset.fid);
      const byId = new Map(data().active.map(it => [it.id, it]));
      data().active = ids.map(id => byId.get(id)).filter(Boolean);
      save();
      dragEndedAt = Date.now();   // 吞掉这次松手产生的 click，免得拖完顺手进了编辑
    }
    render();
  };
  const onUp = () => endDrag(true);
  const onBlurWin = () => endDrag(false);
  addEventListener('pointermove', onMove);
  addEventListener('pointerup', onUp);
  addEventListener('blur', onBlurWin);

  /* ---------- 撕下 / 贴回 ----------
   * 都是做一张「纸条」替身（.tg-strip，挂在 document.body 上，不受卡片 mask 裁切）盖在原行位置上演：
   * 撕下：原行藏起来留个空 → 撕口从左往右推过去，撕开的左半截绕撕口越翘越高、粘着的右半截越来越短（撕纸声）
   *       → 撕完数据移到已完成并重排（FLIP 把空收掉）→ 整条往上一抛、摆正落进「已完成」（不翻转；收着时落到标题上淡掉），标题跳一下
   * 贴回：纸条从已完成里揭起来 → 数据移回列表最上面 → 纸条飞过去、在上方悬一下再「啪」地压下（贴纸声），真行这时才露出来 */
  const stripOf = (it, row, done) => {
    const r = row.getBoundingClientRect();
    const st = document.createElement('div');
    st.className = 'tg-strip';
    Object.assign(st.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    // 上下两条毛边：随机锯齿，撕出来的纸边不会是直的
    const edge = (y0, dir) => { const pts = []; for (let x = 0; x <= 100; x += 2 + Math.random() * 3) pts.push(`${Math.min(x, 100).toFixed(1)}% ${y0 + dir * Math.random() * 3}px`); pts.push(`100% ${y0}px`); return pts; };
    const top = edge(0, 1), bot = edge(0, -1).map(p => p.replace(/(-?[\d.]+)px$/, (_, v) => `calc(100% + ${v}px)`)).reverse();
    st.innerHTML = `<div class="tg-piece"><div class="tg-paper" style="clip-path:polygon(${[...top, ...bot].join(',')})"><b class="tg-cb${done ? ' on' : ''}">${done ? '✓' : ''}</b><div class="tg-main${done ? ' done' : ''}"></div></div></div>`;
    paint(st.querySelector('.tg-main'), it.parts);
    document.body.appendChild(st);
    return { st, r };
  };
  const tearOff = (it, row) => {
    const { st, r } = stripOf(it, row, true);
    row.style.visibility = 'hidden';
    // 拆成左右两片：左片 = 已经撕开的部分（绕撕口翘起来），右片 = 还粘在卡上的部分；撕口每帧往右推
    const right = st.firstElementChild, pr = right.querySelector('.tg-paper');
    const left = right.cloneNode(true), pl = left.querySelector('.tg-paper');
    st.appendChild(left);
    const W = r.width, H = pr.offsetHeight, rnd = (a, b) => a + Math.random() * (b - a);
    const tops = [], bots = [], cut = [];
    for (let x = 0; x <= W; x += rnd(4, 8)) { tops.push([x, rnd(0, 3)]); bots.push([x, H - rnd(0, 3)]); }
    for (let y = 0; y <= H; y += 3) cut.push([rnd(-2.5, 2.5), y]);
    cut[cut.length - 1][1] = H;
    const pts = a => 'polygon(' + a.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(',') + ')';
    const frame = f => {
      const fx = f * W, line = cut.map(([j, y]) => [fx + j, y]);
      pl.style.clipPath = pts([[0, tops[0][1]], ...tops.filter(p => p[0] < fx), ...line, ...bots.filter(p => p[0] < fx).reverse()]);
      pr.style.clipPath = pts([...line.slice(0, 1), ...tops.filter(p => p[0] > fx), [W, 0], [W, H], ...bots.filter(p => p[0] > fx).reverse(), ...line.slice().reverse()]);
      // 翘起来的角度随撕开的长度变大（绕右边的撕口顺时针转 = 左端往上抬）；撕的时候一顿一顿的，带一点抖
      const th = 1.5 + 11 * f, ty = -(1 + 7 * f), sh = (1 - f) * rnd(-.5, .5);
      left.style.transformOrigin = `${fx}px 50%`;
      left.style.transform = `translate(${sh}px,${ty}px) rotate(${th}deg)`;
      left.style.filter = `drop-shadow(0 ${2 + 7 * f}px ${2 + 8 * f}px rgba(0,0,0,${.15 + .2 * f}))`;
    };
    frame(0);
    const T = 520, t0 = performance.now();
    TgSound.tear(T / 1000, .55);   // 音量 0~1，1 太吵
    const tick = now => {
      if (!alive) return st.remove();
      const p = Math.min(1, (now - t0) / T);
      // 先慢后快地撕开，再叠一点"卡一下、松一下"的顿挫
      const f = Math.min(1, Math.max(0, p * p * (3 - 2 * p) + .018 * Math.sin(p * 52) * (1 - p)));
      frame(p < 1 ? f : 1);
      if (p < 1) return requestAnimationFrame(tick);
      right.remove();
      toss();
    };
    requestAnimationFrame(tick);
    // 撕完了，整条往上抛再掉进「已完成」
    const toss = () => {
      move(it.id, 'active', 'done');
      // 已完成展开着：落到它在已完成里的那一行上；收着：同样的走法落到标题上淡掉
      const dst = list.querySelector(`.tg-row.is-done[data-fid="${it.id}"]`);
      if (dst) Object.assign(dst.style, { transition: 'none', transform: '', visibility: 'hidden' });
      const sec = list.querySelector('.tg-sec'), t = (dst || sec) && (dst || sec).getBoundingClientRect();
      const dx = !t ? 30 : t.left - r.left;
      const dy = !t ? 60 : dst ? t.top - r.top : t.top + t.height / 2 - (r.top + r.height / 2);
      const D = 640;
      left.animate([{ transform: left.style.transform, filter: left.style.filter }, { transform: 'none', filter: 'drop-shadow(0 1px 1px rgba(0,0,0,.15))' }],
        { duration: D, easing: 'ease-in-out', fill: 'forwards' });
      const fly = st.animate([
        { transform: 'none', opacity: 1, easing: 'cubic-bezier(.2,.6,.4,1)' },   // 往上抛：先快后慢
        { transform: `translate(${dx * .4}px,${Math.min(dy, 0) * .3 - 48}px) rotate(-14deg) scale(.92)`, opacity: 1, offset: .4, easing: 'cubic-bezier(.6,0,.8,.6)' },   // 往下掉：越掉越快
        dst ? { transform: `translate(${dx}px,${dy}px) rotate(0deg)`, opacity: .7 }
            : { transform: `translate(${dx}px,${dy}px) rotate(0deg) scale(.7)`, opacity: 0 },
      ], { duration: D, fill: 'forwards' });
      fly.onfinish = () => {
        st.remove();
        if (dst) Object.assign(dst.style, { visibility: '', transition: '' });
        const s2 = list.querySelector('.tg-sec');
        if (s2) { s2.classList.remove('bump'); void s2.offsetWidth; s2.classList.add('bump'); }
      };
    };
  };
  const restick = (it, row) => {
    const { st, r } = stripOf(it, row, false);
    row.style.visibility = 'hidden';
    TgSound.tear(.16, .45);   // 从已完成里揭起来，轻轻一下
    move(it.id, 'done', 'active');
    list.scrollTop = 0;
    const dst = list.querySelector(`.tg-row[data-fid="${it.id}"]`);
    if (!dst) return st.remove();
    Object.assign(dst.style, { transition: 'none', transform: '', visibility: 'hidden' });
    const t = dst.getBoundingClientRect(), dx = t.left - r.left, dy = t.top - r.top;
    const sx = t.width / r.width, D = 640;
    const anim = st.animate([
      { transform: 'none', filter: 'drop-shadow(0 1px 1px rgba(0,0,0,.15))' },
      { transform: 'translate(-2px,-6px) rotate(3deg) scale(1.03)', filter: 'drop-shadow(0 8px 10px rgba(0,0,0,.3))', offset: .18 },
      { transform: `translate(${dx}px,${dy - 26}px) rotate(-2.5deg) scale(${sx * 1.07})`, filter: 'drop-shadow(0 16px 16px rgba(0,0,0,.32))', offset: .72 },
      { transform: `translate(${dx}px,${dy + 1}px) rotate(0) scale(${sx * .97})`, filter: 'drop-shadow(0 1px 1px rgba(0,0,0,.2))', offset: .86 },
      { transform: `translate(${dx}px,${dy}px) scale(${sx})`, filter: 'drop-shadow(0 1px 1px rgba(0,0,0,.15))' },
    ], { duration: D, easing: 'cubic-bezier(.3,.6,.4,1)', fill: 'forwards' });
    setTimeout(() => { if (alive) TgSound.stick(); }, D * .84);
    anim.onfinish = () => {
      st.remove();
      Object.assign(dst.style, { visibility: '', transition: '' });
      dst.classList.add('tg-stick');
      setTimeout(() => dst.classList.remove('tg-stick'), 420);
    };
  };

  /* ---------- 动画：FLIP ---------- */
  const snap = () => new Map([...list.querySelectorAll('[data-fid]')].map(el => [el.dataset.fid, el.getBoundingClientRect()]));
  const flip = prev => {
    if (!prev.size) return;
    for (const el of list.querySelectorAll('[data-fid]')) {
      const a = prev.get(el.dataset.fid), b = el.getBoundingClientRect();
      if (!a) { el.classList.add('tg-in'); setTimeout(() => el.classList.remove('tg-in'), 300); continue; }
      const dy = a.top - b.top;
      if (Math.abs(dy) < 1 || Math.abs(dy) > 2000) continue;
      el.style.transition = 'none';
      el.style.transform = `translateY(${dy}px)`;
      requestAnimationFrame(() => {
        el.style.transition = 'transform .3s cubic-bezier(.22,.8,.24,1)';
        el.style.transform = '';
        setTimeout(() => { el.style.transition = ''; }, 300);
      });
    }
  };

  /* ---------- 可编辑框：文字 + 图片按阅读顺序存成 parts ---------- */
  const serialize = root => {
    const parts = [];
    const text = s => { if (!s) return; const l = parts[parts.length - 1]; if (l && l.t === 'text') l.v += s; else parts.push({ t: 'text', v: s }); };
    const endsNL = () => { const l = parts[parts.length - 1]; return !l || (l.t === 'text' && /\n$/.test(l.v)); };
    const walk = node => {
      for (const ch of node.childNodes) {
        if (ch.nodeType === 3) text(ch.nodeValue);
        else if (ch.classList && ch.classList.contains('tg-ck')) { if (!endsNL()) text('\n'); text(ch.closest('.tg-li.on') ? '☑ ' : '☐ '); }
        else if (ch.nodeName === 'IMG') { if (ch.src) parts.push({ t: 'img', v: ch.src }); }
        else if (ch.nodeName === 'BR') text('\n');
        else if (ch.nodeType === 1) { if (/^(DIV|P)$/.test(ch.nodeName) && !endsNL()) text('\n'); walk(ch); }
      }
    };
    walk(root);
    if (parts[0] && parts[0].t === 'text') parts[0].v = parts[0].v.replace(/^\n+/, '');
    const tail = parts[parts.length - 1];
    if (tail && tail.t === 'text') { tail.v = tail.v.replace(/\s+$/, ''); if (!tail.v) parts.pop(); }
    return parts.filter(p => p.t === 'img' || p.v);
  };
  /* 选区覆盖到的每一行加上（add）/ 去掉行首勾选框。做法：选区两头插两个占位字符 → 整段序列化成文字按行改 →
   * 重画 → 找回占位字符的位置恢复选区再删掉它们。图片先换成占位字符参与分行，改完再换回去 */
  const setChecks = (root, add) => {
    const sel = getSelection();
    if (!sel.rangeCount) return;
    const r = sel.getRangeAt(0), A = '\uE000', B = '\uE001', IMG = '\uE002';
    const re = r.cloneRange(); re.collapse(false); re.insertNode(document.createTextNode(B));
    const rs = r.cloneRange(); rs.collapse(true); rs.insertNode(document.createTextNode(A));
    const imgs = [];
    const str = serialize(root).map(p => p.t === 'img' ? (imgs.push(p.v), IMG) : p.v).join('');
    const i0 = str.indexOf(A), i1 = str.indexOf(B);
    if (i0 < 0 || i1 < 0) return;
    const ls = str.lastIndexOf('\n', i0) + 1, le = str.indexOf('\n', i1) < 0 ? str.length : str.indexOf('\n', i1);
    const bare = ln => ln.replace(/[\uE000\uE001]/g, '');
    const lines = str.slice(ls, le).split('\n');
    // 加的时候跳过空行；全是空行（光标停在空行上）就照加，方便从空行开始写清单
    const blank = ln => !bare(ln).replace(CK_RE, '').trim();
    const all = lines.every(blank);
    const out = lines.map(ln => {
      const lead = ln.match(/^[\uE000\uE001]*/)[0], rest = ln.slice(lead.length);
      // 「☐ 」要放在占位字符前面：放后面的话重画时行首不是 ☐，这一行会被当普通文字，画出个小一号的 ☐ 字符
      if (add) return CK_RE.test(rest) || (!all && blank(ln)) ? ln : '☐ ' + lead + rest;
      return lead + rest.replace(CK_RE, '');
    });
    const s2 = str.slice(0, ls) + out.join('\n') + str.slice(le);
    let k = 0;
    const parts = [];
    s2.split(IMG).forEach((t, i) => { if (i) parts.push({ t: 'img', v: imgs[k++] }); if (t) parts.push({ t: 'text', v: t }); });
    paint(root, parts);
    const find = ch => {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) { const i = n.nodeValue.indexOf(ch); if (i >= 0) { n.deleteData(i, 1); return [n, i]; } }
      return null;
    };
    const a = find(A), b = find(B);
    if (a && b) { const nr = document.createRange(); nr.setStart(a[0], a[1]); nr.setEnd(b[0], b[1]); sel.removeAllRanges(); sel.addRange(nr); }
  };
  const syncEmpty = () => input.classList.toggle('empty', !input.textContent && !input.querySelector('img'));
  const isEmpty = () => !input.textContent.trim() && !input.querySelector('img');
  const insertNode = (root, node) => {
    const sel = getSelection();
    if (sel.rangeCount && root.contains(sel.anchorNode)) {
      const r = sel.getRangeAt(0);
      r.deleteContents(); r.insertNode(node); r.setStartAfter(node); r.collapse(true);
      sel.removeAllRanges(); sel.addRange(r);
    } else root.appendChild(node);
    if (root === input) syncEmpty();
  };
  const insertText = (root, s) => {
    const frag = document.createDocumentFragment();
    s.split('\n').forEach((ln, i) => { if (i) frag.appendChild(document.createElement('br')); if (ln) frag.appendChild(document.createTextNode(ln)); });
    const last = frag.lastChild, sel = getSelection();
    if (sel.rangeCount && root.contains(sel.anchorNode)) {
      const r = sel.getRangeAt(0);
      r.deleteContents(); r.insertNode(frag);
      if (last) { r.setStartAfter(last); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); }
    } else root.appendChild(frag);
    // 以换行结尾、后面又没东西了：末尾的 <br> 不占行，得再垫一个光标才落得到新的空行上（中间插就不能垫，否则多出一个空行）
    if (/\n$/.test(s) && last) {
      const after = document.createRange();
      after.setStartAfter(last); after.setEnd(root, root.childNodes.length);
      if (!after.toString() && !after.cloneContents().querySelector('img,br')) last.after(document.createElement('br'));
    }
    if (root === input) syncEmpty();
  };
  // 键盘换行：交给浏览器的 insertLineBreak（它自己处理行尾占位和光标），不支持时才走 insertText
  const plainNewline = root => { if (!document.execCommand('insertLineBreak')) insertText(root, '\n'); if (root === input) syncEmpty(); };
  /* 序号接龙（跟笔记本软件一样）：光标所在行以 "1." 开头，换行后下一行自动带上 "2."；
   * 空的一条（只剩 "3. "）上再换行 = 收尾，把序号擦掉。"3.5" 这种小数不算序号，勾选框行 / 图片行也不接 */
  const NUM_RE = /^(\d+)\.(?!\d)([ \t　]*)/;
  const flatText = frag => {
    let s = '';
    const walk = n => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) s += c.data;
        else if (c.nodeName === 'BR') s += '\n';
        else if (c.nodeType === 1) {
          if (c.matches('img, .tg-ck')) s += '￼';
          else { if (/^(DIV|P)$/.test(c.nodeName) && s && !s.endsWith('\n')) s += '\n'; walk(c); }
        }
      }
    };
    walk(frag);
    return s;
  };
  const newline = root => {
    const sel = getSelection();
    if (sel.rangeCount && sel.isCollapsed && root.contains(sel.anchorNode)) {
      const r = sel.getRangeAt(0), b = document.createRange(), a = document.createRange();
      b.setStart(root, 0); b.setEnd(r.endContainer, r.endOffset);
      a.setStart(r.endContainer, r.endOffset); a.setEnd(root, root.childNodes.length);
      const lines = flatText(b.cloneContents()).split('\n'), cur = lines[lines.length - 1];
      const m = cur.match(NUM_RE);
      if (m) {
        const emptyItem = cur === m[0] && !flatText(a.cloneContents()).split('\n')[0].trim();
        if (emptyItem && lines.length > 1 && NUM_RE.test(lines[lines.length - 2])) {
          for (let i = 0; i < m[0].length; i++) sel.modify('extend', 'backward', 'character');
          document.execCommand('delete');
        } else {
          plainNewline(root);
          document.execCommand('insertText', false, `${Number(m[1]) + 1}.${m[2] || ' '}`);
        }
        if (root === input) syncEmpty();
        return;
      }
    }
    plainNewline(root);
  };
  // 截图缩到 1200px 以内转 JPEG 再存，原图动辄几 MB，会把配置文件撑大
  const shrink = (file, cb) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const s = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * s)); c.height = Math.max(1, Math.round(img.naturalHeight * s));
      const cx = c.getContext('2d');
      cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
      cx.drawImage(img, 0, 0, c.width, c.height);
      cb(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); cb(null); };
    img.src = url;
  };
  const onPaste = (root, e) => {
    e.preventDefault();
    const dt = e.clipboardData, f = [...((dt && dt.items) || [])].find(it => it.kind === 'file' && /^image\//.test(it.type));
    if (f) {
      const im = document.createElement('img');
      insertNode(root, im);
      if (root === input) addWrap.classList.add('expanded');
      shrink(f.getAsFile(), u => { if (u) im.src = u; else im.remove(); if (root === input) syncEmpty(); });
    } else {
      const t = dt ? dt.getData('text/plain') : '';   // 只收纯文本，网页复制来的富文本格式不要
      if (t) insertText(root, t);
    }
  };

  /* ---------- 点开一条：无关的先隐去，这一条移到上面再展开 ----------
   * 全程跟吊牌融在一起，不浮起、不加底色和投影。这一条的字由 .tg-sheet 接管（卡片里透明的绝对定位层，
   * left/right/top/bottom 按卡片算，模块变大它跟着变大），原行的字藏起，位置完全对齐，看不出换了元素：
   *   ① 隐去：输入框、别的标签（连这一行的勾选框）淡掉
   *   ② 上移：这一条的字移到标题正下方
   *   ③ 往下展开：字展开到全文，铺满到卡片底；模块同时拉高到 440（放不下往上挪，最多屏高）
   *   ④ 横向展开：模块往空间大的一侧加宽到 高 × 1.6（最多屏宽 60%）
   *   ⑤ 返回：标题「标签」往右让一点，「‹ 返回」在左上角淡入
   * 收起倒着来：返回隐去、标题回位 → 收窄 → 缩矮、字缩回 3 行 → 移回那一行 → 别的东西淡回来。
   * 模块大小只改元素样式，不动保存的布局；进编辑态直接存了还原 */
  const modEl = body.parentNode, T_FADE = 180, T_MOVE = 220, T_ROLL = 260, T_WIDE = 300;
  let solo = null;
  const openSolo = (it, isDone, row, main) => {
    const p = config.layout && config.layout.tags;
    if (solo || !p || document.body.classList.contains('edit')) return;
    const card = $('.tg-card', body), head = $('.sk-head', card);
    const cr = card.getBoundingClientRect(), rr = row.getBoundingClientRect(), mr = main.getBoundingClientRect(), lr = list.getBoundingClientRect();
    const timers = [];
    const later = (fn, ms) => timers.push(setTimeout(fn, ms));
    const resizing = on => modEl.classList.toggle('sk-resize', on);
    const px = v => Math.round(v) + 'px';

    const sh = document.createElement('div');
    sh.className = 'tg-sheet';
    const tx = document.createElement('div');
    tx.className = 'tg-main editing clip' + (isDone ? ' done' : '');
    tx.spellcheck = false;
    paint(tx, it.parts);
    sh.appendChild(tx);
    // 字的位置跟原行对齐：内边距 = 原行里字离行边的距离
    const top0 = Math.max(rr.top, lr.top) - cr.top, h0 = Math.min(rr.bottom, lr.bottom) - Math.max(rr.top, lr.top);
    Object.assign(sh.style, {
      left: px(rr.left - cr.left), right: px(cr.right - rr.right), top: px(top0), bottom: px(cr.height - top0 - h0),
      padding: `${px(mr.top - rr.top)} ${px(rr.right - mr.right)} 0 ${px(mr.left - rr.left)}`,
    });
    card.appendChild(sh);
    main.style.visibility = 'hidden';
    card.classList.add('solo');   // ① 隐去
    tx.contentEditable = 'true';
    tx.focus();
    const sel = getSelection(), rg = document.createRange();
    rg.selectNodeContents(tx); rg.collapse(false); sel.removeAllRanges(); sel.addRange(rg);

    const W = innerWidth, H = innerHeight;
    const x = p.x / 100 * W, y = p.y / 100 * H, w = p.w / 100 * W, h = p.h / 100 * H;
    const nh = Math.max(Math.min(Math.max(h, 440), H - 16), h), nw = Math.max(Math.min(Math.max(w, nh * 1.6), W * 0.6), w);
    const tall = nh > h + 20, wide = nw > w + 20, toLeft = x + w / 2 > W / 2;
    const headBot = head.offsetTop + head.offsetHeight + 4, padB = cr.bottom - lr.bottom;
    /* 动画尽量不碰布局：移动用 transform，往下展开 / 收回用 clip-path 露出 / 盖住，只有模块本身的拉伸走 left/top/width/height。
     * 换算的那一下（transform 落成 top、clip 落成 bottom）都在没有过渡的同一帧里做，画面不动 */
    const fx = (props, ms) => { sh.style.transition = props.map(k => `${k} ${ms}ms cubic-bezier(.3,.8,.3,1)`).join(','); };
    const hS = cr.height - headBot - padB;   // 展开后（模块拉高前）纸的高度
    modEl.style.zIndex = 20;
    let t = T_FADE;
    later(() => { fx(['transform'], T_MOVE); sh.style.transform = `translateY(${headBot - top0}px)`; }, t);   // ② 上移（高度不变）
    t += T_MOVE;
    later(() => {   // ③ 往下展开 + 模块拉高
      sh.style.transition = 'none';
      Object.assign(sh.style, { transform: '', top: px(headBot), bottom: px(padB), clipPath: `inset(0 0 ${px(hS - h0)} 0)` });
      tx.classList.remove('clip');
      void sh.offsetHeight;
      fx(['clip-path'], T_ROLL);
      sh.style.clipPath = 'inset(0 0 0 0)';
      if (tall) { resizing(true); Object.assign(modEl.style, { top: clamp(y, 8, H - nh - 8) / H * 100 + '%', height: nh / H * 100 + '%' }); }
    }, t);
    t += T_ROLL;
    if (wide) {
      later(() => {   // ④ 横向展开
        const nx = clamp(toLeft ? x + w - nw : x, 8, W - nw - 8);
        resizing(true); Object.assign(modEl.style, { left: nx / W * 100 + '%', width: nw / W * 100 + '%' });
      }, t);
      t += T_WIDE;
    }
    later(() => { resizing(false); Object.assign(sh.style, { transition: '', clipPath: '' }); card.classList.add('back-on'); }, t);   // ⑤ 返回

    let closing = false;
    const close = (keep, instant) => {
      if (closing) return;
      closing = true;
      timers.forEach(clearTimeout); timers.length = 0;
      tx.removeEventListener('keydown', onKey); tx.removeEventListener('paste', paste);
      document.removeEventListener('pointerdown', outside, true);
      editMo.disconnect();
      tx.contentEditable = 'false';
      card.classList.remove('back-on');
      const parts = keep ? serialize(tx) : null;
      const arr = data()[isDone ? 'done' : 'active'];
      let gone = false;
      if (parts && !parts.length) { const i = arr.findIndex(x => x.id === it.id); if (i >= 0) { arr.splice(i, 1); save(); gone = true; } }   // 清空 = 删除
      else if (parts && JSON.stringify(parts) !== JSON.stringify(it.parts)) { it.parts = parts; save(); }
      const end = () => {
        if (sh.isConnected) sh.remove();
        card.classList.remove('solo');
        resizing(false); modEl.style.zIndex = ''; solo = null;
      };
      if (instant) { place(modEl, p); end(); if (alive) render(); return; }
      // 列表趁现在（还隐着）按新内容重画，别挤到后面跟动画抢同一帧
      if (alive) render();
      const nr = !gone && list.querySelector(`.tg-row[data-fid="${it.id}"]`), nm = nr && nr.querySelector('.tg-main');
      if (nm) nm.style.visibility = 'hidden';
      const st = modEl.style;
      let t = 200;   // 等返回隐去、标题回位
      if (wide) {
        later(() => { resizing(true); Object.assign(st, { left: p.x + '%', width: p.w + '%' }); }, t);
        t += T_WIDE;
      }
      later(() => {   // 缩矮、字缩回 3 行（bottom 按原来的卡片高度算）
        tx.scrollTop = 0;
        resizing(true); Object.assign(st, { top: p.y + '%', height: p.h + '%' });
        sh.style.clipPath = 'inset(0 0 0 0)';
        void sh.offsetHeight;
        fx(['clip-path'], T_ROLL);
        sh.style.clipPath = `inset(0 0 ${px(hS - h0)} 0)`;   // 跟模块一起缩完时正好剩 3 行高
      }, t);
      t += T_ROLL;
      later(() => {   // 移回那一行：列表先按新内容重画好（这时还隐着），字再移过去
        resizing(false);
        sh.style.transition = 'none';
        Object.assign(sh.style, { bottom: px(cr.height - headBot - h0), clipPath: '' });
        tx.classList.add('clip');
        if (!nr) { void sh.offsetHeight; fx(['opacity'], T_FADE); sh.style.opacity = '0'; card.classList.remove('solo'); return; }
        const c = card.getBoundingClientRect(), l = list.getBoundingClientRect();
        let r = nr.getBoundingClientRect();
        if (r.top < l.top) list.scrollTop -= l.top - r.top;
        else if (r.bottom > l.bottom) list.scrollTop += Math.min(r.top - l.top, r.bottom - l.bottom);
        r = nr.getBoundingClientRect();
        const s0 = sh.getBoundingClientRect();
        fx(['transform'], T_MOVE);
        sh.style.transform = `translate(${r.left - s0.left}px,${r.top - s0.top}px)`;
        later(() => { card.classList.remove('solo'); }, T_MOVE);   // 别的东西淡回来
        later(() => { nm.style.visibility = ''; sh.remove(); }, T_MOVE + T_FADE);
      }, t);
      t += T_MOVE + T_FADE;
      later(end, t);
    };
    const onKey = e => {
      if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); newline(tx); }
      else if (e.key === 'Enter') { e.preventDefault(); close(true); }
      else if (e.key === 'Escape') { e.preventDefault(); close(false); }
      e.stopPropagation();
    };
    const paste = e => onPaste(tx, e);
    // 点到字外面 = 存了收起（切到别的窗口不收，回来接着写）
    const outside = e => { if (!sh.contains(e.target) && !e.target.closest('#ctx')) close(true); };
    const editMo = new MutationObserver(() => { if (document.body.classList.contains('edit')) close(true, true); });
    editMo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    tx.addEventListener('keydown', onKey); tx.addEventListener('paste', paste);
    // 按在方框上别让光标 / 选区跟过去（不然会选中方框本身，点了像没反应）
    tx.addEventListener('mousedown', e => { if (e.target.classList.contains('tg-ck')) e.preventDefault(); });
    tx.addEventListener('click', e => {
      if (e.target.classList.contains('tg-img')) e.target.classList.toggle('big');
      else if (e.target.classList.contains('tg-ck')) toggleCk(e.target);   // 跟改字一样，收起时一起存
    });
    // 选中几行右键：加 / 去掉勾选框。菜单一点焦点和选区就没了，先把选区记下来，点菜单时放回去再改
    tx.addEventListener('contextmenu', e => {
      e.preventDefault(); e.stopPropagation();
      const sel = getSelection();
      if (!sel.rangeCount || !tx.contains(sel.getRangeAt(0).commonAncestorContainer)) return;
      const range = sel.getRangeAt(0).cloneRange();
      // 选中的非空行都已有勾选框 → 只给「去掉」；否则（没有 / 只有一部分）→ 只给「添加」（添加会跳过已有的行）
      const nLines = range.toString().split('\n').filter(s => s.trim()).length;
      const nLi = [...tx.querySelectorAll('.tg-li')].filter(li => range.intersectsNode(li) && li.textContent.trim()).length;
      const allChecked = nLi > 0 && nLi >= nLines;
      const run = add => () => {
        tx.focus();
        const s2 = getSelection(); s2.removeAllRanges(); s2.addRange(range);
        setChecks(tx, add);
      };
      const items = [allChecked
        ? { label: '去掉勾选框', icon: 'uncheck', run: run(false) }
        : { label: '添加勾选框', icon: 'check', run: run(true) }];
      openListMenu(e.clientX, e.clientY, sh, items);
    });
    document.addEventListener('pointerdown', outside, true);
    solo = { close };
  };

  /* ---------- 顶部输入框 ---------- */
  const submit = refocus => {
    const parts = serialize(input);
    if (!parts.length) return;
    data().active.unshift({ id: uid(), ts: Date.now(), parts });
    save();
    input.innerHTML = ''; syncEmpty();
    render();
    list.scrollTop = 0;
    if (refocus) input.focus();
  };
  let skipBlur = false;
  input.addEventListener('focus', () => addWrap.classList.add('expanded'));
  input.addEventListener('blur', () => {
    const skip = skipBlur; skipBlur = false;
    // 写了东西点别处 = 存进去（Esc 离开、切到别的窗口不算）
    if (!isEmpty() && !skip && document.hasFocus()) submit(false);
    if (isEmpty()) addWrap.classList.remove('expanded');
  });
  input.addEventListener('input', syncEmpty);
  input.addEventListener('paste', e => onPaste(input, e));
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.shiftKey)) { e.preventDefault(); newline(input); }
    else if (e.key === 'Enter') { e.preventDefault(); submit(true); }
    else if (e.key === 'Escape') { e.preventDefault(); skipBlur = true; input.blur(); }
    e.stopPropagation();
  });

  render();
  const purgeTimer = setInterval(() => { if (purge()) { save(); render(); } }, 3600e3);
  return () => {
    if (solo) solo.close(true, true);
    alive = false; clearInterval(purgeTimer); cancelPress();
    document.querySelectorAll('.tg-strip').forEach(el => el.remove());
    removeEventListener('pointermove', onMove); removeEventListener('pointerup', onUp); removeEventListener('blur', onBlurWin);
  };
}

/* ===================== 编辑态：移动 / 缩放（吸附 20px） ===================== */
const SNAP = 20;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
let drag = null;

// at：水波纹的波源（屏幕坐标），不给就从屏幕中心起
function setEdit(on, at) {
  if (document.body.classList.contains('edit') !== on) ripple(at);
  document.body.classList.toggle('edit', on);
  if (!on) {
    $('#panel').classList.remove('show');
    document.querySelectorAll('.mod.active').forEach(m => m.classList.remove('active'));
  }
}

deskEl.addEventListener('pointerdown', e => {
  if (!document.body.classList.contains('edit')) return;
  const el = e.target.closest('.mod'); if (!el) return;
  if (e.target.closest('.ec-cfg, .edit-live')) return;   // 模块里编辑态也能操作的部分（设置条、经济指标的添加页），点它不算拖模块
  const k = el.dataset.k;
  if (e.target.classList.contains('rm')) {
    delete config.layout[k]; desk.setConfig({ layout: config.layout }); drawAll(); drawPanel(); return;
  }
  e.preventDefault();
  document.querySelectorAll('.mod.active').forEach(m => m.classList.remove('active'));
  el.classList.add('active');
  drag = { el, k, dir: e.target.dataset.d || null, sx: e.clientX, sy: e.clientY, r: el.getBoundingClientRect() };
  el.setPointerCapture(e.pointerId);
});
deskEl.addEventListener('pointermove', e => {
  if (!drag) return;
  const W = innerWidth, H = innerHeight, { r } = drag, dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
  const sn = v => Math.round(v / SNAP) * SNAP;
  let x = r.left, y = r.top, w = r.width, h = r.height;
const d = drag.dir;
  if (!d) { x = clamp(sn(r.left + dx), 0, W - w); y = clamp(sn(r.top + dy), 0, H - h); }
  else {
    // 拖哪条边就只动哪条边，对边保持不动
    const [mw, mh] = MODULES[drag.k].min;
    let L = r.left, T = r.top, R = r.right, B = r.bottom;
    if (d.includes('e')) R = clamp(sn(r.right + dx), L + mw, W);
    if (d.includes('w')) L = clamp(sn(r.left + dx), 0, R - mw);
    if (d.includes('s')) B = clamp(sn(r.bottom + dy), T + mh, H);
    if (d.includes('n')) T = clamp(sn(r.top + dy), 0, B - mh);
    x = L; y = T; w = R - L; h = B - T;
  }
  const p = { x: x / W * 100, y: y / H * 100, w: w / W * 100, h: h / H * 100 };
  config.layout[drag.k] = p;
  place(drag.el, p);
  $('.size', drag.el).textContent = `${Math.round(w)} × ${Math.round(h)}`;
});
deskEl.addEventListener('pointerup', () => { if (drag) { desk.setConfig({ layout: config.layout }); drag = null; adaptText(); } });

// 进出编辑态的水波纹：模块 / 图标按离波源的距离依次上浮回落，壁纸跟着鼓一下
const WAVE_SPEED = 3.5;   // px/ms，波前推进速度，决定远处元素晚多久浮起
function ripple(at) {
  const x = at?.x ?? innerWidth / 2, y = at?.y ?? innerHeight / 2;
  clearTimeout(ripple.t);
  ripple.t = setTimeout(() => document.body.classList.remove('wave-wall'), 900);

  $('#wall').style.transformOrigin = `${x + 16}px ${y + 16}px`;   // #wall 四边各外扩 16px
  document.body.classList.remove('wave-wall'); void document.body.offsetWidth; document.body.classList.add('wave-wall');

  // 图标模块整体不动、让里面的图标一个个浮，免得模块和图标叠两层起伏
  const els = [...document.querySelectorAll('#desk .mod')].flatMap(m => {
    const ics = m.querySelectorAll('.icon:not(.ghost)');
    return ics.length ? [...ics] : [m];
  });
  els.forEach(el => {
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    const d = Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y);
    el.classList.remove('wave'); void el.offsetWidth;
    el.style.setProperty('--wd', `${Math.round(d / WAVE_SPEED)}ms`);
    el.classList.add('wave');
    el.addEventListener('animationend', function done(e) {
      if (e.target !== el || e.animationName !== 'waveFloat') return;
      el.classList.remove('wave'); el.removeEventListener('animationend', done);
    });
  });
}

// 长按 600ms 切换编辑态，移动超过 8px 取消
const LONG_PRESS = 600;
let press = null;
const cancelPress = () => { if (press) { clearTimeout(press.t); press = null; } };
// 桌面上任何地方（壁纸、模块、模块里的空白、图标）的一次短按左键 = 把挡在桌面前面的窗口全部最小化。
// 能点到桌面说明那一处没被别的窗口盖着；拖动 / 长按 / 点右键菜单 / 编辑态都不算
let tap = null;
addEventListener('pointerdown', e => {
  tap = e.button === 0 && !e.target.closest('#ctx,.ghost') ? { x: e.clientX, y: e.clientY, t: Date.now() } : null;
}, true);
addEventListener('pointermove', e => { if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8) tap = null; });
deskEl.addEventListener('pointerdown', e => {
  if (e.button !== 0 || e.target !== deskEl) return;
  cancelPress();
  try { deskEl.setPointerCapture(e.pointerId); } catch {}   // 松手在窗口外也能收到 pointerup
  press = { x: e.clientX, y: e.clientY, t: setTimeout(() => {
    const at = { x: press.x, y: press.y };
    press = null; tap = null;
    setEdit(!document.body.classList.contains('edit'), at);
  }, LONG_PRESS) };
});
addEventListener('pointermove', e => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) cancelPress(); });
// 短按壁纸空白处（没拖、没到长按时间）= 把挡在桌面前面的窗口全部最小化。编辑态、或这一下只是为了关右键菜单时不触发
addEventListener('pointerup', () => {
  if (tap && Date.now() - tap.t < LONG_PRESS && !swallowClick && !document.body.classList.contains('edit')) desk.minimizeAll();
  tap = null;
  cancelPress();
});
addEventListener('pointercancel', () => { tap = null; cancelPress(); });

addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.body.classList.contains('edit')) setEdit(false);
  if (e.key === 'F5') location.reload();
});
$('#btnDone').onclick = e => setEdit(false, { x: e.clientX, y: e.clientY });
$('#btnAdd').onclick = () => $('#panel').classList.toggle('show');
$('#btnReset').onclick = () => { config.layout = DEFAULT_LAYOUT(); desk.setConfig({ layout: config.layout }); drawAll(); drawPanel(); };

function drawPanel() {
  const P = $('#panel');
  P.innerHTML = Object.entries(MODULES).map(([k, m]) => {
    const on = !!config.layout[k];
    return `<div class="opt ${on ? 'off' : ''}" data-k="${k}">${m.emoji} ${m.name}<span class="tag">${on ? '已在桌面' : '＋ 添加'}</span></div>`;
  }).join('');
  P.querySelectorAll('.opt').forEach(o => o.onclick = () => {
    const k = o.dataset.k; if (config.layout[k]) return;
    config.layout[k] = { ...MODULES[k].def }; desk.setConfig({ layout: config.layout }); drawAll(); drawPanel();
  });
}

/* ===================== 输入框键盘焦点 ===================== */
// 可编辑 div（标签的输入框、点文字就地编辑的 .tg-main）也算，不然点进去光标在闪却打不了字
const KB_TARGET = 'input, textarea, [contenteditable="true"], .tg-main';
addEventListener('focusin', e => { if (e.target.closest && e.target.closest(KB_TARGET)) desk.kbFocus(); });
addEventListener('pointerdown', e => { if (e.target.closest && e.target.closest(KB_TARGET)) desk.kbFocus(); }, true);

/* 输入法候选框跟着光标：算出光标在窗口里的位置报给主进程（主进程直接设给输入法，见 embed.setImePos）。
 * input / textarea 拿不到光标坐标，用一个样式相同的隐形镜像 div 量出来；可编辑 div 直接取选区的矩形 */
function caretRect(el) {
  if (el.isContentEditable) {
    const s = getSelection();
    if (!s.rangeCount) return null;
    const r = s.getRangeAt(0).cloneRange(); r.collapse(false);
    const b = r.getClientRects()[0] || r.getBoundingClientRect();
    if (b && (b.height || b.top)) return { x: b.left, y: b.top, h: b.height || 16 };
    const e = el.getBoundingClientRect();   // 空的可编辑块没有矩形，退回元素左上
    return { x: e.left + 4, y: e.top + 4, h: parseFloat(getComputedStyle(el).lineHeight) || 18 };
  }
  if (typeof el.selectionEnd !== 'number') return null;
  const cs = getComputedStyle(el), m = document.createElement('div');
  for (const p of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth',
    'borderBottomWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textIndent', 'textTransform', 'wordSpacing', 'tabSize'])
    m.style[p] = cs[p];
  const area = el.tagName === 'TEXTAREA';
  Object.assign(m.style, { position: 'fixed', left: '-9999px', top: '0', visibility: 'hidden', overflow: 'hidden',
    whiteSpace: area ? 'pre-wrap' : 'pre', wordWrap: area ? 'break-word' : 'normal' });
  m.textContent = el.value.slice(0, el.selectionEnd);
  const mark = document.createElement('span'); mark.textContent = '​'; m.appendChild(mark);
  document.body.appendChild(m);
  const e = el.getBoundingClientRect();
  const x = e.left + mark.offsetLeft - el.scrollLeft, y = e.top + mark.offsetTop - el.scrollTop;
  const h = mark.offsetHeight || parseFloat(cs.fontSize) * 1.3;
  m.remove();
  return { x: Math.min(x, e.right - 2), y: Math.max(e.top, Math.min(y, e.bottom - h)), h };
}
let caretRaf = 0;
function reportCaret() {
  if (caretRaf) return;
  caretRaf = requestAnimationFrame(() => {
    caretRaf = 0;
    const el = document.activeElement;
    if (!el || !el.closest || !el.closest(KB_TARGET)) return;
    const r = caretRect(el);
    if (r) desk.imeCaret(r.x, r.y, r.h);
  });
}
['focusin', 'input', 'keydown', 'keyup', 'click', 'compositionstart', 'compositionupdate'].forEach(t => addEventListener(t, reportCaret, true));
document.addEventListener('selectionchange', reportCaret);

/* ===================== 壁纸 ===================== */
// wallInfo：当前壁纸的原始尺寸，股票的「模糊壁纸」垫底要按它算 cover 的大小和偏移
let wallInfo = null;
const setWall = u => {
  if (!u) return;
  $('#wall').style.backgroundImage = `url("${u}")`;
  document.documentElement.style.setProperty('--wall', `url("${u}")`);
  const im = new Image();
  im.onload = () => { wallInfo = { iw: im.naturalWidth, ih: im.naturalHeight, u }; };
  im.src = u;
};

// 壁纸亮度网格（主进程算好的缩略灰度图），用来判断某块区域下面的壁纸是亮还是暗
let luma = null;
async function loadLuma() { luma = await desk.wallpaperLuma(); adaptText(); }

// 区域内壁纸亮度取 80 分位：只要有一大片是亮的就算亮，宁可提前切成深色字
function lumaAt(rect) {
  if (!luma) return 0;
  const W = innerWidth, H = innerHeight;
  const s = Math.max(W / luma.iw, H / luma.ih);              // background-size: cover
  const ox = (W - luma.iw * s) / 2, oy = (H - luma.ih * s) / 2;
  const gx = x => Math.floor(clamp((x - ox) / s / luma.iw * luma.w, 0, luma.w - 1));
  const gy = y => Math.floor(clamp((y - oy) / s / luma.ih * luma.h, 0, luma.h - 1));
  const v = [];
  for (let y = gy(rect.top); y <= gy(rect.bottom); y++)
    for (let x = gx(rect.left); x <= gx(rect.right); x++) v.push(luma.l[y * luma.w + x]);
  v.sort((a, b) => a - b);
  return v[Math.floor(v.length * 0.8)] || 0;
}

function adaptText() {
  const d = document.querySelector('.clock .date');
  if (d) d.classList.toggle('on-light', lumaAt(d.getBoundingClientRect()) > 0.62);
}
addEventListener('resize', adaptText);

/* ===================== 输入调试（userData\debug-input 存在时才开） =====================
 * 记鼠标经过的元素变化、按下 / 点击，以及该点 elementFromPoint 的结果，写进 desk.log */
function debugInput() {
  const d = el => !el || !el.tagName ? String(el) : el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().replace(/\s+/g, '.') : '') +
    (el.dataset && el.dataset.k ? `[${el.dataset.k}]` : '') + (el.closest && el.closest('.mod') ? ' @' + el.closest('.mod').dataset.k : '');
  const L = s => desk.debugLog(s);
  L(`start body=${document.body.className} ${innerWidth}x${innerHeight} dpr=${devicePixelRatio}`);
  ['pointerover', 'pointerdown', 'pointerup', 'click', 'pointercancel', 'lostpointercapture'].forEach(t => addEventListener(t, e => {
    const top = document.elementFromPoint(e.clientX, e.clientY);
    L(`${t} ${Math.round(e.clientX)},${Math.round(e.clientY)} target=${d(e.target)}${top !== e.target ? ' top=' + d(top) : ''} body=${document.body.className}`);
  }, true));
  document.querySelectorAll('.mod.desktop .seg i').forEach(t => {
    t.addEventListener('pointerenter', () => L('tab enter ' + t.dataset.k));
    t.addEventListener('pointerleave', () => L('tab leave ' + t.dataset.k));
  });
  ['blur', 'focus'].forEach(t => addEventListener(t, () => L('window ' + t)));
  // 切换标签：记 --rot 和 1 秒后立方体实际算出来的 transform（看 DOM 切了画面有没有跟上）
  const cube = document.querySelector('.mod.desktop .cube');
  if (cube) new MutationObserver(() => {
    const rot = cube.style.getPropertyValue('--rot'), fronts = [...cube.children].map(f => f.dataset.k + (f.classList.contains('front') ? '*' : '')).join(',');
    L(`cube --rot=${rot} faces=${fronts} transition=${cube.style.transition || '(css)'}`);
    setTimeout(() => L(`cube +1s transform=${getComputedStyle(cube).transform} anims=${cube.getAnimations().length}`), 1000);
  }).observe(cube, { attributes: true, attributeFilter: ['style'] });
}

/* ===================== 启动 ===================== */
(async () => {
  config = await desk.getConfig();
  if (!config.layout) { config.layout = DEFAULT_LAYOUT(); desk.setConfig({ layout: config.layout }); }
  // 壁纸部件是后加的：老布局里自动放一次（右下角空位），之后用户移除了就不再加回来
  if (!config.wpAdded) {
    config.wpAdded = true;
    if (!config.layout.wallpaper) config.layout.wallpaper = { ...MODULES.wallpaper.def };
    desk.setConfig({ layout: config.layout, wpAdded: true });
  }
  if (config.layout.apps || config.layout.files) {
    if (!config.layout.desktop) config.layout.desktop = config.layout.apps || config.layout.files;
    delete config.layout.apps; delete config.layout.files;
    desk.setConfig({ layout: config.layout });
  }
  setWall(await desk.wallpaper());
  loadLuma();
  document.documentElement.style.setProperty('--veil', config.veil ?? 0.6);   // 遮罩强度固定用已保存的值，不再提供滑块
  drawAll();
  drawPanel();
  refreshDesktop();
  if (await desk.debugInput()) debugInput();   // 放在 drawAll 之后，标签元素已经在了
  desk.on('desktop-changed', () => { iconUrls.clear(); refreshDesktop(); });
  desk.on('store-changed', () => refreshDesktop());
  desk.on('wallpaper', u => { setWall(u); loadLuma(); });
  desk.on('edit', on => setEdit(on));
  // gupiao 投资方案推送了新的模拟买入（见 main.js applySimPush）：换掉内存里的 skSimG，只重挂股票模块
  desk.on('sksim-push', all => {
    config.skSimG = all;
    const el = deskEl.querySelector('.mod.stocks');
    if (!el || !MODULES.stocks) return;
    if (cleanups.stocks) cleanups.stocks();
    cleanups.stocks = MODULES.stocks.mount($('.body', el));
    toast('已按投资方案更新「个人」分组的模拟买入');
  });
})();
