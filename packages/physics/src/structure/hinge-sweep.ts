// Conservative broad phase for a fixed-axis rigid swing, using the extrema of the model's own
// vertices. See Redon et al., Computer Graphics Forum 21(3), 2002, for continuous bounds culling.
// https://doi.org/10.1111/1467-8659.t01-1-00587
import { atan2, cos, sin } from '@margoengine/math/pinned';
import { margoError } from '../../../shared/errors.js';

export interface FixedAxisBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

const fail = (reason: string) => margoError('unsupported', 'Invalid fixed-axis sweep: ' + reason);

/**
 * Bounds every pose of the actual model vertices during a cardinal hinge swing.
 * The input positions are interleaved XYZ triples in the hinge's world-aligned frame.
 * It covers every angle in the closed interval, regardless of the speed between samples.
 */
export function fixedAxisSweepBounds({
  positions,
  pivot,
  axis,
  from,
  to,
}: {
  readonly positions: ArrayLike<number>;
  readonly pivot: readonly [number, number, number];
  readonly axis: 0 | 1 | 2;
  readonly from: number;
  readonly to: number;
}): FixedAxisBounds {
  if (
    positions.length < 3 ||
    positions.length % 3 ||
    ![0, 1, 2].includes(axis) ||
    pivot.length !== 3 ||
    !pivot.every(Number.isFinite) ||
    !Number.isFinite(from + to) ||
    Math.abs(from) > 2 * Math.PI ||
    Math.abs(to) > 2 * Math.PI ||
    to < from ||
    to - from > 2 * Math.PI
  )
    throw fail('use complete XYZ triples, a finite pivot and an ordered interval of at most one turn');
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const j = (axis + 1) % 3,
    k = (axis + 2) % 3;
  const c0 = cos(from),
    s0 = sin(from),
    c1 = cos(to),
    s1 = sin(to);
  const check = (dimension: number, value: number) => {
    min[dimension] = Math.min(min[dimension]!, value);
    max[dimension] = Math.max(max[dimension]!, value);
  };
  const projection = (d: number, c: number, s: number) => {
    check(d, pivot[d]! + c * c0 + s * s0);
    check(d, pivot[d]! + c * c1 + s * s1);
    const phase = atan2(s, c);
    // Extrema are pi apart. Include the endpoints separately for short intervals.
    const start = Math.ceil((from - phase) / Math.PI);
    const stop = Math.floor((to - phase) / Math.PI);
    for (let n = start; n <= stop; n++) {
      const angle = phase + n * Math.PI;
      check(d, pivot[d]! + c * cos(angle) + s * sin(angle));
    }
  };
  for (let i = 0; i < positions.length; i += 3) {
    const along = positions[i + axis]!,
      a = positions[i + j]!,
      b = positions[i + k]!;
    if (![along, a, b].every(Number.isFinite)) throw fail('every source vertex must be finite');
    check(axis, pivot[axis] + along);
    projection(j, a, -b);
    projection(k, b, a);
  }
  return { min, max };
}

/**
 * Signed greatest separation along a world axis, in m. Zero is a supporting plane.
 * A negative result is inconclusive and must not be used to certify clearance.
 */
export function axisSeparation(a: FixedAxisBounds, b: FixedAxisBounds): number {
  for (const bounds of [a, b]) {
    if (
      bounds.min.length !== 3 ||
      bounds.max.length !== 3 ||
      bounds.min.some((v, i) => !Number.isFinite(v) || !Number.isFinite(bounds.max[i]!) || v > bounds.max[i]!)
    )
      throw fail('both bounds must be finite ordered world intervals');
  }
  return Math.max(...a.min.map((v, i) => Math.max(v - b.max[i]!, b.min[i]! - a.max[i]!)));
}
