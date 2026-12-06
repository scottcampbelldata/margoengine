// The Central Alps subalpine preset (`alps-subalpine`, `alpsWorld`) and its placement graph (`alpsSubalpineGraph`):
// species by elevation and the thermal tree line, glades between clumps, no upright tree in an avalanche track.
import test from 'node:test';
import assert from 'node:assert/strict';
import { defineBiome } from '../dist/index.js';
import { evaluateGraph } from '../dist/graph.js';
import { alpsPresets, alpsWorld, presets } from '../dist/presets.js';
import { alpsSubalpineGraph } from '../dist/treeline.js';

// A 64 x 64 tile at one height (m), slope (degrees), curvature (1/m) and thermal tree line margin (K).
function tile(height, { slope = 15, curvature = 0, margin = 2, x = 0 } = {}) {
  const cells = 64,
    layers = {
      height: height * 1000,
      slope: Math.round(Math.tan((slope * Math.PI) / 180) * 256),
      curvature: curvature * 10000,
      treeline: margin * 100,
    };
  return {
    x,
    z: 0,
    cells,
    resolution: 4,
    layer: (name) => ({ data: new Int32Array(cells * cells).fill(layers[name]) }),
  };
}
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length / 255;

test('alps-subalpine places its species by elevation as the bands specify', () => {
  const graph = alpsSubalpineGraph({ treeline: 2250, seed: 3 }),
    at = (node, h, o) => mean(evaluateGraph(graph, node, tile(h, o)));
  assert.deepEqual(Object.values(graph.outputs).sort(), [
    'high-spruce',
    'larch',
    'mountain-pine',
    'spruce',
    'stone-pine',
  ]);
  // Montane spruce forest low, gone near the tree line.
  assert.ok(at('spruce', 1400) > 0.4);
  assert.equal(at('spruce', 2150), 0);
  // The high spruce and the larch-stone pine belt below the tree line; no stone pine in the montane forest.
  assert.ok(at('high-spruce', 1850) > 0.4 && at('high-spruce', 1300) === 0);
  assert.ok(at('larch', 1900, { margin: 4 }) > 0.4 && at('stone-pine', 2100) > 0.4);
  assert.equal(at('stone-pine', 1500), 0);
  // Above the tree line only mountain pine, and none in the montane forest away from avalanche tracks.
  for (const node of ['spruce', 'high-spruce', 'larch', 'stone-pine']) assert.equal(at(node, 2500), 0, node);
  assert.ok(at('mountain-pine', 2400) > 0.9);
  assert.equal(at('mountain-pine', 1900), 0);
  assert.equal(at('mountain-pine', 2750), 0);
  // The tree line moves the bands.
  const higher = alpsSubalpineGraph({ treeline: 2450, seed: 3 });
  assert.ok(mean(evaluateGraph(higher, 'stone-pine', tile(2400))) > 0.4 && at('stone-pine', 2400) === 0);
});

test('alps-subalpine: aspect through the thermal tree line, glades between clumps, avalanche tracks without trees', () => {
  const graph = alpsSubalpineGraph({ treeline: 2250, seed: 3 }),
    grid = (node, h, o) => evaluateGraph(graph, node, tile(h, o));
  // Past the thermal tree line (a cold, shaded slope at the same height) no tree stands.
  assert.equal(mean(grid('stone-pine', 2100, { margin: -1 })), 0);
  // At the same height a warm, sunny slope (margin 4 K) carries more larch and less stone pine than a cool one (1 K).
  assert.ok(mean(grid('larch', 2000, { margin: 4 })) > 1.4 * mean(grid('larch', 2000, { margin: 1 })));
  assert.ok(mean(grid('stone-pine', 2000, { margin: 1 })) > 1.4 * mean(grid('stone-pine', 2000, { margin: 4 })));
  // Clumps and glades: inside one band some cells are full and some empty.
  const g = grid('spruce', 1400);
  assert.ok(g.some((v) => v === 0) && g.some((v) => v > 200), 'glades and groups');
  // An avalanche track (a 38 degree concave gully) carries mountain pine and no upright tree.
  const track = { slope: 38, curvature: -0.02 };
  // (under 1 percent: the track's slope and curvature bands feather).
  for (const node of ['spruce', 'high-spruce', 'larch', 'stone-pine'])
    assert.ok(mean(grid(node, 1900, track)) < 0.01, node);
  assert.ok(mean(grid('mountain-pine', 1900, track)) > 0.9);
  // A steep but convex rib is no track: its forest stands.
  assert.ok(mean(grid('larch', 1900, { slope: 38, curvature: 0.02 })) > 0.3);
  // Same options, same masks; another seed, other clumps.
  assert.deepEqual(evaluateGraph(alpsSubalpineGraph({ seed: 3 }), 'spruce', tile(1400)), g);
  assert.notDeepEqual(evaluateGraph(alpsSubalpineGraph({ seed: 4 }), 'spruce', tile(1400)), g);
  assert.throws(() => alpsSubalpineGraph({ treeline: 800 }), RangeError);
  assert.throws(() => alpsSubalpineGraph({ biome: 'Bad Id' }), RangeError);
});

test('the alps-subalpine preset is a valid biome of the Alps conifer meshes, in alpsWorld under the alpine preset', () => {
  const biome = alpsPresets['alps-subalpine'];
  assert.equal(defineBiome(biome).id, 'alps-subalpine');
  assert.ok(Object.isFrozen(biome));
  const meshes = biome.plants.map((p) => p.mesh);
  for (const key of [
    'procedural:norway-spruce/mature',
    'procedural:norway-spruce-high/mature',
    'procedural:european-larch/mature',
    'procedural:swiss-stone-pine/mature',
    'procedural:mountain-pine/mature',
  ])
    assert.ok(meshes.includes(key), key);
  // Every species the graph selects is in the preset.
  const ids = new Set(biome.plants.map((p) => `alps-subalpine/${p.id}`));
  for (const selector of Object.keys(alpsSubalpineGraph().outputs)) assert.ok(ids.has(selector), selector);
  assert.deepEqual(alpsWorld.biomes, [biome, presets.alpine]);
  assert.equal(alpsWorld.climate.latitude, 46.5);
});
