// A flame stands on the ground under its footprint, not on one plane through its centre (KB-VFX-FLAMELOOK1): in a replay
// of the timber-valley fire a 68 by 44 m stretch of 34 m flames sat on a plane the ground rose 9.3 m over and fell 8.8 m
// under, so the flames were buried in the rise and floated over the hollow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Flame, FLAME_RELIEF, flameReliefAt } from '../dist/flame.js';
import { FireFront } from '../dist/fire-front.js';
import { engine } from '../../../tests/support/review56-engine.js';
import { stubDevice } from '../../../tests/support/scene-owner-decoy.js';
import { optionalGPU as harness } from '../../../tests/support/optional-gpu.js';
import { Clustered } from '../../clustered/dist/index.js';

const optionalGPU = () => {
  const h = harness();
  h.engine.stats = { drawCalls: 0 };
  h.engine.lighting = {
    direction: new Float32Array([0, 3, 4, 2]),
    radiance: new Float32Array([1, 0.5, 0.25, 0.2]),
    ambient: new Float32Array([1, 2, 3]),
  };
  return h;
};
const N = FLAME_RELIEF;
// Where the relief vec4 and its grid sit in the uniforms: after the extra, ground, glow and outer vec4s.
const SPAN = 48 + 16 * 4 + 16,
  GRID = SPAN + 4;

test('flameReliefAt: bilinear between the grid points, the corners on the footprint corners, clamped outside', () => {
  const relief = Float32Array.from({ length: N * N }, (_, k) => (k % N) + 10 * Math.floor(k / N));
  assert.equal(flameReliefAt(relief, -1, -1), 0, 'first point on the -x, -z corner');
  assert.equal(flameReliefAt(relief, 1, -1), N - 1, 'a row runs along x');
  assert.equal(flameReliefAt(relief, -1, 1), 10 * (N - 1), 'rows run along z');
  assert.ok(
    Math.abs(flameReliefAt(relief, 0, 0) - (0.5 * (N - 1) + 5 * (N - 1))) < 1e-5,
    'a plane through the grid is exact between points',
  );
  assert.equal(flameReliefAt(relief, 3, -3), N - 1, 'clamped outside the footprint');
  assert.equal(flameReliefAt(undefined, 0.3, 0.2), 0, 'no relief: the plane');
});

test('Flame relief: its range, the footprint it spans and its heights reach the shader; the lights stand on it; a bad grid is refused', async (t) => {
  const h = optionalGPU(),
    relief = Float32Array.from({ length: N * N }, (_, k) => 4 * Math.sin(k)),
    flame = Flame.attach(h.engine, { position: [0, 0, 0], length: 10, footprint: [40, 6], relief }),
    flat = Flame.attach(h.engine, { position: [0, 0, 0], length: 10, footprint: [40, 6] });
  h.frame();
  const v = flame.values;
  assert.equal(v[SPAN], Math.fround(Math.min(...relief)), 'the lowest ground');
  assert.equal(v[SPAN + 1], Math.fround(Math.max(...relief)), 'the highest ground');
  assert.deepEqual([v[SPAN + 2], v[SPAN + 3]], [20, 3], 'the grid spans the footprint');
  for (let k = 0; k < N * N; k++) assert.equal(v[GRID + k], Math.fround(relief[k]));
  assert.deepEqual([...flat.values.slice(SPAN, SPAN + 2)], [0, 0], 'no relief: no range');
  assert.ok(
    flat.values.slice(GRID, GRID + N * N).every((g) => g === 0),
    'and a flat grid',
  );
  for (const bad of [new Float32Array(N * N - 1), Float32Array.from({ length: N * N }, (_, k) => (k === 5 ? NaN : 0))])
    assert.throws(() => Flame.attach(h.engine, { position: [0, 0, 0], length: 10, relief: bad }), RangeError);

  const e = await engine(t);
  stubDevice(e.gpu);
  const lit = Flame.attach(e, {
    position: [10, 2, -4],
    length: 4,
    footprint: [12, 3],
    relief: Float32Array.from({ length: N * N }, (_, k) => 0.5 * ((k % N) - (N - 1) / 2)),
    lights: Clustered.attach(e),
  });
  e.render({ delta: 1 / 30 });
  for (const l of lit.lights.filter((p) => p.intensity > 0)) {
    // The ground rises 0.5 m a grid step along x, 3.5 m over the 12 m footprint: 3.5 / 12 m a metre.
    const want = 2 + 0.35 * 4 + (3.5 / 12) * (l.position[0] - 10);
    assert.ok(
      Math.abs(l.position[1] - want) < 1e-6,
      `a light point stands on the ground: ${l.position[1]} against ${want}`,
    );
  }
});

