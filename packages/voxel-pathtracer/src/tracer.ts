/// <reference lib="esnext.disposable" preserve="true" />
// @margoengine/voxel-pathtracer: the engine plugin. One compute pass per frame adds samples to the viewport's
// accumulation buffers, an optional wavelet denoiser filters them, and a full-screen pass draws the result (tone mapped,
// with the first hit's depth) over the frame at `order` 20. Captures render tiles of any size on their own buffers
// with copies of the scene, so the viewport and later scene changes cannot disturb them (README, "Captures").
import type { EngineKernel } from '@margoengine/core';
import {
  Camera,
  type Engine,
  type EnginePlugin,
  engineRuntime,
  type FrameGraph,
  type PassContext,
} from '@margoengine/core/extension';
import { MargoError } from '@margoengine/math/errors';
import { invertMatrix } from '@margoengine/math/mat4';
import { compatTier, loadCompatRoute } from '../../shared/compat.js';
import type { RouteKernel, TraceInputs, TraceRoute } from './compat.js';
import { displayRows } from './display.js';
import { unjitteredCamera } from '../../shared/temporal-camera.js';
import {
  FLAG_CLAMP,
  FLAG_ENV,
  FLAG_GROUND,
  FLAG_JITTER,
  FLAG_MOTION,
  FLAG_AREA,
  FLAG_CAMERA_MOTION,
  FLAG_CLEAR_GLASS,
  FLAG_HIDE_SUN,
  FLAG_NO_COMPENSATION,
  FLAG_NO_SUN_MEDIA,
  FLAG_OPAQUE_SHADOWS,
  FLAG_SUN_DIFFUSE,
  FLAG_SPLIT,
  FLAG_DIRECT,
  FLAG_SUN,
  FRAME_BYTES,
  type LightLayout,
  lightLayout,
  modelWords,
  type SceneLayout,
  sceneLayout,
} from './layout.js';
import {
  BOUNCE_FREE,
  DEFAULTS,
  flag,
  publicSettings,
  RESETS,
  resetSettings,
  type Settings,
  settings,
  whole,
} from './options.js';
import { PngWriter } from './png.js';
import { traceViewportSize } from './viewport.js';
import { bandRowStep, loopLimit, pathBudget, planTrace, traceChunks, WorkPacer, type TraceChunk } from './dispatch.js';
import {
  buildSnapshot,
  checkNumber,
  checkVec3,
  checkSceneStorage,
  type PackedEnvironment,
  type PackedModel,
  type SceneCache,
  MATERIAL_FLOATS,
  type SceneSnapshot,
} from './scene.js';
import { DENOISE, DISPLAY, TABLE_VEC4, TABLES, TRACE } from './shaders.js';
import { LAMBDA_MAX, LAMBDA_MIN } from './spectrum.js';
import { raycastSnapshot } from './traverse.js';
import { applyView, viewRect } from '../../shared/view-rect.js';
import type {
  ResolvedTraceOptions,
  TraceVec3,
  VoxelPathTracerOptions,
  VoxelPathTracerStats,
  VoxelTraceCaptureOptions,
  VoxelTraceHit,
  VoxelTraceImage,
  VoxelTraceRenderOptions,
  VoxelTraceScene,
} from './types.js';
import { linearHdr } from '../../shared/hdr-format.js';

// The work a row band of a trace may carry: the measured GPU's (WorkPacer, from wall-clock times), or a fixed budget
// set on the device as `voxelTraceWork` (the test switch of browser-check's determinism case and the unit tests). Both
// the viewport and renderImage band through this, so a test that fixes it sees the same bands however loaded the
// machine is: bands change no pixel's sums, but they do change the bind groups and the band uniform buffer a frame
// allocates (KB-VPT-BANDS-LOAD1: a loaded machine's smaller bands broke tracer.test.js's agx check).
const bandWork = (gpu: { device: GPUDevice; pacer: WorkPacer }): number =>
  (gpu.device as unknown as { voxelTraceWork?: number }).voxelTraceWork ?? gpu.pacer.budget;

declare const GPUBufferUsage: {
  MAP_READ: number;
  COPY_SRC: number;
  COPY_DST: number;
  UNIFORM: number;
  STORAGE: number;
};
declare const GPUShaderStage: { VERTEX: number; FRAGMENT: number; COMPUTE: number };
declare const GPUMapMode: { READ: number };
declare const GPUTextureUsage: { TEXTURE_BINDING: number; STORAGE_BINDING: number };
type Context = Extract<PassContext, { backend: 'webgpu' }>;

const DEFAULT_WORDS = (128 << 20) / 4, // WebGPU's default maxStorageBufferBindingSize, in words
  TILE = 1024, // capture tile edge
  COVERAGE_RAYS = 64, // a transparent capture's camera rays per pixel for alpha (8 x 8 strata in the kernel)
  APRON = 64, // capture tile margin while denoising (reach of five a-trous levels: 2 * (1 + 2 + 4 + 8 + 16) = 62)
  ATROUS = 5, // wavelet levels of the regular part (steps 1..16)
  CAUSTIC_LEVELS = 6, // and of the caustic part (steps 1..32)
  LUMINANCE_SIGMA = 1.5, // luminance stop of the regular chain, in standard deviations of the difference
  CAUSTIC_SIGMA = 4, // and of the caustic chain
  DIRECT_LEVELS = 5, // and of the direct part (steps 1..16)
  DIRECT_PREPARE = ATROUS + CAUSTIC_LEVELS + 1, // the pass that prepares the direct part, before its chain
  // prepare, the regular and caustic chains, the direct part's prepare and chain, combine
  DENOISE_PASSES = ATROUS + CAUSTIC_LEVELS + DIRECT_LEVELS + 3,
  VIEW_BYTES = 176,
  PARAM_STRIDE = 512,
  PARAM_BYTES = 368,
  // A view not drawn in this many engine frames (`onPreUpdate` calls) is released with its buffers: a view drawn every
  // other frame (two render calls a frame, one with it) keeps its image, an XR session's eyes are freed soon after it ends.
  VIEW_FRAMES = 4;

// First-fit allocator over runs of free words: [start, length] pairs sorted by start, neighbours merged.
class Runs {
  runs: number[];
  constructor(start: number, capacity: number) {
    this.runs = capacity > start ? [start, capacity - start] : [];
  }
  alloc(n: number): number {
    const r = this.runs;
    for (let i = 0; i < r.length; i += 2)
      if (r[i + 1] >= n) {
        const at = r[i];
        r[i] += n;
        r[i + 1] -= n;
        if (!r[i + 1]) r.splice(i, 2);
        return at;
      }
    return -1;
  }
  release(start: number, n: number): void {
    const r = this.runs;
    let i = 0;
    while (i < r.length && r[i] < start) i += 2;
    if (i < r.length && start + n === r[i]) {
      r[i] = start;
      r[i + 1] += n;
    } else r.splice(i, 0, start, n);
    if (i && r[i - 2] + r[i - 1] === start) {
      r[i - 1] += r[i + 1];
      r.splice(i, 2);
    }
  }
}

/** `trace` is a compute pipeline, or on the WebGL2 layer the route's stand-in (compat.ts). */
type TraceKernel = GPUComputePipeline | RouteKernel;

interface Pipelines {
  trace: TraceKernel;
}
/** The denoiser's kernels. */
interface DenoisePipelines {
  prepare: GPUComputePipeline;
  atrous: GPUComputePipeline;
  combine: GPUComputePipeline;
}
/** Scene buffers on one device: material tables, voxel regions, scene records and lights, environment texels. */
interface SceneBuffers {
  /** Table 0 (`scene.materials`), uniform: the shader reads it there, faster than from storage. */
  table0: GPUBuffer;
  materials: GPUBuffer;
  voxels: GPUBuffer;
  scene: GPUBuffer;
  env: GPUBuffer;
}
interface Gpu {
  device: GPUDevice;
  lost: boolean;
  /** Why the device was lost, as its `lost` promise gave it (KB-COMPAT-LOSTWHY1). */
  lostWhy?: string;
  /** The work this device's trace submissions carry (dispatch.ts), from its measured speed. */
  pacer: WorkPacer;
  /** A viewport frame's submissions still being measured (one group at a time). */
  pacing?: boolean;
  traceLayout: GPUBindGroupLayout;
  denoiseLayout: GPUBindGroupLayout;
  displayLayout: GPUBindGroupLayout;
  pipelines?: Pipelines;
  /** The preview kernel, ready long before the full pipelines. */
  preview?: GPUComputePipeline;
  /**
   * The trace module, and its kernels compiled when first needed: `ids` at the first render with AOVs, `coverage` at the
   * first transparent render (the `Tables` ones read model material tables).
   */
  traceModule?: GPUShaderModule;
  ids?: Promise<GPUComputePipeline>;
  coverage?: Promise<GPUComputePipeline>;
  idsTables?: Promise<GPUComputePipeline>;
  coverageTables?: Promise<GPUComputePipeline>;
  /**
   * The denoiser's kernels, compiled with the tracer when `denoise` is on then, else when an image is first denoised
   * (KB-VPT-COLDWASTE1). `denoiseAwaited`: the viewport asked for them and reports their failure.
   */
  denoisePending?: Promise<DenoisePipelines>;
  denoise?: DenoisePipelines;
  denoiseAwaited?: boolean;
  /** The tracing kernel that reads model material tables (TABLES), compiled when a scene first has them. */
  tableKernelPending?: Promise<TraceKernel>;
  tableKernel?: TraceKernel;
  /** On the WebGL2 layer: how `trace` runs there (compat.ts), and what each trace bind group binds, for that route. */
  route?: Promise<TraceRoute>;
  routeReady?: TraceRoute;
  inputs?: WeakMap<GPUBindGroup, TraceInputs>;
  display: Map<string, { pipeline?: GPURenderPipeline }>;
  buffers: SceneBuffers;
  /** Energy-compensation albedo tables (uniform) and the storage buffer the GPU integrates them into. */
  tables: GPUBuffer;
  tableScratch: GPUBuffer;
  /** Bound where a binding is unused (no caustic buffer without denoising): one for writable, one for read-only
   * bindings, since a pass may not bind one buffer both ways. */
  dummy: GPUBuffer;
  dummyRead: GPUBuffer;
  /** Bound where the denoiser's history is unused (captures, the wavelet levels): one to read, one to write. */
  dummyHistory: [GPUTexture, GPUTexture];
  capacity: number;
  runs: Runs;
  regions: Map<PackedModel, number>;
  envSource?: PackedEnvironment;
  layout?: { scene: SceneLayout; lights: LightLayout };
  version: number;
  resources: number;
}
/** Accumulation (and denoiser) buffers of one image size. */
/** The parts `trace` sums apart from the rest for these targets' denoiser: 1 the caustic part, 2 the direct part. */
const partsOf = (t: Targets): number => (t.caustics ? (t.focusing ? 1 : 0) | (t.direct ? 2 : 0) : 0);

interface Targets {
  width: number;
  height: number;
  accum: GPUBuffer;
  albedo: GPUBuffer;
  normals: GPUBuffer;
  ping?: GPUBuffer;
  pong?: GPUBuffer;
  guide?: GPUBuffer;
  /** Caustic part of the samples (when denoising), and its filter's ping-pong pair. */
  caustics?: GPUBuffer;
  cping?: GPUBuffer;
  cpong?: GPUBuffer;
  params?: GPUBuffer;
  /**
   * The viewport denoiser's history, as halves (`rgba32uint`): the last frame after a restart, and this frame's (see
   * DENOISE). Textures, so that every storage buffer holds one image and a 4K viewport fits the default binding size.
   */
  history?: [GPUTexture, GPUTexture];
  /** Images a pixel in `caustics`: the caustic part, the direct part, or both side by side (caustic, then direct). */
  lanes?: number;
  /** The scene has materials that focus light: there is a caustic chain. */
  focusing?: boolean;
  /**
   * The direct part is filtered apart: there is a direct chain. The direct part (`Path.direct` in `trace`) is the
   * light that reached the eye after at most one scattering event and is no caustic: what the lights and the sky
   * shine on the surfaces seen, their shadows with it. Filtered apart, the bounced light's first estimate may be wide
   * without softening a shadow's edge. In the denoiser `causticAt` and `directAt` read a pixel's sums by flags 2 and
   * 128 (with both, two lanes, the caustic one first).
   */
  direct?: boolean;
  /**
   * The direct chain's second buffer where there is no caustic chain (its first is `ping`, free once the regular
   * chain has run; with a caustic chain its second is `cpong`, free once that chain has run).
   */
  dpong?: GPUBuffer;
  /** The viewport's history of the direct part's estimate: the last frame after a restart, and scratch. */
  dhistory?: [GPUTexture, GPUTexture];
  /** The direct part's prepare pass reading either of `dhistory` (index `dflip` holds the last restart's frame). */
  directGroups?: [GPUBindGroup, GPUBindGroup];
  dflip?: number;
  /** One per denoiser pass; none for the caustic chain's passes when there are no caustics. */
  denoiseGroups?: (GPUBindGroup | undefined)[];
}
interface View extends Targets {
  frame: GPUBuffer;
  uniform: GPUBuffer;
  traceGroup?: GPUBindGroup;
  traceKey?: string;
  /** A frame cut into several dispatches (dispatch.ts): each one's frame uniform (in `frames`) and bind group. */
  bands?: { key: string; frames: GPUBuffer; groups: GPUBindGroup[] };
  displayRaw?: GPUBindGroup;
  displayDenoised?: GPUBindGroup;
  /** The denoised image blended with its history (in ping), shown when the last denoising kept history. */
  displayResolved?: GPUBindGroup;
  resolved?: boolean;
  denoisedAt: number;
}
/**
 * One view's progressive image (KB-VPT-XR-VIEWS): its targets, samples, accumulation key and denoiser history. Each
 * `PassContext.view` id has its own (the plain full-canvas frame too), so two views with different cameras, such as an
 * XR session's eyes, each accumulate instead of restarting each other's image every frame; a view that is no longer
 * drawn is released with its buffers ({@link VIEW_FRAMES}).
 */
