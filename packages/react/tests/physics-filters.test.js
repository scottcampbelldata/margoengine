// KB-REACT-PAIRHOOKS1: pair-filter hooks mount and unmount at any time without rebuilding the world.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { StrictMode } from 'react';
import { engines, render, act, flush, close } from './physics-xr-support.js';
import { Physics as RealPhysics } from '@margoengine/physics';
const warn = console.warn;
console.warn = () => {};
await RealPhysics.load();
console.warn = warn;
const { Canvas } = await (await import('./entries.js')).allEntries();
const { Physics, RigidBody, CuboidCollider, BallCollider, useFilterContactPair, useFilterIntersectionPair } =
  await import('../dist/physics.js');
const h = React.createElement;
const tree = (children) => h(StrictMode, null, h(Canvas, { frameloop: 'demand' }, children));
const step = async (count = 1) => {
  for (let i = 0; i < count; i++) await act(async () => engines.at(-1).render({ delta: 1 / 60 }));
};
// The kernel's own filter slot: null while the kernel asks no filter at all.
const kernelFilter = (world) => world.kernel.filter ?? null;
afterEach(close);

function Pass({ answer, log }) {
  useFilterContactPair((a, b) => {
    log?.push([a, b]);
    return answer;
  });
  return null;
}
const scene = ({ hook, answer = false, log, props = {}, onWorld, onBall }) =>
  tree(
    h(
      Physics,
      { interpolate: false, onReady: onWorld, ...props },
      h(
        RigidBody,
        { type: 'fixed', colliders: false },
        h(CuboidCollider, { args: [5, 0.5, 5], position: [0, -0.5, 0] }),
      ),
      h(RigidBody, { position: [0, 0.3, 0], colliders: false, onReady: onBall }, h(BallCollider, { args: [0.25] })),
      hook ? h(Pass, { answer, log }) : null,
    ),
  );

test('useFilterContactPair mounts and unmounts mid-run without rebuilding the world or resetting bodies', async () => {
  const worlds = [],
    balls = [];
  const view = render(scene({ onWorld: (w) => worlds.push(w), onBall: (b) => balls.push(b) }));
  await flush();
  await step(60);
  const [world] = worlds,
    [ball] = balls;
  assert.ok(ball.position[1] > 0.2, 'the ball rests on the floor');
  assert.equal(kernelFilter(world), null, 'no filter is installed while none is mounted');
  view.rerender(scene({ hook: true, onWorld: (w) => worlds.push(w), onBall: (b) => balls.push(b) }));
  await flush();
  assert.equal(typeof kernelFilter(world), 'function', 'the delegate goes in with the first hook');
  await step(60);
  assert.equal(worlds.length, 1, 'the world was kept');
  assert.equal(balls.length, 1, 'the body was kept');
  assert.ok(ball.position[1] < -1, `a false answer lets the ball through the floor (${ball.position[1]})`);
  view.rerender(scene({ onWorld: (w) => worlds.push(w), onBall: (b) => balls.push(b) }));
  await flush();
  assert.equal(kernelFilter(world), null, 'the delegate comes out with the last hook');
  assert.equal(worlds.length, 1);
});

test('the Physics prop runs first, then hooks in mount order, and the strictest answer wins', async () => {
  const order = [],
    worlds = [],
    balls = [];
  function Named({ name, answer }) {
    useFilterContactPair(() => {
      order.push(name);
      return answer;
    });
    return null;
  }
  render(
    tree(
      h(
        Physics,
        {
          interpolate: false,
          contactFilter: () => (order.push('prop'), true),
          onReady: (w) => worlds.push(w),
        },
        h(
          RigidBody,
          { type: 'fixed', colliders: false },
          h(CuboidCollider, { args: [5, 0.5, 5], position: [0, -0.5, 0] }),
        ),
        h(
          RigidBody,
          { position: [0, 0.3, 0], colliders: false, onReady: (b) => balls.push(b) },
          h(BallCollider, { args: [0.25] }),
        ),
        h(Named, { name: 'abstain', answer: null }),
        h(Named, { name: 'veto', answer: false }),
      ),
    ),
  );
  await flush();
  order.length = 0;
  await step(30);
  assert.deepEqual(order.slice(0, 3), ['prop', 'abstain', 'veto']);
  assert.ok(balls[0].position[1] < -0.2, 'the later veto wins over the prop and the abstaining hook');
});

test('useFilterIntersectionPair silences sensor pairs while mounted', async () => {
  const starts = [];
  function Quiet() {
    useFilterIntersectionPair(() => false);
    return null;
  }
  const make = (quiet) =>
    tree(
      h(
        Physics,
        { gravity: [0, 0, 0] },
        h(
          RigidBody,
          { type: 'fixed', colliders: false, onIntersectionStart: () => starts.push(1) },
          h(CuboidCollider, { args: [1, 1, 1], sensor: true }),
        ),
        h(
          RigidBody,
          { position: [3, 0, 0], linearVelocity: [-3, 0, 0], colliders: false },
          h(BallCollider, { args: [0.25] }),
        ),
        quiet ? h(Quiet) : null,
      ),
    );
  render(make(true));
  await flush();
  await step(90);
  assert.equal(starts.length, 0, 'the sensor stays quiet while the hook is mounted');
});

test('keepPairFilter keeps the delegate installed with no filter mounted', async () => {
  let world;
  const view = render(scene({ props: { keepPairFilter: true }, onWorld: (w) => (world = w) }));
  await flush();
  assert.equal(typeof kernelFilter(world), 'function');
  view.rerender(scene({ hook: true, props: { keepPairFilter: true }, onWorld: (w) => (world = w) }));
  await flush();
  view.rerender(scene({ props: { keepPairFilter: true }, onWorld: (w) => (world = w) }));
  await flush();
  assert.equal(typeof kernelFilter(world), 'function', 'still installed after the last hook leaves');
});

test('adding a contactFilter prop later keeps the world', async () => {
  const worlds = [];
  const view = render(scene({ onWorld: (w) => worlds.push(w) }));
  await flush();
  view.rerender(scene({ props: { contactFilter: () => true }, onWorld: (w) => worlds.push(w) }));
  await flush();
  assert.equal(worlds.length, 1);
  assert.equal(typeof kernelFilter(worlds[0]), 'function');
});
