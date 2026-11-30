// The sea's second-order tier (SEA-02, P10 point 1): `order: 2` adds the bound waves of every pair of its waves (Sharma
// and Dean 1981 in Dalzell's 1999 form). Checked against closed forms of second-order theory:
// - one wave over a bottom: Stokes's second harmonic, (k a^2 / 4) (3 - s^2) / s^3 cos 2 psi, s = tanh(k D);
// - two deep collinear waves: (1/4) sum_ij a_i a_j [(k_i + k_j) cos(psi_i + psi_j) - |k_i - k_j| cos(psi_i - psi_j)]
//   (Longuet-Higgins 1963; Tayfun 1980), at any spacing;
// - two collinear waves over a bottom as their frequencies close: Longuet-Higgins and Stewart's (1962) set-down under the
//   group, -g (2 c_g / c - 1/2) / (g D - c_g^2) on a_1 a_2 cos(psi_1 - psi_2);
// - two deep waves running opposite ways as their frequencies close: Rayleigh's (1915) standing wave, a sum kernel of 0
//   and a difference kernel of k.
// The pair coefficients are fitted by least squares from the bound waves at 48 places and times; the waves' phases come
// from one-wave seas of the same seed (a wave's phase is set by its bin and the seed alone), cos from the height and sin
// from the slope. Limits are taken by Richardson extrapolation from spacings of 1e-3 and 2e-3 (the kernel is smooth in
// the spacing, so the extrapolated value is within O(1e-6) of the limit).
import assert from "node:assert/strict";
import test from "node:test";
import { SpectralSea } from "../dist/sea.js";
import { groupVelocity, jonswap, wavenumber } from "../dist/waves.js";

const G = 9.81;
const coded = {
  name: "MargoError",
  code: "state",
  message: /errors#physics-sea/,
};

// A spectrum of single waves: [frequency, direction, amplitude] each in its own frequency bin (one direction a bin).
function spectrum(waves, depth, directions) {
  const fs = Float64Array.from(waves.map((w) => w[0])),
    ds = Float64Array.from(directions),
    nd = ds.length,
    energy = new Float64Array(fs.length * nd),
    df = (i) => {
      if (fs.length === 1) return fs[0];
      const n = fs.length,
        lo = i > 0 ? (fs[i] + fs[i - 1]) / 2 : fs[0] - (fs[1] - fs[0]) / 2,
        hi =
          i < n - 1
            ? (fs[i] + fs[i + 1]) / 2
            : fs[n - 1] + (fs[n - 1] - fs[n - 2]) / 2;
      return hi - lo;
    };
  waves.forEach(([, direction, a], i) => {
    const j = ds.indexOf(direction);
    energy[i * nd + j] = (a * a) / (2 * df(i) * ((2 * Math.PI) / nd));
  });
  return { frequencies: fs, directions: ds, energy, depth, density: 1025 };
}

const seaOf = (waves, depth, directions, order) =>
  new SpectralSea({
    waves: spectrum(waves, depth, directions),
    gravity: G,
    order,
  });

// cos and sin of wave `w`'s phase at (x, t), from the one-wave sea holding it alone (its other bins empty).
function phaseOf(waves, w, depth, directions, x, t) {
  const alone = waves.map((v, i) => (i === w ? v : [v[0], v[1], 0])),
    s = seaOf(alone, depth, directions, 1).sample(x, 0, t),
    [f, direction, a] = waves[w],
    k = wavenumber(f, depth, G),
    dx = -s.normal[0] / s.normal[1],
    dz = -s.normal[2] / s.normal[1];
  // slope = -a sin(psi) (kx, kz).
  return [
    s.height / a,
    -(dx * Math.cos(direction) + dz * Math.sin(direction)) / (a * k),
  ];
}

const stokes = (k, depth) => {
  const s = depth < Infinity ? Math.tanh(k * depth) : 1;
  return (k * (3 - s * s)) / (2 * s * s * s);
};

