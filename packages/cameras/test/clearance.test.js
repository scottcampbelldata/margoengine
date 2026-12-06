// The sight check: the three ways a shot camera was blocked (a trunk in the middle of the frame, ground between a long
// low lens and its subject, leaves across the lens) each fail it, and the choice that clears them is picked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearestShot,
  frameTone,
  shotClearance,
  sightClearance,
  sightCorridor,
  thinFromMesh,
} from '../dist/clearance.js';

const view = (position = [0, 1.7, 200], fov = 20) => ({
  position,
  target: [0, 2, 0],
  fov,
  subject: { centre: [0, 0, 0], width: 20, height: 8 },
});
const flat = () => 0;

test('open flat ground is clear', () => {
  const c = sightClearance(view(), { ground: flat });
  assert.equal(c.subject, 1);
  assert.equal(c.foreground, 0);
  assert.equal(c.lens, Infinity);
  assert.equal(c.clear, true);
  assert.equal(c.penalty, 0);
});

test('a trunk a few metres off the lens, mid frame, is not clear', () => {
  const trunk = { x: 0, z: 190, bottom: 0, top: 12, radius: 0.5 },
    c = sightClearance(view(), { ground: flat, occluders: [trunk] });
  assert.equal(c.clear, false);
  assert.ok(c.centre > 0.1, `centre ${c.centre}`);
  assert.ok(c.lens > 9 && c.lens < 10, `lens ${c.lens}`);
  // The same trunk off to the side, outside the frame, does not matter.
  assert.equal(sightClearance(view(), { occluders: [{ ...trunk, x: 20 }] }).clear, true);
});

test('rising ground between a low long lens and its subject hides it, and a lift clears it', () => {
  const bank = (x, z) => (z > 60 && z < 140 ? 5 : 0),
    low = sightClearance(view([0, 1.7, 297], 6), { ground: bank });
  assert.equal(low.subject, 0);
  assert.equal(low.clear, false);
  const picked = clearestShot([1.7, 4, 9, 15, 30], (h) => [view([0, h, 297], 6)], { ground: bank });
  assert.equal(picked.clearance.clear, true);
  assert.equal(picked.choice, 9, 'the lowest height that sees over the bank');
});

test('leaves across the lens fail the lens clearance even outside the middle', () => {
  const leaves = { x: 0.5, z: 197.5, bottom: 1.8, top: 3, radius: 0.4, opacity: 0.8 },
    c = sightClearance(view([0, 1.7, 200], 40), { ground: flat, occluders: [leaves] });
  assert.ok(c.lens < 4, `lens ${c.lens}`);
  assert.equal(c.clear, false);
});

test('a bare crown hides part, what stands inside the subject is the subject, buried cylinders hide nothing', () => {
  const crown = { x: 0, z: 100, bottom: 0, top: 30, radius: 15, opacity: 0.4 };
  const c = sightClearance(view(), { occluders: [crown] });
  assert.ok(Math.abs(c.subject - 0.6) < 1e-9, `subject ${c.subject}`);
  assert.equal(sightClearance(view(), { occluders: [{ ...crown, z: 0, radius: 9, opacity: 1 }] }).subject, 1);
  const buried = { x: 0, z: 190, bottom: -20, top: -10, radius: 1 };
  assert.equal(sightClearance(view(), { ground: flat, occluders: [buried] }).lens, Infinity);
});

test('a turn is taken before a lift, and the least bad choice answers when none is clear', () => {
  const occluders = [{ x: 0, z: 190, bottom: 0, top: 40, radius: 1 }],
    choices = [
      { x: 0, h: 1.7 },
      { x: 25, h: 1.7 },
      { x: 25, h: 20 },
    ],
    views = ({ x, h }) => [view([x, h, 200])];
  assert.deepEqual(clearestShot(choices, views, { occluders }).choice, choices[1]);
  const wall = { x: 0, z: 100, bottom: -100, top: 500, radius: 99 },
    none = clearestShot(choices, views, { occluders: [wall] });
  assert.equal(none.clearance.clear, false);
  assert.ok(none.choice);
});

test('bad input throws a RangeError with a help link', () => {
  const coded = (e) => e instanceof RangeError && /errors#camera-clearance/.test(e.message);
  assert.throws(() => sightClearance({ position: [0, 5, 0], target: [0, 0, 0], fov: 30 }), coded);
  assert.throws(() => sightClearance(view([0, 2, 100], 180)), coded);
  assert.throws(() => sightClearance(view(), { occluders: [{ x: 0, z: 0, bottom: 1, top: 0, radius: 1 }] }), coded);
  assert.throws(() => clearestShot([], () => [view()]), coded);
});

