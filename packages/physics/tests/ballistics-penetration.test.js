// BREAK-05: how deep a round shot goes into wood, earth and masonry, by the Metz law (Didion 1860). Didion's own
// printed constants and calculated depths (the law is his), the Metz firings into Saint-Julien clay and their
// shot-to-shot scatter, Roberts' 24-pounder figures (held out: another book, another gun, a flight by BREAK-04's
// round shot law to the target), the closed forms against a stepped integration, and the refusals.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BRICK,
  CLAY,
  ELM,
  FIR,
  GRAVELLY_EARTH,
  LIMESTONE,
  MADE_EARTH,
  MASONRY,
  MIDDLING_MASONRY,
  OAK,
  POPLAR,
  POTTERS_CLAY,
  ROUND_SHOT,
  SETTLED_EARTH,
  flightModel,
  medium,
  penetration,
  residualSpeed,
  stepFlight,
} from '../dist/ballistics.js';

// Didion's tables (arts. 180 to 182): K and u of E = K 2R log10(1 + (V / u)^2) for a cast-iron ball of 7,032 kg/m^3.
const PRINTED = [
  [OAK, 13.1, 224],
  [ELM, 17.0, 224],
  [FIR, 23.5, 224],
  [POPLAR, 26.2, 224],
  [MASONRY, 6.63, 258],
  [MIDDLING_MASONRY, 8.3, 258],
  [BRICK, 11.6, 258],
  [LIMESTONE, 3.05, 258],
  [GRAVELLY_EARTH, 14.85, 169],
  [SETTLED_EARTH, 13.05, 129],
  [MADE_EARTH, 19.9, 129],
  [CLAY, 19.9, 112],
  [POTTERS_CLAY, 25.8, 112],
];

test("each medium's constants give the K and u Didion prints beside them", () => {
  for (const [m, K, u] of PRINTED) {
    // u is printed to three figures: half a unit in the last.
    assert.ok(Math.abs(Math.sqrt(m.strength / m.inertia) - u) < 0.6, `${m.name}: u`);
    // K = 7032 ln 10 / (3 beta): Didion's K column runs up to 1.3% under its own alpha column (elm: 17.0 for 17.19).
    const k = (7032 * Math.LN10) / (3 * m.inertia);
    assert.ok(Math.abs(k / K - 1) < 0.015, `${m.name}: K ${k.toFixed(2)} for ${K}`);
  }
  // The Ordnance Manual's multiples of oak for the other woods: elm 1.3, white pine and birch 1.8, poplar 2.
  const d = (m) => penetration(m, { mass: 12.01, diameter: 0.1485 }, 400).depth;
  for (const [m, times] of [
    [ELM, 1.3],
    [FIR, 1.8],
    [POPLAR, 2],
  ])
    assert.ok(Math.abs(d(m) / d(OAK) / times - 1) < 0.03, `${m.name}: ${(d(m) / d(OAK)).toFixed(2)} for ${times}`);
});

// Didion art. 179: Metz, 1835, slightly damp Saint-Julien clay. Balls (Didion's table of projectiles): the siege
// 24-pounder 0.1485 m and 12.010 kg, the field 12-pounder 0.1183 m and 6.070 kg. Rows: speed at the target (m/s),
// the mean depth from his plot of the shots (m), his calculated depth (m; the 24-pounder's at 402 m/s reads 3,87 in
// the scan where the law gives 3.37, so that cell is left out).
const B24 = { mass: 12.01, diameter: 0.1485 };
const B12 = { mass: 6.07, diameter: 0.1183 };
const SAINT_JULIEN = [
  [B24, 538, 4.14, 4.08],
  [B24, 494, 3.85, 3.85],
  [B24, 457, 3.62, 3.68],
  [B24, 402, 3.27, null],
  [B24, 285, 2.42, 2.58],
  [B24, 190, 1.73, 1.74],
  [B24, 121, 1.12, 1.0],
  [B12, 494, 3.1, 3.07],
  [B12, 482, 3.02, 3.02],
  [B12, 400, 2.58, 2.66],
  [B12, 285, 1.94, 2.04],
  [B12, 194, 1.36, 1.39],
  [B12, 120, 0.89, 0.8],
];
// The single shots that read cleanly in the scan, each with the mean depth of its row: the scatter of one shot.
const SHOTS = [
  [3.62, [3.45, 3.72]],
  [3.27, [2.83, 3.2, 3.3, 3.29, 3.02, 3.45, 3.72]],
  [2.42, [2.9, 2.52, 2.55, 2.65, 2.3, 2.39, 2.63, 2.62]],
  [1.73, [1.85, 1.8, 1.9, 1.95]],
  [3.1, [3.49, 3.02]],
  [3.02, [3.67, 2.96]],
  [2.58, [2.47, 2.34]],
  [1.94, [1.96, 1.93, 1.24, 1.94]],
  [1.36, [1.85, 1.24, 1.37]],
  [0.89, [0.89, 0.74, 0.87]],
];
const all = SHOTS.flatMap(([mean, shots]) => shots.map((s) => s / mean - 1));
const SCATTER = Math.sqrt(all.reduce((a, r) => a + r * r, 0) / all.length);

