/// <reference lib="esnext.disposable" preserve="true" />
import { MargoError } from '@margoengine/math/errors';
import type { EngineKernel, EnginePlugin } from '@margoengine/core';
import { SharedLoad } from '../../shared/shared-load.js';
import type { Kernel, KernelWasmSource } from './kernel.js';
import { Body2D, Collider2D, type BodyOptions2D, type BodyOwner2D, type BodyType2D, type SpriteLike } from './body.js';
import { Articulation2D, type ArticulationLink2D } from './articulation.js';
import { CharacterController2D, type CharacterOptions2D } from './character.js';
import { Joint2D, localTo, worldOf, writeJoint, type JointOptions2D } from './joint.js';
import {
  describeShape,
  describeShapes,
  type ColliderOptions2D,
  type Described,
  type ShapeOptions2D,
  type Vec2D,
} from './shapes.js';
import { tileMapColliders, type TileMapBodyOptions, type TileMapSource } from './tilemap.js';

/** Options of {@link Physics2D.load}. */
export interface Physics2DLoadOptions {
  /**
   * Stops this call's wait. When no other call is waiting on the same load, it also cancels the download, and the next
   * call starts again.
   */
  signal?: AbortSignal;
  /**
   * Where the kernel's Wasm comes from: a URL (a CDN or your own server), a fetched `Response`, its bytes or a compiled
   * `WebAssembly.Module`. Default: `dist/physics2d.wasm` beside this package, which bundlers emit as its own file. It must
   * be the build this package bundles. Calls made while a load runs share that load.
   */
  wasm?: KernelWasmSource;
  /**
   * Which build of the kernel to load: `true` the one with Wasm SIMD (`dist/physics2d.wasm`), `false` the scalar one
   * (`dist/physics2d-scalar.wasm`), left out the SIMD one when this engine compiles it and the scalar one when it does not.
   * Both step a world to the same bits. Ignored when `wasm` is given.
   */
  simd?: boolean;
}

export type { KernelWasmSource };

/** Options for creating a Physics2D world; every field has a default. */
export interface Physics2DOptions {
  /**
   * World units per metre (default 32). The solver works best with bodies between 0.1 and 10 metres, so a 16 pixel tile
   * is half a metre. Positions, sizes, velocities and gravity are in world units; mass, density, force and impulse stay
   * in kernel units (kilograms, metres, seconds).
   */
  pixelsPerMeter?: number;
  /** World2D units per second squared, y down. Default [0, 9.81 * pixelsPerMeter]. */
  gravity?: Vec2D;
  /** Seconds per physics step (default 1/60). */
  fixedTimestep?: number;
  /** Most steps per frame; extra time is dropped so a slow frame cannot snowball (default 4). */
  maxSubsteps?: number;
  /** Interpolate sprite poses between the last two steps (default true). */
  interpolate?: boolean;
  /** Multiplies frame time, for slow motion (default 1). */
  timeScale?: number;
  /** Start paused (default false). */
  paused?: boolean;
  /** Plugin name (default 'physics2d'). */
  name?: string;
}

/** Kind of collision event: contacts between solids, intersections for sensors. */
export type CollisionEventType2D = 'contactstart' | 'contactend' | 'intersectionstart' | 'intersectionend';
/** Two colliders began or stopped touching. */
export interface CollisionEvent2D {
  type: CollisionEventType2D;
  bodyA: Body2D;
  bodyB: Body2D;
  colliderA: Collider2D;
  colliderB: Collider2D;
  /** True when either collider is a sensor. */
  sensor: boolean;
  /**
   * For `contactstart`: the contact as it began (Planck's world manifold, Matter's collision, Box2D's hit event): the
   * normal from A to B, its points and how fast the two closed (`ContactPair2D.approachSpeed`). Absent on the other
   * events.
   */
  contact?: ContactPair2D;
}
/** A contact pushed with more total force than a collider's `contactForceThreshold` in the last step. */
export interface ContactForceEvent2D {
  bodyA: Body2D;
  bodyB: Body2D;
  colliderA: Collider2D;
  colliderB: Collider2D;
  /** Total force over the step, newtons. */
  force: number;
  /** Contact normal from A to B. */
  normal: [number, number];
}
/** Events a Physics2D world emits, keyed by event name. */
export interface Physics2DEventMap {
  contactstart: CollisionEvent2D;
  contactend: CollisionEvent2D;
  intersectionstart: CollisionEvent2D;
  intersectionend: CollisionEvent2D;
  /** A contact pushed past a force threshold (see `contactForceThreshold`). */
  contactforce: ContactForceEvent2D;
  /** Before each fixed step, with the step length. Drive character controllers and kinematic bodies here. */
  beforestep: number;
  afterstep: number;
  /** A joint held body B past its `breakForce` or `breakTorque` and was removed (once the step was done). */
  jointbreak: JointBreakEvent2D;
  /** A dynamic body fell asleep this step (Matter.js's `sleepStart`); watched only while a `sleep` or `wake` listener is on. */
  sleep: SleepEvent2D;
  /** A sleeping dynamic body woke this step (Matter.js's `sleepEnd`), by a contact, a joint or a call. */
  wake: SleepEvent2D;
}

/** A body that fell asleep or woke. */
export interface SleepEvent2D {
  body: Body2D;
}

/** A joint that broke: it, and the force (N) and torque (N m) it held body B by in its last substep. */
export interface JointBreakEvent2D {
  joint: Joint2D;
  force: [number, number];
  torque: number;
}

/** A closest point of a collider to a point. */
export interface ProjectedPoint2D extends Hit2D {
  /** The closest point of the collider (the query point itself when it is inside, unless the projection was not solid). */
  point: [number, number];
  inside: boolean;
  /** World units; 0 inside, unless the projection was not solid, then the way to the surface. */
  distance: number;
}
/** One contact of a collider as the world holds it. */
export interface ContactPair2D {
  collider: Collider2D;
  other: Collider2D;
  /** From `collider` to `other`. */
  normal: [number, number];
  points: Array<{ point: [number, number]; distance: number }>;
  impulse: number;
  /**
   * How fast the two closed along the normal when the last step began, world units a second (0 or more): a hit's
   * strength, Box2D's hit-event approach speed, for sounds and damage. 0 for a sensor's overlap.
   */
  approachSpeed: number;
  solverActive: boolean;
  touching: boolean;
}

/** What a `modifyContact` hook sees of a touching contact and may change for the step. */
export interface ContactChange2D {
  readonly colliderA: Collider2D;
  readonly colliderB: Collider2D;
  /** The contact normal from A to B. */
  readonly normal: [number, number];
  /** Contact points in the manifold (1 or 2). */
  readonly points: number;
  /** Set false to let the bodies through each other this step (events still fire). Default true. */
  solverActive: boolean;
  /** Replaces the colliders' combined friction. */
  friction?: number;
  /** Replaces the colliders' combined restitution. */
  restitution?: number;
  /** A direction the contact lets bodies through from: it pushes only while the normal has a positive part along it. */
  oneWay?: Vec2D;
  /** The unit direction `tangentVelocity` is along: the normal turned a quarter turn, [normal.y, -normal.x]. */
  readonly tangent: [number, number];
  /**
   * A conveyor: friction drives collider B's surface to this speed (world units per second) relative to collider A along
   * `tangent`, so a body resting on a belt is carried at the belt's speed. Default 0.
   */
  tangentVelocity?: number;
}
/** Code the world asks about pairs of colliders that have `hooks` set; it must be fast and must not change the world. */
export interface Physics2DHooks {
  /** Whether a pair of solid colliders may meet at all; false removes the contact and its events. */
  filterPair?(colliderA: Collider2D, colliderB: Collider2D): boolean;
  /**
   * Whether a pair with a sensor in it may intersect (Rapier's intersection pair filter); false removes the intersection and its
   * events. Asked, instead of `filterPair`, of the pairs where either collider is a sensor, for colliders with `hooks.filterIntersection`.
   */
  filterIntersection?(colliderA: Collider2D, colliderB: Collider2D): boolean;
  /** Changes a touching contact for this step: one-way platforms, conveyors' friction, sticky or slippery pairs. */
  modifyContact?(change: ContactChange2D): void;
}

/** Lines that draw a world: four numbers a line, a colour code a line, and the colour of each line as red, green, blue and alpha from 0 to 1. */
export interface DebugLines2D {
  vertices: Float32Array;
  colors: Uint8Array;
  /** Four numbers a line: the colour its code has in the style, or the default one (see {@link DebugStyle2D}). */
  rgba: Float32Array;
}

/** What a debug line draws, the names of the colour codes of {@link DebugLines2D.colors} in order. */
export type DebugColour2D =
  | 'fixed'
  | 'awake'
  | 'sleeping'
  | 'kinematic'
  | 'sensor'
  | 'joint'
  | 'contactPoint'
  | 'contactNormal'
  | 'box'
  | 'axisX'
  | 'axisY'
  | 'solverPoint'
  | 'solverNormal';

/** Colours for the lines of `debugRender`: red, green, blue and alpha from 0 to 1 for any of the kinds; the others keep the defaults. */
export type DebugStyle2D = Partial<Record<DebugColour2D, readonly [number, number, number, number]>>;

const DEBUG_COLOURS: readonly DebugColour2D[] = [
  'fixed',
  'awake',
  'sleeping',
  'kinematic',
  'sensor',
  'joint',
  'contactPoint',
  'contactNormal',
  'box',
  'axisX',
  'axisY',
  'solverPoint',
  'solverNormal',
];
const DEBUG_STYLE: Readonly<Record<DebugColour2D, readonly [number, number, number, number]>> = {
  fixed: [0.5, 0.5, 0.5, 1],
  awake: [0.2, 0.9, 0.3, 1],
  sleeping: [0.15, 0.5, 0.2, 1],
  kinematic: [0.3, 0.5, 1, 1],
  sensor: [1, 0.9, 0.2, 1],
  joint: [1, 0.2, 0.2, 1],
  contactPoint: [1, 0.2, 1, 1],
  contactNormal: [1, 0.6, 1, 1],
  box: [0.2, 0.9, 0.9, 0.4],
  axisX: [0.9, 0.1, 0.1, 1],
  axisY: [0.1, 0.8, 0.1, 1],
  solverPoint: [1, 0.5, 0, 1],
  solverNormal: [1, 0.75, 0.3, 1],
};

/** Limits which colliders a scene query can hit. */
/** {@link Physics2D.explode}'s blast. */
export interface Explosion2D {
  /** The blast's centre, world units. */
  position: Vec2D;
  /** Within this distance (world units) a shape takes the full push. */
  radius: number;
  /** Past `radius` the push falls linearly to nothing over this distance (world units, default 0). */
  falloff?: number;
  /** The impulse a metre of a shape's width facing the blast takes, N s per metre (kernel units). */
  impulsePerLength: number;
  /** Which colliders it pushes (groups, an excluded collider or body, a predicate), as the queries take. */
  filter?: QueryFilter2D;
}

