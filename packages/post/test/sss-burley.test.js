// SSS's Burley falloff: the K0 the shader ships (read out of the built module and run as JavaScript) follows its
// integral form, and the per-colour kernel it builds, (K0(x/d) + K0(x/3d)) / d, is the 1-D marginal of Burley's
// normalized diffusion: over the whole line it integrates to 4 pi, the same for every width, so normalising the taps
// keeps the light.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SSS } from '@margoengine/post/sss';

const text = readFileSync(new URL('../dist/sss.js', import.meta.url), 'utf8'),
  start = text.indexOf('fn k0('),
  wgsl = text.slice(start, text.indexOf('\n}\n', start) + 2);
// WGSL to JavaScript: the function header and the built-ins the body uses.
const k0 = new Function(
  'log',
  'exp',
  'sqrt',
  `return function(x){${wgsl.slice(wgsl.indexOf('{') + 1, wgsl.lastIndexOf('}'))}};`,
)(Math.log, Math.exp, Math.sqrt);

test("the shader's K0 follows its integral form", () => {
  assert.ok(start > 0, 'the built SSS module holds the K0 function');
  for (const x of [0.02, 0.3, 1, 2, 2.5, 6]) {
    let sum = 0;
    for (let k = 0; k < 40000; k++) sum += Math.exp(-x * Math.cosh((k + 0.5) * 5e-4)) * 5e-4;
    assert.ok(Math.abs(k0(x) - sum) < 2e-6 * Math.max(1, sum), `x ${x}: ${k0(x)} against ${sum}`);
  }
});

test("the Burley kernel is the profile's marginal and keeps the light", () => {
  for (const d of [0.001, 0.004, 0.01]) {
    // int over the line of (K0(x/d) + K0(x/3d)) / d = (pi d + 3 pi d) / d = 4 pi, on a log grid about the singularity.
    let sum = 0;
    const near = d * 1e-8,
      far = d * 60,
      n = 20000,
      step = Math.log(far / near) / n;
    for (let k = 0; k < n; k++) {
      const x = near * Math.exp((k + 0.5) * step);
      sum += ((k0(x / d) + k0(x / (3 * d))) / d) * x * step;
    }
    assert.ok(Math.abs((2 * sum) / (4 * Math.PI) - 1) < 1e-3, `d ${d}: ${(2 * sum) / (4 * Math.PI)}`);
  }
});

test("SSS takes falloff 'gaussian' or 'burley' only", () => {
  new SSS({ falloff: 'burley' }).dispose();
  new SSS({ falloff: 'gaussian' }).dispose();
  assert.throws(() => new SSS({ falloff: 'dipole' }), TypeError);
});
