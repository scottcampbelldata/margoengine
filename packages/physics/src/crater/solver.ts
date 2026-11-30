// The craters charges dig in the terrain bed (EARTH-06): each explosion the ExplosionSolver publishes (`${id}:explosions`)
// that goes off in the ground digs a crater sized by `craterSize`, which forms over its formation time and throws its
// ejecta out as a curtain that lands as a blanket, all written to the terrain bed through `bedChange` so the bed's volume
// balances to rounding:
// - The apparent crater: a paraboloid bowl of radius R and depth D, dug at the rate material is launched.
// - The rim: the rest of the crater's volume not thrown or compacted, lifted outside the rim as (R / r)^3 out to 4 R
//   (the structural uplift of Toman's 1970 measured lips).
// - The true crater: the apparent depth over 1 - the fallback share (craterSize's `fallback`, the mound over the charge
//   that falls back); the first shells carry the fallback, launched steeply at moundSpeed and landing as a lens that fills
//   the true bowl back to the apparent one.
// - The ejecta: the thrown share in K shells, launched from x outside the vent (ventShare) at 45 degrees with speed
//   `ejectaSpeed` (law.ts: v_R (x / R)^(-e) (1 - x / R)^p, Housen and Holsapple 2011's form tapering to the rim, as
//   Ryugu's 2022 paper tabulates it; v_R = 1.2 sqrt(g R), calibrated to Sedan's ejecta; the blocks and the spoil
//   leave by the same law), at times T (x / R)^(1 + e) through the formation time T, each landing as an annulus of
//   uniform thickness at x + v^2 / g after its flight sqrt(2) v / g. With e = 3 / (2 (n - 2)) the blanket thins as r^(-n), n 3
//   by default (McGetchin et al. 1973); what lands past the bed's edge leaves the bed and is counted.
// The craters' rows are published as `${id}:craters`: where each is, its size, how far it has formed and its ejecta
// curtain's extent, for renderers and the base-surge solver.
import { pow } from '@margoengine/math/pinned';
import { BED_CHANGE_FIELD, type BedShape, BedChange, bedVertexCount } from '../earth/bed.js';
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
import { craterError } from './errors.js';
import {
  CRATER_GROUNDS,
  type CraterGround,
  checkGround,
  craterSize,
  EJECTA_LAUNCH,
  ejectaSpeed,
  MOUND_SLOPE,
  moundSpeed,
  ventShare,
} from './law.js';
import { THROW_REACH } from './blocks.js';

/** The layout version of the crater rows. */
export const CRATER_LAYOUT = 1;
/**
 * Words of a `craters` row: x, y, z (m), time it formed from (s), radius, depth (m), formation time (s), formed share (0 to
 * 1), the ejecta curtain's inner and outer radius and top height (m), and in cubic metres in place: in flight, landed, left
 * the bed, dug from the bowl; then the shells landed, its state (0 waiting, 1 forming, 2 done), the bowl's volume on the
 * bed, the rim's scale, the rim launch speed (m/s), the ejecta's kinetic energy (J) and the lip's crest radius (m).
 */
export const CRATER_WORDS = 22;
const W = {
  x: 0,
  y: 1,
  z: 2,
  t0: 3,
  radius: 4,
  depth: 5,
  formation: 6,
  formed: 7,
  inner: 8,
  outer: 9,
  top: 10,
  flight: 11,
  landed: 12,
  offBed: 13,
  dug: 14,
  shells: 15,
  state: 16,
  bowl: 17,
  rim: 18,
  launch: 19,
  kinetic: 20,
  lip: 21,
} as const;
const WAITING = 0;
const FORMING = 1;
const DONE = 2;
/** Words of the ledger: dug, lifted to the rim, compacted, launched, landed, left the bed (m^3 in place), landed bulk (m^3). */
const LEDGER = 7;

/** What a {@link CraterSolver} is made from. */
export interface CraterParams {
  /** The terrain bed's grid: the same shape the TerrainBed was made with. */
  readonly bed: BedShape;
  /** The ground (default {@link CRATER_GROUNDS}.drySoil, desert alluvium). */
  readonly ground?: CraterGround;
  /** The ejecta's equal-mass shells (default 32, 4 to 256). */
  readonly shells?: number;
  /** For film: the craters' size over the law's (default 1, 0.1 to 10), radius and depth alike. */
  readonly size?: number;
  /** For film: the formation time over the law's (default 1, 0.1 to 10). */
  readonly pace?: number;
  /**
   * How many explosions it can dig (default: as many as the ExplosionSolver it reads holds, when that was added first;
   * else 1). Its rows are sized once, so a world's snapshots fit it from the start.
   */
  readonly craters?: number;
}

