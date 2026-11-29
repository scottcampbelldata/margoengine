// Viscous roll damping of `floating` (SEA-12, parity bar P12 point 2): a sharp-cornered box let go heeled rolls down as
// a model test's did. The measured case is Jung, Chang and Jo, "Viscous effect on the roll motion of a rectangular
// structure", J. Eng. Mech. 132(2), 2006, as Gu, Day and Boulougouris report it (STAB 2015, section 4): a box 0.3 m
// wide and 0.1 m high at 0.05 m draft in fresh water, across a flume 0.9 m wide, let go at 15 degrees; a natural
// period of 0.93 s and an equivalent linear damping b = 0.519 N m s a metre from the trendline of its decay, the loss a
// swing K times the swing's mean (Bhattacharyya 1978; b = K T Delta GM / pi^2). Its roll inertia is 0.236 kg m^2/m (Gu
// et al.) and its centre of gravity the one its period gives, 0.0625 m above the keel (GM 0.1125 m), as SEA-08's test
// of the same box takes it (tests/coupling/seakeeping.test.js). Nothing is fitted to the decay: the damping is the
// panel method's waves, Ikeda's eddy making (for a sharp-cornered section Ikeda, Fujiwara and Katayama's barge formula
// of 1993, from their own flat barge) and Kato's skin friction (ITTC 7.5-02-07-04.5 eqs. 37-39, 43 and 46).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { floating, LoadSolver } from '../dist/loads.js';
import { PhysicsWorld, RigidSolver } from '../dist/world.js';

await Physics.load();
const RHO = 1000,
  G = 9.81,
  RATE = 240,
  [L, D, B, T] = [0.9, 0.1, 0.3, 0.05],
  M = RHO * L * B * T,
  GM = 0.1125,
  MEASURED = (0.519 * Math.PI ** 2) / (0.93 * RHO * B * T * G * GM);

const water = () => ({
  cell: [0, 0, 0],
  density: RHO,
  elevation: () => 0,
  water: {
    medium: 'water',
    cell: [0, 0, 0],
    sample: (_x, _y, _z, _t, out = { velocity: [0, 0, 0], density: 0, temperature: 288 }) => {
      out.velocity[0] = out.velocity[1] = out.velocity[2] = 0;
      out.density = RHO;
      return out;
    },
  },
});

/** Jung's box floated upright, then let go heeled `degrees`: the decay's K and its period. `more` edits its bodies. */
async function decay(options = {}, more = (bodies) => bodies, degrees = 15) {
  const angle = (degrees * Math.PI) / 180,
    physics = new Physics(null, { fixedTimestep: 1 / RATE, gravity: [0, -G, 0] }),
    body = physics.addBody(null, {
      position: [0, D / 2 - T, 0],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass: M },
      linearDamping: 0,
      angularDamping: 0,
    });
  body.setMassProperties({
    mass: M,
    centerOfMass: [0, 0.0625 - D / 2, 0],
    inertia: [0.236 * L, (M * (L * L + B * B)) / 12, (M * (L * L + D * D)) / 12],
  });
  const sea = water(),
    bodies = more(await floating(physics, body, { sea, gravity: G, ...options }));
  body.setRotation([Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)]);
  const world = new PhysicsWorld({ rate: { num: RATE, den: 1 }, gravity: [0, -G, 0] })
    .add(new RigidSolver(), { physics })
    .add(new LoadSolver(), { sea, bodies, level: 2, viscosity: 1e-6 })
    .couple(['loads', 'rigid'], 'staggered');
  const roll = [],
    crossings = [];
  let last = 0;
  for (let f = 1; f <= 10 * RATE; f++) {
    world.advance(f);
    const now = 2 * Math.atan2(body.rotation[0], body.rotation[3]);
    if (last > 0 && now <= 0) crossings.push(f - now / (now - last));
    last = now;
    roll.push(now);
  }
  // Each swing's turn, in degrees; the trendline through the origin of the loss a swing against its mean, to 0.5.
  const peaks = [degrees];
  for (let i = 1; i + 1 < roll.length; i++)
    if (Math.abs(roll[i]) > Math.abs(roll[i - 1]) && Math.abs(roll[i]) >= Math.abs(roll[i + 1]))
      peaks.push((Math.abs(roll[i]) * 180) / Math.PI);
  let xy = 0,
    xx = 0;
  for (let i = 0; i + 1 < peaks.length && peaks[i + 1] > 0.5; i++) {
    const mean = (peaks[i] + peaks[i + 1]) / 2;
    xy += mean * (peaks[i] - peaks[i + 1]);
    xx += mean * mean;
  }
  physics[Symbol.dispose]();
  return { K: xy / xx, period: (crossings.at(-1) - crossings[0]) / (crossings.length - 1) / RATE, bodies };
}

