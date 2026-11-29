// The flock's model, options and CPU twin (`@margoengine/vfx/flocking`). The WebGPU solver in flocking-shaders.ts runs
// the same steps in the same order in f32; this file is the reference for the tests and the WebGL2 layer's route.
// Sources: docs/clean-room.md, "GPU flocking".
import { parseColor, type ColorInput } from '@margoengine/math/color';
import { MargoError } from '@margoengine/math/errors';
import type { FlowField, FlowSample } from '@margoengine/math/fields';
import { createRandom } from '@margoengine/math/mathutils';
import type { VFXLightSource } from './base.js';

/** Maximum boid count accepted by `GPUFlock`. */
export const MAX_FLOCK_BOIDS = 262_144;
/** Maximum live attractors supported per flock. */
export const MAX_FLOCK_ATTRACTORS = 16;
/** Maximum live predators supported per flock. */
export const MAX_FLOCK_PREDATORS = 16;
/** Maximum live sphere obstacles supported per flock. */
export const MAX_FLOCK_OBSTACLES = 32;
/** Maximum distance-field obstacles (meshes, terrain) supported per flock. */
export const MAX_FLOCK_FIELDS = 4;
/** Maximum points of a flock's path. */
export const MAX_FLOCK_PATH_POINTS = 16;
/** Most samples all of a flock's distance fields hold together (4 MiB of f32). */
export const MAX_FLOCK_FIELD_SAMPLES = 1_048_576;
/** Maximum triangles accepted for a custom boid mesh. */
export const MAX_FLOCK_MESH_TRIANGLES = 16_384;
/** Longest single integration step in seconds; a longer `dt` is split into equal steps no longer than this. */
export const FLOCK_MAX_SUBSTEP = 0.05;
/** Longest `dt` one `step` call or `stepFlockCPU` call takes, in seconds. */
export const FLOCK_MAX_STEP = 1;
/** Floats per boid in a state or snapshot: x, y, z, animation phase, vx, vy, vz, bank angle. */
export const FLOCK_BOID_FLOATS = 8;

/** 3D vector tuple. */
export type FlockVec3 = readonly [number, number, number];

/** Built-in visual and locomotion preset for a flock. */
export type FlockPreset = 'bird' | 'fish';

/** Axis-aligned box or sphere domain that contains the flock. */
export type FlockBounds =
  | {
      shape: 'box';
      /** Center of the box in world units. Default `[0, 0, 0]`. */
      center?: FlockVec3;
      /** Positive half-extents `[hx, hy, hz]` in world units. */
      halfSize: FlockVec3;
    }
  | {
      shape: 'sphere';
      /** Center of the sphere in world units. Default `[0, 0, 0]`. */
      center?: FlockVec3;
      /** Positive sphere radius in world units. */
      radius: number;
    };

/** Point attractor that draws nearby boids toward a target position. */
export interface FlockAttractor {
  /** World-space position of the attractor. */
  position: FlockVec3;
  /** Steering pull weight, `>= 0`. Default `2.5`. */
  strength?: number;
  /** Influence radius in world units, `>= 0` (`0` means infinite range). Default `0`. */
  radius?: number;
}

/**
 * A path the flock follows (Reynolds 1999, path following): each boid predicts where it will be `predictSeconds`
 * ahead; when that point lies outside the tube of `radius` around the polyline, it seeks the point `lookahead`
 * further along the path from the nearest one. Inside the tube the flock rules steer alone. Stateless, so the same
 * seed replays the same flight. Read each frame.
 */
export interface FlockPath {
  /** 2 to 16 world-space points, in the order the flock flies them; the path is not zero length. */
  points: readonly FlockVec3[];
  /** Closes the path from the last point back to the first. Default `false`: the flock gathers at the last point. */
  loop?: boolean;
  /** Tube radius in world units, `>= 0`. Default the flock's `neighborRadius`. */
  radius?: number;
  /**
   * Distance along the path, ahead of the nearest point, that a boid outside the tube seeks, `> 0`. Default 2 x
   * `neighborRadius`.
   */
  lookahead?: number;
  /** How far ahead a boid predicts its position, seconds, `>= 0`. Default `0.5`. */
  predictSeconds?: number;
  /** Steering weight of the seek, as an attractor's, `>= 0`. Default `2.5`. */
  strength?: number;
}

/** A resolved {@link FlockPath}: points as `(x, y, z, arc length to the point)`, four floats a point. */
export interface ResolvedFlockPath {
  /** Points, `(x, y, z, s)` each, `s` the arc length from the first point. */
  points: Float64Array;
  /** Number of points, 2 to 16. */
  count: number;
  /** Closed path. */
  loop: boolean;
  /** Tube radius. */
  radius: number;
  /** Seek distance ahead along the path. */
  lookahead: number;
  /** Prediction time, seconds. */
  predictSeconds: number;
  /** Seek weight. */
  strength: number;
  /** Arc length of the whole path (with the closing segment when it loops), `> 0`. */
  length: number;
}

/**
 * A body a flock reads live, such as a `Physics` body (`@margoengine/physics`): its `position` (and, for a predator,
 * `linearVelocity`) is read every time the flock resolves its options, each frame and each `step`.
 */
export interface FlockBody {
  /** World-space position, metres (read as its first three numbers). */
  readonly position: ArrayLike<number>;
  /** World-space velocity, metres per second (read as its first three numbers). */
  readonly linearVelocity?: ArrayLike<number>;
  /** World-space rotation quaternion `[x, y, z, w]`, read by field obstacles. */
  readonly rotation?: ArrayLike<number>;
}

/** Floats of a sampled flow lattice: origin (vec4), spacing and an on flag (vec4), then 64 velocities (vec4). */
export const FLOCK_FLOW_FLOATS = 8 + 64 * 4;

/** Moving or static predator (or the pointer) that boids flee from within its radius. */
export interface FlockPredator {
  /** World-space position of the predator. */
  position: FlockVec3;
  /**
   * Detection and flee radius in world units, `> 0`. Default the preset's (`FLOCK_PRESET_DEFAULTS`): 6 m bird,
   * 0.43 m fish.
   */
  radius?: number;
  /** Flee acceleration weight, `>= 0`; `0` turns the predator off. Default `12`. */
  strength?: number;
  /** World-space velocity, for the `'high'` tier's prediction of its course. Default `[0, 0, 0]`. */
  velocity?: FlockVec3;
  /** A live body whose position and velocity replace `position` and `velocity` each frame (a hunting hawk). */
  body?: FlockBody;
}

/**
 * Model tier of a flock: `'fast'` steers by Reynolds' (1987) weighted rules, the rival GPU birds' model. `'high'`
 * flies birds by StarDisplay (Hildenbrandt, Carere & Hemelrijk 2010) with the social forces of its 2015 revision
 * (Hemelrijk & Hildenbrandt, PLoS ONE e0126913): separation from the single nearest neighbour out to
 * `separationRadius`, cohesion scaled by how far a bird sits at the rim, heading alignment, cruise-speed control over
 * 10 s, a small seeded random force and fixed-wing flight with lift,
 * drag, gravity and banked turns, with the predicted predator escape. For fish `'high'` steers by the zones of Couzin
 * et al. (2002) with priority repulsion, that escape and a cruise-speed response, the rule of the physics
 * `SchoolSolver` (`@margoengine/physics/schooling`) in f32.
 */
export type FlockFidelity = 'fast' | 'high';

/** Sphere obstacle that boids steer around and bounce off. */
export interface FlockObstacle {
  /** World-space center of the sphere obstacle. */
  position: FlockVec3;
  /** Positive sphere radius in world units. */
  radius: number;
  /** Avoidance steering weight, `>= 0`. Default `8`. */
  strength?: number;
  /** A live body whose position replaces `position` each frame (a boat, a diver, a falling rock). */
  body?: FlockBody;
}

/**
 * A signed distance field sampled on a grid, negative inside: `MeshSDF` from `bakeSDF` of `@margoengine/bvh/sdf` (a
 * mesh, rock, hull or terrain baked once), or any field of the same shape. Samples sit on the cell corners from `min`
 * to `max` inclusive, x fastest, then y, then z, and are read back trilinearly in the field's own space.
 */
export interface FlockDistanceField {
  /** `size[0] * size[1] * size[2]` finite samples, world units. */
  readonly data: ArrayLike<number>;
  /** Samples per axis, each 2 to 512. */
  readonly size: readonly [number, number, number];
  /** The grid's first corner, in the field's space. */
  readonly min: FlockVec3;
  /** The grid's last corner, above `min` on every axis. */
  readonly max: FlockVec3;
}

/**
 * An obstacle of any shape, given by its distance field: boids steer off its surface within `margin` and are put back
 * on it if they reach it. Placed by `position` and `rotation`, or by a live `body` (a ship's hull). The samples are
 * uploaded when the flock first sees the field object; pass a new object to change them.
 */
export interface FlockFieldObstacle {
  /** The shape. */
  field: FlockDistanceField;
  /** World position of the field's origin. Default `[0, 0, 0]`. */
  position?: FlockVec3;
  /** World rotation of the field, a quaternion `[x, y, z, w]` (normalized here). Default `[0, 0, 0, 1]`. */
  rotation?: readonly [number, number, number, number];
  /** Distance from the surface at which the boids start to steer off it, `> 0`. Default as the sphere obstacles'. */
  margin?: number;
  /** Avoidance steering weight, `>= 0`. Default `8`. */
  strength?: number;
  /** A live body whose `position` (and `rotation`, when it has one) replace the placement each frame. */
  body?: FlockBody;
}

/** A field obstacle as the solver reads it: placement resolved, rotation normalized. */
export interface ResolvedFlockField {
  data: ArrayLike<number>;
  size: readonly [number, number, number];
  min: FlockVec3;
  spacing: [number, number, number];
  position: [number, number, number];
  rotation: [number, number, number, number];
  /** 0 means the sphere obstacles' margin. */
  margin: number;
  strength: number;
}

/** The scene's lights a flock is shaded by (`GPUFlockOptions.lit`); both are read each time the flock draws. */
export interface FlockLit {
  /** Point and spot lights: `Clustered` from `@margoengine/clustered`. */
  lights?: VFXLightSource;
  /** Sun shadows on the boids: `Shadows` from `@margoengine/shadows`. */
  shadows?: VFXLightSource;
}

/** Custom triangle mesh for instanced boid rendering (`+Z` forward, `+Y` up, `+X` right). */
export interface FlockGeometry {
  /** Flat xyz vertex positions. */
  positions: ArrayLike<number>;
  /** Optional flat xyz vertex normals (face normals when omitted). */
  normals?: ArrayLike<number>;
  /** Optional triangle index list. */
  indices?: ArrayLike<number>;
  /** Optional per-vertex animation weight in `0..1` driving wing-flap or tail-swim displacement. */
  weights?: ArrayLike<number>;
}

/**
 * An interleaved mesh, six floats a vertex (x, y, z, nx, ny, nz) and triangle indices: the layout of a core
 * `Geometry`, so `model.meshes[i].geometry` of a loaded glTF passes as it is.
 */
export interface FlockInterleavedGeometry {
  /** Six floats a vertex: position then normal. */
  readonly vertices: ArrayLike<number>;
  /** Triangle indices into the vertices. */
  readonly indices: ArrayLike<number>;
}

/** Built-in debug overlay settings for a `GPUFlock`. */
export interface FlockDebugOptions {
  /** Enable or disable the debug overlay. Default `false`. */
  enabled?: boolean;
  /** Draw a velocity line on every boid, coloured from slow (blue) to fast (red). Default `true`. */
  velocities?: boolean;
  /** Draw the flock's bounds and the inspected boid's grid cell and its 3 x 3 x 3 neighbourhood. Default `true`. */
  grid?: boolean;
  /** Draw the inspected boid's separation sphere and its neighbour radius as a vision cone. Default `true`. */
  perception?: boolean;
  /** Draw the inspected boid's velocity and its separation, alignment, cohesion and predator steering. Default `true`. */
  vectors?: boolean;
  /** Zero-based index of the inspected boid. Default `0`. */
  selectedIndex?: number;
}

