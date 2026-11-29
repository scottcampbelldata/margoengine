// KB-DOF-CAPSCALE1: DOF's blur scale follows the view's height but its maxRadius cap was in pixels, so a canvas twice
// as tall (a 2x supersampled shot) kept half the near blur of a 1x one wherever the cap bit: Above the Treeline's
// meadow cap of 2.9 px stopped at 1.45 output pixels at 2x. The cap now holds at referenceHeight (default 1080) and
// scales with the view, so cap over CoC scale is one number at every canvas size.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DOF } from '../dist/index.js';
import { gpuHarness } from '../../../tests/support/postfx-gpu.js';

const frame = (options, viewport) => {
  const h = gpuHarness(),
    dof = DOF.attach(h.engine, { focalDistance: 5, focalLength: 0.05, aperture: 2, ...options });
  if (viewport) {
    h.context.view = { id: 'v', camera: h.context.camera, viewport, index: 0, count: 2 };
    const begin = h.context.encoder.beginRenderPass;
    h.context.encoder.beginRenderPass = (d) => ({ ...begin(d), setViewport() {}, setScissorRect() {} });
  }
  h.frame();
  const out = { cap: h.writes[3], scale: h.writes[6], compute: h.counts.compute };
  dof.dispose();
  return out;
};

test('the cap is maxRadius at referenceHeight and scales with the view height, as the CoC scale does', () => {
  // The harness view is 96 px tall.
  const close = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-5 * Math.max(1, b), `${what}: ${a} against ${b}`);
  close(frame({ maxRadius: 16 }).cap, (16 * 96) / 1080, 'default reference 1080');
  close(frame({ maxRadius: 16, referenceHeight: 96 }).cap, 16, 'at its reference height');
  close(frame({ maxRadius: 16, referenceHeight: 48 }).cap, 32, 'a view twice the reference');
  // A view half as tall halves both the CoC scale and the cap, so the blur is the same share of the frame.
  const full = frame({ maxRadius: 8, referenceHeight: 96 }),
    half = frame({ maxRadius: 8, referenceHeight: 96 }, [0, 0, 128, 48]);
  close(half.cap, full.cap / 2, 'half-height view, half the cap');
  close(half.cap / half.scale, full.cap / full.scale, 'cap over CoC scale');
});

test('a scaled cap stops at 128 px, and the near chain dispatches only the levels the cap reads', () => {
  assert.equal(frame({ maxRadius: 32, referenceHeight: 12 }).cap, 128);
  assert.throws(() => new DOF({ referenceHeight: 0 }), RangeError);
  assert.throws(() => new DOF({ referenceHeight: Number.NaN }), RangeError);
  // CoC, near level 0 and three levels above, far blocks, bokeh: 7 compute passes up to a 62 px cap, as before; a
  // 128 px cap reads two levels more.
  assert.equal(frame({ maxRadius: 32, referenceHeight: 96 }).compute, 7);
  assert.equal(frame({ maxRadius: 32, referenceHeight: 24 }).compute, 9);
});
