import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { brotliCompressSync, constants } from 'node:zlib';
import { decodeBrotli, decodeBrotliStream, decodeDCB, decodeDCBStream, parseSharedDictionary } from '../dist/brotli.js';

const {
  BROTLI_PARAM_LARGE_WINDOW,
  BROTLI_PARAM_LGWIN,
  BROTLI_PARAM_MODE,
  BROTLI_PARAM_QUALITY,
  BROTLI_PARAM_SIZE_HINT,
  BROTLI_MODE_TEXT,
  BROTLI_MODE_FONT,
} = constants;
const pack = (data, quality = 11, lgwin = 22, mode = 0) =>
  brotliCompressSync(data, {
    params: {
      [BROTLI_PARAM_QUALITY]: quality,
      [BROTLI_PARAM_LGWIN]: lgwin,
      [BROTLI_PARAM_MODE]: mode,
      [BROTLI_PARAM_SIZE_HINT]: data.length,
    },
  });
const same = (data, packed, note) =>
  assert.equal(
    createHash('sha1').update(decodeBrotli(packed)).digest('hex'),
    createHash('sha1').update(data).digest('hex'),
    note,
  );

const source = readFileSync(new URL('../src/brotli.ts', import.meta.url));
const english = Buffer.from(
  `The following list of words reaches the static dictionary through its transforms: the time of day, and the people
  of the world; Information about <a href="http://example.com/">the page</a> in the United States, THE GOVERNMENT, Which
  one? function(){ return document.getElementById('content'); } <div class="container"><span style="color: red">
  Copyright, All Rights Reserved. Español: información, también. Русский текст. 日本語のテキスト。العربية`.repeat(3),
);
function ints(n) {
  const out = new Int32Array(n);
  for (let i = 0, v = 0; i < n; i++) out[i] = v += ((i * 2654435761) >>> 28) - 7;
  return Buffer.from(out.buffer);
}

test('reads what the reference encoder writes at every quality', () => {
  for (const [name, data] of Object.entries({ english, source, ints: ints(40000), noise: randomBytes(70000) }))
    for (let quality = 0; quality <= 11; quality++) same(data, pack(data, quality), `${name} at quality ${quality}`);
});

test('every window size and mode', () => {
  const data = Buffer.concat([source, ints(5000), source]);
  for (let lgwin = 10; lgwin <= 24; lgwin++) same(data, pack(data, 9, lgwin), `window ${lgwin}`);
  for (const mode of [BROTLI_MODE_TEXT, BROTLI_MODE_FONT]) same(data, pack(data, 11, 22, mode), `mode ${mode}`);
});

test('small inputs, runs, and streams of many blocks', () => {
  for (const data of [Buffer.alloc(0), Buffer.from('a'), Buffer.from('time'), Buffer.alloc(100000, 7)])
    same(data, pack(data));
  const big = Buffer.concat(Array.from({ length: 12 }, (_, i) => (i % 2 ? randomBytes(200000) : ints(50000))));
  same(big, pack(big, 5, 18), 'mixed metablocks and stored blocks');
});

test('a corrupt or short stream throws a coded error, never hangs or reads out of bounds', () => {
  const packed = pack(english, 11),
    failed = (e) => e.name === 'MargoError' && e.code === 'failed';
  for (const cut of [1, 2, 10, packed.length >> 1, packed.length - 1])
    assert.throws(() => decodeBrotli(packed.subarray(0, cut)), failed, `cut at ${cut}`);
  let seed = 5;
  for (let trial = 0; trial < 300; trial++) {
    const bad = Uint8Array.from(packed);
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    bad[(seed >>> 8) % bad.length] ^= 1 << (seed >>> 28);
    try {
      decodeBrotli(bad);
    } catch (e) {
      assert.ok(failed(e), `trial ${trial}: ${e}`);
    }
  }
});

