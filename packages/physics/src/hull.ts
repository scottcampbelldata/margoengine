// Convex hulls for the own solver, built from points: Quickhull (Barber, Dobkin and Huhdanpaa, "The Quickhull Algorithm
// for Convex Hulls", ACM TOMS 22(4), 1996), with the repairs Gregorius names in "Implementing Quickhull" (GDC 2014).
//
// Each unprocessed point waits in the outside set of one face it lies above, and a face's farthest point is added next:
// the faces it can see go, and a fan from it to their horizon takes their place (the paper's Theorem 2.1). Planes are fat
// (Gregorius): a point waits above a face only past `fat`, so points within rounding of the hull never make slivers. Which
// faces the eye sees is the sign of the volume it spans with each face's corners, past that volume's rounding bound,
// so neighbouring faces always agree on it and the fan cannot fold over a face it keeps; an eye on the
// line of a horizon edge takes the face beyond it too. The result is a hull of triangles. Triangles then merge into the polygons the kernel asks for (Gregorius
// 2015: large faces, no neighbours in one plane): the paper's merging of coplanar facets, done here by growing each face
// from the largest triangle left, whose plane supports every point, over the triangles that lie within `thin` of it. A
// convex surface under a supporting plane bounds a region within such a slab from below by its edge, so a region grown
// this way has no holes; a triangle that would touch the region only at a corner waits until it shares a second edge.
//
// On the add path, as a game can add colliders in its step: no `Math` at all, so the hull is the same in every browser.
import { meshInput } from './rigid-errors.js';
import type { MargoError } from '@margoengine/math/errors';

/** A hull as the kernel takes it: vertices, and faces of vertex indices counter-clockwise seen from outside. */
export interface HullFaces {
  vertices: [number, number, number][];
  faces: number[][];
}

/** The kernel's flatness, as a share of the hull's size (`FLAT` in kernel/src/hull.rs). */
const FLAT = 1e-4;
/** Neighbours closer than this cosine are one plane to the kernel (`COPLANAR` in kernel/src/hull.rs). */
const COPLANAR = 0.9999;
/** The most edges the kernel takes on one face (`MAX_FACE_EDGES` in kernel/src/layout.rs). */
export const MAX_FACE_EDGES = 256;
/** Points closer to the hull than this share of its size, 2^-20, are on it: well over f32 rounding, well under FLAT. */
const FAT = 1 / 1048576;
/** How far a merged face's corners may lie from its plane, as a share of FLAT, so the kernel's own test has room. */
const THIN = 0.25;
/** Neighbours within this share of FLAT of each other's plane merge: over the kernel's half, under what FLAT leaves. */
const MERGE = 0.6;

/** A square root from only + - * /, as `Math.sqrt` is not promised to round the same everywhere. */
export function root(value: number): number {
  if (!(value > 0)) return 0;
  // A start within a factor of 2 from the exponent, then Newton from above.
  let estimate = 1,
    scaled = value;
  while (scaled > 4) {
    scaled /= 4;
    estimate *= 2;
  }
  while (scaled < 1) {
    scaled *= 4;
    estimate /= 2;
  }
  estimate *= 2;
  for (let i = 0; i < 64; i++) {
    const next = (estimate + value / estimate) / 2;
    if (!(next < estimate)) break;
    estimate = next;
  }
  return estimate;
}

/** The absolute value, exact in every engine, as the step path takes nothing from `Math`. */
const abs = (x: number): number => (x < 0 ? -x : x);

/** The unit roundoff of doubles, 2^-53, written out as the power operator is off the step path. */
const EPSILON = 1.1102230246251565e-16;
/** Shewchuk's ORIENT3D stage A factor for doubles, (7e + 56e^2) (Shewchuk 1997, long paper, Table 3). */
const ORIENT3D_A = (7 + 56 * EPSILON) * EPSILON;

/**
 * Whether `w` lies above the plane of `u` and `v`, all three taken from one corner: the sign of the volume they span,
 * trusted only past its rounding bound. Rounding can give points in one plane, common in mesh data, a volume of either
 * sign; a volume within the bound counts as none. The bound is Shewchuk's stage A filter for ORIENT3D, (7e + 56e^2)
 * times the permanent of the same expansion (Shewchuk 1997, "Adaptive Precision Floating-Point Arithmetic and Fast
 * Robust Geometric Predicates", Table 3), which covers the rounding of the corner differences as well.
 */
