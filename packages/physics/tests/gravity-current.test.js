// EARTH-03: dusty gravity currents, held to laboratory currents not fitted: lock releases in a deep ambient and one as deep
// as the lock (J. W. Rottman and J. E. Simpson 1983, as M. Ungarish, "An introduction to gravity currents and intrusions",
// 2nd ed. draft 2021, Fig. 6.11, gives their slumping speeds), and a particle-driven current's runout (A. J. Hogg, H. E.
// Huppert and M. A. Hallworth 1999, Phys. Fluids 11, Table 1, run M23/5); its volume ledger balancing to rounding.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CRATER_GROUNDS } from '../dist/crater.js';
import { TerrainBed } from '../dist/earth.js';
import { ExplosionSolver } from '../dist/explosive.js';
import { entrainmentCoefficient, frontFroude, GravityCurrentSolver, settlingSpeed } from '../dist/gravity-current.js';
import { PhysicsWorld } from '../dist/world.js';

const g = 9.81;

/** A one-cell-wide channel `length` m long of `cells` cells on a flat bed, the current let go at its closed end. */
function channel({ cells, length, rate = 60, ...params }) {
  const shape = { columns: cells, rows: 1, width: length, depth: 0.2, centre: [length / 2, 0] },
    world = new PhysicsWorld({ rate: { num: rate, den: 1 }, gravity: [0, -g, 0] }),
    current = new GravityCurrentSolver();
  world.add(new TerrainBed(), { ...shape, elevations: () => 0 });
  world.add(current, { bed: shape, ambient: { density: 1000, viscosity: 1e-6 }, ...params });
  const front = (deeper) => {
    let x = 0;
    for (let i = 0; i < cells; i++) if (current.sample(i, 0).depth > deeper) x = ((i + 1) * length) / cells;
    return x;
  };
  return { world, current, front };
}

test("a lock release's front runs as Rottman and Simpson measured, in a deep ambient and in one as deep as the lock", () => {
  // Salt water 7 cm deep in a 50 cm lock, g' 0.47 m/s^2 (Ungarish's Fig. 3.8 run), carried as one grain class that never
  // settles. The front's mean speed over the first three lock lengths of time, in sqrt(g' h0):
  // - a deep ambient, 1/H 0.056 to 0.106: measured 0.69, 0.68, 0.60 and 0.61 (read to 0.01), mean 0.645, scatter 0.044;
  //   bound 2 sqrt(0.01^2 + 0.044^2) = 0.09;
  // - as deep as the lock, 1/H 1: measured 0.45; the one-layer shallow-water model with Benjamin's front condition, the
  //   best published, gives 0.527 (Ungarish p. 132): the solver is to be at least as close, on a grid fine enough to
  //   have converged (600 cells give 0.540, 1200 give 0.527).
  const gp = 0.47,
    h0 = 0.07,
    x0 = 0.5,
    rhoM = 1000 / (1 - gp / g),
    speed = (H) => {
      const { world, front } = channel({
        cells: 1200,
        length: 6,
        grains: [{ diameter: 0, density: 1000 + (rhoM - 1000) / 0.01 }],
        ambientDepth: H,
        releases: [{ position: [0, 0], radius: x0, height: h0, fractions: [0.01] }],
      });
      const T = x0 / Math.sqrt(gp * h0),
        xs = [1, 4].map((k) => {
          world.advance(Math.round(k * T * 60));
          return front(0.1 * h0) / x0;
        });
      return (xs[1] - xs[0]) / 3;
    },
    deep = speed(h0 / 0.056),
    full = speed(h0);
  assert.ok(Math.abs(deep - 0.645) < 0.09, `deep ambient ${deep}`);
  assert.ok(Math.abs(full - 0.45) <= Math.abs(0.527 - 0.45) + 0.01, `full depth ${full}`);
  assert.ok(full < deep, 'a shallower ambient holds the front back');
});

