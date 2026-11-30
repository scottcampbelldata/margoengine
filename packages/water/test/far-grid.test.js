// The far grid of a horizon sea (far-grid.ts; round 11 of the Edmund Fitzgerald storm shots). Before it, an open sea's
// rows widened past the regular grid's central square, so from about a kilometre out a storm sea's long waves (the
// GLERL hindcast's 7.1 m, 10.6 s sea at her loss: 175 m long) were sampled under four times a wavelength and Water's
// swellFilter faded them out of the mesh: the far sea drew flat, and no crest past it could stand against the sky. The
// far grid's rings keep that wave at full height out to twice the horizon of a 5 m eye, over the view's wedge only, and
// the sea bends away with the earth's curve so the horizon dips as a real one does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Water, farGridSettings, farReach, farRing, farRings, farWedge, horizonDistance } from '../dist/index.js';

// Water's swellFilter (swell-wgsl.ts): the share of a wave of wavenumber k a mesh of sample width w carries.
const swellFilter = (k, w) => {
  const t = Math.min(1, Math.max(0, ((2 * Math.PI) / (k * 1.114) / Math.max(1e-4, w) - 2) * 0.5));
  return t * t * (3 - 2 * t);
};
const g = 9.81,
  period = 10.6,
  // deep-water length of the hindcast sea's peak wave (200 m deep water is deep for it)
  k = (2 * Math.PI) ** 2 / (g * period * period);

// A WebGPU-clip view-projection of an eye at `eye` looking at `target` (vertical fov degrees, aspect), column-major.
function viewProj(eye, target, fov, aspect, near = 0.3, far = 30000) {
  const f = target.map((v, i) => v - eye[i]),
    fl = Math.hypot(...f);
  for (let i = 0; i < 3; i++) f[i] /= fl;
  // right = forward x world up
  const right = [-f[2], 0, f[0]],
    rl = Math.hypot(...right);
  for (let i = 0; i < 3; i++) right[i] /= rl;
  const up = [right[1] * f[2] - right[2] * f[1], right[2] * f[0] - right[0] * f[2], right[0] * f[1] - right[1] * f[0]],
    ty = Math.tan(((fov / 2) * Math.PI) / 180),
    tx = ty * aspect,
    // reverse-z: depth 1 at near, 0 at far
    a = near / (far - near),
    b = (far * near) / (far - near),
    rows = [right.map((v) => v / tx), up.map((v) => v / ty), f.map((v) => -v * a), f],
    dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2],
    t = [-dot(rows[0], eye), -dot(rows[1], eye), -dot(rows[2], eye) + b, -dot(f, eye)],
    m = new Float64Array(16);
  for (let row = 0; row < 4; row++) {
    for (let c = 0; c < 3; c++) m[c * 4 + row] = rows[row][c];
    m[12 + row] = t[row];
  }
  return m;
}

test('the wedge holds every corner of the view, snapped to whole columns; a view straight down gets the circle', () => {
  const eye = [123, 5, -152],
    target = [1750, 3, -2797],
    m = viewProj(eye, target, 22.62, 16 / 9),
    w = farWedge(m, 0.01, 384);
  assert.ok(w.width > 0.6 && w.width < 1.2, `${w.width}`);
  assert.ok(Math.abs(w.middle / w.step - Math.round(w.middle / w.step)) < 1e-9);
  const look = Math.atan2(target[2] - eye[2], target[0] - eye[0]);
  // the view's horizontal half extent at 16:9 and 22.62 degrees vertical is about 19.5 degrees each side
  const half = Math.atan(Math.tan((11.31 * Math.PI) / 180) * (16 / 9));
  for (const s of [-1, 1]) {
    let d = look + s * half - w.middle;
    d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
    assert.ok(Math.abs(d) < w.width / 2, `corner ${s} at ${d} outside ${w.width / 2}`);
  }
  const down = farWedge(viewProj([0, 100, 0], [0.001, 0, 0], 40, 1), 0.01, 384);
  assert.equal(down.width, 2 * Math.PI);
});

test("the far grid carries the storm sea's peak wave at full height out to twice the horizon; the old rows dropped it", () => {
  const segments = 512,
    size = 1400,
    water = new Water({ size: [size, size], segments, horizon: true }),
    positions = water.positions,
    cell = size / segments,
    // the old rows along the middle row: sample width at about 3 km out (positions hold x, z, width)
    mid = (segments / 2) * (segments + 1);
  let oldAt3km = 0;
  for (let x = 0; x <= segments; x++) {
    const o = (mid + x) * 3;
    if (positions[o] >= 3000) {
      oldAt3km = positions[o + 2];
      break;
    }
  }
  assert.ok(swellFilter(k, oldAt3km) === 0, `the old rows were ${oldAt3km} m apart at 3 km`);
  // Twice the 8.6 km horizon of a 5 m eye, from the regular square's edge, with the default 512 x 1024 grid.
  const far = farGridSettings(true, (w) => assert.fail(w)),
    inner = 192 * cell - cell,
    outer = farReach(5, inner, far.radius, 30000),
    rings = farRings(inner, outer, cell, far.rings),
    wedge = farWedge(viewProj([0, 5, 0], [3000, 3, 0], 22.62, 16 / 9), (4 * Math.PI) / far.columns, far.columns);
  assert.ok(Math.abs(horizonDistance(5, far.radius) - 8580) < 30);
  assert.ok(outer > 17000 && outer < 17300, `${outer}`);
  const last = farRing(rings, far.rings);
  assert.ok(Math.abs(last.radius - outer) < 1e-6 * outer);
  assert.ok(Math.abs(farRing(rings, 0).spacing - cell) < 0.05 * cell, 'the first ring is one regular cell out');
  let weakest = 1;
  for (let s = 0; s <= far.rings; s += 0.25) {
    const { radius, spacing } = farRing(rings, s),
      width = Math.max(spacing, (radius * wedge.width) / far.columns);
    weakest = Math.min(weakest, swellFilter(k, width));
  }
  assert.equal(weakest, 1, 'the peak wave keeps its full height on every ring');
});

test('a far plane short of the horizon keeps the rows; bad far options are refused', () => {
  assert.equal(farReach(5, 500, 6.371e6 / 0.87, 10000), null);
  assert.ok(farReach(5, 500, Infinity, 30000) === 20000);
  for (const bad of [{ columns: 8 }, { rings: 5000 }, { refraction: 1 }, { earthRadius: -1 }])
    assert.throws(() => new Water({ horizon: true, far: bad }), /far grid/);
  assert.equal(new Water({ horizon: true, far: false }).positions.length, (129 * 129 + 4) * 3);
  assert.equal(new Water({ horizon: true }).positions.length, (129 * 129 + 4 + 513 * 1025) * 3);
});
