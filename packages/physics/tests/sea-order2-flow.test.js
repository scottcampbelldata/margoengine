// The second-order sea's flow (SEA-02, P10 points 1 and 6): an `order: 2` sea's bound potential phi2 adds to the
// water's velocity, the surface velocity and the dynamic pressure (with Bernoulli's -rho |grad phi1|^2 / 2), so a hull's
// pressure integral carries the second-order loads and their mean (the drift force of Pinkster 1980, its incident-wave
// part), and `waveComponents` hands a renderer the strongest bound waves. Checked against closed forms:
// - one wave over a bottom: Stokes's second order (Dean and Dalrymple 1991, ch. 11), phi2 = (3/8) w a^2
//   cosh(2k(y+D)) / sinh^4(kD) sin 2 psi, and its pressure with the constant that keeps the mean level the still water's;
// - one deep wave: phi2 = 0 and the mean suction -rho w^2 a^2 e^(2ky) / 2;
// - two deep collinear waves: Longuet-Higgins and Stewart's (1960) -a1 a2 w1 e^((k1 - k2) y) sin(psi1 - psi2);
// - any directions and depth: the pressure at the second-order surface is 0 to second order, so its residual falls as
//   the cube of the amplitude (8 times per halving; a wrong pair potential leaves a square, 4 times);
// - the mean vertical load on a submerged box: the mean suction's difference between its top and bottom.
// The native sea gives every one of these the TypeScript bits.
import assert from "node:assert/strict";
import test from "node:test";
import { SpectralSea } from "../dist/sea.js";
import { wavenumber } from "../dist/waves.js";

const G = 9.81,
  RHO = 1025;

// A spectrum of single waves [frequency, direction, amplitude], each in its own frequency bin.
function spectrum(waves, depth, directions) {
  const fs = Float64Array.from(waves.map((w) => w[0])),
    ds = Float64Array.from(directions),
    nd = ds.length,
    energy = new Float64Array(fs.length * nd),
    df = (i) => {
      if (fs.length === 1) return fs[0];
      const n = fs.length,
        lo = i > 0 ? (fs[i] + fs[i - 1]) / 2 : fs[0] - (fs[1] - fs[0]) / 2,
        hi = i < n - 1 ? (fs[i] + fs[i + 1]) / 2 : fs[n - 1] + (fs[n - 1] - fs[n - 2]) / 2;
      return hi - lo;
    };
  waves.forEach(([, d, a], i) => {
    energy[i * nd + ds.indexOf(d)] = (a * a) / (2 * df(i) * ((2 * Math.PI) / nd));
  });
  return { frequencies: fs, directions: ds, energy, depth, density: RHO };
}
const optionsOf = (waves, depth, directions, order) => ({
  waves: spectrum(waves, depth, directions),
  gravity: G,
  order,
});
const seaOf = (...args) => new SpectralSea(optionsOf(...args));

// cos and sin of a lone wave's phase (direction 0) from the linear sea's height and slope.
function phase(sea, a, k, x, t) {
  const s = sea.sample(x, 0, t);
  return [s.height / a, s.normal[0] / s.normal[1] / (a * k)];
}

