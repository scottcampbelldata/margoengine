// A hull on the sea (SEA-08): the water's pressure integrated over the wetted part of a hull mesh. A box floats at its
// draft (Archimedes, to f64 rounding), heeled it rights itself by the wall-sided righting arm, and in a small regular wave the
// load is the linear Froude-Krylov force of a box, all against closed forms.
import assert from 'node:assert/strict';
import { freeSection, vHull } from './coupling/sections.js';
import test from 'node:test';
import {
  addedMassInfinite,
  deckOf,
  slamSlope,
  slamStations,
  stepDeck,
  eddyRollCoefficient,
  FRICTION,
  frictionGirth,
  GRAVITY,
  heaveAddedMassInfinite,
  heaveSection,
  lateralSection,
  hullSections,
  hullMemory,
  lewisForm,
  scatterSection,
  SEA_WATER,
  swayAddedMassRigidLid,
  wettedLoads,
} from '../dist/seakeeping.js';

/**
 * A box of `size` (x, y, z) about its centre, each face a grid of `n` by `n` squares in two triangles, wound outward.
 */
function box(size, n = 1) {
  const [hx, hy, hz] = size.map((s) => s / 2),
    vertices = [],
    indices = [];
  // Each face: its normal axis, the sign, and the two axes it spans.
  for (const [axis, sign] of [
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [2, 1],
    [2, -1],
  ]) {
    const [u, v] = [0, 1, 2].filter((a) => a !== axis),
      h = [hx, hy, hz],
      first = vertices.length / 3;
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= n; j++) {
        const p = [0, 0, 0];
        p[axis] = sign * h[axis];
        p[u] = -h[u] + (2 * h[u] * i) / n;
        p[v] = -h[v] + (2 * h[v] * j) / n;
        vertices.push(...p);
      }
    const at = (i, j) => first + i * (n + 1) + j;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++)
        for (const t of [
          [at(i, j), at(i + 1, j), at(i + 1, j + 1)],
          [at(i, j), at(i + 1, j + 1), at(i, j + 1)],
        ]) {
          // Outward: the normal points away from the centre.
          const p = t.map((k) => vertices.slice(3 * k, 3 * k + 3)),
            e1 = [0, 1, 2].map((c) => p[1][c] - p[0][c]),
            e2 = [0, 1, 2].map((c) => p[2][c] - p[0][c]),
            nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          indices.push(...(nrm[axis] * sign > 0 ? t : [t[0], t[2], t[1]]));
        }
  }
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

const still = { elevation: () => 0 };
const identity = [0, 0, 0, 1];

test('roll skin friction integrates the wet mesh about the actual longitudinal axis', () => {
  const length = 4;
  const wetDepth = 0.25;
  const halfBeam = 0.35;
  const mass = SEA_WATER * length * 2 * halfBeam * wetDepth;
  // The section is a rectangle. Integrate sqrt(s^2 + h^2) along both sides and the bottom.
  const primitive = (s, h) =>
    h === 0 ? (s * Math.abs(s)) / 2 : (s * Math.hypot(s, h) + h * h * Math.asinh(s / h)) / 2;
  for (const [y, z, divisions] of [
    [-0.4, 0.125, 1],
    [-0.4, 0.125, 4],
    [-0.2, halfBeam, 1],
  ]) {
    const radiusMoment = [-halfBeam, halfBeam].reduce(
      (moment, side) => {
        const h = Math.abs(side - z);
        return moment + primitive(-y, h) - primitive(-wetDepth - y, h);
      },
      primitive(halfBeam - z, Math.abs(-wetDepth - y)) - primitive(-halfBeam - z, Math.abs(-wetDepth - y)),
    );
    const girth = 2 * (wetDepth + halfBeam);
    const expected = (FRICTION * SEA_WATER * length * radiusMoment ** 2) / girth;
    const mesh = box([length, 2 * wetDepth, 2 * halfBeam], divisions);
    const actual = hullMemory(mesh, mass, [0, y, z], SEA_WATER, 1 / 60, { stations: 2, count: 8 }).rollFriction;
    assert.ok(Math.abs(actual / expected - 1) < 3e-6, JSON.stringify({ y, z, divisions, actual, expected }));
  }
});

