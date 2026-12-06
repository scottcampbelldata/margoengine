import type { EngineKernel, Geometry, Mesh } from '@margoengine/core';
import { margoError } from '../../shared/errors.js';
import {
  engineRuntime,
  meshRuntime,
  type Engine,
  type GeometryBuffers,
  type Mesh as RuntimeMesh,
} from '@margoengine/core/extension';
import { axisAngleToQuaternion, multiplyQuaternions, rotateByQuaternion } from '@margoengine/math/quat';
import { meshTriangles } from '../../shared/mesh-source.js';
import { hiddenInTree } from '../../shared/visibility.js';

/** Options of {@link lodSwitch}. */
export interface LodSwitchOptions {
  /**
   * Required. Ascending distances in metres from the eye to a group's box (its `_lod0` member's world bounds) at which
   * each level hands over: level k draws from `distances[k - 1]` up to `distances[k]`, the last level beyond.
   */
  readonly distances: readonly number[];
}
/** The level-of-detail groups {@link lodSwitch} found; `update(eye)` shows one member of each. */
export interface LodSwitch {
  /** Groups switched, each `<base>_lod0` with at least `<base>_lod1` (a group that follows an enclosing one is not counted). */
  readonly groups: number;
  /**
   * Each switched group's members, level 0 first: what a check sets `visible` on to visit every level state the switch
   * can show (tools/shot/contact-audit.mjs).
   */
  readonly members: readonly (readonly Mesh[])[];
  /** Shows each group's member for `eye` (world position) and hides the others. */
  update(eye: ArrayLike<number>): void;
}

/**
 * Switches the level-of-detail groups of loaded glTF models by distance: nodes named `<base>_lod0`, `<base>_lod1`, ...
 * in one model (the naming of film contact coverage, section 2, which contact targets resolve to the drawn member of).
 * Exactly one member of a group is visible after each `update`, so the contact check meets the drawn one and
 * `bindGLTFCollisionSurfaces` keeps the hidden members' bodies disabled. A group needs `_lod0` and `_lod1`; a `_lod0`
 * alone is left as it is. Distances are to the `_lod0` member's world box at the call (static structures). A group whose
 * members sit under different members of one enclosing group (`Rail_lod0` in `Track_lod0`, `Rail_lod1` in `Track_lod1`)
 * is one object's counterparts across the enclosing group's levels: the enclosing group decides which is drawn and its
 * members stay shown, so a contact target `Rail` follows the drawn level and no rail is lost when the two would switch apart.
 * @throws RangeError for distances that are not ascending, finite and above 0, or fewer than a group's hand-overs.
 * @example
 * const lods = lodSwitch(engine, [valley], { distances: [60] });
 * engine.onFrame(() => lods.update(engine.camera.position));
 */
export function lodSwitch(
  instance: EngineKernel,
  models: Iterable<{ readonly nodes: readonly Mesh[] }>,
  { distances }: LodSwitchOptions,
): LodSwitch {
  if (
    !Array.isArray(distances) ||
    !distances.every((d, i) => Number.isFinite(d) && d > 0 && (!i || d > distances[i - 1]))
  )
    throw new RangeError('lodSwitch distances must be ascending finite distances above 0, such as [60]');
  const groups: { members: Mesh[]; box: Float32Array }[] = [];
  const { parents } = engineRuntime(instance).store;
  for (const model of models) {
    const found = new Map<string, Mesh[]>();
    for (const node of model.nodes) {
      const match = /^(.*)_lod(\d+)$/.exec((node as { name?: string }).name ?? '');
      if (match) (found.get(match[1]) ?? found.set(match[1], []).get(match[1])!)[Number(match[2])] = node;
    }
    const lists: Mesh[][] = [];
    for (const members of found.values()) {
      if (!members[0] || !members[1]) continue;
      const levels = members.findIndex((m) => !m);
      lists.push(levels < 0 ? members : members.slice(0, levels));
    }
    const groupOf = new Map<number, number>();
    lists.forEach((list, g) => list.forEach((m) => groupOf.set(meshRuntime(m).id, g)));
    for (const [g, list] of lists.entries()) {
      // Each member's nearest enclosing member of another group: under two or more members of one group, this group is
      // that group's levels of one object and follows it.
      const enclosing = list.map((m) => {
        for (let id = parents[meshRuntime(m).id]; id >= 0; id = parents[id]) {
          const other = groupOf.get(id);
          if (other !== undefined && other !== g) return [other, id];
        }
        return undefined;
      });
      if (enclosing.every((e) => e && e[0] === enclosing[0]![0]) && new Set(enclosing.map((e) => e![1])).size > 1) {
        for (const m of list) (m as { visible: boolean }).visible = true;
        continue;
      }
      if (list.length - 1 > distances.length)
        throw new RangeError(`lodSwitch needs ${list.length - 1} distances for ${(list[0] as { name?: string }).name}`);
      groups.push({ members: list, box: getSceneBounds(instance, [list[0]], { visibleOnly: false }) });
    }
  }
  return {
    groups: groups.length,
    members: groups.map((g) => g.members),
    update(eye) {
      for (const { members, box } of groups) {
        let d = 0;
        for (let k = 0; k < 3; k++) d += Math.max(box[k] - eye[k], 0, eye[k] - box[k + 3]) ** 2;
        d = Math.sqrt(d);
        let level = 0;
        while (level < members.length - 1 && d >= distances[level]) level++;
        members.forEach((m, k) => ((m as { visible: boolean }).visible = k === level));
      }
    },
  };
}

