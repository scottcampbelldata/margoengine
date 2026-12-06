// Painted lettering on a panel (`@margoengine/text/lettering`): the glyphs lie on the panel a paint film above it,
// face outward, stay inside it, and a name too long for its board is condensed (or refused on request).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { letterPanel } from '../dist/lettering.js';

const font = readFileSync(new URL('./fixtures/fonts/SourceSans3-Regular.ttf', import.meta.url));
// A letterboard on a car's +z side: 4 m long along +x, 0.3 m tall, its lower-left corner at (-2, 3, 1.5).
const board = { origin: [-2, 3, 1.5], u: [4, 0, 0], v: [0, 0.3, 0] };

test('letterPanel lays front-facing glyphs a paint film above the panel and inside it', () => {
  const l = letterPanel('CENTRAL PACIFIC', board, { font, height: 0.2 });
  assert.ok(l.indices.length > 300, 'glyph triangles');
  assert.equal(l.condensed, 1);
  for (let i = 0; i < l.positions.length; i += 3) {
    assert.ok(Math.abs(l.positions[i + 2] - 1.5008) < 1e-6, 'a paint film off the panel');
    assert.ok(l.positions[i] >= -2 && l.positions[i] <= 2, 'inside the board along u');
    assert.ok(l.positions[i + 1] >= 3 && l.positions[i + 1] <= 3.3, 'inside the board along v');
    assert.deepEqual([...l.normals.subarray(i, i + 3)], [0, 0, 1]);
  }
  // Every triangle winds to face outward (+z).
  for (let t = 0; t < l.indices.length; t += 3) {
    const [a, b, c] = [l.indices[t], l.indices[t + 1], l.indices[t + 2]].map((k) =>
      l.positions.subarray(k * 3, k * 3 + 3),
    );
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    assert.ok(cross >= -1e-9, 'outward winding');
  }
  // Centred: equal gaps left and right.
  let lo = Infinity,
    hi = -Infinity;
  for (let i = 0; i < l.positions.length; i += 3)
    (lo = Math.min(lo, l.positions[i])), (hi = Math.max(hi, l.positions[i]));
  assert.ok(Math.abs(lo + 2 - (2 - hi)) < 1e-4);
});

test('letterPanel condenses a name too long for its board, or refuses it with fit: error', () => {
  const short = { ...board, u: [1, 0, 0] };
  const l = letterPanel('CENTRAL PACIFIC', short, { font, height: 0.2 });
  assert.ok(l.condensed < 1 && l.condensed > 0.2);
  assert.ok(Math.abs(l.width - 0.9) < 1e-6, 'fills the board less its margins');
  assert.throws(() => letterPanel('CENTRAL PACIFIC', short, { font, height: 0.2, fit: 'error' }), RangeError);
});

test('letterPanel refuses bad input by name', () => {
  assert.throws(() => letterPanel('A', board, {}), TypeError);
  assert.throws(() => letterPanel('A', { origin: [0, 0, 0], u: [1, 0, 0], v: [1, 1, 0] }, { font }), /right angles/);
  assert.throws(() => letterPanel('A', board, { font, height: 0.5 }), /taller/);
  assert.throws(() => letterPanel('A\nB', board, { font }), /one line/);
  assert.equal(letterPanel('   ', board, { font }).indices.length, 0);
});
