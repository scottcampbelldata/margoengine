// BREAK-04: a projectile's flight. Closed forms (no drag, drag alone, a steady wind, the turning Earth), the Ordnance
// Manual's table of fire for the light 12-pounder (a held-out measurement: the sphere's drag curve was fitted to
// ballistic-range firings, not to it; the flight falls short of it, docs/known-bugs.md KB-BREAK04-ROUNDSHOT), the
// documented range without a NaN or a gain of energy, and the refusals.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EARTH_ROTATION,
  FLIGHT_WORDS,
  SPHERE_DRAG,
  dragCoefficient,
  dragLaw,
  flightModel,
  fly,
  stepFlight,
} from '../dist/ballistics.js';

const g = 9.80665;
const rad = Math.PI / 180;
const launch = (speed, elevation) => [speed * Math.cos(elevation), speed * Math.sin(elevation), 0];
// A shot so dense the air does nothing to it: 1e12 kg behind a 1 mm face.
const HEAVY = { mass: 1e12, diameter: 1e-3 };

test("the sphere law is Carter et al.'s curve: 0.424 at rest, its peak past Mach 1, 0.92 far supersonic", () => {
  assert.equal(dragCoefficient(SPHERE_DRAG, 0), 0.424);
  assert.ok(Math.abs(dragCoefficient(SPHERE_DRAG, 0.5) - (0.45 * 0.25 + 0.424)) < 1e-12);
  // Between table rows the reading is linear: within the curve's own bend over 1/32 Mach (under 1e-3).
  assert.ok(Math.abs(dragCoefficient(SPHERE_DRAG, 0.51) - (0.45 * 0.51 * 0.51 + 0.424)) < 1e-3);
  const peak = Math.max(...SPHERE_DRAG.cd);
  assert.ok(peak > 0.95 && peak < 1.05, `peak ${peak}`);
  assert.ok(Math.abs(dragCoefficient(SPHERE_DRAG, 20) - 0.92) < 1e-3);
  assert.equal(dragCoefficient(SPHERE_DRAG, -1), 0.424);
});

test('with no drag to speak of the range is v^2 sin(2a) / g and the time 2 v sin(a) / g', () => {
  const f = flightModel(HEAVY);
  for (const [v, a] of [
    [100, 10 * rad],
    [300, 45 * rad],
    [800, 70 * rad],
  ]) {
    const t = fly(f, [0, 0, 0], launch(v, a));
    assert.ok(t.landed);
    // Runge-Kutta is exact for a parabola; what is left is the heavy shot's own drag, under 1e-9 of the range.
    assert.ok(Math.abs(t.range / ((v * v * Math.sin(2 * a)) / g) - 1) < 1e-9, `range ${t.range}`);
    assert.ok(Math.abs(t.time / ((2 * v * Math.sin(a)) / g) - 1) < 1e-9, `time ${t.time}`);
    assert.ok(Math.abs(t.apex / ((v * Math.sin(a)) ** 2 / (2 * g)) - 1) < 1e-4, `apex ${t.apex}`);
    assert.ok(Math.abs(t.position[1]) < 1e-9 && t.drift === 0);
  }
});

test('drag alone slows a shot as v0 / (1 + k v0 t) and carries it ln(1 + k v0 t) / k', () => {
  const shot = { mass: 5, diameter: 0.1, drag: dragLaw('flat', [0], [0.5]) };
  const f = flightModel(shot, { gravity: [0, 0, 0] });
  const k = (1.225 * 0.5 * Math.PI * 0.01) / (8 * 5);
  const s = new Float64Array(FLIGHT_WORDS);
  s[3] = 500;
  for (let n = 0; n < 2400; n++) stepFlight(f, s, 1 / 240);
  const kvt = k * 500 * 10;
  // Fourth order at 1/240 s: the step error is far below 1e-9 of the answer; the air's density is 1.225 to 4e-5.
  assert.ok(Math.abs(s[3] / (500 / (1 + kvt)) - 1) < 1e-4, `speed ${s[3]}`);
  assert.ok(Math.abs(s[0] / (Math.log(1 + kvt) / k) - 1) < 1e-4, `distance ${s[0]}`);
  assert.ok(Math.abs(s[6] - 10) < 1e-9);
});

test('a steady wind is the still-air flight seen from the moving air', () => {
  const shot = { mass: 5.58, diameter: 0.1148 };
  const wind = [7, 0, -4];
  const windy = flightModel(shot, { wind });
  const still = flightModel(shot);
  const a = new Float64Array(FLIGHT_WORDS),
    b = new Float64Array(FLIGHT_WORDS);
  a.set([0, 2, 0, 300, 60, 5]);
  b.set([0, 2, 0, 300 - wind[0], 60, 5 - wind[2]]);
  for (let n = 0; n < 960; n++) {
    stepFlight(windy, a, 1 / 240);
    stepFlight(still, b, 1 / 240);
  }
  const t = a[6];
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(a[i] - (b[i] + wind[i] * t)) < 1e-9, `position ${i}`);
    assert.ok(Math.abs(a[3 + i] - (b[3 + i] + wind[i])) < 1e-10, `velocity ${i}`);
  }
  // And a wind function gives what the same steady vector gives, to the bit.
  const called = flightModel(shot, { wind: (x, y, z, time, out) => out.set(wind) });
  const c = new Float64Array(FLIGHT_WORDS);
  c.set([0, 2, 0, 300, 60, 5]);
  for (let n = 0; n < 960; n++) stepFlight(called, c, 1 / 240);
  assert.deepEqual([...c], [...a]);
  // A crosswind from the left carries the shot to the right.
  assert.ok(fly(flightModel(shot, { wind: [0, 0, 10] }), [0, 1, 0], launch(400, 2 * rad)).drift > 0.5);
});

