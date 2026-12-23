// New Year's Eve salon: a first-person room with path-traced light baked per lamp group. Units are metres, z is up.
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.186.1/build/three.module.min.js';

const $ = i => document.getElementById(i), TAU = Math.PI * 2;
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const LIGHTS = [['fire', 'Fire', '#ff7a2a'], ['tree', 'Tree', '#ffc861'], ['lamps', 'Candles', '#ffe2ae'], ['outside', 'Night', '#8fb4ff']];
const GROUPS = LIGHTS.map(l => l[0]);
const lit = { fire: 1, tree: 1, lamps: 1, outside: 1 }, level = { ...lit };

let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: false, powerPreference: 'high-performance' }); }
catch (e) { $('msg').textContent = 'This browser has 3D graphics turned off, so the room cannot be shown.'; throw e; }
renderer.outputColorSpace = THREE.LinearSRGBColorSpace; renderer.autoClear = false; renderer.info.autoReset = false;
const appleTouch = navigator.maxTouchPoints > 1 && /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent);
const small = Math.min(screen.width, screen.height) < 700 || appleTouch || (navigator.deviceMemory || 8) < 4;
const cam = new THREE.PerspectiveCamera(68, 1, .04, 400); cam.up.set(0, 0, 1);
const scene = new THREE.Scene(), glassScene = new THREE.Scene();

// ---------- loading
let total = 0, done = 0, index;
// one file, streamed so the bar shows real bytes
async function load(name) {
  const r = await fetch('r/' + name); if (!r.ok) throw Error(name + ' ' + r.status); const rd = r.body.getReader(), parts = [];
  for (;;) { const { done: end, value } = await rd.read(); if (end) break; parts.push(value); done += value.length; if (total) $('bar').firstChild.style.width = Math.min(85, done / total * 85) + '%'; }
  return new Blob(parts);
}
const bytes = async name => new Response((await load(name)).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
// textures share a few image sheets; the index gives [sheet, x, y, width, height]
const RAW = { colorSpaceConversion: 'none', premultiplyAlpha: 'none' };
async function tex(sheet, name, { mip = true, repeat = true } = {}) {
  const [, x, y, w, h] = index[name];
  const b = await createImageBitmap(sheet, x, y, w, h, { imageOrientation: 'flipY', ...RAW });
  const t = new THREE.Texture(b); t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = mip; t.minFilter = mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping; if (mip) t.anisotropy = Math.min(small ? 2 : 8, renderer.capabilities.getMaxAnisotropy()); t.needsUpdate = true; return t;
}

// ---------- shared shader code
const shared = {
  time: { value: 0 }, w: { value: new THREE.Vector4(1, 1, 1, 1) }, flash: { value: new THREE.Vector3() }, eye: { value: new THREE.Vector3() },
  env: { value: null }, twinkle: { value: still ? 0 : 1 }, pix: { value: .001 }
};
const LIB = `
precision highp float; precision highp sampler3D;
uniform vec4 w; uniform vec3 flash,eye; uniform sampler2D env; uniform float time,twinkle;
const vec3 LUM=vec3(.2126,.7152,.0722); const vec3 PROBE=vec3(.80,-.70,1.45), BLO=vec3(-3.62,-3.42,-.01), BHI=vec3(3.62,3.05,3.11);
uniform vec4 lr; // brightest value stored in each light map
vec3 dec(vec3 c){ return c*c*c; }
vec3 combine(vec3 f,vec3 t,vec3 l,vec3 o){ return dec(f)*w.x*lr.x+dec(t)*w.y*lr.y+dec(l)*w.z*lr.z+dec(o)*(w.w+flash)*lr.w; }
vec3 envAt(vec3 d,float lod){ return textureLod(env,vec2(atan(d.x,d.y)/6.2831853+.5,asin(clamp(d.z,-1.,1.))/3.1415927+.5),lod).rgb; }
vec3 boxed(vec3 p,vec3 r){ vec3 q=max((BHI-p)/r,(BLO-p)/r); float t=max(min(min(q.x,q.y),q.z),0.); return normalize(p+r*t-PROBE); }
float hash(vec2 p){ return fract(sin(dot(p,vec2(41.3,289.1)))*43758.5453); }
vec3 envBrdf(vec3 F0,float r,float nv){ vec4 a=r*vec4(-1.,-.0275,-.572,.022)+vec4(1.,.0425,1.04,-.04); float b=min(a.x*a.x,exp2(-9.28*nv))*a.x+a.y; vec2 k=vec2(-1.04,1.04)*b+a.zw; return F0*k.x+k.y; }
// baked light carries the diffuse; reflections come from the room capture, dimmed where the bake says a spot is hidden
vec3 shade(vec3 P,vec3 N,vec3 V,vec3 alb,float rough,float metal,float spec,vec3 E,vec3 Ev){
  vec3 F0=mix(vec3(.04*spec),alb,metal), R=reflect(-V,N); float nv=max(dot(N,V),.02), lod=clamp(log2(rough*rough*620.+1.),0.,7.5);
  vec3 refl=envAt(boxed(P,R),lod); float amb=dot(envAt(N,7.),LUM), o=clamp(dot(mix(E,max(E,Ev),metal),LUM)/(amb+.004),0.,1.6); refl*=mix(clamp(o,mix(.35,.8,metal),1.),o,smoothstep(.06,.45,rough));
  return alb*(1.-metal)*E+refl*envBrdf(F0,rough,nv);
}`;
const uni = u => ({ ...shared, ...u });

// ---------- output: bloom and the AgX film curve, matched to the path-traced renders
const quad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)));
quad.frustumCulled = false; const quadScene = new THREE.Scene(), flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); quadScene.add(quad);
const pass = (frag, uniforms, extra) => new THREE.ShaderMaterial({ uniforms, vertexShader: 'varying vec2 q; void main(){ q=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }', fragmentShader: 'precision highp float; varying vec2 q;' + frag, depthTest: false, depthWrite: false, ...extra });
const down = pass(`uniform sampler2D t; uniform vec2 s; uniform float first; vec3 g(vec2 o){ vec3 c=min(texture2D(t,q+o*s).rgb,vec3(60.)); return first>.5?c/(1.+.12*max(c.r,max(c.g,c.b))):c; } void main(){ vec3 c=g(vec2(0.))*4.+g(vec2(-1.,-1.))+g(vec2(1.,-1.))+g(vec2(-1.,1.))+g(vec2(1.,1.)); gl_FragColor=vec4(c/8.,1.); }`, { t: { value: null }, s: { value: new THREE.Vector2() }, first: { value: 0 } });
const up = pass(`uniform sampler2D t; uniform vec2 s; void main(){ vec3 c=vec3(0.); for(int i=-1;i<2;i++)for(int j=-1;j<2;j++) c+=texture2D(t,q+vec2(float(i),float(j))*s).rgb*(i==0?2.:1.)*(j==0?2.:1.); gl_FragColor=vec4(c/16.,1.); }`, { t: down.uniforms.t, s: { value: new THREE.Vector2() } }, { transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
const film = pass(`uniform sampler2D t,b; uniform float ex,con,time;
const mat3 A=mat3(.6274,.0691,.0164,.3293,.9195,.088,.0433,.0113,.8956),B=mat3(1.6605,-.1246,-.0182,-.5876,1.1329,-.1006,-.0728,-.0083,1.1187),
I=mat3(.856627153315983,.137318972929847,.11189821299995,.0951212405381588,.761241990602591,.0767994186031903,.0482516061458583,.101439036467562,.811302368396859),
O=mat3(1.1271005818144368,-.1413297634984383,-.14132976349843826,-.11060664309660323,1.157823702216272,-.11060664309660294,-.016493938717834573,-.016493938717834257,1.2519364065950405);
void main(){ vec3 c=mix(texture2D(t,q).rgb,texture2D(b,q).rgb*.22,.15)*ex; c=I*(A*c); c=(log2(max(c,vec3(1e-10)))+12.47393)/16.5; c=clamp(.606+(c-.606)*1.072,0.,1.);
 vec3 x2=c*c,x4=x2*x2; c=15.5*x4*x2-40.14*x4*c+31.96*x4-6.868*x2*c+.4298*x2+.1191*c-.00232; c=pow(max(c,vec3(0.)),vec3(con)); c=mix(vec3(dot(c,vec3(.2126,.7152,.0722))),c,1.053); c=O*c; c=B*pow(max(c,vec3(0.)),vec3(2.2)); c=clamp(c,0.,1.);
 c=mix(c*12.92,1.055*pow(max(c,vec3(1e-6)),vec3(1./2.4))-.055,step(vec3(.0031308),c)); float l=dot(c,vec3(.2126,.7152,.0722)); c=mix(c,vec3(l),.32*(1.-smoothstep(.1,.3,l))); c+=(fract(sin(dot(gl_FragCoord.xy+fract(time)*61.,vec2(12.99,78.23)))*43758.5)-.5)*1.4/255.; gl_FragColor=vec4(c,1.); }`,
  { t: { value: null }, b: { value: null }, ex: { value: 3.137 }, con: { value: 1.733 }, time: shared.time });
const envMix = pass(`uniform sampler2D e0,e1,e2,e3; uniform vec4 w; uniform vec3 flash; vec3 d(sampler2D t){ vec3 c=texture2D(t,q).rgb; return c*c*40.; } void main(){ gl_FragColor=vec4(d(e0)*w.x+d(e1)*w.y+d(e2)*w.z+d(e3)*(w.w+flash),1.); }`, { e0: { value: null }, e1: { value: null }, e2: { value: null }, e3: { value: null }, w: shared.w, flash: shared.flash });
const envRT = new THREE.WebGLRenderTarget(1024, 512, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, wrapS: THREE.RepeatWrapping }); shared.env.value = envRT.texture;
const hdr = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: small ? 0 : 4 });
const chain = Array.from({ length: 6 }, () => new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false }));
const mirrorRT = () => new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
function draw(mat, to) { quad.material = mat; renderer.setRenderTarget(to); renderer.render(quadScene, flat); }

