// KB-PHYS-POSEROUND1 stage 2: KernelWorld takes and gives scene points whatever its origin. A world whose zero was moved to a
// far point before it was built stores the same f32 words as one built at home, so every point method of it must answer the
// home world's answer moved by the origin: exactly where the answer is doubles (a point plus a power of two), and within one
// rounding of the scene point where the answer is an f32 array (the soft probes).
import assert from 'node:assert/strict';
import test from 'node:test';
import { KernelWorld, loadKernel } from '../dist/index.js';

const O = [1024, -2048, 512];
const far = (p) => [p[0] + O[0], p[1] + O[1], p[2] + O[2]];
const home = (p) => [p[0] - O[0], p[1] - O[1], p[2] - O[2]];

// Every method and accessor of KernelWorld, classed. POINT: takes or gives a scene point, so it converts with the origin (and
// has a row in the table below, or is exercised by the stepped scene). FREE: no scene point in or out (body frames, rows,
// numbers, directions, sizes, state). A new method fails here until it is classed.
const POINT = new Set([
  'setPose',
  'setTarget',
  'setCoupling',
  'contacts',
  'raycast',
  'raycastAll',
  'shapeCast',
  'shapeCastTurning',
  'shapeCastAll',
  'projectPoint',
  'projectPointAll',
  'intersectPoint',
  'intersectShape',
  'intersectAabb',
  'colliderAabbAt',
  'colliderAabb',
  'colliderRay',
  'colliderProject',
  'colliderShapeCast',
  'colliderOverlaps',
  'pairContacts',
  'colliderShapeContacts',
  'colliderCastCollider',
  'pairDistance',
  'softContacts',
  'softFaceContacts',
  'probeParticles',
  // The origin itself, the converters and the readers that put the origin on what the kernel wrote.
  'origin',
  'shiftOrigin',
  'readOrigin',
  'originAxis',
  'local',
  'scene',
  'readCast',
  'readHit',
  'readProjection',
  'readManifolds',
  'shapeWords',
  // Raw views: frame local by contract (documented on the getter).
  'columns',
]);
const FREE = new Set(
  `constructor addBody addCollider addCompound addCoupling addHeightfield addHull addJoint addTrimesh addVoxels afterStep
  aimCollider arenaHash ask assertLive awakeCount beforeStep bind bytes capacity cellStatus checkPose checkSize clearEvents
  adaptiveIslands contactCallbackRotations setCcdEveryStep colliderCapacity colliderMass colliderVolume combineVoxels contactFilter counts couplingState detect endThreads eventCount
  firstPair fixCompoundEdges generationOf gravity handle hash isCcdActive isLive isSleeping islandCount iterations
  maxCcdSubsteps memory modifyRow moveCollider nextPair pairCount pairIntersects pairRows pairs place predictionDistance
  probeCapacity probeDepth propagateVoxel quarantinedBodies quarantinedCount refitCollider removeBody removeCollider
  removeCoupling removeJoint reserve reservePairs resizeBlock restore rowLive rows runs setBodyEnabled setCanSleep setCcd
  setCellStatus setColliderBorder setColliderMassProperties setColliderPose setColliderShape setColliderState
  setContactModifier setGravity setJointAxis setJointFrames setKind setLocks setOwnSolid setPredictionDistance
  setQueryGroupsHi setSleep setSolver setVoxel sleep sleepEnergy sleepTime snapshot solver solvingPairs stateRanges step
  stepAsync steps substeps threadCount timing touch touchCollider updateMass useThreads voxelDone wake workspaceColumns`.split(
    /\s+/,
  ),
);

test('every KernelWorld method is classed as taking scene points or none', async () => {
  const names = Object.getOwnPropertyNames(KernelWorld.prototype);
  const unclassed = names.filter((name) => !POINT.has(name) && !FREE.has(name));
  assert.deepEqual(
    unclassed,
    [],
    'class each new method in tests/origin-queries.test.js and convert it if it takes a point',
  );
  const both = names.filter((name) => POINT.has(name) && FREE.has(name));
  assert.deepEqual(both, []);
  const gone = [...POINT, ...FREE].filter((name) => !names.includes(name));
  assert.deepEqual(gone, [], 'a classed name no longer on the prototype');
});

