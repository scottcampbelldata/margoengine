// Brotli decoding (`@margoengine/decoders/brotli`), written from RFC 7932, with the large-window streams and shared
// dictionaries of RFC 9841 and the dictionary-compressed `dcb` streams of RFC 9842. Browsers decode Brotli for HTTP
// responses but give a page no way to run it on bytes it holds, and formats such as Potree 2.0 store each node as its
// own Brotli stream. A whole-buffer decode keeps all output as the sliding window; the streaming decode keeps only the
// window and hands each meta-block on as it completes.
import { inflateZlib } from '../../shared/inflate.js';
import { DICTIONARY_BYTES, DICTIONARY_ZLIB, TRANSFORMS } from './brotli-data.js';
import { decodeFailed } from './errors.js';
import { sha256 } from './sha256.js';

/** Options of {@link decodeBrotli} and {@link decodeBrotliStream}. */
export interface BrotliOptions {
  /** Largest output accepted, in bytes, so a small stream cannot fill memory: a whole number 0 or more, or Infinity.
   * Default 2^30 (1 GiB). */
  maxBytes?: number;
  /** Accept large-window streams (RFC 9841 section 6, window bits 10 to 62). Default false: RFC 7932 reserves that
   * header, so a plain decoder refuses it, as the reference decoder does unless told otherwise. */
  largeWindow?: boolean;
  /**
   * The dictionary the stream was compressed with: raw bytes (an LZ77 prefix dictionary, what RFC 9842 `dcb` and
   * encoders' `dictionary` option use) or a serialized shared dictionary read by {@link parseSharedDictionary}.
   * Default none (RFC 7932's built-in dictionary only).
   */
  dictionary?: Uint8Array | BrotliSharedDictionary;
}
/** Options of {@link decodeBrotliStream}. */
export interface BrotliStreamOptions extends BrotliOptions {
  /** Stops the decode between chunks; the iterator then throws the signal's reason. */
  signal?: AbortSignal;
}
/** Input of the streaming decode: an async or sync iterable of chunks, or a ReadableStream (which is async iterable). */
export type BrotliSource = AsyncIterable<Uint8Array> | Iterable<Uint8Array> | ReadableStream<Uint8Array>;

const corrupt = (why: string) => decodeFailed(`Brotli stream is corrupt: ${why}`);
const badDictionary = (why: string) => decodeFailed(`Brotli shared dictionary is malformed: ${why}`);

/** Bits a prefix code's first lookup takes; longer codes go on to a second table. */
const ROOT = 8;
const MAX_LENGTH = 15;

/** Reads a stream's bits from the least significant bit of each byte. Past the end it reads zeros and counts them. */
class Bits {
  acc = 0;
  count = 0;
  at = 0;
  /** Zero bits made up past the end of the input, still held in `acc`. */
  past = 0;
  /** A whole-byte copy wanted bytes past the end of the input. */
  short = false;
  readonly data: Uint8Array;
  constructor(data: Uint8Array) {
    this.data = data;
  }
  /** At least 24 bits in `acc`. */
  fill(): void {
    while (this.count <= 24) {
      if (this.at < this.data.length) this.acc |= this.data[this.at++] << this.count;
      else this.past += 8;
      this.count += 8;
    }
  }
  /** Up to 24 bits. */
  read(n: number): number {
    if (this.count < n) this.fill();
    const value = this.acc & ((1 << n) - 1);
    this.acc >>>= n;
    this.count -= n;
    return value;
  }
  /** Up to 62 bits, as a number (exact up to 2^53, which no reachable distance comes near). */
  wide(n: number): number {
    let value = 0;
    for (let shift = 0; shift < n; shift += 24) value += this.read(Math.min(24, n - shift)) * 2 ** shift;
    return value;
  }
  /** Bits consumed from the start of `data`. */
  tell(): number {
    return this.at * 8 - this.count + this.past;
  }
  /** True once a read took bits the input does not have: a failure then may only lack input. */
  overran(): boolean {
    return this.short || this.past > this.count;
  }
  /** Throws when a read took bits the input does not have. */
  check(): void {
    if (this.past > this.count) throw corrupt('it ends early');
  }
  /** Drops the bits up to the next byte boundary, which must be zero. */
  align(): void {
    if (this.read(this.count & 7)) throw corrupt('fill bits are not zero');
  }
  /** Moves `bytes` whole bytes from a byte boundary into `to` (or past them, with no `to`). */
  copy(to: Uint8Array | null, at: number, bytes: number): void {
    this.check();
    this.at -= (this.count - this.past) >> 3;
    this.acc = 0;
    this.count = 0;
    this.past = 0;
    if (this.at + bytes > this.data.length) {
      this.short = true;
      throw corrupt('it ends early');
    }
    to?.set(this.data.subarray(this.at, this.at + bytes), at);
    this.at += bytes;
  }
}

/**
 * A prefix code as a lookup table. An entry is `value * 32 + bits`. Up to `ROOT` bits it holds the symbol; above that
 * `value` is where a second table starts and `bits` is `ROOT` plus that table's width.
 */
