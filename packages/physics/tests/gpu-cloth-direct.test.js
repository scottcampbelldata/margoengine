// Directing a GPU cloth for film (SOFT-01 point 7), on its CPU twin (the same passes the GPU runs; gpu-cloth-check.mjs
// compares the two): `cloth.cue({at, gust | pull})` places a gust in its air and a hand's pull at a time on its clock, and
// `seed` picks another take of the same gusty wind. Cues land on their step, move nothing before it, and replay after a
// restore. `cloth.setTargetShape(shape, {frequency})` (and `cue({at, target})`) draws it toward a shape fitted to where it
// is, every substep on the GPU, with no net force or torque.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GPUCloth, clothStateHash } from '../dist/gpu-cloth.js';
import { SoftBodyDesc, targetPull } from '../dist/soft.js';

await GPUCloth.load();

/** A 1 m sheet of 11 by 11 in the x-y plane, faces along z, no gravity, still air. */
const sheet = (options = {}) =>
  new GPUCloth(SoftBodyDesc.cloth([-0.5, 1, 0], [0.1, 0, 0], [0, 0.1, 0], 11, 11), {
    gravity: [0, 0, 0],
    turbulence: 0,
    tethers: false,
    ...options,
  });
const meanZ = (cloth) => {
  const p = cloth.positions();
  let z = 0;
  for (let i = 0; i < cloth.count; i++) z += p[3 * i + 2];
  return z / cloth.count;
};

test('a gust moves the sheet only from its time and only where it is placed', () => {
  const cloth = sheet();
  cloth.cue({ at: 0.25, gust: { center: [0, 1.5, 0], radius: 2, velocity: [0, 0, 6], duration: 0.5 } });
  cloth.step(15);
  assert.equal(meanZ(cloth), 0, 'nothing moves before the gust');
  cloth.step(30);
  assert.ok(meanZ(cloth) > 0.01, `the gust blew it downwind: ${meanZ(cloth)} m`);
  const far = sheet();
  far.cue({ at: 0, gust: { center: [10, 0, 0], radius: 1, velocity: [0, 0, 6], duration: 0.5 } });
  far.step(30);
  assert.equal(meanZ(far), 0, 'a gust out of reach does nothing');
});

test('a pull moves its particles by its offset over its duration, then lets them go', () => {
  const cloth = sheet();
  const start = Array.from(cloth.positions().slice(0, 3));
  cloth.cue({ at: 0, pull: { particles: [0], offset: [0, 0, 0.3], duration: 0.5 } });
  cloth.step(30);
  const p = cloth.positions();
  for (let k = 0; k < 3; k++)
    assert.ok(Math.abs(p[k] - start[k] - [0, 0, 0.3][k]) < 1e-6, `moved by the offset: ${p[k]}`);
  assert.deepEqual(cloth.pinned, [0], 'held while pulled');
  cloth.step();
  assert.deepEqual(cloth.pinned, [], 'let go when it ends');
});

test('another seed is another take of the same gusty wind, and the same seed repeats it', () => {
  const run = (seed) => {
    const cloth = new GPUCloth(
      SoftBodyDesc.cloth([0, 2, 0], [0.05, 0, 0], [0, -0.05, 0], 12, 12).setPinnedParticles([
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
      ]),
      {
        wind: [5, 0, 1],
        turbulence: 0.4,
        seed,
      },
    );
    cloth.step(40);
    return clothStateHash(cloth.positions());
  };
  assert.equal(run(7), run(7));
  assert.notEqual(run(7), run(8));
});

test('cues replay after a restore to before them', async () => {
  const cloth = sheet();
  cloth.cue({ at: 0.1, gust: { center: [0, 1.5, 0], radius: 2, velocity: [1, 0, 4], duration: 0.4 } });
  cloth.cue({ at: 0.2, pull: { particles: [10], offset: [0.1, 0, 0.2], duration: 0.3 } });
  const saved = await cloth.snapshot();
  cloth.step(45);
  const expected = await cloth.hash();
  cloth.restore(saved);
  cloth.step(45);
  assert.equal(await cloth.hash(), expected);
});

