// Opt-in production shot proof. It reads the twelve authored assets from the asset library's underwater-first-wake
// folder (MARGO_ASSET_LIBRARY).
// From the repo root: node scripts/run-with-timeout.mjs --max=4 -- node packages/water/test/first-wake-foam-proof.mjs
// Repeat with --compat to run the same scene on the WebGL2 compatibility layer.
import assert from 'node:assert/strict';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_ASSET_ROOT } from '../../../examples/first-wake/library.js';
import { libraryFolder } from '../../../examples/first-wake/library-folder.mjs';
import { makeTrack, shipVoyage } from '../../../examples/first-wake/sea09.js';
import {
  authoredDuration,
  filmAt,
  useVoyage,
  vessel,
  vesselTimeFor,
  waterlineOffset,
} from '../../../examples/first-wake/timeline.js';
import { legDevice } from '../../../scripts/support/compat-shim.js';
import { firstDifference } from '../../../tests/support/gl-stream.js';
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

const assetBase = libraryFolder();
// The page's ship: the baked voyage, or the level-sea voyage the page sails without it (main.js's loadVoyage).
useVoyage(
  await readFile(join(assetBase, 'voyage-track.bin')).then(
    (bytes) => {
      const [, rate, end] = new Float64Array(bytes.buffer, bytes.byteOffset, 3);
      return makeTrack(
        Float64Array.from(new Float32Array(bytes.buffer.slice(bytes.byteOffset + 24, bytes.byteOffset + bytes.length))),
        rate,
        end,
      );
    },
    () => shipVoyage({ end: Math.ceil(vesselTimeFor(authoredDuration - 4.25)) + 2, seakeeping: false }),
  ),
);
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
    assert(available, `The asset library lacks ${file}: set MARGO_ASSET_LIBRARY before the optional film proof.`);
  }),
);
const master = parseShot(await readFile('examples/first-wake/shot.json', 'utf8'));
// The foam regression keeps its original pixel footprint. The master renders the same camera paths in 4K.
const atMasterSize = process.argv.includes('--master');
const file = atMasterSize ? master : parseShot({ ...master, shot: { ...master.shot, size: [1920, 1080] } });
const { shot } = file;
assert.equal(shot.page.query.contactFoam, 'surface');
assert.deepEqual([shot.page.query.foam, shot.page.query.wetHull], [1, 1]);
const legacy = parseShot({
  ...file,
  shot: { ...shot, page: { ...shot.page, query: { ...shot.page.query, contactFoam: 'depth' } } },
});
const frames = probeFrames(file);
const cues = ['stern', 'bow'];
const offsets = subframeOffsets(shot);
assert.deepEqual([shot.fps, shot.shutter, offsets.length], [24, 180, 2], 'Use the authored production shutter.');
const browser = await openShotPage(file);
const { page, hardware } = browser;
await page.addInitScript(() => {
  const observer = new MutationObserver((mutations) => {
    for (const { target } of mutations) {
      if (target.id === 'viewport' && target.dataset.error) console.error(target.dataset.error);
    }
  });
  observer.observe(document, { attributes: true, attributeFilter: ['data-error'], subtree: true });
});
const backend = hardware.compat ? 'webgl2' : 'webgpu';
// On the WebGL2 layer each capture also records the WebGL2 calls and data it hands the driver (tests/support/gl-stream.js).
// Under ANGLE Direct3D 11 on the RTX A6000 the same calls draw a few pixels one code apart depending on how long the page
// has run, so there the restored shot is held to the accepted one's calls, and its pixels only on every other device
// (KB-FILMS-WAKEREPLAY1, the driver defect of KB-WATER-SETTINGS-COMPAT1).
const device = legDevice(false, hardware),
  driverMoves = device === 'webgl2-layer on ANGLE D3D11';
const adapter = hardware.compat ? hardware.webglRenderer : hardware.webgpu;
const output =
  process.env.MARGO_KEEP_FIRST_WAKE_FRAMES === '1'
    ? join('test-results', atMasterSize ? 'first-wake-4k-proof' : 'first-wake-foam-proof', backend)
    : undefined;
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