/** Options of scene queries: whether hidden meshes are excluded (default true). */
export interface SceneQueryOptions {
  /** Exclude meshes hidden by themselves or any ancestor. Defaults to true; ignores frustum culling. */
  visibleOnly?: boolean;
}
/** Options of fitting the camera to a scene: query options plus aspect ratio, duration and padding. */
export interface SceneFitOptions extends SceneQueryOptions {
  /** Defaults to the canvas's displayed aspect ratio. */
  aspect?: number;
  duration?: number;
  padding?: number;
}
interface SceneBufferBase extends Pick<GeometryBuffers, 'vertex' | 'index'> {
  readonly node: Mesh;
  /** Borrowed world matrix, updated with the owning mesh. */
  readonly matrix: Float32Array;
  /** Number of indices, not instances. */
  readonly count: number;
  readonly indexFormat: 'uint32';
}
/** The GPU buffers of a core mesh node, for custom passes. */
export interface CoreSceneBuffers extends SceneBufferBase {
  readonly kind: 'core';
  readonly stride: 24;
  readonly geometry: Geometry;
  /** Shared batch storage from the last render; does not identify this node's instance offset. */
  readonly instance: GeometryBuffers['instance'];
}
/** The GPU buffers of a PBR model node, with its alpha texture and cutoff, for custom passes. */
export interface PBRSceneBuffers extends SceneBufferBase {
  readonly kind: 'pbr';
  readonly stride: 80;
  readonly primitive?: object;
  /** Byte offset of the primitive's first vertex in `vertex` (a deformer's shared buffer). Default 0. */
  readonly vertexOffset?: number;
  readonly alphaTexture?: GPUTextureView;
  readonly alphaSampler?: GPUSampler;
  readonly alpha?: number;
  readonly cutoff?: number;
  readonly texCoord?: 0 | 1;
  readonly alphaTransform?: Float32Array;
  readonly doubleSided?: boolean;
}
/** The GPU buffers of a scene node: a core mesh's or a PBR model's. */
export type SceneBuffers = CoreSceneBuffers | PBRSceneBuffers;

/** Validate all selected roots before touching transforms, camera state or GPU resources. */
function selectedMeshes(
  instance: EngineKernel,
  roots: Iterable<Mesh>,
  { visibleOnly = true }: SceneQueryOptions,
): { engine: Engine; meshes: RuntimeMesh[] } {
  if (instance.disposed) throw margoError('disposed', 'Engine disposed; create a new engine');
  if (typeof visibleOnly !== 'boolean') throw new TypeError('Invalid visibleOnly; pass true or false');
  const engine = engineRuntime(instance),
    selected = new Set<number>();
  for (const handle of Array.from(roots)) {
    handle.check();
    const mesh = meshRuntime(handle);
    if (mesh.engine !== engine) throw new TypeError('Foreign mesh; pass meshes created by the same engine');
    selected.add(mesh.id);
  }
  engine.store.tick(false);
  const meshes: RuntimeMesh[] = [];
  for (const mesh of engine.meshes.values()) {
    let included = false,
      depth = 0;
    for (let id = mesh.id; id !== -1; id = engine.store.parents[id]) {
      if (++depth > 64) throw new RangeError('Parent depth: 64; flatten the mesh hierarchy');
      if (selected.has(id)) included = true;
    }
    if (included && (!visibleOnly || !hiddenInTree(engine.store, mesh.id))) meshes.push(mesh);
  }
  return { engine, meshes };
}

