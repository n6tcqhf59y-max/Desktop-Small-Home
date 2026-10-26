/* 06 景深虚化：Canvas2D。每个粒子有深度 z(0 近 → 1 远)，焦平面 ZF；
 * 弥散圆半径 coc=|z-ZF| 决定贴图的虚化等级与尺寸。虚化贴图（带多边形光圈、边缘亮环、色散）
 * 在启动时用逐像素函数预渲染成若干等级，运行时只 drawImage。 */
(function () {
  const W = 420, H = 560, DPR = Math.min(window.devicePixelRatio || 1, 2);
  const ZF = 0.42, NL = 10, S = 128;
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const sm = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = a => a[(Math.random() * a.length) | 0];

  /* ---------- 贴图生成 ---------- */
  const cache = new Map();
  function sprite(key, make) { let s = cache.get(key); if (!s) { s = make(); cache.set(key, s); } return s; }

  // 光斑：l=0 柔和高斯点光，l→1 带边缘亮环的多边形圆盘；ca=色散强度
  function bokeh(tint, l, o = {}) {
    const { sides = 0, rim = .9, fill = .5, ca = .045, rot = 0 } = o;
    const cv = document.createElement('canvas'); cv.width = cv.height = S;
    const ctx = cv.getContext('2d'), img = ctx.createImageData(S, S), d = img.data;
    const e = .03 + .55 * Math.pow(1 - l, 2.2), w = sm(0, .4, l), sc = [1 + ca * l, 1, 1 - ca * l];
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const px = (x + .5) / S * 2 - 1, py = (y + .5) / S * 2 - 1, r = Math.hypot(px, py);
      let rr = r / .94;
      if (sides) { const a = Math.PI * 2 / sides; const k = ((((Math.atan2(py, px) + rot) % a) + a) % a) - a / 2; rr = r / (.94 * Math.cos(Math.PI / sides) / Math.cos(k)); }
      const pc = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        const q = rr / sc[c];
        const gauss = Math.exp(-q * q * 5.5);
        const disc = 1 - sm(1 - e, 1 + e * .15, q);
        const rimv = Math.exp(-Math.pow((q - .9) / (.07 + .1 * (1 - l)), 2)) * rim * sm(1.08, .9, q);
        pc[c] = gauss * (1 - w) + w * disc * (fill * (.75 + .25 * q) + rimv);
      }
      const a = Math.min(1, Math.max(pc[0], pc[1], pc[2])), i = (y * S + x) * 4;
      if (a > 0.002) { for (let c = 0; c < 3; c++) d[i + c] = clamp(tint[c] * pc[c] / a, 0, 255); d[i + 3] = a * 255; }
    }
    ctx.putImageData(img, 0, 0); return cv;
  }
  // 镜头水滴：暗芯 + 右下折射亮弧 + 左上高光
  function drop(b) {
    const cv = document.createElement('canvas'); cv.width = cv.height = S;
    const ctx = cv.getContext('2d'), img = ctx.createImageData(S, S), d = img.data;
    const e = .04 + .3 * b;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const px = (x + .5) / S * 2 - 1, py = (y + .5) / S * 2 - 1, r = Math.hypot(px, py) / .92;
      const inside = 1 - sm(1 - e, 1, r);
      const dir = r > 0 ? (px * .55 + py * .83) / (r * .92) : 0;               // 朝右下
      const rim = sm(.6, 1, r) * (0.06 + 0.94 * Math.pow(Math.max(0, dir), 1.6)) * (1 - b * .4);
      const inner = Math.pow(Math.max(0, -dir), 2) * sm(.2, .8, r) * .18;       // 左上内侧弱光（折射）
      const spec = Math.exp(-(Math.pow(px + .38, 2) + Math.pow(py + .42, 2)) / (.012 + .06 * b)) * (1 - b * .4);
      const v = inside * (.05 + rim * .8 + inner) + spec * .95 * inside;
      const i = (y * S + x) * 4, a = clamp(v);
      d[i] = 215 + 40 * clamp(spec); d[i + 1] = 232 + 20 * clamp(spec); d[i + 2] = 255; d[i + 3] = a * 255;
    }
    ctx.putImageData(img, 0, 0); return cv;
  }
  // 六角雪花（焦平面清晰）
  function crystal(blurPx, seed) {
    const cv = document.createElement('canvas'); cv.width = cv.height = S;
    const ctx = cv.getContext('2d'); ctx.translate(S / 2, S / 2);
    ctx.filter = blurPx ? `blur(${blurPx}px)` : 'none';
    ctx.strokeStyle = '#eaf4ff'; ctx.lineCap = 'round'; ctx.shadowColor = 'rgba(170,210,255,.9)'; ctx.shadowBlur = 8;
    const br = [.35 + seed * .1, .6]; const bl = 14 + seed * 8;
    for (let k = 0; k < 6; k++) {
      ctx.save(); ctx.rotate(k * Math.PI / 3);
      ctx.lineWidth = 4.2; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -52); ctx.stroke();
      ctx.lineWidth = 2.8;
      for (const b of br) { const y = -52 * b; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(bl * .8, y - bl); ctx.moveTo(0, y); ctx.lineTo(-bl * .8, y - bl); ctx.stroke(); }
      ctx.restore();
    }
    ctx.shadowBlur = 0; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(0, 0, 5.5, 0, 7); ctx.fill();
    return cv;
  }
  const star = (() => { const cv = document.createElement('canvas'); cv.width = cv.height = 64; const c = cv.getContext('2d');
    const g = c.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.12, 'rgba(255,240,200,.6)'); g.addColorStop(1, 'rgba(255,200,120,0)');
    c.fillStyle = g; c.fillRect(0, 0, 64, 64);
    c.globalCompositeOperation = 'lighter';
    for (const [w, h] of [[64, 3], [3, 64]]) { const gg = c.createLinearGradient(0, 0, w > h ? 64 : 0, w > h ? 0 : 64); gg.addColorStop(0, 'rgba(255,230,170,0)'); gg.addColorStop(.5, 'rgba(255,245,210,.9)'); gg.addColorStop(1, 'rgba(255,230,170,0)'); c.fillStyle = gg; c.fillRect(32 - w / 2, 32 - h / 2, w, h); }
    return cv; })();

  const lv = coc => clamp(coc * 2.4);
  const bokehSprite = (name, tint, l, o) => { const i = Math.round(l * (NL - 1)); return sprite(name + i, () => bokeh(tint, i / (NL - 1), o)); };

  /* ---------- 粒子工厂 ---------- */
  // 通用：由深度推导 半径/等级。near=朝镜头一侧放大更猛
  function geom(p, rMin, rNear, rFar) {
    const dz = p.z - ZF, coc = Math.abs(dz);
    p.coc = coc; p.l = lv(coc);
    p.r = dz < 0 ? rMin + Math.pow(-dz / ZF, 1.1) * rNear : rMin + Math.pow(dz / (1 - ZF), 1) * rFar;
  }

  const KINDS = {
    sunny: {
      base: [[255, 170, 70, .20], [255, 215, 140, .0]],
      make() {
        const ps = [];
        for (let i = 0; i < 90; i++) {
          const p = { x: rnd(-40, W + 40), y: rnd(-40, H + 40), z: Math.random() };
          geom(p, 2.2, 62, 15);
          p.tint = pick([[255, 196, 96], [255, 170, 70], [255, 224, 158], [255, 190, 90], [255, 140, 60]]);
          p.sides = pick([0, 7, 7, 8]); p.rot = rnd(0, 6);
          p.a = p.coc < .07 ? rnd(.7, 1) : rnd(.30, .62) * (p.z < ZF ? 1 : .9);
          p.vx = (p.z < ZF ? 10 : 4) * rnd(.4, 1); p.vy = -(p.z < ZF ? 7 : 3) * rnd(.2, 1);
          p.ph = rnd(0, 6.28); p.sp = rnd(.4, 1.2);
          ps.push(p);
        }
        return ps.sort((a, b) => b.z - a.z);
      },
      draw(c, p, t) {
        const tw = .75 + .25 * Math.sin(t * p.sp + p.ph);
        const s = bokehSprite('s' + p.sides + p.tint[1], p.tint, p.l, { sides: p.sides, rot: p.rot, rim: .8, fill: .5, ca: .018 });
        c.globalAlpha = p.a * tw * (1 - .45 * clamp(p.r / 90)); c.drawImage(s, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
        if (p.coc < .06 && p.r > 2.5) { c.globalAlpha = .8 * (tw - .4); const q = p.r * 5; c.drawImage(star, p.x - q, p.y - q, q * 2, q * 2); }
      },
      bg(c, t) {
        let g = c.createRadialGradient(W * .85, -20, 0, W * .85, -20, 460); g.addColorStop(0, 'rgba(255,190,90,.8)'); g.addColorStop(.4, 'rgba(255,150,60,.3)'); g.addColorStop(1, 'rgba(255,120,40,0)');
        c.fillStyle = g; c.fillRect(0, 0, W, H);
        g = c.createLinearGradient(0, H * .5, 0, H); g.addColorStop(0, 'rgba(60,30,0,0)'); g.addColorStop(1, 'rgba(255,150,50,.16)'); c.fillStyle = g; c.fillRect(0, 0, W, H);
      },
    },
    cloudy: {
      make() {
        const ps = [];
        for (let i = 0; i < 64; i++) {
          const p = { x: rnd(-60, W + 60), y: rnd(-60, H + 60), z: Math.random() };
          geom(p, 3, 80, 24);
          p.tint = pick([[205, 220, 240], [190, 205, 228], [230, 236, 245], [170, 190, 220]]);
          p.sides = pick([0, 0, 6]); p.rot = rnd(0, 6);
          p.a = p.coc < .08 ? rnd(.4, .6) : rnd(.16, .36);
          p.vx = (p.z < ZF ? 9 : 4) * rnd(.4, 1); p.vy = rnd(-2, 2); p.ph = rnd(0, 6.28); p.sp = rnd(.15, .4);
          ps.push(p);
        }
        return ps.sort((a, b) => b.z - a.z);
      },
      draw(c, p, t) {
        const s = bokehSprite('c' + p.sides + p.tint[0], p.tint, p.l, { sides: p.sides, rot: p.rot, rim: .35, fill: .6, ca: .025 });
        c.globalAlpha = p.a * (.8 + .2 * Math.sin(t * p.sp + p.ph)) * (1 - .35 * clamp(p.r / 90)); c.drawImage(s, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
      },
      bg(c, t) {
        // 缓慢飘动的大块云雾色斑（极度虚化的云）
        for (let i = 0; i < 5; i++) {
          const x = ((t * (6 + i * 2) + i * 140) % (W + 400)) - 200, y = 40 + i * 110 + Math.sin(t * .1 + i) * 20, r = 170 + i * 20;
          const g = c.createRadialGradient(x, y, 0, x, y, r); const col = i % 2 ? '120,135,160' : '210,220,235';
          g.addColorStop(0, `rgba(${col},.30)`); g.addColorStop(1, `rgba(${col},0)`); c.fillStyle = g; c.fillRect(0, 0, W, H);
        }
        const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, 'rgba(30,40,62,.30)'); g.addColorStop(1, 'rgba(150,165,190,.16)'); c.fillStyle = g; c.fillRect(0, 0, W, H);
      },
    },
    rain: {
      make() {
        const ps = [];
        // 背景虚化灯光
        for (let i = 0; i < 26; i++) {
          const p = { type: 'bk', x: rnd(-30, W + 30), y: rnd(H * .25, H + 30), z: rnd(.7, 1) };
          geom(p, 12, 0, 34); p.l = rnd(.55, .85);
          p.tint = pick([[120, 170, 255], [150, 190, 255], [255, 190, 110], [200, 220, 255]]);
          p.sides = pick([0, 8]); p.a = rnd(.16, .36); p.vx = rnd(-2, 2); p.vy = 0; p.ph = rnd(0, 6); p.rot = rnd(0, 6);
          ps.push(p);
        }
        // 远处清晰雨丝（焦平面附近：细而清晰；稍远略糊）
        for (let i = 0; i < 150; i++) {
          const z = rnd(.3, .95), foc = 1 - clamp(Math.abs(z - ZF) * 2.2);
          ps.push({ type: 'st', x: rnd(-40, W + 40), y: rnd(-60, H), z, len: rnd(22, 52) * (1.3 - z * .5), w: .7 + (1 - foc) * 1.6, a: (.35 + foc * .5) * rnd(.6, 1), v: rnd(520, 900) * (1.15 - z * .4) });
        }
        // 镜头水滴
        for (let i = 0; i < 11; i++) {
          const r = rnd(8, 36) * (Math.random() < .25 ? 1.5 : 1);
          ps.push({ type: 'dr', x: rnd(10, W - 10), y: rnd(-20, H), z: -1, r, b: r > 30 ? .8 : r > 18 ? .5 : .15, a: rnd(.65, 1), vy: 0, wait: rnd(0, 6), slide: 0, trail: [] });
        }
        return ps;
      },
      draw(c, p, t, dt) {
        if (p.type === 'bk') {
          const s = bokehSprite('rb' + p.sides + p.tint[0], p.tint, p.l, { sides: p.sides, rot: p.rot, rim: .7, fill: .5, ca: .06 });
          c.globalAlpha = p.a * (.8 + .2 * Math.sin(t * .5 + p.ph)); c.drawImage(s, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
        } else if (p.type === 'st') {
          p.y += p.v * dt; p.x -= p.v * dt * .12; if (p.y - p.len > H) { p.y = -20; p.x = rnd(-20, W + 80); }
          c.globalAlpha = p.a; c.lineWidth = p.w; c.lineCap = 'round';
          const g = c.createLinearGradient(p.x, p.y, p.x + p.len * .12, p.y - p.len); g.addColorStop(0, 'rgba(210,228,255,.9)'); g.addColorStop(1, 'rgba(210,228,255,0)');
          c.strokeStyle = g; c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x + p.len * .12, p.y - p.len); c.stroke();
        } else {
          // 水滴：偶尔下滑并留下细水痕
          p.wait -= dt;
          if (p.wait <= 0 && p.slide <= 0) { p.slide = rnd(.5, 1.4); p.vy = 0; }
          if (p.slide > 0) { p.slide -= dt; p.vy = Math.min(p.vy + 220 * dt, 130); p.y += p.vy * dt; p.trail.push([p.x, p.y]); if (p.trail.length > 30) p.trail.shift(); if (p.slide <= 0) { p.wait = rnd(2, 8); p.vy = 0; } }
          if (p.y - p.r > H) { p.y = -p.r; p.x = rnd(10, W - 10); p.trail.length = 0; p.wait = rnd(0, 3); }
          if (p.trail.length > 1) { c.globalAlpha = p.a * .35; c.strokeStyle = 'rgba(190,215,255,.5)'; c.lineWidth = Math.max(1.5, p.r * .16); c.lineCap = 'round'; c.beginPath(); c.moveTo(p.trail[0][0], p.trail[0][1]); for (const q of p.trail) c.lineTo(q[0], q[1]); c.stroke(); }
          const s = sprite('drop' + p.b, () => drop(p.b));
          c.globalAlpha = p.a; c.drawImage(s, p.x - p.r, p.y - p.r * 1.12, p.r * 2, p.r * 2.24);
        }
      },
      noMove: true,
      bg(c, t) {
        const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, 'rgba(8,14,32,.55)'); g.addColorStop(1, 'rgba(30,44,72,.25)'); c.fillStyle = g; c.fillRect(0, 0, W, H);
      },
    },
    snow: {
      make() {
        const ps = [];
        for (let i = 0; i < 74; i++) {
          const p = { type: 'b', x: rnd(-40, W + 40), y: rnd(-60, H + 60), z: Math.random() };
          if (Math.abs(p.z - ZF) < .13) p.z = p.z < ZF ? ZF - rnd(.14, .35) : ZF + rnd(.14, .35);
          geom(p, 2.5, 60, 12); p.sides = pick([0, 0, 6]); p.rot = rnd(0, 6);
          p.tint = pick([[225, 238, 255], [200, 222, 255], [240, 246, 255]]);
          p.a = rnd(.12, .34); p.vy = (p.z < ZF ? 38 : 14) * rnd(.6, 1.3) + (p.z < ZF ? (ZF - p.z) * 60 : 0); p.vx = rnd(-8, 8) + 6;
          p.ph = rnd(0, 6.28); p.sp = rnd(.4, 1.1); ps.push(p);
        }
        for (let i = 0; i < 16; i++) {
          const z = ZF + rnd(-.07, .07);
          ps.push({ type: 'c', x: rnd(0, W), y: rnd(-30, H), z, r: rnd(11, 22), rot: rnd(0, 6.28), vr: rnd(-.8, .8), a: rnd(.8, 1), vy: rnd(22, 40), vx: rnd(2, 12), ph: rnd(0, 6.28), sp: rnd(.5, 1), seed: (Math.random() * 3) | 0 });
        }
        return ps.sort((a, b) => b.z - a.z);
      },
      draw(c, p, t) {
        if (p.type === 'b') {
          const s = bokehSprite('n' + p.sides, p.tint, p.l, { sides: p.sides, rot: p.rot, rim: .8, fill: .55, ca: .04 });
          c.globalAlpha = p.a * (1 - .4 * clamp(p.r / 80)); c.drawImage(s, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
        } else {
          const s = sprite('cr' + p.seed, () => crystal(0, p.seed / 3)), q = p.r;
          c.save(); c.translate(p.x, p.y); c.rotate(p.rot); c.globalAlpha = p.a; c.drawImage(s, -q, -q, q * 2, q * 2); c.restore();
        }
      },
      bg(c, t) {
        const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, 'rgba(25,40,75,.35)'); g.addColorStop(1, 'rgba(120,160,215,.18)'); c.fillStyle = g; c.fillRect(0, 0, W, H);
        const h = c.createRadialGradient(W * .5, H, 0, W * .5, H, 320); h.addColorStop(0, 'rgba(220,235,255,.22)'); h.addColorStop(1, 'rgba(220,235,255,0)'); c.fillStyle = h; c.fillRect(0, 0, W, H);
      },
    },
  };

  /* ---------- 主循环 ---------- */
  const panels = []; let started = false, f0 = 0, frames = 0, fpsDone = false, last = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    const t = now / 1000, dt = Math.min(.05, (now - last) / 1000 || .016); last = now;
    frames++; if (!fpsDone && now - f0 > 3000) { fpsDone = true; console.log('FPS ' + (frames / ((now - f0) / 1000)).toFixed(1)); }
    for (const P of panels) {
      const c = P.ctx, K = P.K;
      c.setTransform(DPR, 0, 0, DPR, 0, 0); c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1; c.clearRect(0, 0, W, H);
      K.bg(c, t);
      c.globalCompositeOperation = 'lighter';
      for (const p of P.ps) {
        if (!K.noMove && p.vx !== undefined) {
          const wob = Math.sin(t * (p.sp || .5) + (p.ph || 0));
          p.x += (p.vx + wob * 6) * dt; p.y += p.vy * dt; if (p.rot !== undefined && p.vr) p.rot += p.vr * dt;
          const m = (p.r || 20) + 20;
          if (p.x > W + m) p.x = -m; if (p.x < -m) p.x = W + m; if (p.y > H + m) p.y = -m; if (p.y < -m) p.y = H + m;
        }
        K.draw(c, p, t, dt);
      }
      c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
      // 暗角，保证文字可读
      const v = c.createLinearGradient(0, 0, 0, 220); v.addColorStop(0, 'rgba(0,0,0,.22)'); v.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = v; c.fillRect(0, 0, W, 220);
    }
  }

  window.DEMO = {
    name: '06 景深虚化（Canvas2D · 预渲染多边形光圈 bokeh · 色散亮环 · 焦平面清晰）',
    mount(el, kind) {
      const cv = document.createElement('canvas'); cv.width = W * DPR; cv.height = H * DPR; cv.style.cssText = `width:${W}px;height:${H}px`;
      el.appendChild(cv);
      const K = KINDS[kind];
      panels.push({ ctx: cv.getContext('2d'), K, ps: K.make() });
      if (!started) { started = true; f0 = performance.now(); requestAnimationFrame(loop); }
    },
  };
})();
