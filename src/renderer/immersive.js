/* ===================== 音乐沉浸模式（反馈式音乐可视化，MilkDrop 一类） =====================
 * 进入条件（全部满足）：系统在放音乐（不是视频）+ 桌面露出来（前面没有别的窗口）+ 桌面 30 秒没操作 + 不在编辑态。
 * 动一下鼠标 / 按键 / 音乐停了 / 桌面被别的窗口盖住 就退出；进入时藏任务栏，退出放回。
 *
 * 画面原理：一片黑开始，每帧把「上一帧的画面」经过缩放 / 旋转 / 漩涡 / 扭曲 / 模糊 / 变色再画回来（反馈），
 * 再叠上这一帧新发射的图形。所以图形会被拉进隧道、被吸进中心、往后退、变浑浊，并一直在黑色空间里留下残迹。
 * - 发射者：5 个「派系」各绑一个频段（超低 / 低 / 中低 / 中高 / 高频），只在自己频段真的有声音时发射，
 *   声音越大越强势；强势的追着弱的跑、把靠近的同化成自己的颜色——看起来像在互相竞争。
 * - 导演：按节拍在「前进 / 后退 / 旋转 / 隧道 / 吸收 / 浑浊 / 万花筒 / 漂移」几种运动之间切换，常常两种混合。
 * 所有变化都来自系统回环抓到的真实声音频谱；没声音就什么都不发射，画面慢慢回到黑寂。 */
(() => {
  const IDLE_MS = 30000, MOVE_PX = 6;
  let lastInput = Date.now(), media = { playing: false, type: 'unknown', title: '', artist: '' };
  let on = false, entering = false, stoppedAt = 0, lastMove = null;
  let overlay, cv, raf = 0, clockT = 0;
  let actx = null, analyser = null, stream = null, freq = null, wave = null;
  let enabled = true;   // 托盘菜单「音乐沉浸模式」开关，存在 config.immersive

  // 只有一块画布：时间「15:30」也画在 WebGL 里（drawTimeTex + 显示着色器），这样字本身会被颜色空间拉扯、染色
  const build = () => {
    overlay = document.createElement('div');
    overlay.id = 'immersive';
    overlay.innerHTML = '<canvas></canvas>';
    document.body.appendChild(overlay);
    cv = overlay.querySelector('canvas');
  };
  const pad = n => String(n).padStart(2, '0');
  const tickClock = () => { const d = new Date(); hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

  /* ---------- 声音 ---------- */
  async function openAudio() {
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      stream.getVideoTracks().forEach(t => t.stop());       // 只要声音
      if (!stream.getAudioTracks().length) throw new Error('no audio');
      actx = new AudioContext();
      analyser = actx.createAnalyser();
      analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0.6;
      actx.createMediaStreamSource(stream).connect(analyser);   // 不接 destination，不会外放
      freq = new Uint8Array(analyser.frequencyBinCount);
      wave = new Uint8Array(analyser.fftSize);
    } catch { closeAudio(); }
  }
  function closeAudio() {
    try { stream && stream.getTracks().forEach(t => t.stop()); } catch {}
    try { actx && actx.close(); } catch {}
    stream = actx = analyser = freq = wave = null;
  }
  // 频段能量（0~1）。fftSize 2048、48kHz 时每个 bin ≈ 23Hz
  const band = (lo, hi) => {
    let s = 0;
    for (let i = lo; i < hi; i++) s += freq[i];
    return s / (hi - lo) / 255;
  };
  // 每个派系绑一个频段：超低 / 低 / 中低 / 中 / 中高 / 高 / 极高，再加一个和超低抢地盘的「低音二号」
  const BANDS = [[1, 4], [4, 10], [10, 25], [25, 60], [60, 120], [120, 220], [220, 400], [2, 7]];

  /* ---------- WebGL：反馈 + 显示 ---------- */
  const VS = `#version 300 es
out vec2 vUv;
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
  const FB = `#version 300 es
precision highp float;
uniform sampler2D uPrev, uSplat;
uniform vec2 uRes, uC;
uniform float uT, uZoom, uRot, uSwirl, uSuck, uWarp, uWarpF, uMurk, uDecay, uHue, uTunnel, uKal, uDiff, uLinger, uGain;
in vec2 vUv; out vec4 o;
vec3 hueRot(vec3 c, float a){ const vec3 k = vec3(0.57735); float ca = cos(a); return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca); }
void main(){
  float asp = uRes.x / uRes.y;
  vec2 p = vUv - 0.5 - uC; p.x *= asp;
  float r = length(p), a = atan(p.y, p.x);
  if (uKal > 1.5) { float s = 6.2831853 / uKal; a = abs(mod(a, s) - s * 0.5); }        // 万花筒
  a += uRot + uSwirl * exp(-r * 3.0);                                                     // 整体旋转 + 中心漩涡
  r = r * uZoom + uSuck * 0.004;                                                          // <1 前进（放大外推），>1 后退 / 被吸入
  r = mix(r, r * (0.985 + 0.03 * r), uTunnel);                                            // 隧道：越靠外跑得越快
  vec2 q = vec2(cos(a), sin(a)) * r;
  q += uWarp * vec2(sin(q.y * uWarpF + uT), cos(q.x * uWarpF * 1.3 - uT * 0.8));          // 波纹扭曲
  q.x /= asp;
  vec2 uv = q + 0.5 + uC;
  vec3 c = texture(uPrev, uv).rgb;
  if (uMurk > 0.001) {                                                                    // 浑浊：糊开 + 往土褐色褪
    vec2 px = (1.5 + uMurk * 3.0) / uRes;
    vec3 b = (texture(uPrev, uv + vec2(px.x, 0)).rgb + texture(uPrev, uv - vec2(px.x, 0)).rgb +
              texture(uPrev, uv + vec2(0, px.y)).rgb + texture(uPrev, uv - vec2(0, px.y)).rgb) * 0.25;
    c = mix(c, b, 0.6 * uMurk);
    float l = dot(c, vec3(0.3, 0.5, 0.2));
    c = mix(c, l * vec3(0.95, 0.72, 0.5), 0.05 * uMurk);
  }
  // 扩散：每帧和周围平均一点，出现过的颜色 / 形状会慢慢往四周晕开、变淡
  vec2 dp = 2.2 / uRes;
  vec3 nb = (texture(uPrev, uv + vec2(dp.x, 0)).rgb + texture(uPrev, uv - vec2(dp.x, 0)).rgb +
             texture(uPrev, uv + vec2(0, dp.y)).rgb + texture(uPrev, uv - vec2(0, dp.y)).rgb) * 0.25;
  c = mix(c, nb, uDiff);
  c = hueRot(c, uHue);
  // 亮的部分按场景正常衰减，暗下来的残色衰减得很慢，长时间在黑色空间里留着
  float lum = dot(c, vec3(0.3, 0.5, 0.2));
  c = max(c * mix(uDecay, uLinger, smoothstep(0.22, 0.015, lum)) - 0.00004, 0.0);
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) c = vec3(0.0);
  c += texture(uSplat, vUv).rgb * 0.6 * uGain;
  o = vec4(min(c, vec3(3.0)), 1.0);
}`;
  const DS = `#version 300 es
