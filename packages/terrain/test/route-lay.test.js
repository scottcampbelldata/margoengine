// Routes laid by the engine: a rough line laid on made-up terrain inside a standard's curve and grade limits, with its
// structures read by RailTrack and the graded ground under it; a sea lane through made-up charted water; every refusal.
import assert from 'node:assert/strict';
import test from 'node:test';
import { RailTrack } from '@margoengine/physics/rail';
import { seaLane } from '@margoengine/physics/schedule';
import { layRail, layLane, RAIL_STANDARDS } from '../dist/route-lay.js';

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);
// A made-up valley: a ridge across the line at x = 1500 (30 m high), a hollow at x = 3200 (25 m deep), flat elsewhere.
const ground = (x) => 100 + 30 * Math.exp(-(((x - 1500) / 250) ** 2)) - 25 * Math.exp(-(((x - 3200) / 200) ** 2));
const g2 = (x, z) => ground(x) + 0.0 * z;
const line = [[0, 0], [2400, 0], [2400, 1200], [4600, 1200]];

test('a laid line keeps the standard: radius, grade, structures, and RailTrack reads it', () => {
  const laid = layRail({ line, ground: g2, standard: 'na-general', spacing: 10 });
  const std = RAIL_STANDARDS['na-general'];
  // Plan: every arc is exactly the standard's radius, no point sharper.
  const finite = laid.radius.filter(Number.isFinite);
  assert.ok(finite.length > 20 && finite.every((r) => Math.abs(r - 125) < 1e-9), 'arcs are 125 m');
  // Three-point circumradius of the plan polyline stays at or above the radius (with the chord error of the sampling).
  const p = laid.track.points;
  for (let i = 1; i < p.length - 1; i++) {
    const [ax, , az] = p[i - 1], [bx, , bz] = p[i], [cx, , cz] = p[i + 1];
    const area = Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) / 2;
    const r = area < 1e-9 ? Infinity : (Math.hypot(bx - ax, bz - az) * Math.hypot(cx - bx, cz - bz) * Math.hypot(cx - ax, cz - az)) / (4 * area);
    assert.ok(r >= std.minRadius * 0.99, `plan radius ${r} at ${i}`);
  }
  // Grade: never over the limit, and the limit eases on the arcs (0.04 percent per degree of curve).
  for (let i = 1; i < p.length; i++) assert.ok(Math.abs(laid.grade[i]) <= laid.gradeLimit[i] + 1e-9, `grade ${laid.grade[i]} at ${i}`);
  const arc = laid.radius.findIndex(Number.isFinite);
  near(laid.gradeLimit[arc], 0.022 - (0.0004 * 1746.38) / 125, 1e-12, 'eased limit on a 125 m curve');
  near(laid.gradeLimit[0], 0.022, 1e-12, 'full limit on a straight');
  // The ridge is cut (or tunnelled), the hollow filled (or bridged): both show as structures at the right chainage.
  const kinds = laid.track.structures;
  const at = (x, z) => { let best = 0; for (let i = 0; i < p.length; i++) if (Math.abs(p[i][0] - x) + Math.abs(p[i][2] - z) < Math.abs(p[best][0] - x) + Math.abs(p[best][2] - z)) best = i; return laid.track.chainage[best]; };
  assert.ok(kinds.some((s) => s.type === 'cutting' && s.from <= at(1500, 0) && s.to >= at(1500, 0)), 'a cutting through the ridge');
  assert.ok(kinds.some((s) => ['embankment', 'viaduct'].includes(s.type) && s.from <= at(3200, 1200) && s.to >= at(3200, 1200)), 'a fill across the hollow');
  // RailTrack takes it as it is, and sees the structures at their chainage.
  const track = new RailTrack(laid.track);
  assert.ok(track.length > laid.length * 0.99 && track.length < laid.length * 1.05, `length ${track.length} vs ${laid.length}`);
  const cut = kinds.find((s) => s.type === 'cutting');
  assert.ok(track.structureAt(track.distanceAt(cut.from + (cut.to - cut.from) / 2), 'cutting'), 'RailTrack reports the cutting');
});

