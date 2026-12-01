// Film assets never go into git (Scott, 2026-11-16): the root Vite config serves the library folder beside the
// checkouts at /asset-library/, so the shot tool's dev server (scripts/browser.js startDevServer, which loads the root
// config) and `npm run dev:examples` hand pages the files where they live. Without the plugin Vite answers an unknown
// path with its HTML fallback, so a loader got a page instead of the model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { startDevServer } from '../scripts/browser.js';
import { assetLibraryRoot, filmCacheRoot, mainCheckout } from '../vite.config.mjs';

test('the asset library root is MARGO_ASSET_LIBRARY, else Assets/blender-library two folders above the checkout', () => {
  assert.equal(assetLibraryRoot({ MARGO_ASSET_LIBRARY: join(tmpdir(), 'lib') }), join(tmpdir(), 'lib'));
  assert.match(assetLibraryRoot({}).replaceAll(sep, '/'), /\/Assets\/blender-library$/);
});

test('a film cache is MARGO_FILM_CACHE, else the checkout\'s test-results/film-cache, and is served at /film-cache/', {
  timeout: 120_000,
}, async () => {
  // Last Train's bakes and renders go to the film's own folder (D:/Margo/Movies/Last Train/cache on the dev PC), not
  // into the asset library on a full C: drive; the page reads them at /film-cache/.
  assert.equal(filmCacheRoot({ MARGO_FILM_CACHE: join(tmpdir(), 'cache') }), join(tmpdir(), 'cache'));
  assert.match(filmCacheRoot({}).replaceAll(sep, '/'), /\/test-results\/film-cache$/);
  const cache = mkdtempSync(join(tmpdir(), 'margo-film-cache-'));
  mkdirSync(join(cache, 'bakes'), { recursive: true });
  writeFileSync(join(cache, 'bakes', 'manifest.json'), '{"entries":[]}\n');
  const before = process.env.MARGO_FILM_CACHE;
  process.env.MARGO_FILM_CACHE = cache;
  let dev;
  try {
    dev = await startDevServer({ startPath: '/LICENSE', port: 'free' });
    const origin = `http://127.0.0.1:${dev.server.config.server.port}`;
    const ok = await fetch(`${origin}/film-cache/bakes/manifest.json`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'application/json');
    assert.deepEqual(await ok.json(), { entries: [] });
    const escape = await fetch(`${origin}/film-cache/bakes/..%2F..%2Fx.json`);
    assert.equal(escape.status, 403);
    await escape.text();
  } finally {
    if (before === undefined) delete process.env.MARGO_FILM_CACHE;
    else process.env.MARGO_FILM_CACHE = before;
    await dev?.close();
    rmSync(cache, { recursive: true, force: true });
  }
});

test('a linked worktree measures the default library from its main checkout, not from its own deeper folder', () => {
  const dev = mkdtempSync(join(tmpdir(), 'margo-dev-root-'));
  const main = join(dev, 'Projects', 'engine');
  const tree = join(main, '.claude', 'worktrees', 'lane');
  mkdirSync(join(main, '.git', 'worktrees', 'lane'), { recursive: true });
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(main, '.git', 'worktrees', 'lane', 'commondir'), '../..\n');
  writeFileSync(join(tree, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'lane')}\n`);
  assert.equal(mainCheckout(tree), main);
  assert.equal(mainCheckout(main), main);
  assert.equal(assetLibraryRoot({}, tree), join(dev, 'Assets', 'blender-library'));
  assert.equal(assetLibraryRoot({}, main), join(dev, 'Assets', 'blender-library'));
});

test('a dev server serves library files at /asset-library/ and refuses paths outside it', {
  timeout: 120_000,
}, async () => {
  const lib = mkdtempSync(join(tmpdir(), 'margo-asset-library-'));
  mkdirSync(join(lib, 'film', 'prop'), { recursive: true });
  const bytes = Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]);
  writeFileSync(join(lib, 'film', 'prop', 'prop one.glb'), bytes);
  const before = process.env.MARGO_ASSET_LIBRARY;
  process.env.MARGO_ASSET_LIBRARY = lib;
  let dev;
  try {
    dev = await startDevServer({ startPath: '/LICENSE', port: 'free' });
    const origin = `http://127.0.0.1:${dev.server.config.server.port}`;
    const ok = await fetch(`${origin}/asset-library/film/prop/prop%20one.glb`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'model/gltf-binary');
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), bytes);
    const missing = await fetch(`${origin}/asset-library/film/prop/none.glb`);
    assert.equal(missing.status, 404);
    await missing.text();
    const escape = await fetch(`${origin}/asset-library/film/..%2F..%2F..%2Fpackage.json`);
    assert.equal(escape.status, 403);
    await escape.text();
    const post = await fetch(`${origin}/asset-library/film/prop/prop%20one.glb`, { method: 'POST' });
    assert.equal(post.status, 405);
    await post.text();
  } finally {
    if (before === undefined) delete process.env.MARGO_ASSET_LIBRARY;
    else process.env.MARGO_ASSET_LIBRARY = before;
    await dev?.close();
    rmSync(lib, { recursive: true, force: true });
  }
});
