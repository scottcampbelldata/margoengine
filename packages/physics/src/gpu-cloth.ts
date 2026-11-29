/// <reference lib="esnext.disposable" preserve="true" />
// GPU cloth (`@margoengine/physics/gpu-cloth`): a cloth of `@margoengine/physics/soft`'s description stepped in compute on
// WebGPU, with Verlet in compute, and drawn straight from the GPU buffer it writes
// (`drawGPUCloth` of `@margoengine/gltf/soft-mesh`), so the drawing costs no readback or upload. Pinned to points and to
// rigid bodies; meets spheres, capsules, boxes, planes and meshes (as signed distance fields) on or off bodies; wind, gravity,
// stretch, shear and bend compliance. On the WebGL2 compatibility layer, and with no engine at all, its CPU twin
// (gpu-cloth-sim.ts) runs the same passes. Sources: docs/clean-room.md, "GPU cloth".
import type { EngineKernel } from '@margoengine/core';
import {
  engineRuntime,
  type Engine,
  type EnginePlugin,
  type FrameGraph,
  type PassContext,
} from '@margoengine/core/extension';
import type { Vec3 } from '@margoengine/math';
import { compatTier } from '../../shared/compat.js';
import { requireWebGPU } from '../../shared/require-webgpu.js';
import type { PhysicsBody } from './body.js';
import type { DebugLines } from './debug.js';
import {
  CLOTH_BENDS_WGSL,
  CLOTH_BLOCKS_WGSL,
  CLOTH_START_APPLY_WGSL,
  CLOTH_START_PICK_WGSL,
  CLOTH_STARTS_WGSL,
  CLOTH_COLLIDE_WGSL,
  CLOTH_EDGES_WGSL,
  CLOTH_INTEGRATE_WGSL,
  CLOTH_NORMALS_WGSL,
  CLOTH_PIN_WGSL,
  CLOTH_SURFACE_WGSL,
  CLOTH_TARGET_FIT_WGSL,
  CLOTH_TETHER_WGSL,
  CLOTH_TIES_END_WGSL,
  CLOTH_TIES_WGSL,
} from './gpu-cloth-shaders.js';
import {
  buildClothTethers,
  buildClothTopology,
  ClothCollider,
  clothDebugLines,
  clothError,
  clothStateHash,
  GPU_CLOTH_COLLIDER_FLOATS,
  GPU_CLOTH_FRAME_SUBSTEPS,
  GPU_CLOTH_SLOT_FLOATS,
  GPU_CLOTH_VERTEX_FLOATS,
  MAX_GPU_CLOTH_COLLIDERS,
  MAX_GPU_CLOTH_GUSTS,
  GPU_CLOTH_TIE_IN_FLOATS,
  GPU_CLOTH_TIE_OUT_FLOATS,
  MAX_GPU_CLOTH_TIE_BODIES,
  packClothFrame,
  pinPoint,
  quatMul,
  resolveClothParams,
  rotate,
  type ClothFrame,
  type ClothPin,
  type ClothTopology,
  type ResolvedClothParams,
  type GPUClothColliderDesc,
  type GPUClothDebugOptions,
  type GPUClothOptions,
  type GPUClothCue,
  type GPUClothSnapshot,
  type GPUClothSolver,
  type GPUClothStats,
} from './gpu-cloth-sim.js';
import type { SoftBodyDesc } from './soft.js';
import type { GPUClothBending } from './gpu-cloth-bend.js';
import { ClothKernel, loadClothKernel, MAX_CLOTH_THREADS, type ClothWork } from './cloth/kernel.js';

export {
  ClothCollider,
  clothStateHash,
  GPU_CLOTH_FRAME_SUBSTEPS,
  GPU_CLOTH_VERTEX_FLOATS,
  MAX_GPU_CLOTH_COLLIDERS,
  MAX_GPU_CLOTH_DEGREE,
  MAX_GPU_CLOTH_GUSTS,
  MAX_GPU_CLOTH_PARTICLES,
  MAX_GPU_CLOTH_SUBSTEPS,
} from './gpu-cloth-sim.js';
export type { GPUClothBending } from './gpu-cloth-bend.js';
export type {
  GPUClothColliderDesc,
  GPUClothDebugOptions,
  GPUClothOptions,
  GPUClothSDF,
  GPUClothShape,
  GPUClothCue,
  GPUClothSnapshot,
  GPUClothSolver,
  GPUClothStats,
} from './gpu-cloth-sim.js';

/** Settings fixed at construction, beside the live {@link GPUClothOptions}. */
export interface GPUClothCreateOptions extends GPUClothOptions {
  /** The rigid world whose gravity the cloth takes by default (its bodies can carry pins and colliders anyway). */
  physics?: { readonly gravity: Vec3 } | null;
  /** Texture coordinates, two a particle (default: the grid of a `cloth` or `clothAnisotropic`, else the rest shape laid flat). */
  uvs?: ArrayLike<number>;
  /** Colliders to add at once, as {@link GPUCloth.addCollider} takes them (default none). */
  colliders?: readonly GPUClothColliderDesc[];
  /**
   * Measured bending, KES-FB2 B along the warp and the weft in gf cm^2/cm (default the description's
   * `material.bending`, set by `SoftBodyMaterial.fabric`; `null` for bend edges at `bendCompliance`): each triangle's
   * curvature from the dihedral angles of its sides, a plate of that rigidity with no Poisson coupling, as the CPU cloth
   * of `@margoengine/physics/soft` bends. The description's bend edges then rest.
   */
  bending?: GPUClothBending | null;
  /**
   * How the cloth is solved (default `'constraints'`): `'constraints'`, XPBD constraints colour by colour, one solve a
   * substep, the fast tier (its bending softens toward B / (1 + beta) when stiff for its cells, beta = dt^2 B A sum w r^2:
   * docs/limits.md); `'vertex-block'`, vertex block descent (Chen et al. 2024), `sweeps` Newton passes over the particles
   * colour by colour a substep, which settles a cloth at rest on its exact equilibrium, the high-fidelity tier. The same
   * choice as the CPU cloth's `setSolver('constraints' | 'vertex-block')`.
   */
  solver?: GPUClothSolver;
  /**
   * Threads the CPU route steps on (default 1; at most 64): the main thread and `threads - 1` workers, each a fixed share
   * of every pass (a static schedule), so any count gives the same bits. Load them first with
   * `await GPUCloth.load(signal, { threads })`; a page needs cross-origin isolation (SharedArrayBuffer). The WebGPU route
   * ignores it.
   */
  threads?: number;
}

type Context = Extract<PassContext, { backend: 'webgpu' }>;
declare const GPUBufferUsage: {
  UNIFORM: number;
  STORAGE: number;
  COPY_DST: number;
  COPY_SRC: number;
  MAP_READ: number;
  VERTEX: number;
};
declare const GPUMapMode: { READ: number };
declare const GPUShaderStage: { COMPUTE: number };

/** Longest frame delta a frame advances the cloth by, seconds. */
const FRAME_DELTA_CAP = 0.25;
let nextClothId = 0;

/** A ties buffer with every correction at rest: offsets, velocities and spins 0, turns the identity. */
function clearedTies(): Float32Array<ArrayBuffer> {
  const t = new Float32Array(MAX_GPU_CLOTH_TIE_BODIES * (GPU_CLOTH_TIE_IN_FLOATS + GPU_CLOTH_TIE_OUT_FLOATS));
  for (let b = 0; b < MAX_GPU_CLOTH_TIE_BODIES; b++)
    t[MAX_GPU_CLOTH_TIE_BODIES * GPU_CLOTH_TIE_IN_FLOATS + b * GPU_CLOTH_TIE_OUT_FLOATS + 11] = 1;
  return t;
}

interface Runtime {
  device: GPUDevice;
  owned: GPUBuffer[];
  slots: GPUBuffer;
  state: GPUBuffer;
  normals: GPUBuffer;
  pins: GPUBuffer;
  tethers: GPUBuffer;
  /** The tied bodies' records, then their corrections (cloth-kernel TIE_*). */
  ties: GPUBuffer;
  tiesPass: [GPUComputePipeline, GPUBindGroup];
  /** The colliders on bodies tied both ways, then the tied bodies' velocities. */
  tiesEnd: [GPUComputePipeline, GPUBindGroup];
  tiesEndLayout: GPUBindGroupLayout;
  /** A read back of the ties' corrections under way. */
  tieRead: boolean;
  target: GPUBuffer;
  fit: [GPUComputePipeline, GPUBindGroup];
  shapes: GPUBuffer;
  sdf: GPUBuffer;
  sdfVersion: number;
  vertices: GPUBuffer;
  slotLayout: GPUBindGroupLayout;
  slotGroups: GPUBindGroup[];
  integrate: [GPUComputePipeline, GPUBindGroup];
  normalsPass: [GPUComputePipeline, GPUBindGroup];
  pin: [GPUComputePipeline, GPUBindGroup];
  edges: [GPUComputePipeline, GPUBindGroup[]];
  bends: [GPUComputePipeline, GPUBindGroup[]] | null;
  /** The vertex-block solve: the start's shares, choice and move, then one group a particle colour. */
  blocks: {
    starts: [GPUComputePipeline, GPUBindGroup];
    pick: [GPUComputePipeline, GPUBindGroup];
    apply: [GPUComputePipeline, GPUBindGroup];
    solve: [GPUComputePipeline, GPUBindGroup[]];
  } | null;
  collide: [GPUComputePipeline, GPUBindGroup];
  tether: [GPUComputePipeline, GPUBindGroup];
  surface: [GPUComputePipeline, GPUBindGroup];
  collideLayout: GPUBindGroupLayout;
}

