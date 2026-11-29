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
    const { mountGranularFlowFilm } = await import('/packages/physics/tests/granular-flow-film.fixture.js');
    window.granularFlowFilm = await mountGranularFlowFilm();
  });

  async function sample(tick, action) {
    const { image, ...state } = await page.evaluate((input) => window.granularFlowFilm.sample(input), { tick, action });
    const png = Buffer.from(image, 'base64');
    const pixels = await decodePNG(png);
    assert.equal(state.tick, tick);
    assert.equal(state.refusedVolume, 0);
    const budgetSlack = (2 * state.cellCount + 64 * tick) * Number.EPSILON * state.initialMass;
    assert.ok(Math.abs(state.mass + state.depositMass - state.initialMass) <= budgetSlack);
    assert.ok(Math.abs(state.requestedVolume * state.solidDensity - state.depositMass) <= budgetSlack);
    assert.ok(Math.abs(state.depositVolume * state.solidDensity - state.depositMass) <= budgetSlack);
    assert.ok(Math.abs(state.meshDepositVolume - state.depositVolume) <= state.meshRoundingBound);
    return { state, png, pixels };
  }

  function exact(actual, expected) {
    assert.deepEqual(actual.state, expected.state);
    assert.deepEqual(actual.pixels.data, expected.pixels.data);
  }

  const release = await sample(1);
  assert.equal(release.state.valleyVolume, 0);
  assert.equal(release.state.valleyDeposit, 0);
  exact(await sample(1), release);

  const slope = await sample(420, 'save');
  assert.ok(slope.state.front > release.state.front && slope.state.centre[0] > release.state.centre[0]);
  assert.ok(slope.state.maxSpeed > 10 && slope.state.valleyVolume === 0);

  const valley = await sample(1020);
  assert.ok(valley.state.front > 0 && valley.state.valleyVolume > 5000);
  assert.equal(valley.state.crest.bedElevation, release.state.crest.bedElevation);
  assert.equal(valley.state.crest.depth, 0);
  assert.ok(valley.state.southOfSpur > valley.state.northOfSpur);

  const deposited = await sample(2160);
  assert.ok(deposited.state.valleyDeposit > valley.state.valleyDeposit);
  assert.ok(deposited.state.southOfSpur > 1000 && deposited.state.northOfSpur > 1000);
  assert.ok(deposited.state.valleyVolume < valley.state.valleyVolume);
  assert.ok(deposited.state.depositMass > 0.8 * deposited.state.initialMass);
  assert.ok(deposited.state.maximumRaised > 1);
  exact(await sample(2160), deposited);
  exact(await sample(420, 'restore'), slope);
  exact(await sample(1020), valley);
  exact(await sample(2160), deposited);
  exact(await sample(1), release);
  exact(await sample(2160), deposited);

  const releasedPixels = changed(release.pixels, slope.pixels);
  const deflectedPixels = changed(slope.pixels, valley.pixels);
  const depositedPixels = changed(valley.pixels, deposited.pixels);
  assert.ok(
    releasedPixels > 400 && deflectedPixels > 400 && depositedPixels > 300,
    JSON.stringify({ releasedPixels, deflectedPixels, depositedPixels }),
  );

  assert.deepEqual(await page.evaluate(() => window.granularFlowFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);

  if (process.env.MARGO_KEEP_GRANULAR_FLOW_FRAMES === '1') {
    const path = 'packages/physics/test-results/granular-flow-film';
    await mkdir(path, { recursive: true });
    for (const [phase, take] of Object.entries({ release, slope, valley, deposited }))
      await writeFile(`${path}/${backend}-${phase}.png`, take.png);
  }
  console.log(
    `${backend} EARTH-02: ${slope.state.maxSpeed.toFixed(2)} m/s down the chute, ` +
      `${valley.state.valleyVolume.toFixed(1)} m³ mobile across the receiving valley entrance, ` +
      `${deposited.state.depositVolume.toFixed(1)} m³ consolidated including ${deposited.state.valleyDeposit.toFixed(1)} m³ in the valley. ` +
      `${releasedPixels}/${deflectedPixels}/${depositedPixels} pixels changed. Snapshot and pixel replay ${deposited.state.hash}.`,
  );
} finally {
  await close();
}
