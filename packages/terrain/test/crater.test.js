// The 'crater' ground event of `@margoengine/terrain/ground-change`: the heave dome's ballistic rise, the crater's
// paraboloid bowl, the McGetchin et al. (1973) ejecta blanket and its volume, and determinism over film time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GroundChange, resolveEvent } from '../dist/ground-change.js';

const grid = (size, resolution) => ({ size: [size, size], origin: [-size / 2, -size / 2], resolution });
const crater = { kind: 'crater', center: [0, 0], radius: 30, depth: 10, heave: 8, duration: 6, roughness: 0 };

test('the heave dome rises ballistically to its height at sqrt(2 H / g), then the crater opens', () => {
  const change = new GroundChange({ grid: grid(400, 200), events: [crater] }),
    T = Math.sqrt((2 * 8) / 9.80665);
  assert.equal(resolveEvent(crater, 0, 0).o.heaveTime, T);
  assert.equal(change.sample(0, 0, 0).change, 0, 'nothing before it starts');
  // h = H (1 - (1 - t / T)^2): the surface thrown up at sqrt(2 g H), slowing at g.
  for (const f of [0.25, 0.5, 1])
    assert.ok(Math.abs(change.sample(0, 0, f * T).change - 8 * (1 - (1 - f) ** 2)) < 1e-9, `dome at ${f} T`);
  assert.ok(change.sample(35, 0, T).change > 0, 'the dome is wider than the crater');
  assert.ok(Math.abs(change.sample(0, 0, T + 1e-9).change - 8) < 1e-6, 'the vent starts from the dome, no jump');
  assert.ok(Math.abs(change.sample(0, 0, T + 6).change + 10) < 1e-9, 'the bowl reaches its depth');
  assert.ok(Math.abs(change.sample(0, 0, T + 600).change + 10) < 1e-9, 'and stays');
});

test('the finished crater: a paraboloid bowl, a lip at the rim and an ejecta blanket thinning as (r / R)^-3', () => {
  const change = new GroundChange({ grid: grid(400, 200), events: [crater] }),
    end = 1000,
    rim = resolveEvent(crater, 0, 0).o.rim;
  // Lip height from the blanket's volume: 0.7 of the bowl's pi R^2 D / 2 over the blanket's 2 pi R^2 (0.8 - 0.096) / 0.992.
  assert.ok(Math.abs(rim - (0.7 * 10) / (4 * (0.704 / 0.992))) < 1e-12);
  assert.ok(Math.abs(change.sample(15, 0, end).change - -10 * 0.75) < 1e-9, 'bowl at half the radius');
  const at = (r) => change.sample(r, 0, end).change,
    want = (r) => (rim * ((r / 30) ** -3 - 1 / 125)) / (1 - 1 / 125);
  for (const r of [31, 45, 60, 90]) assert.ok(Math.abs(at(r) - want(r)) < 1e-9, `blanket at ${r} m`);
  assert.ok(at(60) < at(31) / 6, 'thins steeply away from the rim');
  assert.equal(at(151), 0, 'nothing past 5 R');
  assert.ok(change.sample(10, 0, end).soil > 0.9, 'fresh soil in the crater');
});

test('the ejecta blanket holds its share of the bowl volume', () => {
  const change = new GroundChange({ grid: grid(400, 800), events: [crater] });
  change.setTime(1000);
  change.update();
  const d = change.change,
    side = change.side,
    cell = (400 / (side - 1)) ** 2;
  let cut = 0,
    fill = 0;
  for (let k = 0; k < d.length; k++) {
    const i = k % side,
      j = Math.floor(k / side),
      r = Math.hypot(-200 + (i * 400) / (side - 1), -200 + (j * 400) / (side - 1));
    if (r > 30) fill += d[k] * cell;
    else cut += d[k] * cell;
  }
  const bowl = (Math.PI * 30 * 30 * 10) / 2;
  // Inside the rim: the bowl less the lip ramp; outside: 0.7 of the bowl.
  assert.ok(Math.abs(fill / (0.7 * bowl) - 1) < 0.03, `blanket ${fill.toFixed(0)} m^3 of ${(0.7 * bowl).toFixed(0)}`);
  assert.ok(cut < -0.85 * bowl, `bowl ${cut.toFixed(0)} m^3`);
});

