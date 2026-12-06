// A ship of a model ridden by the physics (`@margoengine/physics/ship-ride`): a laker of the Edmund Fitzgerald's size
// (222 x 22.9 m, 8.2 m draught) read off a glTF-like render model floats at her draught, rolls and heaves at the periods
// the closed forms give (Newman 1977, Marine Hydrodynamics, 6.16-6.19; Faltinsen 1990, Sea Loads on Ships and Offshore
// Structures, ch. 3), settles at the list she is given, follows long waves as linear theory's RAOs say, and a bake of her
// ride replays bit for bit at its frames, seeks, survives its bytes and keys apart from other inputs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { SpectralSea } from '../dist/sea.js';
import {
  ShipRide,
  bakeRide,
  bakeKey,
  decodeRideBake,
  encodeRideBake,
  rideBakeKey,
  bakedPose,
  decodePoseBake,
  encodePoseBake,
  headingRotation,
  readHull,
} from '../dist/ship-ride.js';
import { slamStations } from '../dist/seakeeping.js';
import { LAKER, aperturedModel, lakerModel, regularSea } from './ship-ride-hull.js';

await Physics.load();
const G = 9.80665,
  GM = 1.2;
const model = lakerModel();
const ride = async (sea, ship = {}, extra = {}) =>
  ShipRide.create({
    physics: new Physics(null, { fixedTimestep: 1 / 60 }),
    sea,
    ships: [
      {
        model,
        forward: [-1, 0, 0],
        draft: LAKER.draft,
        heading: 90,
        speed: 0,
        position: [0, 0],
        metacentricHeight: GM,
        ...ship,
      },
    ],
    hullSolver: { slamming: false, greenWater: false },
    ...extra,
  });
const calm = () => regularSea(SpectralSea, { amplitude: 0, frequency: 0.03 }).sea;
/** Times the signal crosses zero going either way, linearly between samples. */
const crossings = (samples, dt) => {
  const out = [];
  for (let i = 1; i < samples.length; i++)
    if (Math.sign(samples[i]) !== Math.sign(samples[i - 1]) && samples[i - 1] !== 0)
      out.push((i - 1 + samples[i - 1] / (samples[i - 1] - samples[i])) * dt);
  return out;
};
/** Amplitude at angular frequency w of samples (t_i, v_i), fitted with a constant and a second frequency wn. */
function harmonic(ts, vs, w, wn) {
  const basis = (t) => [1, Math.cos(w * t), Math.sin(w * t), Math.cos(wn * t), Math.sin(wn * t)];
  const n = 5,
    A = Array.from({ length: n }, () => new Float64Array(n)),
    b = new Float64Array(n);
  ts.forEach((t, k) => {
    const f = basis(t);
    for (let i = 0; i < n; i++) {
      b[i] += f[i] * vs[k];
      for (let j = 0; j < n; j++) A[i][j] += f[i] * f[j];
    }
  });
  for (let i = 0; i < n; i++)
    for (let r = i + 1; r < n; r++) {
      const m = A[r][i] / A[i][i];
      for (let j = i; j < n; j++) A[r][j] -= m * A[i][j];
      b[r] -= m * b[i];
    }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let j = i + 1; j < n; j++) s -= A[i][j] * x[j];
    x[i] = s / A[i][i];
  }
  return Math.hypot(x[1], x[2]);
}

