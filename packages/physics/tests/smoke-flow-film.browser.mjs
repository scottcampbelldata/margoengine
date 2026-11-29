import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const name = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const keep = process.env.MARGO_KEEP_SMOKE_FLOW_FRAMES === '1';
const folder = 'packages/physics/test-results/smoke-flow-film';

function changed(a, b, witness) {
  const { width, height } = a;
  const [cx, cy] = witness ?? [0, 0];
  const radius = 36;
  let count = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (witness && Math.hypot(x - cx, y - cy) > radius) continue;
      const i = (x + y * width) * 4;
      const difference =
        Math.abs(a.data[i] - b.data[i]) +
        Math.abs(a.data[i + 1] - b.data[i + 1]) +
        Math.abs(a.data[i + 2] - b.data[i + 2]);
      if (difference > 11) count++;
    }
  return count;
}

try {
  await page.evaluate(async () => {
    const { mountSmokeFlowFilm } = await import('/packages/physics/tests/smoke-flow-film.fixture.js');
    window.kilnFilm = await mountSmokeFlowFilm();
  });
  if (keep) await mkdir(folder, { recursive: true });

  async function sample(tick, options, label) {
    const { image, ...state } = await page.evaluate((value) => window.kilnFilm.sample(value), { tick, ...options });
    const png = Buffer.from(image, 'base64');
    const pixels = await decodePNG(png);
    assert.equal(state.tick, tick);
    assert.ok(Object.values(state.mass).every(Number.isFinite));
    assert.ok(Object.values(state.work).every(Number.isFinite));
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

  const clear = await sample(0, {}, 'clear');
  assert.equal(clear.state.mass.total, 0);
  exact(await sample(0), clear);

  const buildup = await sample(96, { action: 'save' }, 'buildup');
  assert.ok(buildup.state.mass.left > 0.01, JSON.stringify(buildup.state));
  assert.equal(buildup.state.mass.right, 0);
  assert.equal(buildup.state.work.doorOutflow, 0);
  assert.equal(buildup.state.work.doorInflow, 0);
  const risePixels = changed(buildup.pixels, clear.pixels);
  assert.ok(risePixels > 1000, String(risePixels));
  exact(await sample(96), buildup);

  const late = 480;
  const exchange = await sample(late, {}, 'exchange');
  const sealed = await sample(late, { control: true }, 'sealed-control');
  const sealedMatched = await sample(late, { control: true, viewGate: true }, 'matched-control');
  const dry = await sample(late, { showVapor: false }, 'dry-open');
  const dryControl = await sample(late, { control: true, viewGate: true, showVapor: false });
  assert.deepEqual(sealedMatched.state, sealed.state);
  assert.deepEqual(dry.state, exchange.state);
  assert.deepEqual(dryControl.pixels.data, dry.pixels.data);
  assert.equal(sealed.state.mass.right, 0);
  assert.equal(sealed.state.work.doorOutflow, 0);
  assert.equal(sealed.state.work.doorInflow, 0);
  assert.ok(exchange.state.mass.right > 0.001, JSON.stringify(exchange.state));
  assert.ok(exchange.state.mass.meanY > buildup.state.mass.meanY + 0.15, JSON.stringify(exchange.state));
  const { doorOutflow, doorInflow, divergenceBefore, divergenceAfter } = exchange.state.work;
  assert.ok(doorOutflow > 0.01 && doorInflow > 0.01, JSON.stringify(exchange.state));
  assert.ok(Math.abs(doorOutflow - doorInflow) < 0.012 * doorOutflow, JSON.stringify(exchange.state));
  assert.ok(divergenceAfter < 0.02 * divergenceBefore, JSON.stringify(exchange.state));

  const opticalPixels = changed(exchange.pixels, dry.pixels);
  const rightPixels = changed(exchange.pixels, sealedMatched.pixels, exchange.state.witness);
  assert.ok(opticalPixels > 1000 && rightPixels > 90, `${opticalPixels} vapor pixels, ${rightPixels} at the witness`);
  exact(await sample(late), exchange);
  exact(await sample(96, { action: 'restore' }), buildup);
  exact(await sample(late), exchange);
  exact(await sample(0), clear);
  exact(await sample(late), exchange);
  assert.deepEqual(await page.evaluate(() => window.kilnFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);

  console.log(
    `${name} FLUID-04 kiln: ${(1000 * exchange.state.mass.right).toFixed(3)} g in the receiving bay, ` +
      `${doorOutflow.toFixed(5)}/${doorInflow.toFixed(5)} m³/s opposed gate flux. ` +
      `${risePixels} rise pixels, ${opticalPixels} open-vapor pixels and ${rightPixels} in the matched receiving patch. ` +
      `Snapshot and RGBA replay ${exchange.state.hash}.`,
  );
} finally {
  await close();
}
