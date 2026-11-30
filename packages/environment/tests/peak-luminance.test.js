// hdr-window carried this loop twice, in its page and in its author script, and check:demo-sources failed on the demo's
// line count: the peak of a linear image is the environment package's to compute.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { peakLuminance, parseEXR } from '../dist/loaders.js';

test('peakLuminance is the brightest Rec.709 luminance of an RGBA or RGB image, alpha left out', () => {
  const rgba = new Float32Array([1, 0, 0, 9, 0, 1, 0, 9, 0, 0, 1, 9, -2, 0, 0, 9]);
  assert.equal(peakLuminance({ width: 2, height: 2, data: rgba }), 0.7152);
  const rgb = new Float32Array([0.5, 0.5, 0.5, 2, 4, 8]);
  assert.equal(peakLuminance({ width: 2, height: 1, data: rgb }), 2 * 0.2126 + 4 * 0.7152 + 8 * 0.0722);
  assert.equal(peakLuminance({ width: 1, height: 1, data: new Float32Array(4) }), 0);
});

test('peakLuminance refuses floats that are not the image its size names', () => {
  for (const data of [new Float32Array(7), new Float32Array(8), new Float32Array(0)])
    assert.throws(
      () => peakLuminance({ width: 1, height: 1, data }),
      (error) => error.code === 'unsupported' && /RGB or RGBA/.test(error.message),
    );
});

test('peakLuminance of the gallery window EXR is the figure hdr-window ships', () => {
  const source = new URL('../../../demos/hdr-window/source/', import.meta.url);
  const image = parseEXR(readFileSync(new URL('atrium.exr', source)));
  const { peak } = JSON.parse(readFileSync(new URL('atrium-stats.json', source), 'utf8'));
  assert.equal(peakLuminance(image), peak);
});
