// The Fauld explosion as physics on film time: the bomb store's releases (./fauld-blast.ts, FAULD_BLASTS) as buried charges
// of FIRE-05's `ExplosionSolver`, `FAULD_STORE.depth` down in the waterlogged Mercia Mudstone, each throwing its crater's rock
// at the point-source law's speeds in the rock's Kuz-Ram sizes, landing on a `TerrainBed` of the scene's ground; FIRE-04's
// `BlastSolver` for the air blast they send out (its `pressureAt` the film's sound and its cameras' shake); and FIRE-03's
// `PlumeSolver` for the thermal their heat lifts (the column). One PhysicsWorld at 30 Hz with snapshots every ten film
// seconds, so `seek` goes back as well as on and shows the same moment from any order.
// The rock: unweathered Mercia Mudstone, bulk density 2,480 kg/m^3 and Young's modulus 250 MPa (Chandler and Davis 1973,
// as Hobbs et al., BGS RR/01/02, 2002, Table 4.3, give them), its mudstones "blocky" (section 3), bedded flat; its joint
// spacing is not recorded, so the middle rating (a model choice).
import type { Vec3 } from '@margoengine/core';
import type { AirborneParticles } from '@margoengine/physics/airborne';
import type { TerrainBed } from '@margoengine/physics/earth';
import type { BlastSolver, ExplosionSolver, RockMass } from '@margoengine/physics/explosive';
import type { PlumeSolver } from '@margoengine/physics/plume';
import type { PhysicsWorld } from '@margoengine/physics/world';
import { FAULD_STORE } from './fauld-dig.js';

/** The store's rock for its ejecta's sizes: unweathered Mercia Mudstone (BGS RR/01/02, Table 4.3 and section 3). */
export const FAULD_ROCK: RockMass = Object.freeze({
  mass: 'blocky',
  jointSpacing: 'intermediate',
  jointOrientation: 'horizontal',
  density: 2480,
  modulus: 250e6,
});

/**
 * A film camera on its tripod, for the blast's shake: its mass, kg, the area of its face, m^2, its mount's natural
 * frequency, Hz, and damping ratio (a 10 kg cine camera on a fluid head, model choices).
 */
export const FAULD_CAMERA = Object.freeze({ mass: 10, area: 0.05, frequency: 8, damping: 0.05 });

/**
 * The microphone the film's sound is recorded with: the overpressure at its full scale, Pa (632 Pa, 150 dB SPL, a
 * high-SPL studio microphone's limit: a model choice); louder clips, as a real one does.
 */
export const FAULD_MICROPHONE = Object.freeze({ fullScale: 632 });

/** A recording for the film's audio (`@margoengine/cutscene`'s `MixSound`): mono samples from -1 to 1. */
export interface FauldSound {
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly length: number;
  getChannelData(channel: number): Float32Array;
}

/** Frames a film second, and between snapshots (ten film seconds). */
const RATE = 30;
const KEY = 300;
/** The ground the rock lands on: cells across and its size, m, centred on the store. */
const GROUND = { cells: 128, size: 3200 };
/** The column's sand's ground: the whole Fauld world, 6.4 km a side, 50 m cells. */
const FALL_GROUND = { cells: 128, size: 6400 };

/** A release of the store: its film second, its place [x, z] m from the crater and its TNT equivalent, kg. */
export interface FauldExplosionBlast {
  readonly at: number;
  readonly at_: readonly [number, number];
  readonly tnt: number;
}

/** A piece of thrown rock: where it is, m, its velocity, m/s, its mass, kg, its size, m, and whether it has landed. */
export interface FauldRock {
  position: [number, number, number];
  velocity: [number, number, number];
  mass: number;
  size: number;
  landed: boolean;
}

/**
 * The lofted ground's sand that falls back within the film: the median grading of the Mercia Mudstone (BGS RR/01/02,
 * Fig. 7.1, read off at 0.002 to 20 mm: 20, 30, 48, 64, 76, 87, 93, 97 and 100 % passing) from 0.06 mm (64 %) to fine gravel
 * at 4 mm (95.5 %), in four classes of equal mass, each its sieve sizes' geometric mean as a sphere of 0.9 of it (Malcolm
 * and Raupach 1991). The 64 % finer stays aloft for hours (the cloud's colour, `FAULD_LOAD.dust` of the crater's mass);
 * the share of the crater's lofted mass in each class follows from it: 1 / 0.64 of that share, times 0.315 / 4.
 */
