// CosseratRod: the strand solver's Cosserat rod set up from a rod's own words, checked against closed forms.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CosseratRod } from '../dist/cosserat-rod.js';
import { PhysicsWorld } from '../dist/world.js';

const g = 9.81;

/** A rod of rubber-soft or stiff material in still air, left 8 s at 60 steps a second: its free end. */
async function settled(options) {
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
  const rod = await CosseratRod.load(world, { selfContacts: false, ...options });
  world.advance(480);
  const p = rod.points(),
    n = rod.segments;
  rod[Symbol.dispose]();
  return [p[3 * n], p[3 * n + 1], p[3 * n + 2]];
}

test('a soft rod hanging from its root stretches under its own weight as rho g L^2 / 2E', async () => {
  // 1 m of rubber (1 MPa, 1,000 kg/m^3) hanging straight down: each slice carries the weight below it, so the rod stretches
  // by the integral of rho g (L - s) / E, rho g L^2 / 2E = 4.905 mm. The capsule-chain Rod cannot: its links do not stretch.
  const tip = await settled({ start: [0, 0, 0], end: [0, -1, 0], segments: 20, density: 1000, youngModulus: 1e6 });
  const stretch = -tip[1] - 1,
    expected = (1000 * g) / (2 * 1e6);
  assert.ok(Math.abs(stretch / expected - 1) < 0.005, `stretched ${stretch} m against ${expected}`);
});

test('a short thick cantilever bends and shears as Timoshenko gives, the shear converging with its links', async () => {
  // 10 cm long, 2 cm in radius, E 1 MPa and G E / 3, held level at its root under its own weight w: Euler-Bernoulli's
  // w L^4 / 8EI and the shear's w L^2 / 2GA (Timoshenko, with the section's shear stiffness GA as the solver holds it), the
  // shear 12 % of the whole. Bending converges as 1 / links: 8.7 % short of the sum at 20 links, 4.5 % at 40.
  const L = 0.1,
    r = 0.02,
    E = 1e6,
    G = E / 3,
    A = Math.PI * r * r,
    I = (Math.PI * r ** 4) / 4,
    w = 1000 * A * g,
    bending = (w * L ** 4) / (8 * E * I),
    timoshenko = bending + (w * L * L) / (2 * G * A),
    errors = [];
  for (const segments of [20, 40]) {
    const tip = await settled({
      start: [0, 0, 0],
      end: [L, 0, 0],
      segments,
      radius: r,
      density: 1000,
      youngModulus: E,
      shearModulus: G,
    });
    const droop = -tip[1];
    assert.ok(droop > bending, `at ${segments} links it drooped ${droop} m, no more than bending alone ${bending}`);
    errors.push(Math.abs(droop / timoshenko - 1));
  }
  assert.ok(errors[1] < 0.06 && errors[1] < 0.6 * errors[0], `off Timoshenko by ${errors} at 20 and 40 links`);
});

test('a slender cantilever converges on Euler-Bernoulli as its links grow, and bad options are refused', async () => {
  // 1 m, 1 cm radius, E 1e10, under its own weight: w L^4 / 8EI = 4.905 mm (shear 0.03 % of it). 9.8 % stiff at 20 links
  // and 5.0 % at 40, first order in the links.
  const E = 1e10,
    r = 0.01,
    w = 1000 * Math.PI * r * r * g,
    expected = w / (8 * E * ((Math.PI * r ** 4) / 4)),
    errors = [];
  for (const segments of [20, 40]) {
    const tip = await settled({
      start: [0, 0, 0],
      end: [1, 0, 0],
      segments,
      radius: r,
      density: 1000,
      youngModulus: E,
    });
    errors.push(Math.abs(-tip[1] / expected - 1));
  }
  assert.ok(errors[1] < 0.06 && errors[1] < 0.6 * errors[0], `off Euler-Bernoulli by ${errors} at 20 and 40 links`);
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } }),
    refused = (message) => ({ name: 'MargoError', code: 'unsupported', message: new RegExp(`${message}.+#rods`) });
  await assert.rejects(CosseratRod.load(world, { points: [[0, 0, 0]] }), refused('centre line'));
  await assert.rejects(CosseratRod.load(world, { start: [0, 0, 0], end: [1, 0, 0], radius: -1 }), refused('radius'));
  await assert.rejects(CosseratRod.load(world, { start: [0, 0, 0], end: [0, 0, 0] }), refused('length'));
  await assert.rejects(CosseratRod.load(world, { start: [0, 0, 0], end: [1, 0, 0], segments: 0 }), refused('segments'));
  await assert.rejects(
    CosseratRod.load(world, { start: [0, 0, 0], end: [1, 0, 0], attachStart: 'loose' }),
    refused('attachStart'),
  );
});
