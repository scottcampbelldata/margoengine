// KB-SHOT-RELAUNCH1: a render on the dev PC over SSH (Windows session 0) now and then got a browser with no WebGPU
// adapter, and a page whose GPU device was lost mid-render went on drawing black or half-drawn frames. A lost device now
// stops the frame step with gpu-device-lost, and the render goes on in a new browser from its saved progress
// (withRelaunch), for that and for no-webgpu-adapter, a bounded number of times; any other failure stands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { relaunchCode, shotStep, withRelaunch } from '../tools/shot/render.mjs';

const adapterless = () => Object.assign(new Error('no-webgpu-adapter (windows-session-0): no adapter'), { code: 'no-webgpu-adapter' });

test('relaunchCode names the failures a new browser recovers from, and nothing else', () => {
  assert.equal(relaunchCode(adapterless()), 'no-webgpu-adapter');
  assert.equal(relaunchCode(new Error('page.evaluate: Error: gpu-device-lost: the device was lost')), 'gpu-device-lost');
  assert.equal(relaunchCode(new Error('the canvas is 10 x 10')), null);
  assert.equal(relaunchCode(undefined), null);
});

test('withRelaunch closes the browser and runs again after a coded failure, up to its limit; others fail at once', async () => {
  const calls = [];
  let fails = 2;
  const result = await withRelaunch({
    run: async () => {
      calls.push('run');
      if (fails-- > 0) throw adapterless();
      return 'frames';
    },
    close: async () => calls.push('close'),
    log: (line) => calls.push(line.split(':')[0]),
    wait: 0,
  });
  assert.equal(result, 'frames');
  assert.deepEqual(calls, ['run', 'no-webgpu-adapter', 'close', 'run', 'no-webgpu-adapter', 'close', 'run']);

  let runs = 0;
  await assert.rejects(
    withRelaunch({
      run: async () => {
        runs++;
        throw new Error('gpu-device-lost: lost');
      },
      close: async () => {},
      limit: 2,
      wait: 0,
    }),
    (error) => error.code === 'gpu-device-lost',
  );
  assert.equal(runs, 3, 'the first run and two relaunches');

  runs = 0;
  await assert.rejects(
    withRelaunch({
      run: async () => {
        runs++;
        throw new TypeError('a bad shot file');
      },
      close: async () => assert.fail('no relaunch for an ordinary failure'),
      wait: 0,
    }),
    TypeError,
  );
  assert.equal(runs, 1);
});

test('shotStep stops with gpu-device-lost once the page has lost a GPU device, before the frame is kept', async () => {
  let captured = false;
  globalThis.__margoShot = {
    queued: 1,
    lost: ['Device was lost (the GPU process crashed)'],
    get: () => undefined,
    frame: () => true,
    capture: async () => {
      captured = true;
      return { size: [4, 4], via: 'gpu', render: [4, 4], done: false };
    },
    settle: async () => {},
  };
  try {
    await assert.rejects(
      shotStep({ subs: [{ time: { ms: 10, seconds: 0 } }, { time: { ms: 20, seconds: 0.01 } }], kept: 0, canvas: 'canvas' }),
      /gpu-device-lost: .*GPU process crashed/,
    );
    assert.ok(captured, 'the first sub-frame ran before the loss was seen');
  } finally {
    delete globalThis.__margoShot;
  }
});
