/// <reference lib="esnext.disposable" preserve="true" />
import type { EngineKernel, Mesh as MeshHandle } from '@margoengine/core';
import {
  engineRuntime,
  type meshRuntime,
  type Engine,
  type EnginePlugin,
  type FrameGraph,
  type PassContext,
  type Mesh,
  type Camera,
  type Vec3,
} from '@margoengine/core/extension';
import { preset } from '../../shared/preset.js';
import { instancedDepth } from '../../shared/instances.js';
import { displacedDepth } from '../../shared/displacement.js';
import { shadowPrimitivesInto, coreReceives, unshadowedCore, receiverNormal } from '../../shared/shadow-source.js';
import { viewMatrix } from '../../shared/view.js';
import { geometrySurface, meshSource, meshTriangles, type MeshSource } from '../../shared/mesh-source.js';
import { sectionState } from '../../shared/section.js';
import { finiteVector } from '@margoengine/math/validate';
import { MargoError } from '@margoengine/math/errors';
import { cascadeSplits, fitCascades } from './cascades.js';
import {
  shadowSampling,
  checkSoft,
  jitterTurn,
  shadowDepth,
  nearestDepth,
  effectEntries,
  effectsRevised,
  rebindEffects,
  moveEffects,
  validEffects,
  SUN_LIGHT_SIZE,
  type ShadowEffect,
  type ShadowEffectFrame,
  type ShadowFilter,
  type ShadowFilterEffect,
} from './shader.js';
import { hiddenInTree } from '../../shared/visibility.js';
import { CasterGroups, isCasterGroup } from '../../shared/shadow-group.js';
import { compatibilityLevel, compatTier, loadCompatRoute } from '../../shared/compat.js';
import { hypot, hypotOf, hypotTerms } from '../../shared/hypot.js';
import {
  casterBuffers,
  casterPipeline,
  casterRuntime,
  nodeRecords,
  depthPassDescriptor,
  clippedDepth,
  displacementGroup,
  drawCaster,
  opacityDepth,
  opacityEntries,
  animatedDepth,
  animationEntries,
  solidVertexDepth,
  staleCaster,
} from '../../shared/caster.js';
export { cascadeSplits, fitCascades } from './cascades.js';
export { SUN_LIGHT_SIZE } from './shader.js';
export type {
  ShadowEffect,
  ShadowEffectFrame,
  ShadowEffectMap,
  ShadowFilter,
  ShadowFilterEffect,
} from './shader.js';
declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number; COPY_SRC: number; STORAGE: number };
declare const GPUTextureUsage: {
  RENDER_ATTACHMENT: number;
  TEXTURE_BINDING: number;
  COPY_SRC: number;
  COPY_DST: number;
};
// Receivers bind every map as a '2d-array' view. A device without core-features-and-limits (the compatibility level,
// the WebGL2 layer) binds a texture only as the view dimension it was made for, '2d' by default for one layer (one cascade
// with `bounds`), so there each map says so; full-level devices get the descriptors they always did.
const arrayBinding = (device: GPUDevice) =>
  device.features?.has('core-features-and-limits') === false
    ? ({ textureBindingViewDimension: '2d-array' } as const)
    : undefined;
/** The WebGPU pass context a custom caster's `drawShadow` receives (`ShadowContext.context`). */
type ShadowPassContext = Extract<PassContext, { backend: 'webgpu' }>;
/** Directional shadow settings, read every frame from `shadows.options`; invalid values throw RangeError or TypeError. */
export interface ShadowOptions {
  /**
   * Map size in texels (default 2048): one integer of 16 or more for a square map, or `[width, height]`, each a power of
   * two from 16, up to the device's `maxTextureDimension2D`. Memory is two `depth32float` arrays of width × height ×
   * one layer per cascade (2048 square with four cascades: 128 MiB). Cascades and `bounds` cover a square light-space
   * region, so a non-square map gives its axes different texel sizes; a `frustum` spreads the map over its own
   * extents. Live: a new size reallocates the maps next frame (only then).
   */
  resolution?: number | readonly [number, number];
  /**
   * Farthest shadowed distance from the camera, world units, > 0. Default 500, or 20 times the camera's distance to its
   * target when that is farther. When unset and every caster is a core mesh, a model or mesh with no skin, morph
   * targets or displacement (an instanced one by the union of its instances' boxes), or a node that draws nothing,
   * cascades tighten to the casters' bounds.
   */
  distance?: number;
  /** Cascade split blend, 0 (uniform) to 1 (logarithmic). Default 0.5. */
  lambda?: number;
  /**
   * Light size for the `'soft'` filter's penumbra width, 0 or more: the penumbra's world width per world unit between
   * blocker and receiver, the tangent of the light's angular radius. Default {@link SUN_LIGHT_SIZE} (0.00465, the sun's
   * 0.2666 degrees); larger for a light wider than the sun, such as an overcast sky or a window.
   */
  lightSize?: number;
  /** The `'soft'` filter's comparison taps per lit pixel, a whole number from 1 to 128. Default 32. Live. */
  samples?: number;
  /**
   * The `'soft'` filter's blocker-search reads per lit pixel, a whole number from 1 to 128. Default 16; fewer give
   * noisier penumbrae. Live.
   */
  blockerSamples?: number;
  /**
   * The `'soft'` filter's focus: the blocker-to-receiver distance, world units, 0 or more, at which the penumbra is
   * sharpest; it widens with the distance from there either way. Default 0: sharpest where a caster touches the
   * receiver, as a real area light. Live.
   */
  focus?: number;
  /**
   * Turns the `'soft'` filter's per-pixel noise by a golden-ratio step each frame (`time` moving), so frames that are
   * averaged (temporal antialiasing, a shot's motion-blur sub-frames, accumulation) integrate a new tap pattern each
   * and the penumbra converges instead of keeping one frame's grain (KB-LOOK-TV-PENUMBRA1). A still frame (delta 0)
   * keeps its pattern, and `resetTime` and a seek replay give the same patterns again. Default true; false gives the
   * same pattern every frame. Live.
   */
  jitter?: boolean;
  /**
   * Extra constant depth bias, as a fraction of the map's depth range, 0 or more. Default 0. Every receiver already
   * compares one texel nearer the light, with the texel's world size, so any model scale works without it.
   */
  bias?: number;
  /**
   * Extra receiver offset along its normal, world units, 0 or more. Default 0. Every receiver already moves a quarter
   * texel along its normal, with the texel's world size, so any model scale works without it.
   */
  normalBias?: number;
  /**
   * World units each cascade extends towards the light for off-screen casters, 0 or more. Unset: as far as the
   * farthest caster when every caster's bounds are known (see `distance`), else 100.
   */
  casterMargin?: number;
  /** Fixed world-space caster and receiver bounds, rendered in one camera-independent map. */
  bounds?: { min: Vec3; max: Vec3; points?: readonly Vec3[] };
  /**
   * An explicit orthographic shadow camera in place of the cascades (`distance`) and `bounds`, as Crocotile's light
   * shadow camera: one camera-independent map. It sits at `position` and looks along the engine's light direction with
   * world +Y up (+Z when the light is within about 8 degrees of vertical); `left`/`right` and `bottom`/`top` are its
   * view extents around `position`, `near`/`far` distances in front of it along the light. Casters and receivers
   * outside that box get no shadow. Give `bounds` or `frustum`, not both; edits take effect next frame. Requires finite
   * `left < right`, `bottom < top` and `near < far` (near may be negative).
   */
  frustum?: { position: Vec3; left: number; right: number; top: number; bottom: number; near: number; far: number };
  /**
   * Edge filter (default `'soft'`). `'soft'` is PCSS: penumbrae widen with blocker distance and `lightSize`,
   * `blockerSamples` reads and `samples` comparison taps per lit pixel. `'pcf'` takes four hardware comparison taps (an edge about
   * three texels wide, `lightSize` unused): the light and phone quality tiers use it. `'hard'` takes one. Read when
   * receiver shaders are built. A {@link ShadowFilterEffect} (`varianceFilter` from `@margoengine/shadows/vsm`) replaces
   * the named filters; fixed at construction.
   */
  filter?: ShadowFilter | ShadowFilterEffect<ShadowPassContext>;
  /**
   * Cascades, 1 to 4 (default 4). Fewer cascades render fewer depth passes per frame and cover `distance` with coarser
   * texels; the phone quality tier uses 2. Ignored with `bounds` or `frustum` (always one map). Live: a new count
   * reallocates the maps next frame (only then).
   */
  cascades?: number;
  /**
   * Frames between updates of each cascade, near to far, such as `[1, 1, 2, 4]`: a whole number of 1 or more per
   * cascade, and a missing one means 1. A held cascade keeps its last map and matrix, so far shadows lag by up to that
   * many frames and cost less. Any change that marks the map stale redraws every cascade. Default every cascade every frame.
   */
  cadence?: readonly number[];
  /**
   * Coloured shadows (default false): light through a caster added with `tint`, or through a source's `tintPrimitives`
   * (gltf/pbr transmissive and blended primitives), takes the caster's colour instead of being blocked. Adds an
   * `rgba8unorm` and a `depth32float` array of the map's size and two texture bindings on every receiver; those casters
   * redraw every frame, twice. Fixed at construction. Off, the receivers' shaders and the frame are unchanged.
   */
  colored?: boolean;
  /**
   * What else shapes the sun, each a {@link ShadowEffect}: `cloudShadows` and `lightPattern` from
   * `@margoengine/shadows/light-function`, for example. Each adds its bindings to every receiver. Fixed at construction.
   * Default none: the receivers' shaders and the frame are then unchanged.
   */
  effects?: readonly ShadowEffect<ShadowPassContext>[];
  /**
   * A floating origin (`FloatingOrigin` from `@margoengine/cameras/origin`) for scenes far from world zero: cascade
   * and `bounds` centres snap to whole texels of float64 world space instead of local space, so a rebase by any shift
   * leaves every shadow edge on the same world texels (without it, each rebase that is not a whole number of texels
   * moves the edges by up to half a texel). `bounds` and `frustum` stay local, as every other position is. Fixed at
   * construction. Default none: the fit is as it was, bit for bit.
   */
  floatingOrigin?: ShadowOrigin;
}
/**
 * What `ShadowOptions.floatingOrigin` takes: the float64 world point at local zero and its rebase event. A
 * `FloatingOrigin` from `@margoengine/cameras/origin` fits as is.
 */
export interface ShadowOrigin {
  /** Float64 world position of local [0, 0, 0]. */
  readonly origin: ArrayLike<number>;
  /** Calls `listener` after each rebase with the new origin second; returns an unsubscribe. */
  onRebase(listener: (shift: ArrayLike<number>, origin: ArrayLike<number>) => void): () => void;
}
/** What a custom `ShadowSource.drawShadow` receives for one cascade. Borrowed: use it synchronously. */
export interface ShadowContext {
  /** The frame's WebGPU pass context. */
  context: ShadowPassContext;
  /** The open depth-only pass of this cascade. */
  pass: GPURenderPassEncoder;
  /** The cascade's light view-projection matrix (16 floats, column-major). */
  matrix: Float32Array;
  /** Cascade index, 0-3. */
  cascade: number;
}
/**
 * What a custom `ShadowSource.prepareShadow` receives once per shadow frame, before any cascade's depth pass opens.
 * Borrowed: use it synchronously.
 */