export interface QueryFilter2D {
  /** Packed interaction groups of the query, see `interactionGroups`. */
  groups?: number;
  /** Ignore this body. */
  exclude?: Body2D;
  /** Ignore this one collider, not the body's others (Rapier's `exclude_collider`). */
  excludeCollider?: Collider2D;
  excludeSensors?: boolean;
  excludeFixed?: boolean;
  excludeKinematic?: boolean;
  excludeDynamic?: boolean;
  /** Return false to skip a body. */
  predicate?: (body: Body2D, collider: Collider2D) => boolean;
}
/** Options of `raycast`: the filter plus a distance limit. */
export interface RaycastOptions2D extends QueryFilter2D {
  /** World2D units. Default unbounded. */
  maxDistance?: number;
  /** A ray that starts inside a solid hits at distance 0 (default true). */
  solid?: boolean;
}
/** A scene query hit. */
export interface Hit2D {
  body: Body2D;
  sprite: SpriteLike | null;
  collider: Collider2D;
}
/** A ray or shape-cast hit with its point, normal and travelled distance (world units). */
export interface CastHit2D extends Hit2D {
  distance: number;
  point: [number, number];
  normal: [number, number];
}

/** What a shape cast stops for (Rapier's `ShapeCastOptions`). */
export interface ShapeCastOptions2D {
  /** The cast meets a collider when the distance to it falls to this much, in world units (default 0: when they touch). */
  targetDistance?: number;
  /** Colliders already overlapping the cast shape are met at distance 0 (default true); off, one that overlaps and is moving apart is not met at all. */
  stopAtPenetration?: boolean;
}

/** A shape cast's hit: the hit's closest points on both shapes and how it ended. */
export interface ShapeCastHit2D extends CastHit2D {
  /** World-space points where the cast shape and the collider it met are closest at the hit (`point` is `witnessB`). */
  witnessA: [number, number];
  witnessB: [number, number];
  /** World-space unit normals at the witness points: `normalA` on the cast shape's surface and `normalB` on the collider's, each pointing out toward the other (`normal` is `normalB`). */
  normalA: [number, number];
  normalB: [number, number];
  /** The distance between the two shapes at the hit: `targetDistance` when the cast stopped short, below 0 when they overlap. */
  gap: number;
  /** `'converged'` for a hit found along the cast, `'penetrating'` for one at distance 0 with the shapes overlapping or within the target distance already. */
  status: 'converged' | 'penetrating';
}

const noop = (): void => {};
function callListener(this: never, listener: (event: never) => void): void {
  listener(this);
}
const TWO_PI = Math.PI * 2;
/** Words a contact of `contacts_of` (kernel/src/api.rs). */
const W = 12;
const NONE = 0xffffffff;

// The kernel `Physics2D.load` loaded, shared by every world of the app. Calls during a load share it; the download is
// cancelled when every call waiting on it has been aborted.
const solver = new SharedLoad<Kernel, { wasm?: KernelWasmSource; simd?: boolean }>(({ wasm, simd }, signal) =>
  import('./kernel.js').then((chunk) =>
    chunk.startKernel(wasm ?? chunk.defaultWasm(!(simd ?? chunk.hasSimd())), signal),
  ),
);

const BODY_KIND: Record<BodyType2D, number> = { dynamic: 0, fixed: 1, kinematicPosition: 2, kinematicVelocity: 2 };

/** The solver settings in the order the kernel numbers them, and how each is checked and carried: a count, a flag, a speed in world units a second or any other amount. */
const SOLVER_SETTINGS = [
  ['substeps', 'count'],
  ['iterations', 'count'],
  ['contactHertz', 'amount'],
  ['contactDamping', 'amount'],
  ['contactMaxPush', 'speed'],
  ['restitutionThreshold', 'speed'],
  ['sleepThreshold', 'speed'],
  ['sleepTime', 'amount'],
  ['canSleep', 'flag'],
  ['blockSolver', 'flag'],
  ['jointHertz', 'amount'],
  ['jointDamping', 'amount'],
  ['jointMaxPush', 'speed'],
  ['jointGeometricStiffness', 'flag'],
  ['maxCcdSubsteps', 'whole'],
  ['minCcdDt', 'amount'],
  ['ccdTolerance', 'length'],
  ['ccdMaxAdvances', 'advances'],
  ['warmStart', 'share'],
  ['allowedPenetration', 'depth'],
  ['predictionDistance', 'depth'],
  ['staticContactHertz', 'spring'],
  ['staticContactDamping', 'spring'],
] as const;

/** Whether a setting of this kind is a distance or speed in world units, scaled to metres on the way in. */
const scaled = (kind: string): boolean => kind === 'speed' || kind === 'length' || kind === 'depth';

/** The settings of the solver that {@link Physics2D.setSolver} changes. */
export interface Physics2DSolverOptions {
  /** Substeps a step (default 4). */
  substeps?: number;
  /** Pushing passes in a substep, each followed by as many relaxing ones (default 1). */
  iterations?: number;
  /** The contact spring's frequency in hertz, held to a quarter of the substep rate, and its damping ratio. */
  contactHertz?: number;
  contactDamping?: number;
  /** How fast a depth is pushed out at most, in world units a second. */
  contactMaxPush?: number;
  /** Under this approach speed, in world units a second, a contact does not bounce. */
  restitutionThreshold?: number;
  /** A body slower than this, in world units a second, for `sleepTime` seconds may sleep with its island. */
  sleepThreshold?: number;
  sleepTime?: number;
  /** Whether bodies may sleep at all (default true). */
  canSleep?: boolean;
  /** Two-point manifolds solved as one 2 by 2 problem, Rapier's block solver (default true); off, one point at a time. */
  blockSolver?: boolean;
  /** The joint spring's frequency, damping ratio and the fastest a joint's error is pulled out, in world units a second. */
  jointHertz?: number;
  jointDamping?: number;
  jointMaxPush?: number;
  /** Joints solve with each body's turning stiffened by the pull of its taut point joints (default true); off, the plain inertia. */
  jointGeometricStiffness?: boolean;
  /**
   * Impacts continuous collision handles in a step (default 1; 0 turns it off for the world). The first stops a body that has `ccd` where
   * it touches, with its velocity, for the next step's contact to answer. Each more answers the touch as a collision (the pair's
   * restitution and friction, momentum shared with a body that moves) and sweeps the rest of the step with the velocity that leaves,
   * so a fast ball bouncing between two walls keeps bouncing inside one step. Rapier's `maxCcdSubsteps`.
   */
  maxCcdSubsteps?: number;
  /**
   * The least time, in seconds, a continuous-collision advance is worth (default 0: every advance is taken); a sweep whose next advance is
   * shorter stops the body at the time it has reached, before any touch. The name and meaning of the 3D world's `minCcdDt`.
   */
  minCcdDt?: number;
  /** How close, in world units, the sweep brings a body to what it meets before it stops (default 5 mm; at least 1e-7 m), as the 3D `ccdTolerance`. */
  ccdTolerance?: number;
  /** The most advances the sweep takes for a pair of colliders (default 32, 0 to 4096); the time reached after them is before any touch, as the 3D `ccdMaxAdvances`. */
  ccdMaxAdvances?: number;
  /**
   * The share of last step's contact impulses a step starts from, 0 to 1 (default 1), as Rapier's `warmstartCoefficient`. Less than 1
   * trades the stiffness of stacks for less carried overshoot.
   */
  warmStart?: number;
  /**
   * How deep, in world units, a contact may overlap before it is pushed apart (default 0), as Rapier's `allowedLinearError`. A small
   * depth keeps resting contacts touching from step to step, so they do not flicker; the solver's own slop is kept on top of it.
   */
  allowedPenetration?: number;
  /**
   * How far apart, in world units, two colliders get contact points before they touch (default 0.02 m), as Rapier's
   * `predictionDistance`. Longer catches faster bodies without continuous collision and costs more contacts.
   */
  predictionDistance?: number;
  /**
   * The contact spring for contacts with a fixed or kinematic body (`null`, the default: the same as `contactHertz` and
   * `contactDamping`). A softer one lets bodies settle into the ground while stacks keep the stiff spring between them.
   */
  staticContactHertz?: number | null;
  staticContactDamping?: number | null;
}

/**
 * 2D rigid-body physics on Margo's own 2D kernel as a Margo Engine plugin. Steps a fixed timestep with an accumulator
 * and writes interpolated poses to sprites. Y is down, like sprites; angles are radians, clockwise on screen.
 */
export class Physics2D implements EnginePlugin, BodyOwner2D {
  readonly name: string;
  /** Metres per world unit. */
  readonly scale: number;
  fixedTimestep: number;
  maxSubsteps: number;
  interpolate: boolean;
  timeScale: number;
  paused: boolean;
  /** Fixed steps taken since creation. */
  stepCount = 0;
  /** The kernel and this world's handle in it. @internal */
  readonly kernel: Kernel;
  /** @internal */
  handle: number;
  private engine: EngineKernel | null = null;
  private accumulator = 0;
  private lastAlpha = 1;
  private disposed = false;
  private readonly bodies = new Set<Body2D>();
  private movers: Body2D[] | null = null;
  private readonly byShape = new Map<number, Collider2D>();
  private nextColliderUid = 1;
  private readonly touchingPairs = new Map<string, { count: number; sensor: boolean; a: Collider2D; b: Collider2D }>();
  private readonly carriedPairs = new Map<string, { sensor: boolean; a: Collider2D; b: Collider2D }>();
  private readonly joints = new Set<Joint2D>();
  private readonly controllers = new Set<CharacterController2D>();
  private readonly listeners = new Map<keyof Physics2DEventMap, Set<(event: never) => void>>();
  private readonly events: Array<[keyof Physics2DEventMap, unknown]> = [];
  /** Joints with a break threshold: force (N) and torque (N m). */
  private readonly breakable = new Map<Joint2D, [number, number]>();
  /** Each gear with the two joints it gears. */
  private gears: Array<[Joint2D, Joint2D, Joint2D]> = [];
  private dispatching = false;
  private syncAlpha = 1;
  private gravityValue: [number, number];

