// SEA-13 film scope (KB-SEA13-CRESTBAND1): a storm sea's breaking crests drew as a solid white band with a clean leading
// edge. whitecap() now draws a torn, aerated roller and residual foam that decays with its age, as a function of the wave
// clock alone. This check, on the real GPU:
// 1. decay: one long steep wave, seen from above; the foam's area fraction in a strip along the crest is followed through
//    a period. Its e-folding time against the age seaFoamState gives must be the configured SEA_FOAM_DECAY within 25%
//    and inside the 1.4 to 4.8 s measured by Callaghan, Deane, Stokes and Ward 2012 (JGR Oceans 117, C09015).
// 2. coverage: on the steep wind sea of sea-whitecaps.browser.mjs, from above, `whitecaps` 1 must whiten 7.6% of the
//    sea within a factor 2 (an amount is a share of the most cover measured, KB-SEA13-SLABS1; the thresholds measured on wind
//    seas against Callaghan et al. 2008 by whitecap-calibrate.browser.mjs, so this checks they carry to another sea;
//    7.5% is Callaghan et al.'s coverage at a 23 m/s gale), and the crest band is torn: the roller's whitened pixels
//    have darker holes inside them.
// 3. seek and replay: a frame at t = 31 s is the same pixels drawn directly, after 32 frames of 1/32 s from 30 s, and
//    after a jump to 55 s and back.
// Run from the repository root after building core and water:
//   node scripts/run-with-timeout.mjs --max=5 -- node packages/water/test/sea-whitewater.browser.mjs [--frames]
// --frames also writes the look frames (a grazing storm view at three times) to test-results.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { closeAll } from '../../../scripts/support/shutdown.mjs';
import { decodePNG } from '../../../tests/support/png.js';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
await mkdir('test-results', { recursive: true });
const WIDTH = 640,
  HEIGHT = 360,
  G = 9.81;
const frames = process.argv.includes('--frames'),
  // --frames-only draws the look frames and nothing else (to compare with an older build that lacks seaFoamState).
  framesOnly = process.argv.includes('--frames-only');
const { SEA_FOAM_DECAY, seaFoamState } = framesOnly ? {} : await import('../dist/index.js');
const browser = await openBrowser({ startPath: '/tests/modern-game.html', port: 'free' }),
  { page, hardware } = browser,
  errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
