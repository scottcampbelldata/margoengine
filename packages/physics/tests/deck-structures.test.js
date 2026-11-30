// Green water on a deck with what stands on it (SEA-11, J1 for the Fitzgerald film): hatch coamings, a bulwark and its
// freeing ports in `stepDeck`, the water's load held with the hull's motion (`heldDeckLoad`), and seeking.
// Closed forms: Ritter's dam break over a dry bed (Ritter 1892; Stoker, *Water Waves*, 1957), a front at depth e moving
// at 2 sqrt(g h0) - 3 sqrt(g e); a lake at rest behind a step; the broad-crested weir's sqrt(g) (2H/3)^1.5 a metre
// (Henderson, *Open Channel Flow*, 1966) draining a deck through ports quasi-statically,
// t = 2 L (H1^-1/2 - H0^-1/2) / (f sqrt(g) (2/3)^1.5); hydrostatics rho g h under a deep sea.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { HullSolver, SEA_WATER, deckWith, heldDeckLoad, stepDeck } from '../dist/seakeeping.js';
import { PhysicsWorld, RigidSolver } from '../dist/world.js';
import { seekEqualsContinuous } from './coupling/harness.js';

await Physics.load();
const g = 9.81;
const air = () => [0, 0, 0];
const walls = () => [Number.NaN, 0, 0];

/** A flat deck strip: nx cells along x of size dx, nz across of size dz, at height 0. */
const flat = (nx, nz, dx, dz) => ({ nx, nz, x0: 0, z0: 0, dx, dz, height: new Float64Array(nx * nz) });
const volume = (deck, w) => w.slice(0, deck.nx * deck.nz).reduce((a, b) => a + b, 0) * deck.dx * deck.dz;

test("J1 deck water: a dam breaking over a dry deck runs out at Ritter's front speed, within 5 percent", () => {
  // The front taken where the depth falls to a share e of the dam's, whose Ritter speed is (2 - 3 sqrt(e)) sqrt(g h0),
  // over 0.15 s to 0.3 s so the start's smear cancels. The first-order scheme smears the thin tip and converges on it at
  // first order: at e = 1 percent, 11.7, 6.7 and 2.8 percent slow at 400, 800 and 1600 cells; at e = 5 percent, 1.4
  // percent fast at 800 cells.
  const front = (nx, e) => {
    const h0 = 0.4,
      deck = flat(nx, 1, 4 / nx, 0.1),
      w = new Float64Array(3 * nx);
    for (let i = 0; i < nx / 4; i++) w[i] = h0;
    const at = () => {
      let last = 0;
      for (let i = 0; i < nx; i++) if (w[i] > e * h0) last = i;
      const a = w[last],
        b = w[last + 1] ?? 0;
      return (last + 0.5 + (a - e * h0) / (a - b)) * deck.dx;
    };
    for (let s = 0; s < 15; s++) stepDeck(deck, w, [0, -g, 0], walls, 0.01);
    const x1 = at();
    for (let s = 0; s < 15; s++) stepDeck(deck, w, [0, -g, 0], walls, 0.01);
    return (at() - x1) / 0.15 / ((2 - 3 * Math.sqrt(e)) * Math.sqrt(g * h0)) - 1;
  };
  for (const [nx, e] of [
    [1600, 0.01],
    [800, 0.05],
  ]) {
    const error = front(nx, e);
    assert.ok(Math.abs(error) <= 0.05, `${nx} cells, the ${e} front: ${error} off Ritter's speed`);
  }
  assert.ok(front(800, 0.01) > front(400, 0.01), 'and it converges as the grid refines');
});

test('J1 deck water: a hatch coaming holds a sheet shallower than itself and floods over a deeper one', () => {
  // Water on the first 20 cells, a 0.3 m coaming over cells 20 to 24, dry deck after it; walls all round.
  const run = (depth) => {
    const base = flat(60, 1, 0.05, 1),
      deck = deckWith(base, { coamings: [{ x: [1.0, 1.25], z: [0, 1], height: 0.3 }] }),
      w = new Float64Array(180);
    for (let i = 0; i < 20; i++) w[i] = depth;
    for (let s = 0; s < 120; s++) stepDeck(deck, w, [0, -g, 0], walls, 1 / 60);
    let beyond = 0;
    for (let i = 25; i < 60; i++) beyond += w[i] * 0.05;
    return { beyond, deck };
  };
  const held = run(0.25),
    flooded = run(0.5);
  assert.equal(held.beyond, 0, 'a 0.25 m sheet stays behind a 0.3 m coaming');
  assert.ok(flooded.beyond > 0.05, `a 0.5 m sheet sends ${flooded.beyond} m^2 over the coaming`);
  assert.ok(held.deck.height[22] === 0.3 && held.deck.height[19] === 0, 'the coaming raises only its own cells');
});

