// Directing a GPU cloth for film (SOFT-01 point 7), on its CPU twin (the same passes the GPU runs; gpu-cloth-check.mjs
// compares the two): `cloth.cue({at, gust | pull})` places a gust in its air and a hand's pull at a time on its clock, and
// `seed` picks another take of the same gusty wind. Cues land on their step, move nothing before it, and replay after a
// restore.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GPUCloth, clothStateHash } from '../dist/gpu-cloth.js';
import { SoftBodyDesc } from '../dist/soft.js';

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
