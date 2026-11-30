// Regression (KB-FF-CONSTLET1, 2026-11-29): in a module that declares an `override`, Firefox 161 fails the pipeline
// ("Pipeline constant error ... Function [n] 'direct_light' is invalid") when a `let` holds a constant composite and
// is read by component. voxel's direct_light wrote `let dielectricF0=vec3f(0.04)` and the shared BRDF reads
// `dielectricF0.r`, so every voxel pipeline failed in Firefox (shadows light-function, vsm, virtual-custom). Each case
// below was built in native Firefox 161.0: the flagged ones fail there, the others build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { watchWgsl, wgslConstLetReads, wgslGuard } from '../scripts/support/wgsl-guard.js';

const shader = (body, header = 'override MODE:u32=0u;\nconst K=vec3f(0.04);\nstruct S {a:vec4f,r:f32}') =>
  `${header}\nfn f(n:vec3f)->vec3f {\n let nl=n.x;\n ${body}\n}\n@fragment fn main()->@location(0) vec4f {return vec4f(f(vec3f(1)),f32(MODE));}`;
const names = (code) => wgslConstLetReads(code).map((r) => r.name);

test('a let holding a constant composite read by component is flagged in a module with overrides', () => {
  for (const body of [
    'let x=vec3f(0.04);return vec3f(x.r);',
    'let x=vec3f(0.04);return vec3f(x.x);',
    'let x=vec3f(0.04);return vec3f(x[0]);',
    'let x=vec3f(0.04);return vec3f(x.r*nl);',
    'let x=vec2f(0.04,1.0);return vec3f(x.y);',
    'let x=S(vec4f(1.0),0.5);return vec3f(x.r);',
    'let x=-vec3f(0.04);return vec3f(x.r);',
    'let x=vec4f(vec3f(0.04),1.0);return vec3f(x.w);',
    'let x=array<f32,2>(1.0,2.0);return vec3f(x[1]);',
    'let x=vec3f(0,0,0);return vec3f(x.x);',
    'let x=vec3f(1);return vec3f(x.x);',
    'let x=vec3f(0.04)*2.0;return vec3f(x.r);',
    'let x=vec3f(f32(MODE));return vec3f(x.r);',
    'let x:vec3f=vec3f(1e-3);return vec3f(x.r);',
    // KB-FF-CONSTLET4: computed or swizzled from a constant, and a local constant under another name.
    'const c=vec3f(0.5);let x=c.xy*1.0;return vec3f(x.x);',
    'const c=vec3f(0.5);let x=c*2.0;return vec3f(x.x);',
    'const c=vec3f(0.5);let x=c.xy;return vec3f(x.x);',
    'const c=vec3f(0.5);let x=c;return vec3f(x.x);',
    'const c=vec3f(0.5);let x=vec2f(c.x,1.0);return vec3f(x.y);',
    'let x=K.xy;return vec3f(x.x);',
    'let x=K*1.0;return vec3f(x.x);',
    'let x=vec4f(0.04).rgb;return vec3f(x.r);',
  ])
    assert.deepEqual(names(shader(body)), ['x'], body);
});

test('const, inline literals, module consts, runtime values and whole-vector use are not flagged', () => {
  for (const body of [
    'const x=vec3f(0.04);return vec3f(x.r);',
    'return vec3f(vec3f(0.04).r);',
    'return vec3f(K.r);',
    'let x=K;return vec3f(x.r);',
    'let x=0.04;return vec3f(x);',
    'let x=vec3f(nl);return vec3f(x.r);',
    'let x=vec3f(0.04);return x*nl;',
    'let x=vec3f(0.04);return vec3f(n.x);',
    'let x=vec4f(0.5);return x.rgb*nl;',
    'let x=vec4f(1.0,0.5,0.25,1.0);return vec3f(x.xy,nl);',
    'let p=array<vec3f,2>(vec3f(1.0),vec3f(2.0));return p[u32(nl)];',
    'let l=vec4f(0);return vec3f(l.a);',
    'let l=vec4f(0.0);return vec3f(l.a);',
    'let l=vec3f();return vec3f(l.x);',
    'const c=vec3f(0.5);const x=c.xy*1.0;return vec3f(x.x);',
    'const c=vec3f(0.5);let x=c.xy*nl;return vec3f(x.x);',
    'const c=vec3f(0.5);let x=c.x;return vec3f(x);',
    'const c=vec3f(0.5);let x=c.xy*1.0;return vec3f(x*nl,0.0);',
  ])
    assert.deepEqual(names(shader(body)), [], body);
  assert.deepEqual(names(shader('let x=vec3f(0.04);return vec3f(x.r);', '')), [], 'no override: Firefox builds it');
  assert.deepEqual(
    names(shader('// let x=vec3f(0.04); x.r\n /* override Q:u32; */ return n;', '')),
    [],
    'comments are not read',
  );
  assert.deepEqual(wgslConstLetReads(shader('let x=vec3f(0.04);return vec3f(x.r);')), [{ name: 'x', line: 6 }]);
});

test('the WGSL guard reports a constant let read in any module a browser check creates as an error', async () => {
  const lines = [],
    original = { debug: console.debug, error: console.error };
  console.debug = (text) => lines.push(text);
  console.error = (text) => lines.push(text);
  globalThis.GPUDevice = class {
    createShaderModule() {
      return { getCompilationInfo: async () => ({ messages: [] }) };
    }
  };
  try {
    wgslGuard();
    const device = new GPUDevice();
    device.createShaderModule({ code: shader('let x=vec3f(0.04);return vec3f(x.r);'), label: 'voxel' });
    device.createShaderModule({ code: shader('const x=vec3f(0.04);return vec3f(x.r);'), label: 'fine' });
    await Promise.all(globalThis.__margoWgslReports);
  } finally {
    Object.assign(console, original);
    delete globalThis.GPUDevice;
    delete globalThis.__margoWgslReports;
    delete globalThis.__margoWgslPending;
  }
  const listeners = [],
    watched = watchWgsl({ on: (_event, listener) => listeners.push(listener) });
  for (const text of lines) for (const listener of listeners) listener({ text: () => text });
  assert.equal(watched.errors.length, 1);
  assert.match(watched.errors[0], /^voxel 6:1 let 'x' holds a constant composite .*KB-FF-CONSTLET1/);
});
