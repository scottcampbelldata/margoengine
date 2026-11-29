// Tree-shakable optional entry `@margoengine/physics/breakable`:
// Breakable rigid bodies over Margo's own physics kernel with 3D convex Voronoi fracture,
// connection graphs, support anchors (X-42), cumulative impact damage (X-43), debris policies,
// and a built-in debug wireframe overlay.
export { voronoiFractureAsync } from './async.js';
export type { BreakableWorkerOptions } from './async.js';
export { BreakableBody, BreakableWorld } from './breakable.js';
export type {
  BreakableAnchorMode,
  BreakableAnchorQuery,
  BreakableBodyOptions,
  BreakableBondInput,
  BreakableCriterion,
  BreakableExplosionOptions,
  BreakableFractureMode,
  BreakableFragment,
  BreakableImpact,
  BreakableSnapshot,
  BreakableWorldOptions,
  BreakEvent,
} from './breakable.js';
export {
  BreakableSolver,
  FRAGMENT_LAYOUT,
  FRAGMENT_WORDS,
  IMPACT_LAYOUT,
  IMPACT_WORDS,
  impactsField,
} from './solver.js';
export type { BreakableSolverCounts, BreakableSolverParams, TimedBreakOptions } from './solver.js';
export {
  breakageProbability,
  FRACTURE_MATERIALS,
  fragmentFineness,
  fragmentPassing,
  gradyFragmentSize,
  impactDamage,
  medianFractureEnergy,
} from './fracture-energy.js';
export type { FractureMaterial, FractureMaterialName } from './fracture-energy.js';
export type { BreakableBond } from './graph.js';
export type {
  BreakableDebugRenderOptions,
  BreakableDebugStyle,
} from './debug.js';
export {
  computePolyhedronMassProperties,
  createBoxPolyhedron,
  createPolyhedraFromDecomposition,
  createPolyhedronFromGeometry,
  voronoiFractureBox,
  voronoiFractureDecomposition,
  voronoiFractureGeometry,
  voronoiFracturePolyhedron,
} from './polyhedron.js';
export type {
  BreakableCell,
  BreakableFracturePattern,
  BreakableFractureWork,
  BreakableMassProperties,
  BreakableMaterialGroup,
  BreakablePolyhedron,
  BreakablePolyhedronFace,
  CellAdjacency,
  VoronoiFractureResult,
} from './polyhedron.js';