// ---------- flat mirrors: polished floor and wall mirror, drawn from a reflected camera
class Mirror {
  constructor(n, p) { this.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, p); this.n = n; this.rt = mirrorRT(); this.cam = new THREE.PerspectiveCamera(); this.m = { value: new THREE.Matrix4() }; this.t = { value: this.rt.texture }; this.hide = []; this.on = { value: 0 }; }
  render() {
    const c = this.cam, P = this.plane; if (P.distanceToPoint(cam.position) < .02) return;
    const d = cam.getWorldDirection(new THREE.Vector3()), u = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion); d.reflect(this.n); u.reflect(this.n);
    c.position.copy(cam.position).addScaledVector(this.n, -2 * P.distanceToPoint(cam.position)); c.up.copy(u); c.lookAt(c.position.clone().add(d)); c.updateMatrixWorld(); c.projectionMatrix.copy(cam.projectionMatrix);
    this.m.value.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
    // slide the near plane onto the mirror so nothing behind it is drawn
    const q = P.clone(); q.constant += .004; q.applyMatrix4(c.matrixWorldInverse); const v = new THREE.Vector4(q.normal.x, q.normal.y, q.normal.z, q.constant), e = c.projectionMatrix.elements, k = new THREE.Vector4((Math.sign(v.x) + e[8]) / e[0], (Math.sign(v.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]); v.multiplyScalar(2 / v.dot(k)); e[2] = v.x; e[6] = v.y; e[10] = v.z + 1; e[14] = v.w; c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
    const saved = this.hide.map(o => o.visible); this.hide.forEach(o => { o.visible = false; }); shared.eye.value.copy(c.position); for (const b of branches) b.geometry.setDrawRange(0, b.userData.n >> 2);
    renderer.setRenderTarget(this.rt); renderer.clear(); renderer.render(scene, c);
    this.hide.forEach((o, i) => { o.visible = saved[i]; }); shared.eye.value.copy(cam.position); for (const b of branches) b.geometry.setDrawRange(0, b.userData.draw);
  }
}
const floor = new Mirror(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0)), glass = new Mirror(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -3.36, 0)), panes = []; // panes: the north and the east window
const branches = [], black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1), grey = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1); black.needsUpdate = grey.needsUpdate = true;

// ---------- surfaces
const VERT = () => `precision highp sampler3D; ${VOL} out vec3 Ev; uniform vec3 lo,ex; in vec3 nrm; in vec2 tuv; out vec3 P,G; out vec2 T;
#ifdef LM
in vec2 luv; out vec2 L;
#elif defined(PROP)
out vec3 E0;
#else
in vec3 c0,c1,c2,c3; out vec3 E0;
#endif
#ifdef FLAME
uniform float time,twinkle; out float H;
#endif
void main(){ P=position*ex+lo; G=nrm; T=tuv; Ev=volume(P+normalize(nrm)*.12);
#ifdef FLAME
H=clamp(tuv.y/.034,0.,1.); float s=dot(floor(P.xy*9.),vec2(3.1,7.7)); P.xy+=twinkle*H*H*.0028*vec2(sin(time*5.3+s)+.5*sin(time*13.+s),cos(time*4.7+s)); P.z+=twinkle*H*.0025*sin(time*9.+s*2.);
#endif
#ifdef LM
L=luv;
#elif defined(PROP)
E0=Ev;
#else
E0=12.*(c0*c0*c0*w.x+c1*c1*c1*w.y+c2*c2*c2*w.z+c3*c3*c3*(w.w+flash));
#endif
gl_Position=projectionMatrix*viewMatrix*vec4(P,1.); }`;
const FRAG = LIB + `
in vec3 P,G,Ev; in vec2 T; out vec4 frag; uniform vec3 tint,emi; uniform vec2 rm; uniform float spec; uniform sampler2D tc,tr,tn;
#ifdef LM
in vec2 L; uniform sampler2D l0,l1,l2,l3;
#else
in vec3 E0;
#endif
#ifdef FLAT_MIRROR
uniform sampler2D mt; uniform mat4 mm; uniform float mon;
#endif
#ifdef FLAME
in float H;
#endif
#ifdef FROST
uniform sampler2D wt0,wt1; uniform mat4 wm0,wm1; uniform float won;
float ihash(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
#endif
void main(){
  vec3 V=normalize(eye-P), g=normalize(G);
#ifdef GLASS
  if(dot(g,V)<0.) g=-g;
#endif
  vec3 N=g, alb=tint; float rough=rm.x, metal=rm.y;
#ifdef TEX
  vec4 c=texture(tc,T); alb=pow(c.rgb,vec3(2.2))*tint;
#endif
#ifdef RMT
  vec3 r=texture(tr,T).rgb; rough=r.r; metal=r.g;
  #ifdef CUT
  if(r.b<.5) discard;
  #endif
#endif
#ifdef NRM
  vec3 px=dFdx(P),py=dFdy(P); vec2 ux=dFdx(T),uy=dFdy(T); vec3 a=cross(py,g),b=cross(g,px); vec3 tx=a*ux.x+b*uy.x, ty=a*ux.y+b*uy.y; float m=max(dot(tx,tx),dot(ty,ty));
  if(m>0.){ vec3 n=texture(tn,T).xyz*2.-1.; N=normalize(mat3(tx,ty,g*sqrt(m))*n); if(dot(N,V)<0.) N=normalize(N-V*dot(N,V)*1.05); }
#endif
#ifdef LM
  vec3 E=combine(texture(l0,L).rgb,texture(l1,L).rgb,texture(l2,L).rgb,texture(l3,L).rgb);
#else
  vec3 E=E0;
#endif
#ifdef NRM
  E*=clamp(dot(envAt(N,6.),LUM)/(dot(envAt(g,6.),LUM)+.002),.55,1.7);
#endif
#ifdef PROP
  { float a=dot(envAt(N,6.),LUM), b=dot(envAt(-N,6.),LUM); E*=.5+a/(a+b+.001); }
#endif
  rough=clamp(rough,.03,1.);
#ifdef EMBER
  float n=hash(floor(P.xy*90.)); frag=vec4(emi*w.x*(.25+.75*n)*(1.+twinkle*.35*sin(time*2.3+n*40.)),1.); return;
#endif
#ifdef FLAME
  vec3 k=mix(vec3(.5,.16,.04),vec3(1.,.6,.22),smoothstep(.05,.42,H)); k=mix(k,vec3(1.,.38,.07),smoothstep(.75,1.,H)); k=mix(vec3(.03,.06,.35),k,smoothstep(0.,.18,H)); frag=vec4(k*30.*w.z*(.35+.65*pow(max(dot(N,V),0.),.8)),1.); return;
#endif
#ifdef BULB
  frag=vec4(emi*w.z+alb*.05,1.); return;
#endif
#ifdef GLASS
  float nv=max(dot(N,V),.0), F=.04+.96*pow(1.-nv,5.); vec3 R=envAt(boxed(P,reflect(-V,N)),clamp(rough*3.,0.,3.));
  #ifdef LIQUID
  vec3 body=alb*(E*.9+envAt(boxed(P,-V),3.)*.7); frag=vec4(body*.8+R*F,.8); return;
  #endif
  #ifdef FROST
  { // the room itself, mirrored in slightly uneven old glass; a soft glow where mirrors are off
    bool north=abs(g.y)>.5; vec4 s=(north?wm0:wm1)*vec4(P,1.); vec2 q=s.xy/s.w*.5+.5+.0004*vec2(sin(P.z*11.+(north?P.x:P.y)*7.),sin((north?P.x:P.y)*13.+P.z*5.)); q=clamp(q,.002,.998);
    R=won>.5?min(north?textureLod(wt0,q,0.).rgb:textureLod(wt1,q,0.).rgb,vec3(30.))*.8:envAt(boxed(P,reflect(-V,g)),6.5)*.6; }
  { // ice creeping in from the edges of every pane
    vec2 e=min(T,1.-T)*vec2(.42,.58); float d=min(e.x,e.y), n=0., s=1.; vec2 k=(abs(g.y)>.5?P.xz:P.yz); mat2 tw=mat2(.8,.6,-.6,.8); vec2 z=k*24.; for(int i=0;i<5;i++){ vec2 c=floor(z),f=fract(z); f=f*f*(3.-2.*f); n+=s*mix(mix(ihash(c),ihash(c+vec2(1.,0.)),f.x),mix(ihash(c+vec2(0.,1.)),ihash(c+1.),f.x),f.y); s*=.6; z=tw*z*2.1; }
    float ice=smoothstep(.062,.004,d-(n/2.3-.45)*.11)*(.45+.55*n/2.3); ice=clamp(ice,0.,.85); vec3 lit=vec3(.8,.87,1.)*(.11*(w.w+flash)+E*.35); frag=vec4(R*F*(1.-ice)+lit*ice,F+ice*(1.-F)); return; }
  #endif
  frag=vec4(R*F+alb*E*GLASS*.5,F+GLASS); return;
#endif
#ifdef THIN
  E=max(E,Ev*.9); metal*=.4;
#endif
#ifdef WAX
  E=E*.55+vec3(.42,.17,.07)*w.z*.8;
#endif
  vec3 col=shade(P,N,V,alb,rough,metal,spec,E,Ev);
#ifdef FLOOR
  if(mon>.5){ vec4 s=mm*vec4(P,1.); vec2 q=s.xy/s.w*.5+.5; q+=N.xy*.035; float nv=max(dot(N,V),.02); vec3 f=envBrdf(vec3(.045),rough*.75,nv); rough*=.85; float l=clamp(1.+rough*3.,0.,5.); vec3 far=vec3(0.); float sw=0.; for(int i=-4;i<5;i++){ float z=float(i)/4., k=exp(-z*z*1.6); far+=min(textureLod(mt,q+vec2(0.,z*rough*.1),l).rgb,vec3(6.))*k; sw+=k; } far/=sw; col=alb*E*.8+min(far,vec3(.9))*f*.45; }
#endif
#ifdef LOOKING
  if(mon>.5&&metal>.5&&rough<.25&&g.y>.95){ vec4 s=mm*vec4(P,1.); col=textureLod(mt,s.xy/s.w*.5+.5,0.).rgb*.92; }
#endif
#ifdef SCREEN
  { vec2 h=vec2(.0767,.1599)*.5-.0021, p=(T-.5)*vec2(.0767,.1599), q=abs(p)-h+.0105; float d=length(max(q,0.))+min(max(q.x,q.y),0.)-.0105, on=1.-smoothstep(-.0001,.0001+fwidth(d),d); vec3 c=texture(tc,p/h*.5+.5).rgb; col+=pow(c,vec3(2.2))*on*.24*(.55+.45*max(dot(g,V),0.)); }
#endif
  frag=vec4(col+emi,1.);
}`;
const loc = { p: 'position', n: 'nrm', u: 'tuv', l: 'luv' };
function surface(c, R, geo, T) {
  const m = R.mats[c.m], g = new THREE.BufferGeometry(), n = c.nv, D = {}, U = { lo: { value: new THREE.Vector3(...c.lo) }, ex: { value: new THREE.Vector3(...c.ex) }, tint: { value: new THREE.Vector3(...(m.tex ? m.tint : m.color)) }, emi: { value: new THREE.Vector3(...(m.emit || [0, 0, 0])) }, rm: { value: new THREE.Vector2(m.rough, m.metal) }, spec: { value: 1 }, tc: { value: black }, tr: { value: black }, tn: { value: grey } };
  g.setAttribute('position', new THREE.BufferAttribute(new Uint16Array(geo, c.p, n * 4), 4, true)); g.setAttribute('nrm', new THREE.BufferAttribute(new Int8Array(geo, c.n, n * 4), 4, true)); g.setAttribute('tuv', new THREE.BufferAttribute(new Float32Array(geo, c.u, n * 2), 2));
  if (c.l !== undefined) { D.LM = 1; U.lr = { value: new THREE.Vector4(...R.LR[c.g]) }; g.setAttribute('luv', new THREE.BufferAttribute(new Uint16Array(geo, c.l, n * 2), 2, true)); GROUPS.forEach((k, i) => { U['l' + i] = { value: T[`lm_${c.g}_${k}`] }; }); }
  else for (let i = 0; i < 4; i++) g.setAttribute('c' + i, new THREE.BufferAttribute(new Uint8Array(geo, c['c' + i], n * 4), 4, true));
  const d = new Int32Array(geo, c.i, c.ni), id = new Uint32Array(c.ni); let a = 0; for (let i = 0; i < c.ni; i++) id[i] = a += d[i]; g.setIndex(new THREE.BufferAttribute(id, 1));
  const h = c.ex.map(x => x / 2); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(c.lo[0] + h[0], c.lo[1] + h[1], c.lo[2] + h[2]), Math.hypot(...h));
  if (m.tex) { const t = `t_${m.tex}_`; if (T[t + 'c']) { D.TEX = 1; U.tc.value = T[t + 'c']; } if (T[t + 'r']) { D.RMT = 1; U.tr.value = T[t + 'r']; } if (T[t + 'n']) { D.NRM = 1; U.tn.value = T[t + 'n']; } if (m.cut) D.CUT = 1; }
  if (c.m === 'Paper gold') U.tint.value.set(.86, .56, .2); if (/^Satin/.test(c.m)) D.THIN = 1;
  let to = scene, x = {};
  if (c.m === 'Wax') D.WAX = 1; if (c.m === 'Ember') D.EMBER = 1; else if (c.m === 'Candle flame') D.FLAME = 1; else if (c.m === 'Chandelier bulb') D.BULB = 1;
  const seeThrough = m.kind === 'glass' || m.kind === 'liquid' || c.m === 'Window glass';
  if (seeThrough) { D.GLASS = /wine.*glass/.test(c.m) ? '.8' : /Chandelier/.test(c.m) ? '.25' : c.m === 'Window glass' ? '.0' : '.05'; if (m.kind === 'liquid') D.LIQUID = 1; if (c.m === 'Window glass') { D.FROST = 1; delete D.TEX; delete D.NRM; delete D.RMT; U.rm.value.set(.02, 0); } if (/wine.*glass/.test(c.m)) { delete D.RMT; U.rm.value.set(.06, 0); U.tint.value.multiplyScalar(.12); delete D.TEX; } to = glassScene; x = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }; }
  let mir = null; if (c.m === 'Parquet') { D.FLOOR = D.FLAT_MIRROR = 1; mir = floor; } if (c.m === 'ornate_mirror_01') { D.LOOKING = D.FLAT_MIRROR = 1; mir = glass; }
  if (c.m === 'Window glass') [0, 1].forEach(i => { U['wt' + i] = panes[i].t; U['wm' + i] = panes[i].m; U.won = panes[0].on; });
  if (mir) { U.mt = mir.t; U.mm = mir.m; U.mon = mir.on; }
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, defines: D, uniforms: uni({ ...volU('room'), ...U }), vertexShader: VERT(), fragmentShader: FRAG, side: c.m === 'Window glass' ? THREE.FrontSide : THREE.DoubleSide, ...x }));
  mesh.name = c.m; mesh.matrixAutoUpdate = false; if (mir) mir.hide.push(mesh); to.add(mesh); return mesh;
}

