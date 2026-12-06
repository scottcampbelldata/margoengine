import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

const browser = await openBrowser({ startPath: '/packages/scatter/test/textured.html', port: 'free' });
const errors = [];
browser.page.on('pageerror', (e) => errors.push(e.message));
browser.page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
// Rows `from` up to `to` (default: the whole picture).
const difference = (a, b, from = 0, to = a.height) => {
  let sum = 0,
    changed = 0;
  for (let i = from * a.width * 4; i < to * a.width * 4; i += 4) {
    let d = 0;
    for (let k = 0; k < 3; k++) d += Math.abs(a.data[i + k] - b.data[i + k]);
    sum += d;
    if (d > 6) changed++;
  }
  return { mean: sum / (a.width * (to - from) * 3), changed };
};
// A picture drawn k times larger, box-filtered down k x k in linear light: the supersampled truth of a field.
const downsample = (big, width) => {
  const k = big.width / width,
    out = { width, height: big.height / k, data: new Uint8Array(width * (big.height / k) * 4) };
  const linear = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4),
    encode = (v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
  for (let y = 0; y < out.height; y++)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let j = 0; j < k; j++)
          for (let i = 0; i < k; i++) {
            const v = big.data[((y * k + j) * big.width + x * k + i) * 4 + c];
            sum += c < 3 ? linear(v) : v;
          }
        out.data[(y * width + x) * 4 + c] = c < 3 ? encode(sum / k / k) : sum / k / k;
      }
  return out;
};
await runSuite(
  async () => {
    const { page } = browser;
    await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
    const draw = async (options) => {
      const info = await page.evaluate((o) => window.check.show(o), options);
      assert.deepEqual(info.errors, []);
      assert.ok(info.masks > 0 && info.normals > 0, 'real plant carries MASK and normal maps');
      if (!options.reference)
        assert.ok(
          info.instances.every((n) => n === 2),
          'all plant nodes draw twice',
        );
      return decodePNG(await page.locator('canvas').screenshot());
    };
    // KB-SCATTER-TEXTUREDLOD1: a 26 x 26 field (676 copies) whole and with distance LOD.
    const field = async (options) => {
      const info = await page.evaluate((o) => window.check.show(o), { field: 26, ...options });
      assert.deepEqual(info.errors, []);
      const png = await page.locator('canvas').screenshot();
      if (process.env.MARGO_TEXTURED_LOD_OUT)
        (await import('node:fs')).writeFileSync(
          `${process.env.MARGO_TEXTURED_LOD_OUT}/${options.lod === false ? 'whole' : 'lod'}${options.farCast === false ? '-uncast' : ''}.png`,
          png,
        );
      return { ...info, picture: await decodePNG(png) };
    };
    const whole = await field({ lod: false }),
      lodded = await field({ lod: {} }),
      uncast = await field({ lod: {}, farCast: false });
    const { near, fade, far } = lodded.bands;
    assert.ok(near > 0 && fade > 0 && far > 0, `near, band and far copies: ${JSON.stringify(lodded.bands)}`);
    assert.ok(
      whole.instances.every((n) => n === 676) && lodded.instances.every((n) => n < 676 && n >= near + fade),
      `rows only for near cells: ${lodded.instances}`,
    );
    // The lower half holds only copies drawn whole (the band starts past it): the same pixels as without LOD. Above it
    // (rows 120 to 180: the band and the imposters) the field drawn with LOD is at least as close to the truth, the
    // whole field drawn 3 x 3 times larger and box-filtered down, as the whole field at the same size is: far copies
    // drawn whole thin out (their MASK leaves minify), and the imposters keep the light through the leaves
    // (KHR_materials_diffuse_transmission; KB-SCATTER-TEXTUREDLOD1: without it, 11.64 against 10.08 on rows 120-140).
    const truth = downsample((await field({ lod: false, px: 960 })).picture, whole.picture.width);
    const lodVsWhole = difference(whole.picture, lodded.picture),
      nearHalf = difference(whole.picture, lodded.picture, 180),
      farShadow = difference(lodded.picture, uncast.picture),
      wholeFar = difference(truth, whole.picture, 120, 180),
      lodFar = difference(truth, lodded.picture, 120, 180),
      wholeHorizon = difference(truth, whole.picture, 120, 140),
      lodHorizon = difference(truth, lodded.picture, 120, 140);
    console.log(
      'textured lod',
      JSON.stringify({
        bands: lodded.bands,
        rows: lodded.instances,
        lodVsWhole,
        nearHalf,
        farShadow,
        wholeFar,
        lodFar,
        wholeHorizon,
        lodHorizon,
      }),
    );
    assert.ok(
      lodFar.mean <= wholeFar.mean && lodHorizon.mean <= wholeHorizon.mean,
      `LOD as close to the supersampled field as whole copies: ${JSON.stringify({ wholeFar, lodFar, wholeHorizon, lodHorizon })}`,
    );
    assert.ok(nearHalf.mean < 0.15, `copies drawn whole are unchanged: ${JSON.stringify(nearHalf)}`);
    // A device restore with the LOD on: the near rows, the imposter (re-baked from the model) and its far rows come back
    // as they were.
    const restoredField = await field({ lod: {}, restore: true }),
      afterRestore = difference(lodded.picture, restoredField.picture);
    console.log('textured lod restore', JSON.stringify({ bands: restoredField.bands, afterRestore }));
    assert.ok(afterRestore.mean < 0.15, `device restoration keeps the LOD field: ${JSON.stringify(afterRestore)}`);
    assert.ok(farShadow.changed > 100, `imposters cast shadows (shadows.add(scatter)): ${JSON.stringify(farShadow)}`);
    for (const samples of [1, 4]) {
      const reference = await draw({ reference: true, samples }),
        scattered = await draw({ samples });
      const equivalent = difference(reference, scattered);
      assert.ok(equivalent.mean < 0.15, `whole glTF copies match independent models: ${JSON.stringify(equivalent)}`);
      const solid = await draw({ samples, mask: false }),
        flat = await draw({ samples, normal: false }),
        uncast = await draw({ samples, cast: false });
      assert.ok(difference(scattered, solid).changed > 100, 'alpha texture cuts leaf cards and their shadows');
      assert.ok(difference(scattered, flat).changed > 100, 'normal maps change plant shading');
      assert.ok(difference(scattered, uncast).changed > 100, 'textured instances cast shadows');
      console.log(
        'textured scatter',
        JSON.stringify({
          samples,
          equivalent,
          mask: difference(scattered, solid),
          normal: difference(scattered, flat),
          shadow: difference(scattered, uncast),
        }),
      );
    }
    const before = await draw({}),
      restored = await draw({ restore: true });
    assert.ok(difference(before, restored).mean < 0.15, 'device restoration retains textured copies');
    assert.deepEqual(errors, []);
  },
  () => browser.close(),
);
watchExit();