/**
 * World bounds of selected meshes and their descendants. PBR positions are the
 * CPU bind pose under current node transforms; this never reads back GPU deformation.
 */
export function getSceneBounds(
  instance: EngineKernel,
  roots: Iterable<Mesh>,
  options: SceneQueryOptions = {},
): Float32Array {
  return sceneBounds(instance, roots, options, false);
}

/**
 * Like {@link getSceneBounds}, but a node with no geometry (an empty a modeller placed as a marker: a chute exit, an
 * inrush source) counts as the point at its world origin, so a selection of markers alone has a box (a point) instead of
 * "No geometry". A selection that holds no node at all still throws.
 * @example
 * const [x0, y0, z0, x1, y1, z1] = getSceneExtent(engine, [marker]); // the marker's origin, twice
 */
export function getSceneExtent(
  instance: EngineKernel,
  roots: Iterable<Mesh>,
  options: SceneQueryOptions = {},
): Float32Array {
  return sceneBounds(instance, roots, options, true);
}

function sceneBounds(
  instance: EngineKernel,
  roots: Iterable<Mesh>,
  options: SceneQueryOptions,
  origins: boolean,
): Float32Array {
  const { engine, meshes } = selectedMeshes(instance, roots, options);
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const include = (vertices: Float32Array, stride: number, matrix: Float32Array): void => {
    for (let offset = 0; offset < vertices.length; offset += stride) {
      const x = vertices[offset],
        y = vertices[offset + 1],
        z = vertices[offset + 2];
      for (let axis = 0; axis < 3; axis++) {
        const value = matrix[axis] * x + matrix[axis + 4] * y + matrix[axis + 8] * z + matrix[axis + 12];
        if (!Number.isFinite(Math.fround(value))) throw new RangeError('Scene positions must be finite');
        bounds[axis] = Math.min(bounds[axis], value);
        bounds[axis + 3] = Math.max(bounds[axis + 3], value);
      }
    }
  };
  for (const mesh of meshes) {
    const triangles = meshTriangles(mesh);
    if (triangles?.kind === 'core') include(triangles.geometry.vertices, 6, mesh.matrix);
    else if (triangles?.kind === 'pbr')
      for (const primitive of triangles.source.primitives) include(primitive.vertices, 20, mesh.matrix);
    else if (origins)
      include(new Float32Array(3), 3, mesh.matrix ?? engine.store.matrices.subarray(mesh.id * 16, mesh.id * 16 + 16));
  }
  if (!Number.isFinite(bounds[0])) throw margoError('state', 'No geometry; select meshes with triangles');
  return Float32Array.from(bounds);
}

/** Fit the existing camera to mixed core/PBR roots; returns the bounds used. */
export function fitScene(instance: EngineKernel, roots: Iterable<Mesh>, options: SceneFitOptions = {}): Float32Array {
  const bounds = getSceneBounds(instance, roots, options),
    canvas = instance.canvas;
  const aspect =
    options.aspect ??
    Math.max(1, canvas.clientWidth || canvas.width) / Math.max(1, canvas.clientHeight || canvas.height);
  instance.camera.fitToBoundingBox([bounds[0], bounds[1], bounds[2]], [bounds[3], bounds[4], bounds[5]], {
    aspect,
    duration: options.duration,
    padding: options.padding,
  });
  return bounds;
}

/**
 * Borrow existing GPU records, one per core node or PBR primitive. Requery after
 * animation or device restoration; this does not encode deformation or own any
 * buffer. Hidden roots are filtered by default. WebGL2 returns null.
 */
