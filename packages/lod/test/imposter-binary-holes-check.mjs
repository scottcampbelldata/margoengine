// Real-GPU check of a binary imposter bake's hole depth (KB-LOD-BINARYHOLES1): a texel no surface covers beside one
// that is covered holds its covered neighbours' mean depth, so a parallax step that starts beside a card stays on it.
// Before the fix the views rendered straight into the atlas and such a texel kept the clear depth, the centre plane.
// Run from the repository root after building lod: node packages/lod/test/imposter-binary-holes-check.mjs [--compat]
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';

process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
const compat = process.argv.includes('--compat'),
  context = await openBrowser({
    startPath: `/packages/lod/test/imposter-binary-holes-check.html${compat ? '?compat' : ''}`,
    port: 'free',
  }),
  { page } = context,
  pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => m.type() === 'error' && pageErrors.push(m.text()));
const timer = setTimeout(() => {
  console.error('lod imposter-binary-holes-check: over its 2 minute limit');
  process.exit(1); // process.exit: the watchdog ends a run that is still going past its hard limit
}, 120_000);
try {
  await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
  const r = await page.evaluate(() => window.check.run());
  assert.equal(r.samples, 1);
  // Views that see the cards well off their edge.
  const seen = r.views.filter((v) => Math.abs(v.d[2]) > 0.5);
  assert.ok(seen.length >= 6, `views that see the cards: ${seen.length}`);
  let worst = 0,
    edges = 0;
  for (const v of seen) {
    assert.ok(v.covered > 50, `the cards cover view ${v.d}: ${v.covered} texels`);
    assert.ok(v.depth > 0.1, `the cards sit off the centre plane in view ${v.d}: ${v.depth}`);
    assert.ok(v.edge > 20, `holes beside the cards in view ${v.d}: ${v.edge}`);
    // Half floats: the stored mean is within a half step of the neighbours' mean.
    assert.ok(v.worst < 2e-3, `the holes of view ${v.d} hold their neighbours' depth, off by ${v.worst}`);
    worst = Math.max(worst, v.worst);
    edges += v.edge;
  }
  console.log(
    `lod imposter-binary-holes-check ${compat ? 'webgl2' : 'webgpu'}: ${seen.length} views, ${edges} holes beside a card, ` +
      `worst depth off ${worst.toExponential(2)}`,
  );
  assert.deepEqual(await page.evaluate(() => window.check.errors), []);
  assert.deepEqual(pageErrors, []);
} finally {
  clearTimeout(timer);
  await context.close?.();
}
