import { Matrix4 } from '@margoengine/math';
import type { Physics, PhysicsBody, PhysicsCollider, ShapeCastHit } from '@margoengine/physics';
import { margoError, rangeError, typeError } from '../../shared/errors.js';
import { meshSource } from '../../shared/mesh-source.js';
import { verifyPosedOverlap } from '../../shared/posed-overlap.js';
import { embedOf, type EmbedDeclaration } from '../../shared/embed-media.js';
import { hiddenInTree } from '../../shared/visibility.js';
import { collisionSurfaceRegistry, type BoundCollisionSurface } from './collision-surfaces.js';
import type { PBRModel } from './pbr.js';

type Position = [number, number, number];
const contactSlop = 0.0005;

/** Select the actual model surfaces that can bear the load, such as soles or the underside of a pelvis. */
export interface GLTFSupportOptions {
  /** One or more visible colliders from the model's collision-surface binding, at least one of which must touch. */
  readonly loadBearing: readonly PhysicsCollider[];
  /** World-space settling direction. Defaults to the physics world's gravity. */
  readonly down?: readonly [number, number, number];
  /** Maximum travel in metres for placeGLTFOnSupport. Defaults to 0.5. */
  readonly maxDistance?: number;
}

interface SupportScene {
  physics: Physics;
  bodies: Map<PhysicsBody, { record: BoundCollisionSurface; name: string; embed?: EmbedDeclaration }>;
  subject: Set<PhysicsBody>;
  syncSubject(): number;
}

function supportScene(model: PBRModel): SupportScene {
  if (model.disposed) throw margoError('disposed', 'Support placement model has been disposed');
  const engine = model['engine'];
  engine.store.tick(false);
  const registry = collisionSurfaceRegistry();
  const bodies: SupportScene['bodies'] = new Map();
  const subject = new Set<PhysicsBody>();
  const synced = new Set<() => number>();
  let syncSubject: SupportScene['syncSubject'] | undefined;
  let physics: Physics | undefined;
  for (const mesh of model.root.scene.meshes.values()) {
    if (hiddenInTree(engine.store, mesh.id)) continue;
    const source = meshSource(mesh);
    if (!source && !mesh.geometry) continue;
    if (!source?.primitives.length || source.model.disposed)
      throw margoError('state', 'Missing model-owned collision for drawn mesh ' + mesh.name);
    let ancestor = mesh.id;
    while (ancestor >= 0 && ancestor !== model.root.id) ancestor = engine.store.parents[ancestor];
    const moving = source.model === model;
    if (moving !== (ancestor === model.root.id))
      throw margoError('state', 'Support placement cannot move only part of a visible model hierarchy');
    for (const part of source.primitives) {
      const records = registry.get(part);
      if (!records?.length) throw margoError('state', 'Missing solver boundary for ' + mesh.name);
      const sync = records[0].sync;
      if (!synced.has(sync)) {
        sync();
        synced.add(sync);
      }
      for (const record of records) {
        physics ??= record.physics;
        if (record.physics !== physics)
          throw margoError('state', 'Physical surfaces in the same scene use separate solver worlds');
        const [collider] = record.body.colliders;
        if (!collider?.valid || !collider.isEnabled() || collider.isSensor() || !record.body.enabled)
          throw margoError('state', 'Inactive solver boundary for ' + mesh.name);
        bodies.set(record.body, {
          record,
          name: mesh.name,
          embed: embedOf(source.model.asset.doc, source.primitives[0].nodeIndex),
        });
        if (moving) {
          subject.add(record.body);
          syncSubject ??= sync;
        }
      }
    }
  }
  if (!physics || !syncSubject) throw margoError('state', 'No visible solver boundaries for support placement');
  return { physics, bodies, subject, syncSubject };
}

function closestSupport(
  physics: Physics,
  loadBearing: readonly PhysicsCollider[],
  receiver: PhysicsCollider,
  down: Position,
  maxDistance: number,
): ShapeCastHit {
  let best: ShapeCastHit | null = null;
  for (const collider of loadBearing) {
    const hit = physics.castColliderOnto(collider, receiver, down, { maxDistance });
    if (hit && (!best || hit.distance < best.distance)) best = hit;
  }
  const alignment = best ? best.normal[0] * down[0] + best.normal[1] * down[1] + best.normal[2] * down[2] : 0;
  if (!best || !(alignment < -0.5)) throw margoError('state', 'No load-bearing contact on the requested support');
  return best;
}

