// The 1944 Fauld places' felled trees, baked (packages/scenes/src/fauld-felled-data.ts, tools/shot/fauld-felled.mjs):
// every tree the blast felled within the ground load's grid, where it came to rest through the physics. The scene lies
// them as baked, so a shot seeks to them exactly; a tree the bake lacks is settled at load.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fauldFelledPoses } from '../dist/fauld-blast.js';
import { FAULD_FELLED } from '../src/fauld-felled-data.ts';

test('the baked felled trees decode to one pose each, lying where they stood, within the grid', () => {
  const poses = fauldFelledPoses(FAULD_FELLED);
  assert.ok(poses.length > 100, `${poses.length} felled trees`);
  assert.equal(new Set(poses.map((p) => p.key)).size, poses.length, 'one pose a record');
  for (const p of poses) {
    const [x, z] = p.key.split(',').map(Number),
      [qx, qy, qz, qw] = p.rotation;
    assert.ok([...p.position, ...p.rotation].every(Number.isFinite));
    assert.ok(Math.abs(Math.hypot(qx, qy, qz, qw) - 1) < 1e-4, 'a unit turn');
    // Lying: the stem's axis (the standing up) turned at least 60 degrees down.
    assert.ok(1 - 2 * (qx * qx + qz * qz) < 0.5, `${p.key} lies down`);
    // Within its reach of where it stood; or, near the crater, thrown downwind, away from the releases.
    const dx = p.position[0] - x,
      dz = p.position[2] - z,
      moved = Math.hypot(dx, dz),
      from = [
        [-40, 10],
        [55, -15],
      ].map(([rx, rz]) => (dx * (x - rx) + dz * (z - rz)) / (moved * Math.hypot(x - rx, z - rz)));
    assert.ok(
      moved < 40 || Math.max(...from) > 0.85,
      `${p.key} came to rest near its stump or was thrown away from the blast`,
    );
    // On the ground (the land round Fauld stands above 60 m), never fallen through it.
    assert.ok(p.position[1] > 60, `${p.key} at ${p.position[1]} m`);
    assert.ok(Math.abs(x) <= 1500 && Math.abs(z) <= 1500);
  }
  assert.deepEqual(fauldFelledPoses({ keys: '', poses: '' }), []);
  assert.throws(() => fauldFelledPoses({ keys: 'a;b', poses: 'AAAA' }), RangeError);
});
