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

test('SeaFoamSurface uploads active and total fractions and the flow from the current draw and checks their bounds', async () => {
  const rig = optionalGPU();
  const { engine, pipelines } = rig;
  engine.gpu.limits.maxTextureDimension2D = 16;
  const uploads = [];
  engine.gpu.queue.writeTexture = ({ texture }, data, layout) => {
    if (texture.format === 'rgba32float') uploads.push({ data: [...data], stride: layout.bytesPerRow });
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
    // Per cell: total, active, and the flow's x and z (none given: still).
    assert.deepEqual(uploads.pop(), { data: [0.75, 0, 0, 0, 0.5, 0, 0, 0], stride: 32 });
    grid.copyActiveCoverage = (out) => out.set([0.25, 0.5]);
    rig.frame();
    assert.deepEqual(uploads.pop(), { data: [0.75, 0.25, 0, 0, 0.5, 0.5, 0, 0], stride: 32 });
    grid.copyFlow = (out) => out.set([1, -0.5, 0, 2]);
    rig.frame();
    assert.deepEqual(uploads.pop(), { data: [0.75, 0.25, 1, -0.5, 0.5, 0.5, 0, 2], stride: 32 });
    grid.copyFlow = (out) => out.set([1, Number.NaN, 0, 2]);
    assert.throws(() => rig.frame(), { code: 'state', message: /finite \[x, z\] velocity/ });
    delete grid.copyFlow;
    grid.copyActiveCoverage = (out) => out.set([0.25, 0.625]);
    assert.throws(() => rig.frame(), { code: 'state', message: /active fraction at most its total/ });
    grid.copyActiveCoverage = (out) => out.set([0.25]);
    assert.throws(() => rig.frame(), { code: 'state', message: /Fill every cell/ });
    assert.equal(uploads.length, 0, 'A partial or invalid field cannot replace the accepted texture.');

    const shader = pipelines
      .map((pipeline) => pipeline.fragment?.module?.code)
      .find((code) => code?.includes('seaFoamWeights'));
    assert.ok(shader, 'The Water beauty shader includes the accepted foam adapter.');
    assert.ok(
      shader.includes('seaFoamBreakup'),
      'Residual foam breaks into patches and streaks that keep its coverage.',
    );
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
    const crossSection = 2 * Math.PI * radius ** 2 * count;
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
    const shader = pipelines
      .map((pipeline) => pipeline.fragment?.module?.code)
      .find((code) => code?.includes('fn bubbleOptics'));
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

test("SeaFoamSurface's breakup keeps the coverage: its threshold field covers the asked fraction at every pixel scale", async () => {
  // The shader's breakup, run on the CPU with the same constants: foam where a unit-variance field of three octaves
  // falls below probit(c), each pixel's share Phi((probit(c) - resolved mean) / unresolved spread) (Dupuy and Bruneton
  // 2012, eq. 6). The octaves are the Water shader's gradient noise, whose spread is 0.2159. The weights' root sum of
  // squares is 1.22977, so the field has unit variance.
  assert.ok(Math.abs(Math.hypot(1, 0.6, 0.35, 0.1575, 0.0709) - 1.22977) < 1e-5);
  const { source: code } = {
    source: (await import('node:fs')).readFileSync(new URL('../src/foam-surface.ts', import.meta.url), 'utf8'),
  };
  assert.ok(
    code.includes('0.2159*1.22977') &&
      code.includes('array<f32,5>(9.0,3.1,1.07,0.369,0.127)') &&
      code.includes('array<f32,5>(1.0,0.6,0.35,0.1575,0.0709)'),
    'the test mirrors the shader',
  );
  let seed = 7;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32,
    grads = new Map(),
    grad = (x, y) => {
      const k = x * 100003 + y;
      if (!grads.has(k)) {
        const a = rnd() * 2 * Math.PI;
        grads.set(k, [Math.cos(a), Math.sin(a)]);
      }
      return grads.get(k);
    },
    fade = (t) => t * t * t * (10 + t * (6 * t - 15)),
    noise = (px, py) => {
      const x0 = Math.floor(px),
        y0 = Math.floor(py),
        fx = px - x0,
        fy = py - y0,
        d = (gx, gy) => {
          const [a, b] = grad(x0 + gx, y0 + gy);
          return a * (fx - gx) + b * (fy - gy);
        },
        qx = fade(fx),
        lo = d(0, 0) + qx * (d(1, 0) - d(0, 0)),
        hi = d(0, 1) + qx * (d(1, 1) - d(0, 1));
      return lo + fade(fy) * (hi - lo);
    },
    phi = (x) => {
      const z = Math.abs(x) * 0.70710678,
        t = 1 / (1 + 0.3275911 * z),
        e =
          1 -
          ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
            t *
            Math.exp(-z * z);
      return 0.5 * (1 + Math.sign(x) * e);
    },
    probit = (p) => {
      const c = p - 0.5,
        r = c * c;
      return (
        ((((((-3.969683028e1 * r + 2.209460984e2) * r - 2.759285104e2) * r + 1.383577518e2) * r - 3.066479806e1) * r +
          2.506628277) *
          c) /
        (((((-5.44760988e1 * r + 1.615858368e2) * r - 1.556989798e2) * r + 6.680131188e1) * r - 1.328068155e1) * r + 1)
      );
    },
    smooth = (a, b, x) => {
      const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
      return t * t * (3 - 2 * t);
    },
    waves = [9, 3.1, 1.07, 0.369, 0.127],
    weights = [1, 0.6, 0.35, 0.1575, 0.0709].map((w) => w / (0.2159 * 1.22977)),
    breakup = (x, z, c, footprint) => {
      let mean = 0,
        unresolved = 0;
      for (let k = 0; k < 5; k++) {
        const w = 1 - smooth(0.35 * waves[k], 1.4 * waves[k], footprint);
        mean += w * noise(x / 3 / waves[k] + k * 17.3, z / waves[k] + k * 5.9) * weights[k];
        unresolved += (1 - w * w) * weights[k] ** 2 * 0.04661;
      }
      return phi((probit(c) - mean) / Math.sqrt(unresolved + 0.0025));
    };
  for (const footprint of [0.05, 2, 8, 40])
    for (const c of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      let sum = 0;
      for (let i = 0; i < 20000; i++) sum += breakup(rnd() * 400, rnd() * 400, c, footprint);
      assert.ok(Math.abs(sum / 20000 - c) < 0.015, `${c} at a ${footprint} m pixel covers ${sum / 20000}`);
    }
  // A close view's foam edge is as rough as measured foam (KB-FILMS-WAKESTERN1): the box-counting dimension of the half
  // covered field's edge, over 0.08 to 1.28 m boxes on a 0.02 m grid, lies in the 1.05 to 1.25 range measured on breaking-wave
  // foam from the air, foam streaks about 1.23 (Raizer, Novikov and Bocharova 1994, doi:10.1007/s00585-994-1229-3). Three octaves (to 1.07 m) gave 1.00, a smooth contour, so
  // full foam near the camera drew as a flat sheet with straight edges.
  const n = 1024,
    h = 0.02,
    edge = new Uint8Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      let f = 0;
      for (let k = 0; k < 5; k++) f += noise((i * h) / waves[k] + k * 17.3, (j * h) / waves[k] + k * 5.9) * weights[k];
      edge[j * n + i] = f < 0 ? 1 : 0;
    }
  const boxes = [4, 8, 16, 32, 64].map((b) => {
    let count = 0;
    for (let y = 0; y < n; y += b)
      for (let x = 0; x < n; x += b) {
        let foam = 0;
        for (let j = y; j < y + b; j++) for (let i = x; i < x + b; i++) foam += edge[j * n + i];
        if (foam > 0 && foam < b * b) count++;
      }
    return [Math.log(b * h), Math.log(count)];
  });
  const mx = boxes.reduce((s, [x]) => s + x, 0) / boxes.length,
    my = boxes.reduce((s, [, y]) => s + y, 0) / boxes.length,
    dimension =
      -boxes.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / boxes.reduce((s, [x]) => s + (x - mx) ** 2, 0);
  assert.ok(dimension > 1.05 && dimension < 1.25, `the foam edge's box-counting dimension is ${dimension}`);
});
