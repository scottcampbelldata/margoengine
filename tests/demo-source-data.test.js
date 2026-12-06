// A demo's source/ rebuilds it (node scripts/web-demos/build.mjs <name>), so every data file its code imports must be
// there. height-streaming's survey tiles arrived without their source copies (3eb5f2dd23): tiles.js imports
// ./launch.tile?url and globs ./tiles/*.tile, and the build failed on the missing launch file. The source copies must be
// the very bytes the built page ships (Vite copies a ?url asset as is, under a content hash).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import test from 'node:test';

const demo = resolve(import.meta.dirname, '..', 'demos', 'height-streaming');

test('height-streaming source holds the launch file and every survey tile its build imports, as shipped', () => {
  const source = readFileSync(join(demo, 'source', 'tiles.js'), 'utf8');
  assert.match(source, /from '\.\/launch\.tile\?url'/);
  const assets = readdirSync(join(demo, 'assets')).filter((name) => name.endsWith('.tile')),
    shipped = (stem) => {
      const name = assets.find((a) => a.startsWith(`${stem}-`) && /^[\w-]+-[\w-]{8}\.tile$/.test(a));
      assert.ok(name, `assets ships ${stem}`);
      return readFileSync(join(demo, 'assets', name));
    };
  assert.deepEqual(readFileSync(join(demo, 'source', 'launch.tile')), shipped('launch'));
  const tiles = readdirSync(join(demo, 'source', 'tiles'));
  // 14 x 14 tiles, less the 6 x 6 launch window the launch file carries.
  assert.equal(tiles.length, 14 * 14 - 6 * 6);
  for (const name of tiles)
    assert.deepEqual(readFileSync(join(demo, 'source', 'tiles', name)), shipped(name.slice(0, -5)));
});

// KB-DEMO-SOURCEDATA1: 3eb5f2dd23 left 69 data files out of 46 demos' source/ (the 21 whose build failed, and 25 more
// whose `new URL('./x', import.meta.url)` file was missing: Vite only warns there, so the rebuilt page fetched a 404).
// Every relative file a page module names must be a tracked file of the demo; Node tools beside the page (bake and
// prepare scripts, which import node: built-ins) write data rather than read it, so they are left out.

/** The relative files a page module names: static and dynamic imports, and `new URL('./x', import.meta.url)`. */
export function namedFiles(text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  const out = new Set();
  for (const m of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)(['"])(\.{1,2}\/[^'"]+)\1/gm))
    out.add(m[2]);
  for (const m of code.matchAll(/new URL\(\s*(['"`])(\.{1,2}\/[^'"`$]+)\1\s*,\s*import\.meta\.url\s*\)/g))
    out.add(m[2]);
  return [...out].map((spec) => spec.replace(/[?#].*$/, ''));
}

test('namedFiles reads imports, ?url and ?raw queries and new URL, and skips comments and template paths', () => {
  const text = [
    "import a from './a.json';",
    "import b from './assets/b.bin?url';",
    "import c from '../c.wgsl?raw';",
    "const d = new URL('./d.packed', import.meta.url);",
    "const e = await import('./e.js');",
    "// import f from './f.json';",
    'const g = new URL(`./tiles/${name}.tile`, import.meta.url);',
    "const h = 'https://example.org/x.json';",
  ].join('\n');
  assert.deepEqual(namedFiles(text).sort(), ['../c.wgsl', './a.json', './assets/b.bin', './d.packed', './e.js']);
});

test('every file a demo page module imports or opens with new URL is tracked in its source', () => {
  const root = resolve(import.meta.dirname, '..');
  const tracked = new Set(
    execFileSync('git', ['ls-files', 'demos'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n'),
  );
  const missing = [];
  for (const file of tracked) {
    if (!/^demos\/[^/]+\/source\/.+\.(?:m?js|ts)$/.test(file)) continue;
    const text = readFileSync(join(root, file), 'utf8');
    if (/\bfrom\s*['"]node:|\bimport\(\s*['"]node:/.test(text)) continue; // a Node tool beside the page
    for (const spec of namedFiles(text)) {
      const target = posix.normalize(posix.join(posix.dirname(file), spec));
      if (!tracked.has(target) && !tracked.has(`${target}.js`) && !tracked.has(`${target}.ts`))
        missing.push(`${file}: ${spec}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('every demo with a source/ has one entry module, a Node bake or prepare script beside it never counted', async () => {
  const { entryOf, nodeTool } = await import('../scripts/web-demos/entry.mjs');
  const demos = resolve(import.meta.dirname, '..', 'demos'),
    failed = [];
  for (const name of readdirSync(demos)) {
    const dir = join(demos, name);
    if (!existsSync(join(dir, 'source'))) continue;
    try {
      entryOf(dir);
    } catch (error) {
      failed.push(error.message);
    }
  }
  assert.deepEqual(failed, []);
  // caustic-glass keeps its bake script, build-bakes.mjs, beside open.js; it was taken for a second entry.
  assert.ok(nodeTool(join(demos, 'caustic-glass', 'source', 'build-bakes.mjs')));
  assert.equal(entryOf(join(demos, 'caustic-glass')), 'open.js');
});

// KB-DEMO-HDRSTATS1: no script recorded how hdr-window's atrium-stats.json was made. author-environment.mjs now writes
// it from the EXR it authors; run it in a copy of the source folder and hold the tracked file and picture to it.
test('hdr-window author-environment.mjs writes the peak atrium-stats.json ships, from its own EXR', async (t) => {
  const root = resolve(import.meta.dirname, '..'),
    source = join(root, 'demos', 'hdr-window', 'source'),
    dir = mkdtempSync(join(tmpdir(), 'hdr-stats-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(source, 'author-environment.mjs'), join(dir, 'author-environment.mjs'));
  execFileSync(process.execPath, [join(dir, 'author-environment.mjs')], {
    env: { ...process.env, MARGO_ENGINE_CHECKOUT: root },
    timeout: 60_000,
  });
  const made = JSON.parse(readFileSync(join(dir, 'atrium-stats.json'), 'utf8')),
    shipped = JSON.parse(readFileSync(join(source, 'atrium-stats.json'), 'utf8'));
  assert.deepEqual(made, shipped);
  const { parseEXR } = await import('../packages/environment/dist/exr.js'),
    mine = parseEXR(readFileSync(join(dir, 'atrium.exr'))),
    theirs = parseEXR(readFileSync(join(source, 'atrium.exr')));
  assert.deepEqual(mine.data, theirs.data);
});