/** The same small scene, built in scene coordinates `at` maps from home coordinates. */
function build(world, at) {
  const floor = world.addBody('fixed');
  world.setPose(floor, at([0, -1, 0]), [0, 0, 0, 1]);
  const ground = world.addCollider(floor, 'box', [6, 1, 6]);
  const ball = world.addBody('dynamic');
  world.setPose(ball, at([0.25, 0.5, -0.125]), [0, 0, 0, 1]);
  const round = world.addCollider(ball, 'ball', [0.5]);
  const crate = world.addBody('dynamic');
  world.setPose(crate, at([1.5, 0.375, 0.75]), [0, 0.38268343236, 0, 0.92387953251]);
  const box = world.addCollider(crate, 'box', [0.375, 0.375, 0.375]);
  // Two hanging bodies on a pulley whose grounds are scene points.
  const left = world.addBody('dynamic');
  world.setPose(left, at([-3, 2, 0]), [0, 0, 0, 1]);
  world.addCollider(left, 'ball', [0.25]);
  const right = world.addBody('dynamic');
  world.setPose(right, at([-4, 2.5, 0]), [0, 0, 0, 1]);
  world.addCollider(right, 'ball', [0.25]);
  const slot = world.addCoupling(3, left, right);
  world.setCoupling(slot, 8, [0, 1, 0.2]);
  world.setCoupling(slot, 2, [0, 0, 0]);
  world.setCoupling(slot, 3, [0, 0, 0]);
  world.setCoupling(slot, 4, at([-3, 4, 0]));
  world.setCoupling(slot, 5, at([-4, 4, 0]));
  world.setCoupling(slot, 6, [1, 0, 0]);
  world.setCoupling(slot, 7, [3.5, 0, 0]);
  // A kinematic body driven to a scene target.
  const lift = world.addBody('kinematicPosition');
  world.setPose(lift, at([3, 0.25, -2]), [0, 0, 0, 1]);
  world.addCollider(lift, 'box', [0.5, 0.25, 0.5]);
  world.setTarget(lift, at([3, 0.5, -2]), [0, 0, 0, 1]);
  for (let i = 0; i < 20; i++) world.step(1 / 60);
  return { floor, ground, ball, round, crate, box, slot };
}

