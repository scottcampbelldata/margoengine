// KB-SHOT-SETTINGS1: renderOnce passed a shot's settings and the page's `shot.page.settings` hook into the page, but the
// frame step never called the hook, so a shot's per-package settings (docs/shots.md) never reached the scene. The step
// is now the exported shotStep, run here against a stand-in `globalThis.__margoShot`.
import test, { beforeEach, afterEach } from 'node:test';
// These driver unit tests use a stand-in page. Physical-frame tests exercise the actual world.
beforeEach(() => {
  globalThis.__margoCheckPhysicalFrame = () => 1;
});
afterEach(() => {
  delete globalThis.__margoCheckPhysicalFrame;
});
import assert from 'node:assert/strict';
import { shotStep } from '../tools/shot/render.mjs';

function standIn(calls) {
  const page = {
    engine: { camera: {} },
    settings: async (values, at) => calls.push(['settings', values, at]),
    apply: async (state, at) => calls.push(['apply', state, at]),
  };
  return {
    queued: 1,
    get: (name) =>
      name
        .split('.')
        .slice(1)
        .reduce((o, k) => o?.[k], page),
    frame: () => {
      calls.push(['frame']);
      return true;
    },
    settle: async () => {},
  };
}

const args = (sub) => ({
  subs: [sub],
  kept: null,
  engine: 'page.engine',
  apply: 'page.apply',
  settingsHook: 'page.settings',
  warmup: false,
});

test("shotStep writes the shot's settings through the page's settings hook before page.apply, every sub-frame", async () => {
  const calls = [];
  globalThis.__margoShot = standIn(calls);
  try {
    const camera = { position: [0, 2, 5], target: [0, 0, 0], fov: 40, up: [0, 1, 0] };
    await shotStep(
      args({ time: { ms: 16, seconds: 0.5 }, camera, state: { t: 1 }, settings: { weather: { rain: 0.4 } } }),
    );
    assert.deepEqual(
      calls.map((c) => c[0]),
      ['settings', 'apply', 'frame'],
    );
    assert.deepEqual(calls[0][1], { weather: { rain: 0.4 } });
    assert.equal(calls[0][2].time, 0.5);
  } finally {
    delete globalThis.__margoShot;
  }
});

test('shotStep calls no settings hook for a shot without settings, and names a hook that is not a page function', async () => {
  const calls = [];
  globalThis.__margoShot = standIn(calls);
  try {
    await shotStep(args({ time: { ms: 16, seconds: 0 }, camera: null, state: { t: 0 }, settings: null }));
    assert.deepEqual(
      calls.map((c) => c[0]),
      ['apply', 'frame'],
    );
    await assert.rejects(
      shotStep({
        ...args({ time: { ms: 16, seconds: 0 }, camera: null, state: null, settings: {} }),
        settingsHook: 'page.nope',
      }),
      /page\.nope is not a function in the page/,
    );
  } finally {
    delete globalThis.__margoShot;
  }
});

