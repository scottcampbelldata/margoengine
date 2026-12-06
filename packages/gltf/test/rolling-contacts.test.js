// Rail-driven wheelsets (docs/architecture/film-contact-coverage.md, section 6): Blender's rolling tags resolve, and
// the frame check requires each tread circle to meet a drawn rail-class receiver at the declared radius.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GLTFAsset } from '../dist/pbr.js';
import { resolveMargoTags } from '../dist/model-entry.js';
import { bindGLTFCollisionSurfaces, verifyGLTFSceneContacts } from '../dist/physics.js';
import { Physics } from '@margoengine/physics';
import { setMeshSource } from '../../shared/mesh-source.js';

test('rolling tags resolve to a surface class, tread circles and an axle, and reject malformed input', () => {
  const doc = (extras) => ({
    asset: { version: '2.0' },
    nodes: [{ name: 'Wheelset1', mesh: 0, extras: { 'margo:collider': 'mesh', ...extras } }],
  });
  const geometry = () => [{ vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0], stride: 3 }];
  const good = doc({
    'margo:contact': 'rolling',
    'margo:contactSurface': 'rail',
    'margo:contactTargetModel': 'line',
    'margo:treads': [0.5, 0, 0, 0.375, -0.5, 0, 0, 0.375],
  });
  resolveMargoTags(good, geometry);
  assert.deepEqual(good.nodes[0].extras.margo.contact, {
    mode: 'rolling',
    surface: 'rail',
    model: 'line',
    treads: [
      [0.5, 0, 0, 0.375],
      [-0.5, 0, 0, 0.375],
    ],
    axle: [1, 0, 0],
  });
  for (const [extras, error] of [
    [{ 'margo:contact': 'rolling', 'margo:treads': [0, 0, 0, 0.375] }, /margo:contactSurface/],
    [{ 'margo:contact': 'rolling', 'margo:contactSurface': 'rail', 'margo:treads': [0, 0, 0] }, /margo:treads/],
    [{ 'margo:contact': 'rolling', 'margo:contactSurface': 'rail', 'margo:treads': [0, 0, 0, 3] }, /margo:treads/],
    [
      {
        'margo:contact': 'rolling',
        'margo:contactSurface': 'rail',
        'margo:treads': [0, 0, 0, 0.3],
        'margo:axle': [1, 1, 0],
      },
      /margo:axle/,
    ],
    [
      {
        'margo:contact': 'rolling',
        'margo:contactSurface': 'rail',
        'margo:treads': [0, 0, 0, 0.3],
        'margo:contactTarget': 'Rail',
      },
      /unset on a rolling object/,
    ],
    [{ 'margo:contact': 'fixed', 'margo:treads': [0, 0, 0, 0.3] }, /margo:treads.*rolling/],
  ])
    assert.throws(() => resolveMargoTags(doc(extras), geometry), error, JSON.stringify(extras));
  // An untrusted file cannot make the resolver build an unbounded tread list.
  const huge = doc({
    'margo:contact': 'rolling',
    'margo:contactSurface': 'rail',
    'margo:treads': new Array(4 * 4097).fill(0.3),
  });
  assert.throws(
    () => resolveMargoTags(huge, geometry),
    (e) => e instanceof RangeError && e.code === 'margo-tag-limit' && /4097 treads/.test(e.message),
  );
});

