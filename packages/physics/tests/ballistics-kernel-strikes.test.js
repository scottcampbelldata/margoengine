// The strikes in the ballistics kernel (BREAK-05 point 6): every strike law worked in Rust and Wasm, bit for bit the
// TypeScript function it names, on 1, 2 and 4 participants, with its work counted per law.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AL_6061_T6511,
  CONCRETE,
  GRAVELLY_EARTH,
  OAK,
  WATER,
  ballisticLimit,
  passage,
  passageTime,
  penetration,
  plate,
  plateBallisticLimit,
  plateResidualSpeed,
  residualSpeed,
  ricochet,
} from '../dist/ballistics.js';
import { STRIKE_LAWS, loadBallisticsKernel } from '../dist/ballistics-kernel.js';

const ball = { mass: 5.87, diameter: 0.1475 };
const pointed = { mass: 0.5, diameter: 0.0254, crh: 3 };
const bullet = { mass: 0.0207, diameter: 0.0071, crh: 3 };
const al = plate(AL_6061_T6511);

const requests = [
  { law: 'penetration', target: OAK, shot: ball, speed: 400 },
  { law: 'penetration', target: CONCRETE, shot: pointed, speed: 600 },
  { law: 'penetration', target: CONCRETE, shot: pointed, speed: 20 },
  { law: 'penetration', target: al, shot: bullet, speed: 800 },
  { law: 'residualSpeed', target: OAK, shot: ball, speed: 450, thickness: 0.4 },
  { law: 'residualSpeed', target: CONCRETE, shot: pointed, speed: 700, thickness: 0.03 },
  { law: 'passageTime', target: GRAVELLY_EARTH, shot: ball, speed: 300, left: 120 },
  { law: 'passageTime', target: CONCRETE, shot: pointed, speed: 700, left: 650 },
  { law: 'ballisticLimit', target: OAK, shot: pointed, thickness: 0.2 },
  { law: 'ballisticLimit', target: CONCRETE, shot: pointed, thickness: 0.01 },
  { law: 'plateResidualSpeed', target: al, shot: bullet, speed: 900, thickness: 0.0254 },
  { law: 'plateResidualSpeed', target: al, shot: bullet, speed: 200, thickness: 0.0254 },
  { law: 'plateBallisticLimit', target: al, shot: bullet, thickness: 0.0254 },
  { law: 'ricochet', target: WATER, shot: ball, speed: 300, angle: 0.08 },
  { law: 'ricochet', target: GRAVELLY_EARTH, shot: ball, speed: 200, angle: 0.15, gravity: 9.81, air: 0.001 },
  { law: 'passage', target: OAK, shot: ball, speed: 450, angle: 0.6, thickness: 0.3 },
  // The tiers on a plate: its cavity law at 'high' (the default), its closed form at 'fast'.
  { law: 'penetration', target: al, shot: bullet, speed: 800, fidelity: 'fast' },
  { law: 'residualSpeed', target: al, shot: bullet, speed: 900, thickness: 0.0254 },
  { law: 'passageTime', target: al, shot: bullet, speed: 900, left: 300 },
  { law: 'ballisticLimit', target: al, shot: bullet, thickness: 0.0254, fidelity: 'fast' },
  // The glance law's fast tier: each ring in closed form.
  { law: 'ricochet', target: WATER, shot: ball, speed: 300, angle: 0.08, fidelity: 'fast' },
  {
    law: 'ricochet',
    target: GRAVELLY_EARTH,
    shot: ball,
    speed: 200,
    angle: 0.15,
    gravity: 9.81,
    air: 0.001,
    fidelity: 'fast',
  },
  { law: 'ricochet', target: OAK, shot: ball, speed: 30, angle: 0.002, fidelity: 'fast' },
  { law: 'passage', target: OAK, shot: ball, speed: 450, angle: 0.6, thickness: 0.3, fidelity: 'fast' },
];

// The TypeScript function each strike names, with its arguments in order.
function reference(q) {
  const { target: t, shot: s } = q;
  switch (q.law) {
    case 'penetration':
      return penetration(t, s, q.speed, q.fidelity);
    case 'residualSpeed':
      return residualSpeed(t, s, q.speed, q.thickness, q.fidelity);
    case 'passageTime':
      return passageTime(t, s, q.speed, q.left, q.fidelity);
    case 'ballisticLimit':
      return ballisticLimit(t, s, q.thickness, q.fidelity);
    case 'plateResidualSpeed':
      return plateResidualSpeed(t, s, q.speed, q.thickness);
    case 'plateBallisticLimit':
      return plateBallisticLimit(t, s, q.thickness);
    case 'ricochet':
      return ricochet(t, s, q.speed, q.angle, q.gravity, q.air, q.fidelity);
    case 'passage':
      return passage(t, s, q.speed, q.angle, q.thickness, q.gravity, q.fidelity);
  }
}

const words = (r) => (typeof r === 'number' ? [r] : Object.values(r));

