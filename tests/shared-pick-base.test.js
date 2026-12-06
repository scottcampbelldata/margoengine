import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.GPUBufferUsage ??= { UNIFORM: 64, COPY_DST: 8 };
const { beginPickPass, ensurePickBase } = await import('../packages/shared/pick-base.js');

const device = () => {
  const log = [];
  return { log, createBuffer: (d) => { const b = { size: d.size, d, destroyed: false, destroy() { this.destroyed = true; } }; log.push(['buffer', d]); return b; }, createBindGroup: (d) => { log.push(['group', d]); return { d }; } };
};

test('the first call makes a buffer of twice what was asked and a group over its first 16 bytes', () => {
  const d = device(), state = { baseLayout: 'layout' };
  ensurePickBase(d, state, 256);
  assert.equal(state.base.size, 512);
  assert.deepEqual(state.base.d.usage, 64 | 8);
  assert.deepEqual(state.baseGroup.d, { layout: 'layout', entries: [{ binding: 0, resource: { buffer: state.base, size: 16 } }] });
});

test('a buffer that is big enough is kept; a bigger need destroys the old one and rebinds the group', () => {
  const d = device(), state = { baseLayout: 'l' };
  ensurePickBase(d, state, 100);
  const first = state.base, group = state.baseGroup;
  ensurePickBase(d, state, 200);
  assert.equal(state.base, first, '200 fits in the 200 made');
  assert.equal(state.baseGroup, group);
  ensurePickBase(d, state, 201);
  assert.equal(first.destroyed, true);
  assert.notEqual(state.base, first);
  assert.equal(state.base.size, 402);
  assert.equal(state.baseGroup.d.entries[0].resource.buffer, state.base);
});

test('the pick pass loads the tile the meshes drew and keeps both colour and depth, with the frame at group 0', () => {
  const calls = [], pass = { setBindGroup: (...a) => calls.push(a) };
  const context = { encoder: { beginRenderPass: (d) => { calls.push(['begin', d]); return pass; } }, color: 'c', depth: 'z' };
  assert.equal(beginPickPass(context, 'frame'), pass);
  assert.deepEqual(calls[0][1], {
    colorAttachments: [{ view: 'c', loadOp: 'load', storeOp: 'store' }],
    depthStencilAttachment: { view: 'z', depthLoadOp: 'load', depthStoreOp: 'store' },
  });
  assert.deepEqual(calls[1], [0, 'frame']);
});
