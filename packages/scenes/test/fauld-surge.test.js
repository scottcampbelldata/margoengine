// The Fauld blast's base surge on film time (scenes/fauld-surge.ts over FIRE-05 and EARTH-03): nothing moves before the
// store goes off, its column then pours out over the ground as a dusty current that lays its dust on the bed, and the surge
// at a film second is the same reached in any order, so the shot scrubs back as well as on.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FAULD_BLASTS, FAULD_SURGE, fauldSurge, fauldSurgeDust } from '../dist/fauld-blast.js';

/** Fields falling gently to the east, 2 m in 100. */
const height = (x) => 90 - 0.02 * x;
const blank = () => ({ depth: 0, dust: 0, velocity: [0, 0], opacity: 0 });

test("the store's charge pours out a base surge that spreads over the fields and lays its dust", async () => {
  const late = FAULD_BLASTS.map((b) => ({ ...b, at: b.at + 2 })),
    surge = await fauldSurge({ height, blasts: late });
  surge.seek(1.5);
  const l0 = surge.current.ledgerTotals();
  assert.equal(l0.released, 0, 'nothing before the store goes off');
  // The column rises some 3 km (as witnesses saw), so its dust takes about 25 s to fall back and pour out.
  surge.seek(60);
  const l = surge.current.ledgerTotals();
  assert.ok(l.released > 0, 'the column poured out');
  // The surge has run out from the crater both ways, a dark cloud on the ground.
  const east = surge.sample(500, 0, blank()),
    west = surge.sample(-500, 0, blank());
  assert.ok(east.opacity >= 1 && west.opacity >= 1, `opacity ${east.opacity} east, ${west.opacity} west`);
  assert.ok(east.velocity[0] > 0 && west.velocity[0] < 0, 'it flows outward');
  // Its settled dust is on the bed: the bed rose by what the surge asked of it, and that is what settled at the bed's
  // packing but for the last step's, which the bed takes on its next step.
  const { columns, width } = surge.shape,
    d = width / columns;
  let rise = 0;
  for (let i = 0; i <= columns; i++)
    for (let j = 0; j <= columns; j++) {
      const x = surge.shape.centre[0] - width / 2 + i * d,
        z = surge.shape.centre[1] - width / 2 + j * d,
        w = (i === 0 || i === columns ? 0.5 : 1) * (j === 0 || j === columns ? 0.5 : 1);
      rise += surge.deposit(x, z) * w * d * d;
    }
  const asked = surge.bed.requestedVolume(),
    settled = l.grains[0].settled / 0.6;
  assert.ok(asked > 0 && Math.abs(rise / asked - 1) < 1e-9, `bed ${rise} m^3 against ${asked} asked`);
  assert.ok(asked <= settled && asked > 0.99 * settled, `asked ${asked} of ${settled} settled`);
  assert.equal(FAULD_SURGE.grain.diameter, 5e-5);
});

test('the surge at a film second is the same reached in any order', async () => {
  const a = await fauldSurge({ height, blasts: FAULD_BLASTS }),
    b = await fauldSurge({ height, blasts: FAULD_BLASTS });
  a.seek(25);
  a.seek(12);
  b.seek(12);
  assert.equal(a.world.hash(), b.world.hash());
  assert.ok(Math.abs(a.time - 12) < 1e-12);
  assert.throws(() => a.seek(-1), RangeError);
});

test('the surge is drawn as dust standing on the ground, from its own grid at the film second', async () => {
  const late = FAULD_BLASTS.map((b) => ({ ...b, at: b.at + 2 })),
    surge = await fauldSurge({ height, blasts: late }),
    dust = fauldSurgeDust(surge, height);
  surge.seek(1.5);
  assert.equal(dust.puffs().length, 0, 'nothing to draw before the store goes off');
  surge.seek(45);
  const puffs = dust.puffs();
  assert.ok(puffs.length > 20, `${puffs.length} puffs`);
  for (const p of puffs) {
    const [x, y, z] = p.centre,
      at = surge.sample(x, z, blank());
    assert.ok(
      y > height(x) && p.visibility > 0 && p.visibility <= 1,
      `puff at ${y} m over ${height(x)}, depth ${at.depth}`,
    );
  }
});
