// KB-WEATHER-RAINREPEAT1: Weather's rain and sleet at 4x MSAA under a post capture draw the same bits on every load,
// on a real GPU (run from the repository root after building packages):
//   node scripts/run-with-timeout.mjs --max=5 -- node packages/sky/test/rain-msaa-repeat-check.mjs
// rain-msaa-repeat-check.html renders one still frame; LOADS (default 4) loads of it per kind must give the first
// load's digest, and every load must have drawn its particles through the one-sample layer. Blended straight into the
// 4x target, the overlapping streaks differed from render to render on the RTX A6000 (KB5700f; Last Tram's roof
// still, 52 pixels one level apart); drawn into a one-sample layer laid over the frame once, they repeat.
import assert from 'node:assert/strict';
import { BLANK, openBrowser } from '../../../scripts/browser.js';

const LOADS = Number(process.env.LOADS ?? 4);
const context = await openBrowser({
    startPath: '/packages/sky/test/rain-msaa-repeat-check.html',
    openPath: BLANK,
    port: 'free',
  }),
  { page } = context,
  errors = [];
page.on('pageerror', (e) => errors.push(e.message));
try {
  for (const kind of ['rain', 'sleet']) {
    const digests = [];
    for (let i = 0; i < LOADS; i++) {
      await page.goto(`${new URL(page.url()).origin}/packages/sky/test/rain-msaa-repeat-check.html?kind=${kind}`);
      await page.waitForFunction(() => window.ready, null, { timeout: 120000 });
      const r = await page.evaluate(() => window.check.run(1));
      assert.deepEqual(r.errors, [], `${kind}: GPU errors`);
      assert.equal(r.layered, true, `${kind}: the particles drew through the one-sample layer`);
      digests.push(r.frames[0]);
    }
    assert.deepEqual(errors, [], `${kind}: page errors`);
    const differing = digests.flatMap((d, i) => (d === digests[0] ? [] : [i]));
    console.log(`${kind}: ${LOADS} loads at 4x, ${differing.length} differ from the first`);
    assert.deepEqual(differing, [], `${kind}: loads that differ from the first`);
  }
} finally {
  await context.close();
}
