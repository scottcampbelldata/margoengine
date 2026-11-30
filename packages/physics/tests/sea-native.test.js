// The native sea (SEA-02, P10 point 6): `SpectralSea.load` sums a sea's waves in Rust/Wasm SIMD (the
// sea-surface-kernel crate) and `sampleMany` splits a batch of places among 1, 2 or 4 participants. Checked:
// - every query (`sample`, `elevation`, `pressure`, `water.sample`, `sampleMany`) gives the bits of the TypeScript sea,
//   at order 1 and 2, in deep and finite water, choppy, with surface tension, near the cell and 1e8 m from it (the sea
//   answers in its cell's frame, so a far world is a moved cell: a floating origin);
// - the same answers on 1, 2 and 4 participants, and twice in a row;
// - the work counts are the sums' own: a place takes `waves` linear terms (and a choppy sea's label steps), b (b + 1) / 2
//   pair terms at order 2 of which all but an odd row's last are done two to an f64x2 lane, split evenly by place;
// - a refreshed or re-looked sea is restaged; a disposed native sea and bad batches are refused with coded errors.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SpectralSea } from '../dist/sea.js';
import { jonswap } from '../dist/waves.js';

const G = 9.81;
const coded = { name: 'MargoError', message: /errors#physics-sea/ };

function spectrum({ nf = 18, nd = 12, depth = Infinity, height = 3, period = 9 } = {}) {
  const s = {
    frequencies: Float64Array.from({ length: nf }, (_, i) => 0.05 * (0.6 / 0.05) ** (i / (nf - 1))),
    directions: Float64Array.from({ length: nd }, (_, j) => (2 * Math.PI * j) / nd),
    energy: new Float64Array(nf * nd),
    depth,
    density: 1025,
  };
  return jonswap({ height, period, direction: 0.4 }, s, G);
}

const seas = {
  'order 1, deep': { waves: spectrum(), gravity: G },
  'order 1, 12 m, choppy': { waves: spectrum({ depth: 12, height: 1.5, period: 7 }), gravity: G, choppiness: 0.8 },
  'order 1, ripples': { waves: spectrum({ nf: 12, height: 0.05, period: 1.5 }), gravity: G, surfaceTension: 0.0735 },
  'order 2, deep': { waves: spectrum(), gravity: G, order: 2 },
  'order 2, 30 m': { waves: spectrum({ depth: 30, height: 2, period: 8 }), gravity: G, order: 2 },
};

/** Places and times near the cell and far out in it, with depths for the pressure and the water. */
const places = [
  [0, 0, 0, -1],
  [12.5, -7.25, 3.5, -4],
  [-140, 66, 41.75, 0.5],
  [1e8 + 3, -1e8 + 1, 9e5, -2.5],
];

function answers(sea) {
  return places.map(([x, z, t, y]) => ({
    sample: sea.sample(x, z, t),
    elevation: sea.elevation(x, z, t),
    pressure: sea.pressure(x, y, z, t),
    water: sea.water.sample(x, y, z, t),
  }));
}

function grid(n) {
  const points = new Float64Array(2 * n);
  for (let i = 0; i < n; i++) {
    points[2 * i] = -60 + ((i * 37) % 120) + 0.125 * i;
    points[2 * i + 1] = 45 - ((i * 53) % 90);
  }
  return points;
}

for (const [name, options] of Object.entries(seas))
  test(`the native sea gives the TypeScript sea's bits: ${name}`, async () => {
    const scalar = new SpectralSea(options),
      expected = answers(scalar),
      points = grid(37),
      many = scalar.sampleMany(points, 17.5);
    assert.equal(scalar.readNativeWork(), undefined);
    // sampleMany is sample at each place.
    for (let i = 0; i < 37; i++) {
      const s = scalar.sample(points[2 * i], points[2 * i + 1], 17.5);
      assert.deepEqual(Array.from(many.subarray(7 * i, 7 * i + 7)), [s.height, ...s.normal, ...s.velocity]);
    }
    for (const threads of [1, 2, 4]) {
      using sea = await SpectralSea.load(options, { threads });
      assert.equal(sea.readNativeWork(), undefined);
      assert.deepEqual(answers(sea), expected);
      assert.deepEqual(answers(sea), expected);
      assert.deepEqual(sea.sampleMany(points, 17.5), many);
      const work = sea.readNativeWork(),
        b = sea.boundCount,
        pairs = (b * (b + 1)) / 2;
      assert.equal(work.threads, threads);
      assert.equal(work.points, 37);
      // Two pair sums a place at order 2: the bound waves' height and slopes, and their potential's surface velocity.
      assert.equal(work.pairs, 2 * 37 * pairs);
      // Row i of the pair table holds b - i pairs, and each of the ceil(b / 2) odd rows leaves its last out of the lanes.
      assert.equal(work.pairs - work.lanes, 2 * 37 * Math.ceil(b / 2));
      if (!options.choppiness) assert.equal(work.waves, 37 * sea.waveCount);
      else assert.ok(work.waves >= 2 * 37 * sea.waveCount);
      assert.deepEqual(
        work.workers.map((w) => w.points),
        Array.from(
          { length: threads },
          (_, p) => Math.floor((37 * (p + 1)) / threads) - Math.floor((37 * p) / threads),
        ),
      );
    }
  });

test('a native batch of more than one call (4096 places) keeps the bits and counts all of its work', async () => {
  const options = seas['order 2, 30 m'],
    scalar = new SpectralSea(options),
    points = grid(4100);
  using sea = await SpectralSea.load(options, { threads: 2 });
  assert.deepEqual(sea.sampleMany(points, 3), scalar.sampleMany(points, 3));
  const b = sea.boundCount;
  assert.equal(sea.readNativeWork().points, 4100);
  assert.equal(sea.readNativeWork().pairs, 4100 * b * (b + 1));
});

test('a native sea follows refresh and setLook, and refuses queries once disposed', async () => {
  const waves = spectrum({ depth: 30, height: 2, period: 8 }),
    field = { cell: [4096, 0, -8192], sample: () => waves },
    options = { waves: field, gravity: G, order: 2 },
    scalar = new SpectralSea(options);
  const sea = await SpectralSea.load(options);
  assert.deepEqual(sea.cell, [4096, 0, -8192]);
  scalar.setLook({ steepness: 0.7, swell: { share: 0.3, period: 12, direction: 1 } });
  sea.setLook({ steepness: 0.7, swell: { share: 0.3, period: 12, direction: 1 } });
  assert.deepEqual(answers(sea), answers(scalar));
  // A larger sea after a refresh: the native memory grows and is restaged.
  jonswap({ height: 2.5, period: 10, direction: -0.3 }, waves, G);
  scalar.refresh();
  sea.refresh();
  assert.deepEqual(answers(sea), answers(scalar));
  sea[Symbol.dispose]();
  assert.throws(() => sea.elevation(0, 0, 0), coded);
  await assert.rejects(SpectralSea.load(options, { threads: 3 }), { ...coded, code: 'unsupported' });
  const aborted = AbortSignal.abort();
  await assert.rejects(SpectralSea.load(options, { signal: aborted }), { name: 'AbortError' });
});

test('sampleMany refuses bad batches before answering any place', async () => {
  using sea = await SpectralSea.load(seas['order 1, deep']);
  assert.throws(() => sea.sampleMany([0, 0], 0), { ...coded, code: 'state' });
  assert.throws(() => sea.sampleMany(new Float64Array(3), 0), { ...coded, code: 'state' });
  assert.throws(() => sea.sampleMany(new Float64Array(4), 0, new Float64Array(13)), { ...coded, code: 'state' });
  assert.throws(() => sea.sampleMany(Float64Array.of(0, 0, 2e9, 0), 0), { ...coded, code: 'state' });
  assert.throws(() => sea.sampleMany(new Float64Array(2), Number.NaN), { ...coded, code: 'state' });
  assert.equal(sea.readNativeWork(), undefined);
  assert.deepEqual(sea.sampleMany(new Float64Array(0), 0), new Float64Array(0));
});
