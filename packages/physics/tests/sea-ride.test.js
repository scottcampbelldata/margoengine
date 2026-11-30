// A sea riding a current (SEA-02, P10 point 3): `SpectralSea` `ride` takes the spectrum as the sea the water at `at`
// carries, each wave's frequency its intrinsic one sigma, and runs each wave at a fixed place at the Doppler-shifted
// omega = sigma + k . U (F. P. Bretherton and C. J. R. Garrett, "Wavetrains in inhomogeneous moving media", Proc. R. Soc.
// A 302, 1968, eq. 2.4 for a uniform medium; I. G. Jonsson, "Wave-current interactions", The Sea 9A, 1990, sec. 2).
// Checked:
// - Galilean: the riding sea at (x, z, t) is the still sea at (x - U t, z - U t, t), with U in the water's velocity, for
//   the height, normal, velocity, pressure and the water below, at order 1, at order 2 over a bottom and on a choppy sea,
//   to the derived rounding bound of the two ways of summing a phase;
// - Doppler: a lone wave's phase at a fixed place turns at sigma + k . U, with and against the current, and across it
//   not at all faster;
// - the native kernel gives the TypeScript bits on every query, with `across`, order 2 and choppiness, on 1 and 2
//   participants;
// - a ride without a current, a ride that is not a boolean and a current over 50 m/s are refused with coded errors.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SpectralSea } from '../dist/sea.js';
import { jonswap } from '../dist/waves.js';

