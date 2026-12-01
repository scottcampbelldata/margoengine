// Per-instance lightmap atlases (internal, shared by ./mesh's instanceAtlas and ./apply's modelInstanceAtlas): one tile
// per instance on a grid with padding, and every instance's copy of its mesh under its own matrix. The rect of a tile
// is Unity's Renderer.lightmapScaleOffset layout (scale u, scale v, offset u, offset v; docs/clean-room.md L16).
import { indicesOf, inRange } from './checks.js';
import type { InstanceAtlasOptions, LightmapMesh } from './mesh.js';

/** One mesh and its instances' matrices (16 column-major floats each, mesh space to world). */
export interface AtlasPart {
  mesh: LightmapMesh;
  matrices: ArrayLike<number>;
  label: string;
}

/** The atlas of every part, instances in part order: `first[k]` is part k's first instance. */
export interface PartsAtlas {
  mesh: LightmapMesh;
  width: number;
  height: number;
  rects: Float32Array;
  count: number;
  first: number[];
  triangles: number[];
}

const cross = (u: number[], v: number[]) => [
  u[1] * v[2] - u[2] * v[1],
  u[2] * v[0] - u[0] * v[2],
  u[0] * v[1] - u[1] * v[0],
];

export function layoutInstances(
  fn: string,
  parts: readonly AtlasPart[],
  options: InstanceAtlasOptions = {},
): PartsAtlas {
  const tw = inRange(options.tileWidth ?? 64, 1, 2048, `${fn} tileWidth`),
    th = inRange(options.tileHeight ?? tw, 1, 2048, `${fn} tileHeight`),
    pad = inRange(options.padding ?? 2, 0, 16, `${fn} padding`),
    checked = parts.map(({ mesh, matrices, label }) => {
      const { p, ix } = indicesOf(fn, label, mesh?.positions, mesh?.indices),
        vertices = p.length / 3,
        count = (matrices?.length ?? 0) / 16;
      if (!Number.isInteger(count) || count < 1)
        throw new RangeError(`${fn} ${label} matrices must hold 16 floats per instance; pass at least one instance`);
      for (let i = 0; i < matrices.length; i++)
        if (!Number.isFinite(matrices[i])) throw new RangeError(`${fn} ${label} matrices must be finite`);
      if (!(mesh.uv1 instanceof Float32Array) || mesh.uv1.length !== vertices * 2)
        throw new RangeError(`${fn} ${label} uv1 must hold 2 floats per vertex; pass the mesh TEXCOORD_1`);
      if (
        mesh.normals !== undefined &&
        (!(mesh.normals instanceof Float32Array) || mesh.normals.length !== vertices * 3)
      )
        throw new RangeError(`${fn} ${label} normals must hold 3 floats per vertex`);
      return { mesh, matrices, label, p, ix, vertices, count };
    });
  if (!checked.length) throw new RangeError(`${fn} has no instances to lay out; pass at least one instanced mesh`);
  const count = checked.reduce((s, c) => s + c.count, 0),
    cols = Math.ceil(Math.sqrt(count)),
    rows = Math.ceil(count / cols),
    pw = tw + 2 * pad,
    ph = th + 2 * pad,
    width = cols * pw,
    height = rows * ph;
  if (width > 2048 || height > 2048)
    throw new RangeError(
      `${fn} needs a ${width} x ${height} atlas, over 2,048; lower tileWidth or padding, or split the instances`,
    );
  const allVertices = checked.reduce((s, c) => s + c.count * c.vertices, 0),
    allIndices = checked.reduce((s, c) => s + c.count * c.ix.length, 0),
    smooth = checked.every((c) => c.mesh.normals),
    positions = new Float32Array(allVertices * 3),
    normals = smooth ? new Float32Array(allVertices * 3) : undefined,
    uv1 = new Float32Array(allVertices * 2),
    indices = new Uint32Array(allIndices),
    rects = new Float32Array(count * 4),
    first: number[] = [];
  let instance = 0,
    vertexAt = 0,
    indexAt = 0;
  for (const { mesh, matrices, label, p, ix, vertices, count: n } of checked) {
    first.push(instance);
    for (let j = 0; j < n; j++, instance++) {
      const m = Array.from({ length: 16 }, (_, i) => matrices[j * 16 + i]),
        // The 3 x 3 part's columns and their cofactors (the inverse-transpose times the determinant).
        a = [m[0], m[1], m[2]],
        b = [m[4], m[5], m[6]],
        c = [m[8], m[9], m[10]],
        ca = cross(b, c),
        cb = cross(c, a),
        cc = cross(a, b),
        det = a[0] * ca[0] + a[1] * ca[1] + a[2] * ca[2];
      if (!(Math.abs(det) > 0))
        throw new RangeError(`${fn} ${label} matrix ${j} is singular; pass an invertible transform`);
      const sign = det < 0 ? -1 : 1,
        x0 = (instance % cols) * pw + pad,
        y0 = Math.floor(instance / cols) * ph + pad;
      rects.set([tw / width, th / height, x0 / width, y0 / height], instance * 4);
      for (let v = 0; v < vertices; v++) {
        const o = (vertexAt + v) * 3,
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
        uv1[(vertexAt + v) * 2] = (x0 + mesh.uv1[v * 2] * tw) / width;
        uv1[(vertexAt + v) * 2 + 1] = (y0 + mesh.uv1[v * 2 + 1] * th) / height;
      }
      // A mirroring matrix turns the winding round: swap two corners so the front face stays the lit side.
      for (let t = 0; t < ix.length; t += 3) {
        indices[indexAt + t] = ix[t] + vertexAt;
        indices[indexAt + t + 1] = ix[t + (sign < 0 ? 2 : 1)] + vertexAt;
        indices[indexAt + t + 2] = ix[t + (sign < 0 ? 1 : 2)] + vertexAt;
      }
      vertexAt += vertices;
      indexAt += ix.length;
    }
  }
  return {
    mesh: { positions, uv1, indices, ...(normals ? { normals } : {}) },
    width,
    height,
    rects,
    count,
    first,
    triangles: checked.map((c) => c.ix.length / 3),
  };
}