/** Configuration options for `GPUFlock`. Every option except `count` can change between frames. */
export interface GPUFlockOptions {
  /** Number of boids in the flock, integer `1..262,144`. Fixed at attach. Default `4096`. */
  count?: number;
  /** PRNG seed for the starting positions, velocities and phases, a 32-bit integer. Default `1337`. */
  seed?: number;
  /** Visual and animation preset: `'bird'` (wing flap + banking) or `'fish'` (sinusoidal tail swim). Default `'bird'`. */
  preset?: FlockPreset;
  /** Optional custom mesh overriding the built-in bird or fish mesh (a glTF mesh's `geometry` passes). Default `null`. */
  geometry?: FlockGeometry | FlockInterleavedGeometry | null;
  /**
   * Containment domain (`box` or `sphere`). Default a box centered at origin, the preset's `halfSize`:
   * `[18, 10, 18]` m bird, `[1.29, 0.71, 1.29]` m fish.
   */
  bounds?: FlockBounds;
  /** Soft steering margin inside the domain boundary in world units, `>= 0`. Default `3` m bird, `0.21` m fish. */
  boundsMargin?: number;
  /** Inward turn-back strength near the domain boundary, `>= 0`. Default `6`. */
  boundsStrength?: number;
  /** Separation rule weight (Reynolds 1987, collision avoidance), `>= 0`. Default `1.8`. */
  separation?: number;
  /** Alignment rule weight (Reynolds 1987, velocity matching), `>= 0`. Default `1.1`. */
  alignment?: number;
  /**
   * Cohesion rule weight (Reynolds 1987, flock centering), `>= 0`. Default `1`. The `'fast'` tier scales it by the
   * boid's centrality, the length of the mean unit vector to its neighbours inside `neighborRadius` (0 inside the
   * flock, 1 at its rim), as StarDisplay does (Hildenbrandt et al. 2010).
   */
  cohesion?: number;
  /**
   * Perception radius for alignment and cohesion in world units, `> 0`. Default `2.9` m bird (holds the 7
   * nearest starlings), `0.2` m fish (the tetra's attraction range).
   */
  neighborRadius?: number;
  /**
   * Repulsion radius for separation in world units, `> 0`. Default `1.05` m bird (measured spacing), `0.03` m fish.
   * The bird `'high'` tier reads it as StarDisplay's separation radius r_sep, calibrated, as its authors calibrate it,
   * to the measured nearest-neighbour distance: 1.05 m gives about 0.76 m, Ballerini et al.'s flock 28-10 (0.73 m).
   */
  separationRadius?: number;
  /** Full forward vision cone angle in radians `[0.05, 2*PI]`; neighbours behind it are not seen. Default `1.5 * PI`. */
  visionAngle?: number;
  /**
   * Topological neighbours a boid steers by, integer `1..128`: the nearest it sees inside `neighborRadius`, ranked by
   * distance and then index, so the choice does not depend on the grid or the boid order. Default `7`, the six to
   * seven neighbours starlings interact with (Ballerini et al. 2008).
   */
  maxNeighbors?: number;
  /**
   * Model tier, `'fast'` or `'high'` (see {@link FlockFidelity}). Both steer by the same topological neighbours and
   * share the speed limits, attractors, obstacles and bounds; `'high'` ignores the three rule weights and steers to
   * `cruiseSpeed`, and for birds its wings, not `maxForce` and `maxTurnAccel`, limit the turns and its neighbour radius
   * defaults to four separation radii. Default `'fast'`, the look of the rival GPU birds.
   */
  fidelity?: FlockFidelity;
  /**
   * `'high'` tier: neighbours from `separationRadius` to this radius align, those beyond it out to `neighborRadius`
   * attract; from `separationRadius` to `neighborRadius`. Default `0.075` m fish (where the tetra's alignment stops
   * dominating), otherwise midway between them (at most `neighborRadius`).
   */
  orientationRadius?: number;
  /**
   * `'high'` tier: the speed a boid steers to, from `minSpeed` to `maxSpeed`. Default `10.6` m/s bird,
   * `0.14` m/s fish (clamped into them).
   */
  cruiseSpeed?: number;
  /**
   * `'high'` tier: the time a boid takes to reach its desired velocity, seconds, `>= 0.001`. Default `0.5`
   * bird, `0.8` fish.
   */
  responseSeconds?: number;
  /** `'high'` tier: how far ahead a predator's course is predicted, seconds, `>= 0`. Default `1`. */
  predictionSeconds?: number;
  /** Minimum cruising speed in world units per second, `> 0`. Default `6.9` m/s bird, `0.0155` m/s fish. */
  minSpeed?: number;
  /** Maximum cruising speed in world units per second, `>= minSpeed`. Default `15.2` m/s bird, `0.28` m/s fish. */
  maxSpeed?: number;
  /** Maximum flocking steering acceleration in world units per second squared, `> 0`. Default `14` bird, `0.294` fish. */
  maxForce?: number;
  /**
   * Maximum lateral (centripetal) turning acceleration in world units per second squared, `> 0`. Default `12`
   * bird, `0.252` fish.
   */
  maxTurnAccel?: number;
  /**
   * Wander (Reynolds 1999): each boid also steers along its own seeded direction, which turns smoothly as it travels,
   * `wander` times `maxForce`, `0..8`. Same seed, same wander. Default `0`, off.
   */
  wander?: number;
  /**
   * Distance a boid travels while its wander direction turns once, in world units, `>= 0.001`. Default 4 x
   * `neighborRadius`.
   */
  wanderScale?: number;
  /** A path the flock follows (see {@link FlockPath}), read each frame. Default `null`, no path. */
  path?: FlockPath | null;
  /** Up to 16 live attractors read each frame. Default `[]`. */
  attractors?: readonly FlockAttractor[];
  /** Up to 16 live predators read each frame (a pointer is a predator at its world position). Default `[]`. */
  predators?: readonly FlockPredator[];
  /** Up to 32 live sphere obstacles read each frame. Default `[]`. */
  obstacles?: readonly FlockObstacle[];
  /**
   * Up to 4 obstacles of any shape by their distance fields (meshes baked with `bakeSDF` of `@margoengine/bvh/sdf`,
   * terrain, hulls), at most {@link MAX_FLOCK_FIELD_SAMPLES} samples in all; placement read each frame. Default `[]`.
   */
  fields?: readonly FlockFieldObstacle[];
  /**
   * The air or water the flock flies or swims in, such as a `Wind` or a sea current (`FlowField`,
   * `@margoengine/math/fields`; its cell's origin is the flock's). Boids steer by their velocity through the medium
   * and are carried by it: each step moves a boid by its velocity plus the flow, trilinear on a 4 x 4 x 4 lattice
   * sampled over the bounds once each step call (held outside them). Default `null`, still air.
   */
  flow?: FlowField | null;
  /**
   * Uniform mesh scale per boid, `> 0` (the mesh is scaled so its farthest vertex is 1 first). Default `0.2`
   * bird (0.4 m wingspan), `0.0155` fish (31 mm body).
   */
  scale?: number;
  /** Banking roll sensitivity to lateral turn acceleration, `>= 0`. Default `0.55`. */
  bankStrength?: number;
  /** Base wing-flap or tail-swim frequency in Hz, `>= 0`. Default `5.5` (bird) or `7` (fish). */
  flapFrequency?: number;
  /** Wing-flap or tail-swim vertex displacement amplitude, `>= 0`. Default `0.45`. */
  flapAmplitude?: number;
  /** Primary boid body color (linear RGB or hex). Default `'#e8eef8'` (bird) or `'#38c6e8'` (fish). */
  color?: ColorInput;
  /** Secondary wingtip/fin accent color varied across boids. Default `'#4c7cc2'` (bird) or `'#f0a83c'` (fish). */
  accentColor?: ColorInput;
  /** World-space direction toward the key directional light (non-zero). Default `[0.45, 1, 0.35]`. */
  lightDirection?: FlockVec3;
  /** Directional light color (linear RGB or hex). Default `[1, 1, 1]`. */
  lightColor?: ColorInput;
  /** Hemisphere ambient floor in `0..1`. Default `0.38`. */
  ambient?: number;
  /**
   * The scene's lights in place of the flock's own: with `lit` set (`{}` for the sun alone) each boid is shaded by the
   * engine's sun and ambient (`engine.lighting`, read every frame), plus `lights` (`Clustered` of
   * `@margoengine/clustered`: point and spot lights) and `shadows` (`Shadows` of `@margoengine/shadows`: the sun's
   * shadows on the boids); `lightDirection`, `lightColor` and `ambient` are then unused. Default `null`.
   */
  lit?: FlockLit | null;
  /** Pause frame-driven integration while keeping rendering active (`step(dt)` still runs). Default `false`. */
  paused?: boolean;
  /** Initial debug overlay settings. */
  debug?: FlockDebugOptions;
}

/** Live statistics of a `GPUFlock`. */
export interface FlockStats {
  /** Active boid count. */
  count: number;
  /** Where the flock steps: `'webgpu'` compute, or `'webgl2-compat'`, the CPU twin on the WebGL2 layer. */
  backend: 'webgpu' | 'webgl2-compat';
  /** Draw calls submitted in the last rendered frame. */
  drawCalls: number;
  /** Number of uniform-grid hash buckets in use. */
  gridCells: number;
  /** Integration steps run since attach, reset or restore (a long `dt` counts each of its equal steps). */
  steps: number;
  /** Whether the debug overlay is currently enabled. */
  debugEnabled: boolean;
}

/** Normalized parameters after validation and defaulting. */
export interface ResolvedFlockParams {
  count: number;
  seed: number;
  preset: FlockPreset;
  boundsShape: 0 | 1;
  boundsCenter: [number, number, number];
  boundsHalf: [number, number, number];
  boundsRadius: number;
  boundsMargin: number;
  boundsStrength: number;
  separation: number;
  alignment: number;
  cohesion: number;
  neighborRadius: number;
  separationRadius: number;
  visionAngle: number;
  cosHalfVision: number;
  maxNeighbors: number;
  fidelity: FlockFidelity;
  orientationRadius: number;
  cruiseSpeed: number;
  responseSeconds: number;
  predictionSeconds: number;
  minSpeed: number;
  maxSpeed: number;
  maxForce: number;
  maxTurnAccel: number;
  /** Wander weight, a fraction of `maxForce`. */
  wander: number;
  /** 1 / `wanderScale`. */
  wanderInvScale: number;
  /** PCG hash of the seed, the root of each boid's wander phases. */
  seedHash: number;
  /** The path the flock follows, or `null`. */
  path: ResolvedFlockPath | null;
  scale: number;
  bankStrength: number;
  flapFrequency: number;
  flapAmplitude: number;
  color: [number, number, number];
  accentColor: [number, number, number];
  lightDirection: [number, number, number];
  lightColor: [number, number, number];
  ambient: number;
  lit: FlockLit | null;
  paused: boolean;
  attractors: readonly FlockAttractor[];
  predators: readonly FlockPredator[];
  obstacles: readonly FlockObstacle[];
  fields: readonly ResolvedFlockField[];
  flow: FlowField | null;
  debug: Required<FlockDebugOptions>;
}

/** CPU-side simulation state, for tests and the WebGL2 compatibility layer's route. */
export interface FlockSimulationState {
  /** Number of boids. */
  readonly count: number;
  /** Eight floats a boid: x, y, z, animation phase, vx, vy, vz, bank angle (length `count * 8`). */
  readonly boids: Float32Array;
  /** Eight `vec4f` records for the inspected boid, the debug overlay's input (length `32`). */
  readonly debugData: Float32Array;
  /** Seconds stepped, the time the flow is sampled at. Default `0`. */
  time?: number;
  /** Scratch buffers reused by every step. */
  readonly scratch: {
    next: Float32Array;
    cellCounts: Uint32Array;
    cellOffsets: Uint32Array;
    cellCursor: Uint32Array;
    boidCell: Uint32Array;
    sortedIdx: Uint32Array;
    seen: Uint32Array;
    gridCells: number;
  };
}

/** A copy of a flock's state that `restore` takes back. */
export interface FlockSnapshot {
  /** Number of boids. */
  readonly count: number;
  /** Integration steps run when it was taken. */
  readonly steps: number;
  /** Eight floats a boid: x, y, z, animation phase, vx, vy, vz, bank angle. */
  readonly boids: Float32Array;
  /** Seconds stepped when it was taken, the flow's clock. Default `0`. */
  readonly time?: number;
}

/** A preset's member defaults: the measured animal it stands for, in metres and seconds. */
export interface FlockMemberDefaults {
  /** The animal the numbers come from. */
  readonly species: string;
  /** Mesh scale: half the wingspan (bird) or half the body length (fish), metres. */
  readonly scale: number;
  /** Separation radius, the spacing a member keeps from its nearest neighbour, metres. */
  readonly separationRadius: number;
  /** Neighbour radius, wide enough to hold the 7 nearest, metres. */
  readonly neighborRadius: number;
  /** `'high'` tier: where alignment gives way to attraction, metres; absent, midway between the two radii above. */
  readonly orientationRadius?: number;
  /** Slowest speed, metres a second. */
  readonly minSpeed: number;
  /** Typical speed (the `'high'` tier steers to it), metres a second. */
  readonly cruiseSpeed: number;
  /** Fastest cruising speed, metres a second. */
  readonly maxSpeed: number;
  /** Steering acceleration cap, metres a second squared. */
  readonly maxForce: number;
  /** Lateral turning acceleration cap, metres a second squared. */
  readonly maxTurnAccel: number;
  /** Default box half-size, metres. */
  readonly boundsHalfSize: readonly [number, number, number];
  /** Default soft margin inside the bounds, metres. */
  readonly boundsMargin: number;
  /** Default predator detection radius, metres. */
  readonly predatorRadius: number;
  /** `'high'` tier: seconds to reach the desired velocity. */
  readonly responseSeconds: number;
}

// The fish's box, margin and predator radius are the bird's scaled by the ratio of the typical spacings (75 mm to
// 1.05 m), so a default school has the same room in neighbour spacings as a default flock.
const FISH_LENGTH = 0.075 / 1.05;
// The fish's turn cap is measured, not scaled from the bird: twice the spread of the spontaneous heading change per
// kick in pairs of tetras (0.45 rad, Calovi et al. 2018 Table 2) over the mean time between kicks (0.5 s) at the
// typical 0.14 m/s, so it clips about one heading change in twenty: 0.252 m/s^2. It also lets a tetra follow the wall
// of Calovi's smallest arena (176 mm radius) at 0.14 m/s (0.111 m/s^2), where the measured fish swims most of the
// time. The steering cap keeps the bird's ratio to it, 14 to 12.
const FISH_TURN_ACCEL = (0.14 * 2 * 0.45) / 0.5;

/**
 * Member defaults of each preset, in metres and seconds, from measured animals (sources in docs/clean-room.md, "GPU
 * flocking"). `'bird'` is the European starling of M. Ballerini et al. 2008 (Animal Behaviour 76; PNAS 105):
 * 0.4 m wingspan, the mean nearest-neighbour distance of their ten flocks (1.05 m), a radius holding the 7 nearest
 * even in the sparsest flock (2.9 m), and their flocks' mean speeds, 6.9 to 15.2 m/s, mean 10.6. `'fish'` is the
 * rummy-nose tetra of D. S. Calovi et al. 2018 (PLoS Comput Biol 14): 31 mm body, repulsion within about 30 mm, alignment dominant to
 * 75 mm, attraction peaking at 200 mm (l_Att, which W. Wang et al. 2022, PLoS Comput Biol 18, also take), the turn cap
 * of its measured heading changes, 140 mm/s typical speed, a 0.8 s relaxation time, and 0.5 body lengths a second as the slowest swimming that
 * counts (also Y. Katz et al. 2011, PNAS 108). The fish's top speed is twice its typical speed, a bound and not a
 * measurement. Any option passed overrides these.
 */