interface ViewState {
  /** Never reused: names this view's sums on the WebGL2 route. */
  serial: number;
  samples: number;
  // Bumped whenever the view's accumulation restarts.
  epoch: number;
  // Bumped when it restarts for anything but a move of the camera (scene, options, size, device, a released view): a
  // trace of the WebGL2 route that lands after that is dropped.
  cut: number;
  /**
   * On the WebGL2 route, while the view's camera has no samples yet: the samples of the image on screen, traced with an
   * earlier camera (0: none). A camera move keeps the image until a batch for a later camera lands (KB-VPT-ROUTE-MOVING).
   */
  held: number;
  /** View-projection of the camera the image on screen was traced with (the view's own, but for a held image). */
  matrix: Float64Array;
  key: Float64Array;
  /** The view's last denoised frame (its camera, scene version and size) and whether the camera moved since. */
  history: {
    matrix: Float32Array;
    corners: Float32Array;
    version: number;
    width: number;
    height: number;
    valid: boolean;
  };
  restarted: boolean;
  /** The view shows preview samples (the full tracer is still compiling). */
  previewing: boolean;
  /** The view's image shows undenoised while the denoiser's kernels compile. */
  raw?: boolean;
  // Whether the view's last draw showed the traced image (false while the display pipeline for its target compiles).
  shown: boolean;
  frameMs: number;
  lastTrace: number;
  width: number;
  height: number;
  requested: [number, number];
  limitedBy: VoxelPathTracerStats['limitedBy'];
  /** Corner rays of the camera the image on screen was traced with, for its denoiser. */
  corners: Float32Array;
  /** The engine frame (`onPreUpdate` count) the view was last drawn in. */
  drawn: number;
  released: boolean;
  /** GPU targets on the current device state, made at the view's first draw. */
  image?: View;
  /** The route keys this view's sums are kept under. */
  routeKeys: Set<string>;
  /**
   * The view's trace on the route, running on its own (TraceRoute.run awaits its census read-backs): `landed` once
   * its sums are complete, when the view's next draw adds them into its image (`adds`, one per dispatch) and counts
   * its samples. `s0` samples were in the image it adds to (0: it starts one), traced with the camera of `matrix` and
   * `corners`.
   */
  routeJob?: {
    epoch: number;
    cut: number;
    s0: number;
    count: number;
    matrix: Float64Array;
    corners: Float32Array;
    width: number;
    adds: { inputs: TraceInputs; rows: number; key: string }[];
    landed: boolean;
  };
}

let serial = 0;
// Device loss, watched once per device for every tracer state on it. A reaction on `device.lost` cannot be taken
// back, so one per tracer kept each disposed tracer, its GPU state and (on the WebGL2 layer) its buffers' CPU copies
// reachable for as long as the device lived. The device's one reaction closes over this set only; a released state
// leaves it.
// Each state also keeps why (the lost info's reason and message), so an error thrown for the loss names its cause.
type LostState = { lost: boolean; lostWhy?: string };
const lostWatch = new WeakMap<GPUDevice, { lost: boolean; why?: string; states: Set<LostState> }>();
const watchLost = (device: GPUDevice, state: LostState) => {
  let watch = lostWatch.get(device);
  if (!watch) {
    const w: { lost: boolean; why?: string; states: Set<LostState> } = (watch = { lost: false, states: new Set() });
    lostWatch.set(device, w);
    void device.lost?.then((info?: GPUDeviceLostInfo) => {
      w.lost = true;
      w.why = info ? `${info.reason}: ${info.message || 'no message'}` : undefined;
      for (const s of w.states) (s.lost = true), (s.lostWhy = w.why);
      w.states.clear();
    });
  }
  if (watch.lost) (state.lost = true), (state.lostWhy = watch.why);
  else watch.states.add(state);
};
const unwatchLost = (device: GPUDevice, state: LostState) => lostWatch.get(device)?.states.delete(state);
/** Returns `s`, or throws its motion interval error when `o` opens the shutter. */
const moving = (s: SceneSnapshot, o: Settings): SceneSnapshot => {
  if (o.shutter > 0 && s.motionError) throw s.motionError;
  return s;
};
/** FNV-1a over a matrix's float32 bits. */
const cameraHash = (m: ArrayLike<number>) => {
  const bits = new Uint32Array(Float32Array.from(m).buffer);
  let h = 0x811c9dc5;
  for (const b of bits) h = Math.imul(h ^ b, 0x01000193);
  return h >>> 0;
};
const aborted = (signal?: AbortSignal) => {
  if (signal?.aborted) throw signal.reason ?? new DOMException('The render was aborted', 'AbortError');
};

/**
 * Progressive WebGPU path tracer for voxel scenes: an engine plugin that, while `enabled`, replaces the frame with a
 * path-traced image of a {@link VoxelTraceScene} seen through the engine camera (perspective, or orthographic through
 * `Camera.project`), refining it every frame until `maxSamples`. Models are walked in 8^3 bricks and voxels
 * (Amanatides-Woo), instances through a bounding volume hierarchy; materials, lights and options are listed in the
 * README. `capture` renders a PNG of any size off screen.
 *
 * ```ts
 * const tracer = VoxelPathTracer.attach(engine, { scene });
 * await tracer.ready; // pipelines compiled (frames before this show the ordinary raster image)
 * tracer.setScene(next); // validated whole; the accumulation restarts
 * const png = await tracer.capture({ width: 3840, height: 2160, samples: 512 });
 * tracer.dispose();
 * ```
 */
export class VoxelPathTracer implements EnginePlugin {
  /** Plugin name, unique per tracer. */
  readonly name = `voxel-pathtracer:${serial++}`;
  #engine?: Engine;
  #graph?: FrameGraph;
  #removePass?: () => void;
  #disposed = false;
  #enabled = true;
  #settings: Settings;
  #cache: SceneCache = { models: new Map(), emitters: new WeakMap() };
  #snapshot: SceneSnapshot;
  #version = 1;
  #gpu?: Gpu;
  #status: 'compiling' | 'ready' | 'failed' | 'disposed' = 'compiling';
  #error: unknown;
  /** samplesPerFrame 'auto': the current count, the display interval estimate, the cap after a missed frame and frames to keep it. */
  #auto = 1;
  #interval = 0;
  #cap = 64;
  #hold = 0;
  #streak = 0;
  #ready!: Promise<void>;
  #settle?: [() => void, (error: unknown) => void];
  /** Every view's image, by `PassContext.view` id ('' for the plain frame; KB-VPT-XR-VIEWS). */
  #views = new Map<string, ViewState>();
  #viewSerial = 0;
  /** The view drawn last, which `stats` reports. */
  #current: ViewState = this.#newView();
  /** Engine frames so far (`onPreUpdate` calls), and the one samplesPerFrame 'auto' was last paced in. */
  #tick = 0;
  #pacedAt = -1;
  #bytes = 0;
  #capturing = 0;
  #job: Promise<unknown> = Promise.resolve();
  /** Captures and renders queued or running. */
  #pending = 0;
  #frame = new ArrayBuffer(FRAME_BYTES);
  #view = new Float32Array(VIEW_BYTES / 4);
  #inverse = new Float64Array(16);
  #corners = new Float32Array(32);

  protected constructor(options: VoxelPathTracerOptions) {
    if (!options || typeof options !== 'object')
      throw new TypeError('VoxelPathTracer.attach expects (engine, {scene, ...options})');
    const { scene, ...rest } = options;
    this.#settings = settings(rest, DEFAULTS);
    this.#snapshot = moving(buildSnapshot(scene, this.#cache, DEFAULT_WORDS), this.#settings);
    this.#newReady();
  }

  /**
   * Creates a tracer for `options.scene` and adds it to `engine` (WebGPU backend). Pipelines compile in the background:
   * until {@link VoxelPathTracer.ready} resolves, frames show the ordinary raster image.
   * @throws TypeError when the scene or an option has the wrong shape (duplicate ids, a missing model or material).
   * @throws RangeError for values out of range or a scene over the device's storage limits.
   * @throws MargoError `unsupported` without the WebGPU backend.
   */
  static attach(engine: EngineKernel, options: VoxelPathTracerOptions): VoxelPathTracer {
    const tracer = new this(options);
    try {
      engineRuntime(engine).use(tracer);
    } catch (error) {
      tracer.dispose();
      throw error;
    }
    return tracer;
  }

  /** Tracing kernel for an optional tracer subclass; called again after device restoration. */
  protected tracingSource(): string {
    return TRACE;
  }

  /** Additional scene-binding words owned by an optional geometry entry. */
  protected sceneWordReserve(): number {
    return 0;
  }

  /** Append optional geometry to the existing scene binding, including capture copies and device restoration. */
  protected sceneStorage(words: Uint32Array): Uint32Array {
    return words;
  }

  /** Whether optional geometry moves over the shutter, so each path samples its own time when `shutter` is above 0. */
  protected geometryMoving(): boolean {
    return false;
  }

  /** Decode a non-voxel instance AOV, reserving optional geometry ids for subclasses. */
  protected imageInstance(id: number): number {
    return id === -2 ? -2 : id === -3 ? -3 : -1;
  }

