import { MargoError } from '@margoengine/math/errors';
import { pow } from '@margoengine/math/pinned';

/** Physical breaker conditions over an oil slick. */
export interface TracerBreakerExposure {
  /** Energy lost per unit area of a breaking event, J/m². Set zero for Li entrainment. */
  energy: number;
  /** Effective fraction of the surface swept by breaking crests each second, s⁻¹. */
  turnover: number;
  /** Breaking wave height, m. Supply significant wave height for Li entrainment. */
  height: number;
}

/** Transfer floating oil into buoyant droplets by the Delvigne–Sweeney model. */
export interface TracerOilDispersion {
  /** Oil-specific coefficient in the Delvigne–Sweeney SI entrainment equation. */
  entrainmentCoefficient: number;
  /** Smallest dispersed oil diameter, m (default 3 μm). */
  minimumDiameter?: number;
  /** Largest dispersed oil diameter, m, for the prescribed oil and breaker conditions. */
  maximumDiameter: number;
  /** Number of logarithmic diameter classes, each using one tracer slot (default 24). */
  classes?: number;
  /** Fixed conditions or time-varying conditions at the slick centre in the tracer origin cell. */
  breaking: TracerBreakerExposure | ((x: number, z: number, time: number) => TracerBreakerExposure);
}

/** Li et al. (2017) fractional entrainment rate, with separately prescribed droplet size bounds. */
export interface TracerLiOilDispersion extends Omit<TracerOilDispersion, 'entrainmentCoefficient'> {
  /** Oil dynamic viscosity in Pa·s. */
  oilViscosity: number;
  /** Oil–water interfacial tension in N/m. */
  oilWaterTension: number;
}

export type TracerOilDispersionOptions = TracerOilDispersion | (TracerLiOilDispersion & { model: 'li2017' });

export interface OilDropClass {
  diameter: number;
  share: number;
}

export interface OilDispersionLaw {
  classes: readonly OilDropClass[];
  rateScale: number;
  fractional: boolean;
  breaking: TracerOilDispersion['breaking'];
}

function checkExposure(exposure: TracerBreakerExposure): void {
  if (
    !exposure ||
    ![exposure.energy, exposure.turnover, exposure.height].every((value) => value >= 0 && Number.isFinite(value))
  )
    throw new MargoError(
      'unsupported',
      'Oil breaker exposure is outside range; supply finite nonnegative energy, turnover and height.',
    );
}

function liRateScale(
  options: TracerLiOilDispersion,
  oilDensity: number,
  waterDensity: number,
  gravity: number,
): number {
  const { oilViscosity, oilWaterTension } = options;
  if (!(oilViscosity > 0 && oilWaterTension > 0 && [oilViscosity, oilWaterTension].every(Number.isFinite)))
    throw new MargoError(
      'unsupported',
      'Li oil entrainment requires finite positive oil viscosity and oil–water interfacial tension.',
    );
  if (!(gravity > 0 && waterDensity > oilDensity))
    throw new MargoError('unsupported', 'Li oil entrainment requires nonzero gravity and oil lighter than water.');
  // Li et al. (2017) as written in Nordam et al. (2019), Eqs. 14–16. Factor wave height out of We.
  const instabilityDiameter = 4 * Math.sqrt(oilWaterTension / (gravity * (waterDensity - oilDensity)));
  const weberPerMetre = (waterDensity * gravity * instabilityDiameter) / oilWaterTension;
  const ohnesorge = oilViscosity / Math.sqrt(oilDensity * oilWaterTension * instabilityDiameter);
  return 4.604e-10 * pow(weberPerMetre, 1.805) * pow(ohnesorge, -1.023);
}

export function oilDispersionLaw(
  options: TracerOilDispersionOptions,
  capacity: number,
  oilDensity: number,
  waterDensity: number,
  gravity: number,
): OilDispersionLaw {
  const { minimumDiameter = 3e-6, maximumDiameter, classes = 24, breaking } = options;
  const fractional = 'model' in options;
  const coefficient = fractional
    ? liRateScale(options, oilDensity, waterDensity, gravity)
    : options.entrainmentCoefficient;
  if (
    !(
      coefficient >= 0 &&
      minimumDiameter > 0 &&
      maximumDiameter > minimumDiameter &&
      [coefficient, minimumDiameter, maximumDiameter].every(Number.isFinite)
    )
  )
    throw new MargoError(
      'unsupported',
      'Oil droplet sizes or entrainment are outside range; supply increasing positive diameters and a finite nonnegative coefficient.',
    );
  if (!(Number.isSafeInteger(classes) && classes >= 2 && classes <= capacity))
    throw new MargoError(
      'unsupported',
      'Oil droplet classes exceed available capacity; reserve at least two whole classes within tracer capacity.',
    );
  if (typeof breaking !== 'function') checkExposure(breaking);
  const ratio = maximumDiameter / minimumDiameter;
  const integral = (pow(maximumDiameter, 1.7) - pow(minimumDiameter, 1.7)) / 1.7;
  const rateScale = fractional ? coefficient : coefficient * integral;
  if (!(integral > 0 && Number.isFinite(rateScale) && Number.isFinite(ratio)))
    throw new MargoError(
      'unsupported',
      'Oil droplet bins exceed numeric range; supply physical diameters and entrainment.',
    );
  const bins: OilDropClass[] = [];
  let low = minimumDiameter;
  for (let i = 0; i < classes; i++) {
    const high = i + 1 === classes ? maximumDiameter : minimumDiameter * pow(ratio, (i + 1) / classes);
    // Delvigne et al. (1987), ES.3 and ES.6. Integrate number and volume separately to preserve both moments.
    const dMass = (pow(high, 1.7) - pow(low, 1.7)) / 1.7;
    const dNumber = (pow(low, -1.3) - pow(high, -1.3)) / 1.3;
    const diameter = pow(dMass / dNumber, 1 / 3);
    if (!(diameter > 0 && dMass > 0 && Number.isFinite(diameter)))
      throw new MargoError(
        'unsupported',
        'Oil droplet classes collapse within numeric precision; use fewer classes or a wider diameter interval.',
      );
    bins.push({ diameter, share: dMass / integral });
    low = high;
  }
  return {
    rateScale,
    fractional,
    classes: bins,
    breaking: typeof breaking === 'function' ? breaking : { ...breaking },
  };
}

export function oilBreaking(
  law: OilDispersionLaw,
  x: number,
  z: number,
  time: number,
): { rate: number; depth: number; fractional: boolean } {
  const { breaking, rateScale, fractional } = law;
  const exposure = typeof breaking === 'function' ? breaking(x, z, time) : breaking;
  if (typeof breaking === 'function') checkExposure(exposure);
  // ES.5 and ES.6. The slick footprint supplies the area covered by oil.
  const depth = 1.5 * exposure.height;
  const waveScale = fractional ? pow(exposure.height, 1.805) : pow(exposure.energy, 0.57);
  const rate = rateScale * waveScale * exposure.turnover;
  if (!(Number.isFinite(rate) && Number.isFinite(depth)))
    throw new MargoError(
      'unsupported',
      'Oil breaker entrainment exceeds numeric range; use physical energy, turnover and wave height.',
    );
  return { rate, depth, fractional };
}
