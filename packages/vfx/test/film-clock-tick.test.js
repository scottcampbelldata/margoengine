// A VFX with a film clock and a `tick` hook: the hook runs once a 1/120 s tick at the tick's time, and that tick births
// where the hook put the emitter, so a moving emitter (a ship's bow) gives the same steps at 24 and 60 fps and after a
// seek (KB-WATER-SPLASHCADENCE1). Without the hook every tick of a frame births where the frame left the options.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VFX, VFX_TICK_RATE } from '../dist/base.js';
import { FilmClock } from '../../math/dist/clock.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const place = (t) => [10 * t, 1 + Math.sin(t), -3 * t];
function world(fps, hooked) {
  const clock = new FilmClock({ fps }),
    h = optionalGPU(),
    calls = [],
    options = { capacity: 4000, rate: 600, lifetime: [1, 2], clock, position: [0, 0, 0] };
  if (hooked)
    options.tick = (t) => {
      calls.push(t);
      options.position = place(t);
      options.rate = 300 + 100 * Math.round(t * 10);
    };
  const vfx = new VFX(options),
    steps = [];
  h.context.delta = 1 / fps;
  h.engine.stats = { drawCalls: 0 };
  h.engine.gpu.createCommandEncoder = () => ({ ...h.context.encoder, finish: () => ({}) });
  h.engine.use(vfx);
  const simulateStep = vfx['simulateStep'];
  vfx['simulateStep'] = function (c, tick) {
    simulateStep.call(this, c, tick);
    if (tick.delta > 0)
      steps.push({ time: tick.time, budget: tick.budget, here: Array.from(this.values.subarray(28, 31)) });
  };
  return { h, vfx, clock, steps, calls, options };
}
const run = (w, from, to) => {
  for (let frame = from; frame <= to; frame++) {
    w.clock.frame = frame;
    w.h.frame();
  }
  return w;
};

test('a tick hook places every tick where the emitter is at that tick, at 24 and 60 fps alike', () => {
  const a = run(world(24, true), 0, 48),
    b = run(world(60, true), 0, 120);
  assert.equal(a.steps.length, 2 * VFX_TICK_RATE);
  assert.deepEqual(a.steps, b.steps, 'the same ticks, births and places');
  for (const s of a.steps) {
    const want = Float32Array.from(place(s.time));
    assert.deepEqual(s.here, Array.from(want), `the place at ${s.time} s`);
  }
  assert.deepEqual(
    a.calls,
    a.steps.map((s) => s.time),
    'one call a tick, at its time',
  );
});

test('a seek back replays the hooked ticks as the first pass drew them', () => {
  const w = run(world(24, true), 0, 24),
    first = w.steps.map((s) => ({ ...s }));
  w.steps.length = 0;
  run(w, 0, 24);
  assert.deepEqual(w.steps, first, 'from the clock reset at frame 0, the same ticks');
});

test('without a hook the ticks of one frame birth where the frame left the emitter (the old behaviour, unchanged)', () => {
  const w = world(24, false);
  for (let frame = 0; frame <= 2; frame++) {
    w.options.position = place(frame / 24);
    w.clock.frame = frame;
    w.h.frame();
  }
  const frame2 = w.steps.filter((s) => s.time > 1 / 24 + 1e-9);
  assert.equal(frame2.length, 5);
  for (const s of frame2) assert.deepEqual(s.here, Array.from(Float32Array.from(place(2 / 24))));
});