export function beyond(
  ux: number,
  uy: number,
  uz: number,
  vx: number,
  vy: number,
  vz: number,
  wx: number,
  wy: number,
  wz: number,
): boolean {
  const volume = (uy * vz - uz * vy) * wx + (uz * vx - ux * vz) * wy + (ux * vy - uy * vx) * wz,
    permanent =
      abs(wx) * (abs(uy * vz) + abs(uz * vy)) +
      abs(wy) * (abs(uz * vx) + abs(ux * vz)) +
      abs(wz) * (abs(ux * vy) + abs(uy * vx));
  return volume > ORIENT3D_A * permanent;
}

const degenerate = (): MargoError =>
  meshInput(
    'The hull could not close because these points are nearly degenerate; remove near-duplicate points or pass fewer, wider-spread points.',
  );

/** One number as the kernel holds it, a 32-bit float (no `Math` on the add path). */
const single = new Float32Array(1);
const f32 = (x: number): number => {
  single[0] = x;
  return single[0];
};
const dot32 = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): number =>
  f32(f32(f32(ax * bx) + f32(ay * by)) + f32(az * bz));
/** The widest face a corner is dropped for, as a share of the hull's size: ten times the kernel's flatness. */
const DROP = 1e-3;
const FLAT32 = f32(FLAT),
  COPLANAR32 = f32(COPLANAR);

/**
 * The corners to take out of a hull the kernel would refuse (KB-HULL-MICROFACE1). The kernel holds vertices as 32-bit
 * floats and finds each face's plane from them in 32-bit sums about the vertices' middle (`end_hull` in
 * kernel/src/hull.rs), then tests every vertex against every plane. A face too small or too thin for those sums has no
 * plane there: three corners 6e-5 of the hull's size apart, exact in 64 bits, come out with a normal tilted far enough
 * that vertices across the hull test as outside it. This runs the kernel's three tests (flat faces, no neighbours in
 * one plane, convex) in its own arithmetic, operation for operation, and for each face that fails names its flattest
 * corner, the one nearest the edge between its two neighbours: without it the face is gone or wider, and the hull moves
 * by less than the kernel could tell. Empty for a hull the kernel takes, which is every hull it took before.
 * @throws MargoError (code `unsupported`) when a failing face is over `DROP` of the size wide, which is a hull far from its origin.
 */