export interface ShadowPrepareContext {
  /** The frame's WebGPU pass context; no pass is open on its encoder, so compute passes can be recorded. */
  context: ShadowPassContext;
  /** Every cascade's light view-projection matrix, 16 floats each (column-major), cascade 0 first. */
  matrices: Float32Array;
  /** Cascades drawn this frame, 1-4: the source's `drawShadow` is called once for each. */
  cascades: number;
}
/** One drawable shadow caster (the contract gltf/pbr models, materials meshes and terrain expose as `shadowPrimitives`). */
export interface ShadowPrimitive {
  /** Linear RGB of the light it lets through; `transmission` from `@margoengine/shadows/transmission` reads it. */
  transmits?: readonly number[];
  /**
   * True when the source also lists this caster in `tintPrimitives` (gltf/ghost's fading shell): a `Shadows` with
   * `colored` draws it there alone, as a smooth share of the light, and leaves it out of the depth map; without
   * `colored` it casts here (hashed). Default false.
   */
  tinted?: boolean;
  /** Identity of the primitive's cached draw (default: its index buffer). */
  primitive?: object;
  /** The mesh whose world matrix, visibility and engine the caster follows. */
  node: Mesh;
  /** Vertex buffer: 24-byte core or 80-byte PBR vertices. */
  vertex: GPUBuffer;
  /** Byte offset of the caster's first vertex in `vertex` (a deformer's shared buffer). Default 0. */
  vertexOffset?: number;
  /** Uint32 indices. */
  index: GPUBuffer;
  /** Index count. */
  count: number;
  /** Vertex stride in bytes: 24 (core) or 80 (PBR). */
  stride: number;
  /** Index topology; omitted for triangle casters. Wireframe casters supply triangle-edge line indices. */
  topology?: 'triangle-list' | 'line-list';
  /** Base-colour texture for alpha-masked casters. */
  alphaTexture?: GPUTextureView;
  /** Sampler of `alphaTexture`. */
  alphaSampler?: GPUSampler;
  /** Base-colour alpha factor. */
  alpha?: number;
  /** Alpha-mask cutoff, 0..1. Default 0 (nothing masked). */
  cutoff?: number;
  /** UV set of `alphaTexture`, 0 or 1. */
  texCoord?: number /** Two packed vec4 affine rows applied after UV selection. */;
  alphaTransform?: Float32Array;
  instances?: { readonly count: number; upload(device: GPUDevice): GPUBuffer };
  /**
   * Planes that clip this caster (materials `clippingPlanes`): a uniform of up to 6 world planes in the scene
   * `section` binding's layout. A scene's `section` binding takes precedence over it.
   */
  clip?: GPUBufferBinding;
  /** True when `clip` may cut in the rasterizer: a union of planes on a device with 'clip-distances'. */
  clipHardware?: boolean;
  /** Vertex displacement along the normal (materials `displacementMap`, 80-byte vertices): bound at group 1. */
  displacement?: import('../../shared/caster.js').CasterDisplacement;
  /**
   * Opacity map of the cut-out (materials `alphaMap`, 80-byte vertices): its green channel, through UV rows 0 and 1 of
   * `buffer` (the materials feature uniform), multiplies the alpha `cutoff` tests. Such a caster redraws every frame.
   */
  opacity?: { readonly buffer: GPUBuffer; readonly view: GPUTextureView; readonly sampler: GPUSampler };
  /**
   * Moving UVs of the cut-out (VRMC_materials_mtoon 1.0 UV animation, PBR vertices; shared/caster.js `animationCode`):
   * the alpha map is read at the animated UV in place of `alphaTransform`'s, as the colour pass reads it.
   */
  animation?: { readonly buffer: GPUBuffer; readonly view: GPUTextureView; readonly sampler: GPUSampler };
  /** False keeps vertex alpha out of the cut-out, as the colour pass does (materials `vertexColors: false`). Default true. */
  vertexAlpha?: boolean;
  /**
   * Cuts against hashed noise instead of `cutoff` (materials `alphaHash()`: its record's `castHashed`, the caster edit
   * shared/alpha-hash.js `hashedDepth`), so a caster at 30% opacity keeps about 30% of its shadow texels and its shadow
   * fades with it. The material carries the edit, so a scene without `alphaHash` bundles no hash WGSL. Used only while
   * `cutoff` is above 0. Default none.
   */
  hashed?: (code: string) => string;
  /** Skinned, morphed, instanced, or deformed casters redraw every frame. Unset casters are cached while they stay put. */
  dynamic?: boolean;
}
/** A caster of `ShadowSource.tintPrimitives`: the light it lets through. */
export interface TintedShadowPrimitive extends ShadowPrimitive {
  /** Linear RGB, each 0 to 1, that multiplies the light behind the caster. */
  tint: readonly number[];
}
/**
 * Anything `shadows.add` takes besides a core mesh: a gltf/pbr model, materials mesh, `Terrain`, `ScatterInstances`, or
 * a custom caster with `drawShadow`. It needs `shadowPrimitives` or `drawShadow`.
 */
export interface ShadowSource {
  /** Casters drawn by the standard depth pipeline, read every shadow frame. */
  shadowPrimitives?: readonly ShadowPrimitive[];
  /** Bumped by a static source when its casters change, so the cached still map re-renders. */
  shadowVersion?: number;
  /** Custom depth drawing for one cascade. */
  drawShadow?(context: ShadowContext): void;
  /**
   * Called once per frame before this source's `drawShadow` calls, with every cascade's matrix: GPU work that the
   * cascades share (scatter culls its instances per cascade here). Not called on frames this source draws nothing.
   */
  prepareShadow?(context: ShadowPrepareContext): void;
  /**
   * Casters that tint light instead of blocking it, read every frame when the `Shadows` has `colored`. gltf/pbr models
   * give their transmissive and blended primitives here.
   */
  tintPrimitives?: readonly TintedShadowPrimitive[];
  /** Lets the source receive shadows (patches its shader); returns the remover. */
  addLighting?(effect: Shadows): () => void;
  /** True once disposed; such a source is rejected, or dropped once added. */
  disposed?: boolean;
}
interface Source {
  source: ShadowSource | Mesh;
  static: boolean;
  /** Draws into the shadow map (`castShadow`). */
  cast: boolean;
  /** Draws into the tint map with this colour instead (`tint`). */
  tint?: readonly number[];
  version: number;
  removeLighting?: () => void;
  /** Taken out of `sources` (removed, or its mesh was disposed). */
  gone?: boolean;
  /** Registered by the walk below an added node, not added by hand. */
  grouped?: boolean;
  meshPrimitive?: ShadowPrimitive[];
  primitiveBuffers?: ShadowPrimitive[][];
  /** Per level: the casters a coloured map draws in its depth pass, those without `tinted`. */
  untinted?: ShadowPrimitive[][];
}
/** One caster primitive in one depth pass: whether every copy of it is still, and whether it was drawn. */
interface CasterState {
  serial: number;
  still?: boolean;
  drawn: boolean;
}
interface Draw {
  uniforms: GPUBuffer[];
  groups: GPUBindGroup[];
  values: Float32Array;
  vertex: GPUBuffer;
  index: GPUBuffer;
  pipeline: GPURenderPipeline;
  alpha?: GPUTextureView;
  sampler?: GPUSampler;
  section?: GPUBuffer;
  displacement?: ShadowPrimitive['displacement'];
  displaced?: GPUBindGroup;
  opacity?: ShadowPrimitive['opacity'];
  animation?: ShadowPrimitive['animation'];
}
/** Core-mesh casters sharing one geometry, drawn as one instanced draw per cascade (see Shadows.batchable). */
interface Batch {
  /** The first `count` are this pass's casters. Never emptied with length = 0: V8 then drops the array's storage and
   * the next push allocates it again, every pass. */
  primitives: ShadowPrimitive[];
  count: number;
  matrices: Float32Array;
  buffer?: GPUBuffer;
  groups: GPUBindGroup[];
  packed: number;
}
// Below this many casters sharing a geometry, each keeps its own draw: the instanced path pays a storage upload and
// its own pipeline, which only pays off for many copies (a field of identical boxes, rocks, parts).
const BATCH_MIN = 8;
/** The WebGL2 layer's nearest-depth route once a Shadows has loaded it (import() only on that layer). */
let compatRoute: typeof import('./compat.js') | undefined;
// Depth-only, no fragment stage: core casters have no alpha. One world matrix per instance from a storage array.
// Every caster position is @invariant (WGSL 12.10): WGSL lets a compiler reassociate and fuse float operations per program
// (15.7.5), so without it the same camera*model*p from this shader, shadowDepth and a ShadowSource's own caster lands up
// to a few ulps apart (Chromium on Apple M-series GPUs: one in three covered texels), moving the comparison filters'
// weights by a level on receivers.
const batchDepth = /* wgsl */ `@group(0) @binding(0) var<uniform> camera:mat4x4f;
@group(0) @binding(1) var<storage,read> models:array<mat4x4f>;
@vertex fn vertex(@location(0) position:vec3f,@builtin(instance_index) k:u32)->@builtin(position) @invariant vec4f {return camera*models[k]*vec4f(position,1);}`;
const emptyPrimitives: readonly ShadowPrimitive[] = [];
/** Frames an unmarked moving caster holds still before it rejoins the cached map. */
const SETTLE_FRAMES = 30;
interface Motion {
  matrix: Float32Array;
  serial: number;
  /** Frames in a row whose matrix changed. */
  streak: number;
  /** Frames in a row a moving caster has held still. */
  still: number;
  moving: boolean;
}
/** Instance rows a primitive draws (gltf/pbr `PBRInstances`): `count` rows of 24 floats, a node-space matrix first. */
type InstanceRows = { readonly count: number; readonly data: Float32Array; readonly version?: number };
const rowsOf = (p: object): InstanceRows | undefined =>
  (p as { instances?: InstanceRows | null }).instances ?? undefined;
/**
 * A primitive whose bounds are known on the CPU: range() made once, not a closure per caster per frame. A material's
 * `shading` (materials' createMesh gives every mesh one) changes colour only: the depth pass draws the vertices as they
 * are, and a shading that moves them names its `displacement`. Instances count when their rows are readable
 * (`nodeBounds`).
 */
const staticPrimitive = (p: MeshSource['primitives'][number]): boolean => {
  const rows = rowsOf(p);
  return !p.deformed && !p.material.displacement && (!rows || ArrayBuffer.isView(rows.data));
};
/**
 * A node whose bounds are known: a core mesh, a node that draws nothing (a glTF group), or a gltf/pbr node with no
 * skin, morph targets or displacement.
 */
const stillNode = (node: Mesh): boolean => {
  if (node.geometry) return true;
  const source = meshSource(node);
  return !source || (!source.skinned && !source.morphed && source.primitives.every(staticPrimitive));
};
/** Each still gltf/pbr node's local box, kept while its primitives keep their vertex arrays: read twice a frame. */
const boundsCache = new WeakMap<MeshSource, { vertices: Float32Array[]; bounds: Float32Array }>();
const localBounds = (source: MeshSource | undefined): Float32Array | undefined => {
  if (!source) return undefined;
  const primitives = source.primitives,
    cached = boundsCache.get(source);
  let same = !!cached && cached.vertices.length === primitives.length;
  for (let i = 0; same && i < primitives.length; i++) same = cached!.vertices[i] === primitives[i].vertices;
  if (same) return cached!.bounds;
  const bounds = source.bounds;
  boundsCache.set(source, { vertices: primitives.map((p) => p.vertices), bounds });
  return bounds;
};
/**
 * A gltf/pbr node's node-space box: its local box, or for an instanced node the union of that box moved by each drawn
 * instance's matrix (the rows its draw uploads), plus the local box itself when one of its primitives draws without
 * instances. Min above max when nothing is drawn. Kept while the local box and each row set's `version` and `count`
 * stay, so still instances are read once; rows without a `version` are read every call. A matrix moves the box by its
 * centre and absolute-valued extents (Arvo, "Transforming Axis-Aligned Bounding Boxes", Graphics Gems, 1990).
 */
// keys: the local box, then the rows, version (NaN without one, so never kept) and count of each distinct row set in
// primitive order, then whether a primitive draws without instances. One array reused: compared each call.
const instancedCache = new WeakMap<MeshSource, { keys: unknown[]; box: Float64Array }>(),
  nodeKeys: unknown[] = [];
const nodeBounds = (source: MeshSource | undefined): ArrayLike<number> | undefined => {
  const local = localBounds(source),
    keys = nodeKeys;
  if (!local) return local;
  let plain = false;
  keys.length = 1;
  keys[0] = local;
  for (const p of source!.primitives) {
    const rows = rowsOf(p);
    if (!rows) plain = true;
    else if (!keys.includes(rows)) keys.push(rows, rows.version ?? NaN, rows.count);
  }
  if (keys.length < 2) return local;
  keys.push(plain);
  const cached = instancedCache.get(source!);
  let same = cached?.keys.length === keys.length;
  for (let i = 0; same && i < keys.length; i++) same = keys[i] === cached!.keys[i];
  if (same) return cached!.box;
  const box = cached?.box ?? new Float64Array(6),
    cx = (local[0] + local[3]) / 2,
    cy = (local[1] + local[4]) / 2,
    cz = (local[2] + local[5]) / 2,
    ex = (local[3] - local[0]) / 2,
    ey = (local[4] - local[1]) / 2,
    ez = (local[5] - local[2]) / 2;
  box.fill(Infinity, 0, 3).fill(-Infinity, 3);
  if (plain) box.set(local);
  for (let s = 1; s < keys.length - 1; s += 3) {
    const { count, data: d } = keys[s] as InstanceRows;
    for (let o = 0; o < count * 24; o += 24)
      for (let a = 0; a < 3; a++) {
        const c = d[o + a] * cx + d[o + 4 + a] * cy + d[o + 8 + a] * cz + d[o + 12 + a],
          e = Math.abs(d[o + a]) * ex + Math.abs(d[o + 4 + a]) * ey + Math.abs(d[o + 8 + a]) * ez;
        if (c - e < box[a]) box[a] = c - e;
        if (c + e > box[a + 3]) box[a + 3] = c + e;
      }
  }
  instancedCache.set(source!, { keys: keys.slice(), box });
  return box;
};
/** True when caster `p` draws no instances or rows of its node's gltf/pbr primitives, which `nodeBounds` reads. */
const ownRows = (p: ShadowPrimitive): boolean =>
  !p.instances || !!meshSource(p.node)?.primitives.some((q) => rowsOf(q) === (p.instances as unknown));
const validTint = (tint: unknown): tint is readonly number[] =>
  Array.isArray(tint) && tint.length === 3 && tint.every((v) => v >= 0 && v <= 1);
/** A shader cache key: filter, bind group and anisotropy as one number (bit 1 is left for the receive patch). */
const shaderKey = (filter: unknown, group: number, anisotropic: boolean) =>
  group * 16 + (filter === 'soft' ? 0 : filter === 'pcf' ? 4 : filter === 'hard' ? 8 : 12) + (anisotropic ? 1 : 0);
