// A choppy sea (SEA-02, P10 point 1): `SpectralSea` `choppiness` moves each surface particle along its linear orbit and
// answers a query at (x, z) for the particle that is there. Checked against closed forms:
// - one deep wave at choppiness 1 is Gerstner's trochoid, whose height at a fixed place is, to third order in the slope
//   kA, A cos(theta) + (kA^2 / 2) cos(2 theta) - kA^2 / 2: Stokes's second harmonic (Stokes 1847) under a mean level
//   lowered by kA^2 / 2 (the trochoid's mean over the place, -(1/L) integral of A cos(u) kA cos(u) du). The terms left
//   are of order (kA)^2 A, so each Fourier coefficient is held to (kA)^2 A;
// - the velocity is the particle's: for one wave u = A omega cos(theta_p) along the wave and w = A omega sin(theta_p),
//   so u = omega h exactly and u^2 + w^2 = (A omega)^2 (rounding);
// - the normal is the moved surface's: its slopes -n_x / n_y match centred differences of `elevation` to the
//   differences' own error, e^2 / 6 times the third derivative (sum A k^3 on the unmoved surface; e^2 sum A k^3 leaves
//   a factor 6 for the chop's) plus the Newton tolerance over e;
// - out-of-range choppiness and choppiness with order 2 are refused with a coded error; a wave steep enough to loop
//   (kA 1.2) still answers finite heights and unit normals.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SpectralSea } from '../dist/sea.js';
import { jonswap } from '../dist/waves.js';

