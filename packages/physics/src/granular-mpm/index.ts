import type { Vec3 } from '@margoengine/math';
import { MargoError } from '@margoengine/math/errors';
import type { Bed, BedSample } from '@margoengine/math/fields';
import { hypot, sin } from '@margoengine/math/pinned';
import { BED_CHANGE_FIELD } from '../earth/bed.js';
import { SWIM_WAKE_FIELD } from '../life/wake.js';
import { BODIES_FIELD, BODY_FORCES_FIELD } from '../world/solvers/rigid.js';
import { canShareMemory, MAX_MEMORY_PAGES, regionWords, STACK_BYTES } from '../world/memory.js';
import { isRateLevel, rateOf } from '../world/solver.js';
import type {
  Cell,
  FieldDescriptor,
  FieldUse,
  Port,
  RateLevel,
  Region,
  Solver,
  SolverHost,
  StepContext,
} from '../world/solver.js';

import { granularMpmError } from './errors.js';
import { type GranularContact, GranularContacts } from './contact.js';
export type { GranularContact } from './contact.js';
import { GranularLayer, type LayerRaster } from './layer.js';
import { GranularWake, type WakeKernel } from './wake.js';
import { GranularThreads, MAX_GRANULAR_THREADS, startGranularWorker } from './threads.js';
export { convexSlices, hullPlanes } from './contact.js';

const GRID_WORDS = 6;
/** The kernel's status for a scatter that would fill the sparse page past half (`GROW` in grid.rs). */
const GROW = -5;
const MODEL_WORDS = 21;
const POINT_BYTES = 29 * 8;
const ZERO: Vec3 = [0, 0, 0];
const EYE = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Layout version of the granular MPM sample records. */
export const GRANULAR_MPM_LAYOUT = 2;
/** f64 values per material point. Position, velocity, two column-major tensors, mass, rest volume, log plastic volume, material index, cumulative plastic shear strain. */
export const GRANULAR_MPM_WORDS = POINT_BYTES / 8;

/** Dense, dry granular friction measured in an independent material test. */
export interface GranularInertialRheology {
  /** Characteristic grain diameter in metres. */
  readonly grainDiameter: number;
  /** True grain density in kg/m³. The material density describes the bulk packing. */
  readonly grainDensity: number;
  /** Low-rate stress ratio μs. */
  readonly staticFriction: number;
  /** High-rate stress ratio μ2, greater than staticFriction. */
  readonly highRateFriction: number;
  /** Inertial number at the midpoint of the two stress ratios. */
  readonly referenceInertialNumber: number;
}

/**
 * Undrained clay: total-stress von Mises (Tresca in shear) with undrained strength su = (strength + strengthGradient *
 * depth below the mudline) * (1 + rateCoefficient log10(rate / referenceRate)) * (remoulded + (1 - remoulded)
 * e^(-3ξ/ductility)), ξ the cumulative plastic shear strain (Einav and Randolph 2005). Mean tension past tensionCutoff is cut.
 */
export interface UndrainedClay {
  /** Intact undrained shear strength at the mudline in Pa. */
  readonly strength: number;
  /** Strength rise with depth below the mudline in Pa/m. Default 0. */
  readonly strengthGradient?: number;
  /** Mudline elevation in the solver cell, metres. Default 0. */
  readonly mudline?: number;
  /** Strength rise per tenfold shear rate above referenceRate. Default 0, rate independent. */
  readonly rateCoefficient?: number;
  /** Shear rate in 1/s at which `strength` was measured. Default 1e-5. */
  readonly referenceRate?: number;
  /** Fully remoulded over intact strength, the inverse sensitivity, in (0, 1]. Default 1, no remoulding. */
  readonly remoulded?: number;
  /** Cumulative plastic shear strain for 95% of the remoulding. Default 10. */
  readonly ductility?: number;
  /**
   * Mean tensile stress in Pa past which the clay parts (its volumetric strain is cut there, its shear strength kept).
   * The stresses are excess over the ambient water pressure, so on a deep bed the ambient pressure is the natural
   * cutoff. Default Infinity: pure total-stress Tresca, which never parts.
   */
  readonly tensionCutoff?: number;
}

/**
 * A granular material for the MPM solver: sand, snow or undrained clay with optional density in kg/m³, Young modulus in Pa,
 * Poisson ratio, friction angle in radians, cohesion in Pa and inertial rheology. Defaults depend on the kind.
 */
