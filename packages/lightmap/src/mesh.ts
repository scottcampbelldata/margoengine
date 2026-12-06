// @margoengine/lightmap/mesh: bakes any triangle mesh into a lightmap addressed by the mesh's own second UV set (glTF
// TEXCOORD_1), on the CPU. Texels are found by rasterizing each triangle in UV space, conservatively (every texel whose
// cell the triangle touches; Hasselgren, Akenine-Moller and Ohlsson, "Conservative Rasterization", GPU Gems 2, ch. 42,
// 2005), then lit with shadowed direct light and ambient occlusion through @margoengine/bvh, then dilated outward.
import type { BakeLight } from '@margoengine/bvh/bake';
import type { LightmapRectLight, TubeLight } from './area.js';
import { layoutInstances } from './atlas.js';
import { bakeMesh } from './mesh-bake.js';

/** A triangle mesh to bake. Positions and UVs are per vertex; `indices` lists triangles (three per triangle). */
export interface LightmapMesh {
  /** xyz per vertex, world space. */
  positions: Float32Array;
  /** The lightmap UV per vertex (glTF TEXCOORD_1), 0 to 1, origin top-left. Charts must not overlap. */
  uv1: Float32Array;
  /** xyz shading normal per vertex. Default each triangle's own normal (counterclockwise front). */
  normals?: Float32Array;
  /** Three vertex indices per triangle. Default the vertices in order, three per triangle. */
  indices?: Uint32Array | Uint16Array;
}

/** Geometry that casts shadows and occludes AO but is not baked, such as the rest of the scene. */
export interface LightmapOccluder {
  positions: Float32Array;
  indices?: Uint32Array | Uint16Array;
  /** Linear RGB diffuse reflectance, each 0 to 1, for `bounces`. Default the mesh's `albedo`. */
  albedo?: readonly number[];
  /** Linear RGB emitted radiance of its front faces: 3 values for all, or 3 per triangle. Default none. See `emissive`. */
  emissive?: ArrayLike<number>;
}

/** Options of {@link bakeMeshLightmap}. Every budget is checked before any texture is allocated or ray traced. */
export interface MeshLightmapOptions {
  /** Lightmap width in texels, 1 to 2,048. Default 256. */
  width?: number;
  /** Lightmap height in texels, 1 to 2,048. Default `width`. */
  height?: number;
  /** Passes that grow each chart by one texel into empty space, 0 to 16, so filtering and mips do not read black. Default 2. */
  dilate?: number;
  /** 'legacy' (default) stores direct irradiance times AO; 'physical' stores irradiance alone (AO in `ao`). */
  radiometry?: 'legacy' | 'physical';
  /** Direct lights (ambient, directional, point, spot), traced with shadows. Default none. */
  lights?: readonly BakeLight[];
  /**
   * Rectangle lights (the engine's `RectAreaLight`, plus `power`), sampled uniformly in solid angle and traced with
   * shadows. They are not geometry: paths and other rays pass through them. Default none.
   */
  areaLights?: readonly LightmapRectLight[];
  /** Tube lights (Lambertian cylinders), traced with shadows as `areaLights` are. Default none. */
  tubeLights?: readonly TubeLight[];
  /**
   * Linear RGB emitted radiance of the mesh's front faces (counterclockwise): 3 values for every triangle (a material's
   * `emissiveFactor` times its emissive strength) or 3 per triangle. Emitting triangles of the mesh and `occluders`
   * light the rest by next-event estimation, chosen in proportion to power; with `bounces`, paths that hit them count
   * their emission too, both weighted by the power heuristic so none is counted twice. The baked lightmap holds the
   * light arriving at the emitter, not its own emission (the material draws that). Default none.
   */
  emissive?: ArrayLike<number>;
  /**
   * Shadow rays per texel for each rectangle and tube light, and for the emissive triangles, 1 to 256, rounded up to a
   * square (jittered strata). Bounce path vertices take one each. Default 16.
   */
  areaSamples?: number;
  /** Ambient-occlusion rays per texel, 1 to 128. Default 32. */
  aoRays?: number;
  /** Ambient-occlusion ray length in world units. Default 4. */
  aoDistance?: number;
  /** Ray origins move this far along the normal, in world units, 0 to 1. Default 0.001. */
  bias?: number;
  /** Unsigned 32-bit seed of the ray directions; the same seed gives the same lightmap. Default 0. */
  seed?: number;
  /** More geometry that blocks light and AO but is not baked; with `bounces` it reflects light too. Default none. */
  occluders?: readonly LightmapOccluder[];
  /**
   * Diffuse bounces per path, 0 to 8; above 0 needs `radiometry: 'physical'`. Each of `bounceRays` cosine-weighted
   * paths per texel adds, at every hit, the hit's reflectance (product along the path) times the direct light there
   * (next-event estimation: shadowed lights plus ambient), the same estimator as `./gpu`'s `bounces`. Default 0.
   */
  bounces?: number;
  /** Paths per texel for `bounces`, 1 to 1,024. Default 16. */
  bounceRays?: number;
  /** Linear RGB diffuse reflectance of the mesh, each 0 to 1, for `bounces`. Default [0.8, 0.8, 0.8]. */
  albedo?: readonly number[];
  /** Most covered texels, 1 to 4,194,304. Default 1,048,576. */
  maxSamples?: number;
  /** Most rays, 1 to 67,108,864. Default 16,777,216. */
  maxRays?: number;
  /** Most bytes of textures and working buffers, estimated, 1 to 268,435,456. Default 201,326,592. */
  maxBytes?: number;
  /** Cancels the bake (checked every 256 texels). */
  signal?: AbortSignal;
  /** Called with texels done and texels in all, every 256 texels. */
  onProgress?: (done: number, total: number) => void;
}

