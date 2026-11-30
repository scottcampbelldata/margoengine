// Structural collapse (BREAK-02, `StructureSolver`): elements joined by the applied element method's springs as compliant
// joints of the rigid world. A wall stands under its own weight; a cantilever wall under a slowly rising pressure cracks at
// its base at the closed-form pressure (f_t + rho g H) t^2 / (3 H^2); a steel post yields at its plastic moment and turns on
// as a hinge; the exposed faces are published for the blast, which FIRE-04 loads face by face (a free-standing wall falls
// close to a charge and stands far from it); and the world seeks bit for bit.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { BlastSolver, ExplosionSolver, FACE_WORDS, facesField } from '../../dist/explosive.js';
import { GranularFlowSolver } from '../../dist/granular-flow.js';
import {
  brickHouse,
  brickHouseConnections,
  masonryWall,
  nailedJoint,
  STRUCTURAL_MATERIALS,
  StructureSolver,
  STRUCTURE_FACE_WORDS,
} from '../../dist/structure.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { seekEqualsContinuous } from './harness.js';

await Physics.load();

/** A column of `n` elements of `size` [x, y, z] m standing on the ground at y = 0. */
const column = (n, size, material) =>
  Array.from({ length: n }, (_, k) => ({
    position: [0, size[1] * (k + 0.5), 0],
    halfExtents: [size[0] / 2, size[1] / 2, size[2] / 2],
    material,
  }));

function make(elements, { rate = { num: 60, den: 1 }, push } = {}) {
  const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 }),
    structure = new StructureSolver('wall'),
    world = new PhysicsWorld({ rate, gravity: [0, -9.81, 0] }).add(new RigidSolver(), { physics });
  world.add(structure, { physics, elements, ground: 0 });
  if (push) physics.onBeforeStep?.(push);
  return { physics, structure, world };
}

test('a brick wall stands under its own weight', () => {
  const { structure, world } = make(column(8, [1, 0.5, 0.225], STRUCTURAL_MATERIALS.brickLime));
  world.advance(180);
  assert.equal(structure.damage, 0);
  assert.equal(structure.work.interfaces, 8);
  const base = structure.interfaces.find((f) => f.b === 0);
  // The base carries the wall's weight: rho g H over its face.
  const expected = 1800 * 9.81 * 4;
  assert.ok(Math.abs(base.normal - expected) < 0.02 * expected, `base stress ${base.normal} against ${expected}`);
});

test('a cantilever brick wall under a rising pressure cracks at its base at the closed-form pressure', () => {
  const H = 3,
    t = 0.225,
    m = STRUCTURAL_MATERIALS.brickLime,
    elements = column(6, [1, H / 6, t], m),
    { physics, structure, world } = make(elements);
  // A uniform pressure on the wall's face (its thickness runs along z), rising at 20 Pa/s: slow beside its own period.
  let pressure = 0,
    cracked = null;
  structure.onFailure((f) => {
    if (cracked === null) cracked = { pressure, index: f.index };
  });
  for (let frame = 1; frame <= 60 * 120 && cracked === null; frame++) {
    pressure = 20 * (frame / 60);
    // Forces persist on a rigid body until reset: this frame's pressure only.
    for (const body of structure.bodies) body.resetForces().addForce([0, 0, pressure * 1 * (H / 6)]);
    world.advance(frame);
  }
  const expected = ((m.tensile + m.density * 9.81 * H) * t * t) / (3 * H * H);
  assert.ok(cracked, 'the wall cracked');
  assert.equal(structure.interfaces[cracked.index].b, 0, 'at its base');
  assert.ok(
    Math.abs(cracked.pressure - expected) < 0.05 * expected,
    `cracked at ${cracked.pressure} Pa against ${expected}`,
  );
  void physics;
});