/**
 * A cloth stepped on the GPU (`@margoengine/physics/gpu-cloth`), an engine plugin. Build it from a
 * {@link SoftBodyDesc} with triangles (`SoftBodyDesc.cloth`, `clothAnisotropic` or `trimesh`): its particles, masses
 * (the fabric's areal density by default), pins, edges and bend edges, linear damping, gravity scale and particle radius.
 * Each substep is a few compute passes (integrate, pins, one per edge colour, tethers, colliders) with no atomics, so a run repeats
 * to the bit on one GPU and driver, also after `snapshot` and `restore`; once a frame a surface pass writes the draw
 * vertices that `drawGPUCloth` (`@margoengine/gltf/soft-mesh`) draws with no readback. On the WebGL2 compatibility layer,
 * and before it is attached, its CPU twin runs the same passes (`stats.backend`). Bad input throws a coded `MargoError`
 * linking margoengine.com/errors#gpu-cloth.
 */
export class GPUCloth implements EnginePlugin {
  /** Unique plugin name. */
  readonly name: string;
  /** Updates after the plugins that are not late, and after `Physics` when attached after it, so pins and colliders on bodies read this frame's step. */
  readonly late = true;
  /** Live settings; any field can change between frames. */
  readonly options: GPUClothOptions;
  /** Particles. */
  readonly count: number;
  /** How the cloth is solved, as made. */
  readonly solver: GPUClothSolver;
  /** Three particle indices a triangle, as the description's. */
  readonly indices: Uint32Array;
  /** Live statistics. */
  readonly stats: GPUClothStats;
  /**
   * The draw vertices on the CPU ({@link GPU_CLOTH_VERTEX_FLOATS} floats a particle, gltf PBR layout), updated each step
   * on the CPU routes; on the WebGPU route they stay those of the rest shape (the GPU holds the live ones, `vertexBuffer`).
   */
  readonly vertices: Float32Array;
  /** Counts the CPU steps whose `vertices` changed, so a drawer uploads only when it moves. */
  revision = 0;

  private readonly topology: ClothTopology;
  private readonly world: { readonly gravity: Vec3 } | null;
  /** Particles, velocities, predictions and normals, four floats each: the CPU state, or the last read back from the GPU. */
  private readonly mirror: Float32Array;
  private readonly pins = new Map<number, ClothPin>();
  private readonly shapes: ClothCollider[] = [];
  private sdfData = new Float32Array(1);
  private sdfDirty = true;
  private sdfVersion = 0;
  private dirtyMass = new Set<number>();
  /** Each body tied both ways: its record in the ties buffer, kept while it stays tied. */
  private readonly tieSlots = new Map<PhysicsBody, number>();
  /** Each body tied both ways: its centre of mass and turn where the last frame ended (the start of the next). */
  private readonly tiedFrom = new Map<PhysicsBody, { c: Vec3; q: number[] }>();
  /** The corrections given to bodies and not yet taken off the solver's (16 floats: offset, velocity, turn, spin). */
  private readonly absorbs = new Map<PhysicsBody, Float32Array>();
  /** Each particle's nearest pin along the cloth and the rest distance to it, rebuilt when the pins change. */
  private tethers: Uint32Array | null = null;
  private tethersUploaded = false;
  private simTime = 0;
  private pending = 0;
  private cueList: GPUClothCue[] = [];
  private readonly pullFrom = new Map<GPUClothCue, number[]>();
  private readonly pullsDone = new Set<GPUClothCue>();
  /** The target shape from its mean, four floats a particle (x, y, z, 0), its pull in rad/s, and whether the GPU still needs it. */
  private target: Float32Array | null = null;
  private targetOmega = 0;
  private targetDirty = false;
  private readonly targetsDone = new Set<GPUClothCue>();
  /** The frames `advanceTime` planned and the GPU has not run yet, in order (the WebGPU route). */
  private frames: { frame: ClothFrame; steps: number }[] = [];
  private engine?: Engine;
  private runtime?: Runtime;
  private compat = false;
  private disposed = false;
  private needsUpload = true;
  private reading: Promise<void> | null = null;
  /** The Rust kernel of the CPU routes (also the rest shape's surface on every route). */
  private readonly kernel: ClothKernel;

  /**
   * A cloth from `desc`, stepped on the CPU until it is attached (`engine.use(cloth)` or {@link GPUCloth.attach}).
   * @throws MargoError (`unsupported`) for a description without triangles, a tube, a particle with more than 16 edges,
   * or a setting out of range.
   */
  constructor(desc: SoftBodyDesc, options: GPUClothCreateOptions = {}) {
    if (!options || typeof options !== 'object') throw clothError('GPUCloth options must be an object.');
    const { physics = null, uvs, colliders = [], threads = 1, bending, solver = 'constraints', ...live } = options;
    if (!(Number.isInteger(threads) && threads >= 1 && threads <= MAX_CLOTH_THREADS))
      throw clothError(
        `GPUCloth threads must be a whole number from 1 to ${MAX_CLOTH_THREADS}; got ${threads}. Pass 1 for the main thread alone.`,
      );
    if (!Array.isArray(colliders)) throw clothError('GPUCloth colliders must be an array of collider descriptions.');
    if (physics !== null && !Array.isArray((physics as { gravity?: unknown }).gravity))
      throw clothError('GPUCloth physics must be a Physics world of @margoengine/physics.');
    this.topology = buildClothTopology(desc, uvs, 16, bending, solver);
    this.solver = solver;
    this.world = physics;
    this.options = live;
    const t = this.topology,
      N = t.count;
    resolveClothParams(this.options, t, physics?.gravity, 0);
    this.count = N;
    this.indices = t.triangles;
    this.name = `physics:gpu-cloth:${++nextClothId}`;
    this.mirror = new Float32Array(N * 16);
    for (let i = 0; i < N; i++) {
      this.mirror.set(t.rest.subarray(i * 3, i * 3 + 3), i * 4);
      this.mirror.set(t.rest.subarray(i * 3, i * 3 + 3), (2 * N + i) * 4);
      this.mirror[i * 4 + 3] = 1 / t.masses[i]!;
      this.mirror[(3 * N + i) * 4 + 3] = t.area[i]!;
    }
    for (const i of (desc as unknown as { pinned?: Set<number> }).pinned ?? [])
      if (i < N) this.pinAt(i, [t.rest[i * 3]!, t.rest[i * 3 + 1]!, t.rest[i * 3 + 2]!], null);
    this.vertices = new Float32Array(N * GPU_CLOTH_VERTEX_FLOATS);
    this.kernel = new ClothKernel(t, threads);
    // Normals and draw vertices of the rest shape, so the first step's drag and the first frame have them.
    this.kernel.surface(this.mirror.subarray(0, 12 * N), this.mirror.subarray(12 * N), this.vertices, true);
    this.stats = {
      backend: 'cpu',
      steps: 0,
      colors: t.colors.length,
      bendColors: t.bends?.colors.length ?? 0,
      count: N,
      work: { substeps: 0, particles: 0, edges: 0, colliderTests: 0 },
      solverWork: { bends: 0, blocks: 0 },
    };
    for (const c of colliders) this.addCollider(c);
  }

  /**
   * Loads the CPU route's kernel (`cloth-kernel.wasm`, Rust with SIMD) once; call it before the first `new GPUCloth`, as
   * `await Physics.load()` before a world. Later calls return at once. With `threads` above 1 it also loads the
   * shared-memory kernel and starts `threads - 1` workers, which the next cloth made with that many `threads` takes.
   * @throws MargoError (`unsupported`) for threads where there is no SharedArrayBuffer (a page that is not cross-origin
   * isolated).
   */
  static async load(signal?: AbortSignal, { threads = 1 }: { threads?: number } = {}): Promise<void> {
    if (!(Number.isInteger(threads) && threads >= 1 && threads <= MAX_CLOTH_THREADS))
      throw clothError(
        `GPUCloth threads must be a whole number from 1 to ${MAX_CLOTH_THREADS}; got ${threads}. Pass 1 for the main thread alone.`,
      );
    await loadClothKernel(signal, threads);
  }

