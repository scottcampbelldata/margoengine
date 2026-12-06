// Families and variants as data: a made-up coach family (fixtures/variant-coach.gltf) declares two option slots, a length
// parameter and two presets; a selection shows each slot's chosen parts, lengthens the stretched sections and moves the
// shifted parts, from the rest pose every time. Everything a selection may change is declared in the asset.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AssetVariants } from '../dist/scene.js';
import { assetRuleFindings } from '../dist/asset-entry.js';

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/variant-coach.gltf', import.meta.url), 'utf8'));
const handle = (name) => ({
  name,
  visible: true,
  scale: null,
  position: null,
  setScale(s) {
    this.scale = [...s];
    return this;
  },
  setPosition(p) {
    this.position = [...p];
    return this;
  },
});
const model = (doc = fixture()) => {
  const nodes = doc.nodes.map((n) => handle(n.name));
  return { nodes, asset: { doc }, by: Object.fromEntries(nodes.map((n) => [n.name, n])) };
};
const near = (a, b) => [a].flat().forEach((v, i) => assert.ok(Math.abs(v - [b].flat()[i]) < 1e-12, `${a} != ${b}`));

test('the declaration is read: slots with their default first, the length parameter, the presets, the tagged parts', () => {
  const v = new AssetVariants([model()]);
  assert.deepEqual(v.options(), { roof: ['flat', 'clerestory'], lamps: ['off', 'on'] });
  assert.deepEqual(v.parameters(), { length: { axis: 0, min: -2, max: 4, default: 0 } });
  assert.deepEqual(Object.keys(v.presets()), ['Series A (1912)', 'Series B (1931)']);
  assert.deepEqual(v.configuration(), { options: { roof: 'flat', lamps: 'off' }, parameters: { length: 0 } });
  assert.deepEqual(v.taggedParts().map((p) => p.name), ['Body', 'Roof_flat', 'Roof_clerestory', 'Vestibule_A', 'Vestibule_B', 'Lamp_B']);
});

test('one choice per slot is shown: the other choices are hidden, untagged parts always shown', () => {
  const m = model(), v = new AssetVariants([m]);
  v.select({});
  assert.equal(m.by.Roof_flat.visible, true);
  assert.equal(m.by.Roof_clerestory.visible, false);
  assert.equal(m.by.Lamp_B.visible, false);
  v.select({ roof: 'clerestory', lamps: 'on' });
  assert.equal(m.by.Roof_flat.visible, false);
  assert.equal(m.by.Roof_clerestory.visible, true);
  assert.equal(m.by.Lamp_B.visible, true);
  assert.equal(m.by.Body.visible, true);
});

test('a length stretches the body by its share and moves the vestibules apart by the declared fractions', () => {
  const m = model(), v = new AssetVariants([m]);
  v.select({ length: 2 });
  // The body is 16 m long: 2 m more is a scale of 18 / 16 along X, about its centre.
  near(m.by.Body.scale, [18 / 16, 1, 1]);
  near(m.by.Roof_flat.scale, [18 / 16, 1, 1]);
  near(m.by.Roof_clerestory.scale, [17 / 15, 1, 1]);
  near(m.by.Vestibule_A.position, [-9.6, 1.6, 0]);
  near(m.by.Vestibule_B.position, [9.6, 1.6, 0]);
  near(m.by.Lamp_B.position, [10.3, 2.2, 0]);
  // The vestibules stay against the body's ends: 9 m from the centre at rest, 10 m now (half of 18 + 1 m of vestibule half).
  assert.ok(Math.abs(m.by.Vestibule_B.position[0] - 0.6 - 9) < 1e-12);
  // Shorter than modelled, then back: every pose comes from the rest pose, so the order of selections does not matter.
  v.select({ length: -2 });
  near(m.by.Body.scale, [14 / 16, 1, 1]);
  v.select({ length: 0 });
  near(m.by.Body.scale, [1, 1, 1]);
  near(m.by.Vestibule_A.position, [-8.6, 1.6, 0]);
});