precision highp float;
uniform sampler2D uTex, uText; uniform vec2 uRes, uOff; uniform float uT, uFlow, uDrag;
uniform float uBgA, uBgB, uBgMix, uBgHue, uBgE;
in vec2 vUv; out vec4 o;
float L(vec2 p){ return dot(1.0 - exp(-texture(uTex, p).rgb * 1.1), vec3(0.3, 0.5, 0.2)); }

/* ---- 动态背景：只在显示时画在暗处，不进反馈（不会越积越亮），几十秒换一种，交叉淡化 ---- */
vec3 hsv(float h, float s, float v){ vec3 k = clamp(abs(mod(h * 6.0 + vec3(0, 4, 2), 6.0) - 3.0) - 1.0, 0.0, 1.0); return v * mix(vec3(1), k, s); }
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return s; }
// 背景里点缀的小星尘（静止，微微闪）
vec3 dust(vec2 p, float t){
  vec2 g = p * 70.0, id = floor(g);
  float h = hash(id);
  vec2 o = vec2(hash(id + 1.3), hash(id + 2.7));
  float tw = 0.55 + 0.45 * sin(t * (1.0 + h * 2.0) + h * 40.0);
  return vec3(smoothstep(0.09, 0.0, length(fract(g) - o)) * step(0.94, h) * tw);
}
// 抗锯齿的等值线：f 每过一个整数画一条细线
float isoLine(float f, float w){ float d = 0.5 - abs(fract(f) - 0.5); return 1.0 - smoothstep(0.0, w, d / max(fwidth(f), 1e-4)); }

