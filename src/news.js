// 新闻模块的数据：只留跟股票有关的 —— 按话题（美联储 / 财报 / AI / 美国 / 科技 / 宏观 / 行情）× 今日 / 昨日 / 前日 / 近一周 / 近一月
//
// 来源（都是免费公开接口，国内直连）：
//   华尔街见闻 7x24 快讯：全球频道只拉 score=2（编辑标的「重要」），美股频道全拉（大厂财报细节多在 score=1）
//   新浪财经 7x24，只拉「焦点」标签（tag_id=9）
//   华尔街见闻财经日历：议息会议、大厂财报电话会、中期选举、CPI / 非农这些「什么时候」，带预期 / 前值 / 前瞻
//
// 过滤：标题 + 正文一个话题都没命中的不要（体育、娱乐、国内时政就是这么筛掉的），期货 / 金价的盘中跳价也不要。
// 话题在 view 时现算，存档里的老条目改了规则也跟着生效。
//
// 「重大」怎么排：来源标记 + 两家都报了同一件事（标题字面相似）加分 + 命中「会动市场」的关键词加分 + 重点话题加分；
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
let cal = [], calAt = 0;                // 财经日历（前 3 天到后 10 天），半小时拉一次
let fetchedAt = 0, backfilling = false, refreshing = null;

/* ---------------- 存档读写 ---------------- */
function init(dir) {
  FILE = path.join(dir, 'news.json');
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    items = j.items || [];
  } catch {}
}
let saveTimer = null;
function save() {
  if (!FILE) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE + '.tmp', JSON.stringify({ items }));
      fs.renameSync(FILE + '.tmp', FILE);
    } catch {}
  }, 1000);
}

/* ---------------- 分类 / 打分 ---------------- */
// 话题：命中哪个算哪个，可以同时属于几个。顺序就是界面上筛选条的顺序
const BIG_CO = '英伟达|苹果|微软|谷歌|Alphabet|Meta|亚马逊|特斯拉|博通|甲骨文|台积电|AMD|英特尔|奈飞|高通|美光|Palantir|CoreWeave|超微|ARM|阿斯麦|ASML|SK海力士|三星电子|铠侠|阿里|腾讯|百度|小米|拼多多|京东|美团';
const BIG_FIN = '伯克希尔|摩根大通|高盛|摩根士丹利|美国银行|花旗|富国银行';   // 只算财报，不算科技
const TOPICS = [
  ['fed', '美联储', /美联储|FOMC|鲍威尔|沃什|联邦基金利率|点阵图|褐皮书/],
  ['earn', '财报', new RegExp('(?:' + BIG_CO + '|' + BIG_FIN + ').{0,20}(?:财报|季报|季度|财季|营收|收入|净利|利润|每股收益|EPS|业绩|指引|资本支出|电话会)|(?:财报|季报|财季).{0,12}(?:' + BIG_CO + '|' + BIG_FIN + ')|美股.{0,6}财报|财报季')],
  ['ai', 'AI', /(?<![A-Za-z])AI(?![A-Za-z])|AGI|人工智能|大模型|智能体|OpenAI|Anthropic|ChatGPT|Claude|Gemini|GPT|Sora|xAI|Grok|DeepSeek|Kimi|月之暗面|智谱|千问|奥特曼|Altman|黄仁勋|阿莫代|Amodei|扎克伯格|皮查伊|纳德拉|哈萨比斯|苏姿丰|算力|数据中心|GPU|HBM|推理芯片/],
  ['us', '美国', /中期选举|美国.{0,4}(?:选举|大选|选情)|特朗普|白宫|国会|众议院|参议院|共和党|民主党|贝森特|万斯|政府停摆|关税|行政令|美国财长|美国商务部|美国.{0,6}出口管制/],
  ['tech', '科技', new RegExp('芯片|半导体|存储|DRAM|NAND|光刻|晶圆|先进制程|机器人|自动驾驶|Robotaxi|量子计算|卫星|星链|SpaceX|发布会|' + BIG_CO)],
  ['macro', '宏观', /CPI|PCE|PPI|非农|GDP|PMI|ISM|就业|失业|通胀|美债|国债收益率|美元指数|央行|利率决议|降息|加息|降准|LPR|OPEC|国际能源署|IMF|经济衰退|软着陆/],
  ['mkt', '行情', /美股收盘|美股盘前|美股开盘|美股三大|纳指|纳斯达克|标普500|道指|费城半导体|A股收评|A股三大|午评|港股收盘|恒生指数收|恒生科技|全球市场|VIX|恐慌指数/],
];
const TOPIC_KEYS = TOPICS.map(t => t[0]);
const FOCUS = new Set(['fed', 'earn', 'ai', 'us']);   // 重点盯的话题，排序加分；不在这几个话题里的还得分数够 MIN_W 才留
const MIN_W = 2;
// 盘中跳价、指数播报、成交额、逆回购日报这类：天天几十条，看了也没用（收盘 / 收评留着）
const RE_TICK = /现报\d|(?:涨|跌)幅扩大至|^(?:创业板指|沪指|深成指|上证指数|深证成指|恒生科技指数|恒生指数|科创50|北证50|中证\d+|沪深300)(?:涨|跌|盘中|日内|放量|早盘|午盘)|逆回购协议|SOFR|银行存款\d|南向资金|北向资金|连续主力合约日内|期货主力合约|(?:突破|失守|跌破|站上)\d[\d,.]*(?:美元|元|点)|日内(?:涨|跌)幅?达?\d|成交额(?:超|突破)\d|融资余额|净投放|净回笼|^提醒：|日内请重点关注|要闻汇总|要闻速递/;
// 跟股票无关、但正文里常顺带提到「芯片」「AI」之类的：党政宣传、体育、娱乐
const RE_JUNK = /人民日报|新闻联播|党建|从严治党|纪律|巡视|姆巴佩|皇马|足球|球员|NBA|奥运|电影|票房|明星|综艺|演唱会/;
// 没点名大厂的美股财报：「第三季度营收…预估…」这种格式
const RE_EARN = /[一二三四]季度.{0,12}(?:营收|收入|每股收益).{0,40}预估|财报超预期|业绩超预期|业绩指引/;

