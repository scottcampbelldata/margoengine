// The rail class generator: one code path builds a coach, a baggage car, a caboose and a boxcar from their specs,
// each with a margo-rail-spec v2 that readRailSpec accepts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readRailSpec } from '@margoengine/physics/rail';
import { buildVehicle } from '../dist/kit.js';
import { RUNNING_BOARD, WALK_SECTION, railBody, solveRhythm } from '../dist/rail.js';
import { testParts } from './fixtures/test-caboose.js';

const spec = (id) => JSON.parse(readFileSync(new URL(`../specs/rail/${id}.vehicle.json`, import.meta.url), 'utf8'));
const made = testParts();
// The library part ids the specs name, stood in for by the fixture's made-up parts.
const alias = { arch_bar_truck: 'arch-bar-truck', grab_iron: 'grab-iron', step_set: 'step', stove_chimney_jack: 'smokejack' };
const parts = (id) => made(alias[id] ?? (id in alias ? undefined : 'rivet'));
const font = readFileSync(new URL('../../text/tests/fixtures/fonts/SourceSans3-Regular.ttf', import.meta.url));

test('solveRhythm shares the length between piers and refuses what does not fit', () => {
  const o = solveRhythm('pier 3x{window pier}', 10, { window: 1 });
  assert.equal(o.length, 3);
  assert.ok(Math.abs(o[0].x0 - (-5 + 1.75)) < 1e-9 && Math.abs(o[2].x1 - (5 - 1.75)) < 1e-9, 'piers of (10 - 3) / 4 m');
  assert.throws(() => solveRhythm('pier 12x{window pier}', 10, { window: 1 }), /needs 12\.000 m of openings/);
  assert.throws(() => solveRhythm('pier door pier', 10, {}), /no doorWidth/);
  assert.throws(() => solveRhythm('pier wall pier', 10, {}), /does not parse at "wall pier"/);
});

for (const id of ['oldwest-coach', 'oldwest-baggage', 'oldwest-caboose', 'oldwest-boxcar'])
  test(`${id} builds from its spec with a rail spec readRailSpec accepts`, () => {
    const s = spec(id);
    const body = railBody(s);
    const rail = readRailSpec(body.spec);
    const car = rail.car(id);
    assert.equal(car.bogies.length, 2);
    assert.equal(car.bogies[0].at, s.dims.truckCentres.value / 2);
    const tare = s.dims.tareMass.value;
    assert.ok(Math.abs(car.mass + 2 * (car.bogies[0].mass + 2 * car.bogies[0].axles[0].mass) - tare) < 1e-6, 'body, trucks and wheelsets sum to the tare');
    const built = buildVehicle(s, { body, parts, font });
    assert.ok(built.report.triangles[0] > built.report.triangles[1], 'the boarded LOD0 has more triangles than LOD1');
    assert.ok(built.files[`${id}.spec.json`], 'the rail spec is written with the asset');
    // Every assumed value keeps its reasoning; every measured one its source.
    for (const v of Object.values(rail.file.vehicles[id].values)) assert.ok(v.kind === 'assumed' ? v.assumed : v.source || v.from);
  });

test('a second spec gives a second vehicle with no code change', () => {
  const coach = spec('oldwest-coach');
  const short = structuredClone(coach);
  short.id = 'oldwest-coach-short';
  short.dims.bodyLength = { value: 12.2, unit: 'm', kind: 'assumed', assumed: 'a 40 ft branch-line coach' };
  short.dims.truckCentres = { value: 8.0, unit: 'm', kind: 'assumed', assumed: 'trucks 2.1 m in from each end sill' };
  short.body = { ...coach.body, rhythm: 'pier 12x{window pier}', roof: 'arch' };
  const a = railBody(coach),
    b = railBody(short);
  assert.equal(a.report.openings.length, 15);
  assert.equal(b.report.openings.length, 12);
  assert.ok(b.report.openings.at(-1).x1 < a.report.openings.at(-1).x1);
  assert.deepEqual(readRailSpec(b.spec).car('oldwest-coach-short').bogies.map((k) => k.at), [4, -4]);
  const { windowWidth, ...noWidth } = coach.dims;
  assert.ok(windowWidth);
  assert.throws(() => railBody({ ...coach, dims: noWidth }), /needs dims\.windowWidth/);
  assert.throws(() => railBody({ ...coach, body: { ...coach.body, roof: 'dome' } }), /roof must be arch, monitor or gable/);
});