test('the hull read off the model: the laker’s particulars, a closed outward mesh and its hydrostatics', () => {
  const h = readHull(model, { forward: [-1, 0, 0], draft: LAKER.draft });
  assert.ok(Math.abs(h.length - LAKER.length) < 1e-6, `${h.length}`);
  assert.ok(Math.abs(h.beam - LAKER.beam) < 0.1, `${h.beam}`);
  // Block coefficient of a box midbody with fine ends, and the waterplane's: as a laker's (0.85 to 0.9).
  const { volume, waterplaneArea, metacentricRadius, buoyancy } = h.hydrostatics;
  const block = volume / (h.length * h.beam * h.draft);
  assert.ok(block > 0.8 && block < 0.95, `block ${block}`);
  // A wall-sided box's BM is B^2 / (12 T): the laker's is within its fine ends' share of that.
  const box = LAKER.beam ** 2 / (12 * LAKER.draft);
  assert.ok(metacentricRadius > 0.85 * box && metacentricRadius < box, `BM ${metacentricRadius} against ${box}`);
  // Its centre of buoyancy sits just under half the draught for a flat-bottomed section.
  assert.ok(buoyancy[1] < -0.45 * LAKER.draft && buoyancy[1] > -0.52 * LAKER.draft, `KB ${buoyancy[1]}`);
  assert.ok(waterplaneArea > 0.85 * h.length * h.beam, `waterplane ${waterplaneArea}`);
  // The mesh is closed and wound outward: its divergence volume is positive and every edge is used twice.
  const edges = new Map();
  const ix = h.mesh.indices;
  for (let t = 0; t < ix.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = ix[t + e],
        b = ix[t + ((e + 1) % 3)],
        key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  assert.ok(
    [...edges.values()].every((n) => n === 2),
    'closed',
  );
});

test('a stern aperture and a raked bow: the hull mesh stays closed, with no face on the centre plane, and slams', () => {
  // The Edmund Fitzgerald's model threw "The slam hull has an open or inconsistently wound seam": a station through the
  // aperture between her sternpost and rudder had no breadth low down, so the mesh's two sides met in a line there,
  // shared with the rudder's station aft and the hull's forward (four faces an edge), and the zero-breadth levels of the
  // bow's last station laid each centre-plane face twice.
  const h = readHull(aperturedModel(), { draft: LAKER.draft }),
    ny = h.y.length,
    wl = h.y.indexOf(0),
    at = (i, j) => h.b[i * ny + j];
  // The table holds the features: no breadth at station 1 from the keel to 5 m, where the rudder's station 0 and the
  // hull's station 2 have it; none at the last station up to the waterline and beyond.
  for (let j = 1; j <= 4; j++) {
    assert.equal(at(1, j), 0, `aperture level ${j}`);
    assert.ok(at(0, j) > 0 && at(2, j) > 0, `rudder and hull at level ${j}`);
  }
  for (let j = 0; j <= wl + 1; j++) assert.equal(at(h.x.length - 1, j), 0, `bow level ${j}`);
  // Every edge has two faces wound opposite ways, and no face lies on the centre plane (each would be laid twice).
  const { vertices: v, indices: ix } = h.mesh,
    edges = new Map();
  for (let t = 0; t < ix.length; t += 3) {
    assert.ok(
      [0, 1, 2].some((e) => v[ix[t + e] * 3 + 2] !== 0),
      `face ${t / 3} on the centre plane`,
    );
    for (let e = 0; e < 3; e++) {
      const a = ix[t + e],
        b = ix[t + ((e + 1) % 3)],
        key = a < b ? `${a},${b}` : `${b},${a}`,
        edge = edges.get(key) ?? { count: 0, turn: 0 };
      edge.count++;
      edge.turn += a < b ? 1 : -1;
      edges.set(key, edge);
    }
  }
  assert.ok(
    [...edges.values()].every(({ count, turn }) => count === 2 && turn === 0),
    'closed and wound one way',
  );
  // No face crosses the design waterline, so the hydrostatics stay exact; the box and its tapered ends displace near 210 m of box.
  for (let t = 0; t < ix.length; t += 3) {
    const ys = [0, 1, 2].map((e) => v[ix[t + e] * 3 + 1]);
    assert.ok(Math.min(...ys) >= 0 || Math.max(...ys) <= 0, `face ${t / 3} crosses the waterline`);
  }
  const box = 210 * 22.9 * LAKER.draft;
  assert.ok(
    h.hydrostatics.volume > 0.95 * box && h.hydrostatics.volume < 1.02 * box,
    `volume ${h.hydrostatics.volume}`,
  );
  // The slam solver's seam check takes it: its tables are built at every station.
  assert.equal(slamStations(h.mesh, 1025, 24, 48).length, 24);
});

test('at rest she floats at her draught, level; her roll and heave decay at the closed-form natural periods', async () => {
  const r = await ride(calm(), { list: (t) => (t < 1 / 60 ? 5 : 0) });
  const { mass } = r.loading(0),
    h = r.hull(0),
    roll = [],
    heave = [];
  r.body(0).setPosition([0, -0.5, 0]);
  for (let s = 1; s <= 60 * 60; s++) {
    r.advance(s / 60);
    const p = r.pose(0);
    roll.push(p.roll);
    heave.push(p.position[1]);
  }
  // Roll: T = 2 pi sqrt((I + A44) / (rho g V GM)); the dry inertia alone gives the shortest period, and a ship's added
  // roll inertia is a few to 30 percent of it (Faltinsen 1990, ch. 3).
  const kxx = 0.38 * h.beam,
    dry = (2 * Math.PI * kxx) / Math.sqrt(G * GM),
    xs = crossings(roll, 1 / 60),
    period = (xs.at(-1) - xs[1]) / ((xs.length - 2) / 2);
  assert.ok(period > dry && period < dry * Math.sqrt(1.3), `roll period ${period} s, dry ${dry} s`);
  // Heave: T = 2 pi sqrt((m + A33) / (rho g Aw)), with A33 of the order of the mass for a full section.
  const dryHeave = 2 * Math.PI * Math.sqrt(mass / (1025 * G * h.hydrostatics.waterplaneArea)),
    hx = crossings(heave, 1 / 60),
    heavePeriod = (hx.at(-1) - hx[1]) / ((hx.length - 2) / 2);
  assert.ok(
    heavePeriod > dryHeave * 1.1 && heavePeriod < dryHeave * Math.SQRT2 * 1.1,
    `heave ${heavePeriod} s, dry ${dryHeave} s`,
  );
  // And she settles back to her draught: the last 10 s of heave stay within centimetres of it.
  assert.ok(Math.max(...heave.slice(-600).map(Math.abs)) < 0.05, 'back at her draught');
});

test('a list from flooding settles her at that heel: GM tan(list) of shift', async () => {
  const r = await ride(calm(), { list: 4 });
  let sum = 0,
    n = 0;
  for (let s = 1; s <= 30; s++) {
    r.advance(s);
    if (s > 10) (sum += r.pose(0).roll), n++;
  }
  const mean = sum / n / (Math.PI / 180);
  assert.ok(Math.abs(mean - 4) < 0.2, `mean heel ${mean} deg`);
});

test('long waves: heave follows the surface in head seas and roll follows the wave slope in beam seas as the closed form says', async () => {
  // A 1 m wave of 0.03 Hz (33 s, 1,700 m long) runs along her length, then one of 0.015 Hz (66 s) across it.
  const head = regularSea(SpectralSea, { amplitude: 1, frequency: 0.03, direction: 0 }),
    beam = regularSea(SpectralSea, { amplitude: 1, frequency: 0.015, direction: Math.PI / 2 });
  const record = async ({ sea, frequency }, from, to) => {
    const r = await ride(sea),
      ts = [],
      heave = [],
      roll = [];
    for (let s = 1; s <= to * 10; s++) {
      r.advance(s / 10);
      if (s / 10 < from) continue;
      const p = r.pose(0);
      ts.push(s / 10);
      heave.push(p.position[1]);
      roll.push(p.roll);
    }
    return { ts, heave, roll, w: 2 * Math.PI * frequency, k: (2 * Math.PI * frequency) ** 2 / G };
  };
  // The natural periods this hull has (the previous test's decays): roll 17.1 s, heave 7.8 s.
  const Tr = 17.1,
    Th = 7.8;
  const a = await record(head, 60, 160),
    lh = Th * (a.w / (2 * Math.PI)),
    heaveRAO = harmonic(a.ts, a.heave, a.w, (2 * Math.PI) / Th),
    // One degree of freedom with hydrostatic excitation: 1 / (1 - (w / wn)^2), and the wave's pressure averaged over
    // the hull's length (sin(kL/2) / (kL/2)) and down its draught (exp(-k T / 2)), as strip theory has it.
    kL = (a.k * LAKER.length) / 2,
    closedHeave = (1 / (1 - lh * lh)) * (Math.sin(kL) / kL) * Math.exp((-a.k * LAKER.draft) / 2);
  assert.ok(Math.abs(heaveRAO / closedHeave - 1) < 0.05, `heave RAO ${heaveRAO} against ${closedHeave}`);
  const b = await record(beam, 100, 300),
    lr = Tr * (b.w / (2 * Math.PI)),
    rollRAO = harmonic(b.ts, b.roll, b.w, (2 * Math.PI) / Tr) / b.k,
    closedRoll = 1 / (1 - lr * lr);
  assert.ok(Math.abs(rollRAO / closedRoll - 1) < 0.15, `roll RAO ${rollRAO} against ${closedRoll}`);
});

test('a bake on the film clock replays bit for bit at its frames, seeks, round-trips its bytes and keys its inputs', async () => {
  const wave = regularSea(SpectralSea, { amplitude: 1.5, frequency: 0.08, direction: 0.6 }).sea;
  const make = async (rate, extra = {}) =>
    bakeRide(
      await ride(wave, { heading: 141, speed: 7, position: [100, -40] }, { start: 12, seaOffset: 3600, ...extra }),
      { rate, frames: rate.num * 4 },
    );
  const a = await make({ num: 24, den: 1 }),
    again = await make({ num: 24, den: 1 }),
    b = await make({ num: 60, den: 1 });
  // The same inputs bake the same words and the same key.
  assert.equal(a.data.key, again.data.key);
  assert.deepEqual(a.data.data, again.data.data);
  assert.equal(a.data.version, 1);
  assert.equal(a.data.first, 12 * 24);
  // At a frame's time the replay is that frame's words; a time both rates share gives the same pose.
  for (const f of [0, 1, 7, 48, 95]) {
    const t = (a.data.first + f) / 24,
      p = a.at(0, t),
      o = f * a.data.words;
    assert.deepEqual([...p.position, ...p.rotation, ...p.extra], Array.from(a.data.data.subarray(o, o + a.data.words)));
  }
  for (const t of [12.25, 13, 14.5, 15.75]) {
    const p = a.at(0, t),
      q = b.at(0, t);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(p.position[k] - q.position[k]) < 1e-9, `at ${t} s`);
  }
  // Seeking: frames read in any order, forward or back, give what reading them in order gives.
  const order = Array.from({ length: 96 }, (_, f) => f),
    shuffled = [...order].sort((x, y) => ((x * 37) % 96) - ((y * 37) % 96));
  const read = (fs) => new Map(fs.map((f) => [f, JSON.stringify(a.hullAt(0, (a.data.first + f) / 24))]));
  assert.deepEqual(read(shuffled), read(order));
  // Under way: on her heading at her speed, riding the sea.
  const start = a.at(0, 12),
    end = a.at(0, 15.9);
  const run = Math.hypot(end.position[0] - start.position[0], end.position[2] - start.position[2]) / 3.9;
  assert.ok(Math.abs(run - 7) < 0.7, `speed ${run} m/s`);
  assert.ok(Math.abs(a.hullAt(0, 15.9).heading - 141) < 1, `heading ${a.hullAt(0, 15.9).heading}`);
  // The bytes come back bit for bit, and another input keys apart.
  const back = decodePoseBake(encodePoseBake(a.data));
  assert.deepEqual(back, a.data);
  const other = await make({ num: 24, den: 1 }, { seaOffset: 3601 });
  assert.notEqual(other.data.key, a.data.key);
  assert.throws(() => decodePoseBake(new Uint8Array(16)), RangeError);
  assert.equal(bakeKey([1, 'a']), bakeKey([1, 'a']));
  assert.notEqual(bakeKey([1, 2, 3]), bakeKey([[1, 2], 3]));
  // The model rides as the body: the model's origin goes where the body frame puts it.
  const pose = a.modelPose(0, 13);
  assert.equal(pose.rotation.length, 4);
  assert.ok(Math.abs(Math.hypot(...pose.rotation) - 1) < 1e-6, 'a unit quaternion (the kernel keeps rotations in f32)');
  assert.ok(headingRotation(90).every((v, i) => Math.abs(v - [0, 0, 0, 1][i]) < 1e-15));
  assert.deepEqual(bakedPose(a.data, 0, 1e6).position, a.at(0, 1e6).position, 'past the end it holds the last frame');
});

