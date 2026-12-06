import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDitherRange, ditherRank, ditherWGSL } from '../packages/shared/screen-door.js';

test('a coverage interval inside 0..1 with lower at most upper passes; anything else is refused, never clamped', () => {
  for (const ok of [[0, 1], [0.2, 0.2], [0, 0.5]]) assert.doesNotThrow(() => checkDitherRange(ok));
  for (const bad of [[0.5, 0.2], [-0.1, 0.5], [0, 1.1], [0], [0, 0.5, 1], [NaN, 1], [0, Infinity]])
    assert.throws(() => checkDitherRange(bad), { name: 'RangeError', message: /0 <= lower <= upper <= 1/ });
});
test('the rank is a 4 by 4 ordered Bayer matrix: each of 0..15 once in a tile, repeating every 4 pixels', () => {
  const ranks = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) ranks.push(ditherRank(x, y));
  assert.deepEqual([...ranks].sort((a, b) => a - b), Array.from({ length: 16 }, (_, i) => i));
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) assert.equal(ditherRank(x, y), ditherRank(x % 4, y % 4));
  assert.equal(ditherRank(0.9, 0.9), ditherRank(0, 0), 'fractional coordinates floor to their pixel');
  assert.equal(ditherRank(0, 0), 0);
});
test('an ordered matrix spreads coverage: each aligned 2 by 2 block holds four different ranks, one in each residue mod 4 pair', () => {
  const residues = new Set();
  for (const [x, y] of [[0, 0], [2, 0], [0, 2], [2, 2]]) {
    const block = [ditherRank(x, y), ditherRank(x + 1, y), ditherRank(x, y + 1), ditherRank(x + 1, y + 1)];
    assert.equal(new Set(block).size, 4);
    residues.add(block[0] % 4);
    assert.equal(new Set(block.map((r) => r % 4)).size, 1, 'the four ranks of one block share a residue mod 4');
  }
  assert.equal(residues.size, 4, 'the four blocks take the four residues');
});

test('the WGSL carries the same formula as the CPU rank', () => {
  assert.match(ditherWGSL, /fn margoDitherRank\(p:vec2f\)->u32/);
  assert.match(ditherWGSL, /4u\*\(2u\*\(\(x&1u\)\^\(y&1u\)\)\+\(y&1u\)\)\+2u\*\(\(\(x>>1u\)&1u\)\^\(\(y>>1u\)&1u\)\)\+\(\(y>>1u\)&1u\)/);
});
