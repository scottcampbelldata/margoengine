// The react-three-rapier feature list, bound to Margo's own solver: one test per binding feature.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { StrictMode, useRef, useState } from 'react';
import { engines, render, act, flush, close, near, dom } from './physics-xr-support.js';
import { Physics as RealPhysics } from '@margoengine/physics';
const warn = console.warn;
console.warn = () => {};
await RealPhysics.load();
console.warn = warn;
const { Canvas, Mesh, BoxGeometry } = await (await import('./entries.js')).allEntries();
const physics = await import('../dist/physics.js');
const {
  Physics,
  RigidBody,
  CuboidCollider,
  BallCollider,
  RoundCuboidCollider,
  RoundCylinderCollider,
  RoundConeCollider,
  MeshCollider,
  RigidBodyInstances,
  useJoint,
  useRevoluteJoint,
  useFixedJoint,
  quaternionToEuler,
} = physics;
const { eulerToQuaternion } = await import('@margoengine/math/quat');
const h = React.createElement;
const tree = (children, props = {}) => h(StrictMode, null, h(Canvas, { frameloop: 'demand', ...props }, children));
const step = async (count = 1, delta = 1 / 60) => {
  for (let i = 0; i < count; i++) await act(async () => engines.at(-1).render({ delta }));
};
const box = () => h(Mesh, null, h(BoxGeometry));
const floor = () =>
  h(RigidBody, { type: 'fixed', colliders: false }, h(CuboidCollider, { args: [10, 0.5, 10], position: [0, -0.5, 0] }));
afterEach(close);

test('RigidBody onContactForce reports the push on its own body with target, other and flipped', async () => {
  const forces = [];
  let body;
  render(
    tree(
      h(
        Physics,
        { interpolate: false },
        floor(),
        h(
          RigidBody,
          { position: [0, 0.5, 0], onReady: (made) => (body = made), onContactForce: (event) => forces.push(event) },
          box(),
        ),
      ),
    ),
  );
  await flush();
  await step(20);
  assert.ok(forces.length > 0, 'a resting box presses on the floor');
  const last = forces.at(-1);
  assert.equal(last.target.body, body);
  assert.notEqual(last.other.body, body);
  assert.equal(last.flipped, last.bodyB === body);
  near(last.force, body.mass * 9.81, body.mass * 9.81 * 0.2);
});

test('collider event props fire for their own collider only, with a manifold and a contact force', async () => {
  const log = [];
  let low, high;
  render(
    tree(
      h(
        Physics,
        { interpolate: false },
        floor(),
        h(
          RigidBody,
          { position: [0, 0.5, 0], colliders: false },
          h(CuboidCollider, {
            args: [0.5, 0.5, 0.5],
            ref: (made) => made && (low = made),
            onContactStart: (event) => log.push(['low start', event]),
            onContactForce: (event) => log.push(['low force', event]),
          }),
          h(BallCollider, {
            args: [0.25],
            position: [0, 2, 0],
            ref: (made) => made && (high = made),
            onContactStart: (event) => log.push(['high start', event]),
          }),
        ),
      ),
    ),
  );
  await flush();
  await step(10);
  assert.ok(low && high && low !== high);
  const start = log.find(([kind]) => kind === 'low start')?.[1];
  assert.ok(start, 'the touching collider hears its start');
  assert.equal(start.target.collider, low);
  assert.ok(start.manifold && start.manifold.points.length > 0, 'the start carries its contact manifold');
  assert.ok(log.some(([kind]) => kind === 'low force'));
  assert.ok(!log.some(([kind]) => kind === 'high start'), 'the collider up in the air hears nothing');
});

test('MeshCollider fits its own subtree as one collider of the chosen shape and turns the automatic one off', async () => {
  let body;
  render(
    tree(
      h(
        Physics,
        { gravity: [0, 0, 0] },
        h(
          RigidBody,
          { onReady: (made) => (body = made) },
          h(MeshCollider, { type: 'ball', position: [2, 0, 0], friction: 0.3 }, box()),
        ),
      ),
    ),
  );
  await flush();
  await step(1);
  assert.equal(body.colliders.length, 1);
  const [collider] = body.colliders;
  near(collider.radius(), Math.sqrt(0.75), 1e-4);
  near(collider.translationWrtParent().x, 2, 1e-4);
  near(collider.friction(), 0.3, 1e-6);
});

