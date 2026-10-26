// 壁纸管理：按来源取图、下载、生成缩略图、设成系统壁纸，记录历史 / 收藏。
// 起因：微软「Bing 壁纸」App 的桌面小部件在桌面获得焦点后会按热区截获鼠标（server_config 里的
// HotspotRectWidgetEnabled），实测吞掉了桌面图标模块上半截的悬停 / 点击，隐藏它的窗口也没用，
// 所以壁纸改由我们自己换，那个 App 关掉。
//
// 状态（存在 config.wp，由 main.js 持有并保存）：
//   { source, q, every, last, cur, items: [{ id, src, title, page, file, thumb, at }], fav: [id] }
//   source：SOURCES 的键；q：自定义关键词；every：EVERY 的键；last：上次自动换的时间戳；cur：当前壁纸 id
//   items 新的在前，收藏的永不清理，其余最多留 MAX_ITEMS 张（文件一起删）
const { net, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const SOURCES = {
  bing:    { n: 'Bing 每日' },
  nature:  { n: '风景', q: 'landscape' },
  city:    { n: '城市', q: 'city' },
  space:   { n: '太空', q: 'space' },
  animal:  { n: '动物', q: 'animals' },
  anime:   { n: '动漫', cat: '010' },
  minimal: { n: '极简', q: 'minimalism' },
  fav:     { n: '收藏' },
  custom:  { n: '自定义' },
};
// 自动更换的间隔（毫秒）；day 按自然日换，boot 每次启动换，off 只手动
const EVERY = { day: '每天', '6h': '每 6 小时', '1h': '每小时', boot: '每次开机', off: '手动' };
const EVERY_MS = { '6h': 6 * 3600e3, '1h': 3600e3 };
const MAX_ITEMS = 30;

async function fetchBuf(url, ms = 60000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await net.fetch(url, { signal: ctl.signal });   // 走系统代理，跟其它在线数据一致
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  } finally { clearTimeout(t); }
}
const fetchJson = async (url, ms = 15000) => JSON.parse((await fetchBuf(url, ms)).toString('utf8'));

/* ---------- 候选图：[{ id, src, title, page, urls: [先试的, 备用的] }] ---------- */
async function bingList() {
  const j = await fetchJson('https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=zh-CN');
  return (j.images || []).filter(i => i.urlbase).map(i => ({
    id: 'bing-' + i.startdate, src: 'bing', title: i.copyright || '',
    page: i.copyrightlink || 'https://www.bing.com',
    urls: ['https://www.bing.com' + i.urlbase + '_UHD.jpg', 'https://www.bing.com' + i.url],
  }));
}
// Wallhaven：不需要 key，只取 SFW；分辨率至少跟屏幕一样大，random + seed 每次换一批
async function wallhavenList(q, cat, screen, label) {
  const u = new URL('https://wallhaven.cc/api/v1/search');
  u.search = new URLSearchParams({
    q: q || '', categories: cat || '100', purity: '100', ratios: 'landscape',
    atleast: `${screen.width}x${screen.height}`, sorting: 'random', seed: Math.random().toString(36).slice(2, 8),
  });
  const j = await fetchJson(u.href);
  return (j.data || []).map(d => ({
    id: 'wh-' + d.id, src: 'wallhaven', title: `${label} · ${d.resolution}`, page: d.url, urls: [d.path],
  }));
}

/* ---------- 设系统壁纸：SPI 会广播 WM_SETTINGCHANGE，放 koffi 工作线程，不卡主进程 ---------- */
let spi = null;
function setSystemWallpaper(file) {
  if (process.env.DESK_FAKEWALL) return Promise.resolve();   // 测试实例：不动真实的系统壁纸
  if (!spi) spi = require('koffi').load('user32.dll').func('bool __stdcall SystemParametersInfoW(uint32 action, uint32 param, const char16_t *pv, uint32 flags)');
  // SPI_SETDESKWALLPAPER = 0x14；SPIF_UPDATEINIFILE | SPIF_SENDCHANGE = 3
  return new Promise((res, rej) => spi.async(0x14, 0, file, 3, (err, ok) => err ? rej(err) : ok ? res() : rej(new Error('设置系统壁纸失败'))));
}

