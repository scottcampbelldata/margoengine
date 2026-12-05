import test from 'node:test';
import assert from 'node:assert/strict';
import { box } from '@margoengine/core';
import { boxGeometry } from '@margoengine/geometry';
import { ConvexHullVolume } from '@margoengine/kinematics-constraints';
import { Robot } from '../dist/index.js';
import { modelShape, modelVolume, planRouteSync, planPathSync } from '../dist/plan.js';

const at = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const corners = (x, y, z, w, h, d) =>
  [-1, 1].flatMap((a) =>
    [-1, 1].flatMap((b) => [-1, 1].flatMap((c) => [x + (a * w) / 2, y + (b * h) / 2, z + (c * d) / 2])),
  );
const arm = (shape) => new Robot({ joints: [{ lower: -3, upper: 3 }], shapes: [shape] });

test('volumes from meshes measure as the same boxes authored by hand', () => {
  const hand = arm({ joint: 0, points: corners(0.5, 0, 0, 1, 0.25, 0.25) });
  const post = new ConvexHullVolume({ points: corners(0, 1.5, 0, 0.25, 0.25, 1) });
  // A core Geometry (interleaved vertices) and an @margoengine/geometry mesh (positions) read the same.
  for (const make of [box, boxGeometry]) {
    const model = arm(modelShape(0, { geometry: make(1, 0.25, 0.25), matrix: at(0.5, 0, 0) }));
    const volume = modelVolume({ geometry: make(0.25, 0.25, 1), matrix: at(0, 1.5, 0) });
    for (const q of [0, 0.4, 1, 1.5])
      assert.ok(Math.abs(model.clearance([q], [volume]) - hand.clearance([q], [post])) < 1e-9);
  }
});

test('a route joins its legs, keeps the margin and reports a blocked leg', () => {
  const robot = arm(modelShape(0, { geometry: box(1, 0.1, 0.1), matrix: at(0.5, 0, 0) }));
  const post = { geometry: box(0.2, 0.2, 1), matrix: at(0, 1.5, 0) };
  const route = planRouteSync(robot, [[0], [1], [2]], { avoid: [post], minClearance: 0.01 });
  const legs = [
    [0, 1],
    [1, 2],
  ].map(([a, b]) => planPathSync(robot, [a], [b], { colliders: [modelVolume(post)], minClearance: 0.01 }));
  assert.deepEqual(route.path, [...legs[0].path, ...legs[1].path.slice(1)]);
  assert.ok(route.clearance([Math.PI / 2]) > 0.01);
  const wall = { geometry: box(0.2, 0.2, 1), matrix: at(0, 0.8, 0) };
  assert.throws(() => planRouteSync(robot, [[0], [2.5]], { avoid: [wall], maxSamples: 50 }), /waypoint 1 \(/);
});

test('a missing model fails closed', () => {
  assert.throws(() => modelVolume([]), /at least one part/);
  assert.throws(() => modelVolume({ geometry: null }), /geometry/);
  assert.throws(() => modelVolume({ geometry: box(), matrix: [1, 2, 3] }), /matrix/);
  assert.throws(() => planRouteSync(arm(modelShape(0, box())), [[0]]), /two waypoints/);
});