/** What {@link bakeMeshLightmap} returns: the lightmap at the mesh's own UV1, row 0 at the top. */
export interface MeshLightmap {
  width: number;
  height: number;
  /** RGBA8 baked light divided by `lightmapScale`; alpha 255 where baked or dilated, 0 where empty. */
  lightmap: Uint8Array;
  /** RGBA8 linear ambient occlusion, grey; alpha as `lightmap`. */
  ao: Uint8Array;
  /** Linear RGB baked light per texel, undivided (HDR), after dilation; 0 where empty. */
  irradiance: Float32Array;
  /** The triangle each texel was baked from, -1 for a dilated or empty texel. */
  triangle: Int32Array;
  /** Multiply the lightmap's RGB (0 to 1) by this to get the baked light; at least 1. */
  lightmapScale: number;
  /** Set when the lightmap holds physical irradiance; consumers apply diffuse reflectance divided by pi. */
  radiometry?: 'physical';
  /** Texels baked (covered by a triangle). */
  samples: number;
  /** Rays reserved (an upper bound of those traced), bounce paths, area samples and their shadow rays included. */
  rays: number;
  /** Texels whose centre lies strictly inside two or more triangles: overlapping UV charts, which share light. */
  overlaps: number;
  /** Triangles with no area in UV space, which cover no texel. */
  degenerate: number;
}

/**
 * Bakes a triangle mesh's lighting into a lightmap at its own second UV set (`uv1`, glTF TEXCOORD_1), so any mesh with
 * lightmap UVs bakes, not only quads. Each texel a triangle touches samples the surface (its centre's point, or the
 * triangle's nearest point for texels on a chart border), gets shadowed direct light and cosine-weighted AO traced
 * through @margoengine/bvh against the mesh and `occluders` (with `bounces`, path-traced diffuse indirect light from the
 * mesh and the occluders too), and charts are then dilated by `dilate` texels. Inputs are
 * copied before the first await; the bake yields every 256 texels for `signal` and `onProgress`.
 */
export function bakeMeshLightmap(mesh: LightmapMesh, options: MeshLightmapOptions = {}): Promise<MeshLightmap> {
  return bakeMesh('bakeMeshLightmap', mesh, options);
}

export type { BakeLight } from '@margoengine/bvh/bake';
export type { LightmapRectLight, TubeLight } from './area.js';

/** Options of {@link instanceAtlas}. */
export interface InstanceAtlasOptions {
  /** Texels across each instance's tile, 1 to 2,048. Default 64. */
  tileWidth?: number;
  /** Texels down each instance's tile, 1 to 2,048. Default `tileWidth`. */
  tileHeight?: number;
  /** Empty texels around each tile, 0 to 16; keep it at least the bake's `dilate` so no tile bleeds into another. Default 2. */
  padding?: number;
}

