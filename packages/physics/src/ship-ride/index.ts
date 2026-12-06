// @margoengine/physics/ship-ride: a ship of a model, ridden on a sea by the physics. The hull is read off the model (its
// offsets, displacement mesh, mass and inertia), floated by HullSolver (SEA-08) and driven under way by ShipSolver's MMG
// model (SEA-09) on the same SpectralSea the Water draws, and the motion is baked on the film's frame rate so a still at
// time t is that frame of the ride, bit for bit. Sources: J. N. Newman, Marine Hydrodynamics, MIT Press, 1977
// (https://library.oapen.org/handle/20.500.12657/26039), section 6.16 (hydrostatics) and 6.18-6.19 (motions in waves,
// the long-wave limit); O. M. Faltinsen, Sea Loads on Ships and Offshore Structures, Cambridge University Press, 1990
// (https://assets.cambridge.org/97805214/58702/description/9780521458702_description.htm), chapter 3 (linear motions,
// natural periods, roll); H. Yasukawa and Y. Yoshimura, J. Mar. Sci. Technol. 20, 37-52, 2015 (the MMG model ShipSolver
// runs); ITTC Recommended Procedure 7.5-02-07-02.1, Sea Keeping Experiments (what a seakeeping run reports: RAOs).
import type { SeaSurface, SeaSurfaceSample } from '@margoengine/math/fields';
import type { Physics } from '../physics.js';
import type { HatchCoverOptions, HatchCoverState } from '../structure/hatch-cover.js';
import { RideCoverSolver } from './covers.js';
import { ATMOSPHERE, AIR_DENSITY } from '../seakeeping/flooding.js';
import type { PhysicsBody } from '../body.js';
import { PhysicsWorld } from '../world/world.js';
import { RigidSolver } from '../world/solvers/rigid.js';
import { HullSolver } from '../seakeeping/solver.js';
import type { Hull, HullDeckSurface, HullParams } from '../seakeeping/hull-params.js';
import type { Deck } from '../seakeeping/deck.js';
import { KVLCC2_L7, type ManoeuvringModel } from '../ship/mmg.js';
import { ShipSolver } from '../ship/solver.js';
import type { ShipTrack } from '../ship/autopilot.js';
import { readHull, type HullOffsets, type HullReadOptions, type RideModel, type Vec3 } from './offsets.js';
import {
  POSE_WORDS,
  bakeKey,
  bakeKeyText,
  bakedPose,
  decodePoseBake,
  encodePoseBake,
  poseBake,
  type BakeRate,
  type BakedPose,
  type PoseBakeData,
} from './bake-format.js';

import { pieceGirder, rideGirder, type RideGirder, type RideGirderRun, type RideGirderState } from './girder.js';
import { breakPart, massProperties, principalAxes, scaledItems, type PartShape } from './split.js';
import { splitHull, type HullSplitLedger } from '../seakeeping/split.js';
import type { HullFloodedCompartment } from '../seakeeping/hull-params.js';
import { bodyGravity, floodLevel } from '../hull-girder/loads.js';
import {
  hullTops,
  meshTops,
  rideFloodWith,
  type RideBoundFlood,
  type RideCompartment,
  type RideCondition,
  type RideDamage,
  type RideFlood,
  type RideOpening,
  type RidePiece,
} from './flood.js';

export * from './offsets.js';
export * from './bake-format.js';
// rideFloodWith is the ride's own (its 'bound' girder openings and covers); the rest is public.
export {
  hullTops,
  meshTops,
  rideFlood,
  type RideCompartment,
  type RideCompartmentState,
  type RideCondition,
  type RideDamage,
  type RideFlood,
  type RideOpening,
  type RidePiece,
} from './flood.js';
export * from './girder.js';
export { RideCoverSolver } from './covers.js';
export * from './ship-spec.js';
export { massProperties, principalAxes, type MassModel, type MassProperties, type PointMass } from './split.js';

type Quat = [number, number, number, number];

/** The sea the ships ride: a SpectralSea (the one a Water draws as `sea`), or anything with its waves and surface. */
export type RideSea = SeaSurface & {
  readonly waveCount: number;
  readonly stillDepth?: number;
  waveComponents(t: number, out: Float32Array): number;
  /**
   * Everything else that shapes the sea's surface, velocity and pressure past its linear waves (order, choppiness, look,
   * depth, gravity ...), for a bake's key: a sea without it cannot be keyed, and {@link rideBakeKey} refuses it.
   * `SpectralSea` gives it.
   */
  keyParts?(): readonly (number | string | ArrayLike<number>)[];
};

/**
 * The revision of what a ride computes from its inputs: this module's set-up and stepping, and the HullSolver, ShipSolver
 * and rigid-solver numbers a ride runs on. It is part of every ride bake's key, so a bake made by an engine that rode
 * differently is never read as this one's. Bump it in the commit that changes what a ride gives (the pinned ride in
 * `tests/ship-ride.test.js` fails until it is bumped and pinned again); never for a change a ride cannot see.
 */
export const RIDE_SOLVER_VERSION = 1;

/** One ship: its model, how the hull sits in it, its loading and where and how fast it goes. */
export interface RideShipOptions extends HullReadOptions {
  /** The model the hull is read from: triangle lists, or a loaded glTF model (`loadGLTF`). */
  readonly model: RideModel;
  /**
   * Heading, degrees, held by the autopilot: 0 toward +Z, 90 toward +X. In the sky's right-handed frame
   * (`@margoengine/sky/astro`: east +X, north -Z) 0 is south and 90 east, so a true compass heading h is 180 - h; passing
   * h itself mirrors the course and puts her starboard side where her port side should be.
   */
  readonly heading?: number;
  /** Speed through the water, m/s, held by the propeller's revolutions (default the schedule's speed at the start). */
  readonly speed?: number;
  /**
   * A route to follow (default none: the heading is held): a `ShipTrack` of waypoints, or a sea lane
   * (`@margoengine/physics/schedule` `seaLane`), whose waypoints the autopilot follows by line-of-sight steering
   * (`steerTrack`). Without a `heading` she starts on the first leg's heading.
   */
  readonly route?: ShipTrack | { track(): ShipTrack };
  /**
   * A schedule of speeds (default none: `speed` is held): each step the engine-room telegraph is set to its speed at that
   * film time, so she gathers way, slows and stops as the schedule says, as fast as her own propeller and hull allow.
   * A `@margoengine/physics/schedule` `Schedule` is one; `key()` keys the ride's bake.
   */
  readonly schedule?: RideSchedule;
  /** Midship's start on the water, world [x, z], m. */
  readonly position: readonly [number, number];
  /** Metacentric height GM, m (default 0.05 x beam). */
  readonly metacentricHeight?: number;
  /**
   * Radii of gyration, m: roll about the hull's axis, pitch and yaw (default 0.38 x beam, 0.25 x length, 0.25 x length; the
   * 0.25 L is ShipSolver's own yaw default). Set them from the loading manual when it gives them.
   */
  readonly gyration?: { readonly roll?: number; readonly pitch?: number; readonly yaw?: number };
  /**
   * The MMG model under way (default KVLCC2's derivatives, Yasukawa and Yoshimura 2015, on this hull's length, beam,
   * draught, displacement and centre, its propeller and rudder scaled with them).
   */
  readonly manoeuvring?: ManoeuvringModel;
  /**
   * The list from flooding, degrees with the starboard side down, at film time t (default none): it moves the centre of
   * mass across by GM tan(list), so the hull settles at that heel in still water and rolls about it in waves.
   */
  readonly list?: number | ((t: number) => number);
  /** More of the hull solver's per-hull settings (bilge keels, panels ...); compartments and openings go below. */
  readonly hull?: Partial<Omit<Hull, 'row' | 'mesh'>>;
  /**
   * Her watertight spaces, in the model's frame (default none). With them she floods through the hull solver's own
   * progressive flooding: the water's weight lists, trims and sinks her, and {@link ShipRide.condition} reads it.
   */
  readonly compartments?: readonly RideCompartment[];
  /** Her openings between compartments and to the outside, in the model's frame; one bound to `damage` opens on it. */
  readonly openings?: readonly RideOpening[];
  /**
   * Her hull girder (default none): her midship section and weight. Her weight, the sea's pressure and her floodwater
   * load it every step, and {@link ShipRide.condition}'s `girder` reads where it is most used and where it broke.
   */
  readonly girder?: RideGirder;
  /**
   * Steel hatch covers over her openings (default none; `AssetDamage.hatchCovers(materials)` gives them): each keeps its
   * opening shut until the cover's own steel gives way (`HatchCoverSolver`) under the water on it, then the hold floods.
   */
  readonly hatchCovers?: readonly RideHatchCover[];
}

/** A steel hatch cover of a ridden ship, closing one of her openings. */
export interface RideHatchCover {
  /**
   * The opening it closes: its name in her `openings`, or the opening itself (a `DamageHatchCover`'s), which she takes
   * into her openings when they do not hold one of its name.
   */
  readonly opening: string | RideOpening;
  /** The cover and its coaming (`HatchCoverOptions`): span, width, plate, stiffeners, steel, edges and clamps. */
  readonly cover: HatchCoverOptions;
  /** Its underside's middle, in the model's frame, m. */
  readonly centre: Vec3;
  /** Its name (default the opening's). */
  readonly name?: string;
}

/**
 * Her openings with those her hatch covers bring: a cover that gives its opening whole (`from` and `to`, as
 * `AssetDamage.hatchCovers` does) adds it when she does not list it; `AssetDamage.ship(materials)` lists both already.
 */
function coveredOpenings(ship: RideShipOptions): RideShipOptions['openings'] {
  const own = ship.openings ?? [],
    named = new Set(own.map((o) => o?.name)),
    added = (Array.isArray(ship.hatchCovers) ? ship.hatchCovers : []).flatMap((c) => {
      const o = c?.opening;
      return o && typeof o === 'object' && 'from' in o && 'to' in o && o.name && !named.has(o.name) ? [o as RideOpening] : [];
    });
  return added.length ? [...own, ...added] : ship.openings;
}

