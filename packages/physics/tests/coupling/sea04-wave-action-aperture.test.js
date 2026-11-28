import assert from 'node:assert/strict';
import test from 'node:test';
import { QuayPotential } from '../../dist/loads.js';
import { WakeActionAperture } from '../../src/sea/wake-action-aperture.ts';

const gravity = 9.81;
const density = 1025;
const depth = 0.72;
const wavelength = 2.45;
const k = (2 * Math.PI) / wavelength;
const omega = Math.sqrt(gravity * k * Math.tanh(k * depth));
const period = (2 * Math.PI) / omega;
const length = 3.2;
const amplitude = 0.009;
const dt = 1 / 60;
const half = dt / 2;
const surfaceLength = gravity * half * half;

function projection(side, refinement, span = length) {
  const alongX = side === 'minX' || side === 'maxX';
  const cellSize = length / (40 * refinement);
  const count = Math.round(span / cellSize);
  const width = 2 * refinement;
  const cells = alongX ? [count, width] : [width, count];
  const depthCount = 12 * refinement;
  const depths = Array.from({ length: depthCount + 1 }, (_, i) => (depth * i) / depthCount);
  const grid = { cells, cellSize, depths };
  const operator = new QuayPotential(grid);
  let projections = 0;
  const apply = (...args) => {
    projections++;
    return operator.project(...args);
  };
  const options = { side, wavenumber: k, angularFrequency: omega, density, dt, surfaceLength };
  const aperture = new WakeActionAperture(grid, options, apply);
  return { aperture, grid, operator, alongX, projections: () => projections, options };
}

