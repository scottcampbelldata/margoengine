// Regression (KB-FF-MINUS1, 2026-11-29): Firefox 161's WGSL front end takes every `--` as the decrement token, so
// `log2(x)--12.0` (tonemap's sampled curve, `-${LOW}.0` with LOW = -12) failed to parse there ("expected `)`, found
// \"--\"") although WGSL tokenizes in context (section 3.1) and reads it as a minus before a negation, as Chromium and
// the WebGL2 layer do. Measured in native Firefox 161.0: `x--12.0` and `--x` fail; `x- -12.0`, `x-(-12.0)`, `x+12.0`,
// `i--;` and a for update `j--)` build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { watchWgsl, wgslGuard, wgslMinusMinus } from '../scripts/support/wgsl-guard.js';

const lines = (code) => wgslMinusMinus(code).map((m) => m.line);

test('a -- outside a decrement statement is flagged, as Firefox fails it', () => {
  assert.deepEqual(lines('fn f(x:f32)->f32 { return x--12.0; }'), [1]);
  assert.deepEqual(lines('fn f(x:f32)->f32 {\n return --x;\n}'), [2]);
  assert.deepEqual(lines('fn f(x:f32)->f32 { return clamp((log2(x)--12.0)/20.0,0.0,1.0); }'), [1]);
});

test('decrements, spaced or bracketed negation and comments are not flagged', () => {
  for (const code of [
    'fn f(x:f32)->f32 { return x- -12.0; }',
    'fn f(x:f32)->f32 { return x-(-12.0); }',
    'fn f(x:f32)->f32 { return x+12.0; }',
    'fn f()->i32 { var i=3; i--; i -- ; for(var j=0;j<2;j--){} for(var k=0;k<2;k -- ){} return i; }',
    'fn f(x:f32)->f32 { // x--12.0\n /* --x */ return x; }',
  ])
    assert.deepEqual(lines(code), [], code);
});

test('the WGSL guard reports a -- outside a decrement in any module a browser check creates as an error', async () => {
  const logged = [],
    original = { debug: console.debug, error: console.error };
  console.debug = (text) => logged.push(text);
  console.error = (text) => logged.push(text);
  globalThis.GPUDevice = class {
    createShaderModule() {
      return { getCompilationInfo: async () => ({ messages: [] }) };
    }
  };
  try {
    wgslGuard();
    const device = new GPUDevice();
    device.createShaderModule({ code: 'fn f(x:f32)->f32 { return x--12.0; }', label: 'tonemap' });
    device.createShaderModule({ code: 'fn f(x:f32)->f32 { return x+12.0; }', label: 'fine' });
    await Promise.all(globalThis.__margoWgslReports);
  } finally {
    Object.assign(console, original);
    delete globalThis.GPUDevice;
    delete globalThis.__margoWgslReports;
    delete globalThis.__margoWgslPending;
  }
  const listeners = [],
    watched = watchWgsl({ on: (_event, listener) => listeners.push(listener) });
  for (const text of logged) for (const listener of listeners) listener({ text: () => text });
  assert.equal(watched.errors.length, 1);
  assert.match(watched.errors[0], /^tonemap 1:1 '--' outside a decrement.*KB-FF-MINUS1/);
});