function codeTable(lengths: Uint8Array, size: number): Int32Array {
  const counts = new Int32Array(MAX_LENGTH + 2);
  for (let s = 0; s < size; s++) counts[lengths[s]]++;
  counts[0] = 0;
  const next = new Int32Array(MAX_LENGTH + 2);
  for (let bits = 1, code = 0; bits <= MAX_LENGTH; bits++) {
    code = (code + counts[bits - 1]) << 1;
    next[bits] = code;
  }
  const reversed = new Int32Array(size),
    widest = new Uint8Array(1 << ROOT);
  for (let s = 0; s < size; s++) {
    const length = lengths[s];
    if (!length) continue;
    let code = next[length]++,
      out = 0;
    for (let b = 0; b < length; b++, code >>= 1) out = (out << 1) | (code & 1);
    reversed[s] = out;
    if (length > ROOT) {
      const low = out & ((1 << ROOT) - 1);
      if (length > widest[low]) widest[low] = length;
    }
  }
  let total = 1 << ROOT;
  const starts = new Int32Array(1 << ROOT);
  for (let low = 0; low < 1 << ROOT; low++)
    if (widest[low]) {
      starts[low] = total;
      total += 1 << (widest[low] - ROOT);
    }
  const table = new Int32Array(total);
  for (let low = 0; low < 1 << ROOT; low++) if (widest[low]) table[low] = starts[low] * 32 + widest[low];
  for (let s = 0; s < size; s++) {
    const length = lengths[s];
    if (!length) continue;
    const code = reversed[s],
      entry = s * 32 + length;
    if (length <= ROOT) {
      for (let i = code; i < 1 << ROOT; i += 1 << length) table[i] = entry;
      continue;
    }
    const low = code & ((1 << ROOT) - 1),
      width = widest[low] - ROOT,
      high = code >> ROOT;
    for (let i = high; i < 1 << width; i += 1 << (length - ROOT)) table[starts[low] + i] = entry;
  }
  return table;
}

/** A code of one symbol takes no bits. */
function oneSymbol(symbol: number): Int32Array {
  return new Int32Array(1 << ROOT).fill(symbol * 32);
}

function decode(bits: Bits, table: Int32Array): number {
  if (bits.count < MAX_LENGTH) bits.fill();
  const acc = bits.acc;
  let entry = table[acc & ((1 << ROOT) - 1)],
    length = entry & 31;
  if (length > ROOT) {
    const width = length - ROOT;
    entry = table[(entry >>> 5) + ((acc >>> ROOT) & ((1 << width) - 1))];
    length = entry & 31;
    // Bits no code of this length starts with: only a stream that broke the code's rules gets here.
    if (!length) throw corrupt('a code is not in its table');
  }
  bits.acc = acc >>> length;
  bits.count -= length;
  return entry >>> 5;
}

const CODE_LENGTH_ORDER = [1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15];

/** One prefix code of an alphabet of `size` symbols (section 3). */
function readCode(bits: Bits, size: number): Int32Array {
  const skip = bits.read(2);
  const lengths = new Uint8Array(size);
  if (skip === 1) {
    const count = bits.read(2) + 1,
      width = 32 - Math.clz32(size - 1),
      symbols: number[] = [];
    for (let i = 0; i < count; i++) {
      const symbol = bits.read(width);
      if (symbol >= size || symbols.includes(symbol)) throw corrupt('a simple code repeats or overruns its alphabet');
      symbols.push(symbol);
    }
    if (count === 1) return oneSymbol(symbols[0]);
    const shape = count === 2 ? [1, 1] : count === 3 ? [1, 2, 2] : bits.read(1) ? [1, 2, 3, 3] : [2, 2, 2, 2];
    symbols.forEach((symbol, i) => (lengths[symbol] = shape[i]));
    return codeTable(lengths, size);
  }
  const small = new Uint8Array(18);
  let space = 32,
    used = 0,
    single = 0;
  for (let i = skip; i < 18 && space > 0; i++) {
    // The fixed code of section 3.5, read a bit at a time from the right.
    let length: number;
    const two = bits.read(2);
    if (two === 0) length = 0;
    else if (two === 2) length = 3;
    else if (two === 1) length = 4;
    else if (!bits.read(1)) length = 2;
    else length = bits.read(1) ? 5 : 1;
    const symbol = CODE_LENGTH_ORDER[i];
    small[symbol] = length;
    if (length) {
      space -= 32 >> length;
      used++;
      single = symbol;
    }
  }
  if (used !== 1 && space !== 0) throw corrupt('code length codes do not fill their space');
  const inner = used === 1 ? oneSymbol(single) : codeTable(small, 18);
  let symbol = 0,
    previous = 8,
    repeat = 0,
    repeated = 0;
  space = 32768;
  while (symbol < size && space > 0) {
    const code = decode(bits, inner);
    if (code < 16) {
      repeat = 0;
      lengths[symbol++] = code;
      if (code) {
        previous = code;
        space -= 32768 >> code;
      }
      continue;
    }
    const extra = code - 14,
      length = code === 16 ? previous : 0;
    if (repeated !== length) {
      repeat = 0;
      repeated = length;
    }
    const before = repeat;
    if (repeat > 0) repeat = (repeat - 2) << extra;
    repeat += bits.read(extra) + 3;
    const added = repeat - before;
    if (symbol + added > size) throw corrupt('a repeat overruns its alphabet');
    lengths.fill(length, symbol, symbol + added);
    symbol += added;
    if (length) space -= added << (15 - length);
  }
  if (space !== 0) throw corrupt('code lengths do not fill their space');
  return codeTable(lengths, size);
}

/** The variable-length count of section 9.2: 1 to 256. */
function readCount(bits: Bits): number {
  if (!bits.read(1)) return 1;
  const n = bits.read(3);
  return n ? (1 << n) + bits.read(n) + 1 : 2;
}

/** Window bits of the stream header (RFC 7932 section 9.1; the large-window code is RFC 9841 section 6). */
function readWindowBits(bits: Bits, large: boolean): [bits: number, large: boolean] {
  if (!bits.read(1)) return [16, false];
  const n = bits.read(3);
  if (n) return [17 + n, false];
  const m = bits.read(3);
  if (m !== 1) return [m ? 8 + m : 17, false];
  // The eight-bit marker 0x11 (its last bit must be zero), then six bits of window bits.
  if (!large) throw corrupt('it is a large-window stream (RFC 9841); pass largeWindow: true to read it');
  if (bits.read(1)) throw corrupt('its window size is reserved');
  const wbits = bits.read(6);
  if (wbits < 10) throw corrupt(`its large window bits ${wbits} are below 10`);
  return [wbits, true];
}