test("lock releases as deep as the water spread as Sher and Woods measured, nearer than Johnson and Hogg's model", () => {
  // D. Sher and A. W. Woods 2015 (J. Fluid Mech. 784, Table 1, eq. 6, Fig. 10a): salt water filling a flume of fresh water
  // H deep behind a gate L back, its front at x = lambda (B (t + t0)^2)^(1/3), B = g' L H, lambda 1.6 +- 0.05 over 12 to 22
  // lock lengths. The slope of x^(3/2) in time is lambda^(3/2) B^(1/2), free of t0. The shallow-water model with a
  // Froude-number front and entrainment (C. G. Johnson and A. J. Hogg 2013, Fr0 1) gives at most (27 / 10)^(1/3) = 1.39
  // there, its entrainment taking a little off; with Huppert and Simpson's Fr(h / H) at the measured head, 0.38 H, it
  // gives 1.05. The solver is to be nearer than 1.39 over the runs, and nearer than 1.05 on each.
  const g2 = 9.81,
    runs = [
      [0.12, 0.12, 0.333],
      [0.22, 0.22, 0.686],
      [0.12, 0.24, 0.333],
    ].map(([L, H, gp]) => {
      const rhoM = 1000 / (1 - gp / g2),
        { world, front } = channel({
          cells: 640,
          length: 3.2,
          grains: [{ diameter: 0, density: 1000 + (rhoM - 1000) / 0.01 }],
          ambientDepth: H,
          releases: [{ position: [0, 0], radius: L, height: H, fractions: [0.01] }],
        }),
        top = Math.min(22 * L, 3),
        pts = [];
      for (let f = 1; f < 60 * 400; f++) {
        world.advance(f);
        const x = front(0.01 * H);
        if (x >= top) break;
        if (x > 12 * L) pts.push([f / 60, x ** 1.5]);
      }
      const n = pts.length,
        mt = pts.reduce((a, p) => a + p[0], 0) / n,
        my = pts.reduce((a, p) => a + p[1], 0) / n,
        slope = pts.reduce((a, p) => a + (p[0] - mt) * (p[1] - my), 0) / pts.reduce((a, p) => a + (p[0] - mt) ** 2, 0);
      return (slope / Math.sqrt(gp * L * H)) ** (2 / 3);
    }),
    mean = runs.reduce((a, b) => a + b, 0) / runs.length;
  assert.ok(Math.abs(mean - 1.6) < 1.6 - 1.39, `mean lambda ${mean} (${runs})`);
  for (const l of runs) assert.ok(Math.abs(l - 1.6) < 1.6 - 1.05, `lambda ${l}`);
});

test("a particle-driven current runs out as Hogg, Huppert and Hallworth's M23/5, its volume ledger balancing", () => {
  // 23 micron silicon carbide (3217 kg/m^3) at 1.4 percent by volume in fresh water, a 10 cm lock as deep as the 20 cm of
  // water: its front stopped 4.96 m out at 210 s. Their box model with Huppert and Simpson's front gives 3.07 m, and 4.91 m
  // (-1 percent) with the empirical factor 1.6 on its runout length that Dade and Huppert found from other currents (their
  // Table II): the best published, an inviscid model. The solver without bed drag, as that model is, comes within 2
  // percent; with its default drag for natural ground (0.004), 12 percent short, nearer than the uncalibrated box model.
  const run = (friction) => {
    const { world, current, front } = channel({
      cells: 950,
      length: 9.5,
      rate: 10,
      grains: [{ diameter: 23e-6, density: 3217 }],
      ambientDepth: 0.2,
      friction,
      releases: [{ position: [0, 0], radius: 0.1, height: 0.2, fractions: [0.014] }],
    });
    world.advance(2100);
    return { current, runout: front(0.002) };
  };
  const { current, runout } = run(0.004),
    inviscid = run(0).runout;
  assert.ok(Math.abs(runout / 4.96 - 1) < Math.abs(3.07 / 4.96 - 1), `runout ${runout} m`);
  assert.ok(Math.abs(inviscid / 4.96 - 1) < 0.02, `inviscid runout ${inviscid} m`);
  // Stokes's speed for the grain, as the paper's 0.058 cm/s, within the drag law's own scatter.
  assert.ok(
    Math.abs(settlingSpeed({ diameter: 23e-6, density: 3217 }, { density: 1000, viscosity: 1e-6 }, g) / 0.00058 - 1) <
      0.15,
  );
  // Released and entrained = held + settled + lofted + left, to rounding; the grains likewise.
  const l = current.ledgerTotals(),
    held = current.holds();
  assert.ok(
    Math.abs(l.released + l.entrained - held.volume - l.lofted - l.left - l.grains[0].settled) < 1e-12 * l.released,
  );
  const k = l.grains[0];
  assert.ok(Math.abs(k.released - held.grains[0] - k.settled - k.lofted - k.left) < 1e-12 * k.released);
  assert.ok(k.settled > 0.5 * k.released, 'most of the grains are on the bed by then');
});