function unresolved(vertices: readonly (readonly number[])[], faces: readonly (readonly number[])[]): number[] {
  const nv = vertices.length,
    x = new Float32Array(nv * 3),
    sum = [0, 0, 0],
    low = [0, 0, 0],
    high = [0, 0, 0];
  for (let i = 0; i < nv; i++)
    for (let k = 0; k < 3; k++) {
      const value = f32(vertices[i][k]);
      x[i * 3 + k] = value;
      sum[k] = f32(sum[k] + value);
      if (!i || value < low[k]) low[k] = value;
      if (!i || value > high[k]) high[k] = value;
    }
  const share = f32(1 / nv),
    mx = f32(sum[0] * share),
    my = f32(sum[1] * share),
    mz = f32(sum[2] * share),
    sx = f32(high[0] - low[0]),
    sy = f32(high[1] - low[1]),
    sz = f32(high[2] - low[2]),
    size = f32(root(dot32(sx, sy, sz, sx, sy, sz))),
    flat = f32(FLAT32 * size),
    band = f32(f32(0.5 * FLAT32) * size),
    planes = new Float32Array(faces.length * 4),
    weak = new Uint8Array(faces.length),
    owner = new Map<number, number>();
  const height = (f: number, i: number): number =>
    f32(
      dot32(planes[f * 4], planes[f * 4 + 1], planes[f * 4 + 2], x[i * 3], x[i * 3 + 1], x[i * 3 + 2]) -
        planes[f * 4 + 3],
    );
  const within = (f: number, of: number): boolean =>
    faces[f].every((v) => {
      const d = height(of, v);
      return d <= band && -d <= band;
    });
  for (let f = 0; f < faces.length; f++) {
    const face = faces[f];
    let ax = 0,
      ay = 0,
      az = 0,
      px = 0,
      py = 0,
      pz = 0;
    for (let e = 0; e < face.length; e++) {
      const a = face[e] * 3,
        b = face[(e + 1) % face.length] * 3,
        ux = f32(x[a] - mx),
        uy = f32(x[a + 1] - my),
        uz = f32(x[a + 2] - mz),
        vx = f32(x[b] - mx),
        vy = f32(x[b + 1] - my),
        vz = f32(x[b + 2] - mz);
      ax = f32(ax + f32(f32(uy * vz) - f32(uz * vy)));
      ay = f32(ay + f32(f32(uz * vx) - f32(ux * vz)));
      az = f32(az + f32(f32(ux * vy) - f32(uy * vx)));
      px = f32(px + x[a]);
      py = f32(py + x[a + 1]);
      pz = f32(pz + x[a + 2]);
      owner.set(face[e] * nv + face[(e + 1) % face.length], f);
    }
    const length = f32(root(dot32(ax, ay, az, ax, ay, az)));
    if (!(length > 0)) {
      weak[f] = 1;
      continue;
    }
    const unit = f32(1 / length),
      mean = f32(1 / face.length);
    planes[f * 4] = f32(ax * unit);
    planes[f * 4 + 1] = f32(ay * unit);
    planes[f * 4 + 2] = f32(az * unit);
    planes[f * 4 + 3] = dot32(
      planes[f * 4],
      planes[f * 4 + 1],
      planes[f * 4 + 2],
      f32(px * mean),
      f32(py * mean),
      f32(pz * mean),
    );
    for (const v of face) {
      const d = height(f, v);
      if (d > flat || -d > flat) weak[f] = 1;
    }
    for (let i = 0; i < nv && !weak[f]; i++) if (height(f, i) > flat) weak[f] = 1;
  }
  for (let f = 0; f < faces.length; f++) {
    const face = faces[f];
    for (let e = 0; e < face.length; e++) {
      const g = owner.get(face[(e + 1) % face.length] * nv + face[e]);
      if (g === undefined || g <= f) continue;
      if (
        dot32(
          planes[f * 4],
          planes[f * 4 + 1],
          planes[f * 4 + 2],
          planes[g * 4],
          planes[g * 4 + 1],
          planes[g * 4 + 2],
        ) > COPLANAR32 &&
        within(g, f) &&
        within(f, g)
      )
        weak[f] = weak[g] = 1;
    }
  }
  const drop = new Set<number>();
  for (let f = 0; f < faces.length; f++) {
    const face = faces[f];
    // A face that already loses a corner changes anyway: two faces on one pair of close corners would take both.
    if (!weak[f] || face.some((v) => drop.has(v))) continue;
    let flattest = -1,
      least = Infinity;
    for (let e = 0; e < face.length; e++) {
      const a = vertices[face[(e + face.length - 1) % face.length]],
        b = vertices[face[e]],
        c = vertices[face[(e + 1) % face.length]],
        ux = b[0] - a[0],
        uy = b[1] - a[1],
        uz = b[2] - a[2],
        vx = c[0] - a[0],
        vy = c[1] - a[1],
        vz = c[2] - a[2],
        base = vx * vx + vy * vy + vz * vz,
        along = base > 0 ? (ux * vx + uy * vy + uz * vz) / base : 0,
        t = along < 0 ? 0 : along > 1 ? 1 : along,
        wx = ux - t * vx,
        wy = uy - t * vy,
        wz = uz - t * vz,
        d = wx * wx + wy * wy + wz * wz;
      if (d < least) [least, flattest] = [d, face[e]];
    }
    // A face this wide fails only when the numbers are large against the hull: it lies far from its frame's origin.
    if (least > DROP * DROP * size * size)
      throw meshInput(
        'This convex hull lies too far from the origin of its points for 32-bit floats to hold its faces; pass points centred on the shape and place it with the collider offset.',
      );
    drop.add(flattest);
  }
  return [...drop];
}

/**
 * The convex hull of flat x, y, z numbers as the kernel takes it: {@link buildHull}, less each corner that makes a face
 * too small or too thin for the solver's 32-bit floats to hold a plane for (corners a few hundred-thousandths of the
 * hull's size apart), which moves the hull by under a thousandth of its size. This is the hull of every `convexHull`
 * collider, and `convexHull` on the package root.
 * @throws MargoError (code `unsupported`) as {@link buildHull}, and for a hull so far from its points' origin (some
 * hundred times its size) that 32-bit floats cannot hold its faces.
 */