/** A hatch cover's state now: the pressure on it and how its steel stands. */
export interface RideCoverState extends HatchCoverState {
  readonly name: string;
  /** The net pressure on its top, Pa: the water over it less the hold's water and air under it (negative lifts it). */
  readonly pressure: number;
}

/** What a ShipRide reads of a schedule: the speed it orders at a film time and a key of what makes it. */
export interface RideSchedule {
  speed(time: number): number;
  key(): string;
  /** The damage it fires by `time` (a `Schedule`'s `damage`): each opens the openings bound to its `what`. */
  damage?(time: number): readonly RideDamage[];
}

/** Settings of a {@link ShipRide}. */
export interface ShipRideOptions {
  /** A `Physics` (after `await Physics.load()`) made with `fixedTimestep: 1 / 60`; the ride adds its bodies. */
  readonly physics: Physics;
  readonly sea: RideSea;
  readonly ships: readonly RideShipOptions[];
  /** Film time of the ride's start, s (default 0): the ships start at their `position` at rest on the sea then. */
  readonly start?: number;
  /** The sea's time less film time, s (default 0): a Water drawn with `setTime(T + offset)` has this offset. */
  readonly seaOffset?: number;
  /** More hull solver settings (default slamming, green water and drift on, as the solver has them). */
  readonly hullSolver?: Partial<Omit<HullParams, 'hulls' | 'sea'>>;
}

/** A ship's hull as `@margoengine/water/ships` reads one (a Floater's shape): ShipSplash and ShipWakes take it. */
export interface RideHullShape {
  readonly length: number;
  readonly beam: number;
  readonly draft: number;
  readonly entrance: number;
}

/**
 * A ship's pose at a time, in the terms a `Floater` gives (`@margoengine/water/ships` `ShipSplash` and `WakeShip.follow`
 * read it): waterline amidships, compass heading, pitch and roll, the bow over the water, and its world matrix.
 */
export interface RideHull {
  readonly hull: RideHullShape;
  /** Waterline amidships, world m. */
  readonly position: Vec3;
  /** Compass heading, degrees. */
  readonly heading: number;
  /** Bow-up pitch and starboard-down roll, radians. */
  readonly pitch: number;
  readonly roll: number;
  /** The stem's height over the water there (negative when buried) and its vertical speed against the water, m/s. */
  readonly bow: { readonly clearance: number; readonly relativeVelocity: number };
  /** Rotation of the body frame (x bow, y up, z starboard) as [x, y, z, w]. */
  readonly rotation: Quat;
}

/** Extra words a ship ride bakes past the pose, in order. */
export const RIDE_EXTRA = ['bowClearance', 'bowRelativeVelocity'] as const;
const RIDE_WORDS = POSE_WORDS + RIDE_EXTRA.length;

const rideError = (message: string): RangeError => new RangeError(message);
const DEG = Math.PI / 180;

/** Rotates v by unit quaternion q. */
function rotate(q: Quat, v: readonly number[]): Vec3 {
  const [x, y, z, w] = q,
    [a, b, c] = v as [number, number, number];
  const tx = 2 * (y * c - z * b),
    ty = 2 * (z * a - x * c),
    tz = 2 * (x * b - y * a);
  return [a + w * tx + (y * tz - z * ty), b + w * ty + (z * tx - x * tz), c + w * tz + (x * ty - y * tx)];
}
const qmul = (p: Quat, r: Quat): Quat => [
  p[3] * r[0] + p[0] * r[3] + p[1] * r[2] - p[2] * r[1],
  p[3] * r[1] - p[0] * r[2] + p[1] * r[3] + p[2] * r[0],
  p[3] * r[2] + p[0] * r[1] - p[1] * r[0] + p[2] * r[3],
  p[3] * r[3] - p[0] * r[0] - p[1] * r[1] - p[2] * r[2],
];
/** The volume of a closed, outward-wound triangle mesh (signed tetrahedra from the origin). */
function meshVolume(v: ArrayLike<number>, ix: ArrayLike<number>): number {
  let sum = 0;
  for (let k = 0; k < ix.length; k += 3) {
    const a = ix[k]! * 3,
      b = ix[k + 1]! * 3,
      c = ix[k + 2]! * 3;
    sum +=
      v[a]! * (v[b + 1]! * v[c + 2]! - v[b + 2]! * v[c + 1]!) -
      v[a + 1]! * (v[b]! * v[c + 2]! - v[b + 2]! * v[c]!) +
      v[a + 2]! * (v[b]! * v[c + 1]! - v[b + 1]! * v[c]!);
  }
  return sum / 6;
}
/** The quaternion of a rotation matrix given by rows (Shepperd's method). */
/** The track of a ship's `route` (a ShipTrack, or anything with `track()` such as a sea lane), or null. */
function rideTrack(route: RideShipOptions['route']): ShipTrack | null {
  if (route === undefined) return null;
  const track = typeof (route as { track?: unknown }).track === 'function' ? (route as { track(): ShipTrack }).track() : (route as ShipTrack);
  const w = track?.waypoints;
  if (!Array.isArray(w) || w.length < 2 || !w.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)))
    throw rideError('A ship route is a ShipTrack {waypoints: [[x, z], ...]} of two or more finite waypoints, or a sea lane.');
  return track;
}

/** The compass heading, degrees (0 toward +Z, 90 toward +X), of a track's first leg. */
function firstLegHeading(track: ShipTrack): number {
  const [a, b] = track.waypoints as readonly (readonly [number, number])[];
  return (Math.atan2(b![0] - a![0], b![1] - a![1]) * 180) / Math.PI;
}

function quatOfRows(r: readonly (readonly number[])[]): Quat {
  const m = (i: number, j: number) => r[i]![j]!;
  const trace = m(0, 0) + m(1, 1) + m(2, 2);
  if (trace > 0) {
    const t = Math.sqrt(trace + 1) * 2;
    return [(m(2, 1) - m(1, 2)) / t, (m(0, 2) - m(2, 0)) / t, (m(1, 0) - m(0, 1)) / t, t / 4];
  }
  if (m(0, 0) > m(1, 1) && m(0, 0) > m(2, 2)) {
    const t = Math.sqrt(1 + m(0, 0) - m(1, 1) - m(2, 2)) * 2;
    return [t / 4, (m(0, 1) + m(1, 0)) / t, (m(0, 2) + m(2, 0)) / t, (m(2, 1) - m(1, 2)) / t];
  }
  if (m(1, 1) > m(2, 2)) {
    const t = Math.sqrt(1 + m(1, 1) - m(0, 0) - m(2, 2)) * 2;
    return [(m(0, 1) + m(1, 0)) / t, t / 4, (m(1, 2) + m(2, 1)) / t, (m(0, 2) - m(2, 0)) / t];
  }
  const t = Math.sqrt(1 + m(2, 2) - m(0, 0) - m(1, 1)) * 2;
  return [(m(0, 2) + m(2, 0)) / t, (m(1, 2) + m(2, 1)) / t, t / 4, (m(1, 0) - m(0, 1)) / t];
}

/**
 * The rotation that turns the body frame from +X to a heading in degrees (0 toward +Z, 90 toward +X; in the sky's frame
 * 0 is south and 90 east, so a true compass heading h is 180 - h).
 */
export function headingRotation(heading: number): Quat {
  const half = ((heading - 90) * DEG) / 2;
  return [0, Math.sin(half), 0, Math.cos(half)];
}

/**
 * `sea` with its clock moved by `offset` seconds: every query at time t answers the sea's at t + offset. The hull solver
 * reads it at the world's time, which starts at 0 when the ride starts.
 */
export function shiftedSea(sea: RideSea, offset: number): RideSea {
  if (!Number.isFinite(offset)) throw rideError('A sea offset is a finite number of seconds.');
  if (offset === 0) return sea;
  const water = sea.water;
  return {
    get cell() {
      return sea.cell;
    },
    get density() {
      return sea.density;
    },
    get waveCount() {
      return sea.waveCount;
    },
    get stillDepth() {
      return sea.stillDepth;
    },
    water: water && {
      medium: water.medium,
      cell: water.cell,
      sample: (x, y, z, t, out) => water.sample(x, y, z, t + offset, out),
    },
    sample: (x: number, z: number, t: number, out?: SeaSurfaceSample) => sea.sample(x, z, t + offset, out),
    elevation: (x: number, z: number, t: number) => sea.elevation(x, z, t + offset),
    pressure: (x: number, y: number, z: number, t: number) => sea.pressure(x, y, z, t + offset),
    waveComponents: (t: number, out: Float32Array) => sea.waveComponents(t + offset, out),
  };
}

/**
 * An MMG model for a hull of these particulars: KVLCC2's non-dimensional derivatives and interaction constants
 * (Yasukawa and Yoshimura 2015) on its own length, beam, draught, displacement and centre of gravity, the propeller's
 * diameter scaled with the draught and the rudder's area with length x draught. A hull far from KVLCC2's form (block
 * 0.81) should pass its own model.
 */
export function manoeuvringFor(particulars: {
  length: number;
  beam: number;
  draught: number;
  volume: number;
  centre: number;
}): ManoeuvringModel {
  const M = KVLCC2_L7,
    { length, beam, draught, volume, centre } = particulars;
  for (const [k, v] of Object.entries(particulars))
    if (!(Number.isFinite(v) && (k === 'centre' || v > 0)))
      throw rideError(`A ship's ${k} must be a finite number above 0.`);
  const area = (length * draught) / (M.length * M.draught);
  return {
    ...M,
    length,
    beam,
    draught,
    volume,
    centre,
    gyration: 0.25 * length,
    propeller: { ...M.propeller, diameter: (M.propeller.diameter * draught) / M.draught },
    rudder: { ...M.rudder, area: M.rudder.area * area, span: (M.rudder.span * draught) / M.draught },
  };
}