  /**
   * Gets the kernel ready, once per app: compiling it is asynchronous, so `new Physics2D(engine)` can stay synchronous.
   * Later calls resolve at once, calls made during a load share it, and a failed load is tried again by the next call.
   * The kernel's Wasm is a file of its own (`dist/physics2d.wasm`), fetched and compiled while it downloads; `wasm`
   * points at another copy.
   * @example await Physics2D.load();
   * const physics = new Physics2D(engine);
   * @throws AbortError (the signal's reason) when `signal` aborts first.
   * @throws MargoError (`failed`) when the Wasm cannot be fetched or is not this package's build.
   */
  static async load({ signal, wasm, simd }: Physics2DLoadOptions = {}): Promise<void> {
    await solver.load({ wasm, simd }, signal);
  }
  /** Creates the Physics2D on `engine` (preferred over the constructor). */
  static attach(engine: EngineKernel, options: Physics2DOptions = {}): Physics2D {
    return new Physics2D(engine, options);
  }
  /** @throws MargoError (`state`) before {@link Physics2D.load} has finished. */
  constructor(engine: EngineKernel | null, options: Physics2DOptions = {}) {
    const kernel = solver.value;
    if (!kernel)
      throw new MargoError(
        'state',
        'Physics2D is not loaded; call await Physics2D.load() once before new Physics2D().',
      );
    this.kernel = kernel;
    this.name = options.name ?? 'physics2d';
    const ppm = options.pixelsPerMeter ?? 32;
    if (!(ppm > 0) || !Number.isFinite(ppm)) throw new RangeError('pixelsPerMeter must be a finite number above 0');
    this.scale = 1 / ppm;
    const { fixedTimestep: dt = 1 / 60, maxSubsteps: cap = 4 } = options;
    if (!(dt > 0 && dt <= 1)) throw new RangeError(`fixedTimestep must be in (0, 1] seconds, got ${dt}; try 1/60.`);
    if (!Number.isInteger(cap) || cap < 1)
      throw new RangeError(`maxSubsteps must be a positive integer, got ${cap}; try 4.`);
    this.fixedTimestep = dt;
    this.maxSubsteps = cap;
    this.interpolate = options.interpolate ?? true;
    this.timeScale = options.timeScale ?? 1;
    this.paused = options.paused ?? false;
    const g = options.gravity ?? [0, 9.81 * ppm];
    this.checkVec(g, 'Gravity');
    this.gravityValue = [g[0], g[1]];
    this.handle = kernel.ok(kernel.exports.world_create(g[0] * this.scale, g[1] * this.scale));
    if (engine)
      try {
        engine.use(this);
      } catch (error) {
        this.dispose();
        throw error;
      }
  }
  private checkVec(value: unknown, label: string): asserts value is Vec2D {
    const v = value as ArrayLike<number> | null;
    if (!v || v.length !== 2 || !Number.isFinite(v[0]) || !Number.isFinite(v[1]))
      throw new TypeError(`${label} must be two finite numbers [x, y]; fix the value.`);
  }
  private live(): void {
    if (this.disposed) throw new MargoError('disposed', 'Physics2D is disposed; create a new Physics2D.');
  }

  get isDisposed(): boolean {
    return this.disposed;
  }
  /** World units per second squared. */
  get gravity(): [number, number] {
    return [this.gravityValue[0], this.gravityValue[1]];
  }
  set gravity(value: Vec2D) {
    this.live();
    this.checkVec(value, 'Gravity');
    // The kernel wakes sleeping bodies, so they do not float in the old field.
    this.kernel.ok(this.kernel.exports.world_set_gravity(this.handle, value[0] * this.scale, value[1] * this.scale));
    this.gravityValue = [value[0], value[1]];
  }
  /** Interpolation factor used by the last `update`: leftover time over the step length, 0..1. */
  get alpha(): number {
    return this.lastAlpha;
  }
  get bodyCount(): number {
    return this.bodies.size;
  }
  /**
   * How long the phases of the last step took, in milliseconds, as Rapier's `timingStep` and its siblings do: `step` is the whole of
   * it, then `begin` (kinematic targets are read), `broad` phase, `narrow` phase, `islands`, `solver`, `ccd` and `events`. The phases
   * add up to `step`, bar the clock's own calls. `assembly` (contact rows built), `resolution` (warm start and passes), `update`
   * (velocities and poses moved) and `writeback` (results put in the bodies) split `solver`, and `ccdBroad`, `ccdToi` and
   * `ccdSolver` split `ccd`; those seven are sums over the substeps and the bodies. All zero before the first step. A reading is
   * no part of the world: a snapshot and the replay hash leave it out.
   */
  get timing(): {
    step: number;
    begin: number;
    broad: number;
    narrow: number;
    islands: number;
    solver: number;
    ccd: number;
    events: number;
    assembly: number;
    resolution: number;
    update: number;
    writeback: number;
    ccdBroad: number;
    ccdToi: number;
    ccdSolver: number;
  } {
    this.live();
    const { kernel, handle } = this,
      read = (phase: number): number => kernel.exports.world_timing(handle, phase);
    return {
      step: read(0),
      begin: read(1),
      broad: read(2),
      narrow: read(3),
      islands: read(4),
      solver: read(5),
      ccd: read(6),
      events: read(7),
      assembly: read(8),
      resolution: read(9),
      update: read(10),
      writeback: read(11),
      ccdBroad: read(12),
      ccdToi: read(13),
      ccdSolver: read(14),
    };
  }
  /**
   * How much work the last step did, as whole numbers: the awake bodies, the islands with an awake body in them (a fixed body is
   * no island, and a sleeping one is no work), the broad phase's boxes compared and pairs kept, the manifolds built, the manifold
   * points that started cold, the contacts solved and how many of their two-point solves took the block or went one point at a
   * time, the colours the contacts took and the contacts in none, the joints solved as trees, the events, and the steps taken in
   * all. They are counts of work, not of time, so they are the same on every machine for the same inputs.
   */
  get counts(): {
    awake: number;
    islands: number;
    boxesCompared: number;
    pairs: number;
    manifolds: number;
    coldPoints: number;
    contactsSolved: number;
    blockSolves: number;
    sequentialSolves: number;
    colours: number;
    uncoloured: number;
    treeJoints: number;
    events: number;
    steps: number;
  } {
    this.live();
    const { kernel } = this;
    const count = kernel.ok(kernel.exports.world_counts(this.handle));
    const read = kernel.io(count).u;
    return {
      awake: read[0],
      islands: read[1],
      boxesCompared: read[2],
      pairs: read[3],
      manifolds: read[4],
      coldPoints: read[5],
      contactsSolved: read[6],
      blockSolves: read[7],
      sequentialSolves: read[8],
      colours: read[9],
      uncoloured: read[10],
      treeJoints: read[11],
      events: read[12],
      steps: read[13],
    };
  }
  /**
   * The solver's settings, with the names `Physics.setSolver` has in 3D: `substeps` a step, `iterations` (pushing passes,
   * each followed by as many relaxing ones) a substep, the contact spring `contactHertz` and `contactDamping`, how fast a depth is
   * pushed out at most (`contactMaxPush`), the approach speed under which a contact does not bounce (`restitutionThreshold`), the
   * speed and time under which a body may sleep (`sleepThreshold`, `sleepTime`) and whether it may (`canSleep`), `blockSolver`,
   * the joint spring (`jointHertz`, `jointDamping`, `jointMaxPush`) and `jointGeometricStiffness`, the continuous-collision
   * settings, `warmStart`, `allowedPenetration`, `predictionDistance` and the contact spring for fixed bodies
   * (`staticContactHertz`, `staticContactDamping`, null when it follows the contact spring). Speeds are in world units a second.
   * Defaults are what a new world reads.
   */
  get solver(): Required<Physics2DSolverOptions> {
    this.live();
    const { kernel } = this;
    const read = kernel.io(kernel.ok(kernel.exports.world_settings(this.handle))).f;
    const out: Record<string, number | boolean | null> = {};
    SOLVER_SETTINGS.forEach(([name, kind], at) => {
      out[name] =
        kind === 'flag'
          ? read[at] !== 0
          : kind === 'spring' && read[at] === -1
            ? null
            : scaled(kind)
              ? read[at]! / this.scale
              : read[at]!;
    });
    return out as Required<Physics2DSolverOptions>;
  }
  /**
   * Changes the solver's settings; a name left out keeps its value, and nothing changes when one is refused.
   * @throws RangeError for a count that is not a whole number from 1 to 65535, or a number that is negative or not finite.
   */
  setSolver(options: Physics2DSolverOptions): this {
    this.live();
    const { kernel } = this;
    for (const [name, kind] of SOLVER_SETTINGS) {
      const value = options[name] as number | null | undefined;
      if (kind === 'flag' || value === undefined) continue;
      if (value === null) {
        if (kind === 'spring') continue;
        throw new RangeError(`Solver ${name} must be a number; got null.`);
      }
      const whole = Number.isInteger(value);
      const [valid, wanted, hint] =
        kind === 'count'
          ? [whole && value >= 1 && value <= 65535, 'a whole number from 1 to 65535', 'a count such as 4']
          : kind === 'whole'
            ? [whole && value >= 0 && value <= 65535, 'a whole number from 0 to 65535', '0 for none']
            : kind === 'advances'
              ? [whole && value >= 0 && value <= 4096, 'a whole number from 0 to 4096', 'a count such as 32']
              : kind === 'length'
                ? [
                    value * this.scale >= 1e-7 && value < Infinity,
                    'a finite number of 1e-7 metres or more',
                    'a distance such as 0.005',
                  ]
                : kind === 'share'
                  ? [value >= 0 && value <= 1, 'a number from 0 to 1', '1 for the whole impulse']
                  : kind === 'spring'
                    ? [
                        value >= 0 && value < Infinity,
                        'a finite number of 0 or more, or null',
                        'null for the contact spring',
                      ]
                    : [value >= 0 && value < Infinity, 'a finite number of 0 or more', '0 for none'];
      if (!valid) throw new RangeError(`Solver ${name} must be ${wanted}; got ${value}. Give ${hint}.`);
    }
    SOLVER_SETTINGS.forEach(([name, kind], at) => {
      const value = options[name];
      if (value !== undefined)
        kernel.ok(
          kernel.exports.world_set_setting(
            this.handle,
            at,
            value === null ? -1 : Number(value) * (scaled(kind) ? this.scale : 1),
          ),
        );
    });
    return this;
  }
  /** Every body in the world, in the order they were added. */
  getBodies(): Body2D[] {
    return [...this.bodies];
  }
  /** Every collider in the world, in the order their kernel shapes were made. */
  getColliders(): Collider2D[] {
    return [...new Set(this.byShape.values())].sort((a, b) => a.shapes[0]! - b.shapes[0]!);
  }
  /** How many colliders the world holds. */
  get colliderCount(): number {
    return new Set(this.byShape.values()).size;
  }
  /** Every joint in the world, in the order they were added. */
  getJoints(): Joint2D[] {
    return [...this.joints];
  }
  /** How many joints the world holds. */
  get jointCount(): number {
    return this.joints.size;
  }

