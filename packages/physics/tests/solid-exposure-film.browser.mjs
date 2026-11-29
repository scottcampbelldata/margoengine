import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const name = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const keep = process.env.MARGO_KEEP_SOLID_EXPOSURE_FRAMES === '1';
const folder = 'packages/physics/test-results/solid-exposure-film';

function changed(a, b, [cx, cy], threshold) {
  const { width, height } = a;
  const radius = 62;
  let count = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > radius * radius) continue;
      const i = (x + y * width) * 4;
      if (
        Math.abs(a.data[i] - b.data[i]) +
          Math.abs(a.data[i + 1] - b.data[i + 1]) +
          Math.abs(a.data[i + 2] - b.data[i + 2]) >
        threshold
      )
        count++;
    }
  return count;
}

try {
  await page.evaluate(async () => {
    const { mountSolidExposureFilm } = await import('/packages/physics/tests/solid-exposure-film.fixture.js');
    window.exposureFilm = await mountSolidExposureFilm();
  });
  if (keep) await mkdir(folder, { recursive: true });

  async function sample(tick, options = {}, label) {
    const { image, ...state } = await page.evaluate((input) => window.exposureFilm.sample(input), { tick, ...options });
    const png = Buffer.from(image, 'base64');
    const pixels = await decodePNG(png);
    assert.equal(state.tick, tick);
    assert.equal(state.states[1].maxDose, 0);
    assert.ok(Math.abs(state.states[1].maxTemperature - 293.15) <= 4 * Number.EPSILON * 293.15);
    if (keep && label) {
      await writeFile(`${folder}/${name}-${label}.png`, png);
      await writeFile(`${folder}/${name}-${label}.json`, JSON.stringify(state, null, 2));
    }
    return { state, pixels };
  }

  function exact(actual, expected) {
    assert.deepEqual(actual.state, expected.state);
    assert.deepEqual(actual.pixels.data, expected.pixels.data);
  }

  const baseline = await sample(0, {}, 'baseline');
  assert.equal(baseline.state.states[0].maxDose, 0);
  exact(await sample(0), baseline);

  const pressing = await sample(180, {}, 'pressing');
  assert.ok(pressing.state.states[0].maxTemperature > 318.15, JSON.stringify(pressing.state));
  const hot = await sample(390, { action: 'save' }, 'warm-mark');
  const heated = hot.state.states[0];
  assert.ok(heated.maxTemperature > hot.state.reference, JSON.stringify(hot.state));
  assert.ok(heated.maxTemperature < 433.15, JSON.stringify(hot.state));
  assert.ok(heated.maxDose > 16 && heated.marked >= 18, JSON.stringify(hot.state));
  exact(await sample(390), hot);

  const coolFrame = 2520;
  const cooled = await sample(coolFrame, {}, 'cooled-mark');
  const after = cooled.state.states[0];
  assert.ok(after.maxTemperature < cooled.state.reference - 35, JSON.stringify(cooled.state));
  assert.ok(after.maxDose >= heated.maxDose && after.registered >= 0.9 * after.marked, JSON.stringify(cooled.state));
  assert.equal(after.untouched, 0);
  const finishPixels = changed(baseline.pixels, cooled.pixels, cooled.state.witnesses[0], 18);
  assert.ok(finishPixels > 2800, String(finishPixels));
  assert.equal(changed(baseline.pixels, cooled.pixels, cooled.state.witnesses[1], 0), 0);
  const bypass = await sample(coolFrame, { showFinish: false }, 'cold-without-finish');
  assert.deepEqual(bypass.state, cooled.state);
  assert.deepEqual(bypass.pixels.data, baseline.pixels.data);

  const later = await sample(coolFrame + 240, {}, 'cooled-hold');
  assert.equal(later.state.states[0].doseTotal, after.doseTotal);
  assert.deepEqual(later.pixels.data, cooled.pixels.data);
  exact(await sample(390, { action: 'restore' }), hot);
  exact(await sample(coolFrame), cooled);
  exact(await sample(0), baseline);
  exact(await sample(coolFrame), cooled);
  assert.deepEqual(await page.evaluate(() => window.exposureFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);

  console.log(
    `${name} FIRE-07 decorative coupon: peak sampled cell ${heated.maxTemperature.toFixed(3)} K, cooled to ` +
      `${after.maxTemperature.toFixed(3)} K with ${after.maxDose.toFixed(3)} K·s retained. ` +
      `${after.marked} marked cells and ${finishPixels} persistent finish pixels, unheated witness exact. ` +
      `Snapshot and RGBA replay ${after.hash}.`,
  );
} finally {
  await close();
}
