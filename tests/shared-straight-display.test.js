import assert from 'node:assert/strict';
import test from 'node:test';
import { displayFor, markPremultiplied, premultipliedCanvas, straightDisplay } from '../packages/shared/straight-display.js';

test('a canvas is premultiplied only after it is marked, and marking returns the previous mark', () => {
  const engine = { canvas: {} };
  assert.equal(premultipliedCanvas(engine), false);
  assert.equal(markPremultiplied(engine, true), false);
  assert.equal(premultipliedCanvas(engine), true);
  assert.equal(markPremultiplied(engine, false), true);
  assert.equal(premultipliedCanvas(engine), false);
  assert.equal(markPremultiplied({}, true), false, 'no canvas marks nothing');
  assert.equal(premultipliedCanvas(undefined), false);
  assert.equal(premultipliedCanvas({}), false);
});

test('the mark is shared through the symbol registry, so another copy of the module sees it', () => {
  const canvas = { [Symbol.for('margoengine.premultiplied-canvas')]: true };
  assert.equal(premultipliedCanvas({ canvas }), true);
});

test('each vec4f(toDisplay(c), a) output becomes toDisplayStraight(c, a), and the helper is appended', () => {
  const code = 'fn fs()->vec4f { let c=vec3f(1.0);let a=0.5; return vec4f(toDisplay(mix(c,vec3f(0.0),(a))),a); }';
  const out = straightDisplay(code);
  assert.match(out, /return vec4f\(toDisplayStraight\(mix\(c,vec3f\(0\.0\),\(a\)\),a\),a\);/);
  assert.match(out, /fn toDisplayStraight\(c:vec3f,a:f32\)->vec3f \{if\(a>0\.0&&a<1\.0\)\{return toDisplay\(c\/a\)\*a;\}return toDisplay\(c\);\}/);
  assert.equal(out.match(/toDisplayStraight\(/g).length, 2, 'the one call and the helper definition');
});

test('two outputs are both rewritten; code that calls the helper itself is accepted; code with neither is refused', () => {
  const two = straightDisplay('a=vec4f(toDisplay(x),w);b=vec4f(toDisplay(y.rgb),alpha.a);');
  assert.match(two, /vec4f\(toDisplayStraight\(x,w\),w\)/);
  assert.match(two, /vec4f\(toDisplayStraight\(y\.rgb,alpha\.a\),alpha\.a\)/);
  assert.doesNotThrow(() => straightDisplay('return vec4f(toDisplayStraight(c,a),a);'));
  assert.throws(() => straightDisplay('return vec4f(c,a);'), { name: 'RangeError', message: /no vec4f\(toDisplay\(colour\),alpha\) output/ });
});

test('displayFor rewrites only for a premultiplied canvas and only code that has a toDisplay function', () => {
  const code = 'fn toDisplay(c:vec3f)->vec3f {return c;} fn f()->vec4f {return vec4f(toDisplay(c),a);}';
  assert.equal(displayFor({ canvas: {} }, code), code);
  const pm = { canvas: {} };
  markPremultiplied(pm, true);
  assert.match(displayFor(pm, code), /toDisplayStraight/);
  assert.equal(displayFor(pm, 'fn other(){}'), 'fn other(){}');
});