test("one wave over a bottom: the velocity, surface velocity and pressure are Stokes's second order", () => {
  const f = 0.15,
    a = 0.3,
    w = 2 * Math.PI * f;
  for (const D of [8, 20]) {
    const k = wavenumber(f, D, G),
      one = seaOf([[f, 0, a]], D, [0], 1),
      two = seaOf([[f, 0, a]], D, [0], 2),
      sh = Math.sinh(k * D),
      scale = a * a * w * k;
    for (let n = 0; n < 8; n++) {
      const x = 3.7 * n,
        t = 1.3 * n,
        y = -0.4 - (n * D) / 9,
        [c, s] = phase(one, a, k, x, t),
        c2 = c * c - s * s,
        s2 = 2 * s * c;
      // Water below: u2 = (3/4) w k a^2 cosh(2k(y+D)) / sinh^4 cos 2psi, w2 the same with sinh, sin 2psi.
      const v1 = one.water.sample(x, y, 0, t).velocity,
        v2 = two.water.sample(x, y, 0, t).velocity,
        u2 = (0.75 * scale * Math.cosh(2 * k * (y + D)) * c2) / sh ** 4,
        w2 = (0.75 * scale * Math.sinh(2 * k * (y + D)) * s2) / sh ** 4;
      assert.ok(Math.abs(v2[0] - v1[0] - u2) < 1e-12 * scale, `u2 at ${y} m over ${D} m`);
      assert.ok(Math.abs(v2[1] - v1[1] - w2) < 1e-12 * scale, `w2 at ${y} m over ${D} m`);
      // Pressure: rho (3/4) w^2 a^2 cosh(2k(y+D)) / sinh^4 cos 2psi - rho |grad phi1|^2 / 2 + rho w^2 a^2 / (4 sinh^2).
      const ch = Math.cosh(k * (y + D)) / sh,
        sy = Math.sinh(k * (y + D)) / sh,
        p2 =
          RHO *
          w *
          w *
          a *
          a *
          ((0.75 * Math.cosh(2 * k * (y + D)) * c2) / sh ** 4 -
            0.5 * (ch * ch * c * c + sy * sy * s * s) +
            1 / (4 * sh * sh));
      const dp = two.pressure(x, y, 0, t) - one.pressure(x, y, 0, t);
      assert.ok(Math.abs(dp - p2) < 1e-11 * RHO * w * w * a * a, `p2 at ${y} m over ${D} m`);
      // The surface velocity: u1(0) + eta1 du1/dy(0) + u2(0).
      const lin = one.sample(x, 0, t),
        sec = two.sample(x, 0, t),
        surface = lin.velocity[0] + a * c * (a * w * k * c) + (0.75 * scale * Math.cosh(2 * k * D) * c2) / sh ** 4;
      assert.ok(Math.abs(sec.velocity[0] - surface) < 1e-12 * scale, `surface u over ${D} m`);
    }
  }
});

test("one deep wave has no bound potential, and its pressure takes the mean suction -rho w^2 a^2 e^(2ky) / 2", () => {
  const f = 0.2,
    a = 0.4,
    w = 2 * Math.PI * f,
    k = wavenumber(f, Infinity, G),
    one = seaOf([[f, 0, a]], Infinity, [0], 1),
    two = seaOf([[f, 0, a]], Infinity, [0], 2);
  for (let n = 0; n < 8; n++) {
    const x = 2.9 * n,
      t = 0.7 * n,
      y = -0.6 - n,
      v1 = one.water.sample(x, y, 0, t).velocity,
      v2 = two.water.sample(x, y, 0, t).velocity;
    assert.deepEqual(v2, v1);
    const dp = two.pressure(x, y, 0, t) - one.pressure(x, y, 0, t),
      suction = -0.5 * RHO * w * w * a * a * Math.exp(2 * k * y);
    assert.ok(Math.abs(dp - suction) < 1e-12 * RHO * w * w * a * a, `suction at ${y} m`);
  }
});

test("two deep collinear waves: the difference potential is Longuet-Higgins and Stewart's", () => {
  const waves = [
      [0.15, 0, 0.4],
      [0.2, 0, 0.3],
    ],
    lone = (i) => seaOf(waves.map((v, j) => (j === i ? v : [v[0], v[1], 0])), Infinity, [0], 1),
    [low, high] = [lone(0), lone(1)],
    one = seaOf(waves, Infinity, [0], 1),
    two = seaOf(waves, Infinity, [0], 2),
    k1 = wavenumber(0.2, Infinity, G),
    k2 = wavenumber(0.15, Infinity, G),
    w1 = 2 * Math.PI * 0.2,
    scale = 0.3 * 0.4 * w1 * (k1 - k2);
  for (let n = 0; n < 8; n++) {
    const x = 5.3 * n,
      t = 0.9 * n,
      y = -0.5 - 1.5 * n,
      [c1, s1] = phase(high, 0.3, k1, x, t),
      [c2, s2] = phase(low, 0.4, k2, x, t),
      e = Math.exp((k1 - k2) * y),
      v1 = one.water.sample(x, y, 0, t).velocity,
      v2 = two.water.sample(x, y, 0, t).velocity;
    // grad of -a1 a2 w1 e^((k1-k2) y) sin(psi1 - psi2).
    assert.ok(Math.abs(v2[0] - v1[0] + scale * e * (c1 * c2 + s1 * s2)) < 1e-12 * scale);
    assert.ok(Math.abs(v2[1] - v1[1] + scale * e * (s1 * c2 - c1 * s2)) < 1e-12 * scale);
  }
});