  setup(engine: EngineKernel): void {
    this.live();
    if (this.engine && this.engine !== engine)
      throw new MargoError('attached', 'Physics2D is attached to another engine; create one Physics2D per engine.');
    this.engine = engine;
  }
  onPreUpdate(delta: number): void {
    this.update(delta);
  }

  /** Advances the accumulator by `delta` seconds, runs whole fixed steps, then writes interpolated poses to sprites. Returns the number of steps. */
  update(delta: number): number {
    if (this.disposed) return 0;
    if (!Number.isFinite(delta) || delta < 0)
      throw new RangeError(`delta must be a finite, non-negative number of seconds, got ${delta}.`);
    let steps = 0;
    if (!this.paused) {
      const dt = this.fixedTimestep;
      this.accumulator += delta * this.timeScale;
      steps = Math.min(this.maxSubsteps, Math.floor(this.accumulator / dt + 1e-6));
      for (let i = 0; i < steps; i++) this.step();
      // Time past the cap is dropped, so a slow frame cannot snowball into ever more steps.
      this.accumulator = Math.max(0, this.accumulator - steps * dt) % dt;
      this.lastAlpha = this.interpolate ? this.accumulator / dt : 1;
    }
    this.sync();
    return steps;
  }

  /** Runs exactly one fixed step and dispatches its events. Does not touch sprites; call `sync()` to write them. */
  step(): void {
    this.live();
    const dt = this.fixedTimestep;
    this.emit('beforestep', dt);
    if (this.disposed) return;
    const { kernel } = this;
    if (this.hookSet) this.installHooks();
    try {
      kernel.ok(kernel.exports.world_step(this.handle, dt));
    } finally {
      kernel.hooks = null;
    }
    this.stepCount++;
    this.readPoses();
    const outer = this.dispatching,
      events = outer ? [] : this.events;
    this.collectEvents(events);
    this.breakJoints(events);
    if (this.asleep) this.sleepEvents(events);
    this.dispatching = true;
    try {
      for (const [type, event] of events) this.emit(type, event as never);
    } finally {
      this.dispatching = outer;
      events.length = 0;
    }
    this.emit('afterstep', dt);
  }

  /** Reads every moving body's pose in one call. */
  private readPoses(): void {
    const movers = (this.movers ??= [...this.bodies].filter((b) => b.type !== 'fixed'));
    const n = movers.length;
    if (!n) return;
    const { kernel } = this;
    const io = kernel.io(5 * n);
    for (let i = 0; i < n; i++) io.u[i] = movers[i].handle;
    kernel.ok(kernel.exports.body_read_poses(this.handle, n));
    const out = kernel.io(5 * n).f;
    const k = 1 / this.scale;
    for (let i = 0; i < n; i++)
      movers[i].store(out[n + 4 * i], out[n + 4 * i + 1], out[n + 4 * i + 2], out[n + 4 * i + 3], k);
  }

  private pairKey(a: Collider2D, b: Collider2D): string {
    return a.uid < b.uid ? `${a.uid}:${b.uid}` : `${b.uid}:${a.uid}`;
  }

  private pushCollisionEvent(
    into: Array<[keyof Physics2DEventMap, unknown]>,
    colliderA: Collider2D,
    colliderB: Collider2D,
    started: boolean,
    sensor: boolean,
  ): void {
    const type = sensor ? (started ? 'intersectionstart' : 'intersectionend') : started ? 'contactstart' : 'contactend';
    const contact = type === 'contactstart' ? (this.contactPair(colliderA, colliderB) ?? undefined) : undefined;
    into.push([
      type,
      {
        type,
        bodyA: colliderA.body,
        bodyB: colliderB.body,
        colliderA,
        colliderB,
        sensor,
        ...(contact ? { contact } : {}),
      },
    ]);
  }

  private collectEvents(into: Array<[keyof Physics2DEventMap, unknown]>): void {
    const { kernel } = this;
    const count = kernel.ok(kernel.exports.events_read(this.handle));
    if (count) {
      // A copy: a contact's start reads the world's contacts, which writes the same buffer.
      const u = kernel.io(3 * count).u.slice(0, 3 * count);
      for (let i = 0; i < count; i++) {
        const colliderA = this.byShape.get(u[3 * i]),
          colliderB = this.byShape.get(u[3 * i + 1]);
        if (!colliderA || !colliderB || colliderA === colliderB) continue;
        const flags = u[3 * i + 2],
          started = (flags & 3) === 1,
          sensor = (flags & 4) !== 0,
          key = this.pairKey(colliderA, colliderB);
        if (started) {
          if (this.carriedPairs.delete(key)) {
            this.touchingPairs.set(key, { count: 1, sensor, a: colliderA, b: colliderB });
            continue;
          }
          const entry = this.touchingPairs.get(key);
          if (entry) {
            entry.count++;
          } else {
            this.touchingPairs.set(key, { count: 1, sensor, a: colliderA, b: colliderB });
            this.pushCollisionEvent(into, colliderA, colliderB, true, sensor);
          }
        } else {
          const entry = this.touchingPairs.get(key);
          if (entry) {
            entry.count--;
            if (entry.count <= 0) {
              this.touchingPairs.delete(key);
              this.pushCollisionEvent(into, colliderA, colliderB, false, sensor);
            }
          } else if (!this.carriedPairs.has(key)) {
            this.pushCollisionEvent(into, colliderA, colliderB, false, sensor);
          }
        }
      }
    }
    if (this.carriedPairs.size) {
      for (const carried of this.carriedPairs.values())
        this.pushCollisionEvent(into, carried.a, carried.b, false, carried.sensor);
      this.carriedPairs.clear();
    }
    const forces = kernel.ok(kernel.exports.force_events_read(this.handle));
    if (forces) {
      const io = kernel.io(5 * forces);
      for (let i = 0; i < forces; i++) {
        const colliderA = this.byShape.get(io.u[5 * i]),
          colliderB = this.byShape.get(io.u[5 * i + 1]);
        if (!colliderA || !colliderB) continue;
        into.push([
          'contactforce',
          {
            bodyA: colliderA.body,
            bodyB: colliderB.body,
            colliderA,
            colliderB,
            force: io.f[5 * i + 2],
            normal: [io.f[5 * i + 3], io.f[5 * i + 4]],
          },
        ]);
      }
    }
  }

  /** Writes body poses to their sprites, interpolated by `alpha` between the last two steps. */
  sync(alpha = this.lastAlpha): void {
    if (this.disposed) return;
    if (!Number.isFinite(alpha))
      throw new RangeError('Interpolation alpha must be a finite number; pass a value from 0 to 1.');
    this.syncAlpha = this.interpolate ? Math.min(1, Math.max(0, alpha)) : 1;
    for (const body of this.bodies) {
      const sprite = body.sprite;
      if (!sprite || (body.type === 'fixed' && !body.dirty)) continue;
      const p = body.pose,
        t = this.syncAlpha;
      sprite.x = p[0] + (p[3] - p[0]) * t;
      sprite.y = p[1] + (p[4] - p[1]) * t;
      // Shortest way round, so a body crossing +-pi does not spin back.
      let turn = (p[5] - p[2]) % TWO_PI;
      if (turn > Math.PI) turn -= TWO_PI;
      else if (turn < -Math.PI) turn += TWO_PI;
      sprite.rotation = p[2] + turn * t;
      body.dirty = false;
    }
  }

  /**
   * Creates a rigid body, optionally driving `sprite`: each frame the interpolated pose is written to the sprite's
   * `x`, `y` and `rotation`. The body starts at the sprite's position.
   */
  addBody(sprite: SpriteLike | null, options: BodyOptions2D = {}): Body2D {
    this.live();
    const type: BodyType2D = options.type ?? 'dynamic',
      k = this.scale;
    if (!(type in BODY_KIND))
      throw new TypeError(`Unknown body type "${type}"; use dynamic, fixed, kinematicPosition or kinematicVelocity.`);
    const position = options.position ?? [sprite?.x ?? 0, sprite?.y ?? 0];
    this.checkVec(position, 'Body position');
    const rotation = options.rotation ?? sprite?.rotation ?? 0;
    if (!Number.isFinite(rotation)) throw new RangeError('Body rotation must be a finite number of radians');
    const lv = options.linearVelocity ?? [0, 0];
    this.checkVec(lv, 'linearVelocity');
    const dominance = options.dominance ?? 0;
    if (!Number.isInteger(dominance) || dominance < -127 || dominance > 127)
      throw new RangeError(`dominance must be an integer from -127 to 127, got ${dominance}.`);
    const io = this.kernel.io(16);
    io.f.set(
      [
        position[0] * k,
        position[1] * k,
        Math.cos(rotation),
        Math.sin(rotation),
        lv[0] * k,
        lv[1] * k,
        options.angularVelocity ?? 0,
        options.linearDamping ?? 0,
        options.angularDamping ?? 0,
        options.gravityScale ?? 1,
      ],
      0,
    );
    new Int32Array(io.u.buffer, io.u.byteOffset, 16)[10] = dominance;
    const flags = ((options.canSleep ?? true) ? 1 : 0) | (options.lockRotation ? 2 : 0) | (options.ccd ? 4 : 0);
    const handle = this.kernel.ok(this.kernel.exports.body_create(this.handle, BODY_KIND[type], flags));
    const body = new Body2D(this, handle, sprite, type);
    body.userData = options.userData;
    body.turnLocked = options.lockRotation === true;
    body.params = {
      linearDamping: options.linearDamping ?? 0,
      angularDamping: options.angularDamping ?? 0,
      gravityScale: options.gravityScale ?? 1,
      canSleep: options.canSleep ?? true,
      ccd: options.ccd === true,
      dominance,
    };
    if (options.lockTranslation) {
      const lock = options.lockTranslation === true ? [true, true] : options.lockTranslation;
      try {
        body.lockTranslation(lock[0], lock[1]);
      } catch (error) {
        this.kernel.exports.body_remove(this.handle, handle);
        this.bodies.delete(body);
        throw error;
      }
    }
    if (options.softCcd) {
      try {
        body.softCcd = options.softCcd;
      } catch (error) {
        this.removeBody(body);
        throw error;
      }
    }
    if (options.additionalMass) {
      try {
        body.additionalMass = options.additionalMass;
      } catch (error) {
        this.kernel.exports.body_remove(this.handle, handle);
        throw error;
      }
    }
    this.bodies.add(body);
    this.movers = null;
    try {
      let colliders = options.colliders;
      if (colliders === undefined) colliders = fitBox(sprite);
      for (const c of Array.isArray(colliders) ? colliders : colliders ? [colliders as ColliderOptions2D] : [])
        this.addCollider(body, c);
    } catch (error) {
      this.removeBody(body);
      throw error;
    }
    return body;
  }