export function gatherSceneBuffers(
  instance: EngineKernel,
  roots: Iterable<Mesh>,
  options: SceneQueryOptions = {},
): SceneBuffers[] | null {
  const { engine, meshes } = selectedMeshes(instance, roots, options);
  if (instance.backend !== 'webgpu') return null;
  const records: SceneBuffers[] = [];
  for (const mesh of meshes) {
    const triangles = meshTriangles(mesh);
    if (triangles?.kind === 'core') {
      const buffers = engine.geometryBuffers(triangles.geometry);
      if (!buffers) throw margoError('state', 'Geometry unavailable; render one frame first');
      records.push({
        kind: 'core',
        node: mesh,
        matrix: mesh.matrix,
        geometry: triangles.geometry,
        vertex: buffers.vertex,
        index: buffers.index,
        instance: buffers.instance,
        count: triangles.geometry.indices.length,
        stride: 24,
        indexFormat: 'uint32',
      });
    } else if (triangles?.kind === 'pbr') {
      const draws = triangles.source.draws;
      if (triangles.source.primitives.length && !draws.length)
        throw margoError('state', 'PBR geometry unavailable; render one frame first');
      for (const draw of draws)
        records.push({ ...draw, kind: 'pbr', matrix: mesh.matrix, stride: 80, indexFormat: 'uint32' });
    }
  }
  return records;
}

/** The parts of a glTF document {@link nodeBounds} reads (the file's JSON, before or after loading). */
export interface BoundsDocument {
  readonly nodes?: readonly {
    readonly name?: string;
    readonly mesh?: number;
    readonly children?: readonly number[];
    readonly matrix?: readonly number[];
    readonly translation?: readonly number[];
    readonly rotation?: readonly number[];
    readonly scale?: readonly number[];
  }[];
  readonly meshes?: readonly {
    readonly primitives: readonly { readonly attributes: { readonly POSITION?: number } }[];
  }[];
  readonly accessors?: readonly { readonly min?: readonly number[]; readonly max?: readonly number[] }[];
}

/**
 * The box of a glTF node's geometry in the node's own space, read from the document alone: its mesh's and its
 * descendants' POSITION bounds (glTF 2.0 requires them), each under its transform below the node. So a size the model
 * already holds (a curtain's drop, a door's height) is read from the file instead of copied into code, and follows the
 * asset when it is exported again. Instanced descendants count once, at their node.
 * @throws RangeError when no node has that name, its subtree has no mesh, or a POSITION has no bounds.
 * @example
 * const { min, max } = nodeBounds(model.asset.doc, 'CarA_Curtain_L1a');
 * console.log(max[1] - min[1]); // the curtain's drop
 */
