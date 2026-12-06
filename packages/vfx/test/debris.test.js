// Ballistic debris (@margoengine/vfx/debris): the closed-form flight without drag, the ejecta speed law of Housen and
// Holsapple (2011), drag shortening the throw (Mastin 2001), determinism over film time, and the instances and landing
// puffs it draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Debris, drawSpoil, spoilHeaps } from '../dist/debris.js';

const G = 9.80665;

test('without drag every piece lands after 2 v sin(elevation) / g on flat ground', () => {
  const d = new Debris({ count: 60, drag: 0, speed: 30, seed: 3 });
  const at = d.pieces(0);
  for (const [i, p] of at.entries()) {
    const v = d.pieces(p.launch)[i].velocity;
    const want = (2 * v[1]) / G;
    assert.ok(
      Math.abs(p.landing - p.launch - want) < 1e-3 * want + 1e-6,
      `piece ${i}: ${p.landing - p.launch} s, ${want}`,
    );
  }
});

test('launch speed falls as (x / R)^(-1 / mu) from the centre, capped at maxSpeed (Housen and Holsapple 2011)', () => {
  const d = new Debris({ count: 200, radius: 40, speed: 25, maxSpeed: 400, mu: 0.41, spread: 0, seed: 7 });
  let checked = 0;
  for (const [i, p] of d.pieces(0).entries()) {
    const start = d.pieces(p.launch)[i],
      x = Math.hypot(start.position[0], start.position[2]),
      v = Math.hypot(...start.velocity);
    if (v >= 400 - 1e-9) continue;
    assert.ok(Math.abs(v * (x / 40) ** (1 / 0.41) - 25) < 1e-6 * v, `piece ${i}`);
    checked++;
  }
  assert.ok(checked > 100);
});

test('drag shortens the throw (Mastin 2001)', () => {
  const reach = (drag) => {
    const d = new Debris({ count: 50, drag, speed: 60, size: [0.3, 0.3], seed: 2 });
    return d.pieces(200).reduce((s, p) => s + Math.hypot(p.position[0], p.position[2]), 0);
  };
  assert.ok(reach(1) < 0.9 * reach(0));
});

test('debris is a function of film time: seeks in any order and update give the same pieces', () => {
  const a = new Debris({ count: 80, seed: 9, start: 2 }),
    b = new Debris({ count: 80, seed: 9, start: 2 });
  a.seek(5.5);
  b.seek(30);
  b.seek(1);
  for (let i = 0; i < 9; i++) b.update(0.5);
  assert.deepEqual(a.pieces(), b.pieces());
  assert.ok(
    a.pieces(1).every((p) => p.state === 'waiting'),
    'nothing before the start',
  );
  assert.ok(
    a.pieces(200).every((p) => p.state === 'landed'),
    'everything down in the end',
  );
});

test('draw writes the flying and landed pieces; landing puffs grow and fade', () => {
  const d = new Debris({ count: 40, seed: 4, puffLife: 5 }),
    written = [];
  const target = {
    capacity: 100,
    count: 0,
    setMatrixAt(i, m) {
      written[i] = Array.from(m);
    },
    setColorAt() {},
  };
  d.seek(0.2);
  const early = d.draw(target);
  d.seek(60);
  assert.equal(d.draw(target), 40);
  assert.ok(early < 40, 'the outer pieces leave later');
  const first = Math.min(...d.pieces().map((p) => p.landing));
  assert.equal(d.puffs(first - 1e-6).length, 0);
  assert.ok(d.puffs(first + 0.5).length > 0, 'a puff where the first piece lands');
  const clouds = [];
  d.seek(first + 0.5);
  d.drawPuffs({
    add(o) {
      const c = { options: o, matrix: new Float32Array(16) };
      clouds.push(c);
      return c;
    },
    remove(c) {
      clouds.splice(clouds.indexOf(c), 1);
      return true;
    },
  });
  assert.equal(clouds.length, 1);
  d.clearPuffs();
  assert.equal(clouds.length, 0);
});

test('validation', () => {
  assert.throws(() => new Debris({ count: 0 }), RangeError);
  assert.throws(() => new Debris({ mu: 2 }), RangeError);
  assert.throws(() => new Debris({ size: [2, 1] }), RangeError);
  assert.throws(() => new Debris({ speed: 50, maxSpeed: 10 }), RangeError);
  assert.throws(() => new Debris({ ground: 3 }), TypeError);
  assert.throws(() => new Debris().seek(-1), RangeError);
});

