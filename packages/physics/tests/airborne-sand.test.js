// ATMO-06 to sand and fine gravel: mineral grains up to 4 mm settle by the same sphere drag (Schiller-Naumann to Re 1000,
// then Cd 0.44), a sieved grain as a sphere of 0.9 of its sieve size (Malcolm and Raupach 1991, J. Geophys. Res. 96(D8)).
// Held out: Borzsonyi and Ecke's grains filmed falling in air (Phys. Rev. E 74, 061301, 2006, section II and Fig. 3).
// Dust of the sizes taken before runs exactly as before (its replay hash pinned from the code before the change).
import assert from 'node:assert/strict';
import test from 'node:test';
import { AirborneParticles } from '../dist/airborne.js';
import { bedSurface } from '../dist/earth.js';
import { PhysicsWorld } from '../dist/world.js';

const air = {
  medium: 'air',
  cell: [0, 0, 0],
  sample(x, y, z, t, out) {
    const s = out ?? { velocity: [0, 0, 0], density: 1.225, temperature: 288.15 };
    s.velocity[0] = 0;
    s.velocity[1] = 0;
    s.velocity[2] = 0;
    s.density = 1.225;
    s.temperature = 288.15;
    return s;
  },
};

/** The fall speed a grain of `diameter` m reaches after `seconds` in still air. */
async function fall(diameter, seconds = 3) {
  const solver = await AirborneParticles.load();
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(solver, {
    capacity: 4,
    wind: air,
    initial: [{ kind: 'mineral-dust', diameter, mass: 1e-6, position: [0, 500, 0] }],
  });
  world.advance(seconds * 60);
  return -solver.readParticles()[0].velocity[1];
}

test("sand 0.4 mm falls at Borzsonyi and Ecke's 2.7 m/s as a sphere of 0.9 of its size; 0.2 mm reads low (recorded)", async () => {
  const sand = await fall(0.9 * 0.4e-3);
  // Within Malcolm and Raupach's 20 percent scatter of natural grains about the equivalent sphere.
  assert.ok(Math.abs(sand / 2.7 - 1) < 0.2, `0.4 mm sand at ${sand.toFixed(2)} m/s`);
  // Their 0.20 +- 0.05 mm sand fell at 1.8 m/s; the equivalent sphere of 0.2 mm falls at about 1.3 m/s, a measured miss
  // (docs/limits.md, ATMO-06: the sample's spread of sizes, the heavier grains seen first).
  const fine = await fall(0.9 * 0.2e-3);
  assert.ok(fine > 1.1 && fine < 1.45, `0.2 mm sand at ${fine.toFixed(2)} m/s`);
});

test('gravel to 4 mm falls in the constant-drag range; past 4 mm a mineral grain is refused', async () => {
  // Cd 0.44: w = sqrt(4 rho_p g d / (3 x 0.44 rho_air)), 16 m/s for 4 mm quartz in sea-level air.
  const gravel = await fall(4e-3, 8),
    want = Math.sqrt((4 * (2650 - 1.225) * 9.80665 * 4e-3) / (3 * 0.44 * 1.225));
  assert.ok(Math.abs(gravel / want - 1) < 0.02, `${gravel} against ${want} m/s`);
  const solver = await AirborneParticles.load();
  assert.throws(
    () =>
      new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(solver, {
        initial: [{ kind: 'mineral-dust', diameter: 5e-3, mass: 1, position: [0, 1, 0] }],
      }),
    /diameter in \[0.000001, 0.004\]/,
  );
});

test('dust of the sizes before is unchanged: the same replay hash as before the range grew', async () => {
  const shape = { columns: 8, rows: 8, width: 40, depth: 40, centre: [0, 0] };
  const solver = await AirborneParticles.load({ deposit: true });
  const wind = {
    medium: 'air',
    cell: [0, 0, 0],
    sample(x, y, z, t, out) {
      const s = out ?? { velocity: [0, 0, 0], density: 1.225, temperature: 288.15 };
      s.velocity[0] = 2;
      s.velocity[1] = 0;
      s.velocity[2] = 0.5;
      s.density = 1.225;
      s.temperature = 288.15;
      return s;
    },
  };
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, seed: 11 }).add(solver, {
    capacity: 64,
    wind,
    turbulence: { rms: [0.3, 0.1, 0.3], time: 0.5 },
    terrain: bedSurface(shape, new Float64Array(81)),
    initial: Array.from({ length: 24 }, (_, i) => ({
      kind: 'mineral-dust',
      diameter: 2e-5 + i * 1.5e-6,
      mass: 0.001,
      position: [-10 + i * 0.7, 0.5 + (i % 4) * 0.3, -5 + (i % 5)],
    })),
  });
  world.advance(600);
  assert.equal(world.hash(), '8e4468084036ee6a');
});