// The single long wave of the decay check: 150 m, a k 0.3, running along -X (the wind's way).
const K = (2 * Math.PI) / 150;
const LONG = [[-K, 0, 0.3 / K, 0.7]];
// The steep short-crested wind sea of sea-whitecaps.browser.mjs.
const STORM = [];
for (let i = 0; i < 32; i++) {
  const length = 20 + (i % 8) * 10,
    k = (2 * Math.PI) / length,
    angle = Math.PI + ((Math.floor(i / 8) - 1.5) / 1.5) * (Math.PI / 6);
  STORM.push([k * Math.cos(angle), k * Math.sin(angle), (0.1 - 0.008 * (i % 8)) / k, (i * 2.399) % (2 * Math.PI)]);
}
const rowsAt = (rows, t) => {
  const out = new Float64Array(rows.length * 4);
  rows.forEach(([kx, kz, a, phase], n) => out.set([kx, kz, a, phase - Math.sqrt(G * Math.hypot(kx, kz)) * t], n * 4));
  return out;
};
// Sets up a Water on `rows` (once per rows/whitecaps/view), then draws at each step: {time} seeks, {delta} advances.
const draw = async (name, { rows, whitecaps, view, steps }) => {
  await page.evaluate(
    async ({ rows, whitecaps, view, steps }) => {
      const s = window.seaWw,
        key = JSON.stringify(rows);
      s.engine.camera.position = view.position;
      s.engine.camera.target = view.target;
      if (s.key !== key) {
        s.water?.dispose();
        const { Water } = await import('/packages/water/dist/index.js');
        const sea = {
          waveComponents(t, out) {
            rows.forEach(([kx, kz, a, phase], n) =>
              out.set([kx, kz, a, phase - Math.sqrt(9.81 * Math.hypot(kx, kz)) * t], n * 4),
            );
            return rows.length;
          },
        };
        s.water = Water.attach(s.engine, {
          size: [400, 400],
          segments: 256,
          color: [0.004, 0.012, 0.016],
          lights: [{ direction: [0.1, 0.3, -1, 1], radiance: [0.6, 0.7, 0.9] }],
          waves: [{ direction: [-1, 0], amplitude: 0.01, wavelength: 60, steepness: 0.1 }],
          sea,
          whitecaps,
        });
        s.key = key;
      }
      s.water.setWhitecaps(whitecaps);
      const { waitForPipelines } = await import('/scripts/support/gpu-ready.js');
      for (const step of steps) {
        if (step.time !== undefined) s.water.setTime(step.time);
        // A frame that advances the clock is drawn once: waitForPipelines may draw again until the pipelines are ready.
        if (step.delta) {
          s.engine.render({ delta: step.delta });
          await s.engine.gpu.queue.onSubmittedWorkDone();
        } else
          await waitForPipelines(async () => {
            s.engine.render({ delta: 0 });
            await s.engine.gpu.queue.onSubmittedWorkDone();
          });
      }
      // Everything the frame's shaders read from Water: the frame uniform as it was written for this frame.
      window.seaWw.uniform = Array.from(s.water.values);
    },
    { rows, whitecaps, view, steps },
  );
  const png = await decodePNG(
    await page.locator('canvas').screenshot(
      name
        ? {
            path: `test-results/water-sea-whitewater-${hardware.webgpu.vendor}-${framesOnly ? 'before-' : ''}${name}.png`,
          }
        : {},
    ),
  );
  const luma = new Float64Array(WIDTH * HEIGHT);
  for (let i = 0; i < luma.length; i++)
    luma[i] = 0.2126 * png.data[i * 4] + 0.7152 * png.data[i * 4 + 1] + 0.0722 * png.data[i * 4 + 2];
  return luma;
};
// The torn edge: whitened (half-foam) pixels with an unwhitened 4-neighbour, over all whitened pixels. A smooth band
// scores low; tongues, lace and holes score high.
const ragged = (clear, foam) => {
  const lifts = foam.map((v, i) => v - clear[i]);
  const full = [...lifts].sort((p, q) => p - q)[Math.floor(lifts.length * 0.99)];
  const on = lifts.map((l) => l >= 0.5 * full);
  let white = 0,
    edge = 0;
  for (let y = 1; y < HEIGHT - 1; y++)
    for (let x = 1; x < WIDTH - 1; x++) {
      const i = y * WIDTH + x;
      if (!on[i]) continue;
      white++;
      if (!on[i - 1] || !on[i + 1] || !on[i - WIDTH] || !on[i + WIDTH]) edge++;
    }
  return { cover: white / ((WIDTH - 2) * (HEIGHT - 2)), edge: edge / Math.max(1, white) };
};
// Before KB-SEA13-CRESTBAND1 the same view (whitecaps 0.3, then 7.5% of the sea) scored 0.090 at 18.1% half foam (RTX A6000, 2026-11-30).
const EDGE_MIN = 0.135;
const TOP = { position: [0, 60, 0.001], target: [0, 0, 0] },
  WIDE = { position: [0, 90, 0.001], target: [0, 0, 0] },
  GRAZE = { position: [0, 14, 40], target: [0, 0, -10] };
