// What a contact's start carries (Box2D's hit events, Planck's world manifold, Matter's collision) and the sleep and wake
// events (Matter's sleepStart and sleepEnd).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics2D } from '../dist/index.js';

await Physics2D.load();
const g = 9.81;

test('a contact starts with its normal, its points and the speed the two closed at: a dropped ball hits at sqrt(2 g h)', () => {
  for (const ppm of [1, 50]) {
    const physics = new Physics2D(null, { pixelsPerMeter: ppm }),
      ground = physics.addBody(null, {
        type: 'fixed',
        position: [0, 1 * ppm],
        colliders: { shape: 'box', width: 10 * ppm, height: 0.2 * ppm },
      }),
      drop = 1,
      ball = physics.addBody(null, {
        position: [0, (0.9 - 0.1 - drop) * ppm],
        colliders: { shape: 'circle', radius: 0.1 * ppm },
      }),
      starts = [];
    physics.on('contactstart', (e) => starts.push(e));
    for (let f = 0; f < 60 && starts.length === 0; f++) physics.step();
    assert.equal(starts.length, 1);
    const [{ contact, colliderA, colliderB }] = starts;
    assert.ok(contact, 'a contact start carries its contact');
    // The contact begins within the 2 cm contact margin, a step or less before the ball lands: it closed at the speed
    // of its fall then, sqrt(2 g h) less up to g dt.
    const impact = Math.sqrt(2 * g * drop),
      speed = contact.approachSpeed / ppm;
    assert.ok(speed <= impact + 1e-3 && speed >= impact - g / 60 - 1e-3, `${ppm} px/m: ${speed} m/s against ${impact}`);
    const down = colliderA.body === ball ? 1 : -1;
    assert.ok(Math.abs(contact.normal[0]) < 1e-6 && Math.abs(contact.normal[1] - down) < 1e-6, `${contact.normal}`);
    assert.ok(contact.points.length >= 1 && Math.abs(contact.points[0].point[0]) < 1e-3 * ppm);
    assert.ok([colliderA.body, colliderB.body].includes(ground));
    // A contact read later reports the approach of its last step: resting, none.
    for (let f = 0; f < 120; f++) physics.step();
    assert.ok(physics.contactPair(ball.colliders[0], ground.colliders[0]).approachSpeed < 1e-3 * ppm);
    physics.dispose();
  }
});

test('a body that comes to rest raises sleep, and one woken raises wake, once each', () => {
  const physics = new Physics2D(null, { pixelsPerMeter: 1 });
  physics.addBody(null, { type: 'fixed', position: [0, 1], colliders: { shape: 'box', width: 10, height: 0.2 } });
  const box = physics.addBody(null, { position: [0, 0.6], colliders: { shape: 'box', width: 0.5, height: 0.5 } }),
    seen = [];
  const offSleep = physics.on('sleep', (e) => seen.push(['sleep', e.body])),
    offWake = physics.on('wake', (e) => seen.push(['wake', e.body]));
  for (let f = 0; f < 600 && seen.length === 0; f++) physics.step();
  assert.deepEqual(seen, [['sleep', box]]);
  assert.ok(box.sleeping);
  box.applyImpulse([0, -1]);
  physics.step();
  assert.deepEqual(seen, [
    ['sleep', box],
    ['wake', box],
  ]);
  // With no listener left for either, nothing is watched or raised.
  offSleep();
  offWake();
  for (let f = 0; f < 600; f++) physics.step();
  assert.ok(box.sleeping);
  assert.equal(seen.length, 2);
  physics.dispose();
});
