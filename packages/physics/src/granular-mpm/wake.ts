import type { Vec3 } from '@margoengine/math';
import type { Bed } from '@margoengine/math/fields';
import { hypot } from '@margoengine/math/pinned';
import { SWIM_WAKE_FIELD, SWIM_WAKE_LAYOUT, SWIM_WAKE_WORDS } from '../life/wake.js';
import { regionWords } from '../world/memory.js';
import type { Cell, Region, SolverHost, StepContext } from '../world/solver.js';
import { granularMpmError } from './errors.js';

export type WakeKernel = (points: number, kicks: number, count: number, jet: number) => number;

type Delivered = { tick: number; x: number; z: number };
const ROW_BYTES = SWIM_WAKE_WORDS * Float64Array.BYTES_PER_ELEMENT;

/** Transfers the tangential part of a live swimmer's bed-directed impulse to the material points. */
export class GranularWake {
  readonly kicks: Region;
  readonly ledger: Region;
  private readonly jet: Region;

  constructor(
    private readonly host: SolverHost,
    private readonly bed: Bed,
    private readonly depth: number,
    private readonly fraction: number,
    private readonly cellSize: number,
    count: number,
    private readonly kernel: WakeKernel,
  ) {
    this.kicks = host.allocate('granular-wake-kicks', count * 3 * 8, 'f64', 1);
    this.ledger = host.allocate('granular-wake-clock-and-impulse', 3 * 8, 'f64', 1);
    this.jet = host.allocate('granular-wake-footprint', 8 * 8, 'f64', 1);
    this.words(this.ledger)[0] = -1;
  }

  prepare(context: StepContext, points: Region, count: number): Delivered | undefined {
    this.words(this.kicks).fill(0);
    const wake = context.inputs.get(SWIM_WAKE_FIELD.name);
    if (!wake) return;
    if (!Number.isSafeInteger(wake.tick)) throw granularMpmError('Supply a swim wake from a valid world tick.');
    const [lastTick, heldX, heldZ] = this.words(this.ledger);
    if (wake.tick <= lastTick!) return;
    const { region } = wake;
    const memory = region.memory ?? this.host.memory;
    const { byteOffset, byteLength } = region;
    if (
      region.layout !== SWIM_WAKE_LAYOUT ||
      region.type !== 'f64' ||
      !Number.isSafeInteger(byteOffset) ||
      !Number.isSafeInteger(byteLength) ||
      byteOffset < 0 ||
      byteLength < 0 ||
      byteOffset % 8 ||
      byteLength % ROW_BYTES ||
      byteOffset + byteLength > memory.buffer.byteLength
    )
      throw granularMpmError('Connect an aligned, in-bounds layout-1 swim wake impulse port.');
    const intoSolver = this.offset(wake.cell, context.cell);
    const intoBed = this.offset(context.cell, this.bed.cell);
    const sample = { elevation: 0, normal: [0, 1, 0] as [number, number, number] };
    const delivered = { tick: wake.tick, x: 0, z: 0 };
    for (let offset = 0; offset < byteLength; offset += ROW_BYTES) {
      const row = new Float64Array(memory.buffer, byteOffset + offset, SWIM_WAKE_WORDS);
      if (!row.every(Number.isFinite))
        throw granularMpmError('Publish finite positions, impulses, radii and wet fractions in the swim wake.');
      // Read all components before invoking the bed sampler, which may grow either memory.
      const [px, py, pz, jx, jy, jz, spread, wet] = row;
      const down = -jy!;
      if (!(down > 0 && spread! > 0 && wet! > 0)) continue;
      const x = px! + intoSolver[0];
      const y = py! + intoSolver[1];
      const z = pz! + intoSolver[2];
      const surface = this.elevation(x, z, intoBed, sample);
      const height = y - surface;
      if (!(height > 0)) continue;
      const dx = (height * jx!) / down;
      const dz = (height * jz!) / down;
      const cx = x + dx;
      const cz = z + dz;
      const radius = spread! + 0.1 * hypot(dx, height, dz);
      if (!Number.isFinite(radius)) throw granularMpmError('Keep the projected swimmer wake radius finite.');
      const elevation = this.elevation(cx, cz, intoBed, sample);
      if (!(y > elevation)) continue;
      const ix = this.fraction * jx!;
      const iz = this.fraction * jz!;
      this.words(this.jet).set([cx, cz, elevation, radius, this.depth, ix, iz, this.fraction * down]);
      const captured = this.kernel(points.byteOffset, this.kicks.byteOffset, count, this.jet.byteOffset);
      if (!(captured >= 0 && captured <= 1))
        throw granularMpmError('Use a wake footprint and material volume that produce a finite captured fraction.');
      delivered.x += ix * captured;
      delivered.z += iz * captured;
    }
    delivered.x += heldX!;
    delivered.z += heldZ!;
    if (!Number.isFinite(delivered.x) || !Number.isFinite(delivered.z))
      throw granularMpmError('Reduce the impulse so the accepted granular wake ledger remains finite.');
    return delivered;
  }

  commit(delivered: Delivered): void {
    this.words(this.ledger).set([delivered.tick, delivered.x, delivered.z]);
  }

  get impulse(): Vec3 {
    const state = this.words(this.ledger);
    return [state[1]!, 0, state[2]!];
  }

  private elevation(x: number, z: number, offset: Vec3, reuse: Parameters<Bed['sample']>[2]): number {
    const bedX = offset[0] + x;
    const bedZ = offset[2] + z;
    if (!Number.isFinite(bedX) || !Number.isFinite(bedZ))
      throw granularMpmError('Use finite wake coordinates near the receiving bed.');
    const result = this.bed.sample(bedX, bedZ, reuse)?.elevation - offset[1];
    if (!Number.isFinite(result)) throw granularMpmError('Return a finite elevation from the receiving bed.');
    return result;
  }

  private offset(from: Cell, to: Cell): Vec3 {
    const offset: Vec3 = [
      (from[0] - to[0]) * this.cellSize,
      (from[1] - to[1]) * this.cellSize,
      (from[2] - to[2]) * this.cellSize,
    ];
    if (!offset.every(Number.isFinite)) throw granularMpmError('Use compatible wake, solver and bed cell origins.');
    return offset;
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }
}
