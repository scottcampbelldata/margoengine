import test from 'node:test';
import assert from 'node:assert/strict';
import { corridorBand } from '../dist/corridor.js';

// A railway formation graded on a 0.5 m grid: a 1 in 40 grade along x, a 0.6 m embankment with 1:1.5 shoulders across z.
const s = 0.5;
const graded = (x, z) => 500 + x / 40 + Math.max(0, 0.6 - Math.max(0, Math.abs(z) - 4) / 1.5);
const lattice = (x, z) => graded(Math.round(x / s) * s, Math.round(z / s) * s);
const bilinear = (x, z) => {
  const i = Math.floor(x / s),
    j = Math.floor(z / s),
    u = x / s - i,
    v = z / s - j,
    h = (a, b) => graded((i + a) * s, (j + b) * s);
  return h(0, 0) * (1 - u) * (1 - v) + h(1, 0) * u * (1 - v) + h(0, 1) * (1 - u) * v + h(1, 1) * u * v;
};
// Coarse ground drawn 32 m apart (a clipmap ring 3 km out): the embankment is not in it.
const coarse = (x, z) => 500 + x / 40 + 0.1 * Math.sin(z / 32);

test('inside the core the band draws the grid itself, within maxError of its bilinear surface, at any coarse ground', () => {
  const band = corridorBand({
    heights: lattice,
    spacing: s,
    centreline: [
      [-100, 0],
      [100, 0],
    ],
    halfWidth: 9,
  });
  let worst = 0;
  for (let k = 0; k < 4000; k++) {
    const x = -90 + 180 * ((k * 0.618034) % 1),
      z = -8.9 + 17.8 * ((k * 0.414214) % 1);
    assert.equal(band.weightAt(x, z), 1);
    worst = Math.max(worst, Math.abs(band.heightAt(x, z, coarse) - bilinear(x, z)));
  }
  assert.ok(worst <= band.maxError + 1e-9, `${worst} > ${band.maxError}`);
  assert.ok(band.maxError < 0.005, String(band.maxError)); // inside the contact check's 5 mm window
  // Against the coarse ground the embankment's crest is 0.5 m off: what the band replaces.
  assert.ok(Math.abs(coarse(0, 0) - bilinear(0, 0)) > 0.4);
});

test('a survey in 1/16 m steps: the core draws its bilinear surface within the tolerance, where one fan a cell is centimetres off', () => {
  // Heights stored as a u16 survey stores them (1/16 m steps), on a twisted cutting face: the line's ballast and drains
  // are seated on the bilinear surface, and a fan about each cell's centre leaves |twist| / 16 of it (KB-CONTACT-BANDTWIST1).
  const stepped = (x, z) =>
    Math.round((500 + 0.9 * Math.sin(x / 1.3) * Math.cos(z / 1.1) + (0.3 * x * z) / 7) * 16) / 16;
  const bilinearOf = (x, z) => {
    const i = Math.floor(x / s),
      j = Math.floor(z / s),
      u = x / s - i,
      v = z / s - j,
      h = (a, b) => stepped((i + a) * s, (j + b) * s);
    return h(0, 0) * (1 - u) * (1 - v) + h(1, 0) * u * (1 - v) + h(0, 1) * (1 - u) * v + h(1, 1) * u * v;
  };
  const worst = (band) => {
    let e = 0;
    for (let k = 0; k < 6000; k++) {
      const x = -18 + 36 * ((k * 0.618034) % 1),
        z = -3.9 + 7.8 * ((k * 0.414214) % 1);
      e = Math.max(e, Math.abs(band.heightAt(x, z, coarse) - bilinearOf(x, z)));
    }
    return e;
  };
  const options = {
    heights: stepped,
    spacing: s,
    centreline: [
      [-20, 0],
      [20, 0],
    ],
    halfWidth: 4,
  };
  const fan = corridorBand({ ...options, tolerance: 1 }),
    band = corridorBand(options);
  assert.ok(worst(fan) > 0.005, `one fan a cell is off by ${worst(fan)}`);
  assert.ok(worst(band) <= band.maxError + 1e-9 && band.maxError <= 0.001, `${worst(band)} ${band.maxError}`);
  assert.ok(band.pieces > band.cells.length / 2 && Math.max(...band.divisions) <= 32);
  // Blend cells stay one piece: the coarse ground is mixed in at their corners and centre only.
  for (let c = 0; c < band.divisions.length; c++) if (band.weights[5 * c + 4] < 1) assert.equal(band.divisions[c], 1);
  assert.throws(() => corridorBand({ ...options, tolerance: 0 }), RangeError);
});

