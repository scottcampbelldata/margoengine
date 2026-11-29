// The MLS-MPM liquid of GPULiquid (`@margoengine/water/liquid`): options, the particle layout and the CPU twin that runs
// the same five passes as the WGSL (liquid-mpm-shaders.ts), in f64 with the GPU's fixed-point sums. The WebGL2 layer steps
// the liquid with it, and the tests check the method against it. Method: the moving least squares material point method
// (Hu et al. 2018) with APIC transfers (Jiang et al. 2015), density from the grid and the Tait equation of state (Becker and
// Teschner 2007), quadratic B-spline weights (Steffen et al. 2008); the accurate profile replaces the Tait pressure with a
// pressure projection (Chorin 1968) on a staggered grid (Harlow and Welch 1965) with a ghost-fluid free surface (Gibou
// et al. 2002), solved by preconditioned conjugate gradients. Sources: docs/clean-room.md, "GPU particle liquid".
import { fault } from '../../shared/errors.js';

/** A world-space vector [x, y, z]. */
export type LiquidVec3 = readonly [number, number, number];

/**
 * Floats per particle record: position (0..2), density over rest density (3), velocity (4..6), liquid index (7), the
 * APIC matrix C row by row (8..16) and the particle's linear RGB colour (17..19).
 */
export const LIQUID_PARTICLE_FLOATS = 20;
/** Offset of a particle's colour in its record. */
export const LIQUID_COLOR_OFFSET = 17;
/**
 * Words per grid node: while particles scatter, the fixed-point sums of weight, mass, momentum (3) and colour (3); after
 * the grid update the node's velocity (3), mass and weight as f32 bits, the colour sums kept.
 */
export const LIQUID_GRID_STRIDE = 8;
/** Most liquids one GPULiquid holds. */
export const MAX_LIQUIDS = 4;
/** Most emitters and most drains one GPULiquid takes. */
export const MAX_LIQUID_EMITTERS = 4;
/** The golden angle in radians, which spreads an emitter's particles over its nozzle (Vogel 1979). */
export const LIQUID_GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** A nozzle that adds particles while it runs: a disc facing along `velocity`. */
export interface LiquidEmitter {
  /** Centre of the nozzle in world units, inside the container. */
  position: LiquidVec3;
  /** Velocity of the jet in m/s; the nozzle faces along it. Default [0, -1, 0]. */
  velocity?: LiquidVec3;
  /** Nozzle radius in world units, > 0. Default two particle spacings. */
  radius?: number;
  /**
   * Particles a second, 0 to 10,000,000. Default the jet's flow at rest density, |velocity| * pi radius² over a particle's
   * volume.
   */
  rate?: number;
  /** Index of the liquid it pours, in `liquids`. Default 0. */
  liquid?: number;
  /** Runs while true. Default true. */
  enabled?: boolean;
}

/** A region that removes every particle that enters it. */
export interface LiquidDrain {
  /** `'box'` (uses `halfExtents`) or `'sphere'` (uses `radius`). */
  shape: 'box' | 'sphere';
  /** Centre in world units. */
  position: LiquidVec3;
  /** Box half size per axis, each > 0. Default [0.05, 0.05, 0.05]. */
  halfExtents?: LiquidVec3;
  /** Sphere radius, > 0. Default 0.05. */
  radius?: number;
  /** Removes while true. Default true. */
  enabled?: boolean;
}

/** A checked emitter. */
export interface ResolvedEmitter {
  position: LiquidVec3;
  velocity: LiquidVec3;
  radius: number;
  rate: number;
  liquid: number;
  enabled: boolean;
  /** Unit vectors across the nozzle. */
  u: LiquidVec3;
  w: LiquidVec3;
  /** Particles on the nozzle's spiral before it repeats: its area over a particle spacing squared. */
  ring: number;
}

/** A checked drain: 0 box, 1 sphere, its half size (or radius in x). */
export interface ResolvedDrain {
  kind: 0 | 1;
  position: LiquidVec3;
  half: LiquidVec3;
  enabled: boolean;
}
/** Most particles one GPULiquid holds. */
export const MAX_GPU_LIQUID_PARTICLES = 1_048_576;
/** Most grid nodes one GPULiquid holds (64 MiB of grid). */
export const MAX_GPU_LIQUID_NODES = 4_194_304;
/** Most colliders one GPULiquid takes. */
export const MAX_LIQUID_COLLIDERS = 8;
/** The Tait exponent of the equation of state (Becker and Teschner 2007, water). */
export const LIQUID_GAMMA = 7;
/** Fixed-point scale of the grid's mass and momentum sums: integer sums do not depend on the order of the adds. */
export const LIQUID_FIXED = 65_536;
/** Fixed-point scale of the collider impulse sums. */
export const LIQUID_FORCE_FIXED = 1_024;
/** Grid nodes of padding outside each container face. */
export const LIQUID_PAD = 2;
/** Courant number of one substep against the speed of sound. */
export const LIQUID_CFL = 0.4;
/** Courant number of one substep of the accurate profile against the flow's speed. */
export const LIQUID_FLOW_CFL = 0.5;
/** Share of a cell's density above rest the accurate profile's pressure solve removes in a substep. */
export const LIQUID_VOLUME_RATE = 0.5;
/** A cell is liquid in the accurate profile's pressure solve when its density is at least this share of rest density. */
export const LIQUID_FLUID_SHARE = 0.5;
/** Density ratio the pressure is computed at most from, so the fixed-point sums cannot overflow. */
export const LIQUID_MAX_RATIO = 3;
/** Collider shapes as the WGSL numbers them. */
export const LIQUID_COLLIDER_KINDS = { sphere: 0, box: 1, capsule: 2, plane: 3, mesh: 4 } as const;
/** Most distance samples all of one liquid's mesh colliders hold together (eight fields of 64³). */
export const MAX_LIQUID_MESH_SAMPLES = 8 * 64 ** 3;
/** Most triangle-sample pairs one {@link bakeLiquidMesh} call works through, which bounds its time. */
export const MAX_LIQUID_MESH_WORK = 2 ** 30;

/** An axis-aligned box in world units. */
export interface LiquidBox {
  /** Lowest corner. */
  min: LiquidVec3;
  /** Highest corner; above `min` on every axis. */
  max: LiquidVec3;
}

/** The pointer, a stirring stick: grid nodes within `radius` take on its velocity. */
export interface LiquidPointer {
  /** World position, inside or near the container. */
  position: LiquidVec3;
  /** World velocity in m/s. Default: from the change of `position` between frames (zero for `step()` and the CPU twin). */
  velocity?: LiquidVec3;
  /** Reach in world units, > 0. Default 0.1 times the container's longest side. */
  radius?: number;
  /** How fast the liquid takes on the pointer's velocity at its centre, 1/s, 0..10000. Default 40. */
  strength?: number;
}

/**
 * A signed distance field of a triangle mesh in its own frame, made by {@link bakeLiquidMesh}: `resolution`³ samples on a
 * lattice spanning `center ± half`, negative inside the mesh.
 */
export interface LiquidMeshShape {
  /** Samples per axis, integer 2..64. */
  readonly resolution: number;
  /** Centre of the sampled box in the mesh's frame. */
  readonly center: LiquidVec3;
  /** Half size of the sampled box per axis, each > 0. */
  readonly half: LiquidVec3;
  /** resolution³ signed distances in world units, x fastest. */
  readonly distances: Float32Array;
}

/** A rigid body the liquid flows round: it pushes the liquid, and `GPULiquid.forces` reports what the liquid pushes back. */
export interface LiquidCollider {
  /**
   * `'sphere'` (uses `radius`), `'box'` (`halfExtents`, `rotation`), `'capsule'` (`radius`, `halfHeight` along its local
   * y, `rotation`), `'plane'` (the half space behind `position` across `normal`; the liquid stays on the normal's side)
   * or `'mesh'` (`mesh` from {@link bakeLiquidMesh}, `rotation`).
   */
  shape: 'sphere' | 'box' | 'capsule' | 'plane' | 'mesh';
  /** Centre in world units: a point on a plane, the origin of a mesh's frame. */
  position: LiquidVec3;
  /** Sphere or capsule radius, > 0. Default 0.1. */
  radius?: number;
  /** Box half size per axis, each > 0. Default [0.1, 0.1, 0.1]. */
  halfExtents?: LiquidVec3;
  /** Capsule: half the length of its axis segment along its local y, >= 0. Default 0.1. */
  halfHeight?: number;
  /** Plane normal, pointing to the liquid's side; any length above 0. Default [0, 1, 0]. */
  normal?: LiquidVec3;
  /** Mesh: its distance field from {@link bakeLiquidMesh}. Required for `'mesh'`. */
  mesh?: LiquidMeshShape;
  /** Box, capsule or mesh orientation, a unit quaternion [x, y, z, w]. Default [0, 0, 0, 1]. */
  rotation?: readonly [number, number, number, number];
  /** Linear velocity in m/s. Default zero. */
  velocity?: LiquidVec3;
  /** Angular velocity in rad/s about the centre. Default zero. */
  angularVelocity?: LiquidVec3;
  /** Coulomb friction of the liquid on the surface, 0 (slip) to 10. Default 0.2. */
  friction?: number;
}

/** Debug view: particles coloured by speed or density, the grid, the container, colliders and the pointer. */
export interface LiquidDebugOptions {
  /** Turns the view on. Default false. */
  enabled?: boolean;
  /**
   * Colour particles by `'speed'`, `'density'` or their own `'color'` (each liquid's, as it mixes), or `'off'` to keep the
   * liquid surface. Default `'speed'`.
   */
  particles?: 'speed' | 'density' | 'color' | 'off';
  /** Speed drawn at the top of the colour ramp, m/s, > 0. Default the speed of a fall through the container's height. */
  speedScale?: number;
  /** Draws the grid on the container's floor and back wall. Default true. */
  grid?: boolean;
  /** Draws the container's edges. Default true. */
  container?: boolean;
  /** Draws the colliders and the pointer. Default true. */
  colliders?: boolean;
}

/**
 * Options of {@link GPULiquid}; every field but `count`, `capacity`, `box`, `fill`, `liquids`, `resolution`, `seed` and
 * `surface` can change live.
 */
export interface GPULiquidOptions {
  /** Particles at the start, integer 1..1,048,576. Default 65,536. */
  count?: number;
  /** Most particles at once, room for what the emitters add, integer count..1,048,576. Default `count`. */
  capacity?: number;
  /** Up to 4 nozzles that add particles while they run. Default none. */
  emitters?: readonly LiquidEmitter[];
  /** Up to 4 regions that remove the particles that enter them. Default none. */
  drains?: readonly LiquidDrain[];
  /** The container: its walls hold the liquid (see `walls`). Default { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] }. */
  box?: LiquidBox;
  /**
   * The container's walls: `'smooth'` walls are no-slip, a smooth solid wall under the liquid's own `viscosity`, resolved
   * by a wall function (the viscous sublayer and the log law of Launder and Spalding 1974) since a grid cell is far
   * thicker than the boundary layer, so liquid running along a wall or floor slows as it does on glass or acrylic;
   * `'slip'` walls hold only the liquid's motion into them (free slip: a symmetry plane, for a slice of a wider channel).
   * One value for every wall, or one per axis `[x, y, z]` for both walls across it. Default `'smooth'`.
   */
  walls?: LiquidWall | readonly [LiquidWall, LiquidWall, LiquidWall];
  /**
   * Where the particles start, a box inside the container filled on a jittered lattice from the floor up; the particles'
   * packing there is the rest density. Default the left 40% of the container, 60% of its height, its full depth.
   */
  fill?: LiquidBox;
  /** Grid cells along the container's longest side, integer 8..256. Default: two particle spacings per cell. */
  resolution?: number;
  /** Gravity in m/s². Default [0, -9.81, 0]. */
  gravity?: LiquidVec3;
  /** Liquid density in kg/m³, for `forces`. Default 1000 (water). */
  density?: number;
  /**
   * Up to 4 liquids, each with its own start box, density, viscosity and colour; they share the container, the grid and
   * the speed of sound, and `count` is split between them by the volume of their boxes. A heavier liquid sinks through a
   * lighter one. Default one liquid from `fill`, `density` and `viscosity`.
   */
  liquids?: readonly LiquidKindOptions[];
  /**
   * How fast neighbouring particles' colours blend, 1/s, 0 to 1000: each particle's colour relaxes towards the mean
   * colour of the liquid round it at this rate, so a dye spreads where the liquid stirs. 0 keeps every colour. Default 0.
   */
  mixing?: number;
  /** Speed of sound in m/s, 0.05..1000; higher is stiffer and takes more substeps. Default 2 * sqrt(|g| * box height). */
  speedOfSound?: number;
  /** Kinematic viscosity in m²/s, 0 up to cellSize² / (8 * substep). Default 0.0005. */
  viscosity?: number;
  /**
   * Surface tension in N/m (water 0.072), from 0 up to the explicit limit density * cellSize³ / (2 pi substep²), by the
   * continuum surface force on the grid in its conservative form. It pulls the free surface tight: drops round up, jets break into beads, the
   * pressure inside a drop of radius R is 2 sigma / R. At a tank's grid scale water's own value is too small to see; raise
   * it to see the scale the grid resolves. Adds one compute pass a substep. Default 0.
   */
  surfaceTension?: number;
  /**
   * Adhesion of the liquid to the container's walls and the colliders: the acceleration in m/s² that pulls liquid
   * towards a surface, in full within one cell of it and fading to nothing at two, 0 to 1000. Above gravity a film
   * clings to the ceiling and wets the walls; a collider takes the opposite pull. Default 0.
   */
  adhesion?: number;
  /** Most substeps one frame takes, integer 1..256; a frame that needs more runs in slow motion. Default 32. */
  maxSubsteps?: number;
  /** Seed of the start lattice's jitter, integer 0..2^32 - 1. Default 0. */
  seed?: number;
  /** Stops the frame steps; `step()` still runs. Default false. */
  paused?: boolean;
  /**
   * The solver: `'fast'` steps a weakly compressible liquid (MLS-MPM with the Tait equation, explicit, a substep a
   * fraction of a cell over the speed of sound) and `'accurate'` an incompressible one (the same B-spline APIC
   * transfers onto a staggered grid, each velocity component on its own faces, with a pressure projection each substep:
   * a preconditioned conjugate gradient solve that makes the faces' flow divergence-free and pushes apart any cell
   * packed above rest density, the free surface placed by each face's own share of liquid, with substeps half a cell
   * over the flow's speed). Default `'fast'`.
   */
  profile?: 'fast' | 'accurate';
  /**
   * The accurate profile's pressure solve: conjugate gradients preconditioned by `'multigrid'` (one V-cycle an
   * iteration: McAdams, Sifakis and Teran 2010, with red-black Gauss-Seidel smoothing; about nine iterations whatever
   * the grid) or by `'jacobi'` (the diagonal; its iterations grow with the cells across the liquid). Default: the one
   * that does less work, `'multigrid'` on a grid of 4,096 cells or more (16 a side), `'jacobi'` on a smaller one. Both
   * stop at the same residual, so the liquid is the same within `pressureTolerance`.
   */
  pressureSolver?: 'multigrid' | 'jacobi';
  /**
   * Most conjugate gradient iterations of the accurate profile's pressure solve a substep, integer 1..4096. Default 32
   * with the multigrid, 128 with Jacobi.
   */
  pressureIterations?: number;
  /**
   * The accurate profile's pressure solve stops once its residual, in the norm of the operator's diagonal (the sum of
   * r^2 / diagonal over the cells, whichever the preconditioner), is this share of its first, 1e-8 to 0.1. Default 1e-4.
   */
  pressureTolerance?: number;
  /** The pointer, or null for none. Default null. */
  pointer?: LiquidPointer | null;
  /** Up to 8 rigid bodies. Default none. */
  colliders?: readonly LiquidCollider[];
  /** Debug view. Default off. */
  debug?: LiquidDebugOptions;
  /**
   * The world cell the liquid lives in, for large worlds (a floating origin, docs/physics-framework.md): every position in
   * these options, the particle buffer and the debug view is in the frame of this cell, whose origin lies at
   * `originCell * originCellSize` in the world, so the particles keep f32 precision however far the cell is. Integers
   * within +-2^31. {@link GPULiquid.shiftOrigin} moves it by whole cells and changes no bit of the liquid's state.
   * Default [0, 0, 0].
   */
  originCell?: readonly [number, number, number];
  /** Size of a world cell in metres, a power of two from 1 to 2^20 (as `PhysicsWorld`'s `cellSize`). Default 4096. */
  originCellSize?: number;
}

/** A container wall of {@link GPULiquidOptions.walls}: no-slip under the wall function, or free slip. */
export type LiquidWall = 'smooth' | 'slip';

/** One liquid of {@link GPULiquidOptions.liquids}. */
export interface LiquidKindOptions {
  /** Its start box inside the container; boxes of different liquids must not overlap. Default `fill` (first liquid only). */
  fill?: LiquidBox;
  /** Density in kg/m³, 0.001 to 1,000,000. Default the options' `density`. */
  density?: number;
  /** Kinematic viscosity in m²/s, in the same range as `viscosity`. Default the options' `viscosity`. */
  viscosity?: number;
  /** Linear RGB colour, each 0 to 1; the surface tints the light through it. Default [1, 1, 1] (the surface's own colour). */
  color?: LiquidVec3;
}

/** A checked liquid with its start block. */
export interface ResolvedLiquidKind {
  fillMin: LiquidVec3;
  fillMax: LiquidVec3;
  lattice: LiquidVec3;
  /** First particle and number of particles. */
  start: number;
  count: number;
  density: number;
  /** density over the options' density, the particle's mass in units of particleMass. */
  massRatio: number;
  viscosity: number;
  color: LiquidVec3;
}

