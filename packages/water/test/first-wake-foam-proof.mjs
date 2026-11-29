// Opt-in production shot proof. Stage the twelve authored assets in examples/first-wake/assets before running.
// From the repo root: node scripts/run-with-timeout.mjs --max=4 -- node packages/water/test/first-wake-foam-proof.mjs
// Repeat with --compat to run the same scene on the WebGL2 compatibility layer.
import assert from 'node:assert/strict';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { filmAt } from '../../../examples/first-wake/timeline.js';
import { decodePNG } from '../../../tests/support/png.js';
import {
  CLOCK_START,
  loadShotPage,
  openShotPage,
  pageHooks,
  shotStep,
  watchPage,
} from '../../../tools/shot/render.mjs';
import { parseShot, probeFrames, subframeOffsets } from '../../../tools/shot/shot-file.mjs';

const assetBase = 'examples/first-wake/assets';
const assets = [
  'cargo-container.glb',
  'concrete-color.jpg',
  'concrete-normal.jpg',
  'concrete-orm.jpg',
  'dawn.hdr',
  'port-crane.glb',
  'port-office.glb',
  'port-warehouse.glb',
  'quay-bollard.glb',
  'quay-plain.glb',
  'survey-hull.glb',
  'survey-screw.glb',
];
await Promise.all(
  assets.map(async (asset) => {
    const file = join(assetBase, asset);
    const available = await access(file).then(
      () => true,
      () => false,
    );
    assert(available, `Stage the authored First Wake asset ${file} before running the optional film proof.`);
  }),
);
const authored = parseShot(await readFile('examples/first-wake/shot.json', 'utf8'));
const file = parseShot({
  ...authored,
  shot: { ...authored.shot, page: { ...authored.shot.page, query: { ...authored.shot.page.query, foam: 1 } } },
});
const { shot } = file;
const frames = probeFrames(file);
const cues = ['stern', 'bow'];
const offsets = subframeOffsets(shot);
assert.deepEqual([shot.fps, shot.shutter, offsets.length], [24, 180, 2], 'Use the authored production shutter.');
const browser = await openShotPage(file);
const { page, hardware } = browser;
const backend = hardware.compat ? 'webgl2' : 'webgpu';
const adapter = hardware.compat ? hardware.webglRenderer : hardware.webgpu;
const output =
  process.env.MARGO_KEEP_FIRST_WAKE_FRAMES === '1' ? join('test-results', 'first-wake-foam-proof', backend) : undefined;
const hooks = pageHooks(shot);

function cameraAt(seconds) {
  const { position, target, fov } = filmAt(seconds);
  return { position, target, fov };
}

function validateCamera(actual, expected) {
  const numbers = (camera) => [...camera.position, ...camera.target, camera.fov];
  const expectedWords = numbers(expected);
  numbers(actual).forEach((value, i) => {
    assert.ok(
      Math.abs(value - expectedWords[i]) <= 16 * Number.EPSILON * Math.max(1, Math.abs(expectedWords[i])),
      `The probe changed authored camera word ${i}: expected ${expectedWords[i]}, got ${value}.`,
    );
  });
}

async function rewind(seconds, name) {
  const checkpoint = seconds - 2 / shot.fps;
  const later = seconds + 0.25;
  const trace = await page.evaluate(
    ([prior, next]) => {
      const scene = window.firstWake;
      scene.apply({ time: prior });
      const start = scene.foamState();
      scene.apply({ time: next });
      const advanced = scene.foamState();
      scene.apply({ time: prior });
      return { start, advanced, restored: scene.foamState() };
    },
    [checkpoint, later],
  );
  assert(trace.advanced.tick > trace.start.tick, `${name}: advance physics beyond the saved earlier state.`);
  assert.notEqual(trace.start.hash, trace.advanced.hash, `${name}: later accepted state did not advance.`);
  assert.deepEqual(trace.restored, trace.start, `${name}: rewind did not recover the accepted checkpoint.`);
}

