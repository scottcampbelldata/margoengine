/// <reference lib="esnext.disposable" preserve="true" />
// Spindrift: spume torn off breaking crests by a gale and the fine spray the wind carries over open water, drawn as a
// pure function of time, so a still at time t is the same at any frame rate, after any seek, from any camera path.
//
// Sources (papers read as text; no code):
// - E. L Andreas, "A new sea spray generation function for wind speeds up to 32 m s-1", J. Phys. Oceanogr. 28,
//   2175-2184, 1998, https://doi.org/10.1175/1520-0485(1998)028<2175:ANSSGF>2.0.CO;2: spume drops are torn from wave
//   crests once the 10 m wind passes about 7 to 9 m/s and their production rises steeply with it (here the share of
//   breaking crests that throw spume grows as ((U - 7) / 18)^2, full at 25 m/s, Beaufort 10).
// - F. Veron, "Ocean spray", Annu. Rev. Fluid Mech. 47, 507-538, 2015, https://doi.org/10.1146/annurev-fluid-010814-014651:
//   spume drops of 20 um to a few mm leave the crest near its speed, are accelerated toward the wind's speed within
//   their inertial time and fall back within about a second, mostly within a metre or two of the crest; fine spray
//   lingers and is carried far down-wind.
// - E. C. Monahan, D. E. Spiel and K. L. Davidson, "A model of marine aerosol generation via whitecaps and wave
//   disruption", in Oceanic Whitecaps, Reidel, 1986, 167-174: the spume (wave-disruption) term next to the bubble term.
// - The breaking test is Water's whitecap(): a crest breaks where its components' summed slope a k cos(theta - 0.4)
//   passes Water's calibrated threshold for the same `whitecaps` (whitecapThreshold: the slope standard deviation times
//   the score whose drawn foam covers `whitecaps` of the most cover measured), so spray leaves the crests Water draws
//   breaking, on the forward face where its rollers ride. Until KB-SEA13-SPRAYCREST1 Spindrift broke at its own
//   mix(0.42, 0.16, whitecaps), which on a storm sea of rms slope near 0.3 threw spray off crests Water left dark.
// - Lamps (`lamps`): each drop adds the single-scattered light of the scene's point and spot lamps,
//   albedo * irradiance * two-lobe Henyey-Greenstein phase (shared/lamp-scatter.js, SPRAY_PHASE: Mie scattering of drops
//   of 0.1 mm and more, a sharp forward peak and a weak back lobe), from its own world position, so it seeks and replays.
// - Flight: a drop of terminal speed vt in linear drag (relaxation time tau = vt / g) relaxes to the wind U:
//   x(a) = x0 + U a + (u0 - U) tau (1 - e^(-a / tau)), y(a) = y0 + (v0 + vt) tau (1 - e^(-a / tau)) - vt a.
// - Rendering: W. T. Reeves, "Particle systems", ACM TOG 2(2), 1983 (particles as functions of their age); N.
//   Tatarchuk, "Artist-directable real-time rain rendering in city environments", SIGGRAPH 2006 course (particles
//   whose place is a function of time and a seed, cycled in cells that follow the camera); streaks drawn as long as a
//   180 degree shutter at 24 fps sweeps them (1/48 s), each sprite a clump of spume 0.35 to 1.1 m that spreads as it
//   flies (a crest tears off sheets and ligaments, not single drops: Veron 2015); scattering half isotropic and half a forward Henyey-Greenstein
//   lobe of g 0.7 (L. G. Henyey and J. L. Greenstein, ApJ 93, 70-83, 1941), albedo 0.9.
// - Veil shape (KB-SPINDRIFT-VEILDISC1): a puff of fine spray released into the wind's shear stretches along the wind,
//   its along-wind spread growing as sigma_x = Gamma sigma_z t / sqrt(3) for a shear Gamma = du/dz (G. T. Csanady,
//   "Turbulent Diffusion in the Environment", Reidel, 1973, ch. 6; F. B. Smith, "The role of wind shear in horizontal
//   diffusion of ambient particles", Q. J. R. Meteorol. Soc. 91, 318-329, 1965), the surface layer's Gamma = u* / (kappa z)
//   (von Karman 0.4) with u* = sqrt(Cd) U10 and Cd = (0.75 + 0.067 U10) 1e-3 (J. R. Garratt, "Review of drag coefficients
//   over oceans and continents", Mon. Weather Rev. 105, 915-929, 1977), held at Powell, Vickery and Reinhold's 2.5e-3
//   (Nature 422, 279-283, 2003). Until 2026-11-30 a veil drew as a round camera-facing Gaussian cut off at 5 percent of
//   its peak, so a veil 30 m off showed as a pale flat disc with a rim in front of a hull (the Fitzgerald's fz001).
import type { EngineKernel } from '@margoengine/core';
import type { Engine, EnginePlugin, FrameGraph, PassContext } from '@margoengine/core/extension';
import { MargoError } from '@margoengine/math/errors';
import type { WaterSea } from './index.js';
import { requireWebGPU } from '../../shared/require-webgpu.js';
import { unitLight } from '../../shared/unit-light.js';
import { applyView } from '../../shared/view-rect.js';
import { skyCoordinates, skyTexture, writeSkySampling, type WaterSkyEnvironment } from './sky-radiance.js';
import { whitecapThreshold } from './whitewater.js';
import { SPRAY_PHASE } from '../../shared/lamp-scatter.js';