test('pressure-free sway and roll inertia stay continuous across a rigid-row mass roundoff', () => {
  const length = 4;
  const depth = 0.5;
  const beam = 0.7;
  const mass = (SEA_WATER * length * beam * depth) / 2;
  const roundedMass = 1 / Math.fround(1 / mass);
  const measure = (subdivisions, m) =>
    hullMemory(box([length, depth, beam], subdivisions), m, [0, 0, 0], SEA_WATER, 1 / 60).lateralInfinite;
  const reference = measure(1, mass);
  for (const [n, m] of [
    [1, roundedMass],
    [4, mass],
    [4, roundedMass],
  ]) {
    const candidate = measure(n, m);
    for (const index of [14, 15, 20, 21, 28]) {
      assert.ok(
        Math.abs(candidate[index] - reference[index]) < 2e-6 * Math.abs(reference[index]),
        JSON.stringify({ n, m, index, actual: candidate[index], expected: reference[index] }),
      );
    }
  }
  assert.ok(reference[14] * reference[21] > reference[15] ** 2);
});

test('an air cavity clips the exact hydrostatic load and moment across hull triangles', () => {
  const centre = [0, -1, 0],
    pose = { position: centre, rotation: identity },
    scale = SEA_WATER * GRAVITY;
  for (const n of [1, 3]) {
    const hull = box([1, 1, 1], n);
    const { force, torque, area } = wettedLoads(hull, pose, still, 0, centre, undefined, undefined, [1, 0, 0]);
    // The exposed vertical face has pressure rho*g*(1-y). Each horizontal face has half its full area.
    assert.ok(Math.abs(force[0] / scale + 1) < 1e-12);
    assert.ok(Math.abs(force[1] / scale - 1 / 2) < 1e-12);
    assert.ok(Math.abs(force[2] / scale) < 1e-12);
    assert.ok(Math.abs(torque[0] / scale) < 1e-12);
    assert.ok(Math.abs(torque[1] / scale) < 1e-12);
    assert.ok(Math.abs(torque[2] / scale - (1 / 8 - 1 / 12)) < 1e-12);
    assert.ok(Math.abs(area - 3) < 1e-12);
  }
});

test('a box at its draft in still water is held up by the weight of the water it displaces, through its centre of buoyancy', () => {
  const [L, D, B, T] = [10, 3, 4, 1.2],
    hull = box([L, D, B], 4),
    // The keel at y = -T: the box's centre D / 2 above it.
    pose = { position: [0, D / 2 - T, 0], rotation: identity },
    loads = wettedLoads(hull, pose, still, 0, [0, -T / 2, 0]),
    weight = SEA_WATER * GRAVITY * L * B * T;
  assert.ok(Math.abs(loads.force[1] - weight) <= 1e-12 * weight, `buoyancy ${loads.force[1]} against ${weight}`);
  for (const k of [0, 2]) assert.ok(Math.abs(loads.force[k]) <= 1e-9 * weight, `no sideways force: ${loads.force}`);
  for (const k of [0, 1, 2])
    assert.ok(Math.abs(loads.torque[k]) <= 1e-9 * weight, `no moment about the centre of buoyancy: ${loads.torque}`);
  assert.ok(Math.abs(loads.area - (L * B + 2 * (L + B) * T)) < 1e-9, `the wetted area: ${loads.area}`);
});

test('heeled, a wall-sided box rights itself by GZ = sin(phi) (GM + BM tan^2(phi) / 2)', () => {
  // Beam 4, depth 3, draft 1.2, centre of gravity 1.5 above the keel; heeled about its waterplane's middle, its displaced
  // volume stays the same while the deck edge stays dry and the bilge wet (tan(phi) < 0.6 here), and the righting arm is the
  // wall-sided formula (exact for a box).
  const [L, D, B, T, KG] = [10, 3, 4, 1.2, 1.5],
    hull = box([L, D, B], 2),
    BM = (B * B) / (12 * T),
    GM = T / 2 + BM - KG,
    volume = L * B * T;
  for (const phi of [0.1, 0.25, 0.45]) {
    const rotation = [Math.sin(phi / 2), 0, 0, Math.cos(phi / 2)],
      // The waterplane's middle, (0, T - D / 2, 0) in the box, stays at the origin.
      offset = [0, T - D / 2, 0],
      turned = [0, offset[1] * Math.cos(phi), offset[1] * Math.sin(phi)],
      position = [0, -turned[1], -turned[2]],
      // G, KG over the keel, in the world.
      gLocal = KG - D / 2,
      G = [0, position[1] + gLocal * Math.cos(phi), position[2] + gLocal * Math.sin(phi)],
      loads = wettedLoads(hull, { position, rotation }, still, 0, G),
      weight = SEA_WATER * GRAVITY * volume,
      expected = Math.sin(phi) * (GM + (BM * Math.tan(phi) ** 2) / 2);
    assert.ok(
      Math.abs(loads.force[1] - weight) <= 1e-9 * weight,
      `heeled ${phi}: the same displacement, ${loads.force[1]}`,
    );
    // Heeled about +x, the buoyancy's moment about G turns it back, about -x.
    const gz = -loads.torque[0] / weight;
    assert.ok(Math.abs(gz - expected) <= 1e-9 * Math.abs(expected), `heeled ${phi}: GZ ${gz} against ${expected}`);
  }
});

