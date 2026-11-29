import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { EngineKernel } from '@margoengine/core';
import type { EnginePlugin, Mesh as EngineMesh } from '@margoengine/core/extension';
import type {
  Physics as PhysicsWorld,
  PhysicsOptions,
  PhysicsBody,
  BodyOptions,
  ColliderOptions,
  CollisionEvent,
  JointOptions,
  PhysicsJoint,
} from '@margoengine/physics';
import { Mesh, type MeshProps } from './components.js';
import { Instances, Instance, type InstancesProps, type InstanceProps } from './instances.js';
import { splitPointerHandlers } from './events.js';
import { useScene, useCommit, useResourceEffect, type Scene, type Registry } from './internal.js';
import { sceneOwner } from './scene-owner.js';
import { descendants, worldPose, setWorldPose, type Triple, type Quaternion } from './scene-transform.js';
import { rotateByQuaternion } from '@margoengine/math/quat';
import { optionalPeer } from './optional.js';
import { fault, rangeError } from '../../shared/errors.js';

interface PhysicsState {
  world: PhysicsWorld | null;
  sync: Set<() => void>;
}
const Context = /* @__PURE__ */ createContext<PhysicsState | null>(null);
/** Props of the Physics component; every prop is optional unless noted. */
export interface PhysicsProps extends PhysicsOptions {
  children?: ReactNode;
  onReady?: (physics: PhysicsWorld) => void;
  onError?: (error: unknown) => void;
}

