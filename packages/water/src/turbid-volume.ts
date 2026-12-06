// A turbid volume in the water: a grid of suspended sediment concentration, kg/m^3, that @margoengine/water/lamps
// draws as extra absorption and scattering lit by the same lamps (a mud plume from @margoengine/physics tracers'
// `concentration()`). The optical coefficients are mass specific (Babin, Morel, Fournier-Sicre, Fell and Stramski
// 2003, "Light scattering properties of marine particles in coastal and open ocean waters as related to the particle
// mass concentration", Limnology and Oceanography 48(2), 843-859: b_p / SPM about 0.5 m^2/g at 555 nm for mineral
// particles; Babin et al. 2003, JGR 108(C7) 3211, for the nonalgal absorption per mass). The grid is sampled
// trilinearly between cell centres and held at its border values inside the box, so the optical depth of a full column
// through cell centres equals the mass-specific coefficient times the tracer column, sum(mass) * cell length, exactly.
import { rangeError } from '../../shared/errors.js';
import type { Channels } from './lake-optics.js';

/** Settings of a TurbidVolume. Coefficients are per kg/m^3 of sediment, linear RGB. */
export interface TurbidVolumeOptions {
  /** The box's low corner, world metres. Required. */
  min: readonly [number, number, number];
  /** The box's high corner, world metres, above min on every axis. Required. */
  max: readonly [number, number, number];
  /** Cells along x, y, z, whole numbers 1..512. Required. */
  cells: readonly [number, number, number];
  /** Mass-specific absorption, m^2/kg per channel, 0..10000. Default [5.3, 11, 31] (about 0.041 m^2/g at 443 nm, slope 0.0123 per nm, Babin 2003 JGR). */
  absorption?: Channels;
  /** Mass-specific scattering, m^2/kg per channel, 0..10000. Default [455, 505, 597] (0.5 m^2/g at 555 nm times 555 / lambda, Babin 2003 L&O). */
  scattering?: Channels;
  /** Backscatter fraction of the sediment, 0.001..0.2. Default 0.02 (mineral particles, Babin 2003 L&O). */
  backscatterFraction?: number;
}

/**
 * A grid of sediment concentration over a box. Write it with {@link TurbidVolume.set} (for example from
 * `TracerSolver.concentration(min, max, cells).mass`) and pass it to `LampWater` as `volume`.
 * ```ts
 * const plume = new TurbidVolume({ min: [-20, -165, -20], max: [20, -150, 20], cells: [40, 15, 40] });
 * plume.set(tracers.concentration(plume.options.min, plume.options.max, plume.options.cells).mass);
 * ```
 */
export class TurbidVolume {
  /** Concentration, kg/m^3, x fastest, then y, then z. */
  readonly mass: Float32Array;
  /** Rises on every change, so the pass uploads only what changed. */
  revision = 0;
  readonly options: Readonly<Required<TurbidVolumeOptions>>;

  constructor(options: TurbidVolumeOptions) {
    const o = options;
    if (!o || typeof o !== 'object') throw rangeError('TurbidVolume needs min, max and cells', 'geometry');
    const vector = (v: readonly number[] | undefined) => !!v && v.length === 3 && Array.from(v).every(Number.isFinite);
    if (!vector(o.min) || !vector(o.max) || o.max.some((v, i) => !(v > o.min[i]!)))
      throw rangeError('TurbidVolume min and max are finite corners with max above min on every axis', 'geometry');
    if (!vector(o.cells) || o.cells.some((n) => !Number.isInteger(n) || n < 1 || n > 512))
      throw rangeError('TurbidVolume cells are three whole numbers in 1..512', 'geometry');
    for (const name of ['absorption', 'scattering'] as const) {
      const v = o[name];
      if (v !== undefined && (!vector(v) || v.some((x) => x < 0 || x > 10000)))
        throw rangeError(`TurbidVolume ${name} needs three mass-specific channels in 0..10000 m^2/kg`, 'geometry');
    }
    if (o.backscatterFraction !== undefined && !(o.backscatterFraction >= 0.001 && o.backscatterFraction <= 0.2))
      throw rangeError('TurbidVolume backscatterFraction must be in 0.001..0.2', 'geometry');
    this.options = Object.freeze({
      min: [...o.min] as [number, number, number],
      max: [...o.max] as [number, number, number],
      cells: [...o.cells] as [number, number, number],
      absorption: o.absorption ?? ([5.3, 11, 31] as Channels),
      scattering: o.scattering ?? ([455, 505, 597] as Channels),
      backscatterFraction: o.backscatterFraction ?? 0.02,
    });
    this.mass = new Float32Array(o.cells[0] * o.cells[1] * o.cells[2]);
  }

