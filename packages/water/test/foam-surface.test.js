// @margoengine/water/foam-surface without a GPU: the options SeaFoamSurface refuses and the order of its setup checks.
// The pictures are checked by sea-foam-surface.browser.mjs on WebGPU and the WebGL2 compatibility layer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Water } from '@margoengine/water';
import { SeaBubbleLight, SeaFoamSurface } from '@margoengine/water/foam-surface';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const surface = { name: 'sea', onDispose: () => () => {} };
const source = { cells: [4, 4], origin: [0, 0], spacing: 1, copyCoverage: (out) => out.fill(0) };

test('SeaFoamSurface refuses a missing Water surface or grid with a coded error', () => {
  for (const options of [undefined, {}, { surface }, { source }, { surface: { name: 'sea' }, source }])
    assert.throws(
      () => new SeaFoamSurface(options),
      (error) => error.code === 'state' && /Pass both/.test(error.message),
    );
});

test('SeaFoamSurface takes its name from the Water surface it lights', () => {
  assert.equal(new SeaFoamSurface({ surface, source }).name, 'sea:sea-foam-surface');
});

test('setup on an engine without that Water throws and leaves the surface free for a later foam surface', () => {
  const engine = { gpu: {}, hasPlugin: () => false };
  const first = new SeaFoamSurface({ surface, source });
  assert.throws(
    () => first.setup(engine),
    (error) => error.code === 'state' && /Attach Water before/.test(error.message),
  );
  // The refused setup did not mark the Water as taken: a second foam surface reaches the same check, not 'attached'.
  assert.throws(
    () => new SeaFoamSurface({ surface, source }).setup(engine),
    (error) => error.code === 'state',
  );
});

test('a disposed SeaFoamSurface refuses setup', () => {
  const foam = new SeaFoamSurface({ surface, source });
  foam.dispose();
  assert.throws(
    () => foam.setup({ gpu: {}, hasPlugin: () => true }),
    (error) => error.code === 'disposed',
  );
});

test('SeaFoamSurface uploads active and total fractions from the current draw and checks their bounds', async () => {
  const rig = optionalGPU();
  const { engine, pipelines } = rig;
  engine.gpu.limits.maxTextureDimension2D = 16;
  const uploads = [];
  engine.gpu.queue.writeTexture = ({ texture }, data, layout) => {
    if (texture.format === 'rg32float') uploads.push({ data: [...data], stride: layout.bytesPerRow });
  };
  const water = Water.attach(engine, { segments: 4 });
  const grid = {
    cells: [2, 1],
    origin: [0, 0],
    spacing: 1,
    copyCoverage: (out) => out.set([0.75, 0.5]),
  };
  const foam = SeaFoamSurface.attach(engine, { surface: water, source: grid });
  try {
    rig.frame();
    assert.deepEqual(uploads.pop(), { data: [0.75, 0, 0.5, 0], stride: 16 });
    grid.copyActiveCoverage = (out) => out.set([0.25, 0.5]);
    rig.frame();
    assert.deepEqual(uploads.pop(), { data: [0.75, 0.25, 0.5, 0.5], stride: 16 });
    grid.copyActiveCoverage = (out) => out.set([0.25, 0.625]);
    assert.throws(() => rig.frame(), { code: 'state', message: /active fraction at most its total/ });
    grid.copyActiveCoverage = (out) => out.set([0.25]);
    assert.throws(() => rig.frame(), { code: 'state', message: /Fill every cell/ });
    assert.equal(uploads.length, 0, 'A partial or invalid field cannot replace the accepted texture.');

    const shader = pipelines.map((pipeline) => pipeline.fragment?.module?.code).find((code) => code?.includes('seaFoamWeights'));
    assert.ok(shader, 'The Water beauty shader includes the accepted foam adapter.');
    const { checkWGSL } = await import('../../webgl2-compat/dist/wgsl.js');
    const { translateStage } = await import('../../webgl2-compat/dist/glsl.js');
    checkWGSL(shader);
    translateStage({ source: shader, entryPoint: 'fragment' }, 'fragment');
  } finally {
    foam.dispose();
    water.dispose();
  }
});

test('SeaBubbleLight conserves parcel cross-section, detaches and composes the Water optics shader', async () => {
  const rig = optionalGPU();
  const { engine, pipelines } = rig;
  engine.gpu.limits.maxTextureDimension2D = 32;
  engine.gpu.limits.maxTextureDimension3D = 32;
  const accepted = [];
  engine.gpu.queue.writeTexture = ({ texture }, data, layout) => {
    if (texture.dimension === '3d') accepted.push({ data: data.slice(), layout, texture });
  };
  const water = Water.attach(engine, { segments: 4 });
  const foam = SeaFoamSurface.attach(engine, { surface: water, source });
  const radius = 0.0005;
  const count = 600_000;
  const rows = (...args) => new Float64Array(args.flat());
  let parcel = rows([0.17, -0.52, 0.11, radius, count, 0, 0], [3, 0, 0, radius, count, 0, 0]);
  let xOffset = 0;
  const spacing = 0.5;
  const bubbles = SeaBubbleLight.attach(engine, {
    surface: water,
    source: { parcelData: () => parcel },
    origin: [-1, -1, -1],
    cells: [4, 4, 3],
    spacing,
    offset: () => [xOffset, 0, 0],
  });
  const opticalArea = (volume) => volume.data.reduce((sum, value) => sum + value, 0) * spacing ** 3;
  try {
    rig.frame();
    const interior = accepted.at(-1);
    assert.equal(interior.data.filter((value) => value > 0).length, 8);
    const crossSection = (2 * Math.PI) * radius ** 2 * count;
    assert.ok(Math.abs(opticalArea(interior) - crossSection) <= crossSection * 1e-7);
    assert.deepEqual(interior.layout, { bytesPerRow: 16, rowsPerImage: 4 });
    xOffset = -1.16; // The same parcel lies next to the low wall. Retain its outside interpolation weight at the wall.
    rig.frame();
    const edge = accepted.at(-1);
    assert.equal(edge.data.filter((value) => value > 0).length, 4);
    // The originally out-of-volume parcel still lies out of this box.
    assert.ok(Math.abs(opticalArea(edge) - crossSection) <= crossSection * 1e-7);
    xOffset = 0;
    parcel = new Float64Array(0);
    rig.frame();
    assert.equal(opticalArea(accepted.at(-1)), 0);
    parcel = rows([0, 0, 0, -1, count, 0, 0]);
    assert.throws(() => rig.frame(), { code: 'state', message: /positive radii/ });
    assert.equal(opticalArea(accepted.at(-1)), 0, 'An invalid state cannot overwrite the prior texture.');
    const shader = pipelines.map((pipeline) => pipeline.fragment?.module?.code).find((code) => code?.includes('fn bubbleOptics'));
    assert.ok(shader?.includes('fn acceptedSeaFoam'));
    const { checkWGSL } = await import('../../webgl2-compat/dist/wgsl.js');
    const { translateStage } = await import('../../webgl2-compat/dist/glsl.js');
    checkWGSL(shader);
    translateStage({ source: shader, entryPoint: 'fragment' }, 'fragment');
    bubbles.dispose();
    assert.equal(interior.texture.destroyed, true);
  } finally {
    bubbles.dispose();
    foam.dispose();
    water.dispose();
  }
});
