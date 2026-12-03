// `npm run test:shot-encode` (needs ffmpeg: MARGO_FFMPEG, or ffmpeg on the PATH; no GPU): the master encode of
// tools/shot/encode.mjs on a made-up shot folder of 70 frames at 1080 x 1920 and 60 fps, a slow night gradient
// sprinkled with single-pixel sparks that move every frame. Every master check must pass (stream, BT.709 tags in the
// bitstream and the colr box, moov first, 70 frames exactly, the GOP read back with ffprobe (a keyframe every 30 frames, at most 2 B-frames in a row, x264 bframes=2), the decode-back colour chart under a mean
// CIEDE2000 of 1), the frames must decode back close to their sources, and the sparks must be flagged by the platform
// proxy check: they do not survive a re-encode at 3 Mbps. An ffmpeg that is missing fails the check; it is never skipped.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { recordFilmSources } from '../film-contact-source.mjs';
import { sparkCalibrationFrame } from '../colour.mjs';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { encodePNG } from '@margoengine/headless';
import { encodeShot } from '../encode.mjs';

const root = resolve(import.meta.dirname, '../../..'),
  day = join(root, 'test-results', 'shots', 'encode-check'),
  frames = join(day, 'encode-test'),
  [width, height] = [1080, 1920],
  count = 70;
rmSync(day, { recursive: true, force: true });
mkdirSync(join(frames, 'frames'), { recursive: true });
const files = [];
for (let i = 0; i < count; i++) {
  const data = sparkCalibrationFrame(width, height, i);
  const file = `frames/frame_${String(i).padStart(4, '0')}.png`;
  writeFileSync(join(frames, file), await encodePNG({ width, height, data }));
  files.push({ index: i, time: i / 60, file, sha256: createHash('sha256').update(data).digest('hex') });
}
writeFileSync(
  join(frames, 'manifest.json'),
  JSON.stringify({
    format: 'margo-shot-frames',
    version: 1,
    id: 'encode-test',
    pictureSources: recordFilmSources([join(import.meta.dirname,'../colour.mjs')]),
    size: [width, height],
    fps: 60,
    seconds: count / 60,
    frames: count,
    determinism: { runs: 2, identical: true },
    probes: { start: { frame: 0, file: files[0].file } },
    output: { master: 'encode-test.mp4', audio: false },
    files,
  }),
);
const report = await encodeShot(frames);
for (const [name, check] of Object.entries(report.checks)) assert.ok(check.pass, `${name}: ${JSON.stringify(check)}`);
assert.equal(report.pass, true);
assert.ok(existsSync(join(day, 'encode-test.mp4')), 'the master is beside the frames folder, named by the manifest');
assert.equal(report.checks.frames.frames, count);
assert.equal(report.checks.frames.seconds, count / 60);
assert.deepEqual(report.checks.gop.firstKeyframes, [0, 30, 60], 'YouTube: a closed GOP of fps / 2');
assert.equal(report.checks.gop.x264.bframes, 2);
assert.ok(report.checks.gop.longestBRun <= 2 && report.checks.gop.bFrames > 0);
for (const { index, mean } of report.frameDeltaE)
  assert.ok(mean < 1, `frame ${index} decodes back at a mean CIEDE2000 of ${mean}`);
assert.ok(
  report.proxyFlags.some((flag) => flag.endsWith('at 3 Mbps')),
  `single-pixel sparks were not flagged at 3 Mbps: ${JSON.stringify(report.proxy)}`,
);
console.log(
  `ok: master ${report.bitrateMbps} Mbps, chart mean dE ${report.checks.chart.meanDeltaE}, ${report.proxyFlags.length} flags (${report.proxyFlags[0]})`,
);
console.log('shot encode check passed');

// T7 in the look family: the same shot naming `animatedFeature` is held to the family's floor of 0.6 and fails its master
// with a detailKept check, where the natural look above only flagged the sparks.
assert.equal(report.checks.detailKept, undefined, 'a natural shot only flags: no detailKept check');
{
  const { readFileSync } = await import('node:fs');
  const manifest = JSON.parse(readFileSync(join(frames, 'manifest.json'), 'utf8'));
  writeFileSync(
    join(frames, 'manifest.json'),
    JSON.stringify({ ...manifest, header: { lookFamily: 'animatedFeature' } }),
  );
  const family = await encodeShot(frames, {out: join(day, 'family-test.mp4')});
  assert.equal(family.checks.detailKept.floor, 0.6);
  assert.equal(family.checks.detailKept.family, 'animatedFeature');
  assert.equal(family.checks.detailKept.pass, false, 'the sparks keep under 0.6 of their detail at 3 Mbps');
  assert.equal(family.pass, false);
  console.log(
    `ok: animatedFeature holds the floor of ${family.checks.detailKept.floor}: worst ${family.checks.detailKept.worst}, master fails`,
  );
}

// The film's mix under the picture: a stereo WAV 0.4 s short of the picture is padded to its length, and an edit of two
// spans of the master just made (the second scaled from 1080 x 1920 to 540 x 960 as an edit does) carries it too.
{
  const { encodeWav } = await import('@margoengine/audio/wav');
  const { encodeEdit } = await import('../encode.mjs');
  const rate = 48000,
    length = Math.round((count / 60 - 0.4) * rate),
    tone = (hertz) => Float32Array.from({ length }, (_, n) => 0.25 * Math.sin((2 * Math.PI * hertz * n) / rate));
  const mix = join(day, 'mix.wav');
  writeFileSync(mix, encodeWav({ sampleRate: rate, channels: [tone(440), tone(660)] }, { format: 'pcm24' }));
  const withSound = await encodeShot(frames, { out: join(day, 'encode-test-sound.mp4'), proxy: false, audio: mix });
  for (const name of ['stream', 'frames', 'gop', 'audio']) assert.ok(withSound.checks[name].pass, `${name}: ${JSON.stringify(withSound.checks[name])}`);
  assert.equal(withSound.checks.stream.streams, 2);
  const edit = await encodeEdit({
    spans: [
      { file: join(day, 'encode-test.mp4'), from: 0, to: 0.5 },
      { file: join(day, 'encode-test.mp4'), from: 0.75, to: 1 },
    ],
    size: [540, 960],
    fps: 60,
    out: join(day, 'edit-test.mp4'),
    audio: mix,
  });
  for (const [name, check] of Object.entries(edit.checks)) assert.ok(check.pass, `edit ${name}: ${JSON.stringify(check)}`);
  assert.equal(edit.checks.frames.frames, 45);
  console.log(`ok: the mix under the master (${withSound.checks.audio.seconds} s) and under a two-span edit (${edit.checks.audio.seconds} s)`);
}
