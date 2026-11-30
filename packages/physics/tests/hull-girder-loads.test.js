// Hull-girder loads (Fitzgerald structure plan J2): the shear force and bending moment along a hull from its weight, the
// sea, flood and deck water, slamming and point loads, station by station. A box barge in still water and a box on a sine
// wave against the closed forms of beam theory, the section at both ends of a hull in balance (still, and moving with its
// inertia added) close to zero, and the stations' sum equal to the hull's whole wrench, load by load.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addDeckWater,
  addFloodWater,
  addPointLoad,
  addSea,
  addSlamming,
  addWeight,
  bodyGravity,
  floodLevel,
  hullStrips,
  SECTION_WORDS,
  sectionLoads,
  StationLoads,
  stationEdges,
  totalLoad,
} from '../dist/hull-girder.js';
import { GRAVITY, slamSlope, slamStations, volumeBelow, wettedLoads } from '../dist/seakeeping.js';

const RHO = 1000;
const identity = [0, 0, 0, 1];

/** A box from `lo` to `hi` (x, y, z), its faces gridded `n` along x and `m` across, wound outward. */
function box(lo, hi, n, m = 4) {
  const vertices = [],
    indices = [];
  for (const [axis, sign] of [
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [2, 1],
    [2, -1],
  ]) {
    const [u, v] = [0, 1, 2].filter((a) => a !== axis),
      nu = u === 0 ? n : m,
      nv = v === 0 ? n : m,
      first = vertices.length / 3;
    for (let i = 0; i <= nu; i++)
      for (let j = 0; j <= nv; j++) {
        const p = [0, 0, 0];
        p[axis] = sign > 0 ? hi[axis] : lo[axis];
        p[u] = lo[u] + ((hi[u] - lo[u]) * i) / nu;
        p[v] = lo[v] + ((hi[v] - lo[v]) * j) / nv;
        vertices.push(...p);
      }
    const at = (i, j) => first + i * (nv + 1) + j;
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++)
        for (const t of [
          [at(i, j), at(i + 1, j), at(i + 1, j + 1)],
          [at(i, j), at(i + 1, j + 1), at(i, j + 1)],
        ]) {
          const p = t.map((k) => vertices.slice(3 * k, 3 * k + 3)),
            e1 = [0, 1, 2].map((c) => p[1][c] - p[0][c]),
            e2 = [0, 1, 2].map((c) => p[2][c] - p[0][c]),
            nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          indices.push(...(nrm[axis] * sign > 0 ? t : [t[0], t[2], t[1]]));
        }
  }
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

/** A curved, ship-like closed hull: an ellipsoid of half-axes (a, b, c) centred at `centre`, wound outward. */
function ellipsoid([a, b, c], centre, rings = 24, segments = 32) {
  const vertices = [],
    indices = [];
  for (let i = 0; i <= rings; i++) {
    const t = (Math.PI * i) / rings;
    for (let j = 0; j < segments; j++) {
      const p = (2 * Math.PI * j) / segments;
      vertices.push(
        centre[0] - a * Math.cos(t),
        centre[1] + b * Math.sin(t) * Math.cos(p),
        centre[2] + c * Math.sin(t) * Math.sin(p),
      );
    }
  }
  const at = (i, j) => i * segments + (j % segments);
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segments; j++) {
      const tri = [
        [at(i, j), at(i + 1, j), at(i + 1, j + 1)],
        [at(i, j), at(i + 1, j + 1), at(i, j + 1)],
      ];
      for (const t of tri) {
        const p = t.map((k) => vertices.slice(3 * k, 3 * k + 3)),
          e1 = [0, 1, 2].map((q) => p[1][q] - p[0][q]),
          e2 = [0, 1, 2].map((q) => p[2][q] - p[0][q]),
          nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]],
          mid = [0, 1, 2].map((q) => (p[0][q] + p[1][q] + p[2][q]) / 3 - centre[q]);
        if (Math.hypot(...nrm) < 1e-12) continue;
        indices.push(...(nrm[0] * mid[0] + nrm[1] * mid[1] + nrm[2] * mid[2] > 0 ? t : [t[0], t[2], t[1]]));
      }
    }
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

