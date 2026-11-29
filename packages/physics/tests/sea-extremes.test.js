// The sea's surface at the extremes of its range (SEA-02, P10 point 5; KB-SEA-EXTREMES1): far times and places, very
// shallow and very deep water, the highest and lowest seas, and the water below the bottom give finite answers within a
// derived precision bound; places, times and energies out of range are refused with a coded error naming the fix.
//
// The precision bound. A wave's phase theta = kx x + kz z - omega t + phi is summed in doubles: two products and three
// sums, each rounded within 2^-53 of its size, so theta is within 4 * 2^-53 S of the exact sum, S = |kx x| + |kz z| +
// |omega t| + |phi|. Bringing it into [0, 2 pi) costs one more product rounding (2^-53 |theta|) and the rounding of 2 pi
// itself (under 4e-17 of |theta|), so the phase the pinned cos reads is within 6 * 2^-53 S + 1e-14 rad of the exact one,
// and a wave of amplitude a within a (6 * 2^-53 S + 1e-14) m. The sum over the sea's waves adds at most count * 2^-53 of
// the sum of amplitudes. The reference below works the phase in double-double (Dekker's exact products), so its own error
// is about 1e-16 of these bounds.
import assert from "node:assert/strict";
import test from "node:test";
import { SpectralSea } from "../dist/sea.js";
import {
  bandWidth,
  groupVelocity,
  jonswap,
  wavenumber,
} from "../dist/waves.js";

const G = 9.81,
  U = 2 ** -53;
const coded = {
  name: "MargoError",
  code: "state",
  message: /errors#physics-sea/,
};

function grid(depth = Infinity, nf = 34, nd = 24) {
  const frequencies = Float64Array.from(
      { length: nf },
      (_, i) => 0.04 * (1 / 0.04) ** (i / (nf - 1)),
    ),
    directions = Float64Array.from(
      { length: nd },
      (_, j) => (2 * Math.PI * j) / nd,
    );
  return {
    frequencies,
    directions,
    energy: new Float64Array(nf * nd),
    depth,
    density: 1025,
  };
}

// Double-double arithmetic (T. J. Dekker, "A floating-point technique for extending the available precision", Numer.
// Math. 18, 1971): a value is hi + lo with |lo| at most half an ulp of hi.
const SPLIT = 134217729;
function twoProduct(a, b) {
  const p = a * b,
    ca = SPLIT * a,
    ah = ca - (ca - a),
    al = a - ah,
    cb = SPLIT * b,
    bh = cb - (cb - b),
    bl = b - bh;
  return [p, ah * bh - p + ah * bl + al * bh + al * bl];
}
function twoSum(a, b) {
  const s = a + b,
    v = s - a;
  return [s, a - (s - v) + (b - v)];
}
function add([ah, al], [bh, bl]) {
  const [s, e] = twoSum(ah, bh),
    [hi, lo] = twoSum(s, e + al + bl);
  return [hi, lo];
}
const TWO_PI_DD = [6.283185307179586, 2.4492935982947064e-16];
/** cos of the exact phase kx x + kz z - omega t + phi, the phase reduced in double-double. */
function referenceCos(kx, kz, omega, phi, x, z, t) {
  let th = add(
    add(twoProduct(kx, x), twoProduct(kz, z)),
    add(twoProduct(-omega, t), [phi, 0]),
  );
  const m = Math.floor(th[0] / TWO_PI_DD[0]);
  th = add(th, add(twoProduct(-m, TWO_PI_DD[0]), [-m * TWO_PI_DD[1], 0]));
  return Math.cos(th[0] + th[1]);
}
/** The sea's height at (x, z, t) from its own waves, and the bound the sum carries (see the header). */
function reference(sea, x, z, t) {
  let h = 0,
    bound = 0,
    amps = 0;
  for (let n = 0; n < sea.waveCount; n++) {
    const a = sea["amp"][n],
      kx = sea["kx"][n],
      kz = sea["kz"][n],
      om = sea["omega"][n],
      phi = sea["phase"][n];
    h += a * referenceCos(kx, kz, om, phi, x, z, t);
    bound +=
      a *
      (6 *
        U *
        (Math.abs(kx * x) +
          Math.abs(kz * z) +
          Math.abs(om * t) +
          Math.abs(phi)) +
        1e-14);
    amps += a;
  }
  return { h, bound: bound + 2 * sea.waveCount * U * amps };
}

