// Query the actual Margo Physics colliders. A support witness elsewhere cannot certify these surfaces as disjoint.
const tolerance = 0.0001; // 0.1 mm in the model's metre coordinate system.
const clearPairs = new WeakMap();

// A shared edge of a triangulated floor can hit the side of a resting solid without entering it.
function faceStraddles(from, first, into, face) {
  if (!Number.isInteger(face) || face < 0 || face * 3 + 2 >= into.indices.length)
    throw Error('Unresolved solver contact face');
  const p = from.positions,
    a = 3 * from.indices[first],
    b = 3 * from.indices[first + 1],
    c = 3 * from.indices[first + 2];
  const ax = p[b] - p[a],
    ay = p[b + 1] - p[a + 1],
    az = p[b + 2] - p[a + 2],
    bx = p[c] - p[a],
    by = p[c + 1] - p[a + 1],
    bz = p[c + 2] - p[a + 2];
  const nx = ay * bz - az * by,
    ny = az * bx - ax * bz,
    nz = ax * by - ay * bx;
  const limit = tolerance * Math.hypot(nx, ny, nz);
  let lo = Infinity,
    hi = -Infinity;
  for (let k = 0; k < 3; k++) {
    const j = 3 * into.indices[3 * face + k],
      q = into.positions;
    const d = nx * (q[j] - p[a]) + ny * (q[j + 1] - p[a + 1]) + nz * (q[j + 2] - p[a + 2]);
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  return lo < -limit && hi > limit;
}
function penetrates(from, into) {
  const xyz = from.positions,
    ix = from.indices,
    box = into.body.colliders[0].aabb();
  const collider = into.body.colliders[0];
  for (let i = 0; i < xyz.length && into.closed; i += 3) {
    const p = xyz.subarray(i, i + 3);
    if (p.some((v, k) => v < box.min[k] || v > box.max[k])) continue;
    const q = from.physics.projectPointOnCollider(collider, p, { solid: false });
    if (!q) throw Error('Missing Margo collider projection');
    if (q.inside && Math.hypot(p[0] - q.point[0], p[1] - q.point[1], p[2] - q.point[2]) > tolerance) return true;
  }
  for (let i = 0; i < ix.length; i += 3)
    for (let j = 0; j < 3; j++) {
      const start = ix[i + j] * 3,
        end = ix[i + ((j + 1) % 3)] * 3;
      const a = xyz.subarray(start, start + 3),
        b = xyz.subarray(end, end + 3);
      if (a.some((v, k) => Math.min(v, b[k]) > box.max[k] || Math.max(v, b[k]) < box.min[k])) continue;
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const length = Math.hypot(...d);
      if (length <= 2 * tolerance) continue;
      const direction = d.map((v) => v / length);
      let distance = tolerance;
      while (distance < length - tolerance) {
        const origin = direction.map((v, k) => a[k] + distance * v);
        const hit = from.physics.raycastCollider(collider, origin, direction, {
          maxDistance: length - distance - tolerance,
          solid: false,
        });
        if (!hit) break;
        if (
          Math.abs(hit.normal.reduce((sum, v, k) => sum + v * direction[k], 0)) > 1e-5 &&
          faceStraddles(from, i, into, hit.featureId)
        )
          return true;
        distance += hit.distance + tolerance;
      }
    }
  return false;
}

export function verifyPosedOverlap(bodies) {
  const visited = new Set();
  for (const [body, entry] of bodies) {
    visited.add(body);
    const { record, name } = entry;
    const box = body.colliders[0].aabb();
    for (const other of record.physics.intersectAabb(box.min, box.max)) {
      const second = bodies.get(other);
      if (!second || visited.has(other)) continue;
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
      if (penetrates(record, target) || penetrates(target, record))
        throw Error('Posed surfaces interpenetrate: ' + name + ' and ' + second.name);
      cache.set(target, [a, b]);
    }
  }
}
