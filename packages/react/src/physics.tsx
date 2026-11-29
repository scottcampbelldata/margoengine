import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import type { EngineKernel } from '@margoengine/core';
import type { EnginePlugin, Mesh as EngineMesh } from '@margoengine/core/extension';
import type {
  Physics as PhysicsWorld,
  PhysicsOptions,
  PhysicsBody,
  PhysicsCollider,
  BodyOptions,
  ColliderOptions,
  ColliderSettings,
  CollisionEvent,
  ContactForceEvent,
  ContactManifold,
  JointBreakEvent,
  JointOptions,
  PhysicsJoint,
  KernelSolverOptions,
} from '@margoengine/physics';
import type { PhysicsDebugViewOptions } from '@margoengine/physics/debug-view';
import { Mesh, MargoContext, type MeshProps } from './components.js';
import { Instances, Instance, type InstancesProps, type InstanceProps } from './instances.js';
import { splitPointerHandlers } from './events.js';
import { assignRef, report, useScene, useCommit, useResourceEffect, type Scene, type Registry } from './internal.js';
import { sceneOwner } from './scene-owner.js';
import { attachBinding, detachBinding } from './package-binding.js';
import { descendants, worldPose, setWorldPose, type Triple, type Quaternion } from './scene-transform.js';
import { rotateByQuaternion } from '@margoengine/math/quat';
import { optionalPeer } from './optional.js';
import { fault, rangeError } from '../../shared/errors.js';

/** Collider fitted to the mesh geometry: 'cuboid', 'ball' (the bounding sphere), 'hull' or 'trimesh'. */
export type AutomaticColliderMode = 'cuboid' | 'ball' | 'hull' | 'trimesh';
interface PhysicsState {
  world: PhysicsWorld | null;
  sync: Set<() => void>;
  /** The `colliders` default of `<Physics>` for every RigidBody that leaves its own out. */
  colliders: AutomaticColliderMode | false;
  /** A body was made or replaced: joint hooks that follow refs look again, the independent loop wakes. */
  bodies: Set<() => void>;
  /** The pair filters the hooks mounted, in mount order, and the call that puts the world's delegate in or takes it out. */
  filters: PairFilters;
}
/** What a contact-pair filter answers: false lets the pair pass, 'noForces' finds contacts but pushes nothing, null abstains. */
export type ContactPairAnswer = boolean | 'noForces' | null | undefined;
/** What an intersection-pair filter answers: false keeps the sensor pair quiet, null abstains. */
export type IntersectionPairAnswer = boolean | null | undefined;
interface PairFilters {
  contact: Set<{ current: (a: PhysicsBody, b: PhysicsBody) => ContactPairAnswer }>;
  intersection: Set<{ current: (a: PhysicsBody, b: PhysicsBody) => IntersectionPairAnswer }>;
  refresh: () => void;
}
const Context = /* @__PURE__ */ createContext<PhysicsState | null>(null);
/** The longest single step of `fixedTimestep="vary"`, per allowed substep, in seconds: a stalled frame cannot blow up the solve. */
const VARY_STEP = 1 / 60;

/** Props of the Physics component; every prop is optional unless noted. */
export interface PhysicsProps extends Omit<PhysicsOptions, 'fixedTimestep'> {
  children?: ReactNode;
  onReady?: (physics: PhysicsWorld) => void;
  onError?: (error: unknown) => void;
  /**
   * Seconds per physics step (default 1/60), or `'vary'`: one step per frame, as long as the frame (scaled by `timeScale`,
   * at most `maxSubsteps / 60` s), with no interpolation. A fixed step is the reproducible choice; `'vary'` follows the
   * display exactly (react-three-rapier's `timeStep="vary"`).
   */
  fixedTimestep?: number | 'vary';
  /**
   * `'follow'` (default): the world steps on the frames the Canvas draws, so in `frameloop="demand"` it waits for an
   * `invalidate()`. `'independent'`: while any body moves, the world asks the Canvas for the next frame itself, so a
   * demand Canvas keeps simulating until everything sleeps and then stops drawing.
   */
  updateLoop?: 'follow' | 'independent';
  /**
   * Draw the world's colliders, joints and contacts as lines (`@margoengine/physics/debug-view` over `@margoengine/lines`).
   * `true` uses the defaults; an object passes its options (`world`, `centerOfMass`, `width`, `onTop`, `sink`). Default false.
   */
  debug?: boolean | PhysicsDebugViewOptions;
  /** The automatic collider of every `RigidBody` that does not set `colliders` (default 'cuboid'; false for none). */
  colliders?: AutomaticColliderMode | false;
  /**
   * Solver settings applied after the world is made and again when they change (`world.setSolver`): for example
   * `allowedPenetration` (react-three-rapier's `allowedLinearError`), `contactHertz` (its `contactNaturalFrequency`) and
   * `internalStabilizationIterations` (its `numInternalPgsIterations`).
   */
  solver?: KernelSolverOptions;
  /** Continuous-collision passes a step may make (`world.maxCcdSubsteps`); 0 turns CCD off for the world. */
  maxCcdSubsteps?: number;
  /**
   * Keep the world's pair-filter delegate installed while no filter prop or hook is mounted (default false). With no filter
   * set the kernel asks none; a set filter costs one call per candidate pair each step and takes those pairs off the narrow
   * phase's batched path, which changes the floating-point result even when every answer is true. So by default the
   * delegate goes in when the first filter appears and comes out when the last one goes, without rebuilding the world;
   * `true` keeps one path for the whole run, so a filter mounting mid-shot changes only the pairs it decides.
   */
  keepPairFilter?: boolean;
}

