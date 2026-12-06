// The native render host's GPU (AGENTS.md, Clean room, the Dawn exception of 2026-12-02): Margo's renderer runs in
// Node on Dawn through the `webgpu` binding (a root devDependency of the render tool, never of an @margoengine
// package), so a film's render is not bound by a browser page's memory ceiling. Dawn is only the WebGPU layer: every
// shader, pass and scene decision stays Margo's.
//
// Fails closed (AGENTS.md, every mandatory gate fails closed): no binding, no adapter, a device lost for any reason but
// its own destruction, and any uncaptured GPU error (validation, out of memory, internal, a shader that does not
// compile) each end the render with a coded NativeFailure; nothing a failed device draws is ever kept. Written from the
// WebGPU specification (GPU.requestAdapter returns null when no adapter fits, 4.3; GPUDevice.lost, 22.1.1; the
// uncapturederror event of GPUDevice, 22.2.4: https://www.w3.org/TR/webgpu/).

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** A failure of the native host, with its code: native-no-binding, native-no-adapter, gpu-device-lost, gpu-error. */
export class NativeFailure extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'NativeFailure';
    this.code = code;
  }
}

/** The process exit code of a failed native render (any failure, so the runner files the job as failed). */
export const NATIVE_FAILED = 1;

/** A native object's method kept on its own `this` (a Dawn object refuses a call through a wrapper). */
const bound = (target, key) => {
  const value = target[key];
  return typeof value === 'function' ? value.bind(target) : value;
};

/**
 * Watches every device made through the returned `gpu`: a loss that is not its own destruction and every uncaptured
 * error are recorded (and passed to `onFailure` as they happen), and `check()` throws the first as a NativeFailure. A device whose binding gives no
 * `addEventListener` cannot be watched, so its creation fails (a watch that cannot see errors would pass broken frames).
 */
export function watchedGPU(binding, { onFailure = () => {} } = {}) {
  const failures = [],
    devices = new Set();
  const fail = (code, message) => {
    const failure = new NativeFailure(code, message);
    failures.push(failure);
    onFailure(failure);
  };
  const watch = (device) => {
    if (typeof device?.addEventListener !== 'function' || !device.lost?.then)
      throw new NativeFailure(
        'gpu-error',
        'the WebGPU binding gives its device no uncapturederror event or lost promise to watch',
      );
    devices.add(device);
    device.addEventListener('uncapturederror', (event) =>
      fail('gpu-error', `${event?.error?.constructor?.name ?? 'GPUError'}: ${event?.error?.message ?? 'no message'}`),
    );
    device.lost.then((info) => {
      devices.delete(device);
      if (info?.reason !== 'destroyed')
        fail('gpu-device-lost', `${info?.reason ?? 'unknown'}: ${info?.message || 'no message'}`);
    });
    return device;
  };
  const wrapAdapter = (adapter) =>
    new Proxy(adapter, {
      get(target, key) {
        if (key === 'requestDevice') return async (descriptor) => watch(await target.requestDevice(descriptor));
        return bound(target, key);
      },
    });
  const gpu = new Proxy(binding, {
    get(target, key) {
      if (key === 'requestAdapter')
        return async (options) => {
          const adapter = await target.requestAdapter(options);
          return adapter ? wrapAdapter(adapter) : adapter;
        };
      return bound(target, key);
    },
  });
  return {
    gpu,
    failures,
    devices,
    /** Throws the first failure recorded since the watch began. */
    check() {
      if (failures.length) throw failures[0];
    },
  };
}

/**
 * The WebGPU binding: `webgpu`, or the module at MARGO_NATIVE_BINDING, a stand-in binding with no GPU for the host's own
 * tests (tests/support/fake-webgpu.mjs), which never renders a frame anyone keeps.
 */
export const loadBinding = (env = process.env) =>
  env.MARGO_NATIVE_BINDING ? import(pathToFileURL(resolve(env.MARGO_NATIVE_BINDING)).href) : import('webgpu');

/**
 * Opens the native GPU: the `webgpu` binding (`load`, default its import), `create` with the adapter named by
 * `adapter` (`adapter=<text>`, the first adapter whose name contains it; MARGO_NATIVE_ADAPTER) and a probe of
 * `requestAdapter`. Resolves `{ gpu, globals, info, check, failures }`: `gpu` and `globals` go to installGPU of
 * @margoengine/headless, `info` is the adapter's vendor, architecture and description, `check()` throws the first GPU
 * failure since (`onFailure` hears each as it happens). Rejects with NativeFailure native-no-binding or native-no-adapter.
 */
export async function openNativeGPU({
  adapter = process.env.MARGO_NATIVE_ADAPTER,
  load = loadBinding,
  onFailure,
} = {}) {
  let binding;
  try {
    binding = await load();
  } catch (error) {
    throw new NativeFailure(
      'native-no-binding',
      `the webgpu binding did not load (${error.message}); run npm ci in the checkout`,
    );
  }
  if (typeof binding?.create !== 'function')
    throw new NativeFailure('native-no-binding', 'the webgpu module has no create()');
  let made;
  try {
    made = binding.create(adapter ? [`adapter=${adapter}`] : []);
  } catch (error) {
    // Dawn throws "no suitable backends found" with the adapters it has when the named one is not there.
    throw new NativeFailure(
      'native-no-adapter',
      `Dawn found no adapter${adapter ? ` named like ${adapter}` : ''}: ${error.message}`,
    );
  }
  const watched = watchedGPU(made, { onFailure });
  let probe;
  try {
    probe = await watched.gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch (error) {
    // Dawn throws "no suitable backends found" here, listing the adapters it has, when the named one is not there.
    throw new NativeFailure(
      'native-no-adapter',
      `Dawn found no adapter${adapter ? ` named like ${adapter}` : ''}: ${error.message}`,
    );
  }
  if (!probe)
    throw new NativeFailure(
      'native-no-adapter',
      'requestAdapter gave no adapter: this machine has no WebGPU adapter Dawn can use',
    );
  const info = probe.info ?? {};
  return {
    gpu: watched.gpu,
    globals: binding.globals ?? {},
    info: {
      vendor: info.vendor ?? '',
      architecture: info.architecture ?? '',
      description: info.description ?? '',
      device: info.device ?? '',
    },
    failures: watched.failures,
    check: watched.check,
  };
}

/** One line naming an adapter, as the render logs it. */
export const describeNative = (info) =>
  [info?.vendor, info?.architecture, info?.description].filter(Boolean).join(' ') || 'an unnamed adapter';

/**
 * Runs `main` as a native render's entry: its failure is printed with its code and the process ends with NATIVE_FAILED,
 * its success with 0. The Dawn binding can keep Node's loop alive after its devices are gone, so the process ends a
 * short while after `main` settles even then.
 */
export function runNative(main, { log = console.error } = {}) {
  return main()
    .then(
      () => {
        process.exitCode = 0;
      },
      (error) => {
        log(`native render failed: ${error?.stack ?? error}`);
        process.exitCode = NATIVE_FAILED;
      },
    )
    .finally(() => {
      setTimeout(() => process.exit(), 10_000).unref(); // process.exit: Dawn can hold the loop open; the code is already set.
    });
}
