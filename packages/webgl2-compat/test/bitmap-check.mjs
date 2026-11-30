// What features-browser.mjs holds the premultiplied cases of features.html's bitmapCopies to on native Firefox, whose
// own copy truncates colour x alpha (docs/known-bugs.md KB-FF-PREMULTRUNC1). The reference is the same GPU's own
// conversion of the f32 product: a native WebGPU draw of straight colour x alpha into the destination format, with no
// external image copy. The layer must equal it byte for byte. Direct3D 11.3 Functional Specification, section 3.2.3.6
// "FLOAT -> UNORM" (https://microsoft.github.io/DirectX-Specs/d3d/archive/D3D11_3_FunctionalSpec.htm): round to
// nearest, with 0.6 of a step permitted, so only a value within 0.1 of a half may go either way; every other byte of the
// reference is checked here against the rounded value computed in float64.
import assert from 'node:assert/strict';
import { HEIGHT, WIDTH, bitmapSource } from './bitmap-source.mjs';

/**
 * Checks a reference's whole, unflipped rgba8unorm copy (8 texels wide, the source at 1, 2) against float64: the number
 * of its bytes held to the one rounded value. The rest lie within 0.1 of a half and must be one of the two neighbours.
 */
export function checkRounded(bytes) {
  const source = bitmapSource();
  let held = 0;
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const from = (y * WIDTH + x) * 4,
        to = ((y + 2) * 8 + x + 1) * 4,
        alpha = source[from + 3];
      for (let c = 0; c < 4; c++) {
        const exact = c < 3 ? (source[from + c] * alpha) / 255 : alpha,
          got = bytes[to + c],
          what = `premultiplied reference at ${x}, ${y}, channel ${c}: ${got} for ${exact}`;
        if (Math.abs(exact - Math.floor(exact) - 0.5) > 0.1) {
          assert.equal(got, Math.round(exact), what);
          held++;
        } else assert.ok(got === Math.floor(exact) || got === Math.ceil(exact), what);
      }
    }
  return held;
}

/**
 * The bytes the layer must equal (`want`: the reference for the premultiplied cases, native for the rest) and how far
 * native's own copy is from the reference: `differ` bytes, `lower` of them below it.
 */
export function bitmapExpected(native, reference) {
  const keys = Object.keys(native).filter((k) => k.endsWith('/premultiplied'));
  assert.deepEqual(Object.keys(reference).sort(), keys.sort(), 'the reference holds each premultiplied case');
  let differ = 0,
    lower = 0;
  for (const key of keys) {
    assert.equal(reference[key].length, native[key].length, `${key}: reference length`);
    reference[key].forEach((v, i) => {
      if (native[key][i] === v) return;
      differ++;
      if (native[key][i] < v) lower++;
    });
  }
  return { want: { ...native, ...reference }, differ, lower };
}
