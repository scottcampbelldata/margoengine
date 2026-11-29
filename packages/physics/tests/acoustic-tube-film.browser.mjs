import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const name = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const keep = process.env.MARGO_KEEP_ACOUSTIC_TUBE_FRAMES === '1';
const folder = 'packages/physics/test-results/acoustic-tube-film';

function difference(a, b, witness, sign = 0) {
  const { width, height } = a;
  const [cx, cy] = witness ?? [0, 0];
  const radius = 29;
  let count = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (witness && (x - cx) ** 2 + (y - cy) ** 2 > radius * radius) continue;
      const i = (x + width * y) * 4;
      const r = a.data[i] - b.data[i];
      const g = a.data[i + 1] - b.data[i + 1];
      const blue = a.data[i + 2] - b.data[i + 2];
      if (Math.abs(r) + Math.abs(g) + Math.abs(blue) > 12 && (sign === 0 || sign * (r - blue) > 23)) count++;
    }
  return count;
}

try {
  await page.evaluate(async () => {
    const { mountAcousticTubeFilm } = await import('/packages/physics/tests/acoustic-tube-film.fixture.js');
    window.acousticTubeFilm = await mountAcousticTubeFilm();
  });
  if (keep) await mkdir(folder, { recursive: true });

  async function sample(tick, options = {}, label) {
    const { image, ...state } = await page.evaluate((input) => window.acousticTubeFilm.sample(input), {
      tick,
      ...options,
    });
    const bytes = Buffer.from(image, 'base64');
    const pixels = await decodePNG(bytes);
    assert.equal(state.tick, tick);
    assert.equal(state.physical.uWall, 0);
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

  const prepared = await sample(0, {}, 'prepared');
  assert.ok(prepared.state.physical.peak < 1.3 && prepared.state.physical.minimum > -1.1);
  assert.ok(prepared.state.physical.flux > 0);
  exact(await sample(0), prepared);
  const incident = await sample(8, { action: 'save' }, 'incident');
  const wall = await sample(10, {}, 'rigid-cap');
  const reflected = await sample(14, {}, 'reflected');
  const returnPass = await sample(17, {}, 'return');
  const empty = await sample(17, { control: true }, 'silent');
  const hidden = await sample(14, { field: false }, 'display-bypassed');
  assert.equal(empty.state.physical.energy, 0);
  assert.equal(empty.state.physical.flux, 0);
  assert.equal(empty.state.physical.peak, 0);
  assert.deepEqual(hidden.state, reflected.state);
  assert.deepEqual(hidden.pixels.data, empty.pixels.data);

  const a = incident.state.physical;
  const b = reflected.state.physical;
  assert.ok(a.centroid > prepared.state.physical.centroid + 2.7, JSON.stringify(a));
  assert.ok(a.flux > 0 && b.flux < 0, JSON.stringify({ incident: a, reflected: b }));
  assert.ok(a.centroid > a.trough && b.centroid < b.trough, JSON.stringify({ incident: a, reflected: b }));
  assert.ok(wall.state.physical.endPressure > 1.5 * a.peak, JSON.stringify(wall.state));
  const signedSpeed =
    (returnPass.state.physical.centroid - b.centroid) / (returnPass.state.seconds - reflected.state.seconds);
  assert.ok(signedSpeed < -320 && signedSpeed > -355 && returnPass.state.physical.flux < 0, String(signedSpeed));
  assert.ok(b.peak > 0.7 && b.minimum < -0.65);
  assert.ok(b.energy > 0.85 * a.energy && b.energy < 1.15 * a.energy);
  assert.ok(b.positiveWidth > 0.75 * a.positiveWidth && b.positiveWidth < 1.75 * a.positiveWidth, JSON.stringify(b));
  assert.ok(b.negativeWidth > 0.75 * a.negativeWidth && b.negativeWidth < 1.75 * a.negativeWidth, JSON.stringify(b));

  const compressed = difference(reflected.pixels, empty.pixels, reflected.state.positions[0], 1);
  const rarefied = difference(reflected.pixels, empty.pixels, reflected.state.positions[1], -1);
  const cap = difference(wall.pixels, empty.pixels, wall.state.positions[2], 1);
  const travel = difference(incident.pixels, reflected.pixels);
  assert.ok(
    compressed > 300 && rarefied > 300 && cap > 250 && travel > 2600,
    `${compressed} compression, ${rarefied} rarefaction, ${cap} cap, ${travel} travel`,
  );

  exact(await sample(14), reflected);
  exact(await sample(8, { action: 'restore' }), incident);
  exact(await sample(10), wall);
  exact(await sample(14), reflected);
  exact(await sample(17), returnPass);
  exact(await sample(0), prepared);
  exact(await sample(17), returnPass);
  assert.deepEqual(await page.evaluate(() => window.acousticTubeFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);

  console.log(
    `${name} FLUID-05 acoustic tube: ${a.flux.toExponential(3)} to ${b.flux.toExponential(3)} W/m integrated axial intensity, ` +
      `${wall.state.physical.endPressure.toFixed(3)} Pa at the rigid end and ${signedSpeed.toFixed(1)} m/s returning. ` +
      `${compressed}/${rarefied}/${cap}/${travel} compression, rarefaction, cap and travel pixels. ` +
      `Snapshot and RGBA replay ${reflected.state.hash}.`,
  );
} finally {
  await close();
}
