// 赛事模块的数据：英雄联盟（LPL / LCK / 世界赛 / MSI / First Stand）+ NBA，范围是前后各半年
//
// 来源（免费公开接口）：
//   英雄联盟：lolesports 官方赛程接口（网页版自己用的那个，x-api-key 是网页里写死的公开 key），hl=zh-CN 给中文阶段名。
//            一页 80 场，默认页是「现在」前后约一个半月；更早 / 更晚的用 pages.older / newer 翻页，半年大约 5 页
//   NBA：ESPN scoreboard 接口。dates=YYYYMM&limit=1000 一次拿一整个月（日期区间查询会 400）；
//        比分实时性靠「今天前后三天」的按日查询覆盖，月数据只当底
//
// 存档 userData/sports.json：已经打完的部分（英雄联盟更早的页、NBA 过去的整月）存盘，重启不用再拉
//
// 观看链接在这里拼好，界面只管打开：
//   英雄联盟  国内 = B站（直播进 LPL 官方直播间 / 结束了搜回放），官网 = lolesports.com
//   NBA      国内 = 腾讯体育看比赛 + B站搜集锦，海外 = ESPN 比赛页 + YouTube 搜官方集锦

const fs = require('fs');
const path = require('path');
const { get } = require('./data');

const LOL_KEY = '0TvQnueqKa5mxJntVWt0w4LpLfEkrV1Ta8rQBb9Z';
const LOL_LEAGUES = {
  '98767991314006698': 'lpl', '98767991310872058': 'lck',
  '98767975604431411': 'worlds', '98767991325878492': 'msi', '113464388705111224': 'first_stand',
};
const LOL_NAME = { lpl: 'LPL', lck: 'LCK', worlds: 'S赛', msi: 'MSI', first_stand: 'First Stand' };
const DAY = 86400e3;
const SPAN = 183 * DAY;   // 前后各半年
const https = u => String(u || '').replace(/^http:/, 'https:');
const md = t => { const d = new Date(t); return `${d.getMonth() + 1}月${d.getDate()}日`; };

/* ---------------- 存档 ---------------- */
let FILE = null;
let store = { lolOld: [], lolOldAt: 0, nbaMonths: {} };   // nbaMonths: 'YYYYMM' → 已经全部打完的整月

function init(dir) {
  FILE = path.join(dir, 'sports.json');
  try { store = { ...store, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch {}
}
let saveTimer = null;
function save() {
  if (!FILE) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE + '.tmp', JSON.stringify(store));
      fs.renameSync(FILE + '.tmp', FILE);
    } catch {}
  }, 1000);
}

/* ---------------- 英雄联盟 ---------------- */
let lolCur = null, lolNew = [], lolAt = 0, lolBusy = null, lolOldBusy = null;

async function lolPage(token) {
  const j = JSON.parse(await get(`https://esports-api.lolesports.com/persisted/gw/getSchedule?hl=zh-CN&leagueId=${Object.keys(LOL_LEAGUES).join(',')}${token ? '&pageToken=' + encodeURIComponent(token) : ''}`,
    { headers: { 'x-api-key': LOL_KEY }, timeout: 15000 }));
  const s = (j.data && j.data.schedule) || {};
  const list = (s.events || []).filter(e => e.type === 'match' && e.match).map(e => {
    const lg = e.league.slug;
    const teams = e.match.teams.map(x => ({
      code: !x.code || x.code === 'TBD' ? '待定' : x.code, img: x.code === 'TBD' ? '' : https(x.image),
      wins: x.result ? x.result.gameWins : null, win: x.result ? x.result.outcome === 'win' : false,
    }));
    return {
      id: e.match.id, t: new Date(e.startTime).getTime(), state: e.state === 'inProgress' ? 'live' : e.state === 'completed' ? 'post' : 'pre',
      lg, league: LOL_NAME[lg] || e.league.name, stage: e.blockName || '', bo: e.match.strategy ? e.match.strategy.count : 1, teams,
    };
  });
  return { list, older: s.pages && s.pages.older, newer: s.pages && s.pages.newer };
}

// 往前翻到半年前为止（都是打完的比赛，存盘，12 小时才重翻一次）
async function lolOlder(token) {
  const out = [], stop = Date.now() - SPAN;
  for (let i = 0; token && i < 12; i++) {
    const p = await lolPage(token);
    out.push(...p.list);
    if (!p.list.length || p.list[0].t < stop) break;
    token = p.older;
  }
  store.lolOld = out; store.lolOldAt = Date.now(); save();
}

