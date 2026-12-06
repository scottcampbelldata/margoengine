/// <reference lib="esnext.disposable" preserve="true" />
// Lamps in deep water, an HDR PostStack stage: the camera is inside water that no daylight reaches, and the only light
// is lamps in the water, the way a survey camera sees a wreck. Each pixel's surface is carried back through the water
// (exp(-c R) per channel, with the lamp-to-surface path attenuated too), the lamps' light single-scattered along the
// view ray is added (the backscatter veil), a TurbidVolume adds its own absorption and lamp-lit scattering, and
// MarineSnow flakes catch the beams. The medium is measured water (lakeSuperiorOffshore by default). Optics and citations:
// lamp-optics.ts, lake-optics.ts, turbid-volume.ts, marine-snow.ts and docs/clean-room.md (water lamps).
import type { EngineKernel } from '@margoengine/core';
import type { Engine, EnginePlugin, PassContext } from '@margoengine/core/extension';
import { invertMatrixStable } from '@margoengine/math/mat4';
import { PostStack } from '@margoengine/post/stack';
import type { StackHost, StackStage, StageOutput } from '../../shared/stack.js';
import { displayShader } from '../../shared/display.js';
import { displayFor, premultipliedCanvas } from '../../shared/straight-display.js';
import { fault, rangeError } from '../../shared/errors.js';
import { applyView, viewLoadOp } from '../../shared/view-rect.js';
import { fullscreen, group, render } from '../../shared/gpu.js';
import { lampOptics } from './lamp-optics.js';
import {
  attenuation,
  forandFor,
  lakeSuperiorOffshore,
  validateOptics,
  volumeScattering,
  type Channels,
  type WaterOptics,
} from './lake-optics.js';
import { TurbidVolume, turbidSampling } from './turbid-volume.js';
import { MarineSnow, snowFlake } from './marine-snow.js';

export {
  attenuation,
  CHANNEL_WAVELENGTHS,
  forandFor,
  forandPhase,
  lakeSuperior,
  lakeSuperiorOffshore,
  OFFSHORE_BEAM_ATTENUATION_660,
  OFFSHORE_CDOM_441,
  PURE_WATER_ABSORPTION,
  PURE_WATER_ABSORPTION_660,
  pureWater,
  volumeScattering,
  waterPhase,
  type ForandParameters,
  type WaterOptics,
} from './lake-optics.js';
export { lampOptics } from './lamp-optics.js';
export { clearTropicalWater } from './tropical-optics.js';

declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number; STORAGE: number };
declare const GPUTextureUsage: { TEXTURE_BINDING: number; COPY_DST: number };
type Context = Extract<PassContext, { backend: 'webgpu' }>;
type Vec3 = readonly [number, number, number];

/** A lamp in the water. */
export interface WaterLamp {
  /** World position, m. */
  position: Vec3;
  /** Beam axis (normalised here). Default straight down, [0, -1, 0]. Ignored without a cone. */
  direction?: Vec3;
  /**
   * Radiant intensity on the beam axis in the scene's linear light units per steradian, 0..1e9: a surface 1 m away
   * across clear water receives this irradiance. Required.
   */
  intensity: number;
  /** Linear colour of the lamp, three channels 0..10. Default [1, 0.93, 0.8] (a warm tungsten-halogen survey lamp). */
  color?: Vec3;
  /** Half angles of the beam, [inner, outer] degrees, 0 <= inner <= outer <= 180. Default none: all directions. */
  cone?: readonly [number, number];
}

