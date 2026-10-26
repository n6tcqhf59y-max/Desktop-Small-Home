/* 天气动态背景：「玻璃窗上的天气」WebGL2 着色器（由 demos/11-glass-all 移植）。
 * 玻璃后面是用户当前的壁纸，按天气叠加天空/太阳/云/雾/折射水珠/闪电/雪花。 */
/* global desk */
const VS = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;

const FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uRes;
uniform float uTime;
uniform float uForceBolt;
uniform int uKind;   // 0 sunny 1 night 2 partly 3 cloudy 4 fog 5 drizzle 6 rain 7 thunder 8 snow
uniform float uOff;  // wallpaper x offset
uniform float uSky;  // 1: procedural sky above horizon
uniform float uHor;  // horizon y (uv units, y up)
uniform float uV0;   // wallpaper v at horizon
uniform float uSy;   // wallpaper scale (image-height per uv unit)
uniform vec3 uDrops; // static, layer1, layer2
uniform vec2 uKeep;  // layer1 / layer2 keep fraction
uniform float uSpeed;
out vec4 o;

#define S(a,b,t) smoothstep(a,b,t)
float T, gFlash, gBolt, gSeed, gSunI;
const vec2 SP = vec2(.19,.27);

vec3 N13(float p){
  vec3 p3 = fract(vec3(p) * vec3(.1031,.11369,.13787));
  p3 += dot(p3, p3.yzx + 19.19);
  return fract(vec3((p3.x+p3.y)*p3.z, (p3.x+p3.z)*p3.y, (p3.y+p3.z)*p3.x));
}
float N(float t){ return fract(sin(t*12345.564)*7658.76); }
float Saw(float b,float t){ return S(0.,b,t)*S(1.,b,t); }
float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ float a=.5,s=0.; for(int i=0;i<5;i++){ s+=a*vn(p); p=p*2.03+vec2(17.,9.); a*=.5;} return s; }
float fbm3(vec2 p){ float a=.5,s=0.; for(int i=0;i<3;i++){ s+=a*vn(p); p=p*2.03+vec2(17.,9.); a*=.5;} return s; }

// ---------- rain drops (Heartfelt). uv is y-UP, so features slide DOWN the screen ----------
vec2 DropLayer2(vec2 uv, float t, float keep){
  vec2 UV=uv;
  uv.y += t*.75;
  vec2 a=vec2(6.,1.);
  vec2 grid=a*2.;
  vec2 id=floor(uv*grid);
  float colShift=N(id.x);
  uv.y+=colShift;
  id=floor(uv*grid);
  vec3 n=N13(id.x*35.2+id.y*2376.1);
  if(fract(n.y*91.7)>keep) return vec2(0.);
  vec2 st=fract(uv*grid)-vec2(.5,0);
  float x=n.x-.5;
  float y=UV.y*20.;
  float wiggle=sin(y+sin(y));
  x+=wiggle*(.5-abs(x))*(n.z-.5);
  x*=.7;
  float ti=fract(t+n.z);
  y=(Saw(.85,ti)-.5)*.9+.5;
  vec2 p=vec2(x,y);
  float d=length((st-p)*a.yx);
  float mainDrop=S(.4,.0,d);
  float r=sqrt(S(1.,y,st.y));
  float cd=abs(st.x-x);
  float trail=S(.23*r,.15*r*r,cd);
  float trailFront=S(-.02,.02,st.y-y);
  trail*=trailFront*r*r;
  y=UV.y;
  y=fract(y*10.)+(st.y-.5);
  float dd=length(st-vec2(x,y));
  float droplets=S(.3,0.,dd);
  float m=mainDrop+droplets*r*trailFront;
  return vec2(m,trail);
}
float StaticDrops(vec2 uv,float t){
  uv*=40.;
  vec2 id=floor(uv);
  uv=fract(uv)-.5;
  vec3 n=N13(id.x*107.45+id.y*3543.654);
  vec2 p=(n.xy-.5)*.7;
  float d=length(uv-p);
  float fade=Saw(.025,fract(t+n.z));
  return S(.3,0.,d)*fract(n.z*10.)*fade;
}
vec2 Drops(vec2 uv,float t){
  float m1=StaticDrops(uv,t)*uDrops.x;
  vec2 m2=DropLayer2(uv,t,uKeep.x)*uDrops.y;
  vec2 m3=DropLayer2(uv*1.85,t,uKeep.y)*uDrops.z;
  float c=S(.3,1.,m1+m2.x+m3.x);
  return vec2(c,max(m2.y,m3.y));
}

