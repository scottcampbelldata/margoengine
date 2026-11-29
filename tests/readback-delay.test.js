// scripts/browser.js delayReadback, the stand-in for a GPU that runs behind the page (the `slow-readback` GPU suite):
// mapAsync resolves later, errors pass through. And the docs check waits for a pick's answer, not a fixed time: on a
// fanless Intel UHD (Mesa) a pick answered 0.56 to 1.26 s after the click and the quickstart failed (KB-GPUMAIN1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { delayReadback } from '../scripts/browser.js';

const root = resolve(import.meta.dirname, '..');

test('delayReadback makes mapAsync resolve later and changes nothing else', async () => {
  let fail = false;
  class FakeBuffer {
    mapAsync() {
      return fail ? Promise.reject(new Error('lost')) : Promise.resolve();
    }
  }
  globalThis.GPUBuffer = FakeBuffer;
  try {
    delayReadback(60);
    const buffer = new FakeBuffer(),
      start = performance.now();
    assert.equal(await buffer.mapAsync(1), undefined);
    assert.ok(performance.now() - start >= 55, 'the map resolves after the delay');
    fail = true;
    await assert.rejects(buffer.mapAsync(1), /lost/, 'a failed map still fails');
  } finally {
    delete globalThis.GPUBuffer;
  }
});

test('the docs check waits for the page to answer a click, and runs the picking guides with late readbacks', () => {
  const check = readFileSync(join(root, 'scripts/docs-browser-test.mjs'), 'utf8'),
    click = check.slice(check.indexOf('const click = async'), check.indexOf('const drag = async'));
  assert.match(click, /waitForFunction\(\(n\) => globalThis\.__statusWrites > n/, 'a click waits for the status write');
  assert.doesNotMatch(click, /wait\(500\)/, 'a fixed wait read a slow GPU’s page before the pick answered');
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  assert.match(scripts['test:docs:browser:slow-readback'], /--only=quickstart,interaction.*--readback-delay=900/);
});