// Fits a_1 a_2 B+ and a_1 a_2 B- of a two-wave sea, its self terms (Stokes) taken off; returns [B+, B-].
function fitPair(waves, depth, directions) {
  const two = seaOf(waves, depth, directions, 2),
    one = seaOf(waves, depth, directions, 1),
    [a1, a2] = [waves[0][2], waves[1][2]],
    [k1, k2] = [
      wavenumber(waves[0][0], depth, G),
      wavenumber(waves[1][0], depth, G),
    ];
  let s11 = 0,
    s12 = 0,
    s22 = 0,
    r1 = 0,
    r2 = 0;
  for (let n = 0; n < 48; n++) {
    const x = 37.1 * n,
      t = 5.3 * ((n * 7) % 48),
      [c1, n1] = phaseOf(waves, 0, depth, directions, x, t),
      [c2, n2] = phaseOf(waves, 1, depth, directions, x, t),
      bound =
        two.elevation(x, 0, t) -
        one.elevation(x, 0, t) -
        0.5 * a1 * a1 * stokes(k1, depth) * (2 * c1 * c1 - 1) -
        0.5 * a2 * a2 * stokes(k2, depth) * (2 * c2 * c2 - 1),
      u = a1 * a2 * (c1 * c2 - n1 * n2),
      v = a1 * a2 * (c1 * c2 + n1 * n2);
    s11 += u * u;
    s12 += u * v;
    s22 += v * v;
    r1 += u * bound;
    r2 += v * bound;
  }
  const det = s11 * s22 - s12 * s12;
  return [(r1 * s22 - r2 * s12) / det, (s11 * r2 - s12 * r1) / det];
}

test("order 2 gives one wave Stokes's second harmonic over a bottom and in deep water", () => {
  for (const depth of [12, 40, Infinity]) {
    const f = 0.12,
      a = 0.4,
      waves = [[f, 0, a]],
      two = seaOf(waves, depth, [0], 2),
      one = seaOf(waves, depth, [0], 1),
      k = wavenumber(f, depth, G);
    assert.equal(two.order, 2);
    assert.equal(two.boundCount, 1);
    for (const [x, t] of [
      [0, 0],
      [13.7, 2.1],
      [-50, 31.4],
    ]) {
      const h1 = one.elevation(x, 0, t),
        expected = 0.5 * stokes(k, depth) * (2 * h1 * h1 - a * a),
        got = two.elevation(x, 0, t) - h1;
      assert.ok(
        Math.abs(got - expected) <= 1e-12 * a,
        `depth ${depth}: ${got} vs ${expected}`,
      );
      // The sample's height carries it too, and its slope adds the harmonic's, -(a^2 B / 2) 2 k sin 2 psi along x.
      const s1 = one.sample(x, 0, t),
        s2 = two.sample(x, 0, t),
        dx1 = -s1.normal[0] / s1.normal[1],
        sinPsi = -dx1 / (a * k),
        dx2 =
          dx1 - 0.5 * a * a * stokes(k, depth) * 2 * k * 2 * (h1 / a) * sinPsi;
      assert.ok(Math.abs(s2.height - two.elevation(x, 0, t)) <= 1e-13);
      assert.ok(
        Math.abs(-s2.normal[0] / s2.normal[1] - dx2) <= 1e-12,
        `slope ${dx2}`,
      );
    }
  }
});

test("order 2 gives two deep collinear waves Longuet-Higgins's kernels, (k1 + k2) / 2 and -|k1 - k2| / 2", () => {
  const waves = [
      [0.1, 0, 0.5],
      [0.17, 0, 0.3],
    ],
    [plus, minus] = fitPair(waves, Infinity, [0]),
    k1 = wavenumber(0.1, Infinity, G),
    k2 = wavenumber(0.17, Infinity, G);
  assert.ok(Math.abs(plus - (k1 + k2) / 2) <= 1e-9 * k2, `${plus}`);
  assert.ok(Math.abs(minus + Math.abs(k1 - k2) / 2) <= 1e-9 * k2, `${minus}`);
});

test("order 2's difference kernel closes on Longuet-Higgins and Stewart's set-down over a bottom", () => {
  const depth = 20,
    f = 0.12,
    at = (e) =>
      fitPair(
        [
          [f, 0, 0.1],
          [f * (1 + e), 0, 0.08],
        ],
        depth,
        [0],
      )[1],
    limit = 2 * at(1e-3) - at(2e-3),
    k = wavenumber(f, depth, G),
    cg = groupVelocity(f, depth, G),
    c = (2 * Math.PI * f) / k,
    setDown = (-G * ((2 * cg) / c - 0.5)) / (G * depth - cg * cg);
  assert.ok(
    Math.abs(limit - setDown) <= 1e-5 * Math.abs(setDown),
    `${limit} vs ${setDown}`,
  );
});