/** Own one optional physics world, loaded on mount, stepped by the engine in always and demand modes. */
export function Physics({
  children,
  onReady,
  onError,
  gravity,
  paused = false,
  timeScale = 1,
  fixedTimestep,
  updateLoop = 'follow',
  debug = false,
  colliders = 'cuboid',
  solver,
  maxCcdSubsteps,
  keepPairFilter = false,
  ...options
}: PhysicsProps) {
  const scene = useScene(),
    { engine } = scene,
    margo = useContext(MargoContext),
    [world, setWorld] = useState<PhysicsWorld | null>(null),
    sync = useMemo(() => new Set<() => void>(), [engine]),
    bodies = useMemo(() => new Set<() => void>(), [engine]),
    filters = useMemo<PairFilters>(
      () => ({ contact: new Set(), intersection: new Set(), refresh: () => {} }),
      [engine],
    );
  const { contactFilter, intersectionFilter, contactModifier } = options,
    vary = fixedTimestep === 'vary';
  const current = {
    onReady,
    onError,
    gravity,
    paused,
    timeScale,
    contactFilter,
    intersectionFilter,
    contactModifier,
    updateLoop,
    invalidate: margo?.invalidate,
  };
  const latest = useRef(current);
  latest.current = current;
  useResourceEffect(
    (lease) => {
      let made: PhysicsWorld | undefined, plugin: EnginePlugin | undefined, frame: number | undefined;
      setWorld(null);
      // The page's frame clock, taken once: a page without one (a worker, a headless test DOM) has no independent loop.
      const view = engine.canvas?.ownerDocument?.defaultView,
        request = view?.requestAnimationFrame?.bind(view),
        cancel = view?.cancelAnimationFrame?.bind(view);
      // The independent loop: while a body moves, ask for the next frame (a demand Canvas otherwise stops drawing).
      const schedule = () => {
        const instance = made;
        if (
          frame !== undefined ||
          !request ||
          !instance ||
          instance.isDisposed ||
          latest.current.updateLoop !== 'independent'
        )
          return;
        if (instance.stepCount > 0 && instance.kernel.awakeCount === 0) return;
        frame = request(() => {
          frame = undefined;
          if (lease.active && !engine.disposed && !instance.isDisposed) latest.current.invalidate?.();
        });
      };
      bodies.add(schedule);
      void optionalPeer('@margoengine/physics', () => import('@margoengine/physics'))
        .then(async (api) => {
          await api.Physics.load();
          if (!lease.active || engine.disposed) return;
          // The hooks read the latest props at call time, so a new function each render keeps the world (KB-REACT-PHYSWORLD1).
          const hooks = latest.current;
          made = new api.Physics(null, {
            ...options,
            fixedTimestep: vary ? VARY_STEP : fixedTimestep,
            interpolate: vary ? false : options.interpolate,
            gravity: hooks.gravity,
            paused: hooks.paused,
            timeScale: hooks.timeScale,
            // The pair filters go in through the delegate below, so a filter that comes or goes never rebuilds the world.
            contactFilter: undefined,
            intersectionFilter: undefined,
            contactModifier: hooks.contactModifier && ((contact) => latest.current.contactModifier?.(contact)),
          });
          const instance = made;
          // The wrapper's update runs after the solver's step, before the engine ticks transforms.
          // The engine owns the wrapper, not the world, so unmount removes the wrapper from its scene.
          sceneOwner(scene).use(
            (plugin = {
              name: instance.name,
              setup: () => instance.setup(engine as unknown as EngineKernel),
              onPreUpdate(delta) {
                if (vary) {
                  // One step as long as the frame: the step length is the world's own field, read by step().
                  const length = Math.min(delta * instance.timeScale, VARY_STEP * instance.maxSubsteps);
                  if (!instance.paused && length > 0) {
                    instance.fixedTimestep = length;
                    instance.step();
                  }
                  if (!instance.isDisposed) instance.sync();
                } else instance.update(delta);
                for (const update of sync) update();
                schedule();
              },
              dispose: () => instance.dispose(),
            }),
          );
          setWorld(instance);
          latest.current.onReady?.(instance);
          schedule();
        })
        .catch((error) => {
          made?.dispose();
          if (lease.active && !engine.disposed) {
            try {
              latest.current.onError?.(error);
            } finally {
              engine.onError(error);
            }
          }
        });
      return () => {
        bodies.delete(schedule);
        if (frame !== undefined) cancel?.(frame);
        // The world's own dispose detaches only a plugin registered as itself, so the wrapper leaves its scene here.
        const owner = plugin && !engine.disposed ? engine.sceneOf(plugin) : undefined;
        if (owner) owner.removePlugin(plugin!.name);
        made?.dispose();
      };
    },
    [
      engine,
      scene.world,
      sync,
      bodies,
      options.name,
      fixedTimestep,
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
      // Only whether a modifier is given changes the world; the function itself is read at call time.
      !contactModifier,
    ],
  );
  useCommit(() => {
    if (!world || world.isDisposed) return;
    world.gravity = gravity ?? [0, -9.81, 0];
    world.paused = paused;
    world.timeScale = timeScale;
  }, [world, gravity?.[0], gravity?.[1], gravity?.[2], paused, timeScale]);
  useCommit(() => {
    if (!world || world.isDisposed) return;
    if (solver) world.setSolver(solver);
    if (maxCcdSubsteps !== undefined) world.maxCcdSubsteps = maxCcdSubsteps;
  }, [world, valueKey(solver), maxCcdSubsteps]);
  // The pair-filter delegate: the Physics prop first, then every mounted hook in mount order (KB-REACT-PAIRHOOKS1).
  const delegate = useMemo(() => {
    if (!world) return null;
    return (a: number, b: number): boolean | 'noForces' => {
      const first = world.colliderOf(a),
        second = world.colliderOf(b);
      if (!first || !second) return true;
      const bodyA = first.body,
        bodyB = second.body,
        { contactFilter: contact, intersectionFilter: intersection } = latest.current;
      // A sensor pair asks the intersection filters; with none, the contact filters decide it, as the world does.
      if ((first.isSensor() || second.isSensor()) && (intersection || filters.intersection.size)) {
        if (intersection && intersection(bodyA, bodyB) === false) return false;
        for (const hook of filters.intersection) if (hook.current(bodyA, bodyB) === false) return false;
        return true;
      }
      // The strictest answer wins: one false lets the pair pass, a 'noForces' keeps its contacts without pushes.
      let answer: boolean | 'noForces' = true;
      const own = contact?.(bodyA, bodyB);
      if (own === false) return false;
      if (own === 'noForces') answer = own;
      for (const hook of filters.contact) {
        const said = hook.current(bodyA, bodyB);
        if (said === false) return false;
        if (said === 'noForces') answer = said;
      }
      return answer;
    };
  }, [world, filters]);
  const filterProps = !!contactFilter || !!intersectionFilter;
  useCommit(() => {
    let installed = false;
    filters.refresh = () => {
      if (!world || world.isDisposed || !delegate) return;
      const wanted = keepPairFilter || filterProps || filters.contact.size > 0 || filters.intersection.size > 0;
      if (wanted !== installed) {
        installed = wanted;
        world.kernel.contactFilter = wanted ? delegate : null;
      }
      // The answers changed: a sleeping island is not stepped, so it would never be asked again. Wake it.
      world.wakeUpAll();
    };
    filters.refresh();
    return () => {
      filters.refresh = () => {};
      if (installed && world && !world.isDisposed) world.kernel.contactFilter = null;
    };
  }, [world, delegate, filters, keepPairFilter, filterProps]);
  // Switching to the independent loop starts it at once.
  useEffect(() => {
    if (updateLoop === 'independent') for (const wake of bodies) wake();
  }, [updateLoop, world, bodies]);
  usePhysicsDebug(scene, world, debug, onError);
  const value = useMemo(() => ({ world, sync, colliders, bodies, filters }), [world, sync, colliders, bodies, filters]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
let debugSerial = 0;
/** The `debug` prop: one PhysicsDebugView for the world, drawn as one segment line, rebuilt when its options change. */
function usePhysicsDebug(
  scene: Scene,
  world: PhysicsWorld | null,
  debug: boolean | PhysicsDebugViewOptions,
  onError: ((error: unknown) => void) | undefined,
): void {
  const latest = useRef({ debug, onError });
  latest.current = { debug, onError };
  const key = debug === false ? false : valueKey(debug === true ? {} : { ...debug, sink: !!debug.sink });
  useEffect(() => {
    const requested = latest.current.debug;
    if (!world || world.isDisposed || requested === false) return;
    const options = requested === true ? {} : requested,
      serial = ++debugSerial;
    let live = true,
      view: { dispose(): void } | undefined,
      line:
        | {
            visible: boolean;
            setPositions(p: ArrayLike<number>, c?: ArrayLike<number> | null): unknown;
            dispose(): void;
          }
        | undefined,
      host: EnginePlugin | undefined;
    void (async () => {
      const api = await optionalPeer('@margoengine/physics', () => import('@margoengine/physics/debug-view')),
        lines = options.sink ? null : await optionalPeer('@margoengine/lines', () => import('@margoengine/lines'));
      if (!live || world.isDisposed || scene.engine.disposed) return;
      if (lines) {
        const segments = new lines.Line({
          mode: 'segments',
          width: options.width ?? 1.5,
          onTop: options.onTop ?? false,
          visible: false,
        });
        const plugin = new lines.Lines({ name: `react-physics-debug-lines:${serial}` });
        plugin.add(segments);
        attachBinding(scene, plugin);
        line = segments;
        host = plugin;
      }
      const drawn = line;
      const made = new api.PhysicsDebugView(world, {
        ...options,
        name: options.name ?? `react-physics-debug:${serial}`,
        sink: options.sink ?? {
          update(lines) {
            drawn!.visible = lines.vertices.length > 0;
            if (drawn!.visible) drawn!.setPositions(lines.vertices, lines.colors);
          },
        },
      });
      view = made;
      // A late plugin: it collects after the world's step of the same frame.
      sceneOwner(scene).use(made as unknown as EnginePlugin);
    })().catch((error) => {
      if (live && !scene.engine.disposed) report(scene, error, latest.current.onError);
    });
    return () => {
      live = false;
      view?.dispose();
      if (host) detachBinding(scene, host);
      line?.dispose();
    };
  }, [scene, world, key]);
}

/** Returns the Physics world of the nearest Physics component (null until it is ready); throws a MargoError (`state`) outside one. */
export function usePhysics(): PhysicsWorld | null {
  const state = useContext(Context);
  if (!state) throw fault('state', 'usePhysics requires <Physics>; call it inside one', 'react-usage');
  return state.world;
}

/** One side of a collision as a callback sees it. */
export interface PhysicsCollisionTarget {
  body: PhysicsBody;
  collider: PhysicsCollider;
  mesh: CollisionEvent['meshA'];
}
/** What a RigidBody or collider collision callback receives: the event, plus which side is this one. */
export interface PhysicsCollisionPayload extends CollisionEvent {
  /** This body's (or this collider's) side of the pair. */
  target: PhysicsCollisionTarget;
  /** The other side. */
  other: PhysicsCollisionTarget;
  /** True when this side is the event's B side (`bodyB`, `colliderB`). */
  flipped: boolean;
  /**
   * The pair's first contact manifold, normal running from `target` to `other`, read when asked (`world.contactPair`). Only
   * on start and continue events of solid contacts; undefined on end and sensor events.
   */
  readonly manifold: ContactManifold | undefined;
}
/** What an `onContactForce` callback receives: the force event, plus which side is this one. */
export interface PhysicsContactForcePayload extends ContactForceEvent {
  target: PhysicsCollisionTarget;
  other: PhysicsCollisionTarget;
  flipped: boolean;
}
function sides(event: CollisionEvent | ContactForceEvent, flipped: boolean) {
  const a = { body: event.bodyA, collider: event.colliderA, mesh: event.meshA },
    b = { body: event.bodyB, collider: event.colliderB, mesh: event.meshB };
  return flipped ? { target: b, other: a, flipped } : { target: a, other: b, flipped };
}
function collisionPayload(world: PhysicsWorld, event: CollisionEvent, flipped: boolean): PhysicsCollisionPayload {
  const side = sides(event, flipped),
    solid = !event.sensor && (event.type === 'contactstart' || event.type === 'contactcontinue');
  let manifold: ContactManifold | undefined,
    read = false;
  return Object.assign(Object.create(null) as object, event, side, {
    get manifold() {
      if (!read) {
        read = true;
        if (solid && !world.isDisposed && side.target.collider.valid && side.other.collider.valid)
          manifold = world.contactPair(side.target.collider, side.other.collider)[0];
      }
      return manifold;
    },
  }) as PhysicsCollisionPayload;
}
function forcePayload(event: ContactForceEvent, flipped: boolean): PhysicsContactForcePayload {
  return { ...event, ...sides(event, flipped) };
}
/** The collision callbacks a RigidBody and every collider component take. */
export interface PhysicsCollisionHandlers {
  /** A collider of this body (or this collider) began touching another. */
  onContactStart?: (event: PhysicsCollisionPayload) => void;
  /** It stopped touching. */
  onContactEnd?: (event: PhysicsCollisionPayload) => void;
  /** A sensor overlap began (this side's sensor or the other's). */
  onIntersectionStart?: (event: PhysicsCollisionPayload) => void;
  /** A sensor overlap ended. */
  onIntersectionEnd?: (event: PhysicsCollisionPayload) => void;
  /**
   * The pair pressed on each other this step: the force in newtons, its direction and the strongest contact. Subscribing
   * turns the world's force gathering on; a collider's `contactForceThreshold` holds back weak pushes.
   */
  onContactForce?: (event: PhysicsContactForcePayload) => void;
}
const collisionKinds = [
  ['contactstart', 'onContactStart'],
  ['contactend', 'onContactEnd'],
  ['intersectionstart', 'onIntersectionStart'],
  ['intersectionend', 'onIntersectionEnd'],
] as const;
/**
 * Subscribes the collision callbacks of one body or collider, each only while it is given, reading the latest callback
 * at event time. `side` says whether an event's A or B side is this one.
 */
function useCollisionEvents(
  world: PhysicsWorld | null,
  handlers: PhysicsCollisionHandlers,
  side: (colliderOrBody: {
    a: PhysicsCollider;
    b: PhysicsCollider;
    bodyA: PhysicsBody;
    bodyB: PhysicsBody;
  }) => 'a' | 'b' | undefined,
): void {
  const latest = useRef({ handlers, side });
  latest.current = { handlers, side };
  const given = collisionKinds.map(([, key]) => !!handlers[key]).join(','),
    force = !!handlers.onContactForce;
  useEffect(() => {
    if (!world || world.isDisposed) return;
    const off: Array<() => void> = [];
    collisionKinds.forEach(([type, key], index) => {
      if (given.split(',')[index] !== 'true') return;
      off.push(
        world.on(type, (event) => {
          const which = latest.current.side({
            a: event.colliderA,
            b: event.colliderB,
            bodyA: event.bodyA,
            bodyB: event.bodyB,
          });
          if (which) latest.current.handlers[key]?.(collisionPayload(world, event, which === 'b'));
        }),
      );
    });
    if (force)
      off.push(
        world.on('contactforce', (event) => {
          const which = latest.current.side({
            a: event.colliderA,
            b: event.colliderB,
            bodyA: event.bodyA,
            bodyB: event.bodyB,
          });
          if (which) latest.current.handlers.onContactForce?.(forcePayload(event, which === 'b'));
        }),
      );
    return () => {
      for (const stop of off) stop();
    };
  }, [world, given, force]);
}

/** Colliders for a RigidBody: explicit options, a generation mode, or false for none. */
export type RigidBodyColliders = ColliderOptions | readonly ColliderOptions[] | AutomaticColliderMode | false;
/** The collider settings a RigidBody gives its automatic collider (and `MeshCollider` its own). */
const automaticSettings = [
  'friction',
  'restitution',
  'frictionCombine',
  'restitutionCombine',
  'density',
  'mass',
  'massless',
  'sensor',
  'collisionGroups',
  'solverGroups',
  'contactSkin',
  'events',
  'activeCollisionTypes',
  'modifyContacts',
  'activeHooks',
  'massProperties',
  'contactForceEvents',
  'contactForceThreshold',
] as const;
/** Collider settings of a RigidBody's automatic collider: friction, restitution, density, mass, sensor, groups and the rest. */
export type AutomaticColliderSettings = Pick<ColliderSettings, (typeof automaticSettings)[number]>;
/** Props of the RigidBody component; every prop is optional unless noted. */
export interface RigidBodyProps
  extends Omit<BodyOptions, 'position' | 'rotation' | 'colliders'>,
    MeshProps,
    AutomaticColliderSettings,
    PhysicsCollisionHandlers {
  /** Fit descendant geometry or loader bounds; false disables only automatic colliders. Default the `<Physics colliders>`. */
  colliders?: RigidBodyColliders;
  /** Rotation as a unit quaternion [x, y, z, w], in place of the Euler `rotation`. */
  quaternion?: Quaternion;
  /** Fit hidden meshes too (`mesh.visible === false`, or under a hidden parent). Default false. */
  includeInvisible?: boolean;
  /** The name of the body's mesh (`mesh.name`), to find it again in the engine's scene. */
  name?: string;
  /** The body fell asleep after a step (it and its island came to rest). */
  onSleep?: () => void;
  /** The body woke after a step (a push, a contact, a change). */
  onWake?: () => void;
  onReady?: (body: PhysicsBody) => void;
  onError?: (error: unknown) => void;
}
interface ColliderRequest {
  registry: Registry;
  options: () => ColliderOptions | undefined;
  onError: (error: unknown) => void;
  /** The shape was fitted in the collider mesh's own frame with its world scale in it: compose, do not scale. */
  fitted?: boolean;
  /** Told the live collider each time it is made or released. */
  changed: (collider: PhysicsCollider | null) => void;
  body?: PhysicsBody;
  mesh?: EngineMesh;
  collider?: PhysicsCollider;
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
/** XYZ Euler angles (core `Mesh.setRotation`'s qX * qY * qZ) of a unit quaternion. */
export function quaternionToEuler(q: Quaternion): Triple {
  const length = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!(length > 0) || !Number.isFinite(length))
    throw rangeError('quaternion must be four finite numbers, not all zero', 'react-arguments');
  const x = q[0] / length,
    y = q[1] / length,
    z = q[2] / length,
    w = q[3] / length;
  const m02 = 2 * (x * z + y * w),
    sy = Math.max(-1, Math.min(1, m02));
  if (Math.abs(sy) < 0.9999999)
    return [
      Math.atan2(-2 * (y * z - x * w), 1 - 2 * (x * x + y * y)),
      Math.asin(sy),
      Math.atan2(-2 * (x * y - z * w), 1 - 2 * (y * y + z * z)),
    ];
  // Gimbal lock: Y is a quarter turn, so X and Z turn about one axis; put it all on X.
  return [Math.atan2(2 * (y * z + x * w), 1 - 2 * (x * x + z * z)), Math.sign(sy) * (Math.PI / 2), 0];
}
const meshRotation = (rotation: MeshProps['rotation'], quaternion: Quaternion | undefined) =>
  quaternion ? (quaternionToEuler(quaternion) as unknown as MeshProps['rotation']) : rotation;

/** One body drives a transform group; children retain their local transforms. The ref is the body, once it exists. */
export const RigidBody = /* @__PURE__ */ forwardRef<PhysicsBody, RigidBodyProps>(function RigidBody(
  { children, position, rotation, quaternion, scale, castShadow, receiveShadow, layers, ...props },
  ref,
) {
  const [events, options] = splitPointerHandlers(props);
  const binding = useMemo<BodyState>(() => ({ requests: new Set(), refresh: () => {} }), []),
    turn = meshRotation(rotation, quaternion);
  return (
    <BodyContext.Provider value={binding}>
      <Mesh
        position={position}
        rotation={turn}
        scale={scale}
        castShadow={castShadow}
        receiveShadow={receiveShadow}
        layers={layers}
        {...events}
      >
        <BodyBinding {...options} bodyRef={ref} transform={{ position, rotation: turn, scale }} />
        {children}
      </Mesh>
    </BodyContext.Provider>
  );
});

const retainedGeometryError =
  'RigidBody: automatic trimesh collider generation requires retained CPU geometry; provide an explicit <CuboidCollider> or configure loader geometry retention';
const missingBoundsError =
  'RigidBody: automatic collider generation requires mesh bounds or retained CPU geometry; provide an explicit <CuboidCollider>';
/** True when `mesh` or a parent of it, up to `root`, is hidden. */
function hidden(root: EngineMesh, mesh: EngineMesh): boolean {
  const { engine } = root;
  for (let at: EngineMesh | undefined = mesh; at; at = engine.meshes.get(engine.store.parents[at.id])) {
    if (!at.visible) return true;
    if (at === root) return false;
  }
  return false;
}
/** Read only existing CPU arrays and cached loader bounds. Never read a GPU buffer back. */
function fitCollider(
  scene: Scene,
  root: EngineMesh,
  position: Triple,
  rotation: Quaternion,
  mode: AutomaticColliderMode,
  includeInvisible = false,
): ColliderOptions | undefined {
  root.engine.store.tick(false);
  const inverse: Quaternion = [-rotation[0], -rotation[1], -rotation[2], rotation[3]],
    min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity],
    points: number[] = [],
    indices: number[] = [];
  const meshes = new Set(descendants(root.engine, root).filter((mesh) => includeInvisible || !hidden(root, mesh)));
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
      const primitives = model.primitives.filter((primitive) => includeInvisible || !hidden(root, primitive.node));
      let missing = !primitives.length;
      for (const primitive of primitives)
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
  const centre = max.map((value, index) => (value + min[index]) / 2) as unknown as Triple;
  if (mode === 'ball') {
    let radius = 1e-6;
    for (let at = 0; at < points.length; at += 3)
      radius = Math.max(
        radius,
        Math.hypot(points[at] - centre[0], points[at + 1] - centre[1], points[at + 2] - centre[2]),
      );
    return { shape: 'sphere', radius, offset: centre };
  }
  return {
    shape: 'box',
    halfExtents: max.map((value, index) => Math.max((value - min[index]) / 2, 1e-6)) as unknown as Triple,
    offset: centre,
  };
}

type ColliderBaseProps = Omit<
  Extract<ColliderOptions, { shape: 'box' }>,
  'shape' | 'halfExtents' | 'offset' | 'rotation'
> &
  Pick<MeshProps, 'position' | 'rotation' | 'scale'> &
  PhysicsCollisionHandlers & {
    onError?: (error: unknown) => void;
    /** Rotation as a unit quaternion [x, y, z, w], in place of the Euler `rotation`. */
    quaternion?: Quaternion;
    /** The name of the collider's mesh (`mesh.name`). */
    name?: string;
  };
/** Props of the CuboidCollider component; every prop is optional unless noted. */
export interface CuboidColliderProps extends ColliderBaseProps {
  /** Half extents in local units. */ args: Triple;
}
/** Props of `RoundCuboidCollider`: a box with every edge rounded by a border outside its half extents. */
export interface RoundCuboidColliderProps extends ColliderBaseProps {
  args: readonly [halfX: number, halfY: number, halfZ: number, borderRadius: number];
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
/** Rounded cylinder along the local Y axis: `args` is `[halfHeight, radius, borderRadius]`, the border outside both. */
export interface RoundCylinderColliderProps extends ColliderBaseProps {
  args: readonly [halfHeight: number, radius: number, borderRadius: number];
}
/** Cone along the local Y axis: `args` is `[halfHeight, radius]`. */
export interface ConeColliderProps extends ColliderBaseProps {
  args: readonly [halfHeight: number, radius: number];
}
/** Rounded cone along the local Y axis: `args` is `[halfHeight, radius, borderRadius]`. */
export interface RoundConeColliderProps extends ColliderBaseProps {
  args: readonly [halfHeight: number, radius: number, borderRadius: number];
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
/** Props of `MeshCollider`: the collider settings, plus the shape its subtree is fitted with. */
export interface MeshColliderProps extends ColliderBaseProps {
  /** The fitted shape: 'cuboid', 'ball', 'hull' or 'trimesh' (default 'cuboid'; 'trimesh' needs retained CPU geometry). */
  type?: AutomaticColliderMode;
  /** Fit hidden meshes too. Default false. */
  includeInvisible?: boolean;
  /** The meshes (or models) fitted; they render as usual. */
  children?: ReactNode;
}
const handlerKeys = [
  'onContactStart',
  'onContactEnd',
  'onIntersectionStart',
  'onIntersectionEnd',
  'onContactForce',
] as const;
function splitCollider<P extends ColliderBaseProps>(props: P) {
  const { position, rotation, quaternion, scale, onError, name, ...rest } = props;
  const handlers: PhysicsCollisionHandlers = {};
  for (const key of handlerKeys) {
    if (key in rest) handlers[key] = (rest as PhysicsCollisionHandlers)[key] as never;
    delete (rest as PhysicsCollisionHandlers)[key];
  }
  return {
    transform: { position, rotation: meshRotation(rotation, quaternion), scale },
    onError,
    name,
    handlers,
    rest,
  };
}
function ShapeCollider({
  shape,
  colliderRef,
  ...props
}: ColliderBaseProps & { shape: ColliderOptions; colliderRef: Ref<PhysicsCollider> }) {
  const { transform, onError, name, handlers, rest } = splitCollider(props);
  return (
    <Mesh {...transform}>
      <ColliderBinding
        options={{ ...rest, ...shape } as ColliderOptions}
        transform={transform}
        onError={onError}
        name={name}
        handlers={handlers}
        colliderRef={colliderRef}
      />
    </Mesh>
  );
}
type ColliderComponent<P> = ReturnType<typeof forwardRef<PhysicsCollider, P>>;
function shapeCollider<P extends ColliderBaseProps & { args: readonly unknown[] }>(
  name: string,
  shape: (args: P['args']) => ColliderOptions,
): ColliderComponent<P> {
  const component = forwardRef<PhysicsCollider, P>(({ args, ...props }, ref) => (
    <ShapeCollider {...(props as ColliderBaseProps)} shape={shape(args)} colliderRef={ref} />
  ));
  component.displayName = name;
  return component as ColliderComponent<P>;
}
/** Explicit collider children work before a visual asset finishes loading. The ref is the collider once it exists. */
export const CuboidCollider = /* @__PURE__ */ shapeCollider<CuboidColliderProps>('CuboidCollider', (args) => ({
  shape: 'box',
  halfExtents: args,
}));
/** A box rounded by `borderRadius` outside its half extents; `args` is `[halfX, halfY, halfZ, borderRadius]`. */
export const RoundCuboidCollider = /* @__PURE__ */ shapeCollider<RoundCuboidColliderProps>(
  'RoundCuboidCollider',
  (args) => ({ shape: 'box', halfExtents: [args[0], args[1], args[2]], borderRadius: args[3] }),
);
/** The ball collider component. */
export const BallCollider = /* @__PURE__ */ shapeCollider<BallColliderProps>('BallCollider', (args) => ({
  shape: 'sphere',
  radius: args[0],
}));
/** Capsule collider along the local Y axis; `args` is `[halfHeight, radius]`. */
export const CapsuleCollider = /* @__PURE__ */ shapeCollider<CapsuleColliderProps>('CapsuleCollider', (args) => ({
  shape: 'capsule',
  halfHeight: args[0],
  radius: args[1],
}));
/** Cylinder collider along the local Y axis; `args` is `[halfHeight, radius]`. */
export const CylinderCollider = /* @__PURE__ */ shapeCollider<CylinderColliderProps>('CylinderCollider', (args) => ({
  shape: 'cylinder',
  halfHeight: args[0],
  radius: args[1],
}));
/** Rounded cylinder along the local Y axis; `args` is `[halfHeight, radius, borderRadius]`. */
export const RoundCylinderCollider = /* @__PURE__ */ shapeCollider<RoundCylinderColliderProps>(
  'RoundCylinderCollider',
  (args) => ({ shape: 'cylinder', halfHeight: args[0], radius: args[1], borderRadius: args[2] }),
);
/** Cone collider along the local Y axis; `args` is `[halfHeight, radius]`. */
export const ConeCollider = /* @__PURE__ */ shapeCollider<ConeColliderProps>('ConeCollider', (args) => ({
  shape: 'cone',
  halfHeight: args[0],
  radius: args[1],
}));
/** Rounded cone along the local Y axis; `args` is `[halfHeight, radius, borderRadius]`. */
export const RoundConeCollider = /* @__PURE__ */ shapeCollider<RoundConeColliderProps>('RoundConeCollider', (args) => ({
  shape: 'cone',
  halfHeight: args[0],
  radius: args[1],
  borderRadius: args[2],
}));
/** Convex hull of flat `x, y, z` points; `args` is `[points]`. */
export const ConvexHullCollider = /* @__PURE__ */ shapeCollider<ConvexHullColliderProps>(
  'ConvexHullCollider',
  (args) => ({ shape: 'convexHull', points: args[0] }),
);
/** Exact triangle-mesh collider; `args` is `[vertices, indices]`. Use it on fixed bodies. */
export const TrimeshCollider = /* @__PURE__ */ shapeCollider<TrimeshColliderProps>('TrimeshCollider', (args) => ({
  shape: 'trimesh',
  vertices: args[0],
  indices: args[1],
}));
/** Regular-grid terrain collider; `args` is `[rows, columns, heights, scale]`. */
export const HeightfieldCollider = /* @__PURE__ */ shapeCollider<HeightfieldColliderProps>(
  'HeightfieldCollider',
  (args) => ({ shape: 'heightfield', rows: args[0], columns: args[1], heights: args[2], scale: args[3] }),
);
/**
 * One collider fitted to the meshes of its own subtree, inside a RigidBody: `type` 'cuboid' (default), 'ball', 'hull' or
 * 'trimesh'. Its children render as usual; a model that loads later is fitted once it arrives. Like any explicit collider
 * it turns the body's automatic collider off. The ref is the collider once it exists.
 */
export const MeshCollider = /* @__PURE__ */ forwardRef<PhysicsCollider, MeshColliderProps>(function MeshCollider(
  { type = 'cuboid', includeInvisible = false, children, ...props },
  ref,
) {
  const { transform, onError, name, handlers, rest } = splitCollider(props);
  return (
    <Mesh {...transform}>
      <ColliderBinding
        options={rest as ColliderOptions}
        fit={{ mode: type, includeInvisible }}
        transform={transform}
        onError={onError}
        name={name}
        handlers={handlers}
        colliderRef={ref}
      />
      {children}
    </Mesh>
  );
});
function scalePoints(points: ArrayLike<number>, scale: Triple): number[] {
  const out = new Array<number>(points.length);
  for (let at = 0; at < points.length; at++) out[at] = points[at] * scale[at % 3];
  return out;
}
/** Apply a collider child's world scale to its shape, the way a visual mesh would be scaled. */
function scaleCollider(source: ColliderOptions, scale: Triple): ColliderOptions {
  const abs = scale.map(Math.abs) as unknown as Triple,
    radial = Math.max(abs[0], abs[2]),
    // A rounding border is one radius on every side: it takes the smallest scale, so it never grows past a thin axis.
    border = Math.min(...abs);
  const rounded = <T extends { borderRadius?: number }>(shape: T): T =>
    shape.borderRadius === undefined ? shape : { ...shape, borderRadius: shape.borderRadius * border };
  switch (source.shape) {
    case 'box':
      return rounded({
        ...source,
        halfExtents: source.halfExtents?.map((value, axis) => value * abs[axis]) as unknown as Triple,
      });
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
      return rounded({ ...source, halfHeight: source.halfHeight * abs[1], radius: source.radius * radial });
    case 'tetrahedron':
      return rounded({
        ...source,
        a: source.a.map((value, axis) => value * scale[axis]!) as unknown as Triple,
        b: source.b.map((value, axis) => value * scale[axis]!) as unknown as Triple,
        c: source.c.map((value, axis) => value * scale[axis]!) as unknown as Triple,
        d: source.d.map((value, axis) => value * scale[axis]!) as unknown as Triple,
      });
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
  const had = request.collider;
  if (request.collider && request.body?.valid) request.body.removeCollider(request.collider);
  request.collider = undefined;
  request.body = undefined;
  request.mesh = undefined;
  if (had) request.changed(null);
}
function ColliderBinding({
  options,
  fit,
  transform,
  onError,
  name,
  handlers,
  colliderRef,
}: {
  options: ColliderOptions;
  fit?: { mode: AutomaticColliderMode; includeInvisible: boolean };
  transform: Pick<MeshProps, 'position' | 'rotation' | 'scale'>;
  onError?: (error: unknown) => void;
  name?: string;
  handlers: PhysicsCollisionHandlers;
  colliderRef: Ref<PhysicsCollider>;
}) {
  const binding = useContext(BodyContext);
  if (!binding) throw fault('state', 'Collider components require <RigidBody>; render them inside one', 'react-usage');
  const state = useContext(Context),
    scene = useScene(),
    { engine, registry } = scene,
    live = useRef<ColliderRequest | undefined>(undefined),
    latest = useRef({ options, onError, colliderRef });
  latest.current = { options, onError, colliderRef };
  useCommit(() => {
    if (!registry) return;
    const request: ColliderRequest = (live.current = {
      registry,
      fitted: !!fit,
      options: fit
        ? () => {
            const mesh = registry.current;
            if (!mesh) return;
            const pose = worldPose(mesh),
              shape = fitCollider(scene, mesh, pose.position, pose.rotation, fit.mode, fit.includeInvisible);
            return shape && ({ ...latest.current.options, ...shape } as ColliderOptions);
          }
        : () => latest.current.options,
      changed: (collider) => assignRef(latest.current.colliderRef, collider),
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
    fit?.mode,
    fit?.includeInvisible,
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
  // The collider's Mesh registers after this child commits: name it when it attaches, and now if it already has.
  useCommit(() => {
    if (name === undefined || !registry) return;
    const label = (mesh: EngineMesh) => void (mesh.name = name);
    if (registry.current) label(registry.current);
    registry.attachments.add(label);
    return () => void registry.attachments.delete(label);
  }, [registry, name]);
  useCommit(() => {
    assignRef(colliderRef, live.current?.collider ?? null);
    return () => assignRef(colliderRef, null);
  }, [colliderRef]);
  useCollisionEvents(state?.world ?? null, handlers, ({ a, b }) => {
    const own = live.current?.collider;
    return !own ? undefined : a === own ? 'a' : b === own ? 'b' : undefined;
  });
  return null;
}

function BodyBinding({
  onReady,
  onError,
  onContactStart,
  onContactEnd,
  onIntersectionStart,
  onIntersectionEnd,
  onContactForce,
  onSleep,
  onWake,
  includeInvisible = false,
  name,
  bodyRef,
  transform,
  ...props
}: Omit<RigidBodyProps, keyof MeshProps | 'quaternion'> & {
  transform: Pick<MeshProps, 'position' | 'rotation' | 'scale'>;
  bodyRef: Ref<PhysicsBody>;
}) {
  const state = useContext(Context);
  if (!state) throw fault('state', 'RigidBody requires <Physics>; render it inside one', 'react-usage');
  const settings: AutomaticColliderSettings = {},
    options = { ...props } as Omit<BodyOptions, 'position' | 'rotation' | 'colliders'> & {
      colliders?: RigidBodyColliders;
    };
  for (const key of automaticSettings)
    if (key in options) {
      (settings as Record<string, unknown>)[key] = (options as Record<string, unknown>)[key];
      delete (options as Record<string, unknown>)[key];
    }
  const colliders = options.colliders === undefined ? state.colliders : options.colliders;
  const binding = useContext(BodyContext)!,
    scene = useScene(),
    { engine, registry } = scene,
    { userData } = options,
    made = useRef<PhysicsBody | undefined>(undefined),
    root = useRef<EngineMesh | undefined>(undefined),
    latest = useRef({ onReady, onError, userData, settings, name, bodyRef });
  latest.current = { onReady, onError, userData, settings, name, bodyRef };
  useResourceEffect(
    (lease) => {
      const world = state.world;
      if (!world || world.isDisposed || !registry) return;
      let body: PhysicsBody | undefined,
        mesh: EngineMesh | undefined,
        automatic: PhysicsCollider | undefined,
        autoFailed = false;
      const mode = typeof colliders === 'string' ? colliders : undefined;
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
        if (!lease.active || engine.disposed || !body?.valid || !mesh || engine.meshes.get(mesh.id) !== mesh) return;
        const pose = worldPose(mesh),
          inverse: Quaternion = [-pose.rotation[0], -pose.rotation[1], -pose.rotation[2], pose.rotation[3]];
        if (binding.requests.size && automatic) {
          body.removeCollider(automatic);
          automatic = undefined;
        }
        for (const request of binding.requests) {
          const child = request.registry.current;
          if (request.body !== body || request.mesh !== child) releaseCollider(request);
          if (!child || engine.meshes.get(child.id) !== child || request.collider || request.failed) continue;
          try {
            const source = request.options();
            if (!source) continue;
            const at = worldPose(child),
              offset = rotateByQuaternion(
                [
                  at.position[0] - pose.position[0],
                  at.position[1] - pose.position[1],
                  at.position[2] - pose.position[2],
                ],
                inverse,
              );
            const [px, py, pz, pw] = pose.rotation,
              [qx, qy, qz, qw] = at.rotation;
            const rotation: Quaternion = [
              pw * qx - px * qw - py * qz + pz * qy,
              pw * qy + px * qz - py * qw - pz * qx,
              pw * qz - px * qy + py * qx - pz * qw,
              pw * qw + px * qx + py * qy + pz * qz,
            ];
            let collider: ColliderOptions;
            if (request.fitted) {
              // Fitted in the child's frame with its world scale already in the points: carry its own centre across.
              const centre = rotateByQuaternion(
                ((source as { offset?: Triple }).offset ?? [0, 0, 0]) as [number, number, number],
                rotation,
              );
              collider = {
                ...source,
                offset: [offset[0] + centre[0], offset[1] + centre[1], offset[2] + centre[2]],
                rotation,
              } as ColliderOptions;
            } else collider = { ...scaleCollider(source, at.scale), offset, rotation } as ColliderOptions;
            request.collider = body.addCollider(collider);
            request.body = body;
            request.mesh = child;
            request.changed(request.collider);
          } catch (error) {
            request.failed = true;
            request.onError(error);
          }
        }
        if (mode && !binding.requests.size && !automatic && !autoFailed)
          try {
            const collider = fitCollider(scene, mesh, pose.position, pose.rotation, mode, includeInvisible);
            if (collider) automatic = body.addCollider({ ...latest.current.settings, ...collider } as ColliderOptions);
          } catch (error) {
            autoFailed = true;
            fail(error);
          }
      };
      binding.refresh = refresh;
      const attach = (next: EngineMesh) => {
        if (engine.disposed || lease.closed || mesh === next) return;
        // Suspense reveal can recreate the Mesh while this resource lease retains its body.
        mesh = root.current = next;
        if (latest.current.name !== undefined) next.name = latest.current.name;
        if (body) {
          queueMicrotask(() => {
            if (
              lease.active &&
              mesh === next &&
              body?.valid &&
              !engine.disposed &&
              engine.meshes.get(next.id) === next
            ) {
              setWorldPose(next, body.position, body.rotation);
              refresh();
            }
          });
          return;
        }
        if (!lease.active) return;
        try {
          const pose = worldPose(next),
            native = colliders === false || typeof colliders === 'string' ? [] : colliders;
          body = world.addBody(null, {
            ...options,
            userData: latest.current.userData,
            position: pose.position,
            rotation: pose.rotation,
            colliders: native,
          });
          made.current = body;
          assignRef(latest.current.bodyRef, body);
          refresh();
          for (const changed of state.bodies) changed();
          latest.current.onReady?.(body);
        } catch (error) {
          body?.remove();
          body = undefined;
          made.current = undefined;
          fail(error);
        }
      };
      const update = () => {
        if (!body?.valid || !mesh || engine.meshes.get(mesh.id) !== mesh) return;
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
        setWorldPose(mesh, position, rotation);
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
        if (made.current === body) {
          made.current = undefined;
          if (body) assignRef(latest.current.bodyRef, null);
        }
        if (!world.isDisposed) body?.remove();
      };
    },
    [
      engine,
      registry,
      state.world,
      state.sync,
      state.bodies,
      options.type,
      // Array and object options key by value, so an equal inline literal keeps the body (KB-REACT-PHYSPROPS1).
      valueKey(colliders),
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
      // The automatic collider's settings remake it with the body, as a new shape would.
      valueKey(settings),
      includeInvisible,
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
  useCommit(() => {
    const mesh = root.current;
    if (name !== undefined && mesh && engine.meshes.get(mesh.id) === mesh) mesh.name = name;
  }, [name]);
  useCommit(() => {
    assignRef(bodyRef, made.current ?? null);
    return () => assignRef(bodyRef, null);
  }, [bodyRef]);
  // Handlers are read at event time, so changing a callback never recreates the body.
  useCollisionEvents(
    state.world,
    { onContactStart, onContactEnd, onIntersectionStart, onIntersectionEnd, onContactForce },
    ({ bodyA, bodyB }) => {
      const own = made.current;
      return !own ? undefined : bodyA === own ? 'a' : bodyB === own ? 'b' : undefined;
    },
  );
  useSleepEvents(state.world, made, onSleep, onWake);
  return null;
}
/** onSleep and onWake: after each step the world takes, the body's sleep flag is compared with the last step's. */
function useSleepEvents(
  world: PhysicsWorld | null,
  made: RefObject<PhysicsBody | undefined>,
  onSleep: (() => void) | undefined,
  onWake: (() => void) | undefined,
): void {
  const latest = useRef({ onSleep, onWake });
  latest.current = { onSleep, onWake };
  const given = !!(onSleep || onWake);
  useEffect(() => {
    if (!world || world.isDisposed || !given) return;
    let body: PhysicsBody | undefined,
      asleep = false;
    return world.on('afterstep', () => {
      const now = made.current;
      if (!now?.valid) return;
      const sleeping = now.sleeping;
      // A new body (rebuilt from props) starts its own record without an event.
      if (now !== body) {
        body = now;
        asleep = sleeping;
        return;
      }
      if (sleeping === asleep) return;
      asleep = sleeping;
      (sleeping ? latest.current.onSleep : latest.current.onWake)?.();
    });
  }, [world, given, made]);
}

/** A body for a joint hook: the body itself (from `onReady` kept in state) or a ref given to `<RigidBody ref>`. */
export type JointBody = PhysicsBody | null | undefined | RefObject<PhysicsBody | null>;
/** Callbacks of the joint hooks. */
export interface JointEvents {
  /** The joint broke under its `breakForce` or `breakTorque` after a step. */
  onBreak?: (event: JointBreakEvent) => void;
}
const isBodyRef = (value: JointBody): value is RefObject<PhysicsBody | null> =>
  !!value && typeof value === 'object' && 'current' in value && !('valid' in value);
/**
 * Connect two bodies with any joint of the world (`fixed`, `spherical`, `revolute`, `prismatic`, `rope`, `spring`,
 * `pinSlot`, `generic` and the rest). Pass the bodies from `RigidBody` `onReady` (kept in state) or the refs given to
 * `<RigidBody ref>`; returns the joint once both exist, otherwise null. The joint is removed on unmount and rebuilt when
 * the bodies or options change. `events.onBreak` hears it break.
 */
export function useJoint(
  bodyA: JointBody,
  bodyB: JointBody,
  options: JointOptions,
  events: JointEvents = {},
): PhysicsJoint | null {
  const state = useContext(Context);
  if (!state) throw fault('state', 'useJoint requires <Physics>; call it inside one', 'react-usage');
  const world = state.world,
    [joint, setJoint] = useState<PhysicsJoint | null>(null),
    [resolved, setResolved] = useState<readonly [PhysicsBody | null, PhysicsBody | null]>([null, null]),
    latest = useRef({ options, events, bodyA, bodyB }),
    key = valueKey(options);
  latest.current = { options, events, bodyA, bodyB };
  const refs = isBodyRef(bodyA) || isBodyRef(bodyB);
  // Refs are read after the bodies' commit, and again whenever a body of this world is made or replaced.
  useEffect(() => {
    if (!refs) return;
    const look = () => {
      const { bodyA: a, bodyB: b } = latest.current,
        first = (isBodyRef(a) ? a.current : a) ?? null,
        second = (isBodyRef(b) ? b.current : b) ?? null;
      setResolved((old) => (old[0] === first && old[1] === second ? old : [first, second]));
    };
    look();
    state.bodies.add(look);
    return () => void state.bodies.delete(look);
  });
  const a = isBodyRef(bodyA) ? resolved[0] : bodyA,
    b = isBodyRef(bodyB) ? resolved[1] : bodyB;
  useEffect(() => {
    if (!world || world.isDisposed || !a?.valid || !b?.valid) return;
    // The options themselves, not a JSON copy: Infinity, typed arrays and userData pass unchanged (KB-REACT-JOINTJSON1).
    const created = world.addJoint(a, b, latest.current.options);
    setJoint(created);
    const off = world.on('jointbreak', (event) => {
      if (event.joint === created) latest.current.events.onBreak?.(event);
    });
    return () => {
      off();
      setJoint(null);
      if (created.valid && !world.isDisposed) created.remove();
    };
  }, [world, a, b, key]);
  useEffect(() => {
    if (joint?.valid) joint.userData = options.userData;
  }, [joint, options.userData]);
  return joint;
}
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** The options of the joints whose `type` can be `T`, without `type` (a hinge and a slider share one member). */
type JointOf<T extends JointOptions['type']> = JointOptions extends infer J
  ? J extends { type: infer K }
    ? T extends K
      ? DistributiveOmit<J, 'type'>
      : never
    : never
  : never;
/** A fixed joint: the bodies hold their relative pose. */
export const useFixedJoint = (a: JointBody, b: JointBody, options: JointOf<'fixed'> = {}, events?: JointEvents) =>
  useJoint(a, b, { ...options, type: 'fixed' } as JointOptions, events);
/** A ball joint: the anchors meet and every turn is free (bounded by `limits`, driven by `motors`). */
export const useSphericalJoint = (
  a: JointBody,
  b: JointBody,
  options: JointOf<'spherical'> = {},
  events?: JointEvents,
) => useJoint(a, b, { ...options, type: 'spherical' } as JointOptions, events);
/** A hinge about `axis` (or the frames' X), with optional `limits` and `motor`. */
export const useRevoluteJoint = (a: JointBody, b: JointBody, options: JointOf<'revolute'>, events?: JointEvents) =>
  useJoint(a, b, { ...options, type: 'revolute' } as JointOptions, events);
/** A slider along `axis` (or the frames' X), with optional `limits` and `motor`. */
export const usePrismaticJoint = (a: JointBody, b: JointBody, options: JointOf<'prismatic'>, events?: JointEvents) =>
  useJoint(a, b, { ...options, type: 'prismatic' } as JointOptions, events);
/** A rope: the anchors stay at most `length` apart. */
export const useRopeJoint = (a: JointBody, b: JointBody, options: JointOf<'rope'>, events?: JointEvents) =>
  useJoint(a, b, { ...options, type: 'rope' } as JointOptions, events);
/** A damped spring pulling the anchors toward `restLength` apart. */
export const useSpringJoint = (a: JointBody, b: JointBody, options: JointOf<'spring'>, events?: JointEvents) =>
  useJoint(a, b, { ...options, type: 'spring' } as JointOptions, events);
function usePairFilter(
  kind: 'contact' | 'intersection',
  filter: (a: PhysicsBody, b: PhysicsBody) => ContactPairAnswer,
): void {
  const state = useContext(Context);
  if (!state) throw fault('state', 'Pair filter hooks require <Physics>; call them inside one', 'react-usage');
  const entry = useMemo(() => ({ current: filter }), []);
  entry.current = filter;
  const { filters } = state;
  useEffect(() => {
    const list = filters[kind] as Set<typeof entry>;
    list.add(entry);
    filters.refresh();
    return () => {
      list.delete(entry);
      filters.refresh();
    };
  }, [filters, kind, entry]);
}
/**
 * Decide, while this component is mounted, which candidate pairs of bodies touch: false lets a pair pass through,
 * 'noForces' keeps its contacts and events without pushes, and true or null leaves it to the others. It runs inside the
 * step, after the `<Physics contactFilter>` prop and the hooks mounted before it, and the strictest answer wins. Mounting
 * and unmounting never rebuild the world. Keep it fast and pure: it is called for every candidate pair each step.
 */
export function useFilterContactPair(filter: (a: PhysicsBody, b: PhysicsBody) => ContactPairAnswer): void {
  usePairFilter('contact', filter);
}
/**
 * Decide, while this component is mounted, which sensor pairs report intersections: false keeps a pair quiet, true or
 * null leaves it to the others. While no intersection filter is mounted, sensor pairs go to the contact filters.
 */
export function useFilterIntersectionPair(filter: (a: PhysicsBody, b: PhysicsBody) => IntersectionPairAnswer): void {
  usePairFilter('intersection', filter);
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
  PhysicsCollider,
  BodyOptions,
  PhysicsOptions,
  ColliderOptions,
  CollisionEvent,
  ContactForceEvent,
  ContactManifold,
  JointBreakEvent,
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
  extends Omit<RigidBodyProps, 'children' | 'onReady' | 'position' | 'rotation' | 'quaternion' | 'scale'>,
    Pick<InstancesProps, 'limit' | 'geometry' | 'material'> {
  /** One entry per body. A new entry adds a body, a removed one removes it; changing an entry's pose rebuilds that body. */
  instances: readonly RigidBodyInstance[];
  /** The shared geometry and material of the instanced mesh (`<BoxGeometry>`, `<PbrMaterial>`), or use `geometry`. */
  children?: ReactNode;
  /**
   * Collider components given to every body in place of the fitted one (`<BallCollider args={[0.5]} />`), in each body's
   * frame and scaled with it.
   */
  colliderNodes?: ReactNode;
  /** Called once per body when it exists, with its index in `instances`. */
  onReady?: (body: PhysicsBody, index: number) => void;
}
/**
 * Many rigid bodies drawn as one instanced mesh: every entry of `instances` is a `RigidBody` (shared props, overridden per
 * entry) whose body drives one instance of `<Instances>`, so a thousand falling crates are one draw call. Colliders fit
 * the shared geometry per body as `RigidBody`'s do (default 'cuboid'), or come from `colliderNodes`. Needs `<Physics>`;
 * each body is removed with its entry or on unmount. The ref is the array of bodies by index (a slot is null until its
 * body exists).
 */
export const RigidBodyInstances = /* @__PURE__ */ forwardRef<(PhysicsBody | null)[], RigidBodyInstancesProps>(
  function RigidBodyInstances(
    { instances, children, colliderNodes, limit, geometry, material, onReady, ...shared },
    ref,
  ) {
    const latest = useRef(onReady),
      list = useRef<(PhysicsBody | null)[]>([]);
    latest.current = onReady;
    list.current.length = instances.length;
    for (let at = 0; at < instances.length; at++) list.current[at] ??= null;
    useCommit(() => {
      assignRef(ref, list.current);
      return () => assignRef(ref, null);
    }, [ref]);
    return (
      <Instances limit={limit ?? Math.max(instances.length, 1)} geometry={geometry} material={material}>
        {children}
        {instances.map(({ key, color, ...body }, index) => (
          <RigidBody
            key={key ?? index}
            {...shared}
            {...body}
            ref={(made) => {
              if (index < list.current.length) list.current[index] = made;
            }}
            onReady={(made) => latest.current?.(made, index)}
          >
            <Instance color={color} />
            {colliderNodes}
          </RigidBody>
        ))}
      </Instances>
    );
  },
);
