// margoengine.com/examples/ (scripts/build-examples.mjs, examples/live/films.mjs): the committed page is what the list
// writes, every film is on it without JavaScript, every picture comes from a probe of the film's own shot file, a film
// called live loads nothing the repository does not hold, and Below the Swell reads the asset library. Plain files: no
// browser, no build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { examplesPage, pageFile } from '../scripts/build-examples.mjs';
import { siteFiles } from '../scripts/support/site-routes.mjs';
import { films, groups } from '../examples/live/films.mjs';
import { assetRoot, DEFAULT_ASSET_ROOT } from '../examples/underwater-cable/library.js';
import {
  asset as wakeAsset,
  assetRoot as wakeRoot,
  DEFAULT_ASSET_ROOT as WAKE_ASSET_ROOT,
} from '../examples/first-wake/library.js';
import { libraryFolder as wakeFolder } from '../examples/first-wake/library-folder.mjs';
import { assetLibraryRoot } from '../vite.config.mjs';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8').replace(/\r\n/g, '\n');
const page = read(pageFile);
const hosted = films.filter((film) => film.hosted);

/** Width and height of a WebP file, from its first chunk (RFC 9649, section 2). */
function webpSize(bytes) {
  assert.equal(bytes.toString('latin1', 0, 4) + bytes.toString('latin1', 8, 12), 'RIFFWEBP');
  const chunk = bytes.toString('latin1', 12, 16);
  if (chunk === 'VP8 ') return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
  if (chunk === 'VP8X') return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
  const bits = bytes.readUInt32LE(21);
  return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
}

test('the committed examples page is what the film list writes', () => {
  assert.equal(page, examplesPage(), 'run node scripts/build-examples.mjs');
});

test('every film and its list entry are in the HTML, with search the only thing script adds', () => {
  assert.equal(new Set(films.map((film) => film.id)).size, films.length);
  for (const film of films) {
    assert.ok(groups.includes(film.group), `${film.id}: unknown group ${film.group}`);
    const place = film === films[0] ? `<section class="opening" id="${film.id}"` : `<li class="film" id="${film.id}"`;
    assert.equal(page.split(place).length, 2, `${film.id} is on the page once`);
    assert.ok(page.includes(`<a href="#${film.id}">`), `${film.id} is in the theme list`);
    const picture = film === films[0] ? `src="./thumbs/${film.id}-large.webp"` : `src="./thumbs/${film.id}.webp"`;
    assert.ok(page.includes(picture), `${film.id} has its picture`);
    assert.ok(existsSync(resolve(root, film.source)), `${film.id}: ${film.source} is missing`);
    if (film.hosted) assert.ok(page.includes(`href="./${film.hosted.url}"`), `${film.id} links its live page`);
  }
  assert.match(page, /<form role="search" id="search" hidden>/);
  assert.equal((page.match(/Not hosted yet<\/span>/g) ?? []).length, films.length - hosted.length);
  assert.doesNotMatch(page, /[–—]/, 'no en or em dashes in the page');
});

test('every film with a shot file in the repository is on the page', () => {
  const listed = new Set(films.map((film) => film.still.shot));
  const shots = readdirSync(resolve(root, 'examples/showcase-films'))
    .filter((name) => name.endsWith('.shot.json'))
    .map((name) => `examples/showcase-films/${name}`);
  shots.push('examples/first-wake/shot.json', 'examples/glass-bench/shot.json', 'examples/underwater-cable/shot.json');
  assert.deepEqual(
    shots.filter((shot) => !listed.has(shot)),
    [],
  );
});

test('every picture is a probe frame of the film, 640 x 360 WebP and small enough for a phone', () => {
  for (const film of films) {
    const { shot } = JSON.parse(read(film.still.shot));
    assert.ok(film.still.probe in shot.probes, `${film.id}: ${film.still.shot} has no probe ${film.still.probe}`);
    const file = resolve(root, `site/examples/thumbs/${film.id}.webp`);
    assert.deepEqual(webpSize(readFileSync(file)), [640, 360], film.id);
    assert.ok(statSync(file).size < 80_000, `${film.id}.webp is ${statSync(file).size} bytes`);
  }
  const large = resolve(root, `site/examples/thumbs/${films[0].id}-large.webp`);
  assert.deepEqual(webpSize(readFileSync(large)), [1280, 720]);
  assert.ok(statSync(large).size < 220_000);
});

