// The joints lane meets the ship physics: a made-up coaster (packages/gltf/test/fixtures/made-up-ship.gltf) rides a calm
// sea on a lane under a schedule, and her rudder, screw and hatches are posed from the ride's one state: the rudder and
// shaft angles from ShipSolver's status, the hatches from the schedule's intent through shipState. Nothing here
// computes an angle of its own. No film file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Physics } from '@margoengine/physics';
import { SpectralSea } from '@margoengine/physics/sea';
import { ShipRide } from '@margoengine/physics/ship-ride';
import { readSchedule, seaLane, shipState } from '@margoengine/physics/schedule';
import { JointActuator, JointRig, ShipJoints } from '@margoengine/gltf/scene';
import { resolveMargoTags } from '../packages/gltf/dist/model-entry.js';

await Physics.load();

const doc = JSON.parse(readFileSync(new URL('../packages/gltf/test/fixtures/made-up-ship.gltf', import.meta.url), 'utf8'));
const bytes = Buffer.from(doc.buffers[0].uri.split(',')[1], 'base64');
const read = (accessor, Type, width) => {
  const a = doc.accessors[accessor], view = doc.bufferViews[a.bufferView];
  return Array.from(new Type(bytes.buffer, bytes.byteOffset + view.byteOffset, a.count * width));
};
const meshOf = (name) => doc.meshes[doc.nodes.find((n) => n.name === name).mesh].primitives[0];
resolveMargoTags(doc, (mesh) => doc.meshes[mesh].primitives.map((p) => ({ vertices: read(p.attributes.POSITION, Float32Array, 3), stride: 3 })));
const handle = (name) => ({ name, q: [0, 0, 0, 1], setQuaternion(q) { this.q = [...q]; return this; }, setPosition() { return this; } });
const nodes = doc.nodes.map((n) => handle(n.name));
const model = { nodes, asset: { doc } };

test("a made-up coaster's rudder, screw and hatches follow her ride and schedule, read from the one state", async () => {
  const hull = meshOf('Hull');
  const lane = seaLane({ waypoints: [[0, 0], [5000, 0]], width: 400, lookahead: 120 });
  const schedule = readSchedule(
    {
      format: 'margo-schedule',
      version: 1,
      reference: 'midship',
      entries: [
        { start: { time: 0, at: 0, speed: 3 } },
        { intent: { group: 'hatches', open: true, at: 4 } },
        { intent: { group: 'hatches', open: false, at: 14 } },
      ],
    },
    lane,
  );
  const ride = await ShipRide.create({
    physics: new Physics(null, { fixedTimestep: 1 / 60 }),
    sea: new SpectralSea({
      waves: { frequencies: Float64Array.of(0.1), directions: Float64Array.of(0), energy: new Float64Array(1), depth: Infinity, density: 1025 },
      seed: 1,
    }),
    // 20 m off the lane, so her autopilot puts the rudder over to come back to it.
    ships: [{ model: [{ vertices: read(hull.attributes.POSITION, Float32Array, 3), indices: read(hull.indices, Uint16Array, 1) }], draft: 2, position: [0, 20], route: lane, schedule }],
  });
  const state = shipState(ride, { schedule });
  const rig = new JointRig([model]);
  const fittings = new ShipJoints(rig, ride.ships, { rudder: 'Rudder', propeller: 'Screw' });
  const hatches = new JointActuator(rig, state, { groups: { hatches: ['Hatch_1', 'Hatch_2'] } });

  let turned = 0, last = 0;
  for (let frame = 1; frame <= 20 * 24; frame++) {
    const t = frame / 24;
    state.state(t); // advances the ride: the one place time moves
    fittings.apply();
    hatches.apply(t);
    const status = ride.ships.status(0);
    assert.equal(rig.value('Rudder'), status.rudder);
    assert.ok(Math.abs(rig.value('Screw') - status.shaft) < 1e-12);
    const step = (rig.value('Screw') - last + 2 * Math.PI) % (2 * Math.PI);
    turned += step;
    last = rig.value('Screw');
  }
  // She steers back to the lane: rudder to port (negative), as the solver orders it.
  assert.ok(ride.ships.status(0).rudder < 0, `rudder ${ride.ships.status(0).rudder}`);
  // The screw turned ahead at about the telegraph's revolutions for her 3 m/s: never astern, many turns in 20 s.
  const revolutions = ride.ships.control(0).speed === 3 ? ride.ships.revolutionsFor(0, 3) : NaN;
  assert.ok(revolutions > 0 && turned / (2 * Math.PI) > 0.5 * revolutions * 20, `${turned / (2 * Math.PI)} turns at ${revolutions} rev/s`);
  // The hatches opened at 4 s and closed again by 20 s; at 9 s they stood open, both levels alike.
  assert.equal(rig.value('Hatch_1'), 0);
  assert.equal(hatches.valueAt('Hatch_1', 9), 1.6);
  assert.equal(hatches.valueAt('Hatch_2', 9), 1.6);
  assert.ok(hatches.valueAt('Hatch_1', 4.2) > 0 && hatches.valueAt('Hatch_1', 4.2) < 1.6, 'on its way, not a jump');
});
