import { cos, sin } from '@margoengine/math/pinned';
import {
  WAVE_ACTION_LAYOUT,
  WAVE_ACTION_OFFER_WORDS,
  WAVE_ACTION_RECEIPT_WORDS,
  copyWaveActionBoundary,
  invalidWaveAction,
  readWaveActionReceipt,
  waveActionAngle,
  type WaveActionBoundary,
} from '../sea/wave-action-boundary.js';
import { regionWords } from '../world/memory.js';
import type { Region, SolverHost, StepContext } from '../world/solver.js';

/** A single exterior cell face and the frequency bin to exchange with a phase-resolved local solver. */
export interface WaveActionOutlet {
  readonly boundary: WaveActionBoundary;
  readonly axis: 'x' | 'z';
  readonly edge: 'low' | 'high';
  /** Zero-based cell index along the edge, counting in the increasing transverse direction. */
  readonly segment: number;
  /** Zero-based frequency index. The two direction bins are normal and antinormal to the face. */
  readonly frequencyBin: number;
}

interface OutletGrid {
  readonly cells: readonly [number, number];
  readonly corner: readonly [number, number];
  readonly spacing: number;
  readonly depth: number;
  readonly density: number;
  readonly gravity: number;
  readonly frequencies: Float64Array;
  readonly widths: Float64Array;
  readonly directions: Float64Array;
  readonly groupVelocity: Float64Array;
}

const step60Hz = 1 / 60;
const tau = 2 * Math.PI;
const completedTick = WAVE_ACTION_RECEIPT_WORDS;
const carryWords = 66; // 2,098 binary digits cover every finite nonnegative f64 in 2^-1074 units.

// Integer units of Number.MIN_VALUE preserve every representable face contribution before summation.
function actionUnits(view: DataView, value: number): bigint {
  const significandBit = 0x10000000000000n;
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  const exponent = (bits >> 52n) & 0x7ffn;
  const fraction = bits & (significandBit - 1n);
  return exponent === 0n ? fraction : (significandBit | fraction) << (exponent - 1n);
}

function offeredAmount(view: DataView, total: bigint): number {
  // Keep only the digits the public f64 can hold. The exact remainder stays in the unoffered state.
  const bits = total.toString(2).length;
  const shift = bits - 53;
  const encoding = shift < 0 ? total : (BigInt(shift + 1) << 52n) | ((total >> BigInt(shift)) & 0xfffffffffffffn);
  view.setBigUint64(0, encoding);
  return view.getFloat64(0);
}

export function copyWaveActionOutlet(outlet: WaveActionOutlet): WaveActionOutlet {
  if (
    (outlet?.axis !== 'x' && outlet?.axis !== 'z') ||
    (outlet.edge !== 'low' && outlet.edge !== 'high') ||
    !Number.isSafeInteger(outlet.segment) ||
    outlet.segment < 0 ||
    !Number.isSafeInteger(outlet.frequencyBin) ||
    outlet.frequencyBin < 0
  )
    throw invalidWaveAction(
      'Select one exterior axis, low or high edge, and nonnegative whole segment and frequency indices.',
    );
  return { ...outlet, boundary: copyWaveActionBoundary(outlet.boundary) };
}

/** Offshore state for one action exit. Both transport paths use the same first-order exterior face. */
export class WaveActionOutletLedger {
  readonly offer: Region;
  readonly settled: Region;
  readonly unoffered: Region;
  private readonly word: number;
  private readonly returnWord: number;
  private readonly signedSpeed: number;
  private readonly normalSign: number;
  private readonly actionPerVariance: number;
  private readonly actionPerCell: number;
  private readonly offerCandidate = new Float64Array(2);
  private readonly receiptCandidate = new Float64Array(completedTick + 1);
  private readonly actionBits = new DataView(new ArrayBuffer(8));
  private readonly finiteActionLimit = actionUnits(this.actionBits, Number.MAX_VALUE);
  private sweptAction = 0n;
  private carryCandidate: bigint | undefined;

