// `@margoengine/physics/sea`: the sea's surface and the water below it (SEA-02 of docs/physics-solvers.md), synthesised from
// the wave solver's spectrum (`@margoengine/physics/waves`) and read by hulls, swimmers, kelp and spray through the
// sea-surface contract of `@margoengine/math/fields`.
export {
  SpectralSea,
  type SeaDebugOptions,
  type SeaGrid,
  type SeaLook,
  type SeaRide,
  type SeaSwell,
  type SpectralSeaOptions,
  type SpectralSeaSample,
} from './surface.js';
export { bodyWakes, type BodyWakeSea, type BodyWakes, type BodyWakesOptions } from './body-wakes.js';
export { wakeSourceDepth, type WakeHeaveResonance } from './wake-source-depth.js';
export { WakeBodySource, type WakeBodySourceParams, type WakeDisplacementBody } from './wake-body-source.js';
export { bakeWakeHullMask, type WakeHullMaskGrid } from './wake-hull-mask.js';
export {
  WAKE_PARCEL_STATE_WORDS,
  WakeParcelExchange,
  type WakeParcelCommand,
  type WakeParcelCommands,
  type WakeParcelExchangeOptions,
  type WakeParcelTransport,
} from './wake-parcels.js';
export {
  WAKE_HEIGHT_FIELD,
  WAKE_LAYOUT,
  WAKE_SOURCE_LAYOUT,
  WAKE_SOURCE_WORDS,
  WakeSolver,
  type WakeBreakingOptions,
  type WakeDebugOptions,
  type WakeNativeWorkCounts,
  type WakeNativeWorkerWork,
  type WakeParams,
  type WakeSample,
} from './wake.js';
export {
  WAKE_BREAKING_FIELD,
  WAKE_BREAKING_HEADER_WORDS,
  WAKE_BREAKING_LAYOUT,
  WAKE_BREAKING_THRESHOLD,
  WAKE_BREAKING_WORDS,
} from './wake-breaking.js';
export {
  wakeRainEquivalentDrop,
  wakeRainSource,
  wakeRainSources,
  type WakeRainDrop,
  type WakeRainGrid,
  type WakeRainImpact,
  type WakeRainSourcesOptions,
  type WakeRainWater,
} from './wake-rain.js';
export { SUBMERGED_WAKE_LAYOUT, SUBMERGED_WAKE_WORDS, type SubmergedWakeSource } from './submerged-wake.js';
