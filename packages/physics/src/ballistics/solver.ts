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
// the stuff they were broken from.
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
import { type Medium, passageTime, penetration, residualSpeed } from './penetration.js';
import { ricochet } from './ricochet.js';
import { type Air, FLIGHT_WORDS, type FlightModel, type Shot, airDrag, flightModel, stepFlight } from './flight.js';

type Vec3 = readonly [number, number, number];

/** f64 words of a row of the `'<id>:shots'` field. */
export const SHOT_WORDS = 12;
/**
 * The layout version of the shots field. A row is: 0 the shot's serial (1 and up, rising by one a shot; 0 an empty
 * row), 1 its type (the index into the solver's `shots`), 2-4 its position (m), 5-7 its velocity (m/s), 8 its time of
 * flight (s), 9 its state (1 flying, 2 ended), 10 the kernel body row that carries it (-1 for a point mass), 11 the
 * length of the path flown (m).
 */
export const SHOT_LAYOUT = 1;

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

/** A muzzle velocity as a gun gives it: FIRE-05's `fireGun()` result fits. */
export interface MuzzleSpeed {
  /** The shot's speed over the ground as it leaves, m/s. */
  readonly shotVelocity: number;
}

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
  private stepsTaken = 0;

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
    } = options ?? { shots: [] };
    if (typeof id !== 'string' || !id) throw ballisticsError('A BallisticsSolver needs an id: pass a name.');
    if (!Array.isArray(shots) || shots.length < 1 || shots.length > 256)
      throw ballisticsError('A BallisticsSolver flies the kinds of shot it is given: pass shots, 1 to 256 of them.');
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 65536)
      throw ballisticsError(`Shot capacity is ${capacity}; pass a whole number from 1 to 65,536.`);
    if (ground !== undefined && !Number.isFinite(ground))
      throw ballisticsError(`The ground is at ${ground}; pass a height in metres, or leave it out.`);
    if (!Number.isSafeInteger(impacts) || impacts < 0 || impacts > 65536)
      throw ballisticsError(
        `The impacts ring has ${impacts} rows; pass a whole number from 1 to 65,536, or leave it out.`,
      );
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
    // Each kind's flight law, checked once; with a wind grid the law's wind is the grid's, read at each step.
    const sample = (x: number, y: number, z: number, _time: number, out: Float64Array): void =>
      this.windAt(x, y, z, out);
    this.models = shots.map((shot) => flightModel(shot, wind ? { ...air, wind: sample } : air));
    this.masses = shots.map((shot) => shot.mass);
    this.shots = [...shots];
    this.gravity = air.gravity ?? [0, -9.80665, 0];
    this.ringRows = impacts;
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
      const sound = (m: Medium | undefined): m is Medium =>
        !!m && m.strength >= 0 && m.strength <= 1e10 && m.inertia >= 1 && m.inertia <= 1e5;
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
    // The serial of the last shot fired and, after it, of the last strike written.
    this.counter = host.allocate('ballistics-serial', 16, 'f64', 1);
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
        u = Math.min(Math.max((p[a]! - g.origin[a]!) / g.spacing[a]!, 0), n - 1),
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

  private put(type: number, position: Vec3, velocity: Vec3, body: number): number {
    if (!Number.isSafeInteger(type) || type < 0 || type >= this.models.length)
      throw ballisticsError(
        `Shot type ${type} is not one of the solver's ${this.models.length} shots; pass its index.`,
      );
    if (!finite3(position) || !finite3(velocity))
      throw ballisticsError('A shot needs a finite position (m) and velocity (m/s), three numbers each.');
    const rows = this.words(this.rows!),
      counter = this.words(this.counter!);
    for (let o = 0; o < rows.length; o += SHOT_WORDS) {
      if (rows[o]! > 0 && rows[o + 9] === 1) continue;
      const serial = counter[0]! + 1;
      counter[0] = serial;
      rows.set([serial, type, ...position, ...velocity, 0, 1, body, 0], o);
      return serial;
    }
    throw ballisticsError(
      `All ${this.capacity} shot rows are in flight; make the solver with a larger capacity, or end shots with remove().`,
      'state',
    );
  }

  /**
   * Fires a point mass of kind `type` from `position` (m) at `velocity` (m/s); returns its serial. Call it between
   * world steps.
   * @throws MargoError (`unsupported`) for a bad type, position or velocity; (`state`) when every row is in flight.
   */
  fire(type: number, position: Vec3, velocity: Vec3): number {
    return this.put(type, position, velocity, -1);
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

  /** Ends shot `serial` (it struck something, say): its row reads state 2 and may be reused. True if it was flying. */
  remove(serial: number): boolean {
    const rows = this.words(this.rows!);
    for (let o = 0; o < rows.length; o += SHOT_WORDS)
      if (rows[o] === serial && rows[o + 9] === 1) {
        rows[o + 9] = 2;
        return true;
      }
    return false;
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

  /** Strikes written since the solver was added to its world. */
  get strikes(): number {
    return this.counter ? this.words(this.counter)[1]! : 0;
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
    // Its velocity where it struck, in the body's frame.
    const vb = [bodies[at + 10]!, bodies[at + 11]!, bodies[at + 12]!],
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
      ended = false,
      bounded = false;
    const dir = [u[0]!, u[1]!, u[2]!],
      place = [p[0], p[1], p[2]];
    // Within a hundredth of a degree of square nothing bounds off: there is no speed along the face to carry it.
    if (sine < 0.99999998) {
      const g = -(this.gravity[0] * n[0] + this.gravity[1] * n[1] + this.gravity[2] * n[2]),
        r = ricochet(target, shot, speed, atan2(sine, Math.sqrt(1 - sine * sine)), Math.min(Math.max(g, 0), 100));
      this.stepsTaken += r.steps;
      if (r.kind === 'ricochet') {
        bounded = true;
        // Along the face, then up off it.
        const t = [u[0]! + sine * n[0], u[1]! + sine * n[1], u[2]! + sine * n[2]],
          length = Math.sqrt(t[0]! * t[0]! + t[1]! * t[1]! + t[2]! * t[2]!),
          c = cos(r.angle) / length,
          s = sin(r.angle);
        for (let k = 0; k < 3; k++) {
          dir[k] = c * t[k]! + s * n[k]!;
          place[k] = p[k]! + (r.travel / length) * t[k]! + HAIR * n[k]!;
        }
        out = r.speed;
        took = r.time;
        went = r.travel;
      }
    }
    if (!bounded) {
      // The stuff in its way along its line: every collider of the body, from where the ray enters each to where it
      // leaves it, as far as the shot could go in a medium with no end.
      const deep = target.strength > 0 ? penetration(target, shot, speed) : null,
        most = deep ? deep.depth + HAIR : 1e4,
        from: [number, number, number] = [p[0] - HAIR * u[0]!, p[1] - HAIR * u[1]!, p[2] - HAIR * u[2]!],
        line = u as unknown as [number, number, number];
      let thickness = 0,
        far = 0;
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
        thickness += length;
        far = Math.max(far, entry.distance + length);
      }
      out = residualSpeed(target, shot, speed, thickness);
      if (out > 0) {
        took = thickness > 0 ? passageTime(target, shot, speed, out) : 0;
        went = far;
      } else {
        ended = true;
        took = deep!.time;
        went = Math.min(deep!.depth, far);
      }
      for (let k = 0; k < 3; k++) place[k] = p[k]! + (went + (ended ? 0 : HAIR)) * u[k]!;
    }
    // What the shot lost the body gains, at the point struck: an impulse and its moment about the centre of mass.
    const m = shot.mass,
      j = [0, 0, 0];
    for (let k = 0; k < 3; k++) j[k] = m * (rel[k]! - out * dir[k]!);
    const size = Math.sqrt(j[0]! * j[0]! + j[1]! * j[1]! + j[2]! * j[2]!);
    if (size > 0) {
      const arm = [p[0] - bodies[at + 7]!, p[1] - bodies[at + 8]!, p[2] - bodies[at + 9]!],
        i = b * IMPULSE_WORDS;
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
          0.5 * m * (speed * speed - out * out),
          (Math.PI * shot.diameter * shot.diameter) / 4,
          b,
          clock + used,
          serial,
        ],
        ((serial - 1) % this.ringRows) * IMPACT_WORDS,
      );
    }
    rows.set(
      [place[0]!, place[1]!, place[2]!, vb[0]! + out * dir[0]!, vb[1]! + out * dir[1]!, vb[2]! + out * dir[2]!],
      o + 2,
    );
    rows[o + 8] = rows[o + 8]! + took;
    rows[o + 11] = rows[o + 11]! + went;
    if (ended) rows[o + 9] = 2;
    return ended ? 0 : Math.max(0, left - used - took);
  }

  /** Runge-Kutta steps (point masses), glance steps and drag impulses (bodies) the last world step took: the work count. */
  get work(): number {
    return this.stepsTaken;
  }

  step(context: StepContext, dt: number): void {
    const host = this.live();
    const view = (port: Port | undefined): Region | undefined => port?.region;
    const windRegion = this.wind ? view(context.inputs.get(this.wind.field.name)) : undefined;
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
    this.stepsTaken = 0;
    let work = 0;
    for (let o = 0; o < rows.length; o += SHOT_WORDS) {
      if (!(rows[o]! > 0) || rows[o + 9] !== 1) continue;
      const f = this.models[rows[o + 1]!]!,
        body = rows[o + 10]!;
      if (body < 0) {
        // A point mass: the flight law's own step, then what stood in its way, then the ground. A shot that strikes
        // flies the rest of the step from where the strike left it: four strikes a step at most.
        let left = dt;
        for (let pass = 0; pass < 4 && left > 0 && rows[o + 9] === 1; pass++) {
          state.set(rows.subarray(o + 2, o + 9));
          work += stepFlight(f, state, left);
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
              continue;
            }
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
          rows.set(state, o + 2);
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
      rows[o + 11] = rows[o + 11]! + Math.sqrt(vx * vx + vy * vy + vz * vz) * dt;
      rows.set([bodies[at + 7]!, bodies[at + 8]!, bodies[at + 9]!, vx, vy, vz, rows[o + 8]! + dt], o + 2);
      state.set(rows.subarray(o + 2, o + 9));
      state[6] = time;
      // The law's drag rate is for the shot's own mass; the body's mass may differ (a shell and its filling).
      const mass = 1 / bodies[at + 16]!,
        c = (airDrag(f, state, air) * this.masses[rows[o + 1]!]!) / mass,
        lost = (mass * c * dt) / (1 + c * dt),
        j = body * IMPULSE_WORDS;
      impulses[j] = impulses[j]! + mass * air[3]! * dt - lost * air[0]!;
      impulses[j + 1] = impulses[j + 1]! + mass * air[4]! * dt - lost * air[1]!;
      impulses[j + 2] = impulses[j + 2]! + mass * air[5]! * dt - lost * air[2]!;
      work++;
    }
    this.samples = null;
    this.stepsTaken += work;
  }

  exportPorts(tick: number): readonly Port[] {
    this.live();
    const ports: Port[] = [{ field: this.shotsField.name, region: this.rows!, tick, cell: [0, 0, 0] }];
    if (this.impulses) ports.push({ field: BODY_IMPULSES_FIELD.name, region: this.impulses, tick, cell: [0, 0, 0] });
    if (this.ring) ports.push({ field: this.impactsField.name, region: this.ring, tick, cell: [0, 0, 0] });
    return ports;
  }

  importPorts(_tick: number): void {}

  stateRegions(): readonly Region[] {
    this.live();
    return [this.rows!, this.counter!, ...(this.impulses ? [this.impulses] : []), ...(this.ring ? [this.ring] : [])];
  }

  extraState(): readonly Region[] {
    return [];
  }
}

// Scratch: one flight state, and the air's push on it.
const state = /* @__PURE__ */ new Float64Array(FLIGHT_WORDS),
  air = /* @__PURE__ */ new Float64Array(6);
