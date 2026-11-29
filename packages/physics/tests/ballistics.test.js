// BREAK-04: a projectile's flight. Closed forms (no drag, drag alone, a steady wind, the turning Earth), the Ordnance
// Manual's table of fire for the 12-pounder field gun (a held-out measurement: the round shot law is Bashforth's
// chronograph firings in England, the muzzle velocity a ballistic pendulum's), the
// documented range without a NaN or a gain of energy, and the refusals.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EARTH_ROTATION,
  G1,
  G2,
  G5,
  G7,
  GI,
  GS,
  RA4,
  M855_M4,
  M855_TEST_BARREL,
  aim,
  airDrag,
  disperse,
  moistAirDensity,
  rangeCard,
  vapourFraction,
  FLIGHT_WORDS,
  ROUND_SHOT,
  SPHERE_DRAG,
  dragCoefficient,
  dragLaw,
  flightModel,
  fly,
  machTable,
  stepFlight,
} from '../dist/ballistics.js';
import { airDensity, standardAtmosphere } from '@margoengine/math/atmosphere';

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

// The 12-pounder field gun firing solid shot with 2.5 lb of powder: range to the first graze against elevation, the
// piece on its field carriage on level ground (Ordnance Manual for the Use of the Officers of the United States Army,
// 1861, ch. XIII, "Ranges of field guns and howitzers"; the same rows are in Roberts, Hand-book of Artillery, 1861).
// From the same manual: the shot weighs 12.3 lb and is 4.52 in. across; the axis of the trunnions stands about 45 in.
// above the ground; and the ballistic pendulum gave the 16-calibre field gun 1,370 ft/s with 2 lb of powder and
// 1,635 ft/s with 3 lb (the windage table), so 1,502 ft/s with 2.5 lb, taken midway. The 0 degree row (347 yd) is
// left out: the table marks it the point-blank range, which is laid by the line of sight along the top of the piece,
// not by a level axis (Roberts, part IV).
const FIELD_12 = { mass: 12.3 * 0.45359237, diameter: 4.52 * 0.0254 };
const TABLE_OF_FIRE = [
  [1, 662],
  [1.5, 785],
  [2, 909],
  [3, 1269],
  [4, 1455],
  [5, 1663],
];

test("the 12-pounder field gun's table of fire, by Bashforth's round shot law (held out)", () => {
  const yd = 0.9144;
  // The table's own scatter: its rows about the least-squares line through them.
  const n = TABLE_OF_FIRE.length;
  const mx = TABLE_OF_FIRE.reduce((a, r) => a + r[0], 0) / n,
    my = TABLE_OF_FIRE.reduce((a, r) => a + r[1], 0) / n;
  const slope =
    TABLE_OF_FIRE.reduce((a, r) => a + (r[0] - mx) * (r[1] - my), 0) /
    TABLE_OF_FIRE.reduce((a, r) => a + (r[0] - mx) ** 2, 0);
  const scatter = Math.sqrt(TABLE_OF_FIRE.reduce((a, r) => a + (r[1] - my - slope * (r[0] - mx)) ** 2, 0) / (n - 2));
  const miss = (drag) => {
    const f = flightModel({ ...FIELD_12, drag });
    let sum = 0;
    const rows = [];
    for (const [degrees, yards] of TABLE_OF_FIRE) {
      const got = fly(f, [0, 45.2 * 0.0254, 0], launch(1502 * 0.3048, degrees * rad)).range / yd;
      rows.push(`${degrees} deg: ${got.toFixed(0)} yd for ${yards}`);
      sum += (got - yards) ** 2;
      // No row is out by more than a tenth.
      if (drag === ROUND_SHOT) assert.ok(Math.abs(got / yards - 1) < 0.1, rows.at(-1));
    }
    return { rms: Math.sqrt(sum / n), rows };
  };
  const shot = miss(ROUND_SHOT);
  // The bar: twice the table's own scatter. Neither the law nor the muzzle velocity was fitted to this table.
  assert.ok(
    shot.rms < 2 * scatter,
    `rms ${shot.rms.toFixed(0)} yd, scatter ${scatter.toFixed(0)} yd: ${shot.rows.join('; ')}`,
  );
  // The small-sphere law misses the bar: a cannon ball flies past the drag crisis (KB-BREAK04-ROUNDSHOT, closed).
  const small = miss(SPHERE_DRAG);
  assert.ok(small.rms > 2 * scatter && small.rms > 1.5 * shot.rms, `small-sphere law rms ${small.rms.toFixed(0)} yd`);
});

test("the round shot law is Bashforth's table", () => {
  // k = 142.0 at 1,000 ft/s, in air where sound runs at 1,119.6 ft/s: Cd = 142.0 * 2 * 576 / (1e6 pi * 534.22 / 7000).
  const cd = (142.0 * 2 * 576) / ((1e6 * Math.PI * 534.22) / 7000);
  assert.ok(Math.abs(dragCoefficient(ROUND_SHOT, 1000 / 1119.612) - cd) < 1e-6);
  assert.ok(Math.abs(cd - 0.6823) < 1e-4);
  // Held at its ends, and below the small sphere where the crisis is (Mach 0.68), level with it above Mach 1.3.
  assert.equal(dragCoefficient(ROUND_SHOT, 0), dragCoefficient(ROUND_SHOT, 0.6));
  assert.equal(dragCoefficient(ROUND_SHOT, 9), ROUND_SHOT.cd.at(-1));
  assert.ok(dragCoefficient(ROUND_SHOT, 0.68) < 0.65 * dragCoefficient(SPHERE_DRAG, 0.68));
  for (const m of [1.3, 1.6, 2])
    assert.ok(Math.abs(dragCoefficient(ROUND_SHOT, m) / dragCoefficient(SPHERE_DRAG, m) - 1) < 0.03);
});

