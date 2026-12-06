// A fleet from orders and times alone (docs/vehicle-library.md, "Ships and fleets"): three KVLCC2 models (7 m, the
// MMG benchmark ship, Yasukawa and Yoshimura 2015) start out of formation, form a column, keep station through a speed
// change, turn together, turn in succession and zigzag. Nothing in the test places a ship after the start; each answers
// only through her own ShipSolver autopilot and telegraph.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { Fleet, KVLCC2_L7 } from '../dist/ship.js';
import { ShipSolver } from '../dist/ship.js';
import { PhysicsWorld, RigidSolver } from '../dist/world.js';

await Physics.load();
const M = KVLCC2_L7,
  L = M.length,
  rate = 30;

/** Three ships at `starts` ([x, z]), heading +X at 1 m/s, under `orders`. */
function fleetOf(starts, orders, options = {}) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, 0, 0] }),
    bodies = starts.map(([x, z]) =>
      physics.addBody(null, {
        position: [x, 0, z],
        linearVelocity: [1, 0, 0],
        colliders: { shape: 'box', halfExtents: [L / 2, M.draught, M.beam / 2], mass: 1025 * M.volume },
      }),
    ),
    ships = new ShipSolver(),
    world = new PhysicsWorld({ rate: { num: rate, den: 1 } })
      .add(new RigidSolver(), { physics })
      .add(ships, { ships: bodies.map((b) => ({ row: b.row, model: M })) })
      .couple(['ship', 'rigid'], 'staggered'),
    fleet = new Fleet(ships, {
      members: bodies.map((_, index) => ({ index, length: L, maxSpeed: options.maxSpeed ?? 1.6 })),
      course: 0,
      speed: 1,
      orders,
      ...options,
    });
  let frame = 0;
  const run = (seconds, each) => {
    for (const end = frame + seconds * rate; frame < end; ) {
      fleet.update(frame / rate);
      world.advance(++frame);
      each?.(frame / rate);
    }
  };
  const at = (i) => [ships.status(i).midship[0], ships.status(i).midship[2]];
  return { fleet, ships, run, at };
}

const spacing = 3 * L;

test('a column forms from a formation order alone and keeps station through a speed change', () => {
  // Abreast and astern, nowhere near a column.
  const f = fleetOf(
    [
      [0, 0],
      [-10, 15],
      [-5, -12],
    ],
    [
      { at: 0, formation: 'column', spacing },
      { at: 260, speed: 1.3 },
    ],
  );
  f.run(250);
  for (const s of f.fleet.stations().slice(1)) {
    assert.ok(Math.abs(s.along) < 0.3 * L, `ship ${s.index} along ${s.along}`);
    assert.ok(Math.abs(s.cross) < 0.15 * L, `ship ${s.index} cross ${s.cross}`);
  }
  // In the guide's wake, a spacing apart: each ship astern of the one ahead on the guide's line.
  const [g, a, b] = [0, 1, 2].map(f.at);
  assert.ok(Math.abs(g[0] - a[0] - spacing) < 0.5 * L && Math.abs(a[0] - b[0] - spacing) < 0.5 * L, `${g} ${a} ${b}`);
  assert.ok(Math.abs(a[1] - g[1]) < 0.3 * L && Math.abs(b[1] - g[1]) < 0.3 * L, `${g} ${a} ${b}`);
  // The fleet speed rises; the column keeps station at it.
  f.run(150);
  for (const s of f.fleet.stations().slice(1)) assert.ok(Math.abs(s.along) < 0.3 * L, `after the speed change ${s.along}`);
  assert.ok(Math.abs(f.ships.status(0).speed - 1.3) < 0.05, `${f.ships.status(0).speed}`);
});

/** When and where each ship's heading first passes half of a turn to `course` after `from` s. */
function turnTimes(f, from, course, seconds, where = []) {
  const half = course / 2,
    times = [undefined, undefined, undefined];
  f.run(seconds, (t) => {
    if (t < from) return;
    for (let i = 0; i < 3; i++)
      if (times[i] === undefined && f.ships.status(i).heading >= half) {
        times[i] = t;
        where[i] = f.at(i);
      }
  });
  return times;
}

test('turn together: every ship turns at once and keeps her bearing and distance from the guide', () => {
  const turn = Math.PI / 2,
    f = fleetOf(
      [
        [0, 0],
        [-spacing, 0],
        [-2 * spacing, 0],
      ],
      [
        { at: 0, formation: 'column', spacing },
        { at: 200, turn: 'together', by: turn },
      ],
    );
  f.run(199);
  const before = [1, 2].map((i) => f.at(i).map((v, k) => v - f.at(0)[k]));
  const times = turnTimes(f, 199, turn, 260);
  assert.ok(times.every((t) => t !== undefined && t > 200) && Math.max(...times) - Math.min(...times) < 6, `${times}`);
  // Now a line of bearing: each keeps the offset from the guide she had (the guide's old wake, now on her beam).
  const after = [1, 2].map((i) => f.at(i).map((v, k) => v - f.at(0)[k]));
  for (let k = 0; k < 2; k++)
    assert.ok(Math.hypot(after[k][0] - before[k][0], after[k][1] - before[k][1]) < 0.5 * L, `${before[k]} ${after[k]}`);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(f.ships.status(i).heading - turn) < 0.05, `${f.ships.status(i).heading}`);
});

