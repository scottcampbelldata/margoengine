// KB-WEATHER-RAINREPEAT1: a multisampled frame's particle overlay draws into a one-sample layer, its fragment testing
// the scene depth itself (shared/particle-overlay.js). The GPU proof is rain-msaa-repeat-check.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ParticleOverlay, layeredShader, OVERLAY_DEPTH_BINDING } from '../../shared/particle-overlay.js';

const particle = `struct Out {@builtin(position) position:vec4f,@location(0) @interpolate(perspective,centroid) uv:vec2f}
@vertex fn vertex(@builtin(vertex_index) vi:u32)->Out {var o:Out;o.position=vec4f(0,0,0,1);o.uv=vec2f(0);return o;}
@fragment fn fragment(i:Out)->@location(0) vec4f {
 return vec4f(1,1,1,0.3);
}`;

test('a layered particle shader tests each depth sample and scales alpha by the share in front (KB-WEATHER-RAINREPEAT1)', () => {
  const code = layeredShader(particle, 4);
  assert.match(
    code,
    new RegExp(`@group\\(0\\) @binding\\(${OVERLAY_DEPTH_BINDING}\\) var overlayDepth:texture_depth_multisampled_2d;`),
  );
  assert.match(code, /fn overlayShade\(i:Out\)->vec4f \{/, 'the original fragment kept whole as a function');
  assert.equal(code.match(/@fragment fn fragment\(/g).length, 1, 'one fragment entry');
  assert.match(code, /let p=i\.position;/, 'the position found in the parameter struct');
  assert.match(
    code,
    /for\(var s=0;s<4;s\+\+\)\{if\(p\.z>=overlayDepthAt\(q,s\)\)\{k\+\+;\}\}/,
    'reversed depth, greater-equal',
  );
  assert.match(code, /if\(k==0\)\{discard;\}return vec4f\(c\.rgb,c\.a\*f32\(k\)\/4\.0\);/);
  assert.match(layeredShader(particle, 1), /texture_depth_2d/);
  const direct = particle.replace('fragment(i:Out)', 'fragment(@builtin(position) at:vec4f,i:Out)');
  assert.match(layeredShader(direct, 4), /let p=at;/, 'a position parameter');
  assert.throws(() => layeredShader('@fragment fn main()->@location(0) vec4f {return vec4f(1);}', 4), TypeError);
  assert.throws(
    () => layeredShader(particle.replace('@builtin(position) position', '@location(1) position'), 4),
    TypeError,
  );
});

test('a layer for a normalized frame clamps each fragment to 0 to 1, as the direct blend does (KB-SKY-LAYERCLAMP1)', () => {
  const shader = (format) => {
    const { c } = recorder(4);
    const modules = [];
    c.format = format;
    c.device.createShaderModule = (d) => (modules.push(d.code), {});
    new ParticleOverlay().draw(c, particle, {}, new Float32Array(4), 1, undefined, { resource: {}, samples: 4 });
    return modules[0];
  };
  for (const format of ['bgra8unorm', 'rgba8unorm-srgb', 'rgb10a2unorm'])
    assert.match(shader(format), /let c=saturate\(overlayShade\(i\)\);/, format);
  for (const format of ['rgba16float', 'rg11b10ufloat'])
    assert.match(shader(format), /let c=\(overlayShade\(i\)\);/, format);
});

// A recording device: enough of WebGPU to see which passes and pipelines a draw makes.
function recorder(samples) {
  const log = [];
  const texture = (d) => ({
    ...(d.size && { width: d.size[0], height: d.size[1] }),
    createView: () => ({}),
    destroy() {},
  });
  const device = {
    createShaderModule: (d) => ({ code: d.code }),
    createRenderPipeline: (d) => (log.push(['pipeline', d]), { getBindGroupLayout: () => ({}) }),
    createBindGroup: (d) => (log.push(['bind', d]), {}),
    createTexture: (d) => (log.push(['texture', d]), texture(d)),
    queue: { writeBuffer() {} },
  };
  const encoder = {
    beginRenderPass: (d) => (
      log.push(['pass', d]), { setPipeline() {}, setBindGroup() {}, draw: (n, c) => log.push(['draw', n, c]), end() {} }
    ),
  };
  const c = {
    device,
    encoder,
    format: 'rgba16float',
    color: { frame: true },
    depth: { frameDepth: true },
    width: 64,
    height: 32,
    descriptor: { multisample: { count: samples }, depthStencil: { format: 'depth32float' } },
  };
  return { log, c };
}

test('a ParticleOverlay draws a 4x frame with depth through a one-sample layer and one composite, else straight in', () => {
  const depth = { resource: { sceneDepth: true }, samples: 4 };
  const layered = recorder(4);
  new ParticleOverlay().draw(layered.c, particle, {}, new Float32Array(4), 100, undefined, depth);
  const pipelines = layered.log.filter((e) => e[0] === 'pipeline').map((e) => e[1]);
  assert.equal(pipelines.length, 2);
  assert.equal(pipelines[0].multisample, undefined, 'the particles at one sample');
  assert.equal(pipelines[0].depthStencil, undefined, 'their depth test in the shader');
  assert.equal(pipelines[0].fragment.targets[0].format, 'rgba16float');
  assert.deepEqual(pipelines[0].fragment.targets[0].blend.alpha, {
    srcFactor: 'one',
    dstFactor: 'one-minus-src-alpha',
    operation: 'add',
  });
  assert.deepEqual(pipelines[1].multisample, { count: 4 }, 'the composite on the frame');
  assert.deepEqual(pipelines[1].fragment.targets[0].blend.color, {
    srcFactor: 'one',
    dstFactor: 'one-minus-src-alpha',
    operation: 'add',
  });
  const binds = layered.log.filter((e) => e[0] === 'bind').map((e) => e[1].entries);
  assert.ok(binds[0].some((e) => e.binding === OVERLAY_DEPTH_BINDING && e.resource === depth.resource));
  const passes = layered.log.filter((e) => e[0] === 'pass').map((e) => e[1]);
  assert.equal(passes.length, 2);
  assert.equal(passes[0].colorAttachments[0].loadOp, 'clear');
  assert.equal(passes[0].depthStencilAttachment, undefined);
  assert.equal(passes[1].colorAttachments[0].view, layered.c.color);
  assert.deepEqual(
    layered.log.filter((e) => e[0] === 'draw').map((e) => e.slice(1)),
    [
      [6, 100],
      [3, undefined],
    ],
  );

  for (const [samples, d] of [
    [4, undefined],
    [1, depth],
  ]) {
    const direct = recorder(samples);
    new ParticleOverlay().draw(direct.c, particle, {}, new Float32Array(4), 100, undefined, d);
    const only = direct.log.filter((e) => e[0] === 'pipeline');
    assert.equal(only.length, 1, `${samples} samples, depth ${!!d}: one direct pipeline`);
    assert.equal(only[0][1].depthStencil.depthCompare, 'greater-equal');
    assert.equal(direct.log.filter((e) => e[0] === 'pass').length, 1);
  }
});
