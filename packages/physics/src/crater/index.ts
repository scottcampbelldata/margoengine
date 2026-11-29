// Craters (EARTH-06): the crater a buried charge digs, its rim and its ejecta blanket, written to the terrain bed.
export { craterError } from './errors.js';
export { type BlockLanding, blockLanding, type EjectaBlock, type EjectaBlockOptions, ejectaBlocks } from './blocks.js';
export {
  checkImpactGround,
  IMPACT_GROUNDS,
  type ImpactCrater,
  type ImpactGround,
  impactCrater,
} from './impact.js';
export { CRATER_GROUNDS, type CraterGround, type CraterSize, checkGround, craterSize } from './law.js';
export { CRATER_LAYOUT, CRATER_WORDS, type CraterParams, CraterSolver, type CraterWork } from './solver.js';
