// A cut's review copies, for judging real frames and sending a film round (docs/shots.md, "Review copies"):
// - sheet: one frame from the middle of every span of an edit file, in order, ten to a row: every shot of the cut once.
// - darkest: a render's darkest frames (mean luma, Rec. 709 Y' as ffmpeg's signalstats YAVG measures it), at least
//   `gap` seconds apart so one dark shot does not fill the strip, side by side, with their timecodes in a .txt beside it.
// - phone: a copy of a cut that fits a message size limit: two-pass H.264 at the bitrate the size allows (bytes x 8 /
//   seconds, less the audio and a container margin), at 1280 x 720 when that leaves at least 800 kb/s for the picture,
//   else 854 x 480, the smallest size H.264 still keeps a moving 16:9 picture legible at a few hundred kb/s.
// node tools/shot/review.mjs sheet <edit.json> <cut.mp4> --out <png> [--columns 10]
// node tools/shot/review.mjs darkest <frames folder> --out <png> [--count 5] [--gap 2] [--fps 24]
// node tools/shot/review.mjs phone <cut.mp4> --out <mp4> [--max-mb 30]
// ffmpeg from MARGO_FFMPEG, else `ffmpeg` on the PATH (ffprobe beside it).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { sealFootage } from './capture-record.mjs';
import { readMp4File, writeAtomically } from './mp4.mjs';
import { frameName } from './shot-file.mjs';
import { footageDigest, verifiedDelivery } from './verify-delivery.mjs';

/** The frame (index in the cut) at the middle of each picture span of an edit file. */
export function spanMiddles(edit) {
  let at = 0;
  return edit.picture.map(({ from, to }) => {
    const middle = Math.round((at + (to - from) / 2) * edit.fps);
    at += to - from;
    return middle;
  });
}

/**
 * The `count` darkest frames, each at least `gap` frames from every one picked before it (darkest first), returned in
 * frame order. `lumas`: one mean luma a frame, in frame order.
 * @returns {Array<{ frame: number, luma: number }>}
 */
export function darkestFrames(lumas, { count = 5, gap = 48 } = {}) {
  const picked = [];
  const order = lumas.map((luma, frame) => ({ frame, luma })).sort((a, b) => a.luma - b.luma || a.frame - b.frame);
  for (const c of order) {
    if (picked.length === count) break;
    if (picked.every((p) => Math.abs(p.frame - c.frame) >= gap)) picked.push(c);
  }
  return picked.sort((a, b) => a.frame - b.frame);
}

/** `m:ss.ss` of a frame at `fps`. */
export const timecode = (frame, fps) => {
  const s = frame / fps;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
};

/**
 * Settings of a phone copy of `seconds` that fits `maxBytes`: the total bitrate the size allows less 5 % for the
 * container, the audio's share, and the picture size that bitrate can carry.
 * @returns {{ width: number, height: number, videoKbps: number, audioKbps: number }}
 * @throws RangeError when not even 854 x 480 at 100 kb/s fits.
 */
export function phoneSettings(seconds, maxBytes = 30e6) {
  const totalKbps = (maxBytes * 8 * 0.95) / seconds / 1000,
    audioKbps = totalKbps >= 1000 ? 96 : 48,
    videoKbps = Math.floor(totalKbps - audioKbps);
  if (videoKbps < 100) throw new RangeError(`${seconds} s cannot fit ${maxBytes} bytes with a watchable picture`);
  return videoKbps >= 800
    ? { width: 1280, height: 720, videoKbps, audioKbps }
    : { width: 854, height: 480, videoKbps, audioKbps };
}

