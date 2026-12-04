// 主进程里的数据源：天气 / 股票 / 新闻。全部免费接口，不需要 key。
// 放在主进程是因为新浪行情要带 Referer 头、返回 GBK，渲染进程做不了。

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';

// 在 Electron 里用 net.fetch：走 Chromium 网络栈，会用系统代理（Node 自带 fetch 不会，BBC 之类会超时）
let doFetch = globalThis.fetch;
try { const { net } = require('electron'); if (net && net.fetch) doFetch = net.fetch.bind(net); } catch {}

async function get(url, opts = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeout || 10000);
  try {
    const r = await (opts.node ? globalThis.fetch : doFetch)(url, { headers: { 'User-Agent': UA, ...(opts.headers || {}) }, signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
    const buf = Buffer.from(await r.arrayBuffer());
    return new TextDecoder(opts.encoding || 'utf-8').decode(buf);
  } finally { clearTimeout(timer); }
}

/* ---------------- 天气：ip-api 定位 + Open-Meteo ---------------- */
const WMO = {
  0: ['☀️', '晴'], 1: ['🌤️', '晴间多云'], 2: ['⛅', '多云'], 3: ['☁️', '阴'],
  45: ['🌫️', '雾'], 48: ['🌫️', '雾凇'],
  51: ['🌦️', '小毛毛雨'], 53: ['🌦️', '毛毛雨'], 55: ['🌦️', '大毛毛雨'], 56: ['🌧️', '冻毛毛雨'], 57: ['🌧️', '冻毛毛雨'],
  61: ['🌧️', '小雨'], 63: ['🌧️', '中雨'], 65: ['🌧️', '大雨'], 66: ['🌧️', '冻雨'], 67: ['🌧️', '冻雨'],
  71: ['🌨️', '小雪'], 73: ['🌨️', '中雪'], 75: ['❄️', '大雪'], 77: ['🌨️', '雪粒'],
  80: ['🌦️', '阵雨'], 81: ['🌧️', '强阵雨'], 82: ['⛈️', '暴雨'], 85: ['🌨️', '阵雪'], 86: ['❄️', '强阵雪'],
  95: ['⛈️', '雷阵雨'], 96: ['⛈️', '雷阵雨伴冰雹'], 99: ['⛈️', '强雷阵雨伴冰雹'],
};
const wmo = c => WMO[c] || ['🌡️', '未知'];

async function locate() {
  // 走 Node fetch 直连：用系统代理的话定位到的是代理服务器（比如洛杉矶）。
  // 中国天气网的 IP 定位能到区县（给出区县站号），ip-api 只到市、但有坐标；两个一起用
  const [ip, cn] = await Promise.allSettled([
    get('http://ip-api.com/json/?lang=zh-CN', { node: true }).then(JSON.parse),
    cmaGet('http://wgeo.weather.com.cn/ip/'),
  ]);
  const j = ip.status === 'fulfilled' && ip.value.status === 'success' ? ip.value : null;
  let cma = null;
  if (cn.status === 'fulfilled') {
    const id = (cn.value.match(/var id="(\d{9})"/) || [])[1];
    const addr = ((cn.value.match(/var addr="([^"]*)"/) || [])[1] || '').split(',');
    if (id) cma = { id, name: addr[2] && addr[2] !== addr[1] ? `${addr[1]}·${addr[2]}` : addr[1] || addr[0] };
  }
  if (!j && !cma) throw new Error('IP 定位失败');
  if (!j) return { name: cma.name, cmaId: cma.id, lat: null, lon: null };
  return { name: cma ? cma.name : j.city || j.regionName, cmaId: cma && cma.id, lat: j.lat, lon: j.lon, country: j.country };
}

/* ---------------- 中国天气网（中央气象台）：区县级实况 / 40 天预报 / 官方预警 ----------------
 * Open-Meteo 是全球模式格点，国内对流性降雨（午后雷阵雨、分区暴雨）经常报不出来，实况也是模式算的不是观测；
 * 国内地点改用中国天气网：实况是气象站观测，预报是气象台的，跟手机上国内天气 App 一致，还带官方预警信号。
 * 站号 9 位：101 28 06 10 = 广东 深圳 光明区；市本级 = 前 7 位 + '01' */
const cmaGet = url => get(url + (url.includes('?') ? '&' : '?') + '_=' + Date.now(),
  { node: true, timeout: 8000, headers: { Referer: 'http://www.weather.com.cn/' } });

// 从 "var x = {...};var y=..." 这种 JS 里把某个变量的 JSON 抠出来（括号配对，跳过字符串）
function jsVar(s, name) {
  const m = new RegExp('var\\s+' + name + '\\s*=\\s*').exec(s);
  if (!m) return null;
  let i = m.index + m[0].length, depth = 0, str = false;
  const st = i;
  for (; i < s.length; i++) {
    const ch = s[i];
    if (str) { if (ch === '\\') i++; else if (ch === '"') str = false; continue; }
    if (ch === '"') str = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') { if (--depth === 0) return JSON.parse(s.slice(st, i + 1)); }
  }
  return null;
}

// 气象台天气现象代码 → [图标, 文字, 对应的 WMO 码（给玻璃特效用）]
const CMA = {
  0: ['☀️', '晴', 0], 1: ['⛅', '多云', 2], 2: ['☁️', '阴', 3], 3: ['🌦️', '阵雨', 80], 4: ['⛈️', '雷阵雨', 95],
  5: ['⛈️', '雷阵雨伴冰雹', 96], 6: ['🌨️', '雨夹雪', 66], 7: ['🌧️', '小雨', 61], 8: ['🌧️', '中雨', 63], 9: ['🌧️', '大雨', 65],
  10: ['⛈️', '暴雨', 82], 11: ['⛈️', '大暴雨', 82], 12: ['⛈️', '特大暴雨', 82], 13: ['🌨️', '阵雪', 85], 14: ['🌨️', '小雪', 71],
  15: ['🌨️', '中雪', 73], 16: ['❄️', '大雪', 75], 17: ['❄️', '暴雪', 75], 18: ['🌫️', '雾', 45], 19: ['🌧️', '冻雨', 67],
  20: ['🌪️', '沙尘暴', 3], 21: ['🌧️', '小到中雨', 61], 22: ['🌧️', '中到大雨', 63], 23: ['⛈️', '大到暴雨', 65],
  24: ['⛈️', '暴雨到大暴雨', 82], 25: ['⛈️', '大暴雨到特大暴雨', 82], 26: ['🌨️', '小到中雪', 71], 27: ['🌨️', '中到大雪', 73],
  28: ['❄️', '大到暴雪', 75], 29: ['🌫️', '浮尘', 3], 30: ['🌫️', '扬沙', 3], 31: ['🌪️', '强沙尘暴', 3], 32: ['🌫️', '浓雾', 45],
  49: ['🌫️', '强浓雾', 45], 53: ['🌫️', '霾', 45], 54: ['🌫️', '中度霾', 45], 55: ['🌫️', '重度霾', 45], 56: ['🌫️', '严重霾', 45],
  57: ['🌫️', '大雾', 45], 58: ['🌫️', '特强浓雾', 45], 301: ['🌧️', '雨', 63], 302: ['🌨️', '雪', 73],
};
const cma = c => CMA[c] || null;

// 国内（含港澳台）粗判：外国城市不去查中国天气网
const inChina = loc => loc.cmaId || (loc.country ? /中国|China/.test(loc.country)
  : loc.lat != null && loc.lat > 17 && loc.lat < 54 && loc.lon > 73 && loc.lon < 136);

// 城市名 → 站号。搜索框来的城市只有名字+省份（Photon / Open-Meteo），用中国天气网的搜索接口换成站号，结果缓存
const cmaIdCache = new Map();
async function cmaIdFor(loc) {
  const base = loc.name.length > 2 ? loc.name.replace(/(特别行政区|自治州|自治县|地区|新区|市|县|区|旗)$/, '') : loc.name;
  const key = base + '|' + (loc.admin || '');
  if (cmaIdCache.has(key)) return cmaIdCache.get(key);
  const s = await cmaGet(`http://toy1.weather.com.cn/search?cityname=${encodeURIComponent(base)}&callback=x`);
  const list = JSON.parse(s.slice(s.indexOf('['), s.lastIndexOf(']') + 1)).map(r => r.ref.split('~'))
    .filter(f => /^\d{9}$/.test(f[0]) && f[2] === base);   // 12 位的是街道/景点，不要
  const prov = String(loc.admin || '').replace(/(省|市|特别行政区|自治区|壮族自治区|回族自治区|维吾尔自治区)$/, '');
  const hit = list.find(f => prov && f[9] && prov.startsWith(f[9])) || (prov ? null : list[0]) || null;
  const id = hit ? hit[0] : null;
  cmaIdCache.set(key, id);
  return id;
}

async function cmaAlarms(id) {
  const s = await cmaGet(`http://d1.weather.com.cn/weather_index/${id}.html`);
  return ((jsVar(s, 'alarmDZ') || {}).w || []);
}

async function cmaWeather(loc, id) {
  const city = id.slice(0, 7) + '01';
  const [sk, fc, a1, a2] = await Promise.all([
    cmaGet(`http://d1.weather.com.cn/sk_2d/${id}.html`).then(s => jsVar(s, 'dataSK')),
    cmaGet(`http://d1.weather.com.cn/wap_40d/${id}.html`).then(s => jsVar(s, 'fc40')),
    cmaAlarms(id).catch(() => []),
    city !== id ? cmaAlarms(city).catch(() => []) : [],
  ]);
  if (!fc || !fc.length) throw new Error('中国天气网无预报');
  const ymd = s => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const n = v => (v === '' || v == null || Number.isNaN(+v)) ? null : +v;
  const all = fc.map(d => {
    const c1 = cma(+d['001']), c2 = cma(+d['002']);
    const day = c1 || c2 || ['🌡️', '未知', 3], night = c2 || day;
    const max = n(d['003']), min = n(d['004']);
    return { date: ymd(d['009']), icon: day[0], text: day[1] === night[1] ? day[1] : `${day[1]}转${night[1]}`,
      codes: [+d['001'], +d['002']], max: max ?? min, min: min ?? max };
  }).filter(d => d.max != null);
  // 前 15 天是正式预报，再往后是气象台的延伸期预报，当长期趋势显示
  const days = all.slice(0, 15), ext = all.slice(15).map(d => ({ ...d, trend: true }));
  // 实况：气象站观测；站点偶尔没报（空串）就用今天预报顶上
  const sc = sk && /^[dn]\d+$/.test(sk.weathercode || '') ? +sk.weathercode.slice(1) : null;
  const nowC = cma(sc) || [days[0].icon, days[0].text.split('转')[0], 3];
  const seen = new Set();
  const alarms = [...a1, ...a2].filter(w => !seen.has(w.w10) && seen.add(w.w10)).map(w => ({
    type: w.w5, level: w.w7, title: w.w13 || `${w.w2}${w.w3}${w.w5}${w.w7}预警`, text: w.w9,
    area: w.w3 || w.w2, from: (w.w8 || '').slice(0, 10), to: (w.w15 || '').slice(0, 10), issued: w.w8,
  }));
  return {
    city: loc.name, src: 'cma', cmaId: id, lat: loc.lat, lon: loc.lon,
    now: { temp: Math.round(n(sk && sk.temp) ?? days[0].max), feel: null, hum: parseInt(sk && sk.SD) || null, wind: sk && sk.WS,
      icon: nowC[0], text: sk && sk.weather || nowC[1], code: nowC[2],
      isDay: sk && sk.weathercode ? sk.weathercode[0] === 'd' : true, time: sk && sk.time },
    days, ext, alarms,
  };
}

/* ---------------- 台风：中央气象台台风网 ----------------
 * 活跃台风的当前位置 + 中国 72 小时预报路径，算离指定地点最近多远、哪几天在 800 km 以内 */
const TY_GRADE = { TD: '热带低压', TS: '热带风暴', STS: '强热带风暴', TY: '台风', STY: '强台风', SuperTY: '超强台风' };
let tyCache = { t: 0, v: [] };
const unwrap = s => JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
async function typhoons() {
  if (Date.now() - tyCache.t < 30 * 60e3) return tyCache.v;
  const list = unwrap(await get('http://typhoon.nmc.cn/weatherservice/typhoon/jsons/list_default?callback=x', { node: true, timeout: 8000 }));
  const active = (list.typhoonList || []).filter(t => t[7] === 'start');
  const v = await Promise.all(active.map(async t => {
    const j = unwrap(await get(`http://typhoon.nmc.cn/weatherservice/typhoon/jsons/view_${t[0]}?callback=x`, { node: true, timeout: 8000 }));
    const pts = j.typhoon[8] || [], last = pts[pts.length - 1];
    if (!last) return null;
    const track = [{ t: last[2], lon: last[4], lat: last[5], grade: last[3], wind: last[7] }];
    ((last[11] || {}).BABJ || []).forEach(f => track.push({ t: last[2] + f[0] * 3600e3, lon: f[2], lat: f[3], grade: f[7], wind: f[5] }));
    return { name: t[2], code: t[4], grade: last[3], wind: last[7], track };
  }));
  tyCache = { t: Date.now(), v: v.filter(Boolean) };
  return tyCache.v;
}
const km = (a, b, c, d) => {
  const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
};
const localDate = ms => { const d = new Date(ms + 8 * 3600e3); return d.toISOString().slice(0, 10); };   // 北京时间日期

async function typhoonAlerts(loc) {
  if (loc.lat == null) return [];
  const out = [];
  for (const t of await typhoons().catch(() => [])) {
    const near = t.track.map(p => ({ ...p, d: km(loc.lat, loc.lon, p.lat, p.lon) }));
    const close = near.filter(p => p.d <= 800);
    if (!close.length) continue;
    const best = near.reduce((a, b) => (b.d < a.d ? b : a));
    out.push({ kind: 'typhoon', icon: '🌀', level: best.d <= 300 ? '红色' : best.d <= 500 ? '橙色' : '黄色',
      title: `${TY_GRADE[t.grade] || '台风'}「${t.name}」`, from: localDate(close[0].t), to: localDate(close[close.length - 1].t),
      text: `第 ${t.code} 号${TY_GRADE[t.grade] || '台风'}「${t.name}」，中心风力 ${t.wind} m/s。按中央气象台预报路径，`
        + `${localDate(best.t).slice(5).replace('-', '/')} 前后距这里最近，约 ${Math.round(best.d)} km${best.d <= 300 ? '，可能直接影响，注意防风防雨' : best.d <= 500 ? '，可能带来大风和强降雨' : '，外围云系可能带来风雨'}。` });
  }
  return out;
}

/* ---------------- 从逐日预报里推算的预警：强降雨 / 大雪 / 高温 / 强降温 / 大风 ----------------
 * 只看 15 天正式预报；连续几天同一类合成一条「x/x–x/x」 */
const HEAVY = { 9: 1, 22: 1, 10: 2, 11: 2, 12: 2, 23: 2, 24: 2, 25: 2 };   // 1 大雨，2 暴雨
const SNOW = new Set([16, 17, 27, 28]), DUST = new Set([20, 31]);
function forecastAlerts(days) {
  const tags = days.map((d, i) => {
    const t = {};
    let rain = 0;
    if (d.codes) {
      d.codes.forEach(c => { rain = Math.max(rain, HEAVY[c] || 0); if (SNOW.has(c)) t.snow = 1; if (DUST.has(c)) t.dust = 1; if (c === 5) t.hail = 1; });
    } else {
      rain = d.rain >= 50 || d.code === 82 ? 2 : d.rain >= 25 || d.code === 65 || d.code === 81 ? 1 : 0;
      if (d.code === 75 || d.code === 86) t.snow = 1;
      if (d.code === 96 || d.code === 99) t.hail = 1;
      if (d.gust >= 62) t.wind = 1;   // 阵风 8 级
    }
    if (rain) t.rain = rain;
    if (d.max >= 35) t.hot = 1;
    const prev = Math.max(...days.slice(Math.max(0, i - 2), i).map(x => x.max));
    if (i > 0 && prev - d.max >= 8) t.cold = 1;
    return t;
  });
  const KINDS = {
    rain: ['🌧️', l => (l >= 2 ? '暴雨' : '大雨'), '预报有强降雨，注意防范积水内涝、出行避开低洼路段'],
    snow: ['❄️', () => '大雪', '预报有大到暴雪，注意道路结冰'],
    hail: ['⛈️', () => '冰雹', '预报有强对流天气，可能伴有冰雹'],
    wind: ['💨', () => '大风', '预报阵风可达 8 级以上'],
    dust: ['🌪️', () => '沙尘暴', '预报有沙尘暴'],
    hot: ['🌡️', () => '高温', '最高气温 35°C 以上，注意防暑'],
    cold: ['🥶', () => '强降温', '两天内最高气温下降 8°C 以上，注意添衣'],
  };
  const out = [];
  for (const k of Object.keys(KINDS)) {
    for (let i = 0; i < days.length; i++) {
      if (!tags[i][k]) continue;
      let j = i, lv = 0;
      while (j < days.length && tags[j][k]) { lv = Math.max(lv, tags[j][k]); j++; }
      const seg = days.slice(i, j);
      const [icon, name, tip] = KINDS[k];
      const detail = k === 'hot' ? `最高 ${Math.max(...seg.map(d => d.max))}°C`
        : k === 'cold' ? `最高气温降到 ${Math.min(...seg.map(d => d.max))}°C`
        : seg.map(d => `${d.date.slice(5).replace('-', '/')} ${d.text}`).join('，');
      out.push({ kind: 'forecast', icon, level: k === 'rain' && lv >= 2 ? '橙色' : '黄色', title: name(lv),
        from: seg[0].date, to: seg[seg.length - 1].date, text: `${detail}。${tip}（根据天气预报推算，非官方预警）` });
      i = j - 1;
    }
  }
  return out;
}

// 汇总：官方预警信号排最前，然后台风，再是预报推算的（按开始日期）
async function alerts(w, loc) {
  const today = localDate(Date.now());
  const official = (w.alarms || []).filter(a => !a.to || a.to >= today).map(a => ({ kind: 'official', icon: '⚠️', level: a.level,
    title: `${a.type}${a.level}预警`, from: a.from, to: a.to || a.from, area: a.area,
    text: a.text, issued: a.issued }));
  const ty = await typhoonAlerts(loc);
  const fc = forecastAlerts(w.days.slice(0, 15)).sort((a, b) => a.from.localeCompare(b.from));
  return [...official, ...ty, ...fc];
}

async function geocode(name) {
  const j = JSON.parse(await get(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&name=${encodeURIComponent(name)}`));
  const r = j.results && j.results[0];
  if (!r) throw new Error(`找不到城市：${name}`);
  return { name: r.name, lat: r.latitude, lon: r.longitude };
}

/** 城市搜索（给城市列表页的搜索框用），返回多个候选，带省份/国家方便区分重名。
 * 两个来源并行：
 *  - Photon（OpenStreetMap，为边输入边搜设计）：中文地名全（林芝市、米林市、宝安区这种 Open-Meteo 只有英文名或搜不到的都有），
 *    但国内直连不通，走 net.fetch 用系统代理；连不上就只用 Open-Meteo
 *  - Open-Meteo：国内直连可用，中文地名不全，对「广州市」这种带后缀的要先去掉后缀
 * 中文输入时 Photon 结果排前面，按坐标去重 */
const PHOTON_PLACES = new Set(['city', 'town', 'county', 'district', 'municipality', 'borough', 'suburb', 'village', 'region', 'state', 'province']);
const cleanName = s => String(s || '').split(' ').filter(p => /[一-鿿A-Za-z0-9]/.test(p)).join(' ').trim();   // 去掉名字里附带的藏文/维文等

async function searchPhoton(q) {
  const j = JSON.parse(await get(`https://photon.komoot.io/api/?limit=15&q=${encodeURIComponent(q)}`, { timeout: 6000 }));
  return (j.features || [])
    .filter(f => PHOTON_PLACES.has(f.properties.osm_value))
    .map(f => ({ name: cleanName(f.properties.name), admin: cleanName(f.properties.state), country: cleanName(f.properties.country),
      lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] }))
    .filter(x => x.name);
}

async function searchOpenMeteo(q) {
  const base = q.length > 2 ? q.replace(/(特别行政区|自治州|地区|市|县|区|省)$/, '') : q;
  const tryQ = async (name, lang) => {
    const j = JSON.parse(await get(`https://geocoding-api.open-meteo.com/v1/search?count=8${lang ? '&language=zh' : ''}&name=${encodeURIComponent(name)}`));
    return j.results || [];
  };
  let r = await tryQ(base, true);
  if (!r.length && base !== q) r = await tryQ(q, true);
  if (!r.length) r = await tryQ(base, false);
  return r.map(x => ({ name: x.name, admin: x.admin1 || '', country: x.country || '', lat: x.latitude, lon: x.longitude }));
}

async function searchCity(q) {
  q = String(q || '').trim();
  if (!q) return [];
  const [p, o] = await Promise.allSettled([searchPhoton(q), searchOpenMeteo(q)]);
  const photon = p.status === 'fulfilled' ? p.value : [], om = o.status === 'fulfilled' ? o.value : [];
  if (p.status === 'rejected' && o.status === 'rejected') throw o.reason;
  const cjk = /[一-鿿]/.test(q);
  const all = cjk ? [...photon, ...om] : [...om, ...photon];
  // 去重：名字相同/互为前缀（杭州 vs 杭州市）且坐标相近算同一个地方。
  // OSM 里同一个市常有「城区点」和「行政区边界中心」两条，相距几十公里，同省同名放宽到 1 度（约 100km）
  const near = (a, b, d) => Math.abs(a.lat - b.lat) < d && Math.abs(a.lon - b.lon) < d;
  const sameName = (a, b) => a.name === b.name || a.name.startsWith(b.name) || b.name.startsWith(a.name);
  const out = [];
  for (const x of all) {
    if (out.some(y => sameName(x, y) && (near(x, y, 0.2) || (x.name === y.name && x.admin === y.admin && near(x, y, 1))))) continue;
    out.push(x);
    if (out.length >= 8) break;
  }
  return out;
}

/** city: null = 自动定位；否则是 {name,lat,lon}。返回实况 + 未来 16 天正式预报 */
async function weather(city) {
  const loc = city || await locate();
  // 国内地点优先中国天气网（区县级、站点实况、官方预警），失败再退回 Open-Meteo
  if (inChina(loc)) {
    try {
      const id = loc.cmaId || await cmaIdFor(loc);
      if (id) {
        const w = await cmaWeather(loc, id);
        w.auto = !city;
        w.alerts = await alerts(w, loc);
        return w;
      }
    } catch (e) { console.error('[weather:cma]', e.message); }
  }
  if (loc.lat == null) throw new Error('没有坐标');
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}`
    + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,is_day'
    + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max&forecast_days=16&timezone=auto';
  const j = JSON.parse(await get(url));
  const c = j.current;
  const w = {
    city: loc.name, auto: !city, lat: loc.lat, lon: loc.lon, src: 'open-meteo',
    now: { temp: Math.round(c.temperature_2m), feel: Math.round(c.apparent_temperature), hum: c.relative_humidity_2m,
      wind: Math.round(c.wind_speed_10m), icon: wmo(c.weather_code)[0], text: wmo(c.weather_code)[1],
      code: c.weather_code, isDay: c.is_day === 1 },
    days: j.daily.time.map((d, i) => ({
      date: d, icon: wmo(j.daily.weather_code[i])[0], text: wmo(j.daily.weather_code[i])[1], code: j.daily.weather_code[i],
      max: Math.round(j.daily.temperature_2m_max[i]), min: Math.round(j.daily.temperature_2m_min[i]),
      rain: j.daily.precipitation_sum[i], gust: j.daily.wind_gusts_10m_max[i],
    })).filter(d => !Number.isNaN(d.max)),
  };
  w.alerts = await alerts(w, loc);
  return w;
}

/* 16 天以后的长期趋势：GFS 集合预报（gfs05，31 个成员，最远约 32 天），取成员平均。
 * 只能看大概升降，不准；结果缓存 3 小时 */
const trendCache = new Map();
async function weatherTrend(loc) {
  const key = `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}`;
  const hit = trendCache.get(key);
  if (hit && Date.now() - hit.t < 3 * 3600e3) return hit.v;
  const j = JSON.parse(await get(`https://ensemble-api.open-meteo.com/v1/ensemble?latitude=${loc.lat}&longitude=${loc.lon}`
    + '&daily=temperature_2m_max,temperature_2m_min,weather_code&models=gfs05&forecast_days=35&timezone=auto', { timeout: 20000 }));
  const d = j.daily;
  const members = (prefix, i) => Object.keys(d).filter(k => k.startsWith(prefix)).map(k => d[k][i]).filter(x => x != null);
  const mean = (prefix, i) => {
    const v = members(prefix, i);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  // 天气：成员里一半以上有降水 → 取降水成员里最多的那种；否则把无降水成员的云量（0 晴 ~ 3 阴，雾按阴）取平均
  const code = i => {
    const v = members('weather_code', i);
    if (!v.length) return 3;
    const wet = v.filter(c => c >= 51);
    if (wet.length * 2 >= v.length) {
      const n = {}; wet.forEach(c => n[c] = (n[c] || 0) + 1);
      return +Object.keys(n).sort((a, b) => n[b] - n[a])[0];
    }
    const dry = v.filter(c => c < 51).map(c => Math.min(c, 3));
    return Math.round(dry.reduce((a, b) => a + b, 0) / dry.length);
  };
  const v = d.time.map((date, i) => ({ date, max: mean('temperature_2m_max', i), min: mean('temperature_2m_min', i), code: code(i) }))
    .filter(x => x.max != null && x.min != null)
    .map(x => ({ date: x.date, max: Math.round(x.max), min: Math.round(x.min),
      icon: wmo(x.code)[0], text: wmo(x.code)[1], trend: true }));
  trendCache.set(key, { t: Date.now(), v });
  return v;
}