// ---------- things added after the bake: lit from the room's light volume, with a soft contact shadow
const picture = async name => { const t = new THREE.Texture(await createImageBitmap(await load(name), { imageOrientation: 'flipY', ...RAW })); t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); t.needsUpdate = true; return t; };
function prop(g, { tint = [1, 1, 1], rough = .5, metal = 0, c, r, n, defines = {} }) {
  g.setAttribute('nrm', g.attributes.normal); if (g.attributes.uv) g.setAttribute('tuv', g.attributes.uv); g.computeBoundingSphere();
  const D = { PROP: 1, ...defines }; if (c && !D.SCREEN) D.TEX = 1; if (r) D.RMT = 1; if (n) D.NRM = 1;
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, side: THREE.DoubleSide, defines: D, vertexShader: VERT(), fragmentShader: FRAG, uniforms: uni({ ...volU('room'), lo: { value: new THREE.Vector3() }, ex: { value: new THREE.Vector3(1, 1, 1) }, lr: { value: new THREE.Vector4() }, tint: { value: new THREE.Vector3(...tint) }, emi: { value: new THREE.Vector3() }, rm: { value: new THREE.Vector2(rough, metal) }, spec: { value: 1 }, tc: { value: c || black }, tr: { value: r || black }, tn: { value: n || grey } }) }));
  scene.add(m); return m;
}
function shadow(w, h, corner, soft, dark, M) { // soft dark patch around a w by h object
  const g = new THREE.PlaneGeometry(w + soft * 2, h + soft * 2).applyMatrix4(M), m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { a: { value: new THREE.Vector4(w / 2, h / 2, corner, soft) }, k: { value: dark } }, vertexShader: 'uniform vec4 a; varying vec2 q; void main(){ q=(uv-.5)*2.*(a.xy+a.w); gl_Position=projectionMatrix*viewMatrix*vec4(position,1.); }', fragmentShader: 'precision highp float; uniform vec4 a; uniform float k; varying vec2 q; void main(){ vec2 e=abs(q)-a.xy+a.z; float d=length(max(e,0.))+min(max(e.x,e.y),0.)-a.z, s=clamp(1.-d/a.w,0.,1.); gl_FragColor=vec4(0.,0.,0.,k*s*s); }' }));
  scene.add(m);
}
function guests(T) {
  // phone lying on the coffee table
  const W = .0767, H = .1599, Z = .00825, b = .0018, at = new THREE.Matrix4().makeRotationZ(.2).setPosition(-.272, -.142, .4826);
  const outline = (w, h, r) => { const s = new THREE.Shape(), x = w / 2, y = h / 2; s.moveTo(-x + r, -y).lineTo(x - r, -y).absarc(x - r, -y + r, r, -Math.PI / 2, 0).lineTo(x, y - r).absarc(x - r, y - r, r, 0, Math.PI / 2).lineTo(-x + r, y).absarc(-x + r, y - r, r, Math.PI / 2, Math.PI).lineTo(-x, -y + r).absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5); return s; };
  const metal = { tint: [.36, .34, .32], rough: .3, metal: 1 };
  prop(new THREE.ExtrudeGeometry(outline(W - 2 * b, H - 2 * b, .0125 - b), { depth: Z - 2 * b, bevelThickness: b, bevelSize: b, bevelSegments: 5, curveSegments: 14 }).translate(0, 0, b).applyMatrix4(at), metal);
  for (const [x, y, l] of [[1, .022, .0105], [-1, .047, .0045], [-1, .03, .0085], [-1, .0125, .0085]]) prop(new THREE.BoxGeometry(.0009, l, .0028).translate(x * (W / 2 + .0002), y, Z / 2).applyMatrix4(at), metal);
  const face = new THREE.ShapeGeometry(outline(W - .0016, H - .0016, .0118), 14), p = face.attributes.position, uv = face.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / W + .5, p.getY(i) / H + .5);
  prop(face.translate(0, 0, Z + .0002).applyMatrix4(at), { tint: [.004, .004, .005], rough: .05, c: T.phone, defines: { SCREEN: 1 } });
  shadow(W, H, .0125, .016, .8, at.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, .0004)));
  // framed print beside the tree, in the same frame as the painting over the sofa
  const old = scene.getObjectByName('fancy_picture_frame_01'), U = old.material.uniforms, a = old.geometry.attributes, n = a.position.count, P = new Float32Array(n * 3), N = new Float32Array(n * 3), X = 3.597, Y = 1.17, ZC = 1.9, sy = .66 / 1.02, sz = .66 / .78, v = new THREE.Vector3();
  for (let i = 0; i < n; i++) { v.fromBufferAttribute(a.position, i).multiply(U.ex.value).add(U.lo.value); P.set([X - (v.x + 3.57) * 1.25, Y - (v.y - .05) * sy, ZC + (v.z - 1.92) * sz], i * 3); v.fromBufferAttribute(a.nrm, i); v.set(-v.x / 1.25, -v.y / sy, v.z / sz).normalize(); N.set([v.x, v.y, v.z], i * 3); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(N, 3)); g.setAttribute('uv', a.tuv); g.setIndex(old.geometry.index);
  const D = old.material.defines; prop(g, { tint: U.tint.value.toArray(), rough: U.rm.value.x, metal: U.rm.value.y, c: D.TEX && U.tc.value, r: D.RMT && U.tr.value, n: D.NRM && U.tn.value });
  const wall = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(-1, 0, 0)), put = (x, z) => wall.clone().setPosition(x, Y, z);
  prop(new THREE.PlaneGeometry(.61, .59).applyMatrix4(put(X - .003, ZC)), { tint: [1.75, 2.1, 2.7], rough: .75, c: T.im2be }); shadow(.66, .66, .01, .07, .6, put(3.5985, ZC - .025));
}

