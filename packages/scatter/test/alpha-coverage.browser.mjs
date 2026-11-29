// Real-GPU check of Scatter `textures.alphaCoverage` (KB-PROCEDURAL-OAKIMPOSTER1): a card whose alpha runs 0, 64, 128,
// 192 and 255 in five bands is drawn with its alpha as coverage on 4 samples (alpha to coverage) and on 1 sample (the
// hashed alpha test), and with the plain 0.5 cut. Each band's covered share is its mean colour between the alpha 0 band
// (what is behind) and the alpha 255 band (the card), in display colour, which core's shader writes and the MSAA resolve
// averages. With coverage the share follows the alpha on both sample counts; with the cut the 64 band is empty and the
// 192 band full. Run: node packages/scatter/test/alpha-coverage.browser.mjs (--compat for the WebGL2 layer), through
// scripts/run-with-timeout.mjs.
import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { legDevice } from '../../../scripts/support/compat-shim.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

const browser = await openBrowser({ startPath: '/packages/scatter/test/alpha-coverage.html', port: 'free' });
const errors = [];
browser.page.on('pageerror', (e) => errors.push(e.message));
await runSuite(
  async () => {
    const { page } = browser;
    await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
    const ALPHA = await page.evaluate(() => window.check.ALPHA);
    // Each band's mean green over its middle (z within 0.2 m of the band's centre, y 1 to 3 m), then its share.
    const shares = async (samples, coverage) => {
      assert.deepEqual(await page.evaluate(([s, c]) => window.check.show(s, c), [samples, coverage]), []);
      const png = await decodePNG(await page.locator('canvas').screenshot()),
        box = async (p) => {
          const [u, v] = await page.evaluate((q) => window.check.pixel(q), p);
          return [Math.round(u * (png.width - 1)), Math.round(v * (png.height - 1))];
        },
        means = [];
      for (let k = 0; k < ALPHA.length; k++) {
        const z = -2 + (k + 0.5) * 0.8,
          [xa, ya] = await box([0, 3, z - 0.2]),
          [xb, yb] = await box([0, 1, z + 0.2]);
        let sum = 0,
          n = 0;
        for (let y = Math.min(ya, yb); y <= Math.max(ya, yb); y++)
          for (let x = Math.min(xa, xb); x <= Math.max(xa, xb); x++)
            (sum += png.data[(y * png.width + x) * 4 + 1]), n++;
        assert.ok(n >= 100, `band ${k}: ${n} pixels`);
        means.push(sum / n);
      }
      const lo = means[0],
        hi = means[ALPHA.length - 1];
      assert.ok(hi - lo > 100, `${samples} samples: card ${hi} against behind ${lo}`);
      return means.map((m) => (m - lo) / (hi - lo));
    };
    const fmt = (s) => s.map((x) => x.toFixed(3)).join(' ');
    // Alpha to coverage on 4 samples covers whole samples: a quarter, a half and three quarters. The hashed test on 1
    // sample covers each pixel or not, so a band's share is a mean of about 700 coin flips (0.02 standard deviation).
    for (const [samples, within] of [
      [4, 0.03],
      [1, 0.08],
    ]) {
      const soft = await shares(samples, true);
      for (let k = 1; k < ALPHA.length - 1; k++)
        assert.ok(
          Math.abs(soft[k] - ALPHA[k] / 255) <= within,
          `${samples} samples, coverage: band of alpha ${ALPHA[k]} covers ${soft[k].toFixed(3)} (${fmt(soft)})`,
        );
      const cut = await shares(samples, false);
      assert.ok(cut[1] <= 0.03 && cut[3] >= 0.97, `${samples} samples, cut: ${fmt(cut)}`);
      console.log(`${samples} samples: coverage ${fmt(soft)}, cut ${fmt(cut)}`);
    }
    assert.deepEqual(errors, []);
    console.log(
      `scatter alpha coverage (${legDevice(false, browser.hardware)}): each band's share follows its alpha on 4 samples and on 1`,
    );
  },
  () => browser.close(),
);
watchExit();
