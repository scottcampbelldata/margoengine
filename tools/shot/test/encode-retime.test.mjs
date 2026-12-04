import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { editArguments } from '../encode.mjs';

test('a conformed cut displays each selected high-speed frame exactly once in order', () => {
  const ffmpeg = process.env.MARGO_FFMPEG || 'ffmpeg';
  const directory = mkdtempSync(join(tmpdir(), 'margo-frame-conform-'));
  const run = (args, input) => execFileSync(ffmpeg, ['-v', 'error', ...args], { input, timeout: 20_000 });
  const width = 64, height = 48, plane = width * height, bytes = plane * 3 / 2;
  function source(name, sourceFps, levels) {
    const pixels = Buffer.alloc(levels.length * bytes, 128);
    levels.forEach((level, i) => pixels.fill(level, i * bytes, i * bytes + plane));
    const file = join(directory, name + '.mp4');
    run(['-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${width}x${height}`, '-framerate', String(sourceFps),
      '-i', 'pipe:0', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '0', '-color_range', 'tv',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', file], pixels);
    return file;
  }
  try {
    const fps = 24;
    const normal = source('normal', fps, [38, 53, 68, 83]);
    const action = source('action', 120, [98, 113, 128, 143, 158, 173, 188, 203, 218]);
    const output = join(directory, 'joined.mp4');
    const options = { inputs: [normal, action], size: [width, height], fps, output,
      spans: [
        { input: 0, from: 1 / fps, to: 2 / fps },
        { input: 1, from: 1 / 120, to: 8 / 120, sourceFps: 120 },
        { input: 0, from: 2 / fps, to: 4 / fps },
      ],
    };
    run(editArguments(options));
    const frames = run(['-i', output, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', 'pipe:1']);
    const expected = [53, 113, 128, 143, 158, 173, 188, 203, 68, 83];
    assert.equal(frames.length, expected.length * bytes);
    expected.forEach((level, i) => assert.ok(Math.abs(frames[i * bytes + plane / 2] - level) <= 2,
      `frame ${i} contains source luma ${frames[i * bytes + plane / 2]}, expected ${level}`));
    const brokenSpan = { ...options.spans[1], to: 7.5 / 120 };
    assert.throws(() => editArguments({ ...options, spans: [brokenSpan] }), /exact source frames/);
  } finally {
    for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
    rmdirSync(directory);
  }
});
