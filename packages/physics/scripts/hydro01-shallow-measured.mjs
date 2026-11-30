// After building Physics, download SPHERIC_Test2.zip from https://www.spheric-sph.org/tests/test-02
// and extract only test_case_2_exp_data.xls. Install xlrd 2.0.2 in the Python environment used below.
// node scripts/run-with-timeout.mjs --max=2 -- node packages/physics/scripts/hydro01-shallow-measured.mjs <file.xls>
// Set PYTHON to the Python executable if it is not named python.
//
// K. M. T. Kleefsman, G. Fekken, A. E. P. Veldman, B. Iwanowski and B. Buchner (2005),
// “A Volume-of-Fluid based simulation method for wave impact problems”, JCP 206, 363–393,
// https://doi.org/10.1016/j.jcp.2004.12.007, §7 and Fig. 19. Use the MARIN experimental data.
// R. Issa and D. Violeau (2006), ERCOFTAC SPHERIC Test 2 v1.1, §3.1, Figs. 6–7 provide the
// finer coordinate dimensions. The historic Groningen page rounds them. No data are bundled.
// Archive SHA-256 a2ad06e367f61c70351f3d66a8dc5041b53972e3a3aecebe0e06efdd62bf6d1.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { findPython } from '../../../scripts/support/find-python.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { bedSurface } from '../dist/earth.js';
import { ShallowWaterSolver } from '../dist/hydro.js';
import { PhysicsWorld } from '../dist/world.js';

const WORKBOOK_SHA256 = '8126f8c8f6effb9e8bfb245a2d098186e9ebee2ef6e75fcb1b3166af17883d8c';
const [sourceFile, ...extraArguments] = process.argv.slice(2);
assert.ok(sourceFile && extraArguments.length === 0, 'Pass the original SPHERIC Test 02 test_case_2_exp_data.xls.');

const WIDTH = 3.22;
const DEPTH = 1;
const GATE_X = 0.744 + 1.248;
const HEAD = 0.55;
const BOX = { min: [0.744 - 0.161 / 2, -0.403 / 2], max: [0.744 + 0.161 / 2, 0.403 / 2], height: 0.161 };
const GAUGES = [
  { name: 'H2', x: 0.496 * 2, z: 0, marker: 0.01, sign: 1 },
  { name: 'H4', x: 0.496 * 3 + 1.15, z: 0, marker: HEAD - 0.01, sign: -1 },
];
const RATE = 60;
const END = 6;
const FIRST_RETURN = 1.8;
const GRIDS = [
  [80, 25],
  [160, 50],
];

function forecast([columns, rows]) {
  const spacing = WIDTH / columns;
  const bed = bedSurface(
    { columns, rows, width: WIDTH, depth: DEPTH, centre: [WIDTH / 2, 0] },
    new Float64Array((columns + 1) * (rows + 1)),
  );
  const water = new ShallowWaterSolver();
  const world = new PhysicsWorld({ rate: { num: RATE, den: 1 }, gravity: [0, -9.81, 0] }).add(water, {
    bed,
    // Exact initial volume from a cell average across the gate. Its release is instantaneous.
    depth: (x) => (HEAD * Math.min(spacing, Math.max(0, x + spacing / 2 - GATE_X))) / spacing,
    buildings: [BOX],
    roughness: 0,
  });
  const volume = (WIDTH - GATE_X) * DEPTH * HEAD;
  assert.ok(Math.abs(water.volume() - volume) < 1e-12);
  const history = [];
  for (let tick = 0; tick <= END * RATE; tick++) {
    world.advance(tick);
    history.push([tick / RATE, ...GAUGES.map(({ x, z }) => water.sample(x, z).surface)]);
  }
  const volumeResidual = water.volume() - volume;
  assert.ok(Math.abs(volumeResidual) < 1e-11, 'The closed flume conserves deposited water to rounding.');
  return { history, volumeResidual, substeps: water.work.substeps };
}