// 0 星云：两层域扭曲的云团慢慢翻涌，三种颜色层叠，点缀星尘
vec3 bgNebula(vec2 p, float t){
  vec2 q = vec2(fbm(p * 1.3 + t * 0.02), fbm(p * 1.3 + vec2(5.2, 1.3) - t * 0.018));
  vec2 r = vec2(fbm(p * 1.3 + q * 2.5 + vec2(1.7, 9.2) + t * 0.015), fbm(p * 1.3 + q * 2.5 + vec2(8.3, 2.8) - t * 0.012));
  float n = fbm(p * 1.3 + r * 2.0);
  vec3 c = mix(hsv(uBgHue, 0.75, 0.2), hsv(uBgHue + 0.12, 0.8, 0.6), smoothstep(0.3, 0.8, n));
  c = mix(c, hsv(uBgHue - 0.1, 0.6, 0.75), smoothstep(0.55, 0.95, r.x) * 0.6);
  return c * smoothstep(0.22, 0.78, n) * 0.55 + dust(p, t) * 0.55;
}
// 1 星际穿梭：星光拉成细长的光线从中心向外飞
vec3 bgWarp(vec2 p, float t){
  float a = atan(p.y, p.x) / 6.2832 + 0.5, r = length(p);
  vec3 c = vec3(0);
  for (int l = 0; l < 3; l++) {
    float fl = float(l), cells = 70.0 + fl * 50.0;
    float ai = floor(a * cells), h = hash(vec2(ai, fl + 1.0));
    float pos = fract(h * 7.0 + t * (0.05 + h * 0.08) * (0.7 + fl * 0.3));
    float rr = pos * pos * 1.1, len = 0.01 + pos * 0.15;
    float da = abs(fract(a * cells) - 0.5);
    c += hsv(uBgHue + h * 0.25, 0.35, 1.0) * smoothstep(0.3, 0.0, da) * smoothstep(len, 0.0, abs(r - rr)) * pos * step(0.45, h);
  }
  return c * 0.55 + hsv(uBgHue + 0.6, 0.7, 0.16) * exp(-r * 2.0) + dust(p, t) * 0.3;
}
// 2 极光：几层光幕从一条起伏的线往上挂，带竖向的丝缕
vec3 bgAurora(vec2 p, float t){
  vec3 c = vec3(0);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float y = -0.12 + fi * 0.09 + 0.12 * sin(p.x * (1.1 + fi * 0.4) + t * (0.08 + fi * 0.03) + fi * 2.0) + 0.1 * fbm(vec2(p.x * 1.2 + t * 0.04, fi * 4.0));
    float d = p.y - y;
    float curtain = smoothstep(-0.06, 0.0, d) * exp(-max(d, 0.0) * (4.0 + fi * 2.0));   // 下沿要软，硬了像山的剪影
    float rays = 0.35 + 0.65 * fbm(vec2(p.x * 14.0 + t * 0.15 + fi * 9.0, fi + t * 0.05));
    c += mix(hsv(uBgHue + fi * 0.05, 0.75, 0.9), hsv(uBgHue + 0.25, 0.7, 0.8), smoothstep(0.0, 0.35, d)) * curtain * rays;
  }
  return c * 0.42 + dust(p, t) * 0.5;
}
// 3 涟漪干涉：两个缓慢移动的波源，细细的干涉纹
vec3 bgRipples(vec2 p, float t){
  vec2 s1 = vec2(sin(t * 0.07) * 0.5, cos(t * 0.05) * 0.2), s2 = -s1;
  float w = sin(length(p - s1) * 28.0 - t * 1.0) + sin(length(p - s2) * 28.0 - t * 0.85);
  float ring = smoothstep(1.3, 1.95, w);
  return hsv(uBgHue + w * 0.04 + length(p) * 0.2, 0.6, 0.7) * ring * exp(-length(p) * 1.2) * 0.38
       + hsv(uBgHue + 0.5, 0.5, 0.25) * fbm(p * 3.0 - t * 0.03) * 0.12;
}
// 4 合成器浪潮：地平线上一轮横纹落日，下方光格子缓缓向前铺
vec3 bgGrid(vec2 p, float t){
  vec3 c = vec3(0);
  float hz = -0.06;
  vec2 sp = p - vec2(0.0, hz + 0.17);
  float sr = length(sp);
  float stripes = smoothstep(-0.2, 0.2, sin(sp.y * 80.0 - t * 1.5) + sp.y * 8.0);
  float sun = smoothstep(0.19, 0.185, sr) * stripes * step(hz, p.y);
  c += mix(hsv(uBgHue + 0.92, 0.85, 0.9), hsv(uBgHue + 0.08, 0.8, 1.0), smoothstep(-0.18, 0.18, sp.y)) * sun * 0.4;
  c += hsv(uBgHue + 0.95, 0.8, 0.7) * exp(-sr * 4.5) * 0.18;
  if (p.y < hz) {
    float y = hz - p.y;
    vec2 g = vec2(p.x / y * 0.45, 0.22 / y + t * 0.3);
    float line = max(isoLine(g.x, 1.2), isoLine(g.y, 1.2));
    c += hsv(uBgHue + 0.55, 0.75, 1.0) * line * smoothstep(0.0, 0.35, y) * 0.45;
    c += hsv(uBgHue + 0.95, 0.8, 0.5) * exp(-y * 14.0) * 0.25;   // 地平线辉光
  }
  return c + dust(p, t) * 0.35 * step(hz, p.y);
}
// 5 光斑：三层远近不同的柔焦光圈，带亮边，近的漂得快
vec3 bgBokeh(vec2 p, float t){
  vec3 c = vec3(0);
  for (int i = 0; i < 20; i++) {
    float fi = float(i), depth = 0.4 + hash(vec2(fi, 9.0)) * 0.9;
    vec2 cpos = vec2(sin(t * 0.04 * depth + fi * 1.7) * 0.9, cos(t * 0.03 * depth + fi * 2.3) * 0.5 + sin(t * 0.02 + fi) * 0.1);
    float r = (0.03 + hash(vec2(fi, 3.0)) * 0.08) * depth;
    float d = length(p - cpos);
    float disc = smoothstep(r, r * 0.88, d) * (0.55 + 0.45 * smoothstep(r * 0.5, r, d));
    c += hsv(uBgHue + hash(vec2(fi, 4.0)) * 0.35, 0.55, 0.8) * disc * 0.16 * depth;
  }
  return c;
}
// 6 丝绸：流动场的等值线，像一层层丝带缓缓飘
vec3 bgSilk(vec2 p, float t){
  float n = fbm(p * 1.4 + vec2(t * 0.025, -t * 0.018) + fbm(p * 2.0 - t * 0.015));
  float f = n * 14.0;
  float line = isoLine(f, 1.4);
  return hsv(uBgHue + n * 0.35, 0.6, 0.85) * line * smoothstep(0.25, 0.6, n) * 0.32
       + hsv(uBgHue + 0.1, 0.7, 0.25) * smoothstep(0.4, 0.8, n) * 0.25;
}
// 7 晶格：缓慢漂移的维诺晶胞，边缘发光，每格明暗不同
vec3 bgCrystal(vec2 p, float t){
  vec2 g = p * 4.5, i = floor(g), f = fract(g);
  float d1 = 8.0, d2 = 8.0; vec2 hid = vec2(0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 b = vec2(float(x), float(y));
    vec2 h = vec2(hash(i + b), hash(i + b + 5.3));
    vec2 o = 0.5 + 0.4 * sin(t * 0.25 + 6.2832 * h);
    float d = length(b + o - f);
    if (d < d1) { d2 = d1; d1 = d; hid = i + b; } else if (d < d2) d2 = d;
  }
  float hh = hash(hid), edge = smoothstep(0.07, 0.0, d2 - d1);
  float pulse = 0.5 + 0.5 * sin(t * 0.4 + hh * 30.0);
  return hsv(uBgHue + hh * 0.3, 0.7, 0.55) * (0.08 + 0.2 * hh * pulse) * smoothstep(0.9, 0.1, d1)
       + hsv(uBgHue + 0.12, 0.45, 1.0) * edge * 0.22;
}
// 8 星系：两条对数螺旋臂缓缓旋转，核心发亮，臂上有尘埃
vec3 bgGalaxy(vec2 p, float t){
  float r = length(p), a = atan(p.y, p.x);
  float arm = smoothstep(0.2, 1.0, sin(2.0 * a - log(r + 0.02) * 5.0 + t * 0.1));
  float dn = fbm(p * 7.0 + t * 0.015);
  vec3 c = hsv(uBgHue + r * 0.45, 0.6, 0.85) * arm * exp(-r * 2.0) * (0.35 + dn) * 0.5;
  c += hsv(uBgHue + 0.1, 0.3, 1.0) * exp(-r * 10.0) * 0.45;
  return c + dust(p, t) * 0.6;
}
// 9 天光：从上方一个缓慢游移的光源洒下的光束，带薄雾
vec3 bgRays(vec2 p, float t){
  vec2 src = vec2(sin(t * 0.03) * 0.5, 0.62);
  vec2 d = p - src;
  float a = atan(d.x, -d.y), r = length(d);
  float beams = noise(vec2(a * 9.0 + t * 0.04, 0.0)) * 0.6 + noise(vec2(a * 25.0 - t * 0.07, 3.0)) * 0.4;
  beams = pow(beams, 2.2);
  float haze = fbm(p * 2.5 + vec2(t * 0.02, 0.0));
  return hsv(uBgHue + 0.08, 0.45, 0.95) * beams * exp(-r * 1.1) * 0.55 + hsv(uBgHue + 0.6, 0.5, 0.3) * haze * 0.12;
}
vec3 bgStyle(float i, vec2 p, float t){
  if (i < 0.5) return bgNebula(p, t);
  if (i < 1.5) return bgWarp(p, t);
  if (i < 2.5) return bgAurora(p, t);
  if (i < 3.5) return bgRipples(p, t);
  if (i < 4.5) return bgGrid(p, t);
  if (i < 5.5) return bgBokeh(p, t);
  if (i < 6.5) return bgSilk(p, t);
  if (i < 7.5) return bgCrystal(p, t);
  if (i < 8.5) return bgGalaxy(p, t);
  return bgRays(p, t);
}