function checkSupport(
  model: PBRModel,
  receiver: PhysicsCollider,
  { loadBearing, down, maxDistance = 0.5 }: GLTFSupportOptions,
  place: boolean,
): ShapeCastHit {
  const scene = supportScene(model);
  const { physics, subject, bodies } = scene;
  if (
    !receiver?.valid ||
    !bodies.has(receiver.body) ||
    subject.has(receiver.body) ||
    receiver.body.colliders[0] !== receiver
  )
    throw typeError('Support must be a visible solver boundary on another model in this scene', 'state');
  if (!loadBearing?.length || loadBearing.some((c) => !c?.valid || !subject.has(c.body) || c.body.colliders[0] !== c))
    throw typeError('Select visible load-bearing solver boundaries from the model being placed', 'state');
  if (!Number.isFinite(maxDistance) || maxDistance <= 0)
    throw rangeError('Maximum support travel must be finite and positive', 'state');
  const direction = down ?? physics.gravity;
  const length = Math.hypot(...direction);
  if (direction.length !== 3 || !Number.isFinite(length) || length === 0)
    throw typeError('Support placement needs finite, nonzero gravity or an explicit down direction', 'state');
  const unit: Position = [direction[0] / length, direction[1] / length, direction[2] / length];

  verifyPosedOverlap(bodies, subject);
  const hit = closestSupport(physics, loadBearing, receiver, unit, place ? maxDistance : contactSlop);
  if (!place || hit.distance === 0) return hit;

  const travel: Position = [unit[0] * hit.distance, unit[1] * hit.distance, unit[2] * hit.distance];
  for (const body of subject) {
    const moving = body.colliders[0];
    const { min, max } = moving.aabb();
    for (let axis = 0; axis < 3; axis++) {
      min[axis] += Math.min(0, travel[axis]);
      max[axis] += Math.max(0, travel[axis]);
    }
    const candidates = physics.intersectAabb(min, max, { excludeSensors: true });
    for (const candidate of candidates) {
      if (subject.has(candidate)) continue;
      for (const obstacle of candidate.colliders) {
        if (!obstacle.isEnabled() || obstacle.isSensor()) continue;
        const blocked = physics.castColliderOnto(moving, obstacle, unit, {
          maxDistance: hit.distance,
          stopAtPenetration: false,
        });
        if (blocked && blocked.distance < hit.distance)
          throw margoError(
            'state',
            'Support placement blocked by ' + (bodies.get(candidate)?.name ?? 'a solver collider'),
          );
      }
    }
  }

  const { root } = model;
  const { x, y, z } = root.position;
  const parent = model['engine'].store.parents[root.id];
  if (parent >= 0) {
    const node = root.scene.meshes.get(parent);
    if (!node) throw margoError('state', 'Missing support placement parent');
    const inverse = new Matrix4().fromArray(node.matrix);
    if (!inverse.determinant()) throw margoError('state', 'Support placement parent transform is singular');
    const m = inverse.invert().elements;
    const [dx, dy, dz] = travel;
    travel[0] = m[0] * dx + m[4] * dy + m[8] * dz;
    travel[1] = m[1] * dx + m[5] * dy + m[9] * dz;
    travel[2] = m[2] * dx + m[6] * dy + m[10] * dz;
  }
  root.setPosition([x + travel[0], y + travel[1], z + travel[2]]);
  try {
    scene.syncSubject();
    verifyPosedOverlap(bodies, subject);
    closestSupport(physics, loadBearing, receiver, unit, contactSlop);
    return hit;
  } catch (error) {
    root.setPosition([x, y, z]);
    scene.syncSubject();
    throw error;
  }
}

/**
 * Settle a posed glTF model onto a designated support using its world-space collision surfaces. Returns the support hit;
 * its distance is the root's travel in metres. An obstruction or invalid final placement leaves the root unchanged.
 */
export function placeGLTFOnSupport(
  model: PBRModel,
  receiver: PhysicsCollider,
  options: GLTFSupportOptions,
): ShapeCastHit {
  return checkSupport(model, receiver, options, true);
}

/**
 * Verify an existing pose, without moving it. Throws for missing support or interpenetration with other model surfaces.
 * The returned support hit must be within half a millimetre of the selected load-bearing geometry.
 */
export function verifyGLTFSupport(
  model: PBRModel,
  receiver: PhysicsCollider,
  options: GLTFSupportOptions,
): ShapeCastHit {
  return checkSupport(model, receiver, options, false);
}