test('the same flight twice gives the same bits, and a slope is landed on', () => {
  const f = flightModel(FIELD_12, { wind: [3, 0, 2], earth: { latitude: 0.9 } });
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
  refused(() => flightModel(FIELD_12, { altitude: 1e6 }), '-2,000 to 80,000');
  refused(() => flightModel(FIELD_12, { seaLevelTemperature: 0 }), '200 to 350');
  refused(() => flightModel(FIELD_12, { gravity: [0, Number.NaN, 0] }), 'm/s^2');
  refused(() => flightModel(FIELD_12, { wind: [1, 2] }), 'm/s');
  refused(() => flightModel(FIELD_12, { earth: { latitude: 2 } }), 'radians');
  refused(() => flightModel(FIELD_12, { earth: { latitude: 0, north: [1, 1] } }), 'length 1');
  refused(() => dragLaw('bad', [0, 1, 1], [0.5, 0.5, 0.5]), 'out of order');
  refused(() => dragLaw('bad', [0.1], [0.5]), 'start at 0');
  refused(() => dragLaw('bad', [0], [0]), 'above 0');
  refused(() => dragLaw('bad', [0, 1], [0.5]), 'one coefficient per Mach number');
  const f = flightModel(FIELD_12);
  refused(() => fly(f, [0, -1, 0], [100, 0, 0]), 'on or above');
  refused(() => fly(f, [0, 1, 0], [100, 0, 0], { dt: 1 }), '1e-5 to 0.1');
  refused(() => fly(f, [0, 1, 0], [100, 0, 0], { maxTime: 0 }), 'up to 600');
  refused(() => fly(f, [0, 1], [100, 0, 0]), '[x, y, z]');
  const gale = flightModel(FIELD_12, { wind: (x, y, z, t, out) => out.fill(Number.NaN) });
  assert.throws(
    () => fly(gale, [0, 1, 0], [100, 0, 0]),
    (e) => e.code === 'state' && e.message.includes('finite'),
  );
});

// The modified point mass (B4b). A shot that only spins: 1 kg behind a 1 cm face, with next to no drag, so the closed
// forms hold over half a second.
const SPINNER = {
  mass: 1,
  diameter: 0.01,
  drag: dragLaw('next to none', [0], [1e-9]),
  spin: {
    twist: 0.3,
    axialInertia: 1e-5,
    lift: machTable('C_La', [0], [2]),
    overturning: machTable('C_Ma', [0], [3]),
  },
};

test('modified point mass: the yaw of repose lifts a right-hand twist right by I_x p g C_La t^2 / (2 m d v C_Ma)', () => {
  const v = 800,
    t = 0.5,
    p = (2 * Math.PI * v) / 0.3;
  const right = fly(flightModel(SPINNER), [0, 1000, 0], [v, 0, 0], { maxTime: t });
  // Flat fire: v x a = v g, so alpha_R = 2 I_x p g / (rho S d v^3 C_Ma) and the lift rho S C_La v^2 alpha_R / (2 m)
  // is I_x p g C_La / (m d v C_Ma), whatever the air's density. The path turns by g t / v = 0.006 in the half second,
  // which moves both by its square, under 4e-5: the bound is 1e-4.
  const drift = (0.5 * 1e-5 * p * g * 2 * t * t) / (1 * 0.01 * v * 3);
  assert.ok(Math.abs(right.drift / drift - 1) < 1e-4, `drift ${right.drift} against ${drift}`);
  const [T, P] = standardAtmosphere(1000);
  const yaw = (2 * 1e-5 * p * g) / (airDensity(T, P) * (Math.PI / 4) * 1e-4 * 0.01 * v ** 3 * 3);
  assert.ok(Math.abs(right.yaw / yaw - 1) < 1e-3, `yaw ${right.yaw} against ${yaw}`);
  assert.equal(right.spin, p);
  // A left-hand twist is the mirror image, to the bit.
  const left = fly(flightModel({ ...SPINNER, spin: { ...SPINNER.spin, twist: -0.3 } }), [0, 1000, 0], [v, 0, 0], {
    maxTime: t,
  });
  assert.equal(left.drift, -right.drift);
  assert.equal(left.position[1], right.position[1]);
  // The fast tier is the point mass, to the bit, and drifts not at all.
  const point = fly(flightModel({ ...SPINNER, model: 'point' }), [0, 1000, 0], [v, 0, 0], { maxTime: t });
  const bare = fly(flightModel({ mass: 1, diameter: 0.01, drag: SPINNER.drag }), [0, 1000, 0], [v, 0, 0], {
    maxTime: t,
  });
  assert.deepEqual(point, bare);
  assert.equal(point.drift, 0);
});