/** The resolved, checked parameters the CPU twin and the GPU step run on. */
export interface ResolvedLiquidParams {
  /** Particles at the start. */
  count: number;
  /** Particle slots: the most alive at once. */
  capacity: number;
  emitters: ResolvedEmitter[];
  drains: ResolvedDrain[];
  boxMin: LiquidVec3;
  boxMax: LiquidVec3;
  fillMin: LiquidVec3;
  fillMax: LiquidVec3;
  /** Lattice spacing per axis of the start block. */
  lattice: LiquidVec3;
  /** Grid cell size per axis: the container's size over its whole number of cells, so every wall lies on a node. */
  cell: LiquidVec3;
  /** The smallest of `cell`, which sets the substep. */
  cellSize: number;
  /** Cells per axis inside the container. */
  cells: readonly [number, number, number];
  /** Grid nodes per axis. */
  dims: readonly [number, number, number];
  nodes: number;
  /** World position of grid node 0. */
  origin: LiquidVec3;
  /** Rest density in particles per cell volume. */
  restDensity: number;
  gravity: LiquidVec3;
  density: number;
  /** Mass of one particle in kg. */
  particleMass: number;
  speedOfSound: number;
  viscosity: number;
  surfaceTension: number;
  adhesion: number;
  /** Per axis: its two walls are smooth (no-slip under the wall function) rather than free slip. */
  walls: readonly [boolean, boolean, boolean];
  /** The liquids; the first's fill and lattice are also `fillMin`, `fillMax` and `lattice`. */
  kinds: ResolvedLiquidKind[];
  mixing: number;
  /** Longest substep in seconds: LIQUID_CFL * h / c (fast) or LIQUID_FLOW_CFL * h / sqrt(2 |g| H) (accurate). */
  maxSubstep: number;
  profile: 'fast' | 'accurate';
  pressureSolver: 'multigrid' | 'jacobi';
  pressureIterations: number;
  pressureTolerance: number;
  maxSubsteps: number;
  seed: number;
  paused: boolean;
  pointer: { position: LiquidVec3; velocity: LiquidVec3; radius: number; strength: number } | null;
  colliders: ResolvedCollider[];
  debug: Required<LiquidDebugOptions>;
  /** The world cell and its size; the frame's origin lies at originCell * originCellSize. */
  originCell: readonly [number, number, number];
  originCellSize: number;
}

/** A checked collider with its defaults filled in. */
export interface ResolvedCollider {
  /** 0 sphere, 1 box, 2 capsule, 3 plane, 4 mesh. */
  kind: 0 | 1 | 2 | 3 | 4;
  position: LiquidVec3;
  /** Sphere radius, box half size, capsule radius and half height, plane unit normal, or a mesh field's half size. */
  half: LiquidVec3;
  rotation: readonly [number, number, number, number];
  velocity: LiquidVec3;
  angularVelocity: LiquidVec3;
  friction: number;
  /** A mesh's distance field. */
  mesh?: LiquidMeshShape;
}

/** The liquid's state: interleaved particle records (the GPU buffer's layout), the collider impulse sums and the grid. */
export interface LiquidState {
  /** capacity * LIQUID_PARTICLE_FLOATS floats: the live particles first, then empty slots (NaN positions). */
  particles: Float32Array;
  /** Live particles. */
  live: number;
  /** Per emitter: particles it has emitted (0..3) and the fraction of a particle it owes (4..7). */
  emission: Float64Array;
  /** Per collider: impulse on the body (x, y, z) then its moment about the centre (x, y, z), in fixed-point units. */
  impulses: Float64Array;
  /**
   * The grid of the last substep, LIQUID_GRID_STRIDE words a node: after the update velocity, mass, weight, colour sums.
   * In the accurate profile the three velocity words are those of the three faces that start at the node (across x, y
   * and z), half a cell along the other two axes from it.
   */
  grid: Float64Array;
  /**
   * The accurate profile's pressure of the last substep per grid cell (the cell between node (i, j, k) and node
   * (i + 1, j + 1, k + 1), x fastest over the nodes' dims less one), in Pa; 0 in cells that are not liquid.
   */
  pressure: Float64Array;
  /**
   * The accurate profile's walls: the push of the container's walls on the liquid over the last step (every substep of
   * the last `stepLiquidCPU` call, as the colliders' `impulses`), in N s, three
   * values a grid index as the faces of `grid` (only the faces on a wall hold one: component a at a node on a wall
   * across a). It is the liquid's momentum the wall took, with its sign: what the reflection of the particles' B-spline
   * in the wall turns back, what the wall face itself is denied, and the pressure solve's push on the wall face. Over
   * the face's area and the step it is the mean pressure on that face. Empty in the fast profile.
   */
  wall: Float64Array;
  /** Conjugate gradient iterations of the last substep's pressure solve (accurate profile). */
  iterations: number;
  /** Its residual at the end over its first, in the diagonal's norm; 0 when there was nothing to solve. */
  residual: number;
}

/** A copy of a liquid's state; `GPULiquid.restore` takes it back. */
export interface LiquidSnapshot {
  /** Particle slots (the liquid's capacity). */
  count: number;
  /** Live particles. */
  live: number;
  steps: number;
  /** The emitters' counts and owed fractions. */
  emission: Float64Array;
  particles: Float32Array;
}

/** The force and moment a collider took from the liquid over the last frame, in N and N m. */
export interface LiquidForce {
  force: [number, number, number];
  torque: [number, number, number];
}

/** Live statistics of a GPULiquid. */
export interface LiquidStats {
  count: number;
  backend: 'webgpu' | 'webgl2-compat';
  /** Grid nodes per axis and in all. */
  dims: readonly [number, number, number];
  nodes: number;
  /** Cell size h in world units. */
  cellSize: number;
  /** Rest density in particles per cell. */
  restDensity: number;
  /** Substeps taken in all. */
  steps: number;
  /** Substeps of the last frame, and their length in seconds. */
  frameSubsteps: number;
  substep: number;
  /** False when the last frame needed more than `maxSubsteps` and ran in slow motion. */
  realTime: boolean;
  /**
   * Compute dispatches of the last frame: five a substep, six with surface tension, plus 5 + 4 * pressureIterations a
   * substep in the accurate profile (the iterations past the solve's convergence are dispatched indirectly with no
   * workgroups), plus the emitters' and drains'.
   */
  dispatches: number;
  /** Live particles: exact on the WebGL2 layer, as of the last read-back (forces or snapshot) on WebGPU. */
  live: number;
  /** Particle slots, the most alive at once. */
  capacity: number;
  /** Draw calls of the debug view in the last frame. */
  debugDraws: number;
  /**
   * The accurate profile's conjugate gradient iterations in the last substep's pressure solve (a work count): exact on
   * the WebGL2 layer, as of the last `snapshot()` on WebGPU; 0 for the fast profile.
   */
  pressureIterations: number;
  /**
   * The work of that solve in applications of its operator on the grid's cells: its iterations times
   * {@link liquidSolveWork}, which is 1 with Jacobi and about 4.2 with the multigrid (the V-cycle's sweeps, residual
   * and transfers on every level, and the step's own application).
   */
  pressureWork: number;
  /**
   * Its residual at the end over its first in the diagonal's norm (the divergence it leaves, relative), as of the same read:
   * at most `pressureTolerance` unless the solve reached `pressureIterations`.
   */
  pressureResidual: number;
}

/** The coded error of the GPU liquid; the message names the value and links the help entry. */
export function liquidError(message: string): Error {
  return fault('unsupported', message, 'gpu-liquid');
}

const num = (v: unknown, fallback: number, name: string, min: number, max: number, integer = false): number => {
  const n = v === undefined ? fallback : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n)))
    throw liquidError(
      `GPULiquid ${name} is ${String(n)}; pass ${integer ? 'an integer' : 'a finite number'} from ${min} to ${max}`,
    );
  return n;
};

const vec = (v: unknown, fallback: LiquidVec3, name: string, min = -1e9, max = 1e9): LiquidVec3 => {
  const a = v === undefined ? fallback : v;
  if (!Array.isArray(a) && !ArrayBuffer.isView(a)) throw liquidError(`GPULiquid ${name} must be [x, y, z]`);
  const t = a as ArrayLike<number>;
  if (t.length !== 3) throw liquidError(`GPULiquid ${name} must be [x, y, z]`);
  for (let i = 0; i < 3; i++)
    if (typeof t[i] !== 'number' || !Number.isFinite(t[i]) || t[i]! < min || t[i]! > max)
      throw liquidError(`GPULiquid ${name} must be three finite numbers from ${min} to ${max}`);
  return [t[0]!, t[1]!, t[2]!];
};

const box = (v: unknown, fallback: LiquidBox, name: string): LiquidBox => {
  const b = v === undefined ? fallback : v;
  if (!b || typeof b !== 'object') throw liquidError(`GPULiquid ${name} must be { min: [x, y, z], max: [x, y, z] }`);
  const min = vec((b as LiquidBox).min, fallback.min, `${name}.min`);
  const max = vec((b as LiquidBox).max, fallback.max, `${name}.max`);
  if (!(max[0] > min[0] && max[1] > min[1] && max[2] > min[2]))
    throw liquidError(`GPULiquid ${name}.max must be above ${name}.min on every axis`);
  return { min, max };
};

