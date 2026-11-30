// Real-GPU proof (run from the repository root after building packages):
//   node packages/scatter/test/grass-repeat.browser.mjs
// KB-SCATTER-COVERREPEAT1: a dense GrassScatter meadow at 4x MSAA (grass-repeat.html) draws the same bits on every
// load of the page. Its rings blended each blade's coverage by over, and NVIDIA blends fragments that overlap within
// one draw at 4x differently from render to render (KB5700f), so a 4x shot of a meadow did not repeat (Above the
// Treeline: 14 to 75 pixels one level apart between two renders, all in the grass). At 4x the covered rings now take
// alpha to coverage; at one sample they blend as before and repeat too.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { BLANK, openBrowser } from '../../../scripts/browser.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';

const LOADS = 4;
const context = await openBrowser({
    startPath: '/packages/scatter/test/grass-repeat.html',
    openPath: BLANK,
    port: 'free',
  }),
  { page, hardware } = context,
  pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') pageErrors.push(m.text());
});
// One load of the page at `query`: the still frame's bits.
const load = async (query) => {
  await page.goto(`${new URL(page.url()).origin}/packages/scatter/test/grass-repeat.html${query}`);
  await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
  return page.evaluate(() => window.check.frame());
};
await runSuite(
  async () => {
    console.log('adapter', JSON.stringify(hardware.webgpu));
    const result = {};
    for (const [name, query] of [
      ['4x', ''],
      ['1x', '?samples=1'],
    ]) {
      const first = await load(query);
      assert.deepEqual(first.errors, []);
      assert.ok(first.covered > 0.3, `${name}: the grass covers the frame (${first.covered})`);
      let differ = 0;
      for (let n = 1; n < LOADS; n++) {
        const next = await load(query);
        assert.deepEqual(next.errors, []);
        for (let k = 0; k < first.bits.length; k++) if (next.bits[k] !== first.bits[k]) differ++;
      }
      result[name] = { covered: first.covered, differ };
    }
    await mkdir('test-results', { recursive: true });
    await writeFile('test-results/scatter-grass-repeat.json', JSON.stringify({ hardware, result }, null, 1));
    assert.deepEqual(pageErrors, []);
    for (const name of ['4x', '1x'])
      assert.equal(
        result[name].differ,
        0,
        `${name}: ${LOADS} loads draw the same bits (${result[name].differ} differ)`,
      );
    console.log('ok grass repeat', JSON.stringify(result));
  },
  () => context.close(),
);
watchExit();