const COUNT_BASE = [
    1, 5, 9, 13, 17, 25, 33, 41, 49, 65, 81, 97, 113, 145, 177, 209, 241, 305, 369, 497, 753, 1265, 2289, 4337, 8433,
    16625,
  ],
  COUNT_EXTRA = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 24],
  INSERT_BASE = [0, 1, 2, 3, 4, 5, 6, 8, 10, 14, 18, 26, 34, 50, 66, 98, 130, 194, 322, 578, 1090, 2114, 6210, 22594],
  INSERT_EXTRA = [0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 12, 14, 24],
  COPY_BASE = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 18, 22, 30, 38, 54, 70, 102, 134, 198, 326, 582, 1094, 2118],
  COPY_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 24],
  /** Per 64 insert-and-copy codes, where its insert and copy length codes start (section 5). */
  CELL_INSERT = [0, 0, 0, 0, 8, 8, 0, 16, 8, 16, 16],
  CELL_COPY = [0, 8, 0, 8, 0, 8, 16, 0, 16, 8, 16],
  /** Which of the last four distances each short code starts from, and what it adds (section 4). */
  SHORT_INDEX = [0, 1, 2, 3, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1],
  SHORT_DELTA = [0, 0, 0, 0, -1, 1, -2, 2, -3, 3, -1, 1, -2, 2, -3, 3],
  /** NDBITS of the built-in word list by word length (section 8), 0 where it has no words, through length 31. */
  DICTIONARY_BITS = Uint8Array.from([
    0, 0, 0, 0, 10, 10, 11, 11, 10, 10, 10, 10, 10, 9, 9, 8, 7, 7, 8, 7, 7, 6, 6, 5, 5, 0, 0, 0, 0, 0, 0, 0,
  ]);

/** The lookup tables of section 7.1, run-length coded as pairs of value and count. */
const runs = (...pairs: number[]) => {
  const out = new Uint8Array(256);
  let at = 0;
  for (let i = 0; i < pairs.length; i += 2) {
    out.fill(pairs[i], at, at + pairs[i + 1]);
    at += pairs[i + 1];
  }
  return out;
};
const LUT0 = new Uint8Array(256),
  LUT1 = runs(0, 33, 1, 15, 2, 10, 1, 7, 2, 26, 1, 6, 3, 26, 1, 4, 0, 97, 2, 32),
  LUT2 = runs(0, 1, 1, 15, 2, 48, 3, 64, 4, 64, 5, 48, 6, 15, 7, 1);
LUT0.set(
  [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 12, 16, 12, 12,
    20, 12, 16, 24, 28, 12, 12, 32, 12, 36, 12, 44, 44, 44, 44, 44, 44, 44, 44, 44, 44, 32, 32, 24, 40, 28, 12, 12, 48,
    52, 52, 52, 48, 52, 52, 52, 48, 52, 52, 52, 52, 52, 48, 52, 52, 52, 52, 52, 48, 52, 52, 52, 52, 52, 24, 12, 28, 12,
    12, 12, 56, 60, 60, 60, 56, 60, 60, 60, 56, 60, 60, 60, 60, 60, 56, 60, 60, 60, 60, 60, 56, 60, 60, 60, 60, 60, 24,
    12, 28, 12, 0,
  ],
  0,
);
for (let i = 128; i < 256; i++) LUT0[i] = (i & 1) | (i >= 192 ? 2 : 0);
/** The literal context ID of section 7.1. */
const literalContext = (mode: number, p1: number, p2: number): number =>
  mode === 0 ? p1 & 63 : mode === 1 ? p1 >> 2 : mode === 2 ? LUT0[p1] | LUT1[p2] : (LUT2[p1] << 3) | LUT2[p2];

/** A block category: literals, insert-and-copy lengths or distances (section 6). */
class Blocks {
  types = 1;
  type = 0;
  previous = 1;
  left = 1 << 24;
  typeCode: Int32Array | null = null;
  countCode: Int32Array | null = null;
  constructor(bits: Bits) {
    this.types = readCount(bits);
    if (this.types < 2) return;
    this.typeCode = readCode(bits, this.types + 2);
    this.countCode = readCode(bits, 26);
    this.left = readBlockCount(bits, this.countCode);
  }
  /** The next block: its type and how many it holds. */
  next(bits: Bits): void {
    const symbol = decode(bits, this.typeCode as Int32Array);
    let type = symbol === 0 ? this.previous : symbol === 1 ? this.type + 1 : symbol - 2;
    if (type >= this.types) type -= this.types;
    this.previous = this.type;
    this.type = type;
    this.left = readBlockCount(bits, this.countCode as Int32Array);
  }
}
function readBlockCount(bits: Bits, code: Int32Array): number {
  const symbol = decode(bits, code);
  return COUNT_BASE[symbol] + bits.read(COUNT_EXTRA[symbol]);
}

/** A context map (section 7.3). */
function readContextMap(bits: Bits, size: number, trees: number): Uint8Array {
  const map = new Uint8Array(size);
  if (trees < 2) return map;
  const runMax = bits.read(1) ? bits.read(4) + 1 : 0,
    code = readCode(bits, trees + runMax);
  for (let i = 0; i < size; ) {
    const symbol = decode(bits, code);
    if (symbol === 0) i++;
    else if (symbol <= runMax) {
      i += (1 << symbol) + bits.read(symbol);
      if (i > size) throw corrupt('a context map run overruns the map');
    } else map[i++] = symbol - runMax;
  }
  if (bits.read(1)) {
    const front = new Uint8Array(256);
    for (let i = 0; i < 256; i++) front[i] = i;
    for (let i = 0; i < size; i++) {
      const index = map[i],
        value = front[index];
      map[i] = value;
      front.copyWithin(1, 0, index);
      front[0] = value;
    }
  }
  return map;
}

