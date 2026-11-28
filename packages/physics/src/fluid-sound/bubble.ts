import { MargoError } from '@margoengine/math/errors';
import { cos, exp, hypot, sin } from '@margoengine/math/pinned';

const TAU = 2 * Math.PI;

/** Equilibrium air bubble in water, with local absolute pressure and material properties in SI units. */
export interface BubbleAcousticMedium {
  /** Equivalent equilibrium radius, m. */
  readonly radius: number;
  /** Absolute pressure outside the bubble, Pa. Default 101325. */
  readonly pressure?: number;
  /** Liquid density, kg/m³. Default 998.2. */
  readonly density?: number;
  /** Liquid sound speed, m/s. Default 1482. */
  readonly soundSpeed?: number;
  /** Liquid dynamic viscosity, Pa·s. Default 0.001002. */
  readonly viscosity?: number;
  /** Surface tension, N/m. Default 0.072. */
  readonly surfaceTension?: number;
  /** Prescribed effective gas exponent. Default 1.4 for adiabatic air. */
  readonly gasExponent?: number;
  /** Additional thermal amplitude decay, s⁻¹. Default 0 for the adiabatic model. */
  readonly thermalDecay?: number;
}

/** Small radial displacement and speed at the instant an isolated bubble begins ringing. */
export interface BubbleExcitation {
  /** Signed radius change, m. Default 0. */
  readonly displacement?: number;
  /** Signed wall velocity, m/s. Default 0. */
  readonly velocity?: number;
}

/** Derived coefficients of the free spherical breathing mode, in SI units. */
export interface BubbleAcousticMode {
  readonly radius: number;
  readonly naturalFrequency: number;
  readonly frequency: number;
  readonly decay: number;
  readonly radiationDecay: number;
  readonly viscousDecay: number;
  readonly liquidMass: number;
  readonly soundSpeed: number;
  readonly density: number;
}

export interface BubbleKernel {
  readonly mode: BubbleAcousticMode;
  readonly sine: number;
  readonly cosine: number;
  readonly energy: number;
}

export function fluidSoundError(fix: string): MargoError {
  return new MargoError('state', `${fix} See https://margoengine.com/errors#physics-fluid-sound`);
}

const positive = (value: number): boolean => Number.isFinite(value) && value > 0;
const nonnegative = (value: number): boolean => Number.isFinite(value) && value >= 0;

/** Linearized Rayleigh–Plesset frequency and the first-order radiation and viscous losses. */
export function bubbleAcousticMode(options: BubbleAcousticMedium): BubbleAcousticMode {
  if (!options || typeof options !== 'object')
    throw fluidSoundError('Supply the bubble radius and any local liquid properties.');
  const {
    radius,
    pressure = 101325,
    density = 998.2,
    soundSpeed = 1482,
    viscosity = 0.001002,
    surfaceTension = 0.072,
    gasExponent = 1.4,
    thermalDecay = 0,
  } = options;
  if (
    ![radius, pressure, density, soundSpeed].every(positive) ||
    ![viscosity, surfaceTension, thermalDecay].every(nonnegative) ||
    !(gasExponent >= 1 && Number.isFinite(gasExponent))
  )
    throw fluidSoundError(
      'Use positive radius, absolute pressure, density and sound speed, gas exponent at least one, and nonnegative losses.',
    );

  const areaDensity = density * radius * radius;
  const laplace = (2 * surfaceTension) / radius;
  const angularSquare = (3 * gasExponent * (pressure + laplace) - laplace) / areaDensity;
  const angular = Math.sqrt(angularSquare);
  const radiationDecay = (angularSquare * radius) / (2 * soundSpeed);
  const viscousDecay = (2 * viscosity) / areaDensity;
  const decay = radiationDecay + viscousDecay + thermalDecay;
  const oscillation = Math.sqrt((angular - decay) * (angular + decay));
  const liquidMass = 4 * Math.PI * areaDensity * radius;
  if (![angular, oscillation, liquidMass, radiationDecay, decay].every(positive) || angular * radius > 0.1 * soundSpeed)
    throw fluidSoundError(
      'Use a finite underdamped bubble with radius less than a tenth of the acoustic reduced wavelength.',
    );
  return Object.freeze({
    radius,
    naturalFrequency: angular / TAU,
    frequency: oscillation / TAU,
    decay,
    radiationDecay,
    viscousDecay,
    liquidMass,
    soundSpeed,
    density,
  });
}

export function bindExcitation(mode: BubbleAcousticMode, excitation: BubbleExcitation): BubbleKernel {
  if (!excitation || typeof excitation !== 'object')
    throw fluidSoundError('Supply the initial radial displacement and wall velocity.');
  const { displacement = 0, velocity = 0 } = excitation;
  const angular = mode.naturalFrequency * TAU;
  const sine = (velocity + mode.decay * displacement) / (mode.frequency * TAU);
  const speed = angular * displacement;
  const energy = 0.5 * mode.liquidMass * (speed * speed + velocity * velocity);
  if (!(hypot(displacement, sine) <= 0.1 * mode.radius && nonnegative(energy)))
    throw fluidSoundError(
      'Reduce the initial wall speed or displacement to keep the radial amplitude within ten percent of the radius.',
    );
  return { mode, sine, cosine: displacement, energy };
}

/** Checked fixed-position propagation, from an isolated bubble to a receiver in the same liquid. */
export function pathScale(mode: BubbleAcousticMode, distance: number): number {
  const scale = (mode.density * mode.radius * mode.radius) / distance;
  if (!(distance >= 10 * mode.radius && Number.isFinite(distance) && positive(scale)))
    throw fluidSoundError('Place the receiver at least ten bubble radii away in the same unbounded liquid.');
  return scale;
}

/** Pressure at a retarded source time. Values before creation and after underflow are zero. */
export function pressureAt(kernel: BubbleKernel, sourceAge: number, scale: number): number {
  if (sourceAge < 0 || kernel.energy === 0) return 0;
  const { mode, sine, cosine } = kernel;
  const envelope = exp(-mode.decay * sourceAge);
  if (envelope === 0) return 0;
  const angular = mode.frequency * TAU;
  const phase = angular * sourceAge;
  const s = sin(phase);
  const c = cos(phase);
  const position = cosine * c + sine * s;
  const speed = angular * (sine * c - cosine * s) - mode.decay * position;
  const natural = mode.naturalFrequency * TAU;
  const pressure = -scale * envelope * (natural * natural * position + 2 * mode.decay * speed);
  if (!Number.isFinite(pressure))
    throw fluidSoundError('Reduce excitation or increase the receiver distance so acoustic pressure remains finite.');
  return pressure || 0;
}

/** A pressure response to prescribed small initial motion of one spherical bubble. */
export class BubbleRing {
  /** The accepted physical resonance and loss coefficients. */
  readonly mode: BubbleAcousticMode;
  /** The initial energy of the radial mode, J. */
  readonly energy: number;
  private readonly kernel: BubbleKernel;

  /** Omitted displacement and velocity produce silence. */
  constructor(options: BubbleAcousticMedium, excitation: BubbleExcitation = {}) {
    this.mode = bubbleAcousticMode(options);
    this.kernel = bindExcitation(this.mode, excitation);
    this.energy = this.kernel.energy;
  }

  /** Signed pressure in Pa, at seconds after emission and a receiver distance in metres. */
  pressure(seconds: number, distance: number): number {
    if (!Number.isFinite(seconds))
      throw fluidSoundError('Sample the bubble at a finite time in seconds from emission.');
    return pressureAt(this.kernel, seconds - distance / this.mode.soundSpeed, pathScale(this.mode, distance));
  }
}
