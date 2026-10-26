// 新闻模块的数据：财经 / 国际 / 国内 / 热点 × 今日 / 昨日 / 前日 / 近一周 / 近一月
//
// 来源（都是免费公开接口，国内直连）：
//   华尔街见闻 7x24 快讯，只拉 score=2（编辑标的「重要」），每条带频道（A股 / 美股 / 外汇 / 商品…）
//   新浪财经 7x24，只拉「焦点」标签（tag_id=9），每条带 国际 / 宏观 / 公司 / 市场 标签
//   百度热搜、今日头条热榜：只有「此刻」的榜单，没有历史 → 每次拉取都记下来，自己攒历史
//
// 「重大」怎么排：两家快讯都只给了「重要/焦点」这一档，一天还有七八十条，撑不起「近一个月重大新闻」。
// 所以自己打分：来源标记 + 两家都报了同一件事（标题字面相似）加分 + 命中「会动市场」的关键词加分；
// 一周 / 一月只取分数最高的那些。
//
// 存档放 userData/news.json，保留 32 天；第一次运行要往回翻一个月（两家合计约 50 次请求），后台慢慢补。

const fs = require('fs');
const path = require('path');
const { get } = require('./data');

const DIRECT = { node: true };          // 国内源直连，不走系统代理
const KEEP_DAYS = 32;
const DAY = 86400e3;

let FILE = null;
let items = [];                         // 快讯存档，按时间倒序
let hot = {};                           // 热榜存档：key → { w, url, src, first, last, days: { 'YYYY-MM-DD': 当天最好名次 } }
let liveHot = [];                       // 最近一次拉到的热榜（「今日」直接显示这个，保持榜单原顺序）
let fetchedAt = 0, hotAt = 0, backfilling = false, refreshing = null;

/* ---------------- 存档读写 ---------------- */
function init(dir) {
  FILE = path.join(dir, 'news.json');
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    items = j.items || []; hot = j.hot || {}; liveHot = j.liveHot || [];
  } catch {}
}
let saveTimer = null;
function save() {
  if (!FILE) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE + '.tmp', JSON.stringify({ items, hot, liveHot }));
      fs.renameSync(FILE + '.tmp', FILE);
    } catch {}
  }, 1000);
}

/* ---------------- 分类 / 打分 ---------------- */
const RE_CN = /中国|我国|国务院|国常会|政治局|中共中央|党中央|发改委|财政部|商务部|工信部|证监会|金融监管总局|人民银行|外交部|国台办|国家统计局|海关总署|A股|沪指|深成指|创业板|科创板|北交所|港股|恒指|人民币|北京|上海|深圳|广州|杭州|香港|台湾|新华社|央视|人民日报|新闻联播|国庆|全国/;
// 国际新闻里常顺带出现「中央」「全国」之类的词；已经判成国际的，要有这些明确指向中国的词才同时算国内
const RE_CN_STRONG = /中国|我国|中方|国务院|国常会|政治局|中共中央|外交部|商务部|发改委|财政部|证监会|人民银行|国台办|A股|沪指|深成指|港股|恒指|人民币/;
const RE_INTL = /美国|美联储|美股|纳指|道指|标普|特朗普|白宫|国会|贝森特|鲍威尔|欧洲|欧盟|欧元区|欧央行|英国|英央行|日本|日央行|日元|韩国|朝鲜|俄罗斯|普京|乌克兰|泽连斯基|以色列|伊朗|沙特|也门|胡塞|中东|加沙|哈马斯|黎巴嫩|叙利亚|土耳其|印度|德国|法国|意大利|加拿大|澳大利亚|澳洲|巴西|越南|英伟达|苹果|微软|谷歌|亚马逊|Meta|特斯拉|马斯克|OpenAI|Anthropic|博通|甲骨文|OPEC|联合国|北约|G7|G20|IMF|世界银行|国际能源署/;
const RE_MKT = /股|指数|涨|跌|利率|降息|加息|美联储|央行|降准|LPR|CPI|PPI|PMI|GDP|非农|就业|失业|通胀|国债|美债|债券|收益率|汇率|美元|人民币|日元|欧元|原油|油价|布伦特|WTI|黄金|金价|白银|铜|大宗|关税|贸易|出口|进口|财政|货币|流动性|IPO|基金|期货|比特币|加密|半导体|芯片|业绩|财报|营收|净利|融资|并购|评级|楼市|房价|消费|零售/;
// 命中越多越「大」：政策、利率、战争、关税、领导人、市场剧烈波动
const RE_BIG = /美联储|议息|利率决议|降息|加息|降准|LPR|非农|CPI|PCE|GDP|关税|制裁|出口管制|战争|开战|停火|空袭|导弹|袭击|政治局|国常会|国务院|证监会|特别国债|OPEC|鲍威尔|特朗普|普京|习近平|熔断|暴跌|暴涨|大涨|大跌|历史新高|创纪录|违约|破产|地震|大选|峰会|协议|谈判|战略石油储备|外汇干预/g;
const MKT_CHANNELS = /a-stock|us-stock|hk-stock|forex|commodity|gold|oil|bond/;

