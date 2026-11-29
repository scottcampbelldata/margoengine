import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const { page, hardware, close } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const backend = hardware.compat ? 'WebGL2' : 'WebGPU';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const folder = process.env.MARGO_KEEP_SEA_BUBBLE_FRAMES === '1' ? 'packages/water/test-results/sea-bubble-light' : '';
if (folder) await mkdir(folder, { recursive: true });
const grab = async (label) => {
  const png = Buffer.from(await page.evaluate(() => window.bubbleFilm.pixels()), 'base64');
  if (folder) await writeFile(`${folder}/${backend}-${label}.png`, png);
  return decodePNG(png);
};
const show = (frame, action) =>
  page.evaluate(([frame, action]) => window.bubbleFilm.at(frame, action), [frame, action]);
const control = (mode) => page.evaluate((mode) => window.bubbleFilm.control(mode), mode);
const equalsPixels = (a, b) => a.width === b.width && a.height === b.height && Buffer.compare(a.data, b.data) === 0;

function contrast(a, b) {
  let brighter = 0;
  let different = 0;
  let peak = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const dr = a.data[i] - b.data[i];
    const dg = a.data[i + 1] - b.data[i + 1];
    const db = a.data[i + 2] - b.data[i + 2];
    const change = (dr + 2 * dg + db) / 4;
    brighter += Number(change >= 2);
    different += Number(Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) >= 2);
    peak = Math.max(peak, change);
  }
  return { brighter, different, peak };
}

try {
  const slab = await page.evaluate(async () => {
    const { mountBubbleLight } = await import('/packages/water/test/sea-bubble-light.fixture.js');
    window.bubbleFilm = await mountBubbleLight();
    return window.bubbleFilm.slab;
  });
  // The normal-incidence reflectance of air in water. Qext=2 makes its geometric phase R/(8 pi).
  const phase = ((1.33 - 1) / (1.33 + 1)) ** 2 / (8 * Math.PI);
  const full = Math.exp(-0.6 * 0.4);
  const clipped = Math.exp(-0.6 * 0.15);
  const expected = [
    ...Array(3).fill((1 - full) * phase),
    full,
    ...Array(3).fill((1 - clipped) * phase),
    clipped,
    0,
    0,
    0,
    full,
  ];
  const maximumError = Math.max(...slab.map((value, i) => Math.abs(value - expected[i])));
  assert.equal(slab.length, expected.length);
  assert.ok(maximumError < 2e-6, `${backend} homogeneous, clipped and dark slab ${JSON.stringify({ slab, expected })}`);

  const before = await show(0);
  const beforeImage = await grab('before');
  assert.equal(before.count + before.held + before.area, 0);
  const released = await show(35, 'save');
  assert.ok(
    released.count > 30 && released.held > 0 && released.area > 0 && released.highest < -0.1,
    JSON.stringify(released),
  );
  const releaseImage = await grab('released');
  assert.deepEqual(await show(35), released);
  assert.ok(equalsPixels(await grab('held'), releaseImage), 'Frozen accepted air redraws identical pixels.');
  assert.equal(await control('hidden'), released.hash);
  const hidden = await grab('hidden');
  const glow = contrast(releaseImage, hidden);
  assert.ok(glow.brighter >= 40 && glow.peak >= 3, JSON.stringify(glow));

  assert.equal(await control('occluded'), released.hash);
  const occluded = await grab('occluded');
  assert.equal(await control('occluded-hidden'), released.hash);
  const screenControl = await grab('occluded-hidden');
  assert.ok(equalsPixels(occluded, screenControl), 'The opaque object intercepts the ray before the submerged air.');
  assert.equal(await control('visible'), released.hash);
  assert.ok(equalsPixels(await grab('uncovered'), releaseImage), 'Uncovering restores the same image.');

  const risen = await show(85);
  const risenImage = await grab('risen');
  assert.ok(risen.highest > released.highest + 0.02 && risen.held > 0, JSON.stringify(risen));
  assert.ok(!equalsPixels(risenImage, releaseImage), 'The rising accepted plume changes the rendered image.');
  assert.deepEqual(await show(35, 'restore'), released);
  assert.ok(equalsPixels(await grab('restored'), releaseImage), 'Restoring the checkpoint redraws the same plume.');
  assert.deepEqual(await show(0), before);
  assert.ok(equalsPixels(await grab('rewound'), beforeImage), 'Rewind removes the accepted bubble cloud.');
  assert.deepEqual(await show(85), risen);
  assert.ok(equalsPixels(await grab('replayed'), risenImage), 'Re-advance reproduces the later frame exactly.');
  const contact = (mode) => page.evaluate((mode) => window.bubbleFilm.contact(mode), mode);
  assert.equal(await contact('start'), risen.hash);
  const firstContact = await grab('contact-start');
  assert.ok(contrast(firstContact, risenImage).different > 0, 'The wider contact band is visible.');
  assert.equal(await contact('hold'), risen.hash);
  assert.ok(equalsPixels(await grab('contact-held'), firstContact), 'A hold uses the same input foam history.');
  assert.equal(await contact('rewind'), risen.hash);
  const seek = await grab('contact-rewound');
  assert.equal(await contact('fresh'), risen.hash);
  assert.ok(equalsPixels(await grab('contact-fresh'), seek), 'A backward water clock drops the future foam history.');
  assert.deepEqual(await page.evaluate(() => window.bubbleFilm.dispose()), { errors: [], validation: null });
  assert.deepEqual(errors, []);
  console.log(backend, JSON.stringify({ released, risen, glow, maximumError }));
} finally {
  await close();
}
