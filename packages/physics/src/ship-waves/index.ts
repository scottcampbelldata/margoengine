// @margoengine/physics/ship-waves: the steady wave pattern of a hull under way, by a Rankine panel method (SEA-04).
export {
  type DoubleBodyFlow,
  type HullForm,
  type SteadyWaveOptions,
  type SteadyWaves,
  doubleBodyFlow,
  shipWavesError,
  steadyShipWaves,
} from './steady.js';
export { type ShipPressure, type ShipPressureOptions, shipPressure } from './pressure.js';
