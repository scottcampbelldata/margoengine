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
  for (let i = 0; i < a.data.length; i += 4)
    if (
      Math.abs(a.data[i] - b.data[i]) +
        Math.abs(a.data[i + 1] - b.data[i + 1]) +
        Math.abs(a.data[i + 2] - b.data[i + 2]) >
      12
    )
      count++;
  return count;
}

try {
  await page.evaluate(async () => {
    const { mountRockfallFilm } = await import('/packages/physics/tests/rockfall-film.fixture.js');
    window.rockfallFilm = await mountRockfallFilm();
  });

  async function sample(tick, options = {}) {
    const { image, ...receipt } = await page.evaluate((input) => window.rockfallFilm.sample(input), {
      tick,
      ...options,
    });
    const png = Buffer.from(image, 'base64');
    const pixels = await decodePNG(png);
    assert.equal(receipt.tick, tick);
    assert.equal(receipt.state.count, 146);
    assert.ok(receipt.state.error <= 128 * Number.EPSILON);
    return { receipt, png, pixels };
  }

  function exact(actual, expected) {
    assert.deepEqual(actual.receipt, expected.receipt);
    assert.deepEqual(actual.pixels.data, expected.pixels.data);
  }

  const release = await sample(0);
  assert.equal(release.receipt.state.apron, 0);
  assert.equal(release.receipt.state.spin, 0);
  exact(await sample(0), release);

  const falling = await sample(145, { action: 'save' });
  const frozen = await sample(145, { frozen: true });
  assert.deepEqual(frozen.receipt, falling.receipt);
  assert.ok(falling.receipt.state.spin > 1 && falling.receipt.state.rotation > 1);
  assert.ok(falling.receipt.state.centre > release.receipt.state.centre + 4);
  assert.ok(falling.receipt.state.energy > release.receipt.state.energy);
  const tumblingPixels = changed(falling.pixels, frozen.pixels);
  assert.ok(tumblingPixels > 150, String(tumblingPixels));
  exact(await sample(145), falling);

  const arriving = await sample(245);
  assert.ok(arriving.receipt.state.apron > falling.receipt.state.apron);
  assert.ok(arriving.receipt.state.apron > 0.45 * arriving.receipt.state.count);
  assert.ok(arriving.receipt.work.planeContacts > 0);

  const deposit = await sample(720);
  assert.equal(deposit.receipt.state.mass, release.receipt.state.mass);
  assert.ok(deposit.receipt.state.apron > 0.8 * deposit.receipt.state.count);
  assert.ok(deposit.receipt.state.support > 0.8 * deposit.receipt.state.count);
  assert.ok(deposit.receipt.state.energy < 0.08 * falling.receipt.state.energy);
  assert.ok(deposit.receipt.work.pairContacts > 0);
  exact(await sample(720), deposit);
  exact(await sample(145, { action: 'restore' }), falling);
  exact(await sample(245), arriving);
  exact(await sample(720), deposit);
  exact(await sample(0), release);
  exact(await sample(720), deposit);

  const releasePixels = changed(release.pixels, falling.pixels);
  const runoutPixels = changed(falling.pixels, arriving.pixels);
  const depositPixels = changed(arriving.pixels, deposit.pixels);
  assert.ok(releasePixels > 500 && runoutPixels > 500 && depositPixels > 300);

  assert.deepEqual(await page.evaluate(() => window.rockfallFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);

  if (process.env.MARGO_KEEP_ROCKFALL_FRAMES === '1') {
    const path = 'packages/physics/test-results/rockfall-film';
    await mkdir(path, { recursive: true });
    for (const [phase, take] of Object.entries({ release, falling, arriving, deposit }))
      await writeFile(`${path}/${backend}-${phase}.png`, take.png);
  }
  console.log(
    `${backend} EARTH-04: frame 145 peaks at ${falling.receipt.state.spin.toFixed(2)} rad/s. ` +
      `Frame 720 has ${deposit.receipt.state.apron}/${deposit.receipt.state.count} apron blocks, ` +
      `${deposit.receipt.state.support} low-speed supported blocks, and ` +
      `${((100 * deposit.receipt.state.energy) / falling.receipt.state.energy).toFixed(2)}% of frame 145 kinetic energy. ` +
      `${releasePixels}/${runoutPixels}/${depositPixels} changing phase pixels and ${tumblingPixels} rotation-only pixels. ` +
      `Snapshot and pixel replay ${deposit.receipt.hash}.`,
  );
} finally {
  await close();
}
