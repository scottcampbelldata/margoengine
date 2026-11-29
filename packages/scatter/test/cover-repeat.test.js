// KB-SCATTER-COVERREPEAT1: GrassScatter's covered rings blended each blade's coverage by over, and NVIDIA blends
// fragments that overlap within one draw at 4x MSAA differently from render to render (KB5700f), so a 4x shot of a
// meadow did not repeat (Above the Treeline: 14 to 75 pixels one level apart between two renders, all in the grass).
// On a multisampled target a covered colour part now takes alpha to coverage, unblended; on one sample it blends as
// before. The GPU proofs are grass-repeat.browser.mjs (four loads of a meadow at 4x and 1x draw the same bits) and
// the `grass` case of repeat.browser.mjs (frame to frame).
import test from 'node:test';
import assert from 'node:assert/strict';

const { coverState, coverBlend, coverVeil } = await import('../src/cover.ts');

test('a covered colour part blends by over on one sample and takes alpha to coverage on more, writing no depth', () => {
  assert.deepEqual(coverState(true, false, false, 1), { blend: coverBlend, alphaToCoverage: false, depthWrite: false });
  for (const samples of [2, 4, 8])
    assert.deepEqual(
      coverState(true, false, false, samples),
      { alphaToCoverage: true, depthWrite: false },
      `${samples}`,
    );
});

test('the coverage-depth stage, the veil and opaque parts are as before at every sample count', () => {
  for (const samples of [1, 4]) {
    // Coverage-depth stage: no blend, writes depth (its colour is kept out by writeMask 0).
    assert.deepEqual(coverState(true, true, false, samples), { alphaToCoverage: false, depthWrite: true });
    // Ambient veil: its blend only takes light out, writing no depth.
    assert.deepEqual(coverState(true, false, true, samples), {
      blend: coverVeil,
      alphaToCoverage: false,
      depthWrite: false,
    });
    // Opaque parts ('opaque', 'body').
    assert.deepEqual(coverState(false, false, false, samples), { alphaToCoverage: false, depthWrite: true });
  }
});

test('index.ts takes every colour pipeline blend, coverage and depth write from coverState', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.match(source, /state = coverState\(cover, depth, !!veil, count\)/);
  assert.match(source, /samples = \(soft && count > 1\) \|\| state\.alphaToCoverage/);
  assert.match(source, /depthWriteEnabled: state\.depthWrite/);
  assert.doesNotMatch(source, /coverBlend|coverVeil/, 'no blend state chosen outside coverState');
});