test('a steel post yields at its plastic moment and turns on as a hinge', () => {
  const L = 2,
    b = 0.05,
    steel = STRUCTURAL_MATERIALS.steelS275,
    elements = column(4, [b, L / 4, b], steel),
    { structure, world } = make(elements),
    plastic = (steel.yield * b * b * b) / 4;
  let force = 0,
    yielded = null;
  for (let frame = 1; frame <= 60 * 60; frame++) {
    force = 200 * (frame / 60);
    structure.bodies.at(-1).resetForces().addForce([force, 0, 0]);
    world.advance(frame);
    if (yielded === null && structure.interfaces.find((f) => f.b === 0).state === 'hinge') yielded = force;
    if (yielded !== null && force > 1.2 * yielded) break;
  }
  // The tip load whose moment at the base (lever L - half the top element) reaches f_y Z.
  const lever = L - L / 8,
    expected = plastic / lever;
  assert.ok(yielded !== null, 'the base yielded');
  assert.ok(Math.abs(yielded - expected) < 0.05 * expected, `yielded at ${yielded} N against ${expected}`);
});

test('a timber post bent by a load at its top cracks at its bending strength, and pulled straight at its tensile strength', () => {
  // Baltic timber (f_m 43 MPa, f_t 32 MPa), a post 2 m tall of 0.1 by 0.05 m in four elements. Bent about z by a rising
  // load along x at its top, its base cracks when M / S reaches f_m (S = 0.05 * 0.1^2 / 6), not at f_t, 26 percent sooner.
  const L = 2,
    timber = STRUCTURAL_MATERIALS.timberBaltic,
    S = (0.05 * 0.1 * 0.1) / 6,
    A = 0.05 * 0.1,
    lever = L - L / 8;
  const crackAt = (load, rate) => {
    const { structure, world } = make(column(4, [0.1, L / 4, 0.05], timber));
    let force = 0,
      cracked = null;
    structure.onFailure((f) => {
      if (cracked === null)
        cracked = {
          force,
          state: f.mode,
          base: structure.interfaces[f.index].b === 0,
        };
    });
    for (let frame = 1; frame <= 60 * 30 && cracked === null; frame++) {
      force = rate * (frame / 60);
      structure.bodies.at(-1).resetForces().addForce(load(force));
      world.advance(frame);
    }
    return cracked;
  };
  const bent = crackAt((f) => [f, 0, 0], 200),
    expected = (timber.bending * S) / lever;
  assert.ok(bent && bent.base && bent.state === 'cracked', `the base cracked (${JSON.stringify(bent)})`);
  assert.ok(Math.abs(bent.force - expected) < 0.05 * expected, `cracked at ${bent.force} N against ${expected}`);
  // Pulled up along its axis, a joint parts at f_t A (its joints carry the pull less the 11 N elements above each, all
  // within a frame's rise of the load, so any of them may go first).
  const pulled = crackAt((f) => [0, f, 0], 20000),
    tension = timber.tensile * A;
  assert.ok(pulled && pulled.state === 'cracked', `a joint parted (${JSON.stringify(pulled)})`);
  assert.ok(Math.abs(pulled.force - tension) < 0.05 * tension, `parted at ${pulled.force} N against ${tension}`);
});