// The WebGL2 calls a capture hands the driver to draw its frame. The shot tool's readback of the finished frame
// (capture(): a copyTextureToBuffer the layer lands with bufferSubData of the frame's own bytes) is left out: it carries
// the picture back, so it differs wherever the pixels do and says nothing about the work that drew them.
async function recordDrawing() {
  const stream = (await import('/tests/support/gl-stream.js')).recordGL(),
    shot = globalThis.__margoShot,
    read = shot.capture.bind(shot);
  let parts = null;
  shot.capture = async (...args) => {
    if (!parts) return read(...args);
    parts.push(stream.stop());
    try {
      return await read(...args);
    } finally {
      stream.start();
    }
  };
  globalThis.__wakeCalls = {
    begin() {
      parts = [];
      stream.start();
    },
    end() {
      parts.push(stream.stop());
      const calls = parts.flat();
      parts = null;
      return calls;
    },
  };
}

async function capture(name, mode, watch) {
  const frame = frames[name];
  const wetHullVisible = mode !== 'dry' || name !== 'bow';
  const subs = offsets.map((offset) => {
    const seconds = frame / shot.fps + offset;
    return {
      time: { seconds, ms: CLOCK_START + seconds * 1000 },
      state: { time: seconds, foamVisible: mode !== 'hidden', wetHullVisible, contactLighting: mode !== 'plain' },
    };
  });
  if (hardware.compat) await page.evaluate(() => globalThis.__wakeCalls.begin());
  const rendered = await Promise.race([
    page.evaluate(shotStep, { ...hooks, subs, kept: frame, png: true }),
    watch.failed,
  ]);
  const calls = hardware.compat ? await page.evaluate(() => globalThis.__wakeCalls.end()) : null;
  const last = subs.at(-1).time.seconds;
  const live = await page.evaluate(() => {
    const scene = window.firstWake;
    const { position, target, fov } = scene.engine.camera;
    return {
      camera: { position: Array.from(position), target: Array.from(target), fov },
      compat: globalThis.__margoCompat === true,
      foam: scene.foamState(),
      wet: scene.wetHullState(),
    };
  });
  assert.equal(live.compat, Boolean(hardware.compat), 'Use the requested renderer throughout the actual scene.');
  validateCamera(live.camera, cameraAt(last));
  assert.deepEqual(rendered.size, shot.size);
  assert.equal(rendered.samples, shot.msaa, 'Keep the authored scene sample count.');
  const { sceneTime, vesselTime } = filmAt(last);
  assert.equal(live.wet.visible, wetHullVisible);
  if (live.wet.visible) {
    const { position, heading } = vessel.pose(vesselTime);
    assert.equal(live.wet.heading, heading);
    assert.deepEqual(live.wet.centre, [
      Math.fround(position[0] - waterlineOffset * Math.sin(heading)),
      Math.fround(position[2] - waterlineOffset * Math.cos(heading)),
    ]);
    assert.deepEqual([live.wet.waterTime, live.wet.wakeTime], [sceneTime, vesselTime]);
    assert.deepEqual(live.wet.band, [0.5, 1.5]);
    assert(Number.isFinite(live.wet.minimum) && live.wet.maximum > live.wet.minimum);
  }
  const completed = Math.floor(vesselTime * 60);
  assert.equal(live.foam.tick, completed * 128, `${name}: wrong accepted world time for the authored shutter.`);
  assert.equal(live.foam.portTick, completed - 1, `${name}: wrong published foam tick for the authored shutter.`);
  assert(live.foam.area > 0 && live.foam.visibleCells > 0, `${name}: the shot had no accepted foam.`);
  return { ...live, calls, image: Buffer.from(rendered.png, 'base64'), hash: rendered.sha256, seconds: last };
}