/** A wheel (a 32-sided closed cylinder along x, radius 0.375 m) standing `lift` above a fixed rail box topped at y 0. */
function scene({ lift = 0, radius = 0.375, surface = 'rail' } = {}) {
  const engine = { store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } };
  const add = (name, y, model, asset, vertices, indices) => {
    const id = engine.scene.meshes.size;
    const node = { name, id, check() {}, matrix: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1) };
    engine.store.hidden.push(false);
    engine.store.parents.push(-1);
    engine.scene.meshes.set(id, node);
    const packed = new Float32Array((vertices.length / 3) * 20);
    for (let v = 0; v < vertices.length / 3; v++) packed.set(vertices.slice(3 * v, 3 * v + 3), v * 20);
    const part = {
      node,
      nodeIndex: 0,
      vertices: packed,
      indices: Uint32Array.from(indices),
      definition: asset.doc.meshes[0].primitives[0],
    };
    const built = { asset, root: { name: model }, nodes: [node], primitives: [part], engine };
    setMeshSource(node, { model: built, primitives: [part] });
    return built;
  };
  const collider = { KHR_physics_rigid_bodies: { collider: { geometry: { mesh: 0 } } } };
  const railAsset = new GLTFAsset(
    {
      asset: { version: '2.0' },
      extras: { margo: { worldAnchor: 0, contactModel: 'line' } },
      nodes: [
        { name: 'Rail', mesh: 0, extensions: collider, extras: { margo: { contact: { mode: 'fixed' }, surface } } },
      ],
      meshes: [{ primitives: [{}] }],
    },
    [],
  );
  const box = [];
  for (let i = 0; i < 8; i++) box.push(i & 4 ? 1 : -1, i & 2 ? 0 : -0.2, i & 1 ? 1 : -1);
  const boxFaces = [
    0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6,
  ];
  const rail = add('Rail', 0, 'line', railAsset, box, boxFaces);
  const wheelAsset = new GLTFAsset(
    {
      asset: { version: '2.0' },
      extras: { margo: { contactModel: 'train' } },
      nodes: [
        {
          name: 'Wheelset1',
          mesh: 0,
          extensions: collider,
          extras: {
            margo: {
              contact: {
                mode: 'rolling',
                surface: 'rail',
                model: 'line',
                treads: [[0, 0, 0, radius]],
                axle: [1, 0, 0],
              },
            },
          },
        },
      ],
      meshes: [{ primitives: [{}] }],
    },
    [],
  );
  const sides = 32,
    ring = [],
    faces = [];
  for (const x of [-0.07, 0.07])
    for (let k = 0; k < sides; k++) {
      const angle = -Math.PI / 2 + (2 * Math.PI * k) / sides;
      ring.push(x, 0.375 * Math.sin(angle), 0.375 * Math.cos(angle));
    }
  ring.push(-0.07, 0, 0, 0.07, 0, 0);
  for (let k = 0; k < sides; k++) {
    const n = (k + 1) % sides;
    faces.push(k, n, sides + k, n, sides + n, sides + k, 2 * sides, n, k, 2 * sides + 1, sides + k, sides + n);
  }
  const wheel = add('Wheelset1', 0.375 + lift, 'train', wheelAsset, ring, faces);
  return { engine, rail, wheel };
}

test('a wheel tread on a rail-class surface passes; lifted, mis-sized or on an untagged rail it fails', async () => {
  await Physics.load();
  for (const [options, error] of [
    [{}, null],
    [{ lift: 0.01 }, /Missing rolling contact on rail at Wheelset1 tread 0/],
    [{ lift: -0.01 }, /Rolling radius does not meet the drawn tread|Missing rolling contact|interpenetrate/],
    [{ radius: 0.4 }, /Rolling radius does not meet the drawn tread of Wheelset1 tread 0/],
    [{ surface: 'deck' }, /Unresolved rolling contact for Wheelset1/],
  ]) {
    using world = new Physics(null, { gravity: [0, -9.81, 0] });
    const { engine, rail, wheel } = scene(options);
    const a = bindGLTFCollisionSurfaces(rail, world),
      b = bindGLTFCollisionSurfaces(wheel, world);
    try {
      if (error) assert.throws(() => verifyGLTFSceneContacts(engine), error, JSON.stringify(options));
      else assert.equal(verifyGLTFSceneContacts(engine), 2);
    } finally {
      b.dispose();
      a.dispose();
    }
  }
});
