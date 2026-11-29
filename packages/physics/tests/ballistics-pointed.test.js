// BREAK-05: pointed shot into concrete, by the cavity-expansion law of an ogive-nosed rigid shot with its entry crater
// (M. J. Forrestal, B. S. Altman, J. D. Cargile, S. J. Hanchak, SAND92-1948C, 1992; Int. J. Impact Eng. 15(4), 1994;
// https://www.osti.gov/servlets/purl/6721599). The firings are read from the report's figures 1 to 4 (each marker's
// centre against the plot frame, 300 dpi; a reading is good to about 3 m/s and 0.3% of the axis). The concrete's S is
// fitted through two series only, the 13.5 MPa grout with psi 3 and the 96.7 MPa concrete; the other four (another
// nose, and shots of 5.9 kg, 5.9 g and 0.9 kg into 35 MPa concrete) are held out. The bar is the firings' own scatter.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CONCRETE, OAK, concrete, medium, passageTime, penetration, residualSpeed } from '../dist/ballistics.js';

// [mass kg, diameter m, crh, density kg/m^3, fc MPa, [[striking speed m/s, depth m]]], their Table 1 and figures.
const SERIES = {
  // Figure 1, Hanchak and Forrestal: 0.064 kg, 12.7 mm into 13.5 MPa grout (held in: psi 3; held out: psi 4.25).
  grout3: [
    0.0642,
    0.0127,
    3,
    1960,
    13.5,
    [
      [376.7, 0.1303],
      [592, 0.31],
      [667.4, 0.3604],
      [718.8, 0.4096],
      [937.5, 0.6381],
    ],
  ],
  grout425: [
    0.0642,
    0.0127,
    4.25,
    1960,
    13.5,
    [
      [350.6, 0.1105],
      [582, 0.31],
      [717.7, 0.4395],
      [892.7, 0.6583],
    ],
  ],
  // Figure 2, Canfield and Clator 1966, full scale: 5.9 kg, 76.2 mm into 35.1 MPa concrete (held out).
  full: [
    5.9,
    0.0762,
    1.5,
    2310,
    35.1,
    [
      [313, 0.2009],
      [318.4, 0.2299],
      [386, 0.2498],
      [455, 0.3698],
      [540.9, 0.42],
      [599.2, 0.5999],
      [613.9, 0.4999],
      [706.1, 0.6595],
      [713.3, 0.6099],
      [736.8, 0.6994],
      [768.4, 0.7395],
      [804, 0.7483],
    ],
  ],
  // Figure 3, the same at one-tenth scale: 5.9 g, 7.62 mm into 34.6 MPa concrete (held out).
  tenth: [
    0.0059,
    0.00762,
    1.5,
    2240,
    34.6,
    [
      [334.1, 0.0191],
      [343.8, 0.0206],
      [352.9, 0.0191],
      [412.7, 0.0234],
      [423.2, 0.0269],
      [551.7, 0.0455],
      [562, 0.0439],
      [586.6, 0.0486],
      [601, 0.049],
      [607, 0.05],
      [613.6, 0.0525],
      [704.4, 0.066],
      [706.9, 0.0678],
      [723.2, 0.0677],
      [753.4, 0.0678],
      [763, 0.074],
      [768, 0.074],
      [802.1, 0.0834],
      [817.2, 0.077],
      [821.2, 0.0834],
      [822.3, 0.074],
    ],
  ],
  // Figure 4, Ehrgott and Cargile: 0.904 kg, 26.9 mm into 36.2 MPa (held out) and 96.7 MPa (held in) concrete.
  c36: [
    0.904,
    0.0269,
    2,
    2370,
    36.2,
    [
      [281.1, 0.1741],
      [411.6, 0.3099],
      [432, 0.4114],
      [498.8, 0.4796],
      [566.1, 0.5246],
      [586.6, 0.7275],
      [590, 0.5129],
      [628.1, 0.6059],
      [638.8, 0.6198],
      [767.8, 0.8645],
      [794.2, 0.9561],
    ],
  ],
  c97: [
    0.906,
    0.0269,
    2,
    2340,
    96.7,
    [
      [583.4, 0.3849],
      [606.9, 0.4216],
      [620.6, 0.436],
      [746.7, 0.6282],
      [789.9, 0.6031],
    ],
  ],
};
const HELD_OUT = ['grout425', 'full', 'tenth', 'c36'];

