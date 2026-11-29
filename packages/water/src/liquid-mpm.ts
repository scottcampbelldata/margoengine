/// <reference lib="esnext.disposable" preserve="true" />
// GPULiquid (`@margoengine/water/liquid`): a real-time particle liquid stepped by MLS-MPM (Hu et al. 2018) in five compute
// passes a substep, held by the container's walls, stirred by the pointer, pushed by rigid colliders (and pushing back
// through `forces`), and drawn as a liquid surface by ParticleLiquid straight from the particle buffer. On the WebGL2
// compatibility layer the CPU twin (liquid-mpm-sim.ts) steps it and the same surface draws it. Sources: docs/clean-room.md,
// "GPU particle liquid".
import type { EngineKernel } from '@margoengine/core';
import {
  engineRuntime,
  type Engine,
  type EnginePlugin,
  type FrameGraph,
  type PassContext,
} from '@margoengine/core/extension';
import { reportBackend } from '../../shared/compat.js';
import { fault } from '../../shared/errors.js';
import { requireWebGPU } from '../../shared/require-webgpu.js';
import { applyView } from '../../shared/view-rect.js';
import { loadAttachments } from '../../shared/load-attachments.js';
import { ParticleLiquid, type ParticleLiquidOptions } from './liquid.js';
import {
  LIQUID_CLEAR_WGSL,
  LIQUID_DEBUG_FLOATS,
  LIQUID_DEBUG_LINES_WGSL,
  LIQUID_DEBUG_PARTICLES_WGSL,
  LIQUID_G2P_WGSL,
  LIQUID_COMMIT_WGSL,
  LIQUID_COUNT_WGSL,
  LIQUID_EMIT_FLOATS,
  LIQUID_EMIT_WGSL,
  LIQUID_GRID_WGSL,
  LIQUID_NORMALS_WGSL,
  LIQUID_SCAN_WGSL,
  LIQUID_SCATTER_WGSL,
  LIQUID_SETTLE_WGSL,
  LIQUID_P2G_WGSL,
  LIQUID_MAC_BOUNDARY_WGSL,
  LIQUID_MAC_CLEAR_WGSL,
  LIQUID_MAC_G2P_WGSL,
  LIQUID_MAC_GRID_WGSL,
  LIQUID_MAC_P2G_WGSL,
  LIQUID_MAC_STRESS_WGSL,
  LIQUID_MULTIGRID_ALPHA_WGSL,
  LIQUID_MULTIGRID_BETA_WGSL,
  LIQUID_MULTIGRID_CHECK_WGSL,
  LIQUID_MULTIGRID_COARSEN_WGSL,
  LIQUID_MULTIGRID_DOT_WGSL,
  LIQUID_MULTIGRID_FINE_WGSL,
  LIQUID_MULTIGRID_LOAD_WGSL,
  LIQUID_MULTIGRID_MATVEC_WGSL,
  LIQUID_MULTIGRID_RESTRICT_WGSL,
  LIQUID_MULTIGRID_SMOOTH_WGSL,
  LIQUID_PROJECT_ALPHA_WGSL,
  LIQUID_PROJECT_BETA_WGSL,
  LIQUID_PROJECT_CELLS_WGSL,
  LIQUID_PROJECT_FINAL_WGSL,
  LIQUID_PROJECT_MATVEC_WGSL,
  LIQUID_PROJECT_START_WGSL,
  LIQUID_PROJECT_UPDATE_WGSL,
  LIQUID_PROJECT_VOLUME_WGSL,
  LIQUID_SIM_FLOATS,
  LIQUID_STRESS_WGSL,
} from './liquid-mpm-shaders.js';
import {
  createLiquidState,
  LIQUID_ADHESION_REACH,
  LIQUID_FLUID_SHARE,
  LIQUID_FORCE_FIXED,
  LIQUID_VOLUME_RATE,
  liquidCells,
  liquidSolveWork,
  MULTIGRID_LEVELS,
  multigridLevelDims,
  LIQUID_GAMMA,
  LIQUID_COLOR_OFFSET,
  LIQUID_GRID_STRIDE,
  LIQUID_PARTICLE_FLOATS,
  advanceEmission,
  emitterCounts,
  liquidError,
  MAX_LIQUID_EMITTERS,
  MAX_LIQUID_MESH_SAMPLES,
  liquidSubsteps,
  MAX_LIQUID_COLLIDERS,
  resolveLiquidParams,
  stepLiquidCPU,
  type GPULiquidOptions,
  type LiquidCollider,
  type LiquidDebugOptions,
  type LiquidForce,
  type LiquidPointer,
  type LiquidSnapshot,
  type LiquidState,
  type LiquidStats,
  type LiquidVec3,
  type ResolvedLiquidParams,
} from './liquid-mpm-sim.js';

export {
  MAX_LIQUID_EMITTERS,
  emitterPoint,
  inDrain,
  LIQUID_COLOR_OFFSET,
  LIQUID_GRID_STRIDE,
  MAX_LIQUIDS,
  bakeLiquidMesh,
  colliderDistance,
  createLiquidState,
  LIQUID_PARTICLE_FLOATS,
  liquidStateHash,
  liquidSolveWork,
  liquidSurfaceNormals,
  liquidSubsteps,
  MAX_GPU_LIQUID_NODES,
  MAX_GPU_LIQUID_PARTICLES,
  MAX_LIQUID_COLLIDERS,
  MAX_LIQUID_MESH_SAMPLES,
  MAX_LIQUID_MESH_WORK,
  resolveLiquidParams,
  stepLiquidCPU,
  wallFilmDepth,
  wallFrictionVelocity,
} from './liquid-mpm-sim.js';
export type {
  GPULiquidOptions,
  LiquidBox,
  LiquidCollider,
  LiquidDebugOptions,
  LiquidForce,
  LiquidDrain,
  LiquidEmitter,
  LiquidKindOptions,
  LiquidMeshBakeOptions,
  LiquidMeshShape,
  LiquidPointer,
  LiquidSnapshot,
  LiquidState,
  LiquidStats,
  LiquidVec3,
  LiquidWall,
  ResolvedCollider,
  ResolvedDrain,
  ResolvedEmitter,
  ResolvedLiquidKind,
  ResolvedLiquidParams,
} from './liquid-mpm-sim.js';

type Context = Extract<PassContext, { backend: 'webgpu' }>;
type Pass = [GPUComputePipeline, GPUBindGroup];

declare const GPUBufferUsage: {
  UNIFORM: number;
  STORAGE: number;
  COPY_DST: number;
  COPY_SRC: number;
  MAP_READ: number;
  INDIRECT: number;
};
declare const GPUMapMode: { READ: number };

/** Longest frame delta one frame advances the liquid by, in seconds. */
const FRAME_DELTA_CAP = 1 / 30;
const FORCE_BYTES = MAX_LIQUID_COLLIDERS * 8 * 4;

/** Options of {@link GPULiquid.attach}: the liquid's, plus its surface. */
export interface GPULiquidAttachOptions extends GPULiquidOptions {
  /**
   * The liquid surface, drawn by a ParticleLiquid from the particle buffer: its options without `particles`, or false for
   * none. Default `{ radius: particle spacing }` with ParticleLiquid's other defaults.
   */
  surface?: false | Omit<ParticleLiquidOptions, 'particles'>;
}

/**
 * A rigid body {@link GPULiquid.link} couples to the liquid. A `PhysicsBody` of `@margoengine/physics` is one; any object
 * with these members works.
 */
export interface LiquidLinkBody {
  /** World position of the body's origin. */
  readonly position: ArrayLike<number>;
  /** World orientation, a unit quaternion [x, y, z, w]. */
  readonly rotation: ArrayLike<number>;
  /** Linear velocity of the centre of mass in m/s. */
  readonly linearVelocity: ArrayLike<number>;
  /** Angular velocity in rad/s. */
  readonly angularVelocity: ArrayLike<number>;
  /** Velocity of the body at a world point; without it, linearVelocity + angularVelocity x (point - position). */
  velocityAtPoint?(point: [number, number, number]): ArrayLike<number>;
  /** Applies an impulse in N s at a world point. */
  applyImpulse(impulse: [number, number, number], point?: [number, number, number]): unknown;
  /** Applies an angular impulse in N m s. */
  applyTorqueImpulse(torque: [number, number, number]): unknown;
}

/** A linked body's collider: a collider whose `position` (default [0, 0, 0]) and `rotation` place it in the body's frame. */
export type LiquidLinkCollider = Omit<LiquidCollider, 'position'> & { position?: LiquidVec3 };

/** A body coupled to the liquid both ways by {@link GPULiquid.link}. */
export interface LiquidLink {
  /** The body. */
  readonly body: LiquidLinkBody;
  /** Its collider shape; `position` and `rotation` place it in the body's frame. */
  readonly collider: LiquidLinkCollider;
  /** Ends the coupling; the body keeps what it has taken. */
  unlink(): void;
}

interface LinkEntry extends LiquidLink {
  /** World centre of the collider at the last step, where its impulse acts. */
  center: [number, number, number];
}

let nextLiquidId = 0;

/**
 * A GPU particle liquid (`@margoengine/water/liquid`), an engine plugin.
 *
 * On WebGPU every substep runs on the GPU (five compute passes, no readback): particles scatter mass and APIC momentum to
 * a grid, take their density back and scatter Tait pressure and viscous stress, the grid adds gravity, the pointer,
 * colliders and walls, and the particles gather their new velocity. With `profile: 'accurate'` the velocity lives on a
 * staggered grid and the Tait pressure gives way to a pressure projection each substep (conjugate gradients on the GPU,
 * no readback), which keeps the liquid incompressible. Sums are fixed-point integers, so the same options
 * give the same state on the same GPU and driver, also after `snapshot` and `restore`. On the WebGL2 compatibility layer
 * the CPU twin runs the same passes (`stats.backend` is `'webgl2-compat'`); keep counts there to a few thousand.
 * Throws a coded `MargoError` (help link) for any bad option.
 */
