/// <reference lib="esnext.disposable" preserve="true" />
// The WebGPU-shaped GPU, adapter, device and queue of the compatibility layer (W3C WebGPU specification sections 4
// and 21 to 22), on one WebGL2 context per device. Validation errors go to error scopes or `uncapturederror`, as in
// WebGPU; what the layer cannot do throws MargoError code `unsupported`.
import type { CompatXR, CompatXROptions } from '../xr.js';
import { fault } from '../../../shared/errors.js';
import { HOLDS_LINKS } from '../../../shared/queue-hold.js';
import { webgl2Capabilities, type WebGL2Capabilities, type CompatTier } from '../index.js';
import type { TierFormats } from '../tiers.js';
import { extensions, type Extensions, GLObjects, GLState } from './gl.js';
import { fence, fenceDone, nextGPUTask } from './tasks.js';
import { ExternalCopies } from './externals.js';
import { COMPRESSION_EXTENSIONS } from './formats.js';
import { clearsLost } from './fresh-clears.js';
import { inverseTrigInaccurate } from './inverse-trig.js';
import { CompatComputePipeline, type ComputeRuntime } from './compute.js';
import { type Tape, TapePool } from './tape.js';
import type { GLSLProgram } from '../glsl.js';
import {
  CompatBindGroup,
  CompatBindGroupLayout,
  CompatBuffer,
  CompatExternalTexture,
  CompatPipelineLayout,
  CompatSampler,
  CompatShaderModule,
  CompatTexture,
  destroyedUse,
  type Usable,
  type Uses,
} from './resources.js';
import {
  CompatCommandEncoder,
  CompatQuerySet,
  CompatRenderBundleEncoder,
  CompatRenderPipeline,
  IDLE_PROGRAMS,
  NO_DESCRIPTOR,
  type LinkedProgram,
  Replayer,
  writeTexture,
  copyExternalImage,
  programUnits,
  translatePipeline,
  type PipelineUnits,
  type ReplayCursor,
} from './render.js';

/** The vendor string compatibility adapters report, so apps and stats can show "compatibility mode". */
export const COMPAT_VENDOR = 'margo-webgl2';

/** The command buffers of one submit. */
type SubmitList = {
  ops: Tape;
  used?: boolean;
  compute?: boolean;
  readback?: boolean;
  label?: string;
  uses?: Uses;
  usesLength?: number;
  release?(): void;
}[];

/** Options for {@link CompatGPU}. */
export interface CompatGPUOptions {
  /** Lowest permitted device tier. Default `full`; use the `/tiers` entry to allow lower tiers. */
  readonly minimumTier?: CompatTier;
  /**
   * Makes the WebGL2 context a device renders with. Default: a new `OffscreenCanvas` (or a detached `<canvas>`)
   * with `antialias: false`, so exact-pixel rendering stays exact; the layer multisamples itself when a pipeline
   * asks for 4 samples.
   */
  readonly createContext?: (attributes: WebGLContextAttributes) => WebGL2RenderingContext | null;
  /**
   * The most work one compute dispatch may do on the CPU tier, counted in invocations plus loop iterations (default
   * {@link CPU_WORK_BUDGET}, 100,000,000: about one to three seconds of JavaScript). A dispatch that passes it (an
   * endless loop, or a dispatch too large for the CPU) stops, leaves its buffers and textures as they were, and is
   * reported as a `GPUInternalError` with MargoError code `failed`. Raise it for long, legitimate CPU kernels.
   */
  readonly cpuWorkBudget?: number;
}

/** The default {@link CompatGPUOptions.cpuWorkBudget}: invocations plus loop iterations per CPU-tier dispatch. */
export const CPU_WORK_BUDGET = 100_000_000;

const WEBGPU_DEFAULT_LIMITS: Record<string, number> = {
  maxTextureDimension1D: 8192,
  maxTextureDimension2D: 8192,
  maxTextureDimension3D: 2048,
  maxTextureArrayLayers: 256,
  maxBindGroups: 4,
  maxBindGroupsPlusVertexBuffers: 24,
  maxBindingsPerBindGroup: 1000,
  maxDynamicUniformBuffersPerPipelineLayout: 8,
  maxDynamicStorageBuffersPerPipelineLayout: 4,
  maxSampledTexturesPerShaderStage: 16,
  maxSamplersPerShaderStage: 16,
  maxStorageBuffersPerShaderStage: 8,
  maxStorageTexturesPerShaderStage: 4,
  maxUniformBuffersPerShaderStage: 12,
  maxUniformBufferBindingSize: 65536,
  maxStorageBufferBindingSize: 134217728,
  minUniformBufferOffsetAlignment: 256,
  minStorageBufferOffsetAlignment: 256,
  maxVertexBuffers: 8,
  maxBufferSize: 268435456,
  maxVertexAttributes: 16,
  maxVertexBufferArrayStride: 2048,
  maxInterStageShaderVariables: 16,
  maxColorAttachments: 8,
  maxColorAttachmentBytesPerSample: 32,
  maxComputeWorkgroupStorageSize: 16384,
  maxComputeInvocationsPerWorkgroup: 256,
  maxComputeWorkgroupSizeX: 256,
  maxComputeWorkgroupSizeY: 256,
  maxComputeWorkgroupSizeZ: 64,
  maxComputeWorkgroupsPerDimension: 65535,
};

/** Backed adapter limits. Array-layer capacity may exceed the device default and is negotiated at requestDevice. */
function limitsOf(caps: WebGL2Capabilities): Record<string, number> {
  const l = caps.limits,
    out = { ...WEBGPU_DEFAULT_LIMITS };
  const cap = (name: string, value: number) => (out[name] = Math.min(out[name], value));
  cap('maxTextureDimension1D', l.MAX_TEXTURE_SIZE);
  cap('maxTextureDimension2D', l.MAX_TEXTURE_SIZE);
  cap('maxTextureDimension3D', l.MAX_3D_TEXTURE_SIZE);
  out.maxTextureArrayLayers = l.MAX_ARRAY_TEXTURE_LAYERS;
  cap('maxSampledTexturesPerShaderStage', l.MAX_TEXTURE_IMAGE_UNITS);
  cap('maxSamplersPerShaderStage', l.MAX_TEXTURE_IMAGE_UNITS);
  cap('maxUniformBuffersPerShaderStage', Math.min(l.MAX_VERTEX_UNIFORM_BLOCKS, l.MAX_FRAGMENT_UNIFORM_BLOCKS));
  // A uniform buffer larger than a GL uniform block is read through a data texture: WebGPU's 64 KiB stands.
  // A storage buffer is read through its bind group's RGBA32UI data texture, at most maxTextureDimension2D texels on
  // each side, and written through R32UI word textures, as many as it needs: both hold 16 x maxTextureDimension2D
  // squared bytes (1 GiB at 8,192), so a binding may span a buffer that large (KB2604d; it stopped at WebGPU's 128 MiB).
  const most = 16 * out.maxTextureDimension2D ** 2;
  out.maxStorageBufferBindingSize = most;
  out.maxBufferSize = Math.max(out.maxBufferSize, most);
  out.minUniformBufferOffsetAlignment = Math.max(256, l.UNIFORM_BUFFER_OFFSET_ALIGNMENT);
  cap('maxVertexAttributes', l.MAX_VERTEX_ATTRIBS);
  // WebGL caps vertexAttribPointer strides at 255 bytes.
  cap('maxVertexBufferArrayStride', 255);
  cap('maxInterStageShaderVariables', Math.floor(l.MAX_VARYING_COMPONENTS / 4));
  cap('maxColorAttachments', Math.min(l.MAX_COLOR_ATTACHMENTS, l.MAX_DRAW_BUFFERS));
  return out;
}

/** WebGPU features the context can back. */
function featuresOf(caps: WebGL2Capabilities): Set<string> {
  const f = new Set<string>(['depth32float-stencil8']);
  if (caps.extensions.OES_texture_float_linear) f.add('float32-filterable');
  if (caps.extensions.EXT_color_buffer_float) f.add('rg11b10ufloat-renderable');
  if (caps.extensions.EXT_depth_clamp) f.add('depth-clip-control');
  // The second output of draw buffer 0 as a blend source (WEBGL_blend_func_extended; WebGPU dual-source-blending).
  if (caps.extensions.WEBGL_blend_func_extended) f.add('dual-source-blending');
  // A compressed family only when every extension it needs is there (BC: s3tc, its sRGB twin, RGTC and BPTC).
  for (const [feature, names] of Object.entries(COMPRESSION_EXTENSIONS))
    if (names.every((n) => caps.extensions[n as keyof typeof caps.extensions])) f.add(feature);
  return f;
}

