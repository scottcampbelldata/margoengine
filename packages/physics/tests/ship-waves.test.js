// SEA-04 point 1a: the steady Rankine panel ship-wave solve. Closed forms (a sphere's exact potential flow, the
// scheme's own discrete dispersion and the Kelvin transverse wavelength 2 pi U^2 / g), the hull letting no water
// through, the Kajitani et al. (1983) Wigley wave profile held out (no parameter was set from it), the same bits
// twice, and every refusal coded.
import assert from 'node:assert/strict';
import test from 'node:test';
import { doubleBodyFlow, shipWavesError, steadyShipWaves } from '../dist/ship-waves.js';
import { model, pressureResistance, profile, stations } from './fixtures/kajitani-wigley-1983.js';

const g = 9.80665;
const wigley = (L) => {
  const B = 0.1 * L, T = 0.0624 * L;
  return { length: L, draft: T, B, T, halfBreadth: (x, d) => (B / 2) * (1 - ((2 * x) / L) ** 2) * (1 - (d / T) ** 2) };
};
const sphere = { length: 2, draft: (x) => Math.sqrt(Math.max(0, 1 - x * x)), halfBreadth: (x, d) => Math.sqrt(Math.max(0, 1 - x * x - d * d)) };

test('the double body of a floating hemisphere is the exact potential flow round a sphere, first order in the panel size', () => {
  // Phi = -U x (1 + a^3 / (2 r^3)) for the stream -U along x past a sphere of radius a = 1 (Lamb, Hydrodynamics, §92).
  const worst = (stations, levels) => {
    const flow = doubleBodyFlow(sphere, 1, { stations, levels });
    assert.ok(flow.hullResidual < 1e-12, `collocation residual ${flow.hullResidual}`);
    let e = 0;
    for (let a = 0.1; a < 3.1; a += 0.2)
      for (let b = -1.4; b < 1.4; b += 0.2) {
        const r = 1.1, x = r * Math.cos(a), y = r * Math.sin(a) * Math.sin(b), z = r * Math.sin(a) * Math.cos(b);
        const u = flow.velocity(x, y, z), f = 1 + 1 / (2 * r ** 3), q = (3 * x) / (2 * r ** 5);
        e = Math.max(e, Math.hypot(u[0] + f - q * x, u[1] - q * y, u[2] - q * z));
      }
    return e;
  };
  const coarse = worst(12, 4), fine = worst(24, 8);
  // Constant-strength flat panels are first order (Hess and Smith 1964): halving the panels' size halves the error.
  assert.ok(fine < 0.016, `fine ${fine}`);
  assert.ok(fine / coarse > 0.45 && fine / coarse < 0.7, `ratio ${fine / coarse}`);
});

test('the transverse waves behind a hull have the Kelvin wavelength 2 pi U^2 / g, within the scheme\'s dispersion', () => {
  const hull = wigley(1), Fn = 0.4, U = Fn * Math.sqrt(g * hull.length), lambda = (2 * Math.PI * U * U) / g, dx = lambda / 12;
  // The scheme's own discrete dispersion (Nakos and Sclavounos 1990): the streamwise difference D replaces ik, and
  // U^2 ik D(k) + g k = 0 gives D(k) = i g / U^2, a complex root k near g / U^2.
  const C = [[-1, 1 / 3], [0, 0.5], [1, -1], [2, 1 / 6]], k0 = g / U / U;
  const D = (kr, ki) => {
    let re = 0, im = 0;
    for (const [o, c] of C) {
      const m = Math.exp(-ki * o * dx);
      re -= (c * m * Math.cos(kr * o * dx)) / dx;
      im -= (c * m * Math.sin(kr * o * dx)) / dx;
    }
    return [re, im - k0];
  };
  let kr = k0, ki = 0;
  for (let it = 0; it < 40; it++) {
    const [fr, fi] = D(kr, ki), h = 1e-7 * k0, [a, b] = D(kr + h, ki), dr = (a - fr) / h, di = (b - fi) / h, den = dr * dr + di * di;
    kr -= (fr * dr + fi * di) / den;
    ki -= (fi * dr - fr * di) / den;
  }
  const discrete = (2 * Math.PI) / kr;
  assert.ok(Math.abs(discrete / lambda - 1) < 0.005, `discrete ${discrete / lambda}`);
  const waves = steadyShipWaves(hull, { speed: U, gravity: g, spacing: dx, stations: 12, levels: 4, downstream: 4, side: 1.5 });
  const xs = [];
  for (let x = -0.5 - 1.2; x > -0.5 - 3.6; x -= lambda / 100) xs.push([x, waves.elevation(x, 0)]);
  const zero = [];
  for (let k = 1; k < xs.length; k++)
    if (xs[k - 1][1] * xs[k][1] < 0) zero.push(xs[k - 1][0] - (xs[k - 1][1] * (xs[k][0] - xs[k - 1][0])) / (xs[k][1] - xs[k - 1][1]));
  const measured = (2 * (zero[0] - zero[zero.length - 1])) / (zero.length - 1);
  // bound: the discrete dispersion above plus the finite range's stationary-phase correction, of order (k0 x)^-2 at
  // the first crossing used (about 1.4 percent at k0 x = 8.4)
  assert.ok(Math.abs(measured / lambda - 1) < 0.03, `measured ${measured / lambda}`);
});

