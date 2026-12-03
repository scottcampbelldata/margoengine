// Query the actual Margo Physics colliders. A support witness elsewhere cannot certify these surfaces as disjoint.
const tolerance = 0.0001; // 0.1 mm in the model's metre coordinate system.
const clearPairs = new WeakMap();

// Möller (1997), triangle/triangle intersection. A crossing requires a nonzero common
// interval inside both faces. A vertex touching a face or two coplanar seats are allowed.
function triangle(record, first) {
  return [0, 1, 2].map(k => {
    const vertex = 3 * record.indices[first + k];
    return record.positions.subarray(vertex, vertex + 3);
  });
}
const diff = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
function slice(face, plane, normal, axis) {
  const d = face.map(p => dot(diff(p, plane), normal));
  const margin = tolerance*Math.hypot(...normal);
  if (Math.min(...d) >= -margin || Math.max(...d) <= margin) return null;
  const hits = [];
  for (let i=0; i<3; i++) {
    const j=(i+1)%3;
    if (d[i] === 0) hits.push(face[i][axis]);
    if (d[i]*d[j] < 0)
      hits.push(face[i][axis]+(face[j][axis]-face[i][axis])*d[i]/(d[i]-d[j]));
  }
  return [Math.min(...hits),Math.max(...hits)];
}
function crosses(a,b) {
  const na=cross(diff(a[1],a[0]),diff(a[2],a[0])), nb=cross(diff(b[1],b[0]),diff(b[2],b[0]));
  const direction=cross(na,nb).map(Math.abs);
  const largest=Math.max(...direction);
  if (!largest) return false;
  const axis=direction.indexOf(largest), s=slice(a,b[0],nb,axis), t=slice(b,a[0],na,axis);
  return s && t && Math.min(s[1],t[1])-Math.max(s[0],t[0]) > tolerance*largest/Math.hypot(...direction);
}
function crossesAtHit(from, offset, into, hit) {
  const source = triangle(from, offset);
  if (hit.featureType === 'face') {
    const i=3*hit.featureId;
    if (!Number.isSafeInteger(i) || i<0 || i+2>=into.indices.length) throw Error('Unresolved solver contact face');
    return crosses(source,triangle(into,i));
  }
  // Edges and vertices have their own numbering. Test nearby incident triangles,
  // including triangles on the other side of a split material or vertex seam.
  if (hit.featureType !== 'vertex' && hit.featureType !== 'edge') throw Error('Unresolved solver contact feature');
  for (let i=0; i<into.indices.length; i+=3) {
    const face=triangle(into,i);
    if (hit.point.some((p,k)=>p<Math.min(face[0][k],face[1][k],face[2][k])-tolerance ||
        p>Math.max(face[0][k],face[1][k],face[2][k])+tolerance)) continue;
    if (crosses(source,face)) return true;
  }
  return false;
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
          crossesAtHit(from, i, into, hit)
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
