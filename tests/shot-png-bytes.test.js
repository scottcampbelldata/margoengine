// Regression (KB-FF-PNGDEBG1, 2026-11-30): Firefox's toBlob put a `deBG` chunk of changing bytes in each PNG, so a
// still and the full render's probe of the same pixels were different files.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { pngBytes } from '../tools/shot/png-bytes.mjs';

const chunk = (type, data) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, data, Buffer.alloc(4, 7)]);
};
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const png = (extra) =>
  Buffer.concat([
    signature,
    chunk('IHDR', Buffer.alloc(13, 1)),
    chunk('IDAT', Buffer.from('pixels')),
    ...extra,
    chunk('IEND', Buffer.alloc(0)),
  ]);

test('two encodes that differ only in deBG are written as the same bytes', () => {
  const first = pngBytes(png([chunk('deBG', Buffer.from('AAAAAAAA'))]).toString('base64'));
  const second = pngBytes(png([chunk('deBG', Buffer.from('BBBBBBBB'))]).toString('base64'));
  assert.deepEqual(first, second);
  assert.deepEqual(first, png([]));
});

test('every other chunk, and bytes that are no PNG, are kept as they came', () => {
  const other = png([chunk('tEXt', Buffer.from('a note'))]);
  assert.deepEqual(pngBytes(other.toString('base64')), other);
  assert.deepEqual(pngBytes(Buffer.from('not a png').toString('base64')), Buffer.from('not a png'));
});

test('the render writes every page PNG through it', () => {
  const render = readFileSync(new URL('../tools/shot/render.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(render, /Buffer\.from\((mask\.png|result\.png|contact), 'base64'\)/);
  assert.equal(render.match(/pngBytes\((mask\.png|result\.png|contact)\)/g).length, 4);
});
