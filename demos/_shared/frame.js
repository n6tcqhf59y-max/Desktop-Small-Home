/* 天气效果对比用的公共框架。每个方案页面只需要：
 *   <link rel="stylesheet" href="../_shared/frame.css">
 *   <script src="../_shared/frame.js"></script>
 *   然后定义 window.DEMO = { name: '方案名', mount(el, kind, size) {...} }
 *   （mount 可以是 async；el 是 420x560 的面板效果层，kind ∈ sunny/cloudy/rain/snow）
 * 框架负责：壁纸背景、4 个面板（晴/多云/雨/雪）、面板上统一的文字内容（看可读性用）。 */
(function () {
  const KINDS = [
    { kind: 'sunny',  label: '晴',   temp: 31, icon: '☀️' },
    { kind: 'cloudy', label: '多云', temp: 24, icon: '☁️' },
    { kind: 'rain',   label: '中雨', temp: 19, icon: '🌧️' },
    { kind: 'snow',   label: '小雪', temp: -3, icon: '🌨️' },
  ];
  const rows = [['今天', 26, '晴'], ['明天', 24, '多云'], ['周二', 21, '小雨'], ['周三', 22, '阴'], ['周四', 25, '晴'], ['周五', 27, '晴']];

  function start() {
    const demo = window.DEMO;
    document.body.insertAdjacentHTML('afterbegin',
      `<div class="demo-title">${demo ? demo.name : '（没有定义 window.DEMO）'}</div><div class="panels"></div>`);
    const wrap = document.querySelector('.panels');
    // 方案可以用 DEMO.kinds 自定义面板列表（超过 4 个时每行 5 个自动换行，页面尺寸跟着变）
    const kinds = (demo && demo.kinds) || KINDS;
    if (kinds.length > 4) {
      const cols = 5, rowsN = Math.ceil(kinds.length / cols);
      const W = 20 + cols * 435 + 5, H = 28 + rowsN * 575 + 10;
      document.documentElement.style.cssText = document.body.style.cssText = `width:${W}px;height:${H}px`;
      wrap.style.cssText = `flex-wrap:wrap;width:${cols * 435}px`;
    }
    kinds.forEach((k, i) => {
      const p = document.createElement('div');
      p.className = 'panel';
      p.innerHTML = `<div class="fx"></div>
        <div class="content">
          <div class="top"><div><div class="city">深圳 ›</div><div class="range">今天 ${k.temp - 5}° ~ ${k.temp + 2}°</div>
            <div class="cond">${k.icon} ${k.label} · 体感 ${k.temp + 1}° · 湿度 62%</div></div><div class="temp">${k.temp}°</div></div>
          <div class="head"><span>未来 30 天 · 日均气温</span><span>滚轮查看更多</span></div>
          ${rows.map(r => `<div class="row"><b>${r[0]}</b><span>${r[2]}</span><i style="width:${(r[1] - 18) * 9}%"></i><em>${r[1]}°</em></div>`).join('')}
        </div>
        <div class="tag">${k.label}</div>`;
      wrap.appendChild(p);
      if (demo) {
        try { Promise.resolve(demo.mount(p.querySelector('.fx'), k.kind, { w: 420, h: 560 })).catch(e => console.error('mount', k.kind, e.stack || e)); }
        catch (e) { console.error('mount', k.kind, e.stack || e); }
      }
    });
  }
  window.addEventListener('error', e => console.error('page error', e.message, e.filename, e.lineno));
  // 等 window.DEMO 定义好再启动（方案页通常用 type=module 脚本定义，执行得比普通脚本晚），最多等 5 秒
  const t0 = Date.now();
  (function wait() { if (window.DEMO || Date.now() - t0 > 5000) start(); else setTimeout(wait, 30); })();
})();
