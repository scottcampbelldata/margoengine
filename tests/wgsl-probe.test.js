import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { joinedFragment, probe } from '../scripts/support/wgsl-probe.mjs';

// Regression (KB-WGSL-GATEFRAG1, 2026-11-29): check:wgsl failed on 13 errors that no GPU would ever see, and compiled
// neither weather's joined hail modules nor two of the three OIT resolve kinds.
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
// The names the probe lists, each with its argument sets (null for a constant).
const listed = (path) => {
  const text = probe(source(path), path),
    out = new Map();
  for (const [, name, rest] of text.matchAll(
    /\["(\w+)", (?:\(\) => \w+\]|\(\.\.\.a\) => \w+\(\.\.\.a\), (\[.*?\]\])\])/g,
  ))
    out.set(name, rest ? JSON.parse(rest.replaceAll('undefined', 'null')) : null);
  return out;
};

test('a module joined from fragments is compiled, not only its pieces', () => {
  const names = listed('packages/weather/src/hail.ts');
  for (const name of ['shaderTail', 'shader', 'sourceShader']) assert.equal(names.get(name), null, name);
});

test('the OIT resolve builders are called with the three kinds they have', () => {
  assert.deepEqual(listed('packages/oit/src/peel.ts').get('resolve'), [[0], [1], [2]]);
  assert.deepEqual(listed('packages/oit/src/exact.ts').get('resolve'), [
    [1, 0],
    [1, 1],
    [1, 2],
    [4, 0],
    [4, 1],
    [4, 2],
  ]);
});

test('a failed piece is excused only when a source that compiled holds all of it', () => {
  const head = '@vertex fn v()->@builtin(position) vec4f{',
    tail = '\n let a=1.0; return vec4f(a);}\n@fragment fn f(){}';
  assert.equal(joinedFragment(tail, [head + tail]), true);
  assert.equal(joinedFragment(tail, [head]), false, 'no clean source holds it');
  assert.equal(joinedFragment(tail, [tail]), false, 'a source is not a piece of itself');
  assert.equal(joinedFragment(`${tail} let`, [head + tail]), false, 'only part of it was compiled');
});

test('check-wgsl judges its failures by the shared probe', () => {
  const gate = source('scripts/check-wgsl.mjs');
  assert.match(gate, /import \{ ENTRY, joinedFragment, probe \} from '\.\/support\/wgsl-probe\.mjs'/);
  assert.match(gate, /if \(joinedFragment\(code, clean\)\) report\.fragments\+\+;\s+else report\.errors\.push/);
});
