// Nearly incompressible cells do not lock (P8, SOFT-04 and SOFT-06, point 2; soft-kernel/src/vertex_block.rs,
// `mark_nodal_cells`).
//
// A tetrahedron of four corners has one strain, so a mesh of them that must keep each cell's volume can hardly change
// shape (volumetric locking): a rubber ball of Poisson's ratio 0.4998 rang as if a quarter stiffer than one of 0.45. The
// vertex-block cells of lambda >= 49 mu (Poisson's ratio 0.49 or more) hold their bulk at the particles instead, as in
// the average nodal pressure tetrahedron of Bonet and Burton (1998), so the ball's contact time follows Hertz.
//
// Hertz's impact (Johnson, "Contact Mechanics", 1985, section 11.4) lasts in proportion to E*^(-2/5), E* = 2 G / (1 - nu)
// at a fixed shear modulus G. Every ball here is compared with one of 0.492 (lambda = 61.5 mu, its bulk also held at the
// particles), Hertz's ratio ((1 - 0.4998) / (1 - 0.492))^(2/5) = 0.9938.
//
// Why 0.492 and not 0.45 (KB-SOFT-NODALBLOWUP1 study, 2026-11-29). Hertz is quasi-static: exact as V / c goes to 0 and
// the contact lasts many periods of the ball's lowest mode (Johnson 11.4; the wave energy grows as (V / c)^(3/5), Hunter
// 1957; it is negligible only when waves cross the ball several times in a contact, Wu, Li and Thornton 2006). Here V / c_s
// is 0.1 and the contact lasts about two periods of the lowest shear mode, so neither ball is quasi-static, and the
// literature gives no closed-form correction to a few percent. The comparison can still be derived: both balls have the
// same G, density, radius and speed, and lambda enters Navier's equation only through the dilatational term. At 0.492
// the pressure wave (c_p = 8 c_s) crosses the ball about 17 times a contact, and the bulk's share of Hertz's compliance
// (1 - nu) / (2 G) is (1 - 2 nu) / (2 (1 - nu)) = 1.6% (0.04% at 0.4998); with the contact time as compliance^(2/5),
// however the impact weights that share the two balls' dynamics differ from Hertz's ratio by at most 0.4 x 1.6% = 0.6%.
// A ball of 0.45 has a pressure wave of only 3.3 c_s and a breathing mode near 5 kHz, which the particles entering
// contact one at a time ring (a 0.2 ms ripple and a second touch in its force, a resonance of contact and eigenmode as
// in Murakami and Hayakawa 2014), so its own dynamics sit in that comparison: converged in passes (4, 16, 32: 0.9939,
// 0.9916, 0.9905), cells across (6, 8, 11: 1.0054, 0.9916, 0.9898), surface (96 by 48: 0.9883) and a foot refined to a
// quarter cell (0.9950), 0.45 against 0.4998 reads 0.989 to 0.995 against Hertz's 0.9627, its 0.45 ball 10% short of
// Hertz's contact time by the force's second moment, the 0.4998 ball 7.6%. The old 0.980 passed on the forward sweep's
// unconverged error.
//
// The bound: 0.6% (dynamics, above) + 1.5% (the half-sine reading of a rippled peak: the same 0.4998 ball reads 1.1228
// at x = 0 and 1.1400 at x = 0.06) + 0.2% (8 to 11 cells across) + 0.3% (4 to 32 passes) = 2.6%, so 3%. Measured from
// 0.492 at 8 cells across and 4 passes: neo-Hookean 1.0180 (2.4% over; 1.0025 by the force's second moment). With the bulk
// in each cell the meshes lock: the 0.4998 neo-Hookean ball read 7.6% short of the 0.45 one's Hertz ratio, and the laws
// below 5.8% to 7.4% short of this comparison's.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { CellMaterial, SoftBodies, SoftBodyDesc } from '../dist/soft.js';

await Physics.load();

const G = 2e6,
  RHO = 1210,
  R = 0.0125,
  V0 = 4,
  DT = 1e-6,
  SUBSTEPS = 10;

/** A UV sphere: one pole at the top and one at the bottom, `w` around and `h` from pole to pole. */
function sphere(r, w, h) {
  const positions = [0, r, 0],
    indices = [],
    at = (ix, iy) => (iy === 0 ? 0 : iy === h ? 1 + (h - 1) * w : 1 + (iy - 1) * w + (ix % w));
  for (let iy = 1; iy < h; iy++)
    for (let ix = 0; ix < w; ix++) {
      const phi = (2 * Math.PI * ix) / w,
        th = (Math.PI * iy) / h;
      positions.push(-r * Math.cos(phi) * Math.sin(th), r * Math.cos(th), r * Math.sin(phi) * Math.sin(th));
    }
  positions.push(0, -r, 0);
  for (let iy = 0; iy < h; iy++)
    for (let ix = 0; ix < w; ix++) {
      const [a, b, c, d] = [at(ix + 1, iy), at(ix, iy), at(ix, iy + 1), at(ix + 1, iy + 1)];
      if (iy !== 0) indices.push(a, b, d);
      if (iy !== h - 1) indices.push(b, c, d);
    }
  return { positions, indices };
}

