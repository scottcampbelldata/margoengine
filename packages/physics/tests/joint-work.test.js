// DYN-03 point 6 (docs/physics-parity-bar.md P3): what joints cost, as counts that are the same on every machine. The
// kernel solves each awake joint once a step (`counts.jointsSolved`), so the work grows with the joints and nothing else:
// a chain of 256 links does 256 times one link's, 64 chains do 64 times one chain's in 64 islands (the islands the
// worker threads split), a multibody's links are the same joints, and a chain that has gone to sleep costs nothing. In a
// pile of jointed bodies the contacts outnumber the joints, so joint rows are not where SIMD lanes would pay
// (docs/limits.md, "Joint work counts").
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';

await Physics.load();

/** A hanging chain of `n` hinged balls from a fixed post at x; as a multibody when `multi`. */
function chain(physics, n, x = 0, multi = false) {
  const post = physics.addBody(null, { type: 'fixed', position: [x, 0, 0], colliders: [] });
  const links = [];
  let prev = post;
  for (let i = 0; i < n; i++) {
    const body = physics.addBody(null, {
      position: [x, -(i + 1) * 0.2, 0],
      colliders: { shape: 'sphere', radius: 0.05, mass: 1 },
    });
    const joint = { type: 'revolute', axis: [0, 0, 1], anchorA: [0, i === 0 ? 0 : -0.1, 0], anchorB: [0, 0.1, 0] };
    if (multi) links.push({ body, joint });
    else physics.addJoint(prev, body, joint);
    prev = body;
  }
  if (multi) physics.addMultibody(post, links);
}

const counts = (make, options = {}, steps = 2) => {
  const physics = new Physics(null, options);
  make(physics);
  for (let i = 0; i < steps; i++) physics.step(1 / 60);
  const out = physics.counts;
  physics.dispose();
  return out;
};

test('joints cost one solve each a step: 1, 16 and 256 links, 64 chains in 64 islands, a multibody alike', () => {
  for (const n of [1, 16, 256]) {
    const c = counts((physics) => chain(physics, n));
    assert.equal(c.jointsSolved, n, `${n} links`);
    assert.equal(c.awake, n);
    assert.equal(c.islands, 1);
    assert.equal(c.pairsSolved, 0, 'jointed neighbours do not collide');
  }
  const one = counts((physics) => chain(physics, 8));
  const many = counts((physics) => {
    for (let r = 0; r < 64; r++) chain(physics, 8, r * 0.5);
  });
  for (const key of ['awake', 'islands', 'jointsSolved']) assert.equal(many[key], 64 * one[key], key);
  assert.equal(many.islands, 64, 'each chain an island of its own, for the threads to split');
  assert.deepEqual(
    counts((physics) => chain(physics, 16, 0, true)),
    counts((physics) => chain(physics, 16)),
    'a multibody chain counts as the chain',
  );
  assert.deepEqual(
    counts((physics) => chain(physics, 16)),
    counts((physics) => chain(physics, 16)),
    'the same counts twice',
  );
});

test('a chain at rest goes to sleep and its joints then cost nothing', () => {
  const physics = new Physics(null, { gravity: [0, 0, 0] });
  chain(physics, 8);
  physics.step(1 / 60);
  assert.equal(physics.counts.jointsSolved, 8);
  let steps = 1;
  while (physics.counts.awake > 0 && steps < 600) {
    physics.step(1 / 60);
    steps++;
  }
  assert.ok(steps < 600, 'the chain sleeps');
  assert.equal(physics.counts.jointsSolved, 0);
  physics.dispose();
});

test('in a pile of jointed bodies the contact points outnumber the joints', () => {
  // 16 chains of 8 capsules joined by ball joints (112 joints), dropped onto a floor: after 40 steps they lie in a pile.
  const c = counts(
    (physics) => {
      physics.addBody(null, {
        type: 'fixed',
        position: [0, -0.5, 0],
        colliders: { shape: 'box', halfExtents: [20, 0.5, 20] },
      });
      for (let r = 0; r < 16; r++) {
        let prev = null;
        for (let i = 0; i < 8; i++) {
          const body = physics.addBody(null, {
            position: [i * 0.3 - 1, 0.1 + 0.25 * r, (r % 4) * 0.4 - 0.6],
            rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
            colliders: { shape: 'capsule', radius: 0.1, halfHeight: 0.05, mass: 3 },
          });
          if (prev) physics.addJoint(prev, body, { type: 'spherical', anchorA: [0, -0.15, 0], anchorB: [0, 0.15, 0] });
          prev = body;
        }
      }
    },
    {},
    40,
  );
  assert.equal(c.awake, 128);
  assert.equal(c.jointsSolved, 112);
  // A ball joint is three rows and a contact point three (a normal and two friction), so more points is more rows.
  assert.ok(c.contactsSolved > c.jointsSolved, `contact points ${c.contactsSolved}, joints ${c.jointsSolved}`);
});
