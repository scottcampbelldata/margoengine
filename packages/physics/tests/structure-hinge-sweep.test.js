import assert from 'node:assert/strict';
import test from 'node:test';
import { axisSeparation, fixedAxisSweepBounds } from '@margoengine/physics/structure';

test('fixed-axis bounds include contact that occurs between clear frame poses', () => {
  const positions = new Float32Array([0, 3, 4, 0, 3.2, 4.1, 0.2, 3.3, 4.1]);
  const pose = { positions, pivot: [0, 1, 0], axis: 0 };
  const start = fixedAxisSweepBounds({ ...pose, from: 0, to: 0 });
  const end = fixedAxisSweepBounds({ ...pose, from: Math.PI / 2, to: Math.PI / 2 });
  const sweep = fixedAxisSweepBounds({ ...pose, from: 0, to: Math.PI / 2 });
  const obstacle = { min: [0.02, -0.1, 4.7], max: [0.13, 1.2, 5.4] };
  assert.ok(axisSeparation(start, obstacle) > 0);
  assert.ok(axisSeparation(end, obstacle) > 0);
  assert.ok(axisSeparation(sweep, obstacle) < 0);
  assert.ok(sweep.max[2] > 5.25);
});

test('an invariant bearing plane and clearance can certify the entire hinge swing', () => {
  const positions = [-1, 0, -0.5, 0, 2, 0.01, 1, 0, 0.5];
  const sweep = fixedAxisSweepBounds({ positions, pivot: [4, 0, -1], axis: 0, from: 0, to: 0.85 });
  const abutment = { min: [1, -1.2, -1.8], max: [3, 1.2, 0.8] };
  assert.equal(axisSeparation(sweep, abutment), 0);
  assert.equal(axisSeparation(sweep, { ...abutment, max: [2.8, 1.2, 0.8] }), 0.20000000000000018);
  assert.throws(() => fixedAxisSweepBounds({ positions: [0, 1], pivot: [0, 0, 0], axis: 0, from: 0, to: 0.8 }), /XYZ/);
});