function defaultContext(attributes: WebGLContextAttributes): WebGL2RenderingContext | null {
  // A page canvas for XR: browsers differ on an XRWebGLLayer over an OffscreenCanvas context.
  const canvas =
    typeof OffscreenCanvas === 'function' && !attributes.xrCompatible
      ? new OffscreenCanvas(1, 1)
      : typeof document === 'object'
        ? document.createElement('canvas')
        : undefined;
  return (canvas?.getContext('webgl2', attributes) as WebGL2RenderingContext | null) ?? null;
}

const ATTRIBUTES: WebGLContextAttributes = {
  alpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  failIfMajorPerformanceCaveat: false,
};

/** `navigator.gpu` of the compatibility layer. */
export class CompatGPU {
  readonly wgslLanguageFeatures: ReadonlySet<string> = new Set();
  constructor(private readonly options: CompatGPUOptions = {}) {}

  /**
   * Runs `installXR` of `@margoengine/webgl2-compat/xr`, loading that entry only now. With it, code that holds
   * `navigator.gpu` finds the XR route of the layer without naming the layer, as `addXRButton` of `@margoengine/stage` does.
   */
  xrRoute(options?: CompatXROptions): Promise<CompatXR> {
    return import('../xr.js').then(({ installXR }) => installXR(options));
  }

  /** A WebGL2-backed adapter, or null when the browser has no WebGL2 at the `full` tier. */
  async requestAdapter(options: GPURequestAdapterOptions = {}): Promise<CompatAdapter | null> {
    const ranks = { ldr: 0, 'half-float': 1, full: 2 };
    const minimum = this.options.minimumTier ?? 'full';
    if (!Object.hasOwn(ranks, minimum)) throw new TypeError('minimumTier must be full, half-float or ldr');
    const budget = this.options.cpuWorkBudget ?? CPU_WORK_BUDGET;
    if (!(budget > 0))
      throw new RangeError('Invalid cpuWorkBudget; pass a positive number of invocations and loop iterations');
    if (options.forceFallbackAdapter) return Promise.resolve(null);
    const gl = (this.options.createContext ?? defaultContext)({
      ...ATTRIBUTES,
      powerPreference: options.powerPreference ?? 'default',
      xrCompatible: (options as { xrCompatible?: boolean }).xrCompatible,
    });
    if (!gl) return Promise.resolve(null);
    const caps = webgl2Capabilities(gl);
    if (!caps.highpFragment || ranks[caps.tier] < ranks[minimum]) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return Promise.resolve(null);
    }
    const formats = caps.tier === 'full' ? undefined : (await import('../tiers.js')).tierFormats(caps.tier);
    return new CompatAdapter(gl, caps, budget, formats, clearsLost(gl), inverseTrigInaccurate(gl));
  }

  /** The canvas format the layer renders fastest: WebGL2 stores rgba. */
  getPreferredCanvasFormat(): GPUTextureFormat {
    return 'rgba8unorm';
  }
}

/** A GPUAdapter on one WebGL2 context; its one device gets that context. */
export class CompatAdapter {
  readonly features: ReadonlySet<string>;
  readonly limits: Readonly<Record<string, number>>;
  readonly info: { vendor: string; architecture: string; device: string; description: string };
  readonly isFallbackAdapter = false;
  private used = false;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    readonly capabilities: WebGL2Capabilities,
    /** See {@link CompatGPUOptions.cpuWorkBudget}. */
    readonly cpuWorkBudget = CPU_WORK_BUDGET,
    /** @internal Lower-tier target selection, loaded only for a lower-tier adapter. */
    readonly tierFormats?: TierFormats,
    /**
     * @internal True when this GPU drops a clear of a texture level or layer whose last write was a clear
     * (device/fresh-clears.ts): colour textures of more than one level or layer are then cleared by draws.
     */
    readonly drawClears = false,
    /**
     * @internal True when this GPU's acos, asin or atan misses 1e-5 (device/inverse-trig.ts): shaders then call the
     * layer's own.
     */
    readonly accurateInverseTrig = false,
  ) {
    this.features = featuresOf(capabilities);
    this.limits = Object.freeze(limitsOf(capabilities));
    this.info = Object.freeze({
      vendor: COMPAT_VENDOR,
      architecture: 'webgl2',
      device: capabilities.renderer,
      description: `WebGL2 compatibility layer (${capabilities.tier}) on ${capabilities.renderer}`,
    });
  }

  async requestDevice(descriptor: GPUDeviceDescriptor = {}): Promise<CompatDevice> {
    if (this.used)
      return Promise.reject(
        new DOMException('This adapter already made its device; request a new adapter', 'OperationError'),
      );
    for (const f of descriptor.requiredFeatures ?? [])
      if (!this.features.has(f)) return Promise.reject(new TypeError(`The WebGL2 adapter has no feature '${f}'`));
    for (const [name, value] of Object.entries(descriptor.requiredLimits ?? {})) {
      if (value === undefined) continue;
      const have = this.limits[name];
      if (have === undefined) return Promise.reject(new TypeError(`Unknown limit '${name}'`));
      const better = name.startsWith('min') ? value < have : value > have;
      if (better) return Promise.reject(new DOMException(`The WebGL2 adapter's ${name} is ${have}`, 'OperationError'));
    }
    this.used = true;
    const device = new CompatDevice(this.gl, this, new Set(descriptor.requiredFeatures ?? []), descriptor);
    // Lower tiers cannot blit sample-only float textures. View synchronization can need the readback helper in
    // an ordinary render command, so make it available before exposing a device with these copy semantics.
    if (this.tierFormats) await device.loadReadback();
    // The compute part loads here, before the first frame can exist: a scene's first compute submit used to wait for it
    // in the queue, so that task's frames and their canvas present ran in a later task and a page canvas read in the
    // task of the first render showed nothing (KB-COMPAT-FIRSTTASK1).
    await device.loadCompute();
    return device;
  }
}

type ErrorFilter = 'validation' | 'out-of-memory' | 'internal';
type CompatError = CompatValidationError | CompatOutOfMemoryError | CompatInternalError;
/** An error scope: open on the device's stack, or popped and still resolving. */
type ErrorScopeRecord = { filter: ErrorFilter; error: CompatError | null };
/** The base of the layer's error objects (GPUError's shape: `message`); install() names it GPUError. */
export class CompatGPUError extends Error {}
/** The error object of a validation error (GPUValidationError's shape: `message`). */
export class CompatValidationError extends CompatGPUError {
  constructor(message: string) {
    super(message);
    this.name = 'GPUValidationError';
  }
}
/** The error object of an allocation the driver could not make (GPUOutOfMemoryError's shape). */
export class CompatOutOfMemoryError extends CompatGPUError {
  constructor(message: string) {
    super(message);
    this.name = 'GPUOutOfMemoryError';
  }
}
/** The error object of an internal error (GPUInternalError's shape), with a MargoError code. */
export class CompatInternalError extends CompatGPUError {
  readonly code = 'failed';
  constructor(message: string) {
    super(message);
    this.name = 'GPUInternalError';
  }
}

/**
 * The event of an error no scope caught (GPUUncapturedErrorEvent's shape); install() names it GPUUncapturedErrorEvent,
 * so WebGPU code that makes one with the layer's GPUOutOfMemoryError (or another) works as on a browser device.
 */
export class CompatUncapturedErrorEvent extends Event {
  readonly error: CompatGPUError;
  constructor(type: string, init: EventInit & { error: CompatGPUError }) {
    if (!(init?.error instanceof CompatGPUError))
      throw new TypeError('GPUUncapturedErrorEvent needs an error: pass { error } with a GPUError of this device');
    super(type, init);
    this.error = init.error;
  }
}

/**
 * @internal A cached framebuffer (CompatDevice.framebuffer): how to attach it again, the frame it was last attached in,
 * and whether it was deleted with one of its textures (the replay's own lookups then make it again).
 */
export interface FramebufferRecord {
  readonly fbo: WebGLFramebuffer;
  readonly build: (fbo: WebGLFramebuffer, made: boolean) => void;
  frame: number;
  dead: boolean;
}

/** A wait on the GPU process this long (ms) shows a device slow enough to pace (CompatDevice.waited). */
const PACE_SLOW_MS = 250;
/** Short waits in a row that double a paced budget (CompatDevice.waited). */
const PACE_SETTLE = 64;
/** A pass budget this large is no pacing (CompatDevice.waited). */
const PACE_MAX_BUDGET = 1 << 16;

