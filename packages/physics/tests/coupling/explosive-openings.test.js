// The shock a blast sends into a room through an opening (FIRE-04, `BlastOptions.rooms`), held out on a measured civil
// data set with nothing fitted to it: I. Sochet, K. Gault and L. Hakenholz, "Propagation of shock waves in two rooms
// communicating through an opening" (IntechOpen, 2019, https://doi.org/10.5772/intechopen.87190, CC BY): a small-scale model
// building 1.23 x 0.51 x 0.24 m inside, a 1.0129 g propane-oxygen charge on its floor (the authors' TNT equivalent: the same
// mass), a movable wall 0.04 m thick with a centred opening of 0.00768 m^2 (WSO, 0.128 x 0.06 m) or 0.0305 m^2 (WLO,
// 0.254 x 0.12 m), and the peak overpressures of Table 3 at the gauges of the receiving room ("r"), the gauges placed as
// Figure 2 draws them. Axes here: x across the building from its west wall, y up, z along it from its south wall.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  apertureTransmission,
  BlastSolver,
  ExplosionSolver,
  envelopesField,
  FACE_LAYOUT,
  facesField,
  ventsField,
} from '../../dist/explosive.js';
import { Physics } from '../../dist/index.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';

await Physics.load();
const zero = [0, 0, 0];
// Gauges: [x, height, z from the south wall, inward normal]: on the floor (L, I, G, F) or the east wall at half height.
const GAUGES = {
  L: [0.26, 0, 0.124, [0, 1, 0]],
  I: [0.265, 0, 0.781, [0, 1, 0]],
  G: [0.265, 0, 1.098, [0, 1, 0]],
  F: [0.115, 0, 1.2, [0, 1, 0]],
  O: [0.51, 0.12, 0.092, [-1, 0, 0]],
  C: [0.51, 0.12, 0.781, [-1, 0, 0]],
  D: [0.51, 0.12, 1.098, [-1, 0, 0]],
};
// Each configuration's dividing wall (its faces' distance from the south wall) and the receiving room's volume and gauges.
const CONFIGS = {
  C2: { wall: [0.275, 0.315], volume: 0.0337, gauges: ['L', 'O'] },
  C3: { wall: [0.594, 0.634], volume: 0.0729, gauges: ['I', 'G', 'F', 'C', 'D'] },
  C4: { wall: [0.909, 0.949], volume: 0.0344, gauges: ['G', 'F', 'D'] },
};
const OPENINGS = { WSO: 0.00768, WLO: 0.0305 };
// Table 3, bar, the receiving room's gauges.
const MEASURED = {
  'C2-WSO': { L: 0.3, O: 0.4 },
  'C2-WLO': { L: 0.5, O: 0.6 },
  'C3-WSO': { I: 0.4, G: 0.2, F: 0.3, C: 0.4, D: 0.4 },
  'C3-WLO': { I: 0.8, G: 0.3, F: 0.5, C: 0.6, D: 0.5 },
  'C4-WSO': { G: 0.4, F: 0.2, D: 0.4 },
  'C4-WLO': { G: 1.0, F: 0.3, D: 0.4 },
};

/** A stand-in for the model building: the receiving room's gauges as its inner faces, its room and its opening. */
class Building {
  constructor(body, config, opening) {
    const { wall, volume, gauges } = CONFIGS[config];
    this.id = 'house';
    this.fields = [facesField('house'), envelopesField('house'), ventsField('house')];
    const p = body.position;
    // [row, offset, normal, area, -(envelope + 1), 0, 0, 0]: a 1 cm^2 gauge face looking into room 0.
    this.faces = gauges.map((g) => {
      const [x, y, z, n] = GAUGES[g];
      return [body.row, x - p[0], y - p[1], z - p[2], ...n, 1e-4, -1, 0, 0, 0];
    });
    // The receiving room's box, fixed in the world: the building's inside on the far side of the wall from the charge.
    const beyond = wall[0] > 0.459;
    // Room 1, the charge's: the rest of the building, no opening of its own (its echoes reach the opening).
    const charging = beyond ? [0, wall[0]] : [wall[1], 1.23];
    this.rooms = [
      [0, volume, 1, -1, 0, 0, beyond ? wall[1] : 0, 0.51, 0.24, beyond ? 1.23 : wall[0]],
      [1, 0.51 * 0.24 * (charging[1] - charging[0]), 0, -1, 0, 0, charging[0], 0.51, 0.24, charging[1]],
    ];
    // The opening at the wall's middle, fixed in the world, its normal out of the receiving room toward the charge.
    const mid = (wall[0] + wall[1]) / 2,
      out = beyond ? -1 : 1;
    this.vents = [[0, -1, 0.255, 0.12, mid, 0, 0, out, OPENINGS[opening]]];
  }
  describe() {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => 0,
      fields: this.fields.map((field) => ({ field, access: 'write' })),
    };
  }
  init(host) {
    const write = (name, layout, rows) => {
      const region = host.allocate(name, rows.flat().length * 8, 'f64', layout);
      new Float64Array(host.memory.buffer, region.byteOffset, rows.flat().length).set(rows.flat());
      return region;
    };
    this.regions = [
      write('faces', FACE_LAYOUT, this.faces),
      write('rooms', 1, this.rooms),
      write('vents', 1, this.vents),
    ];
  }
  step() {}
  exportPorts(tick) {
    return this.fields.map((field, i) => ({ field: field.name, region: this.regions[i], tick, cell: [0, 0, 0] }));
  }
  importPorts() {}
  stateRegions() {
    return this.regions;
  }
  extraState() {
    return [];
  }
}

