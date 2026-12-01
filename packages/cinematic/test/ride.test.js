import test from 'node:test';
import assert from 'node:assert/strict';
import { VehicleRide } from '../dist/ride.js';

const g = 9.80665;
const near = (a, b, limit, what = '') =>
  assert.ok(Math.abs(a - b) <= limit, `${what} ${a} is not ${b} within ${limit}`);
const along = (x) => ({
  position: [0, 0, -x],
  forward: [0, 0, -1],
  up: [0, 1, 0],
});
/** A right-hand curve of radius `r` at `v` m/s: the centre is on the vehicle's right. */
const curve = (r, v) => (t) => {
  const a = (v * t) / r;
  return {
    position: [r * Math.cos(a), 0, r * Math.sin(a)],
    forward: [-Math.sin(a), 0, Math.cos(a)],
    up: [0, 1, 0],
  };
};
/** 10 m/s, then from 2 s braking to 1.2 m/s^2 over 0.8 s (a smoothstep in deceleration) and on at 1.2 m/s^2. */
const braking = (t) => {
  const T = 0.8;
  if (t < 2) return along(10 * t);
  const u = (t - 2) / T;
  if (u <= 1) return along(10 * t - 1.2 * T * T * (u ** 4 / 4 - u ** 5 / 10));
  const x1 = 10 * (2 + T) - 1.2 * T * T * 0.15,
    v1 = 10 - 0.6 * T,
    s = t - 2 - T;
  return along(x1 + v1 * s - 0.6 * s * s);
};

test('the car body rolls out of a curve by the roll coefficient times the lateral acceleration over g', () => {
  const r = 50,
    v = 10,
    ride = new VehicleRide({ vehicle: curve(r, v), comfort: 0 });
  ride.at(20);
  // Out of the curve: the centre is on the right, so the body's up leans left (negative roll).
  near(ride.roll, (-0.225 * v * v) / (r * g), 1e-5, 'roll');
  // The rider feels the curve push them outward: felt gravity leans to the left, +x in the model space.
  assert.ok(ride.gravity[0] > 0, 'felt gravity pulls outward, to the left (+x)');
  near(Math.hypot(...ride.gravity), Math.hypot(g, (v * v) / r), 1e-3, 'felt gravity magnitude');
});

test('a standing rider leans into a steady acceleration by atan(a / g); a seated one does not', () => {
  const a = 1,
    start = (t) => along(0.5 * a * t * t);
  const standing = new VehicleRide({ vehicle: start, comfort: 0 }).at(15);
  near(standing.lean, Math.atan(a / g), 1e-6, 'lean');
  const seated = new VehicleRide({
    vehicle: start,
    comfort: 0,
    rider: 'seated',
  }).at(15);
  assert.equal(seated.lean, 0);
  // The eye sits ahead of the feet by the lean.
  const feet = [0, 0, 0],
    eye = standing.eye(feet),
    base = standing.toWorld(feet);
  const ahead = [0, 1, 2].reduce((sum, i) => sum + (eye[i] - base[i]) * standing.forward[i], 0);
  near(ahead, (0.936 - 0.039) * 1.75 * Math.sin(standing.lean), 1e-6, 'eye ahead of the feet');
});

test('braking throws a standing rider forward, then they settle leaning back; the body pitches nose down', () => {
  const ride = new VehicleRide({ vehicle: braking, comfort: 0 });
  near(ride.at(1.5).lean, 0, 1e-9, 'upright at steady speed');
  let forward = 0;
  for (let t = 2; t < 3.5; t += 0.01) forward = Math.max(forward, ride.at(t).lean);
  assert.ok(forward > 0.005, `lurches forward (${forward} rad)`);
  ride.at(8);
  near(ride.lean, Math.atan(-1.2 / g), 1e-4, 'settled lean');
  near(ride.pitch, (0.0106 * 1.2) / g, 1e-5, 'pitch');
  assert.ok(ride.forward[1] < 0, 'the nose dips');
});

test('track vibration follows the comfort index and speed; none when still or turned off', () => {
  const still = new VehicleRide({ vehicle: () => along(5), seed: 3 }).at(4);
  assert.deepEqual([...still.origin], [0, 0, -5]);
  const off = new VehicleRide({ vehicle: (t) => along(15 * t), comfort: 0 }).at(4);
  assert.deepEqual([...off.origin], [0, 0, -60]);
  const expected = 1.5 / (6 * Math.SQRT2) / (2 * Math.PI) ** 2;
  let sum = 0,
    n = 0;
  for (let seed = 0; seed < 4; seed++) {
    const ride = new VehicleRide({
      vehicle: (t) => along(15 * t),
      seed,
      rider: 'seated',
    });
    for (let t = 0; t < 60; t += 0.05) {
      ride.at(t);
      sum += ride.origin[0] ** 2 + (ride.origin[1] - 0) ** 2;
      n += 2;
    }
  }
  near(Math.sqrt(sum / n), expected, 0.3 * expected, 'rms displacement');
});

test('the same seed gives the same ride at any frame rate', () => {
  const make = () => new VehicleRide({ vehicle: braking, seed: 5 });
  const a = make(),
    b = make();
  for (let t = 0; t < 5; t += 1 / 60) a.at(t);
  for (let t = 0; t < 5; t += 1 / 25) b.at(t);
  a.at(5);
  b.at(5);
  assert.deepEqual([...a.origin, ...a.up, a.lean], [...b.origin, ...b.up, b.lean]);
  const replay = make().at(5);
  assert.deepEqual([...replay.origin, replay.lean], [...a.origin, a.lean]);
  a.at(1);
  a.at(5);
  assert.deepEqual([...a.origin, a.lean], [...b.origin, b.lean], 'reading an earlier moment replays');
});

test('ride errors say what to pass', () => {
  const fixes = (pattern) => (error) => {
    assert.ok(error instanceof RangeError, `${error.name}: ${error.message}`);
    assert.match(error.message, pattern);
    assert.match(error.message, /;/);
    return true;
  };
  assert.throws(() => new VehicleRide({}), fixes(/vehicle/));
  assert.throws(() => new VehicleRide({ vehicle: along, rollCoefficient: 2 }), fixes(/coefficients/));
  assert.throws(() => new VehicleRide({ vehicle: along }).at(-1), fixes(/time/));
  assert.throws(
    () =>
      new VehicleRide({
        vehicle: () => ({
          position: [0, 0, 0],
          forward: [0, 1, 0],
          up: [0, 1, 0],
        }),
      }).at(1),
    fixes(/pose/),
  );
});

test('points of the car land in the world on its glTF model axes, also when written in place', () => {
  const ride = new VehicleRide({ vehicle: () => along(5), comfort: 0 }).at(1);
  // Facing -z in the world: the car's +x (its left) is world -x, +z (its front) is world -z.
  assert.deepEqual([...ride.toWorld([1, 2, 3])], [-1, 2, -8]);
  const point = new Float64Array([1, 2, 3]);
  assert.equal(ride.toWorld(point, point), point);
  assert.deepEqual([...point], [-1, 2, -8]);
  near(ride.eye([0.5, 0.9, 1])[1], 0.9 + 0.936 * 1.75, 1e-12, 'eye height over the floor');
});