/** Own one optional physics world, loaded on mount, stepped by the engine in always and demand modes. */
export function Physics({
  children,
  onReady,
  onError,
  gravity,
  paused = false,
  timeScale = 1,
  ...options
}: PhysicsProps) {
  const scene = useScene(),
    { engine } = scene,
    [world, setWorld] = useState<PhysicsWorld | null>(null),
    sync = useMemo(() => new Set<() => void>(), [engine]);
  const { contactFilter, intersectionFilter, contactModifier } = options;
  const latest = useRef({
    onReady,
    onError,
    gravity,
    paused,
    timeScale,
    contactFilter,
    intersectionFilter,
    contactModifier,
  });
  latest.current = { onReady, onError, gravity, paused, timeScale, contactFilter, intersectionFilter, contactModifier };
  useResourceEffect(
    (lease) => {
      let current: PhysicsWorld | undefined, plugin: EnginePlugin | undefined;
      setWorld(null);
      void optionalPeer('@margoengine/physics', () => import('@margoengine/physics'))
        .then(async (api) => {
          await api.Physics.load();
          if (!lease.active || engine.disposed) return;
          // The hooks read the latest props at call time, so a new function each render keeps the world (KB-REACT-PHYSWORLD1).
          const hooks = latest.current;
          current = new api.Physics(null, {
            ...options,
            gravity: hooks.gravity,
            paused: hooks.paused,
            timeScale: hooks.timeScale,
            contactFilter: hooks.contactFilter && ((a, b) => latest.current.contactFilter?.(a, b) ?? true),
            intersectionFilter:
              hooks.intersectionFilter && ((a, b) => latest.current.intersectionFilter?.(a, b) ?? true),
            contactModifier: hooks.contactModifier && ((contact) => latest.current.contactModifier?.(contact)),
          });
          const instance = current;
          // The wrapper's update runs after the solver's step, before the engine ticks transforms.
          // The engine owns the wrapper, not the world, so unmount removes the wrapper from its scene.
          sceneOwner(scene).use(
            (plugin = {
              name: instance.name,
              setup: () => instance.setup(engine as unknown as EngineKernel),
              onPreUpdate(delta) {
                instance.update(delta);
                for (const update of sync) update();
              },
              dispose: () => instance.dispose(),
            }),
          );
          setWorld(instance);
          latest.current.onReady?.(instance);
        })
        .catch((error) => {
          current?.dispose();
          if (lease.active && !engine.disposed) {
            try {
              latest.current.onError?.(error);
            } finally {
              engine.onError(error);
            }
          }
        });
      return () => {
        // The world's own dispose detaches only a plugin registered as itself, so the wrapper leaves its scene here.
        const owner = plugin && !engine.disposed ? engine.sceneOf(plugin) : undefined;
        if (owner) owner.removePlugin(plugin!.name);
        current?.dispose();
      };
    },
    [
      engine,
      scene.world,
      sync,
      options.name,
      options.fixedTimestep,
      options.maxSubsteps,
      options.interpolate,
      options.solverIterations,
      options.substeps,
      options.iterations,
      options.film,
      options.fidelity,
      options.lengthUnit,
      options.predictionDistance,
      options.arena,
      // Only whether a hook is given changes the world; the functions themselves are read at call time.
      !contactFilter,
      !intersectionFilter,
      !contactModifier,
    ],
  );
  useCommit(() => {
    if (!world || world.isDisposed) return;
    world.gravity = gravity ?? [0, -9.81, 0];
    world.paused = paused;
    world.timeScale = timeScale;
  }, [world, gravity?.[0], gravity?.[1], gravity?.[2], paused, timeScale]);
  const value = useMemo(() => ({ world, sync }), [world, sync]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Returns the Physics world of the nearest Physics component (null until it is ready); throws a MargoError (`state`) outside one. */
export function usePhysics(): PhysicsWorld | null {
  const state = useContext(Context);
  if (!state) throw fault('state', 'usePhysics requires <Physics>; call it inside one', 'react-usage');
  return state.world;
}
/** Collider fitted to the mesh geometry: 'cuboid', 'hull' or 'trimesh'. */
export type AutomaticColliderMode = 'cuboid' | 'hull' | 'trimesh';
/** Colliders for a RigidBody: explicit options, a generation mode, or false for none. */
export type RigidBodyColliders = ColliderOptions | readonly ColliderOptions[] | AutomaticColliderMode | false;
/** Props of the RigidBody component; every prop is optional unless noted. */
export interface RigidBodyProps extends Omit<BodyOptions, 'position' | 'rotation' | 'colliders'>, MeshProps {
  /** Fit descendant geometry or loader bounds; false disables only automatic colliders. */
  colliders?: RigidBodyColliders;
  /** A collider of this body began touching another body. */
  onContactStart?: (event: CollisionEvent) => void;
  /** A collider of this body stopped touching another body. */
  onContactEnd?: (event: CollisionEvent) => void;
  /** A sensor collider began overlapping (this body's sensor or another body's sensor). */
  onIntersectionStart?: (event: CollisionEvent) => void;
  /** A sensor overlap ended. */
  onIntersectionEnd?: (event: CollisionEvent) => void;
  onReady?: (body: PhysicsBody) => void;
  onError?: (error: unknown) => void;
}
interface ColliderRequest {
  registry: Registry;
  options: () => ColliderOptions;
  onError: (error: unknown) => void;
  body?: PhysicsBody;
  mesh?: EngineMesh;
  collider?: ReturnType<PhysicsBody['addCollider']>;
  failed?: boolean;
}
interface BodyState {
  requests: Set<ColliderRequest>;
  refresh: () => void;
}
const BodyContext = /* @__PURE__ */ createContext<BodyState | null>(null);
/**
 * A dependency key that compares option values, not identities: an inline `[0, 0, 0]` or `{ shape: 'ball' }` is a new object
 * every render, and keying on it remade the body or joint each time. Typed arrays key by their numbers and Infinity and NaN
 * stay apart from null, which plain JSON merges (KB-REACT-PHYSPROPS1, KB-REACT-JOINTJSON1). Functions are not part of the key,
 * and neither is `userData` at any depth: it is the caller's (often holding a mesh or itself) and follows the prop in place.
 */
function valueKey(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  return JSON.stringify(value, (name, item: unknown) =>
    name === 'userData'
      ? undefined
      : typeof item === 'number' && !Number.isFinite(item)
        ? `#${item}`
        : ArrayBuffer.isView(item) && !(item instanceof DataView)
          ? Array.from(item as unknown as ArrayLike<number>)
          : item,
  );
}

/** One body drives a transform group; children retain their local transforms. */
export function RigidBody({ children, position, rotation, scale, ...props }: RigidBodyProps) {
  const [events, options] = splitPointerHandlers(props);
  const binding = useMemo<BodyState>(() => ({ requests: new Set(), refresh: () => {} }), []);
  return (
    <BodyContext.Provider value={binding}>
      <Mesh position={position} rotation={rotation} scale={scale} {...events}>
        <BodyBinding {...options} transform={{ position, rotation, scale }} />
        {children}
      </Mesh>
    </BodyContext.Provider>
  );
}

const retainedGeometryError =
  'RigidBody: automatic trimesh collider generation requires retained CPU geometry; provide an explicit <CuboidCollider> or configure loader geometry retention';
const missingBoundsError =
  'RigidBody: automatic collider generation requires mesh bounds or retained CPU geometry; provide an explicit <CuboidCollider>';
/** Read only existing CPU arrays and cached loader bounds. Never read a GPU buffer back. */
function fitCollider(
  scene: Scene,
  root: EngineMesh,
  position: Triple,
  rotation: Quaternion,
  mode: AutomaticColliderMode,
): ColliderOptions | undefined {
  root.engine.store.tick(false);
  const inverse: Quaternion = [-rotation[0], -rotation[1], -rotation[2], rotation[3]],
    min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity],
    points: number[] = [],
    indices: number[] = [];
  const meshes = new Set(descendants(root.engine, root));
  const point = (world: Triple) => {
    const p = rotateByQuaternion([world[0] - position[0], world[1] - position[1], world[2] - position[2]], inverse);
    if (p.some((value) => !Number.isFinite(value)))
      throw rangeError(
        'RigidBody: collider geometry contains non-finite positions; fix the mesh data or pass an explicit collider',
        'react-arguments',
      );
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], p[axis]);
      max[axis] = Math.max(max[axis], p[axis]);
    }
    if (mode !== 'cuboid') points.push(...p);
  };
  const boundCorners = (bounds: ArrayLike<number> | undefined, mesh?: EngineMesh): boolean => {
    if (!bounds || ![4, 6].includes(bounds.length) || Array.from(bounds).some((value) => !Number.isFinite(value)))
      return false;
    const min =
        bounds.length === 4
          ? [bounds[0] - bounds[3], bounds[1] - bounds[3], bounds[2] - bounds[3]]
          : [bounds[0], bounds[1], bounds[2]],
      max =
        bounds.length === 4
          ? [bounds[0] + bounds[3], bounds[1] + bounds[3], bounds[2] + bounds[3]]
          : [bounds[3], bounds[4], bounds[5]];
    if (min.some((value, axis) => value > max[axis])) return false;
    for (let corner = 0; corner < 8; corner++) {
      const [x, y, z] = [corner & 1 ? max[0] : min[0], corner & 2 ? max[1] : min[1], corner & 4 ? max[2] : min[2]],
        m = mesh?.matrix;
      point(
        m
          ? [
              m[0] * x + m[4] * y + m[8] * z + m[12],
              m[1] * x + m[5] * y + m[9] * z + m[13],
              m[2] * x + m[6] * y + m[10] * z + m[14],
            ]
          : [x, y, z],
      );
    }
    return true;
  };
  const geometry = (
    mesh: EngineMesh,
    vertices: ArrayLike<number> | undefined,
    sourceIndices: ArrayLike<number> | undefined,
    stride: number,
  ): boolean => {
    if (
      !vertices?.length ||
      vertices.length % stride ||
      (mode === 'trimesh' && (!sourceIndices?.length || sourceIndices.length % 3))
    )
      return false;
    const m = mesh.matrix,
      offset = points.length / 3;
    for (let at = 0; at < vertices.length; at += stride) {
      const x = vertices[at],
        y = vertices[at + 1],
        z = vertices[at + 2];
      point([
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
      ]);
    }
    if (mode === 'trimesh')
      for (let at = 0; at < sourceIndices!.length; at++) indices.push(sourceIndices![at] + offset);
    return true;
  };
  for (const mesh of meshes)
    if (mesh.geometry && !geometry(mesh, mesh.geometry.vertices, mesh.geometry.indices, 6)) {
      if (mode === 'trimesh') throw fault('state', retainedGeometryError, 'react-usage');
      if (!boundCorners(mesh.geometry.bounds, mesh)) throw fault('state', missingBoundsError, 'react-usage');
    }
  for (const model of scene.resources.models)
    if (!model.disposed && meshes.has(model.root)) {
      let missing = !model.primitives.length;
      for (const primitive of model.primitives)
        if (!geometry(primitive.node, primitive.vertices, primitive.indices, 20)) missing = true;
      if (!missing) continue;
      if (mode === 'trimesh') throw fault('state', retainedGeometryError, 'react-usage');
      // Plugin-owned primitives may expose bounds without CPU attributes. Their bounds are world-space.
      let bounds: ArrayLike<number> | undefined;
      try {
        bounds = model.bounds;
      } catch {
        throw fault('state', missingBoundsError, 'react-usage');
      }
      if (!boundCorners(bounds)) throw fault('state', missingBoundsError, 'react-usage');
    }
  if (!Number.isFinite(min[0])) return;
  if (mode === 'trimesh') return { shape: 'trimesh', vertices: points, indices };
  if (mode === 'hull') return { shape: 'convexHull', points };
  return {
    shape: 'box',
    halfExtents: max.map((value, index) => Math.max((value - min[index]) / 2, 1e-6)) as unknown as Triple,
    offset: max.map((value, index) => (value + min[index]) / 2) as unknown as Triple,
  };
}