async function capture(name, visible, watch) {
  const frame = frames[name];
  const subs = offsets.map((offset) => {
    const seconds = frame / shot.fps + offset;
    return {
      time: { seconds, ms: CLOCK_START + seconds * 1000 },
      state: { time: seconds, foamVisible: visible },
    };
  });
  const rendered = await Promise.race([
    page.evaluate(shotStep, { ...hooks, subs, kept: frame, png: true }),
    watch.failed,
  ]);
  const last = subs.at(-1).time.seconds;
  const live = await page.evaluate(() => {
    const scene = window.firstWake;
    const { position, target, fov } = scene.engine.camera;
    return {
      camera: { position: Array.from(position), target: Array.from(target), fov },
      compat: globalThis.__margoCompat === true,
      foam: scene.foamState(),
    };
  });
  assert.equal(live.compat, Boolean(hardware.compat), 'Use the requested renderer throughout the actual scene.');
  validateCamera(live.camera, cameraAt(last));
  assert.deepEqual(rendered.size, shot.size);
  assert.equal(rendered.samples, shot.msaa, 'Keep the authored scene sample count.');
  const completed = Math.floor(filmAt(last).vesselTime * 60);
  assert.equal(live.foam.tick, completed * 128, `${name}: wrong accepted world time for the authored shutter.`);
  assert.equal(live.foam.portTick, completed - 1, `${name}: wrong published foam tick for the authored shutter.`);
  assert(live.foam.area > 0 && live.foam.visibleCells > 0, `${name}: the shot had no accepted foam.`);
  return { ...live, image: Buffer.from(rendered.png, 'base64'), hash: rendered.sha256, seconds: last };
}

async function run(mode) {
  const watch = watchPage(page);
  try {
    await loadShotPage(browser, file, watch, hooks);
    const result = {};
    for (const name of cues) {
      if (mode === 'replay') await rewind(frames[name] / shot.fps, name);
      const probe = await capture(name, mode !== 'hidden', watch);
      if (output) await writeFile(join(output, `${name}-${mode}.png`), probe.image);
      result[name] = probe;
    }
    for (const asset of assets)
      assert(watch.loaded.has(`/${assetBase}/${asset}`), `The full scene did not load ${asset}.`);
    assert.deepEqual(watch.errors, [], 'The production scene reported errors.');
    return result;
  } finally {
    watch.stop();
  }
}

async function colorDifference(a, b) {
  const [left, right] = await Promise.all([decodePNG(a), decodePNG(b)]);
  assert.deepEqual([left.width, left.height], [right.width, right.height]);
  let changed = 0;
  for (let i = 0; i < left.data.length; i += 4)
    if (
      left.data[i] !== right.data[i] ||
      left.data[i + 1] !== right.data[i + 1] ||
      left.data[i + 2] !== right.data[i + 2]
    )
      changed++;
  return changed;
}

try {
  assert(adapter, 'Run on the requested hardware adapter.');
  if (output) await mkdir(output, { recursive: true });
  const accepted = await run('accepted');
  const restored = await run('replay');
  const hidden = await run('hidden');
  const receipt = {};
  for (const name of cues) {
    const { foam, camera, seconds, hash, image } = accepted[name];
    assert.deepEqual(restored[name].foam, foam, `${name}: accepted foam replay changed.`);
    assert.deepEqual(restored[name].camera, camera, `${name}: replay changed the archived camera.`);
    assert.equal(restored[name].hash, hash, `${name}: the restored full shot changed pixels.`);
    assert.deepEqual(hidden[name].foam, foam, `${name}: the draw-only switch changed accepted physics.`);
    assert.deepEqual(hidden[name].camera, camera, `${name}: the draw-only switch changed the camera.`);
    const changed = await colorDifference(image, hidden[name].image);
    assert(changed >= 32, `${name}: accepted foam changed only ${changed} RGB pixels in the full shot.`);
    receipt[name] = { seconds, foam, camera, rgbaHash: hash, changed };
  }
  console.log(JSON.stringify({ backend, adapter, probes: receipt }));
} finally {
  await browser.close();
}