/** The nearest distance along ray (o, d) to any triangle of the body's LOD0 pieces (Moller and Trumbore, 1997). */
function cast(body, o, d) {
  let best = Infinity;
  for (const p of body.pieces) {
    const { positions: P, indices: I } = p.geometry;
    for (let k = 0; k < I.length; k += 3) {
      const v = (j) => [P[I[k + j] * 3], P[I[k + j] * 3 + 1], P[I[k + j] * 3 + 2]];
      const a = v(0),
        e1 = v(1).map((x, c) => x - a[c]),
        e2 = v(2).map((x, c) => x - a[c]);
      const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
      const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
      if (Math.abs(det) < 1e-12) continue;
      const s = o.map((x, c) => x - a[c]),
        u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) / det;
      if (u < 0 || u > 1) continue;
      const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
      const w = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) / det;
      if (w < 0 || u + w > 1) continue;
      const t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) / det;
      if (t >= 0) best = Math.min(best, t);
    }
  }
  return best;
}

for (const id of ['oldwest-coach', 'oldwest-baggage', 'oldwest-caboose', 'oldwest-boxcar'])
  test(`${id}: its grab sockets lie on one face of the side wall, and its roof bears on the wall at every level (KB-RAILBODY-SOCKETS1)`, () => {
    const body = railBody(spec(id)),
      W = spec(id).dims.bodyWidth.value / 2;
    for (const name of ['grab_front', 'grab_rear']) {
      const [x, y, z] = body.sockets[name].at;
      assert.equal(z, W, `${name} on the wall's face`);
      // Both feet of a grab iron (up to 0.25 m either side) land on the same face as the socket: no corner post, belt
      // rail or window between them.
      for (const dx of [-0.25, 0, 0.25]) assert.ok(Math.abs(cast(body, [x + dx, y, z + 0.2], [0, 0, -1]) - 0.2) < 1e-9, `${name} at ${dx}`);
    }
    // The lower levels' roof has an edge on the wall's face at the eaves, so it bears on the wall there.
    const eaves = spec(id).dims.eavesHeight.value,
      roof = body.pieces.find((p) => p.name === 'roof').lods[0].positions;
    let lip = 0;
    for (let k = 0; k < roof.length; k += 3)
      if (Math.abs(Math.abs(roof[k + 2]) - W) < 1e-9 && Math.abs(roof[k + 1] - eaves) < 1e-9) lip++;
    assert.ok(lip >= 4, `the roof's level edge meets the wall on both sides (${lip} vertices)`);
  });

test('oldwest-boxcar: the roof walk end section bears on the running board and ends flush with it (KB-RAILBODY-ROOFWALK1)', () => {
  const body = railBody(spec('oldwest-boxcar')),
    [x, y, z] = body.sockets.roof_walk.at,
    L = spec('oldwest-boxcar').dims.bodyLength.value / 2;
  assert.equal(z, 0);
  // The section (WALK_SECTION long, its saddles at 0.314 m, inside RUNNING_BOARD / 2) stands on the board top everywhere.
  assert.ok(RUNNING_BOARD / 2 >= 0.314);
  for (const dx of [-WALK_SECTION / 2, 0, WALK_SECTION / 2 - 0.01])
    for (const dz of [-0.314, 0, 0.314])
      assert.ok(Math.abs(cast(body, [x + dx, y + 0.1, dz], [0, -1, 0]) - 0.1) < 1e-9, `board under ${dx}, ${dz}`);
  // Its far end is the board's end, past the end of the car, so the ladder it carries drops clear of the end wall.
  assert.ok(Math.abs(x + WALK_SECTION / 2 - (L + 0.05)) < 1e-9);
});
