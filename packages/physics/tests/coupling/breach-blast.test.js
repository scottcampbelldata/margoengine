// A blast breaks the dam (HYDRO-05 reading FIRE-05's explosions): a buried charge whose crater reaches the crest cuts the
// bank at once; one whose rupture zone (1.5 crater radii, Glasstone and Dolan 1977) reaches it breaks it across the zone; one
// whose plastic zone (2.5 radii) reaches it cracks it, and it pipes; one farther away leaves it standing. The breach starts
// at the step the charge goes off, and the coupled run seeks bit for bit.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DamBreach } from '../../dist/breach.js';
import { ExplosionSolver, EXPLOSION_WORDS } from '../../dist/explosive.js';
import { PhysicsWorld } from '../../dist/world.js';
import { seekEqualsContinuous } from './harness.js';

/** A 10 t charge buried 6 m, going off at 0.5 s, and a dam whose crest runs along x, `distance` m to the north of it. */
function make(distance, rate = { num: 60, den: 1 }) {
  const world = new PhysicsWorld({ rate, gravity: [0, -9.81, 0] }),
    charges = new ExplosionSolver('charges'),
    breach = new DamBreach('dam', { explosions: charges.explosionsField });
  world.add(charges, { charges: [{ position: [0, -6, 0], time: 0.5, mass: 10_000, depth: 6 }] });
  world.add(breach, {
    dam: { crest: 10, base: 0, crestLength: 200, position: [0, distance], along: [1, 0] },
    reservoir: { level: 9, storage: { volume: 5e5, exponent: 2 } },
  });
  return { world, charges, breach };
}

test('the field layout the breach reads is FIRE-05s', () => {
  assert.equal(EXPLOSION_WORDS, 14);
});

test('a blast cuts, breaks, cracks or spares the dam by its crater zones', () => {
  const probe = make(1000);
  probe.world.advance(40);
  const radius = probe.charges.charge(0).craterRadius;
  assert.ok(radius > 5, `crater radius ${radius} m`);
  assert.equal(probe.breach.read().phase, 'intact', 'far away the dam stands');
  for (const [factor, phase, wide] of [
    [0.6, 'open', radius],
    [1.3, 'open', 1.5 * radius],
    [2.0, 'piping', 0],
    [3.0, 'intact', 0],
  ]) {
    const { world, breach } = make(factor * radius);
    world.advance(29);
    assert.equal(breach.read().phase, 'intact', `before the charge goes off (${factor} R)`);
    world.advance(40);
    const s = breach.read();
    assert.equal(s.phase, phase, `${factor} crater radii`);
    if (phase === 'open') {
      // Cut to the base across the zone's chord at the crest.
      const d = factor * radius,
        chord = 2 * Math.sqrt(wide * wide - d * d);
      assert.ok(s.started >= 0.5 - 1e-9 && s.started <= 0.5 + 2 / 60, `started at ${s.started} s`);
      assert.ok(Math.abs(s.bottomWidth - chord) < 1e-6 * chord + 1e-9 || s.bottomWidth > chord, `width ${s.bottomWidth} against ${chord}`);
      assert.equal(s.bottom, 0);
    }
  }
});

test('the blast-broken dam seeks bit for bit', () => {
  const probe = make(1000);
  probe.world.advance(40);
  const radius = probe.charges.charge(0).craterRadius;
  seekEqualsContinuous(() => make(1.2 * radius, { num: 24, den: 1 }).world, { frames: 48, at: 6 });
});