/** A static word list: 2^bits[length] words of each length 4 to 31, stored shortest first. */
interface WordList {
  bits: Uint8Array;
  offsets: Float64Array;
  /** Null for the built-in list, unpacked the first time a stream refers to it. */
  data: Uint8Array | null;
}
/** A transform list: per transform its prefix, its suffix, its RFC 9841 operation (0 to 22) and that one's parameter. */
interface TransformList {
  prefix: Uint8Array[];
  suffix: Uint8Array[];
  op: Uint8Array;
  param: Uint16Array;
}
interface Dictionaries {
  /** The LZ77 dictionary, reachable just past the window. */
  prefix: Uint8Array;
  /** Word list and transform list pairs, tried in order (section 3.1 of RFC 9841). */
  pairs: [WordList, TransformList][];
  /** Per literal context, the pair tried first; null when the dictionary does not depend on context. */
  context: Uint8Array | null;
}

const offsetsOf = (bits: Uint8Array): Float64Array => {
  const offsets = new Float64Array(33);
  for (let length = 0; length < 32; length++)
    offsets[length + 1] = offsets[length] + (bits[length] ? length * 2 ** bits[length] : 0);
  return offsets;
};
const BUILT_IN_WORDS: WordList = { bits: DICTIONARY_BITS, offsets: offsetsOf(DICTIONARY_BITS), data: null };
const bytesOf = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
/** RFC 7932 Appendix B, with brotli-data.ts's operation codes (0, ferment first and all, omit first 1-9, omit last 1-9)
 * renumbered to RFC 9841 Table 1 (identity 0, omit last 1-9, ferment first 10 and all 11, omit first 12-20). */
const BUILT_IN_TRANSFORMS: TransformList = {
  prefix: TRANSFORMS.map(([prefix]) => bytesOf(prefix)),
  suffix: TRANSFORMS.map(([, , suffix]) => bytesOf(suffix)),
  op: Uint8Array.from(TRANSFORMS, ([, kind]) =>
    kind === 0 ? 0 : kind < 3 ? kind + 9 : kind < 12 ? kind + 9 : kind - 11,
  ),
  param: new Uint16Array(TRANSFORMS.length),
};
const BUILT_IN: Dictionaries = {
  prefix: new Uint8Array(0),
  pairs: [[BUILT_IN_WORDS, BUILT_IN_TRANSFORMS]],
  context: null,
};

let builtInData: Uint8Array | undefined;
function wordData(list: WordList): Uint8Array {
  if (list.data) return list.data;
  if (!builtInData) {
    const text = atob(DICTIONARY_ZLIB),
      packed = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) packed[i] = text.charCodeAt(i);
    builtInData = inflateZlib(packed, DICTIONARY_BYTES) as Uint8Array;
  }
  return builtInData;
}

/** RFC 7932 section 8's case change at `pos`; returns how many bytes it covered. */
function ferment(word: Uint8Array, end: number, pos: number): number {
  const byte = word[pos];
  if (byte < 192) {
    if (byte >= 97 && byte <= 122) word[pos] = byte ^ 32;
    return 1;
  }
  if (byte < 224) {
    if (pos + 1 < end) word[pos + 1] ^= 32;
    return 2;
  }
  if (pos + 2 < end) word[pos + 2] ^= 5;
  return 3;
}

/** RFC 9841 section 3.1.1's shift of the SCALAR at `pos` by `addend`; returns how many bytes it covered. */
function shift(word: Uint8Array, end: number, pos: number, addend: number): number {
  const b0 = word[pos],
    length = b0 < 0x80 ? 1 : (b0 & 0xe0) === 0xc0 ? 2 : (b0 & 0xf0) === 0xe0 ? 3 : (b0 & 0xf8) === 0xf0 ? 4 : 0;
  if (!length) return 1;
  if (pos + length > end) return end - pos;
  // The first byte keeps 7, 5, 4 or 3 value bits under its fixed prefix; each later byte keeps 6 under its two X bits.
  const head = [0, 7, 5, 4, 3][length];
  let scalar = b0 & ((1 << head) - 1);
  for (let i = 1; i < length; i++) scalar = (scalar << 6) | (word[pos + i] & 63);
  const shifted = (addend + scalar) >>> 0;
  for (let i = length - 1, s = shifted; i > 0; i--, s >>>= 6) word[pos + i] = (word[pos + i] & 0xc0) | (s & 63);
  word[pos] = (b0 & ~((1 << head) - 1) & 0xff) | ((shifted >>> (6 * (length - 1))) & ((1 << head) - 1));
  return length;
}

/** Writes transform `t` of `list` over `word[from, from + length)` into `out`; returns the length written. */
function transformWord(
  out: Uint8Array,
  data: Uint8Array,
  from: number,
  length: number,
  list: TransformList,
  t: number,
) {
  const prefix = list.prefix[t],
    suffix = list.suffix[t],
    op = list.op[t];
  let start = from,
    end = from + length;
  if (op >= 1 && op <= 9) end -= Math.min(op, length);
  else if (op >= 12 && op <= 20) start += Math.min(op - 11, length);
  out.set(prefix, 0);
  const first = prefix.length;
  out.set(data.subarray(start, end), first);
  let at = first + end - start;
  if (op === 10 && at > first) ferment(out, at, first);
  else if (op === 11) for (let i = first; i < at; ) i += ferment(out, at, i);
  else if (op === 21 || op === 22) {
    const parameter = list.param[t],
      addend = parameter >= 0x8000 ? parameter + 0xff0000 : parameter;
    if (op === 21) {
      if (at > first) shift(out, at, first, addend);
    } else for (let i = first; i < at; ) i += shift(out, at, i, addend);
  }
  out.set(suffix, at);
  at += suffix.length;
  return at;
}

