// @margoengine/physics/ballistics: a projectile's flight (BREAK-04) and what it does where it strikes (BREAK-05).
export { ballisticsError } from './errors.js';
export { type DragLaw, ROUND_SHOT, SPHERE_DRAG, dragCoefficient, dragLaw } from './drag.js';
export {
  type Air,
  EARTH_ROTATION,
  FLIGHT_WORDS,
  type FlightModel,
  type FlyOptions,
  type Shot,
  type Trajectory,
  type Wind,
  flightModel,
  fly,
  stepFlight,
} from './flight.js';
