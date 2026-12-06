// The drawn-sea guard of a ship's waterline (tools/shot/sea-waterline.js), on frames ray cast here: a box hull on a
// sea of two swells, seen from astern and low as fz001 sees the Fitzgerald, with the depth before and after the water
// as the page gives them (reversed depth, an infinite far plane). A sea drawn where the physics sea is passes, with her
// stern lifted clear of it; the same sea drawn 1 m low fails; a frame with no depth, no ship or no ship in view is
// NOT RUN, never a pass.
import assert from 'node:assert/strict';
import test from 'node:test';
import { seaWaterline } from '../tools/shot/sea-waterline.js';

const W = 320,
  H = 180,
  NEAR = 0.3;
// The physics sea: two long swells, metres.
const sea = (x, z) => 0.8 * Math.sin(0.15 * x + 0.3) + 0.5 * Math.sin(0.11 * z + 1.1);

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => a.map((v) => v / Math.hypot(...a));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A camera at `eye` looking at `target`, fov 30 degrees: its basis and column-major view-projection (reversed depth). */
function camera(eye, target) {
  const forward = unit(sub(target, eye)),
    right = unit(cross(forward, [0, 1, 0])),
    up = cross(right, forward),
    f = 1 / Math.tan((15 * Math.PI) / 180),
    aspect = W / H;
  // View: rows right, up, -forward; translation by -eye. Projection: x f/aspect, y f, clip z = near, w = -z view.
  const view = [
    [right[0], right[1], right[2], -dot(right, eye)],
    [up[0], up[1], up[2], -dot(up, eye)],
    [-forward[0], -forward[1], -forward[2], dot(forward, eye)],
    [0, 0, 0, 1],
  ];
  const projection = [
    [f / aspect, 0, 0, 0],
    [0, f, 0, 0],
    [0, 0, 0, NEAR],
    [0, 0, -1, 0],
  ];
  const vp = projection.map((row) => [0, 1, 2, 3].map((c) => row.reduce((s, v, k) => s + v * view[k][c], 0)));
  const matrix = [];
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) matrix.push(vp[r][c]);
  return { eye, forward, right, up, f, aspect, matrix };
}

/** A ship: waterline amidships at `position`, a box `length` by `beam`, `draft` under and 6 m of side over it. */
function hullBox(ship) {
  const a = (ship.heading * Math.PI) / 180,
    fw = [Math.sin(a), 0, Math.cos(a)],
    s = [Math.cos(a), 0, -Math.sin(a)],
    bow = [fw[0] * Math.cos(ship.pitch), Math.sin(ship.pitch), fw[2] * Math.cos(ship.pitch)],
    up = [-fw[0] * Math.sin(ship.pitch), Math.cos(ship.pitch), -fw[2] * Math.sin(ship.pitch)];
  return { ship, bow, up, side: s };
}

/** Where a ray from `o` along unit `d` first meets the box, or Infinity (slabs in the hull's own frame). */
function hitBox(box, o, d) {
  const { ship } = box,
    rel = sub(o, ship.position);
  let near = -Infinity,
    far = Infinity;
  for (const [axis, lo, hi] of [
    [box.bow, -ship.length / 2, ship.length / 2],
    [box.side, -ship.beam / 2, ship.beam / 2],
    [box.up, -ship.draft, 6],
  ]) {
    const p = dot(rel, axis),
      v = dot(d, axis);
    if (Math.abs(v) < 1e-12) {
      if (p < lo || p > hi) return Infinity;
      continue;
    }
    const t0 = (lo - p) / v,
      t1 = (hi - p) / v;
    near = Math.max(near, Math.min(t0, t1));
    far = Math.min(far, Math.max(t0, t1));
  }
  return near <= far && near > 0 ? near : Infinity;
}

