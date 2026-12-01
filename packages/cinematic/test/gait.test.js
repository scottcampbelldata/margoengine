import test from 'node:test';
import assert from 'node:assert/strict';
import { GaitCamera, headExcursion, stepFrequency } from '../dist/gait.js';
import { walking } from '../dist/noise.js';

const near = (a, b, limit, what = '') =>
  assert.ok(Math.abs(a - b) <= limit, `${what} ${a} is not ${b} within ${limit}`);
const straight = (length) => [
  [0, 0],
  [length, 0],
];

test('step frequency follows the measured fit at given speeds (Hirasaki et al. 1999)', () => {
  near(stepFrequency(0.6), 1.4, 1e-12, '0.6 m/s');
  near(stepFrequency(2.2), 2.5, 1e-12, '2.2 m/s');
  // "Near 2.0 Hz from 0.8 to 1.8 m/s".
  for (const v of [1.2, 1.3, 1.4]) near(stepFrequency(v), 2, 0.1, `${v} m/s`);
  assert.equal(stepFrequency(0), 0);
});

test('the head excursion is the measured centre of mass excursion (Orendurff et al. 2004)', () => {
  near(headExcursion(0.7).vertical, 0.0274, 1e-12);
  near(headExcursion(1.6).vertical, 0.0483, 1e-12);
  near(headExcursion(0.7).lateral, 0.0699, 1e-12);
  near(headExcursion(1.6).lateral, 0.0385, 1e-12);
  assert.equal(headExcursion(0).vertical, 0);
  assert.ok(headExcursion(2).vertical > headExcursion(1.6).vertical, 'vertical keeps rising with speed');
  near(headExcursion(2).lateral, 0.0385, 1e-12, 'lateral holds past 1.6 m/s');
});

test('a steady walk steps at the fitted frequency, two bobs a stride of the measured height', () => {
  const walk = new GaitCamera({
    path: straight(60),
    speed: 1.3,
    variability: 0,
  });
  const steps = walk.footsteps(30).filter((s) => s.time > 5 && s.time < 25);
  const period = (steps.at(-1).time - steps[0].time) / (steps.length - 1);
  near(1 / period, stepFrequency(1.3), 1e-3, 'steps a second');
  assert.deepEqual(
    steps.slice(0, 4).map((s) => s.foot),
    steps[0].foot === 'left' ? ['left', 'right', 'left', 'right'] : ['right', 'left', 'right', 'left'],
  );
  let low = Infinity,
    high = -Infinity,
    lows = 0,
    last = 0,
    falling = false;
  for (let t = 10; t < 15; t += 1 / 480) {
    const y = walk.at(t).position[1];
    low = Math.min(low, y);
    high = Math.max(high, y);
    if (falling && y > last) lows++;
    falling = y < last;
    last = y;
  }
  near(high - low, headExcursion(1.3).vertical, 1e-4, 'peak to peak');
  near(lows / 5, stepFrequency(1.3), 0.25, 'lows a second: one a step');
});

test('steady speed by the third step, stopped at the end of the path', () => {
  const walk = new GaitCamera({
    path: straight(20),
    speed: 1.4,
    variability: 0,
  });
  const third = walk.footsteps().find((s) => s.index === 2);
  near(walk.at(third.time + 0.01).speed, 1.4, 1e-9, 'speed after three steps');
  assert.ok(walk.at(0.2).speed < 1.4, 'starts from standing');
  const end = walk.at(walk.duration + 1);
  assert.equal(end.finished, true);
  assert.equal(end.speed, 0);
  near(end.distance, 20, 1e-12);
  near(end.position[0], 20, 1e-12);
});

test('a step down lowers the eye by the step height', () => {
  const walk = new GaitCamera({
    path: straight(8),
    ground: (x) => (x < 3 ? 0.3 : 0),
    stature: 1.75,
    seed: 4,
  });
  const eye = 0.936 * 1.75;
  near(walk.at(0).position[1], 0.3 + eye, 1e-12, 'on the train floor');
  near(walk.at(walk.duration + 0.5).position[1], eye, 1e-12, 'on the platform');
  // The drop happens over the step after the foot lands, not at once.
  const landing = walk.footsteps().find((s) => s.position[1] === 0);
  const mid = walk.at(landing.time + 0.1).position[1];
  assert.ok(mid > eye + 0.01 && mid < 0.3 + eye + 0.05, `part way down at ${mid}`);
});

test('the same seed gives the same walk at any frame rate; another seed varies the strides', () => {
  const a = new GaitCamera({ path: straight(30), seed: 9 });
  const b = new GaitCamera({ path: straight(30), seed: 9 });
  for (let t = 0; t < 7; t += 1 / 60) a.at(t);
  for (let t = 0; t < 7; t += 1 / 24) b.at(t);
  const pa = [...a.at(7).position],
    pb = [...b.at(7).position];
  assert.deepEqual(pa, pb);
  assert.deepEqual(a.footsteps(7), b.footsteps(7));
  const c = new GaitCamera({ path: straight(30), seed: 10 });
  assert.notDeepEqual(
    c.footsteps(7).map((s) => s.time),
    a.footsteps(7).map((s) => s.time),
  );
  // Replaying an earlier moment gives what it gave before.
  const early = [...a.at(2).position];
  a.at(6);
  assert.deepEqual([...a.at(2).position], early);
});

test('gaze holds a point ahead still while the eye bobs', () => {
  const walk = new GaitCamera({
    path: straight(40),
    speed: 1.3,
    variability: 0,
  });
  const eye = 0.936 * 1.75,
    ys = new Set();
  for (let t = 8; t < 10; t += 0.05) {
    const s = walk.at(t);
    near(s.target[1], eye, 1e-12, 'target height');
    near(s.target[2], 0, 1e-12, 'target to the side');
    near(s.target[0], s.distance + 4, 1e-9, 'target 4 m ahead');
    ys.add(Math.round(s.position[1] * 1e4));
  }
  assert.ok(ys.size > 10, 'the eye moves');
  const loose = new GaitCamera({
    path: straight(40),
    stabilisation: 0,
    variability: 0,
  }).at(9);
  near(loose.target[1] - eye, loose.bob[1], 1e-12, 'unstabilised gaze moves with the head');
});

test('the walking noise preset carries the cited values', () => {
  near(walking.position.y[0].frequency, stepFrequency(1.3), 0.01);
  near(walking.position.y[0].amplitude, headExcursion(1.3).vertical / 2, 2e-4);
  near(walking.position.x[0].amplitude, headExcursion(1.3).lateral / 2, 2e-4);
});

test('gait errors say what to pass', () => {
  const fixes = (pattern) => (error) => {
    assert.ok(error instanceof RangeError, `${error.name}: ${error.message}`);
    assert.match(error.message, pattern);
    assert.match(error.message, /;/);
    return true;
  };
  assert.throws(() => new GaitCamera({ path: [[0, 0]] }), fixes(/path/));
  assert.throws(
    () =>
      new GaitCamera({
        path: [
          [0, 0],
          [0, 0],
        ],
      }),
    fixes(/path/),
  );
  assert.throws(() => new GaitCamera({ path: straight(5), speed: 3 }), fixes(/speed/));
  assert.throws(() => new GaitCamera({ path: straight(5), stabilisation: 2 }), fixes(/stabilisation/));
  assert.throws(() => new GaitCamera({ path: straight(5) }).at(-1), fixes(/time/));
  assert.throws(() => new GaitCamera({ path: straight(5), ground: () => NaN }), fixes(/ground/));
});
