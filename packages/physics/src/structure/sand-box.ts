// A sand box for striking a centring: a timber plunger standing on dry sand in a cylinder, lowered by letting the sand run
// out of a hole near the foot. The discharge is Beverloo's law (Beverloo, Leniger and van de Velde 1961, "The flow of
// granular solids through orifices", Chem. Eng. Sci. 15, 260-269): W = C rho_b sqrt(g) (D - k d)^(5/2), the same at any
// fill height and nearly any load on the sand, because the walls carry the column's weight (Janssen 1895; Nedderman,
// Tüzün, Savage and Houlsby 1982, "The flow of granular materials I: discharge rates from hoppers", Chem. Eng. Sci. 37,
// 1597-1609, review C = 0.58 and k = 1.5 for near-spherical grains; Janda, Zuriguel and Maza 2012, Phys. Rev. Lett. 108,
// 248001, measure the same D^(5/2) law down to a few grains across). The plunger drops by the volume run out over the
// box's bore. The sand that runs out is a stream of grains leaving the hole at the mean speed of the discharge, falling
// freely, and heaping in a cone at the angle of repose: a pure function of time, so any frame can be read in any order.
import { cos, sin, pow } from '@margoengine/math/pinned';
import { createRandom } from '@margoengine/math/mathutils';
import { invalidStructure } from './errors.js';

/** Options of {@link sandBox}; SI units. */
export interface SandBoxOptions {
  /** Bore of the box, the plunger's diameter (m, default 0.3). */
  bore?: number;
  /** Depth of sand under the plunger when it is set (m, default 0.15). */
  fill?: number;
  /** Diameter of the hole at the box's foot (m, default 0.03). */
  orifice?: number;
  /** Mean grain diameter (m, default 0.0005, medium sand). */
  grain?: number;
  /** Bulk density of the sand (kg/m³, default 1600: dry sand, CRC Handbook). */
  bulkDensity?: number;
  /** Beverloo's discharge coefficient C (default 0.58) and empty-annulus factor k (default 1.5), Nedderman et al. 1982. */
  discharge?: number;
  annulus?: number;
  /** Angle of repose of the heap the sand makes, degrees (default 34, dry sand). */
  repose?: number;
  /** When the hole is opened, seconds (default 0). */
  open?: number;
  /** Height of the hole above the floor the heap grows on (m, default 0.3). */
  height?: number;
  /** Standard gravity (default 9.81). */
  gravity?: number;
  /** Grains drawn per second of discharge (default 400) and the seed of their scatter across the hole (default 1). */
  grainsPerSecond?: number;
  seed?: number;
}

/** A drawn grain: its place relative to the hole's centre (x out of the hole, y up, z across) and whether it has landed. */
export interface SandGrain {
  position: [number, number, number];
  landed: boolean;
}

/** What {@link sandBox} gives. */
export interface SandBox {
  /** Mass discharge while sand runs (kg/s), Beverloo's W. */
  readonly rate: number;
  /** Mean speed the sand leaves the hole at (m/s): W / (rho_b pi D_e^2 / 4), D_e = D - k d. */
  readonly exitSpeed: number;
  /** Seconds after opening for the sand above the hole to run out. */
  readonly duration: number;
  /** Metres the plunger has dropped by `time` (0 before the hole opens, `fill` less the hole's diameter at most). */
  drop(time: number): number;
  /** Kilograms run out by `time`. */
  discharged(time: number): number;
  /** The heap's height and base radius at `time` (m); it stands `exitSpeed` x sqrt(2 height / g) out from the hole. */
  heap(time: number): { height: number; radius: number };
  /** The drawn grains at `time`: those still falling, and the last `landed` (default 2000) that have come to rest. */
  grains(time: number, landed?: number): SandGrain[];
}

const check = (value: number, what: string, low = 0): number => {
  if (typeof value !== 'number' || !(value > low) || !Number.isFinite(value))
    throw invalidStructure(`sandBox: ${what} must be a finite number above ${low}; got ${String(value)}.`);
  return value;
};

