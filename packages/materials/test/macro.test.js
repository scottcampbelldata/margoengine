// macroVariation(): its option checks, the plugin it makes (feature name plugin:macroVariation, uniforms and WGSL), and follow(),
// which writes the inverse of a node's world matrix so the noise rides with the node. macro-browser.mjs is not needed:
// the WGSL composes through materialPlugin, whose pixels plugins-browser.mjs checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { macroVariation } from '../dist/macro.js';

test('macroVariation makes a plugin named macroVariation with documented defaults and refuses bad options', () => {
  const m = macroVariation();
  assert.equal(m.name, 'plugin:macroVariation');
  assert.equal(m.pluginName, 'macroVariation');
  assert.equal(m.uniforms.size, 40);
  assert.ok(Math.abs(m.uniforms.colour - 0.15) < 1e-7);
  assert.ok(Math.abs(m.uniforms.roughness - 0.1) < 1e-7);
  assert.deepEqual(Array.from(m.uniforms.rx), [1, 0, 0, 0], 'world space until follow()');
  assert.match(m.code.surface, /s\.base = vec4f\(s\.base\.rgb \* max\(1\.0 \+ macroVariation\.colour/);
  assert.match(m.code.declarations, /fn macroVariation_hash\(c: vec3i\)/);
  assert.throws(() => macroVariation({ size: 0 }), RangeError);
  assert.throws(() => macroVariation({ colour: 2 }), RangeError);
  assert.throws(() => macroVariation({ scale: 3 }), TypeError);
});

test('follow() writes the inverse of the world matrix: a world point maps back to its object-space point', () => {
  const m = macroVariation({ size: 10 });
  const c = Math.cos(0.3),
    s = Math.sin(0.3);
  // column major: a roll of 0.3 rad about z, scale 2, then a move to (100, -5, 30)
  const world = [2 * c, 2 * s, 0, 0, -2 * s, 2 * c, 0, 0, 0, 0, 2, 0, 100, -5, 30, 1];
  m.follow(world);
  const p = [3, 4, -7],
    w = [0, 1, 2].map((r) => world[r] * p[0] + world[4 + r] * p[1] + world[8 + r] * p[2] + world[12 + r]);
  const back = ['rx', 'ry', 'rz'].map((k) => {
    const row = m.uniforms[k];
    return row[0] * w[0] + row[1] * w[1] + row[2] * w[2] + row[3];
  });
  back.forEach((v, i) => assert.ok(Math.abs(v - p[i]) < 1e-4, `axis ${i}: ${v} against ${p[i]}`));
  assert.throws(() => m.follow([1, 2, 3]), TypeError);
  assert.throws(() => m.follow(new Array(16).fill(0)), RangeError);
});
