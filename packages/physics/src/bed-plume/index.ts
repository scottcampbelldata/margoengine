// Bed plume (G8, Fitzgerald film lane): the mud a body throws up when it strikes a soft bed, handed to the water solvers.
// An impact displaces bed mud. Some of it is laid down again (a berm, a heap, consolidated clay) and some is flung into the
// water, where it is a cloud of silt: tracer sources for `TracerSolver` (carried, spread, settled) and, for a dense
// lower cloud, gravity-current releases for `GravityCurrentSolver`. This entry only moves mass between ledgers, so the
// mud cut equals the mud given to the water plus the mud left in the bed, and it replays exactly: the same observed
// states give the same events and the same sources.
//
// Written clean room from the papers (read, never their code):
// - I. Eames and S. B. Dalziel, "Dust resuspension by the flow around an impacting sphere", J. Fluid Mech. 403, 305-328,
//   2000, https://doi.org/10.1017/S0022112099007120: an impact's flow lifts bed material, and enough of it makes a
//   particle-driven current, the reason for the two outlets.
// - R. T. Bonnecaze, H. E. Huppert and J. R. Lister, "Particle-driven gravity currents", J. Fluid Mech. 250, 339-369,
//   1993, https://doi.org/10.1017/S002211209300148X: the dense cloud's driving buoyancy comes from its particles.
// - J. C. Winterwerp, "On the flocculation and settling velocity of estuarine mud", Continental Shelf Research 22(9),
//   1339-1360, 2002: mud settles as flocs, the tracer solver's flocculation option; the plume is released as dry solids
//   so that option applies unchanged.
import type { Vec3 } from '@margoengine/math';
import { MargoError } from '@margoengine/math/errors';
import type { CurrentRelease, GrainClass } from '../gravity-current/index.js';
import type { ClayBudget } from '../terramechanics/clay.js';
import type { TRACER_MATERIALS, TracerMaterial, TracerSource } from '../tracers.js';

function plumeError(message: string): MargoError {
  return new MargoError('unsupported', `${message} See https://margoengine.com/errors#bed-plume`);
}

function positive(value: number, name: string, zero = false): number {
  if (!(Number.isFinite(value) && (zero ? value >= 0 : value > 0)))
    throw plumeError(`Pass a finite ${zero ? 'non-negative' : 'positive'} ${name} (got ${value}).`);
  return value;
}

function fraction(value: number, name: string): number {
  if (!(Number.isFinite(value) && value >= 0 && value <= 1))
    throw plumeError(`Pass a ${name} from 0 to 1 (got ${value}).`);
  return value;
}

/** The mud of a bed: bulk density of the wet clay, density of its grains and of its pore water, kg/m^3. */
export interface BedMud {
  /** Saturated bulk density. Default 1,547 (the clay of ClaySoil). */
  readonly bulkDensity?: number;
  /** Density of the mineral grains. Default 2,650. */
  readonly grainDensity?: number;
  /** Density of the pore water. Default 1,000. */
  readonly waterDensity?: number;
}

/** Dry solids mass, kg, in `volume` m^3 of wet mud: volume x (rho_bulk - rho_water) / (rho_grain - rho_water) x rho_grain. */
export function mudSolids(
  volume: number,
  { bulkDensity = 1547, grainDensity = 2650, waterDensity = 1000 }: BedMud = {},
): number {
  positive(volume, 'volume', true);
  if (!(bulkDensity > waterDensity && grainDensity > bulkDensity))
    throw plumeError(
      `Use pore water below the bulk density and the bulk density below the grains (got ${waterDensity}, ${bulkDensity}, ${grainDensity}).`,
    );
  return (volume * (bulkDensity - waterDensity) * grainDensity) / (grainDensity - waterDensity);
}

/** What the plume reads of a material point solver (a `GranularMpmSolver` has it): a point's position and mass. */
export interface MudPointSource {
  sample(index: number): { readonly position: Vec3; readonly mass: number };
}

/** What a {@link BedPlume} is made from; each field has a default. */
export interface BedPlumeParams {
  /** The mud. */
  readonly mud?: BedMud;
  /** The tracer material of the plume: a material or the name of one of the tracer materials. Default 'silt'. */
  readonly material?: TracerMaterial | keyof typeof TRACER_MATERIALS;
  /** The tracer solver's step, s: the sources hand it the mean rate over each step, so no mass is lost. Default 1/60. */
  readonly interval?: number;
  /** Tracer sources, so how many impacts may pour at once (more events share a slot in turn). Default 8. */
  readonly slots?: number;
  /** How long an impact's mud takes to pour into the water, s. Default 2. */
  readonly duration?: number;
  /** The share of the volume the bed solver took off its surface and laid nowhere (ClaySoil's compacted and exported) that is flung into the water. Default 0.5. */
  readonly suspended?: number;
  /** The share of the plume that goes to gravity-current releases and not to tracers. Default 0. */
  readonly current?: number;
  /** MPM points: how far a point must move from its rest place to count as displaced, m. Default 0.1. */
  readonly displaced?: number;
  /** MPM points: how far above the bed's rest surface a point must rise to have left it, m. Default 0.5. */
  readonly lift?: number;
}