const ballShape = { shape: 'ball', size: [0.25] };
const cast = { max: 10, target: 0, stop: false, geometry: true };
// Each POINT method with scene inputs, and what of its answer is a scene point. `back` turns the far world's answer into home
// coordinates; the home answer must then be equal.
const rows = (s) => [
  [
    'raycast',
    (w, at) => w.raycast(at([0.25, 3, -0.125]), [0, -1, 0], 10, true, 0, 0xffffffff, 0xffffffff, 0xffffffff),
    hit,
  ],
  [
    'raycastAll',
    (w, at) => w.raycastAll(at([0.25, 3, -0.125]), [0, -1, 0], 10, true, 0, 0xffffffff, 0xffffffff, 0xffffffff),
    list(hit),
  ],
  [
    'shapeCast',
    (w, at) =>
      w.shapeCast(ballShape, at([1.5, 3, 0.75]), [0, 0, 0, 1], [0, -1, 0], cast, 0, 0xffffffff, 0xffffffff, 0xffffffff),
    castHit,
  ],
  [
    'shapeCastTurning',
    (w, at) =>
      w.shapeCastTurning(
        ballShape,
        at([1.5, 3, 0.75]),
        [0, 0, 0, 1],
        { center: [0, 0, 0], linear: [0, -4, 0], angular: [0, 1, 0] },
        2,
        cast,
        0,
        0xffffffff,
        0xffffffff,
        0xffffffff,
      ),
    castHit,
  ],
  [
    'shapeCastAll',
    (w, at) =>
      w.shapeCastAll(
        ballShape,
        at([1.5, 3, 0.75]),
        [0, 0, 0, 1],
        [0, -1, 0],
        cast,
        0,
        0xffffffff,
        0xffffffff,
        0xffffffff,
      ),
    list(castHit),
  ],
  [
    'projectPoint',
    (w, at) => w.projectPoint(at([0.5, 2, 0]), false, 0, 0xffffffff, 0xffffffff, 0xffffffff),
    projection,
  ],
  [
    'projectPointAll',
    (w, at) => w.projectPointAll(at([0.5, 2, 0]), false, 0, 0xffffffff, 0xffffffff, 0xffffffff),
    list(projection),
  ],
  ['intersectPoint', (w, at) => w.intersectPoint(at([0.25, -0.5, 0]), 0, 0xffffffff, 0xffffffff, 0xffffffff), same],
  [
    'intersectShape',
    (w, at) =>
      w.intersectShape(ballShape, at([0.25, 0.25, -0.125]), [0, 0, 0, 1], 0, 0xffffffff, 0xffffffff, 0xffffffff),
    same,
  ],
  [
    'intersectAabb',
    (w, at) => w.intersectAabb(at([-0.5, -0.25, -0.5]), at([2, 1, 1]), 0, 0xffffffff, 0xffffffff, 0xffffffff),
    same,
  ],
  ['colliderAabbAt', (w, at) => w.colliderAabbAt(s.box, at([1, 2, 3]), [0, 0, 0, 1]), box],
  ['colliderAabb', (w) => w.colliderAabb(s.round), box],
  ['colliderRay', (w, at) => w.colliderRay(s.round, at([0.25, 3, -0.125]), [0, -1, 0], 10, true), hit],
  ['colliderProject', (w, at) => w.colliderProject(s.box, at([1.5, 3, 0.75]), false), projection],
  [
    'colliderShapeCast',
    (w, at) => w.colliderShapeCast(s.ground, ballShape, at([2, 3, 2]), [0, 0, 0, 1], [0, -1, 0], cast),
    castHit,
  ],
  ['colliderOverlaps', (w, at) => w.colliderOverlaps(s.ground, ballShape, at([2, 0.125, 2]), [0, 0, 0, 1]), same],
  ['pairContacts', (w) => w.pairContacts(s.round, s.ground, 0.1), list(manifold)],
  [
    'colliderShapeContacts',
    (w, at) => w.colliderShapeContacts(s.ground, ballShape, at([2, 0.2, 2]), [0, 0, 0, 1], 0.1),
    list(manifold),
  ],
  ['colliderCastCollider', (w) => w.colliderCastCollider(s.box, s.round, [-1, 0, -0.5], cast), castHit],
  [
    'pairDistance',
    (w) => w.pairDistance(s.round, s.box),
    (d) => d && { ...d, pointA: home(d.pointA), pointB: home(d.pointB) },
  ],
  [
    'contacts',
    (w) => w.contacts(),
    list((c) => ({ ...c, points: c.points.map((p) => ({ ...p, position: home(p.position) })) })),
  ],
];
function same(x) {
  return x;
}
function list(f) {
  return (xs) => xs.map(f);
}
function hit(h) {
  return h && { ...h, point: home(h.point) };
}
function castHit(h) {
  return h && { ...h, point: home(h.point), queryPoint: home(h.queryPoint) };
}
function projection(p) {
  return p && { ...p, point: home(p.point) };
}
function box(b) {
  return b && [home(b[0]), home(b[1])];
}
function manifold(m) {
  return { ...m, points: m.points.map((p) => ({ ...p, onA: home(p.onA), onB: home(p.onB) })) };
}

