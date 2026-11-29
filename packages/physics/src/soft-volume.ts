// Cells for a closed triangle mesh: the cubes of a lattice that hold or touch the mesh, and a skin, the mesh's own vertices riding
// in the cells that hold them (each vertex has the barycentric coordinates of the tetrahedron it lies in).
//
// A triangle meets a box when no separating axis exists between them: the three box axes, the triangle's normal and the nine cross
// products of box axes with triangle edges (Akenine-Moller, "Fast 3D Triangle-Box Overlap Testing", J. Graphics Tools 6(1), 2001,
// is the reference for the axis list; the test below is the plain separating axis test of Gottschalk, Lin and Manocha, "OBBTree",
// SIGGRAPH 1996). A point is inside a closed mesh when a ray from it crosses an odd number of triangles, counted watertight: each edge
// is measured once, in one direction, for the triangles that share it (Woop, Benthin and Wald, "Watertight Ray/Triangle Intersection",
// J. Computer Graphics Techniques 2(1), 2013), and a ray exactly on an edge is moved by a symbolic amount (Edelsbrunner and Muecke,
// "Simulation of Simplicity", ACM Transactions on Graphics 9(1), 1990), so it is on one side of the edge and crosses the surface once.
import type { Vec3 } from './math.js';

type V = readonly [number, number, number];

export const MIN_TET_DETERMINANT = 1e-18;

/** Six times the signed volume of a tetrahedron in a flat list of positions. */
export function tetDeterminant(p: ArrayLike<number>, a: number, b: number, c: number, d: number): number {
  const ux = p[b * 3]! - p[a * 3]!,
    uy = p[b * 3 + 1]! - p[a * 3 + 1]!,
    uz = p[b * 3 + 2]! - p[a * 3 + 2]!,
    vx = p[c * 3]! - p[a * 3]!,
    vy = p[c * 3 + 1]! - p[a * 3 + 1]!,
    vz = p[c * 3 + 2]! - p[a * 3 + 2]!,
    wx = p[d * 3]! - p[a * 3]!,
    wy = p[d * 3 + 1]! - p[a * 3 + 1]!,
    wz = p[d * 3 + 2]! - p[a * 3 + 2]!;
  return ux * (vy * wz - vz * wy) - uy * (vx * wz - vz * wx) + uz * (vx * wy - vy * wx);
}

/** The volume a closed triangle surface encloses, in cubic metres (positive when it faces outward). */
export function meshVolume(positions: ArrayLike<number>, triangles: ArrayLike<number>): number {
  let v = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [triangles[t]! * 3, triangles[t + 1]! * 3, triangles[t + 2]! * 3] as [number, number, number],
      p = positions;
    const ax = p[a]! - p[0]!,
      ay = p[a + 1]! - p[1]!,
      az = p[a + 2]! - p[2]!,
      bx = p[b]! - p[0]!,
      by = p[b + 1]! - p[1]!,
      bz = p[b + 2]! - p[2]!,
      cx = p[c]! - p[0]!,
      cy = p[c + 1]! - p[1]!,
      cz = p[c + 2]! - p[2]!;
    v += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return v;
}

/**
 * The walls of the cavities inside a body of tetrahedral cells, one triangle list a cavity. A wall is a closed set of the
 * cells' outer faces (the faces one cell alone has) around a space the cells do not fill; its triangles are wound to face
 * out of that space, into the cells, so `meshVolume` of a wall is the cavity's volume. Faces that meet at a particle are
 * of one set: the body's outer skin, which faces away from the cells around all of them, is not a wall.
 */
