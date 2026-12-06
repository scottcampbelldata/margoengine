// Regression (KB-FF-QUIVERRESTORE1, 2026-11-30, native Firefox 161, ANGLE Direct3D 11, RTX A6000): the layer made and
// filled the data texture a draw reads a storage buffer through at the draw itself, which leaves the pass's targets
// between their clear and the draw. On that browser a multisampled target then differed by one level in a few pixels, so
// the first frame after a device replacement (when every data texture is made again) differed from every later one. The
// textures are now made and filled before the first pass of a run of passes begins: no copy into a data texture comes
// between a run's clear and its draws, whether the draw is the pass's own, a later pass's or a render bundle's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPAT_LIMITS } from '../dist/index.js';
import { createCompatGPU } from '../dist/device.js';

/** A stand-in context that logs the name of every call: each create* makes a fresh object, nothing is drawn. */
function loggingContext(log) {
  const values = new Map(COMPAT_LIMITS.map((name, i) => [0x1000 + i, 4096])),
    known = {
      ...Object.fromEntries(COMPAT_LIMITS.map((name, i) => [name, 0x1000 + i])),
      HIGH_FLOAT: 0x8df2,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      INVALID_INDEX: 0xffffffff,
      checkFramebufferStatus: () => 0x8cd5,
      getExtension: (name) => (name === 'EXT_color_buffer_float' ? {} : null),
      getParameter: (p) => values.get(p) ?? '',
      getShaderPrecisionFormat: (_shader, type) =>
        type === 0x8df2
          ? { precision: 23, rangeMin: 127, rangeMax: 127 }
          : { precision: 0, rangeMin: 31, rangeMax: 30 },
      getProgramParameter: () => true,
      getUniformBlockIndex: () => 0xffffffff,
      getUniformLocation: () => ({}),
      getShaderInfoLog: () => '',
      getProgramInfoLog: () => '',
      getInternalformatParameter: () => Int32Array.of(4),
      isContextLost: () => false,
      fenceSync: () => ({}),
    },
    other = new Map();
  return new Proxy(known, {
    get(target, key) {
      if (typeof key === 'string' && /^[A-Z][A-Z0-9_]*$/.test(key) && !(key in target))
        return other.get(key) ?? other.set(key, 0x9000 + other.size).get(key);
      const value = target[key];
      if (value !== undefined && typeof value !== 'function') return value;
      return (...args) => {
        log.push(key);
        return value ? value(...args) : {};
      };
    },
  });
}

const CODE = `@group(0) @binding(0) var<storage, read> points: array<vec4f>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return points[i]; }
@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }`;
// What fills a data texture: its allocation, the clear that zeroes it and the copies into it.
const FILLS = new Set(['texStorage2D', 'clearBufferuiv', 'texSubImage2D', 'copyTexSubImage2D']);
const USAGE = { COPY_SRC: 4, COPY_DST: 8, STORAGE: 128, RENDER_ATTACHMENT: 16 };

async function scene(dynamic) {
  const log = [],
    gl = loggingContext(log),
    device = await (await createCompatGPU({ createContext: () => gl }).requestAdapter()).requestDevice();
  const layout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: 1, buffer: { type: 'read-only-storage', hasDynamicOffset: dynamic } }],
  });
  const module = device.createShaderModule({ code: CODE });
  const pipeline = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
    multisample: { count: 4 },
  });
  const buffer = device.createBuffer({ size: 256, usage: USAGE.STORAGE | USAGE.COPY_DST }),
    group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer, size: 48 } }] }),
    view = device
      .createTexture({ size: [8, 8], format: 'rgba8unorm', sampleCount: 4, usage: USAGE.RENDER_ATTACHMENT })
      .createView();
  device.queue.writeBuffer(buffer, 0, new Float32Array(64));
  const pass = (encoder, loadOp) => encoder.beginRenderPass({ colorAttachments: [{ view, loadOp, storeOp: 'store' }] });
  const draw = (target) => {
    target.setPipeline(pipeline);
    target.setBindGroup(0, group, dynamic ? [0] : undefined);
    target.draw(3);
  };
  /** The calls of one submission: `record` fills the encoder. */
  const submit = async (record) => {
    const encoder = device.createCommandEncoder();
    record(encoder);
    // The target's first use zeroes it: only the submission's own passes are looked at.
    log.length = 0;
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    return [...log];
  };
  return { device, buffer, pass, draw, submit };
}

/** The data texture calls of `calls` after the first float clear (a run's clear of its target) and up to the last draw. */
function fillsAfterClear(calls) {
  const clear = calls.indexOf('clearBufferfv'),
    last = calls.lastIndexOf('drawArraysInstanced');
  assert.ok(clear >= 0 && last > clear, `a clear and a draw after it: ${calls.join(' ')}`);
  return calls.slice(clear + 1, last).filter((c) => FILLS.has(c));
}

for (const dynamic of [false, true]) {
  const kind = dynamic ? 'a binding with a dynamic offset' : "a bind group's storage texture";
  test(`${kind} is filled before the clear of the passes that read it`, async () => {
    const { device, buffer, pass, draw, submit } = await scene(dynamic);
    const twoPasses = (encoder) => {
      pass(encoder, 'clear').end();
      const second = pass(encoder, 'load');
      draw(second);
      second.end();
    };
    const first = await submit(twoPasses);
    assert.ok(
      first.some((c) => c === 'texSubImage2D'),
      'the first submission fills the data texture',
    );
    assert.deepEqual(fillsAfterClear(first), []);
    // New contents before the next frame: the same order.
    device.queue.writeBuffer(buffer, 0, new Float32Array(64).fill(1));
    const next = await submit(twoPasses);
    assert.ok(
      next.some((c) => c === 'texSubImage2D'),
      'the changed buffer is copied again',
    );
    assert.deepEqual(fillsAfterClear(next), []);
    device.destroy();
  });
}

test('a render bundle that reads a storage buffer has it filled before the pass', async () => {
  const { device, pass, draw, submit } = await scene(false);
  const bundler = device.createRenderBundleEncoder({ colorFormats: ['rgba8unorm'], sampleCount: 4 });
  draw(bundler);
  const bundle = bundler.finish();
  const calls = await submit((encoder) => {
    const only = pass(encoder, 'clear');
    only.executeBundles([bundle]);
    only.end();
  });
  assert.deepEqual(fillsAfterClear(calls), []);
  device.destroy();
});

test('a copy between two passes ends the run: the later pass reads what the copy wrote', async () => {
  const { device, buffer, pass, draw, submit } = await scene(false);
  const source = device.createBuffer({ size: 256, usage: USAGE.COPY_SRC | USAGE.COPY_DST });
  device.queue.writeBuffer(source, 0, new Float32Array(64).fill(2));
  const calls = await submit((encoder) => {
    const first = pass(encoder, 'clear');
    draw(first);
    first.end();
    encoder.copyBufferToBuffer(source, 0, buffer, 0, 256);
    const second = pass(encoder, 'load');
    draw(second);
    second.end();
  });
  const copy = calls.indexOf('copyBufferSubData'),
    draws = calls.flatMap((c, i) => (c === 'drawArraysInstanced' ? [i] : []));
  assert.equal(draws.length, 2);
  assert.ok(copy > draws[0] && copy < draws[1], `the copy runs between the draws: ${calls.join(' ')}`);
  assert.ok(
    calls.slice(copy, draws[1]).includes('texSubImage2D'),
    'the data texture is filled again after the copy and before the second draw',
  );
  device.destroy();
});