function weigh(it) {
  const text = it.title + ' ' + it.sum;
  const big = new Set(text.match(RE_BIG) || []).size;
  return (it.w0 || 0) + Math.min(big, 3) + (it.dup ? 2 : 0);
}

function classify(it, tags = [], channels = []) {
  const text = it.title + ' ' + it.sum;
  const cats = new Set();
  if (tags.includes('国际') || RE_INTL.test(text)) cats.add('intl');
  if (RE_CN.test(text) && (!cats.has('intl') || RE_CN_STRONG.test(text))) cats.add('cn');
  if (tags.some(t => /宏观|市场|公司/.test(t)) || channels.some(c => MKT_CHANNELS.test(c)) || RE_MKT.test(text)) cats.add('mkt');
  if (!cats.size) cats.add('mkt');   // 两家都是财经快讯，分不出国别的至少归到市场
  return [...cats];
}

// 「【标题】正文」拆开；没有【】的整段当标题，太长就截
function split(text) {
  text = String(text || '').replace(/\s+/g, ' ').trim();
  const m = text.match(/^【([^】]{4,80})】\s*([\s\S]*)$/);
  if (m) return { title: m[1], sum: m[2] };
  return text.length > 60 ? { title: text.slice(0, 58) + '…', sum: text } : { title: text, sum: '' };
}

// 去重：同一件事两家都报了，标题去掉标点后的二字组重合度高就算一条
const norm = s => s.replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '');
const grams = s => { const n = norm(s), g = new Set(); for (let i = 0; i < n.length - 1; i++) g.add(n.slice(i, i + 2)); return g; };
function similar(a, b) {
  const A = a._g || (a._g = grams(a.title)), B = b._g || (b._g = grams(b.title));
  if (!A.size || !B.size) return false;
  let hit = 0; A.forEach(x => B.has(x) && hit++);
  return hit / Math.min(A.size, B.size) >= 0.6;
}

function ingest(list) {
  const known = new Set(items.flatMap(x => x.ids));
  let added = 0;
  for (const it of list) {
    if (known.has(it.ids[0])) continue;
    known.add(it.ids[0]);
    const twin = items.find(x => Math.abs(x.t - it.t) < 3 * 3600e3 && x.src !== it.src && similar(x, it));
    if (twin) {
      twin.ids.push(it.ids[0]); twin.dup = true;
      twin.cats = [...new Set([...twin.cats, ...it.cats])];
      if (!twin.sum && it.sum) twin.sum = it.sum;
      twin.w = weigh(twin);
      continue;
    }
    it.w = weigh(it);
    items.push(it); added++;
  }
  const cut = Date.now() - KEEP_DAYS * DAY;
  items = items.filter(x => x.t >= cut).sort((a, b) => b.t - a.t);
  items.forEach(x => delete x._g);
  return added;
}

/* ---------------- 快讯来源 ---------------- */
async function wscnPage(cursor) {
  const j = JSON.parse(await get(`https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=100&score=2${cursor ? '&cursor=' + cursor : ''}`, DIRECT));
  const list = (j.data.items || []).filter(x => !x.is_calendar && !/^提醒：|日内请重点关注/.test((x.title || '') + (x.content_text || ''))).map(x => {
    const s = x.title ? { title: x.title, sum: x.content_text || '' } : split(x.content_text);
    const it = { ids: ['w' + x.id], t: x.display_time * 1000, title: s.title, sum: s.sum.slice(0, 400), url: x.uri, src: '华尔街见闻', w0: 2 };
    it.cats = classify(it, [], x.channels || []);
    return it;
  });
  return { list, next: j.data.next_cursor };
}

async function sinaPage(page) {
  const j = JSON.parse(await get(`https://zhibo.sina.com.cn/api/zhibo/feed?page=${page}&page_size=100&zhibo_id=152&tag_id=9&dire=f&dpc=1`, DIRECT));
  const list = (j.result.data.feed.list || []).map(x => {
    const s = split(x.rich_text);
    const tags = (x.tag || []).map(t => t.name);
    const it = { ids: ['s' + x.id], t: new Date(x.create_time.replace(' ', 'T') + '+08:00').getTime(), title: s.title, sum: s.sum.slice(0, 400),
      url: x.docurl || 'https://finance.sina.com.cn/7x24/', src: '新浪财经', w0: 1.5 };
    it.cats = classify(it, tags);
    return it;
  });
  return { list };
}