export function nodeBounds(
  doc: BoundsDocument,
  name: string,
): { min: [number, number, number]; max: [number, number, number] } {
  const nodes = doc?.nodes ?? [];
  const start = nodes.findIndex((n) => n?.name === name);
  if (start < 0) throw new RangeError(`nodeBounds: the document has no node named ${name}`);
  const min: [number, number, number] = [Infinity, Infinity, Infinity],
    max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const local = (n: NonNullable<BoundsDocument['nodes']>[number]): number[] => {
    if (n.matrix?.length === 16) return [...n.matrix];
    const [tx, ty, tz] = n.translation ?? [0, 0, 0],
      [x, y, z, w] = n.rotation ?? [0, 0, 0, 1],
      [sx, sy, sz] = n.scale ?? [1, 1, 1];
    return [
      (1 - 2 * (y * y + z * z)) * sx,
      2 * (x * y + z * w) * sx,
      2 * (x * z - y * w) * sx,
      0,
      2 * (x * y - z * w) * sy,
      (1 - 2 * (x * x + z * z)) * sy,
      2 * (y * z + x * w) * sy,
      0,
      2 * (x * z + y * w) * sz,
      2 * (y * z - x * w) * sz,
      (1 - 2 * (x * x + y * y)) * sz,
      0,
      tx,
      ty,
      tz,
      1,
    ];
  };
  const mul = (a: number[], b: number[]) =>
    Array.from({ length: 16 }, (_, i) =>
      [0, 1, 2, 3].reduce((s, k) => s + a[k * 4 + (i % 4)] * b[Math.floor(i / 4) * 4 + k], 0),
    );
  const visit = (i: number, m: number[], depth: number) => {
    if (depth > 64) throw new RangeError('nodeBounds: the node tree is deeper than 64; flatten it');
    const n = nodes[i];
    if (!n) return;
    if (n.mesh !== undefined)
      for (const p of doc.meshes?.[n.mesh]?.primitives ?? []) {
        const a = p.attributes.POSITION === undefined ? undefined : doc.accessors?.[p.attributes.POSITION];
        if (!a?.min || !a.max) throw new RangeError(`nodeBounds: a POSITION under ${name} has no min and max`);
        for (let c = 0; c < 8; c++) {
          const v = [c & 1 ? a.max[0] : a.min[0], c & 2 ? a.max[1] : a.min[1], c & 4 ? a.max[2] : a.min[2]];
          for (let r = 0; r < 3; r++) {
            const value = m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r];
            min[r] = Math.min(min[r], value);
            max[r] = Math.max(max[r], value);
          }
        }
      }
    for (const child of n.children ?? []) visit(child, mul(m, local(nodes[child] ?? {})), depth + 1);
  };
  visit(start, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
  if (!(min[0] <= max[0])) throw new RangeError(`nodeBounds: node ${name} and its descendants hold no mesh`);
  return { min, max };
}

/**
 * Where a node's origin stands in world space, its transforms brought up to date first: for a marker an exporter
 * placed as an empty (a chute's exit, a spring in a tunnel face), which has no geometry for {@link getSceneBounds} to
 * measure. Hidden nodes have a place too.
 * @throws MargoError `disposed` for a disposed engine; TypeError for a node of another engine.
 * @example
 * const [x, y, z] = nodeOrigin(engine, model.nodes.find((n) => n.name === 'C12_Chute_Exit')!);
 */
export function nodeOrigin(instance: EngineKernel, node: Mesh): [number, number, number] {
  if (instance.disposed) throw margoError('disposed', 'Engine disposed; create a new engine');
  const engine = engineRuntime(instance);
  node.check();
  const mesh = meshRuntime(node);
  if (mesh.engine !== engine) throw new TypeError('Foreign node; pass a node of a model loaded on this engine');
  engine.store.tick(false);
  const m = mesh.matrix ?? engine.store.matrices.subarray(mesh.id * 16, mesh.id * 16 + 16);
  return [m[12], m[13], m[14]];
}

/** A model {@link NodeRig} drives: its node handles and, for their rest poses, the file's glTF JSON. */
export interface RigModel {
  readonly nodes: readonly Mesh[];
  readonly asset?: {
    readonly doc?: {
      readonly nodes?: readonly {
        readonly name?: string;
        readonly translation?: readonly number[];
        readonly rotation?: readonly number[];
      }[];
    };
  };
}
/** Where a {@link NodeRig} turn or rotation acts. */
export interface RigTurnOptions {
  /**
   * 'parent' (default): about axes of the node's parent, `q * rest` (a door about its frame, a curtain about its rod
   * as the car tilts); 'local': about the node's own axes, `rest * q` (a wheel about its axle).
   */
  readonly space?: 'parent' | 'local';
  /** A point in the parent's space the node turns about (a door's hinge), 'parent' space only. Default: in place. */
  readonly hinge?: ArrayLike<number>;
}

/**
 * Moves the named parts of loaded models from their rest poses, the translation and rotation the file gives them: a
 * door turned on its hinge, a window slid down, a curtain swung by a strap's angles, a wheel spun. Every call starts from
 * the rest pose, so a moment's pose is a function of the moment and a seek backwards is exact. A name held by several
 * models (one consist drawn twice) moves in each.
 * @example
 * const rig = new NodeRig([train]);
 * rig.turn('CarA_EndDoor_R', [0, 1, 0], 1.4, { hinge: [0.3, 1.05, -8.43] });
 * rig.slide('CarA_DropWindow_L4', [0, -0.42, 0]);
 */
