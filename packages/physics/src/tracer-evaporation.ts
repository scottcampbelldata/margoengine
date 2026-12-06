import { MargoError } from '@margoengine/math/errors';
import { exp, ln } from '@margoengine/math/pinned';
import { type FayCoefficients, fayAreaTime } from './tracer-fay.js';

/** Stiver–Mackay evaporative exposure for one oil's modified distillation curve. */
export interface TracerOilEvaporation {
  /** Slick temperature in kelvin. Held constant over the release. */
  temperature: number;
  /** Initial boiling point of the modified distillation curve, in kelvin. */
  initialBoilingPoint: number;
  /** Gradient of that curve in kelvin per unit distilled volume fraction. */
  distillationSlope: number;
  /** Air-side mass-transfer coefficient in m/s. Use 0 for no transfer. */
  massTransferCoefficient: number;
  /** Initial oil volume divided by a prescribed fixed exposure area, in metres. Defaults to the evolving Fay area. */
  referenceThickness?: number;
}

/** Fingas's measured evaporation law for oils that lose vapour chiefly through internal diffusion. */
export interface TracerFingasOilEvaporation {
  /** Use the curve family measured for this oil. Most tested crude oils follow the logarithmic curve. */
  model: 'fingas-log' | 'fingas-sqrt';
  /** Slick temperature in kelvin. Held constant over the release. */
  temperature: number;
  /** Dry mass fraction distilled by 180 °C in an independent distillation measurement, in [0, 1]. */
  distilledMassFractionAt180C: number;
}

interface ExposureRates {
  growth: number;
  slowdown: number;
  fixedArea: boolean;
}

export type EvaporationRates = ExposureRates | { growth: number; model: TracerFingasOilEvaporation['model'] };

export function evaporationRates(
  options: TracerOilEvaporation | TracerFingasOilEvaporation,
  initialVolume: number,
): EvaporationRates {
  if (typeof options !== 'object' || options === null)
    throw new MargoError(
      'unsupported',
      'Oil evaporation requires a settings object. Supply exposure or Fingas options.',
    );
  if ('model' in options) {
    const { model, temperature, distilledMassFractionAt180C } = options;
    if (
      (model !== 'fingas-log' && model !== 'fingas-sqrt') ||
      !Number.isFinite(temperature) ||
      temperature <= 0 ||
      !Number.isFinite(distilledMassFractionAt180C) ||
      distilledMassFractionAt180C < 0 ||
      distilledMassFractionAt180C > 1
    )
      throw new MargoError(
        'unsupported',
        'Invalid Fingas oil evaporation settings. Choose fingas-log or fingas-sqrt and supply a positive kelvin temperature and a measured mass fraction from zero to one.',
      );
    // Fingas (2004), fraction form. The empirical minute-based clock is independent of the Fay area.
    const warming = temperature - 288.15;
    const growth =
      model === 'fingas-log'
        ? 0.165 * distilledMassFractionAt180C + 0.00045 * warming
        : 0.0254 * distilledMassFractionAt180C + 0.0001 * warming;
    if (growth < 0)
      throw new MargoError(
        'unsupported',
        'The selected Fingas curve gives a negative evaporation rate. Use a measured temperature within the curve range or supply Stiver–Mackay exposure settings.',
      );
    return { growth, model };
  }
  const { temperature, initialBoilingPoint, distillationSlope, massTransferCoefficient, referenceThickness } = options;
  if (
    !(temperature > 0 && initialBoilingPoint > 0 && distillationSlope >= 0 && massTransferCoefficient >= 0) ||
    ![temperature, initialBoilingPoint, distillationSlope, massTransferCoefficient].every(Number.isFinite)
  )
    throw new MargoError(
      'unsupported',
      'Oil evaporation parameters are outside range; use positive kelvin temperatures and finite nonnegative slope and transfer.',
    );
  if (referenceThickness !== undefined && !(referenceThickness > 0 && Number.isFinite(referenceThickness)))
    throw new MargoError(
      'unsupported',
      'Oil exposure thickness is outside range; use a positive finite referenceThickness.',
    );
  // Stiver and Mackay, EE-49, Eqs. 3 and 13. At fixed area, the area/volume ratio is 1/referenceThickness.
  const growth =
    (massTransferCoefficient / (referenceThickness ?? initialVolume)) *
    exp(6.3 - 10.3 * (initialBoilingPoint / temperature));
  const slowdown = 10.3 * (distillationSlope / temperature);
  if (!(Number.isFinite(growth) && Number.isFinite(slowdown)))
    throw new MargoError(
      'unsupported',
      'Oil exposure coefficients exceed numeric range; use a physical volume, distillation curve and transfer coefficient.',
    );
  return { growth, slowdown, fixedArea: referenceThickness !== undefined };
}

export function evaporatedFraction(rates: EvaporationRates, radius: FayCoefficients, age: number): number {
  if (rates.growth === 0) return 0;
  if ('model' in rates) {
    const minutes = age / 60;
    const exposure = rates.model === 'fingas-log' ? ln(Math.max(1, minutes)) : Math.sqrt(minutes);
    return Math.min(1, rates.growth * exposure);
  }
  const exposure = rates.growth * (rates.fixedArea ? age : fayAreaTime(radius, age));
  if (rates.slowdown === 0) return Math.min(1, exposure);
  const argument = rates.slowdown * exposure;
  if (!Number.isFinite(argument)) return Math.min(1, (ln(rates.slowdown) + ln(exposure)) / rates.slowdown);
  const sum = 1 + argument;
  // Correct for rounding in 1+argument so the earliest release ages retain their small mass losses.
  const fraction = sum === 1 ? exposure : (ln(sum) / (sum - 1)) * exposure;
  return Math.min(1, fraction);
}