// ---------- falling snow (y-up: pattern slides down) ----------
float snowLayer(vec2 uv,float t,float scale,float speed,float sz,float soft){
  uv*=scale; uv.y+=t*speed; uv.x+=sin(t*.5+uv.y*.8+scale)*.35+t*.04*speed;
  vec2 id=floor(uv); vec2 f=fract(uv)-.5;
  vec3 n=N13(id.x*13.1+id.y*71.7+scale);
  vec2 p=(n.xy-.5)*.55;
  float d=length(f-p);
  return S(sz,sz*soft,d)*step(.3,n.z);
}

vec2 flake(vec2 p,float t,float scale,float speed,float sz,float soft,float hexa){
  vec2 uv=p*scale; uv.y+=t*speed; uv.x+=sin(t*.6+uv.y*.7+scale)*.3+t*.05*speed;
  vec2 id=floor(uv); vec2 f=fract(uv)-.5;
  vec3 n=N13(id.x*13.1+id.y*71.7+scale);
  if(n.z<.3) return vec2(0.);
  vec2 d=f-(n.xy-.5)*.55;
  float r=length(d);
  float al=S(sz,sz*soft,r);
  if(hexa>.5&&n.x>.45){
    float a=atan(d.y,d.x)+n.y*6.28;
    float arm=pow(max(cos(6.*a),0.),10.);
    float star=S(sz*1.25,sz*.15,r)*arm+S(sz*.4,sz*.12,r);
    al=max(al*.55,clamp(star,0.,1.));
  }
  float halo=S(sz*1.7,sz*.9,r);
  return vec2(al,halo);
}

// ---------- lightning ----------
float segd(vec2 p,vec2 a,vec2 b){ vec2 pa=p-a,ba=b-a; float h=clamp(dot(pa,ba)/dot(ba,ba),0.,1.); return length(pa-ba*h); }
vec2 boltPt(float s,float i,float yE){
  float t=i/11.;
  float jx=(h21(vec2(s*7.1,i))-.5)*.16*sin(t*3.14159+.3);
  float x0=(h21(vec2(s,1.))-.5)*.5, x1=x0+(h21(vec2(s,2.))-.5)*.3;
  return vec2(mix(x0,x1,t)+jx, mix(.62,yE,t)+(h21(vec2(s*3.3,i+9.))-.5)*.02);
}
vec2 lightning(vec2 p,float lod){
  float yE=uHor-.02;
  float dm=9.;
  vec2 a=boltPt(gSeed,0.,yE);
  for(int i=0;i<11;i++){
    vec2 b=boltPt(gSeed,float(i+1),yE);
    dm=min(dm,segd(p,a,b)); a=b;
  }
  float db=9.;
  for(int k=0;k<2;k++){
    float si=(k==0)?3.:6.;
    vec2 a0=boltPt(gSeed,si,yE);
    float dir=(k==0)?-1.:1.; if(h21(vec2(gSeed,float(k)+5.))>.5) dir=-dir;
    vec2 pa=a0;
    for(int j=1;j<=5;j++){
      vec2 pb=a0+vec2(dir*float(j)*.045+(h21(vec2(gSeed+float(k),float(j)))-.5)*.07, -float(j)*.065);
      db=min(db,segd(p,pa,pb)); pa=pb;
    }
  }
  float w=.0035+lod*.0025;
  float core=S(w,0.,dm)+S(w*.8,0.,db)*.7;
  float glow=exp(-dm*22.)*.55+exp(-db*30.)*.2+exp(-dm*6.)*.15;
  return vec2(core,glow/(1.+lod*.5));
}