async function lolFetch() {
  const p = await lolPage('');
  lolCur = p.list;
  // 往后翻：一般默认页已经包含全部已排的赛程，有 newer 就再拿几页
  const nw = [];
  for (let token = p.newer, i = 0; token && i < 4; i++) {
    const q = await lolPage(token);
    if (!q.list.length) break;
    nw.push(...q.list);
    if (q.list[q.list.length - 1].t > Date.now() + SPAN) break;
    token = q.newer;
  }
  lolNew = nw;
  lolAt = Date.now();
  if (!lolOldBusy && (!store.lolOld.length || Date.now() - store.lolOldAt > 12 * 3600e3)) {
    lolOldBusy = lolOlder(p.older).catch(() => {}).finally(() => { lolOldBusy = null; });
  }
}

// 观看地址：直播 / 还没开始 → 直播间，结束了 → 回放
function lolLinks(m, src) {
  const [a, b] = m.teams;
  const vs = `${m.league} ${a.code} vs ${b.code}`;
  if (src === 'official') {
    // 官网的单场回放页要 game id 且 LPL 没有官网回放，结束的比赛进联赛页（赛果 + 能看的回放都在那）
    return m.state === 'post' ? `https://lolesports.com/en-US/leagues/${m.lg}` : `https://lolesports.com/live/${m.lg}`;
  }
  if (m.state === 'post') return `https://search.bilibili.com/all?keyword=${encodeURIComponent(`${vs} ${m.stage} ${md(m.t)}`)}`;
  // LPL / 国际赛中文直播都在 B站英雄联盟赛事官方直播间（房间 6）；LCK 没有固定房间，搜直播
  return m.lg === 'lck' ? `https://search.bilibili.com/live?keyword=LCK` : 'https://live.bilibili.com/6';
}

/** 英雄联盟赛程：前后各半年。有比赛在打 1 分钟内拉过就用缓存，否则 10 分钟。busy = 更早的还在后台翻 */
async function lol(src = 'bili') {
  const live = lolCur && lolCur.some(m => m.state === 'live' || (m.state === 'pre' && m.t < Date.now() && m.t > Date.now() - DAY));
  if (!lolCur || Date.now() - lolAt > (live ? 60e3 : 10 * 60e3)) {
    if (!lolBusy) lolBusy = lolFetch().finally(() => { lolBusy = null; });
    try { await lolBusy; } catch (e) { if (!lolCur) throw e; }
  }
  const byId = new Map();
  for (const m of [...store.lolOld, ...lolNew, ...lolCur]) byId.set(m.id, m);   // 后面的（更新的数据）覆盖前面的
  const from = Date.now() - SPAN, to = Date.now() + SPAN;
  return {
    updated: lolAt, busy: !!lolOldBusy,
    list: [...byId.values()].filter(m => m.t >= from && m.t < to).sort((a, b) => a.t - b.t).map(m => ({ ...m, url: lolLinks(m, src) })),
  };
}

/* ---------------- NBA ---------------- */
const NBA_CN = {
  ATL: '老鹰', BOS: '凯尔特人', BKN: '篮网', CHA: '黄蜂', CHI: '公牛', CLE: '骑士', DAL: '独行侠', DEN: '掘金', DET: '活塞',
  GS: '勇士', HOU: '火箭', IND: '步行者', LAC: '快船', LAL: '湖人', MEM: '灰熊', MIA: '热火', MIL: '雄鹿', MIN: '森林狼',
  NO: '鹈鹕', NY: '尼克斯', OKC: '雷霆', ORL: '魔术', PHI: '76人', PHX: '太阳', POR: '开拓者', SAC: '国王', SA: '马刺',
  TOR: '猛龙', UTAH: '爵士', WSH: '奇才',
};
const NBA_TYPE = { preseason: '季前赛', 'regular-season': '常规赛', 'play-in-season': '附加赛', 'post-season': '季后赛' };
// 季后赛的说明（East 1st Round - Game 1 / NBA Finals - Game 3 …）翻成中文，翻不了的原样
const nbaNote = s => String(s || '')
  .replace(/^NBA Finals/i, '总决赛').replace(/^NBA Play-In/i, '附加赛')
  .replace(/\bEast(ern)?\b/g, '东部').replace(/\bWest(ern)?\b/g, '西部')
  .replace(/Conference Finals|Conf\.? Finals|Finals/g, '决赛').replace(/Semifinals/g, '半决赛')
  .replace(/1st Round|First Round/g, '首轮').replace(/9th Place vs 10th Place/, '9 vs 10').replace(/7th Place vs 8th Place/, '7 vs 8').replace(/8th Seed Game/, '8 号种子战')
  .replace(/\s*-\s*Game (\d+)/, ' G$1').replace(/\s*-\s*/g, ' ');

const nbaDays = {};     // 最近几天按日查询：'YYYYMMDD' → { at, list }
const nbaMonthMem = {}; // 没打完的月（当月 / 往后）：'YYYYMM' → { at, list }
let nbaBusy = null;