const ffmpegPath = () => process.env.MARGO_FFMPEG || 'ffmpeg';
const ffprobePath = () => join(dirname(ffmpegPath()), basename(ffmpegPath()).replace(/ffmpeg/i, 'ffprobe'));
/** The null device a measuring pass writes to: ffmpeg 9 on Windows refused `-` there ("Error opening output file -"). */
export const nullOutput = (platform = process.platform) => (platform === 'win32' ? 'NUL' : '/dev/null');
const ff = (args, cwd) =>
  execFileSync(ffmpegPath(), ['-v', 'error', '-y', ...args], { cwd, maxBuffer: 1 << 26, timeout: 4 * 3600_000 });
const probeSeconds = (file) => {
  return Number(
    execFileSync(ffprobePath(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])
      .toString()
      .trim(),
  );
};

/**
 * Stops a review step at once, naming what is missing, when its input is not there (a render that failed upstream):
 * clearer than ffmpeg's "No such file or directory" from inside a filter graph.
 */
export function requireInput(path, what) {
  if (!existsSync(path))
    throw Object.assign(new Error(`input missing: no ${what} at ${path} (did the step that makes it fail?)`), {
      code: 'INPUT_MISSING',
    });
}

/**
 * Makes the folder a review file goes in and returns the file's path: a draft's review folder (draft-02/) does not
 * exist before its first review file, and ffmpeg only said "Could not open file" (draft 02's darkest strip, 2026-12-02).
 */
export function reviewOutput(out) {
  mkdirSync(dirname(resolve(out)), { recursive: true });
  return out;
}

/** Writes the edit's span sheet of `cut` to `out`. */
export function writeSheet(edit, cut, out, { columns = 10, width = 320 } = {}) {
  requireInput(cut, 'cut');
  reviewOutput(out);
  const frames = spanMiddles(edit),
    rows = Math.ceil(frames.length / columns),
    select = frames.map((f) => `eq(n\\,${f})`).join('+');
  ff([
    '-i',
    cut,
    '-vf',
    `select='${select}',scale=${width}:-2,tile=${columns}x${rows}`,
    '-frames:v',
    '1',
    '-fps_mode',
    'passthrough',
    out,
  ]);
  return frames.length;
}

