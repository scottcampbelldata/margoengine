// SHA-256 (FIPS 180-4), shared by the .xz check (xz.ts) and the RFC 9842 dictionary hash (brotli.ts). Not exported by
// the package: one copy, bundled into whichever entry imports it.

/** The first 32 bits of the fraction of `root(prime)`: how FIPS 180-4 sections 4.2.2 and 5.3.3 define SHA-256's constants. */
function shaConstants(count: number, root: (n: number) => number): Int32Array {
  const out = new Int32Array(count);
  for (let n = 2, found = 0; found < count; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
    if (!prime) continue;
    const value = root(n);
    out[found++] = Math.floor((value - Math.floor(value)) * 2 ** 32) | 0;
  }
  return out;
}
const rotate = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

/** SHA-256 of `data[from, to)`, as 32 bytes. */
export function sha256(data: Uint8Array, from = 0, to = data.length): Uint8Array {
  const k = shaConstants(64, Math.cbrt),
    hash = shaConstants(8, Math.sqrt),
    size = to - from,
    whole = size - (size % 64),
    tail = new Uint8Array(size - whole < 56 ? 64 : 128),
    w = new Int32Array(64),
    block = (bytes: Uint8Array, start: number) => {
      for (let i = 0; i < 16; i++) {
        const p = start + i * 4;
        w[i] = (bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3];
      }
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15],
          y = w[i - 2];
        w[i] =
          (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) +
          w[i - 16] +
          w[i - 7] +
          (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
      }
      let [a, b, c, d, e, f, g, h] = hash;
      for (let i = 0; i < 64; i++) {
        const one = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i]) | 0,
          two = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g;
        g = f;
        f = e;
        e = (d + one) | 0;
        d = c;
        c = b;
        b = a;
        a = (one + two) | 0;
      }
      [a, b, c, d, e, f, g, h].forEach((value, i) => (hash[i] += value));
    };
  for (let i = 0; i < whole; i += 64) block(data, from + i);
  tail.set(data.subarray(from + whole, to));
  tail[size - whole] = 0x80;
  const bits = size * 8;
  for (let i = 0; i < 8; i++) tail[tail.length - 1 - i] = Math.floor(bits / 2 ** (8 * i)) & 0xff;
  for (let i = 0; i < tail.length; i += 64) block(tail, i);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = (hash[i >> 2] >>> (24 - 8 * (i & 3))) & 0xff;
  return out;
}
