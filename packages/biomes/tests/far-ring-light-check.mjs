// Real-GPU check of a grown broadleaf's far ring under Shadows (KB-SCATTER-IMPOSTERLEAF1), on WebGPU or the WebGL2 layer:
//   node packages/biomes/tests/far-ring-light-check.mjs [--compat] [--noleaf]
// 60 English oaks, a roof shading the half x<0. The near meshes are drawn for several placements of the same 60 trees,
// and their spread (largest less smallest mean luma, per half) is the bound: the imposters of the first placement must
// read within it of its meshes on each half, as another placement of the meshes would (both means over all placements).
// The boards are reported beside them. With `--noleaf` the imposters' light through their leaves is zeroed in the
// shader and the check must fail on the sunlit half (imposters 28.2 against meshes 35.0, bound 2.1).
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';

const compat = process.argv.includes('--compat'),
  noleaf = process.argv.includes('--noleaf'),
  query = [compat && 'compat', noleaf && 'noleaf'].filter(Boolean).join('&'),
  context = await openBrowser({
    startPath: `/packages/biomes/tests/far-ring-light-check.html${query ? `?${query}` : ''}`,
    port: 'free',
  }),
  { page, hardware } = context,
  pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => m.type() === 'error' && pageErrors.push(m.text()));
const seeds = [7, 11, 23, 41, 59, 73];
await runSuite(
  async () => {
    await page.waitForFunction(() => window.ready, null, { timeout: 90000 });
    const shot = (ring, seed) => page.evaluate(([r, s]) => window.check.shot(r, s), [ring, seed]);
    const meshes = [],
      imposters = [];
    for (const seed of seeds) meshes.push(await shot('mesh', seed));
    for (const seed of seeds) imposters.push(await shot('imposter', seed));
    const boards = await shot('boards', seeds[0]),
      mean = (list, half) => list.reduce((s, r) => s + r[half], 0) / list.length,
      spread = (half) => Math.max(...meshes.map((m) => m[half])) - Math.min(...meshes.map((m) => m[half])),
      bound = { shaded: spread('shaded'), sunlit: spread('sunlit') },
      mesh = { shaded: mean(meshes, 'shaded'), sunlit: mean(meshes, 'sunlit') },
      imposter = { shaded: mean(imposters, 'shaded'), sunlit: mean(imposters, 'sunlit') },
      row = (r) => `${r.shaded.toFixed(1)} / ${r.sunlit.toFixed(1)}`;
    const result = {
      compat,
      noleaf,
      meshes,
      imposters,
      boards,
      mesh,
      imposter,
      bound,
      killed: await page.evaluate(() => window.check.killed()),
    };
    await mkdir('test-results', { recursive: true });
    await writeFile(
      `test-results/biomes-far-ring-light${compat ? '-compat' : ''}${noleaf ? '-noleaf' : ''}.json`,
      JSON.stringify({ hardware, result }, null, 1),
    );
    console.log(
      `${compat ? 'webgl2' : 'webgpu'} shaded / sunlit luma: meshes ${meshes.map(row).join(', ')}; ` +
        `imposters ${imposters.map(row).join(', ')}; boards ${row(boards)}; means: meshes ${row(mesh)}, imposters ${row(imposter)}; bound ${row(bound)}`,
    );
    assert.deepEqual(await page.evaluate(() => window.check.errors), []);
    assert.deepEqual(pageErrors, []);
    for (const r of [...meshes, ...imposters, boards])
      assert.ok(r.pixels > 5000, `the grove fills the frame: ${r.pixels}`);
    // The roof shades its half: a check of the scene, not of a ring.
    assert.ok(mesh.sunlit > mesh.shaded * 1.5, `the roof's shadow reads on the meshes: ${row(mesh)}`);
    if (noleaf) assert.ok(result.killed > 0, 'the leaf term was in the imposter shader to zero');
    for (const half of ['shaded', 'sunlit'])
      assert.ok(
        Math.abs(imposter[half] - mesh[half]) <= bound[half],
        `the ${half} imposters' mean ${imposter[half].toFixed(2)} within ${bound[half].toFixed(2)} of the meshes' ${mesh[half].toFixed(2)}`,
      );
    console.log(`ok biomes far ring light ${compat ? 'webgl2' : 'webgpu'}`);
  },
  () => context.close(),
);
watchExit();
