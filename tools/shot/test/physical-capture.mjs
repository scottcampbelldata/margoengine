// Dev GPU regression. Writes only into the fresh, caller-provided output directory.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseShot } from '../shot-file.mjs';
import { shoot } from '../render.mjs';
import { encodeShot } from '../encode.mjs';
import { decodePNG } from '@margoengine/headless/compare';
import { captureAuthority, frameSourceDigest, verifyFrameEvidence } from '../capture-record.mjs';

if (process.argv.length !== 3) throw Error('Expected a fresh output directory');
const out = resolve(process.argv[2]);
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
const sources = new Set([frameSourceDigest(result.pictureSources)]);
for (const frame of result.files) {
  assert.equal(frame.physicalSurfaces, 2);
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
console.log('PASS 12 real frames, 24 subframes, two posed solver boundaries; altered frame 4 refused by encoder');
