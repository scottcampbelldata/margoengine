// A keyed curve over time, shared by the joint and vehicle directors (joint-cues.ts, vehicle-cues.ts). Internal: no entry
// exports it.

/**
 * The value and slope at time `t` of the curve through (`times`, `values`): straight between keys when `linear`, otherwise
 * a cubic Hermite with Catmull-Rom slopes over the neighbouring keys, zero at the ends. Before the first key it holds the
 * first value and after the last the last, both at rest.
 */
export function sampleKeys(
  times: readonly number[],
  values: readonly number[],
  t: number,
  linear: boolean,
): [number, number] {
  const n = times.length - 1;
  if (t >= times[n]!) return [values[n]!, 0];
  if (t <= times[0]!) return [values[0]!, 0];
  let lo = 0,
    hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= t) lo = mid;
    else hi = mid;
  }
  const t0 = times[lo]!,
    t1 = times[hi]!,
    v0 = values[lo]!,
    v1 = values[hi]!,
    h = t1 - t0,
    s = (t - t0) / h;
  if (linear) return [v0 + (v1 - v0) * s, (v1 - v0) / h];
  const slope = (i: number): number =>
      i <= 0 || i >= n ? 0 : (values[i + 1]! - values[i - 1]!) / (times[i + 1]! - times[i - 1]!),
    m0 = slope(lo) * h,
    m1 = slope(hi) * h,
    s2 = s * s,
    s3 = s2 * s;
  return [
    (2 * s3 - 3 * s2 + 1) * v0 + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * v1 + (s3 - s2) * m1,
    ((6 * s2 - 6 * s) * v0 + (3 * s2 - 4 * s + 1) * m0 + (-6 * s2 + 6 * s) * v1 + (3 * s2 - 2 * s) * m1) / h,
  ];
}
