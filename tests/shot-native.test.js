// The native render host (tools/shot/native.mjs) fails closed: no binding, no adapter, a lost device and an uncaptured
// GPU error each fail with their own code, a uniform frame is refused, and a failed native render exits non-zero. Stand-in
// bindings only: no GPU (the GPU proofs are render-runner jobs, docs/shots.md, Native renders).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { NativeFailure, openNativeGPU, watchedGPU } from '../tools/shot/native.mjs';
import { MIN_LUMA_SPREAD, lumaSpread, requireShown } from '../tools/shot/native-smoke.mjs';

/** A stand-in device: an EventTarget with a `lost` promise this test settles. */
function fakeDevice() {
  const device = new EventTarget();
  device.lost = new Promise((resolve) => (device.loseWith = resolve));
  return device;
}
const binding = (adapter) => ({ requestAdapter: async () => adapter });
const adapterWith = (device) => ({ info: { vendor: 'test' }, requestDevice: async () => device });
const code = (expected) => (error) => error instanceof NativeFailure && error.code === expected;

test('no binding fails native-no-binding', async () => {
  await assert.rejects(openNativeGPU({ load: async () => Promise.reject(new Error('Cannot find package')) }), code('native-no-binding'));
  await assert.rejects(openNativeGPU({ load: async () => ({}) }), code('native-no-binding'));
});

test('no adapter fails native-no-adapter: none given, or the named one missing', async () => {
  await assert.rejects(openNativeGPU({ load: async () => ({ create: () => binding(null) }) }), code('native-no-adapter'));
  await assert.rejects(
    openNativeGPU({
      adapter: 'NoSuchGPU',
      load: async () => ({
        create: () => {
          throw new Error('no suitable backends found');
        },
      }),
    }),
    code('native-no-adapter'),
  );
  // Dawn 0.6.2 throws from requestAdapter, not create, when no adapter is named like the one asked for (runner job
  // 20261202-110000-001d-native-no-adapter).
  await assert.rejects(
    openNativeGPU({
      adapter: 'NoSuchGPU',
      load: async () => ({
        create: () => ({
          requestAdapter: async () => {
            throw new Error("no suitable backends found\nAvailable adapters:\n * backend: 'd3d12', name: 'NVIDIA RTX A6000'");
          },
        }),
      }),
    }),
    (error) => code('native-no-adapter')(error) && /RTX A6000/.test(error.message),
  );
});

test('an adapter opens, with its name for the log', async () => {
  const native = await openNativeGPU({ load: async () => ({ create: () => binding(adapterWith(fakeDevice())), globals: { X: 1 } }) });
  assert.equal(native.info.vendor, 'test');
  assert.deepEqual(native.globals, { X: 1 });
  native.check();
});

test('a lost device fails gpu-device-lost; its own destruction does not', async () => {
  for (const [reason, fails] of [
    ['unknown', true],
    ['destroyed', false],
  ]) {
    const device = fakeDevice(),
      watched = watchedGPU(binding(adapterWith(device)));
    await (await watched.gpu.requestAdapter()).requestDevice();
    device.loseWith({ reason, message: 'driver reset' });
    await device.lost;
    await new Promise((resolve) => setImmediate(resolve));
    if (fails) assert.throws(() => watched.check(), code('gpu-device-lost'));
    else watched.check();
  }
});

test('an uncaptured GPU error (validation, a shader that does not compile) fails gpu-error', async () => {
  const device = fakeDevice(),
    watched = watchedGPU(binding(adapterWith(device)));
  await (await watched.gpu.requestAdapter()).requestDevice();
  watched.check();
  const event = new Event('uncapturederror');
  event.error = { message: 'Error while parsing WGSL: unresolved value undefined_name' };
  device.dispatchEvent(event);
  assert.throws(() => watched.check(), (error) => code('gpu-error')(error) && /undefined_name/.test(error.message));
});

test('a device that cannot be watched is refused', async () => {
  const watched = watchedGPU(binding(adapterWith({ lost: new Promise(() => {}) })));
  await assert.rejects((await watched.gpu.requestAdapter()).requestDevice(), code('gpu-error'));
});

test('a uniform or black frame is refused as blank; a frame with a picture passes', () => {
  const black = { data: new Uint8Array(64 * 4) };
  for (let i = 3; i < black.data.length; i += 4) black.data[i] = 255;
  assert.equal(lumaSpread(black.data), 0);
  assert.throws(() => requireShown(black, 0), /blank-frame/);
  const shown = { data: black.data.slice() };
  shown.data.fill(200, 0, 4 * 8);
  assert.ok(lumaSpread(shown.data) >= MIN_LUMA_SPREAD);
  requireShown(shown, 1);
});

test('a failed native render exits non-zero, a finished one with 0', () => {
  const run = (body) =>
    spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `import { runNative } from './tools/shot/native.mjs'; runNative(async () => { ${body} });`],
      { encoding: 'utf8', timeout: 30_000 },
    );
  const failed = run("throw Object.assign(new Error('gpu-error: planted'), { code: 'gpu-error' });");
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /native render failed: .*gpu-error: planted/);
  assert.equal(run('').status, 0);
});

test('the memory measure names the limit it met: an ArrayBuffer, GPU memory, another GPU error, a lost device', async () => {
  const { ceilingOf } = await import('../tools/shot/native-memory.mjs');
  assert.equal(ceilingOf(new RangeError('Array buffer allocation failed')), 'array-buffer');
  assert.equal(ceilingOf(new NativeFailure('gpu-error', 'GPUOutOfMemoryError: Out of memory')), 'gpu-out-of-memory');
  assert.equal(ceilingOf(new NativeFailure('gpu-error', 'GPUValidationError: bad')), 'gpu-error');
  assert.equal(ceilingOf(new NativeFailure('gpu-device-lost', 'unknown: reset')), 'gpu-device-lost');
});