/* ---------------- 股票：A股 / 港股 / 美股 / 虚拟币 ----------------
 * 自选项 = { m: 市场, c: 代码 }：
 *   cn  A股（含指数、场内基金）  c = sh600519 / sz000001 / bj920000，腾讯行情
 *   hk  港股（含指数）           c = hk00700 / hkHSI，腾讯行情
 *   us  美股（含指数）           c = usAAPL / us.DJI，腾讯行情（美股是延时行情）
 *   crypto 虚拟币                c = BTCUSDT，币安
 * 腾讯接口国内直连、不限频；东方财富的行情接口几次请求后就断连接（反爬），只用它的搜索。 */
const TX = { node: true };   // 国内源直连，不走系统代理
// 腾讯的域名偶尔 DNS 解析失败（ENOTFOUND），重试一次
const getTx = (url, opts = {}) => get(url, { ...TX, ...opts }).catch(() => get(url, { ...TX, ...opts }));
const num = s => { const v = parseFloat(s); return Number.isFinite(v) ? v : 0; };

// 美股 K 线要带交易所后缀（usAAPL.OQ / usBRK.B.N / us.DJI），从行情里的完整代码取，缓存起来
const usFull = new Map();

function parseTx(code, s) {
  const f = s.split('~');
  if (f.length < 35 || !f[1]) return null;
  const m = code.startsWith('hk') ? 'hk' : code.startsWith('us') ? 'us' : 'cn';
  if (m === 'us' && f[2]) usFull.set(code, 'us' + f[2]);
  const prev = num(f[4]), price = num(f[3]) || prev;   // 停牌 / 盘前价格是 0，用昨收
  // 详情页全屏才显示的扩展字段（三个市场字段位置不同，市值单位是亿）：
  //   A股 38 换手率 39 市盈率 43 振幅 44 流通市值 45 总市值 46 市净率 47 涨停 48 跌停 49 量比
  //   港股 / 美股 39 市盈率 43 振幅 45 总市值 48 52周高 49 52周低（美股 38 也是换手率）
  const n0 = i => num(f[i]) || null;
  const more = m === 'cn'
    ? { turnover: n0(38), pe: n0(39), amp: n0(43), floatCap: n0(44) && n0(44) * 1e8, mcap: n0(45) && n0(45) * 1e8, pb: n0(46), limUp: n0(47), limDown: n0(48), volRatio: n0(49) }
    : { turnover: m === 'us' ? n0(38) : null, pe: n0(39), amp: n0(43), mcap: n0(45) && n0(45) * 1e8, hi52: n0(48), lo52: n0(49) };
  let time = f[30] || '';
  if (/^\d{14}$/.test(time)) time = `${time.slice(0, 4)}-${time.slice(4, 6)}-${time.slice(6, 8)} ${time.slice(8, 10)}:${time.slice(10, 12)}`;
  return {
    m, c: code, name: f[1], sym: f[2], price, prev, pct: num(f[32]), chg: num(f[31]),
    open: num(f[5]), high: num(f[33]), low: num(f[34]), vol: num(f[6]),
    amount: m === 'cn' ? num(f[37]) * 1e4 : num(f[37]),   // A股成交额单位是万元
    time: time.replace(/\//g, '-').slice(0, 16),
    cur: m === 'cn' ? 'CNY' : m === 'hk' ? 'HKD' : 'USD', volUnit: m === 'cn' ? '手' : '',
    ...more,
  };
}

async function txQuotes(codes) {
  if (!codes.length) return [];
  const txt = await getTx(`https://qt.gtimg.cn/q=${codes.join(',')}`, { encoding: 'gbk' });
  const out = [];
  for (const m of txt.matchAll(/v_([^=\s]+)="([^"]*)"/g)) {
    const q = parseTx(m[1], m[2]);
    if (q) out.push(q);
  }
  return out;
}

