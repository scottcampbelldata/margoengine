// The ballistics kernel (BREAK-04 point 6): Rust and Wasm flight steps for a list of shots, bit for bit stepFlight's,
// on 1, 2 and 4 participants, with its work counted.
import assert from 'node:assert/strict';
import test from 'node:test';
import { G1, G7, flightModel, machTable, stepFlight } from '../../dist/ballistics.js';
import { loadBallisticsKernel } from '../../dist/ballistics-kernel.js';

const slopes = (lo, hi) => machTable('slope', [0, 1, 3], [lo, (lo + hi) / 2, hi]);
const rifle = flightModel(
  {
    mass: 0.0097,
    diameter: 0.00782,
    drag: G7,
    ballisticCoefficient: 0.243,
    spin: {
      twist: 0.254,
      axialInertia: 6.5e-8,
      lift: slopes(2.1, 2.9),
      overturning: slopes(2.6, 3.1),
      spinDamping: slopes(-0.011, -0.014),
      magnus: slopes(-0.3, 0.2),
      yawDrag: slopes(3, 6),
    },
  },
  { station: { pressure: 92000, temperature: 300, humidity: 0.6 }, earth: { latitude: 0.7 }, wind: [2, 0, -3] },
);
const banded = flightModel(
  {
    mass: 0.0113,
    diameter: 0.00782,
    drag: G1,
    ballisticCoefficient: [
      { coefficient: 0.462, above: 822.96 },
      { coefficient: 0.447, above: 609.6 },
      { coefficient: 0.424, above: 0 },
    ],
  },
  { altitude: 1500, seaLevelTemperature: 270 },
);
// A light ball far supersonic: its drag cuts a 1/240 s step into parts.
const ball = flightModel({ mass: 0.00012, diameter: 0.01 }, { gravity: [0, -9.81, 0] });
const shots = [
  [rifle, [0, 1.5, 0], [880, 3, 1]],
  [banded, [0, 2, 0], [900, 20, -5]],
  [ball, [0, 1, 0], [1500, 40, 0]],
  [rifle, [5, 1, 2], [700, 60, 30]],
  [banded, [-3, 0.5, 1], [400, 2, 0]],
  [ball, [1, 1, 1], [300, 300, 0]],
  [rifle, [0, 100, 0], [500, -10, 0]],
  [banded, [2, 3, 4], [850, 5, 5]],
  [ball, [0, 0, 0], [1200, 10, 10]],
];

function fired(at = 0.25) {
  const states = new Float64Array(8 * shots.length);
  for (const [i, [f, position, velocity]] of shots.entries()) {
    states.set(position, 8 * i);
    states.set(velocity, 8 * i + 3);
    states[8 * i + 6] = at * i;
    if (f.spin) states[8 * i + 7] = f.spin.perMetre * Math.hypot(...velocity);
  }
  return states;
}

const bits = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('hex');

test('ballistics kernel: every shot keeps stepFlight bits and steps on 1, 2 and 4 participants', async () => {
  const dt = 1 / 240,
    rounds = 240;
  const models = shots.map(([f]) => f);
  const reference = fired(),
    steps = [];
  let total = 0;
  for (let n = 0; n < rounds; n++) {
    const row = [];
    for (let i = 0; i < shots.length; i++) {
      const parts = stepFlight(models[i], reference.subarray(8 * i, 8 * i + 8), dt);
      row.push(parts);
      total += parts;
    }
    steps.push(row);
  }
  assert.ok(
    steps.some((row) => row[2] > 1),
    'the light ball is cut into parts, so unequal pairs fly one lane alone',
  );
  for (const threads of [1, 2, 4]) {
    using kernel = await loadBallisticsKernel({ threads });
    const states = fired();
    let counted = 0,
      paired = 0;
    for (let n = 0; n < rounds; n++) {
      assert.deepEqual([...kernel.step(models, states, dt)], steps[n], `round ${n} steps, ${threads} participants`);
      const work = kernel.workCounts();
      assert.equal(work.threads, threads);
      assert.equal(work.shots, shots.length);
      assert.equal(work.rates, 4 * work.steps);
      assert.equal(work.workers.length, threads);
      for (const [part, w] of work.workers.entries())
        assert.equal(
          w.shots,
          Math.floor(((part + 1) * shots.length) / threads) - Math.floor((part * shots.length) / threads),
        );
      counted += work.steps;
      paired += work.pairedSteps;
    }
    assert.equal(bits(states), bits(reference), `state bits, ${threads} participants`);
    assert.equal(counted, total, 'the kernel takes the Runge-Kutta steps stepFlight takes');
    assert.ok(paired > 0 && 2 * paired < counted, 'most steps run two shots to a pair, the cut ball alone');
  }
});

test('ballistics kernel: a wind function, a broken state and a closed kernel are refused', async () => {
  const kernel = await loadBallisticsKernel();
  const gusty = flightModel({ mass: 0.01, diameter: 0.008 }, { wind: (_x, _y, _z, _t, out) => out.fill(1) });
  assert.throws(() => kernel.step([gusty], new Float64Array(8), 0.01), { code: 'unsupported' });
  const broken = fired();
  broken[3] = Number.NaN;
  assert.throws(() => kernel.step([rifle], broken.subarray(0, 8), 0.01), { code: 'state', message: /Shot 0/ });
  assert.throws(() => kernel.step([rifle], new Float64Array(7), 0.01), { code: 'unsupported' });
  kernel.close();
  assert.throws(() => kernel.step([rifle], fired().subarray(0, 8), 0.01), { code: 'state' });
});