test('the profile balances cut and fill, follows a flat ground exactly, and a steeper standard follows the ground closer', () => {
  const flat = layRail({ line: [[0, 0], [1000, 0]], ground: () => 50, standard: 'na-general' });
  assert.ok(flat.height.every((h) => Math.abs(h) < 1e-9) && flat.track.structures.length === 0, 'flat ground: no cut, no fill, no structures');
  const hill = (x) => 100 + 0.0 + 12 * Math.exp(-(((x - 500) / 120) ** 2));
  const mild = layRail({ line: [[0, 0], [1000, 0]], ground: hill, standard: { minRadius: 200, maxGrade: 0.005 } });
  const steep = layRail({ line: [[0, 0], [1000, 0]], ground: hill, standard: { minRadius: 200, maxGrade: 0.04 } });
  const worst = (l) => Math.max(...l.height.map(Math.abs));
  assert.ok(worst(steep) < worst(mild), `steeper allows less cut: ${worst(steep)} vs ${worst(mild)}`);
  assert.ok(Math.min(...mild.height) < -1 && Math.max(...mild.height) >= -1e-9, 'the hill is cut');
});

test('a sharp curve eases the grade by the compensation; an easy one does not', () => {
  const sharp = layRail({ line: [[0, 0], [4000, 0], [4000, 4000]], ground: () => 0, standard: 'na-general', radius: 125 });
  const easy = layRail({ line: [[0, 0], [4000, 0], [4000, 4000]], ground: () => 0, standard: 'na-general', radius: 2000 });
  assert.ok(Math.min(...sharp.gradeLimit) < Math.min(...easy.gradeLimit));
  near(Math.min(...easy.gradeLimit), 0.022 - (0.0004 * 1746.38) / 2000, 1e-12, 'easy curve');
});

test('the graded ground: the formation at the track, side slopes up to the natural ground in a cut and down in a fill', () => {
  const hill = (x) => 100 + 12 * Math.exp(-(((x - 500) / 120) ** 2));
  const laid = layRail({ line: [[0, 0], [1000, 0]], ground: hill, standard: { minRadius: 200, maxGrade: 0.005 }, formationWidth: 8, sideSlope: 1.5 });
  const top = laid.track.points.find((q) => Math.abs(q[0] - 500) < 6)[1];
  near(laid.graded(500, 0), top - 0.5, 0.2, 'formation under the rail, a ballast depth below');
  // 30 m to the side the ground is cut back along the slope to meet the natural ground.
  const side = laid.graded(500, 30);
  assert.ok(side > laid.graded(500, 0) && side <= hill(500) + 1e-9, 'the cut slope rises toward the natural ground');
  near(laid.graded(500, 5), Math.min(hill(500), top - 0.5 + 1 / 1.5), 0.2, 'side slope 1 in 1.5 past the formation edge (4 m)');
  assert.equal(laid.graded(100, 400), hill(100), 'far from the line the ground is untouched');
  const band = laid.band();
  assert.equal(band.halfWidth, 6); assert.equal(band.centreline.length, laid.track.points.length);
});

test('water makes a bridge, and a high fill a viaduct or trestle', () => {
  const valley = (x) => 100 - 30 * Math.exp(-(((x - 500) / 60) ** 2));
  const stream = layRail({ line: [[0, 0], [1000, 0]], ground: valley, standard: { minRadius: 200, maxGrade: 0.02 }, water: (x) => (valley(x) < 80 ? 80 : null) });
  assert.ok(stream.track.structures.some((s) => s.type === 'bridge'), 'a bridge over the water');
  const deep = layRail({ line: [[0, 0], [1000, 0]], ground: valley, standard: { minRadius: 200, maxGrade: 0.01 }, high: 'trestle' });
  assert.ok(deep.track.structures.some((s) => s.type === 'trestle'), 'a trestle over the hollow');
  const tunnel = layRail({ line: [[0, 0], [1000, 0]], ground: (x) => 100 + 60 * Math.exp(-(((x - 500) / 80) ** 2)), standard: { minRadius: 200, maxGrade: 0.01 } });
  assert.ok(tunnel.track.structures.some((s) => s.type === 'tunnel'), 'a tunnel under the hill');
});

test('the high-speed standard holds its vertical radius', () => {
  const laid = layRail({ line: [[0, 0], [12000, 0]], ground: (x) => 100 + 8 * Math.sin(x / 700), standard: 'high-speed-300', spacing: 20 });
  const p = laid.track.points, s = laid.track.chainage;
  let worst = 0;
  for (let i = 1; i < p.length - 1; i++) worst = Math.max(worst, Math.abs((p[i + 1][1] - p[i][1]) / (s[i + 1] - s[i]) - (p[i][1] - p[i - 1][1]) / (s[i] - s[i - 1])) / ((s[i + 1] - s[i - 1]) / 2));
  assert.ok(worst <= 1 / 10000 * 1.001, `vertical curvature ${worst} against ${1 / 10000}`);
});