export class GPULiquid implements EnginePlugin {
  /** Unique plugin name registered on the engine's frame graph. */
  readonly name: string;
  /** Live options; change the pointer, colliders and debug view through their setters. */
  readonly options: GPULiquidOptions;
  /** Particles at the start, fixed at construction. */
  readonly count: number;
  /** Particle slots, the most alive at once (`capacity`, default `count`); the particle buffer holds this many. */
  readonly capacity: number;
  /** Live statistics. */
  readonly stats: LiquidStats;
  /** The surface `attach` made, or undefined. Its `options` are live. */
  surface?: ParticleLiquid;
  /**
   * What each collider (`options.colliders`, then the linked bodies) took from the liquid, in N and N m: on WebGPU the
   * mean over the frames since the last read (read back by itself every frame while there are colliders, so usually one
   * frame behind), on the WebGL2 layer the last stepped frame.
   */
  forces: LiquidForce[] = [];

  private engine?: Engine;
  private device?: GPUDevice;
  private disposed = false;
  private compat = false;
  private params: ResolvedLiquidParams;
  private pending?: LiquidSnapshot;
  /** The emitters' counts and owed fractions, kept on the CPU for both backends. */
  private emission = new Float64Array(2 * MAX_LIQUID_EMITTERS);
  private needsInit = true;
  private cpuState?: LiquidState;
  private clocked = false;
  private ticked = false;
  private pendingDelta = 0;
  /** Seconds stepped since the force sums were last read and cleared. */
  private forceTime = 0;
  private pulling?: Promise<LiquidForce[]>;
  private links: LinkEntry[] = [];
  private sdfBuf?: GPUBuffer;
  /** Surface normals a node, made on the first step with surface tension (16 bytes until then). */
  private surfBuf?: GPUBuffer;
  private sdfKey: readonly unknown[] = [];
  private sdfOffsets: number[] = [];
  private lastPointer?: LiquidVec3;
  private surfaceHidden?: boolean;

  private owned: { destroy(): void }[] = [];
  private particleBuf?: GPUBuffer;
  private simUniform?: GPUBuffer;
  private gridBuf?: GPUBuffer;
  private forceBuf?: GPUBuffer;
  /** Word 0: the live particle count. */
  private tallyBuf?: GPUBuffer;
  private emitUniform?: GPUBuffer;
  /** Compaction: the block counts (and total), the block count, the particles' new order. */
  private blockBuf?: GPUBuffer;
  private spanBuf?: GPUBuffer;
  private scratchBuf?: GPUBuffer;
  private readonly emitData = new ArrayBuffer(LIQUID_EMIT_FLOATS * 4);
  private debugUniform?: GPUBuffer;
  private lineBuf?: GPUBuffer;
  private lineCount = 0;
  private compute?: {
    clear: Pass;
    p2g: Pass;
    stress: Pass;
    normals: Pass;
    grid: Pass;
    g2p: Pass;
    emit: Pass;
    commit: Pass;
    count: Pass;
    scan: Pass;
    scatter: Pass;
    settle: Pass;
  };
  /** The accurate profile's staggered grid and projection: its buffers (made on its first substep) and passes. */
  private project?: {
    faceMass: GPUBuffer;
    faces: GPUBuffer;
    cells: GPUBuffer;
    solve: GPUBuffer;
    args: GPUBuffer;
    uniform: GPUBuffer;
    passes?: Record<
      | 'clear'
      | 'p2g'
      | 'stress'
      | 'grid'
      | 'boundary'
      | 'cells'
      | 'volume'
      | 'start'
      | 'matvec'
      | 'alpha'
      | 'update'
      | 'beta'
      | 'final'
      | 'g2p',
      Pass
    >;
    /**
     * The multigrid preconditioner (made when `pressureSolver` is `'multigrid'`): every level's records in one buffer,
     * the levels' uniforms, and its passes, per level where a pass works on one.
     */
    multigrid?: {
      levels: number;
      buffer: GPUBuffer;
      uniform: GPUBuffer;
      fine: Pass;
      load: Pass;
      dot: Pass;
      beta: Pass;
      matvec: Pass;
      alpha: Pass;
      check: Pass;
      coarsen: Pass[];
      restrict: Pass[];
      /** Per level: the sweep over the black cells, the same after the coarser level's correction, and over the red. */
      smooth: [Pass, Pass, Pass][];
    };
  };
  private debugPipelines = new Map<string, [GPURenderPipeline, GPUBindGroup, GPURenderPipeline]>();
  private lineGroups = new Map<GPURenderPipeline, GPUBindGroup>();

  private readonly simData = new ArrayBuffer(LIQUID_SIM_FLOATS * 4);
  private readonly simU32 = new Uint32Array(this.simData);
  private readonly simF32 = new Float32Array(this.simData);
  private readonly debugData = new Float32Array(LIQUID_DEBUG_FLOATS);
  private readonly attachments = loadAttachments();
  private readonly colorAttachment: GPURenderPassColorAttachment = this.attachments.color;
  private readonly depthAttachment: GPURenderPassDepthStencilAttachment = this.attachments.depth;
  private readonly passDesc: GPURenderPassDescriptor = {
    colorAttachments: [this.colorAttachment],
    depthStencilAttachment: this.depthAttachment,
  };
  private readonly lineDepth: GPURenderPassDepthStencilAttachment = { view: undefined!, depthReadOnly: true };
  private readonly linePassDesc: GPURenderPassDescriptor = {
    colorAttachments: [this.colorAttachment],
    depthStencilAttachment: this.lineDepth,
  };

  /** Creates a liquid; pass it to `engine.use(liquid)` (no surface), or use {@link GPULiquid.attach}. */
  constructor(options: GPULiquidOptions = {}) {
    this.params = resolveLiquidParams(options);
    this.options = { ...options, count: this.params.count, debug: { ...this.params.debug } };
    this.count = this.params.count;
    this.capacity = this.params.capacity;
    this.name = `water:gpu-liquid:${++nextLiquidId}`;
    const p = this.params;
    this.stats = {
      count: this.count,
      backend: 'webgpu',
      dims: p.dims,
      nodes: p.nodes,
      cellSize: p.cellSize,
      restDensity: p.restDensity,
      steps: 0,
      frameSubsteps: 0,
      substep: 0,
      realTime: true,
      dispatches: 0,
      debugDraws: 0,
      live: this.count,
      capacity: this.capacity,
      pressureIterations: 0,
      pressureResidual: 0,
      pressureWork: 0,
    };
  }

  /** Creates a {@link GPULiquid}, attaches it to `engine` and adds its surface to the scene's PostStack. */
  static attach(engine: EngineKernel, options: GPULiquidAttachOptions = {}): GPULiquid {
    const { surface, ...rest } = options;
    if (surface !== undefined && surface !== false && (!surface || typeof surface !== 'object'))
      throw liquidError('GPULiquid surface must be ParticleLiquid options or false');
    const liquid = new GPULiquid(rest);
    engineRuntime(engine).use(liquid);
    if (surface !== false) {
      const buffer = (device: GPUDevice) => liquid.particleBuffer(device);
      liquid.surface = ParticleLiquid.attach(engine, {
        radius: liquid.spacing,
        ...surface,
        origin: liquid.origin,
        particles: {
          positions: buffer,
          velocities: buffer,
          count: liquid.capacity,
          stride: LIQUID_PARTICLE_FLOATS,
          offset: 0,
          velocityOffset: 4,
          // Several liquids or mixing colours tint the surface with each particle's own colour.
          ...(rest.liquids || rest.mixing ? { colorOffset: LIQUID_COLOR_OFFSET } : {}),
        },
      });
    }
    return liquid;
  }

  /** The start lattice's mean particle spacing in world units, the surface's default sprite radius. */
  get spacing(): number {
    const [x, y, z] = this.params.lattice;
    return Math.cbrt(x * y * z);
  }

  /** Mass of one particle in kg: density times the start lattice's volume per particle. */
  get particleMass(): number {
    return this.params.particleMass;
  }

  private assertAlive(action: string): void {
    if (this.disposed)
      throw fault('disposed', `GPULiquid.${action} cannot run after dispose(); attach a new GPULiquid`);
  }

  /** The options' colliders followed by every linked body's, placed from the body's pose and velocity. */
  private allColliders(extra: LiquidCollider[] = []): LiquidCollider[] {
    const own = this.options.colliders ?? [];
    if (!this.links.length && !extra.length) return own as LiquidCollider[];
    const at = this.origin;
    return [...own, ...this.links.map((l) => linkedCollider(l, at)), ...extra];
  }

  /**
   * World position of the liquid's frame, `originCell * originCellSize`: a particle at p in the buffer (and every
   * position in the options) lies at origin + p in the world.
   */
  get origin(): [number, number, number] {
    const c = this.options.originCell ?? [0, 0, 0];
    const s = this.options.originCellSize ?? 4096;
    return [c[0] * s, c[1] * s, c[2] * s];
  }