const QUOTE_ASSETS = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'BNB'];
function cryptoQuote(t) {
  const quote = QUOTE_ASSETS.find(q => t.symbol.endsWith(q)) || '';
  return {
    m: 'crypto', c: t.symbol, name: t.symbol.slice(0, t.symbol.length - quote.length), sym: t.symbol, quote,
    price: +t.lastPrice, prev: +t.prevClosePrice, pct: +t.priceChangePercent, chg: +t.priceChange,
    open: +t.openPrice, high: +t.highPrice, low: +t.lowPrice, vol: +t.volume, amount: +t.quoteVolume,
    time: '24h', cur: quote, volUnit: '',
  };
}

/* 美股盘前 / 盘后：腾讯行情里没有，从新浪美股行情（gb_xxx）取。
 * 字段 21 盘前盘后价、22 涨跌幅、23 涨跌额、24 时间（"Oct 02 07:59PM EDT"），AM 是盘前、PM 是盘后。
 * 新浪要带 Referer，Chromium 的 net.fetch 不让改，走 Node fetch。指数没有盘前盘后（价格是 0），跳过 */
const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
async function usExtended(codes) {
  const map = new Map(codes.filter(c => !c.startsWith('us.')).map(c => ['gb_' + c.slice(2).toLowerCase().replace('.', '$'), c]));
  if (!map.size) return new Map();
  const txt = await get(`https://hq.sinajs.cn/list=${[...map.keys()].join(',')}`,
    { headers: { Referer: 'https://finance.sina.com.cn' }, encoding: 'gbk', node: true, timeout: 6000 });
  const out = new Map();
  for (const m of txt.matchAll(/hq_str_(\S+?)="([^"]*)"/g)) {
    const f = m[2].split(','), code = map.get(m[1]);
    const price = num(f[21]), t = /^(\w{3})\s+(\d+)\s+(\d+):(\d+)\s*(AM|PM)/.exec(f[24] || '');
    if (!code || !price || !t) continue;
    const h = (+t[3] % 12) + (t[5] === 'PM' ? 12 : 0);
    out.set(code, {
      label: t[5] === 'AM' ? '盘前' : '盘后', price, pct: num(f[22]), chg: num(f[23]),
      time: `${String(MON[t[1]] || 0).padStart(2, '0')}/${t[2].padStart(2, '0')} ${String(h).padStart(2, '0')}:${t[4]} 美东`,
    });
  }
  return out;
}

