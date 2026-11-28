import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { openBrowser } from '../../../scripts/browser.js';
import { decodePNG } from '../../../tests/support/png.js';

const { page, close, hardware } = await openBrowser({ startPath: '/tools/shot/blank.html', port: 'free' });
const compat = hardware.compat === true;
const backend = compat ? 'webgl2' : 'webgpu';
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

function changed(a, b) {
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    const distance = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    if (distance > 18) count++;
  }
  return count;
}

try {
  const settings = await page.evaluate(async (compat) => {
    const { mountGpuRigidSettlingFilm } = await import('/packages/physics/tests/gpu-rigid-settling-film.fixture.js');
    const fixture = await mountGpuRigidSettlingFilm(compat);
    window.rigidSettlingFilm = fixture;
    return {
      release: fixture.release,
      rate: fixture.rate,
      radius: fixture.radius,
      gravity: fixture.gravity,
      count: fixture.count,
    };
  }, compat);
  const { release, rate, radius, gravity, count } = settings;
  assert.equal(count, 648);
  const take = async (frame, options = {}) => {
    const { image: png, ...state } = await page.evaluate((request) => window.rigidSettlingFilm.at(request), {
      frame,
      ...options,
    });
    const image = Buffer.from(png, 'base64');
    const capture = await decodePNG(image);
    assert.deepEqual([capture.width, capture.height], [896, 504]);
    assert.ok(state.physical.finite && state.drawCalls > 0);
    assert.equal(state.physical.count, count);
    return { state, image, rgba: capture.data };
  };
  const before = await take(release - 1, { save: 'before-release' });
  const trigger = await take(release, { compare: 'before-release' });
  assert.deepEqual(trigger.rgba, before.rgba);
  const earlyTicks = 12;
  const fall = await take(release + earlyTicks);
  const checkpoint = await take(release + 72, { save: 'checkpoint' });
  const end = release + 96;
  const settled = await take(end, { save: 'settled' });
  const held = await take(end, { compare: 'settled' });
  assert.deepEqual(held.rgba, settled.rgba);

  await take(end + 3);
  const restored = await take(release + 72, { restore: 'checkpoint', compare: 'checkpoint' });
  assert.deepEqual(restored.rgba, checkpoint.rgba);
  const replay = await take(end, { compare: 'settled' });
  assert.deepEqual(replay.rgba, settled.rgba);
  const rewound = await take(release - 1, { restore: 'initial', compare: 'before-release' });
  assert.deepEqual(rewound.rgba, before.rgba);
  if (!compat) {
    const cpu = await take(end, { cpu: true, compare: 'settled' });
    assert.equal(cpu.state.candidateBackend, 'cpu');
    assert.deepEqual(cpu.rgba, settled.rgba);
  }

  const method = compat ? 'cpu' : 'webgpu';
  for (const shot of [fall, checkpoint, settled, replay]) assert.equal(shot.state.candidateBackend, method);
  const initial = before.state.physical;
  const airborne = fall.state.physical;
  const final = settled.state.physical;
  const t = earlyTicks / rate;
  const continuousDrop = (gravity * t ** 2) / 2;
  // At finite step size either rectangular velocity quadrature differs from free fall by g*t*dt/2.
  const integrationBound = (gravity * t) / (2 * rate) + 8 * 2 ** -23 * initial.maxHeight;
  const drop = initial.meanHeight - airborne.meanHeight;
  assert.ok(
    Math.abs(drop - continuousDrop) <= integrationBound,
    'Precontact fall must match gravity and the tick size.',
  );
  assert.ok(airborne.minHeight > radius && airborne.grounded === 0);
  assert.ok(Math.abs(airborne.specificKineticEnergy - (gravity * t) ** 2 / 2) < 2e-6);
  assert.ok(final.minHeight >= Math.fround(radius) - 2 ** -23 * radius);
  assert.equal(final.grounded, count);
  assert.ok(final.maxHeight < initial.minHeight);
  assert.ok(checkpoint.state.work.pairImpulses > 0 && checkpoint.state.work.planeImpulses > 0);
  assert.ok(final.specificKineticEnergy < airborne.specificKineticEnergy / 20);

  const moved = changed(before.rgba, fall.rgba);
  const deposited = changed(before.rgba, settled.rgba);
  const out = 'test-results/gpu-rigid-settling-film';
  await mkdir(out, { recursive: true });
  await Promise.all([
    writeFile(out + '/' + backend + '-held.png', before.image),
    writeFile(out + '/' + backend + '-settled.png', settled.image),
  ]);
  assert.ok(moved > 1000 && deposited > 1000, 'Accepted fall and settling must move visible grain coverage.');
  const closed = await page.evaluate(() => window.rigidSettlingFilm.dispose());
  assert.equal(closed.validation, null);
  assert.deepEqual([...errors, ...closed.errors], []);
  console.log(
    JSON.stringify({
      backend,
      candidates: method,
      count,
      drop,
      airborneEnergy: airborne.specificKineticEnergy,
      final,
      moved,
      deposited,
      snapshot: settled.state.snapshot,
      snapshotBytes: settled.state.snapshotBytes,
      work: settled.state.work,
    }),
  );
} finally {
  await close();
}
