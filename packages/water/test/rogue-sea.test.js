import assert from 'node:assert/strict';
import test from 'node:test';
import { NonlinearSea } from '@margoengine/physics/rogue';
import { jonswap } from '@margoengine/physics/waves';
import { rogueSource } from '../dist/rogue-sea.js';

const depth = 28;
function spectrum() {
  const frequencies = Float64Array.from({ length: 21 }, (_, i) => 0.12 + 0.017 * i);
  const directions = Float64Array.from({ length: 24 }, (_, i) => -Math.PI + (i * 2 * Math.PI) / 24);
  return jonswap(
    { height: 0.72, period: 4.35, direction: 0.82, peakedness: 4.5 },
    { frequencies, directions, energy: new Float64Array(frequencies.length * directions.length), depth, density: 1000 },
    9.81,
  );
}

test('the drawn rogue crest equals NonlinearSea at the same point and time', () => {
  const event = { position: [0.28, -0.56], time: 4, crest: 1.35 };
  const sea = new NonlinearSea({ spectrum: spectrum(), components: 12, seed: 52, rogues: [event] });
  // 81 x 65 cells over 90.72 x 72.8 m, centred on the origin: a cell centre sits on the event's place.
  const size = [90.72, 72.8],
    cells = [81, 65],
    origin = size.map((s) => -s / 2);
  let t = 0;
  const source = rogueSource(sea, { cells, origin, size, depth, time: () => t });
  assert.deepEqual(source.shape, { columns: 81, rows: 65, width: 90.72, depth: 72.8, centre: [0, 0] });
  const dx = size[0] / cells[0],
    dz = size[1] / cells[1],
    out = { depth: 0, surface: 0, velocity: [0, 0] };
  const i = Math.floor((event.position[0] - origin[0]) / dx),
    j = Math.floor((event.position[1] - origin[1]) / dz),
    x = origin[0] + (i + 0.5) * dx,
    z = origin[1] + (j + 0.5) * dz;
  for (t of [0, 3.5, 4, 4.25]) {
    source.sample(x, z, out);
    assert.equal(out.surface, sea.elevation(x, z, t), `crest cell at ${t} s`);
    assert.equal(out.depth, depth + out.surface);
    assert.deepEqual(out.velocity, [0, 0]);
    // The mirror stores the depth and the bed as float32: the drawn height is the sea's to float32 precision.
    const drawn = Math.fround(out.depth) + Math.fround(out.surface - out.depth);
    assert.ok(Math.abs(drawn - out.surface) < 4e-6, `drawn ${drawn} sea ${out.surface}`);
  }
  // At the event the crest is the rogue placed there, well above the sea's significant height (a rogue: > 1.25 Hs).
  t = event.time;
  const crest = source.sample(event.position[0], event.position[1], out).surface;
  assert.ok(Math.abs(crest - sea.elevation(...event.position, event.time)) === 0);
  assert.ok(crest > 1.25 * sea.statistics.significantHeight, `crest ${crest} Hs ${sea.statistics.significantHeight}`);
});

test('an offset moves the grid in the sea; bad grids are refused', () => {
  const sea = new NonlinearSea({ spectrum: spectrum(), components: 8, seed: 3, rogues: false });
  const source = rogueSource(sea, { cells: [4, 4], origin: [0, 0], size: [8, 8], offset: [100, -50], time: () => 2 });
  const out = { depth: 0, surface: 0, velocity: [0, 0] };
  assert.equal(source.sample(1, 1, out).surface, sea.elevation(101, -49, 2));
  for (const bad of [{ cells: [1, 4] }, { size: [0, 8] }, { depth: -1 }, { origin: [NaN, 0] }])
    assert.throws(() => rogueSource(sea, { cells: [4, 4], origin: [0, 0], size: [8, 8], ...bad }), RangeError);
  assert.throws(
    () => rogueSource({}, { cells: [4, 4], origin: [0, 0], size: [8, 8] }),
    (e) => e.code === 'state',
  );
});