test("a nailed joint slips along its load-slip curve: at its nails' slip modulus, then at their strength, parting at 15 mm", () => {
  // Two timber blocks 0.5 m across, 2 mm apart (no face of their own), the lower fixed, joined by four nails across the gap;
  // no gravity. Their load-slip curve (Eurocode 5's pair, bilinear): pushed along the joint at its point below the nails'
  // strength (4 x 0.98 kN) the block slips F / (4 K_ser) and stands; past it, it slides with the joint holding that strength
  // against the push (its acceleration (F - F_v) / m), and the joint parts once the block has slipped 15 mm, the slip at
  // which EN 26891's tests take a joint's strength.
  const nails = nailedJoint(4, 0.05),
    capacity = nails.material.cohesion * nails.section.area,
    timber = STRUCTURAL_MATERIALS.timberBaltic,
    mass = timber.density * 0.125;
  const push = (share) => {
    const physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: 1 / 60 }),
      structure = new StructureSolver('lap'),
      elements = [
        { position: [0, 0.25, 0], halfExtents: [0.25, 0.25, 0.25], material: timber, fixed: true },
        { position: [0, 0.752, 0], halfExtents: [0.25, 0.25, 0.25], material: timber },
      ],
      point = [0, 0.501, 0],
      world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, 0, 0] })
        .add(structure, {
          physics,
          elements,
          connections: [{ a: 0, b: 1, point, normal: [0, 1, 0], size: [0.1, 0.1], ...nails }],
        })
        .add(new RigidSolver(), { physics });
    let parted = null,
      before = 0,
      last = 0;
    structure.onFailure((f) => {
      if (parted === null) parted = { frame, mode: f.mode, slipped: structure.bodies[1].position[0], before };
    });
    let frame = 1;
    world.advance(60);
    for (frame = 61; frame <= 120 && parted === null; frame++) {
      const body = structure.bodies[1];
      // A steady push through the step (forces stay on a body until reset), at the joint's point.
      body.resetForces().addForceAtPoint([share * capacity, 0, 0], [body.position[0], 0.501, 0]);
      before = last;
      last = body.position[0];
      world.advance(frame);
    }
    return { parted, moved: structure.bodies[1].position[0] };
  };
  // Below its strength it holds, slipped as its nails' slip modulus says: F / (4 K_ser), 787 N/mm a nail (1.1 mm at 0.9).
  const stiffness = nails.material.slipModulus * nails.section.area;
  assert.ok(Math.abs(stiffness / (4 * 786.7e3) - 1) < 1e-3, `four nails' slip modulus ${stiffness} N/m`);
  for (const share of [0.5, 0.9]) {
    const held = push(share),
      slip = (share * capacity) / stiffness;
    assert.equal(held.parted, null, `at ${share} of its strength it holds`);
    assert.ok(Math.abs(held.moved / slip - 1) < 0.05, `slipped ${held.moved} m against ${slip}`);
  }
  // Past it, from the knee (its elastic slip at its strength) on to 15 mm at (F - F_v) / m.
  const slid = push(1.05),
    knee = capacity / stiffness,
    expected = Math.sqrt((2 * (0.015 - knee) * mass) / (0.05 * capacity));
  assert.ok(
    slid.parted && slid.parted.mode === 'slid',
    `past it, it slides and parts (${JSON.stringify(slid.parted)})`,
  );
  // Judged once a step: it parts at the first step that starts with it slipped past 15 mm.
  assert.ok(
    slid.parted.slipped >= 0.015 && slid.parted.before < 0.015,
    `once slipped ${slid.parted.slipped} m (${slid.parted.before} m the step before)`,
  );
  assert.ok(
    Math.abs((slid.parted.frame - 60) / 60 - expected) < 1.5 / 60 + 0.1 * expected,
    `after ${(slid.parted.frame - 60) / 60} s against ${expected} s`,
  );
});

test('a member joined at an angle keeps the turn it was built with', () => {
  // A timber rafter turned 40 degrees about x, its lower end on a fixed block by a connection (a birdsmouth's seat): its
  // joint holds the two at their built turn, so under no load it does not move. (A fixed joint with no frames held them to
  // one turn and wrenched the rafter round toward the block's.)
  const physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: 1 / 60 }),
    pitch = (40 * Math.PI) / 180,
    rotation = [-Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2)],
    timber = STRUCTURAL_MATERIALS.timberBaltic,
    elements = [
      { position: [0, -0.05, 0], halfExtents: [0.1, 0.05, 0.1], material: timber, fixed: true },
      {
        // Its underside's lower edge at the block's top middle, rising along +z.
        position: [0, 0.6 * Math.sin(pitch) + 0.05 * Math.cos(pitch), 0.6 * Math.cos(pitch) - 0.05 * Math.sin(pitch)],
        halfExtents: [0.025, 0.05, 0.6],
        rotation,
        material: timber,
      },
    ],
    structure = new StructureSolver('seat'),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, 0, 0] })
      .add(structure, {
        physics,
        elements,
        connections: [{ a: 0, b: 1, point: [0, 0, 0], normal: [0, 1, 0], size: [0.05, 0.05] }],
      })
      .add(new RigidSolver(), { physics });
  world.advance(120);
  const q = structure.bodies[1].rotation,
    turned = 2 * Math.asin(Math.min(1, Math.hypot(q[0] - rotation[0], q[1], q[2], q[3] - rotation[3]) / 2));
  assert.ok(turned < 1e-6, `it turned ${turned} rad`);
  assert.equal(structure.damage, 0);
});

