// SEA-02 debug view: SpectralSea.debugRender draws a square of the surface at the heights `sample` gives and arrows of
// its surface velocity, as lines that plug into @margoengine/physics/debug-view (`view.add(sea)`).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { PhysicsDebugView } from '../dist/debug-view.js';
import { SpectralSea } from '../dist/sea.js';
import { jonswap } from '../dist/waves.js';

await Physics.load();

function grid(depth = 30) {
  const frequencies = Float64Array.from({ length: 34 }, (_, i) => 0.04 * 25 ** (i / 33)),
    directions = Float64Array.from({ length: 24 }, (_, j) => (2 * Math.PI * j) / 24);
  return { frequencies, directions, energy: new Float64Array(34 * 24), depth, density: 1025 };
}
const coded = { name: 'MargoError', code: 'state', message: /errors#physics-sea/ };

test('the sea debug view draws its surface at the heights sample gives and arrows of its velocity, and plugs into the debug view', () => {
  const sea = new SpectralSea({ waves: jonswap({ height: 2, period: 8, direction: 0.3 }, grid(), 9.81) }),
    t = 12.5,
    lines = sea.debugRender({ time: t, centre: [10, -5], size: 40, lines: 9, velocity: 0 }),
    segments = lines.vertices.length / 6;
  // 9 rows and 9 columns of 8 segments; no arrows
  assert.equal(segments, 2 * 9 * 8);
  assert.equal(lines.colors.length, 8 * segments);
  // every vertex is a grid point of the square, at the height the sea gives there (to the f32 the lines hold)
  for (let v = 0; v < lines.vertices.length; v += 3) {
    const x = lines.vertices[v],
      y = lines.vertices[v + 1],
      z = lines.vertices[v + 2];
    assert.ok(x >= -10 - 1e-4 && x <= 30 + 1e-4 && z >= -25 - 1e-4 && z <= 15 + 1e-4);
    assert.ok(Math.abs(y - sea.sample(x, z, t).height) <= 1e-5 + 1e-6 * Math.abs(y));
  }
  // a crest segment is light blue, a trough dark blue
  for (let s = 0; s < segments; s++) {
    const mean = lines.vertices[6 * s + 1] + lines.vertices[6 * s + 4],
      colour = [...lines.colors.slice(8 * s, 8 * s + 4)].map((c) => +c.toFixed(2));
    assert.deepEqual(colour, mean >= 0 ? [0.4, 0.9, 1, 1] : [0.15, 0.3, 0.9, 1]);
  }
  const tall = sea.debugRender({ time: t, centre: [10, -5], size: 40, lines: 9, velocity: 0, exaggeration: 10 });
  for (let v = 1; v < lines.vertices.length; v += 3)
    assert.ok(Math.abs(tall.vertices[v] - 10 * lines.vertices[v]) <= 1e-4 + 1e-6 * Math.abs(tall.vertices[v]));

  // Arrows at every fourth point (3 x 3 of a 9-line grid), each from the surface along velocity * seconds.
  const arrows = sea.debugRender({ time: t, centre: [10, -5], size: 40, lines: 9, velocity: 2 }),
    first = arrows.vertices.slice(6 * segments, 6 * segments + 6),
    s0 = sea.sample(-10, -25, t);
  assert.equal(arrows.vertices.length / 6, segments + 9 * 3);
  const expected = [
    -10,
    s0.height,
    -25,
    -10 + 2 * s0.velocity[0],
    s0.height + 2 * s0.velocity[1],
    -25 + 2 * s0.velocity[2],
  ];
  for (let k = 0; k < 6; k++) assert.ok(Math.abs(first[k] - expected[k]) <= 1e-5 + 1e-6 * Math.abs(expected[k]));
  assert.deepEqual(
    [...arrows.colors.slice(8 * segments, 8 * segments + 4)].map((c) => +c.toFixed(2)),
    [1, 0.6, 0.15, 1],
  );

  // The default: the latest time asked, four wavelengths of the largest wave, 33 lines a side and arrows.
  sea.sample(0, 0, 40);
  const fallback = sea.debugRender();
  assert.equal(fallback.vertices.length / 6, 2 * 33 * 32 + 9 * 9 * 3);
  assert.ok(Math.abs(fallback.vertices[1] - sea.sample(fallback.vertices[0], fallback.vertices[2], 40).height) <= 1e-5);
  // A flat sea draws a 100 m square at the still level and no arrows.
  const flat = new SpectralSea({ waves: grid() }).debugRender();
  assert.equal(flat.vertices.length / 6, 2 * 33 * 32);
  assert.ok(Math.abs(flat.vertices[0] + 50) < 1e-6 && flat.vertices.every((v, i) => i % 3 !== 1 || v === 0));

  const physics = new Physics(null),
    view = new PhysicsDebugView(physics),
    base = view.collect().vertices.length / 6;
  view.add(sea);
  assert.equal(view.collect().vertices.length / 6, base + fallback.vertices.length / 6);
  for (const bad of [
    { lines: 1 },
    { lines: 2.5 },
    { lines: 257 },
    { exaggeration: 0.5 },
    { velocity: -1 },
    { size: 0 },
    { size: Number.NaN },
    { centre: [Number.NaN, 0] },
    { time: Number.POSITIVE_INFINITY },
    { centre: [2e9, 0] },
  ])
    assert.throws(() => sea.debugRender(bad), coded);
  view.dispose();
  physics.dispose();
});
