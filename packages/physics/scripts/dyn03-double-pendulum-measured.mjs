// Rebuild tests/data/ibm-double-pendulum-heldout.json from the measured runs (DYN-03 point 2):
// node scripts/run-with-timeout.mjs --max=5 -- node packages/physics/scripts/dyn03-double-pendulum-measured.mjs <csv folder>
//
// Data: the IBM Double Pendulum Chaotic dataset (A. Asseman, T. Kornuta and A. Ozcan, "Learning beyond simulated
// physics", NeurIPS 2018 Modeling and Decision-Making in the Spatiotemporal Domain workshop,
// https://openreview.net/forum?id=HylajWsRF7; CDLA-Sharing 1.0), 21 runs of a real double pendulum filmed by a
// high-speed camera at 400 frames a second, each frame the pixel position of the pivot (red), the elbow (green) and the
// tip (blue) markers. The original IBM Data Asset eXchange host is gone; the 21 CSV files 0.csv to 20.csv are the copy at
// github.com/erwincoumans/tiny-differentiable-simulator, data/ibm-double-pendulum/original/dpc_dataset_csv (data only).
//
// The model is the rigid compound double pendulum of Lagrange's equations (T. Shinbrot, C. Grebogi, J. Wisdom and
// J. A. Yorke, "Chaos in a double pendulum", Am. J. Phys. 60 (1992) 491, https://doi.org/10.1119/1.16860), with viscous
// friction at each joint. Its motion depends on six ratios to c = m2 l1 c2: A = (I1 + m1 c1^2 + m2 l1^2) / c,
// B = (I2 + m2 c2^2) / c, D1 = (m1 c1 + m2 l1) g / c, D2 = g / l1, the joint frictions b1 / c and b2 / c, and the camera's
// tilt phi from gravity. They are fitted on runs 0 to 10 only: a linear least-squares fit of the equations of motion to
// locally smoothed angles, then refined by shooting 0.1 s windows (RK4) to the measured angles. Runs 11 to 20 are held out.
//
// The comparison window is one Lyapunov time 1 / lambda, lambda the mean finite-time largest Lyapunov exponent of the
// fitted model over 2 s from the held-out starts: past it the camera's own scatter, grown by the chaos, swamps any model.
// The held-out windows are written with the 8 frames before each start that the state estimate needs.
import fs from 'node:fs';

const FPS = 400,
  M = 8,
  TRAIN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  HELD_OUT = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
  PER_RUN = 4;
const dir = process.argv[2];
if (!dir) throw new Error('usage: dyn03-double-pendulum-measured.mjs <folder holding 0.csv to 20.csv>');

/** The two arm angles from the image +x axis (gravity is near +x in these films), unwrapped. */
function angles(run) {
  const rows = fs
    .readFileSync(`${dir}/${run}.csv`, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(',').map(Number));
  const unwrap = (a) => {
    for (let i = 1; i < a.length; i++) a[i] -= 2 * Math.PI * Math.round((a[i] - a[i - 1]) / (2 * Math.PI));
    return a;
  };
  return [
    unwrap(rows.map(([xr, yr, xg, yg]) => Math.atan2(yg - yr, xg - xr))),
    unwrap(rows.map(([, , xg, yg, xb, yb]) => Math.atan2(yb - yg, xb - xg))),
  ];
}

/** A local cubic over 2m + 1 frames (Savitzky and Golay 1964): value, slope and curvature per frame, frame units. */
export function smooth(a, m, i) {
  let s0 = 0,
    s1 = 0,
    s2 = 0,
    s3 = 0;
  for (let x = -m; x <= m; x++) {
    const v = a[i + x];
    s0 += v;
    s1 += v * x;
    s2 += v * x * x;
    s3 += v * x * x * x;
  }
  // Normal equations of 1, x, x^2, x^3 over a symmetric window split into even and odd parts.
  let p0 = 0,
    p2 = 0,
    p4 = 0,
    p6 = 0;
  for (let x = -m; x <= m; x++) (p0 += 1), (p2 += x * x), (p4 += x ** 4), (p6 += x ** 6);
  const de = p0 * p4 - p2 * p2,
    dn = p2 * p6 - p4 * p4;
  return [(p4 * s0 - p2 * s2) / de, (p6 * s1 - p4 * s3) / dn, (2 * (p0 * s2 - p2 * s0)) / de];
}

