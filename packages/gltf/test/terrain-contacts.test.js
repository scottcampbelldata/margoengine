// The drawn terrain as the contact check's world anchor (@margoengine/terrain/contact): a glTF post standing on it
// passes; floating, sunk, over a hole, or beside a second anchor fails (docs/architecture/film-contact-coverage.md).
import assert from 'node:assert/strict';
import test from 'node:test';
import { GLTFAsset } from '../dist/pbr.js';
import { bindGLTFCollisionSurfaces, terrainContactRegion, verifyGLTFSceneContacts } from '../dist/physics.js';
import { corridorBand } from '@margoengine/terrain/corridor';
import { bindTerrainContacts } from '@margoengine/terrain/contact';
import { Physics } from '@margoengine/physics';
import { setMeshSource } from '../../shared/mesh-source.js';

/** A sloped ground, y = 0.1 x, with a hole over x in [5, 6]. */
const ground = {
  drawnHeightAt: (x, z) => (Math.abs(x) < 50 && Math.abs(z) < 50 ? 0.1 * x : undefined),
  drawnHoleAt: (x) => x >= 5 && x <= 6,
};

function post(engine, x, lift, fixed = false) {
  const id = engine.scene.meshes.size;
  const node = {
    name: 'Post',
    id,
    check() {},
    matrix: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0.1 * x + lift, 0, 1),
  };
  engine.store.hidden.push(false);
  engine.store.parents.push(-1);
  engine.scene.meshes.set(id, node);
  const contact = fixed
    ? { mode: 'fixed' }
    : {
        mode: 'supported',
        samples: [{ primitive: 0, vertex: 0, target: { model: 'terrain' }, direction: [0, -1, 0] }],
      };
  const asset = new GLTFAsset(
    {
      asset: { version: '2.0' },
      ...(fixed ? { extras: { margo: { worldAnchor: 0 } } } : {}),
      nodes: [
        {
          name: 'Post',
          mesh: 0,
          extensions: { KHR_physics_rigid_bodies: { collider: { geometry: { mesh: 0 } } } },
          extras: { margo: { contact } },
        },
      ],
      meshes: [{ primitives: [{}] }],
    },
    [],
  );
  const vertices = new Float32Array(80);
  [
    [0, 0, 0],
    [0.1, 1, 0],
    [0, 1, 0.1],
    [-0.1, 1, -0.1],
  ].forEach((p, i) => vertices.set(p, i * 20));
  const part = {
    node,
    nodeIndex: 0,
    vertices,
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3, 0, 3, 1),
    definition: asset.doc.meshes[0].primitives[0],
  };
  const model = { asset, root: { name: 'post' }, nodes: [node], primitives: [part], engine };
  setMeshSource(node, { model, primitives: [part] });
  return model;
}

test('a glTF post on the drawn terrain is anchored; floating, sunk, holed or doubly anchored ones fail', async () => {
  await Physics.load();
  const cases = [
    [{ x: 2, lift: 0 }, null],
    [{ x: 2, lift: 0.01 }, /Missing supported contact with the terrain at Post vertex 0/],
    [{ x: 2, lift: -0.01 }, /Missing supported contact with the terrain at Post vertex 0/],
    [{ x: 5.5, lift: 0 }, /Missing supported contact with the terrain/],
    [{ x: 80, lift: 0 }, /Missing supported contact with the terrain/],
    [{ x: 2, lift: 0, fixed: true }, /Two world anchors: the terrain and Post/],
  ];
  for (const [{ x, lift, fixed }, error] of cases) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = { store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } };
    const model = post(engine, x, lift, fixed);
    const surfaces = bindGLTFCollisionSurfaces(model, world);
    using terrain = bindTerrainContacts(engine, ground);
    try {
      if (error) assert.throws(() => verifyGLTFSceneContacts(engine), error, JSON.stringify({ x, lift, fixed }));
      else assert.equal(verifyGLTFSceneContacts(engine), 1);
      assert.throws(() => bindTerrainContacts(engine, ground), /already has a contact terrain/);
    } finally {
      surfaces.dispose();
    }
    void terrain;
  }
  // Without a bound terrain a terrain target resolves to nothing.
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = { store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } };
  const surfaces = bindGLTFCollisionSurfaces(post(engine, 2, 0), world);
  try {
    assert.throws(
      () => verifyGLTFSceneContacts(engine),
      /Unresolved supported contact at Post vertex \d+: target .* is not a drawn receiver/,
    );
  } finally {
    surfaces.dispose();
  }
});

test("a scene's terrain contacts, read before the terrain is bound, are a corridor band region: discs where they stand", async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = { store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } };
  // Three posts, two of them 0.1 m apart (one point), one 40 m off.
  const surfaces = [2, 2.1, 40].map((x) => bindGLTFCollisionSurfaces(post(engine, x, 0), world));
  try {
    const region = terrainContactRegion(engine, { radius: 1.5 });
    assert.equal(region.radius, 1.5);
    assert.deepEqual(
      region.points.map(([x, z]) => [+x.toFixed(3), z]),
      [
        [2, 0],
        [40, 0],
      ],
    );
    // As a band region: survey ground kept round each post, none between them.
    const band = corridorBand({ heights: (x, z) => 0.1 * x, spacing: 0.5, regions: [region] });
    for (const x of [2, 2.1, 40, 41.4]) assert.equal(band.weightAt(x, 0), 1, String(x));
    assert.equal(band.contains(20, 0), false);
    assert.throws(() => terrainContactRegion(engine, { radius: 0 }), RangeError);
  } finally {
    for (const s of surfaces) s.dispose();
  }
});