test('a stored ride bake: its key is known before any step, its deck water is the live ride’s, and its bytes refuse other inputs', async () => {
  // KB-FITZ-RIDEBAKE1: the Fitzgerald page baked each shot's ride in the browser and stepped a second live ride to every
  // drawn frame for the deck water; at about 0.7 s a 60 Hz step on the real model, a still waited out the shot tool's
  // timeout. A bake now carries the deck water and is filed by a key known without stepping, so a film bakes once.
  const wave = regularSea(SpectralSea, { amplitude: 3, frequency: 0.09, direction: 0.3 }).sea;
  const fresh = () =>
    ride(
      wave,
      { heading: 120, speed: 6, position: [0, 0], draft: LAKER.draft },
      { start: 5, seaOffset: 3600, hullSolver: { slamming: false } },
    );
  const options = { rate: { num: 24, den: 1 }, frames: 49, deck: true };
  const live = await fresh(),
    key = rideBakeKey(live, options);
  assert.equal(live.time, 0, 'the key steps nothing');
  const bake = bakeRide(live, options);
  assert.equal(bake.data.key, key);
  assert.equal(
    bakeRide(await fresh(), { ...options, deck: false }).data.key,
    key,
    'the deck does not change the poses or their key',
  );
  // Each frame's deck is what a live ride advanced to that frame's time reads.
  const check = await fresh();
  let decks = 0;
  for (const f of [3, 10, 25, 48]) {
    const t = (bake.data.first + f) / 24;
    check.advance(t);
    const want = check.hulls.deckSurface(check.body(0).row),
      got = bake.deck(0, t);
    assert.equal(got === undefined, want === undefined, `frame ${f}`);
    if (!want) continue;
    decks++;
    assert.deepEqual(
      [got.nx, got.nz, got.x0, got.z0, got.dx, got.dz],
      [want.nx, want.nz, want.x0, want.z0, want.dx, want.dz],
    );
    assert.deepEqual(got.height, want.height);
    assert.deepEqual(got.depth, Float64Array.from(Float32Array.from(want.depth)), 'depths kept as f32');
  }
  assert.ok(decks >= 3, 'the deck is read once the ride has stepped');
  // The bytes round-trip, poses and decks, and a ride of other inputs refuses them.
  const back = decodeRideBake(encodeRideBake(bake), await fresh());
  assert.deepEqual(back.data, bake.data);
  for (const t of [5.5, 6.2, 7]) assert.deepEqual(back.deck(0, t), bake.deck(0, t));
  assert.deepEqual(back.hullAt(0, 6.1), bake.hullAt(0, 6.1));
  const other = await ride(
    wave,
    { heading: 121, speed: 6, position: [0, 0], draft: LAKER.draft },
    { start: 5, seaOffset: 3600 },
  );
  assert.throws(() => decodeRideBake(encodeRideBake(bake), other), /other inputs/);
  assert.throws(() => decodeRideBake(new Uint8Array(16), other), /MRB1/);
  // A bake without decks stores none.
  const plain = bakeRide(await fresh(), { rate: { num: 24, den: 1 }, frames: 5 });
  assert.equal(decodeRideBake(encodeRideBake(plain), await fresh()).deck(0, 5.1), undefined);
});