/** A target that keeps what it is given, like gltf's PBRInstances. */
function instances(capacity) {
  const matrices = [],
    colors = [];
  return {
    capacity,
    count: 0,
    matrices,
    colors,
    setMatrixAt: (i, m) => (matrices[i] = Array.from(m)),
    setColorAt: (i, c) => (colors[i] = Array.from(c)),
  };
}

// A 2 by 2 field, bins 1-2 m and 2-4 m: 10 small and 2 large fragments in cell 0, 3 small in cell 3.
const SPOIL = { columns: 2, rows: 2, cell: 5, origin: [-5, -5], sizes: [1, 2, 4], counts: [10, 2, 0, 0, 0, 0, 3, 0] };

test('spoil: each fragment breaks into 1 / breakup^3 clods of breakup its size, in its cell, half buried', () => {
  const target = instances(1000),
    drawn = drawSpoil(target, SPOIL, { breakup: 0.5, height: (x, z) => 0.1 * x + 2 });
  // 15 fragments, 8 clods each, rounded cell by cell.
  assert.equal(drawn.drawn, target.count);
  assert.ok(Math.abs(drawn.drawn - 120) <= 3, `${drawn.drawn} clods`);
  assert.equal(drawn.share, 1);
  for (const m of target.matrices.slice(0, target.count)) {
    const size = Math.hypot(m[0], m[2]),
      [x, y, z] = [m[12], m[13], m[14]];
    assert.ok(size >= 0.5 - 1e-6 && size <= 2 + 1e-6, `${size} m`);
    // On the field, within a cell of its own cell's centre (cell 0's about (-2.5, -2.5), cell 3's (2.5, 2.5)): cells 1
    // and 2 hold none, so the clods blend only along the diagonal the two share.
    assert.ok(x >= -5 && x <= 5 && z >= -5 && z <= 5);
    assert.ok((Math.abs(x + 2.5) <= 5 && Math.abs(z + 2.5) <= 5) || (Math.abs(x - 2.5) <= 5 && Math.abs(z - 2.5) <= 5));
    assert.ok(Math.abs(y - (0.1 * x + 2 - 0.35 * size)) < 1e-5);
  }
  // The same field, the same clods.
  const again = instances(1000);
  drawSpoil(again, SPOIL, { breakup: 0.5, height: (x, z) => 0.1 * x + 2 });
  assert.deepEqual(again.matrices, target.matrices);
});

test('spoil: a full target draws the largest clods down to the size it holds, the class it cuts by size, not thinned', () => {
  const target = instances(20),
    drawn = drawSpoil(target, SPOIL, { breakup: 0.5 });
  // The 2 large fragments make 16 clods of 1 to 2 m; the 104 small ones get the little room left.
  const large = target.matrices.slice(0, target.count).filter((m) => Math.hypot(m[0], m[2]) >= 1 - 1e-6).length;
  assert.ok(target.count <= 20 && large >= 15, `${large} large of ${target.count}`);
  assert.ok(drawn.share < 0.25 && drawn.share > 0.1, `${drawn.share}`);
  assert.throws(() => drawSpoil(target, SPOIL, { breakup: 2 }), RangeError);
  assert.throws(() => drawSpoil(target, { ...SPOIL, counts: [1] }), RangeError);
});

