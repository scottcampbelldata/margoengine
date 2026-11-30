// KB-DEMO-STREAMCHECKS1: the earth and afterlight streaming checks ran in no gate, asked for no quality tier, and their
// load audit threw in Firefox's first blank page, which has no WebGPU.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { installDemoLoadAudit } from '../scripts/demo-load-audit.js';
import { ROOT } from '../scripts/gpu-package-tests.mjs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('the demo load audit runs in a document with no WebGPU interfaces', () => {
  const window = {};
  vm.runInNewContext(`(${installDemoLoadAudit})()`, { window });
  assert.equal(window.demoLoad.draws, 0);
});

test('the earth and afterlight streaming checks are root GPU suites', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  for (const [name, file] of [
    ['test:earth-streaming', 'scripts/test-earth-streaming.js'],
    ['test:afterlight-streaming', 'scripts/test-afterlight-streaming.js'],
  ]) {
    assert.equal(scripts[name], `node ${file}`);
    assert.ok(ROOT[name], `${name} is not in gpu-package-tests ROOT`);
    // A fresh page starts on the light tier, so the desktop modes must pin the full one to check full-tier streaming.
    assert.match(read(file), /\?quality=high/, `${file} does not pin the full tier for its desktop modes`);
  }
});
