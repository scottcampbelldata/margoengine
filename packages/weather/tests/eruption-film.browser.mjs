import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const backend = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

function changed(a, b) {
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (
      Math.abs(a.data[i] - b.data[i]) +
        Math.abs(a.data[i + 1] - b.data[i + 1]) +
        Math.abs(a.data[i + 2] - b.data[i + 2]) >
      12
    )
      count++;
  }
  return count;
}

try {
  await page.evaluate(async () => {
    const { mountEruptionFilm } = await import('/packages/weather/tests/eruption-film.fixture.js');
    window.eruptionFilm = await mountEruptionFilm();
  });

  async function sample(seconds) {
    const { image, ...state } = await page.evaluate((time) => window.eruptionFilm.sample(time), seconds);
    const png = Buffer.from(image, 'base64');
    const pixels = await decodePNG(png);
    assert.equal(state.stats.dropped, 0);
    assert.equal(state.reading.time, seconds);
    assert.equal(state.reading.top, state.column.top);
    assert.equal(state.reading.umbrellaRadius, state.umbrella?.radius ?? 0);
    assert.ok(state.column.samples.every((p) => [p.radius, p.density, p.speed, p.temperature].every(Number.isFinite)));
    return { state, pixels, png };
  }

  function exact(actual, expected) {
    assert.deepEqual(actual.state, expected.state);
    assert.deepEqual(actual.pixels.data, expected.pixels.data);
  }

  const quiet = await sample(20);
  const initial = await sample(0);
  assert.deepEqual(quiet.pixels.data, initial.pixels.data);
  assert.deepEqual(quiet.state.column, initial.state.column);
  assert.equal(quiet.state.stats.drawn, 0);
  assert.equal(quiet.state.reading.eruptedMass, 0);
  assert.equal(quiet.state.column.top, 0);
  assert.equal(quiet.state.umbrella, null);

  const rising = await sample(120);
  assert.ok(rising.state.column.top > 2000 && rising.state.column.top < rising.state.column.neutral);
  assert.equal(rising.state.umbrella, null);
  assert.ok(rising.state.stats.drawn > 0);
  exact(await sample(120), rising);

  const mature = await sample(600);
  assert.equal(mature.state.column.top, mature.state.column.steadyTop);
  assert.ok(mature.state.column.top > 2 * rising.state.column.top);
  assert.ok(mature.state.umbrella.radius > 2000);
  assert.equal(mature.state.umbrella.centre[1], 1700 + mature.state.column.neutral);
  assert.ok(mature.state.umbrella.centre[0] > mature.state.column.samples.at(-1).position[0]);
  assert.ok(mature.state.stats.drawn > rising.state.stats.drawn);
  const risePixels = changed(quiet.pixels, rising.pixels);
  const capPixels = changed(rising.pixels, mature.pixels);
  assert.ok(risePixels > 250 && capPixels > 250, JSON.stringify({ risePixels, capPixels }));

  const later = await sample(720);
  assert.ok(later.state.umbrella.radius > mature.state.umbrella.radius);
  assert.ok(later.state.umbrella.centre[0] > mature.state.umbrella.centre[0]);
  exact(await sample(120), rising);
  exact(await sample(600), mature);
  exact(await sample(20), quiet);
  exact(await sample(720), later);
  assert.deepEqual(await page.evaluate(() => window.eruptionFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);

  if (process.env.MARGO_KEEP_ERUPTION_FRAMES === '1') {
    const path = 'packages/weather/test-results/eruption-film';
    await mkdir(path, { recursive: true });
    for (const [label, take] of Object.entries({ quiet, rising, mature, later }))
      await writeFile(`${path}/${backend}-${label}.png`, take.png);
  }
  console.log(
    `${backend} EARTH-09: ${rising.state.column.top.toFixed(1)} m rising front, ` +
      `${mature.state.column.top.toFixed(1)} m steady top and ${mature.state.umbrella.radius.toFixed(1)} m umbrella radius. ` +
      `${risePixels} rising and ${capPixels} mature pixels changed. State and pixels replay exactly.`,
  );
} finally {
  await close();
}
