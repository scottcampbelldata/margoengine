// The burst Upper Hanbury reservoir above Ford's plaster works (Fauld, 27 November 1944) as physics on film time: the
// reservoir behind its bank (`DamBreach` of @margoengine/physics/breach, HYDRO-05), cut open by the blast at FAULD_MUD_AT,
// its outflow and the bank it tears away running down the slope to the works as mud (`GranularFlowSolver` of
// @margoengine/physics/granular-flow, EARTH-02, taking the breach's mud through an inflow and picking up the slope as it
// goes). It is one PhysicsWorld stepped at 60 Hz with snapshots every ten film seconds, so `seek` goes back as well as on and
// shows the same mud at a film second from any order. `surface` and `sediment` hand the mud to Water's renderer
// (`ShallowWaterSurface` of @margoengine/water/shallow-surface).
// History (channel-films Docs/fauld-reference-bible.md): about 450,000 m^3 of water and mud from the reservoir swept down
// onto the works. The bank's height, the breach's size and the mud's friction are model choices fitted to that account.
import type { DamBreach } from '@margoengine/physics/breach';
import type { GranularFlowSolver } from '@margoengine/physics/granular-flow';
import type { PhysicsWorld } from '@margoengine/physics/world';

/** The reservoir: what it held and how its bank stands. */
export const FAULD_RESERVOIR = Object.freeze({
  /** The water in it, m^3. */
  volume: 450_000,
  /** The bank's height over its toe, m. */
  bank: 8,
  /** The blast's cut through the bank at the mud's start: its bottom over the toe and its width, m. */
  cut: { bottom: 2, width: 25 },
  /** The breach it widens to, m, and over how long, s (a prescribed breach: the blast, not erosion, opened it). */
  breach: { width: 55, sideSlope: 1, time: 40 },
});

/** The mud as it runs: its density, its friction, the water in its pores and what it picks up from the slope. */
export const FAULD_MUD = Object.freeze({
  density: 1800,
  friction: 0.1,
  poreSupport: 0.7,
  turbulence: 500,
  /** McDougall and Hungr's growth rate per metre and the depth of loose soil it can take, m. */
  entrainment: { growth: 0.002, depth: 0.5 },
  /** The mud's sediment for Water's tint, kg/m^3 (42 percent solids by volume at 2,650 kg/m^3). */
  concentration: 0.42 * 2650,
});

const RATE = 60;
/** Frames between snapshots: ten film seconds. */
const KEY = 600;

/** A grid of the mud on the ground: its cells across, the corner it starts at and its size, m. */
export interface FauldMudGrid {
  readonly cells: number;
  readonly origin: readonly [number, number];
  readonly size: readonly [number, number];
}

/** What Water's renderer reads: the grid and a sample of the mud's depth, surface and velocity at a point. */
export interface FauldMudSurface {
  readonly shape: {
    readonly columns: number;
    readonly rows: number;
    readonly width: number;
    readonly depth: number;
    readonly centre: readonly [number, number];
  };
  sample(
    x: number,
    z: number,
    out: { depth: number; surface: number; velocity: [number, number] },
  ): { depth: number; surface: number; velocity: [number, number] };
}

/** The mud in the scene: its world, breach and flow, its film time and the renderer's views of it. */
export interface FauldMudFlow {
  readonly world: PhysicsWorld;
  readonly breach: DamBreach;
  readonly flow: GranularFlowSolver;
  /** Film seconds the mud stands at. */
  readonly time: number;
  /** Moves the mud to film second `t`, back to the snapshot before it and on, or on from where it is. */
  seek(t: number): void;
  readonly surface: FauldMudSurface;
  readonly sediment: {
    readonly concentrationSize: readonly [number, number];
    copyConcentrations(out: Float32Array): void;
  };
}

/**
 * Builds the reservoir and its mud on `grid` over the ground `height(x, z)`: the breach at `reservoir` [x, z] (its outlet
 * `outlet` [x, z] on the slope below and the way `toward` [x, z] the mud is sent off), cut at film second `at`.
 */