/** A world vector in the axes of a body turned by the unit quaternion q. */
function toBody(q, v) {
  const [x, y, z, w] = [-q[0], -q[1], -q[2], q[3]],
    tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

const maxAbs = (values) => values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const word = (section, k, w) => section[SECTION_WORDS * k + w];

// A box barge 100 m by 10 m by 8 m deep at a draft of 4 m: its hull's weight even over its length and a cargo over the
// middle half, half the displacement each, in balance in still water.
const L = 100,
  B = 10,
  D = 8,
  T = 4;

test('a box barge in still water: V(x) and M(x) match the closed form of the weight curve against buoyancy', () => {
  const hull = box([-L / 2, -T, -B / 2], [L / 2, D - T, B / 2], 40),
    edges = stationEdges(-L / 2 - 0.5, L / 2 + 0.5, 170),
    loads = new StationLoads(edges),
    frame = { gravity: bodyGravity(identity) },
    displacement = RHO * L * B * T,
    hullMass = displacement / 2,
    cargo = displacement / 2;
  addSea(
    loads,
    hullStrips(hull, edges),
    { position: [0, 0, 0], rotation: identity },
    { elevation: () => 0, density: RHO },
    0,
  );
  addWeight(
    loads,
    [
      { mass: hullMass, from: -L / 2, to: L / 2, y: -1 },
      { mass: cargo, from: -L / 4, to: L / 4, y: -2 },
    ],
    frame,
  );
  const section = sectionLoads(loads),
    g = GRAVITY,
    clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
    // The ends' pressure: rho g B T^2 / 2 along x at 2T/3 under the waterline, an axial force and its moment about y = 0.
    endForce = (RHO * g * B * T * T) / 2,
    endMoment = (RHO * g * B * T ** 3) / 3,
    expectV = [],
    expectM = [],
    expectN = [];
  for (const x of edges) {
    const l = clamp(x + L / 2, 0, L),
      lc = clamp(x + L / 4, 0, L / 2),
      inside = x > -L / 2 && x < L / 2 ? 1 : 0;
    expectV.push(RHO * g * B * T * l - (g * hullMass * l) / L - (g * cargo * lc) / (L / 2));
    // dM/dx = -V (the moment about the cut of the loads forward of it): hogging positive.
    expectM.push(
      -(
        (RHO * g * B * T * l * l) / 2 -
        (g * hullMass * l * l) / (2 * L) -
        g * cargo * ((lc * lc) / L + Math.max(0, Math.min(x, L / 2) - L / 4))
      ) +
        inside * endMoment,
    );
    expectN.push(inside * endForce);
  }
  const scaleM = maxAbs(expectM),
    scaleV = maxAbs(expectV);
  assert.ok(scaleM > 1e7, `the cargo amidships sags the barge: ${scaleM}`);
  // The barge sags (its cargo amidships): M at the middle is negative, its largest.
  assert.ok(
    word(section, 85, 5) < -0.9 * scaleM,
    `M amidships ${word(section, 85, 5)} of ${scaleM}, closed form ${expectM[85]}`,
  );
  edges.forEach((x, k) => {
    assert.ok(
      Math.abs(word(section, k, 1) - expectV[k]) <= 1e-9 * scaleV,
      `V at ${x}: ${word(section, k, 1)} vs ${expectV[k]}`,
    );
    assert.ok(
      Math.abs(word(section, k, 5) - expectM[k]) <= 1e-9 * scaleM,
      `M at ${x}: ${word(section, k, 5)} vs ${expectM[k]}`,
    );
    assert.ok(Math.abs(word(section, k, 0) - expectN[k]) <= 1e-9 * endForce, `N at ${x}`);
    // Symmetric across: no side shear, torsion or horizontal bending.
    for (const w of [2, 3, 4]) assert.ok(Math.abs(word(section, k, w)) <= 1e-9 * scaleM, `word ${w} at ${x}`);
  });
});

test('a box on a sine wave in static balance: the hogging moment rho g B a (L / 2 pi)^2 (1 + cos 2 pi x / L)', () => {
  const a = 1,
    k = (2 * Math.PI) / L,
    hull = box([-L / 2, -T, -B / 2], [L / 2, D - T, B / 2], 50),
    edges = stationEdges(-L / 2, L / 2, 170),
    loads = new StationLoads(edges),
    // Crest amidships, troughs at the ends; still to its local surface (the static wave of a longitudinal strength check).
    sea = { elevation: (x) => a * Math.cos(k * x), density: RHO };
  addSea(loads, hullStrips(hull, edges), { position: [0, 0, 0], rotation: identity }, sea, 0);
  // Its own weight even over its length: the wave's crest and troughs net to the still-water displacement.
  addWeight(loads, [{ mass: RHO * L * B * T, from: -L / 2, to: L / 2 }], { gravity: bodyGravity(identity) });
  const section = sectionLoads(loads),
    g = GRAVITY,
    total = totalLoad(loads),
    // The ends stand in the troughs at T - a: each takes rho g B (T - a)^2 / 2 at (T - a) / 3 above the bottom.
    endForce = (RHO * g * B * (T - a) ** 2) / 2,
    endHeight = -T + (T - a) / 3,
    peak = 2 * RHO * g * B * a * (1 / k) ** 2;
  // Static balance: no net force or pitching moment on the box.
  assert.ok(Math.abs(total.force[1]) <= 1e-9 * RHO * g * L * B * T, `heave ${total.force[1]}`);
  assert.ok(Math.abs(total.torque[2]) <= 1e-9 * peak, `pitch ${total.torque[2]}`);
  let worst = 0;
  edges.forEach((x, j) => {
    const inside = j > 0 ? 1 : 0,
      V = RHO * g * B * a * (1 / k) * Math.sin(k * x),
      M = RHO * g * B * a * (1 / k) ** 2 * (1 + Math.cos(k * x)) - inside * endHeight * endForce;
    worst = Math.max(worst, Math.abs(word(section, j, 5) - M) / peak, Math.abs(word(section, j, 1) - V) / (peak * k));
  });
  // The pressure on each station's bottom is integrated by Dunavant's degree-four rule over pieces 0.59 m long on a
  // 100 m wave: the moment is the closed form to 1e-9 of its peak.
  assert.ok(worst <= 1e-9, `largest miss ${worst} of the peak`);
  assert.ok(word(section, 85, 5) > 0.99 * peak, 'a crest amidships hogs the box');
});

/** Every load on one heeled, trimmed, curved hull in waves; `motion` adds the hull's inertia. */
function shipLoads(motion) {
  const hull = ellipsoid([40, 5, 6], [0, -1, 0]),
    edges = stationEdges(-41, 41, 164),
    loads = new StationLoads(edges),
    rotation = [Math.sin(0.06), 0, Math.sin(0.02), 1],
    norm = Math.hypot(...rotation),
    pose = { position: [3, 4.5, -2], rotation: rotation.map((q) => q / norm) },
    sea = {
      elevation: (x, z, t) => 0.8 * Math.cos(0.09 * x + 0.03 * z - 0.7 * t),
      pressure: (x, y, z, t) => {
        const eta = 0.8 * Math.cos(0.09 * x + 0.03 * z - 0.7 * t),
          depth = eta - y;
        return depth > 0 ? RHO * GRAVITY * depth : 0;
      },
      density: RHO,
    },
    frame = { gravity: bodyGravity(pose.rotation), motion },
    hold = { mesh: box([-20, -4, -3], [15, 1, 3], 7), permeability: 0.7 },
    deck = {
      nx: 8,
      nz: 3,
      x0: -30,
      z0: -3,
      dx: 7.5,
      dz: 2,
      height: new Float64Array(24).fill(3.5),
      depth: Float64Array.from({ length: 24 }, (_, i) => 0.05 + 0.01 * (i % 5)),
    },
    slams = slamStations(hull, RHO, 24),
    previous = new Float64Array(slams.length + 1);
  // A step before, the keels a little higher: the bow comes down into the water.
  addSlamming(new StationLoads(edges), slams, { ...pose, position: [3, 4.8, -2] }, sea, 1.95, 0.05, previous);
  addSea(loads, hullStrips(hull, edges), pose, sea, 2);
  addWeight(
    loads,
    [
      { mass: 2.4e5, from: -38, to: 38, y: -0.5 },
      { mass: 1.6e5, from: -20, to: 15, y: -2.5, z: 0.3 },
      { mass: 6e4, from: 25, to: 25, y: -1 },
    ],
    frame,
  );
  addFloodWater(loads, [hold], [180], RHO, frame);
  addDeckWater(loads, deck, RHO, frame);
  addSlamming(loads, slams, pose, sea, 2, 0.05, previous);
  addPointLoad(loads, [-36, -5.5, 0.5], [2e5, 1.5e6, -1e5]);
  return { loads, edges, hull, pose, sea, frame, hold, deck, slams };
}

test('the stations sum to the hull’s whole wrench, load by load', () => {
  // The sea: in still water the strips' loads add to wettedLoads over the whole hull, heeled and trimmed.
  const hull = ellipsoid([40, 5, 6], [0, -1, 0]),
    edges = stationEdges(-30, 33, 170),
    rotation = [0.05, 0.01, 0.03, 1],
    n = Math.hypot(...rotation),
    pose = { position: [2, 0.3, 1], rotation: rotation.map((q) => q / n) },
    still = { elevation: () => 0, density: RHO },
    loads = new StationLoads(edges);
  addSea(loads, hullStrips(hull, edges), pose, still, 0);
  const whole = wettedLoads(hull, pose, still, 0, pose.position),
    total = totalLoad(loads),
    force = toBody(pose.rotation, whole.force),
    torque = toBody(pose.rotation, whole.torque);
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(total.force[i] - force[i]) <= 1e-10 * Math.hypot(...force), `still force ${i}`);
    assert.ok(Math.abs(total.torque[i] - torque[i]) <= 1e-10 * Math.hypot(...torque), `still moment ${i}`);
  }

  // In waves, a box gridded on the station planes: the strips are the hull's own triangles, the sum its wrench.
  const barge = box([-L / 2, -T, -B / 2], [L / 2, D - T, B / 2], 100),
    on = stationEdges(-L / 2, L / 2, 100),
    wave = { elevation: (x, z) => 0.9 * Math.cos(0.11 * x + 0.05 * z), density: RHO },
    tilted = { position: [0, 0.2, 0], rotation: [0, 0, 0, 1] },
    waveLoads = new StationLoads(on);
  addSea(waveLoads, hullStrips(barge, on), tilted, wave, 0);
  const all = wettedLoads(barge, tilted, wave, 0, tilted.position),
    sum = totalLoad(waveLoads);
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(sum.force[i] - all.force[i]) <= 1e-11 * Math.hypot(...all.force), `wave force ${i}`);
    assert.ok(Math.abs(sum.torque[i] - all.torque[i]) <= 1e-11 * Math.hypot(...all.torque), `wave moment ${i}`);
  }

  // Flood water: the slabs add to the compartment's water at its level and its centroid, heeled.
  const { hold } = shipLoads(),
    frame = { gravity: bodyGravity(pose.rotation) },
    up = frame.gravity.map((g) => -g / GRAVITY),
    water = new StationLoads(edges);
  addFloodWater(water, [hold], [180], RHO, frame);
  const level = floodLevel(hold.mesh, up, 180, 0.7),
    first = [0, 0, 0],
    volume = volumeBelow(hold.mesh, up, level, first),
    flood = totalLoad(water);
  assert.ok(Math.abs(0.7 * volume - 180) <= 1e-9 * 180, `level holds the water: ${0.7 * volume}`);
  for (let i = 0; i < 3; i++) {
    const f = RHO * 0.7 * volume * frame.gravity[i];
    assert.ok(Math.abs(flood.force[i] - f) <= 1e-9 * RHO * GRAVITY * 180, `flood force ${i}`);
  }
  const r = first.map((m) => m / volume),
    weight = frame.gravity.map((g) => RHO * 180 * g),
    moment = [
      r[1] * weight[2] - r[2] * weight[1],
      r[2] * weight[0] - r[0] * weight[2],
      r[0] * weight[1] - r[1] * weight[0],
    ];
  for (let i = 0; i < 3; i++)
    assert.ok(Math.abs(flood.torque[i] - moment[i]) <= 1e-9 * RHO * GRAVITY * 180 * 20, `flood moment ${i}`);
  assert.ok(Math.abs(water.mass.reduce((s, m) => s + m, 0) - RHO * 180) <= 1e-9 * RHO * 180);

  // Deck water and slamming: their stations add to the whole deck's weight and the solver's slam force and pitch.
  const ship = shipLoads(),
    deckOnly = new StationLoads(ship.edges);
  addDeckWater(deckOnly, ship.deck, RHO, { gravity: [0, -GRAVITY, 0] });
  let deckMass = 0;
  for (let i = 0; i < 24; i++) deckMass += RHO * ship.deck.depth[i] * 15;
  assert.ok(Math.abs(totalLoad(deckOnly).force[1] + GRAVITY * deckMass) <= 1e-12 * GRAVITY * deckMass);
  const before = new Float64Array(ship.slams.length + 1),
    slam = new StationLoads(ship.edges),
    higher = { ...ship.pose, position: [3, 4.8, -2] };
  addSlamming(new StationLoads(ship.edges), ship.slams, higher, ship.sea, 1.95, 0.05, before);
  const heights = before.slice(1);
  addSlamming(slam, ship.slams, ship.pose, ship.sea, 2, 0.05, before);
  let fy = 0,
    mz = 0;
  ship.slams.forEach((station, s) => {
    const rate = (before[1 + s] - heights[s]) / 0.05;
    if (!(rate > 0)) return;
    const f = slamSlope(station, before[1 + s]) * rate * rate * station.width;
    fy += f;
    mz += station.x * f;
  });
  assert.ok(fy > 1e5, `the bow slams: ${fy} N`);
  const slamTotal = totalLoad(slam);
  assert.ok(Math.abs(slamTotal.force[1] - fy) <= 1e-12 * fy);
  assert.ok(Math.abs(slamTotal.torque[2] - mz) <= 1e-12 * Math.abs(fy * 40));
});