test("the closures: Parker et al.'s entrainment, Huppert and Simpson's front Froude number, and coded refusals", () => {
  assert.ok(Math.abs(entrainmentCoefficient(0) - 0.075) < 1e-15 && entrainmentCoefficient(1) < 0.003);
  assert.equal(frontFroude(0.01, Number.POSITIVE_INFINITY), 1.19);
  assert.ok(Math.abs(frontFroude(0.5, 1) - 0.5 * 0.5 ** (-1 / 3)) < 1e-12);
  const shape = { columns: 4, rows: 4, width: 4, depth: 4, centre: [0, 0] };
  for (const params of [
    {},
    { bed: shape, grains: [] },
    { bed: shape, grains: [{ diameter: -1, density: 2500 }] },
    { bed: shape, grains: [{ diameter: 1e-4, density: 2500 }], friction: 2 },
    { bed: shape, grains: [{ diameter: 1e-4, density: 2500 }], ambientDepth: 0 },
    { bed: shape, grains: [{ diameter: 1e-4, density: 2500 }], surge: { dust: 2 } },
    { bed: shape, grains: [{ diameter: 1e-4, density: 2500 }], surge: { shares: [0.5] } },
    {
      bed: shape,
      grains: [{ diameter: 1e-4, density: 2500 }],
      releases: [{ position: [0, 0], radius: 1, height: 1, fractions: [0.01], duration: -1 }],
    },
    {
      bed: shape,
      grains: [{ diameter: 1e-4, density: 2500 }],
      releases: [{ position: [0, 0], radius: 1, height: 1, fractions: [0.9] }],
    },
  ]) {
    const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -g, 0] });
    world.add(new TerrainBed(), { ...shape, elevations: () => 0 });
    assert.throws(
      () => world.add(new GravityCurrentSolver(), params),
      (e) => e.code === 'unsupported' && /gravity-currents/.test(e.message),
    );
  }
});

// Base surges of buried charges: Pre-Schooner's 20 t shots in basalt (R. Rohrer 1964, PNE-503, Table I and Fig. 2) and
// Dugout's row of five (M. D. Nordyke 1965, PNE-600F, p. 1, section 6 and Fig. 6.2), 20 t TNT each as the reports scale
// them, each in the air it went off in: Pre-Schooner's measured lapse rates (unstable, past the dry adiabatic 0.0098 K/m);
// Dugout in neutral air, set against the reports' neutral-air figure. The surge's visible edge is where its dust's optical
// depth, 1.5 a h / r for grains of radius r, reaches 1.
function surge(charges, lapse, data, { cells = 96, size = 640, axis = 'x', after = [], tonnes = 20000 } = {}) {
  const bed = { columns: cells, rows: cells, width: size, depth: size, centre: [0, 0] },
    world = new PhysicsWorld({ rate: { num: 10, den: 1 }, gravity: [0, -g, 0] }),
    current = new GravityCurrentSolver('current', 'explosion');
  world.add(new ExplosionSolver(), {
    charges: charges.map(([x, depth]) => ({ position: [x, -depth, 0], energy: tonnes * 4.184e6, depth })),
  });
  world.add(new TerrainBed(), { ...bed, elevations: () => 0 });
  world.add(current, {
    bed,
    grains: [{ diameter: 5e-5, density: 2700 }],
    ambient: { lapse },
    surge: { ground: CRATER_GROUNDS.hardRock },
  });
  const edge = () => {
    let reach = 0;
    for (let i = cells / 2; i < cells; i++) {
      const q = axis === 'x' ? current.sample(i, cells / 2) : current.sample(cells / 2, i);
      if ((1.5 * q.depth * q.fractions[0]) / 2.5e-5 >= 1) reach = ((i + 0.5 - cells / 2) * size) / cells;
    }
    return reach;
  };
  let error = 0;
  const reached = data.map(([t, r]) => {
    world.advance(Math.round(t * 10));
    const e = edge();
    error += ((e - r) / r) ** 2;
    return Math.round(e);
  });
  let furthest = Math.max(...reached);
  for (const t of after) {
    world.advance(Math.round(t * 10));
    furthest = Math.max(furthest, edge());
  }
  return {
    rms: Math.sqrt(error / data.length),
    reached,
    furthest,
    ledger: current.ledgerTotals(),
    held: current.holds(),
  };
}

