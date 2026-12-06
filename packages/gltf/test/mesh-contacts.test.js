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
  seatSceneContacts,
  tagMeshContact,
  terrainContactRegion,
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
      // Past 2 m of travel the block has left the slab: no point and no part of its surface still bears.
      /No supported contact for mesh 1: its surface leaves its guide at slide 2\.01 of 0 to 3/,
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

test('a slider bears surface to surface: different sections of it pass over its bearing, but it never leaves it', async () => {
  await Physics.load();
  // A 1 m block sliding along +x over a 0.2 m pad (x 0.9 to 1.1), the pad its only receiver (a coupling pin through
  // its link, a rod through its gland). Only its corner at x = 1 rests on the pad at rest, and that corner is off the
  // pad past 0.1 m of travel: no one vertex holds over the travel, yet the block's underside covers the pad all the
  // way to 1.1 m. Past that it has slid off the pad, which fails.
  for (const [max, error] of [
    [1, null],
    [1.5, /No supported contact for mesh 1: its surface leaves its guide at slide 1\.11 of 0 to 1\.5/],
  ]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = scene();
    const pad = tagMeshContact(block(engine, [0.2, 0.1, 1], [0.9, -0.1, -0.5]), { name: 'pad', mode: 'fixed' });
    const slider = tagMeshContact(block(engine, [1, 0.2, 0.5], [0, 0, -0.25]), {
      name: 'slider',
      mode: 'supported',
      on: pad,
    });
    slider.asset.doc.nodes[0].extras.margo.contact.travel = {
      type: 'slide',
      axis: 0,
      min: 0,
      max,
    };
    const bound = bind(world, [pad, slider]);
    try {
      if (error) {
        assert.throws(() => verifyGLTFSceneContacts(engine), error);
        continue;
      }
      assert.equal(verifyGLTFSceneContacts(engine), 2);
      // Mid-travel and at the far end the points are derived again at the pose drawn: the corners at rest are off the pad.
      for (const x of [0.5, 1]) {
        slider.nodes[0].matrix[12] = x;
        assert.equal(verifyGLTFSceneContacts(engine), 2, `at ${x} m`);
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

/** `block`, with a contact face set: the `_MARGO_CONTACT` attribute (1 inside, 0 outside) of each of its 8 corners. */
function faceSetBlock(engine, size, at, inside) {
  const model = block(engine, size, at);
  const bytes = new Uint8Array(Float32Array.from({ length: 8 }, (_, c) => (inside(c) ? 1 : 0)).buffer);
  const doc = {
    asset: { version: '2.0' },
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { _MARGO_CONTACT: 0 } }] }],
    buffers: [{ byteLength: 32 }],
    bufferViews: [{ buffer: 0, byteLength: 32 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: 'SCALAR' }],
  };
  model.asset = new GLTFAsset(doc, [bytes]);
  model.primitives[0].definition = doc.meshes[0].primitives[0];
  return model;
}

test('a contact face set (margo:contactFaces, _MARGO_CONTACT): only its vertices bear, and an audit says when none can', async () => {
  // A block half off its slab: its corners at x = 0 hang 0.5 m past the slab's edge and its corners at x = 1 stand on it.
  // With every vertex allowed it stands on the x = 1 corners; with only the x = 0 corners in its face set it has nothing
  // to stand on, and with only the x = 1 corners it stands. A plaque whose face set leaves out its back face is not held.
  await Physics.load();
  const corner = (c, axis) => (c >> axis) & 1;
  for (const [inside, error] of [
    [() => true, null],
    [(c) => corner(c, 0) === 0, /No supported contact for mesh 1/],
    [(c) => corner(c, 0) === 1, null],
  ]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = scene();
    const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
    const box = tagMeshContact(faceSetBlock(engine, [1, 1, 1], [-2.5, 0, 0], inside), {
      name: 'block',
      mode: 'supported',
      on: slab,
    });
    const bound = bind(world, [slab, box]);
    try {
      if (!error) assert.equal(verifyGLTFSceneContacts(engine), 2);
      else {
        assert.throws(() => verifyGLTFSceneContacts(engine), error);
        assert.match(
          auditGLTFSceneContacts(engine).misses.find((m) => m.name === 'mesh 1').message,
          /\(all 2 vertices within 3 mm of it lie outside its contact face set\)/,
        );
      }
    } finally {
      for (const b of bound) b.dispose();
    }
  }
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const post = tagMeshContact(block(engine, [1, 2, 1], [0, 0, 0]), { name: 'post', mode: 'fixed' });
  // The plaque's back face is its x = 0 corners, on the post's x = 1 face; its face set holds only its front.
  const plaque = tagMeshContact(faceSetBlock(engine, [0.05, 0.4, 0.4], [1, 0.3, 0.3], (c) => corner(c, 0) === 1), {
    name: 'plaque',
    mode: 'attached',
    on: post,
  });
  const bound = bind(world, [post, plaque]);
  try {
    assert.throws(() => verifyGLTFSceneContacts(engine), /No attached contact for mesh 1/);
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('a sliding part whose last points end on its guide edge keeps them, as the frame check judges them (review C6)', async () => {
  // A block slides 0.75005 m along +x on a slab ending at x = 1: at the end of its travel its trailing vertices stand
  // 0.05 mm past the slab's edge, 0.5 mm above its top. The exact cast down passes the edge; the frame check holds them,
  // because the witness segment passes the slab's top face within the float32 tolerance (witnessTouchesFacingSurface,
  // KB-CONTACT-EDGE1). The sweep must judge each step the same way, or it keeps no point and refuses a part that holds.
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const slab = tagMeshContact(block(engine, [1, 0.1, 1], [0, -0.1, 0]), { name: 'slab', mode: 'fixed' });
  const box = tagMeshContact(block(engine, [0.5, 0.5, 0.5], [0.25, 0.0005, 0.25]), {
    name: 'block',
    mode: 'supported',
    on: slab,
  });
  box.asset.doc.nodes[0].extras.margo.contact.travel = { type: 'slide', axis: 0, min: 0, max: 0.75005 };
  box.asset.doc.nodes[0].translation = [0.25, 0.0005, 0.25];
  const bound = bind(world, [slab, box]);
  try {
    assert.equal(verifyGLTFSceneContacts(engine), 2);
    box.nodes[0].matrix[12] = 1.00005;
    assert.equal(verifyGLTFSceneContacts(engine), 2);
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('terrainContactRegion reads contact intent: an embedded or terrain-supported part gives its ground line', async () => {
  // Before any terrain is bound a part with intent has no points yet, so the region listed none of it and a streamed
  // terrain was free to move the ground under it. Its ground line is its vertices within 0.5 m of its lowest: the post
  // embedded at x = 10 gives its four foot corners; the crate supported on the terrain at x = 20 its four lower corners,
  // and with a face set only the corners in it.
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const anchor = tagMeshContact(block(engine, [1, 1, 1], [-30, 5, 0]), { name: 'mast', mode: 'fixed' });
  const post = tagMeshContact(block(engine, [1, 3, 1], [10, 0, 0]), { name: 'post', mode: 'embedded' });
  const crate = tagMeshContact(faceSetBlock(engine, [1, 1, 1], [20, 0, 0], (c) => (c & 1) === 0), {
    name: 'crate',
    mode: 'supported',
    on: 'terrain',
  });
  const bound = bind(world, [anchor, post, crate]);
  try {
    const { points } = terrainContactRegion(engine, { radius: 2, merge: 0.25 });
    assert.deepEqual(
      points.map(([x, z]) => [x, z]).sort((a, b) => a[0] - b[0] || a[1] - b[1]),
      [
        [10, 0],
        [10, 1],
        [11, 0],
        [11, 1],
        [20, 0],
        [20, 1],
      ],
    );
  } finally {
    for (const b of bound) b.dispose();
  }
});

/** Gives a code-built block a movable root: its position is the node's translation (what a loaded model's root does). */
function movable(model) {
  const m = model.nodes[0].matrix;
  model.root = {
    name: model.nodes[0].name,
    id: model.nodes[0].id,
    get position() {
      return { x: m[12], y: m[13], z: m[14] };
    },
    setPosition([x, y, z]) {
      m[12] = x;
      m[13] = y;
      m[14] = z;
    },
  };
  return model;
}

test('seatSceneContacts settles a supported part onto its receiver along gravity before its points are sampled', async () => {
  await Physics.load();
  for (const [lift, travel] of [
    [0.005, 0.005],
    [0.2, 0.2],
    [-0.003, -0.003],
  ]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const engine = scene();
    const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
    const crate = movable(
      tagMeshContact(block(engine, [1, 1, 1], [0, lift, 0]), { name: 'crate', mode: 'supported', on: slab, count: 4 }),
    );
    const bound = bind(world, [slab, crate]);
    try {
      // Floating 5 mm or 20 cm, or sunk 3 mm: the frame check refuses it where it was placed.
      assert.throws(() => verifyGLTFSceneContacts(engine), /No supported contact for mesh 1/);
      const moved = seatSceneContacts(crate);
      assert.ok(Math.abs(moved - travel) < 1e-4, `travel ${moved} for lift ${lift}`);
      assert.ok(Math.abs(crate.nodes[0].matrix[13]) < 1e-4, `seated at ${crate.nodes[0].matrix[13]}`);
      assert.equal(verifyGLTFSceneContacts(engine), 2);
    } finally {
      for (const b of bound) b.dispose();
    }
  }
  // Out of reach: 1 m above with the default 0.5 m reach, it throws and stays put.
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
  const crate = movable(tagMeshContact(block(engine, [1, 1, 1], [0, 1, 0]), { name: 'crate', mode: 'supported', on: slab }));
  const bound = bind(world, [slab, crate]);
  try {
    assert.throws(() => seatSceneContacts(crate), /No supported part of mesh 1 meets its receiver within 0.5 m along gravity/);
    assert.equal(crate.nodes[0].matrix[13], 1);
    assert.equal(seatSceneContacts(crate, { maxDistance: 1.5 }) > 0.99, true);
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('seatSceneContacts seats a part supported on the terrain onto the drawn ground, by bisection along gravity', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  // Ground at 0.3 m; the crate placed 0.12 m above it.
  using terrain = bindTerrainContacts(engine, { drawnHeightAt: () => 0.3 }, { holes: false, spacing: 0.01 });
  const crate = movable(
    tagMeshContact(block(engine, [1, 1, 1], [0, 0.42, 0]), { name: 'crate', mode: 'supported', on: 'terrain', count: 4 }),
  );
  const bound = bind(world, [crate]);
  try {
    assert.throws(() => verifyGLTFSceneContacts(engine), /No supported contact for mesh 0/);
    const moved = seatSceneContacts(crate);
    assert.ok(Math.abs(moved - 0.12) < 1e-4, `travel ${moved}`);
    assert.equal(verifyGLTFSceneContacts(engine), 1);
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('a part that offers the surface class it is attached to never receives itself: stacked holds, floating fails', async () => {
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), {
    name: 'slab',
    mode: 'fixed',
    surface: 'mount',
  });
  // A wall on the slab and a sign on the wall's face: each offers `mount` and is attached to any `mount`.
  const wall = tagMeshContact(block(engine, [2, 1, 0.1], [-1, 0, 0]), {
    name: 'wall',
    mode: 'attached',
    surface: 'mount',
    on: { surface: 'mount' },
  });
  const sign = tagMeshContact(block(engine, [0.5, 0.3, 0.02], [-0.25, 0.4, 0.1]), {
    name: 'sign',
    mode: 'attached',
    surface: 'mount',
    on: { surface: 'mount' },
  });
  // A board a metre clear of everything, offering `mount` itself: only its own faces are near it.
  const board = tagMeshContact(block(engine, [0.5, 0.3, 0.02], [0, 3, 1]), {
    name: 'board',
    mode: 'attached',
    surface: 'mount',
    on: { surface: 'mount' },
  });
  const bound = bind(world, [slab, wall, sign, board]);
  try {
    const misses = auditGLTFSceneContacts(engine).misses;
    assert.deepEqual([...new Set(misses.map((m) => m.name))], ['mesh 3'], JSON.stringify(misses.map((m) => m.message)));
    assert.throws(() => verifyGLTFSceneContacts(engine), /mesh 3/);
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('points derived on one level of a class receiver are derived again when another level is drawn (KB-CONTACT-PROXYTARGET1)', async () => {
  // Two levels of one floor (LOD0 and LOD2 of a track's rails), one drawn at a time, both offering `floor`; a crate on
  // any `floor`. Its points derived while LOD2 was drawn named LOD2's node, and after the hand-over to LOD0 the cached
  // points still named it: "is not a drawn receiver", though the crate stood on the drawn floor.
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
  const near = tagMeshContact(block(engine, [2, 0.1, 2], [-1, 0, -1]), {
    name: 'near',
    mode: 'supported',
    surface: 'floor',
    on: slab,
  });
  const far = tagMeshContact(block(engine, [2, 0.1, 2], [-1, 0, -1]), {
    name: 'far',
    mode: 'supported',
    surface: 'floor',
    on: slab,
  });
  const crate = tagMeshContact(block(engine, [0.5, 0.5, 0.5], [-0.25, 0.1, -0.25]), {
    name: 'crate',
    mode: 'supported',
    on: { surface: 'floor' },
  });
  const bound = bind(world, [slab, near, far, crate]);
  const show = (level) => [near, far].forEach((m, i) => (engine.store.hidden[m.nodes[0].id] = i !== level));
  try {
    show(1);
    assert.equal(verifyGLTFSceneContacts(engine), 3);
    show(0);
    assert.equal(verifyGLTFSceneContacts(engine), 3);
    assert.deepEqual(auditGLTFSceneContacts(engine).misses, []);
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('derived points keep a witness on every receiver a part meets, so a sparse spread keeps its path to the anchor (KB-CONTACT-ANCHORNAME1)', async () => {
  // A wall hung from a fixed ceiling, a base plate attached under it, each on any `mount`. With one point the
  // farthest-point spread took a base corner and dropped the ceiling, the wall's only path to the anchor (a kit car's
  // walls kept 8 corners on its roof and trim and dropped the underframe): the frame check stopped with no part named.
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  // The base first, so its points come first among the wall's equally far corners.
  const base = tagMeshContact(block(engine, [1, 0.1, 0.2], [-0.5, 0.9, -0.1]), {
    name: 'base',
    mode: 'attached',
    surface: 'mount',
    on: { surface: 'mount' },
  });
  const ceiling = tagMeshContact(block(engine, [2, 0.1, 2], [-1, 3, -1]), {
    name: 'ceiling',
    mode: 'fixed',
    surface: 'mount',
  });
  const wall = tagMeshContact(block(engine, [1, 2, 0.2], [-0.5, 1, -0.1]), {
    name: 'wall',
    mode: 'attached',
    surface: 'mount',
    on: { surface: 'mount' },
    count: 1,
  });
  const bound = bind(world, [ceiling, wall, base]);
  try {
    assert.equal(verifyGLTFSceneContacts(engine), 3);
  } finally {
    for (const b of bound) b.dispose();
  }
});

test('the anchor-path stop names each unreached part and its nearest attempted path, and the audit lists them (KB-CONTACT-ANCHORNAME1)', async () => {
  // Two blocks each attached to the other's side hold every contact yet bear only on each other: the frame check
  // stopped with "An assembly has no verified contact path to its world anchor" and named neither, and the audit did
  // not run the check at all, so a CPU audit passed what the GPU frame check refused.
  await Physics.load();
  using world = new Physics(null, { gravity: [0, -9.81, 0] });
  const engine = scene();
  const slab = tagMeshContact(block(engine, [4, 0.1, 4], [-2, -0.1, -2]), { name: 'slab', mode: 'fixed' });
  const left = block(engine, [1, 1, 1], [10, 2, 0]),
    right = block(engine, [1, 1, 1], [11, 2, 0]);
  tagMeshContact(left, { name: 'left', mode: 'attached', surface: 'east', on: { surface: 'west' } });
  tagMeshContact(right, { name: 'right', mode: 'attached', surface: 'west', on: { surface: 'east' } });
  const crate = tagMeshContact(block(engine, [1, 1, 1], [0, 0, 0]), { name: 'crate', mode: 'supported', on: slab });
  const bound = bind(world, [slab, left, right, crate]);
  try {
    assert.throws(
      () => verifyGLTFSceneContacts(engine),
      (error) =>
        /no verified contact path to its world anchor: 2 parts unreached; mesh 1 -> mesh 2, which loops back to mesh 1; mesh 2 -> mesh 1, which loops back to mesh 2$/.test(
          error.message,
        ) && error.unanchored.map((u) => u.name).join() === 'mesh 1,mesh 2',
    );
    const audit = auditGLTFSceneContacts(engine);
    assert.deepEqual(audit.misses, []);
    assert.equal(audit.anchored, true);
    assert.deepEqual(
      audit.unanchored.map((u) => u.path),
      [
        ['mesh 1', 'mesh 2'],
        ['mesh 2', 'mesh 1'],
      ],
    );
  } finally {
    for (const b of bound) b.dispose();
  }
});