test('the exposed faces are published for the blast, and the world seeks bit for bit', () => {
  const { structure, world } = make(column(3, [1, 1, 0.5], STRUCTURAL_MATERIALS.brickLime));
  world.advance(1);
  // Three stacked blocks on the ground: 4 sides each, and the top of the top one.
  assert.equal(structure.work.faces, 13);
  assert.equal(STRUCTURE_FACE_WORDS, 12);
  seekEqualsContinuous(
    () => make(column(4, [1, 0.5, 0.225], STRUCTURAL_MATERIALS.brickLime), { rate: { num: 24, den: 1 } }).world,
  );
});

/** A free-standing brick wall 3 m long and 2.7 m high facing a 100 kg charge `d` m away, loaded face by face by FIRE-04. */
function blasted(d, rate = { num: 60, den: 1 }) {
  const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 }),
    structure = new StructureSolver('wall'),
    source = new ExplosionSolver('charge'),
    blast = new BlastSolver(source.explosionsField, 'blast', { faces: structure.facesField }),
    elements = masonryWall({ start: [-1.5, 0, 0], along: 'x', length: 3, height: 2.7, thickness: 0.225 });
  // The structure before the RigidSolver (its bodies size the rigid world), the blast after it.
  const world = new PhysicsWorld({ rate, gravity: [0, -9.81, 0] })
    .add(source, { charges: [{ position: [0, 1, -d], time: 1.2, mass: 100 }] })
    .add(structure, { physics, elements, ground: 0, blastFrom: [0, -d] })
    .add(new RigidSolver(), { physics })
    .add(blast, { physics })
    .couple(['blast', 'rigid'], 'staggered');
  return { structure, blast, world, elements };
}

