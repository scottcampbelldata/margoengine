// Regression (KB-FF-NAVIMPORT3, 2026-11-29): about 120 browser checks open their start page and navigate before it
// has started; on Firefox a cut-off import of the page being left is a page error (sky KB-FF-NAVIMPORT1, vfx
// KB-FF-NAVIMPORT2 were fixed one check at a time). openBrowser's page.goto and page.reload now wait for the start
// page's scripts to settle, and a navigation around them that aborts a start-page script fails the suite's close. Its
// downloads are waited for too, up to FETCH_MS (storm-light's models on Firefox).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { settleStartPage, QUIET_MS, FETCH_MS } from '../scripts/support/start-settle.js';
import { navigateFirst } from '../scripts/support/navigate-first.mjs';
import { BLANK } from '../scripts/browser.js';

function fakePage() {
  const page = new EventEmitter(),
    frame = {},
    calls = [];
  page.mainFrame = () => frame;
  page.goto = async (url) => calls.push(['goto', url]);
  page.reload = async () => calls.push(['reload']);
  const request = (url, type = 'script') => ({
    url: () => url,
    resourceType: () => type,
    frame: () => frame,
    failure: () => null,
  });
  return { page, calls, request };
}

// A clock the test moves: sleep advances it.
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => void (t += ms), advance: (ms) => void (t += ms) };
}

test('page.goto waits for an in-flight start-page script, then for the quiet time', async () => {
  const { page, calls, request } = fakePage(),
    runtime = request('/webgl2-compat/dist/runtime.js');
  let t = 0,
    finishedAt = null;
  // The import finishes 1 s into the wait.
  const sleep = async (ms) => {
    t += ms;
    if (t >= 1000 && finishedAt === null) {
      finishedAt = t;
      page.emit('requestfinished', runtime);
    }
  };
  const start = settleStartPage(page, { now: () => t, sleep });
  await page.goto('/start.html'); // the harness's own first navigation passes at once
  start.opened();
  page.emit('request', runtime);
  await page.goto('/start.html?n=600');
  assert.deepEqual(calls, [
    ['goto', '/start.html'],
    ['goto', '/start.html?n=600'],
  ]);
  assert.ok(finishedAt >= 1000 && t >= finishedAt + QUIET_MS, `left at ${t} ms, the script finished at ${finishedAt}`);
  assert.deepEqual(start.violations, []);
});

test('the wait ends after the quiet time and names the scripts still loading when it runs out', async () => {
  const { page, calls, request } = fakePage(),
    c = clock(),
    start = settleStartPage(page, { now: c.now, sleep: c.sleep, settleMs: 5000 });
  await page.goto('/start.html');
  start.opened();
  page.emit('request', request('/stuck.js'));
  await assert.rejects(page.goto('/next.html'), /did not settle within 5 s; still loading: \/stuck\.js/);
  assert.deepEqual(calls, [['goto', '/start.html']]);
});

test('page.goto waits for an in-flight start-page download, so the page being left never sees it cut off', async () => {
  // storm-light on Firefox: leaving the start page aborted its model downloads, whose rejection the old page rethrew.
  for (const type of ['fetch', 'xhr']) {
    const { page, calls, request } = fakePage(),
      model = request('/examples/storm-light/storm-light.glb', type);
    let t = 0,
      finishedAt = null;
    const sleep = async (ms) => {
      t += ms;
      if (t >= 2000 && finishedAt === null) {
        finishedAt = t;
        page.emit('requestfinished', model);
      }
    };
    const start = settleStartPage(page, { now: () => t, sleep });
    await page.goto('/start.html');
    start.opened();
    page.emit('request', model);
    await page.goto('/start.html?tour=0');
    assert.equal(calls.length, 2);
    assert.ok(
      finishedAt >= 2000 && t >= finishedAt + QUIET_MS,
      `left at ${t} ms, the download finished at ${finishedAt}`,
    );
    assert.ok(t < FETCH_MS);
  }
});

test('a start page that never stops fetching is left at the fetch cap, without failing', async () => {
  const { page, calls, request } = fakePage(),
    c = clock(),
    start = settleStartPage(page, { now: c.now, sleep: c.sleep, settleMs: 60_000, fetchMs: 5000 });
  await page.goto('/start.html');
  start.opened();
  const poll = request('/poll', 'fetch');
  poll.failure = () => ({ errorText: 'NS_BINDING_ABORTED' });
  page.emit('request', poll);
  await page.reload();
  assert.deepEqual(calls, [['goto', '/start.html'], ['reload']]);
  assert.ok(c.now() >= 5000 && c.now() < 5000 + 2 * QUIET_MS, `waited ${c.now()} ms`);
  page.emit('requestfailed', poll); // the navigation cut it off
  assert.deepEqual(start.violations, []);
});

test('images and media do not hold the start page', async () => {
  const { page, calls, request } = fakePage(),
    c = clock(),
    start = settleStartPage(page, { now: c.now, sleep: c.sleep, settleMs: 5000 });
  await page.goto('/start.html');
  start.opened();
  page.emit('request', request('/tiles/0/0/0.png', 'image'));
  page.emit('request', request('/clip.mp4', 'media'));
  await page.reload();
  assert.deepEqual(calls, [['goto', '/start.html'], ['reload']]);
  assert.ok(c.now() >= QUIET_MS && c.now() < 2 * QUIET_MS, `waited ${c.now()} ms`);
});

