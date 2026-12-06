// lodSwitch (@margoengine/gltf/scene; film contact coverage, sections 2 and 7): `<base>_lod0`, `<base>_lod1`, ... nodes
// of a loaded model switch by the eye's distance to the `_lod0` box, one member visible at a time, as Last Train's
// valley did in film code (moved here unchanged: the same pairs, the same box distance, the same 60 m hand-over).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { Engine, TransformStore } from '../../core/dist/extension.js';
import { box } from '../../core/dist/index.js';
import { lodSwitch } from '../dist/scene.js';

test('one member of each LOD group is visible, chosen by the distance to the near member box', async () => {
  const gpu = mockGPU(),
    store = await TransformStore.create(64),
    renderer = { backend: 'webgpu', gpu: gpu.device, add() {}, remove() {}, render() {}, dispose() {} };
  const engine = new Engine(
    { width: 128, height: 96, clientWidth: 128, clientHeight: 96 },
    store,
    renderer,
    { position: [0, 0, 6], target: [0, 0, 0] },
    null,
  );
  const node = (name, x) => {
    const mesh = engine
      .createMesh()
      .setGeometry(box(2, 2, 2))
      .setPosition([x, 0, 0]);
    mesh.name = name;
    return mesh;
  };
  // House: three levels from x = 99 to 101; Shed: a pair; Barn_lod0 alone is left as it is.
  const nodes = [
    node('House_lod0', 100),
    node('House_lod1', 100),
    node('House_lod2', 100),
    node('Shed_lod0', -50),
    node('Shed_lod1', -50),
    node('Barn_lod0', 0),
  ];
  assert.throws(() => lodSwitch(engine, [{ nodes }], { distances: [60] }), /needs 2 distances for House_lod0/);
  assert.throws(() => lodSwitch(engine, [{ nodes }], { distances: [60, 30] }), RangeError);
  const lods = lodSwitch(engine, [{ nodes }], { distances: [60, 200] });
  assert.equal(lods.groups, 2);
  const shown = () => nodes.map((n) => +n.visible).join('');
  lods.update([0, 0, 0]); // 99 m from the house box, 49 m from the shed's
  assert.equal(shown(), '010101');
  lods.update([40, 0, 0]); // 59 m and 89 m
  assert.equal(shown(), '100011');
  lods.update([-400, 0, 0]); // 499 m and 349 m
  assert.equal(shown(), '001011');
  lods.update([99 - 60, 0, 0]); // exactly 60 m from the house box hands over
  assert.equal(shown(), '010011');
});

test('a group spread over the levels of an enclosing group follows it, so its drawn level is never lost', async () => {
  const gpu = mockGPU(),
    store = await TransformStore.create(64),
    renderer = { backend: 'webgpu', gpu: gpu.device, add() {}, remove() {}, render() {}, dispose() {} };
  const engine = new Engine(
    { width: 128, height: 96, clientWidth: 128, clientHeight: 96 },
    store,
    renderer,
    { position: [0, 0, 6], target: [0, 0, 0] },
    null,
  );
  const node = (name, geometry, x, parent) => {
    const mesh = engine.createMesh().setGeometry(geometry).setPosition([x, 0, 0]);
    mesh.name = name;
    if (parent) mesh.setParent(parent);
    return mesh;
  };
  // A 200 m track section, each level holding its rail at the far end (Rail_lod0 in Track_lod0, Rail_lod1 in
  // Track_lod1): the valley line's sections and their rails, masts and walls.
  const track0 = node('Track_lod0', box(200, 2, 2), 0),
    track1 = node('Track_lod1', box(200, 2, 2), 0);
  const rail0 = node('Rail_lod0', box(2, 2, 2), 99, track0),
    rail1 = node('Rail_lod1', box(2, 2, 2), 99, track1);
  const lods = lodSwitch(engine, [{ nodes: [track0, track1, rail0, rail1] }], { distances: [60] });
  assert.equal(lods.groups, 1);
  assert.deepEqual(
    lods.members.map((m) => m.map((n) => n.name)),
    [['Track_lod0', 'Track_lod1']],
  );
  const drawn = () =>
    [rail0, rail1]
      .filter((rail) => rail.visible && (rail === rail0 ? track0 : track1).visible)
      .map((rail) => rail.name);
  // 20 m from the track, 218 m from the rail's own box: switched alone, the rail took level 1 inside the hidden track
  // level 1 and its level 0 was hidden inside the drawn track: no rail drawn.
  lods.update([-120, 0, 0]);
  assert.deepEqual(drawn(), ['Rail_lod0']);
  lods.update([-400, 0, 0]);
  assert.deepEqual(drawn(), ['Rail_lod1']);
});