type ColliderBaseProps = Omit<
  Extract<ColliderOptions, { shape: 'box' }>,
  'shape' | 'halfExtents' | 'offset' | 'rotation'
> &
  Pick<MeshProps, 'position' | 'rotation' | 'scale'> & { onError?: (error: unknown) => void };
/** Props of the CuboidCollider component; every prop is optional unless noted. */
export interface CuboidColliderProps extends ColliderBaseProps {
  /** Half extents in local units. */ args: Triple;
}
/** Props of the BallCollider component; every prop is optional unless noted. */
export interface BallColliderProps extends ColliderBaseProps {
  args: readonly [radius: number];
}
/** Capsule along the local Y axis: `args` is `[halfHeight, radius]` of the straight section and caps. */
export interface CapsuleColliderProps extends ColliderBaseProps {
  args: readonly [halfHeight: number, radius: number];
}
/** Cylinder along the local Y axis: `args` is `[halfHeight, radius]`. */
export interface CylinderColliderProps extends ColliderBaseProps {
  args: readonly [halfHeight: number, radius: number];
}
/** Cone along the local Y axis: `args` is `[halfHeight, radius]`. */
export interface ConeColliderProps extends ColliderBaseProps {
  args: readonly [halfHeight: number, radius: number];
}
/** Props of `ConvexHullCollider`. */
export interface ConvexHullColliderProps extends ColliderBaseProps {
  /** Flat `x, y, z` points in local units; the collider is their convex hull. */
  args: readonly [points: ArrayLike<number>];
}
/** Props of `TrimeshCollider`. */
export interface TrimeshColliderProps extends ColliderBaseProps {
  /** Flat `x, y, z` vertices and triangle indices in local units. Use it on fixed bodies. */
  args: readonly [vertices: ArrayLike<number>, indices: ArrayLike<number>];
}
/** Props of `HeightfieldCollider`. */
export interface HeightfieldColliderProps extends ColliderBaseProps {
  /** `rows`, `columns`, `(rows + 1) * (columns + 1)` heights, and the `[x, y, z]` scale of the whole field. */
  args: readonly [rows: number, columns: number, heights: ArrayLike<number>, scale: Triple];
}
function ShapeCollider({
  shape,
  position,
  rotation,
  scale,
  onError,
  ...options
}: ColliderBaseProps & { shape: ColliderOptions }) {
  return (
    <Mesh position={position} rotation={rotation} scale={scale}>
      <ColliderBinding
        options={{ ...options, ...shape } as ColliderOptions}
        transform={{ position, rotation, scale }}
        onError={onError}
      />
    </Mesh>
  );
}
/** Explicit collider children work before a visual asset finishes loading. */
export function CuboidCollider({ args, ...props }: CuboidColliderProps) {
  return <ShapeCollider {...props} shape={{ shape: 'box', halfExtents: args }} />;
}
/** The ball collider component. */
export function BallCollider({ args, ...props }: BallColliderProps) {
  return <ShapeCollider {...props} shape={{ shape: 'sphere', radius: args[0] }} />;
}
/** Capsule collider along the local Y axis; `args` is `[halfHeight, radius]`. */
export function CapsuleCollider({ args, ...props }: CapsuleColliderProps) {
  return <ShapeCollider {...props} shape={{ shape: 'capsule', halfHeight: args[0], radius: args[1] }} />;
}
/** Cylinder collider along the local Y axis; `args` is `[halfHeight, radius]`. */
export function CylinderCollider({ args, ...props }: CylinderColliderProps) {
  return <ShapeCollider {...props} shape={{ shape: 'cylinder', halfHeight: args[0], radius: args[1] }} />;
}
/** Cone collider along the local Y axis; `args` is `[halfHeight, radius]`. */
export function ConeCollider({ args, ...props }: ConeColliderProps) {
  return <ShapeCollider {...props} shape={{ shape: 'cone', halfHeight: args[0], radius: args[1] }} />;
}
/** Convex hull of flat `x, y, z` points; `args` is `[points]`. */
export function ConvexHullCollider({ args, ...props }: ConvexHullColliderProps) {
  return <ShapeCollider {...props} shape={{ shape: 'convexHull', points: args[0] }} />;
}
/** Exact triangle-mesh collider; `args` is `[vertices, indices]`. Use it on fixed bodies. */
export function TrimeshCollider({ args, ...props }: TrimeshColliderProps) {
  return <ShapeCollider {...props} shape={{ shape: 'trimesh', vertices: args[0], indices: args[1] }} />;
}
/** Regular-grid terrain collider; `args` is `[rows, columns, heights, scale]`. */
export function HeightfieldCollider({ args, ...props }: HeightfieldColliderProps) {
  return (
    <ShapeCollider
      {...props}
      shape={{ shape: 'heightfield', rows: args[0], columns: args[1], heights: args[2], scale: args[3] }}
    />
  );
}
function scalePoints(points: ArrayLike<number>, scale: Triple): number[] {
  const out = new Array<number>(points.length);
  for (let at = 0; at < points.length; at++) out[at] = points[at] * scale[at % 3];
  return out;
}
/** Apply a collider child's world scale to its shape, the way a visual mesh would be scaled. */
function scaleCollider(source: ColliderOptions, scale: Triple): ColliderOptions {
  const abs = scale.map(Math.abs) as unknown as Triple,
    radial = Math.max(abs[0], abs[2]);
  switch (source.shape) {
    case 'box':
      return {
        ...source,
        halfExtents: source.halfExtents?.map((value, axis) => value * abs[axis]) as unknown as Triple,
      };
    case 'sphere':
      return { ...source, radius: source.radius === undefined ? undefined : source.radius * Math.max(...abs) };
    case 'capsule':
      // A capsule from two end points scales its points; along X or Z it lengthens along that axis.
      if ('a' in source)
        return {
          ...source,
          a: source.a.map((value, axis) => value * scale[axis]!) as unknown as Triple,
          b: source.b.map((value, axis) => value * scale[axis]!) as unknown as Triple,
          radius: source.radius * radial,
        };
      return {
        ...source,
        halfHeight: source.halfHeight * abs[source.axis === 'x' ? 0 : source.axis === 'z' ? 2 : 1]!,
        radius: source.radius * radial,
      };
    case 'cylinder':
    case 'cone':
      return { ...source, halfHeight: source.halfHeight * abs[1], radius: source.radius * radial };
    case 'tetrahedron':
      return {
        ...source,
        a: source.a.map((value, axis) => value * scale[axis]!) as unknown as Triple,
        b: source.b.map((value, axis) => value * scale[axis]!) as unknown as Triple,
        c: source.c.map((value, axis) => value * scale[axis]!) as unknown as Triple,
        d: source.d.map((value, axis) => value * scale[axis]!) as unknown as Triple,
      };
    case 'convexHull':
      return source.points ? { ...source, points: scalePoints(source.points, scale) } : source;
    case 'trimesh':
      return source.vertices ? { ...source, vertices: scalePoints(source.vertices, scale) } : source;
    case 'heightfield':
      return { ...source, scale: source.scale.map((value, axis) => value * abs[axis]) as unknown as Triple };
    default:
      return source;
  }
}
function releaseCollider(request: ColliderRequest): void {
  if (request.collider && request.body?.valid) request.body.removeCollider(request.collider);
  request.collider = undefined;
  request.body = undefined;
  request.mesh = undefined;
}
function ColliderBinding({
  options,
  transform,
  onError,
}: {
  options: ColliderOptions;
  transform: Pick<MeshProps, 'position' | 'rotation' | 'scale'>;
  onError?: (error: unknown) => void;
}) {
  const binding = useContext(BodyContext);
  if (!binding) throw fault('state', 'Collider components require <RigidBody>; render them inside one', 'react-usage');
  const { engine, registry } = useScene(),
    live = useRef<ColliderRequest | undefined>(undefined),
    latest = useRef({ options, onError });
  latest.current = { options, onError };
  useCommit(() => {
    if (!registry) return;
    const request: ColliderRequest = (live.current = {
      registry,
      options: () => latest.current.options,
      onError: (error) => {
        try {
          latest.current.onError?.(error);
        } finally {
          engine.onError(error);
        }
      },
    });
    // Decide whether automatic fitting is needed after the whole layout commit:
    // replacing an explicit collider briefly leaves the request set empty.
    const refresh = () =>
      queueMicrotask(() => {
        if (!engine.disposed) binding.refresh();
      });
    registry.attachments.add(refresh);
    binding.requests.add(request);
    refresh();
    return () => {
      if (live.current === request) live.current = undefined;
      registry.attachments.delete(refresh);
      binding.requests.delete(request);
      releaseCollider(request);
      refresh();
    };
  }, [
    engine,
    registry,
    binding,
    valueKey(options),
    transform.position?.[0],
    transform.position?.[1],
    transform.position?.[2],
    transform.rotation?.[0],
    transform.rotation?.[1],
    transform.rotation?.[2],
    transform.scale?.[0],
    transform.scale?.[1],
    transform.scale?.[2],
  ]);
  useCommit(() => {
    if (live.current?.collider) live.current.collider.userData = options.userData;
  }, [options.userData]);
  return null;
}