export const FLOCK_PRESET_DEFAULTS: Readonly<Record<FlockPreset, FlockMemberDefaults>> = /* @__PURE__ */ Object.freeze({
  bird: Object.freeze({
    species: 'European starling (Sturnus vulgaris)',
    scale: 0.2,
    separationRadius: 1.05,
    neighborRadius: 2.9,
    minSpeed: 6.9,
    cruiseSpeed: 10.6,
    maxSpeed: 15.2,
    maxForce: 14,
    maxTurnAccel: 12,
    boundsHalfSize: Object.freeze([18, 10, 18] as const),
    boundsMargin: 3,
    predatorRadius: 6,
    responseSeconds: 0.5,
  }),
  fish: Object.freeze({
    species: 'rummy-nose tetra (Hemigrammus rhodostomus)',
    scale: 0.0155,
    separationRadius: 0.03,
    neighborRadius: 0.2,
    orientationRadius: 0.075,
    minSpeed: 0.0155,
    cruiseSpeed: 0.14,
    maxSpeed: 0.28,
    maxForce: (FISH_TURN_ACCEL * 14) / 12,
    maxTurnAccel: FISH_TURN_ACCEL,
    boundsHalfSize: Object.freeze([18 * FISH_LENGTH, 10 * FISH_LENGTH, 18 * FISH_LENGTH] as const),
    boundsMargin: 3 * FISH_LENGTH,
    predatorRadius: 6 * FISH_LENGTH,
    responseSeconds: 0.8,
  }),
});

/** Default flock configuration values: the `'bird'` preset's (the fish's members are in `FLOCK_PRESET_DEFAULTS`). */
export const DEFAULT_FLOCK_OPTIONS = /* @__PURE__ */ Object.freeze({
  count: 4096,
  seed: 1337,
  preset: 'bird' as FlockPreset,
  boundsMargin: 3.0,
  boundsStrength: 6.0,
  separation: 1.8,
  alignment: 1.1,
  cohesion: 1.0,
  neighborRadius: 2.9,
  separationRadius: 1.05,
  visionAngle: Math.PI * 1.5,
  maxNeighbors: 7,
  minSpeed: 6.9,
  maxSpeed: 15.2,
  maxForce: 14.0,
  maxTurnAccel: 12.0,
  scale: 0.2,
  bankStrength: 0.55,
  flapAmplitude: 0.45,
  ambient: 0.38,
});

/** A flock input that cannot be used: code `unsupported`, the message naming the input and its fix, and the help link. */
export function flockError(message: string): MargoError {
  return new MargoError('unsupported', `${message} See https://margoengine.com/errors#flocking`);
}

/**
 * The hash grid's cell width: the wider of the neighbour and separation radii, so a boid's 3 x 3 x 3 cells hold every
 * boid it can see at any scale (a 31 mm tetra's school as a starling flock), with no fixed floor.
 */
export function flockCellSize(p: { neighborRadius: number; separationRadius: number }): number {
  return Math.max(p.neighborRadius, p.separationRadius);
}

/** PCG hash (M. E. O'Neill 2014, in the form of Jarzynski and Olano 2020) of a u32; the WGSL `pcgWander` is the same. */
export function pcgHash(v: number): number {
  const state = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}

// Wander's six fixed directions: each axis of the wander vector sums two waves along two of them.
const bitsF32 = new Float32Array(1);
const bitsU32 = new Uint32Array(bitsF32.buffer);
/** The bits of `x` rounded to f32, as WGSL's `bitcast<u32>(f32)`. */
function f32Bits(x: number): number {
  bitsF32[0] = x;
  return bitsU32[0]!;
}

const WANDER_DIRS =[0.8, 0.6, 0, 0, 0.8, 0.6, 0.6, 0, 0.8, -0.6, 0.8, 0, 0, -0.6, 0.8, 0.8, 0, -0.6];

/** A smooth (C1) wave of period 1 from -1 to 1, polynomial so the GPU and the CPU agree to rounding. */
function wanderWave(x: number): number {
  const t = Math.abs((x - Math.floor(x)) * 2 - 1);
  return 2 * t * t * (3 - 2 * t) - 1;
}

/**
 * Boid `i`'s wander direction at `(x, y, z)`, each component in [-1, 1]: per axis, the mean of two waves along fixed
 * directions over `wanderScale`, shifted by phases hashed from the seed and the boid's index. A boid flying through it
 * turns smoothly once every `wanderScale` or so, and no two boids share their phases (Reynolds 1999's wander, as a
 * stateless field so it needs no stored jitter and replays bit for bit).
 */
export function flockWanderAt(
  p: Pick<ResolvedFlockParams, 'wanderInvScale' | 'seedHash'>,
  i: number,
  x: number,
  y: number,
  z: number,
  out: Float32Array | number[],
): void {
  const qx = x * p.wanderInvScale, qy = y * p.wanderInvScale, qz = z * p.wanderInvScale;
  const root = pcgHash((i ^ p.seedHash) >>> 0);
  for (let a = 0; a < 3; a++) {
    let s = 0;
    for (let k = 0; k < 2; k++) {
      const j = a * 2 + k, d = j * 3;
      const phase = pcgHash((root + j) >>> 0) / 4294967296;
      s += wanderWave(qx * WANDER_DIRS[d]! + qy * WANDER_DIRS[d + 1]! + qz * WANDER_DIRS[d + 2]! + phase);
    }
    out[a] = 0.5 * s;
  }
}
const wanderOut = [0, 0, 0];

/**
 * Reynolds 1999 path following for a boid predicted to be at `(fx, fy, fz)`: finds the nearest point of the path to
 * the prediction (the first segment wins a tie). When the prediction is farther than the tube radius, writes the point
 * `lookahead` further along the path (wrapped on a loop, held at the last point otherwise) to `out` and returns
 * `true`; inside the tube returns `false`. The WGSL `pathTarget` is the same.
 */
export function flockPathTarget(path: ResolvedFlockPath, fx: number, fy: number, fz: number, out: number[]): boolean {
  const { points: q, count: n, loop, length: total } = path;
  const segs = loop ? n : n - 1;
  let best = Infinity;
  let bestS = 0;
  for (let j = 0; j < segs; j++) {
    const a = j * 4, b = ((j + 1) % n) * 4;
    const ex = q[b]! - q[a]!, ey = q[b + 1]! - q[a + 1]!, ez = q[b + 2]! - q[a + 2]!;
    const l2 = ex * ex + ey * ey + ez * ez;
    let t = l2 > 0 ? ((fx - q[a]!) * ex + (fy - q[a + 1]!) * ey + (fz - q[a + 2]!) * ez) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = fx - q[a]! - ex * t, dy = fy - q[a + 1]! - ey * t, dz = fz - q[a + 2]! - ez * t;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < best) {
      best = d2;
      bestS = q[a + 3]! + t * Math.sqrt(l2);
    }
  }
  if (best <= path.radius * path.radius) return false;
  let s = bestS + path.lookahead;
  s = loop ? s - Math.floor(s / total) * total : Math.min(s, total);
  for (let j = 0; j < segs; j++) {
    const a = j * 4, b = ((j + 1) % n) * 4;
    const sB = j + 1 === n ? total : q[b + 3]!;
    if (s <= sB || j === segs - 1) {
      const l = sB - q[a + 3]!;
      const t = l > 0 ? Math.min(1, Math.max(0, (s - q[a + 3]!) / l)) : 0;
      out[0] = q[a]! + (q[b]! - q[a]!) * t;
      out[1] = q[a + 1]! + (q[b + 1]! - q[a + 1]!) * t;
      out[2] = q[a + 2]! + (q[b + 2]! - q[a + 2]!) * t;
      break;
    }
  }
  return true;
}
const pathOut = [0, 0, 0];

/** Power-of-two spatial-hash table size: 16,384 to 65,536 buckets, so one two-level 256-wide prefix scan covers it. */
export function gridCellsForCount(count: number): number {
  if (count > 32_768) return 65_536;
  if (count > 12_288) return 32_768;
  return 16_384;
}

/** Spatial hash of a grid cell (Teschner et al. 2003), the same bits as the WGSL solver's. */
export function hashCell(cx: number, cy: number, cz: number, mask: number): number {
  const hx = Math.imul(cx | 0, 73856093);
  const hy = Math.imul(cy | 0, 19349663);
  const hz = Math.imul(cz | 0, 83492791);
  return ((hx ^ hy ^ hz) >>> 0) & mask;
}

/** FNV-1a (32-bit) of the state's bytes as 8 hex digits: equal states give equal hashes. */
export function flockStateHash(boids: Float32Array): string {
  const bytes = new Uint8Array(boids.buffer, boids.byteOffset, boids.byteLength);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

const finiteNum = (v: unknown, fallback: number, name: string, min: number, max = Infinity): number => {
  const n = v === undefined ? fallback : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max)
    throw flockError(`Flock ${name} is ${String(n)}; pass a finite number from ${min} to ${max}.`);
  return n;
};

const finiteInt = (v: unknown, fallback: number, name: string, min: number, max: number): number => {
  const n = v === undefined ? fallback : v;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max)
    throw flockError(`Flock ${name} is ${String(n)}; pass a whole number from ${min} to ${max}.`);
  return n;
};

const vec3 = (v: unknown, name: string): FlockVec3 => {
  const a = v as ArrayLike<unknown> | undefined;
  if (!a || a.length !== 3 || ![0, 1, 2].every((i) => typeof a[i] === 'number' && Number.isFinite(a[i])))
    throw flockError(`Flock ${name} must be three finite numbers [x, y, z].`);
  return a as unknown as FlockVec3;
};

const color = (value: ColorInput, name: string): [number, number, number] => {
  const out = new Float32Array(3);
  try {
    parseColor(value, out, 0);
  } catch (cause) {
    throw flockError(`Flock ${name} is not a colour (${(cause as Error).message}); pass a hex string or linear [r, g, b].`);
  }
  return [out[0], out[1], out[2]];
};

const list = <T>(value: readonly T[] | undefined, max: number, name: string): readonly T[] => {
  const items = value ?? [];
  if (!Array.isArray(items) || items.length > max)
    throw flockError(`Flock ${name} must be an array of at most ${max} items; pass fewer.`);
  items.forEach((item, i) => {
    if (!item || typeof item !== 'object') throw flockError(`Flock ${name}[${i}] must be an object with a position.`);
  });
  return items;
};

function resolvePath(value: FlockPath | null | undefined, neighborRadius: number): ResolvedFlockPath | null {
  if (value === undefined || value === null) return null;
  const pts = typeof value === 'object' ? value.points : undefined;
  if (!Array.isArray(pts) || pts.length < 2 || pts.length > MAX_FLOCK_PATH_POINTS)
    throw flockError(
      `Flock path.points must be an array of 2 to ${MAX_FLOCK_PATH_POINTS} points; pass e.g. [[0, 0, 0], [10, 0, 0]].`,
    );
  const n = pts.length;
  const loop = Boolean(value.loop ?? false);
  const points = new Float64Array(n * 4);
  let s = 0;
  for (let k = 0; k < n; k++) {
    const q = vec3(pts[k], `path.points[${k}]`);
    if (k > 0) s += Math.hypot(q[0] - points[k * 4 - 4]!, q[1] - points[k * 4 - 3]!, q[2] - points[k * 4 - 2]!);
    points.set([q[0], q[1], q[2], s], k * 4);
  }
  if (loop) s += Math.hypot(points[0]! - points[n * 4 - 4]!, points[1]! - points[n * 4 - 3]!, points[2]! - points[n * 4 - 2]!);
  if (!(s > 1e-6)) throw flockError('Flock path has zero length; pass at least two different points.');
  return {
    points,
    count: n,
    loop,
    radius: finiteNum(value.radius, neighborRadius, 'path.radius', 0),
    lookahead: finiteNum(value.lookahead, 2 * neighborRadius, 'path.lookahead', 1e-6),
    predictSeconds: finiteNum(value.predictSeconds, 0.5, 'path.predictSeconds', 0),
    strength: finiteNum(value.strength, 2.5, 'path.strength', 0),
    length: s,
  };
}

// Fields whose samples were checked finite, by the data array they held then (resolve runs every frame).
const checkedFields = new WeakMap<FlockDistanceField, ArrayLike<number>>();

function resolveFields(value: readonly FlockFieldObstacle[] | undefined): ResolvedFlockField[] {
  const items = value ?? [];
  if (!Array.isArray(items) || items.length > MAX_FLOCK_FIELDS)
    throw flockError(`Flock fields must be an array of at most ${MAX_FLOCK_FIELDS} items; pass fewer.`);
  let samples = 0;
  return items.map((o: FlockFieldObstacle, i) => {
    const name = `fields[${i}]`;
    if (!o || typeof o !== 'object' || !o.field || typeof o.field !== 'object')
      throw flockError(`Flock ${name} must be an object with a field (a MeshSDF from bakeSDF of @margoengine/bvh/sdf).`);
    const f = o.field;
    const size = f.size;
    if (!size || size.length !== 3 || ![0, 1, 2].every((k) => Number.isInteger(size[k]) && size[k] >= 2 && size[k] <= 512))
      throw flockError(`Flock ${name}.field.size must be three whole numbers from 2 to 512.`);
    const min = vec3(f.min, `${name}.field.min`);
    const max = vec3(f.max, `${name}.field.max`);
    if (![0, 1, 2].every((k) => max[k] > min[k]))
      throw flockError(`Flock ${name}.field.max must be above its min on every axis.`);
    const n = size[0] * size[1] * size[2];
    samples += n;
    if (samples > MAX_FLOCK_FIELD_SAMPLES)
      throw flockError(`Flock fields hold more than ${MAX_FLOCK_FIELD_SAMPLES} samples in all; bake a lower resolution.`);
    if (!f.data || f.data.length !== n)
      throw flockError(`Flock ${name}.field.data must hold size[0] * size[1] * size[2] = ${n} samples.`);
    if (checkedFields.get(f) !== f.data) {
      for (let k = 0; k < n; k++)
        if (!Number.isFinite(f.data[k])) throw flockError(`Flock ${name}.field.data[${k}] is not finite; bake it again.`);
      checkedFields.set(f, f.data);
    }
    const position = o.body ? bodyVec(o.body.position, `${name}.body.position`) : vec3(o.position ?? [0, 0, 0], `${name}.position`);
    const q = o.body?.rotation ?? o.rotation ?? [0, 0, 0, 1];
    if (!q || q.length !== 4 || ![0, 1, 2, 3].every((k) => Number.isFinite(q[k])))
      throw flockError(`Flock ${name}.rotation must be four finite numbers [x, y, z, w].`);
    const ql = Math.hypot(q[0], q[1], q[2], q[3]);
    if (!(ql > 1e-6)) throw flockError(`Flock ${name}.rotation must not be zero; pass [0, 0, 0, 1].`);
    return {
      data: f.data,
      size: [size[0], size[1], size[2]] as const,
      min,
      spacing: [0, 1, 2].map((k) => (max[k] - min[k]) / (size[k] - 1)) as [number, number, number],
      position: [position[0], position[1], position[2]],
      rotation: [q[0] / ql, q[1] / ql, q[2] / ql, q[3] / ql],
      margin: o.margin === undefined ? 0 : finiteNum(o.margin, 0, `${name}.margin`, 1e-3),
      strength: finiteNum(o.strength, 8, `${name}.strength`, 0),
    };
  });
}