test('modified point mass: the air damps the spin as p0 exp(rho pi d^4 C_lp s / (8 I_x)) along the path', () => {
  // No gravity and no turning Earth: no yaw of repose, a straight path at sea level, the sphere's own drag slowing it.
  const shot = {
    mass: 0.01,
    diameter: 0.008,
    spin: {
      twist: 0.25,
      axialInertia: 8e-8,
      lift: machTable('C_La', [0], [2.5]),
      overturning: machTable('C_Ma', [0], [3]),
      spinDamping: machTable('C_lp', [0], [-0.012]),
    },
  };
  const t = fly(flightModel(shot, { gravity: [0, 0, 0] }), [0, 0, 0], [900, 0, 0], { maxTime: 1 });
  const [T, P] = standardAtmosphere(0);
  const p0 = (2 * Math.PI * 900) / 0.25;
  const want = p0 * Math.exp((airDensity(T, P) * Math.PI * 0.008 ** 4 * -0.012 * t.range) / (8 * 8e-8));
  // The fourth-order step's error over 240 steps of a smooth decay is far under 1e-9.
  assert.ok(Math.abs(t.spin / want - 1) < 1e-9, `spin ${t.spin} against ${want}`);
  assert.ok(t.spin < p0 && t.yaw === 0);
});

test("modified point mass: McCoy's 168 grain Sierra International drifts right at 1,000 yards, every flight finite", () => {
  // McCoy 1988 (BRL-MR-3733), Tables 1 and 4: the spark range's mass, calibre, axial inertia and its lowest-yaw drag,
  // lift and overturning slopes against Mach number; the yaw drag from its pairs of rounds at one Mach number and two
  // yaws. The report has no spin damping: -0.012 stands in for it here.
  const M = [0, 0.703, 0.753, 0.817, 0.866, 1.119, 1.412, 1.45, 1.817, 2.21];
  const sierra = {
    mass: 10.89e-3,
    diameter: 7.82e-3,
    drag: dragLaw('168 SI', M, [0.1538, 0.1538, 0.1592, 0.1713, 0.2033, 0.4433, 0.4182, 0.4111, 0.3678, 0.3371]),
    spin: {
      twist: 0.3048,
      axialInertia: 0.722e-7,
      lift: machTable('C_La', [0, 0.753, 0.817, 1.15, 1.412, 1.817, 2.2], [1.39, 1.39, 1.5, 1.88, 2.02, 2.3, 2.69]),
      overturning: machTable(
        'C_Ma',
        [0, 0.703, 0.817, 1.119, 1.412, 1.817, 2.21],
        [3.29, 3.29, 3.36, 2.99, 3.06, 2.88, 2.66],
      ),
      spinDamping: machTable('C_lp', [0], [-0.012]),
      yawDrag: machTable('C_Dd2', [0, 1.15, 1.8, 2.2], [5.8, 5.8, 6.5, 5.4]),
    },
  };
  const v = 2600 * 0.3048,
    a = 0.014557;
  const t = fly(flightModel(sierra), [0, 0, 0], [v * Math.cos(a), v * Math.sin(a), 0]);
  assert.ok(t.landed && t.range > 900 && t.range < 930, `range ${t.range}`);
  // Right, and inside the yaw the model holds to.
  assert.ok(t.drift > 0.1 && t.yaw < 0.01, `drift ${t.drift} yaw ${t.yaw}`);
  // Twists from 5 to 200 calibres, either hand, speeds and elevations across the range: nothing NaN, still air never
  // adds energy (the lift and the Magnus force are across the path) and the spin never quickens.
  let flights = 0;
  for (const twist of [0.04, -0.3, 1.5])
    for (const speed of [30, 340, 1200])
      for (const elevation of [-60, 0, 45, 85]) {
        const f = flightModel({ ...sierra, spin: { ...sierra.spin, twist } });
        const s = new Float64Array(FLIGHT_WORDS);
        s.set([0, 100, 0, ...launch(speed, elevation * rad), 0, (2 * Math.PI * speed) / twist]);
        let energy = 0.5 * speed * speed + g * 100,
          spin = Math.abs(s[7]);
        for (let n = 0; n < 480; n++) {
          stepFlight(f, s, 1 / 240);
          const e = 0.5 * (s[3] * s[3] + s[4] * s[4] + s[5] * s[5]) + g * s[1];
          assert.ok(Number.isFinite(e) && Number.isFinite(s[7]), `NaN at twist ${twist} v ${speed} e ${elevation}`);
          assert.ok(e <= energy * (1 + 1e-12), `energy rose at twist ${twist} v ${speed} e ${elevation} step ${n}`);
          assert.ok(Math.abs(s[7]) <= spin, `spin rose at twist ${twist} v ${speed}`);
          energy = e;
          spin = Math.abs(s[7]);
        }
        flights++;
      }
  assert.equal(flights, 36);
});

test('modified point mass: what it cannot use is refused with a coded error that names the fix', () => {
  const refused = (run, text, code = 'unsupported') =>
    assert.throws(run, (e) => e.code === code && e.message.includes(text) && e.message.includes('#ballistics'));
  const spin = SPINNER.spin;
  const with_ = (more) => ({ ...SPINNER, spin: { ...spin, ...more } });
  refused(() => flightModel(with_({ twist: 0.01 })), '5 to 200 calibres');
  refused(() => flightModel(with_({ twist: -3 })), '5 to 200 calibres');
  refused(() => flightModel(with_({ axialInertia: 1 })), 'm d^2 / 4');
  refused(() => flightModel(with_({ overturning: machTable('C_Ma', [0], [-1]) })), 'overturning has -1');
  refused(() => flightModel(with_({ lift: undefined })), 'lift is not a Mach table');
  refused(() => flightModel(with_({ spinDamping: machTable('C_lp', [0], [0.1]) })), 'spinDamping has 0.1');
  refused(() => flightModel({ mass: 1, diameter: 0.01, model: 'modified' }), 'needs its spin');
  refused(() => flightModel({ ...SPINNER, model: '6dof' }), "'point' or 'modified'");
  refused(() => machTable('bad', [0], [200]), '-100 to 100');
  refused(() => stepFlight(flightModel(SPINNER), new Float64Array(7), 0.01), 'word 7', 'state');
});