function BodyBinding({
  onReady,
  onError,
  onContactStart,
  onContactEnd,
  onIntersectionStart,
  onIntersectionEnd,
  transform,
  ...options
}: Omit<RigidBodyProps, keyof MeshProps> & { transform: Pick<MeshProps, 'position' | 'rotation' | 'scale'> }) {
  const state = useContext(Context);
  if (!state) throw fault('state', 'RigidBody requires <Physics>; render it inside one', 'react-usage');
  const binding = useContext(BodyContext)!,
    scene = useScene(),
    { engine, registry } = scene,
    { userData } = options,
    made = useRef<PhysicsBody | undefined>(undefined),
    latest = useRef({
      onReady,
      onError,
      onContactStart,
      onContactEnd,
      onIntersectionStart,
      onIntersectionEnd,
      userData,
    });
  latest.current = { onReady, onError, onContactStart, onContactEnd, onIntersectionStart, onIntersectionEnd, userData };
  useResourceEffect(
    (lease) => {
      const world = state.world;
      if (!world || world.isDisposed || !registry) return;
      let body: PhysicsBody | undefined,
        unsubscribe: Array<() => void> = [],
        root: EngineMesh | undefined,
        automatic: ReturnType<PhysicsBody['addCollider']> | undefined,
        autoFailed = false;
      const mode =
        options.colliders === undefined
          ? 'cuboid'
          : typeof options.colliders === 'string'
            ? options.colliders
            : undefined;
      const fail = (error: unknown) => {
        if (lease.active && !engine.disposed) {
          try {
            latest.current.onError?.(error);
          } finally {
            engine.onError(error);
          }
        }
      };
      const refresh = () => {
        if (!lease.active || engine.disposed || !body?.valid || !root || engine.meshes.get(root.id) !== root) return;
        const pose = worldPose(root),
          inverse: Quaternion = [-pose.rotation[0], -pose.rotation[1], -pose.rotation[2], pose.rotation[3]];
        if (binding.requests.size && automatic) {
          body.removeCollider(automatic);
          automatic = undefined;
        }
        for (const request of binding.requests) {
          const mesh = request.registry.current;
          if (request.body !== body || request.mesh !== mesh) releaseCollider(request);
          if (!mesh || engine.meshes.get(mesh.id) !== mesh || request.collider || request.failed) continue;
          try {
            const child = worldPose(mesh),
              source = request.options(),
              offset = rotateByQuaternion(
                [
                  child.position[0] - pose.position[0],
                  child.position[1] - pose.position[1],
                  child.position[2] - pose.position[2],
                ],
                inverse,
              );
            const [px, py, pz, pw] = pose.rotation,
              [qx, qy, qz, qw] = child.rotation;
            const rotation: Quaternion = [
              pw * qx - px * qw - py * qz + pz * qy,
              pw * qy + px * qz - py * qw - pz * qx,
              pw * qz - px * qy + py * qx - pz * qw,
              pw * qw + px * qx + py * qy + pz * qz,
            ];
            const collider = scaleCollider(source, child.scale);
            request.collider = body.addCollider({ ...collider, offset, rotation });
            request.body = body;
            request.mesh = mesh;
          } catch (error) {
            request.failed = true;
            request.onError(error);
          }
        }
        if (mode && !binding.requests.size && !automatic && !autoFailed)
          try {
            const collider = fitCollider(scene, root, pose.position, pose.rotation, mode);
            if (collider) automatic = body.addCollider(collider);
          } catch (error) {
            autoFailed = true;
            fail(error);
          }
      };
      binding.refresh = refresh;
      const attach = (mesh: EngineMesh) => {
        if (engine.disposed || lease.closed || root === mesh) return;
        // Suspense reveal can recreate the Mesh while this resource lease retains its body.
        root = mesh;
        if (body) {
          queueMicrotask(() => {
            if (
              lease.active &&
              root === mesh &&
              body?.valid &&
              !engine.disposed &&
              engine.meshes.get(mesh.id) === mesh
            ) {
              setWorldPose(mesh, body.position, body.rotation);
              refresh();
            }
          });
          return;
        }
        if (!lease.active) return;
        try {
          const pose = worldPose(mesh),
            native =
              options.colliders === undefined || typeof options.colliders === 'string' || options.colliders === false
                ? []
                : options.colliders;
          body = world.addBody(null, {
            ...options,
            userData: latest.current.userData,
            position: pose.position,
            rotation: pose.rotation,
            colliders: native,
          });
          const own = body;
          made.current = own;
          // Handlers are read at event time, so changing a callback never recreates the body.
          for (const [type, key] of [
            ['contactstart', 'onContactStart'],
            ['contactend', 'onContactEnd'],
            ['intersectionstart', 'onIntersectionStart'],
            ['intersectionend', 'onIntersectionEnd'],
          ] as const)
            unsubscribe.push(
              world.on(type, (event) => {
                if (event.bodyA === own || event.bodyB === own) latest.current[key]?.(event);
              }),
            );
          refresh();
          latest.current.onReady?.(body);
        } catch (error) {
          for (const off of unsubscribe) off();
          unsubscribe = [];
          body?.remove();
          body = undefined;
          fail(error);
        }
      };
      const update = () => {
        if (!body?.valid || !root || engine.meshes.get(root.id) !== root) return;
        const p = body.pose,
          alpha = world.interpolate ? world.alpha : 1;
        const position: Triple = [
          p[0] + (p[7] - p[0]) * alpha,
          p[1] + (p[8] - p[1]) * alpha,
          p[2] + (p[9] - p[2]) * alpha,
        ];
        // Shortest-path normalized quaternion interpolation matches rigid body orientation.
        const sign = p[3] * p[10] + p[4] * p[11] + p[5] * p[12] + p[6] * p[13] < 0 ? -1 : 1;
        const q = [0, 1, 2, 3].map((index) => p[3 + index] * (1 - alpha) + p[10 + index] * alpha * sign),
          length = Math.hypot(...q);
        const rotation = q.map((value) => value / length) as unknown as Quaternion;
        setWorldPose(root, position, rotation);
        refresh();
      };
      registry.attachments.add(attach);
      state.sync.add(update);
      if (registry.current) attach(registry.current);
      return () => {
        registry.attachments.delete(attach);
        state.sync.delete(update);
        if (binding.refresh === refresh) binding.refresh = () => {};
        for (const request of binding.requests) if (request.body === body) releaseCollider(request);
        for (const off of unsubscribe) off();
        if (made.current === body) made.current = undefined;
        if (!world.isDisposed) body?.remove();
      };
    },
    [
      engine,
      registry,
      state.world,
      state.sync,
      options.type,
      // Array and object options key by value, so an equal inline literal keeps the body (KB-REACT-PHYSPROPS1).
      valueKey(options.colliders),
      valueKey(options.linearVelocity),
      valueKey(options.angularVelocity),
      options.linearDamping,
      options.angularDamping,
      options.gravityScale,
      options.ccd,
      options.softCcdPrediction,
      options.maxLinearSpeed,
      options.maxAngularSpeed,
      options.canSleep,
      options.sleeping,
      options.lockRotations,
      options.lockTranslations,
      valueKey(options.enabledRotations),
      valueKey(options.enabledTranslations),
      options.additionalMass,
      options.follow,
      options.dominance,
      transform.position?.[0],
      transform.position?.[1],
      transform.position?.[2],
      transform.rotation?.[0],
      transform.rotation?.[1],
      transform.rotation?.[2],
      transform.scale?.[0],
      transform.scale?.[1],
      transform.scale?.[2],
    ],
  );
  // userData is the caller's to change: it follows the prop on the live body instead of rebuilding it.
  useCommit(() => {
    if (made.current?.valid) made.current.userData = userData;
  }, [userData]);
  return null;
}
/**
 * Connect two bodies with a fixed, spherical, revolute or prismatic joint. Pass the bodies from `RigidBody`
 * `onReady` (kept in state or a ref callback); returns the joint once both exist, otherwise null. The joint is
 * removed on unmount and rebuilt when the bodies or options change.
 */
