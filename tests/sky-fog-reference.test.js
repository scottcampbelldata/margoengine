// The sky fog reference's error bounds (tests/support/sky-fog-reference.js) hold for an f32 evaluation of the fog
// shader's expression and an f16 blend: the bound must contain what a conforming GPU can produce.
import assert from 'node:assert/strict';
import test from 'node:test';
import { blend16, fogGeometry, fogUniform, ulp16 } from './support/sky-fog-reference.js';

const f = Math.fround;
// A small seeded generator, so a failure repeats.
function random(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}
// A reversed-depth perspective (near 1, far 1000, 60 degree field, square) and its inverse in column-major f32, as the
// sky's frame uniform holds it, with the eye at (0, 1, 0) looking along -z and up by `pitch`.
function frameFor(pitch) {
  const t = Math.tan(Math.PI / 6),
    near = 1,
    far = 1000;
  // Inverse of view-projection, built directly: ndc (x, y, d) to world.
  const c = Math.cos(pitch),
    s = Math.sin(pitch);
  const m = new Float64Array(16);
  // World = eye + R * (view direction scaled): view = (x t, y t, -1) / w with w from depth.
  // For reversed depth d = near (far - z) / (z (far - near)) with z the view distance: 1 / z = d (far - near) / (near far) + 1 / far.
  // Homogeneous: p = (x t, y t, -1, d (far - near) / (near far) + 1 / far); world = R p.xyz / p.w + eye.
  const R = [
    [1, 0, 0],
    [0, c, s],
    [0, -s, c],
  ];
  const cols = [
    [t, 0, 0, 0],
    [0, t, 0, 0],
    [0, 0, 0, (far - near) / (near * far)],
    [0, 0, -1, 1 / far],
  ];
  for (let col = 0; col < 4; col++) {
    const v = cols[col],
      world = [0, 1, 2].map((r) => R[r][0] * v[0] + R[r][1] * v[1] + R[r][2] * v[2]);
    // Translation by the eye (0, 1, 0) scaled by w.
    world[1] += v[3];
    m.set([...world, v[3]], col * 4);
  }
  const frame = new Float32Array(64);
  frame.set(m, 0);
  frame.set([0, 1, 0], 16);
  frame[27] = 1;
  return frame;
}
// The fog shader's opacity evaluated with every operation rounded to f32 (one conforming order of evaluation).
function f32Opacity(frame, fog, uv, depth) {
  const nx = f(f(uv[0] * 2) - 1),
    ny = f(f(uv[1] * -2) + 1),
    ndc = [nx, ny, f(depth), 1];
  const p = [0, 1, 2, 3].map((row) => ndc.reduce((sum, x, col) => f(sum + f(frame[col * 4 + row] * x)), 0));
  const world = [0, 1, 2].map((i) => f(p[i] / p[3])),
    offset = world.map((x, i) => f(x - frame[16 + i]));
  const distance = f(Math.sqrt(offset.reduce((sum, x) => f(sum + f(x * x)), 0)));
  const fogDistance = Math.max(0, f(distance - fog.start));
  let optical = f(f(fogDistance * fog.density) * 1);
  if (optical > 0 && fog.scaleHeight > 0) {
    const startY = f(frame[17] + f(offset[1] * f(fog.start / distance)));
    const k = f(f(Math.abs(offset[1]) * f(fogDistance / distance)) / fog.scaleHeight);
    const mean = k >= 1e-3 ? f(f(1 - f(Math.exp(-k))) / k) : f(1 - f(0.5 * k));
    optical = f(optical * f(f(Math.exp(f(f(fog.base - Math.min(startY, world[1])) / fog.scaleHeight))) * mean));
  }
  const x = fog.exp ? optical : f(optical * optical);
  return f(1 - f(Math.exp(-x)));
}

test('the opacity bound contains an f32 evaluation of the fog expression', () => {
  const next = random(7);
  for (const [pitch, options] of [
    [0, { density: 0.008, start: 45 }],
    [Math.PI / 18, { density: 0.008, start: 45, falloff: 'exp', scaleHeight: 30 }],
    [Math.PI / 9, { density: 0.02, start: 10, scaleHeight: 80, base: 5 }],
  ]) {
    const frame = frameFor(pitch),
      fog = fogUniform(options, [5.802e-6, 1.3558e-5, 3.31e-5]);
    for (let i = 0; i < 400; i++) {
      const uv = [f(next()), f(next())],
        depth = f(0.001 + 0.02 * next()),
        geometry = fogGeometry(frame, fog, uv, depth);
      if (!geometry) continue;
      const gpu = f32Opacity(frame, fog, uv, depth);
      assert.ok(
        Math.abs(gpu - geometry.opacity.v) <= geometry.opacity.e,
        `${gpu} versus ${geometry.opacity.v} +- ${geometry.opacity.e}`,
      );
      // The bound stays useful: under a quarter of one f16 step at 0.5, so the f16 blend sets the tolerance.
      assert.ok(geometry.opacity.e < ulp16(0.5) / 4, `opacity bound ${geometry.opacity.e}`);
    }
  }
});

test('the blend bound contains f16 blending with correctly rounded and truncated steps', () => {
  const next = random(11),
    toward0 = (x) => {
      const r = Math.f16round(x);
      return Math.abs(r) > Math.abs(x) ? r - Math.sign(x) * ulp16(x) : r;
    };
  for (let i = 0; i < 2000; i++) {
    const c = next(),
      a = next(),
      b = Math.f16round(next()),
      bound = blend16({ v: c, e: 0 }, { v: a, e: 0 }, b);
    for (const round of [Math.f16round, toward0]) {
      const ch = round(c),
        ah = round(a),
        r = round(round(ch * ah) + round(b * round(1 - ah)));
      assert.ok(Math.abs(r - bound.v) <= bound.e, `${r} versus ${bound.v} +- ${bound.e}`);
    }
    // The f32 result rounded once to f16 is inside it too.
    assert.ok(Math.abs(Math.f16round(c * a + b * (1 - a)) - bound.v) <= bound.e);
  }
});

test('the height falloff guard is a different model', () => {
  const frame = frameFor(Math.PI / 18),
    fog = fogUniform({ density: 0.008, start: 45, falloff: 'exp', scaleHeight: 30 }, [0, 0, 0]),
    right = fogGeometry(frame, fog, [0.5, 0.5], 0.004),
    wrong = fogGeometry(frame, fog, [0.5, 0.5], 0.004, { mutate: 'meanless' });
  assert.ok(Math.abs(right.opacity.v - wrong.opacity.v) > 100 * (right.opacity.e + wrong.opacity.e));
});