// The firing solution (B4e).
test('aim: with no drag the low and high arcs are asin(g R / v^2) / 2 and its complement', () => {
  const f = flightModel(HEAVY),
    v = 300;
  for (const range of [500, 4000, 9000]) {
    const low = aim(f, [0, 0, 0], [range, 0, 0], v, { tolerance: 1e-3 });
    const high = aim(f, [0, 0, 0], [range, 0, 0], v, { arc: 'high', tolerance: 1e-3 });
    const e = 0.5 * Math.asin((g * range) / (v * v));
    // A 1 mm miss at the target moves the elevation by under 1e-3 / range; the bound is 1e-6 rad.
    assert.ok(Math.abs(low.elevation - e) < 1e-6, `low ${low.elevation} against ${e} at ${range} m`);
    assert.ok(Math.abs(high.elevation - (Math.PI / 2 - e)) < 1e-6, `high ${high.elevation} at ${range} m`);
    assert.ok(Math.abs(low.time - range / (v * Math.cos(e))) < 1e-4 && low.windage === 0 && low.miss < 1e-3);
  }
  // Out of reach, named with the farthest it goes, v^2 / g = 9,177.4 m: to within the 0.9 m a step travels across the
  // ground at 45 degrees, where the fall through the target's height is seen.
  assert.throws(
    () => aim(f, [0, 0, 0], [9300, 0, 0], v),
    (e) =>
      e.code === 'unsupported' &&
      e.message.includes('out of reach') &&
      Math.abs(Number(/is ([\d.]+) m;/.exec(e.message)?.[1]) - (v * v) / g) < 1 &&
      e.message.includes('#ballistics'),
  );
});

test('aim: through wind, the turning Earth and a spinning shot, the velocity it gives lands on the target', () => {
  const sierra = {
    mass: 10.89e-3,
    diameter: 7.82e-3,
    drag: dragLaw('168 SI', [0, 0.866, 1.119, 1.45, 1.817, 2.21], [0.1538, 0.2033, 0.4433, 0.4111, 0.3678, 0.3371]),
    spin: {
      twist: 0.3048,
      axialInertia: 0.722e-7,
      lift: machTable('C_La', [0], [2]),
      overturning: machTable('C_Ma', [0], [3]),
    },
  };
  const air = { wind: [0, 0, -4], earth: { latitude: 50 * rad } };
  const f = flightModel(sierra, air);
  const target = [600, -3, 650];
  const a = aim(f, [0, 1.5, 0], target, 792);
  // The wind blows to -z, so the aim is laid into it; the shot flown from that velocity comes down on the target.
  const t = fly(f, [0, 1.5, 0], a.velocity, { ground: -3 });
  // aim holds the height at the target's distance to 0.01 m; on the ground that is 0.01 m over the tangent of the
  // shot's fall, plus the 0.01 m to the side.
  const landed = (u) => 0.01 + 0.01 / (-u.velocity[1] / Math.hypot(u.velocity[0], u.velocity[2]));
  const miss = Math.hypot(t.position[0] - target[0], t.position[2] - target[2]);
  assert.ok(miss < landed(t), `miss ${miss} against ${landed(t)}`);
  assert.ok(a.miss < 0.01 && a.steps > 0 && Math.abs(a.time - t.time) < 1e-3);
  assert.ok(Math.abs(Math.hypot(...a.velocity) - 792) < 1e-9);
  // Two arcs from a height to a target 5 m below it, the high one longer in the air; each lands on it.
  const ball = flightModel(FIELD_12, air);
  const low = aim(ball, [0, 25, 0], [1200, 20, 300], 300);
  const high = aim(ball, [0, 25, 0], [1200, 20, 300], 300, { arc: 'high' });
  assert.ok(high.elevation > low.elevation && high.time > low.time);
  for (const s of [low, high]) {
    const u = fly(ball, [0, 25, 0], s.velocity, { ground: 20 });
    const off = Math.hypot(u.position[0] - 1200, u.position[2] - 300);
    assert.ok(off < landed(u), `${s === low ? 'low' : 'high'} arc lands ${off} m off`);
  }
});

test('aim: what it cannot use is refused with a coded error that names the fix', () => {
  const refused = (run, text) =>
    assert.throws(
      run,
      (e) => e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ballistics'),
    );
  const f = flightModel(FIELD_12);
  refused(() => aim(f, [0, 0, 0], [0, 50, 0], 300), 'straight above or below');
  refused(() => aim(f, [0, 0, 0], [100, 0, 0], 0), 'up to 3,000');
  refused(() => aim(f, [0, 0], [100, 0, 0], 300), '[x, y, z]');
  refused(() => aim(f, [0, 0, 0], [100, 0, 0], 300, { arc: 'flat' }), "'low' or 'high'");
  refused(() => aim(f, [0, 0, 0], [100, 0, 0], 300, { tolerance: 0 }), '1e-4 to 10');
  refused(() => aim(f, [0, 0, 0], [100, 0, 0], 300, { dt: 1 }), '1e-5 to 0.1');
  refused(() => aim(f, [0, 0, 0], [100, 0, 0], 300, { maxTime: 0 }), 'up to 600');
  refused(() => aim(f, [0, 0, 0], [100, 400, 0], 30), 'out of reach');
});