test("shotStep sets the shot's hour through the page's hour hook first, every sub-frame; a missing hook waits only in the warm-up", async () => {
  const calls = [];
  globalThis.__margoShot = standIn(calls);
  const get = globalThis.__margoShot.get;
  globalThis.__margoShot.get = (name) =>
    name === 'page.hour' ? async (hours, at) => calls.push(['hour', hours, at]) : get(name);
  try {
    const sub = { time: { ms: 16, seconds: 0.5 }, camera: null, state: { t: 1 }, settings: { weather: { rain: 0.4 } } };
    await shotStep({ ...args(sub), hourHook: 'page.hour', hour: 18.6 });
    assert.deepEqual(
      calls.map((c) => c[0]),
      ['hour', 'settings', 'apply', 'frame'],
    );
    assert.equal(calls[0][1], 18.6);
    assert.equal(calls[0][2].time, 0.5);
    // A shot with no hour leaves the page its own time of day.
    calls.length = 0;
    await shotStep({ ...args(sub), hourHook: 'page.hour' });
    assert.deepEqual(
      calls.map((c) => c[0]),
      ['settings', 'apply', 'frame'],
    );
    // A hook the page has not given yet: skipped while the page loads in the warm-up, an error after it.
    calls.length = 0;
    await shotStep({ ...args(sub), hourHook: 'page.later', hour: 23, warmup: true });
    assert.ok(!calls.some((c) => c[0] === 'hour'));
    await assert.rejects(
      shotStep({ ...args(sub), hourHook: 'page.later', hour: 23 }),
      /page\.later is not a function in the page; set shot\.page\.hour/,
    );
    // page.apply too (job e2b22740: examples/library-check gives it once its asset has loaded).
    calls.length = 0;
    await shotStep({ ...args(sub), apply: 'page.later', warmup: true });
    assert.deepEqual(
      calls.map((c) => c[0]),
      ['settings', 'frame'],
    );
    await assert.rejects(shotStep({ ...args(sub), apply: 'page.later' }), /page\.later is not a function in the page/);
  } finally {
    delete globalThis.__margoShot;
  }
});

test("shotStep calls the page's film hook with the sub-frame's exact time, after page.apply and before the frame", async () => {
  const calls = [];
  globalThis.__margoShot = standIn(calls);
  const page = { film: async (film, at) => calls.push(['film', film, at]) };
  const get = globalThis.__margoShot.get;
  globalThis.__margoShot.get = (name) => (name === 'page.film' ? page.film : get(name));
  try {
    const film = { frame: 48, offset: { num: 180, den: 2880 }, fps: { num: 24, den: 1 } };
    await shotStep({
      ...args({ time: { ms: 2000, seconds: 2.0026 }, state: { t: 1 }, settings: null, film }),
      filmHook: 'page.film',
    });
    assert.deepEqual(
      calls.map((c) => c[0]),
      ['apply', 'film', 'frame'],
    );
    assert.deepEqual(calls[1][1], film);
    // A shot with no film hook calls nothing for it.
    calls.length = 0;
    await shotStep(args({ time: { ms: 16, seconds: 0.5 }, state: { t: 1 }, settings: null, film }));
    assert.deepEqual(
      calls.map((c) => c[0]),
      ['apply', 'frame'],
    );
  } finally {
    delete globalThis.__margoShot;
  }
});

// KB-SHOT-SHUTTERMASK1: a kept frame of sub-frames over the shutter is their mean, but its masks were read once, after
// the last sub-frame, so ground the frame blurred with its neighbours sat inside the lit and shadow interiors T6 reads.
// Every sub-frame now adds into the masks, which resolve with the last.
test('shotStep hands every sub-frame of a kept frame to the masks, which resolve with the last', async () => {
  const calls = [],
    page = standIn(calls),
    masks = { hook: 'page.aovs', names: ['lit'], derived: [] };
  page.capture = async (canvas, { sub, subs }) => ({
    size: [4, 2],
    via: 'gpu',
    render: [4, 2],
    done: sub === subs - 1,
  });
  page.hash = async () => 'hash';
  page.masks = async (options) => {
    calls.push(['masks', options.sub, options.subs]);
    return options.sub === options.subs - 1 ? { lit: { mean: 0.5 } } : null;
  };
  globalThis.__margoShot = page;
  try {
    const subs = [0, 1, 2].map((k) => ({
      time: { ms: 16 + k, seconds: k / 100 },
      camera: null,
      state: null,
      settings: null,
    }));
    const result = await shotStep({ ...args(subs[0]), subs, kept: 0, capture: true, canvas: '#c', masks });
    assert.deepEqual(
      calls.filter((c) => c[0] === 'masks'),
      [
        ['masks', 0, 3],
        ['masks', 1, 3],
        ['masks', 2, 3],
      ],
    );
    assert.deepEqual(result.aovs, { lit: { mean: 0.5 } });
  } finally {
    delete globalThis.__margoShot;
  }
});
