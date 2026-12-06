/// <reference lib="esnext.disposable" preserve="true" />
import { MargoError } from '@margoengine/math/errors';
import { rangeError } from '../../shared/errors.js';
import { hiddenInTree } from '../../shared/visibility.js';
import { vertexValues } from '../../shared/vertex-map.js';
import { clearPoseSource, setPoseSource, type PoseSource, type PrimitivePose } from '../../shared/pose-source.js';
import { poseVertices } from './pose.js';
import { morphTable, morphHeader, type MorphTable } from './morph-table.js';
import type { PBRModel, PBRPrimitive, PBRDeformationContext } from '@margoengine/gltf/pbr';
import type { Engine, EnginePlugin, FrameGraph, PassContext } from '@margoengine/core/extension';
import { invertMatrixStable } from '@margoengine/math/mat4';
import { ordinaryWeightBuffer } from './weight-buffer.js';
import { deformReaders } from './deform-readers.js';
import { multiplyMatrices } from '@margoengine/math/mat4';
import type { Interpolation } from './sampling.js';
import { sampleCursor } from './key-cursor.js';
import { DeformArena, weightRegion, type DispatchCache, type Slot, type SlotSpec } from './batch.js';
import type { SkinMeshPart, SkinningMode } from './shader.js';
import type { PointerChannels, PointerPlan } from './pointer.js';
import { applyKeyframeClip, type KeyframeClip } from './keyframes.js';
export { createMaterialAnimation } from './material-animation.js';
import {
  animationDocument,
  animationDefinition,
  animationChannel,
  animationSampler,
  animationNode,
  animationAccessor,
  animationIndex,
  animationPath,
  animationInterpolation,
  skinDefinition,
  morphDefinition,
} from './gltf.js';
export { sampleTrack, sampleTrackInto, type ClipMarker, type Interpolation } from './sampling.js';
export type { SkinningMode } from './shader.js';
export { Skeleton, Skin, type BoneData, type BonePose } from './skin.js';
export {
  createKeyframeClip,
  sampleKeyframes,
  applyKeyframeClip,
  segmentTime,
  bakeKeyframeClip,
  bakeKeyframeTrack,
  type KeyInterpolation,
  type KeyframeBlend,
  type KeyframePath,
  type KeyframeModelTarget,
  type Keyframe,
  type KeyframeTrackData,
  type KeyframeClipData,
  type KeyframeTrack,
  type KeyframeClip,
  type BakedChannel,
  type BakedSampler,
  type PropertyValueType,
  type PropertyTrackData,
  type PropertyKeyframeTrack,
} from './keyframes.js';
export {
  compileRigidClip,
  type RigidBinding,
  type RigidBone,
  type RigidClipOptions,
  type RigidKey,
} from './rigid.js';
export {
  AnimationGroup,
  type AnimationGroupMember,
  type AnimationGroupOptions,
  type AnimationGroupPlayer,
} from './group.js';
declare const GPUBufferUsage: { STORAGE: number; VERTEX: number; COPY_DST: number; COPY_SRC: number; UNIFORM: number };
interface Track {
  node: number;
  path: 'translation' | 'rotation' | 'scale' | 'weights';
  times: Float32Array;
  values: Float32Array;
  width: number;
  interpolation: Interpolation;
  sample: Float32Array;
  rotation?: number[];
  /** The key the previous frame's sample found (key-cursor.ts). */
  cursor: number;
}
/** What `MorphWeightPlayer` (morph-gpu.ts) gives the CPU pose: the weights its dispatch writes for a primitive. */
interface WeightSource {
  weightsInto(animation: Animation, primitive: PBRPrimitive, out: Float32Array): void;
}
interface Clip {
  name: string;
  duration: number;
  tracks: Track[];
  /** Binds the clip's KHR_animation_pointer material, light, camera and visibility channels on first playback. */
  bind?: () => KeyframeClip;
  bound?: KeyframeClip;
}
interface Deformation {
  primitive: PBRPrimitive;
  /** Where the primitive lives in the device's shared deformation buffers (batch.ts). */
  slot: Slot;
  /** The shared buffers holding its deformed vertices, morph weights and bone palette (at the slot's offsets). */
  readonly output: GPUBuffer;
  readonly weights: GPUBuffer;
  readonly bones: GPUBuffer;
  palette: Float32Array;
  // These private input buffers keep their last successfully queued upload.
  // The shared deformed output is still dispatched for every render.
  paletteBits: Uint32Array;
  /**
   * While `palette` is known to be on the GPU (a native writer took it), the next palette is computed here and compared
   * with `palette`; when it went up, or matched, the two swap, so the uploaded copy costs no copy. The views live in the
   * Animation's two palette arrays.
   */
  spare: Float32Array;
  spareBits: Uint32Array;
  /** The view this frame's palette was computed into: `palette`, or `spare` while the uploaded one is cached. */
  next: Float32Array;
  /** This frame's bone upload is pending in `upload`: the palette changed, or must be written regardless. */
  bonesChanged: boolean;
  uploadedWeights: Float32Array;
  bonesUploaded: boolean;
  weightsUploaded: boolean;
  bonesQueue?: GPUQueue;
  weightsQueue?: GPUQueue;
  uploadArgs: [GPUBuffer, number, Float32Array<ArrayBuffer>];
  joints: number[];
  /** The skin's inverse bind matrices, 16 floats per joint in joint order (joint i's start at i * 16). */
  inverseBind: Float32Array;
  /**
   * Reads the primitive's skin influences and morph deltas from the asset again, for the CPU pose: the copies made at
   * setup live on the GPU only, so a model that is never picked synchronously keeps none.
   */
  influences: () => Uint32Array;
  deltas: () => MorphTable;
  /** The CPU pose registered for synchronous queries (shared/pose-source.js), and what it last evaluated. */
  pose?: PoseSource;
  posed?: {
    vertices: Float32Array;
    revision: number;
    bind: Float32Array;
    influences: Uint32Array;
    deltas: MorphTable;
    palette: Float32Array;
    /** `palette` encoded by the skinning mode, when there is one. */
    encoded: Float32Array;
    weights: Float32Array;
    /** The weights a {@link WeightSource} gives, sampled into here before they are compared with `weights`. */
    sampled: Float32Array;
  };
  /**
   * The record of an earlier primitive of the same skinned node whose bone range this one shares (batch.ts `add`): it
   * computes, checks and uploads the palette for both. Unset for the first primitive of a node, or one placed apart.
   */
  leader?: Deformation;
}
/** Portable clip playback; clip index disambiguates repeated names. */
export interface AnimationState {
  version: 1;
  clip: number;
  time: number;
  playing: boolean;
  loop: boolean;
  speed: number;
}
/** Options for {@link Animation}. */
export interface AnimationOptions {
  /** Wrap time at the end of the clip. Default true; false holds the last frame. */
  loop?: boolean;
  /** Playback rate multiplier, finite and >= 0. Default 1. */
  speed?: number;
  /**
   * KHR_animation_pointer playback, opt-in so apps without pointer channels do not ship it: pass `pointerChannels`
   * from `@margoengine/animation/pointer`. Without it, pointer channels are skipped (still counted in the clip's
   * duration) and listed in `warnings`.
   */
  pointers?: PointerChannels;
  /**
   * How bones blend, opt-in so apps that do not use it do not ship it: pass `dualQuaternionSkinning` from
   * `@margoengine/animation/dqs`. Unset blends matrices linearly. Fixed for the Animation's life.
   */
  skinning?: SkinningMode;
  /**
   * Another model of the same file whose nodes are the joints, so this model's skin follows that model's pose, whatever
   * moves it. This Animation then has no clips of its own. Default: the model's own nodes.
   */
  skeleton?: PBRModel;
}
// Without the pointer entry: keep ordinary channels, skip and report pointer channels.
function skipPointers(model: PBRModel, def: ReturnType<typeof animationDefinition>, clip: string): PointerPlan {
  const ordinary: unknown[] = [],
    warnings: string[] = [];
  let duration = 0;
  def.channels.forEach((value, c) => {
    const channel = value as { sampler?: unknown; target?: { path?: unknown; extensions?: Record<string, unknown> } },
      pointer = channel?.target?.extensions?.KHR_animation_pointer as { pointer?: unknown } | undefined;
    if (channel?.target?.path !== 'pointer' && pointer === undefined) {
      ordinary.push(value);
      return;
    }
    const sampler = animationSampler(def.samplers[animationIndex(channel.sampler, def.samplers.length, 'sampler')]);
    duration = Math.max(duration, model.asset.accessor(sampler.input, 'SCALAR').at(-1) ?? 0);
    warnings.push(
      `Animation ${clip} channel ${c}: pointer ${String(pointer?.pointer)} is not played; pass pointers from @margoengine/animation/pointer (Animation.attach(model, {pointers: pointerChannels}))`,
    );
  });
  return { ordinary, nodes: [], duration, warnings };
}
const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
/** `count` identity matrices, back to back: the inverse binds of a skin that gives none. */
function identities(count: number): Float32Array {
  const out = new Float32Array(count * 16);
  for (let at = 0; at < out.length; at += 16) out[at] = out[at + 5] = out[at + 10] = out[at + 15] = 1;
  return out;
}
/** The inverse binds of a primitive with no skin (shared: nothing reads or writes it). */
const noBinds = new Float32Array(0);
/** Each mode's per-vertex data, per asset and glTF mesh: one array per primitive of the mesh, made once. */
const meshData = new WeakMap<SkinningMode, WeakMap<object, Map<number, Float32Array[]>>>();
/**
 * A skinning mode's `vertexData` for the file primitive `definition` of node `nodeIndex`, four numbers per vertex of
 * the file's primitive. The mode sees every primitive of the node's mesh, so parts of one surface agree at their seams.
 */
