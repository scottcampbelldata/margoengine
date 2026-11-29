import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

// GOFER–Combined, 2021 KNP Complex. The archived geometry and processing provenance are recorded with the fixture.
const archive = JSON.parse(await readFile(new URL('./fixtures/knp-observed-history.json', import.meta.url), 'utf8'));
const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const name = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const keep = process.env.MARGO_KEEP_WILDFIRE_HISTORY_FRAMES === '1';
const folder = 'packages/physics/test-results/wildfire-history-film';

function changed(a, b) {
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (
      Math.abs(a.data[i] - b.data[i]) +
        Math.abs(a.data[i + 1] - b.data[i + 1]) +
        Math.abs(a.data[i + 2] - b.data[i + 2]) >
      18
    )
      count++;
  }
  return count;
}

try {
  const clock = await page.evaluate(async (data) => {
    const { mountWildfireHistoryFilm } = await import('/packages/physics/tests/wildfire-history-film.fixture.js');
    window.wildfireFilm = await mountWildfireHistoryFilm(data);
    return { fps: window.wildfireFilm.fps, secondsPerSecond: window.wildfireFilm.secondsPerSecond };
  }, archive);
  if (keep) await mkdir(folder, { recursive: true });

  async function sample(tick, options = {}, label) {
    const { image, ...state } = await page.evaluate((input) => window.wildfireFilm.sample(input), { tick, ...options });
    const png = Buffer.from(image, 'base64');
    const pixels = await decodePNG(png);
    assert.equal(state.tick, tick);
    const expected = archive.surveyIndex.filter(
      (i) => i >= 0 && archive.surveys[i].sourceTime <= state.coverage.archiveTime,
    ).length;
    assert.equal(state.coverage.observedCells, expected);
    assert.equal(state.coverage.observedArea, expected * archive.spacing ** 2);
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

  const blank = await sample(0, {}, 'before-first-survey');
  assert.equal(blank.state.coverage.observedCells, 0);
  assert.equal(blank.state.date, 'Before first survey');
  exact(await sample(0), blank);

  const frames = archive.surveys.map(({ sourceTime }) => (sourceTime * clock.fps) / clock.secondsPerSecond);
  assert.ok(frames.every(Number.isSafeInteger));
  const samples = [];
  for (let i = 0; i < frames.length; i++) {
    const { utc, sourceTime, observedCells } = archive.surveys[i];
    const date = utc.slice(0, 10);
    const shot = await sample(frames[i], i === 2 ? { action: 'save' } : {}, date);
    assert.equal(shot.state.date, date);
    assert.equal(shot.state.coverage.archiveTime, sourceTime);
    assert.equal(shot.state.coverage.observedCells, observedCells);
    assert.ok(shot.state.coverage.observedCells > (samples[i - 1]?.state.coverage.observedCells ?? 0));
    samples.push(shot);
  }

  const saved = samples[2];
  const plateau = await sample(Math.floor((frames[2] + frames[3]) / 2), {}, 'between-surveys');
  assert.ok(plateau.state.coverage.archiveTime > saved.state.coverage.archiveTime);
  assert.equal(plateau.state.date, saved.state.date);
  assert.equal(plateau.state.coverage.observedCells, saved.state.coverage.observedCells);
  assert.deepEqual(plateau.pixels.data, saved.pixels.data);

  const end = frames.at(-1);
  const latest = samples.at(-1);
  const bypassed = await sample(end, { showArchive: false }, 'perimeter-layer-bypassed');
  assert.deepEqual(bypassed.state, latest.state);
  const outlinePixels = changed(latest.pixels, bypassed.pixels);
  const expansionPixels = changed(samples[0].pixels, latest.pixels);
  assert.ok(
    outlinePixels > 5500 && expansionPixels > 5000,
    `${outlinePixels} outline and ${expansionPixels} expansion pixels`,
  );
  exact(await sample(end), latest);
  exact(await sample(frames[2], { action: 'restore' }), saved);
  exact(await sample(end), latest);
  exact(await sample(0), blank);
  exact(await sample(end), latest);
  assert.deepEqual(await page.evaluate(() => window.wildfireFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);

  console.log(
    `${name} FIRE-01 KNP archive: ${samples.map(({ state }) => state.coverage.observedCells).join(' / ')} observed cells. ` +
      `${outlinePixels} overlay and ${expansionPixels} expansion pixels, exact between-survey hold and RGBA replay ${latest.state.hash}.`,
  );
} finally {
  await close();
}