// Dispersion. A sample standard deviation of N normals is off by sigma / sqrt(2N) at one standard error, a mean by
// sigma / sqrt(N); every bound below is 4.5 standard errors.
const N = 4000;
const sd = (xs) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return [m, Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (xs.length - 1))];
};
// A round's jump read back in the aimed shot's frame (forward d, right d x +y, up right x d).
const frame = (v) => {
  const s = Math.hypot(...v),
    d = v.map((x) => x / s),
    rl = Math.hypot(d[2], d[0]),
    r = [-d[2] / rl, 0, d[0] / rl],
    u = [-r[2] * d[1], r[2] * d[0] - r[0] * d[2], r[0] * d[1]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return (w) => {
    const ws = Math.hypot(...w);
    return { h: Math.atan2(dot(w, r), dot(w, d)), v: Math.asin(dot(w, u) / ws), s: ws };
  };
};

test('dispersion: each round leaves normal about the aim with the spreads given, round n of a seed always the same', () => {
  const aimed = [600, 50, -500],
    speed = Math.hypot(...aimed),
    read = frame(aimed);
  const spread = { speed: 6, horizontal: 2e-3, vertical: 1e-3 };
  const rounds = Array.from({ length: N }, (_, n) => read(disperse(aimed, spread, 7, n)));
  for (const [key, want, centre] of [
    ['h', spread.horizontal, 0],
    ['v', spread.vertical, 0],
    ['s', spread.speed, speed],
  ]) {
    const [m, s] = sd(rounds.map((x) => x[key]));
    assert.ok(Math.abs(s - want) < (4.5 * want) / Math.sqrt(2 * N), `${key} spread ${s} against ${want}`);
    assert.ok(Math.abs(m - centre) < (4.5 * want) / Math.sqrt(N), `${key} mean ${m} against ${centre}`);
  }
  // A round circle (the two jumps alike) has a Rayleigh radius: mean sigma sqrt(pi / 2), its own spread
  // sigma sqrt(2 - pi / 2) (Grubbs 1964).
  const round = { horizontal: 1e-3, vertical: 1e-3 };
  const radii = Array.from({ length: N }, (_, n) => {
    const x = read(disperse(aimed, round, 3, n));
    return Math.hypot(x.h, x.v);
  });
  const [mr] = sd(radii);
  assert.ok(Math.abs(mr - 1e-3 * Math.sqrt(Math.PI / 2)) < (4.5 * 1e-3 * Math.sqrt(2 - Math.PI / 2)) / Math.sqrt(N));
  // The same round of the same seed, in any order, is the same velocity, bit for bit; another seed is another round.
  const forward = Array.from({ length: 64 }, (_, n) => disperse(aimed, spread, 7, n));
  for (let n = 63; n >= 0; n--) assert.deepEqual(disperse(aimed, spread, 7, n), forward[n]);
  assert.notDeepEqual(disperse(aimed, spread, 8, 5), forward[5]);
  // No spread is the aim itself; a shot straight up takes +x as its right.
  const still = disperse(aimed, {}, 7, 9);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(still[i] - aimed[i]) < 1e-12 * speed);
  const up = disperse([0, 300, 0], { horizontal: 1e-2 }, 1, 2);
  assert.ok(Math.abs(Math.hypot(...up) - 300) < 1e-9 && up[2] === 0 && up[0] !== 0);
});

test("dispersion: M855 from a test barrel, flown 88.2 m, makes Celmins's measured group; its speed spread opens it down range", () => {
  // Celmins 2011 (ARL-TR-5540): 859.4 m/s, 5.7 m/s spread; the Mann barrel's total jump 0.269 and 0.188 mrad (Table
  // 3), read at the 88.2 m target corrected for its drop. Drag barely matters at 88 m: M855 near Cd 0.3 at Mach 2.4.
  const m855 = flightModel({ mass: 4.036e-3, diameter: 5.68e-3, drag: dragLaw('M855', [0], [0.3]) });
  const at = (v, range, dt = 2e-4) => {
    const s = new Float64Array(FLIGHT_WORDS),
      last = new Float64Array(FLIGHT_WORDS);
    s.set([0, 0, 0, v[0], v[1], v[2], 0]);
    while (s[0] < range) {
      last.set(s);
      stepFlight(m855, s, dt);
    }
    const w = (range - last[0]) / (s[0] - last[0]);
    return [last[1] + w * (s[1] - last[1]), last[2] + w * (s[2] - last[2])];
  };
  const aimed = [859.4, 0, 0],
    centre = at(aimed, 88.2);
  const holes = Array.from({ length: N }, (_, n) => at(disperse(aimed, M855_TEST_BARREL, 11, n), 88.2));
  // Right is +x cross +y = +z; up is +y. The drop's spread from the speed spread here is 2 drop 5.7 / 859.4 = 0.7 mm,
  // under 1e-5 rad, inside the bound.
  const [, sh] = sd(holes.map((p) => (p[1] - centre[1]) / 88.2));
  const [, sv] = sd(holes.map((p) => (p[0] - centre[0]) / 88.2));
  assert.ok(Math.abs(sh - 0.269e-3) < (4.5 * 0.269e-3) / Math.sqrt(2 * N), `horizontal ${sh} rad`);
  assert.ok(Math.abs(sv - 0.188e-3) < (4.5 * 0.188e-3) / Math.sqrt(2 * N) + 1e-5, `vertical ${sv} rad`);
  // Speed alone, at 550 m: the group's height spread is the drop's slope against speed times the speed spread.
  const slope = (at([865.1, 0, 0], 550, 1e-3)[0] - at([853.7, 0, 0], 550, 1e-3)[0]) / 11.4;
  const heights = Array.from({ length: N }, (_, n) => at(disperse(aimed, { speed: 5.7 }, 11, n), 550, 1e-3)[0]);
  const [, sy] = sd(heights);
  assert.ok(Math.abs(sy - Math.abs(slope) * 5.7) < (4.5 * Math.abs(slope) * 5.7) / Math.sqrt(2 * N) + 1e-4, `${sy} m`);
  assert.equal(M855_M4.speed, 5.7);
});