test("J1 deck water: the edges' ledger closes, what came aboard less what went overboard is what is on deck", () => {
  // Sea 0.3 m over the -z edge of a deck with a 0.1 m bulwark and ports on the +z side; the rest open to the air.
  const deck = deckWith(flat(16, 8, 0.25, 0.25), { bulwark: 0.1, ports: [{ x: [1, 3], side: 1, open: 0.5 }] }),
    w = new Float64Array(3 * 16 * 8),
    ledger = { aboard: 0, overboard: 0 };
  let returned = 0;
  for (let s = 0; s < 240; s++)
    returned += stepDeck(deck, w, [0.4, -g, 0], (_x, z) => (z < 1e-9 && s < 120 ? [0.3, 0, 1] : [0, 0, 0]), 1 / 120, undefined, ledger);
  const on = volume(deck, w);
  assert.ok(ledger.aboard > 0.1 && ledger.overboard > 0.05, `aboard ${ledger.aboard}, overboard ${ledger.overboard}`);
  assert.ok(Math.abs(returned - ledger.aboard) <= 1e-12 * ledger.aboard, 'the step reports the same inflow');
  assert.ok(
    Math.abs(ledger.aboard - ledger.overboard - on) <= 1e-9 * ledger.aboard,
    `in ${ledger.aboard} - out ${ledger.overboard} against ${on} on deck`,
  );
});

test("J1 deck water: a deck drains through its freeing ports in the broad-crested weir's time", () => {
  // A 2 m deck across, 0.2 m of water, a 0.5 m bulwark, ports open a tenth of the +z side, the sea below the deck.
  // Quasi-static (the drain is 30 times the sheet's wave crossing): t from 0.2 m to 0.05 m. Measured: 2.1 percent long.
  const L = 2,
    nz = 40,
    deck = deckWith(flat(1, nz, 1, L / nz), { bulwark: 0.5, ports: [{ x: [0, 1], side: 1, open: 0.1 }] }),
    w = new Float64Array(3 * nz).fill(0.2, 0, nz),
    dt = 1 / 60,
    side = (x, z) => (z > L - 1e-9 ? [0, 0, 0] : [Number.NaN, 0, 0]);
  let t = 0;
  while (volume(deck, w) / L > 0.05 && t < 200) {
    stepDeck(deck, w, [0, -g, 0], side, dt);
    t += dt;
  }
  const weir = (2 * L * (0.05 ** -0.5 - 0.2 ** -0.5)) / (0.1 * Math.sqrt(g) * (2 / 3) ** 1.5);
  assert.ok(Math.abs(t - weir) <= 0.03 * weir, `drained in ${t} s against the weir's ${weir} s`);
  // Without ports the bulwark keeps it all.
  const closed = deckWith(flat(1, nz, 1, L / nz), { bulwark: 0.5 }),
    kept = new Float64Array(3 * nz).fill(0.2, 0, nz);
  for (let s = 0; s < 600; s++) stepDeck(closed, kept, [0, -g, 0], side, dt);
  assert.ok(Math.abs(volume(closed, kept) - 0.4) < 1e-12, 'a closed bulwark holds the water');
});

test('J1 deck water: a deck without structures steps exactly as before', () => {
  const deck = flat(12, 6, 0.3, 0.3),
    a = new Float64Array(3 * 72),
    b = new Float64Array(3 * 72);
  assert.equal(deckWith(deck, undefined), deck, 'no structures: the same deck');
  const empty = deckWith(deck, {});
  assert.equal(empty.edges, undefined, 'empty structures add no edges');
  const sea = (_x, z) => (z < 1e-9 ? [0.2, 0.3, 0.5] : [0, 0, 0]);
  for (let s = 0; s < 90; s++) {
    stepDeck(deck, a, [0.3, -g, 0.1], sea, 1 / 60);
    stepDeck(empty, b, [0.3, -g, 0.1], sea, 1 / 60, undefined, { aboard: 0, overboard: 0 });
  }
  assert.deepEqual(Array.from(b), Array.from(a), 'bit for bit, with a ledger or without');
});

