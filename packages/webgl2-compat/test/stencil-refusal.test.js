import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stencilRefused } from './stencil-refusal.js';

// Regression (KB-FF-STENCIL1, 2026-11-29): on a WebGL2 with no WEBGL_stencil_texturing (Firefox 161) features-browser
// failed on the layer's documented refusal, and every case after msaaAspects went unrun.
const native = { errors: [], thrown: null, code: null, gl: 0 },
  refused = {
    errors: [],
    thrown:
      'MargoError: WebGL2 compatibility cannot do sampling a stencil aspect (this WebGL2 has no WEBGL_stencil_texturing)',
    code: 'unsupported',
    gl: 0,
  };

test('the coded refusal passes', () => stencilRefused(native, refused));

test('anything but the clean coded refusal fails', () => {
  for (const compat of [
    { ...refused, thrown: null, code: null },
    { ...refused, code: 'failed' },
    { ...refused, thrown: 'MargoError: WebGL2 compatibility cannot do something else' },
    { ...refused, errors: ['Draw: invalid'] },
    { ...refused, gl: 1282 },
  ])
    assert.throws(() => stencilRefused(native, compat), JSON.stringify(compat));
  assert.throws(() => stencilRefused({ ...native, thrown: 'Error: x' }, refused));
});

test('features-browser asks the browser and never excuses Chromium', () => {
  const check = readFileSync(new URL('./features-browser.mjs', import.meta.url), 'utf8');
  assert.match(check, /browserName !== 'chromium' &&/);
  assert.match(check, /getExtension\('WEBGL_stencil_texturing'\)/);
  assert.match(check, /stencilRefused\(native, compat\);/);
  assert.match(readFileSync(new URL('./features.html', import.meta.url), 'utf8'), /code = e\.code \?\? null;/);
});