test("order 2 gives two deep waves running opposite ways Rayleigh's standing wave: B+ 0 and B- k", () => {
  const f = 0.1,
    at = (e) =>
      fitPair(
        [
          [f, 0, 0.3],
          [f * (1 + e), Math.PI, 0.25],
        ],
        Infinity,
        [0, Math.PI],
      ),
    [p1, m1] = at(1e-3),
    [p2, m2] = at(2e-3),
    k = wavenumber(f, Infinity, G);
  assert.ok(Math.abs(2 * p1 - p2) <= 1e-5 * k, `${2 * p1 - p2}`);
  assert.ok(Math.abs(2 * m1 - m2 - k) <= 1e-5 * k, `${2 * m1 - m2}`);
});

test("an order-2 JONSWAP sea lifts its highest crest and its deepest trough, and gives the same bits twice", () => {
  const nf = 34,
    nd = 24,
    s = {
      frequencies: Float64Array.from(
        { length: nf },
        (_, i) => 0.04 * (1 / 0.04) ** (i / (nf - 1)),
      ),
      directions: Float64Array.from(
        { length: nd },
        (_, j) => (2 * Math.PI * j) / nd,
      ),
      energy: new Float64Array(nf * nd),
      depth: Infinity,
      density: 1025,
    };
  jonswap({ height: 4, period: 9, direction: 0 }, s, G);
  const one = new SpectralSea({ waves: s, gravity: G }),
    two = new SpectralSea({ waves: s, gravity: G, order: 2 });
  assert.equal(one.order, 1);
  assert.equal(one.boundCount, 0);
  assert.ok(two.boundCount > 0 && two.boundCount < two.waveCount);
  // At the linear record's highest crest and deepest trough the bound waves lift the surface: in a narrow band they add
  // k A^2 / 2 cos(2 psi), the same sign at crest and trough (Longuet-Higgins 1963), so crests stand higher, troughs flatter.
  let crest = 0,
    trough = 0;
  for (let i = 1; i < 1200; i++) {
    if (one.elevation(0, 0, 0.5 * i) > one.elevation(0, 0, 0.5 * crest))
      crest = i;
    if (one.elevation(0, 0, 0.5 * i) < one.elevation(0, 0, 0.5 * trough))
      trough = i;
  }
  const lift = (i) =>
      two.elevation(0, 0, 0.5 * i) - one.elevation(0, 0, 0.5 * i),
    kp = (2 * Math.PI) ** 2 / 81 / G,
    peak = one.elevation(0, 0, 0.5 * crest);
  assert.ok(lift(crest) > 0.2 * 0.5 * kp * peak * peak, `${lift(crest)}`);
  assert.ok(lift(trough) > 0, `${lift(trough)}`);
  assert.equal(
    two.elevation(3, 4, 5),
    new SpectralSea({ waves: s, gravity: G, order: 2 }).elevation(3, 4, 5),
  );
});

test("order 2 refuses an order out of range, water too shallow for Stokes theory and too many waves to pair", () => {
  const waves = [[0.1, 0, 0.5]];
  assert.throws(() => seaOf(waves, Infinity, [0], 3), coded);
  // A 10 s wave over 3 m: Hs Lp^2 / D^3 is far above 40.
  assert.throws(() => seaOf(waves, 3, [0], 2), coded);
  seaOf(waves, 3, [0], 1);
  // 60 bins under 2.5 f_p, each with 36 directions of energy: 2160 waves to pair.
  const nf = 60,
    nd = 72,
    s = {
      frequencies: Float64Array.from(
        { length: nf },
        (_, i) => 0.05 + (0.2 * i) / (nf - 1),
      ),
      directions: Float64Array.from(
        { length: nd },
        (_, j) => (2 * Math.PI * j) / nd,
      ),
      energy: new Float64Array(nf * nd),
      depth: Infinity,
      density: 1025,
    };
  jonswap({ height: 2, period: 10, direction: 0 }, s, G);
  assert.throws(
    () => new SpectralSea({ waves: s, gravity: G, order: 2 }),
    coded,
  );
});