// 先看标题；标题一个都没命中才看正文
function topics(it) {
  if (RE_TICK.test(it.title) || RE_JUNK.test(it.title)) return [];
  if (RE_EARN.test(it.title + ' ' + it.sum)) {
    const t = TOPICS.filter(([k, , re]) => k !== 'earn' && re.test(it.title)).map(t => t[0]);
    return ['earn', ...t];
  }
  const hit = text => TOPICS.filter(([, , re]) => re.test(text)).map(t => t[0]);
  const t = hit(it.title);
  // 美联储 / 美国这两个在正文里太常被顺带提到，只认标题
  return t.length || !it.sum ? t : hit(it.sum).filter(k => k !== 'fed' && k !== 'us');
}

// 命中越多越「大」：政策、利率、战争、关税、领导人、市场剧烈波动
const RE_BIG = /美联储|议息|FOMC|沃什|中期选举|指引|利率决议|降息|加息|降准|LPR|非农|CPI|PCE|GDP|关税|制裁|出口管制|战争|开战|停火|空袭|导弹|袭击|政治局|国常会|国务院|证监会|特别国债|OPEC|鲍威尔|特朗普|普京|习近平|熔断|暴跌|暴涨|大涨|大跌|历史新高|创纪录|违约|破产|地震|大选|峰会|协议|谈判|战略石油储备|外汇干预/g;
function weigh(it) {
  const text = it.title + ' ' + it.sum;
  const big = new Set(text.match(RE_BIG) || []).size;
  const focus = topics(it).filter(k => FOCUS.has(k)).length;
  return (it.w0 || 0) + Math.min(big, 3) + (it.dup ? 2 : 0) + Math.min(focus, 2) * 0.75;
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
// channel：global-channel 只要 score=2；us-stock-channel 全要（大厂财报的明细多是 score=1），靠话题过滤
async function wscnPage(cursor, channel = 'global-channel') {
  const all = channel !== 'global-channel';
  const j = JSON.parse(await get(`https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=${channel}&limit=100${all ? '' : '&score=2'}${cursor ? '&cursor=' + cursor : ''}`, DIRECT));
  const list = (j.data.items || []).filter(x => !x.is_calendar && !/^提醒：|日内请重点关注|要闻汇总/.test((x.title || '') + (x.content_text || ''))).map(x => {
    const s = x.title ? { title: x.title, sum: x.content_text || '' } : split(x.content_text);
    return { ids: ['w' + x.id], t: x.display_time * 1000, title: s.title, sum: s.sum.slice(0, 400), url: x.uri, src: '华尔街见闻', w0: x.score >= 2 ? 2 : 1 };
  });
  return { list, next: j.data.next_cursor };
}

async function sinaPage(page) {
  const j = JSON.parse(await get(`https://zhibo.sina.com.cn/api/zhibo/feed?page=${page}&page_size=100&zhibo_id=152&tag_id=9&dire=f&dpc=1`, DIRECT));
  const list = (j.result.data.feed.list || []).map(x => {
    const s = split(x.rich_text);
    return { ids: ['s' + x.id], t: new Date(x.create_time.replace(' ', 'T') + '+08:00').getTime(), title: s.title, sum: s.sum.slice(0, 400),
      url: x.docurl || 'https://finance.sina.com.cn/7x24/', src: '新浪财经', w0: 1.5 };
  });
  return { list };
}

// 一家来源往回翻，翻到 stopT 之前或者撞上已经有的为止
// name：wscn = 华尔街见闻全球频道，wus = 华尔街见闻美股频道（同一套 id），sina = 新浪
async function crawl(name, stopT, maxPages) {
  const known = new Set(items.filter(x => x.ids.some(id => id[0] === name[0])).flatMap(x => x.ids));
  const page = { wscn: c => wscnPage(c), wus: c => wscnPage(c, 'us-stock-channel') }[name];
  let cursor = '', added = 0;
  for (let p = 1; p <= maxPages; p++) {
    const r = page ? await page(cursor) : await sinaPage(p);
    if (!r.list.length) break;
    // 美股频道和全球频道共用 id，混着已有的是常态，整页都见过才停
    const seen = name === 'wus' ? r.list.every(x => known.has(x.ids[0])) : r.list.some(x => known.has(x.ids[0]));
    added += ingest(r.list);
    if (seen || r.list[r.list.length - 1].t < stopT) break;
    cursor = r.next;
  }
  return added;
}

/* ---------------- 财经日历 ---------------- */
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// 只要 importance ≥ 3 的；FOMC 的上限 / 下限两条并成一条，写成区间
async function refreshCal() {
  const s = Math.floor(Date.now() / 1000) - 3 * 86400, e = s + 13 * 86400;   // 跨度太大（一个半月）接口会返回空
  const j = JSON.parse(await get(`https://api-one-wscn.awtmt.com/apiv1/finance/macrodatas?start=${s}&end=${e}`, DIRECT));
  const raw = (j.data && j.data.items) || [];
  cal = raw.filter(x => x.importance >= 3 && x.public_date && !/FOMC利率决策\(下限\)/.test(x.title)).map(x => {
    let { title, actual, forecast, previous } = x;
    if (/FOMC利率决策\(上限\)/.test(title)) {
      const lo = raw.find(y => /FOMC利率决策\(下限\)/.test(y.title) && y.public_date === x.public_date);
      title = 'FOMC 利率决议';
      if (lo) { const r = (a, b) => a && b ? `${a}-${b}` : b; actual = r(lo.actual, actual); forecast = r(lo.forecast, forecast); previous = r(lo.previous, previous); }
    }
    // 数据类事件标题里没国家（「央行政策利率」「10月CPI同比」），补上；美国的不补，默认就是看美国
    if (x.country && x.country !== '美国' && !title.includes(x.country) && /利率|CPI|PPI|GDP|PMI|PCE|失业|就业|零售|出口|进口|央行/.test(title)) title = x.country + ' ' + title;
    // 没有具体时刻的事件接口给的是 12:02 或 00:00，界面上不显示时刻
    const d = new Date(x.public_date * 1000), hm = d.getHours() * 100 + d.getMinutes();
    const it = { t: x.public_date * 1000, allDay: hm === 1202 || hm === 0, title, country: x.country, unit: x.unit || '', actual, forecast, previous,
      sum: String(x.foresight || '').trim(), url: x.uri || 'https://wallstreetcn.com/calendar', star: x.importance };
    it.tags = topics({ title: x.country + ' ' + title, sum: '' });
    if (/央行|利率/.test(title) && !it.tags.includes('macro')) it.tags.push('macro');
    return it;
  }).sort((a, b) => a.t - b.t);
  calAt = Date.now();
}

/* ---------------- 刷新 ---------------- */
// 增量：每家从最新往回翻到已有的为止；存档空着就先补够三天（今日 / 昨日 / 前日），一个月的后台再补
async function refresh() {
  const now = Date.now();
  const firstRun = !items.length;
  const stopT = firstRun ? now - 3 * DAY : now - KEEP_DAYS * DAY;
  await Promise.allSettled([crawl('wscn', stopT, firstRun ? 4 : 20), crawl('wus', stopT, firstRun ? 3 : 10), crawl('sina', stopT, firstRun ? 6 : 30),
    now - calAt > 30 * 60e3 ? refreshCal() : null]);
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

// 日程：今日 = 三小时前起往后一周（没公布的 + 刚公布的）；昨日 / 前日 = 当天的（看结果）；一周 / 一月不给
function calView(topic, range) {
  let from, to;
  if (range === 'today') { from = Date.now() - 3 * 3600e3; to = dayStart(-8); }
  else if (range === 'd1' || range === 'd2') { from = dayStart(RANGES[range]); to = from + DAY; }
  else return [];
  return cal.filter(x => x.t >= from && x.t < to && (topic === 'all' || x.tags.includes(topic))).slice(0, 30);
}

function view(topic, range) {
  let from, to = Infinity;
  if (range === 'week' || range === 'month') from = dayStart(RANGES[range] - 1);
  else { from = dayStart(RANGES[range]); to = from + DAY; }
  // 话题和分数都现算：存档里的老条目按新规则走
  let list = items.filter(x => x.t >= from && x.t < to).map(x => ({ x, t: x.t, tags: topics(x), w: weigh(x) }))
    .filter(o => o.tags.length && (o.w >= MIN_W || o.tags.some(k => FOCUS.has(k))) && (topic === 'all' || o.tags.includes(topic)));
  if (TOP[range]) list = pickTop(list, range);
  const oldest = items.length ? items[items.length - 1].t : Date.now();
  return {
    cal: calView(topic, range),
    list: list.map(({ x, tags, w }) => ({ t: x.t, title: x.title, sum: x.sum, url: x.url, src: x.dup ? '多家报道' : x.src, w, tags })),
    note: backfilling && oldest > from ? '正在补拉更早的新闻…' : '',
  };
}

/** 取某个话题（all = 全部）某个时间段的新闻 + 日程。10 分钟内拉过就直接用存档 */
async function news(topic = 'all', range = 'today') {
  if (Date.now() - fetchedAt > 10 * 60e3) {
    if (!refreshing) refreshing = refresh().finally(() => { refreshing = null; });
    if (!items.length || !fetchedAt) await refreshing;   // 刚启动：等第一次拉完；之后先返回存档，后台刷新
  }
  if (!items.length && !cal.length) throw new Error('取不到新闻');
  if (!TOPIC_KEYS.includes(topic)) topic = 'all';
  return { ...view(topic, RANGES[range] == null ? 'today' : range), updated: fetchedAt || null, busy: backfilling || !!refreshing };
}

module.exports = { init, news };
