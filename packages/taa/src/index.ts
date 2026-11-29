/// <reference lib="esnext.disposable" preserve="true" />
import { temporalCameraSource } from '../../shared/temporal-camera.js';
import { SceneTarget, resolveMSAA, sceneTarget } from '../../shared/msaa.js';
import type { EngineKernel } from '@margoengine/core';
import {
  engineRuntime,
  type Engine,
  type EnginePlugin,
  type FrameGraph,
  type PassContext,
  type Mesh,
} from '@margoengine/core/extension';
import { invertMatrixStable } from '@margoengine/math/mat4';
import { meshTriangles } from '../../shared/mesh-source.js';
import { halton, jitterProjection } from './jitter.js';
import { relativeCamera, relativeState } from './relative.js';
import { Settle, settleDetect, settleResolve } from './settle.js';
import { premultipliedDetect, premultipliedPresent, premultipliedResolve } from './alpha.js';
import { premultipliedCanvas } from '../../shared/straight-display.js';
import {
  fullscreen,
  cameraVelocity,
  multisampledCameraVelocity,
  skySample,
  mixedSurface,
  nearestCopy as nearestCopyShader,
  nearestDepth as nearestDepthShader,
  objectVelocity,
  snapshot,
  resolve,
  stochasticResolve,
  reactiveResolve,
  varianceResolve,
  lockResolve,
  present,
} from './shader.js';
import { animationEntries, displacementGroup, opacityEntries, type CasterCutout } from '../../shared/caster.js';
import { MargoError } from '@margoengine/math/errors';
import { applyView, fromTarget, toTarget, viewLoadOp, viewRect, viewSize, ViewStates } from '../../shared/view-rect.js';
import { hiddenInTree } from '../../shared/visibility.js';
import { reactiveMasks } from '../../shared/reactive-mask.js';
import { compatTier, requireCompatTier } from '../../shared/compat.js';
export { halton, jitterProjection } from './jitter.js';
declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number; COPY_SRC: number; STORAGE: number; VERTEX: number };
declare const GPUTextureUsage: {
  RENDER_ATTACHMENT: number;
  TEXTURE_BINDING: number;
  STORAGE_BINDING: number;
  COPY_SRC: number;
  COPY_DST: number;
};
type Context = Extract<PassContext, { backend: 'webgpu' }>;
/** TAA settings, read every frame from `taa.options`; out of range throws RangeError before any GPU command. */
export interface TAAOptions {
  /** Share of the reprojected history in each frame, 0 <= w < 1 (0 disables accumulation). Default 0.9. */
  historyWeight?: number;
  /** Relative reversed-depth difference that rejects history, 0..1. Default 0.01. */
  depthThreshold?: number;
  /** Scene depth when another plugin replaces it, e.g. `() => dof.depthTexture`; sampleable and viewport-sized. */
  depth?: () => GPUTexture | undefined;
  /**
   * Motion vectors only, for effects such as `MotionBlur` that need them without anti-aliasing: no jitter, no capture of
   * the scene, no history and no resolve, so the picture stays the scene's own and `taa.velocity` has no `resolved`.
   * Needs `depth`. Fixed at construction. Default false.
   */
  velocityOnly?: boolean;
  /**
   * Keep history across surfaces cut by noise, such as `alphaHash` from `@margoengine/materials/alpha-hash`: a pixel
   * then shows the surface on one frame and what is behind it on the next, and the per-pixel depth rejection would
   * keep the two apart, leaving the grain. History is accepted over the 3x3 depth range instead, with the nearest
   * pixel's motion, at the price of a pixel of ghosting along moving edges. Default false.
   */
  stochastic?: boolean;
  /**
   * Reactive mask: a texture whose red channel, 0 to 1, tells TAA how far to distrust history at each pixel (1 keeps
   * none), so particles, blended glTF surfaces and splats that move without motion vectors leave no ghost trail. Draw
   * their coverage into it each frame; any size (read scaled to the view), float or unorm. Return undefined for a frame
   * with nothing reactive; the texture may change per frame. Masks other packages publish for the frame (Water's
   * `reactiveTexture`) are read without this option and combined with it by their maximum, so a scene wires nothing.
   */
  reactive?: () => GPUTexture | undefined;
  /**
   * How history is kept inside this frame's 3x3 neighbourhood: `'clamp'`, per axis to its min/max box in YCoCg, or
   * `'variance'`, clipped toward the centre of mean +- `clipGamma` standard deviations cut to that box, so one outlier
   * pixel no longer opens the box for a ghost. Fixed at construction. Default `'clamp'`.
   */
  rejection?: 'clamp' | 'variance';
  /** Standard deviations of the neighbourhood that `'variance'` keeps, 0.5 to 4, read every frame. Default 1.25. */
  clipGamma?: number;
  /**
   * Thin-feature locks: a pixel one pixel wide against its neighbours across x or y (a wire, a fence, a far edge) keeps
   * its history unclipped for the eight frames of the jitter cycle after it was last seen, so a feature the jitter
   * misses on some frames does not flash. Rejected history and reactive pixels drop the lock. Fixed at construction.
   * Default false.
   */
  locks?: boolean;
  /**
   * A step in TAA's present pass, such as `new Sharpen()` from `@margoengine/taa/sharpen`: it changes only the frame
   * shown, never the history. Fixed at construction. Default none.
   */
  present?: TAAPresent;
  /**
   * Settle a still view: with the camera and a pixel's surroundings unchanged for a whole jitter cycle (8 frames, each
   * phase's sample bit-equal to the one a cycle before), the pixel shows the mean of the next 8 phases and keeps it, so
   * the picture stops moving; any change hands the pixel back to the clamped history the same frame. Costs 32 bytes per
   * pixel (66 MB at 1920 x 1080). False keeps the per-frame resolve alone. Fixed at construction. Default true.
   */
  settle?: boolean;
}
/**
 * A step run in TAA's present pass ({@link TAAOptions.present}): `code` rewrites the present shader once per pipeline,
 * and `values` gives a 16-byte uniform, bound at group 0 binding 1, written every frame. `Sharpen` is one.
 */
export interface TAAPresent {
  /** The present shader with the step in it; binding 0 of `present` is TAA's resolved linear frame. */
  code(present: string): string;
  /** This frame's uniform, 4 floats; may throw RangeError for an invalid setting before any GPU command. */
  values(): Float32Array;
}
/** A drawable whose per-vertex motion TAA tracks: the `shadowPrimitives` contract of core and gltf/pbr meshes. */
export interface VelocityPrimitive extends CasterCutout {
  /** The source primitive: keys TAA's per-draw record; static PBR sources keep their CPU `vertices` on it. */
  primitive?: object;
  /** The mesh whose world matrix (current and previous) moves the primitive. */
  node: Mesh;
  /** Current vertex buffer: 24-byte core or 80-byte PBR vertices (PBR: STORAGE or COPY_SRC usage, or CPU vertices). */
  vertex: GPUBuffer;
  /** Byte offset of the primitive's first vertex in `vertex` (a deformer's shared buffer; a multiple of 256). Default 0. */
  vertexOffset?: number;
  /** Byte size of the primitive's vertices from `vertexOffset`. Default: the rest of `vertex`. */
  vertexSize?: number;
  /** Uint32 triangle indices. */
  index: GPUBuffer;
  /** Index count. */
  count: number;
  /** Vertex stride in bytes: 24 (core) or 80 (PBR). */
  stride: number;
  /** Base-colour texture for alpha masking (PBR). */
  alphaTexture?: GPUTextureView;
  /** Sampler of `alphaTexture`. */
  alphaSampler?: GPUSampler;
  /** Base-colour alpha factor. */
  alpha?: number;
  /** Alpha-mask cutoff, 0..1. Default 0 (nothing masked). */
  cutoff?: number;
  /** UV set of `alphaTexture`, 0 or 1. */
  texCoord?: number;
  /**
   * Instanced primitives (gltf\/pbr `PBRInstances`, also behind materials `createInstancedMesh`): each instance moves by
   * its own matrix now and last frame (TAA keeps last frame's rows on the GPU). A value without `upload` (another
   * instancing kind) keeps camera reprojection only.
   */
  instances?: unknown;
}
/** TAA's motion vectors and resolved frame ({@link TAA.velocity}), for effects such as `MotionBlur` (@margoengine/post). */
export interface TAAVelocity {
  /** `rg16float`: current minus previous position per pixel, in uv (0..1 across the viewport), written at frame-graph
   * order 9. Both frames' projections carry TAA's Halton jitter, so every vector also holds the jitter difference
   * `jitter`; subtract it for the scene's own motion. Replaced on resize and device restoration. */
  readonly texture: GPUTexture;
  /** Previous reversed depth of the moving surface, r32float; a negative value rejects history. */
  readonly expectedDepth: GPUTexture;
  /** This frame's jitter offset minus the previous frame's, in uv (x, y): the part of each vector that is not motion.
   * Zero on a frame without history (first frame, reset, resize). Updated in place every frame. */
  readonly jitter: Float32Array;
  /** The resolved frame TAA presented last (linear `rgba16float`, the frame graph's order 40); after order 40 it is this
   * frame's. History reads it next frame, so an effect that changes the picture after TAA writes elsewhere. Undefined
   * with `velocityOnly`, which resolves nothing. */
  readonly resolved?: GPUTexture;
}
/**
 * TAA's object velocity pass as handed to a {@link TAAVelocityPass}: draw with `targets`, `depthStencil` and `samples`,
 * reading `camera` (this frame's jittered view-projection, last frame's in the target, then the target's size and 1 when
 * there is history). One pass per view, each with its own `key`. Write `@location(0)` as `vec4f(velocity, z, 1)` with `z`
 * log2 of the expected depth where it is above 0, else 0: at 4x MSAA on the WebGL2 layer `targets[0]` is rgba16float,
 * `w` is the pixel's coverage (KB-TAA-COMPATEDGE1) and `z` tells a pixel that mixes surfaces (KB-TAA-COMPATEDGE2; 0
 * everywhere only weakens that test); an rg16float target drops `zw`.
 */