test('V and M close to zero at both ends of a hull in balance, still and moving', () => {
  // Still: weights scaled so the curved hull floats in balance in still water, then the section at the ends.
  const hull = ellipsoid([40, 5, 6], [0, -1, 0]),
    edges = stationEdges(-41, 41, 170),
    still = { elevation: () => 0, density: RHO },
    pose = { position: [0, 0, 0], rotation: identity },
    sea = new StationLoads(edges);
  addSea(sea, hullStrips(hull, edges), pose, still, 0);
  const lift = totalLoad(sea),
    // The hull's centre of buoyancy along x: the moment of its lift.
    xb = lift.torque[2] / lift.force[1],
    mass = lift.force[1] / GRAVITY,
    loads = new StationLoads(edges);
  addSea(loads, hullStrips(hull, edges), pose, still, 0);
  // Two even weights whose sum and centre match the buoyancy's: 60 percent over the whole length, 40 percent at xb.
  addWeight(
    loads,
    [
      { mass: 0.6 * mass, from: -38, to: 38, y: -1 },
      { mass: 0.4 * mass, from: xb - 10, to: xb + 10, y: -1 },
    ],
    { gravity: bodyGravity(identity) },
  );
  const section = sectionLoads(loads, -1),
    last = edges.length - 1,
    scaleM = maxAbs(Array.from({ length: edges.length }, (_, k) => word(section, k, 5))),
    scaleV = maxAbs(Array.from({ length: edges.length }, (_, k) => word(section, k, 1)));
  for (let w = 0; w < 6; w++) assert.equal(word(section, 0, w), 0, `nothing forward of the bow: word ${w}`);
  assert.ok(Math.abs(word(section, last, 1)) <= 1e-9 * scaleV, `V at the stern ${word(section, last, 1)}`);
  assert.ok(Math.abs(word(section, last, 5)) <= 1e-9 * scaleM, `M at the stern ${word(section, last, 5)}`);

  // Moving: every load on a heeled hull in waves, and its rigid acceleration solved from them; with the inertia added the
  // section at the far end is zero in all six words.
  const spin = [0.02, -0.05, 0.03],
    base = (acceleration, angularAcceleration) =>
      totalLoad(shipLoads({ acceleration, angularVelocity: spin, angularAcceleration }).loads),
    zero = base([0, 0, 0], [0, 0, 0]),
    columns = [];
  for (let c = 0; c < 6; c++) {
    const unit = [0, 0, 0, 0, 0, 0];
    unit[c] = 1;
    const t = base(unit.slice(0, 3), unit.slice(3));
    columns.push([...t.force, ...t.torque].map((v, i) => v - [...zero.force, ...zero.torque][i]));
  }
  // Solve columns x = -zero (6 by 6, Gauss with partial pivots).
  const A = Array.from({ length: 6 }, (_, i) => [...columns.map((col) => col[i]), -[...zero.force, ...zero.torque][i]]);
  for (let c = 0; c < 6; c++) {
    let p = c;
    for (let i = c + 1; i < 6; i++) if (Math.abs(A[i][c]) > Math.abs(A[p][c])) p = i;
    [A[c], A[p]] = [A[p], A[c]];
    for (let i = 0; i < 6; i++) {
      if (i === c) continue;
      const f = A[i][c] / A[c][c];
      for (let j = c; j <= 6; j++) A[i][j] -= f * A[c][j];
    }
  }
  const x = A.map((row, i) => row[6] / row[i]),
    moving = shipLoads({ acceleration: x.slice(0, 3), angularVelocity: spin, angularAcceleration: x.slice(3) }),
    ride = sectionLoads(moving.loads),
    end = moving.edges.length - 1,
    forceScale = maxAbs(Array.from({ length: end + 1 }, (_, k) => word(ride, k, 1))),
    momentScale = maxAbs(Array.from({ length: end + 1 }, (_, k) => word(ride, k, 5)));
  assert.ok(Math.hypot(...x.slice(0, 3)) > 0.1, 'the hull is accelerating');
  for (let w = 0; w < 6; w++) {
    assert.equal(word(ride, 0, w), 0);
    const scale = w < 3 ? forceScale : momentScale;
    assert.ok(
      Math.abs(word(ride, end, w)) <= 1e-9 * scale,
      `word ${w} at the far end: ${word(ride, end, w)} of ${scale}`,
    );
  }
});

