// The pose bake format: per film frame, per body, a fixed run of f64 words (position, quaternion, then any extra words
// the producer names), keyed by a hash of everything that made it. A small module of its own so a general world bake can
// take it as it is. Layout of the bytes (little-endian):
//   0  'MPB1' magic (4 bytes)        4  version, u32 (POSE_BAKE_VERSION)   8  header bytes h, u32
//   12 header: UTF-8 JSON {key, rate: {num, den}, first, frames, bodies, words, names}, padded with spaces to 8 bytes
//   12 + h (a multiple of 8 from 0): frames x bodies x words f64, frame-major
import type { Vec3 } from './offsets.js';

/** The format's version: a bake of another version is refused, never read as this one. */
export const POSE_BAKE_VERSION = 1;
/** The f64 words every body starts with: position x, y, z and rotation quaternion x, y, z, w. */
export const POSE_WORDS = 7;
const MAGIC = 0x3142504d; // 'MPB1' read as a little-endian u32

/** A film frame rate as a ratio, frames a second (24 / 1, 30000 / 1001 ...). */
export interface BakeRate {
  readonly num: number;
  readonly den: number;
}

/** A pose bake: `frames` frames from film frame `first` at `rate`, each `bodies` x `words` f64. */
export interface PoseBakeData {
  readonly version: number;
  /** 16 hex digits: the hash of the inputs that made the bake (see {@link bakeKey}). */
  readonly key: string;
  readonly rate: BakeRate;
  readonly first: number;
  readonly frames: number;
  readonly bodies: number;
  /** f64 words a body a frame, at least {@link POSE_WORDS}. */
  readonly words: number;
  /** Names of the words past the pose, in order (`words - 7` of them). */
  readonly names: readonly string[];
  readonly data: Float64Array;
}

const bakeError = (message: string): RangeError => new RangeError(message);

function checkRate(rate: BakeRate): void {
  if (!(Number.isSafeInteger(rate?.num) && rate.num > 0 && Number.isSafeInteger(rate.den) && rate.den > 0))
    throw bakeError('A bake rate is whole frames {num, den} above 0, such as {num: 24, den: 1}.');
}

/**
 * The 64-bit FNV-1a hash of `parts` (numbers as their f64 bytes, strings as UTF-8, arrays item by item), as 16 hex digits:
 * a bake's key, the same inputs giving the same key on every machine.
 */
export function bakeKey(parts: readonly (number | string | ArrayLike<number>)[]): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n,
    mask = 0xffffffffffffffffn,
    f = new Float64Array(1),
    bytes = new Uint8Array(f.buffer),
    text = new TextEncoder();
  const eat = (b: ArrayLike<number>) => {
    for (let i = 0; i < b.length; i++) h = ((h ^ BigInt(b[i]!)) * prime) & mask;
  };
  const number = (x: number) => {
    // One NaN and one zero, so -0 and a signalling NaN key as 0 and NaN do.
    f[0] = x === 0 ? 0 : Number.isNaN(x) ? NaN : x;
    eat(bytes);
  };
  for (const p of parts) {
    if (typeof p === 'number') number(p);
    else if (typeof p === 'string') eat(text.encode(p));
    else for (let i = 0; i < p.length; i++) number(p[i]!);
    eat([0xff]); // a separator, so [1, 2] + [3] keys apart from [1] + [2, 3]
  }
  return h.toString(16).padStart(16, '0');
}

/**
 * A bake input's settings as one text for {@link bakeKey}: numbers exactly (shortest round-trip form, -0 as 0), strings,
 * booleans and null, arrays and typed arrays item by item, and plain objects by sorted key, a key left `undefined` read as
 * left out (the default). It fails closed: anything it cannot read whole (a function, a class instance such as a field
 * or a solver, a NaN, a bigint, a symbol, a cycle) is refused with a RangeError naming where it sits, never dropped or
 * read as null the way `JSON.stringify` would, so a setting a key cannot see never keeps a stale bake.
 */
