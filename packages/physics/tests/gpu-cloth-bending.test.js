// @margoengine/physics/gpu-cloth's measured bending and its two solvers (SOFT-01 point 1), on the CPU twin (the same passes
// the GPU runs; gpu-cloth-check.mjs compares the two on a real GPU): the CPU cloth's per-triangle curvature elements, the
// heavy elastica of a cantilevered strip on the vertex-block solver at the defaults, the XPBD solver's sag converging on it
// as dt^2, and no energy gained.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GPUCloth } from '../dist/gpu-cloth.js';
import { FABRICS, SoftBodyDesc, SoftBodyMaterial, fabricBendingRigidity } from '../dist/soft.js';

await GPUCloth.load();

const G = 9.81;

/** The exact heavy elastica's chord angle below level, degrees (as tests/soft-bending.test.js, RK4 shooting on theta'(0)). */
function elastica(length, b, q, steps = 4000) {
  const h = length / steps,
    curl = (s, theta) => (-q * (length - s) * Math.cos(theta)) / b,
    shoot = (k0) => {
      let theta = 0,
        k = k0,
        x = 0,
        y = 0;
      for (let i = 0; i < steps; i++) {
        const s = i * h,
          a1 = k,
          b1 = curl(s, theta),
          a2 = k + (h / 2) * b1,
          b2 = curl(s + h / 2, theta + (h / 2) * a1),
          a3 = k + (h / 2) * b2,
          b3 = curl(s + h / 2, theta + (h / 2) * a2),
          a4 = k + h * b3,
          b4 = curl(s + h, theta + h * a3),
          next = theta + (h / 6) * (a1 + 2 * a2 + 2 * a3 + a4);
        k += (h / 6) * (b1 + 2 * b2 + 2 * b3 + b4);
        x += (h * (Math.cos(theta) + Math.cos(next))) / 2;
        y += (h * (Math.sin(theta) + Math.sin(next))) / 2;
        theta = next;
      }
      return { k, x, y };
    };
  let lo = 0,
    hi = (q * length * length) / b;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (shoot(mid).k > 0) hi = mid;
    else lo = mid;
  }
  const tip = shoot((lo + hi) / 2);
  return (Math.atan2(tip.y, tip.x) * 180) / Math.PI;
}

/**
 * A strip `length` past a level clamp (two pinned columns half a cell either side of its edge, as soft-bending.test.js),
 * `segments` cells along and two across, of KES-FB2 B `b` (gf cm^2/cm) both ways and areal density `density`.
 */
function strip(length, b, density, segments = 10) {
  const d = length / (segments + 0.5),
    material = SoftBodyMaterial.fabric(FABRICS.cottonShirting);
  material.bending = { warp: b, weft: b };
  material.arealDensity = density;
  return SoftBodyDesc.cloth([-d / 2, 0, 0], [d, 0, 0], [0, 0, d], segments + 2, 3)
    .setMaterial(material)
    .setPinnedParticles([0, 1, 2, 3, 4, 5]);
}
const tipAngle = (cloth, segments = 10) => {
  const p = cloth.positions(),
    tip = (segments + 1) * 3 + 1;
  return (Math.atan2(-p[3 * tip + 1], p[3 * tip]) * 180) / Math.PI;
};

// Flannel's warp (Luible 2008: B 0.288 gf cm^2/cm, 282 g/m^2) 46.2 mm out, and a strip of a fifteenth of its weight.
const LENGTH = 0.0462,
  B = 0.288,
  BOUND = (1 / 10.5) ** 2;

