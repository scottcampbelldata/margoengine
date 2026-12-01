import assert from 'node:assert/strict';
import test from 'node:test';
import { storyClockFaults } from '../tools/shot/story-clock.mjs';

test('storyClockFaults: a cut that only moves on has none', () => {
  assert.deepEqual(storyClockFaults([[0, 4, 'B3'], [4, 9, 'A1'], [9, 15, 'B2'], [20, 26]]), []);
});

test('storyClockFaults: every camera restarting its window replays the story (preview-02 cold open)', () => {
  const faults = storyClockFaults([[3, 7.25, 'B3'], [0, 4.25], [0, 4.75, 'B2'], [0, 4.75, 'A2c']]);
  assert.equal(faults.length, 3);
  assert.match(faults[0], /span 1 \(story\): starts at 0, before 7\.25 where span 0 \(B3\) ended/);
});

test('storyClockFaults: a flashback may step back; an overlap may repeat the last span but not go before it', () => {
  assert.deepEqual(storyClockFaults([[10, 14, 'A1'], [2, 5, 'B1', { flashback: true }]]), []);
  assert.deepEqual(storyClockFaults([[10, 14, 'A1'], [13, 17, 'A2', { overlap: true }]]), []);
  assert.equal(storyClockFaults([[10, 14, 'A1'], [9, 12, 'A2', { overlap: true }]]).length, 1);
});

test('storyClockFaults: a span that does not run forward is an error', () => {
  assert.throws(() => storyClockFaults([[4, 4, 'A1']]), TypeError);
});

test('storyClockFaults: timeless and placeholder spans are passed over; the next is held to the last story span', () => {
  const spans = [[10, 14, 'A1'], [1000, 1005, 'B11', { timeless: true }], [3, 8, 'A2c', { placeholder: true }], [14, 18, 'A2']];
  assert.deepEqual(storyClockFaults(spans), []);
  assert.equal(storyClockFaults([[10, 14, 'A1'], [1000, 1005, 'B11', { timeless: true }], [12, 16, 'A2']]).length, 1);
});
