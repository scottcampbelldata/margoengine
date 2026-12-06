// A laker of the Edmund Fitzgerald's size as a render model holds it: 222 m by 22.9 m, 11.9 m deep, a box midbody with a
// rounded stern and a fine bow, in a glTF frame (bow toward -X, up +Y, port +Z), 20 floats a vertex like a gltf/pbr
// primitive. Used by the ship-ride tests.
export const LAKER = { length: 222, beam: 22.9, depth: 11.9, draft: 8.2 };

/** Half-breadth scale along the hull, u from 0 (stern) to 1 (bow). */
function shape(u) {
  if (u < 0.12) return 0.35 + 0.65 * Math.sin((u / 0.12) * (Math.PI / 2));
  if (u > 0.85) return Math.cos(((u - 0.85) / 0.15) * (Math.PI / 2)) * 0.98 + 0.02;
  return 1;
}

/** The hull as one model primitive: rings along the length, each a superellipse (flat sides and bottom, a tight bilge). */
export function lakerModel({ stations = 48, around = 24 } = {}) {
  const { length: L, beam: B, depth: D } = LAKER,
    vertices = [],
    indices = [],
    ids = [];
  for (let i = 0; i <= stations; i++) {
    const u = i / stations,
      k = shape(u),
      x = (0.5 - u) * L,
      ring = [];
    for (let j = 0; j < around; j++) {
      const a = ((j + 0.5) / around) * 2 * Math.PI,
        c = Math.cos(a),
        s = Math.sin(a),
        y = Math.sign(s) * Math.abs(s) ** 0.15,
        z = Math.sign(c) * Math.abs(c) ** 0.15;
      vertices.push(x, (D / 2) * (1 + y), (B / 2) * k * z);
      for (let f = 3; f < 20; f++) vertices.push(0);
      ring.push(vertices.length / 20 - 1);
    }
    ids.push(ring);
  }
  for (let i = 0; i < stations; i++)
    for (let j = 0; j < around; j++) {
      const a = ids[i][j],
        b = ids[i][(j + 1) % around],
        c = ids[i + 1][(j + 1) % around],
        d = ids[i + 1][j];
      indices.push(a, b, c, a, c, d);
    }
  return {
    primitives: [
      {
        vertices: Float32Array.from(vertices),
        indices: Uint32Array.from(indices),
        node: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], name: 'Hull' },
      },
    ],
  };
}

/** A closed box from `min` to `max` (x, y, z), as a stride-3 model part. */
function box(min, max) {
  const vertices = [];
  for (let c = 0; c < 8; c++) vertices.push(c & 1 ? max[0] : min[0], c & 2 ? max[1] : min[1], c & 4 ? max[2] : min[2]);
  // Each face's corners, wound outward.
  const quads = [
    [0, 4, 6, 2],
    [1, 3, 7, 5],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 2, 3, 1],
    [4, 5, 7, 6],
  ];
  const indices = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

/**
 * A laker's hull with the stern of a real model (bow +X, up +Y, keel at 0, 8.2 m draught): a 210 m box hull, a counter
 * that overhangs its stern from 6 m up, a thin rudder hung under the counter behind an open aperture, and a forecastle
 * that overhangs the bow above the waterline. Read at 32 stations, the station through the aperture has no breadth from
 * the keel to 5 m while the rudder's station aft of it and the hull's forward of it do, and the bow's last station has
 * none below the forecastle.
 */
export function aperturedModel() {
  return [
    box([-105, 0, -11.45], [105, 11.9, 11.45]),
    box([-117, 6, -10], [-105, 11.9, 10]),
    box([-116, 1, -0.15], [-112, 6, 0.15]),
    box([105, 10, -6], [111, 11.9, 6]),
  ];
}

/** A SpectralSea of one regular wave: amplitude a (m), frequency f (Hz, the nearest bin), toward `direction` (rad from +X toward +Z). */
export function regularSea(SpectralSea, { amplitude, frequency, direction = 0, depth = Infinity, density = 1025 }) {
  const n = 64,
    nd = 36,
    frequencies = Float64Array.from({ length: n }, (_, i) => 0.01 * 40 ** (i / (n - 1))),
    directions = Float64Array.from({ length: nd }, (_, j) => (2 * Math.PI * j) / nd),
    energy = new Float64Array(n * nd);
  let bin = 1;
  for (let i = 1; i < n - 1; i++)
    if (Math.abs(frequencies[i] - frequency) < Math.abs(frequencies[bin] - frequency)) bin = i;
  const dir = Math.round((((direction % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / ((2 * Math.PI) / nd)) % nd;
  energy[bin * nd + dir] =
    (amplitude * amplitude) / 2 / (((frequencies[bin + 1] - frequencies[bin - 1]) / 2) * ((2 * Math.PI) / nd));
  const waves = { frequencies, directions, energy, depth, density };
  return { sea: new SpectralSea({ waves }), frequency: frequencies[bin], waves };
}
