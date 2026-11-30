// Checks examples/physics-breakable.html in a real browser: the page loads without console errors, draws a picture
// that is not blank, a cannonball breaks a structure and leaves debris, the blast, the debug view, the bond-strength
// slider and the impact mode work, Reset puts every structure back, and the fracture worker cuts the main thread's cells.
// node scripts/run-with-timeout.mjs --max=10 -- node scripts/physics-breakable-browser-test.mjs [--compat]
// (`--compat` runs the page on the WebGL2 compatibility layer).
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { BLANK, openBrowser } from './browser.js';
import { decodePNG } from '../tests/support/png.js';

const compat = process.argv.includes('--compat');
const port = 5231;
const path = '/examples/physics-breakable.html';
const { page, close } = await openBrowser({ startPath: path, openPath: BLANK, port });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
const text = (selector) => page.locator(selector).textContent();
const broken = async () => Number((await text('#broken-count')).split('/')[0]);
const debris = async () => Number(await text('#debris-count'));
/** Waits until `read` passes `test`, at most 30 s, and returns the value read last. */
async function until(read, test) {
  let value = await read();
  for (let i = 0; i < 120 && !test(value); i++) {
    await page.waitForTimeout(250);
    value = await read();
  }
  return value;
}
try {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`http://127.0.0.1:${port}${path}`);
  await page.waitForSelector('#viewport[data-ready="true"]', { timeout: 180000 });
  // A forced-compatibility run installs the layer by scripts/support/compat-shim.js; the page's own Backend line names
  // the layer only when examples/needs-webgpu.js installed it for a browser without WebGPU.
  assert.equal(await page.evaluate(() => globalThis.__margoCompat === true), compat, 'the wrong device drew the page');
  assert.equal(await broken(), 0, 'a structure broke before anything hit it');

  // Not blank: the frame has light and contrast.
  await page.waitForTimeout(1000);
  const shot = await decodePNG(await page.locator('#viewport').screenshot());
  let sum = 0,
    squares = 0;
  const count = shot.width * shot.height;
  for (let i = 0; i < shot.data.length; i += 4) {
    const y = 0.2126 * shot.data[i] + 0.7152 * shot.data[i + 1] + 0.0722 * shot.data[i + 2];
    sum += y;
    squares += y * y;
  }
  const mean = sum / count,
    spread = Math.sqrt(squares / count - mean * mean);
  assert.ok(mean > 12 && spread > 8, `the frame looks blank: mean ${mean.toFixed(1)}, spread ${spread.toFixed(1)}`);

  // A cannonball along the view breaks the wall and leaves debris; the impulse line names the break.
  await page.click('#shoot');
  assert.ok((await until(broken, (n) => n >= 1)) >= 1, 'the cannonball broke nothing');
  assert.ok((await until(debris, (n) => n > 0)) > 0, 'a break left no debris');
  assert.match(await text('#last-impulse'), /^\d+(\.\d)? N·s \(\d+ pcs\)$/);

  // The debug view draws while debris moves, and comes off again.
  await page.check('#debug-view');
  await page.waitForTimeout(500);
  await page.uncheck('#debug-view');

  // Reset puts every structure back; the blast then breaks at least one.
  await page.click('#reset');
  assert.equal(await until(broken, (n) => n === 0), 0, 'Reset left a structure broken');
  await page.click('#blast');
  assert.ok((await until(broken, (n) => n >= 1)) >= 1, 'the blast broke nothing');

  // Impact mode rebuilds the structures whole, and a ball still breaks one, with the bonds at their weakest.
  await page.selectOption('#mode', 'impact');
  assert.equal(await until(broken, (n) => n === 0), 0, 'impact mode did not rebuild the structures');
  await page.evaluate(() => {
    const slider = document.querySelector('#strength');
    slider.value = slider.min;
    slider.dispatchEvent(new Event('input'));
  });
  await page.click('#shoot');
  assert.ok((await until(broken, (n) => n >= 1)) >= 1, 'the cannonball broke nothing in impact mode');
  await page.waitForTimeout(1500);

  // The fracture worker (BREAK-01 point 6) in this browser: the main thread's cells bit for bit, no fallback allowed.
  const cut = await page.evaluate(async () => {
    const entry = performance.getEntriesByType('resource').find((e) => e.name.includes('/physics/dist/breakable.js'));
    const { createBoxPolyhedron, voronoiFractureAsync, voronoiFractureBox, voronoiFracturePolyhedron } = await import(
      entry.name
    );
    const poly = createBoxPolyhedron(1, 1, 1);
    const sites = voronoiFractureBox([1, 1, 1], { cellCount: 64, seed: 3, pattern: 'radial' }).cells.map((c) => c.site);
    // JSON writes each double in its shortest form that reads back the same, so equal text is equal bits.
    const flat = (r) =>
      JSON.stringify([
        r.work,
        r.adjacencies,
        r.cells.map((c) => [
          c.polyhedron,
          c.centroid,
          c.inertiaTensor,
          ...[c.hullPoints, c.geometry.vertices, c.uvs].map((a) => [...a]),
        ]),
      ]);
    const main = flat(voronoiFracturePolyhedron(poly, sites, 2600));
    const worker = flat(await voronoiFractureAsync(poly, sites, 2600, 1, { fallback: false }));
    return { same: main === worker, size: main.length };
  });
  assert.ok(cut.same && cut.size > 10000, 'the fracture worker gave other cells than the main thread');

  mkdirSync('test-results', { recursive: true });
  await page.screenshot({ path: `test-results/physics-breakable${compat ? '-compat' : ''}.png` });
  assert.equal(await page.locator('#viewport').getAttribute('data-error'), null);
  assert.deepEqual(errors, [], 'console errors:\n' + errors.join('\n'));
} finally {
  await close();
}
console.log(`physics-breakable page check passed (${compat ? 'WebGL2 compat' : 'WebGPU'})`);
