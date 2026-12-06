import {
  cleanTrimesh,
  meshHalfEdges,
  estimateMeshMassProperties,
  Physics,
  type PhysicsBody,
} from '@margoengine/physics';
import { Matrix4 } from '@margoengine/math';
import { verifyGLTFSceneContacts } from '../../shared/scene-contacts.js';
import { instanceMatrix } from '../../shared/instances.js';
import { posedVertices } from '../../shared/pose-source.js';
import { hiddenInTree } from '../../shared/visibility.js';
import { margoError } from '../../shared/errors.js';
import { engineFunction, engineRegistry } from '@margoengine/math/registry';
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
  /** The glTF primitive (index in its mesh) this surface draws, whole or as one part of a split primitive. */
  primitive: number;
  /** This surface's vertex for vertex `vertex` of its glTF primitive, or -1 when the vertex is in another part. */
  vertexAt: (vertex: number) => number;
  /** The glTF primitive vertex of this surface's vertex `local` (the inverse of vertexAt). */
  vertexOf: (local: number) => number;
  /**
   * The contact face set (packages/blender/FORMAT.md, `margo:contactFaces`): 1 for each of this surface's vertices the
   * `_MARGO_CONTACT` attribute holds inside the set, 0 outside; undefined when the primitive has none (every vertex may bear).
   */
  contactFaces?: Uint8Array;
  /** The world matrix (node, then instance) `positions` were posed with at the last sync; authored contact directions are turned by it. */
  matrix: Float64Array;
  witnessedContact?: NonNullable<ReturnType<typeof observeAuthoredHull>['witnessedContact']>;
}

// Both are fixed on globalThis when this module loads (@margoengine/math/registry), before any film code runs.
const collisionSurfaces = engineRegistry<readonly BoundCollisionSurface[]>(
  Symbol.for('margoengine.model-collision-surfaces.v2'),
);
engineFunction(Symbol.for('margoengine.verify-scene-contacts.v1'), verifyGLTFSceneContacts);
/** @internal Keep the renderer and physics entry points on the same live model bindings. */
export function collisionSurfaceRegistry(): WeakMap<object, readonly BoundCollisionSurface[]> {
  return collisionSurfaces;
}

