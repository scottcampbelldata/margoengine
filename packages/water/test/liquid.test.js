import test from 'node:test';
import assert from 'node:assert/strict';
import { ParticleLiquid, MAX_LIQUID_PARTICLES } from '../dist/liquid.js';
import { narrowRangeFilter, narrowRangePass } from './liquid-reference.js';

globalThis.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128, VERTEX: 32 };
globalThis.GPUTextureUsage ??= {
  COPY_SRC: 1,
  COPY_DST: 2,
  TEXTURE_BINDING: 4,
  STORAGE_BINDING: 8,
  RENDER_ATTACHMENT: 16,
};

const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);

test('ParticleLiquid validates its options and particle source before allocating GPU resources', () => {
  assert.throws(() => new ParticleLiquid(), { code: 'state' });
  assert.throws(() => new ParticleLiquid({}), { code: 'state' });
  assert.throws(() => new ParticleLiquid({ particles: {} }), { code: 'state' });
  assert.throws(
    () => new ParticleLiquid({ particles: { positions: {} } }),
    { code: 'state' },
    'GPU source needs count',
  );
  for (const [key, values] of Object.entries({
    radius: [0, 0.0009, 101, NaN],
    ior: [0.99, 3.01],
    smoothing: [0, 101],
    maxFilterRadius: [0, 65, 2.5],
    filterRange: [0, -1, Infinity],
    thicknessScale: [-1, 1001],
    shininess: [0, 100001],
    resolutionScale: [0.25, 2],
    absorption: [[-1, 0, 0], [0, 0], [0, NaN, 0], [101, 0, 0], 'blue'],
    color: [[11, 0, 0]],
    skyHorizon: [[0, 0, 101]],
    skyZenith: [[0, -1, 0]],
  }))
    for (const value of values)
      assert.throws(
        () => new ParticleLiquid({ particles: { positions }, [key]: value }),
        RangeError,
        `${key}: ${value}`,
      );
  assert.throws(() => new ParticleLiquid({ particles: { positions }, radius: 0.1, filterClamp: 1.01 }), RangeError);
  assert.throws(() => new ParticleLiquid({ particles: { positions, stride: 2 } }), RangeError);
  assert.throws(() => new ParticleLiquid({ particles: { positions, count: 4 } }), RangeError, 'count past the array');
  assert.throws(
    () => new ParticleLiquid({ particles: { positions: {}, count: MAX_LIQUID_PARTICLES + 1 } }),
    RangeError,
  );
  assert.throws(
    () => new ParticleLiquid({ particles: { positions: new Float32Array([0, NaN, 0]) } }),
    /particle 0 has a non-finite position/,
  );
  assert.throws(() => new ParticleLiquid({ particles: { positions }, enabled: 1 }), { code: 'state' });
  assert.throws(() => new ParticleLiquid({ particles: { positions }, environment: {} }), { code: 'state' });
  // Counts default to whole centres that fit after the offset.
  assert.equal(new ParticleLiquid({ particles: { positions } }).particleCount, 3);
  assert.equal(new ParticleLiquid({ particles: { positions, stride: 4 } }).particleCount, 2);
  assert.equal(new ParticleLiquid({ particles: { positions, offset: 3 } }).particleCount, 2);
  assert.equal(new ParticleLiquid({ particles: { positions: new Float32Array(2) } }).particleCount, 0);
});

test('ParticleLiquid joins one PostStack once and disposes idempotently', () => {
  const effect = new ParticleLiquid({ particles: { positions } });
  assert.throws(() => effect.setup({ gpu: {} }), { code: 'state' });
  assert.equal(effect.joinStack({}).kind, 'hdr');
  assert.throws(() => effect.joinStack({}), { code: 'attached' });
  assert.throws(() => effect.setup({}), { code: 'unsupported' });
  effect.dispose();
  effect.dispose();
  assert.throws(() => effect.joinStack({}), { code: 'disposed' });
  assert.throws(() => effect.update(), { code: 'disposed' });
});

