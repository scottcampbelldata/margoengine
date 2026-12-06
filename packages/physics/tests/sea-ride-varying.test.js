// A sea riding a current that varies along one direction (SEA-02, P10 point 3, piece 2b): `SpectralSea` `ride:
// {direction, stations}` keeps each wave's absolute frequency and its wavenumber across the direction (a steady medium,
// F. P. Bretherton and C. J. R. Garrett, "Wavetrains in inhomogeneous moving media", Proc. R. Soc. A 302, 1968), solves
// its wavenumber along the direction from the Doppler dispersion relation, carries its wave action flux and blocks or
// turns it where its absolute group velocity along the direction reaches 0. Checked against the closed forms of M. S.
// Longuet-Higgins and R. W. Stewart, "The changes in amplitude of short gravity waves on steady non-uniform currents",
// J. Fluid Mech. 10, 1961 (doi 10.1017/S0022112061000342):
// - deep water on a collinear current: A / A0 = c0 / sqrt(c (c + 2 U)), its wavenumber, and blocking at U = -g / (4 omega)
//   (no amplitude from the first station past it on);
// - deep water on a shear current V(x) along z: A / A0 = sqrt(sin 2 a0 / sin 2 a) with k sin a = k0 sin a0, the phase
//   the integral of the wavenumber along x (Simpson's rule's derived bound), and the turning point;
// - the Miche cap: A k at most 0.142 pi tanh(k D) on a wave grown by an opposing current;
// - a current the same at every station is `ride: true`'s uniform current, to the derived rounding bound;
// - the native kernel gives the TypeScript bits with `across` and choppiness on 1 and 2 participants;
// - stations, directions, orders and currents out of range are refused with coded errors.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SpectralSea } from '../dist/sea.js';
import { jonswap } from '../dist/waves.js';

const G = 9.81;
const EPS = 2 ** -52;
const coded = { name: 'MargoError', message: /errors#physics-sea/ };

/** One deep (or `depth`) wave of frequency f, heading theta and amplitude a0: a spectrum of one bin. */
const lone = (f, theta, a0, depth = Infinity) => ({
  frequencies: Float64Array.of(f),
  directions: Float64Array.of(theta),
  energy: Float64Array.of((a0 * a0) / (2 * f * 2 * Math.PI)),
  depth,
  density: 1025,
});

/** A current of water, fn(x, z) = [ux, uz] m/s, steady. */
const flowing = (fn) => ({
  medium: 'water',
  cell: [0, 0, 0],
  sample: (x, y, z, t, out = { velocity: [0, 0, 0], density: 1025, temperature: 0 }) => {
    const [ux, uz] = fn(x, z);
    out.velocity[0] = ux;
    out.velocity[1] = 0;
    out.velocity[2] = uz;
    out.temperature = 288.15;
    return out;
  },
});

/** A lone wave's amplitude and phase at (x, z): its heights a quarter of its period apart, A cos and A sin. */
function wave(sea, x, z, omega, t = 3) {
  const c = sea.elevation(x, z, t),
    s = sea.elevation(x, z, t + Math.PI / (2 * omega));
  return { a: Math.hypot(c, s), theta: Math.atan2(s, c) };
}

const evenly = (from, to, count) => Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1));

