// Breakable objects as a solver of the physics framework (BREAK-01; docs/physics-framework.md, sections 4 and 5). Other
// solvers reach the breakables through fields, never a call: each writer (a projectile solver, a blast) owns an impacts
// field, a ring of rows saying where an impact landed, which way, with what impulse, how much energy it left and on what
// area; the solver takes each row once, decides the fracture (BreakableWorld.deposit) and publishes the live fragments as
// a field of its own. The impact's momentum is the writer's to deliver, through the rigid solver's `bodyImpulses`; the
// solver reads `bodies`, so it steps after the rigid step that landed it and the fragments inherit it: counted once.
import type { Vec3 } from '@margoengine/math';
import type { MargoError } from '@margoengine/math/errors';
import { hypot } from '@margoengine/math/pinned';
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
import { BODIES_FIELD } from '../world/solvers/rigid.js';
import type { BreakableImpact, BreakableWorld } from './breakable.js';
import { breakableFault, breakableInput } from './errors.js';

/**
 * f64 words of a row of an impacts field: point x, y, z (world, m); direction of travel x, y, z (a unit vector, or zeros
 * for none); impulse (N s); energy left in the target (J, below 0 when not known: J² / 2m is used); contact area (m², 0
 * for the body's own impact radius); the kernel body row struck (-1: every breakable piece within reach); the time of
 * the impact (s on the world clock, a record); the serial (1, 2, 3... per writer; 0 marks an empty row).
 */
export const IMPACT_WORDS = 12;
/** The layout version of an impacts field's region. */
export const IMPACT_LAYOUT = 1;
/**
 * f64 words of a row of the fragments field: fragment id (0 ends the list); the breakable body's id; its kernel body
 * row; mass (kg); centre of mass x, y, z (world, m); velocity x, y, z (m/s); angular velocity x, y, z (rad/s); volume
 * (m³); age since it broke off (s); 1 while asleep, else 0.
 */
export const FRAGMENT_WORDS = 16;
/** The layout version of the fragments field's region. */
export const FRAGMENT_LAYOUT = 1;

/**
 * The impacts field a solver `writer` owns and a {@link BreakableSolver} reads: `${writer}:impacts`, a ring of
 * {@link IMPACT_WORDS} rows (f64, layout {@link IMPACT_LAYOUT}). The writer puts its n-th impact (serial n, from 1) at
 * row `(n - 1) % rows` and delivers the impact's impulse to the struck body itself, through `bodyImpulses`.
 */
export function impactsField(writer: string): FieldDescriptor {
  return {
    name: `${writer}:impacts`,
    kind: 'particleSet',
    quantity: 'impact point, direction, impulse, energy, contact area, body row, time and serial',
    unit: 'm, 1, N s, J, m^2, 1, s, 1',
    centring: 'particle',
  };
}

/** What a {@link BreakableSolver} is made from. */
export interface BreakableSolverParams {
  /** The breakable world it drives, on the Physics the world's RigidSolver steps. */
  readonly breakables: BreakableWorld;
}

/** The work a {@link BreakableSolver} has done. */
export interface BreakableSolverCounts {
  /** Impact rows taken. */
  readonly impacts: number;
  /** Fragments those impacts broke off. */
  readonly fragments: number;
}

/** What {@link BreakableSolver.breakAt} takes besides the impact. */
export interface TimedBreakOptions {
  /**
   * Push as well as break (default `false`: the fracture alone, as a row of an impacts field). When `true` the pieces
   * within reach take three quarters of the impulse along `direction`, as from {@link BreakableWorld.applyImpact}.
   */
  readonly push?: boolean;
}

/** Rows the timed breaks' region starts with; it grows when full. */
const TIMED_ROWS = 8;

/** Rows of the solver's own ring, for impacts given through {@link BreakableSolver.applyImpact}; it grows when full. */
const OWN_ROWS = 16;

const state = (message: string): MargoError => breakableFault('state', message);

