import assert from 'node:assert/strict';
import test from 'node:test';
import { Flooding } from '@margoengine/physics/seakeeping';
import { Engine, TransformStore } from '@margoengine/core/extension';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { CompartmentWater, compartmentLevel, waterPlane } from '../dist/compartment-water.js';

/** A box from (x0, y0, z0) to (x1, y1, z1), its twelve triangles wound outward (the physics compartment form). */
function cuboid([x0, y0, z0], [x1, y1, z1]) {
  return {
    vertices: [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1],
    indices: [
      0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
    ],
  };
}
const upright = { position: [0, 0, 0], rotation: [0, 0, 0, 1] };

test('upright, the level is the volume over the floor area, permeability included', () => {
  const hold = cuboid([-2, -1.5, -1], [2, 0.5, 1]);
  // 3 m^3 of water in a 4 x 2 floor at permeability 0.95 stands 3 / (8 * 0.95) above the floor.
  assert.ok(Math.abs(compartmentLevel(hold, upright, 3) - (-1.5 + 3 / 7.6)) < 1e-10);
  assert.ok(Math.abs(compartmentLevel(hold, upright, 3, 1) - (-1.5 + 3 / 8)) < 1e-10);
  assert.equal(compartmentLevel(hold, upright, 0), -1.5, 'empty: the floor');
  assert.equal(compartmentLevel(hold, upright, 100), 0.5, 'over full: the deckhead');
});

test('under heel the surface height equals the flooding solver level', () => {
  const hold = cuboid([-2, -1.5, -1], [2, 0.5, 1]);
  const flood = new Flooding([{ mesh: hold, water: 2.2 }], []);
  const state = new Float64Array(flood.words);
  flood.initialise(state);
  // Heeled 20 degrees about x and trimmed 5 about z, the hull lifted 0.7 m: no openings, so the water stays 2.2 m^3.
  const a = (20 * Math.PI) / 180,
    b = (5 * Math.PI) / 180,
    qx = [Math.sin(a / 2), 0, 0, Math.cos(a / 2)],
    qz = [0, 0, Math.sin(b / 2), Math.cos(b / 2)],
    rotation = [
      qx[3] * qz[0] + qx[0] * qz[3] + qx[1] * qz[2] - qx[2] * qz[1],
      qx[3] * qz[1] - qx[0] * qz[2] + qx[1] * qz[3] + qx[2] * qz[0],
      qx[3] * qz[2] + qx[0] * qz[1] - qx[1] * qz[0] + qx[2] * qz[3],
      qx[3] * qz[3] - qx[0] * qz[0] - qx[1] * qz[1] - qx[2] * qz[2],
    ],
    pose = { position: [0.3, 0.7, -0.2], rotation };
  flood.step(state, pose, { elevation: () => -50 }, 0, 1 / 60, 1025, 9.81);
  assert.ok(Math.abs(state[0] - 2.2) < 1e-12, 'no flow without openings');
  const solver = flood.levelOf(0, state[0]),
    drawn = compartmentLevel(hold, pose, state[0]);
  // The solver interpolates a 48-row volume table; the drawn level is the exact root. They agree to a millimetre.
  assert.ok(Math.abs(drawn - solver) < 1e-3, `drawn ${drawn} solver ${solver}`);
  // A level handed straight from the solver is the surface drawn: the cap's plane keeps exactly y <= level.
  const [nx, ny, nz, d] = waterPlane(solver);
  assert.deepEqual([nx, ny, nz], [0, -1, 0]);
  assert.equal(d, solver);
});

test('bad input is refused with a range error', () => {
  const hold = cuboid([0, 0, 0], [1, 1, 1]);
  assert.throws(() => compartmentLevel(hold, upright, -1), RangeError);
  assert.throws(() => compartmentLevel(hold, { position: [0, 0, 0], rotation: [0, 0, 0, 2] }, 1), RangeError);
  assert.throws(() => compartmentLevel({ vertices: [0, 0, 0], indices: [0, 0, 0] }, upright, 1), RangeError);
  assert.throws(() => waterPlane(NaN), RangeError);
});

// KB-WATER-COMPNORMALS1: CompartmentWater gave ClipCaps its compartment meshes with every normal zero, which a mesh
// geometry may not have, so attach threw "Mesh normals must be non-zero" for every hold (the README example included).
test('CompartmentWater attaches to an engine and shows the hold it was given', async () => {
  const { device } = mockGPU();
  const engine = new Engine(
    { width: 64, height: 36, clientWidth: 64, clientHeight: 36 },
    await TransformStore.create(32),
    { backend: 'webgpu', gpu: device, add() {}, remove() {}, render() {}, dispose() {} },
    { position: [4, 3, 5], target: [0, 0, 0] },
    null,
  );
  try {
    const hold = cuboid([-2, -1, -1], [2, 1, 1]);
    const water = CompartmentWater.attach(engine, { compartments: [hold], sections: [[0, 0, -1, 0]] });
    assert.equal(water.caps.length, 1);
    assert.equal(water.caps[0].length, 2, 'the free surface and the face on the section plane');
    water.setLevels([compartmentLevel(hold, upright, 4.5)]);
    assert.ok(Math.abs(water.levels[0] - (-1 + 4.5 / (8 * 0.95))) < 1e-9);
    water.dispose();
    // A zero-area triangle (three corners on one line) has no normal and covers no fragment: it is left out, not refused.
    const sliver = { vertices: [...hold.vertices, 0, -1, -1], indices: [...hold.indices, 0, 8, 1] };
    CompartmentWater.attach(engine, { compartments: [sliver] }).dispose();
    // A mesh with no triangle of any area holds no water to draw.
    assert.throws(
      () =>
        CompartmentWater.attach(engine, {
          compartments: [{ vertices: [0, 0, 0, 1, 0, 0, 2, 0, 0], indices: [0, 1, 2] }],
        }),
      /no triangle of any area/,
    );
  } finally {
    engine.dispose();
  }
});
