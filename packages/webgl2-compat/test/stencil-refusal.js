// What features-browser.mjs holds `msaaAspects` to on a WebGL2 with no WEBGL_stencil_texturing: native WebGPU draws,
// and the layer refuses the stencil sampling with its coded error and leaves no GL or validation error behind.
import assert from 'node:assert/strict';

/** `native` and `compat` are the page's results of the case: `{ errors, thrown, code, gl }`. */
export function stencilRefused(native, compat) {
  assert.equal(native.thrown, null, 'msaaAspects (native) threw');
  assert.deepEqual(native.errors, [], 'msaaAspects (native) validation errors');
  assert.equal(compat.code, 'unsupported', `msaaAspects (compat): not the coded refusal: ${compat.thrown}`);
  assert.match(
    compat.thrown,
    /sampling a stencil aspect \(this WebGL2 has no WEBGL_stencil_texturing\)/,
    'msaaAspects (compat): the refusal names the missing extension',
  );
  assert.deepEqual(compat.errors, [], 'msaaAspects (compat) validation errors');
  assert.equal(compat.gl, 0, 'msaaAspects (compat) GL error');
}
