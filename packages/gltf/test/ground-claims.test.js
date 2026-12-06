// Engine-owned ground claims (film contact coverage, section 5): a mesh a package rooted in the terrain is met against
// the drawn ground at every ring point on its own lowest level, with one engine sink range (GROUND_EMBED_MAX); a
// floating, buried, tilted or forged claim, a ring off the mesh's bottom, or no contact terrain fails.
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyGLTFSceneContacts } from '../dist/physics.js';
import { bindTerrainContacts } from '@margoengine/terrain/contact';
import { GROUND_EMBED_MAX, setGroundClaim } from '../../shared/ground-claim.js';
import { setMeshSource } from '../../shared/mesh-source.js';

// A 1 m stem block from local y = 0 to 2, scaled 2 at (10, y, -4): its bottom sits at world y.
const vertices = new Float32Array([-0.5, 0, -0.5, 0, 1, 0, 0.5, 0, 0.5, 0, 1, 0, 0, 2, 0, 0, 1, 0]);
const ring = [0.3, 0, 0, -0.3, 0, 0, 0, 0, 0.3];
function scene(y, { matrix, points = ring } = {}) {
  const engine = { store: { hidden: [false], parents: [-1], tick() {} }, scene: { meshes: new Map() } };
  const mesh = {
    id: 0,
    name: 'Stem',
    geometry: { vertices },
    matrix: matrix ?? Float32Array.of(2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 10, y, -4, 1),
  };
  engine.scene.meshes.set(0, mesh);
  setGroundClaim(mesh, '@margoengine/biomes/conifer-stands', points);
  return engine;
}
const ground = { drawnHeightAt: (x) => 100 + 0.01 * x, drawnHoleAt: () => false }; // 100.1 at x = 10

function check(engine) {
  using terrain = bindTerrainContacts(engine, ground);
  void terrain;
  return verifyGLTFSceneContacts(engine);
}

test('a rooted mesh passes buried 0 to GROUND_EMBED_MAX in the drawn ground and fails floating or deeper', () => {
  assert.equal(GROUND_EMBED_MAX, 0.5);
  assert.equal(check(scene(99.8)), 1);
  // Floating 5 cm: no tolerance carried by the claim lets it pass.
  assert.throws(() => check(scene(100.15)), /Missing embedded contact with the terrain at Stem ground point 0/);
  assert.throws(() => check(scene(99.3)), /Missing embedded contact with the terrain at Stem/);
  assert.throws(() => verifyGLTFSceneContacts(scene(99.8)), /Unresolved ground claim for Stem/);
});

test('a claim must sit on its own mesh: on the bottom, upright, issued by the package', () => {
  // A canopy point 1 m up the mesh, or outside its footprint, is not where it meets the ground.
  assert.throws(() => check(scene(99.8, { points: [0, 1, 0] })), /off the bottom of Stem: point 0/);
  assert.throws(() => check(scene(99.8, { points: [0.9, 0, 0] })), /off the bottom of Stem/);
  // Tipped 90 degrees about z: the producer's ring assumes an upright mesh, so the check refuses it.
  assert.throws(
    () => check(scene(99.8, { matrix: Float32Array.of(0, 2, 0, 0, -2, 0, 0, 0, 0, 0, 2, 0, 10, 99.8, -4, 1) })),
    /not upright/,
  );
  // A film writing a claim straight into the registry.
  const forged = scene(99.8);
  globalThis[Symbol.for('margoengine.ground-claims.v1')].set(
    forged.scene.meshes.get(0),
    Object.freeze({ owner: '@margoengine/x', ring: Float64Array.from(ring) }),
  );
  assert.throws(() => check(forged), /ground claim was not issued by its package: Stem/);
  // A claim cannot stand in for a model's own collision.
  const dual = scene(99.8);
  setMeshSource(dual.scene.meshes.get(0), { primitives: [] });
  assert.throws(() => check(dual), /ground-claimed mesh also has a model mesh source/);
  assert.throws(() => setGroundClaim({}, '@margoengine/x', [0, 0]), /ring/);
});
