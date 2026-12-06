// SEA-04 debug view: WakeSolver.debugRender draws the accepted surface, the grid edge and the sponge edge as lines that
// plug into @margoengine/physics/debug-view (`view.add(wake)`).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { PhysicsDebugView } from '../dist/debug-view.js';
import { WakeSolver } from '../dist/sea.js';
import { PhysicsWorld } from '../dist/world.js';

await Physics.load();

const bump = (x, z) => [0.1 * Math.exp(-(x * x + z * z) / 2), 0];

test('the wake debug view draws its surface at the heights it holds, its edge and its sponge, and plugs into the debug view', () => {
  const wake = new WakeSolver(),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
  world.add(wake, { cells: [32, 32], cellSize: 0.5, centre: [0, 0], sponge: 4, initial: bump });
  const lines = wake.debugRender(),
    segments = lines.vertices.length / 6;
  // 32 rows and 32 columns of 31 segments, then the edge and the sponge's inner edge, four segments each
  assert.equal(segments, 2 * 32 * 31 + 8);
  assert.equal(lines.colors.length, 8 * segments);
  let top = -Infinity,
    at = -1;
  for (let v = 0; v < lines.vertices.length; v += 3)
    if (lines.vertices[v + 1] > top) {
      top = lines.vertices[v + 1];
      at = v;
    }
  // the highest vertex is the cell centre nearest the bump's peak, at the height the wake holds there
  assert.ok(Math.abs(top - wake.sample(lines.vertices[at], lines.vertices[at + 2]).height) < 1e-6);
  assert.ok(top > 0.09 && top < 0.1);
  const tall = wake.debugRender({ exaggeration: 10 });
  assert.ok(Math.abs(Math.max(...tall.vertices.filter((_, i) => i % 3 === 1)) - 10 * top) < 1e-5);
  // the sponge's inner edge: 4 cells in from the 16 m grid's edge, at the still level, yellow
  const sponge = lines.vertices.slice(-6);
  assert.deepEqual([...sponge], [-6, 0, 6, -6, 0, -6]);
  assert.deepEqual(
    [...lines.colors.slice(-4)].map((c) => +c.toFixed(2)),
    [1, 0.85, 0.2, 1],
  );
  assert.equal(wake.debugRender({ stride: 4 }).vertices.length / 6, 2 * 8 * 7 + 8);

  const physics = new Physics(null),
    view = new PhysicsDebugView(physics);
  const base = view.collect().vertices.length / 6;
  view.add(wake);
  assert.equal(view.collect().vertices.length / 6, base + segments);
  for (const bad of [{ stride: 0 }, { stride: 1.5 }, { exaggeration: 0 }])
    assert.throws(
      () => wake.debugRender(bad),
      (e) => e.name === 'MargoError',
    );
  assert.throws(
    () => new WakeSolver().debugRender(),
    (e) => e.name === 'MargoError',
  );
  view.dispose();
  physics.dispose();
});