export interface TAAVelocityFrame {
  readonly context: Extract<PassContext, { backend: 'webgpu' }>;
  /** 36 floats: current view-projection, previous view-projection, width, height, history (1 or 0), 0. */
  readonly camera: Float32Array;
  /**
   * 36 floats: the same two view-projections relative to an origin O (this frame's eye, in float32), then O at 32 to 34
   * and 1 at 35 (0 where TAA could not build them: then the world matrices and O = 0). Project `world - O` with them for
   * the velocity, keeping `camera` for the `@invariant` clip position: a far-from-origin view rounds the world matrices'
   * translation differently each frame, which reads as motion on still surfaces (KB-SHOT-SUBVEL1).
   */
  readonly relative: Float32Array;
  /** The view's TAA: state kept for last frame (previous matrices, times) is kept per key. */
  readonly key: object;
  readonly targets: readonly GPUColorTargetState[];
  readonly depthStencil: GPUDepthStencilState;
  readonly samples: number;
}
/**
 * A drawer of its own motion, such as `RawShaders` from `@margoengine/shader/raw` for raw meshes that opt in: TAA calls
 * `drawVelocity` inside its object velocity pass every frame and `releaseVelocity` when a view's state goes.
 */
export interface TAAVelocityPass {
  drawVelocity(pass: GPURenderPassEncoder, frame: TAAVelocityFrame): void;
  releaseVelocity?(key: object): void;
}
/** What `taa.add` takes: a model exposing its primitives (a gltf/pbr `PBRModel`); dropped once `disposed` is true. */
export interface VelocitySource {
  /** Primitives read every frame (after skinning and morphing). */
  readonly shadowPrimitives: readonly VelocityPrimitive[];
  /** True once the source is disposed; TAA then forgets it. */
  readonly disposed?: boolean;
}
/** What TAA reads of a primitive's `instances` (gltf/pbr PBRInstances). */
interface InstanceRows {
  upload(device: GPUDevice): GPUBuffer;
  readonly count: number;
}
/** An instance buffer's rows this frame and a GPU copy of last frame's; `frame` is the frame the copy holds. */
interface InstanceHistory {
  current: GPUBuffer;
  previous: GPUBuffer;
  frame: number;
  count: number;
}
type MotionDraw = { r: Draw; p: VelocityPrimitive; rows?: InstanceHistory };
// gltf/pbr's instance rows (96 bytes: matrix columns, tint, UV scale and offset) at the colour pass's locations 5 to
// 10, and last frame's matrix columns at 11 to 14.
const instanceBuffers: GPUVertexBufferLayout[] = [
  {
    arrayStride: 96,
    stepMode: 'instance',
    attributes: [5, 6, 7, 8, 9, 10].map((shaderLocation, i) => ({
      shaderLocation,
      offset: i * 16,
      format: 'float32x4',
    })),
  },
  {
    arrayStride: 96,
    stepMode: 'instance',
    attributes: [11, 12, 13, 14].map((shaderLocation, i) => ({ shaderLocation, offset: i * 16, format: 'float32x4' })),
  },
];
interface Draw {
  uniform: GPUBuffer;
  /** What `uniform` holds: model, previous model, settings, alpha (and alpha UV rows). */
  values: Float32Array;
  /** The camera block its group binds. */
  camera: GPUBuffer;
  previous: Float32Array;
  vertices?: GPUBuffer;
  source?: GPUBuffer;
  snapshot?: GPUBindGroup;
  group: GPUBindGroup;
  pipeline: GPURenderPipeline;
  vertex: GPUBuffer;
  vertexOffset: number;
  vertexSize: number;
  alpha?: GPUTextureView;
  sampler?: GPUSampler;
  opacity?: VelocityPrimitive['opacity'];
  animation?: VelocityPrimitive['animation'];
  displacement?: VelocityPrimitive['displacement'];
  displaced?: GPUBindGroup;
  /**
   * Last frame's uniform block of a graph whose move reads it (a NodeMaterial positionNode changing over time), bound
   * beside the graph's own, and the bytes it holds next.
   */
  before?: { buffer: GPUBuffer; bytes: () => Uint8Array | undefined; last?: Uint8Array<ArrayBuffer> };
  clip?: GPUBuffer;
  frame: number;
}
/**
 * Temporal anti-aliasing: Halton (2,3) sub-pixel jitter, a velocity buffer (core meshes automatic, gltf/pbr models via
 * `taa.add`), depth-tested history reprojection with YCoCg neighbourhood clamping; resolves at frame-graph order 40.
 * `TAA.attach(engine, options)`; call `reset()` after a camera cut. WebGPU only.
 * @throws RangeError when an option is out of range; TypeError for an invalid velocity source or primitive (wrong
 * engine or stride, bad alpha transform, missing PBR alpha bindings or buffer usage).
 * @throws MargoError `'unsupported'` on a WebGL engine, `'disposed'` after `dispose()`, `'attached'` for a source of
 * another engine or one added twice, `'state'` when the camera is not invertible, the scene depth it needs is missing
 * or not sampleable, or `gpuState` is read before a frame.
 */
/** The maximum of several reactive masks: each drawn over the frame and read scaled to it as the resolve reads one
 * (texel min(uv x size, size - 1)), its red kept by a max blend. */
const combineMaskCode = /* wgsl */ `@group(0) @binding(0) var mask:texture_2d<f32>;
struct V{@builtin(position) p:vec4f,@location(0) uv:vec2f}
@vertex fn vs(@builtin(vertex_index) i:u32)->V{let u=vec2f(f32((i<<1u)&2u),f32(i&2u));return V(vec4f(u.x*2-1,1-u.y*2,0,1),u);}
@fragment fn fs(v:V)->@location(0) vec4f{let s=vec2f(textureDimensions(mask));return vec4f(clamp(textureLoad(mask,vec2i(min(v.uv*s,s-1)),0).r,0,1),0,0,1);}`;

/**
 * Temporal anti-aliasing plugin: resolves each frame against the previous frames and presents the result.
 * Configure it with `TAAOptions`.
 */
