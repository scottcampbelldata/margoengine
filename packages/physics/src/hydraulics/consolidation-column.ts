// One-dimensional pressure diffusion in a saturated compressible column under constant total load.
// The effective stress rise is the pore-pressure loss. Biot (1941), sec. IV, reduces this to the
// Terzaghi equation for a uniaxial column. https://doi.org/10.1063/1.1712886
import { GRAVITY, WATER, nonNegative, positive } from './fluid.js';
import { hydraulicsError } from './errors.js';

export interface ConsolidationColumnInput {
  readonly thickness: number;
  /** Coefficient of consolidation, m²/s. */
  readonly diffusivity: number;
  /** Volume compressibility of the drained skeleton, Pa⁻¹. */
  readonly compressibility: number;
  /** Prescribed fall in hydraulic head at each face, m of water. Defaults to zero. */
  readonly topDrawdown?: number;
  readonly bottomDrawdown?: number;
  readonly density?: number;
  /** Whole spatial intervals. Default 48. */
  readonly cells?: number;
  /** Seconds from the step in head, strictly increasing and starting at 0. */
  readonly times: readonly number[];
  readonly signal?: AbortSignal;
}

export interface ConsolidationColumnFrame {
  readonly time: number;
  /** Vertices from top to bottom, with head loss in metres at each depth. */
  readonly drawdown: readonly number[];
  /** Downward movement in metres at each depth relative to the fixed bottom. */
  readonly displacement: readonly number[];
  /** Total settlement in m at the top. */
  readonly settlement: number;
}

/**
 * A fully saturated layer with prescribed hydraulic heads and constant total load.
 * Backward Euler integrates the linear one-dimensional diffusion; the integral of
 * effective-stress increase supplies its settlement. Long steps preserve stability but
 * resolve short-time evolution poorly. This excludes lateral flow and irreversible yielding.
 */
export function consolidationColumn(input: ConsolidationColumnInput): readonly ConsolidationColumnFrame[] {
  const thickness = positive('layer thickness', input.thickness),
    diffusivity = positive('coefficient of consolidation', input.diffusivity),
    compressibility = positive('column compressibility', input.compressibility),
    density = positive('liquid density', input.density ?? WATER.density),
    top = nonNegative('top drawdown', input.topDrawdown ?? 0),
    bottom = nonNegative('bottom drawdown', input.bottomDrawdown ?? 0);
  const cells = input.cells ?? 48;
  const times = input.times;
  if (
    !Number.isSafeInteger(cells) ||
    cells < 2 ||
    cells > 4096 ||
    times.length < 2 ||
    times[0] !== 0 ||
    times.length * (cells + 1) > 4_000_000 ||
    times.some((time, i) => !Number.isFinite(time) || (i > 0 && time <= times[i - 1]!))
  )
    throw hydraulicsError('Use 2 to 4096 cells and a strictly increasing finite schedule starting at zero.');
  const dz = thickness / cells;
  const multiplier = (density * GRAVITY * compressibility * dz) / 2;
  if (!Number.isFinite(multiplier) || (multiplier * Math.max(top, bottom) * 2) / dz > 0.1)
    throw hydraulicsError('Prescribed load exceeds a small-strain column.');
  const profile = new Float64Array(cells + 1);
  const forward = new Float64Array(cells);
  const rhs = new Float64Array(cells);
  const result: ConsolidationColumnFrame[] = [];
  for (const [index, time] of times.entries()) {
    input.signal?.throwIfAborted();
    if (index > 0) {
      const step = time - times[index - 1]!,
        stiffness = (diffusivity * step) / (dz * dz);
      if (!Number.isFinite(stiffness)) throw hydraulicsError('The pressure step exceeds numeric range.');
      forward[0] = 0;
      rhs[0] = top;
      for (let j = 1; j < cells; j++) {
        const diagonal = 1 + stiffness * (2 - forward[j - 1]!);
        forward[j] = stiffness / diagonal;
        rhs[j] = profile[j]! / diagonal + forward[j]! * rhs[j - 1]!;
      }
      profile[cells] = bottom;
      for (let j = cells - 1; j >= 1; j--) profile[j] = rhs[j]! + forward[j]! * profile[j + 1]!;
      profile[0] = top;
    }
    const displacement = new Array<number>(cells + 1).fill(0);
    for (let j = cells - 1; j >= 0; j--)
      displacement[j] = displacement[j + 1]! + multiplier * (profile[j]! + profile[j + 1]!);
    result.push({ time, drawdown: Array.from(profile), displacement, settlement: displacement[0]! });
  }
  return result;
}
