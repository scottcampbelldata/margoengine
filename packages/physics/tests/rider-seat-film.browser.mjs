import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const name = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const keep = process.env.MARGO_KEEP_RIDER_SEAT_FRAMES === '1';
const folder = 'packages/physics/test-results/rider-seat-film';

function changed(a, b, witness) {
  const { width, height } = a;
  const [cx, cy] = witness ?? [0, 0];
  const radius = 48;
  let count = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (witness && (x - cx) ** 2 + (y - cy) ** 2 > radius * radius) continue;
      const offset = (x + y * width) * 4;
      if (
        Math.abs(a.data[offset] - b.data[offset]) +
          Math.abs(a.data[offset + 1] - b.data[offset + 1]) +
          Math.abs(a.data[offset + 2] - b.data[offset + 2]) >
        9
      )
        count++;
    }
  return count;
}

try {
  await page.evaluate(async () => {
    const { mountRiderSeatFilm } = await import('/packages/physics/tests/rider-seat-film.fixture.js');
    window.seatFilm = await mountRiderSeatFilm();
  });
  if (keep) await mkdir(folder, { recursive: true });

  async function sample(tick, options, label) {
    const { image, ...state } = await page.evaluate((value) => window.seatFilm.sample(value), { tick, ...options });
    const bytes = Buffer.from(image, 'base64');
    const pixels = await decodePNG(bytes);
    assert.equal(state.tick, tick);
    assert.ok(Object.values(state.loaded).every(Number.isFinite));
    assert.ok(Object.values(state.unladen).every(Number.isFinite));
    assert.equal(state.unladen.saddleImpulse, 0);
    if (keep && label) {
      await writeFile(`${folder}/${name}-${label}.png`, bytes);
      await writeFile(`${folder}/${name}-${label}.json`, JSON.stringify(state, null, 2));
    }
    return { state, pixels };
  }

  function exact(actual, expected) {
    assert.deepEqual(actual.state, expected.state);
    assert.deepEqual(actual.pixels.data, expected.pixels.data);
  }

  const start = await sample(0, {}, 'start');
  exact(await sample(0), start);
  const compression = await sample(96, { action: 'save' }, 'compression');
  const release = await sample(108, {}, 'release');
  const identicalTack = await sample(96, { hideBallast: true }, 'loaded-saddle-only');
  const unladen = await sample(96, { control: true }, 'unladen');
  const fixed = await sample(96, { fixedGap: true }, 'constant-rider-gap-control');
  assert.deepEqual(fixed.state, compression.state);
  assert.deepEqual(identicalTack.state, compression.state);
  assert.deepEqual(identicalTack.state.loaded, unladen.state.loaded);
  assert.equal(identicalTack.state.hash, unladen.state.hash);
  assert.ok(compression.state.loaded.supportImpulse > unladen.state.unladen.supportImpulse);
  assert.ok(compression.state.loaded.saddleImpulse > release.state.loaded.saddleImpulse);
  const travel = (s) => s.riderHeight - s.horseHeight;
  const looseGap = travel(release.state.loaded);
  const tightGap = travel(compression.state.loaded);
  assert.ok(looseGap - tightGap > 0.015, `${looseGap} vs ${tightGap}`);
  const horseSink = unladen.state.unladen.horseHeight - identicalTack.state.loaded.horseHeight;
  assert.ok(horseSink > 0.011);
  assert.ok(Math.abs(unladen.state.motion.saddle[1] - identicalTack.state.motion.saddle[1] - horseSink) < 1e-12);
  assert.ok(Math.abs(compression.state.motion.rider - compression.state.motion.saddle[1] - tightGap) < 1e-12);
  assert.ok(Math.abs(release.state.motion.rider - release.state.motion.saddle[1] - looseGap) < 1e-12);
  const gait = changed(compression.pixels, release.pixels);
  const load = changed(identicalTack.pixels, unladen.pixels, identicalTack.state.seatWitness);
  const pelvis = changed(compression.pixels, fixed.pixels, compression.state.riderWitness);
  assert.ok(gait > 1500 && load > 85 && pelvis > 90, `${gait} gait, ${load} loaded saddle, ${pelvis} rider`);

  exact(await sample(96), compression);
  exact(await sample(108), release);
  exact(await sample(96, { action: 'restore' }), compression);
  exact(await sample(108), release);
  exact(await sample(0), start);
  exact(await sample(108), release);
  assert.deepEqual(await page.evaluate(() => window.seatFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);

  console.log(
    `${name} LIFE-06 saddle: ${(1000 * horseSink).toFixed(2)} mm loaded support drop and ` +
      `${(1000 * (looseGap - tightGap)).toFixed(2)} mm rider–saddle gap change. ` +
      `${gait} phase pixels, ${load} matched saddle pixels and ${pelvis} rider-compression pixels. ` +
      `Snapshot and RGBA replay ${release.state.hash}.`,
  );
} finally {
  await close();
}
