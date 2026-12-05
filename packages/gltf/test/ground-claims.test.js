// Engine-owned ground claims (film contact coverage, section 5): a mesh a package rooted in the terrain is met against
// the drawn ground at every ring point within its embed band; floating, buried, or without a contact terrain it fails.
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyGLTFSceneContacts } from '../dist/physics.js';
import { bindTerrainContacts } from '@margoengine/terrain/contact';
import { setGroundClaim } from '../../shared/ground-claim.js';
import { setMeshSource } from '../../shared/mesh-source.js';

function scene(y) {
  const engine = { store: { hidden: [false], parents: [-1], tick() {} }, scene: { meshes: new Map() } };
  const mesh = { id: 0, name: 'Spruce hero', geometry: {}, matrix: Float32Array.of(2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 10, y, -4, 1) };
  engine.scene.meshes.set(0, mesh);
  // Ground line 0.15 local (0.3 m world) above the origin, embed 0.3 m.
  setGroundClaim(mesh, '@margoengine/biomes/conifer-stands', [0.3, 0.15, 0, -0.3, 0.15, 0, 0, 0.15, 0.3], 0.3);
  return engine;
}

test('a rooted mesh passes on the drawn ground and fails floating, buried or with no contact terrain', () => {
  const ground = { drawnHeightAt: (x) => 100 + 0.01 * x, drawnHoleAt: () => false };
  for (const [y, error] of [
    [99.8, null],
    [100.15, /Missing embedded contact with the terrain at Spruce hero ground point 0/],
    [99.3, /Missing embedded contact with the terrain at Spruce hero/],
  ]) {
    const engine = scene(y);
    using terrain = bindTerrainContacts(engine, ground);
    if (error) assert.throws(() => verifyGLTFSceneContacts(engine), error, String(y));
    else assert.equal(verifyGLTFSceneContacts(engine), 1);
    void terrain;
  }
  assert.throws(() => verifyGLTFSceneContacts(scene(99.8)), /Unresolved ground claim for Spruce hero/);
  // A claim cannot stand in for a model's own collision: a mesh with a model mesh source and a claim fails.
  const dual = scene(99.8);
  setMeshSource(dual.scene.meshes.get(0), { primitives: [] });
  {
    using terrain = bindTerrainContacts(dual, { drawnHeightAt: () => 100, drawnHoleAt: () => false });
    assert.throws(() => verifyGLTFSceneContacts(dual), /ground-claimed mesh also has a model mesh source/);
    void terrain;
  }
  assert.throws(() => setGroundClaim({}, '@margoengine/x', [0, 0], 0.1), /ring/);
  assert.throws(() => setGroundClaim({}, '@margoengine/x', [0, 0, 0], 0), RangeError);
});
