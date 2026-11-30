// KB-FF-CONSTLET1: a standard material without maps turns each texture read into a constant, and a constant composite
// held in a `let` and read by component fails the pipeline in Firefox when the module declares overrides.
import assert from 'node:assert/strict';
import test from 'node:test';
import { wgslConstLetReads } from '../../../scripts/support/wgsl-guard.js';
import { factorPhysicalShader, pbrShader, physicalShader } from '../../gltf/src/shader.ts';
import { constantReads } from '../../gltf/src/vertex-inputs.ts';
import { Material } from '../dist/index.js';

test('the shader of a material without maps holds no constant composite in a let read by component', () => {
  const code = new Material().shader(pbrShader, 2);
  // The renderer's modules declare overrides, where Firefox's limit applies.
  assert.deepEqual(wgslConstLetReads(`override MODE:u32=0u;\n${code}`), []);
  assert.match(code, /const mr=vec4f\(1\);/);
});

test('a physical material without maps (the eruption film ground) holds no constant let read by component (KB-WEATHER-ERUPTIONCONSTLET1)', () => {
  const material = new Material({ color: [1, 1, 1, 1], roughness: 0.93, diffuseRoughness: 0.65 }),
    code = material.shader(physicalShader(), 2);
  assert.match(code, /margoPhysicalMaps/, 'drawn by the physical-maps shader');
  assert.deepEqual(wgslConstLetReads(`override MODE:u32=0u;\n${code}`), []);
  assert.match(code, /const mr=vec4f\(1\);/);
});

test("gltf/pbr's own missing normal maps compile with no constant let read by component (KB-FF-CONSTLET5)", () => {
  const source = factorPhysicalShader();
  assert.notDeepEqual(wgslConstLetReads('override MODE:u32=0u;\n' + source), []);
  assert.deepEqual(wgslConstLetReads('override MODE:u32=0u;\n' + constantReads(source)), []);
  assert.match(constantReads(source), /const cm=vec4f\(0\.5,0\.5,1,1\)\.xyz\*2-1;/);
});
