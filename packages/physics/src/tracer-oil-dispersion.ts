import { MargoError } from '@margoengine/math/errors';
import { exp, ln, pow } from '@margoengine/math/pinned';

/** Physical breaker conditions over an oil slick. */
export interface TracerBreakerExposure {
  /** Energy lost per unit area of a breaking event, J/m². Set zero for Li entrainment. */
  energy: number;
  /** Effective fraction of the surface swept by breaking crests each second, s⁻¹. */
  turnover: number;
  /** Breaking wave height, m. Supply significant wave height for Li entrainment. */
  height: number;
  /** Use the local thickness and newly swept area to calculate geometric entrainment for this exposure. */
  sweep?: {
    /** Oil-covered surface newly swept by the plunge, m²/s. */
    areaRate: number;
    /** Local oil film thickness ahead of the plunge, m. */
    filmThickness: number;
    /** Mixing depth below the free surface, m. Defaults to 1.5 times the wave height. */
    mixingDepth?: number;
  };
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
  /** Record all transfers from the slick to droplets, including repeated entrainment (default false). */
  trackEntrainment?: boolean;
  /** Prescribed through-flow for suspended droplets in a uniformly mixed volume (default closed). */
  outflow?: {
    /** Mixed water volume, m³. */
    waterVolume: number;
    /** Replacement flow, m³/s. Zero closes the volume. */
    waterFlowRate: number;
  };
}

/** Li et al. (2017) fractional entrainment rate, with separately prescribed droplet size bounds. */
export interface TracerLiOilDispersion extends Omit<TracerOilDispersion, 'entrainmentCoefficient'> {
  /** Oil dynamic viscosity in Pa·s. */
  oilViscosity: number;
  /** Oil–water interfacial tension in N/m. */
  oilWaterTension: number;
  /** Use a lognormal volume spectrum with the Johansen median (default Delvigne–Sweeney diameter law). */
  johansen?: TracerJohansenSpectrum;
}

/** Prescribed leading-edge conditions for a Johansen droplet spectrum during a release. */
export interface TracerJohansenSpectrum {
  /** Local slick thickness in metres. */
  slickThickness: number;
  /** Significant wave height in metres. The breaker separately supplies time-varying entrainment. */
  significantWaveHeight: number;
  /** Standard deviation of log10 diameter in the volume distribution (default 0.38). */
  log10Deviation?: number;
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
  outflowRate: number;
  trackEntrainment: boolean;
  breaking: TracerOilDispersion['breaking'];
}

/**
 * Predict volume-median droplet diameter in metres from the lab-refitted Johansen law.
 * Supply slick thickness and significant wave height in m, density in kg/m³, viscosity in Pa·s,
 * oil–water tension in N/m and gravity in m/s² (default 9.80665).
 */
export function johansenOilDropMedian(
  slickThickness: number,
  significantWaveHeight: number,
  oilDensity: number,
  oilViscosity: number,
  oilWaterTension: number,
  gravity = 9.80665,
): number {
  if (
    ![slickThickness, significantWaveHeight, oilDensity, oilViscosity, oilWaterTension, gravity].every(
      (value) => value > 0 && Number.isFinite(value),
    )
  )
    throw new MargoError(
      'unsupported',
      'Johansen droplet sizing requires finite positive thickness, wave height, oil density, viscosity, interfacial tension and gravity.',
    );
  const waveSpeed = Math.sqrt(gravity * significantWaveHeight);
  const weber = (oilDensity * slickThickness * gravity * significantWaveHeight) / oilWaterTension;
  const viscosityNumber = (oilViscosity * waveSpeed) / oilWaterTension;
  // Nordam et al. (2026), Table 3. The volume coefficients come from earlier lab experiments.
  const diameter = slickThickness * 7.93 * pow(weber, -0.66) * (1 + 0.023 * pow(viscosityNumber, 0.66));
  if (!(diameter > 0 && Number.isFinite(diameter)))
    throw new MargoError(
      'unsupported',
      'The Johansen droplet diameter exceeds numeric range. Use physical slick and wave inputs.',
    );
  return diameter;
}

/** Positive-axis Gaussian tail. Abramowitz and Stegun 7.1.26 avoids cancelling the upper tail. */
function normalTail(z: number): number {
  if (z === 0) return 0.5;
  const x = z * Math.SQRT1_2;
  const t = 1 / (1 + 0.3275911 * x);
  return (
    0.5 *
    exp(-x * x) *
    t *
    (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + 1.061405429 * t))))
  );
}

function normalInterval(low: number, high: number): number {
  if (low >= 0) return normalTail(low) - normalTail(high);
  if (high <= 0) return normalTail(-high) - normalTail(-low);
  return 1 - normalTail(-low) - normalTail(high);
}

