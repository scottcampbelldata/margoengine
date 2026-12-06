import test from 'node:test';
import assert from 'node:assert/strict';
import { Terrain } from '../dist/index.js';
import { TerrainStream } from '../dist/stream.js';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';

// A terrain with weights and a tint, its layers taking the tint as given; returns the lit shaders and the rule floats.
function rig(tints) {
  const gpu = mockGPU(),
    codes = [],
    writes = [],
    module = gpu.device.createShaderModule.bind(gpu.device),
    write = gpu.device.queue.writeBuffer.bind(gpu.device.queue);
  gpu.device.createShaderModule = (d) => (codes.push(d.code), module(d));
  gpu.device.queue.writeBuffer = (buffer, offset, data, ...rest) => (
    data instanceof Float32Array && writes.push(Array.from(data)), write(buffer, offset, data, ...rest)
  );
  const engine = {
      gpu: gpu.device,
      lighting: { direction: new Float32Array([3, 5, 4, 3]), radiance: new Float32Array([1, 1, 1, 0.15]) },
      stats: { drawCalls: 0 },
      removePlugin() {},
      sceneOf: () => undefined,
      disposed: false,
    },
    texture = (device, format, count = 1) => device.createTexture({ size: [4, 4, count], format, usage: 6 }),
    terrain = new Terrain({
      resolution: 8,
      levels: 2,
      size: [32, 32],
      layers: tints.map((tint) => ({
        height: [-10, 10],
        slope: [0, 1],
        scale: 1,
        bump: 0.3,
        tint: typeof tint === 'string' ? true : tint,
        tintDetail: tint === 'detail',
      })),
      textures: (device) => ({
        heightmap: device.createTexture({ size: [4, 4, 1], format: 'r32float', usage: 7 }),
        layers: texture(device, 'rgba8unorm', tints.length),
        weights: [texture(device, 'rgba8unorm'), texture(device, 'rgba8unorm')],
        tint: texture(device, 'rgba8unorm-srgb'),
      }),
    });
  terrain.setup(engine);
  // The lit shader text (made when the first ring is drawn; read here without a frame).
  codes.push(terrain.shader());
  return { codes, writes };
}

test("tintDetail keeps the layer's detail and takes the tint as its mean colour", () => {
  const { codes, writes } = rig(['detail', true, false, false]);
  const lit = codes.find((c) => c.includes('fn terrainTinted('));
  assert.ok(lit, 'the lit shader reads the tint');
  // Mode 2 scales the layer by tint / its top-mip mean; mode 1 mixes toward the tint as before.
  assert.match(lit, /if\(mode>1\.5\)\{let mean=textureSampleLevel\(terrainLayers,terrainSampler,vec2f\(0\.5\)/);
  assert.match(lit, /return c\*mix\(vec3f\(1\.0\),terrainTintTexel\.rgb\/max\(mean,vec3f\(0\.004\)\),a\);/);
  assert.match(lit, /return mix\(c,terrainTintTexel\.rgb,a\*mode\);/);
  // The tint's luma no longer drives a 'detail' layer's bump.
  assert.match(lit, /select\(mode,0\.0,mode>1\.5\)/);
  // params.w of the rules: 2 for 'detail', 1 for true, 0 otherwise (stride 12 floats with bump, w at 7).
  const rules = writes.find((w) => w.length === 48 && w[7] === 2);
  assert.deepEqual(rules && [rules[7], rules[19], rules[31], rules[43]], [2, 1, 0, 0]);
});

test('the tint fades out on steep faces, where a top-down image stretches (KB-TERRAIN-TINTSTRETCH1)', () => {
  const { codes } = rig([true, 'detail', false, false]);
  const lit = codes.find((c) => c.includes('fn terrainTinted('));
  // Before the fix the tint's A applied at any slope: a 2 m orthophoto smeared down 50 degree cutting walls.
  assert.match(lit, /terrainTintFlat=smoothstep\(0\.5,0\.8,normal\.y\);var packed=/);
  assert.match(lit, /let a=terrainTintTexel\.a\*terrainTintFlat;/);
  assert.match(lit, /terrainTintTexel\.a\*terrainTintFlat\*select/);
});

test('a layer tint or tintDetail that is not a boolean is rejected', () => {
  assert.throws(() => rig([1, false, false, false]), RangeError);
});

test("a stream's finest ring samples every height texel (KB-TERRAIN-STREAMCELL1)", () => {
  const engine = { camera: { position: [0, 0, 0] } },
    layers = Array.from({ length: 4 }, () => ({ height: [-1, 1], slope: [0, 1], scale: 1 })),
    base = { layers, load: async () => null, colors: () => ({}) };
  // 0.5 m tiles drew on the terrain's default 1 m cells, every other height skipped.
  assert.equal(new TerrainStream(engine, { ...base, tileSize: 512, tileTexels: 1024 }).terrain.options.cellSize, 0.5);
  assert.equal(new TerrainStream(engine, { ...base, tileSize: 512, tileTexels: 128 }).terrain.options.cellSize, 1);
  assert.equal(
    new TerrainStream(engine, { ...base, tileSize: 512, tileTexels: 1024, cellSize: 2 }).terrain.options.cellSize,
    2,
  );
});
