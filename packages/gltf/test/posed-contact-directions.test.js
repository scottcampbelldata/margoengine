// Authored contact directions are mesh-local, like the vertices they start from (docs/architecture/film-contact-coverage.md,
// section 1): the frame check casts each along its mesh's current posed world direction. Until 2026-12-05 the verifier
// cast the authored vector as a world direction, so a model turned away from its export frame (a train on a curve or a
// grade) missed contacts that held at rest.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GLTFAsset } from '../dist/pbr.js';
import { auditGLTFSceneContacts, bindGLTFCollisionSurfaces, verifyGLTFSceneContacts } from '../dist/physics.js';
import { Physics } from '@margoengine/physics';
import { composeMatrix } from '@margoengine/math/mat4';
import { setMeshSource, clearMeshSource } from '../../shared/mesh-source.js';
import { missFamilies } from '../../shared/scene-contacts.js';

const box = (lo, hi) => {
  const positions = [];
  for (let i = 0; i < 8; i++) positions.push(i & 4 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 1 ? hi[2] : lo[2]);
  return {
    positions,
    indices: [
      0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6,
    ],
  };
};
/** A quaternion turning `yaw` degrees about +Y after `pitch` degrees about +X. */
function turn(yaw, pitch) {
  const [y, p] = [yaw, pitch].map((d) => (d * Math.PI) / 360);
  const [qy, qx] = [
    [0, Math.sin(y), 0, Math.cos(y)],
    [Math.sin(p), 0, 0, Math.cos(p)],
  ];
  return [
    qy[3] * qx[0] + qy[0] * qx[3] + qy[1] * qx[2] - qy[2] * qx[1],
    qy[3] * qx[1] - qy[0] * qx[2] + qy[1] * qx[3] + qy[2] * qx[0],
    qy[3] * qx[2] + qy[0] * qx[1] - qy[1] * qx[0] + qy[2] * qx[3],
    qy[3] * qx[3] - qy[0] * qx[0] - qy[1] * qx[1] - qy[2] * qx[2],
  ];
}

/**
 * A car floor (the fixed anchor), a seat on it and a plate on the seat's +z side, all posed by one world matrix, each
 * contact 2.9 mm off its receiver along its local direction (inside the witness window; `plateGap` moves the plate).
 */
function check(rotation, translation = [40, 3, -12], plateGap = 0.0029, seatAt = [0, 0, 0], plateLow = 0.1) {
  const parts = [
    { name: 'Floor', ...box([-1, -0.2, -1], [1, 0, 1]), contact: { mode: 'fixed' } },
    {
      name: 'Seat',
      ...box(
        [-0.5 + seatAt[0], 0.0029 + seatAt[1], -0.5 + seatAt[2]],
        [0.5 + seatAt[0], 0.5 + seatAt[1], 0.5 + seatAt[2]],
      ),
      contact: {
        mode: 'supported',
        samples: [0, 1, 4, 5].map((vertex) => ({ primitive: 0, vertex, target: { node: 0 }, direction: [0, -1, 0] })),
      },
    },
    {
      name: 'Plate',
      ...box(
        [-0.3 + seatAt[0], plateLow + seatAt[1], 0.5 + plateGap + seatAt[2]],
        [0.3 + seatAt[0], 0.4 + seatAt[1], 0.6 + seatAt[2]],
      ),
      contact: {
        mode: 'attached',
        samples: [0, 2, 4, 6].map((vertex) => ({ primitive: 0, vertex, target: { node: 1 }, direction: [0, 0, -1] })),
      },
    },
  ];
  const asset = new GLTFAsset(
    {
      asset: { version: '2.0' },
      extras: { margo: { worldAnchor: 0 } },
      meshes: parts.map(() => ({ primitives: [{}] })),
      nodes: parts.map(({ name, contact }, i) => ({
        name,
        mesh: i,
        extensions: { KHR_physics_rigid_bodies: { collider: { geometry: { mesh: i } } } },
        extras: { margo: { contact } },
      })),
    },
    [],
  );
  const matrix = composeMatrix(translation, rotation, [1, 1, 1], new Float32Array(16));
  const engine = { store: { hidden: [], parents: [], tick() {} }, scene: { meshes: new Map() } };
  const model = { asset, root: { name: 'car' }, nodes: [], primitives: [], engine };
  for (const [i, { name, positions, indices }] of parts.entries()) {
    const node = { name, id: i, check() {}, matrix };
    const vertices = new Float32Array(8 * 20);
    for (let v = 0; v < 8; v++) vertices.set(positions.slice(3 * v, 3 * v + 3), 20 * v);
    const part = {
      node,
      nodeIndex: i,
      vertices,
      indices: Uint32Array.from(indices),
      definition: asset.doc.meshes[i].primitives[0],
    };
    engine.store.hidden.push(false);
    engine.store.parents.push(-1);
    engine.scene.meshes.set(i, node);
    model.nodes.push(node);
    model.primitives.push(part);
    setMeshSource(node, { model, primitives: [part] });
  }
  using world = new Physics(null);
  const surfaces = bindGLTFCollisionSurfaces(model, world);
  try {
    const audit = auditGLTFSceneContacts(engine);
    let verified;
    try {
      verified = verifyGLTFSceneContacts(engine);
    } catch (error) {
      verified = error;
    }
    return {
      audit,
      verify: () => {
        if (verified instanceof Error) throw verified;
        return verified;
      },
    };
  } finally {
    surfaces.dispose();
    for (const node of model.nodes) clearMeshSource(node);
  }
}