/** Breakable objects in a physics world: impacts in through fields, fragments out as a field. */
export class BreakableSolver implements Solver<BreakableSolverParams> {
  /** The live fragments, {@link FRAGMENT_WORDS} a row in id order, zero rows after the last (f64, {@link FRAGMENT_LAYOUT}). */
  readonly fragmentsField: FieldDescriptor;
  private host: SolverHost | null = null;
  private breakables: BreakableWorld | null = null;
  /** The last serial taken of each impacts field, then of the solver's own ring, then the own ring's last serial given. */
  private taken: Region | null = null;
  private fragments: Region | null = null;
  /** Impacts given by `applyImpact`, waiting for the next step. */
  private own: Region | null = null;
  /** Breaks placed by {@link BreakableSolver.breakAt}: impact rows whose last word is 1 (waiting), 2 (waiting, to push) or 0 (empty). */
  private timed: Region | null = null;
  /** The breakable world's own state (island ids, then its snapshot words), so the world snapshots and hashes it. */
  private mirror: Region | null = null;
  /** What the solver last wrote to `mirror`: a restore that changed the region is put back into the breakable world. */
  private kept = new Float64Array(0);
  private time = 0;
  private impactCount = 0;
  private fragmentCount = 0;

  /**
   * @param impacts - the impacts fields it reads ({@link impactsField} of each writer); a field nobody writes yet is skipped.
   * @param id - the solver's id (default `'breakable'`).
   */
  constructor(
    readonly impacts: readonly FieldDescriptor[] = [],
    readonly id = 'breakable',
  ) {
    for (const field of impacts)
      if (!field || field.kind !== 'particleSet' || !field.name.endsWith(':impacts'))
        throw breakableInput('A BreakableSolver reads impacts fields; pass impactsField(writerId) of each writer');
    this.fragmentsField = {
      name: `${id}:fragments`,
      kind: 'particleSet',
      quantity: 'fragment id, parent, body row, mass, centre of mass, velocity, angular velocity, volume, age, asleep',
      unit: '1, 1, 1, kg, m, m/s, rad/s, m^3, s, 1',
      centring: 'particle',
    };
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => 0,
      fields: [
        ...this.impacts.map((field) => ({ field, access: 'read' as const, optional: true })),
        { field: BODIES_FIELD, access: 'read' },
        { field: this.fragmentsField, access: 'write' },
      ],
    };
  }

  init(host: SolverHost, params: BreakableSolverParams): void {
    const breakables = params?.breakables;
    if (!breakables || typeof breakables.deposit !== 'function' || typeof breakables.takeSnapshot !== 'function')
      throw breakableInput('A BreakableSolver needs its BreakableWorld: world.add(solver, { breakables })');
    this.taken = host.allocate('taken', (this.impacts.length + 2) * 8, 'f64', 1);
    this.fragments = host.allocate(
      'fragments',
      Math.max(1, breakables.maxDebris) * FRAGMENT_WORDS * 8,
      'f64',
      FRAGMENT_LAYOUT,
    );
    this.own = host.allocate('impacts', OWN_ROWS * IMPACT_WORDS * 8, 'f64', IMPACT_LAYOUT);
    this.timed = host.allocate('timed', TIMED_ROWS * IMPACT_WORDS * 8, 'f64', IMPACT_LAYOUT);
    this.mirror = host.allocate('breakables', 64 * 8, 'f64', 1);
    this.host = host;
    this.breakables = breakables;
    // A restore of the world reaches the breakable world before the rigid step's contacts are judged against it.
    breakables.physics.attach({ beforeStep: () => this.pull(), dispose: () => {} });
    this.push();
  }

  private live(): SolverHost {
    if (!this.host) throw state('BreakableSolver is not in a world yet; add it with world.add(solver, { breakables })');
    return this.host;
  }

  private words(region: Region): Float64Array {
    return new Float64Array(this.host!.memory.buffer, region.byteOffset, region.byteLength / 8);
  }

  /** Puts a restored `mirror` back into the breakable world. */
  private pull(): void {
    const words = this.words(this.mirror!);
    let changed = false;
    for (let k = 0; k < this.kept.length && !changed; k++) changed = !Object.is(words[k], this.kept[k]);
    if (!changed) return;
    const islands = words[0]!,
      length = words[1]!;
    if (
      !(Number.isInteger(islands) && islands >= 0 && Number.isInteger(length) && length >= 0) ||
      2 + islands + length > words.length
    )
      throw state('The snapshot holds no breakable state this solver wrote; restore a snapshot of this world');
    this.breakables!.restoreSnapshot({
      islands: Array.from(words.subarray(2, 2 + islands)),
      words: words.slice(2 + islands, 2 + islands + length),
    });
    this.kept = words.slice(0, 2 + islands + length);
  }

  /** Copies the breakable world's state into `mirror`. ponytail: a whole copy a call; write only on change if it shows in a profile. */
  private push(): void {
    const snapshot = this.breakables!.takeSnapshot(),
      need = 2 + snapshot.islands.length + snapshot.words.length;
    // Room to spare, so the pairs in contact coming and going between a snapshot and its restore do not move the region.
    if (need * 8 > this.mirror!.byteLength) {
      // The next power of two at or above four times the need, by doubling: a host's log2 may round differently.
      let room = 1;
      while (room < need * 4) room *= 2;
      this.mirror = this.host!.resize(this.mirror!, room * 8);
    }
    const words = this.words(this.mirror!);
    words.fill(0);
    words[0] = snapshot.islands.length;
    words[1] = snapshot.words.length;
    words.set(snapshot.islands, 2);
    words.set(snapshot.words, 2 + snapshot.islands.length);
    this.kept = words.slice(0, need);
  }

  /** Takes the rows of `rows` after serial `last`, in serial order; returns the last serial taken. */
  private take(rows: Float64Array, last: number, name: string): number {
    const count = Math.floor(rows.length / IMPACT_WORDS);
    for (;;) {
      const serial = last + 1,
        o = ((serial - 1) % count) * IMPACT_WORDS;
      if (count === 0 || rows[o + 11] !== serial) break;
      const energy = rows[o + 7]!;
      const made = this.breakables!.deposit({
        point: [rows[o]!, rows[o + 1]!, rows[o + 2]!],
        direction: [rows[o + 3]!, rows[o + 4]!, rows[o + 5]!],
        impulse: rows[o + 6]!,
        ...(energy >= 0 ? { energy } : {}),
        area: rows[o + 8]!,
        bodyRow: rows[o + 9]!,
      });
      this.impactCount++;
      this.fragmentCount += made.length;
      last = serial;
    }
    // A serial past the next one means the writer lapped the ring before its rows were taken.
    for (let o = 0; o + IMPACT_WORDS <= rows.length; o += IMPACT_WORDS)
      if (rows[o + 11]! > last)
        throw state(
          `Impacts field '${name}' lost rows: serial ${rows[o + 11]} is there and ${last + 1} is not; give the writer a longer ring (more rows than it writes between two steps of the breakable solver)`,
        );
    return last;
  }

  step(context: StepContext, _dt: number): void {
    this.live();
    this.pull();
    this.time = (context.tick + 1) / rateOf(context.level);
    const taken = this.words(this.taken!).slice();
    for (let i = 0; i < this.impacts.length; i++) {
      const name = this.impacts[i]!.name,
        region = context.inputs.get(name)?.region;
      if (!region) continue;
      if (region.type !== 'f64' || region.layout !== IMPACT_LAYOUT)
        throw state(`Impacts field '${name}' must be f64 rows of layout ${IMPACT_LAYOUT}; see IMPACT_WORDS`);
      const rows = new Float64Array(
        (region.memory ?? this.host!.memory).buffer,
        region.byteOffset,
        region.byteLength / 8,
      );
      taken[i] = this.take(rows.slice(), taken[i]!, name);
    }
    const n = this.impacts.length;
    taken[n] = this.take(this.words(this.own!).slice(), taken[n]!, `${this.id}:applyImpact`);
    this.words(this.taken!).set(taken);
    this.takeTimed();

    const live = [...this.breakables!.debris].sort((a, b) => a.id - b.id);
    if (live.length * FRAGMENT_WORDS * 8 > this.fragments!.byteLength)
      this.fragments = this.host!.resize(this.fragments!, live.length * 2 * FRAGMENT_WORDS * 8);
    const out = this.words(this.fragments!);
    out.fill(0);
    for (let k = 0; k < live.length; k++) {
      const f = live[k]!,
        body = f.body;
      out.set(
        [
          f.id,
          f.parent.id,
          body.row,
          f.mass,
          ...body.position,
          ...body.linearVelocity,
          ...body.angularVelocity,
          f.volume,
          f.age,
          f.sleeping ? 1 : 0,
        ],
        k * FRAGMENT_WORDS,
      );
    }
  }

  /**
   * An impact from code that is not a solver with a field of its own (an ExplosionSolver or BlastSolver given this
   * solver as its `breakables`, a script): it is kept in the solver's state and taken at its next step, after the rigid
   * step, as a row of an impacts field is, with `impulse` its impulse and direction and `radius` the reach. The caller
   * delivers the momentum (`bodyImpulses`); to push bodies as well, call {@link BreakableWorld.applyImpact}.
   */
  applyImpact(point: Vec3, impulse: Vec3, radius = 0): void {
    this.live();
    const j = hypot(impulse[0], impulse[1], impulse[2]);
    if (![...point, j, radius].every(Number.isFinite) || !(j > 0) || radius < 0)
      throw breakableInput('applyImpact needs a finite point, an impulse vector above 0 and a radius of 0 or more');
    const marks = this.words(this.taken!),
      n = this.impacts.length,
      serial = marks[n + 1]! + 1;
    let rows = this.own!.byteLength / 8 / IMPACT_WORDS;
    if (serial - marks[n]! > rows) {
      // Full of rows not taken yet: a longer ring, its waiting rows moved to their places in it.
      const old = this.words(this.own!).slice();
      this.own = this.host!.resize(this.own!, rows * 2 * IMPACT_WORDS * 8);
      const grown = this.words(this.own);
      grown.fill(0);
      for (let o = 0; o < old.length; o += IMPACT_WORDS)
        grown.set(old.subarray(o, o + IMPACT_WORDS), ((old[o + 11]! - 1) % (rows * 2)) * IMPACT_WORDS);
      rows *= 2;
    }
    this.words(this.own!).set(
      [
        ...point,
        impulse[0] / j,
        impulse[1] / j,
        impulse[2] / j,
        j,
        -1,
        Math.PI * radius * radius,
        -1,
        this.time,
        serial,
      ],
      ((serial - 1) % rows) * IMPACT_WORDS,
    );
    this.words(this.taken!)[n + 1] = serial;
  }

  /**
   * A break placed for film: at `time` seconds on the world's clock the impact lands, in the step whose end reaches that
   * time (a time already past lands in the next step). It waits in the solver's state, so a snapshot taken before it
   * lands carries it and a restore replays it exactly; the pieces are the body's `seed`'s. Breaks due in one step land
   * in order of time, then of placing.
   * @param time - seconds on the world's clock, 0 or more.
   * @param impact - the impact, as {@link BreakableWorld.deposit} takes it.
   * @throws MargoError (`unsupported`) for a value out of range, and for a push with no direction, no impulse or a `bodyRow`.
   */
  breakAt(time: number, impact: BreakableImpact, options: TimedBreakOptions = {}): void {
    this.live();
    const {
      point,
      direction = [0, 0, 0],
      impulse,
      energy = -1,
      area = 0,
      bodyRow = -1,
    } = impact ?? ({} as BreakableImpact);
    const length =
      Array.isArray(direction) || ArrayBuffer.isView(direction)
        ? hypot(direction[0]!, direction[1]!, direction[2]!)
        : Number.NaN;
    if (
      !(time >= 0 && Number.isFinite(time)) ||
      !point ||
      ![point[0], point[1], point[2], length].every(Number.isFinite) ||
      !(impulse >= 0 && Number.isFinite(impulse)) ||
      !(impact.energy === undefined || (energy >= 0 && Number.isFinite(energy))) ||
      !(area >= 0 && Number.isFinite(area)) ||
      !(Number.isInteger(bodyRow) && bodyRow >= -1) ||
      !(impulse > 0 || energy > 0)
    )
      throw breakableInput(
        'breakAt needs a time of 0 s or more and an impact with a finite point, an impulse or an energy above 0, an area of 0 or more and a bodyRow of -1 or a body row',
      );
    const push = options.push === true;
    if (push && !(length > 0 && impulse > 0 && bodyRow === -1))
      throw breakableInput(
        'A pushing break needs a direction and an impulse above 0 and reaches every body within its area; give both and leave bodyRow out',
      );
    let rows = this.words(this.timed!),
      at = 0;
    while (at < rows.length && rows[at + 11] !== 0) at += IMPACT_WORDS;
    if (at === rows.length) {
      this.timed = this.host!.resize(this.timed!, rows.length * 2 * 8);
      rows = this.words(this.timed);
      rows.fill(0, at);
    }
    const unit = length > 0 ? 1 / length : 0;
    rows.set(
      [
        point[0],
        point[1],
        point[2],
        direction[0]! * unit,
        direction[1]! * unit,
        direction[2]! * unit,
        impulse,
        energy,
        area,
        bodyRow,
        time,
        push ? 2 : 1,
      ],
      at,
    );
  }

  /** Lands the placed breaks whose time this step's end has reached, in order of time, then of row. */
  private takeTimed(): void {
    const rows = this.words(this.timed!).slice(),
      due: number[] = [];
    for (let o = 0; o < rows.length; o += IMPACT_WORDS)
      if (rows[o + 11]! > 0 && rows[o + 10]! <= this.time) due.push(o);
    due.sort((a, b) => rows[a + 10]! - rows[b + 10]! || a - b);
    for (const o of due) {
      const point: Vec3 = [rows[o]!, rows[o + 1]!, rows[o + 2]!],
        j = rows[o + 6]!,
        energy = rows[o + 7]!,
        area = rows[o + 8]!;
      // Marked taken before it lands: a break that throws is not tried again every step.
      this.words(this.timed!)[o + 11] = 0;
      const made =
        rows[o + 11] === 2
          ? this.breakables!.applyImpact(
              point,
              [rows[o + 3]! * j, rows[o + 4]! * j, rows[o + 5]! * j],
              area > 0 ? Math.sqrt(area / Math.PI) : undefined,
            )
          : this.breakables!.deposit({
              point,
              direction: [rows[o + 3]!, rows[o + 4]!, rows[o + 5]!],
              impulse: j,
              ...(energy >= 0 ? { energy } : {}),
              area,
              bodyRow: rows[o + 9]!,
            });
      this.impactCount++;
      this.fragmentCount += made.length;
    }
  }

  exportPorts(tick: number): readonly Port[] {
    this.live();
    return [{ field: this.fragmentsField.name, region: this.fragments!, tick, cell: [0, 0, 0] }];
  }

  importPorts(_tick: number): void {}

  stateRegions(): readonly Region[] {
    this.live();
    this.pull();
    this.push();
    return [this.taken!, this.fragments!, this.own!, this.timed!, this.mirror!];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** A copy of the fragments field's rows: {@link FRAGMENT_WORDS} a live fragment, in id order, as of the last step. */
  fragmentRows(): Float64Array {
    this.live();
    const rows = this.words(this.fragments!);
    let end = 0;
    while (end < rows.length && rows[end]! > 0) end += FRAGMENT_WORDS;
    return rows.slice(0, end);
  }

  /** The work so far. */
  get counts(): BreakableSolverCounts {
    return { impacts: this.impactCount, fragments: this.fragmentCount };
  }
}
