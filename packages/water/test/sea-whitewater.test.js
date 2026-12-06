// SEA-13 film scope (KB-SEA13-CRESTBAND1): the breaking-crest whitewater of a Water given `sea` is a function of the wave
// clock alone. Its float64 twin, seaFoamState, must give the foam's age as the time since the crest's breaking read last
// passed the point, decay it at Callaghan et al.'s measured rate, and carry it on the waves' Stokes drift.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SEA_FOAM_DECAY, seaFoamState } from '../dist/index.js';

const G = 9.81;
// Rows (kx, kz, amplitude, phase at t) of deep-water linear waves, as a WaterSea's waveComponents writes them.
const rowsAt = (waves, t) => {
  const out = new Float64Array(waves.length * 4);
  waves.forEach(({ k, angle, a, phase }, n) => {
    out.set([k * Math.cos(angle), k * Math.sin(angle), a, phase - Math.sqrt(G * k) * t], n * 4);
  });
  return out;
};

test('the foam age of a single wave is exactly the time since its breaking read passed', () => {
  const k = (2 * Math.PI) / 150,
    waves = [{ k, angle: Math.PI, a: 0.11 / k, phase: 1.3 }],
    omega = Math.sqrt(G * k);
  for (let i = 0; i < 200; i++) {
    const t = 3 + i * 0.731,
      x = -60 + i * 0.83,
      z = 17 - i * 0.29;
    const s = seaFoamState(rowsAt(waves, t), 1, x, z);
    // theta - 0.4 = k.x + phase - omega t' - 0.4 falls through a multiple of 2 pi at the read's passage.
    const theta = -k * x + 1.3 - 0.4 - omega * t,
      since = (((-theta % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / omega;
    assert.ok(
      Math.abs(s.since - since) < 1e-9 || Math.abs(Math.abs(s.since - since) - s.period) < 1e-9,
      `t ${t}: ${s.since} vs ${since}`,
    );
    assert.ok(Math.abs(s.period - (2 * Math.PI) / omega) < 1e-12);
    // Summed again at that instant the crest stood at its top: the breaking test then reads the wave's full slope.
    assert.ok(Math.abs(s.crestThen - 0.11) < 1e-9, `crest then ${s.crestThen}`);
  }
});

test('residual foam e-folds at the measured decay time of oceanic whitecap foam', () => {
  // Callaghan, Deane, Stokes and Ward 2012 (JGR Oceans 117, C09015): effective decay times 1.4 to 4.8 s over 552 breakers.
  assert.ok(SEA_FOAM_DECAY >= 1.4 && SEA_FOAM_DECAY <= 4.8);
  const k = (2 * Math.PI) / 120,
    waves = [{ k, angle: 0, a: 0.1 / k, phase: 0 }];
  const series = [];
  for (let t = 0; t < 30; t += 0.05) series.push(seaFoamState(rowsAt(waves, t), 1, 0, 0));
  let fits = 0;
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1],
      b = series[i];
    if (!(b.since > a.since) || a.residual >= 1) continue; // across a crest the age restarts; full cover is clamped
    const tau = (b.since - a.since) / Math.log(a.residual / b.residual);
    assert.ok(Math.abs(tau - SEA_FOAM_DECAY) < 1e-9, `decay ${tau} s`);
    fits++;
  }
  assert.ok(fits > 400);
});

test('on a narrow-band sea the age stays within the bound its bandwidth allows', () => {
  // Five components within +-8% of the peak frequency drift apart in phase by at most 2 pi 0.08 a period, so the age
  // read from the crest sum's argument may differ from the true time since the crest sum last peaked by 0.08 T.
  const kp = (2 * Math.PI) / 140,
    waves = [-0.08, -0.04, 0, 0.04, 0.08].map((f, n) => {
      const k = kp * (1 + f) ** 2;
      return { k, angle: Math.PI + (n - 2) * 0.05, a: (0.03 * (1 - Math.abs(f) * 4)) / k, phase: n * 2.399 };
    });
  let worst = 0,
    tried = 0;
  const peak = waves.reduce((sum, w) => sum + w.a * w.k, 0);
  for (let i = 0; i < 60; i++) {
    const t = 20 + i * 1.37,
      x = i * 3.1 - 90;
    const s = seaFoamState(rowsAt(waves, t), waves.length, x, 0);
    // Only where a crest can break: near a node of the groups the envelope vanishes and its phase is undefined.
    if (s.envelope < 0.5 * peak) continue;
    // Brute force: step back until the crest sum (its real part) passes a local maximum.
    const crest = (tt) => seaFoamState(rowsAt(waves, tt), waves.length, x, 0).crest;
    let back = 0;
    const dt = 0.002;
    while (back < 2 * s.period && !(crest(t - back) > crest(t - back - dt) && crest(t - back) >= crest(t - back + dt)))
      back += dt;
    const miss = Math.min(Math.abs(back - s.since), s.period - Math.abs(back - s.since));
    worst = Math.max(worst, miss / s.period);
    tried++;
  }
  assert.ok(tried > 20, `${tried} points near the crests' envelope`);
  console.log(`narrow-band sea: worst age error ${(worst * 100).toFixed(2)}% of a period`);
  assert.ok(worst < 0.08, `age error ${worst} of a period`);
});

test('the foam rides the surface Stokes drift omega a^2 k', () => {
  const k = (2 * Math.PI) / 90,
    a = 0.09 / k,
    s = seaFoamState(rowsAt([{ k, angle: Math.PI / 3, a, phase: 0 }], 0), 1, 0, 0),
    u = Math.sqrt(G * k) * a * a * k;
  assert.ok(Math.abs(s.drift[0] - u * Math.cos(Math.PI / 3)) < 1e-12);
  assert.ok(Math.abs(s.drift[1] - u * Math.sin(Math.PI / 3)) < 1e-12);
});