/** Live settings of LampWater (read every frame). */
export interface LampWaterOptions {
  /** Up to 16 lamps. Default none: the water is black, as at 161 m with no lamp. */
  lamps?: readonly WaterLamp[];
  /**
   * The water's inherent optical properties. Default lakeSuperiorOffshore (offshore deep Lake Superior, Hawley 2000 and
   * Mouw et al. 2017); lakeSuperior is the lake-wide mid-depth mean, river plumes included.
   */
  water?: WaterOptics;
  /** Equiangular samples per lamp along each view ray, 1..128. Default 24. */
  steps?: number;
  /** Path length for pixels with no surface, 0.1..100000 m. Default 200. */
  maxDistance?: number;
  /** Ambient radiance in the water, three channels 0..100. Default [0, 0, 0]: true darkness. */
  ambient?: Vec3;
  /** Attenuate the lamp light over the lamp-to-surface path as well as the surface-to-camera path. Default true. */
  lampPath?: boolean;
  /** A sediment plume drawn in the water. */
  volume?: TurbidVolume;
  /** March samples through the volume, 1..512. Default 48. */
  volumeSteps?: number;
  /** Samples toward each lamp for the plume's own shadow, 0..32 (0: no plume shadow). Default 6. */
  shadowSteps?: number;
  /** Marine snow caught in the lamp beams. */
  snow?: MarineSnow;
  /** Film time, s, for the snow; a frame is a pure function of it. Default 0. */
  time?: number;
  /** Interleaved gradient noise on the volume march start, so few steps do not band. Default true. */
  jitter?: boolean;
  /**
   * Camera exposure, a linear gain on the whole in-water image, 0..1e9. Default 1. Lamp intensities are in the scene's
   * own units, so set this from {@link meterExposure} (a stated exposure keyed to the subject, as a survey camera's
   * operator set the iris) rather than raising the lamps: lamp power scales the surface and the veil alike.
   */
  exposure?: number;
  /** False passes the scene through unchanged. Default true. */
  enabled?: boolean;
}

/** Options of {@link lampRig}. */
export interface LampRigOptions {
  /**
   * Lamp separation across the camera, 0..20 m. Default 2, the width of the CURV-III frame that surveyed the Edmund
   * Fitzgerald in 1976 (2.0 by 2.0 by 4.6 m; Brady and Schlosser 1982). Wider lamps light less of the water in front of
   * the lens, so the veil falls (Jaffe 1990).
   */
  separation?: number;
  /** Toe-in of each lamp toward the axis, degrees 0..45. Default 6. */
  toe?: number;
  /** Lamp intensity, as {@link WaterLamp.intensity}. Default 2000. */
  intensity?: number;
  /** Beam half angles, degrees. Default [25, 40]. */
  cone?: readonly [number, number];
  /** Lamp colour. Default [1, 0.93, 0.8]. */
  color?: Vec3;
  /** Height of the lamps above the camera, -5..5 m. Default 0.3. */
  rise?: number;
}

const normalize = (v: Vec3): [number, number, number] => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};

/**
 * Two lamps either side of a camera, aimed along its view and toed in, as on a survey vehicle. Spreading the lamps
 * away from the camera shrinks the lit water the camera looks through, and so the backscatter (Jaffe 1990).
 * ```ts
 * water.options.lamps = lampRig(camera.position, camera.forward, [0, 1, 0]);
 * ```
 */
export function lampRig(
  position: Vec3,
  forward: Vec3,
  up: Vec3 = [0, 1, 0],
  options: LampRigOptions = {},
): WaterLamp[] {
  const f = normalize(forward),
    u0 = normalize(up),
    r = normalize([f[1] * u0[2] - f[2] * u0[1], f[2] * u0[0] - f[0] * u0[2], f[0] * u0[1] - f[1] * u0[0]]),
    u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]],
    half = (options.separation ?? 2) / 2,
    toe = ((options.toe ?? 6) * Math.PI) / 180,
    rise = options.rise ?? 0.3;
  if (![...f, ...r].every(Number.isFinite)) throw rangeError('lampRig needs a forward not parallel to up', 'geometry');
  return [-1, 1].map((side) => ({
    position: [0, 1, 2].map((i) => position[i]! + r[i]! * half * side + u[i]! * rise) as unknown as Vec3,
    direction: normalize([0, 1, 2].map((i) => f[i]! * Math.cos(toe) - r[i]! * side * Math.sin(toe)) as unknown as Vec3),
    intensity: options.intensity ?? 2000,
    color: options.color ?? [1, 0.93, 0.8],
    cone: options.cone ?? [25, 40],
  }));
}

/** Options of {@link meterExposure}. */
export interface MeterOptions {
  /** Distance to the subject along the view, 0.1..1000 m. Default 8. */
  distance?: number;
  /** The subject's diffuse albedo, 0.01..1. Default 0.18, a grey card. */
  albedo?: number;
  /** The display value the subject is keyed to (linear), 0.001..1. Default 0.18, mid grey. */
  key?: number;
  /** The water. Default lakeSuperiorOffshore. */
  water?: WaterOptics;
  /** Meter the veil in front of the subject as well, as a camera's centre spot meter would. Default false. */
  veil?: boolean;
}

