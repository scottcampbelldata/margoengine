// @margoengine/humans/cloth: garments worn as simulated cloth on a Character Creator style rig (the code-built body of
// rigged-body.js with CC_Base_ bone names), a split overcoat with Character Creator's even skirt weights over trousers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Physics } from '@margoengine/physics';
import { SoftBodies } from '@margoengine/physics/soft';
import { GarmentCloth } from '@margoengine/humans/cloth';
import { rotationCentres, skinCenterOfRotation } from '@margoengine/animation/cor';
import { encodeDualQuaternions } from '@margoengine/animation/dqs';
import { HEM, overcoat, trousers } from './cloth-garments.js';
import { BONES as BONE_NAMES, poseSkin, quat, riggedTestBody } from './rigged-body.js';

await Physics.load();

/** Character Creator's names for the code-built body's bones. */
const CC = {
  hips: 'CC_Base_Hip',
  spine: 'CC_Base_Waist',
  chest: 'CC_Base_Spine01',
  neck: 'CC_Base_NeckTwist01',
  head: 'CC_Base_Head',
};
for (const [side, s] of [
  ['left', 'L'],
  ['right', 'R'],
])
  Object.assign(CC, {
    [`${side}Shoulder`]: `CC_Base_${s}_Clavicle`,
    [`${side}UpperArm`]: `CC_Base_${s}_Upperarm`,
    [`${side}LowerArm`]: `CC_Base_${s}_Forearm`,
    [`${side}Hand`]: `CC_Base_${s}_Hand`,
    [`${side}UpperLeg`]: `CC_Base_${s}_Thigh`,
    [`${side}LowerLeg`]: `CC_Base_${s}_Calf`,
    [`${side}Foot`]: `CC_Base_${s}_Foot`,
    [`${side}Toes`]: `CC_Base_${s}_ToeBase`,
  });

const body = riggedTestBody('A');
const bones = body.bones.map((b) => ({ ...b, name: CC[b.name] }));
const BONE_INDEX = Object.fromEntries(BONE_NAMES.map((name, i) => [name, i]));

const SEATED = {
  leftUpperLeg: quat([1, 0, 0], -90),
  rightUpperLeg: quat([1, 0, 0], -90),
  leftLowerLeg: quat([1, 0, 0], 90),
  rightLowerLeg: quat([1, 0, 0], 90),
};
const STRIDE = {
  leftUpperLeg: quat([1, 0, 0], -30),
  leftLowerLeg: quat([1, 0, 0], 20),
  rightUpperLeg: quat([1, 0, 0], 20),
  rightLowerLeg: quat([1, 0, 0], 30),
};

/**
 * The overcoat as cloth over the trousers: with `layered` the trousers are cloth too (layer 0), else they keep their skin
 * and size the leg capsules (`under`). Four substeps a step keep the tests quick.
 */
async function wear({ layered = false, skinLayer = false, ...options } = {}) {
  const physics = new Physics(null),
    soft = await SoftBodies.attach(physics);
  soft.substeps = 4;
  const under = layered ? [{ ...trousers(), fit: 'close' }] : skinLayer ? [trousers()] : [];
  const cloth = GarmentCloth.create(physics, soft, [...under, overcoat()], bones, {
    spacing: 0.06,
    ...(under.length ? {} : { under: trousers().positions }),
    ...options,
  });
  return { physics, soft, cloth };
}
/** Plain linear blend skinning of a garment's own vertices. */
function skinned(g, skin) {
  const out = new Float64Array(g.positions.length);
  for (let i = 0; i < g.positions.length / 3; i++)
    for (let k = 0; k < 4; k++) {
      const w = g.weights[4 * i + k],
        m = g.joints[4 * i + k] * 16;
      if (!w) continue;
      const [x, y, z] = [g.positions[3 * i], g.positions[3 * i + 1], g.positions[3 * i + 2]];
      for (let a = 0; a < 3; a++)
        out[3 * i + a] += w * (skin[m + a] * x + skin[m + 4 + a] * y + skin[m + 8 + a] * z + skin[m + 12 + a]);
    }
  return out;
}
/** The overcoat's back hem: rest vertices behind the body (z < -0.1) in the lowest ring. */
const backHem = (g) =>
  Array.from({ length: g.positions.length / 3 }, (_, i) => i).filter(
    (i) => g.positions[3 * i + 1] < HEM + 0.01 && g.positions[3 * i + 2] < -0.1,
  );

