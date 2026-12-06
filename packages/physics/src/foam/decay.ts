import { foamError } from './errors.js';

// Median e-folding-time / formation-time ratio of the 20 filtered-seawater runs in Callaghan, Deane and
// Stokes (2024), Fig. 2a. Infer each time constant by integrating an exponential over its actual camera
// window. The independent Fig. 2c ocean tracks only evaluate the prediction.
// https://doi.org/10.1029/2023JC020193
const FILTERED_WATER_RATIO = 1.820444659918974;

/**
 * Residual seawater whitecap e-folding time in seconds for a supplied time from breaker onset to peak
 * visible area. Film rupture and mixing are represented by a single exponential at this scale.
 */
export function whitecapDecayTime(growthSeconds: number): number {
  const decay = growthSeconds * FILTERED_WATER_RATIO;
  if (!(decay > 0 && Number.isFinite(decay) && Number.isFinite(1 / decay)))
    throw foamError(
      'unsupported',
      'Whitecap growth time is outside the supported range. Pass positive finite seconds.',
    );
  return decay;
}
