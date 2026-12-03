import type { Animator } from '@margoengine/animator';
import { type CCDJointLimit, CCDSolver } from '@margoengine/animator/ccd';
import { type Anatomy, anatomyOf, ccdLimit, jointOf } from '@margoengine/animator/ik';
import type { Vec3 } from '@margoengine/math';
import {
  axisAngleToQuaternion,
  conjugateQuaternion,
  interpolateQuaternions,
  multiplyQuaternions,
  normalizeQuaternion,
  rotateByQuaternion,
  rotationToQuaternion,
} from '@margoengine/math/quat';
import { add, cross, dot, length, normalize, scale, sub } from '@margoengine/math/vec3';
import {
  grip,
  type HandRig,
  handRotations,
  type HandSide,
  type MeasuredHand,
  measureHands,
  poseTable,
  relaxed,
} from './hands.js';
import type { IKPose } from './ik.js';
import type { HumanoidBone, SkeletonPreset } from './retarget.js';
import { parentOrder, worldFrames } from './rig.js';
import { fitBarGrip } from './bar-grip.js';
import { poseHingedContact } from './hinged-contact.js';

export { LimbCollisionRig } from './limb-collision.js';
export type {
  BodyCollisionVolume,
  CollisionLandmark,
  LimbCollisionLink,
  LimbCollisionSample,
  LimbDirectionLimit,
  LimbSweepOptions,
  LimbSweepResult,
} from './limb-collision.js';

type Quaternion = readonly [number, number, number, number];

/** Anatomical limit at one joint, calibrated in the same local axes as the pose. */
export interface ContactJointLimit {
  /** Bone index in the skeleton. The bone must belong to the contact chain. */
  readonly joint: number;
  /** The joint's local neutral rotation, [x, y, z, w], from which the limit is measured. */
  readonly neutral: Quaternion;
  /** A hinge, swing-twist cone or per-axis range, in radians, around the neutral rotation. */
  readonly limit: CCDJointLimit;
}

/** A palm, fingertip, sole or hoof landmark pinned to a point and an orientation in skeleton space. */
export interface ContactIKOptions {
  /** Contiguous joint indices from the first joint through the wrist, ankle or other end joint. */
  readonly joints: readonly number[];
  /** Point on the surface in skeleton space. */
  readonly point: Vec3;
  /** Target end-joint rotation in skeleton space, [x, y, z, w]. */
  readonly rotation: Quaternion;
  /** Landmark in the end joint's local coordinates, before the end joint's scale. */
  readonly anchor: Vec3;
  /** Blend toward the contact, default 1. Zero preserves the input pose exactly. */
  readonly weight?: number;
  /**
   * Anatomical limits for the joints to constrain. Default: the ranges of the pose's fitted body (`body`, `pose.body`
   * or `setAnatomy(pose, body)`) for every joint of the chain, each measured from its anatomical zero. A list given
   * here is used as it is, and joints not in it are free.
   */
  readonly limits?: readonly ContactJointLimit[];
  /**
   * The fitted body whose joint ranges the chain takes when `limits` is not given. Default: the pose's body. Null
   * leaves the body out, so with no `limits` every joint is free.
   */
  readonly body?: Anatomy | null;
  /** Point on the desired elbow or knee bend side in skeleton space. */
  readonly pole?: Vec3 | null;
  /**
   * Maximum elbow or knee swivel away from `pole`, in radians from 0 to π. Applies to the last two links.
   * Supply a pole and at least three joints. Default π allows every bend plane.
   */
  readonly maxSwivel?: number;
  /** Maximum CCD sweeps, from 1 to 1,024. Default 64. */
  readonly iterations?: number;
  /** Maximum positional error to accept for contact, in scene units. Default 0.0001. */
  readonly tolerance?: number;
  /** Maximum angular error to accept for contact, in radians. Default 0.02. */
  readonly angleTolerance?: number;
  /** Signed clearance of the posed chain. Packed skeleton-space XYZ points and XYZW rotations are valid during the call. */
  readonly clearance?: (positions: ArrayLike<number>, rotations: ArrayLike<number>) => number;
  /** Follow the explicit pole with a single analytical bend. Requires a penultimate hinge and at least three joints. */
  readonly reach?: 'hinged';
}

/** What the posed landmark achieved. Use `locked` to start a grasp or foot plant. */
export interface ContactIKResult {
  /** True when the posed landmark is within the position and orientation tolerances of the requested contact. */
  readonly locked: boolean;
  /** Gap between the posed landmark and the requested contact point. */
  readonly distance: number;
  /** Shortest angular distance from the posed end joint to the requested rotation, in radians. */
  readonly angle: number;
  /** The measured point on the final pose, in skeleton space. */
  readonly point: Vec3;
  /** True when clearance prevented the solve from writing the arm. Present when a clearance callback is supplied. */
  readonly blocked?: boolean;
  /** Signed gap of the returned pose, in skeleton units. Present when a clearance callback is supplied. */
  readonly clearance?: number;
}

