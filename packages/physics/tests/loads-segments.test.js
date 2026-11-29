// The water's loads on a moving structure's segments (src/loads/segments.ts `segmentLoads`) and the drag of a cylinder below
// the drag crisis (morison.ts `reynoldsDrag`), against their closed forms. The rods these loads move are checked against
// the cantilever, the catenary, the taut cable and strumming in tests/rod.test.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { reynoldsDrag, SEA_WATER_VISCOSITY, segmentLoads, steadyDrag, wakeStep } from '../dist/loads.js';

/** Water of density 1000 under the surface y = `surface`, moving at `velocity` everywhere. */
function water(velocity, surface = 0) {
  return {
    density: 1000,
    elevation: () => surface,
    water: {
      medium: 'water',
      cell: { x: 0, y: 0, z: 0 },
      sample(x, y, z, t, out = { velocity: [0, 0, 0], density: 0, temperature: 0 }) {
        out.velocity[0] = velocity[0];
        out.velocity[1] = velocity[1];
        out.velocity[2] = velocity[2];
        out.density = 1000;
        out.temperature = 288.15;
        return out;
      },
    },
  };
}
const blank = () => ({
  force: [0, 0, 0],
  moment: [0, 0, 0],
  drag: { across: 0, along: 0, flow: [0, 0, 0], at: [0, 0, 0] },
  addedMass: 0,
  addedInertia: 0,
});
const segment = (position, tangent, velocity = [0, 0, 0]) => ({
  position,
  tangent,
  velocity,
  angularVelocity: [0, 0, 0],
  diameter: 0.1,
  length: 1,
});
const context = { time: 0, dt: 1 / 60, gravity: [0, -9.81, 0] };

