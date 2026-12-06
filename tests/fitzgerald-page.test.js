// The Fitzgerald storm page (examples/fitzgerald/main.js), round 13 of the film's look (2026-11-30):
// - KB-FITZ-WAKECLOCK1: the page stepped ShipWakes' clock by film deltas from 0 (`advanceTime`), while each ship's path
//   reads that clock as the wave clock (film time plus SEA0), so the paths were read an hour before the shot and her
//   wake, waterline foam and turbulent trail were drawn where she had been, not under her. The wakes now read the
//   sea's own clock (ShipWakes `clock: 'surface'`, packages/water/test/ships.test.js).
// - KB-FITZ-LUXUNITS1: the sky lit the scene with its sun at 1 while her lamps are in candela and the moon in lux, so at
//   dusk the 2,500 cd deck lamps stood about 100,000 times too strong against the daylight (hard, blown pools on the
//   hatch covers, lamp-lit spray veils). The sky now lights in lux (`intensity: SUN_ILLUMINANCE`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../examples/fitzgerald/main.js', import.meta.url), 'utf8');

test('the Fitzgerald page reads the wakes on the wave clock their paths are written on', () => {
  assert.match(page, /path: \(\(track\) => \(t\) => track\(t - SEA0\)\)/, 'her wake path reads the wave clock');
  assert.match(page, /surface: water,\s*clock: 'surface',/, "the wakes read the water's clock");
  assert.match(page, /water\.setTime\(T \+ SEA0\);/, 'the water is set to the wave clock at each frame');
  assert.doesNotMatch(page, /wakes\.(advanceTime|setTime)/, 'no separate wake clock to drift');
});

test('the Fitzgerald page lights its sky in lux, the units of its lamps and moon', () => {
  assert.match(page, /import \{ Sky, SUN_ILLUMINANCE[, ][^}]*\} from '@margoengine\/sky\/base';/);
  assert.match(page, /lighting: \{\s*intensity: SUN_ILLUMINANCE,/);
});

// KB-FITZ-HANDED1 (round 14): course.js took +Z as north, a mirrored frame in the engine's right-handed Y-up world, so
// starboard() pointed at her port side (preview-ship-4 showed the red port sidelight to a camera "to starboard"), the
// sun stood in the wrong quarter and the seas came at her port quarter. North is -Z, as @margoengine/sky/astro has it.
import { forward, starboard, shipAngle } from '../examples/fitzgerald/course.js';
import { sunPosition } from '@margoengine/sky/astro';
import { degrees, compassDirection, compassRight, compassToAzimuth } from '@margoengine/sky/sun';

const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-12);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

test("the Fitzgerald course frame is the sky's: north -Z, east +X, the noon sun to the south", () => {
  assert.ok(near(forward(0), [0, 0, -1]), 'compass 0 is -Z, north');
  assert.ok(near(forward(90), [1, 0, 0]), 'compass 90 is +X, east');
  const noon = sunPosition(new Date('1975-11-10T17:40:00Z'), { latitude: degrees(47), longitude: degrees(-85.1) });
  assert.ok(noon.direction[2] > 0.5, 'the sun at local noon in November stands to the south, +Z');
});

test('starboard is her right hand: forward x up, and the engine ship angle turns her body the same way', () => {
  for (const h of [0, 39, 141, 225, 300]) {
    assert.ok(near(starboard(h), cross(forward(h), [0, 1, 0])), `starboard is forward x up at ${h}`);
    // ShipRide headingRotation: the body's bow (+X) turned to the engine angle a (0 toward +Z, 90 toward +X), its
    // starboard (+Z) a quarter turn on, by the yaw (a - 90) about +Y.
    const a = ((shipAngle(h) - 90) * Math.PI) / 180,
      yaw = (v) => [v[0] * Math.cos(a) + v[2] * Math.sin(a), v[1], -v[0] * Math.sin(a) + v[2] * Math.cos(a)];
    assert.ok(near(yaw([1, 0, 0]), forward(h)), `her bow runs along compass ${h}`);
    assert.ok(near(yaw([0, 0, 1]), starboard(h)), `her starboard side faces starboard at ${h}`);
  }
});

test("the course's compass helpers are the sky's, so the page cannot map a heading its own way", () => {
  assert.equal(forward, compassDirection);
  assert.equal(starboard, compassRight);
  assert.equal(shipAngle, compassToAzimuth);
});

test("the page takes the sun and moon in astro's frame, unturned, now that its course frame is the same", () => {
  assert.doesNotMatch(page, /-b\.direction\[2\]/, 'no z turned over');
  assert.match(page, /sun = sunPosition\(when, observer\),/);
});

// KB-FITZ-DUSKEV1 then KB-FITZ-DUSKWHITE1: dusk was first set by eye, then by a reading of the measured daylight table
// (about 480 lux) while the drawn scene lit level ground with about 7,800 lux, so every dusk frame stood white. Dusk is
// now metered on the drawn light by the package meter (sky/scenes ExposureMeter), DUSK_STOPS under, before any frame.
test('dusk is metered on the drawn scene light by the package meter, not a daylight table', () => {
  assert.doesNotMatch(page, /groundIlluminance|duskEv|duskLux/);
  assert.match(page, /const DUSK_STOPS = Number\(q\.get\('duskStops'\) \?\? -2\);/);
  assert.match(
    page,
    /isNight \? \{ compensation: NIGHT_COMPENSATION, nightVision: [^}]+\} : \{ compensation: DUSK_STOPS \}/,
  );
  assert.match(page, /const meter = q\.has\('ev'\)\s+\? null\s+: ExposureMeter\.attach\(/);
  assert.match(
    page,
    /await sky\.ready;\s+engine\.render\(\{ delta: 0 \}\);\s+const stops = await meter\.meter\(\);[\s\S]*window\.fitz = \{/,
  );
});

test('the night is metered from the light under the deck, two under, with no sky gain or hand-set nits', () => {
  assert.match(
    page,
    /isNight \? \{ compensation: NIGHT_COMPENSATION, nightVision: q\.has\('nits'\) \? undefined : nightVision \}/,
  );
  assert.match(page, /const meter = q\.has\('ev'\)\s+\? null/);
  assert.match(page, /luminance: Number\(q\.get\('nits'\) \?\? 1\)/);
  assert.doesNotMatch(page, /isNight \? 1\.5/);
  assert.doesNotMatch(page, /isNight \? -0\.6/);
  assert.doesNotMatch(page, /\?\? 0\.04\)/);
});

test('her spray reads the drawn sea at her sides on the ride clock', () => {
  assert.match(page, /sea: \(x, z, t\) => water\.sample\(x, z, t \+ sprayStart \+ SEA0\)\.height,/);
});