  /** Replaces the concentrations, kg/m^3 (finite, 0 or above), one per cell. */
  set(mass: ArrayLike<number>): void {
    if (mass.length !== this.mass.length)
      throw rangeError(`TurbidVolume.set needs ${this.mass.length} cells, got ${mass.length}`, 'geometry');
    for (let i = 0; i < mass.length; i++) {
      const v = mass[i]!;
      if (!(v >= 0 && v < 1e6)) throw rangeError('TurbidVolume concentrations are finite kg/m^3 from 0 up', 'geometry');
      this.mass[i] = v;
    }
    this.revision++;
  }

  /** Concentration at a world point, kg/m^3: the GPU's trilinear sample, in float64. 0 outside the box. */
  sample(x: number, y: number, z: number): number {
    const { min, max, cells } = this.options,
      p = [x, y, z];
    if (p.some((v, i) => v < min[i]! || v > max[i]!)) return 0;
    const f = p.map((v, i) => ((v - min[i]!) / (max[i]! - min[i]!)) * cells[i]! - 0.5);
    const base = f.map((v, i) => Math.min(Math.max(Math.floor(v), -1), cells[i]! - 1));
    let sum = 0;
    for (let corner = 0; corner < 8; corner++) {
      let w = 1;
      const at = [0, 0, 0];
      for (let a = 0; a < 3; a++) {
        const up = (corner >> a) & 1,
          t = f[a]! - base[a]!;
        w *= up ? t : 1 - t;
        at[a] = Math.min(Math.max(base[a]! + up, 0), cells[a]! - 1);
      }
      sum += w * this.mass[at[0]! + cells[0] * (at[1]! + cells[1] * at[2]!)]!;
    }
    return sum;
  }

  /**
   * Optical depth (a + b) * integral of concentration along origin + direction * t for t in 0..length, per channel,
   * by `steps` midpoint samples of {@link TurbidVolume.sample}.
   */
  opticalDepth(
    origin: readonly [number, number, number],
    direction: readonly [number, number, number],
    length: number,
    steps = 1024,
  ): [number, number, number] {
    let column = 0;
    const dt = length / steps;
    for (let i = 0; i < steps; i++) {
      const t = (i + 0.5) * dt;
      column +=
        this.sample(origin[0] + direction[0] * t, origin[1] + direction[1] * t, origin[2] + direction[2] * t) * dt;
    }
    const a = this.options.absorption,
      b = this.options.scattering;
    return [(a[0] + b[0]) * column, (a[1] + b[1]) * column, (a[2] + b[2]) * column];
  }
}

// WGSL: trilinear concentration and the ray's span inside the box. The pass declares `var volume:texture_3d<f32>`.
export const turbidSampling = /* wgsl */ `
fn turbidAt(p:vec3f,lo:vec3f,hi:vec3f)->f32 {
 if(any(p<lo)||any(p>hi)){return 0.0;}
 let size=vec3i(textureDimensions(volume));let f=(p-lo)/(hi-lo)*vec3f(size)-0.5;
 let base=clamp(vec3i(floor(f)),vec3i(-1),size-1);let t=f-vec3f(base);var sum=0.0;
 for(var corner=0;corner<8;corner++){
  let up=vec3i(corner&1,(corner>>1)&1,(corner>>2)&1);let w=select(1.0-t,t,up==vec3i(1));
  sum+=w.x*w.y*w.z*textureLoad(volume,clamp(base+up,vec3i(0),size-1),0).r;
 }
 return sum;
}
fn boxSpan(origin:vec3f,ray:vec3f,lo:vec3f,hi:vec3f)->vec2f {
 let inv=1.0/select(ray,vec3f(1e-20),abs(ray)<vec3f(1e-20));let a=(lo-origin)*inv;let b=(hi-origin)*inv;
 let near=min(a,b);let far=max(a,b);return vec2f(max(max(near.x,near.y),near.z),min(min(far.x,far.y),far.z));
}
`;
