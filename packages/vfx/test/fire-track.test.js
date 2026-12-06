// Fires on a film clock (fire-track.ts): a fire made when its flames rise, sized and stood on the ground every film
// second, put out when they go, so a seek in any order shows the fire that second has; and a burning bed's fire options.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bedFire, FireTrack } from '../dist/fire-track.js';
import { burningBed, INCENDIARY_4LB } from '../dist/flame.js';

const fake = (log) => (options) => {
  const fire = { length: options.flameLength, at: options.position, out: false };
  fire.setLength = (l) => (fire.length = l);
  fire.setPosition = (p) => (fire.at = p);
  fire.dispose = () => (fire.out = true);
  log.push(fire);
  return fire;
};

test('a tracked fire is made once, sized and moved after, out on a seek back, made again on a seek forward', () => {
  const log = [],
    track = new FireTrack(fake(log));
  const fire = track.step({ flameLength: 5, position: [0, 1, 0] });
  assert.equal(track.step({ flameLength: 7, position: [0, 4.7, 0] }), fire);
  assert.equal(fire.length, 7);
  // Regression (KB-SCENES-FAULDSTILLS1, fr057): a fire only sized stayed on the ground as it was when made, buried under
  // the thrown earth that fell after. It stands on the surface it is given each second.
  assert.deepEqual(fire.at, [0, 4.7, 0]);
  assert.equal(track.step(undefined), undefined);
  assert.ok(fire.out, 'a seek back before it caught puts it out');
  assert.equal(track.fire, undefined);
  const again = track.step({ flameLength: 3, position: [0, 1, 0] });
  assert.notEqual(again, fire);
  assert.equal(log.length, 2);
  track.dispose();
  assert.ok(again.out);
  assert.throws(() => track.step({ flameLength: 1, position: [0, 0, 0] }), /disposed/);
  assert.throws(() => new FireTrack().step(undefined), /function/);
  assert.throws(() => new FireTrack(fake([])).step({ flameLength: NaN, position: [0, 0, 0] }), /finite/);
});

test("a burning bed's fire: its flames over its diameter while it has any, its smoke grown since it caught", () => {
  // 20,000 4 lb incendiaries over 700 m^2, catching over 6 s.
  const bed = burningBed({ ...INCENDIARY_4LB, fuel: 20000 * INCENDIARY_4LB.itemMass, area: 700, spread: 6 });
  assert.equal(bedFire(bed, { position: [0, 90, 0], since: -1 }), undefined, 'nothing before it caught');
  assert.equal(
    bedFire(bed, { position: [0, 90, 0], since: bed.duration }),
    undefined,
    'out once the last piece burned',
  );
  const o = bedFire(bed, {
    position: [1, 90, 2],
    since: 300,
    wind: [3, -4],
    smokeColor: INCENDIARY_4LB.smoke,
    smokeSizes: 1 / 8,
  });
  assert.equal(o.flameLength, bed.flameLength(300));
  assert.ok(o.flameLength > 10 && o.flameLength < 16, `flames ${o.flameLength} m`);
  assert.deepEqual(o.position, [1, 90, 2]);
  assert.equal(o.width, bed.diameter);
  assert.equal(o.breadth, bed.diameter);
  assert.deepEqual(o.wind, [3, -4]);
  assert.deepEqual(o.smoke, { prewarm: 300, color: [...INCENDIARY_4LB.smoke], sizeRange: 1 / 8 });
  // Left out, the wind and the smoke's colour and sizes are the Fire's and Smoke's own.
  const plain = bedFire(bed, { position: [0, 0, 0], since: 300 });
  assert.equal(plain.wind, undefined);
  assert.deepEqual(plain.smoke, { prewarm: 300 });
  assert.throws(() => bedFire(bed, { position: [0, 0], since: 1 }), /finite/);
  // A track keeps it: made as the flames rise, gone as they die.
  const log = [],
    track = new FireTrack(fake(log));
  for (const since of [-1, 30, 300, bed.duration + 1, 300]) track.step(bedFire(bed, { position: [0, 0, 0], since }));
  assert.equal(log.length, 2, 'made at 30 s, out after the burn, made again on the seek back to 300 s');
  assert.ok(log[0].out && !log[1].out);
});
