// Clip caps on WebGPU: the cap of a clipped closed box covers exactly its cross-section, follows a moved plane, shares
// its stencil bit with a second cap, and an open mesh is refused with a coded error.
import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';
const browser = await openBrowser({ startPath: '/packages/materials/test/clip-caps-check.html', port: 5213 });
const snap = async () => decodePNG(await browser.page.locator('canvas').screenshot());
const call = (name, ...args) => browser.page.evaluate(([n, a]) => window.check[n](...a), [name, args]);
const ok = (r) => {
  assert.equal(r.validation, null);
  assert.deepEqual(r.errors, []);
};
const W = 640,
  H = 480;
// Pixels per metre on a plane square to the view at `depth` m, 60 degree vertical view.
const scale = (depth) => H / (2 * Math.tan(Math.PI / 6) * depth);
const colour = (im, i) => [im.data[i * 4], im.data[i * 4 + 1], im.data[i * 4 + 2]];
const is = (c, rgb) => c.every((v, k) => Math.abs(v - rgb[k]) <= 2);
/**
 * Compares the pixels of colour `rgb` with the projected rectangle y in [y0, y1], z in [z0, z1] at `depth`: every pixel
 * whose centre lies more than 1.5 px inside is that colour, none more than 1.5 px outside is, and the count equals the
 * rectangle's area in pixels to within half its perimeter's pixels' coverage error (an edge pixel is in or out whole).
 */
function rectangle(im, rgb, depth, [y0, y1], [z0, z1], label) {
  const k = scale(depth),
    // The camera looks down -x with y up, so screen right is -z.
    left = W / 2 - z1 * k,
    right = W / 2 - z0 * k,
    top = H / 2 - y1 * k,
    bottom = H / 2 - y0 * k;
  let count = 0,
    wrongIn = 0,
    wrongOut = 0;
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const x = i + 0.5,
        y = j + 0.5,
        hit = is(colour(im, j * W + i), rgb),
        inside = Math.min(x - left, right - x, y - top, bottom - y);
      if (hit) count++;
      if (inside > 1.5 && !hit) wrongIn++;
      if (inside < -1.5 && hit) wrongOut++;
    }
  const area = (right - left) * (bottom - top),
    edge = (right - left + bottom - top) * 2;
  assert.equal(wrongIn, 0, `${label}: pixels inside the section without the cap`);
  assert.equal(wrongOut, 0, `${label}: cap pixels outside the section`);
  assert.ok(
    Math.abs(count - area) <= edge / 2,
    `${label}: ${count} cap pixels against ${area.toFixed(0)} (edge ${edge.toFixed(0)})`,
  );
  return { count, area };
}
const count = (im, rgb) => {
  let n = 0;
  for (let i = 0; i < W * H; i++) if (is(colour(im, i), rgb)) n++;
  return n;
};
const WHITE = [255, 255, 255],
  GREEN = [0, 255, 0];
try {
  await browser.page.waitForFunction(() => window.ready, null, { timeout: 30000 });
  ok(await call('uncapped'));
  assert.equal(count(await snap(), WHITE), 0, 'no cap: the cut shows the hollow');
  const capped = await call('capped');
  ok(capped);
  // boxGeometry holds float32 positions, so the area is 0.96 to float32 precision.
  assert.ok(Math.abs(capped.area - 1.2 * 0.8) < 1e-6, `sectionArea ${capped.area} is the box section`);
  assert.equal(capped.planes, 1, 'the cap adds its plane to the solid');
  const first = rectangle(await snap(), WHITE, 1.6, [-0.6, 0.6], [-0.4, 0.4], 'cut at x = 0.4');
  // The covered area, back in square metres, is the cross-section.
  assert.ok(Math.abs(first.count / scale(1.6) ** 2 - 0.96) < 0.01, `cap area ${first.count / scale(1.6) ** 2} m²`);
  ok(await call('move'));
  rectangle(await snap(), WHITE, 1.9, [-0.6, 0.6], [-0.4, 0.4], 'plane moved to x = 0.1');
  ok(await call('two'));
  const both = await snap();
  rectangle(both, WHITE, 1.6, [-0.6, 0.6], [-0.4, 0.4], 'first cap beside a second');
  rectangle(both, GREEN, 1.8, [-0.3, 0.3], [0.55, 1.15], 'second cap on the same bit');
  assert.equal(await call('open'), 'state', 'an open mesh is refused with a coded state error');
  const removed = await call('remove');
  ok(removed);
  assert.equal(removed.planes, 0, 'remove restores the solid planes');
  assert.equal(count(await snap(), WHITE), 0, 'remove takes the cap away');
  console.log('clip caps: section covered exactly, live plane, shared bit, open mesh refused');
} finally {
  await browser.close();
}