/** 批量取行情。items: [{m,c}]，返回同样带 m/c 的行情对象（取不到的不返回）。
 * 美股多一个 ext = { label: 盘前|盘后, price, pct, chg, time }，取不到就没有，不影响正常行情 */
async function quotes(items) {
  const tx = items.filter(i => i.m !== 'crypto').map(i => i.c);
  const cr = items.filter(i => i.m === 'crypto').map(i => i.c);
  const us = items.filter(i => i.m === 'us').map(i => i.c);
  const [a, b, e] = await Promise.allSettled([
    txQuotes(tx),
    cr.length ? get(`https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(cr))}`)
      .then(t => JSON.parse(t).map(cryptoQuote)) : [],
    usExtended(us),
  ]);
  if (a.status === 'rejected' && b.status === 'rejected') throw a.reason;
  const out = [...(a.status === 'fulfilled' ? a.value : []), ...(b.status === 'fulfilled' ? b.value : [])];
  if (e.status === 'fulfilled') out.forEach(q => { if (e.value.has(q.c)) q.ext = e.value.get(q.c); });
  return out;
}

/* ---- 搜索：东方财富联想（中文名 / 拼音 / 代码都能搜）+ 币安交易对列表 ---- */
let binanceSyms = null, binanceSymsAt = 0;
async function cryptoSymbols() {
  if (binanceSyms && Date.now() - binanceSymsAt < 3600e3) return binanceSyms;
  const j = JSON.parse(await get('https://data-api.binance.vision/api/v3/ticker/price'));
  binanceSyms = j.map(x => x.symbol).filter(s => /(USDT|USDC|FDUSD)$/.test(s));
  binanceSymsAt = Date.now();
  return binanceSyms;
}

