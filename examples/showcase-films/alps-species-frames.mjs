// Stills of the Alps conifers page (alps-species.html): the lineup (0), the larch's seasons (1) and the alps-subalpine
// hillside (2), for judging the species on real Margo frames. Writes <out>/<view>.png and <out>/numbers.json.
// Usage: node examples/showcase-films/alps-species-frames.mjs --out=<folder> [--size=1920x1080]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openBrowser } from '../../scripts/browser.js';

const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = arg('out', 'test-results/alps-species');
const [width, height] = arg('size', '1920x1080').split('x').map(Number);
mkdirSync(out, { recursive: true });
const browser = await openBrowser({
  startPath: '/examples/showcase-films/alps-species.html',
  openPath: '/tools/shot/blank.html',
  port: 'free',
});
try {
  const { page } = browser;
  await page.setViewportSize({ width, height });
  await page.addInitScript({
    content:
      'document.addEventListener("DOMContentLoaded",()=>{const s=document.createElement("style");s.textContent="#controls,#status{display:none!important}";document.head.append(s)})',
  });
  page.on('console', (m) => m.type() === 'error' && console.error('page:', m.text()));
  let failed;
  const failure = new Promise((_, reject) => (failed = reject));
  failure.catch(() => {});
  page.on('pageerror', (e) => failed(new Error('page error: ' + e.message)));
  const origin = `http://127.0.0.1:${browser.server.config.server.port}`;
  await page.goto(`${origin}/examples/showcase-films/alps-species.html?capture=1`, {
    waitUntil: 'load',
    timeout: 600000,
  });
  await Promise.race([
    page.waitForSelector('#viewport[data-ready="true"]', { timeout: 600000, state: 'attached' }),
    failure,
  ]);
  const frames = (n) =>
    page.evaluate(
      (n) =>
        new Promise((r) => {
          let k = 0;
          const f = () => (++k >= n ? r() : requestAnimationFrame(f));
          requestAnimationFrame(f);
        }),
      n,
    );
  for (const [time, name] of [
    [0, 'lineup'],
    [1, 'larch-seasons'],
    [2, 'hillside'],
  ]) {
    await page.evaluate((time) => window.showcase.apply({ time }, true), time);
    await frames(40);
    const file = join(out, `${name}.png`);
    await page.screenshot({ path: file });
    console.log(file);
  }
  const numbers = await page.evaluate(() => ({ forms: window.showcase.forms, counts: window.showcase.counts }));
  writeFileSync(join(out, 'numbers.json'), JSON.stringify(numbers, null, 2) + '\n');
} finally {
  await browser.close();
}
