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
import { rateOf } from '../world/solver.js';
import { BODIES_FIELD, BODY_IMPULSES_FIELD, BODY_WORDS, IMPULSE_WORDS } from '../world/solvers/rigid.js';
import { ballisticsError } from './errors.js';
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
}

/** What `world.add(solver, params)` takes: nothing is needed. */
export type BallisticsParams = undefined | Record<string, never>;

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
export class BallisticsSolver implements Solver<BallisticsParams> {
  /** The field it publishes: every shot in flight, `SHOT_WORDS` f64 a row (see {@link SHOT_LAYOUT}). */
  readonly shotsField: FieldDescriptor;
  private readonly models: FlightModel[];
  private readonly masses: number[];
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
    const { shots, capacity = 256, air = {}, wind, ground, bodies = false } = options ?? { shots: [] };
    if (typeof id !== 'string' || !id) throw ballisticsError('A BallisticsSolver needs an id: pass a name.');
    if (!Array.isArray(shots) || shots.length < 1 || shots.length > 256)
      throw ballisticsError('A BallisticsSolver flies the kinds of shot it is given: pass shots, 1 to 256 of them.');
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 65536)
      throw ballisticsError(`Shot capacity is ${capacity}; pass a whole number from 1 to 65,536.`);
    if (ground !== undefined && !Number.isFinite(ground))
      throw ballisticsError(`The ground is at ${ground}; pass a height in metres, or leave it out.`);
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
      ],
    };
  }

  init(host: SolverHost, _params?: BallisticsParams): void {
    if (this.host) throw ballisticsError('This BallisticsSolver is already in a world; make another.', 'state');
    this.host = host;
    this.rows = host.allocate('ballistics-shots', this.capacity * SHOT_WORDS * 8, 'f64', SHOT_LAYOUT);
    // The serial of the last shot fired.
    this.counter = host.allocate('ballistics-serial', 8, 'f64', 1);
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

  /** Runge-Kutta steps (point masses) and drag impulses (bodies) the last world step took: the work count. */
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
    let work = 0;
    for (let o = 0; o < rows.length; o += SHOT_WORDS) {
      if (!(rows[o]! > 0) || rows[o + 9] !== 1) continue;
      const f = this.models[rows[o + 1]!]!,
        body = rows[o + 10]!;
      if (body < 0) {
        // A point mass: the flight law's own step, then the ground.
        state.set(rows.subarray(o + 2, o + 9));
        work += stepFlight(f, state, dt);
        const dx = state[0]! - rows[o + 2]!,
          dy = state[1]! - rows[o + 3]!,
          dz = state[2]! - rows[o + 4]!;
        let part = 1;
        if (this.ground !== null && state[1]! < this.ground && rows[o + 3]! >= this.ground) {
          // Ended where the chord of the step crosses the ground.
          part = (rows[o + 3]! - this.ground) / (rows[o + 3]! - state[1]!);
          state[0] = rows[o + 2]! + part * dx;
          state[1] = this.ground;
          state[2] = rows[o + 4]! + part * dz;
          state[6] = rows[o + 8]! + part * dt;
          rows[o + 9] = 2;
        }
        rows[o + 11] = rows[o + 11]! + part * Math.sqrt(dx * dx + dy * dy + dz * dz);
        rows.set(state, o + 2);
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
    this.stepsTaken = work;
  }

  exportPorts(tick: number): readonly Port[] {
    this.live();
    const ports: Port[] = [{ field: this.shotsField.name, region: this.rows!, tick, cell: [0, 0, 0] }];
    if (this.impulses) ports.push({ field: BODY_IMPULSES_FIELD.name, region: this.impulses, tick, cell: [0, 0, 0] });
    return ports;
  }

  importPorts(_tick: number): void {}

  stateRegions(): readonly Region[] {
    this.live();
    return [this.rows!, this.counter!, ...(this.impulses ? [this.impulses] : [])];
  }

  extraState(): readonly Region[] {
    return [];
  }
}

// Scratch: one flight state, and the air's push on it.
const state = /* @__PURE__ */ new Float64Array(FLIGHT_WORDS),
  air = /* @__PURE__ */ new Float64Array(6);