  /** Creates a cloth and attaches it to `engine`. Attach it after the `Physics` whose bodies carry its pins or colliders. */
  static attach(engine: EngineKernel, desc: SoftBodyDesc, options?: GPUClothCreateOptions): GPUCloth {
    const cloth = new GPUCloth(desc, options);
    engineRuntime(engine).use(cloth);
    return cloth;
  }

  private live(action: string): void {
    if (this.disposed)
      throw clothError(`GPUCloth.${action} cannot run after dispose(); make a new GPUCloth.`, 'disposed');
  }
  private index(i: number, action: string): number {
    if (!Number.isInteger(i) || i < 0 || i >= this.count)
      throw clothError(`GPUCloth.${action} takes a particle index from 0 to ${this.count - 1}, not ${String(i)}.`);
    return i;
  }
  /** The mean of the particles where the cloth last had them: where a flow-field wind is sampled. */
  private centre(): Vec3 {
    let x = 0,
      y = 0,
      z = 0;
    for (let i = 0; i < this.count; i++) {
      x += this.mirror[i * 4]!;
      y += this.mirror[i * 4 + 1]!;
      z += this.mirror[i * 4 + 2]!;
    }
    return [x / this.count, y / this.count, z / this.count];
  }
  /** Where the cloth last had particle `i`: the CPU state, or on the WebGPU route the last read back (the rest shape before one). */
  private known(i: number): Vec3 {
    return [this.mirror[i * 4]!, this.mirror[i * 4 + 1]!, this.mirror[i * 4 + 2]!];
  }
  private pinAt(i: number, local: Vec3, body: PhysicsBody | null, twoWay = false): void {
    const pin: ClothPin = { index: i, point: local, body, twoWay: twoWay && body !== null, from: [0, 0, 0] };
    pin.from = pinPoint(pin);
    this.pins.delete(i);
    this.pins.set(i, pin);
    this.mirror[i * 4 + 3] = this.both(pin) ? 1 / this.topology.masses[i]! : 0;
    this.dirtyMass.add(i);
    this.tethers = null;
  }
  /** Whether a pin is a tie both ways now: to a dynamic body with mass, its particle free and the body solved with it. */
  private both(pin: { twoWay: boolean; body: PhysicsBody | null }): boolean {
    const b = pin.body;
    return pin.twoWay && !!b && b.valid && b.type === 'dynamic' && b.inverseMass > 0;
  }
  private tetherTable(): Uint32Array {
    if (!this.tethers) {
      // The tethers anchor on the held particles only: a particle tied both ways moves with its body.
      const held = [...this.pins.values()].filter((pin) => !this.both(pin)).map((pin) => pin.index);
      this.tethers = buildClothTethers(this.topology, held);
      // A particle tied both ways keeps its tether, flagged: the ties pass holds it with its body (cloth-kernel TIED).
      for (const pin of this.pins.values())
        if (this.both(pin) && this.tethers[pin.index * 2] !== 0xffffffff)
          this.tethers[pin.index * 2] = this.tethers[pin.index * 2]! | 0x80000000;
      this.tethersUploaded = false;
    }
    return this.tethers;
  }

  /**
   * Holds particle `index` at `point` in the world (default: where the cloth last had it). Setting it again moves the pin
   * over the next step.
   */
  pin(index: number, point?: Vec3): this {
    this.live('pin');
    const i = this.index(index, 'pin');
    const p = point === undefined ? this.known(i) : point;
    if (!p || p.length !== 3 || !p.every(Number.isFinite))
      throw clothError('GPUCloth.pin point must be [x, y, z], finite.');
    const old = this.pins.get(i);
    this.pinAt(i, [p[0], p[1], p[2]], null);
    if (old && !old.body) this.pins.get(i)!.from = old.from;
    return this;
  }

  /**
   * Ties particle `index` to `body` at `point` (world, default where the cloth last had it). Both ways by default
   * (`twoWay`, default true): on a dynamic body the particle keeps its mass and the body is solved inside the cloth's
   * substeps with its own mass and inertia (as a correction to the path the physics step gave it), so the cloth's weight
   * and pull move and turn the body and the body's swing moves the cloth, momentum passing whole between them; the
   * correction goes to the body after each frame. A kinematic or fixed body, or `twoWay: false`, carries the particle
   * without feeling it. At most {@link MAX_GPU_CLOTH_TIE_BODIES} bodies a cloth are tied both ways.
   */
  attach(index: number, body: PhysicsBody, point?: Vec3, options: { twoWay?: boolean } = {}): this {
    this.live('attach');
    const i = this.index(index, 'attach');
    if (!body || typeof body !== 'object' || !Array.isArray(body.position))
      throw clothError('GPUCloth.attach takes a PhysicsBody of @margoengine/physics.');
    if (!body.valid) throw clothError('GPUCloth.attach was given a removed body.', 'state');
    const p = point === undefined ? this.known(i) : point;
    if (!p || p.length !== 3 || !p.every(Number.isFinite))
      throw clothError('GPUCloth.attach point must be [x, y, z], finite.');
    const x = body.position,
      q = body.rotation;
    const twoWay = options?.twoWay ?? true;
    if (typeof twoWay !== 'boolean') throw clothError('GPUCloth.attach options.twoWay is true or false.');
    this.pinAt(i, rotate([-q[0], -q[1], -q[2], q[3]], [p[0] - x[0], p[1] - x[1], p[2] - x[2]]), body, twoWay);
    return this;
  }

  /** Lets particle `index` go (a pin or a tie to a body). */
  unpin(index: number): this {
    this.live('unpin');
    const i = this.index(index, 'unpin');
    if (!this.pins.delete(i)) return this;
    this.mirror[i * 4 + 3] = 1 / this.topology.masses[i]!;
    this.dirtyMass.add(i);
    this.tethers = null;
    return this;
  }

  /** The pinned or tied particles, in the order they were pinned. */
  get pinned(): number[] {
    return [...this.pins.keys()];
  }

  /** Adds a collider (up to 32): a sphere, capsule, box, plane or sdf, in the world or on a body. Returns it; `remove()` takes it away. */
  addCollider(desc: GPUClothColliderDesc): ClothCollider {
    this.live('addCollider');
    if (this.shapes.length >= MAX_GPU_CLOTH_COLLIDERS)
      throw clothError(`GPUCloth meets at most ${MAX_GPU_CLOTH_COLLIDERS} colliders; remove one first.`);
    const c = new ClothCollider(desc);
    c.from = c.pose();
    c.onRemove = () => {
      const at = this.shapes.indexOf(c);
      if (at >= 0) this.shapes.splice(at, 1);
      if (c.shape === 'sdf') this.sdfDirty = true;
    };
    this.shapes.push(c);
    if (c.shape === 'sdf') this.sdfDirty = true;
    return c;
  }

  /** The colliders, in the order they are met. */
  get colliders(): readonly ClothCollider[] {
    return this.shapes;
  }

  /** Every sdf collider's samples end to end, in collider order (rebuilt when one is added or removed). */
  private sdf(): Float32Array {
    if (this.sdfDirty) {
      const parts = this.shapes.flatMap((c) => (c.desc.shape === 'sdf' ? [c.desc.sdf.data] : []));
      const data = new Float32Array(
        Math.max(
          1,
          parts.reduce((n, p) => n + p.length, 0),
        ),
      );
      let at = 0;
      for (const p of parts) {
        data.set(p, at);
        at += p.length;
      }
      this.sdfData = data;
      this.sdfDirty = false;
      this.sdfVersion++;
    }
    return this.sdfData;
  }

  /** Packs `steps` steps from the poses now and moves every pin's and collider's start to its pose now. */
  private plan(steps: number, params: ResolvedClothParams): ClothFrame {
    this.advancePulls(this.simTime, this.simTime + steps * params.timestep);
    for (const cue of this.cueList)
      if ('target' in cue && this.simTime >= cue.at - 1e-9 && !this.targetsDone.has(cue)) {
        this.setTargetShape(cue.target.shape, { frequency: cue.target.frequency });
        this.targetsDone.add(cue);
      }
    const omega = this.target ? this.targetOmega : 0;
    this.checkPull(omega, params);
    const pins = [...this.pins.values()];
    const tied = this.tieRecords(pins);
    const frame = packClothFrame(
      params,
      this.count,
      steps,
      this.simTime,
      pins,
      this.shapes,
      this.sdf(),
      this.cueList,
      omega * omega,
      tied.bodies,
      tied.records,
    );
    for (const pin of pins) pin.from = pinPoint(pin);
    for (const body of tied.bodies) if (body) this.tiedFrom.set(body, { c: body.worldCenterOfMass, q: body.rotation });
    for (const c of this.shapes) c.from = c.pose();
    for (let k = 0; k < steps; k++) this.simTime += params.timestep;
    return frame;
  }

  /** `steps`, or fewer so the frame ends where the next target cue lands: a target starts on its own step however the steps are batched. */
  private untilCue(steps: number, params: ResolvedClothParams): number {
    for (const cue of this.cueList)
      if ('target' in cue && !this.targetsDone.has(cue) && cue.at > this.simTime + 1e-9)
        steps = Math.min(steps, Math.max(1, Math.ceil((cue.at - this.simTime) / params.timestep - 1e-9)));
    return steps;
  }

