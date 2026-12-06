// Dev GPU check of the drawn-sea guard (tools/shot/sea-waterline.js) on the real Fitzgerald page: fz001 at film time 0,
// where the ride lifts her stern 1.6 m over a trough and her counter clears the sea (KB-WATER-WAKECRAB1). The page is
// opened with the shot driver installed, as a render opens it, drawn still (fitz.still), and the guard run through the
// driver on the page's own depths (fitz.seaDepth), against the sea plus the wakes the Water draws on it (fitz.seaDepth
// `wake`, ShipWakes.sample). It must PASS, so a hull lifted clear by her ride, and her wake's drawdown, are never failed.
// Then the same frame is checked against a physics sea raised 1 m, which stands for the sea drawn 1 m low: it must FAIL.
//   node tools/shot/test/sea-waterline-check.mjs [<shot id, default fz001>] [<film seconds, default 0>]
// Needs the asset library (MARGO_ASSET_LIBRARY) with edmund-fitzgerald/ and its ride bake, and a WebGPU adapter.
// Prints the two reports as JSON; exits 1 when either is not as stated, and when the guard did not run (NOT RUN).
import assert from 'node:assert/strict';
import { openBrowser } from '../../../scripts/browser.js';
import { installShotDriver } from '../driver.js';
import { pixelScript } from '../pixel-script.mjs';
import { shotBrowser } from '../platform.mjs';
import { seaWaterline } from '../sea-waterline.js';
import { CLOCK_EPOCH, CLOCK_START, NOISE_SIZE } from '../render.mjs';
import { blueNoise } from '../pixels.js';
import { readFileSync } from 'node:fs';
import { Cutscene } from '@margoengine/cutscene';

const id = process.argv[2] ?? 'fz001',
  seconds = Number(process.argv[3] ?? 0),
  file = JSON.parse(readFileSync(new URL(`../shots/fitzgerald-${id}.json`, import.meta.url), 'utf8')),
  { camera } = new Cutscene(file).evaluate(seconds),
  [width, height] = file.shot.size;
const browser = await openBrowser({
  startPath: '/examples/fitzgerald/index.html',
  openPath: '/tools/shot/blank.html',
  port: 'free',
  channel: shotBrowser(),
});
try {
  const { page } = browser;
  await page.setViewportSize({ width, height });
  await page.addInitScript({ content: pixelScript() });
  await page.addInitScript({
    content: `Object.defineProperty(globalThis,'__margoSeaWaterline',{value:(${seaWaterline.toString()})})`,
  });
  await page.addInitScript(installShotDriver, {
    seed: file.shot.seed,
    start: CLOCK_START,
    epoch: CLOCK_EPOCH,
    cell: [16, 9],
    cells: 1,
    out: [width, height],
    msaa: null,
    noise: Array.from(blueNoise(NOISE_SIZE)),
    noiseSize: NOISE_SIZE,
  });
  await page.addInitScript((css) => {
    const style = document.createElement('style');
    style.textContent = css;
    // Init scripts run as a document is created, before it may have its root element (as render.mjs adds it).
    const add = () => document.documentElement.appendChild(style);
    if (document.documentElement) add();
    else
      new MutationObserver((_, observer) => {
        if (!document.documentElement) return;
        observer.disconnect();
        add();
      }).observe(document, { childList: true });
  }, file.shot.page.css);
  const errors = [];
  let failed;
  const failure = new Promise((_, reject) => (failed = reject));
  failure.catch(() => {});
  page.on('pageerror', (error) => {
    errors.push(error.message);
    failed(new Error(`the page failed: ${error.message}`));
  });
  await page.goto(`http://127.0.0.1:${browser.server.config.server.port}/examples/fitzgerald/index.html?shot=${id}`, {
    timeout: 600_000,
  });
  // The page's first error ends the wait (a missing asset never makes it ready).
  await Promise.race([page.waitForSelector(file.shot.page.ready, { state: 'attached', timeout: 600_000 }), failure]);
  const run = (lift) =>
    page.evaluate(
      async ({ camera, seconds, lift }) => {
        const { fitz } = globalThis,
          cam = fitz.engine.camera;
        cam.position = camera.position;
        cam.target = camera.target;
        cam.fov = camera.fov;
        await fitz.apply(null, { time: seconds });
        const still = await fitz.still(30);
        const sea = fitz.sea;
        globalThis.__seaCheck = { sea: (x, z) => sea(x, z) + lift };
        const report = await globalThis.__margoShot.seaWaterline({
          hook: 'fitz.seaDepth',
          engine: 'fitz.engine',
          ships: 'fitz.ships',
          sea: '__seaCheck.sea',
        });
        return {
          still: { filmTime: still.filmTime, pose: still.pose, pitch: still.pitch, errors: still.errors },
          report,
        };
      },
      { camera, seconds, lift },
    );
  const correct = await run(0),
    raised = await run(1);
  console.log(JSON.stringify({ shot: id, seconds, correct, raised }, null, 2));
  assert.deepEqual(errors, [], 'the page ran without errors');
  assert.equal(correct.report.result, 'PASS', 'the drawn sea at her waterline is the physics sea');
  assert.equal(raised.report.result, 'FAIL', 'a sea drawn 1 m under the physics sea fails');
} finally {
  await browser.close();
}
