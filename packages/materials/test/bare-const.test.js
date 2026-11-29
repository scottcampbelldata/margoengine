// KB-FF-CONSTLET1: a standard material without maps turns each texture read into a constant, and a constant composite
// held in a `let` and read by component fails the pipeline in Firefox when the module declares overrides.
import assert from 'node:assert/strict';
import test from 'node:test';
import { wgslConstLetReads } from '../../../scripts/support/wgsl-guard.js';
import { pbrShader } from '../../gltf/src/shader.ts';
import { Material } from '../dist/index.js';

test('the shader of a material without maps holds no constant composite in a let read by component', () => {
  const code = new Material().shader(pbrShader, 2);
  // The renderer's modules declare overrides, where Firefox's limit applies.
  assert.deepEqual(wgslConstLetReads(`override MODE:u32=0u;\n${code}`), []);
  assert.match(code, /const mr=vec4f\(1\);/);
});
