// The Fauld explosion as physics on film time (scenes/fauld-explosion.ts over FIRE-05, FIRE-04 and FIRE-03): nothing
// before the store goes off; then its rock flies and lands on the ground, its blast reaches a camera at the speed the law
// gives and shakes it, and its column rises as the drawn one does; any film second is the same reached in any order.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Cutscene } from '@margoengine/cutscene';
import { mixCutsceneAudio } from '@margoengine/cutscene/render';
import { craterSize, CRATER_GROUNDS } from '@margoengine/physics/crater';
import { BlastCloud } from '@margoengine/weather/eruption';
import {
  chargeEnergy,
  energyBudget,
  FIREBALL_TEMPERATURE,
  fireball,
  tntEquivalent,
} from '@margoengine/physics/explosive';
import { FAULD_BLASTS, FAULD_MICROPHONE, FAULD_STORE, fauldExplosion } from '../dist/fauld-blast.js';

/** Fields falling gently to the east, 2 m in 100. */
const height = (x) => 90 - 0.02 * x;
const late = FAULD_BLASTS.map((b) => ({ ...b, at: b.at + 2 }));
const camera = [2000, height(2000) + 1.5, 0];

test("the store's charges throw their rock, send their blast to a camera 2 km off and lift the column", async () => {
  const boom = await fauldExplosion({ height, blasts: late, pieces: 300 });
  boom.seek(1.5);
  assert.equal(boom.rocks().length, 0, 'nothing before the store goes off');
  assert.ok(boom.column().every((c) => !c.rising));
  assert.equal(boom.pressure(camera), 0);
  // The rock flies, and by a minute it has all come down on the ground, out past the crater.
  boom.seek(6);
  assert.ok(
    boom.rocks().some((r) => !r.landed && r.position[1] > height(r.position[0]) + 50),
    'rock in the air',
  );
  boom.seek(60);
  const rocks = boom.rocks();
  assert.equal(rocks.length, 300);
  assert.ok(
    rocks.every((r) => r.landed && Math.abs(r.position[1] - height(r.position[0])) < 3),
    'all down on the ground',
  );
  assert.ok(Math.max(...rocks.map((r) => Math.hypot(r.position[0], r.position[2]))) > 300);
  // The blast: nothing at the camera before its shock arrives, then its overpressure, and the camera shakes on its mount.
  const sound = boom.sound(camera, 2, 10, 2000);
  assert.equal(sound.length, 20000);
  const first = sound.findIndex((p) => p > 0);
  assert.ok(first > 0 && sound[first - 1] === 0, 'silence, then the shock');
  assert.ok(Math.max(...sound) > 1000, `peak ${Math.max(...sound)} Pa`);
  const arrival = 2 + first / 2000;
  assert.deepEqual(boom.shake(camera, arrival - 0.01), [0, 0, 0]);
  const shaken = Math.hypot(...boom.shake(camera, arrival + 0.05));
  assert.ok(shaken > 0 && shaken < 0.05, `shake ${shaken} m`);
  // The column: each release's thermal rising past 1.5 km in two minutes.
  boom.seek(122);
  assert.ok(
    boom.column().every((c) => c.rising && c.top > 1500),
    boom
      .column()
      .map((c) => c.top)
      .join(', '),
  );
});

test('the drawn column rises as the physics plume does: within 10 % of its thermals from half a minute to four', async () => {
  const boom = await fauldExplosion({ height, blasts: FAULD_BLASTS, pieces: 2 });
  const shares = FAULD_BLASTS.map((b) => {
    const energy = chargeEnergy(b.tnt),
      budget = energyBudget(energy, FAULD_STORE.depth);
    return { air: budget.air / energy, radius: fireball(tntEquivalent(budget.air)).radius };
  });
  const drawn = new BlastCloud({
    sources: FAULD_BLASTS.map((b, i) => ({
      at: b.at,
      tnt: b.tnt,
      radius: shares[i].radius,
      position: [b.at_[0], height(b.at_[0]), b.at_[1]],
    })),
    altitude: 90,
    heatShare: shares[0].air,
    fireTemperature: FIREBALL_TEMPERATURE,
    entrainment: 0.25,
    addedMass: 0.5,
  });
  for (const t of [30, 60, 120, 240]) {
    boom.seek(t);
    drawn.seek(t);
    const tops = boom.column().map((c) => c.top),
      cap = Math.max(...drawn.thermals().map((c) => c.centre[1] + c.thickness));
    assert.ok(cap > 0.9 * Math.min(...tops) && cap < 1.1 * Math.max(...tops), `${t} s: drawn ${cap}, physics ${tops}`);
  }
});

test('the explosion at a film second is the same reached in any order', async () => {
  const a = await fauldExplosion({ height, blasts: FAULD_BLASTS, pieces: 40 }),
    b = await fauldExplosion({ height, blasts: FAULD_BLASTS, pieces: 40 });
  a.seek(25);
  a.seek(12);
  b.seek(12);
  assert.equal(a.world.hash(), b.world.hash());
  assert.ok(Math.abs(a.time - 12) < 1e-12);
  assert.throws(() => a.seek(-1), RangeError);
  await assert.rejects(fauldExplosion({ height, blasts: [] }), RangeError);
});

test("each landing throws up a puff the crater law sizes, and the blast records as the film's sound", async () => {
  const boom = await fauldExplosion({ height, blasts: late, pieces: 120 });
  boom.seek(1.5);
  assert.equal(boom.landings().length, 0);
  boom.seek(60);
  const landings = boom.landings();
  // Every piece that has come down has its first contact, after its charge went off, on the ground; its puff is the
  // ejecta blanket, 4 crater radii, of the crater its energy digs in wet soil.
  assert.equal(landings.length, boom.rocks().filter((r) => r.landed).length);
  for (const l of landings) {
    assert.ok(l.time >= 2 && l.time <= 60 && Math.abs(l.position[1] - height(l.position[0])) < 3);
    if (l.energy > 0)
      assert.ok(Math.abs(l.puff - 4 * craterSize(l.energy, 0, CRATER_GROUNDS.wetSoil).radius) < 1e-9 * l.puff);
  }
  // The sound: a microphone 2 km off records silence and then the shock, clipped at its full scale, and a cutscene's
  // audio track mixes it.
  const sound = boom.recording(camera, 2, 10, { sampleRate: 8000 });
  const data = sound.getChannelData(0);
  assert.equal(sound.length, 80000);
  assert.ok(data.every((v) => v >= -1 && v <= 1));
  const peak = Math.max(...data);
  assert.ok(peak > 0, 'it hears the blast');
  assert.equal(peak, Math.min(1, Math.max(...boom.sound(camera, 2, 10, 8000)) / FAULD_MICROPHONE.fullScale));
  const cutscene = new Cutscene({
    format: 'margo-cutscene',
    version: 1,
    duration: 10,
    tracks: [{ type: 'audio', id: 'blast', clips: [{ start: 0, duration: 10, sound: 'boom' }] }],
  });
  const mixed = mixCutsceneAudio(cutscene, { boom: sound }, { sampleRate: 8000, channels: 1 });
  assert.ok(Math.abs(mixed.peak - peak) < 1e-6, `mixed ${mixed.peak} against ${peak}`);
});