type Context = Extract<PassContext, { backend: 'webgpu' }>;
declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number; STORAGE: number };

/** The most sea waves Spindrift reads, as Water draws. */
export const SPINDRIFT_WAVES = 896;

/** Options of {@link Spindrift}. All but `sea` and `wind` are optional and read every frame. */
export interface SpindriftOptions {
  /** The sea whose crests break, as Water's `sea` (a `SpectralSea` from `@margoengine/physics/sea`). Required. */
  readonly sea: WaterSea;
  /** The 10 m wind: speed m/s (0 to 60) and the unit (x, z) direction it blows toward. Required. */
  readonly wind: { readonly speed: number; readonly direction: readonly [number, number] };
  /** Still-water level, metres. Default 0. */
  readonly level?: number;
  /**
   * Breaking amount 0-1, as Water's `whitecaps`: pass the same value so spray rises off the crests Water draws breaking
   * (the same calibrated threshold, for a Water given this `sea` and no swell `waves`). Default 0.9.
   */
  readonly whitecaps?: number;
  /** How far round the camera spray is drawn, metres, 10 to 2000. Default 160. */
  readonly radius?: number;
  /** Cell size, metres, 0.5 to 50: each cell throws up to `slots` drops. Default 2.5. */
  readonly cell?: number;
  /** Drops per cell, 1 to 8 (the last can be a spindrift veil). Default 3. */
  readonly slots?: number;
  /** Opacity scale 0-4. Default 1. */
  readonly opacity?: number;
  /** Distance at which the spray fades to 5%, metres (the scene's visibility in snow or fog). Default Infinity. */
  readonly visibility?: number;
  /** Shutter time a streak sweeps, seconds, 0 to 0.1. Default 1/48 (a 180 degree shutter at 24 fps). */
  readonly shutter?: number;
  /** Seed of the drops. Default 1. */
  readonly seed?: number;
  /**
   * The sky that lights the spray, as Water's `reflection`: a Sky's reflection callback (`() => sky.reflectionTexture`)
   * or an HDR Environment. Spray is a cloud of drops that scatters the light of the whole sky, so it takes the mean
   * radiance of the upper sky (eight directions, 30 and 60 degrees up) in place of the engine's flat ambient; at dusk
   * under an overcast that is most of its light. Default none: the engine's ambient, as before.
   */
  readonly reflection?: (() => GPUTexture | undefined) | WaterSkyEnvironment;
  /**
   * The scene's point and spot lamps: pass the `Clustered` (`@margoengine/clustered`) the scene is lit by. Each drop then
   * takes the light the lamps scatter from it toward the camera, `albedo * colour * intensity * falloff * cone * phase`,
   * with the lamps' own falloff and cones and a forward-peaked two-lobe Henyey-Greenstein phase (`lampPhase`), so spray
   * glows round a ship's deck and masthead lights at night, brightest looking toward them. A function of the drop's
   * position, so it seeks and replays. Lamp shadows are not read. Needs the lamps set before the first frame. Default off.
   */
  readonly lamps?: SpindriftLamps;
  /** Albedo of a drop to the lamps' light, 0 to 1. Default 0.9, as the sun's and sky's light on the spray. */
  readonly lampAlbedo?: number;
  /** The spray's phase: forward and back Henyey-Greenstein g (-0.99 to 0.99) and the back lobe's share (0 to 1). Default {forward: 0.9, back: -0.3, backWeight: 0.1}. */
  readonly lampPhase?: { readonly forward?: number; readonly back?: number; readonly backWeight?: number };
}
/** What `SpindriftOptions.lamps` takes: `Clustered.lamps` of `@margoengine/clustered`. */
export interface SpindriftLamps {
  lamps(group: number): { declarations: string; bindings(): GPUBindGroupEntry[] };
}

/** One drop of the spray (the vertex shader's `drop`, in the same order); `undefined` where no drop flies. */
export interface SpindriftDrop {
  readonly position: [number, number, number];
  readonly velocity: [number, number, number];
  readonly size: number;
  readonly veil: boolean;
  readonly age: number;
}

