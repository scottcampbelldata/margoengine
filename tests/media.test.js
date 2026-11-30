// Regression (KB-FF-MEDIA1 and KB-FF-PREFS1, 2026-11-29): on the shipped Firefox over WebDriver BiDi
// (MARGO_BROWSER=firefox-native) page.emulateMedia did nothing (Playwright's BiDi page leaves it empty), so viewcube's
// "auto in a dark scheme" and the orrery's "time ran under reduced motion" failed; and openBrowser dropped the caller's
// firefoxUserPrefs on that route, so no Firefox setting could stand in. openBrowser({ media }) now sets Firefox's
// own settings at launch, and page.emulateMedia there fails naming the fix unless it asks for what the page has.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  firefoxMediaPrefs,
  firefoxContextMedia,
  firefoxEmulateMedia,
  inMedia,
  FIREFOX_MEDIA_PREFS,
} from '../scripts/support/media.js';
import { launchBrowser } from '../scripts/lib/browser.mjs';

test("media maps to Firefox's settings, and anything else is refused with a fix", () => {
  assert.deepEqual(firefoxMediaPrefs({}), {});
  assert.deepEqual(firefoxMediaPrefs({ colorScheme: 'dark', reducedMotion: 'reduce' }), {
    'layout.css.prefers-color-scheme.content-override': 0,
    'ui.prefersReducedMotion': 1,
  });
  assert.deepEqual(firefoxMediaPrefs({ colorScheme: 'light', reducedMotion: 'no-preference' }), {
    'layout.css.prefers-color-scheme.content-override': 1,
    'ui.prefersReducedMotion': 0,
  });
  assert.throws(() => firefoxMediaPrefs({ colorScheme: 'sepia' }), /colorScheme sepia; pass one of dark, light/);
  assert.throws(() => firefoxMediaPrefs({ media: 'print' }), /media\.media is not supported/);
  assert.deepEqual(Object.keys(FIREFOX_MEDIA_PREFS), ['colorScheme', 'reducedMotion']);
});

