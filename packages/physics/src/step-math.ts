// The exact arithmetic the step path needs in place of `Math` (see tests/step-path.test.js): comparison and exact
// operations only, so no engine can part ways with another on them. No imports: tests/math-exact.test.js loads this file alone.

/** The smaller of two numbers (NaN if either is NaN), by comparison alone: the step path uses no `Math`. */
export function min(a: number, b: number): number {
  return a !== a || b !== b ? Number.NaN : a < b ? a : b;
}

/** The larger of two numbers (NaN if either is NaN), by comparison alone. */
export function max(a: number, b: number): number {
  return a !== a || b !== b ? Number.NaN : a > b ? a : b;
}

/**
 * The nearest whole number, halves rounding up, as `Math.round` gives, from exact arithmetic only: the fraction of a
 * double is exact, so a half is found exactly. Beyond 2^52 every double is whole already. Zero is returned as +0.
 */
export function round(value: number): number {
  if (!(value > -4503599627370496 && value < 4503599627370496)) return value;
  const rest = value % 1,
    floor = value - rest - (rest < 0 ? 1 : 0);
  return (value - floor >= 0.5 ? floor + 1 : floor) + 0;
}

/** 2 to a whole power from 0 to 1023, by doubling: exact, where `2 ** n` is only approximated by the language. */
export function pow2(n: number): number {
  let v = 1;
  for (let i = 0; i < n; i++) v *= 2;
  return v;
}

/** Whether a finite positive number is a power of two (1, 2, 4, 0.5, 0.25 ...): halved or doubled to 1 exactly. */
export function isPowerOfTwo(value: number): boolean {
  if (!(value > 0 && value < Number.POSITIVE_INFINITY)) return false;
  let v = value;
  while (v > 1) v /= 2;
  while (v < 1) v *= 2;
  return v === 1;
}
