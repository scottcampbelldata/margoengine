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
