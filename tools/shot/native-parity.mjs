#!/usr/bin/env node
// The parity test a film passes before it renders natively (AGENTS.md, the Dawn exception): the same shot rendered in a
// browser page and by the native host (film.mjs --native), on the same baseline, compared frame by frame.
//   node tools/shot/native-parity.mjs --browser <frames folder> --native <frames folder> --out <dir>
// Each folder is a render's output (manifest.json and frames/). For every frame both renders kept, over the RGB
// channels of every pixel:
// - 8 bits: the mean absolute difference in levels (MAD), the PSNR (peak 255) and the largest difference;
// - linear light: the same after the sRGB decoding (IEC 61966-2-1), MAD and PSNR with peak 1.
// A frame passes at an 8-bit PSNR of at least PARITY_PSNR_DB and an 8-bit MAD of at most PARITY_MAD (docs/shots.md,
// Native renders: why these). The render passes when every frame does, both renders kept the same frames, and at least
// one was compared; anything else, or a frame that cannot be read, fails (exit 1). parity.json holds every frame's
// figures; the three worst frames' differences, amplified 8 times, are written as PNGs for a look by eye.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pngFile } from './native-dom.mjs';

/** The least 8-bit PSNR a frame passes at, dB: an RMS difference of 2.55 levels, visually lossless (docs/shots.md). */
export const PARITY_PSNR_DB = 40;
/** The largest 8-bit mean absolute difference a frame passes at, levels. */
export const PARITY_MAD = 1;

const LINEAR = Float64Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const psnr = (mse, peak) => (mse === 0 ? Infinity : 10 * Math.log10((peak * peak) / mse));

/** Parity figures of two RGBA frames of one size: `bits8` and `linear` ({ mad, psnr }), `max` (levels). */
export function frameParity(a, b) {
  if (a.width !== b.width || a.height !== b.height)
    throw new RangeError(`the frames are ${a.width} x ${a.height} and ${b.width} x ${b.height}`);
  let abs = 0,
    sq = 0,
    max = 0,
    labs = 0,
    lsq = 0;
  const n = a.width * a.height * 3;
  for (let i = 0; i < a.data.length; i += 4)
    for (let c = 0; c < 3; c++) {
      const x = a.data[i + c],
        y = b.data[i + c],
        d = Math.abs(x - y),
        l = Math.abs(LINEAR[x] - LINEAR[y]);
      abs += d;
      sq += d * d;
      labs += l;
      lsq += l * l;
      if (d > max) max = d;
    }
  return { bits8: { mad: abs / n, psnr: psnr(sq / n, 255) }, linear: { mad: labs / n, psnr: psnr(lsq / n, 1) }, max };
}

/** Whether a frame's figures pass. */
export const framePasses = (f) => f.bits8.psnr >= PARITY_PSNR_DB && f.bits8.mad <= PARITY_MAD;

/** The difference of two frames, amplified 8 times, as RGBA. */
const difference = (a, b) => {
  const out = new Uint8Array(a.data.length);
  for (let i = 0; i < a.data.length; i += 4) {
    for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, Math.abs(a.data[i + c] - b.data[i + c]) * 8);
    out[i + 3] = 255;
  }
  return out;
};

/** Compares two renders' kept frames (`read(folder, file)` gives a frame's RGBA). Resolves the report. */
export async function compareRenders({ browser, native, read }) {
  const manifest = (dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')),
    a = manifest(browser),
    b = manifest(native);
  const report = {
    format: 'margo-native-parity',
    version: 1,
    browser,
    native,
    thresholds: { psnrDb: PARITY_PSNR_DB, mad: PARITY_MAD },
    frames: [],
    pass: false,
    problems: [],
  };
  if (a.files.length !== b.files.length)
    report.problems.push(`the browser render kept ${a.files.length} frames, the native ${b.files.length}`);
  const count = Math.min(a.files.length, b.files.length);
  for (let i = 0; i < count; i++) {
    const fa = a.files[i],
      fb = b.files[i];
    if (fa.index !== fb.index) {
      report.problems.push(`frame ${i} is ${fa.index} in the browser render and ${fb.index} in the native`);
      break;
    }
    const figures = frameParity(await read(browser, fa.file), await read(native, fb.file));
    report.frames.push({ index: fa.index, identical: fa.sha256 === fb.sha256, ...figures, pass: framePasses(figures) });
  }
  if (!report.frames.length) report.problems.push('no frame was compared');
  const failed = report.frames.filter((f) => !f.pass);
  if (failed.length)
    report.problems.push(`${failed.length} of ${report.frames.length} frames fail (first ${failed[0].index})`);
  const by = (key) => report.frames.reduce((worst, f) => (worst === null || key(f) > key(worst) ? f : worst), null);
  report.summary = report.frames.length
    ? {
        compared: report.frames.length,
        identical: report.frames.filter((f) => f.identical).length,
        worstPsnr: by((f) => -f.bits8.psnr),
        worstMad: by((f) => f.bits8.mad),
        meanMad: report.frames.reduce((s, f) => s + f.bits8.mad, 0) / report.frames.length,
        meanLinearMad: report.frames.reduce((s, f) => s + f.linear.mad, 0) / report.frames.length,
        largest: Math.max(...report.frames.map((f) => f.max)),
      }
    : null;
  report.pass = report.problems.length === 0;
  return report;
}

async function main() {
  const { values } = parseArgs({
    options: { browser: { type: 'string' }, native: { type: 'string' }, out: { type: 'string' } },
  });
  if (!values.browser || !values.native || !values.out)
    throw new TypeError('usage: native-parity.mjs --browser <frames> --native <frames> --out <dir>');
  const { decodePNG } = await import('@margoengine/headless/compare'),
    out = resolve(values.out),
    read = async (dir, file) => decodePNG(new Uint8Array(readFileSync(join(dir, file))));
  mkdirSync(out, { recursive: true });
  const report = await compareRenders({ browser: resolve(values.browser), native: resolve(values.native), read });
  const worst = [...report.frames].sort((x, y) => x.bits8.psnr - y.bits8.psnr).slice(0, 3),
    manifest = (dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  for (const f of worst) {
    const a = await read(report.browser, manifest(report.browser).files.find((x) => x.index === f.index).file),
      b = await read(report.native, manifest(report.native).files.find((x) => x.index === f.index).file);
    writeFileSync(
      join(out, `difference-${String(f.index).padStart(4, '0')}.png`),
      await pngFile(a.width, a.height, difference(a, b)),
    );
  }
  writeFileSync(join(out, 'parity.json'), JSON.stringify(report, null, 1) + '\n');
  const s = report.summary;
  if (s)
    console.log(
      `parity: ${s.compared} frames, ${s.identical} identical; worst 8-bit PSNR ${s.worstPsnr.bits8.psnr.toFixed(2)} dB (frame ${s.worstPsnr.index}), worst MAD ${s.worstMad.bits8.mad.toFixed(3)} levels (frame ${s.worstMad.index}), mean MAD ${s.meanMad.toFixed(3)} levels, mean linear MAD ${s.meanLinearMad.toExponential(2)}, largest difference ${s.largest} levels`,
    );
  for (const problem of report.problems) console.log(`parity problem: ${problem}`);
  if (!report.pass) throw new Error('native parity failed');
  console.log('parity: pass');
}

if (import.meta.main) {
  const { runNative } = await import('./native.mjs');
  runNative(main);
}
