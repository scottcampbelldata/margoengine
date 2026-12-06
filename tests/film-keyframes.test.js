// G-b, the no-keyframes gate over films (scripts/check-film-keyframes.mjs): a film module that moves a part by film
// time or its camera by keyframes fails unless it is declared with a gap row; a stale or gapless declaration fails;
// nothing scanned is not a pass. The asset side is tests/asset-rule-gate.test.js and packages/gltf/test/asset-rule.test.js.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkFilmKeyframes, filmFiles, scanSource } from '../scripts/check-film-keyframes.mjs';

test('the scan finds a part moved by a clock and a keyframed camera, and ignores comments, strings and state-driven writes', () => {
  assert.deepEqual(scanSource('door.setRotation([0, mix(0, 1, ramp(time, 3, 4)), 0]);').motion, [1]);
  assert.deepEqual(scanSource('hook.position.y = 2 + Math.sin(t * 0.5);\nvessel.rotation.set(0, h, Math.sin(seconds));').motion, [1, 2]);
  assert.deepEqual(scanSource('return shotAt(shots, time);').camera, [1]);
  assert.deepEqual(scanSource('export function shotAt(shots, time) {').camera, []);
  assert.deepEqual(scanSource('// door.setRotation(time)\n/* a.position = t\n */\nconst s = "node.setScale(t)";').motion, []);
  assert.deepEqual(scanSource('wheel.setRotation([0, 0, state.wheelAngle]);').motion, [], 'a write from the solver state has no clock');
});

function film(files, declared, bugs = '### Open: x (KB-KEYFRAME-TEST1, test)\n') {
  const base = mkdtempSync(join(tmpdir(), 'film-keys-'));
  mkdirSync(join(base, 'scripts')), mkdirSync(join(base, 'docs')), mkdirSync(join(base, 'examples/f'), { recursive: true });
  writeFileSync(join(base, 'examples/f/a.shot.json'), '{}');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(base, 'examples/f', name), text);
  writeFileSync(join(base, 'scripts/film-keyframes-declared.json'), JSON.stringify(declared));
  writeFileSync(join(base, 'docs/known-bugs.md'), bugs);
  return base;
}
const declare = (cls) => ({ 'examples/f/a.js': { [cls]: { gap: 'KB-KEYFRAME-TEST1', reason: 'moves to a joint' } } });

test('a keyframed film is refused, a declared one passes, an undeclared, stale or gapless declaration fails', () => {
  const keyed = 'node.setPosition([0, Math.sin(t), 0]);';
  let base = film({ 'a.js': keyed }, {});
  try {
    assert.match(checkFilmKeyframes(base).problems.join('\n'), /examples\/f\/a\.js:1 moves a part by film time/);
  } finally { rmSync(base, { recursive: true, force: true }); }
  base = film({ 'a.js': keyed }, declare('motion'));
  try {
    assert.deepEqual(checkFilmKeyframes(base).problems, []);
  } finally { rmSync(base, { recursive: true, force: true }); }
  base = film({ 'a.js': keyed }, declare('camera'));
  try {
    const p = checkFilmKeyframes(base).problems.join('\n');
    assert.match(p, /moves a part by film time/);
    assert.match(p, /camera matches nothing; remove it/);
  } finally { rmSync(base, { recursive: true, force: true }); }
  base = film({ 'a.js': 'const x = 1;' }, declare('motion'));
  try {
    assert.match(checkFilmKeyframes(base).problems.join('\n'), /motion matches nothing; remove it/);
  } finally { rmSync(base, { recursive: true, force: true }); }
  base = film({ 'a.js': keyed }, { 'examples/f/a.js': { motion: { reason: 'later' } } });
  try {
    assert.match(checkFilmKeyframes(base).problems.join('\n'), /needs a gap row \(KB-\.\.\.\) and a reason/);
  } finally { rmSync(base, { recursive: true, force: true }); }
  base = film({ 'a.js': keyed }, declare('motion'), '### Open: y (KB-OTHER1, test)\n');
  try {
    assert.match(checkFilmKeyframes(base).problems.join('\n'), /KB-KEYFRAME-TEST1, which is no entry of docs\/known-bugs\.md/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('zero film files scanned is not a pass, and a missing declaration list fails', () => {
  const base = mkdtempSync(join(tmpdir(), 'film-keys-'));
  try {
    assert.deepEqual(filmFiles(base), []);
    const p = checkFilmKeyframes(base).problems.join('\n');
    assert.match(p, /no film file was scanned/);
    assert.match(p, /film-keyframes-declared\.json is missing/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('every film in the repository is clean or declared with a gap row', () => {
  const r = checkFilmKeyframes();
  assert.ok(r.scanned > 20, `only ${r.scanned} film files scanned`);
  assert.deepEqual(r.problems, []);
});
