import assert from 'node:assert/strict';
import test from 'node:test';
import { createFrameUniform } from '../packages/shared/frame-uniform.js';

const device = (log, bindFails = false) => ({
  createBuffer: (d) => { const b = { d, destroyed: false, destroy() { this.destroyed = true; } }; log.push(b); return b; },
  createBindGroup: (d) => { if (bindFails) throw new Error('bind group refused'); return { d }; },
});
test('it gives the buffer and a one-binding group over it, which the caller owns', () => {
  const log = [], layout = {};
  const [buffer, group] = createFrameUniform(device(log), layout, 256, 0x48);
  assert.deepEqual(buffer.d, { size: 256, usage: 0x48 });
  assert.equal(buffer.destroyed, false);
  assert.deepEqual(group.d, { layout, entries: [{ binding: 0, resource: { buffer } }] });
});
test('a group that cannot be made destroys the buffer and rethrows, so nothing leaks', () => {
  const log = [];
  assert.throws(() => createFrameUniform(device(log, true), {}, 64, 0x48), { message: 'bind group refused' });
  assert.equal(log.length, 1);
  assert.equal(log[0].destroyed, true);
});