export class NodeRig {
  private readonly handles = new Map<string, Mesh[]>();
  private readonly poses = new Map<
    string,
    { position: [number, number, number]; rotation: [number, number, number, number] }
  >();
  /** @throws TypeError when a model has no `nodes` list. */
  constructor(models: readonly RigModel[]) {
    for (const model of models) {
      if (!model || !Array.isArray(model.nodes))
        throw new TypeError(
          'NodeRig needs loaded models, each with its nodes; pass what loadGLTF or loadMargo returned',
        );
      for (const node of model.nodes) {
        const name = (node as { name?: string }).name;
        if (!name) continue;
        const list = this.handles.get(name) ?? [];
        list.push(node);
        this.handles.set(name, list);
      }
      for (const n of model.asset?.doc?.nodes ?? [])
        if (n?.name && !this.poses.has(n.name))
          this.poses.set(n.name, {
            position: [n.translation?.[0] ?? 0, n.translation?.[1] ?? 0, n.translation?.[2] ?? 0],
            rotation: [n.rotation?.[0] ?? 0, n.rotation?.[1] ?? 0, n.rotation?.[2] ?? 0, n.rotation?.[3] ?? 1],
          });
    }
  }
  /** The names of the nodes the rig can move. */
  names(): string[] {
    return [...this.handles.keys()];
  }
  /** A node's rest pose from the file (identity for a name the file does not give). */
  rest(name: string): { position: [number, number, number]; rotation: [number, number, number, number] } {
    const p = this.poses.get(name);
    return p
      ? { position: [...p.position], rotation: [...p.rotation] }
      : { position: [0, 0, 0], rotation: [0, 0, 0, 1] };
  }
  /** Turns a node `angle` radians about unit `axis` from its rest rotation; see {@link RigTurnOptions}. */
  turn(name: string, axis: ArrayLike<number>, angle: number, options: RigTurnOptions = {}): this {
    return this.rotate(name, axisAngleToQuaternion(axis, angle), options);
  }
  /** Rotates a node by unit quaternion `q` `[x, y, z, w]` from its rest rotation; see {@link RigTurnOptions}. */
  rotate(name: string, q: ArrayLike<number>, options: RigTurnOptions = {}): this {
    const { space = 'parent', hinge } = options;
    if (space !== 'parent' && space !== 'local') throw new TypeError("NodeRig space is 'parent' or 'local'");
    if (hinge && space !== 'parent') throw new TypeError('NodeRig hinge turns in parent space; leave space out');
    const list = this.handles.get(name);
    if (!list) return this;
    const rest = this.rest(name),
      rotation = space === 'parent' ? multiplyQuaternions(q, rest.rotation) : multiplyQuaternions(rest.rotation, q);
    let position: [number, number, number] | null = null;
    if (hinge) {
      const arm = rotateByQuaternion(
        [rest.position[0] - hinge[0], rest.position[1] - hinge[1], rest.position[2] - hinge[2]],
        q,
      );
      position = [hinge[0] + arm[0], hinge[1] + arm[1], hinge[2] + arm[2]];
    }
    for (const node of list) {
      node.setQuaternion(rotation);
      if (position) node.setPosition(position);
    }
    return this;
  }
  /** Moves a node by `offset` `[x, y, z]` (parent space) from its rest position. */
  slide(name: string, offset: ArrayLike<number>): this {
    const rest = this.rest(name).position;
    const to: [number, number, number] = [rest[0] + offset[0], rest[1] + offset[1], rest[2] + offset[2]];
    for (const node of this.handles.get(name) ?? []) node.setPosition(to);
    return this;
  }
}

export { JointRig, JointActuator, ShipJoints, jointIntents } from './joints.js';
export { AssetVariants } from './variants.js';
export type { VariantDeclaration, VariantSelection, VariantConfiguration, VariantModel } from './variants.js';
export { AssetDamage } from './damage.js';
export type { DamageModel, DamageFracture, DamageCrumple, DamageDetach, DamageFired } from './damage.js';
export type { JointModel, JointTravel, JointPhysicsOptions, JointEvent, JointActuatorOptions, ScheduleIntentEvent, IntentState, IntentSource, ShipJointSource, ShipJointsOptions } from './joints.js';