test("far times and places: the height is finite and within the derived bound of the exact phase (KB-SEA-EXTREMES1)", () => {
  // Before the fix the pinned cos was handed the raw phase and answered NaN past 2^20 rad: this sea went NaN 47 hours
  // in, or 300 km from its cell.
  for (const depth of [Infinity, 12]) {
    const sea = new SpectralSea({
      waves: jonswap({ height: 3, period: 9, direction: 0.4 }, grid(depth), G),
    });
    assert.ok(sea.waveCount > 100);
    for (const [x, z, t] of [
      [3, -7, 0.5],
      [0, 0, 1.7e5],
      [0, 0, 1e7],
      [3e5, 0, 0],
      [-2e7, 4e6, 3.3e8],
      [1e9, -1e9, 1e10],
      [-1e9, 1e9, -1e10],
    ]) {
      const got = sea.sample(x, z, t),
        { h, bound } = reference(sea, x, z, t);
      for (const v of [
        got.height,
        ...got.normal,
        ...got.velocity,
        sea.pressure(x, -1, z, t),
      ])
        assert.ok(Number.isFinite(v), `depth ${depth} at (${x}, ${z}, ${t})`);
      for (const v of sea.water.sample(x, -2, z, t).velocity)
        assert.ok(Number.isFinite(v));
      assert.ok(
        Math.abs(got.height - h) <= bound,
        `${got.height} vs ${h}, bound ${bound}`,
      );
      assert.equal(sea.elevation(x, z, t), got.height);
    }
  }
});

test("the documented range of seas gives finite answers everywhere, and the waves hold the spectrum energy", () => {
  // Heights from none to 30 m, peak periods 1 to 30 s, water from 1 mm to deep, at the far ends of time and place.
  for (const height of [0, 1e-6, 1, 10, 30])
    for (const period of [1, 4, 9, 20, 30])
      for (const depth of [1e-3, 0.5, 10, 200, Infinity]) {
        const s = jonswap({ height, period, direction: 1 }, grid(depth), G),
          sea = new SpectralSea({ waves: s, seed: 7 });
        // The synthesis keeps the spectrum's variance: sum a^2 / 2 = sum E df dtheta (m0), to the rounding of the sums.
        let m0 = 0,
          variance = 0;
        for (let i = 0; i < 34; i++) {
          const df = bandWidth(s.frequencies, i);
          for (let j = 0; j < 24; j++)
            m0 += s.energy[i * 24 + j] * df * ((2 * Math.PI) / 24);
        }
        for (let n = 0; n < sea.waveCount; n++)
          variance += sea["amp"][n] ** 2 / 2;
        assert.ok(
          Math.abs(variance - m0) <= 1e-12 * m0,
          `H ${height} T ${period} D ${depth}: ${variance} vs ${m0}`,
        );
        for (const [x, z, t] of [
          [0, 0, 0],
          [1e8, -3e7, 1e9],
        ]) {
          const top = sea.sample(x, z, t);
          for (const v of [top.height, ...top.normal, ...top.velocity])
            assert.ok(Number.isFinite(v));
          const y = depth < Infinity ? -depth / 2 : -100;
          for (const v of sea.water.sample(x, y, z, t).velocity)
            assert.ok(Number.isFinite(v));
          assert.ok(Number.isFinite(sea.pressure(x, y, z, t)));
        }
      }
});