test('maxBytes stops a stream that expands past it', () => {
  const packed = pack(Buffer.alloc(1 << 22));
  assert.ok(packed.length < 100);
  assert.throws(
    () => decodeBrotli(packed, { maxBytes: 1 << 20 }),
    (e) => e.code === 'failed' && /maxBytes/.test(e.message),
  );
  assert.equal(decodeBrotli(packed, { maxBytes: 1 << 22 }).length, 1 << 22);
});

test('a maxBytes that is not a whole byte count is refused up front (KB-DECODERS-BROTLIMAX1)', () => {
  // A stored (uncompressed) meta-block and a compressed one: NaN once sized the output at 0 bytes, so the first threw
  // an uncoded "offset is out of bounds" and the second could drop its writes and return nothing.
  const data = Buffer.from('q8Zk hello hello hello world'.repeat(20));
  for (const packed of [pack(data, 0), pack(data)])
    for (const maxBytes of [NaN, -1, 1.5, '4096', -Infinity])
      assert.throws(
        () => decodeBrotli(packed, { maxBytes }),
        (e) => e instanceof RangeError && /maxBytes must be a whole number/.test(e.message),
        String(maxBytes),
      );
  same(data, pack(data), 'default');
  assert.equal(decodeBrotli(pack(data), { maxBytes: Infinity }).length, data.length);
  assert.equal(decodeBrotli(pack(data), { maxBytes: data.length }).length, data.length);
  assert.equal(decodeBrotli(Uint8Array.of(0x06), { maxBytes: 0 }).length, 0);
});

test('fill bits after the last meta-block must be zero (RFC 7932 sections 9.2 and 9.3)', () => {
  // An empty stream with WBITS 16: bits 0 (window), 1 (ISLAST), 1 (ISLASTEMPTY), then five fill bits.
  assert.equal(decodeBrotli(Uint8Array.of(0x06)).length, 0);
  for (const bad of [0x86, 0x46, 0x0e])
    assert.throws(
      () => decodeBrotli(Uint8Array.of(bad)),
      (e) => e.code === 'failed' && /fill bits/.test(e.message),
      bad.toString(16),
    );
  // Every bit of a real stream's last byte either changes what decodes or makes the stream fail: none is ignored.
  for (const data of [english, Buffer.from('a'), ints(3000)])
    for (let quality = 0; quality <= 11; quality++) {
      const packed = pack(data, quality),
        want = createHash('sha1').update(data).digest('hex');
      for (let bit = 0; bit < 8; bit++) {
        const bad = Uint8Array.from(packed);
        bad[bad.length - 1] ^= 1 << bit;
        let got;
        try {
          got = createHash('sha1').update(decodeBrotli(bad)).digest('hex');
        } catch (e) {
          assert.equal(e.code, 'failed');
          continue;
        }
        assert.notEqual(got, want, `quality ${quality}, last byte bit ${bit}`);
      }
    }
});

test('a metadata meta-block is skipped in place, never allocated (KB-DECODERS-BROTLIMETA1)', () => {
  // WBITS 16, then a metadata block: ISLAST 0, MNIBBLES 3, reserved 0, MSKIPBYTES 3, MSKIPLEN - 1 = 0xffffff (16 MiB),
  // with none of those bytes present. The decoder once allocated the 16 MiB before finding the input short.
  const writer = bitWriter();
  writer.put(0, 1);
  writer.put(0, 1);
  writer.put(3, 2);
  writer.put(0, 1);
  writer.put(3, 2);
  writer.put(0xffffff, 24);
  const stream = writer.bytes();
  const Original = globalThis.Uint8Array;
  let big = 0;
  globalThis.Uint8Array = new Proxy(Original, {
    construct(target, args, newTarget) {
      if (typeof args[0] === 'number' && args[0] >= 1 << 20) big++;
      return Reflect.construct(target, args, newTarget);
    },
  });
  try {
    assert.throws(
      () => decodeBrotli(stream),
      (e) => e.code === 'failed' && /ends early/.test(e.message),
    );
  } finally {
    globalThis.Uint8Array = Original;
  }
  assert.equal(big, 0);
  // A real metadata block (5 bytes) before an empty last block still decodes to nothing.
  const ok = bitWriter();
  ok.put(0, 1);
  ok.put(0, 1);
  ok.put(3, 2);
  ok.put(0, 1);
  ok.put(1, 2);
  ok.put(4, 8);
  ok.align();
  for (const b of [1, 2, 3, 4, 5]) ok.put(b, 8);
  ok.put(3, 2); // ISLAST, ISLASTEMPTY
  assert.equal(decodeBrotli(ok.bytes()).length, 0);
});