/** One ship as the ride holds it. */
interface Riding {
  readonly options: RideShipOptions;
  /** Her starting heading, degrees, and speed, m/s (given, or from the route's first leg and the schedule). */
  readonly heading: number;
  readonly speed: number;
  /** The track her autopilot follows, or null to hold her heading. */
  readonly track: ShipTrack | null;
  readonly offsets: HullOffsets;
  readonly body: PhysicsBody;
  readonly mass: number;
  readonly centre: Vec3;
  readonly gm: number;
  /** The model's frame to the body's. */
  readonly modelTurn: Quat;
  list: number;
  readonly shape: RideHullShape;
  /** Her flooding set-up in the hull solver's terms, or null for none. */
  readonly flood: RideBoundFlood | null;
  /** Her hull girder as the ride runs it, or null. */
  readonly girder: RideGirderRun | null;
  /** Her hull mesh's deck-edge vertices and all its vertices, body frame. */
  readonly tops: { readonly edge: Float64Array; readonly all: Float64Array };
  /** Her parts: the whole until her girder breaks, then her pieces, the first the one on her own body (her stern). */
  parts: RidePart[];
  /** Every break of her girders so far, and her girder's state at the first (her `condition`'s girder once broken). */
  readonly breaks: RideGirderState['broken'][number][];
  first: RideGirderState | null;
  /** Each split: when, where, and the ledger of what it handed over. */
  readonly splits: RideSplit[];
  /** Her hatch covers' rows in the ride's cover solver. */
  readonly covers: readonly number[];
}

/** A hatch cover as the ride holds it: its ship, name, centre in her body frame, and the last two pressures on it. */
interface RideCover {
  readonly ship: number;
  readonly name: string;
  readonly centre: Vec3;
  readonly cover: HatchCoverOptions;
  /** The pressure at the cover solver's last two times (it compares them to wake a cover at rest). */
  last: { t: number; p: number };
  prev: { t: number; p: number };
}

/** One part of a ridden ship as the ride holds it: its shape and spaces, its body, its girder and its tops. */
interface RidePart extends PartShape {
  readonly body: PhysicsBody;
  readonly girder: RideGirderRun | null;
  readonly tops: { readonly edge: Float64Array; readonly all: Float64Array };
}

/** A ship's split at a break of her girder: film time, where along her (body frame, m), and what it handed over. */
export interface RideSplit {
  readonly time: number;
  readonly x: number;
  /** Mass, water, air, cargo, momentum and angular momentum before (the whole) and after (the pieces). */
  readonly ledger: HullSplitLedger;
}

/** Hull settings a piece keeps: the rest (panel tables, slamming tables, deck structures, wake geometry, bilge keels) belong to the whole's mesh. */
const PIECE_HULL_KEYS = ['course', 'surgeAddedMass', 'shortWaveResistance'] as const;

/**
 * Ships of models ridden on a sea by the physics: a `PhysicsWorld` of the rigid solver, `HullSolver` and `ShipSolver`
 * at 60 Hz, coupled ship, hull, rigid. Build it with {@link ShipRide.create}, step it with {@link ShipRide.advance}, and
 * {@link bakeRide} records it on a film's frame rate.
 */
export class ShipRide {
  readonly world: PhysicsWorld;
  private hullSolver: HullSolver;
  private girders = 0;
  /** The ride's steel hatch covers, on their own ship-frame rig, and their solver (null when no ship has one). */
  private readonly coverList: RideCover[] = [];
  private readonly coverSolver: RideCoverSolver | null = null;
  readonly ships: ShipSolver;
  readonly sea: RideSea;
  /** The sea as the solvers read it (its clock on the ride's). */
  readonly solverSea: RideSea;
  readonly start: number;
  readonly seaOffset: number;
  private readonly riding: Riding[];
  private readonly physics: Physics;
  private readonly hullSolverOptions: ShipRideOptions['hullSolver'];
  private steps = 0;

  /** The hull solver that floats and floods every hull of the ride (made again when a ship breaks into pieces). */
  get hulls(): HullSolver {
    return this.hullSolver;
  }

  private constructor(options: ShipRideOptions) {
    const { physics, sea, ships } = options;
    if (!physics || typeof physics.addBody !== 'function')
      throw rideError('A ShipRide needs a Physics made after Physics.load().');
    if (!sea || typeof sea.elevation !== 'function' || typeof sea.waveComponents !== 'function')
      throw rideError('A ShipRide needs a sea with waves, such as the SpectralSea a Water draws.');
    if (!Array.isArray(ships) || !ships.length) throw rideError('A ShipRide needs at least one ship.');
    this.sea = sea;
    this.physics = physics;
    this.hullSolverOptions = options.hullSolver;
    this.start = options.start ?? 0;
    this.seaOffset = options.seaOffset ?? 0;
    if (!Number.isFinite(this.start) || !Number.isFinite(this.seaOffset))
      throw rideError('A ride start and sea offset are finite seconds.');
    this.solverSea = shiftedSea(sea, this.start + this.seaOffset);
    const rho = sea.density;
    this.riding = ships.map((ship) => {
      const track = rideTrack(ship.route);
      if (ship.schedule !== undefined && !(typeof ship.schedule.speed === 'function' && typeof ship.schedule.key === 'function'))
        throw rideError('A ship schedule gives speed(t) and key(), as a Schedule from @margoengine/physics/schedule does.');
      const heading = ship.heading ?? (track ? firstLegHeading(track) : NaN),
        speed = ship.speed ?? (ship.schedule ? ship.schedule.speed(this.start) : NaN);
      if (!(Number.isFinite(heading) && Number.isFinite(speed) && speed >= 0))
        throw rideError('A ship needs a finite heading in degrees (or a route) and a speed of 0 m/s or more (or a schedule).');
      const offsets = readHull(ship.model, ship),
        hs0 = offsets.hydrostatics,
        gm0 = ship.metacentricHeight ?? 0.05 * offsets.beam,
        girder = ship.girder
          ? rideGirder(ships.indexOf(ship), ship.girder, offsets, rho * hs0.volume, hs0.buoyancy[1] + hs0.metacentricRadius - gm0)
          : null,
        flood = rideFloodWith(
          ships.indexOf(ship),
          offsets,
          ship.compartments,
          coveredOpenings(ship),
          (ship.schedule?.damage?.(Infinity) ?? []).map((d: RideDamage) => ({ what: d.what, time: d.time })),
          this.start,
          girder ? 'bound' : null,
          this.coverRows(ships.indexOf(ship), ship),
        ),
        hs = offsets.hydrostatics,
        L = offsets.length,
        B = offsets.beam,
        gm = ship.metacentricHeight ?? 0.05 * B;
      if (!(gm > 0 && Number.isFinite(gm)))
        throw rideError('A metacentric height is a finite number of metres above 0.');
      const mass = rho * hs.volume,
        k = ship.gyration ?? {},
        kr = k.roll ?? 0.38 * B,
        kp = k.pitch ?? 0.25 * L,
        ky = k.yaw ?? 0.25 * L;
      if (girder && (k.pitch !== undefined || k.yaw !== undefined))
        throw rideError(
          `Ship ${ships.indexOf(ship)}: with a girder her pitch and yaw inertia come from her weight items (so her pieces make her up when she breaks); give gyration.roll alone.`,
        );
      // With a girder her mass lies as her weight items say (her centre of gravity and inertia theirs); without one, the
      // centre of gravity is over the centre of buoyancy, at KG = KB + BM - GM, and the inertia her radii of gyration.
      const model = girder ? { items: scaledItems(girder.weight, mass), points: [], roll: kr } : null,
        props = model ? massProperties(model) : null,
        axes = props ? principalAxes(props.tensor) : null,
        centre: Vec3 = props ? [...props.centre] : [hs.buoyancy[0], hs.buoyancy[1] + hs.metacentricRadius - gm, 0];
      // A ship with a list at the start starts heeled to it, so the ride opens where she lies.
      const list0 = typeof ship.list === 'function' ? ship.list(this.start) : (ship.list ?? 0),
        heel = (list0 * DEG) / 2,
        turn = qmul(headingRotation(heading), [Math.sin(heel), 0, 0, Math.cos(heel)]),
        fwd = rotate(turn, [1, 0, 0]);
      const body = physics.addBody(null, {
        position: [ship.position[0], 0, ship.position[1]],
        rotation: turn,
        linearVelocity: [fwd[0] * speed, 0, fwd[2] * speed],
        colliders: [],
      });
      if (axes) body.setMassProperties({ mass, centerOfMass: centre, inertia: axes.moments, inertiaFrame: axes.frame });
      else body.setMassProperties({ mass, centerOfMass: centre, inertia: [mass * kr * kr, mass * ky * ky, mass * kp * kp] });
      const { forward, up, starboard } = offsets.axes,
        tops = hullTops(offsets),
        mv = offsets.mesh.vertices;
      let lo = Infinity,
        hi = -Infinity;
      for (let n = 0; n < mv.length; n += 3) (lo = Math.min(lo, mv[n]!)), (hi = Math.max(hi, mv[n]!));
      const whole: RidePart = {
        from: lo,
        to: hi,
        mesh: offsets.mesh,
        compartments: flood?.compartments ?? [],
        origin: (flood?.compartments ?? []).map((_, n) => n),
        openings: flood?.openings ?? [],
        bound: flood?.bound ?? [],
        mass: model ?? { items: [], points: [], roll: kr },
        body,
        girder,
        tops,
      };
      return {
        options: ship,
        heading,
        speed,
        track,
        offsets,
        body,
        mass,
        centre,
        gm,
        modelTurn: quatOfRows([forward, up, starboard]),
        list: 0,
        shape: { length: L, beam: B, draft: offsets.draft, entrance: 30 },
        flood,
        tops,
        girder,
        parts: [whole],
        breaks: [],
        first: null,
        splits: [],
        covers: this.coverList.flatMap((c, n) => (c.ship === ships.indexOf(ship) ? [n] : [])),
      };
    });
    this.world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
    if (this.coverList.length) {
      // The covers on a rig in the ships' own frame, loaded each step by the water on and under them read from the ride
      // (`coverPressure`). Their rows are the hull solver's girder seams, so the opening a cover closes (`girderJoint`,
      // its row) opens when it gives way.
      this.coverSolver = new RideCoverSolver(
        'ride-hatch-covers',
        physics.gravity,
        this.coverList.map((c, n) => ({
          cover: c.cover,
          // Far apart on the rig, so no two covers touch.
          centre: [1000 * n, 0, 0] as Vec3,
          pressure: (_x: number, _z: number, t: number) => this.coverPressure(n, t),
        })),
      );
      this.world.add(this.coverSolver, {});
    }
    this.hullSolver = new HullSolver('hull', undefined, undefined, this.coverSolver?.field);
    this.ships = new ShipSolver();
    this.world
      .add(new RigidSolver(), { physics })
      .add(this.ships, {
        ships: this.riding.map((r) => ({
          row: r.body.row,
          model:
            r.options.manoeuvring ??
            manoeuvringFor({
              length: r.shape.length,
              beam: r.shape.beam,
              draught: r.shape.draft,
              volume: r.offsets.hydrostatics.volume,
              centre: r.centre[0],
            }),
        })),
        density: rho,
      })
      .add(this.hullSolver, { ...options.hullSolver, hulls: this.hullEntries(new Map()), sea: this.solverSea })
      .couple(['ship', 'hull', 'rigid'], 'staggered');
    for (const r of this.riding) for (const part of r.parts) this.addGirder(part);
    this.riding.forEach((r, i) => {
      const control = this.ships.control(i);
      // A ship stopped has her engine stopped and her rudder amidships; under way the autopilot holds her heading.
      control.revolutions = r.speed > 0 ? this.ships.revolutionsFor(i, r.speed) : 0;
      control.heading = r.speed > 0 && !r.track ? (90 - r.heading) * DEG : null;
      // On a route her autopilot follows its waypoints (steerTrack); with a schedule the telegraph takes its speeds.
      control.track = r.track;
      if (r.options.schedule) control.speed = r.options.schedule.speed(this.start);
    });
    this.applyList(this.start);
  }