  /** Whether the traced image replaces the frame. While false the tracer draws nothing and traces nothing. */
  get enabled(): boolean {
    return this.#enabled;
  }
  set enabled(value: boolean) {
    flag(value, 'enabled');
    if (value && !this.#enabled) this.#restart();
    if (!value) for (const v of this.#views.values()) v.shown = false;
    this.#enabled = value;
  }

  /**
   * Samples, timing and size of the viewport image (of the view drawn last, when a frame draws several: each view keeps
   * its own), and the GPU memory of every view and the scene.
   */
  get stats(): VoxelPathTracerStats {
    const v = this.#current;
    return {
      samples: v.previewing ? 0 : v.samples,
      frameMs: v.frameMs,
      gpuBytes: this.#bytes,
      converged: v.shown && !v.previewing && !v.raw && v.samples >= this.#settings.maxSamples,
      width: v.width,
      height: v.height,
      requestedWidth: v.requested[0],
      requestedHeight: v.requested[1],
      ...(v.limitedBy ? { limitedBy: v.limitedBy } : {}),
      sceneRevision: this.#snapshot.revision,
      packedModels: this.#snapshot.packedModels,
      reusedModels: this.#snapshot.reusedModels,
      renders: this.#pending,
    };
  }

  /**
   * Compatible addition: resolves once the compute pipelines are compiled on the current device (a new promise
   * after a device restore); rejects with the compile error, or MargoError `disposed`. The denoiser's are among them
   * when `denoise` is on then; otherwise they compile when an image is first denoised, and the id kernel at the first
   * render with AOVs.
   */
  get ready(): Promise<void> {
    return this.#ready;
  }

  /** Compatible addition: 'compiling', 'ready', 'failed' (see `error`) or 'disposed'. */
  get status(): 'compiling' | 'ready' | 'failed' | 'disposed' {
    return this.#status;
  }

  /** Compatible addition: the pipeline error when `status` is 'failed'. */
  get error(): unknown {
    return this.#error;
  }

  /**
   * Compatible addition: a copy of the options in effect (scene excluded), defaults filled in; the same shape as
   * `resolveTraceOptions` returns and `VOXEL_PATHTRACER_DEFAULTS` holds.
   */
  get options(): Readonly<ResolvedTraceOptions> {
    return publicSettings(this.#settings);
  }

  /**
   * Replaces the scene with a validated copy and restarts accumulation. Models whose id, revision and size match the
   * current scene's keep their packed and uploaded voxels.
   * @throws TypeError / RangeError for an invalid scene (the current scene stays); MargoError `disposed`.
   */
  setScene(scene: VoxelTraceScene): void {
    this.#alive();
    const limit = this.#gpu ? Math.floor(this.#gpu.device.limits.maxStorageBufferBindingSize / 4) : DEFAULT_WORDS;
    this.#snapshot = moving(buildSnapshot(scene, this.#cache, limit, this.sceneWordReserve()), this.#settings);
    this.#version++;
    for (const v of this.#views.values()) this.#restartView(v, false);
  }

  /**
   * Changes options (all validated before any applies). Sampling, lens, shutter and clamp changes restart
   * accumulation; exposure, tone mapping, denoising and sample budgets apply to the current image.
   * @throws TypeError / RangeError for an invalid option; MargoError `disposed`.
   */
  setOptions(options: Partial<Omit<VoxelPathTracerOptions, 'scene'>>): void {
    this.#alive();
    if (options && typeof options === 'object' && 'scene' in options)
      throw new TypeError('VoxelPathTracer setOptions does not take a scene; call setScene');
    this.#apply(settings(options, this.#settings));
  }

  /**
   * Compatible addition: returns the named options (every option when `names` is omitted) to their defaults
   * (`VOXEL_PATHTRACER_DEFAULTS`), which leaving an option out of `setOptions` never does: `focusDistance` becomes
   * automatic again, `previousCamera`, `distortion`, `bounceLimits`, `edges`, `grid` and `gamma` unset. Accumulation
   * restarts when a sampling option changes, as with `setOptions`.
   * @throws TypeError for a name that is not an option (nothing changes); MargoError `disposed`.
   */
  resetOptions(names?: Iterable<keyof Omit<VoxelPathTracerOptions, 'scene'>>): void {
    this.#alive();
    this.#apply(resetSettings(this.#settings, names));
  }

  #apply(next: Settings): void {
    moving(this.#snapshot, next);
    const previous = this.#settings;
    this.#settings = next;
    if (RESETS.some((k) => !Object.is(previous[k], next[k]))) this.#restart();
    if (next.order !== previous.order && this.#graph) this.#register(this.#graph);
  }

  /**
   * Compatible addition: forgets the packed voxels of the named models of the current scene (all of them when `ids` is
   * omitted), so the next `setScene` packs and uploads them again from their voxels, whatever their revision or
   * `contentKey`. The image being traced is unchanged until then. Ids that name no model are ignored.
   * @throws TypeError when `ids` is not a list of strings; MargoError `disposed`.
   */
  invalidateModels(ids?: Iterable<string>): void {
    this.#alive();
    if (ids !== undefined && (ids === null || typeof ids !== 'object' || !(Symbol.iterator in ids)))
      throw new TypeError(
        'VoxelPathTracer invalidateModels takes a list of model ids, or nothing for all of them; pass an array of ids',
      );
    const list = ids === undefined ? undefined : [...ids];
    if (list?.some((id) => typeof id !== 'string'))
      throw new TypeError('VoxelPathTracer invalidateModels takes model ids (strings); pass ids from your models');
    const cache = this.#cache;
    if (!list) {
      cache.models.clear();
      cache.keys?.clear();
      return;
    }
    for (const id of list) {
      const p = cache.models.get(id);
      if (!p) continue;
      cache.models.delete(id);
      if (cache.keys) for (const [key, q] of cache.keys) if (q === p) cache.keys.delete(key);
      for (const [other, q] of cache.models) if (q === p) cache.models.delete(other);
    }
  }

  /**
   * Compatible addition: resolves once every capture and `renderImage` call made before it has settled (resolved or
   * rejected, aborted ones included), and the GPU has finished the work they submitted. Their buffers are released by
   * the time each promise settles (`stats.gpuBytes` no longer counts them); this also waits for dispatches already
   * queued on the GPU when an abort stopped one. Never rejects: after `dispose` or a lost device it resolves once
   * the queued promises have settled.
   */
  async whenIdle(): Promise<void> {
    await this.#job;
    const gpu = this.#gpu;
    if (gpu && !gpu.lost && !this.#disposed)
      try {
        await gpu.device.queue.onSubmittedWorkDone();
      } catch {
        // A device lost meanwhile has no work left.
      }
  }

  /** Discards the accumulated samples; the next frame starts a new image. */
  reset(): void {
    this.#alive();
    this.#restart();
  }

  // A new image in every view, that a view's history must not blend into (the camera's moves keep it).
  #restart(): void {
    for (const v of this.#views.values()) this.#restartView(v, true);
  }

  // A new image in view `v`; `forget`: its denoiser history is stale too. `hold` (the WebGL2 route, when only the
  // camera moved): the image on screen stays until a batch for a later camera lands, since a batch lands a frame or more
  // after the frame that starts it and a camera that moves every frame would otherwise never be shown one.
  #restartView(v: ViewState, forget: boolean, hold = false): void {
    if (hold) v.held = v.samples || v.held;
    else {
      v.held = 0;
      v.cut++;
    }
    v.samples = 0;
    v.epoch++;
    if (forget) v.history.valid = false;
  }

  // Whether a trace of the WebGL2 route still belongs to view `v`'s image: nothing but the camera changed since it
  // started, and it either starts an image (shown when it lands, whatever the camera did meanwhile) or adds to the one
  // the view's camera still accumulates. A batch that would add to an image the camera has left is dropped: that image
  // is on screen already, and the new camera's first batch starts sooner.
  #routeFits(v: ViewState, job: { epoch: number; cut: number; s0: number }): boolean {
    return job.cut === v.cut && (job.s0 === 0 || job.epoch === v.epoch);
  }

  #newView(): ViewState {
    return {
      serial: this.#viewSerial++,
      samples: 0,
      epoch: 0,
      cut: 0,
      held: 0,
      matrix: new Float64Array(16),
      key: new Float64Array(30),
      history: {
        matrix: new Float32Array(16),
        corners: new Float32Array(32),
        version: -1,
        width: 0,
        height: 0,
        valid: false,
      },
      restarted: false,
      previewing: false,
      shown: false,
      frameMs: 0,
      lastTrace: 0,
      width: 0,
      height: 0,
      requested: [0, 0],
      limitedBy: undefined,
      corners: new Float32Array(32),
      drawn: this.#tick,
      released: false,
      routeKeys: new Set(),
    };
  }

  // The image of the view being drawn (PassContext.view id; '' for the plain frame), made at its first draw.
  #viewOf(c: Context): ViewState {
    const id = c.view?.id ?? '';
    let v = this.#views.get(id);
    if (!v) this.#views.set(id, (v = this.#newView()));
    v.drawn = this.#tick;
    this.#current = v;
    return v;
  }

  // Frees view `v`'s GPU targets (and its sums on the WebGL2 route); its next draw starts a new image.
  #releaseImage(v: ViewState): void {
    const image = v.image;
    v.image = undefined;
    v.routeJob = undefined;
    v.samples = 0;
    v.held = 0;
    v.epoch++;
    v.cut++;
    for (const key of v.routeKeys) this.#gpu?.routeReady?.release(key);
    v.routeKeys.clear();
    if (!image) return;
    this.#releaseTargets(image);
    this.#destroy(image.frame);
    this.#destroy(image.uniform);
    this.#destroy(image.bands?.frames);
  }

  /**
   * @internal Engine plugin hook, once per frame (a positive `delta`; picks pass 0): releases the views not drawn in
   * the last VIEW_FRAMES frames, with their buffers.
   */
  onPreUpdate(delta: number): void {
    if (!(delta > 0)) return;
    this.#tick++;
    for (const [id, v] of this.#views)
      if (this.#tick - v.drawn > VIEW_FRAMES) {
        this.#views.delete(id);
        v.released = true;
        this.#releaseImage(v);
      }
  }

  /**
   * Compatible addition: the closest visible voxel along a world ray (model-local cell, face, palette index), from the
   * scene being traced. Ground and lights are not hit.
   * @throws TypeError / RangeError for a malformed ray; MargoError `disposed`.
   */
  raycast(origin: TraceVec3, direction: TraceVec3, maxDistance = Infinity): VoxelTraceHit | null {
    this.#alive();
    const o = checkVec3(origin, 'raycast origin', false, 'pass a world point'),
      d = checkVec3(direction, 'raycast direction', false, 'pass a direction');
    if (!(Math.hypot(d[0], d[1], d[2]) > 0))
      throw new RangeError('VoxelPathTracer raycast direction is zero; pass a non-zero direction');
    checkNumber(maxDistance, 'raycast maxDistance', 0, Infinity, 'pass a distance, 0 or more');
    const s = this.#snapshot,
      found = raycastSnapshot(s, o, d, maxDistance);
    if (!found) return null;
    const instance = s.instances[found.instance],
      { hit, distance } = found,
      normal: [number, number, number] = [0, 0, 0],
      length = Math.hypot(d[0], d[1], d[2]);
    normal[hit.axis] = hit.sign;
    return {
      instanceId: instance.id,
      modelId: s.modelIds[instance.model],
      cell: hit.cell,
      normal,
      adjacent: [hit.cell[0] + normal[0], hit.cell[1] + normal[1], hit.cell[2] + normal[2]],
      paletteIndex: hit.value,
      distance,
      point: [o[0] + (d[0] / length) * distance, o[1] + (d[1] / length) * distance, o[2] + (d[2] / length) * distance],
    };
  }

  /**
   * Renders a PNG of `width` x `height` pixels at `samples` samples per pixel from the engine camera (its aspect set
   * to the image's), on separate GPU buffers and in tiles; the viewport pauses tracing meanwhile and keeps its image.
   * Rejects with the signal's reason when aborted, MargoError `failed` when the GPU device is lost, MargoError
   * `disposed` when the tracer is disposed meanwhile.
   * @throws TypeError / RangeError for invalid options (as a rejection).
   */
  capture(options: VoxelTraceCaptureOptions): Promise<Blob> {
    return this.#enqueue(async () => {
      const o = this.#renderOptions(options, 1 << 26),
        display = { ...this.#settings },
        writer = new PngWriter(o.width, o.height, o.transparent),
        channels = writer.channels;
      try {
        await this.#render(o, false, async (y0, rows, band) => {
          const bytes = new Uint8Array(o.width * rows * channels);
          displayRows(display, o.width, o.height, y0, rows, band.color, band.alpha, channels, bytes);
          await writer.write(bytes, rows);
        });
        return await writer.finish();
      } catch (error) {
        writer.abort();
        throw error;
      }
    });
  }

  /**
   * Compatible addition: renders linear float data (and with `aovs` albedo, normals, depth, instance and palette ids)
   * the way `capture` renders a PNG.
   * @throws TypeError / RangeError for invalid options (as a rejection); see `capture` for the other rejections.
   */
  renderImage(options: VoxelTraceRenderOptions): Promise<VoxelTraceImage> {
    return this.#enqueue(async () => {
      const o = this.#renderOptions(options, 1 << 24),
        n = o.width * o.height,
        color = new Float32Array(n * 3),
        aovs = options.aovs === true,
        albedo = aovs ? new Float32Array(n * 3) : undefined,
        normal = aovs ? new Float32Array(n * 3) : undefined,
        depth = aovs ? new Float32Array(n) : undefined,
        instance = aovs ? new Int32Array(n) : undefined,
        palette = aovs ? new Uint8Array(n) : undefined,
        alpha = o.transparent ? new Float32Array(n) : undefined,
        sources = this.#snapshot.instances.map((v) => v.source);
      await this.#render(o, aovs, async (y0, rows, band) => {
        const at = y0 * o.width;
        color.set(band.color, at * 3);
        if (alpha) alpha.set(band.alpha!, at);
        if (!aovs) return;
        albedo!.set(band.albedo!, at * 3);
        normal!.set(band.normal!, at * 3);
        depth!.set(band.depth!, at);
        for (let i = 0; i < o.width * rows; i++) {
          const id = band.ids![i];
          if (id >= 256) {
            instance![at + i] = sources[Math.floor(id / 256) - 1] ?? -1;
            palette![at + i] = id % 256;
          } else instance![at + i] = this.imageInstance(id);
        }
      });
      return {
        width: o.width,
        height: o.height,
        samples: o.samples,
        color,
        albedo,
        normal,
        depth,
        instance,
        palette,
        ...(alpha ? { alpha } : {}),
      };
    });
  }

  /** @internal Engine plugin hook: checks the device and starts compiling. */
  setup(engine: Engine): void {
    this.#alive();
    const device = engine.gpu;
    if (!device)
      throw new MargoError(
        'unsupported',
        'VoxelPathTracer needs WebGPU or the WebGL2 compatibility layer; see https://margoengine.com/errors#voxel-pathtracer',
      );
    this.#engine = engine;
    this.#state(device);
  }

  /** @internal Engine plugin hook: the trace, denoise and display pass. */
  registerPasses(graph: FrameGraph): void {
    this.#graph = graph;
    this.#register(graph);
  }

  /** @internal Engine plugin hook: everything is rebuilt on the new device and accumulation restarts. */
  onDeviceRestored(engine: Engine): void {
    if (this.#disposed) return;
    this.#release();
    if (engine.gpu) this.#state(engine.gpu);
  }

  /** Removes the pass, frees every GPU buffer and leaves the engine. Pending captures reject. Safe to repeat. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    try {
      this.#removePass?.();
    } catch {
      // The graph is executing (dispose from inside a frame); the pass checks #disposed and does nothing.
    }
    this.#engine?.sceneOf(this)?.removePlugin(this.name);
    this.#release();
    this.#engine = this.#graph = this.#removePass = undefined;
    if (this.#status === 'compiling') this.#settle?.[1](new MargoError('disposed', 'VoxelPathTracer is disposed'));
    this.#status = 'disposed';
  }

  /** Same as {@link VoxelPathTracer.dispose} (for `using`). */
  [Symbol.dispose](): void {
    this.dispose();
  }

  #alive(): void {
    if (this.#disposed) throw new MargoError('disposed', 'VoxelPathTracer is disposed; attach a new one');
  }

  #newReady(): void {
    this.#ready = new Promise<void>((resolve, reject) => {
      this.#settle = [resolve, reject];
    });
    this.#ready.catch(() => {});
  }

  #register(graph: FrameGraph): void {
    this.#removePass?.();
    this.#removePass = graph.add({
      name: this.name,
      order: this.#settings.order,
      execute: (c) => {
        if (c.backend !== 'webgpu' || !this.#enabled || this.#disposed) return;
        // A temporal pass's sub-pixel raster jitter (TAA's Halton offset) is not a camera move: the tracer keys,
        // traces and reprojects with the source camera and jitters its own pixels, so accumulation survives TAA.
        const raster = c.camera;
        c.camera = unjitteredCamera(raster);
        try {
          this.#execute(c);
        } finally {
          c.camera = raster;
        }
      },
    });
  }

  #buffer(gpu: Gpu, size: number, usage: number): GPUBuffer {
    const b = gpu.device.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage });
    this.#bytes += b.size;
    return b;
  }
  #destroy(b: GPUBuffer | undefined): void {
    if (!b) return;
    this.#bytes -= b.size;
    b.destroy();
  }
  // A width x height rgba32uint texture (16 bytes per texel) the denoiser reads and writes.
  #texture(gpu: Gpu, width: number, height: number): GPUTexture {
    const t = gpu.device.createTexture({
      size: [width, height],
      format: 'rgba32uint',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
    });
    this.#bytes += width * height * 16;
    return t;
  }
  #destroyTexture(t: GPUTexture | undefined): void {
    if (!t) return;
    this.#bytes -= t.width * t.height * 16;
    t.destroy();
  }

  // GPU state for `device`: layouts, empty scene buffers, pipelines compiling in the background.
  #state(device: GPUDevice): Gpu {
    if (this.#gpu?.device === device) return this.#gpu;
    checkSceneStorage(
      this.#snapshot,
      Math.floor(device.limits.maxStorageBufferBindingSize / 4),
      this.sceneWordReserve(),
    );
    if (this.#gpu) this.#release();
    const C = GPUShaderStage.COMPUTE,
      F = GPUShaderStage.FRAGMENT,
      entry = (binding: number, type: 'uniform' | 'read-only-storage' | 'storage', visibility = C) => ({
        binding,
        visibility,
        buffer: { type },
      }),
      traceLayout = device.createBindGroupLayout({
        entries: [
          entry(0, 'uniform'),
          entry(1, 'uniform'),
          entry(2, 'read-only-storage'),
          entry(3, 'read-only-storage'),
          entry(4, 'read-only-storage'),
          entry(5, 'read-only-storage'),
          entry(6, 'storage'),
          entry(7, 'storage'),
          entry(8, 'storage'),
          entry(9, 'uniform'),
          entry(10, 'storage'),
        ],
      }),
      tablesLayout = device.createBindGroupLayout({ entries: [entry(0, 'storage')] }),
      denoiseLayout = device.createBindGroupLayout({
        entries: [
          entry(0, 'uniform'),
          entry(1, 'read-only-storage'),
          entry(2, 'read-only-storage'),
          entry(3, 'read-only-storage'),
          entry(4, 'read-only-storage'),
          entry(5, 'storage'),
          entry(6, 'storage'),
          entry(7, 'read-only-storage'),
          entry(8, 'storage'),
          { binding: 9, visibility: C, texture: { sampleType: 'uint' as const } },
          {
            binding: 10,
            visibility: C,
            storageTexture: { access: 'write-only' as const, format: 'rgba32uint' as const },
          },
        ],
      }),
      displayLayout = device.createBindGroupLayout({
        entries: [
          entry(0, 'uniform', GPUShaderStage.VERTEX | F),
          entry(1, 'read-only-storage', F),
          entry(2, 'read-only-storage', F),
        ],
      });
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      gpu: Gpu = {
        device,
        lost: false,
        pacer: new WorkPacer(),
        traceLayout,
        denoiseLayout,
        displayLayout,
        display: new Map(),
        buffers: undefined as unknown as SceneBuffers,
        tables: undefined as unknown as GPUBuffer,
        tableScratch: undefined as unknown as GPUBuffer,
        dummy: undefined as unknown as GPUBuffer,
        dummyRead: undefined as unknown as GPUBuffer,
        dummyHistory: undefined as unknown as [GPUTexture, GPUTexture],
        capacity: 0,
        runs: new Runs(4, 4),
        regions: new Map(),
        version: 0,
        resources: 0,
      };
    this.#gpu = gpu;
    if (compatTier(device) === 'webgl2') gpu.inputs = new WeakMap();
    gpu.route = loadCompatRoute(device, () => import('./compat.js'))?.then(
      ({ TraceRoute }) => (gpu.routeReady = new TraceRoute(device, this.tracingSource())),
    );
    gpu.buffers = {
      table0: this.#buffer(
        gpu,
        256 * MATERIAL_FLOATS * 4,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      ),
      materials: this.#buffer(gpu, 16, storage),
      voxels: this.#buffer(gpu, 16, storage),
      scene: this.#buffer(gpu, 16, storage),
      env: this.#buffer(gpu, 16, storage),
    };
    gpu.tables = this.#buffer(gpu, TABLE_VEC4 * 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    gpu.tableScratch = this.#buffer(gpu, TABLE_VEC4 * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    gpu.dummy = this.#buffer(gpu, 16, GPUBufferUsage.STORAGE);
    gpu.dummyRead = this.#buffer(gpu, 16, GPUBufferUsage.STORAGE);
    gpu.dummyHistory = [this.#texture(gpu, 1, 1), this.#texture(gpu, 1, 1)];
    gpu.capacity = 4;
    watchLost(device, gpu);
    for (const v of this.#views.values()) this.#restartView(v, false);
    if (this.#status !== 'compiling') this.#newReady();
    this.#status = 'compiling';
    const trace = (gpu.traceModule = device.createShaderModule({ code: this.tracingSource() })),
      tables = device.createShaderModule({ code: TABLES }),
      layout = (l: GPUBindGroupLayout) => device.createPipelineLayout({ bindGroupLayouts: [l] }),
      compute = (module: GPUShaderModule, entryPoint: string, l: GPUBindGroupLayout) =>
        device.createComputePipelineAsync({
          label: `voxel-pathtracer ${entryPoint}`,
          layout: layout(l),
          compute: { module, entryPoint },
        });
    // The small preview kernel first: the viewport shows a lit image while the full tracer compiles. Not on the WebGL2
    // layer's route: there the preview is one program holding a closest hit and a shadow ray, which Direct3D's compiler
    // took longer for (142 to 168 s on an RTX A6000 PC) than for the whole staged tracer, so the viewport shows the
    // raster image until the tracer is ready (docs/limits.md).
    if (!gpu.route)
      compute(trace, 'preview', traceLayout).then(
        (p) => {
          if (this.#gpu === gpu && !this.#disposed && !gpu.pipelines) gpu.preview = p;
        },
        () => {},
      );
    // Only what these settings' first image runs (KB-VPT-COLDWASTE1): the id kernel waits for a render with AOVs, and
    // without `denoise` the denoiser's wait for the first image that is denoised.
    Promise.all([
      this.#trace(gpu, false),
      compute(tables, 'tables', tablesLayout),
      this.#settings.denoise !== false ? this.#denoiser(gpu) : undefined,
    ]).then(
      ([t, table]) => {
        if (this.#gpu !== gpu || this.#disposed) return;
        // Integrate the albedo tables once per device; queue order puts them before any trace.
        const encoder = device.createCommandEncoder(),
          pass = encoder.beginComputePass();
        pass.setPipeline(table);
        pass.setBindGroup(
          0,
          device.createBindGroup({
            layout: tablesLayout,
            entries: [{ binding: 0, resource: { buffer: gpu.tableScratch } }],
          }),
        );
        pass.dispatchWorkgroups(Math.ceil((TABLE_VEC4 * 4) / 64));
        pass.end();
        encoder.copyBufferToBuffer(gpu.tableScratch, 0, gpu.tables, 0, TABLE_VEC4 * 16);
        device.queue.submit([encoder.finish()]);
        gpu.pipelines = { trace: t };
        this.#status = 'ready';
        this.#settle?.[0]();
      },
      (error) => {
        if (this.#gpu !== gpu || this.#disposed) return;
        this.#status = 'failed';
        this.#error = error;
        this.#settle?.[1](error);
        this.#engine?.onError(error);
      },
    );
    return gpu;
  }

  #release(): void {
    const gpu = this.#gpu;
    if (!gpu) return;
    this.#gpu = undefined;
    unwatchLost(gpu.device, gpu);
    gpu.routeReady?.destroy();
    for (const b of Object.values(gpu.buffers)) this.#destroy(b);
    this.#destroy(gpu.tables);
    this.#destroy(gpu.tableScratch);
    this.#destroy(gpu.dummy);
    this.#destroy(gpu.dummyRead);
    for (const t of gpu.dummyHistory) this.#destroyTexture(t);
    // Every view's targets were made on this device state; its route (and the sums it keeps) is destroyed above.
    for (const v of this.#views.values()) {
      v.routeKeys.clear();
      this.#releaseImage(v);
    }
  }

  #releaseTargets(t: Targets | undefined): void {
    if (!t) return;
    for (const b of [t.accum, t.albedo, t.normals, t.ping, t.pong, t.guide, t.params, t.caustics, t.cping, t.cpong])
      this.#destroy(b);
    this.#destroy(t.dpong);
    for (const h of [...(t.history ?? []), ...(t.dhistory ?? [])]) this.#destroyTexture(h);
    t.ping = t.pong = t.guide = t.params = t.caustics = t.cping = t.cpong = t.history = undefined;
    t.dpong = t.dhistory = t.directGroups = undefined;
    t.denoiseGroups = undefined;
  }

  // Uploads the snapshot when it changed: voxel regions (kept for unchanged models), material tables, scene records and
  // lights, environment.
  #syncScene(gpu: Gpu): void {
    if (gpu.version === this.#version) return;
    const s = this.#snapshot,
      device = gpu.device,
      limit = Math.floor(device.limits.maxStorageBufferBindingSize / 4),
      storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      present = new Set(s.models);
    for (const [m, at] of gpu.regions)
      if (!present.has(m)) {
        gpu.runs.release(at, m.grid.length + m.payload.length);
        gpu.regions.delete(m);
      }
    const place = (m: PackedModel) => {
      const words = m.grid.length + m.payload.length,
        at = gpu.runs.alloc(words);
      if (at < 0) return false;
      gpu.regions.set(m, at);
      device.queue.writeBuffer(gpu.buffers.voxels, at * 4, modelWords(m, at));
      return true;
    };
    let fits = true;
    for (const m of s.models) if (!gpu.regions.has(m) && !(fits = place(m))) break;
    if (!fits) {
      // Repack every model into a buffer with room to spare (the snapshot was checked against the limit).
      const capacity = Math.min(limit, Math.max(s.voxelWords * 2, 1 << 16));
      this.#destroy(gpu.buffers.voxels);
      gpu.buffers.voxels = this.#buffer(gpu, capacity * 4, storage);
      gpu.capacity = capacity;
      gpu.runs = new Runs(4, capacity);
      gpu.regions.clear();
      // Once per packed copy: models that share one (the same contentKey) share its region, and the snapshot was
      // checked to fit each copy once.
      for (const m of s.models) if (!gpu.regions.has(m)) place(m);
      gpu.resources++;
    }
    const lights = lightLayout(s),
      scene = sceneLayout(
        s,
        s.models.map((m) => gpu.regions.get(m)!),
        lights,
      );
    const upload = (key: 'materials' | 'scene' | 'env', data: ArrayBufferView) => {
      if (gpu.buffers[key].size < data.byteLength) {
        this.#destroy(gpu.buffers[key]);
        // Room to grow, but never past what one storage binding may hold (the snapshot was checked against it).
        const size = Math.max(data.byteLength, Math.min(gpu.buffers[key].size * 2, limit * 4));
        gpu.buffers[key] = this.#buffer(gpu, size, storage);
        gpu.resources++;
      }
      if (data.byteLength) device.queue.writeBuffer(gpu.buffers[key], 0, data as Uint32Array<ArrayBuffer>);
    };
    scene.words = this.sceneStorage(scene.words);
    upload('scene', scene.words);
    const env = s.environment.map;
    if (env && env !== gpu.envSource) {
      upload('env', env.texels);
      gpu.envSource = env;
    }
    // Model tables (the TABLES kernels read every table there); without them table 0 is enough.
    if (s.materials.length > 256 * MATERIAL_FLOATS) upload('materials', s.materials);
    device.queue.writeBuffer(gpu.buffers.table0, 0, s.materials as Float32Array<ArrayBuffer>, 0, 256 * MATERIAL_FLOATS);
    gpu.layout = { scene, lights };
    gpu.version = this.#version;
  }

  // Accumulation targets of `width` x `height` (plus the denoiser's when `denoise`, with its caustic chain when
  // `caustic`: the scene has materials that focus light).
  #targets(
    gpu: Gpu,
    t: Targets | undefined,
    width: number,
    height: number,
    denoise: boolean,
    caustic: boolean,
    temporal = false,
  ): Targets {
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      bytes = width * height * 16;
    let out = t;
    if (!out || out.width !== width || out.height !== height) {
      this.#releaseTargets(out);
      out = {
        ...(out ?? {}),
        width,
        height,
        accum: this.#buffer(gpu, bytes, storage),
        albedo: this.#buffer(gpu, bytes, storage),
        normals: this.#buffer(gpu, bytes, storage),
      } as Targets;
      gpu.resources++;
    }
    if (out.ping && (!denoise || out.focusing !== caustic)) {
      for (const b of [out.ping, out.pong, out.guide, out.params, out.caustics, out.cping, out.cpong, out.dpong])
        this.#destroy(b);
      for (const h of [...(out.history ?? []), ...(out.dhistory ?? [])]) this.#destroyTexture(h);
      out.ping = out.pong = out.guide = out.params = out.caustics = out.cping = out.cpong = out.history = undefined;
      out.dpong = out.dhistory = out.directGroups = undefined;
      out.denoiseGroups = undefined;
      gpu.resources++;
    }
    if (denoise && !out.ping) {
      out.ping = this.#buffer(gpu, bytes, storage);
      out.pong = this.#buffer(gpu, bytes, storage);
      out.guide = this.#buffer(gpu, bytes, storage);
      // The viewport's denoiser history: two images of its size, in textures.
      if (temporal) out.history = [this.#texture(gpu, width, height), this.#texture(gpu, width, height)];
      // The direct part is filtered apart where its lane fits the binding (beside the caustic one, if there is one).
      const direct = bytes * (caustic ? 2 : 1) <= gpu.device.limits.maxStorageBufferBindingSize;
      out.focusing = caustic;
      out.direct = direct;
      out.lanes = caustic && direct ? 2 : 1;
      out.dflip = 0;
      if (caustic || direct) out.caustics = this.#buffer(gpu, bytes * out.lanes, storage);
      if (caustic) {
        out.cping = this.#buffer(gpu, bytes, storage);
        out.cpong = this.#buffer(gpu, bytes, storage);
      }
      if (direct) {
        if (!caustic) out.dpong = this.#buffer(gpu, bytes, storage);
        if (temporal) out.dhistory = [this.#texture(gpu, width, height), this.#texture(gpu, width, height)];
      }
      out.params = this.#buffer(gpu, PARAM_STRIDE * DENOISE_PASSES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
      const groups: (GPUBindGroup | undefined)[] = [],
        o = out,
        read = (b: GPUBuffer | undefined) => b ?? gpu.dummyRead,
        // History read and written: prepare reads the last restart's frame and writes this frame's; combine the reverse.
        [h1, h2] = o.history ?? gpu.dummyHistory,
        [d1, d2] = gpu.dummyHistory;
      // Pass k: 0 prepare (regular -> ping, caustic -> cping), 1..ATROUS the regular chain ending in pong, then the
      // caustic chain ending in cping, the direct part's prepare (-> ping, free by then) and its chain ending in dpong
      // (cpong where there is a caustic chain, free by then; its last level adds cping), last combine (pong + the
      // direct chain's end, or + cping without a direct chain, weighed against the raw mean, to ping; the viewport's
      // blended with its history there too).
      const dpong = o.dpong ?? o.cpong,
        [e1, e2] = o.dhistory ?? gpu.dummyHistory,
        group = (k: number, flip: number) => {
          const j = k - ATROUS,
            i = k - DIRECT_PREPARE,
            last = k === DENOISE_PASSES - 1,
            [src, dst] =
              k === 0
                ? [o.pong!, o.ping!]
                : k <= ATROUS
                  ? k % 2
                    ? [o.ping!, o.pong!]
                    : [o.pong!, o.ping!]
                  : j <= CAUSTIC_LEVELS
                    ? j % 2
                      ? [o.cping!, o.cpong!]
                      : [o.cpong!, o.cping!]
                    : i === 0
                      ? [o.pong!, o.ping!]
                      : !last
                        ? i % 2
                          ? [o.ping!, dpong!]
                          : [dpong!, o.ping!]
                        : [direct ? dpong! : read(o.cping), o.pong!],
            hin = i === 0 ? (flip ? e2 : e1) : o.history ? (k === 0 ? h1 : last ? h2 : d1) : d1,
            hout = i === 0 ? (flip ? e1 : e2) : o.history ? (k === 0 ? h2 : last ? h1 : d2) : d2;
          return gpu.device.createBindGroup({
            layout: gpu.denoiseLayout,
            entries: [
              { binding: 0, resource: { buffer: o.params!, offset: k * PARAM_STRIDE, size: PARAM_BYTES } },
              { binding: 1, resource: { buffer: o.accum } },
              { binding: 2, resource: { buffer: o.albedo } },
              { binding: 3, resource: { buffer: o.normals } },
              { binding: 4, resource: { buffer: src } },
              { binding: 5, resource: { buffer: dst } },
              { binding: 6, resource: { buffer: o.guide! } },
              { binding: 7, resource: { buffer: read(o.caustics) } },
              {
                binding: 8,
                resource: {
                  buffer:
                    k === 0
                      ? (o.cping ?? gpu.dummy)
                      : last
                        ? o.ping!
                        : i === DIRECT_LEVELS && o.cping
                          ? o.cping
                          : gpu.dummy,
                },
              },
              { binding: 9, resource: hin.createView() },
              { binding: 10, resource: hout.createView() },
            ],
          });
        };
      for (let k = 0; k < DENOISE_PASSES; k++) {
        const j = k - ATROUS,
          i = k - DIRECT_PREPARE;
        if ((!caustic && j > 0 && j <= CAUSTIC_LEVELS) || (!direct && i >= 0 && k < DENOISE_PASSES - 1))
          groups.push(undefined);
        else groups.push(group(k, 0));
      }
      if (o.dhistory) o.directGroups = [groups[DIRECT_PREPARE]!, group(DIRECT_PREPARE, 1)];
      out.denoiseGroups = groups;
      gpu.resources++;
    }
    return out;
  }

  // `band`: the bindings of one dispatch of a cut frame: its frame uniform `band.frame` bytes into `frame`, the image
  // buffers from byte `band.at` for `band.size` bytes (its rows).
  #traceGroup(
    gpu: Gpu,
    frame: GPUBuffer,
    t: Targets,
    buffers = gpu.buffers,
    band?: { frame: number; at: number; size: number },
  ): GPUBindGroup {
    const image = (buffer: GPUBuffer) => (band ? { buffer, offset: band.at, size: band.size } : { buffer }),
      // The split buffer holds `lanes` images, a pixel's side by side.
      lanes = t.lanes ?? 1,
      parts = (buffer: GPUBuffer) => (band ? { buffer, offset: band.at * lanes, size: band.size * lanes } : { buffer });
    const group = gpu.device.createBindGroup({
      layout: gpu.traceLayout,
      entries: [
        { binding: 0, resource: band ? { buffer: frame, offset: band.frame, size: FRAME_BYTES } : { buffer: frame } },
        { binding: 1, resource: { buffer: buffers.table0 } },
        { binding: 2, resource: { buffer: buffers.voxels } },
        { binding: 3, resource: { buffer: buffers.scene } },
        { binding: 4, resource: { buffer: buffers.materials } },
        { binding: 5, resource: { buffer: buffers.env } },
        { binding: 6, resource: image(t.accum) },
        { binding: 7, resource: image(t.albedo) },
        { binding: 8, resource: image(t.normals) },
        { binding: 9, resource: { buffer: gpu.tables } },
        { binding: 10, resource: t.caustics ? parts(t.caustics) : { buffer: gpu.dummy } },
      ],
    });
    gpu.inputs?.set(group, {
      frame: band ? { buffer: frame, offset: band.frame, size: FRAME_BYTES } : { buffer: frame },
      table0: buffers.table0,
      voxels: buffers.voxels,
      scene: buffers.scene,
      materials: buffers.materials,
      env: buffers.env,
      tables: gpu.tables,
      images: [
        image(t.accum),
        image(t.albedo),
        image(t.normals),
        t.caustics ? parts(t.caustics) : { buffer: gpu.dummy },
      ],
    });
    return group;
  }

  // Corner rays (near-plane points at `origins`, directions toward NDC depth 0.5 at `directions`) and the lens frame
  // (eye and target distance, forward, right, up at `lens`) of a camera, into frame floats `f`; false when singular.
  #pose(camera: Camera, f: Float32Array, origins: number, directions: number, lens: number): boolean {
    const inv = this.#inverse;
    if (!invertMatrix(camera.matrix, inv)) return false;
    // In float64: near-plane points are NDC depth 1 (reversed).
    const unproject = (x: number, y: number, z: number) => {
      const w = inv[3] * x + inv[7] * y + inv[11] * z + inv[15];
      return [0, 1, 2].map((r) => (inv[r] * x + inv[4 + r] * y + inv[8 + r] * z + inv[12 + r]) / w);
    };
    for (const [k, [x, y]] of [
      [-1, 1],
      [1, 1],
      [-1, -1],
      [1, -1],
    ].entries()) {
      const a = unproject(x, y, 1),
        b = unproject(x, y, 0.5);
      f.set([a[0], a[1], a[2], 0], origins + k * 4);
      f.set([b[0] - a[0], b[1] - a[1], b[2] - a[2], 0], directions + k * 4);
    }
    const p = camera.position,
      t = camera.target,
      forward = [t[0] - p[0], t[1] - p[1], t[2] - p[2]],
      distance = Math.hypot(forward[0], forward[1], forward[2]) || 1;
    for (let k = 0; k < 3; k++) forward[k] /= distance;
    const up = camera.up,
      right = [
        forward[1] * up[2] - forward[2] * up[1],
        forward[2] * up[0] - forward[0] * up[2],
        forward[0] * up[1] - forward[1] * up[0],
      ],
      rl = Math.hypot(right[0], right[1], right[2]) || 1;
    for (let k = 0; k < 3; k++) right[k] /= rl;
    const top = [
      right[1] * forward[2] - right[2] * forward[1],
      right[2] * forward[0] - right[0] * forward[2],
      right[0] * forward[1] - right[1] * forward[0],
    ];
    f.set([p[0], p[1], p[2], distance], lens);
    f.set([forward[0], forward[1], forward[2], 0], lens + 4);
    f.set([right[0], right[1], right[2], 0], lens + 8);
    f.set([top[0], top[1], top[2], 0], lens + 12);
    return true;
  }

  // Frame uniform for a camera, image and tile (layout.ts FRAME_BYTES; Frame in shaders.ts).
  #writeFrame(
    device: GPUDevice,
    target: GPUBuffer,
    camera: Camera,
    image: readonly [number, number, number, number],
    tile: readonly [number, number, number, number],
    seed: number,
    jitter: boolean,
    split: number,
    layout: { scene: SceneLayout; lights: LightLayout },
    s: SceneSnapshot,
    wavelength = 0,
    transparent = false,
    offset = 0,
    band: readonly [number, number] = [0, tile[0]],
  ): boolean {
    const o = this.#settings,
      f = new Float32Array(this.#frame),
      u = new Uint32Array(this.#frame);
    if (!this.#pose(camera, f, 0, 76, 16)) return false;
    this.#corners.set(f.subarray(0, 16), 0);
    this.#corners.set(f.subarray(76, 92), 16);
    f[19] = o.focusDistance ?? f[19];
    f[23] = o.aperture / 2;
    f[27] = o.lensBlades;
    f[31] = o.lensRotation;
    // Camera motion: the shutter-open pose's corner rays (92, 108) and lens frame (124), from a camera like the
    // engine's at that pose.
    let cameraMotion = false;
    const pc = o.previousCamera;
    if (pc && o.shutter > 0) {
      const prev = new Camera({
        fov: pc.fov ?? camera.fov,
        position: pc.position,
        target: pc.target,
        near: camera.near,
        far: camera.far,
      });
      prev.up = pc.up ?? camera.up;
      prev.project = camera.project;
      try {
        prev.update(image[0] / image[1], true);
        cameraMotion = this.#pose(prev, f, 92, 108, 124);
        f[127] = o.focusDistance ?? f[127];
      } catch {
        cameraMotion = false; // a view parallel to `up`: no camera motion
      }
    }
    u.set(image, 32);
    u.set(tile, 36);
    const e = s.environment,
      sunOn = e.sun[0] + e.sun[1] + e.sun[2] > 0,
      env = e.map;
    let flags = (jitter ? FLAG_JITTER : 0) | (split & 1 ? FLAG_SPLIT : 0) | (split & 2 ? FLAG_DIRECT : 0);
    if (sunOn) flags |= FLAG_SUN;
    if (e.ground) flags |= FLAG_GROUND;
    if (env) flags |= FLAG_ENV;
    if ((s.moving || cameraMotion || this.geometryMoving()) && o.shutter > 0) flags |= FLAG_MOTION;
    // Projection: mode (0 camera, 1 panorama, 2 fisheye), fisheye mapping (0 equidistant, 1 equisolid, 2
    // stereographic), distortion on, panorama fit (1: by height); fov and sin(fov / 4), or tan(fov / 4) for the
    // stereographic mapping; the Brown-Conrady coefficients.
    const fov = (o.fisheye.fov * Math.PI) / 180,
      dist = o.projection === 'camera' ? o.distortion : undefined;
    u.set(
      [
        o.projection === 'camera' ? 0 : o.projection === 'panorama' ? 1 : 2,
        o.fisheye.mapping === 'equisolid' ? 1 : o.fisheye.mapping === 'stereographic' ? 2 : 0,
        dist && (dist.k1 || dist.k2 || dist.p1 || dist.p2) ? 1 : 0,
        o.panoramaFit === 'height' ? 1 : 0,
      ],
      140,
    );
    f.set([fov, o.fisheye.mapping === 'stereographic' ? Math.tan(fov / 4) : Math.sin(fov / 4), 0, 0], 144);
    f.set(dist ? [dist.k1, dist.k2, dist.p1, dist.p2] : [0, 0, 0, 0], 148);
    if (cameraMotion) flags |= FLAG_CAMERA_MOTION;
    if (o.clamp < Infinity) flags |= FLAG_CLAMP;
    if (s.lightPower > 0) flags |= FLAG_AREA;
    if (s.clearGlass && o.transparentShadows) flags |= FLAG_CLEAR_GLASS;
    if (!o.transparentShadows) flags |= FLAG_OPAQUE_SHADOWS;
    if (!o.sunSpecular) flags |= FLAG_SUN_DIFFUSE;
    if (!o.sunInMedia) flags |= FLAG_NO_SUN_MEDIA;
    if (!e.sunVisible) flags |= FLAG_HIDE_SUN;
    if (!o.energyCompensation) flags |= FLAG_NO_COMPENSATION;
    u.set([o.maxBounces, seed >>> 0, flags, s.lightCount], 40);
    const caps = o.bounceLimits;
    // Specular and internal reflections in the second word, scatter and subsurface in the third (low and high 16 bits).
    u.set(
      caps
        ? [caps.diffuse, caps.specular + caps.internalReflections * 0x10000, caps.scatter + caps.subsurface * 0x10000]
        : [BOUNCE_FREE, BOUNCE_FREE * 0x10001, BOUNCE_FREE * 0x10001],
      152,
    );
    f[155] = e.groundFade;
    // Uniform fog: extinction, anisotropy, on; colour; the glow's hemisphere table.
    const fog = e.fog;
    f.set(fog ? [fog.density, fog.anisotropy, 1, 0] : [0, 0, 0, 0], 156);
    f.set(fog ? [fog.color[0], fog.color[1], fog.color[2], 0] : [0, 0, 0, 0], 160);
    f.set(fog ? fog.hemisphere : new Float32Array(16), 164);
    f.set([e.groundFadeStart, e.fadeModels ? 1 : 0, 0, 0], 180);
    // Background, edge bands, grid lines (MagicaVoxel's display settings).
    // A transparent render's camera rays that leave the scene add nothing (alpha comes from the coverage kernel).
    const bg = transparent ? [0, 0, 0] : e.background,
      ed = o.edges,
      gr = o.grid;
    f.set(bg ? [bg[0], bg[1], bg[2], 1] : [0, 0, 0, 0], 184);
    f.set(ed ? [ed.color[0], ed.color[1], ed.color[2], ed.width] : [0, 0, 0, 0], 188);
    f.set(gr ? [gr.color[0], gr.color[1], gr.color[2], gr.spacing] : [0, 0, 0, 1], 192);
    f.set(gr ? [gr.width, gr.onVoxels ? 2 : 1, 0, 0] : [0, 0, 0, 0], 196);
    u.set([band[0], band[1], 0, 0], 200);
    const sl = layout.scene,
      ll = layout.lights;
    u.set([sl.modelBase, sl.instanceBase, sl.nodeBase, s.instances.length ? sl.nodeCount : 0], 44);
    u.set([s.emissiveInstances.length, ll.emissiveBase, ll.areaBase, 0], 48);
    f[51] = wavelength; // fixed wavelength of dispersive glass, 0 to sample the spectrum
    u.set([env?.width ?? 0, env?.height ?? 0, ll.marginalBase, ll.conditionalBase], 52);
    f.set([e.sky[0], e.sky[1], e.sky[2], env?.intensity ?? 0], 56);
    const half = e.sunAngularSize / 2,
      solid = half > 0 ? 2 * Math.PI * (1 - Math.cos(half)) : 0,
      scale = half > 0 ? 1 / (Math.PI * Math.sin(half) ** 2) : 1;
    f.set([e.sunDirection[0], e.sunDirection[1], e.sunDirection[2], half > 0 ? Math.cos(half) : 1], 60);
    f.set([e.sun[0] * scale, e.sun[1] * scale, e.sun[2] * scale, solid], 64);
    f.set([e.ground?.[0] ?? 0, e.ground?.[1] ?? 0, e.ground?.[2] ?? 0, e.groundHeight], 68);
    f.set([env?.integral ?? 0, env?.rotation ?? 0, o.shutter, o.clamp < Infinity ? o.clamp : 0], 72);
    device.queue.writeBuffer(target, offset, this.#frame);
    return true;
  }

  // Denoiser levels: tile size, a-trous step, last-level flag; edge-stopping strengths; where the tile lies in the
  // image and the camera's corner rays (view `v`'s last trace, or the last #writeFrame's) to place first hits in the
  // world, and the view's history.
  #denoiseParams(
    device: GPUDevice,
    t: Targets,
    samples: number,
    tile: readonly [number, number, number, number],
    history = 0,
    v?: ViewState,
  ): boolean {
    const data = new ArrayBuffer(PARAM_STRIDE * DENOISE_PASSES),
      u = new Uint32Array(data),
      f = new Float32Array(data);
    for (let k = 0; k < DENOISE_PASSES; k++) {
      const at = (k * PARAM_STRIDE) / 4,
        j = k - ATROUS,
        i = k - DIRECT_PREPARE,
        ends = k === 0 || i === 0 || k === DENOISE_PASSES - 1,
        caustic = j > 0 && j <= CAUSTIC_LEVELS,
        level = caustic ? j : i > 0 ? i : k,
        last = k === ATROUS || j === CAUSTIC_LEVELS || i === DIRECT_LEVELS;
      // Flags: 1 last level, 2 a caustic chain (prepare splits it off, combine adds it), 4 no plane test (rays not the
      // camera's corner-ray interpolation), 32 a level of the caustic chain, 128 a direct chain (prepare splits the
      // direct part off too), 256 the direct part's prepare, 512 the direct chain's last level adds the caustic chain's.
      const flat = this.#settings.projection !== 'camera' || this.#settings.distortion !== undefined;
      // 8 and up: the viewport's history (prepare and combine), never with flat rays.
      const keep = flat ? 0 : history;
      u.set(
        [
          t.width,
          t.height,
          ends ? 0 : 1 << (level - 1),
          (last ? 1 : 0) |
            (t.cping && ends ? 2 : 0) |
            (flat ? 4 : 0) |
            (caustic ? 32 : 0) |
            (ends ? keep : 0) |
            (t.direct && ends ? 128 : 0) |
            (i === 0 ? 256 : 0) |
            (i === DIRECT_LEVELS && t.cping ? 512 : 0),
        ],
        at,
      );
      // Edge stops: luminance difference over LUMINANCE_SIGMA (CAUSTIC_SIGMA) standard deviations of the difference
      // (widened at low sample counts in the shader), normal cosine^128, plane distance over a footprint.
      f.set([caustic ? CAUSTIC_SIGMA : LUMINANCE_SIGMA, 128, 1, 1 / samples], at + 4);
      u.set(tile, at + 8);
      f.set(v?.corners ?? this.#corners, at + 12);
      // The view's previous frame: view-projection and corner rays (prepare reprojects into them).
      if (v) {
        f.set(v.history.matrix, at + 44);
        f.set(v.history.corners, at + 60);
      }
    }
    device.queue.writeBuffer(t.params!, 0, data);
    return history !== 0 && this.#settings.projection === 'camera' && this.#settings.distortion === undefined;
  }

  // `keep`: this frame's estimates become the history the next frames read (a restart, or there was none).
  #encodeDenoise(gpu: Gpu, encoder: GPUCommandEncoder, t: Targets, keep = false): void {
    const p = gpu.denoise!,
      pass = encoder.beginComputePass(),
      x = Math.ceil(t.width / 8),
      y = Math.ceil(t.height / 8);
    for (let k = 0; k < DENOISE_PASSES; k++) {
      const group = k === DIRECT_PREPARE && t.directGroups ? t.directGroups[t.dflip ?? 0] : t.denoiseGroups![k];
      if (!group) continue;
      pass.setPipeline(k === 0 || k === DIRECT_PREPARE ? p.prepare : k === DENOISE_PASSES - 1 ? p.combine : p.atrous);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(x, y);
    }
    pass.end();
    // The direct part's prepare wrote its estimate beside the one it read: on such a frame that is the one to read.
    if (keep && t.directGroups) t.dflip = 1 - (t.dflip ?? 0);
  }

  // The display pipeline for this target (format, samples, depth), compiled asynchronously: undefined until ready.
  #display(gpu: Gpu, c: Context): GPURenderPipeline | undefined {
    const samples = c.descriptor.multisample?.count ?? 1,
      depth = c.descriptor.depthStencil?.format ?? 'depth32float',
      key = `${c.format}|${samples}|${depth}`;
    let entry = gpu.display.get(key);
    if (!entry) {
      const device = gpu.device,
        module = device.createShaderModule({ code: DISPLAY }),
        pending: { pipeline?: GPURenderPipeline } = {};
      gpu.display.set(key, (entry = pending));
      device
        .createRenderPipelineAsync({
          layout: device.createPipelineLayout({ bindGroupLayouts: [gpu.displayLayout] }),
          vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fs', targets: [{ format: c.format }] },
          primitive: { topology: 'triangle-list' },
          depthStencil: { format: depth, depthWriteEnabled: true, depthCompare: 'always' },
          multisample: { count: samples },
        })
        .then(
          (pipeline) => {
            pending.pipeline = pipeline;
          },
          (error) => this.#engine?.onError(error),
        );
    }
    return entry.pipeline;
  }

  // samplesPerFrame 'auto': the display interval is the fastest recent frame; the count grows by a quarter after four
  // frames in a row keep that pace (a frame's cost shows in the frame time a few frames late). A frame that misses it
  // (over 1.6 intervals) caps the count for 120 frames at 80% of what fits an interval at that frame's cost per sample,
  // so the viewport misses about one frame every two seconds while probing.
  #pace(ms: number): void {
    this.#interval = this.#interval > 0 ? Math.min(this.#interval * 1.01, ms) : ms;
    const pace = Math.min(50, Math.max(4, this.#interval));
    if (ms > pace * 1.6) {
      this.#cap = Math.max(1, Math.min(Math.floor(this.#auto * 0.8), Math.floor((this.#auto * 0.8 * pace) / ms)));
      this.#auto = this.#cap;
      this.#hold = 120;
      this.#streak = 0;
      return;
    }
    if (this.#hold > 0 && --this.#hold === 0) this.#cap = 64;
    this.#streak = ms <= pace * 1.2 ? this.#streak + 1 : 0;
    if (this.#streak >= 4) {
      this.#auto = Math.min(this.#cap, Math.ceil(this.#auto * 1.25));
      this.#streak = 0;
    }
  }

  // View `v`'s accumulation key: scene, settings, size and every camera value a ray depends on. 0: unchanged; 1: only
  // the camera changed; 2: the scene, the settings or the size did.
  #moved(v: ViewState, c: Context, width: number, height: number): 0 | 1 | 2 {
    const k = v.key,
      cam = c.camera,
      values = [this.#version, width, height, ...cam.matrix, ...cam.position, ...cam.target, ...cam.up];
    let changed: 0 | 1 | 2 = 0;
    for (let i = 0; i < values.length; i++)
      if (!Object.is(k[i], values[i])) {
        k[i] = values[i];
        if (i < 3) changed = 2;
        else if (!changed) changed = 1;
      }
    return changed;
  }

  // A pipeline of the trace module; `tables` reads model material tables from storage (TABLES).
  #traceKernel(gpu: Gpu, entryPoint: string, tables: boolean): Promise<GPUComputePipeline> {
    return gpu.device.createComputePipelineAsync({
      label: `voxel-pathtracer ${entryPoint}`,
      layout: gpu.device.createPipelineLayout({ bindGroupLayouts: [gpu.traceLayout] }),
      compute: { module: gpu.traceModule!, entryPoint, ...(tables ? { constants: { TABLES: 1 } } : {}) },
    });
  }

  // `trace` itself: on the WebGL2 layer the route's stand-in.
  #trace(gpu: Gpu, tables: boolean): Promise<TraceKernel> {
    return gpu.route ? gpu.route.then((route) => route.kernel(tables)) : this.#traceKernel(gpu, 'trace', tables);
  }

  // The trace kernel for a scene with model material tables (TABLES), compiled the first time it is needed.
  #tableKernel(gpu: Gpu): Promise<TraceKernel> {
    gpu.tableKernelPending ??= this.#trace(gpu, true).then(
      (trace) => {
        if (this.#gpu === gpu) gpu.tableKernel = trace;
        return trace;
      },
      (error) => this.#compileFailed(gpu, error),
    );
    return gpu.tableKernelPending;
  }

  // A kernel of the trace module a render needs beside `trace` (`ids` for AOVs, `coverage` for transparency),
  // compiled the first time one does.
  #extraKernel(gpu: Gpu, name: 'ids' | 'coverage', tables: boolean): Promise<GPUComputePipeline> {
    const key = tables ? (`${name}Tables` as const) : name;
    return (gpu[key] ??= this.#traceKernel(gpu, name, tables).catch((error: unknown) =>
      this.#compileFailed(gpu, error),
    ));
  }

  // The denoiser's kernels, compiled the first time they are needed. The caller handles a failure.
  #denoiser(gpu: Gpu): Promise<DenoisePipelines> {
    if (gpu.denoisePending) return gpu.denoisePending;
    const device = gpu.device,
      module = device.createShaderModule({ code: DENOISE }),
      layout = device.createPipelineLayout({ bindGroupLayouts: [gpu.denoiseLayout] }),
      compile = (entryPoint: string) =>
        device.createComputePipelineAsync({
          label: `voxel-pathtracer ${entryPoint}`,
          layout,
          compute: { module, entryPoint },
        });
    return (gpu.denoisePending = Promise.all([compile('prepare'), compile('atrous'), compile('combine')]).then(
      ([prepare, atrous, combine]) => (gpu.denoise = { prepare, atrous, combine }),
    ));
  }

  // A kernel compiled after `ready` failed: the tracer has failed, as when one of the first ones does.
  #compileFailed(gpu: Gpu, error: unknown): never {
    if (this.#gpu === gpu && !this.#disposed && this.#error !== error) {
      this.#status = 'failed';
      this.#error = error;
      this.#engine?.onError(error);
    }
    throw error;
  }
  #tablesNeeded(): boolean {
    return this.#snapshot.materials.length > 256 * MATERIAL_FLOATS;
  }

  // One frame's trace (or preview) work, samples `s0` to `s0 + count - 1` over the viewport image, as dispatches of at
  // most DISPATCH_PATHS paths (dispatch.ts): a frame that fits one is traced as before; a larger one in row bands (and
  // runs of samples), each with its own frame uniform and bindings into the image buffers at its rows. False when the
  // camera is singular.
  #traceViewport(
    gpu: Gpu,
    v: ViewState,
    view: View,
    c: Context,
    pipeline: TraceKernel,
    width: number,
    height: number,
    s0: number,
    count: number,
    seed: number,
    split: number,
  ): boolean {
    const device = gpu.device,
      // Bands of whole workgroups (8 rows) whose offsets meet the storage alignment.
      step = Math.max(8, bandRowStep(width, device.limits.minStorageBufferOffsetAlignment ?? 256)),
      bounces = this.#settings.maxBounces,
      // Native dispatches may also split a band's columns (the WebGL2 route windows its own parts by rows).
      chunks = planTrace(
        width,
        height,
        s0,
        count,
        step,
        pathBudget(bounces),
        pathBudget(bounces, bandWork(gpu)),
        'sums' in pipeline ? 0 : 8,
      ),
      write = (target: GPUBuffer, offset: number, k: TraceChunk) =>
        this.#writeFrame(
          device,
          target,
          c.camera,
          [width, height, 0, k.y0],
          [width, k.rows, k.s0, k.count],
          seed,
          true,
          split,
          gpu.layout!,
          this.#snapshot,
          0,
          false,
          offset,
          [k.x0, k.cols],
        );
    let groups = [view.traceGroup!];
    if (chunks.length === 1) {
      if (!write(view.frame, 0, chunks[0])) return false;
    } else {
      const align = device.limits.minUniformBufferOffsetAlignment ?? 256,
        stride = Math.ceil(FRAME_BYTES / align) * align,
        key = `${view.traceKey}|${width}x${height}|${chunks.map((k) => `${k.y0}+${k.rows}:${k.x0}+${k.cols}`).join(',')}`;
      if (view.bands?.key !== key) {
        this.#destroy(view.bands?.frames);
        const frames = this.#buffer(gpu, stride * chunks.length, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
        view.bands = {
          key,
          frames,
          groups: chunks.map((k, i) =>
            this.#traceGroup(gpu, frames, view, gpu.buffers, {
              frame: i * stride,
              at: k.y0 * width * 16,
              size: k.rows * width * 16,
            }),
          ),
        };
      }
      for (const [i, k] of chunks.entries()) if (!write(view.bands.frames, i * stride, k)) return false;
      groups = view.bands.groups;
    }
    if ('sums' in pipeline) {
      // The image on screen keeps its camera until this batch lands (#execute).
      this.#routeViewport(gpu, v, pipeline, groups, chunks, width, s0, count, c.camera.matrix);
      return true;
    }
    v.corners.set(this.#corners);
    v.matrix.set(c.camera.matrix);
    // Each band goes to the GPU in a submission of its own, ahead of the frame's commands (which read the image): a
    // watchdog that preempts only between submissions sees at most one band's work at a time (dispatch.ts).
    const t0 = performance.now(),
      limit = loopLimit(this.#settings.maxBounces);
    let work = 0;
    for (const [i, k] of chunks.entries()) {
      const e = device.createCommandEncoder({ label: 'voxel-pathtracer viewport band' }),
        pass = e.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, groups[i]);
      pass.dispatchWorkgroups(Math.ceil(k.cols / 8), Math.ceil(k.rows / 8));
      pass.end();
      device.queue.submit([e.finish()]);
      work += k.cols * k.rows * k.count * limit;
    }
    if (!gpu.pacing) {
      gpu.pacing = true;
      device.queue.onSubmittedWorkDone().then(
        () => {
          gpu.pacing = false;
          gpu.pacer.observe(work, performance.now() - t0);
        },
        () => {},
      );
    }
    return true;
  }

  // View `v`'s samples on the WebGL2 route: its dispatches run one after another on their own (each part reads its
  // census back between windows, so the frame cannot wait for them); nothing else is traced in the view, and its frame
  // uniforms are not rewritten, until a later draw of it adds the finished sums and starts the next (#execute). Its
  // sums are kept under the view's own keys, so another view's trace queued meanwhile cannot overwrite them. A restart
  // of the view for anything but its camera (scene, options, size, dispose, a lost device, the view released) stops it
  // at its next window and its sums are dropped; so does a camera move when it adds to an image (#routeFits). A trace
  // that starts an image runs on through camera moves and is shown when it lands (KB-VPT-ROUTE-MOVING).
  #routeViewport(
    gpu: Gpu,
    v: ViewState,
    kernel: RouteKernel,
    groups: GPUBindGroup[],
    chunks: TraceChunk[],
    width: number,
    s0: number,
    count: number,
    matrix: ArrayLike<number>,
  ): void {
    const route = gpu.routeReady as TraceRoute,
      inputs = gpu.inputs as WeakMap<GPUBindGroup, TraceInputs>,
      job = {
        epoch: v.epoch,
        cut: v.cut,
        s0,
        count,
        matrix: Float64Array.from(matrix),
        corners: this.#corners.slice(0),
        width,
        adds: chunks.map((k, i) => ({ inputs: inputs.get(groups[i])!, rows: k.rows, key: `${v.serial}:${i}` })),
        landed: false,
      },
      stale = () => this.#disposed || gpu.lost || this.#gpu !== gpu || v.released || !this.#routeFits(v, job),
      check = () => {
        if (stale()) throw new DOMException('The viewport image restarted', 'AbortError');
      },
      // The frame uniform as written for every chunk (they differ in their rows only): the light kinds it switches off.
      frame = this.#frame.slice(0);
    v.routeJob = job;
    for (const a of job.adds) v.routeKeys.add(a.key);
    (async () => {
      for (const [i, k] of chunks.entries())
        await route.run(
          kernel,
          job.adds[i].inputs,
          width,
          k.rows,
          k.count,
          this.#settings.maxBounces,
          check,
          job.adds[i].key,
          false,
          frame,
        );
    })().then(
      () => {
        job.landed = true;
      },
      (error) => {
        if (v.routeJob === job) v.routeJob = undefined;
        // Stopped by a restart: the next frame traces the new image. Anything else is reported.
        if (!stale()) this.#engine?.onError(error);
      },
    );
  }

  #execute(c: Context): void {
    const v = this.#viewOf(c);
    v.shown = false;
    const gpu = this.#state(c.device);
    if ((!gpu.pipelines && !gpu.preview) || gpu.lost) return;
    // A scene with model material tables waits for its kernels (the raster frame shows meanwhile).
    if (this.#tablesNeeded() && !gpu.tableKernel) {
      if (gpu.pipelines) this.#tableKernel(gpu).catch(() => {});
      return;
    }
    this.#syncScene(gpu);
    // The view's rectangle in the target (the whole target without a view): its camera's aspect is the rectangle's,
    // so the image is traced at the rectangle's size and drawn into it.
    const rect = viewRect(c) ?? [0, 0, c.width, c.height],
      o = this.#settings,
      // Every storage buffer holds one image (16 bytes per pixel); the denoiser's history is in textures.
      size = traceViewportSize(
        Math.max(1, Math.round(rect[2])),
        Math.max(1, Math.round(rect[3])),
        gpu.device.limits,
        o,
      ),
      { width, height } = size;
    v.requested = [size.requestedWidth, size.requestedHeight];
    v.limitedBy = size.limitedBy;
    const pipeline = this.#display(gpu, c);
    if (!pipeline) return;
    const device = gpu.device;
    let view = v.image;
    if (!view) {
      const frame = this.#buffer(gpu, FRAME_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
        uniform = this.#buffer(gpu, VIEW_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
      view = v.image = {
        ...this.#targets(gpu, undefined, width, height, o.denoise !== false, this.#snapshot.focusing, true),
        frame,
        uniform,
        denoisedAt: -1,
      };
    } else
      Object.assign(view, this.#targets(gpu, view, width, height, o.denoise !== false, this.#snapshot.focusing, true));
    const moved = this.#moved(v, c, width, height);
    if (moved || (gpu.pipelines && v.previewing)) {
      // On the WebGL2 route a batch lands in a later frame: when only the camera moved, the image on screen is held
      // until one for a later camera lands (and that batch, not this frame, marks the denoiser's restart).
      const hold = moved === 1 && gpu.routeReady !== undefined && gpu.pipelines !== undefined && !v.previewing;
      this.#restartView(v, false, hold);
      if (!hold) v.restarted = true;
    }
    // A new image (camera, scene, sampling options, reset, enable): the denoised one is stale even when the new
    // accumulation reaches the same sample count in one frame. A held image keeps its denoised one.
    if (!v.samples && !v.held) view.denoisedAt = -1;
    v.previewing = !gpu.pipelines;
    v.width = width;
    v.height = height;
    const key = `${gpu.resources}`;
    if (view.traceKey !== key) {
      view.traceGroup = this.#traceGroup(gpu, view.frame, view);
      const group = (color: GPUBuffer) =>
        device.createBindGroup({
          layout: gpu.displayLayout,
          entries: [
            { binding: 0, resource: { buffer: view!.uniform } },
            { binding: 1, resource: { buffer: color } },
            { binding: 2, resource: { buffer: view!.albedo } },
          ],
        });
      view.displayRaw = group(view.accum);
      view.displayDenoised = view.ping ? group(view.ping) : undefined;
      view.displayResolved = view.ping ? group(view.ping) : undefined;
      view.traceKey = key;
      view.denoisedAt = -1;
    }
    // A WebGL2 route trace that has landed (#routeViewport) is added and counted first, so the image and its count change
    // together. It traced the image as it was, so after a restart for anything but the camera it is dropped (#routeFits).
    // Its add goes to the GPU in a submission of its own, ahead of this frame's frame-uniform writes: the add reads the
    // frame uniform the trace was given, and the same frame then starts the next trace (KB-L6b-ti: waiting a frame more
    // for that cost one frame in three or four). A batch that started an image replaces the one on screen: when the
    // camera moved while it ran, it is held as the image of the camera it was traced with, and the denoiser reprojects
    // its history into that camera (KB-VPT-ROUTE-MOVING).
    const landed = v.routeJob?.landed ? v.routeJob : undefined;
    if (landed) {
      v.routeJob = undefined;
      if (this.#routeFits(v, landed)) {
        const e = device.createCommandEncoder({ label: 'voxel-pathtracer route add' });
        for (const a of landed.adds) (gpu.routeReady as TraceRoute).add(e, a.inputs, landed.width, a.rows, a.key);
        device.queue.submit([e.finish()]);
        const samples = landed.s0 + landed.count;
        if (landed.epoch === v.epoch) {
          v.samples = samples;
          v.held = 0;
        } else v.held = samples;
        v.matrix.set(landed.matrix);
        v.corners.set(landed.corners);
        if (!landed.s0) {
          v.restarted = true;
          view.denoisedAt = -1;
        }
      }
    }
    if (v.previewing) {
      // Until the full tracer is compiled: one preview sample per frame, written over the image.
      if (!this.#traceViewport(gpu, v, view, c, gpu.preview!, width, height, 0, 1, o.seed, 0)) return;
      v.samples = 1;
    } else if (v.routeJob) {
      // The view's WebGL2 route trace is still running (#routeViewport): nothing new this frame.
    } else if (!this.#capturing && v.samples < o.maxSamples) {
      const pipeline = this.#tablesNeeded() ? gpu.tableKernel! : gpu.pipelines!.trace,
        count = Math.min(o.samplesPerFrame === 'auto' ? this.#auto : o.samplesPerFrame, o.maxSamples - v.samples);
      if (
        !this.#traceViewport(
          gpu,
          v,
          view,
          c,
          pipeline,
          width,
          height,
          v.samples,
          count,
          // With the denoiser's history every camera draws its own sample sequence (the history averages frames, which
          // must not repeat one sequence); a camera's sequence stays the same, so equal inputs still give equal images.
          o.denoise !== false ? (o.seed ^ cameraHash(c.camera.matrix)) >>> 0 : o.seed,
          partsOf(view),
        )
      )
        return;
      // On the WebGL2 route the samples count once they land (above).
      if (!('sums' in pipeline)) v.samples += count;
      const now = performance.now();
      if (v.lastTrace) {
        v.frameMs = now - v.lastTrace;
        // Paced once per engine frame, however many views it draws: each view's interval is the frame's.
        if (o.samplesPerFrame === 'auto' && (this.#tick === 0 || this.#pacedAt !== this.#tick)) {
          this.#pacedAt = this.#tick;
          this.#pace(v.frameMs);
        }
      }
      v.lastTrace = now;
    } else v.lastTrace = 0;
    // The image on screen: the view's camera's, or on the WebGL2 route the one held from an earlier camera.
    const shown = v.samples || v.held;
    if (!shown) return;
    // `denoise` turned on after the tracer compiled without the denoiser: the image shows undenoised until it is there.
    v.raw = o.denoise !== false && !gpu.denoise;
    if (v.raw && gpu.pipelines && !gpu.denoiseAwaited) {
      gpu.denoiseAwaited = true;
      this.#denoiser(gpu)
        .catch((error: unknown) => this.#compileFailed(gpu, error))
        .catch(() => {});
    }
    const denoised = !v.previewing && !v.raw && o.denoise !== false && view.denoiseGroups !== undefined;
    // 'auto': every frame while the image is sparse, then as the samples grow by a quarter, and at convergence.
    const due =
      o.denoise === true ||
      view.denoisedAt <= 0 ||
      shown < 32 ||
      shown >= view.denoisedAt * 1.25 ||
      shown >= o.maxSamples;
    if (denoised && view.denoisedAt !== shown && due) {
      // History: kept by the view (8); used (16) when only the camera changed since it was written; 64 the
      // accumulation restarted (the camera moved).
      const h = v.history,
        reuse = h.valid && h.version === this.#version && h.width === width && h.height === height,
        was = v.restarted;
      view.resolved = this.#denoiseParams(
        device,
        view,
        shown,
        [0, 0, width, height],
        8 | (reuse ? 16 : 0) | (v.restarted ? 64 : 0),
        v,
      );
      h.matrix.set(v.matrix);
      h.corners.set(v.corners);
      h.version = this.#version;
      h.width = width;
      h.height = height;
      h.valid = true;
      v.restarted = false;
      this.#encodeDenoise(gpu, c.encoder, view, was || !reuse);
      view.denoisedAt = shown;
    }
    // The camera the image was traced with (its first-hit depth is that camera's).
    const u = this.#view,
      inverse = this.#inverse;
    if (!invertMatrix(v.matrix, inverse)) return;
    u.set(v.matrix, 0);
    u.set(inverse, 16);
    u.set([width, height, rect[2], rect[3]], 32);
    const mode =
      (linearHdr(c.format) ? 1 : 0) |
      (o.toneMapping === 'linear' ? 2 : 0) |
      (o.toneMapping === 'aces-narkowicz' ? 4 : 0) |
      (o.toneMapping === 'agx' ? 8 : 0);
    // First-hit depth only where pixels are the camera's own perspective rays (far otherwise).
    const depth = o.projection === 'camera' && !o.distortion ? 1 / shown : 0;
    u.set([denoised ? 1 : 1 / shown, 2 ** o.exposure, mode, depth], 36);
    u.set([o.gamma ?? 0, o.vignette, rect[0], rect[1]], 40);
    device.queue.writeBuffer(view.uniform, 0, u);
    const pass = c.encoder.beginRenderPass({
      colorAttachments: [{ view: c.color, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: c.depth, depthLoadOp: 'load', depthStoreOp: 'store', stencilReadOnly: true },
    });
    applyView(pass, c);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, denoised ? (view.resolved ? view.displayResolved! : view.displayDenoised!) : view.displayRaw!);
    pass.draw(3);
    pass.end();
    v.shown = true;
  }

  #enqueue<T>(run: () => Promise<T>): Promise<T> {
    this.#pending++;
    const job = this.#job.then(
      () => run(),
      () => run(),
    );
    this.#job = job.then(
      () => {
        this.#pending--;
      },
      () => {
        this.#pending--;
      },
    );
    return job;
  }

  #renderOptions(
    options: VoxelTraceRenderOptions | VoxelTraceCaptureOptions,
    maxPixels: number,
  ): {
    width: number;
    height: number;
    samples: number;
    denoise: boolean;
    jitter: boolean;
    seed: number;
    wavelength: number;
    transparent: boolean;
    signal?: AbortSignal;
  } {
    this.#alive();
    if (!options || typeof options !== 'object')
      throw new TypeError('VoxelPathTracer render options must be {width, height, samples}');
    const width = whole(options.width, 'width', 1, 16384, 'pass the image width in pixels'),
      height = whole(options.height, 'height', 1, 16384, 'pass the image height in pixels'),
      samples = whole(options.samples, 'samples', 1, 1 << 20, 'pass samples per pixel, 1 or more');
    if (width * height > maxPixels)
      throw new RangeError(`VoxelPathTracer ${width}x${height} is over ${maxPixels} pixels; render a smaller image`);
    const r = options as VoxelTraceRenderOptions,
      denoise = r.denoise === undefined ? this.#settings.denoise !== false : flag(r.denoise, 'denoise'),
      jitter = r.jitter === undefined ? true : flag(r.jitter, 'jitter'),
      seed = r.seed === undefined ? this.#settings.seed : whole(r.seed, 'seed', 0, 0xffffffff, 'pass an integer seed'),
      transparent = r.transparent === undefined ? false : flag(r.transparent, 'transparent'),
      wavelength =
        r.wavelength === undefined
          ? 0
          : checkNumber(r.wavelength, 'wavelength', LAMBDA_MIN, LAMBDA_MAX, 'pass nanometres, 380 to 780');
    if (r.signal !== undefined && !(r.signal instanceof AbortSignal))
      throw new TypeError('VoxelPathTracer signal must be an AbortSignal');
    aborted(r.signal);
    return { width, height, samples, denoise, jitter, seed, wavelength, transparent, signal: r.signal };
  }

  // Renders tiles band by band and hands each band (rows y0..y0+rows) to `consume`.
  async #render(
    o: {
      width: number;
      height: number;
      samples: number;
      denoise: boolean;
      jitter: boolean;
      seed: number;
      wavelength: number;
      transparent: boolean;
      signal?: AbortSignal;
    },
    aovs: boolean,
    consume: (
      y0: number,
      rows: number,
      band: {
        color: Float32Array;
        albedo?: Float32Array;
        normal?: Float32Array;
        depth?: Float32Array;
        ids?: Float32Array;
        alpha?: Float32Array;
      },
    ) => Promise<void>,
  ): Promise<void> {
    this.#alive();
    if (this.#status === 'compiling') await this.#ready;
    this.#alive();
    const gpu = this.#gpu;
    if (!gpu?.pipelines)
      throw new MargoError('state', 'VoxelPathTracer is not attached to a WebGPU engine; attach it first');
    const device = gpu.device,
      engineCamera = this.#engine!.camera,
      camera = new Camera({
        fov: engineCamera.fov,
        position: engineCamera.position,
        target: engineCamera.target,
        near: engineCamera.near,
        far: engineCamera.far,
      });
    camera.up = engineCamera.up;
    camera.project = engineCamera.project;
    camera.update(o.width / o.height, true);
    const tables = this.#tablesNeeded(),
      baseKernel = gpu.pipelines.trace;
    this.#syncScene(gpu);
    const snapshot = this.#snapshot,
      layout = gpu.layout!,
      storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      created: GPUBuffer[] = [],
      make = (size: number, usage: number) => {
        const b = this.#buffer(gpu, size, usage);
        created.push(b);
        return b;
      };
    let targets: Targets | undefined;
    this.#capturing++;
    try {
      // Private copies of the scene buffers: setScene during the render cannot change what it traces.
      const copies = {} as SceneBuffers,
        encoder = device.createCommandEncoder();
      for (const key of ['table0', 'materials', 'voxels', 'scene', 'env'] as const) {
        const source = gpu.buffers[key];
        copies[key] = make(source.size, key === 'table0' ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST : storage);
        encoder.copyBufferToBuffer(source, 0, copies[key], 0, source.size);
      }
      device.queue.submit([encoder.finish()]);
      const multi = o.width > TILE || o.height > TILE,
        apron = o.denoise && multi ? APRON : 0,
        tw = Math.min(o.width, TILE) + 2 * apron,
        th = Math.min(o.height, TILE) + 2 * apron,
        frame = make(FRAME_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
        bytes = tw * th * 16,
        // Colour; with AOVs albedo and normals; with a transparent denoised render the accumulation (alpha in w).
        staging = [0, ...(aovs ? [1, 2] : []), ...(o.transparent && o.denoise ? [3] : [])].map(() =>
          make(bytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST),
        ),
        // The kernels this render runs that may not be compiled yet, side by side. The scene is copied above, so a
        // setScene while they compile does not change what the render traces.
        [trace, ids, coverage] = await Promise.all([
          tables ? this.#tableKernel(gpu) : baseKernel,
          aovs ? this.#extraKernel(gpu, 'ids', tables) : undefined,
          o.transparent ? this.#extraKernel(gpu, 'coverage', tables) : undefined,
          o.denoise ? this.#denoiser(gpu).catch((error: unknown) => this.#compileFailed(gpu, error)) : undefined,
        ]);
      let group: GPUBindGroup | undefined,
        submitted = 0,
        pending = 0,
        since = performance.now();
      // Bind groups of a tile's row bands, by rows; rebuilt with the tile's targets.
      const bands = new Map<string, GPUBindGroup>();
      const check = () => {
        aborted(o.signal);
        this.#alive();
        if (gpu.lost || this.#gpu !== gpu)
          throw new MargoError(
            'failed',
            `VoxelPathTracer lost its GPU device during the render${gpu.lostWhy ? ` (${gpu.lostWhy})` : ''}; render again`,
          );
      };
      check();
      for (let y0 = 0; y0 < o.height; y0 += TILE) {
        const rows = Math.min(TILE, o.height - y0),
          band = {
            color: new Float32Array(o.width * rows * 3),
            albedo: aovs ? new Float32Array(o.width * rows * 3) : undefined,
            normal: aovs ? new Float32Array(o.width * rows * 3) : undefined,
            depth: aovs ? new Float32Array(o.width * rows) : undefined,
            ids: aovs ? new Float32Array(o.width * rows) : undefined,
            alpha: o.transparent ? new Float32Array(o.width * rows) : undefined,
          };
        for (let x0 = 0; x0 < o.width; x0 += TILE) {
          const cols = Math.min(TILE, o.width - x0),
            rx0 = Math.max(0, x0 - apron),
            ry0 = Math.max(0, y0 - apron),
            rx1 = Math.min(o.width, x0 + cols + apron),
            ry1 = Math.min(o.height, y0 + rows + apron),
            w = rx1 - rx0,
            h = ry1 - ry0;
          if (!targets || targets.width !== w || targets.height !== h) {
            this.#releaseTargets(targets);
            targets = this.#targets(gpu, undefined, w, h, o.denoise, snapshot.focusing);
            group = this.#traceGroup(gpu, frame, targets, copies);
            bands.clear();
          }
          // Samples a submission: at most 16, within the work budget for the loop's length (dispatch.ts; not timing,
          // so the image's sums never depend on the GPU's speed).
          const bounces = this.#settings.maxBounces,
            limit = loopLimit(bounces),
            batch = Math.max(1, Math.min(16, Math.floor(pathBudget(bounces) / (w * h)))),
            // Band starts in whole workgroups whose offsets meet the storage alignment.
            step = Math.max(8, bandRowStep(w, device.limits.minStorageBufferOffsetAlignment ?? 256));
          for (let s = 0; s < o.samples; s += batch) {
            check();
            const count = Math.min(batch, o.samples - s);
            if ('sums' in trace) {
              this.#writeFrame(
                device,
                frame,
                camera,
                [o.width, o.height, rx0, ry0],
                [w, h, s, count],
                o.seed,
                o.jitter,
                partsOf(targets),
                layout,
                snapshot,
                o.wavelength,
                o.transparent,
              );
              await (gpu.routeReady as TraceRoute).run(
                trace,
                (gpu.inputs as WeakMap<GPUBindGroup, TraceInputs>).get(group!)!,
                w,
                h,
                count,
                bounces,
                check,
                'image',
                true,
                this.#frame,
              );
              continue;
            }
            // Row bands of the tile, each its own submission of at most the measured GPU's budget (bands change no
            // pixel's sums); the frame uniform is written before each, in queue order.
            // Each piece reads the budget the pacer measured last (traceChunks), so a slow region shrinks the next one.
            for (const k of traceChunks(
              w,
              h,
              s,
              count,
              step,
              pathBudget(bounces),
              () => pathBudget(bounces, bandWork(gpu)),
              8,
            )) {
              const whole = k.rows === h,
                key = `${k.y0}+${k.rows}`;
              let banded = whole ? group! : bands.get(key);
              if (!banded) {
                banded = this.#traceGroup(gpu, frame, targets, copies, {
                  frame: 0,
                  at: k.y0 * w * 16,
                  size: k.rows * w * 16,
                });
                bands.set(key, banded);
              }
              this.#writeFrame(
                device,
                frame,
                camera,
                [o.width, o.height, rx0, ry0 + k.y0],
                [w, k.rows, s, count],
                o.seed,
                o.jitter,
                partsOf(targets),
                layout,
                snapshot,
                o.wavelength,
                o.transparent,
                0,
                [k.x0, k.cols],
              );
              const e = device.createCommandEncoder(),
                pass = e.beginComputePass();
              pass.setPipeline(trace);
              pass.setBindGroup(0, banded);
              pass.dispatchWorkgroups(Math.ceil(k.cols / 8), Math.ceil(k.rows / 8));
              pass.end();
              device.queue.submit([e.finish()]);
              pending += k.cols * k.rows * count * limit;
              // At most four submissions queued; each group's time (first submit to done) measures this GPU.
              if (++submitted % 4 === 0) {
                await device.queue.onSubmittedWorkDone();
                gpu.pacer.observe(pending, performance.now() - since);
                pending = 0;
                since = performance.now();
                check();
              }
            }
          }
          check();
          const e = device.createCommandEncoder();
          // The denoiser reads the normals' w (share of first-hit features) before the id pass overwrites it.
          if (o.denoise) {
            this.#denoiseParams(device, targets, o.samples, [rx0, ry0, o.width, o.height]);
            this.#encodeDenoise(gpu, e, targets);
          }
          if (aovs || coverage) {
            this.#writeFrame(
              device,
              frame,
              camera,
              [o.width, o.height, rx0, ry0],
              // tile.w: the coverage kernel's rays per pixel (8 x 8 strata), a loop bound fxc cannot unroll.
              [w, h, 0, COVERAGE_RAYS],
              o.seed,
              false,
              partsOf(targets),
              layout,
              snapshot,
              0,
              o.transparent,
            );
            for (const pipeline of [ids, coverage]) {
              if (!pipeline) continue;
              const pass = e.beginComputePass();
              pass.setPipeline(pipeline);
              pass.setBindGroup(0, group!);
              pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
              pass.end();
            }
          }
          const size = w * h * 16;
          e.copyBufferToBuffer(o.denoise ? targets.ping! : targets.accum, 0, staging[0], 0, size);
          if (aovs) {
            e.copyBufferToBuffer(targets.albedo, 0, staging[1], 0, size);
            e.copyBufferToBuffer(targets.normals, 0, staging[2], 0, size);
          }
          if (o.transparent && o.denoise) e.copyBufferToBuffer(targets.accum, 0, staging[staging.length - 1], 0, size);
          device.queue.submit([e.finish()]);
          const maps = staging.map((b) => b.mapAsync(GPUMapMode.READ, 0, size));
          try {
            await Promise.all(maps);
          } catch (error) {
            check();
            throw new MargoError(
              'failed',
              `VoxelPathTracer could not read the render back (${String(error)}); render again`,
            );
          }
          const read = (b: GPUBuffer) => new Float32Array(b.getMappedRange(0, size).slice(0)),
            c = read(staging[0]),
            a = aovs ? read(staging[1]) : undefined,
            n = aovs ? read(staging[2]) : undefined,
            coverageOf = o.transparent ? (o.denoise ? read(staging[staging.length - 1]) : c) : undefined;
          for (const b of staging) b.unmap();
          const scale = o.denoise ? 1 : 1 / o.samples;
          for (let y = 0; y < rows; y++)
            for (let x = 0; x < cols; x++) {
              const src = (y0 + y - ry0) * w + (x0 + x - rx0),
                dst = y * o.width + x0 + x;
              for (let k = 0; k < 3; k++) band.color[dst * 3 + k] = c[src * 4 + k] * scale;
              if (coverageOf) band.alpha![dst] = coverageOf[src * 4 + 3];
              if (a && n) {
                for (let k = 0; k < 3; k++) {
                  band.albedo![dst * 3 + k] = a[src * 4 + k] / o.samples;
                  band.normal![dst * 3 + k] = n[src * 4 + k] / o.samples;
                }
                const inv = a[src * 4 + 3] / o.samples;
                band.depth![dst] = inv > 0 ? 1 / inv : Infinity;
                band.ids![dst] = n[src * 4 + 3];
              }
            }
        }
        check();
        await consume(y0, rows, band);
      }
    } finally {
      this.#capturing--;
      this.#releaseTargets(targets);
      for (const b of created) this.#destroy(b);
    }
  }
}