// ---------- fir, garland, ornaments: instanced, lit from baked light volumes
const VOLS = {};
const VOL = `uniform sampler3D vol; uniform vec3 vlo,vhi,vn; uniform vec4 w; uniform vec3 flash;
vec3 vg(vec3 q,float g){ vec3 c=texture(vol,vec3(q.xy/vn.xy,(q.z+g*vn.z)/(vn.z*4.))).rgb; return c*c*c*12.; }
vec3 volume(vec3 p){ vec3 q=clamp((p-vlo)/(vhi-vlo),0.,1.)*(vn-1.)+.5; return vg(q,0.)*w.x+vg(q,1.)*w.y+vg(q,2.)*w.z+vg(q,3.)*(w.w+flash); }`;
const volU = k => ({ vol: { value: VOLS[k].t }, vlo: { value: VOLS[k].lo }, vhi: { value: VOLS[k].hi }, vn: { value: VOLS[k].n } });
function greenery(R, bin) {
  const inTree = m => m[13] > .9; // instance x translation is index 12
  for (const [k, m] of Object.entries(R.inst.meshes)) {
    const id0 = new Uint32Array(bin, m.i, m.ni), nq = m.ni / 6, id = new Uint32Array(m.ni); let step = Math.max(1, Math.round(nq * .381966)); const gcd = (a, b) => b ? gcd(b, a % b) : a; while (gcd(step, nq) > 1) step++;
    for (let i = 0; i < nq; i++) { const s = (i * step) % nq * 6; for (let j = 0; j < 6; j++) id[i * 6 + j] = id0[s + j]; } // shuffled, so drawing fewer thins evenly
    for (const place of ['tree', 'mantel']) {
      const list = R.inst.branch.filter(b => b[0] == k && (b[13] > .9) === (place === 'tree')); if (!list.length) continue;
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bin, m.v, m.nv * 3), 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(bin, m.n, m.nv * 4), 4, true)); g.setIndex(new THREE.BufferAttribute(id, 1));
      const mat = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, side: THREE.DoubleSide, defines: { NEEDLES: m.needles }, uniforms: uni(volU(place)),
        vertexShader: `precision highp sampler3D; ${VOL} out vec3 P,G,E; out float K; void main(){ mat4 M=instanceMatrix; P=(M*vec4(position,1.)).xyz; G=mat3(M)*normal.xyz; E=volume(P); K=gl_VertexID<NEEDLES?1.:0.; gl_Position=projectionMatrix*viewMatrix*vec4(P,1.); }`,
        fragmentShader: LIB + `in vec3 P,G,E; in float K; out vec4 frag; void main(){ vec3 V=normalize(eye-P),N=normalize(G); if(dot(N,V)<0.) N=-N; float n=.5+.25*(sin(P.x*17.+P.z*9.)+sin(P.y*19.-P.z*13.)); vec3 a=mix(vec3(.009,.032,.013),vec3(.032,.082,.026),n); a=mix(vec3(.085,.05,.026),a,K); float d=dot(envAt(N,6.),LUM)/(dot(envAt(-N,6.),LUM)+dot(envAt(N,6.),LUM)+.001); vec3 L=E*(.5+d)*${place === 'tree' ? '1.9' : '1.'}; vec3 c=shade(P,N,V,a,.42,0.,1.,L,L)+vec3(.008,.019,.004)*E*K; frag=vec4(c,1.); }`
      });
      const im = new THREE.InstancedMesh(g, mat, list.length), M = new THREE.Matrix4(); list.forEach((b, i) => im.setMatrixAt(i, M.fromArray(b, 1))); im.computeBoundingSphere(); im.userData.n = Math.floor(m.ni / 6) * 6; im.userData.draw = small ? Math.floor(nq / 2) * 6 : m.ni; g.setDrawRange(0, im.userData.draw); branches.push(im); scene.add(im);
    }
  }
}
const BALL = { 'Bauble gold': [[1, .66, .26], 1, .05], 'Bauble red': [[.42, .008, .012], .75, .08], 'Bauble champagne': [[.93, .74, .56], 1, .3], 'Glitter gold': [[1, .62, .2], 1, .3], 'Bauble burgundy': [[.16, .006, .014], .3, .3], 'Bauble pearl': [[.82, .78, .72], 0, .16], 'Bauble glass': [[.42, .38, .32], .8, .04] };
function spheres(geom, list, place, glitter) { // list items: [x,y,z,r,colour,metal,rough]
  const im = new THREE.InstancedMesh(geom, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, uniforms: uni(volU(place)),
    vertexShader: `precision highp sampler3D; ${VOL} in vec3 col; in vec2 mr; out vec3 P,G,E,C,O; out vec2 S; void main(){ P=(instanceMatrix*vec4(position,1.)).xyz; G=mat3(instanceMatrix)*normal; float r=length(instanceMatrix[0].xyz); E=volume(P+normalize(G)*(r*.5+.02)); C=col; S=mr; O=position; gl_Position=projectionMatrix*viewMatrix*vec4(P,1.); }`,
    fragmentShader: LIB + `in vec3 P,G,E,C,O; in vec2 S; out vec4 frag; void main(){ vec3 V=normalize(eye-P),N=normalize(G),O1=normalize(O); float r=S.y; if(S.x>.99&&r>.299&&r<.301&&C.g<.63){ vec2 q=vec2(atan(O1.y,O1.x)*22.,O1.z*30.); vec2 k=floor(q); float fade=clamp(1.5-fwidth(q.y)*1.5,0.,1.); N=normalize(N+(vec3(hash(k),hash(k+7.),hash(k+19.))-.5)*1.3*fade); r=mix(.45,.12,fade); }
      // each tree lamp leaves a point of light in polished balls
      vec3 R=reflect(-V,N); float sp=0.; if(r<.2) for(int i=0;i<9;i++){ float a=float(i)*2.4; vec3 l=normalize(vec3(cos(a),sin(a),.9*sin(a*1.7))); sp+=smoothstep(.9975,.9993,dot(R,l)); }
      frag=vec4(shade(P,N,V,C,r,S.x,1.,E,E)+mix(vec3(.05),C,S.x)*vec3(1.,.47,.13)*sp*3.*w.y*${place === 'tree' ? '1.' : '0.'},1.); }`
  }), list.length), M = new THREE.Matrix4(), c = new Float32Array(list.length * 3), s = new Float32Array(list.length * 2);
  list.forEach((b, i) => { im.setMatrixAt(i, M.makeScale(b[3], b[3], b[3]).setPosition(b[0], b[1], b[2])); c.set(b[4], i * 3); s.set([b[5], b[6]], i * 2); });
  im.geometry.setAttribute('col', new THREE.InstancedBufferAttribute(c, 3)); im.geometry.setAttribute('mr', new THREE.InstancedBufferAttribute(s, 2)); im.computeBoundingSphere(); scene.add(im); return im;
}
function ornaments(R) {
  const S = small ? 20 : 36;
  for (const place of ['tree', 'mantel']) {
    const L = R.inst.bauble.filter(b => (b[1] > .9) === (place === 'tree')); if (!L.length) continue;
    spheres(new THREE.SphereGeometry(1, S, S / 1.5 | 0).rotateX(Math.PI / 2), L.map(b => [b[1], b[2], b[3], b[4], ...BALL[b[0]]]), place);
    const cap = new THREE.CylinderGeometry(.17, .19, .2, 12).rotateX(Math.PI / 2); spheres(cap, L.map(b => [b[1], b[2], b[3] + b[4] * 1.04, b[4], [.9, .66, .3], 1, .25]), place);
  }
  spheres(new THREE.IcosahedronGeometry(1, small ? 0 : 1), R.inst.bead.map(b => [b[0], b[1], b[2], b[3], [1, .66, .26], 1, .08]), 'tree');
  // fairy lights never shrink below a pixel or they would sparkle on and off as you walk
  const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.ShaderMaterial({ uniforms: uni({}), vertexShader: `uniform float pix,time,twinkle; varying float I; varying vec3 N,Q; void main(){ vec3 c=instanceMatrix[3].xyz; float d=length(cameraPosition-c), r=max(.0052,d*pix*1.1), s=fract(sin(dot(c.xy,vec2(41.3,289.1)))*43758.5); I=pow(.0052/r,1.5)*(1.+twinkle*.35*sin(time*(1.+2.*s)+s*40.)); N=position; Q=cameraPosition-c; gl_Position=projectionMatrix*viewMatrix*vec4(c+position*r,1.); }`, fragmentShader: `precision highp float; uniform vec4 w; varying float I; varying vec3 N,Q; void main(){ gl_FragColor=vec4((vec3(1.,.47,.13)*42.*I*(.4+.6*max(dot(normalize(N),normalize(Q)),0.)))*w.y+vec3(.05,.03,.015),1.); }` }), R.inst.bulb.length), M = new THREE.Matrix4();
  R.inst.bulb.forEach((b, i) => im.setMatrixAt(i, M.makeTranslation(...b))); im.computeBoundingSphere(); scene.add(im);
}