test('a world built under a far origin answers every point query as one built at home, moved by the origin', async () => {
  await loadKernel();
  const at = new KernelWorld(16),
    away = new KernelWorld(16);
  assert.deepEqual(away.origin, [0, 0, 0]);
  assert.equal(away.shiftOrigin(O), 0, 'an empty world shifts exactly');
  assert.deepEqual(away.origin, O);
  const s = build(at, (p) => p),
    t = build(away, far);
  assert.deepEqual(t, s);
  // The stored words are the same: positions, poses after 20 steps on the pulley and the kinematic target included.
  for (const name of ['positionX', 'positionY', 'positionZ', 'rotationW', 'linearVelocityY', 'fatMinX', 'fatMaxY'])
    assert.deepEqual(away.columns[name], at.columns[name], name);
  assert.ok(at.contacts().length > 0, 'the scene has contacts to compare');
  const seen = new Set();
  for (const [name, call, back] of rows(s)) {
    seen.add(name);
    const expected = call(at, (p) => p);
    assert.ok(
      expected !== null && !(Array.isArray(expected) && expected.length === 0),
      `${name} finds something at home`,
    );
    assert.deepEqual(back(call(away, far)), expected, name);
  }
  // Soft probes give f32 arrays, so a far contact point is the home one plus the origin rounded once.
  const from = new Float64Array([0.25, 1.5, -0.125, 2, 0.5, 2]),
    to = new Float64Array([0.25, -0.05, -0.125, 2, -0.1, 2]);
  const soft = at.softContacts({ from, to, radius: 0.05 }, 1, {}),
    softFar = away.softContacts(
      { from: from.map((v, i) => v + O[i % 3]), to: to.map((v, i) => v + O[i % 3]), radius: 0.05 },
      1,
      {},
    );
  seen.add('softContacts');
  assert.deepEqual(softFar.collider, soft.collider);
  assert.notEqual(soft.collider[0], 0xffffffff);
  assert.deepEqual(softFar.depth, soft.depth);
  assert.deepEqual(softFar.normal, soft.normal);
  assert.deepEqual(
    softFar.point,
    soft.point.map((v, i) => Math.fround(v + O[i % 3])),
  );
  const probe = at.probeParticles(from, to, 0.05),
    probeFar = away.probeParticles(
      from.map((v, i) => v + O[i % 3]),
      to.map((v, i) => v + O[i % 3]),
      0.05,
    );
  seen.add('probeParticles');
  assert.deepEqual(
    probeFar.map((c) => c && { ...c, point: home(c.point) }),
    probe.map((c) => c && { ...c, point: home(c.point.map((v, i) => Math.fround(v + O[i]))) }),
  );
  const tri = new Float64Array([1.75, 0.05, 1.75, 2.25, 0.05, 1.75, 2, 0.05, 2.25]),
    triTo = tri.map((v, i) => (i % 3 === 1 ? -0.05 : v)),
    faces = at.softFaceContacts({ from: tri, to: triTo, thickness: 0.01 }, 1, {}),
    facesFar = away.softFaceContacts(
      { from: tri.map((v, i) => v + O[i % 3]), to: triTo.map((v, i) => v + O[i % 3]), thickness: 0.01 },
      1,
      {},
    );
  seen.add('softFaceContacts');
  assert.deepEqual(facesFar.collider, faces.collider);
  assert.notEqual(faces.collider[0], 0xffffffff);
  assert.deepEqual(facesFar.weights, faces.weights);
  assert.deepEqual(
    facesFar.point,
    faces.point.map((v, i) => Math.fround(v + O[i % 3])),
  );
  const untested = [...POINT].filter(
    (name) =>
      !seen.has(name) && !['setPose', 'setTarget', 'setCoupling', 'origin', 'shiftOrigin', 'columns'].includes(name),
  );
  const helpers = [
    'readOrigin',
    'originAxis',
    'local',
    'scene',
    'readCast',
    'readHit',
    'readProjection',
    'readManifolds',
    'shapeWords',
  ];
  assert.deepEqual(
    untested.filter((name) => !helpers.includes(name)),
    [],
    'every POINT method has a row',
  );
});

test('a shift keeps a populated world answering in scene coordinates, and a snapshot carries the origin', async () => {
  await loadKernel();
  const world = new KernelWorld(16);
  const s = build(world, far);
  const before = world.raycast(far([0.25, 3, -0.125]), [0, -1, 0], 10, true, 0, 0xffffffff, 0xffffffff, 0xffffffff);
  const saved = world.snapshot();
  // Move the zero to the scene: every place moves toward it, so the shift is exact and the answer the same.
  assert.equal(world.shiftOrigin(home([0, 0, 0]).map((v) => -v)), 0);
  assert.deepEqual(world.origin, O);
  const after = world.raycast(far([0.25, 3, -0.125]), [0, -1, 0], 10, true, 0, 0xffffffff, 0xffffffff, 0xffffffff);
  assert.equal(after.collider, before.collider);
  assert.ok(Math.abs(after.distance - before.distance) <= 2 ** -12, `${after.distance} ${before.distance}`);
  world.restore(saved);
  assert.deepEqual(world.origin, [0, 0, 0], 'restore puts the snapshot origin back');
  assert.deepEqual(
    world.raycast(far([0.25, 3, -0.125]), [0, -1, 0], 10, true, 0, 0xffffffff, 0xffffffff, 0xffffffff),
    before,
  );
  assert.ok(s.round >= 0);
});

test('shiftOrigin refuses offsets that are not three finite numbers', async () => {
  await loadKernel();
  const world = new KernelWorld(2);
  for (const bad of [
    [1, 2],
    [Number.NaN, 0, 0],
    [0, Infinity, 0],
    ['1', 0, 0],
    [2e15, 0, 0],
  ])
    assert.throws(
      () => world.shiftOrigin(bad),
      (e) => e?.name === 'MargoError' && e.code === 'unsupported',
      String(bad),
    );
  assert.deepEqual(world.origin, [0, 0, 0]);
});