/** `entry` and every local module it imports, statically or with import(), as one text per file. */
function modules(entry, seen = new Map()) {
  if (seen.has(entry)) return seen;
  const text = read(entry);
  seen.set(entry, text);
  for (const [, target] of text.matchAll(/(?:from\s+|import\(\s*|import\s+)['"](\.{1,2}\/[^'"?]+)['"]/g)) {
    const next = join(dirname(entry), target).replace(/\\/g, '/');
    if (/\.[cm]?[jt]s$/.test(next)) modules(next, seen);
  }
  return seen;
}

/** The ways a film's module reaches a file git does not hold. */
const OUTSIDE =
  /asset-library|environment-films\.js|\/assets\.js|\/library\.js|new URL\(\s*['"]\.\/assets\/|test-results\//;

test('a film called live loads nothing the repository does not hold', () => {
  assert.match("import { asset } from './assets.js';", OUTSIDE);
  for (const film of hosted) {
    const entries = /\.[jt]s$/.test(film.source)
      ? [film.source]
      : readdirSync(resolve(root, film.source))
          .filter((name) => /^main\.[jt]s$/.test(name))
          .map((name) => `${film.source}/${name}`);
    assert.ok(entries.length, `${film.id} has no entry module`);
    for (const entry of entries)
      for (const [path, text] of modules(entry))
        if (!path.endsWith('needs-webgpu.js')) assert.doesNotMatch(text, OUTSIDE, `${film.id}: ${path}`);
  }
});

test('every live page has its own title and description, checks for WebGPU, and is a page the site serves', () => {
  const { served } = siteFiles(root),
    titles = new Set(),
    descriptions = new Set();
  const sources = [page, ...hosted.map((film) => read(`${film.hosted.root}/${film.hosted.page}`))];
  for (const html of sources) {
    titles.add(/<title>([^<]+)<\/title>/.exec(html)?.[1]);
    descriptions.add(/<meta name="description" content="([^"]+)"/.exec(html)?.[1]);
  }
  assert.ok(!titles.has(undefined) && !descriptions.has(undefined));
  assert.equal(titles.size, sources.length, 'titles are unique');
  assert.equal(descriptions.size, sources.length, 'descriptions are unique');
  for (const html of sources.slice(1)) assert.match(html, /needsWebGPU\(/);
  for (const film of hosted) {
    const path = `examples/${film.hosted.url}${film.hosted.url.endsWith('/') ? 'index.html' : ''}`;
    assert.ok(served.has(path), `${path} is not in scripts/support/site-routes.mjs`);
  }
  assert.ok(read('site/sitemap.xml').includes('<loc>https://margoengine.com/examples/</loc>'));
});

test('Below the Swell reads its files from the asset library, or the root a page names', () => {
  assert.equal(
    assetRoot('http://localhost:5173/examples/underwater-cable/').href,
    `http://localhost:5173${DEFAULT_ASSET_ROOT}`,
  );
  assert.equal(DEFAULT_ASSET_ROOT, '/asset-library/underwater-cable/');
  assert.equal(assetRoot('http://localhost/x/index.html?assets=../files').href, 'http://localhost/files/');
  assert.throws(() => assetRoot(), TypeError);
  assert.match(read('examples/underwater-cable/main.js'), /const assets = assetRoot\(\);/);
  assert.match(read('examples/underwater-cable/assets.mjs'), /'underwater-cable'/);
});

test('First Wake reads its files from the asset library, as its dev server and its Node tools find it', () => {
  assert.equal(wakeRoot('http://localhost:5173/examples/first-wake/').href, `http://localhost:5173${WAKE_ASSET_ROOT}`);
  assert.equal(wakeRoot('http://localhost/x/index.html?assets=../files').href, 'http://localhost/files/');
  assert.equal(
    wakeAsset('dawn.hdr', 'http://localhost/examples/first-wake/').href,
    'http://localhost/asset-library/underwater-first-wake/dawn.hdr',
  );
  // The folder served at that address: what the voyage bake writes and the foam proof reads.
  const library = resolve(root, 'test-results/some-library');
  assert.equal(
    wakeFolder({ MARGO_ASSET_LIBRARY: library }),
    join(assetLibraryRoot({ MARGO_ASSET_LIBRARY: library }), 'underwater-first-wake'),
  );
  assert.equal(wakeFolder({}), join(assetLibraryRoot({}), 'underwater-first-wake'));
  // The foam proof looks for the paths the page asked the server for, not the files' paths on disk.
  assert.match(
    read('packages/water/test/first-wake-foam-proof.mjs'),
    /watch\.loaded\.has\(`\$\{DEFAULT_ASSET_ROOT\}\$\{asset\}`\)/,
  );
  // No module of the film names a folder beside the page, which a fresh checkout does not have.
  for (const name of readdirSync(resolve(root, 'examples/first-wake')).filter((file) => /\.m?js$/.test(file)))
    assert.doesNotMatch(read(`examples/first-wake/${name}`), /assets\/[\w-]*(?:\.\w|['"`])/, name);
});