test('the hull lets no water through: zero normal flow at every panel and a few percent of U between them', () => {
  const hull = wigley(2.5), U = 0.267 * Math.sqrt(g * 2.5);
  const waves = steadyShipWaves(hull, { speed: U, gravity: g, spacing: 0.1, nearSpacing: 0.033, upstream: 0.2, downstream: 0.2, side: 0.25 });
  assert.ok(waves.hullResidual < 1e-10, `residual ${waves.hullResidual}`);
  // On the true parabolic surface, between the collocation points, the flow through is the flat panels' first-order
  // error; the volume-source tier lets 0.116 to 0.399 m/s through at these speeds (KB-SEA04-STEM1).
  const { B, T } = hull, L = 2.5;
  let sum = 0, count = 0;
  for (let i = 1; i < 40; i++)
    for (let j = 0; j < 8; j++) {
      const x = -L / 2 + (i * L) / 40, d = ((j + 0.5) * T) / 8;
      const b = hull.halfBreadth(x, d) + 1e-5, bx = (B / 2) * ((-8 * x) / L / L) * (1 - (d / T) ** 2), bd = (B / 2) * (1 - ((2 * x) / L) ** 2) * ((-2 * d) / T / T);
      const n = Math.hypot(bx, 1, bd), u = waves.velocity(x, -d, b);
      const un = (-bx * u[0] + u[2] + bd * u[1]) / n;
      sum += un * un;
      count++;
    }
  const rms = Math.sqrt(sum / count);
  assert.ok(rms < 0.03 * U, `rms ${rms} m/s`);
});

