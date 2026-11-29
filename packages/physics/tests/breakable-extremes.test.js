// BREAK-01 at the extremes (point 5): bodies from a 3 cm chip and a 5 mm pane to a 100 m block, densities from 1 to
// 20,000 kg/m³ and hits from a millionth of a joule to a million megajoules a kilogram (1,400 km/s), on both tiers,
// leave finite pieces of the body's own mass with no more kinetic energy, spin included, than the hit brought; input
// outside the range is refused with a coded error naming the fix.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BreakableWorld } from '../dist/breakable.js';
import { Physics } from '../dist/index.js';

await Physics.load();

const SHAPES = [
  [0.03, 0.03, 0.03],
  [1, 0.005, 1],
  [0.5, 0.005, 0.5],
  [0.3, 0.3, 0.3],
  [1, 1, 1],
  [10, 10, 10],
  [100, 100, 100],
];
const DENSITIES = [1, 30, 1000, 20000];
const ENERGIES = [1e-6, 1, 1e3, 1e6, 1e9, 1e12];
const CELLS = 12;

function hit(criterion, size, density, ek, push) {
  const physics = new Physics(null, { gravity: [0, 0, 0] });
  const world = new BreakableWorld(physics, { maxDebris: 256 });
  const body = world.add(null, {
    size,
    density,
    criterion,
    cellCount: CELLS,
    seed: 3,
    ...(criterion === 'energy' ? { fracture: 'marble' } : { bondStrength: 1e-9 }),
  });
  const mass = size[0] * size[1] * size[2] * density;
  const reach = 2 * Math.max(...size);
  // An impulse J on a free piece of mass m brings J² / (2 m): J = m sqrt(2 E_k) for E_k joules a kilogram.
  const impulse = mass * Math.sqrt(2 * ek);
  const point = [0, size[1] / 2, 0];
  if (push) body.applyImpact(point, [0, -impulse, 0], reach);
  else world.deposit({ point, direction: [0, -1, 0], impulse, energy: ek * mass, area: Math.PI * reach * reach });
  for (let i = 0; i < 3; i++) physics.step();
  let total = 0,
    kinetic = 0;
  for (const piece of body.bodies) {
    const numbers = [...piece.position, ...piece.rotation, ...piece.linearVelocity, ...piece.angularVelocity];
    assert.ok(numbers.every(Number.isFinite), `finite state (${criterion}, ${size}, ${density}, ${ek} J/kg)`);
    assert.ok(piece.mass > 0);
    total += piece.mass;
    kinetic += piece.kineticEnergy;
  }
  return { body, mass, total, kinetic, given: ek * mass };
}

for (const criterion of ['impulse', 'energy'])
  test(`${criterion} tier: finite pieces of the body's own mass, and no energy gained, across the range`, () => {
    let broke = 0,
      light = 0;
    for (const size of SHAPES)
      for (const density of DENSITIES) {
        // No piece is too light: bodies whose pieces average under 0.5 g were once refused, while the kernel threw a
        // touching pile of light bodies apart (KB-PHYS-LIGHTPILE1, fixed in the kernel's block solve).
        if ((size[0] * size[1] * size[2] * density) / CELLS < 5e-4) light++;
        for (const ek of ENERGIES) {
          const label = `${criterion}, ${size} m, ${density} kg/m³, ${ek} J/kg`;
          // The fracture alone: no momentum is added, so nothing moves.
          const still = hit(criterion, size, density, ek, false);
          assert.equal(still.kinetic, 0, `a deposit moves nothing (${label})`);
          // The pieces carry their own mass, the cells' volumes (f32 in the kernel): 12 cells' rounding. A floor of
          // 10 mg a piece once made a light body's pieces up to 40,000 times too heavy.
          assert.ok(
            Math.abs(still.total - still.mass) <= still.mass * CELLS * 2 ** -23,
            `mass ${still.total} (${label})`,
          );
          // With the push: the pieces carry no more kinetic energy than the hit brought.
          const pushed = hit(criterion, size, density, ek, true);
          assert.ok(
            pushed.kinetic <= pushed.given * (1 + 1e-6),
            `kinetic ${pushed.kinetic} J from ${pushed.given} J (${label})`,
          );
          if (pushed.body.broken) broke++;
        }
      }
    assert.ok(broke > 0 && light > 0, 'the sweep broke bodies and met the light end of the range');
  });