// A recording stand-in for a WebGPU device: counts passes, draws, bind groups and uploaded bytes.
function fakeDevice() {
  const log = { passes: 0, draws: [], groups: 0, bytes: 0, buffers: 0, textures: 0 };
  let id = 0;
  const texture = (d) => ({
    ...d,
    width: d.size[0],
    height: d.size[1],
    id: id++,
    createView: () => ({ texture: d }),
    destroy() {},
  });
  const device = {
    log,
    createBuffer: (d) => (log.buffers++, { ...d, id: id++, destroy() {}, getMappedRange() {} }),
    createTexture: (d) => (log.textures++, texture(d)),
    createSampler: () => ({}),
    createShaderModule: (d) => d,
    createRenderPipeline: (d) => ({ ...d, getBindGroupLayout: () => ({}) }),
    createBindGroup: (d) => (log.groups++, d),
    queue: {
      writeBuffer: (buffer, offset, data, start = 0, size) => {
        log.bytes += (size ?? data.length - start) * (data.BYTES_PER_ELEMENT ?? 1);
      },
    },
  };
  const encoder = {
    beginRenderPass: () => (
      log.passes++,
      {
        setPipeline() {},
        setBindGroup() {},
        setViewport() {},
        setScissorRect() {},
        draw: (vertices, instances = 1) => log.draws.push([vertices, instances]),
        end() {},
      }
    ),
  };
  return { device, encoder };
}

const input = { input: true },
  output = { view: {}, format: 'rgba8unorm', multisample: { count: 1 }, hdr: false };
function frame(liquid, device, encoder, host) {
  const camera = {
    matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -0.01, -1, 0, 0, 1, 5]),
    position: [0, 0, 5],
    target: [0, 0, 0],
    fov: 60,
  };
  const stage = liquid.stage;
  stage.render({ backend: 'webgpu', device, encoder, camera, width: 64, height: 32 }, input, output);
  return host;
}

test('a steady ParticleLiquid frame records six passes and six draws, creates no bind group and uploads only its uniform', () => {
  const { device, encoder } = fakeDevice();
  const data = new Float32Array(3000);
  const liquid = new ParticleLiquid({ particles: { positions: data } });
  const host = { depthTexture: { createView: () => ({}) } };
  liquid.stage = liquid.joinStack(host);
  liquid.setup({
    gpu: device,
    sceneOf: () => undefined,
    lighting: { direction: [0, 1, 0, 1], radiance: [1, 1, 1], ambient: [0, 0, 0] },
  });
  device.log.bytes = 0;
  frame(liquid, device, encoder, host);
  assert.equal(device.log.passes, 6);
  assert.deepEqual(device.log.draws, [
    [6, 1000],
    [3, 1],
    [3, 1],
    [3, 1],
    [6, 1000],
    [3, 1],
  ]);
  assert.equal(device.log.groups, 6);
  assert.equal(device.log.bytes, 320 + 12000, 'first frame uploads the uniform and the centres');
  assert.deepEqual(
    { ...liquid.frameStats },
    { passes: 6, draws: 6, bytes: 12320, particles: 1000, groups: 6, whitewater: 0 },
  );
  Object.assign(device.log, { passes: 0, draws: [], groups: 0, bytes: 0, buffers: 0, textures: 0 });
  frame(liquid, device, encoder, host);
  assert.deepEqual(
    {
      passes: device.log.passes,
      groups: device.log.groups,
      bytes: device.log.bytes,
      buffers: device.log.buffers,
      textures: device.log.textures,
    },
    { passes: 6, groups: 0, bytes: 320, buffers: 0, textures: 0 },
  );
  liquid.update();
  frame(liquid, device, encoder, host);
  assert.equal(liquid.frameStats.bytes, 320 + 12000, 'update() uploads the centres once');
  liquid.update({ positions: data, count: 10 });
  frame(liquid, device, encoder, host);
  assert.equal(liquid.frameStats.bytes, 320 + 120);
  assert.equal(liquid.frameStats.particles, 10);
  liquid.options.enabled = false;
  device.log.passes = 0;
  frame(liquid, device, encoder, host);
  assert.equal(device.log.passes, 1, 'disabled: only the pass-through composite');
  assert.deepEqual(
    { ...liquid.frameStats },
    { passes: 1, draws: 1, bytes: 320, particles: 0, groups: 0, whitewater: 0 },
  );
  liquid.dispose();
});

