import assert from 'node:assert/strict';
import test from 'node:test';
import { SmokeFlowSolver } from '../../dist/smoke-flow.js';
import { PhysicsWorld, regionWords, worldMemory } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const cells = [8, 8, 3];
const spacing = 0.25;
const referenceTemperature = 293;
const gravity = [0, -9.81, 0];
const zero = [0, 0, 0];
const level = 1;
const frequency = 120;
const dt = 1 / frequency;
const oneStepPerFrame = { num: frequency, den: 1 };
const pressureRatio = 1e-8;
const room = { cells, spacing, referenceTemperature };
const door = { faceX: 4, y: [1, 7], z: [1, 2] };
const cellCount = cells.reduce((total, n) => total * n, 1);
const hotHalf = (value) =>
  Float64Array.from({ length: cellCount }, (_, index) => (index % cells[0] < door.faceX ? value : 0));
const sum = (values) => values.reduce((total, value) => total + value, 0);
const maxAbs = (values) => values.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0);
const near = (actual, expected, tolerance) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} versus ${expected} ± ${tolerance}`);

// Read the authored MAC layout independently of the solver's pressure work counters.
function xFace(i, j, k, [nx, ny]) {
  return i + (nx + 1) * (j + ny * k);
}

function maxDivergence({ u, v, w }, [nx, ny, nz], h) {
  let maximum = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const ui = xFace(i, j, k, [nx, ny]);
        const vi = i + nx * (j + (ny + 1) * k);
        const wi = i + nx * (j + ny * k);
        const delta = u[ui + 1] - u[ui] + (v[vi + nx] - v[vi]) + (w[wi + nx * ny] - w[wi]);
        maximum = Math.max(maximum, Math.abs(delta / h));
      }
  return maximum;
}

function openingFlow(u, opening) {
  const slice = { upper: 0, lower: 0, outward: 0, inward: 0 };
  const middle = (opening.y[0] + opening.y[1]) / 2;
  const area = spacing ** 2;
  for (let k = 0; k < cells[2]; k++)
    for (let j = 0; j < cells[1]; j++) {
      const velocity = u[xFace(opening.faceX, j, k, cells)];
      const aperture = j >= opening.y[0] && j < opening.y[1] && k >= opening.z[0] && k < opening.z[1];
      if (!aperture) {
        assert.equal(velocity, 0, 'the solid divider face remains impermeable');
        continue;
      }
      const flux = velocity * area;
      if (j >= middle) slice.upper += flux;
      else slice.lower += flux;
      slice.outward += Math.max(0, flux);
      slice.inward -= Math.min(0, flux);
    }
  return slice;
}

function scene(
  solver,
  params,
  { presentation = oneStepPerFrame, shared = false, cell = zero, acceleration = gravity } = {},
) {
  const world = new PhysicsWorld({ rate: presentation, gravity: acceleration, memory: worldMemory(shared) });
  world.add(solver, params, cell);
  return { solver, world };
}

async function make(params, options) {
  return scene(await SmokeFlowSolver.load({ rate: level }), params, options);
}

function assertScalarPort(world, field, expected, cell = zero) {
  const port = world.fields.port(field.name);
  assert.equal(port.region.layout, 1);
  assert.equal(port.region.type, 'f64');
  assert.deepEqual(port.cell, cell);
  assert.deepEqual(regionWords(world.memory, port.region), expected);
}

function assertSnapshot(world, expected) {
  const actual = world.takeSnapshot();
  assert.equal(actual.hash, expected.hash);
  assert.deepEqual(actual.bytes, expected.bytes);
}

test('uniform heating projects to hydrostatic rest in a sealed room', async () => {
  const anomaly = 25;
  const initial = {
    density: new Float64Array(cellCount).fill(0.125),
    temperature: new Float64Array(cellCount).fill(anomaly),
  };
  const { solver, world } = await make({ ...room, initial });
  world.advance(1);
  const work = solver.work();
  const velocity = solver.velocities();
  const forceImpulse = -gravity[1] * (anomaly / referenceTemperature) * dt;
  const firstAndLastCellDivergence = forceImpulse / spacing;
  near(work.divergenceBefore, firstAndLastCellDivergence, 16 * Number.EPSILON * firstAndLastCellDivergence);
  const certificate = pressureRatio * Math.max(1, work.divergenceBefore);
  assert.ok(work.iterations > 0, 'project a genuinely nonzero buoyancy kick');
  assert.ok(work.divergenceAfter <= certificate);
  near(maxDivergence(velocity, cells, spacing), work.divergenceAfter, 32 * Number.EPSILON);
  // Each face in the hydrostatic pressure profile accumulates at most one residual per grid cell along an axis.
  for (const component of Object.values(velocity)) {
    const residualVelocity = certificate * spacing * Math.max(...cells);
    assert.ok(maxAbs(component) <= residualVelocity);
  }
  near(sum(solver.density()), sum(initial.density), 16 * Number.EPSILON * sum(initial.density));
  near(sum(solver.temperature()), sum(initial.temperature), 16 * Number.EPSILON * sum(initial.temperature));
  assert.equal(work.doorInflow, 0);
  assert.equal(work.doorOutflow, 0);
});

test('a four-cell circulation retains one quarter of the buoyant face impulse per edge', async () => {
  const smallRoom = [2, 2, 2];
  const anomaly = 25;
  const initial = { temperature: Float64Array.of(anomaly, 0, anomaly, 0, anomaly, 0, anomaly, 0) };
  const { solver, world } = await make({ ...room, cells: smallRoom, initial });
  world.advance(1);
  const { u, v, w } = solver.velocities();
  const impulse = -gravity[1] * (anomaly / referenceTemperature) * dt;
  // Each z slice has an identical closed loop. Pressure gradients telescope around the four edges.
  // Continuity gives the same oriented speed on each edge, so the loop keeps one quarter of its one nonzero kick.
  const expected = impulse / 4;
  const residual = maxDivergence({ u, v, w }, smallRoom, spacing);
  assert.ok(residual <= pressureRatio);
  const tolerance = 3 * spacing * residual + 32 * Number.EPSILON * impulse;
  for (let k = 0; k < smallRoom[2]; k++) {
    const bottom = u[xFace(1, 0, k, smallRoom)];
    const top = u[xFace(1, 1, k, smallRoom)];
    const left = v[2 + 6 * k];
    const right = v[3 + 6 * k];
    near(top, expected, tolerance);
    near(-bottom, expected, tolerance);
    near(left, expected, tolerance);
    near(-right, expected, tolerance);
  }
  assert.ok(maxAbs(w) <= tolerance);
});

test('an open doorway carries warm upper outflow and cool return flow while preserving vapor inventory', async () => {
  const initial = { density: hotHalf(1), temperature: hotHalf(25) };
  const opensAt = 0.125;
  const closesAt = 0.375;
  const doorway = { ...door, opensAt, closesAt };
  const subject = await make({ ...room, initial, doorway });
  const sealed = await make({ ...room, initial, doorway: { ...door, opensAt: 1 } });
  subject.world.advance(15);
  assert.deepEqual(openingFlow(subject.solver.velocities().u, door), { upper: 0, lower: 0, outward: 0, inward: 0 });
  const closed = subject.world.takeSnapshot();
  subject.world.advance(36);
  sealed.world.advance(36);
  const { solver, world } = subject;
  const velocities = solver.velocities();
  const open = openingFlow(velocities.u, door);
  assert.ok(open.upper > 0, 'warm vapor exits through the upper part of the doorway');
  assert.ok(open.lower < 0, 'cool air returns through the lower part of the doorway');
  assert.ok(open.outward > 0 && open.inward > 0);
  assert.deepEqual(openingFlow(sealed.solver.velocities().u, door), { upper: 0, lower: 0, outward: 0, inward: 0 });
  assert.equal(sealed.solver.work().doorOutflow, 0);
  const work = solver.work();
  const roundoff = 64 * Number.EPSILON;
  near(work.doorOutflow, open.outward, roundoff);
  near(work.doorInflow, open.inward, roundoff);
  const measuredResidual = maxDivergence(velocities, cells, spacing);
  const leftVolume = door.faceX * cells[1] * cells[2] * spacing ** 3;
  // Discrete divergence theorem for the left chamber, where only the doorway can carry flux.
  near(open.outward, open.inward, measuredResidual * leftVolume + roundoff);
  assert.ok(measuredResidual <= pressureRatio * Math.max(1, work.divergenceBefore) + roundoff);
  assert.ok(work.maxCourant > 0 && work.maxCourant <= 1);
  const density = solver.density();
  const rightVolume = (values) =>
    values.reduce((amount, value, index) => amount + (index % cells[0] >= door.faceX ? value * spacing ** 3 : 0), 0);
  assert.ok(rightVolume(density) > 0);
  assert.equal(rightVolume(sealed.solver.density()), 0);
  assert.ok(density.every((value) => Number.isFinite(value) && value >= 0));
  const accumulatedRoundoff = 16 * Number.EPSILON * cellCount * 36;
  near(sum(density), sum(initial.density), accumulatedRoundoff);
  near(sum(solver.temperature()), sum(initial.temperature), accumulatedRoundoff * 25);
  assertScalarPort(world, solver.densityField, density);
  assertScalarPort(world, solver.temperatureField, solver.temperature());
  const moving = world.takeSnapshot();
  world.advance(46);
  assert.deepEqual(openingFlow(solver.velocities().u, door), { upper: 0, lower: 0, outward: 0, inward: 0 });
  assert.ok(rightVolume(solver.density()) > 0, 'closing the opening preserves the transferred vapor');
  world.restoreSnapshot(closed.bytes);
  world.advance(36);
  assertSnapshot(world, moving);
});

test('partial-tick source cues conserve the authored mass and thermal anomaly in still air', async () => {
  const sourceCells = [4, 3, 2];
  const count = 24;
  const density = Float64Array.from({ length: count }, (_, index) => 0.25 * (1 + (index % 5)));
  const temperature = Float64Array.from({ length: count }, (_, index) => 0.125 * ((index % 7) - 3));
  const startsAt = 1 / 128;
  const endsAt = 13 / 128;
  const { solver, world } = await make(
    { ...room, cells: sourceCells, source: { density, temperature, startsAt, endsAt } },
    { acceleration: zero },
  );
  const check = (duration) => {
    const actualDensity = solver.density();
    const actualTemperature = solver.temperature();
    for (let index = 0; index < count; index++) {
      near(actualDensity[index], density[index] * duration, 64 * Number.EPSILON);
      near(actualTemperature[index], temperature[index] * duration, 64 * Number.EPSILON);
    }
    const volume = spacing ** 3;
    near(sum(actualDensity) * volume, sum(density) * duration * volume, 64 * Number.EPSILON);
    near(sum(actualTemperature) * volume, sum(temperature) * duration * volume, 64 * Number.EPSILON);
    for (const velocity of Object.values(solver.velocities())) assert.equal(maxAbs(velocity), 0);
    const copy = solver.density();
    copy.fill(0);
    assertScalarPort(world, solver.densityField, actualDensity);
    assert.deepEqual(solver.density(), actualDensity);
  };
  world.advance(1);
  check(dt - startsAt);
  world.advance(30);
  check(endsAt - startsAt);
});

test('cancelled loading and malformed setup provide repairable failures', async () => {
  const cancelled = new Error('cancel smoke kernel loading');
  const controller = new AbortController();
  controller.abort(cancelled);
  await assert.rejects(SmokeFlowSolver.load({ signal: controller.signal }), (error) => error === cancelled);
  const solver = await SmokeFlowSolver.load({ rate: level });
  const world = new PhysicsWorld({ rate: oneStepPerFrame, gravity: zero, memory: worldMemory(false) });
  assert.throws(() => world.add(solver, { ...room, initial: { density: Float64Array.of(1) } }), {
    name: 'MargoError',
    code: 'state',
    message: /Supply one.*density value per matching grid location.*#physics-smoke-flow/,
  });
  world.add(solver, room);
  world.advance(1);
  assert.deepEqual(solver.density(), new Float64Array(cellCount));
});

test('late Courant refusal leaves the accepted velocity, scalar ports and work unchanged', async () => {
  for (const shared of [false, true]) {
    const { solver, world } = await make(
      {
        ...room,
        spacing: 1 / 65536,
        initial: { density: hotHalf(0.5) },
        source: { density: hotHalf(1), temperature: hotHalf(30 / dt), startsAt: dt, endsAt: 2 * dt },
      },
      { shared },
    );
    world.advance(1);
    assert.equal(solver.work().maxCourant, 0);
    const accepted = world.takeSnapshot();
    const work = solver.work();
    const density = solver.density();
    const temperature = solver.temperature();
    assert.throws(() => solver.step({ tick: 1, level, seed: 1, cell: zero, inputs: new Map() }, dt), {
      name: 'MargoError',
      code: 'state',
      message: /Increase the dyadic rate or reduce authored speed and buoyancy.*#physics-smoke-flow/,
    });
    assertSnapshot(world, accepted);
    assert.deepEqual(solver.work(), work);
    assertScalarPort(world, solver.densityField, density);
    assertScalarPort(world, solver.temperatureField, temperature);
    for (const velocity of Object.values(solver.velocities())) assert.equal(maxAbs(velocity), 0);
  }
});

test('the same vapor cue replays at 24, 30 and 60 fps and across plain and shared memory', async () => {
  const origin = [0.125, -0.375, 0.25];
  const params = {
    ...room,
    origin,
    initial: { density: hotHalf(0.25), temperature: hotHalf(20) },
    doorway: { ...door, opensAt: 0.125, closesAt: 0.75 },
  };
  const first = [-211, 19, -48];
  const delta = [37, -11, 52];
  const shifted = [-248, 30, -100];
  const solvers = await Promise.all(Array.from({ length: 5 }, () => SmokeFlowSolver.load({ rate: level })));
  const attach = (presentation, shared = false) => scene(solvers.pop(), params, { presentation, cell: first, shared });
  frameRateIndependent((presentation) => attach(presentation).world);
  seekEqualsContinuous(() => attach({ num: 24, den: 1 }).world, { frames: 24, at: 8 });

  const authored = await make(params, { cell: first });
  const shared = await make(params, { cell: first, shared: true });
  authored.world.advance(25);
  const checkpoint = authored.world.takeSnapshot();
  authored.world.advance(120);
  shared.world.advance(120);
  assertSnapshot(shared.world, authored.world.takeSnapshot());
  authored.world.restoreSnapshot(checkpoint.bytes);
  const cellIs = (cell) => {
    const { solver, world } = authored;
    assert.deepEqual(solver.grid(), { cells, spacing, origin, cell });
    for (const [field, values] of [
      [solver.densityField, solver.density()],
      [solver.temperatureField, solver.temperature()],
    ])
      assertScalarPort(world, field, values, cell);
    for (const port of solver.exportPorts(world.tick)) assert.deepEqual(port.cell, cell);
  };
  cellIs(first);
  authored.world.shiftOrigin(delta);
  cellIs(shifted);
  const shiftedCheckpoint = authored.world.takeSnapshot();
  authored.world.advance(120);
  const shiftedFinal = authored.world.takeSnapshot();
  assert.deepEqual(authored.solver.density(), shared.solver.density());
  assert.deepEqual(authored.solver.temperature(), shared.solver.temperature());
  assert.deepEqual(authored.solver.velocities(), shared.solver.velocities());
  authored.world.restoreSnapshot(shiftedCheckpoint.bytes);
  cellIs(shifted);
  authored.world.advance(120);
  assertSnapshot(authored.world, shiftedFinal);
});

test('a signed 12,288-cell chamber preserves inventories and exact native replay', async () => {
  const grid = [32, 24, 16];
  const [nx, ny, nz] = grid;
  const count = nx * ny * nz;
  const h = 0.125;
  const frames = 12;
  const activeDoor = { faceX: nx / 2, y: [2, ny - 2], z: [3, nz - 3] };
  const density = new Float64Array(count);
  const temperature = new Float64Array(count);
  for (let index = 0; index < count; index++) {
    if (index % nx < activeDoor.faceX) {
      density[index] = 0.25;
      temperature[index] = 24;
    }
  }
  const localCell = [-312, 23, 117];
  const params = { cells: grid, spacing: h, initial: { density, temperature }, doorway: activeDoor };
  const plain = await make(params, { cell: localCell });
  const shared = await make(params, { cell: localCell, shared: true });
  plain.world.advance(4);
  const restart = plain.world.takeSnapshot();
  plain.world.advance(frames);
  shared.world.advance(frames);
  const checked = plain.world.takeSnapshot();
  assertSnapshot(shared.world, checked);
  const work = plain.solver.work();
  assert.ok(work.iterations > 0 && work.iterations <= count);
  const certificate = pressureRatio * Math.max(1, work.divergenceBefore);
  assert.ok(maxDivergence(plain.solver.velocities(), grid, h) <= certificate);
  assert.ok(work.doorOutflow > 0 && work.doorInflow > 0);
  const halfChamberVolume = activeDoor.faceX * ny * nz * h * h * h;
  near(work.doorOutflow, work.doorInflow, certificate * halfChamberVolume);
  // Each tick combines up to six face contributions and a retained amount.
  // Allow that many round-off contributions per frame and per cell in each final reduction.
  const roundoff = 16 * Number.EPSILON * frames * count;
  near(sum(plain.solver.density()), sum(density), roundoff * sum(density));
  near(sum(plain.solver.temperature()), sum(temperature), roundoff * sum(temperature));
  plain.world.restoreSnapshot(restart.bytes);
  plain.world.advance(frames);
  assertSnapshot(plain.world, checked);
});
