// Conifer stands from a cover map (@margoengine/biomes/conifer-stands; KB-LOOK-HEROTREE1, engine first): the plans are
// the ones Last Train computed in its own file before the move, the Alps shares are its formula over the graph, and a
// project with nothing of a film (a made-up forest mask) gets its trees where its cover is, the edge trees open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALPS_STAND_SPECIES, alpsStandShares, coniferStandPlans } from '../dist/conifer-stands.js';
import { BiomeWorld } from '../dist/index.js';
import { alpsWorld } from '../dist/presets.js';
import { alpsSubalpineGraph } from '../dist/treeline.js';
import { evaluateGraph } from '../dist/graph.js';
import { opennessBands, standOpenness } from '../../procedural/dist/conifers.js';
import { scatterPlacements } from '../../scatter/dist/place.js';

// A made-up forest: 96 x 96 cells of 4 m, a closed block with a clearing in it and open ground to its west.
const W = 96,
  cover = {
    data: new Uint8Array(W * W).map((_, k) => {
      const x = k % W,
        z = Math.floor(k / W);
      return x < 20 || Math.hypot(x - 60, z - 48) < 8 ? 0 : 200 + ((x * 7 + z * 13) % 55);
    }),
    width: W,
    height: W,
    bounds: [-192, -192, 192, 192],
  };
const STANDS = [
  { species: 'norway-spruce', ages: [{ age: 'mature', share: 0.55, clumps: { size: 38, cover: 0.72 } }, { age: 'pole', share: 0.45, scale: [0.8, 1.25] }] },
  { species: 'silver-fir', ages: [{ age: 'mature', share: 1 }] },
];

// Last Train's own planting before the move (examples/showcase-films/last-train.js, 5c61c9c2ca), kept as the oracle.
function filmPlans(density, weighOf, candidatesAt) {
  const openness = standOpenness(density, W, W, { cell: (cover.bounds[2] - cover.bounds[0]) / W }),
    OPEN = [0, 0.5, 1],
    out = [];
  STANDS.forEach(({ species, ages }, k) => {
    const weigh = weighOf[species],
      raw = new Float32Array(density.length);
    let peak = 1;
    for (let c = 0; c < density.length; c++) {
      raw[c] = (density[c] * weigh[c]) / 255;
      peak = Math.max(peak, raw[c]);
    }
    const data = new Uint8Array(density.length);
    for (let c = 0; c < density.length; c++) data[c] = Math.round((raw[c] * 255) / peak);
    const candidates = (candidatesAt * peak) / 255;
    ages.forEach(({ age, share }, a) =>
      opennessBands(data, openness, OPEN).maps.forEach((band, b) => {
        const count = Math.round(candidates * share);
        if (count < 1) return;
        out.push({ species, age, open: OPEN[b], density: band, count, meshSeed: 300 + k * 7 + a, scatterSeed: 4471 + k * 131 + a * 17 + b * 7919 });
      }),
    );
  });
  return out;
}

test('the plans are the ones the film computed before the move: same bands, counts and seeds', async () => {
  const shares = {
      'norway-spruce': Float64Array.from({ length: W * W }, (_, k) => (255 * ((k * 37) % 101)) / 100),
      'silver-fir': Float64Array.from({ length: W * W }, (_, k) => 255 - (255 * ((k * 37) % 101)) / 100),
    },
    plans = await coniferStandPlans(cover, shares, STANDS, { candidates: 90000 }),
    oracle = filmPlans(cover.data, shares, 90000);
  assert.equal(plans.length, oracle.length);
  plans.forEach((p, i) => {
    const o = oracle[i];
    for (const key of ['species', 'age', 'open', 'count', 'meshSeed', 'scatterSeed']) assert.equal(p[key], o[key], `${i} ${key}`);
    assert.deepEqual([...p.density], [...o.density], `${i}: density band`);
  });
});