test('a GPU particle source is bound as it stands and checked against its count', () => {
  const { device, encoder } = fakeDevice();
  const buffer = device.createBuffer({ size: 16 * 100 });
  const liquid = new ParticleLiquid({ particles: { positions: { buffer }, count: 100, stride: 4 } });
  const host = { depthTexture: { createView: () => ({}) } };
  liquid.stage = liquid.joinStack(host);
  liquid.setup({
    gpu: device,
    sceneOf: () => undefined,
    lighting: { direction: [0, 1, 0, 1], radiance: [1, 1, 1], ambient: [0, 0, 0] },
  });
  device.log.bytes = 0;
  frame(liquid, device, encoder, host);
  assert.equal(liquid.frameStats.bytes, 320, 'no copy of GPU-resident centres');
  liquid.update({ positions: buffer, count: 101, stride: 4 });
  assert.throws(() => frame(liquid, device, encoder, host), { code: 'state', message: /1600 bytes; 1612 are needed/ });
  liquid.dispose();
});

test('the narrow-range oracle keeps a flat surface flat, rounds a lone drop and never filters across a depth gap', () => {
  const p = { sigma: 0.1, delta: 0.5, mu: 0.05, maxRadius: 8, tanHalfFov: Math.tan(Math.PI / 6) };
  const w = 24,
    h = 16;
  const flat = new Float64Array(w * h).fill(3);
  const out = narrowRangeFilter(flat, w, h, p);
  for (let y = 4; y < h - 4; y++) for (let x = 6; x < w - 6; x++) assert.ok(Math.abs(out[y * w + x] - 3) < 1e-12);
  // Background at 5, a foreground block at 2: the block's edge curves back by at most mu, the background never moves
  // toward the block (bias correction).
  const scene = new Float64Array(w * h).fill(5);
  for (let y = 4; y < 12; y++) for (let x = 8; x < 16; x++) scene[y * w + x] = 2;
  const f = narrowRangePass(scene, w, h, [1, 0], p);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (scene[i] === 5) assert.equal(f[i], 5, `background ${x},${y}`);
      else assert.ok(f[i] >= 2 && f[i] <= 2 + p.mu, `foreground ${x},${y}: ${f[i]}`);
    }
  assert.ok(f[8 * w + 8] > 2, 'edge pixel bends away');
  assert.equal(f[8 * w + 3], 5);
  // Empty pixels stay empty.
  const gap = new Float64Array(w * h);
  gap[5 * w + 5] = 4;
  const g = narrowRangeFilter(gap, w, h, p);
  assert.equal(g.filter((v) => v !== 0).length, 1);
});

test('whitewater potentials follow Ihmsen et al. equations 1 to 8 on a three-particle hand case', async () => {
  const { potentials, settings, phi } = await import('./liquid-whitewater-reference.js');
  // h = 1: particles 0 and 1 meet head-on 0.5 apart, particle 2 rests 0.5 above particle 0.
  const x = [0, 0, 0, 0.5, 0, 0, 0, 0.5, 0];
  const s = settings(0.25, { support: 1, particleMass: 1, kineticEnergy: [1, 10], trappedAirRate: 600, timeStep: 0.1 });
  const p = potentials(x, [3, 0, 0, -3, 0, 0, 0, 0, 0], s);
  // Equation 2 by hand: 6 * 2 * 0.5 (head-on) + 3 * 1 * 0.5 (sideways) = 7.5; particle 2: 1.5 + 3 (1 + 1/sqrt2) (1 - 1/sqrt2).
  assert.ok(Math.abs(p[0].trapped - 7.5) < 1e-12 && Math.abs(p[1].trapped - 7.5) < 1e-12);
  assert.ok(Math.abs(p[2].trapped - 3) < 1e-12);
  assert.equal(phi(7.5, 5, 20), 1 / 6);
  assert.ok(Math.abs(p[0].ik - 3.5 / 9) < 1e-12, 'E_k = 0.5 * 1 * 9 = 4.5 in [1, 10]');
  // Equations 4 to 6: normals n0 = -(1, 1) / sqrt2, n1 = normalize(0.5 + (1 - 1/sqrt2) / sqrt2, -(1 - 1/sqrt2) / sqrt2).
  assert.ok(p.every((q) => q.surface));
  assert.ok(Math.abs(p[0].curvature - 1.47986) < 1e-4, `curvature ${p[0].curvature}`);
  // Equation 7: particle 0 moves away from its normal, so no wave-crest potential.
  assert.equal(p[0].moving, false);
  assert.equal(p[0].iwc, 0);
  assert.equal(p[2].count, 0, 'a particle at rest has no kinetic energy and emits nothing');
  // Equation 8: n_d = I_k (k_ta I_ta + k_wc I_wc) dt = 3.5/9 * 100 * 0.1, rounded stochastically.
  assert.ok(Math.abs(p[0].rate * s.dt - 3.88889) < 1e-4);
  assert.ok(p[0].count === 3 || p[0].count === 4);
  // Moving along the normal at the same speed makes the wave-crest potential phi(1.47986, 2, 8) = 0 and phi(.., 1, 3).
  const crest = potentials(x, [-3 / Math.SQRT2, -3 / Math.SQRT2, 0, 0, 0, 0, 0, 0, 0], { ...s, wc: [1, 3] });
  assert.equal(crest[0].moving, true);
  assert.ok(Math.abs(crest[0].iwc - 0.47986 / 2) < 1e-4, `I_wc ${crest[0].iwc}`);
  // Expected counts over many steps match the rate (stochastic rounding is unbiased).
  let sum = 0;
  for (let step = 0; step < 4000; step++) sum += potentials(x, [3, 0, 0, -3, 0, 0, 0, 0, 0], s, step)[0].count;
  assert.ok(Math.abs(sum / 4000 - 3.88889) < 0.03, `mean count ${sum / 4000}`);
});

