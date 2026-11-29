import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { StrictMode, useState } from 'react';
import { engines, render, act, flush, close } from './physics-xr-support.js';
import { Physics as RealPhysics } from '@margoengine/physics';
const warn = console.warn;
console.warn = () => {};
await RealPhysics.load();
console.warn = warn;
const { Canvas, Mesh, BoxGeometry } = await (await import('./entries.js')).allEntries();
const { Physics, RigidBody, CuboidCollider, BallCollider, useJoint } = await import('../dist/physics.js');
const h = React.createElement;
const tree = (children, props = {}) => h(StrictMode, null, h(Canvas, { frameloop: 'demand', ...props }, children));
const shape = () => h(Mesh, null, h(BoxGeometry));
const step = async (count = 1) => {
  for (let i = 0; i < count; i++) await act(async () => engines.at(-1).render({ delta: 1 / 60 }));
};
afterEach(close);

// KB-REACT-PHYSPROPS1: inline array and object props made a new body on every parent render.
test('RigidBody keeps its body through a parent re-render with equal inline array and object props', async () => {
  const bodies = [];
  const scene = (tick, data) =>
    tree(
      h(
        Physics,
        { interpolate: false, gravity: [0, -9.81, 0] },
        h(
          RigidBody,
          {
            position: [0, 5, 0],
            linearVelocity: [0, 0, 0],
            angularVelocity: [0, 0, 0],
            enabledRotations: [true, true, true],
            enabledTranslations: [true, true, true],
            colliders: { shape: 'sphere', radius: 0.5 },
            userData: data ?? { tick },
            onReady: (body) => bodies.push(body),
          },
          shape(),
        ),
      ),
    );
  const view = render(scene(0));
  await flush();
  assert.equal(bodies.length, 1);
  await step(10);
  const fallen = bodies[0].position[1];
  assert.ok(fallen < 5, 'the body fell');
  view.rerender(scene(1));
  await flush();
  assert.equal(bodies.length, 1, 'an equal re-render keeps the body');
  assert.equal(bodies[0].valid, true);
  assert.equal(bodies[0].position[1], fallen, 'the body was not reset to its start pose');
  assert.deepEqual(bodies[0].userData, { tick: 1 }, 'userData follows the prop in place');
  const data = { name: 'crate' };
  view.rerender(scene(2, data));
  await flush();
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].userData, data, 'userData keeps its identity');
});

// KB-REACT-PHYSPROPS1: body options left out of the dependency list were ignored after the first mount.
test('RigidBody rebuilds its body when maxLinearSpeed, maxAngularSpeed or softCcdPrediction change', async () => {
  const bodies = [];
  const scene = (cap) =>
    tree(
      h(
        Physics,
        null,
        h(
          RigidBody,
          {
            maxLinearSpeed: cap,
            maxAngularSpeed: cap,
            softCcdPrediction: cap / 10,
            onReady: (body) => bodies.push(body),
          },
          shape(),
        ),
      ),
    );
  const view = render(scene(2));
  await flush();
  assert.equal(bodies.at(-1).maxLinearSpeed, 2);
  view.rerender(scene(3));
  await flush();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].valid, false);
  assert.equal(bodies.at(-1).maxLinearSpeed, 3);
  assert.equal(bodies.at(-1).maxAngularSpeed, 3);
  assert.ok(Math.abs(bodies.at(-1).softCcdPrediction - 0.3) < 1e-6, 'float32 column');
});