test('addSea asks the sea for each place’s height once and keeps the loads’ bits (KB-PHYS-ADDSEACOST1)', () => {
  // A curved hull heeled in a short-crested sea, cut finer than its triangles: every strip triangle carries its own
  // corners, the station planes' cut points belong to two strips, and the waterline edges are cut by two triangles each.
  const hull = ellipsoid([40, 5, 6], [0, -1, 0]),
    edges = stationEdges(-42, 42, 120),
    strips = hullStrips(hull, edges),
    rotation = [0.04, 0.02, 0.03, 1],
    n = Math.hypot(...rotation),
    pose = { position: [1.5, 0.4, -0.7], rotation: rotation.map((q) => q / n) },
    eta = (x, z, t) =>
      1.1 * Math.cos(0.09 * x + 0.04 * z - 0.8 * t) + 0.4 * Math.cos(0.05 * x - 0.13 * z - 0.6 * t + 1),
    asked = new Map(),
    sea = {
      elevation: (x, z, t) => {
        const key = `${x},${z}`;
        asked.set(key, (asked.get(key) ?? 0) + 1);
        return eta(x, z, t);
      },
      pressure: (x, y, z, t) => {
        const depth = eta(x, z, t) - y;
        return depth > 0 ? RHO * GRAVITY * depth * (1 + 0.01 * Math.sin(x)) : 0;
      },
      density: RHO,
    },
    t = 3.25;
  // The reference: wettedLoads on each strip in turn, every height asked of the sea (the cost before the fix).
  const reference = new StationLoads(edges),
    out = { force: [0, 0, 0], torque: [0, 0, 0], area: 0 };
  let direct = 0;
  const counted = { ...sea, elevation: (x, z, time) => (direct++, eta(x, z, time)) };
  strips.forEach((strip, b) => {
    if (strip.indices.length === 0) return;
    wettedLoads(strip, pose, counted, t, pose.position, out);
    const f = toBody(pose.rotation, out.force),
      m = toBody(pose.rotation, out.torque);
    for (let i = 0; i < 3; i++) {
      reference.force[3 * b + i] += f[i];
      reference.torque[3 * b + i] += m[i];
    }
  });
  const loads = new StationLoads(edges);
  for (const step of [0, 1]) {
    asked.clear();
    loads.clear();
    addSea(loads, strips, pose, sea, t);
    // The same bits as the strip-by-strip sum, on a fresh table and on the reused one.
    for (let i = 0; i < loads.force.length; i++) {
      assert.ok(Object.is(loads.force[i], reference.force[i]), `step ${step} force word ${i}`);
      assert.ok(Object.is(loads.torque[i], reference.torque[i]), `step ${step} moment word ${i}`);
    }
    // No place is asked twice.
    for (const [key, count] of asked) assert.equal(count, 1, `the height at ${key} was asked ${count} times`);
  }
  // The cost class: before the fix the strips asked about five times as many heights as there are places.
  assert.ok(direct > 4 * asked.size, `the reference asked ${direct} heights for ${asked.size} places`);
  assert.ok(asked.size < 0.25 * direct, `addSea asked ${asked.size} heights where the strips hold ${direct} queries`);

  // Places past the table's first room (each of 600 separate waterline triangles: 3 corners and 4 secant steps), so the
  // table grows mid-call and keeps every height it held.
  const vertices = [],
    indices = [];
  for (let i = 0; i < 600; i++) {
    const x = -30 + 0.1 * i,
      z = 0.37 * (i % 11);
    vertices.push(x, -3, z, x + 0.05, 3, z, x + 0.02, 3.1, z + 0.2);
    indices.push(3 * i, 3 * i + 1, 3 * i + 2);
  }
  const soup = { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) },
    one = [-40, 40],
    level = { position: [0, 0, 0], rotation: identity },
    grown = new StationLoads(one),
    empty = { vertices: new Float64Array(0), indices: new Uint32Array(0) };
  asked.clear();
  addSea(grown, [empty, soup, empty], level, sea, t);
  const alone = wettedLoads(soup, level, { ...sea, elevation: eta }, t, level.position);
  for (let i = 0; i < 3; i++) {
    assert.ok(Object.is(grown.force[3 + i], alone.force[i]), `grown table force ${i}`);
    assert.ok(Object.is(grown.torque[3 + i], alone.torque[i]), `grown table moment ${i}`);
  }
  assert.ok(asked.size > 3072, `${asked.size} places, past the first table's 3,072`);
  for (const [key, count] of asked) assert.equal(count, 1, `the height at ${key} was asked ${count} times`);
});

test('bad stations and buffers are refused', () => {
  assert.throws(() => new StationLoads([0]), RangeError);
  assert.throws(() => new StationLoads([0, 1, 1]), RangeError);
  assert.throws(() => stationEdges(1, 0, 4), RangeError);
  const loads = new StationLoads([0, 1, 2]);
  assert.throws(() => sectionLoads(loads, 0, 0, new Float64Array(5)), RangeError);
  assert.throws(() => addWeight(loads, [{ mass: 1, from: 2, to: 1 }], { gravity: [0, -1, 0] }), RangeError);
  assert.throws(
    () => addSea(loads, [], { position: [0, 0, 0], rotation: identity }, { elevation: () => 0 }, 0),
    RangeError,
  );
});
