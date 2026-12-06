// Marine snow: organic aggregates drifting and sinking in the water, lit by the lamps of @margoengine/water/lamps.
// Aggregates are larger than 0.5 mm, sink at about 1 to 368 m per day and drift with the current (Alldredge and Silver
// 1988, "Characteristics, dynamics and significance of marine snow", Progress in Oceanography 20(1), 41-82,
// doi:10.1016/0079-6611(88)90053-5; Alldredge and Gotschalk 1988, "In situ settling behavior of marine snow",
// Limnology and Oceanography 33(3), 339-351). Each flake is a pure function of its lattice cell and the time: one
// flake per cell of a lattice that sinks and drifts with the layer, a hashed place in the cell and a slow bounded
// sway. A frame reached by seeking equals the same frame reached by playing, exactly. The pass walks the lattice cells a
// view ray crosses front to back (Amanatides and Woo 1987, "A Fast Voxel Traversal Algorithm for Ray Tracing",
// Eurographics) and shades each flake as a Lambertian sphere under the lamps.
import { rangeError } from '../../shared/errors.js';

/** One size class of flakes. */
export interface SnowLayer {
  /** Flake diameter, mm, 0.1..50. */
  readonly diameter: number;
  /** Flakes per cubic metre, 0..100000. */
  readonly density: number;
  /** Sinking speed, m per day, 0..1000. */
  readonly sinking: number;
}

/** Settings of MarineSnow. */
export interface MarineSnowOptions {
  /**
   * Size classes. Default three: 0.6 mm at 400 per m^3 sinking 20 m/day, 1.5 mm at 120 sinking 50 m/day, 4 mm at 15
   * sinking 120 m/day (inside Alldredge and Silver's 1 to 368 m/day; larger aggregates sink faster).
   */
  layers?: readonly SnowLayer[];
  /** Horizontal current carrying the flakes, [x, z] m/s, each -5..5. Default [0.01, 0.004]. */
  current?: readonly [number, number];
  /** Flake albedo, 0..1. Default 0.5. */
  albedo?: number;
  /** Farthest flake drawn, 0.1..100 m. Default 8. */
  distance?: number;
  /** Sway of a flake in its cell, share of the cell, 0..0.25. Default 0.15. */
  sway?: number;
  /** Seconds per sway cycle, 0.1..1000. Default 9. */
  swayPeriod?: number;
}

const defaults: readonly SnowLayer[] = Object.freeze([
  { diameter: 0.6, density: 400, sinking: 20 },
  { diameter: 1.5, density: 120, sinking: 50 },
  { diameter: 4, density: 15, sinking: 120 },
]);

/** lowbias32 (C. Wellons, "Prospecting for Hash Functions"), as the WGSL. */
export function snowHash(seed: number): number {
  let h = seed >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** Marine snow for LampWater's `snow` option. Live: change `options` between frames. */
export class MarineSnow {
  constructor(readonly options: MarineSnowOptions = {}) {
    this.validate();
  }

  /** The layers in use. */
  get layers(): readonly SnowLayer[] {
    return this.options.layers ?? defaults;
  }

  validate(): void {
    const o = this.options;
    if (!o || typeof o !== 'object') throw rangeError('MarineSnow options must be an object', 'geometry');
    const layers = this.layers;
    if (!Array.isArray(layers) || layers.length < 1 || layers.length > 4)
      throw rangeError('MarineSnow layers are 1 to 4 size classes', 'geometry');
    for (const l of layers)
      if (
        !(l.diameter >= 0.1 && l.diameter <= 50) ||
        !(l.density >= 0 && l.density <= 100000) ||
        !(l.sinking >= 0 && l.sinking <= 1000)
      )
        throw rangeError(
          'A MarineSnow layer has diameter 0.1..50 mm, density 0..100000 per m^3, sinking 0..1000 m/day',
          'geometry',
        );
    const c = o.current;
    if (c !== undefined && (c.length !== 2 || !c.every((v) => v >= -5 && v <= 5)))
      throw rangeError('MarineSnow current is [x, z] in -5..5 m/s', 'geometry');
    for (const [name, lo, hi] of [
      ['albedo', 0, 1],
      ['distance', 0.1, 100],
      ['sway', 0, 0.25],
      ['swayPeriod', 0.1, 1000],
    ] as const) {
      const v = o[name];
      if (v !== undefined && !(v >= lo && v <= hi))
        throw rangeError(`MarineSnow ${name} must be in ${lo}..${hi}`, 'geometry');
    }
  }

  /** Cell size of a layer, m: one flake per cell. Infinity for an empty layer. */
  cellSize(layer: SnowLayer): number {
    return layer.density > 0 ? Math.cbrt(1 / layer.density) : Infinity;
  }

  /**
   * World position at `time` s of the flake of layer `index` in lattice cell `cell` (three integers), in float64. The
   * pass computes the same expression in float32.
   */
  flake(index: number, cell: readonly [number, number, number], time: number): [number, number, number] {
    const layer = this.layers[index]!,
      s = this.cellSize(layer),
      [dx, dz] = this.options.current ?? [0.01, 0.004],
      w = layer.sinking / 86400,
      sway = this.options.sway ?? 0.15,
      period = this.options.swayPeriod ?? 9,
      h0 = snowHash((cell[0] | 0) + snowHash((cell[1] | 0) + snowHash((cell[2] | 0) + snowHash(index + 1)))),
      h1 = snowHash(h0),
      h2 = snowHash(h1),
      unit = (h: number) => (h >>> 8) * 5.9604645e-8,
      cycle = time / period,
      phase = 2 * Math.PI * (cycle - Math.floor(cycle) + unit(h0)),
      off = [
        0.2 + 0.6 * unit(h0) + sway * Math.sin(phase),
        0.2 + 0.6 * unit(h1) + sway * Math.sin(phase * 0.71 + 1.3),
        0.2 + 0.6 * unit(h2) + sway * Math.cos(phase * 0.83),
      ];
    return [
      s * (cell[0] + off[0]!) + dx * time,
      s * (cell[1] + off[1]!) - w * time,
      s * (cell[2] + off[2]!) + dz * time,
    ];
  }
}

// WGSL of one flake, the twin of MarineSnow.flake: layer index, cell, time, cell size, sinking m/s, current, sway and
// period.
export const snowFlake = /* wgsl */ `
fn snowHash(seed:u32)->u32 {var h=seed;h^=h>>16u;h*=0x7feb352du;h^=h>>15u;h*=0x846ca68bu;h^=h>>16u;return h;}
fn snowUnit(h:u32)->f32 {return f32(h>>8u)*5.9604645e-8;}
fn flakeAt(index:u32,cell:vec3i,time:f32,s:f32,w:f32,current:vec2f,sway:f32,period:f32)->vec3f {
 let c=bitcast<vec3u>(cell);let h0=snowHash(c.x+snowHash(c.y+snowHash(c.z+snowHash(index+1u))));
 let h1=snowHash(h0);let h2=snowHash(h1);let phase=6.2831853*(fract(time/period)+snowUnit(h0));
 let off=vec3f(0.2+0.6*snowUnit(h0)+sway*sin(phase),0.2+0.6*snowUnit(h1)+sway*sin(phase*0.71+1.3),
  0.2+0.6*snowUnit(h2)+sway*cos(phase*0.83));
 return s*(vec3f(cell)+off)+vec3f(current.x*time,-w*time,current.y*time);
}
`;
