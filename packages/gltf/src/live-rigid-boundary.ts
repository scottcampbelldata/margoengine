import { composeMatrix } from '@margoengine/math/mat4';
import { rotateByQuaternion } from '@margoengine/math/quat';
import type { Physics, PhysicsBody, PhysicsCollider, RigidContactGeometry } from '@margoengine/physics';
import { contactWitnessDistance } from '../../shared/contact-witness.js';
import { margoError } from '../../shared/errors.js';
import { hitsDrawnSolverContact } from '../../shared/posed-overlap.js';
import type { BoundCollisionSurface } from './collision-surfaces.js';
import type { PBRModel, PBRPrimitive } from './pbr.js';

interface AuthoredHull {
  readonly node: number;
  readonly physics: Physics;
  readonly body: PhysicsBody;
  readonly collider: PhysicsCollider;
  readonly scale: readonly [number, number, number];
}

const authoredHulls = new WeakMap<PBRModel, Set<AuthoredHull>>();

/** @internal Only the glTF physics importer can associate a live hull with its source mesh. */
export function registerAuthoredHull(model: PBRModel, hull: AuthoredHull): () => void {
  let hulls = authoredHulls.get(model);
  if (!hulls) authoredHulls.set(model, (hulls = new Set()));
  hulls.add(hull);
  return () => hulls.delete(hull);
}

function samePose(body: PhysicsBody, committed: Float64Array) {
  if (!body.valid) return false;
  const current = body.pose;
  return committed.every((value, i) => value === current[i + 7]);
}
const metres = 0.00005;

function contactGeometryEvidence(body: PhysicsBody, collider: PhysicsCollider, physics: Physics) {
  const witnesses = new Map<PhysicsCollider, RigidContactGeometry[]>();
  const reset = physics.on('beforestep', () => witnesses.clear());
  const release = physics.observeContactGeometry(collider, (sample) => {
    const other = sample.first === collider ? sample.second : sample.first;
    const available = witnesses.get(other);
    if (available) available.push(sample);
    else witnesses.set(other, [sample]);
  });
  const pointAt = (contactBody: PhysicsBody, anchor: ArrayLike<number>) => {
    const center = contactBody.worldCenterOfMass;
    const arm = rotateByQuaternion(anchor, contactBody.rotation);
    return arm.map((value, axis) => value + center[axis]);
  };
  const witnessed = (
    source: BoundCollisionSurface,
    sources: readonly BoundCollisionSurface[],
    receiver: BoundCollisionSurface,
    receivers: readonly BoundCollisionSurface[],
    other: PhysicsCollider,
  ) => {
    // A nonrigid receiver can refit its shape. Its old mesh cannot be checked against the current triangles.
    if (!receiver.simulated && receiver.version() !== 0) return false;
    return (
      witnesses.get(other)?.some((sample) => {
        const first = sample.first === collider;
        const localA = first ? sample.normalA : sample.normalB;
        const localB = first ? sample.normalB : sample.normalA;
        const directionA = rotateByQuaternion(localA, body.rotation).map((value) => (first ? -value : value));
        const directionB = rotateByQuaternion(localB, receiver.body.rotation).map((value) => (first ? value : -value));
        return sample.points.some((point) => {
          const pointA = pointAt(body, first ? point.anchorA : point.anchorB);
          const pointB = pointAt(receiver.body, first ? point.anchorB : point.anchorA);
          // Speculative contacts are reported before integration. Check the same anchors at the committed
          // pose when a step brings them together, while retaining a close substep witness after a rebound.
          if (
            !(point.distance <= contactWitnessDistance) &&
            !(Math.hypot(...pointA.map((value, axis) => value - pointB[axis])) <= contactWitnessDistance)
          )
            return false;
          return (
            hitsDrawnSolverContact(source, sources, pointA, directionA, contactWitnessDistance) &&
            hitsDrawnSolverContact(receiver, receivers, pointB, directionB, contactWitnessDistance)
          );
        });
      }) ?? false
    );
  };
  return {
    witnessed,
    dispose: () => {
      reset();
      release();
      witnesses.clear();
    },
  };
}

