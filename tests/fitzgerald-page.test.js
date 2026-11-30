// The Fitzgerald storm page (examples/fitzgerald/main.js), round 13 of the film's look (2026-11-30):
// - KB-FITZ-WAKECLOCK1: the page stepped ShipWakes' clock by film deltas from 0 (`advanceTime`), while each ship's path
//   reads that clock as the wave clock (film time plus SEA0), so the paths were read an hour before the shot and her
//   wake, waterline foam and turbulent trail were drawn where she had been, not under her. The page now seeks it.
// - KB-FITZ-LUXUNITS1: the sky lit the scene with its sun at 1 while her lamps are in candela and the moon in lux, so at
//   dusk the 2,500 cd deck lamps stood about 100,000 times too strong against the daylight (hard, blown pools on the
//   hatch covers, lamp-lit spray veils). The sky now lights in lux (`intensity: SUN_ILLUMINANCE`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../examples/fitzgerald/main.js', import.meta.url), 'utf8');

test('the Fitzgerald page seeks the wakes to the wave clock their paths read', () => {
  assert.match(page, /path: \(\(track\) => \(t\) => track\(t - SEA0\)\)/, 'her wake path reads the wave clock');
  assert.match(page, /wakes\.setTime\(T \+ SEA0\);/, 'the wakes are set to the wave clock at each frame');
  assert.doesNotMatch(page, /wakes\.advanceTime/, 'not stepped by film deltas from 0');
});

test('the Fitzgerald page lights its sky in lux, the units of its lamps and moon', () => {
  assert.match(page, /import \{ Sky, SUN_ILLUMINANCE \} from '@margoengine\/sky\/base';/);
  assert.match(page, /lighting: \{\s*intensity: SUN_ILLUMINANCE,/);
});
