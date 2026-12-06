import { MeshBVH } from '@margoengine/bvh';
import { windingNumber } from '@margoengine/bvh/inside';
import { Triangle } from '@margoengine/math/triangle';

// Query the actual Margo Physics colliders. A support witness elsewhere cannot certify these surfaces as disjoint.
const tolerance = 0.0001; // 0.1 mm in the model's metre coordinate system.
const clearPairs = new WeakMap();

// Möller (1997), triangle/triangle intersection. A crossing requires a nonzero common
// interval inside both faces. A vertex touching a face or two coplanar seats are allowed.
function triangle(record, first) {
  return [0, 1, 2].map((k) => {
    const vertex = 3 * record.indices[first + k];
    return record.positions.subarray(vertex, vertex + 3);
  });
}
const diff = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function slice(face, plane, normal, axis) {
  const d = face.map((p) => dot(diff(p, plane), normal));
  const margin = tolerance * Math.hypot(...normal);
  if (Math.min(...d) >= -margin || Math.max(...d) <= margin) return null;
  const hits = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    if (d[i] === 0) hits.push(face[i][axis]);
    if (d[i] * d[j] < 0) hits.push(face[i][axis] + ((face[j][axis] - face[i][axis]) * d[i]) / (d[i] - d[j]));
  }
  return [Math.min(...hits), Math.max(...hits)];
}
function crosses(a, b) {
  const na = cross(diff(a[1], a[0]), diff(a[2], a[0])),
    nb = cross(diff(b[1], b[0]), diff(b[2], b[0]));
  const direction = cross(na, nb).map(Math.abs);
  const largest = Math.max(...direction);
  if (!largest) return false;
  const axis = direction.indexOf(largest),
    s = slice(a, b[0], nb, axis),
    t = slice(b, a[0], na, axis);
  return s && t && Math.min(s[1], t[1]) - Math.max(s[0], t[0]) > (tolerance * largest) / Math.hypot(...direction);
}
const hierarchies = new WeakMap();

function hierarchy(record) {
  const version = record.version();
  let entry = hierarchies.get(record);
  if (!entry) {
    entry = { tree: MeshBVH.build({ positions: record.positions, indices: record.indices }), version };
    hierarchies.set(record, entry);
  } else if (entry.version !== version) {
    entry.tree.refit();
    entry.version = version;
  }
  return entry.tree;
}

/** The closest point of `record`'s drawn surface to `point` within `maxDistance`: { point, distance, faceIndex }, or null. */
export function closestSurfacePoint(record, point, maxDistance) {
  return hierarchy(record).closestPointToPoint(point, { maxDistance });
}

/** Check the drawn front face, even for ray queries that flip a backface normal or use a fitted hull. */
export function hitsPosedSurface(record, origin, direction, far) {
  const hit = hierarchy(record).raycastFirst({ origin, direction }, { far, side: 'front' });
  return !!hit && dot(hit.faceNormal, direction) < -0.5;
}

/** Find a solver point on its authored mesh, including a seam between the mesh's material primitives. */
export function hitsDrawnSolverContact(record, surfaces, point, direction, far) {
  const origin = point.map((value, axis) => value - 0.002 * direction[axis]);
  if (hitsPosedSurface(record, origin, direction, far)) return true;
  const nearest = hierarchy(record).closestPointToPoint(point, { maxDistance: tolerance });
  if (!nearest) return false;
  if (facesContact(record, nearest, direction)) return true;
  // A ray through a vertex can round outside a face. A tied nearest face may face away from the solver's
  // normal even when another incident face faces it. Search the same small neighbourhood for that face.
  if (nearbyFacingTriangle(record, point, direction)) return true;
  return surfaces.some((surface) => {
    if (surface === record) return false;
    const hit = hierarchy(surface).raycastFirst({ origin, direction }, { far, side: 'front' });
    if (hit && dot(hit.faceNormal, direction) < -0.5 && Math.hypot(...diff(hit.point, point)) <= tolerance) return true;
    return nearbyFacingTriangle(surface, point, direction);
  });
}

/**
 * The distance within which a posed vertex counts as on a surface: 0.1 mm, or 8 float32 steps at the point's largest
 * coordinate where those are coarser (posed positions are float32: at 1.4 km a step is 0.12 mm, so a vertex resting on
 * a face rounds up to that far off it).
 */