test('whitewater adds its passes only on update(), loads lazily and keeps a steady frame free of new groups', async () => {
  const { device, encoder } = fakeDevice();
  const modules = [];
  const plain = device.createShaderModule;
  device.createShaderModule = (d) => (modules.push(d.code), plain(d));
  let computes = 0;
  device.createComputePipeline = () => (computes++, {});
  device.createCommandEncoder = () => ({ copyTextureToBuffer() {}, finish: () => ({}) });
  const data = new Float32Array(3000),
    velocities = new Float32Array(3000);
  assert.throws(() => new ParticleLiquid({ particles: { positions: data }, whitewater: {} }), { code: 'state' });
  for (const [key, value] of Object.entries({
    maxParticles: 0,
    timeStep: 2,
    drag: 1.5,
    trappedAir: [5, 5],
    kineticEnergy: [-1, 3],
    gravity: [0, NaN, 0],
    sprayExposure: -0.01,
    seed: 1.5,
  }))
    assert.throws(
      () => new ParticleLiquid({ particles: { positions: data, velocities }, whitewater: { [key]: value } }),
      RangeError,
      key,
    );
  const liquid = new ParticleLiquid({ particles: { positions: data, velocities }, whitewater: { maxParticles: 4096 } });
  const host = { depthTexture: { createView: () => ({}) } };
  liquid.stage = liquid.joinStack(host);
  liquid.setup({
    gpu: device,
    sceneOf: () => undefined,
    lighting: { direction: [0, 1, 0, 1], radiance: [1, 1, 1], ambient: [0, 0, 0] },
  });
  frame(liquid, device, encoder, host);
  assert.equal(liquid.frameStats.passes, 6, 'the first frame draws the liquid while the whitewater chunk loads');
  await liquid.loading;
  Object.assign(device.log, { passes: 0, groups: 0, bytes: 0 });
  frame(liquid, device, encoder, host);
  // side 32 (1,000 particles): 6 clears once, 8 bucket passes, normals, potentials, 5 pyramid levels, update, head, sprites.
  assert.equal(liquid.frameStats.passes, 6 + 6 + 8 + 1 + 1 + 5 + 1 + 1 + 1);
  assert.equal(liquid.frameStats.whitewater, 4096);
  assert.equal(liquid.frameStats.bytes, 320 + 160 + 12000, 'uniforms and the velocities (centres went up last frame)');
  Object.assign(device.log, { passes: 0, groups: 0, bytes: 0, buffers: 0, textures: 0 });
  frame(liquid, device, encoder, host);
  assert.deepEqual(
    { ...liquid.frameStats, log: [device.log.groups, device.log.buffers, device.log.textures] },
    { passes: 7, draws: 7, bytes: 480, particles: 1000, groups: 0, whitewater: 4096, log: [0, 0, 0] },
    'steady frame without update(): one sprite pass, no new groups, buffers or textures',
  );
  liquid.update();
  frame(liquid, device, encoder, host);
  assert.equal(liquid.frameStats.passes, 6 + 8 + 1 + 1 + 5 + 1 + 1 + 1);
  assert.equal(liquid.frameStats.bytes, 320 + 160 + 24000);
  assert.equal(liquid.frameStats.groups, 0);
  assert.equal(computes, 0, 'no compute pipeline: nothing lands on the WebGL2 layer CPU tier');
  // Every whitewater shader checks and translates for the WebGL2 layer as ordinary draws.
  const { checkWGSL } = await import('../../webgl2-compat/dist/wgsl.js');
  const { translateStage } = await import('../../webgl2-compat/dist/glsl.js');
  const own = modules.filter((code) => code.includes('struct W {'));
  assert.equal(own.length, 7, 'bucket, normals, potentials, pyramid, head, update and sprite passes');
  for (const code of own) {
    assert.ok(!/@compute|atomic|workgroup/.test(code));
    checkWGSL(code);
    translateStage({ source: code, entryPoint: 'vertex' }, 'vertex', { points: code.includes('id:u32}') });
    translateStage({ source: code, entryPoint: 'fragment' }, 'fragment');
  }
  liquid.options.whitewater.enabled = false;
  frame(liquid, device, encoder, host);
  assert.equal(liquid.frameStats.passes, 6);
  assert.equal(liquid.frameStats.whitewater, 0);
  liquid.dispose();
  await assert.rejects(() => liquid.readWhitewater(), { code: 'state' });
});

