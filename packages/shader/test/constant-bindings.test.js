// KB-FF-CONSTLET3: a shared constant vector was bound with `let`. Under a pipeline override, Firefox 161 fails a
// pipeline that reads such a `let` by component, and normalMap of a constant colour built exactly that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ComputePass, float, storage, vec3, uniform } from '../dist/index.js';
import { normalMap } from '../dist/utils.js';
import { wgslConstLetReads } from '../../../scripts/support/wgsl-guard.js';

const compute = (body) => new ComputePass(4, (i) => storage(4, 'f32').store(i, body(i))).code;
// The rule reads only modules with an override, as a material's modules have.
const flagged = (code) => wgslConstLetReads(`override mode: f32;\n${code}`);

test('a shared constant vector or matrix is a const, so no component of a let is a constant composite', () => {
  const code = compute(() => {
    const m = vec3(0.5, 1, 0.5).mul(2).sub(1),
      twice = m.mul(2);
    return m.x.add(m.y).add(twice.x).add(twice.z);
  });
  assert.deepEqual(flagged(code), [], code);
  assert.match(code, /const (\w+): vec3f = \(vec3f\(0\.5, 1\.0, 0\.5\) \* 2\.0\) - 1\.0;/);
  assert.match(code, /const \w+: vec3f = nd\d+ \* 2\.0;/, 'a value built from a const is one too');
});

test('a swizzle of a constant is a const too, as normalMap of a constant colour takes its xy (KB-FF-CONSTLET4)', () => {
  const code = compute((i) => {
    const m = vec3(0.5, 1, 0.5).mul(2).sub(1),
      xy = m.xy.mul(float(1));
    return xy.x.mul(i.toFloat()).add(xy.y).add(m.z);
  });
  assert.deepEqual(flagged(code), [], code);
  assert.match(code, /const nd\d+: vec2f = nd\d+\.xy \* 1\.0;/);
});

test('a shared value that reads anything at run time stays a let', () => {
  const code = compute((i) => {
    const m = vec3(i.toFloat(), 1, 0).mul(uniform(2)),
      scalar = float(2).mul(3);
    return m.x.add(m.y).add(scalar).add(scalar);
  });
  assert.doesNotMatch(code, /\bconst nd/, code);
  assert.match(code, /let nd\d+ = vec3f\(/);
});
