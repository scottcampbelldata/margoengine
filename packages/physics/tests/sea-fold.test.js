// A choppy sea's fold (SEA-02, P10 point 3, gap 4 of the rival check): with `fold`, `SpectralSea.sample` answers the
// determinant J = (1 + dDx/dx)(1 + dDz/dz) - (dDx/dz)(dDz/dx) of the surface particles' horizontal map and the axis it
// squeezes along (Tessendorf 2001; the whitecap onset of Dupuy and Bruneton 2012), as `FFTOcean.sample`'s `jacobian`.
// Checked against closed forms and differences:
// - at choppiness 0 the map is the identity: J is 1 exactly and the squeeze has no axis, [0, 0];
// - J against a central difference of the displaced places X(p) = p - lambda sum A k / |k| sin(k p + phase), built from
//   `waveComponents`, for one Gerstner wave and for a mixed sea. The bound is derived per entry of the map's Jacobian:
//   the differences' truncation e^2 / 6 lambda sum A k^3, the f32 rounding of `waveComponents` (6e-8 of k and A, half an
//   f32 ulp of a phase under 2 pi, 2.4e-7 rad) times lambda sum A k (1 + k |p|), the label solve's tolerance (1e-9 m,
//   over the map's smallest stretch) times lambda sum A k^2, and the differences' rounding; the determinant's error is
//   that times the entries' sizes;
// - one deep Gerstner wave squeezes most at its crest, J = 1 - lambda k A along [1, 0], so it folds (J < 0) exactly when
//   lambda k A passes 1: at lambda k A 0.9 no place folds, at 1.1 the crest does;
// - the native kernel gives the TypeScript bits for `sample` and `sampleMany` on 1 and 2 participants;
// - a fold that is not a boolean, a fold with order 2 and a sampleMany output too short for ten numbers a place are
//   refused with coded errors.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SpectralSea } from '../dist/sea.js';
import { jonswap } from '../dist/waves.js';

