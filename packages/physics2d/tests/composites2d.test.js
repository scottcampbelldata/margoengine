// Matter.js's composites: a stack, a pyramid, a chain, a mesh, a Newton's cradle, a car and a soft body, each a
// Composite2D that moves, turns and removes as one.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics2D } from '../dist/index.js';
import { Composite2D, car, chain, mesh, newtonsCradle, pyramid, softBody, stack } from '../dist/composites.js';

await Physics2D.load();
const g = 9.81;
/** Positions read back in single precision. */
const at = (body, [x, y], scale = 1) =>
  assert.ok(
    Math.hypot(body.position[0] - x, body.position[1] - y) < 1e-5 * scale,
    `${body.position} against ${x}, ${y}`,
  );

test("a Newton's cradle sends the first ball's speed out through the last, less only what the arms lift", () => {
  // Equal balls at restitution 1 striking one by one: each passes on all its speed. Each ball turns with its arm (a
  // compound pendulum, mass m (1 + r^2 / 2 L^2) at its centre) and swings `gap` from the bottom before it strikes, rising
  // h = L - sqrt(L^2 - gap^2): the last leaves at sqrt(v0^2 - 4 * 2 g h / (1 + r^2 / 2 L^2)). The soft step bounces a
  // pair at the approach speed of the step's start, so a strike may lose up to the striker's slowing over a step,
  // g gap / L dt: the last is within 4 g gap dt / L below that.
  for (const ppm of [1, 100]) {
    const physics = new Physics2D(null, { pixelsPerMeter: ppm }),
      L = 1,
      r = 0.05,
      theta = 0.5,
      cradle = newtonsCradle(physics, { position: [0, 0], radius: r * ppm, length: L * ppm }),
      balls = cradle.bodies.slice(1),
      gap = 0.03,
      first = balls[0],
      last = balls.at(-1);
    assert.equal(balls.length, 5);
    at(balls[1], [(2 * r + gap) * ppm, L * ppm], ppm);
    first.teleport([-L * ppm * Math.sin(theta), L * ppm * Math.cos(theta)], theta);
    const turn = 1 + (r * r) / (2 * L * L),
      v0 = Math.sqrt((2 * g * L * (1 - Math.cos(theta))) / turn),
      h = L - Math.sqrt(L * L - gap * gap),
      exact = Math.sqrt(v0 * v0 - (8 * g * h) / turn),
      slack = (4 * g * gap) / L / 60;
    let fastest = 0,
      rest = 0;
    for (let f = 0; f < 60; f++) {
      physics.step();
      const v = Math.hypot(...last.linearVelocity) / ppm;
      if (v > fastest) [fastest, rest] = [v, balls.slice(0, -1).map((b) => Math.hypot(...b.linearVelocity) / ppm)];
    }
    assert.ok(fastest <= exact + 1e-4 && fastest >= exact - slack, `${ppm} px/m: ${fastest} m/s against ${exact}`);
    // A striker meets its ball gap / L past the bottom of its arc, off the line of centres by that angle: what it keeps
    // is under v0 gap / L.
    assert.ok(Math.max(...rest) < (v0 * gap) / L, `${ppm} px/m: the others move at ${rest} m/s`);
    physics.dispose();
  }
});

test('a stack is a grid of cells, a mesh joins its neighbours, a soft body is both and keeps its shape', () => {
  const physics = new Physics2D(null, { pixelsPerMeter: 1 }),
    grid = stack(physics, {
      position: [0, -10],
      columns: 4,
      rows: 3,
      cell: [0.5, 0.25],
      gap: [0.1, 0.05],
      body: (_, column, row) =>
        column === 0 && row === 0 ? null : { colliders: { shape: 'box', width: 0.5, height: 0.25 } },
    });
  assert.equal(grid.bodies.length, 11);
  at(grid.bodies[0], [0.6, -10], 10);
  at(grid.bodies.at(-1), [1.8, -9.4], 10);
  assert.throws(() => mesh(physics, grid), TypeError, 'an empty cell is no mesh');
  const full = stack(physics, {
    position: [10, -10],
    columns: 4,
    rows: 3,
    cell: [0.5, 0.5],
    body: () => ({ colliders: { shape: 'circle', radius: 0.2 } }),
  });
  assert.equal(mesh(physics, full).joints.length, 3 * 3 + 4 * 2);
  assert.equal(mesh(physics, full, { crossBrace: true }).joints.length, 3 * 3 + 4 * 2 + 2 * 3 * 2);
  grid.remove();
  full.remove();
  // A 5 by 5 soft body dropped on the ground keeps within 10 percent of its square and comes to rest on it.
  physics.addBody(null, { type: 'fixed', position: [0, 3], colliders: { shape: 'box', width: 40, height: 1 } });
  const soft = softBody(physics, { position: [0, 0], columns: 5, rows: 5, radius: 0.1 });
  assert.equal(soft.joints.length, 4 * 5 * 2 + 2 * 4 * 4);
  for (let f = 0; f < 300; f++) physics.step();
  const p = soft.bodies.map((b) => b.position);
  assert.ok(
    Math.abs((p[4][0] - p[0][0]) / 0.8 - 1) < 0.1 && Math.abs((p[20][1] - p[0][1]) / 0.8 - 1) < 0.1,
    `${p[4][0] - p[0][0]} by ${p[20][1] - p[0][1]}`,
  );
  assert.ok(
    Math.abs(p[20][1] - 2.4) < 0.01 && Math.max(...soft.bodies.map((b) => Math.hypot(...b.linearVelocity))) < 0.01,
  );
  physics.dispose();
});