// A minimal Brotli writer for streams no available encoder makes: one meta-block, one block type per category,
// NPOSTFIX = NDIRECT = 0, one tree each, and simple prefix codes (RFC 7932 sections 3.4, 9.2 and 9.3).
function bitWriter() {
  const out = [];
  let acc = 0,
    count = 0;
  const flush = () => {
    out.push(acc);
    acc = 0;
    count = 0;
  };
  return {
    put(value, bits) {
      for (let i = 0; i < bits; i++) {
        acc |= (Math.floor(value / 2 ** i) & 1) << count;
        if (++count === 8) flush();
      }
    },
    align() {
      if (count) flush();
    },
    bytes() {
      if (count) flush();
      return Uint8Array.from(out);
    },
  };
}
const INSERT = [0, 1, 2, 3, 4, 5, 6, 8, 10, 14, 18, 26, 34, 50, 66, 98, 130, 194, 322, 578, 1090, 2114, 6210, 22594];
const INSERT_BITS = [0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 12, 14, 24];
const COPY = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 18, 22, 30, 38, 54, 70, 102, 134, 198, 326, 582, 1094, 2118];
const COPY_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 24];
const lengthCode = (base, bits, n) => base.findLastIndex((b, i) => b <= n && n - b < 2 ** bits[i]);
// Cells of section 5 with an explicit distance, by [insert group][copy group].
const CELLS = [
  [2, 3, 6],
  [4, 5, 8],
  [7, 9, 10],
];
function distanceSymbol(backward) {
  for (let rest = 0; rest < 48; rest++) {
    const extra = 1 + (rest >> 1),
      offset = (2 + (rest & 1)) * 2 ** extra - 4;
    if (backward - 1 >= offset && backward - 1 < offset + 2 ** extra) return [16 + rest, extra, backward - 1 - offset];
  }
  throw new Error(`distance ${backward} out of range`);
}
/** `commands`: { literals, copy, backward, bytes } (bytes: output length of a dictionary word), the last literals only. */
function writeStream(commands, mode = 0) {
  const w = bitWriter(),
    length = commands.reduce((n, c) => n + c.literals.length + (c.copy ? (c.bytes ?? c.copy) : 0), 0);
  w.put(0, 1); // WBITS 16
  w.put(1, 1); // ISLAST
  w.put(0, 1); // ISLASTEMPTY
  w.put(0, 2); // four nibbles
  w.put(length - 1, 16);
  w.put(0, 3); // one block type per category
  w.put(0, 6); // NPOSTFIX, NDIRECT
  w.put(mode, 2);
  w.put(0, 2); // one literal tree, one distance tree
  const rows = commands.map((c) => {
    const insert = lengthCode(INSERT, INSERT_BITS, c.literals.length),
      copy = lengthCode(COPY, COPY_BITS, c.copy ?? 2),
      code = CELLS[insert >> 3][copy >> 3] * 64 + (insert & 7) * 8 + (copy & 7);
    return { c, insert, copy, code, distance: c.backward ? distanceSymbol(c.backward) : null };
  });
  const simple = (symbols, size) => {
    const used = [...new Set(symbols)];
    for (let s = 0; used.length !== 1 && used.length !== 2 && used.length < 4; s++) if (!used.includes(s)) used.push(s);
    if (used.length > 4) throw new Error('more than four symbols');
    w.put(1, 2);
    w.put(used.length - 1, 2);
    for (const s of used) w.put(s, 32 - Math.clz32(size - 1));
    if (used.length === 4) w.put(0, 1);
    const sorted = [...used].sort((a, b) => a - b),
      bits = used.length === 1 ? 0 : used.length === 2 ? 1 : 2;
    return (s) => {
      const code = sorted.indexOf(s);
      for (let i = bits - 1; i >= 0; i--) w.put((code >> i) & 1, 1);
    };
  };
  const literal = simple(
      commands.flatMap((c) => [...c.literals].map((ch) => ch.charCodeAt(0))),
      256,
    ),
    command = simple(
      rows.map((r) => r.code),
      704,
    ),
    distanceCodes = rows.filter((r) => r.distance).map((r) => r.distance[0]),
    distance = simple(distanceCodes.length ? distanceCodes : [16], 64);
  for (const { c, insert, copy, code, distance: d } of rows) {
    command(code);
    w.put(c.literals.length - INSERT[insert], INSERT_BITS[insert]);
    w.put((c.copy ?? 2) - COPY[copy], COPY_BITS[copy]);
    for (const ch of c.literals) literal(ch.charCodeAt(0));
    if (d) {
      distance(d[0]);
      w.put(d[2], d[1]);
    }
  }
  return w.bytes();
}
const text = (bytes) => Buffer.from(bytes).toString('latin1');