/** Rotates `v` by the unit quaternion `q` (`s` = 1) or by its inverse (`s` = -1), into `out`. */
function rotate(q: readonly number[], s: number, x: number, y: number, z: number, out: number[]): void {
  const ux = q[0]! * s, uy = q[1]! * s, uz = q[2]! * s, w = q[3]!;
  // v + 2 w (u x v) + 2 u x (u x v), with t = 2 (u x v).
  const tx = 2 * (uy * z - uz * y), ty = 2 * (uz * x - ux * z), tz = 2 * (ux * y - uy * x);
  out[0] = x + w * tx + (uy * tz - uz * ty);
  out[1] = y + w * ty + (uz * tx - ux * tz);
  out[2] = z + w * tz + (ux * ty - uy * tx);
}

/**
 * The distance from world point (x, y, z) to a field obstacle's surface, negative inside, and its unit outward
 * gradient in `out` (world space). Trilinear in the cell, as `MeshSDF.distance`; outside the grid it adds the way to the
 * grid. The gradient is that function's own: the trilinear slope on the axes inside the grid, the way out on the
 * others. The WGSL `fieldAt` is this in f32.
 */
export function sampleFlockField(f: ResolvedFlockField, x: number, y: number, z: number, out: number[]): number {
  const q = fieldScratch;
  rotate(f.rotation, -1, x - f.position[0], y - f.position[1], z - f.position[2], q);
  const sx = f.size[0], sxy = sx * f.size[1], d = f.data;
  let outside = 0;
  for (let k = 0; k < 3; k++) {
    const hi = f.min[k] + f.spacing[k] * (f.size[k] - 1);
    const c = Math.min(Math.max(q[k]!, f.min[k]), hi);
    fieldOut[k] = q[k]! - c;
    outside += fieldOut[k]! * fieldOut[k]!;
    const g = (c - f.min[k]) / f.spacing[k];
    const at = Math.min(Math.floor(g), f.size[k] - 2);
    fieldBase[k] = at;
    fieldT[k] = g - at;
  }
  const o = fieldBase[0]! + fieldBase[1]! * sx + fieldBase[2]! * sxy;
  const tx = fieldT[0]!, ty = fieldT[1]!, tz = fieldT[2]!;
  const c000 = d[o]!, c100 = d[o + 1]!, c010 = d[o + sx]!, c110 = d[o + sx + 1]!;
  const c001 = d[o + sxy]!, c101 = d[o + sxy + 1]!, c011 = d[o + sxy + sx]!, c111 = d[o + sxy + sx + 1]!;
  const x00 = c000 + (c100 - c000) * tx, x10 = c010 + (c110 - c010) * tx;
  const x01 = c001 + (c101 - c001) * tx, x11 = c011 + (c111 - c011) * tx;
  const y0 = x00 + (x10 - x00) * ty, y1 = x01 + (x11 - x01) * ty;
  const dist = y0 + (y1 - y0) * tz;
  const out0 = Math.sqrt(outside);
  // The slope of the trilinear value along each axis, per unit length.
  let gx = ((1 - tz) * ((1 - ty) * (c100 - c000) + ty * (c110 - c010)) + tz * ((1 - ty) * (c101 - c001) + ty * (c111 - c011))) / f.spacing[0];
  let gy = ((1 - tz) * (x10 - x00) + tz * (x11 - x01)) / f.spacing[1];
  let gz = (y1 - y0) / f.spacing[2];
  if (out0 > 0) {
    if (fieldOut[0] !== 0) gx = fieldOut[0]! / out0;
    if (fieldOut[1] !== 0) gy = fieldOut[1]! / out0;
    if (fieldOut[2] !== 0) gz = fieldOut[2]! / out0;
  }
  const gl = Math.hypot(gx, gy, gz);
  if (gl > 1e-12) rotate(f.rotation, 1, gx / gl, gy / gl, gz / gl, out);
  else {
    out[0] = 0;
    out[1] = 1;
    out[2] = 0;
  }
  return dist + out0;
}
const fieldScratch = [0, 0, 0];
const fieldOut = [0, 0, 0];
const fieldBase = [0, 0, 0];
const fieldT = [0, 0, 0];

function resolveLit(lit: FlockLit | null | undefined): FlockLit | null {
  if (lit === undefined || lit === null) return null;
  if (typeof lit !== 'object') throw flockError('Flock lit must be an object; pass {} for the sun, or { lights, shadows }.');
  for (const name of ['lights', 'shadows'] as const) {
    const s = lit[name];
    if (s !== undefined && (!s || typeof s.pbr !== 'function' || typeof s.bindings !== 'function'))
      throw flockError(`Flock lit.${name} must be ${name === 'lights' ? 'Clustered' : 'Shadows'} or have pbr and bindings.`);
  }
  return lit;
}

/** Validates and resolves `GPUFlockOptions`; throws a coded `MargoError` naming the bad option. */
export function resolveFlockParams(options: GPUFlockOptions = {}, fixedCount?: number): ResolvedFlockParams {
  if (options === null || typeof options !== 'object')
    throw flockError('GPUFlock options must be an object; pass {} or a GPUFlockOptions literal.');
  const count = fixedCount ?? finiteInt(options.count, DEFAULT_FLOCK_OPTIONS.count, 'count', 1, MAX_FLOCK_BOIDS);
  const seed = finiteInt(options.seed, DEFAULT_FLOCK_OPTIONS.seed, 'seed', -2_147_483_648, 2_147_483_647);
  const preset = options.preset ?? DEFAULT_FLOCK_OPTIONS.preset;
  if (preset !== 'bird' && preset !== 'fish')
    throw flockError(`Flock preset is ${String(preset)}; pass 'bird' or 'fish'.`);
  const m = FLOCK_PRESET_DEFAULTS[preset];

  const bounds = options.bounds ?? { shape: 'box' as const, halfSize: m.boundsHalfSize };
  if (!bounds || typeof bounds !== 'object' || (bounds.shape !== 'box' && bounds.shape !== 'sphere'))
    throw flockError("Flock bounds must have shape 'box' or 'sphere'; pass { shape: 'box', halfSize: [18, 10, 18] }.");
  const center = vec3(bounds.center ?? [0, 0, 0], 'bounds.center');
  let boundsHalf: [number, number, number];
  let boundsRadius: number;
  if (bounds.shape === 'box') {
    const half = vec3(bounds.halfSize, 'bounds.halfSize');
    if (!(half[0] > 0 && half[1] > 0 && half[2] > 0))
      throw flockError('Flock bounds.halfSize components must be above 0; pass positive half-extents.');
    boundsHalf = [half[0], half[1], half[2]];
    boundsRadius = Math.hypot(half[0], half[1], half[2]);
  } else {
    boundsRadius = finiteNum(bounds.radius, m.boundsHalfSize[0], 'bounds.radius', 0.001);
    boundsHalf = [boundsRadius, boundsRadius, boundsRadius];
  }

  const separationRadius = finiteNum(options.separationRadius, m.separationRadius, 'separationRadius', 0.005);
  // StarDisplay's birds (the bird 'high' tier) look for their 6.5 topological neighbours (Hemelrijk & Hildenbrandt
  // 2015, Table S1) at the flock's rim too, where they sit further out, so they see four separation radii by default.
  const flightTier = options.fidelity === 'high' && preset !== 'fish';
  const neighborRadius = finiteNum(
    options.neighborRadius,
    flightTier ? Math.max(m.neighborRadius, 4 * separationRadius) : m.neighborRadius,
    'neighborRadius',
    0.01,
  );
  const visionAngle = finiteNum(options.visionAngle, DEFAULT_FLOCK_OPTIONS.visionAngle, 'visionAngle', 0.05, Math.PI * 2);
  const maxNeighbors = finiteInt(options.maxNeighbors, DEFAULT_FLOCK_OPTIONS.maxNeighbors, 'maxNeighbors', 1, 128);
  const minSpeed = finiteNum(options.minSpeed, m.minSpeed, 'minSpeed', 0.01);
  const maxSpeed = finiteNum(options.maxSpeed, Math.max(m.maxSpeed, minSpeed), 'maxSpeed', minSpeed);
  const maxForce = finiteNum(options.maxForce, m.maxForce, 'maxForce', 0.01);
  const maxTurnAccel = finiteNum(options.maxTurnAccel, m.maxTurnAccel, 'maxTurnAccel', 0.01);

  const attractors = list(options.attractors, MAX_FLOCK_ATTRACTORS, 'attractors');
  attractors.forEach((a, i) => {
    vec3(a.position, `attractors[${i}].position`);
    finiteNum(a.strength, 2.5, `attractors[${i}].strength`, 0);
    finiteNum(a.radius, 0, `attractors[${i}].radius`, 0);
  });
  const predators = list(options.predators, MAX_FLOCK_PREDATORS, 'predators').map((p, i) => ({
    ...p,
    radius: p.radius ?? m.predatorRadius,
    ...(p.body
      ? {
          position: bodyVec(p.body.position, `predators[${i}].body.position`),
          velocity: p.body.linearVelocity
            ? bodyVec(p.body.linearVelocity, `predators[${i}].body.linearVelocity`)
            : p.velocity,
        }
      : {}),
  }));
  predators.forEach((p, i) => {
    vec3(p.position, `predators[${i}].position`);
    finiteNum(p.radius, 6, `predators[${i}].radius`, 0.01);
    finiteNum(p.strength, 12, `predators[${i}].strength`, 0);
    if (p.velocity !== undefined) vec3(p.velocity, `predators[${i}].velocity`);
  });
  const fidelity = options.fidelity ?? 'fast';
  if (fidelity !== 'fast' && fidelity !== 'high')
    throw flockError(`Flock fidelity is ${String(fidelity)}; pass 'fast' or 'high'.`);
  if (separationRadius > neighborRadius && fidelity === 'high')
    throw flockError('Flock separationRadius is above neighborRadius; the high tier needs it at or below.');
  const orientationRadius = finiteNum(
    options.orientationRadius,
    Math.max(
      Math.min(separationRadius, neighborRadius),
      Math.min(neighborRadius, m.orientationRadius ?? (separationRadius + neighborRadius) * 0.5),
    ),
    'orientationRadius',
    Math.min(separationRadius, neighborRadius),
    neighborRadius,
  );
  const obstacles = list(options.obstacles, MAX_FLOCK_OBSTACLES, 'obstacles').map((o, i) =>
    o.body ? { ...o, position: bodyVec(o.body.position, `obstacles[${i}].body.position`) } : o,
  );
  const flow = options.flow ?? null;
  if (flow !== null && (typeof flow !== 'object' || typeof flow.sample !== 'function'))
    throw flockError('Flock flow must be a FlowField with a sample(x, y, z, t, out) method, or null for still air.');
  obstacles.forEach((o, i) => {
    vec3(o.position, `obstacles[${i}].position`);
    finiteNum(o.radius, Number.NaN, `obstacles[${i}].radius`, 0.01);
    finiteNum(o.strength, 8, `obstacles[${i}].strength`, 0);
  });

  const lightDir = vec3(options.lightDirection ?? [0.45, 1, 0.35], 'lightDirection');
  const lightLen = Math.hypot(lightDir[0], lightDir[1], lightDir[2]);
  if (!(lightLen > 1e-6)) throw flockError('Flock lightDirection must not be zero; pass e.g. [0.45, 1, 0.35].');

  const dbg = options.debug ?? {};
  if (typeof dbg !== 'object' || dbg === null)
    throw flockError('Flock debug must be an object; pass { enabled, velocities?, grid?, perception?, vectors? }.');
  const selectedIndex = finiteInt(dbg.selectedIndex, 0, 'debug.selectedIndex', 0, Math.max(0, count - 1));

  return {
    count,
    seed,
    preset,
    boundsShape: bounds.shape === 'sphere' ? 1 : 0,
    boundsCenter: [center[0], center[1], center[2]],
    boundsHalf,
    boundsRadius,
    boundsMargin: finiteNum(options.boundsMargin, m.boundsMargin, 'boundsMargin', 0),
    boundsStrength: finiteNum(options.boundsStrength, DEFAULT_FLOCK_OPTIONS.boundsStrength, 'boundsStrength', 0),
    separation: finiteNum(options.separation, DEFAULT_FLOCK_OPTIONS.separation, 'separation', 0),
    alignment: finiteNum(options.alignment, DEFAULT_FLOCK_OPTIONS.alignment, 'alignment', 0),
    cohesion: finiteNum(options.cohesion, DEFAULT_FLOCK_OPTIONS.cohesion, 'cohesion', 0),
    neighborRadius,
    separationRadius,
    visionAngle,
    cosHalfVision: Math.cos(visionAngle * 0.5),
    maxNeighbors,
    fidelity,
    orientationRadius,
    cruiseSpeed: finiteNum(
      options.cruiseSpeed,
      Math.min(maxSpeed, Math.max(minSpeed, m.cruiseSpeed)),
      'cruiseSpeed',
      minSpeed,
      maxSpeed,
    ),
    responseSeconds: finiteNum(options.responseSeconds, m.responseSeconds, 'responseSeconds', 0.001),
    predictionSeconds: finiteNum(options.predictionSeconds, 1, 'predictionSeconds', 0),
    minSpeed,
    maxSpeed,
    maxForce,
    maxTurnAccel,
    scale: finiteNum(options.scale, m.scale, 'scale', 0.001),
    bankStrength: finiteNum(options.bankStrength, DEFAULT_FLOCK_OPTIONS.bankStrength, 'bankStrength', 0),
    flapFrequency: finiteNum(options.flapFrequency, preset === 'bird' ? 5.5 : 7.0, 'flapFrequency', 0),
    flapAmplitude: finiteNum(options.flapAmplitude, DEFAULT_FLOCK_OPTIONS.flapAmplitude, 'flapAmplitude', 0),
    color: color(options.color ?? (preset === 'bird' ? '#e8eef8' : '#38c6e8'), 'color'),
    accentColor: color(options.accentColor ?? (preset === 'bird' ? '#4c7cc2' : '#f0a83c'), 'accentColor'),
    lightDirection: [lightDir[0] / lightLen, lightDir[1] / lightLen, lightDir[2] / lightLen],
    lightColor: color(options.lightColor ?? [1, 1, 1], 'lightColor'),
    ambient: finiteNum(options.ambient, DEFAULT_FLOCK_OPTIONS.ambient, 'ambient', 0, 1),
    lit: resolveLit(options.lit),
    paused: Boolean(options.paused ?? false),
    wander: finiteNum(options.wander, 0, 'wander', 0, 8),
    wanderInvScale: 1 / finiteNum(options.wanderScale, 4 * neighborRadius, 'wanderScale', 0.001),
    seedHash: pcgHash(seed >>> 0),
    path: resolvePath(options.path, neighborRadius),
    attractors,
    predators,
    obstacles,
    fields: resolveFields(options.fields),
    flow,
    debug: {
      enabled: Boolean(dbg.enabled ?? false),
      velocities: Boolean(dbg.velocities ?? true),
      grid: Boolean(dbg.grid ?? true),
      perception: Boolean(dbg.perception ?? true),
      vectors: Boolean(dbg.vectors ?? true),
      selectedIndex,
    },
  };
}