/** A serialized shared dictionary (RFC 9841 section 5), read by {@link parseSharedDictionary}. */
export interface BrotliSharedDictionary {
  /** The LZ77 dictionary's bytes (empty when it has none). */
  readonly prefix: Uint8Array;
  /** How many word list and transform list pairs a static reference can reach, in their stored order. */
  readonly dictionaries: number;
  /** True when the pair tried first depends on the literal context. */
  readonly contextual: boolean;
}
const PARSED = new WeakMap<BrotliSharedDictionary, Dictionaries>();

/**
 * Reads a serialized shared dictionary (RFC 9841 section 5: signature 0x91 0x00, an LZ77 dictionary, up to 64 custom
 * word lists and transform lists, and the dictionary map with its optional context map) for {@link decodeBrotli}'s
 * `dictionary` option.
 * @throws MargoError `'failed'` when the bytes break the format.
 */
export function parseSharedDictionary(bytes: Uint8Array): BrotliSharedDictionary {
  let at = 0;
  const take = (n: number) => {
      if (at + n > bytes.length) throw badDictionary('it ends early');
      const out = bytes.subarray(at, at + n);
      at += n;
      return out;
    },
    byte = () => take(1)[0],
    u16 = () => {
      const b = take(2);
      return b[0] | (b[1] << 8);
    };
  if (byte() !== 0x91 || byte() !== 0) throw badDictionary('its signature is not 0x91 0x00');
  let length = 0;
  for (let i = 0; ; i++) {
    const b = byte();
    if (i === 8 && b & 0x80) throw badDictionary('a varint runs past 63 bits');
    length += (b & 0x7f) * 2 ** (7 * i);
    if (!(b & 0x80)) break;
  }
  if (length > 2 ** 62 - 16) throw badDictionary('its LZ77 dictionary is larger than any window');
  const prefix = take(length).slice();
  const wordLists: WordList[] = [];
  const wordCount = byte();
  if (wordCount > 64) throw badDictionary(`it has ${wordCount} word lists, over 64`);
  for (let w = 0; w < wordCount; w++) {
    const bits = new Uint8Array(32);
    bits.set(take(28), 4);
    if (bits.some((b) => b > 15)) throw badDictionary('a word list has more than 2^15 words of one length');
    const offsets = offsetsOf(bits);
    wordLists.push({ bits, offsets, data: take(offsets[32]).slice() });
  }
  const transformLists: TransformList[] = [];
  const transformCount = byte();
  if (transformCount > 64) throw badDictionary(`it has ${transformCount} transform lists, over 64`);
  for (let t = 0; t < transformCount; t++) {
    const size = u16();
    if (size < 1) throw badDictionary('a transform list has no prefix and suffix data');
    const strings = take(size),
      list: Uint8Array[] = [];
    for (let i = 0; ; ) {
      if (i >= strings.length) throw badDictionary('prefix and suffix data does not end in a zero-length string');
      const n = strings[i++];
      if (i + n > strings.length) throw badDictionary('a prefix or suffix runs past its data');
      list.push(strings.slice(i, i + n));
      i += n;
      if (!n) {
        if (i !== strings.length) throw badDictionary('bytes follow the zero-length string that ends a transform list');
        break;
      }
    }
    if (list.length > 256) throw badDictionary('a transform list has more than 256 prefixes and suffixes');
    const count = byte(),
      triplets = take(count * 3),
      op = new Uint8Array(count),
      param = new Uint16Array(count),
      prefixes: Uint8Array[] = [],
      suffixes: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      const [p, s, o] = triplets.subarray(i * 3, i * 3 + 3);
      if (p >= list.length || s >= list.length) throw badDictionary('a transform names a prefix or suffix it lacks');
      if (o > 22) throw badDictionary(`a transform has the unknown operation ${o}`);
      prefixes.push(list[p]);
      suffixes.push(list[s]);
      op[i] = o;
    }
    if (op.some((o) => o === 21 || o === 22))
      for (let i = 0; i < count; i++) {
        param[i] = u16();
        if (param[i] && op[i] !== 21 && op[i] !== 22)
          throw badDictionary('a transform that is not a shift has a parameter');
      }
    transformLists.push({ prefix: prefixes, suffix: suffixes, op, param });
  }
  let pairs: [WordList, TransformList][] = [[BUILT_IN_WORDS, BUILT_IN_TRANSFORMS]],
    context: Uint8Array | null = null;
  if (wordCount || transformCount) {
    const count = byte();
    if (count < 1 || count > 64) throw badDictionary(`its dictionary map has ${count} entries, not 1 to 64`);
    pairs = [];
    for (let i = 0; i < count; i++) {
      const w = byte(),
        t = byte();
      if (w > wordCount || t > transformCount) throw badDictionary('a dictionary map entry names a list it lacks');
      pairs.push([wordLists[w] ?? BUILT_IN_WORDS, transformLists[t] ?? BUILT_IN_TRANSFORMS]);
    }
    const enabled = byte();
    if (enabled > 1) throw badDictionary('its context flag is not 0 or 1');
    if (enabled) {
      context = take(64).slice();
      if (context.some((index) => index >= count)) throw badDictionary('its context map names a missing dictionary');
    }
  }
  if (at !== bytes.length) throw badDictionary('bytes follow its last field');
  const parsed: BrotliSharedDictionary = Object.freeze({ prefix, dictionaries: pairs.length, contextual: !!context });
  PARSED.set(parsed, { prefix, pairs, context });
  return parsed;
}

const dictionaries = (dictionary: BrotliOptions['dictionary']): Dictionaries => {
  if (dictionary === undefined) return BUILT_IN;
  if (dictionary instanceof Uint8Array) return { ...BUILT_IN, prefix: dictionary };
  const parsed = PARSED.get(dictionary);
  if (!parsed) throw new TypeError('Brotli dictionary must be a Uint8Array or the result of parseSharedDictionary');
  return parsed;
};