test('a preset is a named selection, refined by data; the whole configuration is returned', () => {
  const m = model(), v = new AssetVariants([m]);
  assert.deepEqual(v.select('Series B (1931)'), { options: { roof: 'clerestory', lamps: 'on' }, parameters: { length: 1.5 } });
  near(m.by.Body.scale, [17.5 / 16, 1, 1]);
  assert.deepEqual(v.select({ preset: 'Series B (1931)', lamps: 'off' }).options, { roof: 'clerestory', lamps: 'off' });
  assert.deepEqual(v.resolve('Series A (1912)'), { options: { roof: 'flat', lamps: 'off' }, parameters: { length: 0 } });
});

test('a selection the asset does not declare is refused, naming what it declares', () => {
  const v = new AssetVariants([model()]);
  assert.throws(() => v.select({ roof: 'dome' }), /roof is one of flat, clerestory/);
  assert.throws(() => v.select({ length: 5 }), /length is -2 to 4 m/);
  assert.throws(() => v.select({ chimney: 'straight' }), /not an option or parameter the asset declares/);
  assert.throws(() => v.select('Series C'), /no preset "Series C"/);
});

test('tags and declarations the reader cannot use are refused, naming the object', () => {
  const broken = (edit) => {
    const doc = fixture();
    edit(doc);
    return () => new AssetVariants([model(doc)]);
  };
  const node = (doc, name) => doc.nodes.find((n) => n.name === name);
  assert.throws(broken((d) => (node(d, 'Lamp_B').extras['margo:option'] = 'lamps=bright')), /Object 'Lamp_B': 'margo:option'/);
  assert.throws(broken((d) => (node(d, 'Lamp_B').extras['margo:option'] = 'lamps')), /"slot=choice"/);
  assert.throws(broken((d) => (node(d, 'Body').extras['margo:stretch'] = 'width')), /'margo:stretch'/);
  assert.throws(broken((d) => (node(d, 'Body').extras['margo:stretch'] = ['length', 1.5])), /share above 0 up to 1/);
  assert.throws(broken((d) => (node(d, 'Vestibule_A').extras['margo:shift'] = 'length')), /'margo:shift'/);
  // A section shorter than the least length takes away: a 1 m body cannot lose 2 m.
  assert.throws(broken((d) => (node(d, 'Body').scale = [1 / 16, 1, 1])), /longer than its share/);
  assert.throws(broken((d) => (node(d, 'Lamp_B').name = 'Lamp_B_lod0')), /group's parent/);
  assert.throws(broken((d) => (node(d, 'Body').extras['margo:joint'] = 'hinge')), /not a declared joint/);
  assert.throws(broken((d) => (d.scenes[0].extras['margo:variants'].options.roof = [])), /options.roof/);
  assert.throws(broken((d) => (d.scenes[0].extras['margo:variants'].parameters.length.min = 5)), /parameters.length/);
  assert.throws(broken((d) => (d.scenes[0].extras['margo:variants'].presets['Series A (1912)'].roof = 'dome')), /presets.Series A/);
  assert.throws(broken((d) => (d.scenes[0].extras['margo:variants'].colours = {})), /colours/);
  assert.throws(() => new AssetVariants([model(), model()]), /one variant declaration per asset/);
  assert.throws(() => new AssetVariants([]), /needs loaded models/);
});

test('an asset without a declaration has nothing to select, and its tagged parts are refused', () => {
  const doc = fixture();
  delete doc.scenes[0].extras;
  assert.throws(() => new AssetVariants([model(doc)]), /'margo:stretch'|'margo:option'/);
  for (const n of doc.nodes) delete n.extras;
  const v = new AssetVariants([model(doc)]);
  assert.deepEqual(v.select({}), { options: {}, parameters: {} });
});

test('the library asset rule accepts the variant tags and the scene declaration', () => {
  assert.deepEqual(assetRuleFindings(fixture()).map((f) => f.code), []);
});
