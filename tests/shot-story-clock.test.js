import assert from 'node:assert/strict';
import test from 'node:test';
import { storyClockFaults } from '../tools/shot/story-clock.mjs';

test('storyClockFaults: a cut that only moves on has none', () => {
  assert.deepEqual(
    storyClockFaults([
      [0, 4, 'B3'],
      [4, 9, 'A1'],
      [9, 15, 'B2'],
      [20, 26],
    ]),
    [],
  );
});

test('storyClockFaults: every camera restarting its window replays the story (preview-02 cold open)', () => {
  const faults = storyClockFaults([
    [3, 7.25, 'B3'],
    [0, 4.25],
    [0, 4.75, 'B2'],
    [0, 4.75, 'A2c'],
  ]);
  assert.equal(faults.length, 3);
  assert.match(faults[0], /span 1 \(story\): starts at 0, before 7\.25 where span 0 \(B3\) ended/);
});

test('storyClockFaults: a flashback may step back; an overlap may repeat the last span but not go before it', () => {
  assert.deepEqual(
    storyClockFaults([
      [10, 14, 'A1'],
      [2, 5, 'B1', { flashback: true }],
    ]),
    [],
  );
  assert.deepEqual(
    storyClockFaults([
      [10, 14, 'A1'],
      [13, 17, 'A2', { overlap: true }],
    ]),
    [],
  );
  assert.equal(
    storyClockFaults([
      [10, 14, 'A1'],
      [9, 12, 'A2', { overlap: true }],
    ]).length,
    1,
  );
});

test('storyClockFaults: a span that does not run forward is an error', () => {
  assert.throws(() => storyClockFaults([[4, 4, 'A1']]), TypeError);
});

test('storyClockFaults: timeless and placeholder spans are passed over; the next is held to the last story span', () => {
  const spans = [
    [10, 14, 'A1'],
    [1000, 1005, 'B11', { timeless: true }],
    [3, 8, 'A2c', { placeholder: true }],
    [14, 18, 'A2'],
  ];
  assert.deepEqual(storyClockFaults(spans), []);
  assert.equal(
    storyClockFaults([
      [10, 14, 'A1'],
      [1000, 1005, 'B11', { timeless: true }],
      [12, 16, 'A2'],
    ]).length,
    1,
  );
});

import { cutSeconds, editCards, editSegments, footageSpans, spanAt } from '../tools/shot/story-clock.mjs';

const CUT = [
  [3, 8, 'B3'],
  [20, 24],
  [40, 46, 'A9'],
];

test('spanAt plays a cut: story time, camera and seconds into the span; it holds the end; no cut is the story itself', () => {
  assert.deepEqual(spanAt(CUT, 0), { time: 3, camera: 'B3', u: 0 });
  assert.deepEqual(spanAt(CUT, 6.5), { time: 21.5, camera: null, u: 1.5 });
  assert.deepEqual(spanAt(CUT, 9), { time: 40, camera: 'A9', u: 0 });
  assert.deepEqual(spanAt(CUT, 99), { time: 46, camera: 'A9', u: 6 });
  assert.deepEqual(spanAt(null, 12.5), { time: 12.5, camera: null, u: 12.5 });
  assert.equal(cutSeconds(CUT), 15);
});

// A production of two numbered parts and a shot library, with no film's data in it.
const SHOW = {
  prefix: 'show',
  cuts: { teaser: [[0, 4, 'wide']], 'ep-0': [[0, 5]], 'ep-1': [[10, 13, 'close']], 'ep-10': [[30, 32]] },
  cards: { 'ep-1': [{ card: 'title', from: 1, to: 2 }] },
  library: [
    { name: 'dawn', from: 0, to: 10 },
    { name: 'dusk', from: 10, to: 30 },
  ],
};

test('footageSpans: a cut, numbered parts in number order, a library shot, the whole story, or not this production', () => {
  assert.deepEqual(footageSpans('show-teaser', SHOW), { spans: [[0, 4, 'wide']], cards: [] });
  const ep = footageSpans('show-ep', SHOW);
  assert.deepEqual(ep.spans, [
    [0, 5],
    [10, 13, 'close'],
    [30, 32],
  ]);
  assert.deepEqual(ep.cards, [{ card: 'title', from: 6, to: 7 }]);
  assert.deepEqual(footageSpans('show-dusk', SHOW), { spans: [[10, 30]], cards: [] });
  assert.deepEqual(footageSpans('show', SHOW), { spans: [[0, 30]], cards: [] });
  assert.equal(footageSpans('show-c1-map', SHOW), null);
  assert.equal(footageSpans('other-teaser', SHOW), null);
});

test('editSegments splits footage at its cut spans and keeps other footage whole; editCards moves cards into the edit', () => {
  const edit = {
    seconds: 9,
    picture: [
      { footage: 'show-ep', from: 3, to: 7 },
      { footage: 'show-c1-map', from: 2, to: 5 },
      { footage: 'show-teaser', from: 0, to: 2 },
    ],
  };
  assert.deepEqual(editSegments(edit, SHOW), [
    { at: 0, length: 2, kind: 'film', footage: 'show-ep', story: 3, camera: null, u: 3 },
    { at: 2, length: 2, kind: 'film', footage: 'show-ep', story: 10, camera: 'close', u: 0 },
    { at: 4, length: 3, kind: 'graphic', footage: 'show-c1-map', from: 2 },
    { at: 7, length: 2, kind: 'film', footage: 'show-teaser', story: 0, camera: 'wide', u: 0 },
  ]);
  assert.deepEqual(editCards(edit, SHOW), [{ card: 'title', from: 3, to: 4 }]);
  assert.deepEqual(editCards({ ...edit, cards: [{ card: 'end', from: 8, to: 9 }] }, SHOW), [
    { card: 'end', from: 8, to: 9 },
  ]);
  assert.throws(() => editSegments({ ...edit, seconds: 10 }, SHOW), RangeError);
});
