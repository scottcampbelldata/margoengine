// LIFE-04 point 3: GPUFlock's member defaults are measured animals in metres and seconds, the European starling
// (Ballerini et al. 2008, Animal Behaviour 76 Table 1 and PNAS 105) for 'bird' and the rummy-nose tetra (Calovi et al.
// 2018, PLoS Comput Biol 14) for 'fish'; every option passed still replaces its default.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFlockState,
  DEFAULT_FLOCK_OPTIONS,
  FLOCK_PRESET_DEFAULTS,
  resolveFlockParams,
  stepFlockCPU,
} from '../dist/flocking.js';

// Ballerini et al. 2008, Animal Behaviour 76, Table 1: the ten flocks' nearest-neighbour distance r1 (m) and speed (m/s).
const R1 = [0.68, 0.73, 0.79, 0.87, 1.0, 1.09, 1.25, 1.3, 1.31, 1.51];
const SPEED = [9.6, 11.1, 8.8, 12.0, 11.2, 10.1, 11.9, 9.1, 15.2, 6.9];
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

test('GPUFlock defaults: the bird preset is the measured starling', () => {
  const b = FLOCK_PRESET_DEFAULTS.bird;
  assert.equal(b.scale * 2, 0.4, 'wingspan 0.4 m');
  assert.ok(Math.abs(b.separationRadius - mean(R1)) < 0.005, 'the mean nearest-neighbour distance');
  // PNAS 105: in flock 32-06 (r1 0.68 m) the 6th nearest is at 1.25 m; the 7th of the sparsest flock sits at
  // 1.51 * (1.25 / 0.68) * (7 / 6)^(1/3) m, inside the default radius.
  assert.ok(b.neighborRadius >= 1.51 * (1.25 / 0.68) * Math.cbrt(7 / 6) - 0.05);
  assert.equal(b.minSpeed, Math.min(...SPEED));
  assert.equal(b.maxSpeed, Math.max(...SPEED));
  assert.ok(Math.abs(b.cruiseSpeed - mean(SPEED)) < 0.05, 'the flocks’ mean speed');
  const p = resolveFlockParams({});
  assert.equal(p.separationRadius, b.separationRadius);
  assert.equal(p.neighborRadius, b.neighborRadius);
  assert.equal(p.cruiseSpeed, b.cruiseSpeed);
  assert.equal(p.scale, b.scale);
  assert.deepEqual(p.boundsHalf, [18, 10, 18]);
  for (const k of ['separationRadius', 'neighborRadius', 'minSpeed', 'maxSpeed', 'maxForce', 'maxTurnAccel', 'scale'])
    assert.equal(DEFAULT_FLOCK_OPTIONS[k], b[k], `DEFAULT_FLOCK_OPTIONS.${k} is the bird's`);
});

test('GPUFlock defaults: the fish preset is the measured rummy-nose tetra, scaled consistently', () => {
  const f = FLOCK_PRESET_DEFAULTS.fish;
  const BL = 0.031;
  assert.equal(f.scale * 2, BL, '31 mm body');
  assert.ok(Math.abs(f.separationRadius / BL - 1) < 0.05, 'repulsion within about 1 BL');
  // Calovi et al. 2018 (p. 12-13): attraction peaks at l_Att = 200 mm, alignment dominates it below about 75 mm.
  assert.equal(f.neighborRadius, 0.2, 'attraction out to l_Att');
  assert.equal(f.orientationRadius, 0.075, 'alignment where it dominates');
  assert.equal(f.minSpeed, 0.5 * BL, '0.5 BL/s, the slowest swimming that counts');
  assert.equal(f.cruiseSpeed, 0.14);
  assert.equal(f.responseSeconds, 0.8);
  const p = resolveFlockParams({ preset: 'fish', predators: [{ position: [0, 0, 0] }] });
  const k = 0.075 / 1.05;
  assert.ok(p.boundsHalf.every((h, i) => Math.abs(h - [18, 10, 18][i] * k) < 1e-12));
  assert.ok(Math.abs(p.boundsMargin - 3 * k) < 1e-12);
  assert.ok(Math.abs(p.predators[0].radius - 6 * k) < 1e-12);
  assert.equal(p.orientationRadius, 0.075);
  assert.ok(Math.abs(resolveFlockParams({}).orientationRadius - (1.05 + 2.9) / 2) < 1e-12, 'the bird keeps midway');
  // Regression (LIFE-04 2e): the cap was the bird's turn radius scaled by spacing, 0.029 m/s^2, a 21 body-length turn
  // at cruise, so the school could not turn in Tunstrom's tank and swarmed at every size. Now it is the measured
  // heading change: twice the 0.45 rad spread per 0.5 s kick (Calovi Table 2) at 0.14 m/s, and it lets the tetra
  // follow the wall of Calovi's smallest arena (176 mm radius), where the measured fish swims most of the time.
  assert.ok(Math.abs(f.maxTurnAccel - (0.14 * 2 * 0.45) / 0.5) < 1e-12);
  assert.ok(f.maxTurnAccel >= 0.14 ** 2 / 0.176, 'follows the 176 mm arena wall at 0.14 m/s');
  assert.ok(Math.abs(f.maxForce / f.maxTurnAccel - 14 / 12) < 1e-12, "the bird's steering-to-turn ratio");
});

test('GPUFlock defaults: options passed replace the preset defaults and the cruise speed stays in range', () => {
  const p = resolveFlockParams({ preset: 'fish', minSpeed: 4, maxSpeed: 10, separationRadius: 1.1, scale: 0.48 });
  assert.equal(p.minSpeed, 4);
  assert.equal(p.maxSpeed, 10);
  assert.equal(p.cruiseSpeed, 4, 'the tetra cruise clamped up into the speeds passed');
  assert.equal(p.separationRadius, 1.1);
  assert.equal(p.scale, 0.48);
  assert.equal(resolveFlockParams({ minSpeed: 20 }).maxSpeed, 20, 'a default top speed never falls below minSpeed');
  assert.equal(resolveFlockParams({ maxSpeed: 8 }).cruiseSpeed, 8);
  assert.equal(resolveFlockParams({ predators: [{ position: [0, 0, 0], radius: 2 }] }).predators[0].radius, 2);
  // Regression: a separation radius above the neighbour radius (allowed in the fast tier) once pushed the default
  // orientation radius out of its own range and refused the options.
  assert.equal(p.orientationRadius, p.neighborRadius);
  assert.equal(resolveFlockParams({ separationRadius: 5 }).orientationRadius, 2.9);
});

test('GPUFlock defaults: a default school of tetras stays finite, in its box and within its speeds', () => {
  for (const fidelity of ['fast', 'high']) {
    const options = { preset: 'fish', count: 512, fidelity };
    const p = resolveFlockParams(options);
    const state = createFlockState(options);
    for (let i = 0; i < 240; i++) stepFlockCPU(state, options, 1 / 60);
    const b = state.boids;
    for (let i = 0; i < 512; i++) {
      const o = i * 8;
      const s = Math.hypot(b[o + 4], b[o + 5], b[o + 6]);
      assert.ok(
        Number.isFinite(s) && s >= p.minSpeed * (1 - 1e-5) && s <= p.maxSpeed * (1 + 1e-5),
        `${fidelity} speed ${s}`,
      );
      for (let a = 0; a < 3; a++) assert.ok(Math.abs(b[o + a]) <= p.boundsHalf[a] * 1.05, `${fidelity} inside the box`);
    }
  }
});