export const FAULD_SAND = Object.freeze({
  diameters: Object.freeze([0.9 * 0.089e-3, 0.9 * 0.196e-3, 0.9 * 0.444e-3, 0.9 * 1.65e-3]),
  /** The lofted fines' share of the crater's mass (FAULD_LOAD.dust) and the sand classes' share of what is lofted. */
  fines: 0.01,
  share: 0.315 / 0.64 / 4,
  /** Sources a class enters by, round the fireball. */
  ring: 8,
});

/** What the column lays on the ground: kg/m^2 at each vertex of the bed, and the bed's grid. */
export interface FauldDustfall {
  readonly deposited: Float64Array;
  readonly shape: { columns: number; rows: number; width: number; depth: number; centre: readonly [number, number] };
  /** kg: on the ground, in the air, and gone past the bed's edge. */
  readonly ground: number;
  readonly airborne: number;
  readonly outflow: number;
}

/** The explosion in the scene: its world and solvers, its film time and what the film reads from it. */
export interface FauldExplosionFlow {
  readonly world: PhysicsWorld;
  readonly charges: ExplosionSolver;
  readonly bed: TerrainBed;
  readonly blast: BlastSolver;
  readonly plume: PlumeSolver;
  /** With `dust`, the column's sand (ATMO-06's particles); else null. */
  readonly sand: AirborneParticles | null;
  /** Film seconds the explosion stands at. */
  readonly time: number;
  /** Moves the explosion to film second `t`, back to the snapshot before it and on, or on from where it is. */
  seek(t: number): void;
  /** The thrown rock now: one row a piece, the pieces that have left. */
  rocks(): FauldRock[];
  /**
   * The rock's landings so far: each piece's first ground contact, its film second, where, m, and the kinetic energy it
   * came down with, J, and the dust puff's radius it throws up, m: the ejecta blanket (4 crater radii) of the crater
   * EARTH-06 digs for that energy in the fields' wet soil.
   */
  landings(): { time: number; position: Vec3; energy: number; puff: number }[];
  /** The column now: each release's thermal (its centre, radius and top, m). */
  column(): { centre: Vec3; radius: number; top: number; rising: boolean }[];
  /** The blast's overpressure at `point` now, Pa, every release summed (FIRE-04's `pressureAt`). */
  pressure(point: Vec3): number;
  /** The blast's overpressure at `point`, Pa, `rate` samples a second for `seconds` from film second `start`: sound. */
  sound(point: Vec3, start: number, seconds: number, rate?: number): Float32Array;
  /**
   * The blast as a microphone at `point` records it from film second `start` for `seconds`: a mono recording for the
   * film's audio track (a cutscene's `sounds`), the overpressure over the microphone's full scale (default
   * {@link FAULD_MICROPHONE}), clipped there.
   */
  recording(
    point: Vec3,
    start: number,
    seconds: number,
    options?: { sampleRate?: number; fullScale?: number },
  ): FauldSound;
  /**
   * A camera at `point`'s shake at film second `t`, m: the displacement of `camera` (default {@link FAULD_CAMERA}) on its
   * mount under the blast's pressure on its face, along the way the blast travels, as a damped oscillator.
   */
  shake(point: Vec3, t: number, camera?: typeof FAULD_CAMERA): [number, number, number];
  /** With `dust`, the column's sand laid on the ground so far (ATMO-06's deposit field); else null. */
  dustfall(): FauldDustfall | null;
}

/**
 * Builds the store's explosion over the ground `height(x, z)` from its releases `blasts`, flying `pieces` pieces of rock
 * in all (default 600, shared by TNT), in a wind `wind` (m/s, default still) for the column.
 * @example
 * const boom = await fauldExplosion({ height: (x) => 90 - 0.02 * x, blasts: FAULD_BLASTS });
 * boom.seek(60);
 * boom.column()[0].top; // the column's top a minute after the first release, m
 */
