import { MargoError } from '@margoengine/math/errors';
import { normalizeQuaternion, rotateByQuaternion } from '@margoengine/math/quat';
import { volumeBelow } from '../seakeeping/flooding.js';
import { requireWakeHullMesh } from '../seakeeping/wake-mesh.js';
import type { HullMesh, Vec3 } from '../seakeeping/wetted.js';
import { closedSurface, meshVolume, weldMesh } from '../soft-volume.js';
import { regionWords } from '../world/memory.js';
import { rateOf } from '../world/solver.js';
import type {
  Cell,
  FieldDescriptor,
  Port,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from '../world/solver.js';
import { BODIES_FIELD, BODY_WORDS } from '../world/solvers/rigid.js';
import { SUBMERGED_WAKE_LAYOUT, SUBMERGED_WAKE_QUANTITY, type SubmergedWakeSource } from './submerged-wake.js';
import { WAKE_SOURCE_LAYOUT, WAKE_SOURCE_WORDS, type WakeParams } from './wake.js';
import { WAKE_SOURCE_BAND, type WakeHeaveResonance, wakeSourceDepth } from './wake-source-depth.js';

/** A compact displacement shape attached to a persistent dynamic rigid row. */
export interface WakeDisplacementBody {
  readonly row: number;
  /** Analytic sphere radius in metres, or a closed outward indexed mesh in local metres. */
  readonly shape: { readonly sphere: number } | { readonly mesh: HullMesh };
  /** Shape origin relative to the rigid pose in body-local metres. Default [0, 0, 0]. */
  readonly centre?: Vec3;
  /**
   * The body's own heave radiation, as `displacing` (`@margoengine/physics/loads`) gives it for a body `floating`
   * gave radiation: the fraction of the shape under still water and its radiation kernel's resonances along the
   * vertical. A submerged source places the displaced water by it ({@link wakeSourceDepth}).
   */
  readonly radiation?: { readonly immersion: number; readonly heave: readonly WakeHeaveResonance[] };
}

/** Grid and compact bodies for a {@link WakeBodySource}. */
export interface WakeBodySourceParams {
  /** Persistent dynamic rows and their displacement geometry. */
  readonly bodies: readonly WakeDisplacementBody[];
  /** Use the receiving wake's cells, cellSize and centre. Keep nonzero source discs wholly inside this rectangle. */
  readonly grid: Pick<WakeParams, 'cells' | 'cellSize' | 'centre'>;
  /** The receiving wake's still-water depth, m (default Infinity): a submerged source places its water by it. */
  readonly depth?: number;
  /** The receiving wake's water density, kg/m³ (default 1025), for a submerged source. */
  readonly density?: number;
  /** Local water elevation in metres from the source's cell, default still water at y = 0. */
  readonly elevation?: (x: number, z: number, time: number) => number;
}

interface Displacement {
  readonly row: number;
  readonly centre: Vec3;
  readonly extent: number;
  readonly volume: number;
  readonly radiation?: WakeDisplacementBody['radiation'];
  readonly mesh?: HullMesh;
}

const PI = 3.141592653589793;
const F64 = Float64Array.BYTES_PER_ELEMENT;
const F32 = Float32Array.BYTES_PER_ELEMENT;
const BODY_LAYOUT = 2;
const POSE_MOVING = 23;
const POSE_WORDS = 7;
const failure = (fix: string): MargoError =>
  new MargoError('state', `${fix} See https://margoengine.com/errors#physics-wake`);

function bindBody(body: WakeDisplacementBody): Displacement {
  if (!body || typeof body !== 'object') throw failure('Provide a compact displacement shape for each rigid row.');
  const { row, centre = [0, 0, 0], shape, radiation } = body;
  if (
    radiation !== undefined &&
    !(
      radiation.immersion > 0 &&
      radiation.immersion < 1 &&
      Array.isArray(radiation.heave) &&
      radiation.heave.every(
        (mode) => mode?.frequency > 0 && mode.decayRate > 0 && mode.strength >= 0 && Number.isFinite(mode.strength),
      )
    )
  )
    throw failure('Pass the body radiation as displacing() gives it: immersion between 0 and 1 and heave resonances.');
  if (
    !Number.isSafeInteger(row) ||
    row < 0 ||
    centre?.length !== 3 ||
    ![centre[0], centre[1], centre[2]].every(Number.isFinite)
  )
    throw failure('Pass a nonnegative rigid row and finite body-local shape centre in metres.');
  const offset: Vec3 = [centre[0], centre[1], centre[2]];
  if (shape && typeof shape === 'object' && 'sphere' in shape && !('mesh' in shape)) {
    const r = shape.sphere;
    const volume = ((4 * PI) / 3) * r * r * r;
    if (!(Number.isFinite(r) && r > 0 && volume > 0 && Number.isFinite(volume)))
      throw failure('Choose a positive sphere radius in metres with finite nonzero displaced volume.');
    return { row, centre: offset, extent: r, volume, radiation };
  }
  if (!shape || typeof shape !== 'object' || !('mesh' in shape) || 'sphere' in shape)
    throw failure('Provide one compact displacement shape, either sphere radius or closed indexed mesh.');
  const { vertices, indices } = requireWakeHullMesh(shape.mesh);
  const { positions, triangles } = weldMesh(vertices, indices, 3, 0);
  if (triangles.length !== indices.length || !closedSurface(triangles))
    throw failure('Close the compact displacement mesh and pair consistently wound, noncollapsed edges.');
  const volume = meshVolume(positions, triangles);
  let extent = 0;
  for (let at = 0; at < positions.length; at += 3) {
    const x = positions[at]!;
    const y = positions[at + 1]!;
    const z = positions[at + 2]!;
    extent = Math.max(extent, Math.sqrt(x * x + y * y + z * z));
  }
  if (!(volume > 0 && Number.isFinite(volume) && extent > 0 && Number.isFinite(extent * extent * extent)))
    throw failure('Wind the closed compact displacement mesh outward and keep its size and volume finite.');
  return { row, centre: offset, extent, volume, radiation, mesh: { vertices: positions, indices: triangles } };
}

/**
 * Converts changes in compact rigid displacement into signed `SeaSource` volumes at 60 Hz. The first accepted pose
 * establishes an immersion reference. At each following pose the body is clipped against its local horizontal water
 * plane. Archimedes displacement is the volume below that plane (Journée and Massie, 2001, §2.2.2).
 * The volume enters the existing dispersive wake stencil. It represents immersion and emergence, and a moving hull
 * boundary is required for a fully submerged body or a body advancing with steady immersion. Connect the wake back
 * through a sea view read by LoadSolver if the displaced water should affect the body.
 *
 * Made `submerged`, it holds one floating body and puts its displaced water into the wake from under the surface, at
 * the depth the body's own radiation sets ({@link wakeSourceDepth}): the source of a body that also reads other
 * bodies' wakes (`bodyWakes`). Its rows go to `submergedSource`, which the receiving `WakeSolver` is made with.
 */
export class WakeBodySource implements Solver<WakeBodySourceParams> {
  readonly id: string;
  readonly sourceField: FieldDescriptor;
  private host!: SolverHost;
  private bodies!: Displacement[];
  private history!: Region;
  private sources!: Region;
  private prior!: Float64Array;
  private poses!: Float32Array;
  private trialVolume!: Float64Array;
  private trialSources!: Float64Array;
  private sampling = false;
  private elevation?: WakeBodySourceParams['elevation'];
  private readonly submergedField?: FieldDescriptor;
  private depth = 0;
  private dx = 0;
  private x0 = 0;
  private z0 = 0;
  private x1 = 0;
  private z1 = 0;

  /**
   * @param id The solver's id, default 'wakeBodies'.
   * @param submerged Feed the wake from under the surface, for one body that carries its `radiation` (default false).
   */
  constructor(id = 'wakeBodies', submerged = false) {
    if (typeof id !== 'string' || id.length === 0) throw failure('Choose a nonempty compact wake source id.');
    this.id = id;
    if (submerged)
      this.submergedField = Object.freeze({
        name: `${id}.submerged`,
        kind: 'surfaceSampleSet',
        quantity: SUBMERGED_WAKE_QUANTITY,
        unit: 'SI',
        centring: 'particle',
      });
    this.sourceField = Object.freeze({
      name: `${id}.sources`,
      kind: 'surfaceSampleSet',
      quantity: 'seaSource',
      unit: 'SI',
      centring: 'particle',
    });
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => 0,
      fields: [
        { field: BODIES_FIELD, access: 'read' },
        { field: this.submergedField ?? this.sourceField, access: 'write' },
      ],
    };
  }

  /**
   * A submerged source's field and depth bands, once added to a world: make its `WakeSolver` with it. Its body's
   * water enters through band 1.
   * @throws MargoError `state` (errors#physics-wake) before the source is added, or when it is not submerged.
   */
  get submergedSource(): SubmergedWakeSource {
    if (!this.submergedField || !this.host)
      throw failure('Make the wake source submerged and add it to a world before reading its submerged source.');
    return { field: this.submergedField, depths: [0, this.depth, this.depth * (1 + WAKE_SOURCE_BAND)] };
  }

  init(host: SolverHost, params: WakeBodySourceParams): void {
    if (this.sampling) throw failure('Keep the compact wake elevation query free of recursive solver calls.');
    if (!params) throw failure('Provide compact bodies and the receiving wake grid.');
    const { bodies, grid, elevation, depth = Infinity, density = 1025 } = params;
    if (
      !Array.isArray(bodies) ||
      !bodies.length ||
      !grid ||
      (elevation !== undefined && typeof elevation !== 'function')
    )
      throw failure(
        'Give the compact wake source at least one rigid body, the receiving grid, and optional elevation function.',
      );
    const { cells = [256, 256], cellSize = 1, centre = [0, 0] } = grid;
    if (
      cells?.length !== 2 ||
      ![cells[0], cells[1]].every((size) => Number.isSafeInteger(size) && size >= 2) ||
      centre?.length !== 2 ||
      ![centre[0], centre[1]].every(Number.isFinite) ||
      !(Number.isFinite(cellSize) && cellSize > 0 && Number.isFinite(cellSize * cellSize) && cellSize * cellSize > 0)
    )
      throw failure('Use the receiving wake’s finite two-dimensional grid with a positive cell size in metres.');
    this.dx = cellSize;
    const width = cells[0] * cellSize;
    const length = cells[1] * cellSize;
    this.x0 = centre[0] - width / 2;
    this.z0 = centre[1] - length / 2;
    this.x1 = this.x0 + width;
    this.z1 = this.z0 + length;
    if (
      ![this.x0, this.z0, this.x1, this.z1].every(Number.isFinite) ||
      this.x0 + cellSize / 2 <= this.x0 ||
      this.z0 + cellSize / 2 <= this.z0 ||
      this.x1 - cellSize / 2 >= this.x1 ||
      this.z1 - cellSize / 2 >= this.z1
    )
      throw failure('Place the receiving wake where its cell centres remain distinct in the signed origin cell.');
    this.bodies = bodies.map(bindBody).sort((a, b) => a.row - b.row);
    if (this.bodies.some((b, i, table) => i > 0 && table[i - 1]!.row === b.row))
      throw failure('List each dynamic rigid row at most once in the compact wake source.');
    if (this.submergedField) {
      const body = this.bodies[0]!,
        [gx, gy, gz] = host.gravity,
        gravity = Math.sqrt(gx * gx + gy * gy + gz * gz);
      if (this.bodies.length !== 1 || !body.radiation || !(depth > 0) || !(density > 0) || !(gravity > 0))
        throw failure(
          'A submerged wake source takes one body with its radiation (displacing() of a body floating() gave radiation), and the wake’s positive depth and density.',
        );
      // The waterplane at the still draft: where the shape displaces its floating share, and how fast that grows.
      const upright: [number, number, number, number] = [0, 0, 0, 1],
        share = body.radiation.immersion * body.volume,
        step = 1e-4 * body.extent;
      let low = -body.extent,
        high = body.extent;
      for (let n = 0; n < 50; n++) {
        const mid = (low + high) / 2;
        if (this.displaced(body, mid, upright) < share) low = mid;
        else high = mid;
      }
      const area =
          (this.displaced(body, high + step, upright) - this.displaced(body, high - step, upright)) / (2 * step),
        found = wakeSourceDepth(area, body.radiation.heave, {
          density,
          gravity,
          depth,
          cellSize,
          length: Math.max(cells[0], cells[1]) * cellSize,
          step: 1 / rateOf(0),
        });
      if (!(found !== undefined && found > 0 && Number.isFinite(found)))
        throw failure(
          'The body’s radiation has no heave damping to place its wake source by; give floating() radiation.',
        );
      this.depth = found;
    }
    this.host = host;
    this.elevation = elevation;
    const count = this.bodies.length;
    this.prior = new Float64Array(count);
    this.poses = new Float32Array(count * POSE_WORDS);
    this.trialVolume = new Float64Array(count);
    this.trialSources = new Float64Array(count * WAKE_SOURCE_WORDS);
    this.measure(host.port(BODIES_FIELD.name), host.cell);
    this.history = host.allocate(`${this.id}.displacement`, count * F64, 'f64', 1);
    this.sources = this.submergedField
      ? host.allocate(this.submergedField.name, count * WAKE_SOURCE_WORDS * F64, 'f64', SUBMERGED_WAKE_LAYOUT)
      : host.allocate(this.sourceField.name, count * WAKE_SOURCE_WORDS * F64, 'f64', WAKE_SOURCE_LAYOUT);
    this.words(this.history).set(this.trialVolume);
  }

  step({ tick, level, inputs, cell }: StepContext): void {
    if (level !== 0)
      throw failure('Step the compact wake source, rigid body and receiving wake at the 60 Hz base rate.');
    this.measure(inputs.get(BODIES_FIELD.name), cell, tick - 1);
    this.words(this.sources).set(this.trialSources);
    this.words(this.history).set(this.trialVolume);
  }

  exportPorts(tick: number): readonly Port[] {
    return [
      { field: (this.submergedField ?? this.sourceField).name, region: this.sources, tick, cell: this.host.cell },
    ];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return [this.history, this.sources];
  }

  extraState(): readonly Region[] {
    return [];
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }

  private measure(port: Port | undefined, cell: Cell, expectedTick?: number): void {
    const region = port?.region;
    const memory = region?.memory ?? this.host.memory;
    if (
      port?.field !== BODIES_FIELD.name ||
      !Number.isSafeInteger(port.tick) ||
      port.tick < -1 ||
      (expectedTick !== undefined && port.tick !== expectedTick) ||
      region?.type !== 'f32' ||
      region.layout !== BODY_LAYOUT ||
      !Number.isSafeInteger(region.byteOffset) ||
      region.byteOffset < 0 ||
      region.byteOffset % F32 !== 0 ||
      !Number.isSafeInteger(region.byteLength) ||
      region.byteLength < (1 + this.bodies.at(-1)!.row) * BODY_WORDS * F32 ||
      region.byteLength % (BODY_WORDS * F32) !== 0 ||
      !(memory instanceof WebAssembly.Memory) ||
      region.byteOffset + region.byteLength > memory.buffer.byteLength ||
      port.cell?.length !== 3 ||
      cell.some((value, axis) => value !== port.cell[axis])
    )
      throw failure(
        'Add the live RigidSolver first, share its signed cell, and step the wake source before the rigid solver at 60 Hz.',
      );
    if (this.sampling) throw failure('Keep the compact wake elevation query free of recursive solver calls.');
    const poses = regionWords(memory, region) as Float32Array;
    if (expectedTick !== undefined) this.prior.set(this.words(this.history));
    for (const [index, body] of this.bodies.entries()) {
      const start = body.row * BODY_WORDS;
      if (poses[start + POSE_MOVING] !== 1)
        throw failure('Bind each compact wake shape to a persistent live dynamic rigid body row.');
      this.poses.set(poses.subarray(start, start + POSE_WORDS), index * POSE_WORDS);
    }
    this.sampling = true;
    try {
      this.measureVolumes((port.tick + 1) / rateOf(0), expectedTick !== undefined);
    } finally {
      this.sampling = false;
    }
  }

  private measureVolumes(time: number, publishChanges: boolean): void {
    // Callers may allocate in the world or a producer's memory while sampling. Read only owned scratch here.
    const poses = this.poses;
    this.trialSources.fill(0);
    for (const [index, body] of this.bodies.entries()) {
      const at = index * POSE_WORDS;
      const q = poses.subarray(at + 3, at + POSE_WORDS);
      if (!q.every(Number.isFinite) || !q.some((value) => value !== 0))
        throw failure('Keep compact wake rigid rotations finite and supplied as nonzero quaternions.');
      const rotation = normalizeQuaternion(q);
      const [ox, oy, oz] = rotateByQuaternion(body.centre, rotation);
      const x = poses[at]! + ox;
      const y = poses[at + 1]! + oy;
      const z = poses[at + 2]! + oz;
      if (![x, y, z].every(Number.isFinite))
        throw failure('Keep each compact body centre finite in the receiving wake cell.');
      const height = this.elevation ? this.elevation(x, z, time) : 0;
      const immersion = height - y;
      if (!Number.isFinite(immersion))
        throw failure('Return finite local water elevation and use resolvable body heights in metres.');
      const volume = this.displaced(body, immersion, rotation);
      this.trialVolume[index] = volume;
      if (!publishChanges) continue;
      const change = volume - this.prior[index]!;
      if (!Number.isFinite(change))
        throw failure('Keep accepted compact body displacement and its signed change finite.');
      if (change === 0) continue;
      // A submerged row is x, z, radius, depth band and volume: one cell wide, its spread is the band's.
      const radius = this.submergedField ? this.dx : Math.max(this.dx, body.extent);
      if (x - radius < this.x0 || x + radius > this.x1 || z - radius < this.z0 || z + radius > this.z1)
        throw failure('Include the full changing body source disc in the receiving wake grid.');
      this.trialSources.set([x, z, radius, this.submergedField ? 1 : 0, change], index * WAKE_SOURCE_WORDS);
    }
  }

  private displaced(body: Displacement, depth: number, rotation: [number, number, number, number]): number {
    const { extent, mesh, volume } = body;
    if (depth <= -extent) return 0;
    if (depth >= extent) return volume;
    if (!mesh) {
      // Integral of horizontal circular sections through the sphere, normalized before cubing the cap height.
      const cap = 1 + depth / extent;
      return volume * ((cap * cap * (3 - cap)) / 4);
    }
    const localUp = rotateByQuaternion([0, 1, 0], [-rotation[0], -rotation[1], -rotation[2], rotation[3]]);
    const clipped = volumeBelow(mesh, localUp, depth);
    const roundoff = 32 * mesh.indices.length * Number.EPSILON * extent * extent * extent;
    if (!Number.isFinite(clipped) || clipped < -roundoff || clipped > volume + roundoff)
      throw failure(
        'Use a closed, non-self-intersecting compact mesh and resolvable local coordinates for displacement.',
      );
    return Math.max(0, Math.min(volume, clipped));
  }
}
