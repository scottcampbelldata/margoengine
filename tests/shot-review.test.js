// A cut's review copies (tools/shot/review.mjs) and an edit's opening (film.mjs editUntil): the arithmetic that picks
// the frames and sizes, no ffmpeg. They replace the RENDER lane's one-off scripts for Last Train's drafts (2026-12-01:
// a sheet per edit span, the five darkest frames of a chapter, a phone copy under 30 MB, a preview of the first 233 s).
import test from 'node:test';
import assert from 'node:assert/strict';
import { darkestFrames, nullOutput, phoneSettings, spanMiddles, timecode } from '../tools/shot/review.mjs';
import { editUntil } from '../tools/shot/film.mjs';

const edit = {
  seconds: 20,
  size: [1920, 1080],
  fps: 24,
  picture: [
    { footage: 'film', from: 0, to: 10 },
    { footage: 'c1', from: 3, to: 7 },
    { footage: 'film', from: 10, to: 16 },
  ],
  narration: [
    ['N001.wav', 0.5],
    ['N002.wav', 12],
    ['N003.wav', 15],
  ],
};

test('spanMiddles takes the middle frame of each span of the cut, in cut time', () => {
  assert.deepEqual(spanMiddles(edit), [120, 288, 408]);
});

test('darkestFrames keeps the darkest frames apart, so one dark shot does not fill the strip', () => {
  const lumas = Array.from({ length: 300 }, (_, i) => 100 + (i % 50));
  for (let i = 10; i < 20; i++) lumas[i] = 5; // one dark shot of 10 frames
  lumas[200] = 20;
  lumas[260] = 30;
  assert.deepEqual(darkestFrames(lumas, { count: 3, gap: 48 }), [
    { frame: 10, luma: 5 },
    { frame: 200, luma: 20 },
    { frame: 260, luma: 30 },
  ]);
  assert.equal(timecode(1500, 24), '1:02.50');
});

test('phoneSettings fits the size limit: 720p while the picture keeps 800 kb/s, 480p for a whole film', () => {
  // Last Train's preview (233 s) and whole cut (1174 s) under 30 MB.
  assert.deepEqual(phoneSettings(233, 30e6), { width: 1280, height: 720, videoKbps: 930, audioKbps: 48 });
  const film = phoneSettings(1174, 30e6);
  assert.deepEqual([film.width, film.height, film.audioKbps], [854, 480, 48]);
  assert.ok(((film.videoKbps + film.audioKbps) * 1000 * 1174) / 8 < 30e6 * 0.95);
  assert.throws(() => phoneSettings(2500, 30e6), /cannot fit/);
});

test('editUntil takes an edit up to a span boundary, with the narration that starts before it', () => {
  const opening = editUntil(edit, 14);
  assert.equal(opening.seconds, 14);
  assert.deepEqual(
    opening.picture.map((s) => s.footage),
    ['film', 'c1'],
  );
  assert.deepEqual(opening.narration, [
    ['N001.wav', 0.5],
    ['N002.wav', 12],
  ]);
  assert.throws(() => editUntil(edit, 12), /falls inside a span; take 10 s or 14 s/);
  assert.throws(() => editUntil(edit, 0), /above 0/);
  assert.equal(editUntil(edit, 20).picture.length, 3);
});

test('a measuring pass writes to the platform null device, never `-` (ffmpeg 9 on Windows refused it)', () => {
  assert.equal(nullOutput('win32'), 'NUL');
  assert.equal(nullOutput('linux'), '/dev/null');
});

test('a review step whose input is missing stops at once and names it', async () => {
  const { writeDarkest, writePhone } = await import('../tools/shot/review.mjs');
  assert.throws(
    () => writeDarkest('C:/no/such/render', 'C:/no/out.png'),
    (e) => e.code === 'INPUT_MISSING' && /no render \(its manifest\.json\) at/.test(e.message),
  );
  assert.throws(() => writePhone('C:/no/such/cut.mp4', 'C:/no/p.mp4'), /input missing: no cut at/);
});

test('the deliverable phone copy rejects an unsigned master before transcoding', async (t) => {
  const { mkdtempSync, existsSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeVerifiedPhone } = await import('../tools/shot/review.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'margo-phone-receipt-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const master = join(dir, 'master.mp4');
  const phone = join(dir, 'phone.mp4');
  writeFileSync(master, 'An unverified video. The encoder must never open it.');
  await assert.rejects(writeVerifiedPhone(master, master), /cannot replace its master/);
  await assert.rejects(writeVerifiedPhone(master, phone), /master\.mp4\.inputs\.json/);
  assert.ok(!existsSync(phone));
  assert.ok(!existsSync(phone + '.inputs.json'));
});

// Draft 02's darkest strip failed: its review folder (draft-02/) did not exist yet and ffmpeg could not open the file.
test('the folder of a review file is made before it is written', async () => {
  const { mkdtempSync, existsSync, rmSync } = await import('node:fs'),
    { tmpdir } = await import('node:os'),
    { join } = await import('node:path'),
    { reviewOutput } = await import('../tools/shot/review.mjs'),
    root = mkdtempSync(join(tmpdir(), 'margo-review-')),
    out = join(root, 'draft-02', 'full-4_darkest.png');
  try {
    assert.equal(reviewOutput(out), out);
    assert.ok(existsSync(join(root, 'draft-02')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