test("FIRE-04's blast loads the wall through the faces it publishes: close, it breaks and falls; far, it stands", () => {
  // Far is where the wave's positive impulse on the wall's front is under 0.8 of the impulse that cracks it (the cantilever's
  // modes, as the short-pulse test below takes it): below the impulsive limit it stands whatever the pressure. 100 kg at
  // 150 m puts 45 Pa s on it, five times that limit, and a free-standing wall goes over there; 800 m puts 7.1 Pa s, 0.86 of
  // it, so far is 1000 m.
  const brick = STRUCTURAL_MATERIALS.brickLime;
  let lo = 0,
    hi = 50;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (cantileverEdge(mid, { H: 2.7, t: 0.225, E: brick.youngs, rho: brick.density }) > brick.tensile) hi = mid;
    else lo = mid;
  }
  assert.equal(new StructureSolver('house').facesField.name, facesField('house').name);
  assert.equal(new StructureSolver('house').facesField.kind, facesField('house').kind);
  for (const [d, falls] of [
    [5, true],
    [1000, false],
  ]) {
    const { structure, blast, world } = blasted(d),
      start = structure.bodies.map((b) => [...b.position]);
    // The faces toward the charge (outward normal -z), picked as the wall stands before the blast: once thrown, an element's
    // face may look anywhere.
    world.advance(1);
    const built = structure.faces(),
      toward = [];
    for (let k = 0, i = 0; k < built.length; k += FACE_WORDS, i++) if (built[k + 6] < -0.99) toward.push(i);
    const area = toward.reduce((sum, i) => sum + built[i * FACE_WORDS + 7], 0);
    let impulse = 0;
    // The wave reaches 1000 m at about 4.2 s.
    for (let f = 2; f <= (falls ? 150 : 330); f++) {
      world.advance(f);
      impulse = Math.max(impulse, toward.reduce((sum, i) => sum + blast.faceLoad(i)[1], 0) / area);
    }
    const faces = structure.faces(),
      // Each takes the reflected wave.
      front = toward.map((i) => blast.faceLoad(i)[3]);
    if (!falls) assert.ok(impulse < 0.8 * lo, `${d} m: ${impulse} Pa s on the front, under 0.8 of ${lo}`);
    assert.ok(front.length > 0 && front.every((p) => p > 0), `${d} m: the front faces were loaded`);
    // Its width across the blast is the wall's 3 m, its depth along it the wall's thickness.
    assert.ok(
      Math.abs(faces[10] - 3) < 1e-9 && Math.abs(faces[11] - 0.225) < 1e-9,
      `envelope ${faces[10]} by ${faces[11]}`,
    );
    const moved = structure.bodies.filter(
      (b, i) => Math.hypot(b.position[0] - start[i][0], b.position[1] - start[i][1], b.position[2] - start[i][2]) > 0.3,
    ).length;
    if (falls) {
      assert.ok(structure.damage > 0.5, `${d} m: damage ${structure.damage}`);
      assert.ok(moved > structure.bodies.length / 2, `${d} m: ${moved} elements thrown`);
    } else {
      assert.equal(structure.damage, 0, `${d} m: the wall stands`);
      assert.equal(moved, 0);
    }
  }
});

test('the blasted wall seeks bit for bit', () => {
  seekEqualsContinuous(() => blasted(20, { num: 24, den: 1 }).world, { frames: 60, at: 30 });
});

/** A one-storey brick house 5 by 4 m on the ground, and a 20 t charge buried 20 m down `d` m off, loaded face by face. */
function buriedNear(d) {
  const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 }),
    structure = new StructureSolver('house'),
    source = new ExplosionSolver('charge'),
    blast = new BlastSolver(source.explosionsField, 'blast', { faces: structure.facesField }),
    house = { centre: [0, 0, 0], width: 5, depth: 4, storeys: 1, openings: false },
    elements = brickHouse(house);
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [40, 0.5, 40] },
  });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] })
    .add(source, { charges: [{ position: [-d, -20, 0], time: 1.2, mass: 20_000, depth: 20 }] })
    .add(structure, { physics, elements, connections: brickHouseConnections(house), ground: 0, blastFrom: [-d, 0] })
    .add(new RigidSolver(), { physics })
    .add(blast, { physics })
    .couple(['blast', 'rigid'], 'staggered');
  return { structure, world, elements };
}

test("only the envelope's faces are published: no inner face, none looking down at the ground, so a buried charge does not lift the house", () => {
  const { structure, world } = buriedNear(60),
    faces = structure.faces();
  // The room inside the walls: x and z within the inner faces, y below the wall top.
  const inside = (c) => Math.abs(c[0]) < 2.5 - 0.225 - 1e-6 && Math.abs(c[2]) < 2 - 0.225 - 1e-6 && c[1] < 2.7;
  let shielded = 0;
  for (let k = 0; k < faces.length; k += STRUCTURE_FACE_WORDS) {
    // A row of no area is a shielded element's: the structure's, loaded through no face.
    if (faces[k + 7] === 0) {
      shielded++;
      continue;
    }
    const c = [faces[k + 1], faces[k + 2], faces[k + 3]],
      n = [faces[k + 4], faces[k + 5], faces[k + 6]];
    assert.ok(n[1] > -0.5, `face ${k / STRUCTURE_FACE_WORDS} looks down at the ground (${n})`);
    // A wall's inner face points into the room: its centre a step along the normal lands inside it.
    assert.ok(!inside([c[0] + 0.05 * n[0], c[1] + 0.05 * n[1], c[2] + 0.05 * n[2]]), `face at ${c} faces the room`);
  }
  // The roof's joists stand inside the house, on no face of its envelope: each still has its row.
  assert.ok(shielded > 0, 'the shielded elements have rows of no area');
  // The charge 20 m down and 60 m off sends its wave up at the house; the published faces push it away and down, never up.
  const start = structure.bodies.map((b) => b.position[1]);
  world.advance(180);
  const rise = structure.bodies.reduce((s, b, i) => s + (b.position[1] - start[i]), 0) / start.length;
  assert.ok(rise < 0.1, `the house rose ${rise} m on the mean`);
});

