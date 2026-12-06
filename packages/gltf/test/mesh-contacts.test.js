// Contact intent (packages/blender/FORMAT.md): meshes declare a mode and a receiver and the frame check derives the
// points from the drawn geometry, pose and receiver: a slab as the world anchor, a block supported on it, a plaque
// attached to the block's side, a post embedded in the terrain, a crate on any `floor`; floating, sunk, steep, moved or
// unreceived meshes fail closed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GLTFAsset } from '../dist/pbr.js';
import {
  auditGLTFSceneContacts,
  bindGLTFCollisionSurfaces,
  deriveSceneContacts,
  tagMeshContact,
  verifyGLTFSceneContacts,
} from '../dist/physics.js';
import { bindTerrainContacts } from '@margoengine/terrain/contact';
import { Physics } from '@margoengine/physics';
import { setMeshSource } from '../../shared/mesh-source.js';

const QUADS = [
  [1, 3, 7, 5],
  [0, 4, 6, 2],
  [2, 6, 7, 3],
  [0, 1, 5, 4],
  [4, 5, 7, 6],
  [0, 2, 3, 1],
];
/** A closed box of `size` with its lowest corner at `at`, as a one-node model of the scene (a code-built mesh). */
function block(engine, size, at, linear = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]) {
  const id = engine.scene.meshes.size;
  const node = { name: 'mesh ' + id, id, check() {}, matrix: Float32Array.of(...linear, ...at, 1) };
  engine.store.hidden.push(false);
  engine.store.parents.push(-1);
  engine.scene.meshes.set(id, node);
  const asset = new GLTFAsset({ asset: { version: '2.0' }, nodes: [{ mesh: 0 }], meshes: [{ primitives: [{}] }] }, []);
  const vertices = new Float32Array(8 * 20);
  for (let c = 0; c < 8; c++)
    vertices.set([(c & 1) * size[0], ((c >> 1) & 1) * size[1], ((c >> 2) & 1) * size[2]], c * 20);
  const indices = Uint32Array.from(QUADS.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]));
  const part = { node, nodeIndex: 0, vertices, indices, definition: asset.doc.meshes[0].primitives[0] };
  const model = { asset, root: { name: '' }, nodes: [node], primitives: [part], engine };
  setMeshSource(node, { model, primitives: [part] });
  return model;
}
const scene = () => ({ store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } });

/** The derived samples the check met for `model` (read back from an audit with nothing missed). */
const bind = (world, models) => models.map((m) => bindGLTFCollisionSurfaces(m, world));

test('intent-tagged code-built meshes: the check derives their points; floating, sunk or detached ones fail closed', async () => {
  await Physics.load();
  const cases = [
    [0, 0, null],
    // Points are derived in the band the frame check certifies, 2 mm into the receiver to 3 mm off it (KB-CONTACT-BAND1):
    // the Last Train train's 1,225 parts 1 to 3 mm off their receivers were refused by a 1 mm and a 10 um derivation.
    [0.0025, 0, null],
    [0, 0.0025, null],
    [0.004, 0, /No supported contact for mesh 1: no vertex rests on its receiver within the contact band/],
    [0, 0.004, /No attached contact for mesh 2: no vertex lies on a face of its receiver within the contact band/],
    [0.01, 0, /No supported contact for mesh 1: no vertex rests on its receiver within the contact band/],
    [-0.01, 0, /No supported contact for mesh 1/],
    [0, 0.01, /No attached contact for mesh 2: no vertex lies on a face of its receiver/],
  ];
  for (const [lift, gap, error] of cases) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = scene();
    const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
    const box = tagMeshContact(block(engine, [1, 1, 1], [0, lift, 0]), {
      name: 'block',
      mode: 'supported',
      on: slab,
      count: 4,
    });
    const plaque = tagMeshContact(block(engine, [0.05, 0.4, 0.4], [1 + gap, 0.3 + lift, 0.3]), {
      name: 'plaque',
      mode: 'attached',
      on: box,
    });
    // Intent only: no points are stored with the asset.
    assert.equal(box.asset.doc.nodes[0].extras.margo.contact.samples, undefined);
    const bound = bind(world, [slab, box, plaque]);
    try {
      if (error) assert.throws(() => verifyGLTFSceneContacts(engine), error, JSON.stringify({ lift, gap }));
      else assert.equal(verifyGLTFSceneContacts(engine), 3);
      // An audit says how far the detached plaque stands from its receiver (1 cm), not only that it misses.
      if (error && gap) {
        const miss = auditGLTFSceneContacts(engine).misses.find((m) => m.name === 'mesh 2');
        assert.ok(Math.abs(miss.gap - gap) < 1e-4, `gap ${miss.gap}`);
        assert.ok(
          miss.message.includes(`its nearest vertex is ${gap}`) && miss.message.endsWith('m from block'),
          miss.message,
        );
      }
    } finally {
      for (const b of bound) b.dispose();
    }
  }
});