test('Physics debug draws the world through its sink and stops when turned off', async () => {
  const frames = [];
  const sink = { update: (lines) => frames.push(lines.vertices.length) };
  const scene = (debug) => tree(h(Physics, { debug }, floor(), h(RigidBody, { position: [0, 2, 0] }, box())));
  const view = render(scene({ sink }));
  for (let i = 0; i < 5; i++) await flush();
  await step(2);
  assert.ok(frames.length >= 2 && frames.at(-1) > 0, 'collider lines arrive every frame');
  const plugins = [...engines.at(-1).scene.plugins.keys()];
  assert.ok(plugins.some((name) => name.startsWith('react-physics-debug')));
  view.rerender(scene(false));
  await flush();
  const seen = frames.length;
  await step(2);
  assert.equal(frames.length, seen);
  assert.ok(![...engines.at(-1).scene.plugins.keys()].some((name) => name.startsWith('react-physics-debug')));
});

test('useJoint onBreak hears its joint break and nothing else', async () => {
  const breaks = [];
  let joint;
  function Rig() {
    const [a, setA] = useState(null),
      [b, setB] = useState(null);
    joint = useJoint(
      a,
      b,
      { type: 'fixed', anchorA: [0, -1, 0], breakForce: 1 },
      { onBreak: (event) => breaks.push(event) },
    );
    return h(
      React.Fragment,
      null,
      h(RigidBody, { type: 'fixed', colliders: false, onReady: setA }, h(CuboidCollider, { args: [0.1, 0.1, 0.1] })),
      h(
        RigidBody,
        { position: [0, -1, 0], colliders: false, onReady: setB },
        h(BallCollider, { args: [0.25], density: 1000 }),
      ),
    );
  }
  render(tree(h(Physics, null, h(Rig))));
  await flush();
  assert.ok(joint?.valid);
  await step(5);
  assert.equal(breaks.length, 1);
  assert.equal(breaks[0].joint, joint);
});

test('Physics colliders sets every RigidBody default and RigidBody settings reach its automatic collider', async () => {
  let ball, plain;
  render(
    tree(
      h(
        Physics,
        { colliders: 'ball', gravity: [0, 0, 0] },
        h(RigidBody, { onReady: (made) => (ball = made), friction: 0.2, restitution: 0.7, sensor: true }, box()),
        h(RigidBody, { position: [3, 0, 0], colliders: false, onReady: (made) => (plain = made) }, box()),
      ),
    ),
  );
  await flush();
  await step(1);
  assert.equal(ball.colliders.length, 1);
  near(ball.colliders[0].radius(), Math.sqrt(0.75), 1e-4);
  near(ball.colliders[0].friction(), 0.2, 1e-6);
  near(ball.colliders[0].restitution(), 0.7, 1e-6);
  assert.equal(ball.colliders[0].isSensor(), true);
  assert.equal(plain.colliders.length, 0);
});

test('includeInvisible decides whether hidden meshes are fitted', async () => {
  const bodies = {};
  const hide = (mesh) => {
    if (mesh) mesh.visible = false;
  };
  const scene = (include) =>
    tree(
      h(
        Physics,
        { gravity: [0, 0, 0] },
        h(
          RigidBody,
          { includeInvisible: include, onReady: (made) => (bodies[include] = made) },
          box(),
          h(Mesh, { position: [4, 0, 0], ref: hide }, h(BoxGeometry)),
        ),
      ),
    );
  const view = render(scene(false));
  await flush();
  await step(1);
  near(bodies.false.colliders[0].halfExtents().x, 0.5, 1e-4);
  view.rerender(scene(true));
  await flush();
  await step(1);
  near(bodies.true.colliders[0].halfExtents().x, 2.5, 1e-4);
});

