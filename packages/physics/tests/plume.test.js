// The thermal an explosion's heat lifts (FIRE-03, thermal.ts), against Church's cloud tops of Nevada TNT shots (Sandia
// SC-RR-68-903, 1969, Tables I and II and Figures 1 and 2). Nothing in the model is fitted to them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chargeEnergy, energyBudget, fireball, TNT_JOULES_PER_KG } from '../dist/explosive.js';
import { airAt, thermalRise, thermalStart } from '../dist/plume.js';

// [shot, TNT (lb), stability S = 1 - lapse / dry lapse (Table I), 2-minute cloud top (m, Table II), series]
const SHOTS = [
  ['1', 140, -0.49, 397, 'June'],
  ['2', 140, -0.4, 220, 'June'],
  ['3', 140, -0.47, 339, 'June'],
  ['4', 1600, 0.86, 498, 'June'],
  ['5', 140, 1.55, 257, 'June'],
  ['6', 560, 1.03, 377, 'June'],
  ['7', 140, 1.36, 271, 'June'],
  ['8', 1600, 1.36, 450, 'June'],
  ['9', 140, 2.49, 193, 'June'],
  ['10', 420, 1.96, 286, 'June'],
  ['11', 140, 1.73, 283, 'June'],
  ['12', 140, 0.26, 392, 'June'],
  ['13', 560, 0.27, 382, 'June'],
  ['Double Tracks', 118, 1.07, 210, 'June'],
  ['Clean Slate 1', 1062, 0.97, 558, 'June'],
  ['Clean Slate 2', 2242, 1.28, 415, 'June'],
  ['Clean Slate 3', 2242, 1.53, 494, 'June'],
  ['P3', 140, 7.07, 76, 'April'],
  ['P4', 140, 1.59, 180, 'April'],
  ['P5', 140, 0.49, 207, 'April'],
  ['P6', 140, -0.29, 280, 'April'],
  ['P7', 1400, 1.9, 565, 'April'],
  ['P8', 2800, 1.56, 536, 'April'],
];
// Ground zero 1,636 m above sea level for the June series, 1,494 m for April (Figures 1 and 2); the air there is the
// standard atmosphere's, the lapse rate Church's stability with his dry lapse of 9.8 K/km.
const SITE = { June: 1636, April: 1494 };

function top([, lb, S, , series]) {
  const heat = energyBudget(chargeEnergy(lb * 0.45359237), 0).air;
  const radius = fireball(heat / TNT_JOULES_PER_KG).radius;
  const site = airAt(SITE[series]);
  const air = { seaLevelPressure: site.pressure, seaLevelTemperature: site.temperature, lapseRate: 0.0098 * (1 - S) };
  return thermalRise(heat, radius, 120, [0, 0, 0], air).top;
}

const spread = (rows, f) => Math.exp(Math.sqrt(rows.reduce((a, r) => a + Math.log(f(r) / r[3]) ** 2, 0) / rows.length));

test("Church's two-minute cloud tops: the thermal of FIRE-05's heat meets them as closely as his own fitted law", () => {
  // Church fitted H = 76 W^(1/4) (W in pounds) to 22 of these shots, leaving out P3 in its inversion, a geometric standard
  // deviation of 1.23. Margo's thermal, its entrainment Scorer's laboratory 0.25 and the shots' own stabilities, fits
  // nothing to them: 1.22 on his 22, and 1.28 on all 23 against his law's 1.39.
  const church = (r) => 76 * r[1] ** 0.25;
  const his = SHOTS.filter((r) => r[0] !== 'P3');
  const margo22 = spread(his, top),
    church22 = spread(his, church);
  assert.ok(Math.abs(church22 - 1.233) < 0.002, `Church's own 1.23: ${church22}`);
  assert.ok(margo22 <= church22, `Margo ${margo22} against Church's ${church22}`);
  assert.ok(spread(SHOTS, top) < spread(SHOTS, church), 'and on all 23');
  // In the inversion (P3, S 7.07) the cloud stops low, as measured; Church's yield-only law cannot.
  const p3 = SHOTS.find((r) => r[0] === 'P3');
  assert.ok(top(p3) < 0.6 * church(p3));
});

test('a thermal rises, grows and cools, and stops in stable air below where it would in neutral air', () => {
  const heat = 1e10;
  const radius = fireball(heat / TNT_JOULES_PER_KG).radius;
  const early = thermalRise(heat, radius, 10),
    late = thermalRise(heat, radius, 60);
  assert.ok(late.top > early.top && late.radius > early.radius && late.temperature < early.temperature);
  assert.ok(early.temperature > 288.15);
  const stable = thermalRise(heat, radius, 300, [0, 0, 0], { lapseRate: -0.01 }),
    neutral = thermalRise(heat, radius, 300, [0, 0, 0], { lapseRate: 0.0097 });
  assert.ok(stable.top < neutral.top);
  // A wind carries it downwind.
  const drift = thermalRise(heat, radius, 60, [0, 0, 0], { wind: [5, 0, 0] });
  assert.ok(drift.centre[0] > 0 && Math.abs(drift.centre[2]) < 1e-9);
});

test('a plume refuses what it cannot use, with the fix', () => {
  const coded = (e) => e?.code === 'unsupported' && e.message.includes('errors#plumes');
  assert.throws(() => thermalStart(0, 1, [0, 0, 0]), coded);
  assert.throws(() => thermalRise(1e9, 5, -1), coded);
  assert.throws(() => thermalRise(1e9, 5, 10, [0, 0, 0], { lapseRate: 1 }), coded);
});
