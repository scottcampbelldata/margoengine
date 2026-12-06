// A ground burst as one physics event on film time (`@margoengine/physics/detonation` over FIRE-05, FIRE-04 and FIRE-03):
// nothing before the charges go off; then the rock flies and lands on the ground, the blast reaches a camera at the
// speed the law gives and shakes it, the column rises; each landing's puff is the crater law's; the blast records as
// sound; any film second is the same reached in any order; and out of range it is refused with a coded error.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CRATER_GROUNDS, craterSize } from '@margoengine/physics/crater';
import { detonation, STUDIO_MICROPHONE, TRIPOD_CAMERA } from '@margoengine/physics/detonation';

/** Fields falling gently to the east, 2 m in 100, over two charges 35 m down in wet soft rock, 1.6 s apart. */
const height = (x) => 90 - 0.02 * x;
const charges = [
  { time: 2, at: [-40, 10], tnt: 2.2e6 },
  { time: 3.6, at: [55, -15], tnt: 1.8e6 },
];
const buried = { height, charges, depth: 35, ground: CRATER_GROUNDS.wetSoftRock, name: 'test' };
const camera = [2000, height(2000) + 1.5, 0];
const refused = (error) => error?.name === 'MargoError' && error.message.includes('errors#explosives');

test('the charges throw their rock, send their blast to a camera 2 km off and lift the column', async () => {
  const boom = await detonation({ ...buried, pieces: 300 });
  boom.seek(1.5);
  assert.equal(boom.rocks().length, 0, 'nothing before the charges go off');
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
    'all down',
  );
  assert.ok(Math.max(...rocks.map((r) => Math.hypot(r.position[0], r.position[2]))) > 300);
  // A piece's size is the sphere of its mass at the rock's density (2,600 kg/m^3 by default).
  for (const r of rocks.slice(0, 10)) assert.ok(Math.abs(r.size - Math.cbrt((6 * r.mass) / (Math.PI * 2600))) < 1e-9);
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
  // A heavier camera on the same mount shakes less.
  const heavy = Math.hypot(...boom.shake(camera, arrival + 0.05, { ...TRIPOD_CAMERA, mass: 4 * TRIPOD_CAMERA.mass }));
  assert.ok(heavy < shaken, `${heavy} m against ${shaken} m`);
  // The column: each charge's thermal rising past 1.5 km in two minutes.
  boom.seek(122);
  assert.ok(
    boom.column().every((c) => c.rising && c.top > 1500),
    boom
      .column()
      .map((c) => c.top)
      .join(', '),
  );
});

test('the detonation at a film second is the same reached in any order', async () => {
  const a = await detonation({ ...buried, pieces: 40 }),
    b = await detonation({ ...buried, pieces: 40 });
  a.seek(25);
  a.seek(12);
  b.seek(12);
  assert.equal(a.world.hash(), b.world.hash());
  assert.ok(Math.abs(a.time - 12) < 1e-12);
  assert.equal(a.dustfall(), null, 'no sand without dust');
});

test("each landing throws up a puff the crater law sizes, and the blast records as a microphone's sound", async () => {
  const boom = await detonation({ ...buried, pieces: 120 });
  boom.seek(1.5);
  assert.equal(boom.landings().length, 0);
  boom.seek(60);
  const landings = boom.landings();
  // Every piece that has come down has its first contact, after its charge went off, on the ground; its puff is the
  // ejecta blanket, 4 crater radii, of the crater its energy digs in the landing ground (wet soil by default).
  assert.equal(landings.length, boom.rocks().filter((r) => r.landed).length);
  for (const l of landings) {
    assert.ok(l.time >= 2 && l.time <= 60 && Math.abs(l.position[1] - height(l.position[0])) < 3);
    if (l.energy > 0)
      assert.ok(Math.abs(l.puff - 4 * craterSize(l.energy, 0, CRATER_GROUNDS.wetSoil).radius) < 1e-9 * l.puff);
  }
  // The recording: silence and then the shock, the overpressure over the microphone's full scale, clipped there.
  const sound = boom.recording(camera, 2, 10, { sampleRate: 8000 });
  const data = sound.getChannelData(0);
  assert.equal(sound.length, 80000);
  assert.equal(sound.numberOfChannels, 1);
  assert.ok(data.every((v) => v >= -1 && v <= 1));
  const peak = Math.max(...data);
  assert.ok(peak > 0, 'it hears the blast');
  assert.equal(peak, Math.min(1, Math.max(...boom.sound(camera, 2, 10, 8000)) / STUDIO_MICROPHONE.fullScale));
  assert.throws(() => sound.getChannelData(1), refused);
  assert.throws(() => boom.recording(camera, 2, 1, { fullScale: 0 }), refused);
});

test('a detonation out of its range is refused with a coded error', async () => {
  for (const bad of [
    { ...buried, charges: [] },
    { ...buried, charges: [{ time: 0, at: [0, 0], tnt: 0 }] },
    { ...buried, charges: [{ time: -1, at: [0, 0], tnt: 1 }] },
    { ...buried, pieces: 1 },
    { ...buried, pieces: 2.5 },
    { ...buried, depth: -1 },
    { ...buried, rate: 0 },
    { ...buried, keyEvery: 0 },
    { ...buried, rockDensity: -1 },
    { ...buried, bed: { cells: 1, size: 100 } },
    { ...buried, height: undefined },
  ])
    await assert.rejects(detonation(bad), refused, JSON.stringify({ ...bad, height: typeof bad.height }));
  const boom = await detonation({ ...buried, pieces: 2 });
  assert.throws(() => boom.seek(-1), refused);
  assert.throws(() => boom.seek(Number.NaN), refused);
});
