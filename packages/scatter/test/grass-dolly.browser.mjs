// Real-GPU proof (run from the repository root after building packages):
//   node packages/scatter/test/grass-dolly.browser.mjs
// KB-SCATTER-FOLLOWSEED1: a camera dolly over calm grass left each clump's blades unchanged. GrassScatter seeded its
// blades from the bits of the clump's f32 world position, which a follow grid computes from the grid centre, and that
// centre moves with the camera: the same world cell rounded to a neighbouring float from some camera cells, so its
// blades took new headings, roots and heights as the camera moved (town-street near grass, shimmer 0.9 to 1.2 % with
// no wind). The blades now take their seed from the clump's own world-cell hash, so they hold still.
import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';

const context = await openBrowser({ startPath: '/packages/scatter/test/grass-dolly.html', port: 'free' }),
  { page } = context;
await runSuite(
  async () => {
    await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
    const first = await page.evaluate(() => window.check.at(0, 0));
    assert.deepEqual(first.errors, []);
    const keys = Object.keys(first.clumps);
    assert.ok(keys.length > 1000, `the near ring holds clumps (${keys.length})`);
    let compared = 0,
      worst = 0;
    // Steps of 0.37 m cross the 0.2 m follow cells at many phases; 4.8 m keeps most near clumps in the near ring.
    for (let s = 1; s <= 13; s++) {
      const next = await page.evaluate((z) => window.check.at(0.13 * z, z), s * 0.37);
      assert.deepEqual(next.errors, []);
      for (const key of keys) {
        const a = first.clumps[key],
          b = next.clumps[key];
        if (!b || a.length !== b.length) continue;
        compared++;
        for (let k = 0; k < a.length; k++) worst = Math.max(worst, Math.abs(a[k] - b[k]));
      }
    }
    assert.ok(compared > 5000, `clumps seen from two camera positions (${compared})`);
    // A tenth of a millimetre: float rounding of the pose, far under a blade's width.
    assert.ok(worst < 1e-4, `blade spines move ${worst} m as the camera dollies over calm grass`);
    console.log('ok grass dolly', JSON.stringify({ compared, worst }));
  },
  () => context.close(),
);
watchExit();