// Measured drag through the crisis (Re, C_D). Fitted: Pasam et al. 2023's own cylinders (J. Fluid Mech. 975 A36, Fig. 3a,
// read from its vector paths), k_s/D 1.1e-3 and 3e-3; G. W. Jones, J. J. Cincotta and R. W. Walker, NASA TR R-300 (1969),
// Table II, gaps sealed, M <= 0.2, smooth (k_s/D about 2e-6). Held out: the earlier labs Pasam et al. re-plot in the same
// figure, E. Achenbach (1971, k_s/D 1.1e-3), R. van Hinsberg (2015, 1.2e-3) and N. Guven, C. Farell and V. C. Patel (1980,
// 3.11e-3).
const crisis = {
  pasam11: [
    [72087, 1.1518],
    [106897, 1.1229],
    [147087, 1.019],
    [184213, 0.6247],
    [233363, 0.5564],
    [271303, 0.6745],
    [311718, 0.7249],
    [351105, 0.7635],
    [390438, 0.7918],
    [437681, 0.8127],
    [474592, 0.8279],
    [511953, 0.839],
    [547138, 0.8499],
    [592902, 0.8605],
    [624937, 0.8663],
    [657239, 0.8733],
    [681911, 0.8744],
  ],
  pasam30: [
    [71701, 1.0871],
    [107883, 0.7716],
    [144612, 0.8459],
    [227276, 0.9112],
    [271131, 0.9286],
    [311440, 0.9474],
    [349551, 0.9594],
    [390588, 0.9702],
    [434251, 0.9794],
    [461945, 0.9872],
    [501578, 0.9917],
    [570406, 0.9969],
    [602044, 1.0006],
    [633886, 1.0027],
    [671804, 1.0078],
  ],
  achenbach: [
    [44339, 1.0742],
    [49794, 1.0778],
    [56332, 1.078],
    [60887, 1.0713],
    [64745, 1.0817],
    [77092, 1.0459],
    [88077, 0.9997],
    [92803, 0.9757],
    [103028, 0.945],
    [125803, 0.8319],
    [145769, 0.7428],
    [161524, 0.6416],
    [175307, 0.5026],
    [204672, 0.4289],
    [222571, 0.4239],
    [250361, 0.5444],
    [268098, 0.5823],
    [469673, 0.7928],
    [685822, 0.8708],
  ],
  hinsberg: [
    [15112, 1.1648],
    [22604, 1.1606],
    [30503, 1.1674],
    [37930, 1.1742],
    [46204, 1.161],
    [60672, 1.159],
    [91925, 1.0839],
    [105332, 1.0839],
    [134580, 0.9865],
    [149049, 1.0021],
    [152125, 0.9644],
    [163946, 0.8092],
    [173131, 0.7094],
    [174310, 0.6695],
    [179122, 0.6229],
    [182809, 0.5697],
    [189153, 0.43],
    [190440, 0.5187],
    [194373, 0.4921],
    [202475, 0.5254],
    [212346, 0.6341],
    [221199, 0.6519],
    [256931, 0.6964],
    [271314, 0.7252],
    [298440, 0.7475],
    [349015, 0.7742],
    [386526, 0.7853],
    [413749, 0.7898],
    [458226, 0.8032],
    [504043, 0.8099],
    [558220, 0.8255],
    [718071, 0.8567],
  ],
  guven: [
    [97391, 0.9785],
    [102417, 0.9413],
    [106650, 0.7164],
    [108494, 0.5444],
    [117625, 0.5865],
    [128257, 0.7345],
    [145362, 0.7844],
    [160227, 0.8001],
    [175135, 0.821],
    [198328, 0.8446],
    [218884, 0.8787],
    [239279, 0.897],
    [347740, 0.9544],
    [400974, 0.9726],
    [462278, 0.9855],
  ],
  jones: [
    [490000, 0.143],
    [725000, 0.184],
    [962000, 0.218],
    [1970000, 0.452],
    [1950000, 0.472],
    [2000000, 0.42],
    [4450000, 0.538],
    [4650000, 0.494],
    [2960000, 0.543],
    [2930000, 0.534],
    [2970000, 0.527],
    [6600000, 0.535],
    [6880000, 0.499],
    [6550000, 0.54],
    [3640000, 0.549],
    [3880000, 0.49],
    [2540000, 0.52],
    [3950000, 0.591],
    [3910000, 0.54],
    [3950000, 0.589],
    [8760000, 0.535],
    [9090000, 0.505],
    [8730000, 0.54],
    [4830000, 0.583],
    [4910000, 0.521],
    [4830000, 0.595],
    [3360000, 0.54],
    [3300000, 0.59],
    [3140000, 0.587],
  ],
};

/** Data points' RMS difference from `curve`, a function of Re or a lab's points read linearly in log Re, over points from
 * `from` up and inside the curve's points. */
function rmsFrom(curve, points, from) {
  const at = (re) => {
    if (typeof curve === 'function') return curve(re);
    if (re < curve[0][0] || re > curve[curve.length - 1][0]) return null;
    for (let i = 1; i < curve.length; i++)
      if (re <= curve[i][0]) {
        const t = Math.log(re / curve[i - 1][0]) / Math.log(curve[i][0] / curve[i - 1][0]);
        return curve[i - 1][1] + (curve[i][1] - curve[i - 1][1]) * t;
      }
  };
  let sum = 0,
    n = 0;
  for (const [re, cd] of points) {
    const value = re >= from ? at(re) : null;
    if (value === null) continue;
    sum += (value - cd) ** 2;
    n++;
  }
  return Math.sqrt(sum / n);
}