test('in a small regular wave a box takes the Froude-Krylov load of linear theory', () => {
  // Deep water, a 40 m wave of amplitude 1 mm along x: eta = a cos(k x - w t), the pressure Wheeler-stretched to 0 at the
  // surface. Under the box's flat bottom (the only face that takes a vertical load) the dynamic pressure is
  // rho g a cos(k x) e^(-k T), so the heave load past the box's weight in still water is rho g a B e^(-k T) (2 / k) sin(k L / 2),
  // to first order in a (here a k is 1.6e-4).
  const [L, D, B, T] = [10, 3, 4, 1.2],
    a = 1e-3,
    k = (2 * Math.PI) / 40,
    rho = SEA_WATER,
    sea = {
      density: rho,
      elevation: (x) => a * Math.cos(k * x),
      pressure: (x, y) => {
        const eta = a * Math.cos(k * x);
        return -rho * GRAVITY * y + rho * GRAVITY * a * Math.cos(k * x) * Math.exp(k * (y - eta));
      },
    },
    hull = box([L, D, B], 16),
    loads = wettedLoads(hull, { position: [0, D / 2 - T, 0], rotation: identity }, sea, 0, [0, 0, 0]),
    extra = loads.force[1] - rho * GRAVITY * L * B * T,
    expected = ((rho * GRAVITY * a * B * Math.exp(-k * T) * 2) / k) * Math.sin((k * L) / 2);
  assert.ok(Math.abs(extra - expected) <= 2e-3 * Math.abs(expected), `heave load ${extra} against ${expected}`);
});

test("a section's Lewis form: the book's container section, and a half circle, which maps to itself", () => {
  // Journee and Massie (Offshore Hydromechanics, 2001, the table after eq. 7.102): a container ship's midsection of breadth
  // 25.40 m and draft 9.00 m has the Lewis form M = 12.2400, a1 = 0.1511, a3 = -0.1136. Its area coefficient is the one
  // those coefficients give (eq. 7.91), so the map must return them.
  const [a1, a3] = [0.1511, -0.1136],
    sigma = ((Math.PI / 4) * (1 - a1 * a1 - 3 * a3 * a3)) / ((1 + a3) ** 2 - a1 * a1),
    form = lewisForm(25.4, 9, sigma * 25.4 * 9);
  assert.ok(Math.abs(form.a1 - a1) < 1e-4 && Math.abs(form.a3 - a3) < 1e-4, `a1 ${form.a1}, a3 ${form.a3}`);
  assert.ok(Math.abs(form.scale - 12.24) < 2e-3, `M ${form.scale}`);
  const circle = lewisForm(2, 1, Math.PI / 2);
  assert.ok(
    Math.abs(circle.a1) < 1e-12 && Math.abs(circle.a3) < 1e-12,
    `a half circle: a1 ${circle.a1}, a3 ${circle.a3}`,
  );
});

