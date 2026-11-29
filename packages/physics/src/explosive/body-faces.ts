// The faces a blast loads a rigid body on (FIRE-04): its colliders' own surfaces in world space, as a structure's faces are
// loaded. A box gives its six faces at its pose, a sphere the twenty of an icosahedron with the sphere's area, a convex hull
// its polygons and a triangle mesh its triangles; any other shape (capsule, cylinder, cone, height field) the six faces of
// the box its collider spans, turned with it.
import type { Vec3 } from '@margoengine/math';
import { hypot } from '@margoengine/math/pinned';
import type { PhysicsCollider } from '../collider.js';
import { buildHull, type HullFaces } from '../hull.js';

/** One face of a body: its centre and outward unit normal (world), its area, and the larger and smaller of its half sides. */
export interface BodyFace {
  readonly centre: Vec3;
  readonly normal: Vec3;
  readonly area: number;
  readonly a: number;
  readonly b: number;
}

type Quat = { x: number; y: number; z: number; w: number };

function rotate(q: Quat, v: Vec3): Vec3 {
  // v + 2 w (u x v) + 2 u x (u x v), u the quaternion's vector part.
  const { x, y, z, w } = q;
  const tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** The six faces of a box of half extents `h` centred at `c`, turned by `q`. */
function boxFaces(c: Vec3, h: Vec3, q: Quat): BodyFace[] {
  const out: BodyFace[] = [];
  for (let axis = 0; axis < 3; axis++)
    for (const sign of [1, -1]) {
      const local: [number, number, number] = [0, 0, 0];
      local[axis] = sign;
      const n = rotate(q, local);
      const e = h[axis]!;
      const u = h[(axis + 1) % 3]!,
        v = h[(axis + 2) % 3]!;
      out.push({
        centre: [c[0] + n[0] * e, c[1] + n[1] * e, c[2] + n[2] * e],
        normal: n,
        area: 4 * u * v,
        a: Math.max(u, v),
        b: Math.min(u, v),
      });
    }
  return out;
}

/** Twenty faces of a unit icosahedron, as vertex triples. */
const ICO: { vertices: Vec3[]; faces: [number, number, number][] } = (() => {
  const t = (1 + Math.sqrt(5)) / 2;
  const raw: Vec3[] = [
    [-1, t, 0],
    [1, t, 0],
    [-1, -t, 0],
    [1, -t, 0],
    [0, -1, t],
    [0, 1, t],
    [0, -1, -t],
    [0, 1, -t],
    [t, 0, -1],
    [t, 0, 1],
    [-t, 0, -1],
    [-t, 0, 1],
  ];
  const vertices = raw.map(([x, y, z]) => {
    const l = Math.sqrt(x * x + y * y + z * z);
    return [x / l, y / l, z / l] as Vec3;
  });
  const faces: [number, number, number][] = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];
  return { vertices, faces };
})();

/** A polygon's face from its world vertices (counter-clockwise from outside): Newell's normal, its area and centroid. */
function polygonFace(points: readonly Vec3[]): BodyFace | null {
  let nx = 0,
    ny = 0,
    nz = 0,
    cx = 0,
    cy = 0,
    cz = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!,
      q = points[(i + 1) % points.length]!;
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  const twice = hypot(nx, ny, nz);
  if (!(twice > 0)) return null;
  const area = twice / 2;
  const side = Math.sqrt(area) / 2;
  const k = points.length;
  return { centre: [cx / k, cy / k, cz / k], normal: [nx / twice, ny / twice, nz / twice], area, a: side, b: side };
}

/** Each hull collider's polygons, kept while its points are unchanged (their count and sum). */
const HULLS = new WeakMap<PhysicsCollider, { key: string; hull: HullFaces }>();

/** The faces of a collider in world space at its body's pose as of the last step. */
export function colliderFaces(collider: PhysicsCollider): BodyFace[] {
  const t = collider.translation(),
    q = collider.rotation();
  const c: Vec3 = [t.x, t.y, t.z];
  const world = (x: number, y: number, z: number): Vec3 => {
    const r = rotate(q, [x, y, z]);
    return [c[0] + r[0], c[1] + r[1], c[2] + r[2]];
  };
  switch (collider.shape) {
    case 'box': {
      const h = collider.halfExtents()!;
      return boxFaces(c, [h.x, h.y, h.z], q);
    }
    case 'sphere': {
      const r = collider.boundingRadius ?? 0;
      // The icosahedron's faces, each given a twentieth of the sphere's area, at the sphere's surface.
      const share = (4 * Math.PI * r * r) / 20;
      const side = Math.sqrt(share) / 2;
      return ICO.faces.map(([i, j, k]) => {
        const a = ICO.vertices[i]!,
          b = ICO.vertices[j]!,
          d = ICO.vertices[k]!;
        const m: Vec3 = [(a[0] + b[0] + d[0]) / 3, (a[1] + b[1] + d[1]) / 3, (a[2] + b[2] + d[2]) / 3];
        const l = hypot(m[0], m[1], m[2]);
        const n: Vec3 = [m[0] / l, m[1] / l, m[2] / l];
        return {
          centre: [c[0] + n[0] * r, c[1] + n[1] * r, c[2] + n[2] * r],
          normal: n,
          area: share,
          a: side,
          b: side,
        };
      });
    }
    case 'convexHull': {
      const points = collider.vertices();
      let sum = 0;
      for (let i = 0; i < points.length; i++) sum += points[i]! * (1 + (i % 7));
      const key = `${points.length}:${sum}`;
      let cached = HULLS.get(collider);
      if (!cached || cached.key !== key) {
        cached = { key, hull: buildHull(points) };
        HULLS.set(collider, cached);
      }
      const { vertices, faces } = cached.hull;
      const out: BodyFace[] = [];
      for (const polygon of faces) {
        const face = polygonFace(polygon.map((i) => world(...vertices[i]!)));
        if (face) out.push(face);
      }
      return out;
    }
    case 'trimesh': {
      const v = collider.vertices(),
        idx = collider.indices();
      if (!idx) return [];
      const out: BodyFace[] = [];
      for (let i = 0; i + 2 < idx.length; i += 3) {
        const p = (k: number) => world(v[3 * k]!, v[3 * k + 1]!, v[3 * k + 2]!);
        const face = polygonFace([p(idx[i]!), p(idx[i + 1]!), p(idx[i + 2]!)]);
        if (face) out.push(face);
      }
      return out;
    }
    default: {
      const box = collider.aabb();
      const centre: Vec3 = [
        (box.min[0] + box.max[0]) / 2,
        (box.min[1] + box.max[1]) / 2,
        (box.min[2] + box.max[2]) / 2,
      ];
      const half: Vec3 = [(box.max[0] - box.min[0]) / 2, (box.max[1] - box.min[1]) / 2, (box.max[2] - box.min[2]) / 2];
      return boxFaces(centre, half, { x: 0, y: 0, z: 0, w: 1 });
    }
  }
}
