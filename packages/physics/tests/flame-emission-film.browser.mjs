import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const name = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const keep = process.env.MARGO_KEEP_FLAME_EMISSION_FRAMES === '1';
const folder = 'packages/physics/test-results/flame-emission-film';

function changed(a, b, witness) {
  const { width, height } = a;
  const [cx, cy] = witness ?? [0, 0];
  const radius = 39;
  let count = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (witness && (x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue;
      const offset = (x + y * width) * 4;
      if (
        Math.abs(a.data[offset] - b.data[offset]) +
          Math.abs(a.data[offset + 1] - b.data[offset + 1]) +
          Math.abs(a.data[offset + 2] - b.data[offset + 2]) >
        12
      )
        count++;
    }
  return count;
}

try {
  await page.evaluate(async () => {
    const { mountFlameEmissionFilm } = await import('/packages/physics/tests/flame-emission-film.fixture.js');
    window.emissionFilm = await mountFlameEmissionFilm();
  });
  if (keep) await mkdir(folder, { recursive: true });

  async function sample(tick, options = {}, label) {
    const { image, ...state } = await page.evaluate((input) => window.emissionFilm.sample(input), { tick, ...options });
    const png = Buffer.from(image, 'base64');
    const pixels = await decodePNG(png);
    assert.equal(state.tick, tick);
    assert.ok(Object.values(state.state).every(Number.isFinite));
    assert.ok(state.state.anomaly < 45, JSON.stringify(state));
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

  const blank = await sample(0, {}, 'cold-display');
  assert.equal(blank.state.state.total, 0);
  exact(await sample(0), blank);
  const early = await sample(84, { action: 'save' }, 'hearth-glow');
  assert.ok(early.state.state.total > 0 && early.state.state.nearFloor > 0);
  assert.equal(early.state.state.right, 0);
  assert.ok(changed(blank.pixels, early.pixels) > 1200);
  exact(await sample(84), early);

  const end = 480;
  const lean = await sample(end, {}, 'draught');
  const sealed = await sample(end, { control: true }, 'sealed');
  const plumeOnly = await sample(end, { showFloor: false }, 'draught-volume-only');
  const sealedMatched = await sample(end, { control: true, visualGate: true, showFloor: false }, 'sealed-matched');
  const dry = await sample(end, { showEmission: false }, 'display-bypassed');
  const dryControl = await sample(end, { control: true, visualGate: true, showEmission: false });
  assert.deepEqual(lean.state, plumeOnly.state);
  assert.deepEqual(lean.state, dry.state);
  assert.deepEqual(sealed.state, sealedMatched.state);
  assert.deepEqual(dry.pixels.data, dryControl.pixels.data);
  assert.equal(sealed.state.state.right, 0);
  const current = lean.state.state;
  assert.ok(current.right > 0.04 && current.right / current.total > 0.035, JSON.stringify(lean.state));
  assert.ok(current.meanY > early.state.state.meanY + 0.38, JSON.stringify(lean.state));
  assert.ok(
    current.meanX > sealed.state.state.meanX + 0.06,
    JSON.stringify({ lean: lean.state, sealed: sealed.state }),
  );
  assert.ok(lean.state.work.doorOutflow > 0.02 && lean.state.work.doorInflow > 0.02);
  const volumetricPixels = changed(plumeOnly.pixels, dry.pixels);
  const draughtPixels = changed(plumeOnly.pixels, sealedMatched.pixels, lean.state.upper);
  const floorPixels = changed(lean.pixels, plumeOnly.pixels, lean.state.floor);
  assert.ok(
    volumetricPixels > 1800 && draughtPixels > 170 && floorPixels > 85,
    `${volumetricPixels} volume, ${draughtPixels} draught, ${floorPixels} floor`,
  );

  exact(await sample(end), lean);
  exact(await sample(84, { action: 'restore' }), early);
  exact(await sample(end), lean);
  exact(await sample(0), blank);
  exact(await sample(end), lean);
  assert.deepEqual(await page.evaluate(() => window.emissionFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);

  console.log(
    `${name} FIRE-02 kiln: ${current.right.toFixed(4)} W/sr receiving-bay excess, none sealed; ` +
      `centroid rose ${(current.meanY - early.state.state.meanY).toFixed(3)} m and leaned ` +
      `${(current.meanX - sealed.state.state.meanX).toFixed(3)} m relative to the sealed run. ` +
      `${volumetricPixels}/${draughtPixels}/${floorPixels} volume, gate, and floor pixels. ` +
      `Snapshot and RGBA replay ${lean.state.hash}.`,
  );
} finally {
  await close();
}