// ---------- sky ----------
vec3 skyCol(vec2 p,float lod){
  float hy=clamp((p.y-uHor)/(.5-uHor),0.,1.);
  vec3 top,hor,litC,shC; float cover;
  if(uKind==0){top=vec3(.02,.24,.80);hor=vec3(.50,.78,.98);cover=.66;litC=vec3(1.0,.97,.92);shC=vec3(.55,.68,.92);}
  else if(uKind==2){top=vec3(.05,.28,.80);hor=vec3(.55,.78,.96);cover=.45;litC=vec3(.98,.96,.92);shC=vec3(.45,.55,.74);}
  else if(uKind==3){top=vec3(.50,.54,.60);hor=vec3(.78,.80,.82);cover=.18;litC=vec3(.90,.92,.95);shC=vec3(.46,.49,.55);}
  else if(uKind==7){top=vec3(.07,.08,.13);hor=vec3(.24,.25,.33);cover=.15;litC=vec3(.36,.37,.45);shC=vec3(.09,.09,.14);}
  else {top=vec3(.008,.02,.07);hor=vec3(.05,.10,.23);cover=.60;litC=vec3(.22,.28,.46);shC=vec3(.03,.045,.11);}
  vec3 sky=mix(hor,top,pow(hy,.55));
  float k=1./(max(p.y-uHor,0.)+.28);
  vec2 q=(vec2(p.x*k*.9,k*1.15)*1.1+vec2(T*.018,0.));
  float d=fbm(q);
  float d2=fbm(q+vec2(.07,-.09));
  float a=S(cover,cover+.2,d)*S(0.,.05,hy);
  float light=clamp(.5+(d-d2)*6.,0.,1.);
  vec3 cc=mix(shC,litC,light);
  float ds=length(p-SP);
  bool sunk=(uKind==0||uKind==2);
  if(sunk){
    float si=gSunI;
    sky+=vec3(1.,.85,.55)*si*(.2*exp(-ds*3.)+.6*exp(-ds*11.));
    cc+=vec3(1.,.82,.5)*si*exp(-ds*5.)*.6;
    cc=mix(cc,cc*vec3(1.,.97,.9)+vec3(.15,.1,.04)*si,light);
  }
  if(uKind==1){
    float dm=length(p-SP);
    sky+=vec3(.35,.5,.9)*(.22*exp(-dm*5.)+.12*exp(-dm*1.8));
    vec2 g=p*34.; vec2 id=floor(g); vec2 f=fract(g)-.5;
    float h=h21(id); vec2 ps=(vec2(h21(id+1.3),h21(id+2.7))-.5)*.7;
    float st=S(.10+lod*.05,0.,length(f-ps))*step(.9,h)*(.6+.4*sin(T*(1.+h*3.)+h*20.));
    sky+=vec3(.8,.86,1.)*st*(1.-a)*S(.05,.3,hy)*1.3;
  }
  sky=mix(sky,cc,a);
  if(sunk){
    float disc=S(.034,.026,ds)*(1.-a*.9)*gSunI;
    sky=mix(sky,vec3(1.,.97,.86)*2.2,disc);
  }
  if(uKind==1){
    float dm=length(p-SP);
    float m=S(.05+lod*.01,.044,dm);
    float tex=.78+.3*fbm(p*50.+3.);
    float shade=1.-.28*S(-.02,.05,(p.x-SP.x)*.8-(p.y-SP.y)*.3+.01);
    sky=mix(sky,vec3(.96,.95,.86)*tex*shade*1.15,m*(1.-a*.55));
  }
  return sky;
}