/**
 * Built-in swept-wing bird mesh (`+Z` forward, `+Y` up, `+X` right).
 * Per-vertex `weights` are `0` along the spine and `1` at the wingtips for the wing flap.
 */
export function createBirdGeometry(): FlockGeometry {
  const positions = new Float32Array([
    0.0, 0.04, 0.95, // 0 beak
    0.0, 0.16, 0.25, // 1 dorsal ridge
    0.0, -0.1, 0.2, // 2 keel/belly
    0.0, 0.02, -0.55, // 3 tail root
    -0.42, 0.08, 0.12, // 4 left wing mid
    -1.0, 0.02, -0.18, // 5 left wingtip
    0.42, 0.08, 0.12, // 6 right wing mid
    1.0, 0.02, -0.18, // 7 right wingtip
    -0.28, 0.07, -0.92, // 8 left tail tip
    0.28, 0.07, -0.92, // 9 right tail tip
    -0.16, 0.01, -0.25, // 10 left trailing shoulder
    0.16, 0.01, -0.25, // 11 right trailing shoulder
  ]);
  const weights = new Float32Array([0.0, 0.0, 0.0, 0.0, 0.45, 1.0, 0.45, 1.0, 0.18, 0.18, 0.15, 0.15]);
  const indices = new Uint32Array([
    0, 4, 1, 0, 1, 6, // fuselage top
    0, 2, 4, 0, 6, 2, // fuselage bottom
    1, 10, 3, 1, 3, 11, // rear dorsal
    2, 3, 10, 2, 11, 3, // rear belly
    1, 4, 10, 4, 5, 10, 2, 10, 4, 4, 10, 5, // left wing, both faces
    1, 11, 6, 6, 11, 7, 2, 6, 11, 6, 7, 11, // right wing, both faces
    3, 8, 9, 3, 9, 8, // tail fan, both faces
  ]);
  return { positions, indices, weights };
}

/**
 * Built-in fish mesh (`+Z` forward, `+Y` up, `+X` right).
 * Per-vertex `weights` rise from `0` at the snout to `1` at the tail fin for the swimming wave.
 */
export function createFishGeometry(): FlockGeometry {
  const positions = new Float32Array([
    0.0, 0.0, 0.92, // 0 snout
    0.0, 0.24, 0.25, // 1 dorsal front
    0.0, -0.2, 0.22, // 2 ventral front
    -0.22, 0.02, 0.22, // 3 left flank
    0.22, 0.02, 0.22, // 4 right flank
    0.0, 0.12, -0.35, // 5 peduncle top
    0.0, -0.1, -0.35, // 6 peduncle bottom
    0.0, 0.36, -0.12, // 7 dorsal fin peak
    0.0, 0.32, -0.95, // 8 upper tail tip
    0.0, -0.28, -0.95, // 9 lower tail tip
    0.0, 0.02, -0.68, // 10 tail fork notch
    -0.46, -0.08, 0.02, // 11 left pectoral fin tip
    0.46, -0.08, 0.02, // 12 right pectoral fin tip
  ]);
  const weights = new Float32Array([0.0, 0.12, 0.12, 0.12, 0.12, 0.55, 0.55, 0.38, 1.0, 1.0, 0.8, 0.22, 0.22]);
  const indices = new Uint32Array([
    0, 3, 1, 0, 1, 4, 0, 2, 3, 0, 4, 2, // head
    1, 3, 5, 1, 5, 4, 2, 5, 3, 2, 4, 5, 3, 6, 5, 4, 5, 6, 2, 6, 3, 2, 4, 6, // body to peduncle
    1, 7, 5, 1, 5, 7, // dorsal fin, both faces
    5, 8, 10, 5, 10, 8, 6, 10, 9, 6, 9, 10, 5, 10, 6, 5, 6, 10, // forked tail, both faces
    3, 11, 2, 3, 2, 11, 4, 2, 12, 4, 12, 2, // pectoral fins, both faces
  ]);
  return { positions, indices, weights };
}

const numbers = (a: ArrayLike<number>, name: string): void => {
  for (let i = 0; i < a.length; i++)
    if (typeof a[i] !== 'number' || !Number.isFinite(a[i]))
      throw flockError(`Flock geometry ${name}[${i}] is not finite; pass finite numbers.`);
};

/** Splits an interleaved mesh (six floats a vertex, a core `Geometry`'s layout) into a `FlockGeometry`. */
function deinterleave(mesh: FlockInterleavedGeometry): FlockGeometry {
  const v = mesh.vertices;
  if (!v || typeof v.length !== 'number' || v.length % 6 !== 0)
    throw flockError('Flock geometry vertices must hold six floats a vertex (x, y, z, nx, ny, nz).');
  const n = v.length / 6;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  for (let i = 0; i < n; i++)
    for (let a = 0; a < 3; a++) {
      positions[i * 3 + a] = v[i * 6 + a];
      normals[i * 3 + a] = v[i * 6 + 3 + a];
    }
  return { positions, normals, indices: mesh.indices };
}

/** Validates and packs a mesh into corner records (two `vec4f` a triangle corner) and scales it to a unit radius. */
export function packFlockGeometry(
  geometry: FlockGeometry | FlockInterleavedGeometry,
  preset: FlockPreset,
): { corners: Float32Array; vertexCount: number } {
  if (!geometry || typeof geometry !== 'object')
    throw flockError('Flock geometry must be an object; pass { positions, indices? } or a glTF mesh geometry.');
  const g = 'vertices' in geometry ? deinterleave(geometry) : geometry;
  const pos = g.positions;
  if (!pos || typeof pos.length !== 'number' || pos.length < 9 || pos.length % 3 !== 0)
    throw flockError('Flock geometry positions must be xyz triples with at least one triangle.');
  numbers(pos, 'positions');

  const numVerts = pos.length / 3;
  const idx = g.indices;
  const cornerCount = idx ? idx.length : numVerts;
  if (cornerCount < 3 || cornerCount % 3 !== 0 || cornerCount / 3 > MAX_FLOCK_MESH_TRIANGLES)
    throw flockError(`Flock geometry must have 1 to ${MAX_FLOCK_MESH_TRIANGLES} whole triangles.`);
  if (idx)
    for (let i = 0; i < idx.length; i++) {
      const v = idx[i];
      if (!Number.isInteger(v) || v < 0 || v >= numVerts)
        throw flockError(`Flock geometry indices[${i}] is ${String(v)}; pass integers from 0 to ${numVerts - 1}.`);
    }
  const normals = g.normals;
  if (normals !== undefined) {
    if (typeof normals.length !== 'number' || normals.length !== pos.length)
      throw flockError('Flock geometry normals must match the positions in length.');
    numbers(normals, 'normals');
  }
  const weights = g.weights;
  if (weights !== undefined) {
    if (typeof weights.length !== 'number' || weights.length !== numVerts)
      throw flockError('Flock geometry weights must hold one number a vertex.');
    for (let i = 0; i < weights.length; i++)
      if (typeof weights[i] !== 'number' || !(weights[i] >= 0 && weights[i] <= 1))
        throw flockError(`Flock geometry weights[${i}] must be from 0 to 1.`);
  }

  let maxRad = 0;
  for (let i = 0; i < numVerts; i++) maxRad = Math.max(maxRad, Math.hypot(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]));
  if (!(maxRad > 1e-6)) throw flockError('Flock geometry positions all sit at the origin; pass a mesh with a size.');

  const corners = new Float32Array(cornerCount * 8);
  const tri = [0, 0, 0];
  for (let t = 0; t < cornerCount; t += 3) {
    tri[0] = idx ? idx[t] : t;
    tri[1] = idx ? idx[t + 1] : t + 1;
    tri[2] = idx ? idx[t + 2] : t + 2;
    const [i0, i1, i2] = tri;
    const ux = pos[i1 * 3] - pos[i0 * 3], uy = pos[i1 * 3 + 1] - pos[i0 * 3 + 1], uz = pos[i1 * 3 + 2] - pos[i0 * 3 + 2];
    const vx = pos[i2 * 3] - pos[i0 * 3], vy = pos[i2 * 3 + 1] - pos[i0 * 3 + 1], vz = pos[i2 * 3 + 2] - pos[i0 * 3 + 2];
    let fnx = uy * vz - uz * vy, fny = uz * vx - ux * vz, fnz = ux * vy - uy * vx;
    const fl = Math.hypot(fnx, fny, fnz) || 1;
    fnx /= fl;
    fny /= fl;
    fnz /= fl;
    for (let k = 0; k < 3; k++) {
      const vi = tri[k];
      const px = pos[vi * 3] / maxRad, py = pos[vi * 3 + 1] / maxRad, pz = pos[vi * 3 + 2] / maxRad;
      let nx = fnx, ny = fny, nz = fnz;
      if (normals) {
        const nl = Math.hypot(normals[vi * 3], normals[vi * 3 + 1], normals[vi * 3 + 2]) || 1;
        nx = normals[vi * 3] / nl;
        ny = normals[vi * 3 + 1] / nl;
        nz = normals[vi * 3 + 2] / nl;
      }
      // Without weights a bird flaps by distance from its spine and a fish swims by distance behind its head.
      const w = weights
        ? weights[vi]
        : preset === 'bird'
          ? Math.min(1, Math.abs(px))
          : Math.min(1, Math.max(0, (0.5 - pz) * 0.7));
      const colorMix =
        preset === 'bird'
          ? Math.min(1, Math.abs(px) * 0.9 + Math.max(0, -pz) * 0.25)
          : Math.min(1, Math.max(0, py * 1.4 + 0.35));
      const o = (t + k) * 8;
      corners[o] = px;
      corners[o + 1] = py;
      corners[o + 2] = pz;
      corners[o + 3] = w;
      corners[o + 4] = nx;
      corners[o + 5] = ny;
      corners[o + 6] = nz;
      corners[o + 7] = colorMix;
    }
  }
  return { corners, vertexCount: cornerCount };
}

/** Seeds a `FlockSimulationState` inside the bounds: the same seed gives the same state. */
export function createFlockState(options: GPUFlockOptions = {}): FlockSimulationState {
  const p = resolveFlockParams(options);
  const rand = createRandom(p.seed);
  const boids = new Float32Array(p.count * FLOCK_BOID_FLOATS);
  const gridCells = gridCellsForCount(p.count);
  const span = 0.72;
  const midSpeed = (p.minSpeed + p.maxSpeed) * 0.5;

  for (let i = 0; i < p.count; i++) {
    let x: number, y: number, z: number;
    if (p.boundsShape === 1) {
      // Uniform in a ball of 72% of the radius: radius by the cube root, direction uniform on the sphere.
      const u = rand();
      const cosTheta = rand() * 2 - 1;
      const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
      const phi = rand() * Math.PI * 2;
      const r = p.boundsRadius * span * Math.cbrt(u);
      x = p.boundsCenter[0] + r * sinTheta * Math.cos(phi);
      y = p.boundsCenter[1] + r * cosTheta;
      z = p.boundsCenter[2] + r * sinTheta * Math.sin(phi);
    } else {
      x = p.boundsCenter[0] + (rand() * 2 - 1) * p.boundsHalf[0] * span;
      y = p.boundsCenter[1] + (rand() * 2 - 1) * p.boundsHalf[1] * span;
      z = p.boundsCenter[2] + (rand() * 2 - 1) * p.boundsHalf[2] * span;
    }
    const dirCos = (rand() * 2 - 1) * 0.4;
    const dirSin = Math.sqrt(Math.max(0, 1 - dirCos * dirCos));
    const yaw = rand() * Math.PI * 2;
    const speed = midSpeed * (0.85 + rand() * 0.3);
    const o = i * FLOCK_BOID_FLOATS;
    boids[o] = x;
    boids[o + 1] = y;
    boids[o + 2] = z;
    boids[o + 3] = rand() * Math.PI * 2;
    boids[o + 4] = Math.cos(yaw) * dirSin * speed;
    boids[o + 5] = dirCos * speed;
    boids[o + 6] = Math.sin(yaw) * dirSin * speed;
    boids[o + 7] = 0;
  }

  return {
    count: p.count,
    boids,
    debugData: new Float32Array(32),
    scratch: {
      next: new Float32Array(p.count * FLOCK_BOID_FLOATS),
      cellCounts: new Uint32Array(gridCells),
      cellOffsets: new Uint32Array(gridCells),
      cellCursor: new Uint32Array(gridCells),
      boidCell: new Uint32Array(p.count),
      sortedIdx: new Uint32Array(p.count),
      seen: new Uint32Array(27),
      gridCells,
    },
  };
}