  /** The pull is held over a substep, so it is stable (and well short of ringing) while omega times the substep is at most 1. */
  private checkPull(omega: number, params: ResolvedClothParams): void {
    const dt = params.timestep / params.substeps;
    if (omega * dt > 1)
      throw clothError(
        `A GPUCloth target shape at ${omega / (2 * Math.PI)} Hz is too fast for its substep of ${dt} s (2 pi frequency dt is at most 1); lower the frequency or raise substeps.`,
      );
  }

  private checkedTarget(shape: ArrayLike<number> | null, frequency: number): Float32Array | null {
    if (shape === null) return null;
    if (typeof frequency !== 'number' || !Number.isFinite(frequency) || !(frequency > 0))
      throw clothError(
        `A GPUCloth target shape's frequency is a finite number of Hz above 0 (got ${String(frequency)}).`,
      );
    this.checkPull(
      2 * Math.PI * frequency,
      resolveClothParams(this.options, this.topology, this.world?.gravity, this.simTime, this.centre()),
    );
    const N = this.count;
    if (!shape || typeof shape.length !== 'number' || shape.length !== 3 * N)
      throw clothError(`A GPUCloth target shape is ${3 * N} numbers (x, y, z a particle), or null to let go.`);
    const out = new Float32Array(4 * N),
      mean = [0, 0, 0];
    for (let i = 0; i < 3 * N; i++) {
      const v = shape[i];
      if (typeof v !== 'number' || !Number.isFinite(v))
        throw clothError(`A GPUCloth target shape is finite numbers; value ${i} is ${String(v)}.`);
      mean[i % 3]! += v / N;
    }
    // Kept from its mean: where the shape lies does not matter (the fit places it), and float32 then holds its size.
    for (let i = 0; i < 3 * N; i++) out[4 * ((i / 3) | 0) + (i % 3)] = shape[i]! - mean[i % 3]!;
    return out;
  }

  /**
   * Draws the cloth toward a target shape (flat x, y, z, one point a particle) at `frequency` Hz (default 2), as the CPU
   * cloth's `setTargetShape` does: each free particle is pulled by a spring of its mass times (2 pi frequency)^2 toward the
   * target fitted to where the cloth is (its centre of mass and the rotation that best fits it, shape matching's goal,
   * Mueller et al. 2005), every substep, on the GPU. The pulls add to no force and no torque, so the cloth changes shape
   * as directed while its momentum, its spin and its fall stay the physics' own. Pinned and tied particles take no part.
   * `null` lets it go. A `restore` keeps the target in force, as it keeps the pins.
   * @throws MargoError (`unsupported`) for a shape of the wrong length or not finite, or a frequency that is not above 0
   * or so fast that 2 pi frequency times the substep passes 1.
   */
  setTargetShape(shape: ArrayLike<number> | null, { frequency = 2 }: { frequency?: number } = {}): this {
    this.live('setTargetShape');
    this.target = this.checkedTarget(shape, frequency);
    this.targetOmega = 2 * Math.PI * frequency;
    if (this.target) {
      this.kernel.setShape(this.target);
      this.targetDirty = true;
    }
    return this;
  }

  /**
   * Each pull under way over the frame from `start` to `end`: its particles pinned where it has them at the frame's end (a
   * steady speed over its duration; the pins move there over the frame), and let go (unless it holds) on the first frame
   * after it ends. A pull begins on the first frame that starts at or after its time, as a CPU cloth's cue does.
   */
  private advancePulls(start: number, end: number): void {
    for (const cue of this.cueList) {
      if (!('pull' in cue) || start < cue.at - 1e-9 || this.pullsDone.has(cue)) continue;
      const pull = cue.pull;
      let from = this.pullFrom.get(cue);
      if (!from) {
        from = pull.particles.flatMap((i) => this.known(i));
        this.pullFrom.set(cue, from);
      }
      if (start >= cue.at + pull.duration - 1e-9) {
        if (!pull.hold) for (const i of pull.particles) this.unpin(i);
        this.pullsDone.add(cue);
        continue;
      }
      const share = Math.min(1, (end - cue.at) / pull.duration);
      pull.particles.forEach((i, k) =>
        this.pin(i, [
          from![3 * k]! + share * pull.offset[0],
          from![3 * k + 1]! + share * pull.offset[1],
          from![3 * k + 2]! + share * pull.offset[2],
        ]),
      );
    }
  }