/** Mesh boundaries owned by a caller's physics world, in primitive order and then instance order. */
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
    instance?: { index: number; local: Float32Array; mirrored: boolean };
  };
  type Registration = { surfaces: BoundCollisionSurface[]; instances: PBRPrimitive['instances'] };
  const records: SurfaceRecord[] = [];
  const bodies: PhysicsBody[] = [],
    owned: PhysicsBody[] = [];
  const registry = collisionSurfaceRegistry();
  const registered = new Map<PBRPrimitive, Registration>();
  const world = new Float64Array(16);
  const transform = new Matrix4();
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const [part, entry] of registered) if (registry.get(part) === entry.surfaces) registry.delete(part);
    for (const row of records) row.live?.dispose();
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
  function mirrored(matrix: Float64Array, part: PBRPrimitive) {
    transform.elements.set(matrix);
    const determinant = transform.determinant();
    if (!Number.isFinite(determinant) || determinant === 0)
      throw margoError('state', 'An authored instance has a singular transform on ' + part.node.name);
    return determinant < 0;
  }
  const sync = () => {
    if (disposed) throw margoError('disposed', 'Collision surface binding has been disposed');
    engine.store.tick(false);
    for (const [part, entry] of registered)
      if (part.instances !== entry.instances || (entry.instances && entry.instances.count !== entry.surfaces.length))
        throw margoError('state', 'The authored instances changed on ' + part.node.name);
    let visible = 0;
    for (const row of records) {
      const { part, body, instance } = row;
      const enabled = !hiddenInTree(engine.store, part.node.id);
      if (row.live) {
        if (!enabled) throw margoError('state', 'A live simulated surface is hidden: ' + part.node.name);
        row.live.verify(part.node.matrix);
      } else if (body.enabled !== enabled) body.enabled = enabled;
      if (!enabled) continue;
      visible++;
      const pose = sample(part);
      let matrix: ArrayLike<number> = part.node.matrix;
      if (instance) {
        const { data } = part.instances!;
        if (pose || instance.local.some((value, i) => value !== data[instance.index * 24 + i]))
          throw margoError('state', 'The authored instances changed on ' + part.node.name);
        matrix = instanceMatrix(matrix, data, instance.index, world);
      }
      if (row.live && pose)
        throw margoError('state', 'A live rigid hull cannot verify a deforming surface: ' + part.node.name);
      if (row.revision === pose?.revision && row.last.every((v, i) => v === matrix[i])) continue;
      if (instance && mirrored(world, part) !== instance.mirrored)
        throw margoError('state', 'An authored instance changed handedness on ' + part.node.name);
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
    type Author = {
      motion?: { isKinematic?: boolean; linearVelocity?: number[]; angularVelocity?: number[] };
      trigger?: unknown;
      joint?: unknown;
      collider?: {
        geometry?: { mesh?: number; convexHull?: boolean };
        physicsMaterial?: number;
        collisionFilter?: number;
        extras?: { margo?: { decomposition?: boolean } };
      };
    };
    const inspect = (part: PBRPrimitive) => {
      const node = doc.nodes?.[part.nodeIndex];
      if (!node) throw margoError('state', 'Missing document node for ' + part.node.name);
      const author = node.extensions?.KHR_physics_rigid_bodies as Author | undefined;
      const geometry = author?.collider?.geometry,
        motion = author?.motion;
      const simulated =
        !!motion && (geometry?.convexHull === true || author!.collider?.extras?.margo?.decomposition === true);
      // A kinematic body has infinite mass and follows its animated node (KHR_physics_rigid_bodies, Motions), so a
      // triangle mesh is a valid collider for it: the surface is refit from the node's current world pose each sync.
      // Authored velocities would move it apart from the drawn node, so only an animation-driven kinematic body binds.
      const still = (v?: number[]) => !v || v.every((x) => x === 0);
      const kinematic = motion?.isKinematic === true && still(motion.linearVelocity) && still(motion.angularVelocity);
      const why = !geometry
        ? 'no KHR_physics_rigid_bodies collider geometry'
        : geometry.mesh !== node.mesh
          ? `collider mesh ${geometry.mesh} is not the node's mesh ${node.mesh}`
          : !simulated && geometry.convexHull
            ? 'a convex hull without a simulated motion'
            : !simulated && motion && !kinematic
              ? motion.isKinematic === true
                ? 'a kinematic motion with an authored velocity'
                : 'a dynamic motion with a triangle-mesh collider'
              : !simulated && author!.collider?.extras
                ? 'collider extras without a simulated motion'
                : author!.trigger
                  ? 'a trigger'
                  : author!.joint
                    ? 'a joint'
                    : author!.collider?.collisionFilter !== undefined
                      ? 'a collision filter'
                      : part.topology
                        ? `a ${part.topology} primitive (not triangles)`
                        : !part.indices.length
                          ? 'a primitive with no triangles'
                          : '';
      return { node, author, simulated, why };
    };
    // One pass names every unsupported node, so an asset is fixed in one round.
    const reasons = new Map<string, string>();
    for (const part of model.primitives) {
      const { why } = inspect(part);
      if (why && !reasons.has(part.node.name)) reasons.set(part.node.name, why);
    }
    const refused = [...reasons].map(([name, why]) => `${name} (${why})`);
    if (refused.length)
      throw margoError(
        'unsupported',
        `Expected an authored own-mesh collision surface (a fixed or animation-driven kinematic body) on ${refused.length} ` +
          `node${refused.length === 1 ? '' : 's'}: ${refused.slice(0, 20).join(', ')}${refused.length > 20 ? `, and ${refused.length - 20} more` : ''}`,
      );
    for (const part of model.primitives) {
      if (registry.has(part)) throw margoError('state', 'Primitive already has a live collision surface binding');
      const { node, author, simulated } = inspect(part);
      const pose = sample(part);
      const instances = part.instances;
      if (instances && (!node.extensions?.EXT_mesh_gpu_instancing || simulated || pose || !instances.count))
        throw margoError('unsupported', 'Expected a static authored glTF instance transform on ' + part.node.name);
      const materialIndex = author!.collider!.physicsMaterial;
      const materialRoot = doc.extensions?.KHR_physics_rigid_bodies as
        | { physicsMaterials?: PhysicsMaterialDocument[] }
        | undefined;
      const material =
        materialIndex === undefined ? {} : physicsMaterial(materialRoot?.physicsMaterials ?? [], materialIndex);
      const surfaces: BoundCollisionSurface[] = [];
      registered.set(part, { instances, surfaces });
      // Authored contact samples name glTF primitives and vertices; a primitive split into parts keeps its vertex map.
      const authored = doc.meshes?.[node.mesh as number]?.primitives.indexOf(part.definition) ?? -1;
      const primitive =
        authored >= 0 ? authored : model.primitives.filter((p) => p.nodeIndex === part.nodeIndex).indexOf(part);
      const map = part.part?.vertexMap;
      let inverse: Int32Array | undefined;
      const vertexAt = (vertex: number) => {
        if (!map) return vertex < part.vertices.length / 20 ? vertex : -1;
        if (!inverse) {
          let top = 0;
          for (const source of map) if (source > top) top = source;
          inverse = new Int32Array(top + 1).fill(-1);
          map.forEach((source, local) => (inverse![source] = local));
        }
        return inverse[vertex] ?? -1;
      };
      // The face set an exporter wrote as the application-specific attribute _MARGO_CONTACT (glTF 2.0, 3.7.2.1).
      const facesId = (part.definition as { attributes?: Record<string, unknown> } | undefined)?.attributes
        ?._MARGO_CONTACT;
      let contactFaces: Uint8Array | undefined;
      if (facesId !== undefined) {
        const inside = model.asset.accessor(facesId, 'SCALAR'),
          count = part.vertices.length / 20;
        contactFaces = new Uint8Array(count);
        for (let local = 0; local < count; local++) {
          const source = map ? map[local]! : local;
          if (!(source < inside.length))
            throw margoError(
              'unsupported',
              `The _MARGO_CONTACT attribute of ${part.node.name} has fewer values than its vertices; re-export it`,
            );
          contactFaces[local] = inside[source]! >= 0.5 ? 1 : 0;
        }
      }
      registry.set(part, surfaces);
      for (let index = 0; index < (instances?.count ?? 1); index++) {
        const matrix = instances ? instanceMatrix(part.node.matrix, instances.data, index, world) : part.node.matrix;
        const instance = instances
          ? { index, local: instances.getMatrixAt(index), mirrored: mirrored(world, part) }
          : undefined;
        const xyz = new Float32Array((part.vertices.length / 20) * 3);
        fill(xyz, pose?.vertices ?? part.vertices, matrix);
        // Seam-split render vertices can describe one closed shell. Keep the render index order for refits.
        const welded = cleanTrimesh(xyz, part.indices, { mergeDuplicateVertices: true });
        const closed = meshHalfEdges(welded.indices).twin.every((t) => t !== 0xffffffff);
        let indices = part.indices;
        const flip = closed
          ? estimateMeshMassProperties(welded.vertices, welded.indices).method === 'flipped'
          : instance?.mirrored;
        if (flip) {
          indices = indices.slice();
          for (let i = 0; i < indices.length; i += 3)
            [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
        }
        if (
          simulated &&
          (!closed || pose || model.primitives.filter((p) => p.nodeIndex === part.nodeIndex).length !== 1)
        )
          throw margoError(
            'unsupported',
            'A live rigid hull needs one closed undeformed render primitive: ' + part.node.name,
          );
        const live = simulated ? observeAuthoredHull(model, part, physics) : undefined;
        const body =
          live?.body ??
          physics.addBody(null, {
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
          last: Float64Array.from(matrix),
          revision: pose?.revision,
          live,
          instance,
          moved: false,
          poseVersion: 0,
        };
        records.push(row);
        surfaces.push({
          sync,
          body,
          physics,
          positions: xyz,
          indices,
          closed,
          version: () => row.poseVersion,
          changed: () => row.moved,
          simulated,
          primitive,
          vertexAt,
          vertexOf: (local: number) => (map ? map[local] : local),
          ...(contactFaces ? { contactFaces } : {}),
          matrix: row.last,
          witnessedContact: live?.witnessedContact,
        });
      }
    }
    sync();
  } catch (error) {
    dispose();
    throw error;
  }
  return { bodies, sync, dispose };
}

// The one contact world of each engine (the frame check refuses surfaces bound in two worlds).
const sceneWorlds = new WeakMap<object, Promise<Physics>>();
/**
 * Binds every model's authored collision surfaces in its engine's one contact world, made on first use (the physics
 * kernel loads then), so each page, film or package that adds models to a scene binds them where the per-frame contact
 * check meets them all (docs/architecture/film-contact-coverage.md). The drawn terrain becomes the contact terrain with
 * `bindTerrainContacts` of `@margoengine/terrain/contact`. A model without authored collision is refused by name.
 * @throws MargoError (`state`) for a model of another engine, or one with no collision surfaces.
 * @example
 * const [track, car] = await Promise.all([loadGLTF(engine, '/track.glb'), loadGLTF(engine, '/car.glb')]);
 * const bound = await bindSceneContacts(engine, [track, car]);
 * // later: for (const b of bound) b.dispose();
 */
export async function bindSceneContacts(engine: object, models: readonly PBRModel[]): Promise<GLTFCollisionSurfaces[]> {
  for (const model of models)
    if (model?.['engine'] !== engine)
      throw margoError('state', 'Bind each model in the scene contact world of the engine that loaded it');
  let world = sceneWorlds.get(engine);
  if (!world) {
    world = Physics.load().then(() => new Physics(null));
    sceneWorlds.set(engine, world);
    // A failed kernel load is tried again by the next call.
    world.catch(() => sceneWorlds.delete(engine));
  }
  const physics = await world;
  const bound: GLTFCollisionSurfaces[] = [];
  try {
    for (const model of models) bound.push(bindGLTFCollisionSurfaces(model, physics));
  } catch (error) {
    for (const b of bound) b.dispose();
    throw error;
  }
  return bound;
}
