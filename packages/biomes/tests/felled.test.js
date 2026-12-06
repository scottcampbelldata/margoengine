// Felled trees dropped through the 3D physics (`@margoengine/biomes/felled`): each comes to rest on the ground, its
// stump or the trees beside it, with nothing pressed into anything past the solver's contact tolerance; the limbs that
// strike the ground snap at the moment that breaks the species' green wood; a tree falls the way the blast blew; and
// the result is the same however often and in whatever order it is asked.
import assert from 'node:assert/strict';
import test from 'node:test';
import { excessImpulse, FELLED_STUMP, limbBreakingMoment, settleFelled } from '../dist/felled.js';

const ground = (x, z) => 0.03 * x + 0.5 * Math.sin(z / 7),
  // The stem's axis (the standing tree's up) after its turn.
  axis = ([x, y, z, w]) => [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
  oak = { height: 19, dbh: 0.54, mor: 61.6e6 },
  ash = { height: 25, dbh: 0.34, mor: 64.5e6 },
  // A stand of 12 trees 6 m apart, oaks snapped and ashes uprooted, falling into each other.
  stand = Array.from({ length: 12 }, (_, i) => ({
    id: i,
    base: [(i % 4) * 6, Math.floor(i / 4) * 6],
    fate: i % 2 ? 'uprooted' : 'broken',
    toward: 0.3 * (i % 3),
    ...(i % 2 ? ash : oak),
    impulse: excessImpulse(300, 1500, i % 2 ? 145 : 745),
  }));

// The solver's allowed penetration (0.2 mm) and the soft contacts' sink under trees lying on trees: a stand of them
// rests within a millimetre.
const TOLERANCE = 1e-3;

test('every felled tree comes to rest lying on the ground, its stump or another tree, pressed in no deeper than the contact tolerance', async () => {
  const poses = await settleFelled(stand, ground);
  assert.equal(poses.length, stand.length);
  for (const [i, p] of poses.entries()) {
    assert.equal(p.id, i);
    assert.ok(p.resting, `tree ${i} came to rest`);
    assert.ok(axis(p.rotation)[1] < 0.5, `tree ${i} lies down (its axis ${axis(p.rotation)[1].toFixed(2)} up)`);
    assert.ok(p.restsOn.length > 0, `tree ${i} rests on something`);
    assert.ok(p.restsOn.every((o) => o === 'ground' || o === 'stump' || (o !== i && poses.some((q) => q.id === o))));
    assert.ok(p.penetration <= TOLERANCE, `tree ${i} pressed in ${p.penetration} m`);
    assert.equal(p.limbs.length, 5);
  }
  // Some rest on their neighbours: the stand fell into itself.
  assert.ok(poses.some((p) => p.restsOn.some((o) => typeof o === 'number')));
});

test('the same felled trees come to rest the same, whatever order they come in; groups apart settle apart', async () => {
  const a = await settleFelled(stand, ground),
    b = await settleFelled([...stand].reverse(), ground);
  for (const p of a)
    assert.deepEqual(
      b.find((q) => q.id === p.id),
      p,
    );
  // A tree far off is its own group: alone or with the stand, it settles the same.
  const far = { id: 'far', base: [300, 0], fate: 'uprooted', toward: 1, ...ash },
    alone = (await settleFelled([far], ground))[0],
    beside = (await settleFelled([...stand, far], ground)).at(-1);
  assert.deepEqual(beside, alone);
});

test("limbs snap where they strike, at the species' green wood's breaking moment; a tree falls the way the blast blew", async () => {
  // (pi / 32) MOR d^3: a 0.136 m ash limb at 64.5 MPa holds 15.9 kN m.
  assert.ok(Math.abs(limbBreakingMoment(64.5e6, 0.136) - (Math.PI / 32) * 64.5e6 * 0.136 ** 3) < 1e-6);
  const tree = { id: 1, base: [0, 0], fate: 'broken', toward: 0.7, ...oak, impulse: 40 },
    [wood] = await settleFelled([tree], () => 0),
    [iron] = await settleFelled([{ ...tree, mor: 1e13 }], () => 0);
  assert.ok(
    wood.limbs.some((l) => l.broken),
    'some of its limbs snap on the ground',
  );
  assert.ok(
    wood.limbs.some((l) => !l.broken),
    'not every limb: those that do not strike hold',
  );
  assert.ok(
    iron.limbs.every((l) => !l.broken),
    'wood too strong to break keeps every limb',
  );
  // It lies the way the wind blew: its axis along toward, from its stump.
  const [x, , z] = axis(wood.rotation);
  assert.ok((x * Math.cos(0.7) + z * Math.sin(0.7)) / Math.hypot(x, z) > 0.8, `it lies along ${Math.atan2(z, x)}`);
  // A snapped stem fell from its stump: its foot no higher than the stump's top.
  assert.ok(wood.position[1] <= FELLED_STUMP + 0.5);
});

test('the push is the drag a tree did not resist; bad trees and options are refused', async () => {
  // A triangle pulse of 300 Pa s peaking at 1,200 Pa over a 745 Pa tree: 300 (1 - 745 / 1200)^2.
  assert.ok(Math.abs(excessImpulse(300, 1200, 745) - 300 * (1 - 745 / 1200) ** 2) < 1e-9);
  assert.equal(excessImpulse(300, 700, 745), 0);
  assert.throws(() => excessImpulse(-1, 1, 1), RangeError);
  assert.deepEqual(await settleFelled([], ground), []);
  const good = { id: 1, base: [0, 0], fate: 'broken', toward: 0, ...oak };
  for (const bad of [
    { ...good, height: 1 },
    { ...good, dbh: 0 },
    { ...good, fate: 'standing' },
    { ...good, mor: 0 },
    { ...good, impulse: -1 },
  ])
    await assert.rejects(settleFelled([bad], ground), RangeError);
  await assert.rejects(settleFelled([good], ground, { cell: 0 }), RangeError);
});

test('a tree the blast throws lands on the ground it is thrown over, however far: it never falls off the world', async () => {
  // Near the crater the drag beyond a tree's strength throws it: the ground is laid out to its ballistic range and the
  // fall lasts its flight. Before, a snapped oak given 3,000 Pa s flew off its patch and fell for ever.
  for (const impulse of [3000, 10000]) {
    const [p] = await settleFelled([{ id: 1, base: [0, 0], fate: 'broken', toward: 0, ...oak, impulse }], ground);
    assert.ok(p.resting && p.restsOn.includes('ground'), `thrown with ${impulse} Pa s, it rests on the ground`);
    assert.ok(p.position[1] > ground(p.position[0], p.position[2]) - 1, `and is not under it (${p.position})`);
    assert.ok(p.position[0] > 50, 'thrown downwind');
  }
});