function lognormalClasses(
  minimum: number,
  maximum: number,
  count: number,
  median: number,
  log10Deviation: number,
): OilDropClass[] {
  const sigma = log10Deviation * Math.LN10;
  if (!(sigma > 0 && Number.isFinite(sigma) && median > minimum && median < maximum))
    throw new MargoError(
      'unsupported',
      'Use a finite positive droplet log deviation and diameter bounds straddling the Johansen median.',
    );
  const medianLog = ln(median);
  const start = ln(minimum) - medianLog;
  const end = ln(maximum) - medianLog;
  const step = (end - start) / count;
  let lowLog = start;
  const range = normalInterval(start / sigma, end / sigma);
  const bins: OilDropClass[] = [];
  for (let i = 0; i < count; i++) {
    const highLog = i === count - 1 ? end : start + (i + 1) * step;
    const share = normalInterval(lowLog / sigma, highLog / sigma) / range;
    if (share > 0) bins.push({ diameter: exp(medianLog + (lowLog + highLog) / 2), share });
    lowLog = highLog;
  }
  if (
    bins.length < 2 ||
    bins.some(({ share, diameter }) => !Number.isFinite(share) || !(diameter > 0 && Number.isFinite(diameter)))
  )
    throw new MargoError(
      'unsupported',
      'The Johansen droplet spectrum cannot be resolved. Use more size classes and a physical log deviation.',
    );
  return bins;
}

function dropletOutflowRate(outflow: TracerOilDispersion['outflow']): number {
  if (outflow === undefined) return 0;
  const volume = outflow?.waterVolume ?? 0;
  const flow = outflow?.waterFlowRate ?? -1;
  const rate = flow / volume;
  if (!(volume > 0 && flow >= 0 && [volume, flow, rate].every(Number.isFinite)))
    throw new MargoError(
      'unsupported',
      'Use a positive finite droplet outflow volume and a finite nonnegative flow rate.',
    );
  return rate;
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
  if (exposure.sweep !== undefined) {
    const area = exposure.sweep?.areaRate ?? -1;
    const thickness = exposure.sweep?.filmThickness ?? -1;
    const depth = exposure.sweep?.mixingDepth;
    if (
      !(area >= 0 && thickness > 0 && [area, thickness].every(Number.isFinite)) ||
      (depth !== undefined && !(depth > 0 && Number.isFinite(depth)))
    )
      throw new MargoError(
        'unsupported',
        'Use a finite nonnegative swept area rate, positive oil film thickness and positive mixing depth.',
      );
  }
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
  const {
    minimumDiameter = 3e-6,
    maximumDiameter,
    classes = 24,
    breaking,
    outflow,
    trackEntrainment = false,
  } = options;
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
  const exposure =
    typeof breaking === 'function' ? breaking : { ...breaking, sweep: breaking.sweep && { ...breaking.sweep } };
  const ratio = maximumDiameter / minimumDiameter;
  const integral = (pow(maximumDiameter, 1.7) - pow(minimumDiameter, 1.7)) / 1.7;
  const rateScale = fractional ? coefficient : coefficient * integral;
  const outflowRate = dropletOutflowRate(outflow);
  if (!(integral > 0 && Number.isFinite(rateScale) && Number.isFinite(ratio)))
    throw new MargoError(
      'unsupported',
      'Oil droplet bins exceed numeric range; supply physical diameters and entrainment.',
    );
  if (fractional && options.johansen) {
    const { slickThickness, significantWaveHeight, log10Deviation = 0.38 } = options.johansen;
    const median = johansenOilDropMedian(
      slickThickness,
      significantWaveHeight,
      oilDensity,
      options.oilViscosity,
      options.oilWaterTension,
      gravity,
    );
    return {
      rateScale,
      fractional,
      outflowRate,
      trackEntrainment,
      classes: lognormalClasses(minimumDiameter, maximumDiameter, classes, median, log10Deviation),
      breaking: exposure,
    };
  }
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
    outflowRate,
    trackEntrainment,
    classes: bins,
    breaking: exposure,
  };
}

export function oilBreaking(
  law: OilDispersionLaw,
  x: number,
  z: number,
  time: number,
  oilDensity: number,
): { rate: number; depth: number; mode: 'fractional' | 'area' | 'sweep' } {
  const { breaking, rateScale, fractional } = law;
  const exposure = typeof breaking === 'function' ? breaking(x, z, time) : breaking;
  if (typeof breaking === 'function') checkExposure(exposure);
  const { sweep } = exposure;
  const depth = sweep?.mixingDepth ?? 1.5 * exposure.height;
  // Zeinstra-Helfrich et al. (2016), section 4.4.3: a plunging crest captures the film over its swept area.
  // ES.5 and ES.6 otherwise use the Delvigne–Sweeney flux on the evolving slick footprint.
  const rate = sweep
    ? oilDensity * sweep.filmThickness * sweep.areaRate
    : rateScale * (fractional ? pow(exposure.height, 1.805) : pow(exposure.energy, 0.57)) * exposure.turnover;
  if (!(Number.isFinite(rate) && Number.isFinite(depth)))
    throw new MargoError(
      'unsupported',
      'Oil breaker entrainment exceeds numeric range; use physical breaker and oil film inputs.',
    );
  return { rate, depth, mode: sweep ? 'sweep' : fractional ? 'fractional' : 'area' };
}
