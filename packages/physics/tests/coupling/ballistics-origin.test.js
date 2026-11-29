// BallisticsSolver in a large world (BREAK-04 point 6): it steps in its own origin cell, follows the world's floating
// origin without a bit of change, reads a wind grid published in another cell through the cell difference, publishes
// in its own cell, and refuses bodies stepped in another cell.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BoundaryLayerWind } from '@margoengine/weather/boundary-layer';
import { BallisticsSolver, ROUND_SHOT, SHOT_WORDS } from '../../dist/ballistics.js';
import { BoundaryLayerSolver } from '../../dist/boundary-layer.js';
import { Physics, loadKernel } from '../../dist/index.js';
import { PhysicsWorld, RigidSolver, worldMemory } from '../../dist/world.js';

const BALL = { mass: 12.3 * 0.45359237, diameter: 4.52 * 0.0254, drag: ROUND_SHOT };
const bits = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('hex');

async function flight({ cell = [0, 0, 0], windCell = cell, shift, placed = true } = {}) {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, memory: worldMemory(false) });
  const wind = await BoundaryLayerSolver.load();
  const profile = new BoundaryLayerWind({ speed: 12, roughness: 0.03, turbulence: {} });
  // The grid stands in the same place whatever cell the wind solver steps in.
  const east = placed ? (cell[0] - windCell[0]) * 4096 : 0;
  const grid = { cells: [2, 3, 2], origin: [-10 + east, 5, 0], spacing: [20, 5, 400] };
  world.add(wind, { profile: profile.profile, grid });
  const solver = new BallisticsSolver('ballistics', { shots: [BALL], wind: { field: wind.sampleField, ...grid } });
  world.add(solver);
  world.setCell('boundary-layer', windCell).setCell('ballistics', cell);
  solver.fire(0, [0, 10, 0], [5, 30, 300]);
  world.advance(30);
  if (shift) world.shiftOrigin(shift);
  world.advance(30);
  const row = solver.shotRows().slice(0, SHOT_WORDS);
  const ports = solver.exportPorts(60).map((port) => port.cell);
  wind[Symbol.dispose]();
  return { row, ports };
}

test('ballistics origin: a far cell and a floating-origin shift change no bit of a flight', async () => {
  const home = await flight();
  assert.ok(home.row[9] === 1 && home.row[4] > 100, `the ball is in flight: ${[...home.row]}`);
  const far = await flight({ cell: [1000, 0, -1000] });
  assert.equal(bits(far.row), bits(home.row));
  assert.deepEqual(far.ports, [[1000, 0, -1000]], 'it publishes its shots in its own cell');
  const shifted = await flight({ shift: [5, -2, 7] });
  assert.equal(bits(shifted.row), bits(home.row));
  assert.deepEqual(shifted.ports, [[-5, 2, -7]]);
});

test('ballistics origin: a wind grid stepped in the next cell is read where it stands', async () => {
  const home = await flight(),
    next = await flight({ windCell: [1, 0, 0] });
  for (let k = 2; k < 9; k++)
    assert.ok(
      Math.abs(next.row[k] - home.row[k]) <= 1e-9 * Math.max(1, Math.abs(home.row[k])),
      `word ${k}: ${next.row[k]} vs ${home.row[k]}`,
    );
  // The gusts differ along the grid: the same grid left at its old offset reads another wind.
  const misplaced = await flight({ windCell: [1, 0, 0], placed: false });
  assert.ok(Math.abs(misplaced.row[2] - home.row[2]) > 1e-6, 'the test can tell where the grid is read');
});

test('ballistics origin: bodies stepped in another cell are refused, naming the fix', async () => {
  await loadKernel();
  const physics = new Physics(null, { fixedTimestep: 1 / 60 });
  const solver = new BallisticsSolver('ballistics', { shots: [BALL], bodies: true });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics }).add(solver);
  world.setCell('rigid', [0, 1, 0]);
  solver.fire(0, [0, 10, 0], [300, 0, 0]);
  assert.throws(() => world.advance(3), { code: 'state', message: /one cell/ });
  assert.throws(() => new BallisticsSolver('b', { shots: [BALL], originCellSize: 1000 }), { code: 'unsupported' });
});