/**
 * How much longer than wide a veil of fine spray `age` seconds old stands along a wind of `speed` m/s at `height`
 * metres over the sea (floored at 1 m): sqrt(1 + (Gamma age)^2 / 3), the puff's along-wind spread in the surface
 * layer's shear Gamma = u* / (0.4 z) over its vertical spread (Csanady 1973; Smith 1965), u* = sqrt(Cd) U10 with
 * Garratt's (1977) Cd, held at 2.5e-3 (Powell, Vickery and Reinhold 2003). The vertex shader draws a veil this long
 * along the wind as the view sees it.
 * @example spindriftVeilStretch(24, 2, 3); // about 2.9
 */
export function spindriftVeilStretch(speed: number, height: number, age: number): number {
  const z = Math.max(height, 1),
    cd = Math.min((0.75 + 0.067 * speed) * 1e-3, 2.5e-3),
    shear = (Math.sqrt(cd) * speed) / (0.4 * z);
  return Math.sqrt(1 + (shear * shear * age * age) / 3);
}
/**
 * The opacity profile of a spray sprite at squared radius `r2` (0 at its centre, 1 at its rim), as a share of its
 * peak: the Gaussian exp(-3 r2) less its value at the rim, so the sprite fades to exactly zero at its edge and shows
 * no ring, scaled by 1.1866 so it carries the light of the plain Gaussian over the disc. 0 past the rim.
 * @example spindriftProfile(1); // 0
 */
export function spindriftProfile(r2: number): number {
  return r2 > 1 ? 0 : (Math.exp(-3 * r2) - Math.exp(-3)) * 1.1866;
}

declare const GPUTextureUsage: { TEXTURE_BINDING: number };
const UNIFORM_FLOATS = 68;
const G = 9.81;

// The lamps' light on a drop (SpindriftOptions.lamps): its screen pixel for the light clusters, from its centre.
const LAMP_LINE =
  'let lampClip=u.viewProj*vec4f(p.position,1.0);let lampUv=vec2f(lampClip.x/lampClip.w*0.5+0.5,0.5-lampClip.y/lampClip.w*0.5);' +
  'out.light+=lampScatter((lampUv+clusterFrame.depth.zw)*clusterFrame.screen.xy,p.position,view,u.lamp);';
const hashWgsl = /* wgsl */ `
fn hash(a:u32)->u32 {var x=a;x^=x>>16u;x*=0x7feb352du;x^=x>>15u;x*=0x846ca68bu;x^=x>>16u;return x;}
fn h01(a:u32)->f32 {return f32(hash(a)>>8u)/16777216.0;}`;

