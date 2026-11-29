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

test('a cable on segment loads hangs in a steady wind at the angle where its weight across it meets the drag', async () => {
  // The strand solver's points take a rod's segment loads (`loads: segmentAirLoads(wind)`): each link's drag a damping
  // toward the flow shared by its ends. Hanging free in a uniform wind, a cable's straight part stands at theta where its
  // weight across it, w sin(theta), meets the drag on the wind across it, 1/2 rho C_D D (U cos(theta))^2. Its lower half
  // (clear of the clamp's bending at the root) holds that line: 6e-4 rad measured, held to 2e-3.
  const { reynoldsDrag, STANDARD_AIR, segmentAirLoads } = await import('../dist/loads.js');
  const U = 8,
    D = 0.006,
    density = 1500,
    n = 32,
    { density: rho, viscosity: nu } = STANDARD_AIR;
  const wind = {
    medium: 'air',
    cell: [0, 0, 0],
    sample(_x, _y, _z, _t, out = { velocity: [0, 0, 0], density: 0, temperature: 0 }) {
      out.velocity[0] = U;
      out.velocity[1] = out.velocity[2] = 0;
      out.density = rho;
      out.temperature = 288.15;
      return out;
    },
  };
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
  using rod = await CosseratRod.load(world, {
    start: [0, 2, 0],
    end: [0, 0, 0],
    segments: n,
    radius: D / 2,
    density,
    youngModulus: 1e7,
    selfContacts: false,
    loads: segmentAirLoads(wind, { vortex: false }),
  });
  world.advance(900);
  const p = rod.points(),
    angle = Math.atan2(p[3 * n] - p[3 * (n / 2)], p[3 * (n / 2) + 1] - p[3 * n + 1]),
    w = ((density - rho) * Math.PI * D * D * g) / 4;
  let theta = 0.5;
  for (let k = 0; k < 40; k++) {
    const q = 0.5 * rho * reynoldsDrag((U * Math.cos(theta) * D) / nu) * D * U * U;
    let lo = 0,
      hi = Math.PI / 2;
    for (let j = 0; j < 60; j++) {
      const mid = (lo + hi) / 2;
      if (w * Math.sin(mid) > q * Math.cos(mid) ** 2) hi = mid;
      else lo = mid;
    }
    theta = (lo + hi) / 2;
  }
  assert.ok(
    Math.abs(angle - theta) < 2e-3,
    `the cable's lower half hangs at ${angle} rad, the closed form at ${theta}`,
  );
});

test("a cantilever twice as dense as water droops in still water half as far as in air: the water's buoyancy", async () => {
  // segmentLoads on the points: the buoyancy rho_w V g lifts each link, half to each end. A rod of 2,000 kg/m^3 then carries
  // half its weight in water, and its small droop halves, measured as the tip's mean, held to 0.5 %.
  const { segmentLoads } = await import('../dist/loads.js');
  const water = {
    density: 1000,
    elevation: () => 10,
    water: {
      medium: 'water',
      cell: [0, 0, 0],
      sample(_x, _y, _z, _t, out = { velocity: [0, 0, 0], density: 0, temperature: 0 }) {
        out.velocity[0] = out.velocity[1] = out.velocity[2] = 0;
        out.density = 1000;
        out.temperature = 293;
        return out;
      },
    },
  };
  const droop = async (loads) => {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
    using rod = await CosseratRod.load(world, {
      start: [0, 0, 0],
      end: [1, 0, 0],
      segments: 20,
      radius: 0.01,
      density: 2000,
      youngModulus: 1e10,
      selfContacts: false,
      ...(loads ? { loads } : {}),
    });
    // Its rest shape: the tip's mean over the last 5 s, as it still rings about it slowly (the water's added mass makes
    // it heavier and its drag at so small a swing is small).
    let sum = 0;
    for (let frame = 1; frame <= 2400; frame++) {
      world.advance(frame);
      if (frame > 2100) sum += rod.points()[3 * 20 + 1];
    }
    return -sum / 300;
  };
  const ratio = (await droop(segmentLoads(water, { period: Infinity, vortex: false }))) / (await droop(null));
  assert.ok(Math.abs(ratio / 0.5 - 1) < 0.005, `in water the rod drooped ${ratio} times as far as in air`);
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
  await assert.rejects(CosseratRod.load(world, { start: [0, 0, 0], end: [1, 0, 0], loads: {} }), {
    name: 'MargoError',
    message: /segmentLoads/,
  });
});

