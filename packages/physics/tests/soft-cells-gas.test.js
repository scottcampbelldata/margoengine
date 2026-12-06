// Gas inside a shell of cells (P8, SOFT-04 and SOFT-06, point 2): `setGasPressure` on a body of vertex-block cells that
// close around a cavity fills the cavity with the isothermal gas of a triangle shell, solved in the cells' own sweep
// (soft-kernel/src/vertex_block.rs, `cell_gas`).
//
// Closed form: Lame's thick-walled sphere under inner pressure (Timoshenko and Goodier, Theory of Elasticity, 3rd ed.,
// 1970, section 136), its pressure set by the gas's own expansion, met to first order in the mesh size.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { CellMaterial, SoftBodies, SoftBodyDesc } from '../dist/soft.js';
import { PhysicsWorld, RigidSolver, SoftSolver } from '../dist/world.js';

await Physics.load();

const AMBIENT = 101325,
  RATE = 240;

/** An icosphere of radius 1, `levels` times split, outward wound. */
function icosphere(levels) {
  const t = (1 + Math.sqrt(5)) / 2,
    positions = [
      [-1, t, 0],
      [1, t, 0],
      [-1, -t, 0],
      [1, -t, 0],
      [0, -1, t],
      [0, 1, t],
      [0, -1, -t],
      [0, 1, -t],
      [t, 0, -1],
      [t, 0, 1],
      [-t, 0, -1],
      [-t, 0, 1],
    ].map((p) => p.map((v) => v / Math.hypot(...p)));
  let faces = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];
  for (let level = 0; level < levels; level++) {
    const middle = new Map(),
      next = [],
      mid = (a, b) => {
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        if (!middle.has(key)) {
          const p = [0, 1, 2].map((k) => positions[a][k] + positions[b][k]),
            n = Math.hypot(...p);
          middle.set(key, positions.push(p.map((v) => v / n)) - 1);
        }
        return middle.get(key);
      };
    for (const [a, b, c] of faces) {
      const [ab, bc, ca] = [mid(a, b), mid(b, c), mid(c, a)];
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  return { positions, faces };
}

/**
 * A hollow ball of cells from radius `a` to `b`: `layers` shells of prisms over an icosphere, each prism cut into three
 * tetrahedra with the diagonal of each side running from its lower-numbered corner up, so neighbours' cuts match.
 */
function hollowBall(levels, layers, a, b, at = [0, 0, 0]) {
  const unit = icosphere(levels),
    n = unit.positions.length,
    positions = [],
    cells = [];
  for (let l = 0; l <= layers; l++) {
    const r = a + ((b - a) * l) / layers;
    for (const p of unit.positions) positions.push(...p.map((v, k) => v * r + at[k]));
  }
  for (let l = 0; l < layers; l++)
    for (const face of unit.faces) {
      const s = face.indexOf(Math.min(...face)),
        [p, q, r] = [face[s], face[(s + 1) % 3], face[(s + 2) % 3]].map((v) => v + l * n);
      if (q < r) cells.push(p, q, r, r + n, p, q, r + n, q + n, p, q + n, r + n, p + n);
      else cells.push(p, q, r, q + n, p, q + n, r, r + n, p, q + n, r + n, p + n);
    }
  return { positions, cells };
}

const material = (overrides = {}) =>
  Object.assign(new CellMaterial(), { youngsModulus: 1e6, poissonRatio: 0.3, deformationDamping: 0, ...overrides });

async function world(options = {}) {
  const physics = new Physics(null, { fixedTimestep: 1 / RATE }),
    soft = await SoftBodies.attach(physics, { substeps: 4, iterations: 8, ...options });
  return { physics, soft };
}

const filled = (ball, gauge, cells = material()) =>
  new SoftBodyDesc(ball.positions)
    .setCells(ball.cells, cells)
    .setSurface()
    .setSolver('vertex-block')
    .setGasPressure({ pressure: AMBIENT + gauge })
    .setParticleRadius(0)
    .setAirDrag(false)
    .setGravityScale(0);

// --- Lame's sphere -----------------------------------------------------------------------------------------------------

const A = 0.5,
  B = 1,
  E = 1e6,
  NU = 0.3,
  FILL = 1e3;

/**
 * The cavity's radial strain u(a) / a once the gas has blown the ball up. Lame (no pressure outside; the cells' rest
 * shape is their shape in the air, so the gas loads them by its gauge pressure): u(a) / a = k p with
 * k = a^3 ((1 - 2 nu) a + (1 + nu) b^3 / (2 a^2)) / (E (b^3 - a^3) a), and the gas filled to FILL over the air at rest
 * holds p = (p_air + FILL) / (1 + k p)^3 - p_air: solved by its fixed point.
 */
function lame() {
  const k = ((A ** 3 / (E * (B ** 3 - A ** 3))) * ((1 - 2 * NU) * A + ((1 + NU) * B ** 3) / (2 * A ** 2))) / A;
  let p = FILL;
  for (let i = 0; i < 100; i++) p = (AMBIENT + FILL) / (1 + k * p) ** 3 - AMBIENT;
  return { strain: k * p, gauge: p };
}

async function inflate(levels, layers) {
  const { physics, soft } = await world(),
    body = soft.create(filled(hollowBall(levels, layers, A, B), FILL).setLinearDamping(5)),
    v0 = body.gasState().volume;
  // The breathing mode rings at about 30 Hz: 300 steps at 5 per second of damping leave e^-6 of it.
  for (let i = 0; i < 300; i++) physics.step();
  const state = body.gasState();
  physics.dispose();
  return { strain: Math.cbrt(state.volume / v0) - 1, gauge: state.pressure - state.ambientPressure };
}

test("gas in a shell of cells blows it up to Lame's thick-walled sphere, converging as the mesh is refined", async () => {
  const exact = lame(),
    // Halving the cells' size each way (one split of the icosphere and twice the layers through the wall).
    coarse = await inflate(1, 2),
    fine = await inflate(2, 4),
    [ec, ef] = [coarse.strain / exact.strain - 1, fine.strain / exact.strain - 1];
  // Linear tetrahedra are too stiff, never too soft, and their error falls at least in proportion to their size (first
  // order, the energy norm's rate; a volume, a smooth functional of the displacement, does better): halving the size at
  // least halves the error, with the same sign. That bounds the fine mesh's error by the change between the two meshes.
  // Measured: -17.3 % and -5.3 %.
  assert.ok(ec < 0 && ef < 0, `stiff, not soft: ${ec}, ${ef}`);
  assert.ok(Math.abs(ef) <= Math.abs(ec) / 2, `the error falls with the size: ${ec} to ${ef}`);
  // The gas's pressure falls by what the volume gained, Boyle's law at the strain the cells hold.
  const expected = (AMBIENT + FILL) / (1 + fine.strain) ** 3 - AMBIENT;
  assert.ok(Math.abs(fine.gauge - expected) <= 1e-3 * expected, `${fine.gauge} Pa against ${expected} Pa`);
  assert.ok(fine.gauge > exact.gauge && fine.gauge < FILL, `between the closed form and the fill: ${fine.gauge} Pa`);
});

// --- State and determinism ---------------------------------------------------------------------------------------------

test('a filled ball of cells reports its gas, refills, and replays bit for bit after a snapshot', async () => {
  const make = async () => {
    const physics = new Physics(null, { fixedTimestep: 1 / RATE });
    physics.addBody(null, {
      type: 'fixed',
      position: [0, -1, 0],
      colliders: { shape: 'box', halfExtents: [3, 0.5, 3] },
    });
    const soft = await SoftBodies.attach(physics, { substeps: 4, iterations: 8 }),
      body = soft.create(filled(hollowBall(1, 1, 0.3, 0.4), 2e4, material({ youngsModulus: 2e5 })).setGravityScale(1)),
      world = new PhysicsWorld({ rate: { num: RATE, den: 1 } })
        .add(new RigidSolver(), { physics })
        .add(new SoftSolver(), { soft })
        .couple(['soft', 'rigid'], 'staggered');
    return { world, body, physics };
  };
  const a = await make(),
    b = await make();
  assert.ok(Math.abs(a.body.gasState().pressure - (AMBIENT + 2e4)) < 1, 'filled to its pressure');
  assert.equal(a.body.gasState().ambientPressure, AMBIENT);
  // Dropped onto the ground: the same run twice is the same to the bit, and so is the rest of a run restored.
  a.world.advance(60);
  b.world.advance(60);
  assert.equal(a.world.hash(), b.world.hash(), 'two runs that did the same agree');
  const saved = a.world.takeSnapshot();
  a.world.advance(90);
  const expected = a.world.hash();
  a.world.restoreSnapshot(saved.bytes);
  assert.equal(a.world.hash(), saved.hash);
  a.world.advance(90);
  assert.equal(a.world.hash(), expected, 'the restored world steps to the same bits');
  assert.ok(a.body.particlePositions().every(Number.isFinite));
  // Refilled on the body, the gas stays in the cells' sweep and the new pressure holds.
  a.body.setGasPressure({ pressure: AMBIENT + 5e4 });
  assert.ok(Math.abs(a.body.gasState().pressure - (AMBIENT + 5e4)) < 1);
  for (const r of [a, b]) r.physics.dispose();
});

// --- A shell of cells with edges ---------------------------------------------------------------------------------------

// KB-SOFT-VBDEDGES1: a body of vertex-block cells that also has rigid edges (its outer triangles, built with `trimesh`)
// gained energy at fine pieces, its breathing growing to 15% of its radius in 200 steps at 16 pieces, because the edges
// were projected before each sweep and the piece ended off them. Bound: nothing does work on the body (no gravity, no
// contact, no gas), it starts at rest shape, and damping and projections only take energy, so its kinetic energy can
// never exceed what it was given.
test('a shell of vertex-block cells with rigid edges never gains energy, at any number of pieces', async () => {
  const ball = hollowBall(1, 2, A, B),
    unit = icosphere(1),
    skin = unit.faces.flat().map((v) => v + 2 * unit.positions.length);
  for (const substeps of [1, 4, 16]) {
    const { physics, soft } = await world({ substeps }),
      desc = SoftBodyDesc.trimesh(ball.positions, skin, { bending: false })
        .setShapeMatching(false)
        .setCells(ball.cells, material({ density: 1000 }))
        .setSolver('vertex-block')
        .setParticleRadius(0)
        .setAirDrag(false)
        .setLinearDamping(5)
        .setGravityScale(0),
      body = soft.create(desc),
      masses = desc.resolvedMasses(),
      count = masses.length,
      energy = () => {
        let sum = 0;
        for (let i = 0; i < count; i++)
          sum += 0.5 * masses[i] * body.particleVelocity(i).reduce((s, v) => s + v * v, 0);
        return sum;
      };
    // A breathing kick: every particle moves out at a tenth of its distance from the centre per second.
    for (let i = 0; i < count; i++)
      body.setParticleVelocity(
        i,
        body.particlePosition(i).map((v) => 0.1 * v),
      );
    const given = energy();
    let most = 0;
    for (let step = 0; step < 200; step++) {
      physics.step();
      most = Math.max(most, energy());
    }
    assert.ok(most <= given, `${substeps} pieces: kinetic energy ${most} J past the ${given} J given`);
    physics.dispose();
  }
});

// --- Refusals ----------------------------------------------------------------------------------------------------------

test('gas in cells is refused, with the fix, where its wall could open or there is no single cavity', async () => {
  const { physics, soft } = await world(),
    ball = hollowBall(1, 1, 0.3, 0.4),
    refused = (desc, pattern) =>
      assert.throws(
        () => soft.create(desc),
        (e) => e.code === 'unsupported' && pattern.test(e.message),
      );
  refused(filled(ball, 1e4).setSolver('fem'), /setSolver\('vertex-block'\)/);
  refused(filled(ball, 1e4, material({ tearStrain: 0.5 })), /stays whole/);
  refused(filled(ball, 1e4, material({ yieldStrain: 0.5 })), /stays whole/);
  const solid = SoftBodyDesc.solid([0, 0, 0], 0.1, [2, 2, 2])
    .setSolver('vertex-block')
    .setGasPressure({ pressure: AMBIENT + 1e4 });
  refused(solid, /needs a cavity/);
  const other = hollowBall(1, 1, 0.3, 0.4, [2, 0, 0]),
    n = ball.positions.length / 3,
    two = {
      positions: [...ball.positions, ...other.positions],
      cells: [...ball.cells, ...other.cells.map((v) => v + n)],
    };
  refused(filled(two, 1e4), /close around 2/);
  // A filled ball's wall is not cut or torn.
  const body = soft.create(filled(ball, 1e4));
  assert.throws(
    () => body.tearCell(0),
    (e) => e.code === 'unsupported' && /cannot be cut or torn/.test(e.message),
  );
  assert.throws(
    () =>
      soft.cut(body, [
        [-1, 0, -1],
        [1, 0, -1],
        [0, 0, 1],
      ]),
    (e) => e.code === 'unsupported' && /cannot be cut or torn/.test(e.message),
  );
  // A body of cells made without gas is told how to have it.
  const empty = soft.create(
    new SoftBodyDesc(ball.positions).setCells(ball.cells, material()).setSurface().setSolver('vertex-block'),
  );
  assert.throws(
    () => empty.setGasPressure({ pressure: AMBIENT }),
    (e) => e.code === 'unsupported',
  );
  physics.dispose();
});