// The drop of instance `ii` at time u.eye.w: its place, velocity, size and alpha (0 where none flies), shared by the
// CPU twin below (drop()).
const shader = (encode: boolean, lamps = '') => /* wgsl */ `
struct U {viewProj:mat4x4f,eye:vec4f,wind:vec4f,grid:vec4f,look:vec4f,lightDir:vec4f,radiance:vec4f,ambient:vec4f,
 misc:vec4f,right:vec4f,up:vec4f,forward:vec4f,sky:vec4f,lamp:vec4f}
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var<storage,read> rows:array<vec4f>;
@group(0) @binding(2) var skyMap:texture_2d<f32>;
@group(0) @binding(3) var skySampler:sampler;
${skyCoordinates}
${lamps}
// The mean radiance of the upper sky: two rings of four directions, 30 and 60 degrees up, turned 45 degrees from each
// other, as Water's foamSky() (cosine-weighted quadrature with equal weights).
fn skyMean()->vec3f {
 var sum=vec3f(0);
 for(var k=0u;k<8u;k++){let a=f32(k)*0.78539816;let up=select(0.5,0.8660254,(k&1u)==1u);let side=sqrt(1.0-up*up);
  sum+=textureSampleLevel(skyMap,skySampler,seaSkyUv(vec3f(cos(a)*side,up,sin(a)*side),u.sky.y),0.0).rgb;}
 return sum*0.125*u.sky.z;
}
${hashWgsl}
struct Drop {position:vec3f,velocity:vec3f,size:f32,alpha:f32,veil:f32,age:f32}
fn drop(ii:u32)->Drop {
 var none:Drop;none.alpha=0.0;
 let side=u32(u.grid.z);let cells=side*side;let slot=ii/cells;let ci=ii%cells;let c=u.grid.y;let t=u.eye.w;
 let base=floor(u.eye.xz/c)-f32(side/2u);
 let cell=base+vec2f(f32(ci%side),f32(ci/side));
 let key=hash(((bitcast<u32>(i32(cell.x))*73856093u)^(bitcast<u32>(i32(cell.y))*19349663u))^(((slot+1u)*83492791u)^u32(u.misc.w)));
 let veil=slot+1u==u32(u.grid.w)&&h01(key^0x51u)<0.35;
 let period=select(3.0,6.0,veil);let life=select(2.4,5.5,veil);
 let offset=h01(key^0x9e37u)*period;let n=floor((t-offset)/period);let tb=n*period+offset;let age=t-tb;
 if(age>life){return none;}
 let k=hash(key^(bitcast<u32>(i32(n))*2654435761u));
 let xb=(cell+vec2f(h01(k),h01(k^0x68e3u)))*c;
 let d=length(xb-u.eye.xz);if(d>u.grid.x){return none;}
 // A share of breaking crests throws spume, by the wind (Andreas 1998).
 if(h01(k^0x1b87u)>u.wind.w){return none;}
 // Water's breaking test on the sea's waves at the birth place and time (phase at u.eye.w, run back by its rate).
 var crest=0.0;var eta=0.0;
 for(var w=0u;w<u32(u.look.x);w++){
  let r=rows[w*2u];let rate=rows[w*2u+1u].x;
  var theta=r.x*xb.x+r.y*xb.y+r.w+rate*(tb-t);theta-=6.2831853*round(theta*0.15915494);
  let kk=length(r.xy);crest+=r.z*kk*cos(theta-0.4);eta+=r.z*cos(theta);
 }
 let over=crest-u.look.y-h01(k^0x3c6eu)*0.04;if(over<=0.0){return none;}
 let wind=u.wind.xy;let speed=u.wind.z;let across=vec2f(-wind.y,wind.x);
 let vt=select(mix(0.7,2.6,h01(k^0x77u)),0.12,veil);let tau=vt/${G};
 let u0=speed*mix(0.25,0.55,h01(k^0x2au));
 let v0=select(mix(1.0,3.2,h01(k^0x5fu))*(0.7+min(over,0.3)*3.0),mix(0.6,1.6,h01(k^0x5fu)),veil);
 let e=exp(-age/tau);let relax=tau*(1.0-e);
 let along=speed*age+(u0-speed)*relax;let drift=(h01(k^0x4du)-0.5)*select(0.8,2.4,veil)*age;
 let y0=u.misc.x+eta;
 var y=y0+0.15+(v0+vt)*relax-vt*age;
 if(veil){y+=0.9*sqrt(age);}
 if(y<y0-0.1){return none;}
 var o:Drop;
 o.position=vec3f(xb.x+wind.x*along+across.x*drift,y,xb.y+wind.y*along+across.y*drift);
 let vh=speed+(u0-speed)*e;
 o.velocity=vec3f(wind.x*vh,(v0+vt)*e-vt+select(0.0,0.45/sqrt(max(age,0.05)),veil),wind.y*vh);
 o.size=select(mix(0.35,1.1,h01(k^0x91u))*(1.0+0.6*age),mix(1.4,3.0,h01(k^0x91u))+0.9*age,veil);
 let fade=smoothstep(0.0,0.06,age)*(1.0-smoothstep(life*0.6,life,age))*select(smoothstep(-0.1,0.4,y-y0),1.0,veil);
 o.alpha=fade*select(0.45,0.12,veil)*u.misc.z*exp(-3.0*d/u.misc.y);
 o.veil=select(0.0,1.0,veil);o.age=age;
 return o;
}
struct Out {@builtin(position) clip:vec4f,@location(0) uv:vec2f,@location(1) alpha:f32,@location(2) light:vec3f}
@vertex fn vertex(@builtin(vertex_index) vi:u32,@builtin(instance_index) ii:u32)->Out {
 var out:Out;out.clip=vec4f(0,0,2,1);out.alpha=0.0;
 let p=drop(ii);if(p.alpha<=0.0){return out;}
 let corner=vec2f(f32(vi&1u),f32(vi>>1u))*2.0-1.0;out.uv=corner;
 let toEye=u.eye.xyz-p.position;let dist=max(length(toEye),0.1);let view=toEye/dist;
 var axis=u.up.xyz;var side=u.right.xyz;var half=vec2f(p.size*0.5);
 if(p.veil<0.5){
  // A streak as long as the shutter sweeps it, across the view.
  let v=p.velocity-view*dot(p.velocity,view);let lv=length(v);
  if(lv>1e-3){axis=v/lv;side=normalize(cross(view,axis));}
  half=vec2f(p.size*0.5,0.5*(p.size+lv*u.forward.w));
 } else {
  // A veil stretched along the wind by its shear (spindriftVeilStretch), seen across the view.
  let wv=vec3f(u.wind.x,0.0,u.wind.y);let v=wv-view*dot(wv,view);let lv=length(v);
  let z=max(p.position.y-u.misc.x,1.0);let cd=min((0.75+0.067*u.wind.z)*0.001,0.0025);let shear=sqrt(cd)*u.wind.z/(0.4*z);
  let stretch=sqrt(1.0+shear*shear*p.age*p.age/3.0);
  if(lv>1e-3){axis=v/lv;side=normalize(cross(view,axis));half.y=p.size*0.5*(1.0+(stretch-1.0)*lv);}
 }
 // Never under 1.5 px across: a smaller drop keeps its light as alpha.
 let px=half.x*2.0*u.look.w/dist;var alpha=p.alpha;
 if(px<1.5){let grow=1.5/max(px,1e-4);half*=grow;alpha/=grow*grow;}
 let world=p.position+side*corner.x*half.x+axis*corner.y*half.y;
 out.clip=u.viewProj*vec4f(world,1.0);out.alpha=alpha;
 // Light: half isotropic, half a forward Henyey-Greenstein lobe toward the eye, albedo 0.9.
 let mu=dot(-view,u.lightDir.xyz);let g=0.7;let hg=(1.0-g*g)/pow(1.0+g*g-2.0*g*mu,1.5);
 // With a sky (SpindriftOptions.reflection) the drops scatter its light: about half the sphere round a drop is sky, the
 // other half the dark sea, so the in-scattered sky light is half the upper sky's mean radiance (isotropic part).
 let surround=select(u.ambient.rgb,0.5*skyMean(),u.sky.x>0.5);
 out.light=0.9*(surround+u.radiance.rgb*u.radiance.w*(0.5+0.5*hg)*max(u.lightDir.w,0.0));
 ${lamps ? LAMP_LINE : ''}
 return out;
}
@fragment fn fragment(i:Out)->@location(0) vec4f {
 let r2=dot(i.uv,i.uv);if(r2>1.0||i.alpha<=0.0){discard;}
 // spindriftProfile: the Gaussian less its value at the rim, so the sprite meets its edge at zero, scaled to keep its light.
 let a=i.alpha*(exp(-3.0*r2)-0.049787068)*1.1866;
 var c=i.light;
 ${encode ? 'c=select(c*12.92,1.055*pow(max(c,vec3f(0.0)),vec3f(1.0/2.4))-0.055,c>vec3f(0.0031308));c=min(c,vec3f(1.0));' : ''}
 return vec4f(c*a,a);
}`;