/** How many equal steps no longer than `FLOCK_MAX_SUBSTEP` a `dt` splits into; throws for a `dt` out of range. */
export function flockSubsteps(dt: number): number {
  if (typeof dt !== 'number' || !Number.isFinite(dt) || dt < 0 || dt > FLOCK_MAX_STEP)
    throw flockError(`Flock step dt is ${String(dt)}; pass seconds from 0 to ${FLOCK_MAX_STEP}, and call step again for more.`);
  return dt === 0 ? 0 : Math.ceil(dt / FLOCK_MAX_SUBSTEP - 1e-9);
}

/**
 * Advances a `FlockSimulationState` by `dt` seconds (0 to 1, split into equal steps of at most 0.05 s) with the
 * WebGPU solver's model, steps and order: counting sort into hash buckets, 3 x 3 x 3 cell neighbourhood, the rules,
 * then integration. Ignores `paused`. Returns the number of steps run.
 */
export function stepFlockCPU(state: FlockSimulationState, options: GPUFlockOptions, dt: number): number {
  const n = flockSubsteps(dt);
  if (!n) return 0;
  const p = resolveFlockParams(options, state.count);
  const time = state.time ?? 0;
  const flow = p.flow ? sampleFlockFlow(p, time, (flowScratch ??= new Float32Array(FLOCK_FLOW_FLOATS))) : undefined;
  for (let s = 0; s < n; s++) substep(state, p, dt / n, flow);
  state.time = time + dt;
  return n;
}

let flowScratch: Float32Array | undefined;
const flowSample: FlowSample = { velocity: [0, 0, 0], density: 0, temperature: 0 };

/** A live body's vector as a finite triple. */
function bodyVec(v: ArrayLike<number> | undefined, name: string): FlockVec3 {
  if (!v || !(v.length >= 3)) throw flockError(`Flock ${name} must hold three numbers; pass a body with a position.`);
  return vec3([v[0]!, v[1]!, v[2]!], name);
}

/**
 * Samples `p.flow` at time `t` on the 4 x 4 x 4 lattice over the flock's bounds box (a sphere's enclosing box), into
 * `out` (`FLOCK_FLOW_FLOATS` floats, the uniform's layout): origin, spacing with an on flag, then the velocities with
 * x fastest. Without a flow it writes zeros (flag off). Returns `out`.
 */
export function sampleFlockFlow(p: ResolvedFlockParams, t: number, out: Float32Array): Float32Array {
  out.fill(0, 0, FLOCK_FLOW_FLOATS);
  if (!p.flow) return out;
  const half = p.boundsShape === 1 ? [p.boundsRadius, p.boundsRadius, p.boundsRadius] : p.boundsHalf;
  const lo = [0, 1, 2].map((a) => p.boundsCenter[a]! - half[a]!);
  const step = [0, 1, 2].map((a) => Math.max((2 * half[a]!) / 3, 1e-6));
  out.set([lo[0]!, lo[1]!, lo[2]!, 0, step[0]!, step[1]!, step[2]!, 1], 0);
  for (let k = 0; k < 64; k++) {
    const { velocity } = p.flow.sample(
      lo[0]! + (k & 3) * step[0]!,
      lo[1]! + ((k >> 2) & 3) * step[1]!,
      lo[2]! + (k >> 4) * step[2]!,
      t,
      flowSample,
    );
    for (let a = 0; a < 3; a++) {
      if (!Number.isFinite(velocity[a]))
        throw flockError('Flock flow sampled a non-finite velocity; return a finite velocity triple from sample.');
      out[8 + k * 4 + a] = velocity[a]!;
    }
  }
  return out;
}

/** The flow at (x, y, z), trilinear on a sampled lattice and held at its edge, as the WGSL `flowAt`. */
function flowAt(flow: Float32Array, x: number, y: number, z: number, out: number[]): void {
  const g = [x, y, z].map((v, a) => Math.min(3, Math.max(0, (v - flow[a]!) / flow[4 + a]!)));
  const c = g.map((v) => Math.min(2, Math.floor(v)));
  const t = g.map((v, a) => v - c[a]!);
  out[0] = out[1] = out[2] = 0;
  for (let k = 0; k < 8; k++) {
    const o = [k & 1, (k >> 1) & 1, k >> 2];
    const w = o.reduce((m, on, a) => m * (on ? t[a]! : 1 - t[a]!), 1);
    const at = 8 + 4 * (c[0]! + o[0]! + 4 * (c[1]! + o[1]!) + 16 * (c[2]! + o[2]!));
    for (let a = 0; a < 3; a++) out[a]! += flow[at + a]! * w;
  }
}

let rankScratch: Float64Array | undefined;
let rankIdScratch: Uint32Array | undefined;
const escapeOut = [0, 0, 0];

/**
 * StarDisplay, the 'high' tier of the bird presets: the starling model of H. Hildenbrandt, C. Carere and C. K.
 * Hemelrijk (2010, Behavioral Ecology 21, 1349-1359) with the social forces and speed control of its revision by C. K.
 * Hemelrijk and H. Hildenbrandt (2015, PLoS ONE 10, e0126913, S1 Equ. S5-S9 and Table S1), as accelerations: each
 * force in newtons over the 0.08 kg mass. The separation radius is the flock's `separationRadius`.
 */
const SD = /* @__PURE__ */ Object.freeze({
  /** Mass, kg. */
  mass: 0.08,
  /** Hard sphere of maximal separation, m. */
  hardSphere: 0.2,
  /**
   * Separation, heading alignment, cohesion and random weights, N (2015, Table S1). Separation (S7) pushes from the
   * single nearest neighbour by 1 - smootherstep of the distance from the hard sphere to the separation radius;
   * cohesion (S8) is wc |dbar|^2 times the mean of smootherstep times the unit directions, dbar (S5) the mean unit
   * direction to the neighbours outside the rear blind angle, so it is 0 deep inside the flock and wc at its rim;
   * alignment (S9) is wah times the mean of (heading_j - heading_i) over them.
   */
  ws: 1,
  wa: 2,
  wc: 1,
  wRandom: 0.01,
  /** Speed control relaxation time, s (2015, Table S1, Equ. S12). */
  tau: 10,
  /** Default drag and thrust at cruise speed, N (the lift at cruise speed is the weight). */
  drag0: 0.24,
  /** Roll rate toward the bank the turn needs, per second: StarDisplay's roll-in weight. */
  rollRate: 10,
  /** Rear blind angle of cohesion and alignment, 36 degrees (2015, Table S1): the cosine of half the 324 degree view. */
  cosHalfView: Math.cos(Math.PI - (36 * Math.PI) / 360),
  gravity: 9.81,
});

/**
 * The 'high' tier's predator rule (SchoolSolver's): a predator whose predicted closest approach within
 * `predictionSeconds` falls inside its radius is fled along the outward normal of that approach; the nearest wins.
 * Writes the escape direction to `out` and returns true when the boid flees.
 */
function predictedEscape(
  p: ResolvedFlockParams, i: number,
  px: number, py: number, pz: number, vx: number, vy: number, vz: number, out: number[],
): boolean {
  let nearest = Infinity;
  for (const pred of p.predators) {
    if ((pred.strength ?? 12) <= 0) continue;
    const pv = pred.velocity ?? [0, 0, 0];
    const dx = px - pred.position[0], dy = py - pred.position[1], dz = pz - pred.position[2];
    const qx = vx - pv[0], qy = vy - pv[1], qz = vz - pv[2];
    const q2 = qx * qx + qy * qy + qz * qz;
    const t = q2 > 0 ? Math.min(Math.max(-(dx * qx + dy * qy + dz * qz) / q2, 0), p.predictionSeconds) : 0;
    const cX = dx + qx * t, cY = dy + qy * t, cZ = dz + qz * t;
    const dist = Math.hypot(cX, cY, cZ);
    if (dist < (pred.radius ?? 6) && dist < nearest) {
      nearest = dist;
      if (dist > 0) {
        out[0] = cX / dist;
        out[1] = cY / dist;
        out[2] = cZ / dist;
      } else {
        // A head-on course has no outward normal: a fixed perpendicular, or a row axis when both are still.
        const [sx, sy, sz] = Math.abs(qx) > Math.abs(qy) ? [-qz, 0, qx] : [0, qz, -qy];
        const sl = Math.hypot(sx, sy, sz);
        if (sl > 0) {
          out[0] = sx / sl;
          out[1] = sy / sl;
          out[2] = sz / sl;
        } else {
          out[0] = i % 3 === 0 ? 1 : 0;
          out[1] = i % 3 === 1 ? 1 : 0;
          out[2] = i % 3 === 2 ? 1 : 0;
        }
      }
    }
  }
  return nearest < Infinity;
}

