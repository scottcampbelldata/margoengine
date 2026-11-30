// The Fauld explosion's base surge as physics on film time: the store's releases as one buried charge (FIRE-05's
// `ExplosionSolver`, as ./fauld-mud.ts and ./fauld-dig.ts take them: their summed TNT at their energy-weighted centre, the
// store's depth down), whose ejecta column falls back over the crater it digs in the waterlogged mudstone and pours out
// as a dusty gravity current over the scene's ground (`GravityCurrentSolver` of @margoengine/physics/gravity-current,
// EARTH-03, reading the explosion and laying its dust on the `TerrainBed` through `bedChange`). The column's height, its
// dust and how long it pours are the solver's defaults, calibrated on Pre-Schooner's surges and checked on Dugout's.
// It is one PhysicsWorld with snapshots every ten film seconds, so `seek` goes back as well as on and shows the same
// surge at a film second from any order.
// `fauldSurgeDust` draws it as dust puffs in the scene's smoke (`DustCurrent` of @margoengine/vfx/dust-current).
// History: witnesses saw a dark cloud roll out over the fields around the crater (channel-films Docs/fauld-reference-
// bible.md); no survey of the surge's reach or its deposit is known, so neither is checked here.
import type { TerrainBed } from '@margoengine/physics/earth';
import type { ExplosionSolver } from '@margoengine/physics/explosive';
import type { GravityCurrentSolver } from '@margoengine/physics/gravity-current';
import type { PhysicsWorld } from '@margoengine/physics/world';
import { DustCurrent } from '@margoengine/vfx/dust-current';
import { FAULD_STORE } from './fauld-dig.js';

/** The surge's dust and its ground: silt from the mudstone (50 micrometres, 2,650 kg/m^3, as the solver was calibrated). */
export const FAULD_SURGE = Object.freeze({
  grain: Object.freeze({ diameter: 5e-5, density: 2650 }),
  /** The patch of ground it runs on: cells across and its size, m, centred on the crater. */
  cells: 96,
  size: 3200,
});

/** Frames a film second, and between snapshots (ten film seconds). */
const RATE = 10;
const KEY = 100;

/** A release of the store: its film second, its place [x, z] m from the crater and its TNT equivalent, kg. */
export interface FauldSurgeBlast {
  readonly at: number;
  readonly at_: readonly [number, number];
  readonly tnt: number;
}

/** The surge at a point: its depth, m, its dust's volume fraction, its velocity [x, z], m/s, and its dust's optical depth. */
export interface FauldSurgeSample {
  depth: number;
  dust: number;
  velocity: [number, number];
  opacity: number;
}

/** The base surge in the scene: its world and solvers, its film time and views of it. */
export interface FauldSurgeFlow {
  readonly world: PhysicsWorld;
  readonly charge: ExplosionSolver;
  readonly bed: TerrainBed;
  readonly current: GravityCurrentSolver;
  /** The ground's grid: cells across, its size, m, and its centre [x, z]. */
  readonly shape: {
    readonly columns: number;
    readonly rows: number;
    readonly width: number;
    readonly depth: number;
    readonly centre: readonly [number, number];
  };
  /** Film seconds the surge stands at. */
  readonly time: number;
  /** Moves the surge to film second `t`, back to the snapshot before it and on, or on from where it is. */
  seek(t: number): void;
  /** The surge at (x, z), m, into `out`. */
  sample(x: number, z: number, out: FauldSurgeSample): FauldSurgeSample;
  /** The dust laid on the ground at (x, z) so far, m (the bed's rise over the ground). */
  deposit(x: number, z: number): number;
}

/**
 * Builds the base surge over the ground `height(x, z)` from the store's releases `blasts`.
 * @example
 * const surge = await fauldSurge({ height: world.height, blasts: FAULD_BLASTS });
 * surge.seek(40);
 * surge.sample(600, 0, { depth: 0, dust: 0, velocity: [0, 0], opacity: 0 }).opacity;
 */
