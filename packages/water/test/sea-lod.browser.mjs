// KB-WATER-SEALOD1 regression: a sea's waves vanished from the picture where the mesh was too coarse to carry them.
// The fz007 storm sea (a 6.7 m, 10 s JONSWAP sea, SpectralSea of @margoengine/physics/sea) on a 1400 m, 512-segment
// horizon grid: the horizon rows widen past 525 m, the swell filter fades every wave out of them, and before the fix
// the sea from about 1.2 km to the horizon drew as flat water reflecting the sky, the same as a flat sea. The fragment
// now draws the slope of every wave the mesh dropped, filtered by the pixel. Seen from 30 m up (so no near crest
// reaches the far band) through a 4 degree lens, looking level. Measure: the luma's standard deviation over the rows
// from 2 km out (depression 0.86 degrees; the mesh keeps no wave there) to 2 px under the horizon, for the storm sea
// against a flat sea (the same rows at zero height). Before: 0.73 against 0.73. After: 3.21 against 0.73. The bound:
// at least 3 times. WebGPU, or (MARGO_COMPAT=1) the WebGL2 layer.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { closeAll } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const compat = process.env.MARGO_COMPAT === '1' || process.argv.includes('--compat');
const WIDTH = 960,
  HEIGHT = 540,
  FOV = 4,
  EYE = 30;
const browser = await openBrowser({ startPath: '/tests/modern-game.html', port: 'free' }),
  { page } = browser,
  errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
try {
  await page.evaluate(
    async ({ compat, WIDTH, HEIGHT, FOV, EYE }) => {
      if (compat) await (await import('/packages/webgl2-compat/dist/index.js')).install({ force: true });
      const { EngineKernel } = await import('/packages/core/dist/index.js'),
        { Water } = await import('/packages/water/dist/index.js'),
        { SpectralSea } = await import('/packages/physics/dist/sea.js'),
        { jonswap } = await import('/packages/physics/dist/waves.js'),
        { waitForPipelines } = await import('/scripts/support/gpu-ready.js');
      const sea = (steepness) => {
        const spectrum = {
          frequencies: Float64Array.from({ length: 34 }, (_, i) => 0.04 * 25 ** (i / 33)),
          directions: Float64Array.from({ length: 24 }, (_, j) => (2 * Math.PI * j) / 24),
          energy: new Float64Array(34 * 24),
          depth: 200,
          density: 1000,
        };
        jonswap({ height: 6.7, period: 10, direction: -1.0, spread: 'donelan' }, spectrum);
        return new SpectralSea({ waves: spectrum, seed: 1975, look: { steepness } });
      };
      let canvas, engine;
      const draw = async (steepness) => {
        canvas?.remove();
        canvas = document.createElement('canvas');
        canvas.style.cssText = `width:${WIDTH}px;height:${HEIGHT}px`;
        document.body.append(canvas);
        engine = await EngineKernel.create(canvas, {
          backend: 'webgpu',
          capacity: 16,
          camera: { position: [0, EYE, 0], target: [1000, EYE, -1000], near: 0.3, far: 30000, fov: FOV },
        });
        engine.gpu.pushErrorScope('validation');
        engine.lighting.direction.set([0.2, 0.4, -0.9, 1]);
        engine.lighting.radiance.set([1, 1, 1, 0.3]);
        const water = Water.attach(engine, {
          sea: sea(steepness),
          size: [1400, 1400],
          segments: 512,
          horizon: true,
          color: [0.012, 0.035, 0.03],
          whitecaps: 0,
          streaks: 0,
        });
        water.setTime(3644.5);
        await waitForPipelines(async () => {
          engine.render({ delta: 0 });
          await engine.gpu.queue.onSubmittedWorkDone();
        });
        water.setTime(3644.5);
        engine.render({ delta: 0 });
        await engine.gpu.queue.onSubmittedWorkDone();
      };
      const close = async () => {
        const error = await engine.gpu.popErrorScope();
        engine.dispose();
        return error?.message ?? null;
      };
      window.lodTest = { draw, close };
    },
    { compat, WIDTH, HEIGHT, FOV, EYE },
  );
  // Rows from 2 km out to 2 px under the horizon.
  const focal = HEIGHT / 2 / Math.tan((FOV * Math.PI) / 360),
    row = (depression) => Math.round(HEIGHT / 2 + focal * Math.tan(depression)),
    horizon = row(Math.acos(6371000 / (6371000 + EYE))),
    near = row(Math.atan(EYE / 2000));
  const spread = (png) => {
    const values = [];
    for (let y = horizon + 2; y <= near; y++)
      for (let x = 0; x < png.width; x++) {
        const i = (y * png.width + x) * 4;
        values.push(0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2]);
      }
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
  };
  const frame = async (steepness) => {
    await page.evaluate((s) => window.lodTest.draw(s), steepness);
    const png = await decodePNG(await page.locator('canvas').screenshot());
    assert.equal(await page.evaluate(() => window.lodTest.close()), null, `GPU error at steepness ${steepness}`);
    return spread(png);
  };
  const storm = await frame(1),
    flat = await frame(0);
  console.log(
    `far band rows ${horizon + 2} to ${near}: storm sea luma spread ${storm.toFixed(2)}, flat ${flat.toFixed(2)}`,
  );
  assert.ok(near - horizon > 4, `the far band is ${near - horizon} rows`);
  assert.ok(storm >= 3 * Math.max(flat, 0.5), `the far storm sea draws as flat water: ${storm} against ${flat}`);
  assert.deepEqual(errors, []);
  console.log(`water sea LOD check passed${compat ? ' (WebGL2 layer)' : ''}`);
} finally {
  await closeAll({ browser });
}