test('the optional spray crossing probe validates float32 apertures and records only on update', async () => {
  const { device, encoder } = fakeDevice();
  const make = device.createShaderModule;
  let shader;
  device.createShaderModule = (options) => {
    if (options.code.includes('struct Aperture')) shader = options.code;
    return make(options);
  };
  const particles = { positions, velocities: new Float32Array(positions.length) };
  for (const [sprayProbe, repair] of [
    [null, /Set whitewater\.sprayProbe\.height/],
    [{ height: Infinity }, /Set whitewater\.sprayProbe\.height/],
    [{ height: '0' }, /Set whitewater\.sprayProbe\.height/],
    [{ height: 0, x: [1, 1 + 2 ** -30] }, /Set whitewater\.sprayProbe\.x/],
    [{ height: 0, z: [0, Infinity] }, /Set whitewater\.sprayProbe\.z/],
  ])
    assert.throws(() => new ParticleLiquid({ particles, whitewater: { sprayProbe } }), {
      code: 'state',
      message: repair,
    });
  const liquid = new ParticleLiquid({ particles, whitewater: { maxParticles: 17, sprayProbe: { height: 0 } } });
  const host = { depthTexture: { createView: () => ({}) } };
  liquid.stage = liquid.joinStack(host);
  liquid.setup({
    gpu: device,
    sceneOf: () => undefined,
    lighting: { direction: [0, 1, 0, 1], radiance: [1, 1, 1], ambient: [0, 0, 0] },
  });
  frame(liquid, device, encoder, host);
  assert.deepEqual(await liquid.readWhitewater(), { spray: 0, foam: 0, bubbles: 0, sprayCrossings: 0 });
  frame(liquid, device, encoder, host);
  const first = liquid.frameStats.passes;
  frame(liquid, device, encoder, host);
  assert.equal(liquid.frameStats.passes, 7);
  liquid.update();
  frame(liquid, device, encoder, host);
  assert.equal(liquid.frameStats.passes, 6 + 8 + 1 + 1 + 1 + 1 + 1 + 1 + 1);
  assert.equal(first - liquid.frameStats.passes, 8, 'counters and the diffuse pool clear only on allocation');
  const { checkWGSL } = await import('../../webgl2-compat/dist/wgsl.js');
  const { translateStage } = await import('../../webgl2-compat/dist/glsl.js');
  assert.ok(shader);
  checkWGSL(shader);
  translateStage({ source: shader, entryPoint: 'vertex' }, 'vertex');
  translateStage({ source: shader, entryPoint: 'fragment' }, 'fragment');
  liquid.dispose();
});

