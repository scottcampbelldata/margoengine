// A sea whose spectrum varies across the scene (SEA-02, P10 point 3): `SpectralSea` `across` reads the wave field at the
// nodes of a grid and blends each wave's amplitude bilinearly between them, every place keeping every wave's wavenumber
// and phase (a slowly varying wave train: Whitham 1965, Bretherton and Garrett 1968; Jeschke et al. 2018's amplitude
// field). Checked:
// - a node's sea is the sea of its own spectrum (height, velocity, pressure, water), at order 1 and order 2;
// - a uniform field across a grid is the sea without one, value for value;
// - between nodes each wave's amplitude is the bilinear blend of its nodes', beyond the grid the nearest edge's;
// - the surface is continuous across a cell's edge, and its normal is the height's slope with the amplitude's own
//   gradient in it (central differences, to their derived truncation bound);
// - the native kernel gives the TypeScript bits on every query, on 1 and 2 participants;
// - a grid that cannot be read is refused with coded errors.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SpectralSea } from '../dist/sea.js';
import { jonswap } from '../dist/waves.js';

const G = 9.81;
const coded = { name: 'MargoError', message: /errors#physics-sea/ };
const across = { min: [-1000, -1000], max: [1000, 1000], nodes: [3, 3] };

function spectrum(height, { nf = 16, nd = 12, depth = Infinity, period = 8 } = {}) {
  const s = {
    frequencies: Float64Array.from({ length: nf }, (_, i) => 0.05 * (0.6 / 0.05) ** (i / (nf - 1))),
    directions: Float64Array.from({ length: nd }, (_, j) => (2 * Math.PI * j) / nd),
    energy: new Float64Array(nf * nd),
    depth,
    density: 1025,
  };
  return jonswap({ height, period, direction: 0.4 }, s, G);
}

/** A field whose height grows across the grid (2 m at its centre, 0.5 to 3.5 m at its corners). */
const field = (options, height = (x, z) => 2 + (1.2 * x) / 1000 + (0.3 * z) / 1000) => ({
  cell: [0, 0, 0],
  sample: (x, z) => spectrum(height(Math.max(-1000, Math.min(1000, x)), Math.max(-1000, Math.min(1000, z))), options),
});

const nodes = [
  [-1000, -1000],
  [0, -1000],
  [1000, 0],
  [0, 0],
  [-1000, 1000],
  [1000, 1000],
];
const times = [0, 3.25, 41.5];
const close = (a, b, what) => assert.ok(Math.abs(a - b) <= 1e-12 * (1 + Math.abs(b)), `${what}: ${a} against ${b}`);

for (const [name, extra] of [
  ['order 1, deep', {}],
  ['order 2, 30 m', { order: 2, depth: 30 }],
]) {
  test(`across, ${name}: a node's sea is the sea of its own spectrum`, () => {
    const { order = 1, depth = Infinity } = extra,
      waves = field({ depth }),
      sea = new SpectralSea({ waves, across, order, gravity: G });
    for (const [x, z] of nodes) {
      const own = new SpectralSea({ waves: waves.sample(x, z), order, gravity: G });
      assert.equal(sea.waveCount, own.waveCount);
      assert.equal(sea.boundCount, own.boundCount);
      for (const t of times) {
        const a = sea.sample(x, z, t),
          b = own.sample(x, z, t);
        close(a.height, b.height, `height at ${x}, ${z}, ${t}`);
        // The normal also carries the amplitude's own slope there (checked below), so it is not the node's sea's.
        for (let i = 0; i < 3; i++) close(a.velocity[i], b.velocity[i], `velocity ${i}`);
        close(sea.pressure(x, -3, z, t), own.pressure(x, -3, z, t), 'pressure 3 m down');
        close(sea.pressure(x, 0.2, z, t), own.pressure(x, 0.2, z, t), 'pressure 0.2 m up');
        const u = sea.water.sample(x, -5, z, t).velocity,
          v = own.water.sample(x, -5, z, t).velocity;
        for (let i = 0; i < 3; i++) close(u[i], v[i], `water ${i}`);
      }
    }
  });
}

test('across: a uniform field across a grid is the sea without one, value for value', () => {
  const waves = field({ depth: 30 }, () => 2),
    plain = new SpectralSea({ waves, order: 2, gravity: G }),
    grid = new SpectralSea({ waves, across, order: 2, gravity: G });
  for (const [x, z] of [...nodes, [313.5, -712.25], [4000, 9]])
    for (const t of times) {
      const a = grid.sample(x, z, t),
        b = plain.sample(x, z, t);
      assert.ok(a.height === b.height && a.normal.every((v, i) => v === b.normal[i]));
      assert.ok(a.velocity.every((v, i) => v === b.velocity[i]));
      assert.equal(grid.pressure(x, -2, z, t), plain.pressure(x, -2, z, t));
    }
});

test('across: between nodes each amplitude is the bilinear blend of its nodes, beyond the grid the nearest edge', () => {
  const waves = field({}),
    sea = new SpectralSea({ waves, across, gravity: G }),
    n = sea.waveCount,
    at = (x, z) => {
      const out = new Float32Array(4 * n);
      sea.waveComponents(0, out, [x, z]);
      return Array.from({ length: n }, (_, i) => out[4 * i + 2]);
    },
    node = (x, z) => {
      const own = new SpectralSea({ waves: waves.sample(x, z), gravity: G }),
        out = new Float32Array(4 * n);
      own.waveComponents(0, out);
      return Array.from({ length: n }, (_, i) => out[4 * i + 2]);
    };
  // A place a quarter of the way along x and 0.7 along z in the cell from (0, -1000) to (1000, 0).
  const [a, b, c, d] = [node(0, -1000), node(1000, -1000), node(0, 0), node(1000, 0)],
    blend = at(250, -300);
  for (let i = 0; i < n; i++) {
    const want = 0.75 * (0.3 * a[i] + 0.7 * c[i]) + 0.25 * (0.3 * b[i] + 0.7 * d[i]);
    assert.ok(Math.abs(blend[i] - want) <= 2e-7 * want, `wave ${i}: ${blend[i]} against ${want}`);
  }
  const edge = at(1000, 400),
    beyond = at(7000, 400);
  for (let i = 0; i < n; i++) assert.equal(beyond[i], edge[i]);
  // The default place is `at`.
  const centre = node(0, 0),
    standard = new Float32Array(4 * n);
  sea.waveComponents(0, standard);
  for (let i = 0; i < n; i++) assert.ok(Math.abs(standard[4 * i + 2] - centre[i]) <= 2e-7 * centre[i]);
});

test('across: the surface is continuous across a cell edge and its normal is the slope of its height', () => {
  const waves = field({}),
    sea = new SpectralSea({ waves, across, gravity: G }),
    n = sea.waveCount,
    out = new Float32Array(4 * n);
  sea.waveComponents(0, out, [1000, 1000]);
  // Central differences of step h: the truncation is h^2 / 6 times the third derivative of A cos(theta); with A linear
  // along each axis inside a cell that is at most sum (A k^3 + 3 |grad A| k^2) h^2 / 6, |grad A| at most the tallest
  // node's A over a spacing of 1000 m; and rounding adds 2 eps sum A / h.
  const h = 1e-3;
  let truncation = 0,
    size = 0;
  for (let i = 0; i < n; i++) {
    const k = Math.hypot(out[4 * i], out[4 * i + 1]),
      a = out[4 * i + 2];
    truncation += ((a * k ** 3 + (3 * a * k * k) / 1000) * h * h) / 6;
    size += a;
  }
  const bound = 1.01 * truncation + (4 * 2.2e-16 * size) / h;
  for (const [x, z, t] of [
    [250, -300, 1.5],
    [-610.5, 444.25, 12],
    [7.5, 999, 30.75],
  ]) {
    const s = sea.sample(x, z, t),
      dx = (sea.elevation(x + h, z, t) - sea.elevation(x - h, z, t)) / (2 * h),
      dz = (sea.elevation(x, z + h, t) - sea.elevation(x, z - h, t)) / (2 * h);
    assert.ok(Math.abs(-s.normal[0] / s.normal[1] - dx) <= bound, `x slope at ${x}, ${z}`);
    assert.ok(Math.abs(-s.normal[2] / s.normal[1] - dz) <= bound, `z slope at ${x}, ${z}`);
  }
  // Across the edge x = 0 the height moves by no more than its slope over the step.
  let slope = 0;
  for (let i = 0; i < n; i++) slope += out[4 * i + 2] * (Math.hypot(out[4 * i], out[4 * i + 1]) + 1e-3);
  for (const t of times) {
    const left = sea.elevation(-1e-7, 321, t),
      right = sea.elevation(1e-7, 321, t);
    assert.ok(Math.abs(left - right) <= 2e-7 * slope + 1e-14, `the edge at ${t}`);
  }
});

test('across: the native kernel gives the TypeScript bits on every query', async () => {
  for (const options of [
    { waves: field({}), across, gravity: G },
    { waves: field({ depth: 30 }), across, order: 2, gravity: G },
    { waves: field({ depth: 12, period: 7 }), across: { ...across, nodes: [4, 5] }, choppiness: 0.7, gravity: G },
  ])
    for (const threads of [1, 2]) {
      const ts = new SpectralSea(options);
      using native = await SpectralSea.load(options, { threads });
      const places = [
        [250, -300, 0, -2],
        [-1000, 1000, 3.5, -6],
        [5321.5, -88, 17.25, 0.1],
        [0, 0, 2, -1],
      ];
      for (const [x, z, t, y] of places) {
        assert.deepEqual(native.sample(x, z, t), ts.sample(x, z, t));
        assert.equal(native.elevation(x, z, t), ts.elevation(x, z, t));
        assert.equal(native.pressure(x, y, z, t), ts.pressure(x, y, z, t));
        assert.deepEqual(native.water.sample(x, y, z, t), ts.water.sample(x, y, z, t));
      }
      const points = Float64Array.from(places.flatMap(([x, z]) => [x, z]));
      assert.deepEqual(native.sampleMany(points, 9.5), ts.sampleMany(points, 9.5));
    }
});

test('across: a grid that cannot be read is refused with coded errors', () => {
  const waves = field({});
  assert.throws(() => new SpectralSea({ waves: spectrum(2), across }), coded);
  for (const nodes of [[1, 3], [66, 2], [2.5, 3], [3]])
    assert.throws(() => new SpectralSea({ waves, across: { ...across, nodes } }), coded);
  for (const [min, max] of [
    [
      [0, 0],
      [0, 10],
    ],
    [
      [10, 0],
      [0, 10],
    ],
    [
      [NaN, 0],
      [10, 10],
    ],
    [
      [0, 0],
      [1e10, 10],
    ],
    [
      [0, 0],
      [1e-4, 1],
    ],
  ])
    assert.throws(() => new SpectralSea({ waves, across: { min, max, nodes: [2, 2] } }), coded);
  // Nodes with another grid of frequencies, or too many amplitudes.
  const odd = { cell: [0, 0, 0], sample: (x, z) => spectrum(2, { nf: x > 0 ? 15 : 16 }) };
  assert.throws(() => new SpectralSea({ waves: odd, across }), coded);
  const fine = { cell: [0, 0, 0], sample: () => spectrum(2, { nf: 64, nd: 72 }) };
  assert.throws(() => new SpectralSea({ waves: fine, across: { ...across, nodes: [65, 65] } }), coded);
});