test("spoil: with a camera, small clods near it at the field's own count, only the large far out, within the target", () => {
  // A 40 by 40 field of 5 m cells, every cell holding the same spoil: 400 fragments of 0.25 to 0.5 m, 40 of 0.5 to 1 m,
  // 4 of 1 to 2 m (a mass finer than l as l^0.4 in counts), each breaking into 8 clods of half its size: 5.6 million
  // clods, for a target of 20,000. It drew every clod of the largest bins everywhere, all 20,000 of one size round the
  // camera, and never the small ones.
  const columns = 40,
    bins = 3,
    counts = new Float64Array(columns * columns * bins);
  for (let i = 0; i < columns * columns; i++) counts.set([400, 40, 4], i * bins);
  const field = { columns, rows: columns, cell: 5, origin: [-100, -100], sizes: [0.25, 0.5, 1, 2], counts },
    camera = [0, 1.7, 0],
    target = instances(20000),
    drawn = drawSpoil(target, field, { camera });
  assert.ok(drawn.drawn <= 20000 && drawn.drawn > 15000, `${drawn.drawn} clods`);
  assert.ok(drawn.detail > 0 && drawn.share < 0.01, `detail ${drawn.detail}, share ${drawn.share}`);
  // Near the camera, where every size passes the cut (the smallest broken clod, 0.125 m, over the detail), the drawn
  // sizes are the field's own: 8 clods per fragment in each bin, by area, within three standard deviations.
  const reach = 0.125 / drawn.detail,
    clods = Array.from({ length: target.count }, (_, i) => {
      const m = target.matrices[i];
      // Measured from where the clod stands on the ground (its centre sits 0.35 of its size down).
      const size = Math.hypot(m[0], m[2]);
      return { size, r: Math.hypot(m[12] - camera[0], m[13] + 0.35 * size - camera[1], m[14] - camera[2]) };
    });
  assert.ok(reach > 3, `every size drawn to ${reach} m`);
  const nearDisc = Math.min(reach, 20),
    // The ground within nearDisc across of the camera's foot, at its eye height.
    area = Math.PI * (nearDisc * nearDisc - 1.7 * 1.7),
    near = clods.filter((c) => c.r <= nearDisc);
  [0.125, 0.25, 0.5].forEach((lo, k) => {
    const got = near.filter((c) => c.size >= lo - 1e-6 && c.size < 2 * lo - 1e-6).length,
      expected = ([400, 40, 4][k] * 8 * area) / 25;
    assert.ok(Math.abs(got - expected) <= 3 * Math.sqrt(expected) + 2, `bin ${k}: ${got} near, field ${expected}`);
  });
  // Far out only the large: no clod smaller than the detail times its distance, and the far ring holds no small ones.
  for (const c of clods) assert.ok(c.size >= drawn.detail * c.r * (1 - 1e-6), `${c.size} m at ${c.r} m`);
  const far = clods.filter((c) => c.r > 4 * reach);
  assert.ok(far.length > 100 && far.every((c) => c.size >= 0.5 - 1e-6), `${far.length} beyond ${4 * reach} m`);
  // What is left undrawn lies as rubble on the ground: little in the camera's own cell, none when every clod is drawn,
  // and in a
  // far cell 1 - exp(-A), A the projected area per area of the clods under its cut, which follows the field's mass.
  const at = (x, z) => Math.floor((x + 100) / 5) + 40 * Math.floor((z + 100) / 5);
  assert.ok(drawn.ground[at(0, 0)] < 0.2, `${drawn.ground[at(0, 0)]} at the camera`);
  assert.ok(
    drawSpoil(instances(1000), SPOIL).ground.every((g) => g === 0),
    'all drawn, no rubble',
  );
  const outer = at(92.5, 92.5),
    d = Math.hypot(92.5, 1.7, 92.5),
    cut = drawn.detail * d;
  let A = 0;
  [0.125, 0.25, 0.5].forEach((lo, k) => {
    const top = Math.min(2 * lo, cut);
    if (top > lo)
      A +=
        (([400, 40, 4][k] * 8 * Math.log(top / lo)) / Math.log(2)) *
        (Math.PI / 4) *
        ((top * top - lo * lo) / (2 * Math.log(top / lo)));
  });
  assert.ok(
    Math.abs(drawn.ground[outer] - (1 - Math.exp(-A / 25))) < 1e-5,
    `${drawn.ground[outer]} against ${1 - Math.exp(-A / 25)}`,
  );
  assert.ok(drawn.ground[outer] > 0.5, 'the far blanket of 0.125 to 0.5 m clods covers most of the ground');
  // Half the spoil, a thinner rubble.
  const half = drawSpoil(instances(20000), { ...field, counts: counts.map((n) => n / 2) }, { camera });
  assert.ok(half.ground[outer] < drawn.ground[outer]);
  // The same camera, the same clods; refused, a camera that is not a point.
  const again = instances(20000);
  drawSpoil(again, field, { camera });
  assert.deepEqual(again.matrices, target.matrices);
  assert.throws(() => drawSpoil(again, field, { camera: [0, Number.NaN, 0] }), RangeError);
});

test('spoil: the clods take the ground colour where they were thrown from, varied by their tone', () => {
  // Cell 0's spoil left from x = -40 (red-brown ground), cell 3's from x = +40 (grey ground): each clod is its source's
  // colour within the tone, whatever ground it lands on.
  const launch = [-40, 0, NaN, NaN, NaN, NaN, 40, 0],
    ground = (x) => (x < 0 ? [0.3, 0.21, 0.13] : [0.4, 0.4, 0.4]),
    target = instances(1000);
  drawSpoil(target, { ...SPOIL, launch }, { color: ground, tone: 0.1 });
  // A clod lies within a cell of its cell's centre (cell 0's at -2.5, cell 3's at 2.5): beyond the other's reach it is
  // its own cell's; between them, either's.
  const matches = (c, want) => {
    const shade = c[0] / want[0];
    return (
      shade >= 0.9 - 1e-9 &&
      shade <= 1.1 + 1e-9 &&
      Math.abs(c[1] / want[1] - shade) < 1e-6 &&
      Math.abs(c[2] / want[2] - shade) < 1e-6 &&
      c[3] === 1
    );
  };
  for (let i = 0; i < target.count; i++) {
    const x = target.matrices[i][12],
      c = target.colors[i],
      red = matches(c, ground(-40)),
      grey = matches(c, ground(40));
    assert.ok(x < -2.5 ? red : x > 2.5 ? grey : red || grey, `clod ${i} at ${x}: ${c}`);
  }
  assert.throws(() => drawSpoil(target, SPOIL, { tone: 2 }), RangeError);
});

