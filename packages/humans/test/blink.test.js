// Blinking: the measured lid curve (0.10 s down, 0.21 s up, Casse et al. 2007), the measured rate (17 a minute,
// Bentivoglio et al. 1997), the face moving with the lid (brows, cheeks, lower lids, lashes), a clip's own weights kept
// underneath, the eyes' lid shading following the lid, and a schedule that is a pure function of time and seed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { blinkCurve, blinker } from '../dist/blink.js';

const near = (actual, expected, label) =>
  [actual]
    .flat()
    .forEach((v, k) =>
      assert.ok(Math.abs(v - [expected].flat()[k]) < 1e-4, `${label ?? ''} ${k}: ${v} against ${[expected].flat()[k]}`),
    );
const face = () => ({
  primitives: [
    { targetNames: ['eyeBlinkLeft', 'eyeBlinkRight', 'browDownLeft', 'jawOpen'], weights: new Float32Array(4) },
    { targetNames: ['Eye_Blink_L', 'Brow_Drop_L', 'Cheek_Raise_L', 'Eye_Squint_L'], weights: new Float32Array(4) },
  ],
});
// The first time, in steps of a millisecond, at which the lids are fully shut.
function shut(blink) {
  for (let t = 0; t < 30; t += 0.001) {
    blink.time = t;
    if (blink.closure > 0.9999) return t;
  }
  throw new Error('no blink within 30 s');
}

test('the lid closes in 0.10 s and opens in 0.21 s, fast down and slow to settle', () => {
  assert.equal(blinkCurve(0), 0);
  assert.equal(blinkCurve(0.1), 1);
  assert.equal(blinkCurve(0.31), 0);
  assert.ok(Math.abs(blinkCurve(0.05) - 0.5) < 1e-12);
  // Opening: half way up in time is a quarter shut (an ease out), and it never rises again.
  assert.ok(Math.abs(blinkCurve(0.1 + 0.105) - 0.25) < 1e-12);
  for (let t = 0.1; t < 0.31; t += 0.01) assert.ok(blinkCurve(t + 0.01) <= blinkCurve(t));
});

test('blinks come at the measured rate and at the same times on every run', () => {
  const a = blinker(face()),
    b = blinker(face());
  let count = 0,
    was = 0;
  for (let t = 0; t < 600; t += 0.01) {
    a.time = t;
    b.time = t;
    assert.equal(a.closure, b.closure);
    if (a.closure > 0.5 && was <= 0.5) count++;
    was = a.closure;
  }
  // 17 a minute over 10 minutes is 170; the log-normal gaps keep the mean.
  assert.ok(count > 145 && count < 195, `${count} blinks in 10 minutes`);
  const other = blinker(face(), { seed: 2 });
  assert.notEqual(shut(other), shut(blinker(face())), 'another seed blinks at other times');
});

test('a full blink shuts every lid target and moves brows, cheeks and lower lids a little, the jaw not at all', () => {
  const model = face(),
    blink = blinker(model);
  shut(blink);
  const [head, lashes] = model.primitives;
  near([...head.weights], [1, 1, 0.15, 0], 'face');
  near([...lashes.weights], [1, 0.15, 0.1, 0.15], 'lashes');
  assert.equal(head.weights[3], 0, 'the jaw is untouched');
  blink.brows = 0.4;
  blink.time = blink.time;
  near(head.weights[2], 0.4, 'brows');
  blink.time = 0;
  assert.deepEqual([...head.weights], [0, 0, 0, 0]);
});

test("a clip's own weights stay under the blink, which closes the rest of the way", () => {
  const model = face(),
    blink = blinker(model),
    t = shut(blink);
  const half = t - 0.05; // half shut on the way down
  blink.time = 0;
  model.primitives[0].weights[0] = 0.4; // a clip half closes the left lid
  blink.time = half;
  const c = blink.closure;
  assert.ok(c > 0.4 && c < 0.6);
  assert.ok(Math.abs(model.primitives[0].weights[0] - (0.4 + 0.6 * c)) < 1e-6);
  // The next frame without the clip writing keeps the clip's 0.4 as the base, not the blinked value.
  blink.time = half;
  assert.ok(Math.abs(model.primitives[0].weights[0] - (0.4 + 0.6 * c)) < 1e-6);
  blink.dispose();
  assert.equal(model.primitives[0].weights[0], Math.fround(0.4), 'dispose leaves the clip its own weight');
});