test('on Firefox, page.emulateMedia accepts what the page opened with and refuses a change', async () => {
  const page = {};
  firefoxEmulateMedia(page, { reducedMotion: 'reduce' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.emulateMedia({ colorScheme: 'light' }); // Firefox's default
  await page.emulateMedia({ colorScheme: null });
  await assert.rejects(
    page.emulateMedia({ colorScheme: 'dark' }),
    /cannot change a Firefox page.*openBrowser\(\{ media/,
  );
  await assert.rejects(page.emulateMedia({ reducedMotion: 'no-preference' }), /KB-FF-MEDIA1/);
  await assert.rejects(page.emulateMedia({ media: 'print' }), /"media":"print"/);
});

test('inMedia emulates on the suite page elsewhere and opens a browser with the setting on Firefox', async () => {
  const calls = [],
    page = { emulateMedia: async (m) => calls.push(['emulate', m]) };
  const r = await inMedia({ page, hardware: { browserName: 'chromium' } }, { colorScheme: 'dark' }, null, async (p) => {
    assert.equal(p, page);
    return 'chromium';
  });
  assert.equal(r, 'chromium');
  assert.deepEqual(calls, [['emulate', { colorScheme: 'dark' }]]);
  const other = { page: {}, close: async () => calls.push(['close']) };
  const f = await inMedia(
    { page, hardware: { browserName: 'firefox' } },
    { colorScheme: 'dark' },
    async (media) => (calls.push(['open', media]), other),
    async (p) => (assert.equal(p, other.page), 'firefox'),
  );
  assert.equal(f, 'firefox');
  assert.deepEqual(calls.slice(1), [['open', { colorScheme: 'dark' }], ['close']]);
});

test('openBrowser passes the prefs on every route that reaches Firefox and installs the media handling', () => {
  const source = readFileSync(new URL('../scripts/browser.js', import.meta.url), 'utf8');
  // The default (chromium) branch, which MARGO_BROWSER=firefox-native takes, carries the prefs (KB-FF-PREFS1).
  const branch = source.slice(
    source.indexOf("if (browserName === 'chromium') {"),
    source.indexOf("} else if (browserName === 'firefox')"),
  );
  assert.match(branch, /firefoxUserPrefs: launchPrefs/);
  assert.match(source, /launchPrefs = firefoxRoute \? \{ \.\.\.firefoxMediaPrefs\(media\), \.\.\.firefoxUserPrefs \}/);
  assert.match(source, /if \(firefoxRoute\) firefoxEmulateMedia\(page, media\);/);
});

test('the views check shows its demos under reduced motion on every route', () => {
  // It called page.emulateMedia itself, which fails on the shipped Firefox route (KB-FF-MEDIA1).
  const source = readFileSync(new URL('../scripts/test-views-browser.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\.emulateMedia\(/);
  assert.match(source, /await inMedia\(\s*\{ page, hardware \},\s*\{ reducedMotion: 'reduce' \}/);
});

// KB-FF-MEDIA1: the shipped Firefox cannot change a page's media features once it runs, and a page opened outside
// openBrowser ignores emulateMedia without a word. A script that emulates them takes one of the routes that work there.
const CHROMIUM_ONLY = new Set([
  'examples/gameplay-sandbox/verify.mjs', // drives a Chrome DevTools session
  'scripts/whitepaper-pdf.mjs', // prints to PDF
  'scripts/browser.js', // openBrowser itself
  'scripts/support/media.js',
]);
test('every script that emulates media features has a route for the shipped Firefox', () => {
  const root = fileURLToPath(new URL('..', import.meta.url)),
    files = execFileSync('git', ['grep', '-l', '\.emulateMedia(', '--', '*.js', '*.mjs', ':!tests/*.test.js'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((file) => file && !CHROMIUM_ONLY.has(file));
  assert.ok(files.length >= 5, files.join());
  const route = /\binMedia\(|\bfirefoxMediaPrefs\(|\bmedia: (?:\{ reducedMotion|media\b)|browserName !== 'firefox'/;
  const without = files.filter((file) => !route.test(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')));
  assert.deepEqual(without, [], 'open these with openBrowser({ media }), inMedia or firefoxMediaPrefs');
});

// Regression (KB-FF-MEDIA2, 2026-11-30): browser.newContext({ reducedMotion: 'reduce' }) on the shipped Firefox gave a
// context with no motion preference and no error, so the still checks of three scripts ran with motion on.
test('on Firefox, a context asks for the media the browser was launched with or throws', async () => {
  const asked = [];
  const make = () => ({ newContext: async (options) => (asked.push(options), {}) });
  const plain = firefoxContextMedia(make());
  await plain.newContext({ viewport: null, reducedMotion: 'no-preference', colorScheme: 'light' });
  assert.deepEqual(asked.pop(), { viewport: null });
  await assert.rejects(
    plain.newContext({ reducedMotion: 'reduce' }),
    /"reducedMotion":"reduce".*launchBrowser\(\{ media.*KB-FF-MEDIA2/,
  );
  const still = firefoxContextMedia(make(), firefoxMediaPrefs({ reducedMotion: 'reduce' }));
  await still.newContext({ reducedMotion: 'reduce' });
  assert.deepEqual(asked.pop(), {});
  await assert.rejects(still.newContext({ colorScheme: 'dark' }), /colorScheme/);
});

test("launchBrowser gives Firefox the media as launch settings and refuses a context's other media", async () => {
  let settings;
  const firefox = {
    executablePath: () => process.execPath,
    launch: async (options) => ((settings = options), { newContext: async () => ({}), close: async () => {} }),
  };
  const browser = await launchBrowser({
    name: 'firefox',
    media: { reducedMotion: 'reduce' },
    executablePath: process.execPath,
    launchers: { firefox },
    makeHome: () => undefined,
  });
  assert.equal(settings.firefoxUserPrefs['ui.prefersReducedMotion'], 1);
  assert.equal('media' in settings, false);
  await browser.newContext({ reducedMotion: 'reduce' });
  await assert.rejects(browser.newContext({ reducedMotion: 'no-preference' }), /KB-FF-MEDIA2/);
  await browser.close();
});
