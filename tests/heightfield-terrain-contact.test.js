// A heightfield ground mesh drawn by @margoengine/terrain owns its collision surface (KB-TERRAIN-MESHCONTACT1): the
// per-frame contact check (packages/shared/scene-contacts.js) refused the library-check page's plain heightfield mesh
// with "Missing model-owned collision for drawn mesh terrain", since no terrain path tied a drawn mesh to the contact
// terrain. `heightfieldTerrain` draws the mesh and binds the same triangles as the contact terrain; the check takes that
// mesh as the world anchor, and only while it still draws the given geometry, unmoved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry } from '@margoengine/core';
import { bindTerrainContacts, heightfieldTerrain } from '@margoengine/terrain/contact';
import { verifyGLTFSceneContacts } from '@margoengine/gltf/physics';
import { setGroundClaim } from '../packages/shared/ground-claim.js';

const identity = () => Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
function world() {
  const meshes = new Map(),
    engine = {
      store: { hidden: [], parents: [] },
      scene: { meshes },
      createMesh() {
        const mesh = {
          id: meshes.size,
          name: '',
          geometry: null,
          matrix: identity(),
          setGeometry(g) {
            this.geometry = g;
            return this;
          },
          dispose: () => meshes.delete(mesh.id),
        };
        meshes.set(mesh.id, mesh);
        engine.store.hidden.push(false);
        engine.store.parents.push(-1);
        return mesh;
      },
    };
  return engine;
}
const hills = (x, z) => 0.6 * Math.sin(x / 7) * Math.cos(z / 9) + 0.01 * x;
const grid = { size: [64, 64], resolution: 16 };
/** A 1 m box rooted 10 cm into the ground at (x, z), claimed by a package: one surface the check must meet. */
function claimedBox(engine, ground, x, z) {
  const box = engine.createMesh();
  box.name = 'post';
  box.geometry = new Geometry([0, 0, 0, 0.2, 0, 0, 0, 1, 0], [0, 1, 0, 0, 1, 0, 0, 1, 0], [0, 1, 2]);
  box.matrix[12] = x;
  box.matrix[13] = 0;
  box.matrix[14] = z;
  // Seat it 10 cm into the drawn ground, found by the contact surface alone: a cast down from above meets it.
  let lo = -10,
    hi = 10;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (ground.witness([x, mid, z], [0, -1, 0], 20)) hi = mid;
    else lo = mid;
  }
  box.matrix[13] = hi - 0.1;
  setGroundClaim(box, '@margoengine/terrain', [0, 0, 0]);
  return box;
}

test('a heightfield ground mesh is the contact terrain itself, not a drawn mesh with no collision', () => {
  const engine = world();
  using ground = heightfieldTerrain(engine, hills, grid);
  assert.equal(ground.mesh.name, 'terrain');
  assert.equal(engine.scene.meshes.size, 1);
  // The mesh alone passes the ownership check; zero surfaces is still no pass.
  assert.throws(() => verifyGLTFSceneContacts(engine), /No physical surfaces verified/);
  claimedBox(engine, ground, 3.3, -7.1);
  assert.equal(verifyGLTFSceneContacts(engine), 1);
  // The contact surface is the drawn triangles: every mesh vertex lies on it.
  const v = ground.mesh.geometry.vertices ?? ground.mesh.geometry.positions;
  for (let i = 0; i < v.length; i += 6 * 37) {
    const [x, y, z] = [v[i], v[i + 1], v[i + 2]];
    if (Math.abs(x) >= 32 || Math.abs(z) >= 32) continue;
    assert.ok(ground.witness([x, y + 1e-3, z], [0, -1, 0], 2e-3), `vertex at ${x}, ${z}`);
  }
  // Moved or given other geometry, it no longer draws the bound ground: refused again.
  ground.mesh.matrix[13] = 0.5;
  assert.throws(() => verifyGLTFSceneContacts(engine), /Missing model-owned collision for drawn mesh terrain/);
  ground.mesh.matrix[13] = 0;
  const own = ground.mesh.geometry;
  ground.mesh.geometry = new Geometry([0, 0, 0, 1, 0, 0, 0, 0, 1], [0, 1, 0, 0, 1, 0, 0, 1, 0], [0, 1, 2]);
  assert.throws(() => verifyGLTFSceneContacts(engine), /Missing model-owned collision for drawn mesh terrain/);
  ground.mesh.geometry = own;
  assert.equal(verifyGLTFSceneContacts(engine), 1);
  // No film can make another mesh the terrain's: the binding is frozen.
  assert.throws(() => {
    ground.draws = () => true;
  }, TypeError);
});

test('a mesh beside a terrain bound by bindTerrainContacts still needs its own collision', () => {
  const engine = world();
  using ground = bindTerrainContacts(engine, { drawnHeightAt: () => 0 }, { holes: false });
  const mesh = engine.createMesh().setGeometry(new Geometry([0, 0, 0, 1, 0, 0, 0, 0, 1], [0, 1, 0, 0, 1, 0, 0, 1, 0], [0, 1, 2]));
  mesh.name = 'terrain';
  assert.equal(ground.draws(mesh), false);
  assert.throws(() => verifyGLTFSceneContacts(engine), /Missing model-owned collision for drawn mesh terrain/);
  assert.throws(() => {
    ground.draws = () => true;
  }, TypeError);
});
