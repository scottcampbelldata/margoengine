// A BiomeView puts what it draws under the per-frame contact check by default (lane D4, 2026-12-06): its drawn ground is
// the engine's contact terrain and every scatter it attaches is bound (trees' other parts hung on their trunks), so a
// scene on a view (packages/scenes timber-valley) passes the frame check with no page code. Before, the check refused
// every frame: no contact terrain, and "A drawn scatter has no ground contact binding" for each view scatter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { engineRegistry } from '@margoengine/math/registry';
import { Scatter } from '@margoengine/scatter';
import { nodeLifetimeAdapter } from '../../../tests/support/owner-lifetime-node.js';
import { BiomeWorld } from '../dist/index.js';
import { BiomeView } from '../dist/view.js';

const terrains = engineRegistry(Symbol.for('margoengine.scene-terrain-contacts.v1')),
  bindings = engineRegistry(Symbol.for('margoengine.scatter-contacts.v1'));

test('a BiomeView binds its drawn ground and every scatter it draws for the contact check', { timeout: 120000 }, async () => {
  const adapter = await nodeLifetimeAdapter();
  try {
    const { engine } = await adapter.create();
    const world = await BiomeWorld.create({ size: [512, 512], workers: 0 });
    const view = await BiomeView.attach(engine, world, { water: false, far: { radius: 600 }, radius: 300 });
    await view.whenIdle();
    const ground = terrains.get(engine);
    assert.ok(ground, 'the view is the contact terrain');
    const scatters = [...engine.scene.plugins.values()].filter((p) => p instanceof Scatter);
    assert.ok(scatters.length > 0, 'the view draws scatters');
    let hung = 0;
    for (const s of scatters) {
      const bound = bindings.get(s);
      assert.equal(bound?.engine, engine, 'every drawn scatter is bound');
      if (bound.on) assert.equal(bindings.get(bound.on).on, undefined, 'a hung part hangs on a grounded one');
      hung += +!!bound.on;
    }
    assert.ok(hung > 0, 'tree crowns hang on their trunks');
    assert.equal(view.drawnHeightAt(0, 0), undefined, 'no ground is known before a frame is drawn');
    // One ring round the origin, as a frame's prepare leaves it: the contact terrain meets the triangles drawn there.
    view.terrain.plan = Float64Array.of(0, 0);
    const [x0, z0, x1] = world.bounds;
    let met = 0;
    for (const [x, z] of [
      [3.2, -1.7],
      [-11.4, 20.9],
      [27.5, 5.25],
    ]) {
      const h = view.drawnHeightAt(x, z);
      assert.ok(Number.isFinite(h), `ground is drawn at ${x}, ${z}`);
      assert.ok(Math.abs(h - world.heightAt(x, z)) < 2, 'it follows the world');
      met += +ground.witness([x, h + 0.25, z], [0, -1, 0], 0.5);
      assert.equal(ground.witness([x, h - 0.05, z], [0, -1, 0], 0.5), false, 'a point under the ground is no contact');
    }
    assert.equal(met, 3, 'a point just over the drawn ground meets it');
    assert.equal(view.drawnHeightAt(x1 + 50, z0), undefined, 'nothing is drawn off the world');
    assert.ok(x0 < 0, 'the world is centred');
    view.dispose();
    assert.equal(terrains.get(engine), undefined, 'disposing the view unbinds its ground');
    // `bindContacts: false` leaves both to the caller.
    const own = await BiomeView.attach(engine, world, { water: false, radius: 300, bindContacts: false });
    assert.equal(terrains.get(engine), undefined);
    for (const p of engine.scene.plugins.values()) if (p instanceof Scatter) assert.equal(bindings.get(p), undefined);
    own.dispose();
    world.dispose();
    engine.dispose();
  } finally {
    adapter.close();
  }
});