test('ride stations: a deep wave against a ramp of current follows Longuet-Higgins and Stewart and is blocked at U = -g / (4 omega)', () => {
  const f = 0.125,
    omega = 2 * Math.PI * f,
    a0 = 0.01,
    L = 2000,
    blocking = -G / (4 * omega),
    U = (x) => (x <= 0 ? 0 : x >= L ? 1.2 * blocking : (1.2 * blocking * x) / L),
    stations = evenly(0, L, 65),
    sea = new SpectralSea({
      waves: lone(f, 0, a0),
      gravity: G,
      current: flowing((x) => [U(x), 0]),
      ride: { stations },
    }),
    out = new Float32Array(4),
    c0 = G / omega;
  let alive = 0;
  for (const s of stations) {
    const u = U(s),
      { a } = wave(sea, s, 0, omega);
    if (G + 4 * u * omega < 0) {
      // Past blocking: the wave is gone (its amplitude 0 from the first station beyond the blocking current on).
      assert.equal(a, 0, `blocked at ${s}`);
      continue;
    }
    alive++;
    // sqrt(g k) + k U = omega: sqrt(k) = (sqrt(g + 4 U omega) - sqrt(g)) / (2 U).
    const y = u === 0 ? omega / Math.sqrt(G) : (Math.sqrt(G + 4 * u * omega) - Math.sqrt(G)) / (2 * u),
      c = Math.sqrt(G) / y,
      expect = (a0 * c0) / Math.sqrt(c * (c + 2 * u)),
      // The root converges to 1e-13 of k, which moves the action flux's c_g / 2 + U by its share c_g / |c_g + U|.
      bound = 1e-13 * (2 + c / 2 / Math.abs(c / 2 + u)) + 64 * EPS;
    assert.ok(Math.abs(a / expect - 1) <= bound, `A at ${s}: ${a} against ${expect}`);
    sea.waveComponents(3, out, [s, 0]);
    assert.ok(Math.abs(out[0] / (y * y) - 1) <= 2 ** -23, `k at ${s}`);
  }
  // Blocking at U = -g / (4 omega), 5/6 of the ramp: every station before it carries the wave.
  assert.equal(alive, stations.filter((s) => s < L / 1.2).length);
});

test('ride stations: a wave grown by an opposing current is capped at the Miche height', () => {
  const f = 0.125,
    omega = 2 * Math.PI * f,
    a0 = 2,
    L = 2000,
    blocking = -G / (4 * omega),
    U = (x) => (x <= 0 ? 0 : (0.999 * blocking * Math.min(x, L)) / L),
    stations = evenly(0, L, 41),
    sea = new SpectralSea({
      waves: lone(f, 0, a0),
      gravity: G,
      current: flowing((x) => [U(x), 0]),
      ride: { stations },
    }),
    c0 = G / omega;
  let capped = 0;
  for (const s of stations) {
    const u = U(s),
      y = u === 0 ? omega / Math.sqrt(G) : (Math.sqrt(G + 4 * u * omega) - Math.sqrt(G)) / (2 * u),
      k = y * y,
      c = Math.sqrt(G) / y,
      grown = (a0 * c0) / Math.sqrt(c * (c + 2 * u)),
      cap = (0.142 * Math.PI) / k,
      { a } = wave(sea, s, 0, omega),
      bound = 1e-13 * (2 + c / 2 / Math.abs(c / 2 + u)) + 64 * EPS;
    if (grown > cap) capped++;
    assert.ok(Math.abs(a / Math.min(grown, cap) - 1) <= bound, `A at ${s}: ${a}, grown ${grown}, cap ${cap}`);
  }
  assert.ok(capped >= 3, `the cap holds the wave near blocking (${capped} stations)`);
});

