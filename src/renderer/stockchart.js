/* K 线图（股票模块详情页）：蜡烛 + MA7/25/99、成交量 + MA5/10、十字光标、滚轮缩放、拖动平移。
 * 纯 canvas 手绘，不引第三方库。绿涨红跌。
 *   const ch = createStockChart(el, onMore);   // onMore(最老一根的时间戳) → Promise<{bars, more}>，拖到最左边时自动取更早的历史
 *   ch.set({ bars:[{t,o,h,l,c,v}], line, tf, more }, { dec, prev, session, volUnit }, keepView)
 *   ch.destroy()
 * line=true（分时）画成折线 + 渐变面积，横轴按整个交易日（session 根）铺开，不能缩放平移。
 *   ch.setBig(on)   // 全屏模式：字号、线宽、标签整体放大，配色更亮，K 线下面多一个 MACD 副图
 *   ch.setMarks([{ t, p }])   // 模拟买入线：p 价位一条橙色虚线（从买入那根画到右边）+ 买入那根下面一个 B 标记；换股票 / 周期不清，要显式重设
 *   ch.pick(fn | null)        // 点选模式：在图上单击（不是拖动）一次 → fn({ t: 那根的时间, p: 光标处价格 })，然后自动退出 */
/* exported createStockChart */
function createStockChart(root, onMore) {
  const C = {
    up: '#2ebd85', down: '#f6465d', grid: 'rgba(255,255,255,.07)', axis: 'rgba(255,255,255,.55)',
    cross: 'rgba(255,255,255,.45)', ma: ['#f0b90b', '#eb40b5', '#b385f8'], vma: ['#31c2d9', '#eb40b5'], line: '#5aa9ff',
    dif: '#e8ecf4', dea: '#f0b90b', sim: '#ff9a3c',
  };
  const MA_N = [7, 25, 99], VMA_N = [5, 10];
  // big：全屏模式。Z 里是随模式变的尺寸（字号 / 线宽 / 轴高 / 刻度间距）和轴线配色
  let big = false, Z;
  const setZ = () => {
    Z = big
      ? { fs: 14, axisH: 26, lab: 22, top: 30, tagH: 22, wick: 1.5, ma: 2, vma: 1.6, ln: 2.5, avg: 1.8, yGap: 64, xGap: 140, grid: 'rgba(255,255,255,.1)', axis: 'rgba(255,255,255,.82)' }
      : { fs: 11, axisH: 18, lab: 16, top: 22, tagH: 17, wick: 1, ma: 1.2, vma: 1, ln: 1.5, avg: 1, yGap: 46, xGap: 90, grid: C.grid, axis: C.axis };
    Z.font = `${big ? 600 : 400} ${Z.fs}px "Segoe UI Variable","Segoe UI","Microsoft YaHei UI",sans-serif`;
  };
  setZ();

  root.innerHTML = `<div class="kc-info"></div><div class="kc-wrap"><canvas></canvas>
    <div class="kc-ma"></div><div class="kc-vol"></div><div class="kc-macd"></div><div class="kc-empty"></div></div>`;
  const info = root.querySelector('.kc-info'), wrap = root.querySelector('.kc-wrap'), cv = root.querySelector('canvas');
  const maEl = root.querySelector('.kc-ma'), volEl = root.querySelector('.kc-vol'), macdEl = root.querySelector('.kc-macd'), emptyEl = root.querySelector('.kc-empty');
  const ctx = cv.getContext('2d');

  let bars = [], line = false, tf = '1d', meta = {}, ma = [], vma = [], macd = null;
  let bw = 8, end = 0;            // bw：每根 K 线占的像素宽；end：视窗右边缘对应的 K 线下标（可以是小数，可以超出末尾留空）
  let hover = -1, mouse = null, W = 0, H = 0, L = {};
  let more = false, loadingMore = false, gen = 0;   // more：前面还有历史可取；gen：换了股票 / 周期就 +1，旧的加载结果作废
  const RIGHT_PAD = 4;            // 最新一根右边留几根的空
  let marks = [], pickFn = null;

  const sma = (arr, n, f) => arr.map((_, i) => {
    if (i < n - 1) return null;
    let s = 0; for (let k = i - n + 1; k <= i; k++) s += f(arr[k]);
    return s / n;
  });

  /* ---------- 格式化 ---------- */
  const pad = n => String(n).padStart(2, '0');
  const fmtP = v => v == null || !Number.isFinite(v) ? '--' : v.toLocaleString('en-US', { minimumFractionDigits: meta.dec ?? 2, maximumFractionDigits: meta.dec ?? 2 });
  const fmtV = v => {
    if (!Number.isFinite(v)) return '--';
    const a = Math.abs(v);
    if (a >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (a >= 1e4) return (v / 1e4).toFixed(2) + '万';
    return a >= 100 ? v.toFixed(0) : +v.toFixed(3) + '';
  };
  const fmtM = v => !Number.isFinite(v) ? '--' : v.toFixed(Math.max(meta.dec ?? 2, 2) + 1);
  const intraday = () => ['min', '1m', '30m', '1h'].includes(tf);
  const fmtTime = t => {
    const d = new Date(t);
    if (tf === '1M') return `${d.getFullYear()}/${pad(d.getMonth() + 1)}`;
    if (!intraday()) return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  // 横轴刻度：跨年显示年份，日线显示月/日，分钟线跨天显示月/日、否则 时:分
  const axisLabel = (t, prevT) => {
    const d = new Date(t), p = prevT == null ? null : new Date(prevT);
    if (tf === '1M' || tf === '1w') return p && p.getFullYear() !== d.getFullYear() ? String(d.getFullYear()) : `${d.getFullYear() % 100}/${pad(d.getMonth() + 1)}`;
    if (!intraday()) return p && p.getFullYear() !== d.getFullYear() ? String(d.getFullYear()) : `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
    if (tf !== 'min' && p && p.getDate() !== d.getDate()) return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  /* ---------- 视窗 ---------- */
  const visCount = () => L.pw / bw;
  // 拖动边界：最新一根右边只留 RIGHT_PAD 根空，往左拖不出空白；最老一根贴住左边，往右拖不出空白
  // （数据不够一屏时贴右边）。离最老一根不到 40 根、前面还有历史，就去取更早的一页
  const clampView = () => {
    const n = visCount(), maxEnd = bars.length - 1 + RIGHT_PAD;
    end = Math.max(Math.min(n - 1, maxEnd), Math.min(end, maxEnd));
    if (more && !loadingMore && onMore && !line && end - n < 40) loadMore();
  };
  const calcMa = () => {
    ma = MA_N.map(n => sma(bars, n, b => b.c));
    vma = VMA_N.map(n => sma(bars, n, b => b.v));
    // MACD(12,26,9)：DIF = EMA12 - EMA26，DEA = DIF 的 EMA9，柱 = 2 × (DIF - DEA)
    const ema = (vals, n) => { const k = 2 / (n + 1); let e = null; return vals.map(v => (e = e == null ? v : e + (v - e) * k)); };
    const cl = bars.map(b => b.c), e12 = ema(cl, 12), e26 = ema(cl, 26);
    const dif = cl.map((_, i) => e12[i] - e26[i]), dea = ema(dif, 9);
    macd = { dif, dea, hist: dif.map((v, i) => 2 * (v - dea[i])) };
  };
  // 往前接一页历史：下标整体后移，end 跟着加，画面不跳
  const loadMore = () => {
    loadingMore = true;
    const my = gen;
    Promise.resolve(onMore(bars[0].t)).then(d => {
      if (my !== gen) return;
      const older = (d.bars || []).filter(b => b.t < bars[0].t);
      more = !!d.more && older.length > 0;
      if (!older.length) return;
      bars = older.concat(bars);
      end += older.length;
      if (dragging) dragging.end += older.length;
      if (hover >= 0) hover += older.length;
      calcMa();
      layout(); redraw();
    }).catch(() => { if (my === gen) more = false; })
      .finally(() => { if (my === gen) loadingMore = false; });
  };
  /* 买入时间落在哪一根：币安的 t 是开盘时间（取 t ≤ 买入 的最后一根）；腾讯的 t 是收盘时间 / 日期（取 t ≥ 买入 的第一根），
   * 腾讯日线以上的 t 是当天 0 点，买入时间先归到当天 0 点再比。不在已加载范围里返回 -1 */
  const markIdx = t => {
    if (!bars.length) return -1;
    if (!meta.barEnd) {
      if (t < bars[0].t) return -1;
      let i = bars.length - 1; while (i > 0 && bars[i].t > t) i--;
      return i;
    }
    if (!intraday()) { const d = new Date(t); t = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }
    if (t < bars[0].t - (line ? 60e3 : 0)) return -1;
    const i = bars.findIndex(b => b.t >= t);
    return i < 0 ? bars.length - 1 : i;   // 比最新一根还晚（比如盘中刚买），算在最新一根
  };
  const xOf = i => L.px + L.pw - (end - i + 0.5) * bw;   // K 线中心的 x
  const idxAt = x => Math.round(end - (L.px + L.pw - x) / bw + 0.5);

  function layout() {
    // 用 clientWidth 而不是 getBoundingClientRect：立方体转动中的面会被 3D 变换压扁，量出来的宽度是错的
    W = Math.max(1, wrap.clientWidth); H = Math.max(1, wrap.clientHeight);
    const dpr = devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr;
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = Z.font;
    const axisW = Math.ceil(Math.max(ctx.measureText(fmtP(Math.max(...bars.map(b => b.h), 0)) + '0').width + 14, big ? 64 : 46));
    const gap = 6, plotH = H - Z.axisH;
    // 全屏的 K 线多一块 MACD 副图：主图 60% / 量 20% / MACD 20%
    const withMacd = big && !line && macd;
    const mainH = Math.round(plotH * (withMacd ? 0.6 : line ? 0.76 : 0.74));
    const volB = withMacd ? Math.round(plotH * 0.8) : plotH;
    L = { px: 0, pw: W - axisW, axisW, top: Z.top, mainB: mainH, volT: mainH + gap + Z.lab, volB, axisY: plotH, botB: plotH,
      macdT: withMacd ? volB + gap + Z.lab : 0 };
    if (line) bw = L.pw / Math.max(meta.session || bars.length, bars.length, 2);
    volEl.style.top = mainH + gap + 'px';
    macdEl.style.display = withMacd ? '' : 'none';
    if (withMacd) macdEl.style.top = volB + gap + 'px';
  }

  /* ---------- 绘制 ---------- */
  function niceTicks(lo, hi, n) {
    const span = hi - lo || 1, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const step = [1, 2, 2.5, 5, 10].map(s => s * mag).find(s => s >= step0) || mag * 10;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
    return out;
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    if (!bars.length || L.pw <= 10) return;
    const i0 = Math.max(0, Math.floor(end - visCount())), i1 = Math.min(bars.length - 1, Math.ceil(end));
    if (i1 < i0) return;

    // 价格范围：可见 K 线 + 可见 MA（不让均线被裁掉）
    let lo = Infinity, hi = -Infinity, hiI = i0, loI = i0, vmax = 0;
    for (let i = i0; i <= i1; i++) {
      const b = bars[i];
      if (b.h > hi) { hi = b.h; hiI = i; }
      if (b.l < lo) { lo = b.l; loI = i; }
      if (!line) ma.forEach(m => { if (m[i] != null) { lo = Math.min(lo, m[i]); hi = Math.max(hi, m[i]); } });
      vmax = Math.max(vmax, b.v);
    }
    if (line && meta.prev) { lo = Math.min(lo, meta.prev); hi = Math.max(hi, meta.prev); }
    // 模拟线离可见价格区间不远（一个区间高度内）就把它纳进来；太远的不纳，免得 K 线被压扁，只在价格轴顶 / 底边露个标签
    { const span = hi - lo; marks.forEach(m => { if (m.p >= lo - span && m.p <= hi + span) { lo = Math.min(lo, m.p); hi = Math.max(hi, m.p); } }); }
    // 分时里开盘 / 收盘集合竞价那一分钟的量能是平时的几十倍，按 95 分位 ×3 封顶，超出的柱子顶格
    if (line) {
      const vs = bars.slice(i0, i1 + 1).map(b => b.v).sort((a, b) => a - b);
      vmax = Math.min(vmax, (vs[Math.floor(vs.length * 0.95)] || vmax) * 3) || vmax;
    }
    if (hi === lo) { hi += hi * 0.01 || 1; lo -= lo * 0.01 || 1; }
    const padP = (hi - lo) * 0.08; const pHi = hi + padP, pLo = lo - padP;
    const yP = v => L.top + (pHi - v) / (pHi - pLo) * (L.mainB - L.top);
    const yV = v => L.volB - (vmax ? Math.min(1, v / vmax) : 0) * (L.volB - L.volT);
    L.yInv = y => pHi - (y - L.top) / (L.mainB - L.top) * (pHi - pLo);

    ctx.font = Z.font; ctx.textBaseline = 'middle';
    // 网格 + 右侧价格轴
    ctx.strokeStyle = Z.grid; ctx.lineWidth = 1; ctx.fillStyle = Z.axis; ctx.textAlign = 'left';
    for (const v of niceTicks(pLo, pHi, Math.max(2, Math.floor((L.mainB - L.top) / Z.yGap)))) {
      const y = Math.round(yP(v)) + 0.5;
      if (y < L.top - 4 || y > L.mainB) continue;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(L.pw, y); ctx.stroke();
      ctx.fillText(fmtP(v), L.pw + 6, y);
    }
    // 成交量轴：只标最大值
    ctx.fillText(fmtV(vmax), L.pw + 6, L.volT + Z.fs / 2);
    const sep = y => { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.strokeStyle = big ? 'rgba(255,255,255,.16)' : 'rgba(255,255,255,.1)'; ctx.stroke(); };
    sep(Math.round(L.volT - Z.lab) - 0.5);
    if (L.macdT) sep(Math.round(L.macdT - Z.lab) - 0.5);
    // 竖网格 + 时间轴：大约每 90px（全屏 140px）一个刻度
    ctx.strokeStyle = Z.grid; ctx.textAlign = 'center';
    const every = Math.max(1, Math.round(Z.xGap / bw));
    let prevT = null;
    for (let i = Math.ceil(i0 / every) * every; i <= i1; i += every) {
      const x = Math.round(xOf(i)) + 0.5;
      if (x < 20 || x > L.pw - 20) { prevT = bars[i].t; continue; }
      ctx.beginPath(); ctx.moveTo(x, L.top - 8); ctx.lineTo(x, L.botB); ctx.stroke();
      ctx.fillText(axisLabel(bars[i].t, prevT ?? (bars[i - every] || {}).t), x, L.axisY + Z.axisH / 2);
      prevT = bars[i].t;
    }

    // 成交量柱
    const bodyW = Math.max(1, bw * 0.72);
    for (let i = i0; i <= i1; i++) {
      const b = bars[i], up = line ? (i ? b.c >= bars[i - 1].c : true) : b.c >= b.o;
      ctx.fillStyle = up ? C.up : C.down;
      ctx.globalAlpha = 0.75;
      const y = yV(b.v);
      ctx.fillRect(xOf(i) - bodyW / 2, y, bodyW, L.volB - y);
    }
    ctx.globalAlpha = 1;
    if (!line) vma.forEach((m, k) => path(m, i0, i1, yV, C.vma[k], Z.vma));

    // MACD 副图（只在全屏的 K 线里）：零轴 + 柱（缩短的柱子画淡一点）+ DIF / DEA
    if (L.macdT) {
      let mx = 0;
      for (let i = i0; i <= i1; i++) mx = Math.max(mx, Math.abs(macd.dif[i]), Math.abs(macd.dea[i]), Math.abs(macd.hist[i]));
      mx = mx * 1.1 || 1;
      const mid = (L.macdT + L.botB) / 2, half = (L.botB - L.macdT) / 2;
      const yM = v => mid - v / mx * half;
      ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.beginPath(); ctx.moveTo(0, Math.round(mid) + 0.5); ctx.lineTo(L.pw, Math.round(mid) + 0.5); ctx.stroke();
      const hw = Math.max(1, bw * 0.5);
      for (let i = i0; i <= i1; i++) {
        const v = macd.hist[i], y = yM(v);
        ctx.fillStyle = v >= 0 ? C.up : C.down; ctx.globalAlpha = i && Math.abs(v) < Math.abs(macd.hist[i - 1]) ? 0.45 : 0.9;
        ctx.fillRect(xOf(i) - hw / 2, Math.min(y, mid), hw, Math.max(1, Math.abs(y - mid)));
      }
      ctx.globalAlpha = 1;
      path(macd.dif, i0, i1, yM, C.dif, Z.vma);
      path(macd.dea, i0, i1, yM, C.dea, Z.vma);
      ctx.fillStyle = Z.axis; ctx.textAlign = 'left';
      ctx.fillText(fmtM(mx / 1.1), L.pw + 6, L.macdT + Z.fs / 2);
      ctx.fillText('0', L.pw + 6, mid);
    }

    ctx.save();
    ctx.beginPath(); ctx.rect(0, L.top - 10, L.pw, L.mainB - L.top + 10); ctx.clip();
    if (line) {
      // 分时：昨收虚线 + 价格折线 + 渐变面积
      if (meta.prev) {
        const y = Math.round(yP(meta.prev)) + 0.5;
        ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(255,255,255,.35)';
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(L.pw, y); ctx.stroke(); ctx.setLineDash([]);
      }
      const g = ctx.createLinearGradient(0, L.top, 0, L.mainB);
      g.addColorStop(0, 'rgba(90,169,255,.35)'); g.addColorStop(1, 'rgba(90,169,255,0)');
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) ctx[i === i0 ? 'moveTo' : 'lineTo'](xOf(i), yP(bars[i].c));
      ctx.lineTo(xOf(i1), L.mainB); ctx.lineTo(xOf(i0), L.mainB); ctx.closePath();
      ctx.fillStyle = g; ctx.fill();
      path(bars.map(b => b.c), i0, i1, yP, C.line, Z.ln);
      // 均价线
      if (ma[0]) path(ma[0], i0, i1, yP, C.ma[0], Z.avg);
    } else {
      for (let i = i0; i <= i1; i++) {
        const b = bars[i], x = xOf(i), up = b.c >= b.o;
        ctx.strokeStyle = ctx.fillStyle = up ? C.up : C.down;
        const xx = Math.round(x) + 0.5;
        ctx.lineWidth = Z.wick;
        ctx.beginPath(); ctx.moveTo(xx, yP(b.h)); ctx.lineTo(xx, yP(b.l)); ctx.stroke();
        const y1 = yP(Math.max(b.o, b.c)), y2 = yP(Math.min(b.o, b.c));
        ctx.fillRect(x - bodyW / 2, y1, bodyW, Math.max(1, y2 - y1));
      }
      ctx.lineWidth = 1;
      ma.forEach((m, k) => path(m, i0, i1, yP, C.ma[k], Z.ma));
      // 可见范围内的最高 / 最低价标注
      ctx.fillStyle = big ? '#fff' : 'rgba(255,255,255,.75)'; ctx.strokeStyle = 'rgba(255,255,255,.55)';
      [[hiI, bars[hiI].h, -1], [loI, bars[loI].l, 1]].forEach(([i, v, dir]) => {
        const x = xOf(i), y = yP(v) + dir * 2, left = x > L.pw * 0.6, t = fmtP(v);
        ctx.textAlign = left ? 'right' : 'left';
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (left ? -16 : 16), y); ctx.stroke();
        ctx.fillText(t, x + (left ? -19 : 19), y);
      });
    }
    // 模拟线：买入那根往右一条虚线 + 那根下面一个 B
    marks.forEach(m => {
      const i = markIdx(m.t), y = Math.round(yP(m.p)) + 0.5;
      const x0 = i >= 0 ? Math.max(0, xOf(i)) : 0;
      ctx.setLineDash([6, 4]); ctx.strokeStyle = C.sim; ctx.lineWidth = big ? 1.6 : 1.2;
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(L.pw, y); ctx.stroke();
      ctx.setLineDash([]); ctx.lineWidth = 1;
      if (i < i0 || i > i1) return;
      const x = xOf(i), b = bars[i], s = big ? 7 : 5;
      const yb = line ? yP(b.c) : Math.min(L.mainB - s * 2 - 2, yP(b.l) + 4);
      ctx.fillStyle = C.sim;
      if (line) { ctx.beginPath(); ctx.arc(x, yb, s * 0.8, 0, Math.PI * 2); ctx.fill(); return; }
      ctx.beginPath(); ctx.moveTo(x, yb); ctx.lineTo(x - s, yb + s * 1.6); ctx.lineTo(x + s, yb + s * 1.6); ctx.closePath(); ctx.fill();
      ctx.font = `700 ${big ? 12 : 9}px "Segoe UI",sans-serif`; ctx.textAlign = 'center'; ctx.fillStyle = '#fff';
      ctx.fillText('B', x, yb + s * 2.6); ctx.font = Z.font;
    });
    ctx.restore();
    marks.forEach(m => {
      const y = yP(m.p), off = y < L.top - 6 ? ' ↑' : y > L.mainB ? ' ↓' : '';
      tag(fmtP(m.p) + off, Math.min(Math.max(y, L.top), L.mainB - Z.tagH / 2), C.sim, '#1a1206');
    });

    // 最新价：虚线 + 右侧价格标签（相对上一根 / 昨收涨就绿）
    const last = bars[bars.length - 1], ref = line ? meta.prev : (bars[bars.length - 2] || last).c;
    const upLast = last.c >= (ref || last.o);
    let yl = yP(last.c);
    if (yl >= L.top - 10 && yl <= L.mainB) {
      ctx.setLineDash([2, 3]); ctx.strokeStyle = upLast ? C.up : C.down; ctx.globalAlpha = 0.7;
      ctx.beginPath(); ctx.moveTo(Math.max(0, xOf(bars.length - 1)), Math.round(yl) + 0.5); ctx.lineTo(L.pw, Math.round(yl) + 0.5); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
      tag(fmtP(last.c), yl, upLast ? C.up : C.down, '#fff');
    }

    // 十字光标
    if (mouse && hover >= 0) {
      const x = Math.round(xOf(hover)) + 0.5, y = Math.round(mouse.y) + 0.5;
      ctx.setLineDash([3, 3]); ctx.strokeStyle = C.cross;
      ctx.beginPath(); ctx.moveTo(x, L.top - 8); ctx.lineTo(x, L.botB); ctx.stroke();
      if (mouse.y <= L.botB) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(L.pw, y); ctx.stroke(); }
      ctx.setLineDash([]);
      if (mouse.y >= L.top && mouse.y <= L.mainB) tag(fmtP(L.yInv(mouse.y)), mouse.y, 'rgba(70,76,92,.95)', '#fff');
      else if (mouse.y >= L.volT && mouse.y <= L.volB) tag(fmtV((L.volB - mouse.y) / (L.volB - L.volT) * vmax), mouse.y, 'rgba(70,76,92,.95)', '#fff');
      const t = fmtTime(bars[hover].t);
      ctx.font = Z.font; const tw = ctx.measureText(t).width + 12;
      const tx = Math.min(Math.max(x - tw / 2, 0), L.pw - tw);
      ctx.fillStyle = 'rgba(70,76,92,.95)'; roundRect(tx, L.axisY + 1, tw, Z.axisH - 2, 3); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.fillText(t, tx + tw / 2, L.axisY + Z.axisH / 2);
    }
  }

  function path(vals, i0, i1, yf, color, w) {
    ctx.strokeStyle = color; ctx.lineWidth = w; ctx.beginPath();
    let on = false;
    for (let i = i0; i <= i1; i++) {
      if (vals[i] == null) { on = false; continue; }
      ctx[on ? 'lineTo' : 'moveTo'](xOf(i), yf(vals[i])); on = true;
    }
    ctx.stroke(); ctx.lineWidth = 1;
  }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function tag(text, y, bg, fg) {
    ctx.font = Z.font;
    const h = Z.tagH, x = L.pw + 2, w = L.axisW - 4;
    y = Math.min(Math.max(y, L.top - 6), L.axisY - h / 2);
    ctx.fillStyle = bg; roundRect(x, y - h / 2, w, h, 3); ctx.fill();
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.fillText(text, x + w / 2, y);
  }

  /* ---------- 文字信息（DOM）：开高低收 / MA / Vol，跟着光标所在那根 ---------- */
  function drawInfo() {
    if (!bars.length) { info.innerHTML = ''; maEl.innerHTML = ''; volEl.innerHTML = ''; return; }
    const i = hover >= 0 ? hover : bars.length - 1, b = bars[i];
    const pc = line ? meta.prev : (bars[i - 1] || b).c;
    const chg = pc ? (b.c - pc) / pc * 100 : 0, amp = pc ? (b.h - b.l) / pc * 100 : 0;
    const cls = (line ? b.c >= (meta.prev || b.c) : b.c >= b.o) ? 'up' : 'down';
    const v = (k, x) => `<span>${k}</span><b class="${cls}">${x}</b>`;
    info.innerHTML = line
      ? `<em>${fmtTime(b.t)}</em>${v('价', fmtP(b.c))}${v('涨跌幅', (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%')}${ma[0] && ma[0][i] != null ? `<span>均价</span><b class="ma0">${fmtP(ma[0][i])}</b>` : ''}`
      : `<em>${fmtTime(b.t)}</em>${v('开', fmtP(b.o))}${v('高', fmtP(b.h))}${v('低', fmtP(b.l))}${v('收', fmtP(b.c))}${v('涨跌幅', (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%')}${v('振幅', amp.toFixed(2) + '%')}`;
    maEl.innerHTML = line ? '' : MA_N.map((n, k) => `<span class="ma${k}">MA(${n}) ${fmtP(ma[k][i])}</span>`).join('');
    volEl.innerHTML = `<span>Vol${meta.volUnit ? `(${meta.volUnit})` : ''} ${fmtV(b.v)}</span>` +
      (line ? '' : VMA_N.map((n, k) => `<span class="vma${k}">${fmtV(vma[k][i])}</span>`).join(''));
    macdEl.innerHTML = macd && !line ? `<span>MACD(12,26,9)</span><span class="dif">DIF ${fmtM(macd.dif[i])}</span>` +
      `<span class="dea">DEA ${fmtM(macd.dea[i])}</span><span class="${macd.hist[i] >= 0 ? 'up' : 'down'}">MACD ${fmtM(macd.hist[i])}</span>` : '';
  }

  const redraw = () => { draw(); drawInfo(); };

  /* ---------- 交互 ---------- */
  let dragging = null;
  const onMove = e => {
    const r = cv.getBoundingClientRect();
    mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
    if (dragging) {
      if (line) return;
      end = dragging.end + (dragging.x - e.clientX) / bw;
      clampView();
    }
    hover = mouse.x <= L.pw && bars.length ? Math.min(bars.length - 1, Math.max(0, idxAt(mouse.x))) : -1;
    redraw();
  };
  cv.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerleave', () => { if (!dragging) { mouse = null; hover = -1; redraw(); } });
  cv.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    dragging = { x: e.clientX, y: e.clientY, end };
    cv.setPointerCapture(e.pointerId);
    cv.classList.add('grab');
  });
  const stopDrag = () => { dragging = null; cv.classList.remove('grab'); };
  cv.addEventListener('pointerup', e => {
    // 点选模式：没怎么动就算单击，取光标那根的时间和光标处的价格
    const d = dragging;
    if (d && pickFn && Math.abs(e.clientX - d.x) < 5 && Math.abs(e.clientY - d.y) < 5 && hover >= 0 && mouse && mouse.y >= L.top && mouse.y <= L.mainB) {
      end = d.end;
      const fn = pickFn; pickFn = null; cv.classList.remove('pick');
      fn({ t: bars[hover].t, p: L.yInv(mouse.y) });
    }
    stopDrag();
  });
  cv.addEventListener('pointercancel', stopDrag);
  cv.addEventListener('dblclick', () => { if (!line) { end = bars.length - 1 + RIGHT_PAD; bw = 8; clampView(); redraw(); } });
  // 滚轮缩放，以光标所在的那根为中心
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    if (line || !bars.length) return;
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left;
    const at = end - (L.pw - x) / bw;
    bw = Math.min(40, Math.max(2, bw * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    end = at + (L.pw - x) / bw;
    clampView();
    if (mouse) hover = Math.min(bars.length - 1, Math.max(0, idxAt(mouse.x)));
    redraw();
  }, { passive: false });

  const ro = new ResizeObserver(() => { if (!bars.length) return; const keep = bars.length - 1 - end; layout(); end = bars.length - 1 - keep; if (line) end = Math.max(meta.session || 0, bars.length) - 1; clampView(); redraw(); });
  ro.observe(wrap);

  return {
    /** keepView：同一只、同一周期的定时刷新，保留用户缩放 / 平移的位置 */
    set(data, m, keepView) {
      const fromRight = bars.length - 1 - end;
      const old = bars, oldMore = more;
      bars = data.bars || []; line = !!data.line; tf = data.tf; meta = m || {};
      if (keepView && !line && old.length && bars.length) {
        // 定时刷新只拿回最新一页：已经翻出来的更早历史接在前面留着
        const older = old.filter(b => b.t < bars[0].t);
        bars = older.concat(bars);
        more = older.length ? oldMore : !!data.more;
      } else {
        gen++; loadingMore = false; more = !!data.more;
      }
      emptyEl.textContent = bars.length ? '' : (meta.empty || '暂无数据');
      if (line) {
        // 分时的均价线：成交额 / 成交量 拿不到，用价格的累计平均近似
        let s = 0; ma = [bars.map((b, i) => (s += b.c) / (i + 1))]; vma = []; macd = null;
      } else calcMa();
      if (!keepView || line) bw = 8;
      layout();
      end = line ? Math.max(meta.session || 0, bars.length) - 1 : keepView ? bars.length - 1 - fromRight : bars.length - 1 + RIGHT_PAD;
      if (!line) clampView();
      if (hover >= bars.length) hover = -1;
      redraw();
    },
    clear(msg) { gen++; more = false; bars = []; emptyEl.textContent = msg || ''; ctx.clearRect(0, 0, W, H); drawInfo(); },
    setBig(on) {
      if (big === !!on) return;
      big = !!on; setZ();
      if (!bars.length) return;
      const keep = bars.length - 1 - end;
      if (!line) bw = Math.min(40, Math.max(2, bw * (big ? 1.4 : 1 / 1.4)));   // 全屏的 K 线也跟着变粗
      layout(); end = line ? Math.max(meta.session || 0, bars.length) - 1 : bars.length - 1 - keep;
      if (!line) clampView();
      redraw();
    },
    setMarks(list) { marks = (list || []).filter(m => Number.isFinite(m.p)); if (bars.length) redraw(); },
    pick(fn) { pickFn = fn || null; cv.classList.toggle('pick', !!pickFn); },
    destroy() { ro.disconnect(); },
  };
}
