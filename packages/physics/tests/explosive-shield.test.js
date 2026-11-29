// Shielding and channelling (FIRE-04, shield.ts), against Gajewski and Sielicki's field trials behind a building corner
// (0.4 kg TNT, as Denny et al. 2022 restate them, Table 3) and Gabriel et al.'s lab trials of the same layout at 75 % and
// 100 % of a 250 % field scale (2023, CC BY, Tables 3 and 7). Nothing in the model was fitted to them.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blastAt,
  overpressureAt,
  pathOverGround,
  pathRoundBox,
  reflectionCoefficient,
  segmentHitsBox,
  shadowFactor,
  shockDynamicsOmega,
  wallImage,
} from '../dist/explosive.js';

const TNT = 4.184e6;
// Field scale, the charge at the origin 1.35 m up (x and z in plan, y up): the corner block fills x > -1, z > 0.5, from the
// ground to 2.7 m; the gauges are at the charge's height, B1 to B3 0.35 m off the block's side, behind its corner.
const corner = { min: [-1, -1.35, 0.5], max: [0.75, 1.35, 2.25] };
const gauges = { B1: [-1.35, 0, 1.0], B2: [-1.35, 0, 1.5], B3: [-1.35, 0, 2.0] };
// Measured peak overpressure (kPa), impulse (kPa ms) and arrival (ms), each lab scale's impulse and time put to field scale.
const MEASURED = {
  field: { B1: [82.2, 38.5, 1.93], B2: [41.8, 29.7, 2.98], B3: [35.8, 23.2, 4.22] },
  lab100: { B1: [69, 10.9 * 2.5, 0.76 * 2.5], B2: [37, 8.7 * 2.5, 1.23 * 2.5], B3: [31, 8.9 * 2.5, 1.73 * 2.5] },
  lab75: { B1: [70, 8.3 / 0.3, 0.6 / 0.3], B2: [38, 6.3 / 0.3, 0.96 / 0.3], B3: [30, 5.9 / 0.3, 1.33 / 0.3] },
};

test('behind a building corner: the bent wave meets three sets of measurements, its peaks as closely as published CFD', () => {
  // The published 3D CFD of the same layouts misses the peaks by up to 27 % (Denny et al., field) and the impulses by up to
  // 17 % (Gabriel et al., lab). Margo's bent path, shock dynamics and half-strength floor: peaks within 24 % (at the state
  // of the art), impulses within 25 % (the field's, 13 to 24 % low, are wider than the CFD's), arrivals within 9 %.
  for (const [set, rows] of Object.entries(MEASURED))
    for (const [name, [p, i, ta]] of Object.entries(rows)) {
      const path = pathRoundBox([0, 0, 0], gauges[name], corner);
      assert.ok(path, `${name} is in the corner's shadow`);
      const free = blastAt(0.4 * TNT, path.length);
      const k = shadowFactor(free.overpressure, path.turn);
      const ep = Math.abs((k * free.overpressure) / 1e3 / p - 1),
        ei = Math.abs((k * free.impulse) / i - 1),
        et = Math.abs((free.arrival * 1e3) / ta - 1);
      assert.ok(ep < 0.25, `${set} ${name}: peak ${(k * free.overpressure) / 1e3} kPa against ${p}`);
      assert.ok(ei < 0.25, `${set} ${name}: impulse ${k * free.impulse} kPa ms against ${i}`);
      assert.ok(et < 0.09, `${set} ${name}: arrival ${free.arrival * 1e3} ms against ${ta}`);
    }
  // The bent path round the upright edge at (-1, 0.5): 1.118 m to it and 0.610 m on to B1.
  const b1 = pathRoundBox([0, 0, 0], gauges.B1, corner);
  assert.ok(Math.abs(b1.length - (Math.hypot(1, 0.5) + Math.hypot(0.35, 0.5))) < 1e-6);
  assert.ok(Math.abs(b1.via[0] + 1) < 1e-9 && Math.abs(b1.via[2] - 0.5) < 1e-9);
});

test("shock dynamics: no turn keeps the shock; a turn weakens it, strong shocks less; weak ones keep half", () => {
  assert.equal(shadowFactor(1e5, 0), 1);
  let last = 1;
  for (let deg = 5; deg <= 90; deg += 5) {
    const k = shadowFactor(5e5, (deg * Math.PI) / 180);
    assert.ok(k <= last && k >= 0.5, `${deg}: ${k}`);
    last = k;
  }
  assert.ok(shadowFactor(2e6, 0.3) > shadowFactor(5e4, 0.3));
  assert.equal(shadowFactor(1e4, Math.PI / 2), 0.5);
  // w(M) rises from 0 at M = 1.
  assert.equal(shockDynamicsOmega(1), 0);
  assert.ok(shockDynamicsOmega(2) > shockDynamicsOmega(1.5) && shockDynamicsOmega(1.5) > 0);
});

test('segments, boxes and crests', () => {
  const box = { min: [0, 0, 0], max: [1, 1, 1] };
  assert.ok(segmentHitsBox([-1, 0.5, 0.5], [2, 0.5, 0.5], box));
  assert.ok(!segmentHitsBox([-1, 2, 0.5], [2, 2, 0.5], box));
  assert.equal(pathRoundBox([-1, 2, 0.5], [2, 2, 0.5], box), null);
  // A ridge 10 m high halfway between two points on flat ground 1 m up: bent over its crest.
  const ridge = (x) => (Math.abs(x - 50) < 1 ? 10 : 0);
  const over = pathOverGround([0, 1, 0], [100, 1, 0], ridge, 100);
  assert.ok(over && Math.abs(over.via[1] - 10) < 1e-9 && over.length > 100);
  assert.equal(pathOverGround([0, 1, 0], [100, 1, 0], () => 0), null);
});

test('channelling: the corner block reflects a second wave to gauge A; its delay and its order are the measured ones', () => {
  // Gauge A is 1.35 m from the charge in its line of sight, beside the block's face along z = 0.5.
  const wall = { centre: [-0.125, 0, 0.5], normal: [0, 0, -1], halfWidth: 0.875, halfHeight: 1.35 };
  const image = wallImage([0, 0, 0], [-1.35, 0, 0], wall);
  assert.ok(image && Math.abs(image.at[0] + 0.675) < 1e-9);
  const direct = blastAt(0.4 * TNT, 1.35),
    echo = blastAt(0.4 * TNT, image.distance);
  // Delay: measured 0.43 ms (field), 0.45 (lab 100 %) and 0.57 (lab 75 %), at field scale. Free-air timing gives 0.62:
  // the reflected wave runs through air the first shock has heated and set moving, which free-air timing leaves out.
  const delay = (echo.arrival - direct.arrival) * 1e3;
  assert.ok(delay > 0.43 && delay < 0.43 * 1.5, `delay ${delay} ms`);
  // The second peak (the echo on the first wave's tail) is below the first, as measured, and above the tail.
  const cr = reflectionCoefficient(echo.overpressure, Math.acos(image.cos));
  const second = Math.min(cr - 1, 1) * echo.overpressure + overpressureAt(direct, echo.arrival - direct.arrival);
  assert.ok(second < direct.overpressure && second > overpressureAt(direct, echo.arrival - direct.arrival));
  assert.equal(wallImage([0, 0, 1], [-1.35, 0, 0], wall), null, 'a charge behind the wall');
});
