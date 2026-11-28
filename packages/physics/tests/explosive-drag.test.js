// Fragment drag (FIRE-05): Bagheri and Bonadonna's (2016) Newton drag correction for freely falling (tumbling) particles
// by shape, and the drag rise with Mach number of Carter, Jandir and Kress's (2011) fits to ballistic-range spheres and
// cubes, as the fragment flight reads them.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bluffness,
  CUBE_NEWTON_CORRECTION,
  cubeDrag,
  fragmentDrag,
  flyFragments,
  IMPACT_FRAGMENT_SHAPE,
  MACH_ENTRIES,
  MACH_STEPS,
  machDragRise,
  machDragTable,
  newtonDragCorrection,
  SOUND_SPEED,
  sphereDrag,
} from '../dist/explosive.js';

const scale = MACH_STEPS / SOUND_SPEED;

test("Carter et al.'s curves: a sphere's drag 0.424 at low speed, nearly doubled by Mach 1.5 and level at 0.92; a cube's 1.04 to 1.67", () => {
  assert.ok(Math.abs(sphereDrag(0) - 0.424) < 1e-12);
  assert.ok(Math.abs(cubeDrag(0) - 1.04) < 1e-12);
  // "These both almost double as the speed increases to Mach 1.5, and then they level off" (section 2).
  assert.ok(sphereDrag(1.5) / sphereDrag(0) > 1.8 && cubeDrag(1.5) / cubeDrag(0) > 1.6);
  assert.ok(Math.abs(sphereDrag(8) - 0.92) < 1e-3 && Math.abs(cubeDrag(8) - 1.67) < 1e-3);
  // The cube is always about twice the sphere.
  for (const m of [0, 0.5, 1, 2, 4, 8]) {
    const r = cubeDrag(m) / sphereDrag(m);
    assert.ok(r > 1.5 && r < 2.5, `Mach ${m}: ${r}`);
  }
  // The table the flight reads holds the curves to 0.25% (the worst at the sphere's join, Mach 0.722; the cube's own
  // fit steps 1.3% at Mach 1.15, so the table bridges that step).
  const t = machDragTable();
  assert.equal(t.length, 2 * MACH_ENTRIES);
  for (let m = 0; m <= 8; m += 0.001) {
    const s = sphereDrag(m) / sphereDrag(0);
    assert.ok(Math.abs(machDragRise(t, m * SOUND_SPEED, scale, 1, 0) / s - 1) < 2.5e-3, `sphere at Mach ${m}`);
    if (Math.abs(m - 1.15) > 1 / MACH_STEPS) {
      const c = cubeDrag(m) / cubeDrag(0);
      assert.ok(Math.abs(machDragRise(t, m * SOUND_SPEED, scale, 1, 1) / c - 1) < 2.5e-3, `cube at Mach ${m}`);
    }
  }
  // Past Mach 8 the rise holds; a = b = 0 holds the coefficient at every speed (a shot that is not round).
  assert.equal(machDragRise(t, 20 * SOUND_SPEED, scale, 1, 0), machDragRise(t, 8 * SOUND_SPEED, scale, 1, 0));
  assert.equal(machDragRise(t, 3 * SOUND_SPEED, scale, 0, 0), 1);
});

