// Draws Margo's day skies on this machine's GPU at the 81 directions of each Kider et al. 2014 capture and records the
// linear RGB the sky writes to the HDR scene (its own units). Run from the repository root after building packages:
//
//   node scripts/run-with-timeout.mjs --max=5 -- node tools/sky-compare/sky-compare.mjs \
//     --out .lane/skycmp/radiance.json [--captures 2013-09-24___07.50.00,...] [--cost .lane/skycmp/cost.json]
//
// Each capture is drawn with: Preetham (`model: 'preetham'`, the default) at turbidity 2 to 10 in 0.5 steps; Bruneton
// (`model: 'bruneton'`) at turbidity 1 to 10 with ground albedo 0 (the default) and 0.2; and HillaireSky
// (`@margoengine/sky/hillaire`) at its defaults. The sun is the capture's computed place (fixture `sun.direction`).
// Bruneton is also drawn in the air inverted from these captures (AIR_MIE, MEASURED_AIR below) as 'bruneton-air'.
// `--append` adds to an existing --out file, so the captures can be split over several capped runs.
// `--cost` instead times frames at 3840 x 2160 (`--width`, `--height`) (indicative only: speed work is deferred in the build phase).
// tools/sky-compare/analyse.mjs turns the radiance file into the tables of docs/sky-model-comparison.md.
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { BLANK, openBrowser } from '../../scripts/browser.js';
import { direction } from './kider-to-xyz.mjs';

const option = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
export const PREETHAM_T = [2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10];
export const BRUNETON_T = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10];
export const BRUNETON_ALBEDO = [0, 0.2];
// Bruneton with the air Bruneton 2016 (sec. 14.2) inverted from these very captures with libRadtran: aerosol optical
// depth at 550 nm 0.0384 x 0.55^-0.816 = 0.063, Cornette-Shanks g 0.704, single-scattering albedo 0.8, over grass
// (albedo about 0.2). Margo's haze at turbidity 3 has an optical depth of (3 - 1) x 0.108 = 0.216 at 550 nm
// (hazeScattering, Preetham et al. 1999), so `mie` 0.29 is that air (turbidity 1.58 alone); 0.15 to 0.73 brackets
// it. `mieColor` 0.889 makes the scattered share 0.8 of the extinction (Margo's Mie scattering is 0.9 of it). Earth's
// ozone is on (`ozone` 1), as in the real air.
export const AIR_MIE = [0.15, 0.22, 0.29, 0.36, 0.44, 0.58, 0.73];
export const MEASURED_AIR = { mieAnisotropy: 0.704, mieColor: [0.889, 0.889, 0.889], ozone: 1 };
const PAGE = '/tools/sky-compare/sky-compare.html';

/** The configurations drawn for one sun direction. */
export function configs(sun) {
  const sunDirection = [...sun];
  return [
    ...PREETHAM_T.map((turbidity) => ({
      kind: 'sky',
      model: 'preetham',
      options: { model: 'preetham', turbidity, sunDirection },
    })),
    ...BRUNETON_ALBEDO.flatMap((groundAlbedo) =>
      BRUNETON_T.map((turbidity) => ({
        kind: 'sky',
        model: 'bruneton',
        options: { model: 'bruneton', turbidity, groundAlbedo, sunDirection },
      })),
    ),
    ...AIR_MIE.map((mie) => ({
      kind: 'sky',
      model: 'bruneton-air',
      options: {
        model: 'bruneton',
        turbidity: 3,
        groundAlbedo: 0.2,
        atmosphere: { ...MEASURED_AIR, mie },
        sunDirection,
      },
    })),
    { kind: 'hillaire', model: 'hillaire', options: { sunDirection } },
  ];
}

async function radiance(page) {
  const fixture = JSON.parse(
      await readFile(option('fixture', 'packages/sky/test/fixtures/kider2014/captures.json'), 'utf8'),
    ),
    only = option('captures')?.split(','),
    out = option('out'),
    results =
      process.argv.includes('--append') && existsSync(out) ? JSON.parse(await readFile(out, 'utf8')) : { runs: [] };
  if (!out) throw new Error('pass --out <file>');
  for (const capture of fixture.captures) {
    if (only && !only.includes(capture.id)) continue;
    // The zenith sample (altitude 90) is read 0.05 degrees off it, where the camera's up vector is defined.
    const dirs = capture.samples.map(([, az, alt]) => direction(az, Math.min(alt, 89.95)));
    const started = Date.now();
    for (const c of configs(capture.sun.direction)) {
      const r = await page.evaluate(([k, o, d]) => window.compare.measure(k, o, d), [c.kind, c.options, dirs]);
      if (r.error || r.errors.length || r.count !== dirs.length)
        throw new Error(
          `${capture.id} ${c.model}: ${JSON.stringify({ error: r.error, errors: r.errors, count: r.count })}`,
        );
      const { sunDirection, ...params } = c.options;
      results.runs = results.runs.filter(
        (x) =>
          !(x.capture === capture.id && x.model === c.model && JSON.stringify(x.params) === JSON.stringify(params)),
      );
      results.runs.push({
        capture: capture.id,
        model: c.model,
        params,
        rgb: r.rgb.map((v) => v.map((x) => +x.toPrecision(6))),
      });
    }
    console.log(
      `${capture.id}: ${configs(capture.sun.direction).length} skies in ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );
    await writeFile(out, JSON.stringify(results));
  }
}

async function cost(page, hardware) {
  const out = option('cost'),
    sun = [0, Math.sin(0.6), -Math.cos(0.6)],
    rows = {
      adapter: hardware.webgpu,
      note: 'indicative wall-clock ms per frame (build phase): latency waits for the GPU each frame; throughput is the least mean of 7 rounds of 120 frames queued back to back',
    };
  for (const [name, kind, options, rebuild] of [
    ['no sky', 'none', {}, false],
    ['preetham', 'sky', { model: 'preetham', turbidity: 3, sunDirection: sun }, false],
    ['bruneton', 'sky', { model: 'bruneton', turbidity: 3, sunDirection: sun }, false],
    ['bruneton, tables rebuilt every frame', 'sky', { model: 'bruneton', turbidity: 3, sunDirection: sun }, true],
    [
      'bruneton, albedo 0.2, rebuilt every frame',
      'sky',
      { model: 'bruneton', turbidity: 3, groundAlbedo: 0.2, sunDirection: sun },
      true,
    ],
    ['hillaire', 'hillaire', { sunDirection: sun }, false],
  ]) {
    rows[name] = await page.evaluate(([k, o, r]) => window.compare.cost(k, o, 120, r), [kind, options, rebuild]);
    console.log(name, JSON.stringify(rows[name]));
  }
  await writeFile(out, JSON.stringify(rows, null, 1));
}

const timing = !!option('cost');
const port = 'free',
  context = await openBrowser({ startPath: PAGE, openPath: BLANK, port }),
  { page, hardware } = context;
try {
  page.setDefaultTimeout(240000);
  const query = timing ? `?w=${option('width', 3840)}&h=${option('height', 2160)}&fov=60` : '';
  await page.goto(`http://127.0.0.1:${context.server.config.server.port}${PAGE}${query}`);
  await page.waitForFunction(() => window.ready, null, { timeout: 120000 });
  console.log('adapter', JSON.stringify(hardware.webgpu));
  if (timing) await cost(page, hardware);
  else await radiance(page);
} finally {
  await context.close();
}