// 东方财富的 QuoteID → 腾讯代码；不认识的市场（英股、板块、场外基金）返回 null
function emToTx(d) {
  const [mkt] = String(d.QuoteID || '').split('.'), code = d.Code;
  if (d.Classify === 'HK') return /[购沽牛熊][A-Z]$/.test(d.Name || '') ? null : { m: 'hk', c: 'hk' + code };   // 窝轮 / 牛熊证不要
  if (d.Classify === 'UsStock') return { m: 'us', c: 'us' + code.replace(/_/g, '.') };
  if (mkt !== '0' && mkt !== '1') return null;
  // 科创板的 Classify 是 '23'（不是 AStock），SecurityTypeName 是「科创板」
  if (!['AStock', 'Index', 'Fund', 'BJStock', 'NEEQ', '23'].includes(d.Classify) && !/[沪深京]A|科创板|指数|ETF|基金/.test(d.SecurityTypeName || '')) return null;
  // 北证指数（899xxx，如北证50）类型名只写「指数」，市场号又是 0，得按代码认成京市
  const bj = /京/.test(d.SecurityTypeName || '') || d.Classify === 'BJStock' || /^899/.test(code);
  return { m: 'cn', c: (bj ? 'bj' : mkt === '1' ? 'sh' : 'sz') + code };
}

// 东财搜不了 / 没结果时，按代码格式猜：6 位数字 → A股，5 位以内数字 → 港股，字母 → 美股
function guessCodes(q) {
  const s = q.trim().toUpperCase();
  if (/^(SH|SZ|BJ)\d{6}$/.test(s)) return [{ m: 'cn', c: s.toLowerCase() }];
  if (/^\d{6}$/.test(s)) return [{ m: 'cn', c: (/^[569]/.test(s) ? 'sh' : /^[48]|^92/.test(s) ? 'bj' : 'sz') + s }];
  if (/^\d{1,5}$/.test(s)) return [{ m: 'hk', c: 'hk' + s.padStart(5, '0') }];
  if (/^[A-Z][A-Z.]{0,6}$/.test(s)) return [{ m: 'us', c: 'us' + s }];
  return [];
}

async function searchStock(q) {
  q = String(q || '').trim();
  if (!q) return [];
  const latin = /^[A-Za-z0-9 ./_-]+$/.test(q);
  const [em, syms] = await Promise.allSettled([
    get(`https://searchapi.eastmoney.com/api/suggest/get?type=14&count=20&token=D43BF722C8E33BDC906FB84D85E326E8&input=${encodeURIComponent(q)}`, TX)
      .then(t => (JSON.parse(t).QuotationCodeTable || {}).Data || []),
    latin ? cryptoSymbols() : [],
  ]);
  let cands = (em.status === 'fulfilled' ? em.value : []).map(emToTx).filter(Boolean);
  for (const g of guessCodes(q)) if (!cands.some(x => x.c === g.c)) cands.push(g);
  const seen = new Set();
  cands = cands.filter(x => !seen.has(x.c) && seen.add(x.c)).slice(0, 12);
  // 用腾讯行情过一遍：顺带拿到名字和价格，查不到的（退市、代码猜错）直接丢掉
  let out = [];
  try { out = await txQuotes(cands.map(x => x.c)); } catch {}
  out = cands.map(x => out.find(o => o.c === x.c)).filter(Boolean);
  // 虚拟币：BTC → BTCUSDT 排第一，其余按前缀匹配
  if (syms.status === 'fulfilled' && syms.value.length) {
    const Q = q.toUpperCase().replace(/[\s/_-]/g, '');
    const hit = syms.value.filter(s => s.startsWith(Q))
      .sort((a, b) => (b === Q + 'USDT') - (a === Q + 'USDT') || (b.endsWith('USDT') - a.endsWith('USDT')) || a.length - b.length)
      .slice(0, 6);
    if (hit.length) {
      try {
        const cq = await quotes(hit.map(c => ({ m: 'crypto', c })));
        const cr = hit.map(c => cq.find(x => x.c === c)).filter(Boolean);
        out = hit[0] === Q + 'USDT' ? [...cr.slice(0, 2), ...out, ...cr.slice(2)] : [...out, ...cr];   // 正好是币名（BTC、SOL）就把币排前面
      } catch {}
    }
  }
  return out.slice(0, 14);
}

/* ---- K 线 ----
 * tf：min 分时（当天每分钟，只有价格）、1m 30m 1h 1d 1w 1M
 * 返回 { tf, line: 是否画成折线, bars: [{t: 毫秒时间戳, o,h,l,c,v}] } */
const BINANCE_TF = { '1m': '1m', '30m': '30m', '1h': '1h', '1d': '1d', '1w': '1w', '1M': '1M' };
const TX_TF = { '1d': 'day', '1w': 'week', '1M': 'month' };

// "2026-09-30" / "202609301430" / "20260930" + "0931" → 本地时间戳
function txTime(s, hm) {
  s = String(s).replace(/-/g, '');
  if (hm) s += hm;
  const n = i => +s.slice(i, i + 2);
  return new Date(+s.slice(0, 4), n(4) - 1, n(6), s.length >= 12 ? n(8) : 0, s.length >= 12 ? n(10) : 0).getTime();
}

// 一次取多少根：日线 800 根（约三年多），周线 / 月线 2000 根（基本就是全部历史）；往左拖到头再按 before 一页页往前取
const TX_COUNT = { day: 800, week: 2000, month: 2000 };
const ymd = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** 比特币比币安早。BTCUSDT 日线从 2017-08-17 才有，周线 / 月线也到此为止。
 * 更早的价格用 blockchain.com 的全市场日均价：创世块是 2009-01-03，但当天到 2010-08-17 都是 0（还没有交易所成交），
 * 第一天有市价是 2010-08-18（0.07 美元），日线就从这天起。2014-09-17 起改用 Yahoo BTC-USD 的日 K，补上高低价；
 * Yahoo 没有的日子用前一日收盘当开盘，高低取开收。周线 / 月线按币安的桶合成（周一 00:00 UTC、每月 1 日 00:00 UTC）。
 * 和币安第一根撞在同一周 / 同一月的，开盘用那一周 / 那一月的开头，收盘仍用币安，避免接缝上两根、也避免从月中跳价。
 * 只补 BTC 对美元稳定币；分钟线仍然只有币安。2017 之前没有同一口径的成交量，那些 K 线的量是 0。 */
