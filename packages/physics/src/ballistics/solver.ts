// Exterior ballistics as a solver of the physics framework (BREAK-04): the shots in flight, their air and their wind.
//
// A shot is flown one of two ways. A point mass (`fire`, `fireGun`) is the solver's own: it is stepped by the flight law
// of flight.ts and listed in the `'<id>:shots'` field. A kernel body (`track`: a rigid body with continuous collision,
// DYN-01) stays the kernel's: the kernel moves it, turns it and collides it, and the solver gives it what the kernel
// has no law for, the air's drag at its Mach number and the Earth's turning, through `bodyImpulses`. Over a step of dt the
// drag takes the share c dt / (1 + c dt) of the body's speed through the air (c the drag's rate at the step's start), so
// no step, however long, turns a body round; it is listed in the same field from the kernel's `bodies`.
//
// The wind is ATMO-01's: the `'<id>:samples'` field a BoundaryLayerSolver publishes (rows of velocity, density and
// temperature on a regular grid, X fastest, then Y, then Z), read at the coupling tick and interpolated between its
// samples (trilinear; a shot outside the grid takes the nearest face's wind). The drag acts on the velocity relative to
// it (McCoy 1999, ch. 5).
//
// Terminal ballistics (BREAK-05) is the same solver's, with `impacts`: each step a point mass's path is cast as a ray
// through the kernel's colliders (`Physics.raycast`). Where it strikes a target the Metz law (penetration.ts) says how
// much speed the thickness in its way leaves it, or the glance law (ricochet.ts) that it bounds off; the shot goes on,
// lodges or bounds, the momentum it lost goes to the struck body through `bodyImpulses` (at the point struck, so an
// off-centre hit turns the body), and the strike is written to the `'<id>:impacts'` ring a BreakableSolver reads
// (BREAK-01's contract: point, direction, impulse, energy, area, body row, time, serial). The speeds are taken in the
// struck body's frame. The breakable's `fragments` field is read back, so the pieces of a broken target are struck as
// the stuff they were broken from. A strike that is not square on is stepped through the plank by the glance law's own
// integral, which says whether it bounds off and how the two faces turn a shot that goes through; the speed a shot is
// left with is always the Metz law's along the line. A shot that lodges stays in its row (state 3) and is carried by
// the body it lodged in, which takes its momentum as one body of both masses would.
//
// The `ground` is struck too, with `surface`: where a shot comes down the glance law bounds it off the ground or the
// water (and it flies on, to bound again) or buries it. Every strike, on a body or the ground, is also written to the
// `'<id>:strikes'` ring (`strikes`), the record a renderer or a crater reads: where it went in and came out, the hole
// (Didion's void, penetration.ts), the depth, the energy and the volume thrown aside. A tracked body's collisions are
// the kernel's; the ring lists them from the change of velocity nothing else explains.
//
// Sources: flight.ts and drag.ts (docs/clean-room.md, "Ballistics"). The drag step is the exact solution of
// dv/dt = -k v^2 over the step for a constant k = c / v: it is exact while the drag coefficient holds through the step.
import type {
  FieldDescriptor,
  Port,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from '../world/solver.js';
import { atan2, cos, sin } from '@margoengine/math/pinned';
import type { Physics, RaycastHit } from '../physics.js';
import { rateOf } from '../world/solver.js';
import { BODIES_FIELD, BODY_IMPULSES_FIELD, BODY_WORDS, IMPULSE_WORDS } from '../world/solvers/rigid.js';
import { ballisticsError } from './errors.js';
import { type Medium, type StrikeFidelity, passageTime, penetration, residualSpeed } from './penetration.js';
import type { Plate } from './plate.js';
import { type Passage, passage, ricochet } from './ricochet.js';
import { type Air, FLIGHT_WORDS, type FlightModel, type Shot, airDrag, flightModel, stepFlight } from './flight.js';
import type { BallisticsKernel } from './kernel.js';
import { type Aim, type AimOptions, aim } from './aim.js';
import { type Dispersion, disperse } from './dispersion.js';

type Vec3 = readonly [number, number, number];

/** f64 words of a row of the `'<id>:shots'` field. */
export const SHOT_WORDS = 16;
/**
 * The layout version of the shots field. A row is: 0 the shot's serial (1 and up, rising by one a shot; 0 an empty
 * row), 1 its type (the index into the solver's `shots`), 2-4 its position (m), 5-7 its velocity (m/s), 8 its time of
 * flight (s; while it waits, the world time it fires at), 9 its state (1 flying, 2 ended, 3 lodged in a body and
 * carried by it, 4 waiting to be fired at a placed time), 10 the kernel body row that
 * carries it (a tracked body, or the body it lodged in; -1 for a point mass in flight), 11 the length of the path
 * flown (m), 12-14 a lodged shot's place in its body's frame (m), or the change of velocity the solver's push gave a
 * tracked body last step (m/s), 15 its spin (rad/s, positive right-handed: a shot with `Shot.spin` fired from its
 * twist, 0 for a point mass and after it strikes anything).
 */
export const SHOT_LAYOUT = 4;

/** f64 words of a row of the `'<id>:strikes'` ring. */
export const STRIKE_WORDS = 24;
/**
 * The layout version of the strikes ring. A row is: 0 the strike's serial (1 and up; 0 an empty row; strike n is at
 * row `(n - 1) % rows`), 1 the shot's serial, 2 the kind (1 through a body, 2 lodged in it, 3 bounded off it, 4 bounded
 * off the ground, 5 stayed in the ground or went under its water, 6 a tracked body the kernel collided), 3-5 where it
 * struck (m), 6-8 where it left or stopped (m), 9-11 its direction on striking (a unit vector), 12 its striking speed
 * in the struck body's frame (m/s), 13 the speed it was left (m/s), 14 the diameter of the hole's mouth (m: Didion's
 * void at the face; the furrow's width for a bound; 0 in a liquid), 15 the hole's diameter where it left (m, 0 unless
 * it went through), 16 how deep it went along its path (m: the thickness passed, the depth it lodged at, a bound's
 * furrow), 17 the energy it lost (J), 18 the kernel body row struck (-1 for the ground, or not known), 19 the time
 * (s, the world's clock), 20 the volume thrown aside (m^3: the energy over the medium's strength; 0 in a liquid),
 * 21-23 its velocity on leaving (m/s; zeros when it stayed).
 */
export const STRIKE_LAYOUT = 1;

/** f64 words of a row of the `'<id>:impacts'` ring, as BREAK-01's `IMPACT_WORDS`. */
const IMPACT_WORDS = 12;
/** f64 words of a row of a BreakableSolver's fragments field, as BREAK-01's `FRAGMENT_WORDS`. */
const FRAGMENT_WORDS = 16;
// A hair, m: a ray is begun this far back from a face it must find, and a shot leaves a face this far clear of it.
const HAIR = 1e-4;

/** A body the shots strike, and what it is made of. */
export interface Target {
  /** The kernel body (`physics.addBody(...)`, or a breakable's `body`): its `row` is what is kept. */
  readonly body: { readonly row: number };
  /** Its stuff: `OAK`, `MASONRY`, any `medium(...)`. */
  readonly medium: Medium;
  /** The breakable's id (`breakable.id`) when it is one: its pieces, read from the fragments field, are this medium too. */
  readonly breakable?: number;
}

/** ATMO-01's wind as the solver reads it: a BoundaryLayerSolver's `sampleField` and the grid it was added with. */
export interface WindGrid {
  /** The samples field (`'<id>:samples'`). */
  readonly field: FieldDescriptor;
  /** Samples along X, Y and Z. */
  readonly cells: Vec3;
  /** Position of the first sample, m. */
  readonly origin: Vec3;
  /** Step between samples, m, above 0. */
  readonly spacing: Vec3;
}

/** What a {@link BallisticsSolver} is built with. */
export interface BallisticsOptions {
  /** The kinds of shot it flies: a row's type is an index into this list. 1 to 256 of them. */
  readonly shots: readonly Shot[];
  /** Rows of the shots field: the most shots in flight at once, 1 to 65,536 (default 256). */
  readonly capacity?: number;
  /** The air: altitude, sea-level temperature, the Earth's turning and a wind used where no `wind` grid is read. */
  readonly air?: Air;
  /** ATMO-01's wind field. Default none: the `air`'s wind. */
  readonly wind?: WindGrid;
  /** A point mass ends when it falls below this height, m, at the place it crossed. Default none: it flies on. */
  readonly ground?: number;
  /**
   * What the `ground` is: `WATER`, `SEA_WATER`, `SETTLED_EARTH`, any medium. With it a shot that comes down bounds off
   * by the glance law and flies on, or buries (it ends there). Default none: a shot ends where it crosses the ground.
   */
  readonly surface?: Medium;
  /**
   * Rows of the `'<id>:strikes'` ring, 1 to 65,536: every strike on a body, the ground, or of a tracked body, as a
   * record (see {@link STRIKE_LAYOUT}). The ring must hold the strikes of one step. Default 0: no record is kept.
   */
  readonly strikes?: number;
  /**
   * True in a world with a RigidSolver (added before this solver) whose bodies it may `track`: it then reads `bodies`
   * and adds to `bodyImpulses`. Default false: point masses only.
   */
  readonly bodies?: boolean;
  /**
   * Rows of the `'<id>:impacts'` ring, 1 to 65,536: with it (and `bodies: true`) point masses strike the world's
   * colliders, and each strike is written for a BreakableSolver to read (`impactsField`). The ring must hold the
   * strikes of one step. Default 0: shots pass through everything but the `ground`.
   */
  readonly impacts?: number;
  /**
   * A BreakableSolver's `fragmentsField`: the pieces of a broken target are struck as the target's medium. Default
   * none: a piece is struck only if it is itself a target (or by `otherwise`).
   */
  readonly fragments?: FieldDescriptor;
  /**
   * The side of the world's origin cells, m: `PhysicsWorld.cellSize` (default 4,096). The solver steps in its own cell's
   * frame and reads a wind grid published in another cell through the whole-cell difference.
   */
  readonly originCellSize?: number;
  /**
   * A loaded ballistics kernel (`loadBallisticsKernel()` from `@margoengine/physics/ballistics/kernel`): every point
   * mass in flight takes its step's flight in one Rust and Wasm call, two shots to a SIMD pair and on the kernel's
   * threads, the wind grid read in Rust, every bit as without it (`kernel.workCounts()` counts its work). A strike's
   * glance (`ricochet`, `passage`) is worked in the kernel too (`kernel.strikeWorkCounts()`); the closed-form laws, the
   * casts, the rest of the step and a tracked body stay here. The caller keeps and closes it. Default none: every step in
   * TypeScript. An `air` wind function needs a `wind` grid with it, or it is refused.
   */
  readonly kernel?: BallisticsKernel;
  /**
   * Which tier works every strike (`StrikeFidelity`): `'high'`, the default, each strike kind's full law (a plate's
   * cavity law, in the kernel when the solver has one); `'fast'`, its closed form (the glance law's quadrature of a
   * sixteenth of the evaluations).
   */
  readonly fidelity?: StrikeFidelity;
}

/** What `world.add(solver, params)` takes: nothing without `impacts`; with it, the Physics and the targets. */
export interface BallisticsParams {
  /** The Physics the world's RigidSolver steps: its colliders are what the shots strike. Needed with `impacts`. */
  readonly physics?: Physics;
  /** The bodies shots strike and their media. A body not listed is flown through, unless `otherwise` is given. */
  readonly targets?: readonly Target[];
  /** The medium of every body not listed in `targets`. Default none: shots fly through them. */
  readonly otherwise?: Medium;
}

/** How `BallisticsSolver.strikeAt` aims: `aim`'s options, and a gun's dispersion about the aimed round. */
export interface StrikeAtOptions extends AimOptions {
  /** Spreads of the gun (`M855_M4`, say): the round leaves turned by its jump, as `disperse` turns it (default none). */
  readonly dispersion?: Dispersion;
  /** The dispersion's seed, 0 to 2^32 - 1 (default 0). */
  readonly seed?: number;
  /** The dispersed round's number, 0 to 2^53 (default the shot's serial). */
  readonly round?: number;
}

/** A strike placed by `BallisticsSolver.strikeAt`: the shot's serial, the aim it was laid with and when it fires. */
export interface PlacedStrike {
  /** The shot's serial, as `fire` returns it. */
  readonly serial: number;
  /** The firing solution to the target (its `time` the time of flight, s). */
  readonly aim: Aim;
  /** The world time it fires at, s: the strike's time less the time of flight. */
  readonly fires: number;
}

/** The work of one kind of strike in a step (`BallisticsSolver.strikeWork`). */
export interface StrikeWork {
  /** Strikes of the kind the step took. */
  readonly strikes: number;
  /** Steps of the glance law (`ricochet`, `passage`) they took; the Metz law is closed form and takes none. */
  readonly steps: number;
  /** Casts through the struck body's colliders: one along the line, one more for each collider it meets. */
  readonly rays: number;
}

/** A muzzle velocity as a gun gives it: FIRE-05's `fireGun()` result fits. */
export interface MuzzleSpeed {
  /** The shot's speed over the ground as it leaves, m/s. */
  readonly shotVelocity: number;
}

const sound = (m: Medium | undefined): m is Medium =>
  !!m && m.strength >= 0 && m.strength <= 1e10 && m.inertia >= 1 && m.inertia <= 1e5;

const finite3 = (v: ArrayLike<number> | undefined): v is Vec3 =>
  !!v && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);