export function bakeKeyText(value: unknown, name = 'the input'): string {
  const seen = new Set<object>();
  const text = (v: unknown, at: string): string => {
    if (v === undefined) return 'u';
    if (v === null) return 'n';
    if (typeof v === 'number') {
      if (Number.isNaN(v)) throw bakeError(`A bake key cannot read ${at}: it is NaN. Pass a number.`);
      return `d${v === 0 ? 0 : v}`;
    }
    if (typeof v === 'boolean') return v ? 't' : 'f';
    if (typeof v === 'string') return `s${JSON.stringify(v)}`;
    if (typeof v !== 'object')
      throw bakeError(
        `A bake key cannot read ${at}: it is a ${typeof v}. Pass numbers, strings, booleans, arrays and plain objects.`,
      );
    if (seen.has(v)) throw bakeError(`A bake key cannot read ${at}: it holds itself.`);
    seen.add(v);
    let out: string;
    if (Array.isArray(v)) out = `[${v.map((x, i) => text(x, `${at}[${i}]`)).join(',')}]`;
    else if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
      const items = v as unknown as ArrayLike<unknown>,
        parts: string[] = [];
      for (let i = 0; i < items.length; i++) parts.push(text(items[i], `${at}[${i}]`));
      out = `[${parts.join(',')}]`;
    } else {
      const proto: unknown = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null)
        throw bakeError(
          `A bake key cannot read ${at}: it is a ${(proto as { constructor?: { name?: string } })?.constructor?.name ?? 'class'} object, whose state a key cannot see. Pass plain settings.`,
        );
      const o = v as Record<string, unknown>,
        keys = Object.keys(o)
          .filter((k) => o[k] !== undefined)
          .sort();
      out = `{${keys.map((k) => `${JSON.stringify(k)}:${text(o[k], `${at}.${k}`)}`).join(',')}}`;
    }
    seen.delete(v);
    return out;
  };
  return text(value, name);
}

/** A bake checked: the numbers whole and in range, the data of the size the header gives. */
export function poseBake(bake: Omit<PoseBakeData, 'version'> & { version?: number }): PoseBakeData {
  const version = bake.version ?? POSE_BAKE_VERSION;
  if (version !== POSE_BAKE_VERSION)
    throw bakeError(
      `This bake is format version ${version}; this build reads version ${POSE_BAKE_VERSION}. Bake again.`,
    );
  checkRate(bake.rate);
  if (!/^[0-9a-f]{16}$/.test(bake.key)) throw bakeError('A bake key is 16 hex digits (bakeKey of its inputs).');
  for (const [name, value, min] of [
    ['first', bake.first, -(2 ** 52)],
    ['frames', bake.frames, 1],
    ['bodies', bake.bodies, 1],
    ['words', bake.words, POSE_WORDS],
  ] as const)
    if (!(Number.isSafeInteger(value) && value >= min))
      throw bakeError(`A bake's ${name} is a whole number of ${min} or more.`);
  if (bake.names.length !== bake.words - POSE_WORDS)
    throw bakeError(`A bake of ${bake.words} words a body names ${bake.words - POSE_WORDS} extra words.`);
  if (!(bake.data instanceof Float64Array) || bake.data.length !== bake.frames * bake.bodies * bake.words)
    throw bakeError('A bake holds frames x bodies x words f64.');
  return { ...bake, version, names: [...bake.names] };
}

/** The bytes of a bake (the layout at the top of this file), for a file or a cache. */
export function encodePoseBake(bake: PoseBakeData): Uint8Array {
  const b = poseBake(bake);
  let header = JSON.stringify({
    key: b.key,
    rate: b.rate,
    first: b.first,
    frames: b.frames,
    bodies: b.bodies,
    words: b.words,
    names: b.names,
  });
  while ((12 + new TextEncoder().encode(header).length) % 8) header += ' ';
  const head = new TextEncoder().encode(header),
    out = new Uint8Array(12 + head.length + b.data.byteLength),
    view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, b.version, true);
  view.setUint32(8, head.length, true);
  out.set(head, 12);
  const at = 12 + head.length;
  for (let i = 0; i < b.data.length; i++) view.setFloat64(at + i * 8, b.data[i]!, true);
  return out;
}