export interface GranularMaterial {
  /** Frictional granular continuum, cohesive compressible snow or undrained clay. Default 'sand'. */
  readonly kind?: 'sand' | 'snow' | 'clay';
  /** Rest bulk density in kg/m³. Default 1600 for sand, 400 for snow or 1700 for clay. */
  readonly density?: number;
  /** Young modulus in Pa. Default 110000 for sand, 140000 for snow or 300 times the mudline strength for clay. */
  readonly young?: number;
  /** Poisson ratio from 0 to 0.49. Default 0.2, or 0.45 for clay. */
  readonly poisson?: number;
  /** Internal friction angle in radians. Default 34°. Applies to sand. */
  readonly frictionAngle?: number;
  /** Cohesion in Pa, default 0. Applies to sand. */
  readonly cohesion?: number;
  /** Enable implicit μ(I) friction for dry sand. Omitting this uses rate-independent Drucker–Prager. */
  readonly inertial?: GranularInertialRheology;
  /** Snow compression yield strain. Default 0.025. */
  readonly compressiveYield?: number;
  /** Snow tensile yield strain. Default 0.0075. */
  readonly tensileYield?: number;
  /** Snow plastic hardening coefficient, default 10. */
  readonly hardening?: number;
  /** The undrained strength of a clay. Required for kind 'clay'. */
  readonly clay?: UndrainedClay;
  /** Pore water density in kg/m³: the material then weighs its submerged weight. Default 0, dry. */
  readonly waterDensity?: number;
}

/**
 * One material point: rest position in metres, undeformed volume in m³, initial velocity in m/s (default zero)
 * and the material table index (default 0).
 */
export interface GranularPoint {
  /** Rest position in the world cell, metres. */
  readonly position: Vec3;
  /** Undeformed material volume in m³. */
  readonly volume: number;
  /** Initial velocity in m/s. Default zero. */
  readonly velocity?: Vec3;
  /** Material table index. Default 0. */
  readonly material?: number;
}

/**
 * What the granular MPM solver is made from: the points, the material table (default one sand), grid spacing in
 * metres (default 0.08), rate level, speed margin in m/s (default 3), the APIC or PIC transfer (default 'apic')
 * and optional terrain bed surfaces.
 */
export interface GranularMpmParams {
  readonly points: readonly GranularPoint[];
  /** Defaults to one sand material. */
  readonly materials?: readonly GranularMaterial[];
  /** Sparse grid spacing in metres. Default 0.08. */
  readonly spacing?: number;
  /** World clock level. Defaults to the first stable level for the initial points and speed margin. */
  readonly rate?: RateLevel;
  /** Expected extra particle travel speed in m/s used to choose the automatic clock, default 3. */
  readonly speedMargin?: number;
  /** APIC preserves affine velocity; PIC is more dissipative. Default 'apic'. */
  readonly transfer?: 'apic' | 'pic';
  /** Optional registered terrain bed sampler for passive grid contact. */
  readonly bed?: Bed;
  /** Optional receiving terrain surface, separate from the contact bed or floor. Enable with projectBed at load. */
  readonly bedSurface?: Bed;
  /** Half-depth of the bed's water-driven active layer, metres. Defaults to the grid spacing. */
  readonly wakeDepth?: number;
  /** Share of impinging impulse converted to resolved bed shear. Defaults to 0.05. */
  readonly wakeFraction?: number;
  /** Horizontal contact elevation in metres if no terrain field is supplied. Omit for an open domain. */
  readonly floor?: number;
  /** Grid-ground Coulomb coefficient, default 0.55. */
  readonly groundFriction?: number;
  /** World floating-origin cell length in metres. Default 4096. */
  readonly cellSize?: number;
  /** Rigid shapes in two-way contact with the material: rigid body rows (load with `bodies: true`) or kinematic shapes. */
  readonly contacts?: readonly GranularContact[];
}

/**
 * Options for loading the granular MPM solver: its ID (default 'granular-mpm'), whether to publish bed changes
 * (default false), whether to receive swimming wake impulses (default false) and an `AbortSignal`.
 */
export interface GranularMpmLoadOptions {
  /** Solver registry ID. Default 'granular-mpm'. */
  readonly id?: string;
  /** Publish material volume changes to the bedChange field. Default false. */
  readonly projectBed?: boolean;
  /** Receive real swimming wake impulses in the material layer. Also enable projectBed. Default false. */
  readonly bedWakes?: boolean;
  /** Read rigid `bodies` and hold the contact reaction on them through `bodyForces`. Default false. */
  readonly bodies?: boolean;
  /**
   * Threads to step on, this one included. Above 1 the point passes run on `threads - 1` workers over the world's
   * shared memory (`worldMemory(true)`, cross-origin isolated in a page) and give the one-thread bits. Default 1.
   */
  readonly threads?: number;
  readonly signal?: AbortSignal;
}

/**
 * One material point read back from the granular MPM solver: position in metres, velocity in m/s, mass,
 * reference volume, log plastic volume and material index.
 */
