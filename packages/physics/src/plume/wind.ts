// The air a rising thermal moves (FIRE-03 into ATMO-06): a pure Wind (the framework's flow-field contract) that is the
// ambient wind plus, inside each thermal, the air the thermal carries up with it. AirborneParticles (ATMO-06) samples it at
// every parcel, so the crater dust FIRE-05 emits into the fireball is lifted with the column and dropped where the column
// stops, its mass the airborne solver's to keep. Each thermal's history is integrated once, on its own clock of
// THERMAL_STEP, and read back by interpolation, so a sample depends only on its point and time: any order, any thread.
//
// Inside a thermal of radius b moving at U, the air at distance r from its centre moves at the ambient wind plus
// (5/2) (1 - r^2 / b^2) times U less the ambient wind, a profile whose mean over the sphere is the thermal's own velocity (a
// model choice: the cloud's air goes where the cloud goes); outside, the ambient wind.
import type { Vec3 } from '@margoengine/math';
import type { FlowSample, Wind } from '@margoengine/math/fields';
import { HOT_GAS_WORDS } from '../explosive/solver.js';
import { plumeError } from './errors.js';
import {
  airAt,
  checkPlume,
  type PlumeAir,
  THERMAL_STEP,
  type ThermalOptions,
  thermalShape,
  thermalStart,
  thermalStep,
} from './thermal.js';

const R_AIR = 287.05;

/** One release a thermal rises from: its heat, J, its fireball's radius, m, its base, m, and when, s on the world clock. */
export interface PlumeRelease {
  readonly heat: number;
  readonly radius: number;
  readonly at: Vec3;
  readonly time: number;
}

/** The releases in an ExplosionSolver's hot-gas rows (`hotGas()`): one a charge or gun with heat. */
export function hotGasReleases(rows: ArrayLike<number>): PlumeRelease[] {
  const out: PlumeRelease[] = [];
  for (let o = 0; o + HOT_GAS_WORDS <= rows.length; o += HOT_GAS_WORDS) {
    const heat = rows[o + 4]!,
      radius = rows[o + 6]!,
      time = rows[o + 3]!;
    if (heat > 0 && radius > 0 && Number.isFinite(time))
      out.push({ heat, radius, at: [rows[o]!, rows[o + 1]!, rows[o + 2]!], time });
  }
  return out;
}

/** Words of a thermal's history step: centre x, y, z, radius, and velocity x, y, z. */
const STEP = 7;

/**
 * The wind of `releases`' thermals rising through `air` (its own `wind` the ambient one), in origin cell `cell`.
 * @throws MargoError (`unsupported`) for a release or air it cannot use.
 */
export function plumeWind(
  releases: readonly PlumeRelease[],
  air: PlumeAir = {},
  options: ThermalOptions = {},
  cell: Vec3 = [0, 0, 0],
): Wind {
  checkPlume(air, options);
  if (!cell.every((c) => Number.isInteger(c)))
    throw plumeError(`Give the wind's origin cell as three whole numbers; got ${cell}.`);
  const k = options.addedMass ?? 0.5;
  const thermals = releases.map((r) => {
    if (!(Number.isFinite(r.time) && r.time >= 0))
      throw plumeError(`A release's time must be a finite number of seconds of 0 or more; got ${r.time}.`);
    return { release: r, state: thermalStart(r.heat, r.radius, r.at, air), history: new Float64Array(0), steps: 0 };
  });
  /** The thermal's history up to step `n`, integrated on demand. */
  const extend = (t: (typeof thermals)[number], n: number) => {
    if (n < t.steps) return;
    let size = t.history.length / STEP;
    if (n >= size) {
      size = Math.max(n + 1, 2 * size, 64);
      const grown = new Float64Array(size * STEP);
      grown.set(t.history);
      t.history = grown;
    }
    for (; t.steps <= n; t.steps++) {
      if (t.steps > 0) thermalStep(t.state, THERMAL_STEP, air, options);
      const s = t.state,
        shape = thermalShape(s, air, options),
        inertia = s[1]! + k * shape.volume,
        o = t.steps * STEP;
      t.history[o] = s[4]!;
      t.history[o + 1] = s[0]!;
      t.history[o + 2] = s[5]!;
      t.history[o + 3] = shape.radius;
      t.history[o + 4] = s[6]! / inertia;
      t.history[o + 5] = shape.speed;
      t.history[o + 6] = s[7]! / inertia;
    }
  };
  const ambient = air.wind;
  return {
    medium: 'air',
    cell: [cell[0], cell[1], cell[2]],
    sample(x: number, y: number, z: number, time: number, out?: FlowSample): FlowSample {
      const sample = out ?? { velocity: [0, 0, 0], density: 0, temperature: 0 };
      const base = ambient ? (typeof ambient === 'function' ? ambient(y) : ambient) : ([0, 0, 0] as Vec3);
      sample.velocity[0] = base[0];
      sample.velocity[1] = base[1];
      sample.velocity[2] = base[2];
      const { temperature, pressure } = airAt(y, air);
      sample.temperature = temperature;
      sample.density = pressure / (R_AIR * temperature);
      for (const t of thermals) {
        const age = time - t.release.time;
        if (!(age > 0)) continue;
        const i = Math.floor(age / THERMAL_STEP),
          f = age / THERMAL_STEP - i;
        extend(t, i + 1);
        const a = i * STEP,
          b = a + STEP,
          h = t.history;
        const lerp = (w: number) => h[a + w]! + (h[b + w]! - h[a + w]!) * f;
        const r = lerp(3);
        const dx = x - lerp(0),
          dy = y - lerp(1),
          dz = z - lerp(2);
        const q = (dx * dx + dy * dy + dz * dz) / (r * r);
        if (!(q < 1)) continue;
        // The thermal's velocity over the ambient wind, carried by its air in the profile whose sphere mean is 1.
        const share = 2.5 * (1 - q);
        sample.velocity[0] += share * (lerp(4) - base[0]);
        sample.velocity[1] += share * (lerp(5) - base[1]);
        sample.velocity[2] += share * (lerp(6) - base[2]);
      }
      return sample;
    },
  };
}
