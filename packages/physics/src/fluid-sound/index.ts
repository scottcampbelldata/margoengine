import { cos, exp, hypot, sin } from '@margoengine/math/pinned';
import { regionWords } from '../world/memory.js';
import {
  BASE_RATE,
  type FieldDescriptor,
  type Port,
  type Region,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';
import {
  bindExcitation,
  bubbleAcousticMode,
  fluidSoundError,
  pathScale,
  type BubbleAcousticMedium,
  type BubbleExcitation,
} from './bubble.js';

export {
  BubbleRing,
  bubbleAcousticMode,
  type BubbleAcousticMedium,
  type BubbleAcousticMode,
  type BubbleExcitation,
} from './bubble.js';

type Position = readonly [number, number, number];
const TAU = 2 * Math.PI;
const PCM_LAYOUT = 1;
const CLOCK_WORDS = 6;
const F32 = Float32Array.BYTES_PER_ELEMENT;
const F64 = Float64Array.BYTES_PER_ELEMENT;

/** A prescribed pulse from an immersed bubble, located in the listener's signed world cell. */
export interface BubbleAcousticEvent {
  /** Time of the initial radial motion in world seconds, at or after frame zero. */
  readonly time: number;
  /** Source position in metres relative to the solver's cell. */
  readonly position: Position;
  readonly medium: BubbleAcousticMedium;
  readonly excitation: BubbleExcitation;
}

/** A normally submerged, fixed hydrophone and its finite sample history. */
export interface FluidSoundParams {
  readonly listener: Position;
  readonly events: readonly BubbleAcousticEvent[];
  /** Integer samples per second from 8000 to 96000. Default 48000. */
  readonly sampleRate?: number;
  /** Retained seconds of accepted samples. At least one 60 Hz frame, default 0.25. */
  readonly historySeconds?: number;
}

/** A detached mono pressure block in Pa and its absolute audio sample clock. */
export interface FluidSoundBlock {
  readonly sampleRate: number;
  readonly firstSample: number;
  readonly samples: Float32Array<ArrayBuffer>;
}

interface Arrival {
  readonly seconds: number;
  readonly firstSample: number;
  readonly decay: number;
  readonly angular: number;
  readonly cosine: number;
  readonly sine: number;
  readonly deltaCosine: number;
  readonly deltaSine: number;
}

interface State {
  readonly host: SolverHost;
  readonly output: Region;
  readonly history: Region;
  readonly clock: Region;
  readonly sampleRate: number;
  readonly historyCapacity: number;
  readonly trial: Float64Array;
  readonly arrivals: readonly Arrival[];
}

function descriptor(name: string, quantity: string, unit: string): FieldDescriptor {
  return Object.freeze({ name, quantity, unit, kind: 'scalarSeries', centring: 'cell' });
}

function position(value: Position): boolean {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  );
}

function arrival(event: BubbleAcousticEvent, listener: Position, sampleRate: number): Arrival | null {
  if (!event || !position(event.position) || !(event.time >= 0 && Number.isFinite(event.time)))
    throw fluidSoundError('Give each bubble a finite position and a nonnegative release time in seconds.');
  const mode = bubbleAcousticMode(event.medium);
  const { sine, cosine, energy } = bindExcitation(mode, event.excitation);
  const distance = hypot(
    event.position[0] - listener[0],
    event.position[1] - listener[1],
    event.position[2] - listener[2],
  );
  const scale = pathScale(mode, distance);
  if (energy === 0) return null;
  if (2 * mode.frequency >= sampleRate)
    throw fluidSoundError('Increase the sample rate above twice the damped bubble frequency or use a larger bubble.');
  const seconds = event.time + distance / mode.soundSpeed;
  const firstSample = Math.ceil(seconds * sampleRate);
  const angular = TAU * mode.frequency;
  const natural = TAU * mode.naturalFrequency;
  const decay = mode.decay;
  const a = natural * natural - 2 * decay * decay;
  const b = 2 * decay * angular;
  const pressureCosine = -scale * (a * cosine + b * sine);
  const pressureSine = -scale * (a * sine - b * cosine);
  const stepDecay = exp(-decay / sampleRate);
  if (!Number.isSafeInteger(firstSample) || !Number.isFinite(pressureCosine) || !Number.isFinite(pressureSine))
    throw fluidSoundError('Reduce source travel time or excitation to fit the sample clock and pressure range.');
  return {
    seconds,
    firstSample,
    decay,
    angular,
    cosine: pressureCosine,
    sine: pressureSine,
    deltaCosine: stepDecay * cos(angular / sampleRate),
    deltaSine: stepDecay * sin(angular / sampleRate),
  };
}

