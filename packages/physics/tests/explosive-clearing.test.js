// Clearing on a finite face (FIRE-04, ./src/explosive/clearing.ts): Hudson's acoustic relief from the free edges, derived
// here from the self-similar diffraction of a step at a rigid corner, held out on measured cleared impulses with nothing
// fitted: Tyas, Bennett, Warren, Rigby and Fay's finite target (Applied Mechanics and Materials 82, 2011: 710 mm wide by
// 675 mm high, on the ground, the charge on the normal through the centre of its base) under 250 g PE4 hemispheres (0.3 kg
// TNT, Rigby's thesis, University of Sheffield, 2014) at 4, 6, 8 and 10 m, gauge 1 at the face's centre (355 mm from each
// side, 337.5 mm from the top) and gauge 2 168.75 mm above it; the peak reflected impulse there (Rigby 2014, Table 3.4)
// and on a wall too large to clear (Table 3.3).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blastAt,
  chargeEnergy,
  edgeRelief,
  energyBudget,
  freeAirEquivalent,
  meanEdgeRelief,
  overpressureAt,
  reflectedSoundSpeed,
} from '../dist/explosive.js';

const ambient = 101325,
  c0 = Math.sqrt(1.4 * 287.05 * 288.15);

test('the relief from one free edge: nothing as its wave arrives, falling to two thirds of the incident step late', () => {
  assert.equal(edgeRelief(1), 0);
  assert.equal(edgeRelief(2), 0);
  assert.ok(Math.abs(edgeRelief(1e-9) + 2 / 3) < 1e-6);
  let last = 0;
  for (let rho = 0.999; rho > 0.001; rho *= 0.9) {
    const r = edgeRelief(rho);
    assert.ok(r <= last + 1e-12 && r >= -2 / 3, `${rho}: ${r}`);
    last = r;
  }
  // The face's mean over its distances from the edge: nothing at first, the same -2/3 late.
  assert.equal(meanEdgeRelief(0, 1, c0), 0);
  assert.ok(Math.abs(meanEdgeRelief(1e3, 1, c0) + 2 / 3) < 1e-3);
});

const MEASURED = { G1: [56.5, 32.6, 22.8, 17.4], G2: [50.8, 29.3, 20.9, 16.2] };
const UNCLEARED = [68.8, 44.8, 32.6, 24.9];
const EDGES = { G1: [0.355, 0.355, 0.3375], G2: [0.355, 0.355, 0.16875] };
const STANDOFF = [4, 6, 8, 10];

/** The peak of the impulse so far, kPa ms, of a pressure history `p(t)` (t after arrival) over `span` s. */
function peakImpulse(p, span, steps = 2000) {
  const dt = span / steps;
  let j = 0,
    peak = 0;
  for (let k = 0; k < steps; k++) {
    j += p((k + 0.5) * dt) * dt;
    peak = Math.max(peak, j);
  }
  return peak;
}

test("Hudson's relief held out on Tyas et al.'s finite target: nearer the measured cleared impulse than UFC's clearing at every gauge", (t) => {
  const energy = freeAirEquivalent(energyBudget(chargeEnergy(0.3), 0)),
    rows = [];
  for (const [k, R] of STANDOFF.entries()) {
    const point = blastAt(energy, R, {}, true),
      incident = (x) => (x < 0 ? 0 : overpressureAt(point, x)),
      reflected = (x) => (x < 0 ? 0 : overpressureAt(point, x, true)),
      span = 3 * point.duration + 0.01,
      uncleared = peakImpulse(reflected, span);
    for (const g of ['G1', 'G2']) {
      // The relief at the gauge: each edge's step relief at its distance, added and held at -1, summed over the incident
      // history's steps (Duhamel).
      const step = (x) =>
        x > 0
          ? Math.max(
              -1,
              EDGES[g].reduce((s, d) => s + edgeRelief(d / (c0 * x)), 0),
            )
          : 0;
      const relief = (x) => {
        let r = incident(0) * step(x);
        const n = 400,
          h = x / n;
        for (let i = 0; i < n; i++) {
          const tau = (i + 0.5) * h;
          r += (incident(tau + h / 2) - incident(tau - h / 2)) * step(x - tau);
        }
        return r;
      };
      const hudson = peakImpulse((x) => reflected(x) + relief(x), span, 600);
      // UFC 3-340-02's clearing of the same face: linear from the reflected pressure to the stagnation pressure over
      // 4 S / ((1 + S / G) Cr), S = min(H, W / 2), G = max(H, W / 2), then the stagnation pressure.
      const S = Math.min(0.675, 0.355),
        G = Math.max(0.675, 0.355),
        tc = (4 * S) / ((1 + S / G) * reflectedSoundSpeed(point.overpressure, ambient, c0)),
        ufc = peakImpulse((x) => {
          if (x > point.duration) return reflected(x);
          const s = x / point.duration,
            f = (1 - s) * Math.exp(-point.decay * s),
            stag = point.overpressure * f + point.dynamic * f * f,
            r = reflected(x);
          return stag >= r ? r : stag + (r - stag) * Math.max(0, 1 - x / tc);
        }, span);
      rows.push({ R, g, m: MEASURED[g][k], open: UNCLEARED[k], uncleared, hudson, ufc });
    }
  }
  const table = rows
    .map(
      (r) =>
        `${r.R} m ${r.g}: Hudson ${r.hudson.toFixed(1)}, UFC ${r.ufc.toFixed(1)}, measured ${r.m} (uncleared ${r.uncleared.toFixed(1)} against ${r.open})`,
    )
    .join('; ');
  t.diagnostic(table);
  for (const r of rows) {
    // Nearer than UFC's clearing at every gauge (UFC over by 18 to 39 percent).
    assert.ok(Math.abs(Math.log(r.hudson / r.m)) < Math.abs(Math.log(r.ufc / r.m)), `${r.R} m ${r.g}: ${table}`);
    // Within 12 percent: about the reflected law's own error on the uncleared wall (Table 3.3, reported above).
    assert.ok(Math.abs(r.hudson / r.m - 1) < 0.12, `${r.R} m ${r.g}: ${table}`);
  }
});
