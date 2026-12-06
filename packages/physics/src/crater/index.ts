// Craters (EARTH-06): the crater a buried charge digs, its rim and its ejecta blanket, written to the terrain bed.
export { craterError } from './errors.js';
export {
  type BlockLanding,
  blockLanding,
  COHERENT_EXPONENT,
  COHERENT_SHARE,
  type EjectaBlock,
  type EjectaBlockOptions,
  ejectaBlocks,
  THROW_REACH,
} from './blocks.js';
export {
  checkImpactGround,
  IMPACT_GROUNDS,
  type ImpactCrater,
  type ImpactGround,
  impactCrater,
} from './impact.js';
export {
  type EjectaSpoilOptions,
  ejectaSpoil,
  largestRemnant,
  type RemnantOptions,
  settleSpoil,
  type SpoilField,
} from './spoil.js';
export { LOW_SPEED_GROUNDS, type LowSpeedCrater, type LowSpeedGround, lowSpeedCrater } from './low-speed.js';
export {
  CRATER_GROUNDS,
  type CraterGround,
  type CraterSize,
  checkGround,
  craterSize,
  EJECTA_LAUNCH,
  EJECTA_TAPER_EXPONENT,
  ejectaSpeed,
  MOUND_SLOPE,
  moundFallback,
  moundSpeed,
  ventShare,
} from './law.js';
export { CRATER_LAYOUT, CRATER_WORDS, type CraterParams, CraterSolver, type CraterWork } from './solver.js';
