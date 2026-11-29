// The imposter entry: lod's imposter shader reads scatter's far ring (no matrix buffer), the colour pass skips the far
// ring's mesh while the imposter can draw and draws it again once the imposter is disposed, the strip's instance count
// is the far ring's draw count copied on the GPU, and the options are checked. The pixels are proved on a GPU in
// imposter.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { box } from '@margoengine/core';
import { Imposter, imposterShader } from '@margoengine/lod';
import { Scatter } from '../dist/index.js';
import { ScatterTiles } from '../dist/tiles.js';
import { ImposterScatter, ImposterTiles, imposterRingCode } from '../dist/imposter.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const atlas = (h) => {
  const frames = 4,
    frameSize = 16,
    size = frames * frameSize;
  return Imposter.fromData(h.engine, {
    frames,
    frameSize,
    center: [0, 0.5, 0],
    radius: 0.9,
    shading: 'core',
    color: new Uint8Array(size * size * 4),
    normal: new Uint16Array(size * size * 4),
  });
};

test('imposterRingCode reads the scatter ring in place of the matrix buffer and keeps the fade mask', () => {
  const code = imposterRingCode(imposterShader);
  assert.match(code, /@group\(0\) @binding\(1\) var<storage,read> ring:array<ScatterInstance>;/);
  assert.doesNotMatch(code, /var<storage,read> instances:/);
  assert.doesNotMatch(code, /instances\[/);
  assert.ok(code.includes('let m=scatterInstance(id).m;'), 'the vertex stage');
  assert.ok(code.includes('let instance=scatterInstance(i.id);'), 'the fragment stage');
  assert.ok(code.includes('fn scatterTurn(') && code.includes('fn scatterGround('), "the mesh pose's turn");
  assert.ok(code.includes('fn lodVisible('));
  const fragment = code.slice(code.indexOf('@fragment fn fragment('));
  assert.match(
    fragment,
    /^@fragment fn fragment\(i:Out\)->Pixel \{\n if\(!lodVisible\(i\.clip\.xy,ring\[i\.id\]\.rotation\.zw\)\)\{discard;\}/,
  );
  assert.throws(() => imposterRingCode('@vertex fn vertex(){}'), TypeError);
  assert.throws(() => imposterRingCode(imposterRingCode(imposterShader)), TypeError);
});

test('the far ring draws as one imposter strip while the imposter can draw, and as its mesh after', () => {
  const h = optionalGPU(),
    imposter = atlas(h),
    effect = new ImposterScatter(box(), { count: 64, imposter });
  h.engine.lighting = { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0]) };
  h.engine.use(effect);
  h.frame();
  const strip = h.pipelines.find((p) => p.vertex?.module.code.includes('fn scatterInstance('));
  assert.ok(strip, 'the imposter pipeline');
  assert.equal(strip.primitive.topology, 'triangle-strip');
  // Two ring meshes indexed indirect, then the strip's indirect draw.
  assert.equal(h.counts.indirect, 3);
  // Ring 2's instance count (byte 44 of the commands) lands in word 1 of the strip's four-vertex draw.
  const commands = new Uint32Array(effect.commands.data);
  commands[11] = 37;
  h.frame();
  const indirect = h.resources.find((b) => b.size === 16 && b.data && new Uint32Array(b.data)[0] === 4);
  assert.ok(indirect, 'the strip command');
  assert.deepEqual([...new Uint32Array(indirect.data)], [4, 37, 0, 0]);
  imposter.dispose();
  const before = h.counts.indirect;
  h.frame();
  assert.equal(h.counts.indirect - before, 3, 'three ring meshes, no strip');
  effect.dispose();
});

test('a plain Scatter draws all three ring meshes; ImposterScatter checks its imposter', () => {
  const h = optionalGPU(),
    plain = new Scatter(box(), { count: 64 });
  h.engine.use(plain);
  h.frame();
  assert.equal(h.counts.indirect, 3);
  assert.ok(!h.pipelines.some((p) => p.vertex?.module.code.includes('fn scatterInstance(')));
  plain.dispose();
  assert.throws(() => new ImposterScatter(box(), {}), TypeError);
  assert.throws(() => new ImposterScatter(box()), TypeError);
  assert.throws(() => new ImposterScatter(box(), { imposter: {} }), /Imposter\.bake/);
});