/** Checks `options` and fills in every default; throws the coded error for the first bad value. */
export function resolveLiquidParams(options: GPULiquidOptions = {}, fixedCount?: number): ResolvedLiquidParams {
  if (!options || typeof options !== 'object') throw liquidError('GPULiquid options must be an object');
  const count = fixedCount ?? num(options.count, 65_536, 'count', 1, MAX_GPU_LIQUID_PARTICLES, true);
  const capacity = num(options.capacity, count, 'capacity', count, MAX_GPU_LIQUID_PARTICLES, true);
  const container = box(options.box, { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] }, 'box');
  const size = [0, 1, 2].map((a) => container.max[a]! - container.min[a]!);
  const fill = box(
    options.fill,
    {
      min: container.min,
      max: [container.min[0] + 0.4 * size[0]!, container.min[1] + 0.6 * size[1]!, container.max[2]],
    },
    'fill',
  );
  const liquidList = options.liquids ?? [{}];
  if (!Array.isArray(liquidList) || liquidList.length < 1 || liquidList.length > MAX_LIQUIDS)
    throw liquidError(`GPULiquid liquids must be an array of 1 to ${MAX_LIQUIDS} liquids`);
  const fills = liquidList.map((k, i) => {
    if (!k || typeof k !== 'object') throw liquidError(`GPULiquid liquids[${i}] must be an object`);
    if (i > 0 && k.fill === undefined)
      throw liquidError(`GPULiquid liquids[${i}].fill is required; give each liquid after the first its own box`);
    const f = i === 0 && k.fill === undefined ? fill : box(k.fill, fill, `liquids[${i}].fill`);
    for (let a = 0; a < 3; a++)
      if (f.min[a]! < container.min[a]! || f.max[a]! > container.max[a]!)
        throw liquidError(
          i ? `GPULiquid liquids[${i}].fill must lie inside box` : 'GPULiquid fill must lie inside box',
        );
    return f;
  });
  for (let i = 0; i < fills.length; i++)
    for (let j = 0; j < i; j++)
      if ([0, 1, 2].every((a) => fills[i]!.min[a]! < fills[j]!.max[a]! && fills[j]!.min[a]! < fills[i]!.max[a]!))
        throw liquidError(
          `GPULiquid liquids[${j}] and liquids[${i}] start in overlapping boxes; move one so they only touch`,
        );
  // The start lattice: one spacing s for every liquid, rounded to whole columns in x and z per box, filled from its
  // floor; count is split by volume.
  const volumes = fills.map((f) => (f.max[0] - f.min[0]) * (f.max[1] - f.min[1]) * (f.max[2] - f.min[2]));
  const total = volumes.reduce((a, b) => a + b, 0);
  const s = Math.cbrt(total / count);
  let given = 0;
  const blocks = fills.map((f, i) => {
    const n = i === fills.length - 1 ? count - given : Math.round((count * volumes[i]!) / total);
    if (n < 1)
      throw liquidError(`GPULiquid liquids[${i}].fill gets no particles of ${count}; enlarge it or raise count`);
    const start = given;
    given += n;
    const nx = Math.max(1, Math.round((f.max[0] - f.min[0]) / s)),
      nz = Math.max(1, Math.round((f.max[2] - f.min[2]) / s));
    const lattice: LiquidVec3 = [(f.max[0] - f.min[0]) / nx, s, (f.max[2] - f.min[2]) / nz];
    return { fillMin: f.min, fillMax: f.max, lattice, start, count: n };
  });
  if (given !== count)
    throw liquidError(`GPULiquid liquids split ${count} particles into ${given}; enlarge the smaller boxes`);
  const lattice = blocks[0]!.lattice;
  const longest = Math.max(size[0]!, size[1]!, size[2]!);
  // The mean volume a particle starts with, the rest density's.
  const volume = blocks.reduce((a, b) => a + b.count * b.lattice[0] * b.lattice[1] * b.lattice[2], 0) / count;
  const spacing = Math.cbrt(volume);
  const autoRes = Math.min(256, Math.max(8, Math.round(longest / (2 * spacing))));
  const resolution = num(options.resolution, autoRes, 'resolution', 8, 256, true);
  const h0 = longest / resolution;
  const cells = [0, 1, 2].map((a) => Math.round(size[a]! / h0)) as [number, number, number];
  for (let a = 0; a < 3; a++)
    if (cells[a]! < 4)
      throw liquidError(
        `GPULiquid box is ${cells[a]} cells across on axis ${'xyz'[a]}; it needs 4, so raise resolution`,
      );
  const cell: LiquidVec3 = [size[0]! / cells[0], size[1]! / cells[1], size[2]! / cells[2]];
  const h = Math.min(cell[0], cell[1], cell[2]);
  const dims = cells.map((n) => n + 2 * LIQUID_PAD + 1) as [number, number, number];
  const nodes = dims[0] * dims[1] * dims[2];
  if (nodes > MAX_GPU_LIQUID_NODES)
    throw liquidError(`GPULiquid grid of ${nodes} nodes is over ${MAX_GPU_LIQUID_NODES}; pass a lower resolution`);
  const gravity = vec(options.gravity, [0, -9.81, 0], 'gravity', -1000, 1000);
  const density = num(options.density, 1000, 'density', 1e-3, 1e6);
  const g = Math.hypot(gravity[0], gravity[1], gravity[2]);
  const autoC = Math.max(0.5, 2 * Math.sqrt(g * size[1]!));
  const speedOfSound = num(options.speedOfSound, autoC, 'speedOfSound', 0.05, 1000);
  const profile = options.profile ?? 'fast';
  if (profile !== 'fast' && profile !== 'accurate')
    throw liquidError(`GPULiquid profile must be 'fast' or 'accurate', not ${String(profile)}`);
  // The accurate profile's substep: half a cell over the speed of a fall through the container's height along gravity.
  const fall =
    g > 0
      ? (Math.abs(gravity[0]) * size[0]! + Math.abs(gravity[1]) * size[1]! + Math.abs(gravity[2]) * size[2]!) / g
      : 0;
  const flowSpeed = Math.max(0.25, Math.sqrt(2 * g * fall));
  const maxSubstep = profile === 'fast' ? (LIQUID_CFL * h) / speedOfSound : (LIQUID_FLOW_CFL * h) / flowSpeed;
  const pressureSolver =
    options.pressureSolver ?? (cells[0] * cells[1] * cells[2] < MULTIGRID_MIN_CELLS ? 'jacobi' : 'multigrid');
  if (pressureSolver !== 'multigrid' && pressureSolver !== 'jacobi')
    throw liquidError(`GPULiquid pressureSolver must be 'multigrid' or 'jacobi', not ${String(pressureSolver)}`);
  const pressureIterations = num(
    options.pressureIterations,
    pressureSolver === 'multigrid' ? 32 : 128,
    'pressureIterations',
    1,
    4096,
    true,
  );
  const pressureTolerance = num(options.pressureTolerance, 1e-4, 'pressureTolerance', 1e-8, 0.1);
  const viscosity = num(
    options.viscosity,
    Math.min(5e-4, (h * h) / (8 * maxSubstep)),
    'viscosity',
    0,
    (h * h) / (8 * maxSubstep),
  );
  const maxSubsteps = num(options.maxSubsteps, 32, 'maxSubsteps', 1, 256, true);
  // Brackbill et al. (1992): an explicit capillary step needs dt < sqrt(rho h^3 / (2 pi sigma)).
  const density0 = num(options.density, 1000, 'density', 1e-3, 1e6);
  const tensionMax = (density0 * h * h * h) / (2 * Math.PI * maxSubstep * maxSubstep);
  const surfaceTension = num(options.surfaceTension, 0, 'surfaceTension', 0, tensionMax);
  const adhesion = num(options.adhesion, 0, 'adhesion', 0, 1000);
  const mixing = num(options.mixing, 0, 'mixing', 0, 1000);
  const wallList = options.walls ?? 'smooth';
  const wallKinds = typeof wallList === 'string' ? [wallList, wallList, wallList] : wallList;
  if (!Array.isArray(wallKinds) || wallKinds.length !== 3 || wallKinds.some((w) => w !== 'smooth' && w !== 'slip'))
    throw liquidError(
      `GPULiquid walls must be 'smooth', 'slip' or one of them per axis [x, y, z], not ${String(wallList)}`,
    );
  const walls = wallKinds.map((w) => w === 'smooth') as [boolean, boolean, boolean];
  const kinds = blocks.map((b, i): ResolvedLiquidKind => {
    const k = liquidList[i]!;
    const kd = num(k.density, density0, `liquids[${i}].density`, 1e-3, 1e6);
    return {
      ...b,
      density: kd,
      massRatio: kd / density0,
      viscosity: num(k.viscosity, viscosity, `liquids[${i}].viscosity`, 0, (h * h) / (8 * maxSubstep)),
      color: vec(k.color, [1, 1, 1], `liquids[${i}].color`, 0, 1),
    };
  });
  const seed = num(options.seed, 0, 'seed', 0, 2 ** 32 - 1, true);
  if (options.paused !== undefined && typeof options.paused !== 'boolean')
    throw liquidError('GPULiquid paused must be true or false');
  let pointer: ResolvedLiquidParams['pointer'] = null;
  const p = options.pointer;
  if (p !== undefined && p !== null) {
    if (typeof p !== 'object')
      throw liquidError('GPULiquid pointer must be { position, velocity?, radius?, strength? } or null');
    pointer = {
      position: vec(p.position, [0, 0, 0], 'pointer.position'),
      velocity: vec(p.velocity, [0, 0, 0], 'pointer.velocity', -1e4, 1e4),
      radius: num(p.radius, 0.1 * longest, 'pointer.radius', 1e-6, 1e6),
      strength: num(p.strength, 40, 'pointer.strength', 0, 10_000),
    };
  }
  const list = options.colliders ?? [];
  if (!Array.isArray(list)) throw liquidError('GPULiquid colliders must be an array');
  if (list.length > MAX_LIQUID_COLLIDERS)
    throw liquidError(`GPULiquid takes at most ${MAX_LIQUID_COLLIDERS} colliders, not ${list.length}`);
  let meshSamples = 0;
  const colliders = list.map((c, i): ResolvedCollider => {
    const name = `colliders[${i}]`;
    const kind =
      c && typeof c === 'object' ? LIQUID_COLLIDER_KINDS[c.shape as keyof typeof LIQUID_COLLIDER_KINDS] : undefined;
    if (kind === undefined || !Object.hasOwn(LIQUID_COLLIDER_KINDS, c.shape))
      throw liquidError(`GPULiquid ${name}.shape must be 'sphere', 'box', 'capsule', 'plane' or 'mesh'`);
    const r = c.rotation ?? [0, 0, 0, 1];
    if (!Array.isArray(r) || r.length !== 4 || r.some((x) => typeof x !== 'number' || !Number.isFinite(x)))
      throw liquidError(`GPULiquid ${name}.rotation must be a quaternion [x, y, z, w]`);
    const ql = Math.hypot(r[0]!, r[1]!, r[2]!, r[3]!);
    if (Math.abs(ql - 1) > 1e-3) throw liquidError(`GPULiquid ${name}.rotation must have length 1, not ${ql}`);
    let half: LiquidVec3;
    let mesh: LiquidMeshShape | undefined;
    if (kind === 0) {
      const radius = num(c.radius, 0.1, `${name}.radius`, 1e-6, 1e6);
      half = [radius, radius, radius];
    } else if (kind === 1) half = vec(c.halfExtents, [0.1, 0.1, 0.1], `${name}.halfExtents`, 1e-6, 1e6);
    else if (kind === 2)
      half = [num(c.radius, 0.1, `${name}.radius`, 1e-6, 1e6), num(c.halfHeight, 0.1, `${name}.halfHeight`, 0, 1e6), 0];
    else if (kind === 3) {
      const n = vec(c.normal, [0, 1, 0], `${name}.normal`);
      const l = Math.hypot(n[0], n[1], n[2]);
      if (!(l > 1e-9)) throw liquidError(`GPULiquid ${name}.normal must not be zero`);
      half = [n[0] / l, n[1] / l, n[2] / l];
    } else {
      mesh = checkMeshShape(c.mesh, `${name}.mesh`);
      meshSamples += mesh.distances.length;
      half = mesh.half;
    }
    return {
      kind,
      position: vec(c.position, [0, 0, 0], `${name}.position`),
      half,
      rotation: [r[0]! / ql, r[1]! / ql, r[2]! / ql, r[3]! / ql],
      velocity: vec(c.velocity, [0, 0, 0], `${name}.velocity`, -1e4, 1e4),
      angularVelocity: vec(c.angularVelocity, [0, 0, 0], `${name}.angularVelocity`, -1e4, 1e4),
      friction: num(c.friction, 0.2, `${name}.friction`, 0, 10),
      ...(mesh ? { mesh } : {}),
    };
  });
  if (meshSamples > MAX_LIQUID_MESH_SAMPLES)
    throw liquidError(
      `GPULiquid mesh colliders hold ${meshSamples} distance samples, over ${MAX_LIQUID_MESH_SAMPLES}; bake them at a lower resolution`,
    );
  const d = options.debug ?? {};
  if (!d || typeof d !== 'object') throw liquidError('GPULiquid debug must be an object');
  for (const key of ['enabled', 'grid', 'container', 'colliders'] as const)
    if (d[key] !== undefined && typeof d[key] !== 'boolean')
      throw liquidError(`GPULiquid debug.${key} must be true or false`);
  const mode = d.particles ?? 'speed';
  if (mode !== 'speed' && mode !== 'density' && mode !== 'color' && mode !== 'off')
    throw liquidError(`GPULiquid debug.particles must be 'speed', 'density', 'color' or 'off', not ${String(mode)}`);
  const debug: Required<LiquidDebugOptions> = {
    enabled: d.enabled ?? false,
    particles: mode,
    speedScale: num(d.speedScale, Math.max(0.1, Math.sqrt(2 * g * size[1]!)), 'debug.speedScale', 1e-6, 1e6),
    grid: d.grid ?? true,
    container: d.container ?? true,
    colliders: d.colliders ?? true,
  };
  // Emitters and drains.
  const emitterList = options.emitters ?? [];
  if (!Array.isArray(emitterList) || emitterList.length > MAX_LIQUID_EMITTERS)
    throw liquidError(`GPULiquid emitters must be an array of at most ${MAX_LIQUID_EMITTERS}`);
  const inside = (x: LiquidVec3, name: string) => {
    for (let a = 0; a < 3; a++)
      if (x[a]! < container.min[a]! || x[a]! > container.max[a]!)
        throw liquidError(`GPULiquid ${name} must lie inside box`);
    return x;
  };
  const emitters = emitterList.map((e, i): ResolvedEmitter => {
    const name = `emitters[${i}]`;
    if (!e || typeof e !== 'object')
      throw liquidError(`GPULiquid ${name} must be { position, velocity?, radius?, rate?, liquid? }`);
    const position = inside(vec(e.position, [0, 0, 0], `${name}.position`), `${name}.position`);
    const velocity = vec(e.velocity, [0, -1, 0], `${name}.velocity`, -1e4, 1e4);
    const radius = num(e.radius, 2 * spacing, `${name}.radius`, 1e-6, 1e6);
    const liquid = num(e.liquid, 0, `${name}.liquid`, 0, kinds.length - 1, true);
    if (e.enabled !== undefined && typeof e.enabled !== 'boolean')
      throw liquidError(`GPULiquid ${name}.enabled must be true or false`);
    const speed = Math.hypot(velocity[0], velocity[1], velocity[2]);
    const rate = num(e.rate, (speed * Math.PI * radius * radius) / volume, `${name}.rate`, 0, 1e7);
    // The nozzle's plane: two unit vectors across the jet's direction (any pair when it has no speed).
    const n = speed > 0 ? velocity.map((v) => v / speed) : [0, -1, 0];
    const t = Math.abs(n[1]!) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const ux = t[1]! * n[2]! - t[2]! * n[1]!,
      uy = t[2]! * n[0]! - t[0]! * n[2]!,
      uz = t[0]! * n[1]! - t[1]! * n[0]!;
    const ul = Math.hypot(ux, uy, uz);
    const u: LiquidVec3 = [ux / ul, uy / ul, uz / ul];
    const w: LiquidVec3 = [n[1]! * u[2] - n[2]! * u[1], n[2]! * u[0] - n[0]! * u[2], n[0]! * u[1] - n[1]! * u[0]];
    const ring = Math.max(1, Math.round((Math.PI * radius * radius) / (spacing * spacing)));
    return { position, velocity, radius, rate, liquid, enabled: e.enabled ?? true, u, w, ring };
  });
  const drainList = options.drains ?? [];
  if (!Array.isArray(drainList) || drainList.length > MAX_LIQUID_EMITTERS)
    throw liquidError(`GPULiquid drains must be an array of at most ${MAX_LIQUID_EMITTERS}`);
  const drains = drainList.map((d, i): ResolvedDrain => {
    const name = `drains[${i}]`;
    if (!d || typeof d !== 'object' || (d.shape !== 'box' && d.shape !== 'sphere'))
      throw liquidError(`GPULiquid ${name}.shape must be 'box' or 'sphere'`);
    if (d.enabled !== undefined && typeof d.enabled !== 'boolean')
      throw liquidError(`GPULiquid ${name}.enabled must be true or false`);
    const half =
      d.shape === 'box'
        ? vec(d.halfExtents, [0.05, 0.05, 0.05], `${name}.halfExtents`, 1e-6, 1e6)
        : ((r: number): LiquidVec3 => [r, r, r])(num(d.radius, 0.05, `${name}.radius`, 1e-6, 1e6));
    return {
      kind: d.shape === 'box' ? 0 : 1,
      position: vec(d.position, [0, 0, 0], `${name}.position`),
      half,
      enabled: d.enabled ?? true,
    };
  });
  const oc = options.originCell ?? [0, 0, 0];
  if (!Array.isArray(oc) || oc.length !== 3 || oc.some((v) => !Number.isInteger(v) || v < -(2 ** 31) || v >= 2 ** 31))
    throw liquidError(`GPULiquid originCell must be three integers within +-2^31, not ${String(oc)}`);
  const originCellSize = num(options.originCellSize, 4096, 'originCellSize', 1, 2 ** 20);
  if (!Number.isInteger(Math.log2(originCellSize)))
    throw liquidError(
      `GPULiquid originCellSize is ${originCellSize}; pass a power of two of metres from 1 to 2^20, as PhysicsWorld's cellSize`,
    );
  return {
    originCell: [oc[0]!, oc[1]!, oc[2]!],
    originCellSize,
    count,
    capacity,
    emitters,
    drains,
    boxMin: container.min,
    boxMax: container.max,
    fillMin: blocks[0]!.fillMin,
    fillMax: blocks[0]!.fillMax,
    lattice,
    cell,
    cellSize: h,
    cells,
    dims,
    nodes,
    origin: [
      container.min[0] - LIQUID_PAD * cell[0],
      container.min[1] - LIQUID_PAD * cell[1],
      container.min[2] - LIQUID_PAD * cell[2],
    ],
    restDensity: (cell[0] * cell[1] * cell[2]) / volume,
    gravity,
    density,
    particleMass: density * volume,
    speedOfSound,
    viscosity,
    surfaceTension,
    adhesion,
    walls,
    kinds,
    mixing,
    maxSubstep,
    profile,
    pressureSolver,
    pressureIterations,
    pressureTolerance,
    maxSubsteps,
    seed,
    paused: options.paused ?? false,
    pointer,
    colliders,
    debug,
  };
}

/** Equal substeps for `dt` seconds: `ceil(dt / maxSubstep)` of them, at most `cap`; past the cap each is maxSubstep long. */
export function liquidSubsteps(p: ResolvedLiquidParams, dt: number, cap = Infinity): { n: number; h: number } {
  if (!(dt > 0)) return { n: 0, h: 0 };
  const n = Math.ceil(dt / p.maxSubstep - 1e-9);
  return n <= cap ? { n, h: dt / n } : { n: cap, h: p.maxSubstep };
}

/** A hash of 32 bits for the start jitter (Jarzynski and Olano 2020, PCG). */
const pcg = (v: number): number => {
  const state = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const word = Math.imul((state >>> ((state >>> 28) + 4)) ^ state, 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
};

/**
 * The start state: each liquid's block on its lattice, every particle within a quarter spacing of its site, at rest,
 * with its liquid's index and colour.
 */
export function createLiquidState(params: ResolvedLiquidParams): LiquidState {
  const { count, boxMin, boxMax } = params;
  const particles = new Float32Array(params.capacity * LIQUID_PARTICLE_FLOATS);
  for (let i = count; i < params.capacity; i++) clearSlot(particles, i);
  params.kinds.forEach((k, kind) => {
    const { fillMin, fillMax, lattice } = k;
    const nx = Math.max(1, Math.round((fillMax[0] - fillMin[0]) / lattice[0]));
    const nz = Math.max(1, Math.round((fillMax[2] - fillMin[2]) / lattice[2]));
    for (let j = 0; j < k.count; j++) {
      const i = k.start + j;
      const ix = j % nx,
        iz = Math.floor(j / nx) % nz,
        iy = Math.floor(j / (nx * nz));
      const site = [ix + 0.5, iy + 0.5, iz + 0.5];
      const b = i * LIQUID_PARTICLE_FLOATS;
      for (let a = 0; a < 3; a++) {
        const jitter = (pcg(params.seed * 3 + a + 3 * i * 0x9e37) / 4294967296 - 0.5) * 0.5;
        const x = fillMin[a]! + (site[a]! + jitter) * lattice[a]!;
        particles[b + a] = Math.min(boxMax[a]!, Math.max(boxMin[a]!, x));
      }
      particles[b + 3] = 1;
      particles[b + 7] = kind;
      particles.set(k.color, b + LIQUID_COLOR_OFFSET);
    }
  });
  return {
    particles,
    live: count,
    emission: new Float64Array(2 * MAX_LIQUID_EMITTERS),
    impulses: new Float64Array(MAX_LIQUID_COLLIDERS * 6),
    grid: new Float64Array(params.nodes * LIQUID_GRID_STRIDE),
    pressure: new Float64Array(params.profile === 'accurate' ? liquidCells(params) : 0),
    wall: new Float64Array(params.profile === 'accurate' ? params.nodes * 3 : 0),
    iterations: 0,
    residual: 0,
  };
}

/** An empty slot: a NaN position (drawn as nothing) and a negative density ratio. */
function clearSlot(particles: Float32Array, i: number): void {
  const b = i * LIQUID_PARTICLE_FLOATS;
  particles.fill(0, b, b + LIQUID_PARTICLE_FLOATS);
  particles[b] = particles[b + 1] = particles[b + 2] = NaN;
  particles[b + 3] = -1;
}

/**
 * Where an emitter puts its particle number e, the k-th of the n it adds over a frame of dt seconds: on a Vogel spiral
 * over its nozzle (slot e mod ring, radius R sqrt((slot + 1/2) / ring), turned by the golden angle a slot), spread
 * downstream over the distance the jet runs in the frame, so a jet at its default rate fills at rest density.
 */
export function emitterPoint(e: ResolvedEmitter, slot: number, k: number, n: number, dt: number, out: number[]): void {
  const r = e.radius * Math.sqrt((slot + 0.5) / e.ring);
  const a = slot * LIQUID_GOLDEN_ANGLE;
  const c = r * Math.cos(a),
    s = r * Math.sin(a),
    along = (dt * (k + 0.5)) / n;
  for (let i = 0; i < 3; i++) out[i] = e.position[i]! + e.u[i]! * c + e.w[i]! * s + e.velocity[i]! * along;
}

/** Particles each emitter adds over dt: from its owed fraction plus rate * dt, the whole part. */
export function emitterCounts(p: ResolvedLiquidParams, emission: Float64Array, dt: number): number[] {
  return p.emitters.map((e, k) =>
    e.enabled ? Math.floor(emission[MAX_LIQUID_EMITTERS + k]! + e.rate * dt + 1e-9) : 0,
  );
}

/** Advances the emitters' counts and owed fractions by a frame that added `counts`. */
export function advanceEmission(p: ResolvedLiquidParams, emission: Float64Array, dt: number, counts: number[]): void {
  p.emitters.forEach((e, k) => {
    if (!e.enabled) return;
    emission[k] = emission[k]! + counts[k]!;
    emission[MAX_LIQUID_EMITTERS + k] = Math.max(0, emission[MAX_LIQUID_EMITTERS + k]! + e.rate * dt - counts[k]!);
  });
}

/** True when x lies in drain d. */
export function inDrain(d: ResolvedDrain, x: ArrayLike<number>): boolean {
  const dx = x[0]! - d.position[0],
    dy = x[1]! - d.position[1],
    dz = x[2]! - d.position[2];
  if (d.kind === 1) return dx * dx + dy * dy + dz * dz < d.half[0] * d.half[0];
  return Math.abs(dx) < d.half[0] && Math.abs(dy) < d.half[1] && Math.abs(dz) < d.half[2];
}

/** FNV-1a of the particle bytes, as 8 hex digits. */
export function liquidStateHash(particles: Float32Array): string {
  const bytes = new Uint8Array(particles.buffer, particles.byteOffset, particles.byteLength);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** WGSL's round(): halves go to the even integer. */
const roundEven = (x: number): number => {
  const r = Math.round(x);
  return r - x === 0.5 && r % 2 !== 0 ? r - 1 : r;
};
const LIMIT = 2e9;
/** One fixed-point term as the GPU adds it. */
const fixed = (x: number, scale: number): number => roundEven(Math.min(LIMIT, Math.max(-LIMIT, x * scale)));

/** Checks a mesh field from {@link bakeLiquidMesh} (or one built the same way) and returns it. */
function checkMeshShape(m: unknown, name: string): LiquidMeshShape {
  const shape = m as LiquidMeshShape;
  if (!m || typeof m !== 'object' || !(shape.distances instanceof Float32Array))
    throw liquidError(`GPULiquid ${name} must be a field from bakeLiquidMesh(positions, indices)`);
  const n = shape.resolution;
  if (!Number.isInteger(n) || n < 2 || n > 64 || shape.distances.length !== n * n * n)
    throw liquidError(`GPULiquid ${name}.resolution must be an integer 2 to 64 with resolution³ distances`);
  vec(shape.center, [0, 0, 0], `${name}.center`);
  vec(shape.half, [1, 1, 1], `${name}.half`, 1e-6, 1e6);
  for (let i = 0; i < shape.distances.length; i++)
    if (!Number.isFinite(shape.distances[i])) throw liquidError(`GPULiquid ${name}.distances[${i}] is not finite`);
  return shape;
}

/** Closest point to p on the triangle abc (Ericson 2005, Real-Time Collision Detection, 5.1.5), as its squared distance. */
function triangleDistance2(p: number[], t: ArrayLike<number>, o: number): number {
  const ax = t[o]!,
    ay = t[o + 1]!,
    az = t[o + 2]!;
  const abx = t[o + 3]! - ax,
    aby = t[o + 4]! - ay,
    abz = t[o + 5]! - az;
  const acx = t[o + 6]! - ax,
    acy = t[o + 7]! - ay,
    acz = t[o + 8]! - az;
  const apx = p[0]! - ax,
    apy = p[1]! - ay,
    apz = p[2]! - az;
  const d1 = abx * apx + aby * apy + abz * apz,
    d2 = acx * apx + acy * apy + acz * apz;
  let u: number, v: number;
  const bpx = apx - abx,
    bpy = apy - aby,
    bpz = apz - abz;
  const d3 = abx * bpx + aby * bpy + abz * bpz,
    d4 = acx * bpx + acy * bpy + acz * bpz;
  const cpx = apx - acx,
    cpy = apy - acy,
    cpz = apz - acz;
  const d5 = abx * cpx + aby * cpy + abz * cpz,
    d6 = acx * cpx + acy * cpy + acz * cpz;
  const va = d3 * d6 - d5 * d4,
    vb = d5 * d2 - d1 * d6,
    vc = d1 * d4 - d3 * d2;
  if (d1 <= 0 && d2 <= 0) (u = 0), (v = 0);
  else if (d3 >= 0 && d4 <= d3) (u = 1), (v = 0);
  else if (d6 >= 0 && d5 <= d6) (u = 0), (v = 1);
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) (u = d1 / (d1 - d3)), (v = 0);
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) (u = 0), (v = d2 / (d2 - d6));
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    (u = 1 - w), (v = w);
  } else {
    const denom = 1 / (va + vb + vc);
    (u = vb * denom), (v = vc * denom);
  }
  const ex = apx - u * abx - v * acx,
    ey = apy - u * aby - v * acy,
    ez = apz - u * abz - v * acz;
  return ex * ex + ey * ey + ez * ez;
}

