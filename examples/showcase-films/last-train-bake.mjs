// Bakes Last Train's lightmaps with Margo's GPU solver in a headless browser and keeps them in the asset library
// (last-tram-2/bakes/<tier>/: one .mglm file per mesh and manifest.json), where the player loads them instead of baking.
// Usage: node examples/showcase-films/last-train-bake.mjs [--passes=1024] [--only=<node name regexp>]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openBrowser } from '../../scripts/browser.js';
import { filmCacheRoot } from '../../vite.config.mjs';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const passes = arg('passes', null);
const only = arg('only', null);
// The film's FOLDERS.bakes (last-train.js), where the film reads its bakes.
// Into the film's cache (MARGO_FILM_CACHE: the film's own folder), where the page reads them at /film-cache/.
const out = join(filmCacheRoot(), 'bakes', 'film');
mkdirSync(out, { recursive: true });

const browser = await openBrowser({ startPath: '/examples/showcase-films/last-train.html', openPath: '/tools/shot/blank.html', port: 'free' });
try {
  const { page } = browser;
  await page.setViewportSize({ width: 640, height: 360 });
  page.on('console', (m) => m.type() === 'error' && console.error('page:', m.text()));
  const origin = `http://127.0.0.1:${browser.server.config.server.port}`;
  await page.goto(`${origin}/examples/showcase-films/last-train.html?capture=1&bake=1`, {
    waitUntil: 'load',
    timeout: 300000,
  });
  await page.waitForFunction(() => window.showcase?.bake, null, { timeout: 300000 });
  const started = Date.now();
  const result = await page.evaluate(
    async ({ passes, only }) => {
      const { files, manifest } = await window.showcase.bake({
        ...(passes ? { passes: Number(passes) } : {}),
        ...(only ? { only: new RegExp(only) } : {}),
      });
      const encoded = {};
      for (const [name, bytes] of Object.entries(files)) {
        let text = '';
        for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
        encoded[name] = btoa(text);
      }
      return { encoded, manifest };
    },
    { passes, only },
  );
  for (const [name, base64] of Object.entries(result.encoded)) writeFileSync(join(out, name), Buffer.from(base64, 'base64'));
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(result.manifest, null, 2) + '\n');
  console.log(`${result.manifest.entries.length} bakes in ${Math.round((Date.now() - started) / 1000)} s to ${out}`);
} finally {
  await browser.close();
}