/** @internal Observe the real solver's committed poses, without owning or moving its body. */
export function observeAuthoredHull(model: PBRModel, part: PBRPrimitive, physics: Physics) {
  const name = part.node.name;
  const matching = [...(authoredHulls.get(model) ?? [])].filter(
    (h) => h.node === part.nodeIndex && h.physics === physics,
  );
  if (matching.length !== 1)
    throw margoError('state', 'Expected one live solver body from applyGLTFPhysics for ' + name);
  const hull = matching[0],
    { body, collider, scale } = hull;
  if (physics.stepCount !== 0)
    throw margoError('state', 'Bind the authored rigid body before its first solver step: ' + name);
  if (physics.interpolate) throw margoError('state', 'Use committed solver poses (interpolate: false) for ' + name);

  const shapeData = collider.data,
    groups = collider.collisionGroups(),
    skin = collider.contactSkin();
  const shape = collider.shape;
  const offset = collider.translationWrtParent(),
    turn = collider.rotationWrtParent();
  const pose = body.pose.slice(7);
  const expected = new Float64Array(16);
  const extras = model.asset.doc.nodes?.[part.nodeIndex].extras as
    | { margo?: { contact?: { mode?: string } } }
    | undefined;
  const history =
    extras?.margo?.contact?.mode === 'dynamic' ? contactGeometryEvidence(body, collider, physics) : undefined;
  let observed = 0,
    began = false,
    wasSleeping = false;
  let failure: string | undefined;
  function active() {
    if (
      !body.valid ||
      body.type !== 'dynamic' ||
      !body.enabled ||
      body.colliders.length !== 1 ||
      body.colliders[0] !== collider ||
      !collider.valid ||
      !collider.isEnabled() ||
      collider.isSensor() ||
      (shape !== 'convexHull' && shape !== 'convexDecomposition') ||
      collider.shape !== shape ||
      collider.data !== shapeData ||
      collider.collisionGroups() !== groups ||
      collider.contactSkin() !== skin ||
      !body.ccd ||
      !physics.maxCcdSubsteps ||
      !(body.mass > 0) ||
      !body.principalInertia.every((x) => x > 0)
    )
      return false;
    const p = collider.translationWrtParent(),
      q = collider.rotationWrtParent();
    return (
      p.x === offset.x &&
      p.y === offset.y &&
      p.z === offset.z &&
      q.x === turn.x &&
      q.y === turn.y &&
      q.z === turn.z &&
      q.w === turn.w
    );
  }
  const before = physics.on('beforestep', () => {
    if (began || physics.stepCount !== observed || !active() || !samePose(body, pose))
      failure ??= 'The boundary or pose changed outside the verified rigid solve';
    began = true;
    wasSleeping = body.valid && body.sleeping;
  });
  const after = physics.on('afterstep', () => {
    if (!began || physics.stepCount !== observed + 1 || !active()) failure ??= 'Missing committed rigid solver step';
    else if (!body.ccdActive && !(wasSleeping && body.sleeping && samePose(body, pose)))
      failure ??= 'Missing continuous collision evidence for rigid solver step ' + physics.stepCount;
    began = false;
    observed = physics.stepCount;
    if (body.valid) pose.set(body.pose.subarray(7));
  });
  function verify(matrix: ArrayLike<number>) {
    if (failure) throw margoError('state', failure + ': ' + name);
    if (
      !authoredHulls.get(model)?.has(hull) ||
      began ||
      physics.stepCount !== observed ||
      !active() ||
      !samePose(body, pose) ||
      physics.interpolate
    )
      throw margoError('state', 'Missing live authored rigid boundary or committed pose for ' + name);
    composeMatrix(body.position, body.rotation, scale, expected);
    if (!expected.every((value, i) => Math.abs(value - matrix[i]) <= metres))
      throw margoError('state', 'The visible rigid body differs from its solver pose: ' + name);
  }
  return {
    body,
    verify,
    witnessedContact: history?.witnessed,
    dispose: () => {
      before();
      after();
      history?.dispose();
    },
  };
}