/** The mud, kg of dry solids, by where it is. `cut` equals `tracers + current + bed`, to rounding. */
export interface PlumeLedger {
  /** Mud displaced from its place in the bed. */
  readonly cut: number;
  /** Mud given to tracer sources. */
  readonly tracers: number;
  /** Mud given to gravity-current releases. */
  readonly current: number;
  /** Displaced mud still in the bed: berm, heap or consolidated clay. */
  readonly bed: number;
}

/** One impact's mud for the tracers: when, how long, how much and where it enters the water. */
export interface PlumeEvent {
  readonly time: number;
  readonly duration: number;
  /** Solids, kg. */
  readonly mass: number;
  readonly position: Vec3;
}

/** Shape of the gravity-current columns plume events make. */
export interface PlumeCurrentOptions {
  /** How many events may become releases (the solver sizes its releases at init). Default 8. */
  readonly count?: number;
  /** The mud's split over the grain classes the solver was given, summing to 1. Default all in class 0. */
  readonly shares?: readonly number[];
  /** Radius of the released column, m. Default 2. */
  readonly radius?: number;
  /** Solids volume fraction of the column, above 0 to 0.62. Default 0.05. */
  readonly concentration?: number;
}

type Slot = { -readonly [K in keyof CurrentRelease]: CurrentRelease[K] };

/** Turns what an impact threw off the bed into tracer sources and gravity-current releases, with an exact mass ledger. */
export class BedPlume {
  private readonly events: PlumeEvent[] = [];
  private readonly params: Required<BedPlumeParams>;
  private seen: ClayBudget = { removed: 0, deposited: 0, compacted: 0, exported: 0 };
  private cutMass = 0;
  private tracerMass = 0;
  private currentMass = 0;
  private bedKept = 0;
  private rest?: Float64Array;
  private moved?: Uint8Array;
  private gone?: Uint8Array;
  private releases: Slot[] = [];
  private currentOptions?: Required<PlumeCurrentOptions>;
  private currentEvents = 0;

  constructor(params: BedPlumeParams = {}) {
    this.params = {
      mud: params.mud ?? {},
      material: params.material ?? 'silt',
      interval: positive(params.interval ?? 1 / 60, 'tracer step'),
      slots: Math.floor(positive(params.slots ?? 8, 'slot count')),
      duration: positive(params.duration ?? 2, 'pour duration'),
      suspended: fraction(params.suspended ?? 0.5, 'suspended share'),
      current: fraction(params.current ?? 0, 'current share'),
      displaced: positive(params.displaced ?? 0.1, 'displacement'),
      lift: positive(params.lift ?? 0.5, 'lift'),
    };
    mudSolids(0, this.params.mud);
  }

  /** Every impact given to the tracers so far, in the order it was seen. */
  get history(): readonly PlumeEvent[] {
    return this.events;
  }

  /**
   * Reads ClaySoil's cumulative `budget()` at world `time` s and the impact's `position`. What it cut since the last read
   * is mud displaced; the volume it laid nowhere (compacted and exported) is flung into the water by the `suspended`
   * share, and the rest, with the berm, stays in the bed. Call it once per step, or whenever the budget is read.
   */
  fromClay(budget: ClayBudget, time: number, position: Vec3): void {
    const gain = (a: number, b: number) => Math.max(a - b, 0),
      s = this.seen,
      removed = gain(budget.removed, s.removed),
      lost = gain(budget.compacted, s.compacted) + gain(budget.exported, s.exported);
    this.seen = { ...budget };
    if (!(removed > 0)) return;
    const cut = mudSolids(removed, this.params.mud),
      flung = mudSolids(Math.min(lost * this.params.suspended, removed), this.params.mud);
    this.cutMass += cut;
    this.bedKept += cut - flung;
    if (flung > 0) this.pour(time, flung, position);
  }

  /**
   * Reads the mud points at world `time` s. The first call records every point's rest place (`count` points). A point
   * that has moved `displaced` m from it is cut; one that has risen `lift` m above the bed's rest surface `bed(x, z)` has
   * left the bed: those of one call make one event at their mass-weighted centre and are never counted again.
   */
  fromPoints(source: MudPointSource, count: number, time: number, bed: (x: number, z: number) => number): void {
    if (!Number.isInteger(count) || count < 1)
      throw plumeError('Pass the number of mud points, a whole number from 1.');
    const { displaced, lift, mud } = this.params,
      { bulkDensity = 1547, grainDensity = 2650, waterDensity = 1000 } = mud,
      dry = ((bulkDensity - waterDensity) * grainDensity) / ((grainDensity - waterDensity) * bulkDensity);
    if (!this.rest) {
      this.rest = new Float64Array(count * 3);
      this.moved = new Uint8Array(count);
      this.gone = new Uint8Array(count);
      for (let i = 0; i < count; i++) this.rest.set(source.sample(i).position, i * 3);
    } else if (this.rest.length !== count * 3)
      throw plumeError('Pass the same number of mud points as at the first call.');
    const rest = this.rest,
      moved = this.moved!,
      gone = this.gone!;
    let mass = 0,
      cx = 0,
      cy = 0,
      cz = 0;
    for (let i = 0; i < count; i++) {
      if (gone[i]) continue;
      const p = source.sample(i),
        [x, y, z] = p.position,
        w = p.mass * dry;
      if (!moved[i]) {
        const dx = x - rest[i * 3]!,
          dy = y - rest[i * 3 + 1]!,
          dz = z - rest[i * 3 + 2]!;
        if (dx * dx + dy * dy + dz * dz < displaced * displaced) continue;
        moved[i] = 1;
        this.cutMass += w;
        this.bedKept += w;
      }
      if (y > bed(x, z) + lift) {
        gone[i] = 1;
        this.bedKept -= w;
        mass += w;
        cx += x * w;
        cy += y * w;
        cz += z * w;
      }
    }
    if (mass > 0) this.pour(time, mass, [cx / mass, cy / mass, cz / mass]);
  }