const coneOf = (l: WaterLamp, w: readonly number[]): number => {
  if (!l.cone) return 1;
  const d = normalize(l.direction ?? [0, -1, 0]),
    along = w[0]! * d[0] + w[1]! * d[1] + w[2]! * d[2],
    lo = Math.cos((l.cone[1] * Math.PI) / 180),
    hi = Math.cos((l.cone[0] * Math.PI) / 180);
  if (!(hi > lo)) return along >= lo ? 1 : 0;
  const x = Math.min(Math.max((along - lo) / (hi - lo), 0), 1);
  return x * x * (3 - 2 * x);
};

/**
 * The exposure that keys a subject `distance` metres along the view to `key` on the display: a Lambertian card of
 * `albedo` facing the camera, lit by the lamps through the water (the same cone and attenuation as LampWater) and seen
 * through `distance` of water, Rec. 709 luminance. A stated exposure, the same for every frame of a shot, so the picture
 * does not pump the way an automatic iris would. With `veil`, the single-scattered lamp light between the camera and
 * the card is metered too (a midpoint integral of 4,096 steps).
 * ```ts
 * water.options.exposure = meterExposure(lamps, camera.position, camera.forward, { distance: 8 });
 * ```
 * @throws RangeError for an option out of range, or when no lamp light reaches the subject.
 */
export function meterExposure(
  lamps: readonly WaterLamp[],
  position: Vec3,
  forward: Vec3,
  options: MeterOptions = {},
): number {
  const distance = options.distance ?? 8,
    albedo = options.albedo ?? 0.18,
    key = options.key ?? 0.18,
    water = options.water ?? lakeSuperiorOffshore;
  if (!(distance >= 0.1 && distance <= 1000)) throw rangeError('meterExposure distance is in 0.1..1000 m', 'geometry');
  if (!(albedo >= 0.01 && albedo <= 1)) throw rangeError('meterExposure albedo is in 0.01..1', 'geometry');
  if (!(key >= 0.001 && key <= 1)) throw rangeError('meterExposure key is in 0.001..1', 'geometry');
  validateOptics(water, 'meterExposure');
  const f = normalize(forward);
  if (!f.every(Number.isFinite)) throw rangeError('meterExposure needs a finite non-zero forward', 'geometry');
  const c = attenuation(water),
    p = [0, 1, 2].map((i) => position[i]! + f[i]! * distance),
    radiance = [0, 0, 0];
  for (const l of lamps) {
    const to = [0, 1, 2].map((i) => l.position[i]! - p[i]!),
      d = Math.max(Math.hypot(to[0]!, to[1]!, to[2]!), 0.001),
      lit = Math.max(-(to[0]! * f[0] + to[1]! * f[1] + to[2]! * f[2]) / d, 0),
      cone = coneOf(l, [-to[0]! / d, -to[1]! / d, -to[2]! / d]),
      color = l.color ?? [1, 0.93, 0.8];
    for (let k = 0; k < 3; k++)
      radiance[k] +=
        ((albedo / Math.PI) * l.intensity * color[k]! * cone * lit * Math.exp(-c[k]! * (d + distance))) / (d * d);
  }
  if (options.veil) {
    const n = 4096,
      dt = distance / n,
      beta = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) * dt,
        x = [0, 1, 2].map((k) => position[k]! + f[k]! * t);
      for (const l of lamps) {
        const w = [0, 1, 2].map((k) => x[k]! - l.position[k]!),
          d = Math.max(Math.hypot(w[0]!, w[1]!, w[2]!), 0.001),
          u = w.map((v) => v / d),
          cosine = -(u[0]! * f[0] + u[1]! * f[1] + u[2]! * f[2]);
        volumeScattering(water, Math.acos(Math.min(Math.max(cosine, -1), 1)) || 5e-4, beta);
        const cone = coneOf(l, u),
          color = l.color ?? [1, 0.93, 0.8];
        for (let k = 0; k < 3; k++)
          radiance[k] += (beta[k]! * l.intensity * color[k]! * cone * Math.exp(-c[k]! * (d + t)) * dt) / (d * d);
      }
    }
  }
  const y = 0.2126 * radiance[0]! + 0.7152 * radiance[1]! + 0.0722 * radiance[2]!;
  if (!(y > 0)) throw rangeError('meterExposure: no lamp light reaches the subject; aim the lamps at it', 'geometry');
  return key / y;
}

