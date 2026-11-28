// Opt-in archive receipt. The two local inputs contain privately staged production assets and recorded solver outputs.
// From the repo root: node scripts/run-with-timeout.mjs --max=1 -- node packages/water/test/first-wake-archive.mjs <original> <course>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join, posix } from 'node:path';
import { subframeOffsets } from '../../../tools/shot/shot-file.mjs';

const [original, course] = process.argv.slice(2);
assert(original && course, 'Provide the staged First Wake original-inputs and finite course directories.');
const canonical = '744127943a7be9fe678d4561bbabf1e8370735d8';
const inputsHash = '93546bf9a6fabe60232512a1cbbcee081ae1541543cce3483dd5cd3cf960c321';
const runHash = '65c5711049384d4c9204ceee5074f7acd6617391fd37a3d4afe54f966fab09a1';
const captures = {
  webgpu: '48b8f194bd4f877d54e3f4f903c164f3b2edd02cece40c972dcab433308f9415',
  webgl2: '1405516bc238486f1158233aa966dfaa16ede229650886b9db4499e39ccff25e',
};
const archive = join(course, 'archived', 'examples', 'first-wake');
const states = join(course, 'finite-state-4m-corrected');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function verified(directory, file, expected) {
  assert(
    !posix.isAbsolute(file) && !file.split('/').includes('..') && !file.includes('\\') && !file.includes(':'),
    file,
  );
  const data = await readFile(join(directory, file));
  assert.equal(sha(data), expected, file);
  return data;
}
const originalInputs = JSON.parse(await verified(original, 'original-inputs.json', inputsHash));
for (const [file, hash] of Object.entries(originalInputs)) await verified(original, file, hash);
const assets = Object.keys(originalInputs).filter((file) => file.startsWith('assets/'));
for (const file of assets) await verified(archive, file, originalInputs[file]);

const run = JSON.parse(await verified(states, 'run.json', runHash));
assert.equal(run.format, 'first-wake-finite-receiver/v1');
const geometry = JSON.parse(await verified(course, 'finite-quay-geometry.json', run.geometrySha256));
const crests = JSON.parse(await verified(course, 'finite-quay-crests.json', run.crestsSha256));
assert.equal(geometry.archive, canonical);
assert.equal(crests.geometrySha256, run.geometrySha256);
assert.equal(geometry.timelineSha256, run.timelineSha256);
assert.equal(run.run.firstTick, 0);
assert.equal(run.run.lastTick, 4006);
assert.equal(run.run.rate, 60);

async function timeline(directory, hash) {
  const source = await verified(directory, 'timeline.js', hash);
  // Resolve the archived scene's one package import against the current public engine checkout.
  const js = source
    .toString('utf8')
    .replace("'@margoengine/geometry'", JSON.stringify(import.meta.resolve('@margoengine/geometry')));
  return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
}
const open = await timeline(original, originalInputs['timeline.js']);
const corrected = await timeline(archive, run.timelineSha256);
const { shot } = JSON.parse(await readFile(join(archive, 'shot.json')));
assert.deepEqual([shot.fps, shot.subframes, shot.shutter, shot.seed], [24, 2, 180, 12029]);
const offsets = subframeOffsets(shot);
const rate = run.run.rate;
const tick = (value) => Math.floor(value * rate);
const bow = [0, 3, 4.25].map((t) => tick(open.filmAt(t).vesselTime));
assert.deepEqual(bow, [2250, 2430, 0]);
const stern = [56, 64.99, 65].map((t) => open.filmAt(t));
assert.deepEqual(
  stern.map(({ submerged }) => submerged),
  [true, true, false],
);
assert.deepEqual(
  stern.map(({ vesselTime }) => tick(vesselTime)),
  [3105, 3644, 3645],
);

function travel(seconds) {
  const { vesselTime } = open.filmAt(seconds);
  const a = open.shipPose(vesselTime).position;
  const b = open.shipPose(vesselTime + 1 / rate).position;
  const speed = rate * Math.hypot(b[0] - a[0], b[2] - a[2]);
  // Stationary transverse waves satisfy omega = k U. In deep water omega² = g k.
  // Tuck, Scullen and Lazauskas (2000), https://digital.library.adelaide.edu.au/items/336dd7af-f214-4280-a840-7f7a9e65d78d
  const wavelength = (2 * Math.PI * speed ** 2) / 9.81;
  const relativeDepth = (2 * Math.PI * -geometry.parts.bedY) / wavelength;
  const depthCorrection = 1 - Math.tanh(relativeDepth);
  const cellsPerWave = wavelength / run.grid.cellSize;
  return { seconds, vesselTime, speed, wavelength, depthCorrection, cellsPerWave };
}
const scales = [0, 3, 56, 64.99, 65, 67, 71].map(travel);
assert(scales.every(({ depthCorrection }) => depthCorrection < 1e-8));
// On this archived grid even the longest listed transverse wavelength fails the two-sample Nyquist bound.
assert(scales.every(({ cellsPerWave }) => cellsPerWave < 2));