export interface GranularMpmSample {
  readonly position: Vec3;
  readonly velocity: Vec3;
  readonly mass: number;
  readonly referenceVolume: number;
  readonly logPlasticVolume: number;
  readonly material: number;
  /** Cumulative plastic engineering shear strain (undrained clay). */
  readonly plasticShear: number;
}

type Native = {
  readonly __stack_pointer: WebAssembly.Global;
  mpm_layer: LayerRaster;
  mpm_wake: WakeKernel;
  mpm_scatter(
    points: number,
    count: number,
    models: number,
    modelCount: number,
    nodes: number,
    slots: number,
    active: number,
    control: number,
    dt: number,
    kicks: number,
    driven: number,
  ): number;
  mpm_move(
    points: number,
    next: number,
    count: number,
    models: number,
    modelCount: number,
    nodes: number,
    slots: number,
    active: number,
    used: number,
    planes: number,
    control: number,
    dt: number,
    shapes: number,
    shapeCount: number,
    impulses: number,
    faces: number,
    faceCount: number,
  ): number;
  mpm_grid(
    nodes: number,
    slots: number,
    active: number,
    used: number,
    planes: number,
    control: number,
    dt: number,
    shapes: number,
    shapeCount: number,
    impulses: number,
    faces: number,
    faceCount: number,
  ): number;
  mpm_compact(active: number, slots: number, parts: number, counts: number): number;
  mpm_part(job: number, thread: number, threads: number): void;
  mpm_clear(nodes: number, slots: number, active: number, used: number): void;
};

function invalid(message: string): never {
  throw granularMpmError(message);
}

function inRange(value: number, name: string, min: number, max = Infinity): number {
  if (!Number.isFinite(value) || value < min || value > max) invalid(`Pass a finite ${name} in [${min}, ${max}].`);
  return value;
}

function positive(value: number, name: string): number {
  if (!(value > 0 && Number.isFinite(value))) invalid(`Pass a finite positive ${name}.`);
  return value;
}

function tension(value: number): number {
  if (!(value >= 0) || Number.isNaN(value)) invalid('Pass a nonnegative tension cutoff in Pa, or Infinity.');
  return value;
}

function vec(value: Vec3): Vec3 {
  if (value?.length !== 3 || !Number.isFinite(value[0]) || !Number.isFinite(value[1]) || !Number.isFinite(value[2]))
    invalid('Pass three finite vector coordinates.');
  return value;
}

function xyz(values: Float64Array, at: number): Vec3 {
  return [values[at]!, values[at + 1]!, values[at + 2]!];
}

function material(data: GranularMaterial) {
  if (!data || typeof data !== 'object') invalid('Supply a settings object for every granular material.');
  const kind = data.kind ?? 'sand';
  if (kind !== 'sand' && kind !== 'snow' && kind !== 'clay')
    invalid('Choose sand, snow or clay for the constitutive model.');
  const snow = kind === 'snow';
  const isClay = kind === 'clay';
  const clay = data.clay;
  if (isClay !== Boolean(clay)) invalid('Give the undrained strength with kind clay, and only with it.');
  const su = isClay ? positive(clay!.strength, 'undrained strength') : 0;
  const density = positive(data.density ?? (snow ? 400 : isClay ? 1700 : 1600), 'bulk density');
  const young = positive(data.young ?? (snow ? 140000 : isClay ? 300 * su : 110000), 'Young modulus');
  const poisson = inRange(data.poisson ?? (isClay ? 0.45 : 0.2), 'Poisson ratio', 0, 0.49);
  const water = inRange(data.waterDensity ?? 0, 'pore water density', 0);
  if (water >= density) invalid('Use a pore water density below the bulk density.');
  const shear = young / (2 * (1 + poisson));
  const lambda = (young * poisson) / ((1 + poisson) * (1 - 2 * poisson));
  const theta = positive(data.frictionAngle ?? (34 * Math.PI) / 180, 'internal friction angle');
  if (theta >= Math.PI / 2) invalid('Use an internal friction angle below π/2.');
  const sine = sin(theta);
  const alpha = (Math.sqrt(2 / 3) * 2 * sine) / (3 - sine);
  const cohesion = inRange(data.cohesion ?? 0, 'cohesion', 0);
  let inertialScale = 0;
  let staticFriction = 0;
  let frictionRange = 0;
  if (data.inertial) {
    if (snow || isClay || cohesion > 0) invalid('Use inertial friction on dry sand with zero cohesion.');
    const settings = data.inertial;
    const diameter = positive(settings.grainDiameter, 'grain diameter');
    const grainDensity = positive(settings.grainDensity, 'grain density');
    const reference = positive(settings.referenceInertialNumber, 'reference inertial number');
    staticFriction = inRange(settings.staticFriction, 'static friction ratio', 0);
    frictionRange = positive(settings.highRateFriction - staticFriction, 'increase in friction at high rates');
    if (grainDensity < density) invalid('Use a true grain density at least as large as the bulk density.');
    inertialScale = positive(reference / Math.sqrt(grainDensity) / diameter, 'inertial scale');
  }
  const values = [
    shear,
    lambda,
    alpha,
    cohesion,
    Number(snow),
    inRange(data.compressiveYield ?? 0.025, 'compressive yield strain', 0, 0.99),
    inRange(data.tensileYield ?? 0.0075, 'tensile yield strain', 0),
    inRange(data.hardening ?? 10, 'hardening coefficient', 0),
    staticFriction,
    frictionRange,
    inertialScale,
    Number(isClay),
    su,
    isClay ? inRange(clay!.strengthGradient ?? 0, 'strength gradient', 0) : 0,
    isClay ? inRange(clay!.mudline ?? 0, 'mudline elevation', -Infinity) : 0,
    isClay ? inRange(clay!.rateCoefficient ?? 0, 'rate coefficient', 0) : 0,
    isClay ? positive(clay!.referenceRate ?? 1e-5, 'reference shear rate') : 0,
    isClay ? inRange(clay!.remoulded ?? 1, 'remoulded strength ratio', Number.MIN_VALUE, 1) : 1,
    isClay ? positive(clay!.ductility ?? 10, 'remoulding ductility') : 0,
    water / density,
    isClay ? tension(clay!.tensionCutoff ?? Infinity) : 0,
  ];
  return { values, density, speed: Math.sqrt((2 * shear + lambda) / density) };
}