  /** A ride of `options.ships` on `options.sea`, its world built and the hulls read from their models. */
  static async create(options: ShipRideOptions): Promise<ShipRide> {
    return new ShipRide(options);
  }

  /** How many ships ride. */
  get count(): number {
    return this.riding.length;
  }
  /** Ride time, s since the start, on the 60 Hz step grid. */
  get time(): number {
    return this.steps / 60;
  }
  /** Film time of the ride's last step. */
  get filmTime(): number {
    return this.start + this.time;
  }
  /** The hull read from ship `i`'s model: offsets, mesh and hydrostatics. */
  hull(i: number): HullOffsets {
    return this.ship(i).offsets;
  }
  /** Ship `i`'s rigid body. */
  body(i: number): PhysicsBody {
    return this.ship(i).body;
  }
  /** Ship `i`'s mass, kg, centre of gravity (body frame) and GM, m. */
  loading(i: number): { mass: number; centre: Vec3; metacentricHeight: number } {
    const r = this.ship(i);
    return { mass: r.mass, centre: [...r.centre], metacentricHeight: r.gm };
  }
  /**
   * Ship `i`'s pieces once her girder has broken (empty while she is whole): each piece's body, and its x range along her
   * (body frame, m). A piece's body keeps her body frame, so `modelPose(i, body.position, body.rotation)` places her model
   * for it, drawn cut to that range. The first piece is on her own body (`body(i)`), her stern.
   */
  pieces(i: number): readonly { readonly body: PhysicsBody; readonly from: number; readonly to: number }[] {
    const r = this.ship(i);
    return r.parts.length > 1 ? r.parts.map((p) => ({ body: p.body, from: p.from, to: p.to })) : [];
  }

  /** Ship `i`'s splits so far: each break's film time, x along her and the ledger of what it handed over. */
  splits(i: number): readonly RideSplit[] {
    return [...this.ship(i).splits];
  }

  /** Every hull of the ride as the hull solver takes it, each part's spaces carrying `contents` where given. */
  private hullEntries(contents: Map<RidePart, readonly HullFloodedCompartment[]>): Hull[] {
    return this.riding.flatMap((r, i) => {
      if (r.flood && (r.options.hull?.compartments || r.options.hull?.openings))
        throw rideError(`Ship ${i} gives compartments both as hull settings and as her own: give them once, in the model's frame.`);
      const whole = r.parts.length === 1 && !r.splits.length,
        settings: Partial<Hull> = whole
          ? { course: {}, ...r.options.hull }
          : Object.fromEntries(
              [['course', {}] as const, ...PIECE_HULL_KEYS.map((k) => [k, r.options.hull?.[k]] as const)].filter(([, v]) => v !== undefined),
            );
      return r.parts.map((part): Hull => {
        const now = contents.get(part),
          spaces = now
            ? part.compartments.map((c, k) => ({
                ...c,
                water: now[k]!.waterVolume,
                air: now[k]!.airMass,
                ...(c.cargo ? { cargo: { ...c.cargo, mass: now[k]!.cargoMass } } : {}),
              }))
            : part.compartments;
        return {
          ...settings,
          ...(r.flood || part.compartments.length ? { compartments: spaces, openings: part.openings } : {}),
          row: part.body.row,
          mesh: part.mesh,
        };
      });
    });
  }

  /** Adds a part's girder to the world, loaded by its body, the sea and its own spaces' water. */
  private addGirder(part: RidePart): void {
    if (!part.girder) return;
    this.world.add(
      part.girder.solver,
      part.girder.params({
        body: part.body,
        sea: this.solverSea,
        density: this.sea.density,
        flood: () =>
          part.compartments.length
            ? { spaces: part.compartments, water: (this.hullSolver.floodedCompartments(part.body.row) ?? []).map((c) => c.waterVolume) }
            : null,
      }),
    );
  }

  /**
   * Breaks every part whose girder broke in the last step into two pieces at the break (`breakPart`, `splitHull`): the
   * stern piece keeps the part's body (so a ship's stern keeps her propeller and rudder), the other gets a new one, each
   * piece its own girder on its own stations, and the hull solver is made again with every hull's contents carried over.
   */
  private splitBroken(): void {
    const broken: { r: Riding; part: RidePart }[] = [];
    for (const r of this.riding) for (const part of r.parts) if (part.girder?.solver.breaks().length) broken.push({ r, part });
    if (!broken.length) return;
    // Every hull's contents now, before the hull solver is made again.
    const contents = new Map<RidePart, readonly HullFloodedCompartment[]>();
    for (const r of this.riding)
      for (const part of r.parts)
        if (part.compartments.length) contents.set(part, this.hullSolver.floodedCompartments(part.body.row) ?? []);
    for (const { r, part } of broken) {
      const run = part.girder!,
        at = run.solver.breaks()[0]!,
        state = run.state(this.start),
        body = part.body;
      r.first ??= state;
      r.breaks.push(state.broken[0]!);
      this.world.remove(run.solver.id);
      const nearest = (x: number) => {
          let best = 0;
          run.edges.forEach((e, k) => {
            if (Math.abs(e - x) < Math.abs(run.edges[best]! - x)) best = k;
          });
          return best;
        },
        g = bodyGravity(body.rotation),
        gn = Math.hypot(...g),
        up: Vec3 = [-g[0] / gn, -g[1] / gn, -g[2] / gn],
        held = contents.get(part) ?? [];
      const cut = breakPart(
        part,
        body.row,
        at.x,
        body.centerOfMass,
        up,
        held,
        (k) => part.bound[k]! && nearest(part.openings[k]!.centre[0]) === at.edge,
        (k) => part.bound[k]!,
      );
      // A break at an end of the part leaves nothing to cut away: the part stays whole, its girder no longer checked,
      // and the openings bound nearest the break open.
      const index = r.parts.indexOf(part);
      if (!cut) {
        const opening = part.openings.map((o, k) => part.bound[k]! && nearest(o.centre[0]) === at.edge);
        r.parts[index] = {
          ...part,
          girder: null,
          openings: part.openings.map((o, k) => {
            if (!opening[k]) return o;
            const { opens: _opens, ...open } = o;
            return open;
          }),
          bound: part.bound.map((b, k) => b && !opening[k]),
        };
        if (held.length) contents.set(r.parts[index]!, held);
        continue;
      }
      const split = splitHull(cut.hull as Hull, body, cut.contents, cut.pieces);
      const bodies = split.pieces.map((p, s) => {
        const b = s === 0 ? body : this.physics.addBody(null, { position: p.position, rotation: p.rotation, colliders: [] });
        b.setMassProperties({ mass: p.mass, centerOfMass: p.centerOfMass, inertia: p.principalInertia, inertiaFrame: p.inertiaFrame });
        b.setLinearVelocity(p.linearVelocity);
        b.setAngularVelocity(p.angularVelocity);
        return b;
      });
      const pieces = cut.shapes.map((shape, s): RidePart => {
        const edges = s === 0 ? run.edges.slice(0, at.edge + 1) : run.edges.slice(at.edge),
          offset = run.offset + (s === 0 ? 0 : at.edge),
          hull = split.pieces[s]!.hull;
        return {
          ...shape,
          // The spaces as the split handed them over, carrying their water, air and cargo.
          compartments: hull.compartments ?? [],
          body: bodies[s]!,
          girder:
            edges.length >= 3
              ? pieceGirder(`ride-girder-${this.riding.indexOf(r)}-${++this.girders}`, run.capacity, edges, shape.mesh, shape.mass.items, run.balance, offset)
              : null,
          tops: meshTops(shape.mesh),
        };
      });
      r.parts.splice(index, 1, ...pieces);
      contents.delete(part);
      for (const piece of pieces) this.addGirder(piece);
      r.splits.push({ time: this.filmTime, x: at.x, ledger: split.ledger });
    }
    // The hull solver again, every hull carrying what it holds; a girder seam only for a ship still whole.
    this.world.remove('hull');
    this.hullSolver = new HullSolver('hull', undefined, undefined, this.coverSolver?.field);
    this.world
      .add(this.hullSolver, { ...this.hullSolverOptions, hulls: this.hullEntries(contents), sea: this.solverSea })
      .couple(['ship', 'hull', 'rigid'], 'staggered');
  }

