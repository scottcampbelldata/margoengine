// Repeats in an assembled cut: the same run of pictures shown twice. Each sampled frame becomes a 64-bit difference
// hash (N. Krawetz, "Kind of Like That", hackerfactor.com, 2013: the frame grey at 9 x 8, one bit a neighbour pair
// that brightens), and a run of frames whose hashes all lie within a few bits of an earlier run's, after the picture
// has been something else in between, is a repeat (Scott, 2026-12-02, on whole-film draft 01: "I see 2 seconds of
// video, then the same 2 seconds again"). A still hold is not a repeat of itself: a run must move, and the cut must have
// left it before it comes back. A deliberate callback is excused only when marked: `allow: [[at, seconds], ...]`.
//   node tools/shot/repeats.mjs <film.mp4> [--fps=5] [--min=1] [--bits=6] [--allow=at:seconds,...]
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** The 64-bit difference hash of a 9 x 8 grey frame (row-major bytes), as a BigInt. */
export function dhash(grey) {
  if (!(grey?.length >= 72)) throw new RangeError('dhash needs 9 x 8 grey bytes');
  let h = 0n;
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) h = (h << 1n) | (grey[y * 9 + x + 1] > grey[y * 9 + x] ? 1n : 0n);
  return h;
}

/** Bits that differ between two hashes. */
export function hamming(a, b) {
  let v = a ^ b,
    n = 0;
  while (v) {
    v &= v - 1n;
    n++;
  }
  return n;
}

/**
 * Every repeat in a cut's frame hashes, sampled `fps` a second: `{ first, again, seconds }` (seconds into the cut), a
 * run at least `min` seconds long at `again` whose frames each lie within `bits` of the run at `first`, which moves
 * (its first and last frames differ by more than `bits`) and which the cut leaves between the two (a frame between
 * them unlike the run's first). Runs in an `allow` window ([at, seconds] of the second showing) are excused.
 * @throws RangeError for a frame rate or length that is not positive.
 */
export function findRepeats(hashes, { fps = 5, min = 1, bits = 6, allow = [] } = {}) {
  if (!(fps > 0 && min > 0)) throw new RangeError('findRepeats needs a positive fps and min');
  const run = Math.max(2, Math.round(min * fps)),
    n = hashes.length,
    found = [];
  for (let j = run; j + run <= n; j++) {
    let best = null;
    for (let i = 0; i + run <= j; i++) {
      // The whole run matches, frame for frame.
      let k = 0;
      while (j + k < n && i + k < j && hamming(hashes[i + k], hashes[j + k]) <= bits) k++;
      if (k < run) continue;
      // It moves (a still frame or a near-static hold shown twice is not flagged: two static shots of one empty
      // platform look alike by nature), and the cut left it between the two showings.
      let path = 0;
      for (let m = i + 1; m < i + k; m++) path += hamming(hashes[m - 1], hashes[m]);
      if (hamming(hashes[i], hashes[i + k - 1]) <= bits || path < 2 * bits) continue;
      let left = false;
      for (let m = i + k; m < j && !left; m++) left = hamming(hashes[m], hashes[i]) > bits * 2;
      if (!left) continue;
      if (!best || k > best.k) best = { i, k };
    }
    if (!best) continue;
    const again = j / fps,
      seconds = best.k / fps;
    if (!allow.some(([at, s]) => again >= at - 1e-9 && again + seconds <= at + s + 1e-9))
      found.push({ first: best.i / fps, again, seconds });
    j += best.k - 1;
  }
  return found;
}

/** The hashes of a video, `fps` a second, by ffmpeg (grey 9 x 8 frames on its standard output). */
export function videoHashes(file, { fps = 5, ffmpeg = process.env.MARGO_FFMPEG || 'ffmpeg', timeout = 600000 } = {}) {
  const raw = execFileSync(
    ffmpeg,
    ['-loglevel', 'error', '-i', file, '-vf', `fps=${fps},scale=9:8:flags=area,format=gray`, '-f', 'rawvideo', '-'],
    {
      maxBuffer: 1 << 30,
      timeout,
    },
  );
  const hashes = [];
  for (let at = 0; at + 72 <= raw.length; at += 72) hashes.push(dhash(raw.subarray(at, at + 72)));
  return hashes;
}

const time = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2),
    opt = (name, d) => Number(args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? d),
    allow = (args.find((a) => a.startsWith('--allow='))?.slice(8) ?? '')
      .split(',')
      .filter(Boolean)
      .map((p) => p.split(':').map(Number)),
    file = args.find((a) => !a.startsWith('--'));
  if (!file) throw new TypeError('name the cut: node tools/shot/repeats.mjs <film.mp4>');
  const fps = opt('fps', 5),
    repeats = findRepeats(videoHashes(file, { fps }), { fps, min: opt('min', 1), bits: opt('bits', 6), allow });
  for (const r of repeats) console.log(`${time(r.again)} repeats ${time(r.first)} for ${r.seconds.toFixed(1)} s`);
  console.log(`${repeats.length} repeat(s) of ${opt('min', 1)} s or more`);
  process.exitCode = repeats.length ? 1 : 0;
}