/** What {@link instanceAtlas} returns: one mesh to bake for every instance, and where each instance's tile is. */
export interface InstanceAtlas {
  /** Every instance's copy of the mesh, in world space under its matrix, its UV1 moved into its own tile. */
  mesh: LightmapMesh;
  /** The atlas size to bake at: pass `width` and `height` to `bakeMeshLightmap` or `GPULightmapBaker`. */
  width: number;
  height: number;
  /**
   * 4 floats per instance, the layout of Unity's `Renderer.lightmapScaleOffset`: scale u, scale v, offset u, offset v.
   * Instance `i` reads the atlas at `uv1 * scale + offset`; `applyInstancedLightmap` (`./apply`) draws it so.
   */
  rects: Float32Array;
  /** Instances. */
  count: number;
  /** Triangles of one instance: a per-triangle `emissive` lists `count` times this many, instance by instance. */
  triangles: number;
}

/**
 * Lays out a per-instance lightmap atlas for `matrices.length / 16` copies of `mesh` (column-major 4 x 4 matrices,
 * mesh space to world, as `PBRInstances` and `createInstancedMesh` take them): each instance gets its own tile, on a
 * grid of `tileWidth` x `tileHeight` texels plus `padding`, and its own copy of the mesh under its own transform
 * (normals by the cofactor matrix; a mirroring matrix keeps the winding front-facing). Bake `atlas.mesh` once, on the
 * CPU or the GPU: every instance is lit, shadowed and bounced where it stands, by the others too. Draw the result with
 * `rects`, still one instanced draw.
 */
export function instanceAtlas(
  mesh: LightmapMesh,
  matrices: ArrayLike<number>,
  options: InstanceAtlasOptions = {},
): InstanceAtlas {
  const {
    mesh: all,
    width,
    height,
    rects,
    count,
    triangles,
  } = layoutInstances('instanceAtlas', [{ mesh, matrices, label: 'mesh' }], options);
  return { mesh: all, width, height, rects, count, triangles: triangles[0] };
}

/** A glTF node as a loaded model's document holds it (Khronos glTF 2.0, 5.25): its children and local transform. */
interface ModelNode {
  readonly name?: string;
  readonly children?: readonly number[];
  readonly matrix?: readonly number[];
  readonly translation?: readonly number[];
  readonly rotation?: readonly number[];
  readonly scale?: readonly number[];
  readonly extras?: Readonly<Record<string, unknown>>;
}
/**
 * What {@link modelLightmapMeshes} reads of a model loaded by `@margoengine/gltf/pbr`'s `loadGLTF`: the glTF document
 * and the primitives with their 80-byte vertices (position, normal, tangent, then both UV sets, then colour: 20 floats).
 */
export interface LightmapModelSource {
  readonly asset: {
    readonly doc: {
      readonly nodes?: readonly ModelNode[];
      readonly scenes?: readonly { readonly nodes?: readonly number[] }[];
      readonly scene?: number;
      readonly materials?: readonly {
        readonly alphaMode?: string;
        readonly extensions?: Readonly<Record<string, unknown>>;
      }[];
    };
  };
  readonly primitives: readonly {
    readonly nodeIndex: number;
    readonly vertices: Float32Array;
    readonly indices: Uint32Array;
    readonly definition?: { readonly attributes?: Readonly<Record<string, number>>; readonly material?: number };
    readonly topology?: string;
    readonly instances?: { readonly data: Float32Array; readonly count: number };
  }[];
}
/** One glTF mesh node of a model, ready to bake: its triangles at its own UV1, in the model's space. */
export interface ModelLightmapMesh {
  /** The glTF node index. */
  node: number;
  /** The node's name, or `''`. */
  name: string;
  /** Indices into `model.primitives` of the node's primitives: pass them to `applyLightmap`'s `primitives`. */
  primitives: number[];
  /**
   * The node's triangles with their normals and UV1, all its primitives together (they share one UV1 layout). In the
   * model's space for a plain node; in the node's own space for an instanced one (bake `instanceAtlas(mesh, instances)`).
   */
  mesh: LightmapMesh;
  /** An `EXT_mesh_gpu_instancing` node's instances: 16 floats each, column-major, node space to model space. */
  instances?: Float32Array;
}