function spread(block: Float64Array, pulse: Arrival, sampleRate: number, start: number, count: number): void {
  const i0 = Math.max(0, pulse.firstSample - start);
  const age = Math.max(0, (start + i0) / sampleRate - pulse.seconds);
  const envelope = exp(-pulse.decay * age);
  if (envelope === 0) return;
  let real = envelope * cos(pulse.angular * age);
  let imaginary = envelope * sin(pulse.angular * age);
  for (let i = i0; i < count; i++) {
    block[i]! += pulse.cosine * real + pulse.sine * imaginary;
    const next = pulse.deltaCosine * real - pulse.deltaSine * imaginary;
    imaginary = pulse.deltaSine * real + pulse.deltaCosine * imaginary;
    real = next;
  }
}

function words(state: State, region: Region): Float32Array {
  return regionWords(state.host.memory, region) as Float32Array;
}

function clockOf(state: State): Float64Array {
  return regionWords(state.host.memory, state.clock) as Float64Array;
}

/** Renders signed underwater pressure from simultaneous spherical bubble pulses on a world-owned sample clock. */
export class FluidSoundSolver implements Solver<FluidSoundParams> {
  /** Layout 1 f32 mono pressure in Pa, padded with zeros beyond the latest block. */
  readonly pcmField: FieldDescriptor;
  /** Layout 1 f64 sample rate, next sample, block start, count, clock remainder and oldest retained sample. */
  readonly clockField: FieldDescriptor;
  private state?: State;

