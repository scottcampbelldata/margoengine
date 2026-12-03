import {
  cleanTrimesh,
  meshHalfEdges,
  estimateMeshMassProperties,
  type Physics,
  type PhysicsBody,
} from '@margoengine/physics';
import { verifyGLTFSceneContacts } from '../../shared/scene-contacts.js';
import { posedVertices } from '../../shared/pose-source.js';
import { hiddenInTree } from '../../shared/visibility.js';
import { margoError } from '../../shared/errors.js';
import { physicsMaterial, type PhysicsMaterialDocument } from './physics-material.js';
import { observeAuthoredHull } from './live-rigid-boundary.js';
import type { PBRModel, PBRPrimitive } from './pbr.js';

/** @internal Reused by glTF placement and by the scene contact verifier. */
export interface BoundCollisionSurface {
  sync: () => number;
  body: PhysicsBody;
  physics: Physics;
  positions: Float32Array;
  indices: Uint32Array;
  closed: boolean;
  version: () => number;
  changed: () => boolean;
  simulated?: boolean;
}

const collisionSurfaceKey = Symbol.for('margoengine.model-collision-surfaces.v1');
/** @internal Keep the renderer and physics entry points on the same live model bindings. */
export function collisionSurfaceRegistry(): WeakMap<object, BoundCollisionSurface> {
  const global = globalThis as unknown as Record<symbol, WeakMap<object, BoundCollisionSurface>>;
  return (global[collisionSurfaceKey] ??= new WeakMap());
}

/** Mesh boundaries owned by a caller's physics world, in model primitive order. */
export interface GLTFCollisionSurfaces {
  readonly bodies: readonly PhysicsBody[];
  /** Refresh current authored transforms and deformations. Returns the number of visible primitive surfaces. */
  sync(): number;
  /** Remove every body added by this binding. */
  dispose(): void;
}

/**
 * Bind authored, own-mesh KHR_physics_rigid_bodies colliders to the actual animated surfaces for contact queries.
 * A fixed surface can support a dynamic body in the supplied world. A rigid own-mesh hull imported by applyGLTFPhysics
 * can be checked against its live solver poses and continuous collision evidence.
 * Call sync after applying a pose and before querying. Skin and morph deformers must expose the pose they render.
 */