function unitRotation(q: Quaternion, label: string): [number, number, number, number] {
  if (!(q?.length === 4 && q.every(Number.isFinite) && Math.hypot(...q) > 0))
    throw new RangeError(`Contact IK ${label} needs a finite, nonzero quaternion`);
  return normalizeQuaternion(q);
}

/**
 * Solves at a physical point on the limb. The CCD solver applies joint limits throughout the solve, so reaching for
 * the contact cannot force a wrist to twist or an elbow to bend backwards past its calibrated range. Each segment
 * keeps its length. Contact is measured on the resulting pose, including when the point or orientation is unreachable.
 * @throws RangeError for invalid chain data, scales, limits, contact weights, landmarks, rotations or tolerances.
 * @throws TypeError for a malformed pose or chain.
 */
export function solveContactIK(pose: IKPose, options: ContactIKOptions): ContactIKResult {
  const { parents, local } = pose;
  const { joints, point, anchor, rotation, pole, maxSwivel } = options;
  const { weight = 1, iterations = 64, tolerance = 1e-4, angleTolerance = 0.02 } = options;
  if (!Array.isArray(parents) || !(local instanceof Float64Array) || local.length !== parents.length * 10)
    throw new TypeError('Contact IK needs a pose with parents and 10 local values per joint');
  if (!Array.isArray(joints) || joints.length < 2 || joints.length > 256)
    throw new TypeError('Contact IK needs a chain of 2 to 256 joints');
  if (
    !joints.every(
      (joint, i) =>
        Number.isInteger(joint) &&
        joint >= 0 &&
        joint < parents.length &&
        (i === 0 || parents[joint] === joints[i - 1]),
    )
  )
    throw new RangeError('Contact IK joints must form a parent-child chain');
  if (parents.some((p) => !Number.isInteger(p) || p < -1 || p >= parents.length))
    throw new RangeError('Contact IK parents must be valid joint indices or -1');
  if (!(point?.length === 3 && anchor?.length === 3 && [...point, ...anchor].every(Number.isFinite)))
    throw new RangeError('Contact IK point and anchor need three finite coordinates each');
  if (
    !(
      weight >= 0 &&
      weight <= 1 &&
      tolerance > 0 &&
      Number.isFinite(tolerance) &&
      angleTolerance > 0 &&
      angleTolerance <= Math.PI &&
      Number.isInteger(iterations) &&
      iterations >= 1 &&
      iterations <= 1024
    )
  )
    throw new RangeError('Contact IK weight, tolerance or iteration count is out of range; use the supported ranges');

  if (
    maxSwivel !== undefined &&
    (!Number.isFinite(maxSwivel) ||
      maxSwivel < 0 ||
      maxSwivel > Math.PI ||
      joints.length < 3 ||
      !pole ||
      !pole.every(Number.isFinite))
  )
    throw new RangeError('Contact maxSwivel needs a finite pole, at least three joints and a limit from 0 to pi');
  const clearance: ContactIKOptions['clearance'] =
    maxSwivel === undefined || maxSwivel === Math.PI
      ? options.clearance
      : (positions, rotations) =>
          Math.min(
            options.clearance ? signedGap(options.clearance, positions, rotations) : Infinity,
            swivelClearance(positions, pole!, maxSwivel),
          );
  const order = parentOrder(parents, 'Contact IK'),
    end = joints.at(-1)!,
    endAt = end * 10,
    requested = unitRotation(rotation, 'rotation'),
    base = parents[joints[0]],
    tip: Vec3 = [anchor[0] * local[endAt + 7], anchor[1] * local[endAt + 8], anchor[2] * local[endAt + 9]];
  let inheritedScale = 1,
    baseScale = 1;
  for (let joint = parents[end]; joint >= 0; joint = parents[joint]) {
    const at = joint * 10,
      s = local[at + 7];
    if (!(s > 0 && Number.isFinite(s) && local[at + 8] === s && local[at + 9] === s))
      throw new RangeError('Contact IK needs uniform positive ancestor scales; apply scale to the mesh before rigging');
    inheritedScale *= s;
  }
  for (let joint = base; joint >= 0; joint = parents[joint]) baseScale *= local[joint * 10 + 7];
  if (
    !(
      Number.isFinite(inheritedScale) &&
      inheritedScale > 0 &&
      tip.every(Number.isFinite) &&
      local.subarray(endAt + 7, endAt + 10).every((s) => s > 0 && Number.isFinite(s))
    )
  )
    throw new RangeError('Contact IK needs finite positive scales');

  const offset = scale(tip, inheritedScale),
    before = worldFrames(parents, local, order),
    animatedRotation = before.rotation.subarray(end * 4, end * 4 + 4),
    animatedPoint = add(before.position.subarray(end * 3, end * 3 + 3), rotateByQuaternion(offset, animatedRotation));
  const animatedContact = () => measure(animatedPoint, animatedRotation, point, requested, tolerance, angleTolerance);
  const animatedClearance = () =>
    signedGap(
      clearance!,
      joints.flatMap((joint) => Array.from(before.position.subarray(joint * 3, joint * 3 + 3))),
      joints.flatMap((joint) => Array.from(before.rotation.subarray(joint * 4, joint * 4 + 4))),
    );
  if (weight === 0) {
    const result = animatedContact();
    if (!clearance) return result;
    const gap = animatedClearance();
    return { ...result, locked: result.locked && gap >= 0, blocked: gap < 0, clearance: gap };
  }

  const solver = new CCDSolver(
    joints.map((joint): Vec3 => {
      const at = joint * 10;
      return [local[at], local[at + 1], local[at + 2]];
    }),
  );
  solver.iterations = iterations;
  solver.tolerance = tolerance;
  solver.angleTolerance = angleTolerance;
  if (base >= 0) {
    solver.parentPosition.set(before.position.subarray(base * 3, base * 3 + 3));
    solver.parentRotation.set(before.rotation.subarray(base * 4, base * 4 + 4));
    solver.parentScale[0] = baseScale;
  }
  joints.forEach((joint, slot) => {
    const at = joint * 10;
    solver.rotations.set(local.subarray(at + 3, at + 7), slot * 4);
    if (joint !== end) solver.scales[slot] = local[at + 7];
  });
  // The chain's own limits, else the fitted body's ranges: a hinge exact, any other joint as its nearest cone.
  const body = options.body === null ? null : (options.body ?? pose.body ?? anatomyOf(pose)),
    limits: readonly ContactJointLimit[] =
      options.limits ??
      (body?.limits
        ? joints.flatMap((bone) => {
            const joint = jointOf(body, bone);
            return joint ? [{ joint: bone, ...ccdLimit(joint) }] : [];
          })
        : []);
  const constrained = new Set<number>();
  for (const { joint, neutral, limit } of limits) {
    const slot = joints.indexOf(joint);
    if (slot < 0 || constrained.has(joint))
      throw new RangeError('Contact IK limits must name distinct joints in the chain');
    constrained.add(joint);
    solver.rest.set(unitRotation(neutral, 'neutral rotation'), slot * 4);
    solver.setLimit(slot, limit);
  }
  const goal = interpolateQuaternions(animatedRotation, requested, weight, 0.9995);
  const blendedPoint = add(animatedPoint, scale(sub(point, animatedPoint), weight));
  // With a nonzero CCD tip, the final joint can trade swing for position. Aim the joint origin so the surface
  // position and orientation describe the same rigid frame, then measure the landmark with its solved rotation.
  const target = sub(blendedPoint, rotateByQuaternion(offset, goal));
  let gap: number | undefined;
  if (options.reach === 'hinged') {
    const hinge = limits.find(({ joint }) => joint === joints[joints.length - 2])?.limit;
    if (joints.length < 3 || !pole || hinge?.type !== 'hinge')
      throw new RangeError(
        'Hinged contact requires three joints or more, an explicit pole and a penultimate hinge limit',
      );
    poseHingedContact(solver, target, goal, pole, hinge);
    if (clearance) {
      gap = signedGap(clearance, solver.positions.subarray(0, solver.joints * 3), solver.worldRotations);
      if (gap < 0) return { ...animatedContact(), locked: false, blocked: true, clearance: animatedClearance() };
    }
  } else if (clearance) {
    const bend = joints[joints.length - 2] * 3,
      preferredPole = pole ?? [before.position[bend], before.position[bend + 1], before.position[bend + 2]];
    gap = settleClearContact(solver, target, goal, preferredPole, clearance);
    if (gap === undefined)
      return { ...animatedContact(), locked: false, blocked: true, clearance: animatedClearance() };
  } else solver.solve(target, goal, pole);
  const endSlot = joints.length - 1,
    actualRotation = solver.worldRotations.subarray(endSlot * 4, endSlot * 4 + 4),
    actualPoint = add(
      solver.positions.subarray(endSlot * 3, endSlot * 3 + 3),
      rotateByQuaternion(offset, actualRotation),
    );
  joints.forEach((joint, slot) => local.set(solver.rotations.subarray(slot * 4, slot * 4 + 4), joint * 10 + 3));
  const result = measure(actualPoint, actualRotation, point, requested, tolerance, angleTolerance);
  return gap === undefined ? result : { ...result, blocked: false, clearance: gap };
}