test('the crater is a function of film time: any seek order gives the same ground', () => {
  const a = new GroundChange({ grid: grid(200, 100), events: [{ ...crater, roughness: 0.3, seed: 4 }] }),
    b = new GroundChange({ grid: grid(200, 100), events: [{ ...crater, roughness: 0.3, seed: 4 }] });
  for (const t of [0.5, 3, 9]) {
    a.setTime(t);
    a.update();
  }
  b.setTime(9);
  b.update();
  assert.deepEqual(Array.from(a.change), Array.from(b.change));
  assert.throws(() => new GroundChange({ grid: grid(100, 10), events: [{ kind: 'crater' }] }), RangeError);
  assert.throws(() => new GroundChange({ grid: grid(100, 10), events: [{ ...crater, domeSpread: 5 }] }), RangeError);
});

test("rays: the blanket follows each sector's share, read between sector centres, and keeps its volume", () => {
  const rays = [3, 1, 1, 1],
    change = new GroundChange({ grid: grid(400, 800), events: [{ ...crater, rays }] }),
    plain = new GroundChange({ grid: grid(400, 800), events: [crater] }),
    end = 1000;
  // Mean 1.5: +X (the first sector's centre) carries 3 / 1.5 = 2 of the plain blanket, +Z and -X 2/3; halfway, the mean.
  const at = (c, x, z) => c.sample(x, z, end).change;
  assert.ok(Math.abs(at(change, 45, 0) / at(plain, 45, 0) - 2) < 1e-9);
  assert.ok(Math.abs(at(change, 0, 45) / at(plain, 0, 45) - 2 / 3) < 1e-9);
  assert.ok(Math.abs(at(change, -45, 0) / at(plain, -45, 0) - 2 / 3) < 1e-9);
  const d = 45 / Math.SQRT2;
  assert.ok(Math.abs(at(change, d, d) / at(plain, d, d) - 4 / 3) < 1e-9, 'halfway from +X to +Z');
  // The bowl is untouched and the blanket's volume the same: the shares average 1 round the crater.
  assert.equal(at(change, 10, 3), at(plain, 10, 3));
  for (const c of [change, plain]) {
    c.setTime(end);
    c.update();
  }
  const sum = (a) => a.reduce((s, v) => s + Math.max(v, 0), 0);
  assert.ok(Math.abs(sum(change.change) / sum(plain.change) - 1) < 0.01);
  for (const bad of [[1, 1], [1, -1, 1], [0, 0, 0], 'rays'])
    assert.throws(() => new GroundChange({ grid: grid(100, 10), events: [{ ...crater, rays: bad }] }), RangeError);
});

test('pits: false leaves out the noise secondaries and changes nothing else', () => {
  const rough = { ...crater, roughness: 0.35, seed: 3 },
    a = new GroundChange({ grid: grid(400, 400), events: [rough] }),
    b = new GroundChange({ grid: grid(400, 400), events: [{ ...rough, pits: false }] }),
    c = new GroundChange({ grid: grid(400, 400), events: [{ ...rough, pits: true }] });
  for (const g of [a, b, c]) {
    g.setTime(1000);
    g.update();
  }
  assert.deepEqual(Array.from(c.change), Array.from(a.change), 'the default is true');
  let differ = 0,
    deeper = 0;
  for (let k = 0; k < a.change.length; k++)
    if (a.change[k] !== b.change[k]) {
      differ++;
      if (a.change[k] < b.change[k]) deeper++;
    }
  assert.ok(differ > 0 && deeper / differ > 0.5, 'the pits were there, mostly hollows');
  assert.throws(() => new GroundChange({ grid: grid(100, 10), events: [{ ...crater, pits: 1 }] }), RangeError);
});