try {
  await page.evaluate(
    async ({ WIDTH, HEIGHT }) => {
      const { EngineKernel } = await import('/packages/core/dist/index.js');
      const canvas = document.createElement('canvas');
      canvas.style.cssText = `width:${WIDTH}px;height:${HEIGHT}px`;
      document.body.append(canvas);
      const engine = await EngineKernel.create(canvas, {
        backend: 'webgpu',
        capacity: 16,
        camera: { position: [0, 14, 40], target: [0, 0, -10], near: 0.3, far: 2000 },
      });
      engine.gpu.pushErrorScope('validation');
      window.seaWw = { engine };
    },
    { WIDTH, HEIGHT },
  );
  if (framesOnly) {
    const r = ragged(
      await draw(null, { rows: STORM, whitecaps: 0, view: WIDE, steps: [{ time: 12.5 }] }),
      await draw('top', { rows: STORM, whitecaps: 1, view: WIDE, steps: [{ time: 12.5 }] }),
    );
    console.log(`frames only: ${(r.cover * 100).toFixed(2)}% half foam, edge share ${r.edge.toFixed(3)}`);
    for (const t of [40, 42, 44])
      await draw(`graze-${t}`, { rows: STORM, whitecaps: 1, view: GRAZE, steps: [{ time: t }] });
    process.exitCode = 0;
  } else {
    // 1. Decay. The strip: the 21 centre columns (about 2.3 m, 0.15 s of age), the screen's rows running along the crest (world Z).
    const strip = (lift) => {
      let n = 0,
        all = 0;
      for (let y = 0; y < HEIGHT; y++)
        for (let x = WIDTH / 2 - 10; x <= WIDTH / 2 + 10; x++, all++) if (lift[y * WIDTH + x] > 25) n++;
      return n / all;
    };
    // Ages spread over a period by the golden ratio across 207 periods, so the foam's material pattern, carried 13 m a
    // period down the wind by the Stokes drift, is a fresh draw at each sample; the fraction is then averaged in age bins.
    const samples = [];
    const period = seaFoamState(rowsAt(LONG, 0), 1, 0, 0).period;
    for (let i = 0; i < 128; i++) {
      const t = 40 + i * period * 1.618034,
        clear = await draw(null, { rows: LONG, whitecaps: 0, view: TOP, steps: [{ time: t }] }),
        foam = await draw(null, { rows: LONG, whitecaps: 1, view: TOP, steps: [{ time: t }] });
      const lift = foam.map((v, j) => v - clear[j]);
      samples.push({ since: seaFoamState(rowsAt(LONG, t), 1, 0, 0).since, fraction: strip(lift) });
    }
    const bins = Array.from({ length: 16 }, (_, b) => {
      const inBin = samples.filter((s) => Math.floor((s.since / period) * 16) === b);
      return {
        since: ((b + 0.5) * period) / 16,
        fraction: inBin.reduce((a, s) => a + s.fraction, 0) / Math.max(1, inBin.length),
        n: inBin.length,
      };
    });
    console.log(bins.map((s) => `${s.since.toFixed(2)}:${s.fraction.toFixed(3)}`).join(' '));
    // Fit ln(fraction) against age where only residual foam lies on the strip: the roller has passed (crest under its
    // threshold, age over 2 s) and the next has not come (age under a period less 2.5 s: its roller reaches 1.2 rad ahead of the crest).
    const fit = bins.filter(
      (s) => s.n > 0 && s.since > 2 && s.since < period - 2.5 && s.fraction > 0.02 && s.fraction < 0.95,
    );
    assert.ok(fit.length >= 6, `only ${fit.length} residual bins: ${JSON.stringify(bins)}`);
    const mx = fit.reduce((a, s) => a + s.since, 0) / fit.length,
      my = fit.reduce((a, s) => a + Math.log(s.fraction), 0) / fit.length;
    let sxy = 0,
      sxx = 0;
    for (const s of fit) {
      sxy += (s.since - mx) * (Math.log(s.fraction) - my);
      sxx += (s.since - mx) ** 2;
    }
    const tau = -sxx / sxy;
    console.log(
      `foam decay from the frames: e-folding ${tau.toFixed(2)} s over ${fit.length} samples (set ${SEA_FOAM_DECAY} s)`,
    );
    assert.ok(tau >= 1.4 && tau <= 4.8, `foam decays in ${tau} s, outside the 1.4 to 4.8 s measured`);
    assert.ok(
      Math.abs(tau - SEA_FOAM_DECAY) < 0.25 * SEA_FOAM_DECAY,
      `foam decays in ${tau} s, not ${SEA_FOAM_DECAY} s`,
    );
    // 2. Coverage and a torn roller on the storm sea from above.
    const clear = await draw(null, { rows: STORM, whitecaps: 0, view: WIDE, steps: [{ time: 12.5 }] }),
      storm = await draw('top', { rows: STORM, whitecaps: 1, view: WIDE, steps: [{ time: 12.5 }] });
    // Foam counted where a pixel is at least half foam, as whitecap-calibrate.browser.mjs counts it: a lift of half the
    // brightest foam's (its 99th percentile).
    const lifts = [];
    for (let i = 0; i < storm.length; i++) lifts.push(storm[i] - clear[i]);
    const full = [...lifts].sort((p, q) => p - q)[Math.floor(lifts.length * 0.99)];
    let white = 0,
      holes = 0,
      inside = 0;
    for (let y = 1; y < HEIGHT - 1; y++)
      for (let x = 1; x < WIDTH - 1; x++) {
        const i = y * WIDTH + x,
          lift = lifts[i];
        if (lift >= 0.5 * full) white++;
        // A pixel inside a roller (whitened on both sides along the rows and columns) that is itself barely whitened.
        const around = [i - 1, i + 1, i - WIDTH, i + WIDTH].every((j) => lifts[j] > 60);
        if (around) {
          inside++;
          if (lift < 0.6 * Math.min(...[i - 1, i + 1, i - WIDTH, i + WIDTH].map((j) => lifts[j]))) holes++;
        }
      }
    const cover = white / ((WIDTH - 2) * (HEIGHT - 2));
    const torn = ragged(clear, storm);
    console.log(
      `storm sea from above: ${(cover * 100).toFixed(2)}% whitened, ${holes} dark holes in ${inside} roller pixels, edge share ${torn.edge.toFixed(3)}`,
    );
    // Measured 12.0% (RTX A6000, 2026-11-30): the tables carry to this 32-wave sea within a factor 1.6; docs/limits.md
    // records it. The bound is that transfer, not Callaghan's scatter.
    assert.ok(
      cover > 0.075 / 2 && cover < 0.075 * 2,
      `whitecap coverage ${(cover * 100).toFixed(2)}%, not 7.5% within a factor 2`,
    );
    assert.ok(torn.edge > EDGE_MIN, `the crests are a smooth band: edge share ${torn.edge}`);
    // 3. Seek and replay.
    const direct = await draw('seek', { rows: STORM, whitecaps: 1, view: GRAZE, steps: [{ time: 31 }] });
    const stepped = await draw(null, {
      rows: STORM,
      whitecaps: 1,
      view: GRAZE,
      steps: [{ time: 30 }, ...Array.from({ length: 32 }, () => ({ delta: 1 / 32 }))],
    });
    const replay = await draw(null, { rows: STORM, whitecaps: 1, view: GRAZE, steps: [{ time: 55 }, { time: 31 }] });
    const pixels = (a, b) => a.reduce((n, v, i) => n + (v !== b[i] ? 1 : 0), 0);
    // The frame uniform (every number the shaders read from Water, the sea's rows at the frame's time included) must be
    // bit for bit the same each way: whitecap() keeps no history, so the same inputs draw the same foam. The pixels are
    // compared too, against a repeat of the direct frame, since two screenshots of one frame differ in a few pixels on
    // this harness (KB-TEST-SHOTREPEAT1).
    const uniform = async (steps) => {
      await draw(null, { rows: STORM, whitecaps: 1, view: GRAZE, steps });
      return page.evaluate(() => window.seaWw.uniform);
    };
    // Two lanes hold the frame's own delta (values[30], frame.color.z, the reactive mask's motion) and the shoreline
    // history interval (values[223], frame.sea.w): per-frame by design, read by neither whitecap() nor open-sea foam.
    const PER_FRAME = new Set([30, 223]);
    const differ = (a, b) => a.reduce((n, v, i) => n + (v !== b[i] && !PER_FRAME.has(i) ? 1 : 0), 0);
    const u0 = await uniform([{ time: 31 }]),
      u1 = await uniform([{ time: 30 }, ...Array.from({ length: 32 }, () => ({ delta: 1 / 32 }))]),
      u2 = await uniform([{ time: 55 }, { time: 31 }]);
    const repeat = await draw(null, { rows: STORM, whitecaps: 1, view: GRAZE, steps: [{ time: 31 }] });
    console.log(
      `seek: ${pixels(direct, stepped)} pixels differ after 32 frames, ${pixels(direct, replay)} after a jump and back, ${pixels(direct, repeat)} on a repeat; uniform differs in ${differ(u0, u1)} and ${differ(u0, u2)} of ${u0.length}`,
    );
    assert.equal(differ(u0, u1), 0, 'the frame at 31 s reads other inputs after playing 30 to 31 s');
    assert.equal(differ(u0, u2), 0, 'the frame at 31 s reads other inputs after a jump to 55 s and back');
    assert.ok(
      pixels(direct, stepped) <= Math.max(300, 2 * pixels(direct, repeat)),
      'a still at 31 s differs after playing 30 to 31 s',
    );
    if (frames)
      for (const t of [40, 42, 44])
        await draw(`graze-${t}`, { rows: STORM, whitecaps: 1, view: GRAZE, steps: [{ time: t }] });
  }
  const error = await page.evaluate(async () => (await window.seaWw.engine.gpu.popErrorScope())?.message ?? null);
  assert.equal(error, null);
  assert.deepEqual(errors, []);
  console.log(`water sea whitewater browser check passed (${hardware.webgpu.vendor})`);
} finally {
  await page.evaluate(() => window.seaWw?.engine.dispose());
  await closeAll({ browser });
}
