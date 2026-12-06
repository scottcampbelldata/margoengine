// `@margoengine/physics/detonation`: a ground burst, buried or not, as one physics event on film time. Its charges are
// FIRE-05's `ExplosionSolver` (a crater per charge in the ground, its rock thrown at the point-source law's speeds in the
// rock's Kuz-Ram sizes onto a `TerrainBed` of the ground), FIRE-04's `BlastSolver` (the air blast: sound and a camera's
// shake) and FIRE-03's `PlumeSolver` (the column the heat lifts), with ATMO-06's particles for the crater's sand carried up
// the column and down onto the land. One `PhysicsWorld` with snapshots at a fixed spacing, so `seek` goes back as well as
// on and shows the same moment from any order. A film passes its numbers (the charges, the ground, the rock, the grains)
// and calls it; nothing here belongs to one film.
// Models, each in its own entry: the crater and ejecta (Housen and Holsapple 2011, Kuz-Ram), the blast (Kingery-Bulmash),
// the column (Morton, Taylor and Turner 1956), the boundary layer's turbulence for the sand (Panofsky and Dutton 1984's
// neutral ratios 2.4, 1.9 and 1.25 of u*, u* = 0.4 U / ln(10 m / 0.05 m), Hanna 1981's Lagrangian time at a kilometre,
// 200 s), a camera's shake as a damped oscillator under the blast on its face.
import type { Vec3 } from '@margoengine/core';
import type { AirborneParticles } from '../airborne/index.js';
import type { CraterGround } from '../crater/law.js';
import { CRATER_GROUNDS } from '../crater/law.js';
import type { TerrainBed } from '../earth/index.js';
import type { BlastSolver, ExplosionSolver, RockMass, RockType } from '../explosive/index.js';
import { invalidExplosive } from '../explosive/errors.js';
import type { PlumeSolver } from '../plume/index.js';
import type { PhysicsWorld } from '../world/index.js';

/** One charge: when it goes off, s of film time, where on the ground [x, z], m, and its TNT equivalent, kg. */
export interface DetonationCharge {
  readonly time: number;
  readonly at: readonly [number, number];
  readonly tnt: number;
}

/**
 * The crater's ground's grains the column carries: sphere-equivalent diameters, m, of classes of equal mass; the lofted
 * fines' share of each crater's mass; each class's share of what is lofted; and how many sources each class enters by,
 * on a ring round the fireball.
 */
export interface DetonationGrains {
  readonly diameters: readonly number[];
  readonly fines: number;
  readonly share: number;
  readonly ring: number;
}

/** A film camera on its mount, for the blast's shake: kg, its face's area, m^2, the mount's frequency, Hz, and damping. */
export interface DetonationCamera {
  readonly mass: number;
  readonly area: number;
  readonly frequency: number;
  readonly damping: number;
}

/** A 10 kg cine camera on a fluid head (a model choice): the default for `shake`. */
export const TRIPOD_CAMERA: DetonationCamera = Object.freeze({ mass: 10, area: 0.05, frequency: 8, damping: 0.05 });

/** A high-SPL studio microphone, 632 Pa (150 dB SPL) at full scale (a model choice): the default for `recording`. */
export const STUDIO_MICROPHONE = Object.freeze({ fullScale: 632 });

/** A square bed: cells across and its side, m, centred on the charges' TNT-weighted centre. */
export interface DetonationBed {
  readonly cells: number;
  readonly size: number;
}