// ---------- rug with a pile you can see up close
function rug(T, R) {
  const n = small ? 6 : 16, g = new THREE.PlaneGeometry(3.1, 2.25); const im = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, side: THREE.DoubleSide, uniforms: uni({ lr: { value: new THREE.Vector4(...R.LR.rug) }, map: { value: T.rug }, l0: { value: T.lm_rug_fire }, l1: { value: T.lm_rug_tree }, l2: { value: T.lm_rug_lamps }, l3: { value: T.lm_rug_outside } }), defines: { LAYERS: n + '.' },
    vertexShader: `out vec3 P; out vec2 T; out float H; void main(){ H=float(gl_InstanceID)/LAYERS; T=uv; P=vec3(position.xy+vec2(-.05,.18),.012+H*.013); gl_Position=projectionMatrix*viewMatrix*vec4(P,1.); }`,
    fragmentShader: LIB + `in vec3 P; in vec2 T; in float H; out vec4 frag; uniform sampler2D map,l0,l1,l2,l3; void main(){ vec2 q=P.xy*620.+vec2(sin(P.y*90.),cos(P.x*80.))*.6*H*3., c=floor(q), f=fract(q)-.5; float fw=max(fwidth(q.x),fwidth(q.y)), near=clamp(1.6-fw*1.6,0.,1.); float h=.45+.55*hash(c);
      if(H>0.){ if(near<=0.) discard; if(H>h||length(f)>.62*(1.-H*.55)+(1.-near)) discard; }
      vec3 a=texture(map,T).rgb; a=a*a*(a*.3+.7); a=mix(vec3(dot(a,LUM)),a,.8)*.5; vec3 E=combine(texture(l0,T).rgb,texture(l1,T).rgb,texture(l2,T).rgb,texture(l3,T).rgb); vec3 V=normalize(eye-P); float rim=pow(1.-max(V.z,0.),3.);
      a*=mix(.92+.16*hash(c*.37),mix(.35,1.25,H)*(.8+.4*hash(c+3.)),near); frag=vec4(a*E*(1.+rim*.9),1.); }`
  }), n); im.frustumCulled = false; for (let i = 0; i < n; i++) im.setMatrixAt(i, new THREE.Matrix4()); im.name = 'Rug'; scene.add(im);
}

// ---------- outside: photographed square, snow and shells
const SKY = `vec2 skyUV(vec3 d){ d=normalize(d); const float a=5.288347633; vec3 q=vec3(cos(a)*d.x-sin(a)*d.y,sin(a)*d.x+cos(a)*d.y,d.z+.43); float v=atan(q.z,length(q.xy))/3.14159265+.5; return vec2(.5-atan(q.y,q.x)/6.2831853,1.-(1.-v)*2048./1500.); }`;
function outside(T) {
  const m = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, uniforms: uni({ sky: { value: T.sky } }), vertexShader: 'varying vec3 d; void main(){ d=position; vec4 p=projectionMatrix*mat4(mat3(viewMatrix))*vec4(position,1.); gl_Position=p.xyww; }', fragmentShader: `precision highp float; varying vec3 d; uniform sampler2D sky; uniform vec4 w; uniform vec3 flash; ${SKY} void main(){ vec2 q=skyUV(d); vec3 c=textureLod(sky,vec2(q.x,max(q.y,.002)),0.).rgb; gl_FragColor=vec4(c*c*8.*.45*(w.w+flash*.5),1.); }` });
  const s = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), m); s.frustumCulled = false; s.renderOrder = -1; scene.add(s);
}
const HUE = [[1, .5, .14], [1, .13, .08], [.28, .5, 1], [1, .82, .5], [.22, 1, .36], [.75, .25, 1]], SP = 130, TR = 40, shells = [];
let snow;
function weather(T) {
  const g = new THREE.BufferGeometry(), n = SP * TR, d = new Float32Array(n * 3), s = new Float32Array(n * 3);
  for (let i = 0; i < SP; i++) { const z = Math.random() * 2 - 1, a = Math.random() * TAU, r = Math.sqrt(1 - z * z), v = .82 + Math.random() * .25, h = Math.random(); for (let j = 0; j < TR; j++) { const o = (i * TR + j) * 3; d.set([r * Math.cos(a) * v, r * Math.sin(a) * v, z * v], o); s.set([j / (TR - 1), h, 0], o); } }
  g.setAttribute('position', new THREE.BufferAttribute(d, 3)); g.setAttribute('s', new THREE.BufferAttribute(s, 3)); const add = { transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor };
  for (let i = 0; i < 14; i++) {
    const p = new THREE.Points(g, new THREE.ShaderMaterial({
      ...add, blendDst: THREE.OneFactor, uniforms: { o: { value: new THREE.Vector3() }, c: { value: new THREE.Vector3() }, a: { value: 9 }, R: { value: 9 }, w: { value: 0 }, px: { value: 1 }, mask: { value: T.skymask } },
      vertexShader: `attribute vec3 s; uniform vec3 o; uniform float a,R,w,px; uniform sampler2D mask; varying float I,H; ${SKY} void main(){ float t=max(0.,a-s.x*mix(.5,1.,w)*min(1.,a*1.5+.1)); vec3 p=o+position*R*(1.-exp(-t*2.6)); p.z-=mix(1.5,2.8,w)*t*t; float life=pow(clamp(1.-a/2.7,0.,1.),1.3); I=pow(1.-s.x,1.4)*life*(a>1.1?.6+.4*sin(a*38.+s.y*90.):1.)*textureLod(mask,skyUV(p-cameraPosition),0.).r; H=pow(1.-s.x,7.); gl_Position=projectionMatrix*viewMatrix*vec4(p,1.); gl_PointSize=px*(3.8-2.2*s.x); }`,
      fragmentShader: `uniform vec3 c; varying float I,H; void main(){ float r=length(gl_PointCoord-.5)*2.; float g=exp(-r*r*3.5)*step(r,1.); gl_FragColor=vec4(mix(c,vec3(1.),H*.7)*I*g*5.,0.); }`
    })); p.frustumCulled = false; p.visible = false; scene.add(p); shells.push(p);
  }
  const NS = 2200, f = new THREE.BufferGeometry(), P = new Float32Array(NS * 3), q = new Float32Array(NS); for (let i = 0; i < NS; i++) { const k = i < NS * .6; P.set(k ? [-3 + Math.random() * 9, 3.45 + Math.random() * 9, Math.random() * 7] : [4.05 + Math.random() * 8, -6 + Math.random() * 10, Math.random() * 7], i * 3); q[i] = Math.random(); }
  f.setAttribute('position', new THREE.BufferAttribute(P, 3)); f.setAttribute('s', new THREE.BufferAttribute(q, 1));
  snow = new THREE.Points(f, new THREE.ShaderMaterial({ ...add, blendDst: THREE.OneMinusSrcAlphaFactor, uniforms: uni({ px: { value: 1 } }), vertexShader: `attribute float s; uniform float time,px; varying float A; void main(){ vec3 p=position; p.z=mod(p.z-time*(.45+.4*s),7.)-1.5; p.x+=.25*sin(time*.7+s*40.); p.y=max(p.y+.2*cos(time*.6+s*70.),position.x<3.9?3.42:-9.); vec4 v=viewMatrix*vec4(p,1.); gl_Position=projectionMatrix*v; float z=px*(.010+.012*s)/max(.3,-v.z); gl_PointSize=max(1.5,z); A=min(1.,z/1.5)*.85; }`, fragmentShader: `uniform vec4 w; uniform vec3 flash; varying float A; void main(){ float r=length(gl_PointCoord-.5)*2.; float a=A*smoothstep(1.,.2,r); gl_FragColor=vec4(vec3(.30,.34,.42)*(.25+.75*w.w+flash)*a,a); }` })); snow.frustumCulled = false; scene.add(snow);
}
function fire(big) {
  const p = shells.find(s => !s.visible); if (!p) return; const north = Math.random() < .68, d = 60 + Math.random() * 32, a = north ? .02 + Math.random() * .5 : -.5 + Math.random() * .75, u = p.material.uniforms;
  u.o.value.set(north ? d * Math.sin(a) + .6 : d * Math.cos(a), north ? d * Math.cos(a) : d * Math.sin(a) - .6, 1.4 + d * (.08 + Math.random() * .24)); u.c.value.set(...HUE[Math.random() * HUE.length | 0]); u.a.value = 0; u.R.value = (7 + Math.random() * 7) * (big ? 1.25 : 1); u.w.value = Math.random() < .3 ? 1 : 0; p.visible = true; boom(d);
}

