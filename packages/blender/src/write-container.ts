import { maxBytes, padded, v1MaxBytes } from './container.js';

/**
 * Writes a .margo container: the manifest, then `sections` in order, with header `flags` (FORMAT.md). Up to 256 MiB it
 * is version 1, so older readers still open it; above that it is version 2 with 64-bit offsets.
 */
export function writeMargo(
  manifest: unknown,
  sections: readonly { type: number; flags: number; bytes: Uint8Array }[],
  flags: number,
): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify(manifest)),
    all = [{ type: 1, flags: 0, bytes: json }, ...sections],
    size = (entry: number) => 64 + all.length * entry + all.reduce((n, s) => n + padded(s.bytes.byteLength), 0),
    version = size(16) > v1MaxBytes ? 2 : 1,
    entry = version === 2 ? 24 : 16,
    length = size(entry);
  if (length > maxBytes || json.byteLength > 1024 * 1024)
    throw new RangeError('.margo exceeds 8 GiB or its 1 MiB manifest after compression; split the scene');
  const out = new Uint8Array(length),
    view = new DataView(out.buffer);
  [0x4f47524d, version, length % 4294967296, all.length, 64, flags, 80, Math.floor(length / 4294967296)].forEach(
    (v, i) => view.setUint32(i * 4, v, true),
  );
  let at = 64 + all.length * entry;
  all.forEach((s, i) => {
    const row = 64 + i * entry;
    view.setUint32(row, s.type, true);
    if (version === 2) {
      view.setUint32(row + 4, s.flags, true);
      view.setUint32(row + 8, at % 4294967296, true);
      view.setUint32(row + 12, Math.floor(at / 4294967296), true);
      view.setUint32(row + 16, s.bytes.byteLength % 4294967296, true);
      view.setUint32(row + 20, Math.floor(s.bytes.byteLength / 4294967296), true);
    } else {
      view.setUint32(row + 4, at, true);
      view.setUint32(row + 8, s.bytes.byteLength, true);
      view.setUint32(row + 12, s.flags, true);
    }
    out.set(s.bytes, at);
    at += padded(s.bytes.byteLength);
  });
  return out;
}