async function compile(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
  signal?.throwIfAborted();
  try {
    if (url.protocol === 'file:') {
      url.search = '';
      const fs = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
      return await WebAssembly.compile(await readFile(url, { signal }));
    }
    const response = await fetch(url, { signal });
    if (!response.ok) invalid(`Serve the granular MPM asset. The request returned HTTP ${response.status}.`);
    if (response.headers.get('content-type')?.split(';')[0] === 'application/wasm')
      return await WebAssembly.compileStreaming(response);
    return await WebAssembly.compile(await response.arrayBuffer());
  } catch (cause) {
    signal?.throwIfAborted();
    throw granularMpmError('Use a Wasm SIMD runtime and serve the optional granular MPM module.', 'failed', cause);
  }
}

/** Sparse, three-dimensional MLS material point solver for frictional sand and compressible snow. */
export class GranularMpmSolver implements Solver<GranularMpmParams> {
  readonly field: FieldDescriptor;
  private host!: SolverHost;
  private native!: Native;
  private points!: Region;
  private next!: Region;
  private models!: Region;
  private nodes!: Region;
  private active!: Region;
  private planes!: Region;
  private control!: Region;
  private work!: Region;
  private pointCount = 0;
  private modelCount = 0;
  /** Whether any material is undrained clay, whose volume the step averages over the grid against locking. */
  private averagesVolume = false;
  private slots = 1;
  private rate: RateLevel = 0;
  private spacing = 0.08;
  private stepping = false;
  private cellSize = 4096;
  private floor: number | undefined;
  private bed: Bed | undefined;
  private layer?: GranularLayer;
  private wake?: GranularWake;
  private contacts?: GranularContacts;
  private threaded?: GranularThreads;

  private constructor(
    readonly id: string,
    private readonly plain: WebAssembly.Module,
    private readonly shared: WebAssembly.Module | undefined,
    private readonly projectBed: boolean,
    private readonly bedWakes: boolean,
    private readonly bodies: boolean,
    private readonly workers: Awaited<ReturnType<typeof startGranularWorker>>[] = [],
  ) {
    this.field = {
      name: `${id}:materialPoints`,
      kind: 'particleSet',
      centring: 'particle',
      quantity:
        'position, velocity, affine velocity, elastic deformation, mass, rest volume, log plastic volume, material',
      unit: 'm, m/s, 1/s, 1, kg, m³, 1, 1',
    };
  }

  static async load(options: GranularMpmLoadOptions = {}): Promise<GranularMpmSolver> {
    if (!options || typeof options !== 'object') invalid('Supply a granular MPM options object.');
    const id = options.id ?? 'granular-mpm';
    if (typeof id !== 'string' || !id.trim()) invalid('Give the granular solver a nonempty world ID.');
    const signal = options.signal;
    const threads = options.threads ?? 1;
    if (!Number.isInteger(threads) || threads < 1 || threads > MAX_GRANULAR_THREADS)
      invalid(`Choose a whole number of granular threads from 1 to ${MAX_GRANULAR_THREADS}.`);
    if (threads > 1 && !canShareMemory())
      invalid(
        'Granular threads need a SharedArrayBuffer: serve the page cross-origin isolated (COOP and COEP headers) or pass threads: 1.',
      );
    const [plain, shared] = await Promise.all([
      compile(new URL(/* @vite-ignore */ './granular-mpm-kernel.wasm?no-inline', import.meta.url), signal),
      canShareMemory()
        ? compile(new URL(/* @vite-ignore */ './granular-mpm-kernel-shared.wasm?no-inline', import.meta.url), signal)
        : undefined,
    ]);
    signal?.throwIfAborted();
    const workers = await Promise.all(Array.from({ length: threads - 1 }, startGranularWorker));
    return new GranularMpmSolver(
      id,
      plain,
      shared,
      options.projectBed ?? false,
      options.bedWakes ?? false,
      options.bodies ?? false,
      workers,
    );
  }