// The last two links swivel about their root-to-end line. Test the actual bent plane after CCD and joint limits,
// since a candidate seeded on the right side of a pole can converge on the other side.
function swivelClearance(positions: ArrayLike<number>, pole: Vec3, limit: number): number {
  const n = positions.length,
    root: Vec3 = [positions[n - 9], positions[n - 8], positions[n - 7]],
    elbow: Vec3 = [positions[n - 6], positions[n - 5], positions[n - 4]],
    end: Vec3 = [positions[n - 3], positions[n - 2], positions[n - 1]],
    axis = normalize(sub(end, root));
  if (length(axis) < 0.9) return Infinity;
  const poleOffset = sub(pole, root),
    elbowOffset = sub(elbow, root),
    preferred = sub(poleOffset, scale(axis, dot(poleOffset, axis))),
    bent = sub(elbowOffset, scale(axis, dot(elbowOffset, axis))),
    radius = length(bent),
    reference = length(preferred);
  if (reference < 1e-8 || radius < 1e-8) return Infinity;
  const cosine = Math.max(-1, Math.min(1, dot(bent, preferred) / (radius * reference))),
    gap = limit - Math.acos(cosine);
  return radius * Math.sin(Math.max(-Math.PI / 2, Math.min(Math.PI / 2, gap + 1e-10)));
}