export function useJoint(
  bodyA: PhysicsBody | null | undefined,
  bodyB: PhysicsBody | null | undefined,
  options: JointOptions,
): PhysicsJoint | null {
  const world = usePhysics(),
    [joint, setJoint] = useState<PhysicsJoint | null>(null),
    latest = useRef(options),
    key = valueKey(options);
  latest.current = options;
  useEffect(() => {
    if (!world || world.isDisposed || !bodyA?.valid || !bodyB?.valid) return;
    // The options themselves, not a JSON copy: Infinity, typed arrays and userData pass unchanged (KB-REACT-JOINTJSON1).
    const created = world.addJoint(bodyA, bodyB, latest.current);
    setJoint(created);
    return () => {
      setJoint(null);
      if (created.valid && !world.isDisposed) created.remove();
    };
  }, [world, bodyA, bodyB, key]);
  useEffect(() => {
    if (joint?.valid) joint.userData = options.userData;
  }, [joint, options.userData]);
  return joint;
}
function useStepEvent(type: 'beforestep' | 'afterstep', callback: (delta: number) => void): void {
  const world = usePhysics(),
    latest = useRef(callback);
  latest.current = callback;
  useEffect(() => {
    if (!world || world.isDisposed) return;
    return world.on(type, (delta) => latest.current(delta));
  }, [world, type]);
}
/** Run `callback(delta)` before every fixed physics step; drive kinematic bodies and character controllers here. */
export function useBeforePhysicsStep(callback: (delta: number) => void): void {
  useStepEvent('beforestep', callback);
}
/** Run `callback(delta)` after every fixed physics step. */
export function useAfterPhysicsStep(callback: (delta: number) => void): void {
  useStepEvent('afterstep', callback);
}
export type {
  PhysicsBody,
  BodyOptions,
  PhysicsOptions,
  ColliderOptions,
  CollisionEvent,
  JointOptions,
  PhysicsJoint,
} from '@margoengine/physics';

