// `@margoengine/physics/seakeeping`: a hull on the sea (docs/physics-solvers.md, SEA-08): the water's load on a rigid hull,
// integrated over its wetted surface, for the framework's rigid solver through `bodyForces`.
export {
  GRAVITY,
  type HullMesh,
  type HullPose,
  type Quat,
  SEA_WATER,
  type SeaQuery,
  type Vec3,
  FORM_DRAG,
  type WettedDrag,
  type WettedLoads,
  wettedLoads,
} from './wetted.js';
export {
  type Hull,
  type HullDeckSurface,
  type HullFloodedCompartment,
  type HullParams,
  type HullWake,
  type HullWakeReaction,
  HullSolver,
  SEA_VISCOSITY,
} from './solver.js';
export {
  bakeHullPanels,
  type HullPanelOptions,
  type HullPanelResponse,
  type HullPanelSample,
  type HullPanelWorkCounts,
  type HullPanelWorkerWork,
} from './panels.js';
export type { HullBilgeKeel } from './bilge-keel.js';
export type { HullCourse } from './course.js';
export {
  type Deck,
  type DeckCarry,
  type DeckCoaming,
  type DeckFreeingPort,
  type DeckLedger,
  type DeckStructures,
  deckAndWetted,
  deckOf,
  deckPlateDepth,
  deckWith,
  heldDeckLoad,
  ridingDepth,
  stepDeck,
} from './deck.js';
export { type SlamStation, slamSlope, slamStations } from './slamming.js';
export {
  bakeHullSlamming,
  type HullSlammingOptions,
  type HullSlammingTable,
  type HullSlammingWorkCounts,
  type HullSlammingWorkerWork,
} from './slamming-table.js';
export {
  AIR_DENSITY,
  ATMOSPHERE,
  type Compartment,
  type CompartmentCargo,
  COMPARTMENT_WORDS,
  DISCHARGE,
  type FloodResult,
  Flooding,
  type Opening,
  type OverWater,
  PERMEABILITY,
  volumeBelow,
} from './flooding.js';
export {
  type FloodVolumeKernel,
  type FloodVolumeWorkCounts,
  type FloodVolumeWorkerWork,
  loadFloodVolumeKernel,
} from './flood-volume-kernel.js';
export { BREACH_CARGO, type BreachCargo, HULL_BREACH_WORDS, HULL_BREACHES_FIELD } from '../world/flooding.js';
export { eddyRollCoefficient, FRICTION, frictionGirth } from './viscous.js';
export {
  addedMassInfinite,
  heaveAddedMassInfinite,
  hullSections,
  type LewisForm,
  lewisForm,
  type Section,
  swayAddedMassRigidLid,
} from './strips.js';
export {
  type HeaveSection,
  heaveSection,
  type LateralSection,
  lateralSection,
  type Scattering,
  scatterSection,
} from './radiation.js';
export { type HullMemory, hullMemory, type RadiationPair, stillWaterline } from './memory.js';
export { bakeWakeWaterplane, type WakeWaterplane, type WakeWaterplaneOptions } from './wake-waterplane.js';
export { bakeWakeAdvancePoints, type WakeAdvancePoints, type WakeAdvancePointOptions } from './wake-advance-points.js';
export {
  type HullPiece,
  type HullSplit,
  type HullSplitBody,
  type HullSplitLedger,
  type HullSplitPiece,
  splitHull,
} from './split.js';