/**
 * The shots in flight of a physics world. Add it after the BoundaryLayerSolver whose wind it reads and the RigidSolver
 * whose bodies it tracks: `world.add(new BallisticsSolver('ballistics', { shots: [ball] }))`.
 */
export class BallisticsSolver implements Solver<BallisticsParams | undefined> {
  /** The field it publishes: every shot in flight, `SHOT_WORDS` f64 a row (see {@link SHOT_LAYOUT}). */
  readonly shotsField: FieldDescriptor;
  private readonly models: FlightModel[];
  private readonly masses: number[];
  private readonly shots: readonly Shot[];
  private readonly gravity: Vec3;
  private readonly ringRows: number;
  private readonly fragments: FieldDescriptor | null;
  private readonly targets = new Map<number, Medium>();
  private readonly breakables = new Map<number, Medium>();
  private otherwise: Medium | null = null;
  private physics: Physics | null = null;
  private ring: Region | null = null;
  private struck = 0;
  private recorded = 0;
  private record: Region | null = null;
  private readonly strikeRows: number;
  private readonly surface: Medium | null;
  /** The field every strike is recorded in, for a renderer or a crater: `STRIKE_WORDS` f64 a row ({@link STRIKE_LAYOUT}). */
  readonly strikesField: FieldDescriptor;
  /** The field its strikes are written to, for a BreakableSolver: `new BreakableSolver([solver.impactsField])`. */
  readonly impactsField: FieldDescriptor;
  private readonly capacity: number;
  private readonly wind: WindGrid | null;
  private readonly ground: number | null;
  private readonly bodies: boolean;
  private host: SolverHost | null = null;
  private rows: Region | null = null;
  private impulses: Region | null = null;
  private counter: Region | null = null;
  private samples: Float64Array | null = null;
  // The wind grid's frame less the solver's, m: the cell difference times the cell size.
  private readonly windShift: [number, number, number] = [0, 0, 0];
  private readonly originCellSize: number;
  private stepsTaken = 0;
  // The last step's strikes by kind (the strikes ring's 1 to 6): strikes, the law's steps and the casts, three words a kind.
  private readonly tallies = new Uint32Array(21);
  private readonly kernel: BallisticsKernel | null;
  private readonly fidelity: StrikeFidelity;