test('craters: each small crater is the crater event without its dome, and the buckets find every one', () => {
  const one = { center: [3, -4], start: 2, radius: 6, depth: 2, duration: 0.7 },
    field = new GroundChange({ grid: grid(200, 200), events: [{ kind: 'craters', craters: [one] }] }),
    single = new GroundChange({
      grid: grid(200, 200),
      events: [
        {
          kind: 'crater',
          center: one.center,
          start: 2,
          duration: 0.7,
          radius: 6,
          depth: 2,
          heave: 0,
          ejecta: 0.8,
          roughness: 0,
        },
      ],
    });
  for (const [x, z] of [
    [3, -4],
    [6, -4],
    [9, -1],
    [20, 5],
    [40, -4],
  ])
    assert.ok(Math.abs(field.sample(x, z, 100).change - single.sample(x, z, 100).change) < 1e-9, `at ${x}, ${z}`);
  assert.equal(field.sample(3, -4, 2).change, 0, 'nothing before its start');
  // Thirty overlapping craters at their own times: the same ground as thirty crater events, at every grid point.
  let s = 7;
  const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296,
    many = Array.from({ length: 30 }, () => ({
      center: [rnd() * 120 - 60, rnd() * 120 - 60],
      start: rnd() * 5,
      radius: 1 + rnd() * 6,
      depth: 0.5 + rnd() * 2,
      duration: 0.2 + rnd(),
    })),
    a = new GroundChange({ grid: grid(200, 100), events: [{ kind: 'craters', craters: many }] }),
    b = new GroundChange({
      grid: grid(200, 100),
      // A crater event with no heave still waits its 0.001 s dome time before the bowl opens: start it that much sooner.
      events: many.map((c) => ({ kind: 'crater', ...c, start: c.start - 0.001, heave: 0, ejecta: 0.8, roughness: 0 })),
    });
  for (const t of [2.5, 100]) {
    a.setTime(t);
    a.update();
    b.setTime(t);
    b.update();
    let worst = 0;
    for (let k = 0; k < a.change.length; k++) worst = Math.max(worst, Math.abs(a.change[k] - b.change[k]));
    assert.ok(worst < 1e-5, `at ${t} s the fields differ by ${worst} m`);
  }
  for (const bad of [
    [],
    [{ center: [0, 0], start: 0, radius: 0, depth: 1 }],
    [{ center: [0], start: 0, radius: 1, depth: 1 }],
  ])
    assert.throws(
      () => new GroundChange({ grid: grid(100, 10), events: [{ kind: 'craters', craters: bad }] }),
      RangeError,
    );
});

test('blocks: false leaves out the noise blocks of cap rock and changes nothing else', () => {
  const rough = { ...crater, roughness: 0.35, seed: 3 },
    a = new GroundChange({ grid: grid(400, 400), events: [rough] }),
    b = new GroundChange({ grid: grid(400, 400), events: [{ ...rough, blocks: false }] }),
    c = new GroundChange({ grid: grid(400, 400), events: [{ ...rough, blocks: true }] });
  for (const g of [a, b, c]) {
    g.setTime(1000);
    g.update();
  }
  assert.deepEqual(Array.from(c.change), Array.from(a.change), 'the default is true');
  let differ = 0,
    higher = 0;
  for (let k = 0; k < a.change.length; k++)
    if (a.change[k] !== b.change[k]) {
      differ++;
      if (a.change[k] > b.change[k]) higher++;
    }
  assert.ok(differ > 0 && higher === differ, 'the blocks were there, and only ever raised the ground');
  assert.throws(() => new GroundChange({ grid: grid(100, 10), events: [{ ...crater, blocks: 0 }] }), RangeError);
});