test('ride stations: a deep wave across a shear current refracts as Longuet-Higgins and Stewart, its phase the integral of k_x, and turns', () => {
  const f = 0.1,
    omega = 2 * Math.PI * f,
    a0 = 0.02,
    L = 3000,
    V = (x) => (x <= 0 ? 0 : (2.5 * Math.min(x, L)) / L),
    stations = evenly(0, L, 49),
    k0 = (omega * omega) / G;
  for (const heading of [0.6, 1.1]) {
    const sea = new SpectralSea({
        waves: lone(f, heading, a0),
        gravity: G,
        current: flowing((x) => [0, V(x)]),
        ride: { stations },
      }),
      ky = k0 * Math.sin(heading),
      // k = (omega - ky V)^2 / g and k_x = sqrt(k^2 - ky^2), real until the turning point k = ky.
      kAt = (x) => (omega - ky * V(x)) ** 2 / G,
      kx = (x) => Math.sqrt(Math.max(0, kAt(x) ** 2 - ky * ky)),
      start = wave(sea, 0, 0, omega).theta;
    let turned = false;
    for (const s of stations) {
      const k = kAt(s),
        { a, theta } = wave(sea, s, 0, omega);
      if (!(ky < k)) {
        turned = true;
        assert.equal(a, 0, `turned at ${s}`);
        continue;
      }
      const angle = Math.asin(ky / k),
        expect = a0 * Math.sqrt(Math.sin(2 * heading) / Math.sin(2 * angle)),
        cg = Math.sqrt(G / k) / 2;
      assert.ok(
        Math.abs(a / expect - 1) <= 1e-13 * (2 + cg / (cg * Math.cos(angle))) + 64 * EPS,
        `A at ${s} (${heading})`,
      );
      if (turned || s === 0) continue;
      // The phase from x = 0: the integral of k_x, by a fine Simpson sum (4096 steps); the sea's 16 steps a station
      // err by at most (s / 2880) h^4 max|k_x''''|, with h a step and the fourth derivative by differences.
      const n = 4096,
        dh = s / n,
        step = s / 48 / 16;
      let integral = kx(0) + kx(s),
        fourth = 0;
      for (let i = 1; i < n; i++) integral += (i % 2 ? 4 : 2) * kx(i * dh);
      integral *= dh / 3;
      for (let x = 2 * step; x <= s - 2 * step; x += step)
        fourth = Math.max(
          fourth,
          Math.abs(kx(x - 2 * step) - 4 * kx(x - step) + 6 * kx(x) - 4 * kx(x + step) + kx(x + 2 * step)) / step ** 4,
        );
      const bound = 2 * ((s / 2880) * step ** 4 * fourth) + 1e-11 * integral + 64 * EPS * (integral + 2 * Math.PI),
        d = Math.abs(((theta - start - integral) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      assert.ok(Math.min(d, 2 * Math.PI - d) <= bound, `phase at ${s} (${heading}): off ${d}, bound ${bound}`);
    }
    // The steeper wave turns where omega - ky V = sqrt(g ky), V about 0.99 m/s; the other crosses the whole shear.
    assert.equal(turned, heading === 1.1);
  }
});

function spectrum(height, { nf = 12, nd = 10, depth = Infinity, period = 8, direction = 0.4 } = {}) {
  const s = {
    frequencies: Float64Array.from({ length: nf }, (_, i) => 0.05 * (0.6 / 0.05) ** (i / Math.max(1, nf - 1))),
    directions: Float64Array.from({ length: nd }, (_, j) => (2 * Math.PI * j) / nd),
    energy: new Float64Array(nf * nd),
    depth,
    density: 1025,
  };
  return jonswap({ height, period, direction }, s, G);
}

test('ride stations: a current the same at every station is the uniform ride, to the rounding of the roots', () => {
  const current = flowing(() => [1.1, -0.4]);
  for (const extra of [{}, { choppiness: 0.5 }]) {
    const options = { waves: spectrum(2, { depth: 40 }), gravity: G, current, ...extra },
      uniform = new SpectralSea({ ...options, ride: true }),
      stations = new SpectralSea({ ...options, ride: { direction: [1, 2], stations: [-1000, 0, 1000] } }),
      out = new Float32Array(4 * uniform.waveCount);
    uniform.waveComponents(0, out);
    for (const [x, z, t] of [
      [10, 20, 5],
      [-700, 300, 40],
      [1500, -900, 120],
    ]) {
      // Each root sits a few ulp of k from k0, which moves a phase by 16 ulp of k (|x| + |z| + |U| t) at most.
      let bound = 0;
      for (let i = 0; i < uniform.waveCount; i++) {
        const k = Math.hypot(out[4 * i], out[4 * i + 1]);
        bound += out[4 * i + 2] * (1 + 2 * k) * 16 * EPS * (k * (Math.abs(x) + Math.abs(z) + 1.2 * t) + 2 * Math.PI);
      }
      const a = uniform.sample(x, z, t),
        b = stations.sample(x, z, t);
      assert.ok(Math.abs(a.height - b.height) <= bound, `height at ${x}, ${z}`);
      for (let c = 0; c < 3; c++) {
        assert.ok(Math.abs(a.normal[c] - b.normal[c]) <= bound, `normal at ${x}, ${z}`);
        assert.ok(Math.abs(a.velocity[c] - b.velocity[c]) <= 2 * bound, `velocity at ${x}, ${z}`);
      }
    }
  }
});

test('ride stations: the native kernel gives the TypeScript bits on every query', async () => {
  const current = flowing((x, z) => [0.6 + 0.0008 * x, -0.3 + 0.0004 * z]),
    field = {
      cell: [0, 0, 0],
      sample: (x, z) => spectrum(1 + Math.max(0, Math.min(2, (x + 1000) / 1000)), { depth: 30 }),
    },
    ride = { direction: [1, 2], stations: [-1500, -300, 0, 200, 900, 1600] };
  for (const options of [
    { waves: spectrum(2), current, ride, gravity: G },
    { waves: field, across: { min: [-1000, -1000], max: [1000, 1000], nodes: [3, 3] }, current, ride, gravity: G },
    {
      waves: spectrum(2, { depth: 12, period: 7 }),
      current,
      ride,
      choppiness: 0.7,
      surfaceTension: 0.0735,
      gravity: G,
    },
  ])
    for (const threads of [1, 2]) {
      const ts = new SpectralSea(options);
      using native = await SpectralSea.load(options, { threads });
      const places = [
        [250, -300, 0, -2],
        [-1000, 1000, 3.5, -6],
        [5321.5, -88, 17.25, 0.1],
        [0, 0, 2, -1],
        [-2400, -100, 8, -3],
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

test('ride stations: stations, directions, orders and currents out of range are refused with coded errors', () => {
  const waves = spectrum(2),
    current = flowing(() => [1, 0]),
    make = (ride, extra = {}) => new SpectralSea({ waves, current, ride, ...extra });
  assert.throws(() => make({ stations: [0] }), coded);
  assert.throws(() => make({ stations: [0, 0] }), coded);
  assert.throws(() => make({ stations: [10, -10] }), coded);
  assert.throws(() => make({ stations: [0, NaN] }), coded);
  assert.throws(() => make({ stations: [0, 2e9] }), coded);
  assert.throws(() => make({ stations: evenly(0, 1, 1025) }), coded);
  assert.throws(() => make({}), coded);
  assert.throws(() => make(null), coded);
  assert.throws(() => make({ direction: [0, 0], stations: [0, 1] }), coded);
  assert.throws(() => make({ direction: [Infinity, 0], stations: [0, 1] }), coded);
  assert.throws(() => make({ stations: [0, 1] }, { order: 2 }), coded);
  assert.throws(() => new SpectralSea({ waves, ride: { stations: [0, 1] } }), coded);
  assert.throws(
    () => new SpectralSea({ waves, current: flowing((x) => [x > 50 ? 60 : 0, 0]), ride: { stations: [0, 100] } }),
    coded,
  );
  // Stations times waves over 4,194,304: 1024 stations of a 4,200-wave sea.
  const big = {
    frequencies: Float64Array.from({ length: 70 }, (_, i) => 0.05 + 0.005 * i),
    directions: Float64Array.from({ length: 60 }, (_, j) => (2 * Math.PI * j) / 60),
    energy: new Float64Array(4200).fill(1e-4),
    depth: Infinity,
    density: 1025,
  };
  assert.throws(() => new SpectralSea({ waves: big, current, ride: { stations: evenly(0, 1, 1024) } }), coded);
  assert.doesNotThrow(() => make({ direction: [3, 4], stations: [-5, 5] }));
});