export function cellCavities(positions: ArrayLike<number>, cells: ArrayLike<number>): number[][] {
  const faces = new Map<string, [number, number, number]>();
  for (let t = 0; t < cells.length; t += 4) {
    const [a, b, c, d] = [cells[t]!, cells[t + 1]!, cells[t + 2]!, cells[t + 3]!];
    // Each face with the cell's fourth corner behind it.
    const outward = tetDeterminant(positions, a, b, c, d) > 0;
    for (const [i, j, k] of [
      [a, c, b],
      [a, b, d],
      [b, c, d],
      [a, d, c],
    ] as const) {
      const key = [i, j, k].sort((x, y) => x - y).join();
      if (!faces.delete(key)) faces.set(key, outward ? [i, j, k] : [i, k, j]);
    }
  }
  const root = new Map<number, number>(),
    find = (p: number): number => {
      let r = p;
      while ((root.get(r) ?? r) !== r) r = root.get(r)!;
      root.set(p, r);
      return r;
    };
  for (const [i, j, k] of faces.values()) {
    root.set(find(j), find(i));
    root.set(find(k), find(i));
  }
  const sets = new Map<number, number[]>();
  for (const [i, j, k] of faces.values()) {
    const at = find(i);
    // Turned over: out of the space the set closes, not out of the cells.
    if (!sets.has(at)) sets.set(at, []);
    sets.get(at)!.push(i, k, j);
  }
  return [...sets.values()].filter((wall) => meshVolume(positions, wall) > 0);
}

const sub = (a: V, b: V): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V, b: V): [number, number, number] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The three corners of triangle `t` of an indexed mesh. */
export function corners(vertices: ArrayLike<number>, indices: ArrayLike<number>, t: number): [V, V, V] {
  const at = (k: number): V => [
    vertices[indices[t * 3 + k]! * 3]!,
    vertices[indices[t * 3 + k]! * 3 + 1]!,
    vertices[indices[t * 3 + k]! * 3 + 2]!,
  ];
  return [at(0), at(1), at(2)];
}