  describe() {
    const fields: FieldUse[] = [{ field: this.field, access: 'write' }];
    if (this.projectBed) fields.push({ field: BED_CHANGE_FIELD, access: 'accumulate' });
    if (this.bedWakes) fields.push({ field: SWIM_WAKE_FIELD, access: 'read' });
    if (this.bodies)
      fields.push({ field: BODIES_FIELD, access: 'read' }, { field: BODY_FORCES_FIELD, access: 'accumulate' });
    return { id: this.id, rate: 0 as const, stableRate: () => this.rate, fields };
  }

  init(host: SolverHost, params: GranularMpmParams): void {
    if (this.host) invalid('Load a fresh granular solver for another world.');
    const allocations: Region[] = [];
    const stagingHost: SolverHost = {
      ...host,
      get cell() {
        return host.cell;
      },
      allocate(...args) {
        const region = host.allocate(...args);
        allocations.push(region);
        return region;
      },
    };
    try {
      this.install(stagingHost, params);
      allocations.length = 0;
      this.host = host;
    } catch (cause) {
      for (const region of allocations.reverse()) host.free(region);
      this.layer = undefined;
      this.wake = undefined;
      this.contacts = undefined;
      if (cause instanceof MargoError) throw cause;
      throw granularMpmError(
        'Use worldMemory() and finite material and bed settings within the granular arena size.',
        'state',
        cause,
      );
    }
  }