export async function fauldMud({
  height,
  grid,
  outlet,
  toward,
  at,
}: {
  readonly height: (x: number, z: number) => number;
  readonly grid: FauldMudGrid;
  readonly outlet: readonly [number, number];
  readonly toward: readonly [number, number];
  readonly at: number;
}): Promise<FauldMudFlow> {
  // The physics loads with the mud, so a scene without it pays nothing for it.
  const [{ DamBreach }, { GranularFlowSolver }, { PhysicsWorld }] = await Promise.all([
    import('@margoengine/physics/breach'),
    import('@margoengine/physics/granular-flow'),
    import('@margoengine/physics/world'),
  ]);
  const n = grid.cells,
    dx = grid.size[0] / n,
    dz = grid.size[1] / n,
    shape = {
      columns: n,
      rows: n,
      width: grid.size[0],
      depth: grid.size[1],
      centre: [grid.origin[0] + grid.size[0] / 2, grid.origin[1] + grid.size[1] / 2] as const,
    },
    bed = new Float64Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      bed[i + j * n] = height(grid.origin[0] + (i + 0.5) * dx, grid.origin[1] + (j + 0.5) * dz);
  const toe = height(outlet[0], outlet[1]),
    { volume, bank, cut, breach: grow } = FAULD_RESERVOIR,
    breach = new DamBreach('hanbury'),
    along = [toward[0] - outlet[0], toward[1] - outlet[1]],
    reach = Math.hypot(along[0]!, along[1]!) || 1,
    speed = 3;
  const flow = await GranularFlowSolver.load({
      id: 'fauldMud',
      inflows: [
        {
          field: breach.mudField,
          position: outlet,
          velocity: [(speed * along[0]!) / reach, (speed * along[1]!) / reach],
        },
      ],
    }),
    world = new PhysicsWorld({ rate: { num: RATE, den: 1 }, gravity: [0, -9.81, 0] });
  world.add(breach, {
    dam: { crest: toe + bank, base: toe, crestLength: 120, crestWidth: 4 },
    reservoir: { level: toe + bank - 0.3, storage: { volume, exponent: 2 } },
    failure: { mode: 'instant', start: at, bottom: toe + cut.bottom, width: cut.width },
    growth: { model: 'prescribed', width: grow.width, sideSlope: grow.sideSlope, time: grow.time, bottom: toe },
    mud: { share: 1 },
  });
  world.add(flow, {
    grid: shape,
    bed,
    density: FAULD_MUD.density,
    friction: FAULD_MUD.friction,
    poreSupport: FAULD_MUD.poreSupport,
    turbulence: FAULD_MUD.turbulence,
    entrainment: FAULD_MUD.entrainment,
  });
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
  const x0 = grid.origin[0],
    z0 = grid.origin[1];
  return {
    world,
    breach,
    flow,
    get time() {
      return frame / RATE;
    },
    seek(t: number) {
      if (!(t >= 0) || !Number.isFinite(t))
        throw new RangeError(`fauld mud seek ${t}: pass a film time of 0 s or more.`);
      goTo(Math.round(t * RATE));
    },
    surface: {
      shape,
      sample(x, z, out) {
        const i = Math.min(n - 1, Math.max(0, Math.floor((x - x0) / dx))),
          j = Math.min(n - 1, Math.max(0, Math.floor((z - z0) / dz))),
          cell = flow.sample(i, j);
        out.depth = cell.depth;
        out.surface = cell.surfaceElevation;
        out.velocity = cell.depth > 1e-6 ? [cell.discharge[0] / cell.depth, cell.discharge[1] / cell.depth] : [0, 0];
        return out;
      },
    },
    sediment: {
      concentrationSize: [n, n],
      copyConcentrations(out: Float32Array) {
        for (let j = 0; j < n; j++)
          for (let i = 0; i < n; i++) out[i + j * n] = flow.sample(i, j).depth > 1e-4 ? FAULD_MUD.concentration : 0;
      },
    },
  };
}