/** Whether the triangle meets the box of half sizes `half` centred on `centre`. */
export function triangleMeetsBox(tri: readonly [V, V, V], centre: V, half: number): boolean {
  const a = sub(tri[0], centre),
    b = sub(tri[1], centre),
    c = sub(tri[2], centre),
    edges: V[] = [sub(b, a), sub(c, b), sub(a, c)],
    separated = (axis: V): boolean => {
      const length = dot(axis, axis);
      if (length < 1e-24) return false;
      const pa = dot(a, axis),
        pb = dot(b, axis),
        pc = dot(c, axis),
        r = half * (Math.abs(axis[0]) + Math.abs(axis[1]) + Math.abs(axis[2]));
      return Math.min(pa, pb, pc) > r || Math.max(pa, pb, pc) < -r;
    };
  for (let k = 0; k < 3; k++) {
    const lo = Math.min(a[k]!, b[k]!, c[k]!),
      hi = Math.max(a[k]!, b[k]!, c[k]!);
    if (lo > half || hi < -half) return false;
  }
  const unit: V[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  if (separated(cross(edges[0]!, edges[1]!))) return false;
  for (const edge of edges) for (const axis of unit) if (separated(cross(axis, edge))) return false;
  return true;
}

/**
 * Which side of the edge a to b the point `p` lies on in the y-z plane, 1 or -1, never 0. The edge is measured in one canonical
 * direction (its lower end first, by y then z), so the two triangles that share it get exactly opposite answers. A point on the
 * edge's line is decided as if it were moved by (d, d squared) in (y, z) for a vanishing d, so it falls on one side of every
 * edge it touches, and a ray through a shared edge or a vertex crosses the surface once, not twice or not at all.
 */
function side(a: V, b: V, p: V): number {
  const flip = a[1] > b[1] || (a[1] === b[1] && a[2] > b[2]),
    s = flip ? b : a,
    e = flip ? a : b,
    dy = e[1] - s[1],
    dz = e[2] - s[2],
    f = dz * (p[1] - s[1]) - dy * (p[2] - s[2]),
    // The nudge changes f by dy d^2 - dz d, so on the line the sign is -dz, or dy when dz is 0.
    tie = dz !== 0 ? -dz : dy,
    result = f > 0 || (f === 0 && tie > 0) ? 1 : -1;
  return flip ? -result : result;
}

/**
 * Whether `point` is inside a closed, outward mesh: a ray along +x crosses an odd number of triangles. A triangle is crossed when
 * the point, seen along x, is on the same side of all three of its edges ({@link side}), which counts a ray through an edge or
 * a vertex once, so a box whose face diagonals run through the cube centres of a lattice is not hollowed along them.
 */
export function insideMesh(point: V, vertices: ArrayLike<number>, indices: ArrayLike<number>): boolean {
  let crossings = 0;
  for (let t = 0; t < indices.length / 3; t++) {
    const [p, q, r] = corners(vertices, indices, t),
      n = cross(sub(q, p), sub(r, p));
    // Seen along x the triangle has no area: the ray runs in its plane, and its neighbours cover the crossing.
    if (n[0] === 0) continue;
    const s0 = side(p, q, point);
    if (s0 !== side(q, r, point) || s0 !== side(r, p, point)) continue;
    // Where the ray meets the triangle's plane; only a hit ahead of the point counts.
    if (p[0] - (n[1] * (point[1] - p[1]) + n[2] * (point[2] - p[2])) / n[0] > point[0]) crossings++;
  }
  return crossings % 2 === 1;
}

/**
 * The x of every crossing of the line (y, z) along x with the mesh, counted as {@link insideMesh} counts them: a point (x, y, z)
 * is inside when an odd number of these lie beyond x. One call serves a whole row of points.
 */
export function rowCrossings(y: number, z: number, vertices: ArrayLike<number>, indices: ArrayLike<number>): number[] {
  const hits: number[] = [],
    point: V = [0, y, z];
  for (let t = 0; t < indices.length / 3; t++) {
    const [p, q, r] = corners(vertices, indices, t),
      n = cross(sub(q, p), sub(r, p));
    if (n[0] === 0) continue;
    const s0 = side(p, q, point);
    if (s0 !== side(q, r, point) || s0 !== side(r, p, point)) continue;
    hits.push(p[0] - (n[1] * (y - p[1]) + n[2] * (z - p[2])) / n[0]);
  }
  return hits;
}

/** A skin: mesh vertices (flat) each bound to the cell that holds it, with the barycentric coordinates there. */
export interface Skin {
  vertices: Float32Array;
  indices: Uint32Array;
  /** The cell of each vertex (an index into the body's cells), and its four weights (they add to 1; they may be negative past the cell). */
  cell: Uint32Array;
  weight: Float32Array;
}

/** Binds each vertex of a mesh to the tetrahedron of `cells` (four particle indices each, of `positions`) that holds it, or lies nearest. */
export function bindSkin(
  vertices: ArrayLike<number>,
  indices: ArrayLike<number>,
  positions: ArrayLike<number>,
  cells: ArrayLike<number>,
): Skin {
  const n = vertices.length / 3,
    cell = new Uint32Array(n),
    weight = new Float32Array(n * 4),
    count = cells.length / 4;
  // A bounding box of every cell, to skip those a vertex is not near.
  const boxes = new Float64Array(count * 6);
  for (let t = 0; t < count; t++)
    for (let a = 0; a < 3; a++) {
      let lo = Infinity,
        hi = -Infinity;
      for (let k = 0; k < 4; k++) {
        const x = positions[cells[t * 4 + k]! * 3 + a]!;
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
      boxes[t * 6 + a] = lo;
      boxes[t * 6 + 3 + a] = hi;
    }
  const coords = (t: number, p: V): number[] | null => {
    const at = (k: number): V => [
      positions[cells[t * 4 + k]! * 3]!,
      positions[cells[t * 4 + k]! * 3 + 1]!,
      positions[cells[t * 4 + k]! * 3 + 2]!,
    ];
    const o = at(0),
      a = sub(at(1), o),
      b = sub(at(2), o),
      c = sub(at(3), o),
      d = sub(p, o),
      det = dot(a, cross(b, c));
    if (Math.abs(det) < 1e-24) return null;
    const l1 = dot(d, cross(b, c)) / det,
      l2 = dot(a, cross(d, c)) / det,
      l3 = dot(a, cross(b, d)) / det;
    return [1 - l1 - l2 - l3, l1, l2, l3];
  };
  for (let i = 0; i < n; i++) {
    const p: V = [vertices[i * 3]!, vertices[i * 3 + 1]!, vertices[i * 3 + 2]!];
    let best = -1,
      bestScore = -Infinity,
      bestCoords: number[] = [1, 0, 0, 0];
    for (let t = 0; t < count; t++) {
      let outside = false;
      for (let a = 0; a < 3 && !outside; a++)
        outside = p[a]! < boxes[t * 6 + a]! - 1e-9 || p[a]! > boxes[t * 6 + 3 + a]! + 1e-9;
      if (outside && best >= 0 && bestScore >= 0) continue;
      const w = coords(t, p);
      if (!w) continue;
      // How far inside: the smallest weight (0 or more is inside), so the nearest cell wins when none holds the vertex.
      const score = Math.min(...w);
      if (score > bestScore) {
        best = t;
        bestScore = score;
        bestCoords = w;
        if (score >= 0) break;
      }
    }
    cell[i] = Math.max(best, 0);
    weight.set(bestCoords, i * 4);
  }
  return {
    vertices: Float32Array.from(vertices as ArrayLike<number>),
    indices: Uint32Array.from(indices as ArrayLike<number>),
    cell,
    weight,
  };
}

/** The cubes of side `size` over the mesh's box that hold or touch it, as the centres the lattice builder asks about. */
export function reaches(
  vertices: ArrayLike<number>,
  indices: ArrayLike<number>,
  size: number,
): (x: number, y: number, z: number) => boolean {
  // Triangles by the lattice columns their boxes overlap, so each cube tests the few near it.
  const triangles = indices.length / 3,
    boxes: [V, V][] = [];
  for (let t = 0; t < triangles; t++) {
    const [a, b, c] = corners(vertices, indices, t);
    boxes.push([
      [Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]), Math.min(a[2], b[2], c[2])],
      [Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1]), Math.max(a[2], b[2], c[2])],
    ]);
  }
  return (x, y, z) => {
    const centre: V = [x, y, z],
      half = size / 2;
    if (insideMesh(centre, vertices, indices)) return true;
    for (let t = 0; t < triangles; t++) {
      const [lo, hi] = boxes[t]!;
      if (
        hi[0] < x - half ||
        lo[0] > x + half ||
        hi[1] < y - half ||
        lo[1] > y + half ||
        hi[2] < z - half ||
        lo[2] > z + half
      )
        continue;
      if (triangleMeetsBox(corners(vertices, indices, t), centre, half)) return true;
    }
    return false;
  };
}