test('a pyramid stands on its base, and a chain hangs straight from its first link', () => {
  const physics = new Physics2D(null, { pixelsPerMeter: 1 });
  physics.addBody(null, { type: 'fixed', position: [0, 0.5], colliders: { shape: 'box', width: 40, height: 1 } });
  const boxes = pyramid(physics, {
      position: [0, 0],
      base: 10,
      cell: [0.5, 0.5],
      body: () => ({ colliders: { shape: 'box', width: 0.5, height: 0.5 } }),
    }),
    top = boxes.bodies.at(-1);
  assert.equal(boxes.bodies.length, 55);
  at(top, [0, -4.75]);
  // A free chain of eight links, the first pinned to a fixed hook.
  const hook = physics.addBody(null, { type: 'fixed', position: [10, -10], colliders: [] }),
    links = stack(physics, {
      position: [10.25, -10],
      columns: 8,
      rows: 1,
      cell: [0.5, 0.1],
      body: () => ({
        linearDamping: 2,
        canSleep: false,
        colliders: { shape: 'capsule', radius: 0.05, height: 0.4, rotation: Math.PI / 2, collisionGroups: 0 },
      }),
    }),
    rope = chain(physics, links, { anchorA: [0.25, 0], anchorB: [-0.25, 0] });
  physics.addJoint(hook, links.bodies[0], { type: 'revolute', anchorB: [-0.25, 0] });
  assert.equal(rope.joints.length, 7);
  for (let f = 0; f < 600; f++) physics.step();
  // Nothing in the pyramid toppled or slid (a box that tips turns by tenths of a radian); the damped chain hangs straight
  // down from the hook, its last link's centre 3.75 m below.
  assert.ok(
    boxes.bodies.every((b) => Math.abs(b.rotation) < 0.01) && Math.abs(top.position[0]) < 0.01,
    `top at ${top.position}`,
  );
  const end = links.bodies.at(-1);
  assert.ok(
    Math.abs(end.position[0] - 10) < 0.01 && Math.abs(end.position[1] - (-10 + 3.75)) < 0.01,
    `${end.position}`,
  );
  physics.dispose();
});

test('a car rolls down a slope on its wheels without slipping, held to its body by the suspension', () => {
  const physics = new Physics2D(null, { pixelsPerMeter: 1 }),
    slope = 0.2;
  physics.addBody(null, {
    type: 'fixed',
    position: [0, 2],
    rotation: slope,
    colliders: { shape: 'box', width: 60, height: 1, friction: 0.9 },
  });
  const vehicle = car(physics, { position: [-5, 0], width: 2, height: 0.5, wheelRadius: 0.3 }),
    [body, rear, front] = vehicle.bodies;
  for (let f = 0; f < 240; f++) physics.step();
  const along = [Math.cos(slope), Math.sin(slope)],
    speed = body.linearVelocity[0] * along[0] + body.linearVelocity[1] * along[1];
  assert.ok(speed > 4, `${speed} m/s down the slope`);
  for (const wheel of [rear, front]) {
    assert.ok(Math.abs((wheel.angularVelocity * 0.3) / speed - 1) < 0.01, `rolls at ${wheel.angularVelocity} rad/s`);
    // The wheel stays on its line below the body: across the line within a millimetre.
    const [dx, dy] = [wheel.position[0] - body.position[0], wheel.position[1] - body.position[1]],
      r = body.rotation,
      across = Math.cos(r) * dx + Math.sin(r) * dy;
    assert.ok(Math.abs(Math.abs(across) - 0.7) < 1e-3, `${across} m across`);
  }
  physics.dispose();
});

test('a composite moves, turns and removes as one', () => {
  const physics = new Physics2D(null, { pixelsPerMeter: 1, gravity: [0, 0] }),
    group = stack(physics, {
      position: [0, 0],
      columns: 2,
      rows: 1,
      cell: [1, 1],
      body: () => ({ colliders: { shape: 'circle', radius: 0.4 } }),
    });
  assert.ok(group instanceof Composite2D);
  group.translate([1, 2]);
  at(group.bodies[0], [1, 2]);
  at(group.bodies[1], [2, 2]);
  group.rotate(Math.PI / 2);
  const [a, b] = group.bodies.map((body) => body.position);
  assert.ok(Math.abs(a[0] - 1.5) < 1e-6 && Math.abs(a[1] - 1.5) < 1e-6 && Math.abs(b[1] - 2.5) < 1e-6, `${a} ${b}`);
  assert.ok(Math.abs(group.bodies[0].rotation - Math.PI / 2) < 1e-6);
  const joined = chain(physics, group, { anchorA: [0.5, 0], anchorB: [-0.5, 0] });
  joined.remove();
  assert.ok(group.bodies.every((body) => body.isRemoved) && joined.joints.every((j) => j.isRemoved));
  physics.dispose();
});
