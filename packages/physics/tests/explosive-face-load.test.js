// The blast on one face (FIRE-04, face-load.ts): UFC 3-340-02's front, side, roof and rear loads as the JRC restates them.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  archDragShare,
  blastAt,
  dragImpulseSoFar,
  faceImpulse,
  facePressure,
  faceWave,
  negativeImpulseSoFar,
  reflectedSoundSpeed,
  sideDragCoefficient,
} from '../dist/explosive.js';

const ambient = 101325,
  c0 = Math.sqrt(1.4 * 287.05 * 288.15);
const TNT = 4.184e6;

test("the clearing wave's sound speed behind the reflected shock: Rankine-Hugoniot against UFC's chart", () => {
  // Karlos and Solomos 2013, Figure 17, read at 0 to 515 kPa side-on (m/s); nothing fitted.
  for (const [p, chart] of [
    [1, 338],
    [100e3, 412],
    [200e3, 467],
    [300e3, 515],
    [400e3, 561],
    [515e3, 602],
  ])
    assert.ok(
      Math.abs(reflectedSoundSpeed(p, ambient, c0) / chart - 1) < 0.015,
      `${p} Pa: ${reflectedSoundSpeed(p, ambient, c0)}`,
    );
});

test("UFC's roof and side drag by peak dynamic pressure (JRC Table 4)", () => {
  assert.equal(sideDragCoefficient(100e3), -0.4);
  assert.equal(sideDragCoefficient(200e3), -0.3);
  assert.equal(sideDragCoefficient(500e3), -0.2);
});

test("a face square on: the whole reflected pulse where its edges' relief cannot reach it, relieved where it is small", () => {
  const point = blastAt(100 * TNT, 20);
  const reflectedImpulse = (point.impulse * point.reflected) / point.overpressure;
  // 200 km across: the rarefactions from its edges reach a share of it too small to count within the pulse, so it takes
  // the reflected Friedlander impulse, then the reflected negative phase (both phases).
  const wide = faceWave(point, 1, 1e5, 2e5, 0, ambient, c0);
  assert.ok(Math.abs(faceImpulse(wide, point.duration) - reflectedImpulse) < 1e-4 * reflectedImpulse);
  assert.ok(
    Math.abs(faceImpulse(wide, 10) - (reflectedImpulse - point.reflectedNegativeImpulse)) < 2e-3 * reflectedImpulse,
  );
  assert.ok(Math.abs(facePressure(wide, 0) - point.reflected) < 1e-9 * point.reflected);
  // 1 m across: relieved within the positive phase from the reflected pressure (the relief starts at nothing as the wave
  // arrives), to less than the reflected impulse but more than the incident one.
  const small = faceWave(point, 1, 1, 1, 0, ambient, c0);
  assert.ok(Math.abs(facePressure(small, 0) - point.reflected) < 1e-9 * point.reflected);
  const cleared = faceImpulse(small, point.duration);
  assert.ok(
    cleared < reflectedImpulse && cleared > point.impulse,
    `${point.impulse} < ${cleared} < ${reflectedImpulse}`,
  );
});

test("a face along the wave: the span's average keeps the impulse and lowers the peak, as UFC's equivalent load factor does", () => {
  const point = blastAt(100 * TNT, 20);
  const cd = sideDragCoefficient(point.dynamic);
  const along = faceWave(point, 0, 6, 10, 8, ambient, c0);
  assert.equal(along.cd, cd);
  const total = point.impulse + cd * dragImpulseSoFar(point, Infinity) - negativeImpulseSoFar(point, Infinity);
  assert.ok(
    Math.abs(faceImpulse(along, 10) - total) < 1e-6 * point.impulse,
    `${faceImpulse(along, 10)} against ${total}`,
  );
  // The average rises while the wave crosses the span and the pressure behind it is positive: it peaks at the shorter of
  // the crossing and the positive phase, below the side-on peak.
  const top = Math.min(along.crossing, point.duration);
  const peak = facePressure(along, top);
  assert.ok(peak < point.overpressure && peak > 0);
  for (const t of [top / 2, top * 0.99, top * 1.01, top * 1.5]) assert.ok(facePressure(along, t) <= peak + 1e-9);
  // A face with no span takes the point's side-on pressure and drag.
  const point0 = faceWave(point, 0, 6, 10, 0, ambient, c0);
  assert.ok(Math.abs(facePressure(point0, 0) - (point.overpressure + cd * point.dynamic)) < 1e-9 * point.overpressure);
});

test('an oblique face takes its oblique reflection, between square-on and grazing', () => {
  const point = blastAt(100 * TNT, 20);
  const at = (cos) => faceImpulse(faceWave(point, cos, 1000, 2000, 0, ambient, c0), point.duration);
  assert.ok(at(1) > at(Math.cos(Math.PI / 6)) && at(Math.cos(Math.PI / 6)) > at(0.05));
});

test("between square on and edge on the drag follows Glasstone and Dolan's arch, from UFC's front value to its side value", () => {
  // Their Figure 4.64: 1 at 0 degrees, 0.5 at 40, 0 at 55, -0.6 from 80, as a share of the way from -0.6 to 1.
  assert.equal(archDragShare(0), 1);
  assert.equal(archDragShare(90), 0);
  assert.ok(Math.abs(archDragShare(40) - 1.1 / 1.6) < 1e-12);
  assert.ok(Math.abs(archDragShare(55) - 0.6 / 1.6) < 1e-12);
  for (let d = 5; d <= 90; d += 5) assert.ok(archDragShare(d) <= archDragShare(d - 5));
  const point = blastAt(100 * TNT, 20);
  const side = sideDragCoefficient(point.dynamic);
  const at = (deg) => faceWave(point, Math.cos((deg * Math.PI) / 180), 1000, 2000, 0, ambient, c0).cd;
  assert.ok(Math.abs(at(0) - 1) < 1e-9);
  assert.ok(Math.abs(at(55) - (side + (1 - side) * archDragShare(55))) < 1e-9);
});

test('the relief takes the negative phase too: a wide face keeps the reflected one, a tiny face the excess over the incident', () => {
  const point = blastAt(100 * TNT, 20);
  const reflectedImpulse = (point.impulse * point.reflected) / point.overpressure;
  const wide = faceWave(point, 1, 1e5, 2e5, 0, ambient, c0),
    tiny = faceWave(point, 1, 1e-3, 2e-3, 0, ambient, c0);
  assert.equal(wide.share, 1);
  // A face too small to hold its reflection relieves at once to the reflected pressure less the incident one (the relief's
  // acoustic limit, -1 times the incident pressure): its net is the reflected pulse's excess over the incident pulse.
  const excess = reflectedImpulse - point.impulse - (point.reflectedNegativeImpulse - point.negativeImpulse);
  assert.ok(
    Math.abs(faceImpulse(tiny, 10) - excess) < 1e-3 * reflectedImpulse,
    `${faceImpulse(tiny, 10)} against ${excess}`,
  );
  // A sealed front never relieves: the whole reflected pulse and the reflected negative phase.
  const sealed = faceWave(point, 1, 1, 1, 0, ambient, c0, true);
  assert.equal(sealed.edges.length, 0);
  assert.ok(
    Math.abs(faceImpulse(sealed, 10) - (point.reflectedImpulse - point.reflectedNegativeImpulse)) <
      1e-3 * reflectedImpulse,
  );
});
