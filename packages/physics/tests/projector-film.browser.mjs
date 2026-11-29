import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const backend = hardware.compat === true ? 'webgl2' : 'webgpu';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

function differentPixels(a, b) {
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    const rgb = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    if (rgb > 18) count++;
  }
  return count;
}

function closeTo(actual, expected, bound) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= bound,
    actual + ' versus ' + expected + ' (bound ' + bound + ')',
  );
}

try {
  const { rate, cue, ramp, lineSpeed, driveTorque, hubRadius, initialRadius, filmLength, stock } = await page.evaluate(
    async () => {
      const { mountProjectorFilm } = await import('/packages/physics/tests/projector-film.fixture.js');
      window.projectorFilm = await mountProjectorFilm();
      return window.projectorFilm.settings;
    },
  );
  const take = async (frame, options = {}) => {
    const { image: png, ...receipt } = await page.evaluate((request) => window.projectorFilm.at(request), {
      frame,
      ...options,
    });
    const image = Buffer.from(png, 'base64');
    const capture = await decodePNG(image);
    assert.deepEqual([capture.width, capture.height], [896, 504]);
    const { state, meshes, drawCalls, snapshotBytes } = receipt;
    assert.ok(drawCalls > 0 && snapshotBytes > 0);
    assert.equal(state.workSteps, frame * 4);
    assert.equal(meshes.feedAngle, Math.fround(-(state.feed.angle % (2 * Math.PI))));
    assert.equal(meshes.takeAngle, Math.fround(state.takeUp.angle % (2 * Math.PI)));
    assert.equal(meshes.feedRadius, Math.fround(state.feed.radius));
    assert.equal(meshes.takeRadius, Math.fround(state.takeUp.radius));
    assert.equal(meshes.perforationPhase, state.filmAdvanced % stock.pitch);

    // Packed film annulus and total strip length, with room for accumulation roundoff.
    for (const reel of [state.feed, state.takeUp]) {
      const geometricRadius = Math.sqrt(hubRadius ** 2 + (stock.thickness * reel.length) / Math.PI);
      closeTo(reel.radius, geometricRadius, 3 * Number.EPSILON * geometricRadius);
    }
    const tapeLength = state.feed.length + state.takeUp.length - state.feed.extension - state.takeUp.extension;
    const roundoff = 12 * Number.EPSILON * (1 + state.workSteps) * filmLength;
    closeTo(tapeLength, filmLength, roundoff);
    const seconds = Math.max(0, frame / rate - cue);
    const onRamp = Math.min(seconds, ramp);
    const travel = lineSpeed * (onRamp ** 2 / (2 * ramp) + Math.max(0, seconds - ramp));
    closeTo(state.filmAdvanced, travel, roundoff);
    return { ...receipt, image, rgba: capture.data };
  };

  const releasedAt = Math.round(cue * rate);
  const spinAt = Math.round((cue + ramp * 0.85) * rate);
  const earlyAt = rate * 3;
  const lastAt = rate * 36;
  const initial = await take(0, { save: 'initial' });
  const cued = await take(releasedAt);
  assert.deepEqual(cued.rgba, initial.rgba);
  assert.equal(cued.state.motorTorque, 0);
  assert.equal(cued.state.feed.angularSpeed, 0);
  assert.equal(cued.state.takeUp.angularSpeed, 0);
  const controlAtRest = await take(releasedAt, { select: 'dragControl' });
  assert.deepEqual(controlAtRest.rgba, cued.rgba);

  const spin = await take(spinAt, { save: 'spin' });
  const drag = await take(spinAt, { select: 'dragControl' });
  assert.equal(spin.state.motorTorque, drag.state.motorTorque);
  assert.ok(spin.state.motorTorque > 0 && spin.state.motorTorque < driveTorque);
  assert.ok(spin.state.feed.tension > 0 && spin.state.takeUp.angularSpeed > drag.state.takeUp.angularSpeed);
  assert.ok(spin.state.takeUp.angle > drag.state.takeUp.angle);
  assert.equal(spin.state.filmAdvanced, drag.state.filmAdvanced);
  assert.deepEqual(spin.state.feed, drag.state.feed);
  const early = await take(earlyAt);
  const late = await take(lastAt, { save: 'wound' });
  assert.equal(late.state.lineSpeed, lineSpeed);
  assert.ok(early.state.takeUp.tension > 0 && late.state.takeUp.tension > 0 && late.state.feed.tension > 0);
  assert.ok(late.state.feed.radius < early.state.feed.radius && early.state.feed.radius < initialRadius);
  assert.ok(late.state.takeUp.radius > early.state.takeUp.radius && early.state.takeUp.radius > hubRadius);
  assert.ok(late.state.feed.angularSpeed > early.state.feed.angularSpeed);
  assert.ok(late.state.takeUp.angularSpeed < early.state.takeUp.angularSpeed);
  const held = await take(lastAt, { compare: 'wound' });
  await take(lastAt + rate);
  const restored = await take(spinAt, { restore: 'spin', compare: 'spin' });
  const replay = await take(lastAt, { compare: 'wound' });
  const rewound = await take(0, { restore: 'initial', compare: 'initial' });
  assert.equal(held.snapshot, late.snapshot);
  assert.equal(restored.snapshot, spin.snapshot);
  assert.equal(replay.snapshot, late.snapshot);
  assert.equal(rewound.snapshot, initial.snapshot);

  const spinPixels = differentPixels(spin.rgba, initial.rgba);
  const loadPixels = differentPixels(spin.rgba, drag.rgba);
  const windingPixels = differentPixels(early.rgba, late.rgba);
  assert.ok(
    spinPixels > 500 && loadPixels > 150 && windingPixels > 500,
    'Accepted rotation, bearing load, and winding must each move visible pixels.',
  );
  const output = 'test-results/projector-film';
  await mkdir(output, { recursive: true });
  await Promise.all([
    writeFile(output + '/' + backend + '-cued.png', cued.image),
    writeFile(output + '/' + backend + '-spin.png', spin.image),
    writeFile(output + '/' + backend + '-loaded.png', drag.image),
    writeFile(output + '/' + backend + '-wound.png', late.image),
  ]);
  const closed = await page.evaluate(() => window.projectorFilm.dispose());
  assert.equal(closed.validation, null);
  assert.deepEqual([...errors, ...closed.errors], []);
  console.log(
    JSON.stringify({
      backend,
      spin: { loaded: drag.state.takeUp.angularSpeed, driven: spin.state.takeUp.angularSpeed },
      early: { feed: early.state.feed, takeUp: early.state.takeUp },
      wound: { feed: late.state.feed, takeUp: late.state.takeUp, gateTravel: late.state.filmAdvanced },
      spinPixels,
      loadPixels,
      windingPixels,
      snapshot: late.snapshot,
      snapshotBytes: late.snapshotBytes,
      workSteps: late.state.workSteps,
    }),
  );
} finally {
  await close();
}