const G = 9.81;
const coded = { name: 'MargoError', code: 'state', message: /errors#physics-sea/ };

/** A spectrum holding one wave: energy only in the 0.1 Hz bin along +x, of amplitude `a` m. */
function oneWave(a, depth = Infinity) {
  const frequencies = Float64Array.from([0.05, 0.1, 0.2]),
    directions = Float64Array.from([0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]),
    energy = new Float64Array(12);
  // The middle bin runs half-way to each neighbour, 0.075 to 0.15 Hz, and a quarter turn: A = sqrt(2 E df dtheta).
  energy[4] = (a * a) / (2 * 0.075 * (Math.PI / 2));
  return { frequencies, directions, energy, depth, density: 1025 };
}

function wave(sea) {
  const out = new Float32Array(4 * sea.waveCount);
  sea.waveComponents(0, out);
  return { kx: out[0], kz: out[1], a: out[2], phase: out[3] };
}

test("one deep wave at choppiness 1 is Gerstner's, with Stokes's second harmonic over a lowered mean", () => {
  const sea = new SpectralSea({ waves: oneWave(2.5), gravity: G, choppiness: 1 }),
    { kx, kz, a: a32 } = wave(sea);
  assert.ok(Math.abs(kx - (2 * Math.PI * 0.1) ** 2 / G) < 1e-7 * kx);
  assert.equal(sea.waveCount, 1);
  assert.equal(kz, 0);
  // The deep-water wavenumber in doubles (waveComponents rounds kx to f32, which would leak across a 512-point period).
  const k = (2 * Math.PI * 0.1) ** 2 / G,
    // The f32 amplitude of waveComponents is the sea's to 6e-8 of it, far inside the bound below.
    a = a32,
    n = 512,
    L = (2 * Math.PI) / k,
    h = Float64Array.from({ length: n }, (_, i) => sea.elevation((i * L) / n, 0, 0)),
    eps = k * a;
  assert.ok(eps > 0.05 && eps < 0.15, `kA ${eps}`);
  // The phase of the wave at x = 0 and t = 0: theta = k x + phase.
  const { phase } = wave(sea),
    coefficient = (m) => {
      let c = 0;
      for (let i = 0; i < n; i++) c += (h[i] * Math.cos(m * ((k * i * L) / n + phase))) / n;
      return m === 0 ? c : 2 * c;
    },
    bound = eps * eps * a;
  assert.ok(Math.abs(coefficient(0) + (eps * a) / 2) <= bound, `mean ${coefficient(0)}, -kA^2/2 = ${(-eps * a) / 2}`);
  assert.ok(Math.abs(coefficient(1) - a) <= bound, `first harmonic ${coefficient(1)}, A = ${a}`);
  assert.ok(
    Math.abs(coefficient(2) - (eps * a) / 2) <= bound,
    `second harmonic ${coefficient(2)}, kA^2/2 = ${(eps * a) / 2}`,
  );
  // The linear sea has no second harmonic: the chop is what makes it.
  const flat = new SpectralSea({ waves: oneWave(2.5), gravity: G }),
    h0 = Float64Array.from({ length: n }, (_, i) => flat.elevation((i * L) / n, 0, 0));
  let c2 = 0;
  for (let i = 0; i < n; i++) c2 += (2 * h0[i] * Math.cos(2 * ((k * i * L) / n + phase))) / n;
  assert.ok(Math.abs(c2) < 1e-12, `linear second harmonic ${c2}`);
});

test("a choppy sea's velocity is the surface particle's", () => {
  const sea = new SpectralSea({ waves: oneWave(1.2), gravity: G, choppiness: 1 }),
    { a } = wave(sea),
    omega = 2 * Math.PI * 0.1;
  for (let i = 0; i < 40; i++) {
    const s = sea.sample(7.3 * i, 0, 1.7 * i);
    assert.ok(Math.abs(s.velocity[0] - omega * s.height) < 1e-12, `u ${s.velocity[0]} = omega h ${omega * s.height}`);
    assert.ok(Math.abs(Math.hypot(s.velocity[0], s.velocity[1]) - a * omega) < 1e-6 * a * omega);
    assert.equal(s.velocity[2], 0);
  }
});

test("a choppy sea's normal is its moved surface's, in deep water and over a bottom", () => {
  for (const depth of [Infinity, 20]) {
    const s = {
        frequencies: Float64Array.from({ length: 34 }, (_, i) => 0.04 * (1 / 0.04) ** (i / 33)),
        directions: Float64Array.from({ length: 24 }, (_, j) => (2 * Math.PI * j) / 24),
        energy: new Float64Array(34 * 24),
        depth,
        density: 1025,
      },
      sea = new SpectralSea({
        waves: jonswap({ height: 3, period: 9, direction: 0.4 }, s, G),
        gravity: G,
        choppiness: 1,
      }),
      out = new Float32Array(4 * sea.waveCount);
    sea.waveComponents(0, out);
    let third = 0;
    for (let n = 0; n < sea.waveCount; n++) third += out[4 * n + 2] * Math.hypot(out[4 * n], out[4 * n + 1]) ** 3;
    const e = 1e-2,
      bound = e * e * third + 2e-9 / e;
    for (let i = 0; i < 30; i++) {
      const x = 13.1 * i - 150,
        z = 7.7 * i - 90,
        t = 2.3 * i,
        q = sea.sample(x, z, t),
        sx = (sea.elevation(x + e, z, t) - sea.elevation(x - e, z, t)) / (2 * e),
        sz = (sea.elevation(x, z + e, t) - sea.elevation(x, z - e, t)) / (2 * e);
      assert.ok(Math.abs(Math.hypot(...q.normal) - 1) < 1e-12);
      assert.ok(
        Math.abs(-q.normal[0] / q.normal[1] - sx) <= bound,
        `depth ${depth} x slope ${-q.normal[0] / q.normal[1]} vs ${sx}`,
      );
      assert.ok(
        Math.abs(-q.normal[2] / q.normal[1] - sz) <= bound,
        `depth ${depth} z slope ${-q.normal[2] / q.normal[1]} vs ${sz}`,
      );
      assert.equal(q.height, sea.elevation(x, z, t));
    }
  }
});

test('choppiness out of range, or with order 2, is refused; a looping wave still answers finite values', () => {
  for (const choppiness of [-0.1, 1.5, NaN, Infinity])
    assert.throws(() => new SpectralSea({ waves: oneWave(1), choppiness }), {
      ...coded,
      message: /choppiness is 0 to 1/,
    });
  assert.throws(() => new SpectralSea({ waves: oneWave(1), choppiness: 0.5, order: 2 }), {
    ...coded,
    message: /pass choppiness 0 with order 2/,
  });
  assert.equal(new SpectralSea({ waves: oneWave(1) }).choppiness, 0);
  // kA = 1.2: Gerstner's trochoid loops over its crest (a fold); every answer stays finite with a unit normal.
  const k = (2 * Math.PI * 0.1) ** 2 / G,
    sea = new SpectralSea({ waves: oneWave(1.2 / k), gravity: G, choppiness: 1 });
  for (let i = 0; i < 400; i++) {
    const s = sea.sample(0.37 * i, 0, 0);
    assert.ok(Number.isFinite(s.height) && s.velocity.every(Number.isFinite));
    assert.ok(Math.abs(Math.hypot(...s.normal) - 1) < 1e-12, `normal ${s.normal}`);
    assert.ok(Number.isFinite(sea.pressure(0.37 * i, -1, 0, 0)));
  }
});