test("spoil: a cell's clods blend into its neighbours', so a cell holding three times its neighbour's draws no edge", () => {
  // fr062's crater floor drew its clods in clumps: each 16 m cell's scattered evenly over it, a cell with three times
  // its neighbour's showed its square. The landings are continuous: a tent two cells wide about each centre makes the
  // density change across the boundary, not at it.
  const columns = 2,
    field = { columns, rows: 1, cell: 10, origin: [0, 0], sizes: [1, 2], counts: [3000, 1000] },
    target = instances(100000);
  drawSpoil(target, field, { breakup: 0.5 });
  const xs = target.matrices.slice(0, target.count).map((m) => m[12]),
    strip = (a, b) => xs.filter((x) => x >= a && x < b).length;
  // Across the boundary at x = 10, in 2 m strips: falling steadily from the dense cell's side to the sparse one's, no
  // step at the boundary (each strip within the trend of its neighbours).
  const strips = [4, 6, 8, 10, 12, 14].map((a) => strip(a, a + 2));
  for (let k = 1; k < strips.length; k++) assert.ok(strips[k] < strips[k - 1], strips.join(' '));
  const step = strips[2] - strips[3],
    before = strips[1] - strips[2],
    after = strips[3] - strips[4];
  assert.ok(step < 2 * Math.max(before, after), `no edge at the boundary: ${strips.join(' ')}`);
  // None goes past the field (it holds none there), and the count is the field's.
  assert.ok(xs.every((x) => x >= 0 && x <= 20));
  assert.ok(Math.abs(target.count - 4000 * 8) <= 4);
  // A cell holding none (a wall the spoil slid off) takes none from its neighbour: each clod stays in its own cell.
  const walled = instances(100000);
  drawSpoil(walled, { ...field, columns: 3, counts: [3000, 0, 1000] }, { breakup: 0.5 });
  const ws = walled.matrices.slice(0, walled.count).map((m) => m[12]);
  assert.equal(ws.filter((x) => x > 10 && x < 20).length, 0, 'none on the empty cell');
  assert.equal(walled.count, target.count);
});

test('spoil: with a repose, no clod rests on ground steeper than it; each rolls down to where it can', () => {
  // fr062's crater wall held clods on its bench risers: the field's 16 m cells, settled at repose, are coarser than
  // a riser. Here a 45 degree riser 4 m wide crosses the field's one cell; the clods placed on it roll off.
  const ground = (x) => (x < 3 ? 0 : x < 7 ? -(x - 3) : -4),
    repose = (25.5 * Math.PI) / 180,
    field = { columns: 1, rows: 1, cell: 10, origin: [0, 0], sizes: [0.5, 1], counts: [400] },
    slope = (x) => Math.abs(ground(x + 0.25) - ground(x - 0.25)) / 0.5,
    free = instances(10000),
    rested = instances(10000);
  drawSpoil(free, field, { height: (x) => ground(x) });
  drawSpoil(rested, field, { height: (x) => ground(x), repose });
  const on = (t) => t.matrices.slice(0, t.count).filter((m) => slope(m[12]) > Math.tan(repose)).length;
  assert.ok(on(free) > 100, `${on(free)} placed on the riser without a repose`);
  assert.equal(on(rested), 0);
  assert.equal(rested.count, free.count, 'every clod is drawn, none lost');
  // Each sits on the ground where it came to rest, half buried.
  for (const m of rested.matrices.slice(0, rested.count)) {
    const size = Math.hypot(m[0], m[2]);
    assert.ok(Math.abs(m[13] - (ground(m[12]) - 0.35 * size)) < 1e-5);
  }
  assert.throws(() => drawSpoil(rested, field, { repose: 2 }), RangeError);
});