/** The decoder's state between meta-blocks, so a streaming decode can wait for input and resume. */
class Decoder {
  out: Uint8Array;
  /** Absolute output position of `out[0]`: the streaming decode drops bytes the window can no longer reach. */
  base = 0;
  pos = 0;
  window = 0;
  large = false;
  started = false;
  done = false;
  last = [16, 15, 11, 4];
  lastIndex = 3;
  readonly word = new Uint8Array(544);
  bits: Bits;
  constructor(
    input: Uint8Array,
    readonly limit: number,
    readonly allowLarge: boolean,
    readonly dict: Dictionaries,
    capacity: number,
  ) {
    this.bits = new Bits(input);
    this.out = new Uint8Array(capacity);
  }
  reserve(bytes: number): void {
    if (this.pos + bytes > this.limit) throw decodeFailed(`Brotli output passes maxBytes (${this.limit})`);
    const need = this.pos - this.base + bytes;
    if (need <= this.out.length) return;
    const grown = new Uint8Array(Math.min(this.limit - this.base, Math.max(need, this.out.length * 2)));
    grown.set(this.out.subarray(0, this.pos - this.base));
    this.out = grown;
  }
  /** The stream header, or one meta-block. */
  step(): void {
    const bits = this.bits;
    if (!this.started) {
      [this.window, this.large] = readWindowBits(bits, this.allowLarge);
      bits.check();
      this.window = 2 ** this.window - 16;
      this.started = true;
      return;
    }
    const last = bits.read(1) === 1;
    if (last && bits.read(1)) return this.finish();
    const nibbles = bits.read(2);
    if (nibbles === 3) {
      if (bits.read(1)) throw corrupt('a reserved bit is set');
      const skipBytes = bits.read(2);
      let skip = 0;
      for (let i = 0; i < skipBytes; i++) {
        const byte = bits.read(8);
        if (i === skipBytes - 1 && i > 0 && !byte) throw corrupt('a metadata length has a zero last byte');
        skip += byte * 2 ** (8 * i);
      }
      if (skipBytes) skip++;
      bits.align();
      // Skipped in place: nothing is allocated for metadata, so a short stream declaring 16 MiB costs nothing.
      bits.copy(null, 0, skip);
      if (last) this.finish();
      return;
    }
    let length = 0;
    for (let i = 0; i < nibbles + 4; i++) {
      const nibble = bits.read(4);
      if (i === nibbles + 3 && i > 3 && !nibble) throw corrupt('a block length has a zero last nibble');
      length += nibble * 16 ** i;
    }
    length++;
    this.reserve(length);
    if (!last && bits.read(1)) {
      bits.align();
      bits.copy(this.out, this.pos - this.base, length);
      this.pos += length;
      return;
    }
    this.compressed(length);
    if (last) this.finish();
  }
  finish(): void {
    this.bits.check();
    // Sections 9.2 and 9.3: the bits after the last meta-block, up to the byte boundary, are zero.
    this.bits.align();
    this.done = true;
  }
  compressed(length: number): void {
    const bits = this.bits,
      out = this.out,
      base = this.base,
      last = this.last,
      window = this.window,
      { prefix, pairs, context: contextMap } = this.dict,
      prefixLength = prefix.length,
      literal = new Blocks(bits),
      command = new Blocks(bits),
      distance = new Blocks(bits),
      postfix = bits.read(2),
      direct = bits.read(4) << postfix,
      modes = new Uint8Array(literal.types);
    for (let i = 0; i < literal.types; i++) modes[i] = bits.read(2);
    const literalTrees = readCount(bits),
      literalMap = readContextMap(bits, 64 * literal.types, literalTrees),
      distanceTrees = readCount(bits),
      distanceMap = readContextMap(bits, 4 * distance.types, distanceTrees),
      literalCodes: Int32Array[] = [],
      commandCodes: Int32Array[] = [],
      distanceCodes: Int32Array[] = [];
    for (let i = 0; i < literalTrees; i++) literalCodes.push(readCode(bits, 256));
    for (let i = 0; i < command.types; i++) commandCodes.push(readCode(bits, 704));
    // RFC 9841 section 6: large-window streams take up to 62 extra bits, so 124 << NPOSTFIX long distance codes.
    const distanceSize = 16 + direct + ((this.large ? 124 : 48) << postfix);
    for (let i = 0; i < distanceTrees; i++) distanceCodes.push(readCode(bits, distanceSize));
    let pos = this.pos,
      lastIndex = this.lastIndex;
    const end = pos + length,
      postfixMask = (1 << postfix) - 1,
      byteAt = (at: number) => (at >= 0 ? out[at - base] : 0);
    while (pos < end) {
      bits.check();
      if (command.typeCode && command.left === 0) command.next(bits);
      command.left--;
      const code = decode(bits, commandCodes[command.type]),
        cell = code >> 6,
        insertCode = CELL_INSERT[cell] + ((code >> 3) & 7),
        copyCode = CELL_COPY[cell] + (code & 7),
        insert = INSERT_BASE[insertCode] + bits.read(INSERT_EXTRA[insertCode]),
        copy = COPY_BASE[copyCode] + bits.read(COPY_EXTRA[copyCode]);
      if (pos + insert > end) throw corrupt('an insert overruns its block');
      let p1 = byteAt(pos - 1),
        p2 = byteAt(pos - 2);
      for (let i = 0; i < insert; i++) {
        if (literal.typeCode && literal.left === 0) literal.next(bits);
        literal.left--;
        const byte = decode(
          bits,
          literalCodes[literalMap[64 * literal.type + literalContext(modes[literal.type], p1, p2)]],
        );
        out[pos++ - base] = byte;
        p2 = p1;
        p1 = byte;
      }
      if (pos === end) break;
      let backward: number,
        symbol = 0;
      if (code < 128) backward = last[lastIndex];
      else {
        if (distance.typeCode && distance.left === 0) distance.next(bits);
        distance.left--;
        const context = copy > 4 ? 3 : copy - 2;
        symbol = decode(bits, distanceCodes[distanceMap[4 * distance.type + context]]);
        if (symbol < 16) {
          backward = last[(lastIndex - SHORT_INDEX[symbol]) & 3] + SHORT_DELTA[symbol];
          if (backward <= 0) throw corrupt('a short distance is not positive');
        } else if (symbol < 16 + direct) backward = symbol - 15;
        else {
          const rest = symbol - direct - 16,
            extra = 1 + Math.floor(rest / 2 ** (postfix + 1)),
            high = Math.floor(rest / 2 ** postfix),
            offset = (2 + (high & 1)) * 2 ** extra - 4;
          backward = (offset + bits.wide(extra)) * (postfixMask + 1) + (rest & postfixMask) + direct + 1;
        }
      }
      const reach = Math.min(window, pos);
      if (backward <= reach + prefixLength) {
        if (pos + copy > end) throw corrupt('a copy overruns its block');
        if (backward <= reach) {
          if (backward >= copy) out.copyWithin(pos - base, pos - backward - base, pos - backward - base + copy);
          else for (let i = 0, from = pos - backward - base; i < copy; i++) out[pos - base + i] = out[from + i];
        } else {
          // RFC 9841 section 3.2: the LZ77 dictionary sits just outside the window; a copy that runs off its end
          // carries on from the window's first byte.
          const start = pos - reach - base;
          for (let i = 0, from = prefixLength + reach - backward; i < copy; i++, from++)
            out[pos - base + i] = from < prefixLength ? prefix[from] : out[start + from - prefixLength];
        }
        pos += copy;
        if (symbol !== 0) {
          lastIndex = (lastIndex + 1) & 3;
          last[lastIndex] = backward;
        }
        continue;
      }
      if (copy < 4 || copy > 31) throw corrupt('a dictionary word has a length outside 4 to 31');
      let id = backward - reach - prefixLength - 1,
        bytes = -1;
      const first = contextMap ? contextMap[literalContext(modes[literal.type], byteAt(pos - 1), byteAt(pos - 2))] : 0;
      // Each next dictionary is used when the distance goes beyond the previous (RFC 9841 sections 3.1 and 5).
      for (let n = 0; n < pairs.length; n++) {
        const [words, transforms] = pairs[n === 0 ? first : n <= first ? n - 1 : n],
          shiftBits = words.bits[copy];
        if (!shiftBits) continue;
        const count = 2 ** shiftBits,
          span = transforms.op.length * count;
        if (id >= span) {
          id -= span;
          continue;
        }
        const index = id % count,
          transform = Math.floor(id / count);
        bytes = transformWord(
          this.word,
          wordData(words),
          words.offsets[copy] + index * copy,
          copy,
          transforms,
          transform,
        );
        break;
      }
      if (bytes < 0) throw corrupt('a dictionary reference is past every dictionary');
      if (pos + bytes > end) throw corrupt('a dictionary word overruns its block');
      out.set(this.word.subarray(0, bytes), pos - base);
      pos += bytes;
    }
    bits.check();
    this.pos = pos;
    this.lastIndex = lastIndex;
  }
}

