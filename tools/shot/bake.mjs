#!/usr/bin/env node
// A scene's light bake, kept beside it (docs/shots.md, "Baking a film's light"): opens the scene's page in a headless
// browser with `?capture=1&bake=1`, asks its `showcase.bake({ passes, only })` for the lightmap files and their manifest
// (the page bakes with @margoengine/lightmap: GPULightmapBaker, sized by lightmapSize, its scene from bakeOccluders),
// and writes each file and manifest.json into `--out`, where the page's player loads them instead of baking. The page
// owns what is baked and how (its lights, sky, ground and which meshes); this tool only opens it, calls it and keeps
// what it gives. A browser that got no GPU is relaunched as a shot's is (relaunch.mjs).
//   node tools/shot/bake.mjs <page path> --out <folder> [--passes <n>] [--only <node name regexp>]
//     page path: from the repository root, e.g. examples/showcase-films/last-train.html
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '../../scripts/browser.js';
import { closeAndReap, withRelaunch } from './relaunch.mjs';

/**
 * Checks what a page's bake gave: `{ files: { name: base64 }, manifest: { entries: [{ file }] } }`, every manifest
 * entry's file among the files and every name a plain file name (no folder, no `..`). Returns the entries.
 * @throws TypeError naming the first problem.
 */
export function checkBake(result) {
  if (!result || typeof result.files !== 'object' || !Array.isArray(result.manifest?.entries))
    throw new TypeError('the page bake must give { files, manifest: { entries } }');
  for (const name of Object.keys(result.files))
    if (!/^[\w.-]+$/.test(name) || name.startsWith('.') || name === 'manifest.json')
      throw new TypeError(`bake file name ${JSON.stringify(name)} must be a plain file name`);
  // Fails closed: a bake that baked nothing is no bake.
  if (!result.manifest.entries.length) throw new TypeError('the page baked no lightmap: its manifest lists no entries');
  for (const entry of result.manifest.entries)
    if (!(entry?.file in result.files))
      throw new TypeError(`the manifest names ${entry?.file}, which the bake did not give`);
  return result.manifest.entries;
}

/** Bakes the page at `path` and writes its files to `out`; resolves the manifest. */
export async function bakePage(path, { out, passes = null, only = null, log = console.error } = {}) {
  mkdirSync(out, { recursive: true });
  let browser;
  const result = await withRelaunch({
    run: async () => {
      browser ??= await openBrowser({ startPath: `/${path}`, openPath: '/tools/shot/blank.html', port: 'free' });
      const { page } = browser;
      await page.setViewportSize({ width: 640, height: 360 });
      page.on('console', (m) => m.type() === 'error' && log(`page: ${m.text()}`));
      // Fails closed and fast: a page that throws while loading never offers its bake; stop at its error, not a timeout.
      let failed;
      const failure = new Promise((_, reject) => (failed = reject));
      failure.catch(() => {});
      page.on('pageerror', (e) =>
        failed(Object.assign(new Error(`the page threw while loading: ${e.message}`), { code: 'PAGE_ERROR' })),
      );
      const origin = `http://127.0.0.1:${browser.server.config.server.port}`;
      await page.goto(`${origin}/${path}?capture=1&bake=1`, { waitUntil: 'load', timeout: 300000 });
      await Promise.race([page.waitForFunction(() => globalThis.showcase?.bake, null, { timeout: 300000 }), failure]);
      return page.evaluate(
        async ({ passes, only }) => {
          const { files, manifest } = await globalThis.showcase.bake({
            ...(passes ? { passes: Number(passes) } : {}),
            ...(only ? { only: new RegExp(only) } : {}),
          });
          const encoded = {};
          for (const [name, bytes] of Object.entries(files)) {
            let text = '';
            for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
            encoded[name] = btoa(text);
          }
          return { files: encoded, manifest };
        },
        { passes, only },
      );
    },
    close: async () => {
      const closing = browser;
      browser = undefined;
      await closeAndReap(closing, { log });
    },
    log,
  }).finally(() => closeAndReap(browser, { log }));
  checkBake(result);
  for (const [name, base64] of Object.entries(result.files))
    writeFileSync(join(out, name), Buffer.from(base64, 'base64'));
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(result.manifest, null, 2) + '\n');
  return result.manifest;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' }, passes: { type: 'string' }, only: { type: 'string' } },
  });
  const [path] = positionals;
  if (!path || !values.out) {
    console.error('usage: node tools/shot/bake.mjs <page path> --out <folder> [--passes <n>] [--only <regexp>]');
    return 2;
  }
  const started = Date.now(),
    out = resolve(values.out),
    manifest = await bakePage(path.replace(/^\/+/, ''), {
      out,
      passes: values.passes ?? null,
      only: values.only ?? null,
    });
  console.log(`${manifest.entries.length} bakes in ${Math.round((Date.now() - started) / 1000)} s to ${out}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