test('a rod in still water rings slower by its added mass: f_water / f_air = sqrt(m / (m + rho_w A))', async () => {
  // segmentLoads' added mass (C_a 1 in a steady flow) carried on the points, half a link to each end: the points move as
  // if that much heavier, in their own motion and in the rod's constraints, while gravity pulls on their own mass. A
  // cantilever of 2,000 kg/m^3 let go straight rings about its droop; in water its first mode is slower by sqrt(2/3),
  // whatever the links make of its stiffness. Small swings (gravity 1 m/s^2) keep it linear: 0.05 % measured, held to
  // 0.5 %.
  const { segmentLoads } = await import('../dist/loads.js');
  const water = {
    density: 1000,
    elevation: () => 10,
    water: {
      medium: 'water',
      cell: [0, 0, 0],
      sample(_x, _y, _z, _t, out = { velocity: [0, 0, 0], density: 0, temperature: 0 }) {
        out.velocity[0] = out.velocity[1] = out.velocity[2] = 0;
        out.density = 1000;
        out.temperature = 293;
        return out;
      },
    },
  };
  const ring = async (loads) => {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -1, 0] });
    using rod = await CosseratRod.load(world, {
      start: [0, 0, 0],
      end: [1, 0, 0],
      segments: 20,
      radius: 0.01,
      density: 2000,
      youngModulus: 1e9,
      selfContacts: false,
      damping: 0,
      ...(loads ? { loads } : {}),
    });
    const tip = [];
    for (let frame = 1; frame <= 480; frame++) {
      world.advance(frame);
      tip.push(rod.points()[3 * 20 + 1]);
    }
    const mean = tip.reduce((a, b) => a + b, 0) / tip.length,
      ups = [];
    for (let i = 1; i < tip.length; i++)
      if (tip[i - 1] < mean && tip[i] >= mean) ups.push(i - 1 + (mean - tip[i - 1]) / (tip[i] - tip[i - 1]));
    return ((ups.length - 1) * 60) / (ups[ups.length - 1] - ups[0]);
  };
  const ratio = (await ring(segmentLoads(water, { period: Infinity, vortex: false }))) / (await ring(null)),
    expected = Math.sqrt(2000 / 3000);
  assert.ok(
    Math.abs(ratio / expected - 1) < 0.005,
    `in water it rang ${ratio} times as fast as in air, ${expected} due`,
  );
});