const shots = [67, 71].map((seconds) =>
  offsets.map((offset) => {
    const filmSeconds = seconds + offset;
    const view = corrected.filmAt(filmSeconds);
    // The departure correction changed early vessel clearance without changing these late camera poses.
    assert.deepEqual(view, open.filmAt(filmSeconds));
    return { filmSeconds, view, tick: tick(view.vesselTime), fraction: view.vesselTime * rate - tick(view.vesselTime) };
  }),
);
const selected = [2250, 3765, 3766, 4005, 4006];
assert.deepEqual([...new Set(shots.flat().flatMap((shot) => [shot.tick, shot.tick + 1]))], selected.slice(1));
const [nx, nz] = run.grid.cells;
for (const file of [run.mask, run.faces]) await verified(states, file.file, file.sha256);
const peaks = [];
for (const t of selected) {
  const { height } = run.frames[t];
  const bank = await verified(states, height.file, height.sha256);
  assert.equal(bank.length, nx * nz * 8);
  let peak = -Infinity;
  for (let i = 0; i < bank.length; i += 8) {
    const h = bank.readDoubleLE(i);
    assert(Number.isFinite(h));
    peak = Math.max(peak, h);
  }
  peaks.push(peak);
}

// The fresh scene can replay these recorded shutters using the two bracketing accepted states.
for (const [backend, checksum] of Object.entries(captures)) {
  const path = join(course, 'finite-readback-corrected', backend);
  const record = JSON.parse(await verified(path, 'receipt.json', checksum));
  assert.equal(record.sourceArchive, canonical);
  assert.equal(record.patchedTimelineSha256, run.timelineSha256);
  assert.deepEqual(record.receiverRun, run.run);
  assert.deepEqual(record.loadedAssets.map((url) => basename(url)).sort(), assets.map((url) => basename(url)).sort());
  assert.deepEqual(record.errors, []);
  assert.equal(record.frames.length, shots.length);
  for (const [i, view] of record.frames.entries()) {
    const exposures = shots[i];
    assert.deepEqual(
      view.exposures.map(({ filmSeconds, tick, fraction }) => ({ filmSeconds, tick, fraction })),
      exposures.map(({ filmSeconds, tick, fraction }) => ({ filmSeconds, tick, fraction })),
    );
    for (const [j, receipt] of view.exposureReceipts.entries()) {
      const { tick } = exposures[j];
      assert.deepEqual(receipt.state, [run.frames[tick].state, run.frames[tick + 1].state]);
    }
    const { position, target, fov } = exposures.at(-1).view;
    assert.deepEqual(view.lastLive.camera, { position, target, fov });
    await verified(path, view.image, view.pngSha256);
  }
}

const fw5Available = Object.keys(run.frames)
  .map(Number)
  .filter((t) => t >= 3105 && t <= 3645);
const wall = [3766, 4006].map((endingTick) => {
  let height = -Infinity;
  let crestClearance = Infinity;
  for (let tick = endingTick - 31; tick <= endingTick; tick++) {
    const samples = run.wallByTick[tick];
    assert.equal(samples.length, crests.sites.length);
    for (const [i, sample] of samples.entries()) {
      height = Math.max(height, sample.height);
      crestClearance = Math.min(crestClearance, crests.sites[i].crest[1] - sample.height);
    }
  }
  assert(Number.isFinite(height) && Number.isFinite(crestClearance));
  assert(crestClearance > 0, 'The archived 4 m control records below-crest wash at both shutters.');
  return { endingTick, height, crestClearance };
});
const clearance = Math.abs(geometry.parts.apron.min[1] - geometry.parts.bedY);
console.log(
  `First Wake ${canonical.slice(0, 10)}: ${assets.length} original assets, accepted data and both renderer receipts verified.`,
);
console.log(`FW-1 editorial 0–3 s maps to ticks ${bow[0]}–${bow[1]}; the cut at 4.25 s rewinds to ${bow[2]}.`);
console.log(`FW-5 has ${fw5Available.length} saved heights over ticks 3105–3645.`);
console.log(
  `FW-6 actual shutter ticks ${selected.slice(1).join(', ')}. ${crests.sites.length} wall sites, ` +
    `${wall.map(({ height }) => height.toFixed(6)).join('/')} m peaks with ` +
    `${wall.map(({ crestClearance }) => crestClearance.toFixed(6)).join('/')} m below crest. ` +
    `${clearance.toFixed(2)} m water depth under the apron.`,
);
console.log(
  `${run.grid.cellSize} m diagnostic grid: ${scales[0].cellsPerWave.toFixed(3)} cells/wave at the opening and ` +
    `${scales[5].cellsPerWave.toFixed(3)}/${scales[6].cellsPerWave.toFixed(3)} at 67/71 s. ` +
    `Opening/early/late grid peaks (m): ${peaks.map((value) => value.toFixed(6)).join(', ')}.`,
);