/** A tint map pipeline: no depth, and what it draws multiplies the map by the pass's blend constant. */
const tintPipeline = (
  device: GPUDevice,
  module: GPUShaderModule,
  stride: number,
  displaced: boolean,
  instanced: boolean,
  lines: boolean,
) =>
  device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vertex', buffers: casterBuffers(stride, displaced, instanced) },
    fragment: {
      module,
      entryPoint: 'fragment',
      targets: [
        {
          format: 'rgba8unorm',
          blend: {
            color: { srcFactor: 'zero', dstFactor: 'constant', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ],
    },
    ...(lines ? { primitive: { topology: 'line-list' as const } } : {}),
  });
const powerOfTwo = (v: number) => Number.isInteger(v) && v >= 16 && Number.isInteger(Math.log2(v));
/**
 * Directional shadows from the engine's light: up to four cascades (practical splits, stable texel-snapped
 * extents) in a `depth32float` array, or one camera-independent map for `bounds` or an explicit `frustum`, filtered
 * `'soft'` (PCSS), `'pcf'` or `'hard'`. Casts from core meshes and any {@link ShadowSource}; static casters render
 * into a still map that re-renders only when they change. `Shadows.attach(engine, options)`, then
 * `shadows.add(mesh, {static: true})` per caster. WebGPU only.
 * @throws RangeError when an option is out of range or a map exceeds the device limits; TypeError for an invalid
 * source or conflicting options.
 * @throws MargoError `'unsupported'` on a WebGL engine or when another plugin replaced the core PBR shader,
 * `'disposed'` for a disposed effect or source, `'attached'` for a source of another engine or one added twice,
 * `'state'` when used before attaching.
 */
export class Shadows implements EnginePlugin {
  readonly name = 'shadows';
  readonly matrices = new Float32Array(64);
  private readonly heldMatrices = new Float32Array(64);
  private readonly heldRanges = new Float32Array(4);
  readonly splits = new Float32Array(4);
  readonly stats = { staticDraws: 0, dynamicDraws: 0, cacheHits: 0 };
  private engine?: Engine;
  private device?: GPUDevice;
  private uniform?: GPUBuffer;
  /** Each layer's nearest depth (f32 bits), reduced from the combined map for the PCSS search; copied into `uniform`. */
  private nearestBuffer?: GPUBuffer;
  private nearestPipeline?: GPUComputePipeline;
  private nearestGroup?: GPUBindGroup;
  /**
   * On the WebGL2 compatibility layer, the nearest-depth reduction without workgroup memory or atomics (./compat.js,
   * loaded only there); until it has loaded, the WebGPU kernel runs (on the layer's CPU tier, slowly).
   */
  private nearestRoute?: import('./compat.js').NearestRoute;
  /** True on the WebGL2 layer while ./compat.js loads: the nearest-depth reduction waits for it. */
  private nearestWaiting = false;
  /** Settles once the device's route is in place: see {@link Shadows.ready}. */
  private routeReady: Promise<void> = Promise.resolve();
  /** The map changed since the last reduction (while the filter was not `'soft'`, or before the first frame). */
  private nearestStale = true;
  private readonly nearestSeed = new Uint32Array(4).fill(0x3f800000);
  private combinedView?: GPUTextureView;
  private cached?: GPUTexture;
  private combined?: GPUTexture;
  private white?: GPUTexture;
  private sampler?: GPUSampler;
  private alphaSampler?: GPUSampler;
  private views: GPUTextureView[] = [];
  private cachedViews: GPUTextureView[] = [];
  private entries: GPUBindGroupEntry[] = [];
  private pipelines = new Map<string, GPURenderPipeline>();
  private draws = new Map<Mesh, Map<object, Draw>>();
  /** Per nesting level and pass kind (level * 2 + cached): vertex buffer, then index buffer, to its batch. */
  private readonly batches: Map<GPUBuffer, Map<GPUBuffer, Batch>>[] = [];
  private batchPipeline?: GPURenderPipeline;
  private batchCameras: GPUBuffer[] = [];
  private frameSerial = 0;
  private sources: Source[] = [];
  /** The casters below each added group, kept in step once a frame. */
  private readonly groups = new CasterGroups<Source>();
  private primitiveDepth = 0;
  /** Per nesting level: the pass's sources and their primitives by index, and its batches waiting to draw. */
  private readonly frames: {
    records: Source[];
    primitives: (readonly ShadowPrimitive[])[];
    /** The first `waiting` batches have casters this pass (kept, not emptied: see Batch.primitives). */
    pending: Batch[];
    waiting: number;
  }[] = [];
  /** Per caster node and primitive key, its state in the latest depth pass (see casterState); dropped with draws. */
  // One map per nesting level: a depth pass started from a draw callback must not restamp the outer pass's states.
  private readonly casterStates: Map<Mesh, Map<object, CasterState>>[] = [];
  private passSerial = 0;
  /** range() scratch: the casters' world box (min xyz, max xyz), a world sphere, and the centre and radius. */
  private readonly rangeBox = new Float64Array(6);
  private readonly sphere = new Float64Array(4);
  private readonly rangeCenter = new Float64Array(4);
  /** range() found every caster's bounds this frame: `rangeCenter` holds a sphere around them. */
  private sceneKnown = false;
  private cascadeCount = 1;
  /** The layers the maps were allocated with. */
  private mapCascades = 0;
  /** Validated map size, and the size the maps were allocated at. */
  private width = 2048;
  private height = 2048;
  private mapWidth = 0;
  private mapHeight = 0;
  private readonly fitCamera = {
    position: [0, 0, 0],
    target: [0, 0, 0],
    fov: 60,
    near: 0.1,
    far: 500,
  } as unknown as Camera;
  private readonly hooks = new Map<number, { declarations: string; direct(direct: string, normal?: string): string }>();
  private readonly lightingOwners = new Map<ShadowSource, { remove: () => void; count: number }>();
  private readonly values = new Float32Array(96);
  private readonly ranges = this.values.subarray(84, 88);
  private readonly previous = new Float32Array(64);
  private readonly view = this.values.subarray(64, 80);
  private dirty = true;
  private clipped = false;
  private stillHash = 0;
  /** Unmarked casters' last matrix and how long they have moved or held still (GAP-FILM-SHADOWCACHE). */
  private readonly motion = new WeakMap<object, Motion>();
  private readonly hashWord = new Uint32Array(1);
  private readonly hashFloat = new Float32Array(this.hashWord.buffer);
  private readonly objectIds = new WeakMap<object, number>();
  private objectSerial = 0;
  private disposed = false;
  private whiteView?: GPUTextureView;
  private readonly light = new Float32Array(3);
  private readonly fitted = { matrices: this.matrices, ranges: this.ranges };
  private readonly cascadeMatrices = Array.from({ length: 4 }, (_, i) => this.matrices.subarray(i * 16, i * 16 + 16));
  private readonly shadowContexts = this.cascadeMatrices.map(
    (matrix, cascade) => ({ context: undefined!, pass: undefined!, matrix, cascade }) as ShadowContext,
  );
  private readonly prepareContext = {
    context: undefined!,
    matrices: this.matrices,
    cascades: 0,
  } as ShadowPrepareContext;
  private readonly shaders = new Map<number, Map<string, string>>();
  // The effects' last `revision`s: a change composes every receiver's shader again (code an effect loads has arrived).
  private readonly revisions: number[] = [];
  private revise(): void {
    if (effectsRevised(this.effects as readonly ShadowEffect[], this.revisions)) {
      this.shaders.clear();
      this.hooks.clear();
    }
  }
  private readonly depthPass = depthPassDescriptor();
  private readonly depthAttachment = this.depthPass.depthStencilAttachment;
  private readonly copySource: GPUTexelCopyTextureInfo = { texture: undefined! };
  private readonly copyDestination: GPUTexelCopyTextureInfo = { texture: undefined! };
  private readonly copySize = { width: 0, height: 0, depthOrArrayLayers: 4 };
  private readonly colored: boolean;
  /** `effects`, then an effect `filter`. */
  private readonly effects: readonly ShadowEffect<ShadowPassContext>[];
  private readonly effectFrame: ShadowEffectFrame<ShadowPassContext> = {
    context: undefined!,
    light: this.light,
    changed: false,
  };
  private tintMap?: GPUTexture;
  private tintDepth?: GPUTexture;
  private tintViews: GPUTextureView[] = [];
  private tintDepthViews: GPUTextureView[] = [];
  private tintSampler?: GPUSampler;
  /** The tint maps hold something other than white, or nothing yet. */
  private tintStale = true;
  private tintDraws = new Map<Mesh, Map<object, Draw>>();
  private readonly tintList: ShadowPrimitive[] = [];
  private readonly tintColors: (readonly number[])[] = [];
  private readonly tintAttachment: GPURenderPassColorAttachment = {
    view: undefined!,
    loadOp: 'clear',
    storeOp: 'store',
    clearValue: [1, 1, 1, 1],
  };
  private readonly tintPass: GPURenderPassDescriptor = { colorAttachments: [this.tintAttachment] };
  constructor(readonly options: ShadowOptions = {}) {
    this.options = preset('shadows', options);
    this.colored = this.options.colored === true;
    const filter = this.options.filter;
    this.effects = [
      ...(validEffects(this.options.effects) as readonly ShadowEffect<ShadowPassContext>[]),
      ...(typeof filter === 'object' && filter ? [filter] : []),
    ];
    this.validate();
    const f = this.options.floatingOrigin;
    if (f !== undefined) {
      if (typeof f?.onRebase !== 'function' || f.origin?.length !== 3)
        throw new TypeError('Invalid shadows floatingOrigin; pass a FloatingOrigin from @margoengine/cameras/origin.');
      finiteVector(f.origin, 3, 'Shadows floatingOrigin origin');
      const anchor = (this.anchor = new Float64Array(3));
      anchor.set([f.origin[0], f.origin[1], f.origin[2]]);
      // A rebase moves every local matrix, so a cascade `cadence` holds would be off by the shift: redraw them all.
      this.unfollow = f.onRebase((_, at) => {
        anchor.set([at[0], at[1], at[2]]);
        this.dirty = true;
      });
    }
  }
  // The floating origin's float64 world point at local zero, kept by its rebase event (no read, no array per frame).
  private anchor?: Float64Array;
  private unfollow?: () => void;
  get depthTexture(): GPUTexture | undefined {
    return this.combined;
  }
  get owner(): Engine | undefined {
    return this.engine;
  }
  static attach(instance: EngineKernel, options: ShadowOptions = {}): Shadows {
    const effect = new Shadows(options);
    engineRuntime(instance).use(effect);
    return effect;
  }
  private validate(): void {
    const cadence = this.options.cadence;
    if (cadence !== undefined && !(Array.isArray(cadence) && cadence.every((n) => Number.isInteger(n) && n >= 1)))
      throw new RangeError('Shadows cadence must be an array of whole numbers of 1 or more; pass frames per cascade');
    const o = this.options;
    if (
      o.bounds !== undefined &&
      (!o.bounds ||
        !Array.isArray(o.bounds.min) ||
        !Array.isArray(o.bounds.max) ||
        o.bounds.min.length !== 3 ||
        o.bounds.max.length !== 3 ||
        !o.bounds.min.every(Number.isFinite) ||
        !o.bounds.max.every(Number.isFinite) ||
        o.bounds.min.some((value, axis) => value >= o.bounds!.max[axis]))
    )
      throw new RangeError(
        'Invalid shadow bounds; pass finite world-space min and max with min below max on every axis.',
      );
    const points = o.bounds?.points;
    let validPoints = true;
    if (points !== undefined) {
      validPoints = Array.isArray(points) && points.length >= 4;
      if (validPoints)
        for (let i = 0; i < points.length && validPoints; i++) {
          const point = points[i];
          validPoints = Array.isArray(point) && point.length === 3;
          if (validPoints)
            for (let axis = 0; axis < 3; axis++) {
              const value = point[axis];
              if (!Number.isFinite(value) || value < o.bounds!.min[axis] || value > o.bounds!.max[axis]) {
                validPoints = false;
                break;
              }
            }
        }
    }
    if (!validPoints)
      throw new RangeError('Invalid shadow bounds points: at least four finite Vec3 points inside min/max required');
    const frustum = o.frustum;
    if (frustum !== undefined) {
      if (o.bounds !== undefined) throw new TypeError('Shadow bounds and frustum are alternatives: give one of them');
      if (!frustum || typeof frustum !== 'object')
        throw new TypeError('Invalid shadow frustum: give {position, left, right, top, bottom, near, far}');
      finiteVector(frustum.position, 3, 'Shadow frustum position');
      const { left, right, top, bottom, near, far } = frustum,
        finite = Number.isFinite;
      if (
        !(finite(left) && finite(right) && finite(top) && finite(bottom) && finite(near) && finite(far)) ||
        left >= right ||
        bottom >= top ||
        near >= far
      )
        throw new RangeError(
          'Invalid shadow frustum; pass finite values with left < right, bottom < top and near < far.',
        );
    }
    const cascades = o.cascades ?? 4;
    if (!Number.isInteger(cascades) || cascades < 1 || cascades > 4)
      throw new RangeError('Invalid shadow cascades: use an integer from 1 to 4');
    if ((o.colored ?? false) !== this.colored)
      throw new TypeError('Shadow colored is fixed at construction and a boolean; create a new Shadows instead');
    const filter = o.filter ?? 'soft';
    if (
      filter !== 'soft' &&
      filter !== 'pcf' &&
      filter !== 'hard' &&
      typeof (filter as ShadowFilterEffect).body !== 'string'
    )
      throw new RangeError(`Invalid shadow filter '${String(filter)}': use 'soft', 'pcf', 'hard' or a filter effect`);
    const resolution = o.resolution ?? 2048,
      square = typeof resolution === 'number';
    if (!square && (!Array.isArray(resolution) || resolution.length !== 2 || !resolution.every(powerOfTwo)))
      throw new RangeError(
        'Invalid shadow resolution: give one integer of 16 or more, or [width, height] powers of two from 16',
      );
    const width = square ? resolution : resolution[0],
      height = square ? resolution : resolution[1];
    if (
      !Number.isInteger(width) ||
      width < 16 ||
      !Number.isFinite(o.distance ?? 500) ||
      (o.distance ?? 500) <= 0 ||
      !Number.isFinite(o.lambda ?? 0.5) ||
      (o.lambda ?? 0.5) < 0 ||
      (o.lambda ?? 0.5) > 1
    )
      throw new RangeError(
        'Invalid shadow options; distance must be above 0, lambda between 0 and 1, and the resolution an integer of 16 or more.',
      );
    for (let i = 0; i < 4; i++) {
      const v =
        i === 0
          ? (o.lightSize ?? SUN_LIGHT_SIZE)
          : i === 1
            ? (o.bias ?? 0)
            : i === 2
              ? (o.normalBias ?? 0)
              : (o.casterMargin ?? 100);
      // Runs every frame, so compares and no call: V8's middle tier (Maglev) boxes a fractional number it passes to
      // Number.isFinite or Math.fround. Math.fround(v) is finite exactly when |v| < 2 ** 128 - 2 ** 103.
      if (!(v < 3.4028235677973366e38 && v > -3.4028235677973366e38) || v < 0)
        throw new RangeError(
          'Invalid shadow options; lightSize, bias, normalBias and casterMargin must be finite and 0 or more.',
        );
    }
    // samples, blockerSamples and focus, checked as VirtualShadows checks them (shader.ts).
    checkSoft(o);
    this.width = width;
    this.height = height;
    this.cascadeCount = o.bounds || frustum ? 1 : cascades;
  }
  /** Light-space x and y scale differently: receivers take the per-axis filter (shader.ts `shadowSampling`). */
  private anisotropic(): boolean {
    return !!this.options.frustum || this.width !== this.height;
  }
  /**
   * Adds `source` (a core mesh, gltf/pbr model, materials mesh or custom source) as a shadow caster and, for sources
   * with their own lighting (`addLighting`: gltf/pbr models, materials meshes, terrain), a receiver. A group (a mesh
   * with no geometry of its own, such as a model's `root`) casts every mesh with geometry below it, each gltf/pbr model
   * below it once, with the same options; meshes parented to it later cast from the next frame, and the remover takes
   * every one of them out. A mesh with its own geometry casts itself and every mesh with geometry below it the same way; one you also add by hand is cast once. `castShadow: false`
   * keeps it out of the shadow map; `receiveShadow: false` leaves its lighting unshadowed (both default true, as
   * Crocotile's per-object Cast Shadows and Receive Shadows). For a core mesh `receiveShadow: false` sets
   * `mesh.receiveShadow = false` and the remover restores it. `static` caches it in the still map. `tint` (linear RGB,
   * each 0 to 1, on a `Shadows` with `colored`) makes it tint the light behind it instead of blocking it. Returns the
   * remover.
   */
  add(
    source: ShadowSource | MeshHandle,
    {
      static: cached = false,
      castShadow = true,
      receiveShadow = true,
      tint,
    }: { static?: boolean; castShadow?: boolean; receiveShadow?: boolean; tint?: readonly number[] } = {},
  ): () => void {
    if (
      this.disposed ||
      !source ||
      typeof cached !== 'boolean' ||
      typeof castShadow !== 'boolean' ||
      typeof receiveShadow !== 'boolean'
    )
      throw new TypeError('Invalid shadow source; pass a live mesh, group or shadow source and boolean options.');
    if (tint !== undefined) {
      if (!this.colored)
        throw new TypeError('A shadow tint needs coloured maps; create the Shadows with colored: true');
      if (!validTint(tint)) throw new RangeError('Invalid shadow tint; give [r, g, b], each from 0 to 1');
      if ('drawShadow' in source && source.drawShadow)
        throw new TypeError('A drawShadow source cannot tint; give it shadowPrimitives or tintPrimitives');
    }
    const runtime = casterRuntime<object, ReturnType<typeof meshRuntime> | ShadowSource>(
      source,
      this.engine,
      'Shadow source',
    );
    if (!('id' in runtime) && !('shadowPrimitives' in runtime) && typeof runtime.drawShadow !== 'function')
      throw new TypeError('Invalid shadow source; pass a mesh, group or object with drawShadow().');
    if (
      this.engine &&
      'shadowPrimitives' in runtime &&
      runtime.shadowPrimitives?.some((p) => p.node.engine !== this.engine)
    )
      throw new MargoError(
        'attached',
        'Shadow source belongs to another engine; use objects created by the same engine',
      );
    if (isCasterGroup(runtime)) {
      if (this.groups.has(runtime)) throw new MargoError('attached', 'Duplicate shadow source; add each source once');
      return this.below(runtime, { static: cached, castShadow, receiveShadow, tint });
    }
    const taken = this.sources.find((r) => r.source === runtime);
    // A mesh the walk below another node already casts becomes this source; the walk skips it from the next frame.
    if (taken && !taken.grouped) throw new MargoError('attached', 'Duplicate shadow source; add each source once');
    if (taken) this.unregister(taken);
    const r = this.register(runtime, { static: cached, castShadow, receiveShadow, tint });
    // A mesh with its own geometry casts itself and every mesh below it, those parented later too.
    const unwatch =
      'id' in runtime && (runtime as unknown as Mesh).geometry
        ? this.below(runtime as unknown as Mesh, { static: cached, castShadow, receiveShadow, tint })
        : undefined;
    return () => {
      unwatch?.();
      this.unregister(r);
    };
  }
  /** Casts every mesh with geometry below `node` with `options`, as they are parented and until the remover runs. */
  private below(
    node: Mesh,
    options: { static: boolean; castShadow: boolean; receiveShadow: boolean; tint?: readonly number[] },
  ): () => void {
    return this.groups.add(
      node,
      (mesh) => {
        const r = this.register(mesh, options);
        r.grouped = true;
        return r;
      },
      (record) => this.unregister(record),
      (record) => !!record.gone,
      (mesh) => this.sources.some((r) => r.source === mesh),
    );
  }
  /** Adds one caster that is no group (`runtime` is a live mesh of this engine, or a shadow source). */
  private register(
    runtime: ReturnType<typeof meshRuntime> | ShadowSource,
    {
      static: cached,
      castShadow,
      receiveShadow,
      tint,
    }: { static: boolean; castShadow: boolean; receiveShadow: boolean; tint?: readonly number[] },
  ): Source {
    const triangles = 'id' in runtime ? meshTriangles(runtime) : undefined,
      lightingSource = triangles?.kind === 'pbr' ? (triangles.source.model as ShadowSource) : (runtime as ShadowSource);
    let removeLighting: (() => void) | undefined;
    if (!receiveShadow && 'id' in runtime && triangles?.kind !== 'pbr') {
      const previous = runtime.receiveShadow;
      runtime.receiveShadow = false;
      removeLighting = () => {
        runtime.receiveShadow = previous;
      };
    } else if (receiveShadow && typeof lightingSource.addLighting === 'function') {
      let owner = this.lightingOwners.get(lightingSource);
      if (owner) owner.count++;
      else {
        owner = { remove: lightingSource.addLighting(this), count: 1 };
        this.lightingOwners.set(lightingSource, owner);
      }
      removeLighting = () => {
        if (--owner!.count === 0) {
          this.lightingOwners.delete(lightingSource);
          owner!.remove();
        }
      };
    }
    const r: Source = { source: runtime, static: cached, cast: castShadow && !tint, tint, version: -1, removeLighting };
    this.sources.push(r);
    this.invalidate();
    return r;
  }
  private unregister(r: Source): void {
    const index = this.sources.indexOf(r);
    if (index >= 0) {
      this.sources.splice(index, 1);
      r.gone = true;
      r.removeLighting?.();
      this.invalidate();
      this.clearDraws();
    }
  }
  invalidate(): void {
    this.dirty = true;
  }
  bindings(): GPUBindGroupEntry[] {
    if (!this.uniform || this.disposed)
      throw new MargoError('state', 'Shadows are not attached; attach them to an engine first');
    return this.entries;
  }
  private sampling(group: number, filter: ShadowFilter | ShadowFilterEffect, anisotropic: boolean): string {
    const level = compatibilityLevel(this.device);
    return shadowSampling(group, filter, anisotropic, this.colored, level, this.effects as readonly ShadowEffect[]);
  }
  shader(source: string, group = 0): string {
    this.revise();
    const filter = this.options.filter ?? 'soft',
      receive = unshadowedCore(this.engine, source),
      anisotropic = this.anisotropic(),
      // A number: a string key built from these would be garbage every frame.
      key = shaderKey(filter, group, anisotropic) + (receive ? 2 : 0);
    let cache = this.shaders.get(key);
    const cached = cache?.get(source);
    if (cached) return cached;
    const lit = `shadowLit(direct,i.position,${receiverNormal(source)})`;
    let code = source.replace(
      'let linear=direct*',
      receive ? `let linear=select(direct,${lit},${coreReceives})*` : `let linear=${lit}*`,
    );
    if (code === source) code = source.replace('direct+ambient(s)', 'shadowLit(direct,i.position,s.n)+ambient(s)');
    if (code === source)
      throw new MargoError(
        'unsupported',
        "Shadows require the standard PBR lighting shader; remove the plugin that replaced core's shader",
      );
    const output = this.sampling(group, filter, anisotropic) + code;
    if (!cache) {
      cache = new Map();
      this.shaders.set(key, cache);
    }
    cache.set(source, output);
    return output;
  }
  pbr(group: number): { declarations: string; direct(direct: string, normal?: string): string } {
    this.revise();
    const filter = this.options.filter ?? 'soft',
      anisotropic = this.anisotropic(),
      key = shaderKey(filter, group, anisotropic);
    let hooks = this.hooks.get(key);
    if (!hooks)
      this.hooks.set(
        key,
        (hooks = {
          declarations: this.sampling(group, filter, anisotropic),
          direct: (d, n) => (n ? `shadowLit(${d},i.position,${n})` : `shadowLit(${d},i.position,s.n)`),
        }),
      );
    return hooks;
  }
  private elapsed = 0;
  // Frames whose clock moved since time 0: the soft filter's noise turn (`jitter`).
  private jitterFrames = 0;
  /** Seconds of frame time the effects' own clocks have moved by (a `lightPattern`'s scroll). A fresh one reads 0. */
  /**
   * Settles once every frame draws the shadows as it will from then on. On the WebGL2 compatibility layer the first
   * Shadows of a page loads its compatibility route (a dynamic import) when it attaches, and until that has loaded the
   * soft filter's blocker search spans its widest, so the penumbrae of those first frames differ. Resolved at once on
   * WebGPU, and whenever the route has loaded before (another Shadows, a device restore). Read it after attaching, and
   * await it before a frame that must be exact: a film frame, a pixel comparison (KB-SCATTER-ATTRCOMPAT1).
   *
   * @example
   * ```ts
   * const shadows = Shadows.attach(engine);
   * await shadows.ready;
   * engine.render();
   * ```
   */
  get ready(): Promise<void> {
    return this.routeReady;
  }
  get time(): number {
    return this.elapsed;
  }
  /** Back to time 0 and a fresh one's state, history dropped (GAP-FILM-RESET; `resetClocks` in `@margoengine/cutscene/seek`). */
  resetTime(): void {
    this.elapsed = 0;
    this.jitterFrames = 0;
    for (const effect of this.effects) effect.resetTime?.();
  }
  /**
   * Moves the effects' own clocks by `delta` seconds: the CPU part of the frame update, which a seek from
   * `@margoengine/cutscene/seek` replays.
   */
  advanceTime(delta: number): void {
    if (!Number.isFinite(delta) || delta < 0) throw new RangeError('Invalid shadow delta; pass finite seconds >= 0');
    this.elapsed += delta;
    if (delta > 0) this.jitterFrames++;
    for (const effect of this.effects) effect.advanceTime?.(delta);
  }
  onPreUpdate(delta: number): void {
    this.advanceTime(delta);
  }
  setup(engine: Engine): void {
    if (this.disposed || !engine.gpu)
      throw new MargoError(
        this.disposed ? 'disposed' : 'unsupported',
        'Shadows require WebGPU and a live effect; attach a new Shadows to a WebGPU engine; see https://margoengine.com/errors#webgpu',
      );
    this.engine = engine;
    this.device = engine.gpu;
    const device = this.device;
    // Once the route has loaded, every later setup (a device restore, another Shadows) takes it at once: waiting for
    // import() again let the first frames on the new device run the WebGPU kernel on the layer's CPU tier.
    this.routeReady = Promise.resolve();
    if (compatRoute && compatTier(device) === 'webgl2') this.nearestRoute = new compatRoute.NearestRoute(device);
    else {
      const route = loadCompatRoute(device, () => import('./compat.js'));
      // Until the route loads the reduction waits (nearestStale stays set): the WebGPU kernel there takes the layer's
      // CPU tier, and a 4,096 map with four cascades is 67 million texels, past the tier's work budget, so the first
      // frames of a page threw (KB-COMPAT-CPUBUDGET1). Meanwhile the PCSS search spans its widest, as before any map.
      this.nearestWaiting = !!route;
      route?.then(
        (loaded) => {
          compatRoute = loaded;
          if (this.device !== device) return;
          this.nearestRoute ??= new loaded.NearestRoute(device);
          this.nearestWaiting = false;
        },
        (error: unknown) => {
          // The WebGPU kernel still reduces the same words: take it, and let the page hear why it is slow.
          if (this.device === device) this.nearestWaiting = false;
          throw error;
        },
      );
      // After the handlers above: by then the route (or, if it failed, the WebGPU kernel) is in place.
      if (route)
        this.routeReady = route.then(
          () => undefined,
          () => undefined,
        );
    }
    this.validate();
    this.checkLimits();
    for (const r of this.sources)
      if ('id' in r.source && r.source.engine !== engine)
        throw new MargoError(
          'attached',
          'Shadow mesh belongs to another engine; use objects created by the same engine',
        );
    for (const { group } of this.groups.list)
      if (group.engine !== engine)
        throw new MargoError(
          'attached',
          'Shadow mesh belongs to another engine; use objects created by the same engine',
        );
    this.textures();
    // 384 bytes written each frame from `values`, then 16 for `nearest`, which the GPU reduction copies in.
    this.uniform = this.device.createBuffer({ size: 400, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.nearestBuffer = this.device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    this.sampler = this.device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
    this.alphaSampler = this.device.createSampler();
    this.white = this.device.createTexture({
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture: this.white },
      new Uint8Array([255, 255, 255, 255]),
      { bytesPerRow: 4 },
      [1, 1],
    );
    this.whiteView = this.white.createView();
    this.bind();
  }
  private checkLimits(): void {
    const limits = this.device!.limits;
    if (
      this.width > limits.maxTextureDimension2D ||
      this.height > limits.maxTextureDimension2D ||
      limits.maxTextureArrayLayers < this.cascadeCount
    )
      throw new RangeError('Shadow map exceeds device limit; lower resolution');
  }
  /** (Re)creates the cached and combined depth arrays at the validated size. */
  private textures(): void {
    this.cached?.destroy();
    this.combined?.destroy();
    const texture = () =>
      this.device!.createTexture({
        size: [this.width, this.height, this.cascadeCount],
        format: 'depth32float',
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC |
          GPUTextureUsage.COPY_DST,
        ...arrayBinding(this.device!),
      });
    this.cached = texture();
    this.combined = texture();
    this.views = Array.from({ length: this.cascadeCount }, (_, baseArrayLayer) =>
      this.combined!.createView({ dimension: '2d', baseArrayLayer, arrayLayerCount: 1 }),
    );
    this.cachedViews = Array.from({ length: this.cascadeCount }, (_, baseArrayLayer) =>
      this.cached!.createView({ dimension: '2d', baseArrayLayer, arrayLayerCount: 1 }),
    );
    this.mapWidth = this.width;
    this.mapHeight = this.height;
    this.mapCascades = this.copySize.depthOrArrayLayers = this.cascadeCount;
    if (this.colored) this.tintTextures();
  }
  private tintTextures(): void {
    this.tintMap?.destroy();
    this.tintDepth?.destroy();
    const device = this.device!,
      size = [this.width, this.height, this.cascadeCount],
      usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      layers = (texture: GPUTexture) =>
        Array.from({ length: this.cascadeCount }, (_, baseArrayLayer) =>
          texture.createView({ dimension: '2d', baseArrayLayer, arrayLayerCount: 1 }),
        );
    this.tintMap = device.createTexture({ size, format: 'rgba8unorm', usage, ...arrayBinding(device) });
    this.tintDepth = device.createTexture({ size, format: 'depth32float', usage, ...arrayBinding(device) });
    this.tintViews = layers(this.tintMap);
    this.tintDepthViews = layers(this.tintDepth);
    this.tintStale = true;
  }
  /** Receiver bindings: a fresh array view whenever the maps are reallocated, so receivers rebuild their groups. */
  private bind(): void {
    for (const effect of this.effects)
      effect.setup?.(this.device!, {
        width: this.width,
        height: this.height,
        layers: this.cascadeCount,
        engine: this.engine,
      });
    this.entries = [
      { binding: 1, resource: { buffer: this.uniform! } },
      { binding: 2, resource: (this.combinedView = this.combined!.createView({ dimension: '2d-array' })) },
      { binding: 3, resource: this.sampler! },
    ];
    if ((this.options.filter ?? 'soft') === 'soft' && compatibilityLevel(this.device))
      this.entries.push({ binding: 30, resource: this.combinedView });
    if (this.colored) {
      this.tintSampler ??= this.device!.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      this.entries.push(
        { binding: 27, resource: this.tintMap!.createView({ dimension: '2d-array' }) },
        { binding: 28, resource: this.tintDepth!.createView({ dimension: '2d-array' }) },
        { binding: 29, resource: this.tintSampler },
      );
    }
    this.entries.push(...effectEntries(this.effects as readonly ShadowEffect[]));
    this.nearestGroup = undefined;
    this.dirty = true;
  }
  registerPasses(graph: FrameGraph): void {
    graph.add({
      name: this.name,
      order: -5,
      execute: (c) => {
        if (c.backend !== 'webgpu') return;
        this.render(c);
        if (sectionState(c)) {
          // The scene's `section` plugin owns its existing binding. Move only the shadow
          // sampling declarations and resources past the occupied slots.
          const base = Math.max(0, ...c.bindings.map((entry) => entry.binding)) + 1;
          c.shader = moveEffects(this.shader(c.shader), (binding) => binding + base - 1)
            .replace('@binding(1) var<uniform> shadowFrame', `@binding(${base}) var<uniform> shadowFrame`)
            .replace('@binding(2) var shadowMap', `@binding(${base + 1}) var shadowMap`)
            .replace('@binding(3) var shadowSampler', `@binding(${base + 2}) var shadowSampler`)
            .replace('@binding(30) var shadowDepth', `@binding(${base + 29}) var shadowDepth`)
            .replace('@binding(27) var shadowTintMap', `@binding(${base + 26}) var shadowTintMap`)
            .replace('@binding(28) var shadowTintDepth', `@binding(${base + 27}) var shadowTintDepth`)
            .replace('@binding(29) var shadowTintSampler', `@binding(${base + 28}) var shadowTintSampler`);
          c.bindings.push(...this.bindings().map((entry) => ({ ...entry, binding: entry.binding + base - 1 })));
        } else {
          c.shader = this.shader(c.shader);
          const entries = this.bindings();
          for (let i = 0; i < entries.length; i++) c.bindings.push(entries[i]);
        }
      },
    });
  }
  private range(camera: Camera): Camera {
    const fit = this.fitCamera;
    fit.position = camera.position;
    fit.target = camera.target;
    fit.fov = camera.fov;
    fit.near = camera.near;
    // Both are finite and positive (Camera.update and validate check them): a compare gives Math.min's number
    // without the call, which V8 13 (Node 24) Maglev makes with boxed numbers. So below, for Math.max and Math.min.
    // Unset: 500, or 20 times the camera's distance to its target when that is farther, so a model framed from
    // kilometres away is inside the shadowed range as a model framed from metres away is.
    let distance = this.options.distance;
    if (distance === undefined) {
      const dx = camera.target[0] - camera.position[0],
        dy = camera.target[1] - camera.position[1],
        dz = camera.target[2] - camera.position[2];
      distance = 500;
      // Only a target farther than 25 units moves the default, so a nearer one takes no square root: V8 13's Maglev
      // calls Math.sqrt with boxed numbers. 624, not 625, leaves room for the rounding of the squared length; a square
      // that overflows is Infinity and takes the root. The distance is then hypotOf's, bit for bit, as before.
      if (dx * dx + dy * dy + dz * dz > 624) {
        const h = hypotTerms;
        h[0] = dx;
        h[1] = dy;
        h[2] = dz;
        hypotOf(3);
        if (h[4] * 20 > 500) distance = h[4] * 20;
      }
    }
    fit.far = camera.far < distance ? camera.far : distance;
    let core = this.options.distance === undefined && this.sources.length > 0;
    this.sceneKnown = false;
    for (let i = 0; core && i < this.sources.length; i++) {
      const record = this.sources[i],
        source = record.source;
      if ('id' in source) core = stillNode(source);
      else if ('drawShadow' in source && source.drawShadow) core = false;
      else {
        // A model (gltf/pbr, materials' createMesh): still when every caster is a still node, as `add(model.root)` is.
        const primitives = this.casters(record, this.primitiveDepth);
        for (let j = 0; core && j < primitives.length; j++) {
          const primitive = primitives[j];
          core = !primitive.displacement && ownRows(primitive) && stillNode(primitive.node);
        }
      }
    }
    if (!core) return fit;
    // ponytail: one pass over every core mesh per frame; cache on store revisions if 100k-part scenes leave distance unset.
    // World spheres from core bounds or static PBR local boxes; then one sphere enclosing all of them.
    const box = this.rangeBox,
      center = this.rangeCenter;
    box.fill(Infinity, 0, 3).fill(-Infinity, 3);
    this.engine!.meshes.forEach(this.extendBox);
    const cx = (center[0] = (box[0] + box[3]) / 2),
      cy = (center[1] = (box[1] + box[4]) / 2),
      cz = (center[2] = (box[2] + box[5]) / 2);
    center[3] = 0;
    this.engine!.meshes.forEach(this.extendRadius);
    const h = hypotTerms;
    h[0] = cx - camera.position[0];
    h[1] = cy - camera.position[1];
    h[2] = cz - camera.position[2];
    hypotOf(3);
    const radius = center[3],
      d = h[4];
    const far = 2 ** (Math.ceil(Math.log2(d + radius) * 4) / 4),
      near = d > radius ? 2 ** (Math.floor(Math.log2(d - radius) * 4) / 4) : 0;
    if (far < fit.far && far > camera.near) fit.far = far;
    if (near > fit.near && near < fit.far) fit.near = near;
    // Finite (every sphere is): the cascades' depth then reaches the casters and no farther.
    this.sceneKnown = radius - radius === 0 && cx - cx === 0 && cy - cy === 0 && cz - cz === 0;
    return fit;
  }
  /** The world bounding sphere of core mesh `id` (centre, radius) into `this.sphere`, from its local one. */
  private worldSphere(id: number): Float64Array | undefined {
    const store = this.engine!.store,
      m = store.matrices,
      s = store.bounds,
      w = this.sphere,
      o = id * 16,
      b = id * 4,
      mesh = this.engine!.meshes.get(id),
      // A core mesh reads core's bounds directly: meshTriangles builds an object on every call (twice a caster a frame).
      bounds = mesh?.geometry ? undefined : nodeBounds(meshSource(mesh));
    // An instanced node that draws no instance adds nothing.
    if (bounds && !(bounds[0] <= bounds[3])) return undefined;
    const x = bounds ? (bounds[0] + bounds[3]) / 2 : s[b],
      y = bounds ? (bounds[1] + bounds[4]) / 2 : s[b + 1],
      z = bounds ? (bounds[2] + bounds[5]) / 2 : s[b + 2],
      radius = bounds ? Math.hypot(bounds[3] - x, bounds[4] - y, bounds[5] - z) : s[b + 3];
    for (let k = 0; k < 3; k++) w[k] = m[o + k] * x + m[o + 4 + k] * y + m[o + 8 + k] * z + m[o + 12 + k];
    // The largest squared axis length; sums of squares are never NaN or -0, so compares match Math.max.
    const a = m[o] ** 2 + m[o + 1] ** 2 + m[o + 2] ** 2,
      c = m[o + 4] ** 2 + m[o + 5] ** 2 + m[o + 6] ** 2,
      e = m[o + 8] ** 2 + m[o + 9] ** 2 + m[o + 10] ** 2,
      ac = a > c ? a : c;
    w[3] = radius * Math.sqrt(ac > e ? ac : e);
    return w;
  }
  // range()'s two passes over the engine's meshes, made once (Map.forEach callbacks).
  private readonly extendBox = (mesh: Mesh, id: number): void => {
    if (!mesh.geometry && !meshSource(mesh)) return;
    const w = this.worldSphere(id),
      box = this.rangeBox;
    if (!w) return;
    // Math.min and Math.max exactly, NaN and the sign of zero included.
    for (let k = 0; k < 3; k++) {
      const low = w[k] - w[3],
        high = w[k] + w[3],
        min = box[k],
        max = box[k + 3];
      if (low < min || low !== low || (low === 0 && min === 0 && 1 / low < 0)) box[k] = low;
      if (high > max || high !== high || (high === 0 && max === 0 && 1 / high > 0)) box[k + 3] = high;
    }
  };
  private readonly extendRadius = (mesh: Mesh, id: number): void => {
    if (!mesh.geometry && !meshSource(mesh)) return;
    const w = this.worldSphere(id),
      c = this.rangeCenter;
    if (!w) return;
    const h = hypotTerms;
    h[0] = w[0] - c[0];
    h[1] = w[1] - c[1];
    h[2] = w[2] - c[2];
    hypotOf(3);
    // Math.max exactly: the reach is never -0 (hypotOf gives +0 at least), and a NaN stays.
    const reach = h[4] + w[3];
    if (reach > c[3] || reach !== reach) c[3] = reach;
  };
  private render(c: ShadowPassContext): void {
    this.validate();
    this.frameSerial++;
    // Meshes parented to an added group since the last frame join the casters, and meshes that left it drop out.
    if (this.groups.size) this.groups.sync();
    if (this.width !== this.mapWidth || this.height !== this.mapHeight || this.cascadeCount !== this.mapCascades) {
      this.checkLimits();
      this.textures();
      this.bind();
    }
    const clipped = !!sectionState(c);
    // Plane coefficients and enabled are live uniforms. Redraw while a
    // section is attached, and once after removal, rather than caching an
    // atlas made with obsolete plane values.
    if (clipped || this.clipped) this.dirty = true;
    this.clipped = clipped;
    for (let i = 0; i < 3; i++) this.light[i] = this.engine!.lighting.direction[i];
    const cadence = this.options.cadence;
    if (cadence) {
      this.heldMatrices.set(this.matrices);
      this.heldRanges.set(this.ranges);
    }
    if (this.options.bounds || this.options.frustum) {
      this.fitBounds();
      // All visible receivers select layer zero, including when the camera orbits outside the fixed box.
      this.splits.fill(c.camera.far);
    } else {
      const camera = this.range(c.camera);
      // Splits past the last cascade repeat the far distance, so receivers never select an unrendered layer.
      cascadeSplits(camera.near, camera.far, this.options.lambda ?? 0.5, this.splits, this.cascadeCount);
      fitCascades(
        camera,
        c.width / c.height,
        this.light as unknown as [number, number, number],
        // The coarser axis's texel: whole texels on both power-of-two axes, so snapping stays stable.
        Math.min(this.width, this.height),
        this.splits,
        this.matrices,
        this.ranges,
        this.options.casterMargin ?? 100,
        this.fitted,
        this.cascadeCount,
        this.anchor,
        this.sceneKnown && this.options.casterMargin === undefined ? this.rangeCenter : undefined,
      );
    }
    if (cadence && !this.dirty) {
      for (let i = 0; i < this.cascadeCount; i++)
        if (this.frameSerial % (cadence[i] ?? 1)) {
          this.matrices.set(this.heldMatrices.subarray(i * 16, i * 16 + 16), i * 16);
          this.ranges[i] = this.heldRanges[i];
        }
    } else if (!cadence) for (let i = 0; i < 64; i++) if (this.matrices[i] !== this.previous[i]) this.dirty = true;
    for (let i = this.sources.length - 1; i >= 0; i--) {
      const r = this.sources[i];
      if (
        ('disposed' in r.source && r.source.disposed) ||
        ('id' in r.source && this.engine!.meshes.get(r.source.id) !== r.source)
      ) {
        this.sources.splice(i, 1);
        r.gone = true;
        r.removeLighting?.();
        this.clearDraws();
        this.dirty = true;
      }
    }
    let moving = false;
    let hash = 2166136261;
    for (let i = 0; i < this.sources.length; i++) {
      const r = this.sources[i];
      if (!r.cast) continue;
      if (r.static) {
        if ('shadowVersion' in r.source && r.version !== r.source.shadowVersion) {
          r.version = r.source.shadowVersion ?? 0;
          this.dirty = true;
        }
        continue;
      }
      if ('drawShadow' in r.source && r.source.drawShadow) {
        moving = true;
        continue;
      }
      const primitives = this.casters(r, this.primitiveDepth);
      for (let j = 0; j < primitives.length; j++) {
        const primitive = primitives[j];
        if (primitive.dynamic || primitive.instances) {
          moving = true;
          continue;
        }
        if (this.mover(primitive.node)) {
          // A moving caster draws in the per-frame pass; the cached map holds only what stays put.
          moving = true;
          hash = Math.imul(hash, 16777619) ^ ~(primitive.node.id + 1);
          continue;
        }
        hash = this.mixStill(hash, primitive);
      }
    }
    if (hash !== this.stillHash) {
      this.stillHash = hash;
      this.dirty = true;
    }
    this.values.set(this.matrices);
    viewMatrix(this.view, c.camera);
    this.values.set(this.splits, 80);
    this.values[88] = this.options.lightSize ?? SUN_LIGHT_SIZE;
    this.values[89] = this.options.bias ?? 0;
    this.values[90] = this.options.normalBias ?? 0;
    // Pixels per unit at view depth 1: the sampler rebuilds each fragment's screen pixel for its per-pixel noise.
    this.values[91] = c.height / (2 * Math.tan((c.camera.fov * Math.PI) / 360));
    // The 'soft' filter's taps, blocker reads and focus (shader.ts `filters.soft`).
    this.values[92] = this.options.samples ?? 32;
    this.values[93] = this.options.blockerSamples ?? 16;
    this.values[94] = this.options.focus ?? 0;
    this.values[95] = jitterTurn(this.options, this.jitterFrames);
    c.device.queue.writeBuffer(this.uniform!, 0, this.values as Float32Array<ArrayBuffer>);
    this.stats.staticDraws = this.stats.dynamicDraws = 0;
    // Before any depth pass opens: a caster's shared per-cascade work, on the frames it draws (a static one only when the
    // cached map renders again).
    const prepare = this.prepareContext;
    prepare.context = c;
    prepare.cascades = this.cascadeCount;
    let redraw = this.dirty;
    if (cadence) for (let i = 0; i < this.cascadeCount; i++) redraw ||= this.moved(cadence, i);
    for (let i = 0; i < this.sources.length; i++) {
      const r = this.sources[i];
      if (r.cast && 'prepareShadow' in r.source && r.source.prepareShadow && (redraw || !r.static))
        r.source.prepareShadow(prepare);
    }
    if (cadence) return this.renderCadence(c, cadence, moving);
    const rendered = this.dirty;
    if (this.dirty) {
      for (let cascade = 0; cascade < this.cascadeCount; cascade++) this.depth(c, cascade, true);
      this.previous.set(this.matrices);
      this.dirty = false;
    } else this.stats.cacheHits++;
    this.copySource.texture = this.cached!;
    this.copyDestination.texture = this.combined!;
    this.copySize.width = this.width;
    this.copySize.height = this.height;
    c.encoder.copyTextureToTexture(this.copySource, this.copyDestination, this.copySize);
    if (moving) for (let cascade = 0; cascade < this.cascadeCount; cascade++) this.depth(c, cascade, false);
    if ((this.options.filter ?? 'soft') !== 'soft') this.nearestStale ||= rendered || moving;
    else if (rendered || moving || this.nearestStale) this.nearest(c);
    if (this.colored) this.tints(c);
    this.updateEffects(c, rendered || moving);
  }
  private updateEffects(c: ShadowPassContext, changed: boolean): void {
    if (!this.effects.length) return;
    const frame = this.effectFrame;
    frame.context = c;
    frame.changed = changed;
    frame.map = this.combinedView;
    for (let i = 0; i < this.effects.length; i++) this.effects[i].update?.(frame);
    frame.context = undefined!;
    rebindEffects(this.entries, this.effects as readonly ShadowEffect[]);
  }
  /** The light through this frame's tinting casters, in the tint map, and how near they are, in its depth. */
  private tints(c: ShadowPassContext): void {
    const list = this.tintList,
      colors = this.tintColors,
      store = this.engine!.store,
      section = sectionState(c);
    let count = 0;
    for (let i = 0; i < this.sources.length; i++) {
      const r = this.sources[i];
      if (r.tint) {
        const primitives = this.casters(r, this.primitiveDepth);
        for (let j = 0; j < primitives.length; j++)
          if (!hiddenInTree(store, primitives[j].node.id)) {
            list[count] = primitives[j];
            colors[count++] = r.tint;
          }
      } else if (r.cast) {
        const source = r.source,
          // A core mesh owns its tints: meshTriangles builds an object on every call, and this runs every frame.
          triangles = 'id' in source && !source.geometry ? meshTriangles(source) : undefined,
          owner = (triangles?.kind === 'pbr' ? triangles.source : source) as ShadowSource,
          tinted = owner.tintPrimitives;
        if (tinted)
          for (let j = 0; j < tinted.length; j++)
            if (!hiddenInTree(store, tinted[j].node.id)) {
              list[count] = tinted[j];
              colors[count++] = tinted[j].tint;
            }
      }
    }
    if (!count && !this.tintStale) return;
    this.tintStale = count > 0;
    for (let cascade = 0; cascade < this.cascadeCount; cascade++) {
      const matrix = this.cascadeMatrices[cascade];
      this.depthAttachment.view = this.tintDepthViews[cascade];
      this.depthAttachment.depthLoadOp = 'clear';
      let pass = c.encoder.beginRenderPass(this.depthPass);
      for (let i = 0; i < count; i++) this.draw(pass, list[i], matrix, cascade, section);
      pass.end();
      this.tintAttachment.view = this.tintViews[cascade];
      pass = c.encoder.beginRenderPass(this.tintPass);
      for (let i = 0; i < count; i++) {
        const color = colors[i];
        // The tint pipeline multiplies what the map holds by the blend constant: each caster only sets the constant.
        pass.setBlendConstant([color[0], color[1], color[2], 1]);
        this.draw(pass, list[i], matrix, cascade, section, true);
      }
      pass.end();
    }
  }
  /** Whether a cascade is due under `cadence` and its matrix changed since it last drew. */
  private moved(cadence: readonly number[], cascade: number): boolean {
    if (this.frameSerial % (cadence[cascade] ?? 1)) return false;
    for (let k = cascade * 16; k < cascade * 16 + 16; k++) if (this.matrices[k] !== this.previous[k]) return true;
    return false;
  }
  /** The depth passes under `cadence`: each cascade redraws, recopies and draws its moving casters only on its own frames. */
  private renderCadence(c: ShadowPassContext, cadence: readonly number[], moving: boolean): void {
    let changed = false;
    const size = { width: this.width, height: this.height, depthOrArrayLayers: 1 };
    for (let i = 0; i < this.cascadeCount; i++) {
      const due = this.frameSerial % (cadence[i] ?? 1) === 0,
        from = i * 16,
        stale = this.dirty || this.moved(cadence, i);
      if (stale) {
        this.depth(c, i, true);
        this.previous.set(this.matrices.subarray(from, from + 16), from);
      } else if (due) this.stats.cacheHits++;
      if (!stale && !(due && moving)) continue;
      changed = true;
      c.encoder.copyTextureToTexture(
        { texture: this.cached!, origin: [0, 0, i] },
        { texture: this.combined!, origin: [0, 0, i] },
        size,
      );
      if (moving) this.depth(c, i, false);
    }
    this.dirty = false;
    if ((this.options.filter ?? 'soft') !== 'soft') this.nearestStale ||= changed;
    else if (changed || this.nearestStale) this.nearest(c);
    this.updateEffects(c, changed);
  }
  /**
   * Reduces each layer of the combined map to its nearest depth and copies it into the frame uniform: the PCSS search
   * spans the receiver's light-space distance to that depth (shader.ts `soft`). Runs when the map changed.
   */
  private nearest(c: ShadowPassContext): void {
    if (this.nearestWaiting && !this.nearestRoute) {
      this.nearestStale = true;
      return;
    }
    const device = c.device;
    if (this.nearestRoute) {
      device.queue.writeBuffer(this.nearestBuffer!, 0, this.nearestSeed);
      this.nearestRoute.encode(
        c.encoder,
        this.combinedView!,
        this.width,
        this.height,
        this.cascadeCount,
        this.nearestBuffer!,
      );
      c.encoder.copyBufferToBuffer(this.nearestBuffer!, 0, this.uniform!, 384, 16);
      this.nearestStale = false;
      return;
    }
    this.nearestPipeline ??= device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: nearestDepth }), entryPoint: 'main' },
    });
    this.nearestGroup ??= device.createBindGroup({
      layout: this.nearestPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.combinedView! },
        { binding: 1, resource: { buffer: this.nearestBuffer! } },
      ],
    });
    device.queue.writeBuffer(this.nearestBuffer!, 0, this.nearestSeed);
    const pass = c.encoder.beginComputePass();
    pass.setPipeline(this.nearestPipeline);
    pass.setBindGroup(0, this.nearestGroup);
    pass.dispatchWorkgroups(Math.ceil(this.width / 32), Math.ceil(this.height / 32), this.cascadeCount);
    pass.end();
    c.encoder.copyBufferToBuffer(this.nearestBuffer!, 0, this.uniform!, 384, 16);
    this.nearestStale = false;
  }
  private fitBounds(): void {
    const { bounds, frustum } = this.options,
      points = bounds?.points,
      length = hypot(3, this.light[0], this.light[1], this.light[2]);
    if (!length)
      throw new RangeError(
        'Shadow light direction has zero length; set engine.lighting.direction to a nonzero vector.',
      );
    const zx = -this.light[0] / length,
      zy = -this.light[1] / length,
      zz = -this.light[2] / length,
      vertical = Math.abs(zy) > 0.99;
    let xx = vertical ? -zy : zz,
      xy = vertical ? zx : 0,
      xz = vertical ? 0 : -zx;
    const xl = hypot(3, xx, xy, xz);
    xx /= xl;
    xy /= xl;
    xz /= xl;
    const yx = zy * xz - zz * xy,
      yy = zz * xx - zx * xz,
      yz = zx * xy - zy * xx;
    let centerX: number, centerY: number, centerZ: number, halfX: number, halfY: number, halfZ: number;
    if (frustum) {
      // This basis is a camera looking along the light (z, its travel) with x minus that camera's right and y its up.
      const e = frustum.position;
      centerX = e[0] * xx + e[1] * xy + e[2] * xz - (frustum.left + frustum.right) * 0.5;
      centerY = e[0] * yx + e[1] * yy + e[2] * yz + (frustum.bottom + frustum.top) * 0.5;
      centerZ = e[0] * zx + e[1] * zy + e[2] * zz + (frustum.near + frustum.far) * 0.5;
      halfX = (frustum.right - frustum.left) * 0.5;
      halfY = (frustum.top - frustum.bottom) * 0.5;
      halfZ = (frustum.far - frustum.near) * 0.5;
    } else if (points) {
      let minX = Infinity,
        minY = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxY = -Infinity,
        maxZ = -Infinity;
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        const x = p[0] * xx + p[1] * xy + p[2] * xz,
          y = p[0] * yx + p[1] * yy + p[2] * yz,
          z = p[0] * zx + p[1] * zy + p[2] * zz;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      centerX = (minX + maxX) * 0.5;
      centerY = (minY + maxY) * 0.5;
      centerZ = (minZ + maxZ) * 0.5;
      halfX = (maxX - minX) * 0.5;
      halfY = (maxY - minY) * 0.5;
      halfZ = (maxZ - minZ) * 0.5;
    } else {
      const { min, max } = bounds!,
        cx = (min[0] + max[0]) * 0.5,
        cy = (min[1] + max[1]) * 0.5,
        cz = (min[2] + max[2]) * 0.5,
        hx = (max[0] - min[0]) * 0.5,
        hy = (max[1] - min[1]) * 0.5,
        hz = (max[2] - min[2]) * 0.5;
      centerX = cx * xx + cy * xy + cz * xz;
      centerY = cx * yx + cy * yy + cz * yz;
      centerZ = cx * zx + cy * zy + cz * zz;
      halfX = Math.abs(xx) * hx + Math.abs(xy) * hy + Math.abs(xz) * hz;
      halfY = Math.abs(yx) * hx + Math.abs(yy) * hy + Math.abs(yz) * hz;
      halfZ = Math.abs(zx) * hx + Math.abs(zy) * hy + Math.abs(zz) * hz;
    }
    const resolution = Math.min(this.width, this.height),
      // Projecting the AABB half extents is equivalent to fitting all eight world-space corners.
      // Bounds keep a square light-space region (square world texels on a square map), snapped by the coarser axis's
      // texel; a frustum is the user's box exactly, so it neither pads nor snaps nor adds the caster margin.
      radius = Math.max(halfX, halfY) * (1 + 2 / resolution),
      rx = frustum ? halfX : radius,
      ry = frustum ? halfY : radius,
      depth = frustum ? 2 * halfZ : 2 * (halfZ + (this.options.casterMargin ?? 100)),
      tx = (2 * rx) / resolution,
      ty = (2 * ry) / resolution,
      // With a floating origin the centre snaps in float64 world units (light-space anchor ax, ay) and comes back.
      a = this.anchor,
      ax = a ? a[0] * xx + a[1] * xy + a[2] * xz : 0,
      ay = a ? a[0] * yx + a[1] * yy + a[2] * yz : 0,
      px = frustum ? centerX : a ? Math.round((centerX + ax) / tx) * tx - ax : Math.round(centerX / tx) * tx,
      py = frustum ? centerY : a ? Math.round((centerY + ay) / ty) * ty - ay : Math.round(centerY / ty) * ty,
      pz = centerZ,
      // Composed apart and checked before anything is published, so a rejected fit keeps the last good matrix.
      m = (this.fitScratch ??= new Float32Array(16));
    if (!(radius > 0) || !(depth > 0))
      throw new RangeError('Shadow bounds points have no light-space extent; give points that span some volume.');
    m.fill(0);
    m[0] = xx / rx;
    m[4] = xy / rx;
    m[8] = xz / rx;
    m[1] = yx / ry;
    m[5] = yy / ry;
    m[9] = yz / ry;
    m[2] = zx / depth;
    m[6] = zy / depth;
    m[10] = zz / depth;
    m[12] = -px / rx;
    m[13] = -py / ry;
    m[14] = 0.5 - pz / depth;
    m[15] = 1;
    // Not Number.isFinite, which boxes each fractional value per frame (cascades.ts fitCascades).
    for (let i = 0; i < 16; i++)
      if (m[i] - m[i] !== 0)
        throw new RangeError('Shadow bounds matrix is not finite; check the bounds for extreme values.');
    this.matrices.fill(0);
    this.matrices.set(m);
    this.ranges.fill(depth);
  }
  private fitScratch?: Float32Array;
  private identity(object: object): number {
    let id = this.objectIds.get(object);
    if (id === undefined) this.objectIds.set(object, (id = ++this.objectSerial));
    return id;
  }
  private mixFloat(hash: number, value: number): number {
    this.hashFloat[0] = value;
    return Math.imul(hash, 16777619) ^ this.hashWord[0];
  }
  /**
   * Whether an unmarked caster's node counts as moving this frame. A node that moves on two frames in a row leaves the
   * cached map (one redraw) and draws in the per-frame pass, so one moving car no longer redraws the whole still map
   * every frame; once it holds still for SETTLE_FRAMES frames it rejoins the cache (one more redraw). A single move,
   * such as placing an object, redraws the cache once and stays cached.
   */
  private mover(node: Mesh): boolean {
    let m = this.motion.get(node);
    if (!m) {
      m = { matrix: new Float32Array(node.matrix), serial: this.frameSerial, streak: 0, still: 0, moving: false };
      this.motion.set(node, m);
      return false;
    }
    if (m.serial === this.frameSerial) return m.moving;
    m.serial = this.frameSerial;
    const matrix = node.matrix;
    let changed = false;
    for (let i = 0; i < 16; i++)
      if (m.matrix[i] !== matrix[i]) {
        changed = true;
        m.matrix[i] = matrix[i];
      }
    if (changed) {
      m.still = 0;
      if (++m.streak >= 2) m.moving = true;
    } else {
      m.streak = 0;
      if (m.moving && ++m.still >= SETTLE_FRAMES) m.moving = false;
    }
    return m.moving;
  }
  /** Still-caster identity. A changed matrix, buffer, alpha map, or hidden bit redraws the whole cached atlas. */
  private mixStill(hash: number, primitive: ShadowPrimitive): number {
    hash = Math.imul(hash, 16777619) ^ this.identity(primitive.vertex);
    hash = Math.imul(hash, 16777619) ^ (primitive.vertexOffset ?? 0);
    hash = Math.imul(hash, 16777619) ^ this.identity(primitive.index);
    hash = Math.imul(hash, 16777619) ^ primitive.count;
    hash = Math.imul(hash, 16777619) ^ primitive.stride;
    hash = Math.imul(hash, 16777619) ^ (primitive.topology === 'line-list' ? 1 : 0);
    hash = Math.imul(hash, 16777619) ^ (primitive.node.id + 1);
    hash = Math.imul(hash, 16777619) ^ (primitive.alphaTexture ? this.identity(primitive.alphaTexture) : 0);
    hash = Math.imul(hash, 16777619) ^ (primitive.alphaSampler ? this.identity(primitive.alphaSampler) : 0);
    hash = this.mixFloat(hash, primitive.alpha ?? 1);
    hash = this.mixFloat(hash, primitive.cutoff ?? 0);
    hash = this.mixFloat(hash, primitive.texCoord ?? 0);
    hash = Math.imul(hash, 16777619) ^ (primitive.vertexAlpha === false ? 1 : 0);
    hash = Math.imul(hash, 16777619) ^ (primitive.hashed ? 1 : 0);
    const transform = primitive.alphaTransform;
    hash = Math.imul(hash, 16777619) ^ (transform?.length ?? 0);
    if (transform) for (let i = 0; i < transform.length; i++) hash = this.mixFloat(hash, transform[i]);
    const matrix = primitive.node.matrix;
    for (let i = 0; i < 16; i++) hash = this.mixFloat(hash, matrix[i]);
    const store = this.engine?.store,
      hidden = store && hiddenInTree(store, primitive.node.id) ? 1 : 0;
    return Math.imul(hash, 16777619) ^ hidden;
  }
  private casters(record: Source, level: number): readonly ShadowPrimitive[] {
    const all = this.allCasters(record, level);
    if (!this.colored || !all.some((p) => p.tinted)) return all;
    // A coloured map draws a caster that also tints in the tint pass alone: blocking it here too would darken twice.
    const out = ((record.untinted ??= [])[level] ??= []);
    out.length = 0;
    for (let i = 0; i < all.length; i++) if (!all[i].tinted) out.push(all[i]);
    return out;
  }
  private allCasters(record: Source, level: number): readonly ShadowPrimitive[] {
    const source = record.source;
    if ((!record.cast && !record.tint) || ('drawShadow' in source && source.drawShadow)) return emptyPrimitives;
    if ('id' in source) {
      // A core mesh is read directly: meshTriangles builds an object on every call, and this runs every pass.
      const geometry = source.geometry;
      if (!geometry) {
        const triangles = meshTriangles(source);
        return triangles?.kind === 'pbr' ? (triangles.source.shadowPrimitives ?? emptyPrimitives) : emptyPrimitives;
      }
      const buffers = this.engine!.geometryBuffers(geometry);
      if (!buffers) return emptyPrimitives;
      record.meshPrimitive ??= [
        {
          node: source,
          vertex: buffers.vertex,
          index: buffers.index,
          count: geometry.indices.length,
          stride: 24,
        },
      ];
      Object.assign(record.meshPrimitive[0], buffers, geometrySurface(geometry)?.caster).count =
        geometry.indices.length;
      return record.meshPrimitive;
    }
    const writer = (source as ShadowSource & { [shadowPrimitivesInto]?: (out: ShadowPrimitive[]) => boolean })[
      shadowPrimitivesInto
    ];
    if (writer) {
      const buffers = (record.primitiveBuffers ??= []),
        buffer = (buffers[level] ??= []);
      return writer.call(source, buffer) ? buffer : (source.shadowPrimitives ?? emptyPrimitives);
    }
    return source.shadowPrimitives ?? emptyPrimitives;
  }
  private depth(c: ShadowPassContext, cascade: number, cached: boolean): void {
    this.depthAttachment.view = (cached ? this.cachedViews : this.views)[cascade];
    this.depthAttachment.depthLoadOp = cached ? 'clear' : 'load';
    const pass = c.encoder.beginRenderPass(this.depthPass),
      matrix = this.cascadeMatrices[cascade];
    const level = this.primitiveDepth++;
    // Everything a pass keeps is reused: the per-level arrays, and per caster (node and primitive) one state object
    // stamped with the pass serial. Maps and sets cleared and refilled every pass were garbage every frame.
    const frame = (this.frames[level] ??= { records: [], primitives: [], pending: [], waiting: 0 }),
      serial = ++this.passSerial,
      section = sectionState(c),
      batches = (this.batches[level * 2 + (cached ? 1 : 0)] ??= new Map()),
      pending = frame.pending;
    try {
      const count = this.sources.length;
      frame.records.length = frame.primitives.length = count;
      for (let s = 0; s < count; s++) {
        const record = this.sources[s],
          primitives = this.casters(record, level);
        frame.records[s] = record;
        frame.primitives[s] = primitives;
        for (let i = 0; i < primitives.length; i++) {
          const primitive = primitives[i],
            state = this.casterState(level, primitive.node, primitive.primitive ?? primitive.index, serial);
          // Moving wins: a primitive still in one source and moving in another is drawn with the moving ones.
          if (state.still !== false)
            state.still =
              record.static || !(primitive.dynamic || primitive.instances || this.motion.get(primitive.node)?.moving);
        }
      }

      for (let i = 0; i < this.sources.length; i++) {
        const r = this.sources[i];
        const callback = 'drawShadow' in r.source ? r.source.drawShadow : undefined;
        if (!r.cast || ('disposed' in r.source && r.source.disposed)) continue;
        // Explicit static sources and drawShadow callbacks stay on one pass. Other sources carry both.
        if ((r.static || callback) && r.static !== cached) continue;
        if (callback) {
          const shadow = this.shadowContexts[cascade];
          shadow.context = c;
          shadow.pass = pass;
          // The function is a method on the source. Terrain, VAT and scatter read `this` inside it.
          callback.call(r.source, shadow);
          continue;
        }
        const primitives = frame.records[i] === r ? frame.primitives[i] : emptyPrimitives;
        for (let i = 0; i < primitives.length; i++) {
          const primitive = primitives[i],
            node = primitive.node;
          node.check();
          if (node.engine !== this.engine)
            throw new MargoError(
              'attached',
              'Shadow source belongs to another engine; use objects created by the same engine',
            );
          if (hiddenInTree(this.engine!.store, node.id)) continue;
          const state = this.casterState(level, node, primitive.primitive ?? primitive.index, serial);
          if (state.still !== cached || state.drawn) continue;
          state.drawn = true;
          if (!section && this.batchable(primitive)) {
            let byIndex = batches.get(primitive.vertex);
            if (!byIndex) batches.set(primitive.vertex, (byIndex = new Map()));
            let batch = byIndex.get(primitive.index);
            if (!batch)
              byIndex.set(
                primitive.index,
                (batch = { primitives: [], count: 0, matrices: new Float32Array(0), groups: [], packed: 0 }),
              );
            if (!batch.count) pending[frame.waiting++] = batch;
            batch.primitives[batch.count++] = primitive;
          } else this.draw(pass, primitive, matrix, cascade, section);
          if (cached) this.stats.staticDraws++;
          else this.stats.dynamicDraws++;
        }
      }
      for (let i = 0; i < frame.waiting; i++) {
        const batch = pending[i];
        if (batch.count < BATCH_MIN)
          for (let j = 0; j < batch.count; j++) this.draw(pass, batch.primitives[j], matrix, cascade, section);
        else this.drawBatch(pass, batch, matrix, cascade);
        batch.count = 0;
      }
      frame.waiting = 0;
    } catch (error) {
      for (let i = 0; i < frame.waiting; i++) pending[i].count = 0;
      frame.waiting = 0;
      try {
        pass.end();
      } catch {}
      throw error;
    } finally {
      this.primitiveDepth--;
    }
    pass.end();
  }
  /** The state of caster `node`'s primitive `key` in pass `serial`: made once, reset when the pass is new to it. */
  private casterState(level: number, node: Mesh, key: object, serial: number): CasterState {
    const states = (this.casterStates[level] ??= new Map());
    let byKey = states.get(node);
    if (!byKey) states.set(node, (byKey = new Map()));
    let state = byKey.get(key);
    if (!state) byKey.set(key, (state = { serial, still: undefined, drawn: false }));
    else if (state.serial !== serial) {
      state.serial = serial;
      state.still = undefined;
      state.drawn = false;
    }
    return state;
  }
  /** A plain core-mesh caster: 24-byte triangles, no alpha mask, displacement or instances. */
  private batchable(p: ShadowPrimitive): boolean {
    return (
      p.stride === 24 &&
      !p.instances &&
      !p.displacement &&
      !p.clip &&
      !p.opacity &&
      !p.animation &&
      !p.alphaTexture &&
      p.alphaTransform === undefined &&
      p.topology !== 'line-list' &&
      (p.alpha ?? 1) === 1 &&
      (p.cutoff ?? 0) === 0
    );
  }
  /** One instanced draw for every caster of `batch` (one geometry): world matrices packed once per frame and pass. */
  private drawBatch(pass: GPURenderPassEncoder, batch: Batch, matrix: Float32Array, cascade: number): void {
    const device = this.device!,
      n = batch.count;
    if (!this.batchPipeline) {
      const module = device.createShaderModule({ code: batchDepth });
      this.batchPipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex', buffers: casterBuffers(24) },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less-equal' },
      });
    }
    if (!this.batchCameras.length)
      for (let i = 0; i < 4; i++)
        this.batchCameras.push(
          device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
        );
    if (batch.packed !== this.frameSerial) {
      if (batch.matrices.length < n * 16) batch.matrices = new Float32Array(2 ** Math.ceil(Math.log2(n)) * 16);
      for (let i = 0; i < n; i++) batch.matrices.set(batch.primitives[i].node.matrix, i * 16);
      if (!batch.buffer || batch.buffer.size < batch.matrices.byteLength) {
        batch.buffer?.destroy();
        batch.buffer = device.createBuffer({
          size: batch.matrices.byteLength,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        batch.groups.length = 0;
      }
      device.queue.writeBuffer(batch.buffer, 0, batch.matrices as Float32Array<ArrayBuffer>, 0, n * 16);
      batch.packed = this.frameSerial;
    }
    const camera = this.batchCameras[cascade];
    device.queue.writeBuffer(camera, 0, matrix as Float32Array<ArrayBuffer>);
    const group = (batch.groups[cascade] ??= device.createBindGroup({
      layout: this.batchPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: camera } },
        { binding: 1, resource: { buffer: batch.buffer! } },
      ],
    }));
    const first = batch.primitives[0];
    pass.setPipeline(this.batchPipeline);
    pass.setBindGroup(0, group);
    pass.setVertexBuffer(0, first.vertex);
    pass.setIndexBuffer(first.index, 'uint32');
    pass.drawIndexed(first.count, n);
  }
  private clearBatches(): void {
    for (const level of this.batches)
      for (const byIndex of level?.values() ?? []) for (const batch of byIndex.values()) batch.buffer?.destroy();
    this.batches.length = 0;
    for (const buffer of this.batchCameras) buffer.destroy();
    this.batchCameras = [];
    this.batchPipeline = undefined;
  }
  private draw(
    pass: GPURenderPassEncoder,
    p: ShadowPrimitive,
    matrix: Float32Array,
    cascade: number,
    scene?: GPUBufferBinding,
    tinted = false,
  ): void {
    if (p.stride !== 24 && p.stride !== 80)
      throw new RangeError('Unsupported shadow vertex stride; use 24-byte or 80-byte vertices.');
    // A scene's `section` binding wins; a material's planes (union or intersection, settings.y) bind under their own name.
    const section = scene ?? p.clip,
      material = !scene && !!p.clip,
      hardware = material && p.clipHardware === true;
    const inst = p.instances;
    if (inst && !inst.count) return;
    if (inst && p.stride !== 80) throw new RangeError('Instanced shadow casters need 80-byte vertices');
    const displacement = p.displacement;
    if (displacement && p.stride !== 80) throw new RangeError('Displaced shadow casters need 80-byte vertices');
    const transform = p.alphaTransform;
    if (
      transform !== undefined &&
      (!(transform instanceof Float32Array) ||
        transform.length !== 8 ||
        transform.some((v) => !Number.isFinite(v)) ||
        p.stride !== 80)
    )
      throw new TypeError('Shadow alpha transform requires finite affine rows and PBR vertices');
    const opacity = p.opacity;
    if (opacity && p.stride !== 80) throw new RangeError('Opacity-mapped shadow casters need 80-byte vertices');
    const animation = p.animation;
    if (animation && p.stride !== 80) throw new RangeError('UV-animated shadow casters need 80-byte vertices');
    const lines = p.topology === 'line-list',
      solid = p.stride === 80 && p.vertexAlpha === false,
      hashed = (p.cutoff ?? 0) > 0 ? p.hashed : undefined,
      key =
        (displacement?.key ?? '') +
        (p.stride +
          (hashed ? 4096 : 0) +
          (animation ? 1024 : 0) +
          (transform ? 1 : 0) +
          (inst ? 2 : 0) +
          (lines ? 4 : 0) +
          (section ? 8 : 0) +
          (displacement ? 16 : 0) +
          (material ? 32 : 0) +
          (opacity ? 64 : 0) +
          (tinted ? 128 : 0) +
          (solid ? 256 : 0) +
          (hardware ? 512 : 0));
    let pipeline = this.pipelines.get(key);
    if (!pipeline) {
      let code = shadowDepth(p.stride === 80, !!transform);
      if (tinted)
        code = code
          .replace('@fragment fn fragment(i:Out){', '@fragment fn fragment(i:Out)->@location(0) vec4f{')
          .replace('{discard;}}', '{discard;}return vec4f(1);}');
      if (displacement) code = displacedDepth(code, 1, displacement);
      if (inst) code = instancedDepth(code);
      if (solid) code = solidVertexDepth(code);
      if (opacity) code = opacityDepth(code, 0);
      if (animation) code = animatedDepth(code, 0);
      if (hashed) code = hashed(code);
      if (section) code = clippedDepth(code, 3, material ? 'materialClip' : 'section', hardware);
      const module = this.device!.createShaderModule({ code });
      pipeline = tinted
        ? tintPipeline(this.device!, module, p.stride, !!displacement, !!inst, lines)
        : casterPipeline(this.device!, module, p.stride, !!displacement, !!inst, lines);
      this.pipelines.set(key, pipeline);
    }
    // Primitives sharing a node can have different alpha maps and geometry.
    const identity = p.primitive ?? p.index,
      records = nodeRecords(tinted ? this.tintDraws : this.draws, p.node);
    let record = records.get(identity);
    if (staleCaster(record, p, pipeline, displacement) || record.section !== section?.buffer) {
      if (record) for (const b of record.uniforms) b.destroy();
      records.delete(identity);
      // The closure below captures this block's const, not draw's pipeline: a captured function variable makes V8
      // allocate a context on every draw call, used or not; a block's is made only when the block runs.
      const made = pipeline;
      const uniforms: GPUBuffer[] = [],
        groups: GPUBindGroup[] = [];
      try {
        for (let i = 0; i < 4; i++) {
          const buffer = this.device!.createBuffer({
            size: transform ? 176 : 144,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
          });
          uniforms.push(buffer);
          groups.push(
            this.device!.createBindGroup({
              layout: pipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: { buffer } },
                { binding: 1, resource: p.alphaTexture ?? this.whiteView! },
                { binding: 2, resource: p.alphaSampler ?? this.alphaSampler! },
                ...(section ? [{ binding: 3, resource: section }] : []),
                ...(opacity ? opacityEntries(opacity) : []),
                ...(animation ? animationEntries(animation) : []),
              ],
            }),
          );
        }
      } catch (error) {
        for (const buffer of uniforms) buffer.destroy();
        throw error;
      }
      record = {
        uniforms,
        groups,
        values: new Float32Array(transform ? 44 : 36),
        vertex: p.vertex,
        index: p.index,
        pipeline,
        alpha: p.alphaTexture,
        sampler: p.alphaSampler,
        section: section?.buffer,
        displacement,
        opacity,
        animation,
        displaced: displacementGroup(this.device!, () => made.getBindGroupLayout(1), displacement),
      };
      records.set(identity, record);
    }
    drawCaster(
      pass,
      this.device!,
      pipeline,
      record.groups[cascade],
      record.uniforms[cascade],
      record.values as Float32Array<ArrayBuffer>,
      matrix,
      p,
      transform,
      record.displaced,
      inst,
    );
  }
  private clearDraws(): void {
    for (const draws of [this.draws, this.tintDraws]) {
      for (const records of draws.values()) for (const r of records.values()) for (const b of r.uniforms) b.destroy();
      draws.clear();
    }
    this.casterStates.length = 0;
    // Batches hold a geometry's buffers as keys: drop them with the casters they were built for.
    this.clearBatches();
  }
  private release(): void {
    this.clearDraws();
    for (const effect of this.effects) effect.dispose?.();
    for (const texture of [this.cached, this.combined, this.white, this.tintMap, this.tintDepth]) texture?.destroy();
    this.tintMap = this.tintDepth = this.tintSampler = undefined;
    this.tintViews = [];
    this.tintDepthViews = [];
    this.tintList.length = this.tintColors.length = 0;
    this.uniform?.destroy();
    this.nearestBuffer?.destroy();
    this.nearestRoute?.destroy();
    this.nearestBuffer = this.nearestPipeline = this.nearestGroup = this.combinedView = this.nearestRoute = undefined;
    this.nearestStale = true;
    this.cached = this.combined = this.white = undefined;
    this.whiteView = undefined;
    this.uniform = undefined;
    this.views = [];
    this.cachedViews = [];
    this.entries = [];
    this.pipelines.clear();
    this.shaders.clear();
    for (const shadow of this.shadowContexts) {
      shadow.context = undefined!;
      shadow.pass = undefined!;
    }
  }
  onDeviceRestored(engine: Engine): void {
    this.release();
    this.setup(engine);
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unfollow?.();
    this.unfollow = undefined;
    this.engine?.sceneOf(this)?.removePlugin(this.name);
    this.groups.clear();
    for (const r of this.sources) r.removeLighting?.();
    this.sources.length = 0;
    this.frames.length = 0;
    this.lightingOwners.clear();
    this.release();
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