test('dispersion: what it cannot use is refused with a coded error that names the fix', () => {
  const refused = (run, text) =>
    assert.throws(
      run,
      (e) => e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ballistics'),
    );
  refused(() => disperse([0, 0, 0], {}, 1, 0), 'finite velocity');
  refused(() => disperse([100, 0, 0], { speed: 11 }, 1, 0), 'a tenth of the speed');
  refused(() => disperse([100, 0, 0], { horizontal: 0.2 }, 1, 0), '0 to 0.1 each');
  refused(() => disperse([100, 0, 0], {}, -1, 0), '4294967295');
  refused(() => disperse([100, 0, 0], {}, 1, 1.5), '2^53');
});

test('standard drag functions: G1 and G7 at Mach 3 are 0.51 and 0.24, and a ballistic coefficient flies as its form factor', () => {
  // Litz (Applied Ballistics, ABDOC130) quotes the two at Mach 3 to two places.
  assert.ok(Math.abs(dragCoefficient(G1, 3) - 0.51) < 0.005 && Math.abs(dragCoefficient(G7, 3) - 0.24) < 0.005);
  for (const [law, rows, top] of [
    [G1, 79, 5],
    [G2, 85, 5],
    [G5, 76, 5],
    [G7, 84, 5],
    [GI, 81, 5],
    [GS, 81, 4],
    [RA4, 87, 4],
  ]) {
    assert.ok(law.mach.length === rows && law.mach[rows - 1] === top && law.mach[0] === 0, law.name);
    for (let j = 0; j < rows; j++) assert.ok(law.cd[j] > 0.1 && law.cd[j] < 1.1, `${law.name} row ${j}`);
  }
  // A coefficient in lb/in^2 sets the drag constant alone: i A / (2 m) = pi 0.0254^2 / (8 x 0.45359237 bc), whatever
  // the mass and diameter, the same as the form factor it stands for.
  const bc = 0.221;
  const byBc = flightModel({ mass: 10.04e-3, diameter: 7.82e-3, drag: G7, ballisticCoefficient: bc });
  assert.ok(Math.abs(byBc.k / ((Math.PI * 0.0254 ** 2) / (8 * 0.45359237 * bc)) - 1) < 1e-12);
  const form = 10.04e-3 / 0.45359237 / (bc * (7.82e-3 / 0.0254) ** 2);
  assert.equal(byBc.k, flightModel({ mass: 10.04e-3, diameter: 7.82e-3, drag: G7, formFactor: form }).k);
  assert.ok(byBc.law === G7);
});

test("standard drag functions: Courtney et al.'s Doppler-radar G1 and G7 coefficients give one drag, supersonic", () => {
  // E. Courtney, C. Morris and M. Courtney, arXiv 1608.06500 (2016), Tables A1 and A2: bullets tracked by Doppler
  // radar, each fitted once with G1 and once with G7 (held out: the tables were not fitted to them). Both must give
  // the same retardation, Cd_G1(M) / BC_G1 = Cd_G7(M) / BC_G7, at the track's mean speed over the ISO sea-level sound
  // speed (1,116.45 ft/s). Bound: twice the two fits' standard errors combined. Only tracks above Mach 2.2 are read:
  // nearer Mach 1 the ratio of the laws changes along a track and its mean speed does not stand for it.
  // [ft/s, G1 BC, its SEM, G7 BC, its SEM]
  const tracks = [
    [2878, 0.446, 0.015, 0.221, 0.037],
    [2544, 0.419, 0.016, 0.211, 0.016],
    [2712, 0.559, 0.034, 0.281, 0.034],
    [2888, 0.697, 0.014, 0.348, 0.014],
    [2709, 0.448, 0.011, 0.225, 0.01],
    [2815, 0.189, 0.032, 0.095, 0.032],
    [2804, 0.264, 0.014, 0.132, 0.015],
    [2823, 0.44, 0.006, 0.22, 0.006],
    [2859, 0.508, 0.025, 0.254, 0.025],
  ];
  for (const [v, b1, s1, b7, s7] of tracks) {
    const m = v / 1116.45;
    const ratio = dragCoefficient(G1, m) / b1 / (dragCoefficient(G7, m) / b7);
    assert.ok(Math.abs(ratio - 1) < 2 * Math.hypot(s1, s7), `${v} ft/s: ${ratio}`);
  }
});

test('standard drag functions: a ballistic coefficient it cannot use is refused with a coded error that names the fix', () => {
  const refused = (shot, text) =>
    assert.throws(
      () => flightModel(shot),
      (e) => e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ballistics'),
    );
  const bullet = { mass: 10e-3, diameter: 7.8e-3, drag: G7 };
  refused({ ...bullet, ballisticCoefficient: 0.2, formFactor: 1 }, 'pass one');
  refused({ ...bullet, ballisticCoefficient: 5 }, '0.01 to 3');
  refused({ mass: 10e-3, diameter: 0.2, drag: G7, ballisticCoefficient: 2 }, 'check all three');
});