test('the Wigley wave profile and wave resistance against Kajitani et al. 1983 (held out): the misses of the linear tier, as Raven reports', () => {
  // University of Tokyo fixed model, L = 2.5 m (tests/fixtures/kajitani-wigley-1983.js); no setting came from it.
  const hull = wigley(model.length), bow = stations.slice(0, 9);
  const scored = [0.267, 0.316].map((Fn) => {
    const U = Fn * Math.sqrt(g * model.length), unit = (U * U) / g;
    const waves = steadyShipWaves(hull, { speed: U, gravity: g, spacing: 0.07, nearSpacing: 0.025, upstream: 0.25, downstream: 0.3, side: 0.3 });
    const pred = stations.map((s) => waves.waterline((-s * model.length) / 2) / unit);
    const rms = (n) => Math.sqrt(pred.slice(0, n).reduce((a, p, k) => a + (p - profile[Fn][k]) ** 2, 0) / n);
    return { Fn, pred, bowRms: rms(bow.length), fullRms: rms(stations.length), cw: waves.resistanceCoefficient, area: waves.wettedArea };
  });
  // The stem itself is near the measured (the double body's stagnation); the crest at 2x/L = -0.95 to -0.9 is
  // under half the measured, the linear free surface's known miss (Raven 1996, section 9.1). Held where it is.
  for (const { Fn, pred, bowRms, fullRms } of scored) {
    assert.ok(Math.abs(pred[0] - profile[Fn][0]) < 0.06, `stem ${pred[0]}`);
    assert.ok(pred[1] < 0.6 * profile[Fn][1], `crest ${pred[1]}`);
    assert.ok(bowRms > 0.08 && bowRms < 0.14, `bow rms ${bowRms}`);
    assert.ok(fullRms > 0.05 && fullRms < 0.12, `full rms ${fullRms}`);
  }
  // The pressure integrated over the paneled hull: the measured pressure resistance rises 2.16 times from Froude 0.267
  // to 0.316; the linear tier rises with it but lies 16 to 62 % above (the measured also holds a viscous part, which
  // would widen the gap): Dawson's linearization over-predicts the Wigley's wave resistance. Held where it is.
  const [a, b] = scored;
  assert.ok(b.cw > a.cw, `Cw ${a.cw} ${b.cw}`);
  for (const { Fn, cw } of scored) {
    const ratio = cw / pressureResistance[Fn];
    assert.ok(ratio > 1.1 && ratio < 1.7, `Cw ${cw} against ${pressureResistance[Fn]}`);
  }
  // The wetted area of the flat triangles against the Wigley's own, integrated here: the facets cut the curved
  // surface, first order in their size.
  const { beam: B, draft: T, length: L } = model;
  let S = 0;
  const nxq = 800, nzq = 200;
  for (let i = 0; i < nxq; i++)
    for (let j = 0; j < nzq; j++) {
      const x = -L / 2 + ((i + 0.5) * L) / nxq, d = ((j + 0.5) * T) / nzq;
      const bx = (B / 2) * ((-8 * x) / L / L) * (1 - (d / T) ** 2), bd = (B / 2) * (1 - ((2 * x) / L) ** 2) * ((-2 * d) / T / T);
      S += 2 * Math.sqrt(1 + bx * bx + bd * bd) * (L / nxq) * (T / nzq);
    }
  assert.ok(a.area < S && a.area > 0.99 * S, `area ${a.area} of ${S}`);
});

test('the same hull and speed give the same bits', () => {
  const hull = wigley(2), U = 0.3 * Math.sqrt(g * 2), opts = { speed: U, spacing: 0.15, upstream: 0.2, downstream: 0.2, side: 0.2, stations: 8, levels: 3 };
  const a = steadyShipWaves(hull, opts), b = steadyShipWaves(hull, opts);
  for (const x of [1.2, 0.9, 0, -1.1, -1.3]) {
    assert.equal(Object.is(a.elevation(x, 0.3), b.elevation(x, 0.3)), true);
    assert.equal(Object.is(a.waterline(x * 0.8), b.waterline(x * 0.8)), true);
  }
  assert.deepEqual(a.work, b.work);
});

test('every refusal is a coded MargoError naming its fix', () => {
  const hull = wigley(2), opts = { speed: 1.2, spacing: 0.15, upstream: 0.2, downstream: 0.2, side: 0.2, stations: 8, levels: 3 };
  const refused = (fn, text) =>
    assert.throws(fn, (e) => e.name === 'MargoError' && e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ship-waves'));
  refused(() => steadyShipWaves(hull, { ...opts, speed: 0 }), 'speed');
  refused(() => steadyShipWaves(hull, { ...opts, gravity: -1 }), 'gravity');
  refused(() => steadyShipWaves({ ...hull, length: -1 }, opts), 'length');
  refused(() => steadyShipWaves({ ...hull, draft: () => Number.NaN }, opts), 'draft');
  refused(() => steadyShipWaves({ ...hull, halfBreadth: () => -0.1 }, opts), 'halfBreadth');
  refused(() => steadyShipWaves({ ...hull, halfBreadth: () => 0.1 }, opts), 'transom');
  refused(() => steadyShipWaves(hull, { ...opts, stations: 3 }), 'stations');
  refused(() => steadyShipWaves(hull, { ...opts, levels: 2.5 }), 'levels');
  refused(() => steadyShipWaves(hull, { ...opts, baseFlow: 'potential' }), 'baseFlow');
  refused(() => steadyShipWaves(hull, { ...opts, side: 9 }), 'side');
  refused(() => steadyShipWaves(hull, { ...opts, spacing: 0.01 }), '4,096');
  refused(() => doubleBodyFlow(hull, Number.NaN), 'speed');
  assert.equal(shipWavesError('x').code, 'unsupported');
});