/**
 * A sand box lowering a centring by Beverloo's discharge. Pass `drop` as `masonryArch`'s `centring.lowering` so the
 * centring comes down at the rate its sand runs.
 * @throws MargoError code `unsupported` for a bad option.
 */
export function sandBox(options: SandBoxOptions = {}): SandBox {
  const bore = check(options.bore ?? 0.3, 'bore'),
    fill = check(options.fill ?? 0.15, 'fill'),
    D = check(options.orifice ?? 0.03, 'orifice'),
    d = check(options.grain ?? 0.0005, 'grain'),
    rho = check(options.bulkDensity ?? 1600, 'bulkDensity'),
    C = check(options.discharge ?? 0.58, 'discharge'),
    k = options.annulus ?? 1.5,
    repose = (check(options.repose ?? 34, 'repose') * Math.PI) / 180,
    open = options.open ?? 0,
    height = check(options.height ?? 0.3, 'height'),
    g = check(options.gravity ?? 9.81, 'gravity'),
    perSecond = check(options.grainsPerSecond ?? 400, 'grainsPerSecond'),
    seed = options.seed ?? 1,
    De = D - k * d;
  if (!(k >= 0) || !(De > 0))
    throw invalidStructure(`sandBox: the hole ${D} m must be wider than ${k} grains of ${d} m.`);
  if (!(D < fill) || !(D < bore))
    throw invalidStructure('sandBox: the hole must be narrower than the bore and the fill.');
  if (!Number.isFinite(open)) throw invalidStructure('sandBox: open must be a finite time.');
  const rate = C * rho * Math.sqrt(g) * De * De * Math.sqrt(De),
    area = (Math.PI * bore * bore) / 4,
    travel = fill - D,
    duration = (travel * area * rho) / rate,
    exitSpeed = rate / ((rho * Math.PI * De * De) / 4),
    tanRepose = sin(repose) / cos(repose),
    centre = exitSpeed * Math.sqrt((2 * height) / g),
    running = (time: number) => Math.min(duration, Math.max(0, time - open)),
    discharged = (time: number) => rate * running(time),
    heap = (time: number) => {
      const volume = discharged(time) / rho,
        h = volume > 0 ? pow((3 * volume * tanRepose * tanRepose) / Math.PI, 1 / 3) : 0;
      return { height: Math.min(h, height), radius: h / tanRepose };
    };
  return {
    rate,
    exitSpeed,
    duration,
    drop: (time) => travel * (running(time) / duration),
    discharged,
    heap,
    grains(time, landed = 2000) {
      const out: SandGrain[] = [],
        last = Math.floor(running(time) * perSecond),
        fall = (h: number) => Math.sqrt((2 * h) / g); // the stream leaves level, so it falls freely from the hole's height
      for (let i = last; i >= 0 && out.length < 1e6; i--) {
        const emitted = open + i / perSecond;
        if (emitted > time) continue;
        // Each grain's own scatter across the hole and in speed, from its index: the same grain whatever time is asked.
        const random = createRandom(seed * 1000003 + i),
          r = (D / 2) * Math.sqrt(random()),
          a = 2 * Math.PI * random(),
          v = exitSpeed * (0.8 + 0.4 * random()),
          y0 = r * sin(a),
          z0 = r * cos(a),
          age = time - emitted,
          // Where the heap's surface stands under the grain when it lands: the heap of the time it lands.
          land = fall(height + y0 - heap(emitted).height),
          x = v * Math.min(age, land);
        if (age < land) out.push({ position: [x, y0 - (g * age * age) / 2, z0], landed: false });
        else {
          if (landed <= 0) break;
          landed--;
          const pile = heap(emitted + land),
            spread = pile.radius * Math.sqrt(random()),
            turn = 2 * Math.PI * random(),
            px = centre + spread * cos(turn),
            pz = spread * sin(turn);
          out.push({ position: [px, -height + Math.max(0, pile.height - spread * tanRepose), pz], landed: true });
        }
      }
      return out;
    },
  };
}