test("the Alps shares are the film's formula over the alps-subalpine graph", async () => {
  const height = (x, z) => 1500 + 0.4 * x + 0.2 * z + 30 * Math.sin(x / 90),
    world = await BiomeWorld.create({
      height: { field: height },
      origin: [0, 0],
      size: [512, 512],
      climate: alpsWorld.climate,
      biomes: alpsWorld.biomes,
      tileSize: 512,
      resolution: 4,
      regionResolution: 64,
      backend: 'cpu',
      workers: false,
    });
  const graph = alpsSubalpineGraph({ seed: 46 }),
    shares = await alpsStandShares(world, graph, { width: 128, height: 128 }),
    tile = await world.tile(0, 0, { layers: ['height', 'slope', 'curvature', 'treeline'] }),
    out = (name) => evaluateGraph(graph, name, tile);
  world[Symbol.dispose]?.();
  // The film's formula (5c61c9c2ca), cell by cell.
  const o = Object.fromEntries(['spruce-band', 'high-band', 'larch-band', 'pine-band', 'warm-weight', 'cool-weight', 'mountain-pine'].map((n) => [n, out(n)]));
  let any = 0;
  for (let k = 0; k < 128 * 128; k++) {
    const w = (n) => o[n][k] / 255,
      cool = Math.max(0, (w('cool-weight') - 0.55) / 0.45),
      RAW = [w('spruce-band') * (1 - 0.45 * cool), w('spruce-band') * 0.45 * cool, w('high-band'), w('larch-band') * w('warm-weight'), w('pine-band') * w('cool-weight'), w('mountain-pine')];
    let sum = 0;
    for (const r of RAW) sum += r;
    ALPS_STAND_SPECIES.forEach((s, i) => assert.equal(shares[s][k], sum > 0 ? (255 * RAW[i]) / sum : 0, `${s} at ${k}`));
    if (sum > 0) any++;
  }
  assert.ok(any > 1000, `${any} cells hold trees`);
});

test('a made-up forest with nothing of a film: trees where the cover is, the edge trees grown open', async () => {
  const shares = { 'norway-spruce': new Float64Array(W * W).fill(255) },
    plans = await coniferStandPlans(cover, shares, [{ species: 'norway-spruce', ages: [{ age: 'mature', share: 1 }] }], {
      candidates: 40000,
    }),
    area = [cover.bounds[2] - cover.bounds[0], cover.bounds[3] - cover.bounds[1]],
    at = (x, z) => cover.data[Math.floor((z + 192) / 4) * W + Math.floor((x + 192) / 4)];
  assert.deepEqual(plans.map((p) => p.open), [0, 0.5, 1]);
  const trees = plans.map((p) =>
    scatterPlacements(
      { count: p.count, area, center: [0, 0, 0], bounds: cover.bounds, seed: p.scatterSeed, scale: p.scale },
      { densityMap: { data: p.density, width: W, height: W } },
    ).transforms,
  );
  for (const t of trees)
    for (let k = 0; k < t.length; k += 16) assert.ok(at(t[k + 12], t[k + 14]) > 0, `a tree off the cover at ${t[k + 12]}, ${t[k + 14]}`);
  // Open-grown trees stand at the forest edge and round the clearing; closed-stand trees deep inside.
  const meanEdge = (t) => {
    let d = 0;
    for (let k = 0; k < t.length; k += 16) d += Math.min(t[k + 12] + 192 - 80, Math.abs(Math.hypot(t[k + 12] - 50, t[k + 14] - 0) - 32));
    return d / (t.length / 16);
  };
  assert.ok(trees[0].length > 0 && trees[2].length > 0);
  assert.ok(meanEdge(trees[2]) < meanEdge(trees[0]), `open trees nearer the edges: ${meanEdge(trees[2])} against ${meanEdge(trees[0])}`);
  await assert.rejects(coniferStandPlans({ ...cover, width: 3 }, shares, [], { candidates: 1 }), RangeError);
});

// KB-BIOMES-HEROREACH1: the CPU placement that finds a stand's heroes took the stand's options without its meshes'
// reach, so every stand with exclusions or paths (the line, the station) threw "exclusions and paths need the Scatter
// reach" and the Last Train page never finished loading (draft-02's bake, 2026-12-02). Both placements now take their
// options from standPlacementOptions.
import { standPlacementOptions } from '../dist/conifer-stands.js';

test('a stand near the line places on the CPU with the same options and reach as its GPU scatter', () => {
  const o = { count: 40, area: [100, 100], seed: 3, maxSlope: 90, exclusions: [[-5, -5, 5, 5]] };
  assert.throws(() => scatterPlacements(o, { height: () => 0 }), /need the Scatter reach/);
  const placed = standPlacementOptions(o, 4.5);
  assert.equal(placed.reach, 4.5);
  assert.equal(placed.exclusions, o.exclusions);
  const { transforms } = scatterPlacements(placed, { height: () => 0 });
  assert.ok(transforms.length > 0 && transforms.length % 16 === 0);
  for (let i = 0; i < transforms.length; i += 16) assert.ok(Math.abs(transforms[i + 12]) >= 5 || Math.abs(transforms[i + 14]) >= 5, 'no tree inside the exclusion');
  assert.throws(() => standPlacementOptions(o, 0), /reach must be above 0/);
});

