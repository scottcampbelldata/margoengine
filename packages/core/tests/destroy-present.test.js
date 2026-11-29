// KB-FF-DESTROYPRESENT1 (2026-11-29): Firefox 161 stops every requestAnimationFrame of the page for good once a canvas
// presents two frames from a destroyed device, and it resolves device.lost frames after destroy(). Core stopped
// drawing only when device.lost resolved, so a device destroyed through engine.gpu (the wrapper check's simulated
// loss) went on presenting for those frames and the page froze (modern:test:wrapper hung on Firefox).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../dist/index.js';
import { install, settle } from './fake-gpu.js';

test('a device destroyed through engine.gpu presents no frame before device.lost resolves, then the engine restores', async () => {
  const gpu = install();
  gpu.lateLoss = true;
  try {
    const engine = await Engine.create(gpu.canvas, { capacity: 8 });
    engine.render();
    assert.equal(gpu.presents, 1, 'a healthy device presents');
    const destroyed = engine.gpu;
    destroyed.destroy();
    engine.render();
    engine.render();
    assert.equal(gpu.presents, 1, 'no frame presents on the destroyed device while device.lost is pending');
    gpu.devices[0].lose('destroyed');
    await settle();
    assert.notEqual(engine.gpu, destroyed, 'the loss restores a new device');
    engine.render();
    assert.equal(gpu.presents, 2, 'the restored device presents');
    engine.dispose();
  } finally {
    gpu.uninstall();
  }
});