test('derived points are kept until deriveSceneContacts; a moved mesh then fails or passes at its new pose', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
  const box = tagMeshContact(block(engine, [1, 1, 1], [0, 0, 0]), { name: 'block', mode: 'supported', on: slab });
  const bound = bind(world, [slab, box]);
  try {
    assert.equal(verifyGLTFSceneContacts(engine), 2);
    // Lifted 1 cm: the points derived at rest no longer touch.
    box.nodes[0].matrix[13] = 0.01;
    assert.throws(() => verifyGLTFSceneContacts(engine), /Missing supported contact at mesh 1 vertex/);
    // Re-derived at the lifted pose: nothing rests on the slab.
    deriveSceneContacts(engine);
    assert.throws(() => verifyGLTFSceneContacts(engine), /No supported contact for mesh 1/);
    // Moved along the slab and re-derived: it stands again.
    box.nodes[0].matrix[13] = 0;
    box.nodes[0].matrix[12] = 0.5;
    deriveSceneContacts(engine);
    assert.equal(verifyGLTFSceneContacts(engine), 2);
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('receivers by surface class, the terrain, embedding and steep ground', async () => {
  await Physics.load();
  {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = scene();
    const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), {
      name: 'slab',
      mode: 'fixed',
      surface: 'floor',
    });
    const crate = tagMeshContact(block(engine, [0.5, 0.5, 0.5], [1, 0, 1]), {
      name: 'crate',
      mode: 'supported',
      on: { surface: 'floor' },
    });
    const bound = bind(world, [slab, crate]);
    try {
      assert.equal(verifyGLTFSceneContacts(engine), 2);
    } finally {
      for (const b of bound) b.dispose();
    }
    const other = scene();
    using world2 = new Physics(null, { gravity: [0, -9.81, 0] });
    const lone = tagMeshContact(block(other, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
    const stray = tagMeshContact(block(other, [0.5, 0.5, 0.5], [1, 0, 1]), {
      name: 'crate',
      mode: 'supported',
      on: { surface: 'deck' },
    });
    const b2 = bind(world2, [lone, stray]);
    try {
      assert.throws(() => verifyGLTFSceneContacts(other), /No supported contact for mesh 1: no drawn deck surface/);
      assert.match(auditGLTFSceneContacts(other).misses[0].message, /no drawn deck surface/);
    } finally {
      for (const b of b2) b.dispose();
    }
  }
  // A post rooted 0.2 m into flat terrain, a cap on it, a box on the ground; on 70 degree ground nothing rests.
  for (const [slope, error] of [
    [0, null],
    [Math.tan((70 * Math.PI) / 180), /No supported contact for mesh 2: no vertex rests/],
  ]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = scene();
    const post = tagMeshContact(block(engine, [0.2, 1, 0.2], [0, -0.2, 0]), { name: 'post', mode: 'embedded' });
    const cap = tagMeshContact(block(engine, [0.2, 0.1, 0.2], [0, 0.8, 0]), {
      name: 'cap',
      mode: 'supported',
      on: post,
    });
    // The box's lowest corner (x = 3) is on the ground y = slope * (x - 3); its base is level, so on a slope one edge rests.
    const box = tagMeshContact(block(engine, [0.4, 0.4, 0.4], [3, 0, 3]), {
      name: 'box',
      mode: 'supported',
      on: 'terrain',
    });
    using terrain = bindTerrainContacts(
      engine,
      { drawnHeightAt: (x) => (x < 2.5 ? 0 : slope * (x - 3)) },
      { holes: false, spacing: 0.01 },
    );
    const bound = bind(world, [post, cap, box]);
    try {
      if (error) assert.throws(() => verifyGLTFSceneContacts(engine), error);
      else assert.equal(verifyGLTFSceneContacts(engine), 3);
    } finally {
      for (const b of bound) b.dispose();
    }
    void terrain;
  }
  // Refusals at tag time.
  const other = scene();
  const loose = block(other, [1, 1, 1], [0, 0, 0]);
  assert.throws(() => tagMeshContact(loose, { name: 'terrain', mode: 'fixed' }), /contact name/);
  assert.throws(() => tagMeshContact(loose, { name: 'a', mode: 'resting' }), /contact mode/);
  assert.throws(() => tagMeshContact(loose, { name: 'a', mode: 'supported', on: 'table' }), /contact receiver/);
  assert.throws(
    () => tagMeshContact(loose, { name: 'a', mode: 'supported', on: 'terrain', points: [0.5, 0.5, 0.5, 0, -1, 0] }),
    /not a vertex/,
  );
  using world3 = new Physics(null, { gravity: [0, -9.81, 0] });
  const b3 = bindGLTFCollisionSurfaces(tagMeshContact(loose, { name: 'a', mode: 'fixed' }), world3);
  try {
    assert.throws(() => tagMeshContact(loose, { name: 'a', mode: 'fixed' }), /before binding/);
  } finally {
    b3.dispose();
  }
});

test('a body on two receivers (a list) derives points on both; with one gone it fails closed', async () => {
  await Physics.load();
  for (const drop of [false, true]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = scene();
    const slab = tagMeshContact(block(engine, [6, 0.1, 2], [-3, -0.1, -1]), { name: 'slab', mode: 'fixed' });
    const front = tagMeshContact(block(engine, [0.5, 0.5, 0.5], [-2, 0, 0]), {
      name: 'front',
      mode: 'supported',
      on: slab,
    });
    const rear = tagMeshContact(block(engine, [0.5, 0.5, 0.5], [1.5, 0, 0]), {
      name: 'rear',
      mode: 'supported',
      on: slab,
    });
    const body = tagMeshContact(block(engine, [4, 0.5, 0.5], [-2, 0.5, 0]), {
      name: 'body',
      mode: 'supported',
      on: [front, rear],
    });
    assert.equal(body.asset.doc.nodes[0].extras.margo.contact.target.length, 2);
    if (drop) engine.store.hidden[2] = true; // the rear block is not drawn
    const bound = bind(world, [slab, front, rear, body]);
    try {
      if (drop)
        assert.throws(
          () => verifyGLTFSceneContacts(engine),
          /No supported contact for mesh 3: its receiver .* is not drawn/,
        );
      else assert.equal(verifyGLTFSceneContacts(engine), 4);
    } finally {
      for (const b of bound) b.dispose();
    }
  }
});

test('a moving part keeps only the points that hold over its whole travel, so its open end still bears', async () => {
  await Physics.load();
  // A 1 m block on a slab ending at x = 2, sliding 0 to 1.5 m along +x (a drop window in its frame, a drawer):
  // its vertices at x = 1 leave the slab past 1 m of travel, those at x = 0 stay on it all the way.
  for (const [travel, error] of [
    [{ type: 'slide', axis: 0, min: 0, max: 1.5 }, null],
    [
      { type: 'slide', axis: 0, min: 0, max: 3 },
      /No supported contact for mesh 1: no point holds its contact over the whole slide travel 0 to 3/,
    ],
    [{ type: 'hinge', axis: 2, min: 0, max: 0.2 }, null],
  ]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = scene();
    const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
    const box = tagMeshContact(block(engine, [1, 1, 1], [0, 0, 0]), {
      name: 'block',
      mode: 'supported',
      on: slab,
      count: 8,
    });
    box.asset.doc.nodes[0].extras.margo.contact.travel = travel;
    const bound = bind(world, [slab, box]);
    try {
      if (error) {
        assert.throws(() => verifyGLTFSceneContacts(engine), error);
        continue;
      }
      assert.equal(verifyGLTFSceneContacts(engine), 2);
      if (travel.type === 'slide') {
        // At its open end: the points derived at rest are checked where the part now is. Without the sweep the
        // x = 1 points were kept and now hang 0.5 m past the slab's edge.
        box.nodes[0].matrix[12] = 1.5;
        assert.equal(verifyGLTFSceneContacts(engine), 2);
      } else {
        // A hinge about z through the block's origin corner lifts its far edge: only the x = 0 edge bears throughout.
        const c = Math.cos(0.2),
          s = Math.sin(0.2),
          m = box.nodes[0].matrix;
        m.set([c, s, 0, 0, -s, c, 0, 0]);
        assert.equal(verifyGLTFSceneContacts(engine), 2);
      }
    } finally {
      for (const b of bound) b.dispose();
    }
  }
});

test('an audited intent miss on a receiver named without a model (a surface class) still reports its gap', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
  slab.asset.doc.nodes[0].extras = {
    ...slab.asset.doc.nodes[0].extras,
    margo: { ...slab.asset.doc.nodes[0].extras?.margo, surface: 'deck' },
  };
  // 2 cm off the deck: no vertex lies on a face of its receiver.
  const plate = tagMeshContact(block(engine, [0.4, 0.05, 0.4], [0, 0.02, 0]), {
    name: 'plate',
    mode: 'attached',
    on: { surface: 'deck' },
  });
  const bound = bind(world, [slab, plate]);
  try {
    const miss = auditGLTFSceneContacts(engine).misses.find((m) => m.name === 'mesh 1');
    assert.ok(Math.abs(miss.gap - 0.02) < 1e-4, `gap ${miss.gap}`);
    // The receiver is named (its node, else its model), never `undefined`: a surface class resolves to `{ model, node }`.
    assert.match(miss.message, /its nearest vertex is 0\.0[12]\d* m from slab$/);
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('an audited miss says which derivation condition its vertices near the receiver fail', async () => {
  // A part marked supported but held against a wall beside it (the Last Train train's bench frames, audit 89fc4bfc):
  // its four vertices 1 mm off the wall are within the band, and the cast along gravity misses the wall for each.
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const wall = tagMeshContact(block(engine, [0.1, 2, 2], [1.001, -0.5, -0.5]), { name: 'wall', mode: 'fixed' });
  const bracket = tagMeshContact(block(engine, [1, 1, 1], [0, 0, 0]), { name: 'bracket', mode: 'supported', on: wall });
  const plaque = tagMeshContact(block(engine, [0.05, 0.4, 0.4], [1.111, 0.3, 0.3]), {
    name: 'plaque',
    mode: 'attached',
    on: wall,
  });
  const bound = bind(world, [wall, bracket, plaque]);
  try {
    const { misses } = auditGLTFSceneContacts(engine);
    assert.match(
      misses.find((m) => m.name === 'mesh 1').message,
      /\(of 4 vertices within 3 mm of it, the cast along gravity misses it for 4, meets its underside for 0, a face steeper than 60 degrees for 0 and a collider face that is not drawn for 0\); its nearest vertex is 0\.001 m from wall$/,
    );
    assert.match(
      misses.find((m) => m.name === 'mesh 2').message,
      /\(no vertex lies within 3 mm of it\); its nearest vertex is 0\.01 m from wall$/,
    );
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('an attached vertex beside a convex edge of its receiver holds: the cast follows the closest point, not one face', async () => {
  // A plaque corner 1 mm off a post's vertical edge, turned 45 degrees toward it (the Last Train train's bottle labels on
  // faceted bottles, lamp collars on chimneys, pantograph heads on their arms; a ship's rails and fittings on curved
  // plating): the corner lies outside both faces beside the edge, so a test inside one face found no contact at all.
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene(),
    c = Math.SQRT1_2;
  const post = tagMeshContact(block(engine, [1, 2, 1], [0, 0, 0], [c, 0, -c, 0, 0, 1, 0, 0, c, 0, c, 0]), {
    name: 'post',
    mode: 'fixed',
  });
  const plaque = tagMeshContact(block(engine, [0.05, 0.4, 0.4], [-0.051, 0.3, 0]), {
    name: 'plaque',
    mode: 'attached',
    on: post,
  });
  const bound = bind(world, [post, plaque]);
  try {
    assert.equal(verifyGLTFSceneContacts(engine), 2);
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('a supported vertex beside the top edge of its receiver bears on that edge; one beside a wall does not', async () => {
  // A block's lower edge 0.5 mm out from and 0.5 mm above a slab's top edge (the Last Train train's seat cushions on
  // their frames, cases on rack tubes; a ship's cargo on a hatch coaming): the cast along gravity passes the slab, the
  // cast toward the slab's edge is 45 degrees from gravity and bears. The bracket beside a wall still misses (above).
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const slab = tagMeshContact(block(engine, [1, 0.1, 1], [0, -0.1, 0]), { name: 'slab', mode: 'fixed' });
  const box = tagMeshContact(block(engine, [0.5, 0.5, 0.5], [-0.5005, 0.0005, 0.25]), {
    name: 'block',
    mode: 'supported',
    on: slab,
  });
  const bound = bind(world, [slab, box]);
  try {
    assert.equal(verifyGLTFSceneContacts(engine), 2);
  } finally {
    for (const b of bound) b.dispose();
  }
});