/** The tight box of a flat list of points. */
export function boundsOf(vertices: ArrayLike<number>): { min: Vec3; max: Vec3 } {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i += 3)
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a]!, vertices[i + a]!);
      max[a] = Math.max(max[a]!, vertices[i + a]!);
    }
  return { min: min as unknown as Vec3, max: max as unknown as Vec3 };
}

/**
 * The surface of a set of tetrahedra: every face that only one of them has, as a triangle (three particle indices) facing away from
 * its tetrahedron's fourth corner, so the triangles of a solid face outward.
 */
export function boundaryTriangles(cells: ArrayLike<number>, positions: ArrayLike<number>): number[] {
  const faces = new Map<string, { corner: [number, number, number]; opposite: number; count: number }>();
  for (let t = 0; t < cells.length; t += 4)
    for (let k = 0; k < 4; k++) {
      const corner = [0, 1, 2, 3].filter((j) => j !== k).map((j) => cells[t + j]!) as [number, number, number],
        key = [...corner].sort((a, b) => a - b).join(','),
        had = faces.get(key);
      if (had) had.count++;
      else faces.set(key, { corner, opposite: cells[t + k]!, count: 1 });
    }
  const out: number[] = [];
  for (const { corner, opposite, count } of faces.values()) {
    if (count !== 1) continue;
    const at = (i: number): V => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!],
      [a, b, c] = [at(corner[0]), at(corner[1]), at(corner[2])],
      outward = dot(cross(sub(b, a), sub(c, a)), sub(at(opposite), a)) < 0;
    out.push(corner[0], outward ? corner[1] : corner[2], outward ? corner[2] : corner[1]);
  }
  return out;
}

/** A mesh welded into particles: see {@link weldMesh}. */
export interface WeldedMesh {
  /** The particles, flat x, y, z: the first vertex of each group that was welded. */
  positions: number[];
  /** For each vertex of the source mesh, the particle it became. */
  particleOf: Uint32Array;
  /** The source triangles over particles, without those that welding collapsed. */
  triangles: number[];
}

