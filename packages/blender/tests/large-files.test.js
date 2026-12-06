import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readContainer, maxBytes } from '../dist/container.js';
import { writeMargo } from '../dist/write-container.js';
import { decodeMargo } from '../dist/index.js';

const fixture = async (name) => {
  const bytes = await readFile(new URL(`./fixtures/${name}`, import.meta.url));
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
};

test('a file above 256 MiB is written as version 2 and reads back', () => {
  const big = new Uint8Array(257 * 1024 * 1024);
  big[big.length - 1] = 7;
  const out = writeMargo(
      { a: 1 },
      [
        { type: 4, flags: 0, bytes: big },
        { type: 4, flags: 0, bytes: new Uint8Array(4) },
      ],
      0,
    ),
    view = new DataView(out.buffer);
  assert.equal(view.getUint32(4, true), 2);
  assert.equal(view.getUint32(8, true) + view.getUint32(28, true) * 2 ** 32, out.length);
  const container = readContainer(out, 0);
  assert.equal(container.sections.length, 3);
  assert.equal(container.sections[1].bytes.length, big.length);
  assert.equal(container.sections[1].bytes[big.length - 1], 7);
  assert.deepEqual(container.manifest, { a: 1 });
});

test('version 1 files keep reading, and small files are still written as version 1', async () => {
  const old = await fixture('triangle-uint16.margo');
  assert.equal(new DataView(old.buffer, old.byteOffset).getUint32(4, true), 1);
  assert.ok(decodeMargo(old).geometry.length > 0);
  const { sections, manifest } = readContainer(old, 0),
    again = writeMargo(
      manifest,
      sections.slice(1).map((s) => ({ type: s.type, flags: s.flags, bytes: s.bytes })),
      0,
    );
  assert.equal(new DataView(again.buffer).getUint32(4, true), 1);
  assert.equal(decodeMargo(again).geometry.length, decodeMargo(old).geometry.length);
});

test('a file past the 8 GiB bound is refused by name', () => {
  assert.equal(maxBytes, 2 ** 33);
  assert.throws(() => readContainer(new ArrayBuffer(48), 0), /64 bytes to 8 GiB/);
});

test('a JPEG image section is carried as JPEG and decodeMargo accepts it', async () => {
  const old = await fixture('triangle-uint16.margo'),
    { sections, manifest } = readContainer(old, 0),
    jpeg = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 0x11, 8, 0, 0x10, 0, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff,
      0xd9,
    ]);
  const imageSection = manifest.images[0].section,
    next = sections.slice(1).map((s, i) => ({
      type: s.type,
      flags: s.flags,
      bytes: i + 1 === imageSection ? jpeg : s.bytes,
    })),
    file = writeMargo({ ...manifest, images: [{ section: imageSection, mimeType: 'image/jpeg' }] }, next, 0),
    decoded = decodeMargo(file);
  assert.deepEqual([...decoded.images[0]], [...jpeg], 'JPEG bytes pass through unchanged');
  const bad = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xd9]);
  next[imageSection - 1].bytes = bad;
  assert.throws(
    () =>
      decodeMargo(writeMargo({ ...manifest, images: [{ section: imageSection, mimeType: 'image/jpeg' }] }, next, 0)),
    /JPEG/,
  );
});