export async function fauldExplosion({
  height,
  blasts,
  pieces = 600,
  wind = [0, 0, 0],
  dust = false,
}: {
  readonly height: (x: number, z: number) => number;
  readonly blasts: readonly FauldExplosionBlast[];
  readonly pieces?: number;
  readonly wind?: Vec3;
  /**
   * Carry the crater's lofted sand ({@link FAULD_SAND}) up the column and down onto the bed: ATMO-06's particles in
   * the plume's wind, their deposit read by `dustfall()`. Default false (it is the slowest part: a 240 Hz solver).
   */
  readonly dust?: boolean;
}): Promise<FauldExplosionFlow> {
  if (!(blasts.length > 0 && blasts.every((b) => b.tnt > 0 && b.at >= 0)))
    throw new RangeError('fauld explosion: pass the blasts, each with TNT above 0 kg and a film second of 0 or more.');
  if (!(Number.isInteger(pieces) && pieces >= blasts.length && pieces <= 100000))
    throw new RangeError(`fauld explosion: pieces is a whole number from one a blast to 100,000; got ${pieces}.`);
  // The physics loads with the explosion, so a scene without it pays nothing for it.
  const [
    explosive,
    { CRATER_GROUNDS, craterSize },
    { TerrainBed: Bed, bedSurface },
    plumeEntry,
    worldEntry,
    physicsEntry,
    airborneEntry,
  ] = await Promise.all([
    import('@margoengine/physics/explosive'),
    import('@margoengine/physics/crater'),
    import('@margoengine/physics/earth'),
    import('@margoengine/physics/plume'),
    import('@margoengine/physics/world'),
    import('@margoengine/physics'),
    dust ? import('@margoengine/physics/airborne') : undefined,
  ]);
  const Plume = plumeEntry.PlumeSolver;
  await physicsEntry.Physics.load();
  const tnt = blasts.reduce((s, b) => s + b.tnt, 0),
    cx = blasts.reduce((s, b) => s + b.at_[0] * b.tnt, 0) / tnt,
    cz = blasts.reduce((s, b) => s + b.at_[1] * b.tnt, 0) / tnt,
    n = GROUND.cells,
    shape = { columns: n, rows: n, width: GROUND.size, depth: GROUND.size, centre: [cx, cz] as [number, number] },
    gravity: [number, number, number] = [0, -9.81, 0];
  const world = new worldEntry.PhysicsWorld({ rate: { num: RATE, den: 1 }, gravity }),
    physics = new physicsEntry.Physics(null, { gravity }),
    bed = new Bed(),
    sand = airborneEntry
      ? await airborneEntry.AirborneParticles.load({ id: 'fauldSand', emissions: true, deposit: true })
      : undefined,
    charges = await explosive.ExplosionSolver.load({
      id: 'fauldStore',
      terrain: shape,
      ...(sand ? { dust: sand.emissionField } : {}),
    }),
    blast = new explosive.BlastSolver(charges.explosionsField, 'fauldBlast'),
    plume = new Plume(charges.hotGasField, 'fauldColumn');
  world.add(bed, { ...shape, elevations: (x: number, z: number) => height(x, z) });
  world.add(new worldEntry.RigidSolver(), { physics });
  let given = 0;
  world.add(charges, {
    charges: blasts.map((b, i) => {
      const share = i === blasts.length - 1 ? pieces - given : Math.max(1, Math.round((pieces * b.tnt) / tnt));
      given += share;
      return {
        position: [b.at_[0], height(b.at_[0], b.at_[1]) - FAULD_STORE.depth, b.at_[1]] as Vec3,
        time: b.at,
        mass: b.tnt,
        depth: FAULD_STORE.depth,
        ejecta: { rock: 'limestone' as const, pieces: share, rockMass: FAULD_ROCK, density: FAULD_ROCK.density },
      };
    }),
    crater: CRATER_GROUNDS[FAULD_STORE.ground],
    landing: 'soil',
    // Each release's crater feeds every sand class its equal share of the lofted mass.
    ...(sand
      ? {
          dust: {
            sources: FAULD_SAND.diameters.length * FAULD_SAND.ring,
            links: blasts.flatMap((_, charge) =>
              Array.from({ length: FAULD_SAND.diameters.length * FAULD_SAND.ring }, (_, source) => ({
                charge,
                source,
              })),
            ),
            fraction: (FAULD_SAND.fines * FAULD_SAND.share) / FAULD_SAND.ring,
          },
        }
      : {}),
  });
  world.add(blast, { physics, groundHeight: null });
  world.add(plume, { air: { wind } });
  if (sand) {
    // The sand enters the fireball's centre and rides the thermal's air (FIRE-03's plumeWind) in the scene's wind; past
    // the bed's edge it leaves the world (outflow), so none piles on the border.
    // The sand drifts kilometres before it lands, so its ground is the whole Fauld world's (FALL_GROUND), sampled from the
    // same height, not the crater's bed.
    const releases = plumeEntry.hotGasReleases(charges.hotGas()),
      [first] = releases,
      half = FALL_GROUND.size / 2,
      m = FALL_GROUND.cells,
      fallShape = {
        columns: m,
        rows: m,
        width: FALL_GROUND.size,
        depth: FALL_GROUND.size,
        centre: [cx, cz] as [number, number],
      },
      elevations = new Float64Array((m + 1) * (m + 1));
    for (let c = 0; c <= m; c++)
      for (let r = 0; r <= m; r++)
        elevations[r + (m + 1) * c] = height(
          cx - half + (FALL_GROUND.size * c) / m,
          cz - half + (FALL_GROUND.size * r) / m,
        );
    world.add(sand, {
      capacity: 8192,
      wind: plumeEntry.plumeWind(releases, { wind }),
      terrain: bedSurface(fallShape, elevations),
      bounds: [
        [cx - half, -1e3, cz - half],
        [cx + half, 2e4, cz + half],
      ],
      // Each class enters round the fireball (FAULD_SAND.ring sources on a ring at 0.7 of its radius, at its centre's
      // height), not at one point.
      sources: FAULD_SAND.diameters.flatMap((diameter) =>
        Array.from({ length: FAULD_SAND.ring }, (_, k) => {
          const a = (2 * Math.PI * k) / FAULD_SAND.ring,
            r = 0.7 * first!.radius;
          return {
            kind: 'mineral-dust' as const,
            diameter,
            position: [
              first!.at[0] + r * Math.cos(a),
              first!.at[1] + first!.radius,
              first!.at[2] + r * Math.sin(a),
            ] as [number, number, number],
            rate: 0,
          };
        }),
      ),
      // The day's boundary-layer turbulence for the scene's wind over grass (Panofsky and Dutton 1984's neutral ratios
      // 2.4, 1.9 and 1.25 of u*, u* = 0.4 U / ln(10 m / 0.05 m); Hanna 1981's Lagrangian time at a kilometre, 200 s).
      turbulence: (() => {
        const u = (0.4 * Math.hypot(wind[0], wind[2])) / Math.log(10 / 0.05);
        return { rms: [2.4 * u, 1.25 * u, 1.9 * u] as [number, number, number], time: 200 };
      })(),
    });
  }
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
  const count = blasts.length;
  /** Each landing's puff radius, by its row (its energy is fixed once it lands). */
  const puffs = new Map<number, number>();
  const shake = (point: Vec3, t: number, camera = FAULD_CAMERA): [number, number, number] => {
    // The first wave's arrival and the way it travels at the camera, from the nearest release gone off.
    let first = Infinity,
      way: Vec3 = [1, 0, 0];
    for (const b of blasts) {
      const src: Vec3 = [b.at_[0], height(b.at_[0], b.at_[1]), b.at_[1]];
      const d: Vec3 = [point[0] - src[0], 0, point[2] - src[2]];
      const r = Math.hypot(d[0], point[1] - src[1], d[2]);
      const free = explosive.freeAirEquivalent(
        explosive.energyBudget(explosive.chargeEnergy(b.tnt), FAULD_STORE.depth),
      );
      const arrival = b.at + explosive.blastAt(free, Math.max(r, 1), {}, true).arrival;
      if (arrival < first) {
        first = arrival;
        const l = Math.hypot(d[0], d[2]) || 1;
        way = [d[0] / l, 0, d[2] / l];
      }
    }
    if (!(t > first)) return [0, 0, 0];
    // A damped oscillator x'' + 2 z w x' + w^2 x = p A / m, stepped at 0.5 ms through the waves (4 s after the first)
    // and then ringing down as it does freely.
    const w = 2 * Math.PI * camera.frequency,
      z = camera.damping,
      h = 5e-4,
      until = Math.min(t, first + 4);
    let x = 0,
      v = 0,
      s = first;
    while (s < until) {
      const step = Math.min(h, until - s);
      const f = (blast.pressureAt(point, s + step / 2) * camera.area) / camera.mass;
      v += step * (f - 2 * z * w * v - w * w * x);
      x += step * v;
      s += step;
    }
    if (t > until) {
      const tau = t - until,
        wd = w * Math.sqrt(1 - z * z),
        e = Math.exp(-z * w * tau);
      x = e * (x * Math.cos(wd * tau) + ((v + z * w * x) / wd) * Math.sin(wd * tau));
    }
    return [way[0] * x, 0, way[2] * x];
  };
  return {
    world,
    charges,
    bed,
    blast,
    plume,
    sand: sand ?? null,
    get time() {
      return frame / RATE;
    },
    seek(t: number) {
      if (!(t >= 0) || !Number.isFinite(t))
        throw new RangeError(`fauld explosion seek ${t}: pass a film time of 0 s or more.`);
      goTo(Math.round(t * RATE));
    },
    rocks() {
      const rows = charges.fragments(),
        out: FauldRock[] = [];
      for (let o = 0; o + 8 <= rows.length; o += 8) {
        const state = rows[o + 7]!;
        if (state === 0) continue;
        const mass = rows[o + 6]!;
        out.push({
          position: [rows[o]!, rows[o + 1]!, rows[o + 2]!],
          velocity: [rows[o + 3]!, rows[o + 4]!, rows[o + 5]!],
          mass,
          size: Math.cbrt((6 * mass) / (Math.PI * FAULD_ROCK.density)),
          landed: state === 2,
        });
      }
      return out;
    },
    landings() {
      const rows = charges.landings(),
        now = frame / RATE,
        out = [];
      for (let o = 0; o + 5 <= rows.length; o += 5) {
        const time = rows[o]!,
          energy = rows[o + 4]!;
        if (!(time >= 0 && time <= now)) continue;
        let puff = puffs.get(o);
        if (puff === undefined) {
          puff = energy > 0 ? 4 * craterSize(energy, 0, CRATER_GROUNDS.wetSoil).radius : 0;
          puffs.set(o, puff);
        }
        out.push({ time, position: [rows[o + 1]!, rows[o + 2]!, rows[o + 3]!] as Vec3, energy, puff });
      }
      return out;
    },
    column() {
      const out = [];
      for (let i = 0; i < count; i++) {
        const c = plume.thermal(i);
        out.push({ centre: c.centre, radius: c.radius, top: c.top, rising: c.rising });
      }
      return out;
    },
    pressure(point: Vec3) {
      return blast.pressureAt(point, frame / RATE);
    },
    sound(point: Vec3, start: number, seconds: number, rate = 48000) {
      return blast.pressureSeries(point, start, seconds, rate);
    },
    recording(point: Vec3, start: number, seconds: number, options = {}) {
      const sampleRate = options.sampleRate ?? 48000,
        full = options.fullScale ?? FAULD_MICROPHONE.fullScale;
      if (!(full > 0)) throw new RangeError(`fauld recording: the full scale must be above 0 Pa; got ${full}.`);
      const data = blast.pressureSeries(point, start, seconds, sampleRate);
      for (let i = 0; i < data.length; i++) data[i] = Math.max(-1, Math.min(1, data[i]! / full));
      return {
        sampleRate,
        numberOfChannels: 1,
        length: data.length,
        getChannelData: (channel: number) => {
          if (channel !== 0) throw new RangeError(`fauld recording: it is mono; ask for channel 0, not ${channel}.`);
          return data;
        },
      };
    },
    shake,
    dustfall() {
      if (!sand) return null;
      const budget = sand.budget;
      const half = FALL_GROUND.size / 2;
      return {
        deposited: sand.deposited(),
        shape: {
          columns: FALL_GROUND.cells,
          rows: FALL_GROUND.cells,
          width: 2 * half,
          depth: 2 * half,
          centre: [cx, cz],
        },
        ground: budget.deposited,
        airborne: budget.airborne + budget.waiting,
        outflow: budget.outflow,
      };
    },
  };
}