test('a subject that slides out of frame part way through fails the moving shot (Last Train, 2026-12-01)', () => {
  // A pan that leaves its subject: the train 40 m off, the camera turning 30 degrees away over the shot.
  const views = [0, 15, 30].map((deg) => {
    const a = (deg * Math.PI) / 180;
    return {
      position: [0, 2, 40],
      target: [40 * Math.sin(a), 2, 40 - 40 * Math.cos(a)],
      fov: 30,
      subject: { centre: [0, 0, 0], width: 6, height: 4 },
    };
  });
  const shot = shotClearance(views, { ground: () => 0 }, { onScreen: 0.6 });
  assert.equal(shot.views[0].onScreen, 1);
  assert.equal(shot.worst.onScreen, 0);
  assert.equal(shot.worstAt, 2);
  assert.equal(shot.clear, false);
  assert.equal(shotClearance(views.slice(0, 1), { ground: () => 0 }, { onScreen: 0.6 }).clear, true);
  assert.equal(shotClearance(views, { ground: () => 0 }).clear, true, 'not checked by default');
});

test('a lens under the ground or barely over it, and a tilted horizon, fail the view', () => {
  const ground = { ground: () => 0 };
  const low = sightClearance({ position: [0, 0.1, 50], target: [0, 1, 0], fov: 30 }, ground);
  assert.ok(Math.abs(low.height - 0.1) < 1e-9);
  assert.equal(low.clear, false);
  assert.equal(sightClearance({ position: [0, 1.6, 50], target: [0, 1, 0], fov: 30 }, ground).clear, true);
  const rolled = sightClearance(
    { position: [0, 1.6, 50], target: [0, 1, 0], fov: 30, up: [Math.sin(0.1), Math.cos(0.1), 0] },
    ground,
  );
  assert.ok(Math.abs(rolled.tilt - (0.1 * 180) / Math.PI) < 0.05, `${rolled.tilt}`);
  assert.equal(rolled.clear, false);
  assert.equal(sightClearance({ position: [0, 1.6, 50], target: [0, 1, 0], fov: 30, up: [0, 1, 0] }, ground).tilt, 0);
});

test('sightCorridor runs from the lens to the near side of the subject, as wide as it', () => {
  const corridor = sightCorridor({
    position: [0, 2, 80],
    target: [0, 2, 0],
    fov: 30,
    subject: { centre: [0, 0, 0], width: 10, height: 4 },
  });
  assert.deepEqual(corridor, {
    points: [
      [0, 80],
      [0, 5],
    ],
    width: 10,
  });
  assert.equal(sightCorridor({ position: [3, 2, 0], target: [0, 1, 0], fov: 30 }).width, 2);
});

test('a catenary mast by the lens and a wire across the frame are seen as thin occluders (Last Train B3, 2026-12-01)', () => {
  const view = { position: [0, 2, 0], target: [0, 1, -30], fov: 50 };
  // A mast 0.15 m thick standing 2 m in front of the lens, from the ground to 7 m.
  const mast = { a: [0.3, 0, -2], b: [0.3, 7, -2], radius: 0.15 };
  const masted = sightClearance(view, { ground: () => 0, thin: [mast] });
  assert.ok(Math.abs(masted.lens - 1.85) < 0.1, `lens ${masted.lens}`);
  assert.equal(masted.clear, false);
  // A level wire across the view 20 m off hides a sliver of the subject, and nothing near the lens.
  const wired = sightClearance(
    { ...view, subject: { centre: [0, 0, -30], width: 10, height: 4 } },
    {
      ground: () => 0,
      thin: [{ a: [-20, 1.2, -20], b: [20, 1.2, -20], radius: 0.05 }],
    },
  );
  assert.equal(wired.lens, Infinity);
  assert.equal(sightClearance(view, { ground: () => 0 }).clear, true);
  assert.throws(() => sightClearance(view, { thin: [{ a: [0, 0, 0], b: [0, 1, 0], radius: 0 }] }), RangeError);
});

test('frameTone: a frame whose lower third is a dark mass fails; a lit one passes (Last Train B3, 2026-12-01)', () => {
  const frame = (fill) => {
    const width = 30,
      height = 30,
      data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) data.set([...fill(x, y), 255], (y * width + x) * 4);
    return { width, height, data };
  };
  // Sky over a gorge, the lower third a near-black wall.
  const heavy = frameTone(frame((x, y) => (y >= 20 ? [12, 12, 14] : [170, 180, 190])));
  assert.ok(Math.abs(heavy.lowerDark - 1) < 1e-9 && Math.abs(heavy.dark - 1 / 3) < 1e-9);
  assert.equal(heavy.clear, false);
  const lit = frameTone(frame((x, y) => (y >= 20 ? [110, 100, 90] : [170, 180, 190])));
  assert.equal(lit.lowerDark, 0);
  assert.equal(lit.clear, true);
  assert.throws(() => frameTone({ width: 2, height: 2, data: new Uint8Array(3) }), RangeError);
});