test('the vertex-block solver settles a measured strip on the exact heavy elastica at the default substeps and sweeps', () => {
  // The start's safeguard makes the place a cloth rests at a fixed point of the sweeps, whatever their number, so the strip
  // hangs on the elastica to the cells' (d / L)^2, as the CPU cloth's exact solve does (tests/soft-bending.test.js).
  for (const density of [0.282, 0.02]) {
    const cloth = new GPUCloth(strip(LENGTH, B, density).setLinearDamping(5), {
      solver: 'vertex-block',
      airDensity: 0,
      tethers: false,
      gravity: [0, -G, 0],
    });
    assert.equal(cloth.solver, 'vertex-block');
    cloth.step(600);
    cloth.step(600);
    const exact = elastica(LENGTH, fabricBendingRigidity(B), density * G),
      angle = tipAngle(cloth);
    assert.ok(Math.abs(angle - exact) <= BOUND * exact, `${density} kg/m^2: ${angle} degrees against ${exact}`);
    assert.ok(cloth.stats.solverWork.blocks > 0 && cloth.stats.work.edges === 0 && cloth.stats.solverWork.bends === 0);
  }
});

test('the XPBD solver bends by the same elements, its sag error second order in the substep (the fast tier)', () => {
  // One XPBD solve a substep softens a bending element stiff for its cells toward B / (1 + beta), beta = dt^2 B A sum w r^2
  // (docs/limits.md): the error falls as dt^2, so halving the substep quarters it, and Richardson's extrapolation of the two
  // lands on the elastica.
  const run = (substeps) => {
    const cloth = new GPUCloth(strip(LENGTH, B, 0.282).setLinearDamping(5), {
      substeps,
      airDensity: 0,
      tethers: false,
      gravity: [0, -G, 0],
    });
    cloth.step(480);
    assert.ok(cloth.stats.bendColors > 0 && cloth.stats.solverWork.bends > 0, 'it bends by its measured elements');
    return tipAngle(cloth);
  };
  const exact = elastica(LENGTH, fabricBendingRigidity(B), 0.282 * G),
    coarse = run(30) - exact,
    fine = run(60) - exact;
  assert.ok(coarse > 0 && fine > 0, `softer, never stiffer: ${coarse} and ${fine} degrees past`);
  assert.ok(coarse / fine > 3.6 && coarse / fine < 4.4, `second order: the error falls ${coarse / fine} times`);
  assert.ok(Math.abs((4 * fine - coarse) / 3) <= BOUND * exact, `extrapolated: ${(4 * fine - coarse) / 3} degrees off`);
});

test('an undamped strip released level never rises above its starting energy on the vertex-block solver', () => {
  const cloth = new GPUCloth(strip(LENGTH, B, 0.282), {
    solver: 'vertex-block',
    airDensity: 0,
    tethers: false,
    damping: 0,
    gravity: [0, -G, 0],
  });
  const energy = () => {
    const p = cloth.positions(),
      snap = cloth['mirror'],
      n = cloth.count;
    let e = 0;
    for (let i = 6; i < n; i++) {
      const v = [snap[(n + i) * 4], snap[(n + i) * 4 + 1], snap[(n + i) * 4 + 2]];
      e += 0.5 * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) + G * p[3 * i + 1];
    }
    return e;
  };
  const start = energy();
  for (let i = 0; i < 240; i++) {
    cloth.step();
    assert.ok(energy() <= start, `step ${i}: ${energy()} above ${start}`);
  }
});

test('bad bending and solver settings are coded MargoErrors naming the fix', () => {
  const coded = (fn) =>
    assert.throws(fn, (e) => e.name === 'MargoError' && /errors#gpu-cloth/.test(e.message), 'a coded MargoError');
  coded(() => new GPUCloth(strip(LENGTH, B, 0.2), { solver: 'implicit' }));
  coded(() => new GPUCloth(strip(LENGTH, B, 0.2), { bending: { warp: -1, weft: 0.1 } }));
  coded(() => new GPUCloth(strip(LENGTH, B, 0.2), { sweeps: 0 }));
  coded(() => new GPUCloth(strip(LENGTH, B, 0.2), { sweeps: 2.5 }));
  // bending: null bends by the description's bend edges instead.
  assert.equal(new GPUCloth(strip(LENGTH, B, 0.2), { bending: null }).stats.bendColors, 0);
});
