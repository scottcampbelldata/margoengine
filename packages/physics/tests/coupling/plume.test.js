// The plume in a world (FIRE-03 reading FIRE-05): a charge's hot gas lifts a thermal that rises as thermal.ts has it, at
// any frame rate and through a snapshot.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ExplosionSolver } from '../../dist/explosive.js';
import { PlumeSolver, thermalRise } from '../../dist/plume.js';
import { PhysicsWorld } from '../../dist/world.js';
import { frameRateIndependent, seekEqualsContinuous } from './harness.js';

const charge = { position: [0, 0, 0], time: 0.1, mass: 100 };

function make(rate = { num: 60, den: 1 }) {
  const source = new ExplosionSolver('charge');
  const plume = new PlumeSolver(source.hotGasField);
  const world = new PhysicsWorld({ rate }).add(source, { charges: [charge] }).add(plume, {});
  return { world, plume, source };
}

test("a charge's hot gas lifts a thermal, the one thermal.ts gives for its heat and fireball", () => {
  const { world, plume, source } = make();
  world.advance(6);
  assert.equal(plume.thermal(0).rising, false, 'nothing before the charge goes off');
  world.advance(600);
  const t = plume.thermal(0);
  const gas = source.hotGas();
  const alone = thermalRise(gas[4], gas[6], 10 - 0.1, [gas[0], gas[1], gas[2]]);
  assert.ok(t.rising && Math.abs(t.age - 9.9) < 1e-9);
  assert.ok(Math.abs(t.top - alone.top) < 1e-6 * alone.top, `${t.top} against ${alone.top}`);
  assert.ok(t.top > 50 && t.temperature > 288.15);
  assert.ok(plume.counts.steps > 0);
});

test('the plume steps the same at 24, 30 and 60 frames a second, and a snapshot re-runs it bit for bit', () => {
  frameRateIndependent((rate) => make(rate).world, { seconds: 1 });
  seekEqualsContinuous(() => make({ num: 24, den: 1 }).world);
});

test('a plume solver needs the hot gas field and its explosions first, and says so', () => {
  const coded = (e) => e?.code === 'unsupported' && e.message.includes('errors#plumes');
  const source = new ExplosionSolver('c2');
  assert.throws(() => new PlumeSolver(source.explosionsField), coded);
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
  assert.throws(() => world.add(new PlumeSolver(source.hotGasField, 'p2'), {}), coded);
  const { plume } = make();
  assert.throws(() => plume.thermal(5), coded);
});
