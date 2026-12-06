import assert from 'node:assert/strict';
import test from 'node:test';
import { frameFaults, splitFrames, toFrames } from '../tools/shot/cut-frames.mjs';

test('splitFrames: whole frames by weight that sum to the total', () => {
  assert.deepEqual(splitFrames(2764, [1, 1, 1]), [921, 921, 922]);
  assert.deepEqual(splitFrames(100, [3, 1]), [75, 25]);
  for (const frames of [0, 1, 7, 2763, 2764])
    assert.equal(
      splitFrames(frames, [1, 2, 3, 0.5]).reduce((a, b) => a + b, 0),
      frames,
    );
  assert.throws(() => splitFrames(10.5, [1]), RangeError);
  assert.throws(() => splitFrames(10, [1, 0]), RangeError);
});

test('frameFaults: millisecond seconds off the frame grid are named (Last Train full-6: 115.167 s at 24 fps)', () => {
  assert.equal(toFrames(115.167, 24), 2764);
  assert.equal(frameFaults([115.167], 24).length, 1);
  assert.deepEqual(frameFaults([2764 / 24, 4.25, 0], 24), []);
  assert.deepEqual(frameFaults([4.25], 25, () => 'piece').length, 1);
});