  private install(host: SolverHost, params: GranularMpmParams): void {
    if (!Array.isArray(params?.points) || !params.points.length)
      invalid('Supply at least one granular material point.');
    const materials = params.materials ?? [{}];
    if (!Array.isArray(materials)) invalid('Supply the granular materials as an array.');
    const data = materials.map(material);
    if (!data.length) invalid('Supply at least one granular material.');
    const transfer = params.transfer ?? 'apic';
    if (transfer !== 'apic' && transfer !== 'pic') invalid('Select APIC or PIC particle transfer.');
    this.spacing = positive(params.spacing ?? 0.08, 'grid spacing');
    this.cellSize = positive(params.cellSize ?? 4096, 'origin cell length');
    this.floor = params.floor === undefined ? undefined : inRange(params.floor, 'horizontal floor', -Infinity);
    this.bed = params.bed;
    if (this.projectBed !== Boolean(params.bedSurface))
      invalid('Set projectBed and supply the receiving bedSurface together.');
    if (this.bedWakes && !params.bedSurface)
      invalid('Enable bed projection and supply a bedSurface when receiving swim wakes.');
    if (params.bedSurface && params.bedSurface === params.bed)
      invalid('Use the receiving surface for deposition and a separate bed or floor for support.');
    this.pointCount = params.points.length;
    this.modelCount = data.length;
    this.averagesVolume = materials.some((material) => material.kind === 'clay');
    // The sparse page starts at twice the points (a packed bed occupies about one node per point or fewer) and grows
    // by four whenever a scatter would pass half load, up to twice the most nodes the points can touch. Node sums and
    // the active order are the same at any page size, so growing never changes a result.
    this.slots = 64;
    while (this.slots < 2 * this.pointCount) this.slots *= 2;
    const bytes = this.slots * ((GRID_WORDS + 2) * 8 + 2) + this.pointCount * POINT_BYTES * 2;
    if (!Number.isSafeInteger(bytes) || bytes + STACK_BYTES >= MAX_MEMORY_PAGES * 65536)
      invalid('Reduce the number of points or partition the granular domain into cells.');
    const wave = data.reduce((max, value) => Math.max(max, value.speed), 0);
    const speed = params.points.reduce((max, value) => {
      if (!value || typeof value !== 'object') invalid('Supply a position and volume for each granular point.');
      return Math.max(max, hypot(...vec(value.velocity ?? ZERO)));
    }, 0);
    const margin = inRange(params.speedMargin ?? 3, 'speed margin', 0);
    let level = 0;
    while (level <= 7 && wave + speed + margin > 0.4 * this.spacing * (60 * (1 << level))) level++;
    const rate = params.rate ?? level;
    if (!isRateLevel(rate) || wave + speed > 0.4 * this.spacing * rateOf(rate))
      invalid(
        'Increase the rate level or spacing or lower the stiffness and initial speed to satisfy the elastic CFL bound.',
      );
    this.rate = rate;
    const shared = typeof SharedArrayBuffer !== 'undefined' && host.memory.buffer instanceof SharedArrayBuffer;
    const wasm = shared ? this.shared : this.plain;
    if (!wasm) invalid('Load the shared granular MPM module or use a plain-memory world.');
    if (this.workers.length && !shared)
      invalid('Step a threaded granular solver in a shared world memory: worldMemory(true).');
    const area = (name: string, count: number) => host.allocate(name, count * 8, 'f64', GRANULAR_MPM_LAYOUT);
    const stack = host.allocate('granular-mpm-stack', STACK_BYTES + 8, 'u8', GRANULAR_MPM_LAYOUT);
    this.points = area('granular-mpm-points', this.pointCount * GRANULAR_MPM_WORDS);
    this.next = area('granular-mpm-trial-points', this.pointCount * GRANULAR_MPM_WORDS);
    this.models = area('granular-mpm-materials', this.modelCount * MODEL_WORDS);
    this.nodes = area('granular-mpm-grid', this.slots * GRID_WORDS);
    this.active = host.allocate('granular-mpm-occupied-nodes', (this.slots / 2) * 4, 'i32', GRANULAR_MPM_LAYOUT);
    this.planes = area('granular-mpm-contact-planes', (this.slots / 2) * 4);
    this.control = area('granular-mpm-control', 6);
    this.work = area('granular-mpm-last-work', 1);
    this.native = new WebAssembly.Instance(wasm, { env: { memory: host.memory } }).exports as Native;
    if (
      !(this.native.__stack_pointer instanceof WebAssembly.Global) ||
      [
        this.native.mpm_scatter,
        this.native.mpm_move,
        this.native.mpm_layer,
        this.native.mpm_wake,
        this.native.mpm_clear,
        this.native.mpm_grid,
        this.native.mpm_compact,
        this.native.mpm_part,
      ].some((entry) => typeof entry !== 'function')
    )
      invalid('Rebuild both granular MPM module variants with the world stack export.');
    if (params.bedSurface)
      this.layer = new GranularLayer(host, params.bedSurface, this.cellSize, this.native.mpm_layer);
    if (this.bedWakes && params.bedSurface)
      this.wake = new GranularWake(
        host,
        params.bedSurface,
        positive(params.wakeDepth ?? this.spacing, 'active wake depth'),
        inRange(params.wakeFraction ?? 0.05, 'wake impulse fraction', 0, 1),
        this.cellSize,
        this.pointCount,
        this.native.mpm_wake,
      );
    if (params.contacts !== undefined && !Array.isArray(params.contacts)) invalid('Supply the contacts as an array.');
    if (params.contacts?.length || this.bodies)
      this.contacts = new GranularContacts(host, params.contacts ?? [], this.id, this.cellSize, this.bodies);
    this.native.__stack_pointer.value = (stack.byteOffset + stack.byteLength) & ~15;
    if (this.workers.length)
      this.threaded = new GranularThreads(
        host,
        this.workers,
        wasm,
        this.native.mpm_part,
        this.workers.length + 1,
        this.pointCount,
      );
    const words = (region: Region) => regionWords(host.memory, region) as Float64Array;
    words(this.control).set([
      ...host.gravity,
      this.spacing,
      inRange(params.groundFriction ?? 0.55, 'ground friction', 0),
      Number(transfer === 'apic'),
    ]);
    const rows = words(this.points);
    const models = words(this.models);
    for (const [index, model] of data.entries()) models.set(model.values, index * MODEL_WORDS);
    for (const [index, point] of params.points.entries()) {
      if (!point || typeof point !== 'object') invalid('Supply a position and volume for each granular point.');
      const materialId = point.material ?? 0;
      const selected = data[materialId];
      if (!Number.isInteger(materialId) || !selected)
        invalid('Choose an existing material table index for each point.');
      const volume = positive(point.volume, 'reference point volume');
      rows.set(
        [
          ...vec(point.position),
          ...vec(point.velocity ?? ZERO),
          ...Array<number>(9).fill(0),
          ...EYE,
          positive(volume * selected.density, 'point mass'),
          volume,
          0,
          materialId,
          0,
        ],
        index * GRANULAR_MPM_WORDS,
      );
    }
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }

  private terrain(used: number, cell: Cell): void {
    const bed = this.bed;
    let planes = this.words(this.planes);
    if (!bed) {
      const floor = this.floor;
      for (let i = 0; i < used; i++) planes.set([0, floor === undefined ? 0 : 1, 0, floor ?? 0], i * 4);
      return;
    }
    const memory = this.host.memory;
    let buffer = memory.buffer;
    let nodes = new Int32Array(buffer, this.nodes.byteOffset, this.nodes.byteLength / 4);
    let active = new Uint32Array(buffer, this.active.byteOffset, used);
    const offset = cell.map((coord, i) => (coord - bed.cell[i]!) * this.cellSize);
    if (!offset.every(Number.isFinite)) invalid('Use compatible bed and granular cell origins.');
    const reuse: BedSample = { elevation: 0, normal: [0, 1, 0] };
    for (let i = 0; i < used; i++) {
      const at = active[i]! * GRID_WORDS * 2;
      const x = nodes[at]! * this.spacing;
      const z = nodes[at + 2]! * this.spacing;
      const bedX = x + offset[0]!;
      const bedZ = z + offset[2]!;
      if (!Number.isFinite(bedX) || !Number.isFinite(bedZ)) invalid('Sample finite coordinates in the support bed.');
      const ground = bed.sample(bedX, bedZ, reuse);
      if (!ground) invalid('Return the elevation and normal from the granular bed sampler.');
      const [nx, ny, nz] = vec(ground.normal);
      const length = positive(hypot(nx, ny, nz), 'ground normal length');
      const elevation = inRange(ground.elevation, 'ground elevation', -Infinity) - offset[1]!;
      const distance = (nx * x + ny * elevation + nz * z) / length;
      if (!Number.isFinite(distance)) invalid('Use a finite bed contact plane near the granular cell origin.');
      if (memory.buffer !== buffer) {
        buffer = memory.buffer;
        nodes = new Int32Array(buffer, this.nodes.byteOffset, this.nodes.byteLength / 4);
        active = new Uint32Array(buffer, this.active.byteOffset, used);
        planes = this.words(this.planes);
      }
      planes.set([nx / length, ny / length, nz / length, distance], 4 * i);
    }
  }

  step(context: StepContext, dt: number): void {
    if (!this.host) invalid('Add the granular MPM solver to a PhysicsWorld before the first step.');
    if (this.stepping) invalid('Finish the current granular step before advancing the world from a bed sampler.');
    this.stepping = true;
    try {
      this.advance(context, dt);
    } finally {
      this.stepping = false;
    }
  }

  /** Grows the sparse page and its ground planes by four after a scatter that would pass half load. */
  private grow(): boolean {
    let most = 64;
    while (most < 2 * 27 * this.pointCount) most *= 2;
    if (this.slots >= most) return false;
    this.slots = Math.min(4 * this.slots, most);
    this.host.free(this.nodes);
    this.host.free(this.planes);
    this.host.free(this.active);
    this.active = this.host.allocate('granular-mpm-occupied-nodes', (this.slots / 2) * 4, 'i32', GRANULAR_MPM_LAYOUT);
    this.nodes = this.host.allocate('granular-mpm-grid', this.slots * GRID_WORDS * 8, 'f64', GRANULAR_MPM_LAYOUT);
    this.planes = this.host.allocate(
      'granular-mpm-contact-planes',
      (this.slots / 2) * 4 * 8,
      'f64',
      GRANULAR_MPM_LAYOUT,
    );
    return true;
  }

