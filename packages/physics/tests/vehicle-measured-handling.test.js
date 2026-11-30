// DYN-04 point 2 (docs/physics-parity-bar.md P5): a real car's measured steady cornering, held out from what set it up.
// The car is the Hyundai IONIQ 5 of Schulz and Snobar's KIT dataset (2026, https://doi.org/10.35097/44a91t97pmnha1k9,
// CC BY-SA 4.0; the derived fixture tests/data/kit-ioniq5-steady-cornering.json keeps that licence). Its mass, yaw inertia,
// centre of gravity, wheelbase, track, tyre radius and road friction are the source's measured values. Only the two axles'
// cornering stiffness and the Magic Formula curvature E were set up, on run 3 alone (a left-hand 0.21 rad constant-steer
// speed sweep, 9 bins); every other run is held out: runs 1 and 5 repeat the sweep (left and right), run 7 sweeps 0.115 rad
// to 15.6 m/s, runs 4, 6 and 8 hold 0.3 rad, run 9 a single point. The reference is the linear single-track model (Riekert
// and Schunck 1940), the model the dataset is published for, with its two cornering stiffnesses fitted by least squares on
// the same run 3. The bounds come from the measurements' own scatter: the residual standard deviation of the three repeated
// 0.21 rad sweeps about a smooth curve in speed (fixture `scatter`).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Physics, Vehicle, pacejkaTyre } from '../dist/index.js';

await Physics.load();

const data = JSON.parse(readFileSync(new URL('./data/kit-ioniq5-steady-cornering.json', import.meta.url), 'utf8'));
const { mass, yawInertia, cogToFront: lf, cogToRear: lr, cogHeight, track, dynamicRadius, friction } = data.parameters;
const wheelbase = lf + lr;
const g = 9.81;

// Set up on run 3 only (Nelder-Mead on the 9 bins of run 3, weighting each bin by its samples: yaw-rate gain relative to
// 1 %, sideslip to 0.002 rad). Cornering stiffness of an axle, N/rad, and the lateral curvature E, held to E <= 1
// (Pacejka 2012, section 4.3.2: a larger E bends the curve back).
const SETUP = { front: 144330, rear: 244900, curvature: 1 };
// The linear single-track model's least-squares cornering stiffnesses on the same run 3, N/rad an axle.
const SINGLE_TRACK = { front: 95645, rear: 154183 };

/**
 * The car on a flat road: the measured CoG height, axle distances and track; the springs of each wheel sag 0.1 m (no spring
 * rates are given, so all four are equal); wheels carry their sideways push at the contact (rollInfluence 1) so the load moves
 * across the axles as it does in life; the rear wheels drive (the car is rear-wheel drive).
 */
function car() {
  const physics = new Physics(null);
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [2000, 0.5, 2000] },
  });
  const chassis = physics.addBody(null, {
    position: [0, cogHeight, 0],
    colliders: {
      shape: 'box',
      halfExtents: [0.9, 0.3, 2.3],
      // Roll and pitch inertia are not given; they change no steady state.
      massProperties: { mass, centerOfMass: [0, 0, 0], principalInertia: [3000, yawInertia, 700] },
    },
  });
  chassis.canSleep = false;
  const k = 24.5,
    rest = 0.3,
    sag = g / (4 * k);
  const tyre = (load, axle) =>
    pacejkaTyre({
      nominalLoad: load,
      lateral: { B: axle / 2 / (1.3 * friction * load), C: 1.3, D: friction, E: SETUP.curvature },
      longitudinal: { D: friction },
    });
  const front = (mass * g * lr) / (2 * wheelbase),
    rear = (mass * g * lf) / (2 * wheelbase);
  const wheels = [];
  for (const [z, steer, load, axle] of [
    [lf, true, front, SETUP.front],
    [-lr, false, rear, SETUP.rear],
  ])
    for (const x of [-track / 2, track / 2])
      wheels.push({
        position: [x, dynamicRadius - cogHeight + (rest - sag), z],
        radius: dynamicRadius,
        suspensionRestLength: rest,
        suspensionStiffness: k,
        suspensionCompression: 0.8 * Math.sqrt(k),
        suspensionRelaxation: 0.9 * Math.sqrt(k),
        maxSuspensionForce: 60000,
        rollInfluence: 1,
        steer,
        drive: !steer,
        inertia: 1.2,
        tyre: tyre(load, axle),
      });
  return { physics, chassis, vehicle: new Vehicle(physics, chassis, { wheels }) };
}

