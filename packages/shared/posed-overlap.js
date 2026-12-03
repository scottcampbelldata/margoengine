// Query the actual Margo Physics colliders. A support witness elsewhere cannot certify these surfaces as disjoint.
const tolerance = 0.0001; // 0.1 mm in the model's metre coordinate system.
const clearPairs = new WeakMap();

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
      const origin = direction.map((v, k) => a[k] + tolerance * v);
      const hit = from.physics.raycastCollider(collider, origin, direction, {
        maxDistance: length - 2 * tolerance,
        solid: false,
      });
      if (hit && Math.abs(hit.normal.reduce((sum, v, k) => sum + v * direction[k], 0)) > 1e-5) return true;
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