function signedGap(
  clearance: NonNullable<ContactIKOptions['clearance']>,
  positions: ArrayLike<number>,
  rotations: ArrayLike<number>,
): number {
  const gap = clearance(positions, rotations);
  if (!Number.isFinite(gap) && gap !== Infinity)
    throw new RangeError(
      'Contact clearance must return a signed distance, or positive infinity when no obstacle applies',
    );
  return gap;
}

function settleClearContact(
  solver: CCDSolver,
  target: Vec3,
  goal: Quaternion,
  pole: Vec3,
  clearance: NonNullable<ContactIKOptions['clearance']>,
): number | undefined {
  const positions = solver.positions.subarray(0, solver.joints * 3);
  const initial = solver.solve(target, goal, pole);
  const preferred = signedGap(clearance, positions, solver.worldRotations);
  if (preferred >= 0 && initial.reached) return preferred;

  const pivot = Math.max(0, solver.joints - 3),
    root = positions.slice(pivot * 3, pivot * 3 + 3),
    axis = normalize(sub(target, root));
  if (length(axis) < 0.9) return preferred >= 0 ? preferred : undefined;
  const seed = solver.rotations.slice(),
    last = (solver.joints - 1) * 4,
    start = pivot * 4,
    shoulder = seed.subarray(start, start + 4),
    parent = pivot === 0 ? solver.parentRotation : solver.worldRotations.slice(start - 4, start),
    inverseParent = conjugateQuaternion(parent),
    wristParent = solver.worldRotations.slice(last - 4, last),
    wristRotation = solver.worldRotations.slice(last, last + 4);
  let bend = sub(pole, root);
  if (length(cross(axis, bend)) < 1e-6) bend = cross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
  const error = (distance: number, angle: number) => distance / solver.tolerance + angle / solver.angleTolerance;
  let best =
    preferred >= 0 ? { distance: error(initial.distance, initial.angle), gap: preferred, pose: seed } : undefined;
  for (const turn of [0.32, -0.32, 0.65, -0.65, 1.05, -1.05, 1.6, -1.6, 2.25, -2.25, Math.PI]) {
    const swing = axisAngleToQuaternion(axis, turn);
    solver.rotations.set(seed);
    // Seed a different bend even when the preferred pose already landed exactly and CCD would take zero sweeps.
    const localSwing = multiplyQuaternions(inverseParent, multiplyQuaternions(swing, parent));
    solver.rotations.set(multiplyQuaternions(localSwing, shoulder), start);
    solver.rotations.set(
      multiplyQuaternions(conjugateQuaternion(multiplyQuaternions(swing, wristParent)), wristRotation),
      last,
    );
    const result = solver.solve(target, goal, add(root, rotateByQuaternion(bend, swing)));
    const gap = signedGap(clearance, positions, solver.worldRotations);
    if (gap < 0) continue;
    if (result.reached) return gap;
    const distance = error(result.distance, result.angle);
    if (!best || distance < best.distance) best = { distance, gap, pose: solver.rotations.slice() };
  }
  if (!best) return undefined;
  solver.rotations.set(best.pose);
  solver.update();
  return best.gap;
}

