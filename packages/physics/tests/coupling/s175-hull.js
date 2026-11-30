import { readFileSync } from 'node:fs';

// Daley, Ship Structures (2019), offset table on printed p. 52. Each pair is elevation from
// the nominal waterline and starboard half-breadth, in full-scale metres. Move the loft to the
// CG supplied by the independent towing setup. The deck cap only closes the hydrostatic mesh.
const sections = JSON.parse(readFileSync(new URL('../data/s175-offsets.json', import.meta.url), 'utf8'));
export function s175Hull(scale = 1 / 40, levels = 12) {
  const vertices = [];
  const indices = [];
  const longitudinalCentre = -2.43;
  const verticalCentre = 8.5 - 9.5;
  const slices = [];
  for (const { x, points } of sections) {
    const floor = points[0][0];
    const deck = points.at(-1)[0];
    const length = [0];
    for (let i = 1; i < points.length; i++) {
      const [a, b] = points[i - 1];
      const [y, z] = points[i];
      length.push(length.at(-1) + Math.hypot(y - a, z - b));
    }
    const deduced = [[floor, 0]];
    for (let i = 1; i < levels; i++) {
      const target = (i / levels) * length.at(-1);
      const next = length.findIndex((arc) => arc >= target);
      const prev = next - 1;
      const blend = (target - length[prev]) / (length[next] - length[prev]);
      const [y, z] = points[prev];
      const [nextY, nextZ] = points[next];
      deduced.push([y + blend * (nextY - y), z + blend * (nextZ - z)]);
    }
    deduced.push([deck, points.at(-1)[1]]);
    const curve = [
      ...deduced,
      ...deduced
        .slice(1)
        .reverse()
        .map(([y, z]) => [y, -z]),
    ];
    slices.push({ x, curve });
    for (const [y, z] of curve)
      vertices.push((x - longitudinalCentre) * scale, (y - verticalCentre) * scale, z * scale);
  }
  const width = slices[0].curve.length;
  for (let s = 0; s < slices.length - 1; s++) {
    for (let j = 0; j < width; j++) {
      const a = s * width + j;
      const d = s * width + ((j + 1) % width);
      indices.push(a, a + width, d + width, a, d + width, d);
    }
  }
  for (const slice of [0, slices.length - 1]) {
    const c = vertices.length / 3;
    const { x, curve } = slices[slice];
    vertices.push((x - longitudinalCentre) * scale, ((curve[0][0] + curve[levels][0]) / 2 - verticalCentre) * scale, 0);
    for (let j = 0; j < width; j++) {
      const a = slice * width + j;
      const b = slice * width + ((j + 1) % width);
      if (slice === 0) indices.push(c, a, b);
      else indices.push(c, b, a);
    }
  }
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

/** Split the loft's wetted triangles until every retained edge resolves the shortest baked wave. */
export function s175PanelMesh(scale, levels, waterline, edgeLimit) {
  const mesh = s175Hull(scale, levels);
  const vertices = Array.from(mesh.vertices);
  const indices = [];
  const midpoints = new Map();
  const distanceSquared = (a, b) =>
    (vertices[3 * a] - vertices[3 * b]) ** 2 +
    (vertices[3 * a + 1] - vertices[3 * b + 1]) ** 2 +
    (vertices[3 * a + 2] - vertices[3 * b + 2]) ** 2;
  const longestAllowed = edgeLimit ** 2;
  const add = (a, b, c) => {
    const ab = distanceSquared(a, b);
    const bc = distanceSquared(b, c);
    const ca = distanceSquared(c, a);
    if (Math.max(ab, bc, ca) <= longestAllowed || [a, b, c].every((i) => vertices[3 * i + 1] > waterline)) {
      indices.push(a, b, c);
      return;
    }
    if (bc > ab && bc >= ca) [a, b, c] = [b, c, a];
    else if (ca > ab && ca > bc) [a, b, c] = [c, a, b];
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    let midpoint = midpoints.get(key);
    if (midpoint === undefined) {
      midpoint = vertices.length / 3;
      midpoints.set(key, midpoint);
      for (let k = 0; k < 3; k++) vertices.push((vertices[3 * a + k] + vertices[3 * b + k]) / 2);
    }
    add(a, midpoint, c);
    add(midpoint, b, c);
  };
  for (let k = 0; k < mesh.indices.length; k += 3) add(mesh.indices[k], mesh.indices[k + 1], mesh.indices[k + 2]);
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}
