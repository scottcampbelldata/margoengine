// Brightness numbers of Last Train graphics stills, so legibility is judged on measures and not by eye alone: for each
// PNG in a folder the mean and 5th / 50th / 95th percentile luminance (sRGB-encoded Rec. 709, 0 to 1), the fraction of
// crushed pixels (luminance below 0.04) and of clipped pixels (every channel at 250 or more), written to <folder>/luma.json
// and printed as a table.
// Usage: node examples/showcase-films/last-train-graphics-luma.mjs <folder> [<folder>...]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openBrowser } from '../../scripts/browser.js';

const folders = process.argv.slice(2);
if (!folders.length) throw new Error('Usage: last-train-graphics-luma.mjs <folder> [<folder>...]');
const browser = await openBrowser({ startPath: '/tools/shot/blank.html', openPath: '/tools/shot/blank.html', port: 'free' });
try {
  for (const folder of folders) {
    const rows = {};
    for (const file of readdirSync(folder).filter((f) => /^[a-z0-9-]+-\d+s\.png$/.test(f))) {
      const png = readFileSync(join(folder, file)).toString('base64');
      rows[file.replace('.png', '')] = await browser.page.evaluate(async (png) => {
        const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
        const c = new OffscreenCanvas(img.width, img.height), g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        const { data } = g.getImageData(0, 0, img.width, img.height), n = img.width * img.height, hist = new Uint32Array(256);
        let sum = 0, crushed = 0, clipped = 0;
        for (let i = 0; i < data.length; i += 4) {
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
        const r = (v) => Math.round(v * 1000) / 1000;
        return { mean: r(sum / n / 255), p5: r(pct(0.05)), p50: r(pct(0.5)), p95: r(pct(0.95)), crushed: r(crushed / n), clipped: r(clipped / n) };
      }, png);
    }
    writeFileSync(join(folder, 'luma.json'), JSON.stringify(rows, null, 2) + '\n');
    console.log(folder);
    for (const [name, v] of Object.entries(rows)) console.log(`${name.padEnd(18)} mean ${v.mean}  p5 ${v.p5}  p50 ${v.p50}  p95 ${v.p95}  crushed ${v.crushed}  clipped ${v.clipped}`);
  }
} finally {
  await browser.close();
}
