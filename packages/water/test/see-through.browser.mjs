// KB-WATER-UNDERGREY1: without `sceneColor` the water drew an approximate sand seabed over everything under it, so a
// floating hull's submerged part and the water round it were one flat grey (examples/floating.html). Open water over a
// drawn surface now lets the frame under it through by its Beer-Lambert transmittance. Here a red box 0.25 m under the
// surface beside a black floor 6 m down: the box reads red through the water, the deep floor stays the water's colour,
// on the canvas (display target) and over a Bloom capture (linear HDR target), and a scene colour still refracts.
// Real WebGPU; run: node scripts/run-with-timeout.mjs -- node packages/water/test/see-through.browser.mjs (MARGO_COMPAT=1: the
// WebGL2 layer)
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
await mkdir('test-results', { recursive: true });
const browser = await openBrowser({ startPath: '/tests/modern-game.html' }),
  { page, hardware } = browser,
  errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
const vendor = hardware.webgpu?.vendor ?? 'gpu',
  compat = hardware.compat === true,
  tag = `${vendor}${compat ? '-compat' : ''}`;
try {
  const setup = async (stack) =>
    page.evaluate(
      async (stack) => {
        const { EngineKernel, box, PbrMaterial } = await import('/packages/core/dist/index.js'),
          { Water } = await import('/packages/water/dist/index.js'),
          { Bloom } = await import('/packages/post/dist/bloom.js');
        window.seeThrough?.engine.dispose();
        document.querySelector('canvas')?.remove();
        const canvas = document.createElement('canvas');
        canvas.style.cssText = 'width:384px;height:256px';
        document.body.append(canvas);
        const engine = await EngineKernel.create(canvas, {
          backend: 'webgpu',
          capacity: 16,
          camera: { position: [0, 6, 6], target: [0, 0, 0], near: 0.1, far: 200 },
        });
        const mesh = (geometry, color, at) =>
          engine
            .createMesh()
            .setGeometry(geometry)
            .setMaterial(new PbrMaterial({ color, roughness: 0.9 }))
            .setPosition(at);
        mesh(box(200, 0.2, 200), '#000000', [0, -6.1, 0]);
        mesh(box(2, 0.5, 2), '#ff2020', [0, -0.5, 0]); // its top 0.25 m under the surface
        const post = stack ? Bloom.attach(engine, { strength: 0, exposure: 0 }) : undefined;
        const water = Water.attach(engine, {
          size: [60, 60],
          segments: 96,
          height: 0,
          color: [0.02, 0.16, 0.22],
          ...(post ? { depth: () => post.depthTexture } : {}),
          lights: [],
          waves: [{ direction: [1, 0.3], amplitude: 0.0001, wavelength: 9, steepness: 0.01 }],
        });
        engine.gpu.pushErrorScope('validation');
        const frame = async () => {
          engine.render({ delta: 0 });
          await engine.gpu.queue.onSubmittedWorkDone();
        };
        await frame();
        const project = (p) => {
          const m = engine.camera.matrix,
            x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
            y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
            w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
          return [Math.round(((x / w) * 0.5 + 0.5) * 384), Math.round((0.5 - (y / w) * 0.5) * 256)];
        };
        window.seeThrough = { engine, water, post, frame };
        return { box: project([0, 0, 0]), deep: project([5, 0, 0]) };
      },
      stack,
    );
  const shot = async (name) =>
    decodePNG(await page.locator('canvas').screenshot({ path: `test-results/water-see-through-${tag}-${name}.png` }));
  const at = (image, [cx, cy], r = 3) => {
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = cy - r; y <= cy + r; y++)
      for (let x = cx - r; x <= cx + r; x++) {
        const i = (y * image.width + x) * 4;
        for (let k = 0; k < 3; k++) sum[k] += image.data[i + k];
        n++;
      }
    return sum.map((v) => +(v / n).toFixed(1));
  };
  const result = { hardware, compat };
  for (const stack of [false, true]) {
    const where = await setup(stack),
      image = await shot(stack ? 'hdr' : 'display'),
      row = { where, box: at(image, where.box), deep: at(image, where.deep) };
    if (stack) {
      // With a scene colour the bent ray reaches the box too: the refraction path, alpha 1, as before.
      await page.evaluate(async () => {
        const t = window.seeThrough;
        t.water.options.sceneColor = () => t.post.sceneTexture;
        await t.frame();
      });
      row.refracted = at(await shot('refracted'), where.box);
    }
    result[stack ? 'hdr' : 'display'] = row;
  }
  result.validation = await page.evaluate(async () => {
    const { engine } = window.seeThrough,
      error = await engine.gpu.popErrorScope();
    engine.dispose();
    return error?.message;
  });
  result.errors = errors;
  await writeFile(`test-results/water-see-through-${tag}.json`, JSON.stringify(result, null, 2));
  console.log('water see-through', JSON.stringify(result));
  assert.equal(result.validation, undefined, 'No WebGPU validation errors');
  assert.deepEqual(errors, []);
  for (const key of ['display', 'hdr']) {
    const { box, deep } = result[key];
    // The box under 0.25 m of water reads red: its red channel stands well over its green and blue and over the deep
    // water beside it, which keeps the water's own blue-green over the black floor.
    assert.ok(box[0] > box[1] + 40 && box[0] > box[2] + 40, `${key}: the submerged box shows red, got ${box}`);
    assert.ok(box[0] > deep[0] + 40, `${key}: the box is redder than the deep water, ${box} against ${deep}`);
    assert.ok(deep[2] >= deep[0], `${key}: the deep water keeps its colour, got ${deep}`);
  }
  const refracted = result.hdr.refracted;
  assert.ok(refracted[0] > refracted[1] + 40, `the refraction path shows the box too, got ${refracted}`);
} finally {
  await browser.close();
}
