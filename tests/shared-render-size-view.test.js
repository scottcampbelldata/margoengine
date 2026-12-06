import assert from 'node:assert/strict';
import test from 'node:test';
import { renderSizeView } from '../packages/shared/render-size-view.js';

const canvas = [1920, 1080], size = [960, 540];
const full = (extra = {}) => ({ count: 1, viewport: [0, 0, 1920, 1080], scissor: [0, 0, 1920, 1080], ...extra });
test('no view is a plain frame', () => {
  assert.equal(renderSizeView(undefined, canvas, size, 'm'), undefined);
});
test('one full-canvas view shrinks to the render size, viewport and scissor alike', () => {
  const v = renderSizeView(full(), canvas, size);
  assert.deepEqual(v.viewport, [0, 0, 960, 540]);
  assert.deepEqual(v.scissor, [0, 0, 960, 540]);
  assert.equal(v.count, 1);
  const noScissor = renderSizeView({ count: 1, viewport: undefined }, canvas, size);
  assert.deepEqual(noScissor.viewport, [0, 0, 960, 540]);
  assert.equal(noScissor.scissor, undefined);
});
test('several views, a partial rectangle or a view into a target is refused with the message, or null without one', () => {
  for (const view of [full({ count: 2 }), full({ viewport: [0, 0, 960, 1080] }), full({ scissor: [10, 0, 1910, 1080] }), full({ target: {} })]) {
    assert.throws(() => renderSizeView(view, canvas, size, 'upscaling needs one full view'), (e) => e.code === 'unsupported' && /upscaling needs one full view/.test(e.message));
    assert.equal(renderSizeView(view, canvas, size), null);
  }
});