  /** Give each fixed hydrophone its own field namespace. */
  constructor(readonly id = 'fluidSound') {
    if (typeof id !== 'string' || !id.trim()) throw fluidSoundError('Use a unique nonempty fluid sound solver id.');
    this.pcmField = descriptor(id + '.pcm', 'underwaterAcousticPressure', 'Pa');
    this.clockField = descriptor(id + '.clock', 'fluidAcousticClock', 'Hz, sample, sample, sample, remainder, sample');
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => 0,
      fields: [
        { field: this.pcmField, access: 'write' },
        { field: this.clockField, access: 'write' },
      ],
    };
  }

  init(host: SolverHost, params: FluidSoundParams): void {
    if (this.state) throw fluidSoundError('Create a fresh fluid sound solver for each world.');
    if (!params || !position(params.listener) || !Array.isArray(params.events))
      throw fluidSoundError('Give the solver a hydrophone position and a list of bubble events.');
    const { sampleRate = 48000, historySeconds = 0.25 } = params;
    if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000)
      throw fluidSoundError('Choose a whole sample rate between 8000 and 96000 Hz.');
    const blockCapacity = Math.ceil(sampleRate / BASE_RATE);
    const historyCapacity = Math.ceil(sampleRate * historySeconds);
    if (!Number.isFinite(historySeconds) || historySeconds < 1 / BASE_RATE || !(historyCapacity * F32 < 0x100000000))
      throw fluidSoundError('Choose a finite sample history of at least one world step that fits the world memory.');
    const arrivals = params.events
      .map((event) => arrival(event, params.listener, sampleRate))
      .filter((pulse) => pulse !== null)
      .sort((a, b) => a.firstSample - b.firstSample);
    const output = host.allocate(this.pcmField.name, blockCapacity * F32, 'f32', PCM_LAYOUT);
    const history = host.allocate(this.id + '.history', historyCapacity * F32, 'f32', PCM_LAYOUT);
    const clock = host.allocate(this.clockField.name, CLOCK_WORDS * F64, 'f64', PCM_LAYOUT);
    const state = {
      host,
      output,
      history,
      clock,
      sampleRate,
      historyCapacity,
      trial: new Float64Array(blockCapacity),
      arrivals,
    };
    clockOf(state)[0] = sampleRate;
    this.state = state;
  }

  step(context: StepContext): void {
    const state = this.active();
    const { sampleRate, historyCapacity, trial, arrivals } = state;
    const clock = clockOf(state);
    if (context.level !== 0 || !Number.isSafeInteger(context.tick) || context.tick < 0)
      throw fluidSoundError('Step the acoustic solver on its 60 Hz PhysicsWorld clock.');
    const elapsedSeconds = Math.floor(context.tick / BASE_RATE);
    const partial = (context.tick % BASE_RATE) * sampleRate;
    const start = elapsedSeconds * sampleRate + Math.floor(partial / BASE_RATE);
    const cursor = clock[1]!;
    if (cursor && cursor !== start)
      throw fluidSoundError('Advance the PhysicsWorld continuously or restore the full world snapshot before seeking.');
    const numerator = sampleRate + (partial % BASE_RATE);
    const count = Math.floor(numerator / BASE_RATE);
    const end = start + count;
    if (!Number.isSafeInteger(end))
      throw fluidSoundError('Start a new take before the acoustic clock exceeds the exact sample index range.');
    trial.fill(0);
    for (const pulse of arrivals) {
      if (pulse.firstSample >= end) break;
      spread(trial, pulse, sampleRate, start, count);
    }
    for (let i = 0; i < count; i++) {
      if (!Number.isFinite(Math.fround(trial[i]!)))
        throw fluidSoundError(
          'Reduce overlapping bubble excitation or move the hydrophone away to keep float32 pressure finite.',
        );
    }
    const output = words(state, state.output);
    const history = words(state, state.history);
    output.set(trial);
    const offset = start % historyCapacity;
    const head = Math.min(count, historyCapacity - offset);
    history.set(output.subarray(0, head), offset);
    history.set(output.subarray(head, count));
    clock[1] = end;
    clock[2] = start;
    clock[3] = count;
    clock[4] = numerator - count * BASE_RATE;
    clock[5] = Math.max(end - historyCapacity, cursor ? clock[5]! : start);
  }

  private active(): State {
    if (!this.state)
      throw fluidSoundError('Add the sound solver to a PhysicsWorld before reading its accepted samples.');
    return this.state;
  }

  /** Copy the latest accepted pressure block. Frame zero returns an empty block. */
  block(): FluidSoundBlock {
    const state = this.active();
    const clock = clockOf(state);
    return {
      sampleRate: state.sampleRate,
      firstSample: clock[2]!,
      samples: words(state, state.output).slice(0, clock[3]!),
    };
  }

  /** Copy retained samples from an absolute sample index through the end of the latest block. */
  copySince(firstSample: number): FluidSoundBlock {
    const state = this.active();
    const { sampleRate, historyCapacity } = state;
    const clock = clockOf(state);
    const end = clock[1]!;
    if (!Number.isSafeInteger(firstSample) || firstSample < clock[5]! || firstSample > end)
      throw fluidSoundError('Use an available first sample or retain more history for the sound collector.');
    const length = end - firstSample;
    const samples = new Float32Array(length);
    const history = words(state, state.history);
    const offset = firstSample % historyCapacity;
    const head = Math.min(length, historyCapacity - offset);
    samples.set(history.subarray(offset, offset + head));
    samples.set(history.subarray(0, length - head), head);
    return { sampleRate, firstSample, samples };
  }

  exportPorts(tick: number): readonly Port[] {
    const state = this.active();
    const cell = state.host.cell;
    return [
      { field: this.pcmField.name, region: state.output, tick, cell },
      { field: this.clockField.name, region: state.clock, tick, cell },
    ];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    const state = this.active();
    return [state.output, state.history, state.clock];
  }

  extraState(): readonly Region[] {
    return [];
  }
}
