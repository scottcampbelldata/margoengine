// @margoengine/lightmap/mesh: bakes any triangle mesh into a lightmap addressed by the mesh's own second UV set (glTF
// TEXCOORD_1), on the CPU. Texels are found by rasterizing each triangle in UV space, conservatively (every texel whose
// cell the triangle touches; Hasselgren, Akenine-Moller and Ohlsson, "Conservative Rasterization", GPU Gems 2, ch. 42,
// 2005), then lit with shadowed direct light and ambient occlusion through @margoengine/bvh, then dilated outward.
import type { BakeLight } from '@margoengine/bvh/bake';
import type { LightmapRectLight, TubeLight } from './area.js';
import { inRange } from './checks.js';
import { bakeMesh } from './mesh-bake.js';
import { indicesOf } from './texels.js';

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
  const fn = 'instanceAtlas',
    tw = inRange(options.tileWidth ?? 64, 1, 2048, `${fn} tileWidth`),
    th = inRange(options.tileHeight ?? tw, 1, 2048, `${fn} tileHeight`),
    pad = inRange(options.padding ?? 2, 0, 16, `${fn} padding`),
    { p, ix } = indicesOf(fn, 'mesh', mesh?.positions, mesh?.indices),
    vertices = p.length / 3,
    count = (matrices?.length ?? 0) / 16;
  if (!Number.isInteger(count) || count < 1)
    throw new RangeError(`${fn} matrices must hold 16 floats per instance; pass at least one instance`);
  for (let i = 0; i < matrices.length; i++)
    if (!Number.isFinite(matrices[i])) throw new RangeError(`${fn} matrices must be finite`);
  if (!(mesh.uv1 instanceof Float32Array) || mesh.uv1.length !== vertices * 2)
    throw new RangeError(`${fn} uv1 must hold 2 floats per vertex; pass the mesh TEXCOORD_1`);
  if (mesh.normals !== undefined && (!(mesh.normals instanceof Float32Array) || mesh.normals.length !== vertices * 3))
    throw new RangeError(`${fn} normals must hold 3 floats per vertex`);
  const cols = Math.ceil(Math.sqrt(count)),
    rows = Math.ceil(count / cols),
    pw = tw + 2 * pad,
    ph = th + 2 * pad,
    width = cols * pw,
    height = rows * ph;
  if (width > 2048 || height > 2048)
    throw new RangeError(
      `${fn} needs a ${width} x ${height} atlas, over 2,048; lower tileWidth or padding, or split the instances`,
    );
  const positions = new Float32Array(count * vertices * 3),
    normals = mesh.normals ? new Float32Array(count * vertices * 3) : undefined,
    uv1 = new Float32Array(count * vertices * 2),
    indices = new Uint32Array(count * ix.length),
    rects = new Float32Array(count * 4),
    cross = (u: number[], v: number[]) => [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
  for (let k = 0; k < count; k++) {
    const m = Array.from({ length: 16 }, (_, i) => matrices[k * 16 + i]),
      // The 3 x 3 part's columns and their cofactors (the inverse-transpose times the determinant).
      a = [m[0], m[1], m[2]],
      b = [m[4], m[5], m[6]],
      c = [m[8], m[9], m[10]],
      ca = cross(b, c),
      cb = cross(c, a),
      cc = cross(a, b),
      det = a[0] * ca[0] + a[1] * ca[1] + a[2] * ca[2];
    if (!(Math.abs(det) > 0)) throw new RangeError(`${fn} matrix ${k} is singular; pass an invertible transform`);
    const sign = det < 0 ? -1 : 1,
      x0 = (k % cols) * pw + pad,
      y0 = Math.floor(k / cols) * ph + pad;
    rects.set([tw / width, th / height, x0 / width, y0 / height], k * 4);
    for (let v = 0; v < vertices; v++) {
      const o = (k * vertices + v) * 3,
        px = p[v * 3],
        py = p[v * 3 + 1],
        pz = p[v * 3 + 2];
      for (let r = 0; r < 3; r++) positions[o + r] = m[r] * px + m[4 + r] * py + m[8 + r] * pz + m[12 + r];
      if (normals) {
        const nx = mesh.normals![v * 3],
          ny = mesh.normals![v * 3 + 1],
          nz = mesh.normals![v * 3 + 2];
        for (let r = 0; r < 3; r++) normals[o + r] = sign * (ca[r] * nx + cb[r] * ny + cc[r] * nz);
      }
      uv1[(k * vertices + v) * 2] = (x0 + mesh.uv1[v * 2] * tw) / width;
      uv1[(k * vertices + v) * 2 + 1] = (y0 + mesh.uv1[v * 2 + 1] * th) / height;
    }
    // A mirroring matrix turns the winding round: swap two corners so the front face stays the lit side.
    for (let t = 0; t < ix.length; t += 3) {
      const o = k * ix.length + t,
        base = k * vertices;
      indices[o] = ix[t] + base;
      indices[o + 1] = ix[t + (sign < 0 ? 2 : 1)] + base;
      indices[o + 2] = ix[t + (sign < 0 ? 1 : 2)] + base;
    }
  }
  return {
    mesh: { positions, uv1, indices, ...(normals ? { normals } : {}) },
    width,
    height,
    rects,
    count,
    triangles: ix.length / 3,
  };
}
