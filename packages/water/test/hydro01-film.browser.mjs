import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const backend = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

const near = (actual, expected, tolerance) =>
  assert(Math.abs(actual - expected) <= tolerance, JSON.stringify({ actual, expected, tolerance }));
function project([x, y, z], m, image) {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  return [
    (0.5 + (0.5 * (m[0] * x + m[4] * y + m[8] * z + m[12])) / w) * image.width,
    (0.5 - (0.5 * (m[1] * x + m[5] * y + m[9] * z + m[13])) / w) * image.height,
  ];
}
function different(a, b, probes) {
  const visited = new Set();
  const radius = 20;
  for (const [cx, cy] of probes) {
    for (let y = Math.max(0, Math.floor(cy) - radius); y <= Math.min(a.height - 1, Math.floor(cy) + radius); y++) {
      for (let x = Math.max(0, Math.floor(cx) - radius); x <= Math.min(a.width - 1, Math.floor(cx) + radius); x++) {
        const i = 4 * (x + y * a.width);
        if (
          Math.abs(a.data[i] - b.data[i]) +
            Math.abs(a.data[i + 1] - b.data[i + 1]) +
            Math.abs(a.data[i + 2] - b.data[i + 2]) >
          18
        )
          visited.add(i);
      }
    }
  }
  return visited.size;
}

