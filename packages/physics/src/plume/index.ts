// Plumes (FIRE-03): the thermal an explosion's heat lifts, rising, entraining and stopping in stable air.
export { plumeError } from './errors.js';
export {
  BURST_DUST_YIELD,
  burstDust,
  PLUME_WAVELENGTHS,
  type PlumeLoad,
  plumeAlbedo,
  plumeScattering,
  TNT_SOOT_YIELD,
} from './optics.js';
export { type PlumeParams, PlumeSolver, THERMAL_LAYOUT, THERMAL_WORDS } from './solver.js';
export {
  airAt,
  checkPlume,
  type PlumeAir,
  THERMAL_STATE,
  THERMAL_STEP,
  type ThermalOptions,
  thermalRise,
  thermalShape,
  thermalStart,
  thermalStep,
} from './thermal.js';
export { hotGasReleases, type PlumeRelease, plumeWind } from './wind.js';