function modeVertexData(
  mode: SkinningMode,
  asset: PBRModel['asset'],
  doc: ReturnType<typeof animationDocument>,
  nodeIndex: number,
  definition: object,
): Float32Array {
  const meshIndex = (doc.nodes[nodeIndex] as { mesh?: unknown } | undefined)?.mesh,
    // The validated animation document carries no meshes: read them from the file's own.
    meshes = (asset as { doc?: { meshes?: { primitives?: unknown[] }[] } }).doc?.meshes,
    mesh = typeof meshIndex === 'number' ? meshes?.[meshIndex] : undefined,
    all = mesh?.primitives ?? [],
    at = all.indexOf(definition),
    primitives = at < 0 ? [definition] : all;
  let byAsset = meshData.get(mode);
  if (!byAsset) meshData.set(mode, (byAsset = new WeakMap()));
  let byMesh = byAsset.get(asset);
  if (!byMesh) byAsset.set(asset, (byMesh = new Map()));
  // A primitive the mesh does not list (a merged one) is its own surface, keyed apart from the file's meshes.
  const key = at < 0 ? -1 - nodeIndex : (meshIndex as number);
  let data = at < 0 ? undefined : byMesh.get(key);
  if (!data) {
    const parts: SkinMeshPart[] = primitives.map((value) => {
      const primitive = value as { attributes?: Record<string, unknown>; indices?: unknown; mode?: unknown },
        attributes = primitive.attributes ?? {},
        positions = asset.accessor(attributes.POSITION, 'VEC3'),
        count = positions.length / 3,
        extra = attributes.JOINTS_1 !== undefined && attributes.WEIGHTS_1 !== undefined,
        influences = extra ? 8 : 4,
        joints = new Float32Array(count * influences),
        weights = new Float32Array(count * influences);
      for (let set = 0; set < influences / 4; set++) {
        const ids = attributes['JOINTS_' + set],
          amounts = attributes['WEIGHTS_' + set];
        if (ids === undefined || amounts === undefined) continue;
        const j = asset.accessor(ids, 'VEC4'),
          w = asset.accessor(amounts, 'VEC4');
        for (let i = 0; i < count; i++)
          for (let c = 0; c < 4; c++) {
            joints[i * influences + set * 4 + c] = j[i * 4 + c];
            weights[i * influences + set * 4 + c] = w[i * 4 + c];
          }
      }
      const drawsTriangles = primitive.mode === undefined || primitive.mode === 4;
      return {
        positions,
        triangles: !drawsTriangles
          ? null
          : primitive.indices === undefined
            ? Uint32Array.from({ length: count - (count % 3) }, (_, i) => i)
            : asset.accessor(primitive.indices, 'SCALAR'),
        joints,
        weights,
        influences,
      };
    });
    data = mode.vertexData!(parts);
    if (data.length !== parts.length || data.some((d, i) => d.length !== (parts[i].positions.length / 3) * 4))
      throw new RangeError('Invalid skinning vertexData; the mode must return four numbers per vertex of each part');
    if (at >= 0) byMesh.set(key, data);
  }
  return data[Math.max(at, 0)];
}
const noInfluences = () => new Uint32Array(0);
const noTable: MorphTable = {
    count: 0,
    targets: 0,
    stride: 8,
    header: morphHeader(0),
    words: new Uint32Array(morphHeader(0)),
    floats: new Float32Array(morphHeader(0)),
  },
  noDeltas = () => noTable;
/** `a` times the 4x4 matrix at `b[at..at + 16]` into `out`: multiplyMatrices' arithmetic, in its order, with an offset. */
function multiplyAt(a: ArrayLike<number>, b: Float32Array, at: number, out: Float32Array): void {
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      out[c * 4 + r] =
        a[r] * b[at + c * 4] +
        a[4 + r] * b[at + c * 4 + 1] +
        a[8 + r] * b[at + c * 4 + 2] +
        a[12 + r] * b[at + c * 4 + 3];
}
// Only the ordinary same-realm native method has synchronous copy semantics
// known here. Custom writers may change inputs during the copy and restore
// them before returning, so comparing the input afterward cannot certify it.
function captureNativeQueue(): { prototype: object; writer: GPUQueue['writeBuffer'] } | undefined {
  try {
    const constructor = globalThis.GPUQueue,
      prototype = typeof constructor === 'function' ? constructor.prototype : undefined,
      writer = prototype && Object.getOwnPropertyDescriptor(prototype, 'writeBuffer')?.value;
    // A conservative host filter, not a security boundary for replaced intrinsics.
    if (
      prototype &&
      typeof writer === 'function' &&
      /^function writeBuffer\(\)\s*\{\s*\[native code\]\s*\}$/.test(Function.prototype.toString.call(writer))
    )
      return { prototype, writer };
  } catch {
    // Unknown host implementations keep the original unconditional upload path.
  }
}
const nativeQueue = /* @__PURE__ */ captureNativeQueue();
const lookupQueueGetter = Reflect.get(Object.prototype, '__lookupGetter__') as (
  this: object,
  property: string,
) => unknown;
/**
 * The mark a first-party queue sets on its own `writeBuffer` method to say that it copies its input before returning
 * and never changes it: the WebGL2 compatibility layer's CompatQueue. Without it, every held palette and morph weight
 * went up again each frame on that layer (known-bugs "Batch 132 audit: animation"). A host filter like the native one.
 */
const COPIES_INPUT = Symbol.for('margoengine.writeBuffer.copiesInput');
function reusableWriter(queue: GPUQueue, writer: GPUQueue['writeBuffer']): boolean {
  if (
    Object.hasOwn(queue, 'writeBuffer') ||
    typeof lookupQueueGetter !== 'function' ||
    lookupQueueGetter.call(queue, 'writeBuffer') !== undefined
  )
    return false;
  const prototype = Object.getPrototypeOf(queue);
  if (nativeQueue && writer === nativeQueue.writer && prototype === nativeQueue.prototype) return true;
  return (
    !!prototype &&
    Object.getOwnPropertyDescriptor(prototype, 'writeBuffer')?.value === writer &&
    (writer as unknown as Record<symbol, unknown>)[COPIES_INPUT] === true
  );
}
function writeInput(
  queue: GPUQueue,
  writer: GPUQueue['writeBuffer'],
  r: Deformation,
  buffer: GPUBuffer,
  offset: number,
  values: Float32Array<ArrayBuffer>,
): void {
  const args = r.uploadArgs;
  args[0] = buffer;
  args[1] = offset;
  args[2] = values;
  try {
    Reflect.apply(writer, queue, args);
  } finally {
    // A caller-owned morph view need not stay retained between renders.
    args[2] = undefined!;
  }
}
/** The Animations whose passes share a frame graph, and how many of those passes ran in the current execution. */
interface DeformGroup {
  members: Set<Animation>;
  ran: number;
  /** The batched dispatches of the members that last deformed together. */
  cache: DispatchCache;
}
const emptyCache = (): DispatchCache => ({ owners: [], version: -1, dispatches: [] });
const slotsOf = (owner: object): readonly Slot[] => (owner as Animation)['slots'];
const deformGroups = new WeakMap<FrameGraph, DeformGroup>();
const morphAttributes = ['POSITION', 'NORMAL', 'TANGENT'] as const;
/**
 * A primitive's morph deltas as a sparse table (morph-table.ts), read through `sparseAccessor` so no target is ever
 * dense: a 395-target head's body is 4.4 GB dense and 0.2 GB sparse.
 */