/** RFC 9841 section 5: one custom word list, one custom transform list, and a map over them and the built-ins. */
function sharedDictionary({ prefix = Buffer.alloc(0), context = null } = {}) {
  const out = [0x91, 0];
  let n = prefix.length;
  do {
    out.push((n & 127) | (n > 127 ? 128 : 0));
    n >>= 7;
  } while (n);
  out.push(...prefix, 1);
  const sizes = new Array(28).fill(0);
  sizes[5 - 4] = 1; // two words of length 5
  out.push(...sizes, ...Buffer.from('alphaomega'), 1);
  const strings = [1, 0x3c, 1, 0x3e, 0]; // "<", ">", ""
  out.push(strings.length, 0, ...strings, 4);
  out.push(2, 2, 0, 0, 1, 11, 2, 2, 22, 2, 2, 1); // identity, <FermentAll>, ShiftAll, OmitLast1
  out.push(0, 0, 0, 0, 1, 0, 0, 0); // parameters: ShiftAll by +1
  out.push(2, 0, 0, 1, 1); // the custom pair, then the built-in pair
  if (context) out.push(1, ...context);
  else out.push(0);
  return Uint8Array.from(out);
}

test('shared dictionaries: custom words, transforms, order and context (RFC 9841 sections 3 and 5)', () => {
  const dictionary = parseSharedDictionary(sharedDictionary());
  assert.deepEqual([dictionary.dictionaries, dictionary.contextual, dictionary.prefix.length], [2, false, 0]);
  // Static references just past the window: word_id = distance - (max distance + 1). The custom pair spans
  // 4 transforms x 2 words = 8 ids (id = transform * 2 + word); id 8 falls through to the built-in pair's id 0.
  const ref = (literals, id, pos, bytes = 5) => ({
    literals,
    copy: 5,
    backward: pos + literals.length + 1 + id,
    bytes,
  });
  const stream = writeStream([
    ref('b', 0, 0),
    ref('a', 3, 6, 7),
    ref('b', 4, 14),
    ref('a', 6, 20, 4),
    { literals: 'b' },
  ]);
  assert.equal(text(decodeBrotli(stream, { dictionary })), 'balphaa<OMEGA>bbmqibaalphb');
  const builtIn = writeStream([ref('b', 0, 0), { literals: 'a' }]),
    fallThrough = writeStream([ref('b', 8, 0), { literals: 'a' }]);
  assert.equal(text(decodeBrotli(fallThrough, { dictionary })), text(decodeBrotli(builtIn)));
  // A context map (literal context mode LSB6: context = previous byte & 63) puts the built-in pair first after 'a'.
  const context = new Array(64).fill(0);
  context['a'.charCodeAt(0) & 63] = 1;
  const contextual = parseSharedDictionary(sharedDictionary({ context }));
  assert.equal(contextual.contextual, true);
  const afterA = writeStream([ref('a', 0, 0), ref('b', 0, 6), { literals: 'b' }]);
  assert.equal(
    text(decodeBrotli(afterA, { dictionary: contextual })),
    'a' + text(decodeBrotli(builtIn)).slice(1, 6) + 'balphab',
  );
  // After 'a' the built-in pair spans 121 x 2^10 ids; the next id is the custom pair's first.
  const pastBuiltIn = writeStream([ref('a', 121 * 1024, 0), { literals: 'b' }]);
  assert.equal(text(decodeBrotli(pastBuiltIn, { dictionary: contextual })), 'aalphab');
  assert.throws(
    () => decodeBrotli(writeStream([ref('b', 8 + 121 * 1024, 0), { literals: 'a' }]), { dictionary }),
    (e) => e.code === 'failed' && /past every dictionary/.test(e.message),
  );
});