test("any directions and depth: the pressure at the second-order surface is 0 to second order", () => {
  const directions = [0, 0.7, 2.2, 4];
  for (const D of [15, Infinity]) {
    const residual = [1, 0.5, 0.25].map((scale) => {
      const sea = seaOf(
        [
          [0.12, 0, 0.5 * scale],
          [0.16, 0.7, 0.35 * scale],
          [0.2, 2.2, 0.25 * scale],
          [0.25, 4, 0.15 * scale],
        ],
        D,
        directions,
        2,
      );
      let r = 0;
      for (let n = 0; n < 12; n++) {
        const x = 7.1 * n - 20,
          z = 3.3 * n,
          t = 1.7 * n,
          eta = sea.sample(x, z, t).height,
          d = 1e-6;
        r = Math.max(r, Math.abs(sea.pressure(x, eta - d, z, t) / (RHO * G) - d));
      }
      return r;
    });
    // Third order: 8 times smaller per halving (a second-order error would give 4).
    for (const i of [0, 1]) {
      const ratio = residual[i] / residual[i + 1];
      assert.ok(ratio > 7.8 && ratio < 8.2, `residual ratio ${ratio} over ${D} m`);
    }
  }
});

test("the drift force: a submerged box's mean vertical load is the mean suction across it", async () => {
  const { wettedLoads } = await import("../dist/seakeeping.js");
  const size = [4, 2, 3],
    vertices = [],
    indices = [];
  for (const [axis, sign] of [
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [2, 1],
    [2, -1],
  ]) {
    const [u, v] = [0, 1, 2].filter((c) => c !== axis),
      first = vertices.length / 3;
    for (let i = 0; i <= 4; i++)
      for (let j = 0; j <= 4; j++) {
        const q = [0, 0, 0];
        q[axis] = (sign * size[axis]) / 2;
        q[u] = -size[u] / 2 + (size[u] * i) / 4;
        q[v] = -size[v] / 2 + (size[v] * j) / 4;
        vertices.push(...q);
      }
    const at = (i, j) => first + i * 5 + j;
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++)
        for (const t of [
          [at(i, j), at(i + 1, j), at(i + 1, j + 1)],
          [at(i, j), at(i + 1, j + 1), at(i, j + 1)],
        ]) {
          const p = t.map((k) => vertices.slice(3 * k, 3 * k + 3)),
            e1 = [0, 1, 2].map((c) => p[1][c] - p[0][c]),
            e2 = [0, 1, 2].map((c) => p[2][c] - p[0][c]),
            normal = [
              e1[1] * e2[2] - e1[2] * e2[1],
              e1[2] * e2[0] - e1[0] * e2[2],
              e1[0] * e2[1] - e1[1] * e2[0],
            ];
          indices.push(...(normal[axis] * sign > 0 ? t : [t[0], t[2], t[1]]));
        }
  }
  const hull = { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) },
    f = 0.12,
    a = 0.5,
    w = 2 * Math.PI * f,
    k = wavenumber(f, Infinity, G),
    centre = -4,
    pose = { position: [0, centre, 0], rotation: [0, 0, 0, 1] },
    one = seaOf([[f, 0, a]], Infinity, [0], 1),
    two = seaOf([[f, 0, a]], Infinity, [0], 2),
    steps = 48,
    mean = (sea) => {
      let fy = 0;
      for (let i = 0; i < steps; i++) fy += wettedLoads(hull, pose, sea, (i / steps) / f, [0, 0, 0]).force[1];
      return fy / steps;
    },
    drift = mean(two) - mean(one),
    // The top's suction pulls up, the bottom's pushes down less: (rho w^2 a^2 / 2)(e^(2k y_top) - e^(2k y_bottom)) A.
    expected =
      0.5 * RHO * w * w * a * a * (Math.exp(2 * k * (centre + 1)) - Math.exp(2 * k * (centre - 1))) * size[0] * size[2];
  assert.ok(Math.abs(drift - expected) < 1e-9 * Math.abs(expected), `drift ${drift} N against ${expected} N`);
});