test("station weather: CIPM-2007 moist air meets IAPWS-95's saturation pressures and the paper's own example", () => {
  // The vapour share of saturated air over its enhancement factor is the saturation pressure, Davis's formula inside
  // CIPM-2007; W. Wagner and A. Pruss, J. Phys. Chem. Ref. Data 31 (2002) 387, Table 13.1 (IAPWS-95, fitted to
  // measured vapour pressures, held out here) gives it at the triple point and 20, 25 and 30 degC. Bound 1e-4 relative,
  // the formula's stated agreement with IAPWS in its range.
  const p = 101325;
  for (const [t, saturation] of [
    [0.01, 611.657],
    [20, 2339.2],
    [25, 3169.9],
    [30, 4247.0],
  ]) {
    const f = 1.00062 + 3.14e-8 * p + 5.6e-7 * t * t;
    const got = (vapourFraction(p, t + 273.15, 1) * p) / f;
    assert.ok(Math.abs(got / saturation - 1) < 1e-4, `${t} degC: ${got}`);
  }
  // Picard et al. (Metrologia 45, 2008) name x_v = 0.06 for saturated air at 600 hPa and 27 degC.
  assert.ok(Math.abs(vapourFraction(60000, 300.15, 1) - 0.06) < 0.0005);
  assert.equal(vapourFraction(p, 300, 0), 0);
  // Dry air at the ISO 2533 sea level weighs its 1.225 kg/m^3 but for the compressibility the ideal gas leaves out
  // (Z = 0.99958): under 5e-4 apart. Saturated air at 30 degC is lighter by about x_v (1 - M_v/M_a), 1.6 %.
  const dry = moistAirDensity(p, 288.15, 0);
  assert.ok(dry > 1.225 && dry - 1.225 < 6e-4);
  const x = vapourFraction(p, 303.15, 1);
  const wet = moistAirDensity(p, 303.15, x) / moistAirDensity(p, 303.15, 0);
  assert.ok(Math.abs(wet - (1 - 0.378 * x)) < 2e-4 && wet < 0.985);
});

test('station weather: the drag reads the station pressure, temperature and humidity, and the lapse above them', () => {
  const shot = { mass: 10.04e-3, diameter: 7.82e-3, drag: G7, ballisticCoefficient: 0.221 };
  const s = new Float64Array(FLIGHT_WORDS);
  s.set([0, 0, 0, 800, 0, 0], 0);
  const out = new Float64Array(6);
  const still = flightModel(shot);
  // The standard weather given as a station's weighs the air by CIPM-2007 instead of the ideal gas, at the same Mach.
  const same = flightModel(shot, { station: { pressure: 101325, temperature: 288.15 } });
  const ratio = airDrag(same, s, out) / airDrag(still, s, out);
  assert.ok(Math.abs(ratio - moistAirDensity(101325, 288.15, 0) / airDensity(288.15, 101325)) < 1e-12);
  // A hot, humid, high firing point: the drag is k rho Cd(M) v with the moist air's density and speed of sound.
  const hot = flightModel(shot, { station: { pressure: 85000, temperature: 308.15, humidity: 0.8 } });
  const x = vapourFraction(85000, 308.15, 0.8);
  assert.equal(hot.station.vapour, x);
  for (const y of [0, 1500]) {
    s[1] = y;
    const [T0] = standardAtmosphere(0);
    const [T, P] = standardAtmosphere(y);
    const t = T + (308.15 - T0),
      pressure = (P * 85000) / 101325;
    const mach = 800 / Math.sqrt(1.4 * (287.05287 / (1 - x * (1 - 18.01528 / 28.96546))) * t);
    const want = hot.k * moistAirDensity(pressure, t, x) * dragCoefficient(G7, mach) * 800;
    assert.ok(Math.abs(airDrag(hot, s, out) / want - 1) < 1e-12, `y ${y}`);
  }
  // Thin, warm, wet air slows the shot less: it carries farther in the same time than through the standard air.
  const reach = (f) => fly(f, [0, 1.5, 0], [853, 0, 0], { maxTime: 0.6, ground: -1e4 }).position[0];
  assert.ok(reach(hot) > reach(still));
  const refused = (station, text) =>
    assert.throws(
      () => flightModel(shot, { station }),
      (e) => e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ballistics'),
    );
  refused({ pressure: 20000 }, '30,000 to 110,000');
  refused({ temperature: 400 }, '223.15 to 333.15');
  refused({ humidity: 53 }, '0 to 1');
  refused({ pressure: Number.NaN }, '30,000 to 110,000');
});