const hash = (a: number): number => {
  let x = a >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
};
const h01 = (a: number): number => (hash(a) >>> 8) / 16777216;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const _smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Spume and spindrift over open water: drops torn off the breaking crests of a `sea` by the wind, streaking down-wind
 * and falling back within a second or two, and veils of fine spray the gale carries farther. Every drop is a function
 * of the time and its seed, so the same time draws the same spray at any update rate and after any seek. One
 * instanced draw at frame-graph order 6. WebGPU only.
 */
export class Spindrift implements EnginePlugin {
  readonly name = 'spindrift';
  private seconds = 0;
  private engine?: Engine;
  private uniform?: GPUBuffer;
  private rowsBuffer?: GPUBuffer;
  private readonly pipelines = new Map<string, GPURenderPipeline>();
  private readonly groups = new Map<
    GPURenderPipeline,
    { group: GPUBindGroup; sky: GPUTexture; lamps?: GPUBindGroupEntry[] }
  >();
  private blankSky?: GPUTexture;
  private skySampler?: GPUSampler;
  private readonly values = new Float32Array(UNIFORM_FLOATS);
  private readonly rows = new Float32Array(SPINDRIFT_WAVES * 8);
  private readonly now = new Float32Array(SPINDRIFT_WAVES * 4);
  private readonly next = new Float32Array(SPINDRIFT_WAVES * 4);
  private count = 0;
  private rowsTime = Number.NaN;
  private disposed = false;
  private readonly attachment: GPURenderPassColorAttachment = { view: undefined!, loadOp: 'load', storeOp: 'store' };
  private readonly depthAttachment: GPURenderPassDepthStencilAttachment = { view: undefined!, depthReadOnly: true };