test('contacts that hold at rest hold on a model turned 30 degrees and pitched 2: directions turn with the mesh', async () => {
  await Physics.load();
  assert.deepEqual(check([0, 0, 0, 1]).audit.misses, []);
  for (const [yaw, pitch] of [
    [30, 2],
    [120, -2],
    [180, 0],
  ]) {
    const { audit } = check(turn(yaw, pitch));
    assert.deepEqual(
      audit.misses.map((m) => m.message),
      [],
      `yaw ${yaw}, pitch ${pitch}`,
    );
    assert.equal(audit.surfaces, 3);
  }
});

test('a turned model still fails a contact that misses in its own frame, and reports the posed direction', async () => {
  await Physics.load();
  const rotation = turn(30, 2),
    { audit } = check(rotation, undefined, 0.006);
  assert.deepEqual(
    audit.misses.map((m) => [m.name, m.vertex]),
    [
      ['Plate', 0],
      ['Plate', 2],
      ['Plate', 4],
      ['Plate', 6],
    ],
  );
  const m = composeMatrix([0, 0, 0], rotation, [1, 1, 1], new Float32Array(16)),
    back = [-m[8], -m[9], -m[10]];
  for (const miss of audit.misses) {
    assert.ok(
      miss.direction.every((v, a) => Math.abs(v - back[a]) < 1e-6),
      String(miss.direction),
    );
    assert.ok(Math.abs(miss.gap - 0.006) < 1e-3, String(miss.gap));
  }
});

test('the whole frame check passes on the turned model, support path included', async () => {
  await Physics.load();
  assert.equal(check(turn(120, -2)).verify(), 3);
});

test('a contact on the edge of its receiver holds wherever the model stands: the verdict does not depend on rounding', async () => {
  await Physics.load();
  // The seat pushed to the floor's corner: its bearing vertices at (1, 0, 1) and along the floor's two outer edges, the
  // seat resting flush (no gap), where a witness ray through the vertex rounds to either side of the edge.
  const failures = [];
  for (const yaw of [0, 17, 34, 90, 123, 180, 251])
    for (const at of [
      [0, 0, 0],
      [279.85, 1382.16, -231.34],
      [-4100.3, 512.7, 2900.9],
    ]) {
      const { audit } = check(turn(yaw, yaw % 2 ? 2 : 0), at, 0, [0.5, -0.0029, 0.5]);
      if (audit.misses.length) failures.push(`yaw ${yaw} at ${at}: ${audit.misses[0].message}`);
    }
  assert.deepEqual(failures, []);
});

test('a contact level with the edge of its receiver across a gap holds far from the world zero (KB-CONTACT-KERNELFAR1)', async () => {
  await Physics.load();
  // The plate's lower bearing vertices sit level with the seat face's bottom edge, 2.4 mm in front of it: the witness
  // ray runs along the edge. Posed float32 positions round the plate and the seat apart by up to a step (0.12 mm at
  // 1.4 km), so the exact ray can pass just outside the edge; the verdict must not depend on that rounding.
  const failures = [];
  for (const yaw of [0, 17, 34, 90, 123, 180, 251])
    for (const at of [
      [0, 0, 0],
      [279.85, 1382.16, -231.34],
      [-4100.3, 512.7, 2900.9],
    ]) {
      const { audit } = check(turn(yaw, yaw % 2 ? 2 : 0), at, 0.0024, undefined, 0.0029);
      if (audit.misses.length) failures.push(`yaw ${yaw} at ${at}: ${audit.misses[0].message}`);
    }
  assert.deepEqual(failures, []);
  // A plate whose bearing vertices sit 2 mm under that edge still misses, near the zero and far from it.
  for (const at of [
    [0, 0, 0],
    [279.85, 1382.16, -231.34],
  ])
    assert.equal(check(turn(34, 2), at, 0.0024, undefined, 0.0009).audit.misses.length, 2, String(at));
});

test('the misses of a frame are counted by node family, so a log shows every miss past the first 20', () => {
  const m = (name, mode, target) => ({ name, mode, target, gap: null, message: '' });
  assert.deepEqual(
    missFamilies([
      m('line_00_ballast_00_lod1', 'supported', 'terrain'),
      m('line_03_ballast_01_lod1', 'supported', 'terrain'),
      m('CarA_Curtain_L1a_geo', 'attached', { node: 'CarA_CurtainRod_L1' }),
      m('Rock instance 4', 'embedded', 'terrain'),
      m('line_00_ballast_00_lod1', 'supported', 'terrain'),
    ]),
    [
      ['line_#_ballast_#_lod1 supported on terrain', 3],
      ['CarA_Curtain_L1a_geo attached', 1],
      ['Rock embedded on terrain', 1],
    ],
  );
});
