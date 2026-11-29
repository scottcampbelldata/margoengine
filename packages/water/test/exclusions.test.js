import assert from 'node:assert/strict';
import test from 'node:test';
import { WaterExclusions } from '@margoengine/water/exclusions';

const surface = { name: 'hull-sea', onDispose: () => () => {} };
const volume = { halfSize: [2, 0.7, 1], planes: [[0, 0, 2, 1]] };

test('WaterExclusions gives each moved and rolled hull a bounded dry interior', () => {
  const volumes = [structuredClone(volume), { halfSize: [1, 0.5, 1], position: [0, 0, 5] }];
  const effect = new WaterExclusions({ surface, volumes });
  assert.equal(effect.contains([0, 0, 0.5]), true, 'the cutting plane includes its boundary');
  assert.equal(effect.contains([0, 0, 0.5001]), false);
  assert.equal(effect.contains([0, -0.71, 0]), false, 'water can still exist under the interior');
  assert.equal(effect.contains([0, 0, 5]), true);
  volumes[0].halfSize[0] = 0.1;
  volumes[0].planes[0][3] = 999;
  assert.equal(effect.contains([1, 0, 0]), true, 'construction copies authoring data');
  assert.equal(effect.contains([0, 0, 0.6]), false);

  // Roll by 90 degrees about local Z and translate; a local +X displacement now points world +Y.
  effect.setPose(0, [8, 1, 0], [0, 0, 2, 2]);
  assert.equal(effect.contains([8, 2.9, 0]), true);
  assert.equal(effect.contains([8.8, 1, 0]), false);
  assert.equal(effect.contains([8, 2.9, 0.6]), false);
  assert.equal(effect.contains([0, 0, 0]), false);
  assert.equal(effect.contains([0, 0, 5]), true, 'moving one volume keeps the other fixed');
  effect.setPose(0, [0, 0, 0]);
  assert.equal(effect.contains([0, 0, 0.5]), true, 'rewinding the pose restores the initial bounds');
  effect.dispose();
});

test('WaterExclusions rejects malformed geometry and keeps rejected poses atomic', () => {
  const coded = { name: 'MargoError', code: 'unsupported' };
  const open = (value) => new WaterExclusions({ surface, volumes: [value] });
  for (const badSize of [[0, 1, 1], [1, Infinity, 1], [1, -1, 1], ['1', 1, 1], new Array(3)])
    assert.throws(() => open({ halfSize: badSize }), { ...coded, message: /give three positive half-extents/ });
  for (const badPlane of [[0, 0, 0, 1], [0, 0, 1, -1], [0, 0, 1, 0], [1, 0, 0, Infinity], null])
    assert.throws(() => open({ ...volume, planes: [badPlane] }), coded);
  assert.throws(() => new WaterExclusions({ surface, volumes: [] }), { ...coded, message: /one to eight/ });
  assert.throws(() => new WaterExclusions({ volumes: [volume] }), { name: 'MargoError', code: 'state' });
  const effect = open(volume);
  assert.throws(() => effect.setPose(0, [3, 2, 1], [0, 0, 0, 0]), { ...coded, message: /nonzero XYZW/ });
  assert.throws(() => effect.setPose(0, [1e100, 0, 0]), { ...coded, message: /supply XYZ metres/ });
  assert.throws(() => effect.setPose(9, [0, 0, 0]), { ...coded, message: /zero-based index/ });
  assert.equal(effect.contains([0, 0, 0]), true);
  assert.equal(effect.contains([3, 2, 1]), false);
  effect[Symbol.dispose]();
  assert.throws(() => effect.contains([0, 0, 0]), { name: 'MargoError', code: 'disposed' });
});
