import { MargoError } from '@margoengine/math/errors';
import type { Cell, FieldDescriptor, Port } from '../world/solver.js';

/** The two field declarations of a single offshore-to-local wave-action exchange. */
export interface WaveActionBoundary {
  readonly offer: FieldDescriptor;
  readonly receipt: FieldDescriptor;
}

export const WAVE_ACTION_LAYOUT = 1;
export const WAVE_ACTION_OFFER_WORDS = 12;
export const WAVE_ACTION_RECEIPT_WORDS = 5;

export interface WaveActionOffer {
  readonly sequence: number;
  readonly offeredAction: number;
  readonly x: number;
  readonly z: number;
  readonly nx: number;
  readonly nz: number;
  readonly length: number;
  readonly depth: number;
  readonly density: number;
  readonly frequency: number;
  readonly incidentAngle: number;
  readonly reflectedAngle: number;
}

export interface WaveActionReceipt {
  readonly sequence: number;
  readonly acknowledgedOffer: number;
  readonly acceptedIncidentAction: number;
  readonly reflectedAction: number;
  readonly dissipatedAction: number;
}

export function invalidWaveAction(fix: string): MargoError {
  return new MargoError(
    'state',
    `Invalid wave-action exchange. ${fix} See https://margoengine.com/errors#wave-spectrum`,
  );
}

/** Create one named pair. Share the returned pair between the offshore donor and its local receiver. */
export function waveActionBoundary(name: string): WaveActionBoundary {
  if (typeof name !== 'string' || !name.trim())
    throw invalidWaveAction('Name the boundary with a nonempty field prefix unique in the world.');
  const descriptor = (suffix: 'offer' | 'receipt'): FieldDescriptor => ({
    name: `${name}.${suffix}`,
    kind: 'surfaceSampleSet',
    quantity: 'waveAction',
    unit: 'J s',
    centring: 'face',
  });
  return { offer: descriptor('offer'), receipt: descriptor('receipt') };
}

/** @internal Copy the declarations so caller mutation cannot change the registered field. */
export function copyWaveActionBoundary(boundary: WaveActionBoundary): WaveActionBoundary {
  const name = boundary?.offer?.name;
  if (typeof name !== 'string' || !name.endsWith('.offer'))
    throw invalidWaveAction('Create both field declarations with waveActionBoundary(name).');
  const pair = waveActionBoundary(name.slice(0, -'.offer'.length));
  for (const end of ['offer', 'receipt'] as const) {
    const actual = boundary[end];
    const expected = pair[end];
    if (
      actual?.name !== expected.name ||
      actual.kind !== expected.kind ||
      actual.quantity !== expected.quantity ||
      actual.unit !== expected.unit ||
      actual.centring !== expected.centring
    )
      throw invalidWaveAction('Use the two matching SI descriptors returned by waveActionBoundary(name).');
  }
  return pair;
}

/** @internal Canonical radians of an axis-aligned unit direction. */
export function waveActionAngle(nx: number, nz: number): number {
  return nx > 0 ? 0 : nx < 0 ? Math.PI : nz > 0 ? Math.PI / 2 : (3 * Math.PI) / 2;
}

function readWords(
  memory: WebAssembly.Memory,
  port: Port | undefined,
  field: FieldDescriptor,
  tick: number,
  cell: Cell,
  length: number,
): Float64Array {
  const region = port?.region;
  const source = region?.memory ?? memory;
  if (!(source instanceof WebAssembly.Memory))
    throw invalidWaveAction('Publish the boundary row in world memory or an identified borrowed WebAssembly memory.');
  const buffer = source.buffer;
  if (
    !port ||
    !region ||
    port.field !== field.name ||
    port.tick !== tick ||
    !cell.every((coordinate, axis) => coordinate === port.cell?.[axis]) ||
    region.type !== 'f64' ||
    region.layout !== WAVE_ACTION_LAYOUT ||
    region.byteLength !== length * Float64Array.BYTES_PER_ELEMENT ||
    !Number.isSafeInteger(region.byteOffset) ||
    region.byteOffset < 0 ||
    region.byteOffset % Float64Array.BYTES_PER_ELEMENT !== 0 ||
    region.byteOffset + region.byteLength > buffer.byteLength
  )
    throw invalidWaveAction(
      `Publish ${field.name} as a whole f64 boundary row in the same origin cell. Step both solvers at 60 Hz in staggered offshore-first order.`,
    );
  return new Float64Array(buffer, region.byteOffset, length);
}

/** @internal Read layout 1. Coordinates and lengths are m, density kg/m³, angles rad, and action J·s. */
export function readWaveActionOffer(
  memory: WebAssembly.Memory,
  port: Port | undefined,
  field: FieldDescriptor,
  tick: number,
  cell: Cell,
): WaveActionOffer {
  const row = readWords(memory, port, field, tick, cell, WAVE_ACTION_OFFER_WORDS);
  const sequence = row[0]!;
  const offeredAction = row[1]!;
  const x = row[2]!;
  const z = row[3]!;
  const nx = row[4]!;
  const nz = row[5]!;
  const length = row[6]!;
  const depth = row[7]!;
  const density = row[8]!;
  const frequency = row[9]!;
  const incidentAngle = row[10]!;
  const reflectedAngle = row[11]!;
  if (
    !row.every(Number.isFinite) ||
    !Number.isSafeInteger(sequence) ||
    sequence < 0 ||
    offeredAction < 0 ||
    (sequence === 0) !== (offeredAction === 0) ||
    !Number.isInteger(nx) ||
    !Number.isInteger(nz) ||
    Math.abs(nx) + Math.abs(nz) !== 1 ||
    !(length > 0 && depth > 0 && density > 0 && frequency > 0) ||
    incidentAngle !== waveActionAngle(nx, nz) ||
    reflectedAngle !== waveActionAngle(-nx, -nz)
  )
    throw invalidWaveAction(
      'Publish finite offshore action and exact opposed normal directions for one wet exterior face.',
    );
  return { sequence, offeredAction, x, z, nx, nz, length, depth, density, frequency, incidentAngle, reflectedAngle };
}

/** @internal Read layout 1 cumulative action in J·s. The first receipt contains five zero words. */
export function readWaveActionReceipt(
  memory: WebAssembly.Memory,
  port: Port | undefined,
  field: FieldDescriptor,
  tick: number,
  cell: Cell,
): WaveActionReceipt {
  const row = readWords(memory, port, field, tick, cell, WAVE_ACTION_RECEIPT_WORDS);
  const sequence = row[0]!;
  const acknowledgedOffer = row[1]!;
  const acceptedIncidentAction = row[2]!;
  const reflectedAction = row[3]!;
  const dissipatedAction = row[4]!;
  if (
    !row.every((amount) => Number.isFinite(amount) && amount >= 0) ||
    !Number.isSafeInteger(sequence) ||
    !Number.isSafeInteger(acknowledgedOffer) ||
    (sequence === 0) !== (acknowledgedOffer === 0) ||
    (acknowledgedOffer === 0) !== (acceptedIncidentAction === 0) ||
    reflectedAction + dissipatedAction > acceptedIncidentAction
  )
    throw invalidWaveAction(
      'Publish a zero initial receipt and cumulative local reflection and dissipation within accepted incident action.',
    );
  return { sequence, acknowledgedOffer, acceptedIncidentAction, reflectedAction, dissipatedAction };
}
