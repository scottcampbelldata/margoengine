import test from 'node:test';
import assert from 'node:assert/strict';
import { GLTFAsset } from '../dist/asset-entry.js';
import { applyGLTFPhysics } from '../dist/physics.js';

const rigid = 'KHR_physics_rigid_bodies';
const shape = 'KHR_implicit_shapes';
const collider = (index) => ({ geometry: { shape: index } });

function hoist() {
  const doc = {
    asset: { version: '2.0' },
    nodes: [
      {
        translation: [-0.38, 1.5, 0],
        extensions: {
          [rigid]: {
            collider: collider(0),
            motion: { isKinematic: true, linearVelocity: [0, -0.2, 0] },
          },
        },
      },
      {
        translation: [0.38, 1.3, 0],
        children: [3],
        extensions: {
          [rigid]: {
            collider: collider(0),
            motion: { mass: 25 },
          },
        },
      },
      {
        translation: [0, 3, 0],
        rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
        extensions: { [rigid]: { collider: collider(1) } },
      },
      { extensions: { [rigid]: { joint: { connectedNode: 4, joint: 0, enableCollision: true } } } },
      { translation: [0.38, 1.3, 0] },
    ],
    extensions: {
      [rigid]: {
        physicsJoints: [
          {
            limits: [
              { linearAxes: [0, 2], min: 0, max: 0 },
              { angularAxes: [0, 1, 2], min: 0, max: 0 },
            ],
          },
        ],
      },
      [shape]: {
        shapes: [
          { type: 'box', box: { size: [0.15, 0.25, 0.18] } },
          { type: 'cylinder', cylinder: { height: 0.1, radiusTop: 0.35, radiusBottom: 0.35 } },
        ],
      },
    },
    extras: {
      margo: {
        wrappedRope: {
          nodes: [
            { node: 0, point: [0, 0, 0] },
            { node: 1, point: [0, 0, 0] },
          ],
          wraps: [{ node: 2, center: [0, 0, 0], axis: [0, 1, 0], radius: 0.38, turn: -1, friction: 0.22 }],
        },
      },
    },
  };
  const plugins = new Map();
  const engine = {
    store: { tick() {} },
    use(plugin) {
      plugins.set(plugin.name, plugin);
    },
    removePlugin(name) {
      plugins.delete(name);
    },
  };
  const model = { asset: new GLTFAsset(doc, []), nodes: [], engine, name: 'winch' };
  return { doc, model, plugins };
}

test('authored glTF rope drives its modeled load and reports the same wrapped path', async (t) => {
  const { model, plugins } = hoist();
  const binding = await applyGLTFPhysics(model);
  t.after(() => binding.dispose());
  const rope = binding.wrappedRope;
  assert.ok(rope, 'the imported model exposes the authoritative rope');
  assert.equal(plugins.size, 1, 'a single plugin advances the rigid and rope state');
  const [driver] = plugins.values();
  const tensions = [];
  for (let step = 0; step < 120; step++) {
    driver.onPreUpdate(1 / 60);
    if (step >= 60) tensions.push(rope.tension(0)[1]);
  }
  assert.equal(binding.physics.stepCount, 120);
  const ram = binding.bodies.get(1);
  assert.ok(ram.position[1] > 1.6, 'the applied pull raises the load against gravity');
  const load = tensions.reduce((total, force) => total + force, 0) / tensions.length;
  assert.ok(Math.abs(load - 25 * 9.81) < 8, `average sustained tension ${load}`);
  const path = rope.spanPath(0, 16);
  assert.ok(path.some((point) => point[1] > 3.37));
  assert.deepEqual(path.at(-1), ram.position);
  binding.dispose();
  assert.equal(plugins.size, 0);
});

test('authored glTF rope rejects a wrap on an empty reference node', async () => {
  const { doc, model, plugins } = hoist();
  delete doc.nodes[2].extensions;
  await assert.rejects(applyGLTFPhysics(model), /missing authored solid boundary on attachment or wrap node 2/);
  assert.equal(plugins.size, 0);
});

test('authored glTF rope rejects nonuniform circular wrap scale', async () => {
  const { doc, model, plugins } = hoist();
  doc.nodes[2].scale = [1, 1, 2];
  await assert.rejects(applyGLTFPhysics(model), /a circular wrap needs uniform positive scale/);
  assert.equal(plugins.size, 0);
});