  private pour(time: number, mass: number, position: Vec3): void {
    const toCurrent = this.releases.length > this.currentEvents ? mass * this.params.current : 0,
      toTracers = mass - toCurrent;
    if (toTracers > 0) {
      this.tracerMass += toTracers;
      this.events.push({ time, duration: this.params.duration, mass: toTracers, position });
    }
    if (toCurrent > 0) {
      this.currentMass += toCurrent;
      const o = this.currentOptions!,
        slot = this.releases[this.currentEvents++]!,
        area = Math.PI * o.radius * o.radius,
        volume = toCurrent / (this.params.mud.grainDensity ?? 2650);
      slot.position = [position[0], position[2]];
      slot.height = volume / (o.concentration * area);
      slot.time = time;
    }
  }

  /** The mud, kg of dry solids, by where it is. */
  ledger(): PlumeLedger {
    return { cut: this.cutMass, tracers: this.tracerMass, current: this.currentMass, bed: this.bedKept };
  }

  /**
   * `slots` tracer sources for `TracerParams.sources`. Each pours the events it is in turn given, at the exact mean rate
   * over the solver's step, so the tracer solver is handed all of {@link PlumeLedger.tracers} (it holds back less than
   * one particle's mass per slot until that fills).
   */
  sources(): TracerSource[] {
    const { slots, interval, material, duration } = this.params,
      mine = (slot: number) => this.events.filter((_, k) => k % slots === slot),
      given = (e: PlumeEvent, t: number) => e.mass * Math.min(Math.max((t - e.time) / duration, 0), 1);
    return Array.from(
      { length: slots },
      (_, slot): TracerSource => ({
        material,
        rate: (time) => {
          let sum = 0;
          for (const e of mine(slot)) sum += given(e, time) - given(e, time - interval);
          return sum / interval;
        },
        position: (time) => {
          let w = 0,
            x = 0,
            y = 0,
            z = 0,
            last: PlumeEvent | undefined;
          for (const e of mine(slot)) {
            if (e.time > time) break;
            last = e;
            if (time - e.time <= duration + interval) {
              w += e.mass;
              x += e.position[0] * e.mass;
              y += e.position[1] * e.mass;
              z += e.position[2] * e.mass;
            }
          }
          return w > 0 ? [x / w, y / w, z / w] : (last?.position ?? [0, 0, 0]);
        },
      }),
    );
  }

  /**
   * Releases for `GravityCurrentParams.releases`, `count` of them, waiting at time Infinity: each event, as it is seen,
   * fills the next with a column of `radius` and the height that holds its solids at `concentration`, poured over the
   * plume's `duration`. The `current` share of each event goes there; with no release left it goes to the tracers.
   */
  currentReleases(options: PlumeCurrentOptions = {}): CurrentRelease[] {
    const o = {
      count: Math.floor(positive(options.count ?? 8, 'release count')),
      shares: options.shares ?? [1],
      radius: positive(options.radius ?? 2, 'column radius'),
      concentration: positive(options.concentration ?? 0.05, 'column concentration'),
    };
    if (o.concentration > 0.62) throw plumeError('Pass a column concentration of at most 0.62, the packed fraction.');
    const total = o.shares.reduce((a, b) => a + b, 0);
    if (!o.shares.length || !o.shares.every((v) => v >= 0) || Math.abs(total - 1) > 1e-9)
      throw plumeError('Pass grain shares of the mud, none below 0, summing to 1.');
    this.currentOptions = o;
    this.releases = Array.from({ length: o.count }, () => ({
      position: [0, 0] as [number, number],
      radius: o.radius,
      height: 1,
      fractions: o.shares.map((s) => s * o.concentration),
      time: Infinity,
      duration: this.params.duration,
    }));
    return this.releases;
  }
}

/** The grain class of a gravity-current solver that matches the plume's tracer material. */
export function plumeGrain(material: TracerMaterial): GrainClass {
  return { diameter: material.diameter ?? 4e-5, density: material.density };
}