// 一家来源往回翻，翻到 stopT 之前或者撞上已经有的为止
async function crawl(name, stopT, maxPages) {
  const known = new Set(items.filter(x => x.ids.some(id => id[0] === name[0])).flatMap(x => x.ids));
  let cursor = '', added = 0;
  for (let p = 1; p <= maxPages; p++) {
    const r = name === 'wscn' ? await wscnPage(cursor) : await sinaPage(p);
    if (!r.list.length) break;
    const seen = r.list.some(x => known.has(x.ids[0]));
    added += ingest(r.list);
    if (seen || r.list[r.list.length - 1].t < stopT) break;
    cursor = r.next;
  }
  return added;
}

/* ---------------- 热榜 ---------------- */
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

async function baiduHot() {
  const j = JSON.parse(await get('https://top.baidu.com/api/board?platform=wise&tab=realtime', DIRECT));
  const card = (j.data.cards || [])[0] || {};
  const list = (card.content && card.content[0] && card.content[0].content) || card.content || [];
  return list.filter(x => x.word && !x.isTop)
    .map((x, i) => ({ w: x.word, url: `https://www.baidu.com/s?wd=${encodeURIComponent(x.word)}`, src: '百度', rank: i + 1 }));
}
async function toutiaoHot() {
  const j = JSON.parse(await get('https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc', DIRECT));
  return (j.data || []).filter(x => x.Title).map((x, i) => ({
    w: x.Title, url: (String(x.Url || '').match(/^https:\/\/www\.toutiao\.com\/trending\/\d+\//) || [x.Url])[0], src: '头条', rank: i + 1,
    heat: +x.HotValue || 0,
  }));
}

async function refreshHot() {
  const [b, t] = await Promise.allSettled([baiduHot(), toutiaoHot()]);
  const lists = [b, t].filter(r => r.status === 'fulfilled').map(r => r.value);
  if (!lists.length) return;
  // 两个榜交错合并（第 1 名、第 1 名、第 2 名…），同一话题只留一条
  const merged = [], len = Math.max(...lists.map(l => l.length));
  for (let i = 0; i < len; i++) for (const l of lists) {
    const x = l[i];
    if (!x || merged.some(y => similar({ title: y.w }, { title: x.w }))) continue;
    merged.push({ ...x, rank: merged.length + 1 });
  }
  liveHot = merged;
  const now = Date.now(), today = dayKey(now);
  for (const x of merged) {
    const k = norm(x.w);
    const h = hot[k] || (hot[k] = { w: x.w, url: x.url, src: x.src, first: now, days: {} });
    h.last = now;
    h.days[today] = Math.min(h.days[today] || 999, x.rank);
  }
  const cut = now - KEEP_DAYS * DAY;
  for (const k of Object.keys(hot)) if (hot[k].last < cut) delete hot[k];
  hotAt = now;
}

/* ---------------- 刷新 ---------------- */
// 增量：每家从最新往回翻到已有的为止；存档空着就先补够三天（今日 / 昨日 / 前日），一个月的后台再补
async function refresh() {
  const now = Date.now();
  const firstRun = !items.length;
  const stopT = firstRun ? now - 3 * DAY : now - KEEP_DAYS * DAY;
  await Promise.allSettled([crawl('wscn', stopT, firstRun ? 4 : 20), crawl('sina', stopT, firstRun ? 6 : 30), refreshHot()]);
  fetchedAt = now;
  save();
  const oldest = items.length ? items[items.length - 1].t : now;
  if (!backfilling && oldest > now - (KEEP_DAYS - 2) * DAY) backfill();
}

async function backfill() {
  backfilling = true;
  try {
    const stopT = Date.now() - (KEEP_DAYS - 1) * DAY;
    // 从存档里最旧的那条往前接着翻：华尔街见闻用游标（就是秒级时间戳），新浪只能按页号硬翻
    const oldW = items.filter(x => x.ids[0][0] === 'w').map(x => x.t).pop();
    let cursor = oldW ? Math.floor(oldW / 1000) : '';
    for (let p = 0; p < 25; p++) {
      const r = await wscnPage(cursor);
      if (!r.list.length) break;
      ingest(r.list);
      if (r.list[r.list.length - 1].t < stopT) break;
      cursor = r.next;
    }
    save();
    for (let p = 1; p <= 40; p++) {
      const r = await sinaPage(p);
      if (!r.list.length) break;
      ingest(r.list);
      if (r.list[r.list.length - 1].t < stopT) break;
    }
    save();
  } catch {} finally { backfilling = false; }
}

/* ---------------- 对外：按分类 + 时间段取列表 ---------------- */
const RANGES = { today: 0, d1: 1, d2: 2, week: 7, month: 30 };
const TOP = { week: 40, month: 60 };
const PER_DAY = { week: 8, month: 3 };   // 每天最多入选几条，免得一个月的榜被最近两天占满

// 按分数挑，同一天的名额用完就跳过
function pickTop(list, range) {
  const used = {}, out = [];
  for (const x of [...list].sort((a, b) => b.w - a.w || b.t - a.t)) {
    const d = dayKey(x.t);
    if ((used[d] || 0) >= PER_DAY[range]) continue;
    used[d] = (used[d] || 0) + 1;
    out.push(x);
    if (out.length >= TOP[range]) break;
  }
  return out.sort((a, b) => b.t - a.t);
}

function dayStart(offset) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - offset); return d.getTime(); }