export class TAA implements EnginePlugin {
  readonly name = 'taa';
  private engine?: Engine;
  private device?: GPUDevice;
  private uniform?: GPUBuffer;
  private cameraPipeline?: GPURenderPipeline;
  private snapshotPipeline?: GPUComputePipeline;
  private resolvePipeline?: GPUComputePipeline;
  private presentPipeline?: GPURenderPipeline;
  private cameraBinding?: GPUBindGroupEntry;
  private captureTarget?: SceneTarget;
  private textures: GPUTexture[] = [];
  private scene?: GPUTexture;
  private depth?: GPUTexture;
  private velocityTarget?: GPUTexture;
  private expected?: GPUTexture;
  private histories: GPUTexture[] = [];
  private historyDepths: GPUTexture[] = [];
  // Each engine view keeps its whole temporal state (captures, history, jitter, object snapshots) in a TAA of its own,
  // released when the view is not drawn for a frame.
  private readonly views = new ViewStates<TAA>(
    () => {
      const view = new TAA(this.options);
      view.sources = this.sources;
      try {
        view.setup(this.engine!);
      } catch (error) {
        view.release();
        throw error;
      }
      return view;
    },
    (view) => view.release(),
  );
  private activeView?: TAA;
  private captureReady = false;
  private colorView?: GPUTextureView;
  private depthView?: GPUTextureView;
  private sampledDepth?: GPUTextureView;
  private velocityView?: GPUTextureView;
  private expectedView?: GPUTextureView;
  private original?: GPUTextureView;
  private cameraGroup?: GPUBindGroup;
  private resolveGroups: GPUBindGroup[] = [];
  private presentGroups: GPUBindGroup[] = [];
  /** The `present` step's uniform; made only when the option is set. */
  private presentUniform?: GPUBuffer;
  private depthSource?: GPUTexture;
  private motionViews: GPUTextureView[] = [];
  private motionResolve?: GPURenderPipeline;
  private motionGroup?: GPUBindGroup;
  private motionDepth?: GPUTextureView;
  /**
   * With coverage (KB-TAA-COMPATEDGE2): the depth TAA's history keeps, the layer's one-sample scene depth where a pixel's
   * object samples mix surfaces replaced by the depth of the nearest surface its motion took, as WebGPU's nearest sample
   * gives. `nearestPipelines[0]` copies the scene depth on a frame with no object draw, `[1]` corrects it.
   */
  private nearestPipelines: GPURenderPipeline[] = [];
  private nearestGroups: GPUBindGroup[] = [];
  private nearestView?: GPUTextureView;
  /**
   * 4x MSAA on the WebGL2 layer (KB-TAA-COMPATEDGE1): the layer reads a 4x texture's samples from its resolved copy, so
   * the motion resolve sees their mean. The camera pass then writes the 1x targets itself and object draws write a
   * coverage channel (rgba16float, `w` 1) into cleared 4x targets; the resolve divides by the coverage mean.
   */
  private coverage = false;
  /** The object velocity target's format: rgba16float with the coverage channel, else rg16float. */
  private motionFormat: GPUTextureFormat = 'rg16float';
  private objectPipelines = new Map<string, GPURenderPipeline>();
  private draws = new Map<Mesh, Map<object, Draw>>();
  private instanceHistories = new Map<InstanceRows, InstanceHistory>();
  /** The object velocity draws' shared camera block, and its rows. */
  private objectCamera?: GPUBuffer;
  /** Rows 0 to 39 as `TAAVelocityFrame.camera` names them, then 40 to 75 `TAAVelocityFrame.relative`. */
  private readonly cameraRows = new Float32Array(76);
  /** This frame's camera-relative matrices (relativeCamera), for the camera velocity and the object block. */
  private readonly relative = new Float32Array(36);
  private readonly relativeColumn = relativeState();
  /** The eye of the last resolved frame, in float64 as the camera holds it. */
  private readonly previousEye = new Float64Array(3);
  /** This frame's eye, kept until the frame is resolved. */
  private readonly eye = new Float64Array(3);
  private hasEye = false;
  private sources = new Set<VelocitySource | TAAVelocityPass>();
  private whiteTexture?: GPUTexture;
  private whiteView?: GPUTextureView;
  private whiteSampler?: GPUSampler;
  private readonly values = new Float32Array(56);
  private readonly jittered = new Float32Array(16);
  private readonly previous = new Float32Array(16);
  private readonly workspace = new Float64Array(52);
  // Halton offsets in uv of this frame and of the last resolved one; `vectors.jitter` is their difference.
  private readonly offset = new Float32Array(2);
  private readonly lastOffset = new Float32Array(2);
  private readonly vectors: {
    texture: GPUTexture;
    expectedDepth: GPUTexture;
    jitter: Float32Array;
    resolved?: GPUTexture;
  } = {
    texture: undefined!,
    expectedDepth: undefined!,
    jitter: new Float32Array(2),
  };
  private originalCamera?: Context['camera'];
  private cameraView?: Context['camera'];
  private frame = 0;
  private sample = 0;
  /** Frame updates seen (`advanceTime`); once there is one, the jitter phase follows them instead of the draws. */
  private steps = 0;
  private phase = 0;
  private clocked = false;
  /** A zero-delta update (a capture's render, a redraw) came since the last step: the next resolved frame steps. */
  private pending = false;
  private seconds = 0;
  private front = 0;
  private valid = false;
  private disposed = false;
  private projection = '';
  private format?: GPUTextureFormat;
  private samples = 0;
  /** Whether the resolve reads a reactive mask: from construction with `reactive`, else from the first frame a mask is
   * published (the shader is compiled for it then, and stays so). */
  private masked: boolean;
  /** Variance clipping and thin-feature locks, fixed at construction like the mask. */
  private readonly variance: boolean;
  private readonly locked: boolean;
  /** Thin-feature lock textures (r32float), read and written in turn like the histories. */
  private lockTextures: GPUTexture[] = [];
  /** Still-view settling (settle.ts); made with the histories unless `settle` is false. */
  private settle?: Settle;
  /** The unjittered camera of the last resolved frame: a still view has it again, bit for bit. */
  private readonly lastCamera = new Float32Array(16);
  constructor(readonly options: TAAOptions = {}) {
    this.validate();
    this.masked = !!options.reactive;
    this.variance = options.rejection === 'variance';
    this.locked = !!options.locks;
  }
  static attach(instance: EngineKernel, options: TAAOptions = {}): TAA {
    const effect = new TAA(options);
    engineRuntime(instance).use(effect);
    return effect;
  }
  private validate(): void {
    const o = this.options;
    if (
      !Number.isFinite(o.historyWeight ?? 0.9) ||
      (o.historyWeight ?? 0.9) < 0 ||
      (o.historyWeight ?? 0.9) >= 1 ||
      !Number.isFinite(o.depthThreshold ?? 0.01) ||
      (o.depthThreshold ?? 0.01) < 0 ||
      (o.depthThreshold ?? 0.01) > 1 ||
      (o.depth !== undefined && typeof o.depth !== 'function')
    )
      throw new RangeError(
        'Invalid TAA options; historyWeight must be in [0, 1), depthThreshold in [0, 1] and depth a function.',
      );
    if (o.reactive !== undefined && typeof o.reactive !== 'function')
      throw new TypeError('Invalid TAA reactive; pass a function that returns the mask texture.');
    if (o.rejection !== undefined && o.rejection !== 'clamp' && o.rejection !== 'variance')
      throw new TypeError("Invalid TAA rejection; pass 'clamp' or 'variance'.");
    const gamma = o.clipGamma ?? 1.25;
    if (!Number.isFinite(gamma) || gamma < 0.5 || gamma > 4)
      throw new RangeError('Invalid TAA clipGamma; pass a number from 0.5 to 4.');
    if (o.locks !== undefined && typeof o.locks !== 'boolean')
      throw new TypeError('Invalid TAA locks; pass true or false.');
    if (o.settle !== undefined && typeof o.settle !== 'boolean')
      throw new TypeError('Invalid TAA settle; pass true or false.');
    if (o.present !== undefined && (typeof o.present?.code !== 'function' || typeof o.present.values !== 'function'))
      throw new TypeError(
        'Invalid TAA present; pass a present step such as new Sharpen() from @margoengine/taa/sharpen.',
      );
    if (o.present && o.velocityOnly)
      throw new TypeError(
        'TAA velocityOnly presents nothing, so a present step has no effect; drop present or velocityOnly.',
      );
    // Checked here too, so a bad setting throws before this frame's first GPU command.
    o.present?.values();
    if (o.reactive && o.velocityOnly)
      throw new TypeError(
        'TAA velocityOnly resolves nothing, so a reactive mask has no effect; drop reactive or velocityOnly.',
      );
    if (o.stochastic !== undefined && typeof o.stochastic !== 'boolean')
      throw new TypeError('Invalid TAA stochastic; pass true or false.');
    if (o.velocityOnly !== undefined && typeof o.velocityOnly !== 'boolean')
      throw new TypeError('Invalid TAA velocityOnly; pass true or false.');
    if (o.velocityOnly && !o.depth)
      throw new TypeError(
        'TAA velocityOnly captures no scene depth; pass depth, e.g. () => stack.depthTexture from a PostStack.',
      );
  }
  /**
   * Draws `source`'s motion every frame: a model's primitives (a gltf/pbr `PBRModel`), or a {@link TAAVelocityPass} that
   * draws its own (`RawShaders`, for raw meshes with a `velocityEntry`). Returns a function that removes it.
   */
  add(source: VelocitySource | TAAVelocityPass): () => void {
    if (!this.disposed && typeof (source as TAAVelocityPass)?.drawVelocity === 'function') {
      const drawer = source as TAAVelocityPass;
      if (this.sources.has(drawer)) throw new MargoError('attached', 'Duplicate TAA source; add each source once');
      this.sources.add(drawer);
      this.reset();
      return () => {
        if (this.sources.delete(drawer))
          for (const view of [this, ...this.views.values()]) drawer.releaseVelocity?.(view);
        this.reset();
      };
    }
    if (
      this.disposed ||
      !source ||
      (source as VelocitySource).disposed ||
      !Array.isArray((source as VelocitySource).shadowPrimitives)
    )
      throw new TypeError(
        'Invalid TAA velocity source; pass a live object with a shadowPrimitives array to a TAA that is not disposed.',
      );
    if ((source as VelocitySource).shadowPrimitives.some((p) => p.node.engine !== this.engine))
      throw new MargoError('attached', 'TAA source belongs to another engine; use objects created by the same engine');
    if (this.sources.has(source)) throw new MargoError('attached', 'Duplicate TAA source; add each source once');
    this.sources.add(source);
    this.reset();
    return () => {
      this.sources.delete(source);
      this.reset();
    };
  }
  /** Discards history and restarts jitter for every view, or only the named engine view when viewId is supplied. */
  reset(viewId?: string): void {
    if (viewId !== undefined) {
      this.views.find(viewId)?.reset();
      return;
    }
    this.valid = false;
    this.sample = 0;
    for (const view of this.views.values()) view.reset();
  }
  private forView(c: Context): TAA {
    return (this.activeView = c.view && this.views.get(c)) ?? this;
  }
  onPreUpdate(delta: number): void {
    if (delta > 0) this.views.prune();
    this.advanceTime(delta);
  }
  /** Seconds on the jitter clock: the sum of the frame deltas its updates moved it by. */
  get time(): number {
    return this.seconds;
  }
  /** Back to time 0 and a fresh one's state, history dropped (GAP-FILM-RESET; `resetClocks` in `@margoengine/cutscene/seek`). */
  resetTime(): void {
    this.steps = this.phase = this.seconds = this.frame = this.front = 0;
    this.clocked = this.pending = false;
    this.reset();
  }
  /**
   * Moves the Halton jitter one phase on, and the clock by `delta` seconds: the CPU part of its frame update, which a
   * seek from `@margoengine/cutscene/seek` replays, so a cut lands on the jitter phase a continuous run has there. With
   * an update, the phase follows frame updates (a `reset()` restarts the history, not the phase); a TAA no update
   * reaches steps its phase at each resolved frame and restarts it at `reset()`. A `delta` of 0 is the same instant
   * drawn again (a Reflector, Refractor or CubeCamera capture renders the scene with one inside the frame), so it moves
   * nothing at once: the next resolved frame steps the phase if no timed update came first (KB-FILM-TAAPHASE1). The
   * history itself is view history: a cut starts it empty and the scene's prewarm settles it, to 1 level of 255 after
   * 53 frames at historyWeight 0.9 (docs/limits.md, class C).
   */
  advanceTime(delta: number): void {
    if (this.disposed) return;
    this.clocked = true;
    if (!(delta > 0)) {
      this.pending = true;
      return;
    }
    this.seconds += delta;
    this.phase = this.steps++ % 8;
    this.pending = false;
  }
  setup(engine: Engine): void {
    if (this.disposed || !engine.gpu)
      throw new MargoError(
        this.disposed ? 'disposed' : 'unsupported',
        'TAA requires WebGPU and a live effect; attach a new TAA to a WebGPU engine; see https://margoengine.com/errors#webgpu',
      );
    // 8-bit history loses the sub-level accumulation TAA exists for: 90% of pixels off by more than 2 levels on
    // the ldr tier (KB4278c, packages/webgl2-compat/test/tier-packages-browser.mjs).
    requireCompatTier(engine.gpu, 'TAA history', 'half-float');
    this.engine = engine;
    this.device = engine.gpu;
    this.uniform = this.device.createBuffer({ size: 224, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    // Renderers cache bind groups by resource identity; only restoration replaces this buffer.
    this.cameraBinding = { binding: 18, resource: { buffer: this.uniform, size: 64 } };
    const compute = (code: string) =>
      this.device!.createComputePipeline({
        layout: 'auto',
        compute: { module: this.device!.createShaderModule({ code }), entryPoint: 'main' },
      });
    this.snapshotPipeline = compute(snapshot);
    this.reset();
  }
  registerPasses(graph: FrameGraph): void {
    graph.add({
      name: 'taa:capture',
      order: -70,
      execute: (c) => {
        if (c.backend === 'webgpu') this.forView(c).capture(c);
      },
    });
    graph.add({
      name: 'taa:velocity',
      order: 9,
      execute: (c) => {
        if (c.backend === 'webgpu') {
          const view = this.forView(c);
          try {
            view.motion(c);
          } catch (error) {
            view.restoreCamera(c);
            view.reset();
            throw error;
          }
        }
      },
    });
    graph.add({
      name: 'taa:resolve',
      order: 40,
      execute: (c) => {
        if (c.backend === 'webgpu') this.forView(c).finish(c);
      },
    });
  }
  private capture(c: Context): void {
    this.validate();
    this.resize(c);
    const only = this.options.velocityOnly;
    if (!only) {
      this.original = c.color;
      this.captureTarget!.begin(c);
      const camera = c.camera === this.cameraView ? this.originalCamera! : c.camera;
      if (this.originalCamera !== camera || !this.cameraView)
        this.cameraView = Object.assign(Object.create(camera), {
          matrix: this.jittered,
          [temporalCameraSource]: camera,
        });
      this.originalCamera = camera;
    }
    try {
      const projection = [c.camera.fov, c.camera.near, c.camera.far, ...(viewRect(c) ?? [])].join(':');
      if (projection !== this.projection) {
        this.reset();
        this.projection = projection;
      }
      if (this.clocked) {
        if (this.pending) this.phase = this.steps++ % 8;
        this.pending = false;
        this.sample = this.phase;
      }
      if (!only) {
        const [width, height] = viewSize(c);
        jitterProjection(this.jittered, this.originalCamera!.matrix, this.sample, width, height);
        c.camera = this.cameraView!;
        // jitterProjection's NDC offset in uv; the velocity passes see it in both matrices only with history.
        this.offset[0] = (halton(this.sample + 1, 2) - 0.5) / c.width;
        this.offset[1] = (halton(this.sample + 1, 3) - 0.5) / c.height;
      }
      this.values.set(c.camera.matrix);
      // Both frames' matrices relative to this frame's eye, so a still surface far from the origin reads no motion
      // from float32 rounding (relative.ts, KB-SHOT-SUBVEL1); the camera velocity reconstructs and projects positions
      // relative to that eye.
      const position = (c.camera as { position?: ArrayLike<number> }).position;
      this.hasEye = position?.length === 3;
      if (this.hasEye) for (let i = 0; i < 3; i++) this.eye[i] = position![i];
      const [viewWidth, viewHeight] = viewSize(c),
        history = this.valid && !only;
      // After a reset the matrix may change at will (a new projection): nothing to hold this frame's against.
      if (!this.valid) this.relativeColumn.valid = false;
      relativeCamera(
        this.relative,
        this.relativeColumn,
        c.camera.matrix,
        this.hasEye ? this.eye : undefined,
        this.valid ? this.previous : c.camera.matrix,
        this.hasEye ? (this.valid ? this.previousEye : this.eye) : undefined,
        history
          ? [
              (2 * (this.lastOffset[0] - this.offset[0]) * c.width) / viewWidth,
              (-2 * (this.lastOffset[1] - this.offset[1]) * c.height) / viewHeight,
            ]
          : [0, 0],
      );
      this.values.set(this.relative.subarray(16, 32), 16);
      if (!invertMatrixStable(this.relative.subarray(0, 16), this.values.subarray(32, 48), this.workspace))
        throw new MargoError('state', 'Invalid TAA camera; give the camera a finite, invertible projection');
      toTarget(c, this.values, 16);
      fromTarget(c, this.values, 32);
      this.values.set(
        [
          this.options.historyWeight ?? 0.9,
          this.options.depthThreshold ?? 0.01,
          +this.valid,
          // Only variance clipping reads it; the clamp keeps the uniform it always wrote.
          this.variance ? (this.options.clipGamma ?? 1.25) : 0,
        ],
        48,
      );
      if (this.settle) {
        const m = this.originalCamera!.matrix,
          still = this.valid && this.lastCamera.every((x, i) => x === m[i]);
        this.settle.write(this.sample, still);
        this.lastCamera.set(m);
      }
      const jitter = this.vectors.jitter;
      jitter[0] = this.valid ? this.offset[0] - this.lastOffset[0] : 0;
      jitter[1] = this.valid ? this.offset[1] - this.lastOffset[1] : 0;
      // The resolve fetches history by the motion alone (shader.ts `offset`, KB-TAA-CLAMP1).
      this.values[52] = jitter[0];
      this.values[53] = jitter[1];
      c.device.queue.writeBuffer(this.uniform!, 0, this.values as Float32Array<ArrayBuffer>);
      if (only) return;
      // Core uploads its frame before extension passes; use the jittered matrix through an existing shader binding.
      c.shader =
        '@group(0) @binding(18) var<uniform> taaCamera:mat4x4f;\n' +
        c.shader.replace('o.clip=frame.camera*p', 'o.clip=taaCamera*p');
      c.bindings.push(this.cameraBinding!);
    } catch (error) {
      this.restoreCamera(c);
      this.reset();
      throw error;
    }
  }
  private restoreCamera(c: Context): void {
    if (c.camera === this.cameraView) c.camera = this.originalCamera!;
  }
  private resize(c: Context): void {
    const only = this.options.velocityOnly,
      samples = c.descriptor.multisample?.count ?? 4;
    if (
      this.captureReady &&
      this.velocityTarget?.width === c.width &&
      this.velocityTarget.height === c.height &&
      this.format === c.format &&
      this.premultiplied === premultipliedCanvas(this.engine) &&
      (only || this.depth?.format === c.descriptor.depthStencil!.format) &&
      this.samples === samples
    )
      return;
    this.captureReady = false;
    this.captureTarget?.dispose();
    for (const t of this.textures) t.destroy();
    this.settle?.destroy();
    this.settle = undefined;
    this.textures = [];
    this.histories = [];
    this.historyDepths = [];
    this.lockTextures = [];
    this.format = c.format;
    this.samples = samples;
    this.premultiplied = premultipliedCanvas(this.engine);
    this.coverage = samples === 4 && compatTier(c.device) === 'webgl2';
    this.motionFormat = this.coverage ? 'rgba16float' : 'rg16float';
    // Unorm canvas shaders write sRGB themselves; sRGB attachments and floating-point HDR targets supply linear samples.
    const manualSRGB = +(c.format === 'rgba8unorm' || c.format === 'bgra8unorm');
    this.manualSRGB = manualSRGB;
    if (!only) this.buildResolve(c.device, false);
    const texture = (format: GPUTextureFormat, usage: number) => {
      const t = c.device.createTexture({
        size: [c.width, c.height],
        format,
        usage: usage | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
      });
      this.textures.push(t);
      return t;
    };
    if (!only) {
      this.scene = texture(c.format, GPUTextureUsage.RENDER_ATTACHMENT);
      this.depth = texture(c.descriptor.depthStencil!.format, GPUTextureUsage.RENDER_ATTACHMENT);
    }
    this.velocityTarget = texture('rg16float', GPUTextureUsage.RENDER_ATTACHMENT);
    this.expected = texture('r32float', GPUTextureUsage.RENDER_ATTACHMENT);
    if (!only) {
      for (let i = 0; i < 2; i++) {
        this.histories.push(texture('rgba16float', GPUTextureUsage.STORAGE_BINDING));
        // On a premultiplied canvas the second channel holds the reactive mask's history (./alpha.ts).
        const depths = this.premultiplied ? 'rg32float' : 'r32float';
        this.historyDepths.push(texture(depths, GPUTextureUsage.STORAGE_BINDING));
        if (this.locked) this.lockTextures.push(texture('r32float', GPUTextureUsage.STORAGE_BINDING));
      }
      if (this.options.settle ?? true) {
        const size = [c.width, c.height] as const,
          detect = this.premultiplied ? premultipliedDetect(settleDetect) : settleDetect;
        this.settle = new Settle(c.device, size, size, 8, detect);
        this.settle.bind(this.resolvePipeline!);
      }
      this.captureTarget = new SceneTarget(c.device, this.scene!, this.depth!, samples);
      this.colorView = this.scene!.createView();
      this.depthView = this.depth!.createView();
    }
    this.velocityView = this.velocityTarget.createView();
    this.expectedView = this.expected.createView();
    this.motionViews = [];
    this.nearestPipelines = [];
    this.nearestGroups = [];
    this.nearestView = undefined;
    this.motionResolve = undefined;
    this.motionGroup = undefined;
    this.motionDepth = undefined;
    const cameraModule = c.device.createShaderModule({
      code: samples === 4 && !this.coverage ? multisampledCameraVelocity : cameraVelocity,
    });
    this.cameraPipeline = c.device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: cameraModule, entryPoint: 'vertex' },
      fragment: {
        module: cameraModule,
        entryPoint: 'fragment',
        targets: [{ format: 'rg16float' }, { format: 'r32float' }],
      },
      multisample: this.coverage ? undefined : c.descriptor.multisample,
    });
    if (samples === 4) {
      for (const format of [this.motionFormat, 'r32float'] as GPUTextureFormat[]) {
        const t = c.device.createTexture({
          size: [c.width, c.height],
          format,
          sampleCount: 4,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
        this.textures.push(t);
        this.motionViews.push(t.createView());
      }
      // With coverage the 4x targets hold only object samples (velocity, log2 depth, 1) over a cleared 0, so their mean
      // is c x (object, log2 depth, 1) for coverage c; a pixel no object covers keeps what the camera pass wrote
      // (`discard`). That is exact for one moving surface per pixel; a pixel whose samples hold surfaces of clearly
      // different depths is no candidate for the resolve's nearest surface (mixedGap, KB-TAA-COMPATEDGE2).
      const module = c.device.createShaderModule({
        code: this.coverage
          ? fullscreen +
            `
@group(0) @binding(0) var velocity:texture_multisampled_2d<f32>;
@group(0) @binding(1) var expected:texture_multisampled_2d<f32>;
struct Motion {@location(0) velocity:vec2f,@location(1) depth:f32}
${mixedSurface}
@fragment fn fragment(i:Fullscreen)->Motion {let p=vec2i(i.clip.xy);let s=surface(p);if(s.z==-2){discard;}
 var o:Motion;o.velocity=s.xy;o.depth=s.z;
 if(s.w>0){o.depth=-1;var near=s.z;let last=vec2i(textureDimensions(velocity))-1;for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){
  let n=surface(clamp(p+vec2i(x,y),vec2i(0),last));if(n.w==0&&n.z>near&&n.z<=1){near=n.z;o.velocity=n.xy;o.depth=n.z;}}}}return o;}`
          : fullscreen +
            `
@group(0) @binding(0) var velocity:texture_multisampled_2d<f32>;
@group(0) @binding(1) var expected:texture_multisampled_2d<f32>;
@group(0) @binding(2) var depth:texture_depth_multisampled_2d;
struct Motion {@location(0) velocity:vec2f,@location(1) depth:f32}
@fragment fn fragment(i:Fullscreen)->Motion {let p=vec2i(i.clip.xy);var sample=0;var nearest=textureLoad(depth,p,0);
 for(var n=1;n<4;n++){let d=textureLoad(depth,p,n);if(d>nearest){nearest=d;sample=n;}}
 var o:Motion;o.velocity=textureLoad(velocity,p,sample).xy;o.depth=textureLoad(expected,p,sample).r;if(o.depth==${skySample}){o.depth=0;}return o;}`,
      });
      this.motionResolve = c.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rg16float' }, { format: 'r32float' }] },
      });
      if (this.coverage && !only) {
        const target = c.device.createTexture({
          size: [c.width, c.height],
          format: 'depth32float',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
        this.textures.push(target);
        this.nearestView = target.createView();
        this.nearestPipelines = [nearestCopyShader, nearestDepthShader].map((code) => {
          const module = c.device.createShaderModule({ code });
          return c.device.createRenderPipeline({
            layout: 'auto',
            vertex: { module, entryPoint: 'vertex' },
            fragment: { module, entryPoint: 'fragment', targets: [] },
            depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
          });
        });
      }
    }
    if (!only) {
      const step = this.options.present;
      const shown = this.premultiplied ? premultipliedPresent(present) : present;
      const module = c.device.createShaderModule({ code: step ? step.code(shown) : shown });
      if (step && !this.presentUniform)
        this.presentUniform = c.device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
      this.presentPipeline = c.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: c.format }], constants: { manualSRGB } },
        multisample: c.descriptor.multisample,
      });
      this.presentGroups = this.histories.map((t) =>
        c.device.createBindGroup({
          layout: this.presentPipeline!.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: t.createView() },
            ...(this.presentUniform ? [{ binding: 1, resource: { buffer: this.presentUniform } }] : []),
          ],
        }),
      );
    }
    this.depthSource = undefined;
    this.reset();
    this.captureReady = true;
  }
  private motion(c: Context): void {
    resolveMSAA(c);
    // The scene drew into TAA's own capture: its depth. Else a given `depth`, else the depth of the capture the scene
    // drew into (a standalone Tonemap begins after TAA, at order -50), just resolved to one sample.
    const depth =
      this.captureTarget && c.depth === this.captureTarget.depth
        ? this.depth
        : (this.options.depth?.() ?? sceneTarget(c)?.resolvedDepth);
    if (
      !depth ||
      depth.width !== c.width ||
      depth.height !== c.height ||
      depth.sampleCount !== 1 ||
      !(depth.usage & GPUTextureUsage.TEXTURE_BINDING) ||
      !depth.format.startsWith('depth')
    )
      throw new MargoError(
        'state',
        'TAA needs the current sampleable single-sample scene depth; provide options.depth for an HDR/SSAO capture',
      );
    // This frame's masks: the option's and every one published on the pass context for this encoder and view (Water's,
    // drawn at order 4, before this pass at 9). The first mask compiles the resolve for masks (KB-WATER-TAASMEAR1).
    const only = this.options.velocityOnly,
      given = only ? undefined : this.options.reactive?.();
    if (
      given &&
      (!(given.usage & GPUTextureUsage.TEXTURE_BINDING) ||
        given.dimension !== '2d' ||
        /depth|stencil|int/.test(given.format))
    )
      throw new MargoError(
        'state',
        'Invalid TAA reactive mask; return a 2D float or unorm texture with TEXTURE_BINDING usage, e.g. r8unorm',
      );
    const masks = only ? [] : [...(given ? [given] : []), ...reactiveMasks(c)];
    if (masks.length && !this.masked) {
      this.masked = true;
      this.buildResolve(c.device);
      this.depthSource = undefined;
    }
    if (this.masked) {
      const mask = masks.length > 1 ? this.combineMasks(c, masks) : masks[0];
      if (mask !== this.reactiveSource) {
        this.reactiveSource = mask;
        this.depthSource = undefined;
      }
    }
    if (depth !== this.depthSource) {
      this.sampledDepth = depth.createView({ aspect: 'depth-only' });
      // Each resource at the binding of its place; an undefined place (no reactive mask) is left out.
      const group = (
        p: GPUComputePipeline | GPURenderPipeline,
        resources: (GPUTextureView | GPUBufferBinding | undefined)[],
      ) =>
        c.device.createBindGroup({
          layout: p.getBindGroupLayout(0),
          entries: resources.flatMap((resource, binding) => (resource ? [{ binding, resource }] : [])),
        });
      this.cameraGroup = group(this.cameraPipeline!, [{ buffer: this.uniform! }, this.sampledDepth]);
      this.nearestGroups = this.nearestPipelines.map((p, i) =>
        group(p, i ? [...this.motionViews, this.sampledDepth] : [undefined, undefined, this.sampledDepth]),
      );
      if (!this.options.velocityOnly)
        this.resolveGroups = [0, 1].map((i) =>
          group(this.resolvePipeline!, [
            { buffer: this.uniform! },
            this.colorView!,
            this.velocityView!,
            this.expectedView!,
            this.nearestView ?? this.sampledDepth!,
            this.histories[i].createView(),
            this.historyDepths[i].createView(),
            this.histories[1 - i].createView(),
            this.historyDepths[1 - i].createView(),
            this.masked ? this.reactiveView(c.device) : undefined,
            ...(this.locked ? [this.lockTextures[i].createView(), this.lockTextures[1 - i].createView()] : []),
          ]),
        );
      this.depthSource = depth;
    }
    const views =
      this.motionViews.length && !this.coverage ? this.motionViews : [this.velocityView!, this.expectedView!];
    const attachments = views.map((view) => ({ view, loadOp: 'clear' as const, storeOp: 'store' as const }));
    const camera = c.encoder.beginRenderPass({ colorAttachments: attachments });
    applyView(camera, c);
    camera.setPipeline(this.cameraPipeline!);
    camera.setBindGroup(0, this.cameraGroup!);
    camera.draw(3);
    camera.end();
    // Every object draw's camera rows: this frame's matrix, the previous one (into the target) and the size and history
    // flag, written once a frame.
    this.objectCamera ??= c.device.createBuffer({
      label: 'TAA object camera',
      size: 304,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const block = this.cameraRows;
    block.set(c.camera.matrix);
    block.set(this.valid ? this.previous : c.camera.matrix, 16);
    toTarget(c, block, 16);
    block[32] = c.width;
    block[33] = c.height;
    block[34] = +this.valid;
    const rect = viewRect(c);
    block.set(rect ? [rect[2] / c.width, rect[3] / c.height, rect[0] / c.width, rect[1] / c.height] : [1, 1, 0, 0], 36);
    // The same two matrices relative to this frame's eye, and the eye (TAAVelocityFrame.relative).
    block.set(this.relative, 40);
    toTarget(c, block, 56);
    c.device.queue.writeBuffer(this.objectCamera, 0, block as Float32Array<ArrayBuffer>);
    const pending: MotionDraw[] = [],
      submitted = new Map<Mesh, Set<object>>(),
      draw = (primitive: VelocityPrimitive) => {
        const key = primitive.primitive ?? primitive.index;
        let indices = submitted.get(primitive.node);
        if (indices?.has(key)) return;
        if (!indices) {
          indices = new Set();
          submitted.set(primitive.node, indices);
        }
        indices.add(key);
        this.drawMotion(c, primitive, pending);
      };
    for (const mesh of this.engine!.meshes.values()) {
      const triangles = meshTriangles(mesh);
      if (triangles?.kind === 'core' && this.engine!.store.visible[mesh.id]) {
        const buffers = this.engine!.geometryBuffers(triangles.geometry)!;
        draw({ node: mesh, ...buffers, count: triangles.geometry.indices.length, stride: 24 });
      } else if (triangles?.kind === 'pbr') for (const primitive of triangles.source.shadowPrimitives) draw(primitive);
    }
    const drawers: TAAVelocityPass[] = [];
    for (const source of this.sources) {
      if ('drawVelocity' in source) {
        drawers.push(source);
        continue;
      }
      if (source.disposed) {
        this.sources.delete(source);
        continue;
      }
      for (const primitive of source.shadowPrimitives) draw(primitive);
    }
    const drew = pending.length > 0 || drawers.length > 0;
    this.flushMotion(c, pending, drawers);
    // With coverage and no object draw, the camera pass's 1x targets are already the frame's motion.
    if (this.motionViews.length && (drew || !this.coverage)) {
      const depth = sceneTarget(c)?.depthSource;
      if (!depth)
        throw new MargoError(
          'state',
          'TAA velocityOnly at 4x MSAA reads the scene target; draw through a PostStack, or set its samples to 1',
        );
      if (this.motionDepth !== depth) {
        this.motionGroup = c.device.createBindGroup({
          layout: this.motionResolve!.getBindGroupLayout(0),
          entries: [...this.motionViews, ...(this.coverage ? [] : [depth])].map((resource, binding) => ({
            binding,
            resource,
          })),
        });
        this.motionDepth = depth;
      }
      const pass = c.encoder.beginRenderPass({
        colorAttachments: [this.velocityView!, this.expectedView!].map((view) => ({
          view,
          loadOp: this.coverage ? 'load' : 'clear',
          storeOp: 'store',
        })),
      });
      pass.setPipeline(this.motionResolve!);
      pass.setBindGroup(0, this.motionGroup!);
      pass.draw(3);
      pass.end();
    }
    if (this.nearestView) {
      const pass = c.encoder.beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: {
            view: this.nearestView,
            depthLoadOp: 'clear',
            depthClearValue: 0,
            depthStoreOp: 'store',
          },
        }),
        corrected = +drew;
      pass.setPipeline(this.nearestPipelines[corrected]);
      pass.setBindGroup(0, this.nearestGroups[corrected]);
      pass.draw(3);
      pass.end();
    }
    for (const [mesh, records] of this.draws)
      for (const [index, r] of records)
        if (r.frame !== this.frame) {
          r.uniform.destroy();
          r.vertices?.destroy();
          r.source?.destroy();
          r.before?.buffer.destroy();
          records.delete(index);
          if (!records.size) this.draws.delete(mesh);
        }
  }
  /** The resolve pipeline for the options and mask state; `rebind` also rebinds the settle groups to it. */
  private buildResolve(device: GPUDevice, rebind = true): void {
    this.resolvePipeline = device.createComputePipeline({
      layout: 'auto',
      compute: {
        module: device.createShaderModule({ code: this.resolveCode() }),
        entryPoint: 'main',
        constants: { manualSRGB: this.manualSRGB },
      },
    });
    if (rebind) this.settle?.bind(this.resolvePipeline);
  }
  private manualSRGB = 0;
  /** The canvas takes premultiplied colour (`TransparentCanvas`): history carries alpha (./alpha.ts). */
  private premultiplied = false;
  /** Several masks in one frame (a sea and a river, or the option's and Water's): their maximum, in a mask of the
   * frame's size that TAA owns, each read scaled to it as the resolve reads one. */
  private combineMasks(c: Context, masks: GPUTexture[]): GPUTexture {
    if (this.combined?.width !== c.width || this.combined.height !== c.height) {
      this.combined?.destroy();
      this.combined = c.device.createTexture({
        label: 'TAA combined reactive mask',
        size: [c.width, c.height],
        format: 'r8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.combinedView = this.combined.createView();
    }
    if (!this.combinePipeline) {
      const module = c.device.createShaderModule({ code: combineMaskCode }),
        max = { operation: 'max', srcFactor: 'one', dstFactor: 'one' } as const;
      this.combinePipeline = c.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'r8unorm', blend: { color: max, alpha: max } }] },
      });
    }
    const pass = c.encoder.beginRenderPass({
      colorAttachments: [{ view: this.combinedView!, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
    });
    pass.setPipeline(this.combinePipeline);
    for (const mask of masks) {
      let group = this.combineGroups.get(mask);
      if (!group) {
        group = c.device.createBindGroup({
          layout: this.combinePipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: mask.createView() }],
        });
        this.combineGroups.set(mask, group);
      }
      pass.setBindGroup(0, group);
      pass.draw(3);
    }
    pass.end();
    // Only this frame's masks keep a group: a resized publisher's old texture goes with its group.
    for (const mask of this.combineGroups.keys()) if (!masks.includes(mask)) this.combineGroups.delete(mask);
    return this.combined;
  }
  private combined?: GPUTexture;
  private combinedView?: GPUTextureView;
  private combinePipeline?: GPURenderPipeline;
  private readonly combineGroups = new Map<GPUTexture, GPUBindGroup>();
  /** The resolve shader for these options: stochastic rejection and the reactive mask are compiled in only when asked for. */
  private resolveCode(): string {
    const code = this.options.stochastic ? stochasticResolve() : resolve;
    const masked = this.masked ? reactiveResolve(code) : code,
      clipped = this.variance ? varianceResolve(masked) : masked;
    const locked = this.locked ? lockResolve(clipped) : clipped;
    const settled = (this.options.settle ?? true) ? settleResolve(locked, 'p', 'vec2i(size)-1') : locked;
    return this.premultiplied ? premultipliedResolve(settled) : settled;
  }
  /** This frame's reactive mask, or a 1 by 1 black one (nothing reactive). */
  private reactiveView(device: GPUDevice): GPUTextureView {
    if (this.reactiveSource) return this.reactiveSource.createView();
    if (!this.blackView) {
      this.blackTexture = device.createTexture({
        size: [1, 1],
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });
      this.blackView = this.blackTexture.createView();
    }
    return this.blackView;
  }
  private reactiveSource?: GPUTexture;
  private blackTexture?: GPUTexture;
  private blackView?: GPUTextureView;
  /** The mask of a primitive without one (a materials mesh with no map): opaque, as the shadow passes read it. */
  private white(device: GPUDevice): GPUTextureView {
    if (!this.whiteView) {
      this.whiteTexture = device.createTexture({
        size: [1, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: this.whiteTexture },
        new Uint8Array(4).fill(255),
        { bytesPerRow: 4 },
        [1, 1],
      );
      this.whiteView = this.whiteTexture.createView();
      this.whiteSampler = device.createSampler();
    }
    return this.whiteView;
  }
  private drawMotion(c: Context, p: VelocityPrimitive, out: MotionDraw[]): void {
    const rows = p.instances as InstanceRows | undefined;
    // An instancing kind without its rows on the GPU keeps camera reprojection.
    if (rows && typeof rows.upload !== 'function') return;
    if (rows && !rows.count) return;
    p.node.check();
    if (p.node.engine !== this.engine || ![24, 80].includes(p.stride))
      throw new TypeError('Invalid TAA velocity primitive; use a mesh of this engine with stride 24 or 80');
    if (hiddenInTree(this.engine!.store, p.node.id)) return;
    const transform = p.alphaTransform;
    if (
      transform &&
      (!(transform instanceof Float32Array) ||
        transform.length !== 8 ||
        transform.some((value) => !Number.isFinite(value)) ||
        p.stride !== 80)
    )
      throw new TypeError(
        'Invalid TAA alpha transform; set it to a Float32Array of 8 finite numbers on a primitive with stride 80.',
      );
    const { opacity, animation, surfaceClip: clip } = p,
      displacement = p.displacement,
      graph = displacement?.velocity,
      // A move that reads the graph's uniforms runs again on last frame's.
      before =
        displacement?.move?.some((line) => line.includes('ndu.')) && displacement.program ? displacement : undefined;
    if (rows && p.stride !== 80)
      throw new TypeError('Invalid TAA instanced primitive; use a PBR primitive with stride 80');
    if ((opacity || animation || displacement || clip) && p.stride !== 80)
      throw new TypeError(
        'Invalid TAA opacity map, UV animation, displacement or clip; use it on a primitive with stride 80.',
      );
    const pbr = p.stride === 80,
      solid = pbr && p.vertexAlpha === false,
      key =
        (rows ? 'i:' : '') +
        p.stride +
        ':' +
        !!transform +
        ':' +
        !!opacity +
        ':' +
        solid +
        ':' +
        (displacement?.key ?? !!displacement) +
        ':' +
        !!clip +
        ':' +
        !!animation +
        ':' +
        c.descriptor.depthStencil!.format +
        ':' +
        c.descriptor.multisample?.count +
        ':' +
        this.motionFormat;
    let pipeline = this.objectPipelines.get(key);
    if (!pipeline) {
      const module = c.device.createShaderModule({
        code: objectVelocity(
          pbr,
          !!transform,
          !!opacity,
          solid,
          !!displacement,
          !!clip,
          graph,
          before && { move: before.move!, binding: before.program!.next },
          !!animation,
          !!rows,
        ),
      });
      pipeline = c.device.createRenderPipeline({
        layout: 'auto',
        vertex: {
          module,
          entryPoint: 'vertex',
          buffers: [
            {
              arrayStride: p.stride,
              attributes: pbr
                ? [
                    { shaderLocation: 0, offset: 0, format: 'float32x4' },
                    { shaderLocation: 1, offset: 48, format: 'float32x4' },
                    { shaderLocation: 2, offset: 64, format: 'float32x4' },
                    ...(displacement ? [{ shaderLocation: 3, offset: 16, format: 'float32x4' as const }] : []),
                  ]
                : [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
            },
            // This frame's instance rows (the colour pass's layout), then last frame's matrix columns.
            ...(rows ? instanceBuffers : []),
          ],
        },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: this.motionFormat }, { format: 'r32float' }] },
        primitive: { cullMode: 'none' },
        depthStencil: { format: c.descriptor.depthStencil!.format, depthWriteEnabled: false, depthCompare: 'equal' },
        multisample: c.descriptor.multisample,
      });
      this.objectPipelines.set(key, pipeline);
    }
    const identity = p.primitive ?? p.index,
      offset = p.vertexOffset ?? 0,
      size = p.vertexSize ?? p.vertex.size - offset;
    let records = this.draws.get(p.node);
    if (!records) {
      records = new Map();
      this.draws.set(p.node, records);
    }
    let r = records.get(identity);
    if (
      !r ||
      !r.group ||
      r.camera !== this.objectCamera ||
      r.pipeline !== pipeline ||
      r.vertex !== p.vertex ||
      r.vertexOffset !== offset ||
      r.vertexSize !== size ||
      r.alpha !== p.alphaTexture ||
      r.sampler !== p.alphaSampler ||
      r.opacity !== opacity ||
      r.animation !== animation ||
      r.displacement !== displacement ||
      r.clip !== clip?.buffer
    ) {
      r?.uniform.destroy();
      r?.vertices?.destroy();
      r?.source?.destroy();
      r?.before?.buffer.destroy();
      // A block's const: a closure over the function's variable would cost a context on every draw (see shadows).
      const made = pipeline;
      const uniform = c.device.createBuffer({
        size: transform ? 192 : 160,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      r = {
        uniform,
        values: new Float32Array(transform ? 48 : 40),
        camera: this.objectCamera!,
        previous: p.node.matrix.slice(),
        group: undefined!,
        pipeline,
        vertex: p.vertex,
        vertexOffset: offset,
        vertexSize: size,
        alpha: p.alphaTexture,
        sampler: p.alphaSampler,
        opacity,
        animation,
        displacement,
        displaced: undefined,
        clip: clip?.buffer,
        frame: -2,
      };
      records.set(identity, r);
      // A graph whose move reads its uniforms binds last frame's beside them.
      if (before) {
        // The graph's entries upload its block first, so its bytes give the size.
        const entries = before.entries(),
          bytes = () => before.program!.buffers.get(c.device)?.bytes,
          buffer = c.device.createBuffer({
            size: bytes()?.length ?? 16,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
          });
        r.before = { buffer, bytes };
        r.displaced = c.device.createBindGroup({
          layout: made.getBindGroupLayout(1),
          entries: [...entries, { binding: before.program!.next, resource: { buffer } }],
        });
      } else r.displaced = displacementGroup(c.device, () => made.getBindGroupLayout(1), displacement);
      if (pbr) {
        if (size > c.device.limits.maxStorageBufferBindingSize)
          throw new TypeError('TAA PBR source needs a storage-sized vertex buffer');
        // A whole buffer binds as before; a deformer's shared buffer binds the primitive's range.
        let source: GPUBufferBinding =
          offset || size !== p.vertex.size ? { buffer: p.vertex, offset, size } : { buffer: p.vertex };
        if (p.vertex.usage !== undefined && !(p.vertex.usage & GPUBufferUsage.STORAGE)) {
          const primitive = p.primitive as { vertices?: Float32Array; deformed?: GPUBuffer } | undefined,
            vertices = primitive?.vertices;
          if (
            !(p.vertex.usage & GPUBufferUsage.COPY_SRC) &&
            (primitive?.deformed === p.vertex || !(vertices instanceof Float32Array) || vertices.byteLength !== size)
          )
            throw new TypeError(
              'TAA deformed sources require STORAGE or COPY_SRC; static PBR sources need retained CPU vertices',
            );
          r.source = c.device.createBuffer({
            size,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
          });
          if (!(p.vertex.usage & GPUBufferUsage.COPY_SRC))
            c.device.queue.writeBuffer(r.source, 0, vertices as Float32Array<ArrayBuffer>);
          source = { buffer: r.source };
        }
        r.vertices = c.device.createBuffer({ size, usage: GPUBufferUsage.STORAGE });
        r.snapshot = c.device.createBindGroup({
          layout: this.snapshotPipeline!.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: source },
            { binding: 1, resource: { buffer: r.vertices } },
          ],
        });
      }
      const white = pbr && !(p.alphaTexture && p.alphaSampler) ? this.white(c.device) : undefined;
      r.group = c.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniform } },
          { binding: 4, resource: { buffer: this.objectCamera! } },
          ...(pbr
            ? [
                { binding: 1, resource: { buffer: r.vertices! } },
                { binding: 2, resource: p.alphaTexture ?? white! },
                { binding: 3, resource: p.alphaSampler ?? this.whiteSampler! },
                ...(opacity ? opacityEntries(opacity, 5) : []),
                ...(animation ? animationEntries(animation, 9) : []),
                ...(clip ? [{ binding: 8, resource: clip }] : []),
              ]
            : []),
        ],
      });
    }
    // The camera rows live in the frame's one camera block (writeCamera); a mesh's own block changes only when it moves
    // or its alpha settings do, so a still mesh writes nothing.
    const v = r.values,
      consecutive = +(r.frame === this.frame - 1);
    let changed = r.frame < 0;
    const put = (at: number, value: number) => {
      if (v[at] !== Math.fround(value)) {
        v[at] = value;
        changed = true;
      }
    };
    const model = p.node.matrix;
    for (let i = 0; i < 16; i++) {
      put(i, model[i]);
      put(16 + i, r.previous[i]);
    }
    put(34, consecutive);
    put(36, p.alpha ?? 1);
    put(37, p.cutoff ?? 0);
    put(38, p.texCoord ?? 0);
    if (transform) for (let i = 0; i < 8; i++) put(40 + i, transform[i]);
    if (changed) c.device.queue.writeBuffer(r.uniform, 0, v as Float32Array<ArrayBuffer>);
    if (r.source && p.vertex.usage & GPUBufferUsage.COPY_SRC)
      c.encoder.copyBufferToBuffer(p.vertex, offset, r.source, 0, size);
    // Last frame's block goes up before the draw; this frame's (the colour pass uploaded it) is kept for the next.
    const now = r.before?.bytes();
    if (now) {
      c.device.queue.writeBuffer(r.before!.buffer, 0, r.before!.last ?? (now as Uint8Array<ArrayBuffer>));
      (r.before!.last ??= new Uint8Array(now.length)).set(now);
    }
    r.previous.set(p.node.matrix);
    r.frame = this.frame;
    out.push({ r, p, ...(rows ? { rows: this.instanceRows(c, rows) } : {}) });
  }
  /**
   * The instance rows of `rows` this frame and last frame. Last frame's are a GPU copy TAA takes after each motion
   * pass (flushMotion); rows with no copy from the frame before (first frame, a skipped frame, a new buffer) start
   * from this frame's, so they add no instance motion.
   */
  private instanceRows(c: Context, rows: InstanceRows): InstanceHistory {
    const current = rows.upload(c.device);
    let h = this.instanceHistories.get(rows);
    if (!h || h.current !== current) {
      h?.previous.destroy();
      h = {
        current,
        previous: c.device.createBuffer({ size: current.size, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }),
        frame: -2,
        count: 0,
      };
      this.instanceHistories.set(rows, h);
    }
    if (h.frame !== this.frame - 1 && h.frame !== this.frame) {
      c.encoder.copyBufferToBuffer(current, 0, h.previous, 0, current.size);
      h.frame = this.frame - 1;
    }
    h.count = rows.count;
    return h;
  }
  /**
   * Draws the frame's object velocities in one render pass, then takes every PBR snapshot (this frame's vertices, read
   * as the previous ones next frame) in one compute pass: each draw reads its own snapshot buffer, so taking them all
   * after all draws is the same as after each.
   */
  private flushMotion(c: Context, draws: MotionDraw[], drawers: TAAVelocityPass[]): void {
    if (!draws.length && !drawers.length) return;
    const pass = c.encoder.beginRenderPass({
      // With coverage the camera pass wrote the 1x targets, so the 4x ones start cleared (coverage 0) here.
      colorAttachments: (this.motionViews.length ? this.motionViews : [this.velocityView!, this.expectedView!]).map(
        (view) => ({ view, loadOp: this.coverage ? 'clear' : 'load', storeOp: 'store' }),
      ),
      depthStencilAttachment: {
        view: c.depth,
        depthReadOnly: true,
        ...(c.descriptor.depthStencil!.format.includes('stencil') ? { stencilReadOnly: true } : {}),
      },
    });
    applyView(pass, c);
    for (const { r, p, rows } of draws) {
      pass.setPipeline(r.pipeline);
      pass.setBindGroup(0, r.group);
      if (r.displaced) pass.setBindGroup(1, r.displaced);
      pass.setVertexBuffer(0, p.vertex, r.vertexOffset || undefined);
      if (rows) {
        pass.setVertexBuffer(1, rows.current);
        pass.setVertexBuffer(2, rows.previous);
      }
      pass.setIndexBuffer(p.index, 'uint32');
      pass.drawIndexed(p.count, rows?.count);
    }
    if (drawers.length) {
      const frame: TAAVelocityFrame = {
        context: c,
        camera: this.cameraRows.subarray(0, 36),
        relative: this.cameraRows.subarray(40, 76),
        key: this,
        targets: [{ format: this.motionFormat }, { format: 'r32float' }],
        depthStencil: { format: c.descriptor.depthStencil!.format, depthWriteEnabled: false, depthCompare: 'equal' },
        samples: c.descriptor.multisample?.count ?? 1,
      };
      for (const drawer of drawers) drawer.drawVelocity(pass, frame);
    }
    pass.end();
    // This frame's instance rows become next frame's previous ones, once per instance buffer.
    for (const { rows } of draws)
      if (rows && rows.frame !== this.frame) {
        c.encoder.copyBufferToBuffer(rows.current, 0, rows.previous, 0, rows.current.size);
        rows.frame = this.frame;
      }
    // Instance buffers no primitive drew last frame or this one (removed, disposed or replaced) free their copy.
    for (const [key, h] of this.instanceHistories)
      if (h.frame < this.frame - 1) {
        h.previous.destroy();
        this.instanceHistories.delete(key);
      }
    if (!draws.some(({ r }) => r.snapshot)) return;
    const copy = c.encoder.beginComputePass();
    copy.setPipeline(this.snapshotPipeline!);
    for (const { r } of draws)
      if (r.snapshot) {
        copy.setBindGroup(0, r.snapshot);
        copy.dispatchWorkgroups(Math.ceil(r.vertexSize / 16 / 256));
      }
    copy.end();
  }
  private finish(c: Context): void {
    try {
      const only = this.options.velocityOnly;
      if (!only) {
        this.captureTarget!.resolve(c.encoder, true);
        this.settle?.run(c.encoder, this.colorView!);
        const compute = c.encoder.beginComputePass();
        compute.setPipeline(this.resolvePipeline!);
        compute.setBindGroup(0, this.resolveGroups[this.front]);
        if (this.settle) compute.setBindGroup(1, this.settle.group(this.front));
        compute.dispatchWorkgroups(Math.ceil(c.width / 8), Math.ceil(c.height / 8));
        compute.end();
        const next = 1 - this.front;
        if (this.presentUniform) c.device.queue.writeBuffer(this.presentUniform, 0, this.options.present!.values());
        const pass = c.encoder.beginRenderPass({
          colorAttachments: [{ view: this.original!, loadOp: viewLoadOp(c, 'clear'), storeOp: 'store' }],
        });
        applyView(pass, c);
        pass.setPipeline(this.presentPipeline!);
        pass.setBindGroup(0, this.presentGroups[next]);
        pass.draw(3);
        pass.end();
        this.front = next;
      }
      this.previous.set(c.camera.matrix);
      this.previousEye.set(this.eye);
      this.lastOffset.set(this.offset);
      this.valid = true;
      this.frame++;
      this.sample = (this.sample + 1) % 8;
      if (!only) this.captureTarget!.restore(c);
    } catch (error) {
      this.reset();
      throw error;
    } finally {
      this.restoreCamera(c);
    }
  }
  /** The velocity texture with its jitter offset and the resolved frame ({@link TAAVelocity}); undefined before the
   * first resolved frame and after disposal. One object, updated in place. */
  get velocity(): TAAVelocity | undefined {
    if (this.activeView) return this.activeView.velocity;
    const only = this.options.velocityOnly;
    if (!this.velocityTarget || (!only && !this.histories.length) || !this.frame) return undefined;
    this.vectors.texture = this.velocityTarget;
    this.vectors.expectedDepth = this.expected!;
    this.vectors.resolved = only ? undefined : this.histories[this.front];
    return this.vectors;
  }
  /**
   * The reactive mask the last resolve read (red 0 to 1): the `reactive` option's, one another package published for
   * the frame (a flame's or smoke's coverage, Water's waves) or, with several, their maximum in a mask TAA owns; at
   * the size it was drawn. Undefined while the frame had none. Read it after a frame and before the next, for example
   * as a shot tool AOV of what is drawn over the scene's surfaces (`@margoengine/headless/look` T6 `over`).
   */
  get reactiveMask(): GPUTexture | undefined {
    if (this.activeView) return this.activeView.reactiveMask;
    return this.masked ? this.reactiveSource : undefined;
  }
  get gpuState(): { velocity: GPUTexture; history: GPUTexture; depth: GPUTexture } {
    if (this.activeView) return this.activeView.gpuState;
    if (this.options.velocityOnly)
      throw new MargoError('state', 'TAA velocityOnly keeps no history; read taa.velocity for the motion vectors');
    if (!this.velocityTarget || !this.histories.length)
      throw new MargoError('state', 'TAA is not rendered; render a frame first');
    return {
      velocity: this.velocityTarget,
      history: this.histories[this.front],
      depth: this.historyDepths[this.front],
    };
  }
  private release(): void {
    this.views.clear();
    this.activeView = undefined;
    this.captureReady = false;
    this.motionViews = [];
    this.nearestPipelines = [];
    this.nearestGroups = [];
    this.nearestView = undefined;
    this.motionResolve = undefined;
    this.motionGroup = undefined;
    this.motionDepth = undefined;
    this.captureTarget?.dispose();
    this.captureTarget = undefined;
    this.whiteTexture?.destroy();
    this.whiteTexture = this.whiteView = this.whiteSampler = undefined;
    this.blackTexture?.destroy();
    this.blackTexture = this.blackView = this.reactiveSource = undefined;
    this.combined?.destroy();
    this.combined = this.combinedView = this.combinePipeline = undefined;
    this.combineGroups.clear();
    for (const t of this.textures) t.destroy();
    this.settle?.destroy();
    this.settle = undefined;
    for (const records of this.draws.values())
      for (const r of records.values()) {
        r.uniform.destroy();
        r.vertices?.destroy();
        r.source?.destroy();
        r.before?.buffer.destroy();
      }
    for (const source of this.sources) if ('drawVelocity' in source) source.releaseVelocity?.(this);
    this.uniform?.destroy();
    this.presentUniform?.destroy();
    this.presentUniform = undefined;
    this.objectCamera?.destroy();
    this.objectCamera = undefined;
    this.textures = [];
    this.histories = [];
    this.historyDepths = [];
    this.draws.clear();
    for (const h of this.instanceHistories.values()) h.previous.destroy();
    this.instanceHistories.clear();
    this.objectPipelines.clear();
    this.scene = this.depth = this.velocityTarget = this.expected = undefined;
    this.uniform = undefined;
    this.cameraBinding = undefined;
    this.depthSource = undefined;
    this.cameraPipeline = this.presentPipeline = undefined;
    this.snapshotPipeline = this.resolvePipeline = undefined;
    this.cameraGroup = undefined;
    this.resolveGroups = [];
    this.presentGroups = [];
    this.colorView =
      this.depthView =
      this.sampledDepth =
      this.velocityView =
      this.expectedView =
      this.original =
        undefined;
    this.originalCamera = this.cameraView = undefined;
    this.format = undefined;
    this.frame = this.front = 0;
    this.reset();
  }
  onDeviceRestored(engine: Engine): void {
    if (this.disposed) return;
    this.release();
    try {
      this.setup(engine);
    } catch (error) {
      // A restored device can land on a lower tier (KB4278c); the effect leaves the engine instead of failing every frame.
      this.dispose();
      throw error;
    }
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.engine?.sceneOf(this)?.removePlugin(this.name);
    this.release();
    this.sources.clear();
    this.engine = this.device = undefined;
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
  destroy(): void {
    this.dispose();
  }
}