test('in water a rod rings and snaps along itself as in air: its added mass is carried across it only', async () => {
  // A 2 m rod of 2,000 kg/m^3 (EA 1 kN, 20 links) hanging in still water. Across itself each point moves as if a link's
  // worth of water heavier; along it, slipping through edge-on, on its own mass: the hook scales each segment's stretch by
  // its ends' inverse masses so the stretch answers on their own masses. Carried all three ways it rang sqrt(2/3) as fast
  // in water (KB-PHYS-ROD-AXIALMASS). Measured: its axial frequency in water 0.26 % above air's (its buoyancy on the
  // stretched length lifts it 0.27 % less far), and let go unstretched, its first peak at the same step and 0.3 % shorter;
  // held to 0.5 %, a step and 0.5 %.
  const { segmentLoads } = await import('../dist/loads.js');
  const water = {
    density: 1000,
    elevation: () => 10,
    water: {
      medium: 'water',
      cell: [0, 0, 0],
      sample(_x, _y, _z, _t, out = { velocity: [0, 0, 0], density: 0, temperature: 0 }) {
        out.velocity[0] = out.velocity[1] = out.velocity[2] = 0;
        out.density = 1000;
        out.temperature = 293;
        return out;
      },
    },
  };
  const L = 2,
    r = 0.01,
    A = Math.PI * r * r,
    n = 20,
    hz = 600;
  const ring = async (loads) => {
    const world = new PhysicsWorld({ rate: { num: hz, den: 1 } });
    using rod = await CosseratRod.load(world, {
      start: [0, 0, 0],
      end: [0, -L, 0],
      segments: n,
      radius: r,
      density: 2000,
      youngModulus: 1000 / A,
      selfContacts: false,
      damping: 0,
      ...(loads ? { loads } : {}),
    });
    const stretch = [0];
    for (let frame = 1; frame <= 3 * hz; frame++) {
      world.advance(frame);
      stretch.push(-rod.points()[3 * n + 1] - L);
    }
    const mean = stretch.reduce((a, b) => a + b, 0) / stretch.length,
      ups = [];
    for (let i = 1; i < stretch.length; i++)
      if (stretch[i - 1] < mean && stretch[i] >= mean)
        ups.push(i - 1 + (mean - stretch[i - 1]) / (stretch[i] - stretch[i - 1]));
    let first = 1;
    while (!(stretch[first] >= stretch[first - 1] && stretch[first] > stretch[first + 1])) first++;
    return { frequency: ((ups.length - 1) * hz) / (ups[ups.length - 1] - ups[0]), first, peak: stretch[first] };
  };
  const air = await ring(null),
    wet = await ring(segmentLoads(water, { period: Infinity, vortex: false })),
    // The submerged weight is half the dry weight, so the stretch and its snap halve.
    peak = wet.peak / (air.peak / 2);
  assert.ok(
    Math.abs(wet.frequency / air.frequency - 1) < 5e-3,
    `in water ${wet.frequency} Hz, in air ${air.frequency} Hz`,
  );
  assert.ok(Math.abs(wet.first - air.first) <= 1, `the snap peaked at step ${wet.first} in water, ${air.first} in air`);
  assert.ok(Math.abs(peak - 1) < 5e-3, `in water the snap reached ${peak} of half the dry snap`);
});

test('its default links bend to within 1 % of Euler-Bernoulli by the measured (1 - 1 / n)^2 law, or a stated accuracy', async () => {
  // The slender cantilever above deflects (1 - 1 / n)^2 of w L^4 / 8EI at n links, up to 1e-4 short of it (1.006 % short at
  // 200 links). The default is the fewest links within `accuracy` (default 1 %) with that margin: 202; 5 % asks 40. Held:
  // the count, and the deflection within 1 %.
  const E = 1e10,
    r = 0.01,
    expected = (1000 * Math.PI * r * r * g) / (8 * E * ((Math.PI * r ** 4) / 4));
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } });
  const rod = await CosseratRod.load(world, {
    start: [0, 0, 0],
    end: [1, 0, 0],
    radius: r,
    density: 1000,
    youngModulus: E,
    selfContacts: false,
  });
  assert.equal(rod.segments, 202);
  let sum = 0;
  for (let frame = 1; frame <= 600; frame++) {
    world.advance(frame);
    if (frame > 480) sum += -rod.points()[3 * 202 + 1] / 120;
  }
  rod[Symbol.dispose]();
  assert.ok(Math.abs(sum / expected - 1) <= 0.01, `202 links bent ${sum} m, Euler-Bernoulli ${expected} m`);
  const coarse = await CosseratRod.load(new PhysicsWorld({ rate: { num: 60, den: 1 } }), {
    start: [0, 0, 0],
    end: [1, 0, 0],
    accuracy: 0.05,
  });
  assert.equal(coarse.segments, 40);
  coarse[Symbol.dispose]();
  await assert.rejects(CosseratRod.load(world, { start: [0, 0, 0], end: [1, 0, 0], accuracy: 1 }), {
    name: 'MargoError',
    message: /accuracy/,
  });
});
