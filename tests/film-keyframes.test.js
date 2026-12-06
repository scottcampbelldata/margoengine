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

// The clock's data flow (scripts/film-flow.mjs): a helper, a re-export, a namespace import or a closure that hides the
// clock still reaches the transform write; a clock read for sound or fading, or a constant, reaches none.
import { clockFlowHits } from '../scripts/film-flow.mjs';

function flowFilm(files) {
  const base = mkdtempSync(join(tmpdir(), 'film-flow-'));
  mkdirSync(join(base, 'examples/f'), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(base, 'examples/f', name), text);
  return base;
}
const flow = (files, file) => {
  const base = flowFilm(files);
  try { return clockFlowHits(base, [`examples/f/${file}`]).get(`examples/f/${file}`) ?? []; }
  finally { rmSync(base, { recursive: true, force: true }); }
};
const lib = {
  'swing.js': 'export const swing = (k) => 0.4 * Math.sin(k);\nexport function place(node, v) { node.setPosition([0, v, 0]); }',
  're.js': "export { swing as wobble, place } from './swing.js';",
  'all.js': "export * from './re.js';",
};

test('a helper that hides the clock still reaches the transform write', () => {
  const files = { ...lib, 'a.js': "import { swing } from './swing.js';\nconst a = (k) => swing(k);\nexport function f(time, door) {\n  door.setRotation([0, a(time), 0]);\n}" };
  assert.deepEqual(flow(files, 'a.js'), [4]);
});

test('a re-export chain, export * and a namespace import are followed', () => {
  const via = (imp, use) => flow({ ...lib, 'b.js': `${imp}\nexport function f(time, node) {\n  ${use}\n}` }, 'b.js');
  assert.deepEqual(via("import { wobble } from './all.js';", 'node.rotation.y = wobble(time);'), [3]);
  assert.deepEqual(via("import * as h from './all.js';", 'node.setScale(h.wobble(time));'), [3]);
  assert.deepEqual(via("import { place } from './re.js';", 'place(node, time);'), [3], 'a sink reached only by the tainted argument is reported at the call');
});

test('a closure over a clock-derived value reaches the write', () => {
  assert.deepEqual(flow({ 'c.js': 'export function f(time, node) {\n  const k = time * 2;\n  const move = () => { node.position.x = k; };\n  move();\n}' }, 'c.js'), [3]);
  assert.deepEqual(flow({ 'c.js': 'export const make = (node) => (time) => {\n  node.quaternion[1] = Math.sin(time);\n};' }, 'c.js'), [2]);
});

test('a clock read for sound, fading or a constant placement is not flagged', () => {
  const quiet = 'export function f(time, audio, mat, node) {\n  audio.gain = Math.sin(time);\n  mat.opacity = 1 - time;\n  audio.setVolume(time);\n  node.setPosition([0, 1, 0]);\n}';
  assert.deepEqual(flow({ 'd.js': quiet }, 'd.js'), []);
  assert.deepEqual(flow({ ...lib, 'd.js': "import { place } from './swing.js';\nexport function f(node) { place(node, 3); }" }, 'd.js'), []);
});

test('a file that cannot be parsed fails closed, and so does the keyframe check', () => {
  const base = flowFilm({ 'bad.js': 'const = ;' });
  try {
    assert.throws(() => clockFlowHits(base, ['examples/f/bad.js']), /cannot be parsed/);
    writeFileSync(join(base, 'examples/f/a.shot.json'), '{}');
    mkdirSync(join(base, 'scripts')), mkdirSync(join(base, 'docs'));
    writeFileSync(join(base, 'scripts/film-keyframes-declared.json'), '{}');
    writeFileSync(join(base, 'docs/known-bugs.md'), '');
    assert.match(checkFilmKeyframes(base).problems.join('\n'), /data-flow pass failed closed: .*cannot be parsed/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