function readMeasurements() {
  const sha256 = createHash('sha256').update(readFileSync(sourceFile)).digest('hex');
  assert.equal(sha256, WORKBOOK_SHA256, 'Use the original experimental workbook from SPHERIC Test 02.');
  const rows = JSON.parse(
    execFileSync(
      python(),
      [
        '-c',
        `
import json
import sys
import xlrd

sheet = xlrd.open_workbook(sys.argv[1]).sheet_by_name("Experimental_data")
columns = [sheet.row_values(0).index(label) for label in ["Time (s)", "H2 (m)", "H4 (m)"]]
print(json.dumps([[sheet.cell_value(row, column) for column in columns] for row in range(1, sheet.nrows)]))
`,
        sourceFile,
      ],
      { encoding: 'utf8', timeout: 20_000 },
    ),
  );
  assert.equal(rows.length, 7395);
  assert.ok(rows.every((row, i) => row.every(Number.isFinite) && (!i || rows[i - 1][0] < row[0])));
  return rows;
}

function observationAt(rows, time, column) {
  let lo = 0;
  let hi = rows.length - 1;
  assert.ok(rows[lo][0] <= time && time <= rows[hi][0]);
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (rows[mid][0] <= time) lo = mid;
    else hi = mid;
  }
  const a = rows[lo];
  const b = rows[hi];
  return a[column] + ((time - a[0]) / (b[0] - a[0])) * (b[column] - a[column]);
}

function crossing(rows, column, { marker, sign }) {
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1];
    const b = rows[i];
    if ((a[column] - marker) * sign < 0 && (b[column] - marker) * sign >= 0) {
      return a[0] + ((marker - a[column]) / (b[column] - a[column])) * (b[0] - a[0]);
    }
  }
  return null;
}

function rms(errors) {
  return Math.sqrt(errors.reduce((sum, v) => sum + v * v, 0) / errors.length);
}

// The experimental traces are never read until both model forecasts have completed.
const [coarse, fine] = GRIDS.map(forecast);
const observations = readMeasurements();
const measured = fine.history
  .slice(1)
  .map(([time]) => [time, observationAt(observations, time, 1), observationAt(observations, time, 2)]);
const gauges = GAUGES.map((gauge, index) => {
  const column = index + 1;
  const windows = [
    ['first wave', (time) => time <= FIRST_RETURN],
    ['after wall return', (time) => time > FIRST_RETURN],
  ].map(([label, keep]) => {
    const rows = measured.filter(([time]) => keep(time));
    const error = (run) =>
      rms(rows.map(([time, ...levels]) => run.history[Math.round(time * RATE)][column] - levels[index]));
    return {
      label,
      samples: rows.length,
      coarseRmsMetres: error(coarse),
      fineRmsMetres: error(fine),
      gridDeltaRmsMetres: rms(
        rows.map(([time]) => {
          const tick = Math.round(time * RATE);
          return fine.history[tick][column] - coarse.history[tick][column];
        }),
      ),
    };
  });
  return {
    ...gauge,
    windows,
    markerSeconds: {
      observed: crossing(observations, column, gauge),
      coarse: crossing(coarse.history, column, gauge),
      fine: crossing(fine.history, column, gauge),
    },
  };
});
console.log(
  JSON.stringify(
    {
      source: 'MARIN, Kleefsman et al. (2005), original SPHERIC Test 02 experimental workbook',
      workbookSha256: WORKBOOK_SHA256,
      sampleSpacingSeconds: (observations.at(-1)[0] - observations[0][0]) / (observations.length - 1),
      measurements: observations.length,
      spacingMetres: GRIDS.map(([columns, rows]) => [WIDTH / columns, DEPTH / rows]),
      volumeResidualCubicMetres: [coarse.volumeResidual, fine.volumeResidual],
      substeps: [coarse.substeps, fine.substeps],
      gauges,
      limits:
        'Two-dimensional hydrostatic flow, instantaneous release, centre-cell obstacle, smooth zero-Manning limit. No reported gauge uncertainty. Marker levels are fixed 10 mm changes, with timing read at the archive clock and no alignment fit.',
    },
    null,
    2,
  ),
);

// The Python that reads the source: PYTHON when set, else the first interpreter that imports xlrd.
function python() {
  const found = process.env.PYTHON ?? findPython({ modules: ['xlrd'] });
  if (!found) throw new Error('No Python that imports xlrd was found; install it or set PYTHON.');
  return found;
}