test("a section held to the top of Lewis's range has a finite form, the double root of eq. 7.95 (KB-SEA-HULLFORCE1)", () => {
  // A section fuller than its waterline breadth and draft allow (a bulb, a forefoot, a heeled hull cut at its deck) is held
  // to the range's upper end sigma = pi (10 + h0 + 1 / h0) / 32, where 9 - 2 c1 is 0 and a3 = (3 - c1) / c1. Written as
  // 9 - 2 c1 the root rounded below 0 for about one section in fifteen and the form was NaN, so the hull's added mass was
  // NaN and the hull solver stopped with "A hull force exceeds the rigid columns" (the Fitzgerald runs).
  let checked = 0;
  for (let i = 1; i < 20000; i++) {
    const breadth = 0.5 + i * 0.0013,
      draft = 0.2 + (i % 97) * 0.11,
      form = lewisForm(breadth, draft, 20 * breadth * draft),
      h0 = Math.min(100, Math.max(0.01, breadth / (2 * draft))),
      r = (h0 - 1) / (h0 + 1),
      s = (h0 + 10 + 1 / h0) / 8,
      c1 = 3 + s + (1 - s) * r * r,
      a3 = (3 - c1) / c1;
    assert.ok(
      Number.isFinite(form.a1) && Number.isFinite(form.a3) && Number.isFinite(form.scale),
      `B ${breadth}, T ${draft}`,
    );
    assert.ok(Math.abs(form.a3 - a3) <= 1e-6, `B ${breadth}, T ${draft}: a3 ${form.a3} against ${a3}`);
    assert.ok(Math.abs(form.a1 - r * (a3 + 1)) <= 1e-6, `B ${breadth}, T ${draft}: a1 ${form.a1}`);
    checked++;
  }
  assert.equal(checked, 19999);
  // A bulbous section from a mesh: 0.7 m wide at the waterline, 3 m at its widest, 2 m deep (sigma 3.1, held to 1.40),
  // a breadth and draft whose root rounded to -1.8e-15. Its heave added mass is finite and positive.
  const outline = [
      [-2, -1],
      [-1, -1.5],
      [0, -0.35],
      [1, -0.35],
      [1, 0.35],
      [0, 0.35],
      [-1, 1.5],
      [-2, 1],
    ],
    vertices = [],
    indices = [];
  for (const x of [-5, 5]) for (const [y, z] of outline) vertices.push(x, y, z);
  const n = outline.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, n + j, n + i, i, j, n + j);
  }
  const sections = hullSections({ vertices, indices }, 0, 4);
  for (const s of sections)
    assert.ok(
      Math.abs(s.breadth - 0.7) < 1e-12 && Math.abs(s.draft - 2) < 1e-12 && Math.abs(s.area - 4.35) < 1e-9,
      `section ${s.x}: ${s.breadth} by ${s.draft}, area ${s.area}`,
    );
  const a = addedMassInfinite(sections, [0, -1, 0], 1000);
  assert.ok(a.every(Number.isFinite), `added mass ${[...a]}`);
  assert.ok(a[1 * 6 + 1] > 0, `heave added mass ${a[7]}`);
});

test('a section moves the water of half its mirrored double body: in heave at high frequency, in sway under a rigid lid', () => {
  // With the potential 0 on the free surface (high frequency) a heaving section's image moves with it: a half circle of
  // radius R heaves rho pi R^2 / 2 (half the unbounded circle's rho pi R^2) and a flat plate of breadth B on the surface
  // rho pi B^2 / 8 (half the unbounded plate's rho pi (B/2)^2). In sway the same holds with the surface a rigid lid (zero
  // frequency), where the image sways with it: rho pi R^2 / 2 for the half circle, rho pi T^2 / 2 for a vertical plate of draft
  // T. (At high frequency a swaying section's image moves the other way, so its sway limit is smaller: radiation.ts.)
  const rho = 1025,
    R = 1.5,
    circle = lewisForm(2 * R, R, (Math.PI * R * R) / 2);
  const close = (got, want, tol, what) =>
    assert.ok(Math.abs(got - want) <= tol * want, `${what}: ${got} against ${want}`);
  close(heaveAddedMassInfinite(2 * R, circle, rho), (rho * Math.PI * R * R) / 2, 1e-12, 'half circle in heave');
  close(swayAddedMassRigidLid(R, circle, rho), (rho * Math.PI * R * R) / 2, 1e-12, 'half circle in sway, rigid lid');
  // A plate is a section of breadth to draft 100 (or 1/100), the end of Lewis's range, of area coefficient pi/4: its
  // coefficient is within a few parts in a hundred of the plate's.
  const flat = lewisForm(200, 1, (Math.PI / 4) * 200);
  close(heaveAddedMassInfinite(200, flat, rho), (rho * Math.PI * 200 * 200) / 8, 0.03, 'flat plate in heave');
  const upright = lewisForm(1, 50, (Math.PI / 4) * 50);
  close(
    swayAddedMassRigidLid(50, upright, rho),
    (rho * Math.PI * 50 * 50) / 2,
    0.03,
    'vertical plate in sway, rigid lid',
  );
});