test('several regions in one band: a line, a disc round a building 35 m off it and a yard mask, each kept as the line is', () => {
  const line = {
      centreline: [
        [-60, 0],
        [60, 0],
      ],
      halfWidth: 4,
    },
    station = { centreline: [[10, 35]], halfWidth: 6 },
    yard = { mask: (x, z) => x >= -40 && x <= -30 && z >= -30 && z <= -20, bounds: [-40, -30, -30, -20] };
  const one = corridorBand({ heights: lattice, spacing: s, ...line }),
    all = corridorBand({ heights: lattice, spacing: s, ...line, regions: [station, yard] });
  // The building and the yard: drawn at weight 1 on the grid's bilinear surface; the line alone leaves them to the rings.
  for (const [x, z] of [
    [10, 35],
    [14.2, 37.1],
    [-35, -25],
    [-39.8, -20.2],
  ]) {
    assert.equal(one.contains(x, z), false);
    assert.equal(all.weightAt(x, z), 1, `${x}, ${z}`);
    assert.ok(Math.abs(all.heightAt(x, z, coarse) - bilinear(x, z)) <= all.maxError + 1e-9);
  }
  // Discs round contact points: one region of many points, each kept to its radius.
  const posts = corridorBand({
    heights: lattice,
    spacing: s,
    regions: [
      {
        points: [
          [0, 40],
          [30, 40],
          [30.5, 40],
        ],
        radius: 1,
      },
    ],
  });
  for (const [x, z] of [
    [0, 40],
    [0.9, 40],
    [30.25, 40],
    [31.4, 40],
  ])
    assert.equal(posts.weightAt(x, z), 1, `${x}, ${z}`);
  assert.equal(posts.contains(15, 40), false);
  assert.throws(() => corridorBand({ heights: lattice, spacing: s, regions: [{ points: [], radius: 1 }] }), RangeError);
  // Each region blends out on its own: past the disc's edge and its blend there is no band.
  assert.equal(all.contains(10, 35 + 6 + 4 * s + s), false);
  assert.ok(all.weightAt(10, 35 + 6 + 1) < 1 && all.weightAt(10, 35 + 6 + 1) > 0);
  // The line is the same band either way: the same cells near it and the same heights.
  for (let k = 0; k < 500; k++) {
    const x = -55 + 110 * ((k * 0.618034) % 1),
      z = -6 + 12 * ((k * 0.414214) % 1);
    assert.equal(all.contains(x, z), one.contains(x, z));
    if (one.contains(x, z)) assert.equal(all.heightAt(x, z, coarse), one.heightAt(x, z, coarse));
  }
});

test('the band meets the coarse ground at its outer edge: no crack and no step, and it cuts only where it draws', () => {
  const band = corridorBand({
    heights: lattice,
    spacing: s,
    centreline: [
      [-100, 0],
      [100, 0],
    ],
    halfWidth: 9,
    blend: 4,
  });
  // The outermost drawn cells' outer corners lie on the coarse ground.
  for (const x of [-50.25, 0.25, 33.75]) {
    const z = [...Array(40).keys()].map((k) => 9 + k * s).find((z) => !band.contains(x, z + 0.25));
    assert.ok(z !== undefined && z <= 9 + 4 * s + s);
    assert.ok(Math.abs(band.heightAt(x, z - 1e-6, coarse) - coarse(x, z)) < 1e-3, `x ${x} z ${z}`);
    assert.equal(band.contains(x, z + 0.25), false);
    assert.equal(band.heightAt(x, z + 0.25, coarse), undefined);
  }
  // Continuous across the blend: no jump bigger than the slope allows between points 1 cm apart.
  let jump = 0;
  for (let z = 8; band.contains(10.1, z + 0.01); z += 0.01)
    jump = Math.max(jump, Math.abs(band.heightAt(10.1, z + 0.01, coarse) - band.heightAt(10.1, z, coarse)));
  assert.ok(jump < 0.01, String(jump));
});