test('a push over the whole body leaves its pieces at one speed, with no more energy than the body would have (regression)', () => {
  // KB-BREAK-HYPERSPEED1. The push was once shared by distance alone, so a light piece took a heavy one's impulse: this
  // pane's pieces left with 1.23 times the energy the impulse gives the whole pane, at every speed, and neighbours
  // still touching slid past each other. Shared by mass, pieces at one distance leave at one speed: three quarters of
  // the impulse over the pane's mass, and 0.75² of its energy.
  // The 1 g pane (0.8 kg/m³, pieces of 0.08 g) and the pane of 1 g pieces at 14 km/s (9.8e7 J/kg) kept 0.98 of the
  // energy while the kernel's block solve let pulls through between light bodies (KB-PHYS-LIGHTPILE1).
  for (const [density, ek] of [
    [1000, 1],
    [1000, 1e6],
    [1000, 1e9],
    [0.8, 9.8e7],
    [9.6, 9.8e7],
    [0.8, 1],
  ]) {
    const physics = new Physics(null, { gravity: [0, 0, 0] });
    const world = new BreakableWorld(physics, { maxDebris: 256 });
    const size = [0.5, 0.005, 0.5];
    const body = world.add(null, { size, density, cellCount: 12, seed: 3, bondStrength: 1e-9 });
    const mass = 0.5 * 0.005 * 0.5 * density;
    const impulse = mass * Math.sqrt(2 * ek);
    // A reach a million times the pane: the falloff across it is a millionth.
    body.applyImpact([0, 0.0025, 0], [0, -impulse, 0], 5e5);
    physics.step();
    assert.ok(body.broken && body.bodies.length === 12);
    const speed = (0.75 * impulse) / mass;
    let kinetic = 0;
    for (const piece of body.bodies) {
      const v = piece.linearVelocity;
      assert.ok(Math.abs(v[1] + speed) <= speed * 1e-5 && Math.hypot(v[0], v[2]) <= speed * 1e-5, `one speed: ${v}`);
      kinetic += piece.kineticEnergy;
    }
    assert.ok(
      Math.abs(kinetic / (ek * mass) - 0.5625) <= 1e-4,
      `${kinetic / (ek * mass)} of the energy at ${ek} J/kg, ${density} kg/m³`,
    );
  }
});

test('a small body keeps every cell: none is dropped by a floor in cubic metres', () => {
  // A 2 cm cube in 64 cells, each about 1.25e-7 m³. A floor of 1e-10 m³ on a cell's volume once dropped the cells of a
  // small body (half of a 1 mm one); the floor is now a millionth of the body's volume and no more.
  const physics = new Physics(null, { gravity: [0, 0, 0] });
  const world = new BreakableWorld(physics);
  const body = world.add(null, { size: [0.02, 0.02, 0.02], density: 20000, cellCount: 64, seed: 2 });
  body.prefracture();
  const volume = body.cells.reduce((sum, cell) => sum + cell.volume, 0);
  assert.ok(Math.abs(volume - 8e-6) <= 8e-6 * 1e-9, `cells fill the body: ${volume}`);
});

test('input outside the range is refused with a coded error naming the fix', () => {
  const physics = new Physics(null, { gravity: [0, 0, 0] });
  const world = new BreakableWorld(physics);
  const refused = (run, pattern) =>
    assert.throws(run, (error) => error.code === 'unsupported' && pattern.test(error.message));
  for (const bad of [0, -1, Number.NaN, Infinity]) {
    refused(() => world.add(null, { size: [bad, 1, 1] }), /size|dimensions/i);
    refused(() => world.add(null, { size: [1, 1, 1], density: bad }), /density/i);
  }
  refused(() => world.add(null, { size: [1, 0.0009, 1], density: 1000 }), /1 mm to 100 m.*scale the mesh/);
  refused(() => world.add(null, { size: [1, 101, 1] }), /1 mm to 100 m.*split a larger structure/);
  const body = world.add(null, { size: [1, 1, 1] });
  for (const bad of [-1, Number.NaN, Infinity]) {
    refused(() => world.deposit({ point: [0, 0, 0], impulse: bad }), /impulse/i);
    refused(() => world.deposit({ point: [0, 0, 0], impulse: 1, energy: bad }), /energy/i);
    refused(() => world.deposit({ point: [0, 0, 0], impulse: 1, area: bad }), /area/i);
    if (bad !== -1) refused(() => world.deposit({ point: [bad, 0, 0], impulse: 1 }), /point/i);
    refused(() => body.applyImpact([0, 0, 0], bad), /impulse/i);
  }
  refused(() => world.deposit({ point: [0, 0, 0], impulse: 0 }), /impulse or an energy above 0/);
  refused(() => world.deposit({ point: [0, 0, 0], impulse: 1, bodyRow: 1.5 }), /bodyRow/);
  assert.ok(!body.broken);
});