test("a hull's sections are its cuts under the waterline, and a half cylinder carries rho pi R^2 L / 2 in heave", () => {
  // A box 10 by 3 by 4 floating 1.2 deep: every station is a rectangle 4 wide and 1.2 deep.
  const sections = hullSections(box([10, 3, 4], 4), -1.5 + 1.2, 10);
  assert.equal(sections.length, 10);
  for (const s of sections) {
    assert.ok(
      Math.abs(s.breadth - 4) < 1e-9 && Math.abs(s.draft - 1.2) < 1e-9,
      `section ${s.x}: ${s.breadth} by ${s.draft}`,
    );
    assert.ok(Math.abs(s.area - 4 * 1.2) < 1e-9, `section ${s.x}: area ${s.area}`);
  }
  // A half cylinder of radius 1 and length 8, its flat deck at the waterline, sections of 64-sided half polygons: each a
  // Lewis half circle, so its heave added mass is rho pi R^2 L / 2 within the polygon's area defect (0.16 percent).
  const [R, L, n] = [1, 8, 64],
    vertices = [],
    indices = [];
  for (const x of [-L / 2, L / 2])
    for (let i = 0; i <= n; i++) {
      const a = (Math.PI * i) / n;
      vertices.push(x, -R * Math.sin(a), R * Math.cos(a));
    }
  const at = (end, i) => end * (n + 1) + i;
  for (let i = 0; i < n; i++) indices.push(at(0, i), at(1, i + 1), at(1, i), at(0, i), at(0, i + 1), at(1, i + 1));
  // The deck (y = 0) and the two ends, as fans.
  indices.push(at(0, 0), at(1, 0), at(1, n), at(0, 0), at(1, n), at(0, n));
  for (let i = 1; i < n - 1; i++) {
    indices.push(at(0, 0), at(0, i + 1), at(0, i));
    indices.push(at(1, 0), at(1, i), at(1, i + 1));
  }
  const strips = hullSections({ vertices, indices }, 0, 16),
    a = addedMassInfinite(strips, [0, 0, 0], 1025),
    expected = (1025 * Math.PI * R * R * L) / 2;
  assert.ok(Math.abs(a[1 * 6 + 1] - expected) <= 5e-3 * expected, `heave added mass ${a[7]} against ${expected}`);
  assert.ok(Math.abs(a[1 * 6 + 5]) <= 1e-9 * expected, 'no heave-pitch coupling for a hull symmetric fore and aft');
});

test('a heaving half circle: the pressure and the waves give the same damping, and the added mass and damping meet their limits', () => {
  // Ursell-Tasai (radiation.ts). The damping from the pressure on the hull must equal the energy the waves carry away,
  // rho g^2 Abar^2 / w^3 (two independent results of one solution; their gap is the least-squares fit's), at every frequency.
  // Coefficients a = A / (rho pi R^2 / 2) and b = B / ((rho pi R^2 / 2) w), xi = w^2 R / g: at high frequency a -> 1 (the
  // free surface holds the potential at 0) and b -> 0; at low frequency b -> 8 / pi (the waves' amplitude ratio tends to
  // k B: b = 2 Abar^2 / (pi xi^2) -> 8 / pi) and a grows without bound (a two-dimensional section's).
  const rho = 1025,
    g = 9.81,
    R = 1,
    circle = lewisForm(2 * R, R, (Math.PI * R * R) / 2),
    norm = (rho * Math.PI * R * R) / 2,
    at = (xi) => {
      const w = Math.sqrt((xi * g) / R),
        s = heaveSection(circle, w, rho, g);
      return {
        a: s.addedMass / norm,
        b: s.damping / (norm * w),
        waves: s.dampingFromWaves / (norm * w),
        ratio: s.waveRatio,
      };
    };
  for (const xi of [0.01, 0.2, 1, 2, 4]) {
    const c = at(xi);
    assert.ok(
      Math.abs(c.b - c.waves) <= 2e-3 * c.waves,
      `xi ${xi}: damping ${c.b} from the pressure, ${c.waves} from the waves`,
    );
    assert.ok(c.b > 0 && c.a > 0, `xi ${xi}: positive coefficients`);
  }
  // The gap is the fit's: it shrinks as the multipoles and the points grow (here at xi = 8, where the damping is small).
  const w8 = Math.sqrt((8 * g) / R),
    gap = (terms, points) => {
      const s = heaveSection(circle, w8, rho, g, terms, points);
      return Math.abs(s.damping - s.dampingFromWaves) / s.dampingFromWaves;
    };
  assert.ok(gap(24, 96) < gap(16, 64) && gap(16, 64) < gap(10, 40), 'the gap shrinks as the fit grows');
  assert.ok(gap(24, 96) < 3e-3, `at 24 terms: ${gap(24, 96)}`);
  const high = at(40);
  assert.ok(Math.abs(high.a - 1) < 0.02 && high.b < 1e-3, `at high frequency a ${high.a}, b ${high.b}`);
  const low = at(1e-4);
  assert.ok(Math.abs(low.b - 8 / Math.PI) < 0.01 * (8 / Math.PI), `at low frequency b ${low.b} against 8 / pi`);
  assert.ok(low.a > at(0.01).a && at(0.01).a > at(0.2).a, 'and a grows as the frequency falls');
});