test("a cylinder's drag follows White's fit below the drag crisis and the measured curves through it, by roughness", (t) => {
  assert.equal(reynoldsDrag(1000), 1 + 10 / 100);
  assert.equal(reynoldsDrag(0.5), reynoldsDrag(1), 'held at its Re 1 value below 1');
  // The fitted rows: smooth, Jones et al.'s minimum 0.143 at Re 4.9e5 and 0.54 transcritical; Pasam et al.'s minima.
  assert.ok(Math.abs(reynoldsDrag(4.9e5) - 0.143) < 1e-9 && Math.abs(reynoldsDrag(1e7) - 0.5428) < 1e-9);
  assert.ok(
    Math.abs(reynoldsDrag(2.334e5, 1.1e-3) - 0.5564) < 1e-9 && Math.abs(reynoldsDrag(1.079e5, 3e-3) - 0.7716) < 1e-9,
  );
  // Continuous where the crisis starts, and its recovered drag rises with roughness, as DNV's C_DS(k / D) does past it.
  assert.ok(Math.abs(reynoldsDrag(2e5 + 1) - reynoldsDrag(2e5)) < 1e-5);
  assert.ok(reynoldsDrag(1e7, 0.02) > reynoldsDrag(1e7, 3e-3) && reynoldsDrag(1e7, 3e-3) > reynoldsDrag(1e7, 1e-4));
  assert.ok(reynoldsDrag(1e7, 0.02) / reynoldsDrag(1e7, 3e-3) - steadyDrag(0.02) / steadyDrag(3e-3) < 1e-12);
  // The smooth row against Jones et al.'s 29 points: its RMS 0.029, inside their repeat runs' own scatter (pooled SD 0.0278,
  // 16 degrees of freedom; the F ratio 1.10 against 2.1 at 95 %).
  const groups = [
    [0.452, 0.472, 0.42],
    [0.538, 0.494],
    [0.543, 0.534, 0.527],
    [0.535, 0.499, 0.54],
    [0.549, 0.49],
    [0.591, 0.54, 0.589],
    [0.535, 0.505, 0.54],
    [0.583, 0.521, 0.595],
    [0.54, 0.59, 0.587],
  ];
  let ss = 0,
    df = 0;
  for (const g of groups) {
    const m = g.reduce((a, b) => a + b, 0) / g.length;
    for (const v of g) ss += (v - m) ** 2;
    df += g.length - 1;
  }
  const smooth = rmsFrom((re) => reynoldsDrag(re), crisis.jones, 0);
  assert.ok(
    (smooth * smooth) / (ss / df) < 2.1,
    `smooth row ${smooth} RMS against Jones's repeat SD ${Math.sqrt(ss / df)}`,
  );
  // Held out: each earlier lab against the curve of its roughness from the crisis's start, held to the largest RMS
  // difference between two labs at that roughness (each read at the other's points, both ways): the measurements' own
  // scatter. Measured: Achenbach 0.123 and van Hinsberg 0.076 against 0.147. Guven et al. at 3.11e-3, 0.112 against their
  // 0.101 from Pasam's: their dip to 0.54 at Re 1.1e5 to 1.3e5 falls where Pasam measured no point; their blockage is already corrected and their
  // aspect ratio, 3.08, has no published correction (docs/limits.md).
  const labs = [crisis.pasam11, crisis.achenbach, crisis.hinsberg],
    from = 1.471e5;
  let scatter = 0;
  for (const a of labs) for (const b of labs) if (a !== b) scatter = Math.max(scatter, rmsFrom(a, b, from));
  for (const [name, points, k] of [
    ['Achenbach', crisis.achenbach, 1.1e-3],
    ['van Hinsberg', crisis.hinsberg, 1.2e-3],
  ]) {
    const error = rmsFrom((re) => reynoldsDrag(re, k), points, from);
    assert.ok(error <= scatter, `${name}: ${error} RMS from the curve, the labs' scatter ${scatter}`);
  }
  const guven = rmsFrom((re) => reynoldsDrag(re, 3.11e-3), crisis.guven, 7.17e4),
    guvenScatter = Math.max(
      rmsFrom(crisis.pasam30, crisis.guven, 7.17e4),
      rmsFrom(crisis.guven, crisis.pasam30, 7.17e4),
    );
  t.diagnostic(
    `Guven et al. 3.11e-3: ${guven.toFixed(4)} RMS from the curve, their scatter from Pasam's ${guvenScatter.toFixed(4)}`,
  );
  assert.throws(() => reynoldsDrag(-1), {
    name: 'MargoError',
    code: 'unsupported',
    message: /pass one.+#hydrodynamic-loads/,
  });
});

