// `@margoengine/physics/waves`: the physics framework's sea waves (docs/physics-solvers.md, SEA-01): a spectral wave model
// driven by the wind, publishing the spectrum the sea surface synthesises.
export {
  FRESH_WATER_DENSITY,
  SEA_WATER_DENSITY,
  WAVE_LAYOUT,
  WAVE_SPECTRUM_FIELD,
  WaveSolver,
  SEA_SURFACE_TENSION,
  bandWidth,
  elfouhaily,
  groupVelocity,
  jonswap,
  ochiHubble,
  peakFrequency,
  phillips,
  significantHeight,
  tobaPeriod,
  sumSpectra,
  tma,
  torsethaugen,
  wavenumber,
  type OchiHubbleSystem,
  type PhillipsSea,
  type SeaState,
  type TorsethaugenSea,
  type WaveSpread,
  type WaveParams,
  type WindSea,
  type WaveSolverNativeOptions,
} from './spectral.js';
export type { WaveTransportWorkerWork, WaveTransportWorkCounts } from './transport-kernel.js';
export { waveActionBoundary, type WaveActionBoundary } from '../sea/wave-action-boundary.js';
export type { WaveActionOutlet } from './action-outlet.js';