/** Writes a render's darkest frames side by side to `out` and their timecodes to `<out>.txt`. */
export function writeDarkest(frames, out, { count = 5, gap = 2, fps = 24 } = {}) {
  requireInput(join(frames, 'manifest.json'), 'render (its manifest.json)');
  reviewOutput(out);
  const work = mkdtempSync(join(tmpdir(), 'margo-darkest-'));
  try {
    // The measures go to yavg.txt in the work folder, named relative to it: a drive letter's colon would need two levels
    // of filtergraph escaping (ffmpeg read `C\:/...` as an option name).
    ff(
      [
        '-framerate',
        String(fps),
        '-i',
        resolve(frames, 'frames', 'frame_%04d.png'),
        '-vf',
        'scale=192:-2,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=yavg.txt',
        '-f',
        'null',
        nullOutput(),
      ],
      work,
    );
    const stats = join(work, 'yavg.txt');
    const lumas = [...readFileSync(stats, 'utf8').matchAll(/YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
    const picked = darkestFrames(lumas, { count, gap: Math.round(gap * fps) });
    const inputs = picked.flatMap((p) => ['-i', join(frames, 'frames', frameName(p.frame))]);
    const scaled = picked.map((_, i) => `[${i}:v]scale=640:-2[t${i}]`).join(';');
    ff([
      ...inputs,
      '-filter_complex',
      `${scaled};${picked.map((_, i) => `[t${i}]`).join('')}hstack=inputs=${picked.length}`,
      '-frames:v',
      '1',
      out,
    ]);
    const text =
      picked
        .map((p) => `frame ${p.frame} at ${timecode(p.frame, fps)}, mean luma ${p.luma.toFixed(1)} of 255`)
        .join('\n') + '\n';
    writeFileSync(out.replace(/\.png$/i, '') + '.txt', text);
    return picked;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Writes a phone copy of `cut` that fits `maxBytes` to `out` (two passes); resolves its settings and size. */
export function writePhone(cut, out, { maxBytes = 30e6 } = {}) {
  requireInput(cut, 'cut');
  reviewOutput(out);
  const settings = phoneSettings(probeSeconds(cut), maxBytes),
    work = mkdtempSync(join(tmpdir(), 'margo-phone-')),
    log = join(work, 'pass');
  const video = [
    '-i',
    cut,
    '-vf',
    `scale=${settings.width}:${settings.height}`,
    '-c:v',
    'libx264',
    '-preset',
    'slow',
    '-b:v',
    `${settings.videoKbps}k`,
    '-passlogfile',
    log,
  ];
  try {
    ff([...video, '-pass', '1', '-an', '-f', 'mp4', nullOutput()]);
    ff([
      ...video,
      '-pass',
      '2',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      `${settings.audioKbps}k`,
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-movflags',
      '+faststart',
      out,
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const bytes = statSync(out).size;
  if (bytes > maxBytes) throw new Error(`${out} came to ${bytes} bytes, over ${maxBytes}; the two-pass rate overshot`);
  return { ...settings, bytes };
}

/** Verifies the master, makes a review copy and records its derivation for delivery. */
export async function writeVerifiedPhone(cut, out, options) {
  if (resolve(cut) === resolve(out)) throw Error('The phone copy cannot replace its master');
  const source = await verifiedDelivery(cut);
  const seconds = probeSeconds(cut);
  if (!(seconds > 0)) throw Error('The verified master has no time to transcode');
  const receipt = out + '.inputs.json';
  let settings;
  await writeAtomically(out, async (partial) => {
    settings = writePhone(cut, partial, options);
    const duration = probeSeconds(partial);
    if (!readMp4File(partial).faststart || !Number.isFinite(duration) || Math.abs(duration - seconds) > 0.05)
      throw Error('The phone copy failed its fast-start or duration check');
    if ((await verifiedDelivery(cut)).footageSha256 !== source.footageSha256)
      throw Error('The master changed while the phone copy was encoding');
    rmSync(receipt, { force: true });
  });
  const { signature, footageSha256, ...evidence } = source;
  writeFileSync(
    receipt,
    JSON.stringify(
      sealFootage({
        ...evidence,
        derivative: 'phone',
        masterSha256: footageSha256,
        footageSha256: await footageDigest(out),
      }),
      null,
      2,
    ) + '\n',
  );
  await verifiedDelivery(out);
  return settings;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      columns: { type: 'string' },
      count: { type: 'string' },
      gap: { type: 'string' },
      fps: { type: 'string' },
      'max-mb': { type: 'string' },
    },
  });
  const [command, a, b] = positionals;
  if (!values.out || !['sheet', 'darkest', 'phone'].includes(command) || !a || (command === 'sheet' && !b)) {
    console.error(
      'usage: node tools/shot/review.mjs sheet <edit.json> <cut.mp4> --out <png> | darkest <frames folder> --out <png> | phone <cut.mp4> --out <mp4>',
    );
    return 2;
  }
  const out = resolve(values.out);
  if (command === 'sheet')
    console.log(
      `${writeSheet(JSON.parse(readFileSync(a, 'utf8')), resolve(b), out, { columns: Number(values.columns ?? 10) })} spans -> ${out}`,
    );
  if (command === 'darkest')
    for (const p of writeDarkest(resolve(a), out, {
      count: Number(values.count ?? 5),
      gap: Number(values.gap ?? 2),
      fps: Number(values.fps ?? 24),
    }))
      console.log(`frame ${p.frame} at ${timecode(p.frame, Number(values.fps ?? 24))}, mean luma ${p.luma.toFixed(1)}`);
  if (command === 'phone') {
    const r = await writeVerifiedPhone(resolve(a), out, { maxBytes: Number(values['max-mb'] ?? 30) * 1e6 });
    console.log(`${out}: ${r.width} x ${r.height}, ${r.videoKbps} + ${r.audioKbps} kb/s, ${r.bytes} bytes`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