vec3 bg(vec2 p,float lod){
  vec2 iuv=vec2(uOff+p.x*uSy*.5625, uV0+(uHor-p.y)*uSy);
  vec3 w=textureLod(uTex,iuv,lod).rgb;
  float lum=dot(w,vec3(.299,.587,.114));
  if(uKind==0){ w=pow(w,vec3(.8))*1.2*vec3(1.08,1.03,.88); w=mix(vec3(dot(w,vec3(.33))),w,1.25); }
  else if(uKind==1){ w=vec3(lum)*vec3(.05,.08,.18)*.8; }
  else if(uKind==2){ w=pow(w,vec3(.85))*1.05*vec3(1.04,1.02,.94); }
  else if(uKind==3){ w=mix(w,vec3(lum),.75)*vec3(.9,.95,1.)*1.2+.06; }
  else if(uKind==4){ w=mix(w,vec3(lum),.8)*.8+.25; }
  else if(uKind==5){ w=mix(w,vec3(lum),.5)*vec3(.85,.93,1.03)*1.55+.03; }
  else if(uKind==6){ w=mix(w,vec3(lum),.4)*vec3(.82,.9,1.)*1.4; }
  else if(uKind==7){ w=vec3(lum)*vec3(.12,.14,.22)*1.7; }
  else { w=vec3(.55,.67,.82)*(.5+lum*1.1)+.2; }
  vec3 col=w;
  if(uSky>.5){
    float edge=(uHor-p.y)+(fbm(vec2(p.x*7.,1.5))-.5)*.07;
    float m=S(-.012-lod*.01,.012+lod*.01,edge);
    col=mix(skyCol(p,lod),w,m);
    if(uKind==0||uKind==2){ col=mix(col,vec3(.85,.93,1.)*1.05,S(.1,0.,abs(edge))*.25*m); }
  }
  if(uKind==1){
    float below=S(uHor+.02,uHor-.12,p.y);
    vec3 L=vec3(0.);
    for(int l=0;l<3;l++){
      float sc=(l==0)?11.:(l==1?19.:34.);
      vec2 g=p*sc+vec2(float(l)*3.7,float(l)*1.3);
      vec2 id=floor(g); vec2 f=fract(g)-.5;
      vec3 h=N13(id.x*17.3+id.y*91.7+float(l)*5.);
      vec2 ps=(h.xy-.5)*.45;
      float rr=(.24+.14*h.z)*(1.+lod*.08);
      float dd=length(f-ps);
      float b=(S(rr,rr*.7,dd)*.55+S(rr*1.08,rr*.94,dd)*S(rr*.8,rr,dd)*.45)*step(.38,h.y);
      vec3 c=h.x<.5?vec3(1.,.72,.38):(h.x<.75?vec3(.8,.9,1.):(h.x<.9?vec3(.35,.9,1.):vec3(1.,.35,.3)));
      L+=c*b*(.38-float(l)*.07);
    }
    col+=L*below;
    col+=vec3(.9,.55,.25)*.16*exp(-abs(p.y-uHor)*14.)*S(uHor+.15,uHor,p.y);
  }
  if(uKind==7){
    vec2 b=lightning(p,lod);
    col+=vec3(.55,.6,1.)*b.y*gBolt*1.4;
    col=mix(col,vec3(.95,.97,1.)*1.6,clamp(b.x*gBolt,0.,1.));
    col=col*(1.+gFlash*.8)+vec3(.2,.22,.35)*gFlash*.3;
  }
  return col;
}

vec2 bez(vec2 a,vec2 b,vec2 c,float t){ return mix(mix(a,b,t),mix(b,c,t),t); }
float wipeMask(vec2 p,out float rim){
  float w=0.; rim=0.;
  for(int k=0;k<2;k++){
    vec2 A=(k==0)?vec2(-.30,.16):vec2(.31,.30);
    vec2 B=(k==0)?vec2(-.05,-.32):vec2(.22,.04);
    vec2 C=(k==0)?vec2(.28,-.10):vec2(.28,-.06);
    float wmax=(k==0)?.04:.026;
    vec2 a=A;
    for(int i=0;i<16;i++){
      float tm=(float(i)+.5)/16.;
      vec2 b=bez(A,B,C,float(i+1)/16.);
      float wd=wmax*(.45+.55*sin(3.14159*tm))*(.75+.25*sin(tm*11.+float(k)*3.));
      float d=segd(p,a,b);
      w=max(w,S(.006,-.004,d-wd)*.72);
      rim=max(rim,S(.012,.004,abs(d-wd))*.8);
      a=b;
    }
  }
  for(int k=0;k<5;k++){
    float xk=(k==0)?-.30:(k==1?-.14:(k==2?.04:(k==3?.18:.32)));
    float yt=(k==0)?.28:(k==1?.05:(k==2?.35:(k==3?-.05:.0)));
    float yb=(k==0)?-.06:(k==1?-.40:(k==2?.12:(k==3?-.42:-.30)));
    float xc=xk+.012*sin(p.y*9.+float(k)*1.7);
    float e=abs(p.x-xc);
    float ends=S(yb-.004,yb+.01,p.y)*S(yt+.01,yt-.004,p.y);
    w=max(w,S(.0075,.004,e)*ends);
    rim=max(rim,(S(.011,.008,e)-S(.0075,.005,e))*ends*.7);
    float db=length(p-vec2(xk+.012*sin(yb*9.+float(k)*1.7),yb));
    w=max(w,S(.013,.009,db));
    rim=max(rim,(S(.018,.014,db)-S(.013,.009,db)));
  }
  return w;
}