/** One step; a corrupt-stream error after reading past the input reports the real cause, a stream cut short. */
function step(decoder: Decoder): void {
  try {
    decoder.step();
  } catch (error) {
    if (decoder.bits.overran() && error instanceof Error && error.message.startsWith('Brotli stream is corrupt'))
      throw corrupt('it ends early');
    throw error;
  }
}

function checkLimit(options: BrotliOptions): number {
  const limit = options.maxBytes ?? 2 ** 30;
  // NaN slipped past every `pos + bytes > limit` test and sized the output at 0, so writes were dropped or threw an
  // uncoded RangeError from deep inside the decode.
  if (limit !== Infinity && !(Number.isSafeInteger(limit) && limit >= 0))
    throw new RangeError(`Brotli maxBytes must be a whole number of bytes, 0 or more, or Infinity (got ${limit})`);
  return limit;
}

/**
 * Decodes one Brotli stream (RFC 7932) whole. Runs on the calling thread.
 * ```ts
 * const bytes = decodeBrotli(new Uint8Array(await (await fetch('/node.br')).arrayBuffer()));
 * ```
 * @throws MargoError `'failed'` when the stream breaks the format, ends early or would pass `maxBytes`.
 * @throws RangeError when `maxBytes` is not a whole number 0 or more, or Infinity.
 */
export function decodeBrotli(input: Uint8Array, options: BrotliOptions = {}): Uint8Array {
  const limit = checkLimit(options),
    decoder = new Decoder(
      input,
      limit,
      options.largeWindow ?? false,
      dictionaries(options.dictionary),
      Math.min(limit, Math.max(1024, input.length * 4)),
    );
  while (!decoder.done) step(decoder);
  return decoder.out.subarray(0, decoder.pos);
}

const DCB_MAGIC = [0xff, 0x44, 0x43, 0x42];
/** Checks an RFC 9842 `dcb` header (magic FF 44 43 42 and the dictionary's SHA-256) at the start of `bytes`. */
function checkDCB(bytes: Uint8Array, dictionary: Uint8Array): void {
  if (!(dictionary instanceof Uint8Array)) throw new TypeError('dcb dictionary must be a Uint8Array of its raw bytes');
  if (bytes.length < 36 || DCB_MAGIC.some((b, i) => bytes[i] !== b))
    throw decodeFailed('dcb stream is corrupt: it does not start with the FF 44 43 42 header');
  const hash = sha256(dictionary);
  if (hash.some((b, i) => bytes[4 + i] !== b))
    throw decodeFailed('dcb stream was compressed with another dictionary: its SHA-256 does not match');
}

/**
 * Decodes a Dictionary-Compressed Brotli (`Content-Encoding: dcb`, RFC 9842) response whole: the 36-byte header is
 * checked against `dictionary`'s SHA-256, then the rest decodes with it as a raw prefix dictionary.
 * ```ts
 * const bytes = decodeDCB(new Uint8Array(await response.arrayBuffer()), dictionary);
 * ```
 * @throws MargoError `'failed'` for a bad header, another dictionary's hash, or a broken stream.
 */
