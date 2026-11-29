// Directing a cloth for film (SOFT-01 point 7): `body.cue({at, gust | pull | tear})` places a gust through the faces' own air
// loads, a hand's pull and a tear at a time and place on the soft world's clock (src/soft-direct.ts). Each lands on its step,
// moves nothing before it, keeps the physics' own momentum accounting, and replays bit for bit after a snapshot.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { SoftBodies, SoftBodyDesc } from '../dist/soft.js';

await Physics.load();

const world = async (gravity = [0, 0, 0]) => {
  const physics = new Physics(null, { gravity, fixedTimestep: 1 / 60 });
  const soft = await SoftBodies.attach(physics);
  // A 1 m sheet of 11 by 11 particles in the x-y plane (its faces look along z).
  const cloth = soft.create(SoftBodyDesc.cloth([-0.5, 1, 0], [0.1, 0, 0], [0, 0.1, 0], 11, 11));
  return { physics, soft, cloth };
};
const momentum = (body) => {
  const v = body.particleVelocities(),
    m = body.masses,
    p = [0, 0, 0];
  for (let i = 0; i < m.length; i++) for (let k = 0; k < 3; k++) p[k] += m[i] * v[3 * i + k];
  return p;
};

test('a gust blows only from its time, only where it is placed, and pushes the sheet along itself', async () => {
  const { physics, cloth } = await world();
  cloth.cue({ at: 0.25, gust: { center: [0, 1.5, 0], radius: 2, velocity: [0, 0, 6], duration: 0.5 } });
  for (let i = 0; i < 15; i++) physics.step();
  // Before it only the sheet's own float32 rounding moves it (1e-11 N s).
  assert.ok(Math.hypot(...momentum(cloth)) < 1e-9, `nothing moves before the gust: ${momentum(cloth)}`);
  for (let i = 0; i < 30; i++) physics.step();
  const [px, py, pz] = momentum(cloth);
  // A sheet square to the gust takes a normal force: along the gust, and across it only as far as the sheet billows out of
  // square (its triangles' diagonals all lean one way, so the billow is not mirror symmetric).
  assert.ok(pz > 1e-3, `the gust pushed the sheet downwind: ${pz} N s`);
  assert.ok(Math.abs(px) < 0.02 * pz && Math.abs(py) < 0.02 * pz, `and hardly across: ${px}, ${py} of ${pz}`);
  // A gust placed away from the sheet does nothing to it.
  const far = await world();
  far.cloth.cue({ at: 0, gust: { center: [10, 0, 0], radius: 1, velocity: [0, 0, 6], duration: 0.5 } });
  for (let i = 0; i < 30; i++) far.physics.step();
  assert.ok(Math.hypot(...momentum(far.cloth)) < 1e-9, 'a gust out of reach does nothing');
});

test('a pull moves its particles by its offset over its duration, then lets them go at the speed they moved', async () => {
  const { physics, cloth } = await world();
  const corner = 0,
    start = Array.from(cloth.particlePositions().slice(0, 3));
  cloth.cue({ at: 0, pull: { particles: [corner], offset: [0, 0, 0.3], duration: 0.5 } });
  for (let i = 0; i < 30; i++) physics.step();
  const p = cloth.particlePositions();
  for (let k = 0; k < 3; k++)
    assert.ok(Math.abs(p[k] - (start[k] + [0, 0, 0.3][k])) < 1e-6, `the corner went by the offset: ${p[k]}`);
  assert.ok(cloth.isParticlePinned(corner), 'held while pulled');
  physics.step();
  assert.ok(!cloth.isParticlePinned(corner), 'let go when the pull ends');
  // Held: it stays pinned where the pull left it.
  const held = await world();
  held.cloth.cue({ at: 0, pull: { particles: [corner], offset: [0, 0, 0.3], duration: 0.5, hold: true } });
  for (let i = 0; i < 40; i++) held.physics.step();
  assert.ok(held.cloth.isParticlePinned(corner));
});

test('a tear parts every edge round its point at its time, and the tear listeners hear it', async () => {
  const { physics, soft, cloth } = await world([0, -9.81, 0]);
  cloth.setParticlePinned(0, true).setParticlePinned(10, true);
  const heard = [];
  soft.onTear((event) => heard.push({ time: soft.time, edges: event.edges.length }));
  cloth.cue({ at: 0.5, tear: { point: [0, 1.5, 0], radius: 0.12 } });
  // Its step is the one that begins at 0.5 s, the 31st.
  for (let i = 0; i < 30; i++) physics.step();
  assert.equal(heard.length, 0, 'no tear before its time');
  physics.step();
  assert.equal(heard.length, 1, 'the tear lands on its step');
  assert.ok(heard[0].edges > 4, `edges round the point parted: ${heard[0].edges}`);
});

test('gusts and pulls replay bit for bit after a snapshot and restore', async () => {
  const { physics, soft, cloth } = await world([0, -9.81, 0]);
  cloth.setParticlePinned(0, true);
  cloth.cue({ at: 0.1, gust: { center: [0, 1, 0], radius: 1, velocity: [2, 0, 5], duration: 0.6 } });
  cloth.cue({ at: 0.2, pull: { particles: [10], offset: [0.2, 0.1, 0], duration: 0.3 } });
  for (let i = 0; i < 12; i++) physics.step();
  const saved = soft.takeSnapshot();
  for (let i = 0; i < 40; i++) physics.step();
  const expected = soft.hash();
  soft.restoreSnapshot(saved);
  for (let i = 0; i < 40; i++) physics.step();
  assert.equal(soft.hash(), expected);
});

test('gusts, pulls and tears out of range are coded MargoErrors naming the fix', async () => {
  const { cloth } = await world();
  const refused = (fn, pattern) => assert.throws(fn, (e) => e.code === 'unsupported' && pattern.test(e.message));
  refused(
    () => cloth.cue({ at: 1, gust: { center: [0, 0, 0], radius: 0, velocity: [1, 0, 0], duration: 1 } }),
    /radius/,
  );
  refused(
    () => cloth.cue({ at: 1, gust: { center: [0, 0, 0], radius: 1, velocity: [1, 0, 0], duration: -1 } }),
    /duration/,
  );
  refused(() => cloth.cue({ at: 1, pull: { particles: [500], offset: [0, 0, 1], duration: 1 } }), /indices/);
  refused(
    () => cloth.cue({ at: 1, pull: { particles: [0], offset: [0, Number.NaN, 1], duration: 1 } }),
    /three finite/,
  );
  refused(() => cloth.cue({ at: 1, tear: { point: [0, 0, 0], radius: 0 } }), /radius/);
});