function morphDeltas(
  asset: PBRModel['asset'],
  targets: ReturnType<typeof morphDefinition>['targets'],
  count: number,
  sourceCount: number,
  stride: 8 | 12,
  vertexMap?: Uint32Array,
): MorphTable {
  return morphTable(
    targets.map((target) =>
      morphAttributes.map((name) =>
        target[name] === undefined ? undefined : asset.sparseAccessor(target[name], 'VEC3'),
      ),
    ),
    count,
    sourceCount,
    stride,
    vertexMap,
  );
}
/** Words of each primitive's morph table, by the definition or part it is made from, so copies build it once. */
const morphWords = new WeakMap<object, number>();
/** A deformation record; made outside setup's loop so it holds none of that loop's large temporaries. */
function deformationRecord(p: PBRPrimitive): Deformation {
  return {
    primitive: p,
    slot: undefined!,
    get output() {
      return this.slot.page.output.buffer!;
    },
    get weights() {
      return this.slot.page.weights.buffer!;
    },
    get bones() {
      return this.slot.page.bones.buffer!;
    },
    palette: new Float32Array(),
    paletteBits: new Uint32Array(),
    spare: new Float32Array(),
    spareBits: new Uint32Array(),
    next: new Float32Array(),
    bonesChanged: false,
    uploadedWeights: new Float32Array(p.weights.length),
    bonesUploaded: false,
    weightsUploaded: false,
    uploadArgs: [undefined!, 0, undefined!],
    joints: [],
    inverseBind: noBinds,
    influences: noInfluences,
    deltas: noDeltas,
  };
}
/**
 * A skinned primitive's influences as the deformation shader reads them: `stride` words per vertex, four joint indices
 * then four weights (float bits) for each of JOINTS_0 and, with `stride` 16, JOINTS_1, the weights normalised to sum 1.
 */
function packInfluences(
  asset: PBRModel['asset'],
  doc: ReturnType<typeof animationDocument>,
  attributes: ReturnType<typeof morphDefinition>['attributes'],
  count: number,
  sourceCount: number,
  stride: number,
  jointCount: number,
  vertexMap: Uint32Array | undefined,
): Uint32Array {
  const influenceBytes = new ArrayBuffer(Math.max(32, count * stride * 4)),
    jointIds = new Uint32Array(influenceBytes),
    influenceFloats = new Float32Array(influenceBytes),
    extra = stride >= 16;
  for (const name of Object.keys(attributes))
    if (/^(JOINTS|WEIGHTS)_/.test(name) && !/^(JOINTS|WEIGHTS)_[01]$/.test(name))
      throw new RangeError(
        'More than eight joint influences are unsupported; limit each vertex to JOINTS_0 and JOINTS_1',
      );
  const sets: Array<{ ids: Float32Array; weights: Float32Array }> = [];
  for (let set = 0; set < (extra ? 2 : 1); set++) {
    const jointIndex = attributes['JOINTS_' + set],
      weightIndex = attributes['WEIGHTS_' + set];
    if (jointIndex === undefined || weightIndex === undefined)
      throw new TypeError('Skin attributes require paired JOINTS_' + set + ' and WEIGHTS_' + set);
    const allIds = asset.accessor(jointIndex, 'VEC4'),
      allWeights = asset.accessor(weightIndex, 'VEC4');
    const jointAccessor = animationAccessor(doc, jointIndex);
    if (
      allIds.length !== sourceCount * 4 ||
      allWeights.length !== sourceCount * 4 ||
      (jointAccessor?.componentType !== 5121 && jointAccessor?.componentType !== 5123) ||
      jointAccessor?.normalized
    )
      throw new TypeError(
        'Invalid skin attributes; JOINTS_n must be unsigned byte or short VEC4, WEIGHTS_n VEC4, one per vertex',
      );
    const weightAccessor = animationAccessor(doc, weightIndex);
    if (
      !weightAccessor ||
      (weightAccessor.componentType !== 5126 &&
        weightAccessor.componentType !== 5121 &&
        weightAccessor.componentType !== 5123) ||
      (weightAccessor.componentType !== 5126 && !weightAccessor.normalized)
    )
      throw new TypeError(
        'Invalid skin weight component type; use float, or normalized unsigned byte or short weights',
      );
    sets.push({ ids: vertexValues(allIds, 4, vertexMap), weights: vertexValues(allWeights, 4, vertexMap) });
  }
  for (let i = 0; i < count; i++) {
    const weights = sets[0].weights;
    let sum = weights[i * 4] + weights[i * 4 + 1] + weights[i * 4 + 2] + weights[i * 4 + 3];
    if (extra) {
      const weights = sets[1].weights;
      sum += weights[i * 4] + weights[i * 4 + 1] + weights[i * 4 + 2] + weights[i * 4 + 3];
    }
    if (sum <= 0) throw new RangeError('Skin weights must have a positive sum');
    for (let set = 0; set < sets.length; set++)
      for (let c = 0; c < 4; c++) {
        const { ids, weights } = sets[set],
          at = i * 4 + c,
          base = i * stride + set * 8;
        if (!Number.isInteger(ids[at]) || ids[at] < 0 || ids[at] >= jointCount || weights[at] < 0)
          throw new RangeError(
            'Invalid skin joint/weight; joint indices must address the skin joints and weights must be >= 0',
          );
        jointIds[base + c] = ids[at];
        influenceFloats[base + 4 + c] = weights[at] / sum;
      }
  }
  return jointIds;
}
function record(
  pass: GPUComputePassEncoder,
  d: { pipeline: GPUComputePipeline; group: GPUBindGroup; x: number; y: number },
): void {
  pass.setPipeline(d.pipeline);
  pass.setBindGroup(0, d.group);
  pass.dispatchWorkgroups(d.x, d.y);
}
/**
 * Plays a glTF model's animation clips on the GPU: node translation, rotation and scale, skinning and morph targets. Add it to the engine with {@link Animation.attach}; it advances each frame and removes itself when the model is disposed.
 *
 * Defaults: plays clip 0, looping, at speed 1 (see {@link AnimationOptions}).
 *
 * @example
 * ```ts
 * const model = await loadGLTF(engine, 'character.glb');
 * const animation = Animation.attach(model);
 * animation.play('Walk');
 * ```
 */
