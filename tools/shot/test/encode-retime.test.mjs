import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { editArguments, masterArguments } from '../encode.mjs';
import { editSources, editUntil, parseEdit } from '../film.mjs';

test('the MP4 movie clock preserves a fractional-millisecond final frame', () => {
  const ffmpeg = process.env.MARGO_FFMPEG || 'ffmpeg';
  const ffprobe = ffmpeg.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1');
  const directory = mkdtempSync(join(tmpdir(), 'margo-movie-clock-'));
  const size = [64, 48];
  try {
    for (const [fps, frames] of [
      [24, 7],
      [26, 9],
      [120, 121],
    ]) {
      const output = join(directory, `${fps}.mp4`);
      execFileSync(ffmpeg, masterArguments({ size, fps, frames, output }), {
        input: Buffer.alloc(((size[0] * size[1] * 3) / 2) * frames, 128),
        timeout: 20_000,
      });
      const result = execFileSync(
        ffprobe,
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-count_frames',
          '-show_entries',
          'stream=nb_read_frames,r_frame_rate,duration_ts,time_base',
          '-of',
          'json',
          output,
        ],
        { timeout: 20_000 },
      );
      const [video] = JSON.parse(result).streams;
      const [numerator, denominator] = video.time_base.split('/').map(Number);
      assert.equal(Number(video.nb_read_frames), frames);
      assert.equal(video.r_frame_rate, `${fps}/1`);
      assert.equal(Number(video.duration_ts) * numerator * fps, frames * denominator, `duration at ${fps} fps`);
    }
  } finally {
    for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
    rmdirSync(directory);
  }
});

test('a conformed cut displays each selected high-speed frame exactly once in order', () => {
  const ffmpeg = process.env.MARGO_FFMPEG || 'ffmpeg';
  const directory = mkdtempSync(join(tmpdir(), 'margo-frame-conform-'));
  const run = (args, input) => execFileSync(ffmpeg, ['-v', 'error', ...args], { input, timeout: 20_000 });
  const width = 64,
    height = 48,
    plane = width * height,
    bytes = (plane * 3) / 2;
  function source(name, sourceFps, levels) {
    const pixels = Buffer.alloc(levels.length * bytes, 128);
    levels.forEach((level, i) => pixels.fill(level, i * bytes, i * bytes + plane));
    const file = join(directory, name + '.mp4');
    run(
      [
        '-f',
        'rawvideo',
        '-pix_fmt',
        'yuv420p',
        '-s',
        `${width}x${height}`,
        '-framerate',
        String(sourceFps),
        '-i',
        'pipe:0',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '0',
        '-color_range',
        'tv',
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        file,
      ],
      pixels,
    );
    return file;
  }
  try {
    const fps = 24;
    const normal = source('normal', fps, [38, 53, 68, 83]);
    const action = source('action', 120, [98, 113, 128, 143, 158, 173, 188, 203, 218]);
    const output = join(directory, 'joined.mp4');
    const edit = parseEdit({
      seconds: 10 / fps,
      size: [width, height],
      fps,
      picture: [
        { footage: 'normal', from: 1 / fps, to: 2 / fps },
        { footage: 'action', from: 1 / 120, to: 8 / 120, sourceFps: 120 },
        { footage: 'normal', from: 2 / fps, to: 4 / fps },
      ],
    });
    const { spans } = editSources(edit, () => true);
    const options = {
      inputs: [normal, action],
      size: edit.size,
      fps,
      output,
      spans: spans.map(({ footage, ...timing }) => ({ input: footage === 'normal' ? 0 : 1, ...timing })),
    };
    run(editArguments(options));
    const frames = run(['-i', output, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', 'pipe:1']);
    const expected = [53, 113, 128, 143, 158, 173, 188, 203, 68, 83];
    assert.equal(frames.length, expected.length * bytes);
    expected.forEach((level, i) =>
      assert.ok(
        Math.abs(frames[i * bytes + plane / 2] - level) <= 2,
        `frame ${i} contains source luma ${frames[i * bytes + plane / 2]}, expected ${level}`,
      ),
    );
    const brokenSpan = { ...options.spans[1], to: 7.5 / 120 };
    assert.throws(() => editArguments({ ...options, spans: [brokenSpan] }), /exact source frames/);
  } finally {
    for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
    rmdirSync(directory);
  }
});

test('the edit clock uses conformed playback lengths for opening and fallback boundaries', () => {
  const edit = parseEdit({
    seconds: 7,
    size: [1920, 1080],
    fps: 24,
    picture: [
      { footage: 'wide', from: 0, to: 2 },
      { footage: 'action', from: 0, to: 1, sourceFps: 120, placeholder: { footage: 'another-angle', from: 1, to: 6 } },
    ],
  });
  assert.equal(editUntil(edit, 2).picture.length, 1);
  assert.equal(editUntil(edit, 7).picture.length, 2);
  assert.throws(() => editUntil(edit, 3), /take 2 s or 7 s/);
  assert.deepEqual(editSources(edit, (id) => id !== 'action').spans[1], { footage: 'another-angle', from: 1, to: 6 });
  const take = edit.picture[1];
  take.placeholder = { footage: 'another-angle', from: 2 / 60, to: 122 / 60, sourceFps: 60 };
  assert.deepEqual(editSources(edit, (id) => id !== 'action').spans[1], take.placeholder);
  take.to = 119.5 / 120;
  assert.throws(() => parseEdit(edit), /picture\[1\].*exact source frames/);
});