test("the Metz firings into Saint-Julien clay: Didion's calculated depths, and the measured means", () => {
  assert.ok(SCATTER > 0.1 && SCATTER < 0.14, `one shot scatters ${(100 * SCATTER).toFixed(1)}% about its row's mean`);
  for (const [ball, speed, mean, calculated] of SAINT_JULIEN) {
    const { depth } = penetration(CLAY, ball, speed);
    // His column is printed to the centimetre from K = 19.9 (ours is from alpha: 0.2% apart) and whole m/s; the
    // widest gap is the 12-pounder at 194 m/s, 1.417 m for his 1.39 (which is the law at 190 m/s).
    if (calculated !== null)
      assert.ok(Math.abs(depth - calculated) < 0.03, `${speed} m/s: ${depth.toFixed(3)} m for his ${calculated}`);
    // Against the measured mean of each row: inside one shot's scatter (these rows fitted the clay's constants).
    // At 120 m/s the law reads a tenth shallow, as Didion says of the slowest shots (docs/limits.md).
    const miss = depth / mean - 1;
    if (speed > 150) assert.ok(Math.abs(miss) < SCATTER, `${speed} m/s: ${depth.toFixed(2)} m for a measured ${mean}`);
    else assert.ok(miss < -0.08 && miss > -0.15, `${speed} m/s: ${depth.toFixed(2)} m for a measured ${mean}`);
  }
});

test("Roberts' 24-pounder at 100 yards (held out): oak and old parapet earth inside the scatter of two shots", () => {
  // Ordnance Manual 1861: the 24-pounder siege gun's shot is 24.25 lb and 5.68 in, and leaves at 1,870 ft/s with
  // 8 lb of powder (ballistic pendulum; the scan reads "IS70" after 1240, 1440 and 1680 for 3, 4 and 6 lb).
  const shot = { mass: 24.25 * 0.45359237, diameter: 5.68 * 0.0254 };
  const f = flightModel({ ...shot, drag: ROUND_SHOT });
  const s = new Float64Array([0, 1.5, 0, 1870 * 0.3048, 0, 0, 0]);
  while (s[0] < 100 * 0.9144) stepFlight(f, s, 1e-3);
  const v = Math.hypot(s[3], s[4], s[5]);
  assert.ok(v > 500 && v < 1870 * 0.3048, `striking speed ${v.toFixed(0)} m/s`);
  // W. Roberts, "Hand-book of Artillery", 1863, part 6, question 16: a charge of one third, 100 yards.
  const ft = 0.3048;
  const oak = penetration(OAK, shot, v).depth,
    earth = penetration(SETTLED_EARTH, shot, v).depth;
  // The bar: twice the scatter of one Metz shot about its mean (Roberts gives one figure a material, no spread).
  assert.ok(Math.abs(oak / (4.5 * ft) - 1) < 2 * SCATTER, `oak ${oak.toFixed(2)} m for 4 ft 6 in`);
  assert.ok(Math.abs(earth / (8.5 * ft) - 1) < 2 * SCATTER, `old parapet earth ${earth.toFixed(2)} m for 8 ft 6 in`);
  // His masonry figures sit under Didion's classes of the same name (docs/limits.md): rubble stone, 1 ft 10 in,
  // between the limestone rock and the good masonry; brick, 3 ft, between the good masonry and the brickwork.
  const rock = penetration(LIMESTONE, shot, v).depth,
    good = penetration(MASONRY, shot, v).depth,
    brick = penetration(BRICK, shot, v).depth;
  assert.ok(
    rock < (1 + 10 / 12) * ft && (1 + 10 / 12) * ft < good,
    `rubble: ${rock.toFixed(2)} to ${good.toFixed(2)} m`,
  );
  assert.ok(good < 3 * ft && 3 * ft < brick, `brick: ${good.toFixed(2)} to ${brick.toFixed(2)} m`);
});

