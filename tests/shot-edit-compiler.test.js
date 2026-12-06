// The edit compiler (tools/shot/edit-compiler.mjs) on a small plan of its own: whole frames, each chapter's story clock
// only moving on, a timeless shot passed over, a camera never shown twice at one moment.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compileCut, editFile } from '../tools/shot/edit-compiler.mjs';
import { frameFaults } from '../tools/shot/cut-frames.mjs';
import { storyClockFaults } from '../tools/shot/story-clock.mjs';

const WINDOWS = { bridge: [0, 40], sky: [1000, 1600] };
const plan = {
  fps: 24,
  chapters: [
    {
      name: 'One',
      rows: [
        [1, ['W', 'P', 'W']],
        [2, ['P*2', 'S']],
      ],
    },
    { name: 'Two', lead: 'W', rows: [[3, ['P', 'W']]] },
  ],
  slotOf: (cue) => [7.3, 9.1, 8.6][cue - 1],
  lead: 0.4,
  cardLead: 5,
  parse: (text) => {
    const [camera, w] = text.split('*');
    return { kind: 'film', camera, window: null, weight: w ? Number(w) : 1 };
  },
  windowOf: ({ camera }) => {
    const name = camera === 'S' ? 'sky' : 'bridge';
    return { name, key: `${camera}:${name}`, range: WINDOWS[name] };
  },
  timeless: (name) => name === 'sky',
  footageId: () => 'none',
  footage: 'test-film',
};

test('compileCut: whole frames, a forward story in each chapter, the timeless shot marked', () => {
  const cut = compileCut(plan);
  for (const ch of cut.chapters) assert.deepEqual(storyClockFaults(ch.spans), [], ch.name);
  assert.deepEqual(
    frameFaults(
      cut.pieces.flatMap((p) => [p.from, p.to]),
      24,
    ),
    [],
  );
  const sky = cut.chapters[0].spans.find(([, , c]) => c === 'S');
  assert.deepEqual(sky[3], { timeless: true });
  assert.ok(sky[0] >= 1000);
  // No camera shows one moment twice.
  for (const camera of ['W', 'P']) {
    const own = cut.chapters.flatMap((c) => c.spans.filter(([, , x]) => x === camera)).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < own.length; i++) assert.ok(own[i][0] >= own[i - 1][1] - 1e-9, camera);
  }
  assert.equal(cut.narration.length, 3);
  assert.equal(editFile(cut, { name: 'test' }).cut, 'test');
});

test('compileCut: a camera with no story time left in its window is an error', () => {
  assert.throws(() => compileCut({ ...plan, slotOf: () => 30 }), RangeError);
  assert.throws(() => compileCut({ chapters: [] }), TypeError);
});