// KB-REACT-PHYSWORLD1: an inline contactFilter remade the world (and every body) on every render, while
// intersectionFilter and contactModifier kept the closure of the first render.
test('Physics keeps its world through re-renders with inline hooks and calls the latest filter', async () => {
  const worlds = [],
    bodies = [];
  let calls = [];
  const scene = (tag, pass) =>
    tree(
      h(
        Physics,
        {
          interpolate: false,
          contactFilter: () => {
            calls.push(tag);
            return pass;
          },
          onReady: (world) => worlds.push(world),
        },
        h(RigidBody, { type: 'fixed', colliders: false }, h(CuboidCollider, { args: [5, 0.5, 5] })),
        h(
          RigidBody,
          { position: [0, 1.2, 0], colliders: false, onReady: (body) => bodies.push(body) },
          h(BallCollider, { args: [0.5] }),
        ),
      ),
    );
  const view = render(scene('a', true));
  await flush();
  assert.equal(worlds.length, 1);
  view.rerender(scene('b', true));
  await flush();
  assert.equal(worlds.length, 1, 'a new filter function keeps the world');
  assert.equal(worlds[0].isDisposed, false);
  assert.equal(bodies.length, 1);
  calls = [];
  await step(30);
  assert.ok(calls.length > 0 && calls.every((tag) => tag === 'b'), 'the latest filter decides');
});

// KB-REACT-PHYSWORLD1: construction options left out of the dependency list were ignored after the first mount.
test('Physics rebuilds its world when substeps, iterations, lengthUnit or predictionDistance change', async () => {
  const worlds = [];
  const scene = (n) =>
    tree(
      h(Physics, {
        substeps: n,
        iterations: n,
        lengthUnit: n,
        predictionDistance: n / 100,
        onReady: (world) => worlds.push(world),
      }),
    );
  const view = render(scene(2));
  await flush();
  assert.equal(worlds.at(-1).substeps, 2);
  view.rerender(scene(4));
  await flush();
  assert.equal(worlds.length, 2);
  assert.equal(worlds[0].isDisposed, true);
  const world = worlds.at(-1);
  assert.equal(world.substeps, 4);
  assert.equal(world.iterations, 4);
  assert.equal(world.lengthUnit, 4);
  assert.ok(Math.abs(world.predictionDistance - 0.04) < 1e-9);
});

// KB-REACT-JOINTJSON1: useJoint round-tripped its options through JSON, so Infinity became null and userData lost identity.
test('useJoint passes Infinity break limits and userData through unchanged', async () => {
  let joint, failure;
  const data = { name: 'hinge', at: new Map() };
  data.self = data;
  function Rig() {
    const [a, setA] = useState(null),
      [b, setB] = useState(null);
    joint = useJoint(a, b, { type: 'fixed', breakForce: Infinity, breakTorque: 50, userData: data });
    return h(
      React.Fragment,
      null,
      h(RigidBody, { type: 'fixed', colliders: false, onReady: setA }, h(CuboidCollider, { args: [0.5, 0.5, 0.5] })),
      h(RigidBody, { position: [2, 0, 0], colliders: false, onReady: setB }, h(BallCollider, { args: [0.25] })),
    );
  }
  render(tree(h(Physics, null, h(Rig)), { onError: (error) => (failure = error) }));
  await flush();
  assert.equal(failure, undefined);
  assert.ok(joint?.valid);
  assert.deepEqual(joint.breakLimits, [Infinity, 50]);
  assert.equal(joint.userData, data);
});

// KB-REACT-USERDATA1: collider options were keyed with JSON.stringify, so a userData holding a cycle (a mesh, itself)
// threw during render, and a new userData replaced the collider instead of following the prop.
test('a collider userData with a cycle mounts, keeps its identity and follows the prop in place', async () => {
  let body, failure;
  const first = { name: 'a' },
    second = { name: 'b' };
  first.self = first;
  second.self = second;
  const scene = (data) =>
    tree(
      h(
        Physics,
        null,
        h(
          RigidBody,
          { colliders: false, onReady: (made) => (body = made) },
          h(CuboidCollider, { args: [0.5, 0.5, 0.5], userData: data }),
        ),
      ),
      { onError: (error) => (failure = error) },
    );
  const view = render(scene(first));
  await flush();
  assert.equal(failure, undefined);
  assert.equal(body.colliders.length, 1);
  const collider = body.colliders[0];
  assert.equal(collider.userData, first);
  view.rerender(scene(second));
  await flush();
  assert.equal(body.colliders.length, 1);
  assert.equal(body.colliders[0], collider, 'a new userData keeps the collider');
  assert.equal(collider.userData, second);
});