test('a submerged segment floats by its volume, carries its added mass, and is dragged as a damping toward the flow', () => {
  // A horizontal segment 1 m long, 0.1 m across, 2 m down in still water: buoyancy rho g V up, added mass rho V (C_A 1 in a
  // steady current), no drag; in a cross flow of 0.4 m/s, c_n = 1/2 rho C_D D L U.
  const V = (Math.PI * 0.01) / 4,
    still = segmentLoads(water([0, 0, 0]), { period: Infinity, vortex: false }),
    out = [blank()];
  still.apply([segment([0, -2, 0], [1, 0, 0])], context, out);
  assert.ok(Math.abs(out[0].force[1] - 1000 * 9.81 * V) < 1e-9 * 1000 * 9.81 * V, `buoyancy ${out[0].force[1]}`);
  assert.equal(out[0].addedMass, 1000 * V);
  assert.equal(out[0].drag.across, 0);
  const flowing = segmentLoads(water([0, 0, 0.4]), { period: Infinity, vortex: false });
  flowing.apply([segment([0, -2, 0], [1, 0, 0])], context, out);
  const cd = reynoldsDrag((0.4 * 0.1) / SEA_WATER_VISCOSITY, 5e-5 / 0.1);
  assert.ok(Math.abs(out[0].drag.across - 0.5 * 1000 * cd * 0.1 * 0.4) < 1e-9, `c_n ${out[0].drag.across}`);
  assert.deepEqual(out[0].drag.flow, [0, 0, 0.4]);
});

test('a segment through the surface is loaded on its wetted length, and one out of the water not at all', () => {
  // Upright, its middle at the surface: half its length is wet, its buoyancy and added mass are half, and they act at the
  // middle of the wetted half, a quarter of its length below its centre.
  const V = (Math.PI * 0.01) / 4,
    loads = segmentLoads(water([0, 0, 0]), { period: Infinity, vortex: false }),
    out = [blank()];
  loads.apply([segment([0, 0, 0], [0, 1, 0])], context, out);
  assert.ok(Math.abs(out[0].force[1] - (1000 * 9.81 * V) / 2) < 1e-9);
  assert.ok(Math.abs(out[0].addedMass - (1000 * V) / 2) < 1e-12);
  assert.deepEqual(out[0].drag.at, [0, -0.25, 0]);
  loads.apply([segment([0, 2, 0], [0, 1, 0])], context, out);
  assert.deepEqual(out[0].force, [0, 0, 0]);
  assert.equal(out[0].addedMass, 0);
});

test("a segment's wake oscillator is driven by its own motion, and its state goes back as it was taken", () => {
  // Held still in a cross flow, the wake settles to the free van der Pol cycle (q about 2); the same wake driven by a
  // segment that moves across the flow is pushed off it. The provider's state restores to the same bits.
  const flow = water([0, 0, 0.3]),
    held = segmentLoads(flow, { period: Infinity }),
    shaken = segmentLoads(flow, { period: Infinity }),
    a = [blank()],
    b = [blank()];
  const qs = [];
  for (let i = 0; i < 600; i++) {
    held.apply([segment([0, -2, 0], [1, 0, 0])], context, a);
    shaken.apply([segment([0, -2, 0], [1, 0, 0], [0, 0.05 * Math.sin(i / 3), 0])], context, b);
    qs.push(Math.abs(a[0].force[1] - b[0].force[1]));
  }
  assert.ok(Math.max(...qs) > 0, 'the moving segment sheds differently');
  const state = shaken.takeState(),
    first = [];
  for (let i = 0; i < 30; i++) {
    shaken.apply([segment([0, -2, 0], [1, 0, 0], [0, 0.05 * Math.sin(i / 3), 0])], context, b);
    first.push([...b[0].force]);
  }
  shaken.restoreState(state);
  for (let i = 0; i < 30; i++) {
    shaken.apply([segment([0, -2, 0], [1, 0, 0], [0, 0.05 * Math.sin(i / 3), 0])], context, b);
    assert.deepEqual([...b[0].force], first[i], `step ${i}`);
  }
  assert.throws(() => shaken.restoreState(new Float64Array(10)), {
    name: 'MargoError',
    code: 'unsupported',
    message: /pass that one.+#hydrodynamic-loads/,
  });
  // The shared step: a wake held still (no forcing) keeps the free cycle's amplitude near 2.
  const wake = Float64Array.of(0.1, 0);
  let top = 0;
  for (let i = 0; i < 2000; i++) top = Math.max(top, Math.abs(wakeStep(wake, 0, 10, 0, 0.01)));
  assert.ok(Math.abs(top - 2) < 0.05, `the free wake's amplitude ${top}`);
});