// ESPN 的日期是美东日期，按 UTC-5 换算
const etDate = t => new Date(t - 5 * 3600e3);
const etKey = t => { const d = etDate(t); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`; };

async function nbaQuery(dates) {
  const j = JSON.parse(await get(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${dates}&limit=1000`, { timeout: 30000 }));
  return (j.events || []).map(e => {
    const c = e.competitions[0], st = e.status.type;
    const side = h => {
      const x = c.competitors.find(y => y.homeAway === h) || {}, tm = x.team || {};
      return { code: tm.abbreviation || '', name: NBA_CN[tm.abbreviation] || tm.shortDisplayName || tm.displayName || '', en: tm.displayName || '',
        img: tm.logo || '', score: x.score != null && st.state !== 'pre' ? +x.score : null, win: !!x.winner };
    };
    const note = (c.notes && c.notes[0] && c.notes[0].headline) || '';
    const slug = (e.season && e.season.slug) || '';
    return {
      id: e.id, t: new Date(e.date).getTime(), state: st.state === 'in' ? 'live' : st.state === 'post' ? 'post' : 'pre',
      detail: st.state === 'in' ? (st.shortDetail || '') : '',
      tag: /post-season|play-in/.test(slug) && note ? nbaNote(note) : NBA_TYPE[slug] || (note ? nbaNote(note) : 'NBA'),
      away: side('away'), home: side('home'),
      espn: ((e.links || []).find(l => /\/game\//.test(l.href)) || {}).href || `https://www.espn.com/nba/game/_/gameId/${e.id}`,
    };
  });
}

function months() {
  const out = [], now = Date.now();
  const a = etDate(now - SPAN), b = etDate(now + SPAN);
  for (let y = a.getUTCFullYear(), m = a.getUTCMonth(); y < b.getUTCFullYear() || (y === b.getUTCFullYear() && m <= b.getUTCMonth()); m === 11 ? (y++, m = 0) : m++) {
    out.push(`${y}${String(m + 1).padStart(2, '0')}`);
  }
  return out;
}

async function nbaRefresh() {
  const now = Date.now(), cur = etKey(now).slice(0, 6);
  // 整月：过去的月存盘（全打完了才存），当月和往后的 6 小时重拉一次；同时最多 3 个请求
  const need = months().filter(k => !store.nbaMonths[k] && !(nbaMonthMem[k] && now - nbaMonthMem[k].at < 6 * 3600e3));
  for (let i = 0; i < need.length; i += 3) {
    await Promise.allSettled(need.slice(i, i + 3).map(async k => {
      const list = await nbaQuery(k);
      if (k < cur && list.every(g => g.state === 'post')) { store.nbaMonths[k] = list; delete nbaMonthMem[k]; save(); }
      else nbaMonthMem[k] = { at: Date.now(), list };
    }));
  }
  for (const k of Object.keys(store.nbaMonths)) if (!months().includes(k)) { delete store.nbaMonths[k]; save(); }
  // 最近几天：比分要新。今天 / 有比赛在打 1 分钟，其它 10 分钟
  const today = etKey(now);
  await Promise.allSettled([-2, -1, 0, 1, 2].map(async i => {
    const k = etKey(now + i * DAY), c = nbaDays[k];
    const live = c && c.list.some(g => g.state === 'live' || (g.state === 'pre' && g.t < now));
    if (c && now - c.at < (live || k === today ? 60e3 : 10 * 60e3)) return;
    nbaDays[k] = { at: Date.now(), list: await nbaQuery(k) };
  }));
}

function nbaLinks(g, src) {
  if (src === 'intl') {
    const date = new Date(g.t).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
    return { game: g.espn, hl: `https://www.youtube.com/results?search_query=${encodeURIComponent(`${g.away.en} vs ${g.home.en} Full Game Highlights ${date}`)}` };
  }
  return {
    game: 'https://sports.qq.com/nba/',
    hl: `https://search.bilibili.com/all?keyword=${encodeURIComponent(`NBA ${g.away.name} vs ${g.home.name} 集锦 ${md(g.t)}`)}`,
  };
}

/** NBA：前后各半年。第一次要拉 13 个月（几十 MB），之后过去的月走存档 */
async function nba(src = 'cn') {
  if (!nbaBusy) nbaBusy = nbaRefresh().finally(() => { nbaBusy = null; });
  await nbaBusy;
  const byId = new Map();
  for (const l of [...Object.values(store.nbaMonths), ...Object.values(nbaMonthMem).map(x => x.list), ...Object.keys(nbaDays).sort().map(k => nbaDays[k].list)]) {
    for (const g of l) byId.set(g.id, g);
  }
  if (!byId.size && !Object.keys(nbaDays).length) throw new Error('取不到 NBA 赛程');
  const now = Date.now(), from = now - SPAN, to = now + SPAN;
  return {
    updated: now,
    list: [...byId.values()].filter(g => g.t >= from && g.t < to).sort((a, b) => a.t - b.t).map(g => ({ ...g, ...nbaLinks(g, src) })),
  };
}

module.exports = { init, lol, nba };