/** What the solver did on its last step, deterministic: craters forming, bed vertices visited, ejecta shells landed. */
export interface CraterWork {
  craters: number;
  vertices: number;
  shells: number;
}

/**
 * Digs craters in the terrain bed where buried charges go off. Reads the explosions field of an ExplosionSolver
 * (`explosions`, default id `'explosion'`), accumulates into `bedChange` and publishes `${id}:craters`.
 */
export class CraterSolver implements Solver<CraterParams> {
  readonly cratersField: FieldDescriptor;
  private readonly explosionsField: FieldDescriptor;
  private host!: SolverHost;
  private shape!: BedShape;
  private ground!: Required<Omit<CraterGround, 'slump' | 'taperExponent'>> &
    Pick<CraterGround, 'slump' | 'taperExponent'>;
  private count = 0;
  private shellCount = 32;
  private size = 1;
  /** The vent's share of the launch law's mass (law.ts's `ventShare` at THROW_REACH): nothing is thrown from inside it. */
  private vent = 0;
  private pace = 1;
  private g = 9.80665;
  private change!: BedChange;
  private rows!: Region;
  private landedShells!: Region;
  private ledger!: Region;
  private capacity = 0;
  private cell: Cell = [0, 0, 0];
  private readonly work: CraterWork = { craters: 0, vertices: 0, shells: 0 };

