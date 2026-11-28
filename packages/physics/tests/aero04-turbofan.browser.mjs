import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePNG } from '../../../tests/support/png.js';
import { CLOCK_START, openShotPage } from '../../../tools/shot/render.mjs';
import { parseShot } from '../../../tools/shot/shot-file.mjs';
import { assetLibraryRoot } from '../../../vite.config.mjs';

process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const backend = process.argv.includes('--compat') ? 'webgl2' : 'webgpu';
const library = join(assetLibraryRoot(), 'showcase-films', 'technical-films');
const sourceFiles = ['turbofan.glb', 'turbofan-inspection-cover.glb', 'transport-saddles.step'];
const modelHash = '65ce366afd7fd46f254fef43363f7d4cd39b2cc75899e59c3933fc1dcbe02f88';
const setup =
  'Set MARGO_ASSET_LIBRARY to the showcase asset library. Download the CC0 Innerscene turbofan quarter-cutaway e0184203 ' +
  'as showcase-films/technical-films/turbofan.glb, then run examples/showcase-films/author-turbofan-cover.mjs and ' +
  'examples/showcase-films/author-turbofan-fixture.mjs against that library.';
const original = await Promise.all(
  sourceFiles.map(async (file) => {
    try {
      return await readFile(join(library, file));
    } catch (cause) {
      throw new Error(`The original turbofan asset ${file} is missing in ${library}. ${setup}`, { cause });
    }
  }),
);
assert.equal(createHash('sha256').update(original[0]).digest('hex'), modelHash, setup);
assert.ok(
  original.slice(1).every((bytes) => bytes.length > 0),
  setup,
);

const originalShot = JSON.parse(await readFile('examples/showcase-films/inside-turbofan.shot.json', 'utf8'));
originalShot.shot.size = [640, 360];
const file = parseShot(originalShot);
const { probes } = file.shot;
const cases = [probes.hook, probes.bypass, probes.compressors, probes.turbines];
const { close, page, server } = await openShotPage(file);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

function assertPhase(angle, speed, time, slowdown) {
  const wanted = Math.fround(-speed * (time / slowdown));
  assert.equal(angle, wanted, `Original rotor phase ${angle} against ${wanted} radians.`);
}

function assertPhysics(state, operating, time) {
  assert.equal(state.operating, operating);
  assert.equal(state.slowdown, 160);
  const { shaftSpeed, shaft, stations, rotorAngles, guides } = state;
  const { fan, compressor } = shaftSpeed;
  assert.ok(compressor > fan && fan > 0);
  assert.equal(fan, shaft.bypass.speed);
  assert.equal(rotorAngles.compressor.length, 7);
  assert.equal(rotorAngles.turbine.length, 4);
  assertPhase(rotorAngles.fan, fan, time, state.slowdown);
  assertPhase(rotorAngles.innerShaft, fan, time, state.slowdown);
  for (const angle of rotorAngles.compressor) assertPhase(angle, compressor, time, state.slowdown);
  for (let i = 0; i < 4; i++) {
    assertPhase(rotorAngles.turbine[i], i < 2 ? compressor : fan, time, state.slowdown);
  }
  assert.ok(stations.compressor.at(-1).totalPressure > stations.compressor[0].totalPressure);
  assert.ok(stations.exhaust.at(-1).axialVelocity > stations.exhaust[0].axialVelocity);
  assert.ok(shaft.bypass.power > 0 && shaft.compressor.power > 0 && shaft.turbine.power < 0);
  assert.ok(guides.length > 5 && guides.every(({ speed, transitSeconds }) => speed > 0 && transitSeconds > 0));
  for (const [name, row] of Object.entries(shaft)) {
    assert.ok(row.massFlow > 0);
    assert.equal(row.power, -row.torque * row.speed, `Shaft power of ${name}.`);
    assert.ok(Math.abs(row.joules - row.power * (state.tick / 7680)) < 2e-7, `Accepted work of ${name}.`);
    assert.ok(Math.abs(row.angularImpulse - row.torque * (state.tick / 7680)) < 2e-8, `Accepted impulse of ${name}.`);
  }
}