export interface DetonationOptions {
  /** The ground's height at (x, z), m. */
  readonly height: (x: number, z: number) => number;
  /** The charges, at least one. */
  readonly charges: readonly DetonationCharge[];
  /** How deep each charge lies under the ground, m (default 0: a surface burst). */
  readonly depth?: number;
  /** The ground the craters are dug in (default `CRATER_GROUNDS.wetSoftRock`). */
  readonly ground?: CraterGround;
  /** The ground a thrown piece lands on, for its landing puff's crater (default `CRATER_GROUNDS.wetSoil`). */
  readonly landingGround?: CraterGround;
  /** The rock's throw law (default 'limestone'). */
  readonly rock?: RockType;
  /** The rock mass, for the thrown pieces' Kuz-Ram sizes (default FIRE-05's massive dolomite). */
  readonly rockMass?: RockMass;
  /** The thrown rock's density, kg/m^3 (default the rock mass's, else 2,600). */
  readonly rockDensity?: number;
  /** Pieces of rock thrown in all, shared by TNT (default 600, from one a charge to 100,000). */
  readonly pieces?: number;
  /** The wind the column and its sand drift in, m/s (default still). */
  readonly wind?: Vec3;
  /**
   * The crater's grains carried up the column and down onto the land (ATMO-06's particles in the column's wind, read by
   * `dustfall()`). Default none: it is the slowest part, a 240 Hz solver.
   */
  readonly dust?: DetonationGrains;
  /** The bed the rock lands on (default 128 cells, 3,200 m). */
  readonly bed?: DetonationBed;
  /** The bed the sand lands on, which it reaches kilometres off (default 128 cells, 6,400 m). */
  readonly fallBed?: DetonationBed;
  /** Frames a second of film time (default 30). */
  readonly rate?: number;
  /** Film seconds between snapshots `seek` goes back to (default 10). */
  readonly keyEvery?: number;
  /** The solvers' id prefix: its charges, blast, column and sand are `<name>Store`, `Blast`, `Column`, `Sand` (default 'detonation'). */
  readonly name?: string;
}

/** A piece of thrown rock: where it is, m, its velocity, m/s, its mass, kg, its size, m, and whether it has landed. */
export interface DetonationRock {
  position: [number, number, number];
  velocity: [number, number, number];
  mass: number;
  size: number;
  landed: boolean;
}

/** What the column lays on the land: kg/m^2 at each vertex of its bed, and the bed's grid. */
export interface DetonationDustfall {
  readonly deposited: Float64Array;
  readonly shape: { columns: number; rows: number; width: number; depth: number; centre: readonly [number, number] };
  /** kg: on the ground, in the air, and gone past the bed's edge. */
  readonly ground: number;
  readonly airborne: number;
  readonly outflow: number;
}

/** A recording for a film's audio (`@margoengine/cutscene`'s `MixSound`): mono samples from -1 to 1. */
export interface DetonationSound {
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly length: number;
  getChannelData(channel: number): Float32Array;
}

/** The detonation: its world and solvers, its film time and what a film reads from it. */
export interface Detonation {
  readonly world: PhysicsWorld;
  readonly charges: ExplosionSolver;
  readonly bed: TerrainBed;
  readonly blast: BlastSolver;
  readonly plume: PlumeSolver;
  /** With `dust`, the column's sand (ATMO-06's particles); else null. */
  readonly sand: AirborneParticles | null;
  /** Film seconds the detonation stands at. */
  readonly time: number;
  /** Moves to film second `t`: back to the snapshot before it and on, or on from where it is. */
  seek(t: number): void;
  /** The thrown rock now: one row a piece, the pieces that have left. */
  rocks(): DetonationRock[];
  /**
   * The rock's landings so far: each piece's first ground contact, its film second, where, m, and the kinetic energy it
   * came down with, J, and the dust puff's radius it throws up, m: the ejecta blanket (4 crater radii) of the crater
   * EARTH-06 digs for that energy in `landingGround`.
   */
  landings(): { time: number; position: Vec3; energy: number; puff: number }[];
  /** The column now: each charge's thermal (its centre, radius and top, m). */
  column(): { centre: Vec3; radius: number; top: number; rising: boolean }[];
  /** The blast's overpressure at `point` now, Pa, every charge summed (FIRE-04's `pressureAt`). */
  pressure(point: Vec3): number;
  /** The blast's overpressure at `point`, Pa, `rate` samples a second for `seconds` from film second `start`. */
  sound(point: Vec3, start: number, seconds: number, rate?: number): Float32Array;
  /**
   * The blast as a microphone at `point` records it from film second `start` for `seconds`: a mono recording, the
   * overpressure over the microphone's full scale (default {@link STUDIO_MICROPHONE}), clipped there.
   */
  recording(
    point: Vec3,
    start: number,
    seconds: number,
    options?: { sampleRate?: number; fullScale?: number },
  ): DetonationSound;
  /**
   * A camera at `point`'s shake at film second `t`, m: the displacement of `camera` (default {@link TRIPOD_CAMERA}) on its
   * mount under the blast's pressure on its face, along the way the blast travels, as a damped oscillator.
   */
  shake(point: Vec3, t: number, camera?: DetonationCamera): [number, number, number];
  /** With `dust`, the column's sand laid on the land so far (ATMO-06's deposit field); else null. */
  dustfall(): DetonationDustfall | null;
}

