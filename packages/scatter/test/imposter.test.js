// The imposter entry: lod's imposter shader reads scatter's far ring (no matrix buffer), the colour pass skips the far
// ring's mesh while the imposter can draw and draws it again once the imposter is disposed, the strip's instance count
// is the far ring's draw count copied on the GPU, and the options are checked. The pixels are proved on a GPU in
// imposter.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { box, PbrMaterial } from '@margoengine/core';
import { Imposter, imposterShader } from '@margoengine/lod';
import { Shadows } from '@margoengine/shadows';
import { Scatter } from '../dist/index.js';
import { ScatterTiles } from '../dist/tiles.js';
import { ImposterScatter, ImposterTiles, imposterLitCode, imposterRingCode } from '../dist/imposter.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
import { checkWGSL } from '../../webgl2-compat/dist/wgsl.js';
import { wgsl } from '../../core/src/shaders.ts';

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

// KB-SCATTER-IMPOSTERLIGHT1: a lit scatter's imposters were shaded by lod's own light alone, so a far ring kept full sun
// under a received shadow, cloud shadows and shader fog while its meshes took them. They are now shaded by the frame's
// lit shader, every effect's patch in it; the pixels are proved in imposter-light.browser.mjs.
const strips = (h) => h.pipelines.filter((p) => p.vertex?.module.code.includes('fn scatterInstance('));
test("a lit scatter's imposters are shaded by the frame's lit shader, a Shadows patch included", () => {
  const plain = imposterLitCode(wgsl);
  assert.doesNotThrow(() => checkWGSL(plain), "core's lit shader");
  assert.ok(plain.includes('fn margoImposterLit(i:Output,front:bool)->vec4f {'), "core's fragment, run as a function");
  assert.ok(plain.includes('let direct=margoImposterDirect;'), "the imposter's foliage lobe in place of core's BRDF");
  assert.match(
    plain,
    /@group\(1\) @binding\(5\) var<uniform> imposter_atlas:ImposterAtlas;/,
    "the imposter's own group",
  );
  const h = optionalGPU(),
    imposter = atlas(h),
    effect = new ImposterScatter(box(), { count: 64, imposter, material: new PbrMaterial() });
  h.engine.lighting = { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0.2]) };
  h.engine.use(new Shadows({ resolution: 256 }));
  h.engine.use(effect);
  h.context.shader = wgsl;
  h.context.bindings = [];
  h.engine.frameGraph.execute(h.context);
  const [strip] = strips(h),
    code = strip.vertex.module.code;
  assert.ok(code.includes('fn margoImposterLit('), 'the lit strip');
  assert.ok(code.includes('shadowLit(direct,i.position,'), 'the received shadow reaches the imposter');
  assert.doesNotThrow(() => checkWGSL(code), 'the Shadows-patched strip');
  // Group 0 is the frame's (core's frame and the effects' bindings), group 1 the imposter's.
  const lighting = h.groups.filter(
    (g) => g.entries?.length > 1 && g.entries.some((e) => e.binding === 1) && !g.entries.some((e) => e.binding === 6),
  );
  assert.ok(lighting.length, "the frame's group");
  effect.dispose();
  imposter.dispose();
});

test("an unlit scatter's imposters keep lod's shader; imposterLitCode checks its inputs", () => {
  const h = optionalGPU(),
    imposter = atlas(h),
    effect = new ImposterScatter(box(), { count: 64, imposter });
  h.engine.lighting = { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0]) };
  h.engine.use(effect);
  h.frame();
  const [strip] = strips(h);
  assert.equal(strip.vertex.module.code, imposterRingCode(imposterShader));
  effect.dispose();
  imposter.dispose();
  assert.throws(() => imposterLitCode('@fragment fn fragment(){}'), { code: 'unsupported' });
  assert.throws(() => imposterLitCode(wgsl, imposterShader), TypeError);
});