/**
 * The solid angle the triangle abc spans seen from p (Van Oosterom and Strackee 1983); summed over a mesh and divided by
 * 4 pi it is the generalized winding number (Jacobson et al. 2013), 1 inside a closed mesh and 0 outside, and about the
 * same for a mesh with small holes.
 */
function solidAngle(p: number[], t: ArrayLike<number>, o: number): number {
  const ax = t[o]! - p[0]!,
    ay = t[o + 1]! - p[1]!,
    az = t[o + 2]! - p[2]!;
  const bx = t[o + 3]! - p[0]!,
    by = t[o + 4]! - p[1]!,
    bz = t[o + 5]! - p[2]!;
  const cx = t[o + 6]! - p[0]!,
    cy = t[o + 7]! - p[1]!,
    cz = t[o + 8]! - p[2]!;
  const la = Math.hypot(ax, ay, az),
    lb = Math.hypot(bx, by, bz),
    lc = Math.hypot(cx, cy, cz);
  const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  const div =
    la * lb * lc +
    (ax * bx + ay * by + az * bz) * lc +
    (ax * cx + ay * cy + az * cz) * lb +
    (bx * cx + by * cy + bz * cz) * la;
  return 2 * Math.atan2(det, div);
}

/** Options of {@link bakeLiquidMesh}. */
export interface LiquidMeshBakeOptions {
  /** Samples per axis of the field, integer 2..64. Default 32. */
  resolution?: number;
  /** Room round the mesh's bounds on every side, in world units, >= 0. Default 2 / resolution of the longest side. */
  margin?: number;
}

/**
 * Bakes a closed triangle mesh (positions [x, y, z, ...] in its own frame, and triangle indices, or none for a triangle
 * soup) into the signed distance field a `'mesh'` collider uses: the distance to the nearest triangle (Ericson 2005),
 * negative where the generalized winding number (Jacobson et al. 2013) is above one half in size, so either winding of the
 * triangles works. The work is resolution³ times
 * the triangle count, at most {@link MAX_LIQUID_MESH_WORK}; simplify the mesh or lower the resolution past that.
 */
export function bakeLiquidMesh(
  positions: ArrayLike<number>,
  indices?: ArrayLike<number> | null,
  options: LiquidMeshBakeOptions = {},
): LiquidMeshShape {
  if (!positions || typeof positions.length !== 'number' || positions.length < 9 || positions.length % 3 !== 0)
    throw liquidError('bakeLiquidMesh positions must be [x, y, z, ...] of at least three vertices');
  const verts = positions.length / 3;
  for (let i = 0; i < positions.length; i++)
    if (typeof positions[i] !== 'number' || !Number.isFinite(positions[i]))
      throw liquidError(`bakeLiquidMesh positions[${i}] is not a finite number`);
  const index = indices ?? Array.from({ length: verts }, (_, i) => i);
  if (typeof index.length !== 'number' || index.length < 3 || index.length % 3 !== 0)
    throw liquidError('bakeLiquidMesh indices must be three a triangle');
  const tris = index.length / 3;
  const corners = new Float64Array(tris * 9);
  for (let i = 0; i < index.length; i++) {
    const v = index[i]!;
    if (!Number.isInteger(v) || v < 0 || v >= verts) throw liquidError(`bakeLiquidMesh indices[${i}] is not a vertex`);
    corners.set([positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!], i * 3);
  }
  if (!options || typeof options !== 'object') throw liquidError('bakeLiquidMesh options must be an object');
  const n = num(options.resolution, 32, 'bakeLiquidMesh resolution', 2, 64, true);
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < corners.length; i += 3)
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a]!, corners[i + a]!);
      hi[a] = Math.max(hi[a]!, corners[i + a]!);
    }
  const longest = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
  if (!(longest > 0)) throw liquidError('bakeLiquidMesh positions span no volume');
  const margin = num(options.margin, (2 * longest) / n, 'bakeLiquidMesh margin', 0, 1e6);
  if (n ** 3 * tris > MAX_LIQUID_MESH_WORK)
    throw liquidError(
      `bakeLiquidMesh would test ${n ** 3 * tris} triangle-sample pairs, over ${MAX_LIQUID_MESH_WORK}; simplify the mesh to ${Math.floor(MAX_LIQUID_MESH_WORK / n ** 3)} triangles or lower the resolution`,
    );
  const center: LiquidVec3 = [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2];
  const half: LiquidVec3 = [0, 1, 2].map((a) =>
    Math.max((hi[a]! - lo[a]!) / 2 + margin, 1e-6),
  ) as unknown as LiquidVec3;
  const distances = new Float32Array(n ** 3);
  const p = [0, 0, 0];
  for (let k = 0, i = 0; k < n; k++)
    for (let j = 0; j < n; j++)
      for (let l = 0; l < n; l++, i++) {
        p[0] = center[0] - half[0] + (2 * half[0] * l) / (n - 1);
        p[1] = center[1] - half[1] + (2 * half[1] * j) / (n - 1);
        p[2] = center[2] - half[2] + (2 * half[2] * k) / (n - 1);
        let best = Infinity,
          winding = 0;
        for (let t = 0; t < tris; t++) {
          best = Math.min(best, triangleDistance2(p, corners, t * 9));
          winding += solidAngle(p, corners, t * 9);
        }
        const d = Math.sqrt(best);
        distances[i] = Math.abs(winding) / (4 * Math.PI) > 0.5 ? -d : d;
      }
  return { resolution: n, center, half, distances };
}

/** The trilinear sample of a mesh field at local point (x, y, z) clamped into its box, plus the distance to the box. */
function meshSample(m: LiquidMeshShape, x: number, y: number, z: number): number {
  const n = m.resolution;
  const l = [x - m.center[0], y - m.center[1], z - m.center[2]];
  let outside = 0;
  const g = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const q = Math.min(m.half[a]!, Math.max(-m.half[a]!, l[a]!));
    outside += (l[a]! - q) ** 2;
    g[a] = ((q + m.half[a]!) / (2 * m.half[a]!)) * (n - 1);
  }
  const i0 = g.map((v) => Math.min(n - 2, Math.floor(v)));
  const f = g.map((v, a) => v - i0[a]!);
  const at = (i: number, j: number, k: number) => m.distances[i0[0]! + i + n * (i0[1]! + j + n * (i0[2]! + k))]!;
  let v = 0;
  for (let k = 0; k < 2; k++)
    for (let j = 0; j < 2; j++)
      for (let i = 0; i < 2; i++)
        v += (i ? f[0]! : 1 - f[0]!) * (j ? f[1]! : 1 - f[1]!) * (k ? f[2]! : 1 - f[2]!) * at(i, j, k);
  return v + Math.sqrt(outside);
}

/** Signed distance from `x` to collider `c` and the outward normal there. */
export function colliderDistance(c: ResolvedCollider, x: LiquidVec3, normal: number[]): number {
  const dx = x[0] - c.position[0],
    dy = x[1] - c.position[1],
    dz = x[2] - c.position[2];
  if (c.kind === 3) {
    normal[0] = c.half[0];
    normal[1] = c.half[1];
    normal[2] = c.half[2];
    return dx * c.half[0] + dy * c.half[1] + dz * c.half[2];
  }
  if (c.kind === 2 || c.kind === 4) {
    const [qx, qy, qz, qw] = c.rotation;
    const [lx, ly, lz] = rotate(-qx, -qy, -qz, qw, dx, dy, dz);
    let d: number, nx: number, ny: number, nz: number;
    if (c.kind === 2) {
      const py = ly - Math.min(c.half[1], Math.max(-c.half[1], ly));
      const l = Math.hypot(lx, py, lz);
      [nx, ny, nz] = l > 0 ? [lx / l, py / l, lz / l] : [1, 0, 0];
      d = l - c.half[0];
    } else {
      // The field's gradient by central differences half a sample apart.
      const m = c.mesh!;
      const e = m.half.map((h) => h / (m.resolution - 1));
      d = meshSample(m, lx, ly, lz);
      nx = meshSample(m, lx + e[0]!, ly, lz) - meshSample(m, lx - e[0]!, ly, lz);
      ny = meshSample(m, lx, ly + e[1]!, lz) - meshSample(m, lx, ly - e[1]!, lz);
      nz = meshSample(m, lx, ly, lz + e[2]!) - meshSample(m, lx, ly, lz - e[2]!);
      const l = Math.hypot(nx, ny, nz);
      [nx, ny, nz] = l > 0 ? [nx / l, ny / l, nz / l] : [0, 1, 0];
    }
    const w = rotate(qx, qy, qz, qw, nx, ny, nz);
    normal[0] = w[0];
    normal[1] = w[1];
    normal[2] = w[2];
    return d;
  }
  if (c.kind === 0) {
    const l = Math.hypot(dx, dy, dz);
    if (l > 0) {
      normal[0] = dx / l;
      normal[1] = dy / l;
      normal[2] = dz / l;
    } else {
      normal[0] = 0;
      normal[1] = 1;
      normal[2] = 0;
    }
    return l - c.half[0];
  }
  const [qx, qy, qz, qw] = c.rotation;
  const local = rotate(-qx, -qy, -qz, qw, dx, dy, dz);
  const q = [Math.abs(local[0]) - c.half[0], Math.abs(local[1]) - c.half[1], Math.abs(local[2]) - c.half[2]];
  const sx = local[0] < 0 ? -1 : 1,
    sy = local[1] < 0 ? -1 : 1,
    sz = local[2] < 0 ? -1 : 1;
  const ox = Math.max(q[0]!, 0),
    oy = Math.max(q[1]!, 0),
    oz = Math.max(q[2]!, 0);
  const outside = Math.hypot(ox, oy, oz);
  let n: number[];
  if (outside > 0) n = [(ox * sx) / outside, (oy * sy) / outside, (oz * sz) / outside];
  else if (q[0]! >= q[1]! && q[0]! >= q[2]!) n = [sx, 0, 0];
  else if (q[1]! >= q[2]!) n = [0, sy, 0];
  else n = [0, 0, sz];
  const w = rotate(qx, qy, qz, qw, n[0]!, n[1]!, n[2]!);
  normal[0] = w[0];
  normal[1] = w[1];
  normal[2] = w[2];
  return outside + Math.min(Math.max(q[0]!, q[1]!, q[2]!), 0);
}

/** Rotates v by the unit quaternion q: v + 2 q.xyz x (q.xyz x v + w v). */
function rotate(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  vx: number,
  vy: number,
  vz: number,
): [number, number, number] {
  const tx = qy * vz - qz * vy + qw * vx,
    ty = qz * vx - qx * vz + qw * vy,
    tz = qx * vy - qy * vx + qw * vz;
  return [vx + 2 * (qy * tz - qz * ty), vy + 2 * (qz * tx - qx * tz), vz + 2 * (qx * ty - qy * tx)];
}

/**
 * The quadratic B-spline weights and the base node of one particle, per axis (f in w[o + 3]); `shift` moves the lattice
 * by that share of a cell (0.5 for the cell-centred axes of a staggered face).
 */
function stencil(p: ResolvedLiquidParams, x: number, a: number, w: Float64Array, o: number, shift = 0): number {
  const g = (x - p.origin[a]!) / p.cell[a]! - shift;
  const base = Math.min(p.dims[a]! - 3, Math.max(0, Math.floor(g - 0.5)));
  const f = g - base;
  w[o] = 0.5 * (1.5 - f) * (1.5 - f);
  w[o + 1] = 0.75 - (f - 1) * (f - 1);
  w[o + 2] = 0.5 * (f - 0.5) * (f - 0.5);
  w[o + 3] = f;
  return base;
}

/** A particle within this many cells of a collider reads the collider as liquid at rest in its density. */
const GHOST_REACH = 3;
/** c at node (ix, iy, iz): its mass with the wall mirrors, plus the colliders' cover, over the rest density. */
function surfaceColor(
  p: ResolvedLiquidParams,
  grid: Float64Array,
  ix: number,
  iy: number,
  iz: number,
  scratch: number[][],
): number {
  const [mx, my, mz, x, normal] = scratch as [number[], number[], number[], [number, number, number], number[]];
  const [nx, ny] = p.dims;
  const kx = wallMirrors(p, 0, ix, mx),
    ky = wallMirrors(p, 1, iy, my),
    kz = wallMirrors(p, 2, iz, mz);
  let m = 0;
  for (let z = 0; z < kz; z++)
    for (let y = 0; y < ky; y++)
      for (let k = 0; k < kx; k++) m += grid[(mx[k]! + nx * (my[y]! + ny * mz[z]!)) * LIQUID_GRID_STRIDE]!;
  let ghost = 0;
  if (p.colliders.length) {
    x[0] = p.origin[0] + ix * p.cell[0];
    x[1] = p.origin[1] + iy * p.cell[1];
    x[2] = p.origin[2] + iz * p.cell[2];
    const hc = Math.cbrt(p.cell[0] * p.cell[1] * p.cell[2]);
    for (const c of p.colliders) ghost += splineCover(-colliderDistance(c, x, normal) / hc);
  }
  return m / LIQUID_FIXED / p.restDensity + ghost;
}

/**
 * The gradient of c at every node of the grid (before its update) and its length, by central differences of c, the
 * density over rest density with the walls mirrored and the colliders read as liquid at rest (one-sided at the grid's
 * edge), four floats a node; `grid` holds the fixed-point sums of the particle-to-grid passes.
 */
export function liquidSurfaceNormals(p: ResolvedLiquidParams, grid: Float64Array): Float64Array {
  const [nx, ny, nz] = p.dims;
  const scratch = [
    [0, 0],
    [0, 0],
    [0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const color = new Float64Array(p.nodes);
  for (let iz = 0, n = 0; iz < nz; iz++)
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++, n++) color[n] = surfaceColor(p, grid, ix, iy, iz, scratch);
  const out = new Float64Array(p.nodes * 4);
  for (let iz = 0, n = 0; iz < nz; iz++)
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++, n++) {
        const i = [ix, iy, iz];
        const g = [0, 0, 0];
        for (let a = 0; a < 3; a++) {
          const up = [...i],
            dn = [...i];
          up[a] = Math.min(p.dims[a]! - 1, i[a]! + 1);
          dn[a] = Math.max(0, i[a]! - 1);
          const at = (v: number[]) => color[v[0]! + nx * (v[1]! + ny * v[2]!)]!;
          g[a] = (at(up) - at(dn)) / ((up[a]! - dn[a]!) * p.cell[a]!);
        }
        out[n * 4] = Math.fround(g[0]!);
        out[n * 4 + 1] = Math.fround(g[1]!);
        out[n * 4 + 2] = Math.fround(g[2]!);
        out[n * 4 + 3] = Math.fround(Math.hypot(g[0]!, g[1]!, g[2]!));
      }
  return out;
}

/**
 * div T / sigma at node (ix, iy, iz) into `out`, by central differences (one-sided at the grid's edge) of column j of
 * T / sigma = |g| I - g g^T / |g| at the neighbours along j.
 */
function surfaceForce(
  p: ResolvedLiquidParams,
  surf: Float64Array,
  ix: number,
  iy: number,
  iz: number,
  out: number[],
): void {
  const [nx, ny] = p.dims;
  const i = [ix, iy, iz];
  out[0] = out[1] = out[2] = 0;
  for (let j = 0; j < 3; j++) {
    const up = [...i],
      dn = [...i];
    up[j] = Math.min(p.dims[j]! - 1, i[j]! + 1);
    dn[j] = Math.max(0, i[j]! - 1);
    const span = (up[j]! - dn[j]!) * p.cell[j]!;
    for (const [v, sign] of [
      [up, 1],
      [dn, -1],
    ] as const) {
      const o = (v[0]! + nx * (v[1]! + ny * v[2]!)) * 4;
      const l = surf[o + 3]!;
      if (!(l > 0)) continue;
      const k = surf[o + j]! / l;
      for (let r = 0; r < 3; r++) out[r] = out[r]! + (sign * ((r === j ? l : 0) - surf[o + r]! * k)) / span;
    }
  }
}

/** A node under this share of rest density takes the surface force as one at it. */
export const LIQUID_TENSION_FLOOR = 0.25;

/** Von Karman's constant of the log law, as Launder and Spalding (1974) give it. */
export const LIQUID_WALL_KAPPA = 0.4187;
/** The smooth wall's roughness constant E of the log law u+ = ln(E y+) / kappa (Launder and Spalding 1974). */
export const LIQUID_WALL_E = 9.793;
/** y+ where the viscous sublayer u+ = y+ and the log law meet: the root of y+ = ln(E y+) / kappa. */
export const LIQUID_WALL_CROSSOVER = 11.225;
/** Newton iterations of the log law's y+, enough for every wall Reynolds number below 1e12 at f32. */
export const LIQUID_WALL_ITERATIONS = 10;