async function start(operating) {
  const url = new URL(file.shot.page.path, `http://127.0.0.1:${server.config.server.port}/`);
  url.search = new URLSearchParams({ ...file.shot.page.query, operating, backend, quality: file.shot.tier });
  await page.goto(url.href, { waitUntil: 'load', timeout: 35_000 });
  await page.waitForFunction(
    () =>
      typeof window.showcase?.turbofanPhysics === 'function' ||
      Boolean(document.querySelector('#viewport')?.dataset.error),
    null,
    { timeout: 25_000, polling: 100 },
  );
  assert.equal(await page.locator('#viewport').getAttribute('data-error'), null);
  await page.evaluate(
    async ({ clock, warmup }) => {
      const driver = window.__margoShot;
      const paint = driver.get('showcase.apply');
      for (let i = 0; i < warmup; i++) {
        await paint({ time: 0 }, { time: 0, kept: null });
        if (!driver.frame(clock)) throw new Error('No frame queued for the original turbofan warm-up.');
        await driver.settle();
      }
    },
    { clock: CLOCK_START, warmup: file.shot.warmup },
  );
}

async function sample(time) {
  const sample = await page.evaluate(
    async ({ time, clock }) => {
      const driver = window.__margoShot;
      const paint = driver.get('showcase.apply');
      await paint({ time }, { time, kept: null });
      if (!driver.frame(clock)) throw new Error('No original turbofan frame queued.');
      const frame = await driver.capture('#viewport canvas');
      const sha = await driver.hash();
      const png = await driver.png();
      await driver.settle();
      return { frame, sha, png, state: window.showcase.turbofanPhysics() };
    },
    { time, clock: CLOCK_START },
  );
  assert.deepEqual(sample.frame.size, [640, 360]);
  assert.equal(sample.frame.via, backend === 'webgpu' ? 'gpu' : '2d');
  return sample;
}

function changed(a, b) {
  let pixels = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const distance =
      Math.abs(a.data[i] - b.data[i]) +
      Math.abs(a.data[i + 1] - b.data[i + 1]) +
      Math.abs(a.data[i + 2] - b.data[i + 2]);
    if (distance > 24) pixels++;
  }
  return pixels;
}

try {
  const runs = [];
  for (const operating of ['demonstration', 'idle']) {
    await start(operating);
    const captures = [];
    for (const time of cases) {
      const result = await sample(time);
      assertPhysics(result.state, operating, time);
      captures.push(result);
    }
    const compressor = captures[2];
    const rewind = await sample(probes.compressors);
    assert.deepEqual(
      rewind.state,
      compressor.state,
      'The original shot resumes at the exact accepted solver bytes and node phases.',
    );
    // Compare the actual rendered frame on a repeat of the authoring playback.
    // The shot includes history-dependent reflection passes, so replay their inputs too.
    await start(operating);
    for (const time of cases.slice(0, 3)) {
      const repeated = await sample(time);
      const first = captures[cases.indexOf(time)];
      assert.equal(repeated.sha, first.sha, `Original ${operating} renderer repeat at ${time} s.`);
      assert.deepEqual(repeated.state.bytes, first.state.bytes);
    }
    runs.push(captures);
  }
  assert.deepEqual(errors, []);
  const [demonstration, idle] = runs;
  const changes = [];
  for (let i = 0; i < cases.length; i++) {
    const a = demonstration[i];
    const b = idle[i];
    assert.ok(a.state.shaftSpeed.fan > b.state.shaftSpeed.fan);
    assert.ok(a.state.shaftSpeed.compressor > b.state.shaftSpeed.compressor);
    assert.notEqual(a.state.hash, b.state.hash);
    const [first, second] = await Promise.all([
      decodePNG(Buffer.from(a.png, 'base64')),
      decodePNG(Buffer.from(b.png, 'base64')),
    ]);
    const pixels = changed(first, second);
    assert.ok(pixels > 40, `At ${cases[i]} s the different accepted settings changed only ${pixels} visible pixels.`);
    changes.push(pixels);
  }
  console.log(
    JSON.stringify({
      backend,
      shots: cases,
      changedPixels: changes,
      demonstration: demonstration.map(({ sha, state }) => [state.hash, sha]),
      idle: idle.map(({ sha, state }) => [state.hash, sha]),
    }),
  );
} finally {
  await close();
}
