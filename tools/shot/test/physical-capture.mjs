// Dev GPU regression. Writes only into the fresh, caller-provided output directory.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { parseShot } from '../shot-file.mjs';
import { shoot } from '../render.mjs';
import { encodeShot, encodeEdit } from '../encode.mjs';
import { verifiedDelivery } from '../verify-delivery.mjs';
import { encodeWav } from '@margoengine/audio/wav';
import { decodePNG } from '@margoengine/headless/compare';
import { captureAuthority, verifyFrameEvidence } from '../capture-record.mjs';
import { renderSourceDigest } from '../render-provenance.mjs';

if (process.argv.length !== 3) throw Error('Expected a fresh output directory or --runner');
const runnerRoot =
  process.argv[2] === '--runner' ? realpathSync(process.env.MARGO_RENDERS ?? 'C:\\MargoRenders') : null;
const scratch = runnerRoot ? realpathSync(mkdtempSync(join(runnerRoot, 'Physical Capture Verification '))) : null;
if (scratch && dirname(scratch) !== runnerRoot) throw Error('Physical capture scratch path escaped the render root');
using _cleanup = {
  [Symbol.dispose]() {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  },
};
const out = scratch ? join(scratch, 'capture') : resolve(process.argv[2]);
if (existsSync(out)) throw Error('Expected a new output directory');
const shot = parseShot({
  format: 'margo-cutscene',
  version: 1,
  duration: 0.5,
  tracks: [
    {
      type: 'camera',
      id: 'camera',
      keys: [
        { time: 0, position: [2, 1.5, 3], target: [0, 0.3, 0], fov: 42 },
        { time: 0.5, position: [1.2, 1, 2], target: [0, 0.3, 0], fov: 42 },
      ],
    },
  ],
  shot: {
    format: 'margo-shot',
    version: 1,
    id: 'supported-component',
    size: [320, 180],
    fps: 24,
    seconds: 0.5,
    seed: 1,
    warmup: 12,
    subframes: 2,
    probes: { start: 0 },
    page: { path: 'tools/shot/test/physical-stage.html', engine: 'showcase.engine' },
  },
});
const result = await shoot(shot, { out, runs: 1 });
assert.equal(result.files.length, 12);
const sources = new Set([renderSourceDigest(result.pictureSources, result)]);
for (const frame of result.files) {
  assert.equal(frame.physicalSurfaces, 4);
  verifyFrameEvidence(captureAuthority(), sources, frame);
  const image = await decodePNG(new Uint8Array(readFileSync(join(out, frame.file))));
  const tones = new Set();
  for (let i = 0; i < image.data.length; i += 4) tones.add(image.data[i]);
  assert.ok(tones.size > 8, 'uniform or empty hardware frame');
}
assert.ok(new Set(result.files.map((r) => r.sha256)).size > 1, 'camera did not move');
const path = join(out, 'manifest.json'),
  original = readFileSync(path);
try {
  const changed = JSON.parse(original);
  changed.files[4].physicalSurfaces++;
  writeFileSync(path, JSON.stringify(changed));
  await assert.rejects(encodeShot(out), /invalid render account/);
} finally {
  writeFileSync(path, original);
}
for (const [fixture, reason] of [
  ['dry', /Authored bed face is outside or above the drawn production Water/],
  ['covered', /The rigid solver did not reach the authored bed face first from the drawn Water/],
]) {
  const page = { ...shot.shot.page, path: `tools/shot/test/physical-water-${fixture}.html` };
  await assert.rejects(shoot({ ...shot, shot: { ...shot.shot, page } }, { out: join(out, fixture), runs: 1 }), reason);
}
console.log(
  'PASS 12 frames, 24 subframes, three solid solver boundaries, a solver-checked Water bed and SSR; dry and covered bed witnesses refused',
);
const master = join(out, 'capture.mp4'),
  edit = join(out, 'edit.mp4'),
  mix = join(out, 'test.wav');
const tone = Float32Array.from({ length: 24000 }, (_, i) => 0.1 * Math.sin((i * 2 * Math.PI * 440) / 48000));
writeFileSync(mix, encodeWav({ sampleRate: 48000, channels: [tone, tone] }, { format: 'pcm24' }));
const encoded = await encodeShot(out, { out: master, proxy: false, samples: 2, audio: mix });
assert.equal(encoded.pass, true, JSON.stringify(encoded.checks));
await verifiedDelivery(master);
const edited = await encodeEdit({
  spans: [
    { file: master, from: 0, to: 0.25 },
    { file: master, from: 0.25, to: 0.5 },
  ],
  size: [320, 180],
  fps: 24,
  out: edit,
  audio: mix,
});
assert.equal(edited.pass, true, JSON.stringify(edited.checks));
await verifiedDelivery(edit);
assert.equal(edited.checks.frames.frames, 12);
console.log('PASS capture, encode, two-span edit with audio, and delivery authentication on the actual pixels');
if (process.platform === 'win32') {
  const outbox = join(out, 'outbox'),
    nas = join(out, 'nas'),
    nasLog = join(out, 'nas.log');
  mkdirSync(nas);
  for (const [script, args] of [
    ['send-to-nas.ps1', [edit, 'Film', '-Outbox', outbox]],
    [
      'copy-to-nas.ps1',
      ['-Outbox', outbox, '-DestRoot', nas, '-Log', nasLog, '-MutexName', 'MargoCertified' + process.pid],
    ],
  ]) {
    const job = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-File', join(import.meta.dirname, '../../nas', script), ...args],
      { windowsHide: true, encoding: 'utf8', timeout: 60_000 },
    );
    const log = existsSync(nasLog) ? readFileSync(nasLog, 'utf8') : '';
    assert.equal(job.status, 0, `${script} failed: ${job.error?.message ?? ''}\n${job.stderr}\n${job.stdout}\n${log}`);
  }
  await verifiedDelivery(join(nas, 'Film', 'edit.mp4'));
  console.log('PASS Windows sender and scheduled copier delivered the authenticated movie and receipt');
}