  /** Ship `index`'s hatch covers, each given its row in the ride's cover solver: her opening names to rows. */
  private coverRows(index: number, ship: RideShipOptions): Map<string, number> {
    const rows = new Map<string, number>();
    if (ship.hatchCovers === undefined) return rows;
    if (!Array.isArray(ship.hatchCovers)) throw rideError(`Ship ${index}'s hatchCovers are a list of { opening, cover, centre }.`);
    const offsets = readHull(ship.model, ship),
      { forward: f, up: u, starboard: sb } = offsets.axes,
      o = offsets.origin;
    for (const c of ship.hatchCovers) {
      const name = typeof c?.opening === 'string' ? c.opening : c?.opening?.name;
      if (typeof name !== 'string' || !name) throw rideError(`Ship ${index}: a hatch cover names the opening it closes.`);
      if (rows.has(name)) throw rideError(`Ship ${index}: two hatch covers close "${name}"; give it one.`);
      if (!c.cover || !(Array.isArray(c.centre) && c.centre.length === 3 && c.centre.every(Number.isFinite)))
        throw rideError(`Ship ${index} hatch cover over "${name}": give its cover and its centre, [x, y, z] in the model's frame.`);
      const d = [c.centre[0] - o[0], c.centre[1] - o[1], c.centre[2] - o[2]],
        centre: Vec3 = [
          d[0] * f[0] + d[1] * f[1] + d[2] * f[2],
          d[0] * u[0] + d[1] * u[1] + d[2] * u[2],
          d[0] * sb[0] + d[1] * sb[1] + d[2] * sb[2],
        ];
      rows.set(name, this.coverList.length);
      this.coverList.push({
        ship: index,
        name: c.name ?? name,
        centre,
        cover: c.cover,
        last: { t: -Infinity, p: 0 },
        prev: { t: -Infinity, p: 0 },
      });
    }
    return rows;
  }

  /**
   * The net pressure on cover `n`'s top at the cover solver's time `t`: the water over it (the deck's green water in the
   * cell under its middle, or the sea's head once her deck is under, the larger) less what is under it (the hold's air
   * over the atmosphere, by Boyle's law as the flooding has it, and the hold's water over its underside), read from the
   * ride's state once a step. Uniform over the cover. The solver also asks the step before's, to wake a cover at rest.
   */
  private coverPressure(n: number, t: number): number {
    const c = this.coverList[n]!;
    if (Math.abs(t - c.last.t) < 1e-9) return c.last.p;
    if (t < c.last.t) return Math.abs(t - c.prev.t) < 1e-9 ? c.prev.p : c.last.p;
    c.prev = c.last;
    c.last = { t, p: this.coverLoad(n) };
    return c.last.p;
  }

  /** Cover `n`'s net pressure now, from the part of her that holds its opening. */
  private coverLoad(n: number): number {
    const c = this.coverList[n]!,
      r = this.riding[c.ship]!;
    let part: RidePart | undefined, k = -1;
    for (const p of r.parts) {
      k = p.openings.findIndex((o) => o.girderJoint === n);
      if (k >= 0) {
        part = p;
        break;
      }
    }
    if (!part) return 0;
    const rho = this.sea.density,
      gravity = Math.hypot(...this.physics.gravity),
      body = part.body,
      q = body.rotation,
      w = rotate(q, c.centre),
      at: Vec3 = [body.position[0] + w[0], body.position[1] + w[1], body.position[2] + w[2]],
      sea = rho * gravity * Math.max(0, this.solverSea.elevation(at[0], at[2], this.time) - at[1]);
    let deck = 0;
    const grid = this.hullSolver.deckSurface(body.row);
    if (grid) {
      const i = Math.floor((c.centre[0] - grid.x0) / grid.dx),
        j = Math.floor((c.centre[2] - grid.z0) / grid.dz);
      if (i >= 0 && j >= 0 && i < grid.nx && j < grid.nz) deck = rho * gravity * Math.max(0, grid.depth[j * grid.nx + i]!);
    }
    // Under it: the hold the opening leads from.
    const opening = part.openings[k]!,
      space = part.compartments[opening.from]!,
      held = this.hullSolver.floodedCompartments(body.row)?.[opening.from];
    let under = 0;
    if (held) {
      const g = bodyGravity(q),
        gn = Math.hypot(...g),
        up: Vec3 = [-g[0] / gn, -g[1] / gn, -g[2] / gn],
        permeability = space.permeability ?? 0.95,
        level = floodLevel(space.mesh, up, held.waterVolume, permeability),
        height = up[0] * c.centre[0] + up[1] * c.centre[1] + up[2] * c.centre[2],
        air = permeability * meshVolume(space.mesh.vertices, space.mesh.indices) - held.waterVolume;
      under = rho * gravity * Math.max(0, level - height);
      if (air > 1e-9) under += (held.airMass / air) * (ATMOSPHERE / AIR_DENSITY) - ATMOSPHERE;
    }
    return Math.max(sea, deck) - under;
  }

  /** Ship `i`'s hatch covers now: each one's state in the cover solver and the net pressure on it. */
  private coverStates(r: Riding): RideCoverState[] {
    return r.covers.map((n) => ({ name: this.coverList[n]!.name, ...this.coverSolver!.read(n), pressure: this.coverList[n]!.last.p }));
  }

  private ship(i: number): Riding {
    const r = this.riding[i];
    if (!r) throw rideError(`Ship ${i} is not in this ride; it has ${this.riding.length}.`);
    return r;
  }
  private applyList(t: number): void {
    for (const r of this.riding) {
      // Once she has broken, her pieces carry their own centres.
      if (r.splits.length) continue;
      const given = r.options.list,
        list = typeof given === 'function' ? given(t) : (given ?? 0);
      if (!Number.isFinite(list) || Math.abs(list) >= 60) throw rideError('A list is finite degrees under 60.');
      if (list === r.list) continue;
      r.list = list;
      r.body.setMassProperties({ centerOfMass: [r.centre[0], r.centre[1], r.gm * Math.tan(list * DEG)] });
    }
  }

  private applySchedules(t: number): void {
    this.riding.forEach((r, i) => {
      const schedule = r.options.schedule;
      if (!schedule) return;
      const speed = schedule.speed(t);
      if (!Number.isFinite(speed)) throw rideError(`Ship ${i}'s schedule gave a speed that is not finite at ${t} s.`);
      this.ships.control(i).speed = speed;
    });
  }

  /** Steps the ride to film time `t` (s), on its 60 Hz grid: the last step at or before t. Never goes back. */
  advance(t: number): this {
    if (!Number.isFinite(t)) throw rideError('A ride advances to a finite film time.');
    const target = Math.floor((t - this.start) * 60 + 1e-9);
    while (this.steps < target) {
      this.applyList(this.start + this.steps / 60);
      this.applySchedules(this.start + this.steps / 60);
      this.steps++;
      this.world.advance(this.steps);
      for (const r of this.riding)
        for (const p of r.parts) p.girder?.track(p.body.rotation, p.body.linearVelocity, p.body.angularVelocity, 1 / 60);
      this.splitBroken();
    }
    return this;
  }

  /**
   * Ship `i`'s condition now, from the one physics state (the hull solver's accepted flood contents and her body): list
   * (starboard down) and trim (bow down), degrees; `freeboard`, the lowest deck edge's height over the sea, m (under 0
   * once it is under, where a wall-sided hull's righting arm falls away); `reserve`, her hull's highest point over the sea,
   * m (under 0 once she is wholly under: `sunk`); and each compartment's water, air, cargo and fill. Read between steps.
   */
  condition(i: number): RideCondition {
    const r = this.ship(i),
      t = this.time;
    // List, trim, lowest deck edge and highest point over the sea of a body and its tops.
    const read = (b: PhysicsBody, tops: Riding['tops']) => {
      const q = b.rotation,
        p = b.position,
        f = rotate(q, [1, 0, 0]),
        s = rotate(q, [0, 0, 1]),
        u = rotate(q, [0, 1, 0]);
      const over = (v: Float64Array, pick: (h: number, m: number) => number, start: number) => {
        let m = start;
        for (let k = 0; k < v.length; k += 3) {
          const w = rotate(q, [v[k]!, v[k + 1]!, v[k + 2]!]),
            x = p[0] + w[0],
            z = p[2] + w[2];
          m = pick(p[1] + w[1] - this.solverSea.elevation(x, z, t), m);
        }
        return m;
      };
      return {
        list: Math.atan2(-s[1], u[1]) / DEG,
        trim: -Math.asin(Math.max(-1, Math.min(1, f[1]))) / DEG,
        freeboard: over(tops.edge, Math.min, Infinity),
        reserve: over(tops.all, Math.max, -Infinity),
      };
    };
    const free = (shape: { permeability?: number; mesh: { vertices: ArrayLike<number>; indices: ArrayLike<number> } }) =>
      (shape.permeability ?? 0.95) * meshVolume(shape.mesh.vertices, shape.mesh.indices);
    if (r.parts.length === 1 && !r.splits.length) {
      const b = r.body,
        flooded = r.flood ? this.hullSolver.floodedCompartments(b.row) : undefined;
      const compartments = r.flood
        ? r.flood.names.map((name, k) => {
            const c = flooded?.[k],
              shape = r.flood!.compartments[k]!,
              space = free(shape),
              water = c?.waterVolume ?? shape.water ?? 0;
            return { name, water, air: c?.airMass ?? NaN, cargo: c?.cargoMass ?? shape.cargo?.mass ?? 0, fill: space > 0 ? water / space : 0 };
          })
        : [];
      const now = read(b, r.tops);
      return {
        ...now,
        sunk: now.reserve < 0,
        compartments,
        girder: r.first ? { ...r.first, broken: [...r.breaks] } : r.girder ? r.girder.state(this.start) : null,
        pieces: [],
        covers: this.coverStates(r),
      };
    }
    // Broken: each piece from its own body, her own fields from all of them.
    const names = r.flood?.names ?? [],
      sums = names.map((name) => ({ name, water: 0, air: 0, cargo: 0 }));
    const pieces = r.parts.map((part): RidePiece => {
      const held = part.compartments.length ? (this.hullSolver.floodedCompartments(part.body.row) ?? []) : [],
        compartments = part.compartments.map((shape, k) => {
          const c = held[k],
            name = names[part.origin[k]!]!,
            water = c?.waterVolume ?? shape.water ?? 0,
            air = c?.airMass ?? NaN,
            cargo = c?.cargoMass ?? shape.cargo?.mass ?? 0,
            space = free(shape),
            sum = sums[part.origin[k]!]!;
          sum.water += water;
          sum.air += air;
          sum.cargo += cargo;
          return { name, water, air, cargo, fill: space > 0 ? water / space : 0 };
        }),
        now = read(part.body, part.tops),
        p = part.body.position,
        q = part.body.rotation;
      let girder: RidePiece['girder'] = null;
      if (part.girder) {
        const { broken: _broken, ...most } = part.girder.state(this.start);
        girder = most;
      }
      return {
        from: part.from,
        to: part.to,
        position: [p[0], p[1], p[2]],
        rotation: [q[0], q[1], q[2], q[3]],
        mass: part.body.mass,
        ...now,
        sunk: now.reserve < 0,
        compartments,
        girder,
      };
    });
    const reserve = Math.max(...pieces.map((p) => p.reserve));
    return {
      list: pieces[0]!.list,
      trim: pieces[0]!.trim,
      freeboard: Math.min(...pieces.map((p) => p.freeboard)),
      reserve,
      sunk: reserve < 0,
      compartments: sums.map((c, k) => {
        const space = free(r.flood!.compartments[k]!);
        return { ...c, fill: space > 0 ? c.water / space : 0 };
      }),
      girder: r.first ? { ...r.first, broken: [...r.breaks] } : null,
      pieces,
      covers: this.coverStates(r),
    };
  }

