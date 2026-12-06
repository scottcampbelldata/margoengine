// Damage intent as data: a made-up 60 m barge (fixtures/made-up-hull.gltf) declares a hold, a breach and two vents, a
// hatch cover that gives way under 2.5 m of water, a steel hatch cover whose own plate decides when it gives way, a mast that breaks along a line, a deckhouse in two pre-cut pieces, a
// bow crumple zone, a lifeboat joined to the deck and a hull plate with a dented double. The reader gives each in the
// shape of the solver that takes it; nothing here is film code, and the asset holds no event's size or time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AssetDamage } from '../dist/scene.js';
import { GLTFAsset, assetRuleFindings } from '../dist/asset-entry.js';

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/made-up-hull.gltf', import.meta.url), 'utf8'));
const load = (doc = fixture()) => {
  const bytes = Buffer.from(doc.buffers[0].uri.split(',')[1], 'base64');
  const nodes = doc.nodes.map((n) => ({ name: n.name, visible: true }));
  return { nodes, asset: new GLTFAsset(doc, [bytes]), by: Object.fromEntries(nodes.map((n) => [n.name, n])) };
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const near = (a, b, eps = 1e-6) =>
  [a].flat(Infinity).forEach((v, i) => assert.ok(Math.abs(v - [b].flat(Infinity)[i]) < eps, `${JSON.stringify(a)} != ${JSON.stringify(b)}`));

test("the hold and its openings come out in ShipRide's shape, in the model's frame", () => {
  const { compartments, openings } = new AssetDamage([load()]).ship({ shipGradeA: {} });
  assert.equal(compartments.length, 1);
  assert.equal(compartments[0].name, 'hold');
  const v = compartments[0].mesh.vertices;
  near([Math.min(...v.filter((_, i) => i % 3 === 0)), Math.max(...v.filter((_, i) => i % 3 === 1)), Math.max(...v.filter((_, i) => i % 3 === 2))], [-28, 1.9, 4.8]);
  assert.equal(compartments[0].mesh.indices.length, 36);
  const by = Object.fromEntries(openings.map((o) => [o.name, o]));
  assert.deepEqual(Object.keys(by), ['Breach', 'Vent_fore', 'Vent_aft', 'Hatch_1', 'Hatch_2']);
  // The breach: low on her starboard side, its face outward, 3 m long and 1.5 m high, shut until the torpedo.
  const b = by.Breach;
  assert.equal(b.from, 'hold');
  assert.equal(b.to, 'outside');
  assert.equal(b.damage, 'torpedo');
  near(b.centre, [0, -3, 4.8]);
  near(b.normal, [0, 0, 1]);
  near([b.width, b.height], [3, 1.5]);
  near(b.axis, [1, 0, 0]);
  near(by.Vent_fore.centre, [20, 1.9, -3]);
  near(by.Vent_fore.normal, [0, 1, 0]);
  near([by.Vent_fore.width, by.Vent_fore.height], [1, 1]);
  assert.equal(by.Vent_fore.damage, undefined);
  // The hatch cover, a 4 x 2 m plane turned a quarter about the vertical: level, so its height is its longer side, now
  // across the ship; its face points from the hold to the sky, and it gives way under 2.5 m of water.
  near(by.Hatch_1.normal, [0, 1, 0]);
  near(by.Hatch_1.centre, [5, 1.9, 0.5]);
  near([by.Hatch_1.width, by.Hatch_1.height], [2, 4]);
  assert.ok(Math.abs(Math.abs(cross(by.Hatch_1.axis, by.Hatch_1.normal)[2]) - 1) < 1e-6, 'its height runs across the ship (z)');
  assert.equal(by.Hatch_1.collapse, 2.5);
});

test('data is never picture: compartments, openings, break lines and faces are hidden; the dent waits for its damage', () => {
  const m = load(),
    damage = new AssetDamage([m]);
  for (const name of ['Hold', 'Breach', 'Vent_fore', 'Hatch_1', 'Mast_break', 'Bow_crumple', 'Lifeboat_join']) assert.equal(m.by[name].visible, false, name);
  for (const name of ['Hull', 'Mast', 'Lifeboat', 'Deckhouse_fore']) assert.equal(m.by[name].visible, true, name);
  assert.equal(m.by.Plate_intact.visible, true);
  assert.equal(m.by.Plate_dented.visible, false);
  assert.deepEqual(damage.apply([{ what: 'torpedo' }]), ['torpedo']);
  assert.equal(m.by.Plate_intact.visible, false);
  assert.equal(m.by.Plate_dented.visible, true);
  damage.apply([]);
  assert.equal(m.by.Plate_intact.visible, true);
  assert.throws(() => damage.apply([{ what: 'iceberg' }]), /"iceberg" is not declared by the asset \(it declares torpedo, mast down\)/);
});

test('a mast with a break line: Voronoi sites mirrored across the line, so its cells part on it', () => {
  const [mast, house] = new AssetDamage([load()]).fractures();
  assert.equal(mast.name, 'Mast');
  assert.equal(mast.damage, 'mast down');
  near(mast.position, [10, 6, 0]);
  near(mast.rotation, [0, 0, 0, 1]);
  assert.equal(mast.options.bondStrength, 400);
  assert.equal(mast.options.density, 7850);
  assert.equal(mast.options.cellCount, undefined, 'its sites replace a cell count');
  const sites = mast.options.sites;
  assert.equal(sites.length, 8);
  for (let i = 0; i < sites.length; i += 2) {
    // Each pair mirrored across the line's plane (the mast's local y 0) and inside the 0.4 x 8 x 0.4 m mast.
    near([sites[i][0], sites[i][2], sites[i][1] + sites[i + 1][1]], [sites[i + 1][0], sites[i + 1][2], 0]);
    for (const s of [sites[i], sites[i + 1]]) assert.ok(Math.abs(s[0]) < 0.2 && Math.abs(s[2]) < 0.2 && Math.abs(s[1]) < 4, `${s}`);
  }
  assert.equal(mast.options.geometry.vertices.length, 24);
  // The deckhouse breaks into the artist's two pieces, by the measured energy test of its material.
  assert.equal(house.name, 'Deckhouse');
  assert.equal(house.options.criterion, 'energy');
  assert.equal(house.options.fracture, 'granulite');
  assert.equal(house.options.parts.shape, 'convexDecomposition');
  assert.equal(house.options.parts.parts.length, 2);
  const xs = house.options.parts.parts.map((p) => [...p.points].filter((_, i) => i % 3 === 0));
  near([Math.min(...xs[0]), Math.max(...xs[0]), Math.min(...xs[1]), Math.max(...xs[1])], [-2, 0, 0, 2]);
});

test("the bow's crumple zone is a crush patch of the body named, and the lifeboat's join a structure connection", () => {
  const damage = new AssetDamage([load()]);
  const [patch] = damage.crushPatches(3);
  assert.equal(patch.body, 3);
  near(patch.anchor, [30, -1, 0]);
  near(patch.normal, [1, 0, 0]);
  assert.deepEqual(patch.material, { stiffness: 2e7, yieldForce: 1.5e6, stroke: 0.6, hardening: 1e5 });
  // Relative to an object: the mast's frame puts the bow 20 m ahead and 7 m below it.
  near(damage.crushPatches(0, 'Mast')[0].anchor, [20, -7, 0]);
  const [boat] = damage.detachable();
  assert.deepEqual(
    { name: boat.name, parent: boat.parent, material: boat.material, damage: boat.damage },
    { name: 'Lifeboat', parent: 'Hull', material: 'davit steel', damage: 'torpedo' },
  );
  near(boat.point, [0, 2, -4]);
  near(boat.normal, [0, 1, 0]);
  near(boat.size, [1.2, 3]);
  const steel = { name: 'steel', density: 7850, youngs: 2.1e11, tensile: 4e8, cohesion: 2e8, friction: 0.6, compressive: 4e8 };
  const { elements, connections, names } = damage.structure({ 'davit steel': steel });
  assert.deepEqual(names, ['Hull', 'Lifeboat']);
  assert.equal(elements[0].fixed, true);
  near(elements[0].halfExtents, [30, 3, 5]);
  near(elements[1].position, [0, 2.5, -4]);
  near(elements[1].halfExtents, [1.5, 0.5, 0.6]);
  assert.deepEqual(connections.map((c) => [c.a, c.b, c.material.name]), [[0, 1, 'steel']]);
  assert.throws(() => damage.structure({}), /'Lifeboat' is joined in 'davit steel', which materials does not hold/);
});

test('a schedule fires what the asset declares, in time order, and nothing else', () => {
  const damage = new AssetDamage([load()]);
  assert.deepEqual(damage.intents(), ['torpedo', 'mast down']);
  const fired = damage.fire([
    { what: 'mast down', time: 9 },
    { what: 'torpedo', time: 2 },
  ]);
  assert.deepEqual(
    fired.map((f) => [f.time, f.kind, f.name]),
    [
      [2, 'opening', 'Breach'],
      [2, 'detach', 'Lifeboat'],
      [2, 'swap', 'Plate_intact'],
      [2, 'swap', 'Plate_dented'],
      [9, 'fracture', 'Mast'],
    ],
  );
  near(fired[4].point, [10, 6, 0]);
  assert.throws(() => damage.fire([{ what: 'iceberg', time: 1 }]), /"iceberg" is not declared/);
});

test('a steel hatch cover comes out in HatchCoverSolver terms, and its opening stays shut in ShipRide', () => {
  const damage = new AssetDamage([load()]),
    steel = { density: 7850, youngs: 210e9, yield: 246e6 };
  const [c, ...rest] = damage.hatchCovers({ shipGradeA: steel });
  assert.equal(rest.length, 0);
  assert.equal(c.name, 'Hatch_2_cover');
  assert.equal(c.index, 0);
  assert.equal(c.opening.name, 'Hatch_2');
  // 2.3 by 4.2 m over a 2 by 4 m opening: its span across the short side, bearing on the 0.15 m overlap up to 3 in.
  near([c.cover.length, c.cover.width, c.cover.opening, c.cover.bearing, c.cover.plate], [2.3, 4.2, 2, 0.0762, 0.008]);
  assert.deepEqual(c.cover.stiffener, { height: 0.12, thickness: 0.01, spacing: 0.6 });
  assert.equal(c.cover.edges, 'resting');
  assert.equal(c.cover.segments, 4);
  assert.equal(c.cover.material, steel);
  near(c.centre, [-5, 1.9, 0.5]);
  near(c.span.map(Math.abs), [1, 0, 0]);
  near(cross(c.span, [0, 1, 0]), c.along, 1e-9);
  // ship() lists the covered opening with its cover, which keeps it shut in ShipRide until the cover's steel gives way;
  // it once left the opening out, so a ride spread from ship() lost the hold's hatch (review of 2026-12-06).
  const ride = damage.ship({ shipGradeA: steel }),
    names = ride.openings.map((o) => o.name);
  assert.ok(names.includes('Hatch_1') && names.includes('Hatch_2'), names.join(', '));
  assert.deepEqual(ride.hatchCovers, damage.hatchCovers({ shipGradeA: steel }));
  assert.equal(ride.hatchCovers[0].opening, ride.openings.find((o) => o.name === 'Hatch_2'));
  // Without its steel the cover cannot ride, and the ride would take the hatch as open from the start: refused.
  assert.throws(() => damage.ship(), /ship: opening 'Hatch_2' is closed by the steel hatch cover 'Hatch_2_cover'; pass ship\(STRUCTURAL_MATERIALS\)/);
  assert.throws(() => damage.ship({}), /which materials does not hold/);
  assert.throws(() => damage.hatchCovers({}), /hatchCovers: 'Hatch_2_cover' is of 'shipGradeA', which materials does not hold/);
  const broken = (edit) => {
    const doc = fixture();
    edit(doc.nodes.find((n) => n.name === 'Hatch_2_cover').extras['margo:hatchCover'], doc);
    return () => new AssetDamage([load(doc)]);
  };
  assert.throws(broken((t) => (t.thickness = 1)), /Object 'Hatch_2_cover': 'margo:hatchCover' must be an object of .*'thickness' is not one/);
  assert.throws(broken((t) => (t.opening = 'Hatch_9')), /an opening the asset declares \('Hatch_9' is not one\)/);
  assert.throws(broken((t) => (t.opening = 'Breach')), /over a level opening \('Breach' is not level\)/);
  assert.throws(broken((t) => (t.plate = 0)), /plate: its thickness above 0 m/);
  assert.throws(broken((t) => (t.segments = 3)), /segments: an even count, 2 or more/);
  assert.throws(broken((t) => (t.stiffener = [0.1, 0.01])), /stiffener: \[height, thickness, spacing\]/);
  assert.throws(broken((t) => (t.edges = 'welded')), /edges: 'resting', 'clamped' or 'fixed'/);
  assert.throws(broken((t, d) => (d.nodes.find((n) => n.name === 'Hatch_2_cover').translation = [0, 0, 1])), /over all of its opening 'Hatch_2', past its edges/);
  assert.throws(broken((t, d) => (d.nodes.find((n) => n.name === 'Hatch_2_cover').extras['margo:damage'] = 'torpedo')), /on an opening, a breakable part or a detachable part/);
});

test('tags the reader cannot use are refused, naming the object', () => {
  const broken = (edit) => {
    const doc = fixture();
    edit(doc, (name) => doc.nodes.find((n) => n.name === name));
    return () => new AssetDamage([load(doc)]);
  };
  assert.throws(broken((d, n) => (n('Hold').extras['margo:compartment'] = '')), /Object 'Hold': 'margo:compartment' must be its name/);
  assert.throws(broken((d, n) => (n('Vent_aft').extras['margo:compartment'] = 'hold')), /Object 'Vent_aft': 'margo:opening' must be alone on its object/);
  assert.throws(broken((d, n) => (n('Breach').extras['margo:opening'] = ['hold'])), /\["from", "to"\]/);
  assert.throws(broken((d, n) => (n('Breach').mesh = n('Hold').mesh)), /Object 'Breach': 'margo:opening' must be on a flat plane/);
  assert.throws(broken((d, n) => (n('Breach').extras['margo:opening'] = ['outside', 'hold'])), /Object 'Breach': 'margo:opening' must be .*from one of the asset's compartments \(hold\)/);
  assert.throws(broken((d, n) => (n('Mast_break').translation = [0, 0, 3])), /Object 'Mast_break': 'margo:breakLine' must be on a plane that crosses its breakable part/);
  assert.throws(broken((d, n) => (n('Hold').extras['margo:damage'] = 'torpedo')), /on an opening, a breakable part or a detachable part/);
  assert.throws(broken((d, n) => (n('Mast').extras['margo:fracture'] = 300)), /a cell count from 2 to 256, or "pieces"/);
  assert.throws(broken((d, n) => (n('Deckhouse').children = [n('Deckhouse').children[0]])), /two or more pre-cut child meshes/);
  assert.throws(broken((d, n) => (n('Mast').extras['margo:fractureMaterial'] = 'granulite')), /left out beside 'margo:fractureMaterial'/);
  assert.throws(broken((d, n) => (n('Lifeboat_join').extras = { 'margo:breakLine': true })), /'margo:breakLine' must be on a plane under a breakable part/);
  assert.throws(broken((d, n) => delete n('Lifeboat_join').extras), /one margo:detachFace plane under it/);
  assert.throws(broken((d, n) => (n('Bow_crumple').extras['margo:crumple'] = [1, 2])), /\[stiffness N\/m, yield force N, stroke m\]/);
  assert.throws(broken((d, n) => (n('Plate_dented').extras['margo:swap'] = ['torpedo', 'bent'])), /\["damage", "intact" or "damaged"\]/);
  assert.throws(broken((d, n) => (n('Hull').extras = { 'margo:permeability': 0.9, 'margo:compartment': 'hold' })), /'hold' is used twice/);
  assert.throws(() => new AssetDamage([]), /needs loaded models/);
});

test('after loading resolves the flat tags (GLTFAsset.decode), the reader finds the same damage', async () => {
  const flat = new AssetDamage([load()]);
  const doc = fixture(),
    asset = new GLTFAsset(doc, [Buffer.from(doc.buffers[0].uri.split(',')[1], 'base64')]);
  await asset.decode();
  assert.equal(doc.nodes.find((n) => n.name === 'Breach').extras['margo:opening'], undefined, 'decode moved the tags');
  const loaded = new AssetDamage([{ nodes: doc.nodes.map((n) => ({ name: n.name, visible: true })), asset }]);
  assert.deepEqual(loaded.ship({ shipGradeA: {} }), flat.ship({ shipGradeA: {} }));
  assert.deepEqual(loaded.intents(), flat.intents());
  assert.deepEqual(loaded.crumples(), flat.crumples());
  assert.deepEqual(loaded.detachable(), flat.detachable());
  assert.deepEqual(loaded.hatchCovers({ shipGradeA: {} }), flat.hatchCovers({ shipGradeA: {} }));
});

test('the library asset rule accepts the damage tags', () => {
  assert.deepEqual(assetRuleFindings(fixture()).map((f) => f.code), []);
});