void main(){
  vec2 frag=gl_FragCoord.xy;
  vec2 uv=(frag-.5*uRes)/uRes.y;       // y UP
  vec2 q=frag/uRes;
  T=uTime;
  float t=T*uSpeed;

  // lightning schedule
  gFlash=0.; gBolt=0.; gSeed=1.; gSunI=1.;
  if(uKind==7){
    float P=4.;
    float kk=floor(T/P);
    float start=(kk==1.)?1.95:h21(vec2(kk,3.))*2.2;
    float ph=T-kk*P-start;
    gSeed=kk+.37;
    if(uForceBolt>.5){ ph=.07; gSeed=3.37; }
    if(ph>0.&&ph<.6){
      gBolt=(1.-S(.12,.5,ph))*(.75+.25*step(0.,sin(ph*70.)));
      gFlash=gBolt*.7+.35*exp(-max(ph-.22,0.)*9.)*step(.22,ph);
    }
  }
  if(uKind==2){
    float k=1./(SP.y-uHor+.28);
    vec2 qs=(vec2(SP.x*k*.9,k*1.15)*1.1+vec2(T*.018,0.));
    gSunI=1.-S(.45,.7,fbm3(qs))*.9;
  }

  // drops
  vec2 n=vec2(0.), c=vec2(0.);
  float wipe=0., rim=0.;
  bool hasDrops=(uDrops.x+uDrops.y+uDrops.z)>0.;
  vec2 dv=uv*.8;
  if(hasDrops){
    float e=.0012;
    c=Drops(dv,t);
    float cx=Drops(dv+vec2(e,0.),t).x;
    float cy=Drops(dv+vec2(0.,e),t).x;
    n=vec2(cx-c.x,cy-c.x)/e*.0032;
  }
  float maxBlur=3.5;
  if(uKind==0) maxBlur=.5; if(uKind==1) maxBlur=1.6; if(uKind==2) maxBlur=.4; if(uKind==3) maxBlur=2.4;
  if(uKind==4) maxBlur=5.8; if(uKind==5) maxBlur=2.8; if(uKind==6) maxBlur=4.2; if(uKind==7) maxBlur=3.4; if(uKind==8) maxBlur=2.4;
  if(uKind==4) wipe=wipeMask(uv,rim);
  float clear=max(S(.1,.3,c.x),max(c.y*.8,wipe));
  float focus=mix(maxBlur-c.y*2.8,0.,S(.1,.2,c.x));
  focus=mix(focus,1.6,wipe);

  vec2 pr=uv-n*vec2(1.6,1.2);
  vec3 col=bg(pr,focus);

  if(uKind==4){
    col=mix(col,vec3(.80,.85,.88),.5*(.85+.3*fbm3(uv*3.+2.))*(1.-clear));
    col+=vec3(.9,.95,1.)*rim*.16;
  } else if(uKind==3){
    col=mix(col,vec3(.66,.7,.76),.12*(1.-clear));
  } else if(uKind==5||uKind==6||uKind==8){
    float fa=(uKind==5)?.16:(uKind==6?.12:.10);
    col=mix(col,vec3(.62,.68,.76),fa*(1.-clear));
  }

  if(hasDrops){
    vec3 nn=normalize(vec3(-n*260.,1.));
    vec3 L=normalize(vec3(-.4,.6,.7));
    float spec=pow(max(dot(nn,normalize(L+vec3(0,0,1))),0.),60.);
    float spec2=pow(max(dot(nn,normalize(vec3(.5,-.6,.6)+vec3(0,0,1))),0.),40.);
    float dropMask=S(.1,.25,c.x);
    float edge=S(0.,.55,length(n)*280.)*dropMask;
    float lightBoost=1.+gFlash*5.;
    float spk=(uKind==6||uKind==7)?1.:.7;
    if(uKind==1) spk=.6;
    col*=1.-edge*.16;
    col+=vec3(.05,.06,.07)*dropMask;
    col+=vec3(1.,.97,.95)*(spec*.9+spec2*.25)*dropMask*spk*lightBoost;
    col+=vec3(.7,.8,.9)*c.y*(.04+gFlash*.15);
  }

  // snow frost on the glass edges
  if(uKind==8){
    vec2 e2=min(q,1.-q);
    float dEdge=min(e2.x*.75,e2.y);
    float f1=fbm(frag*.035+3.);
    float f2=fbm(frag*.11+9.);
    float mask=S(.085,.0,dEdge+(f1-.5)*.07);
    float r=1.-abs(fbm(frag*.06)*2.-1.);
    float r2=1.-abs(fbm(frag*.16+5.)*2.-1.);
    float cr=pow(r,8.)*.5+pow(r2,12.)*.5;
    float fm=clamp(mask*(.75+.6*f2),0.,1.);
    float fr=clamp(fm+cr*mask*.5,0.,1.);
    vec3 frostCol=vec3(.93,.97,1.)*(.85+.2*f2)+cr*.25;
    col=mix(col,frostCol,clamp(fr*(1.-S(.1,.2,c.x)*.9),0.,1.)*.92);
    col+=vec3(1.)*pow(r2,16.)*mask*.25;
  }

  if(uKind==8){
    float tt=T*.5;
    vec2 f1=flake(uv,tt,4.5,.8,.22,.1,0.);
    vec2 f2=flake(uv+7.,tt,7.,1.0,.17,.25,1.);
    vec2 f3=flake(uv+3.,tt,12.,1.1,.15,.4,1.);
    vec2 f4=flake(uv+11.,tt,20.,1.3,.14,.5,0.);
    vec2 f5=flake(uv+5.,tt,32.,1.6,.12,.55,0.);
    float hal=max(max(f1.y*.5,f2.y*.4),f3.y*.35);
    col*=1.-hal*.22*(1.-max(max(f1.x,f2.x),f3.x));
    float fl=clamp(f1.x*.9+f2.x+f3.x+f4.x*.95+f5.x*.9,0.,1.);
    col=mix(col,vec3(1.),fl);
  }

  // sunlight on the glass (sunny / partly)
  if(uKind==0||uKind==2){
    float si=gSunI*((uKind==0)?1.:.65);
    vec2 d=uv-SP; float ds=length(d);
    col+=vec3(1.,.84,.52)*si*(.38*exp(-ds*3.2)+.55*exp(-ds*11.)+.7*exp(-ds*40.));
    col+=vec3(1.,.9,.7)*si*.08*exp(-length(uv-SP*.2)*2.);
    vec2 dir=vec2(d.x,d.y)/max(ds,1e-4);
    float rays=pow(vn(dir*3.+T*.03)*.6+vn(dir*8.+3.-T*.05)*.4,2.4);
    col+=vec3(1.,.86,.55)*rays*exp(-ds*1.5)*.5*si;
    // diagonal light beams across the glass
    float bm=uv.x*.8+uv.y*.6-SP.x*.8-SP.y*.6;
    float lat=uv.x*.6-uv.y*.8-(SP.x*.6-SP.y*.8);
    float beam=(.5+.5*sin(lat*13.+vn(vec2(lat*5.,1.))*4.))*S(.4,-.1,bm)*S(-.7,.2,bm);
    col+=vec3(1.,.88,.6)*pow(beam,3.)*.10*si;
    for(int i=0;i<5;i++){
      float k=-.35-float(i)*.55;
      vec2 gp=SP*k;
      float r=.035+float(i)*.022;
      float dd=length(uv-gp);
      float disc=S(r,r*.78,dd)*.2+S(r*1.05,r*.95,dd)*S(r*.8,r,dd)*.3;
      vec3 tint=vec3(.95+.05*sin(float(i)*2.),.7+.25*cos(float(i)*1.3),.4+.4*sin(float(i)));
      col+=tint*disc*.8*si;
    }
    for(int l=0;l<2;l++){
      float sc=(l==0)?5.:9.;
      vec2 g=uv*sc+vec2(T*.02*float(l+1),T*.015);
      vec2 id=floor(g); vec2 f=fract(g)-.5;
      vec3 h=N13(id.x*17.3+id.y*91.7+float(l)*5.);
      vec2 ps=(h.xy-.5)*.5;
      float rr=(.17+.2*h.z)*(l==0?1.:.7);
      float dd=length(f-ps);
      float pulse=.6+.4*sin(T*(.3+h.x)+h.y*6.28);
      float b=(S(rr,rr*.7,dd)*.4+S(rr*1.08,rr*.94,dd)*S(rr*.85,rr,dd)*.4)*step(.5,h.z+h.x*.3)*pulse;
      float lit=exp(-length(uv-SP)*1.2);
      col+=vec3(1.,.82,.5)*b*(.3+1.0*lit)*si*.8;
    }
  }

  if(uKind==7){ col=col*(1.+gFlash*.5); }

  float shade=1.;
  if(uKind==0) shade=.82; else if(uKind==1) shade=1.05; else if(uKind==2) shade=.8; else if(uKind==3) shade=.86;
  else if(uKind==4) shade=.84; else if(uKind==5) shade=.8; else if(uKind==6) shade=.78; else if(uKind==7) shade=.95; else shade=.92;
  col*=shade;
  float topShade=(uKind==0||uKind==2)?.45:((uKind==8||uKind==4)?.3:.15);
  col*=1.-topShade*S(.72,1.,q.y);
  col*=1.-.22*S(.45,.95,length((q-.5)*vec2(1.,.8)));
  col=pow(col,vec3(.95));
  o=vec4(clamp(col,0.,1.),1.);
}`;

// kind id, wallpaper x offset, sky?, horizon y, wallpaper v at horizon, wallpaper scale, drops[static,l1,l2], keep[l1,l2], speed
const CFG = {
  sunny:   { id: 0, off: .62, sky: 1, hor: -.10, v0: .12, sy: 1.05, drops: [0, 0, 0],   keep: [1, 1],   speed: .2 },
  night:   { id: 1, off: .30, sky: 1, hor: -.22, v0: .15, sy: 1.05, drops: [.55, 0, 0], keep: [1, 1],   speed: .2 },
  partly:  { id: 2, off: .50, sky: 1, hor: -.12, v0: .12, sy: 1.05, drops: [0, 0, 0],   keep: [1, 1],   speed: .2 },
  cloudy:  { id: 3, off: .35, sky: 1, hor: -.18, v0: .12, sy: 1.00, drops: [.35, 0, 0], keep: [1, 1],   speed: .2 },
  fog:     { id: 4, off: .42, sky: 0, hor: 0,    v0: .5,  sy: .80,  drops: [1, 1, 1],   keep: [.35, .25], speed: .12 },
  drizzle: { id: 5, off: .55, sky: 0, hor: 0,    v0: .5,  sy: .80,  drops: [.6, 0, 1],  keep: [1, .12], speed: .16 },
  rain:    { id: 6, off: .42, sky: 0, hor: 0,    v0: .5,  sy: .80,  drops: [1, 1, 1],   keep: [1, 1],   speed: .28 },
  thunder: { id: 7, off: .40, sky: 1, hor: -.22, v0: .12, sy: 1.00, drops: [1, 1, 1],   keep: [1, 1],   speed: .30 },
  snow:    { id: 8, off: .30, sky: 0, hor: 0,    v0: .5,  sy: .80,  drops: [.35, 0, 1], keep: [1, .15], speed: .12 },
};


/* WMO 天气代码 + 昼夜 → 效果类型 */
// 用户要求：不显示夜间效果，晚上看也按白天的样子显示（isDay 参数保留但不用）
function weatherKind(code, isDay) {   // eslint-disable-line no-unused-vars
  if (code === 0) return 'sunny';
  if (code === 1 || code === 2) return 'partly';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 51 && code <= 57) return 'drizzle';
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return code === 61 || code === 80 ? 'drizzle' : 'rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'thunder';
  return 'cloudy';
}

/* ================= 产品接入 =================
 * createGlassFx(el)：在 el 里铺一块 WebGL2 画布，返回 { set(kind), destroy() }
 * kind 来自 weatherKind()：sunny/night/partly/partly-night/cloudy/fog/drizzle/rain/thunder/snow
 * 玻璃后面的景色 = 用户当前的系统壁纸（主进程缩成 1536x864 的 data URL 给过来，壁纸换了自动更新）。
 * 限 30fps，页面不可见时不画。 */
const GLASS_KIND = k => (k === 'partly-night' ? 'night' : CFG[k] ? k : 'cloudy');

let wallTexSrc = null, wallWaiters = [];
async function loadWallpaperSrc() {
  const url = await desk.wallpaperData();
  if (!url) return null;
  return new Promise(res => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => res(null);
    im.src = url;
  });
}
function wallpaperSrc() {
  if (wallTexSrc) return Promise.resolve(wallTexSrc);
  return new Promise(res => {
    wallWaiters.push(res);
    if (wallWaiters.length === 1) loadWallpaperSrc().then(im => { wallTexSrc = im; wallWaiters.forEach(f => f(im)); wallWaiters = []; });
  });
}
const glassInstances = new Set();
desk.on('wallpaper', async () => {   // 系统壁纸换了：重新取一次，所有实例换纹理
  wallTexSrc = null;
  const im = await wallpaperSrc();
  glassInstances.forEach(g => g.updateTexture(im));
});

function createGlassFx(el) {
  const cv = document.createElement('canvas');
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
  el.appendChild(cv);
  const gl = cv.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) { console.error('[glassfx] WebGL2 不可用'); return { set() {}, destroy() {} }; }

  const mk = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x);
    if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) console.error('[glassfx]', gl.getShaderInfoLog(x)); return x; };
  const pr = gl.createProgram();
  gl.attachShader(pr, mk(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, mk(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(pr); gl.useProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) console.error('[glassfx]', gl.getProgramInfoLog(pr));
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = n => gl.getUniformLocation(pr, n);
  const uT = u('uTime');

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // 壁纸到之前先放一个 1x1 灰色，避免黑屏
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([90, 100, 110, 255]));
  let hasTex = false;
  const updateTexture = im => {
    if (!im) return;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    hasTex = true;
  };
  wallpaperSrc().then(updateTexture);
  gl.uniform1i(u('uTex'), 0);
  gl.uniform1f(u('uForceBolt'), window.__glassForceBolt ? 1 : 0);

  const resize = () => {
    const dpr = Math.min(devicePixelRatio || 1, 1.5);   // 上限 1.5 倍，省 GPU
    const w = Math.max(1, Math.round(el.clientWidth * dpr)), h = Math.max(1, Math.round(el.clientHeight * dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    gl.viewport(0, 0, w, h);
    gl.uniform2f(u('uRes'), w, h);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(el); resize();

  let kind = null, raf = 0, last = 0;
  const t0 = performance.now();
  const frame = now => {
    raf = requestAnimationFrame(frame);
    if (document.hidden || now - last < 33) return;   // 30fps 上限
    last = now;
    gl.uniform1f(uT, (now - t0) / 1000 + 20);          // +20：开场就是满玻璃水珠的状态，而不是从空玻璃开始
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (inst.onFrame) inst.onFrame(cv);   // 画完立刻回调：外面要把这一帧复制走（比如天气预警切开时下半张的背景）
  };

  const inst = {
    updateTexture,
    canvas: cv,
    onFrame: null,
    set(k) {
      k = GLASS_KIND(k);
      if (k === kind) return;
      kind = k;
      const c = CFG[k];
      gl.uniform1i(u('uKind'), c.id); gl.uniform1f(u('uOff'), c.off); gl.uniform1f(u('uSky'), c.sky);
      gl.uniform1f(u('uHor'), c.hor); gl.uniform1f(u('uV0'), c.v0); gl.uniform1f(u('uSy'), c.sy);
      gl.uniform3fv(u('uDrops'), c.drops); gl.uniform2fv(u('uKeep'), c.keep); gl.uniform1f(u('uSpeed'), c.speed);
      el.dataset.kind = k;
      if (!raf) raf = requestAnimationFrame(frame);
    },
    get kind() { return kind; },
    get ready() { return hasTex; },
    destroy() {
      cancelAnimationFrame(raf); raf = 0; ro.disconnect(); glassInstances.delete(inst);
      const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();   // 及时释放 GPU 上下文
      cv.remove();
    },
  };
  glassInstances.add(inst);
  return inst;
}