/** One body of `<RigidBodyInstances>`: its start pose, tint and any `RigidBody` prop that differs from the shared ones. */
export interface RigidBodyInstance extends Omit<RigidBodyProps, 'children' | 'onReady'> {
  /** React key of this body, so a list that changes keeps each body. Default its index. */
  key?: string | number;
  /** sRGB hex or linear RGB multiplier of the shared material. Default white. */
  color?: InstanceProps['color'];
}
/** Props of `<RigidBodyInstances>`; every prop but `instances` is optional. */
export interface RigidBodyInstancesProps
  extends Omit<RigidBodyProps, 'children' | 'onReady' | 'position' | 'rotation' | 'scale'>,
    Pick<InstancesProps, 'limit' | 'geometry' | 'material'> {
  /** One entry per body. A new entry adds a body, a removed one removes it; changing an entry's pose rebuilds that body. */
  instances: readonly RigidBodyInstance[];
  /** The shared geometry and material of the instanced mesh (`<BoxGeometry>`, `<PbrMaterial>`), or use `geometry`. */
  children?: ReactNode;
  /** Called once per body when it exists, with its index in `instances`. */
  onReady?: (body: PhysicsBody, index: number) => void;
}
/**
 * Many rigid bodies drawn as one instanced mesh: every entry of `instances` is a `RigidBody` (shared props, overridden per
 * entry) whose body drives one instance of `<Instances>`, so a thousand falling crates are one draw call. Colliders fit
 * the shared geometry per body as `RigidBody`'s do (default 'cuboid'). Needs `<Physics>`; each body is removed with its
 * entry or on unmount.
 */
export function RigidBodyInstances({
  instances,
  children,
  limit,
  geometry,
  material,
  onReady,
  ...shared
}: RigidBodyInstancesProps) {
  const latest = useRef(onReady);
  latest.current = onReady;
  return (
    <Instances limit={limit ?? Math.max(instances.length, 1)} geometry={geometry} material={material}>
      {children}
      {instances.map(({ key, color, ...body }, index) => (
        <RigidBody key={key ?? index} {...shared} {...body} onReady={(made) => latest.current?.(made, index)}>
          <Instance color={color} />
        </RigidBody>
      ))}
    </Instances>
  );
}