test('section radiation stays finite at the short wavelengths of a mixed-width hull table', () => {
  const radius = 1;
  const density = SEA_WATER;
  const section = lewisForm(2 * radius, radius, (Math.PI * radius ** 2) / 2);
  // The common hull table is sized for its finest section. On a wider circular section the
  // same frequencies can put k * radius beyond the range of an unscaled exponential.
  const omega = Math.sqrt((1_000 * GRAVITY) / radius);
  const heave = heaveSection(section, omega, density, GRAVITY);
  const lateral = lateralSection(section, omega, density, 0, GRAVITY);
  const limit = (density * Math.PI * radius ** 2) / 2;
  // The Dirichlet limit is half the mass for the mirrored circular section. At kR = 1000
  // the first finite-frequency correction is of order 1 / (kR).
  assert.ok(Math.abs(heave.addedMass / limit - 1) < 0.001, `heave added mass ${heave.addedMass}`);
  assert.ok(heave.damping >= 0 && heave.damping / (limit * omega) < 0.001, `heave damping ${heave.damping}`);
  assert.ok(Number.isFinite(lateral.sway.addedMass) && lateral.sway.addedMass > 0, 'finite positive sway inertia');
  assert.ok(Number.isFinite(lateral.sway.damping) && lateral.sway.damping >= 0, 'finite nonnegative sway damping');
});

test('a swaying and rolling section: its waves give its damping again, its couplings are reciprocal, a half circle rolls freely', () => {
  // Journee and Massie eqs. 7.70-7.112, the antisymmetric problem (radiation.ts, lateralSection). For each motion the damping
  // from the pressure equals the energy its waves carry away, rho g^2 / (w^3 |motion / wave|^2); the roll moment of a sway
  // equals the sway force of a roll (Green's reciprocity: two independent solutions); a half circle rolling about its centre
  // moves no water normal to itself and makes no waves (section 7.6.2). A box section rolls about a point 0.2 m above its
  // waterline (its centre of gravity); the checks use 24 multipoles on 96 points.
  const rho = 1025,
    g = 9.81,
    box = lewisForm(2, 0.5, 1);
  for (const xi of [0.5, 1, 2]) {
    const w = Math.sqrt((xi * g) / box.scale),
      s = lateralSection(box, w, rho, -0.2, g, 24, 96);
    for (const [name, mode] of [
      ['sway', s.sway],
      ['roll', s.roll],
    ])
      assert.ok(
        Math.abs(mode.damping - mode.dampingFromWaves) <= 1e-2 * mode.dampingFromWaves,
        `xi ${xi}: ${name} damping ${mode.damping} from the pressure, ${mode.dampingFromWaves} from the waves`,
      );
    const scale = Math.abs(s.swayOfRoll.addedMass) + Math.abs(s.swayOfRoll.damping) / w;
    assert.ok(
      Math.abs(s.swayOfRoll.addedMass - s.rollOfSway.addedMass) <= 1e-2 * scale,
      `xi ${xi}: reciprocal added mass`,
    );
    assert.ok(
      Math.abs(s.swayOfRoll.damping - s.rollOfSway.damping) <= 1e-2 * scale * w,
      `xi ${xi}: reciprocal damping`,
    );
  }
  // The gap is the fit's: largest where a motion makes few waves (this roll, near a node at xi = 0.5), it shrinks as the fit
  // grows (1.1, 0.52 and 0.30 percent at 16, 24 and 32 terms).
  const w = Math.sqrt((0.5 * g) / box.scale),
    gap = (terms) => {
      const r = lateralSection(box, w, rho, -0.2, g, terms, 4 * terms).roll;
      return Math.abs(r.damping - r.dampingFromWaves) / r.dampingFromWaves;
    };
  assert.ok(gap(32) < gap(24) && gap(24) < gap(16), 'the roll gap shrinks as the fit grows');
  const circle = lateralSection(lewisForm(2, 1, Math.PI / 2), 3, rho, 0, g);
  assert.deepEqual(
    [circle.roll.addedMass, circle.roll.damping, circle.swayOfRoll.addedMass],
    [0, 0, 0],
    'a half circle rolls freely',
  );
  assert.ok(circle.sway.damping > 0 && circle.sway.addedMass > 0, 'and sways against the water');
});