  /**
   * One fixed body holding the collision of a tile map: tiles with collision shapes (or a `solid: true` property) in
   * the chosen layers. Whole-cell squares merge into outline loops, so a body slides over neighbouring tiles without
   * catching on the seams. The map's top left sits at `options.position`.
   */
  addTileMap(map: TileMapSource, options: TileMapBodyOptions = {}): Body2D {
    const body = this.addBody(null, { type: 'fixed', colliders: [], userData: options.userData });
    try {
      for (const c of tileMapColliders(map, options)) this.addCollider(body, c);
    } catch (error) {
      this.removeBody(body);
      throw error;
    }
    return body;
  }

  /** @internal */
  addCollider(body: Body2D, options: ColliderOptions2D): Collider2D {
    this.live();
    const parts = describeShapes(options, this.scale);
    const ids: number[] = [];
    try {
      const seams: number[] = [];
      for (const d of parts) {
        const made = this.createShapes(body, d);
        ids.push(...made);
        if (d.seam) seams.push(...made);
      }
      // The triangles of a trimesh with fixInternalEdges become one solid for contacts.
      if (seams.length > 1) {
        const { kernel } = this;
        kernel.io(seams.length).u.set(seams, 0);
        kernel.ok(kernel.exports.shapes_join_seams(this.handle, seams.length));
      }
    } catch (error) {
      for (const id of ids) this.kernel.exports.shape_remove(this.handle, id);
      throw error;
    }
    const settings = Uint32Array.from(parts[0].settings);
    const collider = new Collider2D(
      this,
      body,
      ids,
      settings,
      options.offset ?? [0, 0],
      options.rotation ?? 0,
      this.nextColliderUid++,
    );
    collider.described = parts[0];
    collider.options = options;
    // A mass given when the collider is made is its own, as a later setMass is: it holds through a new outline.
    if (options.mass !== undefined) collider.setMass(options.mass);
    if (options.rollingResistance !== undefined) collider.setRollingResistance(options.rollingResistance);
    for (const id of ids) this.byShape.set(id, collider);
    body.colliders.push(collider);
    return collider;
  }
  /** @internal Replaces a collider's kernel shapes in place for multi-shape or non-convex `setShape`. */
  replaceColliderShapes(collider: Collider2D, shape: ShapeOptions2D, parts: Described[]): void {
    this.live();
    const { body } = collider,
      settings = collider.rawSettings,
      ids: number[] = [];
    try {
      const seams: number[] = [];
      for (const d of parts) {
        const made = this.createShapes(body, { ...d, settings });
        ids.push(...made);
        if (d.seam) seams.push(...made);
      }
      if (seams.length > 1) {
        const { kernel } = this;
        kernel.io(seams.length).u.set(seams, 0);
        kernel.ok(kernel.exports.shapes_join_seams(this.handle, seams.length));
      }
    } catch (error) {
      for (const id of ids) this.kernel.exports.shape_remove(this.handle, id);
      throw error;
    }
    // Carry any active collider-pair contacts across the swap so an ongoing touch raises no duplicate start event.
    for (const [key, entry] of this.touchingPairs) {
      if (entry.a === collider || entry.b === collider) {
        this.carriedPairs.set(key, { a: entry.a, b: entry.b, sensor: entry.sensor });
        this.touchingPairs.delete(key);
      }
    }
    // The new outline keeps the collider's rolling resistance.
    const rolling = collider.rollingResistance();
    if (rolling > 0)
      for (const id of ids) this.kernel.ok(this.kernel.exports.shape_set_rolling_resistance(this.handle, id, rolling));
    for (const oldId of collider.shapes) {
      this.byShape.delete(oldId);
      this.kernel.exports.shape_remove(this.handle, oldId);
    }
    collider.shapes.splice(0, collider.shapes.length, ...ids);
    for (const id of ids) this.byShape.set(id, collider);
    collider.described = { ...parts[0], settings };
    if (collider.options) collider.options = { ...collider.options, ...shape } as ColliderOptions2D;
    collider.reapplyMass();
  }
  private createShapes(body: Body2D, d: Described): number[] {
    const { kernel } = this;
    const io = kernel.io(8 + d.geometry.length);
    io.u.set(d.settings, 0);
    io.u.set(d.geometry, 8);
    const count = kernel.ok(kernel.exports.shape_create(this.handle, body.handle, d.kind));
    return Array.from(kernel.io(count).u.subarray(0, count));
  }
  /** @internal */
  removeCollider(collider: Collider2D): void {
    if (collider.isRemoved) return;
    for (const [key, entry] of this.touchingPairs)
      if (entry.a === collider || entry.b === collider) this.touchingPairs.delete(key);
    for (const [key, entry] of this.carriedPairs)
      if (entry.a === collider || entry.b === collider) this.carriedPairs.delete(key);
    for (const id of collider.shapes) {
      this.byShape.delete(id);
      this.kernel.exports.shape_remove(this.handle, id);
    }
    collider.markRemoved();
    const list = collider.body.colliders;
    list.splice(list.indexOf(collider), 1);
  }
  removeBody(body: Body2D): void {
    if (!this.bodies.has(body)) return;
    for (const joint of [...this.joints]) if (joint.bodyA === body || joint.bodyB === body) this.removeJoint(joint);
    for (const controller of [...this.controllers]) if (controller.body === body) controller.dispose();
    for (const collider of body.colliders) {
      for (const [key, entry] of this.touchingPairs)
        if (entry.a === collider || entry.b === collider) this.touchingPairs.delete(key);
      for (const [key, entry] of this.carriedPairs)
        if (entry.a === collider || entry.b === collider) this.carriedPairs.delete(key);
      for (const id of collider.shapes) this.byShape.delete(id);
      collider.markRemoved();
    }
    body.colliders.length = 0;
    this.bodies.delete(body);
    this.movers = null;
    this.kernel.exports.body_remove(this.handle, body.handle);
    body.markRemoved();
  }

  /** The hooks asked about colliders that set `hooks` (see {@link Physics2DHooks}); null for none. */
  get hooks(): Physics2DHooks | null {
    return this.hookSet;
  }
  set hooks(value: Physics2DHooks | null) {
    this.live();
    this.hookSet = value;
    const { kernel } = this;
    kernel.ok(kernel.exports.world_set_hooks(this.handle, value ? 1 : 0));
    this.installHooks();
  }
  private hookSet: Physics2DHooks | null = null;
  /** Points the kernel's page hooks at this world, for the length of a step. */
  private installHooks(): void {
    this.kernel.hooks = this.hookSet
      ? {
          filter: (a, b) => {
            const ca = this.byShape.get(a),
              cb = this.byShape.get(b);
            if (!ca || !cb || !this.hookSet) return true;
            // A pair with a sensor in it is an intersection: it is that filter that is asked, not the contact one.
            const ask = ca.isSensor() || cb.isSensor() ? this.hookSet.filterIntersection : this.hookSet.filterPair;
            return !ask || ask.call(this.hookSet, ca, cb) !== false;
          },
          contact: (a, b, nx, ny, points) => {
            const ca = this.byShape.get(a),
              cb = this.byShape.get(b);
            if (!ca || !cb || !this.hookSet?.modifyContact) return 0;
            const change: ContactChange2D = {
              colliderA: ca,
              colliderB: cb,
              normal: [nx, ny],
              tangent: [ny, -nx],
              points,
              solverActive: true,
            };
            this.hookSet.modifyContact(change);
            let bits = change.solverActive ? 0 : 1;
            const io = this.kernel.current(5);
            if (change.tangentVelocity) {
              io.f[4] = change.tangentVelocity * this.scale;
              bits |= 16;
            }
            if (change.friction !== undefined) {
              io.f[0] = change.friction;
              bits |= 2;
            }
            if (change.restitution !== undefined) {
              io.f[1] = change.restitution;
              bits |= 4;
            }
            if (change.oneWay) {
              io.f[2] = change.oneWay[0];
              io.f[3] = change.oneWay[1];
              bits |= 8;
            }
            return bits;
          },
        }
      : null;
  }

  /** @internal */
  retype(body: Body2D, type: BodyType2D): void {
    this.live();
    if (!(type in BODY_KIND))
      throw new TypeError(`Unknown body type "${type}"; use dynamic, fixed, kinematicPosition or kinematicVelocity.`);
    this.kernel.ok(this.kernel.exports.body_set_kind(this.handle, body.handle, BODY_KIND[type]));
    this.movers = null;
    body.snapshot();
    body.pose.copyWithin(0, 3, 6);
  }

  /**
   * The closest collider to `point`, its closest point and whether `point` is inside it, or null. With `solid` (the default) a point inside
   * a collider projects to itself at distance 0; with `solid` false it projects to the collider's nearest surface point, `inside` still
   * true and `distance` the way to that point (Rapier's `projectPoint(point, solid)`).
   */
  projectPoint(point: Vec2D, filter?: QueryFilter2D, solid = true): ProjectedPoint2D | null {
    this.live();
    this.checkVec(point, 'Point');
    const k = this.scale;
    this.writeFilter(filter);
    const words = this.kernel.io(8);
    words.f.set([point[0] * k, point[1] * k], 4);
    words.u[6] = solid ? 1 : 0;
    const count = this.kernel.ok(this.kernel.exports.project_point(this.handle));
    const out = this.kernel.io(5 * count);
    for (let i = 0; i < count; i++) {
      const base = this.hitOf(out.u[5 * i], filter);
      if (base)
        return {
          ...base,
          point: [out.f[5 * i + 1] / k, out.f[5 * i + 2] / k],
          inside: out.u[5 * i + 4] !== 0,
          distance: out.f[5 * i + 3] / k,
        };
    }
    return null;
  }

