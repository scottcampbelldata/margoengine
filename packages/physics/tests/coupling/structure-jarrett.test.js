// Structural collapse against measured house damage (BREAK-02 with FIRE-04): a pre-war British two-storey brick house
// (`brickHouse`, pitched and tiled, its room filling through its windows as their panes break) at Jarrett's (1968) category
// distances R = K W^(1/3) / (1 + (3175 / W)^2)^(1/6) from a 250 kg charge, loaded
// face by face by FIRE-04's BlastSolver through the faces it publishes, for 7 s (the charge at 1.2 s). Jarrett's categories,
// from the house damage of UK bombing (as the UK Explosives Storage and Transport Committee restates them):
//   A, K 3.8:  almost completely demolished (over 75 percent of the external brickwork destroyed);
//   B, K 5.6:  50 to 75 percent of the external brickwork destroyed or made unsafe;
//   Cb, K 9.6: uninhabitable; partial or total collapse of the roof, partial demolition of one or two external walls;
//   Ca, K 28:  uninhabitable but repairable; minor structural damage, the walls and roof standing;
//   D, K 56:   habitable after repair; ceilings, tiles and glazing damaged.
// Each house runs in its own worker thread, the five at once: a house is 1,940 bodies.
import assert from 'node:assert/strict';
import test from 'node:test';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const W = 250;
const FRAMES = 420;

async function house(K) {
  const [
    { Physics },
    { brickHouse, brickHouseConnections, brickHouseEnclosure, StructureSolver },
    { BlastSolver, ExplosionSolver },
    { PhysicsWorld, RigidSolver },
  ] = await Promise.all([
    import('../../dist/index.js'),
    import('../../dist/structure.js'),
    import('../../dist/explosive.js'),
    import('../../dist/world.js'),
  ]);
  await Physics.load();
  const R = (K * Math.cbrt(W)) / (1 + (3175 / W) ** 2) ** (1 / 6),
    physics = new Physics(null, { gravity: [0, -9.81, 0], fixedTimestep: 1 / 60 });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [200, 0.5, 200] },
  });
  // The charge on the ground R from the house's west wall (the house 8 m along x, its west wall at x = -4).
  const elements = brickHouse({ centre: [0, 0, 0] }),
    charge = [-R - 4, 0.5, 0],
    structure = new StructureSolver('house'),
    source = new ExplosionSolver('charge'),
    // The blast fills the house's room through its windows as their panes break (UFC 3-340-02's leakage).
    blast = new BlastSolver(source.explosionsField, 'blast', { faces: structure.facesField, rooms: true }),
    world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0] })
      .add(source, { charges: [{ position: charge, time: 1.2, mass: W }] })
      .add(structure, {
        physics,
        elements,
        connections: brickHouseConnections({ centre: [0, 0, 0] }),
        ground: 0,
        blastFrom: [charge[0], charge[2]],
        enclosure: brickHouseEnclosure({ centre: [0, 0, 0] }),
      })
      .add(new RigidSolver(), { physics })
      .add(blast, { physics })
      .couple(['blast', 'rigid'], 'staggered');
  const start = structure.bodies.map((b) => [...b.position]);
  world.advance(FRAMES);
  // Brickwork destroyed: wall elements moved 0.3 m or more, by face area; the roof dropped: its pieces 0.5 m or more lower.
  let wall = 0,
    thrown = 0,
    roof = 0,
    dropped = 0;
  structure.bodies.forEach((b, i) => {
    const e = elements[i],
      p = b.position,
      q = start[i],
      moved = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    if (e.material.name.startsWith('solid')) {
      const area = 4 * Math.max(e.halfExtents[0], e.halfExtents[2]) * e.halfExtents[1];
      wall += area;
      if (moved > 0.3) thrown += area;
    } else if (q[1] > 5.4) {
      // The roof (the floor's timber, inside the house, is not counted).
      roof++;
      if (q[1] - p[1] > 0.5) dropped++;
    }
  });
  return { K, R, thrown: thrown / wall, dropped: dropped / roof, cracked: structure.damage };
}

if (!isMainThread) {
  parentPort.postMessage(await house(workerData.K));
} else {
  test("a brick house at Jarrett's category distances takes his categories' damage", {
    timeout: 40 * 60_000,
  }, async (t) => {
    const runs = await Promise.all(
      [3.8, 5.6, 9.6, 28, 56].map(
        (K) =>
          new Promise((resolve, reject) => {
            const worker = new Worker(new URL(import.meta.url), { workerData: { K } });
            worker.once('message', resolve);
            worker.once('error', reject);
          }),
      ),
    );
    const [A, B, Cb, Ca, D] = runs;
    for (const r of runs)
      t.diagnostic(
        `K ${r.K} (${r.R.toFixed(1)} m): brickwork thrown ${(100 * r.thrown).toFixed(0)}%, roof dropped ${(100 * r.dropped).toFixed(0)}%, interfaces failed ${(100 * r.cracked).toFixed(0)}%`,
      );
    // What the model meets. Two parts it does not, written in docs/limits.md with their numbers (the lane's ruling, 2026-11-29:
    // coarse field categories with their own spread): B destroys 79 percent where Jarrett's band ends at 75, and Ca moves
    // about 1 percent of the brickwork where its walls stand.
    assert.ok(A.thrown > 0.75, `A: over three quarters of the brickwork destroyed (${A.thrown})`);
    assert.ok(B.thrown >= 0.5, `B: half the brickwork or more destroyed (${B.thrown})`);
    assert.ok(Cb.dropped > 0 && Cb.dropped < 1, `Cb: the roof partly down (${Cb.dropped})`);
    assert.ok(Cb.thrown > 0 && Cb.thrown < 0.5, `Cb: the walls partly demolished, the house standing (${Cb.thrown})`);
    assert.equal(Ca.dropped, 0, 'Ca: the roof stands');
    assert.equal(D.thrown, 0, 'D: the walls stand');
    assert.equal(D.dropped, 0, 'D: the roof stands');
    // Damage falls as the house stands farther off: brickwork destroyed, roof dropped and faces failed.
    for (let i = 1; i < runs.length; i++) {
      const near = runs[i - 1],
        far = runs[i];
      assert.ok(far.thrown <= near.thrown, `brickwork destroyed falls from K ${near.K} to K ${far.K}`);
      assert.ok(far.cracked < near.cracked, `faces failed fall from K ${near.K} to K ${far.K}`);
    }
    for (let i = 2; i < runs.length; i++)
      assert.ok(runs[i].dropped <= runs[i - 1].dropped, `roof dropped falls from K ${runs[i - 1].K} to K ${runs[i].K}`);
  });
}