/** A GPUDevice on WebGL2. */
export class CompatDevice extends EventTarget {
  label = '';
  readonly features: ReadonlySet<string>;
  readonly limits: Readonly<Record<string, number>>;
  readonly adapterInfo: CompatAdapter['info'];
  readonly queue: CompatQueue;
  readonly lost: Promise<{ reason: 'destroyed' | 'unknown'; message: string }>;
  readonly ext: Extensions;
  readonly state: GLState;
  /** @internal Every WebGL object the context made, held until the device deletes it (see GLObjects in gl.ts). */
  readonly objects: GLObjects;
  /** @internal The GL programs of its render pipelines by GLSL and vertex layout, least recently used first. */
  readonly linked = new Map<string, LinkedProgram>();
  /** @internal A descriptor `textureUnits` translated, kept for the pipeline made from it next (taken once). */
  readonly translations = new WeakMap<
    GPURenderPipelineDescriptor,
    { vertex: unknown; fragment: unknown; entries: string; glsl: GLSLProgram }
  >();
  /** Synchronous GPU-to-CPU reads the layer had to make (indirect arguments written by the GPU and the like). */
  stalls = 0;
  /** Compute dispatches run so far, per tier: fragment draws, point draws (scatter) and the CPU. */
  readonly dispatches = { fragment: 0, scatter: 0, cpu: 0 };
  /** Render passes replayed so far, and the draws replayed that drew something (work counts for tests and tuning). */
  readonly passes = { run: 0, draws: 0 };
  /**
   * Render programs made so far: how many, the milliseconds spent translating their WGSL to GLSL, and the
   * milliseconds from handing GLSL to WebGL2 to a known link status (with KHR_parallel_shader_compile, wall time
   * while the page went on).
   */
  readonly programs = { count: 0, translateMs: 0, linkMs: 0 };
  /** See {@link CompatGPUOptions.cpuWorkBudget}; may be raised or lowered at any time. */
  cpuWorkBudget: number;
  destroyed = false;
  /** Why the device was lost (its `lost` message), once it is; a map the loss aborts names it. */
  lostMessage = '';
  onuncapturederror: ((event: Event) => void) | null = null;
  /** The sampler that loads and size queries use (no filtering, every level). */
  readonly loadSampler: WebGLSampler;
  /** Removes the canvas's context-loss listener; called once, when the device is lost or destroyed. */
  private readonly unlisten: () => void;
  private resolveLost!: (info: { reason: 'destroyed' | 'unknown'; message: string }) => void;
  private readonly scopes: ErrorScopeRecord[] = [];
  /**
   * @internal Render pipelines made with the synchronous createRenderPipeline whose link the driver still runs on its
   * own threads (KHR_parallel_shader_compile; see {@link deferLink}).
   */
  readonly linking = new Set<CompatRenderPipeline>();
  private linkTimer: ReturnType<typeof setTimeout> | 0 = 0;
  /** Cached framebuffers by attachment key, with how to attach them again and the frame they were last attached in. */
  private readonly framebuffers = new Map<string, FramebufferRecord>();
  /** checkFramebufferStatus answers by attachment signature (see {@link framebufferStatus}). */
  private readonly statuses = new Map<string, number>();

