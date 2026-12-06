// @margoengine/humans: a trouser hem hangs from the shin, not the foot (KB-CLOTH-CUFF1). Character Creator copies a
// garment's weights from the nearest body point, so the old man's trouser hem was carried by the foot and turned with it
// about the ankle: at the walk's toe-off it flipped up behind the heel. addPerson moves the foot's share of a garment
// that covers no toes to the lower leg; a shoe, which reaches the toes, keeps its foot.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Engine, TransformStore } from '../../core/dist/extension.js';
import { parseGLTFAsync } from '../../gltf/dist/pbr.js';
import { addPerson } from '../dist/index.js';
import { BONES, riggedTestGLB } from './rigged-body.js';

import { optionalGPU } from '../../../tests/support/optional-gpu.js';

// A model needs a WebGPU device: the recording mock stands in.
const headless = async () =>
  new Engine(
    { width: 16, height: 16, clientWidth: 16, clientHeight: 16 },
    await TransformStore.create(64),
    { backend: 'webgpu', gpu: optionalGPU().engine.gpu, add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 0, 4], target: [0, 0, 0] },
    null,
  );

const FOOT = BONES.indexOf('leftFoot'),
  TOES = BONES.indexOf('leftToes'),
  SHIN = BONES.indexOf('leftLowerLeg'),
  ANKLE = [0.09, 0.08, -0.01];
const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** A wide left trouser leg from the knee to 2 cm above the ankle, its hem weighted as Character Creator weights it. */
function trousers() {
  const positions = [],
    joints = [],
    weights = [],
    indices = [],
    rows = 12,
    cols = 16;
  for (let r = 0; r <= rows; r++)
    for (let k = 0; k < cols; k++) {
      const y = 0.45 + ((0.1 - 0.45) * r) / rows,
        a = (2 * Math.PI * k) / cols,
        foot = smooth(0.18, 0.12, y);
      positions.push(0.09 + 0.08 * Math.cos(a), y, 0.08 * Math.sin(a));
      joints.push(SHIN, FOOT, 0, 0);
      weights.push(1 - foot, foot, 0, 0);
    }
  for (let r = 0; r < rows; r++)
    for (let k = 0; k < cols; k++) {
      const a = r * cols + k,
        b = r * cols + ((k + 1) % cols);
      indices.push(a, b, a + cols, b, b + cols, a + cols);
    }
  return { name: 'Trousers', positions, indices, joints, weights };
}
/** A left shoe from the heel to past the toes, carried by the foot and, past the ball, the toes. */
function shoe() {
  const positions = [],
    joints = [],
    weights = [];
  for (const x of [0.04, 0.14]) for (const y of [0, 0.12]) for (const z of [-0.07, 0.21]) positions.push(x, y, z);
  for (let v = 0; v < 8; v++) {
    const toes = smooth(0.12, 0.16, positions[3 * v + 2]);
    joints.push(FOOT, TOES, 0, 0);
    weights.push(1 - toes, toes, 0, 0);
  }
  const indices = [
    0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3,
  ];
  return { name: 'Shoes', positions, indices, joints, weights };
}

async function dressed(t, options) {
  const engine = await headless(),
    model = await parseGLTFAsync(engine, riggedTestGLB('T', { leftFoot: [0, 0, 0, 1] }, [trousers(), shoe()]), {}),
    person = await addPerson(engine, model, { skin: false, hair: false, eyes: false, anatomy: false, ...options });
  t.after(() => {
    person.dispose();
    model.dispose();
    engine.dispose();
  });
  // The decoded skin as the Animation and the cloth read it.
  const skinOf = (name) => {
    const p = model.primitives.find((q) => q.material.name === name),
      a = p.definition.attributes;
    return {
      positions: model.asset.accessor(a.POSITION, 'VEC3'),
      joints: model.asset.accessor(a.JOINTS_0, 'VEC4'),
      weights: model.asset.accessor(a.WEIGHTS_0, 'VEC4'),
    };
  };
  return { trousers: skinOf('Trousers'), shoe: skinOf('Shoes') };
}

/** How far the foot turning 30 degrees toes-down (a walk's toe-off) about the ankle throws each vertex, at most, metres. */
function toeOffThrow({ positions, joints, weights }) {
  const turn = (30 * Math.PI) / 180;
  let worst = 0;
  for (let v = 0; v < positions.length / 3; v++) {
    let foot = 0;
    for (let i = 0; i < 4; i++)
      if (joints[4 * v + i] === FOOT || joints[4 * v + i] === TOES) foot += weights[4 * v + i];
    // A turn about the x axis through the ankle moves a point at distance d from that axis by 2 d sin(turn / 2).
    const d = Math.hypot(positions[3 * v + 1] - ANKLE[1], positions[3 * v + 2] - ANKLE[2]);
    worst = Math.max(worst, foot * 2 * d * Math.sin(turn / 2));
  }
  return worst;
}

test('a trouser hem rides the shin through toe-off; a shoe keeps its foot (KB-CLOTH-CUFF1)', async (t) => {
  const asFiled = await dressed(t, { hems: false }),
    worn = await dressed(t, {});
  // As the file has it the hem (at the ankle's height, up to 8 cm round it) is thrown about 4 cm at toe-off.
  assert.ok(toeOffThrow(asFiled.trousers) > 0.03, `the file's hem is thrown ${toeOffThrow(asFiled.trousers)} m`);
  // Worn, no trouser vertex is carried by the foot any more: the whole share went to the lower leg, every vertex's
  // weights still sum to 1, and the hem stays where the shin carries it.
  assert.equal(toeOffThrow(worn.trousers), 0);
  for (let v = 0; v < worn.trousers.weights.length / 4; v++) {
    let sum = 0,
      shin = 0;
    for (let i = 0; i < 4; i++) {
      sum += worn.trousers.weights[4 * v + i];
      if (worn.trousers.joints[4 * v + i] === SHIN) shin += worn.trousers.weights[4 * v + i];
    }
    assert.ok(Math.abs(sum - 1) < 1e-6 && Math.abs(shin - 1) < 1e-6, `trouser vertex ${v}: shin ${shin} of ${sum}`);
  }
  // The shoe reaches past the ball of the foot (1.39 of the way to the toe joint and beyond), so it keeps its weights.
  assert.deepEqual(Array.from(worn.shoe.joints), Array.from(asFiled.shoe.joints));
  assert.deepEqual(Array.from(worn.shoe.weights), Array.from(asFiled.shoe.weights));
  assert.ok(toeOffThrow(worn.shoe) > 0.03);
});

test('addPerson hems must be true or false', async () => {
  const engine = await headless(),
    model = await parseGLTFAsync(engine, riggedTestGLB('T'), {});
  try {
    await assert.rejects(addPerson(engine, model, { hems: 'off' }), TypeError);
  } finally {
    model.dispose();
    engine.dispose();
  }
});