test('ballistics kernel strikes: every law keeps the TypeScript bits on 1, 2 and 4 participants, its work counted', async () => {
  const expected = requests.map(reference);
  let first;
  for (const threads of [1, 2, 4]) {
    using kernel = await loadBallisticsKernel({ threads });
    const got = kernel.strikes(requests);
    for (const [i, r] of got.entries()) {
      const want = expected[i];
      assert.equal(typeof r, typeof want, `strike ${i} gives what ${requests[i].law} gives`);
      if (typeof want === 'object') assert.deepEqual(Object.keys(r), Object.keys(want), `strike ${i}'s fields`);
      const [a, b] = [words(r), words(want)];
      for (const [k, x] of a.entries())
        assert.ok(Object.is(x, b[k]), `strike ${i} (${requests[i].law}) word ${k}: ${x} against ${b[k]}, ${threads}`);
    }
    const work = kernel.strikeWorkCounts();
    assert.equal(work.threads, threads);
    assert.equal(work.workers.length, threads);
    for (const law of STRIKE_LAWS)
      assert.equal(work.laws[law].strikes, requests.filter((q) => q.law === law).length, `${law} strikes counted`);
    // The work count: glance steps are the TypeScript steps; the plate law's cavity stresses are 16 a nose stress, 65
    // nose stresses a crossing, and the limit's halving crosses 49 times; the closed forms take none. A plate at 'high'
    // is its cavity law under the Metz-form names: a depth and its time cross twice, a passage time once.
    const steps = (law) => expected.reduce((n, r, i) => n + (requests[i].law === law ? r.steps : 0), 0);
    assert.equal(work.laws.ricochet.evaluations, steps('ricochet'));
    assert.equal(work.laws.passage.evaluations, steps('passage'));
    assert.equal(work.laws.plateBallisticLimit.evaluations, 16 * 65 * 49);
    assert.ok(work.laws.plateResidualSpeed.evaluations > 16 * 65 * 2, 'Newton crosses the plate again');
    assert.equal(work.laws.penetration.evaluations, 2 * 16 * 65);
    assert.ok(work.laws.residualSpeed.evaluations > 16 * 65 * 2, 'Newton crosses the plate again');
    assert.equal(work.laws.passageTime.evaluations, 16 * 65);
    assert.equal(work.laws.ballisticLimit.evaluations, 0, 'the fast tier is closed form');
    if (threads > 1)
      assert.ok(
        work.workers.every((w) => STRIKE_LAWS.some((law) => w[law].strikes > 0)),
        'every participant took strikes',
      );
    first ??= work.laws;
    assert.deepEqual(work.laws, first, 'the same work however it splits');
  }
});

test("ballistics kernel strikes: the Metz media and concrete give the same bits at 'high' and 'fast'", async () => {
  using kernel = await loadBallisticsKernel();
  const same = [
    { law: 'penetration', target: OAK, shot: ball, speed: 400 },
    { law: 'penetration', target: CONCRETE, shot: pointed, speed: 600 },
    { law: 'residualSpeed', target: GRAVELLY_EARTH, shot: ball, speed: 450, thickness: 0.4 },
    { law: 'passageTime', target: CONCRETE, shot: pointed, speed: 700, left: 650 },
    { law: 'ballisticLimit', target: OAK, shot: pointed, thickness: 0.2 },
  ];
  const [high, fast] = ['high', 'fast'].map((fidelity) => kernel.strikes(same.map((q) => ({ ...q, fidelity }))));
  for (const [i, r] of high.entries()) {
    const [a, b, c] = [words(r), words(fast[i]), words(reference(same[i]))];
    for (const [k, x] of a.entries()) assert.ok(Object.is(x, b[k]) && Object.is(x, c[k]), `${same[i].law} word ${k}`);
  }
});

test('ballistics kernel strikes: a strike its law refuses is refused with that law’s coded error', async () => {
  using kernel = await loadBallisticsKernel();
  const refused = [
    { law: 'penetration', target: OAK, shot: ball, speed: 2000 },
    { law: 'residualSpeed', target: OAK, shot: ball, speed: 400, thickness: -1 },
    { law: 'passageTime', target: OAK, shot: ball, speed: 400, left: 500 },
    { law: 'plateResidualSpeed', target: OAK, shot: bullet, speed: 400, thickness: 0.01 },
    { law: 'ricochet', target: WATER, shot: { ...ball, crh: Number.NaN }, speed: 300, angle: 2 },
    { law: 'ricochet', target: WATER, shot: ball, speed: 300, angle: 0.1, air: 101 },
    { law: 'passage', target: OAK, shot: ball, speed: 300, angle: 0.1, thickness: 0 },
    { law: 'penetration', target: OAK, shot: { ...ball, crh: Number.NaN }, speed: 300 },
    { law: 'residualSpeed', target: al, shot: bullet, speed: 900, thickness: 0.01, fidelity: 'medium' },
    { law: 'passageTime', target: al, shot: bullet, speed: 900, left: 950 },
  ];
  for (const q of refused) {
    let want;
    try {
      reference(q);
    } catch (error) {
      want = error;
    }
    assert.ok(want, `${q.law} refuses it in TypeScript`);
    assert.throws(() => kernel.strikes([requests[0], q]), { code: want.code, message: want.message });
  }
  assert.throws(() => kernel.strikes([{ ...requests[0], law: 'splash' }]), { code: 'unsupported' });
  assert.deepEqual(kernel.strikes([]), []);
  kernel.close();
  assert.throws(() => kernel.strikes(requests), { code: 'state' });
});
