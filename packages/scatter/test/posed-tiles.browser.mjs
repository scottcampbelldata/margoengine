// Real-GPU check of ScatterTiles' `posed` records (posed-tiles.html): a posed instance with a cut-out material draws
// the same coverage, colour and shadow as the standing one in the same pose, through the same maps, mips, alpha as
// coverage and shadow pass. A record posed upright draws the same picture as the record stood on the ground; one posed
// a quarter turn on its side, 2.5 m up, draws the same as a card whose geometry was turned and lifted so and stood.
// Run: node packages/scatter/test/posed-tiles.browser.mjs, through scripts/run-with-timeout.mjs.
import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

const browser = await openBrowser({ startPath: '/packages/scatter/test/posed-tiles.html', port: 'free' });
const errors = [];
browser.page.on('pageerror', (e) => errors.push(e.message));
await runSuite(
  async () => {
    const { page } = browser;
    await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
    const draw = async (mode) => {
      assert.deepEqual(await page.evaluate((m) => window.check.show(m), mode), [], mode);
      return decodePNG(await page.locator('canvas').screenshot());
    };
    // Pixels that differ by more than `tolerance` in any channel, and the card's coverage: pixels away from the clear
    // sky and the lit floor's colour, read from the frame with the card left out.
    const compare = (a, b, tolerance) => {
      let differ = 0;
      for (let i = 0; i < a.data.length; i += 4)
        if (Math.max(...[0, 1, 2].map((c) => Math.abs(a.data[i + c] - b.data[i + c]))) > tolerance) differ++;
      return differ / (a.data.length / 4);
    };
    const covered = (img, bare) => {
      let n = 0;
      for (let i = 0; i < img.data.length; i += 4)
        if (Math.max(...[0, 1, 2].map((c) => Math.abs(img.data[i + c] - bare.data[i + c]))) > 12) n++;
      return n;
    };
    const standing = await draw('standing'),
      posedUp = await draw('posed-up'),
      posedSide = await draw('posed-side'),
      turned = await draw('turned');
    // Upright: the same pose, so the same picture, coverage and shadow alike, but for the up's packing (12 bits a
    // component: +Y decodes 2.4e-4 off, a millimetre at the card's 4 m top), which moves a few edge pixels.
    const up = compare(standing, posedUp, 24);
    assert.ok(up < 0.002, `posed upright differs from standing at ${(up * 100).toFixed(3)} % of pixels`);
    const bare = await draw('bare'),
      [a, b] = [covered(standing, bare), covered(posedUp, bare)];
    assert.ok(Math.abs(a - b) <= 0.01 * a, `coverage: standing ${a} pixels, posed ${b}`);
    // On its side: the card turned on the GPU (yaw, then the swing to its up) against turned on the CPU: the same
    // coverage and shadow to within the float rounding of two ways of turning (a pixel's edge in a hundred).
    const side = compare(posedSide, turned, 24);
    assert.ok(side < 0.003, `posed on its side differs from the turned card at ${(side * 100).toFixed(2)} % of pixels`);
    // And it is drawn at all: the turned card covers pixels the upright one does not, so the pose took.
    assert.ok(compare(posedSide, standing, 24) > 0.01, 'the side pose moved the card');
    const [c, t] = [covered(posedSide, bare), covered(turned, bare)];
    assert.ok(c > 1000 && Math.abs(c - t) <= 0.01 * t, `coverage on its side: posed ${c} pixels, turned ${t}`);
    assert.deepEqual(errors, []);
    console.log(
      'posed tiles: upright',
      (up * 100).toFixed(3),
      '% and side',
      (side * 100).toFixed(3),
      '% of pixels apart',
    );
  },
  () => browser.close(),
);
watchExit();