  /**
   * @internal The completeness of the framebuffer bound to DRAW_FRAMEBUFFER, whose attachments have the signature
   * `signature`: checked once per signature and reused (KB-COMPAT-FBSTATUS1). GL ES 3.0.6 section 4.4.4 makes
   * completeness a function of what is attached, never of which object: each attachment's internal format and point,
   * its object type and RENDERBUFFER_SAMPLES, and (for a texture that is not immutable, which the layer never makes)
   * its level; WebGL 2.0 adds equal widths and heights across attachments and one image at one colour point at most
   * ("checkFramebufferStatus may return FRAMEBUFFER_INCOMPLETE_DIMENSIONS", "Framebuffer color attachments"). A
   * signature holds all of those, so two framebuffers of one signature have the same status, and the implementation's
   * own FRAMEBUFFER_UNSUPPORTED depends only on the combination of formats. Each check waits for the GPU process to run
   * every command before it: ten-thousand-trees' first frame made 2,473 of them, 1.7 s of its longest task. An answer
   * read on a lost context (0, an error) is not kept.
   */
  framebufferStatus(signature: string): number {
    const known = this.statuses.get(signature);
    if (known !== undefined) return known;
    const gl = this.gl,
      start = performance.now(),
      status = gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER);
    this.waited(performance.now() - start);
    if (status && !gl.isContextLost()) this.statuses.set(signature, status);
    return status;
  }

  /**
   * @internal Render passes replayed since the last wait on the GPU process ({@link waited}), and how many may be
   * replayed before the next one (Infinity until a wait was long). See {@link waited} and {@link pacePass}
   * (KB-COMPAT-LOSTWHY1).
   */
  readonly pace = { passes: 0, budget: Infinity, short: 0 };

  /**
   * @internal Records a synchronous call that waited `ms` for the GPU process to run every command before it, after
   * `pace.passes` render passes. WebKit loses the context when one synchronous WebGL call waits 15 s (measured: Safari
   * 27.2's engine on Windows, `getQueryParameter` returning after 15,000 ms with the context lost, the voxel path tracer
   * on the layer queuing about 25 s of GPU-process work in 0.5 s, single passes of up to 5.7 s). The layer's own
   * status reads used to break that queue up by chance, until KB-COMPAT-FBSTATUS1 made them one per signature. A wait
   * over PACE_SLOW_MS shows a device that slow, and passes cost from under a millisecond to seconds there, so no pass
   * count measured on cheap passes bounds the next ones: the budget becomes one pass, a wait after every pass, so a
   * synchronous call never waits behind more than one pass. PACE_SETTLE short waits in a row double the budget, back
   * towards no pacing; one slow wait sets it to one pass again.
   * A fast GPU never waits that long, so it never paces and keeps FBSTATUS1's reads.
   */
  waited(ms: number): void {
    const p = this.pace;
    if (ms > PACE_SLOW_MS) {
      p.budget = 1;
      p.short = 0;
    } else if (p.budget < Infinity && ++p.short >= PACE_SETTLE) {
      p.short = 0;
      p.budget = p.budget >= PACE_MAX_BUDGET ? Infinity : p.budget * 2;
    }
    p.passes = 0;
  }

  /**
   * @internal Called as each render pass begins: once the passes since the last wait reach the budget ({@link waited}),
   * waits on the GPU process here (checkFramebufferStatus, which changes nothing), so the commands queued behind any
   * synchronous call stay a short wait on a slow device (KB-COMPAT-LOSTWHY1).
   */
  pacePass(): void {
    const p = this.pace;
    if (++p.passes < p.budget) return;
    const gl = this.gl,
      start = performance.now();
    gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER);
    this.waited(performance.now() - start);
  }
  /**
   * @internal Frames this device's canvases have shown (CompatCanvasContext.present). A cached framebuffer is attached
   * again on its first use in each new frame: see {@link framebuffer}.
   */
  frame = 0;
  /** Canvas contexts with a frame waiting to be shown. */
  readonly presents: { present(): void }[] = [];
  /** How many of `presents` are waiting (the array keeps its length between frames). */
  presentCount = 0;
  /** Canvas contexts showing an image of this device's WebGL2 context. */
  readonly shown = new Set<{ keepFrame(): void }>();
  readonly replayer: Replayer;
  /** The tapes of finished command buffers, waiting for the next encoder (see tape.ts). */
  readonly tapes = new TapePool(this);
  /** The texture each external source copies into, reused while its size stays. */
  // The storage behind imported external textures belongs to the layer, as a browser's does on native WebGPU: made
  // directly, not through createTexture, and expired with the import (see externals.ts).
  private readonly externals = new ExternalCopies<CompatTexture>(
    (width, height) =>
      new CompatTexture(this, { size: [width, height], format: 'rgba8unorm', usage: 0x16, label: 'external texture' }),
    (end) => void nextGPUTask().then(end),
  );
  /** The compute runtime, once its entry has loaded (the first compute pipeline loads it). */
  computeRuntime: ComputeRuntime | null = null;
  private computeLoad: Promise<void> | null = null;
  /** Texture read-back (readback.ts): loaded by the first submit that copies a texture to a buffer, and with compute. */
  readback: typeof import('./readback.js') | null = null;
  private readbackLoad: Promise<void> | null = null;

  /**
   * @internal The draw buffers a program may be given where the back end compiles its pixel shader for one output at
   * link (ANGLE Direct3D 11, link-output.ts movedTarget); 0 on every other back end.
   */
  readonly outputSlots: number;

  constructor(
    readonly gl: WebGL2RenderingContext,
    readonly adapter: CompatAdapter,
    features: ReadonlySet<string>,
    descriptor: GPUDeviceDescriptor = {},
  ) {
    super();
    this.features = features;
    const defaultLayers = Math.min(WEBGPU_DEFAULT_LIMITS.maxTextureArrayLayers, adapter.limits.maxTextureArrayLayers),
      layers = Math.max(defaultLayers, descriptor.requiredLimits?.maxTextureArrayLayers ?? defaultLayers);
    if (layers > adapter.limits.maxTextureArrayLayers)
      throw new RangeError(
        'Requested array layer limit exceeds the adapter capacity; use adapter.limits.maxTextureArrayLayers or fewer layers',
      );
    // As in WebGPU, a limit the adapter raises past the default needs requiredLimits (array layers above; storage
    // bindings and buffers, which reach 1 GiB at maxTextureDimension2D 8,192 since KB2604d).
    const raised = (name: 'maxStorageBufferBindingSize' | 'maxBufferSize') => {
      const base = Math.min(WEBGPU_DEFAULT_LIMITS[name], adapter.limits[name]);
      return Math.max(base, descriptor.requiredLimits?.[name] ?? base);
    };
    this.limits = Object.freeze({
      ...adapter.limits,
      maxTextureArrayLayers: layers,
      maxStorageBufferBindingSize: raised('maxStorageBufferBindingSize'),
      maxBufferSize: raised('maxBufferSize'),
    });
    this.adapterInfo = adapter.info;
    const { renderer, limits } = adapter.capabilities;
    this.outputSlots = /Direct3D|D3D11/.test(renderer)
      ? Math.min(limits.MAX_DRAW_BUFFERS, limits.MAX_COLOR_ATTACHMENTS, 8)
      : 0;
    this.cpuWorkBudget = adapter.cpuWorkBudget;
    this.objects = new GLObjects(gl);
    this.ext = extensions(gl);
    this.state = new GLState(gl);
    this.lost = new Promise((resolve) => (this.resolveLost = resolve));
    const canvas = gl.canvas as EventTarget,
      contextLost = (event: Event) => {
        event.preventDefault();
        this.lose('unknown', 'The WebGL2 context was lost');
      };
    canvas.addEventListener?.('webglcontextlost', contextLost);
    // A lost or destroyed device takes it off again: the canvas may outlive the device (an app's own canvas), and the
    // loss destroy() asks for must not be claimed for a restore no device will make.
    this.unlisten = () => canvas.removeEventListener?.('webglcontextlost', contextLost);
    // WebGPU's conventions: clip z in [0, w], the first vertex provokes flat values, tight pixel rows.
    this.ext.clipControl?.clipControlEXT(this.ext.clipControl.LOWER_LEFT_EXT, this.ext.clipControl.ZERO_TO_ONE_EXT);
    this.ext.provoking?.provokingVertexWEBGL(this.ext.provoking.FIRST_VERTEX_CONVENTION_WEBGL);
    // WebGPU has no implicit colour dithering. GL enables it by default, including UNORM tier targets.
    this.state.enable(gl.DITHER, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    gl.enable(gl.SCISSOR_TEST);
    this.state.enable(gl.SCISSOR_TEST, true);
    this.loadSampler = gl.createSampler() as WebGLSampler;
    gl.samplerParameteri(this.loadSampler, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
    gl.samplerParameteri(this.loadSampler, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.queue = new CompatQueue(this);
    this.replayer = new Replayer(this);
    // The link hold (see held) needs links that run without blocking: without the extension a link is known when made.
    if (this.ext.parallel)
      Object.defineProperty(this.queue, HOLDS_LINKS, {
        value: (on: boolean) => {
          this.held = on ? (this.held ?? { render: [], compute: [] }) : null;
        },
      });
  }

  /**
   * @internal While the queue's link hold is on (`queue[Symbol.for('margoengine.queue.holdsLinks')](true)`, present
   * with KHR_parallel_shader_compile; KB-QUALITY-WARMSERIAL1): the render pipelines made since the last submit, and
   * the compute pipelines made before the compute runtime could build them. The next submit waits in the queue, with
   * everything after it in order, until each of them can run without a wait (see linksUsable), so a frame's programs
   * link side by side and none of its draws reads a link status that is not known yet. Null while the hold is off.
   */
  held: { render: CompatRenderPipeline[]; compute: CompatComputePipeline[] } | null = null;
  /**
   * @internal Resolves once every pipeline `held` noted can run without waiting: a render pipeline's program has linked,
   * its binding table is read and its first draw compiles nothing more (whenLinked, as createRenderPipelineAsync
   * resolves), and a compute pipeline is built with its programs linked (readyAsync). Forgets them.
   */
  linksUsable(held: NonNullable<CompatDevice['held']>): Promise<void> {
    const render = held.render.splice(0),
      compute = held.compute.splice(0);
    return Promise.all([
      ...render.map((p) => p.whenLinked()),
      ...compute.map((p) => this.loadCompute().then(() => p.readyAsync())),
    ]).then(() => undefined);
  }

  /** Enums looked up so far, by name (the replay asks for the same few every frame). */
  private readonly enums = new Map<string, number>();
  /** GL comparison functions by WebGPU name, made once. */
  private compares: Readonly<Record<string, number>> | null = null;

  /** The value of a WebGL2 enum by name. */
  enum(name: string): number {
    const known = this.enums.get(name);
    if (known !== undefined) return known;
    let v: unknown = (this.gl as unknown as Record<string, unknown>)[name];
    // Compressed formats' enums are on their extension objects, not on the context.
    for (const e of this.ext.compressed) v ??= e[name];
    v ??= this.ext.blendFuncExtended?.[name];
    if (typeof v !== 'number')
      throw fault('failed', `WebGL2 has no enum ${name} (a bug: report it)`, 'compatibility-layer');
    this.enums.set(name, v);
    return v;
  }

  /** GL comparison function of a WebGPU compare function. */
  compare(f: GPUCompareFunction): number {
    const gl = this.gl;
    // The table is made once: a literal per call was garbage at every pipeline change.
    this.compares ??= {
      never: gl.NEVER,
      less: gl.LESS,
      equal: gl.EQUAL,
      'less-equal': gl.LEQUAL,
      greater: gl.GREATER,
      'not-equal': gl.NOTEQUAL,
      'greater-equal': gl.GEQUAL,
      always: gl.ALWAYS,
    };
    return this.compares[f] ?? gl.ALWAYS;
  }

  /** A coded refusal for something the layer cannot do (yet). */
  unsupported(what: string, anchor = 'compatibility-layer'): Error {
    return fault('unsupported', `WebGL2 compatibility cannot do ${what}`, anchor);
  }

  // ---------------------------------------------------------------- errors

  pushErrorScope(filter: ErrorFilter): void {
    // Allocations made before an out-of-memory or internal scope opens report outside it.
    if (filter !== 'validation') this.checkAllocations(false);
    this.scopes.push({ filter, error: null });
  }
  popErrorScope(): Promise<CompatError | null> {
    const top = this.scopes.at(-1);
    // Allocations made inside an out-of-memory or internal scope report to it.
    if (top && top.filter !== 'validation') this.checkAllocations(false);
    const scope = this.scopes.pop();
    if (!scope) return Promise.reject(new DOMException('No error scope to pop', 'OperationError'));
    // A pipeline made in the scope whose link the driver still runs reports to it once that link is known, as WebGPU
    // reports a pipeline's errors to the scope it was made in: the pop waits for it without blocking (see deferLink).
    const links = this.linking.size ? [...this.linking].filter((p) => p.scope === scope) : [];
    // An error is judged in a later task (see reportable): a lost device's scopes resolve null, as WebGPU's do. Each pop
    // resolves after the one before it, as WebGPU resolves them in order.
    if (!scope.error && !this.popping && !links.length) return Promise.resolve(null);
    const before = this.popping ?? new Promise<void>((resolve) => setTimeout(resolve, 0)),
      linked = links.length ? Promise.all([before, this.linksKnown(links)]) : before;
    const popped = linked.then(() => (scope.error && this.reportable() ? scope.error : null));
    const settled = (this.popping = popped.then(() => {
      if (this.popping === settled) this.popping = null;
    }));
    return popped;
  }
  /** The last pop of a scope that held an error, until it resolves (see popErrorScope). */
  private popping: Promise<void> | null = null;
  /**
   * Whether an error read from GL can still be reported, asked in a task after the call that read it, never inside it.
   * Chrome answers the synchronous query that waited for a GPU reset as a lost context answers it (LINK_STATUS and
   * COMPILE_STATUS false with empty logs, checkFramebufferStatus FRAMEBUFFER_UNSUPPORTED, getError NO_ERROR) but sets
   * isContextLost() and queues CONTEXT_LOST_WEBGL only for a later task (measured on an RTX A6000, ANGLE Direct3D 11:
   * a readPixels waited 5.4 s for the reset, a link right after it failed with isContextLost() false, and one task
   * later the context was lost; KB-COMPAT-LOSSREPORT1). So a link failure or an incomplete framebuffer on a context
   * found lost by then is the loss: the device is lost, and the error is dropped, as a lost WebGPU device raises none.
   * On a live context every error is reported as raised.
   */
  private reportable(): boolean {
    if (!this.destroyed && this.gl.isContextLost()) this.lose('unknown', 'The WebGL2 context was lost');
    return !this.destroyed;
  }
  /**
   * @internal Rejects with `failure` (a GPUPipelineError) a task after the call that found it, unless the device is lost
   * by then (see reportable): an async pipeline on a lost device resolves, and draws with it do nothing (WebGPU).
   */
  settlePipeline<T>(pipeline: T, failure: string | null): Promise<T> {
    if (!failure) return Promise.resolve(pipeline);
    return new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
      if (this.reportable())
        throw Object.assign(new DOMException(failure, 'GPUPipelineError'), { reason: 'validation' });
      return pipeline;
    });
  }
  /** Reports a validation error to the innermost validation scope, else as `uncapturederror`. */
  validationError(message: string): void {
    this.report('validation', new CompatValidationError(message));
  }
  /**
   * @internal Leaves a synchronous createRenderPipeline's link to the driver's own threads (KHR_parallel_shader_compile)
   * instead of reading its LINK_STATUS at once. That read waits until the program has linked, so a page that made many
   * pipelines at once linked them one at a time: in demos/ten-thousand-trees on ANGLE Direct3D 11 the GPU process's
   * worker threads ran one HLSL compile at a time for 15 s while the page waited in getProgramParameter
   * (KB-COMPAT-SYNCLINK1). The link is checked at the pipeline's first draw, by the pop of the validation scope open when
   * it was made (which waits for it without blocking, and gets its error), or, if neither comes first, a few
   * milliseconds after the driver reports the link done (an uncaptured error then, as WebGPU reports one).
   */
  deferLink(pipeline: CompatRenderPipeline): ErrorScopeRecord | null {
    let scope: ErrorScopeRecord | null = null;
    for (let i = this.scopes.length - 1; i >= 0 && !scope; i--)
      if (this.scopes[i].filter === 'validation') scope = this.scopes[i];
    this.linking.add(pipeline);
    this.linkTimer ||= setTimeout(this.checkLinks, 2);
    return scope;
  }
  /** Checks every deferred link the driver reports done (see deferLink), and polls again while any is left. */
  private readonly checkLinks = (): void => {
    this.linkTimer = 0;
    for (const p of this.linking) if (this.destroyed || p.linkKnown()) p.finish();
    if (this.linking.size) this.linkTimer = setTimeout(this.checkLinks, 2);
  };
  /** Resolves once each of `pipelines` has its link checked, polling the driver without blocking (see deferLink). */
  private linksKnown(pipelines: readonly CompatRenderPipeline[]): Promise<void> {
    return new Promise((resolve) => {
      const poll = () => {
        for (const p of pipelines) if (this.destroyed || p.linkKnown()) p.finish();
        if (pipelines.every((p) => !this.linking.has(p))) resolve();
        else setTimeout(poll, 2);
      };
      poll();
    });
  }
  /** @internal A deferred link's failure (see deferLink): to the validation scope open when the pipeline was made. */
  linkError(scope: ErrorScopeRecord | null, message: string): void {
    this.report('validation', new CompatValidationError(message), false, scope);
  }
  /** Reports an internal error (a CPU-tier dispatch over its work budget) the same way, to an 'internal' scope. */
  internalError(message: string): void {
    this.report('internal', new CompatInternalError(message));
  }
  /**
   * After an allocation (bufferData, texStorage, renderbufferStorage): WebGL2 reports a store the driver could not make
   * only as GL_OUT_OF_MEMORY from getError, and the object then draws as if empty. That becomes an `out-of-memory` error
   * (to its scope, else `uncapturederror`), as WebGPU reports a failed allocation; any other GL error left by the layer
   * becomes an `internal` one. getError waits for the GPU process (about 0.3 to 1 ms in Chrome), so one getError checks
   * every allocation since the last check: in a task of its own after the first, or before an out-of-memory or internal
   * scope opens or closes, or before any other error is reported, whichever comes first. The scopes open at each
   * allocation are the ones open at the check, so every error still goes to the scope it was raised in, and reaches
   * listeners before the errors of later calls (KB-COMPAT-GETERROR1). Never per draw or submit.
   */
  allocated(what: string): void {
    this.unchecked.push(what);
    if (!this.allocationTimer) this.allocationTimer = setTimeout(this.checkAllocationsLater, 0);
  }
  /** Allocations not yet checked with getError (see {@link allocated}). */
  private readonly unchecked: string[] = [];
  private allocationTimer: ReturnType<typeof setTimeout> | 0 = 0;
  private readonly checkAllocationsLater = (): void => {
    this.allocationTimer = 0;
    this.checkAllocations(true);
  };
  /**
   * One getError for every unchecked allocation. `ownTask`: the check runs in a task of its own, so an uncaptured error
   * is dispatched at once; inside another call it is dispatched in a later task, as {@link report} does.
   */
  private checkAllocations(ownTask: boolean): void {
    const pending = this.unchecked;
    if (!pending.length) return;
    const what = pending.length === 1 ? pending[0] : `one of ${pending.length} allocations (${pending.join(', ')})`;
    pending.length = 0;
    if (this.destroyed) return;
    for (let i = 0, e = this.gl.getError(); e !== 0 && i < 8; i++, e = this.gl.getError()) {
      if (e === 0x0505)
        this.report('out-of-memory', new CompatOutOfMemoryError(`WebGL2 is out of memory for ${what}`), ownTask);
      else if (typeof e === 'number' && !this.gl.isContextLost())
        this.report('internal', new CompatInternalError(`WebGL2 error 0x${e.toString(16)} at ${what}`), ownTask);
      else return;
    }
  }
  /** `scope`: the scope the error belongs to (null: none, uncaptured), when not the innermost open one of `filter`. */
  private report(filter: ErrorFilter, error: CompatError, now = false, scope?: ErrorScopeRecord | null): void {
    // On a lost context every link fails and every framebuffer is incomplete: that is the device's loss (its
    // webglcontextlost event comes in a later task), and a lost device raises no errors, as WebGPU's does. A loss the
    // context does not show yet is judged when the error is delivered (see reportable).
    if (!this.reportable()) return;
    // An allocation made before the call that raised this error reports first.
    this.checkAllocations(false);
    if (scope) {
      scope.error ??= error;
      return;
    }
    if (scope === undefined)
      for (let i = this.scopes.length - 1; i >= 0; i--)
        if (this.scopes[i].filter === filter) {
          this.scopes[i].error ??= error;
          return;
        }
    // As WebGPU does, in a task of its own, never inside the call that failed, and not once the device is gone: so a
    // failed allocation's error, raised first, reaches listeners before the errors of later calls that used the object.
    const dispatch = () => {
      if (!this.reportable()) return;
      const event = new CompatUncapturedErrorEvent('uncapturederror', { cancelable: true, error });
      this.dispatchEvent(event);
      this.onuncapturederror?.(event);
      // As browsers do: an uncaptured error nobody prevented shows in the console, so dropped work is never silent.
      if (!event.defaultPrevented) console.warn(`WebGL2 compatibility: uncaptured ${error.name}: ${error.message}`);
    };
    if (now) dispatch();
    else setTimeout(dispatch, 0);
  }

  // ---------------------------------------------------------------- lifetime

  lose(reason: 'destroyed' | 'unknown', message: string): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.lostMessage = message;
    // A lost device reports no link failure; its pipelines draw nothing.
    this.linking.clear();
    this.unlisten();
    this.resolveLost({ reason, message });
  }

  /** Same as destroy(): frees the device and its WebGL2 context (the repository convention; WebGPU code calls destroy()). */
  dispose(): void {
    this.destroy();
  }

  /** Same as dispose(), for `using` (where the browser has Symbol.dispose). */
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }

  destroy(): void {
    if (this.destroyed) return;
    for (const c of this.shown) c.keepFrame();
    this.shown.clear();
    this.lose('destroyed', 'The device was destroyed');
    this.externals.dispose();
    this.objects.destroy();
    this.ext.lose?.loseContext();
  }

  /**
   * @internal At the end of each submission, never during one: deletes the oldest idle programs beyond IDLE_PROGRAMS
   * (no live pipeline uses them), then the objects of collected resources and the deletes asked for while it replayed.
   */
  collect(): void {
    if (this.objects.dirty) {
      const idle: [string, LinkedProgram][] = [];
      for (const [key, e] of this.linked) {
        const live = e.users.filter((u) => !u || u.deref());
        e.users.splice(0, e.users.length, ...live);
        if (!live.length) idle.push([key, e]);
      }
      for (const [key, e] of idle.slice(0, Math.max(0, idle.length - IDLE_PROGRAMS))) {
        e.free();
        this.linked.delete(key);
      }
    }
    this.objects.collect();
  }

  /**
   * WebGL objects made and deleted so far, per kind (Buffer, Texture, Framebuffer, Program, VertexArray and the
   * rest). The device deletes every object it makes itself, never leaving one to the browser's garbage collector:
   * after destroy() the two counts match.
   */
  get glObjects(): {
    readonly created: Readonly<Record<string, number>>;
    readonly deleted: Readonly<Record<string, number>>;
  } {
    return this.objects;
  }

  /**
   * Resolves when the GPU has finished every command submitted so far, always in a later task, as WebGPU resolves it
   * (also on a destroyed device): a page that waits for it in a loop then still lets timers and the restore run.
   */
  idle(): Promise<void> {
    if (this.destroyed) return nextGPUTask();
    const waiting = this.queue.waiting;
    if (waiting) return waiting.then(() => this.idle());
    return gpuDone(this);
  }

  /** Marks a canvas whose texture a replayed pass drew into; the submit shows it when it ends. */
  queuePresent(context: { present(): void }): void {
    for (let i = 0; i < this.presentCount; i++) if (this.presents[i] === context) return;
    this.presents[this.presentCount++] = context;
  }

  /**
   * Shows the canvas frames a submit drew, as it ends: WebGPU shows a canvas texture's contents to anything that
   * reads the canvas in the same task (drawImage, toDataURL), so the page canvas cannot wait for a later microtask.
   */
  flushPresents(): void {
    if (this.destroyed) return;
    // Those waiting when it starts show; whatever showing queues is dropped, as clearing a copied set dropped it.
    const n = this.presentCount;
    for (let i = 0; i < n; i++) this.presents[i].present();
    for (let i = 0; i < this.presentCount; i++) this.presents[i] = undefined as never;
    this.presentCount = 0;
  }

  // ---------------------------------------------------------------- framebuffers

  /**
   * A framebuffer with these attachments, made once per attachment set and attached again on its first use after each
   * frame the device's canvas showed. Chrome on ANGLE's Metal back end drops every draw through a framebuffer whose
   * texture was uploaded to (texSubImage2D, from memory or a pixel unpack buffer) when the first draw through it comes
   * after the context's OffscreenCanvas was shown with transferToImageBitmap: no GL error, a complete framebuffer, the
   * texture keeps the uploaded data. Attaching the texture again before that draw makes it land (measured on an Apple
   * M6, HeadlessChrome 156.0.8078.4, raw WebGL2 with no layer: docs/known-bugs.md "Batch 132 audit: animation").
   * `build` gets `made` true only when the framebuffer is new: attaching the same subresources again cannot change its
   * completeness, so a caller checks that once. checkFramebufferStatus waits for the GPU process to run every command
   * before it: checked on every attach, it was 14.9 s of a 15.7 s profile of the biomes flythrough on a Radeon 680M,
   * and the first flight took 335 s with it, 266 s without (docs/work-lists/amd-gpu-hunt.md row 34).
   */
  framebuffer(
    key: string,
    textures: readonly CompatTexture[],
    build: (fbo: WebGLFramebuffer, made: boolean) => void,
  ): FramebufferRecord {
    const cached = this.framebuffers.get(key);
    if (cached) {
      this.framebufferAgain(cached);
      return cached;
    }
    const fbo = this.gl.createFramebuffer() as WebGLFramebuffer,
      record = { fbo, build, frame: this.frame, dead: false };
    this.framebuffers.set(key, record);
    for (const t of textures) t.framebuffers.add(key);
    build(fbo, true);
    return record;
  }

  /** @internal A cached framebuffer, attached again on its first use in a new frame (see {@link framebuffer}). */
  framebufferAgain(record: FramebufferRecord): WebGLFramebuffer {
    if (record.frame !== this.frame) {
      record.frame = this.frame;
      record.build(record.fbo, false);
    }
    return record.fbo;
  }

  dropFramebuffers(texture: CompatTexture): void {
    for (const key of texture.framebuffers) {
      const cached = this.framebuffers.get(key);
      if (cached) {
        cached.dead = true;
        this.gl.deleteFramebuffer(cached.fbo);
      }
      this.framebuffers.delete(key);
    }
    texture.framebuffers.clear();
    this.state.forgetFramebuffers();
  }

  // ---------------------------------------------------------------- object creation

  createBuffer(descriptor: GPUBufferDescriptor): CompatBuffer {
    return new CompatBuffer(this, descriptor);
  }
  createTexture(descriptor: GPUTextureDescriptor): CompatTexture {
    return new CompatTexture(this, descriptor);
  }
  createSampler(descriptor?: GPUSamplerDescriptor): CompatSampler {
    return new CompatSampler(this, descriptor);
  }
  createBindGroupLayout(descriptor: GPUBindGroupLayoutDescriptor): CompatBindGroupLayout {
    return new CompatBindGroupLayout(descriptor);
  }
  createPipelineLayout(descriptor: GPUPipelineLayoutDescriptor): CompatPipelineLayout {
    return new CompatPipelineLayout(descriptor);
  }
  createBindGroup(descriptor: GPUBindGroupDescriptor): CompatBindGroup {
    return new CompatBindGroup(this, descriptor);
  }
  createShaderModule(descriptor: GPUShaderModuleDescriptor): CompatShaderModule {
    return new CompatShaderModule(this, descriptor);
  }
  createRenderPipeline(descriptor: GPURenderPipelineDescriptor): CompatRenderPipeline {
    return new CompatRenderPipeline(this, descriptor);
  }
  /**
   * The texture units a render pipeline made from `descriptor` would take on this WebGL2, per stage, counted from its
   * translation before anything links: one per texture and sampler pair a stage reads, one per storage data texture.
   * `over` names the first stage past its GL limit, which `createRenderPipeline` refuses with code `unsupported`
   * (errors#texture-units). Undefined when the descriptor does not translate (the pipeline then reports why). The
   * translation is kept for the next pipeline made from the same descriptor object, so asking first costs nothing.
   */
  textureUnits(descriptor: GPURenderPipelineDescriptor): PipelineUnits | undefined {
    const vertex = descriptor.vertex.module as unknown as { ir?: unknown; error?: unknown },
      fragment = descriptor.fragment?.module as unknown as { ir?: unknown; error?: unknown } | undefined;
    if (vertex.error || fragment?.error) return undefined;
    let glsl: GLSLProgram;
    try {
      glsl = translatePipeline(this, descriptor);
    } catch {
      // The pipeline made from it reports the same failure, in WebGPU's way (an error scope or a throw).
      return undefined;
    }
    this.translations.set(descriptor, {
      vertex: descriptor.vertex.module,
      fragment: descriptor.fragment?.module,
      entries: `${descriptor.vertex.entryPoint}|${descriptor.fragment?.entryPoint}`,
      glsl,
    });
    return programUnits(glsl, this.adapter.capabilities.limits as unknown as Record<string, number>);
  }
  createRenderPipelineAsync(descriptor: GPURenderPipelineDescriptor): Promise<CompatRenderPipeline> {
    let pipeline: CompatRenderPipeline;
    try {
      pipeline = new CompatRenderPipeline(this, descriptor, true);
    } catch (error) {
      return Promise.reject(error);
    }
    // A lost device raises no errors (WebGPU): the pipeline resolves, and draws with it do nothing.
    return pipeline.whenLinked().then(() => this.settlePipeline(pipeline, pipeline.failure));
  }
  /**
   * Loads the compute runtime (the compute entry) once. A render-only page never calls this, so it never downloads
   * compute; command buffers with compute passes wait in the queue until it has loaded.
   */
  loadReadback(): Promise<void> {
    this.readbackLoad ??= import('./readback.js').then(
      (m) => {
        this.readback = m;
      },
      (error) => {
        this.lose(
          'unknown',
          `The read-back part of the WebGL2 compatibility layer did not load: ${(error as Error).message}`,
        );
        throw error;
      },
    );
    return this.readbackLoad;
  }

  loadCompute(): Promise<void> {
    this.computeLoad ??= import('../compute/runtime.js')
      .then((m) => m.computeRuntime(this))
      .then(
        (runtime) => {
          this.computeRuntime = runtime;
        },
        (error) => {
          this.lose(
            'unknown',
            `The compute part of the WebGL2 compatibility layer did not load: ${(error as Error).message}`,
          );
          throw error;
        },
      );
    return this.computeLoad;
  }
  /**
   * A compute pipeline. Once the compute runtime has loaded, what no tier can run throws MargoError code
   * `unsupported` here; before that (the first pipeline of a page) it is planned at its first dispatch and a refusal
   * is a validation error then. createComputePipelineAsync always refuses at creation.
   */
  createComputePipeline(descriptor: GPUComputePipelineDescriptor): CompatComputePipeline {
    const pipeline = new CompatComputePipeline(this, descriptor);
    if (this.computeRuntime) pipeline.ready();
    else {
      // Built with its links left to the driver before the submit that uses it replays (see held).
      this.held?.compute.push(pipeline);
      void this.loadCompute().catch(() => undefined);
    }
    return pipeline;
  }
  createComputePipelineAsync(descriptor: GPUComputePipelineDescriptor): Promise<CompatComputePipeline> {
    return this.loadCompute().then(async () => {
      const pipeline = new CompatComputePipeline(this, descriptor);
      await pipeline.readyAsync();
      return this.settlePipeline(pipeline, pipeline.failure);
    });
  }
  createCommandEncoder(descriptor: GPUCommandEncoderDescriptor = NO_DESCRIPTOR): CompatCommandEncoder {
    return new CompatCommandEncoder(this, descriptor.label ?? '');
  }
  createRenderBundleEncoder(descriptor: GPURenderBundleEncoderDescriptor): CompatRenderBundleEncoder {
    return new CompatRenderBundleEncoder(this, descriptor);
  }
  createQuerySet(descriptor: GPUQuerySetDescriptor): CompatQuerySet {
    return new CompatQuerySet(this, descriptor);
  }
  /**
   * A video element's or VideoFrame's current frame as an external texture: copied into an rgba8unorm texture, since
   * WebGL2 has no zero-copy video. The copy expires when the importing task ends, as WebGPU's external texture does,
   * and the next import of the same size reuses it.
   */
  importExternalTexture(descriptor: GPUExternalTextureDescriptor): CompatExternalTexture {
    const source = descriptor.source as unknown as {
      videoWidth?: number;
      videoHeight?: number;
      displayWidth?: number;
      displayHeight?: number;
    };
    if ((descriptor.colorSpace ?? 'srgb') !== 'srgb')
      throw this.unsupported(`external textures in the '${descriptor.colorSpace}' colour space (only srgb)`);
    const w = source.videoWidth ?? source.displayWidth ?? 0,
      h = source.videoHeight ?? source.displayHeight ?? 0;
    if (!w || !h)
      throw new DOMException(
        'The video has no frame yet; import it once it has data (readyState 2 or more)',
        'InvalidStateError',
      );
    const t = this.externals.take(source, w, h);
    copyExternalImage(this, { source: descriptor.source as never }, { texture: t } as never, [w, h]);
    return new CompatExternalTexture(t.createView(), descriptor.label ?? '');
  }
}