const BTC_USD = /^BTC(USDT|USDC|FDUSD|USD)$/;
const utcDay = t => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const utcWeek = t => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (d.getUTCDay() + 6) % 7); };
const utcMonth = t => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };

let btcDailyPromise = null;
function btcDailyHistory() {
  if (!btcDailyPromise) btcDailyPromise = loadBtcDaily().catch(err => { btcDailyPromise = null; throw err; });
  return btcDailyPromise;
}
// Electron 的网络栈会带上系统语言 Accept-Language: zh-CN，blockchain.info 对这个值直接 400
// （Unknown language），失败如果被吃掉，图就还是停在币安的 2017 年。这里改走 Node 直连，并显式要英文。
const BTC_GET = { timeout: 15000, node: true, headers: { 'Accept-Language': 'en' } };
async function loadBtcDaily() {
  const chainTxt = await get('https://api.blockchain.info/charts/market-price?timespan=all&format=json&sampled=false', BTC_GET);
  const yahooByDay = new Map();
  try {
    // period2 取到币安上线前一天；这段有真正的开高低收
    const yj = JSON.parse(await get('https://query1.finance.yahoo.com/v8/finance/chart/BTC-USD?period1=1410912000&period2=1502928000&interval=1d', BTC_GET));
    const res = yj.chart.result[0], ts = res.timestamp || [], q = res.indicators.quote[0];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
      if (![o, h, l, c].every(Number.isFinite) || !(c > 0)) continue;
      // Yahoo 的成交量和币安不是同一口径（差了几个数量级），接上之后会把后面的量柱压没，这里只取价格
      yahooByDay.set(utcDay(ts[i] * 1000), { o, h, l, c, v: 0 });
    }
  } catch {}
  const bars = [];
  let prev = null;
  for (const p of JSON.parse(chainTxt).values || []) {
    const t = p.x * 1000, y = yahooByDay.get(t);
    if (y) { bars.push({ t, o: y.o, h: y.h, l: y.l, c: y.c, v: y.v }); prev = y.c; continue; }
    if (!(p.y > 0)) continue;
    const c = p.y, o = prev == null ? c : prev;
    bars.push({ t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 0 });
    prev = c;
  }
  return bars;
}
function aggregateUtc(days, tf) {
  if (tf === '1d') return days;
  const key = tf === '1w' ? utcWeek : utcMonth, out = [];
  for (const b of days) {
    const t = key(b.t), last = out[out.length - 1];
    if (last && last.t === t) { last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c; last.v += b.v; }
    else out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
  }
  return out;
}
const btcTfCache = new Map();
function btcEarlyBars(tf) {
  if (!btcTfCache.has(tf)) {
    const p = btcDailyHistory().then(days => aggregateUtc(days, tf));
    btcTfCache.set(tf, p);
    p.catch(() => { if (btcTfCache.get(tf) === p) btcTfCache.delete(tf); });
  }
  return btcTfCache.get(tf);
}

/** before：只要这个时间戳之前的 K 线（翻历史用），不传就是最新的一页。
 * 返回值里 more = 前面可能还有（这一页取满了） */
