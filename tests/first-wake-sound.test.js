// First Wake's sound cues cover the whole re-timed film: re-timing it to the physics ship stretched the dock and
// channel shots, and the harbour bed, as authored, then ended 45 s before the underwater pass.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cues, recordingSeconds } from '../examples/first-wake/sound-cues.js';
import { duration, underwaterPass } from '../examples/first-wake/timeline.js';

test('First Wake: the sound cues leave no silence from the first frame to the last', () => {
  const spans = cues.map(([, { at, length }]) => [at, at + length]).sort((a, b) => a[0] - b[0]);
  let reached = 0;
  for (const [from, to] of spans) {
    assert.ok(from <= reached, `silence from ${reached.toFixed(2)} s to ${from.toFixed(2)} s`);
    reached = Math.max(reached, to);
  }
  assert.ok(reached >= duration, `silence after ${reached} s of ${duration}`);
});

test('First Wake: a bed runs from the dock to the underwater pass, and no recording plays a section twice', () => {
  const beds = cues
    .filter(([name]) => name === 'harbor' || name === 'boardwalk')
    .map(([, c]) => [c.at, c.at + c.length]);
  const late = beds.reduce((most, [, to]) => Math.max(most, to), 0);
  assert.ok(late >= underwaterPass.start, `the bed ends at ${late} s, the pass starts at ${underwaterPass.start} s`);
  const used = new Map();
  for (const [name, { offset, length }] of cues) {
    assert.ok(offset >= (used.get(name) ?? 0), `${name} replays from ${offset} s`);
    assert.ok(offset + length <= recordingSeconds[name] + 1e-9, `${name} runs past its ${recordingSeconds[name]} s`);
    used.set(name, offset + length);
  }
});