  /** Ship `i` as it is now, in the terms a Floater gives. */
  pose(i: number): RideHull {
    const r = this.ship(i),
      b = r.body;
    return this.describe(r, b.position, b.rotation, this.bow(r));
  }

  private bow(r: Riding): [number, number] {
    const b = r.body,
      q = b.rotation,
      p = b.position,
      d = rotate(q, [r.shape.length / 2, 0, 0]),
      at: Vec3 = [p[0] + d[0], p[1] + d[1], p[2] + d[2]],
      t = this.time,
      sample = this.solverSea.sample(at[0], at[2], t);
    return [at[1] - sample.height, b.velocityAtPoint(at)[1] - sample.velocity[1]];
  }

  private describe(r: Riding, p: readonly number[], q: Quat, bow: readonly number[]): RideHull {
    const f = rotate(q, [1, 0, 0]),
      s = rotate(q, [0, 0, 1]),
      u = rotate(q, [0, 1, 0]);
    return {
      hull: r.shape,
      position: [p[0]!, p[1]!, p[2]!],
      heading: Math.atan2(f[0], f[2]) / DEG,
      pitch: Math.asin(Math.max(-1, Math.min(1, f[1]))),
      roll: Math.atan2(-s[1], u[1]),
      bow: { clearance: bow[0]!, relativeVelocity: bow[1]! },
      rotation: [q[0], q[1], q[2], q[3]],
    };
  }

  /** The words a bake keeps of ship `i` now: position, rotation, bow clearance and bow relative velocity. */
  words(i: number, out: Float64Array, at: number): void {
    const r = this.ship(i),
      p = r.body.position,
      q = r.body.rotation,
      bow = this.bow(r);
    out.set([p[0], p[1], p[2], q[0], q[1], q[2], q[3], bow[0], bow[1]], at);
  }

  /**
   * What makes this ride, for a bake's key, and nothing else: {@link RIDE_SOLVER_VERSION}; the sea (its waves at the start,
   * density, depth and its own `keyParts`); the rigid world's settings (gravity, step, substeps, passes and solver); the
   * hull solver's settings; and per ship the hull's offsets (its geometry, so its volume), mass, centre of gravity, GM,
   * radii of gyration, manoeuvring model, hull settings, course, speed and start. A model's materials, textures, normals,
   * UVs, node names and parts outside the hull never reach it, so a paint-only re-export keeps every bake. A setting it
   * cannot read whole (a function, a class instance, a NaN, a sea with no `keyParts`) is refused, never skipped.
   */
  keyParts(): (number | string | ArrayLike<number>)[] {
    if (typeof this.sea.keyParts !== 'function')
      throw rideError(
        "A ride bake's key cannot read this sea: it has no keyParts() naming what shapes it past its waves. Ride a SpectralSea, or give the sea one.",
      );
    const waves = new Float32Array(4 * this.sea.waveCount);
    const count = this.sea.waveComponents(this.start + this.seaOffset, waves);
    const p = this.physics;
    const parts: (number | string | ArrayLike<number>)[] = [
      'ship-ride',
      RIDE_SOLVER_VERSION,
      this.start,
      this.seaOffset,
      this.sea.density,
      count,
      waves,
      bakeKeyText(this.sea.stillDepth ?? null, 'the sea depth'),
      ...this.sea.keyParts(),
      bakeKeyText(
        {
          gravity: p.gravity,
          step: p.fixedTimestep,
          substeps: p.substeps,
          iterations: p.iterations,
          fidelity: p.fidelity,
          lengthUnit: p.lengthUnit,
          solver: p.solver,
        },
        'the physics settings',
      ),
      bakeKeyText(this.hullSolverOptions ?? {}, 'hullSolver'),
    ];
    for (const r of this.riding) {
      parts.push(
        r.offsets.b,
        r.offsets.x,
        r.offsets.y,
        r.mass,
        r.centre,
        r.gm,
        r.heading,
        r.speed,
        r.options.position,
        bakeKeyText(r.options.gyration ?? {}, 'a ship gyration'),
        bakeKeyText(r.options.manoeuvring ?? null, 'a ship manoeuvring model'),
        bakeKeyText(r.options.hull ?? {}, 'a ship hull'),
      );
      // A route and a schedule key only when given, so a ride without them keeps the key it always had.
      if (r.track) parts.push(`route:${JSON.stringify(r.track)}`);
      if (r.options.schedule) parts.push(`schedule:${r.options.schedule.key()}`);
      if (r.flood) parts.push(`flood:${r.flood.key}`);
      if (r.girder) parts.push(`girder:${r.girder.key}`);
      if (r.covers.length)
        parts.push(
          bakeKeyText(
            r.covers.map((n) => {
              const { last: _last, prev: _prev, ...cover } = this.coverList[n]!;
              return cover;
            }),
            'a ship hatch cover',
          ),
        );
    }
    return parts;
  }

  /** Each ship's list at film time t, degrees (what a bake's key takes of a list given as a function). */
  listsAt(t: number): number[] {
    return this.riding.map((r) => (typeof r.options.list === 'function' ? r.options.list(t) : (r.options.list ?? 0)));
  }

  /** The model's own pose for ship `i` at a body pose: where a glTF root goes so the model rides as the body does. */
  modelPose(i: number, position: readonly number[], rotation: Quat): { position: Vec3; rotation: Quat } {
    const r = this.ship(i),
      turn = qmul(rotation, r.modelTurn),
      o = rotate(turn, r.offsets.origin);
    return { position: [position[0]! - o[0], position[1]! - o[1], position[2]! - o[2]], rotation: turn };
  }

  /** The RideHull of ship `i` at a body pose and bow reading (as a bake replays it). */
  hullAt(i: number, position: readonly number[], rotation: Quat, bow: readonly number[]): RideHull {
    return this.describe(this.ship(i), position, rotation, bow);
  }
}

/** Settings of {@link bakeRide}. */
export interface BakeRideOptions {
  /** The film's frame rate (default 24 a second). */
  readonly rate?: BakeRate;
  /** Film frames to record: from `first` (default the ride's start frame), `frames` of them. */
  readonly first?: number;
  readonly frames: number;
  /**
   * Also record each ship's green water on deck (the hull solver's accepted deck surface, `HullSolver.deckSurface`) at
   * every frame, so a replay draws it with no ride stepped (default false). A frame takes the deck of its step at or
   * before its time, as a live ride advanced to that time holds it.
   */
  readonly deck?: boolean;
}

/** A ship's deck water in a bake: the deck's grid and heights, and the water depth over each cell at every frame. */
export interface RideDeckTrack {
  /** The deck's grid, heights and edge structures (the depth is per frame, below). */
  readonly deck: Deck;
  /** Frame-major water depths, `frames x nx x nz` f32 metres; NaN where the solver had no deck yet. */
  readonly depth: Float32Array;
}

/** A deck's water over a run of frames on one body of a bake: from frame `start`, NaN where the solver had none. */
export interface RideDeckSegment {
  /** The bake's body: a ship's own (0 to ships - 1) or a piece's (ships and on, in the order the breaks made them). */
  readonly body: number;
  readonly start: number;
  readonly deck: Deck;
  /** Frame-major depths over the whole bake, `frames x nx x nz` f32 m; NaN outside the segment. */
  readonly depth: Float32Array;
}

/** Where a ship's pieces change in a bake: from frame `frame` on, her pieces stern first, each with its body. */
export interface RideBakePieceEvent {
  readonly frame: number;
  readonly ship: number;
  readonly pieces: readonly { readonly body: number; readonly from: number; readonly to: number }[];
}

/** The pieces of the ships that broke inside a bake: each piece body's pose at every frame, and when each ship's pieces changed. */
export interface RideBakePieces {
  /** The piece bodies past the ships' own, pose words only (the ships' own bodies are the bake's `data`). */
  readonly data: PoseBakeData;
  readonly events: readonly RideBakePieceEvent[];
}

/** One piece of a baked ship at a film time: her x range, its body's pose, where her model goes for it, and its deck. */
export interface RideBakedPiece {
  readonly from: number;
  readonly to: number;
  readonly position: Vec3;
  readonly rotation: Quat;
  /** The model root's place and quaternion for this piece (draw her model cut to `from`..`to`). */
  readonly model: { readonly position: Vec3; readonly rotation: Quat };
}

function bakeFrames(ride: ShipRide, options: BakeRideOptions): { rate: BakeRate; first: number; frames: number } {
  const rate = options.rate ?? { num: 24, den: 1 };
  const first = options.first ?? Math.ceil((ride.start * rate.num) / rate.den - 1e-9),
    frames = options.frames;
  if (!(Number.isSafeInteger(frames) && frames >= 1)) throw rideError('A bake records 1 or more whole frames.');
  if (!Number.isSafeInteger(first) || (first * rate.den) / rate.num < ride.start - 1e-9)
    throw rideError("A bake's first frame is a whole frame at or after the ride's start.");
  return { rate, first, frames };
}