/**
 * A ground burst over `height(x, z)` from `charges`: craters, thrown rock, air blast, column and, with `dust`, the sand it
 * lays on the land, on film time.
 * @example
 * import { CRATER_GROUNDS, detonation } from '@margoengine/physics/detonation';
 *
 * const boom = await detonation({
 *   height: (x) => 90 - 0.02 * x,
 *   charges: [{ time: 1, at: [0, 0], tnt: 1e6 }],
 *   depth: 20,
 *   ground: CRATER_GROUNDS.wetSoftRock,
 *   pieces: 50,
 * });
 * boom.seek(20);
 * console.log(boom.column()[0].top > 100, boom.rocks().length > 0); // true true: the column rises, the rock flies
 */
export async function detonation(options: DetonationOptions): Promise<Detonation> {
  const {
    height,
    charges: list,
    depth = 0,
    ground = CRATER_GROUNDS.wetSoftRock,
    landingGround = CRATER_GROUNDS.wetSoil,
    rock = 'limestone',
    rockMass,
    pieces = 600,
    wind = [0, 0, 0],
    dust,
    bed: bedSize = { cells: 128, size: 3200 },
    fallBed = { cells: 128, size: 6400 },
    rate = 30,
    keyEvery = 10,
    name = 'detonation',
  } = options;
  const density = options.rockDensity ?? rockMass?.density ?? 2600;
  if (typeof height !== 'function') throw invalidExplosive('A detonation needs height(x, z), the ground it stands on.');
  if (!(list.length > 0 && list.every((b) => b.tnt > 0 && b.time >= 0)))
    throw invalidExplosive('A detonation needs its charges, each with TNT above 0 kg and a film second of 0 or more.');
  if (!(Number.isInteger(pieces) && pieces >= list.length && pieces <= 100000))
    throw invalidExplosive(`A detonation's pieces is a whole number from one a charge to 100,000; got ${pieces}.`);
  if (!(depth >= 0)) throw invalidExplosive(`A detonation's depth is 0 m or more; got ${depth}.`);
  if (!(Number.isInteger(rate) && rate > 0))
    throw invalidExplosive(`A detonation's rate is a whole number of frames a second; got ${rate}.`);
  if (!(Number.isInteger(keyEvery * rate) && keyEvery > 0))
    throw invalidExplosive(`A detonation's keyEvery is a whole number of frames, above 0; got ${keyEvery} s.`);
  if (!(density > 0)) throw invalidExplosive(`A detonation's rock density is above 0 kg/m^3; got ${density}.`);
  for (const [label, b] of [
    ['bed', bedSize],
    ['fallBed', fallBed],
  ] as const)
    if (!(Number.isInteger(b.cells) && b.cells >= 2 && b.size > 0))
      throw invalidExplosive(
        `A detonation's ${label} is 2 or more cells over a size above 0 m; got ${b.cells} over ${b.size}.`,
      );
  const KEY = keyEvery * rate;
  // The physics loads with the detonation, so a page that imports this entry pays for it only when it calls it; the sand's
  // particles load only with `dust`.
  const [
    { craterSize },
    { bedSurface, TerrainBed: Bed },
    { BlastSolver: Blast, blastAt, chargeEnergy, energyBudget, ExplosionSolver: Explosion, freeAirEquivalent },
    { Physics },
    { hotGasReleases, PlumeSolver: Plume, plumeWind },
    { PhysicsWorld: World, RigidSolver },
    airborneEntry,
  ] = await Promise.all([
    import('../crater/law.js'),
    import('../earth/index.js'),
    import('../explosive/index.js'),
    import('../physics.js'),
    import('../plume/index.js'),
    import('../world/index.js'),
    dust ? import('../airborne/index.js') : undefined,
  ]);
  await Physics.load();
  const tnt = list.reduce((s, b) => s + b.tnt, 0),
    cx = list.reduce((s, b) => s + b.at[0] * b.tnt, 0) / tnt,
    cz = list.reduce((s, b) => s + b.at[1] * b.tnt, 0) / tnt,
    n = bedSize.cells,
    shape = { columns: n, rows: n, width: bedSize.size, depth: bedSize.size, centre: [cx, cz] as [number, number] },
    gravity: [number, number, number] = [0, -9.81, 0];
  const world = new World({ rate: { num: rate, den: 1 }, gravity }),
    physics = new Physics(null, { gravity }),
    bed = new Bed(),
    sand = airborneEntry
      ? await airborneEntry.AirborneParticles.load({ id: `${name}Sand`, emissions: true, deposit: true })
      : undefined,
    charges = await Explosion.load({
      id: `${name}Store`,
      terrain: shape,
      ...(sand ? { dust: sand.emissionField } : {}),
    }),
    blast = new Blast(charges.explosionsField, `${name}Blast`),
    plume = new Plume(charges.hotGasField, `${name}Column`);
  world.add(bed, { ...shape, elevations: (x: number, z: number) => height(x, z) });
  world.add(new RigidSolver(), { physics });
  let given = 0;
  world.add(charges, {
    charges: list.map((b, i) => {
      const share = i === list.length - 1 ? pieces - given : Math.max(1, Math.round((pieces * b.tnt) / tnt));
      given += share;
      return {
        position: [b.at[0], height(b.at[0], b.at[1]) - depth, b.at[1]] as Vec3,
        time: b.time,
        mass: b.tnt,
        depth,
        ejecta: { rock, pieces: share, ...(rockMass ? { rockMass } : {}), density },
      };
    }),
    crater: ground,
    landing: 'soil',
    // Each charge's crater feeds every grain class its equal share of the lofted mass.
    ...(sand && dust
      ? {
          dust: {
            sources: dust.diameters.length * dust.ring,
            links: list.flatMap((_, charge) =>
              Array.from({ length: dust.diameters.length * dust.ring }, (_, source) => ({ charge, source })),
            ),
            fraction: (dust.fines * dust.share) / dust.ring,
          },
        }
      : {}),
  });
  world.add(blast, { physics, groundHeight: null });
  world.add(plume, { air: { wind } });
  const half = fallBed.size / 2;
  if (sand && dust) {
    // The sand enters round the fireball and rides the thermal's air (FIRE-03's plumeWind) in the wind; past the fall
    // bed's edge it leaves the world (outflow), so none piles on the border. It drifts kilometres before it lands, so its
    // ground is the fall bed, sampled from the same height, not the crater's bed.
    const releases = hotGasReleases(charges.hotGas()),
      [first] = releases,
      m = fallBed.cells,
      fallShape = {
        columns: m,
        rows: m,
        width: fallBed.size,
        depth: fallBed.size,
        centre: [cx, cz] as [number, number],
      },
      elevations = new Float64Array((m + 1) * (m + 1));
    for (let c = 0; c <= m; c++)
      for (let r = 0; r <= m; r++)
        elevations[r + (m + 1) * c] = height(cx - half + (fallBed.size * c) / m, cz - half + (fallBed.size * r) / m);
    world.add(sand, {
      capacity: 8192,
      wind: plumeWind(releases, { wind }),
      terrain: bedSurface(fallShape, elevations),
      bounds: [
        [cx - half, -1e3, cz - half],
        [cx + half, 2e4, cz + half],
      ],
      // Each class enters by `ring` sources on a ring at 0.7 of the fireball's radius, at its centre's height.
      sources: dust.diameters.flatMap((diameter) =>
        Array.from({ length: dust.ring }, (_, k) => {
          const a = (2 * Math.PI * k) / dust.ring,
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
            // A parcel a source each 1/20 s, so the whole feed (FIRE-05's, over sqrt(2 R / g) of each charge) is in the
            // air at once within the capacity: none waits at the source to leave late, in one lump.
            every: 0.05,
          };
        }),
      ),
      // The boundary layer's turbulence for the wind over grass.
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
  /** Each landing's puff radius, by its row (its energy is fixed once it lands). */
  const puffs = new Map<number, number>();
  const shake = (point: Vec3, t: number, camera: DetonationCamera = TRIPOD_CAMERA): [number, number, number] => {
    // The first wave's arrival and the way it travels at the camera, from the nearest charge gone off.
    let first = Infinity,
      way: Vec3 = [1, 0, 0];
    for (const b of list) {
      const src: Vec3 = [b.at[0], height(b.at[0], b.at[1]), b.at[1]];
      const d: Vec3 = [point[0] - src[0], 0, point[2] - src[2]];
      const r = Math.hypot(d[0], point[1] - src[1], d[2]);
      const free = freeAirEquivalent(energyBudget(chargeEnergy(b.tnt), depth));
      const arrival = b.time + blastAt(free, Math.max(r, 1), {}, true).arrival;
      if (arrival < first) {
        first = arrival;
        const l = Math.hypot(d[0], d[2]) || 1;
        way = [d[0] / l, 0, d[2] / l];
      }
    }
    if (!(t > first)) return [0, 0, 0];
    // x'' + 2 z w x' + w^2 x = p A / m, stepped at 0.5 ms through the waves (4 s after the first), then ringing down freely.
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
      return frame / rate;
    },
    seek(t: number) {
      if (!(t >= 0) || !Number.isFinite(t))
        throw invalidExplosive(`A detonation seeks a film time of 0 s or more; got ${t}.`);
      goTo(Math.round(t * rate));
    },
    rocks() {
      const rows = charges.fragments(),
        out: DetonationRock[] = [];
      for (let o = 0; o + 8 <= rows.length; o += 8) {
        const state = rows[o + 7]!;
        if (state === 0) continue;
        const mass = rows[o + 6]!;
        out.push({
          position: [rows[o]!, rows[o + 1]!, rows[o + 2]!],
          velocity: [rows[o + 3]!, rows[o + 4]!, rows[o + 5]!],
          mass,
          size: Math.cbrt((6 * mass) / (Math.PI * density)),
          landed: state === 2,
        });
      }
      return out;
    },
    landings() {
      const rows = charges.landings(),
        now = frame / rate,
        out = [];
      for (let o = 0; o + 5 <= rows.length; o += 5) {
        const time = rows[o]!,
          energy = rows[o + 4]!;
        if (!(time >= 0 && time <= now)) continue;
        let puff = puffs.get(o);
        if (puff === undefined) {
          puff = energy > 0 ? 4 * craterSize(energy, 0, landingGround).radius : 0;
          puffs.set(o, puff);
        }
        out.push({ time, position: [rows[o + 1]!, rows[o + 2]!, rows[o + 3]!] as Vec3, energy, puff });
      }
      return out;
    },
    column() {
      const out = [];
      for (let i = 0; i < list.length; i++) {
        const c = plume.thermal(i);
        out.push({ centre: c.centre, radius: c.radius, top: c.top, rising: c.rising });
      }
      return out;
    },
    pressure(point: Vec3) {
      return blast.pressureAt(point, frame / rate);
    },
    sound(point: Vec3, start: number, seconds: number, sampleRate = 48000) {
      return blast.pressureSeries(point, start, seconds, sampleRate);
    },
    recording(point: Vec3, start: number, seconds: number, recordOptions = {}) {
      const sampleRate = recordOptions.sampleRate ?? 48000,
        full = recordOptions.fullScale ?? STUDIO_MICROPHONE.fullScale;
      if (!(full > 0)) throw invalidExplosive(`A recording's full scale is above 0 Pa; got ${full}.`);
      const data = blast.pressureSeries(point, start, seconds, sampleRate);
      for (let i = 0; i < data.length; i++) data[i] = Math.max(-1, Math.min(1, data[i]! / full));
      return {
        sampleRate,
        numberOfChannels: 1,
        length: data.length,
        getChannelData: (channel: number) => {
          if (channel !== 0)
            throw invalidExplosive(`A detonation's recording is mono; ask for channel 0, not ${channel}.`);
          return data;
        },
      };
    },
    shake,
    dustfall() {
      if (!sand) return null;
      const budget = sand.budget;
      return {
        deposited: sand.deposited(),
        shape: { columns: fallBed.cells, rows: fallBed.cells, width: 2 * half, depth: 2 * half, centre: [cx, cz] },
        ground: budget.deposited,
        airborne: budget.airborne + budget.waiting,
        outflow: budget.outflow,
      };
    },
  };
}

export { CRATER_GROUNDS };
export type { CraterGround, RockMass, RockType };