test("a buried charge's base surge reaches as far as Pre-Schooner's and Dugout's did, nearer than the reports' predictions", () => {
  // Fitted: Delta, 12.7 m down, lapse 0.0249 K/m (its radius against time, read from the figure to +- 5 m). The column is
  // what its vented gas fills (FIRE-05's air share), so a deeper charge, venting less, raises less.
  const later = [40, 50, 60, 70, 80, 90];
  const delta = surge(
    [[0, 12.7]],
    0.0249,
    [
      [6, 40],
      [9, 80],
      [13.5, 130],
      [18, 162],
      [21.5, 180],
      [27, 215],
      [33, 228],
    ],
    { after: later },
  );
  assert.ok(delta.rms < 0.25, `Delta ${delta.rms} ${delta.reached}`);
  // Held out: Alfa, 17.7 m down at 0.0178 K/m, and Charlie, 20.2 m at 0.015 K/m. Rohrer's PNE-503 Table II gives their
  // actual furthest radii (98 and 86 m) and his pre-shot predictions by 0.3-power scaling from Danny Boy (90 and 36 m):
  // over the two the solver is to be nearer on average than those predictions (33 percent), and nearer on Charlie, the
  // deepest; on Alfa the prediction is nearer (8 percent against about 26), as docs/limits.md records.
  const alfa = surge(
    [[0, 17.7]],
    0.0178,
    [
      [2, 32],
      [5, 52],
      [8, 70],
      [11, 91],
      [15, 97],
    ],
    { after: [20, 25, 30, 35, ...later] },
  );
  const charlie = surge(
    [[0, 20.2]],
    0.015,
    [
      [1.5, 23],
      [6, 55],
      [9, 79],
      [16, 87],
    ],
    { after: [20, 25, 30, 35, ...later] },
  );
  // Held out only (Delta was fitted): the solver nearer on average than Rohrer's predictions, and nearer on Charlie.
  const error = (reached, actual) => Math.abs(reached / actual - 1),
    ours = [error(alfa.furthest, 98), error(charlie.furthest, 86)],
    theirs = [error(90, 98), error(36, 86)],
    mean = (v) => v.reduce((x, y) => x + y, 0) / v.length;
  assert.ok(mean(ours) < mean(theirs), `${ours} against the predictions' ${theirs}`);
  assert.ok(ours[1] < theirs[1], `Charlie reached ${charlie.furthest} m`);
  // Held out: Dugout's row of five, 18 m down and 13.7 m apart, 22.4 t of TNT each (PNE-600F Table 1.2), their craters
  // overlapping into one trench and their vents into one column. In neutral air it is to come nearer its actual 320 m
  // than the report's own neutral-air prediction, 395 m.
  const dugout = surge(
    [-2, -1, 0, 1, 2].map((k) => [13.7 * k, 18]),
    g / 1005,
    [
      [6, 330],
      [8, 390],
      [14, 520],
      [27, 790],
      [34, 910],
      [42, 1040],
      [44, 1060],
    ].map(([t, ft]) => [t, ft * 0.3048]),
    { cells: 128, size: 1024, axis: 'z', after: [50, 60, 70, 80, 90], tonnes: 22400 },
  );
  assert.ok(Math.abs(dugout.furthest - 320) < Math.abs(395 - 320), `Dugout reached ${dugout.furthest} m`);
  // What poured out balances to rounding.
  const l = dugout.ledger;
  assert.ok(
    Math.abs(l.released + l.entrained - dugout.held.volume - l.lofted - l.left - l.grains[0].settled) <
      1e-9 * l.released,
  );
});