test("spoil: with a camera and a clear radius, no clod's body lies on the camera's standing ground, none lost", () => {
  // fr062's camera stands on the crater floor 2 m up; a 6 m clod that rolled off a riser came to rest in front of the
  // lens and filled the frame. Clods placed inside the clear radius move out to its edge.
  const field = { columns: 1, rows: 1, cell: 20, origin: [-10, -10], sizes: [1, 4], counts: [200] },
    camera = [0, 2, 0],
    open = instances(10000),
    cleared = instances(10000);
  drawSpoil(open, field, { camera });
  drawSpoil(cleared, field, { camera, clear: 3 });
  const inside = (t) =>
    t.matrices.slice(0, t.count).filter((m) => Math.hypot(m[12], m[14]) < 3 + 0.5 * Math.hypot(m[0], m[2]) - 1e-4)
      .length;
  assert.ok(inside(open) > 0, 'some lie on it without a clear radius');
  assert.equal(inside(cleared), 0);
  assert.equal(cleared.count, open.count);
  assert.throws(() => drawSpoil(cleared, field, { camera, clear: -1 }), RangeError);
});

// Shattered spoil (fr066: clods of 6 m standing on the field like smooth wedges): a fragment that strikes fast enough
// to break into debris lands as a heap (spoilHeaps, for the ground), and drawSpoil leaves it out of the clods.
test('spoil: fragments that shatter where they strike are heaps, not clods; slow ones stay clods', () => {
  // Cell 0 launched 2 m away (a slow strike), cell 3 launched 500 m away (about 70 m/s).
  const field = { ...SPOIL, launch: [-3.5, -3.5, NaN, NaN, NaN, NaN, -500, 0] },
    // The large bin (2-4 m) shatters past 40 m/s; anything else lands whole.
    shatter = { shatters: (size, speed) => size > 2 && speed > 40, least: 1 },
    bigFar = { ...field, counts: [10, 2, 0, 0, 0, 0, 3, 4] };
  const heaps = spoilHeaps(bigFar, shatter, 7);
  // Only cell 3's large fragments: 4 of them, each between 2 and 4 m across, about the cell (5 to 10 m by 0 to 5 m in
  // the tent, which mirrors back off the empty neighbours).
  assert.equal(heaps.length, 4);
  for (const { center, volume } of heaps) {
    assert.ok(volume >= (Math.PI / 6) * 8 && volume <= (Math.PI / 6) * 64);
    assert.ok(center[0] >= 0 && center[0] <= 5 && center[1] >= 0 && center[1] <= 5, `${center}`);
  }
  assert.deepEqual(spoilHeaps(bigFar, shatter, 7), heaps, 'deterministic');
  const all = drawSpoil(instances(10000), bigFar, { breakup: 0.5 }),
    left = drawSpoil(instances(10000), bigFar, { breakup: 0.5, shatter });
  assert.equal(all.drawn - left.drawn, 4 * 8, "the heaped fragments' clods are not drawn");
  // Nothing shatters near its launch point, nor where the field gives none.
  assert.equal(spoilHeaps(bigFar, { shatters: () => true, least: 1e9 }).length, 0, 'none as large as least');
  assert.equal(spoilHeaps(SPOIL, { shatters: () => true }).length, 0, 'no launch points: all land whole');
  assert.throws(() => spoilHeaps(bigFar, { shatters: 1 }), RangeError);
  assert.throws(() => drawSpoil(instances(10), bigFar, { shatter: { shatters: () => true, gravity: 0 } }), RangeError);
});

// Clods take the colour of the bed they came from, by its share (fr066: every clod the mound's soil colour).
test('spoil: with sources, each clod takes one of their colours, in proportion to its share', () => {
  const many = { ...SPOIL, counts: [400, 0, 0, 0, 0, 0, 400, 0] },
    red = [0.5, 0.3, 0.2],
    pale = [0.8, 0.75, 0.7],
    target = instances(10000);
  drawSpoil(target, many, {
    tone: 0,
    sources: [
      { color: red, share: 0.9 },
      { color: pale, share: 0.1 },
    ],
  });
  const n = target.count,
    pales = target.colors.slice(0, n).filter((c) => c[0] === 0.8).length,
    reds = target.colors.slice(0, n).filter((c) => c[0] === 0.5).length;
  assert.equal(pales + reds, n, 'only the sources');
  assert.ok(Math.abs(pales / n - 0.1) < 0.02, `pale share ${pales / n}`);
  for (const sources of [[], [{ color: red, share: -1 }], [{ color: [1, 1], share: 1 }], [{ color: red, share: 0 }]])
    assert.throws(() => drawSpoil(instances(10), many, { sources }), RangeError, JSON.stringify(sources));
});
