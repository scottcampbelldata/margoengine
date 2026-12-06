// A library ship loaded to ride, and a fleet of them by query (docs/vehicle-library.md, "Ships and fleets"), on the
// made-up destroyer of fixtures/made-up-ship (a ship that never existed): her asset, her margo-ship-spec and her damage
// intent come in together; a spec that disagrees with itself or with her model is refused by name; and three of her,
// found by query, form a column and turn together from orders alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadFleet, loadShip, parseAssetManifest } from '@margoengine/scenes/library';
import { GLTFAsset } from '@margoengine/gltf/asset';
import { Physics } from '@margoengine/physics';
import { SpectralSea } from '@margoengine/physics/sea';
import { KNOT } from '@margoengine/physics/ship-ride';
import { STRUCTURAL_MATERIALS } from '@margoengine/physics/structure';

const folder = new URL('./fixtures/made-up-ship/', import.meta.url).href;
const read = (url) => readFileSync(new URL(url), 'utf8');

/** A fetch of the fixture folder, with `spec` changes to her spec file. */
const fetchWith =
  (change = (s) => s, manifest = (m) => m) =>
  async (url) => {
    const name = String(url).slice(folder.length);
    const json = JSON.parse(read(url));
    return { ok: true, status: 200, json: async () => (name === 'ship-spec.json' ? change(json) : name === 'asset.json' ? manifest(json) : json) };
  };

/** The part loader: her glTF document, its nodes, and each mesh's triangles as a gltf/pbr primitive (20 floats a vertex). */
let loads = 0;
async function load(url) {
  loads++;
  const doc = JSON.parse(read(url)),
    bytes = Buffer.from(doc.buffers[0].uri.split(',')[1], 'base64'),
    nodes = doc.nodes.map((n) => ({ name: n.name, visible: true })),
    view = (i, T) => {
      const a = doc.accessors[i],
        v = doc.bufferViews[a.bufferView];
      return new T(bytes.buffer, bytes.byteOffset + v.byteOffset, v.byteLength / 4);
    };
  const primitives = doc.nodes.map((n, nodeIndex) => {
    const p = doc.meshes[n.mesh].primitives[0],
      pos = view(p.attributes.POSITION, Float32Array),
      vertices = new Float32Array((pos.length / 3) * 20);
    for (let i = 0; i < pos.length / 3; i++) vertices.set(pos.subarray(3 * i, 3 * i + 3), 20 * i);
    const [x, y, z] = n.translation ?? [0, 0, 0];
    return { vertices, indices: view(p.indices, Uint32Array), nodeIndex, node: { name: n.name, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1] } };
  });
  return { nodes, primitives, asset: new GLTFAsset(doc, [bytes]) };
}

await Physics.load();
const calm = () => {
  const frequencies = Float64Array.from({ length: 8 }, (_, i) => 0.05 + 0.05 * i),
    directions = Float64Array.from({ length: 4 }, (_, j) => (j * Math.PI) / 2);
  return new SpectralSea({ waves: { frequencies, directions, energy: new Float64Array(32), depth: Infinity, density: 1025 } });
};

test('loadShip: her asset, her spec and her damage intent, ready to ride', async () => {
  const kestrel = await loadShip(folder, load, { fetch: fetchWith() });
  assert.equal(kestrel.id, 'made-up-destroyer');
  assert.deepEqual([kestrel.meta.kind, kestrel.meta.class, kestrel.meta.owner, kestrel.meta.hull], ['destroyer', 'Kestrel', 'Made-up Navy', 'MU-1']);
  const { ship, spec } = kestrel;
  assert.deepEqual([ship.draft, ship.depth, ship.metacentricHeight], [5, 9, 1.4]);
  assert.ok(Math.abs(ship.speed - 18 * KNOT) < 1e-12 && Math.abs(spec.topSpeed - 30 * KNOT) < 1e-12);
  assert.equal(ship.manoeuvring.length, 100);
  assert.deepEqual(spec.manoeuvring.range.outside, [], 'inside the hulls her manoeuvring model was fitted to');
  assert.equal(spec.assumed, 7);
  // The hull is read from what she draws: the data objects (compartments, openings) are hidden and left out.
  assert.deepEqual(ship.model.primitives.map((p) => p.node.name), ['Hull', 'Hatch_cover']);
  assert.deepEqual(ship.compartments.map((c) => c.name), ['fore', 'aft']);
  assert.deepEqual(ship.openings.map((o) => o.name), ['Breach', 'Door', 'Hatch']);
  assert.equal(ship.openings[0].damage, 'torpedo');
  assert.equal(ship.hatchCovers.length, 1);
  assert.equal(ship.hatchCovers[0].cover.material, STRUCTURAL_MATERIALS.shipGradeA, 'her cover is of the default steels');
});