/** A light record for `@margoengine/clustered`'s `setLights`, the same lamp lighting the scene's surfaces. */
export interface LampLight {
  position: [number, number, number];
  range: number;
  decay: number;
  color: [number, number, number];
  intensity: number;
  direction?: [number, number, number];
  innerAngle?: number;
  outerAngle?: number;
}

/**
 * The lamps as `@margoengine/clustered` lights (unlimited range, inverse-square decay, the same cone), so the
 * surfaces they light are the ones LampWater carries back through the water: `lights.setLights(lampLights(lamps))`.
 * Clustered caps a cone at 90 degrees; a wider lamp is given a 90 degree cone.
 */
export function lampLights(lamps: readonly WaterLamp[]): LampLight[] {
  return lamps.map((l) => {
    const light: LampLight = {
      position: [...l.position],
      range: 0,
      decay: 2,
      color: [...(l.color ?? [1, 0.93, 0.8])],
      intensity: l.intensity,
    };
    if (l.cone) {
      light.direction = normalize(l.direction ?? [0, -1, 0]);
      light.innerAngle = Math.min((l.cone[0] * Math.PI) / 180, Math.PI / 2);
      light.outerAngle = Math.min((l.cone[1] * Math.PI) / 180, Math.PI / 2);
    }
    return light;
  });
}