test('FireFront: a stretch over a rise and a hollow stands on the ground under its footprint, not on the plane through its centre', async () => {
  const h = optionalGPU(),
    // A slope with a swell across it: no plane fits a long stretch.
    ground = (x, z) => 0.1 * x + 6 * Math.sin(x / 25) * Math.cos(z / 30),
    front = FireFront.attach(h.engine, {
      size: [600, 200],
      origin: [-300, -100],
      cell: 5,
      fuel: 'FM4',
      moisture: 0.05,
      wind: [0, 8],
      spotting: 0,
      segment: 120,
      columns: 0,
      flames: 3,
      buildingFlames: 0,
      flameEmbers: false,
      ground,
      ignitions: [{ at: [0, -80], radius: 60 }],
    });
  await front.ready;
  for (let i = 0; i < 30; i++) front.advanceTime(2);
  h.frame();
  let checked = 0;
  for (const flame of front.flameVolumes) {
    const o = flame.options;
    if (!(o.length > 0)) continue;
    assert.equal(o.relief?.length, N * N, 'each front volume carries a relief grid');
    const c = Math.cos(o.yaw),
      s = Math.sin(o.yaw),
      [hx, hz] = [o.footprint[0] / 2, o.footprint[1] / 2];
    let planeOff = 0,
      reliefOff = 0;
    for (let j = 0; j <= 20; j++)
      for (let i = 0; i <= 20; i++) {
        const u = i / 10 - 1,
          w = j / 10 - 1,
          dx = c * u * hx + s * w * hz,
          dz = -s * u * hx + c * w * hz,
          plane = o.position[1] + o.slope[0] * dx + o.slope[1] * dz,
          g = ground(o.position[0] + dx, o.position[2] + dz);
        planeOff = Math.max(planeOff, Math.abs(g - plane));
        reliefOff = Math.max(reliefOff, Math.abs(g - plane - flameReliefAt(o.relief, u, w)));
        if (i % 20 === 0 && j % 20 === 0)
          assert.ok(Math.abs(g - plane - flameReliefAt(o.relief, u, w)) < 1e-3, 'exact on the corner points');
      }
    assert.ok(planeOff > 1, `the plane alone misses the ground by ${planeOff} m`);
    assert.ok(reliefOff < 0.15 * planeOff, `the relief follows it: ${reliefOff} m against the plane's ${planeOff} m`);
    checked++;
  }
  assert.ok(checked > 0, 'some volume burns');
  front.dispose();
});

test("FireFront: a burning building's flames stand on the ground under its lot, not on its centre's height (town-street strip)", async () => {
  const h = optionalGPU(),
    // A lot on a 1 in 4 slope: 8.4 m wide, the ground 2 m lower on its downhill side than its centre.
    ground = (x, z) => 0.25 * x + 0.5 * Math.sin(z / 3),
    front = FireFront.attach(h.engine, {
      size: [200, 200],
      origin: [-100, -100],
      cell: 4,
      fuel: 'FM4',
      moisture: 0.05,
      wind: [0, 2],
      spotting: 0,
      columns: 0,
      flames: 0,
      buildingFlames: 2,
      flameEmbers: false,
      ground,
      structures: [{ at: [0, 0], radius: 6 }],
      structureExposure: 5,
      ignitions: [{ at: [0, 0], radius: 3 }],
    });
  await front.ready;
  for (let i = 0; i < 10; i++) front.advanceTime(2);
  h.frame();
  let checked = 0;
  for (const flame of front.buildingFlameVolumes) {
    const o = flame.options;
    if (!(o.length > 0)) continue;
    assert.equal(o.relief?.length, N * N, 'a building volume carries a relief grid');
    const c = Math.cos(o.yaw),
      s = Math.sin(o.yaw),
      [hx, hz] = [o.footprint[0] / 2, o.footprint[1] / 2];
    let planeOff = 0;
    for (const [u, w] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
      [0, 0],
      [1, 0],
    ]) {
      const dx = c * u * hx + s * w * hz,
        dz = -s * u * hx + c * w * hz,
        plane = o.position[1] + o.slope[0] * dx + o.slope[1] * dz,
        g = ground(o.position[0] + dx, o.position[2] + dz);
      planeOff = Math.max(planeOff, Math.abs(g - plane));
      // The grid spans the drawn footprint (the building's share of its lot), so it is exact on its corners.
      if (Math.abs(u) === 1 && Math.abs(w) === 1)
        assert.ok(Math.abs(g - plane - flameReliefAt(o.relief, u, w)) < 1e-3, `exact on a corner: ${g - plane} m`);
    }
    assert.ok(planeOff > 0.5, `the centre's height alone misses the ground by ${planeOff} m`);
    checked++;
  }
  assert.ok(checked > 0, 'the building burns');
  front.dispose();
});