/**
 * Resolves, in a later task, once the GPU has run every GL command `device` made so far: a fence polled without
 * blocking. idle() waits for the queue's held work first; the held replay itself waits with this alone.
 */
function gpuDone(device: Pick<CompatDevice, 'destroyed' | 'gl'>): Promise<void> {
  if (device.destroyed) return nextGPUTask();
  const gl = device.gl,
    sync = fence(gl);
  if (!sync) return nextGPUTask();
  return new Promise((resolve) => {
    const poll = () => {
      if (device.destroyed || gl.isContextLost()) {
        resolve();
        return;
      }
      if (!fenceDone(gl, sync)) {
        void nextGPUTask().then(poll);
        return;
      }
      gl.deleteSync(sync);
      resolve();
    };
    void nextGPUTask().then(poll);
  });
}

/** How long one task of the queue's held work runs before the page gets a turn and the GPU catches up (see drain). */
const SLICE_MS = 50;

/** A held submit: its command buffers, the one replaying, where its tape stopped, and whether its replay began. */
interface HeldReplay {
  readonly list: SubmitList;
  cb: number;
  readonly at: ReplayCursor;
  started: boolean;
}
/** A queue operation waiting its turn: a write, destroy or copy, or a held submit (replayed in slices). */
type Held = (() => void) | HeldReplay;
/** What a run operation's backlog slot holds (the operation is let go). */
const NOTHING: Held = () => undefined;

