// The block solver of a manifold's normal rows through `Physics`: on by default, a setting that reads back, and a stack that
// stands the same whichever way its contacts are solved.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';

const stand = (blockSolver) => {
  const physics = new Physics(null);
  if (blockSolver !== undefined) physics.setSolver({ blockSolver });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [20, 0.5, 20] },
  });
  const boxes = [0, 1, 2].map((i) =>
    physics.addBody(null, {
      position: [0, 0.5 + i, 0],
      colliders: { shape: 'box', halfExtents: [0.5, 0.5, 0.5] },
      canSleep: false,
    }),
  );
  for (let i = 0; i < 300; i++) physics.step();
  const out = boxes.map((b) => [...b.position]);
  const speed = Math.max(...boxes.map((b) => Math.hypot(...b.linearVelocity)));
  physics.dispose();
  return { out, speed };
};

test('the block solver is on by default, reads back, and takes a boolean only', async () => {
  await Physics.load();
  const physics = new Physics(null);
  assert.equal(physics.solver.blockSolver, true);
  physics.setSolver({ blockSolver: false });
  assert.equal(physics.solver.blockSolver, false);
  physics.setSolver({ blockSolver: true });
  assert.equal(physics.solver.blockSolver, true);
  physics.dispose();
});

test('a stack of three boxes stands where the sweeps leave it when its contacts are solved in blocks', async () => {
  await Physics.load();
  const sweeps = stand(false);
  const blocks = stand();
  assert.ok(blocks.speed < 1e-3, `still moving at ${blocks.speed} m/s`);
  sweeps.out.forEach((at, i) => {
    for (let k = 0; k < 3; k++)
      assert.ok(Math.abs(at[k] - blocks.out[i][k]) < 1e-3, `box ${i}: ${at} against ${blocks.out[i]}`);
  });
});

// Regression (KB-PHYS-LIGHTPILE1, 2026-11-29): a 10 cm cube cut into twelve convex cells that fill it, each a body, no
// gravity, nothing moving. At 1 kg/m3 (0.08 g a cell) the first step threw "Body row 0 went past 1e15": the block solve
// held a free load, in kg m/s, against the rounding of its row's terms, in m/s, so under about 0.1 g every pull passed as
// rounding and a state that pulls was taken. The pile is still at every mass, as it was at 1,000 kg/m3.
test('a touching pile of bodies of any mass, down to micrograms, stays still with nothing pushing it', async () => {
  const { voronoiFractureBox } = await import('../dist/breakable.js');
  await Physics.load();
  for (const side of [0.01, 0.1, 1])
    for (const density of [1e-6, 1e-3, 1, 1000]) {
      const { cells } = voronoiFractureBox([side, side, side], { cellCount: 12, seed: 3, density: 1 });
      const physics = new Physics(null, { gravity: [0, 0, 0] });
      const bodies = cells.map((cell) =>
        physics.addBody(null, {
          position: [...cell.centroid],
          colliders: { shape: 'convexHull', points: Array.from(cell.hullPoints), density },
        }),
      );
      for (let i = 0; i < 3; i++) physics.step();
      for (const body of bodies) {
        const speed = Math.hypot(...body.linearVelocity),
          spin = Math.hypot(...body.angularVelocity);
        assert.ok(
          speed === 0 && spin === 0,
          `side ${side} m at ${density} kg/m3: a cell moves at ${speed} m/s, ${spin} rad/s`,
        );
      }
      physics.dispose();
    }
});

// The same fault in a pile that moves (KB-PHYS-LIGHTPILE1, the breakable lane's numbers): the allowance grew with the
// rows' speeds, so twelve touching cells sent off together threw at any speed under 0.2 g a cell, from 14 m/s at 0.3 g,
// and gained energy up to 100,000 times at 0.4 g. Contacts without bounce only take energy: no cell set may come out
// with more than it was given, at any mass or speed.
test('a touching pile sent off at nearly one speed gains no energy, from micrograms to 100 g and 1 mm/s to 14 km/s', async () => {
  const { voronoiFractureBox } = await import('../dist/breakable.js');
  await Physics.load();
  let worst = 0;
  for (const side of [0.005, 0.1])
    for (const grams of [1e-3, 0.03, 0.1, 0.2, 0.3, 0.4, 0.7, 1, 100])
      for (const speed of [1.4e-3, 0.1, 14, 800, 14000])
        for (const seed of [3, 4, 5]) {
          const { cells } = voronoiFractureBox([side, side, side], { cellCount: 12, seed, density: 1 });
          const density = (grams * 1e-3 * 12) / side ** 3;
          // The same shares every run: a linear congruential generator.
          let state = seed * 77 + 1;
          const share = () => {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            return 0.8 + (0.4 * state) / 4294967296;
          };
          const physics = new Physics(null, { gravity: [0, 0, 0] });
          const bodies = cells.map((cell) =>
            physics.addBody(null, {
              position: [...cell.centroid],
              linearVelocity: [0, -speed * share(), 0],
              colliders: { shape: 'convexHull', points: Array.from(cell.hullPoints), density },
            }),
          );
          // Translation, and no less than the spin holds: half the largest moment times the turning rate squared.
          const energy = () =>
            bodies.reduce(
              (sum, body) =>
                sum +
                0.5 * body.mass * body.linearVelocity.reduce((s, v) => s + v * v, 0) +
                0.5 * Math.max(...body.principalInertia) * body.angularVelocity.reduce((s, v) => s + v * v, 0),
              0,
            );
          const given = energy(),
            name = `${side} m, ${grams} g a cell, ${speed} m/s, seed ${seed}`;
          assert.doesNotThrow(() => {
            for (let i = 0; i < 3; i++) physics.step();
          }, name);
          const kept = energy() / given;
          worst = Math.max(worst, kept);
          assert.ok(kept <= 1 + 1e-4, `${name}: the cells hold ${kept} of the energy given`);
          physics.dispose();
        }
  console.log(`moving piles: the most energy kept is ${worst.toFixed(4)} of what was given`);
});