test('the narrow-band oracle follows Algorithm 1 of Oliveira and Paiva on solid voxel blocks', async () => {
  const { layeredNeighborhood, voxelBlock } = await import('./liquid-band-reference.js');
  // 8 x 8 x 8 voxels of 8 particles: layer 1 is the outer shell (8^3 - 6^3); its voxels hold n_min = 8, so the next
  // shell is layer 2 (6^3 - 4^3); the 4^3 core is left out.
  const v = 0.2,
    eight = voxelBlock(8, 2, v);
  const a = layeredNeighborhood(eight, [-v, -v, -v], v, [11, 11, 11]);
  assert.deepEqual(a, { voxels: 512, layer1: 296, layer2: 152, band: 448 * 8, particles: 4096 });
  // 27 particles a voxel: no deficiency, so the band is layer 1 only.
  const b = layeredNeighborhood(voxelBlock(8, 3, v), [-v, -v, -v], v, [11, 11, 11]);
  assert.deepEqual(b, { voxels: 512, layer1: 296, layer2: 0, band: 296 * 27, particles: 13824 });
});

test('the narrow band rebuilds only on update(), loads lazily and draws voxel thickness instead of particle chords', async () => {
  const { device, encoder } = fakeDevice();
  const modules = [];
  const plain = device.createShaderModule;
  device.createShaderModule = (d) => (modules.push(d.code), plain(d));
  assert.throws(() => new ParticleLiquid({ particles: { positions }, narrowBand: 1 }), { code: 'state' });
  assert.throws(() => new ParticleLiquid({ particles: { positions }, bandVoxel: 0 }), RangeError);
  const liquid = new ParticleLiquid({ particles: { positions: new Float32Array(3000) }, narrowBand: true });
  const host = { depthTexture: { createView: () => ({}) } };
  liquid.stage = liquid.joinStack(host);
  liquid.setup({
    gpu: device,
    sceneOf: () => undefined,
    lighting: { direction: [0, 1, 0, 1], radiance: [1, 1, 1], ambient: [0, 0, 0] },
  });
  frame(liquid, device, encoder, host);
  assert.equal(liquid.frameStats.passes, 6);
  await liquid.bandLoading;
  device.log.draws = [];
  frame(liquid, device, encoder, host);
  // Side 32: bounds, 4 reductions (16, 8, 4, 2), the grid, counts, two label passes; then the liquid's six.
  assert.equal(liquid.frameStats.passes, 6 + 9);
  assert.deepEqual(device.log.draws.slice(-6), [
    [6, 1000],
    [3, 1],
    [3, 1],
    [3, 1],
    [6, 4096],
    [3, 1],
  ]);
  Object.assign(device.log, { groups: 0, buffers: 0, textures: 0 });
  frame(liquid, device, encoder, host);
  assert.deepEqual(
    { passes: liquid.frameStats.passes, groups: liquid.frameStats.groups, bytes: liquid.frameStats.bytes, log: [device.log.groups, device.log.buffers, device.log.textures] },
    { passes: 6, groups: 0, bytes: 320, log: [0, 0, 0] },
    'a frame without update() reuses the band',
  );
  liquid.update();
  frame(liquid, device, encoder, host);
  assert.equal(liquid.frameStats.passes, 15);
  assert.equal(liquid.frameStats.groups, 0);
  const { checkWGSL } = await import('../../webgl2-compat/dist/wgsl.js');
  const { translateStage } = await import('../../webgl2-compat/dist/glsl.js');
  const own = modules.filter((code) => code.includes('struct Band'));
  assert.equal(own.length, 8, 'bounds, reduce, grid, counts, two labels, band sprites, voxel balls');
  for (const code of own) {
    assert.ok(!/@compute|atomic|workgroup/.test(code));
    checkWGSL(code);
    const vertex = code.includes('fn sprite(') ? 'sprite' : 'vertex';
    translateStage({ source: code, entryPoint: vertex }, 'vertex', { points: code.includes('offset:vec3f}') });
    translateStage({ source: code, entryPoint: vertex === 'sprite' ? 'depth' : 'fragment' }, 'fragment');
  }
  liquid.dispose();
});

// KB-RESTORE-BORROWED1: a caller's GPUBuffer for the particles belongs to the device that made it (docs/conventions.md,
// "Borrowed GPU objects"). A plain buffer is dropped at a restore and reported once; `(device) => buffer` comes back.
function restoreRig(particles, options = {}) {
  const errors = [];
  const first = fakeDevice(),
    second = fakeDevice();
  const engine = (device) => ({
    gpu: device,
    sceneOf: () => undefined,
    lighting: { direction: [0, 1, 0, 1], radiance: [1, 1, 1], ambient: [0, 0, 0] },
    onError: (error) => errors.push(error),
  });
  const liquid = new ParticleLiquid({ particles, ...options });
  const host = { depthTexture: { createView: () => ({}) } };
  liquid.stage = liquid.joinStack(host);
  const one = engine(first.device);
  liquid.setup(one);
  return { liquid, host, errors, first, second, engine, one, restore: () => liquid.onDeviceRestored(engine(second.device)) };
}

