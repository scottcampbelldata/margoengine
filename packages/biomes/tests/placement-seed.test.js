// KB-BIOMES-STANDSEED1: a placement seed restocks a world's plants on the same ground. Only the world seed reseeded a
// stand, and with it the relief, biomes and stand mosaic, so no shot could measure how much its own stand varies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BiomeWorld, defineBiome } from '../dist/index.js';
import { BiomePlacement } from '../dist/placement.js';

const biomes = [
  defineBiome({
    id: 'stand',
    climate: {},
    ground: [{ material: 'grass' }],
    plants: [{ id: 'fir', mesh: 'procedural:shrub', density: 400, radius: 1.2, stands: { scale: 50, cover: 0.5 } }],
  }),
];
const flat = (seed) =>
  BiomeWorld.create({
    workers: 0,
    seed,
    size: [256, 256],
    height: { field: () => 100 },
    climate: { coldAir: 0 },
    biomes,
  });

async function points(world, options) {
  const p = BiomePlacement.attach(world, options),
    t = await p.tile(0, 0),
    out = [];
  t.forEachInstance((i) => out.push([i.x, i.z, i.yaw, i.scale]));
  p.dispose();
  return { out, bytes: [...t.instances] };
}

// The share of `b`'s plants with none of `a`'s within `r` metres: those in a stand `a` does not have.
function strays(a, b, r = 6) {
  let n = 0;
  for (const [x, z] of b) if (!a.some(([u, w]) => (u - x) ** 2 + (w - z) ** 2 < r * r)) n++;
  return n / b.length;
}

test('a placement seed restocks the stands: other plants in the same stands, the default the world seed', async () => {
  const world = await flat(7),
    base = await points(world),
    same = await points(world, { seed: 7 }),
    other = await points(world, { seed: 8 });
  assert.deepEqual(same.bytes, base.bytes, 'the default seed is the world seed');
  assert.ok(base.out.length > 200, `${base.out.length} plants`);
  assert.notDeepEqual(other.bytes, base.bytes, 'another seed stands other plants');
  // The stand mosaic stays the world's: restocked plants stand in the same stands, where another world's do not.
  const moved = await points(await flat(8)),
    restocked = strays(base.out, other.out),
    reworld = strays(base.out, moved.out);
  assert.ok(restocked < 0.05, `restocked strays ${restocked}`);
  assert.ok(reworld > 4 * restocked + 0.05, `another world's strays ${reworld} against ${restocked}`);
  world.dispose();
});

test('a placement seed must be a u32', async () => {
  const world = await flat(7);
  for (const seed of [-1, 1.5, 2 ** 32]) assert.throws(() => BiomePlacement.attach(world, { seed }), RangeError);
  world.dispose();
});
