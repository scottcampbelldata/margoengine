// Regression: draft 02's whole-film assembly (job 069, 2026-12-02) encoded 22,630 frames for about two hours without a
// line in its log, so the runner's 30-minute quiet watchdog ended a healthy encode. Every ffmpeg encode now reports its
// frame count while frames advance, and stays silent when they stop, so a real hang still trips the watchdog.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PROGRESS_EVERY, progressReader, runFfmpeg } from '../ffmpeg-run.mjs';
import { jobQuietMs } from '../queue.mjs';

test('an encode reports progress well inside the runner quiet limit', () => {
  assert.ok(PROGRESS_EVERY * 5 <= jobQuietMs(), `${PROGRESS_EVERY} ms against a ${jobQuietMs()} ms quiet limit`);
});

test('progressReader logs advancing frames at most once per interval, and nothing when frames stop', () => {
  let clock = 0;
  const lines = [],
    read = progressReader({
      label: 'encode film.mp4',
      total: 1000,
      every: 100,
      log: (l) => lines.push(l),
      now: () => clock,
    });
  read('frame=10\nfps=3.0\nprogress=continue\n');
  assert.deepEqual(lines, ['encode film.mp4: frame 10 of 1000 (1.0 %)']);
  clock = 50;
  read('frame=20\nprogress=continue\n'); // inside the interval: no line
  read('fra'); // split across reads
  clock = 150;
  read('me=40\nprogress=continue\n');
  assert.equal(lines.at(-1), 'encode film.mp4: frame 40 of 1000 (4.0 %)');
  clock = 10_000;
  read('frame=40\nprogress=continue\n'); // stalled: the watchdog must see silence
  assert.equal(lines.length, 2);
});

test('runFfmpeg reports ffmpeg frames from piped and file-fed encodes', async () => {
  // Real ffmpeg, as encode-retime.test.mjs: a missing ffmpeg fails this test (fail closed), never skips it.
  const ffmpeg = process.env.MARGO_FFMPEG || 'ffmpeg',
    dir = mkdtempSync(join(tmpdir(), 'margo-ffmpeg-run-')),
    frames = 48,
    size = 64 * 48 * 3;
  try {
    const piped = [],
      out = join(dir, 'piped.mkv');
    await runFfmpeg(
      ffmpeg,
      [
        '-hide_banner',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-s',
        '64x48',
        '-r',
        '24',
        '-i',
        '-',
        '-c:v',
        'ffv1',
        out,
      ],
      Array.from({ length: frames }, (_, i) => Buffer.alloc(size, i)),
      { timeout: 60_000, progress: { label: 'encode piped', total: frames, every: 0, log: (l) => piped.push(l) } },
    );
    assert.equal(piped.at(-1), `encode piped: frame ${frames} of ${frames} (100.0 %)`);
    const filed = [];
    await runFfmpeg(ffmpeg, ['-hide_banner', '-i', out, '-c:v', 'ffv1', join(dir, 'filed.mkv')], [], {
      timeout: 60_000,
      progress: { label: 'edit filed', total: frames, every: 0, log: (l) => filed.push(l) },
    });
    assert.equal(filed.at(-1), `edit filed: frame ${frames} of ${frames} (100.0 %)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