  /**
   * Pushes the dynamic bodies around a blast (Box2D's explosion): each circle, capsule and polygon within `radius` plus
   * `falloff` of `position` takes an impulse away from the centre at its nearest point, `impulsePerLength` times the width
   * it shows the blast (its extent across the line to the centre), in full within `radius` and falling linearly to
   * nothing over `falloff`. A shape the centre is inside is pushed through its centre of mass. Segments, chains, voxels
   * and sensors are not pushed. Returns the colliders pushed.
   */
  explode(blast: Explosion2D): Collider2D[] {
    this.live();
    this.checkVec(blast.position, 'Explosion position');
    const falloff = blast.falloff ?? 0;
    for (const [value, name] of [
      [blast.radius, 'radius'],
      [falloff, 'falloff'],
    ] as const)
      if (!(value >= 0 && value < Infinity)) throw new RangeError(`An explosion's ${name} is a finite number of 0 or more; got ${value}.`);
    if (!Number.isFinite(blast.impulsePerLength))
      throw new RangeError(`impulsePerLength must be a finite number; got ${blast.impulsePerLength}.`);
    this.writeFilter(blast.filter);
    const k = this.scale;
    this.kernel.io(9).f.set(
      [blast.position[0] * k, blast.position[1] * k, blast.radius * k, falloff * k, blast.impulsePerLength],
      4,
    );
    const count = this.kernel.ok(this.kernel.exports.explosion(this.handle));
    const out = this.kernel.io(5 * count),
      pushes = Array.from({ length: count }, (_, i) => [out.u[5 * i], ...out.f.subarray(5 * i + 1, 5 * i + 5)]);
    const pushed: Collider2D[] = [];
    for (const [shape, jx, jy, px, py] of pushes) {
      const hit = this.hitOf(shape, blast.filter);
      if (!hit?.collider) continue;
      this.kernel.ok(this.kernel.exports.body_impulse(this.handle, hit.body.handle, jx, jy, 1, px, py));
      pushed.push(hit.collider);
    }
    return pushed;
  }

  /** The bodies with a collider whose bounds meet the box from `min` to `max` (world units). */
  intersectionsWithBox(min: Vec2D, max: Vec2D, filter?: QueryFilter2D): Body2D[] {
    this.live();
    this.checkVec(min, 'Box min');
    this.checkVec(max, 'Box max');
    this.writeFilter(filter);
    const k = this.scale;
    this.kernel.io(8).f.set([min[0] * k, min[1] * k, max[0] * k, max[1] * k], 4);
    const count = this.kernel.ok(this.kernel.exports.aabb_query(this.handle));
    return this.bodiesOf(this.kernel.io(count).u, count, filter);
  }

  /**
   * The contacts the world holds for a collider as of the last step: each with the other collider, the contact normal
   * from `collider` to it, up to two points with their separation (negative: overlapping), the normal impulse of the
   * last substep and whether it pushes (`solverActive`; false for sensors and ignored solver groups) and touches.
   */
  contactPairs(collider: Collider2D): ContactPair2D[] {
    this.live();
    if (collider.isRemoved)
      throw new MargoError('state', 'Collider2D was removed; ask for the contacts of a live collider.');
    const byOther = new Map<Collider2D, ContactPair2D>();
    const k = 1 / this.scale;
    for (const shape of collider.shapes) {
      const count = this.kernel.ok(this.kernel.exports.contacts_of(this.handle, shape));
      const { f, u } = this.kernel.io(W * count);
      for (let i = 0; i < count; i++) {
        const other = this.byShape.get(u[W * i]);
        if (!other || other === collider) continue;
        const flags = u[W * i + 1],
          n = flags >> 2,
          solverActive = (flags & 1) !== 0,
          touching = (flags & 2) !== 0,
          impulse = f[W * i + 10],
          approachSpeed = f[W * i + 11] * k,
          normal: [number, number] = [f[W * i + 2], f[W * i + 3]];
        const points: Array<{ point: [number, number]; distance: number }> = [];
        for (let j = 0; j < n; j++)
          points.push({
            point: [f[W * i + 4 + 3 * j] * k, f[W * i + 5 + 3 * j] * k],
            distance: f[W * i + 6 + 3 * j] * k,
          });
        const existing = byOther.get(other);
        if (!existing) {
          byOther.set(other, {
            collider,
            other,
            normal,
            points,
            impulse,
            approachSpeed,
            solverActive,
            touching,
          });
        } else {
          existing.points.push(...points);
          existing.approachSpeed = Math.max(existing.approachSpeed, approachSpeed);
          if ((!existing.touching && touching) || (touching && impulse > existing.impulse)) existing.normal = normal;
          existing.impulse += impulse;
          existing.solverActive = existing.solverActive || solverActive;
          existing.touching = existing.touching || touching;
        }
      }
    }
    return [...byOther.values()];
  }

  /**
   * The contact between two colliders as of the last step, or null when the world holds none (Rapier's `contact_pair`): the normal
   * from `a` to `b`, up to two points with their separation (negative: overlapping) and the normal impulse. A sensor's overlap is not a
   * contact, so a sensor and what it senses have an {@link Physics2D.intersectionPair} and no contact pair with `solverActive`.
   * @throws MargoError (`state`) for a collider that was removed.
   */
  contactPair(a: Collider2D, b: Collider2D): ContactPair2D | null {
    return this.contactPairs(a).find((pair) => pair.other === b) ?? null;
  }

  /**
   * Whether two colliders overlap with at least one a sensor, as of the last step (Rapier's `intersection_pair`): the overlap that raises
   * `intersectionstart` and `intersectionend`. Two solid colliders never have one, and a sensor and what it senses overlapping is not a contact.
   * @throws MargoError (`state`) for a collider that was removed.
   */
  intersectionPair(a: Collider2D, b: Collider2D): boolean {
    if (!a.isSensor() && !b.isSensor()) return false;
    return this.contactPair(a, b)?.touching ?? false;
  }

  /**
   * The colliders that overlap `collider` with one of the two a sensor, as of the last step: what a sensor currently senses, or the sensors
   * a solid collider is inside (Rapier's `intersection_pairs_with`).
   * @throws MargoError (`state`) for a collider that was removed.
   */
  intersectionPairsWith(collider: Collider2D): Collider2D[] {
    return this.contactPairs(collider)
      .filter((pair) => pair.touching && (collider.isSensor() || pair.other.isSensor()))
      .map((pair) => pair.other);
  }

  /** @internal Holds `body` at its position on the axes picked, with a generic joint to a fixed body no one sees. */
  lockTranslation(body: Body2D, x: boolean, y: boolean): void {
    this.live();
    const { kernel } = this;
    if (body.lockJoint >= 0) {
      kernel.exports.joint_remove(this.handle, body.lockJoint);
      body.lockJoint = -1;
    }
    if (!x && !y) return;
    if (this.anchor < 0) {
      const io = kernel.io(16);
      io.u.fill(0, 0, 16);
      io.f.set([0, 0, 1, 0], 0);
      io.f[9] = 1;
      this.anchor = kernel.ok(kernel.exports.body_create(this.handle, 1, 1));
    }
    kernel.ok(kernel.exports.body_read(this.handle, body.handle));
    const at = kernel.io(11).f;
    const [px, py] = [at[0], at[1]];
    const io = kernel.io(32);
    io.u.fill(0, 0, 32);
    io.u[0] = 5;
    io.f.set([px, py, 0, 0], 1);
    io.f.set([1, 0, 1, 0], 16);
    io.u[24] = (x ? 1 : 0) | (y ? 2 : 0);
    body.lockJoint = kernel.ok(kernel.exports.joint_create(this.handle, this.anchor, body.handle, 0));
  }
  private anchor = -1;

  /** Joins two bodies. Anchors are in each body's local space, world units. */
  addJoint(bodyA: Body2D, bodyB: Body2D, options: JointOptions2D): Joint2D {
    this.live();
    if (!this.bodies.has(bodyA) || !this.bodies.has(bodyB))
      throw new MargoError('state', 'Both joint bodies must belong to this Physics2D and not be removed.');
    // A target joint holds its target as body A's anchor, in A's frame.
    // A pulley's length defaults to its two strands' lengths now.
    const strand = (body: Body2D, anchor: Vec2D | undefined, ground: Vec2D) => {
      const [x, y] = worldOf(body, anchor?.[0] ?? 0, anchor?.[1] ?? 0);
      return Math.hypot(x - ground[0], y - ground[1]);
    };
    const gear = options.type === 'gear' ? this.gearSides(bodyA, bodyB, options.jointA, options.jointB) : undefined;
    const written =
      gear !== undefined
        ? { ...options, anchorA: gear.anchorA, anchorB: gear.anchorB }
        : options.type === 'target'
        ? { ...options, anchorA: localTo(bodyA, options.target[0], options.target[1]) }
        : options.type === 'distance' && options.length === undefined
          ? (() => {
              const [ax, ay] = worldOf(bodyA, options.anchorA?.[0] ?? 0, options.anchorA?.[1] ?? 0),
                [bx, by] = worldOf(bodyB, options.anchorB?.[0] ?? 0, options.anchorB?.[1] ?? 0);
              return { ...options, length: Math.hypot(bx - ax, by - ay) };
            })()
        : options.type === 'pulley' && options.length === undefined
          ? {
              ...options,
              length:
                strand(bodyA, options.anchorA, options.groundA) +
                (options.ratio ?? 1) * strand(bodyB, options.anchorB, options.groundB),
            }
          : options;
    const unit = writeJoint(this.kernel, written, this.scale);
    if (gear !== undefined && options.type === 'gear') {
      const ratio = options.ratio ?? 1;
      if (!Number.isFinite(ratio) || ratio === 0) throw new RangeError(`A gear ratio is a finite number other than 0; got ${ratio}.`);
      // The ratio in kernel units: a prismatic side's travel is k times its world units.
      this.kernel.io(32).f.set([...gear.axisA, ...gear.axisB, ...gear.groundA, (ratio * gear.unitA) / gear.unitB, ...gear.groundB], 14);
    }
    const handle = this.kernel.ok(
      this.kernel.exports.joint_create(this.handle, bodyA.handle, bodyB.handle, options.collide === true ? 1 : 0),
    );
    const joint = new Joint2D(
      this.kernel,
      this.handle,
      handle,
      bodyA,
      bodyB,
      options.type,
      unit,
      (j) => this.removeJoint(j),
      this.scale,
      written,
    );
    this.joints.add(joint);
    if (options.type === 'gear') this.gears.push([joint, options.jointA, options.jointB]);
    const breakForce = options.breakForce ?? Infinity,
      breakTorque = options.breakTorque ?? Infinity;
    if (!(breakForce > 0) || !(breakTorque > 0))
      throw new RangeError('breakForce and breakTorque are above 0 (N, N m); leave them out for a joint that holds.');
    if (breakForce < Infinity || breakTorque < Infinity) this.breakable.set(joint, [breakForce, breakTorque]);
    return joint;
  }

  /** Removes each breakable joint that held body B past its threshold this step, and reports it. */
  private breakJoints(into: Array<[keyof Physics2DEventMap, unknown]>): void {
    for (const [joint, [most, turn]] of this.breakable) {
      if (joint.isRemoved) {
        this.breakable.delete(joint);
        continue;
      }
      const [fx, fy, torque] = joint.reaction();
      if (Math.hypot(fx, fy) <= most && Math.abs(torque) <= turn) continue;
      this.breakable.delete(joint);
      this.removeJoint(joint);
      into.push(['jointbreak', { joint, force: [fx, fy], torque }]);
    }
  }
  removeJoint(joint: Joint2D): void {
    if (!this.joints.delete(joint)) return;
    joint.free();
    // A gear goes with either joint it gears.
    const gone = this.gears.filter(([gear, a, b]) => gear === joint || a === joint || b === joint);
    if (gone.length === 0) return;
    this.gears = this.gears.filter((g) => !gone.includes(g));
    for (const [gear] of gone) this.removeJoint(gear);
  }

