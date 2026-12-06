// Green water floods the hull through the openings in its deck (KB-SEA-DECKFLOOD1). An opening to the outside that faces up
// and lies over the deck (a hatch, a coaming's leak, a vent) is under the water standing on the deck, the HullSolver's
// green water, not under the sea's surface: the hull displaces the sea there, and the water that reaches a hatch is the
// sea that came over the deck edge (Ruponen 2007 and Dankowski 2013 take each opening's outside level from the water on
// its far side; Zhang and Reed 2024 and Buchner 2002 put the shipped water on the deck as a shallow layer). Before the fix
// Flooding read the sea's elevation at every opening, so a deck awash behind a bulwark with the sea below the deck put no
// water into a hatch under it. The water passes both ways and is conserved: what the hold gains the deck loses.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { Flooding, HullSolver } from '../../dist/seakeeping.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';

await Physics.load();

/** A closed box mesh of `size` centred on `centre`, wound outward. */
function box([sx, sy, sz], [cx, cy, cz] = [0, 0, 0]) {
  const v = [];
  for (const x of [-sx / 2, sx / 2])
    for (const y of [-sy / 2, sy / 2]) for (const z of [-sz / 2, sz / 2]) v.push(cx + x, cy + y, cz + z);
  return {
    vertices: Float64Array.from(v),
    indices: Uint32Array.of(
      0,
      1,
      3,
      0,
      3,
      2,
      4,
      6,
      7,
      4,
      7,
      5,
      0,
      4,
      5,
      0,
      5,
      1,
      2,
      3,
      7,
      2,
      7,
      6,
      0,
      2,
      6,
      0,
      6,
      4,
      1,
      5,
      7,
      1,
      7,
      3,
    ),
  };
}

const [L, D, B] = [4, 1, 2];
const HATCH_OPENS = 3;
/** The sea: for 2 s a slope over the -x end that tops the 0.2 m bulwark there, then still water 0.2 m below the deck. */
const sea = { density: 1000, elevation: (x, _z, t) => (t < 2 ? 0.6 - 0.15 * (x + L / 2) : 0) };

/** A box held with its deck 0.2 m above the still sea, a bulwark, a vented hold under a 0.3 m hatch that opens at 3 s. */
function run(greenWater) {
  const physics = new Physics(null, { fixedTimestep: 1 / 60, gravity: [0, -9.81, 0] });
  try {
    const body = physics.addBody(null, {
      position: [0, -0.3, 0],
      colliders: { shape: 'box', halfExtents: [L / 2, D / 2, B / 2], mass: 3000 },
    });
    body.enabledTranslations = [false, false, false];
    body.enabledRotations = [false, false, false];
    const hull = new HullSolver(),
      world = new PhysicsWorld({ rate: { num: 60, den: 1 } }).add(new RigidSolver(), { physics }).add(hull, {
        hulls: [
          {
            row: body.row,
            mesh: box([L, D, B]),
            deck: { bulwark: 0.2 },
            compartments: [{ mesh: box([2, 0.8, 1.2]) }],
            openings: [
              {
                from: 0,
                to: 'outside',
                centre: [0, D / 2, 0],
                normal: [0, 1, 0],
                width: 0.3,
                height: 0.3,
                opens: HATCH_OPENS,
              },
              // An air pipe 0.7 m over the deck, so the hold's air leaves as the water comes in.
              { from: 0, to: 'outside', centre: [0.8, D / 2 + 0.7, 0], normal: [0, 1, 0], width: 0.05, height: 0.05 },
            ],
          },
        ],
        sea,
        greenWater,
        addedMass: false,
        radiation: false,
        rollDamping: false,
      });
    world.couple(['hull', 'rigid'], 'staggered');
    const deckVolume = () => {
        const s = hull.deckSurface(body.row);
        return s ? s.depth.reduce((a, h) => a + h, 0) * s.dx * s.dz : 0;
      },
      held = () => hull.floodedCompartments(body.row)[0].waterVolume;
    let beforeDeck = 0,
      beforeHold = 0,
      settled = 0;
    for (let f = 1; f <= 8 * 60; f++) {
      world.advance(f);
      if (f === HATCH_OPENS * 60 - 1) {
        beforeDeck = deckVolume();
        beforeHold = held();
      }
      // Once the sheet has stopped running off the deck's low end (before 4 s), the deck and the hold share one water.
      if (f === 4 * 60) settled = deckVolume() + held();
    }
    return { beforeDeck, beforeHold, settled, deck: deckVolume(), hold: held() };
  } finally {
    physics.dispose();
  }
}

test('KB-SEA-DECKFLOOD1: green water trapped on the deck floods the hold through a hatch, and the water is conserved', () => {
  const r = run(true);
  assert.ok(r.beforeDeck > 0.2, `the bulwark holds ${r.beforeDeck} m^3 on the deck once the sea falls`);
  assert.equal(r.beforeHold, 0, 'the hatch is shut until it opens');
  // The sea stands 0.2 m below the hatch the whole time it is open: every litre in the hold came off the deck. The deck
  // holds a sheet about 6 cm deep, which drains toward the hatch at its own shallow-water speed (measured 0.098 m^3 in
  // the 5 s; before the fix 0).
  assert.ok(
    r.hold > 0.15 * r.beforeDeck,
    `the hold took ${r.hold} m^3 of the ${r.beforeDeck} m^3 standing on the deck`,
  );
  const total = r.deck + r.hold;
  assert.ok(Math.abs(total - r.settled) <= 1e-9 * r.settled, `deck and hold hold ${total} m^3 against ${r.settled}`);
});

test('KB-SEA-DECKFLOOD1: without green water an opening keeps the sea, which stays below it', () => {
  const r = run(false);
  assert.equal(r.hold, 0);
});

test("KB-SEA-DECKFLOOD1: Flooding's `over` sets the water over each opening cell; -Infinity keeps a cell dry under the sea", () => {
  // A 1 m cube compartment with a 0.1 m square hole in its top at 0.5 m, the sea 1 m above the hole.
  const flooding = new Flooding(
      [{ mesh: box([1, 1, 1]) }],
      [{ from: 0, to: 'outside', centre: [0, 0.5, 0], normal: [0, 1, 0], width: 0.1, height: 0.1 }],
    ),
    state = new Float64Array(flooding.words),
    pose = { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
    high = { elevation: () => 1.5 };
  flooding.initialise(state);
  const dry = flooding.step(state, pose, high, 0, 1e-3, 1000, 9.81, () => -Infinity);
  assert.equal(dry.water[0], 0, 'a dry deck over the hole lets no water in, whatever the sea does beyond the hull');
  flooding.initialise(state);
  const sea = flooding.step(state, pose, high, 0, 1e-3, 1000, 9.81).water[0];
  flooding.initialise(state);
  const own = flooding.step(state, pose, high, 0, 1e-3, 1000, 9.81, () => 1.5),
    cells = own.cellWater.reduce((a, q) => a + q, 0);
  assert.ok(sea < 0, 'the sea over the hole flows in');
  assert.equal(own.water[0], sea, 'the same level given by `over` is the same flow');
  assert.ok(Math.abs(cells - own.water[0]) <= 1e-12 * Math.abs(sea), 'the cells sum to the opening');
  // Torricelli: Cd A sqrt(2 g h) with h = 1 m, the air in the hold still at the atmosphere's pressure.
  const torricelli = (Math.PI / (Math.PI + 2)) * 0.01 * Math.sqrt(2 * 9.81 * 1);
  assert.ok(Math.abs(-sea - torricelli) < 0.01 * torricelli, `${-sea} m^3/s against ${torricelli}`);
});
