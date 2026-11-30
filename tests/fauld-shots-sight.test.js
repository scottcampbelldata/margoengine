// The Fauld shot cameras see their subjects: three first looked at a hedge tree trunk a few metres off a long lens
// (fr011), at nothing but grass over rising ground (fr031) and into leaves across the lens (fr139), and five long
// lenses 450 m off saw nothing from below the crater rim at any turn or lift (fr073, fr108, fr114, fr136, fr146,
// KB-SHOT-FAULDSIGHT1). The generator (tools/shot/fauld-shots.mjs) turns or lifts each camera, then steps it in towards
// the subject, until `sightClearance` passes, and stops on a row that never does; this holds the shot files to it over
// the recorded ground and plants (tools/shot/fauld-sight-fixture.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { sightClearance } from '../packages/cameras/dist/clearance.js';
import { plantCylinders } from '../tools/shot/fauld-sight.mjs';

const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const fixture = json('./fixtures/fauld-sight.json');
// The generator's limits: open ground shows the subject's foot; the wooded crater is seen through its trees.
const OPEN = { subject: 0.85 },
  WOODED = { subject: 0.2, near: 0.2, foreground: 0.25, centre: 0.15 };

function measure(shot, keys, { grid, occluders }, limits) {
  const { origin, along, half, step, columns, rows, heights } = grid;
  const ground = (x, z) => {
    const a = (x - origin[0]) * along[0] + (z - origin[1]) * along[1],
      s = -(x - origin[0]) * along[1] + (z - origin[1]) * along[0],
      u = Math.max(0, Math.min(columns - 1.001, (a + half) / step)),
      v = Math.max(0, Math.min(rows - 1.001, (s + half) / step)),
      i = Math.floor(u),
      j = Math.floor(v),
      at = (p, q) => heights[q * columns + p],
      low = at(i, j) + (at(i + 1, j) - at(i, j)) * (u - i),
      high = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * (u - i);
    return low + (high - low) * (v - j);
  };
  const [tx, , tz] = shot.shot.subject.target,
    height = { fr011: 25, fr031: 6, fr139: 6, fr073: 6, fr108: 6, fr114: 6, fr136: 6, fr146: 6 }[shot.shot.id.slice(6)];
  const lift = (p) => [p[0], p[1] + ground(p[0], p[2]), p[2]];
  return keys.map((k) =>
    sightClearance(
      {
        position: lift(k.position),
        target: lift(k.target),
        fov: k.fov,
        subject: { centre: [tx, ground(tx, tz), tz], width: shot.shot.subject.size, height },
      },
      {
        ground,
        occluders: occluders.map(([x, z, bottom, top, radius, opacity]) => ({ x, z, bottom, top, radius, opacity })),
      },
      limits,
    ),
  );
}

for (const [id, limits] of [
  ['fr011', OPEN],
  ['fr031', OPEN],
  ['fr139', WOODED],
  ['fr073', OPEN],
  ['fr108', OPEN],
  ['fr114', OPEN],
  ['fr136', WOODED],
  ['fr146', WOODED],
])
  test(`${id}: the blocked camera fails the sight check and the shot file's camera passes it`, () => {
    const shot = json(`../tools/shot/shots/fauld-${id}.json`),
      { blocked, now } = fixture[id];
    const old = measure(shot, blocked.keys, blocked, limits);
    assert.ok(
      old.some((c) => !c.clear),
      `the first camera passed: ${JSON.stringify(old)}`,
    );
    for (const c of measure(shot, shot.tracks[0].keys, now, limits)) assert.ok(c.clear, `${id}: ${JSON.stringify(c)}`);
  });

test('every Fauld countryside, crater and blast row is sight checked and sees its subject', () => {
  const report = json('../tools/shot/fauld-sight.json'),
    files = readdirSync(new URL('../tools/shot/shots/', import.meta.url)).flatMap(
      (f) => f.match(/^fauld-(fr\d+)\.json$/)?.[1] ?? [],
    ),
    known = readFileSync(new URL('../docs/known-bugs.md', import.meta.url), 'utf8');
  for (const id of Object.keys(report)) assert.ok(files.includes(id), `${id} has no shot file`);
  assert.ok(Object.keys(report).length >= 100, `${Object.keys(report).length} rows`);
  assert.deepEqual(
    Object.keys(report).filter((id) => !report[id].clear),
    [],
    'every camera has a clear sight of its subject',
  );
  // The five that stepped in from 450 m are still long-lens shots from well off, not close-ups.
  for (const id of ['fr073', 'fr108', 'fr114', 'fr136', 'fr146']) assert.ok(report[id].distance >= 150, id);
  assert.ok(known.includes('KB-SHOT-FAULDSIGHT1'));
});

// The library's oak, ash and birch trunks are seven-sided rings at 0 and about 2 m, so no vertex lies in the 0.3 to
// 1.5 m band the trunk is measured over; the trunk's radius was then undefined and no tree trunk blocked a sight line.
test('a low-poly trunk with no vertex 0.3 to 1.5 m up still gets its radius, from the rings round that band', () => {
  const positions = [];
  for (const [y, r] of [
    [0, 0.5],
    [2.1, 0.4],
  ])
    for (let k = 0; k < 7; k++)
      positions.push(r * Math.cos((k * 2 * Math.PI) / 7), y, r * Math.sin((k * 2 * Math.PI) / 7));
  // A crown, 6 m wide, 3 to 12 m up.
  for (let y = 3; y <= 12; y++) for (let k = 0; k < 8; k++) positions.push(3 * Math.cos(k), y, 3 * Math.sin(k));
  const [trunk, crown] = plantCylinders(positions, 0.35, false);
  assert.ok(trunk.radius >= 0.4 && trunk.radius <= 0.5, `trunk ${trunk.radius}`);
  assert.ok(crown.radius > 2.5, `crown ${crown.radius}`);
  assert.ok(Number.isFinite(trunk.top) && trunk.top > 0, `trunk top ${trunk.top}`);
});

test('regression: 1944 sight lines run over the dug crater, so a camera on its rim sees its floor (KB-SHOT-FAULDDIGSIGHT1)', async () => {
  // The sight tool checked 1944 cameras over the old crater model while the places draw fauldDig's crater, so cameras
  // placed in the dug bowl framed walls and pit sides they could not see. It now samples the dig's ground events.
  const { dugGround } = await import('../tools/shot/fauld-sight.mjs');
  const flat = { height: () => 100 },
    dug = await dugGround(flat),
    { center, radius } = dug.dig.event;
  assert.ok(
    100 - dug.height(center[0], center[1]) > 40,
    `the bowl is dug: floor at ${dug.height(center[0], center[1])} m`,
  );
  const at = (x, z, up) => [x, dug.height(x, z) + up, z],
    position = at(center[0] + 0.95 * radius, center[1], 2),
    floor = at(center[0] - 0.3 * radius, center[1], 0);
  const seen = sightClearance(
    { position, target: floor, fov: 30, subject: { centre: floor, width: 20, height: 2 } },
    { ground: dug.height },
    OPEN,
  );
  assert.ok(seen.clear, `the floor from the rim: ${JSON.stringify(seen)}`);
  // Under the old, undug ground the same floor point lay 40 m and more below the surface.
  assert.ok(floor[1] < flat.height() - 40);
  // The dig's covers clear plants in the bowl and leave the far fields planted.
  assert.equal(dug.cleared(center[0], center[1]), true);
  assert.equal(dug.cleared(center[0] + 1500, center[1] + 1500), false);
});