test('thinFromMesh: a wire ribbon becomes capsules along it; a broad panel gives none', () => {
  const wire = thinFromMesh([0, 6, 0, 20, 6, 0, 20, 6.02, 0, 0, 6.02, 0], [0, 1, 2, 0, 2, 3]);
  assert.equal(wire.length, 2);
  assert.ok(wire.every((c) => c.radius > 0 && c.radius <= 0.02));
  const panel = thinFromMesh([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0], [0, 1, 2, 0, 2, 3]);
  assert.equal(panel.length, 0);
  // The wire hides a sightline across it.
  const seen = sightClearance(
    {
      position: [10, 6.01, 5],
      target: [10, 6.01, -5],
      fov: 20,
      subject: { centre: [10, 5.5, -5], width: 0.2, height: 1 },
    },
    { thin: wire },
  );
  assert.ok(seen.subject < 1);
});

test('a wire passing 3 m from the lens is seen past, not counted as covering it; a mast at the same distance is', () => {
  const view = { position: [0, 2, 0], target: [0, 2, -30], fov: 50 };
  const wire = { a: [-10, 2.5, -3], b: [10, 2.5, -3], radius: 0.01 };
  assert.equal(sightClearance(view, { thin: [wire] }).lens, Infinity);
  assert.ok(sightClearance(view, { thin: [{ a: [0.2, 0, -3], b: [0.2, 6, -3], radius: 0.15 }] }).lens < 3);
});

test("frameTone judges by the shot's lighting intent: a night storm reads under night and fails under day", () => {
  const W = 60,
    H = 40;
  const frame = (fill) => {
    const data = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set([...fill(x, y), 255], (y * W + x) * 4);
    return { width: W, height: H, data };
  };
  // A night storm: sea and sky near black, the ship in the middle picked out by its deck lights and spray.
  const storm = frame((x, y) => {
    const ship = x > 18 && x < 42 && y > 14 && y < 26;
    if (ship) return (x + y) % 5 === 0 ? [230, 220, 180] : [40, 42, 48];
    return [6, 7, 9];
  });
  const atNight = frameTone(storm, { intent: 'storm-night' });
  assert.deepEqual(atNight.faults, []);
  assert.equal(frameTone(storm, { intent: 'night' }).clear, true);
  const byDay = frameTone(storm);
  assert.equal(byDay.clear, false);
  assert.ok(byDay.faults.some((f) => f.startsWith('exposure')));
  // The same night with the ship gone into the black: it fails under night as well.
  const lost = frame(() => [5, 6, 8]);
  const gone = frameTone(lost, { intent: 'night' });
  assert.ok(
    gone.faults.some((f) => f.startsWith('subject')),
    gone.faults.join('; '),
  );
  // A deck light that should be on but renders dark.
  assert.ok(
    frameTone(storm, { intent: 'storm-night', lights: [[0, 0, 0.2, 0.2]] }).faults.some((f) => f.startsWith('light 0')),
  );
  // An underexposed day: the railway at a fifth of its light fails its exposure.
  const day = (k) =>
    frame((x, y) => (y < 15 ? [170, 180, 190] : [((x * 7) % 90) + 60, 100, 80]).map((v) => Math.round(v * k)));
  assert.equal(frameTone(day(1)).clear, true, frameTone(day(1)).faults.join('; '));
  assert.ok(frameTone(day(0.2)).faults.some((f) => f.startsWith('exposure')));
  assert.throws(() => frameTone(storm, { intent: 'moonlight' }), RangeError);
});

test('treeOccluders: each planted tree a solid stem and a see-through crown, near ones only', async () => {
  const { treeOccluders } = await import('../dist/clearance.js');
  const at = (x, z, s = 1) => [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, 0, z, 1];
  const trees = treeOccluders(
    [...at(5, -3), ...at(500, 0, 2)],
    { top: 20, crown: 6, spread: 3 },
    { centre: [0, 0], radius: 100 },
  );
  assert.equal(trees.length, 2);
  assert.equal(trees[0].opacity, undefined);
  assert.equal(trees[1].opacity, 0.85);
  assert.ok(Math.abs(trees[1].bottom - 6) < 1e-9 && Math.abs(trees[1].top - 20) < 1e-9);
  assert.throws(() => treeOccluders([1, 2, 3], { top: 20, crown: 6, spread: 3 }), RangeError);
});