test("a rolling section's viscous damping: a box sheds eddies at its corners, a half circle about its centre none", () => {
  // Ikeda's eddy coefficient (ITTC 7.5-02-07-04.5 eqs. 43-44) comes from the pressure of the flow separating where the hull
  // turns: a half circle rolling about its centre moves no water at all and separates nowhere, while a box's sharp corners
  // shed the most. Kato's skin friction takes the girth S and its mean distance r from the axis: a half circle of radius R
  // about its centre has S r^2 = pi R^3.
  const circle = lewisForm(2, 1, Math.PI / 2),
    box = lewisForm(0.3, 0.05, 0.015),
    shed = eddyRollCoefficient(box, 0.3, 0.05, -0.0125);
  assert.ok(shed > 50, `a box sheds: C_R ${shed}`);
  assert.ok(eddyRollCoefficient(circle, 2, 1, 0) < 1e-4 * shed, 'a half circle about its centre sheds none');
  // The deeper the roll axis, the more of the bilge moves across the flow.
  assert.ok(eddyRollCoefficient(box, 0.3, 0.05, 0.025) > eddyRollCoefficient(box, 0.3, 0.05, -0.0125));
  const girth = frictionGirth(circle, 0);
  assert.ok(Math.abs(girth - Math.PI) <= 2e-3 * Math.PI, `S r^2 ${girth} against pi`);
});

test('a section in a beam wave sends some back and lets the rest through, and a free one moved by it loses no energy', () => {
  // The scattering derived from the radiation solution (scatterSection): held still, a section loses no energy, so
  // |R|^2 + |T|^2 = 1; long waves pass (R -> 0) and short ones are sent back as from a wall (R -> 1). Free, moved by the
  // wave's load on it held still and its own radiation, it loses none either: that holds only with the loads' and the
  // motions' signs and phases all right (a heave or a quarter period turned round breaks it by up to a factor of 4).
  for (const [B, T, D] of [
    [2, 0.5, 1.5],
    [4, 2, 3],
  ]) {
    const form = lewisForm(B, T, B * T);
    for (const xi of [0.05, 0.3, 1, 2, 4]) {
      const w = Math.sqrt((xi * GRAVITY) / form.scale),
        held = scatterSection(form, w, T - D / 2),
        r = Math.hypot(...held.reflected),
        t = Math.hypot(...held.transmitted);
      assert.ok(Math.abs(r * r + t * t - 1) <= 1e-4, `held, xi ${xi}: |R|^2 + |T|^2 = ${r * r + t * t}`);
      if (xi === 0.05) assert.ok(r < 0.15, `a long wave passes: R ${r}`);
      if (xi === 4) assert.ok(r > 0.999, `a short wave comes back: R ${r}`);
    }
    for (const w of [0.5, 1.5, 2.5, 3.2, 4.5, 6]) {
      const { scattered } = freeSection([B, T, D], w),
        energy = Math.hypot(...scattered.reflected) ** 2 + Math.hypot(...scattered.transmitted) ** 2;
      assert.ok(Math.abs(energy - 1) <= 1e-3, `free, ${w} rad/s: |R|^2 + |T|^2 = ${energy}`);
    }
  }
});