export function surfaceTolerance(point) {
  const largest = Math.max(Math.abs(point[0]), Math.abs(point[1]), Math.abs(point[2]));
  return largest > 0 ? Math.max(tolerance, 8 * 2 ** (Math.floor(Math.log2(largest)) - 23)) : tolerance;
}

/**
 * Whether the witness segment from `origin` along unit `direction` for `far` metres passes within surfaceTolerance of a
 * front face of `record` facing back along `direction`. Posed positions are float32, so far from the world zero a
 * vertex authored exactly on another mesh's face edge is posed up to a step off it, and an exact ray through that edge
 * misses by that step (KB-CONTACT-KERNELFAR1). The segment-to-triangle distance is the smaller of the crossing (zero)
 * and the endpoint and edge distances (Ericson, Real-Time Collision Detection, 2004, sections 5.1.5 and 5.1.9).
 */
export function witnessTouchesFacingSurface(record, origin, direction, far) {
  const end = origin.map((v, a) => v + far * direction[a]);
  const reach = Math.max(surfaceTolerance(origin), surfaceTolerance(end));
  const low = origin.map((v, a) => Math.min(v, end[a]) - reach),
    high = origin.map((v, a) => Math.max(v, end[a]) + reach);
  return hierarchy(record).shapecast({
    intersectsBounds: ({ min, max }) => low.every((v, i) => v <= max[i] && high[i] >= min[i]),
    intersectsTriangle: ({ a, b, c }) => {
      const n = cross(diff(b, a), diff(c, a)),
        length = Math.hypot(...n);
      return (
        length > 0 && dot(n, direction) < -0.5 * length && segmentTriangleDistance(origin, end, a, b, c, n) <= reach
      );
    },
  });
}

function segmentTriangleDistance(p, q, a, b, c, n) {
  const dp = dot(diff(p, a), n),
    dq = dot(diff(q, a), n);
  if (dp * dq <= 0 && dp !== dq) {
    const t = dp / (dp - dq),
      x = p.map((v, i) => v + t * (q[i] - v));
    if (
      [
        [a, b],
        [b, c],
        [c, a],
      ].every(([u, v]) => dot(cross(diff(v, u), diff(x, u)), n) >= 0)
    )
      return 0;
  }
  const face = new Triangle(),
    closest = face.a.clone(),
    point = face.a.clone();
  face.a.fromArray(a);
  face.b.fromArray(b);
  face.c.fromArray(c);
  const toFace = (x) => face.closestPointToPoint(point.fromArray(x), closest).distanceTo(point);
  return Math.min(toFace(p), toFace(q), segments(p, q, a, b), segments(p, q, b, c), segments(p, q, c, a));
}

// Closest distance between segments p1q1 and p2q2 (Ericson 2004, section 5.1.9).
function segments(p1, q1, p2, q2) {
  const d1 = diff(q1, p1),
    d2 = diff(q2, p2),
    r = diff(p1, p2);
  const a = dot(d1, d1),
    e = dot(d2, d2),
    f = dot(d2, r),
    c = dot(d1, r),
    b = dot(d1, d2),
    den = a * e - b * b;
  const clamp = (x) => Math.min(1, Math.max(0, x));
  let s = den > 0 ? clamp((b * f - c * e) / den) : 0;
  let t = (b * s + f) / e;
  if (t < 0) {
    t = 0;
    s = clamp(-c / a);
  } else if (t > 1) {
    t = 1;
    s = clamp((b - c) / a);
  }
  return Math.hypot(...[0, 1, 2].map((i) => p1[i] + d1[i] * s - (p2[i] + d2[i] * t)));
}

function nearbyFacingTriangle(record, point, direction, reach = tolerance) {
  const p = { x: point[0], y: point[1], z: point[2] };
  const axis = { x: direction[0], y: direction[1], z: direction[2] };
  const face = new Triangle(),
    faceNormal = face.a.clone(),
    closest = face.a.clone();
  return hierarchy(record).shapecast({
    intersectsBounds: ({ min, max }) => point.every((value, i) => value >= min[i] - reach && value <= max[i] + reach),
    intersectsTriangle: ({ a, b, c }) => {
      face.a.fromArray(a);
      face.b.fromArray(b);
      face.c.fromArray(c);
      return (
        face.getNormal(faceNormal).dot(axis) < -0.5 &&
        face.closestPointToPoint(p, closest).distanceToSquared(p) <= reach * reach
      );
    },
  });
}