test("SEA-12 floating roll damping: Jung, Chang and Jo's box rolls down as measured (held out: no formula here was fitted to it)", async () => {
  const full = await decay(),
    potential = await decay({ rollDamping: false });
  // The period is the hydrostatics and the panel method's added roll inertia: 5 %, as SEA-08's test of the box.
  assert.ok(Math.abs(full.period - 0.93) <= 0.05 * 0.93, `period ${full.period} s against the measured 0.93 s`);
  // Without its eddies and friction the box rolls on, at under a third of the measured decay.
  assert.ok(potential.K < MEASURED / 3, `waves alone: K ${potential.K} against the measured ${MEASURED}`);
  // In open water the box's waves spread; in the flume it spanned they could not, and carried more: the same box as a
  // two-dimensional section rolls down with K 0.095 on its waves alone (SEA-08's strip theory, the test named above).
  // In open water the model is therefore under the measurement, by less than that difference.
  const flume = 0.095 - potential.K;
  assert.ok(full.K < MEASURED && full.K > MEASURED - flume, `open water: K ${full.K} against ${MEASURED}`);
  // With the flume's share of the waves given back as a linear moment (b = K T Delta GM / pi^2, a computed figure, not
  // a fit), the decay is the measured one. Bound 10 %: Gu et al.'s viscous-flow model reproduces the measured b to
  // 3.2 %; the panel tier's damping is within 8 % (the Kramer test's bound) on the third of K the waves carry, 3 %;
  // the rest is the trendline's weight on the first swings, where the eddy formula's quadratic law is 4 % a swing.
  const b = (flume * 0.93 * M * G * GM) / Math.PI ** 2,
    inFlume = await decay({}, (bodies) => [
      {
        ...bodies[0],
        rollDamping: [
          ...bodies[0].rollDamping,
          { axis: [1, 0, 0], eddy: 0, friction: b / Math.sqrt(2 * Math.PI * 1e-6), frequency: 1 },
        ],
      },
      ...bodies.slice(1),
    ]);
  assert.ok(Math.abs(inFlume.K - MEASURED) <= 0.1 * MEASURED, `in the flume: K ${inFlume.K} against ${MEASURED}`);
  // Eddy making is quadratic: a smaller heel decays by a smaller share a swing.
  const small = await decay({}, undefined, 5);
  assert.ok(small.K < 0.75 * full.K, `let go at 5 degrees: K ${small.K} against ${full.K} at 15`);
});

test('SEA-12 floating roll damping: the coefficients are the closed forms, per axis, and only for what floats', async () => {
  // Jung's box with the inertia about its long axis given or left at the collider's, at a rotation and a mass.
  const physics = new Physics(null, { fixedTimestep: 1 / RATE, gravity: [0, -G, 0] }),
    inertia = 0.236 * L,
    damping = async (rotation, mass = M) => {
      const body = physics.addBody(null, {
        rotation,
        colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass },
      });
      body.setMassProperties({ mass, centerOfMass: [0, 0.0625 - D / 2, 0], inertia: [inertia, 1, 1] });
      return (await floating(physics, body, { sea: { density: RHO }, gravity: G, radiation: 'none' }))[0].rollDamping;
    },
    upright = [0, 0, 0, 1],
    [roll, pitch] = await damping(upright);
  // Ikeda, Fujiwara and Katayama's barge formula as a quadratic moment: (3/4) rho L d^4 (H0^2 + 1 - OG/d)
  // (H0^2 + (1 - OG/d)^2), with the centre of gravity 0.0125 m above the waterline (OG = -0.0125 m).
  const h0 = B / (2 * T),
    og = -0.0125 / T,
    eddy = 0.75 * RHO * L * T ** 4 * (h0 * h0 + 1 - og) * (h0 * h0 + (1 - og) ** 2);
  assert.deepEqual(roll.axis, [1, 0, 0]);
  assert.ok(Math.abs(roll.eddy - eddy) <= 1e-6 * eddy, `roll eddy ${roll.eddy} against ${eddy}`);
  assert.ok(Math.abs(roll.immersion - 0.5) < 1e-6, 'half wet');
  assert.ok(Math.abs(Math.abs(pitch.axis[2]) - 1) < 1e-12 && pitch.eddy > roll.eddy, 'pitch about the short axis');
  // Turned a quarter about the vertical the same box has the same roll about its own long axis.
  const s = Math.SQRT1_2,
    [turned] = await damping([0, s, 0, s]);
  assert.ok(Math.abs(Math.abs(turned.axis[0]) - 1) < 1e-6 && Math.abs(turned.eddy - eddy) <= 1e-6 * eddy);
  // With its inertia, the natural frequency is the wall-sided one: sqrt(m g GM / I), GM = T/2 + B^2 / (12 T) - KG.
  const natural = Math.sqrt((M * G * (T / 2 + (B * B) / (12 * T) - 0.0625)) / inertia);
  assert.ok(Math.abs(roll.frequency - natural) <= 1e-4 * natural, `${roll.frequency} against ${natural} rad/s`);
  // A body too heavy to float sheds no surface eddies.
  assert.equal(await damping(upright, 2 * RHO * L * D * B), undefined);
  physics[Symbol.dispose]();
});

test('SEA-12 roll damping is refused when malformed, naming the fix', () => {
  const sea = water(),
    make = (rollDamping) =>
      new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new LoadSolver(), {
        sea,
        bodies: [{ row: 0, shape: { box: [1, 1, 1] }, rollDamping }],
      });
  for (const bad of [
    [{ axis: [2, 0, 0], eddy: 1, friction: 0, frequency: 0 }],
    [{ axis: [1, 0, 0], eddy: -1, friction: 0, frequency: 0 }],
    [{ axis: [1, 0, 0], eddy: 1, friction: 0, frequency: 0, immersion: 0 }],
    'ikeda',
  ])
    assert.throws(() => make(bad), { code: 'unsupported', message: /roll damping/i });
});
