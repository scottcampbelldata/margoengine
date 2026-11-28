// The hot gas hand-off from the explosive source (FIRE-05) to the plume solver (FIRE-03): the `hot-gas` field holds, for
// each charge and gun, where and when its hot gas enters the air, the heat it carries, its gas mass and its fireball, and
// a stand-in for the plume solver reads it and starts a thermal from it the way Morton, Taylor and Turner (1956) do.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ExplosionSolver, fireball, HOT_GAS_WORDS, tntEquivalent } from '../../dist/explosive.js';
import { PhysicsWorld } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const LB = 0.45359237;
const charges = [
  // Church (1969) Table I's smallest TNT shots: 140 lb stacked on a dry lake bed.
  { position: [0, 0, 0], time: 0.05, mass: 140 * LB },
  { position: [80, -4, 0], time: 0.2, mass: 1000, depth: 4 },
];

/**
 * A stand-in for the plume solver: it reads the hot gas rows and, for each one released, the top of a thermal of that
 * heat in still air of buoyancy frequency N, H = 2.66 (F / N^2)^(1/4) with F = g Q / (c_p rho T) (Morton, Taylor and
 * Turner 1956, their coefficient from stratified salt-water releases, as Church 1969 states it).
 */
class PlumeStandIn {
  constructor(field) {
    this.field = field;
    this.id = 'plume-stand-in';
  }
  describe() {
    return { id: this.id, rate: 0, stableRate: () => 0, fields: [{ field: this.field, access: 'read' }] };
  }
  init(host) {
    this.host = host;
    this.region = host.allocate('tops', 16 * 8, 'f64', 1);
  }
  step(context) {
    const port = context.inputs.get(this.field.name);
    const rows = new Float64Array(this.host.memory.buffer, port.region.byteOffset, port.region.byteLength / 8);
    const tops = new Float64Array(this.host.memory.buffer, this.region.byteOffset, 16);
    // The standard atmosphere at the ground, and its lapse of 6.5 K/km: N^2 = (g / T) (dT/dz + g / c_p).
    const g = 9.81,
      cp = 1004,
      rho = 1.225,
      t = 288.15,
      n2 = (g / t) * (-6.5e-3 + g / cp);
    for (let i = 0; i < rows.length / HOT_GAS_WORDS; i++) {
      const o = i * HOT_GAS_WORDS;
      if (rows[o + 8] !== 1) continue;
      const f = (g * rows[o + 4]) / (cp * rho * t);
      tops[i] = rows[o + 1] + 2.66 * (f / n2) ** 0.25;
    }
  }
  tops() {
    return Array.from(new Float64Array(this.host.memory.buffer, this.region.byteOffset, 2));
  }
  exportPorts() {
    return [];
  }
  importPorts() {}
  stateRegions() {
    return [this.region];
  }
  extraState() {
    return [];
  }
}

const make = (rate = { num: 24, den: 1 }) => {
  const world = new PhysicsWorld({ rate, gravity: [0, -9.81, 0] });
  const solver = new ExplosionSolver();
  world.add(solver, { charges });
  world.add(new PlumeStandIn(solver.hotGasField), {});
  return world;
};

test('the hot gas field and its reader step the same at 24, 30 and 60 frames a second, and re-run bit for bit', () => {
  frameRateIndependent(make, { seconds: 1 });
  seekEqualsContinuous(() => make());
});

test("the plume stand-in starts a thermal from each charge's hot gas once it has gone off, at the surface over it", () => {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] });
  const solver = new ExplosionSolver();
  world.add(solver, { charges });
  const plume = new PlumeStandIn(solver.hotGasField);
  world.add(plume, {});
  world.advance(2);
  assert.deepEqual(plume.tops(), [0, 0], 'nothing has gone off at 1/30 s');
  world.advance(24);
  const [surface, buried] = plume.tops();
  assert.ok(surface > 0 && buried > 0, 'both thermals start');
  // The row: the release at the surface over the buried charge, the air's heat, the charge's gas and its fireball.
  const rows = solver.hotGas();
  for (const [i, c] of charges.entries()) {
    const row = rows.slice(i * HOT_GAS_WORDS, (i + 1) * HOT_GAS_WORDS);
    const budget = solver.charge(i);
    assert.deepEqual(Array.from(row.slice(0, 4)), [
      c.position[0],
      c.position[1] + (c.depth ?? 0),
      c.position[2],
      c.time,
    ]);
    assert.equal(row[4], budget.air);
    assert.equal(row[5], c.mass);
    const ball = fireball(tntEquivalent(budget.air));
    assert.equal(row[6], ball.radius);
    assert.equal(row[7], ball.duration);
    assert.equal(row[8], 1);
  }
  // The buried charge vents little, so its thermal is the weaker one for all its seven times the explosive.
  assert.ok(buried - (charges[1].position[1] + 4) < surface, `${buried} against ${surface}`);
  // Church (1969, Table II) measured 2-minute tops of 208 to 397 m over 140 lb charges on the lake bed, where Morton
  // et al.'s law with the whole heat of detonation gives 245 m (his Table III, 71.0 W^(1/4)); the stand-in, with the
  // air's share of it, is the same order. The plume solver's own thermal is checked against Church's shots there.
  assert.ok(surface > 150 && surface < 400, `surface thermal top ${surface} m`);
});