  /** A gear's two sides from the joints it gears: each joint's carrier is fixed and holds this gear's body. */
  private gearSides(bodyA: Body2D, bodyB: Body2D, jointA: Joint2D, jointB: Joint2D) {
    const side = (joint: Joint2D, body: Body2D, name: string) => {
      const spec = joint.spec;
      if (!this.joints.has(joint) || spec === undefined)
        throw new MargoError('state', `${name} must be a joint of this Physics2D and not removed.`);
      if (spec.type !== 'revolute' && spec.type !== 'prismatic')
        throw new TypeError(`${name} is a ${spec.type} joint; a gear gears revolute and prismatic joints.`);
      if (joint.bodyB !== body)
        throw new TypeError(`${name}'s body B must be the gear's own body ${name === 'jointA' ? 'A' : 'B'}.`);
      const carrier = joint.bodyA;
      if (carrier.type !== 'fixed')
        throw new TypeError(`${name}'s body A (its carrier) must be a fixed body; a gear on a moving carrier is not supported.`);
      const anchor: Vec2D = spec.anchorB ?? [0, 0],
        k = this.scale;
      if (spec.type === 'revolute') return { anchor, axis: [0, 0], ground: [0, 0], unit: 1 };
      const [ax, ay] = spec.axis,
        length = Math.hypot(ax, ay),
        r = carrier.rotation,
        [gx, gy] = worldOf(carrier, spec.anchorA?.[0] ?? 0, spec.anchorA?.[1] ?? 0);
      return {
        anchor,
        axis: [(Math.cos(r) * ax - Math.sin(r) * ay) / length, (Math.sin(r) * ax + Math.cos(r) * ay) / length],
        ground: [gx * k, gy * k],
        unit: k,
      };
    };
    const a = side(jointA, bodyA, 'jointA'),
      b = side(jointB, bodyB, 'jointB');
    return {
      anchorA: a.anchor,
      anchorB: b.anchor,
      axisA: a.axis,
      axisB: b.axis,
      groundA: a.ground,
      groundB: b.ground,
      unitA: a.unit,
      unitB: b.unit,
    };
  }

  /**
   * Joins bodies into a tree of one-degree-of-freedom joints hanging from `root` and gives the whole its joint space: see
   * {@link Articulation2D}. `links` come parent before child.
   */
  addArticulation(root: Body2D, links: readonly ArticulationLink2D[]): Articulation2D {
    this.live();
    if (!this.bodies.has(root))
      throw new MargoError('state', 'The root must be a body of this Physics2D and not removed.');
    for (const link of links)
      if (!this.bodies.has(link.body))
        throw new MargoError('state', 'Every link body must belong to this Physics2D and not be removed.');
    return new Articulation2D(this, root, links);
  }

  /** A character controller for a kinematic position body that has a collider. */
  createCharacterController(body: Body2D, options: CharacterOptions2D = {}): CharacterController2D {
    this.live();
    if (body.type !== 'kinematicPosition')
      throw new TypeError(
        "Character bodies must be 'kinematicPosition'; add the body with {type: 'kinematicPosition'}.",
      );
    const controller = new CharacterController2D(this, body, options, (c) => this.controllers.delete(c));
    this.controllers.add(controller);
    return controller;
  }

  /** @internal The kernel's query filter words for `filter`, written at word 0 of the buffer. */
  writeFilter(f: QueryFilter2D = {}): void {
    const io = this.kernel.io(4);
    io.u[0] = f.groups ?? 0xffffffff;
    io.u[1] =
      (f.excludeSensors ? 1 : 0) | (f.excludeFixed ? 2 : 0) | (f.excludeKinematic ? 4 : 0) | (f.excludeDynamic ? 8 : 0);
    io.u[2] = NONE;
    io.u[3] = f.exclude && this.bodies.has(f.exclude) ? f.exclude.handle : NONE;
  }
  private hitOf(shape: number, filter: QueryFilter2D | undefined): Hit2D | null {
    const collider = this.byShape.get(shape);
    if (!collider || collider === filter?.excludeCollider) return null;
    const body = collider.body;
    if (filter?.predicate && filter.predicate(body, collider) === false) return null;
    return { body, sprite: body.sprite, collider };
  }

  /** First collider along a ray from `origin` in `direction` (any length), or null. */
  raycast(origin: Vec2D, direction: Vec2D, options: RaycastOptions2D = {}): CastHit2D | null {
    return this.rayHits(origin, direction, options, true)[0] ?? null;
  }

  /**
   * Every collider a ray meets, nearest first (ties by collider order), each with its point, normal and distance: Rapier's
   * `intersections_with_ray`. A collider of several shapes appears once per shape the ray meets.
   * @throws RangeError for an origin or direction that is not two finite numbers, or a zero direction.
   */
  raycastAll(origin: Vec2D, direction: Vec2D, options: RaycastOptions2D = {}): CastHit2D[] {
    return this.rayHits(origin, direction, options, false);
  }

  private rayHits(origin: Vec2D, direction: Vec2D, options: RaycastOptions2D, first: boolean): CastHit2D[] {
    this.live();
    this.checkVec(origin, 'Ray2D origin');
    this.checkVec(direction, 'Ray2D direction');
    const length = Math.hypot(direction[0], direction[1]);
    if (!(length > 0)) throw new RangeError('Ray2D direction must not be zero; pass a direction such as [0, 1].');
    const k = this.scale,
      dx = direction[0] / length,
      dy = direction[1] / length;
    this.writeFilter(options);
    const io = this.kernel.io(16);
    io.f.set([origin[0] * k, origin[1] * k, dx, dy, Math.min((options.maxDistance ?? 1e9) * k, 3e38)], 4);
    io.u[9] = (options.solid ?? true) ? 1 : 0;
    const count = this.kernel.ok(this.kernel.exports.ray_cast(this.handle));
    const out = this.kernel.io(4 * count),
      hits: CastHit2D[] = [];
    for (let i = 0; i < count; i++) {
      const base = this.hitOf(out.u[4 * i], options);
      if (!base) continue;
      const d = out.f[4 * i + 1] / k;
      hits.push({
        ...base,
        distance: d,
        point: [origin[0] + dx * d, origin[1] + dy * d],
        normal: [out.f[4 * i + 2] + 0, out.f[4 * i + 3] + 0],
      });
      if (first) break;
    }
    return hits;
  }

  /** The bodies with a collider containing `point`. */
  overlapPoint(point: Vec2D, filter?: QueryFilter2D): Body2D[] {
    this.live();
    this.checkVec(point, 'Point');
    this.writeFilter(filter);
    this.kernel.io(8).f.set([point[0] * this.scale, point[1] * this.scale], 4);
    const count = this.kernel.ok(this.kernel.exports.point_query(this.handle));
    return this.bodiesOf(this.kernel.io(count).u, count, filter);
  }
  private bodiesOf(shapes: Uint32Array, count: number, filter: QueryFilter2D | undefined): Body2D[] {
    const found = new Set<Body2D>();
    for (let i = 0; i < count; i++) {
      const hit = this.hitOf(shapes[i], filter);
      if (hit) found.add(hit.body);
    }
    return [...found];
  }

  /** The bodies with a collider overlapping `shape` (a box, circle, capsule or convex polygon) placed at `position`. */
  overlapShape(shape: ShapeOptions2D, position: Vec2D, rotation = 0, filter?: QueryFilter2D): Body2D[] {
    this.live();
    this.checkVec(position, 'Shape2D position');
    const d = this.queryShape(shape);
    this.writeFilter(filter);
    const io = this.kernel.io(8 + d.geometry.length);
    io.f.set([position[0] * this.scale, position[1] * this.scale, Math.cos(rotation), Math.sin(rotation)], 4);
    io.u.set(d.geometry, 8);
    const count = this.kernel.ok(this.kernel.exports.shape_overlap(this.handle, d.kind));
    return this.bodiesOf(this.kernel.io(count).u, count, filter);
  }

  private queryShape(shape: ShapeOptions2D): Described {
    const d = describeShape(shape, this.scale);
    if (d.kind > 4 || !d.convex)
      throw new RangeError(
        'A query shape must be a box, circle, capsule, segment or a convex polygon of at most 8 points.',
      );
    return d;
  }

  /** Slides `shape` from `position` along `direction` for up to `maxDistance` and reports the first collider it meets. */
  castShape(
    shape: ShapeOptions2D,
    position: Vec2D,
    direction: Vec2D,
    maxDistance: number,
    filter?: QueryFilter2D,
    rotation = 0,
    options: ShapeCastOptions2D = {},
  ): ShapeCastHit2D | null {
    this.live();
    this.checkVec(position, 'Shape2D position');
    this.checkVec(direction, 'Shape2D direction');
    if (options.targetDistance !== undefined && !(options.targetDistance >= 0 && options.targetDistance < Infinity))
      throw new RangeError(`targetDistance must be a finite number of 0 or more; got ${options.targetDistance}.`);
    const length = Math.hypot(direction[0], direction[1]);
    if (!(length > 0)) throw new RangeError('Shape2D direction must not be zero; pass a direction such as [0, 1].');
    const d = this.queryShape(shape);
    return this.cast(
      d,
      position[0] * this.scale,
      position[1] * this.scale,
      rotation,
      direction[0] / length,
      direction[1] / length,
      maxDistance * this.scale,
      filter,
      options,
    );
  }

  /** @internal A shape cast in metres; the hit is in world units. */
  cast(
    d: Described,
    x: number,
    y: number,
    angle: number,
    dx: number,
    dy: number,
    max: number,
    filter?: QueryFilter2D,
    options: ShapeCastOptions2D = {},
  ): ShapeCastHit2D | null {
    this.writeFilter(filter);
    const io = this.kernel.io(13 + d.geometry.length);
    io.f.set(
      [x, y, Math.cos(angle), Math.sin(angle), dx, dy, Math.min(max, 3e38), (options.targetDistance ?? 0) * this.scale],
      4,
    );
    io.u[12] = options.stopAtPenetration === false ? 0 : 1;
    io.u.set(d.geometry, 13);
    const count = this.kernel.ok(this.kernel.exports.shape_cast(this.handle, d.kind));
    const out = this.kernel.io(9 * count);
    const k = 1 / this.scale;
    for (let i = 0; i < count; i++) {
      const base = this.hitOf(out.u[9 * i], filter);
      if (!base) continue;
      const f = out.f;
      const gap = f[9 * i + 8]! * k;
      const distance = f[9 * i + 1]! * k;
      return {
        ...base,
        distance,
        point: [f[9 * i + 4]! * k, f[9 * i + 5]! * k],
        normal: [0 - f[9 * i + 6]!, 0 - f[9 * i + 7]!],
        witnessA: [f[9 * i + 2]! * k, f[9 * i + 3]! * k],
        witnessB: [f[9 * i + 4]! * k, f[9 * i + 5]! * k],
        normalA: [f[9 * i + 6]!, f[9 * i + 7]!],
        normalB: [0 - f[9 * i + 6]!, 0 - f[9 * i + 7]!],
        gap,
        status: distance === 0 ? 'penetrating' : 'converged',
      };
    }
    return null;
  }

