// The search-name entries (buoyancy, cloth, ropes, ...) only re-export: each must load through the package export map and
// hand back the very same objects as the entry that owns them, so one name never forks a solver.
import assert from 'node:assert/strict';
import test from 'node:test';

const owners = {
  buoyancy: [['@margoengine/physics/loads', ['floating']]],
  cloth: [
    ['@margoengine/physics/soft', ['SoftBody']],
    ['@margoengine/physics/gpu-cloth', ['GPUCloth']],
  ],
  ropes: [
    ['@margoengine/physics/rod', ['Rod']],
    ['@margoengine/physics/wrapped-rope', ['WrappedRope']],
    ['@margoengine/physics/mooring', ['MooringLine']],
  ],
  fracture: [['@margoengine/physics/breakable', null]],
  vehicles: [['@margoengine/physics', ['Vehicle', 'Motorcycle', 'TrackedVehicle', 'Drivetrain', 'pacejkaTyre']]],
  character: [['@margoengine/physics', ['CharacterController', 'DynamicCharacter']]],
  joints: [['@margoengine/physics', ['PhysicsJoint', 'addUniversalJoint', 'addWheelJoint']]],
  'soft-bodies': [['@margoengine/physics/soft', ['SoftBody']]],
  hair: [['@margoengine/physics/strands', null]],
  explosions: [['@margoengine/physics/explosive', null]],
};

for (const [name, sources] of Object.entries(owners))
  test(`physics/${name} re-exports its owners without forking them`, async () => {
    const entry = await import(`@margoengine/physics/${name}`);
    assert.ok(Object.keys(entry).length > 0, `${name} exports something`);
    for (const [source, wanted] of sources) {
      const owner = await import(source);
      // An entry with no listed names must still carry every export of its owner.
      const keys = wanted ?? Object.keys(owner);
      assert.ok(keys.length > 0, `${source} exports something`);
      for (const key of keys) {
        assert.ok(key in owner, `${source} exports ${key}`);
        assert.equal(entry[key], owner[key], `${name}.${key} is ${source}'s ${key}`);
      }
    }
  });
