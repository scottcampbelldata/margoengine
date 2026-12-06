// The walker's body (GaitOptions.walls and radius): a first-person camera walked through the walls of a railway
// carriage (Last Train, Scott: "they walk through the walls, there is no collision"). The body is a vertical capsule
// held off every wall segment by its radius; wallsFromTriangles cuts a mesh's walls at body height.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GaitCamera, wallsFromTriangles } from '../dist/gait.js';

const near = (a, b, limit, what = '') =>
  assert.ok(Math.abs(a - b) <= limit, `${what} ${a} is not ${b} within ${limit}`);
// The eye's x and z without the sideways sway of the gait.
const body = (sample) => [sample.position[0] - sample.bob[0], sample.position[2] - sample.bob[2]];

test('a walker sent into a wall stops with its body a radius from it', () => {
  const walk = new GaitCamera({
    path: [
      [0, 0],
      [0, 5],
    ],
    walls: [-1, 2, 1, 2],
    radius: 0.25,
    seed: 1,
  });
  const end = body(walk.at(walk.duration + 1));
  near(end[1], 1.75, 1e-6, 'held at z');
  near(end[0], 0, 1e-9, 'straight on');
  // Never past it on the way.
  for (let t = 0; t < walk.duration; t += 0.05) assert.ok(body(walk.at(t))[1] <= 1.75 + 1e-6, `at ${t} s`);
  // The same walk without walls goes through: the wall is what stops it.
  near(
    body(
      new GaitCamera({
        path: [
          [0, 0],
          [0, 5],
        ],
        seed: 1,
      }).at(60),
    )[1],
    5,
    1e-9,
    'without walls',
  );
});

test('a corridor path that wanders toward its walls keeps the body inside them, sliding along', () => {
  // A corridor 0.7 m wide (x from -0.35 to 0.35) and a path that swings 0.5 m to either side of it.
  const walls = [-0.35, -1, -0.35, 12, 0.35, -1, 0.35, 12];
  const path = [
    [0, 0],
    [0.5, 2],
    [-0.5, 4],
    [0.5, 6],
    [-0.5, 8],
    [0, 10],
  ];
  const walk = new GaitCamera({ path, walls, radius: 0.25, seed: 3 });
  let reached = 0;
  for (let t = 0; t <= walk.duration; t += 1 / 30) {
    const [x, z] = body(walk.at(t));
    assert.ok(Math.abs(x) <= 0.35 - 0.25 + 1e-6, `inside at ${t.toFixed(2)} s: x ${x}`);
    reached = Math.max(reached, z);
  }
  assert.ok(reached > 9.5, `it gets down the corridor: ${reached}`);
});

test('the eye stands its height above a raised floor, and a walk replays the same', () => {
  const floor = 1.05,
    walk = new GaitCamera({
      path: [
        [0, 0],
        [0, 3],
      ],
      ground: () => floor,
      stature: 1.72,
      walls: [-1, 2.5, 1, 2.5],
      seed: 9,
    });
  const end = walk.at(walk.duration + 2);
  near(end.position[1], floor + 0.936 * 1.72, 1e-9, 'eye over the carriage floor at rest');
  const first = Array.from(walk.at(1.7).position);
  walk.at(3);
  assert.deepEqual(Array.from(walk.at(1.7).position), first, 'reading an earlier moment replays it exactly');
  assert.deepEqual(
    Array.from(
      new GaitCamera({
        path: [
          [0, 0],
          [0, 3],
        ],
        ground: () => floor,
        stature: 1.72,
        walls: [-1, 2.5, 1, 2.5],
        seed: 9,
      }).at(1.7).position,
    ),
    first,
    'a new walker with the same options walks the same',
  );
});

test('a doorway lower than the head but above the shoulders lets the walker through, as it ducks', () => {
  // A partition along z = 0 with a door 0.62 m wide (x 0.17 to 0.79) whose lintel stands 1.67 m over the floor (a
  // carriage's compartment door, Last Train); the default cuts stay at or under the shoulders of a 1.72 m walker.
  const quad = (x0, x1, y0, y1) => [x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y1, 0];
  const p = [...quad(-2, 0.17, 0, 2.4), ...quad(0.79, 3, 0, 2.4), ...quad(0.17, 0.79, 1.67, 2.4)];
  const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11];
  const walls = wallsFromTriangles(p, indices);
  const walk = new GaitCamera({
    path: [
      [0.48, -1.5],
      [0.48, 1.5],
    ],
    walls,
    radius: 0.22,
    stature: 1.72,
    seed: 4,
  });
  near(body(walk.at(walk.duration + 1))[1], 1.5, 1e-9, 'through the door');
  // With the cuts raised to the head the lintel closes it: the default heights are what let it pass.
  const head = wallsFromTriangles(p, indices, { heights: [0.3, 1.0, 1.7] });
  const held = new GaitCamera({
    path: [
      [0.48, -1.5],
      [0.48, 1.5],
    ],
    walls: head,
    radius: 0.22,
    stature: 1.72,
    seed: 4,
  });
  near(body(held.at(held.duration + 1))[1], -0.22, 1e-6, 'held under a lintel cut at head height');
});

