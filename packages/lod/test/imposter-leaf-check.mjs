// Real-GPU check of a foliage bake's leaf atlas (KB-SCATTER-IMPOSTERLEAF1): the face a leaf texel holds is the card's,
// turned toward the view it was baked from, so light from behind a leaf is told from light on it. The sign comes from
// screen derivatives, which a CPU test cannot prove.
// Run from the repository root after building lod: node packages/lod/test/imposter-leaf-check.mjs [--compat]
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';

process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
const compat = process.argv.includes('--compat'),
  context = await openBrowser({
    startPath: `/packages/lod/test/imposter-leaf-check.html${compat ? '?compat' : ''}`,
    port: 'free',
  }),
  { page } = context,
  pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => m.type() === 'error' && pageErrors.push(m.text()));
const timer = setTimeout(() => {
  console.error('lod imposter-leaf-check: over its 2 minute limit');
  process.exit(1); // process.exit: the watchdog ends a run that is still going past its hard limit
}, 120_000);
try {
  await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
  const r = await page.evaluate(() => window.check.run());
  assert.equal(r.leafy, true);
  // Views that see the card well off its edge, from each side.
  const seen = r.views.filter((v) => Math.abs(v.d[2]) > 0.3),
    front = seen.filter((v) => v.d[2] > 0),
    back = seen.filter((v) => v.d[2] < 0);
  assert.ok(front.length >= 8 && back.length >= 8, `views from both sides: ${front.length}, ${back.length}`);
  let least = 1,
    share = 1;
  for (const v of seen) {
    const toward = Math.sign(v.d[2]) * v.face[2];
    least = Math.min(least, toward);
    share = Math.min(share, v.share);
    assert.ok(v.texels > 50, `the card covers view ${v.d}: ${v.texels} texels`);
    assert.ok(toward > 0.98, `the face of view ${v.d} is turned toward it: ${v.face}`);
    assert.ok(v.length > 0.98, `one card's faces agree: ${v.length}`);
    assert.ok(v.share > 0.9, `the card's texels are leaf: ${v.share}`);
  }
  assert.ok(r.bare > 50, `the trunk's texels hold no leaf share: ${r.bare}`);
  console.log(
    `lod imposter-leaf-check ${compat ? 'webgl2' : 'webgpu'}: ${front.length} front and ${back.length} back views, ` +
      `least face ${least.toFixed(3)}, least leaf share ${share.toFixed(3)}, ${r.bare} trunk texels`,
  );
  assert.deepEqual(await page.evaluate(() => window.check.errors), []);
  assert.deepEqual(pageErrors, []);
} finally {
  clearTimeout(timer);
  await context.close?.();
}