const shader = (encode: boolean) => `${fullscreen}${encode ? displayShader : ''}
@group(0) @binding(0) var<uniform> u:array<vec4f,28>;
@group(0) @binding(1) var scene:texture_2d<f32>;
@group(0) @binding(2) var depth:texture_depth_2d;
@group(0) @binding(3) var<storage,read> lamps:array<Lamp>;
@group(0) @binding(4) var volume:texture_3d<f32>;
${lampOptics}${turbidSampling}${snowFlake}
fn unproject(xy:vec2f,d:f32)->vec3f {let p=mat4x4f(u[4],u[5],u[6],u[7])*vec4f(xy,d,1);return p.xyz/p.w;}
fn ndc(pixel:vec2f)->vec2f {return (pixel-u[13].xy)/u[13].zw*vec2f(2,-2)+vec2f(-1,1);}
fn pointAt(p:vec2i,fallback:vec3f)->vec3f {
 let low=vec2i(u[13].xy);let high=low+vec2i(u[13].zw);if(any(p<low)||any(p>=high)){return fallback;}
 let z=textureLoad(depth,p,0);if(z==0.0){return fallback;}return unproject(ndc(vec2f(p)+0.5),z);
}
// Lamp light reaching x through the water and the plume (ns shadow samples), times the scattering there.
fn shadowDepth(x:vec3f,l:vec3f,ns:f32)->f32 {
 if(ns<0.5||u[15].w<0.5){return 0.0;}
 let span=boxSpan(x,normalize(l-x),u[15].xyz,u[16].xyz);let len=distance(l,x);
 let a=max(span.x,0.0);let b=min(span.y,len);if(b<=a){return 0.0;}
 let dir=normalize(l-x);let dt=(b-a)/ns;var sum=0.0;
 for(var i=0.0;i<ns;i+=1.0){sum+=turbidAt(x+dir*(a+(i+0.5)*dt),u[15].xyz,u[16].xyz);}
 return sum*dt;
}
@fragment fn fragment(@builtin(position) at:vec4f)->@location(0) vec4f {
 let p=vec2i(at.xy);let now=textureLoad(scene,p,0);
 if(u[19].w>1.5){return vec4f(${encode ? 'toDisplay(now.rgb)' : 'now.rgb'},now.a);}
 let xy=ndc(at.xy);let origin=u[8].xyz;let d=textureLoad(depth,p,0);
 let far=unproject(xy,max(d,0.000001));let ray=normalize(far-origin);
 let hit=d>0.0;let span=select(u[8].w,distance(origin,far),hit);
 let c=u[9].xyz;let bw=u[10].xyz;let bp=u[11].xyz;let f=u[12].xyz;let count=u32(u[10].w);let steps=u[9].w;
 // The part of the ray inside the plume box.
 var box=vec2f(span,span);
 if(u[15].w>0.5){let s=boxSpan(origin,ray,u[15].xyz,u[16].xyz);let a=clamp(s.x,0.0,span);let b=clamp(s.y,0.0,span);if(b>a){box=vec2f(a,b);}}
 var light=vec3f(0);var tau=vec3f(0);
 // Plume march: water and sediment extinction and lamp-lit scattering, midpoint samples.
 if(box.y>box.x){
  let n=u[16].w;let dt=(box.y-box.x)/n;let kv=u[17].xyz;let sv=u[18].xyz;let fv=u[19].xyz;let ns=u[17].w;
  let jitter=select(0.5,fract(52.9829189*fract(dot(at.xy,vec2f(0.06711056,0.00583715)))),u[14].w>0.5);
  for(var i=0.0;i<n;i+=1.0){
   let t=box.x+(i+jitter)*dt;let x=origin+ray*t;let m=turbidAt(x,u[15].xyz,u[16].xyz);
   let view=exp(-c*t-tau-kv*m*dt*0.5);
   for(var j=0u;j<count;j++){
    let lamp=lamps[j];let l=x-lamp.position.xyz;let dl=max(length(l),0.001);let w=l/dl;let cosine=dot(w,-ray);
    let beta=bw*waterPhase(cosine)+bp*forand(cosine,f)+sv*m*forand(cosine,fv);
    light+=beta*lampIntensity(lamp,w)*exp(-c*dl-kv*shadowDepth(x,lamp.position.xyz,ns))/(dl*dl)*view*dt;
   }
   tau+=kv*m*dt;
  }
 }
 // Clear water before and after the plume, equiangular per lamp.
 let beyond=exp(-tau);
 for(var j=0u;j<count;j++){
  light+=lampScatter(origin,ray,0.0,box.x,lamps[j],c,bw,bp,f,steps,0.5);
  light+=beyond*lampScatter(origin,ray,box.y,span,lamps[j],c,bw,bp,f,steps,0.5);
 }
 let view=exp(-c*span-tau);
 var weight=vec3f(1);
 if(hit&&u[19].w>0.5&&count>0u){
  let q=unproject(xy,d);let pp=vec2i(at.xy);
  let right=pointAt(pp+vec2i(1,0),q)-q;let left=q-pointAt(pp-vec2i(1,0),q);
  let down=pointAt(pp+vec2i(0,1),q)-q;let up=q-pointAt(pp-vec2i(0,1),q);
  let dx=select(right,left,dot(left,left)>0.0&&dot(left,left)<dot(right,right));
  let dy=select(down,up,dot(up,up)>0.0&&dot(up,up)<dot(down,down));
  var n=normalize(cross(dx,dy));if(dot(n,-ray)<0.0){n=-n;}
  if(all(n==n)&&dot(n,n)>0.5){
   var acc=vec4f(0);var att=vec3f(0);
   for(var j=0u;j<count;j++){lampPathWeight(q,n,lamps[j],c,&acc,&att);}
   weight=select(vec3f(1),att/max(acc.xyz,vec3f(1e-30)),acc.xyz>vec3f(1e-30));
  }
 }
 let b=bw+bp;var rgb=now.rgb*weight*view+light+u[14].xyz*b/max(c,vec3f(1e-6))*(vec3f(1)-exp(-c*span))*beyond;
 // Marine snow, front to back through each layer's lattice.
 let layers=u32(u[12].w);
 if(layers>0u){
  let far1=unproject(ndc(at.xy+vec2f(1,0)),max(d,0.000001));let pixel=length(normalize(far1-origin)-ray);
  let reach=min(span,u[20].y);var snow=vec3f(0);var clear=1.0;
  for(var k=0u;k<layers;k++){
   let layer=u[22+k];let s=layer.x;if(layer.w<0.5){continue;}
   let shift=vec3f(u[21].x*u[11].w,-layer.y*u[11].w,u[21].y*u[11].w);
   let o=(origin-shift)/s;let r=ray/s;var cell=vec3i(floor(o));let stepv=vec3i(sign(r));
   let inv=1.0/select(r,vec3f(1e-20),abs(r)<vec3f(1e-20));
   var next=(vec3f(cell)+select(vec3f(0),vec3f(1),r>vec3f(0))-o)*inv;let delta=abs(inv);
   var t=0.0;
   for(var guard=0;guard<512&&t<reach;guard++){
    let fp=flakeAt(k,cell,u[11].w,s,layer.y,u[21].xy,u[20].z,u[20].w);
    let ts=dot(fp-origin,ray);
    if(ts>0.0&&ts<span){
     let rho=length(fp-origin-ray*ts);let wp=ts*pixel;let sg=0.25*wp*wp+0.25*layer.z*layer.z;
     let cover=min(1.0,3.14159265*layer.z*layer.z*exp(-rho*rho/(2.0*sg))/(6.2831853*sg)*wp*wp);
     if(cover>1e-6){
      var lit=vec3f(0);let eye=normalize(origin-fp);
      for(var j=0u;j<count;j++){
       let lamp=lamps[j];let l=lamp.position.xyz-fp;let dl=max(length(l),0.001);
       let e=lampIntensity(lamp,-l/dl)*exp(-c*dl)/(dl*dl);lit+=lambertSphere(e,u[20].x,dot(l/dl,eye));
      }
      snow+=clear*cover*lit*exp(-c*ts);clear*=1.0-cover;
     }
    }
    let axis=select(select(2,1,next.y<next.z),select(2,0,next.x<next.z),next.x<next.y);
    t=next[axis];next[axis]+=delta[axis];cell[axis]+=stepv[axis];
   }
  }
  rgb=snow+clear*rgb;
 }
 rgb*=u[26].x;
 return vec4f(${encode ? 'toDisplay(rgb)' : 'rgb'},now.a);
}`;