// Stored instances (handoff 87 gap B): a tree is several ScatterTiles sharing one set of records and rings, and its
// imposter is the whole tree, so one mesh of the group draws the strip and no mesh of the group draws its far ring.
const record = (x, z) => [x & 255, x >> 8, z & 255, z >> 8, 0, 128, 0, 0];
const tile = (n) => Uint8Array.from(Array.from({ length: n }, (_, k) => record(k, k)).flat());
const treeOptions = { bounds: [0, 0, 4096, 4096], slots: 16, slotSize: 4096, lod: [100, 300, 1000] };
const stripGroups = (h, ring) =>
  h.groups.filter((g) => g.entries?.some((e) => e.binding === 6) && g.entries[1].resource.buffer === ring);

test('ImposterTiles: one strip for the whole tree, no far ring mesh in its group, a regrown far ring rebound', () => {
  const h = optionalGPU(),
    imposter = atlas(h),
    trunk = new ImposterTiles(box(), { ...treeOptions, imposter }),
    canopy = new ScatterTiles(box(), { ...treeOptions, share: trunk });
  h.engine.lighting = { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0]) };
  h.engine.use(trunk);
  h.engine.use(canopy);
  Object.assign(h.engine.camera.position, [128, 0, 128]);
  trunk.setTile('0,0', [0, 0], 256, tile(100));
  h.frame();
  // The trunk's near and middle meshes and the strip, then the canopy's near and middle meshes: no far mesh.
  assert.equal(h.counts.indirect, 5);
  const far = trunk.instances[2];
  assert.ok(stripGroups(h, far).length, "the strip reads the group's far ring");
  // The far ring's count reaches the strip from the trunk's draw commands.
  new Uint32Array(trunk.commands.data)[11] = 29;
  h.frame();
  const indirect = h.resources.find((b) => b.size === 16 && b.data && new Uint32Array(b.data)[0] === 4);
  assert.deepEqual([...new Uint32Array(indirect.data)], [4, 29, 0, 0]);
  // A dense tile 600 m out is within the far ring only: the ring regrows into a new buffer, and the strip reads it.
  trunk.setTile('3,0', [768, 0], 256, tile(4000));
  h.frame();
  assert.notEqual(trunk.instances[2], far, 'the far ring regrew');
  assert.ok(stripGroups(h, trunk.instances[2]).length, 'the strip reads the regrown ring');
  // Disposed, the imposter cannot draw: every mesh of the group draws its far ring again, and no strip.
  imposter.dispose();
  const before = h.counts.indirect;
  h.frame();
  assert.equal(h.counts.indirect - before, 6);
  canopy.dispose();
  trunk.dispose();
});

test("ImposterTiles on a sharing mesh turns off the whole group's far ring; it checks its imposter", () => {
  const h = optionalGPU(),
    imposter = atlas(h),
    trunk = new ScatterTiles(box(), treeOptions),
    canopy = new ImposterTiles(box(), { ...treeOptions, share: trunk, imposter });
  h.engine.lighting = { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0]) };
  h.engine.use(trunk);
  h.engine.use(canopy);
  trunk.setTile('0,0', [0, 0], 256, tile(10));
  h.frame();
  assert.equal(h.counts.indirect, 5, "two meshes of each, the canopy's strip, no far ring mesh");
  assert.ok(stripGroups(h, trunk.instances[2]).length, "the canopy's strip reads the leader's far ring");
  canopy.dispose();
  trunk.dispose();
  imposter.dispose();
  const plain = optionalGPU(),
    a = new ScatterTiles(box(), treeOptions),
    b = new ScatterTiles(box(), { ...treeOptions, share: a });
  plain.engine.use(a);
  plain.engine.use(b);
  a.setTile('0,0', [0, 0], 256, tile(10));
  plain.frame();
  assert.equal(plain.counts.indirect, 6, 'a plain group draws all three rings of each mesh');
  b.dispose();
  a.dispose();
  assert.throws(() => new ImposterTiles(box(), treeOptions), /Imposter\.bake/);
  assert.throws(() => new ImposterTiles(box(), { ...treeOptions, imposter: {} }), TypeError);
});