/** The GPUQueue: buffer and texture writes run at once; command buffers replay on submit. */
export class CompatQueue {
  label = '';
  /** Queue operations waiting for a lazy chunk or a link, in submission order; null when nothing waits. */
  private backlog: Held[] | null = null;
  private readonly loads: Promise<unknown>[] = [];
  /** Resolves when the waiting operations have run. */
  waiting: Promise<void> | null = null;
  constructor(private readonly device: CompatDevice) {}

  /** Runs `op` now, or after the operations already waiting. */
  private inOrder(op: () => void): void {
    if (this.backlog) this.backlog.push(op);
    else op();
  }
  /**
   * Queues `op` behind the operations waiting for a lazy chunk and answers true, or answers false when nothing
   * waits. A resource's destroy() goes through here: WebGPU frees it once the work submitted before is done.
   */
  afterWaiting(op: () => void): boolean {
    this.backlog?.push(op);
    return !!this.backlog;
  }

  /** Holds everything the queue gets from now on until `load` settles. */
  private hold(load: Promise<unknown>): void {
    this.loads.push(load);
    this.backlog ??= [];
    this.waiting ??= this.drain();
  }

  /**
   * Runs the waiting operations, in order, once every load has finished; a failed load has lost the device, so they
   * are dropped. They run in tasks of about SLICE_MS each, a held submit resuming between commands outside a render
   * pass, and each task after the first starts once the GPU has run the one before (a fence polled without blocking).
   * Run in one task, a warm frame's held replay was ten-thousand-trees' longest task on ANGLE Direct3D 11 (3.5 s):
   * each read that waits for the GPU process in it (a CPU compute pass reading back, a framebuffer status) paid for all
   * the frame's GPU work queued before it (KB-QUALITY-WARMSERIAL1). The backlog stays in place until the last
   * operation has run, so whatever the queue gets meanwhile still runs after it.
   */
  private async drain(): Promise<void> {
    const backlog = this.backlog as Held[],
      d = this.device;
    let loaded = true,
      next = 0,
      current: HeldReplay | null = null;
    try {
      for (;;) {
        while (this.loads.length) await (this.loads.shift() as Promise<unknown>).catch(() => (loaded = false));
        if (!loaded || next >= backlog.length) break;
        const until = performance.now() + SLICE_MS;
        while (next < backlog.length && !this.loads.length) {
          const op = backlog[next];
          // An operation runs as on a queue with nothing waiting: what it asks the queue for runs at once.
          this.backlog = null;
          let done = true;
          try {
            if (typeof op === 'function') op();
            else done = this.replaySlice((current = op), until);
          } finally {
            const added = this.backlog as Held[] | null;
            this.backlog = backlog;
            if (added) for (const a of added) backlog.push(a);
          }
          if (!done) break;
          current = null;
          backlog[next++] = NOTHING;
          if (performance.now() >= until) break;
        }
        if (next < backlog.length && !this.loads.length) await gpuDone(d);
      }
    } finally {
      // A held submit stopped by a lost device gives its command buffers back and ends its replay.
      if (current) this.endReplay(current, false);
      this.backlog = null;
      this.waiting = null;
    }
  }

