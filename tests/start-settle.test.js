// Regression (KB-FF-NAVIMPORT3, 2026-11-29): about 120 browser checks open their start page and navigate before it
// has started; on Firefox a cut-off import of the page being left is a page error (sky KB-FF-NAVIMPORT1, vfx
// KB-FF-NAVIMPORT2 were fixed one check at a time). openBrowser's page.goto and page.reload now wait for the start
// page's scripts to settle, and a navigation around them that aborts a start-page script fails the suite's close. Its
// downloads are waited for too, up to FETCH_MS (storm-light's models on Firefox).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { settleStartPage, QUIET_MS, FETCH_MS } from '../scripts/support/start-settle.js';

function fakePage() {
  const page = new EventEmitter(),
    frame = {},
    calls = [];
  page.mainFrame = () => frame;
  page.goto = async (url) => calls.push(['goto', url]);
  page.reload = async () => calls.push(['reload']);
  const request = (url, type = 'script') => ({ url: () => url, resourceType: () => type, frame: () => frame, failure: () => null });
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
  assert.deepEqual(calls, [['goto', '/start.html'], ['goto', '/start.html?n=600']]);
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
    assert.ok(finishedAt >= 2000 && t >= finishedAt + QUIET_MS, `left at ${t} ms, the download finished at ${finishedAt}`);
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
// after the GPU setup), so a check that navigates at once opens on a page with no app.
test('the orrery and storm-light checks open every browser on a page with no app', () => {
  for (const name of ['orrery', 'storm-light']) {
    const source = readFileSync(new URL(`../scripts/${name}-browser-test.mjs`, import.meta.url), 'utf8');
    const calls = source.match(/openBrowser\(\{[^}]*\}\)/g);
    assert.equal(calls.length, 2, name);
    for (const call of calls) assert.match(call, /openPath: BLANK/, name);
    assert.ok(source.includes("const BLANK = '/tests/modern-game.html';"), name);
  }
  const blank = readFileSync(new URL('modern-game.html', import.meta.url), 'utf8');
  assert.doesNotMatch(blank, /<script/, 'the page the checks open on has no script to cut off');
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