/**
 * A brick wall 3 m long and 2.4 m high across a 40 by 20 m flat channel, and a body of mud 1.2 m deep running at it at
 * `speed` m/s (EARTH-02 loaded with `obstacles`), the wall's faces loaded by the mud and its reaction handed back.
 */
async function mudAgainstWall(speed, from = -16, to = -4) {
  const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 }),
    grid = { columns: 80, rows: 40, width: 40, depth: 20, centre: [0, 0] },
    flow = await GranularFlowSolver.load({ id: 'mud', obstacles: true }),
    structure = new StructureSolver('wall', { flow }),
    density = 1800;
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [30, 0.5, 30] },
  });
  // Mud 1.2 m deep from x = -16 to -4, running in +x; the wall stands at x = 0 across it, facing -x.
  const cells = grid.columns * grid.rows,
    depth = new Float64Array(cells),
    u = new Float64Array(cells);
  for (let j = 0; j < grid.rows; j++)
    for (let i = 0; i < grid.columns; i++) {
      const x = -20 + (i + 0.5) * 0.5;
      if (x > from && x < to) {
        depth[i + j * grid.columns] = 1.2;
        u[i + j * grid.columns] = speed;
      }
    }
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] })
    .add(flow, {
      grid,
      bed: 0,
      depth,
      velocity: [u, 0],
      density,
      friction: 0.1,
      poreSupport: 0.7,
    })
    .add(structure, {
      physics,
      elements: masonryWall({ start: [0, 0, -1.5], along: 'z', length: 3, height: 2.4, thickness: 0.225 }),
      ground: 0,
      settle: 0.2,
      flow: { grid, density },
    })
    .add(new RigidSolver(), { physics });
  return { flow, structure, world };
}

test('mud running at a wall pushes it with its stagnation and weight, and loses the momentum the wall gains', async () => {
  const { flow, structure, world } = await mudAgainstWall(6);
  for (let f = 1; f <= 150; f++) {
    world.advance(f);
    // What the wall has taken but the last step's reaction (the flow takes it at its next step) is what the flow gave up.
    const { total, last } = structure.flowImpulse,
      [px, pz] = flow.obstacleMomentum,
      given = [total[0] - last[0], total[2] - last[2]];
    assert.ok(
      Math.abs(px + given[0]) <= 1e-9 * Math.max(1, Math.abs(given[0])),
      `frame ${f}: x ${px} against ${given[0]}`,
    );
    assert.ok(
      Math.abs(pz + given[1]) <= 1e-9 * Math.max(1, Math.abs(given[1])),
      `frame ${f}: z ${pz} against ${given[1]}`,
    );
  }
  // The mud pushed the wall downstream (+x), hard enough to break it at 6 m/s.
  assert.ok(structure.flowImpulse.total[0] > 0, `impulse ${structure.flowImpulse.total}`);
  assert.ok(structure.damage > 0, `the wall cracked: ${structure.damage}`);
});