test('loadShip refuses a spec that disagrees with itself or with her model, naming the value', async () => {
  const refuses = (change, pattern) => assert.rejects(loadShip(folder, load, { fetch: fetchWith(change) }), pattern);
  const set = (field, v) => (s) => ({ ...s, values: { ...s.values, [field]: { ...s.values[field], ...v } } });
  await refuses(set('displacement', { value: 2000 }), /value "displacement": 2000 t, but C_B L B T/);
  await refuses(({ values: { topSpeed, ...values }, ...s }) => ({ ...s, values }), /value "topSpeed": absent/);
  await refuses(set('metacentricHeight', { value: 0.1 }), /under the 0.15 m the 2008 IS Code/);
  await refuses(set('serviceSpeed', { unit: 'm/s' }), /value "serviceSpeed": unit "m\/s", expected "kn"/);
  await refuses(set('rudderArea', { assumed: '' }), /value "rudderArea": an assumed value needs its reasoning/);
  await refuses(set('length', { source: 'brochure' }), /value "length": source "brochure" is not in the file's sources/);
  await refuses(set('propellerDiameter', { value: 5.2 }), /her propeller would break the surface/);
  // A consistent spec of another ship (1.2 times as wide): her model is not that ship.
  await refuses(
    (s) => set('displacement', { value: 4756 })(set('beam', { value: 17.4 })(s)),
    /value "displacement": the model's hull displaces 3929.\d t .* not the same ship/,
  );
  await assert.rejects(
    loadShip(folder, load, { fetch: fetchWith(undefined, (m) => ({ ...m, meta: { kind: 'tug' } })) }),
    /meta.spec undefined is not given: a ship \(tug\) needs her margo-ship-spec/,
  );
  await assert.rejects(
    loadShip(folder, load, { fetch: fetchWith(undefined, (m) => ({ ...m, meta: { kind: 'prop' } })) }),
    /made-up-destroyer is a prop, not a ship/,
  );
});

test('loadFleet: three of her by query form a column and turn together from orders alone', async () => {
  const manifest = parseAssetManifest(JSON.parse(read(`${folder}asset.json`)), folder);
  loads = 0;
  const turn = Math.PI / 6,
    { ships, ride, fleet, advance } = await loadFleet({ fleet: [{ kind: 'destroyer', navy: 'Made-up Navy', count: 3 }] }, [manifest], load, {
      fetch: fetchWith(),
      physics: new Physics(null, { fixedTimestep: 1 / 60 }),
      sea: calm(),
      position: [0, 0],
      course: 0,
      orders: [{ at: 1, turn: 'together', by: turn }],
    });
  assert.equal(ships.length, 3);
  assert.equal(loads, 1, 'one asset serves the three ships and loads once');
  assert.equal(ships[0].resolved.role, 'guide');
  // On station at the start: a column 2.5 lengths apart, astern of the guide on her course, at her service speed.
  const at = (i) => [ride.ships.status(i).midship[0], ride.ships.status(i).midship[2]];
  advance(1);
  assert.ok(Math.abs(at(0)[0] - at(1)[0] - 250) < 2 && Math.abs(at(1)[0] - at(2)[0] - 250) < 2, `${at(0)} ${at(1)} ${at(2)}`);
  assert.ok(Math.abs(ride.ships.status(0).speed - 18 * 1852 / 3600) < 0.2, `guide at ${ride.ships.status(0).speed} m/s`);
  // Turned together: every ship is ordered the new course at once and comes round by her own rudder, in step with the
  // guide (a full 30 degree turn takes this hull about a minute; 20 s shows each answering, at about 3.8 s of compute a
  // simulated second for three hulls).
  advance(21);
  assert.equal(fleet.heading, turn);
  const headings = [0, 1, 2].map((i) => ride.ships.status(i).heading);
  for (let i = 0; i < 3; i++) {
    assert.ok(headings[i] > 0.05 && headings[i] < turn, `ship ${i} heading ${headings[i]}`);
    assert.ok(Math.abs(headings[i] - headings[0]) < 0.01, `ship ${i} heading ${headings[i]} against the guide's ${headings[0]}`);
  }
  for (const s of fleet.stations().slice(1)) assert.ok(Math.abs(s.along) < 10 && Math.abs(s.cross) < 5, `${s.along} ${s.cross}`);
});