test('depth, time and the speed left agree with the law stepped through the medium', () => {
  for (const [m, ball, v0] of [
    [OAK, B24, 540],
    [CLAY, B12, 120],
    [LIMESTONE, { mass: 0.03, diameter: 0.017 }, 300],
  ]) {
    const A = (Math.PI * ball.diameter ** 2) / 4;
    const { depth, time } = penetration(m, ball, v0);
    // Midpoint steps of m dv/dt = -A (a + b v^2), 200,000 to a stop.
    const dt = time / 2e5;
    const acc = (v) => (-A * (m.strength + m.inertia * v * v)) / ball.mass;
    let v = v0,
      z = 0,
      t = 0,
      half = -1;
    while (v > 0) {
      const mid = v + 0.5 * dt * acc(v);
      const next = v + dt * acc(mid);
      if (half < 0 && z + dt * mid >= depth / 2) half = mid;
      z += dt * Math.max(mid, 0);
      v = next;
      t += dt;
    }
    assert.ok(Math.abs(z / depth - 1) < 1e-4, `${m.name}: depth ${z} for ${depth}`);
    assert.ok(Math.abs(t / time - 1) < 1e-4, `${m.name}: time ${t} for ${time}`);
    assert.ok(Math.abs(residualSpeed(m, ball, v0, depth / 2) / half - 1) < 1e-4, `${m.name}: speed at half depth`);
    assert.equal(residualSpeed(m, ball, v0, 0), v0);
    assert.equal(residualSpeed(m, ball, v0, depth * 1.0001), 0);
    assert.ok(residualSpeed(m, ball, v0, depth * 0.9999) < 0.02 * v0);
    // A thin skin takes the work A (a + b v^2) h.
    const h = depth * 1e-6;
    const lost = 0.5 * ball.mass * (v0 * v0 - residualSpeed(m, ball, v0, h) ** 2);
    assert.ok(Math.abs(lost / (A * (m.strength + m.inertia * v0 * v0) * h) - 1) < 1e-3, `${m.name}: thin skin`);
  }
  // Slow shots go as v^2 (Didion art. 176), and a shot at rest goes nowhere.
  const slow = penetration(OAK, B24, 10).depth / penetration(OAK, B24, 5).depth;
  assert.ok(Math.abs(slow / 4 - 1) < 2e-3);
  assert.deepEqual(penetration(OAK, B24, 0), { depth: 0, time: 0 });
  assert.deepEqual(penetration(OAK, B24, 500), penetration(OAK, B24, 500));
});

test('what it cannot use is refused with a coded error that names the fix', () => {
  const refused = (run, text) =>
    assert.throws(
      run,
      (e) => e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ballistics'),
    );
  refused(() => medium('air', 0, 400), '1e4 to 1e10');
  refused(() => medium('oak', 2e7, Number.NaN), '1 to 1e5');
  refused(() => penetration(OAK, { mass: 0, diameter: 0.1 }, 100), 'kilograms above 0');
  refused(() => penetration(OAK, { mass: 1, diameter: -1 }, 100), 'metres above 0');
  refused(() => penetration(OAK, B24, 3000), '0 to 1000');
  refused(() => penetration(OAK, B24, Number.NaN), '0 to 1000');
  refused(() => residualSpeed(OAK, B24, 100, -1), '0 or more');
  assert.deepEqual(medium('teak', 2.5e7, 450), { name: 'teak', strength: 2.5e7, inertia: 450 });
});