try {
  const { cue, approach, backed, passage, end, fps, first, last, ramp, peak, gauges, cell, nx, nz } =
    await page.evaluate(async () => {
      const { mountHydroFilm } = await import('/packages/water/test/hydro01-film.fixture.js');
      const film = await mountHydroFilm();
      window.hydroFilm = film;
      const { sample, dispose, ...settings } = film;
      return settings;
    });

  const positiveSquare = (time) => Math.max(0, time) ** 2;
  // Integrate the four slope changes of the metered trapezoid, independently of solver forcing and RK stages.
  const added = (t) =>
    (peak / (2 * ramp)) *
    (positiveSquare(t - first) -
      positiveSquare(t - first - ramp) -
      positiveSquare(t - last + ramp) +
      positiveSquare(t - last));
  let maxClosure = 0,
    maxGpuResidual = 0;
  async function get(editFrame, action, measure = false, showWall = true) {
    const { states, ...camera } = await page.evaluate((input) => window.hydroFilm.sample(input), {
      editFrame,
      action,
      measure,
      showWall,
    });
    const shots = await Promise.all(
      states.map(async ({ image, drawn, ...state }) => {
        assert.deepEqual(state.cell, cell);
        assert.equal(state.budget.rain, 0);
        const expected = added(camera.frame / fps);
        const operations = 8 * nx * nz + 64 * (state.substeps + 1);
        const f64bound = operations * Number.EPSILON * Math.max(1, expected);
        near(state.budget.inflow, expected, f64bound);
        near(state.volume + state.budget.out, expected, f64bound);
        near(state.bankedVolume, state.volume, 2 ** -24 * state.volume + f64bound);
        maxClosure = Math.max(maxClosure, Math.abs(state.volume + state.budget.out - expected));
        if (measure) {
          for (const [i, { depth, surface }] of state.samples.entries()) {
            if (depth < 0.0025) assert.equal(drawn[i], null, JSON.stringify({ i, depth, surface, drawn: drawn[i] }));
            else if (depth > 0.004) {
              assert(Number.isFinite(drawn[i]));
              const error = Math.abs(drawn[i] - surface);
              near(drawn[i], surface, 2e-6);
              maxGpuResidual = Math.max(maxGpuResidual, error);
            }
          }
        }
        const png = Buffer.from(image, 'base64');
        return { state, png, pixels: await decodePNG(png) };
      }),
    );
    return { ...camera, shots };
  }

  function exact(a, b) {
    assert.equal(a.frame, b.frame);
    assert.deepEqual(a.matrix, b.matrix);
    for (const [i, { state, pixels }] of a.shots.entries()) {
      assert.deepEqual(state, b.shots[i].state);
      assert.deepEqual(pixels.data, b.shots[i].pixels.data);
    }
  }

  const dry = await get(0, undefined, true);
  exact(await get(cue), dry);
  assert(dry.shots.every(({ state }) => state.volume === 0 && state.wet === 0));
  const beforeGate = await get(cue + approach, 'save');
  assert(beforeGate.shots.every(({ state }) => state.samples[0].depth > 0.02 && state.samples[3].depth === 0));
  const bank = await get(cue + backed, 'save', true);
  const [sluice, open] = bank.shots;
  // Compact concrete abutments are represented with the building-block method
  // (Schubert & Sanders, 2012, https://doi.org/10.1016/j.advwatres.2012.02.012).
  assert(sluice.state.samples[1].depth > 2 * open.state.samples[1].depth);
  assert(sluice.state.samples[3].depth > 0.02 && sluice.state.samples[3].velocity[0] > 0);
  assert(sluice.state.samples[4].depth < 0.003 && open.state.samples[4].depth > 0.016);
  assert.equal(sluice.state.samples[7].depth, 0);
  const onlyWater = await get(cue + backed, undefined, false, false);
  const [hidden, unrestricted] = onlyWater.shots;
  assert.deepEqual(hidden.state, sluice.state);
  const highContrast = different(
    hidden.pixels,
    unrestricted.pixels,
    [1, 3, 4].map((i) => {
      const [x, z] = gauges[i];
      return project(
        [x, Math.min(hidden.state.samples[i].surface, unrestricted.state.samples[i].surface), z],
        bank.matrix,
        hidden.pixels,
      );
    }),
  );
  assert(highContrast > 150, JSON.stringify({ highContrast }));
  const downstream = await get(cue + passage, 'save', true);
  assert(downstream.shots.every(({ state }) => state.samples[5].depth > 0.003 && state.samples[5].velocity[0] > 0));
  const drained = await get(cue + end, undefined, true);
  assert(drained.shots.every(({ state }) => state.budget.out > 0));
  exact(await get(cue + end + 48), drained);
  exact(await get(cue + passage, 'restore'), downstream);
  exact(await get(cue + end), drained);
  exact(await get(cue + backed, 'restore'), bank);
  exact(await get(cue + passage), downstream);
  exact(await get(cue + end), drained);
  exact(await get(cue + approach, 'restore'), beforeGate);
  exact(await get(cue + end), drained);
  exact(await get(0), dry);
  exact(await get(cue + end), drained);
  assert.deepEqual(await page.evaluate(() => window.hydroFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);

  if (process.env.MARGO_KEEP_HYDRO01_FILM_FRAMES === '1') {
    const dir = 'packages/water/test-results/hydro01-film';
    await mkdir(dir, { recursive: true });
    for (const [name, frame] of Object.entries({ dry, beforeGate, bank, downstream, drained })) {
      await writeFile(`${dir}/${backend}-${name}-sluice.png`, frame.shots[0].png);
      if (name === 'bank') await writeFile(`${dir}/${backend}-${name}-open.png`, frame.shots[1].png);
    }
  }
  const samePulse = added(end / fps) * 1000;
  const bankDepth = bank.shots.map(({ state }) => (state.samples[1].depth * 1000).toFixed(1));
  const drainedLitres = drained.shots.map(({ state }) => (state.budget.out * 1000).toFixed(1));
  console.log(
    `${backend} sluice: ${samePulse.toFixed(3)} L metered, ${bankDepth.join('/')} mm backed depth, ${drainedLitres.join('/')} L discharged, ` +
      `${maxClosure.toExponential(2)} m³ mass residual, ${maxGpuResidual.toExponential(2)} m GPU height residual, ${highContrast} changed water pixels, ` +
      `exact replay ${drained.shots.map(({ state }) => state.hash).join('/')}.`,
  );
} finally {
  await close();
}
