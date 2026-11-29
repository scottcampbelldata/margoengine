// The class check for KB-SHIP-PILOTSEEK1: a value a ship's step reads from its last step, kept outside the world's memory,
// survives a snapshot restore and makes the re-run drift off the run it replays. Every ship option runs here while it
// changes (gathering way, turning, squatting, meeting ice and waves), so any such value, now or added later, fails the
// seek-equals-continuous check: the telegraph's speed order in level ice, in pack ice and in a sea; beside a quay in shallow
// water; the autopilot on a track and holding a heading on its bow thruster; and the planing, sailing and rowing solvers.
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { PackIceSolver } from '../../dist/pack-ice.js';
import { KVLCC2_L7, PlaningSolver, RowingSolver, SailingSolver, ShipSolver } from '../../dist/ship.js';
import { PhysicsWorld, RigidSolver, worldMemory } from '../../dist/world.js';
import { seekEqualsContinuous } from './harness.js';

await Physics.load();
const M = KVLCC2_L7,
  DEG = Math.PI / 180,
  check = { frames: 144, at: 24 };

/** A KVLCC2 model gathering way from 0.3 m/s under the options given, in its own world. */
function ship(options, setup = () => {}) {
  return (rate = { num: 24, den: 1 }, pack) => {
    const world = new PhysicsWorld({ rate, memory: worldMemory(false) }),
      physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, 0, 0], arena: world.arena }),
      body = physics.addBody(null, {
        position: [0, 0, 0],
        linearVelocity: [0.3, 0, 0],
        colliders: { shape: 'box', halfExtents: [M.length / 2, M.draught, M.beam / 2], mass: 1025 * M.volume },
      }),
      ships = new ShipSolver();
    world
      .add(new RigidSolver(), { physics })
      .add(ships, { ...options, ships: [{ row: body.row, model: M, rudderRate: 0.2, ...options.ship }] });
    if (pack) {
      world.add(pack, {
        restitution: 0,
        friction: 0,
        seaLevel: 0,
        icebreaking: false,
        vessels: [{ bodyRow: body.row, length: M.length, beam: M.beam }],
        floes: [2, 3, 4].map((x) => ({ position: [x, 0.1 * x], velocity: [0, 0], radius: 0.4, thickness: 0.3 })),
      });
      world.couple(['ship', 'pack-ice', 'rigid'], 'staggered');
    } else world.couple(['ship', 'rigid'], 'staggered');
    setup(ships.control(0));
    return world;
  };
}

const order = (speed) => (control) => {
  control.speed = speed;
};

const cases = {
  'the speed order in level ice': ship(
    { ice: { thickness: 0.03 }, ship: { iceHull: { stem: 30 * DEG, bow: 0.8, parallel: 2.5 } } },
    order(1.2),
  ),
  'the speed order in an irregular sea': ship(
    { waves: { significantHeight: 0.1, period: 1.55, direction: Math.PI / 2, spread: 4 } },
    order(1.2),
  ),
  'the speed order beside a quay in shallow water': ship(
    { depth: 1.6 * M.draught, walls: [{ from: [-10, -1.3], to: [200, -1.3] }] },
    order(1.2),
  ),
  'the autopilot on a track while gathering way': ship({}, (control) => {
    control.revolutions = 14;
    control.track = {
      waypoints: [
        [0, 0],
        [40, 6],
        [80, 0],
      ],
    };
  }),
  'a heading held on the bow thruster': ship(
    { ship: { thruster: { diameter: 0.06, power: 40 }, thrusterOutlet: { halfSpan: M.beam / 2, depth: 0.15 } } },
    (control) => {
      control.speed = 0.8;
      control.heading = 10 * DEG;
      control.thruster = 0.6;
    },
  ),
};

for (const [name, make] of Object.entries(cases))
  test(`ShipSolver, ${name}: a seek equals a continuous run`, () => seekEqualsContinuous(() => make(), check));

test('ShipSolver, the speed order in pack ice: a seek equals a continuous run', async () => {
  const packs = await Promise.all([0, 1].map(() => PackIceSolver.load({ rigid: true }))),
    make = ship({}, order(1.2));
  seekEqualsContinuous(() => make({ num: 24, den: 1 }, packs.pop()), check);
});