const G = 9.81;
const coded = { name: 'MargoError', code: 'state', message: /errors#physics-sea/ };

/** A spectrum holding one wave: energy only in the 0.1 Hz bin along +x, of amplitude `a` m. */
function oneWave(a) {
  const frequencies = Float64Array.from([0.05, 0.1, 0.2]),
    directions = Float64Array.from([0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]),
    energy = new Float64Array(12);
  energy[4] = (a * a) / (2 * 0.075 * (Math.PI / 2));
  return { frequencies, directions, energy, depth: Infinity, density: 1025 };
}

function mixed({ depth = Infinity, height = 3, period = 9 } = {}) {
  const nf = 18,
    nd = 12,
    s = {
      frequencies: Float64Array.from({ length: nf }, (_, i) => 0.05 * (0.6 / 0.05) ** (i / (nf - 1))),
      directions: Float64Array.from({ length: nd }, (_, j) => (2 * Math.PI * j) / nd),
      energy: new Float64Array(nf * nd),
      depth,
      density: 1025,
    };
  return jonswap({ height, period, direction: 0.4 }, s, G);
}

/** The sea's deep waves at time t as `waveComponents` gives them. */
function waves(sea, t) {
  const out = new Float32Array(4 * sea.waveCount);
  sea.waveComponents(t, out);
  return Array.from({ length: sea.waveCount }, (_, i) => ({
    kx: out[4 * i],
    kz: out[4 * i + 1],
    a: out[4 * i + 2],
    phase: out[4 * i + 3],
  }));
}

/** The displaced place X(p) of the particle whose still place is p, at choppiness l. */
function moved(list, l, px, pz) {
  let x = px,
    z = pz;
  for (const { kx, kz, a, phase } of list) {
    const k = Math.hypot(kx, kz),
      s = Math.sin(kx * px + kz * pz + phase);
    x -= (l * a * kx * s) / k;
    z -= (l * a * kz * s) / k;
  }
  return [x, z];
}

/** J by central differences of X(p) with step e, and its derived bound against the sea's (see the header). */
function differenced(list, l, px, pz, e) {
  const [xe, ze] = moved(list, l, px + e, pz),
    [xw, zw] = moved(list, l, px - e, pz),
    [xn, zn] = moved(list, l, px, pz + e),
    [xs, zs] = moved(list, l, px, pz - e),
    txx = (xe - xw) / (2 * e),
    tzx = (ze - zw) / (2 * e),
    txz = (xn - xs) / (2 * e),
    tzz = (zn - zs) / (2 * e),
    j = txx * tzz - txz * tzx;
  let s1 = 0,
    s2 = 0,
    s3 = 0,
    sa = 0;
  for (const { kx, kz, a } of list) {
    const k = Math.hypot(kx, kz);
    s1 += a * k * (1 + k * Math.hypot(px, pz));
    s2 += a * k * k;
    s3 += a * k ** 3;
    sa += a;
  }
  // The map's smallest stretch is at least J over its largest, which is at most 1 + lambda sum A k.
  const stretch = Math.max(j, 0) / (1 + l * s1),
    entry =
      ((e * e) / 6) * l * s3 +
      l * s1 * (2 * 6e-8 + 2.4e-7) +
      (l * s2 * 2e-9) / stretch +
      (4 * 2.2e-16 * (Math.hypot(px, pz) + l * sa)) / e,
    bound = entry * (Math.abs(txx) + Math.abs(tzz) + Math.abs(txz) + Math.abs(tzx)) + 2 * entry * entry;
  return { j, bound };
}

test('at choppiness 0 the fold is the identity: J is 1 and the squeeze has no axis', () => {
  const sea = new SpectralSea({ waves: mixed(), gravity: G, fold: true }),
    plain = new SpectralSea({ waves: mixed(), gravity: G });
  for (const [x, z, t] of [
    [0, 0, 0],
    [12.5, -7.25, 3.5],
    [-140, 66, 41.75],
  ]) {
    const s = sea.sample(x, z, t);
    assert.equal(s.jacobian, 1);
    assert.deepEqual(s.foldDirection, [0, 0]);
    assert.equal(s.height, plain.sample(x, z, t).height);
    assert.equal(plain.sample(x, z, t).jacobian, undefined);
  }
  const many = sea.sampleMany(Float64Array.from([1, 2, 3, 4]), 5);
  assert.equal(many.length, 20);
  assert.deepEqual([many[7], many[8], many[9], many[17]], [1, 0, 0, 1]);
  assert.equal(plain.sampleMany(Float64Array.from([1, 2, 3, 4]), 5).length, 14);
});

test('J matches a central difference of the displaced surface, for one Gerstner wave and for a mixed sea', () => {
  const cases = [
    { sea: new SpectralSea({ waves: oneWave(9), gravity: G, choppiness: 1, fold: true }), l: 1 },
    { sea: new SpectralSea({ waves: mixed(), gravity: G, choppiness: 0.8, fold: true }), l: 0.8 },
  ];
  for (const { sea, l } of cases)
    for (const t of [0, 3.5]) {
      const list = waves(sea, t);
      for (let i = 0; i < 24; i++) {
        const px = -45 + 3.7 * i,
          pz = 30 - 2.9 * i,
          [x, z] = moved(list, l, px, pz),
          { j, bound } = differenced(list, l, px, pz, 0.02),
          s = sea.sample(x, z, t);
        assert.ok(j > 0.3, `a squeezed but unfolded place (J ${j})`);
        assert.ok(Math.abs(s.jacobian - j) <= bound, `J ${s.jacobian}, differenced ${j}, bound ${bound}`);
        assert.ok(Math.abs(Math.hypot(...s.foldDirection) - 1) < 1e-15);
        if (list.length === 1) {
          // One wave along +x: J = 1 - lambda k A cos(theta_p), squeezed along x where the wave rises (cos > 0).
          const { kx, a, phase } = list[0],
            c = Math.cos(kx * px + phase);
          assert.ok(Math.abs(s.jacobian - (1 - l * kx * a * c)) <= 4e-7 * l * kx * a + bound);
          assert.deepEqual(s.foldDirection, c > 0 ? [1, 0] : [0, 1]);
        }
      }
    }
});

test('one Gerstner wave folds at its crest exactly when lambda k A passes 1, with J = 1 - lambda k A', () => {
  const k = (2 * Math.PI * 0.1) ** 2 / G;
  for (const [l, steep] of [
    [1, 0.9],
    [1, 1.1],
    [0.5, 1.6],
  ]) {
    const sea = new SpectralSea({ waves: oneWave(steep / k), gravity: G, choppiness: l, fold: true }),
      [{ kx, a, phase }] = waves(sea, 0),
      crest = -phase / kx,
      s = sea.sample(crest, 0, 0),
      expected = 1 - l * kx * a;
    // The f32 wave data (6e-8 of k and A) and the f32 phase's half ulp, which moves the crest to second order only.
    assert.ok(
      Math.abs(s.jacobian - expected) <= 2e-7 * l * kx * a,
      `crest J ${s.jacobian}, 1 - lambda k A ${expected}`,
    );
    assert.deepEqual(s.foldDirection, [1, 0]);
    // Below the onset no place over a wavelength folds; above it the crest does.
    if (l * steep < 1) {
      const L = (2 * Math.PI) / kx;
      let least = Infinity;
      for (let i = 0; i < 1024; i++) least = Math.min(least, sea.sample(crest + (i * L) / 1024, 0, 0).jacobian);
      assert.ok(least > 0 && least >= expected - 2e-7, `least J ${least}`);
    } else assert.ok(s.jacobian < 0, `folded crest J ${s.jacobian}`);
  }
});

test('a native sea gives the TypeScript fold bits on 1 and 2 participants', async () => {
  const options = { waves: mixed({ depth: 12, height: 1.5, period: 7 }), gravity: G, choppiness: 0.8, fold: true },
    plain = new SpectralSea(options),
    points = Float64Array.from({ length: 64 }, (_, i) => (i % 2 ? 45 - ((i * 53) % 90) : -60 + ((i * 37) % 120))),
    want = plain.sampleMany(points, 7.25);
  for (const threads of [1, 2]) {
    using sea = await SpectralSea.load(options, { threads });
    assert.deepEqual(sea.sampleMany(points, 7.25), want);
    for (let i = 0; i < 4; i++) {
      const s = sea.sample(points[2 * i], points[2 * i + 1], 7.25),
        p = plain.sample(points[2 * i], points[2 * i + 1], 7.25);
      assert.equal(s.jacobian, p.jacobian);
      assert.deepEqual(s.foldDirection, p.foldDirection);
      assert.equal(s.jacobian, want[10 * i + 7]);
    }
  }
});

test('a fold that is not a boolean, a fold with order 2 and a short sampleMany output are refused', () => {
  assert.throws(() => new SpectralSea({ waves: mixed(), gravity: G, fold: 'yes' }), coded);
  assert.throws(() => new SpectralSea({ waves: mixed(), gravity: G, order: 2, fold: true }), coded);
  const sea = new SpectralSea({ waves: mixed(), gravity: G, choppiness: 0.5, fold: true });
  assert.throws(() => sea.sampleMany(Float64Array.from([1, 2]), 0, new Float64Array(7)), coded);
});