  constructor(readonly options: SpindriftOptions) {
    this.settings();
  }
  /** Creates a Spindrift and adds it to the engine. */
  static attach(engine: EngineKernel, options: SpindriftOptions): Spindrift {
    const spray = new Spindrift(options);
    engine.use(spray);
    return spray;
  }
  /** The wave clock, seconds: set it with the Water's (`water.setTime`) so the spray rises off the crests drawn. */
  get time(): number {
    return this.seconds;
  }
  set time(seconds: number) {
    this.setTime(seconds);
  }
  setTime(seconds: number): this {
    if (!Number.isFinite(seconds) || seconds < 0)
      throw new MargoError('unsupported', 'Spindrift time is a finite number of seconds, 0 or more');
    this.seconds = seconds;
    return this;
  }
  // The clock read by a frame, on a grid of 2^-20 s: frame deltas summed in float64 (72 steps of 1/24 s give
  // 39.99999999999983 for 40) land on the same instant as a seek there, so the same time draws the same spray.
  private get instant(): number {
    return Math.round(this.seconds * 1048576) / 1048576;
  }
  advanceTime(delta: number): void {
    if (delta > 0) this.seconds += delta;
  }
  resetTime(): void {
    this.seconds = 0;
  }
  private settings() {
    const o = this.options;
    const num = (v: unknown, d: number, lo: number, hi: number, what: string) => {
      const x = v === undefined ? d : v;
      if (typeof x !== 'number' || !(x >= lo && x <= hi))
        throw new MargoError('unsupported', `Spindrift ${what} must be ${lo} to ${hi}`);
      return x;
    };
    if (typeof o?.sea?.waveComponents !== 'function')
      throw new MargoError('unsupported', 'Spindrift needs a sea with waveComponents(t, out), as Water takes');
    const dir = o.wind?.direction,
      length = dir ? Math.hypot(dir[0], dir[1]) : 0;
    if (!(length > 0)) throw new MargoError('unsupported', 'Spindrift wind needs a direction [x, z] other than 0');
    if (
      o.lamps !== undefined &&
      (typeof o.lamps !== 'object' || o.lamps === null || typeof o.lamps.lamps !== 'function')
    )
      throw new MargoError('unsupported', 'Spindrift lamps must be a Clustered (@margoengine/clustered)');
    if (o.lampPhase !== undefined && (typeof o.lampPhase !== 'object' || o.lampPhase === null))
      throw new MargoError('unsupported', 'Spindrift lampPhase must be {forward, back, backWeight}');
    return {
      speed: num(o.wind.speed, 0, 0, 60, 'wind speed'),
      direction: [dir![0] / length, dir![1] / length] as const,
      level: num(o.level, 0, -1e4, 1e4, 'level'),
      whitecaps: num(o.whitecaps, 0.9, 0, 1, 'whitecaps'),
      radius: num(o.radius, 160, 10, 2000, 'radius'),
      cell: num(o.cell, 2.5, 0.5, 50, 'cell'),
      slots: Math.round(num(o.slots, 3, 1, 8, 'slots')),
      opacity: num(o.opacity, 1, 0, 4, 'opacity'),
      visibility: o.visibility === Infinity ? 1e9 : num(o.visibility, 1e9, 1, 1e9, 'visibility'),
      shutter: num(o.shutter, 1 / 48, 0, 0.1, 'shutter'),
      seed: Math.round(num(o.seed, 1, 0, 2 ** 31, 'seed')),
      lampAlbedo: num(o.lampAlbedo, 0.9, 0, 1, 'lampAlbedo'),
      lampPhase: [
        num(o.lampPhase?.forward, SPRAY_PHASE.forward, -0.99, 0.99, 'lampPhase.forward'),
        num(o.lampPhase?.back, SPRAY_PHASE.back, -0.99, 0.99, 'lampPhase.back'),
        num(o.lampPhase?.backWeight, SPRAY_PHASE.backWeight, 0, 1, 'lampPhase.backWeight'),
      ] as const,
    };
  }
  /** The share of breaking crests that throw spume at this wind, 0 to 1 (0 under 7 m/s, 1 from 25 m/s). */
  static share(speed: number): number {
    return Math.min(1, Math.max(0, (speed - 7) / 18)) ** 2;
  }
  private syncRows(t: number): number {
    if (this.rowsTime === t) return this.count;
    const sea = this.options.sea,
      count = sea.waveComponents(t, this.now);
    if (!Number.isInteger(count) || count < 0 || count > SPINDRIFT_WAVES)
      throw new MargoError('unsupported', `Spindrift reads 0 to ${SPINDRIFT_WAVES} sea waves; the sea gave ${count}`);
    // Each wave's phase rate from the sea itself (a 1 ms difference), as Water's CPU sample takes it.
    const dt = 1e-3,
      later = sea.waveComponents(t + dt, this.next);
    for (let n = 0; n < count; n++) {
      this.rows.set(this.now.subarray(n * 4, n * 4 + 4), n * 8);
      let rate = -Math.sqrt(G * Math.hypot(this.now[n * 4]!, this.now[n * 4 + 1]!));
      if (n < later) {
        let dp = this.next[n * 4 + 3]! - this.now[n * 4 + 3]!;
        dp -= 2 * Math.PI * Math.round(dp / (2 * Math.PI));
        rate = dp / dt;
      }
      this.rows.set([rate, 0, 0, 0], n * 8 + 4);
    }
    this.rowsTime = t;
    return (this.count = count);
  }
  /** Instances drawn per frame: the cells round the camera times `slots`. */
  get instances(): number {
    const s = this.settings(),
      side = 2 * Math.ceil(s.radius / s.cell) + 2;
    return side * side * s.slots;
  }
  /**
   * The drop of instance `index` seen from `eye` (the vertex shader's drop(), in float64), or `undefined` where none
   * flies at this time.
   */
  drop(index: number, eye: readonly [number, number, number]): SpindriftDrop | undefined {
    const s = this.settings(),
      t = this.instant,
      count = this.syncRows(t),
      side = 2 * Math.ceil(s.radius / s.cell) + 2,
      cells = side * side,
      slot = Math.floor(index / cells),
      ci = index % cells,
      c = s.cell;
    const cx = Math.floor(eye[0] / c) - Math.floor(side / 2) + (ci % side),
      cz = Math.floor(eye[2] / c) - Math.floor(side / 2) + Math.floor(ci / side);
    const key = hash(
      (Math.imul(cx | 0, 73856093) ^ Math.imul(cz | 0, 19349663) ^ Math.imul(slot + 1, 83492791) ^ s.seed) >>> 0,
    );
    const veil = slot + 1 === s.slots && h01(key ^ 0x51) < 0.35,
      period = veil ? 6 : 3,
      life = veil ? 5.5 : 2.4;
    const offset = h01(key ^ 0x9e37) * period,
      n = Math.floor((t - offset) / period),
      tb = n * period + offset,
      age = t - tb;
    if (age > life) return undefined;
    const k = hash((key ^ Math.imul(n | 0, 2654435761)) >>> 0);
    const xb = (cx + h01(k)) * c,
      zb = (cz + h01(k ^ 0x68e3)) * c,
      d = Math.hypot(xb - eye[0], zb - eye[2]);
    if (d > s.radius || h01(k ^ 0x1b87) > Spindrift.share(s.speed)) return undefined;
    let crest = 0,
      eta = 0;
    for (let w = 0; w < count; w++) {
      const r = this.rows.subarray(w * 8, w * 8 + 8);
      let theta = r[0]! * xb + r[1]! * zb + r[3]! + r[4]! * (tb - t);
      theta -= 2 * Math.PI * Math.round(theta / (2 * Math.PI));
      crest += r[2]! * Math.hypot(r[0]!, r[1]!) * Math.cos(theta - 0.4);
      eta += r[2]! * Math.cos(theta);
    }
    const over = crest - whitecapThreshold(this.now, count, s.whitecaps) - h01(k ^ 0x3c6e) * 0.04;
    if (over <= 0) return undefined;
    const [wx, wz] = s.direction,
      speed = s.speed,
      vt = veil ? 0.12 : mix(0.7, 2.6, h01(k ^ 0x77)),
      tau = vt / G,
      u0 = speed * mix(0.25, 0.55, h01(k ^ 0x2a)),
      v0 = veil ? mix(0.6, 1.6, h01(k ^ 0x5f)) : mix(1, 3.2, h01(k ^ 0x5f)) * (0.7 + Math.min(over, 0.3) * 3),
      e = Math.exp(-age / tau),
      relax = tau * (1 - e),
      along = speed * age + (u0 - speed) * relax,
      drift = (h01(k ^ 0x4d) - 0.5) * (veil ? 2.4 : 0.8) * age,
      y0 = s.level + eta;
    let y = y0 + 0.15 + (v0 + vt) * relax - vt * age;
    if (veil) y += 0.9 * Math.sqrt(age);
    if (y < y0 - 0.1) return undefined;
    const vh = speed + (u0 - speed) * e;
    return {
      position: [xb + wx * along - wz * drift, y, zb + wz * along + wx * drift],
      velocity: [wx * vh, (v0 + vt) * e - vt + (veil ? 0.45 / Math.sqrt(Math.max(age, 0.05)) : 0), wz * vh],
      size: veil ? mix(1.4, 3, h01(k ^ 0x91)) + 0.9 * age : mix(0.35, 1.1, h01(k ^ 0x91)) * (1 + 0.6 * age),
      veil,
      age,
    };
  }
  setup(engine: Engine): void {
    requireWebGPU(engine, 'Spindrift');
    this.engine = engine;
  }
  onPreUpdate(delta: number): void {
    this.advanceTime(delta);
  }
  registerPasses(graph: FrameGraph): void {
    graph.add({
      name: this.name + ':draw',
      order: 6,
      execute: (c) => {
        if (c.backend === 'webgpu') this.draw(c as Context);
      },
    });
  }
  private draw(c: Context): void {
    if (this.disposed) return;
    const s = this.settings(),
      share = Spindrift.share(s.speed);
    if (!(share > 0) || !(s.opacity > 0)) return;
    const device = c.device,
      count = this.syncRows(this.instant),
      side = 2 * Math.ceil(s.radius / s.cell) + 2,
      m = c.camera.matrix,
      u = this.values,
      lighting = this.engine?.lighting,
      eye = c.camera.position,
      target = c.camera.target ?? [eye[0], eye[1], eye[2] - 1],
      up0 = c.camera.up ?? [0, 1, 0];
    const f = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]],
      fl = Math.hypot(f[0], f[1], f[2]) || 1;
    for (let i = 0; i < 3; i++) f[i]! /= fl;
    let r = [f[1]! * up0[2] - f[2]! * up0[1], f[2]! * up0[0] - f[0]! * up0[2], f[0]! * up0[1] - f[1]! * up0[0]];
    const rl = Math.hypot(r[0]!, r[1]!, r[2]!) || 1;
    r = r.map((x) => x / rl);
    const up = [r[1]! * f[2]! - r[2]! * f[1]!, r[2]! * f[0]! - r[0]! * f[2]!, r[0]! * f[1]! - r[1]! * f[0]!];
    u.set(m);
    u.set([eye[0], eye[1], eye[2], this.instant], 16);
    u.set([s.direction[0], s.direction[1], s.speed, share], 20);
    u.set([s.radius, s.cell, side, s.slots], 24);
    const pixelScale = (c.height * Math.hypot(m[1]!, m[5]!, m[9]!)) / 2;
    // The breaking threshold, Water's for the same whitecaps (Infinity at 0: written as 1e9, no crest passes it).
    u.set([count, Math.min(1e9, whitecapThreshold(this.now, count, s.whitecaps)), 0, pixelScale], 28);
    if (lighting) {
      unitLight(u, 32, lighting.direction);
      const a = lighting.radiance[3]!;
      u.set([lighting.radiance[0]!, lighting.radiance[1]!, lighting.radiance[2]!, 1], 36);
      u.set([lighting.ambient[0]! * a, lighting.ambient[1]! * a, lighting.ambient[2]! * a, 0], 40);
    } else {
      u.set([0, 1, 0, 1], 32);
      u.set([1, 1, 1, 1], 36);
      u.set([0.3, 0.32, 0.35, 0], 40);
    }
    u.set([s.level, s.visibility, s.opacity, s.seed], 44);
    u.set([...r, 0], 48);
    u.set([...up, 0], 52);
    u.set([...f, s.shutter], 56);
    const source = this.options.reflection,
      sky = skyTexture(source);
    writeSkySampling(source, u, 61, 62);
    u[60] = sky ? 1 : 0;
    u[63] = 0;
    // lamp: the spray's phase (forward g, back g, back share) and albedo (0 without lamps).
    const lamps = this.options.lamps?.lamps(0);
    u.set([...s.lampPhase, lamps ? s.lampAlbedo : 0], 64);
    this.uniform ??= device.createBuffer({
      size: UNIFORM_FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    if (!this.rowsBuffer) {
      this.rowsBuffer = device.createBuffer({
        size: this.rows.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.groups.clear();
    }
    device.queue.writeBuffer(this.uniform, 0, u as Float32Array<ArrayBuffer>);
    device.queue.writeBuffer(this.rowsBuffer, 0, this.rows as Float32Array<ArrayBuffer>, 0, Math.max(count, 1) * 8);
    const encode = !c.format.includes('float') && !c.format.endsWith('-srgb'),
      depthFormat = c.descriptor.depthStencil!.format,
      key = [c.format, depthFormat, c.descriptor.multisample?.count ?? 1, encode, lamps?.declarations ?? ''].join(':');
    let pipeline = this.pipelines.get(key);
    if (!pipeline) {
      const module = device.createShaderModule({ code: shader(encode, lamps?.declarations) });
      pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex' },
        fragment: {
          module,
          entryPoint: 'fragment',
          targets: [
            {
              format: c.format,
              // Premultiplied over (Porter and Duff 1984).
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-strip' },
        multisample: c.descriptor.multisample,
        depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: 'greater-equal' },
      });
      this.pipelines.set(key, pipeline);
    }
    this.blankSky ??= device.createTexture({
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    });
    this.skySampler ??= device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat' });
    const skyMap = sky ?? this.blankSky;
    const lampEntries = lamps?.bindings();
    let bound = this.groups.get(pipeline);
    if (!bound || bound.sky !== skyMap || bound.lamps !== lampEntries) {
      bound = {
        sky: skyMap,
        lamps: lampEntries,
        group: device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.uniform } },
            { binding: 1, resource: { buffer: this.rowsBuffer } },
            { binding: 2, resource: skyMap.createView() },
            { binding: 3, resource: this.skySampler },
            ...(lampEntries ?? []),
          ],
        }),
      };
      this.groups.set(pipeline, bound);
    }
    const group = bound.group;
    this.attachment.view = c.color;
    this.depthAttachment.view = c.depth;
    this.depthAttachment.stencilReadOnly = depthFormat.includes('stencil') ? true : undefined;
    const pass = c.encoder.beginRenderPass({
      colorAttachments: [this.attachment],
      depthStencilAttachment: this.depthAttachment,
    });
    applyView(pass, c);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.draw(4, side * side * s.slots);
    pass.end();
    if (this.engine) this.engine.stats.drawCalls++;
  }
  private release(): void {
    this.uniform?.destroy();
    this.rowsBuffer?.destroy();
    this.blankSky?.destroy();
    this.uniform = this.rowsBuffer = this.blankSky = this.skySampler = undefined;
    this.pipelines.clear();
    this.groups.clear();
  }
  onDeviceRestored(engine: Engine): void {
    this.release();
    this.setup(engine);
  }
  /** Releases the GPU objects and leaves the engine. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.engine?.sceneOf(this)?.removePlugin(this.name);
    this.release();
    this.engine = undefined;
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}