/** The peaks the blast gives the receiving room's gauges in configuration `config` with opening `opening`, bar. */
function peaks(config, opening) {
  const physics = new Physics(null, { gravity: zero, fixedTimestep: 1 / 960 });
  const body = physics.addBody(null, {
    position: [0.255, 0.12, 0.615],
    colliders: { shape: 'box', halfExtents: [0.255, 0.12, 0.615], mass: 1e12 },
  });
  const house = new Building(body, config, opening);
  const source = new ExplosionSolver('charge');
  const blast = new BlastSolver(source.explosionsField, 'blast', { faces: house.fields[0], rooms: true });
  const world = new PhysicsWorld({ rate: { num: 960, den: 1 }, gravity: zero })
    .add(new RigidSolver(), { physics })
    .add(source, { charges: [{ position: [0.21, 0, 0.459], time: 0.01, mass: 1.0129e-3 }] })
    .add(house, {})
    .add(blast, { physics })
    .couple(['blast', 'rigid'], 'staggered');
  world.advance(24);
  return Object.fromEntries(CONFIGS[config].gauges.map((g, i) => [g, blast.faceLoad(i)[3] / 1e5]));
}

// The one published model of this loading: UFC 3-340-02 (2008), section 2-15.4.4, the mean peak pressure on an interior
// side wall or roof of a room a shock enters through an opening in its front wall, Pmax = K / (Lw / L) with K from
// Eqs 2-16 to 2-21 (for a front wall 3/2 <= W/H <= 6), Pso and Lw read from its Figure 2-15 (hemispherical TNT) at the
// opening's distance (the chart's own data, the DPlot file 02_015.GRF; psi and ft/lb^(1/3) against Z in ft/lb^(1/3), the
// points either side of the three distances here). It applies to the east-wall gauges (O, C, D: side walls, W/H 2.1); the
// floor in the roof's place has W/H 0.47, outside it, so the twelve floor gauges have no published comparator.
const UFC_PSO = [
  [4.57304, 51.5121],
  [4.72238, 47.8329],
  [4.8766, 44.4228],
  [11.6127, 7.24401],
  [11.992, 6.83835],
];
const UFC_LW = [
  [4.64946, 1.20311],
  [4.77744, 1.2448],
  [4.90894, 1.28138],
  [11.7047, 2.61635],
  [12.0269, 2.65685],
];
function chart(points, z) {
  for (let k = 0; k + 1 < points.length; k++) {
    const [x0, y0] = points[k],
      [x1, y1] = points[k + 1];
    if (z >= x0 && z <= x1) return y0 * (y1 / y0) ** (Math.log(z / x0) / Math.log(x1 / x0));
  }
  throw new RangeError(`Z ${z} is outside the chart points kept here`);
}
/** UFC 2-15.4.4's mean side-wall peak, bar, for configuration `config` and opening `opening`. */
function ufcSideWall(config, opening) {
  const { wall } = CONFIGS[config],
    beyond = wall[0] > 0.459,
    face = beyond ? wall[0] : wall[1],
    L = beyond ? 1.23 - wall[1] : wall[0],
    w3 = (1.0129e-3 / 0.45359237) ** (1 / 3),
    z = Math.hypot(0.255 - 0.21, 0.12, face - 0.459) / 0.3048 / w3,
    pso = chart(UFC_PSO, z),
    lw = chart(UFC_LW, z) * w3 * 0.3048,
    wh = 0.51 / 0.24,
    lh = L / 0.24,
    r = OPENINGS[opening] / (0.51 * 0.24);
  const A = 0.002 * wh ** 1.4467 - 0.0213,
    B = 2.2075 - 1.902 * wh ** -0.085,
    C = 1.231 + 0.0008 * wh ** 2.678,
    D = 2.573 * lh ** -0.444 - 0.3911,
    E = 0.4221 + 1.241 * r ** 0.367,
    K = (A + B * (lw / L) ** C) * D * E * pso ** 1.025;
  return ((K / (lw / L)) * 6894.757) / 1e5;
}