function substep(state: FlockSimulationState, p: ResolvedFlockParams, h: number, flow?: Float32Array): void {
  const drift = [0, 0, 0];
  const fieldGrad = [0, 0, 0];
  const { count, boids, debugData, scratch } = state;
  const { next, cellCounts, cellOffsets, cellCursor, boidCell, sortedIdx, seen, gridCells } = scratch;
  const mask = gridCells - 1;
  const cellSize = flockCellSize(p);
  // The cell index is taken in f32, as the GPU does, so both sort a boid into the same bucket.
  const invCell = Math.fround(1 / cellSize);
  const cellOf = (x: number) => Math.floor(Math.fround(Math.fround(x) * invCell));
  const neighR2 = p.neighborRadius * p.neighborRadius;
  const sepR = p.separationRadius;
  const K = p.maxNeighbors;
  // The high tier: StarDisplay for birds, SchoolSolver's zones for fish.
  const flight = p.fidelity === 'high' && p.preset !== 'fish';
  const zonal = p.fidelity === 'high' && !flight;
  // The fast tier sees any neighbour closer than half the separation radius; the fish high tier, as the physics school,
  // feels every neighbour inside its repulsion zone; StarDisplay's birds rank neighbours in every direction.
  const seeAll = flight ? Infinity : zonal ? sepR : sepR * 0.5;
  // The kept neighbours' squared distances and indices, nearest first; 128 is the most `maxNeighbors` takes.
  const rankD2 = (rankScratch ??= new Float64Array(128));
  const rankId = (rankIdScratch ??= new Uint32Array(128));
  const F = FLOCK_BOID_FLOATS;

  // 1. Hash each boid into its bucket and count the buckets.
  cellCounts.fill(0);
  for (let i = 0; i < count; i++) {
    const o = i * F;
    const b = hashCell(cellOf(boids[o]), cellOf(boids[o + 1]), cellOf(boids[o + 2]), mask);
    boidCell[i] = b;
    cellCounts[b]++;
  }
  // 2. Exclusive prefix sum: where each bucket starts.
  let running = 0;
  for (let c = 0; c < gridCells; c++) {
    cellOffsets[c] = running;
    cellCursor[c] = running;
    running += cellCounts[c];
  }
  // 3. Stable counting sort: a bucket lists its boids by ascending index, the order the GPU's rank pass gives.
  for (let i = 0; i < count; i++) sortedIdx[cellCursor[boidCell[i]]++] = i;

  const [bcx, bcy, bcz] = p.boundsCenter;
  const [bhx, bhy, bhz] = p.boundsHalf;
  const margin = Math.max(p.boundsMargin, 0.001);
  const twoPi = Math.PI * 2;
  const bankFactor = p.preset === 'fish' ? 0.25 : 1.0;

  // 4. Each boid: its 27 neighbouring cells (each bucket once), the rules, then integration.
  for (let i = 0; i < count; i++) {
    const o = i * F;
    const px = boids[o], py = boids[o + 1], pz = boids[o + 2], phase = boids[o + 3];
    const vx = boids[o + 4], vy = boids[o + 5], vz = boids[o + 6], bank = boids[o + 7];
    const speed = Math.hypot(vx, vy, vz);
    const fx = speed > 1e-5 ? vx / speed : 0;
    const fy = speed > 1e-5 ? vy / speed : 0;
    const fz = speed > 1e-5 ? vz / speed : 1;
    const cx = cellOf(px), cy = cellOf(py), cz = cellOf(pz);

    let sepX = 0, sepY = 0, sepZ = 0, sepCount = 0;
    let aliX = 0, aliY = 0, aliZ = 0;
    let cohX = 0, cohY = 0, cohZ = 0, neighCount = 0;
    let nSeen = 0;
    let kept = 0;
    let cenX = 0, cenY = 0, cenZ = 0, cenN = 0;

    // Topological neighbours (Ballerini et al. 2008): the K nearest a boid sees inside the neighbour radius, ranked by
    // distance and then index, a total order, so which boids steer it does not depend on the grid, the buckets or the
    // boid order. A boid sees a neighbour in its vision cone, or any neighbour closer than half the separation radius.
    for (let dz = -1; dz <= 1; dz++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const b = hashCell(cx + dx, cy + dy, cz + dz, mask);
          // Two of the 27 cells can share a bucket; its boids are counted once.
          let dup = false;
          for (let s = 0; s < nSeen; s++) if (seen[s] === b) dup = true;
          if (dup) continue;
          seen[nSeen++] = b;
          const start = cellOffsets[b];
          const lim = cellCounts[b];
          for (let k = 0; k < lim; k++) {
            const j = sortedIdx[start + k];
            if (j === i) continue;
            const jo = j * F;
            const ddx = boids[jo] - px, ddy = boids[jo + 1] - py, ddz = boids[jo + 2] - pz;
            const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
            if (d2 <= 1e-8 || d2 > neighR2) continue;
            const d = Math.sqrt(d2);
            // Centrality (Hemelrijk & Hildenbrandt 2011): the mean unit vector to every neighbour in the radius, all
            // directions. Summed in fixed point, 1/4096, so the sum is exact whatever order the grid lists the boids in.
            cenX += Math.floor((ddx / d) * 4096 + 0.5);
            cenY += Math.floor((ddy / d) * 4096 + 0.5);
            cenZ += Math.floor((ddz / d) * 4096 + 0.5);
            cenN++;
            const dotFwd = (ddx / d) * fx + (ddy / d) * fy + (ddz / d) * fz;
            if (dotFwd < p.cosHalfVision && d >= seeAll) continue;
            if (kept === K && !(d2 < rankD2[K - 1] || (d2 === rankD2[K - 1] && j < rankId[K - 1]))) continue;
            let at = kept === K ? K - 1 : kept++;
            while (at > 0 && (d2 < rankD2[at - 1] || (d2 === rankD2[at - 1] && j < rankId[at - 1]))) {
              rankD2[at] = rankD2[at - 1];
              rankId[at] = rankId[at - 1];
              at--;
            }
            rankD2[at] = d2;
            rankId[at] = j;
          }
        }

    // The rules over the kept neighbours, nearest first: the same sums whatever order the boids were found in.
    for (let r = 0; r < kept; r++) {
      const jo = rankId[r] * F;
      const ddx = boids[jo] - px, ddy = boids[jo + 1] - py, ddz = boids[jo + 2] - pz;
      const d = Math.sqrt(rankD2[r]);
      const dirX = ddx / d, dirY = ddy / d, dirZ = ddz / d;
      if (d < sepR) {
        const rep = (sepR - d) / (sepR * Math.max(d, 0.05));
        sepX -= dirX * rep;
        sepY -= dirY * rep;
        sepZ -= dirZ * rep;
        sepCount++;
      }
      if (dirX * fx + dirY * fy + dirZ * fz >= p.cosHalfVision) {
        aliX += boids[jo + 4];
        aliY += boids[jo + 5];
        aliZ += boids[jo + 6];
        cohX += boids[jo];
        cohY += boids[jo + 1];
        cohZ += boids[jo + 2];
        neighCount++;
      }
    }

    // Reynolds steering: desired velocity at max speed along each rule, minus the current velocity, times its weight.
    let sfX = 0, sfY = 0, sfZ = 0;
    let fleeing = false;
    if (flight) {
      // StarDisplay's social forces as revised in 2015 (Hemelrijk & Hildenbrandt, S1 Equ. S5-S9) over the kept
      // neighbours, per unit mass. s(d) is the smootherstep 6x^5 - 15x^4 + 10x^3 of x = (d - hard sphere) / (separation
      // radius - hard sphere), clamped to [0, 1]. Separation pushes from the single nearest neighbour by 1 - s(d), in any
      // direction. Over the neighbours outside the rear blind angle: cohesion wc C^2 times the mean of s(d) times the
      // unit directions, so the rim holds the flock and the interior is free; heading alignment wah times the mean of
      // (heading_j - heading_i). C is the centrality of Hildenbrandt et al. 2010 (Equ. 7): the length of the mean unit
      // vector to every neighbour, all directions, within N_G = {d <= 2 R_i}, R_i the farthest kept neighbour's distance
      // (capped at the neighbour radius); squared as the 2015 revision squares its |dbar|. Over the 2015 paper's own
      // |dbar| (the kept set only) a clump of 8 reads as a rim and leaves the flock (KB-FLOCK-HIGHSPLIT1).
      const sepSpan = Math.max(sepR - SD.hardSphere, 1e-6);
      let nCo = 0, aX = 0, aY = 0, aZ = 0, xX = 0, xY = 0, xZ = 0, gsX = 0, gsY = 0, gsZ = 0;
      for (let r = 0; r < kept; r++) {
        const jo = rankId[r] * F;
        const ddx = boids[jo] - px, ddy = boids[jo + 1] - py, ddz = boids[jo + 2] - pz;
        const d = Math.sqrt(rankD2[r]);
        const ux = ddx / d, uy = ddy / d, uz = ddz / d;
        const x = Math.min(1, Math.max(0, (d - SD.hardSphere) / sepSpan));
        const s = x * x * x * (x * (6 * x - 15) + 10);
        if (r === 0) {
          gsX = -ux * (1 - s);
          gsY = -uy * (1 - s);
          gsZ = -uz * (1 - s);
        }
        if (ux * fx + uy * fy + uz * fz >= SD.cosHalfView) {
          xX += ux * s;
          xY += uy * s;
          xZ += uz * s;
          const wx = boids[jo + 4], wy = boids[jo + 5], wz = boids[jo + 6];
          const w = Math.hypot(wx, wy, wz);
          if (w > 0) {
            aX += wx / w;
            aY += wy / w;
            aZ += wz / w;
          }
          nCo++;
        }
      }
      const ws = SD.ws / SD.mass;
      sfX = gsX * ws;
      sfY = gsY * ws;
      sfZ = gsZ * ws;
      if (nCo > 0) {
        // The N_G sum walks the buckets the neighbour search saw, in fixed point (1/4096), so it is exact in any order.
        const rg = Math.min(2 * Math.sqrt(rankD2[kept - 1]), p.neighborRadius), rg2 = rg * rg;
        let gX = 0, gY = 0, gZ = 0, gN = 0;
        for (let s = 0; s < nSeen; s++) {
          const start = cellOffsets[seen[s]], lim = cellCounts[seen[s]];
          for (let k = 0; k < lim; k++) {
            const j = sortedIdx[start + k];
            if (j === i) continue;
            const jo = j * F;
            const ex = boids[jo] - px, ey = boids[jo + 1] - py, ez = boids[jo + 2] - pz;
            const e2 = ex * ex + ey * ey + ez * ez;
            if (e2 <= 1e-8 || e2 > rg2) continue;
            const el = Math.sqrt(e2);
            gX += Math.floor((ex / el) * 4096 + 0.5);
            gY += Math.floor((ey / el) * 4096 + 0.5);
            gZ += Math.floor((ez / el) * 4096 + 0.5);
            gN++;
          }
        }
        const cen = gN ? Math.min(Math.hypot(gX, gY, gZ) / (4096 * gN), 1) : 0;
        const c = (cen * cen * SD.wc) / (SD.mass * nCo);
        const a = SD.wa / (SD.mass * nCo);
        sfX += xX * c + (aX - fx * nCo) * a;
        sfY += xY * c + (aY - fy * nCo) * a;
        sfZ += xZ * c + (aZ - fz * nCo) * a;
      }
      // Speed control back to the cruise speed over tau, along the heading.
      const sc = (p.cruiseSpeed - speed) / SD.tau;
      sfX += fx * sc;
      sfY += fy * sc;
      sfZ += fz * sc;
      // A small random force, a seeded unit vector drawn from the boid's index and its position's f32 bits, so it is
      // new each step and the same on every replay and on the GPU.
      const h1 = pcgHash((p.seedHash ^ Math.imul(i, 0x9e3779b9) ^ f32Bits(px)) >>> 0);
      const h2 = pcgHash((h1 ^ f32Bits(pz)) >>> 0);
      const rz = (h1 / 4294967296) * 2 - 1, rphi = (h2 / 4294967296) * twoPi, rr = Math.sqrt(Math.max(0, 1 - rz * rz));
      const wr = SD.wRandom / SD.mass;
      sfX += rr * Math.cos(rphi) * wr;
      sfY += rz * wr;
      sfZ += rr * Math.sin(rphi) * wr;
      if (predictedEscape(p, i, px, py, pz, vx, vy, vz, escapeOut)) {
        fleeing = true;
        sfX += escapeOut[0]! * p.maxForce;
        sfY += escapeOut[1]! * p.maxForce;
        sfZ += escapeOut[2]! * p.maxForce;
      }
    } else if (zonal) {
      // The high tier: SchoolSolver's rule (@margoengine/physics/schooling), the zones of Couzin et al. (2002) over the
      // kept neighbours. A neighbour inside the repulsion zone (separationRadius) repels first; else a predator whose
      // predicted closest approach within predictionSeconds falls inside its radius is fled; else the direction is
      // unit(alignment) + unit(attraction), alignment from the neighbours inside orientationRadius. The boid then
      // steers to cruiseSpeed along that direction over responseSeconds.
      let rX = 0, rY = 0, rZ = 0, oX = 0, oY = 0, oZ = 0, tX = 0, tY = 0, tZ = 0;
      let repelling = false;
      for (let r = 0; r < kept; r++) {
        const jo = rankId[r] * F;
        const d = Math.sqrt(rankD2[r]);
        const ux = (boids[jo] - px) / d, uy = (boids[jo + 1] - py) / d, uz = (boids[jo + 2] - pz) / d;
        if (d < sepR) {
          repelling = true;
          rX -= ux;
          rY -= uy;
          rZ -= uz;
        } else if (ux * fx + uy * fy + uz * fz >= p.cosHalfVision) {
          if (d <= p.orientationRadius) {
            const wx = boids[jo + 4], wy = boids[jo + 5], wz = boids[jo + 6];
            const w = Math.hypot(wx, wy, wz);
            if (w > 0) {
              oX += wx / w;
              oY += wy / w;
              oZ += wz / w;
            }
          } else {
            tX += ux;
            tY += uy;
            tZ += uz;
          }
        }
      }
      let gX = fx, gY = fy, gZ = fz;
      if (repelling) {
        const l = Math.hypot(rX, rY, rZ);
        if (l > 0) {
          gX = rX / l;
          gY = rY / l;
          gZ = rZ / l;
        }
      } else {
        if (predictedEscape(p, i, px, py, pz, vx, vy, vz, escapeOut)) {
          fleeing = true;
          gX = escapeOut[0]!;
          gY = escapeOut[1]!;
          gZ = escapeOut[2]!;
        } else {
          const ol = Math.hypot(oX, oY, oZ), tl = Math.hypot(tX, tY, tZ);
          const sX = (ol > 0 ? oX / ol : 0) + (tl > 0 ? tX / tl : 0);
          const sY = (ol > 0 ? oY / ol : 0) + (tl > 0 ? tY / tl : 0);
          const sZ = (ol > 0 ? oZ / ol : 0) + (tl > 0 ? tZ / tl : 0);
          const sl = Math.hypot(sX, sY, sZ);
          if (sl > 0) {
            gX = sX / sl;
            gY = sY / sl;
            gZ = sZ / sl;
          }
        }
      }
      const s = 1 / p.responseSeconds;
      sfX = (gX * p.cruiseSpeed - vx) * s;
      sfY = (gY * p.cruiseSpeed - vy) * s;
      sfZ = (gZ * p.cruiseSpeed - vz) * s;
    } else if (sepCount > 0 && p.separation > 0) {
      const sl = Math.hypot(sepX, sepY, sepZ);
      if (sl > 1e-5) {
        const s = p.maxSpeed / sl;
        sfX = (sepX * s - vx) * p.separation;
        sfY = (sepY * s - vy) * p.separation;
        sfZ = (sepZ * s - vz) * p.separation;
      }
    }
    let afX = 0, afY = 0, afZ = 0, cfX = 0, cfY = 0, cfZ = 0;
    if (!zonal && !flight && neighCount > 0) {
      if (p.alignment > 0) {
        const al = Math.hypot(aliX, aliY, aliZ);
        if (al > 1e-5) {
          const s = p.maxSpeed / al;
          afX = (aliX * s - vx) * p.alignment;
          afY = (aliY * s - vy) * p.alignment;
          afZ = (aliZ * s - vz) * p.alignment;
        }
      }
      if (p.cohesion > 0) {
        const tx = cohX / neighCount - px, ty = cohY / neighCount - py, tz = cohZ / neighCount - pz;
        const cl = Math.hypot(tx, ty, tz);
        if (cl > 1e-5) {
          // Cohesion scales with centrality, 0 deep inside the flock and 1 at its rim, as in StarDisplay (Hildenbrandt,
          // Carere & Hemelrijk 2010): the rim holds the flock together, and the interior does not clump into crystals
          // of maxNeighbors + 1 that drift apart.
          const centrality = Math.min(Math.hypot(cenX, cenY, cenZ) / (4096 * cenN), 1);
          const s = p.maxSpeed / cl;
          cfX = (tx * s - vx) * p.cohesion * centrality;
          cfY = (ty * s - vy) * p.cohesion * centrality;
          cfZ = (tz * s - vz) * p.cohesion * centrality;
        }
      }
    }

    let attX = 0, attY = 0, attZ = 0;
    for (const att of p.attractors) {
      const str = att.strength ?? 2.5;
      if (str <= 0) continue;
      const rad = att.radius ?? 0;
      const dx = att.position[0] - px, dy = att.position[1] - py, dz = att.position[2] - pz;
      const d = Math.hypot(dx, dy, dz);
      if (d > 1e-4 && (rad <= 0 || d < rad)) {
        const falloff = rad > 0 ? 1 - d / rad : 1;
        const s = p.maxSpeed / d;
        attX += (dx * s - vx) * str * falloff;
        attY += (dy * s - vy) * str * falloff;
        attZ += (dz * s - vz) * str * falloff;
      }
    }

    // Predators push straight away, harder the closer they are: strength (1 + 2 u^2), u = 1 - d / radius.
    let pfX = 0, pfY = 0, pfZ = 0;
    if (!zonal && !flight) for (const pred of p.predators) {
      const str = pred.strength ?? 12;
      const rad = pred.radius ?? 6;
      if (str <= 0) continue;
      const dx = px - pred.position[0], dy = py - pred.position[1], dz = pz - pred.position[2];
      const d = Math.hypot(dx, dy, dz);
      if (d < rad && d > 1e-5) {
        const u = 1 - d / rad;
        const mag = (str * (1 + 2 * u * u)) / d;
        pfX += dx * mag;
        pfY += dy * mag;
        pfZ += dz * mag;
        fleeing = true;
      }
    }

    let obsX = 0, obsY = 0, obsZ = 0;
    let dodging = false;
    const obsMargin = Math.max(margin * 0.6, sepR);
    for (const obs of p.obstacles) {
      const str = obs.strength ?? 8;
      const avoidR = obs.radius + obsMargin;
      const dx = px - obs.position[0], dy = py - obs.position[1], dz = pz - obs.position[2];
      const d = Math.hypot(dx, dy, dz);
      if (d < avoidR && d > 1e-5) {
        const t = 1 - d / avoidR;
        const mag = (str * t * t * p.maxForce) / d;
        obsX += dx * mag;
        obsY += dy * mag;
        obsZ += dz * mag;
        dodging = true;
      }
    }
    // A field obstacle pushes along its outward gradient within its margin of the surface, strength (1 - s / margin)^2
    // of maxForce, full strength at and inside the surface.
    for (const f of p.fields) {
      const s = sampleFlockField(f, px, py, pz, fieldGrad);
      const m = f.margin > 0 ? f.margin : obsMargin;
      if (s < m) {
        const t = Math.min(1, 1 - s / m);
        const mag = f.strength * t * t * p.maxForce;
        obsX += fieldGrad[0]! * mag;
        obsY += fieldGrad[1]! * mag;
        obsZ += fieldGrad[2]! * mag;
        dodging = true;
      }
    }

    // Containment: a push that grows with the square of the depth into the margin, capped at twice the margin.
    let bndX = 0, bndY = 0, bndZ = 0;
    const bndScale = p.boundsStrength * p.maxForce;
    if (p.boundsShape === 1) {
      const dx = px - bcx, dy = py - bcy, dz = pz - bcz;
      const d = Math.hypot(dx, dy, dz);
      const inner = Math.max(0, p.boundsRadius - margin);
      if (d > inner && d > 1e-5) {
        const t = Math.min(2, (d - inner) / margin);
        const push = (t * t * bndScale) / d;
        bndX = -dx * push;
        bndY = -dy * push;
        bndZ = -dz * push;
      }
    } else {
      const wall = (r: number, half: number): number => {
        const inner = Math.max(0, half - margin);
        if (r > inner) return -(Math.min(2, (r - inner) / margin) ** 2) * bndScale;
        if (r < -inner) return Math.min(2, (-inner - r) / margin) ** 2 * bndScale;
        return 0;
      };
      bndX = wall(px - bcx, bhx);
      bndY = wall(py - bcy, bhy);
      bndZ = wall(pz - bcz, bhz);
    }

    // Wander: the boid's own seeded direction, a fraction of maxForce.
    let wanX = 0, wanY = 0, wanZ = 0;
    if (p.wander > 0) {
      flockWanderAt(p, i, px, py, pz, wanderOut);
      const s = p.wander * p.maxForce;
      wanX = wanderOut[0]! * s;
      wanY = wanderOut[1]! * s;
      wanZ = wanderOut[2]! * s;
    }

    // Path following: predicted off the tube, seek a point further along the path, as an attractor does.
    if (p.path) {
      const T = p.path.predictSeconds;
      if (flockPathTarget(p.path, px + vx * T, py + vy * T, pz + vz * T, pathOut)) {
        const dx = pathOut[0]! - px, dy = pathOut[1]! - py, dz = pathOut[2]! - pz;
        const d = Math.hypot(dx, dy, dz);
        if (d > 1e-4) {
          const s = p.maxSpeed / d;
          attX += (dx * s - vx) * p.path.strength;
          attY += (dy * s - vy) * p.path.strength;
          attZ += (dz * s - vz) * p.path.strength;
        }
      }
    }

    // The flock's own rules share maxForce; fleeing and dodging may add up to 2.5 times it.
    let accX = sfX + afX + cfX + attX + wanX + bndX;
    let accY = sfY + afY + cfY + attY + wanY + bndY;
    let accZ = sfZ + afZ + cfZ + attZ + wanZ + bndZ;
    const baseLen = Math.hypot(accX, accY, accZ);
    if (!flight && baseLen > p.maxForce) {
      const s = p.maxForce / baseLen;
      accX *= s;
      accY *= s;
      accZ *= s;
    }
    accX += pfX + obsX;
    accY += pfY + obsY;
    accZ += pfZ + obsZ;
    const totalCap = fleeing || dodging ? p.maxForce * 2.5 : p.maxForce;
    const totalLen = Math.hypot(accX, accY, accZ);
    if (!flight && totalLen > totalCap) {
      const s = totalCap / totalLen;
      accX *= s;
      accY *= s;
      accZ *= s;
    }

    // Turning is limited to maxTurnAccel across the heading (twice that when fleeing or dodging); StarDisplay's birds
    // are limited by their wings instead.
    const aPar = accX * fx + accY * fy + accZ * fz;
    let latX = accX - fx * aPar, latY = accY - fy * aPar, latZ = accZ - fz * aPar;
    const latLen = Math.hypot(latX, latY, latZ);
    const turnCap = fleeing || dodging ? p.maxTurnAccel * 2.0 : p.maxTurnAccel;
    if (!flight && latLen > turnCap) {
      const s = turnCap / latLen;
      latX *= s;
      latY *= s;
      latZ *= s;
    }
    accX = fx * aPar + latX;
    accY = fy * aPar + latY;
    accZ = fz * aPar + latZ;

    // StarDisplay's flight (Hildenbrandt et al. 2010): lift of its weight at cruise speed, growing with the speed
    // squared, acts along the bird's banked up vector, thrust and drag along its heading, gravity down. Banking trades
    // lift for the turn, so a turning bird sinks for a moment.
    let flightBank = 0;
    if (flight) {
      let rx = fz, rz = -fx;
      const rl = Math.hypot(rx, rz);
      if (rl > 1e-4) {
        rx /= rl;
        rz /= rl;
      } else {
        rx = 1;
        rz = 0;
      }
      // Level up: world up less its part along the heading; right is horizontal, so right x heading is up.
      let ux = -fy * fx, uy = 1 - fy * fy, uz = -fy * fz;
      const ul = Math.hypot(ux, uy, uz);
      if (ul > 1e-4) {
        ux /= ul;
        uy /= ul;
        uz /= ul;
      } else {
        ux = 0;
        uy = 0;
        uz = 1;
      }
      // A bird has no side thrust: the sideways part of its steering turns it only through the bank. It rolls toward
      // the angle whose lift gives that sideways pull (a coordinated turn), at rollRate, and the rest of the steering
      // acts directly.
      const q = (speed / p.cruiseSpeed) ** 2;
      const lift = SD.gravity * q;
      const side = accX * rx + accZ * rz;
      accX -= side * rx;
      accZ -= side * rz;
      const want = Math.max(-1.4, Math.min(1.4, Math.atan2(-side, Math.max(lift, 1e-3))));
      flightBank = bank + (want - bank) * Math.min(1, SD.rollRate * h);
      const cb = Math.cos(flightBank), sb = Math.sin(flightBank);
      const thrust = (SD.drag0 * (1 - q)) / SD.mass;
      accX += (cb * ux - sb * rx) * lift + fx * thrust;
      accY += cb * uy * lift + fy * thrust - SD.gravity;
      accZ += (cb * uz - sb * rz) * lift + fz * thrust;
    }

    // Semi-implicit Euler: velocity first, clamped to [minSpeed, maxSpeed] (1.35 times max when fleeing), then position.
    let nvx = vx + accX * h, nvy = vy + accY * h, nvz = vz + accZ * h;
    let nSpd = Math.hypot(nvx, nvy, nvz);
    const hiSpeed = fleeing ? p.maxSpeed * 1.35 : p.maxSpeed;
    if (nSpd < 1e-5) {
      nvx = fx * p.minSpeed;
      nvy = fy * p.minSpeed;
      nvz = fz * p.minSpeed;
      nSpd = p.minSpeed;
    } else if (nSpd < p.minSpeed || nSpd > hiSpeed) {
      const target = nSpd < p.minSpeed ? p.minSpeed : hiSpeed;
      const s = target / nSpd;
      nvx *= s;
      nvy *= s;
      nvz *= s;
      nSpd = target;
    }
    // The boid moves by its velocity through the medium plus the medium's own.
    if (flow) flowAt(flow, px, py, pz, drift);
    let npx = px + (nvx + drift[0]!) * h, npy = py + (nvy + drift[1]!) * h, npz = pz + (nvz + drift[2]!) * h;

    // A boid inside an obstacle is put back on its surface and bounces off it.
    for (const obs of p.obstacles) {
      const dx = npx - obs.position[0], dy = npy - obs.position[1], dz = npz - obs.position[2];
      const d = Math.hypot(dx, dy, dz);
      const minD = obs.radius + p.scale * 0.35;
      if (d < minD) {
        const nx = d > 1e-5 ? dx / d : 0;
        const ny = d > 1e-5 ? dy / d : 1;
        const nz = d > 1e-5 ? dz / d : 0;
        npx = obs.position[0] + nx * minD;
        npy = obs.position[1] + ny * minD;
        npz = obs.position[2] + nz * minD;
        const vn = nvx * nx + nvy * ny + nvz * nz;
        if (vn < 0) {
          nvx -= 1.5 * vn * nx;
          nvy -= 1.5 * vn * ny;
          nvz -= 1.5 * vn * nz;
        }
      }
    }
    // And off a field obstacle: up to three steps along the gradient to the boid's radius from the surface (one is exact
    // on a plane or a sphere), then the same bounce.
    for (const f of p.fields) {
      const minD = p.scale * 0.35;
      let s = sampleFlockField(f, npx, npy, npz, fieldGrad);
      if (s >= minD) continue;
      const nx = fieldGrad[0]!, ny = fieldGrad[1]!, nz = fieldGrad[2]!;
      for (let it = 0; it < 3 && s < minD; it++) {
        npx += fieldGrad[0]! * (minD - s);
        npy += fieldGrad[1]! * (minD - s);
        npz += fieldGrad[2]! * (minD - s);
        s = sampleFlockField(f, npx, npy, npz, fieldGrad);
      }
      const vn = nvx * nx + nvy * ny + nvz * nz;
      if (vn < 0) {
        nvx -= 1.5 * vn * nx;
        nvy -= 1.5 * vn * ny;
        nvz -= 1.5 * vn * nz;
      }
    }

    // A boid past the bounds is put back on them and bounces.
    if (p.boundsShape === 1) {
      const dx = npx - bcx, dy = npy - bcy, dz = npz - bcz;
      const d = Math.hypot(dx, dy, dz);
      if (d > p.boundsRadius) {
        const nx = dx / d, ny = dy / d, nz = dz / d;
        npx = bcx + nx * p.boundsRadius;
        npy = bcy + ny * p.boundsRadius;
        npz = bcz + nz * p.boundsRadius;
        const vn = nvx * nx + nvy * ny + nvz * nz;
        if (vn > 0) {
          nvx -= 1.5 * vn * nx;
          nvy -= 1.5 * vn * ny;
          nvz -= 1.5 * vn * nz;
        }
      }
    } else {
      if (npx > bcx + bhx) { npx = bcx + bhx; if (nvx > 0) nvx = -nvx * 0.6; }
      else if (npx < bcx - bhx) { npx = bcx - bhx; if (nvx < 0) nvx = -nvx * 0.6; }
      if (npy > bcy + bhy) { npy = bcy + bhy; if (nvy > 0) nvy = -nvy * 0.6; }
      else if (npy < bcy - bhy) { npy = bcy - bhy; if (nvy < 0) nvy = -nvy * 0.6; }
      if (npz > bcz + bhz) { npz = bcz + bhz; if (nvz > 0) nvz = -nvz * 0.6; }
      else if (npz < bcz - bhz) { npz = bcz - bhz; if (nvz < 0) nvz = -nvz * 0.6; }
    }

    // Bank into the turn (eased at 6 per second) and advance the flap phase faster at higher speed.
    const invSpd = 1 / Math.max(Math.hypot(nvx, nvy, nvz), 1e-5);
    const nfx = nvx * invSpd, nfz = nvz * invSpd;
    let rx = nfz, rz = -nfx;
    const rl = Math.hypot(rx, rz);
    if (rl > 1e-4) {
      rx /= rl;
      rz /= rl;
    } else {
      rx = 1;
      rz = 0;
    }
    const latDotRight = latX * rx + latZ * rz;
    const targetBank = Math.max(-1.1, Math.min(1.1, -latDotRight * p.bankStrength * bankFactor * 0.12));
    const newBank = bank + (targetBank - bank) * Math.min(1, h * 6.0);
    const speedRatio = Math.max(0, Math.min(1, (nSpd - p.minSpeed) / Math.max(p.maxSpeed - p.minSpeed, 1e-3)));
    const rawPhase = phase + h * p.flapFrequency * (0.75 + 0.55 * speedRatio) * twoPi;
    const newPhase = rawPhase - Math.floor(rawPhase / twoPi) * twoPi;

    next[o] = npx;
    next[o + 1] = npy;
    next[o + 2] = npz;
    next[o + 3] = newPhase;
    next[o + 4] = nvx;
    next[o + 5] = nvy;
    next[o + 6] = nvz;
    next[o + 7] = flight ? flightBank : newBank;

    if (i === p.debug.selectedIndex) {
      debugData.set([npx, npy, npz, newBank, nvx, nvy, nvz, neighCount, sfX, sfY, sfZ, sepCount], 0);
      debugData.set([afX, afY, afZ, 0, cfX, cfY, cfZ, 0, pfX, pfY, pfZ, 0, cx, cy, cz, cellSize, 0, 0, 0, 1], 12);
    }
  }
  boids.set(next);
}