/**
 * The wall's share of a traction at the node layers outside a wall, on it and inside it: the quadratic B-spline at the
 * wall, 1/8, 3/4 and 1/8 (the MPM traction boundary condition f_i = N_i(wall) t A).
 */
export const LIQUID_WALL_SHARES = [0.125, 0.75, 0.125] as const;

/**
 * Where the grid samples the liquid's speed along a wall, in cells from it. The node on the wall carries the liquid
 * within a cell and a half with the quadratic B-spline's weights, so its speed is their weighted mean: in the viscous
 * sublayer (u linear in y) the speed at the weights' mean distance, 13/32, and under the log law (u linear in ln y) the
 * speed at their geometric mean distance, exp(9/8 ln 3 - ln 2 - 11/6) = 0.2751.
 */
export const LIQUID_WALL_DEPTH = {
  linear: 13 / 32,
  log: Math.exp((9 / 8) * Math.log(3) - Math.log(2) - 11 / 6),
} as const;

/**
 * The same sampling depths for the accurate profile's staggered grid, where the speed along a wall lives on the faces
 * half a cell from it and the B-spline is reflected in the wall: the mean of |y| under the spline centred at 1/2, 7/12,
 * and its geometric mean, exp(4/3 ln 2 - 11/6) = 0.4029.
 */
export const LIQUID_FACE_WALL_DEPTH = {
  linear: 7 / 12,
  log: Math.exp((4 / 3) * Math.log(2) - 11 / 6),
} as const;

/**
 * The sampling depths of a face in the first layer along a wall that is only `theta` full (its liquid over the liquid
 * it holds when full), into `out`: a film on the wall thinner than the B-spline's reach. The reflected spline's weight
 * at y cells from the wall is k(y) = 1 - y^2 / 2 up to one cell and (2 - y)^2 / 2 from one to two, so a film d cells
 * thick fills theta(d) = d - d^3 / 6, then 1 - (2 - d)^3 / 6; its speed is sampled at the weights' mean distance over the
 * film, the integral of y k over that of k (the sublayer), and at their geometric mean (the log law), which tend to
 * d / 2 and d / e for a thin film and to {@link LIQUID_FACE_WALL_DEPTH} for a full face. d comes from theta by four
 * Newton steps below one cell and in closed form above it.
 */
export function wallFilmDepth(theta: number, out: { linear: number; log: number }): void {
  if (!(theta < 1)) {
    out.linear = LIQUID_FACE_WALL_DEPTH.linear;
    out.log = LIQUID_FACE_WALL_DEPTH.log;
    return;
  }
  const t = Math.max(theta, 1e-6);
  let first: number, logs: number;
  if (t <= 5 / 6) {
    let d = t;
    for (let k = 0; k < 4; k++) d -= (d - (d * d * d) / 6 - t) / (1 - (d * d) / 2);
    const l = Math.log(d),
      d3 = d * d * d;
    first = (d * d) / 2 - (d3 * d) / 8;
    logs = d * l - d - (d3 * l) / 6 + d3 / 18;
  } else {
    const w = Math.cbrt(6 * (1 - t)),
      d = 2 - w,
      l = Math.log(d);
    first = 7 / 12 - (w * w * w) / 3 + (w * w * w * w) / 8;
    logs =
      -17 / 18 + 0.5 * (4 * d * l - 4 * d - 2 * d * d * l + d * d + (d * d * d * l) / 3 - (d * d * d) / 9 + 28 / 9);
  }
  out.linear = first / t;
  out.log = Math.exp(logs / t);
}

/**
 * The friction velocity u* = sqrt(tau / rho) of a smooth wall under liquid whose grid node on the wall slides at `u`,
 * for cells `cell` across it and kinematic viscosity `nu` (Launder and Spalding 1974's wall function): the larger of the
 * viscous sublayer's, u = u*^2 y / nu, and the log law's, u / u* = ln(E y u* / nu) / kappa, each at its own
 * `depth` (default {@link LIQUID_WALL_DEPTH}; the sublayer's holds below y+ = {@link LIQUID_WALL_CROSSOVER}, the log law's above it, and
 * the larger one is the one that holds). The log branch solves y+ ln(E y+) / kappa = u y / nu for y+ by Newton's method
 * from the crossover, where the function is increasing and convex, so the iterates approach the root from above after
 * the first step.
 */
export function wallFrictionVelocity(
  u: number,
  cell: number,
  nu: number,
  depth: { readonly linear: number; readonly log: number } = LIQUID_WALL_DEPTH,
): number {
  if (!(u > 0) || !(nu > 0) || !(cell > 0)) return 0;
  const yl = depth.linear * cell,
    yg = depth.log * cell;
  const laminar = Math.sqrt((u * nu) / yl);
  const re = (u * yg) / nu;
  if (re <= LIQUID_WALL_CROSSOVER * LIQUID_WALL_CROSSOVER) return laminar;
  let yp = LIQUID_WALL_CROSSOVER;
  for (let k = 0; k < LIQUID_WALL_ITERATIONS; k++) {
    const l = Math.log(LIQUID_WALL_E * yp);
    yp -= (yp * l - LIQUID_WALL_KAPPA * re) / (l + 1);
  }
  return Math.max(laminar, (yp * nu) / yg);
}

/**
 * The smooth walls' friction on one grid node (in place on v): a node in a wall's layers takes that wall's share of the
 * shear stress rho u*^2 the wall function gives for its own speed along the wall (the MPM traction boundary condition,
 * f_i = t times the integral of N_i over the wall), divided by the node's mass; it never reverses the node's motion along
 * the wall. The integral is the wall-normal share {@link LIQUID_WALL_SHARES} times, along each of the wall's two axes,
 * the cell times the B-spline's integral over the container's extent ({@link splineCover}), so a node at or past a side
 * wall takes only the part of the wall inside the container. `volume` is the node's liquid volume (its weight times a
 * particle's volume), so the density drops out.
 */
export function wallFriction(
  p: ResolvedLiquidParams,
  i: readonly number[],
  v: number[],
  volume: number,
  dt: number,
): void {
  if (!(volume > 0)) return;
  for (let a = 0; a < 3; a++) {
    if (!p.walls[a]) continue;
    const lo = i[a]! - LIQUID_PAD + 1,
      hi = LIQUID_PAD + p.cells[a]! + 1 - i[a]!;
    const layer = lo >= 0 && lo <= 2 ? lo : hi >= 0 && hi <= 2 ? hi : -1;
    if (layer < 0) continue;
    const b = (a + 1) % 3,
      c = (a + 2) % 3;
    const ut = Math.hypot(v[b]!, v[c]!);
    if (!(ut > 0)) continue;
    const us = wallFrictionVelocity(ut, p.cell[a]!, p.viscosity);
    let area = LIQUID_WALL_SHARES[layer]!;
    for (const e of [b, c])
      area *= p.cell[e]! * (splineCover(LIQUID_PAD + p.cells[e]! - i[e]!) - splineCover(LIQUID_PAD - i[e]!));
    const slow = Math.min(ut, (us * us * area * dt) / volume);
    v[b] = v[b]! * (1 - slow / ut);
    v[c] = v[c]! * (1 - slow / ut);
  }
}

/** Cells from a wall or collider that adhesion reaches. */
export const LIQUID_ADHESION_REACH = 2;

/**
 * The adhesion profile: 1 within half the reach of a surface, falling smoothly (a cubic Hermite step) to 0 at the
 * reach. Akinci et al. (2013) pull liquid towards a boundary the same way but leave the band next to it at zero, so
 * SPH particles are not drawn into the boundary's particles; here the walls and colliders are hard constraints on the
 * grid, and the nodes next to them, a whole cell apart, are the ones that must hold the liquid, so the profile is full
 * there.
 */
export function adhesionKernel(d: number, reach: number): number {
  if (d >= reach) return 0;
  if (d <= reach / 2) return 1;
  const t = (d - reach / 2) / (reach / 2);
  return (1 - t) * (1 - t) * (1 + 2 * t);
}

/**
 * The share of a rest-liquid node's mass that lies on the far side of a flat face t cells from the node (t > 0 inside
 * the body): the integral of the quadratic B-spline up to t, 0 below -1.5 and 1 above 1.5. A collider reads as liquid at
 * rest in the density, as the mirrored walls do, so a particle against it has its full density.
 */
export function splineCover(t: number): number {
  if (t <= -1.5) return 0;
  if (t >= 1.5) return 1;
  if (t < -0.5) return (t + 1.5) ** 3 / 6;
  if (t <= 0.5) return 1 / 6 + 0.75 * (t + 0.5) - (t * t * t + 0.125) / 3;
  return 1 - (1.5 - t) ** 3 / 6;
}

/**
 * The node indices whose mass stands for node i on one axis in the density: i itself, and its mirror across a wall it is
 * within two cells of. Mirroring the liquid's mass across each wall makes the walls read as liquid at rest, so a particle
 * at a wall has its full density (the B-spline is symmetric and every wall lies on a node). Writes them to `out` and
 * returns how many.
 */
export function wallMirrors(p: ResolvedLiquidParams, a: number, i: number, out: number[]): number {
  const lo = LIQUID_PAD,
    hi = LIQUID_PAD + p.cells[a]!;
  out[0] = i;
  let m = -1;
  if (i >= lo - 2 && i <= lo + 2) m = 2 * lo - i;
  else if (i >= hi - 2 && i <= hi + 2) m = 2 * hi - i;
  if (m < 0 || m >= p.dims[a]!) return 1;
  out[1] = m;
  return 2;
}

/**
 * Advances the CPU twin by `dt` seconds in `ceil(dt / maxSubstep)` equal substeps (at most `cap`, see
 * {@link liquidSubsteps}); returns the substeps taken. The collider impulse sums start from zero.
 */
export function stepLiquidCPU(state: LiquidState, params: ResolvedLiquidParams, dt: number, cap = Infinity): number {
  if (typeof dt !== 'number' || !Number.isFinite(dt) || dt < 0 || dt > 1)
    throw liquidError(`GPULiquid step dt is ${String(dt)}; pass seconds from 0 to 1`);
  const { n, h } = liquidSubsteps(params, dt, cap);
  state.impulses.fill(0);
  state.wall.fill(0);
  if (!n) return 0;
  emit(state, params, n * h);
  for (let s = 0; s < n; s++) substep(state, params, h);
  if (params.drains.length) compact(state);
  return n;
}

/** The emitters' particles of a frame of dt seconds, written after the live ones while there is room. */
function emit(state: LiquidState, p: ResolvedLiquidParams, dt: number): void {
  if (!p.emitters.length) return;
  const counts = emitterCounts(p, state.emission, dt);
  const at = [0, 0, 0];
  p.emitters.forEach((e, k) => {
    const n = counts[k]!;
    const kind = p.kinds[e.liquid]!;
    for (let j = 0; j < n && state.live < p.capacity; j++) {
      const slot = (state.emission[k]! + j) % e.ring;
      emitterPoint(e, slot, j, n, dt, at);
      const b = state.live * LIQUID_PARTICLE_FLOATS;
      state.particles.fill(0, b, b + LIQUID_PARTICLE_FLOATS);
      for (let a = 0; a < 3; a++) {
        state.particles[b + a] = Math.min(p.boxMax[a]!, Math.max(p.boxMin[a]!, at[a]!));
        state.particles[b + 4 + a] = e.velocity[a]!;
      }
      state.particles[b + 3] = 1;
      state.particles[b + 7] = e.liquid;
      state.particles.set(kind.color, b + LIQUID_COLOR_OFFSET);
      state.live++;
    }
  });
  advanceEmission(p, state.emission, dt, counts);
}

/** Removes the drained particles (density ratio below zero), keeping the others in order, and clears the freed slots. */
function compact(state: LiquidState): void {
  const F = LIQUID_PARTICLE_FLOATS;
  let to = 0;
  for (let i = 0; i < state.live; i++) {
    if (!(state.particles[i * F + 3]! >= 0)) continue;
    if (to !== i) state.particles.copyWithin(to * F, i * F, (i + 1) * F);
    to++;
  }
  for (let i = to; i < state.live; i++) clearSlot(state.particles, i);
  state.live = to;
}

