// 天气模块的声音：展开 / 合上预警时的「切纸滑开」音效 + 跟着实况天气走的白噪音。
// 白噪音优先播桌面「天气白噪音\<天气>\」里的真实录音（主进程 wxsound:* 读文件）；
// 那个天气的文件夹空了才退回 WebAudio 现场合成：噪声过滤波器做雨、风，振荡器扫频做鸟叫、蟋蟀，褐噪声长包络做雷。
//   WxSound.split(open)      展开(true) / 合上(false) 的音效
//   WxSound.ambient(kind, file)  播放某种天气的白噪音（kind 同 glassfx：sunny/night/partly/cloudy/fog/drizzle/rain/thunder/snow），
//                                file = 该天气文件夹里的文件名，省略 = 合成；kind 为 null = 停
//   WxSound.volume(v)        白噪音音量 0~1
const WxSound = (() => {
  let ctx = null, sfxBus = null, ambBus = null, vol = 0.5;   // 用到声音时才建 AudioContext
  const ac = () => {
    if (!ctx) {
      ctx = new AudioContext();
      sfxBus = ctx.createGain(); sfxBus.gain.value = 0.55; sfxBus.connect(ctx.destination);
      ambBus = ctx.createGain(); ambBus.gain.value = vol; ambBus.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  /* ---------- 噪声缓冲（各 4 秒，循环播放） ---------- */
  const bufs = {};
  const noiseBuf = type => {
    if (bufs[type]) return bufs[type];
    const n = ctx.sampleRate * 4, b = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
      for (let i = 0; i < n; i++) {
        const w = Math.random() * 2 - 1;
        if (type === 'white') d[i] = w;
        else if (type === 'pink') {   // Paul Kellet 粉噪声
          b0 = .99886 * b0 + w * .0555179; b1 = .99332 * b1 + w * .0750759; b2 = .969 * b2 + w * .153852;
          b3 = .8665 * b3 + w * .3104856; b4 = .55 * b4 + w * .5329522; b5 = -.7616 * b5 - w * .016898;
          d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * .5362) * .11; b6 = w * .115926;
        } else {                       // 褐噪声：白噪声积分
          last = (last + .02 * w) / 1.02; d[i] = last * 3.5;
        }
      }
    }
    return (bufs[type] = b);
  };
  const src = (type, loop = true) => { const s = ctx.createBufferSource(); s.buffer = noiseBuf(type); s.loop = loop; return s; };
  const filt = (type, f, q = 0.7) => { const x = ctx.createBiquadFilter(); x.type = type; x.frequency.value = f; x.Q.value = q; return x; };
  const gain = v => { const g = ctx.createGain(); g.gain.value = v; return g; };
  const chain = (...n) => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; };

  /* ---------- 展开 / 合上音效 ---------- */
  function split(open) {
    try { ac(); } catch { return; }
    const t = ctx.currentTime + 0.01;
    // 1) 切口「嘶啦」一下：白噪声乘上随机颗粒包络（纸纤维一根根断开的感觉），带通从高往低扫
    const len = open ? 0.26 : 0.16, n = Math.floor(ctx.sampleRate * len);
    const tb = ctx.createBuffer(1, n, ctx.sampleRate), d = tb.getChannelData(0);
    let grain = 0;
    for (let i = 0; i < n; i++) {
      if (Math.random() < 0.004) grain = 0.5 + Math.random() * 0.5;
      grain *= 0.9993;
      d[i] = (Math.random() * 2 - 1) * (0.25 + grain) * Math.min(1, i / 300) * (1 - i / n);
    }
    const tear = ctx.createBufferSource(); tear.buffer = tb;
    const bp = filt('bandpass', open ? 3200 : 2000, 1.1);
    bp.frequency.setValueAtTime(open ? 3600 : 1600, t);
    bp.frequency.exponentialRampToValueAtTime(open ? 1100 : 2600, t + len);
    chain(tear, bp, gain(open ? 0.9 : 0.5), sfxBus);
    tear.start(t);
    // 2) 下半张纸滑动的「呼」：粉噪声低通扫频 + 起落包络
    const sl = src('pink', false), lp = filt('lowpass', 500, 0.9), g = gain(0);
    lp.frequency.setValueAtTime(open ? 450 : 1600, t);
    lp.frequency.exponentialRampToValueAtTime(open ? 1800 : 380, t + 0.5);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(open ? 0.55 : 0.4, t + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
    chain(sl, lp, g, sfxBus);
    sl.start(t, Math.random() * 3); sl.stop(t + 0.65);
    // 3) 滑到位的轻微一顿：低频正弦快速下滑衰减
    const o = ctx.createOscillator(), og = gain(0), te = t + (open ? 0.5 : 0.42);
    o.frequency.setValueAtTime(open ? 120 : 160, te);
    o.frequency.exponentialRampToValueAtTime(48, te + 0.14);
    og.gain.setValueAtTime(0, te);
    og.gain.linearRampToValueAtTime(open ? 0.45 : 0.3, te + 0.008);
    og.gain.exponentialRampToValueAtTime(0.001, te + 0.18);
    chain(o, og, sfxBus);
    o.start(te); o.stop(te + 0.2);
  }

  /* ---------- 白噪音场景 ----------
   * 每个场景 = 一个 out 增益（淡入淡出用）+ 若干循环噪声 + 一个随机事件调度器（雨滴、雷、鸟、蟋蟀） */
  function scene(kind) {
    const out = gain(0); out.connect(ambBus);
    const nodes = [], timers = [];
    const loopNoise = (type, fx, v) => {   // fx: 滤波器链
      const s = src(type); const g = gain(v);
      chain(s, ...fx, g, out); s.start(0, Math.random() * 4); nodes.push(s); return g;
    };
    const lfo = (param, rate, depth) => {   // 慢速摆动：风一阵一阵
      const o = ctx.createOscillator(), g = gain(depth); o.frequency.value = rate;
      o.connect(g); g.connect(param); o.start(); nodes.push(o);
    };
    // 随机事件：每 tick 看一眼，按平均间隔泊松触发
    const every = (avgSec, fn) => {
      const tick = 0.1;
      timers.push(setInterval(() => { if (Math.random() < tick / avgSec) fn(ctx.currentTime + Math.random() * tick); }, tick * 1000));
    };
    const pan = (node, p) => { const pn = ctx.createStereoPanner(); pn.pan.value = p; node.connect(pn); pn.connect(out); };

    // 雨滴：短促的带通噪声「嗒」，音高随机
    const drop = (t, v) => {
      const s = src('white', false), bp = filt('bandpass', 1500 + Math.random() * 4500, 4 + Math.random() * 6), g = gain(0);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(v, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0005, t + 0.03 + Math.random() * 0.04);
      chain(s, bp, g); pan(g, Math.random() * 1.6 - 0.8);
      s.start(t, Math.random() * 3); s.stop(t + 0.1);
    };
    // 雷：先一声高频炸裂，再一段长长的低频滚动
    const thunder = t => {
      const near = Math.random() < 0.35, dur = 3 + Math.random() * 4;
      if (near) {
        const c = src('white', false), hp = filt('highpass', 900), cg = gain(0);
        cg.gain.setValueAtTime(0, t); cg.gain.linearRampToValueAtTime(0.5, t + 0.01); cg.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
        chain(c, hp, cg, out); c.start(t, Math.random() * 3); c.stop(t + 0.4);
      }
      const r = src('brown', false), lp = filt('lowpass', near ? 220 : 130, 0.8), rg = gain(0), t1 = t + (near ? 0.05 : 0.3);
      rg.gain.setValueAtTime(0, t1);
      rg.gain.linearRampToValueAtTime(near ? 1.0 : 0.7, t1 + 0.25 + Math.random() * 0.4);
      // 滚雷：中途再鼓起来一两次
      for (let k = 1; k <= 2; k++) rg.gain.linearRampToValueAtTime((near ? 1.1 : 0.7) * (0.5 + Math.random() * 0.5), t1 + dur * k / 3);
      rg.gain.exponentialRampToValueAtTime(0.001, t1 + dur);
      chain(r, lp, rg); pan(rg, Math.random() * 1.2 - 0.6);
      r.start(t1, Math.random() * 2); r.stop(t1 + dur + 0.1);
    };
    // 鸟叫：2~6 声上扬的短哨音
    const bird = t => {
      const base = 2200 + Math.random() * 2000, n = 2 + Math.floor(Math.random() * 5), p = Math.random() * 1.4 - 0.7;
      const gap = 0.09 + Math.random() * 0.08;
      for (let k = 0; k < n; k++) {
        const o = ctx.createOscillator(), g = gain(0), s = t + k * gap, len = 0.05 + Math.random() * 0.05;
        o.frequency.setValueAtTime(base * (0.9 + Math.random() * 0.15), s);
        o.frequency.exponentialRampToValueAtTime(base * (1.25 + Math.random() * 0.4), s + len);
        g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(0.1, s + 0.01); g.gain.exponentialRampToValueAtTime(0.0005, s + len);
        o.connect(g); pan(g, p); o.start(s); o.stop(s + len + 0.02);
      }
    };
    // 蟋蟀：4.3~4.8kHz 正弦，被 3~4 个快速脉冲调制成一串「唧唧唧」
    const cricket = (t, f, p) => {
      const o = ctx.createOscillator(), g = gain(0); o.frequency.value = f;
      const pulses = 3 + Math.floor(Math.random() * 2);
      for (let k = 0; k < pulses; k++) {
        const s = t + k * 0.045;
        g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(0.06, s + 0.006); g.gain.linearRampToValueAtTime(0, s + 0.03);
      }
      o.connect(g); pan(g, p); o.start(t); o.stop(t + pulses * 0.045 + 0.05);
    };
    // 风：褐噪声 → 带通，中心频率和音量都慢慢摆
    const wind = (v, f = 500) => {
      const bp = filt('bandpass', f, 0.6), g = loopNoise('brown', [bp], v);
      lfo(bp.frequency, 0.05 + Math.random() * 0.05, f * 0.45);
      lfo(g.gain, 0.08 + Math.random() * 0.05, v * 0.45);
    };

    switch (kind) {
      case 'rain':
        loopNoise('pink', [filt('highpass', 350), filt('lowpass', 7000)], 0.42);
        loopNoise('brown', [filt('lowpass', 400)], 0.35);
        every(0.07, t => drop(t, 0.05 + Math.random() * 0.07));
        break;
      case 'thunder':
        loopNoise('pink', [filt('highpass', 300), filt('lowpass', 6500)], 0.42);
        loopNoise('brown', [filt('lowpass', 350)], 0.45);
        every(0.06, t => drop(t, 0.05 + Math.random() * 0.07));
        every(14, thunder);
        timers.push(setTimeout(() => thunder(ctx.currentTime + 0.1), 1500));   // 一打开就先来一声
        break;
      case 'drizzle':
        loopNoise('pink', [filt('bandpass', 3200, 0.5)], 0.6);
        every(0.12, t => drop(t, 0.06 + Math.random() * 0.06));
        break;
      case 'snow':   // 雪天很静：远处低低的风
        wind(0.4, 320);
        loopNoise('pink', [filt('bandpass', 5000, 0.4)], 0.02);
        break;
      case 'fog':
        wind(0.18, 220);
        loopNoise('brown', [filt('lowpass', 160)], 0.25);
        break;
      case 'cloudy':
        wind(0.4, 520);
        break;
      case 'partly':
        wind(0.45, 600);
        every(7, bird);
        break;
      case 'night':
        wind(0.3, 300);
        { const cs = [[4400, -0.5], [4750, 0.4], [4600, 0]];
          cs.forEach(([f, p], k) => timers.push(setInterval(() => { if (Math.random() < 0.75) cricket(ctx.currentTime + Math.random() * 0.2, f, p); }, 700 + k * 230))); }
        break;
      default:       // sunny
        wind(0.4, 700);
        every(3.5, bird);
    }
    return {
      out,
      stop(fade = 1.2) {
        timers.forEach(clearInterval); timers.forEach(clearTimeout);
        const t = ctx.currentTime;
        out.gain.cancelScheduledValues(t); out.gain.setValueAtTime(out.gain.value, t); out.gain.linearRampToValueAtTime(0, t + fade);
        setTimeout(() => { nodes.forEach(n => { try { n.stop(); } catch {} }); out.disconnect(); }, fade * 1000 + 200);
      },
    };
  }

  /* ---------- 音频文件场景（桌面「天气白噪音」文件夹里的真实录音）----------
   * 整段解码后循环：每遍首尾各 XF 秒做等功率交叉淡化，接缝听不出来 */
  const XF = 3;
  const fadeIn = new Float32Array(64).map((_, i) => Math.sin(i / 63 * Math.PI / 2));
  const fadeOut = fadeIn.slice().reverse();
  function fileScene(buf) {
    const out = gain(0); out.connect(ambBus);
    const xf = Math.min(XF, buf.duration / 4), live = new Set();
    let next = ctx.currentTime + 0.05, timer = null, first = true;
    const pass = () => {
      const s = ctx.createBufferSource(), g = gain(1), t = next, d = buf.duration;
      s.buffer = buf;
      if (!first) g.gain.setValueCurveAtTime(fadeIn, t, xf);   // 第一遍靠 out 整体淡入
      g.gain.setValueCurveAtTime(fadeOut, t + d - xf, xf);
      chain(s, g, out); s.start(t); s.stop(t + d);
      live.add(s); s.onended = () => live.delete(s);
      first = false; next = t + d - xf;
      timer = setTimeout(pass, Math.max(0, (next - ctx.currentTime - 1) * 1000));
    };
    pass();
    return {
      out,
      stop(fade = 1.2) {
        clearTimeout(timer);
        const t = ctx.currentTime;
        out.gain.cancelScheduledValues(t); out.gain.setValueAtTime(out.gain.value, t); out.gain.linearRampToValueAtTime(0, t + fade);
        setTimeout(() => { live.forEach(n => { try { n.stop(); } catch {} }); out.disconnect(); }, fade * 1000 + 200);
      },
    };
  }
  // 只缓存最近一个解码结果（几分钟的立体声解码后几十 MB）
  let bufKey = null, bufVal = null;
  async function loadFile(kind, file) {
    const key = kind + '/' + file;
    if (bufKey === key) return bufVal;
    const u8 = await desk.wxSoundRead(kind, file);
    if (!u8) return null;
    const b = await ctx.decodeAudioData(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
    bufKey = key; bufVal = b;
    return b;
  }

  let cur = null, curKey = null, curKind = null, seq = 0;
  // file：该天气文件夹里的文件名；没有就用现场合成的
  async function ambient(kind, file = null) {
    const key = kind && kind + '/' + (file || '');
    if (key === curKey && cur) return;
    const my = ++seq;
    if (cur) { cur.stop(); cur = null; }
    curKey = key; curKind = kind;
    if (!kind) return;
    try { ac(); } catch { return; }
    let sc = null;
    if (file) {
      try { const b = await loadFile(kind, file); if (my !== seq) return; if (b) sc = fileScene(b); }
      catch (e) { console.warn('[wxsound]', file, e); }
      if (my !== seq) return;
    }
    cur = sc || scene(kind);
    const t = ctx.currentTime;
    cur.out.gain.setValueAtTime(0, t); cur.out.gain.linearRampToValueAtTime(1, t + 1.5);   // 淡入，跟旧场景交叉
  }
  function volume(v) { vol = v; if (ctx) ambBus.gain.setTargetAtTime(v, ctx.currentTime, 0.05); }

  return { split, ambient, volume, get kind() { return curKind; }, get key() { return curKey; } };
})();