test('layRail refuses what cannot be laid, fail closed', () => {
  const ok = { line, ground: g2, standard: 'na-general' };
  assert.throws(() => layRail({ ...ok, standard: 'steam-1830' }), /unknown standard/);
  assert.throws(() => layRail({ ...ok, radius: 100 }), /under the standard's minimum/);
  assert.throws(() => layRail({ ...ok, spacing: 0.1 }), /spacing/);
  assert.throws(() => layRail({ ...ok, line: [[0, 0]] }), /two or more/);
  assert.throws(() => layRail({ ...ok, line: [[0, 0], [0, 0]] }), /two distinct/);
  assert.throws(() => layRail({ ...ok, line: [[0, 0], [100, 0], [100, 100]] }), /lengthen the legs/);
  assert.throws(() => layRail({ ...ok, ground: () => Number.NaN }), /not finite/);
  assert.throws(() => layRail({ ...ok, ground: 5 }), /function/);
  assert.throws(() => layRail({ ...ok, standard: { minRadius: 100, maxGrade: 0.5 } }), /maxGrade/);
  assert.throws(() => layRail({ ...ok, standard: { minRadius: 100, maxGrade: 0.001, gradeCompensation: 0.0004 }, radius: 100 }), /leaves no grade/);
  assert.throws(() => layRail(null), /options/);
});

// A made-up harbour: a channel 300 m wide at z in [-150, 150] from the sea (x > 3000) to the quay (x < 0), 14 m deep; a
// shoal of 3 m across the channel's east end except a 120 m gap; land (negative depth) beyond the channel.
const chart = (x, z) => {
  if (Math.abs(z) > 600) return -2;
  if (Math.abs(z) > 150 && x < 3000) return x > 1000 && x < 1800 && Math.abs(z) < 450 ? 3 : -1;
  return 14;
};
test('a sea lane through charted water: deep enough for draught plus under-keel, clear of the sides, depth per leg', () => {
  const lane = layLane({ waypoints: [[-200, 0], [4000, 0]], depth: chart, draught: 7, beam: 20 });
  near(lane.needed, 7.7, 1e-9, 'draught plus 10 percent');
  assert.ok(lane.legs.every((l) => l.depth >= lane.needed) && lane.depth >= 14 - 1e-9);
  const sea = seaLane({ waypoints: lane.waypoints, width: lane.width, depth: lane.depth });
  assert.deepEqual(sea.check({ draught: 7, beam: 20 }), [], 'the lane passes the seaworthiness check');
  // A ship drawing 13 m needs 14.3 m: the channel is too shallow, refused naming the waypoint.
  assert.throws(() => layLane({ waypoints: [[-200, 0], [4000, 0]], depth: chart, draught: 13, beam: 20 }), /waypoint 0/);
});

test('a lane goes around a shoal, and refuses when no water is deep enough', () => {
  const shoal = (x, z) => (Math.hypot(x - 2000, z) < 200 ? 4 : 30);
  const lane = layLane({ waypoints: [[0, 0], [4000, 0]], depth: shoal, draught: 8, beam: 20 });
  assert.ok(lane.waypoints.length > 2, 'bends round the shoal');
  assert.ok(lane.waypoints.every(([x, z]) => shoal(x, z) >= 8.8));
  const closed = (x, z) => (Math.abs(x - 2000) < 100 ? 3 : 30);
  assert.throws(() => layLane({ waypoints: [[0, 0], [4000, 0]], depth: closed, draught: 8, beam: 20 }), /no way through/);
  assert.throws(() => layLane({ waypoints: [[0, 0], [4000, 0]], depth: shoal, draught: 8, beam: 20, turnRadius: 5000 }), /turn/);
  assert.throws(() => layLane({ waypoints: [[0, 0]], depth: chart, draught: 7, beam: 20 }), /two or more/);
  assert.throws(() => layLane({ waypoints: [[0, 0], [1, 1]], depth: chart, draught: 0, beam: 20 }), /draught/);
  assert.throws(() => layLane({ waypoints: [[0, 0], [1, 1]], depth: 4, draught: 7, beam: 20 }), /function/);
  assert.throws(() => layLane({ waypoints: [[0, 0], [4000, 0]], depth: chart, draught: 7, beam: 20, underKeel: -1 }), /underKeel/);
});