test('mud against a wall pushes each wetted face by its weight, rho g (d - y), and its speed into it, ½ rho u²', async () => {
  // Mud 1.2 m deep up to the wall's face (x = -0.1125), at rest; it begins to slump as the step starts.
  const { flow, structure, world } = await mudAgainstWall(0, -8, -0.2);
  // The faces where the structure's step finds them: the elements' poses before the step moves them (faces() gives them
  // where the elements stand when it is called).
  const faces = structure.faces();
  world.advance(1);
  // Each sideways face reads the flow as published this step, in its own cell: its depth and its speed into the face. The
  // flow does not stop at the wall, so mud slumping past it wets the back faces too, which push the other way.
  let expected = 0,
    wetted = 0;
  for (let k = 0; k < faces.length; k += STRUCTURE_FACE_WORDS) {
    const n = [faces[k + 4], faces[k + 5], faces[k + 6]];
    if (Math.abs(n[1]) >= 0.5) continue;
    const cell = flow.sample(Math.floor((faces[k + 1] + 20) / 0.5), Math.floor((faces[k + 3] + 10) / 0.5)),
      d = cell.depth;
    if (!(d > 1e-4)) continue;
    const into = -(cell.discharge[0] * n[0] + cell.discharge[1] * n[2]) / d,
      bottom = faces[k + 2] - 0.15,
      wet = Math.min(1, Math.max(0, (d + cell.bedElevation - bottom) / 0.3)),
      middle = bottom + (wet * 0.3) / 2;
    if (wet === 0) continue;
    wetted++;
    const p = 1800 * 9.80665 * Math.max(0, d - middle) + (into > 0 ? 0.5 * 1800 * into * into : 0);
    expected += -n[0] * p * faces[k + 7] * wet;
  }
  expected /= 60;
  const push = structure.flowImpulse.last[0];
  assert.ok(wetted > 20, `${wetted} faces wetted`);
  assert.ok(Math.abs(push - expected) <= 1e-6 * expected, `push ${push} N s against ${expected}`);
});

test('a brick house stands under its own weight for 4 s with no interface failed', () => {
  // The floors bear on wall plates, each window has a lintel, the walls are bonded at their corners and the pitched roof
  // stands on its wall plates, trusses and gables by nailed joints, as a house is built: under its own weight nothing
  // cracks. (Joists and boards glued end on to the walls' faces, a roof bearing straight on the bricks and a unit bridging
  // each window head on a few centimetres cracked 256 interfaces as the checks began at 1 s; the roof's nailed joints made
  // as glued faces cracked 107 under the rafters' moments; walls laid from one end only bonded their far corners by
  // 75 mm, and the gables' purlin pads on a sliver of the course below, 20 more; and joints held to 480 Hz, five times
  // softer than the brick, settled the gabled end walls against the long walls until 63 quoin joints cracked; with no spine
  // wall the long walls' heads spread under the roof's couples and their top quoins cracked at their bond.)
  const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [50, 0.5, 50] },
  });
  const house = { centre: [0, 0, 0] },
    elements = brickHouse(house),
    structure = new StructureSolver('house'),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] })
      .add(structure, { physics, elements, connections: brickHouseConnections(house), ground: 0 })
      .add(new RigidSolver(), { physics }),
    failures = [];
  structure.onFailure((f) => failures.push(f));
  world.advance(240);
  assert.deepEqual(
    failures.map((f) => [f.mode, f.step, structure.interfaces[f.index].a, structure.interfaces[f.index].b]),
    [],
  );
  assert.equal(structure.damage, 0);
});

/**
 * The peak tension at the base edge of a free-standing cantilever wall (H, t, E, rho) struck by a uniform impulse `i` (Pa s)
 * over its face: modal superposition of the Euler-Bernoulli cantilever's first seven modes (each struck as Y_n = i P_n / (M_n
 * w_dn) e^(-zeta w_n t) sin(w_dn t)), each damped at the same ratio `zeta` of critical, as modal analysis takes a structure's
 * damping (A. K. Chopra, Dynamics of Structures, ch. 11: a damping ratio for each mode, 2 to 7 percent for masonry), the
 * base moment sum_n w_n^2 Y_n int m phi_n x dx, its edge 6 M / t^2 less the wall's weight rho g H.
 */
