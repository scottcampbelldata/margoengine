// Internal helpers for maps baked on the CPU (skin-detail, iris): not an entry of its own.
/** Linear to sRGB-encoded, 0 to 1. */
export const toSrgb = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
// Internal: mip levels of n x n vec3 or scalar data by 2 x 2 box filtering; `finish` writes RGBA8 bytes per level.
export function boxChain(
  n: number,
  channels: number,
  data: Float32Array,
  finish: (v: Float32Array, i: number) => number[],
) {
  const chain = boxChainRows(n, channels, data, finish);
  let step = chain.next();
  while (!step.done) step = chain.next();
  return step.value;
}

/** {@link boxChain} a row at a time, for a bake that hands the page its thread between slices (irisTextureAsync). */
export function* boxChainRows(
  n: number,
  channels: number,
  data: Float32Array,
  finish: (v: Float32Array, i: number) => number[],
): Generator<void, { data: Uint8Array; width: number; height: number }[], void> {
  const levels: { data: Uint8Array; width: number; height: number }[] = [];
  let size = n,
    cur = data;
  for (;;) {
    const bytes = new Uint8Array(size * size * 4),
      v = new Float32Array(channels);
    for (let i = 0; i < size * size; i++) {
      for (let c = 0; c < channels; c++) v[c] = cur[i * channels + c];
      const out = finish(v, i);
      for (let c = 0; c < 4; c++) bytes[i * 4 + c] = byte(out[c]);
      if ((i + 1) % size === 0) yield;
    }
    levels.push({ data: bytes, width: size, height: size });
    if (size === 1) break;
    const half = size >> 1,
      next = new Float32Array(half * half * channels);
    for (let y = 0; y < half; y++)
      for (let x = 0; x < half; x++)
        for (let c = 0; c < channels; c++) {
          const at = (xx: number, yy: number) => cur[(yy * size + xx) * channels + c];
          next[(y * half + x) * channels + c] =
            0.25 * (at(2 * x, 2 * y) + at(2 * x + 1, 2 * y) + at(2 * x, 2 * y + 1) + at(2 * x + 1, 2 * y + 1));
        }
    cur = next;
    size = half;
  }
  return levels;
}
