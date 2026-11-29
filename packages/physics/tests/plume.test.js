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

function top([, lb, S, , series], seconds = 120, turbulence = undefined) {
  const heat = energyBudget(chargeEnergy(lb * 0.45359237), 0).air;
  const radius = fireball(heat / TNT_JOULES_PER_KG).radius;
  const site = airAt(SITE[series]);
  const air = { seaLevelPressure: site.pressure, seaLevelTemperature: site.temperature, lapseRate: 0.0098 * (1 - S) };
  return thermalRise(heat, radius, seconds, [0, 0, 0], turbulence === undefined ? air : { ...air, turbulence }).top;
}

const spread = (rows, f) => Math.exp(Math.sqrt(rows.reduce((a, r) => a + Math.log(f(r) / r[3]) ** 2, 0) / rows.length));

test("Church's two-minute cloud tops: the thermal of FIRE-05's heat meets them as closely as his own fitted law", () => {
  // Church fitted H = 76 W^(1/4) (W in pounds) to 22 of these shots, leaving out P3 in its inversion, a geometric standard
  // deviation of 1.23. Margo's thermal, its entrainment Scorer's laboratory 0.25 and the shots' own stabilities, fits
  // nothing to them at two minutes: 1.21 on his 22, and 1.31 on all 23 against his law's 1.39.
  const church = (r) => 76 * r[1] ** 0.25;
  const his = SHOTS.filter((r) => r[0] !== 'P3');
  const margo22 = spread(his, top),
    church22 = spread(his, church);
  assert.ok(Math.abs(church22 - 1.233) < 0.002, `Church's own 1.23: ${church22}`);
  assert.ok(margo22 <= church22, `Margo ${margo22} against Church's ${church22}`);
  assert.ok(spread(SHOTS, top) < spread(SHOTS, church), 'and on all 23');
  // In the inversion (P3, S 7.07) the cloud stops lower than Church's yield-only law has it, nearer the measured 76 m (the
  // air's spreading, one dissipation rate for every shot, overspreads it there: a miss in docs/limits.md).
  const p3 = SHOTS.find((r) => r[0] === 'P3');
  assert.ok(Math.abs(Math.log(top(p3) / 76)) < Math.abs(Math.log(church(p3) / 76)));
});

// Cloud tops at 3 and 5 minutes (Table II) of the shots not in the June HE series the spreading's dissipation rate was
// calibrated on (1e-3 m^2/s^3, on shots 1 to 13): Roller Coaster's four and the April series.
const LATE = [
  ['Clean Slate 2', 2242, 1.28, [440, 412], 'June'],
  ['Clean Slate 3', 2242, 1.53, [520, null], 'June'],
  ['P5', 140, 0.49, [271, null], 'April'],
  ['P7', 1400, 1.9, [668, 832], 'April'],
  ['P8', 2800, 1.56, [645, 740], 'April'],
];

test("held out: past two minutes the spread puff keeps the tops climbing as Church's did, nearer than a thermal that stops", () => {
  const miss = (turbulence) => {
    const logs = [];
    for (const [name, lb, S, tops, series] of LATE)
      [180, 300].forEach((t, i) => {
        if (tops[i] !== null) logs.push(Math.log(top([name, lb, S, 0, series], t, turbulence) / tops[i]));
      });
    return Math.exp(Math.sqrt(logs.reduce((a, l) => a + l * l, 0) / logs.length));
  };
  // Church read his tops to 15 to 20 %; the held-out late tops' geometric miss, 1.34 spread against 1.39 stopped (their mean 4 % low against 12 %), is a
  // measured miss past that, recorded in docs/limits.md.
  assert.ok(miss(1e-3) < miss(0), `spread ${miss(1e-3)} against stopped ${miss(0)}`);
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