test('the turning Earth: a dropped shot falls east by omega g t^3 cos(latitude) / 3, a polar shot bears right', () => {
  const latitude = 40 * rad;
  const f = flightModel(HEAVY, { earth: { latitude } });
  const s = new Float64Array(FLIGHT_WORDS);
  for (let n = 0; n < 2400; n++) stepFlight(f, s, 1 / 240);
  const east = (EARTH_ROTATION * g * 1000 * Math.cos(latitude)) / 3;
  // First order in omega t: the next term is (omega t)^2 of it, 5e-7.
  assert.ok(Math.abs(s[0] / east - 1) < 1e-5, `east ${s[0]} for ${east}`);
  // At the pole a level shot in no gravity turns right at omega: off its line by omega v t^2.
  const pole = flightModel(HEAVY, { earth: { latitude: Math.PI / 2 }, gravity: [0, 0, 0] });
  const p = new Float64Array(FLIGHT_WORDS);
  p[5] = -800; // north
  for (let n = 0; n < 480; n++) stepFlight(pole, p, 1 / 240);
  assert.ok(Math.abs(p[0] / (EARTH_ROTATION * 800 * 4) - 1) < 1e-3, `right ${p[0]}`);
  // South of the equator it bears left.
  const south = fly(flightModel(HEAVY, { earth: { latitude: -60 * rad } }), [0, 0, 0], [0, 300, -800]);
  assert.ok(south.drift < -1, `drift ${south.drift}`);
});

// The light 12-pounder gun, Model 1857, firing solid shot with 2.5 lb of powder: range against elevation (the US
// Ordnance Manual's table of fire, as the US National Park Service reproduces it:
// https://www.nps.gov/vick/learn/education/mathematics-range-chart.htm). The shot is taken as 12.3 lb and 4.52 in.
// across, leaving at 1,440 ft/s from an axis 1.1 m above the ground: the usually quoted figures for the piece, which
// the table itself does not give. The 0 degree row (323 yd) is left out: its fall of shot needs the height and lay
// of the piece, which the table does not give either.
const NAPOLEON = { mass: 12.3 * 0.45359237, diameter: 4.52 * 0.0254 };
const TABLE_OF_FIRE = [
  [1, 620],
  [2, 875],
  [3, 1200],
  [4, 1325],
  [5, 1680],
];

test("the light 12-pounder's table of fire: every row within 15 percent, short (open, KB-BREAK04-ROUNDSHOT)", () => {
  const f = flightModel(NAPOLEON);
  const yd = 0.9144;
  // The table's own scatter: its rows about the least-squares line through them, 56 yd.
  const n = TABLE_OF_FIRE.length;
  const mx = TABLE_OF_FIRE.reduce((a, r) => a + r[0], 0) / n,
    my = TABLE_OF_FIRE.reduce((a, r) => a + r[1], 0) / n;
  const slope =
    TABLE_OF_FIRE.reduce((a, r) => a + (r[0] - mx) * (r[1] - my), 0) /
    TABLE_OF_FIRE.reduce((a, r) => a + (r[0] - mx) ** 2, 0);
  const scatter = Math.sqrt(TABLE_OF_FIRE.reduce((a, r) => a + (r[1] - my - slope * (r[0] - mx)) ** 2, 0) / (n - 2));
  assert.ok(Math.abs(scatter - 56) < 1, `scatter ${scatter}`);
  let sum = 0;
  const rows = [];
  for (const [degrees, yards] of TABLE_OF_FIRE) {
    const t = fly(f, [0, 1.1, 0], launch(1440 * 0.3048, degrees * rad));
    const got = t.range / yd;
    rows.push(`${degrees} deg: ${got.toFixed(0)} yd for ${yards}`);
    sum += (got - yards) ** 2;
    // Where the flight stands today, not the bar: each row is short of the table, by under 15 percent.
    assert.ok(got < yards && got > 0.85 * yards, rows.at(-1));
  }
  // The bar is the table's scatter, and the flight does not meet it yet: its root-mean-square miss is 122 yd, a
  // little over twice the scatter. This sphere law is from small spheres; a 12-pounder's shot flies at ten times
  // their Reynolds number, past the drag crisis, where a sphere's subsonic drag is lower (Miller and Bailey 1979).
  // When the round shot's own law lands this becomes `rms < 2 * scatter`.
  const rms = Math.sqrt(sum / n);
  assert.ok(
    rms > 2 * scatter && rms < 2.3 * scatter,
    `rms ${rms.toFixed(0)} yd, scatter ${scatter.toFixed(0)} yd: ${rows.join('; ')}`,
  );
});

