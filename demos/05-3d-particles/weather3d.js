import * as THREE from 'three';

const W = 420, H = 560;
const DPR = Math.min(window.devicePixelRatio || 1, 2);
const scenes = [];
let started = false, fpsFrames = 0, fpsT0 = 0, fpsDone = false;

/* ---------- 公共：相机 / 混合 / 全屏背景 ---------- */
const PREMUL = m => { m.side = THREE.DoubleSide; m.transparent = true; m.depthTest = false; m.depthWrite = false;
  m.blending = THREE.CustomBlending; m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor; return m; };

const NOISE = `
float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ float a=.5,s=0.; for(int i=0;i<4;i++){ s+=a*vn(p); p=p*2.03+7.1; a*=.5; } return s; }
`;

function makeCamera() {
  const cam = new THREE.PerspectiveCamera(55, W / H, 0.1, 120);
  cam.position.set(0, 1.8, 7);
  cam.lookAt(0, 3.4, -10);
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  return cam;
}
function horizonNdcY(cam) {
  return new THREE.Vector3(0, 0, -1000).project(cam).y;
}
function backdrop(frag, uniforms) {
  const m = PREMUL(new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `varying vec2 vUv; void main(){ vUv=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }`,
    fragmentShader: `precision highp float; varying vec2 vUv; uniform float uTime, uAsp, uHy, uFlash;\n${NOISE}\n${frag}`,
  }));
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
  mesh.frustumCulled = false; mesh.renderOrder = -10;
  return mesh;
}

/* 实例化 billboard 几何：quad + 每实例随机属性 */
function instancedQuad(n) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const off = new Float32Array(n * 3), rnd = new Float32Array(n * 4);
  for (let i = 0; i < n * 3; i++) off[i] = Math.random();
  for (let i = 0; i < n * 4; i++) rnd[i] = Math.random();
  g.setAttribute('aOff', new THREE.InstancedBufferAttribute(off, 3));
  g.setAttribute('aRnd', new THREE.InstancedBufferAttribute(rnd, 4));
  g.instanceCount = n;
  return g;
}
const DEPTH_FIT = `
// 把 0..1 的随机数映射到视锥内：d=离相机距离
vec3 fitPos(vec3 o, float dNear, float dFar, float pw){
  float d = mix(dNear, dFar, pow(o.z, pw));
  float hw = d*0.50+0.6;
  return vec3((o.x*2.-1.)*hw, 0., 7.-d);
}`;

/* ---------- 云纹理（程序化 fbm） ---------- */
const cloudCache = [];
function cloudTexture(seed) {
  if (cloudCache[seed]) return cloudCache[seed];
  const w = 384, h = 192;
  const perm = new Float32Array(1024); let s = seed * 9301 + 49297;
  for (let i = 0; i < 1024; i++) { s = (s * 9301 + 49297) % 233280; perm[i] = s / 233280; }
  const lat = (x, y) => perm[((x & 31) * 32 + (y & 31)) & 1023];
  const vn = (x, y) => { const xi = Math.floor(x), yi = Math.floor(y); let fx = x - xi, fy = y - yi;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    const a = lat(xi, yi), b = lat(xi + 1, yi), c = lat(xi, yi + 1), d = lat(xi + 1, yi + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy; };
  const fbm = (x, y) => { let a = .5, t = 0; for (let i = 0; i < 5; i++) { t += a * vn(x, y); x = x * 2.05 + 3.1; y = y * 2.05 + 1.7; a *= .5; } return t; };
  const dens = new Float32Array(w * h);
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x / w, v = y / h, nx = (u - .5) * 2, ny = (v - .55) * 2.3;
    const m = Math.max(0, 1 - (nx * nx * .8 + ny * ny * 1.0));
    const n = fbm(u * 5 + seed * 3.3, v * 3.2 + seed);
    dens[y * w + x] = sm(.2, .9, n * .75 + m * .62 - .12) * sm(0, .25, m);
  }
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, d = dens[i];
    const up = dens[Math.max(0, y - 9) * w + Math.min(w - 1, x + 4)], up2 = dens[Math.max(0, y - 20) * w + Math.min(w - 1, x + 9)];
    let lit = .5 + 3.0 * (d - up) + 1.5 * (d - up2) - .25 * (y / h - .5);
    lit = Math.min(1, Math.max(0, lit));
    const k = lit * lit * (3 - 2 * lit);
    img.data[i * 4] = 70 + 175 * k; img.data[i * 4 + 1] = 82 + 165 * k; img.data[i * 4 + 2] = 104 + 145 * k;
    img.data[i * 4 + 3] = Math.min(255, d * 255 * 1.05);
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return (cloudCache[seed] = tex);
}

