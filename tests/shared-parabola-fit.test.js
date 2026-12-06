import assert from 'node:assert/strict';
import test from 'node:test';
import { parabolaFit } from '../packages/shared/parabola-fit.js';

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
test('three or more points on a parabola give its coefficients [a, b, c] exactly', () => {
  const xs = [-2, -1, 0, 1, 3], ys = xs.map((x) => 1.5 - 2 * x + 0.25 * x * x);
  const [a, b, c] = parabolaFit(xs, ys);
  near(a, 1.5); near(b, -2); near(c, 0.25);
  const [a3, b3, c3] = parabolaFit([0, 1, 2], [0, 1, 4]);
  near(a3, 0); near(b3, 0); near(c3, 1);
});
test('noisy points give the least squares fit: the residuals are orthogonal to 1, x and x squared', () => {
  const xs = [0, 1, 2, 3, 4, 5], ys = [1.1, 0.4, 0.2, 0.9, 2.3, 4.6];
  const [a, b, c] = parabolaFit(xs, ys);
  const res = xs.map((x, i) => ys[i] - (a + b * x + c * x * x));
  for (const k of [0, 1, 2]) near(res.reduce((s, r, i) => s + r * xs[i] ** k, 0), 0, 1e-9);
});
test('under three points, or all at one x (singular), there is no parabola', () => {
  assert.equal(parabolaFit([0, 1], [0, 1]), undefined);
  assert.equal(parabolaFit([], []), undefined);
  assert.equal(parabolaFit([2, 2, 2, 2], [1, 2, 3, 4]), undefined);
  assert.equal(parabolaFit([0, 1, 1, 0], [1, 2, 3, 4]), undefined, 'two x values cannot fix three coefficients');
});
