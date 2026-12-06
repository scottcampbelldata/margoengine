// The track kit: buildTrack places a library sleeper on every generated one (state by its seeded condition, scaled to
// the era's sleeper), and placeTrackKit draws them as instances of the parts' models in place of the generated sleepers.
import assert from 'node:assert/strict';
import test from 'node:test';
import { railTrack } from '@margoengine/physics/rail';
import { Engine, TransformStore } from '../../core/dist/extension.js';
import { buildTrack, readTrackKit, TRACK_ERAS } from '../dist/track.js';
import { placeTrackKit } from '../dist/track-kit.js';

const route = railTrack(
  Array.from({ length: 21 }, (_, i) => ({
    centre: [Math.sin(i / 40) * 200, i * 0.05, 200 - Math.cos(i / 40) * 200],
    cant: 0.03,
  })),
);
const era = 'us-1880-standard-light';
// Hewn sleepers of the kit's shape: 2.4 m by 0.2 m, their rail seats 0.17 m up.
const part = (state, v) => ({
  id: `track.sleeper.hewn-timber-${state}-v0${v}.${era}`,
  family: 'sleeper',
  era,
  state,
  footprint: { min: [-1.2, 0, -0.1], max: [1.2, 0.18, 0.1] },
  sockets: { 'rail-seat-left': { position: [-0.75, 0.17, 0] } },
});
const kit = ['new', 'worn', 'cracked', 'rotted'].flatMap((s) => [part(s, 1), part(s, 2)]);

test('buildTrack places one library sleeper per sleeper, by state and seed, its bearing face on the bed and its seats at the top', () => {
  const b = buildTrack(route, { era, to: 40, kit: [...kit, { ...part('new', 3), era: 'eu-1920-bullhead' }] });
  const n = b.kit.reduce((s, p) => s + p.matrices.length / 16, 0);
  assert.equal(n, b.sleepers.length, 'every sleeper has a part');
  assert.ok(
    b.kit.every((p) => !p.part.includes('v03')),
    'parts of another era are ignored',
  );
  const states = new Set(b.kit.map((p) => p.part.split('-')[2]));
  assert.ok(states.size >= 2, `the seeded conditions pick more than one state (${[...states]})`);
  const e = TRACK_ERAS[era];
  for (const p of b.kit)
    for (let i = 0; i < p.matrices.length; i += 16) {
      const m = p.matrices.subarray(i, i + 16);
      const len = (k) => Math.hypot(m[k], m[k + 1], m[k + 2]);
      assert.ok(Math.abs(len(0) * 2.4 - e.sleeper.length.value) < 1e-4, 'scaled to the era length');
      assert.ok(Math.abs(len(8) * 0.2 - e.sleeper.width.value) < 1e-4, 'and width');
      assert.ok(
        Math.abs(len(4) * 0.17 - (b.section.bed - b.section.sleeperTop - 0.001)) < 1e-4,
        'seats at the sleeper top',
      );
    }
  assert.deepEqual(
    readTrackKit(JSON.parse(b.files['kit.json'])).map((p) => [p.part, p.chunk, p.matrices.length]),
    b.kit.map((p) => [p.part, p.chunk, p.matrices.length]),
  );
  assert.equal(JSON.parse(b.files['asset.json']).kit, 'kit.json');
  // The same seed gives the same parts; no part for the era leaves the generated sleepers alone.
  assert.deepEqual(
    buildTrack(route, { era, to: 40, kit }).kit.map((p) => p.part),
    buildTrack(route, { era, to: 40, kit }).kit.map((p) => p.part),
  );
  const none = buildTrack(route, { era: 'modern-concrete-cwr', to: 40, kit });
  assert.deepEqual(none.kit, []);
  assert.equal(none.files['kit.json'], undefined);
  assert.throws(
    () =>
      buildTrack(route, { era, to: 40, kit: [{ ...part('new', 1), footprint: { min: [0, 0, 0], max: [1, 0, 1] } }] }),
    /footprint/,
  );
  assert.throws(
    () =>
      readTrackKit({ format: 'margo-track-kit', version: 1, placements: [{ part: 'x', chunk: 'c0', matrices: [1] }] }),
    /16 numbers/,
  );
});

test('placeTrackKit draws each part level 0 once per placement at the chunk, hides its lower levels and the generated sleepers', async () => {
  const store = await TransformStore.create(64);
  {
    const renderer = { backend: 'webgpu', gpu: {}, add() {}, remove() {}, render() {}, dispose() {} };
    const engine = new Engine(
      { width: 8, height: 8, clientWidth: 8, clientHeight: 8 },
      store,
      renderer,
      { position: [0, 0, 6], target: [0, 0, 0] },
      null,
    );
    const node = (name, parent = null) => Object.assign(engine.createMesh(parent), { name });
    const top = node('track').setPosition([100, 0, 0]),
      chunk = node('c0', top).setPosition([5, 1, 0]),
      sleepers = [node('c0_sleepers_lod0', chunk), node('c0_sleepers_lod1', chunk)],
      other = node('c1_sleepers_lod0', top),
      lod0 = node('sleeper_lod0'),
      lod1 = node('sleeper_lod1');
    store.tick(false);
    const model = { nodes: [top, chunk, ...sleepers, other], primitives: [] },
      p = { nodes: [lod0, lod1], primitives: [{ node: lod0 }, { node: lod0 }, { node: lod1 }] };
    const at = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
    const placements = [{ part: 'p', chunk: 'c0', matrices: Float32Array.from([...at(1, 2, 3), ...at(-1, 0, 0)]) }];
    const placed = placeTrackKit(engine, model, placements, { p });
    assert.deepEqual(placed.instances, { p: 2 });
    const inst = p.primitives[0].instances;
    assert.equal(inst, p.primitives[1].instances, 'one set of rows per node');
    assert.equal(inst.count, 2);
    assert.deepEqual([...inst.data.subarray(12, 15)], [106, 3, 3], 'at the chunk: track 100 + chunk 5 + 1');
    assert.equal(p.primitives[2].instances, undefined);
    assert.deepEqual([lod1.visible, ...sleepers.map((s) => s.visible), other.visible], [false, false, false, true]);
    placed.dispose();
    assert.equal(p.primitives[0].instances, undefined);
    assert.deepEqual([lod1.visible, ...sleepers.map((s) => s.visible)], [true, true, true]);
    assert.throws(() => placeTrackKit(engine, model, placements, {}), /part p is not loaded/);
    assert.throws(() => placeTrackKit(engine, model, [{ ...placements[0], chunk: 'c9' }], { p }), /chunk c9/);
  }
});
