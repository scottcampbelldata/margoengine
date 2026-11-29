import { MargoError } from '@margoengine/math/errors';
import { regionWords } from '../world/memory.js';
import type { FieldDescriptor, Port } from '../world/solver.js';

export const BREAKER_AIR: FieldDescriptor = {
  name: 'seaBreakerAir',
  kind: 'particleSet',
  quantity: 'air volume',
  unit: 'm^3',
  centring: 'particle',
};
export const SURFACED_AIR: FieldDescriptor = {
  name: 'seaSurfacedAir',
  kind: 'particleSet',
  quantity: 'air volume',
  unit: 'm^3',
  centring: 'particle',
};

// Count, rate level, step at which the events were written (-1 before the first step).
export const AIR_HEADER = 3;
export const AIR_LAYOUT = 1;
// x, z, crest direction x/z, crest length, plume depth, air volume for this breaker.
export const BREAKER_WORDS = 7;
// x, z, surfaced air volume.
export const SURFACED_WORDS = 3;

export function airError(message: string): MargoError {
  return new MargoError('state', message + ' See https://margoengine.com/errors#sea-foam');
}

export function airRows(port: Port, memory: WebAssembly.Memory, level: number, stride: number): Float64Array {
  const { region } = port;
  const capacity = (region.byteLength / 8 - AIR_HEADER) / stride;
  if (region.type !== 'f64' || region.layout !== AIR_LAYOUT || !Number.isInteger(capacity) || capacity < 0)
    throw airError('Connect the layout-1 f64 sea air exchange region.');
  const rows = regionWords(region.memory ?? memory, region) as Float64Array;
  const [count, rate, tick] = rows;
  if (!Number.isInteger(count) || count! < 0 || count! > capacity || !Number.isSafeInteger(tick) || tick! < -1)
    throw airError('Connect a sea air producer that publishes a valid event count and tick.');
  if (rate !== level) throw airError('Set both FoamSolver and BubbleSolver to the same rate level.');
  return rows.subarray(0, AIR_HEADER + count! * stride);
}