// Their eq. 9 written out here on its own: V1 from eq. 7c, the crater of 4a, then the tunnel.
function eq9(m, d, psi, rho, fc, S, v) {
  const a = d / 2,
    n = (8 * psi - 1) / (24 * psi * psi),
    r = S * fc * 1e6,
    v1 = (m * v * v - 4 * Math.PI * a ** 3 * r) / (m + 4 * Math.PI * a ** 3 * n * rho);
  return ((2 * m) / (Math.PI * d * d * rho * n)) * Math.log(1 + (n * rho * v1) / r) + 4 * a;
}
const shotOf = ([m, d, psi]) => ({ mass: m, diameter: d, crh: psi });
const depthOf = (set, v) => penetration(concrete(set[4] * 1e6, set[3]), shotOf(set), v).depth;
const errors = (set, depth) => set[5].map(([v, p]) => depth(v) / p - 1);
const rms = (e) => Math.sqrt(e.reduce((s, x) => s + x * x, 0) / e.length);
const mean = (e) => e.reduce((s, x) => s + x, 0) / e.length;

// The scatter of one firing: shots within 15 m/s of each other, each over the law, about their group's mean.
function scatter() {
  const res = [];
  for (const set of Object.values(SERIES)) {
    const pts = [...set[5]].sort((p, q) => p[0] - q[0]);
    for (let i = 0; i < pts.length; ) {
      let j = i;
      while (j + 1 < pts.length && pts[j + 1][0] - pts[i][0] <= 15) j++;
      if (j > i) {
        const r = pts.slice(i, j + 1).map(([v, p]) => p / depthOf(set, v)),
          mu = mean(r),
          c = Math.sqrt(r.length / (r.length - 1));
        for (const q of r) res.push((q / mu - 1) * c);
      }
      i = j + 1;
    }
  }
  return { sigma: rms(res), shots: res.length };
}

test("concrete is Forrestal's eq. 9 with the fitted S, the nose's N and the crater of two calibres", () => {
  for (const set of Object.values(SERIES)) {
    const S = 82.96 * set[4] ** -0.5363;
    for (const [v] of set[5]) {
      const want = eq9(set[0], set[1], set[2], set[3], set[4], S, v);
      assert.ok(Math.abs(depthOf(set, v) / want - 1) < 1e-9, `${v} m/s: ${depthOf(set, v)} for ${want}`);
    }
  }
  assert.equal(CONCRETE.crater, 2);
  assert.equal(CONCRETE.inertia, 1150);
});

test('the S law comes from the two held-in series only', () => {
  // S of each firing by halving eq. 9 on S (their eq. 10), averaged over the series; a power of fc through the two.
  const fitS = (set) =>
    mean(
      set[5].map(([v, p]) => {
        let lo = 0.1,
          hi = 200;
        for (let i = 0; i < 100; i++) {
          const mid = (lo + hi) / 2,
            d = eq9(set[0], set[1], set[2], set[3], set[4], mid, v);
          if (!(d >= p)) hi = mid;
          else lo = mid;
        }
        return (lo + hi) / 2;
      }),
    );
  const [s1, s2] = [fitS(SERIES.grout3), fitS(SERIES.c97)],
    x = Math.log(s2 / s1) / Math.log(96.7 / 13.5),
    k = s1 / 13.5 ** x;
  assert.ok(Math.abs(x + 0.5363) < 5e-4 && Math.abs(k / 82.96 - 1) < 1e-3, `S = ${k} fc^${x}`);
});

test('held out: two noses and three scales inside the scatter of one firing, and no worse than the published S', () => {
  const { sigma, shots } = scatter();
  assert.ok(shots >= 25 && sigma > 0.07 && sigma < 0.1, `one firing scatters ${(100 * sigma).toFixed(1)}% (${shots})`);
  // Their later fit over more series, S = 82.6 fc^-0.544 (Frew, Hanchak, Green and Forrestal 1998), for comparison.
  const published = (set) => (v) => eq9(set[0], set[1], set[2], set[3], set[4], 82.6 * set[4] ** -0.544, v);
  for (const name of HELD_OUT) {
    const set = SERIES[name],
      ours = errors(set, (v) => depthOf(set, v)),
      theirs = errors(set, published(set)),
      n = ours.length;
    // Each firing's miss inside twice one firing's scatter; the series' bias inside twice its standard error.
    assert.ok(rms(ours) < 2 * sigma, `${name}: rms ${(100 * rms(ours)).toFixed(1)}%`);
    assert.ok(rms(ours) <= rms(theirs), `${name}: ${rms(ours)} against the published ${rms(theirs)}`);
    if (name !== 'tenth')
      assert.ok(Math.abs(mean(ours)) < (2 * sigma) / Math.sqrt(n), `${name}: bias ${(100 * mean(ours)).toFixed(1)}%`);
    // The one-tenth scale shots go shallower than every fit of S by fc (their own S for it is 14, not 12):
    // at the state of the art, a bias under the published law's (docs/limits.md).
    else assert.ok(mean(ours) > 0 && mean(ours) < mean(theirs) && mean(ours) < 0.12, `tenth: bias ${mean(ours)}`);
  }
});