function facesContact(record, hit, direction) {
  const [a, b, c] = triangle(record, 3 * hit.faceIndex);
  const normal = cross(diff(b, a), diff(c, a));
  return dot(normal, direction) < -0.5 * Math.hypot(...normal);
}
function surfacesCross(a, b) {
  let penetrating = false;
  hierarchy(a).intersectsBVH(hierarchy(b), undefined, (faceA, faceB) => {
    penetrating = Boolean(crosses(triangle(a, 3 * faceA), triangle(b, 3 * faceB)));
    return penetrating;
  });
  return penetrating;
}
const containmentDirection = [1, Math.SQRT2 / 3, Math.sqrt(3) / 5];

function pointInside(record, p) {
  const tree = hierarchy(record);
  if (tree.closestPointToPoint(p, { maxDistance: tolerance, minDistance: tolerance })) return false;
  // Signed crossings give the winding of a closed shell. Enumerate them in one query so two nearby faces both
  // count: repeatedly advancing a ray after each hit could step over the second face of a thin shell.
  const hits = tree.raycast({ origin: p, direction: containmentDirection }, { side: 'double' });
  if (hits.every((hit) => hit.barycoord.every((weight) => weight > 1e-8))) {
    const crossings = hits.reduce((sum, hit) => sum + (hit.frontFace ? -1 : 1), 0);
    return crossings !== 0;
  }
  // Rays on an edge or vertex can hit both adjacent faces at once. Evaluate the full solid angle in that case
  // instead of trying to merge hits by distance, which would also merge genuinely separate close faces.
  const winding = windingNumber(tree, p, { accuracy: Infinity });
  if (!Number.isFinite(winding)) throw Error('Missing Margo surface containment result');
  return Math.abs(winding) > 0.5;
}

function insideSurface(from, into) {
  if (!into.closed) return false;
  const collider = into.body.colliders[0];
  const box = collider.aabb();
  for (let i = 0; i < from.positions.length; i += 3) {
    const p = from.positions.subarray(i, i + 3);
    if (p.some((v, k) => v < box.min[k] || v > box.max[k])) continue;
    if (pointInside(into, p)) return true;
  }
  return false;
}

// Aligned shells can share wall planes while their solid interiors overlap. A face's inward
// probe must be inside both colliders with clearance, which also distinguishes a shared seat.
function commonInterior(from, into) {
  const source = from.body.colliders[0],
    target = into.body.colliders[0];
  const a = source.aabb(),
    b = target.aabb();
  const min = a.min.map((x, i) => Math.max(x, b.min[i]));
  const max = a.max.map((x, i) => Math.min(x, b.max[i]));
  if (min.some((x, i) => max[i] - x <= 2 * tolerance)) return false;
  for (let i = 0; i < from.indices.length; i += 3) {
    const [p, q, r] = triangle(from, i);
    const normal = cross(diff(q, p), diff(r, p));
    const length = Math.hypot(...normal);
    if (!length) continue;
    const inset = normal.map(
      (component, axis) => (p[axis] + q[axis] + r[axis]) / 3 - (2 * tolerance * component) / length,
    );
    if (inset.some((x, j) => x <= min[j] || x >= max[j])) continue;
    if (pointInside(into, inset) && pointInside(from, inset)) return true;
  }
  return false;
}

export function verifyPosedOverlap(bodies, subject, found) {
  const visited = new Set();
  for (const [body, entry] of bodies) {
    visited.add(body);
    const { record, name } = entry;
    const box = body.colliders[0].aabb();
    for (const other of record.physics.intersectAabb(box.min, box.max)) {
      const second = bodies.get(other);
      if (!second || visited.has(other) || (subject && subject.has(body) === subject.has(other))) continue;
      const target = second.record;
      let cache = clearPairs.get(record);
      if (!cache) {
        cache = new WeakMap();
        clearPairs.set(record, cache);
      }
      const saved = cache.get(target),
        a = record.version(),
        b = target.version();
      if (saved && saved[0] === a && saved[1] === b) continue;
      if (
        insideSurface(record, target) ||
        insideSurface(target, record) ||
        surfacesCross(record, target) ||
        (record.closed && target.closed && (commonInterior(record, target) || commonInterior(target, record)))
      ) {
        const message = 'Posed surfaces interpenetrate: ' + name + ' and ' + second.name;
        if (!found) throw Error(message);
        found.push({ a: name, b: second.name, message });
        continue;
      }
      cache.set(target, [a, b]);
    }
  }
}
