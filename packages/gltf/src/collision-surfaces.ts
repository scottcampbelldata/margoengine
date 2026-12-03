import type { Physics, PhysicsBody } from '@margoengine/physics';
import { posedVertices } from '../../shared/pose-source.js';
import { hiddenInTree } from '../../shared/visibility.js';
import { margoError } from '../../shared/errors.js';
import type { PBRModel, PBRPrimitive } from './pbr.js';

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
 * A fixed surface can support a dynamic body in the supplied world. Use applyGLTFPhysics for simulated rigid bodies.
 * Call sync after applying a pose and before querying. Skin and morph deformers must expose the pose they render.
 */
export function bindGLTFCollisionSurfaces(model: PBRModel, physics: Physics): GLTFCollisionSurfaces {
  const engine = model['engine'];
  const doc = model.asset.doc;
  type Record = { part: PBRPrimitive; body: PhysicsBody; xyz: Float32Array; last: Float64Array; revision?: number };
  const records: Record[] = [];
  const bodies: PhysicsBody[] = [];
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const body of bodies) physics.removeBody(body);
  };
  const sample = (part: PBRPrimitive) => {
    const pose = posedVertices(part);
    if (!pose && (part.deformed || doc.nodes?.[part.nodeIndex]?.skin !== undefined || part.definition.targets?.length))
      throw margoError('state', 'Missing live skin or morph pose for collision: ' + part.node.name);
    return pose;
  };
  function fill(target: Float32Array, src: Float32Array, m: ArrayLike<number>) {
    for (let v = 0, o = 0; v < src.length; v += 20, o += 3) {
      const x = src[v], y = src[v + 1], z = src[v + 2];
      for (let a = 0; a < 3; a++) target[o + a] = m[a]*x + m[4+a]*y + m[8+a]*z + m[12+a];
    }
  }
  const sync = () => {
    if (disposed) throw margoError('disposed', 'Collision surface binding has been disposed');
    engine.store.tick(false);
    let visible = 0;
    for (const row of records) {
      const {part, body} = row;
      const enabled = !hiddenInTree(engine.store, part.node.id);
      if (body.enabled !== enabled) body.enabled = enabled;
      if (!enabled) continue;
      visible++;
      const pose = sample(part), matrix = part.node.matrix;
      if (row.revision === pose?.revision && row.last.every((v,i) => v === matrix[i])) continue;
      fill(row.xyz, pose?.vertices ?? part.vertices, matrix);
      body.colliders[0].setVertices(row.xyz, {now:true});
      row.last.set(matrix);
      row.revision = pose?.revision;
    }
    return visible;
  };
  try {
    if (!model.primitives.length) throw margoError('state', 'No collision surfaces in model');
    engine.store.tick(false);
    for (const part of model.primitives) {
      const node = doc.nodes?.[part.nodeIndex];
      if (!node) throw margoError('state','Missing document node for '+part.node.name);
      const author = node.extensions?.KHR_physics_rigid_bodies as {motion?:unknown;trigger?:unknown;joint?:unknown;
        collider?:{geometry?:{mesh?:number;convexHull?:boolean};physicsMaterial?:number;collisionFilter?:number;extras?:unknown}} | undefined;
      const geometry = author?.collider?.geometry;
      if (!geometry || geometry.mesh !== node.mesh || geometry.convexHull || author?.motion || author?.trigger ||
          author?.joint || author?.collider?.physicsMaterial !== undefined || author?.collider?.collisionFilter !== undefined ||
          author?.collider?.extras || part.instances || part.topology || !part.indices.length)
        throw margoError('unsupported', 'Expected an authored own-mesh collision surface on ' + part.node.name);
      const pose = sample(part), xyz = new Float32Array(part.vertices.length/20*3);
      fill(xyz, pose?.vertices ?? part.vertices, part.node.matrix);
      const body = physics.addBody(null,{type:'fixed',colliders:{shape:'trimesh',vertices:xyz,indices:part.indices,
        deformable:true,fixInternalEdges:true}});
      bodies.push(body);
      body.enabled = !hiddenInTree(engine.store, part.node.id);
      records.push({part,body,xyz,last:Float64Array.from(part.node.matrix),revision:pose?.revision});
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return {bodies,sync,dispose};
}