  /**
   * Moves the world's origin by `delta` whole cells (as `PhysicsWorld.shiftOrigin` does when it follows a camera or a
   * ship): the liquid's cell becomes `originCell - delta` and its surface follows, so it draws where it did relative to
   * the moved world, and no bit of the particles, the grid or the step changes. All or nothing.
   */
  shiftOrigin(delta: readonly [number, number, number]): this {
    this.assertAlive('shiftOrigin');
    if (!Array.isArray(delta) || delta.length !== 3 || delta.some((v) => !Number.isInteger(v)))
      throw liquidError(`GPULiquid.shiftOrigin delta must be three integers (whole cells), not ${String(delta)}`);
    const c = this.options.originCell ?? [0, 0, 0];
    const moved: [number, number, number] = [c[0] - delta[0]!, c[1] - delta[1]!, c[2] - delta[2]!];
    resolveLiquidParams({ ...this.options, originCell: moved }, this.count);
    this.flushForces();
    this.options.originCell = moved;
    if (this.surface) this.surface.options.origin = this.origin;
    return this;
  }

  private resolve(): ResolvedLiquidParams {
    const p = (this.params = resolveLiquidParams({ ...this.options, colliders: this.allColliders() }, this.count));
    const base = p.colliders.length - this.links.length;
    this.links.forEach((l, i) => {
      const c = p.colliders[base + i]!.position;
      l.center = [c[0], c[1], c[2]];
    });
    return p;
  }

  /**
   * Couples `body` to the liquid both ways: every frame its collider follows the body's pose and velocity and pushes the
   * liquid, and the body takes the liquid's impulse on it (`applyImpulse` at the collider's centre and
   * `applyTorqueImpulse`) each time the force sums are read, so every impulse reaches it exactly once. `collider`'s
   * `position` and `rotation` place the shape in the body's frame (default its origin); its velocities come from the
   * body. Counts toward the 8 colliders.
   */
  link(body: LiquidLinkBody, collider: LiquidLinkCollider): LiquidLink {
    this.assertAlive('link');
    for (const key of ['position', 'rotation', 'linearVelocity', 'angularVelocity'] as const)
      if (!body || typeof body !== 'object' || !body[key] || typeof body[key].length !== 'number')
        throw liquidError(
          `GPULiquid.link body.${key} must be an array; pass a PhysicsBody or a body with position, rotation, linearVelocity and angularVelocity`,
        );
    if (typeof body.applyImpulse !== 'function' || typeof body.applyTorqueImpulse !== 'function')
      throw liquidError('GPULiquid.link body needs applyImpulse(impulse, point) and applyTorqueImpulse(torque)');
    if (this.links.some((l) => l.body === body))
      throw liquidError('GPULiquid.link: this body is linked already; unlink it first');
    const entry: LinkEntry = { body, collider, center: [0, 0, 0], unlink: () => this.unlink(entry) };
    resolveLiquidParams(
      { ...this.options, colliders: this.allColliders([linkedCollider(entry, this.origin)]) },
      this.count,
    );
    this.flushForces();
    this.links.push(entry);
    return entry;
  }

  private unlink(entry: LinkEntry): void {
    const i = this.links.indexOf(entry);
    if (i < 0 || this.disposed) return;
    this.flushForces();
    this.links.splice(i, 1);
    const n = this.allColliders().length;
    if (this.forces.length > n) this.forces.length = n;
  }

  /** Reads the force sums of the steps so far before the colliders change, so no sum spans two collider lists. */
  private flushForces(): void {
    if (this.compat || !this.device || !this.forceBuf || !(this.forceTime > 0)) return;
    this.pull().catch((error: unknown) => {
      if (!this.disposed) this.engine?.onError(error as Error);
    });
  }

  /** Sets the pointer (a stirring stick), or null for none. Its velocity comes from its motion unless given. */
  setPointer(pointer: LiquidPointer | null): void {
    this.assertAlive('setPointer');
    resolveLiquidParams({ ...this.options, pointer }, this.count);
    if (!pointer) this.lastPointer = undefined;
    this.options.pointer = pointer;
  }

  /** Replaces the colliders (up to 8); `forces` follows the same order. */
  setColliders(colliders: readonly LiquidCollider[]): void {
    this.assertAlive('setColliders');
    const at = this.origin;
    resolveLiquidParams(
      { ...this.options, colliders: [...colliders, ...this.links.map((l) => linkedCollider(l, at))] },
      this.count,
    );
    this.flushForces();
    this.options.colliders = colliders;
    const n = colliders.length + this.links.length;
    if (this.forces.length > n) this.forces.length = n;
  }

  /** Merges debug view settings. */
  setDebug(debug: LiquidDebugOptions): void {
    this.assertAlive('setDebug');
    if (!debug || typeof debug !== 'object')
      throw liquidError('GPULiquid.setDebug takes an object, for example { enabled: true }');
    const merged = { ...this.options.debug, ...debug };
    resolveLiquidParams({ ...this.options, debug: merged }, this.count);
    this.options.debug = merged;
  }

  /** The current debug view settings with their defaults filled in. */
  getDebug(): Required<LiquidDebugOptions> {
    return { ...this.resolve().debug };
  }

  /** Starts the liquid again from its fill block, jittered by `seed` (default `options.seed`). */
  reset(seed?: number): void {
    this.assertAlive('reset');
    resolveLiquidParams({ ...this.options, seed: seed ?? this.options.seed }, this.count);
    if (seed !== undefined) this.options.seed = seed;
    this.pending = undefined;
    this.needsInit = true;
    this.stats.steps = 0;
  }