/**
 * Welds the vertices of a triangle mesh that lie within `tolerance` metres of each other into one particle, in vertex
 * order, so a mesh that splits a vertex where its normals or texture coordinates change (a glTF mesh, a box with flat
 * faces) becomes one closed surface. Vertices are hashed into cubes of side `tolerance` and each is compared with the
 * particles of the 27 cubes around it, so two vertices within the tolerance always meet (0 welds exact copies only).
 * `stride` floats a vertex, the position first.
 */
export function weldMesh(
  vertices: ArrayLike<number>,
  indices: ArrayLike<number>,
  stride: number,
  tolerance: number,
): WeldedMesh {
  const count = vertices.length / stride,
    positions: number[] = [],
    particleOf = new Uint32Array(count),
    cells = new Map<string, number[]>(),
    size = tolerance > 0 ? tolerance : 1,
    key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  for (let v = 0; v < count; v++) {
    const x = vertices[v * stride]!,
      y = vertices[v * stride + 1]!,
      z = vertices[v * stride + 2]!,
      ix = Math.floor(x / size),
      iy = Math.floor(y / size),
      iz = Math.floor(z / size);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++)
      for (let dy = -1; dy <= 1 && found < 0; dy++)
        for (let dz = -1; dz <= 1 && found < 0; dz++)
          for (const p of cells.get(key(ix + dx, iy + dy, iz + dz)) ?? [])
            if (Math.hypot(positions[p * 3]! - x, positions[p * 3 + 1]! - y, positions[p * 3 + 2]! - z) <= tolerance) {
              found = p;
              break;
            }
    if (found < 0) {
      found = positions.length / 3;
      positions.push(x, y, z);
      const id = key(ix, iy, iz),
        list = cells.get(id);
      if (list) list.push(found);
      else cells.set(id, [found]);
    }
    particleOf[v] = found;
  }
  const triangles: number[] = [];
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = particleOf[indices[t]!]!,
      b = particleOf[indices[t + 1]!]!,
      c = particleOf[indices[t + 2]!]!;
    if (a !== b && b !== c && a !== c) triangles.push(a, b, c);
  }
  return { positions, particleOf, triangles };
}

/**
 * Whether triangles (three particle indices each) close a surface wound one way: every edge is met once each way round, by
 * the two triangles either side of it. A body of cells has such a surface (`setSurface`, and each piece of a cut), so its
 * surface collider knows its inside.
 */
export function closedSurface(triangles: ArrayLike<number>): boolean {
  if (triangles.length === 0) return false;
  const edges = new Map<string, number>();
  for (let t = 0; t + 2 < triangles.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const key = `${triangles[t + k]} ${triangles[t + ((k + 1) % 3)]}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  for (const [key, count] of edges) {
    const [a, b] = key.split(' ');
    if (count !== 1 || edges.get(`${b} ${a}`) !== 1) return false;
  }
  return true;
}

/**
 * Each triangle's rest shape for a membrane (soft-kernel/src/membrane.rs), five floats a triangle: the inverse of its rest
 * edges in its own plane, row major (with e1 = b - a along the plane's first axis, F = [e1 e2] times it), then its rest area.
 */
export function membraneRest(positions: ArrayLike<number>, triangles: ArrayLike<number>): Float32Array {
  const out = new Float32Array((triangles.length / 3) * 5),
    at = (i: number): V => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
  for (let t = 0; t < triangles.length / 3; t++) {
    const a = at(triangles[t * 3]!),
      e1 = sub(at(triangles[t * 3 + 1]!), a),
      e2 = sub(at(triangles[t * 3 + 2]!), a),
      length = Math.hypot(...e1),
      n = cross(e1, e2),
      twice = Math.hypot(...n);
    // The plane's axes: u along e1, v in the plane at right angles to it; the rest edges there are (length, 0) and (e2.u, e2.v).
    const u: V = [e1[0] / length, e1[1] / length, e1[2] / length],
      v = cross([n[0] / twice, n[1] / twice, n[2] / twice], u),
      eu = dot(e2, u),
      ev = dot(e2, v);
    // [[length, eu], [0, ev]]^-1 = [[1 / length, -eu / (length ev)], [0, 1 / ev]].
    out.set([1 / length, -eu / (length * ev), 0, 1 / ev, twice / 2], t * 5);
  }
  return out;
}