test("the eyes' lid shading follows the lid down to the lower margin, and only with lids that close", () => {
  const eye = { lidHeight: 0.375, lowerLidHeight: -0.45 },
    blink = blinker(face(), { eyes: [eye] });
  shut(blink);
  near(eye.lidHeight, -0.45, 'shut lid');
  blink.time = 0;
  assert.equal(eye.lidHeight, 0.375);
  blink.dispose();
  const still = { lidHeight: 0.375, lowerLidHeight: -0.45 },
    bare = blinker({ primitives: [{ targetNames: ['jawOpen'], weights: new Float32Array(1) }] }, { eyes: [still] });
  bare.blink();
  bare.time = 0.1;
  assert.equal(still.lidHeight, 0.375, 'no lid to close, no shading moves');
});

test('blink() starts one now, and the options are checked', () => {
  const blink = blinker(face(), { rate: 0.5 }); // one a two minutes: nothing scheduled soon
  blink.time = 1;
  blink.blink();
  blink.time = 1.1;
  near(blink.closure, 1, 'a blink asked for');
  for (const bad of [{ rate: 0 }, { rate: 200 }, { close: 0 }, { open: 3 }, { brows: 2 }, { seed: 1.5 }])
    assert.throws(() => blinker(face(), bad), RangeError);
  assert.throws(() => blinker(face(), { targets: { blink: 'eyeBlinkLeft' } }), TypeError);
  assert.throws(() => blinker({}), TypeError);
  assert.equal(blink.late, true, 'runs after the frame animation');
});

// Regression: the schedule was generated forward from 0 on every seek and kept, so `time = 1e15` ran for hours and a
// page left open kept a growing list. Now any time reads two blocks of 60 s at most.
test('any clock time costs two schedule blocks: a far seek returns at once and seeking back gives the same lids', {
  timeout: 10000,
}, () => {
  const blink = blinker(face()),
    fresh = blinker(face());
  for (const far of [1e15, 1e300, Number.MAX_VALUE]) {
    blink.time = far;
    assert.ok(blink.closure >= 0 && blink.closure <= 1, `closure at ${far}`);
  }
  for (const t of [30, 59.95, 60.05, 3600.2, 86400.1]) {
    blink.time = t;
    fresh.time = t;
    assert.equal(blink.closure, fresh.closure, `the same lids at ${t} s after a far seek`);
  }
  // A blink that starts just before a block's end is still seen after it: the closure over a boundary matches a fine
  // walk of the curve, rising and falling with no jump.
  let was = 0;
  for (let t = 50; t < 250; t += 0.002) {
    fresh.time = t;
    assert.ok(Math.abs(fresh.closure - was) < 0.1, `no jump at ${t.toFixed(3)} s`);
    was = fresh.closure;
  }
});

// Scott's CC old man (a Blender re-export) has no face morph targets: its only 30, all named "Target 0".."Target 29"
// (no extras.targetNames), sit on the overcoat. The blink did nothing and said nothing; `lids` now says so, and a file
// that lost only the names is driven by the loader's "Target i" names.
test('lids counts the lid targets found: 0 on a face without them, and nameless targets are reached as Target i', () => {
  assert.equal(blinker(face()).lids, 3, 'eyeBlinkLeft, eyeBlinkRight and Eye_Blink_L');
  const coat = { primitives: [{ targetNames: ['Target 0', 'Target 1'], weights: new Float32Array(2) }] };
  assert.equal(blinker(coat).lids, 0, 'no blink name: inert, and it says so');
  const named = blinker(coat, { targets: { blink: ['Target 1'] } });
  assert.equal(named.lids, 1);
  named.blink();
  named.time = 0.1;
  near(coat.primitives[0].weights[1], 1, 'Target 1 closes');
  assert.equal(coat.primitives[0].weights[0], 0);
});

// A Character Creator 5 HD head (the CC old man) names its body's expressions `CTRL_expressions_*` and has no
// `Eye_Blink_L` on the body: with the old defaults only his hair blinked and his eyes stayed open.
test('a Character Creator 5 HD head blinks through its CTRL_expressions_ controls', () => {
  const body = {
      targetNames: [
        'CTRL_expressions_eyeBlinkL',
        'CTRL_expressions_eyeBlinkR',
        'CTRL_expressions_browDownL',
        'CTRL_expressions_eyeCheekRaiseR',
        'CTRL_expressions_eyeSquintInnerL',
        'CTRL_expressions_jawOpen',
      ],
      weights: new Float32Array(6),
    },
    blink = blinker({ primitives: [body] });
  assert.equal(blink.lids, 2);
  shut(blink);
  near([...body.weights], [1, 1, 0.15, 0.1, 0.15, 0], 'body');
});
