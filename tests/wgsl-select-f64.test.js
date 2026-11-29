// Regression (KB-FF-SELECTF64, 2026-11-29): Firefox 161 writes a float builtin of a select of constants with a runtime
// condition as a 64-bit intrinsic in its HLSL, which DXC refuses ("DXIL intrinsic overload must be valid"), so every
// pipeline with Water failed there: its surface shader wrote `sqrt(select(0.25,0.75,(k&1u)==1u))`.
// scripts/support/wgsl-guard.js flags the form in every module a browser check makes and scripts/check-wgsl.mjs in
// every built source. The cases are the ones measured in native Firefox 161.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { wgslConstSelectMath } from '../scripts/support/wgsl-guard.js';

const flagged = (body) => wgslConstSelectMath(`fn f(u:vec4f)->f32{${body}}`).map((c) => c.name);

test('a float builtin of constants and a select with a runtime condition is flagged', () => {
  for (const [body, name] of [
    ['return sqrt(select(0.25,0.75,u.x>0.5));', 'sqrt'],
    ['return cos(select(0.25f,0.75f,u.x>0.5));', 'cos'],
    ['return exp(select(0.25,0.75f,u.x>0.5));', 'exp'],
    ['return sqrt(1.0+select(0.25,0.75,u.x>0.5));', 'sqrt'],
    ['return sqrt(2.0*select(0.25,0.75,u.x>0.5))*u.y;', 'sqrt'],
    ['return sqrt(select(select(0.1,0.2,u.y>0.0),0.75,u.x>0.5));', 'sqrt'],
    ['return length(select(vec3(0.25),vec3(0.75),u.x>0.5));', 'length'],
    ['return fract(select(f32(0.25),0.75,u.x>0.5));', 'fract'],
  ])
    assert.deepEqual(flagged(body), [name], body);
  assert.deepEqual(wgslConstSelectMath('const K=2.0;\nfn f(u:vec4f)->f32{\nreturn log2(K*select(1.0,2.0,u.x>0.0));}'), [
    { name: 'log2', line: 3 },
  ]);
});

test('the forms Firefox builds are not flagged', () => {
  for (const body of [
    'let up=select(0.25,0.75,u.x>0.5);return sqrt(up);',
    'return sqrt(select(0.25,u.y,u.x>0.5));',
    'return sqrt(u.y+select(0.25,0.75,u.x>0.5));',
    'return exp(-u.z/select(25.0,4.0,u.x>u.y));',
    'return abs(select(0.25,0.75,u.x>0.5))+pow(select(0.25,0.75,u.x>0.5),2.0)+min(select(0.25,0.75,u.x>0.5),u.y);',
    'return length(normalize(cross(u.xyz,select(vec3f(1,0,0),vec3f(0,1,0),abs(u.x)>0.9))));',
    'return sqrt(u.x)*select(-1.0,1.0,u.y>0.0);',
    '// sqrt(select(0.25,0.75,u.x>0.5))\nreturn 0.0;',
  ])
    assert.deepEqual(flagged(body), [], body);
});

test("water's shader source holds no such call", () => {
  const source = readFileSync(new URL('../packages/water/src/index.ts', import.meta.url), 'utf8');
  assert.deepEqual(wgslConstSelectMath(source), []);
});

test('check-wgsl runs the check on every built source', () => {
  const source = readFileSync(new URL('../scripts/check-wgsl.mjs', import.meta.url), 'utf8');
  assert.match(source, /for \(const call of wgslConstSelectMath\(code\)\)/);
});