// ---------- the fire: simulated flame volume, marched per pixel
function hearth(R, bin) {
  const [nx, ny, nz] = R.fire.n, F = R.fire.f, cols = 4, rows = F / cols, src = new Uint8Array(bin), X = nx, Y = ny * cols, Z = nz * rows, a = new Uint8Array(X * Y * Z); // frames tiled 4 across y, 7 up z
  for (let f = 0; f < F; f++) { const c = f % cols, r = f / cols | 0; for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) { const s = ((f * nz + z) * ny + y) * nx; a.set(src.subarray(s, s + nx), ((r * nz + z) * Y + c * ny + y) * X); } }
  const t = new THREE.Data3DTexture(a, X, Y, Z); t.format = THREE.RedFormat; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true;
  const lo = new THREE.Vector3(-1.9, 2.6146, .0858), size = new THREE.Vector3(.798, .318, .738), g = new THREE.BoxGeometry(1, 1, 1).translate(.5, .5, .5);
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, uniforms: uni({ vol3: { value: t }, lo: { value: lo }, sz: { value: size } }), vertexShader: `uniform vec3 lo,sz; out vec3 P; void main(){ P=lo+position*sz; gl_Position=projectionMatrix*viewMatrix*vec4(P,1.); }`,
    fragmentShader: LIB + `in vec3 P; out vec4 frag; uniform sampler3D vol3; uniform vec3 lo,sz; const vec3 n=vec3(${nx}.,${ny}.,${nz}.);
    float at(vec3 q,float f){ vec3 p=clamp(q*n,vec3(.5),n-.5); f=mod(f,${F}.); p.y+=mod(f,4.)*n.y; p.z+=floor(f/4.)*n.z; return texture(vol3,p/vec3(n.x,n.y*4.,n.z*${rows}.)).r; }
    float h3(vec3 p){ p=fract(p*.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
    float n3(vec3 p){ vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }
    void main(){ float T=time*twinkle; vec3 d=normalize(P-eye), o=(P-lo)/sz, r=d/sz; vec3 e=max((1.-o)/r,(-o)/r); float L=min(min(e.x,e.y),e.z), st=L/28., t=st*hash(gl_FragCoord.xy+fract(time)); float f=time*15.*twinkle, k=fract(f); f=floor(f); vec3 c=vec3(0.); for(int i=0;i<28;i++){ vec3 q=o+r*t, m=q*sz; // simulated flame, torn into tongues by turbulence that rises with it
      float a=n3(m*vec3(17.,17.,7.)-vec3(0.,0.,T*3.1)), b=n3(m*vec3(38.,38.,15.)-vec3(3.,1.,T*5.)); q.x+=(a-.5)*.13*(.3+q.z); q.z-=(b-.5)*.10;
      float v=mix(at(q,f),at(q,f+1.),k); v=clamp(v*1.35-(abs(a-.5)*1.5+abs(b-.5)*.8)*(.45+1.1*q.z)-.05,0.,1.)*smoothstep(.10,.24,q.z); vec3 k3=v<.12?mix(vec3(0.),vec3(.22,.02,0.),v/.12):v<.4?mix(vec3(.22,.02,0.),vec3(1.,.2,.015),(v-.12)/.28):v<.75?mix(vec3(1.,.2,.015),vec3(1.,.38,.06),(v-.4)/.35):mix(vec3(1.,.38,.06),vec3(1.,.58,.16),(v-.75)/.25); c+=k3*v*40.*smoothstep(0.,.3,v); t+=st; } frag=vec4(c*st*w.x,0.); }`
  })); m.frustumCulled = false; m.renderOrder = 5; scene.add(m);
}

// ---------- sound, all synthesised
let ac, out, nb;
function audio() {
  ac = new AudioContext(); out = ac.createGain(); out.gain.value = .7; out.connect(ac.destination); nb = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate); const d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = ac.createBufferSource(); s.buffer = nb; s.loop = true; const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 170; audio.roar = ac.createGain(); audio.roar.gain.value = .1; s.connect(f).connect(audio.roar).connect(out); s.start();
  (function crackle() { if (out.gain.value > 0 && level.fire > .3) puff(1400 + Math.random() * 2600, .012 + Math.random() * .03, (.05 + Math.random() * .2) * near(), 0); setTimeout(crackle, 40 + Math.random() ** 2 * 700); })();
}
const near = () => Math.min(1, 1.4 / (.6 + Math.hypot(me.x + 1.5, me.y - 2.6))); // the fire is louder beside it
function puff(fr, len, vol, wait, type = 'bandpass') { const t = ac.currentTime + wait, s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = nb; f.type = type; f.frequency.value = fr; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + len); s.connect(f).connect(g).connect(out); s.start(t, Math.random()); s.stop(t + len); }
function boom(d) { if (ac) { puff(190, .8, .75, d / 340, 'lowpass'); puff(900, .5, .05, d / 340 + .5); } }
function bell(w = 0) { if (!ac) return; for (const [m, v, l] of [[1, .22, 3.4], [2.01, .12, 2.2], [2.76, .09, 1.6], [5.4, .04, .7]]) { const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + w; o.frequency.value = 262 * m; g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(.0001, t + l); o.connect(g).connect(out); o.start(t); o.stop(t + l); } }
$('sound').onclick = async e => { const b = e.currentTarget, on = b.getAttribute('aria-pressed') !== 'true'; try { if (!ac) audio(); await ac.resume(); } catch { return; } out.gain.value = on ? .7 : 0; b.setAttribute('aria-pressed', on); b.textContent = on ? 'Sound on' : 'Sound off'; };

// ---------- walking: the map stores the distance to the nearest solid, so you slide along furniture
const me = { x: .42, y: -2.45, h: 1.6, vx: 0, vy: 0, yaw: -3, pitch: -4, bob: 0, path: null }, RAD = .2; let nav, fov = 68;
function room(x, y) { const u = (x - nav.x) / nav.s - .5, v = (y - nav.y) / nav.s - .5, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, g = (i, j) => i < 0 || j < 0 || i >= nav.nx || j >= nav.ny ? 0 : nav.d[j * nav.nx + i] / 200; return (g(i, j) * (1 - a) + g(i + 1, j) * a) * (1 - b) + (g(i, j + 1) * (1 - a) + g(i + 1, j + 1) * a) * b; }
function stepTo(x, y) {
  const n = Math.max(1, Math.ceil(Math.hypot(x - me.x, y - me.y) / .05)), dx = (x - me.x) / n, dy = (y - me.y) / n;
  for (let k = 0; k < n; k++) { let px = me.x + dx, py = me.y + dy; for (let i = 0; i < 5; i++) { const d = room(px, py); if (d >= RAD) break; const e = .03; let gx = room(px + e, py) - room(px - e, py), gy = room(px, py + e) - room(px, py - e); const l = Math.hypot(gx, gy); if (l < 1e-6) break; px += gx / l * (RAD - d + .002); py += gy / l * (RAD - d + .002); } if (room(px, py) >= RAD - .02) { me.x = px; me.y = py; } else break; }
}
function route(tx, ty) { // breadth-first over the walking map, then straightened
  const { nx, ny, s, d } = nav, cell = (x, y) => Math.max(0, Math.min(ny - 1, (y - nav.y) / s | 0)) * nx + Math.max(0, Math.min(nx - 1, (x - nav.x) / s | 0)), ok = i => d[i] / 200 >= RAD + .02, pos = i => [nav.x + (i % nx + .5) * s, nav.y + ((i / nx | 0) + .5) * s];
  const from = cell(me.x, me.y), prev = new Int32Array(nx * ny).fill(-1), q = [from]; prev[from] = from; let best = from, bd = Infinity;
  for (let h = 0; h < q.length; h++) { const i = q[h], [x, y] = pos(i), e = Math.hypot(x - tx, y - ty); if (e < bd) { bd = e; best = i; } for (const o of [1, -1, nx, -nx, nx + 1, nx - 1, -nx + 1, -nx - 1]) { const j = i + o; if (j >= 0 && j < d.length && prev[j] < 0 && ok(j)) { prev[j] = i; q.push(j); } } }
  let P = []; for (let i = best; i !== from; i = prev[i]) P.unshift(pos(i)); const see = (a, b) => { const n = Math.ceil(Math.hypot(a[0] - b[0], a[1] - b[1]) / .04); for (let k = 1; k < n; k++) if (room(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n) < RAD + .01) return false; return true; };
  const R = []; let a = [me.x, me.y], i = 0; while (i < P.length) { let j = P.length - 1; while (j > i && !see(a, P[j])) j--; R.push(a = P[j]); i = j + 1; } return R;
}