  /** Replays a held submit until `until`; true once all of it has replayed (then as replay() ends). */
  private replaySlice(h: HeldReplay, until: number): boolean {
    const d = this.device,
      list = h.list;
    if (!h.started) {
      h.started = true;
      d.objects.replaying++;
    }
    // A replay that throws is ended by drain() (its command buffers go back, nothing is shown), as replay() ends one.
    while (h.cb < list.length && !d.destroyed) {
      if (!d.replayer.resume(list[h.cb].ops, h.at, until)) return false;
      h.cb++;
      h.at.i = h.at.n = h.at.o = 0;
      if (h.cb < list.length && performance.now() >= until) return false;
    }
    this.endReplay(h, true);
    return true;
  }

  /** The end of a held submit's replay, as in replay(): the tapes go back, then (`shown`) presents and a flush. */
  private endReplay(h: HeldReplay, shown: boolean): void {
    if (!h.started) return;
    h.started = false;
    const d = this.device;
    for (const cb of h.list) cb.release?.();
    d.objects.replaying--;
    if (!shown) return;
    d.collect();
    d.flushPresents();
    if (!d.destroyed) d.gl.flush();
  }

  /**
   * False, after a validation error, when `uses` holds a destroyed buffer, texture or query set: WebGPU refuses such
   * work without running any of it, and the WebGL2 calls it would make on the deleted objects would leave GL errors that
   * the next allocation's check reads as its own.
   */
  private live(what: string, resource: Usable): boolean {
    if (!resource.released) return true;
    this.device.validationError(`${what} uses '${resource.label}', which is destroyed`);
    return false;
  }
  /** writeBuffer while waiting for a lazy chunk (a method: its closure would cost every write a context). */
  private writeAfter(buffer: CompatBuffer, offset: number, copy: Uint8Array): void {
    this.inOrder(() => buffer.write(offset, copy));
  }
  /** A byte view of all of `data`, made once per ArrayBuffer (writeBuffer passes its range to bufferSubData). */
  private bytesOf(data: ArrayBufferLike): Uint8Array {
    let bytes = this.byteViews.get(data);
    if (!bytes) this.byteViews.set(data, (bytes = new Uint8Array(data)));
    return bytes;
  }
  private readonly byteViews = new WeakMap<ArrayBufferLike, Uint8Array>();
  /** The command buffers of the submit being checked and replayed (reused; emptied after). */
  private readonly submitting: SubmitList = [];

