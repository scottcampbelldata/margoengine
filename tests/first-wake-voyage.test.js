// First Wake's survey ship as physics (./examples/first-wake/sea09.js): ShipSolver's ship with her sourced engines and
// thrusters leaves the berth, clears the quay and sails the film's line, and the film is re-timed to her.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { atan2 } from '@margoengine/math/pinned';
import { makeTrack, shipVoyage } from '../examples/first-wake/sea09.js';
import {
  authoredDuration,
  duration,
  retime,
  scriptTimeFor,
  vesselTimeFor,
  waterlinePath,
} from '../examples/first-wake/timeline.js';
import { voyageTiming } from '../examples/first-wake/voyage-timing.js';
import { clearance } from './support/first-wake-hull.js';

// The level-sea voyage the page sails without a baked track (a few seconds' work).
const end = Math.ceil(vesselTimeFor(authoredDuration - 4.25)) + 2,
  voyage = await shipVoyage({ end, seakeeping: false });

test('First Wake: a track reads one heading in Node and in a browser', () => {
  // The foam proof compares the page's heading with Node's exactly; Math.atan2 differed by a last bit between the two
  // (KB-FILMS-WAKEHEADING1).
  const count = 2000,
    pose = new Float64Array(8 * count);
  for (let i = 0; i < count; i++) pose.set([0, 0, 0, 0, Math.sin(i / 1300), 0, Math.cos(i / 1300), 0], 8 * i);
  const track = makeTrack(pose, 1, count);
  for (let i = 0; i < count; i++) {
    const qy = pose[8 * i + 4],
      qw = pose[8 * i + 6];
    assert.equal(track.shipHeading(i), atan2(2 * (qw * qy), 1 - 2 * (qy * qy)), `sample ${i}`);
  }
});

test('First Wake: the physics ship pushes off the quay with her bow and stern thrusters and keeps the hull clear of it', () => {
  // Before the bank regression held its hull range, her propeller's bank moment turned the bow onto the quay and she
  // ran along its face (KVLCC2's L/B 5.5, out of Vantorre et al.'s 6.0 to 7.3).
  let worst = Number.POSITIVE_INFINITY,
    when = 0;
  for (let tick = 0; tick <= end * 60; tick++) {
    const t = tick / 60,
      { position } = voyage.shipPose(t),
      value = clearance(position, voyage.shipHeading(t));
    if (value < worst) [worst, when] = [value, t];
  }
  assert.ok(worst > 0.1, `the hull is ${worst.toFixed(2)} m from the quay at vessel time ${when.toFixed(2)} s`);
  // Off the berth: 10 m out from her lines by vessel 60 s.
  assert.ok(voyage.waterlinePath(60)[1] - voyage.waterlinePath(0)[1] > 8, `${voyage.waterlinePath(60)}`);
});

test("First Wake: the physics ship reaches the scripted departure's end, and the film is re-timed to her", async () => {
  const [x, z] = voyage.waterlinePath(vesselTimeFor(authoredDuration - 4.25)),
    [sx, sz] = waterlinePath(authoredDuration - 4.25);
  assert.ok(Math.hypot(x - sx, z - sz) < 10, `${x}, ${z} against ${sx}, ${sz}`);
  // The timing runs forward, holds the lines' 1.65 s, and inverts.
  const { times, rate } = voyageTiming;
  assert.ok(times.every((t, i) => i === 0 || t > times[i - 1]));
  assert.equal(times[Math.round(1.5 * rate)], 1.5);
  for (const t of [3, 20.5, 61.25]) assert.ok(Math.abs(scriptTimeFor(vesselTimeFor(t)) - t) < 1e-9);
  // The film: its cuts follow from the authored ones, its length from the authored 97 s, slower under her engines.
  assert.equal(duration, retime(authoredDuration));
  assert.ok(duration > authoredDuration);
  const shot = JSON.parse(await readFile(new URL('../examples/first-wake/shot.json', import.meta.url), 'utf8'));
  assert.ok(
    shot.shot.seconds >= duration && shot.shot.seconds - duration < 0.25,
    `${shot.shot.seconds} for ${duration}`,
  );
});