function comVy(body) {
  const v = body.particleVelocities(),
    m = body.masses;
  let s = 0,
    n = 0;
  for (let i = 0; i < v.length / 3; i++) {
    s += m[i] * v[3 * i + 1];
    n += m[i];
  }
  return s / n;
}

/** Elastic balls of each Poisson's ratio dropped together at V0 on a still floor: each one's contact time, as the
 * half sine of its own impulse and peak force, pi dv / (2 max dv/dt). `law(material, nu)` gives a ratio's material its
 * law and returns what the body's description then needs. */
async function contactTimes(ratios, law = () => (desc) => desc) {
  const physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: DT * SUBSTEPS });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.05, 0],
    colliders: { shape: 'box', halfExtents: [1, 0.05, 0.1], friction: 0 },
  });
  const soft = await SoftBodies.attach(physics, { substeps: SUBSTEPS, iterations: 4, threads: ratios.length });
  const bodies = ratios.map((nu, k) => {
    const material = Object.assign(new CellMaterial(), {
      youngsModulus: 2 * G * (1 + nu),
      poissonRatio: nu,
      density: RHO,
      deformationDamping: 0,
      elasticDampingRatio: 0,
    });
    const finish = law(material, nu);
    const body = soft.create(
      finish(SoftBodyDesc.volume(sphere(R, 48, 24), { tier: 'cells', cellSize: (2 * R) / 8, material, density: RHO, radius: 1e-6 }))
        .setGravityScale(0)
        .setCanSleep(false)
        .setLinearDamping(0)
        .setTranslation([k * 0.06, R + 2e-6, 0]),
    );
    for (let i = 0; i < body.numParticles(); i++) body.setParticleVelocity(i, [0, -V0, 0]);
    return body;
  });
  const peak = ratios.map(() => 0),
    last = ratios.map(() => -V0);
  for (let time = 0; time < 3.6e-3; time += DT * SUBSTEPS) {
    physics.step();
    bodies.forEach((body, k) => {
      const v = comVy(body);
      peak[k] = Math.max(peak[k], (v - last[k]) / (DT * SUBSTEPS));
      last[k] = v;
    });
  }
  physics.dispose();
  return ratios.map((_, k) => (Math.PI * (last[k] + V0)) / (2 * peak[k]));
}

/** The ratio of the contact times at 0.4998 and `reference` against Hertz's, under `law`, within the 3% bound. */
async function ringsAsHertz(law, reference = 0.492) {
  const [loose, tight] = await contactTimes([reference, 0.4998], law);
  const hertz = ((1 - 0.4998) / (1 - reference)) ** 0.4;
  assert.ok(
    Math.abs(tight / loose / hertz - 1) < 0.03,
    `contact time at 0.4998 over ${reference}: ${(tight / loose).toFixed(4)}, Hertz ${hertz.toFixed(4)}`,
  );
}

test('a nearly incompressible ball rings as Hertz says, not locked stiff', async () => {
  await ringsAsHertz();
});

// The rubber laws and orthotropy hold the same bulk at the particles (KB-SOFT-LOCKING2): the rubber curve and the network
// give them lambda and keep the rest of their volume modulus, of the order of mu; an orthotropic tensor gives them its
// part lambda 1 1^T, lambda = K - 2 G / 3 from its Reuss bulk K (soft-kernel orthotropic.rs, `orthotropic_split`). The
// tensor here is isotropic, as Hertz's ball is. Each law's reference ball is at 0.492 (lambda = 61.5 mu), where its bulk
// is held at the particles too, so the two balls carry the same bulk energy of the particles' volumes and differ only in
// how near incompressible they are: at 0.45 a law's own finite-strain bulk is in the comparison, and the Green-strain
// tensor's softens in compression (0.45 against 0.4998 read 0.900 against Hertz's 0.963 with the fix, its 0.45 ball 12%
// longer than the neo-Hookean one). Hertz's ratio from 0.492 is ((1 - 0.4998) / (1 - 0.492))^(2/5) = 0.9938. Measured
// with the symmetric sweep (KB-SOFT-NODALBLOWUP1), 8 cells across and 4 passes: rubber curve 1.0211, network 1.0184,
// orthotropic 0.9933, neo-Hookean 1.0180 (2.7% and 2.5% over Hertz, 0.05% under, 2.4% over); with the bulk in each cell
// 0.9360, 0.9357 and 0.9199 (5.8%, 5.8% and 7.4% under). The 3% bound is derived above; the rubber curve sits 0.15% past
// the 2.6% its measured parts sum to, inside the bound's rounding.
test('a nearly incompressible ball of the finite-chain rubber curve rings as Hertz says (KB-SOFT-LOCKING2)', async () => {
  await ringsAsHertz((material) => {
    material.rubber = { lockingStretch: 5, transverseFraction: 0.2 };
    return (desc) => desc.setSolver('vertex-block');
  }, 0.492);
});