/** A bake read back from {@link encodePoseBake}'s bytes, bit for bit. */
export function decodePoseBake(bytes: Uint8Array): PoseBakeData {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) throw bakeError('A pose bake is at least 12 bytes.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== MAGIC) throw bakeError('These bytes are not a pose bake (no MPB1 magic).');
  const version = view.getUint32(4, true),
    length = view.getUint32(8, true);
  if (12 + length > bytes.length) throw bakeError('The pose bake header runs past its bytes.');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + length))) as Omit<
    PoseBakeData,
    'version' | 'data'
  >;
  const at = 12 + length,
    count = (bytes.length - at) / 8;
  if (!Number.isInteger(count)) throw bakeError('A pose bake holds whole f64 words.');
  const data = new Float64Array(count);
  for (let i = 0; i < count; i++) data[i] = view.getFloat64(at + i * 8, true);
  return poseBake({ ...header, version, data });
}

/** One body's pose and extra words at a time. */
export interface BakedPose {
  position: Vec3;
  rotation: [number, number, number, number];
  extra: number[];
}

/**
 * The pose of body `body` at film time `t` (seconds): the stored frame's words, bit for bit, when `t` is a frame's time
 * (to 1e-9 of a frame), else between the two frames around it (positions and extras linearly, the rotation by
 * normalised linear interpolation on the shorter arc). Outside the bake it holds the first or last frame.
 */
export function bakedPose(bake: PoseBakeData, body: number, t: number, out?: BakedPose): BakedPose {
  if (!(Number.isInteger(body) && body >= 0 && body < bake.bodies))
    throw bakeError(`A bake body is 0 to ${bake.bodies - 1}.`);
  if (!Number.isFinite(t)) throw bakeError('A bake is read at a finite film time in seconds.');
  const frame = (t * bake.rate.num) / bake.rate.den - bake.first,
    near = Math.round(frame),
    f = Math.abs(frame - near) < 1e-9 ? near : frame,
    i0 = Math.max(0, Math.min(bake.frames - 1, Math.floor(f))),
    i1 = Math.min(bake.frames - 1, i0 + 1),
    w = Math.max(0, Math.min(1, f - i0)),
    W = bake.words,
    a = (i0 * bake.bodies + body) * W,
    b = (i1 * bake.bodies + body) * W,
    d = bake.data;
  const o = out ?? { position: [0, 0, 0], rotation: [0, 0, 0, 1], extra: [] };
  o.extra.length = W - POSE_WORDS;
  if (w === 0 || i0 === i1) {
    o.position = [d[a]!, d[a + 1]!, d[a + 2]!];
    o.rotation = [d[a + 3]!, d[a + 4]!, d[a + 5]!, d[a + 6]!];
    for (let k = POSE_WORDS; k < W; k++) o.extra[k - POSE_WORDS] = d[a + k]!;
    return o;
  }
  for (let k = 0; k < 3; k++) o.position[k] = d[a + k]! + w * (d[b + k]! - d[a + k]!);
  const sign =
    d[a + 3]! * d[b + 3]! + d[a + 4]! * d[b + 4]! + d[a + 5]! * d[b + 5]! + d[a + 6]! * d[b + 6]! < 0 ? -1 : 1;
  let n = 0;
  for (let k = 0; k < 4; k++) {
    o.rotation[k] = d[a + 3 + k]! + w * (sign * d[b + 3 + k]! - d[a + 3 + k]!);
    n += o.rotation[k]! ** 2;
  }
  n = Math.sqrt(n);
  for (let k = 0; k < 4; k++) o.rotation[k] = o.rotation[k]! / n;
  for (let k = POSE_WORDS; k < W; k++) o.extra[k - POSE_WORDS] = d[a + k]! + w * (d[b + k]! - d[a + k]!);
  return o;
}