test('PlaningSolver under thrust: a seek equals a continuous run', () => {
  const B = 0.2286,
    L = 5 * B,
    beta = 20 * DEG,
    mass = 0.608 * 999 * B ** 3,
    lcg = 0.35 * L,
    vcg = (B / 4) * Math.tan(beta),
    t0 = 4 * DEG;
  seekEqualsContinuous(() => {
    const physics = new Physics(null, { fixedTimestep: 1 / 480, gravity: [0, -9.81, 0] }),
      body = physics.addBody(null, {
        position: [0, -0.03 + lcg * Math.sin(t0) + vcg * Math.cos(t0), 0],
        rotation: [0, 0, Math.sin(t0 / 2), Math.cos(t0 / 2)],
        linearVelocity: [3, 0, 0],
        colliders: { shape: 'box', halfExtents: [0.433 * L, 0.02, B / 2], mass },
      }),
      planing = new PlaningSolver(),
      world = new PhysicsWorld({ rate: { num: 24, den: 1 }, gravity: [0, -9.81, 0] })
        .add(new RigidSolver(), { physics })
        .add(planing, {
          boats: [
            { row: body.row, beam: B, deadrise: beta, length: L, transom: [-lcg, -vcg, 0], propeller: [0, 0, 0] },
          ],
          density: 999,
          level: 3,
        })
        .couple(['planing', 'rigid'], 'staggered');
    planing.control(0).thrust = 0.15 * mass * 9.81;
    return world;
  }, check);
});

test('SailingSolver beating and bearing away: a seek equals a continuous run', () => {
  const hull = {
      length: 11.9,
      beam: 3.18,
      draught: 0.4,
      volume: 6.05,
      waterplane: 26.8,
      lcb: 6.44,
      lcf: 6.82,
      prismatic: 0.56,
      midship: 0.72,
      keel: { draught: 2.3, volume: 0.25, root: 1.6, tip: 0.9, thickness: 0.12, centre: 0.9 },
      rudder: { area: 0.9, chord: 0.6, thickness: 0.12 },
    },
    rig = { I: 16.2, J: 5.1, P: 16.7, E: 5.6, boom: 1.8, freeboard: 1, mass: 6200, metacentricHeight: 2.5 };
  seekEqualsContinuous(() => {
    const physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, 0, 0] }),
      body = physics.addBody(null, {
        linearVelocity: [1, 0, 0],
        enabledRotations: [true, true, false],
        colliders: { shape: 'box', halfExtents: [6, 2, 1.6], mass: 6200 },
      }),
      sailing = new SailingSolver(),
      world = new PhysicsWorld({ rate: { num: 24, den: 1 } })
        .add(new RigidSolver(), { physics })
        .add(sailing, { yachts: [{ row: body.row, hull, rig }], wind: [-4, 0, -6] })
        .couple(['sailing', 'rigid'], 'staggered');
    sailing.control(0).heading = 20 * DEG;
    return world;
  }, check);
});

test('RowingSolver from a standing start: a seek equals a continuous run', () => {
  seekEqualsContinuous(() => {
    const physics = new Physics(null, { fixedTimestep: 1 / 240, gravity: [0, 0, 0] }),
      body = physics.addBody(null, {
        linearVelocity: [0.5, 0, 0],
        enabledRotations: [false, true, false],
        colliders: { shape: 'box', halfExtents: [4, 0.2, 0.2], mass: 103 },
      }),
      rowing = new RowingSolver(),
      world = new PhysicsWorld({ rate: { num: 24, den: 1 } })
        .add(new RigidSolver(), { physics })
        .add(rowing, {
          boats: [
            {
              row: body.row,
              oars: [
                { pin: [0, 0.2, 0.8], side: 1, outboard: 1.8, area: 0.08 },
                { pin: [0, 0.2, -0.8], side: -1, outboard: 1.8, area: 0.08 },
              ],
              crew: 85,
              drag: 3.2,
            },
          ],
          level: 2,
        })
        .couple(['rowing', 'rigid'], 'staggered');
    Object.assign(rowing.control(0), { rate: 32, drive: 0.9, catchAngle: -60 * DEG, finishAngle: 40 * DEG });
    return world;
  }, check);
});