function measure(
  actual: Vec3,
  rotation: ArrayLike<number>,
  point: Vec3,
  requested: Quaternion,
  tolerance: number,
  angleTolerance: number,
): ContactIKResult {
  const distance = length(sub(actual, point));
  const alignment =
    rotation[0] * requested[0] + rotation[1] * requested[1] + rotation[2] * requested[2] + rotation[3] * requested[3];
  const angle = 2 * Math.acos(Math.min(1, Math.abs(alignment)));
  return { locked: distance <= tolerance && angle <= angleTolerance, distance, angle, point: actual };
}

/** Per-character calibration for reaching, planting and gripping with one hand. */
export interface PalmContactCalibration {
  /** The authored side of the skeleton. */
  readonly side: HandSide;
  /** Contiguous arm chain ending at the mapped wrist. Include twist or shoulder helpers that can move. */
  readonly joints: readonly number[];
  /** Override the detected skeleton naming, or provide a map for a custom skeleton. */
  readonly preset?: SkeletonPreset;
  /** Names to indices for custom rigs, including the wrist and measured finger bones. */
  readonly bones?: ReadonlyMap<HumanoidBone, number>;
  /** Calibrated arm limits. An explicit wrist entry overrides the inferred wrist limit. */
  readonly limits?: readonly ContactJointLimit[];
  /** Optional elbow hinge and forearm roll calibrated relative to the imported rest pose. */
  readonly elbow?: PalmElbowCalibration;
  /** Forearm-to-hand angle bounds. Defaults to calibrated flexion, extension and side deviation. */
  readonly wrist?: PalmWristRanges | false;
  /** Exact skin contact point in wrist-local coordinates. Default uses the measured palm centre and pad depth. */
  readonly anchor?: Vec3;
  /** Maximum palm gap in skeleton units for grip engagement. Default 0.003. */
  readonly tolerance?: number;
  /** Maximum palm angle error in radians for grip engagement. Default 0.0873 (five degrees). */
  readonly angleTolerance?: number;
}

/** Functional wrist angles measured between the forearm and the palm, independent of imported bone axes. */
export interface PalmWristRanges {
  /** Palm-side bend from neutral, radians. Default 1.12 (64 degrees). */
  readonly flexion?: number;
  /** Back-of-hand bend from neutral, radians. Default 1.0 (57 degrees). */
  readonly extension?: number;
  /** Absolute sideways bend, radians. Default 0.46 (26 degrees). */
  readonly deviation?: number;
}

/** Calibrates the positive side of an elbow joint's flexion in skeleton space at rest. */
export interface PalmElbowCalibration {
  /** An intermediate joint of the arm chain. */
  readonly joint: number;
  /** Direction in which the forearm bends in flexion, relative to the bind pose. */
  readonly flexDirection: Vec3;
  /** Minimum angle in radians from the bind pose. Default −0.035. */
  readonly min?: number;
  /** Maximum angle in radians from the bind pose. Default 2.55. */
  readonly max?: number;
  /** Signed forearm roll in radians, default [−1.25, 1.25]. Pass false when a separate calibrated twist joint drives roll. */
  readonly roll?: readonly [number, number] | false;
}

/** A palm target with geometric orientation and a cylindrical grip. Positions and directions use skeleton space. */
export interface PalmContactTarget {
  /** Actual surface point where the palm pad lands. */
  readonly point: Vec3;
  /** Outward normal of the surface, pointing toward the approaching hand. */
  readonly normal: Vec3;
  /** Direction from wrist to fingers along the surface. Projected onto the normal plane. */
  readonly towardsFingers: Vec3;
  /** Diameter of the grip in skeleton units. */
  readonly diameter: number;
  /** Requested finger closure 0–1, default 1. Contact confidence may reduce this. */
  readonly close?: number;
  /** Reach weight 0–1, default 1. Zero leaves the current pose intact. */
  readonly weight?: number;
  /** A point toward which the elbow bends, in skeleton space. */
  readonly elbowPole?: Vec3;
  /** Whole-arm clearance check for this sample. See the packed positions in {@link ContactIKOptions.clearance}. */
  readonly clearance?: ContactIKOptions['clearance'];
  /** Keep the elbow in the supplied pole's bend plane. Requires elbow calibration and an explicit elbow pole. */
  readonly reach?: ContactIKOptions['reach'];
}

