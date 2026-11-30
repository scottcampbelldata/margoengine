var e=class extends Error{constructor(e,t){super(t),this.name=`MargoError`,this.code=e}static[Symbol.hasInstance](e){return e instanceof Error&&e.name===`MargoError`}},t=e=>e<=.04045?e/12.92:((e+.055)/1.055)**2.4,n=e=>e<0?-t(-e):t(e);/* @__NO_SIDE_EFFECTS__ */
function r(e){let[t,n,r,i,a,o,s,c,l]=e,u=a*l-o*c,d=o*s-i*l,f=i*c-a*s,p=t*u+n*d+r*f;return[u,r*c-n*l,n*o-r*a,d,t*l-r*s,r*i-t*o,f,n*s-t*c,t*a-n*i].map(e=>e/p)}var i=/* @__NO_SIDE_EFFECTS__ */ (e,t)=>e.map((n,r)=>{let i=r-r%3,a=r%3;return e[i]*t[a]+e[i+1]*t[3+a]+e[i+2]*t[6+a]});/* @__NO_SIDE_EFFECTS__ */
function a(e,t,n,i){let[a,o,s,c]=[e,t,n,i].map(e=>[e[0]/e[1],1,(1-e[0]-e[1])/e[1]]),l=[a[0],o[0],s[0],a[1],o[1],s[1],a[2],o[2],s[2]],u=/* @__PURE__ */ r(l),d=[0,1,2].map(e=>u[e*3]*c[0]+u[e*3+1]*c[1]+u[e*3+2]*c[2]);return l.map((e,t)=>e*d[t%3])}var o=[.3127,.329],s=/* @__PURE__ */ Object.freeze(/* @__PURE__ */ i(/* @__PURE__ */ r(/* @__PURE__ */ a([.64,.33],[.3,.6],[.15,.06],o)),/* @__PURE__ */ a([.68,.32],[.265,.69],[.15,.06],o)));function c(e,t,n,r){let i=t[0],a=t[1],o=t[2];n[r]=e[0]*i+e[1]*a+e[2]*o,n[r+1]=e[3]*i+e[4]*a+e[5]*o,n[r+2]=e[6]*i+e[7]*a+e[8]*o}function l(e,t,r,i,a,o){let l=i===`srgb`||i===`display-p3`?[n(e),n(t),n(r)]:[e,t,r];i===`display-p3`||i===`display-p3-linear`?c(s,l,a,o):(a[o]=l[0],a[o+1]=l[1],a[o+2]=l[2])}var u=[`srgb`,`srgb-linear`,`display-p3`,`display-p3-linear`];function d(e){let t=/^color\(\s*([a-z0-9-]+)\s+([^)]*)\)$/i.exec(e.trim());if(!t)return null;let n=t[1].toLowerCase(),r=t[2].split(`/`)[0].trim().split(/[\s,]+/);if(!u.includes(n))throw TypeError(`Color space '${t[1]}' is unknown; use srgb, srgb-linear, display-p3 or display-p3-linear`);let i=r.map(e=>e.endsWith(`%`)?parseFloat(e)/100:Number(e));if(i.length!==3||!i.every(Number.isFinite))throw TypeError(`Color '${e}' needs three numbers: color(${n} r g b)`);return{rgb:i,space:n}}function f(e){let t=/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(e)?.[1];return t?(t.length<4?t.replace(/./g,`$&$&`):t).padEnd(8,`f`).match(/../g).map(e=>parseInt(e,16)/255):void 0}function p(e,n=[0,0,0],r=0){let i;if(typeof e==`number`){if(!Number.isInteger(e)||e<0||e>16777215)throw RangeError(`Numeric colors must be 0x000000..0xffffff`);i=[e>>16&255,e>>8&255,e&255].map(e=>t(e/255))}else if(typeof e==`string`&&/^\s*color\(/i.test(e)){let{rgb:t,space:n}=d(e);i=[0,0,0],l(t[0],t[1],t[2],n,i,0)}else if(typeof e==`string`){let n=f(e);if(!n)throw TypeError(`Color strings must be #rrggbb or #rgb`);i=n.slice(0,3).map(t)}else if(e&&typeof e==`object`&&e.length===3){if(i=[e[0],e[1],e[2]],i.some(e=>typeof e!=`number`||!Number.isFinite(e)||e<0))throw RangeError(`Linear RGB colors must be finite and non-negative`)}else throw TypeError(`Expected a color`);return n[r]=i[0],n[r+1]=i[1],n[r+2]=i[2],n}var m=e=>{let t=Math.imul(e^e>>>15,e|1);return t^=t+Math.imul(t^t>>>7,t|61),((t^t>>>14)>>>0)/4294967296},h=1831565813;function g(e=0){let t=e|0;return()=>m(t=t+h|0)}var _=`
struct Boid {
  pos: vec4f,
  vel: vec4f,
}
struct Sim {

  counts: vec4u,

  boundsCenter: vec4f,

  boundsHalf: vec4f,

  radii: vec4f,

  weights: vec4f,

  speeds: vec4f,

  limits: vec4f,

  anim: vec4f,

  entities: vec4u,

  debug: vec4u,

  attractors: array<vec4f, 32>,

  predators: array<vec4f, 32>,

  obstacles: array<vec4f, 64>,

  zonal: vec4f,

  flowBox: vec4f,
  flowStep: vec4f,
  flow: array<vec4f, 64>,


  fields: array<vec4f, 20>,

  wander: vec4f,

  pathA: vec4f,
  pathB: vec4f,

  path: array<vec4f, 16>,
}
@group(0) @binding(0) var<uniform> sim: Sim;




const SD_MASS = 0.08;
const SD_HARD = 0.2;
const SD_WS = 1.0;
const SD_WA = 2.0;
const SD_WC = 1.0;
const SD_WRAND = 0.01;
const SD_TAU = 10.0;
const SD_DRAG0 = 0.24;
const SD_ROLL = 10.0;
const SD_COS_VIEW = -0.95105652;
const SD_G = 9.81;


fn flowAt(p: vec3f) -> vec3f {
  if (sim.flowStep.w < 0.5) { return vec3f(0.0); }
  let g = clamp((p - sim.flowBox.xyz) / sim.flowStep.xyz, vec3f(0.0), vec3f(3.0));
  let c = min(vec3u(floor(g)), vec3u(2u));
  let t = g - vec3f(c);
  var u = vec3f(0.0);
  for (var k = 0u; k < 8u; k = k + 1u) {
    let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let w = select(1.0 - t.x, t.x, o.x == 1u) * select(1.0 - t.y, t.y, o.y == 1u) * select(1.0 - t.z, t.z, o.z == 1u);
    let q = c + o;
    u = u + sim.flow[q.x + 4u * q.y + 16u * q.z].xyz * w;
  }
  return u;
}

fn pcgWander(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

fn wanderWave(x: f32) -> f32 {
  let t = abs(fract(x) * 2.0 - 1.0);
  return 2.0 * t * t * (3.0 - 2.0 * t) - 1.0;
}


fn wanderAt(i: u32, p: vec3f) -> vec3f {
  var dirs = array<vec3f, 6>(
    vec3f(0.8, 0.6, 0.0), vec3f(0.0, 0.8, 0.6), vec3f(0.6, 0.0, 0.8),
    vec3f(-0.6, 0.8, 0.0), vec3f(0.0, -0.6, 0.8), vec3f(0.8, 0.0, -0.6),
  );
  let q = p * sim.wander.y;
  let root = pcgWander(i ^ sim.debug.w);
  var w = vec3f(0.0);
  for (var j = 0u; j < 6u; j = j + 1u) {
    let phase = f32(pcgWander(root + j)) / 4294967296.0;
    w[j / 2u] = w[j / 2u] + 0.5 * wanderWave(dot(q, dirs[j]) + phase);
  }
  return w;
}



fn pathTarget(f: vec3f) -> vec4f {
  let n = u32(sim.pathA.x);
  let closed = sim.pathA.y > 0.5;
  let total = sim.pathB.z;
  let segs = select(n - 1u, n, closed);
  var best = 3.4e38;
  var bestS = 0.0;
  for (var j = 0u; j < segs; j = j + 1u) {
    let a = sim.path[j];
    let b = sim.path[(j + 1u) % n];
    let e = b.xyz - a.xyz;
    let l2 = dot(e, e);
    var t = 0.0;
    if (l2 > 0.0) { t = clamp(dot(f - a.xyz, e) / l2, 0.0, 1.0); }
    let dv = f - a.xyz - e * t;
    let d2 = dot(dv, dv);
    if (d2 < best) {
      best = d2;
      bestS = a.w + t * sqrt(l2);
    }
  }
  if (best <= sim.pathA.z * sim.pathA.z) { return vec4f(0.0); }
  var s = bestS + sim.pathA.w;
  if (closed) { s = s - floor(s / total) * total; } else { s = min(s, total); }
  var goalPt = vec3f(0.0);
  for (var j = 0u; j < segs; j = j + 1u) {
    let a = sim.path[j];
    let b = sim.path[(j + 1u) % n];
    let sB = select(b.w, total, j + 1u == n);
    if (s <= sB || j == segs - 1u) {
      let l = sB - a.w;
      var t = 0.0;
      if (l > 0.0) { t = clamp((s - a.w) / l, 0.0, 1.0); }
      goalPt = a.xyz + (b.xyz - a.xyz) * t;
      break;
    }
  }
  return vec4f(goalPt, 1.0);
}

fn hashCell(c: vec3i) -> u32 {
  return ((bitcast<u32>(c.x) * 73856093u) ^ (bitcast<u32>(c.y) * 19349663u) ^ (bitcast<u32>(c.z) * 83492791u)) & sim.counts.z;
}
fn cellOf(p: vec3f) -> vec3i {
  return vec3i(floor(p * sim.radii.w));
}
`;_+``,_+``,_+``,_+``,_+``,_+``,_+``,_+``;var v=`
struct Boid {
  pos: vec4f,
  vel: vec4f,
}
struct RenderUniform {
  camera: mat4x4f,

  eyeScale: vec4f,

  lightDirAmb: vec4f,

  primaryFlap: vec4f,

  accentMode: vec4f,

  lightColorEncode: vec4f,

  ambientLit: vec4f,
}
@group(0) @binding(0) var<uniform> r: RenderUniform;
@group(0) @binding(1) var<storage, read> boids: array<Boid>;

@group(0) @binding(2) var<storage, read> meshCorners: array<vec4f>;
struct Out {
  @builtin(position) clip: vec4f,
  @location(0) normal: vec3f,
  @location(1) color: vec3f,
  @location(2) world: vec3f,
}

fn boidHash(v: u32) -> f32 {
  var x = v * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  x = (x >> 22u) ^ x;
  return f32(x & 0xffffu) / 65535.0;
}
fn encodeSrgb(c: vec3f) -> vec3f {
  let k = max(c, vec3f(0.0));
  return select(1.055 * pow(k, vec3f(1.0 / 2.4)) - 0.055, k * 12.92, k <= vec3f(0.0031308));
}
@vertex
fn vertex(@builtin(vertex_index) corner: u32, @builtin(instance_index) instance: u32) -> Out {
  let b = boids[instance];
  let cPos = meshCorners[corner * 2u];
  let cNrm = meshCorners[corner * 2u + 1u];
  var lp = cPos.xyz;
  var ln = cNrm.xyz;
  let w = cPos.w;
  let phase = b.pos.w;
  let amp = r.primaryFlap.w;
  if (r.accentMode.w < 0.5) {

    let flap = sin(phase) * amp * w;
    lp.y = lp.y + flap * abs(lp.x);
    let tilt = flap * select(-1.0, 1.0, lp.x >= 0.0) * 0.45;
    ln = normalize(vec3f(ln.x - tilt, ln.y + 0.1, ln.z));
  } else {

    let wave = sin(phase + lp.z * 3.5) * amp * w;
    lp.x = lp.x + wave * 0.55;
    let twist = cos(phase + lp.z * 3.5) * amp * w * 0.35;
    ln = normalize(vec3f(ln.x, ln.y, ln.z - twist));
  }

  let spd = length(b.vel.xyz);
  let fwd = select(vec3f(0.0, 0.0, 1.0), b.vel.xyz / max(spd, 1e-5), spd > 1e-5);
  let upHint = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(fwd.y) > 0.96);
  let right0 = normalize(cross(upHint, fwd));
  let up0 = cross(fwd, right0);
  let cb = cos(b.vel.w);
  let sb = sin(b.vel.w);
  let right = right0 * cb + up0 * sb;
  let up = -right0 * sb + up0 * cb;
  let world = b.pos.xyz + (right * lp.x + up * lp.y + fwd * lp.z) * r.eyeScale.w;
  var o: Out;
  o.clip = r.camera * vec4f(world, 1.0);
  o.normal = normalize(right * ln.x + up * ln.y + fwd * ln.z);
  o.color = mix(r.primaryFlap.rgb, r.accentMode.rgb, clamp(cNrm.w * 0.72 + boidHash(instance) * 0.28, 0.0, 1.0));
  o.world = world;
  return o;
}
@fragment
fn fragment(i: Out) -> @location(0) vec4f {

  let n = normalize(i.normal);
  let v = normalize(r.eyeScale.xyz - i.world);
  let ndl = max(dot(n, r.lightDirAmb.xyz), 0.0);
  let hemi = 0.5 + 0.5 * n.y;
  let amb = r.lightDirAmb.w;
  let rim = pow(1.0 - max(dot(n, v), 0.0), 2.5) * 0.22;
  let lit = amb * (0.65 + 0.35 * hemi) + (1.0 - amb) * ndl;
  let rgb = i.color * r.lightColorEncode.rgb * lit + r.accentMode.rgb * rim;
  return vec4f(select(rgb, encodeSrgb(rgb), r.lightColorEncode.w > 0.5), 1.0);
}
`;v.slice(v.indexOf(`@fragment`));var y=`
struct DebugUniform {
  camera: mat4x4f,

  boundsCenterShape: vec4f,

  boundsHalfRad: vec4f,

  radiiVision: vec4f,

  flags: vec4f,

  velocity: vec4f,
}
@group(0) @binding(0) var<uniform> d: DebugUniform;
struct Out {
  @builtin(position) clip: vec4f,
  @location(0) color: vec3f,
}
fn encodeSrgb(c: vec3f) -> vec3f {
  let k = max(c, vec3f(0.0));
  return select(1.055 * pow(k, vec3f(1.0 / 2.4)) - 0.055, k * 12.92, k <= vec3f(0.0031308));
}
@fragment
fn fragment(i: Out) -> @location(0) vec4f {
  return vec4f(select(i.color, encodeSrgb(i.color), d.flags.w > 0.5), 1.0);
}
`;y+``,y+``;var b=1048576,x=.05,S=.075/1.05,C=.28*.45/.5,w=/* @__PURE__ */ Object.freeze({bird:Object.freeze({species:`European starling (Sturnus vulgaris)`,scale:.2,separationRadius:1.05,neighborRadius:2.9,minSpeed:6.9,cruiseSpeed:10.6,maxSpeed:15.2,maxForce:14,maxTurnAccel:12,boundsHalfSize:Object.freeze([18,10,18]),boundsMargin:3,predatorRadius:6,responseSeconds:.5}),fish:Object.freeze({species:`rummy-nose tetra (Hemigrammus rhodostomus)`,scale:.0155,separationRadius:.03,neighborRadius:.2,orientationRadius:.075,minSpeed:.0155,cruiseSpeed:.14,maxSpeed:.28,maxForce:C*14/12,maxTurnAccel:C,boundsHalfSize:Object.freeze([18*S,10*S,18*S]),boundsMargin:3*S,predatorRadius:6*S,responseSeconds:.8})}),T=/* @__PURE__ */ Object.freeze({count:4096,seed:1337,preset:`bird`,boundsMargin:3,boundsStrength:6,separation:1.8,alignment:1.1,cohesion:1,neighborRadius:2.9,separationRadius:1.05,visionAngle:Math.PI*1.5,maxNeighbors:7,minSpeed:6.9,maxSpeed:15.2,maxForce:14,maxTurnAccel:12,scale:.2,bankStrength:.55,flapAmplitude:.45,ambient:.38});function E(t){return new e(`unsupported`,`${t} See https://margoengine.com/errors#flocking`)}function D(e){return Math.max(e.neighborRadius,e.separationRadius)}function ee(e){let t=Math.imul(e>>>0,747796405)+2891336453>>>0,n=Math.imul((t>>>(t>>>28)+4^t)>>>0,277803737)>>>0;return(n>>>22^n)>>>0}var O=/* @__PURE__ */ new Float32Array(1),k=new Uint32Array(O.buffer);function A(e){return O[0]=e,k[0]}var j=[.8,.6,0,0,.8,.6,.6,0,.8,-.6,.8,0,0,-.6,.8,.8,0,-.6];function M(e){let t=Math.abs((e-Math.floor(e))*2-1);return 2*t*t*(3-2*t)-1}function te(e,t,n,r,i,a){let o=n*e.wanderInvScale,s=r*e.wanderInvScale,c=i*e.wanderInvScale,l=ee((t^e.seedHash)>>>0);for(let e=0;e<3;e++){let t=0;for(let n=0;n<2;n++){let r=e*2+n,i=r*3,a=ee(l+r>>>0)/4294967296;t+=M(o*j[i]+s*j[i+1]+c*j[i+2]+a)}a[e]=.5*t}}var ne=[0,0,0];function re(e,t,n,r,i){let{points:a,count:o,loop:s,length:c}=e,l=s?o:o-1,u=1/0,d=0;for(let e=0;e<l;e++){let i=e*4,s=(e+1)%o*4,c=a[s]-a[i],l=a[s+1]-a[i+1],f=a[s+2]-a[i+2],p=c*c+l*l+f*f,m=p>0?((t-a[i])*c+(n-a[i+1])*l+(r-a[i+2])*f)/p:0;m=m<0?0:m>1?1:m;let h=t-a[i]-c*m,g=n-a[i+1]-l*m,_=r-a[i+2]-f*m,v=h*h+g*g+_*_;v<u&&(u=v,d=a[i+3]+m*Math.sqrt(p))}if(u<=e.radius*e.radius)return!1;let f=d+e.lookahead;f=s?f-Math.floor(f/c)*c:Math.min(f,c);for(let e=0;e<l;e++){let t=e*4,n=(e+1)%o*4,r=e+1===o?c:a[n+3];if(f<=r||e===l-1){let e=r-a[t+3],o=e>0?Math.min(1,Math.max(0,(f-a[t+3])/e)):0;i[0]=a[t]+(a[n]-a[t])*o,i[1]=a[t+1]+(a[n+1]-a[t+1])*o,i[2]=a[t+2]+(a[n+2]-a[t+2])*o;break}}return!0}var ie=[0,0,0];function N(e){return e>32768?65536:e>12288?32768:16384}function ae(e,t,n,r){let i=Math.imul(e|0,73856093),a=Math.imul(t|0,19349663),o=Math.imul(n|0,83492791);return(i^a^o)>>>0&r}var P=(e,t,n,r,i=1/0)=>{let a=e===void 0?t:e;if(typeof a!=`number`||!Number.isFinite(a)||a<r||a>i)throw E(`Flock ${n} is ${String(a)}; pass a finite number from ${r} to ${i}.`);return a},F=(e,t,n,r,i)=>{let a=e===void 0?t:e;if(typeof a!=`number`||!Number.isInteger(a)||a<r||a>i)throw E(`Flock ${n} is ${String(a)}; pass a whole number from ${r} to ${i}.`);return a},I=(e,t)=>{let n=e;if(!n||n.length!==3||![0,1,2].every(e=>typeof n[e]==`number`&&Number.isFinite(n[e])))throw E(`Flock ${t} must be three finite numbers [x, y, z].`);return n},oe=(e,t)=>{let n=/* @__PURE__ */ new Float32Array(3);try{p(e,n,0)}catch(e){throw E(`Flock ${t} is not a colour (${e.message}); pass a hex string or linear [r, g, b].`)}return[n[0],n[1],n[2]]},se=(e,t,n)=>{let r=e??[];if(!Array.isArray(r)||r.length>t)throw E(`Flock ${n} must be an array of at most ${t} items; pass fewer.`);return r.forEach((e,t)=>{if(!e||typeof e!=`object`)throw E(`Flock ${n}[${t}] must be an object with a position.`)}),r};function ce(e,t){if(e==null)return null;let n=typeof e==`object`?e.points:void 0;if(!Array.isArray(n)||n.length<2||n.length>16)throw E(`Flock path.points must be an array of 2 to 16 points; pass e.g. [[0, 0, 0], [10, 0, 0]].`);let r=n.length,i=!!(e.loop??!1),a=new Float64Array(r*4),o=0;for(let e=0;e<r;e++){let t=I(n[e],`path.points[${e}]`);e>0&&(o+=Math.hypot(t[0]-a[e*4-4],t[1]-a[e*4-3],t[2]-a[e*4-2])),a.set([t[0],t[1],t[2],o],e*4)}if(i&&(o+=Math.hypot(a[0]-a[r*4-4],a[1]-a[r*4-3],a[2]-a[r*4-2])),!(o>1e-6))throw E(`Flock path has zero length; pass at least two different points.`);return{points:a,count:r,loop:i,radius:P(e.radius,t,`path.radius`,0),lookahead:P(e.lookahead,2*t,`path.lookahead`,1e-6),predictSeconds:P(e.predictSeconds,.5,`path.predictSeconds`,0),strength:P(e.strength,2.5,`path.strength`,0),length:o}}var le=/* @__PURE__ */ new WeakMap;function ue(e){let t=e??[];if(!Array.isArray(t)||t.length>4)throw E(`Flock fields must be an array of at most 4 items; pass fewer.`);let n=0;return t.map((e,t)=>{let r=`fields[${t}]`;if(!e||typeof e!=`object`||!e.field||typeof e.field!=`object`)throw E(`Flock ${r} must be an object with a field (a MeshSDF from bakeSDF of @margoengine/bvh/sdf).`);let i=e.field,a=i.size;if(!a||a.length!==3||![0,1,2].every(e=>Number.isInteger(a[e])&&a[e]>=2&&a[e]<=512))throw E(`Flock ${r}.field.size must be three whole numbers from 2 to 512.`);let o=I(i.min,`${r}.field.min`),s=I(i.max,`${r}.field.max`);if(![0,1,2].every(e=>s[e]>o[e]))throw E(`Flock ${r}.field.max must be above its min on every axis.`);let c=a[0]*a[1]*a[2];if(n+=c,n>1048576)throw E(`Flock fields hold more than ${b} samples in all; bake a lower resolution.`);if(!i.data||i.data.length!==c)throw E(`Flock ${r}.field.data must hold size[0] * size[1] * size[2] = ${c} samples.`);if(le.get(i)!==i.data){for(let e=0;e<c;e++)if(!Number.isFinite(i.data[e]))throw E(`Flock ${r}.field.data[${e}] is not finite; bake it again.`);le.set(i,i.data)}let l=e.body?xe(e.body.position,`${r}.body.position`):I(e.position??[0,0,0],`${r}.position`),u=e.body?.rotation??e.rotation??[0,0,0,1];if(!u||u.length!==4||![0,1,2,3].every(e=>Number.isFinite(u[e])))throw E(`Flock ${r}.rotation must be four finite numbers [x, y, z, w].`);let d=Math.hypot(u[0],u[1],u[2],u[3]);if(!(d>1e-6))throw E(`Flock ${r}.rotation must not be zero; pass [0, 0, 0, 1].`);return{data:i.data,size:[a[0],a[1],a[2]],min:o,spacing:[0,1,2].map(e=>(s[e]-o[e])/(a[e]-1)),position:[l[0],l[1],l[2]],rotation:[u[0]/d,u[1]/d,u[2]/d,u[3]/d],margin:e.margin===void 0?0:P(e.margin,0,`${r}.margin`,.001),strength:P(e.strength,8,`${r}.strength`,0)}})}function de(e,t,n,r,i,a){let o=e[0]*t,s=e[1]*t,c=e[2]*t,l=e[3],u=2*(s*i-c*r),d=2*(c*n-o*i),f=2*(o*r-s*n);a[0]=n+l*u+(s*f-c*d),a[1]=r+l*d+(c*u-o*f),a[2]=i+l*f+(o*d-s*u)}function fe(e,t,n,r,i){let a=pe;de(e.rotation,-1,t-e.position[0],n-e.position[1],r-e.position[2],a);let o=e.size[0],s=o*e.size[1],c=e.data,l=0;for(let t=0;t<3;t++){let n=e.min[t]+e.spacing[t]*(e.size[t]-1),r=Math.min(Math.max(a[t],e.min[t]),n);L[t]=a[t]-r,l+=L[t]*L[t];let i=(r-e.min[t])/e.spacing[t],o=Math.min(Math.floor(i),e.size[t]-2);R[t]=o,z[t]=i-o}let u=R[0]+R[1]*o+R[2]*s,d=z[0],f=z[1],p=z[2],m=c[u],h=c[u+1],g=c[u+o],_=c[u+o+1],v=c[u+s],y=c[u+s+1],b=c[u+s+o],x=c[u+s+o+1],S=m+(h-m)*d,C=g+(_-g)*d,w=v+(y-v)*d,T=b+(x-b)*d,E=S+(C-S)*f,D=w+(T-w)*f,ee=E+(D-E)*p,O=Math.sqrt(l),k=((1-p)*((1-f)*(h-m)+f*(_-g))+p*((1-f)*(y-v)+f*(x-b)))/e.spacing[0],A=((1-p)*(C-S)+p*(T-w))/e.spacing[1],j=(D-E)/e.spacing[2];O>0&&(L[0]!==0&&(k=L[0]/O),L[1]!==0&&(A=L[1]/O),L[2]!==0&&(j=L[2]/O));let M=Math.hypot(k,A,j);return M>1e-12?de(e.rotation,1,k/M,A/M,j/M,i):(i[0]=0,i[1]=1,i[2]=0),ee+O}var pe=[0,0,0],L=[0,0,0],R=[0,0,0],z=[0,0,0];function me(e){if(e==null)return null;if(typeof e!=`object`)throw E(`Flock lit must be an object; pass {} for the sun, or { lights, shadows }.`);for(let t of[`lights`,`shadows`]){let n=e[t];if(n!==void 0&&(!n||typeof n.pbr!=`function`||typeof n.bindings!=`function`))throw E(`Flock lit.${t} must be ${t===`lights`?`Clustered`:`Shadows`} or have pbr and bindings.`)}return e}function he(e={},t){if(typeof e!=`object`||!e)throw E(`GPUFlock options must be an object; pass {} or a GPUFlockOptions literal.`);let n=t??F(e.count,T.count,`count`,1,262144),r=F(e.seed,T.seed,`seed`,-2147483648,2147483647),i=e.preset??T.preset;if(i!==`bird`&&i!==`fish`)throw E(`Flock preset is ${String(i)}; pass 'bird' or 'fish'.`);let a=w[i],o=e.bounds??{shape:`box`,halfSize:a.boundsHalfSize};if(!o||typeof o!=`object`||o.shape!==`box`&&o.shape!==`sphere`)throw E(`Flock bounds must have shape 'box' or 'sphere'; pass { shape: 'box', halfSize: [18, 10, 18] }.`);let s=I(o.center??[0,0,0],`bounds.center`),c,l;if(o.shape===`box`){let e=I(o.halfSize,`bounds.halfSize`);if(!(e[0]>0&&e[1]>0&&e[2]>0))throw E(`Flock bounds.halfSize components must be above 0; pass positive half-extents.`);c=[e[0],e[1],e[2]],l=Math.hypot(e[0],e[1],e[2])}else l=P(o.radius,a.boundsHalfSize[0],`bounds.radius`,.001),c=[l,l,l];let u=P(e.separationRadius,a.separationRadius,`separationRadius`,.005),d=e.fidelity===`high`&&i!==`fish`,f=P(e.neighborRadius,d?Math.max(a.neighborRadius,4*u):a.neighborRadius,`neighborRadius`,.01),p=P(e.visionAngle,T.visionAngle,`visionAngle`,.05,Math.PI*2),m=F(e.maxNeighbors,T.maxNeighbors,`maxNeighbors`,1,128),h=P(e.minSpeed,a.minSpeed,`minSpeed`,.01),g=P(e.maxSpeed,Math.max(a.maxSpeed,h),`maxSpeed`,h),_=P(e.maxForce,a.maxForce,`maxForce`,.01),v=P(e.maxTurnAccel,a.maxTurnAccel,`maxTurnAccel`,.01),y=se(e.attractors,16,`attractors`);y.forEach((e,t)=>{I(e.position,`attractors[${t}].position`),P(e.strength,2.5,`attractors[${t}].strength`,0),P(e.radius,0,`attractors[${t}].radius`,0)});let b=se(e.predators,16,`predators`).map((e,t)=>({...e,radius:e.radius??a.predatorRadius,...e.body?{position:xe(e.body.position,`predators[${t}].body.position`),velocity:e.body.linearVelocity?xe(e.body.linearVelocity,`predators[${t}].body.linearVelocity`):e.velocity}:{}}));b.forEach((e,t)=>{I(e.position,`predators[${t}].position`),P(e.radius,6,`predators[${t}].radius`,.01),P(e.strength,12,`predators[${t}].strength`,0),e.velocity!==void 0&&I(e.velocity,`predators[${t}].velocity`)});let x=e.fidelity??`fast`;if(x!==`fast`&&x!==`high`)throw E(`Flock fidelity is ${String(x)}; pass 'fast' or 'high'.`);if(u>f&&x===`high`)throw E(`Flock separationRadius is above neighborRadius; the high tier needs it at or below.`);let S=P(e.orientationRadius,Math.max(Math.min(u,f),Math.min(f,a.orientationRadius??(u+f)*.5)),`orientationRadius`,Math.min(u,f),f),C=se(e.obstacles,32,`obstacles`).map((e,t)=>e.body?{...e,position:xe(e.body.position,`obstacles[${t}].body.position`)}:e),D=e.flow??null;if(D!==null&&(typeof D!=`object`||typeof D.sample!=`function`))throw E(`Flock flow must be a FlowField with a sample(x, y, z, t, out) method, or null for still air.`);C.forEach((e,t)=>{I(e.position,`obstacles[${t}].position`),P(e.radius,NaN,`obstacles[${t}].radius`,.01),P(e.strength,8,`obstacles[${t}].strength`,0)});let O=I(e.lightDirection??[.45,1,.35],`lightDirection`),k=Math.hypot(O[0],O[1],O[2]);if(!(k>1e-6))throw E(`Flock lightDirection must not be zero; pass e.g. [0.45, 1, 0.35].`);let A=e.debug??{};if(typeof A!=`object`||!A)throw E(`Flock debug must be an object; pass { enabled, velocities?, grid?, perception?, vectors? }.`);let j=F(A.selectedIndex,0,`debug.selectedIndex`,0,Math.max(0,n-1));return{count:n,seed:r,preset:i,boundsShape:+(o.shape===`sphere`),boundsCenter:[s[0],s[1],s[2]],boundsHalf:c,boundsRadius:l,boundsMargin:P(e.boundsMargin,a.boundsMargin,`boundsMargin`,0),boundsStrength:P(e.boundsStrength,T.boundsStrength,`boundsStrength`,0),separation:P(e.separation,T.separation,`separation`,0),alignment:P(e.alignment,T.alignment,`alignment`,0),cohesion:P(e.cohesion,T.cohesion,`cohesion`,0),neighborRadius:f,separationRadius:u,visionAngle:p,cosHalfVision:Math.cos(p*.5),maxNeighbors:m,fidelity:x,orientationRadius:S,cruiseSpeed:P(e.cruiseSpeed,Math.min(g,Math.max(h,a.cruiseSpeed)),`cruiseSpeed`,h,g),responseSeconds:P(e.responseSeconds,a.responseSeconds,`responseSeconds`,.001),predictionSeconds:P(e.predictionSeconds,1,`predictionSeconds`,0),minSpeed:h,maxSpeed:g,maxForce:_,maxTurnAccel:v,scale:P(e.scale,a.scale,`scale`,.001),bankStrength:P(e.bankStrength,T.bankStrength,`bankStrength`,0),flapFrequency:P(e.flapFrequency,i===`bird`?5.5:7,`flapFrequency`,0),flapAmplitude:P(e.flapAmplitude,T.flapAmplitude,`flapAmplitude`,0),color:oe(e.color??(i===`bird`?`#e8eef8`:`#38c6e8`),`color`),accentColor:oe(e.accentColor??(i===`bird`?`#4c7cc2`:`#f0a83c`),`accentColor`),lightDirection:[O[0]/k,O[1]/k,O[2]/k],lightColor:oe(e.lightColor??[1,1,1],`lightColor`),ambient:P(e.ambient,T.ambient,`ambient`,0,1),lit:me(e.lit),paused:!!(e.paused??!1),wander:P(e.wander,0,`wander`,0,8),wanderInvScale:1/P(e.wanderScale,4*f,`wanderScale`,.001),seedHash:ee(r>>>0),path:ce(e.path,f),attractors:y,predators:b,obstacles:C,fields:ue(e.fields),flow:D,debug:{enabled:!!(A.enabled??!1),velocities:!!(A.velocities??!0),grid:!!(A.grid??!0),perception:!!(A.perception??!0),vectors:!!(A.vectors??!0),selectedIndex:j}}}function ge(e={}){let t=he(e),n=g(t.seed),r=new Float32Array(t.count*8),i=N(t.count),a=.72,o=(t.minSpeed+t.maxSpeed)*.5;for(let e=0;e<t.count;e++){let i,s,c;if(t.boundsShape===1){let e=n(),r=n()*2-1,o=Math.sqrt(Math.max(0,1-r*r)),l=n()*Math.PI*2,u=t.boundsRadius*a*Math.cbrt(e);i=t.boundsCenter[0]+u*o*Math.cos(l),s=t.boundsCenter[1]+u*r,c=t.boundsCenter[2]+u*o*Math.sin(l)}else i=t.boundsCenter[0]+(n()*2-1)*t.boundsHalf[0]*a,s=t.boundsCenter[1]+(n()*2-1)*t.boundsHalf[1]*a,c=t.boundsCenter[2]+(n()*2-1)*t.boundsHalf[2]*a;let l=(n()*2-1)*.4,u=Math.sqrt(Math.max(0,1-l*l)),d=n()*Math.PI*2,f=o*(.85+n()*.3),p=e*8;r[p]=i,r[p+1]=s,r[p+2]=c,r[p+3]=n()*Math.PI*2,r[p+4]=Math.cos(d)*u*f,r[p+5]=l*f,r[p+6]=Math.sin(d)*u*f,r[p+7]=0}return{count:t.count,boids:r,debugData:/* @__PURE__ */ new Float32Array(32),scratch:{next:new Float32Array(t.count*8),cellCounts:new Uint32Array(i),cellOffsets:new Uint32Array(i),cellCursor:new Uint32Array(i),boidCell:new Uint32Array(t.count),sortedIdx:new Uint32Array(t.count),seen:/* @__PURE__ */ new Uint32Array(27),gridCells:i}}}function _e(e){if(typeof e!=`number`||!Number.isFinite(e)||e<0||e>1)throw E(`Flock step dt is ${String(e)}; pass seconds from 0 to 1, and call step again for more.`);return e===0?0:Math.ceil(e/x-1e-9)}function ve(e,t,n){let r=_e(n);if(!r)return 0;let i=he(t,e.count),a=e.time??0,o=i.flow?Se(i,a,ye??=/* @__PURE__ */ new Float32Array(264)):void 0;for(let t=0;t<r;t++)Oe(e,i,n/r,o);return e.time=a+n,r}var ye,be={velocity:[0,0,0],density:0,temperature:0};function xe(e,t){if(!e||!(e.length>=3))throw E(`Flock ${t} must hold three numbers; pass a body with a position.`);return I([e[0],e[1],e[2]],t)}function Se(e,t,n){if(n.fill(0,0,264),!e.flow)return n;let r=e.boundsShape===1?[e.boundsRadius,e.boundsRadius,e.boundsRadius]:e.boundsHalf,i=[0,1,2].map(t=>e.boundsCenter[t]-r[t]),a=[0,1,2].map(e=>Math.max(2*r[e]/3,1e-6));n.set([i[0],i[1],i[2],0,a[0],a[1],a[2],1],0);for(let r=0;r<64;r++){let{velocity:o}=e.flow.sample(i[0]+(r&3)*a[0],i[1]+(r>>2&3)*a[1],i[2]+(r>>4)*a[2],t,be);for(let e=0;e<3;e++){if(!Number.isFinite(o[e]))throw E(`Flock flow sampled a non-finite velocity; return a finite velocity triple from sample.`);n[8+r*4+e]=o[e]}}return n}function Ce(e,t,n,r,i){let a=[t,n,r].map((t,n)=>Math.min(3,Math.max(0,(t-e[n])/e[4+n]))),o=a.map(e=>Math.min(2,Math.floor(e))),s=a.map((e,t)=>e-o[t]);i[0]=i[1]=i[2]=0;for(let t=0;t<8;t++){let n=[t&1,t>>1&1,t>>2],r=n.reduce((e,t,n)=>e*(t?s[n]:1-s[n]),1),a=8+4*(o[0]+n[0]+4*(o[1]+n[1])+16*(o[2]+n[2]));for(let t=0;t<3;t++)i[t]+=e[a+t]*r}}var we,Te,Ee=[0,0,0],B=/* @__PURE__ */ Object.freeze({mass:.08,hardSphere:.2,ws:1,wa:2,wc:1,wRandom:.01,tau:10,drag0:.24,rollRate:10,cosHalfView:Math.cos(Math.PI-36*Math.PI/360),gravity:9.81});function De(e,t,n,r,i,a,o,s,c){let l=1/0;for(let u of e.predators){if((u.strength??12)<=0)continue;let d=u.velocity??[0,0,0],f=n-u.position[0],p=r-u.position[1],m=i-u.position[2],h=a-d[0],g=o-d[1],_=s-d[2],v=h*h+g*g+_*_,y=v>0?Math.min(Math.max(-(f*h+p*g+m*_)/v,0),e.predictionSeconds):0,b=f+h*y,x=p+g*y,S=m+_*y,C=Math.hypot(b,x,S);if(C<(u.radius??6)&&C<l){if(l=C,C>0)c[0]=b/C,c[1]=x/C,c[2]=S/C;else{let[e,n,r]=Math.abs(h)>Math.abs(g)?[-_,0,h]:[0,_,-g],i=Math.hypot(e,n,r);i>0?(c[0]=e/i,c[1]=n/i,c[2]=r/i):(c[0]=+(t%3==0),c[1]=+(t%3==1),c[2]=+(t%3==2))}}}return l<1/0}function Oe(e,t,n,r){let i=[0,0,0],a=[0,0,0],{count:o,boids:s,debugData:c,scratch:l}=e,{next:u,cellCounts:d,cellOffsets:f,cellCursor:p,boidCell:m,sortedIdx:h,seen:g,gridCells:_}=l,v=_-1,y=D(t),b=Math.fround(1/y),x=e=>Math.floor(Math.fround(Math.fround(e)*b)),S=t.neighborRadius*t.neighborRadius,C=t.separationRadius,w=t.maxNeighbors,T=t.fidelity===`high`&&t.preset!==`fish`,E=t.fidelity===`high`&&!T,O=T?1/0:E?C:C*.5,k=we??=/* @__PURE__ */ new Float64Array(128),j=Te??=/* @__PURE__ */ new Uint32Array(128);d.fill(0);for(let e=0;e<o;e++){let t=e*8,n=ae(x(s[t]),x(s[t+1]),x(s[t+2]),v);m[e]=n,d[n]++}let M=0;for(let e=0;e<_;e++)f[e]=M,p[e]=M,M+=d[e];for(let e=0;e<o;e++)h[p[m[e]]++]=e;let[N,P,F]=t.boundsCenter,[I,oe,se]=t.boundsHalf,ce=Math.max(t.boundsMargin,.001),le=Math.PI*2,ue=t.preset===`fish`?.25:1;for(let e=0;e<o;e++){let o=e*8,l=s[o],p=s[o+1],m=s[o+2],_=s[o+3],b=s[o+4],D=s[o+5],M=s[o+6],de=s[o+7],pe=Math.hypot(b,D,M),L=pe>1e-5?b/pe:0,R=pe>1e-5?D/pe:0,z=pe>1e-5?M/pe:1,me=x(l),he=x(p),ge=x(m),_e=0,ve=0,ye=0,be=0,xe=0,Se=0,we=0,Te=0,Oe=0,ke=0,V=0,Ae=0,je=0,Me=0,Ne=0,Pe=0,Fe=0;for(let n=-1;n<=1;n++)for(let r=-1;r<=1;r++)for(let i=-1;i<=1;i++){let a=ae(me+i,he+r,ge+n,v),o=!1;for(let e=0;e<Ae;e++)g[e]===a&&(o=!0);if(o)continue;g[Ae++]=a;let c=f[a],u=d[a];for(let n=0;n<u;n++){let r=h[c+n];if(r===e)continue;let i=r*8,a=s[i]-l,o=s[i+1]-p,u=s[i+2]-m,d=a*a+o*o+u*u;if(d<=1e-8||d>S)continue;let f=Math.sqrt(d);if(Me+=Math.floor(a/f*4096+.5),Ne+=Math.floor(o/f*4096+.5),Pe+=Math.floor(u/f*4096+.5),Fe++,a/f*L+o/f*R+u/f*z<t.cosHalfVision&&f>=O||je===w&&!(d<k[w-1]||d===k[w-1]&&r<j[w-1]))continue;let g=je===w?w-1:je++;for(;g>0&&(d<k[g-1]||d===k[g-1]&&r<j[g-1]);)k[g]=k[g-1],j[g]=j[g-1],g--;k[g]=d,j[g]=r}}for(let e=0;e<je;e++){let n=j[e]*8,r=s[n]-l,i=s[n+1]-p,a=s[n+2]-m,o=Math.sqrt(k[e]),c=r/o,u=i/o,d=a/o;if(o<C){let e=(C-o)/(C*Math.max(o,.05));_e-=c*e,ve-=u*e,ye-=d*e,be++}c*L+u*R+d*z>=t.cosHalfVision&&(xe+=s[n+4],Se+=s[n+5],we+=s[n+6],Te+=s[n],Oe+=s[n+1],ke+=s[n+2],V++)}let H=0,U=0,W=0,Ie=!1;if(T){let n=Math.max(C-B.hardSphere,1e-6),r=0,i=0,a=0,o=0,c=0,u=0,_=0,v=0,y=0,x=0;for(let e=0;e<je;e++){let t=j[e]*8,d=s[t]-l,f=s[t+1]-p,h=s[t+2]-m,g=Math.sqrt(k[e]),b=d/g,S=f/g,C=h/g,w=Math.min(1,Math.max(0,(g-B.hardSphere)/n)),T=w*w*w*(w*(6*w-15)+10);if(e===0&&(v=-b*(1-T),y=-S*(1-T),x=-C*(1-T)),b*L+S*R+C*z>=B.cosHalfView){c+=b*T,u+=S*T,_+=C*T;let e=s[t+4],n=s[t+5],l=s[t+6],d=Math.hypot(e,n,l);d>0&&(i+=e/d,a+=n/d,o+=l/d),r++}}let S=B.ws/B.mass;if(H=v*S,U=y*S,W=x*S,r>0){let n=Math.min(2*Math.sqrt(k[je-1]),t.neighborRadius),v=n*n,y=0,b=0,x=0,S=0;for(let t=0;t<Ae;t++){let n=f[g[t]],r=d[g[t]];for(let t=0;t<r;t++){let r=h[n+t];if(r===e)continue;let i=r*8,a=s[i]-l,o=s[i+1]-p,c=s[i+2]-m,u=a*a+o*o+c*c;if(u<=1e-8||u>v)continue;let d=Math.sqrt(u);y+=Math.floor(a/d*4096+.5),b+=Math.floor(o/d*4096+.5),x+=Math.floor(c/d*4096+.5),S++}}let C=S?Math.min(Math.hypot(y,b,x)/(4096*S),1):0,w=C*C*B.wc/(B.mass*r),T=B.wa/(B.mass*r);H+=c*w+(i-L*r)*T,U+=u*w+(a-R*r)*T,W+=_*w+(o-z*r)*T}let w=(t.cruiseSpeed-pe)/B.tau;H+=L*w,U+=R*w,W+=z*w;let T=ee((t.seedHash^Math.imul(e,2654435769)^A(l))>>>0),E=ee((T^A(m))>>>0),O=T/4294967296*2-1,te=E/4294967296*le,ne=Math.sqrt(Math.max(0,1-O*O)),re=B.wRandom/B.mass;H+=ne*Math.cos(te)*re,U+=O*re,W+=ne*Math.sin(te)*re,De(t,e,l,p,m,b,D,M,Ee)&&(Ie=!0,H+=Ee[0]*t.maxForce,U+=Ee[1]*t.maxForce,W+=Ee[2]*t.maxForce)}else if(E){let n=0,r=0,i=0,a=0,o=0,c=0,u=0,d=0,f=0,h=!1;for(let e=0;e<je;e++){let g=j[e]*8,_=Math.sqrt(k[e]),v=(s[g]-l)/_,y=(s[g+1]-p)/_,b=(s[g+2]-m)/_;if(_<C)h=!0,n-=v,r-=y,i-=b;else if(v*L+y*R+b*z>=t.cosHalfVision){if(_<=t.orientationRadius){let e=s[g+4],t=s[g+5],n=s[g+6],r=Math.hypot(e,t,n);r>0&&(a+=e/r,o+=t/r,c+=n/r)}else u+=v,d+=y,f+=b}}let g=L,_=R,v=z;if(h){let e=Math.hypot(n,r,i);e>0&&(g=n/e,_=r/e,v=i/e)}else if(De(t,e,l,p,m,b,D,M,Ee))Ie=!0,g=Ee[0],_=Ee[1],v=Ee[2];else{let e=Math.hypot(a,o,c),t=Math.hypot(u,d,f),n=(e>0?a/e:0)+(t>0?u/t:0),r=(e>0?o/e:0)+(t>0?d/t:0),i=(e>0?c/e:0)+(t>0?f/t:0),s=Math.hypot(n,r,i);s>0&&(g=n/s,_=r/s,v=i/s)}let y=1/t.responseSeconds;H=(g*t.cruiseSpeed-b)*y,U=(_*t.cruiseSpeed-D)*y,W=(v*t.cruiseSpeed-M)*y}else if(be>0&&t.separation>0){let e=Math.hypot(_e,ve,ye);if(e>1e-5){let n=t.maxSpeed/e;H=(_e*n-b)*t.separation,U=(ve*n-D)*t.separation,W=(ye*n-M)*t.separation}}let Le=0,Re=0,ze=0,Be=0,Ve=0,He=0;if(!E&&!T&&V>0){if(t.alignment>0){let e=Math.hypot(xe,Se,we);if(e>1e-5){let n=t.maxSpeed/e;Le=(xe*n-b)*t.alignment,Re=(Se*n-D)*t.alignment,ze=(we*n-M)*t.alignment}}if(t.cohesion>0){let e=Te/V-l,n=Oe/V-p,r=ke/V-m,i=Math.hypot(e,n,r);if(i>1e-5){let a=Math.min(Math.hypot(Me,Ne,Pe)/(4096*Fe),1),o=t.maxSpeed/i;Be=(e*o-b)*t.cohesion*a,Ve=(n*o-D)*t.cohesion*a,He=(r*o-M)*t.cohesion*a}}}let Ue=0,We=0,Ge=0;for(let e of t.attractors){let n=e.strength??2.5;if(n<=0)continue;let r=e.radius??0,i=e.position[0]-l,a=e.position[1]-p,o=e.position[2]-m,s=Math.hypot(i,a,o);if(s>1e-4&&(r<=0||s<r)){let e=r>0?1-s/r:1,c=t.maxSpeed/s;Ue+=(i*c-b)*n*e,We+=(a*c-D)*n*e,Ge+=(o*c-M)*n*e}}let Ke=0,qe=0,Je=0;if(!E&&!T)for(let e of t.predators){let t=e.strength??12,n=e.radius??6;if(t<=0)continue;let r=l-e.position[0],i=p-e.position[1],a=m-e.position[2],o=Math.hypot(r,i,a);if(o<n&&o>1e-5){let e=1-o/n,s=t*(1+2*e*e)/o;Ke+=r*s,qe+=i*s,Je+=a*s,Ie=!0}}let Ye=0,Xe=0,Ze=0,Qe=!1,$e=Math.max(ce*.6,C);for(let e of t.obstacles){let n=e.strength??8,r=e.radius+$e,i=l-e.position[0],a=p-e.position[1],o=m-e.position[2],s=Math.hypot(i,a,o);if(s<r&&s>1e-5){let e=1-s/r,c=n*e*e*t.maxForce/s;Ye+=i*c,Xe+=a*c,Ze+=o*c,Qe=!0}}for(let e of t.fields){let n=fe(e,l,p,m,a),r=e.margin>0?e.margin:$e;if(n<r){let i=Math.min(1,1-n/r),o=e.strength*i*i*t.maxForce;Ye+=a[0]*o,Xe+=a[1]*o,Ze+=a[2]*o,Qe=!0}}let et=0,tt=0,nt=0,rt=t.boundsStrength*t.maxForce;if(t.boundsShape===1){let e=l-N,n=p-P,r=m-F,i=Math.hypot(e,n,r),a=Math.max(0,t.boundsRadius-ce);if(i>a&&i>1e-5){let t=Math.min(2,(i-a)/ce),o=t*t*rt/i;et=-e*o,tt=-n*o,nt=-r*o}}else{let e=(e,t)=>{let n=Math.max(0,t-ce);return e>n?-(Math.min(2,(e-n)/ce)**2)*rt:e<-n?Math.min(2,(-n-e)/ce)**2*rt:0};et=e(l-N,I),tt=e(p-P,oe),nt=e(m-F,se)}let it=0,at=0,ot=0;if(t.wander>0){te(t,e,l,p,m,ne);let n=t.wander*t.maxForce;it=ne[0]*n,at=ne[1]*n,ot=ne[2]*n}if(t.path){let e=t.path.predictSeconds;if(re(t.path,l+b*e,p+D*e,m+M*e,ie)){let e=ie[0]-l,n=ie[1]-p,r=ie[2]-m,i=Math.hypot(e,n,r);if(i>1e-4){let a=t.maxSpeed/i;Ue+=(e*a-b)*t.path.strength,We+=(n*a-D)*t.path.strength,Ge+=(r*a-M)*t.path.strength}}}let G=H+Le+Be+Ue+it+et,K=U+Re+Ve+We+at+tt,q=W+ze+He+Ge+ot+nt,st=Math.hypot(G,K,q);if(!T&&st>t.maxForce){let e=t.maxForce/st;G*=e,K*=e,q*=e}G+=Ke+Ye,K+=qe+Xe,q+=Je+Ze;let ct=Ie||Qe?t.maxForce*2.5:t.maxForce,lt=Math.hypot(G,K,q);if(!T&&lt>ct){let e=ct/lt;G*=e,K*=e,q*=e}let ut=G*L+K*R+q*z,dt=G-L*ut,ft=K-R*ut,pt=q-z*ut,mt=Math.hypot(dt,ft,pt),ht=Ie||Qe?t.maxTurnAccel*2:t.maxTurnAccel;if(!T&&mt>ht){let e=ht/mt;dt*=e,ft*=e,pt*=e}G=L*ut+dt,K=R*ut+ft,q=z*ut+pt;let gt=0;if(T){let e=z,r=-L,i=Math.hypot(e,r);i>1e-4?(e/=i,r/=i):(e=1,r=0);let a=-R*L,o=1-R*R,s=-R*z,c=Math.hypot(a,o,s);c>1e-4?(a/=c,o/=c,s/=c):(a=0,o=0,s=1);let l=(pe/t.cruiseSpeed)**2,u=B.gravity*l,d=G*e+q*r;G-=d*e,q-=d*r,gt=de+(Math.max(-1.4,Math.min(1.4,Math.atan2(-d,Math.max(u,.001))))-de)*Math.min(1,B.rollRate*n);let f=Math.cos(gt),p=Math.sin(gt),m=B.drag0*(1-l)/B.mass;G+=(f*a-p*e)*u+L*m,K+=f*o*u+R*m-B.gravity,q+=(f*s-p*r)*u+z*m}let J=b+G*n,Y=D+K*n,X=M+q*n,_t=Math.hypot(J,Y,X),vt=Ie?t.maxSpeed*1.35:t.maxSpeed;if(_t<1e-5)J=L*t.minSpeed,Y=R*t.minSpeed,X=z*t.minSpeed,_t=t.minSpeed;else if(_t<t.minSpeed||_t>vt){let e=_t<t.minSpeed?t.minSpeed:vt,n=e/_t;J*=n,Y*=n,X*=n,_t=e}r&&Ce(r,l,p,m,i);let Z=l+(J+i[0])*n,Q=p+(Y+i[1])*n,$=m+(X+i[2])*n;for(let e of t.obstacles){let n=Z-e.position[0],r=Q-e.position[1],i=$-e.position[2],a=Math.hypot(n,r,i),o=e.radius+t.scale*.35;if(a<o){let t=a>1e-5?n/a:0,s=a>1e-5?r/a:1,c=a>1e-5?i/a:0;Z=e.position[0]+t*o,Q=e.position[1]+s*o,$=e.position[2]+c*o;let l=J*t+Y*s+X*c;l<0&&(J-=1.5*l*t,Y-=1.5*l*s,X-=1.5*l*c)}}for(let e of t.fields){let n=t.scale*.35,r=fe(e,Z,Q,$,a);if(r>=n)continue;let i=a[0],o=a[1],s=a[2];for(let t=0;t<3&&r<n;t++)Z+=a[0]*(n-r),Q+=a[1]*(n-r),$+=a[2]*(n-r),r=fe(e,Z,Q,$,a);let c=J*i+Y*o+X*s;c<0&&(J-=1.5*c*i,Y-=1.5*c*o,X-=1.5*c*s)}if(t.boundsShape===1){let e=Z-N,n=Q-P,r=$-F,i=Math.hypot(e,n,r);if(i>t.boundsRadius){let a=e/i,o=n/i,s=r/i;Z=N+a*t.boundsRadius,Q=P+o*t.boundsRadius,$=F+s*t.boundsRadius;let c=J*a+Y*o+X*s;c>0&&(J-=1.5*c*a,Y-=1.5*c*o,X-=1.5*c*s)}}else Z>N+I?(Z=N+I,J>0&&(J=-J*.6)):Z<N-I&&(Z=N-I,J<0&&(J=-J*.6)),Q>P+oe?(Q=P+oe,Y>0&&(Y=-Y*.6)):Q<P-oe&&(Q=P-oe,Y<0&&(Y=-Y*.6)),$>F+se?($=F+se,X>0&&(X=-X*.6)):$<F-se&&($=F-se,X<0&&(X=-X*.6));let yt=1/Math.max(Math.hypot(J,Y,X),1e-5),bt=J*yt,xt=X*yt,St=-bt,Ct=Math.hypot(xt,St);Ct>1e-4?(xt/=Ct,St/=Ct):(xt=1,St=0);let wt=dt*xt+pt*St,Tt=de+(Math.max(-1.1,Math.min(1.1,-wt*t.bankStrength*ue*.12))-de)*Math.min(1,n*6),Et=Math.max(0,Math.min(1,(_t-t.minSpeed)/Math.max(t.maxSpeed-t.minSpeed,.001))),Dt=_+n*t.flapFrequency*(.75+.55*Et)*le,Ot=Dt-Math.floor(Dt/le)*le;u[o]=Z,u[o+1]=Q,u[o+2]=$,u[o+3]=Ot,u[o+4]=J,u[o+5]=Y,u[o+6]=X,u[o+7]=T?gt:Tt,e===t.debug.selectedIndex&&(c.set([Z,Q,$,Tt,J,Y,X,V,H,U,W,be],0),c.set([Le,Re,ze,0,Be,Ve,He,0,Ke,qe,Je,0,me,he,ge,y,0,0,0,1],12))}s.set(u)}const ke=16384,V=[0,11.4,0],Ae=551524,je={count:ke,seed:Ae,preset:`bird`,bounds:{shape:`box`,center:V,halfSize:[30,10.4,12.2]},boundsMargin:3.4,boundsStrength:8.1,neighborRadius:2.05,separationRadius:.68,visionAngle:5.08,maxNeighbors:16,separation:1.7,alignment:1.84,cohesion:1.22,minSpeed:4.5,maxSpeed:9,maxForce:15,maxTurnAccel:12,bankStrength:.72,flapAmplitude:.47,flapFrequency:7.6};function Me(e){let t=e*.27;return[{position:[10.5*Math.cos(t),V[1]+2.2*Math.sin(t),4.2*Math.sin(t)],strength:1.6,radius:22},{position:[-9*Math.cos(t*.88),V[1]-.5*Math.sin(t),-3.5*Math.sin(t)],strength:1.4,radius:22},{position:V,strength:.8,radius:0}]}function Ne(e){let t=e>>>0;return()=>(t=Math.imul(t,1664525)+1013904223>>>0,t/4294967296)}function Pe(e){let t=Ne(e),n=new Float32Array(ke*8),r=()=>t()+t()+t()-1.5;for(let e=0;e<ke;e++){let i=t()*Math.PI*2,a=e<8683.52?-1:1,o=Math.sin(i),s=Math.cos(i),c=Math.sin(i*2)*3.3,l=e*8;n[l]=18*s+r()*3.4,n[l+1]=V[1]+c+o*2.7+a*1.5+r()*3.3,n[l+2]=7*o+r()*4.1,n[l+3]=t()*Math.PI*2;let u=[-18*o,6.6*Math.cos(i*2)+2.7*s,7*s],d=(5.1+t()*3.7)/Math.hypot(...u);for(let e=0;e<3;e++)n[l+4+e]=u[e]*d}return{count:ke,steps:0,boids:n}}const Fe=ge(je),H={...je},U=Pe(Ae).boids;let W=0;function Ie(){Fe.boids.set(U),Fe.debugData.fill(0),W=0}Ie(),ve(Fe,H,.046),Ie(),postMessage({ready:!0}),addEventListener(`message`,e=>{let{generation:t,record:n,delta:r,time:i,predator:a}=e.data;if(e.data.reset){Ie();return}H.attractors=Me(i),H.predators=a?[a]:[],W+=ve(Fe,H,r);let o=Fe.boids.slice();postMessage({generation:t,record:n,count:ke,steps:W,boids:o},[o.buffer])});