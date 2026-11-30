// The blast's field to the plants, end to end (scenes/fauld-dig.ts `fauldTreeFate`): the ground load of the two 1944
// releases (physics `groundLoad`, open field) read by the scene's lookup and judged by biomes `blastFate`. A tree where
// the peak dynamic pressure crosses its critical value falls, one just outside stands, and the crossing is where the
// physics field itself crosses it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BLAST_TREES, criticalBlast } from '@margoengine/biomes/view';
import { GROUND_LOAD_WORDS } from '@margoengine/physics/explosive';
import { fauldGroundLoad, fauldTreeFate } from '../dist/fauld-blast.js';

const flat = () => 0,
  // A line of 2 m cells running west from the first release (at x -40, z 10), away from the second.
  row = { origin: [-1500, 9], cell: 2, columns: 730, rows: 1 },
  /** The physics field's own peak dynamic pressure at (x, z): one cell centred there. */
  q = async (x, z) => (await fauldGroundLoad(flat, { origin: [x - 0.5, z - 0.5], cell: 1, columns: 1, rows: 1 }))[1];

/** The first point west of the release where `species` stands, scanning in 0.5 m steps. */
const edge = (fate, species) => {
  for (let x = -41; x > -1499; x -= 0.5) if (fate(x, 10, species, 1) === 'standing') return x;
  return undefined;
};

test('a tree where the blast crosses its critical pressure falls, and one just outside stands', async () => {
  const fate = await fauldTreeFate(flat, row);
  for (const [species, tree] of [
    ['oak', BLAST_TREES.oak],
    ['hedge-ash', BLAST_TREES.ash],
  ]) {
    const critical = criticalBlast(tree),
      x = edge(fate, species);
    assert.ok(x !== undefined && x < -100, `${species} falls near the release and stands somewhere on the line`);
    // One cell inside the edge falls the way its strength says; one cell outside stands.
    assert.equal(fate(x + 2, 10, species, 1), critical.fate);
    assert.equal(fate(x - 2, 10, species, 1), 'standing');
    // And the physics field there brackets the critical pressure: the scene reads the field, not a stand-in.
    assert.ok((await q(x + 2, 10)) > critical.pressure, `${species}: q inside its edge is above ${critical.pressure} Pa`);
    assert.ok((await q(x - 2, 10)) < critical.pressure, `${species}: q outside its edge is below ${critical.pressure} Pa`);
  }
  // Ash's root plate gives at a lower pressure than oak's stem breaks, so the ash's edge lies farther out.
  assert.ok(edge(fate, 'farm-wood/ash') < edge(fate, 'oak'));
});

test('species with no open strength data stand, and so does every tree off the load grid', async () => {
  const fate = await fauldTreeFate(flat, row);
  for (const species of ['hawthorn', 'blackthorn', 'birch', 'hedge-holly']) assert.equal(fate(-45, 10, species, 1), 'standing');
  assert.equal(fate(-45, 10, 'oak', 1), 'broken');
  assert.equal(fate(-45, 500, 'oak', 1), 'standing');
  assert.equal(fate(-1600, 10, 'hedge-ash', 1), 'standing');
});

test('the Fauld load grid publishes the dynamic pressure the fate reads', async () => {
  const load = await fauldGroundLoad(flat, row);
  assert.equal(load.length, row.columns * GROUND_LOAD_WORDS);
  // Peak dynamic pressure falls with distance from the release along the line.
  const at = (x) => load[Math.floor((x - row.origin[0]) / row.cell) * GROUND_LOAD_WORDS + 1];
  assert.ok(at(-100) > at(-400) && at(-400) > at(-1000) && at(-1000) > 0);
});
