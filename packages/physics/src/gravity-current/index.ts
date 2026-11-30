// Dusty gravity currents over terrain (EARTH-03): a blast's base surge, a pyroclastic density current, a powder avalanche's
// dust cloud, a dust front. One depth-averaged current on the terrain bed's cells (./scheme.ts: well-balanced HLL over the
// bed, wet and dry fronts), its grains settling, air entrained, heat mixed, the bed's drag and lift-off where it turns
// lighter than the air (./model.ts, after de' Michieli Vitturi, Esposti Ongaro and Engwell's IMEX_SfloW2D v2), its deposit
// laid on the bed through `bedChange`. Every value it steps on is world state, so a snapshot replays it exactly.
import { BED_CHANGE_FIELD, BED_FIELD, BED_LAYOUT, BedChange, type BedShape, bedVertexCount } from '../earth/bed.js';
import { CRATER_GROUNDS, type CraterGround, checkGround, craterSize } from '../crater/law.js';
import { EXPLOSION_WORDS } from '../explosive/solver.js';
import { regionWords } from '../world/memory.js';
import type {
  Cell,
  FieldDescriptor,
  Port,
  RateLevel,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from '../world/solver.js';
import { MargoError } from '@margoengine/math/errors';
import { exp, hypot, pow } from '@margoengine/math/pinned';
import {
  type Ambient,
  ambientOf,
  type CurrentAmbient,
  frontResistance,
  frontRichardson,
  type GrainClass,
  HINDERED,
  mixture,
  settlingSpeed,
  type SourceResult,
  stratification,
  sourceStep,
} from './model.js';
import { advanceCurrent, CurrentScratch, DRY, stableStep } from './scheme.js';

export {
  ambientOf,
  entrainmentCoefficient,
  frontFroude,
  frontResistance,
  frontRichardson,
  HINDERED,
  mixture,
  settlingSpeed,
  stratification,
} from './model.js';
export type { Ambient, CurrentAmbient, GrainClass } from './model.js';

/** A coded refusal of the gravity-current entry. */
function currentError(message: string, code: 'unsupported' | 'state' = 'unsupported'): MargoError {
  return new MargoError(code, `${message} See https://margoengine.com/errors#gravity-currents`);
}

/** A column of dusty gas let go at `time` s: a cylinder at `position` [x, z] m, `radius` and `height` m. */
export interface CurrentRelease {
  readonly position: readonly [number, number];
  readonly radius: number;
  readonly height: number;
  /** Each grain class's volume fraction, 0 to the packed 0.62 in all. */
  readonly fractions: readonly number[];
  /** The gas's temperature, K (default the ambient's). */
  readonly temperature?: number;
  /** When it is let go, s (default 0). */
  readonly time?: number;
  /**
   * Over how long it pours in, s (default 0, at once): its volume arrives at an even rate from `time`, standing on the
   * same cells, as a collapsing column feeds a base surge or a vent a flow.
   */
  readonly duration?: number;
}

/**
 * The base surge a buried charge sends out (with the solver reading an ExplosionSolver's explosions): the ejecta column
 * over its crater falls back and pours out as a dusty current. Defaults calibrated to Pre-Schooner Delta's surge (20 t,
 * basalt, 12.7 m down, in its measured unstable air, lapse 0.0249 K/m; PNE-503 Table I and Fig. 2) and checked on Alfa,
 * Charlie and Dugout, which were not fitted.
 */
export interface SurgeColumn {
  /** The ground the crater is dug in (default CRATER_GROUNDS.drySoil, as the CraterSolver's). */
  readonly ground?: CraterGround;
  /**
   * The column's height, m: `vented` times the volume the charge's vented gas fills at the ground's pressure, its air
   * share's energy E_air over p0 = 101,325 Pa, spread over the crater, so a deeper charge, venting less, sends a lower
   * column and a shorter surge (default 4, fitted to Pre-Schooner Delta).
   */
  readonly vented?: number;
  /** Instead of `vented`, a fixed height in crater radii (default none). */
  readonly height?: number;
  /** The share of the thrown mass that rides the surge as dust (default 0.05). */
  readonly dust?: number;
  /**
   * Over how long the column pours out, s (default 5), from when its dust has fallen back from its top, sqrt(2 H / g) after
   * the charge goes off.
   */
  readonly duration?: number;
  /** How the dust splits over the grain classes (default evenly). */
  readonly shares?: readonly number[];
  /** The column's gas temperature, K (default the ambient's). */
  readonly temperature?: number;
}

/**
 * A dense core below the current (a powder avalanche's flowing snow, a pyroclastic flow's basal avalanche) and how it feeds
 * the current, by H. Vicari and D. Issler's (2024, MoT-PSA) suspension law: the current's drag on the core,
 * k12 rho2 |u2 - u1|^2, beyond the core's resistance to suspension, tau_s exp(-gamma_s |u1|), takes up a bulk depth a
 * second of (k12 rho2 |u2 - u1|^2 - tau_su) / (rho1 |u2 - u1|), with the core's velocity.
 */
export interface CoreParams {
  /** The core's bulk density rho1, kg/m^3: at most 0.62 of its grain class's density (its solids join that class). */
  readonly density: number;
  /** The grain class its solids join (default 0). */
  readonly grain?: number;
  /** The interfacial drag coefficient k12 (default 0.05, Vicari and Issler's Lom case; they expect 0.04 to 1). */
  readonly drag?: number;
  /** The core's resistance to suspension at rest tau_s, Pa (default 1,000, their Lom case's light dry snow). */
  readonly strength?: number;
  /** How fast that resistance falls with the core's speed gamma_s, s/m (default 1, theirs). */
  readonly decay?: number;
}

/** What a {@link GravityCurrentSolver} is made from. */
export interface GravityCurrentParams {
  /** The terrain bed's grid (the TerrainBed's shape): the current runs on its cells. */
  readonly bed: BedShape;
  /** The grain classes, 1 to 8. */
  readonly grains: readonly GrainClass[];
  /** The air (or water) around it (defaults in `ambientOf`). */
  readonly ambient?: CurrentAmbient;
  /** The ambient's depth over the bed, m (default Infinity, open air): a current filling more of it runs slower (Fr(h / H)). */
  readonly ambientDepth?: number;
  /** The bed's drag coefficient f (default 0.004; IMEX_SfloW2D v2 gives 0.001 to 0.02). */
  readonly friction?: number;
  /** The deposit's packed solids fraction (default 0.6): its thickness is the settled volume over it. */
  readonly packing?: number;
  /** The base surges of the explosions it reads (constructed with an ExplosionSolver's id): their column (defaults in {@link SurgeColumn}). */
  readonly surge?: SurgeColumn;
  /** The dense core below (with the solver built with a GranularFlowSolver's id): what it is made of and how it suspends. */
  readonly core?: CoreParams;
  /** Columns let go (default none). */
  readonly releases?: readonly CurrentRelease[];
  /** Let the current leave across the grid's edges (default true); false holds it in by walls. */
  readonly open?: boolean;
  /** Its rate level (default 0). */
  readonly rate?: RateLevel;
}

/** Words of the ledger: released volume, entrained, lofted, left the grid (m^3), lofted heat (J); then per class released, settled, lofted, left (m^3). */
const LEDGER_HEAD = 5;
/** The layout of the lofted field: one f64 per bed vertex, as ATMO-06's dust field reads it. */
const LOFTED_LAYOUT = 1;

/** Runs dusty gravity currents on the terrain bed. Reads `bed` (when a TerrainBed is in the world), adds to `bedChange`, and publishes `${id}:current`. */
export class GravityCurrentSolver implements Solver<GravityCurrentParams> {
  readonly currentField: FieldDescriptor;
  private host!: SolverHost;
  private shape!: BedShape;
  private grains: readonly GrainClass[] = [];
  private speeds: number[] = [];
  private ambient!: Ambient;
  private n2 = 0;
  private friction = 0.004;
  private ambientDepth = Number.POSITIVE_INFINITY;
  private floors!: Float64Array;
  private packing = 0.6;
  private open = true;
  private level: RateLevel = 0;
  private g = 9.80665;
  private releases: readonly CurrentRelease[] = [];
  private readonly explosionsField: FieldDescriptor | null;
  /**
   * The grains its cells lift off, kg/(m^2 s) per bed vertex over its last step: an `AirborneSolver` reading it as its
   * `dustField` carries them on (ATMO-06), the same mass.
   */
  readonly loftedField: FieldDescriptor;
  private lofted!: Region;
  /**
   * With a dense core below: the bulk depth a second this current asks of each of its cells (m/s), by Vicari and Issler's
   * suspension law; a `GranularFlowSolver` loaded with it as `suspension` gives that up.
   */
  readonly suspensionField: FieldDescriptor;
  private readonly coreFields: { flow: FieldDescriptor; suspended: FieldDescriptor } | null;
  private core!: Required<CoreParams>;
  private asked: Region | null = null;
  private seen: Region | null = null;
  private surgeColumn!: Required<Omit<SurgeColumn, 'temperature' | 'height'>> & {
    temperature: number;
    height: number | undefined;
  };
  private cells = 0;
  private state!: Region;
  private ledger!: Region;
  private released!: Region;
  private change!: BedChange;
  private scratch!: CurrentScratch;
  private gp!: Float64Array;
  private bedCells!: Float64Array;
  private out!: SourceResult;
  private cell: Cell = [0, 0, 0];
  private work = { steps: 0, faces: 0 };

  /**
   * @param id The solver's id (default `'current'`).
   * @param explosions An ExplosionSolver's id whose buried charges send out base surges (default none).
   * @param core A GranularFlowSolver's id whose dense layer below feeds the current by suspension (default none): load that
   * flow with `suspension: this.suspensionField`, and give `core` in the params.
   */
  constructor(
    readonly id = 'current',
    explosions?: string,
    core?: string,
  ) {
    this.coreFields = core
      ? {
          flow: {
            name: `${core}.flow`,
            kind: 'uniformGrid',
            centring: 'cell',
            quantity: 'granularFlowState',
            unit: 'SI',
          },
          suspended: {
            name: `${core}.suspended`,
            kind: 'uniformGrid',
            centring: 'cell',
            quantity: 'granularSuspension',
            unit: 'm/s, m',
          },
        }
      : null;
    this.suspensionField = {
      name: `${id}:suspension`,
      kind: 'uniformGrid',
      quantity: 'bulk depth rate asked of a dense layer',
      unit: 'm/s',
      centring: 'cell',
    };
    this.explosionsField = explosions
      ? {
          name: `${explosions}:explosions`,
          kind: 'particleSet',
          quantity: 'explosion source position, time, energy, air and ground energy, scaled depth, gas mass',
          unit: 'm, s, J, m J^-1/3, kg',
          centring: 'particle',
        }
      : null;
    this.loftedField = {
      name: `${id}:lofted`,
      kind: 'uniformGrid',
      quantity: 'lofted grain mass flux',
      unit: 'kg/(m^2 s)',
      centring: 'vertex',
    };
    this.currentField = {
      name: `${id}:current`,
      kind: 'uniformGrid',
      quantity: 'gravity current depth, discharge, grain fractions and temperature per cell',
      unit: 'm, m^2/s, 1, K',
      centring: 'cell',
    };
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: this.level,
      stableRate: () => this.level,
      fields: [
        { field: BED_FIELD, access: 'read' },
        ...(this.explosionsField ? [{ field: this.explosionsField, access: 'read' as const }] : []),
        { field: BED_CHANGE_FIELD, access: 'accumulate' },
        { field: this.currentField, access: 'write' },
        { field: this.loftedField, access: 'write' },
        ...(this.coreFields
          ? [
              { field: this.coreFields.flow, access: 'read' as const },
              { field: this.coreFields.suspended, access: 'read' as const },
              { field: this.suspensionField, access: 'write' as const },
            ]
          : []),
      ],
    };
  }

  init(host: SolverHost, params: GravityCurrentParams): void {
    if (!params?.bed)
      throw currentError("A GravityCurrentSolver needs the bed's grid: world.add(solver, {bed, grains}).");
    const { columns, rows, width, depth } = params.bed;
    this.shape = { columns, rows, width, depth, centre: params.bed.centre ?? [0, 0] };
    const grains = params.grains ?? [];
    if (!(grains.length >= 1 && grains.length <= 8))
      throw currentError(`A gravity current carries 1 to 8 grain classes (got ${grains.length}); pass them.`);
    for (const k of grains)
      if (!(k.diameter >= 0 && k.density > 0 && Number.isFinite(k.diameter * k.density)))
        throw currentError(
          `A grain class is {diameter, density}, m and kg/m^3, 0 or more and above 0 (got ${k.diameter}, ${k.density}).`,
        );
    const friction = params.friction ?? 0.004,
      packing = params.packing ?? 0.6;
    if (!(friction >= 0 && friction <= 1)) throw currentError(`The bed's drag f is 0 to 1 (got ${friction}).`);
    if (!(packing > 0 && packing <= 1))
      throw currentError(`The deposit's packing is above 0 and at most 1 (got ${packing}).`);
    const [gx, gy, gz] = host.gravity;
    this.g = hypot(gx, gy, gz);
    if (!(this.g > 0))
      throw currentError('A gravity current needs gravity: it is its weight that drives it. Give the world gravity.');
    this.host = host;
    this.cell = host.cell;
    this.grains = grains;
    this.ambient = ambientOf(params.ambient);
    const lapse = this.ambient.lapse;
    if (lapse !== undefined && !(Number.isFinite(lapse) && Math.abs(lapse) <= 0.1))
      throw currentError(
        `The air's lapse rate is a finite fall of temperature with height within 0.1 K/m (got ${lapse}).`,
      );
    this.speeds = grains.map((k) => settlingSpeed(k, this.ambient, this.g));
    this.n2 = stratification(this.ambient, this.g).n2;
    this.friction = friction;
    this.ambientDepth = params.ambientDepth ?? Number.POSITIVE_INFINITY;
    if (!(this.ambientDepth > 0))
      throw currentError(`The ambient's depth is above 0 m, or Infinity for open air (got ${this.ambientDepth}).`);
    this.packing = packing;
    this.open = params.open ?? true;
    this.level = params.rate ?? 0;
    this.releases = params.releases ?? [];
    const sc = params.surge ?? {},
      shares = sc.shares ?? grains.map(() => 1 / grains.length),
      shareSum = shares.reduce((a, b) => a + b, 0);
    this.surgeColumn = {
      ground: sc.ground ?? CRATER_GROUNDS.drySoil,
      vented: sc.vented ?? 4,
      height: sc.height,
      dust: sc.dust ?? 0.05,
      duration: sc.duration ?? 5,
      shares,
      temperature: sc.temperature ?? this.ambient.temperature,
    };
    checkGround(this.surgeColumn.ground);
    const c = this.surgeColumn;
    if (
      !(
        c.vented > 0 &&
        (c.height === undefined || c.height > 0) &&
        c.dust >= 0 &&
        c.dust <= 1 &&
        c.duration >= 0 &&
        c.temperature > 0
      ) ||
      shares.length !== grains.length ||
      !shares.every((v) => v >= 0) ||
      !(Math.abs(shareSum - 1) < 1e-9)
    )
      throw currentError(
        `A surge column is {vented above 0, height (if given) above 0 crater radii, dust 0 to 1, duration 0 or more s, shares one per grain class summing to 1, temperature above 0 K} (got ${c.vented}, ${c.height}, ${c.dust}, ${c.duration}, ${shares.length} shares summing to ${shareSum}, ${c.temperature}).`,
      );
    for (const r of this.releases) {
      const solids = r.fractions.reduce((a, b) => a + b, 0);
      if (
        r.fractions.length !== grains.length ||
        !(solids >= 0 && solids <= 0.62) ||
        !(r.radius > 0 && r.height > 0) ||
        !((r.duration ?? 0) >= 0)
      )
        throw currentError(
          `A release is {position, radius, height, fractions} with one fraction per grain class, 0.62 in all at most, a radius and height above 0 and a duration of 0 or more (got ${r.fractions.length} fractions, ${solids} in all, ${r.radius}, ${r.height}, ${r.duration ?? 0}).`,
        );
    }
    this.cells = columns * rows;
    const K = grains.length,
      fields = 3 + K + 1;
    this.state = host.allocate('state', this.cells * fields * 8, 'f64', BED_LAYOUT);
    this.ledger = host.allocate('ledger', (LEDGER_HEAD + 4 * K) * 8, 'f64', BED_LAYOUT);
    this.released = host.allocate('released', Math.max(1, this.releases.length), 'u8', BED_LAYOUT);
    this.change = new BedChange(host, this.shape);
    this.lofted = host.allocate('lofted', bedVertexCount(this.shape) * 8, 'f64', LOFTED_LAYOUT);
    if (this.coreFields) {
      const c = params.core;
      if (!c) throw currentError('A current built over a dense core needs `core`: its density and how it suspends.');
      this.core = { grain: 0, drag: 0.05, strength: 1000, decay: 1, ...c };
      const k = this.grains[this.core.grain];
      if (
        !k ||
        !Number.isInteger(this.core.grain) ||
        !(this.core.density > 0 && this.core.density <= HINDERED.packed * k.density) ||
        !(this.core.drag > 0 && this.core.strength >= 0 && this.core.decay >= 0)
      )
        throw currentError(
          `A core is {density above 0 and at most 0.62 of its grain class's, grain a class's index, drag above 0, strength and decay 0 or more} (got ${this.core.density}, ${this.core.grain}, ${this.core.drag}, ${this.core.strength}, ${this.core.decay}).`,
        );
      this.asked = host.allocate('asked', this.cells * 8, 'f64', LOFTED_LAYOUT);
      this.seen = host.allocate('seen', this.cells * 8, 'f64', LOFTED_LAYOUT);
    }
    this.scratch = new CurrentScratch(this.cells, K + 1);
    this.floors = new Float64Array(this.cells);
    this.gp = new Float64Array(this.cells);
    this.bedCells = new Float64Array(this.cells);
    this.out = {
      settled: Array.from({ length: K }, () => new Float64Array(this.cells)),
      lofted: { volume: 0, grains: new Float64Array(K), heat: 0 },
      loftedMass: new Float64Array(this.cells),
      entrained: 0,
    };
  }

  /** The current's arrays as views of the world's memory (taken afresh: memory may grow). */
  private arrays() {
    const words = regionWords(this.host.memory, this.state) as Float64Array,
      n = this.cells,
      K = this.grains.length,
      at = (j: number) => words.subarray(j * n, (j + 1) * n);
    return { h: at(0), hu: at(1), hv: at(2), hs: Array.from({ length: K + 1 }, (_, k) => at(3 + k)) };
  }

  private f64(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }

  step(context: StepContext, dt: number): void {
    this.cell = context.cell;
    this.change.clear();
    this.f64(this.lofted).fill(0);
    const { columns, rows, width, depth } = this.shape,
      dx = width / columns,
      dz = depth / rows,
      area = dx * dz,
      grid = { columns, rows, dx, dz },
      K = this.grains.length,
      ledger = this.f64(this.ledger);
    // The bed under each cell: the mean of its four corners (flat without a TerrainBed).
    const port = context.inputs.get(BED_FIELD.name),
      vertices = port ? (regionWords(this.host.memory, port.region) as Float32Array) : null;
    for (let c = 0; c < columns; c++)
      for (let r = 0; r < rows; r++) {
        const v = (cc: number, rr: number) => (vertices ? vertices[rr + (rows + 1) * cc]! : 0);
        this.bedCells[c + columns * r] = 0.25 * (v(c, r) + v(c + 1, r) + v(c, r + 1) + v(c + 1, r + 1));
      }
    const time = (context.tick + 1) * dt,
      flags = regionWords(this.host.memory, this.released) as Uint8Array,
      s = this.arrays();
    // Columns let go this step: cells whose centres lie within each column's radius fill to its height, at once or, over
    // a `duration`, by the share of it this step covers.
    const shareOf = (t0: number, span: number) =>
      span > 0 ? (Math.min(time, t0 + span) - Math.max(time - dt, t0)) / span : 1;
    this.releases.forEach((rel, i) => {
      const t0 = rel.time ?? 0,
        span = rel.duration ?? 0;
      if (flags[i] || t0 > time) return;
      if (span <= 0 || time >= t0 + span) flags[i] = 1;
      const share = shareOf(t0, span);
      if (share > 0)
        this.pour(
          rel.position[0],
          rel.position[1],
          rel.radius,
          rel.height * share,
          rel.fractions,
          rel.temperature ?? this.ambient.temperature,
          s,
          ledger,
          area,
        );
    });
    // Base surges: each buried charge that has gone off pours its column out over its crater.
    if (this.explosionsField) this.surgeStep(context, time, dt, s, ledger, area);
    // The dense core below: take up what it gave since last seen, then ask of it for the next step.
    if (this.coreFields) this.coreStep(context, s, ledger, area);
    // The step in stable substeps: fluxes, then the sources split after them.
    let left = dt;
    this.sources(s, 0, area, ledger);
    while (left > 1e-12) {
      const sub = Math.min(left, stableStep(grid, s, this.gp, 0.4, this.n2));
      const gone = advanceCurrent(grid, s, this.gp, this.bedCells, sub, this.open, this.scratch, this.n2);
      ledger[3]! += gone[0]!;
      for (let k = 0; k < K; k++) ledger[LEDGER_HEAD + 4 * k + 3]! += gone[1 + k]!;
      frontRichardson(s, grid, this.ambientDepth, this.floors);
      this.sources(s, sub, area, ledger);
      frontResistance(s, grid, this.ambientDepth, sub);
      left -= sub;
      this.work.steps++;
    }
    this.work.faces = this.scratch.faces;
    // The lifted grains as a flux over the step.
    const lofted = this.f64(this.lofted);
    for (let v = 0; v < lofted.length; v++) lofted[v] = lofted[v]! / dt;
  }

  /** Fills the cells within `radius` of (px, pz) by `height` m of current with `fractions` at `T` K, into the ledger. */
  private pour(
    px: number,
    pz: number,
    radius: number,
    height: number,
    fractions: readonly number[],
    T: number,
    s: ReturnType<GravityCurrentSolver['arrays']>,
    ledger: Float64Array,
    area: number,
  ): void {
    const { columns, rows, width, depth, centre } = this.shape,
      dx = width / columns,
      dz = depth / rows,
      K = this.grains.length;
    for (let c = 0; c < columns; c++)
      for (let r = 0; r < rows; r++) {
        const x = centre[0] - width / 2 + (c + 0.5) * dx,
          z = centre[1] - depth / 2 + (r + 0.5) * dz;
        if (hypot(x - px, z - pz) > radius) continue;
        const j = c + columns * r;
        s.h[j]! += height;
        for (let k = 0; k < K; k++) {
          s.hs[k]![j]! += fractions[k]! * height;
          ledger[LEDGER_HEAD + 4 * k]! += fractions[k]! * height * area;
        }
        s.hs[K]![j]! += T * height;
        ledger[0]! += height * area;
      }
  }

  /**
   * Pours each base surge's share of this step: a buried charge that has gone off pours its column over its crater from
   * its detonation time for the column's duration. Everything is worked out afresh from the explosion's row (time, energy,
   * depth, place), so the surges hold no state of their own.
   */
  private surgeStep(
    context: StepContext,
    time: number,
    dt: number,
    s: ReturnType<GravityCurrentSolver['arrays']>,
    ledger: Float64Array,
    area: number,
  ): void {
    const port = context.inputs.get(this.explosionsField!.name);
    if (!port) return;
    if (port.cell.some((v, k) => v !== context.cell[k]))
      throw currentError(
        `The explosions are in origin cell ${port.cell} and the current's bed in ${context.cell}; keep the ExplosionSolver and the GravityCurrentSolver in one cell.`,
      );
    const source = regionWords(this.host.memory, port.region) as Float64Array,
      n = Math.floor(source.length / EXPLOSION_WORDS),
      K = this.grains.length,
      col = this.surgeColumn,
      fractions = new Array<number>(K);
    // Each charge gone off: its place, crater, column volume this step (its own pour schedule) and dust.
    const vents: { x: number; z: number; R: number; volume: number; dust: number }[] = [];
    for (let i = 0; i < n; i++) {
      const e = i * EXPLOSION_WORDS,
        t0 = source[e + 3]!;
      if (source[e + 9] !== 1 || !(source[e + 6]! > 0) || t0 > time) continue;
      const energy = source[e + 4]!,
        size = craterSize(energy, source[e + 7]! * pow(energy, 1 / 3), col.ground, this.g);
      if (size.volume === 0) continue;
      const R = size.radius,
        // The column: what the vented gas fills at the ground's pressure (or a fixed height over the crater if given).
        volume = col.height !== undefined ? col.height * R * Math.PI * R * R : (col.vented * source[e + 5]!) / 101325;
      // A charge that vents nothing (contained) raises no column.
      if (!(volume > 0)) continue;
      // The pour starts once the column's dust has fallen back from its top, sqrt(2 H / g) after the charge went off,
      // at the end of this solver's step then (later than the step a reader of the explosions first sees it, in whichever
      // order the solvers step); this step pours the part of [start, start + duration] in (time - dt, time], or, at
      // once, all of it in the first step after the start.
      const fall = Math.sqrt((2 * volume) / (Math.PI * R * R) / this.g),
        span = col.duration,
        start = Math.ceil((t0 + fall) / dt - 1e-9) * dt,
        from = time - dt,
        share =
          span > 0
            ? (Math.min(time, start + span) - Math.max(from, start)) / span
            : Math.abs(from - start) < 0.5 * dt
              ? 1
              : 0;
      if (!(share > 0)) continue;
      vents.push({
        x: source[e]!,
        z: source[e + 2]!,
        R,
        volume: volume * share,
        // The dust: a share of the thrown mass, m^3 of solids at the ground's density per kg of grain.
        dust: col.dust * (col.ground.ejected ?? 0.6) * size.volume * col.ground.density * share,
      });
    }
    if (!vents.length) return;
    // Charges whose craters overlap vent as one column: the group's volume and dust over the union of its craters (a
    // row's trench, two charges a breath apart), each charge still pouring on its own schedule.
    const group = vents.map((_, i) => i),
      root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i]!)));
    for (let i = 0; i < vents.length; i++)
      for (let j = i + 1; j < vents.length; j++) {
        const a = vents[i]!,
          b = vents[j]!;
        if (hypot(a.x - b.x, a.z - b.z) < a.R + b.R) group[root(i)] = root(j);
      }
    const { columns, rows, width, depth, centre } = this.shape,
      dx = width / columns,
      dz = depth / rows;
    for (let g = 0; g < vents.length; g++) {
      if (root(g) !== g) continue;
      const members = vents.filter((_, i) => root(i) === g);
      let volume = 0,
        dust = 0;
      for (const m of members) {
        volume += m.volume;
        dust += m.dust;
      }
      // The footprint: every cell whose centre lies in any member's crater.
      const cells: number[] = [];
      for (let c = 0; c < columns; c++)
        for (let r = 0; r < rows; r++) {
          const x = centre[0] - width / 2 + (c + 0.5) * dx,
            z = centre[1] - depth / 2 + (r + 0.5) * dz;
          if (members.some((m) => hypot(x - m.x, z - m.z) <= m.R)) cells.push(c + columns * r);
        }
      if (!cells.length) continue;
      const height = volume / (cells.length * area);
      for (let k = 0; k < K; k++) fractions[k] = (col.shares[k]! * dust) / volume / this.grains[k]!.density;
      this.pourCells(cells, height, fractions, col.temperature, s, ledger, area);
    }
  }

  /** Fills `cells` by `height` m of current with `fractions` at `T` K, into the ledger. */
  private pourCells(
    cells: readonly number[],
    height: number,
    fractions: readonly number[],
    T: number,
    s: ReturnType<GravityCurrentSolver['arrays']>,
    ledger: Float64Array,
    area: number,
  ): void {
    const K = this.grains.length;
    for (const j of cells) {
      s.h[j]! += height;
      for (let k = 0; k < K; k++) {
        s.hs[k]![j]! += fractions[k]! * height;
        ledger[LEDGER_HEAD + 4 * k]! += fractions[k]! * height * area;
      }
      s.hs[K]![j]! += T * height;
      ledger[0]! += height * area;
    }
  }

  /**
   * Takes up what the dense core has given since this solver last looked (its running totals), with the core's velocity,
   * and asks each cell of it the suspension rate for the step to come.
   */
  private coreStep(
    context: StepContext,
    s: ReturnType<GravityCurrentSolver['arrays']>,
    ledger: Float64Array,
    area: number,
  ): void {
    const flowPort = context.inputs.get(this.coreFields!.flow.name),
      givenPort = context.inputs.get(this.coreFields!.suspended.name),
      asked = this.f64(this.asked!),
      seen = this.f64(this.seen!),
      K = this.grains.length,
      { grain, density, drag, strength, decay } = this.core,
      share = density / this.grains[grain]!.density,
      n = this.cells;
    if (!flowPort || !givenPort) {
      asked.fill(0);
      return;
    }
    const flow = regionWords(this.host.memory, flowPort.region) as Float64Array,
      given = regionWords(this.host.memory, givenPort.region) as Float64Array;
    if (flow.length !== 4 * n || given.length !== 2 * n)
      throw currentError(
        `The dense core's grid has ${flow.length / 4} cells and the current's ${n}; give both the terrain bed's grid.`,
      );
    for (let i = 0; i < n; i++) {
      const d1 = flow[4 * i]!,
        u1 = d1 > 1e-9 ? flow[4 * i + 1]! / d1 : 0,
        v1 = d1 > 1e-9 ? flow[4 * i + 2]! / d1 : 0;
      // Taken up: the bulk depth the core has given since last seen, its solids into the grain class, at its velocity.
      const delta = given[2 * i + 1]! - seen[i]!;
      seen[i] = given[2 * i + 1]!;
      if (delta > 0) {
        s.h[i]! += delta;
        s.hu[i]! += delta * u1;
        s.hv[i]! += delta * v1;
        s.hs[grain]![i]! += delta * share;
        s.hs[K]![i]! += delta * this.ambient.temperature;
        ledger[0]! += delta * area;
        ledger[LEDGER_HEAD + 4 * grain]! += delta * share * area;
      }
      // Asked for the next step: the current's drag on the core beyond the core's resistance (still air where none).
      const d2 = s.h[i]!,
        u2 = d2 > DRY ? s.hu[i]! / d2 : 0,
        v2 = d2 > DRY ? s.hv[i]! / d2 : 0,
        // The cloud's density from its own state (world memory), not a value kept from the last step.
        rho2 = d2 > DRY ? this.cloudDensity(s, i, d2) : this.ambient.density,
        slip = hypot(u2 - u1, v2 - v1),
        resist = strength * exp(-decay * hypot(u1, v1)),
        excess = drag * rho2 * slip * slip - resist;
      asked[i] = d1 > 1e-9 && excess > 0 && slip > 0 ? excess / (density * slip) : 0;
    }
  }

  /** The mixture density of cell `i`, `d` deep, kg/m^3, from its fractions and temperature. */
  private cloudDensity(s: ReturnType<GravityCurrentSolver['arrays']>, i: number, d: number): number {
    const K = this.grains.length,
      fractions = new Array<number>(K);
    for (let k = 0; k < K; k++) fractions[k] = s.hs[k]![i]! / d;
    return mixture(fractions, this.grains, s.hs[K]![i]! / d, this.ambient, this.g).density;
  }

  /** The sources over `dt`: settled grains to the bed as deposit, lofted and entrained volumes to the ledger. */
  private sources(s: ReturnType<GravityCurrentSolver['arrays']>, dt: number, area: number, ledger: Float64Array): void {
    sourceStep(
      s,
      this.grains,
      this.speeds,
      this.ambient,
      this.g,
      this.friction,
      dt,
      area,
      this.gp,
      this.out,
      this.floors,
    );
    if (dt === 0) return;
    const K = this.grains.length,
      { columns, rows } = this.shape,
      deltas = this.change.deltas,
      vertexArea = this.change.area;
    ledger[1]! += this.out.entrained;
    ledger[2]! += this.out.lofted.volume;
    ledger[4]! += this.out.lofted.heat;
    // The grains lifted off, as mass per square metre of each corner's area (the flux is this over the step, in step()).
    const lofted = this.f64(this.lofted),
      mass = this.out.loftedMass;
    for (let c = 0; c < columns; c++)
      for (let r = 0; r < rows; r++) {
        const m = mass[c + columns * r]! * area;
        if (m === 0) continue;
        for (const [cc, rr] of [
          [c, r],
          [c + 1, r],
          [c, r + 1],
          [c + 1, r + 1],
        ] as const) {
          const v = rr + (rows + 1) * cc;
          lofted[v]! += m / 4 / vertexArea[v]!;
        }
      }
    for (let k = 0; k < K; k++) {
      ledger[LEDGER_HEAD + 4 * k + 2]! += this.out.lofted.grains[k]!;
      const settled = this.out.settled[k]!;
      for (let c = 0; c < columns; c++)
        for (let r = 0; r < rows; r++) {
          const volume = settled[c + columns * r]! * area;
          if (volume === 0) continue;
          ledger[LEDGER_HEAD + 4 * k + 1]! += volume;
          // The cell's deposit, bulked by the packing, shared among its four corners by volume.
          for (const [cc, rr] of [
            [c, r],
            [c + 1, r],
            [c, r + 1],
            [c + 1, r + 1],
          ] as const) {
            const v = rr + (rows + 1) * cc;
            deltas[v]! += volume / this.packing / 4 / vertexArea[v]!;
          }
        }
    }
  }

  exportPorts(tick: number): readonly Port[] {
    return [
      this.change.port(tick, this.cell),
      { field: this.currentField.name, region: this.state, tick, cell: this.cell },
      { field: this.loftedField.name, region: this.lofted, tick, cell: this.cell },
      ...(this.asked ? [{ field: this.suspensionField.name, region: this.asked, tick, cell: this.cell }] : []),
    ];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return this.asked
      ? [this.state, this.ledger, this.released, this.lofted, this.asked, this.seen!, this.change.state]
      : [this.state, this.ledger, this.released, this.lofted, this.change.state];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** The current at cell (c, r): depth, m, velocity [u, v], m/s, each class's volume fraction and the temperature, K. */
  sample(
    c: number,
    r: number,
  ): { depth: number; velocity: [number, number]; fractions: number[]; temperature: number } {
    const { columns, rows } = this.shape;
    if (!(Number.isInteger(c) && Number.isInteger(r) && c >= 0 && r >= 0 && c < columns && r < rows))
      throw currentError(`No cell (${c}, ${r}): the grid is ${columns} by ${rows}.`, 'state');
    const s = this.arrays(),
      j = c + columns * r,
      d = s.h[j]!,
      K = this.grains.length;
    return {
      depth: d,
      velocity: d > DRY ? [s.hu[j]! / d, s.hv[j]! / d] : [0, 0],
      fractions: Array.from({ length: K }, (_, k) => (d > DRY ? s.hs[k]![j]! / d : 0)),
      temperature: d > DRY ? s.hs[K]![j]! / d : this.ambient.temperature,
    };
  }

  /**
   * The ledger, m^3: released, entrained and lofted volume and what left the grid, the lofted heat over the ambient's, J,
   * and per class released, settled (on the bed), lofted and left. Released + entrained = in the current + settled +
   * lofted + left, to rounding.
   */
  ledgerTotals(): {
    released: number;
    entrained: number;
    lofted: number;
    left: number;
    loftedHeat: number;
    grains: { released: number; settled: number; lofted: number; left: number }[];
  } {
    const l = this.f64(this.ledger);
    return {
      released: l[0]!,
      entrained: l[1]!,
      lofted: l[2]!,
      left: l[3]!,
      loftedHeat: l[4]!,
      grains: this.grains.map((_, k) => ({
        released: l[LEDGER_HEAD + 4 * k]!,
        settled: l[LEDGER_HEAD + 4 * k + 1]!,
        lofted: l[LEDGER_HEAD + 4 * k + 2]!,
        left: l[LEDGER_HEAD + 4 * k + 3]!,
      })),
    };
  }

  /** The volume of the current now, m^3, and each class's. */
  holds(): { volume: number; grains: number[] } {
    const s = this.arrays(),
      { columns, rows, width, depth } = this.shape,
      area = (width / columns) * (depth / rows),
      K = this.grains.length;
    let volume = 0;
    const grains = new Array<number>(K).fill(0);
    for (let j = 0; j < this.cells; j++) {
      volume += s.h[j]! * area;
      for (let k = 0; k < K; k++) grains[k]! += s.hs[k]![j]! * area;
    }
    return { volume, grains };
  }

  /** The last step's deterministic work: substeps and faces evaluated. */
  workCounts(): { steps: number; faces: number } {
    return { ...this.work };
  }
}

/** The vertex count of a bed grid, re-exported for callers sizing a bed. */
export { bedVertexCount };