function substep(state: LiquidState, p: ResolvedLiquidParams, dt: number): void {
  const { particles, grid, impulses } = state;
  const F = LIQUID_PARTICLE_FLOATS,
    S = LIQUID_FIXED,
    cell = p.cell;
  const [nx, ny] = p.dims;
  const k4 = [4 / (cell[0] * cell[0]), 4 / (cell[1] * cell[1]), 4 / (cell[2] * cell[2])];
  const kp = (dt * p.speedOfSound * p.speedOfSound) / LIQUID_GAMMA;
  const G = LIQUID_GRID_STRIDE;
  const mixing = p.mixing ? 1 - Math.exp(-p.mixing * dt) : 0;
  const w = new Float64Array(12);
  const base = [0, 0, 0];
  const d = [0, 0, 0];
  const kd = [0, 0, 0];
  const mx = [0, 0],
    my = [0, 0],
    mz = [0, 0];
  const at = (ix: number, iy: number, iz: number) => (ix + nx * (iy + ny * iz)) * G;
  const normal = [0, 0, 0];
  const x: [number, number, number] = [0, 0, 0];
  const hc = Math.cbrt(cell[0] * cell[1] * cell[2]);
  // d = x_i - x_p for stencil node (aa, bb, c), and kd = D^-1 d with D^-1 = diag(4 / h^2).
  const offsets = (aa: number, bb: number, c: number) => {
    d[0] = (aa - w[3]!) * cell[0];
    d[1] = (bb - w[7]!) * cell[1];
    d[2] = (c - w[11]!) * cell[2];
    for (let r = 0; r < 3; r++) kd[r] = k4[r]! * d[r]!;
  };
  grid.fill(0);
  // The accurate profile keeps its velocity on a staggered grid (Harlow and Welch 1965): component a on the faces across
  // axis a, at a node along a and a cell centre along the other two, so its pressure solve has no null modes.
  const mac = p.profile === 'accurate' ? macScratch(state, p) : undefined;
  mac?.mass.fill(0);
  mac?.wall.fill(0);
  // The 27 faces of component a round the particle at record b: their index, sign, weight and offset x_f - x_p. A face
  // past a wall is its mirror image inside (the B-spline reflected in the wall, so the weights still sum to one inside
  // the container): the same velocity for a component along the wall, the opposite one for the component across it.
  const tapN = new Int32Array(27),
    tapS = new Float64Array(27),
    tapW = new Float64Array(27),
    tapD = new Float64Array(81),
    tapWall = new Int32Array(27),
    fi = new Int32Array(9);
  const taps = (b: number, a: number): void => {
    let firstA = 0;
    for (let e = 0; e < 3; e++) {
      const first = stencil(p, particles[b + e]!, e, w, e * 4, e === a ? 0 : 0.5);
      if (e === a) firstA = first;
      for (let o = 0; o < 3; o++) fi[e * 3 + o] = foldFace(p, a, e, first + o);
    }
    for (let c = 0, t = 0; c < 3; c++)
      for (let bb = 0; bb < 3; bb++)
        for (let aa = 0; aa < 3; aa++, t++) {
          const i0 = fi[aa]!,
            i1 = fi[3 + bb]!,
            i2 = fi[6 + c]!;
          tapS[t] = i0 < 0 || i1 < 0 || i2 < 0 ? -1 : 1;
          tapN[t] = Math.abs(i0) + nx * (Math.abs(i1) + ny * Math.abs(i2));
          // A mirror image's wall: the face on the wall it was reflected in, beside it along the wall.
          tapWall[t] = -1;
          if (tapS[t]! < 0) {
            const wallAt =
              firstA + (a === 0 ? aa : a === 1 ? bb : c) < LIQUID_PAD ? LIQUID_PAD : LIQUID_PAD + p.cells[a]!;
            tapWall[t] =
              (a === 0 ? wallAt : Math.abs(i0)) +
              nx * ((a === 1 ? wallAt : Math.abs(i1)) + ny * (a === 2 ? wallAt : Math.abs(i2)));
          }
          tapW[t] = w[aa]! * w[4 + bb]! * w[8 + c]!;
          tapD[t * 3] = (aa - w[3]!) * cell[0];
          tapD[t * 3 + 1] = (bb - w[7]!) * cell[1];
          tapD[t * 3 + 2] = (c - w[11]!) * cell[2];
        }
  };

  // P2G: weight n_i += w (the number density), mass m_i += w m_p and APIC momentum (m v)_i += w m_p (v + C d), in units
  // of particleMass; the colour sums when the colours mix. Staggered: the weight, mass and colour go to the nodes as
  // before, each velocity component's mass and momentum to its own faces (Jiang et al. 2015, section 5.3).
  for (let i = 0; i < state.live; i++) {
    const b = i * F;
    if (!(particles[b + 3]! >= 0)) continue;
    const mr = p.kinds[particles[b + 7]!]!.massRatio;
    for (let a = 0; a < 3; a++) base[a] = stencil(p, particles[b + a]!, a, w, a * 4);
    for (let c = 0; c < 3; c++)
      for (let bb = 0; bb < 3; bb++)
        for (let aa = 0; aa < 3; aa++) {
          const weight = w[aa]! * w[4 + bb]! * w[8 + c]!;
          offsets(aa, bb, c);
          const node = at(base[0]! + aa, base[1]! + bb, base[2]! + c);
          grid[node] += fixed(weight, S);
          grid[node + 1] += fixed(weight * mr, S);
          for (let r = 0; r < 3; r++) {
            const row = b + 8 + r * 3;
            const cd = particles[row]! * d[0]! + particles[row + 1]! * d[1]! + particles[row + 2]! * d[2]!;
            if (!mac) grid[node + 2 + r] += fixed(weight * mr * (particles[b + 4 + r]! + cd), S);
            if (mixing) grid[node + 5 + r] += fixed(weight * particles[b + LIQUID_COLOR_OFFSET + r]!, S);
          }
        }
    if (mac)
      for (let a = 0; a < 3; a++) {
        taps(b, a);
        const row = b + 8 + a * 3;
        for (let t = 0; t < 27; t++) {
          const cd =
            particles[row]! * tapD[t * 3]! +
            particles[row + 1]! * tapD[t * 3 + 1]! +
            particles[row + 2]! * tapD[t * 3 + 2]!;
          mac.mass[tapN[t]! * 3 + a] += fixed(tapW[t]! * mr, S);
          grid[tapN[t]! * G + 2 + a] += fixed(tapS[t]! * tapW[t]! * mr * (particles[b + 4 + a]! + cd), S);
          // The wall turns the mirror image's momentum back: the liquid loses it twice over.
          if (tapWall[t]! >= 0)
            mac.wall[tapWall[t]! * 3 + a] =
              mac.wall[tapWall[t]! * 3 + a]! - 2 * tapW[t]! * mr * (particles[b + 4 + a]! + cd);
        }
      }
  }

  // P2G, stress: density from the grid's mass (mirrored across the walls), Tait pressure (zero below rest density) and
  // viscous stress; the momentum term is -dt vol sigma D^-1 d.
  for (let i = 0; i < state.live; i++) {
    const b = i * F;
    if (!(particles[b + 3]! >= 0)) continue;
    for (let a = 0; a < 3; a++) base[a] = stencil(p, particles[b + a]!, a, w, a * 4);
    let rho = 0;
    let near = 0;
    for (let k = 0; k < p.colliders.length; k++) {
      x[0] = particles[b]!;
      x[1] = particles[b + 1]!;
      x[2] = particles[b + 2]!;
      if (colliderDistance(p.colliders[k]!, x, normal) < GHOST_REACH * hc) near |= 1 << k;
    }
    for (let c = 0; c < 3; c++)
      for (let bb = 0; bb < 3; bb++)
        for (let aa = 0; aa < 3; aa++) {
          const kx = wallMirrors(p, 0, base[0]! + aa, mx),
            ky = wallMirrors(p, 1, base[1]! + bb, my),
            kz = wallMirrors(p, 2, base[2]! + c, mz);
          let m = 0;
          for (let z = 0; z < kz; z++)
            for (let y = 0; y < ky; y++) for (let x = 0; x < kx; x++) m += grid[at(mx[x]!, my[y]!, mz[z]!)]!;
          let ghost = 0;
          if (near) {
            x[0] = p.origin[0] + (base[0]! + aa) * cell[0];
            x[1] = p.origin[1] + (base[1]! + bb) * cell[1];
            x[2] = p.origin[2] + (base[2]! + c) * cell[2];
            for (let k = 0; k < p.colliders.length; k++)
              if (near & (1 << k)) ghost += splineCover(-colliderDistance(p.colliders[k]!, x, normal) / hc);
          }
          rho += w[aa]! * w[4 + bb]! * w[8 + c]! * (m / S + ghost * p.restDensity);
        }
    const ratio = rho / p.restDensity;
    particles[b + 3] = ratio;
    const capped = Math.min(Math.fround(ratio), LIQUID_MAX_RATIO);
    // Each liquid's Tait pressure on the shared number density (Solenthaler and Pajarola 2008) and its own viscosity.
    const kind = p.kinds[particles[b + 7]!]!;
    const pc = p.profile === 'fast' && capped > 1 ? (kind.massRatio * kp * (capped ** LIQUID_GAMMA - 1)) / capped : 0;
    const kv = dt * kind.viscosity * kind.massRatio;
    if (mac) {
      // Staggered: row a of the viscous stress goes to component a's faces.
      for (let a = 0; a < 3; a++) {
        taps(b, a);
        const row = b + 8 + a * 3;
        for (let t = 0; t < 27; t++) {
          const k0 = k4[0]! * tapD[t * 3]!,
            k1 = k4[1]! * tapD[t * 3 + 1]!,
            k2 = k4[2]! * tapD[t * 3 + 2]!;
          const cd = particles[row]! * k0 + particles[row + 1]! * k1 + particles[row + 2]! * k2;
          const ctd = particles[b + 8 + a]! * k0 + particles[b + 11 + a]! * k1 + particles[b + 14 + a]! * k2;
          grid[tapN[t]! * G + 2 + a] += fixed(tapS[t]! * tapW[t]! * -kv * (cd + ctd), S);
          if (tapWall[t]! >= 0)
            mac.wall[tapWall[t]! * 3 + a] = mac.wall[tapWall[t]! * 3 + a]! + 2 * tapW[t]! * kv * (cd + ctd);
        }
      }
      continue;
    }
    for (let c = 0; c < 3; c++)
      for (let bb = 0; bb < 3; bb++)
        for (let aa = 0; aa < 3; aa++) {
          const weight = w[aa]! * w[4 + bb]! * w[8 + c]!;
          offsets(aa, bb, c);
          const node = at(base[0]! + aa, base[1]! + bb, base[2]! + c);
          for (let r = 0; r < 3; r++) {
            // (C + C^T) kd, row r: C[r] . kd plus column r of C . kd.
            const row = b + 8 + r * 3;
            const cd = particles[row]! * kd[0]! + particles[row + 1]! * kd[1]! + particles[row + 2]! * kd[2]!;
            const ctd =
              particles[b + 8 + r]! * kd[0]! + particles[b + 11 + r]! * kd[1]! + particles[b + 14 + r]! * kd[2]!;
            grid[node + 2 + r] += fixed(weight * (pc * kd[r]! - kv * (cd + ctd)), S);
          }
        }
  }

  // Surface tension: per node the gradient of c, the density over rest density with the walls mirrored and the
  // colliders read as liquid at rest (as in the stress pass), by central differences.
  const surf = p.surfaceTension ? liquidSurfaceNormals(p, grid) : undefined;
  const ks = (dt * p.surfaceTension) / p.density;
  const f3 = [0, 0, 0];

  // Grid update: velocity, gravity, surface tension, the pointer, adhesion, the speed limit, the colliders, the walls.
  const vmax = p.cellSize / dt;
  const wv = [0, 0, 0],
    wi = [0, 0, 0];
  const pointer = p.pointer;
  const lo = LIQUID_PAD;
  if (mac) {
    macGrid(state, p, dt, mac, surf);
    macBoundary(state, p, dt, mac);
    macProject(state, p, dt, mac);
  }
  for (let iz = 0, node = 0; !mac && iz < p.dims[2]; iz++)
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++, node += G) {
        const mf = grid[node + 1]!;
        if (mf <= 0) {
          grid.fill(0, node, node + G);
          continue;
        }
        const m = mf / S;
        const count = grid[node]! / S;
        let vx = grid[node + 2]! / S / m + p.gravity[0] * dt,
          vy = grid[node + 3]! / S / m + p.gravity[1] * dt,
          vz = grid[node + 4]! / S / m + p.gravity[2] * dt;
        x[0] = p.origin[0] + ix * cell[0];
        x[1] = p.origin[1] + iy * cell[1];
        x[2] = p.origin[2] + iz * cell[2];
        if (surf) {
          // The continuum surface force in its conservative form (Lafaurie et al. 1994): f = div T with the capillary
          // tensor T = sigma (|grad c| I - grad c grad c^T / |grad c|), which equals sigma kappa grad c (Brackbill et al.
          // 1992) but needs no unit normal where |grad c| is small. The acceleration is f / rho at the node, so the
          // force's integral across the surface is the Laplace jump; a node under LIQUID_TENSION_FLOOR of rest density
          // (the far edge of the particles' spread) is pushed as one at that density, so near-empty nodes are not flung.
          surfaceForce(p, surf, ix, iy, iz, f3);
          const cw = 1 / (Math.max(count / p.restDensity, LIQUID_TENSION_FLOOR) * (m / Math.max(count, 1e-30)));
          vx += ks * cw * f3[0]!;
          vy += ks * cw * f3[1]!;
          vz += ks * cw * f3[2]!;
        }
        if (pointer) {
          const ex = x[0] - pointer.position[0],
            ey = x[1] - pointer.position[1],
            ez = x[2] - pointer.position[2];
          const q = (ex * ex + ey * ey + ez * ez) / (pointer.radius * pointer.radius);
          if (q < 1) {
            const k = 1 - Math.exp(-pointer.strength * (1 - q) * (1 - q) * dt);
            vx += (pointer.velocity[0] - vx) * k;
            vy += (pointer.velocity[1] - vy) * k;
            vz += (pointer.velocity[2] - vz) * k;
          }
        }
        // Adhesion: liquid one to two cells from a wall is pulled towards it.
        if (p.adhesion) {
          const reach = LIQUID_ADHESION_REACH * p.cellSize;
          for (let a = 0; a < 3; a++) {
            const pull =
              p.adhesion *
              dt *
              (adhesionKernel(x[a]! - p.boxMin[a]!, reach) - adhesionKernel(p.boxMax[a]! - x[a]!, reach));
            if (a === 0) vx -= pull;
            else if (a === 1) vy -= pull;
            else vz -= pull;
          }
        }
        const speed = Math.hypot(vx, vy, vz);
        if (speed > vmax) {
          vx *= vmax / speed;
          vy *= vmax / speed;
          vz *= vmax / speed;
        }
        for (let k = 0; k < p.colliders.length; k++) {
          const c = p.colliders[k]!;
          const sd = colliderDistance(c, x, normal);
          if (p.adhesion && sd > 0) {
            // Adhesion to the collider: the liquid is pulled in along -n and the body takes the opposite pull.
            const a = p.adhesion * dt * adhesionKernel(sd, LIQUID_ADHESION_REACH * p.cellSize);
            if (a > 0) {
              vx -= a * normal[0]!;
              vy -= a * normal[1]!;
              vz -= a * normal[2]!;
              const rx = x[0] - c.position[0],
                ry = x[1] - c.position[1],
                rz = x[2] - c.position[2];
              const jx = m * a * normal[0]!,
                jy = m * a * normal[1]!,
                jz = m * a * normal[2]!;
              const o = k * 6,
                FS = LIQUID_FORCE_FIXED;
              impulses[o] += fixed(jx, FS);
              impulses[o + 1] += fixed(jy, FS);
              impulses[o + 2] += fixed(jz, FS);
              impulses[o + 3] += fixed(ry * jz - rz * jy, FS);
              impulses[o + 4] += fixed(rz * jx - rx * jz, FS);
              impulses[o + 5] += fixed(rx * jy - ry * jx, FS);
            }
          }
          if (sd >= 0) continue;
          const rx = x[0] - c.position[0],
            ry = x[1] - c.position[1],
            rz = x[2] - c.position[2];
          const [ax, ay, az] = c.angularVelocity;
          const bx = c.velocity[0] + ay * rz - az * ry,
            by = c.velocity[1] + az * rx - ax * rz,
            bz = c.velocity[2] + ax * ry - ay * rx;
          let tx = vx - bx,
            ty = vy - by,
            tz = vz - bz;
          const vn = tx * normal[0]! + ty * normal[1]! + tz * normal[2]!;
          if (vn >= 0) continue;
          tx -= vn * normal[0]!;
          ty -= vn * normal[1]!;
          tz -= vn * normal[2]!;
          const lt = Math.hypot(tx, ty, tz);
          const keep = lt > 1e-9 ? Math.max(0, 1 - (c.friction * -vn) / lt) : 0;
          const nvx = bx + tx * keep,
            nvy = by + ty * keep,
            nvz = bz + tz * keep;
          // The body takes the opposite of the liquid's change of momentum, and its moment about the centre.
          const jx = -m * (nvx - vx),
            jy = -m * (nvy - vy),
            jz = -m * (nvz - vz);
          const o = k * 6,
            FS = LIQUID_FORCE_FIXED;
          impulses[o] += fixed(jx, FS);
          impulses[o + 1] += fixed(jy, FS);
          impulses[o + 2] += fixed(jz, FS);
          impulses[o + 3] += fixed(ry * jz - rz * jy, FS);
          impulses[o + 4] += fixed(rz * jx - rx * jz, FS);
          impulses[o + 5] += fixed(rx * jy - ry * jx, FS);
          vx = nvx;
          vy = nvy;
          vz = nvz;
        }
        // Walls: no node on or past a wall moves further out, and the smooth walls' friction slows the liquid along them.
        if ((ix <= lo && vx < 0) || (ix >= lo + p.cells[0] && vx > 0)) vx = 0;
        if ((iy <= lo && vy < 0) || (iy >= lo + p.cells[1] && vy > 0)) vy = 0;
        if ((iz <= lo && vz < 0) || (iz >= lo + p.cells[2] && vz > 0)) vz = 0;
        if (p.walls[0] || p.walls[1] || p.walls[2]) {
          wv[0] = vx;
          wv[1] = vy;
          wv[2] = vz;
          wi[0] = ix;
          wi[1] = iy;
          wi[2] = iz;
          wallFriction(p, wi, wv, (count * cell[0] * cell[1] * cell[2]) / p.restDensity, dt);
          vx = wv[0]!;
          vy = wv[1]!;
          vz = wv[2]!;
        }
        grid[node] = Math.fround(vx);
        grid[node + 1] = Math.fround(vy);
        grid[node + 2] = Math.fround(vz);
        grid[node + 3] = m;
        grid[node + 4] = count;
      }

  // G2P: velocity and APIC C = sum w v (D^-1 d)^T, advect, out of the colliders, inside the walls.
  for (let i = 0; i < state.live; i++) {
    const b = i * F;
    if (!(particles[b + 3]! >= 0)) continue;
    for (let a = 0; a < 3; a++) base[a] = stencil(p, particles[b + a]!, a, w, a * 4);
    let vx = 0,
      vy = 0,
      vz = 0;
    const B = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const tint = [0, 0, 0];
    let around = 0;
    for (let c = 0; c < 3; c++)
      for (let bb = 0; bb < 3; bb++)
        for (let aa = 0; aa < 3; aa++) {
          const weight = w[aa]! * w[4 + bb]! * w[8 + c]!;
          offsets(aa, bb, c);
          const node = at(base[0]! + aa, base[1]! + bb, base[2]! + c);
          if (mixing) {
            around += weight * grid[node + 4]!;
            for (let r = 0; r < 3; r++) tint[r] = tint[r]! + (weight * grid[node + 5 + r]!) / S;
          }
          if (mac) continue;
          const gx = grid[node]!,
            gy = grid[node + 1]!,
            gz = grid[node + 2]!;
          vx += weight * gx;
          vy += weight * gy;
          vz += weight * gz;
          for (let r = 0; r < 3; r++) {
            B[r] = B[r]! + weight * gx * kd[r]!;
            B[3 + r] = B[3 + r]! + weight * gy * kd[r]!;
            B[6 + r] = B[6 + r]! + weight * gz * kd[r]!;
          }
        }
    const v = [vx, vy, vz];
    if (mac)
      for (let a = 0; a < 3; a++) {
        taps(b, a);
        for (let t = 0; t < 27; t++) {
          const u = tapW[t]! * tapS[t]! * grid[tapN[t]! * G + a]!;
          v[a] = v[a]! + u;
          // Reading a mirror image hands the wall twice what the face would have given the particle.
          if (tapWall[t]! >= 0)
            mac.wall[tapWall[t]! * 3 + a] =
              mac.wall[tapWall[t]! * 3 + a]! + 2 * u * p.kinds[particles[b + 7]!]!.massRatio;
          for (let r = 0; r < 3; r++) B[a * 3 + r] = B[a * 3 + r]! + u * k4[r]! * tapD[t * 3 + r]!;
        }
      }
    for (let a = 0; a < 3; a++) x[a] = particles[b + a]! + v[a]! * dt;
    // A particle that entered a collider goes back to its surface and loses its speed into it; the body takes that
    // momentum, so every push of the body on the liquid is counted (the grid's and this one).
    for (let k = 0; k < p.colliders.length; k++) {
      const c = p.colliders[k]!;
      const sdf = colliderDistance(c, x, normal);
      if (sdf >= 0) continue;
      for (let a = 0; a < 3; a++) x[a] = x[a]! - sdf * normal[a]!;
      const rx = x[0] - c.position[0],
        ry = x[1] - c.position[1],
        rz = x[2] - c.position[2];
      const [ax, ay, az] = c.angularVelocity;
      const vn =
        (v[0]! - (c.velocity[0] + ay * rz - az * ry)) * normal[0]! +
        (v[1]! - (c.velocity[1] + az * rx - ax * rz)) * normal[1]! +
        (v[2]! - (c.velocity[2] + ax * ry - ay * rx)) * normal[2]!;
      if (vn >= 0) continue;
      for (let a = 0; a < 3; a++) v[a] = v[a]! - vn * normal[a]!;
      const mr = p.kinds[particles[b + 7]!]!.massRatio;
      const jx = mr * vn * normal[0]!,
        jy = mr * vn * normal[1]!,
        jz = mr * vn * normal[2]!;
      const o = k * 6,
        FS = LIQUID_FORCE_FIXED;
      impulses[o] += fixed(jx, FS);
      impulses[o + 1] += fixed(jy, FS);
      impulses[o + 2] += fixed(jz, FS);
      impulses[o + 3] += fixed(ry * jz - rz * jy, FS);
      impulses[o + 4] += fixed(rz * jx - rx * jz, FS);
      impulses[o + 5] += fixed(rx * jy - ry * jx, FS);
    }
    for (let a = 0; a < 3; a++) {
      if (x[a]! < p.boxMin[a]!) {
        x[a] = p.boxMin[a]!;
        if (v[a]! < 0) v[a] = 0;
      } else if (x[a]! > p.boxMax[a]!) {
        x[a] = p.boxMax[a]!;
        if (v[a]! > 0) v[a] = 0;
      }
      particles[b + a] = x[a]!;
      particles[b + 4 + a] = v[a]!;
      particles[b + 8 + a * 3] = B[a * 3]!;
      particles[b + 9 + a * 3] = B[a * 3 + 1]!;
      particles[b + 10 + a * 3] = B[a * 3 + 2]!;
      // Mixing: the colour relaxes towards the weighted mean colour of the liquid round it.
      if (mixing && around > 0) {
        const o = b + LIQUID_COLOR_OFFSET + a;
        particles[o] = particles[o]! + (tint[a]! / around - particles[o]!) * mixing;
      }
    }
    // A particle that entered a drain is gone: its density ratio below zero marks it until the frame's compaction.
    for (const d of p.drains) if (d.enabled && inDrain(d, x)) particles[b + 3] = -1;
  }
  if (mac) for (let k = 0; k < state.wall.length; k++) state.wall[k] = state.wall[k]! + mac.wall[k]! * p.particleMass;
}