test('a body slowed by a door jamb catches up with its path and ends where the path does', () => {
  // A gangway door 0.62 m wide (x -0.31 to 0.31) across z = 0, and a path that crosses it on the slant, so the
  // 0.22 m body slides along a jamb and falls behind its place on the path (Last Train, the walk stopped 0.54 m short).
  const walls = [-2, 0, -0.31, 0, 0.31, 0, 2, 0];
  const walk = new GaitCamera({
    path: [
      [0.3, -1.2],
      [0, 1.2],
    ],
    walls,
    radius: 0.22,
    seed: 6,
  });
  const end = body(walk.at(walk.duration + 3));
  near(end[0], 0, 1e-6, 'x at the end');
  near(end[1], 1.2, 1e-6, 'z at the end');
});

test('a step tests only the walls near the body, and walks the same as with the far walls away', () => {
  // Last Train cut three carriages' walls (thousands of pieces) for the walker, and every 1/240 s step tested every
  // one: the film page froze building the walk. The same corridor with 40,000 wall pieces 50 m off must walk exactly
  // as without them and test a few walls a step, not all of them.
  const corridor = [-0.35, -1, -0.35, 12, 0.35, -1, 0.35, 12];
  const far = [];
  for (let i = 0; i < 40000; i++) far.push(50 + (i % 200), (i / 200) | 0, 50.3 + (i % 200), ((i / 200) | 0) + 0.3);
  const path = [
    [0, 0],
    [0.5, 2],
    [-0.5, 4],
    [0.5, 6],
    [-0.5, 8],
    [0, 10],
  ];
  const alone = new GaitCamera({ path, walls: corridor, radius: 0.25, seed: 3 });
  const crowded = new GaitCamera({ path, walls: [...corridor, ...far], radius: 0.25, seed: 3 });
  for (let t = 0; t <= alone.duration; t += 0.5)
    assert.deepEqual(Array.from(crowded.at(t).position), Array.from(alone.at(t).position), `at ${t} s`);
  const steps = Math.ceil(alone.duration * 240);
  assert.ok(crowded.wallTests < steps * 4 * 2 * 4, `${crowded.wallTests} wall tests over ${steps} steps`);
});

test('reading the duration in a loop over the walk walks it about once, not once a moment', () => {
  // Last Train timed its doors with `for (u = 0; u <= walk.duration; u += 0.05) walk.at(u)`: the duration ran the walk
  // to its end each time round, so every `at` replayed it from the start (the page froze for minutes).
  const walls = [-0.35, -1, -0.35, 12, 0.35, -1, 0.35, 12];
  const path = [
    [0, 0],
    [0.5, 2],
    [-0.5, 4],
    [0.5, 6],
    [-0.5, 8],
    [0, 10],
  ];
  const once = new GaitCamera({ path, walls, radius: 0.25, seed: 3 });
  once.at(once.duration + 1);
  const looped = new GaitCamera({ path, walls, radius: 0.25, seed: 3 });
  for (let u = 0; u <= looped.duration; u += 0.05) looped.at(u);
  // One walk to find the duration, one replay from the start, and each read's part step: about two walks, not 200.
  assert.ok(looped.wallTests <= 3 * once.wallTests, `${looped.wallTests} wall tests looping, ${once.wallTests} once`);
});

test('walls cut from a mesh at body height: a box room gives its four walls, its floor and ceiling none', () => {
  // A 2 x 3 m room, 2.4 m high, standing on y = 1: two triangles a face, six faces.
  const p = [0, 1, 0, 2, 1, 0, 2, 1, 3, 0, 1, 3, 0, 3.4, 0, 2, 3.4, 0, 2, 3.4, 3, 0, 3.4, 3];
  const quad = (a, b, c, d) => [a, b, c, a, c, d];
  const indices = [
    ...quad(0, 1, 2, 3), // floor
    ...quad(4, 5, 6, 7), // ceiling
    ...quad(0, 1, 5, 4),
    ...quad(1, 2, 6, 5),
    ...quad(2, 3, 7, 6),
    ...quad(3, 0, 4, 7),
  ];
  const walls = wallsFromTriangles(p, indices, { floor: 1, heights: [1] });
  // Each wall face's two triangles both cross the plane at 2 m: eight segments, all on the room's outline.
  assert.equal(walls.length / 4, 8);
  for (let k = 0; k < walls.length; k += 2) {
    const [x, z] = [walls[k], walls[k + 1]];
    assert.ok([0, 2].some((v) => Math.abs(x - v) < 1e-9) || [0, 3].some((v) => Math.abs(z - v) < 1e-9), `${x}, ${z}`);
  }
  // A walker inside, sent out through the far wall, stays in.
  const walk = new GaitCamera({
    path: [
      [1, 1.5],
      [1, 6],
    ],
    walls,
    radius: 0.25,
    seed: 2,
  });
  near(body(walk.at(walk.duration + 1))[1], 3 - 0.25, 1e-6, 'held inside the room');
  assert.throws(
    () =>
      new GaitCamera({
        path: [
          [0, 0],
          [1, 0],
        ],
        walls: [0, 0, 1],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      new GaitCamera({
        path: [
          [0, 0],
          [1, 0],
        ],
        radius: 0,
      }),
    RangeError,
  );
});
