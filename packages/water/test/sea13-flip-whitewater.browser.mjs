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
const output =
  process.env.MARGO_KEEP_SEA13_FLIP_FRAMES === '1' ? 'packages/water/test-results/sea13-flip-whitewater' : '';
if (output) await mkdir(output, { recursive: true });
const capture = async (label) => {
  const png = Buffer.from(await page.evaluate(() => window.flume.pixels()), 'base64');
  if (output) await writeFile(`${output}/${backend}-${label}.png`, png);
  return decodePNG(png);
};
const show = (frame, action) => page.evaluate(([tick, mode]) => window.flume.show(tick, mode), [frame, action]);
const clear = () => page.evaluate(() => window.flume.drawClear());
const total = ({ spray, foam, bubbles }) => spray + foam + bubbles;

function brighterPixels(active, clearWater) {
  let count = 0;
  let sumX = 0;
  for (let i = 0; i < active.width * active.height; i++) {
    const p = 4 * i;
    const delta =
      active.data[p] -
      clearWater.data[p] +
      2 * (active.data[p + 1] - clearWater.data[p + 1]) +
      active.data[p + 2] -
      clearWater.data[p + 2];
    if (delta > 40) {
      count++;
      sumX += i % active.width;
    }
  }
  return { count, centre: count ? sumX / count : 0 };
}

try {
  await page.evaluate(async () => {
    const { mountFlipWhitewater } = await import('/packages/water/test/sea13-flip-whitewater.fixture.js');
    window.flume = await mountFlipWhitewater();
  });
  const initial = await show(0);
  const before = await capture('reservoir');
  assert.equal(total(initial.counts), 0);
  assert.equal(await clear(), initial.hash);
  assert.deepEqual((await capture('reservoir-clear')).data, before.data);

  const approach = await show(15);
  const approaching = await capture('approach');
  assert.equal(await clear(), approach.hash);
  const approachContrast = brighterPixels(approaching, await capture('approach-clear'));

  const impact = await show(29, 'save');
  const active = await capture('overtopping');
  const shutter = (exposure) => page.evaluate((exposure) => window.flume.drawShutter(exposure), exposure);
  assert.equal(await shutter(0), impact.hash);
  const noShutter = await capture('overtopping-no-shutter');
  assert.notDeepEqual(active.data, noShutter.data, 'Airborne velocities produce a visible shutter footprint.');
  assert.equal(await shutter(1 / 48), impact.hash);
  assert.deepEqual((await capture('overtopping-shutter-restored')).data, active.data);
  assert.equal(await clear(), impact.hash);
  const impactContrast = brighterPixels(active, await capture('overtopping-clear'));
  assert.deepEqual(await show(29), impact);
  assert.deepEqual((await capture('overtopping-held')).data, active.data);

  const after = await show(43);
  const downFlume = await capture('runout');
  assert.equal(await clear(), after.hash);
  const afterContrast = brighterPixels(downFlume, await capture('runout-clear'));
  console.log(
    backend,
    JSON.stringify({ initial, approach, impact, after, approachContrast, impactContrast, afterContrast }),
  );

  assert(impact.front > approach.front + 0.45 && after.front > impact.front + 0.25, 'The front crosses the flume.');
  assert(impact.overtopping > 10, 'Accepted liquid particles clear the instrumented sill.');
  assert.equal(initial.fluid, after.fluid, 'The closed flume retains its primary water.');
  assert(
    impact.counts.spray > 0 && impact.counts.foam > 0 && impact.counts.bubbles > 0,
    'All three diffuse phases form.',
  );
  assert(impactContrast.count > 80 && afterContrast.count > 80, 'Diffuse particles brighten the actual composite.');
  assert(afterContrast.centre > approachContrast.centre + 55, 'Whitewater moves along the accepted flow.');

  assert.deepEqual(await show(29, 'restore'), impact);
  assert.deepEqual((await capture('restored')).data, active.data);
  assert.deepEqual(await show(0), initial);
  assert.deepEqual((await capture('rewound')).data, before.data);
  assert.deepEqual(await show(43), after);
  assert.deepEqual((await capture('replayed')).data, downFlume.data);
  assert.equal(initial.counts.sprayCrossings, 0);
  assert(after.counts.sprayCrossings >= impact.counts.sprayCrossings, 'The flume receipt is cumulative.');

  // Every newborn is below the plane. The cylinder offsets and ballistic positions put them all above it after
  // two accepted advances. The return leg, held draw, missed aperture and a slot replaced above the plane add none.
  const included = await page.evaluate(() => window.flume.checkSprayProbe([-0.25, 0.25]));
  const excluded = await page.evaluate(() => window.flume.checkSprayProbe([1, 2]));
  const replaced = await page.evaluate(() => window.flume.checkSprayProbe([-0.25, 0.25], true));
  const uncounted = { spray: 17, foam: 0, bubbles: 0, sprayCrossings: 0 };
  assert.deepEqual(included.birth, uncounted);
  assert.deepEqual(included.through, { ...uncounted, sprayCrossings: 17 });
  assert.equal(included.held.sprayCrossings, 17);
  assert.equal(included.landed.sprayCrossings, 17);
  assert.deepEqual(excluded.through, uncounted);
  assert.deepEqual(replaced, { birth: uncounted, next: uncounted });
  assert.deepEqual(await page.evaluate(() => window.flume.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);
} finally {
  await close();
}