test("very shallow water keeps its digits: the dispersion relation, the group velocity and the orbital velocity", () => {
  // 1 - e^(-2 k D) cancelled in the old tanh, sinh and coth: the wavenumber lost digits as k D fell (5e-10 of k at 1 um),
  // and the group velocity divided 0 by 0 near k D = 1e-17.
  for (const depth of [1e-6, 1e-9, 1e-12, 1e-30]) {
    const f = 0.1,
      om = 2 * Math.PI * f,
      k = wavenumber(f, depth, G);
    assert.ok(
      Math.abs(G * k * Math.tanh(k * depth) - om * om) <= 1e-14 * om * om,
      `D ${depth}`,
    );
    const kd = k * depth,
      cg = groupVelocity(f, depth, G),
      exact = (0.5 * (1 + (2 * kd) / Math.sinh(2 * kd)) * om) / k;
    assert.ok(
      Math.abs(cg - exact) <= 1e-14 * exact,
      `cg ${cg} vs ${exact} at D ${depth}`,
    );
  }
  // One wave in 2 mm of water: the surface's horizontal velocity is a omega coth(k D) cos(theta), with host maths.
  const s = grid(2e-3);
  s.energy[5 * 24] = 1e-6;
  const sea = new SpectralSea({ waves: s }),
    a = sea["amp"][0],
    k = sea["k"][0],
    om = sea["omega"][0],
    phi = sea["phase"][0];
  assert.equal(sea.waveCount, 1);
  for (const t of [0.3, 7, 1e3]) {
    const c = referenceCos(k, 0, om, phi, 1.5, 0, t),
      speed = (a * om) / Math.tanh(k * 2e-3),
      got = sea.sample(1.5, 0, t).velocity[0],
      // The phase's bound (see the header) and a few ulp for coth.
      bound =
        speed *
        (6 * U * (Math.abs(k * 1.5) + Math.abs(om * t) + Math.abs(phi)) +
          1e-14);
    assert.ok(Math.abs(got - speed * c) <= bound, `${got} vs ${speed * c}`);
  }
});

test("water under 1 mm deep is flat, and below the bottom the pressure is finite and continuous", () => {
  // A wave in water under 1 mm is below McCowan's 0.78 D limit of 0.8 mm: none is synthesised, the water stays.
  for (const depth of [1e-4, 1e-15, 1e-300]) {
    const sea = new SpectralSea({
      waves: jonswap({ height: 5e-4, period: 9, direction: 0 }, grid(depth), G),
    });
    assert.equal(sea.waveCount, 0);
    assert.equal(sea.sample(1, 0, 1).height, 0);
    assert.equal(sea.density, 1025);
    assert.ok(
      Math.abs(sea.pressure(1, -depth / 2, 0, 1) - 1025 * G * (depth / 2)) <=
        1e-12 * 1025 * G * depth,
    );
  }
  // Below a 10 m bottom the waves' factor stays the bottom's: the pressure grows by rho g per metre and stays finite.
  const sea = new SpectralSea({
      waves: jonswap({ height: 2, period: 8, direction: 0 }, grid(10), G),
    }),
    atBottom = sea.pressure(4, -10, 2, 3);
  for (const y of [-10.5, -1e3, -1e8]) {
    const p = sea.pressure(4, y, 2, 3);
    assert.ok(Number.isFinite(p));
    assert.ok(
      Math.abs(p - atBottom - 1025 * G * (-10 - y)) <= 1e-9 * Math.abs(p),
    );
  }
});

test("places, times and energies out of range are refused with a coded error naming the fix", () => {
  const sea = new SpectralSea({
    waves: jonswap({ height: 2, period: 8, direction: 0 }, grid(30), G),
  });
  for (const [x, z, t] of [
    [Number.NaN, 0, 0],
    [0, Number.POSITIVE_INFINITY, 0],
    [0, 0, Number.NaN],
    [1.01e9, 0, 0],
    [0, 0, -1.01e10],
  ]) {
    assert.throws(() => sea.sample(x, z, t), coded);
    assert.throws(() => sea.elevation(x, z, t), coded);
    assert.throws(() => sea.pressure(x, -1, z, t), coded);
    assert.throws(() => sea.water.sample(x, -1, z, t), coded);
  }
  assert.throws(() => sea.pressure(0, Number.NaN, 0, 0), coded);
  assert.throws(
    () => sea.waveComponents(2e10, new Float32Array(4 * sea.waveCount)),
    coded,
  );
  // An energy whose wave would have no finite height (2 E df dtheta overflows) is refused, and the sea is left as it was.
  const s = jonswap({ height: 2, period: 8, direction: 0 }, grid(30), G),
    mine = new SpectralSea({ waves: s }),
    before = mine.sample(5, 5, 5).height;
  s.energy[200] = 1e308;
  assert.throws(() => mine.refresh(), coded);
  assert.throws(() => new SpectralSea({ waves: s }), coded);
  assert.equal(mine.sample(5, 5, 5).height, before);
});