async function kline(item, tf, before) {
  if (item.m === 'crypto') {
    const iv = BINANCE_TF[tf] || '1d', limit = 1000;
    const j = JSON.parse(await get(`https://data-api.binance.vision/api/v3/klines?symbol=${item.c}&interval=${iv}&limit=${limit}${before ? '&endTime=' + (before - 1) : ''}`));
    let bars = j.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
    let more = j.length >= limit;
    // 币安这一页没取满，说明已经顶到上线日。BTC 再往前接 2010 年起的日线
    if (!more && BTC_USD.test(item.c) && (tf === '1d' || tf === '1w' || tf === '1M')) {
      try {
        const full = await btcEarlyBars(tf);
        const cut = bars[0] ? bars[0].t : (before || Infinity);
        // 周 / 月的第一根币安 K 线从月中、周中才开始，把上线前几天并进去：开盘用月初 / 周一，收盘仍用币安
        if (tf !== '1d' && bars[0]) {
          const same = full.find(b => b.t === bars[0].t);
          if (same) {
            const b = bars[0];
            bars[0] = { t: b.t, o: same.o, h: Math.max(same.h, b.h), l: Math.min(same.l, b.l), c: b.c, v: b.v };
          }
        }
        const early = full.filter(b => b.t < cut);
        const room = limit - bars.length, slice = early.slice(-room);
        if (slice.length) { more = early.length > slice.length; bars = slice.concat(bars); }
      } catch (e) {
        try {
          const fs = require('fs'), path = require('path'), { app } = require('electron');
          fs.appendFileSync(path.join(app.getPath('userData'), 'desk.log'),
            `${new Date().toLocaleString('zh-CN', { hour12: false })} [btc] 2010 年之前的行情没接上：${e.message}\n`);
        } catch {}
      }
    }
    return { tf, line: false, more, bars };
  }
  let code = item.c;
  if (item.m === 'us') {
    if (!usFull.has(code)) await txQuotes([code]).catch(() => {});
    code = usFull.get(code) || code;
  }
  if (tf === 'min') {
    const api = item.m === 'hk' ? 'hkMinute' : item.m === 'us' ? 'UsMinute' : 'minute';
    const j = JSON.parse(await getTx(`https://web.ifzq.gtimg.cn/appstock/app/${api}/query?code=${code}`));
    const d = Object.values(j.data || {})[0];
    if (!d || !d.data) throw new Error('没有分时数据');
    let lastV = 0;
    const bars = d.data.data.map(row => {
      const [hm, p, v] = row.split(' ');
      const cum = num(v), vol = Math.max(0, cum - lastV);   // 成交量是当天累计的，相减得到这一分钟的
      lastV = cum;
      return { t: txTime(d.data.date, hm), o: num(p), h: num(p), l: num(p), c: num(p), v: vol };
    });
    return { tf, line: true, bars };
  }
  if (tf === '30m' || tf === '1h') {
    if (before) return { tf, line: false, more: false, bars: [] };   // 腾讯分钟 K 线只给最近 320 根，翻不了页
    if (item.m !== 'cn') throw new Error('港股 / 美股没有分钟 K 线');
    const k = tf === '30m' ? 'm30' : 'm60';
    const j = JSON.parse(await getTx(`https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${code},${k},,320`));
    const rows = ((j.data || {})[code] || {})[k] || [];
    return { tf, line: false, bars: rows.map(r => ({ t: txTime(r[0]), o: num(r[1]), c: num(r[2]), h: num(r[3]), l: num(r[4]), v: num(r[5]) })) };
  }
  const p = TX_TF[tf] || 'day';
  const n = TX_COUNT[p];
  // 结束日期取 before 的前一天（腾讯的结束日期是含当天的）
  const j = JSON.parse(await getTx(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${code},${p},,${before ? ymd(before - 86400e3) : ''},${n},qfq`));
  const d = (j.data || {})[code] || {};
  const rows = d['qfq' + p] || d[p] || [];
  const bars = rows.map(r => ({ t: txTime(r[0]), o: num(r[1]), c: num(r[2]), h: num(r[3]), l: num(r[4]), v: num(r[5]) }))
    .filter(b => !before || b.t < before);
  return { tf, line: false, more: rows.length >= n, bars };
}

/* 新闻在 news.js */

// 虚拟币走币安公开行情 data-api.binance.vision（国内可直连，api.binance.com 会 451）。
// BTC 的日 / 周 / 月在币安上线日（2017-08）之前，改接 2010-08-18 起的历史，见 kline()。

/* ---------------- 经济指标 ----------------
 * 指标项 = { s: 来源, c: 代码, g?: 油品 }：
 *   stock  指数 / 股票 / 币，m + c 同股票模块，走上面的 quotes()
 *   sina   新浪行情：hf_XAU 伦敦金等外盘期货/现货、gds_AU9999 上海金、nf_AU0 沪金连续、fx_susdcny 外汇、DINIW 美元指数
 *   oil    国内成品油零售价（qiyoujiage.com，按省份），c = 省份拼音（guangdong），g = 92 | 95 | 98 | 0（柴油）
 * 返回 { id, name, price, prev, chg, pct, time, sub? }，id = s:c[:g]，取不到的不返回 */
const econId = it => it.s === 'oil' ? `oil:${it.c}:${it.g}` : `${it.s}:${it.c}`;

// 新浪字段：hf_ / gds_ 0 最新 4 高 5 低 6 时间 7 昨收 12 日期 13 名字；
// nf_ 国内期货（AU0 连续）0 名字 1 时间 hhmmss 2 开 3 高 4 低 8 最新 10 昨结算 17 日期；
// fx_s 0 时间 5 开 6 高 7 低 8 最新 9 名字 10 涨跌幅% 11 涨跌额 17 日期；DINIW 0 时间 1 最新 3 昨收 6 高 7 低 9 名字 10 日期
function parseSina(code, s) {
  const f = s.split(',');
  if (f.length < 10) return null;
  let price, prev, name, time, open, high, low;
  if (/^(hf|gds)_/.test(code)) { price = num(f[0]); prev = num(f[7]); name = f[13]; time = `${f[12] || ''} ${f[6] || ''}`; open = num(f[8]); high = num(f[4]); low = num(f[5]); }
  else if (/^nf_/.test(code)) { price = num(f[8]); prev = num(f[10]); name = f[0]; time = `${f[17] || ''} ${(f[1] || '').replace(/^(\d\d)(\d\d)(\d\d)$/, '$1:$2:$3')}`; open = num(f[2]); high = num(f[3]); low = num(f[4]); }
  else if (/^fx_/.test(code)) { price = num(f[8]); prev = price - num(f[11]); name = f[9]; time = `${f[17] || ''} ${f[0] || ''}`; open = num(f[5]); high = num(f[6]); low = num(f[7]); }
  else { price = num(f[1]); prev = num(f[3]); name = f[9]; time = `${f[10] || ''} ${f[0] || ''}`; open = num(f[2]); high = num(f[6]); low = num(f[7]); }
  if (!price) return null;
  const chg = prev ? price - prev : 0;
  return { name, price, prev, chg, pct: prev ? chg / prev * 100 : 0, time: time.trim().slice(5, 16), open: open || null, high: high || null, low: low || null };
}

async function sinaQuotes(codes) {
  if (!codes.length) return new Map();
  const txt = await get(`https://hq.sinajs.cn/list=${codes.join(',')}`,
    { headers: { Referer: 'https://finance.sina.com.cn' }, encoding: 'gbk', node: true, timeout: 8000 });
  const out = new Map();
  for (const m of txt.matchAll(/hq_str_(\S+?)="([^"]*)"/g)) { const q = parseSina(m[1], m[2]); if (q) out.set(m[1], q); }
  return out;
}

// 省份 → qiyoujiage 页面名
const OIL_PROV = {
  北京: 'beijing', 上海: 'shanghai', 天津: 'tianjin', 重庆: 'chongqing', 河北: 'hebei', 山西: 'shanxi', 内蒙古: 'neimenggu',
  辽宁: 'liaoning', 吉林: 'jilin', 黑龙江: 'heilongjiang', 江苏: 'jiangsu', 浙江: 'zhejiang', 安徽: 'anhui', 福建: 'fujian',
  江西: 'jiangxi', 山东: 'shandong', 河南: 'henan', 湖北: 'hubei', 湖南: 'hunan', 广东: 'guangdong', 广西: 'guangxi',
  海南: 'hainan', 四川: 'sichuan', 贵州: 'guizhou', 云南: 'yunnan', 西藏: 'xizang', 陕西: 'shanxi-3', 甘肃: 'gansu',
  青海: 'qinghai', 宁夏: 'ningxia', 新疆: 'xinjiang',
};
const OIL_GRADE = { 92: '92#汽油', 95: '95#汽油', 98: '98#汽油', 0: '0#柴油' };

// 一个省一页，汽油柴油都在里面；缓存 30 分钟（油价十个工作日才调一次）
const oilCache = new Map();
async function oilPage(prov) {
  const hit = oilCache.get(prov);
  if (hit && Date.now() - hit.t < 30 * 60e3) return hit.v;
  const html = await get(`http://www.qiyoujiage.com/${prov}.shtml`, { node: true, timeout: 8000 });
  const prices = {};
  for (const m of html.matchAll(/<dt>[^<]*?(\d+)#(汽油|柴油)<\/dt>\s*<dd>([\d.]+)<\/dd>/g)) prices[m[1]] = +m[3];
  const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const next = (text.match(/下次油价\s*([^ ，,。]*?调整)/) || [])[1] || '';
  const fc = (text.match(/预计(上调|下调)油价\s*\d+元\/吨\s*\(([\d.]+元\/升-[\d.]+元\/升)\)/) || []);
  const forecast = fc[1] ? `预计${fc[1] === '上调' ? '↑' : '↓'}${fc[2].replace(/元\/升/g, '')}元` : /搁浅/.test(text) ? '预计搁浅' : '';
  const v = { prices, next: next.replace('24时调整', '调价').replace('调整', '调价'), forecast };
  oilCache.set(prov, { t: Date.now(), v });
  return v;
}

/* 历次调价（东方财富数据中心，按省份，2009 年起，只有 92 / 95 / 0# 没有 98）：
 * 返回 [{ t: 调价日毫秒, p: { 92, 95, 0 }: 调后价, q: { … }: 调前价 }]，按时间升序；缓存 6 小时 */
const OIL_NAME = Object.fromEntries(Object.entries(OIL_PROV).map(([k, v]) => [v, k]));
const oilHistCache = new Map();
async function oilHistory(prov) {
  const hit = oilHistCache.get(prov);
  if (hit && Date.now() - hit.t < 6 * 3600e3) return hit.v;
  const name = OIL_NAME[prov];
  if (!name) throw new Error('未知省份');
  const j = JSON.parse(await get('https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPTA_WEB_YJ_JH&columns=ALL'
    + `&filter=${encodeURIComponent(`(CITYNAME="${name}")`)}&sortColumns=DIM_DATE&sortTypes=1&pageSize=1000&pageNumber=1`, { node: true, timeout: 10000 }));
  const pick = (r, k) => ({ 92: r[k + '92'], 95: r[k + '95'], 0: r[k + '0'] });
  const v = ((j.result || {}).data || []).map(r => ({ t: new Date(r.DIM_DATE.slice(0, 10) + 'T00:00:00').getTime(), p: pick(r, 'V'), q: pick(r, 'QE') }));
  oilHistCache.set(prov, { t: Date.now(), v });
  return v;
}

/** oilLast: { [id]: { p: 上次看到的价, prev: 调价前的价 } }，由渲染进程存在配置里传进来——
 * 涨跌幅优先用东方财富的「调前价」（最近一次调价跟现价对得上时）；取不到再靠自己记「上一次调价前是多少」 */
async function econ(items, oilLast = {}) {
  const st = items.filter(i => i.s === 'stock'), sn = items.filter(i => i.s === 'sina'), oil = items.filter(i => i.s === 'oil');
  const provs = [...new Set(oil.map(i => i.c))];
  const [a, b, c, d] = await Promise.allSettled([
    st.length ? quotes(st.map(i => ({ m: i.m, c: i.c }))) : [],
    sinaQuotes(sn.map(i => i.c)),
    Promise.allSettled(provs.map(p => oilPage(p))),
    Promise.allSettled(provs.map(p => oilHistory(p))),
  ]);
  const out = [];
  if (a.status === 'fulfilled') for (const q of a.value) {
    const it = st.find(i => i.c === q.c);
    if (it) out.push({ id: econId(it), name: q.name, price: q.price, prev: q.prev, chg: q.chg, pct: q.pct, time: q.time, open: q.open, high: q.high, low: q.low });
  }
  if (b.status === 'fulfilled') for (const it of sn) {
    const q = b.value.get(it.c);
    if (q) out.push({ id: econId(it), ...q });
  }
  if (c.status === 'fulfilled') provs.forEach((p, k) => {
    const r = c.value[k];
    if (r.status !== 'fulfilled') return;
    for (const it of oil.filter(i => i.c === p)) {
      const price = r.value.prices[it.g];
      if (!price) continue;
      const id = econId(it), last = oilLast[id];
      const h = d.status === 'fulfilled' && d.value[k].status === 'fulfilled' ? d.value[k].value.at(-1) : null;
      const prev = h && h.p[it.g] === price && h.q[it.g] ? h.q[it.g] : last ? (last.p !== price ? last.p : last.prev) : null;
      const chg = prev ? price - prev : 0;
      out.push({ id, name: OIL_GRADE[it.g], price, prev, chg, pct: prev ? chg / prev * 100 : 0, noPrev: !prev,
        time: r.value.next, sub: [r.value.next, r.value.forecast].filter(Boolean).join(' · ') });
    }
  });
  if (!out.length && items.length && [a, b, c].every(r => r.status === 'rejected')) throw a.reason;
  return out;
}

/** 经济指标详情页的走势：stock 走股票的 kline()；新浪的期货 / 外汇走新浪 K 线接口，返回格式同 kline()。
 * tf：30m | 1h | 1d | 1w | 1M（周 / 月由日线合成）。日线接口一次给全部历史（几十万字节），缓存 10 分钟；
 * 新浪不分页，拖到最左边不再取更早的（more: false）。上海金 gds_、油价没有走势接口，直接报错由界面显示 */
const SINA_FUT = 'https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_a=/';
const SINA_FX = 'https://vip.stock.finance.sina.com.cn/forex/api/jsonp.php/var%20_a=/';
const ECON_TF = { nf: ['30m', '1h', '1d', '1w', '1M'], hf: ['30m', '1h', '1d', '1w', '1M'], fx: ['30m', '1h', '1d', '1w', '1M'], DINIW: ['1d', '1w', '1M'] };
const sinaKind = c => /^nf_/.test(c) ? 'nf' : /^hf_/.test(c) ? 'hf' : /^fx_/.test(c) ? 'fx' : c === 'DINIW' ? 'DINIW' : '';
const jsonp = t => { const m = t.match(/var _a=\(([\s\S]*)\);?\s*$/); return m ? JSON.parse(m[1]) : null; };
const sinaGet = u => get(u, { headers: { Referer: 'https://finance.sina.com.cn' }, node: true, timeout: 10000 });
const dayCache = new Map();
async function sinaDaily(c) {
  const hit = dayCache.get(c);
  if (hit && Date.now() - hit.t < 10 * 60e3) return hit.v;
  const k = sinaKind(c), sym = c.replace(/^(nf|hf)_/, '');
  let bars;
  if (k === 'fx' || k === 'DINIW') {
    // "日期,开,低,高,收,|…"
    bars = String(jsonp(await sinaGet(`${SINA_FX}NewForexService.getDayKLine?symbol=${c}`)) || '').split('|').map(r => r.split(','))
      .filter(f => f.length >= 5).map(f => ({ t: new Date(f[0] + 'T00:00:00').getTime(), o: num(f[1]), l: num(f[2]), h: num(f[3]), c: num(f[4]), v: 0 }));
  } else {
    const api = k === 'nf' ? `InnerFuturesNewService.getDailyKLine?symbol=${sym}` : `GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=${sym}`;
    bars = (jsonp(await sinaGet(SINA_FUT + api)) || []).map(r => ({ t: new Date((r.d || r.date) + 'T00:00:00').getTime(),
      o: num(r.o ?? r.open), h: num(r.h ?? r.high), l: num(r.l ?? r.low), c: num(r.c ?? r.close), v: num(r.v ?? r.volume) }));
  }
  bars = bars.filter(b => b.c && Number.isFinite(b.t));
  dayCache.set(c, { t: Date.now(), v: bars });
  return bars;
}
// 日线合成周 / 月线
function merge(bars, keyOf) {
  const out = [];
  for (const b of bars) {
    const k = keyOf(new Date(b.t)), last = out[out.length - 1];
    if (last && last.k === k) { last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c; last.v += b.v; }
    else out.push({ k, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
  }
  return out.map(({ k, ...b }) => b);
}
const weekKey = d => { const m = new Date(d); m.setDate(d.getDate() - (d.getDay() + 6) % 7); return m.toDateString(); };

async function econKline(item, tf, before) {
  if (item.s === 'stock') return kline({ m: item.m, c: item.c }, tf, before);
  // 油价：adj = 每次调价一根 K 线（开 = 调前价，收 = 调后价）；1y / all = 按天铺开的阶梯折线（近一年 / 2009 年至今）
  if (item.s === 'oil') {
    if (before) return { tf, line: false, more: false, bars: [] };
    const hist = (await oilHistory(item.c)).filter(r => r.p[item.g]);
    if (!hist.length) throw new Error(`${item.g === '98' ? '98#汽油' : '这个油品'}没有历史调价数据`);
    if (tf === 'adj') return { tf, line: false, more: false, bars: hist.map(r => {
      const o = r.q[item.g] || r.p[item.g], c = r.p[item.g];
      return { t: r.t, o, c, h: Math.max(o, c), l: Math.min(o, c), v: 0 };
    }) };
    const from = tf === '1y' ? Date.now() - 365 * 86400e3 : hist[0].t, bars = [];
    let k = 0;
    for (let t = new Date(new Date(from).toDateString()).getTime(); t <= Date.now(); t += 86400e3) {
      while (k + 1 < hist.length && hist[k + 1].t <= t) k++;
      if (hist[k].t > t) continue;
      const p = hist[k].p[item.g];
      bars.push({ t, o: p, h: p, l: p, c: p, v: 0 });
    }
    return { tf, line: true, more: false, bars };
  }
  const k = item.s === 'sina' ? sinaKind(item.c) : '';
  if (!k) throw new Error('这个指标没有走势数据');
  if (before) return { tf, line: false, more: false, bars: [] };
  if (tf === '30m' || tf === '1h') {
    const n = tf === '30m' ? 30 : 60, sym = item.c.replace(/^(nf|hf)_/, '');
    const u = k === 'nf' ? `${SINA_FUT}InnerFuturesNewService.getFewMinLine?symbol=${sym}&type=${n}`
      : k === 'hf' ? `https://gu.sina.cn/ft/api/jsonp.php/var%20_a=/GlobalService.getMink?symbol=${sym}&type=${n}`
      : `${SINA_FX}NewForexService.getMinKline?symbol=${item.c}&scale=${n}&datalen=1000`;
    const rows = jsonp(await sinaGet(u)) || [];
    return { tf, line: false, more: false, bars: rows.map(r => ({ t: new Date(r.d.replace(' ', 'T')).getTime(), o: num(r.o), h: num(r.h), l: num(r.l), c: num(r.c), v: num(r.v) })).filter(b => b.c) };
  }
  const day = await sinaDaily(item.c);
  const bars = tf === '1w' ? merge(day, weekKey) : tf === '1M' ? merge(day, d => d.getFullYear() * 12 + d.getMonth()) : day.slice(-2000);
  return { tf, line: false, more: false, bars };
}

// 自动定位所在省份（给 92 汽油默认用），直连 ip-api
async function econProvince() {
  const j = JSON.parse(await get('http://ip-api.com/json/?lang=zh-CN', { node: true, timeout: 6000 }));
  const r = String(j.regionName || '');
  const name = Object.keys(OIL_PROV).find(k => r.startsWith(k));
  return name ? { name, c: OIL_PROV[name] } : null;
}

module.exports = { get, weather, weatherTrend, geocode, searchCity, quotes, searchStock, kline, econ, econKline, ECON_TF, econProvince, OIL_PROV };