// KB-FF-NAVQUIET1: a quiet quarter second is no proof a page has started (the orrery asks for its model 400 ms in,
// after the GPU setup), so a check that navigates before it waits opens on a page with no app.
const root = new URL('../', import.meta.url);
const runsScripts = (path) => {
  const file = new URL(`.${path}${path.endsWith('/') ? 'index.html' : ''}`, root);
  if (!file.pathname.endsWith('.html')) return false;
  return !existsSync(file) || /<script/.test(readFileSync(file, 'utf8'));
};

test('every check that navigates before it waits opens its browser on a page with no app', () => {
  const files = execFileSync('git', ['grep', '-lF', 'openBrowser(', '--', '*.js', '*.mjs', '*.cjs', '*.ts', '*.tsx'], {
    cwd: fileURLToPath(root),
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean)
    // openBrowser itself, and the suite that drives it against a stand-in browser.
    .filter((file) => file !== 'scripts/browser.js' && file !== 'tests/browser-startup.test.js');
  assert.ok(files.length > 500, `${files.length} files open a browser`);
  const problems = files.flatMap((file) =>
    navigateFirst(readFileSync(new URL(file, root), 'utf8'), file, runsScripts).map(
      (p) => `${file}:${p.line} opens ${p.openPath} and calls ${p.action} first; add openPath: BLANK`,
    ),
  );
  assert.deepEqual(problems, []);
  assert.equal(runsScripts(BLANK), false, 'the page the checks open on has no script to cut off');
});

test('the scan sees a navigation made directly, through a helper or by a caller, and allows a wait or a blank page', () => {
  const scan = (source) => navigateFirst(source, 'check.mjs', (path) => path !== '/blank.html').map((p) => p.action);
  const lines = (...source) => scan(source.join('\n'));
  const open = "const b = await openBrowser({ startPath: '/app.html' });";
  assert.deepEqual(lines(open, "b.page.on('pageerror', log);", 'await b.page.goto(url);'), ['goto']);
  assert.deepEqual(lines(open, 'await b.page.addInitScript(f);', 'await b.page.reload();'), ['reload']);
  assert.deepEqual(lines('await openBrowser();', 'await page.goto(url);'), ['goto'], 'the default start page');
  assert.deepEqual(lines('await openBrowser({ startPath });', 'await page.goto(url);'), ['goto'], 'a computed path');
  // A helper counts where it is called, not where it is declared.
  const load = 'const load = async () => { await b.page.goto(url); };';
  assert.deepEqual(lines(open, load, 'await load();'), ['goto']);
  assert.deepEqual(lines(open, load, 'await b.page.waitForFunction(ready);', 'await load();'), []);
  const start = "function start() { return openBrowser({ startPath: '/app.html' }); }";
  assert.deepEqual(lines(start, 'const b = await start();', 'b.page.goto(u);'), ['goto']);
  assert.deepEqual(lines(open, 'await b.page.waitForFunction(ready);', 'await b.page.goto(url);'), []);
  for (const openPath of ['BLANK', "'/blank.html'"]) {
    const call = `await openBrowser({ startPath: '/app.html', openPath: ${openPath} });`;
    assert.deepEqual(lines(call, 'await page.goto(url);'), [], openPath);
  }
});

test('a navigation around page.goto that aborts a start-page script is recorded for close', async () => {
  const { page, request } = fakePage(),
    start = settleStartPage(page);
  await page.goto('/start.html');
  start.opened();
  for (const errorText of ['NS_BINDING_ABORTED', 'net::ERR_ABORTED']) {
    const r = request(`/runtime-${errorText}.js`);
    r.failure = () => ({ errorText });
    page.emit('request', r);
    page.emit('requestfailed', r); // location.reload() in page.evaluate, say
  }
  assert.equal(start.violations.length, 2);
  assert.match(start.violations[0], /left its start page while it loaded \/runtime-NS_BINDING_ABORTED\.js/);
  // A script that failed for another reason (a 404 is a finished request; a refused connection) is not a navigation.
  const refused = request('/other.js');
  refused.failure = () => ({ errorText: 'net::ERR_CONNECTION_REFUSED' });
  page.emit('request', refused);
  page.emit('requestfailed', refused);
  assert.equal(start.violations.length, 2);
  // The dev server's own startup reload is forgiven.
  start.forgive();
  assert.deepEqual(start.violations, []);
});

test('openBrowser installs the wait before its start page and fails close on a violation', () => {
  const source = readFileSync(new URL('../scripts/browser.js', import.meta.url), 'utf8');
  const watch = source.indexOf('settleStartPage(page)'),
    open = source.indexOf('await page.goto(`${origin}${openPath}`)');
  assert.ok(watch > 0 && watch < open, 'the watcher is installed before the start page opens');
  assert.ok(source.indexOf('startPage.opened()') > open, 'and told the start page opened after it');
  assert.match(source, /if \(startPage\.violations\.length\) throw new Error/);
  assert.match(source, /handledReloads = reloads;\s+startPage\.forgive\(\);/);
});

test("a main-frame navigation around page.goto with start-page scripts in flight is recorded (Chromium's route)", async () => {
  const { page, request } = fakePage(),
    start = settleStartPage(page);
  await page.goto('/start.html');
  start.opened();
  page.emit('framenavigated', page.mainFrame()); // nothing in flight: a later reload of a settled page is fine
  assert.deepEqual(start.violations, []);
  page.emit('request', request('/runtime.js'));
  page.emit('framenavigated', {}); // a child frame navigating is not the page leaving
  assert.deepEqual(start.violations, []);
  page.emit('framenavigated', page.mainFrame());
  assert.equal(start.violations.length, 1);
  assert.match(start.violations[0], /while it loaded \/runtime\.js/);
});
