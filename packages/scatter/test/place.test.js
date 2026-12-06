// scatterPlacements (KB-SCATTER-CPUPLACE1): a Scatter's placement on the CPU, deterministic and rule for rule. Its match
// with the GPU's distribute pass is place.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scatterPlacements } from '../dist/place.js';

const base = { count: 20000, area: [200, 200], center: [0, 0, 0], seed: 7, scale: [0.8, 1.2], reach: 2 };
const xz = (t) => {
  const out = [];
  for (let k = 0; k < t.length; k += 16) out.push([t[k + 12], t[k + 14]]);
  return out;
};

test('the same options and seed give the same instances; another seed others', () => {
  const a = scatterPlacements(base),
    b = scatterPlacements(base),
    c = scatterPlacements({ ...base, seed: 8 });
  assert.deepEqual([...a.transforms], [...b.transforms]);
  assert.notDeepEqual([...a.transforms.slice(0, 32)], [...c.transforms.slice(0, 32)]);
  // One stratified cell an index: every instance inside the area, density 1 keeps them all.
  assert.equal(a.transforms.length / 16, base.count);
  for (const [x, z] of xz(a.transforms)) assert.ok(Math.abs(x) <= 100 && Math.abs(z) <= 100);
  const half = scatterPlacements({ ...base, density: 0.5 }).transforms.length / 16;
  assert.ok(Math.abs(half / base.count - 0.5) < 0.02, `density 0.5 keeps ${half}`);
});

test('ground, height and slope rules, sink, and the instance matrix', () => {
  const slope = (x) => 0.5 * x,
    on = scatterPlacements({ ...base, maxSlope: 30, alignToGround: 1 }, { height: slope }),
    off = scatterPlacements({ ...base, maxSlope: 20 }, { height: slope });
  assert.equal(off.transforms.length, 0, 'a 26.6 degree slope is over a 20 degree limit');
  assert.equal(on.transforms.length / 16, base.count);
  const t = on.transforms,
    up = [t[4], t[5], t[6]],
    l = Math.hypot(...up);
  assert.ok(Math.abs(t[13] - slope(t[12])) < 1e-3, 'the root stands on the ground');
  assert.ok(Math.abs(up[0] / l + 0.5 / Math.hypot(0.5, 1)) < 2e-3, `aligned to the ground: up ${up.map((v) => v / l)}`);
  const sunk = scatterPlacements({ ...base, sink: 0.3 });
  assert.ok(sunk.transforms[13] < -0.2, 'sink lowers the root');
  assert.equal(scatterPlacements({ ...base, minHeight: 1 }).transforms.length, 0);
});

test('density map, exclusions, paths, clearings and clumps', () => {
  const W = 16,
    data = new Uint8Array(W * W).map((_, k) => (k % W < 8 ? 0 : 255)),
    map = scatterPlacements({ ...base, bounds: [-100, -100, 100, 100] }, { densityMap: { data, width: W, height: W } });
  for (const [x] of xz(map.transforms)) assert.ok(x >= 0 - 1e-3, `no instance on the empty half (${x})`);
  const kept = scatterPlacements({
    ...base,
    exclusions: [[-20, -20, 20, 20]],
    paths: [
      {
        points: [
          [-100, 60],
          [100, 60],
        ],
        width: 10,
      },
    ],
    clearings: [{ center: [-60, -60], radius: 15, falloff: 0 }],
  });
  for (const [x, z] of xz(kept.transforms)) {
    const box = Math.hypot(x - Math.min(Math.max(x, -20), 20), z - Math.min(Math.max(z, -20), 20));
    assert.ok(box > 2 * 0.8 - 1e-4, `outside the exclusion by its radius (${x}, ${z})`);
    assert.ok(Math.abs(z - 60) > 5 + 2 * 0.8 - 1e-4, `off the path (${x}, ${z})`);
    assert.ok(Math.hypot(x + 60, z + 60) > 15, `outside the clearing (${x}, ${z})`);
  }
  const clumped = scatterPlacements({ ...base, clumps: { size: 20, cover: 0.4 } }).transforms.length / 16 / base.count;
  assert.ok(clumped > 0.2 && clumped < 0.6, `clumps cover 0.4 keeps ${clumped}`);
  assert.throws(() => scatterPlacements({ ...base, follow: true }), RangeError);
  assert.throws(() => scatterPlacements({ ...base, reach: undefined, exclusions: [[0, 0, 1, 1]] }), RangeError);
});