function stepControl(side, refinement, mode) {
  const { aperture, grid, operator, alongX, projections } = projection(
    side,
    refinement,
    mode === 'outgoing' ? 9.6 : length,
  );
  const {
    cells: [nx, nz],
    cellSize: dx,
  } = grid;
  const count = operator.volumeCells;
  const span = (alongX ? nx : nz) * dx;
  const area = dx * dx;
  const interiorX = (index) => {
    const cell = alongX ? index % nx : Math.floor(index / nx);
    return side === 'minX' || side === 'minZ' ? span - (cell + 0.5) * dx : (cell + 0.5) * dx;
  };
  const plane = nx * nz;
  // Open-boundary dose based on the exact carrier and a prescribed outgoing
  // Gaussian envelope, tapered before touching either end at initialization.
  const packet = (x) => {
    const centred = x - 0.55 * span;
    const radius = Math.abs(centred) / (0.52 * wavelength);
    if (radius >= 3.2) return 0;
    const fade = Math.max(0, radius - 2.7) / 0.5;
    return Math.exp(-0.5 * radius ** 2) * (0.5 + 0.5 * Math.cos(Math.PI * fade));
  };
  const carrier = (x) => k * (x - 0.55 * span);
  const eta = Float64Array.from({ length: plane }, (_, i) =>
    mode === 'zero'
      ? 0
      : mode === 'outgoing'
        ? amplitude * packet(interiorX(i)) * Math.cos(carrier(interiorX(i)))
        : amplitude * Math.cos(k * interiorX(i)),
  );
  const trace = Float64Array.from({ length: plane }, (_, i) =>
    mode === 'outgoing' ? ((gravity * amplitude) / omega) * packet(interiorX(i)) * Math.sin(carrier(interiorX(i))) : 0,
  );
  const rise = new Float64Array(plane);
  const phi = new Float64Array(count);
  const phiMid = new Float64Array(count);
  operator.project(trace, rise, undefined, 0, phi);
  let faceTrace = aperture.traceOf(phi, 0);
  let outwardVelocity = 0;

  // Independent analytic vertical mode, integrated over the actual face cells.
  // Start with the cell-centred Green term, then add the kinetic energy of the
  // extrapolated half cell. Check it equals the helper's endpoint face term.
  const norm = grid.depths.slice(1).reduce((sum, upper, i) => {
    const lower = grid.depths[i];
    const modeShape = Math.cosh(k * (depth - (upper + lower) / 2)) / Math.cosh(k * depth);
    return sum + (upper - lower) * modeShape ** 2 * dx * (alongX ? nz : nx);
  }, 0);
  assert.ok(Math.abs(norm - aperture.faceNorm) < 1e-14);
  function energy() {
    let surface = 0;
    for (let i = 0; i < plane; i++) surface += gravity * eta[i] ** 2 + trace[i] * rise[i];
    const greenCell = 0.5 * density * norm * (faceTrace - (dx / 2) * outwardVelocity) * outwardVelocity;
    const halfCell = 0.25 * density * norm * dx * outwardVelocity ** 2;
    const boundary = greenCell + halfCell;
    assert.ok(Math.abs(boundary - aperture.boundaryEnergy(faceTrace, outwardVelocity)) < 8e-15);
    return ((density * area) / 2) * surface + boundary;
  }
  const firstEnergy = energy();
  const firstVolume = area * eta.reduce((sum, value) => sum + value, 0);
  const finiteVolume = () => area * eta.reduce((sum, value) => sum + value, 0);
  const incidentRate = (t) => -0.5 * gravity * amplitude * Math.cos(k * length + omega * t);
  // Travelling components of the analytic standing control satisfying the solid inland wall.
  const outgoingRate = (t) => -0.5 * gravity * amplitude * Math.cos(k * length - omega * t);
  const mid = new Float64Array(plane);
  const riseMid = new Float64Array(plane);
  // Let the carrier at the back of the main packet reach the face.
  const groupSpeed = (gravity / (2 * omega)) * (Math.tanh(k * depth) + (k * depth) / Math.cosh(k * depth) ** 2);
  const outgoingDuration = (0.45 * span + 2 * 0.52 * wavelength) / groupSpeed;
  const duration = mode === 'standing' ? 1.15 * period : mode === 'zero' ? period / 16 : outgoingDuration;
  const steps = Math.ceil(duration / dt);
  let incoming = 0;
  let outgoing = 0;
  let movedWater = 0;
  let workError = 0;
  let volumeError = 0;
  let waveError = 0;
  let edgeError = 0;
  let absoluteEnergy = 0;
  let exactOutgoing = 0;
  let fieldScale = 0;
  for (let step = 0; step < steps; step++) {
    const centre = (step + 0.5) * dt;
    const endpoint = (step + 1) * dt;
    for (let i = 0; i < plane; i++) mid[i] = trace[i] - half * gravity * eta[i];
    const priorEnergy = energy();
    const forcing = mode === 'standing' ? incidentRate(centre) : 0;
    const result = aperture.project(mid, riseMid, undefined, phiMid, faceTrace, outwardVelocity, forcing);
    assert.ok(result.incidentWork >= 0 && result.outgoingWork >= 0);
    if (mode !== 'standing') assert.equal(result.incidentWork, 0);
    assert.ok(Math.abs(aperture.traceOf(phiMid, result.midpointNormalVelocity) - result.midpointTrace) < 3e-14);
    if (mode === 'standing') {
      const referenceSpeed = ((k * gravity * amplitude) / omega) * Math.sin(k * length) * Math.sin(omega * centre);
      edgeError = Math.max(edgeError, Math.abs(referenceSpeed - result.midpointNormalVelocity));
      exactOutgoing += aperture.incidentWorkScale * outgoingRate(centre) ** 2;
    }
    faceTrace = result.endpointTrace;
    outwardVelocity = result.endpointNormalVelocity;
    for (let i = 0; i < plane; i++) {
      eta[i] += dt * riseMid[i];
      trace[i] = 2 * (mid[i] - surfaceLength * riseMid[i]) - trace[i];
      rise[i] = 2 * riseMid[i] - rise[i];
      if (mode === 'standing') {
        const expected = amplitude * Math.cos(k * interiorX(i)) * Math.cos(omega * endpoint);
        waveError += (eta[i] - expected) ** 2;
        fieldScale += expected ** 2;
      }
    }
    for (let i = 0; i < count; i++) phi[i] = 2 * phiMid[i] - phi[i];
    assert.ok(Math.abs(aperture.traceOf(phi, outwardVelocity) - faceTrace) < 5e-14);
    const accepted = energy();
    // Independent spatial Green energy, including the reconstructed outer half cell.
    workError = Math.max(workError, Math.abs(accepted - priorEnergy - (result.incidentWork - result.outgoingWork)));
    volumeError = Math.max(volumeError, Math.abs(finiteVolume() - firstVolume + movedWater + result.outwardVolume));
    incoming += result.incidentWork;
    outgoing += result.outgoingWork;
    movedWater += result.outwardVolume;
    absoluteEnergy = Math.max(absoluteEnergy, Math.abs(accepted));
  }
  assert.equal(projections(), steps + 1, 'One unit response plus one bulk projection for each midpoint.');
  return {
    steps,
    firstEnergy,
    endEnergy: energy(),
    incoming,
    outgoing,
    exactOutgoing,
    waveError: fieldScale ? Math.sqrt(waveError / fieldScale) : 0,
    edgeError,
    workError,
    volumeError,
    movedWater,
    absoluteEnergy,
  };
}