// KB-LOOK-HEROBUDGET1: draft 02's chapter 6 page ran out of memory ("Array buffer allocation failed") making every tree
// its lenses passed a hero. Heroes are spent nearest the lens first within a geometry budget, never past it.
import { heroGeometryBytes, matrixQuaternion, spendNearestFirst } from '../dist/conifer-stands.js';
test('a hero budget is spent nearest first and never exceeded', () => {
  let seed = 7;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let round = 0; round < 50; round++) {
    const items = Array.from({ length: 40 }, (_, i) => ({ nearest: random() * 30, size: Math.floor(random() * 1000), i })),
      budget = Math.floor(random() * 8000),
      costed = [],
      kept = spendNearestFirst(items, budget, (item) => (costed.push(item.nearest), { cost: item.size }));
    assert.ok(kept.reduce((s, k) => s + k.cost, 0) <= budget);
    assert.deepEqual(costed, [...costed].sort((a, b) => a - b), 'costed nearest first');
    // Nothing dropped would have fitted in what was left when it came.
    let spent = 0;
    for (const item of [...items].sort((a, b) => a.nearest - b.nearest)) {
      const was = kept.find((k) => k.item === item);
      if (was) spent += item.size;
      else assert.ok(spent + item.size > budget);
    }
  }
  assert.equal(spendNearestFirst([{ nearest: 1 }, { nearest: 2 }], Infinity, () => ({ cost: 5 }), 1).length, 1);
  assert.throws(() => spendNearestFirst([], -1, () => ({ cost: 0 })), /budget must be 0 or more/);
  assert.equal(heroGeometryBytes({ positions: new Float32Array(9), indices: new Uint32Array(3) }), 3 * 24 + 12);
});

test('a hero is placed by its instance transform: the quaternion of a scaled rotation', () => {
  const a = 1.1, sc = 1.3, c = Math.cos(a), s = Math.sin(a);
  // Column-major: a rotation by `a` about y, scaled by `sc`.
  const m = [c * sc, 0, -s * sc, 0, 0, sc, 0, 0, s * sc, 0, c * sc, 0, 4, 5, 6, 1];
  const q = matrixQuaternion(m, sc);
  assert.ok(Math.abs(q[1] - Math.sin(a / 2)) < 1e-6 && Math.abs(q[3] - Math.cos(a / 2)) < 1e-6 && Math.abs(q[0]) < 1e-9 && Math.abs(q[2]) < 1e-9, `${q}`);
  const flip = matrixQuaternion([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1], 1);
  assert.ok(Math.abs(Math.abs(flip[1]) - 1) < 1e-9, `${flip}`);
});

// Criterion 9: a hero placed by its mesh's position, rotation and scale stands where the old world-space copy of its
// geometry did (the scatter's instance transform applied to every vertex), for the CPU placement's own transforms.
test('a hero placed by position, quaternion and scale matches its instance transform', () => {
  const { transforms } = scatterPlacements({ count: 200, area: [100, 100], seed: 5, scale: [0.7, 1.3], alignToGround: 0.6 }, { height: (x, z) => 0.3 * x + 0.1 * z });
  const rotate = ([x, y, z, w], [a, b, c]) => {
    const tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a);
    return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
  };
  for (let k = 0; k < transforms.length; k += 16 * 20) {
    const m = transforms.subarray(k, k + 16), sc = Math.hypot(m[0], m[1], m[2]), q = matrixQuaternion(m, sc);
    for (const v of [[1, 0, 0], [0, 2, 0], [0.3, -0.4, 1.5]]) {
      const byMatrix = [0, 1, 2].map((i) => m[i] * v[0] + m[4 + i] * v[1] + m[8 + i] * v[2] + m[12 + i]),
        byMesh = rotate(q, v.map((c) => c * sc)).map((c, i) => c + m[12 + i]);
      for (let i = 0; i < 3; i++) assert.ok(Math.abs(byMatrix[i] - byMesh[i]) < 1e-4, `${byMatrix} vs ${byMesh}`);
    }
  }
});

// Film contact coverage section 5: a hero's meshes carry the package's ground claim from the placement that rooted
// them, in mesh-local coordinates: the ring on the ground line at the stem's butt, the embed the scatter's sink.
test('a hero ground claim rings the butt on the placement ground line, as deep as the sink', async () => {
  const { heroGroundClaim } = await import('../dist/conifer-stands.js');
  const placed = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 10, 99.7, -4, 1];
  const { ring, embed } = heroGroundClaim(placed, 100, 0.3);
  assert.ok(Math.abs(embed - 0.3) < 1e-9);
  assert.equal(ring.length, 24);
  for (let k = 0; k < 24; k += 3) {
    assert.ok(Math.abs(Math.hypot(ring[k], ring[k + 2]) - 0.3) < 1e-12);
    // Local y times the scale, plus the placement's y, is the ground.
    assert.ok(Math.abs(ring[k + 1] * 2 + placed[13] - 100) < 1e-9);
  }
  assert.equal(heroGroundClaim(placed, 99.7, 0.3).embed, 0.005, 'no sink still claims a 5 mm band');
  assert.throws(() => heroGroundClaim(placed, Number.NaN, 0.3), RangeError);
});
