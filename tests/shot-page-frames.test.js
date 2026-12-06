// tools/shot/page-frames.mjs and page-shot.mjs: the parts that need no browser. Moved from Last Train's frame, graphics
// and footage scripts (2026-12-02, engine first); any page that follows the shot contract uses them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { texelBytes } from '../tools/shot/page-frames.mjs';
import { PAGE_HOOKS, pageShotFile } from '../tools/shot/page-shot.mjs';

test('texelBytes counts a texel of each texture format a page makes', () => {
  const expected = {
    'bc1-rgba-unorm': 0.5,
    'bc4-r-unorm': 0.5,
    'bc7-rgba-unorm-srgb': 1,
    'astc-4x4-unorm': 1,
    rgba32float: 16,
    rg32float: 8,
    r32float: 4,
    rgba16float: 8,
    rg16float: 4,
    r16float: 2,
    r16uint: 2,
    r8unorm: 1,
    rg8unorm: 2,
    stencil8: 1,
    rgba8unorm: 4,
    'bgra8unorm-srgb': 4,
    depth24plus: 4,
  };
  for (const [format, bytes] of Object.entries(expected)) assert.equal(texelBytes(format), bytes, format);
});

test('pageShotFile writes a master or a draft shot of any page, with probes in the middle and at the end', () => {
  const master = pageShotFile({
    id: 'harbour-pan',
    path: 'examples/harbour/index.html',
    query: { capture: 1 },
    seconds: 12,
  });
  assert.deepEqual(master.shot.size, [3840, 2160]);
  assert.equal(master.shot.subframes, 8);
  assert.equal(master.shot.supersample, 2);
  assert.deepEqual(master.shot.probes, { middle: 6, end: 11 });
  assert.deepEqual(master.shot.page, { path: 'examples/harbour/index.html', query: { capture: 1 }, ...PAGE_HOOKS });
  const draft = pageShotFile({
    id: 'harbour-pan-draft',
    path: 'p.html',
    seconds: 5,
    draft: true,
    warmup: 240,
    seed: 9,
  });
  assert.deepEqual(
    [draft.shot.size, draft.shot.subframes, draft.shot.supersample, draft.shot.warmup, draft.shot.seed],
    [[1920, 1080], 1, 1, 240, 9],
  );
  assert.throws(() => pageShotFile({ id: 'Bad Name', path: 'p.html', seconds: 1 }), /lower-case name/);
  assert.throws(() => pageShotFile({ id: 'a', path: 'p.html', seconds: 0 }), /above 0/);
});
