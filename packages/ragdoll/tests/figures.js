// The figures the balance tests stand up and push: Knight and its kin on one skeleton, Seed-san and RiggedFigure on others.
// Shared by tests/balance.test.js and scripts/push-sweep.mjs, so the sweep measures exactly the figures the tests hold.
import { Ragdoll } from '../dist/index.js';
import { addRagdollBalance } from '../dist/balance.js';
import { fitRagdollShapes } from '../dist/hulls.js';
import { addRagdollMotors } from '../dist/powered.js';
import { humanoidProfile, ragdollOptions } from '../dist/profile.js';
import { realRig } from './rig.js';

const bones = (rig) => ({
  hips: rig.node('hips'),
  spine: rig.node('spine'),
  chest: rig.node('chest'),
  head: rig.node('head'),
  ...Object.fromEntries(
    [
      ['left', 'l'],
      ['right', 'r'],
    ].flatMap(([side, s]) => [
      [`${side}UpperArm`, rig.node(`upperarm.${s}`)],
      [`${side}LowerArm`, rig.node(`lowerarm.${s}`)],
      [`${side}Hand`, rig.node(`hand.${s}`)],
      [`${side}UpperLeg`, rig.node(`upperleg.${s}`)],
      [`${side}LowerLeg`, rig.node(`lowerleg.${s}`)],
      [`${side}Foot`, rig.node(`foot.${s}`)],
    ]),
  ),
});

/** Moves every hull point of the ragdoll by up to `ulps` 32-bit rounding steps, the same way for one seed. */
function roundDifferently(ragdoll, ulps, seed) {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
  for (const part of ragdoll.bones) {
    if (part.shape.type !== 'hull') continue;
    const points = Array.from(part.shape.points, (p) => Math.fround(p * (1 + random() * ulps * 2.4e-7)));
    ragdoll.setShape(part, { type: 'hull', points });
  }
}

// Figures beyond Knight: its kin have other bodies on one skeleton, and RiggedFigure and Seed-san are other skeletons, 70 kg
// on bent knees and 60 kg with long feet.
const kin = (name) => [`kaykit/adventurers/characters/${name}.glb`, bones, 30];
const seedSan = [
  'vrm/Seed-san.vrm',
  (rig) => ({
    hips: rig.node('hips'),
    spine: rig.node('spine'),
    chest: rig.node('chest'),
    head: rig.node('head 1'),
    ...Object.fromEntries(
      [
        ['left', 'L'],
        ['right', 'R'],
      ].flatMap(([side, s]) => [
        [`${side}UpperArm`, rig.node(`upper_arm.${s}`)],
        [`${side}LowerArm`, rig.node(`forearm.${s}`)],
        [`${side}Hand`, rig.node(`hand.${s}`)],
        [`${side}UpperLeg`, rig.node(`thigh.${s}`)],
        [`${side}LowerLeg`, rig.node(`shin.${s}`)],
        [`${side}Foot`, rig.node(`foot.${s}`)],
      ]),
    ),
  }),
  60,
];
const figures = {
  Barbarian: kin('Barbarian'),
  Ranger: kin('Ranger'),
  Rogue: kin('Rogue'),
  Mage: kin('Mage'),
  'Seed-san': seedSan,
  RiggedFigure: [
    'khronos/RiggedFigure/RiggedFigure.glb',
    (rig) => ({
      hips: rig.node('torso_joint_1'),
      spine: rig.node('torso_joint_2'),
      chest: rig.node('torso_joint_3'),
      head: rig.node('neck_joint_2'),
      ...Object.fromEntries(
        [
          ['left', 'L'],
          ['right', 'R'],
        ].flatMap(([side, s]) => [
          [`${side}UpperArm`, rig.node(`arm_joint_${s}_1`)],
          [`${side}LowerArm`, rig.node(`arm_joint_${s}_2`)],
          [`${side}Hand`, rig.node(`arm_joint_${s}_3`)],
          [`${side}UpperLeg`, rig.node(`leg_joint_${s}_1`)],
          [`${side}LowerLeg`, rig.node(`leg_joint_${s}_2`)],
          [`${side}Foot`, rig.node(`leg_joint_${s}_3`)],
        ]),
      ),
    }),
    70,
  ],
};

async function figure([path, boneMap, mass], rounding, passes) {
  const rig = await realRig(path);
  if (passes) rig.physics.solverIterations = passes;
  rig.frames(1);
  const map = boneMap(rig),
    ragdoll = Ragdoll.attach(
      rig.physics,
      ragdollOptions(humanoidProfile(rig.model.nodes, { bones: map, mass }), rig.model.nodes),
    );
  fitRagdollShapes(ragdoll, rig.model);
  roundDifferently(ragdoll, rounding.ulps, rounding.seed);
  const motors = addRagdollMotors(ragdoll, { frequency: 8 }),
    keeper = addRagdollBalance(ragdoll, motors, { feet: [map.leftFoot, map.rightFoot] });
  ragdoll.activate();
  return {
    rig,
    ragdoll,
    keeper,
    hips: ragdoll.bones[0].body,
    feet: [ragdoll.part(map.leftFoot).body, ragdoll.part(map.rightFoot).body],
  };
}

export { bones, figure, figures, kin, roundDifferently, seedSan };