test('the garments ride their cloth exactly in the rest pose, and the cloth is much coarser than the mesh', async () => {
  const { cloth, physics } = await wear({ layered: true });
  cloth.settle(poseSkin(body, {}), 0);
  for (const source of [trousers(), overcoat()]) {
    const worn = cloth.garment(source.name);
    let error = 0;
    for (let i = 0; i < source.positions.length; i++)
      error = Math.max(error, Math.abs(worn.positions[i] - source.positions[i]));
    assert.ok(error < 1e-4, `${source.name} rides its cloth within ${error} m at rest`);
    assert.ok(
      worn.particles < source.positions.length / 3 / 2,
      `${worn.particles} particles for ${source.positions.length / 3} vertices`,
    );
  }
  assert.equal(cloth.garment('Fauld Frieze Wool').fit, 'skirt');
  assert.equal(cloth.garment('TR_trousers_wool_dark').fit, 'close');
  assert.equal(cloth.colliders.length, 4);
  cloth.dispose();
  physics.dispose();
});

test('a Character Creator coat skirt hangs behind bent hips instead of swinging round as a ring (KB-SKIN-SKIRT1)', async () => {
  const { cloth, physics } = await wear(),
    coat = overcoat(),
    skin = poseSkin(body, SEATED),
    hem = backHem(coat),
    hipY = body.rest.hips[1];
  // The skin alone: the back of the hem swings forward and up with the thighs.
  const raw = skinned(coat, skin),
    rawY = hem.reduce((a, i) => a + raw[3 * i + 1], 0) / hem.length;
  assert.ok(rawY > HEM + 0.06, `skinned, the back hem rises to ${rawY.toFixed(3)} m`);
  cloth.settle(poseSkin(body, {}), 0.25);
  // Sit down over two thirds of a second, then hold.
  for (let f = 1; f <= 60; f++) {
    const t = Math.min(1, f / 40),
      pose = Object.fromEntries(Object.entries(SEATED).map(([k, q]) => [k, slerpFromIdentity(q, t)]));
    cloth.pose(poseSkin(body, pose));
    physics.step();
  }
  cloth.sync();
  const worn = cloth.garment(coat.name).positions,
    y = hem.reduce((a, i) => a + worn[3 * i + 1], 0) / hem.length,
    z = hem.reduce((a, i) => a + worn[3 * i + 2], 0) / hem.length;
  assert.ok(
    y < hipY - 0.25 && y < rawY - 0.08,
    `worn, the back hem hangs at ${y.toFixed(3)} m, below the hips (${hipY})`,
  );
  assert.ok(z < -0.05, `worn, the back hem stays behind the body (z ${z.toFixed(3)})`);
  for (const v of worn) assert.ok(Number.isFinite(v));
  cloth.dispose();
  physics.dispose();
});

/** The rotation q scaled to a fraction t of its angle. */
function slerpFromIdentity(q, t) {
  const angle = 2 * Math.acos(Math.min(1, q[3])),
    s = Math.sin(angle / 2);
  if (s < 1e-9) return [0, 0, 0, 1];
  const axis = [q[0] / s, q[1] / s, q[2] / s],
    h = (angle * t) / 2;
  return [axis[0] * Math.sin(h), axis[1] * Math.sin(h), axis[2] * Math.sin(h), Math.cos(h)];
}

test('settled cloth starts at rest: no drop on the first frames', async () => {
  const { cloth, physics } = await wear(),
    skin = poseSkin(body, {});
  cloth.settle(skin, 1);
  const before = Float32Array.from(cloth.garment('Fauld Frieze Wool').positions);
  let most = 0;
  for (let f = 0; f < 10; f++) {
    cloth.pose(skin);
    physics.step();
  }
  cloth.sync();
  const after = cloth.garment('Fauld Frieze Wool').positions;
  for (let i = 0; i < after.length; i++) most = Math.max(most, Math.abs(after[i] - before[i]));
  assert.ok(most < 0.002, `the settled coat moves ${(most * 1000).toFixed(2)} mm over the first 10 frames`);
  cloth.dispose();
  physics.dispose();
});

