// The shot tool's light images (LIGHT_AOVS, KB-LOOK-TV-HAZEBOUNCE1): `radiance` is read as luminance floats, area
// filtered to the frame's size as the frame's own resolve mixes light, never clamped at 1 and never the footprint's max.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resampleLight, resampleNearness } from '../tools/shot/pixels.js';
import { LIGHT_AOVS } from '../tools/shot/shot-file.mjs';

test('a light image is the area mean of each footprint, values above 1 kept (KB-LOOK-TV-HAZEBOUNCE1)', () => {
  // 4 x 2 to 2 x 1: each output pixel the mean of a 2 x 2 block.
  const value = Float32Array.from([0, 4, 1, 1, 2, 6, 3, 3]),
    out = resampleLight({ value, width: 4, height: 2, outWidth: 2, outHeight: 1 });
  assert.deepEqual([...out], [3, 2]);
  // The nearness filter takes the largest, which would read a bright sky pixel as the ground's light.
  assert.deepEqual([...resampleNearness({ value, width: 4, height: 2, outWidth: 2, outHeight: 1 })], [6, 3]);
  assert.equal(resampleLight({ value, width: 4, height: 2, outWidth: 4, outHeight: 2 }), value);
});

test('radiance is the one light image, and every timber-valley shot asks for it', async () => {
  assert.deepEqual([...LIGHT_AOVS], ['radiance']);
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../tools/shot/shots/', import.meta.url);
  const shots = readdirSync(dir).filter((name) => name.startsWith('timber-valley-'));
  assert.ok(shots.length >= 8);
  for (const name of shots)
    assert.ok(JSON.parse(readFileSync(new URL(name, dir), 'utf8')).shot.aovs.includes('radiance'), name);
});