test('the rank-one aperture on a quiet finite-depth face has no signed work or volume', () => {
  const zero = stepControl('maxZ', 1, 'zero');
  assert.equal(zero.absoluteEnergy, 0);
  assert.equal(zero.incoming, 0);
  assert.equal(zero.outgoing, 0);
  assert.equal(zero.movedWater, 0);
});

test('a generated finite-depth standing wave converges with exact signed incoming and outgoing work', (t) => {
  const coarse = stepControl('minX', 1, 'standing');
  const fine = stepControl('maxZ', 2, 'standing');
  t.diagnostic(JSON.stringify({ coarse, fine }));
  for (const wave of [coarse, fine]) {
    assert.ok(wave.incoming > 0 && wave.outgoing > 0);
    assert.ok(wave.workError < 1e-8 * wave.firstEnergy);
    assert.ok(wave.volumeError < 1e-11);
  }
  // This resolved tank compares one unchanged analytic mode at successively finer x and depth spacing.
  assert.ok(fine.waveError < coarse.waveError && fine.waveError < 0.025);
  assert.ok(fine.edgeError < coarse.edgeError && fine.edgeError < (0.025 * k * gravity * amplitude) / omega);
  assert.ok(Math.abs(fine.outgoing / fine.exactOutgoing - 1) < 0.025);
});

test('with zero incoming signal, a resolved outgoing finite-depth packet exports its energy', (t) => {
  const wave = stepControl('maxX', 1, 'outgoing');
  t.diagnostic(JSON.stringify(wave));
  assert.equal(wave.incoming, 0);
  assert.ok(wave.outgoing > 0.75 * wave.firstEnergy && wave.outgoing <= wave.firstEnergy);
  assert.ok(wave.endEnergy < 0.25 * wave.firstEnergy);
  assert.ok(wave.workError < 1e-8 * wave.firstEnergy);
  assert.ok(wave.volumeError < 1e-11);
});

test('a rejected aperture stage leaves caller outputs and source untouched', () => {
  const { aperture, grid, options, operator } = projection('minZ', 1);
  const n = operator.surfaceCells;
  const v = operator.volumeCells;
  const surface = new Float64Array(n);
  const rise = new Float64Array(n).fill(4);
  const source = new Float64Array(v).fill(0.2);
  const bulk = new Float64Array(v).fill(9);
  assert.throws(() => aperture.project(surface, rise, source, bulk, 0, 0, Number.MAX_VALUE), /finite.*#physics-wake/);
  assert.ok(rise.every((value) => value === 4));
  assert.ok(bulk.every((value) => value === 9));
  assert.ok(source.every((value) => value === 0.2));
  const wet = new Uint8Array(v).fill(1);
  wet[0] = 0;
  assert.throws(
    () => new WakeActionAperture({ ...grid, wet }, options, operator.project.bind(operator)),
    /every column and layer.*#physics-wake/,
  );
});
