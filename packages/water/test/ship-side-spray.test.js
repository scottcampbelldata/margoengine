// ShipSplash side impact spray (the Fitzgerald film's item 4, 2026-11-30): a wave face rising against her side throws a
// sheet up the side at Wagner's flat-impact jet speed (Wagner 1932; Zhao and Faltinsen 1993), where the incident sea's
// rise against the waterline passes 0.093 sqrt(g B). Before it ShipSplash threw spray only at the bow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ShipSplash, sideImpactThreshold, sideJetSpeed } from '../dist/ships.js';

const HULL = { length: 222, beam: 22.9, draft: 8.2, entrance: 30 },
  DT = 1 / 120;
const pose = (rotation) => ({
  hull: HULL,
  position: [0, 0, 0],
  heading: 90,
  pitch: 0,
  bow: { clearance: 1, relativeVelocity: 0 },
  ...(rotation && { rotation }),
});
const emitter = () => {
  const bursts = [];
  return { bursts, options: {}, burst: (count, spawn) => bursts.push({ count, spawn }) };
};
// The sea stands still until t = 1, then rises at 3 m/s on her starboard side (+Z) only.
const sea = (x, z, t) => (z > 0 && t > 1 ? 3 * (t - 1) : 0);

test('the sheet a face throws up her side follows Wagner: the rise on a level face, (pi / 2) tan(alpha) on a steep one', () => {
  assert.equal(sideJetSpeed(3, 0), 3, 'a level surface runs up at its own speed');
  assert.ok(Math.abs(sideJetSpeed(3, 1) - 3 * (Math.PI / 2)) < 1e-12, '45 degrees');
  assert.ok(Math.abs(sideJetSpeed(3, 100) - 3 * (Math.PI / 2) * Math.tan(Math.PI / 3)) < 1e-12, 'held at 60 degrees');
  assert.equal(sideJetSpeed(-2, 1), 0, 'a falling sea throws nothing');
  assert.ok(Math.abs(sideImpactThreshold(22.9) - 0.093 * Math.sqrt(9.81 * 22.9)) < 1e-12);
});

for (const rotation of [[0, 0, 0, 1], undefined])
  test(`a face rising against her starboard side bursts there once, up the side (${rotation ? 'rotation' : 'heading'})`, () => {
    const p = emitter(),
      splash = new ShipSplash({ hullAt: () => pose(rotation), particles: p, sea, sideStations: 12 });
    const th = sideImpactThreshold(HULL.beam),
      first = splash.tick(1 + DT);
    assert.equal(p.bursts.length, 12, 'one burst at each starboard station, none to port');
    const each = Math.round(300 * (9 / (th * th)));
    assert.equal(first.side, 12 * each);
    for (const { count, spawn } of p.bursts) {
      assert.equal(count, each);
      assert.ok(Math.abs(spawn.position[2] - HULL.beam / 2) < 1e-9, 'at the starboard waterline');
      assert.ok(spawn.velocity[1] >= 3 - 1e-9 && spawn.velocity[2] > 0, 'up the side and outboard');
      assert.ok(Math.abs(spawn.velocity[0]) < 1e-9);
    }
    p.bursts.length = 0;
    assert.equal(splash.tick(1 + 2 * DT).side, 0, 'the same rise does not burst again');
    assert.equal(splash.tick(0.5).side, 0, 'a still sea throws nothing');
    assert.equal(splash.tick(1 + DT).side, first.side, 'a pure function of the time: a seek throws the same');
  });

test('without a sea ShipSplash throws no side spray', () => {
  const p = emitter(),
    splash = new ShipSplash({ hullAt: () => pose([0, 0, 0, 1]), particles: p });
  assert.equal(splash.tick(1 + DT).side, 0);
  assert.equal(p.bursts.filter((b) => b.spawn).length, 0);
});