export class Animation implements EnginePlugin {
  readonly name: string;
  readonly clips: readonly Clip[];
  /**
   * One line per KHR_animation_pointer channel the clips skip: valid pointers this player cannot drive (an extension
   * it does not know, `extras`, a property the asset leaves undefined, a target no scene node or primitive uses).
   */
  readonly warnings: readonly string[];
  playing = true;
  /** Seconds into the current clip. Wraps at the clip's end while `loop` is on; jump with `seek`. */
  time = 0;
  clip = 0;
  /** `time` moved since the pose was last applied (a replayed `advanceTime` step poses on the next frame). */
  private due = false;
  private device?: GPUDevice;
  private arena?: DeformArena;
  private resources: Deformation[] = [];
  /**
   * The records that compute and upload a palette, in bone-offset order. Their palettes sit back to back in two
   * Float32Arrays (live and uploaded), so when their bone ranges are contiguous in one page one write uploads them all.
   */
  private leaders: Deformation[] = [];
  /** The two whole palette arrays of the last placement, so a single write needs no new view. */
  private wholes: Float32Array[] = [new Float32Array(), new Float32Array()];
  /** The distinct nodes of `resources`, so the hidden check walks each node's ancestry once. */
  private deformedNodes: PBRPrimitive['node'][] = [];
  /** The resources' slots, in order (the arena's view of this Animation). */
  private slots: Slot[] = [];
  /** This Animation's own dispatches, for deformation outside a shared frame-graph pass. */
  private readonly cache: DispatchCache = emptyCache();
  private readonly inverse = new Float32Array(16);
  private readonly joint = new Float32Array(16);
  private readonly product = new Float32Array(16);
  private readonly workspace = new Float64Array(52);
  private readonly quaternion: number[] = [0, 0, 0, 1];
  private disposed = false;
  /**
   * The model's primitives grouped by node: node n's are `primitives[groupItems[k]]` for k from groupStart[n] to
   * groupStart[n + 1]. Built by validate(); each frame re-checks it and the morph widths without allocating.
   */
  private groupStart = new Int32Array(1);
  private groupItems = new Int32Array(0);
  private unsubscribe?: () => void;
  /** The model whose nodes are the joints: this one, or `options.skeleton`. */
  private readonly joints: PBRModel;
  /**
   * Set by `MorphWeightPlayer` (morph-gpu.ts) while it writes this Animation's morph weights on the GPU: then
   * `primitive.weights` does not say what is drawn, so the CPU pose takes the player's samples, its shader's arithmetic
   * on the CPU (KB-BVH-SYNCPOSE-MORPHGPU1). At `remove` the player writes the weights last drawn back into
   * `primitive.weights` and clears this.
   */
  private weightSource?: WeightSource;
  private readonly prepareDeformation = (context: PBRDeformationContext) => this.deform(context);
  /** The deformation group of the frame graph this Animation's pass is in. */
  private group?: DeformGroup;
  private readonly createDeformationRenderer = (model: PBRModel, device: GPUDevice) => {
    const renderer = new Animation(model, this.options);
    renderer.playing = false;
    try {
      renderer.setup(model.root.engine, device);
      return { prepare: renderer.prepareDeformation, dispose: () => renderer.dispose() };
    } catch (error) {
      renderer.dispose();
      throw error;
    }
  };
  private readonly rest: Array<{
    position: [number, number, number];
    scale: [number, number, number];
    rotation: number[];
  }>;
  constructor(
    readonly model: PBRModel,
    readonly options: AnimationOptions = {},
  ) {
    this.name = 'animation:' + model.name;
    this.validate();
    this.joints = options.skeleton ?? model;
    this.rest = model.nodes.map((node) => {
      const t = node.engine.store.transforms,
        id = node.id;
      return {
        position: [t.x[id], t.y[id], t.z[id]],
        scale: [t.sx[id], t.sy[id], t.sz[id]],
        rotation: [t.qx[id], t.qy[id], t.qz[id], t.qw[id]],
      };
    });
    const doc = animationDocument(model.asset.doc),
      warnings: string[] = [];
    // A model on another's skeleton plays nothing itself: that model's player moves the joints.
    this.clips = (options.skeleton ? [] : doc.animations).map((value, id) => {
      const def = animationDefinition(value);
      const label = def.name ?? String(id),
        plan = options.pointers ? options.pointers(model, def, label) : skipPointers(model, def, label);
      warnings.push(...plan.warnings);
      const destinations = new Set<string>();
      const track = (node: number, path: Track['path'], samplerId: unknown): Track => {
        if (animationNode(doc.nodes[node]).matrix)
          throw new TypeError(
            'Invalid animation target; glTF animations cannot drive a node that has a matrix, give it translation/rotation/scale',
          );
        const key = node + ':' + path;
        if (destinations.has(key))
          throw new RangeError(
            'Duplicate animation target; give each node and path (translation, rotation, scale, weights) one channel per animation',
          );
        destinations.add(key);
        const sampler = animationSampler(def.samplers[animationIndex(samplerId, def.samplers.length, 'sampler')]),
          times = model.asset.accessor(sampler.input, 'SCALAR'),
          interpolation = animationInterpolation(sampler.interpolation);
        let ordered = true;
        for (let i = 0; i < times.length && ordered; i++)
          ordered = !(times[i] < 0 || (i > 0 && times[i] <= times[i - 1]));
        if (!ordered)
          throw new RangeError(
            'Invalid animation time/interpolation; keyframe times must be >= 0 and strictly increasing',
          );
        if (
          animationAccessor(doc, sampler.input)?.componentType !== 5126 ||
          animationAccessor(doc, sampler.output)?.componentType !== 5126
        )
          throw new TypeError(
            'Animation accessors must be Float32; re-export the glTF without quantised animation data',
          );
        // The node's first primitive in model order, from the grouping validate() built: no search per channel.
        const first = this.groupStart[node] < this.groupStart[node + 1] ? this.groupItems[this.groupStart[node]] : -1,
          weights = first < 0 ? undefined : model.primitives[first].weights.length;
        const width = path === 'rotation' ? 4 : path === 'weights' ? (weights ?? 0) : 3;
        if (!width)
          throw new TypeError(
            'Animation target has no morph weights; animate weights only on a node whose mesh has morph targets',
          );
        const values = model.asset.accessor(
            sampler.output,
            path === 'weights' ? 'SCALAR' : path === 'rotation' ? 'VEC4' : 'VEC3',
          ),
          factor = interpolation === 'CUBICSPLINE' ? 3 : 1;
        if (values.length !== times.length * width * factor)
          throw new RangeError(
            'Animation output count mismatch; the output accessor needs one value per key (three per key for CUBICSPLINE)',
          );
        return {
          node,
          path,
          times,
          values,
          width,
          interpolation,
          sample: new Float32Array(width),
          ...(path === 'rotation' ? { rotation: [0, 0, 0, 1] } : {}),
          cursor: 0,
        };
      };
      const tracks: Track[] = plan.ordinary.map((value) => {
        const channel = animationChannel(value);
        return track(
          animationIndex(channel.target.node, model.nodes.length, 'node'),
          animationPath(channel.target.path),
          channel.sampler,
        );
      });
      // Pointer node channels: a node's TRS or weights by pointer and by an ordinary channel is a duplicate.
      for (const channel of plan.nodes) tracks.push(track(channel.node, channel.path, channel.sampler));
      return {
        name: def.name ?? 'Animation ' + id,
        duration: Math.max(plan.duration, ...tracks.map((t) => t.times.at(-1)!)),
        tracks,
        ...(plan.bind ? { bind: plan.bind } : {}),
      };
    });
    this.warnings = warnings;
  }
  static attach(model: PBRModel, options: AnimationOptions = {}): Animation {
    const animation = new Animation(model, options),
      engine = model.root.engine;
    // Into the model's scene: the deform pass runs only in the frame graph of the scene that draws the model.
    engine.use(animation, engine.sceneOf(model) ?? model.root.scene);
    return animation;
  }
  private validate(): void {
    this.groupPrimitives();
    this.checkWidths();
    this.checkOptions();
  }
  /** Groups the primitives by node (once, and again only if `model.primitives` changes). */
  private groupPrimitives(): void {
    const primitives = this.model.primitives,
      start = new Int32Array(this.model.nodes.length + 1),
      items = new Int32Array(primitives.length);
    for (const primitive of primitives) start[primitive.nodeIndex + 1]++;
    for (let n = 0; n < start.length - 1; n++) start[n + 1] += start[n];
    const fill = start.slice(0, -1);
    primitives.forEach((primitive, i) => (items[fill[primitive.nodeIndex]++] = i));
    this.groupStart = start;
    this.groupItems = items;
  }
  /** True when the grouping still names every primitive of the model under its current node. */
  private grouped(): boolean {
    const primitives = this.model.primitives,
      start = this.groupStart,
      items = this.groupItems;
    if (primitives.length !== items.length || start.length !== this.model.nodes.length + 1) return false;
    for (let n = 0; n + 1 < start.length; n++)
      for (let k = start[n]; k < start[n + 1]; k++) if (primitives[items[k]]?.nodeIndex !== n) return false;
    return true;
  }
  /** Every primitive of a node has as many morph weights as the node's first. */
  private checkWidths(): void {
    const primitives = this.model.primitives,
      start = this.groupStart,
      items = this.groupItems;
    for (let n = 0; n + 1 < start.length; n++)
      for (let k = start[n] + 1; k < start[n + 1]; k++)
        if (primitives[items[k]].weights.length !== primitives[items[start[n]]].weights.length)
          throw new RangeError(
            "Morph target counts must match across a node's primitives; give every primitive of the mesh the same targets",
          );
  }
  /** The per-frame form of validate(): the same checks and errors, with no allocation unless the primitives changed. */
  private checkFrame(): void {
    if (!this.grouped()) this.groupPrimitives();
    this.checkWidths();
    this.checkOptions();
  }
  private checkOptions(): void {
    if (
      (this.options.loop !== undefined && typeof this.options.loop !== 'boolean') ||
      !Number.isFinite(this.options.speed ?? 1) ||
      (this.options.speed ?? 1) < 0
    )
      throw new RangeError('Invalid animation options; loop must be a boolean and speed a finite number >= 0');
    const skeleton = this.options.skeleton;
    if (skeleton !== undefined && skeleton.nodes?.length !== this.model.nodes.length)
      throw new TypeError('Invalid skeleton option; pass a model of the same file, with the same nodes');
    const skinning = this.options.skinning;
    if (
      skinning !== undefined &&
      (typeof skinning?.shader !== 'function' ||
        typeof skinning.encode !== 'function' ||
        (skinning.blend !== undefined && typeof skinning.blend !== 'function') ||
        (skinning.vertexData !== undefined && typeof skinning.vertexData !== 'function'))
    )
      throw new TypeError('Invalid skinning option; pass dualQuaternionSkinning from @margoengine/animation/dqs');
    if (this.options.pointers !== undefined && typeof this.options.pointers !== 'function')
      throw new TypeError(
        'Animation pointers option must be pointerChannels; import it from @margoengine/animation/pointer',
      );
  }
  play(clip: string | number = 0): this {
    if (this.disposed) throw new MargoError('disposed', 'Animation is disposed; create a new Animation');
    const id = typeof clip === 'string' ? this.clips.findIndex((c) => c.name === clip) : clip;
    if (!Number.isInteger(id) || id < 0 || id >= this.clips.length)
      throw new RangeError('Unknown animation clip; pass a clip name or an index from animation.clips');
    for (const [i, rest] of this.rest.entries())
      this.model.nodes[i].setPosition(rest.position).setScale(rest.scale).setQuaternion(rest.rotation);
    this.clip = id;
    this.time = 0;
    this.playing = true;
    this.apply(0);
    return this;
  }
  captureState(): AnimationState {
    if (this.disposed) throw new MargoError('disposed', 'Cannot capture a disposed Animation; use a live player');
    return {
      version: 1,
      clip: this.clip,
      time: this.time,
      playing: this.playing,
      loop: this.options.loop ?? true,
      speed: this.options.speed ?? 1,
    };
  }
  restoreState(state: AnimationState): this {
    if (
      this.disposed ||
      !state ||
      state.version !== 1 ||
      !Number.isInteger(state.clip) ||
      state.clip < 0 ||
      state.clip >= Math.max(1, this.clips.length) ||
      !Number.isFinite(state.time) ||
      state.time < 0 ||
      typeof state.playing !== 'boolean' ||
      typeof state.loop !== 'boolean' ||
      !Number.isFinite(state.speed) ||
      state.speed < 0
    )
      throw new MargoError('state', 'Invalid Animation state; restore a snapshot of this model');
    this.clip = state.clip;
    this.options.loop = state.loop;
    this.options.speed = state.speed;
    this.seek(state.time);
    this.playing = state.playing;
    return this;
  }
  seek(time: number): this {
    if (!Number.isFinite(time) || time < 0 || this.disposed)
      throw new RangeError('Invalid animation time; seek to a finite time >= 0 on a live Animation');
    this.time = time;
    this.apply(time);
    return this;
  }
  /** Set every model target with this glTF extras.targetNames name, across all mesh nodes. */
  setMorph(name: string, weight: number): void;
  /** Set one target on a specific glTF mesh node. */
  setMorph(node: number, target: number, weight: number): void;
  setMorph(node: number | string, target: number, weight = NaN): void {
    if (typeof node === 'string') {
      const matches: [PBRPrimitive, number][] = [];
      for (const p of this.model.primitives)
        for (let i = 0; i < p.targetNames.length; i++)
          if (p.targetNames[i] === node && i < p.weights.length) matches.push([p, i]);
      if (!matches.length || !Number.isFinite(Math.fround(target)) || this.disposed)
        throw this.morphError(`name ${JSON.stringify(node)}`);
      for (const [p, i] of matches) p.weights[i] = target;
      return;
    }
    // Index loops, no filtered copy: keyframe and group playback call this per weight per frame.
    const primitives = this.model.primitives;
    let found = false,
      fits = Number.isInteger(target) && target >= 0;
    for (let i = 0; i < primitives.length; i++)
      if (primitives[i].nodeIndex === node) {
        found = true;
        if (target >= primitives[i].weights.length) fits = false;
      }
    if (!found || !fits || !Number.isFinite(Math.fround(weight)) || this.disposed) {
      throw this.morphError(`node ${node}, target ${target}`);
    }
    for (let i = 0; i < primitives.length; i++)
      if (primitives[i].nodeIndex === node) primitives[i].weights[target] = weight;
  }
  private morphError(request: string): RangeError {
    const candidates = new Map<number, number>();
    for (const p of this.model.primitives) if (p.weights.length) candidates.set(p.nodeIndex, p.weights.length);
    return rangeError(
      'Invalid morph target/weight; pass a morph target index the node has and a finite weight, on a live Animation; ' +
        `requested ${request}; available ` +
        ([...candidates].map(([index, count]) => `node ${index}: ${count} targets`).join(', ') || 'no morphed nodes'),
      'geometry',
    );
  }
  private apply(time: number): void {
    this.due = false;
    const clip = this.clips[this.clip];
    if (!clip) return;
    const t = (this.options.loop ?? true) && clip.duration > 0 ? time % clip.duration : Math.min(time, clip.duration);
    if (!this.grouped()) this.groupPrimitives();
    for (let i = 0; i < clip.tracks.length; i++) {
      const track = clip.tracks[i];
      // Each track carries its own scratch, so filtering or reordering a clip's tracks keeps it allocation-free.
      const value = sampleCursor(track, t, track.path === 'rotation', track.sample),
        node = this.model.nodes[track.node];
      // The transform refs check the node and the values (the sampler leaves only finite Float32 values); their
      // setters write the same lanes as setPosition and setScale without those methods' per-call array scan.
      if (track.path === 'translation') node.position.set(value[0], value[1], value[2]);
      // A zero scale key is valid (glTF 2.0 section 3.5.3): pop-in animations start from it.
      else if (track.path === 'scale') node.scale.set(value[0], value[1], value[2]);
      else if (track.path === 'rotation') {
        if (value.length !== 4) node.setQuaternion(Array.from(value));
        else {
          for (let c = 0; c < 4; c++) this.quaternion[c] = value[c];
          node.setQuaternion(this.quaternion);
        }
      } else {
        node.check();
        const primitives = this.model.primitives,
          items = this.groupItems;
        for (let k = this.groupStart[track.node]; k < this.groupStart[track.node + 1]; k++)
          primitives[items[k]].weights.set(value);
      }
    }
    if (clip.bind) applyKeyframeClip((clip.bound ??= clip.bind()), t);
  }
  setup(engine: Engine, device = engine.gpu): void {
    if (engine !== this.model.root.engine || this.model.disposed || this.disposed)
      throw new MargoError(
        'attached',
        'Animation model is disposed or belongs to another engine; attach the Animation to the engine that loaded the model',
      );
    if (!device)
      throw new MargoError(
        'unsupported',
        'Animation requires WebGPU; use a browser with WebGPU or leave skinning and morphing out; see https://margoengine.com/errors#webgpu',
      );
    this.device = device;
    this.unsubscribe?.();
    this.unsubscribe = this.model.onDispose(() => this.destroy());
    const arena = (this.arena = DeformArena.of(device)),
      records: Deformation[] = [],
      specs: SlotSpec[] = [];
    const doc = animationDocument(this.model.asset.doc);
    for (const p of this.model.primitives) {
      const definition = morphDefinition(p.definition),
        targets = definition.targets,
        skinId = animationNode(doc.nodes[p.nodeIndex]).skin;
      const skinValue = typeof skinId === 'number' ? doc.skins[skinId] : undefined;
      if (skinId !== undefined && (typeof skinId !== 'number' || !Number.isInteger(skinId) || skinId < 0 || !skinValue))
        throw new TypeError(
          'Missing glTF skin; the node must reference a skin index that exists in the glTF skins array',
        );
      if (!targets.length && skinId === undefined) continue;
      // A part of a split primitive reads the definition's per-vertex accessors through its vertexMap.
      const count = p.vertices.length / 20,
        record = deformationRecord(p),
        asset = this.model.asset,
        vertexMap = p.part?.vertexMap,
        // Vertices of the file's primitive, which every per-vertex accessor of the definition has one element for.
        sourceCount = vertexMap ? asset.accessor(definition.attributes.POSITION, 'VEC3').length / 3 : count;
      // Checked now from the document (reading the deltas here would make them all); packed only for the first copy of
      // the primitive placed on the device (the others share it).
      for (const target of targets)
        for (const name of morphAttributes) {
          const id = target[name],
            def =
              id === undefined
                ? undefined
                : (asset.doc.accessors?.[id as number] as {
                    count?: unknown;
                    type?: unknown;
                  });
          if (id !== undefined && (def?.type !== 'VEC3' || def.count !== sourceCount))
            throw new RangeError('Morph target count mismatch; every morph attribute needs one VEC3 per vertex');
        }
      let inverseBind: Float32Array = noBinds,
        joints: number[] = [];
      const attributes = definition.attributes,
        extra = skinId !== undefined && (attributes.JOINTS_1 !== undefined || attributes.WEIGHTS_1 !== undefined),
        dataMode = skinId !== undefined && this.options.skinning?.vertexData ? this.options.skinning : undefined,
        // Joints and weights (twice with eight influences), then the mode's four numbers per vertex.
        joined = extra ? 16 : 8,
        stride = joined + (dataMode ? 4 : 0);
      let jointIds: Uint32Array = new Uint32Array(8);
      if (skinId !== undefined) {
        const skin = skinDefinition(skinValue, this.model.nodes.length);
        joints = skin.joints;
        inverseBind =
          skin.inverseBindMatrices === undefined
            ? identities(joints.length)
            : this.model.asset.accessor(skin.inverseBindMatrices, 'MAT4');
        if (
          skin.inverseBindMatrices !== undefined &&
          animationAccessor(doc, skin.inverseBindMatrices)?.componentType !== 5126
        )
          throw new TypeError('Inverse bind matrices must be Float32; re-export the glTF without quantised matrices');
        if (inverseBind.length !== joints.length * 16)
          throw new RangeError('Inverse bind matrix count mismatch; the skin needs one 4x4 matrix per joint');
        const jointCount = joints.length;
        const nodeIndex = p.nodeIndex,
          primitiveDefinition = p.definition as object;
        record.influences = () => {
          const ids = packInfluences(asset, doc, attributes, count, sourceCount, stride, jointCount, vertexMap);
          if (dataMode) {
            const data = vertexValues(
                modeVertexData(dataMode, asset, doc, nodeIndex, primitiveDefinition),
                4,
                vertexMap,
              ),
              floats = new Float32Array(ids.buffer, ids.byteOffset, ids.length);
            for (let i = 0; i < count; i++)
              for (let c = 0; c < 4; c++) {
                const value = data[i * 4 + c];
                if (!Number.isFinite(value))
                  throw new RangeError('Invalid skinning vertexData; every number must be finite');
                floats[i * stride + joined + c] = value;
              }
          }
          return ids;
        };
        jointIds = record.influences();
      }
      const mode = this.options.skinning,
        shares = joints.length
          ? mode?.share?.((doc.nodes[p.nodeIndex] as { extras?: unknown } | undefined)?.extras)
          : undefined;
      if (joints.length && mode?.share) {
        // A mode that reads shares reads every vertex's: a node without them is all the mode's own blend (65535).
        let owned: ArrayLike<number> | undefined;
        if (shares) {
          if (shares.length !== sourceCount)
            throw new RangeError('Invalid skin share count; the node needs one share per vertex of its primitive');
          owned = vertexValues(shares, 1, vertexMap);
          for (let i = 0; i < count; i++)
            if (!(owned[i] >= 0 && owned[i] <= 1))
              throw new RangeError('Invalid skin share; each vertex needs a finite share between 0 and 1');
        }
        const pack = (ids: Uint32Array) => {
          for (let i = 0; i < count; i++)
            ids[i * stride] = (ids[i * stride] & 0xffff) | ((owned ? Math.round(owned[i] * 65535) : 65535) << 16);
          return ids;
        };
        pack(jointIds);
        // The CPU pose reads the influences again: with the shares in them, as the GPU has them.
        const unpacked = record.influences;
        record.influences = () => pack(unpacked());
      }
      record.joints = joints;
      record.inverseBind = inverseBind;
      const entryWords = targets.some((target) => target.TANGENT !== undefined) ? 12 : 8,
        morphOwner = vertexMap ?? p.definition;
      let built: MorphTable | undefined;
      if (targets.length) {
        record.deltas = () => morphDeltas(asset, targets, count, sourceCount, entryWords, vertexMap);
        // The table's size places the primitive; the first copy builds it once and hands it to the arena.
        if (!morphWords.has(morphOwner)) {
          built = record.deltas();
          morphWords.set(morphOwner, built.words.length);
        }
      }
      const tableWords = targets.length ? morphWords.get(morphOwner)! : 0;
      if (!joints.length) {
        record.palette = Float32Array.from(identity);
        record.paletteBits = new Uint32Array(record.palette.buffer);
      }
      records.push(record);
      specs.push({
        primitive: p,
        count,
        targets: targets.length,
        joints: joints.length,
        extra,
        mode: joints.length ? this.options.skinning : undefined,
        asset: this.model.asset,
        definition: p.definition,
        skin: skinId,
        morphWords: tableWords,
        morphStride: entryWords,
        deltas: () => {
          const table = built ?? record.deltas();
          built = undefined;
          return table.words;
        },
        influences: () => jointIds.subarray(0, joints.length ? count * stride : 0),
      });
    }
    // One placement for the whole model, so its primitives grow the shared buffers at most once. The bind-pose
    // vertices and current weights go up with them; bones are uploaded with the first deformation.
    const slots = arena.add(specs);
    this.slots.push(...slots);
    // Compile the pipelines the model needs while it loads, not on its first frame.
    for (const slot of slots) arena.pipeline(slot.extra, slot.mode);
    records.forEach((record, i) => {
      record.slot = slots[i];
      // A primitive sharing an earlier one's bone range shares its palette: same node, so same joints and binds.
      record.leader = records.slice(0, i).find((r) => r.slot.bones === slots[i].bones && !r.leader);
    });
    // The palettes of this placement in two arrays, in bone-offset order, identity until the first deformation.
    const leaders = records
        .filter((r) => r.joints.length && !r.leader)
        .sort((a, b) => a.slot.bones.offset - b.slot.bones.offset),
      floats = leaders.reduce((sum, r) => sum + r.joints.length * 16, 0),
      live = new Float32Array(floats),
      spare = new Float32Array(floats);
    let at = 0;
    for (const r of leaders) {
      const length = r.joints.length * 16;
      r.palette = live.subarray(at, at + length);
      r.spare = spare.subarray(at, at + length);
      for (let j = 0; j < length; j += 16) r.palette.set(identity, j);
      r.paletteBits = new Uint32Array(live.buffer, at * 4, length);
      r.spareBits = new Uint32Array(spare.buffer, at * 4, length);
      at += length;
    }
    this.leaders.push(...leaders);
    this.wholes = [live, spare];
    this.followLeaders(records);
    records.forEach((record, i) => {
      const weights = record.primitive.weights;
      if (weights.length && weights.byteLength <= weightRegion(slots[i].targets) * 4)
        device.queue.writeBuffer(record.weights, slots[i].weights.offset * 4, weights as Float32Array<ArrayBuffer>);
    });
    this.resources.push(...records);
    // A skinning mode without a CPU `blend` exists only as WGSL: with one there is no CPU pose, and a synchronous query
    // says so.
    if (!this.options.skinning || this.options.skinning.blend)
      for (const record of records) setPoseSource(record.primitive, (record.pose = () => this.cpuPose(record)));
    for (const record of records)
      if (!this.deformedNodes.includes(record.primitive.node)) this.deformedNodes.push(record.primitive.node);
    this.model.prepareDeformation = this.prepareDeformation;
    this.model.createDeformationRenderer = this.createDeformationRenderer;
  }
  onPreUpdate(delta: number): void {
    if (this.model.disposed) {
      this.model.root.engine.sceneOf(this)?.removePlugin(this.name);
      return;
    }
    this.checkFrame();
    this.advanceTime(delta);
    if (this.due) this.apply(this.time);
  }
  /**
   * Moves the clip clock by `delta` seconds times `speed`, wrapping or stopping at the clip's end as `loop` says: the
   * CPU part of the frame update, which a seek from `@margoengine/cutscene/seek` replays. It poses nothing; the next
   * frame update applies the pose at the time reached.
   */
  advanceTime(delta: number): void {
    if (!Number.isFinite(delta) || delta < 0)
      throw new RangeError('Invalid animation delta; pass a finite delta >= 0 seconds');
    if (!this.playing || this.disposed) return;
    this.time += delta * (this.options.speed ?? 1);
    const duration = this.clips[this.clip]?.duration ?? 0;
    // A looping clip keeps `time` inside the clip, as `loop` says, so a scrub bar or a save reads the shown frame.
    if ((this.options.loop ?? true) && duration > 0) this.time %= duration;
    this.due = true;
    if (this.options.loop === false && this.time >= (this.clips[this.clip]?.duration ?? Infinity)) this.playing = false;
  }
  registerPasses(graph: FrameGraph): void {
    let group = deformGroups.get(graph);
    if (!group) deformGroups.set(graph, (group = { members: new Set(), ran: 0, cache: emptyCache() }));
    group.members.add(this);
    this.group = group;
    graph.add({ name: this.name, order: -10, execute: (c) => this.deformAll(c) });
  }
  /**
   * Every Animation of a frame graph deforms in one compute pass: the first of their passes in each graph execution
   * uploads each one's weights and bones and encodes one batched dispatch per buffer page and pipeline for all of
   * them; the rest of that execution's passes skip. (A compute pass per model cost about 10 us of GPU time each, and a
   * dispatch per primitive about 6 us: 100 two-primitive models 1.3 ms.)
   */
  private deformAll(context: PassContext): void {
    const group = this.group;
    if (!group || context.backend !== 'webgpu') return this.deform(context);
    // The group's passes run back to back in each graph execution; the first does the work, the last resets.
    const first = group.ran === 0;
    group.ran = group.ran + 1 >= group.members.size ? 0 : group.ran + 1;
    if (!first) return;
    try {
      const members: Animation[] = [];
      for (const a of group.members) if (a.upload(context)) members.push(a);
      if (!members.length) return;
      const pass = context.encoder.beginComputePass();
      try {
        // Members of one graph render with one engine, so one device and arena.
        members[0].arena!.dispatches(members, slotsOf, group.cache).forEach((d) => record(pass, d));
      } finally {
        pass.end();
      }
    } catch (error) {
      // The graph stops here, so the other passes of this execution never run: the next one starts afresh.
      group.ran = 0;
      throw error;
    }
  }
  private deform(context: PassContext | PBRDeformationContext): void {
    if (!this.upload(context)) return;
    // One pass, one batched dispatch per buffer page and pipeline for every skinned or morphed primitive.
    const pass = context.encoder.beginComputePass();
    try {
      this.arena!.dispatches([this], slotsOf, this.cache).forEach((d) => record(pass, d));
    } finally {
      pass.end();
    }
  }
  /** Checks and uploads this frame's weights and bone palettes; false when there is nothing to dispatch. */
  private upload(
    context: PassContext | PBRDeformationContext,
  ): context is Extract<PassContext, { backend: 'webgpu' }> | PBRDeformationContext {
    if (context.backend !== 'webgpu' || this.model.disposed) return false;
    // A level of detail not on show, or another hidden model: no draw reads its vertices, so they wait until it shows.
    // A model drawn as points (deformed-points.ts) is read while hidden.
    const { store } = this.model.root.engine;
    let shown = deformReaders.has(this.model);
    for (let i = 0; !shown && i < this.deformedNodes.length; i++)
      if (!hiddenInTree(store, this.deformedNodes[i].id)) shown = true;
    if (!shown) return false;
    const span = this.contiguous();
    for (const r of this.resources) {
      const weights = r.primitive.weights;
      for (let i = 0; i < weights.length; i++)
        if (!Number.isFinite(weights[i]))
          throw new RangeError('Invalid morph weights; set finite weights on the primitive');
      if (r.joints.length && !r.leader) {
        const queue = context.device.queue,
          writer = queue.writeBuffer,
          reusable = reusableWriter(queue, writer),
          // The uploaded palette is known to be on the GPU: compute into the spare view and compare.
          cached = reusable && r.bonesUploaded && r.bonesQueue === queue,
          palette = (r.next = cached ? r.spare : r.palette);
        if (!invertMatrixStable(r.primitive.node.matrix, this.inverse, this.workspace))
          throw new RangeError('Singular skinned mesh transform; give the skinned node a non-zero scale');
        for (let i = 0; i < r.joints.length; i++) {
          multiplyAt(this.joints.nodes[r.joints[i]].matrix, r.inverseBind, i * 16, this.joint);
          multiplyMatrices(this.inverse, this.joint, this.product);
          palette.set(this.product, i * 16);
        }
        for (let i = 0; i < palette.length; i++)
          if (!Number.isFinite(palette[i]))
            throw new RangeError('Skin matrix overflow; use finite joint transforms and inverse bind matrices');
        this.options.skinning?.encode(palette);
        let changed = !cached;
        // Stop at the first changed word: a playing clip changes the palette every frame, and comparing all of it
        // anyway was most of p-crossfade's upload time (100 RobotExpressive palettes, 1.2 ms a frame).
        for (let i = 0; !changed && i < r.spareBits.length; i++)
          if (r.spareBits[i] !== r.paletteBits[i]) changed = true;
        r.bonesChanged = changed;
        // A palette that is not part of one contiguous run goes up now, as before.
        if (changed && !span) this.uploadBones(queue, writer, reusable, r, palette, r.slot.bones.offset);
      }
      if (r.primitive.weights.length) {
        const values = r.primitive.weights,
          queue = context.device.queue,
          writer = queue.writeBuffer,
          reusable = reusableWriter(queue, writer),
          at = r.slot.weights.offset * 4;
        // The weights share one buffer with other primitives': never write past this primitive's region.
        if ((values as ArrayBufferView).byteLength > weightRegion(r.slot.targets) * 4)
          throw new RangeError(
            'Morph weights longer than the primitive has morph targets; give primitive.weights one value per target',
          );
        if (
          !reusable ||
          !(values instanceof Float32Array) ||
          !ordinaryWeightBuffer(values) ||
          values.length !== r.uploadedWeights.length
        ) {
          // Preserve native writeBuffer validation and partial-write behavior
          // when callers replace a weight view with a different shape or type.
          // Shared memory can change while native writeBuffer copies its input.
          r.weightsUploaded = false;
          try {
            writeInput(queue, writer, r, r.weights, at, values as Float32Array<ArrayBuffer>);
          } finally {
            r.weightsUploaded = false;
          }
        } else {
          let changed = !r.weightsUploaded || r.weightsQueue !== queue;
          for (let i = 0; !changed && i < values.length; i++)
            // Finite Float32 values differ in bits exactly when SameValue differs.
            if (!Object.is(values[i], r.uploadedWeights[i])) changed = true;
          if (changed) {
            r.weightsUploaded = false;
            writeInput(queue, writer, r, r.weights, at, values as Float32Array<ArrayBuffer>);
            r.uploadedWeights.set(values);
            r.weightsQueue = queue;
            r.weightsUploaded = true;
          }
        }
      }
    }
    if (span) {
      // Palettes back to back in one page and computed into one array: one write for all when every one changed (a
      // playing clip), else each changed one alone, so no frame uploads more bytes than before.
      const leaders = this.leaders,
        queue = context.device.queue,
        array = leaders[0].next.buffer;
      let all = leaders[0].next.byteOffset === 0;
      for (let k = 0; all && k < leaders.length; k++) all = leaders[k].bonesChanged && leaders[k].next.buffer === array;
      if (all) {
        const writer = queue.writeBuffer,
          first = leaders[0];
        this.uploadBones(
          queue,
          writer,
          reusableWriter(queue, writer),
          first,
          this.wholes[0].buffer === array ? this.wholes[0] : this.wholes[1],
          first.slot.bones.offset,
          leaders,
        );
      } else
        for (const r of leaders)
          if (r.bonesChanged) {
            const writer = queue.writeBuffer;
            this.uploadBones(queue, writer, reusableWriter(queue, writer), r, r.next, r.slot.bones.offset);
          }
    }
    // An unchanged palette matched the uploaded one: swap too, so every palette stays in the same array.
    for (const r of this.leaders) if (!r.bonesChanged && r.next === r.spare) this.swap(r);
    return this.resources.length > 0;
  }
  /**
   * The primitive's pose on the CPU for synchronous queries (`@margoengine/bvh`), from the node matrices and morph
   * weights as they are now: the palette arithmetic of `upload` and the shader's blend (pose.ts). Costs one palette
   * (16 floats per joint) and a comparison per call, and one pass over the vertices when a bone, a weight or the bind
   * vertices changed. Undefined once another deformer or no deformer writes the primitive.
   */
  private cpuPose(r: Deformation): PrimitivePose | undefined {
    const p = r.primitive;
    if (
      !p.deformed ||
      p.deformed !== r.slot.page.output.buffer ||
      (p.deformedOffset ?? 0) !== r.slot.output.offset * 80
    )
      return undefined;
    const posed = (r.posed ??= {
      vertices: noBinds,
      revision: 0,
      bind: noBinds,
      influences: r.influences(),
      deltas: r.deltas(),
      palette: new Float32Array(r.joints.length * 16),
      encoded: this.options.skinning ? new Float32Array(r.joints.length * 16) : noBinds,
      weights: new Float32Array(p.weights.length),
      sampled: new Float32Array(p.weights.length),
    });
    let weights: ArrayLike<number> = p.weights;
    if (this.weightSource && weights.length) {
      // Weights no track of the player drives are the primitive's own.
      posed.sampled.set(p.weights);
      this.weightSource.weightsInto(this, p, posed.sampled);
      weights = posed.sampled;
    }
    let changed = posed.bind !== p.vertices;
    if (changed) {
      posed.bind = p.vertices;
      posed.vertices = new Float32Array(p.vertices.length);
    }
    if (r.joints.length && !invertMatrixStable(p.node.matrix, this.inverse, this.workspace))
      throw new RangeError('Singular skinned mesh transform; give the skinned node a non-zero scale');
    for (let i = 0; i < r.joints.length; i++) {
      multiplyAt(this.joints.nodes[r.joints[i]].matrix, r.inverseBind, i * 16, this.joint);
      multiplyMatrices(this.inverse, this.joint, this.product);
      for (let k = 0; k < 16; k++)
        if (!Object.is(posed.palette[i * 16 + k], this.product[k])) {
          posed.palette[i * 16 + k] = this.product[k];
          changed = true;
        }
    }
    for (let i = 0; i < posed.weights.length; i++)
      if (!Object.is(posed.weights[i], Math.fround(weights[i]))) {
        posed.weights[i] = weights[i];
        changed = true;
      }
    if (changed) {
      const mode = this.options.skinning;
      if (mode && r.joints.length) {
        // The mode's shader reads the palette as `encode` rewrites it.
        posed.encoded.set(posed.palette);
        mode.encode(posed.encoded);
      }
      poseVertices(
        posed.bind,
        posed.vertices,
        posed.deltas,
        posed.weights,
        posed.influences,
        (r.slot.extra ? 16 : 8) + (r.slot.mode?.vertexData ? 4 : 0),
        mode ? posed.encoded : posed.palette,
        mode,
      );
      posed.revision++;
    }
    return posed;
  }
  /** True when this Animation's palettes are two or more, in one bone page, back to back in palette-array order. */
  private contiguous(): boolean {
    const leaders = this.leaders;
    if (leaders.length < 2) return false;
    const first = leaders[0],
      page = first.slot.page;
    let next = first.slot.bones.offset + first.joints.length;
    for (let k = 1; k < leaders.length; k++) {
      const r = leaders[k];
      if (r.slot.page !== page || r.slot.bones.offset !== next) return false;
      next += r.joints.length;
    }
    return (next - first.slot.bones.offset) * 64 === this.wholes[0].byteLength;
  }
  /** Swaps a palette's live and spare views (and its followers'). */
  private swap(r: Deformation): void {
    const palette = r.palette,
      bits = r.paletteBits;
    r.palette = r.spare;
    r.spare = palette;
    r.paletteBits = r.spareBits;
    r.spareBits = bits;
    this.followLeaders(this.resources);
  }
  /**
   * Writes `values` (one palette, or the whole array `written` were computed into) at bone `offset`. Through a native
   * writer the written records count as uploaded: what went up becomes `palette` by a swap of views, not a copy.
   */
  private uploadBones(
    queue: GPUQueue,
    writer: GPUQueue['writeBuffer'],
    reusable: boolean,
    r: Deformation,
    values: Float32Array,
    offset: number,
    written: readonly Deformation[] = [r],
  ): void {
    let uploaded = false;
    for (const w of written) w.bonesUploaded = false;
    try {
      writeInput(queue, writer, r, r.bones, offset * 64, values as Float32Array<ArrayBuffer>);
      if (reusable) {
        for (const w of written) {
          // What went up becomes the uploaded palette.
          if (w.next === w.spare) this.swap(w);
          w.bonesQueue = queue;
        }
        uploaded = true;
      }
    } finally {
      // A custom writer can reenter deformation; its outer call must not
      // inherit an inner call's certification of this shared buffer.
      for (const w of written) w.bonesUploaded = uploaded;
    }
  }
  /** Points each record that shares a palette at its leader's current views. */
  private followLeaders(records: readonly Deformation[]): void {
    for (const r of records)
      if (r.leader) {
        r.palette = r.leader.palette;
        r.paletteBits = r.leader.paletteBits;
        r.spare = r.leader.spare;
        r.spareBits = r.leader.spareBits;
      }
  }
  private release(): void {
    if (this.model.createDeformationRenderer === this.createDeformationRenderer)
      this.model.createDeformationRenderer = undefined;
    if (this.model.prepareDeformation === this.prepareDeformation) this.model.prepareDeformation = undefined;
    // The shared caches name this Animation's slots: drop them before the slots go.
    if (this.arena) {
      this.arena.drop(this.cache);
      if (this.group) this.arena.drop(this.group.cache);
      for (const slot of this.slots) this.arena.remove(slot);
    }
    for (const r of this.resources) if (r.pose) clearPoseSource(r.primitive, r.pose);
    this.resources = [];
    this.leaders = [];
    this.deformedNodes = [];
    this.slots = [];
    this.arena = undefined;
  }
  onDeviceRestored(engine: Engine): void {
    this.release();
    this.setup(engine);
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.model.root.engine.sceneOf(this)?.removePlugin(this.name);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.release();
    this.group?.members.delete(this);
    this.group = undefined;
    this.device = undefined;
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
  /** @deprecated Use dispose(); kept as an alias until 1.0. */
  destroy(): void {
    this.dispose();
  }
}
