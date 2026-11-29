// Scatter's normal map decodes green up the image (KB-SCATTER-NORMALGREEN1). glTF 2.0 section 3.9.3: "+X is right and
// +Y is up" with UV (0, 0) at the upper left, so green points along decreasing v. scatterPerturb (src/maps.ts) used to
// put green along increasing v, so every scatter normal map leant its green the wrong way: a texel saying "tilted up"
// shaded as tilted down. The shipped WGSL runs on the CPU through tests/support/wgsl-eval.js and is checked against a
// board with a known up, and against the glTF frame every other package decodes with (shared/tangent-frame.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { wgslFunction, wgslModule } from '../../../tests/support/wgsl-eval.js';
import { cotangentFrameShader } from '../../shared/tangent-frame.js';

const { mapsShader } = await import('../src/maps.ts');
const scatter = wgslModule(wgslFunction(mapsShader(2), 'scatterPerturb')),
  shared = wgslModule(cotangentFrameShader);
const perturb = (...args) => scatter.call('scatterPerturb', ...args);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const SQ = Math.SQRT1_2;

// A 2 m board facing +z, its top edge at y = 2: texture u runs with +x, v runs down the board (v = (2 - y) / 2).
// One pixel is 1 cm; screen x runs with +x and screen y runs down (WebGPU) or up (WebGL2 window coordinates).
for (const [screen, down] of [
  ['y-down screen (WebGPU)', 1],
  ['y-up screen (WebGL2)', -1],
]) {
  test(`a texel whose green says up tilts the shading normal up the board, ${screen}`, () => {
    const n = [0, 0, 1],
      dp1 = [0.01, 0, 0],
      dp2 = [0, -0.01 * down, 0],
      duv1 = [0.005, 0],
      duv2 = [0, 0.005 * down];
    const up = perturb(n, dp1, dp2, duv1, duv2, [0, SQ, SQ]),
      right = perturb(n, dp1, dp2, duv1, duv2, [SQ, 0, SQ]);
    assert.ok(up[1] > 0.7, `green +Y leans the normal toward world up (+y): ${up.map((c) => c.toFixed(3))}`);
    assert.ok(Math.abs(up[0]) < 1e-9, `green has no part along u: ${up[0]}`);
    assert.ok(right[0] > 0.7, `red +X leans the normal toward +u (+x): ${right.map((c) => c.toFixed(3))}`);
    // The back of a double-sided board flips n; its image is the same, so green still says up.
    const back = perturb([0, 0, -1], [-0.01, 0, 0], dp2, [-0.005, 0], duv2, [0, SQ, SQ]);
    assert.ok(back[1] > 0.7, `the back face's green leans up too: ${back.map((c) => c.toFixed(3))}`);
  });
}

test('scatterPerturb decodes the same normal as the glTF cotangent frame for any surface and view', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  const unit = (v) => v.map((c) => c / Math.hypot(...v));
  for (let k = 0; k < 200; k++) {
    const n = unit([rand(), rand(), rand()]),
      along = (v) => v.map((c, i) => (c - n[i] * dot(v, n)) * 0.01),
      dp1 = along([rand(), rand(), rand()]),
      dp2 = along([rand(), rand(), rand()]),
      duv1 = [rand() * 0.01, rand() * 0.01],
      duv2 = [rand() * 0.01, rand() * 0.01],
      t = unit([rand(), rand(), Math.abs(rand()) + 0.2]);
    const { columns: frame } = shared.call('margoCotangentFrame', n, dp1, dp2, duv1, duv2),
      want = unit([0, 1, 2].map((i) => frame[0][i] * t[0] + frame[1][i] * t[1] + frame[2][i] * t[2])),
      got = perturb(n, dp1, dp2, duv1, duv2, t);
    assert.ok(dot(want, got) > 1 - 1e-9, `case ${k}: scatter ${got} vs glTF frame ${want}`);
  }
});