const MAX_LAMPS = 16;

/**
 * Lamps in dark water, an HDR effect for a PostStack. Light the scene's surfaces with the same lamps as ordinary
 * lights (for example `@margoengine/clustered` spot lights at the same places); this stage adds what water does to that
 * light. Without lamps the frame is black.
 * ```ts
 * const water = LampWater.attach(engine, { lamps: lampRig([0, -158, 6], [0, -0.3, -1]), snow: new MarineSnow() });
 * water.options.time = film.time; // each frame
 * ```
 * @throws RangeError for an option out of range (checked now and every frame); MargoError `'state'` outside a
 * PostStack, `'unsupported'` without WebGPU, `'disposed'` after `dispose()`, `'attached'` when joined twice.
 */
export class LampWater implements EnginePlugin {
  readonly name = 'water:lamps';
  private engine?: Engine;
  private host?: StackHost;
  private stack?: PostStack;
  private stacked = false;
  private disposed = false;
  private uniform?: GPUBuffer;
  private lampBuffer?: GPUBuffer;
  private volumeTexture?: GPUTexture;
  private volumeOwner?: TurbidVolume;
  private volumeRevision = -1;
  private readonly values = new Float32Array(112);
  private readonly lampValues = new Float32Array(MAX_LAMPS * 12);
  private readonly workspace = new Float64Array(52);
  private readonly pipelines = new Map<string, GPURenderPipeline>();

  constructor(readonly options: LampWaterOptions = {}) {
    this.validate();
  }

  /** Adds a new LampWater to the scene's PostStack, or to a new PostStack when the scene has none. */
  static attach(engine: EngineKernel, options: LampWaterOptions = {}): LampWater {
    const effect = new LampWater(options);
    effect.stack = PostStack.join(engine, effect);
    return effect;
  }