test('the coat stays outside the leg capsules and the trousers stay on the legs through a stride', async () => {
  const { cloth, physics } = await wear({ layered: true });
  cloth.settle(poseSkin(body, {}), 0.25);
  for (let f = 1; f <= 30; f++) {
    const t = 0.5 - 0.5 * Math.cos((Math.PI * f) / 30),
      pose = Object.fromEntries(Object.entries(STRIDE).map(([k, q]) => [k, slerpFromIdentity(q, t)]));
    cloth.pose(poseSkin(body, pose));
    physics.step();
  }
  const coat = cloth.garment('Fauld Frieze Wool').body.particlePositions();
  let inside = 0;
  for (const capsule of cloth.colliders) {
    const c = capsule.colliders[0],
      p = capsule.position,
      q = capsule.rotation,
      axis = rotate(q, [0, 1, 0]),
      h = c.halfHeight,
      r = c.radius;
    for (let i = 0; i < coat.length; i += 3) {
      const d = [coat[i] - p[0], coat[i + 1] - p[1], coat[i + 2] - p[2]],
        s = Math.max(-h, Math.min(h, d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2])),
        dist = Math.hypot(d[0] - s * axis[0], d[1] - s * axis[1], d[2] - s * axis[2]);
      if (dist < r - 0.005) inside++;
    }
  }
  assert.ok(inside <= 2, `${inside} coat particles inside a leg capsule`);
  const trousers = cloth.garment('TR_trousers_wool_dark').body;
  let stray = 0;
  for (let i = 0; i < trousers.numParticles(); i++) {
    const p = trousers.particlePosition(i),
      s = trousers.skinnedPosition(i);
    stray = Math.max(stray, Math.hypot(p[0] - s[0], p[1] - s[1], p[2] - s[2]));
  }
  assert.ok(stray < 0.02, `trousers stray ${(stray * 1000).toFixed(1)} mm from the legs`);
  cloth.dispose();
  physics.dispose();
});

function rotate(q, v) {
  const [x, y, z, w] = q,
    t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [
    v[0] + w * t[0] + (y * t[2] - z * t[1]),
    v[1] + w * t[1] + (z * t[0] - x * t[2]),
    v[2] + w * t[2] + (x * t[1] - y * t[0]),
  ];
}

test('the same frames give the same cloth, bit for bit', async () => {
  const run = async () => {
    const { cloth, physics } = await wear();
    cloth.settle(poseSkin(body, {}), 0.1);
    for (let f = 0; f < 10; f++) {
      cloth.pose(poseSkin(body, STRIDE));
      physics.step();
    }
    cloth.sync();
    const out = Float32Array.from(cloth.garment('Fauld Frieze Wool').positions);
    cloth.dispose();
    physics.dispose();
    return out;
  };
  assert.deepEqual(await run(), await run());
});

test('bad garments and options are refused with the fix named', async () => {
  const physics = new Physics(null),
    soft = await SoftBodies.attach(physics),
    coat = overcoat();
  assert.throws(
    () => GarmentCloth.create(physics, soft, [{ ...coat, joints: coat.joints.slice(4) }], bones),
    TypeError,
  );
  assert.throws(() => GarmentCloth.create(physics, soft, [{ ...coat, indices: [0, 1, 1e6] }], bones), RangeError);
  assert.throws(() => GarmentCloth.create(physics, soft, [coat], bones, { spacing: 2 }), RangeError);
  assert.throws(
    () =>
      GarmentCloth.create(
        physics,
        soft,
        [coat],
        bones.map((b, i) => ({ ...b, name: `bone${i}` })),
      ),
    (error) => error.name === 'MargoError' && error.code === 'unsupported',
  );
  const { cloth } = await wear();
  assert.throws(() => cloth.pose([1, 2, 3]), RangeError);
  cloth.dispose();
  assert.throws(
    () => cloth.sync(),
    (error) => error.code === 'disposed',
  );
  physics.dispose();
});

/** Coat particles well inside a thigh of `skin`: nearer its bone than 6 cm, below the hip joints. */
function insideThighs(cloth, skin) {
  let inside = 0;
  const coat = cloth.garment('Fauld Frieze Wool').body.particlePositions();
  for (const side of ['leftUpperLeg', 'rightUpperLeg']) {
    const b = BONE_INDEX[side],
      knee = BONE_INDEX[side.replace('Upper', 'Lower')],
      at = (i) => {
        const m = skin.subarray(16 * i, 16 * i + 16),
          r = body.rest[BONE_NAMES[i]];
        return [0, 1, 2].map((a) => m[a] * r[0] + m[4 + a] * r[1] + m[8 + a] * r[2] + m[12 + a]);
      },
      p = at(b),
      q = at(knee),
      d = q.map((v, a) => v - p[a]),
      l2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
    for (let i = 0; i < coat.length; i += 3) {
      const u = Math.min(
        1,
        Math.max(0.2, ((coat[i] - p[0]) * d[0] + (coat[i + 1] - p[1]) * d[1] + (coat[i + 2] - p[2]) * d[2]) / l2),
      );
      if (Math.hypot(coat[i] - p[0] - u * d[0], coat[i + 1] - p[1] - u * d[1], coat[i + 2] - p[2] - u * d[2]) < 0.06)
        inside++;
    }
  }
  return inside;
}

