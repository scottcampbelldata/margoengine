// Last Train graphics: stills of each graphic at its probe moments (last-train-graphics.js GRAPHICS), for judging the
// look on real frames (AGENTS.md rule 9) and for the making-of record. Writes <out>/<graphic>-<seconds>.png and
// <out>/contact.png. The numbers each graphic computed from its data (shortfall, grades, lengths) go to <out>/numbers.json.
// Usage: node examples/showcase-films/last-train-graphics-frames.mjs --out=<folder> [--only=c3-map,title] [--size=1920x1080]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openBrowser } from '../../scripts/browser.js';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = arg('out', 'test-results/last-train-graphics');
const only = arg('only', null)?.split(',');
const [width, height] = arg('size', '1920x1080').split('x').map(Number);
mkdirSync(out, { recursive: true });
const browser = await openBrowser({ startPath: '/examples/showcase-films/last-train-graphics.html', openPath: '/tools/shot/blank.html', port: 'free' });
const stills = [], numbers = {};
try {
  const { page } = browser;
  await page.setViewportSize({ width, height });
  await page.addInitScript({ content: 'document.addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent="#controls,#status{display:none!important}";document.head.append(s)})' });
  page.on('console', (m) => m.type() === 'error' && console.error('page:', m.text()));
  let failed;
  const failure = new Promise((_, reject) => (failed = reject));
  failure.catch(() => {});
  page.on('pageerror', (e) => failed(new Error('page error: ' + e.message)));
  // A page that throws while loading never becomes ready: stop at its error instead of waiting out the timeout.
  const ready = () => Promise.race([page.waitForSelector('#viewport[data-ready="true"]', { timeout: 300000, state: 'attached' }), failure]);
  const origin = `http://127.0.0.1:${browser.server.config.server.port}`;
  const frames = (n) => page.evaluate((n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
  // The page lists the graphics (last-train-graphics.js GRAPHICS); the first load reads it.
  await page.goto(`${origin}/examples/showcase-films/last-train-graphics.html?capture=1&shot=title`, { waitUntil: 'load', timeout: 300000 });
  await ready();
  const GRAPHICS = await page.evaluate(() => window.showcase.graphics);
  for (const graphic of GRAPHICS.filter((g) => !only || only.includes(g.name))) {
    await page.goto(`${origin}/examples/showcase-films/last-train-graphics.html?capture=1&shot=${graphic.name}`, { waitUntil: 'load', timeout: 300000 });
    await ready();
    numbers[graphic.name] = await page.evaluate(() => window.showcase.numbers ?? null);
    for (const time of graphic.probes) {
      // Play up to the moment at 24 frames a second, so every draw-on and counter is where the shot puts it.
      await page.evaluate((time) => {
        for (let t = Math.max(0, time - 2); t < time; t += 1 / 24) window.showcase.apply({ time: t });
        window.showcase.apply({ time }, true);
      }, time);
      await frames(12);
      const file = join(out, `${graphic.name}-${String(time).padStart(2, '0')}s.png`);
      await page.screenshot({ path: file });
      stills.push({ name: graphic.name, time, file });
      console.log(file);
    }
  }
  const cells = stills.map((c) => ({ ...c, png: readFileSync(c.file).toString('base64') }));
  const sheet = await page.evaluate(async (cells) => {
    const cw = 480, ch = 270, cols = 4, rows = Math.ceil(cells.length / cols);
    const canvas = new OffscreenCanvas(cw * cols, (ch + 22) * rows), g = canvas.getContext('2d');
    g.fillStyle = '#111';
    g.fillRect(0, 0, canvas.width, canvas.height);
    for (const [i, c] of cells.entries()) {
      const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + c.png)).blob());
      const x = (i % cols) * cw, y = Math.floor(i / cols) * (ch + 22);
      g.drawImage(img, x, y + 22, cw, ch);
      g.fillStyle = '#eee';
      g.font = '15px sans-serif';
      g.fillText(`${c.name}  ${c.time} s`, x + 6, y + 16);
    }
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  }, cells);
  writeFileSync(join(out, 'contact.png'), Buffer.from(sheet, 'base64'));
  writeFileSync(join(out, 'numbers.json'), JSON.stringify(numbers, null, 2) + '\n');
} finally {
  await browser.close();
}