/* ---------- 下载一张：存原图 + 480px 缩略图 ---------- */
async function download(c, dir) {
  let buf = null, lastErr;
  for (const url of c.urls) {
    try { buf = await fetchBuf(url); break; } catch (e) { lastErr = e; }
  }
  if (!buf) throw new Error('下载失败：' + (lastErr && lastErr.message));
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) throw new Error('下载到的不是图片');
  fs.mkdirSync(dir, { recursive: true });
  const ext = buf[0] === 0x89 ? '.png' : '.jpg';
  const file = path.join(dir, c.id + ext), thumb = path.join(dir, c.id + '.thumb.jpg');
  fs.writeFileSync(file + '.tmp', buf); fs.renameSync(file + '.tmp', file);
  fs.writeFileSync(thumb, img.resize({ width: 480, quality: 'good' }).toJPEG(82));
  return { id: c.id, src: c.src, title: c.title, page: c.page, file, thumb, at: Date.now() };
}

// 清理：收藏的和当前的留着，其余只留最近 MAX_ITEMS 张
function prune(st) {
  const keep = new Set(st.fav);
  if (st.cur) keep.add(st.cur);
  let n = 0;
  st.items = st.items.filter(it => {
    if (keep.has(it.id) || n++ < MAX_ITEMS) return true;
    [it.file, it.thumb].forEach(f => { try { fs.unlinkSync(f); } catch {} });
    return false;
  });
}

async function use(st, it) {
  if (!fs.existsSync(it.file)) throw new Error('这张图的文件已经不在了');
  await setSystemWallpaper(it.file);
  st.cur = it.id;
  st.items = [it, ...st.items.filter(x => x.id !== it.id)];
  prune(st);
  return it;
}

/** 按当前来源换一张新的。auto=true 是定时更换：Bing 来源只换成「今天的那张」，已经是了就不动 */
async function next(st, dir, screen, auto = false) {
  const src = SOURCES[st.source] ? st.source : 'bing';
  if (src === 'fav') {
    const favs = st.items.filter(it => st.fav.includes(it.id) && it.id !== st.cur);
    if (!favs.length) throw new Error(st.fav.length ? '只收藏了当前这一张' : '还没有收藏的壁纸，先点 ♥ 收藏几张');
    return use(st, favs[Math.floor(Math.random() * favs.length)]);
  }
  let list;
  if (src === 'bing') {
    list = await bingList();
    if (auto) { if (!list.length || list[0].id === st.cur) return null; list = list.slice(0, 1); }
  } else {
    const s = SOURCES[src];
    const q = src === 'custom' ? (st.q || '').trim() : s.q;
    if (src === 'custom' && !q) throw new Error('先在设置里填一个关键词');
    list = await wallhavenList(q, s.cat, screen, src === 'custom' ? q : s.n);
    if (!list.length) throw new Error('没搜到合适的图' + (src === 'custom' ? '，换个关键词试试（英文更准）' : ''));
  }
  // 优先没用过的；全用过了（Bing 只有 8 张）就随便挑一张不是当前的
  const seen = new Set(st.items.map(it => it.id));
  const others = list.filter(x => x.id !== st.cur);
  const c = list.find(x => !seen.has(x.id)) || others[Math.floor(Math.random() * others.length)] || list[0];
  const old = st.items.find(it => it.id === c.id && fs.existsSync(it.file));
  return use(st, old || await download(c, dir));
}

/** 换回历史里的某一张 */
function apply(st, id) {
  const it = st.items.find(x => x.id === id);
  if (!it) return Promise.reject(new Error('找不到这张壁纸'));
  return use(st, it);
}

/** 到点了吗（定时更换） */
function due(st, booted) {
  if (st.every === 'off') return false;
  if (st.every === 'boot') return booted;
  if (!st.last) return true;
  if (st.every === 'day') return new Date(st.last).toDateString() !== new Date().toDateString();
  return Date.now() - st.last >= (EVERY_MS[st.every] || 86400e3);
}

/** 补齐默认值（原地改，返回同一个对象；也做旧版 config.bingWallpaper 的迁移） */
function normalize(st, legacyOff) {
  st = st && typeof st === 'object' ? st : {};
  if (!SOURCES[st.source]) st.source = 'bing';
  if (typeof st.q !== 'string') st.q = '';
  if (!EVERY[st.every]) st.every = legacyOff ? 'off' : 'day';
  st.last = st.last || 0; st.cur = st.cur || null;
  if (!Array.isArray(st.items)) st.items = [];
  if (!Array.isArray(st.fav)) st.fav = [];
  return st;
}

module.exports = { SOURCES, EVERY, next, apply, due, normalize };