// KB-SCATTER-IMPOSTERLEAF1: a far ring of a leaf scatter lost the sunlight its leaf meshes take from behind, so a
// sunlit grove darkened at the imposter distance. An atlas baked with leaf parts now takes the same light under the
// sun's shadows; the faces it holds are proved on a GPU in lod's imposter-leaf-check.mjs.
const leafAtlas = (h) => {
  const size = 4 * 16;
  return Imposter.fromData(h.engine, {
    frames: 4,
    frameSize: 16,
    center: [0, 0.5, 0],
    radius: 0.9,
    shading: 'core',
    foliage: true,
    color: new Uint8Array(size * size * 4),
    normal: new Uint16Array(size * size * 4),
    emissive: new Uint8Array(size * size * 4),
    leaf: new Uint8Array(size * size * 4),
  });
};
const leafTerm = 'margoImposterDirect+=min(albedo*imposter_leaf.over.rgb';
const crownLight = { height: 0.5, radius: [0.8, 0.6], extinction: 2, mass: 0.5 };
const draw = (h) => {
  h.context.shader = wgsl;
  h.context.bindings = [];
  h.engine.frameGraph.execute(h.context);
};
const leafValues = (h) => {
  const group = h.groups.find(
    (g) =>
      g.entries?.some((e) => e.binding === 5) &&
      g.entries.some((e) => e.binding === 8 && e.resource.buffer?.size === 48),
  );
  return group && [...new Float32Array(group.entries.find((e) => e.binding === 8).resource.buffer.data)];
};
const near = (actual, expected, what) => {
  assert.equal(actual.length, expected.length, what);
  expected.forEach((v, k) => assert.ok(Math.abs(actual[k] - v) < 1e-6, `${what} ${k}: ${actual[k]} against ${v}`));
};

test("a leaf scatter's imposters take the light through its leaves under Shadows, and only there", () => {
  assert.ok(
    !imposterLitCode(wgsl, undefined, { leaf: true, crown: true }).includes('imposter_leaf.'),
    'no shadowLit, no leaf light, as the leaf meshes',
  );
  const options = { count: 64, leafTransmission: [0.5, 0.9, 0.25], crownLight };
  for (const shadows of [true, false]) {
    const h = optionalGPU(),
      imposter = leafAtlas(h),
      effect = new ImposterScatter(box(), { ...options, imposter, material: new PbrMaterial({ doubleSided: true }) });
    h.engine.lighting = { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0.2]) };
    if (shadows) h.engine.use(new Shadows({ resolution: 256 }));
    h.engine.use(effect);
    draw(h);
    const code = strips(h)[0].vertex.module.code;
    assert.doesNotThrow(() => checkWGSL(code), `the strip, shadows ${shadows}`);
    assert.equal(code.includes(leafTerm), shadows, 'the leaf term');
    assert.equal(code.includes('scatterCrownSun(leafL,'), shadows, "the crown's own leaves");
    if (shadows) near(leafValues(h), [0.5, 0.9, 0.25, 0, 0.5, 0.8, 0.6, 2, 0.5, -1, 0.8 / 3, 0], 'binding 8');
    else assert.equal(leafValues(h), undefined, 'no binding 8 without the term');
    effect.dispose();
    imposter.dispose();
  }
  // An atlas without leaf parts has nothing to light from behind.
  const h = optionalGPU(),
    imposter = atlas(h),
    effect = new ImposterScatter(box(), { ...options, imposter, material: new PbrMaterial({ doubleSided: true }) });
  h.engine.lighting = { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0.2]) };
  h.engine.use(new Shadows({ resolution: 256 }));
  h.engine.use(effect);
  draw(h);
  assert.ok(!strips(h)[0].vertex.module.code.includes('imposter_leaf.'));
  assert.equal(leafValues(h), undefined);
  effect.dispose();
  imposter.dispose();
});

test("ImposterTiles takes the leaf light of its group's leaf mesh", () => {
  const h = optionalGPU(),
    imposter = leafAtlas(h),
    trunk = new ImposterTiles(box(), { ...treeOptions, imposter, material: new PbrMaterial() }),
    canopy = new ScatterTiles(box(), {
      ...treeOptions,
      share: trunk,
      material: new PbrMaterial({ doubleSided: true }),
      leafTransmission: [0.25, 0.5, 0.125],
    });
  h.engine.lighting = { direction: new Float32Array([0, 1, 0, 1]), radiance: new Float32Array([1, 1, 1, 0.2]) };
  h.engine.use(new Shadows({ resolution: 256 }));
  h.engine.use(trunk);
  h.engine.use(canopy);
  trunk.setTile('0,0', [0, 0], 256, tile(10));
  draw(h);
  const code = strips(h)[0].vertex.module.code;
  assert.ok(code.includes(leafTerm), 'the leaf term');
  assert.ok(!code.includes('fn scatterCrownSun('), 'no crownLight, no crown');
  near(leafValues(h), [0.25, 0.5, 0.125, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'binding 8');
  canopy.dispose();
  trunk.dispose();
  imposter.dispose();
});
