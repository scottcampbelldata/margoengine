import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'vite';

// The Wasm files an app build of `code` emits, without their content hashes (an app build: library mode would inline the
// Wasm instead of emitting it).
async function emittedWasm(code) {
  const out = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, target: 'es2022', rollupOptions: { input: 'app', preserveEntrySignatures: 'strict' } },
    plugins: [
      { name: 'app', resolveId: (id) => (id === 'app' ? id : null), load: (id) => (id === 'app' ? code : null) },
    ],
  });
  return out.output
    .map((file) => file.fileName)
    .filter((file) => file.endsWith('.wasm'))
    .map((file) => file.replace(/^assets\//, '').replace(/-[\w-]{8}\.wasm$/, '.wasm'))
    .sort();
}

// Regression (KB-PHYS-TRACTIONWASM1): the wind traction phase was a dynamic import of the physics root
// (`WindForce.create`), so every app that stepped a world emitted its two Wasm files. It now sits behind its own entry.
test('the physics root emits no wind traction Wasm, and the wind-traction entry emits both', {
  timeout: 120000,
}, async () => {
  assert.deepEqual(await emittedWasm("export { Physics, WindForce } from '@margoengine/physics';"), []);
  assert.deepEqual(await emittedWasm("export { createWindForce } from '@margoengine/physics/wind-traction';"), [
    'wind-traction-kernel-shared.wasm',
    'wind-traction-kernel.wasm',
  ]);
});

test('createWindForce loads a native wind load on one and two threads that steps and counts its work', async () => {
  const { Physics, WindForce } = await import('@margoengine/physics');
  const { createWindForce } = await import('@margoengine/physics/wind-traction');
  assert.equal('create' in WindForce, false);
  await Physics.load();
  for (const threads of [1, 2]) {
    using physics = new Physics(null);
    physics.gravity = [0, 0, 0];
    const panel = physics.addBody(null, { colliders: { shape: 'box', halfExtents: [0.01, 0.4, 0.6], mass: 1 } });
    using wind = await createWindForce(physics, { velocity: [4, 0, 0], density: 1.2 }, { threads });
    assert.ok(wind instanceof WindForce);
    physics.step();
    assert.ok(panel.linearVelocity[0] > 0);
    assert.equal(wind.workCounts().probes, 13);
  }
});