test('KB-RIDE-FITTINGKEY1: a ride read from its hull parts keys only the hull, so a re-exported fitting keeps the bake', async () => {
  // A render model carries fittings past the hull: a bow pole, an ensign staff, lettering. Read as hull (no `parts`) a
  // pole sets the hull's length and origin, so every cosmetic export of a fitting changed the ride and threw away its
  // bake (the Fitzgerald's steering pole made her 227.8 m long, not 222.2). Naming the hull parts keys the hull alone.
  const hull = model.primitives[0],
    // A thin primitive (20 floats a vertex, as gltf/pbr lays it out) from min to max, named `name`.
    fitting = (name, min, max) => {
      const v = [];
      for (let c = 0; c < 8; c++)
        v.push(c & 1 ? max[0] : min[0], c & 2 ? max[1] : min[1], c & 4 ? max[2] : min[2], ...new Array(17).fill(0));
      const quads = [
        [0, 4, 6, 2],
        [1, 3, 7, 5],
        [0, 1, 5, 4],
        [2, 6, 7, 3],
        [0, 2, 3, 1],
        [4, 5, 7, 6],
      ];
      return {
        vertices: Float32Array.from(v),
        indices: Uint32Array.from(quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d])),
        node: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], name },
      };
    },
    bow = -LAKER.length / 2,
    withPole = (reach) => ({
      primitives: [
        hull,
        fitting('Bow pole', [bow - reach, 10, -0.1], [bow, 10.4, 0.1]),
        fitting('Name', [0, 9, 11.45], [8, 10, 11.47]),
      ],
    }),
    sea = regularSea(SpectralSea, { amplitude: 0.5, frequency: 0.1 }).sea,
    options = { rate: { num: 24, den: 1 }, frames: 4 },
    key = async (m, ship = {}) => rideBakeKey(await ride(sea, { model: m, ...ship }), options),
    parts = /^Hull$/;
  // A fitting changed (a longer pole, as a re-export might move it): read as hull, the key moves; with parts, it keeps.
  assert.notEqual(await key(withPole(4)), await key(withPole(6)), 'every part read as hull: a fitting moves the key');
  const kept = await key(withPole(4), { parts });
  assert.equal(await key(withPole(6), { parts }), kept, 'a fitting outside the hull parts keeps the key');
  assert.equal(await key(model, { parts }), kept, 'with no fittings at all, the same key');
  // The ride's real inputs still move it: the hull's breadth, and her mass (her draught and her loading's GM).
  const wider = {
    primitives: [{ ...hull, vertices: Float32Array.from(hull.vertices, (x, i) => (i % 20 === 2 ? x * 1.01 : x)) }],
  };
  assert.notEqual(await key(wider, { parts }), kept, 'a wider hull');
  assert.notEqual(await key(withPole(4), { parts, draft: LAKER.draft + 0.1 }), kept, 'more mass: a deeper draught');
  assert.notEqual(await key(withPole(4), { parts, metacentricHeight: GM + 0.2 }), kept, 'another loading');
  // The hull read from its parts is the hull's own length.
  const read = readHull(withPole(6), { forward: [-1, 0, 0], draft: LAKER.draft, parts });
  assert.ok(Math.abs(read.length - LAKER.length) < 0.5, `${read.length} m`);
});