  private advance(context: StepContext, dt: number): void {
    const point = this.points.byteOffset,
      model = this.models.byteOffset;
    const delivered = this.wake?.prepare(context, this.points, this.pointCount);
    const kicks = this.wake?.kicks.byteOffset ?? this.control.byteOffset;
    const pass = {
      points: point,
      next: this.next.byteOffset,
      count: this.pointCount,
      models: model,
      modelCount: this.modelCount,
      nodes: 0,
      slots: 0,
      control: this.control.byteOffset,
      dt,
      kicks,
      driven: Number(this.wake !== undefined),
    };
    if (this.threaded) this.check(this.threaded.run(1, pass));
    let used: number;
    do {
      pass.nodes = this.nodes.byteOffset;
      pass.slots = this.slots;
      used = this.threaded
        ? this.threaded.deposit(pass, this.active.byteOffset, this.native.mpm_compact)
        : this.native.mpm_scatter(
            point,
            this.pointCount,
            model,
            this.modelCount,
            this.nodes.byteOffset,
            this.slots,
            this.active.byteOffset,
            this.control.byteOffset,
            dt,
            kicks,
            pass.driven,
          );
    } while (used === GROW && this.grow());
    this.check(used);
    const node = this.nodes.byteOffset,
      list = this.active.byteOffset;
    try {
      this.terrain(used, context.cell);
      this.contacts?.prepare(context, context.cell);
      const shapes = this.contacts?.shapes.byteOffset ?? this.control.byteOffset,
        shapeCount = this.contacts?.count ?? 0,
        impulses = this.contacts?.impulses.byteOffset ?? this.work.byteOffset,
        faces = this.contacts?.faces.byteOffset ?? this.control.byteOffset,
        faceCount = this.contacts?.faceCount ?? 0;
      if (this.threaded) {
        this.check(
          this.native.mpm_grid(
            node,
            this.slots,
            list,
            used,
            this.planes.byteOffset,
            this.control.byteOffset,
            dt,
            shapes,
            shapeCount,
            impulses,
            faces,
            faceCount,
          ),
        );
        // Trial points, then undrained clay's volume averaging over the grid (pass 4), then the stress update.
        this.check(this.threaded.run(3, pass));
        if (this.averagesVolume) this.check(this.threaded.run(4, pass));
        this.check(this.threaded.run(5, pass));
      } else
        this.check(
          this.native.mpm_move(
            point,
            this.next.byteOffset,
            this.pointCount,
            model,
            this.modelCount,
            node,
            this.slots,
            list,
            used,
            this.planes.byteOffset,
            this.control.byteOffset,
            dt,
            shapes,
            shapeCount,
            impulses,
            faces,
            faceCount,
          ),
        );
      const baseline = this.layer?.prepare(this.points, this.next, this.pointCount, context.cell);
      this.words(this.points).set(this.words(this.next));
      if (baseline) this.layer!.commit(baseline);
      if (delivered) this.wake?.commit(delivered);
      this.contacts?.commit(dt);
      this.words(this.work)[0] = used;
    } finally {
      this.native.mpm_clear(node, this.slots, list, used);
    }
  }

  private check(result: number): void {
    if (result === -1)
      invalid(
        'Raise the clock level or spacing, or reduce material stiffness and velocity to satisfy the elastic CFL bound.',
      );
    if (result === -2)
      invalid('Recenter the granular world cell or increase its grid spacing to keep integer nodes in range.');
    if (result === -3)
      invalid('Use a higher clock level or lower the applied strain rate to keep deformation orientation positive.');
    if (result < 0) invalid('Use representable finite material, particle and contact values near the world cell.');
  }

  exportPorts(tick: number): readonly Port[] {
    const ports = [{ field: this.field.name, region: this.points, tick, cell: this.host.cell }];
    if (this.layer) ports.push(this.layer.port(tick));
    if (this.contacts) ports.push(...this.contacts.ports(tick, this.host.cell));
    return ports;
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return [
      this.points,
      this.work,
      ...(this.layer?.regions() ?? []),
      ...(this.wake ? [this.wake.ledger] : []),
      ...(this.contacts?.regions() ?? []),
    ];
  }

  extraState(): readonly Region[] {
    return [];
  }

  sample(index: number): GranularMpmSample {
    if (!Number.isInteger(index) || index < 0 || index >= this.pointCount)
      invalid('Choose an existing granular point index.');
    const at = index * GRANULAR_MPM_WORDS;
    const data = this.words(this.points);
    return {
      position: xyz(data, at),
      velocity: xyz(data, at + 3),
      mass: data[at + 24]!,
      referenceVolume: data[at + 25]!,
      logPlasticVolume: data[at + 26]!,
      material: data[at + 27]!,
      plasticShear: data[at + 28]!,
    };
  }

  /** Impulse contact `index` took from the material over the last step (`last`) and since the start (`total`), N s. */
  contactImpulse(index: number): { last: { linear: Vec3; angular: Vec3 }; total: { linear: Vec3; angular: Vec3 } } {
    if (!this.contacts) invalid('Give the granular solver contacts before reading their impulse.');
    return { last: this.contacts.last(index), total: this.contacts.cumulative(index) };
  }

  /** Centre of contact `index` in the solver cell at the last step, metres. */
  contactCentre(index: number): Vec3 {
    if (!this.contacts) invalid('Give the granular solver contacts before reading their pose.');
    return this.contacts.centre(index);
  }

  /** Cumulative net horizontal impulse accepted from swimming wakes, in N·s. */
  /** Threads this solver steps on, this one included. */
  get threads(): number {
    return this.workers.length + 1;
  }

  /** Ends the worker threads of a threaded solver; it cannot step afterwards. */
  dispose(): void {
    this.threaded?.dispose();
    for (const worker of this.workers.splice(0)) worker.end();
  }

  get wakeImpulse(): Vec3 {
    return this.wake?.impulse ?? [0, 0, 0];
  }

  /** Number of occupied grid nodes in the last completed step. */
  get activeNodes(): number {
    if (!this.host) invalid('Add the granular MPM solver to a PhysicsWorld before reading native work.');
    return this.words(this.work)[0]!;
  }
}