  private validate(): void {
    const o = this.options;
    if (!o || typeof o !== 'object') throw rangeError('LampWater options must be an object', 'geometry');
    for (const [name, min, max, integer] of [
      ['steps', 1, 128, true],
      ['maxDistance', 0.1, 100000, false],
      ['volumeSteps', 1, 512, true],
      ['shadowSteps', 0, 32, true],
      ['time', -1e7, 1e7, false],
      ['exposure', 0, 1e9, false],
    ] as const) {
      const v = o[name];
      if (v !== undefined && (!Number.isFinite(v) || v < min || v > max || (integer && !Number.isInteger(v))))
        throw rangeError(
          `LampWater ${name} must be ${integer ? 'a whole number' : 'finite'} in ${min}..${max}`,
          'geometry',
        );
    }
    validateOptics(o.water ?? lakeSuperiorOffshore, 'LampWater');
    const lamps = o.lamps ?? [];
    if (!Array.isArray(lamps) || lamps.length > MAX_LAMPS)
      throw rangeError(`LampWater lamps is a list of at most ${MAX_LAMPS} lamps`, 'geometry');
    const vector = (v: unknown, lo: number, hi: number) =>
      Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x) && x >= lo && x <= hi);
    for (const l of lamps) {
      if (!l || !vector(l.position, -1e7, 1e7))
        throw rangeError('A LampWater lamp needs a finite position', 'geometry');
      if (!(l.intensity >= 0 && l.intensity <= 1e9))
        throw rangeError('A LampWater lamp intensity is in 0..1e9', 'geometry');
      if (l.color !== undefined && !vector(l.color, 0, 10))
        throw rangeError('A LampWater lamp colour is three channels in 0..10', 'geometry');
      if (l.direction !== undefined && (!vector(l.direction, -1e7, 1e7) || Math.hypot(...l.direction) === 0))
        throw rangeError('A LampWater lamp direction is a finite non-zero vector', 'geometry');
      if (
        l.cone !== undefined &&
        !(l.cone.length === 2 && l.cone[0] >= 0 && l.cone[0] <= l.cone[1] && l.cone[1] <= 180)
      )
        throw rangeError('A LampWater lamp cone is [inner, outer] degrees with 0 <= inner <= outer <= 180', 'geometry');
    }
    if (o.ambient !== undefined && !vector(o.ambient, 0, 100))
      throw rangeError('LampWater ambient is three channels in 0..100', 'geometry');
    if (o.volume !== undefined && !(o.volume instanceof TurbidVolume))
      throw rangeError('LampWater volume must be a TurbidVolume', 'geometry');
    if (o.snow !== undefined && !(o.snow instanceof MarineSnow))
      throw rangeError('LampWater snow must be a MarineSnow', 'geometry');
    o.snow?.validate();
    for (const name of ['lampPath', 'jitter', 'enabled'] as const)
      if (o[name] !== undefined && typeof o[name] !== 'boolean')
        throw rangeError(`LampWater ${name} must be true or false`, 'geometry');
  }

  private joinStack(host: StackHost): StackStage {
    if (this.engine || this.stacked || this.disposed)
      throw fault('attached', 'LampWater is already attached; create a new LampWater', 'state');
    this.stacked = true;
    this.host = host;
    return { kind: 'hdr', render: (c, input, output) => this.draw(c, input, output) };
  }

  setup(engine: Engine): void {
    if (this.disposed) throw fault('disposed', 'LampWater is disposed; create a new LampWater');
    if (!this.stacked) throw fault('state', 'LampWater runs inside a PostStack; use LampWater.attach(engine)');
    if (!engine.gpu) throw fault('unsupported', 'LampWater requires WebGPU', 'webgpu');
    this.engine = engine;
    this.uniform = engine.gpu.createBuffer({ size: 448, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.lampBuffer = engine.gpu.createBuffer({
      size: this.lampValues.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
  }

  onDeviceRestored(engine: Engine): void {
    this.release();
    this.engine = undefined;
    this.setup(engine);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const engine = this.engine;
    this.engine = undefined;
    engine?.sceneOf(this)?.removePlugin(this.name);
    this.release();
    this.stack?.removeEffect(this);
    this.stack = undefined;
  }

  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }

  /** Writes the uniform block for this frame; exposed to the package's tests through the same layout. */
  private write(c: Context): void {
    const o = this.options,
      v = this.values,
      water = o.water ?? lakeSuperiorOffshore,
      k = attenuation(water),
      f = forandFor(water.backscatterFraction),
      lamps = o.lamps ?? [];
    v.fill(0);
    v.set(c.camera.matrix);
    if (!invertMatrixStable(c.camera.matrix, v.subarray(16, 32), this.workspace))
      throw fault('state', 'LampWater needs an invertible camera; give it a finite projection');
    v.set([...c.camera.position, o.maxDistance ?? 200], 32);
    v.set([...k, o.steps ?? 24], 36);
    v.set([...water.waterScattering, lamps.length], 40);
    v.set([...water.particleScattering, o.time ?? 0], 44);
    const snow = o.snow;
    v.set([f.nu, f.k, f.tail, snow ? snow.layers.length : 0], 48);
    v.set(c.view?.viewport ?? [0, 0, c.width, c.height], 52);
    v.set([...(o.ambient ?? [0, 0, 0]), +(o.jitter ?? true)], 56);
    const volume = o.volume;
    if (volume) {
      const vo = volume.options,
        fv = forandFor(vo.backscatterFraction);
      v.set([...vo.min, 1], 60);
      v.set([...vo.max, o.volumeSteps ?? 48], 64);
      v.set([0, 1, 2].map((i) => vo.absorption[i]! + vo.scattering[i]!).concat(o.shadowSteps ?? 6), 68);
      v.set([...vo.scattering, 0], 72);
      v.set([fv.nu, fv.k, fv.tail], 76);
    }
    v[79] = o.enabled === false ? 2 : +(o.lampPath ?? true);
    v[104] = o.exposure ?? 1;
    if (snow) {
      const s = snow.options;
      v.set([s.albedo ?? 0.5, s.distance ?? 8, s.sway ?? 0.15, s.swayPeriod ?? 9], 80);
      v.set([...(s.current ?? [0.01, 0.004]), 0, 0], 84);
      snow.layers.forEach((layer, i) => {
        const size = snow.cellSize(layer);
        v.set(
          [Number.isFinite(size) ? size : 1, layer.sinking / 86400, layer.diameter / 2000, +Number.isFinite(size)],
          88 + 4 * i,
        );
      });
    }
    c.device.queue.writeBuffer(this.uniform!, 0, v);
    const lv = this.lampValues;
    lv.fill(0);
    lamps.forEach((l, i) => {
      const dir = l.direction ? normalize(l.direction) : [0, -1, 0],
        color = l.color ?? [1, 0.93, 0.8],
        cone = l.cone,
        outer = cone ? Math.cos((cone[1] * Math.PI) / 180) : -2,
        inner = cone ? Math.cos((cone[0] * Math.PI) / 180) : -2;
      lv.set(
        [
          ...l.position,
          0,
          ...dir,
          outer,
          color[0] * l.intensity,
          color[1] * l.intensity,
          color[2] * l.intensity,
          inner,
        ],
        i * 12,
      );
    });
    c.device.queue.writeBuffer(this.lampBuffer!, 0, lv);
    this.uploadVolume(c.device, volume);
  }

  private uploadVolume(device: GPUDevice, volume: TurbidVolume | undefined): void {
    const size: [number, number, number] = volume ? [...volume.options.cells] : [1, 1, 1];
    if (
      !this.volumeTexture ||
      this.volumeOwner !== volume ||
      this.volumeTexture.width !== size[0] ||
      this.volumeTexture.height !== size[1] ||
      this.volumeTexture.depthOrArrayLayers !== size[2]
    ) {
      this.volumeTexture?.destroy();
      this.volumeTexture = device.createTexture({
        size,
        dimension: '3d',
        format: 'r32float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.volumeOwner = volume;
      this.volumeRevision = -1;
      if (!volume)
        device.queue.writeTexture({ texture: this.volumeTexture }, new Float32Array(1), { bytesPerRow: 4 }, size);
    }
    if (volume && volume.revision !== this.volumeRevision) {
      device.queue.writeTexture(
        { texture: this.volumeTexture },
        volume.mass,
        { bytesPerRow: size[0] * 4, rowsPerImage: size[1] },
        size,
      );
      this.volumeRevision = volume.revision;
    }
  }

  private draw(c: Context, input: GPUTextureView, output: StageOutput): void {
    this.validate();
    this.write(c);
    const premultiplied = +premultipliedCanvas(this.engine),
      key = `${output.format}:${output.multisample.count ?? 1}:${+output.hdr}:${premultiplied}`;
    let pipeline = this.pipelines.get(key);
    if (!pipeline) {
      pipeline = render(c.device, displayFor(this.engine, shader(!output.hdr)), output.format, {
        multisample: output.multisample,
      });
      this.pipelines.set(key, pipeline);
    }
    const depth = this.host!.depthTexture!;
    const pass = c.encoder.beginRenderPass({
      colorAttachments: [{ view: output.view, loadOp: viewLoadOp(c, 'clear'), storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(
      0,
      group(c.device, pipeline, [
        { buffer: this.uniform! },
        input,
        depth.createView({ aspect: 'depth-only' }),
        { buffer: this.lampBuffer! },
        this.volumeTexture!.createView(),
      ]),
    );
    applyView(pass, c);
    pass.draw(3);
    pass.end();
  }

  private release(): void {
    this.uniform?.destroy();
    this.lampBuffer?.destroy();
    this.volumeTexture?.destroy();
    this.uniform = this.lampBuffer = this.volumeTexture = this.volumeOwner = undefined;
    this.volumeRevision = -1;
    this.pipelines.clear();
  }
}

export type { Channels };