const VERTEX = 20;
function localMatrix(n: ModelNode): number[] {
  if (n.matrix?.length === 16) return [...n.matrix];
  const [tx, ty, tz] = n.translation ?? [0, 0, 0],
    [x, y, z, w] = n.rotation ?? [0, 0, 0, 1],
    [sx, sy, sz] = n.scale ?? [1, 1, 1];
  // Column-major T * R * S (glTF 2.0, 3.5.3).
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
}
function multiply(a: ArrayLike<number>, b: ArrayLike<number>): number[] {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return out;
}

/**
 * The meshes of a loaded glTF PBR model to bake at their own lightmap UVs (glTF TEXCOORD_1), one per mesh node: its
 * primitives' triangles together, with normals and UV1, placed by the file's node transforms (the rest pose; a model
 * bakes once, in its own space, and its lightmaps hold wherever it is placed, since the lights are given in that space
 * too). Primitives without TEXCOORD_1, point and line primitives, and see-through ones (alpha `BLEND` or
 * `KHR_materials_transmission`: window glass the bake's light must pass, which its opaque triangles would block and
 * which draws no lightmap) are left out; `filter` picks nodes by name and index. Bake each with `bakeMeshLightmap` or a `GPULightmapBaker` (an instanced node through `instanceAtlas`), keep
 * the bake with `encodeLightmap`, and draw it with `applyLightmap(model, bake, { primitives })` (`./apply`).
 */
export function modelLightmapMeshes(
  model: LightmapModelSource,
  filter: (name: string, node: number) => boolean = () => true,
): ModelLightmapMesh[] {
  const fn = 'modelLightmapMeshes',
    nodes = model?.asset?.doc?.nodes,
    primitives = model?.primitives;
  if (!Array.isArray(nodes) || !Array.isArray(primitives))
    throw new TypeError(`${fn} needs a model loaded by @margoengine/gltf/pbr loadGLTF; pass the model it returned`);
  if (typeof filter !== 'function') throw new TypeError(`${fn} filter must be a function of a node's name and index`);
  // Each node's matrix in the model's space, down the scene's tree (a node outside every scene keeps its own).
  const world: (number[] | undefined)[] = [];
  const visit = (i: number, parent: number[] | null) => {
    if (world[i]) return;
    const local = localMatrix(nodes[i] ?? {});
    world[i] = parent ? multiply(parent, local) : local;
    for (const child of nodes[i]?.children ?? []) visit(child, world[i]!);
  };
  const doc = model.asset.doc,
    roots = doc.scenes?.[doc.scene ?? 0]?.nodes ?? [];
  for (const root of roots) visit(root, null);
  const groups = new Map<number, number[]>();
  primitives.forEach((p, i) => {
    if (p.topology || p.definition?.attributes?.TEXCOORD_1 === undefined) return;
    const material = doc.materials?.[p.definition.material ?? -1];
    if (material?.alphaMode === 'BLEND' || material?.extensions?.KHR_materials_transmission) return;
    if (!filter(nodes[p.nodeIndex]?.name ?? '', p.nodeIndex)) return;
    const list = groups.get(p.nodeIndex) ?? [];
    list.push(i);
    groups.set(p.nodeIndex, list);
  });
  const out: ModelLightmapMesh[] = [];
  for (const [node, list] of groups) {
    const m = world[node] ?? localMatrix(nodes[node] ?? {}),
      instanced = list.find((i) => primitives[i].instances),
      vertexCount = list.reduce((n, i) => n + primitives[i].vertices.length / VERTEX, 0),
      indexCount = list.reduce((n, i) => n + primitives[i].indices.length, 0),
      positions = new Float32Array(vertexCount * 3),
      normals = new Float32Array(vertexCount * 3),
      uv1 = new Float32Array(vertexCount * 2),
      indices = new Uint32Array(indexCount),
      // An instanced node's triangles stay in node space; its instances carry the node's matrix.
      place = instanced === undefined ? m : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    let base = 0,
      at = 0;
    for (const i of list) {
      const { vertices, indices: ix } = primitives[i],
        count = vertices.length / VERTEX;
      for (let v = 0; v < count; v++) {
        const s = v * VERTEX,
          o = (base + v) * 3;
        for (let r = 0; r < 3; r++) {
          positions[o + r] =
            place[r] * vertices[s] + place[4 + r] * vertices[s + 1] + place[8 + r] * vertices[s + 2] + place[12 + r];
          // Normals by the matrix: exact for the rotations and uniform scales a bake's models carry.
          normals[o + r] = place[r] * vertices[s + 4] + place[4 + r] * vertices[s + 5] + place[8 + r] * vertices[s + 6];
        }
        const length = Math.hypot(normals[o], normals[o + 1], normals[o + 2]) || 1;
        for (let r = 0; r < 3; r++) normals[o + r] /= length;
        uv1[(base + v) * 2] = vertices[s + 14];
        uv1[(base + v) * 2 + 1] = vertices[s + 15];
      }
      for (let k = 0; k < ix.length; k++) indices[at + k] = ix[k] + base;
      at += ix.length;
      base += count;
    }
    const entry: ModelLightmapMesh = {
      node,
      name: nodes[node]?.name ?? '',
      primitives: list,
      mesh: { positions, normals, uv1, indices },
    };
    if (instanced !== undefined) {
      const { data, count } = primitives[instanced].instances!,
        instances = new Float32Array(count * 16);
      for (let k = 0; k < count; k++) instances.set(multiply(m, data.subarray(k * 24, k * 24 + 16)), k * 16);
      entry.instances = instances;
    }
    out.push(entry);
  }
  return out;
}