void main(){
  vec3 c = 1.0 - exp(-texture(uTex, vUv).rgb * 1.1);
  vec2 v = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  c *= smoothstep(1.5, 0.5, length(v));
  // 背景透出来的程度：前景越暗透得越多，前景亮的地方背景让开
  vec3 bg = bgStyle(uBgA, v, uT);
  if (uBgMix > 0.001) bg = mix(bg, bgStyle(uBgB, v, uT), uBgMix);
  c += bg * uBgE * (1.0 - clamp(dot(c, vec3(0.3, 0.5, 0.2)) * 2.5, 0.0, 1.0));
  // 时间字形被画面拉扯：顺着画面明暗的梯度被推开 + 跟着流动的波纹扭；三个颜色通道错开一点，像被撕扯。
  // uDrag（0~1）= 屏幕上颜色有多满：越满，字被一股大尺度的流场扯散、整体被拖着漂走（uOff）、变淡；
  // 颜色少了 uDrag 慢慢回落，字就慢慢流回原位、恢复成时间的形状
  vec2 px = 6.0 / uRes;
  vec2 g = vec2(L(vUv + vec2(px.x, 0)) - L(vUv - vec2(px.x, 0)), L(vUv + vec2(0, px.y)) - L(vUv - vec2(0, px.y)));
  vec2 wob = vec2(sin(vUv.y * 14.0 + uT * 1.7), cos(vUv.x * 11.0 - uT * 1.3));
  vec2 flow = vec2(sin(vUv.y * 4.0 + uT * 0.5 + sin(vUv.x * 3.0 + uT * 0.3) * 1.5),
                   cos(vUv.x * 3.5 - uT * 0.45 + sin(vUv.y * 5.0 - uT * 0.35) * 1.5));
  vec2 dl = (g * 0.018 + wob * 0.0025) * uFlow * (1.0 + 2.0 * uDrag);   // 局部扭动：三个通道错开一点
  vec2 dg = flow * 0.05 * uDrag * uDrag + uOff;                          // 整体被拖走：三个通道一起走，不拆成彩色重影
  vec2 d = dg + dl;
  vec3 a = vec3(texture(uText, vUv + dg + dl * 1.25).a, texture(uText, vUv + d).a, texture(uText, vUv + dg + dl * 0.75).a);
  a *= 1.0 - 0.45 * uDrag;
  // 字的颜色取自它所在位置的画面颜色（提亮到满亮度），画面那里没颜色时偏白
  vec3 f = 1.0 - exp(-texture(uTex, vUv + d * 2.0).rgb * 1.1);
  float m = max(max(f.r, f.g), f.b);
  vec3 tc = mix(vec3(0.93), f / max(m, 0.06), smoothstep(0.02, 0.25, m) * 0.7);
  c = mix(c, tc, a * 0.9);
  o = vec4(c, 1.0);
}`;

  // 量「屏幕上颜色有多满」：把画面缩到 48×27 画一遍再读回来，统计亮于阈值的像素占比
  const MS = `#version 300 es