test('a nearly incompressible ball of the network law rings as Hertz says (KB-SOFT-LOCKING2)', async () => {
  await ringsAsHertz((material) => {
    material.network = { lockingStretch: 5, entanglement: 0.3 };
    return (desc) => desc.setSolver('vertex-block');
  }, 0.492);
});

test('a nearly incompressible ball of an orthotropic tensor rings as Hertz says (KB-SOFT-LOCKING2)', async () => {
  await ringsAsHertz((material, nu) => {
    const E = 2 * G * (1 + nu);
    return (desc) =>
      desc
        .setSolver('vertex-block')
        .setOrthotropicStiffness({ youngsModuli: [E, E, E], shearModuli: [G, G, G], poissonRatios: [nu, nu, nu] });
  }, 0.492);
});

/** Blocks of nearly incompressible cells landing on a floor, on `threads`: the state hash of every step. */
async function landing(threads, steps, restoreAt = -1) {
  const physics = new Physics(null, { gravity: [0, -9.81, 0] });
  const soft = await SoftBodies.attach(physics, { substeps: 4, iterations: 2, threads });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [20, 0.5, 20], friction: 1 },
  });
  const material = Object.assign(new CellMaterial(), { youngsModulus: 2e5, poissonRatio: 0.4998, deformationDamping: 0.01 });
  for (let k = 0; k < 4; k++)
    soft.create(
      SoftBodyDesc.box([k * 0.9 - 1.8, 0.3 + 0.2 * k, 0], [0.4, 0.4, 0.4], [3, 3, 3], material).setSolver('vertex-block'),
    );
  const hashes = [];
  let saved = null;
  for (let step = 0; step < steps; step++) {
    if (step === restoreAt) saved = { rigid: physics.takeSnapshot(), soft: soft.takeSnapshot() };
    physics.step();
    hashes.push(soft.hash());
  }
  if (saved) {
    physics.restoreSnapshot(saved.rigid);
    soft.restoreSnapshot(saved.soft);
    for (let step = restoreAt; step < steps; step++) {
      physics.step();
      hashes.push(soft.hash());
    }
  }
  soft.dispose();
  return hashes;
}

test('cells that hold their bulk at the particles step to the same bits on 1 and 4 threads and after a snapshot', async () => {
  const one = await landing(1, 30, 15);
  assert.deepEqual(one.slice(30), one.slice(15, 30), 'restored from the snapshot at step 15');
  assert.deepEqual(await landing(4, 30, 15), one, 'four threads');
});

/** The kinetic energy of a free block of cells at Poisson's ratio 0.4998, no damping, nudged at one corner, after each of
 * `steps` steps at `substeps` pieces of `iterations` passes. */
async function nudged(substeps, iterations, steps) {
  const physics = new Physics(null, { gravity: [0, 0, 0] });
  const soft = await SoftBodies.attach(physics, { substeps, iterations, threads: 1 });
  const material = Object.assign(new CellMaterial(), { youngsModulus: 2e5, poissonRatio: 0.4998, deformationDamping: 0 });
  const body = soft.create(SoftBodyDesc.box([0, 0, 0], [0.4, 0.4, 0.4], [3, 3, 3], material).setSolver('vertex-block'));
  const [x, y, z] = body.particlePosition(0);
  body.setParticlePosition(0, [x + 0.05, y + 0.05, z + 0.05]);
  const energies = [];
  for (let step = 0; step < steps; step++) {
    physics.step();
    const v = body.particleVelocities();
    let sum = 0;
    for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
    energies.push(0.5 * (body.mass() / body.particles) * sum);
  }
  soft.dispose();
  return energies;
}

test('a free nearly incompressible block nudged at a corner loses energy at any pass and piece count (KB-SOFT-NODALBLOWUP1)', async () => {
  // Backward Euler takes energy out of every mode it does not resolve and none is put in, so the block's ringing dies away.
  // Before the fix its kinetic energy grew by 3 to 7 orders of magnitude over these 60 steps and then went NaN; after it, it
  // falls by 2 to 5. The bound asks only that it end below where it was after the first step.
  for (const [substeps, iterations] of [
    [4, 2],
    [16, 1],
    [16, 3],
    [8, 2],
    [4, 20],
  ]) {
    const energies = await nudged(substeps, iterations, 60);
    assert.ok(energies.every(Number.isFinite), `${substeps} pieces of ${iterations} passes: finite`);
    assert.ok(energies[59] < energies[0], `${substeps} pieces of ${iterations} passes: ${energies[59]} after ${energies[0]}`);
  }
});