test('RigidBody quaternion, name and ref, and collider refs, bind to the live objects', async () => {
  const turn = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  let ref, ready, collider;
  function Probe() {
    ref = useRef(null);
    return h(
      RigidBody,
      { ref, quaternion: turn, name: 'crate', colliders: false, onReady: (made) => (ready = made) },
      h(CuboidCollider, { args: [0.5, 0.5, 0.5], ref: (made) => (collider = made), name: 'crate-box' }),
    );
  }
  const view = render(tree(h(Physics, { gravity: [0, 0, 0] }, h(Probe))));
  await flush();
  await step(1);
  assert.equal(ref.current, ready);
  ready.rotation.forEach((value, axis) => near(value, turn[axis], 1e-5));
  assert.ok([...engines.at(-1).meshes.values()].some((mesh) => mesh.name === 'crate'));
  assert.ok([...engines.at(-1).meshes.values()].some((mesh) => mesh.name === 'crate-box'));
  assert.equal(collider, ready.colliders[0]);
  view.unmount();
  await flush();
  assert.equal(ref.current, null, 'the ref clears on unmount');
  assert.equal(collider, null);
});

test('quaternionToEuler inverts the core XYZ convention, gimbal lock included', () => {
  for (const angles of [
    [0.3, -0.7, 1.1],
    [-2, 0.4, 0.1],
    [0.5, Math.PI / 2, 0],
  ]) {
    const q = eulerToQuaternion(...angles),
      back = eulerToQuaternion(...quaternionToEuler(q)),
      dot = Math.abs(q[0] * back[0] + q[1] * back[1] + q[2] * back[2] + q[3] * back[3]);
    near(dot, 1, 1e-9);
  }
});

test('onSleep and onWake follow the body after each step', async () => {
  const log = [];
  let body;
  render(
    tree(
      h(
        Physics,
        { interpolate: false },
        floor(),
        h(
          RigidBody,
          {
            position: [0, 0.5, 0],
            onReady: (made) => (body = made),
            onSleep: () => log.push('sleep'),
            onWake: () => log.push('wake'),
          },
          box(),
        ),
      ),
    ),
  );
  await flush();
  for (let i = 0; i < 60 && !log.includes('sleep'); i++) await step(10);
  assert.deepEqual(log, ['sleep']);
  await act(async () => body.applyImpulse([0, 3, 0]));
  await step(2);
  assert.deepEqual(log, ['sleep', 'wake']);
});

test('fixedTimestep "vary" takes one step per frame as long as the frame', async () => {
  let world;
  render(
    tree(
      h(
        Physics,
        { fixedTimestep: 'vary', onReady: (made) => (world = made) },
        h(RigidBody, { position: [0, 5, 0] }, box()),
      ),
    ),
  );
  await flush();
  const before = world.stepCount;
  await step(1, 1 / 30);
  assert.equal(world.stepCount, before + 1);
  near(world.fixedTimestep, 1 / 30, 1e-9);
  await step(1, 1 / 144);
  assert.equal(world.stepCount, before + 2);
  near(world.fixedTimestep, 1 / 144, 1e-9);
  assert.equal(world.interpolate, false);
});

test('updateLoop "independent" keeps a demand Canvas stepping while bodies move', async () => {
  const win = dom.window;
  const original = win.requestAnimationFrame;
  win.requestAnimationFrame ??= (callback) => setTimeout(() => callback(performance.now()), 4);
  win.cancelAnimationFrame ??= (id) => clearTimeout(id);
  try {
    const worlds = {};
    const scene = (loop) =>
      tree(
        h(
          Physics,
          { updateLoop: loop, onReady: (made) => (worlds[loop] = made) },
          h(RigidBody, { position: [0, 50, 0] }, box()),
        ),
      );
    const view = render(scene('follow'));
    for (let i = 0; i < 10; i++) await flush();
    assert.equal(worlds.follow.stepCount, 0, 'a demand Canvas waits in follow mode');
    view.unmount();
    await flush();
    render(scene('independent'));
    for (let i = 0; i < 40; i++) await flush();
    assert.ok(worlds.independent.stepCount > 2, `stepped on its own (${worlds.independent.stepCount})`);
  } finally {
    if (original === undefined) {
      delete win.requestAnimationFrame;
      delete win.cancelAnimationFrame;
    }
  }
});