test('bad cues are coded MargoErrors naming the fix', () => {
  const cloth = sheet();
  const coded = (fn, pattern) =>
    assert.throws(fn, (e) => e.name === 'MargoError' && pattern.test(e.message) && /errors#gpu-cloth/.test(e.message));
  coded(
    () => cloth.cue({ at: -1, gust: { center: [0, 0, 0], radius: 1, velocity: [1, 0, 0], duration: 1 } }),
    /or later/,
  );
  coded(() => cloth.cue({ at: 0, tear: { point: [0, 0, 0], radius: 1 } }), /does not tear/);
  coded(() => cloth.cue({ at: 0, gust: { center: [0, 0, 0], radius: 0, velocity: [1, 0, 0], duration: 1 } }), /radius/);
  coded(() => cloth.cue({ at: 0, pull: { particles: [999], offset: [0, 0, 1], duration: 1 } }), /indices/);
  for (let k = 0; k < 4; k++)
    cloth.cue({ at: 0, gust: { center: [0, 0, 0], radius: 1, velocity: [1, 0, 0], duration: 1 } });
  coded(
    () => cloth.cue({ at: 0.5, gust: { center: [0, 0, 0], radius: 1, velocity: [1, 0, 0], duration: 1 } }),
    /at most 4/,
  );
  coded(() => sheet({ seed: -1 }), /seed/);
});

/** The sheet's 121 points rolled a quarter turn about y (an isometric shape), then turned and moved as a rigid body. */
const rolled = (turn = 0.6, shift = [3, -2, 5]) => {
  const out = new Float64Array(363),
    radius = 2 / Math.PI,
    c = Math.cos(turn),
    s = Math.sin(turn);
  for (let j = 0; j < 11; j++)
    for (let i = 0; i < 11; i++) {
      const angle = (i * 0.1) / radius,
        x = radius * Math.sin(angle),
        y = j * 0.1,
        z = radius * (1 - Math.cos(angle)),
        o = 3 * (j * 11 + i);
      // Turned by `turn` about x.
      out[o] = x + shift[0];
      out[o + 1] = c * y - s * z + shift[1];
      out[o + 2] = s * y + c * z + shift[2];
    }
  return out;
};
/** The masses, the centre of mass, and the momentum and angular momentum about it over the mass (m/s and m^2/s). */
const motion = async (cloth) => {
  const N = cloth.count,
    state = (await cloth.snapshot()).state,
    masses = Float64Array.from({ length: N }, (_, i) => 1 / state[4 * i + 3]),
    total = masses.reduce((s, m) => s + m, 0),
    c = [0, 0, 0],
    p = [0, 0, 0],
    l = [0, 0, 0];
  for (let i = 0; i < N; i++)
    for (let k = 0; k < 3; k++) {
      c[k] += (masses[i] * state[4 * i + k]) / total;
      p[k] += (masses[i] * state[4 * (N + i) + k]) / total;
    }
  for (let i = 0; i < N; i++) {
    const r = [0, 1, 2].map((k) => state[4 * i + k] - c[k]),
      v = [0, 1, 2].map((k) => (masses[i] * state[4 * (N + i) + k]) / total);
    l[0] += r[1] * v[2] - r[2] * v[1];
    l[1] += r[2] * v[0] - r[0] * v[2];
    l[2] += r[0] * v[1] - r[1] * v[0];
  }
  return { c, p, l, state, masses };
};

test("a target shape's first pull is the CPU cloth's targetPull, particle by particle", async () => {
  const cloth = sheet({ substeps: 1, damping: 0, airDensity: 0 });
  const shape = rolled(),
    N = cloth.count,
    before = Array.from(cloth.positions());
  cloth.setTargetShape(shape, { frequency: 2 });
  cloth.step();
  const { state, masses } = await motion(cloth),
    omega = 2 * Math.PI * 2,
    dt = 1 / 60;
  const { accel } = targetPull(before, masses, () => true, shape, omega, [0, 0, 0, 1]);
  let worst = 0,
    most = 0;
  for (let i = 0; i < 3 * N; i++) {
    worst = Math.max(worst, Math.abs(state[4 * (N + ((i / 3) | 0)) + (i % 3)] - accel[i] * dt));
    most = Math.max(most, Math.abs(accel[i] * dt));
  }
  // The velocity is float32 and the fit sums 121 float32 points: 1e-5 of the largest pull bounds both.
  assert.ok(most > 0.1, `the shape pulls: ${most} m/s in a step`);
  assert.ok(worst < 1e-5 * most + 1e-6, `the pull is targetPull's to float32: off by ${worst} of ${most} m/s`);
  // The step's pulls add to no momentum, and to no angular momentum about where the particles were when pulled.
  const total = masses.reduce((sum, m) => sum + m, 0),
    p = [0, 0, 0],
    l = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    const r = before.slice(3 * i, 3 * i + 3),
      v = [0, 1, 2].map((k) => (masses[i] * state[4 * (N + i) + k]) / total);
    for (let k = 0; k < 3; k++) {
      p[k] += v[k];
      l[k] += r[(k + 1) % 3] * v[(k + 2) % 3] - r[(k + 2) % 3] * v[(k + 1) % 3];
    }
  }
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(p[k]) < 1e-6 * most, `no net force: ${p[k]} m/s of ${most}`);
    assert.ok(Math.abs(l[k]) < 1e-6 * most, `no net torque: ${l[k]} m^2/s of ${most} m/s`);
  }
});