async function run(mode) {
  const watch = watchPage(page);
  try {
    await loadShotPage(browser, mode === 'legacy' ? legacy : file, watch, hooks);
    if (hardware.compat) await page.evaluate(recordDrawing);
    const result = {};
    // Each optical control visits both shots to match the production renderer's prior frame history.
    for (const name of cues) {
      if (mode === 'replay') await rewind(frames[name] / shot.fps, name);
      const probe = await capture(name, mode, watch);
      if (output) await writeFile(join(output, `${name}-${mode}.png`), probe.image);
      result[name] = probe;
    }
    // `loaded` holds the served paths, not the files' paths on disk (KB-FILMS-WAKEHEADING1).
    for (const asset of assets)
      assert(watch.loaded.has(`${DEFAULT_ASSET_ROOT}${asset}`), `The full scene did not load ${asset}.`);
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

async function verifyMaster(accepted) {
  assert.deepEqual(shot.size, [3840, 2160]);
  const plain = await run('plain');
  assert.deepEqual(plain.bow.camera, accepted.bow.camera);
  assert.deepEqual(plain.bow.foam, accepted.bow.foam);
  const changed = await colorDifference(accepted.bow.image, plain.bow.image);
  assert(changed > 0, 'Ambient occlusion must change the production bow at 4K.');
  console.log(JSON.stringify({ backend, adapter, size: shot.size, bow: accepted.bow.hash, changed }));
}

async function verifyFoam(accepted) {
  const restored = await run('replay');
  const hidden = await run('hidden');
  const dry = await run('dry');
  const depthContact = await run('legacy');
  const receipt = {};
  for (const name of cues) {
    const { foam, camera, seconds, hash, image } = accepted[name];
    assert.deepEqual(restored[name].wet, accepted[name].wet, 'Replay changed the wetness inputs.');
    assert.deepEqual(restored[name].foam, foam, `${name}: accepted foam replay changed.`);
    assert.deepEqual(restored[name].camera, camera, `${name}: replay changed the archived camera.`);
    if (restored[name].calls) {
      const difference = firstDifference(accepted[name].calls, restored[name].calls);
      assert.equal(
        difference,
        null,
        `${name}: the restored shot hands WebGL2 other calls: ${JSON.stringify(difference)}`,
      );
    }
    if (!driverMoves) assert.equal(restored[name].hash, hash, `${name}: the restored full shot changed pixels.`);
    else if (restored[name].hash !== hash)
      console.log(
        `${name} on ${device}: the same WebGL2 calls, yet ${await colorDifference(image, restored[name].image)} ` +
          'pixels differ by the driver (docs/known-bugs.md, KB-FILMS-WAKEREPLAY1)',
      );
    assert.deepEqual(hidden[name].foam, foam, `${name}: the draw-only switch changed accepted physics.`);
    assert.deepEqual(hidden[name].camera, camera, `${name}: the draw-only switch changed the camera.`);
    const changed = await colorDifference(image, hidden[name].image);
    assert(changed >= 32, `${name}: accepted foam changed only ${changed} RGB pixels in the full shot.`);
    receipt[name] = { seconds, foam, camera, rgbaHash: hash, changed };
  }
  assert.deepEqual(dry.bow.foam, accepted.bow.foam, 'The wet paint control changed the signed water physics.');
  const wetHullPixels = await colorDifference(accepted.bow.image, dry.bow.image);
  assert(wetHullPixels >= 32, 'The wet hull material did not change the production bow shot.');
  assert.deepEqual(
    depthContact.bow.foam,
    accepted.bow.foam,
    'The contact rendering mode changed the signed water physics.',
  );
  const contactPixels = await colorDifference(accepted.bow.image, depthContact.bow.image);
  assert(contactPixels >= 32, 'Surface contact did not change the production bow shot.');
  console.log(
    JSON.stringify({ backend, adapter, wetHullPixels, contactPixels, wet: accepted.bow.wet, probes: receipt }),
  );
}

try {
  assert(adapter, 'Run on the requested hardware adapter.');
  if (output) await mkdir(output, { recursive: true });
  const accepted = await run('accepted');
  if (atMasterSize) await verifyMaster(accepted);
  else await verifyFoam(accepted);
} finally {
  await browser.close();
}