const el = $('view'), keys = new Set(), pts = new Map(), stick = [0, 0]; let pinch = 0, drag = 0, locked = false, spinY = 0, spinP = 0;
el.onpointerdown = e => { el.focus({ preventScroll: true }); if (locked) { touchThing(0, 0); return; } el.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); drag = 0; el.classList.add('drag'); spinY = spinP = 0; };
el.onpointermove = e => {
  if (locked) { me.yaw += e.movementX * .09; me.pitch -= e.movementY * .09; return; }
  const o = pts.get(e.pointerId); if (!o) return; const s = cam.fov / innerHeight * 1.15, dx = e.clientX - o[0], dy = e.clientY - o[1]; drag += Math.abs(dx) + Math.abs(dy);
  if (pts.size === 1) { spinY = -dx * s; spinP = dy * s; me.yaw += spinY; me.pitch += spinP; } pts.set(e.pointerId, [e.clientX, e.clientY]);
  if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) fov *= pinch / d; pinch = d; }
};
el.onpointerup = el.onpointercancel = e => { const tap = pts.has(e.pointerId) && pts.size === 1 && drag < 6 && e.type === 'pointerup'; pts.delete(e.pointerId); pinch = 0; if (!pts.size) el.classList.remove('drag'); if (tap) touchThing(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2); };
el.addEventListener('wheel', e => { e.preventDefault(); fov *= 1 + Math.sign(e.deltaY) * .06; }, { passive: false });
const KEY = { KeyW: 1, KeyA: 1, KeyS: 1, KeyD: 1, ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1, KeyQ: 1, KeyE: 1, KeyC: 1, ShiftLeft: 1, ShiftRight: 1 };
addEventListener('keydown', e => { if (!KEY[e.code] || e.ctrlKey || e.metaKey || e.altKey) return; if (/^Arrow/.test(e.code)) e.preventDefault(); keys.add(e.code); me.path = null; });
addEventListener('keyup', e => keys.delete(e.code)); addEventListener('blur', () => keys.clear());
$('lock').onclick = async () => { el.focus({ preventScroll: true }); try { await el.requestPointerLock(); } catch { $('hint').textContent = 'Mouse steering is not available here. Drag to look instead.'; } };
document.addEventListener('pointerlockchange', () => { locked = document.pointerLockElement === el; pts.clear(); if (locked) { $('hint').textContent = 'Move the mouse to look, W A S D to walk. Press Esc to free the mouse.'; } else $('hint').textContent = HINT; });
const HINT = matchMedia('(pointer: coarse)').matches ? 'Walk with the round pad. Drag to look, or tap the floor to go there.' : $('hint').textContent; $('hint').textContent = HINT;
{ const s = $('stick'), k = s.firstElementChild; const set = e => { const r = s.getBoundingClientRect(); let x = (e.clientX - r.x) / 60 - 1, y = 1 - (e.clientY - r.y) / 60; const l = Math.max(1, Math.hypot(x, y)); stick[0] = x / l; stick[1] = y / l; k.style.transform = `translate(${stick[0] * 36}px,${-stick[1] * 36}px)`; me.path = null; }; s.onpointerdown = e => { s.setPointerCapture(e.pointerId); set(e); }; s.onpointermove = e => { if (s.hasPointerCapture(e.pointerId)) set(e); }; s.onpointerup = s.onpointercancel = () => { stick[0] = stick[1] = 0; k.style.transform = ''; }; }
function toggle(k) { lit[k] = lit[k] ? 0 : 1; document.querySelector(`[data-l=${k}]`).setAttribute('aria-pressed', !!lit[k]); }
function touchThing(x, y) { // click the fire or the tree to switch it, the floor to walk
  const r = new THREE.Raycaster(); r.setFromCamera(new THREE.Vector2(x, y), cam); const o = r.ray.origin, d = r.ray.direction, box = (a, b) => { const h = r.ray.intersectBox(new THREE.Box3(new THREE.Vector3(...a), new THREE.Vector3(...b)), new THREE.Vector3()); return h ? h.distanceTo(o) : Infinity; };
  const f = box([-1.98, 2.5, .06], [-1.02, 3, .86]), t = box([2.1, 1.45, .5], [3.15, 2.5, 2.4]), g = d.z < 0 ? -o.z / d.z : Infinity, best = Math.min(f, t, g); if (best === Infinity) return; if (best === f && f < 3.2) return toggle('fire'); if (best === t && t < 2.4) return toggle('tree'); if (locked || g === Infinity) return; me.path = route(o.x + d.x * g, o.y + d.y * g);
}
$('lights').innerHTML = LIGHTS.map(([k, n, c]) => `<button data-l="${k}" aria-pressed="true" style="--c:${c}"><i></i>${n}</button>`).join('');
$('lights').onclick = e => { const b = e.target.closest('button'); if (b) toggle(b.dataset.l); };
$('hide').onclick = e => { const c = document.body.classList.toggle('clean'); e.currentTarget.textContent = c ? 'Show controls' : 'Hide controls'; e.currentTarget.setAttribute('aria-pressed', c); };

const wait = s => new Promise(r => setTimeout(r, s * 1000)), say = (t, m) => { $('say').className = t ? m ? 'on msg' : 'on' : ''; if (t) $('say').textContent = t; };
let show = 1, finale = 0, next = 1.5;
$('midnight').onclick = async e => {
  const b = e.currentTarget; b.disabled = true; show = 0; el.focus({ preventScroll: true });
  for (let i = 10; i; i--) { say(String(i)); if (ac) puff(2200, .04, .2, 0); await wait(1); }
  say('Happy New Year 2027', 1); for (let i = 0; i < 12; i++) bell(i * 1.5); finale = 22; await wait(7); say(''); await wait(15); show = 1; b.disabled = false;
};