test("Bagheri and Bonadonna's kN: 1 for a sphere, rising as a particle flattens, their in-air fit where it applies", () => {
  assert.equal(newtonDragCorrection({ elongation: 1, flatness: 1 }, 2000), 1);
  // Eqs. 29-31 as printed, with log base 10 and exp natural: alpha2 = 0.45 + 10 / (exp(2.5 log r) + 30),
  // beta2 = 1 - 37 / (exp(3 log r) + 100), log kN = alpha2 (-log FN)^beta2.
  const eq29 = (fn, r) => {
    const a = 0.45 + 10 / (Math.exp(2.5 * Math.log10(r)) + 30),
      b = 1 - 37 / (Math.exp(3 * Math.log10(r)) + 100);
    return 10 ** (a * (-Math.log10(fn)) ** b);
  };
  const shapes = [
    [0.7, 0.7],
    [1, 0.4],
    [0.5, 0.9],
    [0.8, 0.25],
  ];
  for (const [e, f] of shapes)
    for (const ratio of [2, 50, 500, 2130, 6400]) {
      const kN = newtonDragCorrection({ elongation: e, flatness: f }, ratio);
      assert.ok(Math.abs(kN / eq29(f * f * e, ratio) - 1) < 1e-12, `e ${e} f ${f} ratio ${ratio}`);
    }
  // Eq. 28, their fit on particles in air alone (ratios 150 to 2130): log kN = 0.45 (-log FN)^0.99. At the dense end of
  // that range Eq. 29 meets it to 1.5% (alpha2 0.452 and beta2 0.998 against 0.45 and 0.99; the flattest shape differs
  // most), inside the 10.9% mean error of either, so the general fit carries the in-air one.
  for (const [e, f] of shapes) {
    const fn = f * f * e;
    const eq28 = 10 ** (0.45 * (-Math.log10(fn)) ** 0.99);
    const kN = newtonDragCorrection({ elongation: e, flatness: f }, 2130);
    assert.ok(Math.abs(kN / eq28 - 1) < 0.015, `e ${e} f ${f}: ${kN} against ${eq28}`);
  }
  // kN is more sensitive to flatness than to elongation (their Fig. 16).
  const flat = newtonDragCorrection({ elongation: 1, flatness: 0.5 }, 2000),
    long = newtonDragCorrection({ elongation: 0.5, flatness: 1 }, 2000);
  assert.ok(flat > long && long > 1);
  // Lighter particles show more of their area (Eq. 29-31): at a given shape, kN falls as the density ratio rises.
  assert.ok(newtonDragCorrection({}, 10) > newtonDragCorrection({}, 100));
  // The default, Fujiwara et al.'s impact fragment, 2 : sqrt 2 : 1.
  assert.ok(Math.abs(IMPACT_FRAGMENT_SHAPE.elongation - Math.SQRT1_2) < 1e-15);
  const rock = newtonDragCorrection({}, 2600 / 1.225);
  assert.ok(rock > 1.5 && rock < 1.7, `rock kN ${rock}`);
  for (const bad of [{ elongation: 0 }, { flatness: 1.2 }, { elongation: Number.NaN }])
    assert.throws(() => newtonDragCorrection(bad, 2000), /You must|Pass the axis ratio/);
  assert.throws(() => newtonDragCorrection({}, 1), /density/);
});

test("bluffness: a sphere takes the sphere's Mach rise, a cube or a tumbling plate the cube's, others between", () => {
  // A cube's kN: its 1.04 on its face moved onto its volume-equivalent sphere's area, over the sphere's 0.424.
  assert.ok(Math.abs(CUBE_NEWTON_CORRECTION - 1.04 / ((Math.PI / 4) * (6 / Math.PI) ** (2 / 3)) / 0.424) < 1e-12);
  assert.equal(bluffness(1), 0);
  assert.equal(bluffness(CUBE_NEWTON_CORRECTION), 1);
  assert.equal(bluffness(newtonDragCorrection({ elongation: 1, flatness: 0.2 }, 6400)), 1);
  const [k, a, b] = fragmentDrag(1.225, 0.46, 0.01, 0.004);
  assert.ok(Math.abs(k - (1.225 * 0.46 * Math.PI * 1e-4) / 8 / 0.004) < 1e-15);
  assert.equal(a, 1);
  assert.equal(b, 0);
});

test('a steel fragment at Mach 5 slows by its rising drag: it loses more speed than its low-speed coefficient alone gives', () => {
  const m = 0.01,
    d = ((6 * m) / (Math.PI * 7850)) ** (1 / 3);
  const cd = 0.46 * newtonDragCorrection({}, 7850 / 1.225);
  const row = fragmentDrag(1.225, cd, d, m);
  const speedAfter = (drag) => {
    const f = new Float64Array([0, 100, 0, 5 * SOUND_SPEED, 0, 0, m, 1]);
    for (let k = 0; k < 60; k++)
      flyFragments(
        f,
        Float64Array.from(drag),
        new Float64Array(1),
        1,
        1 / 600,
        k / 600,
        [0, 0, 0],
        -1e9,
        null,
        machDragTable(),
        scale,
      );
    return f[3];
  };
  const rising = speedAfter(row),
    held = speedAfter([row[0], 0, 0]);
  assert.ok(rising < held, `${rising} against ${held}`);
  // At Mach 5 the drag of a fragment this bluff is about 1.9 times its low-speed drag (between the sphere's 2.2 and the
  // cube's 1.6): over the first step the speed it loses is that much more.
  const rise = machDragRise(machDragTable(), 5 * SOUND_SPEED, scale, row[1], row[2]);
  assert.ok(rise > 1.6 && rise < 2.2, `rise ${rise}`);
});
