// Damage read from an asset drives the engine's own solvers, with no film file: the made-up barge of
// packages/gltf/test/fixtures/made-up-hull.gltf floods through ShipRide from the hold and breach its tags declare, when
// her schedule's torpedo fires; her lifeboat stands on its join in a StructureSolver and parts from the deck under a pull
// past the join's strength; her steel hatch cover holds below its plastic collapse load and gives way above it; and her mast, fractured by the BreakableWorld from the sites its break line gave, splits into
// cells that each lie on one side of the line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Physics } from '@margoengine/physics';
import { SpectralSea } from '@margoengine/physics/sea';
import { ShipRide } from '@margoengine/physics/ship-ride';
import { pathRoute, readSchedule, shipState } from '@margoengine/physics/schedule';
import { HatchCoverSolver, hatchCoverCapacity, STRUCTURAL_MATERIALS, StructureSolver } from '@margoengine/physics/structure';
import { PhysicsWorld, RigidSolver } from '@margoengine/physics/world';
import { BreakableWorld } from '@margoengine/physics/breakable';
import { AssetDamage } from '@margoengine/gltf/scene';
import { GLTFAsset } from '@margoengine/gltf/asset';

await Physics.load();

const doc = JSON.parse(readFileSync(new URL('../packages/gltf/test/fixtures/made-up-hull.gltf', import.meta.url), 'utf8'));
const asset = new GLTFAsset(doc, [Buffer.from(doc.buffers[0].uri.split(',')[1], 'base64')]);
const model = { nodes: doc.nodes.map((n) => ({ name: n.name, visible: true })), asset };
const hullNode = doc.nodes.find((n) => n.name === 'Hull'),
  prim = doc.meshes[hullNode.mesh].primitives[0];
const hull = { vertices: asset.accessor(prim.attributes.POSITION, 'VEC3'), indices: Array.from(asset.accessor(prim.indices, 'SCALAR')) };
const calm = () =>
  new SpectralSea({
    waves: { frequencies: Float64Array.of(0.1), directions: Float64Array.of(0), energy: new Float64Array(1), depth: Infinity, density: 1025 },
    seed: 1,
  });

test("the asset's hold and breach flood her through ShipRide when the schedule's torpedo fires", async () => {
  const damage = new AssetDamage([model]);
  const schedule = readSchedule(
    {
      format: 'margo-schedule',
      version: 1,
      reference: 'midship',
      entries: [{ start: { time: 0, at: 0, speed: 0 } }, { name: 'hit', damage: { what: 'torpedo', at: 2, cause: 'torpedo' } }],
    },
    pathRoute([
      [0, 0, 0],
      [2000, 0, 0],
    ]),
  );
  const ride = await ShipRide.create({
    physics: new Physics(null, { fixedTimestep: 1 / 60 }),
    sea: calm(),
    hullSolver: { slamming: false, greenWater: false },
    ships: [{ model: [hull], draft: 4, depth: 6, heading: 90, speed: 0, position: [0, 0], metacentricHeight: 1, schedule, ...damage.ship(STRUCTURAL_MATERIALS) }],
  });
  const state = shipState(ride, { schedule });
  const before = state.state(1.9).ship;
  assert.equal(before.compartments[0].name, 'hold');
  assert.equal(before.compartments[0].water, 0, 'dry before the torpedo');
  let listed = NaN, water = 0;
  for (let t = 2.5; t <= 15 && Number.isNaN(listed); t += 0.5) {
    const c = state.state(t).ship;
    water = c.compartments[0].water;
    if (c.list > 5) listed = t;
  }
  assert.ok(water > 0, `the hold takes water through the breach: ${water} m^3`);
  assert.ok(listed < 15, `she lists 5 degrees to starboard, the breach's side, within 15 s: ${listed} s`);
  // What the schedule fires on the asset: the breach (ShipRide opened it), the lifeboat torn off, the dented plate.
  assert.deepEqual(damage.fire(schedule.damage(Infinity)).map((f) => f.name), ['Breach', 'Lifeboat', 'Plate_intact', 'Plate_dented']);
  damage.apply(schedule.damage(3));
  assert.equal(model.nodes.find((n) => n.name === 'Plate_dented').visible, true);
});

