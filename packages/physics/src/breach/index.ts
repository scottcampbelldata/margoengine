// Dam and levee breaches (HYDRO-05 of docs/physics-solvers.md), a framework solver: a reservoir behind an embankment that
// fails by overtopping, by piping or at an instant (a blast), its breach growing to its final size, and the outflow
// hydrograph it lets through, published as a discharge field that the shallow water (HYDRO-01) takes in where the breach
// opens, with the river's level below the dam read back to drown the breach as the flood rises (two-way).
//
// The reservoir is a pool on its stage-storage curve (a power law V = V0 ((H - z0) / (H0 - z0))^m, or a table), filled by its
// inflow and drained by the breach; the volume is integrated (Heun's method in substeps) and the level found from it, so the
// water that leaves is the water the pool loses, to rounding.
//
// The breach is a trapezoid of bottom elevation z_b, bottom width b and side slopes Z (h:v), as dam-break practice draws it
// (Fread, BREACH, 1988; HEC-RAS). Its flow is the broad-crested weir's, Q = c1 b y^1.5 + c2 Z y^2.5 with y = H - z_b
// (c1 = 1.7, c2 = 1.35 in SI, Fread 1988), drowned by the tailwater by Fread's factor k = 1 - 27.8 (r - 0.67)^3 for
// r = (h_t - z_b) / y over 0.67; water over the rest of the crest flows as a weir of its length. A pipe through the dam
// carries orifice flow, 0.6 A sqrt(2 g dH), until its roof is no thicker than the pipe and falls in.
//
// It grows by one of three laws:
// - Froehlich (2008, the default): the final average width B = 0.27 K0 Vw^0.32 hb^0.04 (K0 1.3 for overtopping, 1.0
//   otherwise), side slopes 1.0 (overtopping) or 0.7, and the formation time tf = 63.2 sqrt(Vw / (g hb^2)), Vw the water
//   above the final bottom when the breach starts and hb its depth; the breach deepens and widens to them over tf.
// - Froehlich (1995b): B = 0.1803 K0 Vw^0.32 hb^0.19 (K0 1.4 overtopping, 1.0 otherwise), Z 1.4 or 0.9 and
//   tf = 0.00254 Vw^0.53 hb^-0.9 hours (as Wahl 1998 restates them).
// - Prescribed: the final width, slopes, bottom and time given (a case's measured breach).
// - Erosion, from the embankment's erodibility k_d and critical shear tau_c (a jet test's, Hanson and Cook 2004), in the
//   stages USBR DSO-2017-02 describes for SIMBA and WinDAM: the downstream face wears under normal-depth flow (n 0.02)
//   into a headcut, the eroding area widening at 1.4 times its deepening; once the headcut is taller than critical depth
//   it cuts back through the crest at the excess-shear rate of flow down a 0.5H:1V face (the limit of Hanson et al.'s
//   2001 stress-based advance for a face with no undrained strength), widening the area as much; past the crest it cuts
//   into the upstream face, the breach takes the eroded area's width, and its bottom falls by the advance over that face's
//   slope or by critical flow's shear, whichever is faster; then each vertical wall wears at k_d (0.7 tau - tau_c), tau
//   critical flow's bed shear by Manning's law (Lane 1955; Hunt et al. 2005). A pipe widens at the excess shear of full
//   pipe flow. The eroded embankment is published as a solids discharge for the mud it makes.
import type { Bed, BedSample } from '@margoengine/math/fields';
import { gravityMagnitude } from '@margoengine/math/gravity';
import { cos, pow } from '@margoengine/math/pinned';
import { SURFACE_WATER_FIELD, SURFACE_WATER_LAYOUT } from '../hydro/fields.js';
import {
  type FieldDescriptor,
  type Port,
  RATE_LEVELS,
  type RateLevel,
  type Region,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';
import { invalidBreach } from './errors.js';

export { invalidBreach } from './errors.js';

/** How the embankment fails. */
export type BreachMode = 'overtopping' | 'piping' | 'instant';
/** How the breach grows to its final size. */
export type BreachGrowthModel = 'froehlich' | 'froehlich1995' | 'prescribed' | 'erosion';

/** The embankment: its crest and the lowest a breach through it can reach, its length, crest width and faces. */
export interface BreachDam {
  /** The crest's elevation, m. */
  readonly crest: number;
  /** The base the breach cannot cut below (the foundation or the valley floor at the dam), m. */
  readonly base: number;
  /** The crest's length across the valley, m. */
  readonly crestLength: number;
  /** The crest's width along the flow, m (default 5). */
  readonly crestWidth?: number;
  /** The upstream and downstream faces' slopes, horizontal per vertical (default 3 and 2). */
  readonly upstreamSlope?: number;
  readonly downstreamSlope?: number;
  /** Where the crest's middle stands, [x, z] m, and the way it runs, [x, z] (default [1, 0]): for a blast to find it. */
  readonly position?: readonly [number, number];
  readonly along?: readonly [number, number];
}

/**
 * How an explosion damages the dam ({@link DamBreach} made with `explosions`), by the zones about a cratering charge
 * (Glasstone and Dolan 1977, ch. 6): within the apparent crater the bank is cut away; within the rupture zone, `rupture`
 * crater radii (default 1.5), the ground is broken and the bank fails at once across the zone; within the plastic zone,
 * `plastic` crater radii (default 2.5), it is cracked and fails by piping from the shock on. Beyond, the bank stands.
 */
export interface BreachBlast {
  readonly rupture?: number;
  readonly plastic?: number;
}

/** The reservoir: its level at the start, how much it holds and what flows into it. */
export interface BreachReservoir {
  /** The water's surface at the start, m. */
  readonly level: number;
  /**
   * How much it holds: `{volume, exponent}` (m^3 above the dam's base at `level`, and the power m of V = V0 ((H - base) /
   * (level - base))^m; default 2, a V-shaped valley; the surface area at `level` is m V0 / (level - base)), or `{table}`
   * (rising [elevation m, volume m^3] pairs, the volume linear between them).
   */
  readonly storage:
    | { readonly volume: number; readonly exponent?: number }
    | { readonly table: readonly (readonly [number, number])[] };
  /** Water flowing in, m^3/s, or a function of the water's time in s (default none). */
  readonly inflow?: number | ((time: number) => number);
}

/** How and when it fails. */
export interface BreachFailure {
  /** `'overtopping'` (default): when the water stands `trigger` over the crest; `'piping'`: a pipe opens at `start`; `'instant'`: the breach is cut at `start` (a blast). */
  readonly mode?: BreachMode;
  /** The water's time at which a piping or instant failure starts, s (default 0). Call `release()` to start it then instead. */
  readonly start?: number;
  /** For overtopping: the depth over the crest that starts the breach, m (default 0). */
  readonly trigger?: number;
  /** For piping: the pipe's centre elevation (default a quarter of the way up from the base) and its first size, m (default 0.5). */
  readonly pipeElevation?: number;
  readonly pipeSize?: number;
  /** For an instant breach: its first bottom elevation, bottom width and side slopes (default the crest, 1 m, the growth law's slopes). */
  readonly bottom?: number;
  readonly width?: number;
}

/** How the breach grows. */
export interface BreachGrowth {
  /** The law (default 'froehlich', his 2008 relations). */
  readonly model?: BreachGrowthModel;
  /** The final bottom elevation, m (default the dam's base). */
  readonly bottom?: number;
  /** Prescribed: the final average width (m), side slopes (h:v) and formation time (s). Any of them overrides a regression's. */
  readonly width?: number;
  readonly sideSlope?: number;
  readonly time?: number;
  /** How the breach moves through its formation: 'linear' (default) or 'sine' (slow, fast, slow, as HEC-RAS's sine wave). */
  readonly progression?: 'linear' | 'sine';
  /** Erosion: the embankment's erodibility k_d, m^3/(N s) (default 1e-5, an erodible compacted fill; 1e-6 a resistant clay). */
  readonly erodibility?: number;
  /** Erosion: its critical shear stress tau_c, Pa (default 2). */
  readonly criticalShear?: number;
  /** Erosion: Manning's n of the breach opening, s/m^(1/3) (default 0.02, Hunt et al. 2005). */
  readonly roughness?: number;
  /** Erosion: the solid share of the eroded embankment (1 - porosity, default 0.65), for the solids discharge. */
  readonly solids?: number;
}

/** The river below the dam: the shallow water's grid and where the breach opens on it. */
export interface BreachTailwater {
  /** The same bed the `ShallowWaterSolver` runs on. */
  readonly bed: Bed;
  /** The breach's outlet, [x, z] m, in the water grid's frame. */
  readonly position: readonly [number, number];
}

/** What a {@link DamBreach} is made from. */
export interface DamBreachParams {
  readonly dam: BreachDam;
  readonly reservoir: BreachReservoir;
  readonly failure?: BreachFailure;
  readonly growth?: BreachGrowth;
  /** The zones in which an explosion of the `explosions` field breaks the dam (defaults in {@link BreachBlast}). */
  readonly blast?: BreachBlast;
  /** Read the river's level below the dam from the shallow water, so a rising flood drowns the breach (default none: free outflow). */
  readonly tailwater?: BreachTailwater;
  /**
   * Mud: the share of the outflow that mixes with the eroded embankment (and any spoil the scene adds) into mud, published
   * with the eroded solids as `mudField` for a granular flow (default none: all the outflow is water for the shallow water).
   * The rest of the outflow is published as water, so the two hold the reservoir's water between them.
   */
  readonly mud?: { readonly share?: number };
  /** The weir's coefficients c1 and c2 (SI, default 1.7 and 1.35) and the orifice's (default 0.6). */
  readonly weir?: { readonly c1?: number; readonly c2?: number; readonly orifice?: number };
  /** Seconds of the water's time per world second (default 1): 60 runs a minute of the flood each second. */
  readonly timeScale?: number;
  /** The water's density, kg/m^3 (default 1000). */
  readonly density?: number;
  /** Its rate level (default 0). */
  readonly rate?: RateLevel;
}

/** The breach as it stands. */
export interface BreachState {
  /** The water's time, s. */
  readonly time: number;
  /** The reservoir's level, m, and the volume above the dam's base, m^3. */
  readonly level: number;
  readonly volume: number;
  /** 'intact', 'piping' or 'open'. */
  readonly phase: 'intact' | 'piping' | 'open';
  /** When it started to fail, s (NaN before). */
  readonly started: number;
  /** The breach's bottom elevation, bottom width and average width (b + Z hb) and side slopes, m. */
  readonly bottom: number;
  readonly bottomWidth: number;
  readonly width: number;
  readonly sideSlope: number;
  /** The pipe's size while piping, m. */
  readonly pipe: number;
  /** The outflow through the breach and over the crest, m^3/s, and the tailwater level used, m (NaN when free). */
  readonly discharge: number;
  readonly tailwater: number;
  /** The highest outflow so far and when, m^3/s and s. */
  readonly peak: number;
  readonly peakTime: number;
  /** The water in and out so far, m^3, and the embankment eroded, m^3 (solids discharge now, m^3/s). */
  readonly inflowVolume: number;
  readonly outflowVolume: number;
  readonly eroded: number;
  readonly solidsDischarge: number;
  /** The outflow's jet as it leaves the dam: its speed (m/s) and the top width it spans (m), as the flood takes them. */
  readonly jetSpeed: number;
  readonly jetWidth: number;
  /** The final average width, side slopes and formation time the growth law set when it started, m, h:v and s. */
  readonly finalWidth: number;
  readonly formationTime: number;
}

const F64 = 8;
const LAYOUT = 1;
/** The state's own layout: 2 since the erosion law's headcut words. */
const STATE_LAYOUT = 2;
// State words.
const TIME = 0;
const VOLUME = 1;
const PHASE = 2;
const STARTED = 3;
const BOTTOM = 4;
const WIDTH = 5;
const PIPE = 6;
const DISCHARGE = 7;
const ERODED = 8;
const PEAK = 9;
const PEAK_TIME = 10;
const IN = 11;
const OUT = 12;
const SOLIDS = 13;
const FINAL_WIDTH = 14;
const FORMATION = 15;
const SLOPE = 16;
const TAIL = 17;
const STEPS = 18;
const SUBSTEPS = 19;
const START_BOTTOM = 20;
const START_WIDTH = 21;
const RELEASE = 22;
/** The charges already looked at (a bit each), and what the worst of them did: 0 nothing, 1 cut, 2 piping; its cut. */
const BLAST_SEEN = 23;
const BLAST_MODE = 24;
const BLAST_BOTTOM = 25;
const BLAST_WIDTH = 26;
/** Erosion: how far the headcut has cut back from the downstream toe, m. */
const HEADCUT = 27;
/** Erosion: how far the headcut's base stands below the breach's bottom (its height), m. */
const DROP = 28;
/** Erosion: the width of the eroding area below the breach, which the breach takes once the headcut is through, m. */
const CUT_WIDTH = 29;
/** The craters already looked at (a bit each), as BLAST_SEEN for charges. */
const CRATER_SEEN = 30;
const WORDS = 31;
/**
 * The fall of the face a headcut cuts back through: 0.5 horizontal to 1 vertical (Hanson et al. 2001; USBR DSO-2017-02,
 * appendix A), its energy slope sin(atan 2) = 2 / sqrt(5).
 */
const HEADCUT_FALL = 2 / Math.sqrt(5);
/** Words of a row of FIRE-05's explosions field (EXPLOSION_WORDS): x, y, z, time, ..., detonated at 9, crater radius at 13. */
const EXPLOSION_ROW = 14;
const DETONATED = 9;
const CRATER_RADIUS = 13;
/** Words of a row of EARTH-06's craters field (CRATER_WORDS): x, y, z, ..., radius at 4, state at 16 (1 forming, 2 done). */
const CRATER_ROW = 22;
const CRATER_SIZE = 4;
const CRATER_STATE = 16;
/** The most charges a breach keeps track of (one bit each in an f64 word). */
const MAX_CHARGES = 52;
const INTACT = 0;
const PIPING = 1;
const OPEN = 2;
/** The longest piece of the water's time the reservoir is integrated over, s. */
const PIECE = 0.5;

interface Storage {
  volume(level: number): number;
  level(volume: number): number;
}

function storageOf(reservoir: BreachReservoir, base: number): Storage {
  const s = reservoir.storage as { volume?: number; exponent?: number; table?: readonly (readonly [number, number])[] };
  if (s && Array.isArray(s.table)) {
    const table = s.table;
    if (table.length < 2) throw invalidBreach('Give the storage table two or more [elevation, volume] pairs.');
    for (let i = 0; i < table.length; i++) {
      const [z, v] = table[i]!;
      if (!Number.isFinite(z) || !(v >= 0) || !Number.isFinite(v))
        throw invalidBreach(`Storage pair ${i} is not a finite elevation and a volume of 0 or more; fix that pair.`);
      if (i > 0 && !(z > table[i - 1]![0] && v > table[i - 1]![1]))
        throw invalidBreach('List the storage table with rising elevations and rising volumes.');
    }
    return {
      volume(level) {
        if (level <= table[0]![0]) return table[0]![1];
        for (let i = 1; i < table.length; i++)
          if (level <= table[i]![0] || i === table.length - 1) {
            const [z0, v0] = table[i - 1]!,
              [z1, v1] = table[i]!;
            return v0 + ((level - z0) * (v1 - v0)) / (z1 - z0);
          }
        return table[table.length - 1]![1];
      },
      level(volume) {
        if (volume <= table[0]![1]) return table[0]![0];
        for (let i = 1; i < table.length; i++)
          if (volume <= table[i]![1] || i === table.length - 1) {
            const [z0, v0] = table[i - 1]!,
              [z1, v1] = table[i]!;
            return z0 + ((volume - v0) * (z1 - z0)) / (v1 - v0);
          }
        return table[table.length - 1]![0];
      },
    };
  }
  const volume0 = s?.volume,
    m = s?.exponent ?? 2,
    depth0 = reservoir.level - base;
  if (!(volume0! > 0) || !Number.isFinite(volume0))
    throw invalidBreach('Give the reservoir a storage volume above 0 m^3, or a {table} of [elevation, volume] pairs.');
  if (!(m >= 1 && m <= 4))
    throw invalidBreach(`A storage exponent lies from 1 to 4 (got ${m}); 2 is a V-shaped valley.`);
  if (!(depth0 > 0)) throw invalidBreach('Put the reservoir level above the dam base for a storage power law.');
  return {
    volume: (level) => (level <= base ? 0 : volume0! * pow((level - base) / depth0, m)),
    level: (volume) => (volume <= 0 ? base : base + depth0 * pow(volume / volume0!, 1 / m)),
  };
}

const positive = (value: number | undefined, fallback: number, label: string, zero = false): number => {
  const v = value ?? fallback;
  if (!Number.isFinite(v) || !(zero ? v >= 0 : v > 0))
    throw invalidBreach(`${label} must be a finite number ${zero ? 'of 0 or more' : 'above 0'} (got ${value}).`);
  return v;
};

/**
 * A dam that breaches and the hydrograph it lets through, a framework solver: add it to a `PhysicsWorld` before the
 * `ShallowWaterSolver` and give the water its outlet, `runoff: breach.runoff(position)`, so the flood starts where the
 * breach opens; give the breach `tailwater` to drown it as the flood rises. It runs alone too: `breach.advance(seconds)`.
 */
export class DamBreach implements Solver<DamBreachParams> {
  /** The outflow, one word: m^3/s (the shallow water's runoff input reads it). */
  readonly outflowField: FieldDescriptor;
  /** The eroded embankment's solids, one word: m^3/s (a mud flow's source reads it). */
  readonly solidsField: FieldDescriptor;
  /** The mud, one word: m^3/s of bulk mud (its share of the outflow plus the eroded solids), for a `GranularFlowSolver` inflow. */
  readonly mudField: FieldDescriptor;
  private mudOut?: Region;
  private host?: SolverHost;
  private params?: DamBreachParams;
  private storage?: Storage;
  private stateRegion?: Region;
  private outflow?: Region;
  private solidsOut?: Region;
  private alone?: Float64Array;
  private rate: RateLevel = 0;
  private gravity = 9.80665;
  private sample: BedSample = { elevation: 0, normal: [0, 1, 0] };
  private tailCell = -1;

  private readonly readsWater: boolean;
  private readonly explosions?: FieldDescriptor;
  private readonly craters?: FieldDescriptor;

  /**
   * @param id The solver's id (default 'breach').
   * @param options `tailwater: true` to read the shallow water's surface below the dam (then give `tailwater` in its params);
   * `explosions`, an `ExplosionSolver`'s explosionsField (FIRE-05), for the blasts that may break the dam, each by the crater
   * radius the charge reports; `craters`, a `CraterSolver`'s cratersField (EARTH-06), for the craters the ground digs, each
   * by its own radius once it starts to form, so the breach and the crater drawn agree (give one or both; then give the dam
   * its `position`).
   */
  constructor(
    readonly id = 'breach',
    options: {
      readonly tailwater?: boolean;
      readonly explosions?: FieldDescriptor;
      readonly craters?: FieldDescriptor;
    } = {},
  ) {
    this.readsWater = options.tailwater === true;
    if (options.explosions !== undefined && !options.explosions?.name)
      throw invalidBreach("Give the breach an ExplosionSolver's explosionsField to read the blasts.");
    if (options.craters !== undefined && !options.craters?.name)
      throw invalidBreach("Give the breach a CraterSolver's cratersField to read the craters.");
    this.explosions = options.explosions;
    this.craters = options.craters;
    if (typeof id !== 'string' || !id.trim() || id !== id.trim())
      throw invalidBreach('Give the breach an id: a nonempty name without outer whitespace.');
    this.outflowField = {
      name: `${id}:outflow`,
      kind: 'uniformGrid',
      quantity: 'volumeFlowRate',
      unit: 'm^3/s',
      centring: 'cell',
    };
    this.solidsField = {
      name: `${id}:solids`,
      kind: 'uniformGrid',
      quantity: 'volumeFlowRate',
      unit: 'm^3/s',
      centring: 'cell',
    };
    this.mudField = {
      name: `${id}:mud`,
      kind: 'uniformGrid',
      quantity: 'volumeFlowRate',
      unit: 'm^3/s',
      centring: 'cell',
    };
  }

  /** The shallow water's input for this breach's outflow: `new ShallowWaterSolver('water', breach.runoff([x, z]))`. */
  runoff(
    position: readonly [number, number],
    { direction }: { readonly direction?: readonly [number, number] } = {},
  ): {
    readonly field: FieldDescriptor;
    readonly outlets: readonly {
      readonly sourceCell: number;
      readonly position: readonly [number, number];
      readonly direction?: readonly [number, number];
      readonly widthWord?: number;
      readonly velocityWord?: number;
    }[];
  } {
    if (!position || position.length !== 2 || !position.every(Number.isFinite))
      throw invalidBreach('Give the outlet as [x, z], two finite metres in the water grid.');
    if (
      direction !== undefined &&
      !(direction.length === 2 && direction.every(Number.isFinite) && (direction[0] !== 0 || direction[1] !== 0))
    )
      throw invalidBreach('Give the outflow direction as [x, z], two finite numbers not both 0.');
    // With a direction the flood takes the outflow across the breach's top width (word 2) with its jet speed (word 1).
    const outlet = direction
      ? {
          sourceCell: 0,
          position: [position[0], position[1]] as const,
          direction: [direction[0], direction[1]] as const,
          widthWord: 2,
          velocityWord: 1,
        }
      : { sourceCell: 0, position: [position[0], position[1]] as const };
    return { field: this.outflowField, outlets: [outlet] };
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: this.rate,
      stableRate: () => this.rate,
      timeScale: () => this.params?.timeScale ?? 1,
      fields: [
        { field: this.outflowField, access: 'write' },
        { field: this.solidsField, access: 'write' },
        { field: this.mudField, access: 'write' },
        ...(this.readsWater ? [{ field: SURFACE_WATER_FIELD, access: 'read' as const }] : []),
        ...(this.explosions ? [{ field: this.explosions, access: 'read' as const }] : []),
        ...(this.craters ? [{ field: this.craters, access: 'read' as const }] : []),
      ],
    };
  }

  init(host: SolverHost, params: DamBreachParams): void {
    if (this.stateRegion || this.alone)
      throw invalidBreach('This breach is already in use; make a new DamBreach for another dam.');
    this.configure(params);
    this.gravity = gravityMagnitude(host.gravity);
    this.stateRegion = host.allocate(`${this.id}:state`, WORDS * F64, 'f64', STATE_LAYOUT);
    this.outflow = host.allocate(`${this.id}:outflow`, 3 * F64, 'f64', LAYOUT);
    this.solidsOut = host.allocate(`${this.id}:solids`, F64, 'f64', LAYOUT);
    this.mudOut = host.allocate(`${this.id}:mud`, F64, 'f64', LAYOUT);
    this.host = host;
    this.start(this.words());
  }

  /**
   * Runs the breach alone, outside a world, for `seconds` of the water's time in pieces of at most `step` s: a hydrograph
   * study. Returns the state at the end.
   */
  advance(seconds: number, step = 1): BreachState {
    if (!(seconds >= 0) || !Number.isFinite(seconds) || !(step > 0) || !Number.isFinite(step))
      throw invalidBreach('Advance the breach by a finite time of 0 s or more, in steps above 0 s.');
    if (!this.alone) throw invalidBreach('Call DamBreach.alone(params) first, or add the breach to a PhysicsWorld.');
    const w = this.alone;
    for (let done = 0; done < seconds; ) {
      const h = Math.min(step, seconds - done);
      this.evolve(w, h, Number.NaN);
      w[STEPS]!++;
      done += h;
    }
    return this.read();
  }

  /** A breach that runs alone (`advance`), outside a world: for a hydrograph study or a test. */
  static alone(params: DamBreachParams, gravity = 9.80665): DamBreach {
    const breach = new DamBreach('breach');
    breach.configure(params);
    if (!(gravity > 0) || !Number.isFinite(gravity)) throw invalidBreach('Give gravity as a magnitude above 0 m/s^2.');
    breach.gravity = gravity;
    breach.alone = new Float64Array(WORDS);
    breach.start(breach.alone);
    return breach;
  }

  private configure(params: DamBreachParams): void {
    if (!params?.dam || !params.reservoir) throw invalidBreach('Give the breach a dam and a reservoir.');
    const { dam, reservoir } = params;
    if (!Number.isFinite(dam.crest) || !Number.isFinite(dam.base) || !(dam.crest > dam.base))
      throw invalidBreach('Put the dam crest above its base, both finite elevations in m.');
    positive(dam.crestLength, 0, 'The crest length');
    positive(dam.crestWidth, 5, 'The crest width', true);
    positive(dam.upstreamSlope, 3, 'The upstream slope', true);
    positive(dam.downstreamSlope, 2, 'The downstream slope', true);
    if (!Number.isFinite(reservoir.level) || reservoir.level < dam.base)
      throw invalidBreach('Give the reservoir level as a finite elevation at or above the dam base, m.');
    const inflow = reservoir.inflow;
    if (inflow !== undefined && typeof inflow !== 'function' && !(inflow >= 0 && Number.isFinite(inflow)))
      throw invalidBreach('Give the inflow as m^3/s of 0 or more, or a function of the time.');
    const failure = params.failure ?? {},
      mode = failure.mode ?? 'overtopping';
    if (!['overtopping', 'piping', 'instant'].includes(mode))
      throw invalidBreach(`Use 'overtopping', 'piping' or 'instant' for the failure mode (got ${String(mode)}).`);
    positive(failure.start, 0, 'The failure start', true);
    positive(failure.trigger, 0, 'The overtopping trigger depth', true);
    positive(failure.pipeSize, 0.5, 'The pipe size');
    if (failure.pipeElevation !== undefined && !(failure.pipeElevation > dam.base && failure.pipeElevation < dam.crest))
      throw invalidBreach('Put the pipe between the dam base and crest.');
    if (failure.bottom !== undefined && !(failure.bottom >= dam.base && failure.bottom <= dam.crest))
      throw invalidBreach('Put an instant breach bottom between the dam base and crest.');
    positive(failure.width, 1, 'The instant breach width', true);
    const growth = params.growth ?? {},
      model = growth.model ?? 'froehlich';
    if (!['froehlich', 'froehlich1995', 'prescribed', 'erosion'].includes(model))
      throw invalidBreach(
        `Use 'froehlich', 'froehlich1995', 'prescribed' or 'erosion' for the breach growth (got ${String(model)}).`,
      );
    if (growth.bottom !== undefined && !(growth.bottom >= dam.base && growth.bottom < dam.crest))
      throw invalidBreach('Put the final breach bottom at or above the base and below the crest.');
    if (growth.width !== undefined) positive(growth.width, 0, 'The final breach width');
    if (growth.sideSlope !== undefined) positive(growth.sideSlope, 0, 'The breach side slope', true);
    if (growth.time !== undefined) positive(growth.time, 0, 'The breach formation time', true);
    if (model === 'prescribed' && (growth.width === undefined || growth.time === undefined))
      throw invalidBreach('A prescribed breach needs its final width and formation time.');
    if (growth.progression !== undefined && growth.progression !== 'linear' && growth.progression !== 'sine')
      throw invalidBreach("Use 'linear' or 'sine' for the breach progression.");
    positive(growth.erodibility, 1e-5, 'The erodibility');
    positive(growth.criticalShear, 2, 'The critical shear stress', true);
    positive(growth.roughness, 0.03, "The breach channel's Manning n");
    const solids = growth.solids ?? 0.65;
    if (!(solids > 0 && solids <= 1))
      throw invalidBreach('The solid share of the embankment lies above 0 and at most 1.');
    const weir = params.weir ?? {};
    positive(weir.c1, 1.7, 'The weir coefficient c1');
    positive(weir.c2, 1.35, 'The weir coefficient c2', true);
    positive(weir.orifice, 0.6, 'The orifice coefficient');
    positive(params.timeScale, 1, 'The time scale');
    if (dam.position !== undefined && !(dam.position.length === 2 && dam.position.every(Number.isFinite)))
      throw invalidBreach("Give the dam's position as [x, z], two finite metres.");
    if (
      dam.along !== undefined &&
      !(dam.along.length === 2 && dam.along.every(Number.isFinite) && (dam.along[0] !== 0 || dam.along[1] !== 0))
    )
      throw invalidBreach("Give the dam's crest direction as [x, z], two finite numbers not both 0.");
    if ((this.explosions || this.craters) && !dam.position)
      throw invalidBreach(
        'A breach that reads explosions or craters needs the dam position, [x, z], to find how far each blast is.',
      );
    if ((this.explosions || this.craters) && (params.timeScale ?? 1) !== 1)
      throw invalidBreach("A breach that reads explosions runs on the world's time; leave its timeScale at 1.");
    const rupture = positive(params.blast?.rupture, 1.5, 'The rupture zone, in crater radii'),
      plastic = positive(params.blast?.plastic, 2.5, 'The plastic zone, in crater radii');
    if (plastic < rupture) throw invalidBreach('The plastic zone reaches at least as far as the rupture zone.');
    if (params.mud !== undefined) {
      const share = params.mud.share ?? 1;
      if (!(share >= 0 && share <= 1)) throw invalidBreach('The mud share of the outflow lies from 0 to 1.');
    }
    positive(params.density, 1000, 'The water density');
    const rate = params.rate ?? 0;
    if (!Number.isInteger(rate) || rate < 0 || rate >= RATE_LEVELS)
      throw invalidBreach(`Choose a rate level from 0 to ${RATE_LEVELS - 1}.`);
    if (params.tailwater) {
      if (!this.readsWater && !this.alone)
        throw invalidBreach('Make the breach with new DamBreach(id, { tailwater: true }) to read the water below it.');
      const { bed, position } = params.tailwater;
      if (!bed || !(bed.columns > 0) || !(bed.rows > 0))
        throw invalidBreach('Give the tailwater the bed the ShallowWaterSolver runs on.');
      if (!position || position.length !== 2 || !position.every(Number.isFinite))
        throw invalidBreach('Give the tailwater position as [x, z] metres on the water grid.');
      const x0 = bed.centre[0] - bed.width / 2,
        z0 = bed.centre[1] - bed.depth / 2,
        i = Math.floor(((position[0] - x0) / bed.width) * bed.columns),
        j = Math.floor(((position[1] - z0) / bed.depth) * bed.rows);
      if (i < 0 || j < 0 || i >= bed.columns || j >= bed.rows)
        throw invalidBreach('Put the tailwater position inside the water grid.');
      this.tailCell = i + bed.columns * j;
    }
    this.storage = storageOf(reservoir, dam.base);
    this.rate = rate;
    this.params = params;
  }

  private start(w: Float64Array): void {
    const { dam, reservoir } = this.params!;
    w.fill(0);
    w[VOLUME] = this.storage!.volume(reservoir.level);
    w[PHASE] = INTACT;
    w[STARTED] = Number.NaN;
    w[BOTTOM] = dam.crest;
    w[TAIL] = Number.NaN;
    w[RELEASE] = Number.NaN;
    w[BLAST_BOTTOM] = Number.NaN;
  }

  private words(): Float64Array {
    if (this.alone) return this.alone;
    if (!this.host || !this.stateRegion)
      throw invalidBreach('Add the breach to a PhysicsWorld, or use DamBreach.alone.');
    return new Float64Array(this.host.memory.buffer, this.stateRegion.byteOffset, WORDS);
  }

  /** Starts the failure at the next step (a blast reaching the dam now), whatever the failure's `start`. */
  release(): void {
    const w = this.words();
    if (w[PHASE] === INTACT && Number.isNaN(w[RELEASE]!)) w[RELEASE] = w[TIME]!;
  }

  step(context: StepContext, dt: number): void {
    const w = this.words();
    if (this.explosions) this.readBlasts(context, w, this.explosions, EXPLOSION_ROW, BLAST_SEEN);
    if (this.craters) this.readBlasts(context, w, this.craters, CRATER_ROW, CRATER_SEEN);
    let tail = Number.NaN;
    if (this.params!.tailwater) {
      const port = context.inputs.get(SURFACE_WATER_FIELD.name),
        region = port?.region,
        bed = this.params!.tailwater.bed;
      // Before the water's first step there is no surface yet: the breach runs free.
      if (port && (!region || region.type !== 'f32' || region.layout !== SURFACE_WATER_LAYOUT))
        throw invalidBreach('Read the tailwater from a ShallowWaterSolver surface-water field.');
      if (region && region.byteLength !== bed.columns * bed.rows * 3 * 4)
        throw invalidBreach('Give the tailwater the same bed grid as the ShallowWaterSolver.');
    }
    if (this.params!.tailwater && context.inputs.get(SURFACE_WATER_FIELD.name)?.region) {
      const region = context.inputs.get(SURFACE_WATER_FIELD.name)!.region,
        bed = this.params!.tailwater.bed;
      const water = new Float32Array(
        (region.memory ?? this.host!.memory).buffer,
        region.byteOffset,
        bed.columns * bed.rows * 3,
      );
      const depth = water[this.tailCell * 3]!;
      const [x, z] = this.params!.tailwater.position;
      tail = bed.sample(x, z, this.sample).elevation + depth;
    }
    this.evolve(w, dt * (this.params!.timeScale ?? 1), tail);
    w[STEPS]!++;
  }

  /** The breach as it stands now. */
  read(): BreachState {
    const w = this.words(),
      phase = w[PHASE] === INTACT ? 'intact' : w[PHASE] === PIPING ? 'piping' : 'open',
      level = this.storage!.level(w[VOLUME]!),
      slope = w[SLOPE]!;
    return {
      time: w[TIME]!,
      level,
      volume: w[VOLUME]!,
      phase,
      started: w[STARTED]!,
      bottom: w[BOTTOM]!,
      bottomWidth: w[WIDTH]!,
      width: w[WIDTH]! + slope * (this.params!.dam.crest - w[BOTTOM]!),
      sideSlope: slope,
      pipe: w[PIPE]!,
      discharge: w[DISCHARGE]!,
      tailwater: w[TAIL]!,
      peak: w[PEAK]!,
      peakTime: w[PEAK_TIME]!,
      inflowVolume: w[IN]!,
      outflowVolume: w[OUT]!,
      eroded: w[ERODED]!,
      solidsDischarge: w[SOLIDS]!,
      jetSpeed: this.jet(w).speed,
      jetWidth: this.jet(w).width,
      finalWidth: w[FINAL_WIDTH]!,
      formationTime: w[FORMATION]!,
    };
  }

  /** Seconds of the water's time per world second (its params' `timeScale`, default 1). */
  get timeScale(): number {
    return this.params?.timeScale ?? 1;
  }

  /** Deterministic work counts: the steps taken and the reservoir's integration pieces. */
  get work(): { readonly steps: number; readonly substeps: number } {
    const w = this.words();
    return { steps: w[STEPS]!, substeps: w[SUBSTEPS]! };
  }

  /** Advances the water's time by `h` s in pieces of at most PIECE s. */
  private evolve(w: Float64Array, h: number, tail: number): void {
    const pieces = Math.max(1, Math.ceil(h / PIECE)),
      dt = h / pieces;
    w[TAIL] = tail;
    for (let k = 0; k < pieces; k++) {
      this.trigger(w);
      const t = w[TIME]!,
        v0 = w[VOLUME]!,
        inflow0 = this.inflow(t),
        q0 = this.discharge(w, this.storage!.level(v0), tail),
        // Heun: a full step on the start's rates, then the average with the end's.
        v1 = Math.max(0, v0 + dt * (inflow0 - q0.total)),
        inflow1 = this.inflow(t + dt),
        q1 = this.discharge(w, this.storage!.level(v1), tail),
        out = Math.min(v0 + dt * 0.5 * (inflow0 + inflow1), dt * 0.5 * (q0.total + q1.total)),
        inn = dt * 0.5 * (inflow0 + inflow1);
      w[VOLUME] = Math.max(0, v0 + inn - out);
      w[IN] = w[IN]! + inn;
      w[OUT] = w[OUT]! + out;
      w[TIME] = t + dt;
      const discharge = out / dt;
      w[DISCHARGE] = discharge;
      if (discharge > w[PEAK]!) {
        w[PEAK] = discharge;
        w[PEAK_TIME] = t + dt;
      }
      this.grow(w, dt, 0.5 * (q0.breach + q1.breach), this.storage!.level(w[VOLUME]!));
      w[SUBSTEPS]!++;
    }
    if (this.host && this.outflow && this.solidsOut && this.mudOut) {
      const share = this.params!.mud ? (this.params!.mud.share ?? 1) : 0,
        memory = this.host.memory.buffer;
      const out = new Float64Array(memory, this.outflow.byteOffset, 3),
        jet = this.jet(w);
      out[0] = (1 - share) * w[DISCHARGE]!;
      out[1] = jet.speed;
      out[2] = jet.width;
      new Float64Array(memory, this.solidsOut.byteOffset, 1)[0] = w[SOLIDS]!;
      new Float64Array(memory, this.mudOut.byteOffset, 1)[0] = this.params!.mud
        ? share * w[DISCHARGE]! + w[SOLIDS]!
        : 0;
    }
  }

  /**
   * The outflow's jet as it leaves the dam: its speed (the discharge over the critical-flow section, two thirds of the head
   * over the breach's and the crest's bottoms) and the top width it spans, for the flood's momentum and spread.
   */
  private jet(w: Float64Array): { speed: number; width: number } {
    const { dam } = this.params!,
      level = this.storage!.level(w[VOLUME]!),
      q = w[DISCHARGE]!;
    let area = 0,
      width = 0;
    if (w[PHASE] === OPEN) {
      const yc = (2 / 3) * Math.max(0, level - w[BOTTOM]!),
        b = w[WIDTH]!,
        z = w[SLOPE]!;
      area += (b + z * yc) * yc;
      width = b + 2 * z * (dam.crest - w[BOTTOM]!);
    } else if (w[PHASE] === PIPING) {
      area += w[PIPE]! * w[PIPE]!;
      width = w[PIPE]!;
    }
    const over = level - dam.crest;
    if (over > 0) {
      const length = Math.max(0, dam.crestLength - width);
      area += length * (2 / 3) * over;
      width += length;
    }
    return { speed: area > 0 ? q / area : 0, width };
  }

  private inflow(time: number): number {
    const inflow = this.params!.reservoir.inflow;
    const q = typeof inflow === 'function' ? inflow(time) : (inflow ?? 0);
    if (!(q >= 0) || !Number.isFinite(q))
      throw invalidBreach(`The reservoir inflow gave ${q} m^3/s at ${time} s; return a finite discharge of 0 or more.`);
    return q;
  }

  /**
   * Looks at the charges that have gone off since the last step: each one's crater against the crest's distance, the worst
   * kept, to start the breach at the next piece (a cut through the bank, or cracking that pipes).
   */
  private readBlasts(context: StepContext, w: Float64Array, field: FieldDescriptor, words: number, mask: number): void {
    const port = context.inputs.get(field.name),
      region = port?.region,
      crater = words === CRATER_ROW;
    if (!region) return;
    if (region.type !== 'f64' || region.byteLength % (words * F64) !== 0)
      throw invalidBreach(
        crater
          ? "Read the craters from a CraterSolver's cratersField, rows of 22 f64 words."
          : "Read the blasts from an ExplosionSolver's explosionsField, rows of 14 f64 words.",
      );
    const rows = new Float64Array(
        (region.memory ?? this.host!.memory).buffer,
        region.byteOffset,
        region.byteLength / F64,
      ),
      charges = rows.length / words;
    if (charges > MAX_CHARGES)
      throw invalidBreach(`A breach looks at up to ${MAX_CHARGES} charges; split the explosions.`);
    const { dam, blast = {} } = this.params!,
      rupture = blast.rupture ?? 1.5,
      plastic = blast.plastic ?? 2.5,
      [px, pz] = dam.position!,
      [ax0, az0] = dam.along ?? [1, 0],
      reach = Math.sqrt(ax0 * ax0 + az0 * az0),
      [ax, az] = [ax0 / reach, az0 / reach],
      half = dam.crestLength / 2;
    let seen = w[mask]!,
      bit = 1;
    for (let k = 0; k < charges; k++, bit *= 2) {
      const at = k * words;
      if (Math.floor(seen / bit) % 2 === 1 || !(crater ? rows[at + CRATER_STATE]! >= 1 : rows[at + DETONATED] === 1))
        continue;
      seen += bit;
      const radius = rows[at + (crater ? CRATER_SIZE : CRATER_RADIUS)]!;
      if (!(radius > 0)) continue;
      // The nearest point of the crest to the charge.
      const rx = rows[at]! - px,
        rz = rows[at + 2]! - pz,
        s = Math.max(-half, Math.min(half, rx * ax + rz * az)),
        d = Math.sqrt((rx - s * ax) * (rx - s * ax) + (rz - s * az) * (rz - s * az));
      const chord = (r: number) => Math.min(dam.crestLength, 2 * Math.sqrt(Math.max(0, r * r - d * d)));
      if (d < rupture * radius) {
        // Cut (inside the crater) or broken (inside the rupture zone): open to the base across the zone's chord.
        const width = chord(d < radius ? radius : rupture * radius);
        if (w[BLAST_MODE] !== 1 || width > w[BLAST_WIDTH]!) {
          w[BLAST_MODE] = 1;
          w[BLAST_BOTTOM] = dam.base;
          w[BLAST_WIDTH] = width;
        }
      } else if (d < plastic * radius && w[BLAST_MODE] === 0) w[BLAST_MODE] = 2;
    }
    w[mask] = seen;
  }

  /** Starts the failure when its time or its water comes. */
  private trigger(w: Float64Array): void {
    if (w[PHASE] !== INTACT) return;
    const { dam } = this.params!,
      failure = this.params!.failure ?? {},
      mode = failure.mode ?? 'overtopping',
      t = w[TIME]!,
      level = this.storage!.level(w[VOLUME]!),
      released = !Number.isNaN(w[RELEASE]!),
      blasted = w[BLAST_MODE]!,
      due =
        blasted > 0 ||
        released ||
        (mode === 'overtopping' ? level >= dam.crest + (failure.trigger ?? 0) : t >= (failure.start ?? 0));
    if (!due) return;
    if (blasted === 1) {
      // The blast cut the bank: open from its cut, then on by the growth law.
      this.setFinal(w, level, 'instant');
      w[STARTED] = t;
      w[PHASE] = OPEN;
      w[BOTTOM] = w[BLAST_BOTTOM]!;
      w[WIDTH] = w[BLAST_WIDTH]!;
      w[START_BOTTOM] = w[BOTTOM]!;
      w[START_WIDTH] = w[WIDTH]!;
      return;
    }
    if (blasted === 2) {
      // Cracked by the shock: it pipes.
      this.setFinal(w, level, 'piping');
      w[STARTED] = t;
      w[PHASE] = PIPING;
      w[PIPE] = failure.pipeSize ?? 0.5;
      return;
    }
    this.setFinal(w, level, mode);
    w[STARTED] = t;
    if (mode === 'piping') {
      w[PHASE] = PIPING;
      w[PIPE] = failure.pipeSize ?? 0.5;
      return;
    }
    w[PHASE] = OPEN;
    const instant = mode === 'instant';
    w[BOTTOM] = instant ? (failure.bottom ?? dam.crest) : dam.crest;
    w[WIDTH] = instant ? (failure.width ?? 1) : this.model() === 'erosion' ? 1 : 0;
    w[START_BOTTOM] = w[BOTTOM]!;
    w[START_WIDTH] = w[WIDTH]!;
  }

  private model(): BreachGrowthModel {
    return this.params!.growth?.model ?? 'froehlich';
  }

  /** The final size and time the growth law sets when the breach starts. */
  private setFinal(w: Float64Array, level: number, mode: BreachMode): void {
    const { dam, growth = {} } = this.params!,
      model = this.model(),
      bottom = growth.bottom ?? dam.base,
      hb = dam.crest - bottom,
      vw = Math.max(0, this.storage!.volume(level) - this.storage!.volume(bottom)),
      overtop = mode === 'overtopping',
      g = this.gravity;
    let width: number, slope: number, time: number;
    if (model === 'froehlich1995') {
      width = 0.1803 * (overtop ? 1.4 : 1) * pow(vw, 0.32) * pow(hb, 0.19);
      slope = overtop ? 1.4 : 0.9;
      time = 3600 * 0.00254 * pow(vw, 0.53) * pow(hb, -0.9);
    } else {
      // Froehlich 2008; also the erosion law's slopes and, where asked, its sizes.
      width = 0.27 * (overtop ? 1.3 : 1) * pow(vw, 0.32) * pow(hb, 0.04);
      slope = overtop ? 1 : 0.7;
      time = 63.2 * Math.sqrt(vw / (g * hb * hb));
    }
    // An eroding breach widens with vertical walls (Hunt et al. 2005): its slopes are 0 unless given.
    if (model === 'erosion') slope = 0;
    width = growth.width ?? width;
    slope = growth.sideSlope ?? slope;
    time = growth.time ?? time;
    w[FINAL_WIDTH] = width;
    w[SLOPE] = slope;
    w[FORMATION] = time;
  }

  /** The outflow at reservoir level `level`: the breach (or pipe) and the crest beside it, drowned by `tail`. */
  private discharge(w: Float64Array, level: number, tail: number): { breach: number; total: number } {
    const { dam, weir = {} } = this.params!,
      c1 = weir.c1 ?? 1.7,
      c2 = weir.c2 ?? 1.35,
      co = weir.orifice ?? 0.6,
      g = this.gravity;
    let breach = 0,
      top = 0;
    const drown = (bottom: number, head: number): number => {
      if (!(tail > bottom) || !(head > 0)) return 1;
      const r = (tail - bottom) / head;
      if (r >= 1) return 0;
      return r > 0.67 ? Math.max(0, 1 - 27.8 * (r - 0.67) * (r - 0.67) * (r - 0.67)) : 1;
    };
    if (w[PHASE] === PIPING) {
      const d = w[PIPE]!,
        centre = this.pipeCentre(),
        bottom = centre - d / 2,
        roof = centre + d / 2;
      if (level > bottom) {
        if (level < roof) {
          const y = level - bottom;
          breach = c1 * d * pow(y, 1.5) * drown(bottom, y);
        } else {
          const head = level - Math.max(centre, Number.isNaN(tail) ? centre : tail);
          breach = head > 0 ? co * d * d * Math.sqrt(2 * g * head) : 0;
        }
      }
    } else if (w[PHASE] === OPEN) {
      const zb = w[BOTTOM]!,
        b = w[WIDTH]!,
        z = w[SLOPE]!,
        y = level - zb;
      if (y > 0) breach = (c1 * b * pow(y, 1.5) + c2 * z * pow(y, 2.5)) * drown(zb, y);
      top = b + 2 * z * (dam.crest - zb);
    }
    // Over the rest of the crest.
    let crest = 0;
    const length = Math.max(0, dam.crestLength - top),
      over = level - dam.crest;
    if (over > 0 && length > 0) crest = c1 * length * pow(over, 1.5) * drown(dam.crest, over);
    return { breach, total: breach + crest };
  }

  private pipeCentre(): number {
    const { dam, failure = {} } = this.params!;
    return failure.pipeElevation ?? dam.base + 0.25 * (dam.crest - dam.base);
  }

  /** Grows the breach by `dt` s, its flow `q` m^3/s, the reservoir at `level`. */
  private grow(w: Float64Array, dt: number, q: number, level: number): void {
    if (w[PHASE] === INTACT) return;
    const { dam, growth = {}, density = 1000 } = this.params!,
      bottom = growth.bottom ?? dam.base,
      hb = dam.crest - bottom,
      model = this.model(),
      before = this.embankmentRemoved(w);
    if (model === 'erosion') {
      const kd = growth.erodibility ?? 1e-5,
        tc = growth.criticalShear ?? 2,
        n = growth.roughness ?? 0.02,
        g = this.gravity,
        z = w[SLOPE]!;
      if (w[PHASE] === PIPING) {
        // Full pipe flow: v = Q / A, hydraulic radius d / 4.
        const d = w[PIPE]!,
          v = q / (d * d),
          tau = (density * g * n * n * v * v) / pow(d / 4, 1 / 3),
          rate = kd * Math.max(0, tau - tc);
        w[PIPE] = d + 2 * rate * dt;
      } else {
        const zb = w[BOTTOM]!,
          b = w[WIDTH]!,
          y = level - zb;
        if (y > 0 && q > 0) {
          const unit = q / Math.max(b + z * y, 0.01),
            yc = pow((unit * unit) / g, 1 / 3),
            slope = 1 / (dam.downstreamSlope ?? 2),
            // Bare soil: the shear of normal-depth flow down the downstream face, and of critical flow at the breach.
            yn = pow((n * unit) / Math.sqrt(slope), 0.6),
            tauFace = density * g * yn * slope,
            tauControl = (density * g * n * n * g * yc) / pow(yc, 1 / 3),
            crest = dam.crestWidth ?? 5;
          // The face below the breach, while there is one, wears down: the headcut's height grows, to the toe at most,
          // and the eroding area widens, each side at 0.7 of the rate (Lane 1955).
          const wear = zb > bottom ? kd * Math.max(0, tauFace - tc) * dt : 0;
          let drop = Math.min(zb - bottom, w[DROP]! + wear),
            cut = w[CUT_WIDTH]! + 1.4 * wear,
            lower = 0,
            widen = 0;
          if (drop > yc) {
            // A plunging overfall: the headcut cuts back and the breach widens as much. A face with no undrained strength to
            // stand on fails as fast as it wears, so the headcut advances at the excess-shear rate of normal-depth flow down
            // a 0.5H:1V face (the limit of Hanson et al.'s 2001 stress-based advance, as SIMBA and WinDAM take it). Through
            // the crest it cuts into the upstream face, and the bottom, where that face meets the headcut, falls by the
            // advance over the face's slope.
            const yFace = pow((n * unit) / Math.sqrt(HEADCUT_FALL), 0.6),
              advance = kd * Math.max(0, density * g * yFace * HEADCUT_FALL - tc) * dt,
              x = w[HEADCUT]! + advance;
            w[HEADCUT] = x;
            // The overfall widens the eroding area by the advance.
            cut += advance - 1.4 * wear;
            if (x > crest) lower = Math.min(advance, x - crest) / (dam.upstreamSlope ?? 3);
          }
          w[CUT_WIDTH] = Math.min(cut, dam.crestLength);
          if (w[HEADCUT]! >= crest) {
            // Once through the crest the breach is the eroding area, critical flow wears its bottom down where it wears
            // faster than the headcut lowers it, and each wall at 0.7 of that shear, where that is faster than the
            // overfall widens it.
            const rate = kd * Math.max(0, tauControl - tc),
              walls = 2 * kd * Math.max(0, 0.7 * tauControl - tc);
            lower = Math.max(lower, rate * dt);
            widen = Math.max(w[CUT_WIDTH]! - b, walls * dt);
            w[CUT_WIDTH] = b + widen;
          }
          lower = Math.min(lower, zb - bottom);
          w[BOTTOM] = zb - lower;
          w[DROP] = Math.max(0, drop - lower);
          w[WIDTH] = b + widen;
        }
      }
    } else {
      // A regression's or a prescribed breach: deepen and widen through its formation time.
      const time = w[FORMATION]!,
        elapsed = w[TIME]! - w[STARTED]!,
        linear = time > 0 ? Math.min(1, elapsed / time) : 1,
        f = (growth.progression ?? 'linear') === 'sine' ? 0.5 * (1 - cos(Math.PI * linear)) : linear,
        finalBottomWidth = Math.max(0, w[FINAL_WIDTH]! - w[SLOPE]! * hb);
      if (w[PHASE] === PIPING) {
        // The pipe grows as the breach would deepen; it gives way when its roof is no thicker than itself.
        w[PIPE] = Math.max(w[PIPE]!, f * hb);
      } else {
        const z0 = w[START_BOTTOM]!,
          b0 = w[START_WIDTH]!;
        w[BOTTOM] = Math.min(w[BOTTOM]!, z0 - f * (z0 - bottom));
        w[WIDTH] = Math.max(w[WIDTH]!, b0 + f * (finalBottomWidth - b0));
      }
    }
    if (w[PHASE] === OPEN) {
      const most = Math.max(0, dam.crestLength - 2 * w[SLOPE]! * (dam.crest - w[BOTTOM]!));
      if (w[WIDTH]! > most) w[WIDTH] = most;
    }
    if (w[PHASE] === PIPING) {
      const d = w[PIPE]!,
        centre = this.pipeCentre(),
        roof = centre + d / 2;
      if (dam.crest - roof <= d) {
        // The roof falls in: an open breach from the pipe's floor, as wide as the pipe.
        w[PHASE] = OPEN;
        w[BOTTOM] = Math.max(bottom, centre - d / 2);
        w[WIDTH] = d;
        w[START_BOTTOM] = w[BOTTOM]!;
        w[START_WIDTH] = d;
      }
    }
    const removed = this.embankmentRemoved(w) - before,
      solids = (growth.solids ?? 0.65) * Math.max(0, removed);
    w[ERODED] = w[ERODED]! + solids;
    w[SOLIDS] = solids / dt;
  }

  /** The embankment the breach (or pipe) has cut away so far, m^3 of bulk fill. */
  private embankmentRemoved(w: Float64Array): number {
    const { dam } = this.params!,
      wc = dam.crestWidth ?? 5,
      zs = (dam.upstreamSlope ?? 3) + (dam.downstreamSlope ?? 2);
    if (w[PHASE] === PIPING) {
      const d = w[PIPE]!,
        centre = this.pipeCentre(),
        length = wc + zs * (dam.crest - centre);
      return d * d * length;
    }
    if (w[PHASE] !== OPEN) return 0;
    // The trapezoid's cross-section integrated through the dam: at height s above the bottom the dam is wc + zs (h - s)
    // long (h the breach depth), the breach b + 2 Z s wide.
    const h = dam.crest - w[BOTTOM]!,
      b = w[WIDTH]!,
      z = w[SLOPE]!;
    // Integral of (b + 2 z s)(wc + zs (h - s)) ds from 0 to h.
    const above = b * wc * h + (b * zs * h * h) / 2 + z * wc * h * h + (z * zs * h * h * h) / 3;
    // Below the bottom, an eroding breach's headcut: the face it wore down below the breach, a wedge of its width to the
    // headcut's height at the brink, and the slot it cut back into the crest, to the toe.
    const below = Math.max(0, w[BOTTOM]! - (this.params!.growth?.bottom ?? dam.base)),
      face = (b * w[DROP]! * (dam.downstreamSlope ?? 2) * below) / 2,
      slot = b * below * Math.min(w[HEADCUT]!, wc);
    return above + face + slot;
  }

  exportPorts(tick: number): readonly Port[] {
    if (!this.outflow || !this.solidsOut || !this.mudOut)
      throw invalidBreach('Add the breach to a PhysicsWorld before exporting it.');
    return [
      { field: this.outflowField.name, region: this.outflow, tick, cell: [0, 0, 0] },
      { field: this.solidsField.name, region: this.solidsOut, tick, cell: [0, 0, 0] },
      { field: this.mudField.name, region: this.mudOut, tick, cell: [0, 0, 0] },
    ];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return this.stateRegion && this.outflow && this.solidsOut && this.mudOut
      ? [this.stateRegion, this.outflow, this.solidsOut, this.mudOut]
      : [];
  }

  extraState(): readonly Region[] {
    return [];
  }
}