test("the water on a deck: a dam breaks as Ritter's, a lake on a sloped deck stays still, the sea comes over a dry edge at Ritter's flux", () => {
  const g = 9.81;
  // Ritter's dam break on a dry bed (Stoker 1957): h = (2 c - x / t)^2 / (9 g) between -c t and 2 c t, c = sqrt(g h1). A
  // first-order scheme smears the front and the corner: 1.8, 1.1 and 0.7 percent of the moving water's size at 200, 400
  // and 800 cells; walls all round keep every drop.
  const h1 = 0.5,
    c = Math.sqrt(g * h1),
    nx = 400,
    dam = { nx, nz: 1, x0: -1, z0: -0.05, dx: 2 / nx, dz: 0.1, height: new Float64Array(nx) },
    w = new Float64Array(3 * nx);
  for (let i = 0; i < nx; i++) if (-1 + ((i + 0.5) * 2) / nx < 0) w[i] = h1;
  const before = w.slice(0, nx).reduce((a, b) => a + b, 0);
  for (let s = 0; s < 20; s++) stepDeck(dam, w, [0, -g, 0], () => [Number.NaN, 0, 0], 0.01);
  let error = 0,
    after = 0;
  for (let i = 0; i < nx; i++) {
    const x = -1 + ((i + 0.5) * 2) / nx,
      t = 0.2,
      exact = x < -c * t ? h1 : x > 2 * c * t ? 0 : (2 * c - x / t) ** 2 / (9 * g);
    error += (Math.abs(w[i] - exact) * 2) / nx;
    after += w[i];
  }
  assert.ok(error <= 0.02 * h1 * 3 * c * 0.2, `Ritter: ${error / (h1 * 3 * c * 0.2)} of the moving water`);
  assert.ok(Math.abs(after - before) <= 1e-8 * before, 'the walls keep every drop');
  // A lake at rest on a sloped deck, half of it dry, stays at rest (the hydrostatic reconstruction).
  const lx = 50,
    lake = {
      nx: lx,
      nz: 4,
      x0: 0,
      z0: 0,
      dx: 1 / lx,
      dz: 0.25,
      height: Float64Array.from(
        { length: lx * 4 },
        (_, k) => (0.1 * ((k % lx) + 0.5)) / lx + 0.02 * Math.floor(k / lx),
      ),
    },
    still = new Float64Array(3 * lx * 4);
  for (let k = 0; k < lx * 4; k++) still[k] = Math.max(0, 0.08 - lake.height[k]);
  const resting = still.slice(0, lx * 4);
  for (let s = 0; s < 60; s++) stepDeck(lake, still, [0, -g, 0], () => [Number.NaN, 0, 0], 1 / 60);
  for (let k = 0; k < lx * 4; k++) {
    assert.ok(Math.abs(still[k] - resting[k]) < 1e-12, 'the lake keeps its level');
    assert.ok(Math.abs(still[lx * 4 + k]) < 1e-12 && Math.abs(still[2 * lx * 4 + k]) < 1e-12, 'and does not move');
  }
  // The sea standing 0.1 m over a dry deck edge comes aboard as a dam breaks: Ritter's depth 4/9 h and speed 2/3 sqrt(g h) at
  // the dam, (8/27) sqrt(g) h^1.5 a metre of edge (the edge's critical flow).
  const edge = { nx: 1, nz: 80, x0: 0, z0: 0, dx: 1, dz: 1 / 80, height: new Float64Array(80) },
    flood = new Float64Array(3 * 80);
  let total = 0;
  for (let s = 0; s < 24; s++)
    total += stepDeck(edge, flood, [0, -g, 0], (_x, z) => (z < 1e-9 ? [0.1, 0, 0] : [Number.NaN, 0, 0]), 1 / 240);
  const ritter = (8 / 27) * Math.sqrt(g) * 0.1 ** 1.5;
  assert.ok(Math.abs(total / 0.1 - ritter) <= 1e-3 * ritter, `inflow ${total / 0.1} m^2/s against Ritter's ${ritter}`);
  // A box's deck is its top, over all its plan.
  const deck = deckOf(box([4, 1, 2], 4), -0.25, 8, 4);
  assert.ok(
    deck.height.every((y) => Math.abs(y - 0.5) < 1e-12),
    'the deck is the top',
  );
});

test("a section's slamming table: Wagner's wetted width, the added mass's slope, and none past the chine", () => {
  // Wagner (1932): a wedge of deadrise beta coming down h is wet to c = (pi / 2) h / tan(beta), and its added mass rho pi c^2
  // / 2 rises at rho pi (pi / 2)^2 h / tan(beta)^2 a metre of h. Past the chine (c the full half-breadth, at h = 2 b
  // tan(beta) / pi) the flow leaves the hull and the impact ends.
  const beta = Math.PI / 6,
    b = 1,
    rho = 1025,
    [station] = slamStations(vHull(beta, b, 4), rho, 8, 96).slice(3, 4);
  for (const k of [10, 30, 60]) {
    const h = station.heights[k],
      wagner = (Math.PI / 2) * (h / Math.tan(beta));
    assert.ok(
      Math.abs(station.wetted[k] - wagner) <= 1e-3 * wagner,
      `c ${station.wetted[k]} at ${h} m, Wagner ${wagner}`,
    );
    const slope = (rho * Math.PI * (Math.PI / 2) ** 2 * h) / Math.tan(beta) ** 2;
    assert.ok(
      Math.abs(slamSlope(station, h) - slope) <= 2e-3 * slope,
      `dm/dh ${slamSlope(station, h)} against ${slope}`,
    );
  }
  const chine = (2 * b * Math.tan(beta)) / Math.PI;
  assert.equal(slamSlope(station, chine + 0.02), 0, 'past the chine, no impact');
});