/** The equations of motion, state [t1, t2, w1, w2] in radians and seconds. */
function deriv([A, B, D1, D2, b1, b2, phi], [t1, t2, w1, w2]) {
  const d = t1 - t2,
    co = Math.cos(d),
    si = Math.sin(d),
    wr = w2 - w1,
    f1 = Math.max(0, b1),
    f2 = Math.max(0, b2);
  const r1 = -si * w2 * w2 - D1 * Math.sin(t1 - phi) - f1 * w1 + f2 * wr,
    r2 = si * w1 * w1 - D2 * Math.sin(t2 - phi) - f2 * wr,
    det = A * B - co * co;
  return [w1, w2, (B * r1 - co * r2) / det, (A * r2 - co * r1) / det];
}
function rk4(p, s, h) {
  const k1 = deriv(p, s),
    k2 = deriv(
      p,
      s.map((v, i) => v + (h / 2) * k1[i]),
    ),
    k3 = deriv(
      p,
      s.map((v, i) => v + (h / 2) * k2[i]),
    ),
    k4 = deriv(
      p,
      s.map((v, i) => v + h * k3[i]),
    );
  return s.map((v, i) => v + (h / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
}
const state = (t1, t2, i) => {
  const a = smooth(t1, M, i),
    b = smooth(t2, M, i);
  return [a[0], b[0], a[1] * FPS, b[1] * FPS];
};

// 1. Linear least squares of the equations of motion on the training runs (unknowns A, B, D1, D2, b1, b2 and the two
// cosine parts of the tilted gravity), frame units.
const N = 8,
  AtA = Array.from({ length: N }, () => Array(N).fill(0)),
  Atb = Array(N).fill(0);
const add = (row, rhs) => {
  for (let i = 0; i < N; i++) {
    Atb[i] += row[i] * rhs;
    for (let j = 0; j < N; j++) AtA[i][j] += row[i] * row[j];
  }
};
const train = TRAIN.map(angles);
for (const [t1, t2] of train)
  for (let i = M; i < t1.length - M; i += 2) {
    const [a1, w1, al1] = smooth(t1, M, i),
      [a2, w2, al2] = smooth(t2, M, i),
      co = Math.cos(a1 - a2),
      si = Math.sin(a1 - a2),
      wr = w2 - w1;
    add([al1, 0, Math.sin(a1), 0, w1, -wr, Math.cos(a1), 0], -co * al2 - si * w2 * w2);
    add([0, al2, 0, Math.sin(a2), 0, wr, 0, Math.cos(a2)], -co * al1 + si * w1 * w1);
  }
function solve(K, y) {
  const n = y.length,
    a = K.map((r, i) => [...r, y[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(a[k][i]) > Math.abs(a[p][i])) p = k;
    [a[i], a[p]] = [a[p], a[i]];
    for (let k = 0; k < n; k++)
      if (k !== i) {
        const f = a[k][i] / a[i][i];
        for (let j = i; j <= n; j++) a[k][j] -= f * a[i][j];
      }
  }
  return a.map((r, i) => r[n] / r[i]);
}
const q = solve(AtA, Atb),
  linear = [q[0], q[1], q[2] * FPS * FPS, q[3] * FPS * FPS, q[4] * FPS, q[5] * FPS, Math.atan2(-q[6], q[2])];

// 2. Shooting refinement on 0.1 s training windows (RK4, four steps a frame), by Nelder and Mead (1965).
const LEN = 40,
  windows = [];
train.forEach(([t1, t2]) => {
  for (let i = M + 200; i + LEN < t1.length - M; i += 997)
    windows.push({ s: state(t1, t2, i), t1: t1.slice(i, i + LEN + 1), t2: t2.slice(i, i + LEN + 1) });
});
function cost(p) {
  let c = 0;
  for (const w of windows) {
    let s = w.s;
    for (let k = 1; k <= LEN; k++) {
      for (let j = 0; j < 4; j++) s = rk4(p, s, 1 / FPS / 4);
      c += (s[0] - w.t1[k]) ** 2 + (s[1] - w.t2[k]) ** 2;
    }
  }
  return c / windows.length / LEN;
}
function nelderMead(f, x0, steps) {
  const n = x0.length;
  let S = [x0, ...x0.map((_, i) => x0.map((v, j) => (j === i ? v + Math.max(Math.abs(v) * 0.05, 0.005) : v)))].map(
    (x) => ({ x, f: f(x) }),
  );
  for (let it = 0; it < steps; it++) {
    S.sort((a, b) => a.f - b.f);
    const c = Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += S[i].x[j] / n;
    const at = (t) => {
      const x = c.map((v, j) => v + t * (S[n].x[j] - v));
      return { x, f: f(x) };
    };
    const r = at(-1);
    if (r.f < S[0].f) {
      const e = at(-2);
      S[n] = e.f < r.f ? e : r;
    } else if (r.f < S[n - 1].f) S[n] = r;
    else {
      const k = at(r.f < S[n].f ? -0.5 : 0.5);
      if (k.f < Math.min(r.f, S[n].f)) S[n] = k;
      else
        S = S.map((s, i) =>
          i === 0 ? s : ((x) => ({ x, f: f(x) }))(s.x.map((v, j) => S[0].x[j] + 0.5 * (v - S[0].x[j]))),
        );
    }
  }
  S.sort((a, b) => a.f - b.f);
  return S[0];
}
const best = nelderMead(cost, linear, 400),
  params = best.x.map((v, i) => (i === 4 || i === 5 ? Math.max(0, v) : v));

// 3. The window: one Lyapunov time of the fitted model from the held-out starts.
const held = HELD_OUT.map(angles),
  lambdas = [];
held.forEach(([t1, t2]) => {
  for (let i = M + 200; i + 800 < t1.length; i += 1493) {
    let a = state(t1, t2, i),
      b = a.map((v, j) => v + (j === 0 ? 1e-8 : 0)),
      sum = 0;
    for (let f = 0; f < 800; f++) {
      for (let j = 0; j < 4; j++) (a = rk4(params, a, 1 / FPS / 4)), (b = rk4(params, b, 1 / FPS / 4));
      const d = b.map((v, j) => v - a[j]),
        n = Math.hypot(d[0], d[1], d[2] / 10, d[3] / 10);
      sum += Math.log(n / 1e-8);
      b = a.map((v, j) => v + (d[j] * 1e-8) / n);
    }
    lambdas.push(sum / 2);
  }
});
const lambda = lambdas.reduce((s, v) => s + v, 0) / lambdas.length,
  frames = Math.round(FPS / lambda);

// 4. The held-out windows, spread evenly through each run, as angles in 1e-5 rad.
const out = [];
held.forEach(([t1, t2], r) => {
  const span = t1.length - 2 * M - frames - 400;
  for (let k = 0; k < PER_RUN; k++) {
    const i = 200 + M + Math.round(((k + 0.5) * span) / PER_RUN);
    out.push({
      run: HELD_OUT[r],
      frame: i,
      theta1: t1.slice(i - M, i + frames + 1).map((v) => Math.round(v * 1e5)),
      theta2: t2.slice(i - M, i + frames + 1).map((v) => Math.round(v * 1e5)),
    });
  }
});
const fixture = {
  source:
    'IBM Double Pendulum Chaotic dataset (Asseman, Kornuta and Ozcan 2018, CDLA-Sharing 1.0), runs 11-20, angles of the two arms from the image +x axis in 1e-5 rad; see packages/physics/scripts/dyn03-double-pendulum-measured.mjs',
  fps: FPS,
  smoothing: M,
  train: TRAIN,
  heldOut: HELD_OUT,
  fit: {
    A: params[0],
    B: params[1],
    D1: params[2],
    D2: params[3],
    b1: params[4],
    b2: params[5],
    phi: params[6],
    rms: Math.sqrt(best.f),
  },
  lambda,
  frames,
  windows: out,
};
fs.writeFileSync(
  new URL('../tests/data/ibm-double-pendulum-heldout.json', import.meta.url),
  JSON.stringify(fixture) + '\n',
);
console.log(JSON.stringify({ linear, fit: fixture.fit, lambda, frames, windows: out.length }));