/** Grid cells of the accurate profile's pressure solve: one fewer than the nodes on each axis. */
export function liquidCells(p: ResolvedLiquidParams): number {
  return (p.dims[0] - 1) * (p.dims[1] - 1) * (p.dims[2] - 1);
}

/** A face holds liquid, and takes part in the pressure solve, from this mass in particles up (16 fixed-point units). */
export const LIQUID_FACE_MASS = 16 / LIQUID_FIXED;

/**
 * The index of the face of component `a` that stands for face `i` along axis `b`: itself inside the container, else its
 * mirror image in the wall it is past. Along its own axis a face lies on a node, so node i mirrors to 2 wall - i and its
 * velocity changes sign (returned as minus the index); along the other axes it lies at a cell centre, so cell i mirrors
 * to 2 wall - 1 - i.
 */
export function foldFace(p: ResolvedLiquidParams, a: number, b: number, i: number): number {
  const lo = LIQUID_PAD,
    hi = lo + p.cells[b]!;
  if (a === b) return i < lo ? -(2 * lo - i) : i > hi ? -(2 * hi - i) : i;
  return i < lo ? 2 * lo - 1 - i : i >= hi ? 2 * hi - 1 - i : i;
}

/** A face the colliders leave less than this share of open counts as closed. */
export const LIQUID_FACE_OPEN = 0.02;

/** The accurate profile's staggered fields, three per grid index (the faces across x, y and z that start at the node). */
interface MacScratch {
  /** Mass per face: fixed-point sums while particles scatter, then particle masses. */
  mass: Float64Array;
  /** Velocity per face after the colliders and walls, then projected. */
  vel: Float64Array;
  /** Per face: the velocity it gains per unit of minus the pressure gradient (rest density over its density). */
  W: Float64Array;
  /** Per face: the share of it the colliders cover (1 on a wall), which is their share of the pressure's push. */
  share: Float64Array;
  /** Per face: the collider that covers most of it, or -1. */
  who: Int8Array;
  /** Per face: the flow through it for the cells' divergence, its own velocity on its open share and the body's on the rest. */
  flux: Float64Array;
  /** Per face: 1 when it holds no liquid and nothing closes it, so the cells on either side are air. */
  open: Uint8Array;
  /** Per node: its weight with the wall mirrors over rest density plus the colliders' cover, and that cover alone. */
  color: Float64Array;
  cover: Float64Array;
  /** The walls' push on the liquid per wall face of this substep, in particle masses times m/s (see LiquidState.wall). */
  wall: Float64Array;
}
const scratch = new WeakMap<LiquidState, MacScratch>();
function macScratch(state: LiquidState, p: ResolvedLiquidParams): MacScratch {
  let m = scratch.get(state);
  if (!m || m.color.length !== p.nodes) {
    const f = () => new Float64Array(p.nodes * 3);
    m = {
      mass: f(),
      vel: f(),
      W: f(),
      share: f(),
      who: new Int8Array(p.nodes * 3),
      flux: f(),
      open: new Uint8Array(p.nodes * 3),
      color: new Float64Array(p.nodes),
      cover: new Float64Array(p.nodes),
      wall: f(),
    };
    scratch.set(state, m);
  }
  return m;
}

/** Adds impulse j along axis a on collider k at lever arm r (from its centre) to the fixed-point sums. */
function axisImpulse(impulses: Float64Array, k: number, a: number, r: readonly number[], j: number): void {
  const o = k * 6,
    b = (a + 1) % 3,
    c = (a + 2) % 3;
  impulses[o + a] += fixed(j, LIQUID_FORCE_FIXED);
  // r x (j e_a): no moment about a, r_c j about b and -r_b j about c.
  impulses[o + 3 + b] += fixed(r[c]! * j, LIQUID_FORCE_FIXED);
  impulses[o + 3 + c] += fixed(-r[b]! * j, LIQUID_FORCE_FIXED);
}

/**
 * The staggered grid update: each face's velocity from its momentum and mass, then gravity, surface tension (the mean of
 * its four corner nodes' continuum surface force), the pointer, adhesion to the walls and the speed limit, each on the
 * face's own component at the face's own place.
 */
function macGrid(
  state: LiquidState,
  p: ResolvedLiquidParams,
  dt: number,
  mac: MacScratch,
  surf: Float64Array | undefined,
): void {
  const { grid } = state;
  const [nx, ny, nz] = p.dims;
  const G = LIQUID_GRID_STRIDE,
    S = LIQUID_FIXED,
    cell = p.cell;
  const ks = (dt * p.surfaceTension) / p.density;
  const vmax = p.cellSize / dt;
  const pointer = p.pointer;
  const reach = LIQUID_ADHESION_REACH * p.cellSize;
  const f3 = [0, 0, 0],
    x = [0, 0, 0],
    i3 = [0, 0, 0],
    v3 = [0, 0, 0];
  for (let iz = 0, n = 0; iz < nz; iz++)
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++, n++) {
        const o = n * G;
        const m = grid[o + 1]! / S,
          count = grid[o]! / S;
        // The mean mass of a particle here, in particle masses (1 for one liquid).
        const ratio = count > 0 ? m / count : 1;
        i3[0] = ix;
        i3[1] = iy;
        i3[2] = iz;
        for (let a = 0; a < 3; a++) {
          const mf = mac.mass[n * 3 + a]! / S;
          mac.mass[n * 3 + a] = mf;
          v3[a] = 0;
          if (!(mf > 0)) continue;
          let v = grid[o + 2 + a]! / S / mf + p.gravity[a]! * dt;
          for (let e = 0; e < 3; e++) x[e] = p.origin[e]! + (i3[e]! + (e === a ? 0 : 0.5)) * cell[e]!;
          if (surf) {
            const b = (a + 1) % 3,
              c = (a + 2) % 3;
            let f = 0;
            for (let k = 0; k < 4; k++) {
              i3[b] = i3[b]! + (k & 1);
              i3[c] = i3[c]! + (k >> 1);
              if (i3[b]! < p.dims[b]! && i3[c]! < p.dims[c]!) {
                surfaceForce(p, surf, i3[0]!, i3[1]!, i3[2]!, f3);
                f += 0.25 * f3[a]!;
              }
              i3[b] = i3[b]! - (k & 1);
              i3[c] = i3[c]! - (k >> 1);
            }
            v += (ks * f * p.restDensity) / Math.max(mf, LIQUID_TENSION_FLOOR * p.restDensity * ratio);
          }
          if (pointer) {
            const ex = x[0]! - pointer.position[0],
              ey = x[1]! - pointer.position[1],
              ez = x[2]! - pointer.position[2];
            const q = (ex * ex + ey * ey + ez * ez) / (pointer.radius * pointer.radius);
            if (q < 1) v += (pointer.velocity[a]! - v) * (1 - Math.exp(-pointer.strength * (1 - q) * (1 - q) * dt));
          }
          if (p.adhesion)
            v -=
              p.adhesion *
              dt *
              (adhesionKernel(x[a]! - p.boxMin[a]!, reach) - adhesionKernel(p.boxMax[a]! - x[a]!, reach));
          v3[a] = Math.min(vmax, Math.max(-vmax, v));
        }
        grid[o] = Math.fround(v3[0]!);
        grid[o + 1] = Math.fround(v3[1]!);
        grid[o + 2] = Math.fround(v3[2]!);
        grid[o + 3] = m;
        grid[o + 4] = count;
      }
}

/**
 * The staggered grid's boundaries, per face: the colliders (adhesion towards them, and a face inside one that moves
 * into it keeps the body's normal velocity and its own tangential velocity less Coulomb friction, read with the other
 * two components as the mean of the four faces round it; the body takes the opposite impulse), the walls (no flow
 * through a wall; a smooth wall's whole shear on the first layer of faces along it, where the reflected B-spline puts
 * the traction boundary condition's weight, by the wall function at the face's {@link wallFilmDepth}), and what the
 * pressure solve needs: W, the share of the face a collider closes, the flow through the face, and whether it is open
 * to the air.
 *
 * A collider takes the share of a face it covers (the variational coupling of Batty, Bertails and Bridson 2007, with
 * the B-spline's cover of the collider as the face's solid fraction, the same cover that reads a collider as liquid at
 * rest in the density): with the open share o = 1 - cover, the flow through the face is o times its own velocity plus
 * (1 - o) times the body's, the face holds rest density times o when full (so W = rest o / mass), the face's weight in
 * the solve's operator is o W, and the body takes (1 - o) of the pressure's push on the face. The liquid's share and
 * the body's add up to the whole push, so liquid and body keep their momentum between them, and the force on a body
 * changes smoothly as it moves through the grid. A face under {@link LIQUID_FACE_OPEN} open is closed.
 *
 * W is rest density over the face's density, the free surface of the ghost fluid method (Gibou et al. 2002; Enright et
 * al. 2003): a face between a liquid cell and the air is only partly liquid, by theta, so the same pressure difference
 * moves it 1 / theta as fast, and the pressure is zero at the liquid's edge and not at the next cell's centre. Here theta
 * is the face's own mass over the mass it would hold when full (rest density less the part a collider covers), which the
 * particles give without a level set, and it makes the pressure's push on a face V (p_below - p_above) / h whatever
 * the face's mass, so the pushes of a row of faces cancel in pairs and the liquid's momentum is kept.
 */
function macBoundary(state: LiquidState, p: ResolvedLiquidParams, dt: number, mac: MacScratch): void {
  const { grid, impulses } = state;
  const [nx, ny, nz] = p.dims;
  const G = LIQUID_GRID_STRIDE,
    lo = LIQUID_PAD,
    cell = p.cell,
    rest = p.restDensity;
  const hc = Math.cbrt(cell[0] * cell[1] * cell[2]);
  const strides = [1, nx, nx * ny];
  const x: [number, number, number] = [0, 0, 0],
    normal = [0, 0, 0],
    i3 = [0, 0, 0],
    t3 = [0, 0, 0],
    r3 = [0, 0, 0];
  const mx = [0, 0],
    my = [0, 0],
    mz = [0, 0];
  const depth = { linear: 0, log: 0 };
  // Component b at face (n, a): the mean of the four b-faces round it that hold liquid, or `none`.
  const other = (n: number, a: number, b: number, none: number): number => {
    let sum = 0,
      k = 0;
    for (let q = 0; q < 4; q++) {
      const ia = i3[a]! - (q & 1),
        ib = i3[b]! + (q >> 1);
      if (ia < 0 || ib >= p.dims[b]!) continue;
      const at = n - (q & 1) * strides[a]! + (q >> 1) * strides[b]!;
      if (!(mac.mass[at * 3 + b]! > 0)) continue;
      sum += grid[at * G + b]!;
      k++;
    }
    return k ? sum / k : none;
  };
  for (let iz = 0, n = 0; iz < nz; iz++)
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++, n++) {
        i3[0] = ix;
        i3[1] = iy;
        i3[2] = iz;
        // The node: its weight with the wall mirrors and the colliders' cover, for the cells' density.
        const kx = wallMirrors(p, 0, ix, mx),
          ky = wallMirrors(p, 1, iy, my),
          kz = wallMirrors(p, 2, iz, mz);
        let weight = 0;
        for (let c = 0; c < kz; c++)
          for (let b = 0; b < ky; b++)
            for (let a = 0; a < kx; a++) weight += grid[(mx[a]! + nx * (my[b]! + ny * mz[c]!)) * G + 4]!;
        let cover = 0;
        if (p.colliders.length) {
          for (let e = 0; e < 3; e++) x[e] = p.origin[e]! + i3[e]! * cell[e]!;
          for (const c of p.colliders) cover += splineCover(-colliderDistance(c, x, normal) / hc);
        }
        mac.color[n] = weight / rest + cover;
        mac.cover[n] = cover;
        const count = grid[n * G + 4]!;
        const ratio = count > 0 ? grid[n * G + 3]! / count : 1;
        for (let a = 0; a < 3; a++) {
          const f = n * 3 + a;
          const mf = mac.mass[f]!;
          let v = grid[n * G + a]!;
          const b = (a + 1) % 3,
            c = (a + 2) % 3;
          const wallFace = i3[a]! <= lo || i3[a]! >= lo + p.cells[a]!;
          const out =
            i3[b]! < lo ||
            i3[b]! >= lo + p.cells[b]! ||
            i3[c]! < lo ||
            i3[c]! >= lo + p.cells[c]! ||
            i3[a]! > lo + p.cells[a]!;
          for (let e = 0; e < 3; e++) x[e] = p.origin[e]! + (i3[e]! + (e === a ? 0 : 0.5)) * cell[e]!;
          let covered = 0,
            most = 0,
            who = -1,
            bodyA = 0;
          for (let k = 0; k < p.colliders.length; k++) {
            const col = p.colliders[k]!;
            const sd = colliderDistance(col, x, normal);
            const ck = splineCover(-sd / hc);
            covered += ck;
            for (let e = 0; e < 3; e++) r3[e] = x[e]! - col.position[e]!;
            if (ck > most) {
              most = ck;
              who = k;
              const [wx, wy, wz] = col.angularVelocity;
              bodyA =
                a === 0
                  ? col.velocity[0] + wy * r3[2]! - wz * r3[1]!
                  : a === 1
                    ? col.velocity[1] + wz * r3[0]! - wx * r3[2]!
                    : col.velocity[2] + wx * r3[1]! - wy * r3[0]!;
            }
            if (p.adhesion && sd > 0 && mf > 0) {
              // Adhesion to the collider: the liquid is pulled in along -n and the body takes the opposite pull.
              const pull = p.adhesion * dt * adhesionKernel(sd, LIQUID_ADHESION_REACH * p.cellSize) * normal[a]!;
              if (pull) {
                v -= pull;
                axisImpulse(impulses, k, a, r3, mf * pull);
              }
            }
            if (sd >= 0) continue;
            const [wx, wy, wz] = col.angularVelocity;
            const body = [
              col.velocity[0] + wy * r3[2]! - wz * r3[1]!,
              col.velocity[1] + wz * r3[0]! - wx * r3[2]!,
              col.velocity[2] + wx * r3[1]! - wy * r3[0]!,
            ];
            if (!(mf > 0)) {
              // An empty face inside a body moves with it.
              v = body[a]!;
              continue;
            }
            t3[a] = v - body[a]!;
            t3[b] = other(n, a, b, body[b]!) - body[b]!;
            t3[c] = other(n, a, c, body[c]!) - body[c]!;
            const vn = t3[0]! * normal[0]! + t3[1]! * normal[1]! + t3[2]! * normal[2]!;
            if (vn >= 0) continue;
            for (let e = 0; e < 3; e++) t3[e] = t3[e]! - vn * normal[e]!;
            const lt = Math.hypot(t3[0]!, t3[1]!, t3[2]!);
            const keep = lt > 1e-9 ? Math.max(0, 1 - (col.friction * -vn) / lt) : 0;
            const nv = body[a]! + t3[a]! * keep;
            // The body takes the opposite of the liquid's change of momentum.
            axisImpulse(impulses, k, a, r3, -mf * (nv - v));
            v = nv;
          }
          // The open share of the face.
          let alpha = 1 - Math.min(covered, 1);
          if (alpha < LIQUID_FACE_OPEN) alpha = 0;
          // A wall face keeps none of the momentum it was given: the wall took it.
          if (wallFace && !out && mf > 0) mac.wall[f] = mac.wall[f]! - mf * v;
          if (wallFace || out) v = 0;
          else if (mf > 0)
            for (let q = 0; q < 2; q++) {
              // A smooth wall across axis e: the first layer of faces along it takes its shear.
              const e = q ? c : b,
                third = q ? b : c;
              if (!p.walls[e] || (i3[e]! !== lo && i3[e]! !== lo + p.cells[e]! - 1)) continue;
              const ut = Math.hypot(v, other(n, a, third, 0));
              if (!(ut > 0)) continue;
              wallFilmDepth(mf / ratio / rest, depth);
              const us = wallFrictionVelocity(ut, cell[e]!, p.viscosity, depth);
              const volume = ((mf / ratio) * cell[0] * cell[1] * cell[2]) / rest;
              v *= 1 - Math.min(ut, (us * us * cell[a]! * cell[third]! * dt) / volume) / ut;
            }
          let W = 0,
            open = 0;
          if (wallFace || out) alpha = 0;
          else if (alpha > 0) {
            if (mf >= LIQUID_FACE_MASS) W = (rest * alpha) / mf;
            else open = 1;
          }
          mac.vel[f] = Math.fround(v);
          mac.W[f] = W;
          mac.open[f] = open;
          mac.who[f] = wallFace || out ? -1 : who;
          mac.share[f] = 1 - alpha;
          mac.flux[f] = wallFace || out ? 0 : alpha * Math.fround(v) + (1 - alpha) * bodyA;
        }
      }
}

/**
 * The accurate profile's pressure projection (Chorin 1968) on the staggered grid (Harlow and Welch 1965): one pressure
 * per cell, the divergence of a cell the difference of its two faces per axis and the gradient its transpose, so the
 * operator is the seven-point Laplacian with a weight W per face and has no null mode beside the constant. It finds the
 * kinematic pressure x (dt p / rho0) that makes the divergence of v* - W grad x equal the target on every solved cell,
 * by Jacobi-preconditioned conjugate gradients (Hestenes and Stiefel 1952) from zero. A cell is solved when it lies in
 * the container and each of its six faces either holds liquid or is closed (a wall, or inside a collider); a cell with
 * an open empty face is air at zero pressure, the free surface, whose place between the cells W carries (see
 * {@link macBoundary}). Every face that holds liquid and borders a solved cell is moved by the pressure, so no velocity
 * is copied out past the liquid afterwards; the few faces beyond them (the far edge of the particles' spread) keep
 * their own momentum. The target divergence pushes a cell packed above rest density apart by LIQUID_VOLUME_RATE of its
 * excess a substep (the drift Kugelstadt et al. 2019 correct), and draws one below it together where none of its
 * neighbours is under LIQUID_FLUID_SHARE of rest (the surface); a cell whose centre a collider covers takes neither.
 * The push the colliders hold back is their impulse, and the walls' is kept per face in `wall`.
 */