/** Where a ray first meets the drawn sea `drawn(x, z)`: marched in 0.25 m steps to 400 m, then bisected. */
function hitSea(drawn, o, d) {
  const above = (t) => o[1] + t * d[1] - drawn(o[0] + t * d[0], o[2] + t * d[2]);
  let t = NEAR;
  if (above(t) <= 0) return t;
  for (; t < 400; t += 0.25)
    if (above(t + 0.25) <= 0) {
      let lo = t,
        hi = t + 0.25;
      for (let k = 0; k < 40; k++) {
        const mid = (lo + hi) / 2;
        if (above(mid) > 0) lo = mid;
        else hi = mid;
      }
      return hi;
    }
  return Infinity;
}

/** The frame's two depth images: the scene before the water (the hull) and with the drawn sea in. */
function render(cam, ships, drawn) {
  const opaque = new Float32Array(W * H),
    surface = new Float32Array(W * H),
    boxes = ships.map(hullBox),
    depth = (t, d) => (Number.isFinite(t) ? NEAR / (t * dot(d, cam.forward)) : 0);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const nx = ((x + 0.5) / W) * 2 - 1,
        ny = 1 - ((y + 0.5) / H) * 2,
        d = unit([0, 1, 2].map((k) => cam.forward[k] + (nx * cam.aspect * cam.right[k] + ny * cam.up[k]) / cam.f)),
        tHull = Math.min(...boxes.map((box) => hitBox(box, cam.eye, d))),
        tSea = hitSea(drawn, cam.eye, d);
      opaque[y * W + x] = depth(tHull, d);
      surface[y * W + x] = depth(Math.min(tHull, tSea), d);
    }
  return { opaque, surface };
}

// A 60 m hull of 1.2 m draft, her bow pitched down so her stern stands 1.6 m over her waterline: her counter, at the
// stern's keel, clears the sea under it by more than a metre, as the Fitzgerald's did at fz001 frame 0.
const ship = {
  name: 'laker',
  length: 60,
  beam: 10,
  draft: 1.2,
  position: [0, sea(0, 0), 0],
  heading: 0,
  pitch: -Math.asin(1.6 / 30),
  roll: 0,
};
const cam = camera([-14, 3, -75], [0, 0.5, -10]);
const correct = render(cam, [ship], sea);
const input = (frame) => ({ width: W, height: H, ...frame, matrix: cam.matrix, ships: [ship], sea, spacing: 2 });

test('a sea drawn where the physics sea is passes, with her stern lifted clear of it', () => {
  const sternKeel = -30 * Math.sin(ship.pitch) + ship.position[1] - ship.draft * Math.cos(ship.pitch);
  assert.ok(sternKeel - sea(0, -30) > 1, 'the scene: her stern keel stands over a metre clear of the sea');
  const r = seaWaterline(input(correct));
  assert.equal(r.result, 'PASS', JSON.stringify(r.worst));
  assert.ok(r.hull > 1000, `her hull fills the frame (${r.hull} pixels)`);
  assert.ok(r.pairs > 100, `the waterline is in view (${r.pairs} pairs)`);
  assert.equal(r.failed, 0);
});

test('the same sea drawn 1 m low fails at her waterline, naming the point', () => {
  const r = seaWaterline(input(render(cam, [ship], (x, z) => sea(x, z) - 1)));
  assert.equal(r.result, 'FAIL');
  assert.ok(r.failed > 50, `${r.failed} waterline points fail`);
  assert.ok(r.worst.below > 0.9 && r.worst.below < 1.1, `the worst stands ${r.worst.below} m under the sea`);
  assert.ok(r.worst.tolerance < 0.5, `its tolerance ${r.worst.tolerance} m is stated`);
  assert.equal(r.worst.ship, 'laker');
  assert.ok(r.points.length > 0 && r.points.length <= 20);
});

test('a sea drawn a few centimetres low, inside a pixel, passes', () => {
  assert.equal(seaWaterline(input(render(cam, [ship], (x, z) => sea(x, z) - 0.03))).result, 'PASS');
});