  constructor(
    private readonly host: SolverHost,
    private readonly outlet: WaveActionOutlet,
    private readonly grid: OutletGrid,
  ) {
    const { axis, edge, segment, frequencyBin } = outlet;
    const {
      cells: [nx, nz],
      corner: [x0, z0],
      spacing,
      depth,
      density,
      gravity,
      frequencies,
      widths,
      directions,
    } = grid;
    const isX = axis === 'x';
    if (segment >= (isX ? nz : nx) || frequencyBin >= frequencies.length)
      throw invalidWaveAction('Choose one segment on the selected exterior edge and an existing frequency index.');
    this.normalSign = edge === 'low' ? -1 : 1;
    const normalX = isX ? this.normalSign : 0;
    const normalZ = isX ? 0 : this.normalSign;
    const incident = waveActionAngle(normalX, normalZ);
    const reflected = waveActionAngle(-normalX, -normalZ);
    const outgoingBin = (incident / tau) * directions.length;
    const reflectedBin = (reflected / tau) * directions.length;
    if (!Number.isInteger(outgoingBin) || !Number.isInteger(reflectedBin))
      throw invalidWaveAction('Use an even number of directions for an X edge, or a multiple of four for a Z edge.');
    const face = edge === 'low' ? 0 : isX ? nx : nz;
    const along = edge === 'low' ? face : face - 1;
    const donor = isX ? along + nx * segment : segment + nx * along;
    const x = x0 + (isX ? face : segment + 0.5) * spacing;
    const z = z0 + (isX ? segment + 0.5 : face) * spacing;
    const base = (donor * frequencies.length + frequencyBin) * directions.length;
    this.word = base + outgoingBin;
    this.returnWord = base + reflectedBin;
    const projection = isX ? cos(directions[outgoingBin]!) : sin(directions[outgoingBin]!);
    this.signedSpeed = grid.groupVelocity[donor * frequencies.length + frequencyBin]! * projection;
    const frequency = frequencies[frequencyBin]!;
    // Bretherton & Garrett (1968), and Booij et al. (1999), action density = wave energy / intrinsic frequency.
    // The spectrum stores surface variance per Hz·rad. The selected exterior face has length `spacing`.
    this.actionPerVariance =
      (density * gravity * widths[frequencyBin]! * (tau / directions.length)) / (tau * frequency);
    this.actionPerCell = this.actionPerVariance * spacing * spacing;
    if (!(this.normalSign * this.signedSpeed > 0 && this.actionPerCell > 0 && Number.isFinite(this.actionPerCell)))
      throw invalidWaveAction(
        'Use resolved wave frequency, gravity, depth, density and cell dimensions for the outlet.',
      );
    this.offer = host.allocate('waveActionOffer', WAVE_ACTION_OFFER_WORDS * 8, 'f64', WAVE_ACTION_LAYOUT);
    this.settled = host.allocate('waveActionSettlement', (completedTick + 1) * 8, 'f64', WAVE_ACTION_LAYOUT);
    this.unoffered = host.allocate('waveActionUnoffered', carryWords * 4, 'u32', WAVE_ACTION_LAYOUT);
    this.words(this.offer).set([0, 0, x, z, normalX, normalZ, spacing, depth, density, frequency, incident, reflected]);
    this.words(this.settled)[completedTick] = -1;
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }

  /** Copy the requested receipt from its own memory before any donor work can overwrite a candidate. */
  begin(context: StepContext, dt: number): number | undefined {
    if (context.level !== 0 || dt !== step60Hz)
      throw invalidWaveAction('Step both boundary solvers at rate level zero, with the offshore solver first.');
    const last = this.words(this.settled);
    if (context.tick === last[completedTick]) return undefined;
    if (context.tick < last[completedTick]!)
      throw invalidWaveAction('Restore the whole boundary pair from the same snapshot before rewinding its clock.');
    const field = this.outlet.boundary.receipt;
    const received = readWaveActionReceipt(
      this.host.memory,
      context.inputs.get(field.name),
      field,
      context.tick - 1,
      context.cell,
    );
    const issued = this.words(this.offer);
    const { sequence, acknowledgedOffer, acceptedIncidentAction, reflectedAction, dissipatedAction } = received;
    const repeated = sequence === last[0];
    const sameAcknowledgment = acknowledgedOffer === last[1];
    const sameReturns = reflectedAction === last[3] && dissipatedAction === last[4];
    if (
      (repeated ? !(sameAcknowledgment && sameReturns) : sequence !== last[0]! + 1) ||
      (sameAcknowledgment
        ? acceptedIncidentAction !== last[2]
        : acknowledgedOffer !== issued[0] || acceptedIncidentAction !== issued[1] || acknowledgedOffer <= last[1]!) ||
      (!repeated && sameAcknowledgment && sameReturns) ||
      reflectedAction < last[3]! ||
      dissipatedAction < last[4]!
    )
      throw invalidWaveAction(
        'Reuse an identical receipt or issue its next sequence. Acknowledge the full current offer and preserve cumulative amounts.',
      );
    const reflectedDelta = reflectedAction - last[3]!;
    const credit = reflectedDelta / this.actionPerCell;
    if (reflectedDelta > 0 && !(credit > 0 && Number.isFinite(credit)))
      throw invalidWaveAction('Keep reflected action and the resulting spectrum increment within finite f64 range.');
    this.receiptCandidate.set([
      sequence,
      acknowledgedOffer,
      acceptedIncidentAction,
      reflectedAction,
      dissipatedAction,
      context.tick,
    ]);
    this.offerCandidate.set(issued.subarray(0, 2));
    this.sweptAction = 0n;
    this.carryCandidate = undefined;
    return credit;
  }

  capture(words: Float64Array, axis: 'x' | 'z', dt: number): void {
    if (axis !== this.outlet.axis) return;
    // TS and Wasm use this same signed multiplication for a wet/exterior upwind face.
    const flux = this.normalSign * (this.signedSpeed * words[this.word]!);
    const action = dt * flux * this.grid.spacing * this.actionPerVariance;
    if (!Number.isFinite(action) || !(flux >= 0))
      throw invalidWaveAction('Reduce the spectrum or use physically resolved face, interval and frequency scales.');
    if (action > 0) this.sweptAction += actionUnits(this.actionBits, action);
  }

  /** Validate all action changes before publishing any accepted region or the offshore clock. */
  prepare(words: Float64Array, reflectedCredit: number): void {
    if (this.sweptAction > 0n) {
      const pending = regionWords(this.host.memory, this.unoffered) as Uint32Array;
      let remainder = 0n;
      for (let i = pending.length - 1; i >= 0; i--) remainder = (remainder << 32n) | BigInt(pending[i]!);
      const total = actionUnits(this.actionBits, this.offerCandidate[1]!) + remainder + this.sweptAction;
      if (total > this.finiteActionLimit)
        throw invalidWaveAction(
          'Start a new boundary ledger before cumulative offered action exceeds finite f64 range.',
        );
      const action = offeredAmount(this.actionBits, total);
      if (action > this.offerCandidate[1]!) {
        const sequence = this.offerCandidate[0]! + 1;
        if (!Number.isSafeInteger(sequence))
          throw invalidWaveAction(
            'Start a new boundary ledger before its next sequence exceeds the safe integer range.',
          );
        this.offerCandidate.set([sequence, action]);
      }
      this.carryCandidate = total - actionUnits(this.actionBits, action);
    }
    if (reflectedCredit > 0) {
      const old = words[this.returnWord]!;
      const next = old + reflectedCredit;
      if (!Number.isFinite(next) || !(next > old))
        throw invalidWaveAction(
          'Use spectrum and reflected action scales that resolve the returning increment in f64.',
        );
      words[this.returnWord] = next;
    }
  }

  accept(): void {
    this.words(this.offer).set(this.offerCandidate);
    this.words(this.settled).set(this.receiptCandidate);
    if (this.carryCandidate !== undefined) {
      const pending = regionWords(this.host.memory, this.unoffered) as Uint32Array;
      let remainder = this.carryCandidate;
      for (let i = 0; i < pending.length; i++, remainder >>= 32n) pending[i] = Number(BigInt.asUintN(32, remainder));
    }
  }
}