/**
 * The key {@link bakeRide} gives a bake of `ride` with `options`, worked out without stepping the ride: what a stored
 * bake is filed and found by, so a film bakes a shot's ride once and every later still and render reads it back.
 */
export function rideBakeKey(ride: ShipRide, options: BakeRideOptions): string {
  const { rate, first, frames } = bakeFrames(ride, options),
    parts = ride.keyParts();
  parts.push(rate.num, rate.den, first, frames);
  // A list given as a function of time is part of what made the bake.
  for (let f = 0; f < frames; f++) parts.push(ride.listsAt(((first + f) * rate.den) / rate.num));
  return bakeKey(parts);
}

/**
 * Records a ride on the film's frame rate: ship by ship, the body's pose (position and rotation) and its bow's
 * clearance and vertical speed against the water, at every frame from `first` for `frames` frames, and with `deck` the
 * water on each deck. A frame between two 60 Hz steps takes them linearly (the rotation by normalised interpolation),
 * so the bake depends on the frame times alone. A ship that breaks keeps her own body as her stern piece, and each other
 * piece's body is recorded from the frame whose step made it ({@link RideBake.shipPieces}). The ride must be fresh (at
 * its start). The result replays with {@link RideBake} and is stored with {@link encodeRideBake}.
 */
export function bakeRide(ride: ShipRide, options: BakeRideOptions): RideBake {
  if (ride.time !== 0) throw rideError('Bake a fresh ride: make a new ShipRide for each bake.');
  const { rate, first, frames } = bakeFrames(ride, options),
    key = rideBakeKey(ride, options);
  const n = ride.count,
    data = new Float64Array(frames * n * RIDE_WORDS),
    prev = new Float64Array(n * RIDE_WORDS),
    next = new Float64Array(n * RIDE_WORDS);
  for (let i = 0; i < n; i++) ride.words(i, next, i * RIDE_WORDS);
  // Every body the bake keeps: the ships' own (0 to n - 1, each a ship's stern piece once she breaks), then each piece's
  // own body in the order the breaks made them.
  const index = new Map<PhysicsBody, number>();
  for (let i = 0; i < n; i++) index.set(ride.body(i), i);
  const pieceWords: Float64Array[] = [],
    born: number[] = [],
    events: RideBakePieceEvent[] = [],
    said: string[] = new Array<string>(n).fill('');
  let prevPieces = new Map<number, Float64Array>(),
    nextPieces = new Map<number, Float64Array>();
  const poses = (): Map<number, Float64Array> => {
    const out = new Map<number, Float64Array>();
    for (let i = 0; i < n; i++)
      for (const piece of ride.pieces(i)) {
        let k = index.get(piece.body);
        if (k === undefined) index.set(piece.body, (k = index.size));
        if (k < n) continue;
        const p = piece.body.position,
          q = piece.body.rotation;
        out.set(k, Float64Array.of(p[0], p[1], p[2], q[0], q[1], q[2], q[3]));
      }
    return out;
  };
  // The deck water of every body with a deck: now, and before the last step (a frame between steps takes that one).
  const decks = (): Map<number, HullDeckSurface> => {
    const out = new Map<number, HullDeckSurface>();
    for (const [body, k] of index) {
      const d = ride.hulls.deckSurface(body.row);
      if (d) out.set(k, d);
    }
    return out;
  };
  const segments: RideDeckSegment[] = [],
    open = new Map<number, RideDeckSegment>();
  let before = new Map<number, HullDeckSurface>();
  const keep = (f: number, now: Map<number, HullDeckSurface>) => {
    for (const [k, d] of now) {
      let seg = open.get(k);
      // A piece's deck is its own grid: a ship's deck that breaks starts a new segment on her stern piece's grid.
      if (!seg || !sameGrid(seg.deck, d)) {
        const { depth: _depth, ...deck } = d;
        seg = { body: k, start: f, deck, depth: new Float32Array(frames * d.nx * d.nz).fill(NaN) };
        segments.push(seg);
        open.set(k, seg);
      }
      seg.depth.set(d.depth, f * d.nx * d.nz);
    }
  };
  let step = 0;
  for (let f = 0; f < frames; f++) {
    // The frame's place on the step grid: between steps k and k + 1 by w.
    const t = ((first + f) * rate.den) / rate.num - ride.start,
      s = t * 60,
      k = Math.floor(s + 1e-9),
      w = Math.abs(s - Math.round(s)) < 1e-9 ? 0 : s - k;
    while (step < k + (w > 0 ? 1 : 0)) {
      prev.set(next);
      prevPieces = nextPieces;
      if (options.deck) before = decks();
      ride.advance(ride.start + (step + 1) / 60);
      step++;
      for (let i = 0; i < n; i++) ride.words(i, next, i * RIDE_WORDS);
      nextPieces = poses();
    }
    // After the loop `next` holds step k (w 0) or k + 1, and `prev` step k (so does `before`, the deck).
    if (options.deck) keep(f, step === k ? decks() : before);
    const lo = w > 0 ? prev : next,
      o = f * n * RIDE_WORDS;
    for (let i = 0; i < n; i++) {
      const a = i * RIDE_WORDS;
      if (w === 0) data.set(next.subarray(a, a + RIDE_WORDS), o + a);
      else blend(data, o + a, lo, next, a, w, [0, 1, 2, 7, 8]);
    }
    // Each piece's body: born at the first frame whose step holds it (a body made between two steps takes the later).
    for (const [b, words] of nextPieces) {
      const j = b - n;
      if (!pieceWords[j]) {
        pieceWords[j] = new Float64Array(frames * POSE_WORDS);
        born[j] = f;
      }
      const old = prevPieces.get(b);
      if (w === 0 || !old) pieceWords[j]!.set(words, f * POSE_WORDS);
      else blend(pieceWords[j]!, f * POSE_WORDS, old, words, 0, w, [0, 1, 2]);
    }
    // A ship's pieces as this frame's step holds them, kept where they change.
    for (let i = 0; i < n; i++) {
      const pieces = ride.pieces(i).map((p) => ({ body: index.get(p.body)!, from: p.from, to: p.to })),
        text = JSON.stringify(pieces);
      if (text !== said[i]) {
        said[i] = text;
        events.push({ frame: f, ship: i, pieces });
      }
    }
  }
  const bake = poseBake({ key, rate, first, frames, bodies: n, words: RIDE_WORDS, names: [...RIDE_EXTRA], data });
  let pieces: RideBakePieces | undefined;
  if (pieceWords.length) {
    // Before its birth a piece's body holds its first frame, so a time between that frame and the one before it reads it.
    const words = new Float64Array(frames * pieceWords.length * POSE_WORDS);
    pieceWords.forEach((track, j) => {
      for (let f = 0; f < frames; f++) {
        const from = Math.max(f, born[j]!) * POSE_WORDS;
        words.set(track.subarray(from, from + POSE_WORDS), (f * pieceWords.length + j) * POSE_WORDS);
      }
    });
    pieces = {
      data: poseBake({ key, rate, first, frames, bodies: pieceWords.length, words: POSE_WORDS, names: [], data: words }),
      events,
    };
  }
  return new RideBake(bake, ride, options.deck ? deckTracks(n, segments) : undefined, pieces, options.deck ? segments : undefined);
}

/** Interpolates the words `linear` of `lo` and `hi` (at `at`) by `w` into `out` at `o`, and the quaternion at 3 to 6. */
function blend(out: Float64Array, o: number, lo: Float64Array, hi: Float64Array, at: number, w: number, linear: readonly number[]): void {
  for (const j of linear) out[o + j] = lo[at + j]! + w * (hi[at + j]! - lo[at + j]!);
  const dot = lo[at + 3]! * hi[at + 3]! + lo[at + 4]! * hi[at + 4]! + lo[at + 5]! * hi[at + 5]! + lo[at + 6]! * hi[at + 6]!,
    sign = dot < 0 ? -1 : 1;
  let norm = 0;
  for (let j = 3; j < 7; j++) {
    out[o + j] = lo[at + j]! + w * (sign * hi[at + j]! - lo[at + j]!);
    norm += out[o + j]! ** 2;
  }
  norm = Math.sqrt(norm);
  for (let j = 3; j < 7; j++) out[o + j] = out[o + j]! / norm;
}

const sameGrid = (a: Deck, b: Deck): boolean =>
  a.nx === b.nx && a.nz === b.nz && a.x0 === b.x0 && a.z0 === b.z0 && a.dx === b.dx && a.dz === b.dz;

/** Each ship's first deck segment, on her own body: the deck track a ship that never breaks has. */
function deckTracks(n: number, segments: readonly RideDeckSegment[]): (RideDeckTrack | null)[] {
  return Array.from({ length: n }, (_, i) => {
    const seg = segments.find((s) => s.body === i);
    return seg ? { deck: seg.deck, depth: seg.depth } : null;
  });
}

const RIDE_MAGIC = 0x3142524d; // 'MRB1' read as a little-endian u32
const pad8 = (x: number): number => Math.ceil(x / 8) * 8;

/**
 * A ride bake as bytes, to store and read back with {@link decodeRideBake}: 'MRB1', a u32 header length, a JSON header
 * (the pose bake's length, each ship's deck grid or null) padded to 8 bytes; then the pose bake ({@link encodePoseBake})
 * padded to 8, and per deck its heights and edge words (f64) and its depths (f32, padded to 8), all little-endian.
 */