export function kernelHull(input: ArrayLike<number>): HullFaces {
  let points = input;
  for (;;) {
    const { vertices, faces, source } = quickhull(points),
      drop = unresolved(vertices, faces);
    if (!drop.length) return { vertices, faces };
    const gone = new Set(drop.map((v) => source[v])),
      kept: number[] = [];
    for (let i = 0; i < points.length; i += 3) if (!gone.has(i / 3)) kept.push(points[i], points[i + 1], points[i + 2]);
    if (kept.length < 12) throw degenerate();
    points = kept;
  }
}

/**
 * The convex hull of flat x, y, z numbers, exact in 64-bit floats, as faces. Points inside, duplicates and points
 * within rounding of a face are dropped, and triangles in one plane merge into one face. For geometry (cuts, parts,
 * panels); a collider's hull is {@link kernelHull}.
 * @throws MargoError (code `unsupported`) for fewer than four points, points that are not finite, or points that span no volume.
 */
export function buildHull(input: ArrayLike<number>): HullFaces {
  const { vertices, faces } = quickhull(input);
  return { vertices, faces };
}

/** Quickhull and the merge into polygons; `source` is each vertex's point in `input`. */
function quickhull(input: ArrayLike<number>): HullFaces & { source: number[] } {
  if (input.length % 3) throw meshInput(`A convex hull got ${input.length} numbers; pass three (x, y, z) per point.`);
  const count = input.length / 3;
  if (count < 4) throw meshInput(`A convex hull got ${count} points; pass at least four that span a volume.`);
  const low = [Infinity, Infinity, Infinity],
    high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < input.length; i++) {
    const value = input[i];
    if (typeof value !== 'number' || !(value - value === 0))
      throw meshInput(`Convex hull point ${(i / 3) | 0} is not finite; pass finite coordinates.`);
    const axis = i % 3;
    if (value < low[axis]) low[axis] = value;
    if (value > high[axis]) high[axis] = value;
  }
  // Centred, so the tolerances follow the cloud's size and not its distance from the origin.
  const p = new Float64Array(input.length);
  for (let i = 0; i < input.length; i++) p[i] = input[i] - (low[i % 3] + high[i % 3]) / 2;
  const span = [high[0] - low[0], high[1] - low[1], high[2] - low[2]],
    size = root(span[0] * span[0] + span[1] * span[1] + span[2] * span[2]),
    fat = size * FAT,
    thin = size * FLAT * THIN;

  // Faces: three vertices counter-clockwise from outside, the face across each edge k (from corner k to k + 1), a unit
  // normal and offset, twice the area, and the points waiting above it.
  const corner: number[] = [],
    across: number[] = [],
    normal: number[] = [],
    offset: number[] = [],
    area: number[] = [],
    alive: boolean[] = [],
    outside: number[][] = [],
    seen: number[] = [];
  const height = (f: number, i: number): number =>
    normal[f * 3] * p[i * 3] + normal[f * 3 + 1] * p[i * 3 + 1] + normal[f * 3 + 2] * p[i * 3 + 2] - offset[f];
  const addFace = (a: number, b: number, c: number): number => {
    const f = alive.length,
      ux = p[b * 3] - p[a * 3],
      uy = p[b * 3 + 1] - p[a * 3 + 1],
      uz = p[b * 3 + 2] - p[a * 3 + 2],
      vx = p[c * 3] - p[a * 3],
      vy = p[c * 3 + 1] - p[a * 3 + 1],
      vz = p[c * 3 + 2] - p[a * 3 + 2],
      nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx,
      length = root(nx * nx + ny * ny + nz * nz);
    if (!(length > 0)) throw degenerate();
    corner.push(a, b, c);
    across.push(-1, -1, -1);
    normal.push(nx / length, ny / length, nz / length);
    // Through the centroid, which rounds better than through one corner.
    offset.push(
      ((nx / length) * (p[a * 3] + p[b * 3] + p[c * 3]) +
        (ny / length) * (p[a * 3 + 1] + p[b * 3 + 1] + p[c * 3 + 1]) +
        (nz / length) * (p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2])) /
        3,
    );
    area.push(length);
    alive.push(true);
    outside.push([]);
    seen.push(-1);
    return f;
  };
  /** The edge of face `g` that runs from `to` to `from`, the twin of `from` to `to`. */
  const edgeOf = (g: number, from: number, to: number): number => {
    for (let k = 0; k < 3; k++) if (corner[g * 3 + k] === to && corner[g * 3 + ((k + 1) % 3)] === from) return k;
    throw degenerate();
  };
  const link = (f: number, k: number, g: number, l: number): void => {
    across[f * 3 + k] = g;
    across[g * 3 + l] = f;
  };
  /**
   * Whether point `i` lies above face `f`, by the sign of the volume it spans with the face's corners. The sign comes from
   * the corners themselves, not the stored plane, so every face sees a point the same way its neighbours do: a face the
   * eye is a hair below that counted as seen, by a plane rounded from a thin triangle, folded the cone over its neighbour
   * and left a hull that was not convex (Thingi10K meshes 40261 and 41940).
   */
  const above = (f: number, i: number): boolean => {
    const a = corner[f * 3] * 3,
      b = corner[f * 3 + 1] * 3,
      c = corner[f * 3 + 2] * 3,
      j = i * 3,
      ux = p[b] - p[a],
      uy = p[b + 1] - p[a + 1],
      uz = p[b + 2] - p[a + 2],
      vx = p[c] - p[a],
      vy = p[c + 1] - p[a + 1],
      vz = p[c + 2] - p[a + 2],
      wx = p[j] - p[a],
      wy = p[j + 1] - p[a + 1],
      wz = p[j + 2] - p[a + 2];
    return beyond(ux, uy, uz, vx, vy, vz, wx, wy, wz);
  };
  const assign = (faces: readonly number[], i: number): void => {
    let owner = -1,
      far = fat;
    for (const f of faces) {
      const d = height(f, i);
      if (d > far) {
        far = d;
        owner = f;
      }
    }
    if (owner >= 0) outside[owner].push(i);
  };

  // The first tetrahedron: the farthest apart pair of axis extremes, the point farthest from their line, then from their
  // plane (the paper picks points of largest or smallest coordinate where it can).
  const extremes: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    let least = 0,
      most = 0;
    for (let i = 1; i < count; i++) {
      if (p[i * 3 + axis] < p[least * 3 + axis]) least = i;
      if (p[i * 3 + axis] > p[most * 3 + axis]) most = i;
    }
    extremes.push(least, most);
  }
  let v0 = 0,
    v1 = 0,
    best = fat * fat;
  for (let i = 0; i < extremes.length; i++)
    for (let j = i + 1; j < extremes.length; j++) {
      const a = extremes[i] * 3,
        b = extremes[j] * 3,
        x = p[a] - p[b],
        y = p[a + 1] - p[b + 1],
        z = p[a + 2] - p[b + 2],
        d = x * x + y * y + z * z;
      if (d > best) [best, v0, v1] = [d, extremes[i], extremes[j]];
    }
  if (v0 === v1) throw meshInput('The convex hull points all coincide; pass points that span a volume.');
  const dx = p[v1 * 3] - p[v0 * 3],
    dy = p[v1 * 3 + 1] - p[v0 * 3 + 1],
    dz = p[v1 * 3 + 2] - p[v0 * 3 + 2];
  let v2 = -1;
  best = fat * fat * (dx * dx + dy * dy + dz * dz);
  for (let i = 0; i < count; i++) {
    const x = p[i * 3] - p[v0 * 3],
      y = p[i * 3 + 1] - p[v0 * 3 + 1],
      z = p[i * 3 + 2] - p[v0 * 3 + 2],
      cx = y * dz - z * dy,
      cy = z * dx - x * dz,
      cz = x * dy - y * dx,
      d = cx * cx + cy * cy + cz * cz;
    if (d > best) [best, v2] = [d, i];
  }
  if (v2 < 0) throw meshInput('The convex hull points all lie on one line; pass points that span a volume.');
  const base = addFace(v0, v1, v2);
  let v3 = -1;
  best = fat;
  for (let i = 0; i < count; i++) {
    const d = height(base, i);
    if (d > best || -d > best) [best, v3] = [d > 0 ? d : -d, i];
  }
  if (v3 < 0) throw meshInput('The convex hull points all lie in one plane; pass points that span a volume.');
  // Start again with the base turned so the fourth point is behind it.
  if (height(base, v3) > 0) [v1, v2] = [v2, v1];
  corner.length = across.length = normal.length = offset.length = area.length = 0;
  alive.length = outside.length = seen.length = 0;
  const start = [addFace(v0, v1, v2), addFace(v3, v1, v0), addFace(v3, v2, v1), addFace(v3, v0, v2)];
  for (const f of start)
    for (let k = 0; k < 3; k++)
      if (across[f * 3 + k] < 0) {
        const from = corner[f * 3 + k],
          to = corner[f * 3 + ((k + 1) % 3)];
        for (const g of start)
          if (g !== f) {
            for (let l = 0; l < 3; l++)
              if (corner[g * 3 + l] === to && corner[g * 3 + ((l + 1) % 3)] === from) link(f, k, g, l);
          }
      }
  for (let i = 0; i < count; i++) if (i !== v0 && i !== v1 && i !== v2 && i !== v3) assign(start, i);

  // Faces gain points only when made, so one pass over the growing list reaches every face that has any.
  const horizon: number[] = [],
    visible: number[] = [],
    stack: number[] = [],
    absorbed: number[] = [];
  /** Whether `e` lies on the line through `a` and `b`, so the three make no face. */
  const collinear = (a: number, b: number, e: number): boolean => {
    const ux = p[b * 3] - p[a * 3],
      uy = p[b * 3 + 1] - p[a * 3 + 1],
      uz = p[b * 3 + 2] - p[a * 3 + 2],
      vx = p[e * 3] - p[a * 3],
      vy = p[e * 3 + 1] - p[a * 3 + 1],
      vz = p[e * 3 + 2] - p[a * 3 + 2],
      nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx,
      bound = (abs(ux) + abs(uy) + abs(uz)) * (abs(vx) + abs(vy) + abs(vz)) * 5e-15;
    return !(nx * nx + ny * ny + nz * nz > bound * bound);
  };
  for (let current = 0; current < alive.length; current++) {
    if (!alive[current] || !outside[current].length) continue;
    let eye = -1,
      far = -Infinity;
    for (const i of outside[current]) {
      const d = height(current, i);
      if (d > far) [far, eye] = [d, i];
    }
    // Depth first over the faces the eye sees; each frame is a face, the edge it was entered by, and how many of its
    // edges are done, so the horizon comes out as one counter-clockwise loop (Gregorius 2014). An eye on the line of a
    // horizon edge would make a face of no area: it lies in the plane of the face beyond that edge too, so that face
    // goes with the ones the eye replaces, which moves no surface, and the walk runs again.
    absorbed.length = 0;
    for (;;) {
      horizon.length = visible.length = stack.length = 0;
      seen[current] = eye;
      visible.push(current);
      stack.push(current, 0, 0);
      while (stack.length) {
        const top = stack.length - 3,
          f = stack[top],
          entry = stack[top + 1],
          done = stack[top + 2];
        if (done === (f === current ? 3 : 2)) {
          stack.length = top;
          continue;
        }
        stack[top + 2] = done + 1;
        const k = (entry + done + (f === current ? 0 : 1)) % 3,
          g = across[f * 3 + k];
        if (seen[g] === eye) continue;
        if (above(g, eye) || absorbed.includes(g)) {
          seen[g] = eye;
          visible.push(g);
          stack.push(g, edgeOf(g, corner[f * 3 + k], corner[f * 3 + ((k + 1) % 3)]), 0);
        } else horizon.push(f, k);
      }
      let flat = false;
      for (let h = 0; h < horizon.length; h += 2) {
        const f = horizon[h],
          k = horizon[h + 1];
        if (collinear(corner[f * 3 + k], corner[f * 3 + ((k + 1) % 3)], eye)) {
          absorbed.push(across[f * 3 + k]);
          flat = true;
        }
      }
      if (!flat) break;
      for (const f of visible) seen[f] = -1;
    }
    const loop = horizon.length / 2;
    for (let h = 0; h < loop; h++) {
      const [f, k] = [horizon[h * 2], horizon[h * 2 + 1]],
        [g, l] = [horizon[((h + 1) % loop) * 2], horizon[((h + 1) % loop) * 2 + 1]];
      if (corner[f * 3 + ((k + 1) % 3)] !== corner[g * 3 + l]) throw degenerate();
    }
    const made: number[] = [];
    for (let h = 0; h < loop; h++) {
      const f = horizon[h * 2],
        k = horizon[h * 2 + 1],
        a = corner[f * 3 + k],
        b = corner[f * 3 + ((k + 1) % 3)],
        g = across[f * 3 + k],
        n = addFace(a, b, eye);
      link(n, 0, g, edgeOf(g, a, b));
      made.push(n);
    }
    for (let h = 0; h < loop; h++) link(made[h], 1, made[(h + 1) % loop], 2);
    for (const f of visible) {
      alive[f] = false;
      for (const i of outside[f]) if (i !== eye) assign(made, i);
      outside[f] = [];
    }
  }

  // Merge into polygons, largest triangle first, each growing over neighbours within `thin` of its plane.
  const faces: number[] = [];
  for (let f = 0; f < alive.length; f++) if (alive[f]) faces.push(f);
  faces.sort((a, b) => area[b] - area[a] || a - b);
  const region = new Int32Array(alive.length).fill(-1),
    inside = new Int32Array(count),
    degree = new Int32Array(count);
  for (const f of faces) for (let k = 0; k < 3; k++) degree[corner[f * 3 + k]]++;
  const groups: number[][] = [],
    queue: number[] = [];
  for (const seed of faces) {
    if (region[seed] >= 0) continue;
    const id = groups.length,
      members: number[] = [];
    const take = (f: number): void => {
      region[f] = id;
      members.push(f);
      for (let k = 0; k < 3; k++) {
        inside[corner[f * 3 + k]]++;
        queue.push(across[f * 3 + k]);
      }
    };
    take(seed);
    while (queue.length) {
      const t = queue.pop()!;
      if (region[t] >= 0) continue;
      if (
        normal[t * 3] * normal[seed * 3] +
          normal[t * 3 + 1] * normal[seed * 3 + 1] +
          normal[t * 3 + 2] * normal[seed * 3 + 2] <=
        0.5
      )
        continue;
      let shared = 0,
        edge = -1;
      for (let k = 0; k < 3; k++) {
        const d = height(seed, corner[t * 3 + k]);
        if (d > thin || -d > thin) {
          shared = -1;
          break;
        }
        if (region[across[t * 3 + k]] === id) {
          shared++;
          edge = k;
        }
      }
      if (shared < 1) continue;
      // One shared edge: the corner across it must be new to the region, or the region would pinch there. It waits for
      // a second shared edge. Two or three shared edges close a notch of a disk, which stays a disk.
      if (shared === 1 && inside[corner[t * 3 + ((edge + 2) % 3)]] > 0) continue;
      take(t);
    }
    for (const f of members) for (let k = 0; k < 3; k++) inside[corner[f * 3 + k]]--;
    groups.push(members);
  }

  // Each group's outline: each boundary half-edge leads from a corner to the next, once.
  const outline = (id: number): number[] => {
    const next = new Map<number, number>();
    let first = -1,
      edges = 0;
    for (const f of groups[id])
      for (let k = 0; k < 3; k++)
        if (region[across[f * 3 + k]] !== id) {
          const a = corner[f * 3 + k];
          if (next.has(a)) throw degenerate();
          next.set(a, corner[f * 3 + ((k + 1) % 3)]);
          if (first < 0) first = a;
          edges++;
        }
    const polygon = [first];
    for (let v = next.get(first)!; v !== first; v = next.get(v)!) {
      if (polygon.length > edges) throw degenerate();
      polygon.push(v);
    }
    if (polygon.length !== edges || edges < 3) throw degenerate();
    return polygon;
  };
  // A polygon's plane as the kernel finds it: Newell's normal, through the corners' mean.
  const plane = (polygon: readonly number[]): number[] => {
    let x = 0,
      y = 0,
      z = 0,
      mx = 0,
      my = 0,
      mz = 0;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i] * 3,
        b = polygon[(i + 1) % polygon.length] * 3;
      x += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
      y += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
      z += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
      mx += p[a];
      my += p[a + 1];
      mz += p[a + 2];
    }
    const length = root(x * x + y * y + z * z);
    x /= length;
    y /= length;
    z /= length;
    return [x, y, z, (x * mx + y * my + z * mz) / polygon.length];
  };
  const within = (polygon: readonly number[], of: readonly number[]): boolean =>
    polygon.every((v) => {
      const d = of[0] * p[v * 3] + of[1] * p[v * 3 + 1] + of[2] * p[v * 3 + 2] - of[3];
      return d <= wide && -d <= wide;
    });

  // Two faces join into one only where their outlines meet along one run of edges: a run of k edges has k + 1 corners.
  // Faces that also meet at a corner away from that run, or along two runs, would join into a face pinched at a corner
  // or with a hole, which has no outline.
  const joinsAsDisk = (f: readonly number[], g: readonly number[]): boolean => {
    const corners = new Set(f);
    let common = 0,
      shared = 0;
    for (const v of g) if (corners.has(v)) common++;
    for (let i = 0; i < f.length; i++) {
      const a = f[i],
        b = f[(i + 1) % f.length];
      for (let j = 0; j < g.length; j++) if (g[j] === b && g[(j + 1) % g.length] === a) shared++;
    }
    return shared > 0 && common === shared + 1;
  };
  // Neighbours the kernel would call one plane split in two (COPLANAR in kernel/src/hull.rs) merge, wider than its band so
  // rounding to f32 cannot leave one behind; what merges stays within the kernel's FLAT.
  const wide = size * FLAT * MERGE;
  let polygons: number[][];
  for (;;) {
    const live = groups.map((members, id) => (members.length ? id : -1)).filter((id) => id >= 0);
    polygons = [];
    const planes: number[][] = [],
      owner = new Map<number, number>(),
      ids: number[] = [];
    for (const id of live) {
      const polygon = outline(id),
        f = polygons.length;
      polygons.push(polygon);
      planes.push(plane(polygon));
      ids.push(id);
      for (let i = 0; i < polygon.length; i++) owner.set(polygon[i] * count + polygon[(i + 1) % polygon.length], f);
    }
    // The paper's independent sets of merges, sorted by angle: each pass joins pairs that share no face, closest first.
    const pairs: number[][] = [];
    for (let f = 0; f < polygons.length; f++) {
      const polygon = polygons[f];
      for (let i = 0; i < polygon.length; i++) {
        const g = owner.get(polygon[(i + 1) % polygon.length] * count + polygon[i]);
        if (g === undefined) throw degenerate();
        if (g < f) continue;
        const [a, b] = [planes[f], planes[g]],
          cosine = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        if (cosine > COPLANAR && within(polygons[g], a) && within(polygon, b)) pairs.push([cosine, f, g]);
      }
    }
    pairs.sort((x, y) => y[0] - x[0] || x[1] - y[1] || x[2] - y[2]);
    const used = new Set<number>();
    let merged = false;
    for (const [, f, g] of pairs) {
      if (used.has(f) || used.has(g) || !joinsAsDisk(polygons[f], polygons[g])) continue;
      used.add(f).add(g);
      for (const t of groups[ids[g]]) region[t] = ids[f];
      groups[ids[f]].push(...groups[ids[g]]);
      groups[ids[g]] = [];
      merged = true;
    }
    if (!merged) break;
  }
  for (const polygon of polygons)
    if (polygon.length > MAX_FACE_EDGES)
      throw meshInput(
        `A face of this convex hull has ${polygon.length} corners and the solver takes ${MAX_FACE_EDGES}; pass fewer points around that face.`,
      );

  // Keep the vertices the faces use, in the order first used, at the coordinates given.
  const place = new Int32Array(count).fill(-1),
    vertices: [number, number, number][] = [],
    source: number[] = [];
  const out = polygons.map((polygon) =>
    polygon.map((v) => {
      if (place[v] < 0) {
        place[v] = vertices.length;
        vertices.push([input[v * 3], input[v * 3 + 1], input[v * 3 + 2]]);
        source.push(v);
      }
      return place[v];
    }),
  );
  return { vertices, faces: out, source };
}