test("reversing-buoyancy currents lift off where Hogg, Huppert and Hallworth's did, nearer than their box model", () => {
  // A. J. Hogg, H. E. Huppert and M. A. Hallworth 1999 (Phys. Fluids 11, Tables I and II): 23 micron silicon carbide in
  // water and methanol, 10 cm locks as deep as the 20 cm of fresh water. The light interstitial fluid is carried as the
  // solver's gas at the temperature that gives its density, rho_a - rho_i = gamma phi0 (rho_p - rho_i) by their eq. 2 and
  // Table II's gamma. Measured lift-off and their box model's (with its empirical factor 1.6), cm:
  for (const [phi, gamma, measured, box] of [
    [0.034, 0.22, 375, 465],
    [0.019, 0.4, 201, 329],
    [0.012, 0.6, 123, 224],
    [0.009, 0.8, 69, 138],
  ]) {
    const lighter = gamma * phi * (3217 - 980),
      { world, current, front } = channel({
        cells: 950,
        length: 9.5,
        rate: 10,
        ambient: { density: 1000, viscosity: 1e-6, heat: 4186 },
        grains: [{ diameter: 23e-6, density: 3217, heat: 0 }],
        ambientDepth: 0.2,
        releases: [
          {
            position: [0, 0],
            radius: 0.1,
            height: 0.2,
            fractions: [phi],
            temperature: (293 * 1000) / (1000 - lighter),
          },
        ],
      });
    let furthest = 0;
    for (let f = 10; f <= 3000 && (f <= 10 || current.holds().volume > 0); f += 10) {
      world.advance(f);
      furthest = Math.max(furthest, front(0.002) * 100);
    }
    assert.ok(current.ledgerTotals().lofted > 0, 'it lifted off');
    assert.ok(
      Math.abs(furthest - measured) < Math.abs(box - measured),
      `${furthest} cm against ${measured} (box ${box})`,
    );
  }
});

test("an entraining lock release grows its volume as Johnson and Hogg's own model does", () => {
  // C. G. Johnson and A. J. Hogg 2013 (J. Fluid Mech. 731, Appendix B): at early times the volume grows by the integral of
  // u / (1 + psi Ri) over Hoult's similarity solution, h = K^2/(9 t^2/3) (y^2 - 1 + 4/Fr^2), u = 2 K y / (3 t^1/3), so
  // V / V0 = 1 + (3/4) (2 K^2 / 3) t^4/3 int_0^1 y / (1 + psi Ri(y)) dy, Ri = (y^2 - 1 + 4/Fr^2) / (4 y^2), psi 27, in
  // their units (lengths sqrt(B0 / (g' E0)), times sqrt(L / (g' E0)), E0 0.075). Their release: a square lock sqrt(E0) a
  // side, held at the solver's own front Froude number, 1.19, and no drag; at t = 10.
  const Fr = 1.19,
    K = ((27 * Fr * Fr) / (12 - 2 * Fr * Fr)) ** (1 / 3),
    n = 2000;
  let integral = 0;
  for (let k = 0; k < n; k++) {
    const y = (k + 0.5) / n;
    integral += y / (1 + (27 * (y * y - 1 + 4 / (Fr * Fr))) / (4 * y * y)) / n;
  }
  const theirs = 1 + 0.75 * ((2 * K * K) / 3) * 10 ** (4 / 3) * integral,
    E0 = 0.075,
    lock = Math.sqrt(E0),
    T = Math.sqrt(1 / E0),
    rhoM = 1000 / (1 - 1 / g),
    { world, current } = channel({
      cells: 1200,
      length: 24,
      friction: 0,
      grains: [{ diameter: 0, density: 1000 + (rhoM - 1000) / 0.01 }],
      releases: [{ position: [0, 0], radius: lock, height: lock, fractions: [0.01] }],
    });
  world.advance(Math.round(10 * T * 60));
  const l = current.ledgerTotals(),
    ours = (l.released + l.entrained) / l.released;
  assert.ok(Math.abs(ours - theirs) < 0.03, `V/V0 ${ours} against Johnson and Hogg's ${theirs}`);
});