/** Options of {@link lightmapSize}. */
export interface LightmapSizeOptions {
  /** Texels a metre along a side of the mesh's surface when the asset gives no size. Default 2. */
  texelsPerMetre?: number;
  /** Multiplies both the density and the asset's own size: 2 bakes a film tier at twice the texels a side. Default 1. */
  scale?: number;
  /** Smallest side for a size worked out from the area. Default 128. */
  min?: number;
  /** Largest side. Default 2048. */
  max?: number;
}

/**
 * Texels a side of a model mesh's square lightmap. The asset's own size comes first: the node's
 * `extras["margo:lightmapSize"]`, the width its modeller unwrapped the UV1 charts for (chart padding made for that
 * size bleeds at a smaller one), times `scale`, at most `max`. Otherwise texel density sets it: the square root of the
 * mesh's surface area times `texelsPerMetre` times `scale`, rounded up to a power of two and clamped to [`min`, `max`],
 * so every mesh of a scene shows about the same light detail a metre (the texels-per-unit density of Unity's
 * "Lightmap Resolution" setting and of Unreal Engine's "Lightmap Density" view, measured here over the true area).
 * @param model The model `modelLightmapMeshes` read the record from (for its node's extras).
 */
export function lightmapSize(
  model: LightmapModelSource,
  record: ModelLightmapMesh,
  options: LightmapSizeOptions = {},
): number {
  const { texelsPerMetre = 2, scale = 1, min = 128, max = 2048 } = options;
  for (const [name, value] of Object.entries({ texelsPerMetre, scale, min, max }))
    if (!(Number.isFinite(value) && value > 0))
      throw new RangeError(`lightmapSize ${name} must be above 0, not ${value}`);
  if (min > max) throw new RangeError(`lightmapSize min (${min}) must be at most max (${max})`);
  const hint = model.asset.doc.nodes?.[record.node]?.extras?.['margo:lightmapSize'];
  if (typeof hint === 'number' && hint > 0) return Math.min(max, hint * scale);
  const p = record.mesh.positions,
    ix = record.mesh.indices ?? Uint32Array.from({ length: p.length / 3 }, (_, i) => i);
  let area = 0;
  for (let t = 0; t + 2 < ix.length; t += 3) {
    const a = ix[t] * 3,
      b = ix[t + 1] * 3,
      c = ix[t + 2] * 3,
      u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]],
      v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  const side = Math.sqrt(area) * texelsPerMetre * scale;
  return Math.min(max, Math.max(min, side > 1 ? 2 ** Math.ceil(Math.log2(side)) : 1));
}

