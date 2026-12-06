import assert from 'node:assert/strict';
import test from 'node:test';
import { pneumaticGate } from '@margoengine/physics/hydraulics';

const specimen = {
  length: 8,
  width: 5,
  thickness: 1.8,
  cavity: [7.7, 4.7, 1.68],
  dryMass: 17_000,
  depth: 3.5,
  density: 1025,
  effectiveOutlet: 0.23,
  addedInertia: 600_000,
  damping: 1_100_000,
  upperStop: 1.31,
  duration: 350,
  sampleEvery: 1,
  valves: [],
};

test('a flooded plate stays down under its weight and bears a hydrostatic moment', () => {
  const result = pneumaticGate(specimen);
  const full = 7.7 * 4.7 * 1.68;
  const initial = result[0];
  assert.equal(result.length, 351);
  assert.equal(initial.displacedVolume, 8 * 5 * 1.8);
  const moment = (1025 * (8 * 5 * 1.8 - full) - specimen.dryMass) * 9.81 * 4;
  assert.ok(Math.abs(initial.moment - moment) < 1);
  assert.ok(result.every((frame) => frame.angle === 0 && frame.waterVolume === full));
});

test('compressed air displaces water, lifts the gate and closes the water balance through refill', () => {
  const valves = [
    { from: 10, to: 22, gaugePressure: 140_000 },
    { from: 120, to: 320, gaugePressure: 0 },
  ];
  const result = pneumaticGate({ ...specimen, valves });
  assert.ok(
    result.every(
      (frame) => Math.abs(result[0].waterVolume - frame.waterLeaving + frame.waterAdmitted - frame.waterVolume) < 1e-8,
    ),
  );
  assert.ok(result.every((frame) => frame.angle >= 0 && frame.angle <= specimen.upperStop));
  assert.equal(result[10].angle, 0);
  assert.ok(result[110].angle > 0.45);
  assert.ok(result[110].displacedVolume < result[0].displacedVolume);
  assert.equal(result.at(-1).angle, 0);
  assert.ok(result.at(-1).waterAdmitted > 15);
  assert.deepEqual(result, pneumaticGate({ ...specimen, valves }));
});

test('invalid gate geometry, pressure and unsupported clock values fail before integrating', () => {
  assert.throws(() => pneumaticGate({ ...specimen, cavity: [10, 4, 1] }), /cavity inside/);
  assert.throws(() => pneumaticGate({ ...specimen, sampleEvery: 0.13 }), /aligned fixed steps/);
  assert.throws(
    () => pneumaticGate({ ...specimen, valves: [{ from: 1, to: 2, gaugePressure: -5 }] }),
    /valve pressure/,
  );
});
