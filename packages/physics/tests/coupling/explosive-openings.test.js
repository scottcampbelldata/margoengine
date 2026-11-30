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
    this.rooms = [[0, volume, 1]];
    // The opening at the wall's middle, fixed in the world, its normal out of the receiving room toward the charge.
    const mid = (wall[0] + wall[1]) / 2,
      out = wall[0] > 0.459 ? -1 : 1;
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

test('the shock through an opening into a room, held out on Sochet et al.: twenty receiving-room peaks, nothing fitted', () => {
  const rows = [];
  for (const [key, measured] of Object.entries(MEASURED)) {
    const [config, opening] = key.split('-'),
      model = peaks(config, opening);
    for (const [g, m] of Object.entries(measured)) rows.push({ key, g, m, p: model[g] });
  }
  const logs = rows.map((r) => Math.log(r.p / r.m)),
    mean = logs.reduce((s, v) => s + v, 0) / logs.length,
    spread = Math.exp(Math.sqrt(logs.reduce((s, v) => s + (v - mean) ** 2, 0) / logs.length));
  const table = rows.map((r) => `${r.key} ${r.g}: ${r.p.toFixed(2)} against ${r.m}`).join('; ');
  // Unbiased on the whole: the geometric mean of model over measured within 20 % of 1 (docs/limits.md records each).
  assert.ok(Math.abs(Math.exp(mean) - 1) < 0.2, `geometric mean ${Math.exp(mean)}: ${table}`);
  // Its geometric spread is the model's measured miss: one path through the opening's centre, no opening size and no
  // reflections inside the small room, where the measured scatter between repeat gauges is about 5 % (Table 3).
  assert.ok(spread < 1.9, `geometric spread ${spread}: ${table}`);
  // Every gauge within a factor of 3.5: the worst are the floor gauge by the small opening, 3.2 times over (C2-WSO L), and
  // the gauge deep in the small room behind the large one, 3.3 times under (C4-WLO G). UFC 3-340-02's method, the one
  // published model of this loading, overpredicts by up to six times (Eytan, Forth and Pickering 2024).
  for (const r of rows) assert.ok(r.p / r.m < 3.5 && r.m / r.p < 3.5, `${r.key} ${r.g}: ${r.p} against ${r.m}`);
});
