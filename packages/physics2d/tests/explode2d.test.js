// Box2D's explosion: a push of impulsePerLength times the width a shape shows the blast, in full within the radius and
// falling linearly over the falloff, away from the centre at the shape's nearest point.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics2D } from '../dist/index.js';

await Physics2D.load();

test('an explosion pushes each shape by impulsePerLength times the width it shows, falling linearly over the falloff', () => {
  for (const ppm of [1, 50]) {
    const physics = new Physics2D(null, { pixelsPerMeter: ppm, gravity: [0, 0] }),
      at = (x, y, collider) => physics.addBody(null, { position: [x * ppm, y * ppm], colliders: collider }),
      // A 0.5 by 2 box face on at 1 m: it shows 2 m. A disc of radius 0.25 at 1 m below: it shows 0.5 m.
      box = at(1.25, 0, { shape: 'box', width: 0.5 * ppm, height: 2 * ppm, mass: 4 }),
      disc = at(0, 1.25, { shape: 'circle', radius: 0.25 * ppm, mass: 1 }),
      // Halfway through the falloff (3 m to its near side, radius 2, falloff 2): half the push.
      far = at(-3.25, 0, { shape: 'circle', radius: 0.25 * ppm, mass: 1 }),
      // Out of reach.
      gone = at(0, -4.5, { shape: 'circle', radius: 0.25 * ppm, mass: 1 }),
      pushed = physics.explode({ position: [0, 0], radius: 2 * ppm, falloff: 2 * ppm, impulsePerLength: 3 });
    assert.equal(pushed.length, 3);
    const near = (got, want, what) =>
      assert.ok(
        Math.abs(got - want) < 1e-4 * Math.max(1, Math.abs(want)),
        `${ppm} px/m ${what}: ${got} against ${want}`,
      );
    near(box.linearVelocity[0] / ppm, (3 * 2) / 4, 'box');
    near(box.angularVelocity, 0, 'box spin (pushed through its face centre)');
    near(disc.linearVelocity[1] / ppm, 3 * 0.5, 'disc');
    near(far.linearVelocity[0] / ppm, -0.5 * 3 * 0.5, 'falloff');
    near(Math.hypot(...gone.linearVelocity), 0, 'out of reach');
    physics.dispose();
  }
});

test('an explosion inside a shape pushes it through its centre of mass, and the filter chooses what it pushes', () => {
  const physics = new Physics2D(null, { pixelsPerMeter: 1, gravity: [0, 0] }),
    box = physics.addBody(null, { position: [0.2, 0], colliders: { shape: 'box', width: 1, height: 1, mass: 1 } }),
    spared = physics.addBody(null, { position: [-1, 0], colliders: { shape: 'circle', radius: 0.25, mass: 1 } });
  physics.explode({
    position: [0, 0],
    radius: 2,
    impulsePerLength: 1,
    filter: { predicate: (body) => body !== spared },
  });
  // The centre sits inside the box: pushed along +x from it through the box's centre, which shows 1 m.
  assert.ok(
    Math.abs(box.linearVelocity[0] - 1) < 1e-5 && Math.abs(box.linearVelocity[1]) < 1e-6,
    `${box.linearVelocity}`,
  );
  assert.equal(Math.hypot(...spared.linearVelocity), 0);
  assert.throws(() => physics.explode({ position: [0, 0], radius: -1, impulsePerLength: 1 }), RangeError);
  physics.dispose();
});