test('a shared dictionary LZ77 prefix sits just outside the window, and a copy runs on into it', () => {
  const prefix = Buffer.from('PREFIX'),
    dictionary = parseSharedDictionary(sharedDictionary({ prefix }));
  // dictionary_address = 6 + max distance - distance: distance 7 after one byte starts at 'P'; a copy of 9 from 'P'
  // reads PREFIX and then the window's first three bytes. Static ids shift by the prefix length.
  const stream = writeStream([
    { literals: 'x', copy: 4, backward: 1 + 6 },
    { literals: 'y', copy: 9, backward: 6 + 6 },
    { literals: 'z', copy: 5, backward: 16 + 1 + 6 },
    { literals: 'w' },
  ]);
  assert.equal(text(decodeBrotli(stream, { dictionary })), 'xPREFyPREFIXxPRzalphaw');
  // The raw-bytes form behaves the same for LZ77 references.
  const raw = writeStream([{ literals: 'x', copy: 4, backward: 7 }, { literals: 'w' }]);
  assert.equal(text(decodeBrotli(raw, { dictionary: prefix })), 'xPREFw');
});

test('ShiftFirst and ShiftAll move SCALARs by their ADDEND (RFC 9841 section 3.1.1)', () => {
  // A custom word list with two 5-byte words, "a\xc3\xa9bz" (a, U+00E9, b, z) and "AAAAA", and shift transforms.
  const build = (ops) => {
    const out = [0x91, 0, 0, 1];
    const sizes = new Array(28).fill(0);
    sizes[1] = 1;
    out.push(...sizes, 0x61, 0xc3, 0xa9, 0x62, 0x7a, 0x41, 0x41, 0x41, 0x41, 0x41, 1);
    out.push(1, 0, 0, ops.length);
    for (const [op] of ops) out.push(0, 0, op);
    for (const [, parameter] of ops) out.push(parameter & 255, parameter >> 8);
    out.push(1, 0, 0, 0);
    return parseSharedDictionary(Uint8Array.from(out));
  };
  const dictionary = build([
    [22, 1], // ShiftAll +1: a -> b, U+00E9 -> U+00EA, b -> c, z -> {
    [21, 1], // ShiftFirst +1: only the first SCALAR
    [22, 0xffff], // ShiftAll by -1 (0xffff + 0xff0000 wraps): a -> `, U+00E9 -> U+00E8
  ]);
  const word = (t) => [
    ...decodeBrotli(writeStream([{ literals: 'q', copy: 5, backward: 2 + t * 2 }, { literals: 'q' }]), { dictionary }),
  ];
  assert.deepEqual(word(0), [0x71, 0x62, 0xc3, 0xaa, 0x63, 0x7b, 0x71]);
  assert.deepEqual(word(1), [0x71, 0x62, 0xc3, 0xa9, 0x62, 0x7a, 0x71]);
  assert.deepEqual(word(2), [0x71, 0x60, 0xc3, 0xa8, 0x61, 0x79, 0x71]);
});