  /**
   * @param id The solver's id (default `'crater'`).
   * @param explosions The ExplosionSolver's id whose explosions it digs (default `'explosion'`).
   */
  constructor(
    readonly id = 'crater',
    explosions = 'explosion',
  ) {
    this.explosionsField = {
      name: `${explosions}:explosions`,
      kind: 'particleSet',
      quantity: 'explosion source position, time, energy, air and ground energy, scaled depth, gas mass',
      unit: 'm, s, J, m J^-1/3, kg',
      centring: 'particle',
    };
    this.cratersField = {
      name: `${id}:craters`,
      kind: 'particleSet',
      quantity: 'crater position, formation, size, formed share, ejecta curtain and volume ledger',
      unit: 'm, s, m^3, J',
      centring: 'particle',
    };
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0 as RateLevel,
      stableRate: () => 0 as RateLevel,
      fields: [
        { field: this.explosionsField, access: 'read' },
        { field: BED_CHANGE_FIELD, access: 'accumulate' },
        { field: this.cratersField, access: 'write' },
      ],
    };
  }

  init(host: SolverHost, params: CraterParams): void {
    if (!params?.bed)
      throw craterError("A CraterSolver needs its terrain bed's grid: world.add(solver, {bed: {...}}).");
    const { columns, rows, width, depth } = params.bed,
      centre = params.bed.centre ?? [0, 0];
    this.shape = { columns, rows, width, depth, centre };
    this.count = bedVertexCount(this.shape);
    const ground = params.ground ?? CRATER_GROUNDS.drySoil;
    checkGround(ground);
    this.ground = { ejected: 0.6, compaction: 0, bulking: 1, blanket: 3, launch: EJECTA_LAUNCH, ...ground };
    this.vent = ventShare(this.ground, THROW_REACH);
    const shells = params.shells ?? 32,
      size = params.size ?? 1,
      pace = params.pace ?? 1;
    if (!(Number.isInteger(shells) && shells >= 4 && shells <= 256))
      throw craterError(`A crater's ejecta shells are a whole number from 4 to 256 (got ${shells}); pass one, or 32.`);
    for (const [name, v] of [
      ['size', size],
      ['pace', pace],
    ] as const)
      if (!(v >= 0.1 && v <= 10))
        throw craterError(`A crater's ${name} is a factor from 0.1 to 10 (got ${v}); pass one, or 1.`);
    this.shellCount = shells;
    this.size = size;
    this.pace = pace;
    const [gx, gy, gz] = host.gravity;
    this.g = Math.sqrt(gx * gx + gy * gy + gz * gz);
    if (!(this.g > 0))
      throw craterError('Craters need gravity: the ejecta fall back under it. Give the world gravity.');
    this.host = host;
    this.cell = host.cell;
    this.change = new BedChange(host, this.shape);
    this.ledger = host.allocate('ledger', LEDGER * 8, 'f64', CRATER_LAYOUT);
    // The rows are sized once, before the craters field is first published: a port keeps its length, and a snapshot taken
    // before the first step must fit (KB-CRATER-MANYCHARGES1). The ExplosionSolver publishes its explosions when added.
    const source = host.port(this.explosionsField.name),
      held = source ? Math.floor(regionWords(host.memory, source.region).length / EXPLOSION_WORDS) : 1,
      craters = params.craters ?? Math.max(1, held);
    if (!(Number.isInteger(craters) && craters >= 1 && craters <= 4096))
      throw craterError(
        `A CraterSolver digs a whole number of craters from 1 to 4,096 (got ${craters}); pass \`craters\`.`,
      );
    this.capacity = craters;
    this.rows = host.allocate('craters', craters * CRATER_WORDS * 8, 'f64', CRATER_LAYOUT);
    this.landedShells = host.allocate('landedShells', craters * this.shellCount, 'u8', CRATER_LAYOUT);
  }

  private f64(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }

  /** The vertices within `reach` m of (cx, cz): calls `visit(index, distance)` for each. */
  private around(cx: number, cz: number, reach: number, visit: (i: number, r: number) => void): void {
    const { columns, rows, width, depth, centre } = this.shape,
      x0 = centre[0] - width / 2,
      z0 = centre[1] - depth / 2,
      dx = width / columns,
      dz = depth / rows,
      c0 = Math.max(0, Math.floor((cx - reach - x0) / dx)),
      c1 = Math.min(columns, Math.ceil((cx + reach - x0) / dx)),
      r0 = Math.max(0, Math.floor((cz - reach - z0) / dz)),
      r1 = Math.min(rows, Math.ceil((cz + reach - z0) / dz));
    for (let c = c0; c <= c1; c++)
      for (let r = r0; r <= r1; r++) {
        const px = x0 + dx * c - cx,
          pz = z0 + dz * r - cz,
          d = Math.sqrt(px * px + pz * pz);
        this.work.vertices++;
        if (d <= reach) visit(r + (rows + 1) * c, d);
      }
  }

  step(context: StepContext, dt: number): void {
    this.cell = context.cell;
    this.work.craters = 0;
    this.work.vertices = 0;
    this.work.shells = 0;
    this.change.clear();
    const port = context.inputs.get(this.explosionsField.name);
    if (!port) return;
    if (port.cell.some((v, k) => v !== context.cell[k]))
      throw craterError(
        `The explosions are in origin cell ${port.cell} and the craters' bed in ${context.cell}; keep the ExplosionSolver and the CraterSolver in one cell.`,
        'state',
      );
    const source = regionWords(this.host.memory, port.region) as Float64Array,
      n = Math.floor(source.length / EXPLOSION_WORDS);
    if (n > this.capacity)
      throw craterError(
        `The explosions hold ${n} charges and this CraterSolver digs ${this.capacity}; add the ExplosionSolver before it, or pass \`craters: ${n}\`.`,
        'state',
      );
    const time = (context.tick + 1) * dt,
      rows = this.f64(this.rows),
      area = this.change.area,
      { ejected, compaction, blanket, density } = this.ground,
      e = 3 / (2 * (blanket - 2)),
      K = this.shellCount;
    for (let i = 0; i < n; i++) {
      const o = i * CRATER_WORDS,
        s = i * EXPLOSION_WORDS;
      if (rows[o + W.state] === WAITING && source[s + 9] === 1 && source[s + 3]! <= time) {
        const energy = source[s + 4]!,
          ground = source[s + 6]!,
          depth = source[s + 7]! * pow(energy, 1 / 3);
        // A charge in the air (no ground share) digs nothing.
        const size = ground > 0 ? craterSize(energy, depth, this.ground, this.g) : null;
        rows[o + W.x] = source[s]!;
        rows[o + W.y] = source[s + 1]!;
        rows[o + W.z] = source[s + 2]!;
        rows[o + W.t0] = source[s + 3]!;
        if (!size || size.volume === 0) {
          rows[o + W.state] = DONE;
          continue;
        }
        // The true crater: deeper than the apparent one by what falls back into it (craterSize's fallback share, bulked),
        // so the apparent crater the law gives is what is left once the fallback lies on its floor.
        const R = size.radius * this.size,
          D = (size.depth * this.size) / (1 - size.fallback),
          cx = rows[o + W.x]!,
          cz = rows[o + W.z]!;
        let bowl = 0,
          lift = 0;
        this.around(cx, cz, R, (v, r) => {
          bowl += D * (1 - (r / R) * (r / R)) * area[v]!;
        });
        this.around(cx, cz, 4 * R, (v, r) => {
          if (r >= R) lift += ((R * R * R) / (r * r * r)) * area[v]!;
        });
        const budget = this.budget(size.fallback, bowl, K);
        rows[o + W.radius] = R;
        rows[o + W.lip] = size.lip * this.size;
        // The row keeps the apparent depth, what the bed shows once the fallback lies on the floor.
        rows[o + W.depth] = size.depth * this.size;
        rows[o + W.formation] = size.formation * this.pace * Math.sqrt(this.size);
        rows[o + W.bowl] = bowl;
        rows[o + W.rim] = lift > 0 ? ((1 - ejected - compaction) * budget.base) / lift : 0;
        rows[o + W.launch] = this.ground.launch * Math.sqrt(this.g * R);
        // The ejecta's kinetic energy: each shell's mass at its launch speed (ejectaSpeed, one law for all thrown ejecta;
        // the mound's moundSpeed, as it flies).
        let kinetic = 0;
        for (let k = 0; k < K; k++) {
          const v =
              k < budget.back
                ? moundSpeed(R, this.g)
                : ejectaSpeed(this.shellFrom(k, budget.back, K, 0.5, R), R, this.ground, this.g),
            m = density * (k < budget.back ? budget.backShell : budget.thrownShell);
          kinetic += 0.5 * m * v * v;
        }
        rows[o + W.kinetic] = kinetic;
        rows[o + W.state] = bowl > 0 ? FORMING : DONE;
      }
      if (rows[o + W.state] !== FORMING) continue;
      // The fallback share again from the charge (the row holds the apparent crater; the charge its burial).
      const energy = source[s + 4]!,
        fallback = craterSize(energy, source[s + 7]! * pow(energy, 1 / 3), this.ground, this.g).fallback;
      this.form(i, time - rows[o + W.t0]!, rows, area, e, K, ejected, compaction, fallback);
    }
  }

  /** Advances crater `i` to age `age` s: digs and lifts its share formed since last step, lands the shells due. */
  private form(
    i: number,
    age: number,
    rows: Float64Array,
    area: Float64Array,
    e: number,
    K: number,
    ejected: number,
    compaction: number,
    fallback: number,
  ): void {
    this.work.craters++;
    const o = i * CRATER_WORDS,
      R = rows[o + W.radius]!,
      // The true bowl dug, deeper than the apparent one by the fallback (as at the crater's start).
      D = rows[o + W.depth]! / (1 - fallback),
      T = rows[o + W.formation]!,
      cx = rows[o + W.x]!,
      cz = rows[o + W.z]!,
      bowl = rows[o + W.bowl]!,
      budget = this.budget(fallback, bowl, K),
      bulking = this.ground.bulking,
      vR = rows[o + W.launch]!,
      g = this.g,
      deltas = this.change.deltas,
      ledger = this.f64(this.ledger),
      flags = regionWords(this.host.memory, this.landedShells) as Uint8Array,
      // The share formed: the mass launched inside x(t), x ~ t^(1 / (1 + e)).
      formed = Math.min(1, pow(Math.max(0, age) / T, 3 / (1 + e))),
      step = formed - rows[o + W.formed]!;
    if (step > 0) {
      const rim = rows[o + W.rim]!;
      this.around(cx, cz, 4 * R, (v, r) => {
        deltas[v] = deltas[v]! + step * (r < R ? -D * (1 - (r / R) * (r / R)) : rim * ((R * R * R) / (r * r * r)));
      });
      rows[o + W.formed] = formed;
      rows[o + W.dug] = rows[o + W.dug]! + step * bowl;
      ledger[0] = ledger[0]! + step * bowl;
      ledger[1] = ledger[1]! + step * (1 - ejected - compaction) * budget.base;
      ledger[2] = ledger[2]! + step * compaction * budget.base;
      ledger[3] = ledger[3]! + step * budget.launched;
    }
    // The shells: the first `back` the mound's, falling back; the rest thrown from outside the vent, from x at
    // T (x / R)^(1 + e) at ejectaSpeed (vR the law's scale, launch sqrt(g R)), landing after sqrt(2) v / g at x + v^2 / g.
    const { width, depth, columns, rows: bedRows } = this.shape,
      cellDiagonal = Math.sqrt((width / columns) * (width / columns) + (depth / bedRows) * (depth / bedRows)),
      edge = R,
      sized = { ...this.ground, launch: vR / Math.sqrt(g * R) },
      speed = (x: number) => ejectaSpeed(x, R, sized, g),
      // The mound's flight: at the steepest launch that clears the crater, atan(MOUND_SLOPE), the fastest that still
      // lands inside it (moundSpeed).
      mound = moundSpeed(R, g),
      rise = MOUND_SLOPE / Math.sqrt(1 + MOUND_SLOPE * MOUND_SLOPE),
      run = 1 / Math.sqrt(1 + MOUND_SLOPE * MOUND_SLOPE),
      landAt = (x: number) => x + (speed(x) * speed(x)) / g;
    let inner = Number.POSITIVE_INFINITY,
      outer = 0,
      top = 0;
    for (let k = 0; k < K; k++) {
      if (flags[i * K + k]) continue;
      const back = k < budget.back,
        shell = back ? budget.backShell : budget.thrownShell,
        xIn = this.shellFrom(k, budget.back, K, 0, edge),
        xOut = this.shellFrom(k, budget.back, K, 1, edge),
        xMid = this.shellFrom(k, budget.back, K, 0.5, edge),
        v = back ? mound : speed(xMid),
        up = back ? rise : Math.SQRT1_2,
        out = back ? run : Math.SQRT1_2,
        launch = T * pow(xMid / edge, 1 + e),
        flight = (2 * up * v) / g;
      if (age < launch) continue;
      if (age < launch + flight) {
        // In flight: its place on its path, 45 degrees thrown, the mound's steeper.
        const s = age - launch,
          across = xMid + out * v * s;
        inner = Math.min(inner, across);
        outer = Math.max(outer, across);
        top = Math.max(top, up * v * s - 0.5 * g * s * s);
        continue;
      }
      // Landed: on the annulus between its edges' landings (the taper makes the outermost land nearest), at least a
      // cell wide.
      const atOut = landAt(xOut),
        atIn = landAt(xIn);
      let from = Math.min(atOut, atIn),
        to = Math.max(atOut, atIn);
      if (Number.isFinite(to) && to - from < cellDiagonal) {
        const mid = 0.5 * (from + to);
        from = Math.max(0, mid - cellDiagonal / 2);
        to = mid + cellDiagonal / 2;
      }
      if (back) {
        // Fallen back: a lens filling the true bowl back to the apparent one, thickest at the centre, (1 - r^2 / R^2).
        let weighed = 0;
        this.around(cx, cz, R, (vtx, r) => {
          weighed += (1 - (r / R) * (r / R)) * area[vtx]!;
        });
        if (weighed > 0) {
          const scale = (shell * bulking) / weighed;
          this.around(cx, cz, R, (vtx, r) => {
            deltas[vtx] = deltas[vtx]! + scale * (1 - (r / R) * (r / R));
          });
        }
        flags[i * K + k] = 1;
        this.work.shells++;
        rows[o + W.shells] = rows[o + W.shells]! + 1;
        rows[o + W.landed] = rows[o + W.landed]! + shell;
        ledger[4] = ledger[4]! + shell;
        ledger[6] = ledger[6]! + shell * bulking;
        continue;
      }
      let onBed = 0;
      const reach = Number.isFinite(to) ? to : Math.sqrt(width * width + depth * depth) + Math.sqrt(cx * cx + cz * cz);
      this.around(cx, cz, reach, (vtx, r) => {
        if (r >= from && r < to) onBed += area[vtx]!;
      });
      const annulus = Math.PI * (to * to - from * from),
        share = Number.isFinite(annulus) && annulus > 0 ? Math.min(1, onBed / annulus) : 0;
      if (onBed > 0 && share > 0) {
        const thickness = (shell * share * bulking) / onBed;
        this.around(cx, cz, reach, (vtx, r) => {
          if (r >= from && r < to) deltas[vtx] = deltas[vtx]! + thickness;
        });
      }
      flags[i * K + k] = 1;
      this.work.shells++;
      rows[o + W.shells] = rows[o + W.shells]! + 1;
      rows[o + W.landed] = rows[o + W.landed]! + shell * share;
      rows[o + W.offBed] = rows[o + W.offBed]! + shell * (1 - share);
      ledger[4] = ledger[4]! + shell * share;
      ledger[5] = ledger[5]! + shell * (1 - share);
      ledger[6] = ledger[6]! + shell * share * bulking;
    }
    rows[o + W.inner] = Number.isFinite(inner) ? inner : 0;
    rows[o + W.outer] = outer;
    rows[o + W.top] = top;
    rows[o + W.flight] = budget.launched * formed - rows[o + W.landed]! - rows[o + W.offBed]!;
    if (formed >= 1 && rows[o + W.shells] === K) rows[o + W.state] = DONE;
  }

  /**
   * A crater's budget in place, m^3, from its true bowl `hole` and fallback share: the fallback (hole x share / bulking)
   * refills the hole to the apparent crater once bulked; the rest (`base`) the ground's shares split into thrown, compacted
   * and lifted. The first `back` of the K shells carry the fallback, the vent's share of them (at least one when there is
   * any), the rest the thrown, so the thrown keep most of the shells however much falls back.
   */
  private budget(
    share: number,
    hole: number,
    K: number,
  ): { base: number; launched: number; back: number; backShell: number; thrownShell: number } {
    const fallback = (hole * share) / this.ground.bulking,
      base = hole - fallback,
      thrown = this.ground.ejected * base,
      launched = thrown + fallback,
      back = fallback > 0 ? Math.min(K - 1, Math.max(1, Math.round(K * this.vent))) : 0;
    return {
      base,
      launched,
      back,
      backShell: back > 0 ? fallback / back : 0,
      thrownShell: thrown / (K - back),
    };
  }

  /**
   * Where shell k leaves from, m, at `at` (0 its inner edge, 1 its outer) of its mass: the `back` mound shells inside the
   * vent, the thrown ones from the vent's edge to the rim, the mass inside x growing as x^3.
   */
  private shellFrom(k: number, back: number, K: number, at: number, R: number): number {
    return k < back
      ? R * pow((this.vent * (k + at)) / back, 1 / 3)
      : R * pow(this.vent + ((k - back + at) / (K - back)) * (1 - this.vent), 1 / 3);
  }

  exportPorts(tick: number): readonly Port[] {
    return [
      this.change.port(tick, this.cell),
      { field: this.cratersField.name, region: this.rows, tick, cell: this.cell },
    ];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return [this.rows, this.landedShells, this.ledger, this.change.state];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** Crater `i`'s row (the explosion's index): its words as {@link CRATER_WORDS} describes them. */
  crater(i: number): {
    position: [number, number, number];
    time: number;
    radius: number;
    depth: number;
    /** The lip's crest radius, m (1.25 of the fresh crater's radius). */
    lip: number;
    formation: number;
    formed: number;
    curtain: { inner: number; outer: number; top: number };
    volumes: { dug: number; flight: number; landed: number; offBed: number };
    kinetic: number;
    state: 'waiting' | 'forming' | 'done';
  } {
    if (!(Number.isInteger(i) && i >= 0 && i < this.capacity))
      throw craterError(`No crater row ${i}: rows run from 0 to ${this.capacity - 1}, one per explosion.`, 'state');
    const r = this.f64(this.rows).subarray(i * CRATER_WORDS, (i + 1) * CRATER_WORDS);
    return {
      position: [r[W.x]!, r[W.y]!, r[W.z]!],
      time: r[W.t0]!,
      radius: r[W.radius]!,
      depth: r[W.depth]!,
      lip: r[W.lip]!,
      formation: r[W.formation]!,
      formed: r[W.formed]!,
      curtain: { inner: r[W.inner]!, outer: r[W.outer]!, top: r[W.top]! },
      volumes: { dug: r[W.dug]!, flight: r[W.flight]!, landed: r[W.landed]!, offBed: r[W.offBed]! },
      kinetic: r[W.kinetic]!,
      state: r[W.state] === WAITING ? 'waiting' : r[W.state] === FORMING ? 'forming' : 'done',
    };
  }

  /**
   * The volume ledger, m^3 in place: dug from the bowls, lifted to the rims, compacted, launched, landed on the bed, left
   * the bed; and the landed ejecta's bulk volume. Dug = lifted + compacted + launched, and launched = landed + left + in flight.
   */
  ledgerTotals(): {
    dug: number;
    lifted: number;
    compacted: number;
    launched: number;
    landed: number;
    offBed: number;
    landedBulk: number;
  } {
    const l = this.f64(this.ledger);
    return {
      dug: l[0]!,
      lifted: l[1]!,
      compacted: l[2]!,
      launched: l[3]!,
      landed: l[4]!,
      offBed: l[5]!,
      landedBulk: l[6]!,
    };
  }

  /** The last step's work: craters forming, bed vertices visited, ejecta shells landed. */
  workCounts(): CraterWork {
    return { ...this.work };
  }
}