/** Measured palm registration and the applied finger closure for one sample. */
export interface PalmContactResult extends ContactIKResult {
  /** Final weight of the cylindrical finger pose, from zero to one. */
  readonly gripWeight: number;
}

function palmFrame(forward: Vec3, normal: Vec3): Quaternion {
  const n = normalize(normal),
    tangent = normalize(sub(forward, scale(n, dot(forward, n))));
  if (length(n) < 0.9 || length(tangent) < 0.9 || length(cross(normalize(forward), n)) < 1e-5)
    throw new RangeError('Palm orientation needs a nonzero normal and a finger direction across that normal');
  return normalizeQuaternion(rotationToQuaternion([...tangent, ...n, ...cross(tangent, n)]));
}

function finiteVector(v: Vec3, label: string): void {
  if (v?.length !== 3 || !v.every(Number.isFinite)) throw new RangeError(`${label} needs three finite coordinates`);
}

function restRotation(rig: HandRig, joint: number): Quaternion {
  const at = joint * 10 + 3;
  return unitRotation([rig.rest[at], rig.rest[at + 1], rig.rest[at + 2], rig.rest[at + 3]], 'local rest rotation');
}

function elbowLimit(
  rig: HandRig,
  hand: MeasuredHand,
  chain: readonly number[],
  elbow: PalmElbowCalibration,
): ContactJointLimit {
  const { joint, flexDirection, min = -0.035, max = 2.55, roll = [-1.25, 1.25] } = elbow,
    slot = chain.indexOf(joint);
  if (slot <= 0 || slot >= chain.length - 1)
    throw new RangeError('Elbow calibration needs an intermediate joint of the arm chain');
  finiteVector(flexDirection, 'Elbow flexion direction');
  const frame = hand.world(joint),
    along = normalize(sub(hand.world(hand.hand).position, frame.position)),
    axis = cross(along, normalize(flexDirection)),
    inverse = conjugateQuaternion(frame.rotation);
  if (length(axis) < 1e-5) throw new RangeError('Elbow flexion needs a direction across the forearm');
  return {
    joint,
    neutral: restRotation(rig, joint),
    limit: {
      type: 'hinge',
      axis: rotateByQuaternion(normalize(axis), inverse),
      min,
      max,
      twist: roll === false ? undefined : { axis: rotateByQuaternion(along, inverse), range: roll },
    },
  };
}

/**
 * Maps a real surface frame to a measured wrist and finger rig. The arm solver respects its authored joint limits.
 * Finger closure is computed from the achieved palm pose and eases to zero at the contact boundary. The solver is
 * independent of playback history, so contact can be baked, played forward or evaluated out of order.
 */
export class PalmContactRig {
  private readonly hand: MeasuredHand;
  private readonly inversePalm: Quaternion;
  private readonly arm: readonly number[];
  private readonly limits: readonly ContactJointLimit[];
  private readonly tolerance: number;
  private readonly angleTolerance: number;
  private readonly open: Map<number, number[]>;
  private readonly gripForward: Vec3;
  private readonly gripNormal: Vec3;
  private readonly gripAnchor: Vec3;
  private readonly wrist: Required<PalmWristRanges> | null;
  private gripPose?: { diameter: number; approach: Map<number, number[]>; closed: Map<number, number[]> };
  /** Calibrated surface point in the wrist's local coordinates. */
  readonly anchor: Vec3;
  /** Arm and finger joints which this solve can rotate. */
  readonly joints: readonly number[];