test('plain GPU particle positions are lost with the device: no particles drawn, one report, update() brings them back', () => {
  const first = fakeDevice();
  const old = first.device.createBuffer({ size: 16 * 10 });
  const rig = restoreRig({ positions: old, count: 10, stride: 4 });
  frame(rig.liquid, rig.first.device, rig.first.encoder, rig.host);
  assert.equal(rig.liquid.frameStats.particles, 10, 'drawn on the device that made it');
  rig.restore();
  frame(rig.liquid, rig.second.device, rig.second.encoder, rig.host);
  frame(rig.liquid, rig.second.device, rig.second.encoder, rig.host);
  assert.equal(rig.liquid.frameStats.particles, 0, 'a buffer of the lost device is not bound');
  assert.equal(rig.errors.length, 1, 'reported once');
  assert.equal(rig.errors[0].code, 'state');
  assert.match(rig.errors[0].message, /ParticleLiquid positions lost with the device; pass a function or call update\(particles\)/);
  assert.equal(rig.second.device.log.draws.length > 0, true, 'the frame still composites');
  const fresh = rig.second.device.createBuffer({ size: 16 * 10 });
  rig.liquid.update({ positions: fresh, count: 10, stride: 4 });
  frame(rig.liquid, rig.second.device, rig.second.encoder, rig.host);
  assert.equal(rig.liquid.frameStats.particles, 10, 'a buffer handed in after the restore is drawn');
  assert.equal(rig.errors.length, 1);
  rig.liquid.dispose();
});

test('a (device) => buffer for the particle positions is called once per device and is never reported', () => {
  const calls = [];
  const make = (device) => (calls.push(device), device.createBuffer({ size: 16 * 10 }));
  const rig = restoreRig({ positions: make, count: 10, stride: 4 });
  frame(rig.liquid, rig.first.device, rig.first.encoder, rig.host);
  frame(rig.liquid, rig.first.device, rig.first.encoder, rig.host);
  assert.deepEqual(calls, [rig.first.device], 'once for the first device');
  rig.restore();
  frame(rig.liquid, rig.second.device, rig.second.encoder, rig.host);
  frame(rig.liquid, rig.second.device, rig.second.encoder, rig.host);
  assert.deepEqual(calls, [rig.first.device, rig.second.device], 'again for the restored device');
  assert.equal(rig.liquid.frameStats.particles, 10);
  assert.deepEqual(rig.errors, []);
  rig.liquid.dispose();
});

test('a GpuArray-style holder of particle positions is read live and survives a restore', () => {
  const holder = { buffer: undefined };
  const rig = restoreRig({ positions: holder, count: 10, stride: 4 });
  holder.buffer = rig.first.device.createBuffer({ size: 16 * 10 });
  frame(rig.liquid, rig.first.device, rig.first.encoder, rig.host);
  rig.restore();
  holder.buffer = rig.second.device.createBuffer({ size: 16 * 10 });
  frame(rig.liquid, rig.second.device, rig.second.encoder, rig.host);
  assert.equal(rig.liquid.frameStats.particles, 10);
  assert.deepEqual(rig.errors, []);
  rig.liquid.dispose();
});

test('lost plain particle velocities draw no whitewater and are reported once; the liquid keeps drawing', () => {
  const first = fakeDevice();
  const rig = restoreRig(
    { positions: (device) => device.createBuffer({ size: 16 * 10 }), velocities: first.device.createBuffer({ size: 16 * 10 }), count: 10, stride: 4 },
    { whitewater: {} },
  );
  rig.restore();
  frame(rig.liquid, rig.second.device, rig.second.encoder, rig.host);
  frame(rig.liquid, rig.second.device, rig.second.encoder, rig.host);
  assert.equal(rig.liquid.frameStats.particles, 10, 'the liquid still draws');
  assert.equal(rig.liquid.frameStats.whitewater, 0, 'no whitewater without velocities');
  assert.equal(rig.errors.length, 1);
  assert.match(rig.errors[0].message, /ParticleLiquid velocities lost with the device; pass a function or call update\(particles\)/);
  rig.liquid.dispose();
});
