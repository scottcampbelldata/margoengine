#!/usr/bin/env node
// Brightness numbers of stills, so legibility is judged on measures and not by eye alone: for each PNG the mean and the
// 5th, 50th and 95th percentile luma (Rec. 709 weights on the sRGB-encoded channels, 0 to 1, in 256 bins), the share of
// crushed pixels (luma under 10 of 255) and of clipped ones (every channel at 250 or more). Decoded in Node
// (@margoengine/headless decodePNG), no browser. Written to <folder>/luma.json and printed as a table.
//   node tools/shot/luma.mjs <folder> [<folder>...] [--match=<regexp of file names>]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePNG } from '@margoengine/headless/compare';

const round = (v) => Math.round(v * 1000) / 1000;

/** The luma measures of RGBA (or RGB) bytes, `channels` a pixel. */
export function lumaStats(data, channels = 4) {
  const n = data.length / channels,
    hist = new Uint32Array(256);
  let sum = 0,
    crushed = 0,
    clipped = 0;
  for (let i = 0; i < data.length; i += channels) {
    const l = Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    hist[l]++;
    sum += l;
    if (l < 10) crushed++;
    if (data[i] >= 250 && data[i + 1] >= 250 && data[i + 2] >= 250) clipped++;
  }
  const pct = (p) => {
    let acc = 0;
    for (let v = 0; v < 256; v++) if ((acc += hist[v]) >= p * n) return v / 255;
    return 1;
  };
  return {
    mean: round(sum / n / 255),
    p5: round(pct(0.05)),
    p50: round(pct(0.5)),
    p95: round(pct(0.95)),
    crushed: round(crushed / n),
    clipped: round(clipped / n),
  };
}

/** Measures every PNG in `folder` whose name `match` takes, writes <folder>/luma.json; resolves the rows by name. */
export async function lumaFolder(folder, { match = /\.png$/i } = {}) {
  const rows = {};
  for (const file of readdirSync(folder)
    .filter((f) => /\.png$/i.test(f) && match.test(f))
    .sort()) {
    const { data, width, height } = await decodePNG(new Uint8Array(readFileSync(join(folder, file))));
    rows[file.replace(/\.png$/i, '')] = lumaStats(data, data.length / (width * height));
  }
  writeFileSync(join(folder, 'luma.json'), JSON.stringify(rows, null, 2) + '\n');
  return rows;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const match = process.argv.find((a) => a.startsWith('--match='))?.slice(8);
  const folders = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!folders.length) {
    console.error('usage: node tools/shot/luma.mjs <folder> [<folder>...] [--match=<regexp>]');
    process.exit(2);
  }
  for (const folder of folders) {
    const rows = await lumaFolder(folder, match ? { match: new RegExp(match) } : {});
    console.log(folder);
    for (const [name, v] of Object.entries(rows))
      console.log(
        `${name.padEnd(18)} mean ${v.mean}  p5 ${v.p5}  p50 ${v.p50}  p95 ${v.p95}  crushed ${v.crushed}  clipped ${v.clipped}`,
      );
  }
}