  /**
   * Advances the liquid by `dt` seconds now (0 to 1, in equal substeps of at most `cellSize * 0.4 / speedOfSound`), also
   * while `paused`. Call it between frames; needs the liquid attached. A pointer without a velocity is still here.
   */
  step(dt: number): void {
    this.assertAlive('step');
    const device = this.device;
    if (!device) throw fault('state', 'GPULiquid.step needs the liquid attached; call GPULiquid.attach(engine) first');
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt < 0 || dt > 1)
      throw liquidError(`GPULiquid step dt is ${String(dt)}; pass seconds from 0 to 1`);
    const params = this.resolve();
    this.ensureResources(device);
    const { n, h } = liquidSubsteps(params, dt);
    if (!n) return;
    if (this.compat) {
      this.stepCompat(device, params, dt, Infinity);
      return;
    }
    const encoder = device.createCommandEncoder();
    this.encodeSteps(encoder, device, params, n, h);
    device.queue.submit([encoder.finish()]);
  }

  /** Copies the particles, read back from the GPU (or the CPU twin on the WebGL2 layer); `restore` takes it back. */
  async snapshot(signal?: AbortSignal): Promise<LiquidSnapshot> {
    this.assertAlive('snapshot');
    signal?.throwIfAborted();
    const device = this.device;
    if (!device)
      throw fault('state', 'GPULiquid.snapshot needs the liquid attached; call GPULiquid.attach(engine) first');
    this.ensureResources(device);
    const steps = this.stats.steps;
    const emission = this.emission.slice();
    if (this.compat) {
      const s = this.cpuState!;
      return {
        count: this.capacity,
        live: s.live,
        steps,
        emission: s.emission.slice(),
        particles: s.particles.slice(),
      };
    }
    const bytes = this.capacity * LIQUID_PARTICLE_FLOATS * 4;
    const staging = device.createBuffer({ size: bytes + 48, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(this.particleBuf!, 0, staging, 0, bytes);
      encoder.copyBufferToBuffer(this.tallyBuf!, 0, staging, bytes, 16);
      // The accurate profile's last solve: rz, alpha, beta, goal, iterations, done.
      if (this.project) encoder.copyBufferToBuffer(this.project.solve, 0, staging, bytes + 16, 32);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      signal?.throwIfAborted();
      const range = staging.getMappedRange();
      const live = new Uint32Array(range, bytes, 4)[0]!;
      this.stats.live = live;
      if (this.project) {
        const [rz, , , goal, iterations] = new Float32Array(range, bytes + 16, 8);
        const first = goal! / this.params.pressureTolerance ** 2;
        this.stats.pressureIterations = iterations!;
        this.stats.pressureWork = iterations! * liquidSolveWork(this.params);
        this.stats.pressureResidual = first > 0 ? Math.sqrt(rz! / first) : 0;
      }
      return { count: this.capacity, live, steps, emission, particles: new Float32Array(range.slice(0, bytes)) };
    } finally {
      staging.destroy();
    }
  }

  /**
   * Puts the liquid back to a `snapshot` of a liquid of the same capacity; the steps after it repeat exactly. The whole
   * snapshot is checked (capacity, length, live count, emitters' state, the live particles' values finite, inside the
   * container and of a liquid this one has) before anything changes; the slots past the live count are emptied.
   */
  restore(snapshot: LiquidSnapshot): void {
    this.assertAlive('restore');
    const F = LIQUID_PARTICLE_FLOATS;
    if (
      !snapshot ||
      snapshot.count !== this.capacity ||
      !(snapshot.particles instanceof Float32Array) ||
      snapshot.particles.length !== this.capacity * F ||
      !Number.isSafeInteger(snapshot.steps) ||
      snapshot.steps < 0 ||
      !Number.isSafeInteger(snapshot.live) ||
      snapshot.live < 0 ||
      snapshot.live > this.capacity ||
      !(snapshot.emission instanceof Float64Array) ||
      snapshot.emission.length !== 2 * MAX_LIQUID_EMITTERS ||
      snapshot.emission.some((v) => !Number.isFinite(v) || v < 0)
    )
      throw liquidError(
        `GPULiquid.restore takes a snapshot of a liquid of ${this.capacity} particle slots, from liquid.snapshot()`,
      );
    const { boxMin, boxMax } = this.params;
    const data = snapshot.particles;
    for (let i = 0; i < snapshot.live * F; i++)
      if (!Number.isFinite(data[i])) throw liquidError(`GPULiquid.restore: snapshot value ${i} is not finite`);
    for (let i = 0; i < snapshot.live; i++) {
      for (let a = 0; a < 3; a++) {
        const x = data[i * F + a]!;
        if (x < boxMin[a]! || x > boxMax[a]!)
          throw liquidError(`GPULiquid.restore: particle ${i} lies outside the container`);
      }
      const kind = data[i * F + 7]!;
      if (!Number.isInteger(kind) || kind < 0 || kind >= this.params.kinds.length)
        throw liquidError(
          `GPULiquid.restore: particle ${i} names liquid ${kind}; this liquid has ${this.params.kinds.length}`,
        );
    }
    this.pending = { ...snapshot, particles: data.slice(), emission: snapshot.emission.slice() };
    this.needsInit = true;
    this.stats.steps = snapshot.steps;
  }

  /**
   * Reads what each collider took from the liquid since the last read (the fixed-point sums, read back from the GPU and
   * cleared in the same submit, so no step is counted twice or missed), hands each linked body its impulse, and updates
   * `forces`; it runs by itself every frame while there are colliders.
   */
  async readForces(signal?: AbortSignal): Promise<LiquidForce[]> {
    this.assertAlive('readForces');
    signal?.throwIfAborted();
    const device = this.device;
    if (!device)
      throw fault('state', 'GPULiquid.readForces needs the liquid attached; call GPULiquid.attach(engine) first');
    this.ensureResources(device);
    if (this.compat) return this.forces.slice(0, this.params.colliders.length);
    const forces = await this.pull();
    signal?.throwIfAborted();
    return forces.slice();
  }

  /** Copies the force sums out and clears them in one submit, then decodes them and hands linked bodies their impulses. */
  private pull(): Promise<LiquidForce[]> {
    if (this.pulling) return this.pulling.then(() => (this.forceTime > 0 ? this.pull() : this.forces));
    const device = this.device!;
    const time = this.forceTime;
    if (!(time > 0)) return Promise.resolve(this.forces);
    this.forceTime = 0;
    const k = this.params.colliders.length;
    const links = this.links.slice();
    const centers = links.map((l) => l.center.slice() as [number, number, number]);
    const staging = device.createBuffer({
      size: FORCE_BYTES,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.forceBuf!, 0, staging, 0, FORCE_BYTES);
    encoder.clearBuffer(this.forceBuf!);
    device.queue.submit([encoder.finish()]);
    const done: Promise<LiquidForce[]> = staging
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        const sums = new Int32Array(staging.getMappedRange().slice(0));
        const forces = this.decodeForces((i) => sums[i]!, 8, k, time);
        if (this.device === device) {
          this.forces = forces;
          this.deliver((i) => sums[i]!, 8, k, links, centers);
        }
        return forces;
      })
      .finally(() => {
        staging.destroy();
        if (this.pulling === done) this.pulling = undefined;
      });
    this.pulling = done;
    return done;
  }

  /** Hands each linked body (the last of the k colliders) its impulse and angular impulse from the fixed-point sums. */
  private deliver(
    sum: (i: number) => number,
    stride: number,
    k: number,
    links: LinkEntry[],
    centers: [number, number, number][],
  ): void {
    const scale = this.params.particleMass / LIQUID_FORCE_FIXED;
    const base = k - links.length;
    if (base < 0) return;
    const [ox, oy, oz] = this.origin;
    links.forEach((l, i) => {
      const o = (base + i) * stride;
      const c = centers[i]!;
      // The body lives in the world frame: the centre goes back there.
      l.body.applyImpulse([sum(o) * scale, sum(o + 1) * scale, sum(o + 2) * scale], [c[0] + ox, c[1] + oy, c[2] + oz]);
      l.body.applyTorqueImpulse([sum(o + 3) * scale, sum(o + 4) * scale, sum(o + 5) * scale]);
    });
  }

  private decodeForces(sum: (i: number) => number, stride: number, k: number, time: number): LiquidForce[] {
    const scale = time > 0 ? this.params.particleMass / (LIQUID_FORCE_FIXED * time) : 0;
    const out: LiquidForce[] = [];
    for (let c = 0; c < k; c++) {
      const o = c * stride;
      out.push({
        force: [sum(o) * scale, sum(o + 1) * scale, sum(o + 2) * scale],
        torque: [sum(o + 3) * scale, sum(o + 4) * scale, sum(o + 5) * scale],
      });
    }
    return out;
  }

  /** Checks WebGPU and the device's buffer limits for this count and grid. */
  setup(engine: Engine): void {
    requireWebGPU(engine, 'GPULiquid');
    const device = engine.gpu!;
    const limit = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
    const need = Math.max(
      this.capacity * LIQUID_PARTICLE_FLOATS * 4,
      this.params.nodes * LIQUID_GRID_STRIDE * 4,
      MAX_LIQUID_MESH_SAMPLES * 4,
    );
    if (need > limit)
      throw fault(
        'unsupported',
        `GPULiquid needs a ${need} byte buffer and this device binds at most ${limit}; pass a smaller count or resolution`,
        'gpu-liquid',
      );
    this.engine = engine;
    this.device = device;
    this.compat = reportBackend(this.stats, device);
  }

  /** Registers the step, the debug particles and the debug lines on the frame graph. */
  registerPasses(graph: FrameGraph): void {
    graph.add({ name: this.name + ':simulate', order: -8, execute: (c) => c.backend === 'webgpu' && this.simulate(c) });
    graph.add({
      name: this.name + ':debug',
      order: 2,
      execute: (c) => c.backend === 'webgpu' && this.drawParticles(c),
    });
    graph.add({ name: this.name + ':lines', order: 8, execute: (c) => c.backend === 'webgpu' && this.drawLines(c) });
  }

  /** Takes the frame delta once a tick, and starts reading the colliders' forces of the frames since the last read. */
  onPreUpdate(delta: number): void {
    if (this.disposed) return;
    this.pendingDelta = delta;
    this.clocked = true;
    this.ticked = true;
    if (
      this.compat ||
      this.pulling ||
      !this.device ||
      !this.forceBuf ||
      !this.params.colliders.length ||
      !(this.forceTime > 0)
    )
      return;
    const device = this.device;
    this.pull().catch((error: unknown) => {
      // A read cut short by dispose() or a device loss has nothing to report.
      if (!this.disposed && this.device === device) this.engine?.onError(error as Error);
    });
  }

  /** The particle buffer on `device` (made on first use): the surface's source, and any caller's. */
  particleBuffer(device: GPUDevice): GPUBuffer {
    this.assertAlive('particleBuffer');
    if (device !== this.device)
      throw fault('state', 'GPULiquid.particleBuffer takes the device of the engine the liquid is attached to');
    this.ensureResources(device);
    return this.particleBuf!;
  }

  private buffer(device: GPUDevice, size: number, usage: number): GPUBuffer {
    const buf = device.createBuffer({ size, usage });
    this.owned.push(buf);
    return buf;
  }

  private ensureResources(device: GPUDevice): void {
    const STORAGE = GPUBufferUsage.STORAGE;
    if (!this.particleBuf) {
      const p = this.params;
      this.particleBuf = this.buffer(
        device,
        this.capacity * LIQUID_PARTICLE_FLOATS * 4,
        STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      );
      this.debugUniform = this.buffer(
        device,
        LIQUID_DEBUG_FLOATS * 4,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      );
      if (!this.compat) {
        this.simUniform = this.buffer(
          device,
          this.simData.byteLength,
          GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        );
        this.gridBuf = this.buffer(device, p.nodes * LIQUID_GRID_STRIDE * 4, STORAGE);
        this.forceBuf = this.buffer(device, FORCE_BYTES, STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
        this.sdfBuf = undefined;
        this.sdfKey = [];
        this.meshFields(device);
        this.surfBuf = this.buffer(device, 16, STORAGE);
        this.tallyBuf = this.buffer(device, 16, STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
        this.emitUniform = this.buffer(
          device,
          this.emitData.byteLength,
          GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        );
        const blocks = Math.ceil(this.capacity / 256);
        this.blockBuf = this.buffer(device, (blocks + 1) * 4, STORAGE);
        this.spanBuf = this.buffer(device, 16, STORAGE | GPUBufferUsage.COPY_DST);
        device.queue.writeBuffer(this.spanBuf, 0, new Uint32Array([blocks, 0, 0, 0]));
        // The compaction's copy of the particles is made on the first frame with a drain.
        this.scratchBuf = this.buffer(device, LIQUID_PARTICLE_FLOATS * 4, STORAGE);
        this.buildPasses(device);
      }
      this.needsInit = true;
    }
    if (this.needsInit) {
      const state = createLiquidState(this.params);
      const pending = this.pending;
      if (pending) {
        state.particles.set(pending.particles);
        state.live = pending.live;
        state.emission.set(pending.emission);
        for (let i = pending.live; i < this.capacity; i++) {
          const b = i * LIQUID_PARTICLE_FLOATS;
          state.particles.fill(0, b, b + LIQUID_PARTICLE_FLOATS);
          state.particles[b] = state.particles[b + 1] = state.particles[b + 2] = NaN;
          state.particles[b + 3] = -1;
        }
      }
      this.pending = undefined;
      this.emission = state.emission.slice();
      this.stats.live = state.live;
      if (this.tallyBuf) device.queue.writeBuffer(this.tallyBuf, 0, new Uint32Array([state.live, 0, 0, 0]));
      device.queue.writeBuffer(this.particleBuf, 0, state.particles as Float32Array<ArrayBuffer>);
      this.cpuState = this.compat ? state : undefined;
      this.forceTime = 0;
      this.forces = [];
      if (this.forceBuf) device.queue.writeBuffer(this.forceBuf, 0, new Int32Array(FORCE_BYTES / 4));
      this.needsInit = false;
    }
  }

  /** The five compute passes, bound to the current buffers. */
  private buildPasses(device: GPUDevice): void {
    const sim = this.simUniform!,
      grid = this.gridBuf!,
      forces = this.forceBuf!,
      particles = this.particleBuf!,
      tally = this.tallyBuf!,
      emit = this.emitUniform!,
      blocks = this.blockBuf!,
      span = this.spanBuf!,
      scratch = this.scratchBuf!,
      sdf = this.sdfBuf!,
      surf = this.surfBuf!;
    // first: the binding of buffers[0], for a shader that leaves the simulation uniform at 0 unused.
    const pass = (code: string, buffers: GPUBuffer[], first = 0): Pass => {
      const pipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
      });
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: buffers.map((buffer, i) => ({ binding: first + i, resource: { buffer } })),
      });
      return [pipeline, group];
    };
    this.compute = {
      clear: pass(LIQUID_CLEAR_WGSL, [sim, grid]),
      p2g: pass(LIQUID_P2G_WGSL, [sim, particles, grid, tally]),
      stress: pass(LIQUID_STRESS_WGSL, [sim, particles, grid, sdf, tally]),
      normals: pass(LIQUID_NORMALS_WGSL, [sim, grid, surf, sdf]),
      grid: pass(LIQUID_GRID_WGSL, [sim, grid, forces, sdf, surf]),
      g2p: pass(LIQUID_G2P_WGSL, [sim, particles, grid, forces, sdf, tally]),
      emit: pass(LIQUID_EMIT_WGSL, [sim, emit, particles, tally]),
      commit: pass(LIQUID_COMMIT_WGSL, [emit, tally]),
      count: pass(LIQUID_COUNT_WGSL, [particles, blocks, tally], 1),
      scan: pass(LIQUID_SCAN_WGSL, [blocks, span]),
      scatter: pass(LIQUID_SCATTER_WGSL, [sim, particles, scratch, blocks, tally]),
      settle: pass(LIQUID_SETTLE_WGSL, [blocks, span, tally]),
    };
  }

  /**
   * The mesh colliders' distance fields in one storage buffer (at least 16 bytes), uploaded again when the list of fields
   * changes; a bigger list replaces the buffer, and the passes that bind it are made again. Fills `sdfOffsets`.
   */
  private meshFields(device: GPUDevice): void {
    const meshes = this.params.colliders.map((c) => c.mesh);
    this.sdfOffsets = [];
    let total = 0;
    for (const m of meshes) {
      this.sdfOffsets.push(total);
      total += m ? m.distances.length : 0;
    }
    if (this.sdfBuf && meshes.length === this.sdfKey.length && meshes.every((m, i) => m === this.sdfKey[i])) return;
    if (!this.sdfBuf || this.sdfBuf.size < total * 4) {
      if (this.sdfBuf) {
        this.sdfBuf.destroy();
        this.owned.splice(this.owned.indexOf(this.sdfBuf), 1);
      }
      this.sdfBuf = this.buffer(device, Math.max(16, total * 4), GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      this.compute = undefined;
    }
    meshes.forEach((m, i) => {
      if (m) device.queue.writeBuffer(this.sdfBuf!, this.sdfOffsets[i]! * 4, m.distances as Float32Array<ArrayBuffer>);
    });
    this.sdfKey = meshes;
  }

  /** The params of this frame, with the pointer's velocity taken from its motion over `dt` when it has none. */
  private frameParams(dt: number): ResolvedLiquidParams {
    const p = this.resolve();
    const given = this.options.pointer;
    if (p.pointer && given && given.velocity === undefined) {
      const last = this.lastPointer;
      const at = p.pointer.position;
      p.pointer.velocity =
        last && dt > 0 ? [(at[0] - last[0]) / dt, (at[1] - last[1]) / dt, (at[2] - last[2]) / dt] : [0, 0, 0];
      if (dt > 0 || !last) this.lastPointer = at;
    }
    return p;
  }

  private writeSimUniforms(device: GPUDevice, p: ResolvedLiquidParams, h: number): void {
    const u = this.simU32,
      f = this.simF32;
    const [hx, hy, hz] = p.cell;
    u.set([this.capacity, p.nodes, p.colliders.length, p.pointer ? 1 : 0], 0);
    u.set([p.dims[0], p.dims[1], p.dims[2], p.dims[0] * p.dims[1]], 4);
    u.set([p.cells[0], p.cells[1], p.cells[2], p.drains.length], 8);
    p.drains.forEach((d, i) => f.set([...d.position, d.enabled ? d.kind : -1, ...d.half, 0], 68 + i * 8));
    f.set([...p.origin, h], 12);
    f.set([hx, hy, hz, p.cellSize / h], 16);
    f.set([1 / hx, 1 / hy, 1 / hz, p.restDensity], 20);
    // The Tait pressure's factor; the accurate profile's pressure comes from its projection instead.
    const tait = p.profile === 'fast' ? (h * p.speedOfSound * p.speedOfSound) / LIQUID_GAMMA : 0;
    f.set([4 / (hx * hx), 4 / (hy * hy), 4 / (hz * hz), tait], 24);
    f.set([...p.boxMin, h * p.viscosity], 28);
    f.set([...p.boxMax, Math.cbrt(hx * hy * hz)], 32);
    f.set([...p.gravity, 0], 36);
    const ptr = p.pointer;
    f.set(ptr ? [...ptr.position, ptr.radius, ...ptr.velocity, ptr.strength] : [0, 0, 0, 1, 0, 0, 0, 0], 40);
    f.set(
      [
        (h * p.surfaceTension) / p.density,
        p.adhesion,
        LIQUID_ADHESION_REACH * p.cellSize,
        p.mixing ? 1 - Math.exp(-p.mixing * h) : 0,
      ],
      48,
    );
    for (let k = 0; k < 4; k++) {
      const kind = p.kinds[Math.min(k, p.kinds.length - 1)]!;
      f.set([kind.massRatio, h * kind.viscosity * kind.massRatio, 0, 0], 52 + k * 4);
    }
    p.colliders.forEach((c, i) => {
      const m = c.mesh;
      f.set(
        [
          ...c.position,
          c.kind,
          ...c.half,
          c.friction,
          ...c.rotation,
          ...c.velocity,
          this.sdfOffsets[i] ?? 0,
          ...c.angularVelocity,
          m ? m.resolution : 0,
          ...(m ? m.center : [0, 0, 0]),
          0,
        ],
        100 + i * 24,
      );
    });
    f.set([p.walls[0] ? 1 : 0, p.walls[1] ? 1 : 0, p.walls[2] ? 1 : 0, p.viscosity], 100 + 8 * 24);
    device.queue.writeBuffer(this.simUniform!, 0, this.simData);
  }

  /** Encodes `n` substeps of `h` seconds in one compute pass. */
  private encodeSteps(
    encoder: GPUCommandEncoder,
    device: GPUDevice,
    p: ResolvedLiquidParams,
    n: number,
    h: number,
  ): void {
    this.meshFields(device);
    const tension = p.surfaceTension > 0;
    if (!this.surfBuf || (tension && this.surfBuf.size < p.nodes * 16)) {
      if (this.surfBuf) {
        this.surfBuf.destroy();
        this.owned.splice(this.owned.indexOf(this.surfBuf), 1);
      }
      this.surfBuf = this.buffer(device, tension ? p.nodes * 16 : 16, GPUBufferUsage.STORAGE);
      this.compute = undefined;
    }
    const drains = p.drains.length > 0;
    if (drains && this.scratchBuf!.size < this.capacity * LIQUID_PARTICLE_FLOATS * 4) {
      this.scratchBuf!.destroy();
      this.owned.splice(this.owned.indexOf(this.scratchBuf!), 1);
      this.scratchBuf = this.buffer(
        device,
        this.capacity * LIQUID_PARTICLE_FLOATS * 4,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      );
      this.compute = undefined;
    }
    if (!this.compute) {
      this.buildPasses(device);
      if (this.project) this.project.passes = undefined;
    }
    const rt = this.compute!;
    this.writeSimUniforms(device, p, h);
    const particleGroups = Math.ceil(this.capacity / 256);
    const added = this.writeEmitUniforms(device, p, n * h);
    const nodeGroups = Math.ceil(p.nodes / 256);
    const pass = encoder.beginComputePass();
    const run = ([pipeline, group]: Pass, groups: number) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(groups);
    };
    let extra = 0;
    if (added) {
      run(rt.emit, Math.ceil(added / 256));
      run(rt.commit, 1);
      extra += 2;
    }
    const proj = p.profile === 'accurate' ? this.projection(device, p, h) : undefined;
    const cellGroups = Math.ceil(liquidCells(p) / 256);
    const levelCells = multigridLevelDims(p).map((d) => d[0] * d[1] * d[2]);
    for (let s = 0; s < n; s++) {
      if (!proj) {
        run(rt.clear, nodeGroups);
        run(rt.p2g, particleGroups);
        run(rt.stress, particleGroups);
        if (tension) run(rt.normals, nodeGroups);
        run(rt.grid, nodeGroups);
        run(rt.g2p, particleGroups);
        continue;
      }
      // The accurate profile: the same substep on the staggered grid, its boundaries, then the pressure projection: the
      // cells' records, the volume and the start of the solve, and the conjugate gradient iterations, dispatched
      // indirectly so they cost nothing once the solve has converged.
      const ps = proj.passes!;
      run(ps.clear, nodeGroups);
      run(ps.p2g, particleGroups);
      run(ps.stress, particleGroups);
      if (tension) run(rt.normals, nodeGroups);
      run(ps.grid, nodeGroups);
      run(ps.boundary, nodeGroups);
      run(ps.cells, cellGroups);
      run(ps.volume, cellGroups);
      run(ps.start, 1);
      const indirect = ([pipeline, group]: Pass, offset: number) => {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroupsIndirect(proj.args, offset);
      };
      const mg = p.pressureSolver === 'multigrid' ? proj.multigrid! : undefined;
      if (mg) {
        // The multigrid's levels for this substep's cells: the finest from the faces, each coarser one from the one before.
        run(mg.fine, cellGroups);
        mg.coarsen.forEach((pass, l) => run(pass, Math.ceil(levelCells[l + 1]! / 256)));
      }
      for (let k = 0; k < p.pressureIterations; k++) {
        if (!mg) {
          indirect(ps.matvec, 0);
          indirect(ps.alpha, 12);
          indirect(ps.update, 0);
          run(ps.beta, 1);
          continue;
        }
        // One V-cycle on the residual (level l's passes are sized by args at 12 * (1 + l) bytes), then the step.
        const last = mg.levels - 1;
        indirect(mg.load, 0);
        for (let l = 0; l < last; l++) {
          indirect(mg.smooth[l]![0], l ? 12 * (1 + l) : 0);
          indirect(mg.restrict[l]!, 12 * (2 + l));
        }
        indirect(mg.smooth[last]![0], last ? 12 * (1 + last) : 0);
        indirect(mg.smooth[last]![2], last ? 12 * (1 + last) : 0);
        for (let l = last - 1; l >= 0; l--) {
          indirect(mg.smooth[l]![1], l ? 12 * (1 + l) : 0);
          indirect(mg.smooth[l]![2], l ? 12 * (1 + l) : 0);
        }
        indirect(mg.dot, 0);
        indirect(mg.beta, 12);
        indirect(mg.matvec, 0);
        indirect(mg.alpha, 12);
        indirect(ps.update, 0);
        run(mg.check, 1);
      }
      run(ps.final, nodeGroups);
      run(ps.g2p, particleGroups);
    }
    if (drains) {
      // Compaction: count each block, scan the counts, scatter the kept particles in order, settle the live count.
      run(rt.count, particleGroups);
      run(rt.scan, 1);
      run(rt.scatter, particleGroups);
      run(rt.settle, 1);
      extra += 4;
    }
    pass.end();
    if (drains)
      encoder.copyBufferToBuffer(this.scratchBuf!, 0, this.particleBuf!, 0, this.capacity * LIQUID_PARTICLE_FLOATS * 4);
    this.stats.steps += n;
    const levels = levelCells.length;
    const solve =
      proj && p.pressureSolver === 'multigrid'
        ? levels + (4 * levels + 5) * p.pressureIterations
        : 4 * p.pressureIterations;
    this.stats.dispatches = ((tension ? 6 : 5) + (proj ? 5 + solve : 0)) * n + extra;
    this.forceTime += n * h;
  }

  /**
   * The accurate profile's buffers and passes (made on first use, and again when the grid's size or the mesh fields'
   * buffer changes), with the projection's uniform for substeps of h seconds.
   */
  private projection(device: GPUDevice, p: ResolvedLiquidParams, h: number): NonNullable<GPULiquid['project']> {
    const STORAGE = GPUBufferUsage.STORAGE;
    const cells = liquidCells(p);
    let pr = this.project;
    if (!pr)
      pr = this.project = {
        faceMass: this.buffer(device, p.nodes * 16, STORAGE),
        faces: this.buffer(device, p.nodes * 64, STORAGE),
        cells: this.buffer(device, cells * 48, STORAGE),
        solve: this.buffer(device, (8 + Math.ceil(cells / 256)) * 4, STORAGE | GPUBufferUsage.COPY_SRC),
        args: this.buffer(device, 12 * (1 + MULTIGRID_LEVELS), STORAGE | GPUBufferUsage.INDIRECT),
        uniform: this.buffer(device, 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
      };
    if (!pr.passes) {
      const sim = this.simUniform!,
        grid = this.gridBuf!,
        sdf = this.sdfBuf!,
        forces = this.forceBuf!,
        particles = this.particleBuf!,
        tally = this.tallyBuf!,
        surf = this.surfBuf!;
      const { faceMass, faces, cells: cellBuf, solve, args, uniform } = pr;
      // Each buffer at its binding; the projection's uniform sits at binding 7.
      const bound = (code: string, buffers: GPUBuffer[], withUniform = false): Pass => {
        const pipeline = device.createComputePipeline({
          layout: 'auto',
          compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
        });
        const entries = buffers.map((buffer, binding) => ({ binding, resource: { buffer } }));
        if (withUniform) entries.push({ binding: 7, resource: { buffer: uniform } });
        return [pipeline, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })];
      };
      pr.passes = {
        clear: bound(LIQUID_MAC_CLEAR_WGSL, [sim, grid, faceMass]),
        p2g: bound(LIQUID_MAC_P2G_WGSL, [sim, particles, grid, faceMass, tally]),
        stress: bound(LIQUID_MAC_STRESS_WGSL, [sim, particles, grid, sdf, tally]),
        grid: bound(LIQUID_MAC_GRID_WGSL, [sim, grid, faceMass, surf]),
        boundary: bound(LIQUID_MAC_BOUNDARY_WGSL, [sim, grid, faceMass, sdf, faces, forces]),
        cells: bound(LIQUID_PROJECT_CELLS_WGSL, [sim, faces, cellBuf], true),
        volume: bound(LIQUID_PROJECT_VOLUME_WGSL, [sim, cellBuf, solve], true),
        start: bound(LIQUID_PROJECT_START_WGSL, [sim, solve, args], true),
        matvec: bound(LIQUID_PROJECT_MATVEC_WGSL, [sim, faces, cellBuf, solve]),
        alpha: bound(LIQUID_PROJECT_ALPHA_WGSL, [sim, solve]),
        update: bound(LIQUID_PROJECT_UPDATE_WGSL, [sim, cellBuf, solve]),
        beta: bound(LIQUID_PROJECT_BETA_WGSL, [sim, solve, args], true),
        final: bound(LIQUID_PROJECT_FINAL_WGSL, [sim, grid, faces, cellBuf, forces]),
        g2p: bound(LIQUID_MAC_G2P_WGSL, [sim, particles, grid, forces, sdf, tally]),
      };
    }
    if (p.pressureSolver === 'multigrid' && !pr.multigrid) {
      const sim = this.simUniform!;
      const dims = multigridLevelDims(p);
      const first: number[] = [];
      let total = 0;
      for (const d of dims) {
        first.push(total);
        total += d[0] * d[1] * d[2];
      }
      const buffer = this.buffer(device, total * 48, STORAGE);
      // Per level three uniforms 256 bytes apart: the black sweep, the black sweep after the coarser level's correction
      // and the red sweep; the first also serves the level's coarsening and restriction.
      const data = new Uint32Array(dims.length * 3 * 64);
      dims.forEach((d, l) => {
        const next = dims[l + 1] ?? [0, 0, 0];
        for (let v = 0; v < 3; v++)
          data.set(
            [...d, first[l]!, ...next, first[l + 1] ?? 0, v === 2 ? 0 : 1, v === 1 ? 1 : 0, 0, 0],
            (l * 3 + v) * 64,
          );
      });
      const uniform = this.buffer(device, data.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
      device.queue.writeBuffer(uniform, 0, data);
      const { faces, cells: cellBuf, solve, args } = pr;
      const module = (code: string) =>
        device.createComputePipeline({
          layout: 'auto',
          compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
        });
      const bound = (pipeline: GPUComputePipeline, buffers: GPUBuffer[], slot?: number, withUniform = false): Pass => {
        const entries: GPUBindGroupEntry[] = buffers.map((b, binding) => ({ binding, resource: { buffer: b } }));
        if (slot !== undefined)
          entries.splice(0, 1, { binding: 6, resource: { buffer: uniform, offset: slot * 256, size: 48 } });
        if (withUniform) entries.push({ binding: 7, resource: { buffer: pr.uniform } });
        return [pipeline, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })];
      };
      const smooth = module(LIQUID_MULTIGRID_SMOOTH_WGSL),
        coarsen = module(LIQUID_MULTIGRID_COARSEN_WGSL),
        restrict = module(LIQUID_MULTIGRID_RESTRICT_WGSL);
      // The level passes bind no simulation uniform: the level's uniform takes the first entry's place.
      const between = dims.slice(1).map((_, l) => l);
      pr.multigrid = {
        levels: dims.length,
        buffer,
        uniform,
        fine: bound(module(LIQUID_MULTIGRID_FINE_WGSL), [sim, buffer, faces, cellBuf]),
        load: bound(module(LIQUID_MULTIGRID_LOAD_WGSL), [sim, buffer, cellBuf]),
        dot: bound(module(LIQUID_MULTIGRID_DOT_WGSL), [sim, buffer, cellBuf, solve]),
        beta: bound(module(LIQUID_MULTIGRID_BETA_WGSL), [sim, solve]),
        matvec: bound(module(LIQUID_MULTIGRID_MATVEC_WGSL), [sim, faces, cellBuf, solve, buffer]),
        alpha: bound(module(LIQUID_MULTIGRID_ALPHA_WGSL), [sim, solve]),
        check: bound(module(LIQUID_MULTIGRID_CHECK_WGSL), [sim, solve, args], undefined, true),
        coarsen: between.map((l) => bound(coarsen, [sim, buffer], l * 3)),
        restrict: between.map((l) => bound(restrict, [sim, buffer], l * 3)),
        smooth: dims.map((_, l) => [0, 1, 2].map((v) => bound(smooth, [sim, buffer], l * 3 + v)) as [Pass, Pass, Pass]),
      };
    }
    device.queue.writeBuffer(
      pr.uniform,
      0,
      new Float32Array([p.pressureTolerance ** 2, LIQUID_VOLUME_RATE / h, p.pressureIterations, LIQUID_FLUID_SHARE]),
    );
    return pr;
  }

  /**
   * The emit pass's uniform for a frame of dt seconds; advances the emitters' counts and returns the particles they add
   * (the GPU adds them while there is room).
   */
  private writeEmitUniforms(device: GPUDevice, p: ResolvedLiquidParams, dt: number): number {
    if (!p.emitters.length) return 0;
    const counts = emitterCounts(p, this.emission, dt);
    const f = new Float32Array(this.emitData),
      u = new Uint32Array(this.emitData);
    let total = 0;
    p.emitters.forEach((e, k) => {
      const o = 8 + k * 24;
      const kind = p.kinds[e.liquid]!;
      f.set([...e.position, e.radius, ...e.velocity, e.liquid, ...e.u, e.ring, ...e.w, 0, ...kind.color, 0], o);
      u.set([total, this.emission[k]! % e.ring, counts[k]!, 0], o + 20);
      total += counts[k]!;
    });
    u.set([p.emitters.length, total, this.capacity, 0], 0);
    f.set([dt, 0, 0, 0], 4);
    advanceEmission(p, this.emission, dt, counts);
    if (total) device.queue.writeBuffer(this.emitUniform!, 0, this.emitData);
    return total;
  }

  /** Steps the CPU twin and uploads its particles (the WebGL2 layer's route). */
  private stepCompat(device: GPUDevice, p: ResolvedLiquidParams, dt: number, cap: number): void {
    const state = this.cpuState!;
    const n = stepLiquidCPU(state, p, dt, cap);
    const { h } = liquidSubsteps(p, dt, cap);
    this.stats.steps += n;
    this.stats.dispatches = 0;
    this.stats.live = state.live;
    this.stats.pressureIterations = state.iterations;
    this.stats.pressureWork = state.iterations * liquidSolveWork(p);
    this.stats.pressureResidual = state.residual;
    this.forces = this.decodeForces((i) => state.impulses[i]!, 6, p.colliders.length, n * h);
    this.deliver(
      (i) => state.impulses[i]!,
      6,
      p.colliders.length,
      this.links,
      this.links.map((l) => l.center),
    );
    device.queue.writeBuffer(this.particleBuf!, 0, state.particles as Float32Array<ArrayBuffer>);
  }

  private simulate(c: Context): void {
    if (this.disposed) return;
    let dt = 0;
    const paused = this.options.paused === true;
    if (!paused) {
      if (!this.clocked) dt = c.delta;
      else if (this.ticked) dt = this.pendingDelta;
    }
    this.ticked = false;
    dt = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), FRAME_DELTA_CAP) : 0;
    const p = this.frameParams(dt);
    this.ensureResources(c.device);
    this.syncSurface(p);
    const { n, h } = liquidSubsteps(p, dt, p.maxSubsteps);
    this.stats.frameSubsteps = n;
    this.stats.substep = h;
    this.stats.realTime = n * h >= dt - 1e-9;
    if (!n) return;
    if (this.compat) this.stepCompat(c.device, p, dt, p.maxSubsteps);
    else {
      this.encodeSteps(c.encoder, c.device, p, n, h);
    }
  }

  /** Hides the surface while the debug view colours the particles, and gives it back after. */
  private syncSurface(p: ResolvedLiquidParams): void {
    const surface = this.surface;
    if (!surface) return;
    const hide = p.debug.enabled && p.debug.particles !== 'off';
    if (hide && this.surfaceHidden === undefined) {
      this.surfaceHidden = surface.options.enabled !== false;
      surface.options.enabled = false;
    } else if (!hide && this.surfaceHidden !== undefined) {
      surface.options.enabled = this.surfaceHidden;
      this.surfaceHidden = undefined;
    }
  }

  private writeDebugUniforms(c: Context, p: ResolvedLiquidParams): void {
    const e = c.camera.position,
      t = c.camera.target;
    let fx = t[0] - e[0],
      fy = t[1] - e[1],
      fz = t[2] - e[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl;
    fy /= fl;
    fz /= fl;
    // right = forward x up(0, 1, 0), or +x looking straight up or down; up = right x forward.
    let rx = -fz,
      rz = fx;
    const rl = Math.hypot(rx, rz);
    if (rl < 1e-6) {
      rx = 1;
      rz = 0;
    } else {
      rx /= rl;
      rz /= rl;
    }
    const ux = -rz * fy,
      uy = rz * fx - rx * fz,
      uz = rx * fy;
    const encode = !c.format.includes('float') && !c.format.endsWith('-srgb');
    const u = this.debugData;
    // The view drawn in the liquid's frame: the view-projection times the translation to its origin.
    const m = c.camera.matrix;
    const [ox, oy, oz] = this.origin;
    u.set(m, 0);
    for (let i = 0; i < 4; i++) u[12 + i] = m[i]! * ox + m[4 + i]! * oy + m[8 + i]! * oz + m[12 + i]!;
    u.set([rx, 0, rz, this.spacing * 0.5], 16);
    u.set([ux, uy, uz, p.debug.particles === 'density' ? 2 : p.debug.particles === 'color' ? 3 : 1], 20);
    u.set([p.debug.speedScale, 0, encode ? 1 : 0, 0], 24);
    c.device.queue.writeBuffer(this.debugUniform!, 0, u as Float32Array<ArrayBuffer>);
  }

  private pipelines(c: Context): [GPURenderPipeline, GPUBindGroup, GPURenderPipeline] {
    const depthFormat = c.descriptor.depthStencil!.format;
    const key = `${c.format}:${depthFormat}:${c.descriptor.multisample?.count ?? 1}`;
    let entry = this.debugPipelines.get(key);
    if (!entry) {
      const make = (code: string, topology: GPUPrimitiveTopology, write: boolean) => {
        const module = c.device.createShaderModule({ code });
        return c.device.createRenderPipeline({
          layout: 'auto',
          vertex: { module, entryPoint: 'vertex' },
          fragment: { module, entryPoint: 'fragment', targets: [{ format: c.format }] },
          primitive: { topology, cullMode: 'none' },
          multisample: c.descriptor.multisample,
          depthStencil: {
            format: depthFormat,
            depthWriteEnabled: write,
            depthCompare: write ? 'greater' : 'greater-equal',
          },
        });
      };
      const sprites = make(LIQUID_DEBUG_PARTICLES_WGSL, 'triangle-list', true);
      const group = c.device.createBindGroup({
        layout: sprites.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.debugUniform! } },
          { binding: 1, resource: { buffer: this.particleBuf! } },
        ],
      });
      entry = [sprites, group, make(LIQUID_DEBUG_LINES_WGSL, 'line-list', false)];
      this.debugPipelines.set(key, entry);
    }
    return entry;
  }

  private drawParticles(c: Context): void {
    this.stats.debugDraws = 0;
    if (this.disposed || !this.particleBuf) return;
    const p = this.params;
    if (!p.debug.enabled || p.debug.particles === 'off') return;
    this.writeDebugUniforms(c, p);
    const [pipeline, group] = this.pipelines(c);
    const depthFormat = c.descriptor.depthStencil!.format;
    this.colorAttachment.view = c.color;
    this.depthAttachment.view = c.depth;
    const stencil = depthFormat.includes('stencil');
    this.depthAttachment.stencilLoadOp = stencil ? 'load' : undefined;
    this.depthAttachment.stencilStoreOp = stencil ? 'store' : undefined;
    const pass = c.encoder.beginRenderPass(this.passDesc);
    applyView(pass, c);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.draw(6, this.capacity);
    pass.end();
    this.stats.debugDraws++;
    if (this.engine) this.engine.stats.drawCalls++;
  }

  /** Line end points of the container, the grid on its floor and back wall, the colliders and the pointer. */
  debugLines(): Float32Array {
    const p = this.resolve();
    const d = p.debug;
    const out: number[] = [];
    const line = (a: readonly number[], b: readonly number[], color: number) =>
      out.push(a[0]!, a[1]!, a[2]!, color, b[0]!, b[1]!, b[2]!, color);
    const [x0, y0, z0] = p.boxMin;
    const [x1, y1, z1] = p.boxMax;
    if (d.container) {
      const xs = [x0, x1],
        ys = [y0, y1],
        zs = [z0, z1];
      for (const y of ys) for (const z of zs) line([x0, y, z], [x1, y, z], 0);
      for (const x of xs) for (const z of zs) line([x, y0, z], [x, y1, z], 0);
      for (const x of xs) for (const y of ys) line([x, y, z0], [x, y, z1], 0);
    }
    if (d.grid) {
      // Every wall lies on a node, so the cells divide each side exactly.
      const ticks = (a: number) =>
        Array.from(
          { length: p.cells[a]! + 1 },
          (_, i) => p.boxMin[a]! + (i * (p.boxMax[a]! - p.boxMin[a]!)) / p.cells[a]!,
        );
      for (const z of ticks(2)) line([x0, y0, z], [x1, y0, z], 1);
      for (const x of ticks(0)) line([x, y0, z0], [x, y0, z1], 1);
      for (const y of ticks(1)) line([x0, y, z0], [x1, y, z0], 1);
      for (const x of ticks(0)) line([x, y0, z0], [x, y1, z0], 1);
    }
    if (d.colliders) {
      const circles = (c: LiquidVec3, r: number, color: number) => {
        const k = 32;
        for (let axis = 0; axis < 3; axis++)
          for (let i = 0; i < k; i++) {
            const point = (j: number) => {
              const a = (2 * Math.PI * j) / k;
              const q = [Math.cos(a) * r, Math.sin(a) * r];
              const v = axis === 0 ? [0, q[0]!, q[1]!] : axis === 1 ? [q[0]!, 0, q[1]!] : [q[0]!, q[1]!, 0];
              return [c[0] + v[0]!, c[1] + v[1]!, c[2] + v[2]!];
            };
            line(point(i), point(i + 1), color);
          }
      };
      for (const c of p.colliders) {
        if (c.kind === 0) {
          circles(c.position, c.half[0], 2);
          continue;
        }
        const turn = (v: readonly number[]): number[] => {
          const r = rotateVec(c.rotation, v[0]!, v[1]!, v[2]!);
          return [c.position[0] + r[0], c.position[1] + r[1], c.position[2] + r[2]];
        };
        if (c.kind === 2) {
          // The capsule: rings round both cap centres and four lines along its sides.
          const [r, hh] = c.half;
          const ends = [turn([0, -hh, 0]), turn([0, hh, 0])] as unknown as LiquidVec3[];
          for (const e of ends) circles(e, r, 2);
          for (const [x, z] of [
            [r, 0],
            [-r, 0],
            [0, r],
            [0, -r],
          ])
            line(turn([x!, -hh, z!]), turn([x!, hh, z!]), 2);
          continue;
        }
        if (c.kind === 3) {
          // The plane: a square across the container's size round its point, and its normal.
          const n = c.half;
          const t = Math.abs(n[1]) < 0.9 ? [n[2], 0, -n[0]] : [0, -n[2], n[1]];
          const tl = Math.hypot(t[0]!, t[1]!, t[2]!);
          const u = [t[0]! / tl, t[1]! / tl, t[2]! / tl];
          const w = [n[1] * u[2]! - n[2] * u[1]!, n[2] * u[0]! - n[0] * u[2]!, n[0] * u[1]! - n[1] * u[0]!];
          const size = Math.max(x1 - x0, y1 - y0, z1 - z0) / 2;
          const at = (a: number, b: number) => c.position.map((v, i) => v + (a * u[i]! + b * w[i]!) * size);
          const quad = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
          for (let i = 0; i < 4; i++) line(quad[i]!, quad[(i + 1) % 4]!, 2);
          line(
            c.position,
            c.position.map((v, i) => v + n[i]! * size * 0.2),
            2,
          );
          continue;
        }
        // A box, or a mesh's field box round its centre.
        const mid = c.mesh ? c.mesh.center : [0, 0, 0];
        const [qx, qy, qz, qw] = c.rotation;
        const corner = (sx: number, sy: number, sz: number) => {
          const vx = mid[0]! + sx * c.half[0],
            vy = mid[1]! + sy * c.half[1],
            vz = mid[2]! + sz * c.half[2];
          const tx = qy * vz - qz * vy + qw * vx,
            ty = qz * vx - qx * vz + qw * vy,
            tz = qx * vy - qy * vx + qw * vz;
          return [
            c.position[0] + vx + 2 * (qy * tz - qz * ty),
            c.position[1] + vy + 2 * (qz * tx - qx * tz),
            c.position[2] + vz + 2 * (qx * ty - qy * tx),
          ];
        };
        for (const s of [-1, 1])
          for (const t of [-1, 1]) {
            line(corner(-1, s, t), corner(1, s, t), 2);
            line(corner(s, -1, t), corner(s, 1, t), 2);
            line(corner(s, t, -1), corner(s, t, 1), 2);
          }
      }
      if (p.pointer) circles(p.pointer.position, p.pointer.radius, 3);
    }
    return new Float32Array(out);
  }

  private drawLines(c: Context): void {
    if (this.disposed || !this.debugUniform) return;
    const p = this.params;
    const d = p.debug;
    if (!d.enabled || !(d.grid || d.container || d.colliders)) return;
    const points = this.debugLines();
    this.lineCount = points.length / 4;
    if (!this.lineCount) return;
    if (!this.lineBuf || this.lineBuf.size < points.byteLength) {
      if (this.lineBuf) {
        this.lineBuf.destroy();
        this.owned.splice(this.owned.indexOf(this.lineBuf), 1);
      }
      this.lineBuf = this.buffer(
        c.device,
        Math.max(4096, points.byteLength * 2),
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      );
      this.lineGroups.clear();
    }
    c.device.queue.writeBuffer(this.lineBuf, 0, points as Float32Array<ArrayBuffer>);
    this.writeDebugUniforms(c, p);
    const lines = this.pipelines(c)[2];
    let group = this.lineGroups.get(lines);
    if (!group) {
      group = c.device.createBindGroup({
        layout: lines.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.debugUniform } },
          { binding: 1, resource: { buffer: this.lineBuf } },
        ],
      });
      this.lineGroups.set(lines, group);
    }
    const depthFormat = c.descriptor.depthStencil!.format;
    this.colorAttachment.view = c.color;
    this.lineDepth.view = c.depth;
    this.lineDepth.stencilReadOnly = depthFormat.includes('stencil') ? true : undefined;
    const pass = c.encoder.beginRenderPass(this.linePassDesc);
    applyView(pass, c);
    pass.setPipeline(lines);
    pass.setBindGroup(0, group);
    pass.draw(this.lineCount);
    pass.end();
    this.stats.debugDraws++;
    if (this.engine) this.engine.stats.drawCalls++;
  }

  private release(): void {
    for (const resource of this.owned) resource.destroy();
    this.owned = [];
    this.particleBuf =
      this.simUniform =
      this.gridBuf =
      this.forceBuf =
      this.debugUniform =
      this.lineBuf =
      this.sdfBuf =
      this.surfBuf =
        undefined;
    this.tallyBuf = this.emitUniform = this.blockBuf = this.spanBuf = this.scratchBuf = undefined;
    this.project = undefined;
    this.sdfKey = [];
    this.pulling = undefined;
    this.forceTime = 0;
    this.compute = undefined;
    this.debugPipelines.clear();
    this.lineGroups.clear();
    this.needsInit = true;
  }

  /** Rebuilds every GPU buffer and pipeline after a device restore; the liquid starts again from its fill block. */
  onDeviceRestored(engine: Engine): void {
    this.release();
    this.stats.steps = 0;
    this.setup(engine);
  }

  /** Releases every GPU resource, removes the surface and detaches the liquid from its engine. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.surface?.dispose();
    this.surface = undefined;
    this.engine?.sceneOf(this)?.removePlugin(this.name);
    this.release();
    this.links = [];
    this.cpuState = undefined;
    this.engine = undefined;
    this.device = undefined;
  }

  /** `using liquid = GPULiquid.attach(...)` disposes it at the end of the scope. */
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}