// ---------- frame
const buf = new THREE.Vector2(), fr = new THREE.Frustum(), mt4 = new THREE.Matrix4(), look = new THREE.Vector3(), gBox = new THREE.Sphere(new THREE.Vector3(-1.5, -3.36, 1.95), .9), wBox = [new THREE.Sphere(new THREE.Vector3(1.05, 3.1, 1.6), 1.45), new THREE.Sphere(new THREE.Vector3(3.7, -.75, 1.6), 1.45)]; let turn = 0; let W = 0, H = 0, last = 0, dpr = Math.min(devicePixelRatio, small ? 1.25 : 1.5), slow = 0, mirrors = !small, avg = 16, foot = 0;
function size() {
  if (innerWidth === W && innerHeight === H && size.d === dpr) return; W = innerWidth; H = innerHeight; size.d = dpr; renderer.setPixelRatio(dpr); renderer.setSize(W, H, false); renderer.getDrawingBufferSize(buf); hdr.setSize(buf.x, buf.y); for (const m of [floor, glass, ...panes]) m.rt.setSize(buf.x >> 1, buf.y >> 1); chain.forEach((c, i) => c.setSize(Math.max(2, buf.x >> i + 1), Math.max(2, buf.y >> i + 1))); cam.aspect = W / H;
}
function walk(dt) {
  const k = (...a) => a.some(x => keys.has(x)) ? 1 : 0; let f = k('KeyW', 'ArrowUp') - k('KeyS', 'ArrowDown') + stick[1], s = k('KeyD') - k('KeyA') + stick[0]; const turn = k('ArrowRight', 'KeyE') - k('ArrowLeft', 'KeyQ'); me.yaw += turn * 95 * dt;
  const y = me.yaw * Math.PI / 180, run = k('ShiftLeft', 'ShiftRight') ? 2.6 : 1.45; let tx = 0, ty = 0, l = Math.hypot(f, s);
  if (l > .05) { l = Math.max(1, l); f /= l; s /= l; tx = (Math.sin(y) * f + Math.cos(y) * s) * run; ty = (Math.cos(y) * f - Math.sin(y) * s) * run; }
  else if (me.path?.length) { const [px, py] = me.path[0], dx = px - me.x, dy = py - me.y, d = Math.hypot(dx, dy); if (d < .06) me.path.shift(); else { const v = me.path.length === 1 ? Math.min(1.5, d * 3 + .15) : 1.5; tx = dx / d * v; ty = dy / d * v; } }
  const a = 1 - Math.exp(-dt * 10); me.vx += (tx - me.vx) * a; me.vy += (ty - me.vy) * a; const ox = me.x, oy = me.y; if (Math.hypot(me.vx, me.vy) > .005) stepTo(me.x + me.vx * dt, me.y + me.vy * dt);
  const m = Math.hypot(me.x - ox, me.y - oy); if (me.path?.length && Math.hypot(tx, ty) > .3 && m < dt * .05) { me.stuck = (me.stuck || 0) + dt; if (me.stuck > .5) me.path = null; } else me.stuck = 0;
  me.bob += m * 4.4; foot += m; if (foot > .68) { foot = 0; if (ac && out.gain.value) puff(Math.abs(me.x + .05) < 1.55 && Math.abs(me.y - .18) < 1.1 ? 130 : 260, .09, .16, 0, 'lowpass'); } me.h += ((k('KeyC') ? .8 : 1.6) - me.h) * (1 - Math.exp(-dt * 8));
}
function frame(n, manual) {
  const raw = Math.max(0, n - last), dt = Math.min(.1, raw / 1000), t = shared.time.value += dt; last = n; size(); avg += (Math.min(200, raw) - avg) * .05;
  if (!manual) { slow = raw > 30 ? slow + 1 : Math.max(0, slow - 1); if (slow > 45 && document.visibilityState === 'visible') { slow = 0; if (dpr > 1) dpr = Math.max(1, dpr - .25); else if (mirrors) mirrors = false; else if (branches[0]?.userData.draw > branches[0]?.userData.n / 2) for (const b of branches) b.geometry.setDrawRange(0, b.userData.draw = Math.floor(b.userData.n / 12) * 6); } }
  walk(dt); if (!pts.size) { me.yaw += spinY; me.pitch += spinP; const f = Math.exp(-dt * 9); spinY *= f; spinP *= f; } me.pitch = Math.max(-85, Math.min(85, me.pitch)); fov = Math.max(26, Math.min(88, fov));
  cam.fov += ((W < H ? Math.min(92, fov * 1.2) : fov) - cam.fov) * Math.min(1, dt * 9); const y = me.yaw * Math.PI / 180, p = me.pitch * Math.PI / 180;
  cam.position.set(me.x, me.y, me.h + (still ? 0 : Math.sin(me.bob * 2) * .012)); cam.lookAt(look.set(Math.sin(y) * Math.cos(p), Math.cos(y) * Math.cos(p), Math.sin(p)).add(cam.position)); cam.updateProjectionMatrix(); cam.updateMatrixWorld(); shared.eye.value.copy(cam.position);
  for (const k in lit) level[k] += (lit[k] - level[k]) * Math.min(1, dt * 5); const fl = still ? 1 : 1 + .09 * Math.sin(t * 9.1) + .06 * Math.sin(t * 15.7 + 1) + .05 * Math.sin(t * 27.3 + 2), ca = still ? 1 : 1 + .02 * Math.sin(t * 11) + .015 * Math.sin(t * 17.3);
  shared.w.value.set(level.fire * fl, level.tree, level.lamps * ca, level.outside); shared.flash.value.set(0, 0, 0); if (ac) audio.roar.gain.value = .22 * near() * level.fire;
  next -= dt; finale = Math.max(0, finale - dt); if (next < 0) { if (finale) { fire(1); if (Math.random() < .5) fire(1); next = .12 + Math.random() * .3; } else { if (show) fire(); next = 1.2 + Math.random() * 3.5; } }
  shared.pix.value = 2 * Math.tan(cam.fov * Math.PI / 360) / buf.y; for (const q of shells) if (q.visible) { const u = q.material.uniforms; u.a.value += dt; u.px.value = buf.y / 900 * 70 / cam.fov * 1.5; if (u.a.value > 2.7) q.visible = false; shared.flash.value.addScaledVector(u.c.value, 2.2 * Math.exp(-u.a.value * 2.4)); }
  snow.material.uniforms.px.value = buf.y / Math.tan(cam.fov * Math.PI / 360);
  renderer.info.reset(); draw(envMix, envRT); renderer.setClearColor(0, 1);
  floor.on.value = glass.on.value = 0; fr.setFromProjectionMatrix(mt4.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); const seeGlass = mirrors && me.y > -3.2 && fr.intersectsSphere(gBox), seeFloor = mirrors && me.pitch < 25; if (seeFloor) floor.render(); if (seeGlass) glass.render(); if (mirrors) { const v = panes.filter((p, i) => fr.intersectsSphere(wBox[i])); if (v.length) v[turn++ % v.length].render(); } panes[0].on.value = +mirrors; floor.on.value = +seeFloor; glass.on.value = +seeGlass;
  renderer.setRenderTarget(hdr); renderer.clear(); renderer.render(scene, cam); renderer.render(glassScene, cam);
  down.uniforms.first.value = 1; let src = hdr; for (const c of chain) { down.uniforms.t.value = src.texture; down.uniforms.s.value.set(.75 / (src.width), .75 / (src.height)); draw(down, c); src = c; down.uniforms.first.value = 0; }
  for (let i = chain.length - 1; i; i--) { up.uniforms.t.value = chain[i].texture; up.uniforms.s.value.set(1 / chain[i].width, 1 / chain[i].height); draw(up, chain[i - 1]); }
  film.uniforms.t.value = hdr.texture; film.uniforms.b.value = chain[0].texture; draw(film, null);
}
function loop(n) { frame(n); requestAnimationFrame(loop); }

try {
  const folder = small ? 'mobile-v1/' : '';
  const getJSON = async path => JSON.parse(await (await load(path)).text());
  const [R, mobile] = await Promise.all([getJSON('room.json'), small ? getJSON(folder + 'index.json') : null]);
  const atlas = mobile || R;
  index = atlas.files;
  done = 0;
  total = atlas.packs.concat(Object.values(R.bytes)).reduce((a, b) => a + b);
  const names = new Set(), T = {}, groups = new Map();
  for (const m of Object.values(R.mats)) if (m.tex) { names.add(`t_${m.tex}_c`); if (m.mR || m.mM || m.mA) names.add(`t_${m.tex}_r`); if (m.nor) names.add(`t_${m.tex}_n`); }
  const maps = ['shell', 'trim', 'furn', 'rug'].flatMap(k => GROUPS.map(g => `lm_${k}_${g}`));
  function queue(key, options) {
    const file = key + '.webp', id = index[file][0];
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push({ key, file, options });
  }
  for (const key of names) queue(key);
  for (const key of maps) queue(key, { repeat: false });
  for (const key of GROUPS) queue('env_' + key, { mip: false });
  queue('rug', { repeat: false });
  queue('sky', { mip: false });
  queue('skymask', { mip: false });

  // Fetch compressed data in parallel. Never retain all decoded atlases together.
  const [geo, inst, vol, fl, packs, phone, im2be] = await Promise.all([
    bytes('geo.bin'), bytes('inst.bin'), bytes('vol.bin'), bytes('fire.bin'),
    Promise.all(Array.from(groups.keys(), id => load(`${folder}sheet${id}.webp`))),
    picture('phone.webp'), picture('im2be.webp')
  ]);
  Object.assign(T, { phone, im2be });
  let completed = 0;
  for (const items of groups.values()) {
    $('msg').textContent = `Preparing the room (${completed + 1}/${groups.size})`;
    const blob = packs[completed];
    const sheet = await createImageBitmap(blob.slice(0, blob.size, 'image/webp'), RAW);
    try {
      for (const { key, file, options } of items) {
        T[key] = await tex(sheet, file, options);
      }
    } finally {
      sheet.close();
      packs[completed] = null;
    }
    $('bar').firstChild.style.width = (85 + 14 * ++completed / groups.size) + '%';
    if (small) await new Promise(resolve => requestAnimationFrame(resolve));
  }
  $('msg').textContent = 'Lighting the candles';
  GROUPS.forEach((k, i) => { envMix.uniforms['e' + i].value = T['env_' + k]; });
  for (const [k, v] of Object.entries(R.vols)) { const [x, y, z] = v.n, t = new THREE.Data3DTexture(new Uint8Array(vol, v.o, x * y * z * 16), x, y, z * 4); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; VOLS[k] = { t, lo: new THREE.Vector3(...v.lo), hi: new THREE.Vector3(...v.hi), n: new THREE.Vector3(...v.n) }; }
  nav = R.nav; nav.d = Uint8Array.from(atob(nav.d), c => c.charCodeAt(0));
  { // find the two glass planes in the window mesh
    const c = R.chunks.find(c => c.m === 'Window glass'), p = new Uint16Array(geo, c.p, c.nv * 4), n = new Int8Array(geo, c.n, c.nv * 4), sum = [0, 0], k = [0, 0];
    for (let i = 0; i < c.nv; i++) { if (n[i * 4 + 1] < -100) { sum[0] += p[i * 4 + 1] / 65535 * c.ex[1] + c.lo[1]; k[0]++; } else if (n[i * 4] < -100) { sum[1] += p[i * 4] / 65535 * c.ex[0] + c.lo[0]; k[1]++; } }
    panes.push(new Mirror(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, sum[0] / k[0], 0)), new Mirror(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(sum[1] / k[1], 0, 0))); panes.at = [sum, k]; W = 0;
  }
  for (const c of R.chunks) surface(c, R, geo, T); greenery(R, inst); ornaments(R); rug(T, R); outside(T); weather(T); hearth(R, fl); guests(T);
  requestAnimationFrame(n => { last = n; loop(n); $('bar').firstChild.style.width = '100%'; $('load').classList.add('done'); el.focus({ preventScroll: true }); });
  window.salon = { me, lit, fire, keys, room, route, scene, panes, renderer, film, Mirror, set: (x, y, yaw, pitch, h, f) => { Object.assign(me, { x, y, yaw, pitch, vx: 0, vy: 0, path: null }); if (h) me.h = h; if (f) fov = cam.fov = f; spinY = spinP = 0; }, step: (s, n = 1) => { for (let i = 0; i < n; i++) frame(last + s * 1000, true); }, info: () => ({ dpr, mirrors, ms: +avg.toFixed(1), tris: renderer.info.render.triangles, calls: renderer.info.render.calls, small }) };
} catch (e) { console.error(e); $('msg').textContent = location.protocol === 'file:' ? 'This page cannot load the room when opened as a file. Open it from its web address instead.' : 'The room did not load. Reload the page to try again.'; }
