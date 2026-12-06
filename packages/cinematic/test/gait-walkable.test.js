// The walker's ground from the loaded meshes' triangles (walkableGround): a carriage floor under a roof, an entrance
// step down to a platform and open ground past it, walked as modelled (Last Train's station walk hand-modelled the
// floor and its two steps, audit 2026-12-01 item 4). The eye stays 0.936 of stature over the surface under it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GaitCamera, walkableGround } from '../dist/gait.js';

// A level quad from (x0, z0) to (x1, z1) at height y, two triangles.
const quad = (x0, z0, x1, z1, y) => ({
  positions: [x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1],
  indices: [0, 1, 2, 0, 2, 3],
});
// A carriage 2.6 m wide (x 0 to 2.6), its floor at 1.05 under a roof at 3.6, its step at 0.62 beyond its side (x 2.6
// to 2.9), then a platform at 0.35 (x 2.9 to 8).
const car = [
  quad(0, -8, 2.6, 8, 1.05),
  quad(0, -8, 2.6, 8, 3.6),
  quad(2.6, -1, 2.9, 1, 0.62),
  quad(2.9, -8, 8, 8, 0.35),
];

test('walkableGround: the floor under a roof is the floor, and a walk steps down the step to the platform', () => {
  const ground = walkableGround(car, { start: 1.05 });
  assert.equal(ground(1, 0), 1.05);
  assert.equal(ground(1, 0, 1.05), 1.05);
  assert.equal(ground(2.7, 0, 1.05), 0.62);
  assert.equal(ground(5, 0, 0.62), 0.35);
  // From the platform the step is in reach, and from the step the floor, never the roof.
  assert.equal(ground(2.7, 0, 0.35), 0.62);
  assert.equal(ground(1, 0, 0.62), 1.05);
  const walk = new GaitCamera({
    path: [
      [1, 0],
      [6, 0],
    ],
    ground,
    speed: 1.1,
    stature: 1.72,
    seed: 2,
  });
  const eye = 0.936 * 1.72;
  assert.ok(Math.abs(walk.at(0).position[1] - (1.05 + eye)) < 0.05, `starts with the eye ${walk.at(0).position[1]}`);
  const end = walk.at(walk.duration + 2).position[1];
  assert.ok(Math.abs(end - (0.35 + eye)) < 0.05, `ends with the eye ${end} over the platform`);
  // Never higher than over the floor (the roof is never the ground), never lower than over the platform.
  for (let u = 0; u <= walk.duration; u += 0.1) {
    const y = walk.at(u).position[1];
    assert.ok(y < 1.05 + eye + 0.06 && y > 0.35 + eye - 0.06, `eye ${y} at ${u} s`);
  }
});

test('walkableGround: open ground past the meshes takes the fallback; without one it is an error', () => {
  const ground = walkableGround(car, { fallback: () => 0.1 });
  assert.equal(ground(20, 0, 0.35), 0.1);
  assert.throws(() => walkableGround(car)(20, 0, 0.35), RangeError);
  assert.throws(() => walkableGround([]), RangeError);
  assert.throws(() => walkableGround([{ positions: [0, 0, 0], indices: [0, 0] }]), RangeError);
});

test('walkableGround: a wall is not walked on', () => {
  // A vertical wall at x 1 from y 0 to 2 beside a floor at 0.
  const wall = { positions: [1, 0, -1, 1, 0, 1, 1, 2, 1, 1, 2, -1], indices: [0, 1, 2, 0, 2, 3] };
  assert.equal(walkableGround([quad(-2, -2, 2, 2, 0), wall])(1, 0, 0), 0);
});

test('postureEye: a seated passenger sees from the seat plus 0.458 of stature (ANSUR II), standing from 0.936', async () => {
  const { postureEye } = await import('../dist/gait.js');
  assert.ok(Math.abs(postureEye({ posture: 'seated', stature: 1.72, seat: 0.38 }) - 1.168) < 1e-3);
  assert.ok(Math.abs(postureEye({ stature: 1.72 }) - 1.61) < 1e-2);
  // A seated eye lies in 1.15 to 1.25 m on a train bench of 0.38 to 0.45 m for 1.65 to 1.80 m adults.
  for (const stature of [1.65, 1.72, 1.8])
    for (const seat of [0.38, 0.45]) {
      const eye = postureEye({ posture: 'seated', stature, seat });
      assert.ok(eye > 1.1 && eye < 1.28, `${stature} on ${seat}: ${eye}`);
    }
  assert.throws(() => postureEye({ posture: 'lying' }), RangeError);
  assert.throws(() => postureEye({ stature: 3 }), RangeError);
});