function macProject(state: LiquidState, p: ResolvedLiquidParams, dt: number, mac: MacScratch): void {
  const { grid, impulses } = state;
  const [nx, ny, nz] = p.dims;
  const cx = nx - 1,
    cy = ny - 1,
    cz = nz - 1;
  const cells = cx * cy * cz;
  const G = LIQUID_GRID_STRIDE,
    lo = LIQUID_PAD,
    rest = p.restDensity;
  const strides = [1, nx, nx * ny],
    cstrides = [1, cx, cx * cy],
    cdims = [cx, cy, cz];
  const ih = [1 / p.cell[0], 1 / p.cell[1], 1 / p.cell[2]];
  const ih2 = [ih[0]! * ih[0]!, ih[1]! * ih[1]!, ih[2]! * ih[2]!];
  // Per cell: 1 solved, 2 air; under the liquid share of rest density (the surface for the volume term); 1 / diagonal;
  // the right-hand side.
  const kind = new Uint8Array(cells),
    thin = new Uint8Array(cells),
    inv = new Float64Array(cells),
    rhs = new Float64Array(cells),
    dense = new Float64Array(cells),
    covered = new Uint8Array(cells);
  const { W, open, flux, share } = mac;
  for (let l = lo, c = 0; l < lo + p.cells[2]; l++)
    for (let j = lo; j < lo + p.cells[1]; j++)
      for (let i = lo; i < lo + p.cells[0]; i++) {
        c = i + cx * (j + cy * l);
        const n = i + nx * (j + ny * l);
        let theta = 0,
          cover = 0;
        for (let k = 0; k < 8; k++) {
          const at = n + (k & 1) + nx * ((k >> 1) & 1) + nx * ny * (k >> 2);
          theta += mac.color[at]! / 8;
          cover += mac.cover[at]! / 8;
        }
        thin[c] = theta < LIQUID_FLUID_SHARE ? 1 : 0;
        let diag = 0,
          div = 0,
          air = false;
        for (let a = 0; a < 3; a++) {
          const f0 = n * 3 + a,
            f1 = (n + strides[a]!) * 3 + a;
          if (open[f0] || open[f1]) air = true;
          diag += ((1 - share[f0]!) * W[f0]! + (1 - share[f1]!) * W[f1]!) * ih2[a]!;
          div += (flux[f1]! - flux[f0]!) * ih[a]!;
        }
        if (air) {
          kind[c] = 2;
          continue;
        }
        if (!(diag > 0)) continue;
        kind[c] = 1;
        inv[c] = 1 / diag;
        rhs[c] = -div;
        dense[c] = theta;
        covered[c] = cover >= 0.5 ? 1 : 0;
      }
  for (let c = 0; c < cells; c++) {
    if (kind[c] !== 1 || covered[c]) continue;
    const theta = dense[c]!;
    let enclosed = true;
    for (const step of cstrides) if (thin[c - step] || thin[c + step]) enclosed = false;
    rhs[c] = rhs[c]! + (LIQUID_VOLUME_RATE * (enclosed ? theta - 1 : Math.max(theta - 1, 0))) / dt;
  }
  // q = A d on the solved cells: per face W (d - d of the cell across it) / h^2, zero pressure in a cell not solved.
  const x = new Float64Array(cells),
    r = rhs.slice(),
    d = new Float64Array(cells),
    q = new Float64Array(cells);
  const matvec = (): number => {
    let dq = 0;
    for (let l = lo; l < lo + p.cells[2]; l++)
      for (let j = lo; j < lo + p.cells[1]; j++)
        for (let i = lo; i < lo + p.cells[0]; i++) {
          const c = i + cx * (j + cy * l);
          if (kind[c] !== 1) continue;
          const n = i + nx * (j + ny * l);
          let sum = 0;
          for (let a = 0; a < 3; a++) {
            const dn = c - cstrides[a]!,
              up = c + cstrides[a]!;
            const f0 = n * 3 + a,
              f1 = (n + strides[a]!) * 3 + a;
            sum +=
              ((1 - share[f0]!) * W[f0]! * (d[c]! - (kind[dn] === 1 ? d[dn]! : 0)) +
                (1 - share[f1]!) * W[f1]! * (d[c]! - (kind[up] === 1 ? d[up]! : 0))) *
              ih2[a]!;
          }
          q[c] = sum;
          dq += d[c]! * sum;
        }
    return dq;
  };
  // The multigrid's levels: the finest holds each solved cell's couplings to its solved neighbours.
  let levels: MultigridLevel[] | undefined;
  if (p.pressureSolver === 'multigrid') {
    const off = new Float64Array(cells * 6);
    for (let l = lo; l < lo + p.cells[2]; l++)
      for (let j = lo; j < lo + p.cells[1]; j++)
        for (let i = lo; i < lo + p.cells[0]; i++) {
          const c = i + cx * (j + cy * l);
          if (kind[c] !== 1) continue;
          const n = i + nx * (j + ny * l);
          for (let a = 0; a < 3; a++) {
            const f0 = n * 3 + a,
              f1 = (n + strides[a]!) * 3 + a;
            if (kind[c - cstrides[a]!] === 1) off[c * 6 + 2 * a] = (1 - share[f0]!) * W[f0]! * ih2[a]!;
            if (kind[c + cstrides[a]!] === 1) off[c * 6 + 2 * a + 1] = (1 - share[f1]!) * W[f1]! * ih2[a]!;
          }
        }
    levels = multigridLevels(cdims, off, inv);
  }
  // Conjugate gradients on A x = rhs from zero, preconditioned by one V-cycle or by the diagonal; it stops by the
  // diagonal's norm of the residual either way, so both preconditioners stop at the same answer.
  const z = levels ? levels[0]!.x : new Float64Array(cells);
  let norm = 0;
  for (let c = 0; c < cells; c++) if (kind[c] === 1) norm += r[c]! * r[c]! * inv[c]!;
  const goal = p.pressureTolerance * p.pressureTolerance * norm;
  const first = norm;
  let iterations = 0,
    rzOld = 0;
  while (iterations < p.pressureIterations && norm > goal) {
    if (levels) {
      levels[0]!.b.set(r);
      multigridCycle(levels, 0);
    } else for (let c = 0; c < cells; c++) z[c] = kind[c] === 1 ? r[c]! * inv[c]! : 0;
    let rz = 0;
    for (let c = 0; c < cells; c++) if (kind[c] === 1) rz += r[c]! * z[c]!;
    const beta = rzOld > 0 ? rz / rzOld : 0;
    for (let c = 0; c < cells; c++) d[c] = kind[c] === 1 ? z[c]! + beta * d[c]! : 0;
    const dq = matvec();
    const alpha = dq > 0 ? rz / dq : 0;
    norm = 0;
    for (let c = 0; c < cells; c++)
      if (kind[c] === 1) {
        x[c] = x[c]! + alpha * d[c]!;
        r[c] = r[c]! - alpha * q[c]!;
        norm += r[c]! * r[c]! * inv[c]!;
      }
    rzOld = rz;
    iterations++;
  }
  const rz = norm;
  // The new velocity v* - W grad x on every face that borders a solved cell; the colliders' share as their impulse and
  // the walls' as theirs.
  const r3 = [0, 0, 0],
    i3 = [0, 0, 0];
  const vel = mac.vel;
  // Minus the pressure gradient across face (n, a), by the cells either side that are solved; NaN when neither is.
  const push = (n: number, a: number): number => {
    const ix = n % nx,
      iy = Math.floor(n / nx) % ny,
      iz = Math.floor(n / (nx * ny));
    i3[0] = ix;
    i3[1] = iy;
    i3[2] = iz;
    const b = (a + 1) % 3,
      c = (a + 2) % 3;
    if (i3[b]! >= cdims[b]! || i3[c]! >= cdims[c]!) return NaN;
    const up = i3[a]! < cdims[a]! ? ix + cx * (iy + cy * iz) : -1;
    const dn = i3[a]! > 0 ? ix + cx * (iy + cy * iz) - cstrides[a]! : -1;
    const sUp = up >= 0 && kind[up] === 1,
      sDn = dn >= 0 && kind[dn] === 1;
    return sUp || sDn ? ((sDn ? x[dn]! : 0) - (sUp ? x[up]! : 0)) * ih[a]! : NaN;
  };
  for (let iz = 0, n = 0; iz < nz; iz++)
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++, n++) {
        i3[0] = ix;
        i3[1] = iy;
        i3[2] = iz;
        for (let a = 0; a < 3; a++) {
          const f = n * 3 + a;
          let v = vel[f]!;
          const g = push(n, a);
          if (!Number.isNaN(g)) {
            if (share[f]! < 1) v += W[f]! * g;
            const who = mac.who[f]!;
            if (who >= 0 && share[f]! > 0) {
              const col = p.colliders[who]!;
              for (let e = 0; e < 3; e++)
                r3[e] =
                  p.origin[e]! +
                  ((e === 0 ? ix : e === 1 ? iy : iz) + (e === a ? 0 : 0.5)) * p.cell[e]! -
                  col.position[e]!;
              axisImpulse(impulses, who, a, r3, rest * share[f]! * g);
            }
            // A wall face holds the whole push back: rest density times g, in particle masses times m/s.
            const ia = a === 0 ? ix : a === 1 ? iy : iz;
            if (ia === lo || ia === lo + p.cells[a]!) mac.wall[f] = mac.wall[f]! - rest * g;
          }
          mac.vel[f] = v;
          grid[n * G + a] = Math.fround(v);
        }
      }
  for (let c = 0; c < cells; c++) state.pressure[c] = kind[c] === 1 ? (x[c]! * p.density) / dt : 0;
  state.iterations = iterations;
  state.residual = first > 0 ? Math.sqrt(rz / first) : 0;
}

/** One level of the pressure solve's multigrid, on a grid of n cells a side (x fastest). */
interface MultigridLevel {
  n: readonly number[];
  /** Per cell: its coupling to the solved neighbour below and above on each axis (0 for none). */
  off: Float64Array;
  /** Per cell: 1 / its diagonal, 0 where the cell is not solved. */
  inv: Float64Array;
  x: Float64Array;
  b: Float64Array;
}

/**
 * The fine-grid operator applications one V-cycle and its conjugate gradient step cost, for the work count: the cells
 * of level l are 1 / 8^l of the finest's, each level but the last takes half a smoothing sweep on the way down (the
 * first half starts from zero), its residual and a sweep on the way up, 2.5, the last 1.5, and each restriction with
 * its prolongation is 16 taps a coarse cell against an application's 7; the step's own application of A is 1.
 */
export function liquidSolveWork(p: ResolvedLiquidParams): number {
  if (p.profile !== 'accurate') return 0;
  if (p.pressureSolver !== 'multigrid') return 1;
  let n = [p.dims[0] - 1, p.dims[1] - 1, p.dims[2] - 1];
  const fine = n[0]! * n[1]! * n[2]!;
  let work = 1;
  for (let l = 0; l < MULTIGRID_LEVELS; l++) {
    const cells = n[0]! * n[1]! * n[2]!;
    const last = l === MULTIGRID_LEVELS - 1 || Math.min(n[0]!, n[1]!, n[2]!) <= 2;
    work += ((last ? 1.5 : 2.5) * cells) / fine;
    if (last) break;
    n = n.map((v) => (v + 1) >> 1);
    work += ((16 / 7) * n[0]! * n[1]! * n[2]!) / fine;
  }
  return work;
}

/** Most levels of the pressure solve's multigrid. */
export const MULTIGRID_LEVELS = 8;
/**
 * The default `pressureSolver` is the multigrid from this many cells in the container (16 a side) and Jacobi below:
 * measured in applications of the operator (`liquidSolveWork`), a multigrid solve takes 24 to 41 whatever the grid and
 * a Jacobi one as many as its iterations, which grow with the grid, 17 to 35 on 512 to 1,728 cells, level at 2,744
 * (33.3 against 33.8, 49.6 against 50.0) and more from 4,096 on (34 to 38 against 29 to 34), in cubic and flat tanks
 * alike (docs/limits.md, "GPU particle liquid").
 */
const MULTIGRID_MIN_CELLS = 4096;

/** The cells a side of each level of the pressure solve's multigrid, the finest (the grid's cells) first. */
export function multigridLevelDims(p: ResolvedLiquidParams): [number, number, number][] {
  const dims: [number, number, number][] = [[p.dims[0] - 1, p.dims[1] - 1, p.dims[2] - 1]];
  while (dims.length < MULTIGRID_LEVELS && Math.min(...dims.at(-1)!) > 2)
    dims.push(dims.at(-1)!.map((v) => (v + 1) >> 1) as [number, number, number]);
  return dims;
}

/**
 * The levels of the pressure solve's multigrid from the finest's couplings and diagonal (McAdams, Sifakis and Teran
 * 2010's geometric multigrid, with the coarse operators taken from the fine one so they carry the free surface's and
 * the colliders' weights): each coarser level halves the cells a side until 2 or fewer are left on one, a coarse cell
 * is solved when any of its eight children is, and its operator is half the piecewise-constant Galerkin one (the sum
 * of the children's couplings that cross each of its faces, and of their diagonals less the couplings between them,
 * over 16: over 8 for the mean that restricts the residual, and the half that corrects a constant prolongation's
 * coarse operator for the Laplacian, Braess 1995).
 */
function multigridLevels(n: readonly number[], off: Float64Array, inv: Float64Array): MultigridLevel[] {
  const make = (n: readonly number[], off: Float64Array, inv: Float64Array): MultigridLevel => ({
    n,
    off,
    inv,
    x: new Float64Array(inv.length),
    b: new Float64Array(inv.length),
  });
  const levels = [make(n, off, inv)];
  while (levels.length < MULTIGRID_LEVELS && Math.min(...levels.at(-1)!.n) > 2) {
    const f = levels.at(-1)!;
    const [f0, f1, f2] = f.n as [number, number, number];
    const c = f.n.map((v) => (v + 1) >> 1) as [number, number, number];
    const N = c[0] * c[1] * c[2];
    const coarse = make(c, new Float64Array(N * 6), new Float64Array(N));
    const diag = new Float64Array(N);
    const idx = [0, 0, 0];
    for (let k = 0, fm = 0; k < f2; k++)
      for (let j = 0; j < f1; j++)
        for (let i = 0; i < f0; i++, fm++) {
          if (!(f.inv[fm]! > 0)) continue;
          const m = (i >> 1) + c[0] * ((j >> 1) + c[1] * (k >> 1));
          idx[0] = i;
          idx[1] = j;
          idx[2] = k;
          diag[m] = diag[m]! + 1 / f.inv[fm]! / 16;
          for (let a = 0; a < 3; a++)
            for (let up = 0; up < 2; up++) {
              const v = f.off[fm * 6 + 2 * a + up]!;
              if (!v) continue;
              // The neighbour lies in the same coarse cell when the child is the lower of its pair and looks up, or
              // the upper and looks down.
              if ((idx[a]! & 1) === (up ? 0 : 1)) diag[m] = diag[m]! - v / 16;
              else coarse.off[m * 6 + 2 * a + up] = coarse.off[m * 6 + 2 * a + up]! + v / 16;
            }
        }
    for (let m = 0; m < N; m++) coarse.inv[m] = diag[m]! > 0 ? 1 / diag[m]! : 0;
    levels.push(coarse);
  }
  return levels;
}

/**
 * One V-cycle on level l for its b, from zero, into its x: a red-black Gauss-Seidel sweep, the residual's mean over
 * each coarse cell's children down to the next level, that level's cycle, its x added to the children, and the sweep
 * again in the opposite colour order, so the cycle is a symmetric operator and may precondition conjugate gradients.
 */
function multigridCycle(levels: MultigridLevel[], l: number): void {
  const L = levels[l]!;
  const [n0, n1, n2] = L.n as [number, number, number];
  const st = [1, n0, n0 * n1];
  const { off, inv, x, b } = L;
  const sweep = (colour: number, zero: boolean): void => {
    for (let k = 0; k < n2; k++)
      for (let j = 0; j < n1; j++)
        for (let i = (j + k + colour) & 1; i < n0; i += 2) {
          const m = i + n0 * (j + n1 * k);
          if (!(inv[m]! > 0)) continue;
          let sum = b[m]!;
          if (!zero)
            for (let a = 0; a < 3; a++) {
              const v0 = off[m * 6 + 2 * a]!,
                v1 = off[m * 6 + 2 * a + 1]!;
              if (v0) sum += v0 * x[m - st[a]!]!;
              if (v1) sum += v1 * x[m + st[a]!]!;
            }
          x[m] = sum * inv[m]!;
        }
  };
  x.fill(0);
  sweep(0, true);
  sweep(1, false);
  if (l + 1 < levels.length) {
    const C = levels[l + 1]!;
    const c0 = C.n[0]!,
      c1 = C.n[1]!;
    C.b.fill(0);
    for (let k = 0, m = 0; k < n2; k++)
      for (let j = 0; j < n1; j++)
        for (let i = 0; i < n0; i++, m++) {
          if (!(inv[m]! > 0)) continue;
          let res = b[m]! - x[m]! / inv[m]!;
          for (let a = 0; a < 3; a++) {
            const v0 = off[m * 6 + 2 * a]!,
              v1 = off[m * 6 + 2 * a + 1]!;
            if (v0) res += v0 * x[m - st[a]!]!;
            if (v1) res += v1 * x[m + st[a]!]!;
          }
          const cm = (i >> 1) + c0 * ((j >> 1) + c1 * (k >> 1));
          C.b[cm] = C.b[cm]! + res / 8;
        }
    multigridCycle(levels, l + 1);
    for (let k = 0, m = 0; k < n2; k++)
      for (let j = 0; j < n1; j++)
        for (let i = 0; i < n0; i++, m++)
          if (inv[m]! > 0) x[m] = x[m]! + C.x[(i >> 1) + c0 * ((j >> 1) + c1 * (k >> 1))]!;
  }
  sweep(1, false);
  sweep(0, false);
}