  /**
   * Places a film cue on the cloth's clock: a gust in its air (`{at, gust: {center, radius, velocity, duration}}`, up to four
   * blowing at once), a pull on particles (`{at, pull: {particles, offset, duration, hold}}`) or a target shape set or let
   * go (`{at, target: {shape, frequency}}`, as {@link GPUCloth.setTargetShape}), landing on the first step that begins at
   * or after `at`. Cues stay placed: a `restore` to before one replays it. The GPU
   * cloth does not tear; a torn film cloth is the CPU cloth's `cue({at, tear})`.
   * @throws MargoError (`unsupported`) for a cue in the past, out of range, a fifth gust at once, or a tear.
   */
  cue(cue: GPUClothCue): this {
    this.live('cue');
    const c = cue as Record<string, unknown> | null;
    const at = c?.at;
    if (typeof at !== 'number' || !Number.isFinite(at) || at < this.simTime - 1e-9)
      throw clothError(`A GPUCloth cue's at is a time in seconds, now (${this.simTime}) or later (got ${String(at)}).`);
    if (c && 'tear' in c)
      throw clothError(
        'The GPU cloth does not tear: a torn cloth is the CPU cloth of SoftBodies, body.cue({at, tear}).',
      );
    const keys = ['gust', 'pull', 'target'].filter((k) => c && k in c);
    if (keys.length !== 1) throw clothError('A GPUCloth cue holds one action: gust, pull or target.');
    const vec3 = (v: unknown, name: string): void => {
      if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite))
        throw clothError(`${name} is three finite numbers [x, y, z].`);
    };
    const positive = (v: unknown, name: string): void => {
      if (typeof v !== 'number' || !Number.isFinite(v) || !(v > 0))
        throw clothError(`${name} is a finite number above 0.`);
    };
    if ('gust' in cue) {
      const g = cue.gust;
      vec3(g?.center, 'A gust centre');
      vec3(g?.velocity, 'A gust velocity (m/s)');
      positive(g?.radius, 'A gust radius (metres)');
      positive(g?.duration, 'A gust duration (seconds)');
      const overlapping = this.cueList.filter(
        (o) => 'gust' in o && o.at < at + g.duration && at < o.at + o.gust.duration,
      ).length;
      if (overlapping >= MAX_GPU_CLOTH_GUSTS)
        throw clothError(`A GPUCloth has at most ${MAX_GPU_CLOTH_GUSTS} gusts blowing at once; move this one in time.`);
    } else if ('target' in cue) {
      if (!cue.target || typeof cue.target !== 'object')
        throw clothError('A target cue is {at, target: {shape, frequency}}; shape null lets the target go.');
      this.checkedTarget(cue.target.shape, cue.target.frequency ?? 2);
    } else {
      const pull = cue.pull,
        list = pull?.particles;
      if (
        !Array.isArray(list) ||
        list.length === 0 ||
        !list.every((i) => Number.isInteger(i) && i >= 0 && i < this.count)
      )
        throw clothError(`A pull's particles are indices from 0 to ${this.count - 1}.`);
      vec3(pull.offset, 'A pull offset (metres)');
      positive(pull.duration, 'A pull duration (seconds)');
    }
    let k = this.cueList.length;
    while (k > 0 && this.cueList[k - 1]!.at > at) k--;
    this.cueList.splice(k, 0, cue);
    return this;
  }

  /** The cues placed, in time order. */
  get cues(): readonly GPUClothCue[] {
    return this.cueList;
  }

  /** Takes every cue away (a pull under way stops where it is). */
  clearCues(): this {
    this.cueList = [];
    this.pullFrom.clear();
    this.pullsDone.clear();
    this.targetsDone.clear();
    return this;
  }

  /**
   * The ties buffer's records for this frame: each body tied both ways keeps its record while it stays tied (a new one
   * starts its correction afresh), with its centre of mass and turn where the frame starts and ends, its inverse mass, its
   * principal frame and inverse inertia and the axes it may turn about, and the correction given to it since the last frame. Each pin's particle mass follows whether it is a tie
   * both ways now (a body can turn kinematic), the tethers rebuilt when that changes.
   */
  private tieRecords(pins: readonly ClothPin[]): { bodies: (PhysicsBody | null)[]; records: Float32Array } {
    const live = new Set<PhysicsBody>();
    for (const pin of pins) {
      const both = this.both(pin),
        w = both ? 1 / this.topology.masses[pin.index]! : 0;
      if (this.mirror[pin.index * 4 + 3] !== w) {
        this.mirror[pin.index * 4 + 3] = w;
        this.dirtyMass.add(pin.index);
        this.tethers = null;
      }
      if (both) live.add(pin.body!);
    }
    for (const c of this.shapes) if (this.both(c)) live.add(c.body!);
    for (const body of [...this.tieSlots.keys()])
      if (!live.has(body)) {
        this.tieSlots.delete(body);
        this.tiedFrom.delete(body);
        this.absorbs.delete(body);
      }
    const fresh = new Set<number>();
    for (const body of live)
      if (!this.tieSlots.has(body)) {
        const used = new Set(this.tieSlots.values());
        let slot = 0;
        while (used.has(slot)) slot++;
        if (slot >= MAX_GPU_CLOTH_TIE_BODIES)
          throw clothError(
            `A GPUCloth ties at most ${MAX_GPU_CLOTH_TIE_BODIES} bodies both ways; attach the rest with {twoWay: false}.`,
          );
        this.tieSlots.set(body, slot);
        fresh.add(slot);
      }
    const bodies: (PhysicsBody | null)[] = [];
    for (const [body, slot] of this.tieSlots) {
      while (bodies.length <= slot) bodies.push(null);
      bodies[slot] = body;
    }
    const records = new Float32Array(Math.max(1, bodies.length) * GPU_CLOTH_TIE_IN_FLOATS);
    bodies.forEach((body, slot) => {
      if (!body) return;
      const o = slot * GPU_CLOTH_TIE_IN_FLOATS,
        now = body.worldCenterOfMass,
        q = body.rotation,
        from = this.tiedFrom.get(body) ?? { c: now, q };
      records.set(from.c, o);
      records.set(now, o + 4);
      if (fresh.has(slot)) records[o + 7] = 1;
      records.set(body.effectiveInverseMass, o + 8);
      records.set(from.q, o + 12);
      records.set(q, o + 16);
      records.set(body.inertiaFrame, o + 20);
      records.set(body.inversePrincipalInertia, o + 24);
      records.set(
        body.enabledRotations.map((on) => (on ? 1 : 0)),
        o + 28,
      );
      const absorb = this.absorbs.get(body);
      if (absorb) {
        records[o + 3] = 1;
        records.set(absorb, o + 32);
        this.absorbs.delete(body);
      }
    });
    return { bodies, records };
  }

  /**
   * Gives each body tied both ways the correction the cloth's solve made to it (`out`, the ties buffer's corrections in
   * record order): its centre of mass moved and its pose turned about it, its velocity and spin added, then the same move
   * put on the starts of its pins and of its path, so the next frame starts where the body now is. The correction is
   * taken off the solver's at the next frame's start (its `absorb`), however late it was read.
   */
  private absorbTies(bodies: readonly (PhysicsBody | null)[], out: Float32Array): void {
    bodies.forEach((body, slot) => {
      if (!body?.valid || this.tieSlots.get(body) !== slot) return;
      const o = slot * GPU_CLOTH_TIE_OUT_FLOATS,
        dx = [out[o]!, out[o + 1]!, out[o + 2]!],
        dq = [out[o + 8]!, out[o + 9]!, out[o + 10]!, out[o + 11]!];
      const c = body.worldCenterOfMass,
        q = quatMul(dq, body.rotation),
        ql = Math.hypot(...q),
        turned = q.map((v) => v / ql) as [number, number, number, number],
        centre: Vec3 = [c[0] + dx[0]!, c[1] + dx[1]!, c[2] + dx[2]!],
        arm = rotate(turned, body.centerOfMass),
        v = body.linearVelocity,
        w = body.angularVelocity;
      body.setPosition([centre[0] - arm[0], centre[1] - arm[1], centre[2] - arm[2]]);
      body.setRotation(turned);
      body.setLinearVelocity([v[0] + out[o + 4]!, v[1] + out[o + 5]!, v[2] + out[o + 6]!]);
      body.setAngularVelocity([w[0] + out[o + 12]!, w[1] + out[o + 13]!, w[2] + out[o + 14]!]);
      const move = (x: Vec3): Vec3 => {
        const r = rotate(dq, [x[0] - c[0], x[1] - c[1], x[2] - c[2]]);
        return [centre[0] + r[0], centre[1] + r[1], centre[2] + r[2]];
      };
      const from = this.tiedFrom.get(body);
      if (from) this.tiedFrom.set(body, { c: move(from.c), q: quatMul(dq, from.q) });
      for (const pin of this.pins.values()) if (pin.body === body) pin.from = move(pin.from);
      const absorb = new Float32Array(16);
      absorb.set(out.subarray(o, o + 15));
      absorb[3] = absorb[7] = absorb[15] = 0;
      this.absorbs.set(body, absorb);
    });
  }

  /**
   * Reads the ties' corrections back from the GPU (one read at a time, none while a correction given to a body is still
   * to be taken off the GPU's) and gives them to their bodies when the read arrives, usually a frame or two later: until
   * then the rigid world steps the body without the cloth's latest pull, while the cloth's solve keeps it where the cloth
   * put it (its correction stays on the GPU until taken off), so nothing is lost or given twice.
   */
  private readTies(rt: Runtime): void {
    if (rt.tieRead || this.absorbs.size > 0 || this.tieSlots.size === 0) return;
    const bodies: (PhysicsBody | null)[] = [];
    for (const [body, slot] of this.tieSlots) {
      while (bodies.length <= slot) bodies.push(null);
      bodies[slot] = body;
    }
    const floats = bodies.length * GPU_CLOTH_TIE_OUT_FLOATS,
      staging = rt.device.createBuffer({ size: floats * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
      encoder = rt.device.createCommandEncoder();
    encoder.copyBufferToBuffer(rt.ties, MAX_GPU_CLOTH_TIE_BODIES * GPU_CLOTH_TIE_IN_FLOATS * 4, staging, 0, floats * 4);
    rt.device.queue.submit([encoder.finish()]);
    rt.tieRead = true;
    staging
      .mapAsync(GPUMapMode.READ)
      .then(
        () => {
          if (this.runtime === rt && !this.disposed)
            this.absorbTies(bodies, new Float32Array(staging.getMappedRange()).slice());
        },
        // Disposed, or the device lost and rebuilt, while the read was in flight: there is nothing to give.
        () => undefined,
      )
      .finally(() => {
        rt.tieRead = false;
        staging.destroy();
      });
  }

  private runCPU(frame: ClothFrame, steps: number): void {
    const N = this.count;
    const work: ClothWork = this.kernel.step(
      this.mirror.subarray(0, 12 * N),
      this.mirror.subarray(12 * N),
      this.vertices,
      frame,
      frame.tethers ? this.tetherTable() : undefined,
    );
    if (frame.tieBodies.length) this.absorbTies(frame.tieBodies, this.kernel.tieCorrections(frame.tieBodies.length));
    const total = this.stats.work;
    total.substeps += work.substeps;
    total.particles += work.particles;
    total.edges += work.edges;
    total.colliderTests += work.colliderTests;
    this.stats.solverWork.bends += work.bends;
    this.stats.solverWork.blocks += work.blocks;
    if (work.threads) {
      const shares = (this.stats.threadWork ??= work.threads.map(() => 0));
      work.threads.forEach((w, k) => (shares[k]! += w));
    }
    this.stats.steps += steps;
    this.revision++;
  }

  /**
   * Steps the cloth `steps` fixed steps now (default 1), also while `paused`: on the GPU in a submission of its own, or on
   * the CPU twin. Pins and colliders move to where they are now over these steps.
   */
  step(steps = 1): void {
    this.live('step');
    if (!Number.isInteger(steps) || steps < 1 || steps > 1000)
      throw clothError(`GPUCloth.step takes a whole number of steps from 1 to 1000, not ${String(steps)}.`);
    for (let done = 0; done < steps; ) {
      const params = resolveClothParams(this.options, this.topology, this.world?.gravity, this.simTime, this.centre());
      const n = this.untilCue(
        Math.min(steps - done, Math.max(1, Math.floor(GPU_CLOTH_FRAME_SUBSTEPS / params.substeps))),
        params,
      );
      const rt = this.runtime;
      if (rt && !this.compat) {
        // Frames owed by advanceTime run first, so the steps keep their order.
        this.frames.push({ frame: this.plan(n, params), steps: n });
        const own = this.runOwed(rt)!,
          encoder = rt.device.createCommandEncoder();
        this.encode(rt, encoder, own.frame);
        rt.device.queue.submit([encoder.finish()]);
        this.stats.steps += n;
        this.readTies(rt);
      } else this.runCPU(this.plan(n, params), n);
      done += n;
    }
  }

  /**
   * The particles as the cloth last had them: x, y, z each, into `out` when given. Exact on the CPU routes; on the WebGPU
   * route the last read back (`readPositions`, `snapshot` or the debug lines), the rest shape before one.
   */
  positions(out = new Float32Array(this.count * 3)): Float32Array {
    if (!(out instanceof Float32Array) || out.length < this.count * 3)
      throw clothError(`GPUCloth.positions needs a Float32Array of at least ${this.count * 3} floats.`);
    for (let i = 0; i < this.count; i++) {
      out[i * 3] = this.mirror[i * 4]!;
      out[i * 3 + 1] = this.mirror[i * 4 + 1]!;
      out[i * 3 + 2] = this.mirror[i * 4 + 2]!;
    }
    return out;
  }

  /** Reads the particles back from the GPU (at once on the CPU routes) and returns them as {@link GPUCloth.positions} does. */
  async readPositions(): Promise<Float32Array> {
    this.live('readPositions');
    await this.readBack();
    return this.positions();
  }

  private async readBack(): Promise<void> {
    const rt = this.runtime;
    if (!rt || this.compat) return;
    const bytes = this.mirror.byteLength;
    const staging = rt.device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const encoder = rt.device.createCommandEncoder();
      // Pending uploads first (a cloth not yet stepped on the GPU holds its state on the CPU only).
      this.encode(rt, encoder);
      encoder.copyBufferToBuffer(rt.state, 0, staging, 0, this.count * 48);
      encoder.copyBufferToBuffer(rt.normals, 0, staging, this.count * 48, this.count * 16);
      rt.device.queue.submit([encoder.finish()]);
      try {
        await staging.mapAsync(GPUMapMode.READ);
      } catch (error) {
        // Disposed, or the device lost and rebuilt, while the read was in flight: there is nothing left to read into.
        if (this.runtime !== rt) return;
        throw error;
      }
      if (this.runtime === rt) this.mirror.set(new Float32Array(staging.getMappedRange()));
    } finally {
      staging.destroy();
    }
  }

  /** Copies the cloth's state (read back from the GPU on that route). `restore` puts it back; `clothStateHash(s.state)` compares two. */
  async snapshot(): Promise<GPUClothSnapshot> {
    this.live('snapshot');
    await this.readBack();
    return { count: this.count, steps: this.stats.steps, time: this.simTime, state: this.mirror.slice() };
  }

  /** The state's hash after a read back: equal for two runs that did the same. */
  async hash(): Promise<string> {
    return clothStateHash((await this.snapshot()).state);
  }

  /**
   * Puts the cloth back to a `snapshot` of a cloth of as many particles; the steps after it repeat exactly when the pins
   * and colliders do. The pins in force now are kept (those on bodies, and ties, starting from where the bodies are now).
   * Checks the whole snapshot before it writes anything.
   */
  restore(snapshot: GPUClothSnapshot): void {
    this.live('restore');
    const N = this.count;
    if (
      !snapshot ||
      snapshot.count !== N ||
      !(snapshot.state instanceof Float32Array) ||
      snapshot.state.length !== N * 16 ||
      !Number.isSafeInteger(snapshot.steps) ||
      snapshot.steps < 0 ||
      !Number.isFinite(snapshot.time)
    )
      throw clothError(`GPUCloth.restore takes a snapshot of a cloth of ${N} particles, from cloth.snapshot().`);
    const s = snapshot.state;
    for (let i = 0; i < s.length; i++)
      if (!Number.isFinite(s[i])) throw clothError(`GPUCloth.restore: snapshot value ${i} is not finite.`);
    this.mirror.set(s);
    for (let i = 0; i < N; i++) {
      const pin = this.pins.get(i);
      this.mirror[i * 4 + 3] = pin && !this.both(pin) ? 0 : 1 / this.topology.masses[i]!;
    }
    // The ties' corrections were all given to their bodies: none is carried over the restore, and the pins and ties on
    // bodies start from where the bodies are now.
    this.kernel.clearTies();
    if (this.runtime) this.runtime.device.queue.writeBuffer(this.runtime.ties, 0, clearedTies());
    this.absorbs.clear();
    this.tieSlots.clear();
    this.tiedFrom.clear();
    for (const pin of this.pins.values()) if (pin.body) pin.from = pinPoint(pin);
    this.stats.steps = snapshot.steps;
    this.simTime = snapshot.time;
    // The pulls and targets from the restored time on start again.
    for (const cue of this.cueList)
      if (cue.at >= snapshot.time - 1e-9) {
        this.pullFrom.delete(cue);
        this.pullsDone.delete(cue);
        this.targetsDone.delete(cue);
      }
    this.pending = 0;
    // Frames planned before the restore are dropped, as the CPU routes' steps are overwritten.
    this.frames = [];
    // The draw vertices of the restored shape; the snapshot's own normals stay (a copy takes the recomputed ones).
    this.kernel.surface(this.mirror.subarray(0, 12 * N), this.mirror.slice(12 * N), this.vertices, false);
    this.revision++;
    this.needsUpload = true;
  }

  /**
   * The cloth's debug lines (`{vertices, colors}`, as `physics.debugRender`): edges by strain, pins, colliders, normals and
   * the wind. Pass the cloth to `PhysicsDebugView.add`. On the WebGPU route it reads the particles back once a frame, so
   * the lines trail the picture by a frame or two.
   */
  debugRender(options?: GPUClothDebugOptions): DebugLines {
    this.live('debugRender');
    if (this.runtime && !this.compat && !this.reading)
      this.reading = this.readBack().finally(() => (this.reading = null));
    const params = resolveClothParams(this.options, this.topology, this.world?.gravity, this.simTime, this.centre());
    const N = this.count;
    return clothDebugLines(
      this.mirror.subarray(0, N * 4),
      this.mirror.subarray(12 * N),
      this.topology,
      [...this.pins.values()],
      this.shapes,
      params.wind,
      options,
    );
  }

  /** The GPU buffer of draw vertices on the WebGPU route (storage and vertex usage), for `drawGPUCloth`; undefined otherwise. */
  get vertexBuffer(): GPUBuffer | undefined {
    return this.compat ? undefined : this.runtime?.vertices;
  }

  /** @internal Engine plugin hook: checks WebGPU and picks the route. */
  setup(engine: Engine): void {
    this.live('setup');
    requireWebGPU(engine, 'GPUCloth');
    const device = engine.gpu!;
    const limit = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
    if (
      this.count * GPU_CLOTH_VERTEX_FLOATS * 4 > limit ||
      Math.ceil(this.count / 64) > device.limits.maxComputeWorkgroupsPerDimension
    )
      throw clothError(`GPUCloth of ${this.count} particles is more than this device holds; use fewer particles.`);
    this.engine = engine;
    this.compat = compatTier(device) === 'webgl2';
    this.stats.backend = this.compat ? 'webgl2-compat' : 'webgpu';
    if (!this.compat) this.build(device);
  }

  /** @internal Registers the step on the frame graph, before the draws. */
  registerPasses(graph: FrameGraph): void {
    graph.add({ name: this.name, order: -10, execute: (c) => c.backend === 'webgpu' && this.simulate(c) });
  }

  /** Seconds of cloth time stepped so far, in whole timesteps (a fresh cloth reads 0; `restore` sets it back). */
  get time(): number {
    return this.simTime;
  }

  /** @internal Each frame, after the physics step: {@link GPUCloth.advanceTime}. */
  onPreUpdate(delta: number): void {
    this.advanceTime(delta);
  }

  /**
   * The frame's update without a draw: takes the frame delta `delta` (seconds, at most 0.25 counted), reads the pins'
   * and colliders' poses now and steps the cloth by the whole timesteps owed. The CPU routes step at once; on WebGPU the
   * frame is planned now and the next simulate pass runs every frame planned since, in order, so a film seek
   * (`@margoengine/cutscene/seek`, which replays each clock's `advanceTime` to a scene's film time) moves the cloth as a
   * continuous run does. The engine calls it each frame after the rigid world's step.
   */
  advanceTime(delta: number): void {
    if (this.disposed) return;
    const params = resolveClothParams(this.options, this.topology, this.world?.gravity, this.simTime, this.centre());
    if (params.paused || !(delta > 0)) return;
    this.pending += Math.min(delta, FRAME_DELTA_CAP);
    const most = Math.max(1, Math.floor(GPU_CLOTH_FRAME_SUBSTEPS / params.substeps));
    let steps = Math.floor(this.pending / params.timestep + 1e-9);
    if (steps > most) {
      steps = most;
      this.pending = 0;
    } else this.pending -= steps * params.timestep;
    if (steps === 0) return;
    // Steps past a target cue wait for the next frame, which starts with the cue.
    const now = this.untilCue(steps, params);
    this.pending += (steps - now) * params.timestep;
    steps = now;
    const frame = this.plan(steps, params);
    if (this.compat || !this.runtime) this.runCPU(frame, steps);
    else this.frames.push({ frame, steps });
  }

  /**
   * Runs every owed frame but the last, each in a submit of its own (a frame writes the slots, pins, colliders and ties
   * its passes read, and the queue's writes land before the next submit), and returns the last for the caller to encode.
   */
  private runOwed(rt: Runtime): { frame: ClothFrame; steps: number } | null {
    const owed = this.frames;
    this.frames = [];
    const last = owed.pop() ?? null;
    for (const planned of owed) {
      const encoder = rt.device.createCommandEncoder();
      this.encode(rt, encoder, planned.frame);
      rt.device.queue.submit([encoder.finish()]);
      this.stats.steps += planned.steps;
    }
    return last;
  }

  private simulate(c: Context): void {
    const rt = this.runtime;
    if (this.disposed || !rt || this.compat) return;
    // Submitted before the owed frames' commands, so it reads the corrections as the last frame left them: never while a
    // frame about to run takes a correction off (it would be read again).
    if (
      !this.frames.some(({ frame }) =>
        frame.ties.some((_, k) => k % GPU_CLOTH_TIE_IN_FLOATS === 3 && frame.ties[k]! > 0),
      )
    )
      this.readTies(rt);
    const planned = this.runOwed(rt);
    if (!planned && !this.needsUpload && this.dirtyMass.size === 0) return;
    this.encode(rt, c.encoder, planned?.frame);
    if (planned) this.stats.steps += planned.steps;
  }

  private build(device: GPUDevice): void {
    const t = this.topology,
      N = this.count,
      owned: GPUBuffer[] = [];
    const buffer = (size: number, usage: number, data?: ArrayBufferView): GPUBuffer => {
      const b = device.createBuffer({
        size: Math.max(16, Math.ceil(size / 4) * 4),
        usage: usage | GPUBufferUsage.COPY_DST,
      });
      owned.push(b);
      if (data) device.queue.writeBuffer(b, 0, data as Uint8Array<ArrayBuffer>);
      return b;
    };
    const S = GPUBufferUsage.STORAGE;
    const slots = buffer(GPU_CLOTH_FRAME_SUBSTEPS * GPU_CLOTH_SLOT_FLOATS * 4, GPUBufferUsage.UNIFORM);
    const state = buffer(N * 48, S | GPUBufferUsage.COPY_SRC);
    const normals = buffer(N * 16, S | GPUBufferUsage.COPY_SRC);
    const pins = buffer(N * 32, S);
    const tethers = buffer(N * 8, S);
    const ties = buffer(
      MAX_GPU_CLOTH_TIE_BODIES * (GPU_CLOTH_TIE_IN_FLOATS + GPU_CLOTH_TIE_OUT_FLOATS) * 4,
      S | GPUBufferUsage.COPY_SRC,
      clearedTies(),
    );
    // ponytail: the target's buffer is made with the cloth (16 bytes a particle) though most cloths set none; make it on
    // the first setTargetShape and rebuild the two bind groups if that memory matters.
    const target = buffer(N * 16, S);
    const fit = buffer(96, S);
    const shapes = buffer(MAX_GPU_CLOTH_COLLIDERS * GPU_CLOTH_COLLIDER_FLOATS * 4, S);
    const edges = buffer(t.edges.byteLength, S, t.edges);
    const adjacency = buffer(t.adjacency.byteLength, S, t.adjacency);
    const triangles = buffer(t.triangles.byteLength, S, t.triangles);
    const uvs = buffer(t.uvs.byteLength, S, t.uvs);
    const vertices = buffer(
      N * GPU_CLOTH_VERTEX_FLOATS * 4,
      S | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC,
      this.vertices,
    );
    const sdfData = this.sdf();
    const sdf = buffer(sdfData.byteLength, S, sdfData);
    const bendWords = t.bends ? buffer(t.bends.words.byteLength, S, t.bends.words) : null;
    const b = t.blocks;
    // With no measured bending, the blocks read one empty element.
    const blockBends = b ? (bendWords ?? buffer(128, S, new Uint32Array(32).fill(0xffffffff))) : null;
    const lists = b ? buffer(b.lists.byteLength, S, b.lists) : null;
    const colours = b ? buffer(b.vertices.byteLength, S, b.vertices) : null;
    const starts = b ? buffer((8 * N + 8) * 4, S) : null;

    const C = GPUShaderStage.COMPUTE;
    const entry = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: C,
      buffer: { type },
    });
    const slotLayout = device.createBindGroupLayout({ entries: [entry(0, 'uniform')] });
    const pipeline = (code: string, types: GPUBufferBindingType[]): [GPUComputePipeline, GPUBindGroupLayout] => {
      const layout = device.createBindGroupLayout({ entries: types.map((type, i) => entry(i, type)) });
      const p = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [slotLayout, layout] }),
        compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
      });
      return [p, layout];
    };
    const group = (layout: GPUBindGroupLayout, entries: GPUBufferBinding[]): GPUBindGroup =>
      device.createBindGroup({ layout, entries: entries.map((resource, binding) => ({ binding, resource })) });
    const RW: GPUBufferBindingType = 'storage',
      RO: GPUBufferBindingType = 'read-only-storage';
    const [integrateP, integrateL] = pipeline(CLOTH_INTEGRATE_WGSL, [RW, RO, RO, RO]);
    const [fitP, fitL] = pipeline(CLOTH_TARGET_FIT_WGSL, [RO, RO, RW]);
    const [normalsP, normalsL] = pipeline(CLOTH_NORMALS_WGSL, [RO, RW, RO, RO]);
    const [pinP, pinL] = pipeline(CLOTH_PIN_WGSL, [RW, RO]);
    const [edgesP, edgesL] = pipeline(CLOTH_EDGES_WGSL, [RW, RO]);
    const bendsPass = t.bends && !b && pipeline(CLOTH_BENDS_WGSL, [RW, RO]);
    let blocks: Runtime['blocks'] = null;
    if (b && blockBends && lists && colours && starts) {
      const [startsP, startsL] = pipeline(CLOTH_STARTS_WGSL, [RO, RO, RO, RO, RW]);
      const [pickP, pickL] = pipeline(CLOTH_START_PICK_WGSL, [RW]);
      const [applyP, applyL] = pipeline(CLOTH_START_APPLY_WGSL, [RW, RO]);
      const [solveP, solveL] = pipeline(CLOTH_BLOCKS_WGSL, [RW, RO, RO, RO, RO]);
      const shared = [{ buffer: edges }, { buffer: blockBends }, { buffer: lists }];
      blocks = {
        starts: [startsP, group(startsL, [{ buffer: state }, ...shared, { buffer: starts }])],
        pick: [pickP, group(pickL, [{ buffer: starts }])],
        apply: [applyP, group(applyL, [{ buffer: state }, { buffer: starts }])],
        solve: [
          solveP,
          b.colors.map(([start, n]) =>
            group(solveL, [{ buffer: state }, ...shared, { buffer: colours, offset: start * 4, size: n * 4 }]),
          ),
        ],
      };
    }
    const [collideP, collideL] = pipeline(CLOTH_COLLIDE_WGSL, [RW, RO, RO]);
    const [tetherP, tetherL] = pipeline(CLOTH_TETHER_WGSL, [RW, RO]);
    const [tiesP, tiesL] = pipeline(CLOTH_TIES_WGSL, [RW, RO, RW, RO]);
    const [tiesEndP, tiesEndL] = pipeline(CLOTH_TIES_END_WGSL, [RW, RO, RO, RW]);
    const [surfaceP, surfaceL] = pipeline(CLOTH_SURFACE_WGSL, [RO, RW, RO, RO, RO, RW]);
    this.runtime = {
      device,
      owned,
      slots,
      state,
      normals,
      pins,
      tethers,
      ties,
      tiesPass: [tiesP, group(tiesL, [{ buffer: state }, { buffer: pins }, { buffer: ties }, { buffer: tethers }])],
      tieRead: false,
      tiesEndLayout: tiesEndL,
      tiesEnd: [tiesEndP, group(tiesEndL, [{ buffer: state }, { buffer: shapes }, { buffer: sdf }, { buffer: ties }])],
      target,
      fit: [fitP, group(fitL, [{ buffer: state }, { buffer: target }, { buffer: fit }])],
      shapes,
      sdf,
      sdfVersion: this.sdfVersion,
      vertices,
      slotLayout,
      slotGroups: [],
      collideLayout: collideL,
      integrate: [
        integrateP,
        group(integrateL, [{ buffer: state }, { buffer: normals }, { buffer: target }, { buffer: fit }]),
      ],
      normalsPass: [
        normalsP,
        group(normalsL, [{ buffer: state }, { buffer: normals }, { buffer: adjacency }, { buffer: triangles }]),
      ],
      pin: [pinP, group(pinL, [{ buffer: state }, { buffer: pins }])],
      edges: [
        edgesP,
        t.colors.map(([start, n]) =>
          group(edgesL, [{ buffer: state }, { buffer: edges, offset: start * 16, size: n * 16 }]),
        ),
      ],
      bends:
        bendsPass && bendWords
          ? [
              bendsPass[0],
              t.bends!.colors.map(([start, n]) =>
                group(bendsPass[1], [{ buffer: state }, { buffer: bendWords, offset: start * 128, size: n * 128 }]),
              ),
            ]
          : null,
      blocks,
      collide: [collideP, group(collideL, [{ buffer: state }, { buffer: shapes }, { buffer: sdf }])],
      tether: [tetherP, group(tetherL, [{ buffer: state }, { buffer: tethers }])],
      surface: [
        surfaceP,
        group(surfaceL, [
          { buffer: state },
          { buffer: normals },
          { buffer: adjacency },
          { buffer: triangles },
          { buffer: uvs },
          { buffer: vertices },
        ]),
      ],
    };
    this.needsUpload = true;
    this.tethersUploaded = false;
    this.targetDirty = this.target !== null;
  }

  /** Encodes one frame's substeps and a surface pass after each step (or only the pending uploads). */
  private encode(rt: Runtime, encoder: GPUCommandEncoder, frame?: ClothFrame): void {
    const q = rt.device.queue,
      N = this.count;
    if (this.needsUpload) {
      q.writeBuffer(rt.state, 0, this.mirror as Float32Array<ArrayBuffer>, 0, N * 12);
      q.writeBuffer(rt.normals, 0, this.mirror as Float32Array<ArrayBuffer>, N * 12, N * 4);
      q.writeBuffer(rt.vertices, 0, this.vertices as Float32Array<ArrayBuffer>);
      this.needsUpload = false;
      this.dirtyMass.clear();
    }
    for (const i of this.dirtyMass)
      q.writeBuffer(rt.state, i * 16 + 12, this.mirror as Float32Array<ArrayBuffer>, i * 4 + 3, 1);
    this.dirtyMass.clear();
    if (!frame || frame.slotCount === 0) return;
    if (this.targetDirty && this.target) {
      q.writeBuffer(rt.target, 0, this.target as Float32Array<ArrayBuffer>);
      this.targetDirty = false;
    }
    if (rt.sdfVersion !== this.sdfVersion) {
      if (frame.sdf.byteLength > rt.sdf.size) {
        rt.sdf.destroy();
        rt.owned.splice(rt.owned.indexOf(rt.sdf), 1);
        rt.sdf = rt.device.createBuffer({
          size: frame.sdf.byteLength,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        rt.owned.push(rt.sdf);
        rt.collide[1] = rt.device.createBindGroup({
          layout: rt.collideLayout,
          entries: [rt.state, rt.shapes, rt.sdf].map((buffer, binding) => ({ binding, resource: { buffer } })),
        });
        rt.tiesEnd[1] = rt.device.createBindGroup({
          layout: rt.tiesEndLayout,
          entries: [rt.state, rt.shapes, rt.sdf, rt.ties].map((buffer, binding) => ({ binding, resource: { buffer } })),
        });
      }
      q.writeBuffer(rt.sdf, 0, frame.sdf as Float32Array<ArrayBuffer>);
      rt.sdfVersion = this.sdfVersion;
    }
    if (frame.tethers && (!this.tethers || !this.tethersUploaded)) {
      q.writeBuffer(rt.tethers, 0, this.tetherTable() as Uint32Array<ArrayBuffer>);
      this.tethersUploaded = true;
    }
    q.writeBuffer(rt.slots, 0, frame.slots as Float32Array<ArrayBuffer>, 0, frame.slotCount * GPU_CLOTH_SLOT_FLOATS);
    if (frame.pinCount) q.writeBuffer(rt.pins, 0, frame.pins as Float32Array<ArrayBuffer>, 0, frame.pinCount * 8);
    if (frame.tieBodies.length)
      q.writeBuffer(
        rt.ties,
        0,
        frame.ties as Float32Array<ArrayBuffer>,
        0,
        frame.tieBodies.length * GPU_CLOTH_TIE_IN_FLOATS,
      );
    if (frame.colliderCount)
      q.writeBuffer(
        rt.shapes,
        0,
        frame.colliders as Float32Array<ArrayBuffer>,
        0,
        frame.colliderCount * GPU_CLOTH_COLLIDER_FLOATS,
      );
    while (rt.slotGroups.length < frame.slotCount)
      rt.slotGroups.push(
        rt.device.createBindGroup({
          layout: rt.slotLayout,
          entries: [{ binding: 0, resource: { buffer: rt.slots, offset: rt.slotGroups.length * 256, size: 256 } }],
        }),
      );
    const groups = Math.ceil(N / 64),
      drag = frame.slots[12]! > 0,
      pull = frame.slots[23]! > 0;
    const pass = encoder.beginComputePass();
    try {
      for (let s = 0; s < frame.slotCount; s++) {
        pass.setBindGroup(0, rt.slotGroups[s]!);
        if (drag) {
          pass.setPipeline(rt.normalsPass[0]);
          pass.setBindGroup(1, rt.normalsPass[1]);
          pass.dispatchWorkgroups(groups);
        }
        if (pull) {
          // The target shape fitted to the cloth as it is, for the integrate's pull.
          pass.setPipeline(rt.fit[0]);
          pass.setBindGroup(1, rt.fit[1]);
          pass.dispatchWorkgroups(1);
        }
        pass.setPipeline(rt.integrate[0]);
        pass.setBindGroup(1, rt.integrate[1]);
        pass.dispatchWorkgroups(groups);
        if (frame.pinCount) {
          pass.setPipeline(rt.pin[0]);
          pass.setBindGroup(1, rt.pin[1]);
          pass.dispatchWorkgroups(Math.ceil(frame.pinCount / 64));
        }
        const blocks = rt.blocks;
        if (blocks) {
          // The start's safeguard, then the sweeps colour by colour (cloth-kernel/src/lib.rs does the same).
          pass.setPipeline(blocks.starts[0]);
          pass.setBindGroup(1, blocks.starts[1]);
          pass.dispatchWorkgroups(groups);
          pass.setPipeline(blocks.pick[0]);
          pass.setBindGroup(1, blocks.pick[1]);
          pass.dispatchWorkgroups(1);
          pass.setPipeline(blocks.apply[0]);
          pass.setBindGroup(1, blocks.apply[1]);
          pass.dispatchWorkgroups(groups);
          pass.setPipeline(blocks.solve[0]);
          const colors = this.topology.blocks!.colors,
            sweeps = new Uint32Array(frame.slots.buffer)[s * GPU_CLOTH_SLOT_FLOATS + 22]!;
          for (let k = 0; k < sweeps; k++)
            for (let c = 0; c < colors.length; c++) {
              pass.setBindGroup(1, blocks.solve[1][c]!);
              pass.dispatchWorkgroups(Math.ceil(colors[c]![1] / 64));
            }
        } else {
          pass.setPipeline(rt.edges[0]);
          for (let c = 0; c < this.topology.colors.length; c++) {
            pass.setBindGroup(1, rt.edges[1][c]!);
            pass.dispatchWorkgroups(Math.ceil(this.topology.colors[c]![1] / 64));
          }
        }
        if (rt.bends) {
          pass.setPipeline(rt.bends[0]);
          const colors = this.topology.bends!.colors;
          for (let c = 0; c < colors.length; c++) {
            pass.setBindGroup(1, rt.bends[1][c]!);
            pass.dispatchWorkgroups(Math.ceil(colors[c]![1] / 64));
          }
        }
        if (frame.tieBodies.length) {
          // The ties both ways, one invocation in pin order (cloth-kernel solve_ties).
          pass.setPipeline(rt.tiesPass[0]);
          pass.setBindGroup(1, rt.tiesPass[1]);
          pass.dispatchWorkgroups(1);
        }
        if (frame.tethers) {
          pass.setPipeline(rt.tether[0]);
          pass.setBindGroup(1, rt.tether[1]);
          pass.dispatchWorkgroups(groups);
        }
        if (frame.colliderCount) {
          pass.setPipeline(rt.collide[0]);
          pass.setBindGroup(1, rt.collide[1]);
          pass.dispatchWorkgroups(groups);
        }
        if (frame.tieBodies.length) {
          // The colliders on tied bodies and the bodies' velocities, one invocation (cloth-kernel contact_ties, end_ties).
          pass.setPipeline(rt.tiesEnd[0]);
          pass.setBindGroup(1, rt.tiesEnd[1]);
          pass.dispatchWorkgroups(1);
        }
        if ((s + 1) % frame.substeps === 0) {
          // The surface at the end of each step: the next step's drag reads its normals.
          pass.setPipeline(rt.surface[0]);
          pass.setBindGroup(1, rt.surface[1]);
          pass.dispatchWorkgroups(groups);
        }
      }
    } finally {
      pass.end();
    }
  }

  private release(): void {
    for (const b of this.runtime?.owned ?? []) b.destroy();
    this.runtime = undefined;
    this.frames = [];
  }

  /** @internal Rebuilds the GPU buffers after a device restore; the cloth goes on from the last state read back. */
  onDeviceRestored(engine: Engine): void {
    this.release();
    this.setup(engine);
  }

  /** Frees the GPU buffers and leaves the engine. Safe to call twice; `using` works. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.kernel.dispose();
    this.engine?.sceneOf(this)?.removePlugin(this.name);
    this.release();
    this.engine = undefined;
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}