function cantileverEdge(i, { H, t, E, rho, zeta = 0.05 }) {
  const m = rho * t,
    EI = (E * t ** 3) / 12,
    betas = [1.87510407, 4.69409113, 7.85475744, 10.99554073, 14.13716839, 17.27875966, 20.42035225],
    N = 600,
    dx = H / N;
  const modes = betas.map((b) => {
    const s = (Math.cosh(b) + Math.cos(b)) / (Math.sinh(b) + Math.sin(b)),
      phi = (x) => {
        const z = (b * x) / H;
        return Math.cosh(z) - Math.cos(z) - s * (Math.sinh(z) - Math.sin(z));
      };
    let mass = 0,
      load = 0,
      moment = 0;
    for (let k = 0; k < N; k++) {
      const x = (k + 0.5) * dx,
        p = phi(x);
      mass += m * p * p * dx;
      load += p * dx;
      moment += m * p * x * dx;
    }
    return { w: ((b * b) / (H * H)) * Math.sqrt(EI / m), mass, load, moment };
  });
  let peak = 0;
  for (let k = 1; k < 20000; k++) {
    const time = k * 1e-5;
    let M = 0;
    for (const md of modes) {
      const wd = md.w * Math.sqrt(1 - zeta * zeta);
      M +=
        md.w * md.w * ((i * md.load) / md.mass / wd) * Math.exp(-zeta * md.w * time) * Math.sin(wd * time) * md.moment;
    }
    peak = Math.max(peak, (6 * Math.abs(M)) / (t * t) - rho * 9.81 * H);
  }
  return peak;
}

test("a brick wall struck by a short pulse stands below the impulse that cracks it and cracks above it, as the cantilever's modes say", () => {
  // A 0.225 m brick-in-lime wall 2.7 m tall and 3 m long on the ground, its own weight its precompression, struck at 1.2 s by
  // a uniform impulse delivered at once (the impulsive limit of a short pulse). The reference is the Euler-Bernoulli
  // cantilever's modal response (seven modes, each damped 5 percent): its base edge passes f_t + rho g H at about 8.3 Pa s.
  // The wall of nine courses, its faces judged at their worst over a quarter of the step, reads its base within 3 percent
  // of it (23.3 against 23.9 kPa of edge a pascal second) and stands at 0.8 of it and cracks at 1.25. Its joints step at the
  // structure's own substep rate; held to the world's 4 substeps (60 Hz joints) the wall stayed whole at 1.25. (Damped in
  // proportion to stiffness, 5 percent at the first mode and 31 at the second, the reference read 11.5 Pa s, and the wall
  // matched it only while its faces were judged on the step's mean, which halved the second mode the same way.)
  const brick = STRUCTURAL_MATERIALS.brickLime,
    wall = { H: 2.7, t: 0.225, E: brick.youngs, rho: brick.density };
  let lo = 0,
    hi = 50;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (cantileverEdge(mid, wall) > brick.tensile) hi = mid;
    else lo = mid;
  }
  for (const [share, cracks] of [
    [0.8, false],
    [1.25, true],
  ]) {
    const physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60, substeps: 4 }),
      structure = new StructureSolver('wall'),
      elements = masonryWall({ start: [-1.5, 0, 0], along: 'x', length: 3, height: wall.H, thickness: wall.t });
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] })
      .add(structure, { physics, elements, ground: 0 })
      .add(new RigidSolver(), { physics });
    world.advance(72);
    structure.bodies.forEach((b, k) => {
      const e = elements[k];
      b.applyImpulseAtPoint([0, 0, share * lo * 4 * e.halfExtents[0] * e.halfExtents[1]], b.position);
    });
    world.advance(132);
    if (cracks) assert.ok(structure.damage > 0, `${share} of ${lo} Pa s: the base cracks`);
    else assert.equal(structure.damage, 0, `${share} of ${lo} Pa s: the wall stands`);
    physics.dispose();
  }
});
