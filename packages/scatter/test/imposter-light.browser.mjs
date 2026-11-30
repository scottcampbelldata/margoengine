// Real-GPU proof (run from the repository root after building packages):
//   node packages/scatter/test/imposter-light.browser.mjs [--compat]
// KB-SCATTER-IMPOSTERLIGHT1: the far ring's octahedral imposters are shaded by the frame's lit shader, so they take the
// light its meshes take. For each light (a roof's received shadow, environment Fog, a sky's cloud shadows) the far
// field is drawn with its far ring as meshes and as imposters, and each against the same scene without that light:
// 1. The light shows: the meshes darken under the roof and the clouds and change in the fog.
// 2. The imposters change as the meshes do: the mean ratio of each pixel to its unlit self, and the share of pixels
//    the light darkens, agree between the two within a small margin (the imposter is a baked picture of the mesh, not
//    the mesh, so they are not equal pixel for pixel). Before the fix the imposters kept their own light, ratio 1.
import assert from 'node:assert/strict';
import { BLANK, openBrowser } from '../../../scripts/browser.js';
import { runSuite, watchExit } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

const compat = process.argv.includes('--compat'),
  only = process.argv.find((a) => a.startsWith('--light='))?.slice(8),
  path = (kind, light) =>
    `/packages/scatter/test/imposter-light.html?kind=${kind}&light=${light}${compat ? '&compat' : ''}`,
  context = await openBrowser({ startPath: path('none', 'open'), openPath: BLANK, port: 'free' }),
  { page, hardware } = context,
  origin = new URL(page.url()).origin,
  pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') pageErrors.push(m.text());
});
const frame = async (kind, light) => {
  await page.goto(origin + path(kind, light));
  await page.waitForFunction(() => window.ready, null, { timeout: 120000 });
  assert.equal(await page.evaluate(() => window.compat), compat, compat ? 'the WebGL2 layer' : 'native WebGPU');
  assert.deepEqual(await page.evaluate(() => window.errors), [], `${kind} ${light}`);
  return decodePNG(await page.locator('canvas').screenshot());
};
const luma = (d, p) => 0.2126 * d[p * 4] + 0.7152 * d[p * 4 + 1] + 0.0722 * d[p * 4 + 2];
// Pixels a field covers: different from its empty frame under the same light.
const covered = (image, empty) => {
  const out = new Uint8Array(image.data.length / 4);
  for (let p = 0; p < out.length; p++)
    for (let k = 0; k < 3; k++) if (image.data[p * 4 + k] !== empty.data[p * 4 + k]) out[p] = 1;
  return out;
};
/** The field under `light` against `base`: mean pixel ratio and share of pixels darker by 15% or more, on `mask`. */
const change = (lit, base, mask) => {
  let sum = 0,
    dark = 0,
    n = 0;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const a = luma(lit.data, p),
      b = Math.max(luma(base.data, p), 1);
    sum += a / b;
    if (a < 0.85 * b) dark++;
    n++;
  }
  return { ratio: sum / n, dark: dark / n, pixels: n };
};

await runSuite(
  async () => {
    console.log('adapter', JSON.stringify(hardware.webgpu));
    const results = {};
    for (const [light, base] of [
      ['roof', 'open'],
      ['fog', 'open'],
      ['clouds', 'clear'],
    ].filter(([light]) => !only || light === only)) {
      const shots = {};
      for (const l of [light, base])
        for (const kind of ['none', 'plain', 'imposter']) shots[`${kind}:${l}`] = await frame(kind, l);
      // Pixels every one of the four field frames covers.
      const masks = ['plain', 'imposter'].flatMap((kind) =>
          [light, base].map((l) => covered(shots[`${kind}:${l}`], shots[`none:${l}`])),
        ),
        mask = masks[0].map((_, p) => +masks.every((m) => m[p]));
      const mesh = change(shots[`plain:${light}`], shots[`plain:${base}`], mask),
        far = change(shots[`imposter:${light}`], shots[`imposter:${base}`], mask);
      results[light] = { mesh, far };
      console.log(light, JSON.stringify(results[light]));
      assert.ok(mesh.pixels > 5000, `${light}: ${mesh.pixels} field pixels`);
      if (light === 'fog') assert.ok(Math.abs(mesh.ratio - 1) > 0.1, `${light} changes the meshes: ${mesh.ratio}`);
      else assert.ok(mesh.dark > 0.2, `${light} darkens the meshes: ${mesh.dark}`);
      assert.ok(Math.abs(far.ratio - mesh.ratio) < 0.08, `${light}: imposters ${far.ratio}, meshes ${mesh.ratio}`);
      assert.ok(Math.abs(far.dark - mesh.dark) < 0.1, `${light}: darkened imposters ${far.dark}, meshes ${mesh.dark}`);
    }
    assert.deepEqual(pageErrors, []);
    console.log('ok scatter imposter light', JSON.stringify(results));
  },
  () => context.close(),
);
watchExit();