test('a target shape bends a free sheet to it with no net force or torque, and its fall is its own', async () => {
  // Eight substeps: a float32 position 2 m from the origin rounds a substep's correction by up to 1.2e-7 m, 5.8e-5 m/s
  // over 1/480 s, which stays in the velocity: unbiased, 1.5e-6 m/s a substep over 121 particles, a random walk the
  // damping (2 /s) holds near 2e-5 m/s and 2e-5 m. The bounds below are five times that.
  const cloth = sheet({ damping: 2, airDensity: 0, substeps: 8 });
  const shape = rolled();
  const start = await motion(cloth);
  const far = (state) => {
    // Root mean square distance to the shape once fitted: targetPull's goals are the fitted shape.
    const N = cloth.count,
      x = [];
    for (let i = 0; i < N; i++) x.push(state[4 * i], state[4 * i + 1], state[4 * i + 2]);
    const { accel } = targetPull(x, start.masses, () => true, shape, 1, [0, 0, 0, 1]);
    return Math.sqrt(accel.reduce((s, a) => s + a * a, 0) / N);
  };
  const before = far(start.state);
  cloth.setTargetShape(shape, { frequency: 3 });
  cloth.step(240);
  const end = await motion(cloth);
  // What is left is the fabric's own: its bending resists the roll, and a rolled grid's diagonals are chords, shorter than
  // the flat ones its shear edges rest at. A twentieth of the way is 3.6 mm on this 1 m sheet.
  assert.ok(far(end.state) < 0.05 * before, `the sheet took the shape: ${far(end.state)} m from it, of ${before} m`);
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(end.c[k] - start.c[k]) < 1e-4, `the centre of mass stayed: moved ${end.c[k] - start.c[k]} m`);
    assert.ok(Math.abs(end.p[k]) < 1e-4, `no momentum: ${end.p[k]} m/s`);
    assert.ok(Math.abs(end.l[k]) < 1e-4, `no angular momentum: ${end.l[k]} m^2/s`);
  }
  // Under gravity the centre of mass falls exactly as the same sheet with no target.
  const fall = async (target) => {
    const c = sheet({ gravity: [0, -9.81, 0], airDensity: 0, substeps: 8 });
    if (target) c.setTargetShape(shape, { frequency: 3 });
    c.step(60);
    return (await motion(c)).c[1];
  };
  const [directed, free] = [await fall(true), await fall(false)];
  assert.ok(free < 1.5 - 4.8, `it fell: ${free}`);
  // The same float32 noise over a second of fall, against a 4.9 m drop.
  assert.ok(Math.abs(directed - free) < 5e-4, `the fall is the physics' own: ${directed} against ${free}`);
});

test('a target cue lands on its step, null lets go, and a run with a target repeats and restores to the bit', async () => {
  const shape = rolled();
  const run = async (restoreAt) => {
    const cloth = sheet({ gravity: [0, -9.81, 0] });
    cloth.cue({ at: 0.25, target: { shape, frequency: 2 } });
    cloth.cue({ at: 0.75, target: { shape: null } });
    cloth.step(15);
    const flat = cloth.positions().every((v, i) => i % 3 !== 2 || v === 0);
    if (restoreAt) {
      cloth.step(restoreAt);
      const saved = await cloth.snapshot();
      cloth.step(7);
      cloth.restore(saved);
      cloth.step(45 - restoreAt);
    } else cloth.step(45);
    const bent = Math.max(
      ...Array.from(cloth.positions())
        .filter((_, i) => i % 3 === 2)
        .map(Math.abs),
    );
    return { flat, bent, hash: await cloth.hash() };
  };
  const a = await run(0),
    b = await run(0),
    c = await run(10);
  assert.ok(a.flat, 'nothing bends before the cue');
  assert.ok(a.bent > 0.05, `the target bent it: ${a.bent} m`);
  assert.equal(a.hash, b.hash, 'the same run twice');
  assert.equal(a.hash, c.hash, 'and after a snapshot and restore part way');
  // Let go: the pull stops, so two cloths from one state, one let go by hand, agree.
  const held = sheet(),
    free = sheet();
  for (const cl of [held, free]) cl.setTargetShape(shape).step(20);
  held.setTargetShape(null);
  free.cue({ at: 20 / 60, target: { shape: null } });
  held.step(10);
  free.step(10);
  assert.equal(await held.hash(), await free.hash(), 'null lets go, by hand or by cue');
});

test('bad target shapes are coded MargoErrors naming the fix', () => {
  const cloth = sheet();
  const bad = (fn, text) =>
    assert.throws(fn, (e) => e.name === 'MargoError' && e.code === 'unsupported' && e.message.includes(text));
  bad(() => cloth.setTargetShape(new Float32Array(9)), '363 numbers');
  bad(() => cloth.setTargetShape(new Float32Array(363).fill(NaN)), 'finite');
  bad(() => cloth.setTargetShape(rolled(), { frequency: 0 }), 'above 0');
  bad(() => cloth.setTargetShape(rolled(), { frequency: 400 }), 'raise substeps');
  bad(() => cloth.cue({ at: 0, target: { shape: [1, 2, 3] } }), '363 numbers');
  cloth.setTargetShape(rolled(), { frequency: 30 });
  cloth.options.substeps = 1;
  bad(() => cloth.step(), 'raise substeps');
});