export async function fauldSurge({
  height,
  blasts,
}: {
  readonly height: (x: number, z: number) => number;
  readonly blasts: readonly FauldSurgeBlast[];
}): Promise<FauldSurgeFlow> {
  if (!(blasts.length > 0 && blasts.every((b) => b.tnt > 0 && b.at >= 0)))
    throw new RangeError('fauld surge: pass the blasts, each with TNT above 0 kg and a film second of 0 or more.');
  // The physics loads with the surge, so a scene without it pays nothing for it.
  const [
    { ExplosionSolver: Explosions },
    { CRATER_GROUNDS },
    { TerrainBed: Bed },
    { GravityCurrentSolver: Current },
    { PhysicsWorld: World },
  ] = await Promise.all([
    import('@margoengine/physics/explosive'),
    import('@margoengine/physics/crater'),
    import('@margoengine/physics/earth'),
    import('@margoengine/physics/gravity-current'),
    import('@margoengine/physics/world'),
  ]);
  const tnt = blasts.reduce((s, b) => s + b.tnt, 0),
    cx = blasts.reduce((s, b) => s + b.at_[0] * b.tnt, 0) / tnt,
    cz = blasts.reduce((s, b) => s + b.at_[1] * b.tnt, 0) / tnt,
    n = FAULD_SURGE.cells,
    size = FAULD_SURGE.size,
    shape = { columns: n, rows: n, width: size, depth: size, centre: [cx, cz] as [number, number] },
    ground = CRATER_GROUNDS[FAULD_STORE.ground],
    world = new World({ rate: { num: RATE, den: 1 }, gravity: [0, -9.81, 0] }),
    charge = new Explosions('fauldStore'),
    bed = new Bed(),
    current = new Current('fauldSurge', 'fauldStore');
  world.add(charge, {
    charges: [
      {
        position: [cx, height(cx, cz) - FAULD_STORE.depth, cz],
        time: Math.min(...blasts.map((b) => b.at)),
        mass: tnt,
        depth: FAULD_STORE.depth,
      },
    ],
    crater: ground,
  });
  world.add(bed, { ...shape, elevations: (x: number, z: number) => height(x, z) });
  world.add(current, { bed: shape, grains: [FAULD_SURGE.grain], surge: { ground } });
  const ground0 = Float64Array.from(bed.elevations());
  const keys = new Map<number, Uint8Array>([[0, world.takeSnapshot().bytes]]);
  let frame = 0;
  const goTo = (target: number) => {
    if (target < frame) {
      let key = 0;
      for (const k of keys.keys()) if (k <= target && k > key) key = k;
      world.restoreSnapshot(keys.get(key)!);
      frame = key;
    }
    while (frame < target) {
      const next = Math.min(target, (Math.floor(frame / KEY) + 1) * KEY);
      world.advance(next);
      frame = next;
      if (frame % KEY === 0 && !keys.has(frame)) keys.set(frame, world.takeSnapshot().bytes);
    }
  };
  const x0 = cx - size / 2,
    z0 = cz - size / 2,
    d = size / n,
    radius = FAULD_SURGE.grain.diameter / 2,
    cell = (v: number, o: number) => Math.min(n - 1, Math.max(0, Math.floor((v - o) / d)));
  return {
    world,
    charge,
    bed,
    current,
    shape,
    get time() {
      return frame / RATE;
    },
    seek(t: number) {
      if (!(t >= 0) || !Number.isFinite(t))
        throw new RangeError(`fauld surge seek ${t}: pass a film time of 0 s or more.`);
      goTo(Math.round(t * RATE));
    },
    sample(x, z, out) {
      const q = current.sample(cell(x, x0), cell(z, z0)),
        dust = q.fractions[0] ?? 0;
      out.depth = q.depth;
      out.dust = dust;
      out.velocity = [q.velocity[0], q.velocity[1]];
      // Geometric extinction: a grain of radius r blocks twice its cross-section, 1.5 a h / r over the column.
      out.opacity = (1.5 * q.depth * dust) / radius;
      return out;
    },
    deposit(x, z) {
      // The bed's vertices, (n + 1) a side: the nearest one's rise over the ground it started as.
      const i = Math.min(n, Math.max(0, Math.round((x - x0) / d))),
        j = Math.min(n, Math.max(0, Math.round((z - z0) / d))),
        v = j + (n + 1) * i;
      return bed.elevations()[v]! - ground0[v]!;
    },
  };
}

/**
 * The surge drawn as dust: a `DustCurrent` of @margoengine/vfx/dust-current over its grid, a puff for each visible patch
 * standing on `height(x, z)`. Draw it into the scene's smoke `Clouds` after each `surge.seek`.
 * @example
 * const dust = fauldSurgeDust(surge, world.height);
 * surge.seek(40);
 * dust.draw(smoke);
 */
export function fauldSurgeDust(surge: FauldSurgeFlow, height: (x: number, z: number) => number): DustCurrent {
  const at: FauldSurgeSample = { depth: 0, dust: 0, velocity: [0, 0], opacity: 0 };
  return new DustCurrent(
    {
      shape: surge.shape,
      sample(x, z, out) {
        surge.sample(x, z, at);
        out.depth = at.depth;
        out.opacity = at.opacity;
        return out;
      },
      ground: height,
    },
    // The surge's dust: grey-brown mudstone and gypsum.
    { stride: 2, color: [0.33, 0.3, 0.26] },
  );
}
