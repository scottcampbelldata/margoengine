import test from 'node:test';
import assert from 'node:assert/strict';
import { produceTakes } from '../tools/shot/produce-takes.mjs';

test('only a checked take is encoded and its encode overlaps the next render', async () => {
  const state = [];
  let encoders = 0;
  let nextRender;
  const nextStarted = new Promise((resolve) => {
    nextRender = resolve;
  });
  await produceTakes(['a', 'b', 'c'], {
    async render(id) {
      state.push('render ' + id);
      if (id === 'b') nextRender();
      if (id === 'c') throw Error('intersecting body');
    },
    async encode(id) {
      assert.equal(++encoders, 1);
      state.push('encode ' + id);
      if (id === 'a') await nextStarted;
      encoders--;
      if (id === 'b') throw Error('invalid pixels');
      return id + '.mp4';
    },
    report({ take, stage, error, output }) {
      state.push(take + ' ' + stage + ' ' + (error?.message ?? output));
    },
  });
  assert.deepEqual(state.slice(0, 3), ['render a', 'encode a', 'render b']);
  assert.ok(state.includes('a encode a.mp4'));
  assert.ok(state.includes('b encode invalid pixels'));
  assert.ok(state.includes('c render intersecting body'));
  assert.ok(!state.includes('encode c'));
});

test('a broken evidence writer propagates through the production lane', async () => {
  await assert.rejects(
    produceTakes([1, 2], {
      render() {},
      encode() {},
      report() {
        throw Error('failed record');
      },
    }),
    /failed record/,
  );
});