/** An occluder of a bake: triangles in the model's space and their reflectance. */
export interface BakeOccluder {
  positions: Float32Array;
  indices: Uint32Array;
  albedo: [number, number, number];
}

/** Options of {@link bakeOccluders}. */
export interface BakeOccluderOptions {
  /** Metres round the target's footprint (x and z) within which a mesh shades it. Default 300; Infinity keeps all. */
  near?: number;
  /** Margin added to the target's half extent before `near`. Default 60. */
  margin?: number;
  /** Reflectance of a plain mesh. Default [0.45, 0.42, 0.38]. */
  albedo?: [number, number, number];
  /** Reflectance of an instanced mesh's copies. Default [0.4, 0.36, 0.32]. */
  instancedAlbedo?: [number, number, number];
}

/**
 * The scene round one bake target as a baker's occluders: every other record (from `modelLightmapMeshes`) with a
 * vertex or an instance within `near` metres of the target's footprint, an instanced record's copies expanded each
 * where it stands, so a floor darkens under its benches and a wall round its racks. Far meshes are left out: a slope
 * 300 m off neither shades nor bounces measurably onto a building and only slows the bake. Also gives the footprint
 * (`centre` x and z, `half` extent with the margin) for a ground the caller lays under it.
 */
export function bakeOccluders(
  records: readonly ModelLightmapMesh[],
  target: ModelLightmapMesh,
  options: BakeOccluderOptions = {},
): { occluders: BakeOccluder[]; centre: [number, number]; half: number } {
  const { near = 300, margin = 60, albedo = [0.45, 0.42, 0.38], instancedAlbedo = [0.4, 0.36, 0.32] } = options;
  if (!(near >= 0) || !(margin >= 0)) throw new RangeError('bakeOccluders near and margin must be 0 or more');
  const p = target.mesh.positions;
  let x0 = Infinity,
    z0 = Infinity,
    x1 = -Infinity,
    z1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    x0 = Math.min(x0, p[i]);
    z0 = Math.min(z0, p[i + 2]);
    x1 = Math.max(x1, p[i]);
    z1 = Math.max(z1, p[i + 2]);
  }
  const cx = (x0 + x1) / 2,
    cz = (z0 + z1) / 2,
    half = Math.max(x1 - x0, z1 - z0) / 2 + margin,
    reach = half + near;
  const within = (o: ModelLightmapMesh) => {
    const q = o.instances ?? o.mesh.positions,
      step = o.instances ? 16 : 3,
      at = o.instances ? 12 : 0;
    for (let i = at; i < q.length; i += step)
      if (Math.abs(q[i] - cx) < reach && Math.abs(q[i + 2] - cz) < reach) return true;
    return false;
  };
  const occluders: BakeOccluder[] = [];
  for (const o of records) {
    if (o === target || o.node === target.node || !within(o)) continue;
    const count = o.mesh.positions.length / 3,
      ix = o.mesh.indices ? Uint32Array.from(o.mesh.indices) : Uint32Array.from({ length: count }, (_, i) => i);
    if (!o.instances) {
      occluders.push({ positions: o.mesh.positions, indices: ix, albedo: [albedo[0], albedo[1], albedo[2]] });
      continue;
    }
    const v = o.mesh.positions,
      copies = o.instances.length / 16,
      positions = new Float32Array(count * 3 * copies),
      indices = new Uint32Array(ix.length * copies);
    for (let c = 0; c < copies; c++) {
      const m = o.instances.subarray(c * 16, c * 16 + 16);
      for (let i = 0; i < count; i++) {
        const x = v[i * 3],
          y = v[i * 3 + 1],
          z = v[i * 3 + 2],
          to = (c * count + i) * 3;
        positions[to] = m[0] * x + m[4] * y + m[8] * z + m[12];
        positions[to + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        positions[to + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      for (let k = 0; k < ix.length; k++) indices[c * ix.length + k] = ix[k] + c * count;
    }
    occluders.push({ positions, indices, albedo: [instancedAlbedo[0], instancedAlbedo[1], instancedAlbedo[2]] });
  }
  return { occluders, centre: [cx, cz], half };
}