const G = 9.81;
const EPS = 2 ** -52;
const coded = { name: 'MargoError', message: /errors#physics-sea/ };

function spectrum(height, { nf = 14, nd = 12, depth = Infinity, period = 8, direction = 0.4 } = {}) {
  const s = {
    frequencies: Float64Array.from({ length: nf }, (_, i) => 0.05 * (0.6 / 0.05) ** (i / Math.max(1, nf - 1))),
    directions: Float64Array.from({ length: nd }, (_, j) => (2 * Math.PI * j) / nd),
    energy: new Float64Array(nf * nd),
    depth,
    density: 1025,
  };
  return jonswap({ height, period, direction }, s, G);
}

/** A uniform current of water, [ux, uz] m/s at every place and time. */
const flowing = ([ux, uz]) => ({
  medium: 'water',
  cell: [0, 0, 0],
  sample: (x, y, z, t, out = { velocity: [0, 0, 0], density: 1025, temperature: 0 }) => {
    out.velocity[0] = ux;
    out.velocity[1] = 0;
    out.velocity[2] = uz;
    out.temperature = 288.15;
    return out;
  },
});

/** The waves' amplitudes, largest wavenumber and largest frequency (waveComponents at t = 0, the sea's own). */
function waves(sea) {
  const out = new Float32Array(4 * sea.waveCount);
  sea.waveComponents(0, out);
  let a = 0,
    ak = 0,
    k = 0;
  for (let i = 0; i < sea.waveCount; i++) {
    const kn = Math.hypot(out[4 * i], out[4 * i + 1]);
    a += out[4 * i + 2];
    ak += out[4 * i + 2] * kn;
    k = Math.max(k, kn);
  }
  return { a, ak, k };
}

test('ride: the riding sea is the still sea at x - U t (Galilean), at order 1, order 2 and choppy', () => {
  const U = [1.3, -0.6];
  for (const options of [
    { waves: spectrum(2), gravity: G },
    { waves: spectrum(1.5, { depth: 30 }), order: 2, gravity: G },
    { waves: spectrum(2, { depth: 12, period: 7 }), choppiness: 0.6, gravity: G },
  ]) {
    const still = new SpectralSea(options),
      ride = new SpectralSea({ ...options, current: flowing(U), ride: true }),
      { a, ak, k } = waves(still),
      omega = Math.sqrt(G * k);
    for (const [x, z, t, y] of [
      [12, -40, 3.5, -2],
      [-250, 90, 61.25, -6],
      [800, 1300, 400, -0.5],
    ]) {
      const xs = x - U[0] * t,
        zs = z - U[1] * t,
        // Each phase is summed two ways: kx x + kz z - sigma t + (phi - k . U t) and kx (x - Ux t) + kz (z - Uz t) -
        // sigma t + phi, each sum's terms within |k| (|x| + |z| + 2 |U| t) + omega t + 2 pi, so each phase rounds to at most
        // 8 ulp of that; a height moves by sum A dtheta, a slope by sum A k dtheta (a choppy sea's label search carries
        // the same phase error through its Newton steps, and order 2 sums pairs of phases: 4 times the bound).
        dtheta = 8 * EPS * (k * (Math.abs(x) + Math.abs(z) + 2 * Math.hypot(...U) * t) + omega * t + 2 * Math.PI),
        tight = 4 * dtheta,
        a1 = still.sample(xs, zs, t),
        b1 = ride.sample(x, z, t);
      assert.ok(Math.abs(b1.height - a1.height) <= a * tight + 1e-15, `height at ${x}, ${z}, ${t}`);
      for (const c of [0, 1, 2])
        assert.ok(Math.abs(b1.normal[c] - a1.normal[c]) <= ak * tight + 1e-15, `normal ${c} at ${x}, ${z}, ${t}`);
      assert.ok(Math.abs(b1.velocity[0] - U[0] - a1.velocity[0]) <= ak * omega * tight * 10 + 1e-14, 'velocity x');
      assert.ok(Math.abs(b1.velocity[1] - a1.velocity[1]) <= ak * omega * tight * 10 + 1e-14, 'velocity up');
      assert.ok(Math.abs(b1.velocity[2] - U[1] - a1.velocity[2]) <= ak * omega * tight * 10 + 1e-14, 'velocity z');
      assert.deepEqual(b1.current, [U[0], 0, U[1]]);
      const pa = still.pressure(xs, y, zs, t),
        pb = ride.pressure(x, y, z, t);
      assert.ok(Math.abs(pb - pa) <= 1025 * G * a * tight * 10 + 1e-9, `pressure at ${x}, ${y}, ${z}, ${t}`);
      const above = still.water.sample(xs, y, zs, t),
        wa = above.velocity,
        wb = ride.water.sample(x, y, z, t).velocity;
      // Above the surface there is no water, so no current either.
      if (!(above.density > 0)) {
        assert.deepEqual(wb, [0, 0, 0]);
        continue;
      }
      assert.ok(Math.abs(wb[0] - U[0] - wa[0]) <= ak * omega * tight * 10 + 1e-14, 'water x');
      assert.ok(Math.abs(wb[1] - wa[1]) <= ak * omega * tight * 10 + 1e-14, 'water up');
      assert.ok(Math.abs(wb[2] - U[1] - wa[2]) <= ak * omega * tight * 10 + 1e-14, 'water z');
    }
  }
});

test('ride: a lone wave at a fixed place turns at the Doppler-shifted frequency sigma + k . U', () => {
  // One bin, one direction: a single deep-water wave at 0.1 Hz along x, k = sigma^2 / g.
  const s = {
      frequencies: Float64Array.of(0.1),
      directions: Float64Array.of(0),
      energy: Float64Array.of(1),
      depth: Infinity,
      density: 1025,
    },
    sigma = 2 * Math.PI * 0.1,
    k = (sigma * sigma) / G,
    out = new Float32Array(4);
  for (const [U, omega] of [
    [[0.8, 0], sigma + 0.8 * k], // with the current: faster at a fixed place
    [[-0.8, 0], sigma - 0.8 * k], // against it: slower
    [[0, 2], sigma], // across it: unchanged
    [[0.5, 0.5], sigma + 0.5 * k],
  ]) {
    const sea = new SpectralSea({ waves: s, current: flowing(U), ride: true, gravity: G });
    assert.equal(sea.waveCount, 1);
    sea.waveComponents(0, out);
    const amp = out[2];
    // The phase a renderer draws at t, and the height at a fixed place: A cos(k x - omega t + phi).
    const phi = Math.atan2(-sea.elevation(Math.PI / (2 * k), 0, 0), sea.elevation(0, 0, 0));
    for (const t of [0.7, 13.25, 250]) {
      for (const x of [0, 37.5, -410]) {
        const h = amp * Math.cos(k * x - omega * t + phi);
        // A is the f32 of out (6e-8 relative); the phase sums carry 8 ulp of k |x| + omega t + 2 pi.
        const bound = amp * (1.2e-7 + 8 * EPS * (k * Math.abs(x) + omega * t + 2 * Math.PI)) + 1e-7 * amp;
        assert.ok(Math.abs(sea.elevation(x, 0, t) - h) <= bound, `U ${U} at ${x}, ${t}`);
      }
      sea.waveComponents(t, out);
      const turned = (phi - omega * t) % (2 * Math.PI);
      const d = Math.abs(((out[3] - turned + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
      assert.ok(d <= 1e-6, `drawn phase at ${t}`);
    }
  }
});

test('ride: the native kernel gives the TypeScript bits on every query', async () => {
  const current = flowing([0.9, -1.4]),
    field = {
      cell: [0, 0, 0],
      sample: (x, z) => spectrum(1 + Math.max(0, Math.min(2, (x + 1000) / 1000)), { depth: 30 }),
    },
    across = { min: [-1000, -1000], max: [1000, 1000], nodes: [3, 3] };
  for (const options of [
    { waves: spectrum(2), current, ride: true, gravity: G },
    { waves: field, across, current, ride: true, order: 2, gravity: G },
    { waves: spectrum(2, { depth: 12, period: 7 }), current, ride: true, choppiness: 0.7, gravity: G },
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

test('ride: a ride without a current, not a boolean or on a current over 50 m/s is refused with coded errors', () => {
  const waves = spectrum(2);
  assert.throws(() => new SpectralSea({ waves, ride: true }), coded);
  assert.throws(() => new SpectralSea({ waves, current: flowing([1, 0]), ride: 1 }), coded);
  assert.throws(() => new SpectralSea({ waves, current: flowing([40, 40]), ride: true }), coded);
  assert.throws(() => new SpectralSea({ waves, current: flowing([NaN, 0]), ride: true }), coded);
  // 50 m/s itself rides; without ride the current only adds its velocity, so the sea is the still sea's.
  assert.doesNotThrow(() => new SpectralSea({ waves, current: flowing([50, 0]), ride: true }));
  const still = new SpectralSea({ waves }),
    carried = new SpectralSea({ waves, current: flowing([1, 0]) });
  assert.equal(carried.elevation(30, 40, 12), still.elevation(30, 40, 12));
});