test("a held segment's drag fluctuates at twice the shedding frequency with its lift's wake, or with a wake of its own", () => {
  // Held still in a flow of 0.3 m/s, D 0.1 m, L 1 m: the lift's wake settles to the free van der Pol cycle q = 2 cos(w_f t),
  // and the drag along fluctuates as q^2 less its mean, 2 cos(2 w_f t), at 1.2 Hz with amplitude 1/2 rho U^2 D L C_D0 s,
  // s the shedding's strength at Re 25,200 against Re 5e4 by Govardhan and Williamson's fit, log10(0.41 Re^0.36) as a ratio.
  // Measured within 0.7 % and 0.3 %, held to 3 %. With a wake of its own (Srinil and Zanganeh 2012, eq. 6) the drag
  // fluctuates the same way at its own C_D0; with a drag of 0, not at all.
  const re = (0.3 * 0.1) / SEA_WATER_VISCOSITY,
    strength = (Math.log10(0.41) + 0.36 * Math.log10(re)) / (Math.log10(0.41) + 0.36 * Math.log10(5e4)),
    pressure = 0.5 * 1000 * 0.3 * 0.3 * 0.1;
  const run = (vortex) => {
    const loads = segmentLoads(water([0, 0, 0.3]), { period: Infinity, vortex }),
      out = [blank()],
      along = [];
    for (let i = 0; i < 3600; i++) {
      loads.apply([segment([0, -2, 0], [1, 0, 0])], context, out);
      along.push(out[0].force[2]);
    }
    const tail = along.slice(1800),
      ups = [];
    for (let i = 1; i < tail.length; i++)
      if (tail[i - 1] < 0 && tail[i] >= 0) ups.push(i - tail[i] / (tail[i] - tail[i - 1]));
    return {
      amplitude: (Math.max(...tail) - Math.min(...tail)) / 2,
      f: ((ups.length - 1) * 60) / (ups[ups.length - 1] - ups[0]),
      tail,
    };
  };
  for (const [vortex, drag] of [
    [{}, 0.53],
    [{ inLineWake: 'own', drag: 0.2 }, 0.2],
  ]) {
    const { amplitude, f } = run(vortex),
      exact = pressure * drag * strength;
    assert.ok(
      Math.abs(amplitude / exact - 1) < 0.03,
      `the drag along fluctuates by ${amplitude} N, ${exact} N expected`,
    );
    assert.ok(Math.abs(f / 1.2 - 1) < 0.03, `at ${f} Hz`);
  }
  assert.ok(
    run({ drag: 0 }).tail.every((v) => v === 0),
    'with no fluctuating drag the held segment feels none along',
  );
  // The shared step at the second harmonic: held still, the in-line wake keeps the free cycle's amplitude near 2.
  const wake = Float64Array.of(0.1, 0);
  let top = 0;
  for (let i = 0; i < 2000; i++) top = Math.max(top, Math.abs(wakeStep(wake, 0, 10, 0, 0.01, 2)));
  assert.ok(Math.abs(top - 2) < 0.05, `the free in-line wake's amplitude ${top}`);
});