/* ================= SUNNY ================= */
function buildSunny(scene, cam, U) {
  const sun = [0.66, 0.86];
  const uSun = { value: new THREE.Vector2(sun[0], sun[1]) };
  scene.add(backdrop(`
    uniform vec2 uSun;
    float ghost(vec2 p, vec2 c, float r, float soft){ float d=length(p-c)/r; return smoothstep(1.,1.-soft,d); }
    void main(){
      vec2 p=(vUv*2.-1.)*vec2(uAsp,1.); vec2 s=uSun*vec2(uAsp,1.); vec2 d=p-s; float r=length(d);
      float ang=atan(d.y,d.x);
      float core=exp(-r*r*14.)*1.4 + exp(-r*2.2)*.5;
      float rays=pow(fbm(vec2(ang*5.+uTime*.04,1.3)),2.2)*2.2+pow(fbm(vec2(ang*11.-uTime*.03,4.)),3.)*1.4;
      rays*=exp(-r*1.15)*smoothstep(.0,.35,r);
      vec3 col=vec3(1.,.78,.42)*(core+rays*.8);
      col+=vec3(1.,.95,.8)*exp(-r*r*120.)*2.;
      float hz=exp(-pow((vUv.y*2.-1.-uHy)*2.4,2.))*.35+smoothstep(.5,0.,vUv.y)*.35;
      col+=vec3(1.,.66,.3)*hz*.6;
      vec2 ax=-s;
      for(int i=0;i<4;i++){ float k=.55+float(i)*.55; vec2 c=s+ax*k; float sz=.07+float(i)*.045;
        float g=ghost(p,c,sz,.5)*.10; vec3 tint=i==1?vec3(.5,.8,1.):i==2?vec3(1.,.6,.3):vec3(1.,.85,.5);
        col+=tint*g*(.6+.4*sin(uTime*.4+float(i))); }
      float a=clamp(max(max(col.r,col.g),col.b),0.,.8);
      gl_FragColor=vec4(col*.62,a*.6);
    }`, { ...U, uSun }));

  const mat = PREMUL(new THREE.ShaderMaterial({
    uniforms: { ...U, uSun },
    vertexShader: `${DEPTH_FIT}
      attribute vec3 aOff; attribute vec4 aRnd; uniform float uTime; uniform vec2 uSun; uniform float uAsp;
      varying vec2 vUv; varying float vTw, vDetail, vSun, vD;
      void main(){
        vec3 p=fitPos(aOff,1.6,34.,1.35); float d=7.-p.z;
        p.y=.3+aOff.y*(d*.75+2.6);
        float t=uTime*(.4+aRnd.x*.5);
        p.x+=sin(t+aRnd.y*6.28)*.45+sin(t*.37+aRnd.w*9.)*.3;
        p.y+=sin(t*.8+aRnd.w*6.28)*.35+uTime*.06*aRnd.z;
        float hh=d*.75+2.6; p.y=.3+mod(p.y-.3,hh);
        float sz=(.012+aRnd.z*aRnd.z*.05)*(d<6.?1.+(6.-d)*.5:1.);
        vec4 mv=viewMatrix*vec4(p,1.);
        vec4 c=projectionMatrix*mv; vec2 nd=c.xy/c.w;
        vSun=exp(-distance(nd*vec2(uAsp,1.),uSun*vec2(uAsp,1.))*1.1);
        vTw=.5+.5*sin(uTime*(.8+aRnd.w*2.5)+aRnd.y*40.);
        vD=d; vDetail=sz*projectionMatrix[1][1]/c.w*${(H / 2).toFixed(1)};
        mv.xy+=position.xy*sz; vUv=position.xy;
        gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader: `precision highp float; varying vec2 vUv; varying float vTw,vDetail,vSun,vD;
      void main(){
        float r=length(vUv); if(r>1.) discard;
        float bok=smoothstep(4.,12.,vDetail);
        float soft=exp(-r*r*5.5);
        float disc=smoothstep(1.,.78,r)*.30+smoothstep(.85,1.,r)*smoothstep(1.,.9,r)*.35;
        float a=mix(soft,disc,bok);
        a*=mix(.55,1.6,vTw)*(.35+1.4*vSun)*exp(-vD*.028)*smoothstep(1.,2.5,vD);
        a*=mix(1.,.55,bok);
        vec3 col=mix(vec3(1.,.88,.62),vec3(1.,.72,.36),bok+(1.-vSun)*.3);
        gl_FragColor=vec4(col*a,a*.5);
      }`,
  }));
  const dust = new THREE.Mesh(instancedQuad(520), mat); dust.frustumCulled = false; dust.renderOrder = 5;
  scene.add(dust);
  return t => { cam.position.x = Math.sin(t * .15) * .4; cam.lookAt(0, 3.4, -10); };
}

/* ================= CLOUDY ================= */
function buildCloudy(scene, cam, U) {
  scene.add(backdrop(`
    void main(){
      float y=vUv.y;
      vec3 c=mix(vec3(.62,.68,.76),vec3(.09,.12,.17),smoothstep(.15,1.,y));
      float hz=exp(-pow((y*2.-1.-uHy)*2.2,2.));
      c=mix(c,vec3(.85,.9,.97),hz*.35);
      float a=mix(.12,.34,smoothstep(.4,1.,y))+hz*.12;
      gl_FragColor=vec4(c*a,a);
    }`, U));
  const layers = [];
  const N = 16;
  for (let i = 0; i < N; i++) {
    const f = i / (N - 1);
    const z = 3 - f * 70;
    const d = 7 - z;
    const sc = 6 + f * 30 + Math.random() * 5;
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({
      map: cloudTexture(1 + (i % 4)), transparent: true, depthWrite: false, depthTest: false, fog: false,
      opacity: 0.0, color: new THREE.Color().setScalar(0.78 + f * 0.22),
    }));
    spr.scale.set(sc * 1.9, sc, 1);
    const hw = d * 0.7 + 8;
    spr.position.set((Math.random() * 2 - 1) * hw, 3.2 + (Math.random() * 1.7 - 0.55) * d * 0.5 + f * 2, z);
    spr.userData = { hw, speed: (0.12 + (1 - f) * 0.5) * (0.6 + Math.random() * .8), base: 0.50 + (1 - f) * 0.2 + Math.random() * .12, f };
    scene.add(spr); layers.push(spr);
  }
  let lastT = 0;
  return t => {
    const dt = Math.min(0.05, t - lastT || 0.016); lastT = t;
    for (const s of layers) {
      const u = s.userData;
      const span = u.hw * 2 + s.scale.x;
      let x = s.position.x + dt * u.speed;
      if (x > u.hw + s.scale.x * .5) x -= span;
      s.position.x = x;
      const e = Math.min(1, Math.max(0, 1 - Math.abs(x) / (u.hw + s.scale.x * .5)));
      s.material.opacity = u.base * Math.min(1, e * 2.2) * (1 - u.f * .25);
    }
    cam.position.x = Math.sin(t * .12) * .9;
    cam.lookAt(Math.sin(t * .12) * .3, 3.4, -10);
  };
}

/* ================= RAIN ================= */
function buildRain(scene, cam, U, state) {
  scene.add(backdrop(`
    uniform float uFlashX;
    void main(){
      float y=vUv.y; float x=vUv.x;
      vec3 c=mix(vec3(.30,.36,.45),vec3(.04,.06,.11),smoothstep(.1,.95,y));
      float hz=exp(-pow((y*2.-1.-uHy)*2.0,2.));
      c+=vec3(.25,.30,.38)*hz*.8;
      float m=fbm(vec2(x*3.+uTime*.05,y*2.5-uTime*.02))*fbm(vec2(x*2.-uTime*.03,y*4.+3.));
      float a=mix(.30,.55,smoothstep(.2,1.,y))+m*.5*smoothstep(.3,.9,y);
      c*=(.7+m*.9);
      float fl=uFlash*exp(-pow((x-uFlashX)*2.2,2.))*(.6+.8*fbm(vec2(x*5.,y*6.)))*smoothstep(.35,.9,y);
      c+=vec3(.7,.78,1.)*fl*1.2; a+=fl*.5;
      c+=vec3(.5,.55,.7)*uFlash*.25;
      gl_FragColor=vec4(c*a,a);
    }`, { ...U, uFlashX: state.flashX }));

  const streak = PREMUL(new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: `${DEPTH_FIT}
      attribute vec3 aOff; attribute vec4 aRnd; uniform float uTime; uniform float uAsp;
      varying vec2 vUv; varying float vA;
      void main(){
        vec3 p=fitPos(aOff,1.2,30.,1.5); float d=7.-p.z;
        float Hh=3.5+d*.75; float sp=15.+aRnd.x*7.;
        float y=fract(aOff.y-uTime*sp/Hh*(.8+.2*aRnd.y))*Hh;
        float slant=-.12; p.x+=slant*y; p.y=y;
        float len=sp*.045*(.8+aRnd.z*.5);
        vec3 tail=p+vec3(-slant,1.,0.)*len;
        mat4 vp=projectionMatrix*viewMatrix;
        vec4 c0=vp*vec4(p,1.), c1=vp*vec4(tail,1.);
        vec2 n0=c0.xy/c0.w, n1=c1.xy/c1.w;
        vec2 dd=(n1-n0)*vec2(uAsp,1.); vec2 dir=length(dd)>1e-5?normalize(dd):vec2(0.,1.);
        vec2 nr=vec2(-dir.y,dir.x)/vec2(uAsp,1.);
        vec4 c=mix(c0,c1,position.y*.5+.5);
        float wd=(.006+aRnd.w*.006);
        c.xy+=nr*position.x*max(wd*projectionMatrix[1][1],.0026*c.w);
        gl_Position=c;
        vUv=vec2(position.x,position.y*.5+.5);
        vA=(.3+.6*aRnd.w)*exp(-d*.04)*smoothstep(1.5,5.,d)*(.55+.45*smoothstep(4.,14.,d));
      }`,
    fragmentShader: `precision highp float; varying vec2 vUv; varying float vA; uniform float uFlash;
      void main(){
        float e=smoothstep(1.,.15,abs(vUv.x)); float tl=mix(1.,.05,pow(vUv.y,.8));
        float a=e*tl*vA*.8; vec3 col=mix(vec3(.72,.82,.95),vec3(1.),uFlash);
        a*=1.+uFlash*1.5;
        gl_FragColor=vec4(col*a,a*.7);
      }`,
  }));
  const rain = new THREE.Mesh(instancedQuad(1700), streak);
  rain.frustumCulled = false; rain.renderOrder = 5; scene.add(rain);

  const rip = PREMUL(new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: `
      attribute vec3 aOff; attribute vec4 aRnd; uniform float uTime;
      varying vec2 vUv; varying float vP, vA;
      float hh(float n){ return fract(sin(n*91.3458)*47453.5453); }
      void main(){
        float rate=.55+aRnd.x*.5; float ph=uTime*rate+aOff.x*10.;
        float cyc=floor(ph); vP=fract(ph);
        float s=aOff.y*100.+cyc*7.13;
        float d=mix(3.2,26.,pow(hh(s),1.25)); float hw=d*.5+.6;
        vec3 c=vec3((hh(s+1.7)*2.-1.)*hw,.02,7.-d);
        float size=.35+aRnd.z*.3+d*.025;
        vec3 p=c+vec3(position.x*size,0.,position.y*size);
        vUv=position.xy; vA=exp(-d*.05)*(.6+aRnd.w*.6);
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
      }`,
    fragmentShader: `precision highp float; varying vec2 vUv; varying float vP, vA; uniform float uFlash;
      void main(){
        float r=length(vUv); float rad=vP*.95;
        float ring=exp(-pow((r-rad)/(.05+.04*vP),2.));
        float ring2=exp(-pow((r-rad*.62)/.04,2.))*.5*step(.15,vP);
        float fade=pow(1.-vP,1.6);
        float splash=exp(-r*r*60.)*smoothstep(.2,0.,vP)*1.2;
        float a=(ring+ring2)*fade*.75+splash;
        a*=vA*(1.+uFlash*2.); a=min(a,1.);
        gl_FragColor=vec4(vec3(.78,.88,1.)*a,a*.55);
      }`,
  }));
  const ripples = new THREE.Mesh(instancedQuad(110), rip);
  ripples.frustumCulled = false; ripples.renderOrder = 4; scene.add(ripples);

  const wet = backdrop(`
    void main(){
      float y=vUv.y*2.-1.; float g=smoothstep(uHy,uHy-.9,y);
      float a=g*(.14+uFlash*.3);
      float n=fbm(vec2(vUv.x*8.,y*14.-uTime*.1));
      a*=.6+n*.8;
      gl_FragColor=vec4(vec3(.5,.6,.78)*a,a);
    }`, U);
  wet.renderOrder = -8; scene.add(wet);
  return t => { cam.position.x = Math.sin(t * .15) * .3; cam.lookAt(0, 3.4, -10); };
}

/* ================= SNOW ================= */
function buildSnow(scene, cam, U) {
  scene.add(backdrop(`
    void main(){
      float y=vUv.y; float yy=y*2.-1.;
      vec3 c=mix(vec3(.62,.72,.86),vec3(.08,.12,.22),smoothstep(.1,.95,y));
      float hz=exp(-pow((yy-uHy)*1.8,2.));
      c+=vec3(.5,.58,.7)*hz*.8;
      float below=smoothstep(uHy+.02,uHy-.6,yy);
      float n=fbm(vec2(vUv.x*6.,yy*10.));
      c=mix(c,vec3(.86,.92,1.)*(.8+.3*n),below*.7);
      float a=mix(.2,.42,smoothstep(.5,1.,y))*(1.-below)+below*(.5+.25*(-yy+uHy));
      a+=hz*.12;
      gl_FragColor=vec4(c*a,a);
    }`, U));
  const flake = PREMUL(new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: `${DEPTH_FIT}
      attribute vec3 aOff; attribute vec4 aRnd; uniform float uTime;
      varying vec2 vUv; varying float vA, vRot, vDetail, vBlur;
      void main(){
        vec3 p=fitPos(aOff,1.3,26.,1.7); float d=7.-p.z;
        float Hh=3.+d*.8; float sp=.55+aRnd.x*.7;
        float y=fract(aOff.y-uTime*sp/Hh)*Hh;
        float hw=d*.5+.6;
        float xx=(aOff.x*2.-1.)*hw + uTime*.45*(.6+aRnd.y*.6) + sin(uTime*.7*(.5+aRnd.z)+aRnd.w*20.)*.35 + sin(y*.9+aRnd.y*9.)*.25;
        p.x=mod(xx+hw,hw*2.)-hw; p.y=y;
        float sz=(.018+aRnd.z*aRnd.z*.05)*(.8+aRnd.w*.5);
        vec4 mv=viewMatrix*vec4(p,1.);
        vec4 c=projectionMatrix*mv;
        vDetail=sz*projectionMatrix[1][1]/c.w*${(H / 2).toFixed(1)};
        vBlur=smoothstep(3.5,1.4,d)+smoothstep(20.,28.,d)*.6;
        float ang=uTime*(aRnd.x-.5)*1.6+aRnd.y*6.28;
        vRot=ang; vUv=position.xy;
        mv.xy+=position.xy*sz*1.15;
        vA=(.55+.45*aRnd.w)*exp(-d*.03)*smoothstep(1.,2.2,d)*smoothstep(0.,.5,y);
        gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader: `precision highp float; varying vec2 vUv; varying float vA,vRot,vDetail,vBlur;
      float seg(vec2 p, vec2 a, vec2 b){ vec2 pa=p-a, ba=b-a; float h=clamp(dot(pa,ba)/dot(ba,ba),0.,1.); return length(pa-ba*h); }
      void main(){
        float r=length(vUv); if(r>1.) discard;
        float soft=exp(-r*r*4.5);
        float a=soft;
        float cry=smoothstep(5.,11.,vDetail)*(1.-vBlur);
        if(cry>0.){
          float an=atan(vUv.y,vUv.x)+vRot; float sec=1.0471976;
          an=abs(mod(an+sec*.5,sec)-sec*.5);
          vec2 k=r*vec2(cos(an),sin(an));
          float w=.075;
          float arm=smoothstep(w,.0,seg(k,vec2(0.),vec2(.88,0.)));
          float b1=smoothstep(w*.9,0.,seg(k,vec2(.5,0.),vec2(.72,.2)));
          float b2=smoothstep(w*.8,0.,seg(k,vec2(.28,0.),vec2(.42,.13)));
          float hex=smoothstep(w,0.,abs(r-.2))*.25;
          float crys=max(max(arm,b1),max(b2,hex));
          a=mix(soft*.5,max(crys,soft*.45),cry);
        } else {
          a=mix(soft,smoothstep(1.,.6,r)*.35+soft*.3,vBlur);
        }
        a*=vA*mix(1.,.6,vBlur);
        vec3 col=mix(vec3(.93,.96,1.),vec3(.8,.9,1.),vBlur);
        gl_FragColor=vec4(col*a,a*.85);
      }`,
  }));
  const flakes = new THREE.Mesh(instancedQuad(1500), flake); flakes.frustumCulled = false; flakes.renderOrder = 5; scene.add(flakes);

  const sp = PREMUL(new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: `${DEPTH_FIT}
      attribute vec3 aOff; attribute vec4 aRnd; uniform float uTime; varying vec2 vUv; varying float vA;
      void main(){
        vec3 p=fitPos(aOff,3.,24.,1.1); float d=7.-p.z; p.y=.02;
        float ph=uTime*(.5+aRnd.x*.9)+aRnd.y*30.;
        float tw=pow(max(0.,sin(ph)),10.);
        float sz=(.014+aRnd.z*.022)*(1.+d*.05);
        vec4 mv=viewMatrix*vec4(p,1.); mv.xy+=position.xy*sz*3.;
        vUv=position.xy; vA=tw*exp(-d*.03)*1.3;
        gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader: `precision highp float; varying vec2 vUv; varying float vA;
      void main(){ float r=length(vUv);
        float star=exp(-abs(vUv.x)*14.)*exp(-abs(vUv.y)*2.5)+exp(-abs(vUv.y)*14.)*exp(-abs(vUv.x)*2.5);
        float a=(exp(-r*r*14.)+star*.8)*vA; a=min(a,1.);
        gl_FragColor=vec4(vec3(.85,.93,1.)*a,a*.7); }`,
  }));
  const sparkle = new THREE.Mesh(instancedQuad(420), sp); sparkle.frustumCulled = false; sparkle.renderOrder = 4; scene.add(sparkle);
  return t => { cam.position.x = Math.sin(t * .15) * .25; cam.lookAt(0, 3.4, -10); };
}

/* ================= mount / 主循环 ================= */
window.DEMO = {
  name: '05 3D 纵深粒子（three.js 透视相机 · 近大远小 · 速度拉伸雨丝 · 地面涟漪）',
  mount(el, kind) {
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, premultipliedAlpha: true });
    renderer.setPixelRatio(DPR); renderer.setSize(W, H); renderer.setClearColor(0x000000, 0);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene(), cam = makeCamera();
    const U = { uTime: { value: 0 }, uAsp: { value: W / H }, uHy: { value: horizonNdcY(cam) }, uFlash: { value: 0 } };
    const state = { flashX: { value: .5 }, seq: [], next: 0 };
    let extra = null;
    if (kind === 'sunny') extra = buildSunny(scene, cam, U);
    else if (kind === 'cloudy') extra = buildCloudy(scene, cam, U);
    else if (kind === 'rain') extra = buildRain(scene, cam, U, state);
    else extra = buildSnow(scene, cam, U);
    scenes.push({ renderer, scene, cam, U, kind, state, extra });
    if (!started) { started = true; fpsT0 = performance.now(); requestAnimationFrame(loop); }
  },
};

function lightning(s, t) {
  const st = s.state;
  if (!st.next) st.next = t + 1.5;
  if (t > st.next) {
    st.flashX.value = .15 + Math.random() * .7;
    st.seq = [[0, 1], [.09, .15], [.16, .9], [.32, .1], [.42, .55]].map(([dt, v]) => [t + dt, v]);
    st.next = t + 3.5 + Math.random() * 5;
  }
  let f = 0;
  for (const [ts, v] of st.seq) { const k = t - ts; if (k >= 0 && k < .3) f = Math.max(f, v * Math.exp(-k * 9)); }
  s.U.uFlash.value = f;
}

function loop(now) {
  requestAnimationFrame(loop);
  const t = now / 1000;
  fpsFrames++;
  if (!fpsDone && now - fpsT0 > 3000) { fpsDone = true; console.log('FPS ' + (fpsFrames / ((now - fpsT0) / 1000)).toFixed(1)); }
  for (const s of scenes) {
    s.U.uTime.value = t;
    if (s.kind === 'rain') lightning(s, t);
    if (s.extra) s.extra(t);
    s.renderer.render(s.scene, s.cam);
  }
}