test("the lifeboat stands on its join in a StructureSolver, and a pull past the join's strength parts it", () => {
  // A made-up davit steel: its tensile strength over the 1.2 x 3 m join is 3.6 MN.
  const steel = { name: 'davit steel', density: 7850, youngs: 2.1e11, tensile: 1e6, cohesion: 1e6, friction: 0.6, compressive: 2.5e8 };
  const { elements, connections } = new AssetDamage([model]).structure({ 'davit steel': steel });
  const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 }),
    structure = new StructureSolver('ship'),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] }).add(new RigidSolver(), { physics });
  world.add(structure, { physics, elements, connections });
  world.advance(120);
  assert.equal(structure.damage, 0, 'it stands under its own weight');
  let parted = null, frame = 120;
  structure.onFailure((f) => (parted ??= { frame, mode: f.mode }));
  const boat = structure.bodies[1];
  for (; frame <= 240 && !parted; frame++) {
    boat.resetForces().addForce([0, 4e6 * ((frame - 120) / 60), 0]);
    world.advance(frame);
  }
  assert.ok(parted, 'the join parted');
});

test('her steel hatch cover holds below its collapse load and gives way above it, from its own steel', () => {
  // The cover the asset declares, in grade A ship steel: it fails when its plate and stiffeners yield into a mechanism
  // (8 M_p / L^2 resting on its bearings), not at a head of water written into the asset.
  const [entry] = new AssetDamage([model]).hatchCovers(STRUCTURAL_MATERIALS);
  assert.equal(entry.cover.material, STRUCTURAL_MATERIALS.shipGradeA);
  const capacity = hatchCoverCapacity(entry.cover, 9.81).resting,
    settle = 0.5;
  const under = (pressure, seconds) => {
    const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60, substeps: 32 }),
      covers = new HatchCoverSolver('covers'),
      world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] }).add(new RigidSolver(), { physics });
    // A step of pressure on its top once it has taken up its weight: green water standing on it.
    world.add(covers, { physics, settle, covers: [{ cover: entry.cover, centre: entry.centre, pressure: (_x, _z, t) => (t < settle ? 0 : pressure) }] });
    try {
      for (let frame = 1; frame <= seconds * 60; frame++) {
        world.advance(frame);
        if (covers.read(0).broken) return { at: frame / 60, state: covers.read(0) };
      }
      return { at: Infinity, state: covers.read(0) };
    } finally {
      physics.dispose();
    }
  };
  const held = under(0.6 * capacity, 3);
  assert.equal(held.at, Infinity, `it holds 0.6 of its ${capacity} Pa collapse load: ${JSON.stringify(held.state)}`);
  assert.ok(held.state.utilisation < 1, 'no joint at its plastic moment');
  const failed = under(1.5 * capacity, 10);
  assert.ok(failed.at < 10, `it gives way under 1.5 of its collapse load: ${JSON.stringify(failed.state)}`);
  assert.notEqual(failed.state.mode, 'intact');
});

test('the mast breaks along its break line: every cell lies on one side of it', () => {
  const [mast] = new AssetDamage([model]).fractures();
  const physics = new Physics(null, { fixedTimestep: 1 / 60 });
  const body = new BreakableWorld(physics).add(null, { ...mast.options, position: mast.position, rotation: mast.rotation, type: 'fixed' });
  assert.equal(body.cells.length, mast.options.sites.length);
  for (const cell of body.cells)
    assert.ok(cell.boundsMax[1] <= 1e-6 || cell.boundsMin[1] >= -1e-6, `cell ${cell.index} spans the line: ${cell.boundsMin[1]} to ${cell.boundsMax[1]}`);
  assert.ok(body.cells.some((c) => c.boundsMax[1] <= 1e-6) && body.cells.some((c) => c.boundsMin[1] >= -1e-6), 'cells on both sides');
});
