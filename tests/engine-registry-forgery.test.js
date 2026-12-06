// The contact registries and frame verifiers are fixed on globalThis by their packages at load (@margoengine/math/registry),
// and the frame check calls its own references to the package verifiers (tools/shot/physical-frame.mjs). Planted
// defects: film code redefining the verifier, a registry pre-seeded before the package loads, and a verifier global
// that is not the package's own function.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { checkPhysicalFrame } from '../tools/shot/physical-frame.mjs';

const root = new URL('../', import.meta.url);
function run(source) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
  });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.signal, null);
  return result;
}

test('film code cannot replace the installed scene verifier', () => {
  const { status, stdout, stderr } = run(`
    const { verifyGLTFSceneContacts } = await import('@margoengine/gltf/physics');
    const key = Symbol.for('margoengine.verify-scene-contacts.v1');
    const forged = () => 1;
    let refused = 0;
    try { globalThis[key] = forged; } catch (e) { if (e instanceof TypeError) refused++; }
    try { Object.defineProperty(globalThis, key, { value: forged }); } catch (e) { if (e instanceof TypeError) refused++; }
    try { delete globalThis[key]; if (!(key in globalThis)) refused = -9; } catch (e) { if (e instanceof TypeError) refused++; }
    console.log(refused, globalThis[key] === verifyGLTFSceneContacts, Object.isFrozen(verifyGLTFSceneContacts));`);
  assert.equal(status, 0, stderr);
  assert.equal(stdout.trim(), '3 true true');
});

for (const [name, seed] of [
  [
    'a writable forged verifier',
    `Object.defineProperty(globalThis, Symbol.for('margoengine.verify-scene-contacts.v1'), { value: () => 1, writable: true })`,
  ],
  [
    'a locked forged verifier',
    `Object.defineProperty(globalThis, Symbol.for('margoengine.verify-scene-contacts.v1'), { value: () => 1 })`,
  ],
  [
    'a forged registry object',
    `Object.defineProperty(globalThis, Symbol.for('margoengine.model-collision-surfaces.v2'), { value: { get: () => [], has: () => true, set() {} } })`,
  ],
  ['a writable WeakMap registry', `globalThis[Symbol.for('margoengine.mesh-sources.v1')] = new WeakMap()`],
  // Film code that ran first and kept its own handle on a locked, genuine WeakMap.
  [
    'a locked WeakMap registry defined first',
    `Object.defineProperty(globalThis, Symbol.for('margoengine.mesh-sources.v1'), { value: new WeakMap() })`,
  ],
  [
    'a locked ground-claim registry defined first',
    `Object.defineProperty(globalThis, Symbol.for('margoengine.ground-claims.v1'), { value: new WeakMap() })`,
  ],
  [
    'a forged terrain registry',
    `Object.defineProperty(globalThis, Symbol.for('margoengine.scene-terrain-contacts.v1'), { value: Object.assign(new WeakMap(), { get: () => ({}) }) })`,
  ],
]) {
  test('a package refuses to load over ' + name, () => {
    const { status, stderr } = run(
      `${seed};\nawait import('@margoengine/gltf/physics'); await import('@margoengine/terrain/contact');`,
    );
    assert.notEqual(status, 0);
    assert.match(stderr, /Forged engine (registry|verifier) margoengine\./);
  });
}

test('the frame check runs its own package reference and refuses any other installed verifier', () => {
  const engine = { store: { hidden: [], parents: [] }, scene: { meshes: new Map() } };
  const own = () => 7;
  assert.throws(
    () => checkPhysicalFrame(engine, undefined, 0, false, { scene: own }),
    /Missing solver boundary verifier/,
  );
  Object.defineProperty(globalThis, Symbol.for('margoengine.verify-scene-contacts.v1'), { value: () => 1 });
  assert.throws(
    () => checkPhysicalFrame(engine, undefined, 0, false, { scene: own }),
    /verify-scene-contacts verifier is not its package's own/,
  );
  assert.throws(
    () => checkPhysicalFrame(engine),
    /Missing the package reference for the verify-scene-contacts verifier/,
  );
});