export function bindGLTFCollisionSurfaces(model: PBRModel, physics: Physics): GLTFCollisionSurfaces {
  const engine = model['engine'];
  const verifier = Symbol.for('margoengine.verify-scene-contacts.v1');
  if (!(verifier in globalThis)) Object.defineProperty(globalThis, verifier, { value: verifyGLTFSceneContacts });
  const doc = model.asset.doc;
  type SurfaceRecord = {
    part: PBRPrimitive;
    body: PhysicsBody;
    xyz: Float32Array;
    last: Float64Array;
    moved: boolean;
    poseVersion: number;
    revision?: number;
    live?: ReturnType<typeof observeAuthoredHull>;
  };
  const records: SurfaceRecord[] = [];
  const bodies: PhysicsBody[] = [], owned: PhysicsBody[] = [];
  const registry = collisionSurfaceRegistry();
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const row of records) {
      if (registry.get(row.part)?.body === row.body) registry.delete(row.part);
      row.live?.dispose();
    }
    for (const body of owned) physics.removeBody(body);
  };
  const sample = (part: PBRPrimitive) => {
    const pose = posedVertices(part);
    if (!pose && (part.deformed || doc.nodes?.[part.nodeIndex]?.skin !== undefined || part.definition.targets?.length))
      throw margoError('state', 'Missing live skin or morph pose for collision: ' + part.node.name);
    return pose;
  };
  function fill(target: Float32Array, src: Float32Array, m: ArrayLike<number>) {
    for (let v = 0, o = 0; v < src.length; v += 20, o += 3) {
      const x = src[v],
        y = src[v + 1],
        z = src[v + 2];
      for (let a = 0; a < 3; a++) target[o + a] = m[a] * x + m[4 + a] * y + m[8 + a] * z + m[12 + a];
    }
  }
  const sync = () => {
    if (disposed) throw margoError('disposed', 'Collision surface binding has been disposed');
    engine.store.tick(false);
    let visible = 0;
    for (const row of records) {
      const { part, body } = row;
      const enabled = !hiddenInTree(engine.store, part.node.id);
      if (row.live) {
        if (!enabled) throw margoError('state', 'A live simulated surface is hidden: ' + part.node.name);
        row.live.verify(part.node.matrix);
      } else if (body.enabled !== enabled) body.enabled = enabled;
      if (!enabled) continue;
      visible++;
      const pose = sample(part),
        matrix = part.node.matrix;
      if (row.live && pose)
        throw margoError('state', 'A live rigid hull cannot verify a deforming surface: ' + part.node.name);
      if (row.revision === pose?.revision && row.last.every((v, i) => v === matrix[i])) continue;
      fill(row.xyz, pose?.vertices ?? part.vertices, matrix);
      if (!row.live) body.colliders[0].setVertices(row.xyz, { now: true });
      row.moved = true;
      row.poseVersion++;
      row.last.set(matrix);
      row.revision = pose?.revision;
    }
    return visible;
  };
  try {
    if (!model.primitives.length) throw margoError('state', 'No collision surfaces in model');
    engine.store.tick(false);
    for (const part of model.primitives) {
      if (registry.has(part)) throw margoError('state', 'Primitive already has a live collision surface binding');
      const node = doc.nodes?.[part.nodeIndex];
      if (!node) throw margoError('state', 'Missing document node for ' + part.node.name);
      const author = node.extensions?.KHR_physics_rigid_bodies as
        | {
            motion?: unknown;
            trigger?: unknown;
            joint?: unknown;
            collider?: {
              geometry?: { mesh?: number; convexHull?: boolean };
              physicsMaterial?: number;
              collisionFilter?: number;
              extras?: unknown;
            };
          }
        | undefined;
      const geometry = author?.collider?.geometry;
      const simulated = !!author?.motion && geometry?.convexHull === true;
      if (
        !geometry ||
        geometry.mesh !== node.mesh ||
        (!simulated && (geometry.convexHull || author?.motion || author?.collider?.extras)) ||
        author?.trigger ||
        author?.joint ||
        author?.collider?.collisionFilter !== undefined ||
        part.instances ||
        part.topology ||
        !part.indices.length
      )
        throw margoError('unsupported', 'Expected an authored own-mesh collision surface on ' + part.node.name);
      const pose = sample(part),
        xyz = new Float32Array((part.vertices.length / 20) * 3);
      fill(xyz, pose?.vertices ?? part.vertices, part.node.matrix);
      // Seam-split render vertices can describe one closed shell. Keep the render index order for refits.
      const welded = cleanTrimesh(xyz, part.indices, { mergeDuplicateVertices: true });
      const closed = meshHalfEdges(welded.indices).twin.every((t) => t !== 0xffffffff);
      let indices = part.indices;
      if (closed && estimateMeshMassProperties(welded.vertices, welded.indices).method === 'flipped') {
        indices = indices.slice();
        for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
      }
      const materialIndex = author!.collider!.physicsMaterial;
      const materialRoot = doc.extensions?.KHR_physics_rigid_bodies as { physicsMaterials?: PhysicsMaterialDocument[] } | undefined;
      const material = materialIndex === undefined ? {} : physicsMaterial(materialRoot?.physicsMaterials ?? [], materialIndex);
      if (simulated && (!closed || pose || model.primitives.filter((p) => p.nodeIndex === part.nodeIndex).length !== 1))
        throw margoError('unsupported', 'A live rigid hull needs one closed undeformed render primitive: ' + part.node.name);
      const live = simulated ? observeAuthoredHull(model, part, physics) : undefined;
      const body = live?.body ?? physics.addBody(null, {
        type: 'fixed',
        colliders: {
          ...material,
          shape: 'trimesh',
          vertices: xyz,
          indices,
          oriented: closed,
          deformable: true,
          fixInternalEdges: true,
        },
      });
      bodies.push(body);
      if (!live) {
        owned.push(body);
        body.enabled = !hiddenInTree(engine.store, part.node.id);
      }
      const row = {
        part,
        body,
        xyz,
        last: Float64Array.from(part.node.matrix),
        revision: pose?.revision,
        live,
        moved: false,
        poseVersion: 0,
      };
      records.push(row);
      registry.set(part, {
        sync,
        body,
        physics,
        positions: xyz,
        indices,
        closed,
        version: () => row.poseVersion,
        changed: () => row.moved,
        simulated,
      });
    }
    sync();
  } catch (error) {
    dispose();
    throw error;
  }
  return { bodies, sync, dispose };
}