test("the native sea gives the second-order flow the TypeScript bits, and counts its pair terms", async () => {
  const directions = [0, 0.7, 2.2, 4],
    waves = [
      [0.12, 0, 0.5],
      [0.16, 0.7, 0.35],
      [0.2, 2.2, 0.25],
      [0.25, 4, 0.15],
      [0.3, 0, 0.1],
    ];
  for (const D of [15, Infinity]) {
    const options = optionsOf(waves, D, directions, 2),
      ts = new SpectralSea(options);
    using native = await SpectralSea.load(options);
    const pairs = (ts.boundCount * (ts.boundCount + 1)) / 2;
    for (let n = 0; n < 8; n++) {
      const x = 3 * n - 9,
        z = 2 * n,
        t = 1.1 * n,
        y = n % 2 ? -1.3 * n : 0.05;
      assert.deepEqual(native.sample(x, z, t), ts.sample(x, z, t));
      // The surface: the bound height's and its flow's pair sums.
      assert.equal(native.readNativeWork().pairs, 2 * pairs);
      assert.ok(Object.is(native.pressure(x, y, z, t), ts.pressure(x, y, z, t)), `pressure at ${y} m`);
      assert.deepEqual(native.water.sample(x, y, z, t), ts.water.sample(x, y, z, t));
      assert.equal(native.readNativeWork().pairs, pairs);
    }
  }
});

test("an order-2 sea draws its strongest bound waves into the room a renderer gives", () => {
  const directions = [0, 0.7, 2.2, 4],
    sea = seaOf(
      [
        [0.12, 0, 0.5],
        [0.16, 0.7, 0.35],
        [0.2, 2.2, 0.25],
        [0.25, 4, 0.15],
        [0.3, 0, 0.1],
      ],
      15,
      directions,
      2,
    ),
    n = sea.waveCount,
    all = new Float32Array(4 * 100),
    drawn = sea.waveComponents(12.5, all);
  // 5 waves, their 15 sum waves and 10 difference waves (a wave with itself has none).
  assert.equal(drawn, n + 25);
  for (let m = 0; m < 10; m++) {
    const x = 4 * m - 15,
      z = 3 * m;
    let h = 0;
    for (let i = 0; i < drawn; i++) h += all[4 * i + 2] * Math.cos(all[4 * i] * x + all[4 * i + 1] * z + all[4 * i + 3]);
    // f32 rounding of the numbers drawn.
    assert.ok(Math.abs(h - sea.elevation(x, z, 12.5)) < 2e-7, `drawn height at ${x}, ${z}`);
  }
  // Less room: the largest first, the same waves at every time.
  const some = new Float32Array(4 * (n + 6)),
    later = new Float32Array(4 * (n + 6));
  assert.equal(sea.waveComponents(12.5, some), n + 6);
  assert.equal(sea.waveComponents(40, later), n + 6);
  for (let i = n; i < n + 6; i++) {
    assert.equal(some[4 * i + 2], all[4 * i + 2]);
    assert.equal(later[4 * i], some[4 * i]);
    if (i > n) assert.ok(some[4 * i + 2] <= some[4 * i - 2]);
  }
  // Order 1 writes its waves alone, whatever the room.
  assert.equal(seaOf([[0.12, 0, 0.5]], 15, [0], 1).waveComponents(0, all), 1);
});
