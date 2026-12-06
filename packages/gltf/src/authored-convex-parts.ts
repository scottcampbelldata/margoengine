import type { ColliderOptions } from '@margoengine/physics';
import { margoError } from '../../shared/errors.js';

interface MeshSurface {
  readonly points: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

const invalid = (detail: string) => margoError('unsupported', 'Invalid authored convex parts: ' + detail);

function faces({ points, indices }: MeshSurface, convex: boolean): Map<string, number> {
  if (!points.length || points.length % 3 || !indices.length || indices.length % 3)
    throw invalid('use indexed closed triangle meshes');
  const positions: number[][] = [],
    keys: string[] = [];
  const vertices = new Map<string, number[]>();
  for (let i = 0; i < points.length; i += 3) {
    const point = [Math.fround(points[i]), Math.fround(points[i + 1]), Math.fround(points[i + 2])];
    if (!point.every(Number.isFinite)) throw invalid('use finite float32 positions');
    const key = point.join(',');
    keys.push(key);
    positions.push(point);
    vertices.set(key, point);
  }
  const unique = [...vertices.values()];
  if (convex && (unique.length < 4 || unique.length > 256 || indices.length > 3 * (2 * unique.length - 4)))
    throw invalid('each cell needs four to 256 distinct vertices and the faces of a single closed solid');
  const extent = convex
    ? Math.max(
        ...[0, 1, 2].map(
          (axis) => Math.max(...unique.map((point) => point[axis])) - Math.min(...unique.map((point) => point[axis])),
        ),
      )
    : 0;
  const epsilon = extent * 2 ** -22;
  const edges = new Map<string, { count: number; winding: number }>();
  const result = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = [indices[i], indices[i + 1], indices[i + 2]];
    if (triangle.some((index) => !Number.isSafeInteger(index) || index < 0 || index >= positions.length))
      throw invalid('triangle indices must reference existing vertices');
    const [a, b, c] = triangle.map((index) => keys[index]);
    if (a === b || b === c || c === a) throw invalid('zero-length triangle edge');
    if (convex) {
      const [p, q, r] = triangle.map((index) => positions[index]);
      const [x, y, z] = q.map((value, axis) => value - p[axis]);
      const [u, v, w] = r.map((value, axis) => value - p[axis]);
      const normal = [y * w - z * v, z * u - x * w, x * v - y * u];
      const length = Math.hypot(...normal);
      const distances = unique.map((point) =>
        normal.reduce((sum, value, axis) => sum + value * (point[axis] - p[axis]), 0),
      );
      if (
        !length ||
        distances.some((value) => value > epsilon * length) ||
        !distances.some((value) => value < -epsilon * length)
      )
        throw invalid('cell faces must bound an outward-wound convex solid');
    }
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const forward = from < to;
      const key = forward ? `${from}/${to}` : `${to}/${from}`;
      const seen = edges.get(key) ?? { count: 0, winding: 0 };
      seen.count++;
      seen.winding += forward ? 1 : -1;
      edges.set(key, seen);
    }
    const key = [a, b, c].sort().join('/');
    if (result.has(key)) throw invalid('repeated face in one mesh');
    const reversed = Number(a > b) + Number(a > c) + Number(b > c);
    result.set(key, reversed % 2 ? -1 : 1);
  }
  if ([...edges.values()].some((edge) => edge.count !== 2 || edge.winding !== 0))
    throw invalid('every mesh must have closed and consistently wound edges');
  return result;
}

/** Match the drawn shell and cancel each interface of the outward-wound convex cells, triangle for triangle. */
export function authoredConvexParts(shell: MeshSurface, cells: readonly MeshSurface[]): ColliderOptions {
  const exterior = faces(shell, false);
  const cellFaces = new Map<string, { count: number; winding: number }>();
  for (const cell of cells)
    for (const [face, sign] of faces(cell, true)) {
      const seen = cellFaces.get(face) ?? { count: 0, winding: 0 };
      seen.count++;
      seen.winding += sign;
      cellFaces.set(face, seen);
    }
  if (
    [...cellFaces].some(([face, seen]) =>
      exterior.has(face)
        ? seen.count !== 1 || seen.winding !== exterior.get(face)
        : seen.count !== 2 || seen.winding !== 0,
    ) ||
    [...exterior.keys()].some((face) => !cellFaces.has(face))
  )
    throw invalid('the cell union must have exactly the drawn exterior');
  return {
    shape: 'convexDecomposition',
    parts: cells.map((cell) => ({ shape: 'convexHull', points: Float32Array.from(cell.points) })),
  };
}
