// @margoengine/humans/cloth: garments worn as simulated cloth on a Character Creator style rig (the code-built body of
// rigged-body.js with CC_Base_ bone names), a split overcoat with Character Creator's even skirt weights over trousers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Physics } from '@margoengine/physics';
import { SoftBodies } from '@margoengine/physics/soft';
import { GarmentCloth } from '@margoengine/humans/cloth';
import { rotationCentres, skinCenterOfRotation } from '@margoengine/animation/cor';
import { encodeDualQuaternions } from '@margoengine/animation/dqs';
import { HEM, overcoat, smooth, trousers, tube } from './cloth-garments.js';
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
async function wear({ layered = false, skinLayer = false, coat = overcoat(), ...options } = {}) {
  const physics = new Physics(null),
    soft = await SoftBodies.attach(physics);
  soft.substeps = 4;
  const under = layered ? [{ ...trousers(), fit: 'close' }] : skinLayer ? [trousers()] : [];
  const cloth = GarmentCloth.create(physics, soft, [...under, coat], bones, {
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

test('settled cloth starts at rest whatever the order of its triangles (KB-CLOTH-SETTLEREST1)', async () => {
  // The same coat with its triangles listed hem first: a settle of a fixed second left it 2.1 mm from rest, as the
  // modelled order left it 2.06 mm once the edges were swept in symmetric pairs. The settle damps until it is at rest.
  const source = overcoat(),
    n = source.indices.length / 3,
    reversed = Uint32Array.from({ length: 3 * n }, (_, k) => source.indices[3 * (n - 1 - Math.floor(k / 3)) + (k % 3)]),
    { cloth, physics } = await wear({ coat: { ...source, indices: reversed } }),
    skin = poseSkin(body, {});
  cloth.settle(skin, 1);
  assert.ok(cloth.settleSpeed <= 0.002, `the settle ends at ${(cloth.settleSpeed * 1000).toFixed(2)} mm/s`);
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
  assert.throws(() => GarmentCloth.create(physics, soft, [coat], bones, { body: { padding: 1 } }), RangeError);
  assert.throws(() => GarmentCloth.create(physics, soft, [coat], bones, { body: { sex: 'x' } }), RangeError);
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

/**
 * A coat sleeve modelled 9 cm round the left arm of the A pose (a Character Creator sleeve holds the air it was modelled
 * with: the export deletes the arm under it), weighted to the upper arm and forearm. Its axis and the unit vector at right
 * angles to it in the arm's plane, pointing up and out (the sleeve's top).
 */
function sleeve() {
  const rest = body.rest,
    from = rest.leftUpperArm,
    dir = [Math.SQRT1_2, -Math.SQRT1_2, 0],
    up = [Math.SQRT1_2, Math.SQRT1_2, 0],
    g = tube(
      16,
      24,
      (t, phi) =>
        from.map((v, i) => v + 0.52 * t * dir[i] + 0.09 * (Math.cos(phi) * up[i] + Math.sin(phi) * (i === 2 ? 1 : 0))),
      (_, t) => {
        const lower = smooth(0.24, 0.34, 0.52 * t);
        return { leftUpperArm: 1 - lower, leftLowerArm: lower };
      },
    );
  return { garment: { name: 'Coat sleeve', ...g }, from, dir, up };
}

test('a sleeve modelled round the air falls onto the arm of the body under the clothes, and not into it (KB-CLOTH-PUFF1)', async () => {
  const { garment, from, dir, up } = sleeve(),
    run = async (options) => {
      const physics = new Physics(null),
        soft = await SoftBodies.attach(physics);
      soft.substeps = 4;
      const cloth = GarmentCloth.create(physics, soft, [garment], bones, {
        spacing: 0.03,
        ...options,
      });
      cloth.settle(poseSkin(body, {}), 1);
      const out = Float32Array.from(cloth.garment(garment.name).positions);
      assert.equal(cloth.colliders.length, 0, 'the body is met through the backstop, not as colliders');
      cloth.dispose();
      physics.dispose();
      return { out };
    },
    // Each vertex: how far along the arm, how far from its axis and how far up (toward the sleeve's top) of it.
    measure = (p, i) => {
      const r = [0, 1, 2].map((k) => p[3 * i + k] - from[k]),
        along = r[0] * dir[0] + r[1] * dir[1] + r[2] * dir[2],
        off = r.map((v, k) => v - along * dir[k]);
      return {
        along,
        axis: Math.hypot(...off),
        top: off[0] * up[0] + off[1] * up[1] + off[2] * up[2],
      };
    },
    n = garment.positions.length / 3;
  // Without the body the sleeve keeps its air: it rides its skin.
  const bare = await run({ body: false });
  let moved = 0;
  for (let i = 0; i < bare.out.length; i++) moved = Math.max(moved, Math.abs(bare.out[i] - garment.positions[i]));
  assert.ok(moved < 0.002, `with no body the sleeve stays as modelled (moved ${(moved * 1000).toFixed(1)} mm)`);
  // With it, the capsules are the ANSUR II girths scaled to this skeleton (neck 1.46 m over ankles 0.08 m against the
  // survey's 151.73 - 7.29 cm): the upper arm's biceps girth 35.81 cm / 2 pi * 0.955 + 1 cm of shirt.
  const { out } = await run({});
  // The upper arm under it: the ANSUR II biceps girth (35.81 cm / 2 pi) scaled to this skeleton (neck 1.46 m over ankles
  // 0.08 m against the survey's cervicale 151.73 less lateral malleolus 7.29 cm) plus 1 cm of shirt.
  const arm = (35.81 / 100 / (2 * Math.PI)) * ((1.46 - 0.08) / ((151.73 - 7.29) / 100)) + 0.01;
  let drop = 0,
    lowest = Infinity;
  const tops = [];
  for (let i = 0; i < n; i++) {
    drop += garment.positions[3 * i + 1] - out[3 * i + 1];
    const now = measure(out, i),
      was = measure(garment.positions, i);
    if (now.along > 0.08) lowest = Math.min(lowest, now.axis);
    if (was.top > 0.085 && was.along > 0.08 && was.along < 0.24) tops.push(now.axis);
  }
  drop /= n;
  const top = tops.reduce((a, b) => a + b, 0) / tops.length;
  const forearm = ((31.01 + 17.59) / 2 / 100 / (2 * Math.PI)) * ((1.46 - 0.08) / ((151.73 - 7.29) / 100)) + 0.01;
  assert.ok(drop > 0.015, `the sleeve falls ${(drop * 100).toFixed(1)} cm onto the arm`);
  // The top of the upper sleeve comes to rest on the upper arm (its radius plus the cloth's 4 mm, within 5 mm), from
  // 2.2 cm off it, and not into it.
  assert.ok(
    top < arm + 0.004 + 0.005 && top > arm,
    `the sleeve's top lies ${(top * 100).toFixed(1)} cm off the arm's axis (arm ${(arm * 100).toFixed(1)} cm)`,
  );
  // No part of the sleeve sinks into the arm: the forearm's narrowest capsule is the mean of its forearm and wrist girths.
  assert.ok(lowest > forearm - 0.002, `the sleeve stays ${(lowest * 100).toFixed(1)} cm off the arm's axis or more`);
});

test('a coat whose skin weights bled from the arm onto its waist stays whole as the arm swings (KB-CLOTH-WAIST1)', async () => {
  // The overcoat and its left sleeve as one garment, as Character Creator exports a coat; `bled` puts 30 percent forearm
  // weight on the coat's left side at the waist, as Character Creator's weight transfer gave the old man's coat (up to 43
  // percent on its sides at the hips, 25 to 40 cm from the arm's bones).
  const coat = (bled) => {
      const c = overcoat(),
        s = sleeve().garment,
        n = c.positions.length / 3,
        joints = [...c.joints, ...s.joints],
        weights = [...c.weights, ...s.weights];
      if (bled)
        for (let i = 0; i < n; i++) {
          const x = c.positions[3 * i],
            y = c.positions[3 * i + 1];
          if (!(x > 0.12 && y > 1.03 && y < 1.1)) continue;
          assert.equal(weights[4 * i + 3], 0, 'a free slot for the forearm');
          for (let k = 0; k < 3; k++) weights[4 * i + k] *= 0.7;
          joints[4 * i + 3] = BONE_INDEX.leftLowerArm;
          weights[4 * i + 3] = 0.3;
        }
      return {
        name: c.name,
        positions: Float32Array.from([...c.positions, ...s.positions]),
        indices: Uint32Array.from([...c.indices, ...Array.from(s.indices, (v) => v + n)]),
        joints,
        weights,
      };
    },
    swung = poseSkin(body, { leftUpperArm: quat([1, 0, 0], -60), leftLowerArm: quat([1, 0, 0], -30) }),
    run = async (bled) => {
      const { physics, cloth } = await wear({ coat: coat(bled) });
      cloth.settle(swung, 0.5);
      const out = Float32Array.from(cloth.garment('Fauld Frieze Wool').positions);
      cloth.dispose();
      physics.dispose();
      return out;
    },
    clean = await run(false),
    bled = await run(true),
    c = overcoat();
  let worst = 0,
    count = 0;
  for (let i = 0; i < c.positions.length / 3; i++) {
    if (!(c.positions[3 * i] > 0.12 && c.positions[3 * i + 1] > 1.03 && c.positions[3 * i + 1] < 1.1)) continue;
    count++;
    worst = Math.max(worst, Math.hypot(...[0, 1, 2].map((k) => bled[3 * i + k] - clean[3 * i + k])));
  }
  assert.ok(count > 10, `${count} vertices carry the bled weight`);
  // The arm swung forward carries the side skinned 30 percent to its forearm 14.6 cm off (KB-CLOTH-WAIST1's hole); held by
  // the rest of its weights the coat's side stays where the coat with clean weights has it, within a millimetre.
  assert.ok(worst < 0.001, `the coat's side moves ${(worst * 1000).toFixed(1)} mm from where clean weights hold it`);
});

test("a skirt's reach grows from nothing at the hip line, with no step, as a painted max-distance map does (KB-CLOTH-WAIST1)", async () => {
  // The worn band rides its skin exactly; a row just below it that may stray further than its own drop from the band
  // sags and swings against a row that cannot move, and tore the old man's coat at its hip line (a step from 0 to 2 cm).
  const { cloth, physics } = await wear(),
    w = cloth.garment('Fauld Frieze Wool'),
    rest = w.body.particlePositions(),
    hipY = (body.rest.leftUpperLeg[1] + body.rest.rightUpperLeg[1]) / 2;
  let near = 0,
    worst = 0;
  for (let i = 0; i < w.particles; i++) {
    const drop = hipY - rest[3 * i + 1],
      reach = w.body.maxDistance(i);
    // The waist band (over the shoulders the cloth may fall onto the body under it, KB-CLOTH-PUFF1).
    if (drop <= 0 && drop > -0.1)
      assert.equal(reach, 0, `above the hip line the coat rides its skin (${drop.toFixed(3)} m up: ${reach})`);
    else if (drop < 0.03) {
      near++;
      worst = Math.max(worst, reach / drop);
    }
  }
  cloth.dispose();
  physics.dispose();
  assert.ok(near > 0, `${near} particles lie within 3 cm below the hip line`);
  assert.ok(worst < 1, `a particle just under the hip line may stray ${worst.toFixed(2)} times its drop`);
});

test('a vertex standing off a pleated cloth rides along its normals, so the pleat easing never tears it from its neighbours (KB-CLOTH-WAIST1)', async () => {
  // A skirt panel in front of the hips pleated in rows 1 cm apart, 3 cm deep: its cloth (one particle a vertex, the
  // spacing under every edge) has faces leaning 72 degrees off the normals at its folds. A strip 2 cm in front of it with
  // no cloth of its own (a flap held by nothing, dropped by heldOnly) rides the panel's closest triangles. Its offset
  // solved from the closest point in a basis with the folds' normal has parts three times its distance that cancel
  // only at rest; as the pleat eases they part neighbouring strip vertices. Projected along the cloth's interpolated
  // normals, each rides at its distance along the normal and the strip stays whole.
  const positions = [],
    indices = [],
    cols = 11,
    rows = 31,
    depth = (r) => (r % 2 ? 0.015 : -0.015),
    hipY = body.rest.leftUpperLeg[1];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) positions.push(-0.15 + 0.03 * c, hipY + 0.12 - 0.01 * r, 0.2 + depth(r));
  for (let r = 0; r + 1 < rows; r++)
    for (let c = 0; c + 1 < cols; c++) {
      const a = r * cols + c;
      indices.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
    }
  const first = positions.length / 3,
    span = 25;
  for (const dy of [0, 0.005])
    for (let i = 0; i < span; i++) positions.push(-0.12 + 0.01 * i, hipY - 0.1 + dy, 0.2 + 0.015 + 0.02);
  for (let i = 0; i + 1 < span; i++) {
    const a = first + i;
    indices.push(a, a + span, a + 1, a + 1, a + span, a + span + 1);
  }
  const n = positions.length / 3,
    garment = {
      name: 'Pleated skirt',
      fit: 'skirt',
      positions: Float32Array.from(positions),
      indices: Uint32Array.from(indices),
      joints: Array.from({ length: 4 * n }, (_, i) => (i % 4 === 0 ? BONE_INDEX.hips : 0)),
      weights: Array.from({ length: 4 * n }, (_, i) => (i % 4 === 0 ? 1 : 0)),
    },
    physics = new Physics(null),
    soft = await SoftBodies.attach(physics),
    cloth = GarmentCloth.create(physics, soft, [garment], bones, { spacing: 0.005, body: false, legs: false }),
    w = cloth.worn[0],
    rest = w.body.particlePositions().slice();
  assert.equal(w.particles, rows * cols, 'one particle a panel vertex, none on the strip');
  cloth.sync();
  const drawn = () => Float32Array.from(cloth.garment(garment.name).positions),
    before = drawn();
  // The pleat eases from its full depth at the left to a quarter of it at the right.
  for (let i = 0; i < w.particles; i++) {
    const ease = 1 - (0.75 * (rest[3 * i] + 0.15)) / 0.3;
    w.body.setParticlePosition(i, [rest[3 * i], rest[3 * i + 1], 0.2 + ease * (rest[3 * i + 2] - 0.2)]);
  }
  cloth.sync();
  const after = drawn(),
    gap = (q, a, b) => Math.hypot(q[3 * a] - q[3 * b], q[3 * a + 1] - q[3 * b + 1], q[3 * a + 2] - q[3 * b + 2]);
  let worst = 0;
  for (let i = 0; i + 1 < span; i++)
    for (const row of [0, span])
      worst = Math.max(
        worst,
        Math.abs(gap(after, first + row + i, first + row + i + 1) - gap(before, first + row + i, first + row + i + 1)),
      );
  cloth.dispose();
  physics.dispose();
  // The panel only changes depth under the strip, so its 1 cm edges keep their length: within half a millimetre (the
  // closest-point offsets changed one by 1.2 mm, a ninth of its length).
  assert.ok(worst < 0.0005, `an edge of the strip changed ${(worst * 1000).toFixed(2)} mm as the pleat eased`);
});

/**
 * The overcoat with its hem shut by a disc at the knees, as a Character Creator coat comes (KB-CLOTH-CAP1): three rings
 * and a centre inside the hem ring, each new vertex weighted as the hem vertex at its angle, appended after the coat's.
 */
function cappedOvercoat() {
  const g = overcoat(),
    cols = 40,
    hem = g.positions.length / 3 - cols,
    positions = Array.from(g.positions),
    joints = Array.from(g.joints),
    weights = Array.from(g.weights),
    indices = Array.from(g.indices),
    rings = [hem];
  for (const f of [0.75, 0.5, 0.25]) {
    rings.push(positions.length / 3);
    for (let k = 0; k < cols; k++) {
      positions.push(f * positions[3 * (hem + k)], HEM, f * positions[3 * (hem + k) + 2]);
      joints.push(...g.joints.slice(4 * (hem + k), 4 * (hem + k) + 4));
      weights.push(...g.weights.slice(4 * (hem + k), 4 * (hem + k) + 4));
    }
  }
  const centre = positions.length / 3;
  positions.push(0, HEM, 0);
  joints.push(...g.joints.slice(4 * hem, 4 * hem + 4));
  weights.push(...g.weights.slice(4 * hem, 4 * hem + 4));
  for (let r = 0; r + 1 < rings.length; r++)
    for (let k = 0; k < cols; k++) {
      const a = rings[r] + k,
        b = rings[r] + ((k + 1) % cols),
        c = rings[r + 1] + k,
        d = rings[r + 1] + ((k + 1) % cols);
      indices.push(a, c, b, b, c, d);
    }
  for (let k = 0; k < cols; k++) indices.push(rings[3] + k, centre, rings[3] + ((k + 1) % cols));
  return {
    ...g,
    positions: new Float32Array(positions),
    joints: new Uint32Array(joints),
    weights: new Float32Array(weights),
    indices: new Uint32Array(indices),
    capFaces: indices.length / 3 - g.indices.length / 3,
  };
}

/** The coat's cloth after a 30 degree stride from a settle, as the other stride tests run it. */
async function strideCoat(coat) {
  const physics = new Physics(null),
    soft = await SoftBodies.attach(physics);
  soft.substeps = 4;
  const cloth = GarmentCloth.create(physics, soft, [coat], bones, { spacing: 0.06, under: trousers().positions });
  cloth.settle(poseSkin(body, {}), 0.25);
  for (let f = 1; f <= 30; f++) {
    const t = 0.5 - 0.5 * Math.cos((Math.PI * f) / 30);
    cloth.pose(
      poseSkin(body, Object.fromEntries(Object.entries(STRIDE).map(([k, q]) => [k, slerpFromIdentity(q, t)]))),
    );
    physics.step();
  }
  cloth.sync();
  const worn = cloth.garment(coat.name),
    out = {
      indices: Uint32Array.from(worn.indices),
      positions: Float32Array.from(worn.positions),
      normals: Float32Array.from(worn.normals),
    };
  cloth.dispose();
  physics.dispose();
  return out;
}

test('a cap shutting the hem across the legs is neither simulated nor drawn, and the coat strides as without it (KB-CLOTH-CAP1)', async () => {
  // A leg's bone crosses no cloth a person wears, so the disc it pierces at the knees is a cap: left in, it ties the hem's
  // front to its back across both legs and a stride tears it. Taken out, the coat is the coat without the cap, so its
  // cloth is the same and its vertices land on the same places, to the bit.
  const capped = cappedOvercoat(),
    plain = overcoat(),
    a = await strideCoat(capped),
    b = await strideCoat(plain);
  assert.deepEqual(Array.from(a.indices), Array.from(plain.indices), `${capped.capFaces} cap faces drawn`);
  assert.deepEqual(Array.from(b.indices), Array.from(plain.indices), 'a coat with no cap keeps every face');
  let most = 0;
  for (let i = 0; i < b.positions.length; i++) most = Math.max(most, Math.abs(a.positions[i] - b.positions[i]));
  assert.equal(most, 0, `the coat's vertices differ by ${most} m`);
  // The cap's vertices are drawn with the rest though no triangle uses them: each a unit normal, as a renderer checks.
  for (let i = 0; i < a.normals.length; i += 3)
    assert.ok(
      Math.abs(Math.hypot(a.normals[i], a.normals[i + 1], a.normals[i + 2]) - 1) < 1e-3,
      `vertex ${i / 3} normal`,
    );
});

test('a piece of a skirt held by nothing (a fringe left by its cap) rides the cloth instead of falling (KB-CLOTH-CAP1)', async () => {
  // A strip 16 by 9 cm hanging 1 cm outside the hem's side, joined to nothing, weighted as the hem: on its own its reach
  // there (over half a metre) let it drop to the floor through the stride. Dropped from the cloth, it rides the nearest
  // cloth triangle, so it keeps within 3 cm of the hem vertex it was next to at rest.
  const g = overcoat(),
    hem = g.positions.length / 3 - 40,
    first = g.positions.length / 3,
    positions = Array.from(g.positions),
    joints = Array.from(g.joints),
    weights = Array.from(g.weights),
    indices = Array.from(g.indices),
    x0 = g.positions[3 * hem] + 0.01;
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 5; i++) {
      positions.push(x0, HEM + 0.03 * j, -0.08 + 0.04 * i);
      joints.push(...g.joints.slice(4 * hem, 4 * hem + 4));
      weights.push(...g.weights.slice(4 * hem, 4 * hem + 4));
    }
  for (let j = 0; j < 3; j++)
    for (let i = 0; i < 4; i++) {
      const a = first + 5 * j + i;
      indices.push(a, a + 1, a + 5, a + 1, a + 6, a + 5);
    }
  const coat = {
      ...g,
      positions: new Float32Array(positions),
      joints: new Uint32Array(joints),
      weights: new Float32Array(weights),
      indices: new Uint32Array(indices),
    },
    { positions: now } = await strideCoat(coat);
  const at = (q, v) => [q[3 * v], q[3 * v + 1], q[3 * v + 2]],
    gap = (q, u, v) => Math.hypot(...at(q, u).map((x, k) => x - at(q, v)[k]));
  let worst = 0;
  for (let v = first; v < first + 20; v++) {
    let near = hem;
    for (let u = hem; u < first; u++) if (gap(positions, u, v) < gap(positions, near, v)) near = u;
    worst = Math.max(worst, Math.abs(gap(now, near, v) - gap(positions, near, v)));
  }
  assert.ok(worst < 0.03, `the strip moved ${(worst * 100).toFixed(1)} cm from the hem`);
});

test('a piece of a skirt held by nothing rides one stretch of the cloth, not the two it lies between (KB-CLOTH-FACING1)', async () => {
  // A strip 24 by 3 cm across the coat's front opening at the hem, joined to nothing, as a Character Creator coat's facing
  // lies between its two front panels. Each of its vertices riding the cloth triangle closest to it, its left half rode
  // the left front edge and its right half the right one, and the edge between them tore as the stride pulled them
  // apart. Ridden from one stretch of the cloth, walked along the mesh, no edge of it grows by as much as its own 2 cm.
  const g = overcoat(),
    first = g.positions.length / 3,
    hem = first - 40,
    cols = 13,
    positions = Array.from(g.positions),
    joints = Array.from(g.joints),
    weights = Array.from(g.weights),
    indices = Array.from(g.indices),
    z = g.positions[3 * (hem + 10) + 2] - 0.03;
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < cols; i++) {
      positions.push(-0.12 + 0.02 * i, HEM + 0.01 + 0.03 * j, z);
      joints.push(...g.joints.slice(4 * hem, 4 * hem + 4));
      weights.push(...g.weights.slice(4 * hem, 4 * hem + 4));
    }
  for (let i = 0; i + 1 < cols; i++) {
    const a = first + i;
    indices.push(a, a + 1, a + cols, a + 1, a + cols + 1, a + cols);
  }
  const coat = {
      ...g,
      positions: new Float32Array(positions),
      joints: new Uint32Array(joints),
      weights: new Float32Array(weights),
      indices: new Uint32Array(indices),
    },
    { positions: now } = await strideCoat(coat);
  const gap = (q, u, v) => Math.hypot(q[3 * u] - q[3 * v], q[3 * u + 1] - q[3 * v + 1], q[3 * u + 2] - q[3 * v + 2]);
  let worst = 0;
  for (let i = 0; i + 1 < cols; i++)
    for (const a of [first + i, first + cols + i])
      worst = Math.max(worst, gap(now, a, a + 1) - gap(positions, a, a + 1));
  assert.ok(worst < 0.02, `an edge of the strip grew ${(worst * 100).toFixed(1)} cm`);
});

test('a vertex rides its cloth in the basis it was bound in, so a creasing cloth never throws it (KB-CLOTH-RIDEFLIP1)', async () => {
  // The vertex held farthest off its cloth triangle along the normal, and the cloth round that triangle sheared up on one
  // side and down on the other in 80 small steps until its corners' normals lie almost in the triangle's plane: the
  // triangle itself never moves. Deciding the basis again from the moved cloth swapped the smooth normal for the
  // triangle's as they passed 78 degrees apart, and the vertex jumped by its offset; kept, it moves a little each step.
  const physics = new Physics(null),
    soft = await SoftBodies.attach(physics),
    coat = overcoat(),
    cloth = GarmentCloth.create(physics, soft, [coat], bones, { spacing: 0.06, under: trousers().positions }),
    w = cloth.worn[0],
    tris = w.simTris,
    ringOf = (t) => {
      const corners = [tris[3 * t], tris[3 * t + 1], tris[3 * t + 2]],
        ring = new Set();
      for (let s = 0; s < tris.length; s += 3)
        if ([0, 1, 2].some((k) => corners.includes(tris[s + k])))
          for (let k = 0; k < 3; k++) if (!corners.includes(tris[s + k])) ring.add(tris[s + k]);
      return { corners, ring };
    },
    // A drawn vertex inside the cloth (its triangle ringed all round), held farthest off along the normal.
    v = [...new Set(w.renderTris)]
      .filter((u) => w.embedTri[u] >= 0)
      .sort((a, b) => Math.abs(w.embedOffset[3 * b + 2]) - Math.abs(w.embedOffset[3 * a + 2]) || a - b)
      .find((u) => ringOf(w.embedTri[u]).ring.size >= 6);
  const lift = Math.abs(w.embedOffset[3 * v + 2]),
    { corners, ring } = ringOf(w.embedTri[v]),
    rest = w.body.particlePositions().slice(),
    at = (i) => [rest[3 * i], rest[3 * i + 1], rest[3 * i + 2]],
    sub = (a, b) => a.map((x, k) => x - b[k]),
    cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    unit = (a) => a.map((x) => x / Math.hypot(...a)),
    [p0, p1, p2] = corners.map(at),
    e = unit(sub(p1, p0)),
    n = unit(cross(sub(p1, p0), sub(p2, p0)));
  assert.ok(lift > 0.001, `the vertex lies ${(lift * 1000).toFixed(1)} mm off`);
  const vertex = w.welded.indexOf(v),
    centre = [0, 1, 2].map((k) => (p0[k] + p1[k] + p2[k]) / 3),
    seen = () => Array.from(cloth.garment(coat.name).positions.subarray(3 * vertex, 3 * vertex + 3));
  let last,
    worst = 0;
  for (let step = 0; step <= 80; step++) {
    const shear = 12 * (step / 80) ** 2;
    for (const i of ring) {
      const p = at(i),
        h = shear * sub(p, centre).reduce((a, x, k) => a + x * e[k], 0);
      w.body.setParticlePosition(
        i,
        p.map((x, k) => x + h * n[k]),
      );
    }
    cloth.sync();
    const now = seen();
    if (last) worst = Math.max(worst, Math.hypot(...sub(now, last)));
    last = now;
  }
  cloth.dispose();
  physics.dispose();
  assert.ok(
    worst < 0.2 * lift,
    `the vertex jumped ${(worst * 1000).toFixed(2)} mm in a step, off by ${(lift * 1000).toFixed(1)} mm`,
  );
});