test('trousers named as such ride their skin and the coat lies on them through a stride, with no capsules', async () => {
  const { cloth, physics } = await wear({ skinLayer: true });
  assert.equal(cloth.garment('TR_trousers_wool_dark').fit, 'skin');
  assert.equal(cloth.garment('TR_trousers_wool_dark').positions.length, 0);
  assert.equal(cloth.colliders.length, 0);
  cloth.settle(poseSkin(body, {}), 0.25);
  let inside = 0;
  for (let f = 1; f <= 30; f++) {
    const t = 0.5 - 0.5 * Math.cos((Math.PI * f) / 30),
      pose = Object.fromEntries(Object.entries(STRIDE).map(([k, q]) => [k, slerpFromIdentity(q, t)])),
      skin = poseSkin(body, pose);
    cloth.pose(skin);
    physics.step();
    inside += insideThighs(cloth, skin);
  }
  assert.ok(inside <= 3, `${inside} coat particle frames inside a thigh`);
  cloth.dispose();
  physics.dispose();
});

test('settled straight into a stride, the coat starts outside the thighs, not caught inside them (KB-CLOTH-TROUSERSHOW1)', async () => {
  const { cloth, physics } = await wear({ skinLayer: true });
  const skin = poseSkin(body, STRIDE);
  cloth.settle(skin, 0.5);
  let inside = 0;
  for (let f = 0; f < 10; f++) {
    cloth.pose(skin);
    physics.step();
    inside += insideThighs(cloth, skin);
  }
  assert.ok(inside <= 3, `${inside} coat particle frames inside a thigh`);
  cloth.dispose();
  physics.dispose();
});

test('the cloth skin targets are where the engine draws the garment, skinned about centres of rotation (KB-CLOTH-TROUSERSHOW1)', async () => {
  const { cloth, physics } = await wear({ layered: true });
  const g = trousers(),
    worn = cloth.garment(g.name),
    n = g.positions.length / 3;
  // Each particle starts on the trousers vertex it was sampled at.
  const source = Array.from({ length: worn.particles }, (_, k) => {
    const p = worn.body.particlePosition(k);
    for (let i = 0; i < n; i++)
      if (Math.hypot(g.positions[3 * i] - p[0], g.positions[3 * i + 1] - p[1], g.positions[3 * i + 2] - p[2]) < 1e-6)
        return i;
    return -1;
  });
  assert.ok(!source.includes(-1), 'every particle sits on a trousers vertex at rest');
  const skin = poseSkin(body, STRIDE),
    slots = encodeDualQuaternions(Float32Array.from(skin)),
    [centres] = rotationCentres([
      { positions: g.positions, triangles: g.indices, joints: g.joints, weights: g.weights, influences: 4 },
    ]),
    linear = skinned(g, skin);
  cloth.pose(skin, { teleport: true });
  let worst = 0,
    blend = 0;
  source.forEach((i, k) => {
    const joints = Array.from(g.joints.slice(4 * i, 4 * i + 4)),
      raw = Array.from(g.weights.slice(4 * i, 4 * i + 4)),
      sum = raw.reduce((a, b) => a + b, 0),
      weights = raw.map((w) => w / sum),
      own = Array.from(g.positions.slice(3 * i, 3 * i + 3)),
      centre = centres[4 * i + 3] === 1 ? Array.from(centres.slice(4 * i, 4 * i + 3)) : own,
      want = skinCenterOfRotation(slots, joints, weights, own, undefined, centre).position,
      got = worn.body.skinnedPosition(k);
    worst = Math.max(worst, Math.hypot(got[0] - want[0], got[1] - want[1], got[2] - want[2]));
    blend = Math.max(
      blend,
      Math.hypot(linear[3 * i] - want[0], linear[3 * i + 1] - want[1], linear[3 * i + 2] - want[2]),
    );
  });
  assert.ok(blend > 0.002, `the stride parts the two skins (${blend} m), so the check can tell them apart`);
  assert.ok(worst < 1e-5, `the targets stand on the engine's skin within ${worst} m`);
  cloth.dispose();
  physics.dispose();
});