  submit(
    buffers: Iterable<{
      ops: Tape;
      used?: boolean;
      compute?: boolean;
      readback?: boolean;
      label?: string;
      uses?: Uses;
      usesLength?: number;
      release?(): void;
    }>,
  ): void {
    const d = this.device;
    if (d.destroyed) return;
    const list = this.submitting;
    let count = 0;
    // An array (what a caller passes) is read by index: the iterator of a for-of is an object a submit.
    if (Array.isArray(buffers)) {
      for (let i = 0; i < buffers.length; i++) count = this.accept(list, count, buffers[i]);
    } else for (const cb of buffers) count = this.accept(list, count, cb);
    // A command buffer that uses a destroyed resource fails the whole submit (WebGPU: every command buffer is spent).
    let compute = false,
      readback = false;
    for (let i = 0; i < count; i++) {
      const cb = list[i],
        gone = cb.uses ? destroyedUse(cb.uses, cb.usesLength) : null;
      if (gone) {
        this.forget(list, count);
        d.validationError(`submit: command buffer '${cb.label ?? ''}' uses '${gone.label}', which is destroyed`);
        return;
      }
      compute ||= !!cb.compute;
      readback ||= !!cb.readback;
    }
    // What the commands need loads first; everything the queue gets meanwhile runs after, in order.
    const held = d.held;
    if (held && (held.render.length || held.compute.length)) this.hold(d.linksUsable(held));
    if (!d.computeRuntime && compute) this.hold(d.loadCompute());
    if (!d.readback && readback) this.hold(d.loadReadback());
    if (this.backlog) this.replayLater(list.slice(0, count));
    else this.replay(list, count);
    this.forget(list, count);
  }

  /** Adds `cb` to the submit's list unless it was submitted before (then a validation error); returns the new count. */
  private accept(list: SubmitList, count: number, cb: SubmitList[number]): number {
    if (cb.used) {
      this.device.validationError('A command buffer can be submitted once');
      return count;
    }
    cb.used = true;
    list[count] = cb;
    return count + 1;
  }

  /** Empties the submit's list (its length stays, so the next submit writes into the same array). */
  private forget(list: SubmitList, count: number): void {
    for (let i = 0; i < count; i++) list[i] = undefined as never;
  }

  /** submit() while waiting for a lazy chunk (a method: its closure would cost every submit a context). */
  private replayLater(list: SubmitList): void {
    this.backlog?.push({ list, cb: 0, at: { i: 0, n: 0, o: 0 }, started: false });
  }

  /** Replays the first `count` submitted command buffers in order, then shows the canvases they drew and flushes. */
  private replay(list: SubmitList, count: number): void {
    const d = this.device;
    d.objects.replaying++;
    try {
      for (let i = 0; i < count; i++) if (!d.destroyed) d.replayer.run(list[i].ops);
    } finally {
      // A command buffer replays once: its tape goes to the next encoder.
      for (let i = 0; i < count; i++) list[i].release?.();
      d.objects.replaying--;
    }
    d.collect();
    d.flushPresents();
    // WebGPU's submit hands the commands to the GPU; WebGL2 may hold them back until a later flush, so a query or
    // copy submitted ahead of more work would only become available once that work finished too.
    if (!d.destroyed) d.gl.flush();
  }

  writeBuffer(
    buffer: CompatBuffer,
    offset: number,
    data: BufferSource | SharedArrayBuffer,
    dataOffset = 0,
    size?: number,
  ): void {
    if (this.device.destroyed || !this.live('writeBuffer', buffer)) return;
    const view = ArrayBuffer.isView(data) ? data : null;
    const unit =
      view && 'BYTES_PER_ELEMENT' in view ? (view as unknown as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT : 1;
    const base = view ? view.byteOffset : 0,
      total = view ? view.byteLength : (data as ArrayBuffer).byteLength;
    const start = dataOffset * unit,
      length = size === undefined ? total - start : size * unit;
    if (start + length > total || length % 4 || offset % 4 || offset + length > buffer.size) {
      this.device.validationError(
        'writeBuffer: the range is outside the data or the buffer, or not a multiple of 4 bytes',
      );
      return;
    }
    const bytes = this.bytesOf(view ? view.buffer : (data as ArrayBuffer));
    if (this.backlog) this.writeAfter(buffer, offset, bytes.slice(base + start, base + start + length));
    else buffer.writeRange(offset, bytes, base + start, length);
  }

  writeTexture(
    destination: GPUTexelCopyTextureInfo,
    data: BufferSource | SharedArrayBuffer,
    layout: GPUTexelCopyBufferLayout,
    size: GPUExtent3D,
  ): void {
    const texture = destination.texture as unknown as CompatTexture;
    if (this.device.destroyed || !this.live('writeTexture', texture)) return;
    const view = ArrayBuffer.isView(data) ? data : new Uint8Array(data as ArrayBuffer);
    let bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    if (this.backlog) bytes = bytes.slice();
    const target = { ...destination };
    this.inOrder(() => writeTexture(this.device, target as never, bytes, layout, size));
  }

  copyExternalImageToTexture(
    source: GPUCopyExternalImageSourceInfo,
    destination: GPUCopyExternalImageDestInfo,
    size: GPUExtent3D,
  ): void {
    const texture = destination.texture as unknown as CompatTexture,
      what = 'copyExternalImageToTexture';
    if (this.device.destroyed || !this.live(what, texture)) return;
    this.inOrder(() => copyExternalImage(this.device, source, destination as never, size));
  }

  onSubmittedWorkDone(): Promise<undefined> {
    return this.device.idle().then(() => undefined);
  }
}

// writeBuffer copies its input before it returns (at once, or into a copy that waits its turn) and never changes it:
// the mark lets @margoengine/animation keep its uploaded-palette and morph weight caches on this queue as on the
// browser's own (known-bugs "Batch 132 audit: animation").
Object.defineProperty(CompatQueue.prototype.writeBuffer, Symbol.for('margoengine.writeBuffer.copiesInput'), {
  value: true,
});