test('turn in succession: each ship turns where the guide did, one spacing later', () => {
  const turn = Math.PI / 2,
    f = fleetOf(
      [
        [0, 0],
        [-spacing, 0],
        [-2 * spacing, 0],
      ],
      [
        { at: 0, formation: 'column', spacing },
        { at: 200, turn: 'succession', course: turn },
      ],
    );
  f.run(199);
  const where = [],
    times = turnTimes(f, 199, turn, 260, where);
  // Each turns after the one ahead, at about one spacing's run (1 m/s), and where the guide turned: her half-turn point
  // within half a length of the guide's.
  for (let i = 1; i < 3; i++) {
    const gap = times[i] - times[i - 1];
    assert.ok(gap > 0.7 * spacing && gap < 1.5 * spacing, `ship ${i} turned ${gap} s after the one ahead`);
    const miss = Math.hypot(where[i][0] - where[0][0], where[i][1] - where[0][1]);
    assert.ok(miss < 0.5 * L, `ship ${i} turned ${miss} m from the guide's turning point`);
  }
  // Still a column, now on the new course.
  for (const s of f.fleet.stations().slice(1)) assert.ok(Math.abs(s.along) < 0.3 * L && Math.abs(s.cross) < 0.2 * L, `${s.along} ${s.cross}`);
});

test('a zigzag turns the fleet together each leg; ending it returns to the base course', () => {
  const amplitude = (20 * Math.PI) / 180,
    f = fleetOf(
      [
        [0, 0],
        [0, spacing],
        [0, -spacing],
      ],
      [
        { at: 0, formation: 'line', spacing },
        { at: 120, zigzag: { amplitude, leg: 90 } },
        { at: 390, zigzag: null },
      ],
    );
  const headings = [];
  f.run(500, (t) => {
    if (Math.abs(t - 200) < 1e-9 || Math.abs(t - 290) < 1e-9) headings.push(f.ships.status(0).heading);
  });
  assert.ok(headings[0] > 0.6 * amplitude && headings[1] < -0.6 * amplitude, `${headings}`);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(f.ships.status(i).heading) < 0.05, `${f.ships.status(i).heading}`);
  assert.equal(f.fleet.heading, 0);
});

test('the fleet never orders more than a ship can make, nor astern, and refuses bad orders', () => {
  const f = fleetOf(
    [
      [0, 0],
      [-60, 0],
      [40, 0],
    ],
    [{ at: 0, formation: 'column', spacing }],
    { maxSpeed: 1.2 },
  );
  f.run(5);
  const [, astern, ahead] = f.fleet.stations();
  // Far astern the law asks 1.47 m/s (1 + 0.5 x 39 / 41.4); she is held to her 1.2 m/s.
  assert.equal(astern.speed, 1.2, 'far astern: her top speed, never more');
  assert.ok(ahead.speed >= 0 && ahead.speed < 1, `far ahead: slows, never astern (${ahead.speed})`);
  const make = (orders) => () => fleetOf([[0, 0], [-spacing, 0], [-2 * spacing, 0]], orders);
  assert.throws(make([{ at: 0, formation: 'wedge' }]), /formation must be column, line or screen/);
  assert.throws(make([{ at: 0, turn: 'together', course: 1, by: 1 }]), /a course or a change/);
  assert.throws(make([{ at: -1, speed: 1 }]), /time `at`/);
  assert.throws(make([{ at: 0, zigzag: { amplitude: 2, leg: 60 } }]), /amplitude in \(0, pi\/2\)/);
});

test('the guide steers the ordered course and is never pulled past it (KB-FLEET-GUIDE-OVERSHOOT1)', () => {
  // A guide steered back onto a line drawn from her wheel-over point along the new course, which her advance and
  // transfer had carried her off, was ordered 0.93 rad past a 90 degree turn and swung 1.0 rad past it.
  const turn = Math.PI / 2,
    f = fleetOf(
      [
        [0, 0],
        [-spacing, 0],
        [-2 * spacing, 0],
      ],
      [
        { at: 0, formation: 'column', spacing },
        { at: 200, turn: 'together', by: turn },
      ],
    );
  let swung = -Infinity,
    ordered = -Infinity;
  f.run(460, (t) => {
    if (t <= 200) return;
    swung = Math.max(swung, f.ships.status(0).heading);
    ordered = Math.max(ordered, f.ships.control(0).heading);
  });
  assert.ok(ordered <= turn + 1e-12, `ordered ${ordered - turn} rad past the course`);
  // What is left is her own autopilot's step response (0.146 rad on this model).
  assert.ok(swung - turn < 0.2, `swung ${swung - turn} rad past the course`);
  assert.ok(Math.abs(f.ships.status(0).heading - turn) < 0.01, `${f.ships.status(0).heading}`);
});
