// The rail class generator: one code path builds a coach, a baggage car, a caboose and a boxcar from their specs,
// each with a margo-rail-spec v2 that readRailSpec accepts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readRailSpec } from '@margoengine/physics/rail';
import { buildVehicle } from '../dist/kit.js';
import { railBody, solveRhythm } from '../dist/rail.js';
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