/** Steady cornering at a speed and steer angle: the steer ramps in over half a second, a speed hold drives the rear wheels, and the last second is averaged. */
function corner(speed, steer) {
  const { physics, chassis, vehicle } = car();
  for (let i = 0; i < 60; i++) physics.step();
  chassis.setLinearVelocity([0, 0, speed]);
  let yaw = 0,
    slip = 0,
    n = 0;
  for (let i = 0; i < 420; i++) {
    vehicle.steering = Math.min(1, i / 30) * steer;
    vehicle.engineForce = Math.max(-3000, Math.min(6000, 4000 * (speed - vehicle.speed) + 0.006 * mass * g));
    physics.step();
    if (i >= 360) {
      const [x, y, z, w] = chassis.rotation,
        v = chassis.linearVelocity,
        forward = v[0] * 2 * (x * z + w * y) + v[1] * 2 * (y * z - w * x) + v[2] * (1 - 2 * (x * x + y * y)),
        left = v[0] * (1 - 2 * (y * y + z * z)) + v[1] * 2 * (x * y + w * z) + v[2] * 2 * (x * z - w * y);
      yaw += chassis.angularVelocity[1];
      slip += Math.atan2(left, forward);
      n++;
    }
  }
  physics.dispose();
  return { yawRate: yaw / n, sideslip: slip / n };
}

/** The linear single-track model's steady yaw rate and CoG sideslip (Mitschke and Wallentowitz 2014, chapter 23). */
function singleTrack(speed, steer) {
  const { front, rear } = SINGLE_TRACK,
    gradient = (mass * (lr / front - lf / rear)) / wheelbase,
    yawRate = (speed * steer) / (wheelbase + gradient * speed * speed),
    radius = speed / yawRate;
  return { yawRate, sideslip: lr / radius - (mass * lf * speed * speed) / (wheelbase * rear * radius) };
}

const rms = (values) => Math.sqrt(values.reduce((sum, x) => sum + x * x, 0) / values.length);

test('held out, the car corners as the measured IONIQ 5 does, closer than the single-track model and within its scatter', () => {
  const held = data.bins.filter((bin) => bin.run !== data.setupRun);
  assert.ok(held.length >= 40, 'every run but the setup run is held out');
  const ours = { gain: [], slip: [] },
    reference = { gain: [], slip: [] };
  for (const bin of held) {
    const a = corner(bin.speed, bin.steer),
      b = singleTrack(bin.speed, bin.steer);
    ours.gain.push(a.yawRate / bin.yawRate - 1);
    ours.slip.push(a.sideslip - bin.sideslip);
    reference.gain.push(b.yawRate / bin.yawRate - 1);
    reference.slip.push(b.sideslip - bin.sideslip);
  }
  const { yawGainRelative, sideslip } = data.scatter;
  // At least as close as the published model, on data neither was fitted to.
  assert.ok(
    rms(ours.gain) <= rms(reference.gain),
    `yaw gain ${rms(ours.gain)} against the single-track ${rms(reference.gain)}`,
  );
  assert.ok(rms(ours.slip) <= rms(reference.slip), `sideslip ${rms(ours.slip)} rad against ${rms(reference.slip)}`);
  // Within three standard deviations of the measurements' own run-to-run scatter.
  assert.ok(rms(ours.gain) <= 3 * yawGainRelative, `yaw gain rms ${rms(ours.gain)}, bound ${3 * yawGainRelative}`);
  assert.ok(rms(ours.slip) <= 3 * sideslip, `sideslip rms ${rms(ours.slip)} rad, bound ${3 * sideslip}`);
});
