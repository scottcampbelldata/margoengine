// @margoengine/physics/ballistics: a projectile's flight (BREAK-04) and what it does where it strikes (BREAK-05).
export { type Aim, type AimOptions, aim } from './aim.js';
export { type Dispersion, M855_M4, M855_TEST_BARREL, disperse } from './dispersion.js';
export { ballisticsError } from './errors.js';
export { type DragLaw, ROUND_SHOT, SPHERE_DRAG, dragCoefficient, dragLaw, machTable } from './drag.js';
export {
  type Air,
  EARTH_ROTATION,
  FLIGHT_WORDS,
  type FlightModel,
  type FlyOptions,
  type Shot,
  type Spin,
  type SpinModel,
  type Trajectory,
  type Wind,
  airDrag,
  flightModel,
  fly,
  stepFlight,
} from './flight.js';
export {
  BRICK,
  CLAY,
  ELM,
  FIR,
  GRAVELLY_EARTH,
  LIMESTONE,
  MADE_EARTH,
  MASONRY,
  MIDDLING_MASONRY,
  type Medium,
  OAK,
  POPLAR,
  POTTERS_CLAY,
  type Penetration,
  SETTLED_EARTH,
  holeRadius,
  medium,
  passageTime,
  penetration,
  residualSpeed,
} from './penetration.js';
export { type Passage, type Ricochet, SEA_WATER, WATER, passage, ricochet, ricochetAngle } from './ricochet.js';
export {
  type BallisticsOptions,
  type BallisticsParams,
  BallisticsSolver,
  type MuzzleSpeed,
  SHOT_LAYOUT,
  SHOT_WORDS,
  STRIKE_LAYOUT,
  STRIKE_WORDS,
  type Target,
  type WindGrid,
} from './solver.js';