test('a wake drawn on the sea is checked with the sea it is drawn on: its drawdown passes, the bare sea fails it', () => {
  // A drawdown along her side, 0.3 m deep within 12 m of her centreline, as ShipWakes draws one beside a moving hull.
  const wake = (x, z) => (Math.abs(z) < 32 ? -0.3 * Math.max(0, 1 - Math.abs(x) / 12) : 0),
    drawn = render(cam, [ship], (x, z) => sea(x, z) + wake(x, z));
  assert.equal(seaWaterline({ ...input(drawn), sea: (x, z) => sea(x, z) + wake(x, z) }).result, 'PASS');
  const bare = seaWaterline(input(drawn));
  assert.equal(bare.result, 'FAIL', 'against the sea alone her drawdown reads as a sea drawn low');
  assert.ok(bare.worst.below > 0.15 && bare.worst.below < 0.31, `${bare.worst.below} m`);
});

test('no depth, no ship on the page, or no ship in the frame is NOT RUN, never a pass', () => {
  for (const frame of [{}, { opaque: correct.opaque }, { opaque: correct.opaque, surface: new Float32Array(3) }]) {
    const r = seaWaterline(input(frame));
    assert.equal(r.result, 'NOT RUN');
    assert.match(r.reason, /no scene depth/);
  }
  const none = seaWaterline({ ...input(correct), ships: [] });
  assert.equal(none.result, 'NOT RUN');
  assert.match(none.reason, /no ship on the page/);
  // The camera turned away from her: the sea is in the frame, she is not.
  const away = camera([-14, 3, -75], [-60, 0.5, -140]),
    frame = render(away, [ship], sea),
    gone = seaWaterline({ ...input(frame), matrix: away.matrix });
  assert.equal(gone.result, 'NOT RUN');
  assert.match(gone.reason, /no ship in the frame/);
});

test('bad inputs are refused by name, not passed', () => {
  assert.throws(() => seaWaterline({ ...input(correct), sea: null }), /physics sea/);
  assert.throws(() => seaWaterline({ ...input(correct), spacing: 0 }), /spacing/);
  assert.throws(() => seaWaterline({ ...input(correct), matrix: [1, 2, 3] }), /view-projection/);
  assert.throws(() => seaWaterline({ ...input(correct), ships: [{ ...ship, draft: Number.NaN }] }), /draft/);
  assert.throws(() => seaWaterline({ ...input(correct), sea: () => Number.NaN }), /the sea gave NaN/);
});

test('the guard is one self-contained function, so the page can run its source', () => {
  const copy = new Function(`return (${seaWaterline.toString()})`)();
  assert.equal(copy(input(correct)).result, 'PASS');
});

test('the stills gate: PASS only when a still passed and none failed; no evidence and no depth fail; NOT RUN is not a pass', async () => {
  const { seaWaterlineGate } = await import('../tools/shot/stills.mjs');
  const pass = { seaWaterline: { result: 'PASS' } },
    away = { seaWaterline: { result: 'NOT RUN', reason: 'no ship in the frame' } },
    fail = seaWaterline(input(render(cam, [ship], (x, z) => sea(x, z) - 1)));
  assert.deepEqual(seaWaterlineGate({ open: pass, end: away }), { result: 'PASS', faults: [] });
  assert.deepEqual(seaWaterlineGate({ end: away }), { result: 'NOT RUN', faults: [] });
  const failed = seaWaterlineGate({ open: pass, end: { seaWaterline: fail } });
  assert.equal(failed.result, 'FAIL');
  assert.match(
    failed.faults[0],
    /^end: the drawn sea stands (0\.9\d*|1(\.0\d*)?) m under the physics sea at laker's waterline/,
  );
  const blind = seaWaterlineGate({
    open: pass,
    end: { seaWaterline: seaWaterline({ ...input({}), opaque: null }) },
    mid: {},
  });
  assert.equal(blind.result, 'FAIL');
  assert.match(blind.faults[0], /end: drawn-sea guard NOT RUN, no scene depth/);
  assert.match(blind.faults[1], /mid: no drawn-sea evidence/);
});