function hotView(range) {
  if (range === 'today') return { list: liveHot.map(x => ({ title: x.w, url: x.url, src: x.src, rank: x.rank, heat: x.heat || 0 })) };
  let list;
  if (range === 'd1' || range === 'd2') {
    const k = dayKey(dayStart(RANGES[range]));
    list = Object.values(hot).filter(h => h.days[k]).map(h => ({ h, s: h.days[k] })).sort((a, b) => a.s - b.s)
      .map(({ h, s }) => ({ title: h.w, url: h.url, src: h.src, rank: s }));
  } else {
    // 一周 / 一月：每天上榜按名次给分（第 1 名 50 分，第 50 名 1 分）累加，上榜天数多、名次高的排前面
    const from = dayStart(RANGES[range] - 1);
    list = Object.values(hot).map(h => {
      const days = Object.entries(h.days).filter(([d]) => new Date(d + 'T00:00').getTime() >= from);
      return { h, s: days.reduce((a, [, r]) => a + Math.max(1, 51 - r), 0), n: days.length };
    }).filter(x => x.n).sort((a, b) => b.s - a.s).slice(0, TOP[range])
      .map(({ h, n }, i) => ({ title: h.w, url: h.url, src: h.src, rank: i + 1, days: n }));
  }
  const since = Object.values(hot).reduce((a, h) => Math.min(a, h.first), Date.now());
  const note = !list.length || since > dayStart(range === 'd1' ? 1 : range === 'd2' ? 2 : RANGES[range] - 1)
    ? `热榜没有历史接口，从 ${dayKey(since).slice(5)} 开始自己记录` : '';
  return { list, note };
}

function view(cat, range) {
  if (cat === 'hot') return hotView(range);
  let from, to = Infinity;
  if (range === 'week' || range === 'month') from = dayStart(RANGES[range] - 1);
  else { from = dayStart(RANGES[range]); to = from + DAY; }
  let list = items.filter(x => x.t >= from && x.t < to && (cat === 'all' || x.cats.includes(cat)));
  if (TOP[range]) list = pickTop(list, range);
  const oldest = items.length ? items[items.length - 1].t : Date.now();
  // 不分类（all）时顺带给这段时间的热搜前几名，界面放在列表最上面
  const h = cat === 'all' ? hotView(range) : null;
  return {
    hot: h ? h.list.slice(0, 5) : undefined, hotNote: h ? h.note : undefined,
    list: list.map(x => ({ t: x.t, title: x.title, sum: x.sum, url: x.url, src: x.dup ? '多家报道' : x.src, w: x.w })),
    note: backfilling && oldest > from ? '正在补拉更早的新闻…' : '',
  };
}

/** 取某个分类（all = 不分类，全部放一起）某个时间段的新闻。10 分钟内拉过就直接用存档 */
async function news(cat = 'all', range = 'today') {
  if (Date.now() - fetchedAt > 10 * 60e3) {
    if (!refreshing) refreshing = refresh().finally(() => { refreshing = null; });
    if (!items.length || !fetchedAt) await refreshing;   // 刚启动：等第一次拉完；之后先返回存档，后台刷新
  }
  if (!items.length && !liveHot.length) throw new Error('取不到新闻');
  return { ...view(cat, RANGES[range] == null ? 'today' : range), updated: fetchedAt || null, busy: backfilling || !!refreshing };
}

module.exports = { init, news };