precision highp float;
uniform sampler2D uTex; in vec2 vUv; out vec4 o;
void main(){ o = vec4(1.0 - exp(-texture(uTex, vUv).rgb * 1.1), 1.0); }`;
  const MW = 48, MH = 27;

  let gl = null, progFB, progDS, progMS, vao, texSplat, fbos = [], cur = 0, W = 0, H = 0, splat, sg, tcv, tg;
  let meas = null, measBuf = new Uint8Array(MW * MH * 4), frameN = 0, coverage = 0, meanL = 0, hot = 0;
  function compile(fs) {
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, VS)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }
  const mkTex = (w, h, fmt) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt.internal, w, h, 0, gl.RGBA, fmt.type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  function initGL() {
    if (gl) return true;
    gl = cv.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: false });
    if (!gl) return false;
    try { progFB = compile(FB); progDS = compile(DS); progMS = compile(MS); } catch (e) { console.error('[immersive]', e); gl = null; return false; }
    const mt = mkTex(MW, MH, { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE }), mf = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, mf);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mt, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    meas = { t: mt, f: mf };
    vao = gl.createVertexArray();
    splat = document.createElement('canvas'); sg = splat.getContext('2d');
    tcv = document.createElement('canvas'); tg = tcv.getContext('2d');
    return true;
  }
  // 时间字形纹理：只在分钟变了 / 尺寸变了时重画并上传；字 + 柔光都在 alpha 里，颜色由着色器从画面取
  const TIME_FONT = '"Segoe UI Variable Display","Segoe UI",sans-serif';
  let texText = null, textDrawn = '';
  function drawTimeTex() {
    const key = `${hhmm}@${W}x${H}`;
    if (key === textDrawn || !W) return;
    textDrawn = key;
    tcv.width = W; tcv.height = H;
    tg.clearRect(0, 0, W, H);
    tg.font = `300 ${Math.round(Math.min(W, H) * 0.2)}px ${TIME_FONT}`;
    tg.textAlign = 'center'; tg.textBaseline = 'middle';
    tg.fillStyle = '#fff';
    tg.shadowColor = 'rgba(255,255,255,.55)'; tg.shadowBlur = Math.min(W, H) * 0.035;
    tg.fillText(hhmm, W / 2, H / 2);
    tg.shadowBlur = 0; tg.fillText(hhmm, W / 2, H / 2);   // 再压一遍实心，字芯清楚
    if (!texText) texText = mkTex(W, H, { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE });
    gl.bindTexture(gl.TEXTURE_2D, texText);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tcv);
  }
  // 内部分辨率：屏幕的 0.7 倍、宽不超过 1600，反馈效果本来就是糊的，省 GPU
  function sizeGL() {
    const s = Math.min(0.7, 1600 / innerWidth);
    const w = Math.max(320, Math.round(innerWidth * s)), h = Math.max(180, Math.round(innerHeight * s));
    if (w === W && h === H && fbos.length) return;
    // 发射层用半分辨率画（每帧要上传成纹理，像素少 4 倍就不卡），绘制坐标仍按全分辨率写，靠 setTransform 缩
    W = w; H = h; cv.width = W; cv.height = H; splat.width = W >> 1; splat.height = H >> 1;
    sg.setTransform(splat.width / W, 0, 0, splat.height / H, 0, 0);
    fbos.forEach(f => { gl.deleteTexture(f.t); gl.deleteFramebuffer(f.f); });
    const fmt = gl.getExtension('EXT_color_buffer_float') ? { internal: gl.RGBA16F, type: gl.HALF_FLOAT } : { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE };
    fbos = [0, 1].map(() => {
      const t = mkTex(W, H, fmt), f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);          // 从一片黑开始
      return { t, f };
    });
    if (!texSplat) texSplat = mkTex(W, H, { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /* ---------- 导演：运动方式 ---------- */
  const SCENES = {
    forward:  { zoom: 0.972, rot: 0.002, swirl: 0, suck: 0, warp: 0.002, warpF: 5, murk: 0, decay: 0.962, hue: 0.002, tunnel: 0, kal: 0 },
    backward: { zoom: 1.024, rot: -0.003, swirl: 0, suck: 0, warp: 0.002, warpF: 5, murk: 0, decay: 0.97, hue: -0.002, tunnel: 0, kal: 0 },
    spin:     { zoom: 0.996, rot: 0.035, swirl: 0.02, suck: 0, warp: 0.001, warpF: 6, murk: 0, decay: 0.972, hue: 0.004, tunnel: 0, kal: 0 },
    tunnel:   { zoom: 0.955, rot: 0.012, swirl: 0.06, suck: 0, warp: 0.002, warpF: 8, murk: 0, decay: 0.958, hue: 0.003, tunnel: 1, kal: 0 },
    absorb:   { zoom: 1.03, rot: 0.004, swirl: -0.14, suck: 1, warp: 0.001, warpF: 6, murk: 0.2, decay: 0.975, hue: 0.006, tunnel: 0, kal: 0 },
    murky:    { zoom: 0.992, rot: 0.003, swirl: 0.01, suck: 0, warp: 0.012, warpF: 9, murk: 1, decay: 0.978, hue: 0.001, tunnel: 0, kal: 0 },
    kaleido:  { zoom: 0.985, rot: 0.014, swirl: 0.03, suck: 0, warp: 0.002, warpF: 6, murk: 0, decay: 0.96, hue: 0.005, tunnel: 0, kal: 6 },
    drift:    { zoom: 1.0, rot: 0.001, swirl: 0, suck: 0, warp: 0.007, warpF: 4, murk: 0.3, decay: 0.975, hue: 0.002, tunnel: 0, kal: 0 },
  };
  const KEYS = Object.keys(SCENES);
  let P = { ...SCENES.forward }, target = { ...SCENES.forward }, sceneAt = 0, sceneName = 'forward', center = { x: 0, y: 0 }, centerT = { x: 0, y: 0 };
  function pickScene(t) {
    const pool = KEYS.filter(k => k !== sceneName);
    const a = pool[Math.floor(Math.random() * pool.length)];
    let next = { ...SCENES[a] };
    if (Math.random() < 0.45) {                       // 常常两种运动混在一起
      const b = pool[Math.floor(Math.random() * pool.length)], w = 0.3 + Math.random() * 0.4;
      for (const k in next) if (k !== 'kal') next[k] = next[k] * (1 - w) + SCENES[b][k] * w;
      if (SCENES[b].kal && Math.random() < 0.5) next.kal = SCENES[b].kal;
    }
    const sgn = Math.random() < 0.5 ? -1 : 1;
    next.rot *= sgn; next.swirl *= Math.random() < 0.3 ? -1 : 1; next.hue *= sgn;
    if (next.kal) next.kal = [3, 4, 5, 6, 8][Math.floor(Math.random() * 5)];
    target = next; sceneName = a; sceneAt = t;
    P.kal = next.kal;                                  // 分段数没法插值，直接换
    centerT = Math.random() < 0.6 ? { x: 0, y: 0 } : { x: (Math.random() - 0.5) * 0.25, y: (Math.random() - 0.5) * 0.2 };
  }

  /* ---------- 派系：互相竞争的发射者 ---------- */
  const STYLES = ['ring', 'burst', 'blob', 'spiral', 'poly', 'wave', 'shards'];
  let agents = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  function resetAgents() {
    agents = BANDS.map((b, i) => ({
      band: b, hue: (i * 45 + rnd(0, 30)) % 360, x: rnd(-0.3, 0.3), y: rnd(-0.25, 0.25), vx: 0, vy: 0,
      avg: 0.05, e: 0, share: 0.2, style: STYLES[(i * 3 + Math.floor(rnd(0, 7))) % STYLES.length],
      rot: rnd(0, 6.28), spin: rnd(-0.03, 0.03), sides: 3 + Math.floor(rnd(0, 5)),
    }));
  }

  function drawAgent(a, I, now) {
    const S = H, cx = W / 2 + a.x * S, cy = H / 2 + a.y * S;
    const size = S * (0.025 + a.e * 0.16 + a.share * 0.09);
    const L = 50 + a.e * 25, al = Math.min(1, I);
    if (al < 0.02) return;
    const col = `hsla(${a.hue},95%,${L}%,${al})`;
    sg.strokeStyle = col; sg.fillStyle = col;
    sg.lineWidth = 1 + I * 2.2;
    sg.beginPath();
    switch (a.style) {
      case 'ring': sg.arc(cx, cy, size, 0, Math.PI * 2); sg.stroke(); break;
      case 'burst': {
        const n = 6 + Math.floor(a.e * 26);
        for (let i = 0; i < n; i++) {
          const ang = a.rot + i * Math.PI * 2 / n, r0 = size * 0.25, r1 = size * (0.8 + freq[(i * 7) % 200 + 2] / 255 * 1.4);
          sg.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0); sg.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
        }
        sg.stroke(); break;
      }
      case 'blob': {
        const gr = sg.createRadialGradient(cx, cy, 0, cx, cy, size * 1.3);
        gr.addColorStop(0, `hsla(${a.hue},95%,${L}%,${al * 0.32})`); gr.addColorStop(1, `hsla(${a.hue},95%,${L}%,0)`);   // 发光团会被反馈不断叠亮，给得很淡
        sg.fillStyle = gr; sg.arc(cx, cy, size * 0.9, 0, Math.PI * 2); sg.fill(); break;
      }
      case 'spiral': {
        for (let i = 0; i <= 60; i++) {
          const k = i / 60, ang = a.rot + k * Math.PI * 4, r = size * k * 1.4;
          i ? sg.lineTo(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r) : sg.moveTo(cx, cy);
        }
        sg.stroke(); break;
      }
      case 'poly': {
        for (let i = 0; i <= a.sides; i++) {
          const ang = a.rot + i * Math.PI * 2 / a.sides;
          i ? sg.lineTo(cx + Math.cos(ang) * size, cy + Math.sin(ang) * size) : sg.moveTo(cx + Math.cos(ang) * size, cy + Math.sin(ang) * size);
        }
        if (I > 0.7) { sg.globalAlpha = 0.45; sg.fill(); sg.globalAlpha = 1; } else sg.stroke(); break;   // 实心多边形会被反馈放大成整屏色块，给淡一点
      }
      case 'wave': {   // 真实波形（示波器）沿着派系的朝向画一段
        const len = size * 5, ca = Math.cos(a.rot), sa = Math.sin(a.rot), n = 128, step = Math.floor(wave.length / n);
        for (let i = 0; i < n; i++) {
          const u = (i / (n - 1) - 0.5) * len, v = (wave[i * step] - 128) / 128 * size * 1.2;
          const x = cx + ca * u - sa * v, y = cy + sa * u + ca * v;
          i ? sg.lineTo(x, y) : sg.moveTo(x, y);
        }
        sg.stroke(); break;
      }
      case 'shards': {
        const n = 2 + Math.floor(I * 4);
        for (let i = 0; i < n; i++) {
          const ox = cx + rnd(-size, size), oy = cy + rnd(-size, size), s = size * rnd(0.2, 0.5), r0 = rnd(0, 6.28);
          sg.moveTo(ox + Math.cos(r0) * s, oy + Math.sin(r0) * s);
          sg.lineTo(ox + Math.cos(r0 + 2.1) * s, oy + Math.sin(r0 + 2.1) * s);
          sg.lineTo(ox + Math.cos(r0 + 4.2) * s, oy + Math.sin(r0 + 4.2) * s);
          sg.closePath();
        }
        sg.fill(); break;
      }
    }
  }

  /* ---------- 每帧 ---------- */
  let bassHist = [], lastBeat = 0, beatPulse = 0, last = 0, hhmm = '';
  let drag = 0, dragDir = 0, off = { x: 0, y: 0 };
  const MOTION = 0.6, FADE = 0.55;   // 运动速度、褪色速度的总倍率（见 frame 第 5 步）
  const BG_COUNT = 10;  // 对应显示着色器里的 bgStyle，顺序见那里的编号
  let bg = { a: 0, b: 0, mix: 0, mixing: false, at: 0, hold: 40000, hue: 0.6 };
  let sm = { bass: 0, mid: 0, treble: 0, energy: 0, pulse: 0 };
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(3, last ? (now - last) / 16.7 : 1); last = now;
    sizeGL();

    // 1) 听：各频段能量、节拍
    let energy = 0, beat = false, bass = 0, mid = 0, treble = 0;
    sg.globalCompositeOperation = 'source-over';
    sg.fillStyle = '#000'; sg.fillRect(0, 0, W, H);
    if (analyser) {
      analyser.getByteFrequencyData(freq); analyser.getByteTimeDomainData(wave);
      agents.forEach(a => { a.e = band(a.band[0], a.band[1]); });
      bass = band(1, 10); mid = band(10, 40); treble = band(40, 400);
      energy = agents.reduce((s, a) => s + a.e, 0) / agents.length;
      bassHist.push(bass); if (bassHist.length > 45) bassHist.shift();
      const avg = bassHist.reduce((s, v) => s + v, 0) / bassHist.length;
      if (bass > avg * 1.3 && bass > 0.2 && now - lastBeat > 200) { beat = true; lastBeat = now; beatPulse = 1; }
    } else agents.forEach(a => { a.e = 0; });
    beatPulse *= Math.pow(0.9, dt);
    // 驱动「运动」的量要平滑（约 0.4 秒），否则转速 / 推进速度跟着瞬时音量一抖一抖，看着一快一慢；
    // 形状的发射仍用瞬时值，鼓点该炸就炸
    const ks = 1 - Math.pow(0.96, dt);
    sm.bass += (bass - sm.bass) * ks; sm.mid += (mid - sm.mid) * ks; sm.treble += (treble - sm.treble) * ks;
    sm.energy += (energy - sm.energy) * ks; sm.pulse += (beatPulse - sm.pulse) * (1 - Math.pow(0.8, dt));

    // 2) 派系竞争：按各自频段的占比定强弱；强的追最弱的，靠近就把对方同化成自己的颜色
    const total = agents.reduce((s, a) => s + a.e * a.e, 0) + 1e-6;
    agents.forEach(a => { a.share += ((a.e * a.e) / total - a.share) * 0.08 * dt; });
    const ranked = [...agents].sort((p, q) => q.share - p.share), top = ranked[0], weak = ranked[ranked.length - 1];
    agents.forEach(a => {
      const sp = 0.0006 + a.e * 0.004;
      a.vx += rnd(-1, 1) * sp * dt; a.vy += rnd(-1, 1) * sp * dt;
      if (a === top && energy > 0.05) { a.vx += (weak.x - a.x) * 0.002 * dt; a.vy += (weak.y - a.y) * 0.002 * dt; }   // 追
      agents.forEach(b => {
        if (b === a) return;
        const dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy + 1e-4;
        if (d2 < 0.02) {
          if (a.share > b.share * 1.6 && a.e > 0.15) b.hue += (((a.hue - b.hue + 540) % 360) - 180) * 0.03 * dt;   // 被同化
          else { a.vx += dx / d2 * 0.00003 * dt; a.vy += dy / d2 * 0.00003 * dt; }   // 势均力敌就互相弹开
        }
      });
      a.vx *= Math.pow(0.95, dt); a.vy *= Math.pow(0.95, dt);
      a.x += a.vx * dt; a.y += a.vy * dt;
      const ax = W / H * 0.45;
      if (Math.abs(a.x) > ax) { a.x = Math.sign(a.x) * ax; a.vx *= -0.8; }
      if (Math.abs(a.y) > 0.45) { a.y = Math.sign(a.y) * 0.45; a.vy *= -0.8; }
      a.rot += (a.spin + a.e * 0.05 * Math.sign(a.spin || 1)) * dt;
      a.hue = (a.hue + 0.15 * dt + 360) % 360;
      // 起音（比自己的平均水平高出来的部分）是主要发射量，持续音只发一点点
      const onset = Math.max(0, a.e - a.avg * 1.05);
      a.avg += (a.e - a.avg) * 0.04 * dt;
      a.I = onset * 3.2 + a.e * a.e * 0.45;
    });
    if (beat && energy > 0.12) {   // 节拍上的强势方：可能变形态、跳颜色、把最弱的顶回角落重新开局
      if (Math.random() < 0.25) top.style = STYLES[Math.floor(Math.random() * STYLES.length)];
      if (Math.random() < 0.3) top.hue = (top.hue + rnd(40, 120)) % 360;
      if (Math.random() < 0.15) { weak.x = rnd(-0.4, 0.4); weak.y = rnd(-0.4, 0.4); weak.hue = rnd(0, 360); weak.style = STYLES[Math.floor(Math.random() * STYLES.length)]; }
    }

    // 3) 画这一帧新发射的东西
    sg.globalCompositeOperation = 'lighter';
    if (analyser) agents.forEach(a => drawAgent(a, a.I, now));
    // 色雾：每帧在派系附近撒两团很淡的大光晕，靠残色慢慢积成铺满屏幕的彩色雾气。
    // 屏幕颜色不够满（coverage 低）时撒得更浓，保证大部分时候黑的地方不超过一半左右
    if (analyser && sm.energy > 0.03 && hot < 0.05) {
      const boost = Math.max(0, Math.min(1, (0.62 - coverage) * 2.5));
      for (let i = 0; i < 2; i++) {
        const a = agents[Math.floor(Math.random() * agents.length)];
        const x = W / 2 + (a.x + rnd(-0.25, 0.25)) * H, y = H / 2 + (a.y + rnd(-0.2, 0.2)) * H, r = H * rnd(0.15, 0.38);
        const al = (0.012 + sm.energy * 0.05) * (0.4 + boost * 1.6);
        const gr = sg.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, `hsla(${(a.hue + rnd(-20, 20) + 360) % 360},85%,55%,${al})`); gr.addColorStop(1, 'hsla(0,0%,0%,0)');
        sg.fillStyle = gr; sg.fillRect(x - r, y - r, r * 2, r * 2);
      }
    }
    if (beat && sceneName === 'tunnel') {   // 隧道里每个鼓点一道框，被反馈拉成一节节隧道
      const s = H * (0.12 + bass * 0.25);
      sg.strokeStyle = `hsla(${top.hue},90%,65%,${0.4 + bass * 0.6})`; sg.lineWidth = 2 + bass * 5;
      sg.strokeRect(W / 2 + center.x * H - s, H / 2 - center.y * H - s, s * 2, s * 2);
    }
    // 时间的「回声」：只在鼓点上、在时间此刻所在的位置（跟着 uOff 漂移后的位置）闪一下，之后交给画面带走晕开。
    // 不能每帧在正中补画——残色衰减很慢，正中会积出一个固定不动的「底层时间」，字被拖走后就成了两个时间
    if (beat && sm.energy > 0.05 && drag < 0.5 && !P.kal) {   // 万花筒会把回声镜像折叠成好几个时间，不画
      sg.font = `300 ${Math.round(Math.min(W, H) * 0.2)}px ${TIME_FONT}`;
      sg.textAlign = 'center'; sg.textBaseline = 'middle';
      sg.fillStyle = `hsla(${top.hue},90%,65%,${Math.min(0.14, 0.05 + sm.energy * 0.2) * (1 - drag)})`;
      sg.fillText(hhmm, W / 2 - off.x * W, H / 2 + off.y * H);   // uv 的 y 向上、画布的 y 向下
    }
    drawTimeTex();

    // 4) 导演：鼓点上换运动方式，太久没换也换；参数平滑过渡
    if ((beat && energy > 0.15 && now - sceneAt > 7000) || now - sceneAt > 18000) pickScene(now);
    const k = 1 - Math.pow(0.985, dt);
    for (const key in target) if (key !== 'kal') P[key] += (target[key] - P[key]) * k;
    center.x += (centerT.x - center.x) * k; center.y += (centerT.y - center.y) * k;

    // 5) 反馈 + 显示；声音实时调制运动：鼓点往前冲、中频带转、高频加扭曲、越响残迹留得越久
    gl.bindTexture(gl.TEXTURE_2D, texSplat);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, splat);
    const src = fbos[cur], dst = fbos[1 - cur];
    gl.bindVertexArray(vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.f); gl.viewport(0, 0, W, H);
    gl.useProgram(progFB.p); const u = progFB.u;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.t); gl.uniform1i(u.uPrev, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texSplat); gl.uniform1i(u.uSplat, 1);
    gl.uniform2f(u.uRes, W, H); gl.uniform2f(u.uC, center.x, center.y); gl.uniform1f(u.uT, now / 1000);
    // 所有「每帧变化量」都乘 dt / 取 dt 次幂：帧率高低、偶尔掉帧都不改变运动速度
    // MOTION：整体运动速度（推进 / 旋转 / 漩涡 / 扭曲）的总倍率，调慢让残色被带走得更从容
    const zoom = P.zoom - sm.pulse * 0.012 * (P.zoom < 1.01 ? 1 : -1), md = dt * MOTION;
    gl.uniform1f(u.uZoom, Math.pow(zoom, md));
    gl.uniform1f(u.uRot, P.rot * (0.6 + sm.mid * 1.4) * md);
    gl.uniform1f(u.uSwirl, P.swirl * (0.6 + sm.bass * 1.0) * md);
    gl.uniform1f(u.uSuck, P.suck * (0.6 + sm.bass * 0.8) * md);
    gl.uniform1f(u.uWarp, P.warp * (0.5 + sm.treble * 2) * Math.min(md, 2));
    gl.uniform1f(u.uWarpF, P.warpF);
    gl.uniform1f(u.uMurk, P.murk);
    // 亮度调节器：反馈会自我放大（后退 / 万花筒时尤其明显，实测出现过整屏糊成纯白），
    // 画面平均亮度超过约 0.32 就加快衰减、压低新发射，把画面拉回「有颜色但不过曝」
    hot += (Math.max(0, Math.min(1, (meanL - 0.32) / 0.2)) - hot) * (1 - Math.pow(0.9, dt));
    // FADE：褪色速度倍率（<1 = 残色留得更久）。场景里写的 decay 是「原速」，这里统一放慢
    const decay = 1 - (1 - Math.min(0.985, P.decay + sm.energy * 0.012)) * FADE;
    gl.uniform1f(u.uDecay, Math.pow(decay * (1 - 0.05 * hot), dt));
    gl.uniform1f(u.uLinger, Math.pow((1 - 0.0015 * FADE * 0.5) * (1 - 0.05 * hot), dt));
    gl.uniform1f(u.uGain, 0.85 - 0.65 * hot);
    gl.uniform1f(u.uDiff, Math.min(0.6, 0.22 * dt));
    gl.uniform1f(u.uHue, P.hue * (0.6 + sm.treble * 1.5) * dt);
    gl.uniform1f(u.uTunnel, P.tunnel);
    gl.uniform1f(u.uKal, P.kal || 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    cur = 1 - cur;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
    gl.useProgram(progDS.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, dst.t); gl.uniform1i(progDS.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texText); gl.uniform1i(progDS.u.uText, 1);
    gl.uniform2f(progDS.u.uRes, W, H); gl.uniform1f(progDS.u.uT, now / 1000);
    gl.uniform1f(progDS.u.uFlow, 0.6 + sm.energy * 2.2 + sm.pulse * 1.2);   // 越响字被拉扯得越厉害
    // 拖拽：颜色满（coverage 高）→ drag 约 3 秒升上去，字被扯散、整体沿一个慢慢转向的方向漂走；
    // 颜色少 → drag 约 4 秒落回，漂移量也往回收，字慢慢回到原位、恢复形状
    const want = Math.max(0, Math.min(1, (coverage - 0.35) / 0.4));
    drag += (want - drag) * (1 - Math.pow(want > drag ? 0.995 : 0.996, dt));
    dragDir += 0.003 * dt;
    off.x += Math.cos(dragDir) * drag * 0.0007 * dt; off.y += Math.sin(dragDir) * drag * 0.0005 * dt;
    const back = Math.pow(1 - 0.012 * (1 - drag), dt);
    off.x *= back; off.y *= back;
    const ol = Math.hypot(off.x, off.y); if (ol > 0.14) { off.x *= 0.14 / ol; off.y *= 0.14 / ol; }
    gl.uniform1f(progDS.u.uDrag, drag); gl.uniform2f(progDS.u.uOff, off.x, off.y);
    // 背景：35~50 秒换一种风格，6 秒交叉淡化；色调慢慢追着画面主色走，亮度随音量轻微起伏
    if (!bg.mixing && now - bg.at > bg.hold) { bg.b = (bg.a + 1 + Math.floor(Math.random() * (BG_COUNT - 1))) % BG_COUNT; bg.mixing = true; bg.mix = 0; }
    if (bg.mixing) {
      bg.mix = Math.min(1, bg.mix + dt * 16.7 / 6000);
      if (bg.mix >= 1) { bg.a = bg.b; bg.mix = 0; bg.mixing = false; bg.at = now; bg.hold = rnd(35000, 50000); }
    }
    bg.hue += ((((top.hue / 360 - bg.hue) % 1 + 1.5) % 1) - 0.5) * 0.002 * dt;
    bg.hue = (bg.hue + 1) % 1;
    gl.uniform1f(progDS.u.uBgA, bg.a); gl.uniform1f(progDS.u.uBgB, bg.b);
    gl.uniform1f(progDS.u.uBgMix, bg.mix * bg.mix * (3 - 2 * bg.mix));
    gl.uniform1f(progDS.u.uBgHue, bg.hue); gl.uniform1f(progDS.u.uBgE, 0.75 + sm.energy * 0.9);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 每 10 帧量一次颜色覆盖率（缩到 48×27 读回，开销可忽略）
    if (++frameN % 10 === 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, meas.f); gl.viewport(0, 0, MW, MH);
      gl.useProgram(progMS.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, dst.t); gl.uniform1i(progMS.u.uTex, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, MW, MH, gl.RGBA, gl.UNSIGNED_BYTE, measBuf);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      let n = 0, sum = 0;
      for (let i = 0; i < measBuf.length; i += 4) { const l = measBuf[i] * 0.3 + measBuf[i + 1] * 0.5 + measBuf[i + 2] * 0.2; sum += l; if (l > 18) n++; }
      coverage = n / (MW * MH); meanL = sum / (MW * MH) / 255;
    }
  }

  /* ---------- 进出 ---------- */
  async function enter() {
    if (on || entering) return;
    entering = true;
    if (!await desk.desktopClear()) { entering = false; return; }
    if (!overlay) build();
    if (!initGL()) { entering = false; return; }
    fbos.forEach(f => { gl.deleteTexture(f.t); gl.deleteFramebuffer(f.f); }); fbos = []; W = H = 0;   // 每次进入都从黑寂开始
    resetAgents(); bassHist = []; beatPulse = 0; last = 0;
    drag = 0; dragDir = rnd(0, 6.28); off = { x: 0, y: 0 }; coverage = 0; meanL = 0; hot = 0; frameN = 0;
    bg = { a: Math.floor(Math.random() * BG_COUNT), b: 0, mix: 0, mixing: false, at: performance.now(), hold: rnd(35000, 50000), hue: Math.random() };
    P = { ...SCENES.forward }; target = { ...SCENES.forward }; sceneName = 'forward'; sceneAt = performance.now(); center = { x: 0, y: 0 }; centerT = { x: 0, y: 0 };
    sm = { bass: 0, mid: 0, treble: 0, energy: 0, pulse: 0 };
    tickClock(); clockT = setInterval(tickClock, 1000);
    await openAudio();
    if (!enabled) { entering = false; clearInterval(clockT); closeAudio(); return; }   // 等声音的这一会儿被关掉了
    on = true; entering = false; stoppedAt = 0;
    document.body.classList.add('immersive');
    overlay.classList.add('show');
    desk.taskbar(true);
    cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
  }
  function exit() {
    if (!on) return;
    on = false;
    document.body.classList.remove('immersive');
    overlay.classList.remove('show');
    desk.taskbar(false);
    clearInterval(clockT);
    setTimeout(() => {   // 等淡出完再停
      if (on) return;
      cancelAnimationFrame(raf); closeAudio();
    }, 900);
  }

  // 任何操作：记时间；沉浸中动鼠标超过一点点 / 按键 / 点击 / 滚轮就退出
  const poke = () => { lastInput = Date.now(); if (on) exit(); };
  addEventListener('pointerdown', poke, true);
  addEventListener('keydown', poke, true);
  addEventListener('wheel', poke, { capture: true, passive: true });
  addEventListener('pointermove', e => {
    if (lastMove && Math.hypot(e.clientX - lastMove.x, e.clientY - lastMove.y) < MOVE_PX) return;
    const first = !lastMove; lastMove = { x: e.clientX, y: e.clientY };
    if (!first) poke();
  }, true);
  addEventListener('beforeunload', () => { if (on) desk.taskbar(false); });

  desk.on('media', s => { media = s; });
  desk.mediaGet().then(s => { if (s) media = s; });
  desk.getConfig().then(c => { enabled = !c || c.immersive !== false; });
  desk.on('immersive', v => { enabled = !!v; if (!v) exit(); });

  let checkN = 0;
  setInterval(async () => {
    const editing = document.body.classList.contains('edit');
    if (on) {
      // 音乐停了 3 秒、进了编辑态、或桌面被别的窗口盖住 → 退出（被盖住时没必要继续画）。
      // 查窗口要枚举一遍系统窗口，3 秒查一次就够
      if (!media.playing || media.type !== 'music') stoppedAt = stoppedAt || Date.now(); else stoppedAt = 0;
      const covered = ++checkN % 3 === 0 && !(await desk.desktopClear());
      if (editing || (stoppedAt && Date.now() - stoppedAt > 3000) || covered) { lastInput = Date.now(); exit(); }
      return;
    }
    if (!enabled || editing || document.hidden || !media.playing || media.type !== 'music') return;   // 只认明确是音乐的，「未知」不算
    if (Date.now() - lastInput >= IDLE_MS) enter();
  }, 1000);
})();