export function decodeDCB(
  input: Uint8Array,
  dictionary: Uint8Array,
  options: Omit<BrotliOptions, 'dictionary' | 'largeWindow'> = {},
): Uint8Array {
  checkDCB(input, dictionary);
  // RFC 9842 limits dcb windows to 16 MiB, the largest RFC 7932 window, so large-window streams are refused.
  return decodeBrotli(input.subarray(36), { ...options, dictionary, largeWindow: false });
}

async function* chunks(source: BrotliSource): AsyncGenerator<Uint8Array> {
  if (Symbol.asyncIterator in source) {
    for await (const chunk of source as AsyncIterable<Uint8Array>) yield chunk;
  } else if (Symbol.iterator in source) {
    for (const chunk of source as Iterable<Uint8Array>) yield chunk;
  } else {
    const reader = (source as ReadableStream<Uint8Array>).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      reader.releaseLock();
    }
  }
}

/**
 * Decodes one Brotli stream as its chunks arrive, yielding each meta-block's bytes as it completes. Only the window
 * (at most 16 MiB, or the large window) and the unread input are held, so the output can be far larger than memory.
 * ```ts
 * const response = await fetch('/points.br');
 * for await (const bytes of decodeBrotliStream(response.body!)) consume(bytes);
 * ```
 * @throws MargoError `'failed'` when the stream breaks the format, ends early or would pass `maxBytes`.
 */
export async function* decodeBrotliStream(
  source: BrotliSource,
  options: BrotliStreamOptions = {},
): AsyncGenerator<Uint8Array, void, undefined> {
  yield* stream(source, options, null);
}

/**
 * {@link decodeDCB} as a stream: the header is checked once its 36 bytes arrive, then the body streams as in
 * {@link decodeBrotliStream}.
 */
export async function* decodeDCBStream(
  source: BrotliSource,
  dictionary: Uint8Array,
  options: Omit<BrotliStreamOptions, 'dictionary' | 'largeWindow'> = {},
): AsyncGenerator<Uint8Array, void, undefined> {
  yield* stream(source, { ...options, dictionary, largeWindow: false }, dictionary);
}

async function* stream(
  source: BrotliSource,
  options: BrotliStreamOptions,
  dcb: Uint8Array | null,
): AsyncGenerator<Uint8Array, void, undefined> {
  const limit = checkLimit(options),
    dict = dictionaries(options.dictionary),
    signal = options.signal;
  signal?.throwIfAborted();
  let input = new Uint8Array(0),
    ended = false,
    headerChecked = dcb === null,
    /** Input length below which a failed step is not retried: the last attempt reached that far without enough. */
    wanted = 0,
    /** Bit offset in `input` of the next step: a meta-block boundary. */
    checkpoint = 0,
    pendingBytes = 0;
  const pending: Uint8Array[] = [];
  const decoder = new Decoder(input, limit, options.largeWindow ?? false, dict, Math.min(limit, 1 << 16));
  const iterator = chunks(source);
  try {
    while (!decoder.done) {
      if (!ended && input.length + pendingBytes < wanted) {
        const next = await iterator.next();
        signal?.throwIfAborted();
        if (next.done) ended = true;
        else if (!(next.value instanceof Uint8Array)) throw new TypeError('Brotli stream chunks must be Uint8Arrays');
        else if (next.value.length) {
          pending.push(next.value);
          pendingBytes += next.value.length;
        }
        continue;
      }
      // Chunks join only when a step is due, so tiny chunks cost linear time in all.
      if (pendingBytes) {
        const joined = new Uint8Array(input.length + pendingBytes);
        joined.set(input);
        let at = input.length;
        for (const chunk of pending) {
          joined.set(chunk, at);
          at += chunk.length;
        }
        input = joined;
        pending.length = 0;
        pendingBytes = 0;
      }
      if (!headerChecked) {
        if (input.length < 36 && !ended) {
          wanted = 36;
          continue;
        }
        checkDCB(input, dcb as Uint8Array);
        input = input.subarray(36);
        headerChecked = true;
      }
      // Resume from the last meta-block boundary over all input held so far.
      input = input.subarray(Math.floor(checkpoint / 8));
      checkpoint %= 8;
      decoder.bits = new Bits(input);
      decoder.bits.read(checkpoint);
      const saved = {
        pos: decoder.pos,
        last: decoder.last.slice(),
        lastIndex: decoder.lastIndex,
        started: decoder.started,
      };
      const before = decoder.pos;
      try {
        step(decoder);
      } catch (error) {
        // A step that read past the input may only lack bytes still to come: roll back and wait for at least twice
        // as much input, so a long meta-block is retried a logarithmic number of times.
        if (ended || !decoder.bits.overran()) throw error;
        decoder.pos = saved.pos;
        decoder.last = saved.last;
        decoder.lastIndex = saved.lastIndex;
        decoder.started = saved.started;
        wanted = Math.max(input.length * 2, input.length + 1);
        continue;
      }
      wanted = 0;
      checkpoint = decoder.bits.tell();
      if (decoder.pos > before) {
        yield decoder.out.slice(before - decoder.base, decoder.pos - decoder.base);
        signal?.throwIfAborted();
        // Keep only what a later copy can reach: the window (a copy from the LZ77 dictionary continues into it).
        const keep = Math.min(decoder.window, decoder.pos),
          drop = decoder.pos - keep - decoder.base;
        if (drop > 0 && drop >= decoder.out.length >> 1) {
          decoder.out.copyWithin(0, drop, decoder.pos - decoder.base);
          decoder.base += drop;
        }
      }
    }
    // Whatever follows the stream is not Brotli; the source is not read further.
  } finally {
    await iterator.return?.(undefined);
  }
}