/** A linked body's collider in the liquid's frame: its shape placed by the body's pose, moving with the body. */
function linkedCollider(l: LinkEntry, origin: readonly [number, number, number]): LiquidCollider {
  const b = l.body;
  const c = l.collider;
  if (!c || typeof c !== 'object')
    throw liquidError("GPULiquid.link collider must be a collider, for example { shape: 'box', position: [0, 0, 0] }");
  const bq = [b.rotation[0]!, b.rotation[1]!, b.rotation[2]!, b.rotation[3]!];
  const lp = c.position ?? [0, 0, 0];
  const lq = c.rotation ?? [0, 0, 0, 1];
  const off = rotateVec(bq, lp[0], lp[1], lp[2]);
  // The body lives in the world frame; the collider goes into the liquid's (the world point less the liquid's origin).
  const world: [number, number, number] = [b.position[0]! + off[0], b.position[1]! + off[1], b.position[2]! + off[2]];
  const position: [number, number, number] = [world[0] - origin[0], world[1] - origin[1], world[2] - origin[2]];
  const w: [number, number, number] = [b.angularVelocity[0]!, b.angularVelocity[1]!, b.angularVelocity[2]!];
  let v: [number, number, number];
  if (typeof b.velocityAtPoint === 'function') {
    const at = b.velocityAtPoint(world);
    v = [at[0]!, at[1]!, at[2]!];
  } else {
    const lv = b.linearVelocity;
    v = [
      lv[0]! + w[1] * off[2] - w[2] * off[1],
      lv[1]! + w[2] * off[0] - w[0] * off[2],
      lv[2]! + w[0] * off[1] - w[1] * off[0],
    ];
  }
  // The body's turn after the shape's own: q_body * q_shape.
  const [ax, ay, az, aw] = bq as [number, number, number, number];
  const [bx, by, bz, bw] = lq;
  const rotation: [number, number, number, number] = [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
  const n = c.shape === 'plane' ? (c.normal ?? [0, 1, 0]) : undefined;
  const normal = n ? rotateVec(bq, n[0], n[1], n[2]) : undefined;
  return { ...c, position, rotation, velocity: v, angularVelocity: w, ...(normal ? { normal } : {}) };
}

/** v turned by the unit quaternion q. */
function rotateVec(q: readonly number[], vx: number, vy: number, vz: number): [number, number, number] {
  const qx = q[0]!,
    qy = q[1]!,
    qz = q[2]!,
    qw = q[3]!;
  const tx = qy * vz - qz * vy + qw * vx,
    ty = qz * vx - qx * vz + qw * vy,
    tz = qx * vy - qy * vx + qw * vz;
  return [vx + 2 * (qy * tz - qz * ty), vy + 2 * (qz * tx - qx * tz), vz + 2 * (qx * ty - qy * tx)];
}