  /** Prepares one calibrated contact rig from its rest skeleton. */
  constructor(
    private readonly rig: HandRig,
    calibration: PalmContactCalibration,
  ) {
    const { side, preset, bones, joints, limits = [], anchor, elbow } = calibration;
    if (side !== 'left' && side !== 'right') throw new RangeError('Choose left or right for the palm calibration');
    // Validate the tree before walking the rest landmarks.
    if (rig.parents.some((p) => !Number.isInteger(p) || p < -1 || p >= rig.parents.length))
      throw new RangeError('Palm calibration needs parents with valid joint indices or −1');
    const order = parentOrder(rig.parents, 'Palm calibration');
    const hand = measureHands(rig, preset, bones)[side],
      middle = hand?.fingers.middle?.bones[0];
    if (!hand || middle === undefined)
      throw new RangeError('Palm calibration needs an index, middle and outer finger mapped on the requested hand');
    if (
      !Array.isArray(joints) ||
      joints.length < 2 ||
      joints.length > 256 ||
      joints.at(-1) !== hand.hand ||
      !joints.every(
        (j, i) => Number.isInteger(j) && j >= 0 && j < rig.parents.length && (!i || rig.parents[j] === joints[i - 1]),
      )
    )
      throw new RangeError('Palm calibration needs a consecutive 2–256 joint arm ending at the mapped wrist');
    const wrist = hand.world(hand.hand),
      inv = conjugateQuaternion(unitRotation(wrist.rotation as Quaternion, 'wrist rest rotation')),
      forward = rotateByQuaternion(sub(hand.world(middle).position, wrist.position), inv),
      normal = rotateByQuaternion(hand.palm, inv),
      pad = scale(normal, length(forward) * 0.085);
    this.inversePalm = conjugateQuaternion(palmFrame(forward, normal));
    const frame = worldFrames(rig.parents, rig.rest, order).linear,
      basis = hand.hand * 9;
    const wristScale = [0, 1, 2].map((axis) => {
      const offset = basis + axis * 3;
      return Math.hypot(frame[offset], frame[offset + 1], frame[offset + 2]);
    });
    const palmLength = length(forward),
      palmAlong = normalize(forward),
      thumb = hand.fingers.thumb,
      thumbBase = thumb
        ? dot(rotateByQuaternion(sub(hand.world(thumb.bones[0]).position, wrist.position), inv), palmAlong)
        : 0,
      // Leave room for the thumb web and proximal joint before placing a bar across the palm.
      padAlong = Math.min(palmLength * 0.88, Math.max(palmLength * 0.56, thumbBase + 0.9 * (thumb?.lengths[1] ?? 0)));
    const local = add(scale(palmAlong, padAlong), pad).map((n, axis) => n / wristScale[axis]) as [
      number,
      number,
      number,
    ];
    this.anchor = anchor ? [...anchor] : local;
    finiteVector(this.anchor, 'Palm anchor');
    this.gripForward = normalize(forward);
    this.gripNormal = normalize(normal);
    this.gripAnchor = this.anchor.map((value, axis) => value * wristScale[axis]) as [number, number, number];
    const { flexion = 1.12, extension = 1.0, deviation = 0.46 } = calibration.wrist || {};
    if (![flexion, extension, deviation].every((angle) => angle >= 0 && angle <= Math.PI / 2))
      throw new RangeError('Palm wrist ranges need angles from zero to π/2 radians');
    this.wrist = calibration.wrist === false ? null : { flexion, extension, deviation };
    this.hand = hand;
    this.arm = [...joints];
    const calibrated = [...limits];
    if (elbow && !calibrated.some(({ joint }) => joint === elbow.joint))
      calibrated.push(elbowLimit(rig, hand, joints, elbow));
    if (!calibrated.some(({ joint }) => joint === hand.hand))
      calibrated.push({
        joint: hand.hand,
        neutral: restRotation(rig, hand.hand),
        limit: { type: 'cone', axis: normalize(forward), angle: 1.15, twist: [-0.22, 0.22] },
      });
    this.limits = calibrated;
    this.tolerance = calibration.tolerance ?? 0.003;
    this.angleTolerance = calibration.angleTolerance ?? Math.PI / 36;
    if (
      !(
        this.tolerance > 0 &&
        Number.isFinite(this.tolerance) &&
        this.angleTolerance > 0 &&
        this.angleTolerance <= Math.PI
      )
    )
      throw new RangeError('Palm tolerances need a finite positive distance and an angle between zero and π');
    this.open = handRotations(hand, poseTable(relaxed(), hand));
    for (const [bone, q] of hand.rest) if (!this.open.has(bone)) this.open.set(bone, [...q]);
    this.joints = [...this.arm, ...this.open.keys()];
  }