test('a mask instead of a centreline, the cost per cell, and bad options', () => {
  const band = corridorBand({
    heights: lattice,
    spacing: s,
    mask: (x, z) => Math.abs(z) <= 5 && Math.abs(x) <= 20,
    bounds: [-20, -5, 20, 5],
    blend: 2,
  });
  assert.equal(band.weightAt(0, 0), 1);
  assert.ok(band.contains(0, 5.4) && !band.contains(0, 7));
  assert.equal(band.bytes, (band.cells.length / 2) * 28 + band.pieces * 4);
  assert.equal(band.corners.length, band.cells.length * 2);
  assert.throws(() => corridorBand({ heights: lattice, spacing: s, centreline: [], halfWidth: 3 }), RangeError);
  assert.throws(() => corridorBand({ heights: lattice, spacing: s }), RangeError);
  assert.throws(
    () => corridorBand({ heights: lattice, spacing: s, regions: [{ centreline: [[0, 0]], halfWidth: 0 }] }),
    RangeError,
  );
  assert.throws(
    () =>
      corridorBand({
        heights: lattice,
        spacing: 0,
        centreline: [
          [0, 0],
          [1, 0],
        ],
        halfWidth: 3,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      corridorBand({
        heights: lattice,
        spacing: s,
        centreline: [
          [0, 0],
          [1, 0],
        ],
        halfWidth: 3,
        blend: 0,
      }),
    RangeError,
  );
});

// --- Drawing the band in a streamed terrain (KB-CONTACT-FARRING1, second piece). ---
import { readFileSync } from 'node:fs';
import {
  bandShader,
  bandBuffers,
  bandWGSL,
  BAND_EDGE,
  BAND_VERTEX,
  BAND_POSITION,
  BAND_ORIGIN_CLIP,
} from '../dist/corridor.js';
import { TerrainStream } from '../dist/stream.js';
import { planRings } from '../dist/index.js';
import { mockGPU } from '../../../examples/package-benchmarks/proofs/gpu-recorder.js';
import { wgslReturnGaps } from '../../../scripts/support/wgsl-guard.js';

const shaderSource = readFileSync(new URL('../src/shader.ts', import.meta.url), 'utf8');

test("the band edits the terrain shader's own lines: they are still there, in the vertex stage and every edge test", () => {
  // The lines corridor.ts writes out must be shader.ts's (it may not import them; see its header).
  for (const line of [BAND_VERTEX, BAND_POSITION, 'o.material=vec4f(0.9,0,1,1);return o;'])
    assert.ok(shaderSource.includes(line), line);
  assert.ok(shaderSource.includes('export const terrainOutside = /* wgsl */ `' + BAND_EDGE + '`'));
  assert.ok(shaderSource.includes("'" + BAND_ORIGIN_CLIP + "'"));
  const vertex = shaderSource.split('export const terrainVertex = /* wgsl */ `')[1].split('`;')[0];
  const code = bandShader(vertex + `@fragment fn outside(i:Output){${BAND_EDGE}}`, 9);
  assert.match(code, /@builtin\(instance_index\) terrainBandInstance:u32/);
  assert.match(
    code,
    /if\(terrainBandInstance>0u\)\{position=terrainBandVertex\(terrainBandIndex,terrainBandInstance-1u\);xz=position\.xz;\}/,
  );
  assert.match(code, /if\(terrainBandInstance>0u\)\{o\.material\.w=0\.0;\}return o;/);
  assert.ok(code.includes(BAND_EDGE + 'if(i.material.w>0.5&&terrainBandCovers(i.position.xz)){discard;}'));
  assert.match(code, /@group\(0\) @binding\(9\) var<uniform> terrainBand/);
  // A capture entry's edge alone (no vertex stage) gets only the cut.
  assert.equal(
    bandShader(BAND_EDGE, 9),
    BAND_EDGE + 'if(i.material.w>0.5&&terrainBandCovers(i.position.xz)){discard;}',
  );
  // Every value function ends in a return (Firefox's naga needs it).
  assert.deepEqual(wgslReturnGaps(bandWGSL(0)), []);
  assert.throws(() => bandShader('fn height(position:vec2f)->f32 {', 0), /found no/);
});

test('the GPU buffers hold each cell, its heights and byte weights, and a cover bit for exactly the drawn cells', () => {
  const band = corridorBand({
    heights: lattice,
    spacing: s,
    centreline: [
      [-20, -3],
      [25, 7],
    ],
    halfWidth: 3,
    blend: 2,
  });
  const { cells, table, cover, corner, blocks } = bandBuffers(band, 500),
    f = new Float32Array(cells.buffer),
    n = band.cells.length / 2;
  const [bw, bh] = blocks,
    covered = (i, j) => {
      if (i < 0 || j < 0 || i >> 5 >= bw || j >> 5 >= bh) return false;
      const m = cover[(j >> 5) * bw + (i >> 5)];
      return m !== 0xffffffff && ((cover[bw * bh + m * 32 + (j & 31)] >>> (i & 31)) & 1) === 1;
    };
  for (let c = 0; c < n; c++) {
    const i = cells[7 * c] & 0xffff,
      j = cells[7 * c] >>> 16;
    assert.deepEqual([i + corner[0], j + corner[1]], [band.cells[2 * c], band.cells[2 * c + 1]]);
    for (let k = 0; k < 4; k++) assert.equal(f[7 * c + 1 + k], Math.fround(band.corners[4 * c + k] - 500));
    const w = [0, 1, 2, 3].map((k) => (cells[7 * c + 5] >>> (8 * k)) & 255).concat(cells[7 * c + 6] & 255);
    assert.equal((cells[7 * c + 6] >>> 8) + 1, band.divisions[c]);
    w.forEach((b, k) =>
      assert.equal(Math.fround(b / 255), band.weights[5 * c + k], 'weights are bytes, as heightAt reads them'),
    );
    assert.ok(covered(i, j));
  }
  // A word a piece after the cells: each cell's pieces in order, column and row within its divisions.
  assert.equal(table, 7 * n);
  let k = table;
  for (let c = 0; c < n; c++)
    for (let b = 0; b < band.divisions[c]; b++)
      for (let a = 0; a < band.divisions[c]; a++, k++)
        assert.deepEqual([cells[k] & 0x3fffff, (cells[k] >>> 22) & 31, cells[k] >>> 27], [c, a, b]);
  assert.equal(k, cells.length);
  let drawn = 0;
  for (let j = -2; j < bh * 32 + 2; j++) for (let i = -2; i < bw * 32 + 2; i++) drawn += covered(i, j);
  assert.equal(drawn, n, 'no other cell is covered');
});

/** A streamed terrain on a mock device whose tiles hold `ground` every 8 m, with an optional corridor band. */
async function streamRig(ground, corridor, extra = {}, calls = []) {
  globalThis.GPUBufferUsage ??= { UNIFORM: 64, STORAGE: 128, COPY_DST: 8, VERTEX: 32, INDEX: 16 };
  globalThis.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2 };
  const gpu = mockGPU(),
    T = 64,
    tileSize = 512,
    spacing = tileSize / T,
    engine = { camera: { position: [0, 0, 0] }, gpu: gpu.device },
    layers = Array.from({ length: 4 }, () => ({ height: [-1e4, 1e4], slope: [0, 1], scale: 1 })),
    stream = new TerrainStream(engine, {
      layers,
      tileSize,
      tileTexels: T,
      window: 16,
      heightScale: 1,
      cellSize: 0.5,
      resolution: 256,
      levels: 7,
      corridor,
      ...extra,
      load: async (x, z, signal, at) => {
        calls.push([x, z, at]);
        const heights = new Float32Array(T * T);
        for (let j = 0; j < T; j++)
          for (let i = 0; i < T; i++)
            heights[j * T + i] = ground(x * tileSize + i * spacing, z * tileSize + j * spacing);
        return { heights };
      },
      colors: (device) => device.createTexture({ size: [4, 4, 4], format: 'rgba8unorm', usage: 6 }),
    });
  stream.setup(engine);
  stream.terrain.options.textures(gpu.device);
  await stream.settle();
  stream.onPreUpdate(1 / 24);
  stream.terrain.plan = planRings([0, 0, 0], [0, 0, 0], 0.5, 7);
  return stream;
}

test('a line graded on the 0.5 m corridor, 3 km out: its footings miss the drawn rings, and sit on the drawn band', async () => {
  // The ground the rings draw: the line's grade without its formation (the 8 m tiles and 32 m far cells lose it).
  const coarseGround = (x, z) => 500 + x / 40 + 0.1 * Math.sin(z / 32);
  const line = [
      [2800, 0],
      [3200, 0],
    ],
    band = corridorBand({ heights: lattice, spacing: s, centreline: line, halfWidth: 9 });
  // The line object's footings: ballast toes and crest, drain inverts and mast bases across the formation, graded on
  // the 0.5 m survey (perfect vertex heights), every 10 m along 3 km to 3.1 km out.
  const footings = [];
  for (let x = 3000; x <= 3100; x += 10)
    for (const z of [-8, -6, -4.25, -2, 0, 2.5, 4.25, 6, 8]) footings.push([x, z, bilinear(x, z)]);
  const misses = (stream) =>
    footings.filter(([x, z, y]) => !(Math.abs(stream.drawnHeightAt(x, z) - y) <= 0.005)).length;
  const without = await streamRig(coarseGround),
    withBand = await streamRig(coarseGround, band);
  assert.ok(
    misses(without) > footings.length / 2,
    `without the band ${misses(without)} of ${footings.length} footings miss`,
  );
  assert.equal(misses(withBand), 0, 'with the band every footing is on the drawn ground');
  // Past the band the rings draw as before, and the band's edge meets them: no step across it.
  assert.equal(withBand.drawnHeightAt(3050, 40), without.drawnHeightAt(3050, 40));
  let step = 0;
  for (let z = 9; z < 13; z += 0.01)
    step = Math.max(step, Math.abs(withBand.drawnHeightAt(3050.3, z + 0.01) - withBand.drawnHeightAt(3050.3, z)));
  assert.ok(step < 0.01, `largest change over 1 cm across the band's edge: ${step}`);
  // The terrain draws one instance (a fan of 12 vertices) per band cell after its rings, the band's bindings first.
  const { source } = withBand.terrain.options.textures(mockGPU().device);
  assert.equal(source.instances(), band.cells.length / 2);
  assert.equal(source.entries(20)[0].binding, 20);
  assert.ok(
    source
      .shader(
        'fn height(position:vec2f)->f32 {' + BAND_VERTEX + BAND_POSITION + 'o.material=vec4f(0.9,0,1,1);return o;',
        20,
      )
      .includes('@binding(20) var<uniform> terrainBand'),
  );
  await assert.rejects(streamRig(coarseGround, { bind: 1 }), TypeError);
});

test('a line kilometres long builds from the cells near its segments, the same cells as testing every one (KB-CONTACT-CORRIDORBUILD1)', () => {
  // A zigzag small enough to test every cell of its bounds against every segment: the same cells and weights.
  const zig = [
      [0, 0],
      [30, 12],
      [55, -6],
      [80, 20],
    ],
    small = corridorBand({ heights: lattice, spacing: s, centreline: zig, halfWidth: 3, blend: 2 });
  const seg = (x, z) =>
    Math.min(
      ...zig.slice(1).map(([bx, bz], k) => {
        const [ax, az] = zig[k],
          dx = bx - ax,
          dz = bz - az,
          t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
        return Math.hypot(x - ax - t * dx, z - az - t * dz);
      }),
    );
  const expected = [];
  for (let j = Math.floor(-11 / s); j < Math.ceil(26 / s); j++)
    for (let i = Math.floor(-6 / s); i < Math.ceil(86 / s); i++)
      if (Math.max(0, seg((i + 0.5) * s, (j + 0.5) * s) - 3) < 2 * s) expected.push(i, j);
  assert.deepEqual([...small.cells], expected);
  // A 4.2 km line of 2 m segments over 3 km x 3 km bounds (the Last Train valley's shape): the old builder read every
  // segment for each of its 36 million candidate cells; now each cell reads its bucket's few. Counted, not timed:
  // the centreline's point reads stay within 1,000 a drawn cell (about 150 billion before).
  const points = Array.from({ length: 2101 }, (_, k) => [k * 2 * 0.7071 + 30 * Math.sin(k / 150), k * 2 * 0.7071]);
  let reads = 0,
    limit = Infinity;
  const counted = new Proxy(points, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key) && ++reads > limit)
        throw new Error(`more than ${limit} centreline reads`);
      return target[key];
    },
  });
  limit = (1000 * 4300 * 2 * 10.5) / s / s;
  const long = corridorBand({
    heights: (x, z) => 500 + x / 40 + z / 90,
    spacing: s,
    centreline: counted,
    halfWidth: 8,
  });
  const cells = long.cells.length / 2;
  assert.ok(cells > 2 * 4200 * 2 * 8 && cells < (4300 * 2 * 10.5) / s / s, `${cells} cells`);
  assert.ok(reads <= 1000 * cells, `${reads} reads for ${cells} cells`);
  assert.equal(long.bytes, cells * 28 + long.pieces * 4);
});

test("a stream's tiles sit on its corridor band's source grid, wherever its origin is given (KB-CONTACT-BANDLATTICE1)", async () => {
  // A survey whose samples sit a quarter-metre off the stream's given origin: tiles placed from that origin would sample
  // between them and smooth the band's ground in the rings.
  const band = corridorBand({
    heights: (x, z) => 0.1 * x,
    spacing: 0.5,
    origin: [-1499.75, -499.75],
    centreline: [
      [0, 0],
      [10, 0],
    ],
    halfWidth: 2,
  });
  const calls = [];
  const stream = await streamRig(() => 0, band, { origin: [-2547, -847] }, calls);
  assert.deepEqual(stream.tileOrigin, [-2547.25, -847.25]);
  assert.ok(calls.length > 0);
  for (const [x, z, at] of calls) assert.deepEqual(at, [-2547.25 + x * 512, -847.25 + z * 512]);
  // Without a band the given origin stands.
  const plain = await streamRig(() => 0, undefined, { origin: [-2547, -847] });
  assert.deepEqual(plain.tileOrigin, [-2547, -847]);
});