test('a malformed shared dictionary is refused with a coded error', () => {
  const good = sharedDictionary();
  assert.equal(parseSharedDictionary(good).dictionaries, 2);
  for (const [bad, why] of [
    [good.subarray(0, good.length - 1), /ends early/],
    [Uint8Array.from([...good, 0]), /bytes follow/],
    [Uint8Array.from([0x91, 1, ...good.subarray(2)]), /signature/],
    [Uint8Array.from([0x91, 0, 0, 65]), /over 64/],
  ])
    assert.throws(
      () => parseSharedDictionary(bad),
      (e) => e.code === 'failed' && why.test(e.message),
      String(why),
    );
  assert.throws(() => decodeBrotli(Uint8Array.of(6), { dictionary: { prefix: new Uint8Array(0) } }), TypeError);
});

test('large-window streams (RFC 9841 section 6) decode with largeWindow, and plain decoders refuse them', () => {
  // 17 MiB of noise then a copy of its first 64 KiB: the match lies past the 16 MiB RFC 7932 window.
  const noise = randomBytes(17 << 20),
    data = Buffer.concat([noise, noise.subarray(0, 1 << 16)]);
  const large = brotliCompressSync(data, {
    params: { [BROTLI_PARAM_LARGE_WINDOW]: 1, [BROTLI_PARAM_LGWIN]: 25, [BROTLI_PARAM_QUALITY]: 5 },
  });
  assert.ok(large.length < data.length - 60000, 'the encoder used the long match');
  assert.equal(
    createHash('sha1')
      .update(decodeBrotli(large, { largeWindow: true }))
      .digest('hex'),
    createHash('sha1').update(data).digest('hex'),
  );
  assert.throws(
    () => decodeBrotli(large),
    (e) => e.code === 'failed' && /largeWindow: true/.test(e.message),
  );
  for (const lgwin of [10, 16, 24, 30]) {
    const packed = brotliCompressSync(english, {
      params: { [BROTLI_PARAM_LARGE_WINDOW]: 1, [BROTLI_PARAM_LGWIN]: lgwin },
    });
    assert.deepEqual(Buffer.from(decodeBrotli(packed, { largeWindow: true })), english, `large window ${lgwin}`);
  }
});

test('raw dictionaries and dcb (RFC 9842) match the reference encoder', () => {
  const dictionary = Buffer.concat([english, randomBytes(2000)]),
    data = Buffer.concat([english.subarray(40), Buffer.from(' and more')]);
  for (const quality of [5, 9, 11]) {
    const packed = brotliCompressSync(data, {
      dictionary,
      params: { [BROTLI_PARAM_QUALITY]: quality, [BROTLI_PARAM_MODE]: BROTLI_MODE_TEXT },
    });
    assert.ok(packed.length < 64, `quality ${quality} used the dictionary`);
    assert.deepEqual(Buffer.from(decodeBrotli(packed, { dictionary })), data, `quality ${quality}`);
  }
  const body = brotliCompressSync(data, { dictionary }),
    dcb = Buffer.concat([
      Buffer.from([0xff, 0x44, 0x43, 0x42]),
      createHash('sha256').update(dictionary).digest(),
      body,
    ]);
  assert.deepEqual(Buffer.from(decodeDCB(dcb, dictionary)), data, 'dcb');
  assert.throws(
    () => decodeDCB(dcb, dictionary.subarray(1)),
    (e) => e.code === 'failed' && /SHA-256/.test(e.message),
  );
  assert.throws(
    () => decodeDCB(body, dictionary),
    (e) => e.code === 'failed' && /FF 44 43 42/.test(e.message),
  );
});

const collect = async (iterator) => {
  const parts = [];
  for await (const part of iterator) parts.push(part);
  return Buffer.concat(parts);
};
const split = (bytes, size) => {
  const out = [];
  for (let i = 0; i < bytes.length; i += size) out.push(bytes.subarray(i, i + size));
  return out;
};