test('depth, time and the speed left agree with the law stepped through crater and tunnel', () => {
  const target = CONCRETE,
    shot = { mass: 0.9, diameter: 0.0269, crh: 2 };
  for (const v0 of [120, 300, 800]) {
    // Stepped on its own: the crater's force rises as c z to the tunnel's at z = 2 d (c from the force's continuity).
    const k = (Math.PI * shot.diameter ** 2) / 4 / shot.mass,
      a = target.strength,
      b = (target.inertia * (8 * 2 - 1)) / (12 * 4),
      Z = 2 * shot.diameter,
      v1s = Math.max(0, (v0 * v0 - Z * k * a) / (1 + Z * k * b)),
      c = (k * (a + b * v1s)) / Z;
    const acc = (z, v) => (z < Z ? c * z : k * (a + b * v * v));
    let z = 0,
      v = v0,
      t = 0;
    const dt = 1e-7;
    const marks = [0.5 * Z, 2 * Z],
      speedAt = [];
    const f = (y, u) => [u, -acc(y, u)];
    while (v > 0) {
      // Runge-Kutta 4 on (z, v).
      const k1 = f(z, v),
        k2 = f(z + 0.5 * dt * k1[0], v + 0.5 * dt * k1[1]),
        k3 = f(z + 0.5 * dt * k2[0], v + 0.5 * dt * k2[1]),
        k4 = f(z + dt * k3[0], v + dt * k3[1]);
      const z1 = z + (dt * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0])) / 6,
        v1 = v + (dt * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1])) / 6;
      for (const m of marks) if (z < m && z1 >= m) speedAt.push([m, v + ((v1 - v) * (m - z)) / (z1 - z), t]);
      if (v1 <= 0) {
        z += (z1 - z) * (v / (v - v1));
        t += dt * (v / (v - v1));
        break;
      }
      z = z1;
      v = v1;
      t += dt;
    }
    const p = penetration(target, shot, v0);
    assert.ok(Math.abs(p.depth / z - 1) < 1e-4, `${v0} m/s: depth ${p.depth} for ${z}`);
    assert.ok(Math.abs(p.time / t - 1) < 1e-4, `${v0} m/s: time ${p.time} for ${t}`);
    for (const [m, vm, tm] of speedAt) {
      const left = residualSpeed(target, shot, v0, m);
      assert.ok(Math.abs(left - vm) < 1e-3 * v0, `${v0} m/s after ${m} m: ${left} for ${vm}`);
      assert.ok(Math.abs(passageTime(target, shot, v0, left) - tm) < 1e-4 * t + 1e-7, `${v0} m/s: time to ${m} m`);
    }
  }
  // A round nose is crh 0.5: the same as no crh, and the Metz media keep their laws.
  const ball = { mass: 5.5, diameter: 0.12 };
  assert.equal(penetration(OAK, { ...ball, crh: 0.5 }, 400).depth, penetration(OAK, ball, 400).depth);
  assert.ok(penetration(OAK, { ...ball, crh: 3 }, 400).depth > penetration(OAK, ball, 400).depth);
});

test('a nose, a concrete or a crater out of range is refused with a coded error that names the fix', () => {
  const refused = (run, text) =>
    assert.throws(
      run,
      (e) => e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ballistics'),
    );
  refused(() => penetration(CONCRETE, { mass: 1, diameter: 0.03, crh: 0.4 }, 300), '0.5 (a round nose) to 20');
  refused(() => residualSpeed(CONCRETE, { mass: 1, diameter: 0.03, crh: 21 }, 300, 0.1), '0.5 (a round nose) to 20');
  refused(() => concrete(5e6), '10 to 100 MPa');
  refused(() => concrete(35e6, 4000), '1,500 to 3,000');
  refused(() => medium('rock', 1e8, 1300, 11), '0 to 10');
});
