// A film that seeds a locked WeakMap on the mesh-source slot before any package loads, with no source writer in the
// page, must not reach the contact check: the scene verifier reads every slot through @margoengine/math/registry, which
// refuses a slot it did not define. (The stage root reads the slot without the registry, for bounds and draws only,
// through packages/shared/mesh-triangles.js; it verifies nothing.) Runs in its own process so the seeded slot is first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const script = (entry) => `
const slot = new WeakMap();
Object.defineProperty(globalThis, Symbol.for('margoengine.mesh-sources.v1'), { value: slot });
const mesh = { id: 0, name: 'Forged', check() {}, matrix: new Float32Array(16) };
slot.set(mesh, { model: { disposed: false }, primitives: [] });
try {
  const { verifyGLTFSceneContacts } = await import(${JSON.stringify(entry)});
  verifyGLTFSceneContacts({ scene: { meshes: new Map([[0, mesh]]) }, store: { hidden: [false], parents: [-1], tick() {} } });
  console.log('ACCEPTED');
} catch (error) {
  console.log('REFUSED ' + error.message);
}`;

// The verifier module itself (no source writer bundled with it) and the published entry.
for (const entry of [pathToFileURL('packages/shared/scene-contacts.js').href, '@margoengine/gltf/physics'])
  test(
    'a pre-seeded mesh-source slot with no writer loaded is refused by the scene verifier: ' + entry.split('/').pop(),
    () => {
      const run = spawnSync(process.execPath, ['--input-type=module', '-e', script(entry)], {
        encoding: 'utf8',
        timeout: 60_000,
      });
      assert.equal(run.error, undefined);
      assert.equal(run.signal, null);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout.trim(), /^REFUSED Forged engine registry margoengine\.mesh-sources\.v1$/);
    },
  );