  /** Rotates the arm and fingers for one surface sample, leaving all other local transforms intact. */
  solve(local: Float64Array, target: PalmContactTarget): PalmContactResult {
    const { point, normal, towardsFingers, diameter, close = 1, weight = 1, elbowPole, clearance } = target;
    finiteVector(normal, 'Surface normal');
    finiteVector(towardsFingers, 'Direction toward fingers');
    if (elbowPole) finiteVector(elbowPole, 'Elbow pole');
    if (!(close >= 0 && close <= 1 && weight >= 0 && weight <= 1))
      throw new RangeError('Hand closure and reach weight must be from zero to one');
    if (this.gripPose?.diameter !== diameter) {
      const closed = handRotations(this.hand, poseTable(grip(diameter), this.hand)),
        approach = new Map(this.open);
      fitBarGrip(this.rig, this.hand, this.gripForward, this.gripNormal, this.gripAnchor, diameter, approach, closed);
      this.gripPose = { diameter, approach, closed };
    }
    const orientation = normalizeQuaternion(
      multiplyQuaternions(palmFrame(towardsFingers, scale(normal, -1)), this.inversePalm),
    );
    const range = this.wrist;
    const checked: ContactIKOptions['clearance'] = range
      ? (positions, rotations) =>
          Math.min(this.wristGap(positions, rotations, range), clearance?.(positions, rotations) ?? Infinity)
      : clearance;
    const result = solveContactIK(
      { parents: this.rig.parents, local },
      {
        joints: this.arm,
        point,
        anchor: this.anchor,
        rotation: orientation,
        weight,
        pole: elbowPole,
        reach: target.reach,
        limits: this.limits,
        clearance: checked,
        // Solve tighter than the acceptance region so a reachable wrist can enter its full-grip centre.
        tolerance: this.tolerance * 0.05,
        angleTolerance: this.angleTolerance * 0.05,
      },
    );
    const error = result.blocked
        ? Infinity
        : Math.max(result.distance / this.tolerance, result.angle / this.angleTolerance),
      confidence = Math.max(0, 1 - error),
      gripWeight = weight === 0 ? 0 : close * confidence * confidence * (3 - 2 * confidence);
    if (weight > 0) {
      for (const [bone, open] of this.gripPose.approach) {
        const goal = interpolateQuaternions(open, this.gripPose.closed.get(bone) ?? open, gripWeight, 0.9995);
        local.set(goal, bone * 10 + 3);
      }
    }
    return { ...result, locked: error <= 1, gripWeight };
  }

  private wristGap(
    positions: ArrayLike<number>,
    rotations: ArrayLike<number>,
    range: Required<PalmWristRanges>,
  ): number {
    const end = this.arm.length - 1,
      p = end * 3,
      r = end * 4;
    const forearm = sub(
      [positions[p], positions[p + 1], positions[p + 2]],
      [positions[p - 3], positions[p - 2], positions[p - 1]],
    );
    const size = length(forearm);
    if (size < 1e-6) return Infinity;
    const inv = [-rotations[r], -rotations[r + 1], -rotations[r + 2], rotations[r + 3]];
    const axis = rotateByQuaternion(forearm, inv),
      across = normalize(cross(this.gripForward, this.gripNormal)),
      forward = cross(this.gripNormal, across);
    const x = dot(axis, forward),
      y = dot(axis, this.gripNormal),
      z = dot(axis, across),
      flex = -Math.atan2(y, x),
      deviation = Math.atan2(Math.abs(z), Math.hypot(x, y));
    return size * Math.min(range.flexion - flex, range.extension + flex, range.deviation - deviation);
  }
}

/**
 * Runs calibrated palm contact after the Animator's pose and other solvers. Supply the current target in model
 * space or return undefined to release the procedural layer. Returns a function that removes the solver.
 */
export function addPalmContact(
  animator: Animator,
  calibration: PalmContactCalibration,
  target: () => PalmContactTarget | undefined,
  onSolve?: (result: PalmContactResult) => void,
): () => void {
  const model = animator.animation.model,
    nodes = model.nodes,
    store = model.root.engine.store,
    index = new Map(nodes.map((node, i) => [node.id, i])),
    parents = nodes.map((node) => index.get(store.parents[node.id]) ?? -1),
    rest = new Float64Array(nodes.length * 10);
  nodes.forEach((_, i) => {
    rest.set(animator.restPosition(i), i * 10);
    rest.set(animator.restRotation(i), i * 10 + 3);
    rest.set(animator.restScale(i), i * 10 + 7);
  });
  const hand = new PalmContactRig({ names: nodes.map((node) => node.name ?? ''), parents, rest }, calibration),
    local = new Float64Array(rest.length),
    rotation = [0, 0, 0, 1];
  return animator.addSolver(() => {
    const contact = target();
    if (!contact) return;
    const t = store.transforms;
    nodes.forEach(({ id }, i) => {
      const at = i * 10;
      local[at] = t.x[id];
      local[at + 1] = t.y[id];
      local[at + 2] = t.z[id];
      local[at + 3] = t.qx[id];
      local[at + 4] = t.qy[id];
      local[at + 5] = t.qz[id];
      local[at + 6] = t.qw[id];
      local[at + 7] = t.sx[id];
      local[at + 8] = t.sy[id];
      local[at + 9] = t.sz[id];
    });
    const result = hand.solve(local, contact);
    for (const i of hand.joints) {
      for (let k = 0; k < 4; k++) rotation[k] = local[i * 10 + 3 + k];
      animator.writeNodeRotation(nodes[i], rotation);
    }
    store.tick(false);
    onSolve?.(result);
  });
}
