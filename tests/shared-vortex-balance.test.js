import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BURGERS_PEAK_RADIUS, BURGERS_PEAK_WIND, compactDeficit, compactPeakWind, compactTangential, expIntegral, hollandDeficit, hollandGradient, oneMinusDecay,
} from '../packages/shared/vortex-balance.js';

const rel = (a, b, tol, what = '') => assert.ok(Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b), 1e-300), `${what} ${a} vs ${b}`);

test('1 - exp(-x): the series below 1e-3 joins the closed form without a step, and 0 maps to 0', () => {
  assert.equal(oneMinusDecay(0), 0);
  for (const x of [1e-9, 1e-5, 9.99e-4]) rel(oneMinusDecay(x), -Math.expm1(-x), 1e-14, `x=${x}`);
  rel(oneMinusDecay(1e-3 * (1 - 1e-12)), oneMinusDecay(1e-3), 1e-12, 'at the switch');
  rel(oneMinusDecay(1), 1 - Math.exp(-1), 1e-15);
  assert.equal(oneMinusDecay(50), 1 - Math.exp(-50));
});

test('Holland pressure deficit: the full deficit at the eye, 1 - 1/e at the radius of maximum wind, none far away', () => {
  assert.equal(hollandDeficit(0, 30000, 1.5, 4000), 4000);
  assert.equal(hollandDeficit(-5, 30000, 1.5, 4000), 4000);
  rel(hollandDeficit(30000, 30000, 1.5, 4000), 4000 * (1 - Math.exp(-1)), 1e-12);
  rel(hollandDeficit(3e6, 30000, 1.5, 4000), 4000 * 0.01 ** 1.5, 1e-3, 'far out it falls as (R / r) ** B');
  let last = Infinity;
  for (const r of [1000, 10000, 30000, 100000, 300000]) { const d = hollandDeficit(r, 30000, 1.5, 4000); assert.ok(d < last); last = d; }
});

test('Holland gradient wind: zero at the eye, cyclostrophic without rotation, peaking at the radius of maximum wind, weaker with Coriolis', () => {
  const R = 30000, B = 1.5, dp = 4000, rho = 1.15;
  assert.equal(hollandGradient(0, R, B, dp, rho, 5e-5), 0);
  const cyclo = (r) => { const x = (R / r) ** B; return Math.sqrt((B * dp * x * Math.exp(-x)) / rho); };
  for (const r of [10000, 30000, 90000]) rel(hollandGradient(r, R, B, dp, rho, 0), cyclo(r), 1e-12, `r=${r}`);
  const peak = hollandGradient(R, R, B, dp, rho, 0);
  assert.ok(peak > hollandGradient(0.8 * R, R, B, dp, rho, 0) && peak > hollandGradient(1.25 * R, R, B, dp, rho, 0));
  assert.ok(hollandGradient(R, R, B, dp, rho, 5e-5) < peak, 'Coriolis takes some of the pressure force');
  assert.ok(hollandGradient(R, R, B, dp, rho, 5e-5) > 0);
  assert.equal(hollandGradient(1e-300, R, B, dp, rho, 0), 0, 'an overflowing scaled radius gives no wind rather than NaN');
});

test('the exponential integral E1 matches its tabulated values on both branches and at the edges', () => {
  // Abramowitz and Stegun Table 5.1.
  for (const [x, e1] of [[0.5, 0.5597735947761608], [1, 0.21938393439552029], [2, 0.04890051070806112], [10, 4.156968929685324e-6]]) rel(expIntegral(x), e1, 1e-9, `E1(${x})`);
  assert.equal(expIntegral(0), Infinity);
  assert.ok(Number.isNaN(expIntegral(-1)));
  assert.ok(Number.isNaN(expIntegral(NaN)));
  rel(expIntegral(1 + 1e-12), expIntegral(1 - 1e-12), 1e-9, 'the series and the fraction join at 1');
});

test('the peak wind of a compact vortex follows the cyclostrophic balance of its deficit', () => {
  assert.equal(compactPeakWind(4000, 1.15, 1, false), Math.sqrt(4000 / 1.15));
  rel(compactPeakWind(4000, 1.15, 1, true), BURGERS_PEAK_WIND * Math.sqrt(4000 / (1.15 * Math.LN2)), 1e-15);
  rel(compactPeakWind(4000, 1.15, 2, false), Math.sqrt(4000 / (1.15 * 0.75)), 1e-15);
  assert.ok(compactPeakWind(4000, 1.15, 2, false) > compactPeakWind(4000, 1.15, 0.5, false), 'a steeper tail leaves less of the deficit outside, so the core wind is higher');
});

test('the combined profile peaks at 1 (Rankine) or at the Burgers peak radius, and falls off either side', () => {
  assert.equal(compactTangential(0, 40, 1, false), 0);
  assert.equal(compactTangential(-1, 40, 1, true), 0);
  assert.equal(compactTangential(1, 40, 1, false), 40);
  assert.equal(compactTangential(0.5, 40, 1, false), 20);
  assert.equal(compactTangential(2, 40, 1, false), 20);
  rel(compactTangential(2, 40, 0.5, false), 40 * Math.sqrt(0.5), 1e-12);
  rel(compactTangential(1, 40, 1, true), 40, 2e-3, 'Burgers peak at the normalised radius 1');
  assert.ok(compactTangential(0.8, 40, 1, true) < compactTangential(1, 40, 1, true) && compactTangential(1.3, 40, 1, true) < compactTangential(1, 40, 1, true));
  assert.equal(BURGERS_PEAK_RADIUS, 1.1209064204856645);
});

test('the pressure deficit is the exact integral of the wind: -dp/dr equals rho v^2 / r, for Rankine and Burgers vortices', () => {
  const rho = 1.15, deficit = 5000;
  for (const [decay, burgers] of [[1, false], [0.6, false], [1, true]]) {
    const peak = compactPeakWind(deficit, rho, decay, burgers);
    for (const r of [0.3, 0.9, 1.4, 2.5, 6]) {
      const h = 1e-5 * r;
      const slope = -(compactDeficit(r + h, deficit, decay, burgers) - compactDeficit(r - h, deficit, decay, burgers)) / (2 * h);
      const v = compactTangential(r, peak, decay, burgers);
      rel(slope, (rho * v * v) / r, 2e-5, `decay ${decay} burgers ${burgers} r=${r}`);
    }
  }
});

test('the deficit is the full deficit at the eye, continuous at the Rankine joint and falls away far out', () => {
  for (const burgers of [false, true]) {
    assert.equal(compactDeficit(0, 5000, 1, burgers), 5000);
    assert.ok(compactDeficit(50, 5000, 1, burgers) < compactDeficit(5, 5000, 1, burgers));
  }
  rel(compactDeficit(1 - 1e-12, 5000, 0.7, false), compactDeficit(1 + 1e-12, 5000, 0.7, false), 1e-9);
  const edge = Math.sqrt(300) / BURGERS_PEAK_RADIUS;
  rel(compactDeficit(edge * (1 - 1e-9), 5000, 1, true), compactDeficit(edge * (1 + 1e-9), 5000, 1, true), 1e-6, 'the far-field branch joins');
});