test('the same flight twice gives the same bits, and a slope is landed on', () => {
  const f = flightModel(NAPOLEON, { wind: [3, 0, 2], earth: { latitude: 0.9 } });
  const a = fly(f, [0, 1.1, 0], launch(439, 0.05));
  const b = fly(f, [0, 1.1, 0], launch(439, 0.05));
  assert.deepEqual(a, b);
  const slope = (x) => 0.02 * x;
  const t = fly(f, [0, 1.1, 0], launch(439, 0.05), { ground: slope });
  assert.ok(t.landed && Math.abs(t.position[1] - slope(t.position[0])) < 1e-9);
  assert.ok(t.range < a.range);
  assert.equal(fly(f, [0, 1.1, 0], launch(439, 0.05), { maxTime: 0.5 }).landed, false);
});

test('across the documented range nothing is NaN and still air never adds energy', () => {
  let flights = 0;
  for (const mass of [0.01, 0.05, 5, 1e3])
    for (const diameter of [2e-3, 0.03, 0.4])
      for (const speed of [1, 250, 340, 900, 3000])
        for (const elevation of [-89, -5, 0, 30, 89])
          for (const altitude of [-2000, 0, 30000]) {
            // The lightest shot the entry takes for its size is 1 kg per m^2 of form factor times diameter squared.
            const formFactor = diameter > 0.1 ? 0.1 : 10;
            if (mass / (formFactor * diameter * diameter) < 1) continue;
            const f = flightModel({ mass, diameter, formFactor }, { altitude });
            const s = new Float64Array(FLIGHT_WORDS);
            s.set([0, 100, 0, ...launch(speed, elevation * rad)]);
            let energy = 0.5 * speed * speed + g * 100;
            for (let n = 0; n < 200; n++) {
              stepFlight(f, s, 1 / 240);
              const e = 0.5 * (s[3] * s[3] + s[4] * s[4] + s[5] * s[5]) + g * s[1];
              assert.ok(Number.isFinite(e), `NaN at mass ${mass} d ${diameter} v ${speed}`);
              assert.ok(e <= energy * (1 + 1e-12), `energy rose at mass ${mass} d ${diameter} v ${speed} step ${n}`);
              energy = e;
            }
            flights++;
          }
  assert.equal(flights, 825);
});

test('what it cannot use is refused with a coded error that names the fix', () => {
  const refused = (run, text) =>
    assert.throws(
      run,
      (e) => e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ballistics'),
    );
  refused(() => flightModel({ mass: 0, diameter: 0.1 }), 'kilograms above 0');
  refused(() => flightModel({ mass: 1, diameter: Number.NaN }), 'metres above 0');
  refused(() => flightModel({ mass: 1, diameter: 0.1, formFactor: 20 }), '0.1 to 10');
  refused(() => flightModel({ mass: 1e-3, diameter: 0.4 }), 'heavier or smaller');
  refused(() => flightModel(NAPOLEON, { altitude: 1e6 }), '-2,000 to 80,000');
  refused(() => flightModel(NAPOLEON, { seaLevelTemperature: 0 }), '200 to 350');
  refused(() => flightModel(NAPOLEON, { gravity: [0, Number.NaN, 0] }), 'm/s^2');
  refused(() => flightModel(NAPOLEON, { wind: [1, 2] }), 'm/s');
  refused(() => flightModel(NAPOLEON, { earth: { latitude: 2 } }), 'radians');
  refused(() => flightModel(NAPOLEON, { earth: { latitude: 0, north: [1, 1] } }), 'length 1');
  refused(() => dragLaw('bad', [0, 1, 1], [0.5, 0.5, 0.5]), 'out of order');
  refused(() => dragLaw('bad', [0.1], [0.5]), 'start at 0');
  refused(() => dragLaw('bad', [0], [0]), 'above 0');
  refused(() => dragLaw('bad', [0, 1], [0.5]), 'one coefficient per Mach number');
  const f = flightModel(NAPOLEON);
  refused(() => fly(f, [0, -1, 0], [100, 0, 0]), 'on or above');
  refused(() => fly(f, [0, 1, 0], [100, 0, 0], { dt: 1 }), '1e-5 to 0.1');
  refused(() => fly(f, [0, 1, 0], [100, 0, 0], { maxTime: 0 }), 'up to 600');
  refused(() => fly(f, [0, 1], [100, 0, 0]), '[x, y, z]');
  const gale = flightModel(NAPOLEON, { wind: (x, y, z, t, out) => out.fill(Number.NaN) });
  assert.throws(
    () => fly(gale, [0, 1, 0], [100, 0, 0]),
    (e) => e.code === 'state' && e.message.includes('finite'),
  );
});