export function encodeRideBake(bake: RideBake): Uint8Array {
  const pose = encodePoseBake(bake.data),
    tracks = bake.decks ?? [],
    grid = (deck: Deck) => ({ nx: deck.nx, nz: deck.nz, x0: deck.x0, z0: deck.z0, dx: deck.dx, dz: deck.dz, edges: !!deck.edges });
  const decks = tracks.map((t) => (t ? grid(t.deck) : null));
  // A ship's first deck segment is her deck track; the others (her stern piece's and her pieces') follow the pieces.
  const firsts = new Set(tracks.map((t) => t?.depth)),
    more = (bake.deckSegments ?? []).filter((seg) => !firsts.has(seg.depth)),
    piecePose = bake.pieces ? encodePoseBake(bake.pieces.data) : undefined;
  const pieces = bake.pieces
    ? { pose: piecePose!.length, events: bake.pieces.events, segments: more.map((seg) => ({ body: seg.body, start: seg.start, ...grid(seg.deck) })) }
    : undefined;
  let header = JSON.stringify({ pose: pose.length, deck: !!bake.decks, decks, ...(pieces ? { pieces } : {}) });
  while ((8 + new TextEncoder().encode(header).length) % 8) header += ' ';
  const head = new TextEncoder().encode(header);
  const deckBytes = (deck: Deck, depth: Float32Array) =>
    deck.height.length * 8 + (deck.edges ? 64 * deck.nx * deck.nz : 0) + pad8(depth.length * 4);
  let size = 8 + head.length + pad8(pose.length);
  for (const t of tracks) if (t) size += deckBytes(t.deck, t.depth);
  if (piecePose) size += pad8(piecePose.length);
  if (pieces) for (const seg of more) size += deckBytes(seg.deck, seg.depth);
  const out = new Uint8Array(size),
    view = new DataView(out.buffer);
  view.setUint32(0, RIDE_MAGIC, true);
  view.setUint32(4, head.length, true);
  out.set(head, 8);
  let at = 8 + head.length;
  out.set(pose, at);
  at += pad8(pose.length);
  const f64 = (a: ArrayLike<number>) => {
    for (let i = 0; i < a.length; i++, at += 8) view.setFloat64(at, a[i]!, true);
  };
  const deckOut = (deck: Deck, depth: Float32Array) => {
    f64(deck.height);
    if (deck.edges) {
      f64(deck.edges.wall);
      f64(deck.edges.open);
    }
    for (let i = 0; i < depth.length; i++, at += 4) view.setFloat32(at, depth[i]!, true);
    at = pad8(at);
  };
  for (const t of tracks) if (t) deckOut(t.deck, t.depth);
  if (piecePose) {
    out.set(piecePose, at);
    at += pad8(piecePose.length);
    for (const seg of more) deckOut(seg.deck, seg.depth);
  }
  return out;
}

type DeckGrid = { nx: number; nz: number; x0: number; z0: number; dx: number; dz: number; edges: boolean };

/**
 * A ride bake read back from {@link encodeRideBake}'s bytes for `ride`, a fresh ShipRide of the same inputs (it turns
 * the stored poses into hulls and model poses). Refused when the bytes were baked from other inputs: their key is not
 * the one {@link rideBakeKey} gives this ride for the stored frames.
 */
export function decodeRideBake(bytes: Uint8Array, ride: ShipRide): RideBake {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8) throw rideError('A ride bake is at least 8 bytes.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== RIDE_MAGIC) throw rideError('These bytes are not a ride bake (no MRB1 magic).');
  const length = view.getUint32(4, true);
  if (8 + length > bytes.length) throw rideError('The ride bake header runs past its bytes.');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as {
    pose: number;
    deck: boolean;
    decks: (DeckGrid | null)[];
    pieces?: { pose: number; events: RideBakePieceEvent[]; segments: (DeckGrid & { body: number; start: number })[] };
  };
  let at = 8 + length;
  const data = decodePoseBake(bytes.subarray(at, at + header.pose));
  at += pad8(header.pose);
  const want = rideBakeKey(ride, { rate: data.rate, first: data.first, frames: data.frames });
  if (data.key !== want)
    throw rideError(
      `This ride bake was made from other inputs (key ${data.key}, this ride's ${want}); bake the ride again.`,
    );
  const f64 = (count: number) => {
    const out = new Float64Array(count);
    for (let i = 0; i < count; i++, at += 8) out[i] = view.getFloat64(at, true);
    return out;
  };
  const deckIn = (d: DeckGrid): RideDeckTrack => {
    const cells = d.nx * d.nz,
      height = f64(cells),
      edges = d.edges ? { wall: f64(4 * cells), open: f64(4 * cells) } : undefined,
      depth = new Float32Array(data.frames * cells);
    for (let i = 0; i < depth.length; i++, at += 4) depth[i] = view.getFloat32(at, true);
    at = pad8(at);
    const deck: Deck = { nx: d.nx, nz: d.nz, x0: d.x0, z0: d.z0, dx: d.dx, dz: d.dz, height, ...(edges ? { edges } : {}) };
    return { deck, depth };
  };
  const tracks = header.decks.map((d): RideDeckTrack | null => (d ? deckIn(d) : null));
  const segments: RideDeckSegment[] = tracks.flatMap((t, i) => (t ? [{ body: i, start: 0, ...t }] : []));
  let pieces: RideBakePieces | undefined;
  if (header.pieces) {
    const pieceData = decodePoseBake(bytes.subarray(at, at + header.pieces.pose));
    at += pad8(header.pieces.pose);
    if (pieceData.key !== data.key) throw rideError("This ride bake's pieces were baked from other inputs; bake the ride again.");
    for (const seg of header.pieces.segments) segments.push({ body: seg.body, start: seg.start, ...deckIn(seg) });
    pieces = { data: pieceData, events: header.pieces.events };
  }
  return new RideBake(data, ride, header.deck ? tracks : undefined, pieces, header.deck ? segments : undefined);
}

/**
 * A baked ride replayed: ship `i`'s pose at any film time, the stored frame bit for bit at a frame's time, and the same
 * at that time however the film is drawn or seeked. Its hulls feed `ShipSplash` (`hullAt`) and its tracks `ShipWakes`
 * (`path`).
 */
export class RideBake {
  private readonly scratch: BakedPose = { position: [0, 0, 0], rotation: [0, 0, 0, 1], extra: [] };
  constructor(
    readonly data: PoseBakeData,
    private readonly ride: ShipRide,
    /** Each ship's deck water track, when the bake recorded it (`deck: true`); null for a ship with no deck. */
    readonly decks?: readonly (RideDeckTrack | null)[],
    /** The pieces of ships that broke inside the bake; undefined when none did. */
    readonly pieces?: RideBakePieces,
    /** Every body's deck segments (a ship's own first, then her stern piece's and each piece's), with `deck: true`. */
    readonly deckSegments?: readonly RideDeckSegment[],
  ) {}
  private frame(t: number): number {
    const { rate, first, frames } = this.data;
    return Math.min(frames - 1, Math.max(0, Math.floor((t * rate.num) / rate.den - first + 1e-9)));
  }
  private bodyDeck(body: number, t: number): HullDeckSurface | undefined {
    const f = this.frame(t);
    let seg: RideDeckSegment | undefined;
    for (const s of this.deckSegments ?? []) if (s.body === body && s.start <= f && (!seg || s.start >= seg.start)) seg = s;
    if (!seg) return undefined;
    const cells = seg.deck.nx * seg.deck.nz,
      depth = Float64Array.from(seg.depth.subarray(f * cells, (f + 1) * cells));
    if (depth.some((d) => Number.isNaN(d))) return undefined;
    return { ...seg.deck, height: seg.deck.height.slice(), depth };
  }
  /**
   * Ship `i`'s deck water at film time `t`: the deck of the frame at or before t, as `HullDeckSurface.deckSurface` gave it
   * there (once she breaks, her stern piece's); undefined when the bake kept no deck or the solver had none yet at that frame.
   */
  deck(i: number, t: number): HullDeckSurface | undefined {
    return this.bodyDeck(i, t);
  }
  /**
   * Ship `i`'s pieces at film time `t`, stern first, as the frame at or before t holds them (empty while she is whole):
   * each piece's x range, its body's pose (between frames as {@link RideBake.at}) and where her model goes for it. The
   * stern piece is her own body, so `at`, `hullAt` and `modelPose` read it.
   */
  shipPieces(i: number, t: number): RideBakedPiece[] {
    const f = this.frame(t);
    let event: RideBakePieceEvent | undefined;
    for (const e of this.pieces?.events ?? []) if (e.ship === i && e.frame <= f) event = e;
    const n = this.data.bodies;
    return (event?.pieces ?? []).map((p) => {
      const pose = p.body < n ? bakedPose(this.data, p.body, t) : bakedPose(this.pieces!.data, p.body - n, t),
        position = [...pose.position] as Vec3,
        rotation = [...pose.rotation] as Quat;
      return { from: p.from, to: p.to, position, rotation, model: this.ride.modelPose(i, position, rotation) };
    });
  }
  /** The deck water of ship `i`'s piece `k` (as {@link RideBake.shipPieces} orders them) at film time `t`. */
  pieceDeck(i: number, k: number, t: number): HullDeckSurface | undefined {
    const f = this.frame(t);
    let event: RideBakePieceEvent | undefined;
    for (const e of this.pieces?.events ?? []) if (e.ship === i && e.frame <= f) event = e;
    const piece = event?.pieces[k];
    return piece ? this.bodyDeck(piece.body, t) : undefined;
  }
  /** Ship `i`'s body pose and bow words at film time `t`. */
  at(i: number, t: number): BakedPose {
    const p = bakedPose(this.data, i, t);
    return p;
  }
  /** Ship `i` at film time `t`, as a Floater gives it: for `ShipSplash` (its `hull` callback) and lamps. */
  hullAt(i: number, t: number): RideHull {
    const p = bakedPose(this.data, i, t, this.scratch);
    return this.ride.hullAt(i, p.position, p.rotation, p.extra);
  }
  /** Where ship `i`'s model root goes at film time `t` (`root.setPosition(position).setQuaternion(rotation)`). */
  modelPose(i: number, t: number): { position: Vec3; rotation: Quat } {
    const p = bakedPose(this.data, i, t, this.scratch);
    return this.ride.modelPose(i, p.position, p.rotation);
  }
  /** Ship `i`'s track for `ShipWakes`: midship's [x, z] at film time t. */
  path(i: number): (t: number) => [number, number] {
    return (t) => {
      const p = bakedPose(this.data, i, t, this.scratch);
      return [p.position[0], p.position[2]];
    };
  }
}