  /**
   * @param id - the solver's id (default `'ballistics'`).
   * @param options - the kinds of shot, the air and the wind.
   * @throws MargoError (`unsupported`) for a bad option, naming the fix.
   */
  constructor(
    readonly id = 'ballistics',
    options: BallisticsOptions = { shots: [] },
  ) {
    const {
      shots,
      capacity = 256,
      air = {},
      wind,
      ground,
      bodies = false,
      impacts = 0,
      fragments,
      surface,
      strikes = 0,
      originCellSize = 4096,
      kernel,
      fidelity = 'high',
    } = options ?? { shots: [] };
    if (typeof id !== 'string' || !id) throw ballisticsError('A BallisticsSolver needs an id: pass a name.');
    if (!Array.isArray(shots) || shots.length < 1 || shots.length > 256)
      throw ballisticsError('A BallisticsSolver flies the kinds of shot it is given: pass shots, 1 to 256 of them.');
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 65536)
      throw ballisticsError(`Shot capacity is ${capacity}; pass a whole number from 1 to 65,536.`);
    if (
      !(
        Number.isInteger(originCellSize) &&
        originCellSize >= 1 &&
        originCellSize <= 1048576 &&
        (originCellSize & (originCellSize - 1)) === 0
      )
    )
      throw ballisticsError(
        `The originCellSize is ${originCellSize}; pass the world's cellSize, a power of two of metres from 1 to 2^20.`,
      );
    this.originCellSize = originCellSize;
    if (ground !== undefined && !Number.isFinite(ground))
      throw ballisticsError(`The ground is at ${ground}; pass a height in metres, or leave it out.`);
    if (!Number.isSafeInteger(impacts) || impacts < 0 || impacts > 65536)
      throw ballisticsError(
        `The impacts ring has ${impacts} rows; pass a whole number from 1 to 65,536, or leave it out.`,
      );
    if (!Number.isSafeInteger(strikes) || strikes < 0 || strikes > 65536)
      throw ballisticsError(
        `The strikes ring has ${strikes} rows; pass a whole number from 1 to 65,536, or leave it out.`,
      );
    if (surface !== undefined && !sound(surface))
      throw ballisticsError('surface is a medium such as WATER or SETTLED_EARTH; pass one, or leave it out.');
    if (surface !== undefined && ground === undefined)
      throw ballisticsError('A surface is what the ground is made of: pass ground (its height, m) with it.');
    if (impacts > 0 && bodies !== true)
      throw ballisticsError('Impacts push the bodies they strike: make the solver with bodies: true as well.');
    if (
      fragments !== undefined &&
      (!fragments || fragments.kind !== 'particleSet' || !fragments.name.endsWith(':fragments'))
    )
      throw ballisticsError("fragments is a BreakableSolver's fragmentsField; pass it, or leave it out.");
    if (fragments !== undefined && impacts === 0)
      throw ballisticsError("The fragments field is read for strikes: pass impacts (the ring's rows) with it.");
    if (wind !== undefined) {
      if (!wind || !wind.field || wind.field.kind !== 'uniformGrid' || !wind.field.name.endsWith(':samples'))
        throw ballisticsError(
          "wind.field is a BoundaryLayerSolver's sampleField; pass it with the grid it was added with.",
        );
      if (
        !finite3(wind.cells) ||
        !finite3(wind.origin) ||
        !finite3(wind.spacing) ||
        !wind.cells.every((n) => Number.isSafeInteger(n) && n >= 1) ||
        !wind.spacing.every((s) => s > 0)
      )
        throw ballisticsError(
          'A wind grid has whole cells of 1 or more, a finite origin and spacings above 0; pass the grid the BoundaryLayerSolver was added with.',
        );
    }
    this.wind = wind ?? null;
    if (kernel !== undefined && (!kernel || typeof kernel.step !== 'function'))
      throw ballisticsError('kernel is what loadBallisticsKernel() gives; pass one, or leave it out.');
    if (kernel && !wind && typeof air.wind === 'function')
      throw ballisticsError(
        'The ballistics kernel reads a steady wind or the wind grid; pass air.wind as [x, y, z], or a wind grid, or leave the kernel out.',
      );
    this.kernel = kernel ?? null;
    if (fidelity !== 'high' && fidelity !== 'fast')
      throw ballisticsError(`fidelity is ${String(fidelity)}; pass 'high' or 'fast'.`);
    this.fidelity = fidelity;
    // Each kind's flight law, checked once; with a wind grid the law's wind is the grid's, read at each step.
    const sample = (x: number, y: number, z: number, _time: number, out: Float64Array): void =>
      this.windAt(x, y, z, out);
    this.models = shots.map((shot) => flightModel(shot, wind ? { ...air, wind: sample } : air));
    this.masses = shots.map((shot) => shot.mass);
    this.shots = [...shots];
    this.gravity = air.gravity ?? [0, -9.80665, 0];
    this.ringRows = impacts;
    this.strikeRows = strikes;
    this.surface = surface ?? null;
    this.strikesField = {
      name: `${id}:strikes`,
      kind: 'particleSet',
      quantity:
        'strike serial, shot serial, kind, entry, exit, direction, speeds, hole diameters, depth, energy, body row, time, volume and leaving velocity',
      unit: '1, 1, 1, m, m, 1, m/s, m, m, J, 1, s, m^3, m/s',
      centring: 'particle',
    };
    this.fragments = fragments ?? null;
    // BREAK-01's `impactsField(id)`.
    this.impactsField = {
      name: `${id}:impacts`,
      kind: 'particleSet',
      quantity: 'impact point, direction, impulse, energy, contact area, body row, time and serial',
      unit: 'm, 1, N s, J, m^2, 1, s, 1',
      centring: 'particle',
    };
    this.capacity = capacity;
    this.ground = ground ?? null;
    this.bodies = bodies === true;
    this.shotsField = {
      name: `${id}:shots`,
      kind: 'particleSet',
      quantity: 'shot serial, type, position, velocity, flight time, state, body row and path length',
      unit: '1, 1, m, m/s, s, 1, 1, m',
      centring: 'particle',
    };
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => 0,
      fields: [
        { field: this.shotsField, access: 'write' },
        ...(this.bodies
          ? [
              { field: BODIES_FIELD, access: 'read' as const },
              { field: BODY_IMPULSES_FIELD, access: 'accumulate' as const },
            ]
          : []),
        ...(this.wind ? [{ field: this.wind.field, access: 'read' as const }] : []),
        ...(this.ringRows ? [{ field: this.impactsField, access: 'write' as const }] : []),
        ...(this.strikeRows ? [{ field: this.strikesField, access: 'write' as const }] : []),
        ...(this.fragments ? [{ field: this.fragments, access: 'read' as const, optional: true }] : []),
      ],
    };
  }

  init(host: SolverHost, params?: BallisticsParams): void {
    if (this.host) throw ballisticsError('This BallisticsSolver is already in a world; make another.', 'state');
    if (this.ringRows) {
      if (!params?.physics || typeof params.physics.raycast !== 'function')
        throw ballisticsError(
          'A BallisticsSolver with impacts needs the Physics whose colliders its shots strike: world.add(solver, { physics, targets }).',
        );
      for (const target of params.targets ?? []) {
        if (!target || !Number.isSafeInteger(target.body?.row) || target.body.row < 0 || !sound(target.medium))
          throw ballisticsError('A target is { body, medium }: a kernel body and a medium such as OAK or medium(...).');
        this.targets.set(target.body.row, target.medium);
        if (target.breakable !== undefined) this.breakables.set(target.breakable, target.medium);
      }
      if (params.otherwise !== undefined && !sound(params.otherwise))
        throw ballisticsError('otherwise is a medium such as OAK or medium(...); pass one, or leave it out.');
      this.otherwise = params.otherwise ?? null;
      this.physics = params.physics;
      this.ring = host.allocate('ballistics-impacts', this.ringRows * IMPACT_WORDS * 8, 'f64', 1);
    }
    this.host = host;
    this.rows = host.allocate('ballistics-shots', this.capacity * SHOT_WORDS * 8, 'f64', SHOT_LAYOUT);
    if (this.strikeRows)
      this.record = host.allocate('ballistics-strikes', this.strikeRows * STRIKE_WORDS * 8, 'f64', STRIKE_LAYOUT);
    // The serial of the last shot fired, of the last impact written and of the last strike recorded, and the world
    // time the solver last stepped to.
    this.counter = host.allocate('ballistics-serial', 32, 'f64', 3);
    // The rigid solver before this one fixed the body rows.
    if (this.bodies)
      this.impulses = host.allocate('ballistics-impulses', host.bodyRows() * IMPULSE_WORDS * 8, 'f64', 1);
  }

  private live(): SolverHost {
    if (!this.host)
      throw ballisticsError('The BallisticsSolver is not in a world yet; add it with world.add(solver).', 'state');
    return this.host;
  }

  private words(region: Region): Float64Array {
    return new Float64Array(this.live().memory.buffer, region.byteOffset, region.byteLength / 8);
  }

  // The grid's wind at a point: trilinear between samples, the nearest face's outside the grid.
  private windAt(x: number, y: number, z: number, out: Float64Array): void {
    const g = this.wind!,
      s = this.samples;
    out[0] = out[1] = out[2] = 0;
    if (!s) return;
    const p = [x, y, z],
      i0 = [0, 0, 0],
      f = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      const n = g.cells[a]!,
        u = Math.min(Math.max((p[a]! + this.windShift[a]! - g.origin[a]!) / g.spacing[a]!, 0), n - 1),
        i = Math.min(Math.floor(u), Math.max(0, n - 2));
      i0[a] = i;
      f[a] = n > 1 ? u - i : 0;
    }
    const nx = g.cells[0],
      ny = g.cells[1];
    for (let c = 0; c < 8; c++) {
      const dx = c & 1,
        dy = (c >> 1) & 1,
        dz = c >> 2,
        weight = (dx ? f[0]! : 1 - f[0]!) * (dy ? f[1]! : 1 - f[1]!) * (dz ? f[2]! : 1 - f[2]!);
      if (weight === 0) continue;
      const o = (i0[0]! + dx + nx * (i0[1]! + dy + ny * (i0[2]! + dz))) * 5;
      out[0] = out[0]! + weight * s[o]!;
      out[1] = out[1]! + weight * s[o + 1]!;
      out[2] = out[2]! + weight * s[o + 2]!;
    }
  }

  private put(type: number, position: Vec3, velocity: Vec3, body: number, speed = 0): number {
    if (!Number.isSafeInteger(type) || type < 0 || type >= this.models.length)
      throw ballisticsError(
        `Shot type ${type} is not one of the solver's ${this.models.length} shots; pass its index.`,
      );
    if (!finite3(position) || !finite3(velocity))
      throw ballisticsError('A shot needs a finite position (m) and velocity (m/s), three numbers each.');
    const rows = this.words(this.rows!),
      counter = this.words(this.counter!);
    // An empty or ended row first; with none, the row of the shot that has lain lodged the longest.
    let free = -1,
      oldest = -1;
    for (let o = 0; o < rows.length && free < 0; o += SHOT_WORDS) {
      const state = rows[o]! > 0 ? rows[o + 9] : 0;
      if (state === 3 && (oldest < 0 || rows[o]! < rows[oldest]!)) oldest = o;
      if (state !== 1 && state !== 3 && state !== 4) free = o;
    }
    if (free < 0) free = oldest;
    if (free >= 0) {
      const serial = counter[0]! + 1;
      counter[0] = serial;
      const spin = this.models[type]!.spin;
      rows.set(
        [serial, type, ...position, ...velocity, 0, 1, body, 0, 0, 0, 0, spin ? spin.perMetre * speed : 0],
        free,
      );
      return serial;
    }
    throw ballisticsError(
      `All ${this.capacity} shot rows are in flight; make the solver with a larger capacity, or end shots with remove().`,
      'state',
    );
  }

  /**
   * Fires a shot of kind `type` from `position` (m) at `velocity` (m/s), a spinning one with the spin its twist gives
   * that speed; returns its serial. Call it between
   * world steps.
   * @throws MargoError (`unsupported`) for a bad type, position or velocity; (`state`) when every row is in flight.
   */
  fire(type: number, position: Vec3, velocity: Vec3): number {
    return this.put(
      type,
      position,
      velocity,
      -1,
      Math.sqrt(velocity[0] * velocity[0] + velocity[1] * velocity[1] + velocity[2] * velocity[2]),
    );
  }

  /**
   * Fires a point mass as a gun gives it: from `muzzle` along `direction` at the firing's `shotVelocity` (FIRE-05's
   * `fireGun()` result), on top of the gun's own `gunVelocity` (default at rest). Returns its serial.
   * @throws MargoError (`unsupported`) for a speed that is not above 0 or a direction with no length.
   */
  fireGun(type: number, firing: MuzzleSpeed, muzzle: Vec3, direction: Vec3, gunVelocity: Vec3 = [0, 0, 0]): number {
    const speed = firing?.shotVelocity;
    if (!(speed > 0 && Number.isFinite(speed)))
      throw ballisticsError(`A gun's shot leaves at ${speed} m/s; pass a firing whose shotVelocity is above 0.`);
    if (!finite3(direction) || !finite3(gunVelocity))
      throw ballisticsError('A gun needs a finite direction and velocity, three numbers each.');
    const length = Math.sqrt(direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2]);
    if (!(length > 0)) throw ballisticsError('A gun points somewhere: pass a direction with a length.');
    const k = speed / length;
    return this.put(
      type,
      muzzle,
      [gunVelocity[0] + k * direction[0], gunVelocity[1] + k * direction[1], gunVelocity[2] + k * direction[2]],
      -1,
      speed,
    );
  }

  /**
   * Takes a kernel body (row `body` of the world's RigidSolver, a body made with `ccd: true`) as a shot of kind `type`:
   * the kernel goes on moving and colliding it, and the solver adds the air's drag and the Earth's turning to it each
   * step. Returns its serial.
   * @throws MargoError (`state`) in a world with no RigidSolver before this solver; (`unsupported`) for a bad row.
   */
  track(type: number, body: number): number {
    this.live();
    if (!this.impulses)
      throw ballisticsError(
        "Tracking a body needs the world's RigidSolver: add it before the BallisticsSolver, made with bodies: true.",
        'state',
      );
    if (!Number.isSafeInteger(body) || body < 0 || body >= this.impulses.byteLength / 8 / IMPULSE_WORDS)
      throw ballisticsError(`Body row ${body} is not one of the world's body rows; pass body.row of a kernel body.`);
    return this.put(type, [0, 0, 0], [0, 0, 0], body);
  }

  /**
   * Ends shot `serial` (it struck something, say, or lies lodged and is no longer wanted): its row reads state 2 and
   * may be reused. True if it was flying, lodged or waiting to be fired.
   */
  remove(serial: number): boolean {
    const rows = this.words(this.rows!);
    for (let o = 0; o < rows.length; o += SHOT_WORDS)
      if (rows[o] === serial && (rows[o + 9] === 1 || rows[o + 9] === 3 || rows[o + 9] === 4)) {
        rows[o + 9] = 2;
        return true;
      }
    return false;
  }

  /**
   * Fires a point mass as `fire` does, but at world time `at` (s): its row waits (state 4) and the step that holds
   * `at` flies it from `position` for the part of the step after `at`, so a film places a shot to the step's
   * fraction. Returns its serial. A time before the solver's first step fires at that step's start.
   * @throws MargoError (`unsupported`) for a bad type, position, velocity or time; (`state`) for a time the world has
   * passed, or when every row is in use.
   */
  fireAt(type: number, position: Vec3, velocity: Vec3, at: number): number {
    const now = this.clock;
    if (!Number.isFinite(at) || Math.abs(at) > 1e9)
      throw ballisticsError(`A placed shot's time is ${at} s; pass a finite world time, within 1e9 s.`);
    if (at < now)
      throw ballisticsError(
        `A placed shot fires at ${at} s but the world is at ${now} s; pass a time from now on.`,
        'state',
      );
    const serial = this.fire(type, position, velocity),
      rows = this.words(this.rows!);
    for (let o = 0; o < rows.length; o += SHOT_WORDS)
      if (rows[o] === serial) {
        rows[o + 8] = at;
        rows[o + 9] = 4;
      }
    return serial;
  }

  /**
   * Places a strike: lays shot `type` from `muzzle` on `target` at muzzle `speed` (m/s) by `aim` (low arc unless
   * `options.arc`), and fires it so it arrives at world time `at` (s), turned by `options.dispersion` if given. The
   * aim flies the solver's own air; a wind grid the solver reads is not in it.
   * @throws MargoError (`unsupported`) for what `aim`, `disperse` or `fireAt` refuse; (`state`) when the time of
   * flight puts the firing before now (a later strike, a nearer gun or a faster shot fixes it).
   */
  strikeAt(
    type: number,
    muzzle: Vec3,
    target: Vec3,
    at: number,
    speed: number,
    options: StrikeAtOptions = {},
  ): PlacedStrike {
    const model = this.models[type];
    if (!model)
      throw ballisticsError(
        `Shot type ${type} is not one of the solver's ${this.models.length} shots; pass its index.`,
      );
    if (!Number.isFinite(at)) throw ballisticsError(`A placed strike's time is ${at} s; pass a finite world time.`);
    const laid = aim(model, muzzle, target, speed, options),
      fires = at - laid.time;
    if (fires < this.clock)
      throw ballisticsError(
        `A strike at ${at} s takes ${laid.time} s of flight, so it fires at ${fires} s, before the world's ${this.clock} s; place it later, or the gun nearer.`,
        'state',
      );
    const counter = this.words(this.counter!),
      round = options.round ?? counter[0]! + 1,
      velocity = options.dispersion
        ? disperse(laid.velocity, options.dispersion, options.seed ?? 0, round)
        : laid.velocity;
    return { serial: this.fireAt(type, muzzle, velocity, fires), aim: laid, fires };
  }

  /** The world time the solver last stepped to, s (0 before its first step). */
  get clock(): number {
    return this.words(this.counter!)[3]!;
  }

  /** The shots field's rows now, a fresh view (`SHOT_WORDS` a row): read it, do not keep it across steps. */
  shotRows(): Float64Array {
    return this.words(this.rows!);
  }

  /** The impacts ring's rows now, a fresh view (12 f64 a row, BREAK-01's layout; serial 0 an empty row). */
  impactRows(): Float64Array {
    if (!this.ring)
      throw ballisticsError(
        "This BallisticsSolver writes no impacts; make it with impacts (the ring's rows).",
        'state',
      );
    return this.words(this.ring);
  }

  /** Strikes written to the impacts ring since the solver was added to its world. */
  get strikes(): number {
    return this.counter ? this.words(this.counter)[1]! : 0;
  }

  /** The strikes ring's rows now, a fresh view (`STRIKE_WORDS` f64 a row, see {@link STRIKE_LAYOUT}). */
  strikeRecords(): Float64Array {
    if (!this.record)
      throw ballisticsError("This BallisticsSolver keeps no strikes; make it with strikes (the ring's rows).", 'state');
    return this.words(this.record);
  }

  /** Strikes recorded in the strikes ring since the solver was added to its world. */
  get strikesRecorded(): number {
    return this.counter ? this.words(this.counter)[2]! : 0;
  }

  // One row of the strikes ring (its words after the serial), when the solver keeps one.
  private note(row: readonly number[]): void {
    if (!this.record) return;
    if (++this.recorded > this.strikeRows)
      throw ballisticsError(
        `More than ${this.strikeRows} strikes in one step lap the strikes ring; make the solver with more strikes rows.`,
        'state',
      );
    const counter = this.words(this.counter!),
      serial = counter[2]! + 1,
      at = ((serial - 1) % this.strikeRows) * STRIKE_WORDS,
      ring = this.words(this.record);
    counter[2] = serial;
    ring[at] = serial;
    ring.set(row, at + 1);
  }

  // A lodged shot goes where its body goes: its place in the body's frame, turned and moved with the body, and on by
  // the body's velocity there over the step (the bodies field is the step's start).
  private carry(rows: Float64Array, o: number, bodies: Float32Array | null, dt: number): void {
    const at = rows[o + 10]! * BODY_WORDS;
    if (!bodies || at + BODY_WORDS > bodies.length) {
      rows[o + 9] = 2;
      return;
    }
    const x = bodies[at + 3]!,
      y = bodies[at + 4]!,
      z = bodies[at + 5]!,
      w = bodies[at + 6]!;
    // A row no body ever had has no rotation: the body is gone.
    if (x === 0 && y === 0 && z === 0 && w === 0) {
      rows[o + 9] = 2;
      return;
    }
    turn(x, y, z, w, rows[o + 12]!, rows[o + 13]!, rows[o + 14]!);
    const p = [bodies[at]! + spun[0]!, bodies[at + 1]! + spun[1]!, bodies[at + 2]! + spun[2]!],
      a = [p[0]! - bodies[at + 7]!, p[1]! - bodies[at + 8]!, p[2]! - bodies[at + 9]!],
      wx = bodies[at + 13]!,
      wy = bodies[at + 14]!,
      wz = bodies[at + 15]!,
      v = [
        bodies[at + 10]! + wy * a[2]! - wz * a[1]!,
        bodies[at + 11]! + wz * a[0]! - wx * a[2]!,
        bodies[at + 12]! + wx * a[1]! - wy * a[0]!,
      ];
    rows.set([p[0]! + v[0]! * dt, p[1]! + v[1]! * dt, p[2]! + v[2]! * dt, v[0]!, v[1]!, v[2]!], o + 2);
  }

  // A Metz-form law at the solver's tier: a plate's cavity law in the kernel when the solver has one (its integrals are
  // the strike's hot loop), bit for bit the TypeScript function; every other medium's closed form here.
  private metz(law: 'penetration', target: Medium, shot: Shot, speed: number): { depth: number; time: number };
  private metz(law: 'residualSpeed' | 'passageTime', target: Medium, shot: Shot, speed: number, x: number): number;
  private metz(law: 'penetration' | 'residualSpeed' | 'passageTime', target: Medium, shot: Shot, speed: number, x = 0) {
    const fidelity = this.fidelity;
    if (this.kernel && fidelity === 'high' && (target as Plate).cavity)
      return this.kernel.strikes([{ law, target, shot, speed, thickness: x, left: x, fidelity }])[0];
    return law === 'penetration'
      ? penetration(target, shot, speed, fidelity)
      : law === 'residualSpeed'
        ? residualSpeed(target, shot, speed, x, fidelity)
        : passageTime(target, shot, speed, x, fidelity);
  }

  // The glance law at a surface (`thickness` Infinity) or through a plank: in the kernel when the solver has one (its
  // steps are the strike's hot loop), bit for bit the TypeScript `ricochet` and `passage`.
  private glance(
    target: Medium,
    shot: Shot,
    speed: number,
    angle: number,
    gravity: number,
    thickness: number,
    air = 0,
  ): Passage {
    const plank = thickness !== Number.POSITIVE_INFINITY;
    if (this.kernel)
      return this.kernel.strikes([
        {
          law: plank ? 'passage' : 'ricochet',
          target,
          shot,
          speed,
          angle,
          gravity,
          thickness,
          air,
          fidelity: this.fidelity,
        },
      ])[0] as Passage;
    return plank
      ? passage(target, shot, speed, angle, thickness, gravity, this.fidelity)
      : ricochet(target, shot, speed, angle, gravity, air, this.fidelity);
  }

  // A point mass has come down on the ground at `part` of the chord it flew in `left` seconds (`state` its far end):
  // the glance law bounds it off the surface or leaves it there. Returns the seconds of the step still to fly.
  private land(rows: Float64Array, o: number, part: number, chord: number, left: number, clock: number): number {
    const shot = this.shots[rows[o + 1]!]!,
      ground = this.ground!,
      surface = this.surface!,
      p = [rows[o + 2]! + part * (state[0]! - rows[o + 2]!), ground, rows[o + 4]! + part * (state[2]! - rows[o + 4]!)],
      v = [0, 0, 0];
    for (let k = 0; k < 3; k++) v[k] = rows[o + 5 + k]! + part * (state[3 + k]! - rows[o + 5 + k]!);
    const speed = Math.sqrt(v[0]! * v[0]! + v[1]! * v[1]! + v[2]! * v[2]!),
      flat = Math.sqrt(v[0]! * v[0]! + v[2]! * v[2]!),
      used = part * left;
    rows[o + 8] = rows[o + 8]! + used;
    rows[o + 11] = rows[o + 11]! + part * chord;
    if (!(v[1]! < 0)) {
      // Not coming down where the chord crossed (the step bent that far): it ends there, as with no surface.
      rows.set([p[0]!, p[1]!, p[2]!, v[0]!, v[1]!, v[2]!], o + 2);
      rows[o + 9] = 2;
      return 0;
    }
    // The air's drag on it while it touches: the flight's drag rate where it struck over its speed through the air.
    const rate = airDrag(this.models[rows[o + 1]!]!, [p[0]!, p[1]!, p[2]!, v[0]!, v[1]!, v[2]!, clock + used, 0], air),
      through = Math.sqrt(air[0]! * air[0]! + air[1]! * air[1]! + air[2]! * air[2]!),
      pull = Math.min(Math.max(-this.gravity[1], 0), 100),
      r = this.glance(
        surface,
        shot,
        speed,
        atan2(-v[1]!, flat),
        pull,
        Number.POSITIVE_INFINITY,
        through > 0 ? Math.min(rate / through, 100) : 0,
      ),
      radius = 0.5 * shot.diameter,
      tx = flat > 0 ? v[0]! / flat : 0,
      tz = flat > 0 ? v[2]! / flat : 0,
      along = r.speed * cos(r.angle),
      up = r.speed * sin(r.angle);
    this.stepsTaken += r.steps;
    // Every bound is flown on; a ball that could not leave rolled or planed along the surface to where it stopped or
    // went under (the glance law follows it there).
    const bounds = r.kind === 'ricochet',
      out = [along * tx, up, along * tz],
      place = [
        p[0]! + r.travel * tx,
        bounds ? ground + HAIR : ground - Math.max(0, r.depth - radius),
        p[2]! + r.travel * tz,
      ],
      lost = 0.5 * shot.mass * (speed * speed - r.speed * r.speed),
      dug = Math.min(r.depth, radius);
    this.tally(bounds ? 4 : 5, r.steps, 0);
    this.note([
      rows[o]!,
      bounds ? 4 : 5,
      p[0]!,
      p[1]!,
      p[2]!,
      place[0]!,
      place[1]!,
      place[2]!,
      v[0]! / speed,
      v[1]! / speed,
      v[2]! / speed,
      speed,
      r.speed,
      2 * Math.sqrt(dug * (shot.diameter - dug)),
      0,
      r.depth,
      lost,
      -1,
      clock + used,
      surface.strength > 0 ? lost / surface.strength : 0,
      out[0]!,
      out[1]!,
      out[2]!,
    ]);
    rows.set([place[0]!, place[1]!, place[2]!, out[0]!, out[1]!, out[2]!], o + 2);
    rows[o + 8] = rows[o + 8]! + r.time;
    rows[o + 11] = rows[o + 11]! + r.travel;
    if (!bounds) rows[o + 9] = 2;
    return bounds ? Math.max(0, left - used - r.time) : 0;
  }

  // A point mass has struck `hit` at `part` of the chord it flew in `left` seconds (`state` its far end): what the
  // medium leaves it, the body's push and the ring's row. Returns the seconds of the step still to fly.
  private strike(
    rows: Float64Array,
    o: number,
    hit: RaycastHit,
    part: number,
    chord: number,
    left: number,
    target: Medium,
    bodies: Float32Array,
    impulses: Float64Array,
    clock: number,
  ): number {
    const shot = this.shots[rows[o + 1]!]!,
      physics = this.physics!,
      b = hit.body.row,
      at = b * BODY_WORDS,
      p = hit.point,
      n = hit.normal;
    // Its velocity where it struck, in the frame of the body there (the body's own velocity and its spin's).
    const arm = [p[0] - bodies[at + 7]!, p[1] - bodies[at + 8]!, p[2] - bodies[at + 9]!],
      wx = bodies[at + 13]!,
      wy = bodies[at + 14]!,
      wz = bodies[at + 15]!,
      vb = [
        bodies[at + 10]! + wy * arm[2]! - wz * arm[1]!,
        bodies[at + 11]! + wz * arm[0]! - wx * arm[2]!,
        bodies[at + 12]! + wx * arm[1]! - wy * arm[0]!,
      ],
      rel = [0, 0, 0];
    for (let k = 0; k < 3; k++) rel[k] = rows[o + 5 + k]! + part * (state[3 + k]! - rows[o + 5 + k]!) - vb[k]!;
    const speed = Math.sqrt(rel[0]! * rel[0]! + rel[1]! * rel[1]! + rel[2]! * rel[2]!);
    const used = part * left;
    rows[o + 8] = rows[o + 8]! + used;
    rows[o + 11] = rows[o + 11]! + part * chord;
    if (!(speed > 0)) {
      // It rests against the body: ended there.
      rows.set([p[0], p[1], p[2], vb[0]!, vb[1]!, vb[2]!], o + 2);
      rows[o + 9] = 2;
      return 0;
    }
    const u = [rel[0]! / speed, rel[1]! / speed, rel[2]! / speed];
    // The sine of its angle above the face; a ray begun inside a shape has no face, and is taken square on.
    let sine = -(u[0]! * n[0] + u[1]! * n[1] + u[2]! * n[2]);
    if (!(sine > 0 && sine < 1)) sine = 1;
    let out = 0,
      took = 0,
      went = 0,
      dug = 0,
      ended = false,
      bounded = false;
    const dir = [u[0]!, u[1]!, u[2]!],
      place = [p[0], p[1], p[2]];
    // The stuff in its way along its line: every collider of the body, from where the ray enters each to where it
    // leaves it, as far as the shot could go in a medium with no end.
    const deep = target.strength > 0 ? this.metz('penetration', target, shot, speed) : null,
      most = deep ? deep.depth + HAIR : 1e4,
      from: [number, number, number] = [p[0] - HAIR * u[0]!, p[1] - HAIR * u[1]!, p[2] - HAIR * u[2]!],
      line = u as unknown as [number, number, number];
    let thickness = 0,
      far = 0,
      rays = 1,
      steps = 0;
    for (const entry of physics.raycastAll(from, line, {
      maxDistance: most,
      excludeSensors: true,
      predicate: (body) => body === hit.body,
    })) {
      const begin = entry.distance + HAIR,
        leave = physics.raycastCollider(
          entry.collider,
          [from[0] + begin * u[0]!, from[1] + begin * u[1]!, from[2] + begin * u[2]!],
          line,
          { solid: false },
        ),
        length = leave ? leave.distance + HAIR : 0;
      rays++;
      thickness += length;
      far = Math.max(far, entry.distance + length);
    }
    // Within a hundredth of a degree of square nothing bounds off or turns: there is no speed along the face.
    if (sine < 0.99999998 && thickness > 0) {
      // The plank it meets: as thick, square to the face, as the stuff along its line.
      // Stuff as far along its line as it could ever go has no far face for it.
      const g = -(this.gravity[0] * n[0] + this.gravity[1] * n[1] + this.gravity[2] * n[2]),
        pull = Math.min(Math.max(g, 0), 100),
        angle = atan2(sine, Math.sqrt(1 - sine * sine)),
        r = this.glance(
          target,
          shot,
          speed,
          angle,
          pull,
          thickness < most ? thickness * sine : Number.POSITIVE_INFINITY,
        );
      this.stepsTaken += r.steps;
      steps = r.steps;
      // Along the face, then up off it (a bound) or down through it (the faces' turn of a shot that goes through).
      const t = [u[0]! + sine * n[0], u[1]! + sine * n[1], u[2]! + sine * n[2]],
        length = Math.sqrt(t[0]! * t[0]! + t[1]! * t[1]! + t[2]! * t[2]!),
        c = cos(r.angle) / length,
        s = sin(r.angle);
      if (r.kind !== 'buried') for (let k = 0; k < 3; k++) dir[k] = c * t[k]! + s * n[k]!;
      if (r.kind === 'ricochet') {
        bounded = true;
        for (let k = 0; k < 3; k++) place[k] = p[k]! + (r.travel / length) * t[k]! + HAIR * n[k]!;
        out = r.speed;
        took = r.time;
        went = r.travel;
        dug = r.depth;
      }
    }
    if (!bounded) {
      out = this.metz('residualSpeed', target, shot, speed, thickness);
      if (out > 0) {
        took = thickness > 0 ? this.metz('passageTime', target, shot, speed, out) : 0;
        went = far;
      } else {
        ended = true;
        took = deep!.time;
        went = Math.min(deep!.depth, far);
        // It stays: the line it came in on is where it lies.
        for (let k = 0; k < 3; k++) dir[k] = u[k]!;
      }
      dug = out > 0 ? thickness : went;
      for (let k = 0; k < 3; k++) place[k] = p[k]! + (went + (ended ? 0 : HAIR)) * u[k]!;
    }
    this.tally(bounded ? 3 : ended ? 2 : 1, steps, rays);
    // What the shot lost the body gains, at the point struck: an impulse and its moment about the centre of mass.
    // A shot that lodges goes on with the body, so the two share its momentum as one body of both masses.
    const m = shot.mass,
      share = ended ? 1 / (1 + m * bodies[at + 16]!) : 1,
      lost = 0.5 * m * share * (speed * speed - out * out),
      j = [0, 0, 0];
    for (let k = 0; k < 3; k++) j[k] = m * share * (rel[k]! - out * dir[k]!);
    const size = Math.sqrt(j[0]! * j[0]! + j[1]! * j[1]! + j[2]! * j[2]!);
    if (size > 0) {
      const i = b * IMPULSE_WORDS;
      impulses[i] = impulses[i]! + j[0]!;
      impulses[i + 1] = impulses[i + 1]! + j[1]!;
      impulses[i + 2] = impulses[i + 2]! + j[2]!;
      impulses[i + 3] = impulses[i + 3]! + arm[1]! * j[2]! - arm[2]! * j[1]!;
      impulses[i + 4] = impulses[i + 4]! + arm[2]! * j[0]! - arm[0]! * j[2]!;
      impulses[i + 5] = impulses[i + 5]! + arm[0]! * j[1]! - arm[1]! * j[0]!;
      if (++this.struck > this.ringRows)
        throw ballisticsError(
          `More than ${this.ringRows} strikes in one step lap the impacts ring; make the solver with more impacts rows.`,
          'state',
        );
      const counter = this.words(this.counter!),
        serial = counter[1]! + 1;
      counter[1] = serial;
      this.words(this.ring!).set(
        [
          p[0],
          p[1],
          p[2],
          u[0]!,
          u[1]!,
          u[2]!,
          size,
          lost,
          (Math.PI * shot.diameter * shot.diameter) / 4,
          b,
          clock + used,
          serial,
        ],
        ((serial - 1) % this.ringRows) * IMPACT_WORDS,
      );
      // The hole: Didion's void at the speed the shot has at each face; a bound leaves a furrow as wide as the ball
      // is at the depth it dug to.
      const q = target.strength > 0 ? target.inertia / target.strength : -1,
        cut = Math.min(dug, 0.5 * shot.diameter);
      this.note([
        rows[o]!,
        bounded ? 3 : ended ? 2 : 1,
        p[0],
        p[1],
        p[2],
        place[0]!,
        place[1]!,
        place[2]!,
        u[0]!,
        u[1]!,
        u[2]!,
        speed,
        out,
        bounded
          ? 2 * Math.sqrt(cut * (shot.diameter - cut))
          : q < 0
            ? 0
            : shot.diameter * Math.sqrt(1 + q * speed * speed),
        bounded || ended || q < 0 ? 0 : shot.diameter * Math.sqrt(1 + q * out * out),
        dug,
        lost,
        b,
        clock + used,
        q < 0 ? 0 : lost / target.strength,
        ended ? 0 : vb[0]! + out * dir[0]!,
        ended ? 0 : vb[1]! + out * dir[1]!,
        ended ? 0 : vb[2]! + out * dir[2]!,
      ]);
    }
    rows.set(
      [place[0]!, place[1]!, place[2]!, vb[0]! + out * dir[0]!, vb[1]! + out * dir[1]!, vb[2]! + out * dir[2]!],
      o + 2,
    );
    rows[o + 8] = rows[o + 8]! + took;
    rows[o + 11] = rows[o + 11]! + went;
    if (ended) {
      // Lodged: carried by the body from now on, at its place in the body's frame.
      turn(
        -bodies[at + 3]!,
        -bodies[at + 4]!,
        -bodies[at + 5]!,
        bodies[at + 6]!,
        place[0]! - bodies[at]!,
        place[1]! - bodies[at + 1]!,
        place[2]! - bodies[at + 2]!,
      );
      rows[o + 9] = 3;
      rows[o + 10] = b;
      rows.set(spun, o + 12);
    }
    return ended ? 0 : Math.max(0, left - used - took);
  }

  /** Runge-Kutta steps (point masses), glance steps and drag impulses (bodies) the last world step took: the work count. */
  get work(): number {
    return this.stepsTaken;
  }

  /**
   * The last world step's strikes by kind, the work count of terminal ballistics: `strikeWork[kind]` for the strikes
   * ring's kinds 1 to 6 (index 0 is all zeros), whether or not the solver keeps the ring.
   */
  get strikeWork(): readonly StrikeWork[] {
    const t = this.tallies,
      out: StrikeWork[] = [];
    for (let k = 0; k < 7; k++) out.push({ strikes: t[3 * k]!, steps: t[3 * k + 1]!, rays: t[3 * k + 2]! });
    return out;
  }

  private tally(kind: number, steps: number, rays: number): void {
    this.tallies[3 * kind]!++;
    this.tallies[3 * kind + 1]! += steps;
    this.tallies[3 * kind + 2]! += rays;
  }

  step(context: StepContext, dt: number): void {
    const host = this.live();
    const view = (port: Port | undefined): Region | undefined => port?.region;
    const windPort = this.wind ? context.inputs.get(this.wind.field.name) : undefined,
      windRegion = view(windPort),
      cell = context.cell;
    // Floating origin: the shots are offsets in this solver's cell; a wind grid in another cell is read through the
    // whole-cell difference, and the bodies it strikes must be stepped in the same cell.
    for (let a = 0; a < 3; a++) this.windShift[a] = windPort ? (cell[a]! - windPort.cell[a]!) * this.originCellSize : 0;
    for (const name of [BODIES_FIELD.name, this.fragments?.name]) {
      const c = name === undefined ? undefined : context.inputs.get(name)?.cell;
      if (c && (c[0] !== cell[0] || c[1] !== cell[1] || c[2] !== cell[2]))
        throw ballisticsError(
          `The ${name} field comes from origin cell [${c.join(', ')}] and the BallisticsSolver steps in [${cell.join(', ')}]; set the RigidSolver, the BreakableSolver and the BallisticsSolver to one cell (world.setCell).`,
          'state',
        );
    }
    if (this.wind) {
      const n = this.wind.cells[0] * this.wind.cells[1] * this.wind.cells[2];
      if (!windRegion || windRegion.type !== 'f64' || windRegion.byteLength / 8 < n * 5)
        throw ballisticsError(
          `The wind field ${this.wind.field.name} is missing or smaller than its grid; add the BoundaryLayerSolver before the BallisticsSolver, and pass the grid it was added with.`,
          'state',
        );
      this.samples = new Float64Array(
        (windRegion.memory ?? host.memory).buffer,
        windRegion.byteOffset,
        windRegion.byteLength / 8,
      );
    }
    const bodiesRegion = view(context.inputs.get(BODIES_FIELD.name));
    const bodies =
      bodiesRegion && bodiesRegion.type === 'f32'
        ? new Float32Array(
            (bodiesRegion.memory ?? host.memory).buffer,
            bodiesRegion.byteOffset,
            bodiesRegion.byteLength / 4,
          )
        : null;
    const impulses = this.impulses ? this.words(this.impulses) : null;
    impulses?.fill(0);
    const rows = this.words(this.rows!);
    const time = context.tick / rateOf(context.level);
    // What each body is made of: the targets, and the pieces the breakable solver lists, as their parents.
    let media = this.targets;
    const pieces = this.fragments ? view(context.inputs.get(this.fragments.name)) : undefined;
    if (pieces && pieces.type === 'f64' && this.breakables.size) {
      const list = new Float64Array((pieces.memory ?? host.memory).buffer, pieces.byteOffset, pieces.byteLength / 8);
      for (let at = 0; at + FRAGMENT_WORDS <= list.length && list[at]! > 0; at += FRAGMENT_WORDS) {
        const stuff = this.breakables.get(list[at + 1]!);
        if (!stuff) continue;
        if (media === this.targets) media = new Map(media);
        media.set(list[at + 2]!, stuff);
      }
    }
    const physics = this.physics,
      otherwise = this.otherwise,
      seen = otherwise ? undefined : (body: { readonly row: number }): boolean => media.has(body.row);
    this.struck = 0;
    this.recorded = 0;
    this.stepsTaken = 0;
    this.tallies.fill(0);
    let work = 0;
    // With the kernel, every point mass in flight takes its first flight pass at once (a strike's rest stays here):
    // nothing a row does in its turn below changes another row's flight, so the bits are those of the loop's own.
    let first: Float64Array | null = null,
      firstSteps: Uint32Array | null = null,
      flown = 0;
    if (this.kernel) {
      const models: FlightModel[] = [],
        at: number[] = [];
      for (let o = 0; o < rows.length; o += SHOT_WORDS)
        if (rows[o]! > 0 && rows[o + 9] === 1 && rows[o + 10]! < 0) {
          models.push(this.models[rows[o + 1]!]!);
          at.push(o);
        }
      if (models.length) {
        first = new Float64Array(FLIGHT_WORDS * models.length);
        for (const [i, o] of at.entries()) {
          first.set(rows.subarray(o + 2, o + 9), FLIGHT_WORDS * i);
          first[FLIGHT_WORDS * i + 7] = rows[o + 15]!;
        }
        const g = this.wind;
        firstSteps = this.kernel.step(
          models,
          first,
          dt,
          g && this.samples
            ? { samples: this.samples, cells: g.cells, origin: g.origin, spacing: g.spacing, shift: this.windShift }
            : undefined,
        );
      }
    }
    for (let o = 0; o < rows.length; o += SHOT_WORDS) {
      if (rows[o]! > 0 && rows[o + 9] === 3) this.carry(rows, o, bodies, dt);
      // A placed shot fires in the step that holds its time and flies the part of the step after it; it was not in
      // the kernel's pass, which is the whole step's.
      let start = dt,
        placed = false;
      if (rows[o]! > 0 && rows[o + 9] === 4) {
        const at = rows[o + 8]!;
        if (at >= time + dt) continue;
        start = at > time ? time + dt - at : dt;
        rows[o + 8] = 0;
        rows[o + 9] = 1;
        placed = true;
      }
      if (!(rows[o]! > 0) || rows[o + 9] !== 1) continue;
      const f = this.models[rows[o + 1]!]!,
        body = rows[o + 10]!;
      if (body < 0) {
        // A point mass: the flight law's own step, then what stood in its way, then the ground. A shot that strikes
        // flies the rest of the step from where the strike left it: four strikes a step at most.
        let left = start;
        for (let pass = 0; pass < 4 && left > 0 && rows[o + 9] === 1; pass++) {
          if (pass === 0 && first && !placed) {
            state.set(first.subarray(FLIGHT_WORDS * flown, FLIGHT_WORDS * flown + FLIGHT_WORDS));
            work += firstSteps![flown++]!;
          } else {
            state.set(rows.subarray(o + 2, o + 9));
            state[7] = rows[o + 15]!;
            work += stepFlight(f, state, left);
          }
          const dx = state[0]! - rows[o + 2]!,
            dy = state[1]! - rows[o + 3]!,
            dz = state[2]! - rows[o + 4]!;
          let part = 1;
          const grounded = this.ground !== null && state[1]! < this.ground && rows[o + 3]! >= this.ground,
            chord = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (physics && bodies && impulses && chord > 0) {
            const hit = physics.raycast(
              [rows[o + 2]!, rows[o + 3]!, rows[o + 4]!],
              [dx / chord, dy / chord, dz / chord],
              { maxDistance: chord, excludeSensors: true, ...(seen ? { predicate: seen } : {}) },
            );
            // Struck before the ground, if the ground is in this step too.
            if (
              hit &&
              !(grounded && hit.distance / chord > (rows[o + 3]! - this.ground!) / (rows[o + 3]! - state[1]!))
            ) {
              left = this.strike(
                rows,
                o,
                hit,
                hit.distance / chord,
                chord,
                left,
                media.get(hit.body.row) ?? otherwise!,
                bodies,
                impulses,
                time + dt - left,
              );
              // Struck: it yaws past the yaw of repose and flies on (if it does) as a point mass.
              rows[o + 15] = 0;
              continue;
            }
          }
          if (grounded && this.surface) {
            left = this.land(
              rows,
              o,
              (rows[o + 3]! - this.ground!) / (rows[o + 3]! - state[1]!),
              chord,
              left,
              time + dt - left,
            );
            rows[o + 15] = 0;
            continue;
          }
          left = 0;
          if (grounded) {
            // Ended where the chord of the step crosses the ground.
            part = (rows[o + 3]! - this.ground) / (rows[o + 3]! - state[1]!);
            state[0] = rows[o + 2]! + part * dx;
            state[1] = this.ground;
            state[2] = rows[o + 4]! + part * dz;
            state[6] = rows[o + 8]! + part * (state[6]! - rows[o + 8]!);
            rows[o + 9] = 2;
          }
          rows[o + 11] = rows[o + 11]! + part * chord;
          rows.set(state.subarray(0, 7), o + 2);
          rows[o + 15] = state[7]!;
        }
        continue;
      }
      // A kernel body: listed from the kernel's own state, and pushed by the air.
      const at = body * BODY_WORDS;
      if (!bodies || !impulses || at + BODY_WORDS > bodies.length || !(bodies[at + 16]! > 0)) {
        // The body is gone, or no longer moves: the shot has ended.
        rows[o + 9] = 2;
        continue;
      }
      const vx = bodies[at + 10]!,
        vy = bodies[at + 11]!,
        vz = bodies[at + 12]!;
      if (this.record && rows[o + 8]! > 0) {
        // What gravity and the solver's own push do not explain of its change of velocity since the last step is a
        // collision the kernel resolved: recorded when it is more than a hundredth of the speed it had.
        const g = this.gravity,
          ox = rows[o + 5]!,
          oy = rows[o + 6]!,
          oz = rows[o + 7]!,
          ex = vx - ox - g[0] * dt - rows[o + 12]!,
          ey = vy - oy - g[1] * dt - rows[o + 13]!,
          ez = vz - oz - g[2] * dt - rows[o + 14]!,
          was = Math.sqrt(ox * ox + oy * oy + oz * oz);
        if (was > 0 && ex * ex + ey * ey + ez * ez > 1e-4 * was * was) {
          this.tally(6, 0, 0);
          this.note([
            rows[o]!,
            6,
            bodies[at + 7]!,
            bodies[at + 8]!,
            bodies[at + 9]!,
            bodies[at + 7]!,
            bodies[at + 8]!,
            bodies[at + 9]!,
            ox / was,
            oy / was,
            oz / was,
            was,
            Math.sqrt(vx * vx + vy * vy + vz * vz),
            0,
            0,
            0,
            (0.5 * (was * was - vx * vx - vy * vy - vz * vz)) / bodies[at + 16]!,
            -1,
            time,
            0,
            vx,
            vy,
            vz,
          ]);
        }
      }
      rows[o + 11] = rows[o + 11]! + Math.sqrt(vx * vx + vy * vy + vz * vz) * dt;
      rows.set([bodies[at + 7]!, bodies[at + 8]!, bodies[at + 9]!, vx, vy, vz, rows[o + 8]! + dt], o + 2);
      state.set(rows.subarray(o + 2, o + 9));
      state[6] = time;
      state[7] = 0;
      // The law's drag rate is for the shot's own mass; the body's mass may differ (a shell and its filling).
      const mass = 1 / bodies[at + 16]!,
        c = (airDrag(f, state, air) * this.masses[rows[o + 1]!]!) / mass,
        lost = (mass * c * dt) / (1 + c * dt),
        j = body * IMPULSE_WORDS;
      impulses[j] = impulses[j]! + mass * air[3]! * dt - lost * air[0]!;
      impulses[j + 1] = impulses[j + 1]! + mass * air[4]! * dt - lost * air[1]!;
      impulses[j + 2] = impulses[j + 2]! + mass * air[5]! * dt - lost * air[2]!;
      for (let k = 0; k < 3; k++) rows[o + 12 + k] = air[3 + k]! * dt - (lost / mass) * air[k]!;
      work++;
    }
    this.samples = null;
    this.stepsTaken += work;
    this.words(this.counter!)[3] = time + dt;
  }

  exportPorts(tick: number): readonly Port[] {
    const cell = this.live().cell;
    const ports: Port[] = [{ field: this.shotsField.name, region: this.rows!, tick, cell }];
    if (this.impulses) ports.push({ field: BODY_IMPULSES_FIELD.name, region: this.impulses, tick, cell });
    if (this.ring) ports.push({ field: this.impactsField.name, region: this.ring, tick, cell });
    if (this.record) ports.push({ field: this.strikesField.name, region: this.record, tick, cell });
    return ports;
  }

  importPorts(_tick: number): void {}

  stateRegions(): readonly Region[] {
    this.live();
    return [
      this.rows!,
      this.counter!,
      ...(this.impulses ? [this.impulses] : []),
      ...(this.ring ? [this.ring] : []),
      ...(this.record ? [this.record] : []),
    ];
  }

  extraState(): readonly Region[] {
    return [];
  }
}

// Scratch: one flight state, the air's push on it, and a turned vector.
const state = /* @__PURE__ */ new Float64Array(FLIGHT_WORDS),
  air = /* @__PURE__ */ new Float64Array(6),
  spun = /* @__PURE__ */ new Float64Array(3);

// The vector (vx, vy, vz) turned by the unit quaternion (x, y, z, w), into `spun`.
function turn(x: number, y: number, z: number, w: number, vx: number, vy: number, vz: number): void {
  const tx = 2 * (y * vz - z * vy),
    ty = 2 * (z * vx - x * vz),
    tz = 2 * (x * vy - y * vx);
  spun[0] = vx + w * tx + y * tz - z * ty;
  spun[1] = vy + w * ty + z * tx - x * tz;
  spun[2] = vz + w * tz + x * ty - y * tx;
}