test('decodeBrotliStream yields what decodeBrotli returns, from any chunking', async () => {
  const data = Buffer.concat([english, ints(60000), randomBytes(150000), english]),
    packed = pack(data, 9, 16);
  for (const size of [1, 3, 1000, 65536, packed.length]) {
    const got = await collect(decodeBrotliStream(split(packed, size)));
    assert.ok(got.equals(data), `chunks of ${size}`);
  }
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of split(packed, 4096)) controller.enqueue(chunk);
      controller.close();
    },
  });
  assert.ok((await collect(decodeBrotliStream(body))).equals(data), 'ReadableStream');
  async function* slow() {
    for (const chunk of split(packed, 777)) yield chunk;
  }
  assert.ok((await collect(decodeBrotliStream(slow()))).equals(data), 'async generator');
  // Large window, a raw dictionary and dcb stream too.
  const large = brotliCompressSync(english, { params: { [BROTLI_PARAM_LARGE_WINDOW]: 1, [BROTLI_PARAM_LGWIN]: 26 } });
  assert.ok((await collect(decodeBrotliStream(split(large, 5), { largeWindow: true }))).equals(english));
  const dictionary = english.subarray(0, 900),
    withDictionary = brotliCompressSync(english, { dictionary });
  assert.ok((await collect(decodeBrotliStream(split(withDictionary, 2), { dictionary }))).equals(english));
  const dcb = Buffer.concat([
    Buffer.from([0xff, 0x44, 0x43, 0x42]),
    createHash('sha256').update(dictionary).digest(),
    withDictionary,
  ]);
  assert.ok((await collect(decodeDCBStream(split(dcb, 7), dictionary))).equals(english));
});

test('decodeBrotliStream holds the window, not the whole output', async () => {
  // 48 MiB of zeros from a stream with a 64 KiB window: each meta-block is handed on and dropped.
  const data = Buffer.alloc(48 << 20),
    packed = pack(data, 5, 16),
    Original = globalThis.Uint8Array;
  let largest = 0,
    total = 0;
  globalThis.Uint8Array = new Proxy(Original, {
    construct(target, args, newTarget) {
      if (typeof args[0] === 'number') largest = Math.max(largest, args[0]);
      return Reflect.construct(target, args, newTarget);
    },
  });
  try {
    for await (const part of decodeBrotliStream(split(packed, 4096))) total += part.length;
  } finally {
    globalThis.Uint8Array = Original;
  }
  assert.equal(total, data.length);
  assert.ok(largest <= 40 << 20, `largest buffer ${largest} bytes`);
});

test('decodeBrotliStream: limits, a cut stream, bad chunks and abort end in named errors', async () => {
  const data = Buffer.concat([english, randomBytes(100000)]),
    packed = pack(data);
  await assert.rejects(
    collect(decodeBrotliStream(split(packed.subarray(0, packed.length >> 1), 100))),
    (e) => e.code === 'failed' && /ends early/.test(e.message),
  );
  await assert.rejects(
    collect(decodeBrotliStream([packed], { maxBytes: 1000 })),
    (e) => e.code === 'failed' && /maxBytes/.test(e.message),
  );
  await assert.rejects(collect(decodeBrotliStream(['text'])), TypeError);
  await assert.rejects(collect(decodeBrotliStream([packed], { maxBytes: NaN })), RangeError);
  const stop = new AbortController();
  stop.abort(new Error('stopped'));
  await assert.rejects(collect(decodeBrotliStream([packed], { signal: stop.signal })), /stopped/);
  const later = new AbortController();
  let pulled = 0;
  const pieces = split(packed, 1000);
  async function* source() {
    for (const chunk of pieces) {
      pulled++;
      if (pulled === 3) later.abort(new Error('stopped later'));
      yield chunk;
    }
  }
  await assert.rejects(collect(decodeBrotliStream(source(), { signal: later.signal })), /stopped later/);
  assert.ok(pulled < pieces.length, 'the source is not read after the abort');
});