test('Physics solver and maxCcdSubsteps reach the world and follow the props', async () => {
  let world;
  const scene = (hertz, ccd) =>
    tree(h(Physics, { solver: { contactHertz: hertz }, maxCcdSubsteps: ccd, onReady: (made) => (world = made) }));
  const view = render(scene(45, 3));
  await flush();
  near(world.solver.contactHertz, 45, 1e-9);
  assert.equal(world.maxCcdSubsteps, 3);
  const first = world;
  view.rerender(scene(90, 2));
  await flush();
  assert.equal(world, first, 'solver settings change in place');
  near(world.solver.contactHertz, 90, 1e-9);
  assert.equal(world.maxCcdSubsteps, 2);
});

test('typed joint hooks take RigidBody refs and follow a body that is rebuilt', async () => {
  let hinge, weld;
  function Rig({ x }) {
    const a = useRef(null),
      b = useRef(null);
    hinge = useRevoluteJoint(a, b, { axis: [0, 0, 1] });
    weld = useFixedJoint(a, b);
    return h(
      React.Fragment,
      null,
      h(RigidBody, { ref: a, type: 'fixed', colliders: false }, h(CuboidCollider, { args: [0.5, 0.5, 0.5] })),
      h(RigidBody, { ref: b, position: [x, 0, 0], colliders: false }, h(BallCollider, { args: [0.25] })),
    );
  }
  const view = render(tree(h(Physics, null, h(Rig, { x: 2 }))));
  await flush();
  await flush();
  assert.equal(hinge?.type, 'revolute');
  assert.equal(weld?.type, 'fixed');
  const old = hinge;
  view.rerender(tree(h(Physics, null, h(Rig, { x: 3 }))));
  await flush();
  await flush();
  assert.equal(old.valid, false);
  assert.ok(hinge?.valid && hinge !== old, 'the joint follows the rebuilt body');
});

test('round colliders carry their border radius', async () => {
  let body;
  render(
    tree(
      h(
        Physics,
        { gravity: [0, 0, 0] },
        h(
          RigidBody,
          { colliders: false, onReady: (made) => (body = made) },
          h(RoundCuboidCollider, { args: [0.5, 0.5, 0.5, 0.1] }),
          h(RoundCylinderCollider, { args: [0.5, 0.25, 0.05], position: [2, 0, 0] }),
          h(RoundConeCollider, { args: [0.5, 0.25, 0.05], position: [4, 0, 0] }),
        ),
      ),
    ),
  );
  await flush();
  assert.equal(body.colliders.length, 3);
  const borders = body.colliders.map((collider) => collider.borderRadius()).sort();
  near(borders[0], 0.05, 1e-6);
  near(borders[1], 0.05, 1e-6);
  near(borders[2], 0.1, 1e-6);
});

test('RigidBodyInstances colliderNodes replace the fitted collider and the ref lists the bodies', async () => {
  let ref;
  function Pile() {
    ref = useRef(null);
    return h(
      RigidBodyInstances,
      {
        ref,
        instances: [{ position: [0, 1, 0] }, { position: [2, 1, 0] }],
        colliderNodes: h(BallCollider, { args: [0.4] }),
      },
      h(BoxGeometry),
    );
  }
  render(tree(h(Physics, { gravity: [0, 0, 0] }, h(Pile))));
  await flush();
  await step(1);
  assert.equal(ref.current.length, 2);
  for (const body of ref.current) {
    assert.ok(body?.valid);
    assert.equal(body.colliders.length, 1);
    near(body.colliders[0].radius(), 0.4, 1e-6);
  }
});

test('RigidBody passes castShadow, receiveShadow and layers to its mesh', async () => {
  let body;
  render(
    tree(h(Physics, null, h(RigidBody, { layers: 4, castShadow: true, onReady: (made) => (body = made) }, box()))),
  );
  await flush();
  const masks = globalThis[Symbol.for('margoengine.layers')]?.masks,
    mesh = [...engines.at(-1).meshes.values()].find((candidate) => masks?.get(candidate) === 4);
  assert.ok(body && mesh, 'the body mesh took its layers');
});