test('J1 deck water: the held load is the hydrostatic weight at rest, and never feeds the motion back late', () => {
  // A free hull of 1 t with 30 t of water on its deck and no other load falls with its water at g: the held load is
  // M_w (g - a) . n = 0 for a = g, not the 30 g a late weight would put on it.
  const masses = [3e4],
    arms = [0, 0, 0],
    free = heldDeckLoad({
      mass: 1000,
      inertia: [1e3, 0, 0, 0, 1e3, 0, 0, 0, 1e3],
      normal: [0, 1, 0],
      gravity: [0, -g, 0],
      masses,
      arms,
      others: [0, 0, 0, 0, 0, 0],
    });
  for (const v of free) assert.ok(Math.abs(v) < 1e-9, `free fall holds ${free}`);
  // Held up by the sea (others = the buoyancy of hull and water), the deck carries its water's weight.
  const resting = heldDeckLoad({
    mass: 1000,
    inertia: [1e3, 0, 0, 0, 1e3, 0, 0, 0, 1e3],
    normal: [0, 1, 0],
    gravity: [0, -g, 0],
    masses,
    arms: [2, 0, 0],
    others: [0, 31000 * g, 0, 0, 0, 3e4 * g * 2],
  });
  assert.ok(Math.abs(resting[1] + 3e4 * g) < 1e-6 && Math.abs(resting[5] + 2 * 3e4 * g) < 1e-6, `${resting}`);
});

/** A box mesh of `size` about (0, oy, 0), each face n by n cells, wound outward. */
function boxMesh([sx, sy, sz], n = 4, oy = 0) {
  const h = [sx / 2, sy / 2, sz / 2],
    vertices = [],
    indices = [];
  for (const [axis, sign] of [
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [2, 1],
    [2, -1],
  ]) {
    const [u, v] = [0, 1, 2].filter((a) => a !== axis),
      first = vertices.length / 3;
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= n; j++) {
        const p = [0, 0, 0];
        p[axis] = sign * h[axis];
        p[u] = -h[u] + (2 * h[u] * i) / n;
        p[v] = -h[v] + (2 * h[v] * j) / n;
        vertices.push(p[0], p[1] + oy, p[2]);
      }
    const at = (i, j) => first + i * (n + 1) + j;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++)
        for (const t of [
          [at(i, j), at(i + 1, j), at(i + 1, j + 1)],
          [at(i, j), at(i + 1, j + 1), at(i, j + 1)],
        ]) {
          const p = t.map((k) => [vertices[3 * k], vertices[3 * k + 1] - oy, vertices[3 * k + 2]]),
            e1 = [0, 1, 2].map((c) => p[1][c] - p[0][c]),
            e2 = [0, 1, 2].map((c) => p[2][c] - p[0][c]),
            nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          indices.push(...(nrm[axis] * sign > 0 ? t : [t[0], t[2], t[1]]));
        }
  }
  return { vertices, indices };
}

function join(...meshes) {
  const vertices = [],
    indices = [];
  for (const m of meshes) {
    const k = vertices.length / 3;
    vertices.push(...m.vertices);
    indices.push(...m.indices.map((i) => i + k));
  }
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

/** A 4 by 1 by 2 m box hull at `position` turned `pitch` about z (bow, +x, down), with green water, in a still sea. */
function hullWorld({
  density,
  position,
  pitch = 0,
  velocity = [0, 0, 0],
  mesh,
  deck,
  size = [2, 0.5, 1],
  rate = { num: 60, den: 1 },
}) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60 }),
    body = physics.addBody(null, {
      position,
      rotation: [0, 0, Math.sin(-pitch / 2), Math.cos(-pitch / 2)],
      linearVelocity: velocity,
      colliders: { shape: 'box', halfExtents: size, mass: density * SEA_WATER * 8 * size[0] * size[1] * size[2] },
    }),
    hull = new HullSolver(),
    world = new PhysicsWorld({ rate })
      .add(new RigidSolver(), { physics })
      .add(hull, {
        hulls: [{ row: body.row, mesh: mesh ?? join(boxMesh([4, 1, 2])), ...(deck ? { deck } : {}) }],
        sea: { density: SEA_WATER, elevation: () => 0 },
      })
      .couple(['hull', 'rigid'], 'staggered');
  return Object.assign(world, { body, hull });
}

