// The Fauld explosion's wiring (scenes/fauld-explosion.ts): Fauld's numbers handed to the engine's detonation
// (`@margoengine/physics/detonation`, whose own tests check the event), its recording mixed into a cutscene's audio, and
// the drawn column rising as the physics column does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Cutscene } from '@margoengine/cutscene';
import { mixCutsceneAudio } from '@margoengine/cutscene/render';
import { CRATER_GROUNDS, detonation } from '@margoengine/physics/detonation';
import { BlastCloud } from '@margoengine/weather/eruption';
import {
  chargeEnergy,
  energyBudget,
  FIREBALL_TEMPERATURE,
  fireball,
  tntEquivalent,
} from '@margoengine/physics/explosive';
import { FAULD_BLASTS, FAULD_MICROPHONE, FAULD_ROCK, FAULD_STORE, fauldExplosion } from '../dist/fauld-blast.js';

/** Fields falling gently to the east, 2 m in 100. */
const height = (x) => 90 - 0.02 * x;
const late = FAULD_BLASTS.map((b) => ({ ...b, at: b.at + 2 }));
const camera = [2000, height(2000) + 1.5, 0];

test("the Fauld explosion is the engine's detonation of the store's releases, 35 m down in wet soft rock", async () => {
  const fauld = await fauldExplosion({ height, blasts: FAULD_BLASTS, pieces: 40 }),
    direct = await detonation({
      height,
      charges: FAULD_BLASTS.map((b) => ({ time: b.at, at: b.at_, tnt: b.tnt })),
      depth: FAULD_STORE.depth,
      ground: CRATER_GROUNDS.wetSoftRock,
      rock: 'limestone',
      rockMass: FAULD_ROCK,
      pieces: 40,
      name: 'fauld',
    });
  fauld.seek(12);
  direct.seek(12);
  assert.equal(fauld.world.hash(), direct.world.hash());
  assert.equal(fauld.charges.id, 'fauldStore', 'the solvers keep the scene ids its films were made with');
  // Rock is sized at the mudstone's density.
  fauld.seek(20);
  for (const r of fauld.rocks().slice(0, 5))
    assert.ok(Math.abs(r.size - Math.cbrt((6 * r.mass) / (Math.PI * 2480))) < 1e-9);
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

test("the blast records as the film's sound: a cutscene's audio track mixes it at the film microphone's full scale", async () => {
  const boom = await fauldExplosion({ height, blasts: late, pieces: 2 });
  const sound = boom.recording(camera, 2, 10, { sampleRate: 8000 });
  const peak = Math.max(...sound.getChannelData(0));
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