  /**
   * The world as bytes: bodies, colliders and joints with their velocities, contacts and sleep timers. `restore` puts a
   * world back to it, and a restored world steps bit for bit as the original would have, so it serves rollback netcode,
   * replays and save games. The bytes are only good for this world's own bodies: see {@link Physics2D.restore}.
   */
  snapshot(): Uint8Array {
    this.live();
    const { kernel } = this;
    const length = kernel.ok(kernel.exports.world_snapshot(this.handle));
    const state = kernel.io(Math.ceil(length / 4)).u;
    const bytes = new Uint8Array(state.buffer.slice(state.byteOffset, state.byteOffset + length));
    const bodies = [...this.bodies].map((b) => [b.handle, b.colliders.map((c) => c.shapes)] as const);
    const header = new TextEncoder().encode(
      JSON.stringify({
        gravity: this.gravityValue,
        bodies,
        joints: [...this.joints].map((j) => j.handle),
        extra: [...this.bodies].map((b) => b.additionalMass),
      }),
    );
    const out = new Uint8Array(8 + header.length + bytes.length);
    new DataView(out.buffer).setUint32(0, 0x50443253, true);
    new DataView(out.buffer).setUint32(4, header.length, true);
    out.set(header, 8);
    out.set(bytes, 8 + header.length);
    return out;
  }

  /**
   * Puts the world back to a {@link Physics2D.snapshot}. The bodies, colliders and joints must be the ones that existed
   * when it was taken (none added or removed since; moving, waking and changing them is fine); the interpolation
   * history of every body restarts at the restored pose, and listeners and sprites stay as they are.
   * @throws MargoError (`state`) when bodies, colliders or joints were added or removed since the snapshot.
   * @throws RangeError when `bytes` is not a snapshot of this package.
   */
  restore(bytes: Uint8Array): void {
    this.live();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (
      bytes.byteLength < 8 ||
      view.getUint32(0, true) !== 0x50443253 ||
      8 + view.getUint32(4, true) > bytes.byteLength
    )
      throw new RangeError('Physics2D.restore needs the bytes Physics2D.snapshot returned.');
    const headerLength = view.getUint32(4, true);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLength))) as {
      gravity: [number, number];
      bodies: Array<[number, number[][]]>;
      joints: number[];
      extra: number[];
    };
    const now = JSON.stringify([...this.bodies].map((b) => [b.handle, b.colliders.map((c) => c.shapes)]));
    if (
      now !== JSON.stringify(header.bodies) ||
      JSON.stringify([...this.joints].map((j) => j.handle)) !== JSON.stringify(header.joints)
    )
      throw new MargoError(
        'state',
        'Physics2D.restore: bodies, colliders or joints were added or removed since the snapshot; restore it before changing them, or take a new snapshot.',
      );
    const state = bytes.subarray(8 + headerLength);
    const { kernel } = this;
    const io = kernel.io(Math.ceil(state.length / 4));
    new Uint8Array(io.u.buffer, io.u.byteOffset, state.length).set(state);
    kernel.ok(kernel.exports.world_restore(this.handle, state.length));
    this.gravityValue = [header.gravity[0], header.gravity[1]];
    this.accumulator = 0;
    let index = 0;
    for (const body of this.bodies) {
      body.snapshot();
      body.pose.copyWithin(0, 3, 6);
      body.dirty = true;
      body.restoreAdditionalMass(header.extra[index++] ?? 0);
    }
    this.resyncTouchingPairs();
  }
  private resyncTouchingPairs(): void {
    this.touchingPairs.clear();
    this.carriedPairs.clear();
    for (const [shape, collider] of this.byShape) {
      const count = this.kernel.ok(this.kernel.exports.contacts_of(this.handle, shape));
      const { u } = this.kernel.io(W * count);
      for (let i = 0; i < count; i++) {
        const otherShape = u[W * i];
        if (shape >= otherShape) continue;
        const flags = u[W * i + 1];
        if ((flags & 2) === 0) continue;
        const other = this.byShape.get(otherShape);
        if (!other || other === collider) continue;
        const key = this.pairKey(collider, other);
        const entry = this.touchingPairs.get(key);
        if (entry) entry.count++;
        else
          this.touchingPairs.set(key, {
            count: 1,
            sensor: collider.isSensor() || other.isSensor(),
            a: collider,
            b: other,
          });
      }
    }
  }

  /**
   * Lines that draw the world, in world units: `vertices` holds x1, y1, x2, y2 for each line, `colors` its colour code (0 fixed, 1 awake,
   * 2 sleeping, 3 kinematic, 4 sensor, 5 joint, 6 contact point, 7 contact normal, 8 broad phase box, 9 and 10 a body's x and y axes,
   * 11 and 12 a solver contact's point and normal) and `rgba` its colour. Shapes, joints, contacts and boxes are drawn unless `options` picks
   * parts; `axes` draws each body's two axes at its centre of mass, `solverContacts` the contacts the solver acts on apart from the touching
   * ones. `style` sets colours (red, green, blue, alpha from 0 to 1) by kind, and `filter` leaves out every line of a body it returns false for
   * (its shapes, boxes, axes, joints and contacts).
   */
  debugRender(
    options: {
      shapes?: boolean;
      joints?: boolean;
      contacts?: boolean;
      boxes?: boolean;
      axes?: boolean;
      solverContacts?: boolean;
      style?: DebugStyle2D;
      filter?: (body: Body2D) => boolean;
    } = {},
  ): DebugLines2D {
    this.live();
    const { style, filter, ...parts } = options,
      all = Object.keys(parts).length === 0,
      what =
        (all || parts.shapes ? 1 : 0) |
        (all || parts.joints ? 2 : 0) |
        (all || parts.contacts ? 4 : 0) |
        (all || parts.boxes ? 8 : 0) |
        (parts.axes ? 16 : 0) |
        (parts.solverContacts ? 32 : 0);
    const { kernel } = this;
    const skipped: number[] = [];
    if (filter) for (const body of this.bodies) if (!filter(body)) skipped.push(body.handle);
    kernel.io(Math.max(skipped.length, 1)).u.set(skipped, 0);
    const count = kernel.ok(kernel.exports.debug_lines(this.handle, what, skipped.length));
    const f = kernel.io(5 * count).f;
    const k = 1 / this.scale;
    const vertices = new Float32Array(4 * count),
      colors = new Uint8Array(count),
      rgba = new Float32Array(4 * count);
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < 4; j++) vertices[4 * i + j] = f[5 * i + j] * k;
      colors[i] = f[5 * i + 4];
      rgba.set(style?.[DEBUG_COLOURS[colors[i]!]!] ?? DEBUG_STYLE[DEBUG_COLOURS[colors[i]!]!], 4 * i);
    }
    return { vertices, colors, rgba };
  }

  /** Adds a listener; returns a function that removes it. */
  on<K extends keyof Physics2DEventMap>(type: K, listener: (event: Physics2DEventMap[K]) => void): () => void {
    if (this.disposed) return noop;
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    const own = set;
    own.add(listener as (event: never) => void);
    // Sleep is watched from the first listener on: each dynamic body's sleep now, the change from it reported.
    if ((type === 'sleep' || type === 'wake') && !this.asleep) {
      this.asleep = new Map();
      for (const body of this.bodies) if (body.type === 'dynamic') this.asleep.set(body, body.sleeping);
    }
    return () => {
      own.delete(listener as (event: never) => void);
    };
  }
  /** Each dynamic body's sleep as of the last step, kept while a `sleep` or `wake` listener is on (null otherwise). */
  private asleep: Map<Body2D, boolean> | null = null;
  /** The dynamic bodies whose sleep changed since the last step, as `sleep` and `wake` events. */
  private sleepEvents(into: Array<[keyof Physics2DEventMap, unknown]>): void {
    if (!this.listeners.get('sleep')?.size && !this.listeners.get('wake')?.size) {
      this.asleep = null;
      return;
    }
    const was = this.asleep!;
    for (const body of this.bodies) {
      if (body.type !== 'dynamic') continue;
      const now = body.sleeping,
        before = was.get(body);
      if (before !== undefined && before !== now) into.push([now ? 'sleep' : 'wake', { body }]);
      was.set(body, now);
    }
    for (const body of was.keys()) if (!this.bodies.has(body)) was.delete(body);
  }
  private emit<K extends keyof Physics2DEventMap>(type: K, event: Physics2DEventMap[K]): void {
    this.listeners.get(type)?.forEach(callListener, event);
  }

  dispose(): void {
    if (this.disposed) return;
    const engine = this.engine,
      // The scene this world is in, not the active one: a world in a second scene is disposed while another is active.
      scene = engine && !engine.disposed ? engine.sceneOf(this) : undefined;
    if (scene) {
      // removePlugin calls back into dispose() after unregistering.
      try {
        scene.removePlugin(this.name);
        return;
      } catch {
        /* engine is tearing down; free below */
      }
    }
    for (const controller of [...this.controllers]) controller.dispose();
    for (const joint of [...this.joints]) this.removeJoint(joint);
    for (const body of [...this.bodies]) this.removeBody(body);
    this.listeners.clear();
    this.kernel.exports.world_destroy(this.handle);
    this.disposed = true;
    this.engine = null;
  }
  declare [Symbol.dispose]: () => void;
}
Physics2D.prototype[Symbol.dispose] = Physics2D.prototype.dispose;

function fitBox(sprite: SpriteLike | null): ColliderOptions2D | undefined {
  if (!sprite?.rect) return undefined;
  const w = Math.abs(sprite.rect[2] * (sprite.scaleX ?? 1)),
    h = Math.abs(sprite.rect[3] * (sprite.scaleY ?? 1));
  if (!(w > 0 && h > 0)) return undefined;
  return {
    shape: 'box',
    width: w,
    height: h,
    offset: [(0.5 - (sprite.pivotX ?? 0)) * w, (0.5 - (sprite.pivotY ?? 0)) * h],
  };
}
