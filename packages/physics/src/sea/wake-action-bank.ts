import { sin } from '@margoengine/math/pinned';
import { regionWords } from '../world/memory.js';
import { rateOf, type Port, type Region, type SolverHost, type StepContext } from '../world/solver.js';
import {
  invalidWaveAction,
  readWaveActionOffer,
  type WaveActionBoundary,
  type WaveActionOffer,
  WAVE_ACTION_LAYOUT,
  WAVE_ACTION_RECEIPT_WORDS,
} from './wave-action-boundary.js';

const PI = 3.141592653589793;
const DT = 1 / rateOf(0);
const PERIODS = 8;

const LAST_TICK = 0;
const BOOKED = 1;
const SAMPLE = 2;
const AMPLITUDE = 3;
const TRACE = 4;
const NORMAL = 5;
const INJECTED = 6;
const STATE_WORDS = 7;

export interface WakeActionStage {
  readonly incidentPotentialRate: number;
  readonly previousTrace: number;
  readonly previousNormalVelocity: number;
}

interface WakeActionWork {
  readonly endpointTrace: number;
  readonly endpointNormalVelocity: number;
  readonly incidentWork: number;
  readonly outgoingWork: number;
}

/**
 * Holds accepted wave action until a finite wake can launch it as a narrow packet.
 * The face operator measures the work in each direction. The bank itself owns no wave state.
 */
export class WakeActionBank {
  readonly outbound: Region;
  readonly history: Region;
  private readonly weights: Float64Array;
  private readonly waveRms: number;
  private readonly omega: number;
  private readonly trial = new Float64Array(STATE_WORDS);
  private readonly receipt = new Float64Array(WAVE_ACTION_RECEIPT_WORDS);

  constructor(
    private readonly host: SolverHost,
    private readonly fields: WaveActionBoundary,
    private readonly reference: WaveActionOffer,
    private readonly incidentWorkScale: number,
  ) {
    const samples = Math.ceil(PERIODS / (reference.frequency * DT));
    if (!(samples >= 16 && samples <= 100_000 && incidentWorkScale > 0 && Number.isFinite(incidentWorkScale)))
      throw invalidWaveAction('Use a resolved band on the shared 60 Hz clock and a finite wet aperture.');
    this.omega = 2 * PI * reference.frequency;
    this.weights = new Float64Array(samples);
    let squares = 0;
    for (let i = 0; i < samples; i++) {
      const time = (i + 0.5) * DT;
      const taper = sin((PI * (i + 0.5)) / samples);
      const weight = sin(this.omega * time) * taper * taper;
      this.weights[i] = weight;
      squares += weight * weight;
    }
    this.waveRms = Math.sqrt(squares);
    this.outbound = host.allocate(fields.receipt.name, WAVE_ACTION_RECEIPT_WORDS * 8, 'f64', WAVE_ACTION_LAYOUT);
    this.history = host.allocate(`${fields.receipt.name}.state`, STATE_WORDS * 8, 'f64', WAVE_ACTION_LAYOUT);
    const state = this.words(this.history);
    state[LAST_TICK] = -1;
    state[SAMPLE] = this.weights.length;
  }

  begin(context: StepContext, dt: number): WakeActionStage | undefined {
    const state = this.words(this.history);
    const last = state[LAST_TICK]!;
    if (context.tick === last) return undefined;
    if (context.level !== 0 || dt !== DT || context.tick !== last + 1)
      throw invalidWaveAction(
        'Start the donor and receiving wake together at the 60 Hz base rate and restore matching snapshots.',
      );
    const offer = readWaveActionOffer(
      this.host.memory,
      context.inputs.get(this.fields.offer.name),
      this.fields.offer,
      context.tick,
      context.cell,
    );
    const { reference } = this;
    if (
      offer.x !== reference.x ||
      offer.z !== reference.z ||
      offer.nx !== reference.nx ||
      offer.nz !== reference.nz ||
      offer.length !== reference.length ||
      offer.depth !== reference.depth ||
      offer.density !== reference.density ||
      offer.frequency !== reference.frequency
    )
      throw invalidWaveAction(
        'Leave the matched face, water and carrier frequency unchanged while the wake is attached.',
      );
    this.trial.set(state);
    this.receipt.set(this.words(this.outbound));
    const previousSequence = this.receipt[1]!;
    const received = this.receipt[2]!;
    if (
      offer.sequence < previousSequence ||
      (offer.sequence === previousSequence ? offer.offeredAction !== received : !(offer.offeredAction > received))
    )
      throw invalidWaveAction('Publish a consistent cumulative offshore offer with an increasing sequence.');
    this.trial[LAST_TICK] = context.tick;
    this.receipt[1] = offer.sequence;
    this.receipt[2] = offer.offeredAction;
    const queued = offer.offeredAction - this.trial[BOOKED]!;
    if (this.trial[SAMPLE] === this.weights.length && queued > 0) {
      const amplitude = (Math.sqrt(queued) * Math.sqrt(this.omega / this.incidentWorkScale)) / this.waveRms;
      if (!(amplitude > 0 && Number.isFinite(amplitude)))
        throw invalidWaveAction('Scale the incident action to a resolved packet with finite pressure and velocity.');
      this.trial[AMPLITUDE] = amplitude;
      this.trial[BOOKED] = offer.offeredAction;
      this.trial[SAMPLE] = 0;
    }
    const sample = this.trial[SAMPLE]!;
    const rate = sample < this.weights.length ? this.weights[sample]! * this.trial[AMPLITUDE]! : 0;
    if (sample < this.weights.length) this.trial[SAMPLE] = sample + 1;
    return {
      incidentPotentialRate: rate,
      previousTrace: this.trial[TRACE]!,
      previousNormalVelocity: this.trial[NORMAL]!,
    };
  }

  /** Validate trial work against the accepted donor ledger before either solver publishes. */
  finish(work: WakeActionWork, absorbed: number): void {
    this.trial[TRACE] = work.endpointTrace;
    this.trial[NORMAL] = work.endpointNormalVelocity;
    this.trial[INJECTED]! += work.incidentWork / this.omega;
    this.receipt[3]! += work.outgoingWork / this.omega;
    this.receipt[4]! += absorbed / this.omega;
    const prior = this.words(this.outbound);
    if (
      !this.trial.every(Number.isFinite) ||
      !this.receipt.every(Number.isFinite) ||
      ![work.incidentWork, work.outgoingWork, absorbed].every((value) => value >= 0) ||
      this.receipt[3]! + this.receipt[4]! > this.receipt[2]! ||
      this.trial[INJECTED]! > this.receipt[2]! * (1 + 16 * this.weights.length * Number.EPSILON)
    )
      throw invalidWaveAction(
        'Keep the inlet and sponge within the available incident wave action. Resolve the face and packet.',
      );
    if (this.receipt.subarray(1).some((value, i) => value !== prior[i + 1])) {
      if (!Number.isSafeInteger(prior[0]! + 1))
        throw invalidWaveAction('Start a fresh wave exchange before the receipt sequence loses integer precision.');
      this.receipt[0] = prior[0]! + 1;
    }
  }

  accept(): void {
    this.words(this.history).set(this.trial);
    this.words(this.outbound).set(this.receipt);
  }

  endpoint(): { readonly trace: number; readonly normalVelocity: number } {
    const state = this.words(this.history);
    return { trace: state[TRACE]!, normalVelocity: state[NORMAL]! };
  }

  port(tick: number): Port {
    return { field: this.fields.receipt.name, tick, region: this.outbound, cell: this.host.cell };
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }
}