const stats = (ratios) => {
  const logs = ratios.map(Math.log),
    mean = logs.reduce((s, v) => s + v, 0) / logs.length;
  return {
    mean: Math.exp(mean),
    spread: Math.exp(Math.sqrt(logs.reduce((s, v) => s + (v - mean) ** 2, 0) / logs.length)),
    rms: Math.exp(Math.sqrt(logs.reduce((s, v) => s + v * v, 0) / logs.length)),
    worst: Math.exp(Math.max(...logs.map(Math.abs))),
  };
};

test('the shock through an opening into a room, held out on Sochet et al.: more accurate than UFC where it applies, nothing fitted', (t) => {
  const rows = [];
  for (const [key, measured] of Object.entries(MEASURED)) {
    const [config, opening] = key.split('-'),
      model = peaks(config, opening),
      ufc = ufcSideWall(config, opening);
    for (const [g, m] of Object.entries(measured))
      rows.push({ key, g, m, p: model[g], ufc: GAUGES[g][1] > 0 ? ufc : null });
  }
  const all = stats(rows.map((r) => r.p / r.m)),
    side = rows.filter((r) => r.ufc !== null),
    model = stats(side.map((r) => r.p / r.m)),
    ufc = stats(side.map((r) => r.ufc / r.m)),
    wins = side.filter((r) => Math.abs(Math.log(r.p / r.m)) < Math.abs(Math.log(r.ufc / r.m)));
  const table = rows
    .map(
      (r) => `${r.key} ${r.g}: ${r.p.toFixed(2)}${r.ufc !== null ? ` (UFC ${r.ufc.toFixed(2)})` : ''} against ${r.m}`,
    )
    .join('; ');
  // Reported, not bounds (docs/limits.md and the FIRE-04 audit record them): all twenty gauges' geometric mean, spread
  // and worst; on the eight side-wall gauges both models' geometric means and the gauges the model wins.
  t.diagnostic(
    `all 20: geometric mean ${all.mean.toFixed(2)}, spread ${all.spread.toFixed(2)}, worst ${all.worst.toFixed(2)}x; ` +
      `side walls (8): RMS ${model.rms.toFixed(2)} against UFC ${ufc.rms.toFixed(2)}, spread ${model.spread.toFixed(2)} against ` +
      `${ufc.spread.toFixed(2)}, worst ${model.worst.toFixed(2)}x against ${ufc.worst.toFixed(2)}x, mean ${model.mean.toFixed(2)} ` +
      `against ${ufc.mean.toFixed(2)}; wins ${wins.length} of 8: ${table}`,
  );
  assert.equal(side.length, 8);
  // The pass rule: at least as accurate as the best published model on the same data. Over the gauges UFC covers the
  // model is nearer the measurements in RMS log error (bias and scatter together), in spread and at its worst gauge.
  assert.ok(model.rms < ufc.rms, `RMS log error ${model.rms} against UFC's ${ufc.rms}: ${table}`);
  assert.ok(model.spread < ufc.spread, `spread ${model.spread} against UFC's ${ufc.spread}: ${table}`);
  assert.ok(model.worst < ufc.worst, `worst gauge ${model.worst} against UFC's ${ufc.worst}: ${table}`);
});

test('the opening passes the plane shock as the quasi-1D theory of an abrupt area change: whole, weak and choked', () => {
  // A whole wall open passes everything; a closed one nothing.
  assert.equal(apertureTransmission(1e5, 1), 1);
  assert.equal(apertureTransmission(1e5, 0), 0);
  // A weak shock: each step passes 2 alpha / (alpha + 1) (Kickliter, Acharya and Lieuwen 2025's acoustic limit), so the
  // opening 4 s / (1 + s)^2.
  for (const s of [0.01, 0.0628, 0.25, 0.5]) {
    const weak = (4 * s) / (1 + s) ** 2;
    assert.ok(
      Math.abs(apertureTransmission(100, s) / weak - 1) < 2e-3,
      `${s}: ${apertureTransmission(100, s)} against ${weak}`,
    );
  }
  // Stronger shocks choke the flow out of the opening; the share stays continuous through the onset (no jump between
  // neighbouring strengths) and between 0 and 1.
  for (const s of [0.0628, 0.25]) {
    let last = apertureTransmission(5e3, s);
    for (let p = 5e3 * 1.05; p < 3e5; p *= 1.05) {
      const share = apertureTransmission(p, s);
      assert.ok(share > 0 && share < 1 && Math.abs(share - last) < 0.03, `${s} at ${p} Pa: ${share} after ${last}`);
      last = share;
    }
  }
});