test('banded ballistic coefficients: each band flies as its own coefficient, the fastest first', () => {
  const body = { mass: 10.89e-3, diameter: 7.82e-3, drag: G7 };
  // Bands as a maker prints them: 0.243 at 2,600 ft/s and above, 0.236 down to 1,900 ft/s, 0.218 below.
  const bands = [
    { coefficient: 0.243, above: 792.48 },
    { coefficient: 0.236, above: 579.12 },
    { coefficient: 0.218, above: 0 },
  ];
  const banded = flightModel({ ...body, ballisticCoefficient: bands });
  const s = new Float64Array(FLIGHT_WORDS);
  const out = new Float64Array(6);
  for (const [speed, coefficient] of [
    [900, 0.243],
    [792.48, 0.243],
    [700, 0.236],
    [579.12, 0.236],
    [400, 0.218],
  ]) {
    s.set([0, 0, 0, speed, 0, 0], 0);
    const one = flightModel({ ...body, ballisticCoefficient: coefficient });
    assert.equal(airDrag(banded, s, out), airDrag(one, s, out), `${speed} m/s`);
  }
  // A single coefficient is the one band it always was.
  assert.equal(flightModel({ ...body, ballisticCoefficient: [{ coefficient: 0.243, above: 0 }] }).bands, null);
  // Flown 1.8 s from 850 m/s, through all three bands, it carries between its slowest and fastest band's coefficients.
  const at = (f) => fly(f, [0, 0, 0], [850, 4, 0], { ground: -1e4, maxTime: 1.8 }).position[0];
  const lo = at(flightModel({ ...body, ballisticCoefficient: 0.218 })),
    hi = at(flightModel({ ...body, ballisticCoefficient: 0.243 }));
  assert.ok(at(banded) > lo && at(banded) < hi);
  const refused = (ballisticCoefficient, text) =>
    assert.throws(
      () => flightModel({ ...body, ballisticCoefficient }),
      (e) => e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ballistics'),
    );
  refused([], '1 to 16');
  refused(
    [
      { coefficient: 0.2, above: 0 },
      { coefficient: 0.2, above: 500 },
    ],
    'fastest band first',
  );
  refused([{ coefficient: 0.2, above: -1 }], 'fastest band first');
  refused([{ coefficient: 9, above: 0 }], '0.01 to 3');
});

test('range card: with no drag each drop is the vacuum parabola from the zeroed bore, and the zero crosses the sight line', () => {
  const f = flightModel(HEAVY);
  const v = 800,
    h = 0.05;
  const card = rangeCard(f, v, [50, 100, 300, 600], { sightHeight: h, zero: 100 });
  const t = Math.tan(card.elevation),
    c = Math.cos(card.elevation);
  for (const row of card.rows) {
    const x = row.range;
    const parabola = x * t - (g * x * x) / (2 * v * v * c * c) - h;
    // The row is read on the chord between two 1/240 s steps: off the parabola by at most g dt^2 / 8, 2.2e-5 m.
    assert.ok(Math.abs(row.drop - parabola) < 3e-5, `${x} m: ${row.drop} vs ${parabola}`);
    assert.ok(Math.abs(row.time - x / (v * c)) < 1e-9 && Math.abs(row.dropAngle - Math.atan2(row.drop, x)) < 1e-15);
    assert.ok(
      row.windage === 0 && Math.abs(row.speed - Math.hypot(v * c, v * Math.sin(card.elevation) - g * row.time)) < 1e-9,
    );
  }
  // The zero is where it crosses (aim's 1e-4 m) and the shot falls below past it, uphill and down as well.
  assert.ok(Math.abs(card.rows[1].drop) < 1.5e-4 && card.rows[2].drop < 0);
  const level = rangeCard(f, v, [100, 400], { sightHeight: h, zero: 100 });
  for (const look of [-0.6, 0.4]) {
    const tilted = rangeCard(f, v, [100, 400], { sightHeight: h, zero: 100, look });
    assert.ok(Math.abs(tilted.rows[0].drop) < 1.5e-4 && tilted.rows[1].drop < 0, `look ${look}`);
    // The rifleman's rule: uphill or down the drop past the zero is less than on the level.
    assert.ok(tilted.rows[1].drop > level.rows[1].drop && tilted.rows[1].drop < 0, `look ${look}`);
  }
});

test("range card: a sight zeroed in calm air reads the day's crosswind as windage; zeroed in the wind it reads none", () => {
  const shot = { mass: 10.89e-3, diameter: 7.82e-3, drag: G7, ballisticCoefficient: 0.243 };
  const calm = flightModel(shot);
  const windy = flightModel(shot, { wind: [0, 0, 4.47] });
  const card = rangeCard(windy, 800, [100, 500, 1000], { zeroModel: calm });
  assert.ok(card.rows[0].windage > 0 && card.rows[2].windage > card.rows[1].windage);
  assert.ok(card.rows[2].speed < card.rows[1].speed && card.rows[2].time > card.rows[1].time);
  assert.ok(Math.abs(rangeCard(windy, 800, [100]).rows[0].windage) < 1.5e-4);
  const refused = (call, text) =>
    assert.throws(
      call,
      (e) => e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ballistics'),
    );
  refused(() => rangeCard(calm, 800, []), '1 to 1,000');
  refused(() => rangeCard(calm, 800, [300, 200]), 'rising');
  refused(() => rangeCard(calm, 800, [100], { sightHeight: 2 }), '0 to 0.5');
  refused(() => rangeCard(calm, 800, [100], { look: 2 }), '-1.2 to 1.2');
  refused(() => rangeCard(calm, 800, [100], { zero: 0 }), '1 to 5,000');
  refused(() => rangeCard(calm, 800, [100, 3000], { maxTime: 1 }), 'does not reach 3000 m');
});

test('aim: a short maxTime puts the highest arc on the edge of the shots that reach in time, and the low arc is still found', () => {
  // Steep shots are still short of 100 m when 1 s runs out; the greatest height sits at that edge and the search must
  // step back to it instead of calling the target out of reach.
  const calm = flightModel({ mass: 10.89e-3, diameter: 7.82e-3, drag: G7, ballisticCoefficient: 0.243 });
  const short = aim(calm, [0, 0, 0], [100, 0.038, 0], 800, { maxTime: 1, tolerance: 1e-4 });
  const long = aim(calm, [0, 0, 0], [100, 0.038, 0], 800, { tolerance: 1e-4 });
  assert.ok(Math.abs(short.elevation - long.elevation) < 1e-6 && short.miss < 1e-4);
});