test('J1 deck water: a long hull diving bow first, its bow 50 m down and its stern in the air, stays bounded and hydrostatic', () => {
  // 120 by 1 by 2 m, nine tenths as dense as the sea, pitched 0.43 rad so the bow is 50 m under and the stern clear. The
  // sea floods the deck from the bow aft. Before the held load the 400 t of water on its 216 t deck fed its motion back a
  // step late at twice its mass, the runaway seen at 5459 m/s in a second. Now: its speed stays under its free rise from
  // rest at its buoyancy's acceleration over the 3 s, and the flooded cells hold the sea's head along the deck's normal.
  const pitch = 0.43,
    world = hullWorld({
      density: 0.9,
      position: [0, -60 * Math.sin(pitch) + 1, 0],
      pitch,
      mesh: join(boxMesh([120, 1, 2], 8)),
      size: [60, 0.5, 1],
    });
  let fastest = 0;
  for (let f = 1; f <= 180; f++) {
    world.advance(f);
    const v = world.body.linearVelocity;
    assert.ok(v.every(Number.isFinite), `finite at step ${f}`);
    fastest = Math.max(fastest, Math.hypot(...v));
  }
  const bound = (1 / 0.9 - 1) * g * 3;
  assert.ok(fastest < bound, `the hull's fastest ${fastest} m/s against ${bound}`);
  const deck = world.hull.deckSurface(world.body.row),
    q = world.body.rotation,
    p = world.body.position;
  let checked = 0;
  for (let i = 0; i < deck.nx; i++) {
    const c = Math.floor(deck.nz / 2) * deck.nx + i,
      x = deck.x0 + (i + 0.5) * deck.dx,
      // The cell's height in the world: the body's y of (x, 0.5, 0), turned by its pitch about z.
      y = p[1] + 2 * (q[0] * q[1] + q[2] * q[3]) * x + (1 - 2 * (q[0] * q[0] + q[2] * q[2])) * 0.5;
    if (y > -10) continue;
    checked++;
    // The sheet's depth is along the deck's normal: a level sea over a deck pitched theta stands its vertical head over
    // cos(theta) deep along the normal. The sheet stands in the hull's frame, which still rises and turns at 3 s, so it
    // is a little shallower: measured 3 to 6 percent, most at the aft end; held within 10 percent.
    const head = -y / (1 - 2 * (q[0] * q[0] + q[2] * q[2]));
    assert.ok(Math.abs(deck.depth[c] - head) < 0.1 * head, `x ${x}: ${deck.depth[c]} m of water under ${head} m of head`);
  }
  assert.ok(checked > 10, `${checked} cells checked`);
});

test('J1 deck water: a light hull diving bow first with the sea over its fore deck stays bounded (was 10^5 m/s)', () => {
  // A tenth as dense as the sea, pitched one radian bow down, 1.5 m under, going down at 2 m/s. Before the held load it
  // reached -107022 m/s at the 18th step. Now it surfaces: no faster than its buoyancy's rise from rest,
  // sqrt(2 (rho V / m - 1) g d) for the 1.5 m up to the surface, and its deck water drains off.
  const world = hullWorld({ density: 0.1, position: [0, -1.5, 0], pitch: 1, velocity: [1, -2, 0] });
  let fastest = 0;
  for (let f = 1; f <= 180; f++) {
    world.advance(f);
    const v = world.body.linearVelocity;
    assert.ok(v.every(Number.isFinite), `finite at step ${f}`);
    fastest = Math.max(fastest, Math.hypot(...v));
  }
  const rise = Math.sqrt(2 * (1 / 0.1 - 1) * g * 3) + 2;
  assert.ok(fastest < rise, `fastest ${fastest} m/s against ${rise}`);
});

test('J1 deck water: a hull with coamings, bulwark and ports seeks and replays bit for bit', () => {
  seekEqualsContinuous(() =>
    hullWorld({
      density: 0.6,
      position: [0, -0.2, 0],
      pitch: 0.3,
      velocity: [0.5, -1, 0],
      deck: {
        coamings: [{ x: [-0.8, 0.8], z: [-0.5, 0.5], height: 0.15 }],
        bulwark: 0.1,
        ports: [{ x: [-1.5, 1.5], open: 0.3 }],
      },
      rate: { num: 24, den: 1 },
    }),
  );
});

test('J1 deck water: a hull given no deck structures runs exactly as one given an empty set', () => {
  const plain = hullWorld({ density: 0.6, position: [0, -0.2, 0], pitch: 0.3, velocity: [0.5, -1, 0] }),
    empty = hullWorld({ density: 0.6, position: [0, -0.2, 0], pitch: 0.3, velocity: [0.5, -1, 0], deck: {} });
  for (let f = 1; f <= 60; f++) {
    plain.advance(f);
    empty.advance(f);
  }
  assert.equal(empty.hash(), plain.hash());
  assert.ok(plain.hull.deckSurface(plain.body.row).depth.some((h) => h > 0), 'the sea came aboard');
});
