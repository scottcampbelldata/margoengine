// A viscoelastic ball of cells against a measured bounce (P8, SOFT-04 and SOFT-06, point 2).
//
// J. Diani, P. Gilormini and G. Agbobada (2014), "Experimental study and numerical simulation of the vertical bounce of
// a polymer ball over a wide temperature range", J. Mater. Sci. 49(5) 2154-2163 (tests/data/diani-2014-bounce.json):
// a 25 mm acrylate ball dropped at 4 m/s on granite, 20 measured restitutions from 20 to 193 C, the material's shear
// relaxation from DMA alone (a 40-term Prony series at 64 C and a WLF shift), and their Abaqus finite element model of
// the full series, which gives RMS 0.147 and worst 0.248 (72.9 C) on the 14 measured temperatures it spans.
//
// Nothing here reads a restitution to fit: per temperature the 40 terms, WLF-shifted, are reduced to at most 16 by
// non-negative least squares (Lawson and Hanson 1974) on G' - G_inf and G'' at 80 frequencies over [0.01, 100] / tc,
// with times two a decade over [max(2 dt, tc / 300), 300 tc] and one at 1e4 tc, tc Hertz's contact time at |G*|
// (iterated). The ball is 8 cells across, graded to a quarter of a cell at its foot (the bounce settles there: 88.5 C
// 0.212 against 0.210 at 14 uniform cells across), pieces of 1 microsecond of 2 passes (4 passes: 78.1 C 0.399 against
// 0.397, 88.5 C 0.212 against 0.212), its bulk elastic (B = 3.11 GPa) and held at the particles. Point 2 passes when the ball is at least as close to the measurements as their model at both RMS and
// worst point on those 14 temperatures: measured RMS 0.122 and worst 0.194 (72.9 C), all 20 RMS 0.104. Cases group the
// balls by contact time, one thread a ball, each under 5 minutes (265 to 295 s with three cases at once).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { CellMaterial, SoftBodies, SoftBodyDesc } from '../dist/soft.js';

await Physics.load();

const D = JSON.parse(readFileSync(new URL('./data/diani-2014-bounce.json', import.meta.url), 'utf8'));
const TAU = D.prony.map(([time]) => time),
  G = D.prony.map(([, modulus]) => modulus),
  GINF = D.shearModulusRelaxed,
  B = D.bulkModulus,
  RHO = D.density,
  R = D.diameter / 2,
  V0 = D.impactSpeed,
  MASS = (RHO * 4 * Math.PI * R ** 3) / 3,
  DT = 1e-6,
  SUBSTEPS = 10;
const shift = (T) => 10 ** ((-D.c1 * (T - D.tref)) / (D.c2 + T - D.tref));

/** G' - G_inf and G'' of a Prony series at angular frequency w. */
function gstar(times, moduli, w) {
  let storage = 0,
    loss = 0;
  for (let i = 0; i < times.length; i++) {
    const x = w * times[i];
    storage += (moduli[i] * x * x) / (1 + x * x);
    loss += (moduli[i] * x) / (1 + x * x);
  }
  return [storage, loss];
}

/** Hertz's impact time of the ball at shear modulus g (Johnson 1985, section 11.4). */
function hertzTime(g) {
  const e = (9 * B * g) / (3 * B + g),
    nu = (3 * B - 2 * g) / (2 * (3 * B + g)),
    star = e / (1 - nu * nu);
  return 2.868 * ((MASS * MASS) / (R * star * star * V0)) ** 0.2;
}

/** Hertz's impact time at the series' |G*| at pi over that time, as a fixed point. */
function impactTime(T) {
  const times = TAU.map((time) => time * shift(T));
  let tc = hertzTime(GINF);
  for (let k = 0; k < 60; k++) {
    const [storage, loss] = gstar(times, G, Math.PI / tc);
    tc = hertzTime(Math.hypot(GINF + storage, loss));
  }
  return tc;
}

/** Least squares on the columns `cols` of A (rows) by modified Gram-Schmidt. */
function leastSquares(A, b, cols) {
  const m = A.length,
    q = cols.map((j) => A.map((row) => row[j])),
    r = cols.map(() => new Float64Array(cols.length));
  for (let k = 0; k < cols.length; k++) {
    for (let i = 0; i < k; i++) {
      let d = 0;
      for (let s = 0; s < m; s++) d += q[i][s] * q[k][s];
      r[i][k] = d;
      for (let s = 0; s < m; s++) q[k][s] -= d * q[i][s];
    }
    let n = 0;
    for (let s = 0; s < m; s++) n += q[k][s] * q[k][s];
    r[k][k] = Math.sqrt(n);
    for (let s = 0; s < m; s++) q[k][s] /= r[k][k];
  }
  const y = q.map((column) => column.reduce((sum, value, s) => sum + value * b[s], 0)),
    z = new Float64Array(cols.length);
  for (let k = cols.length - 1; k >= 0; k--) {
    let v = y[k];
    for (let i = k + 1; i < cols.length; i++) v -= r[k][i] * z[i];
    z[k] = v / r[k][k];
  }
  return z;
}

/** Non-negative least squares, min |A x - b| with x >= 0 (Lawson and Hanson 1974, chapter 23). */
function nnls(A, b) {
  const n = A[0].length,
    x = new Float64Array(n),
    passive = [];
  const slope = () => {
    const residual = b.map((value, i) => value - A[i].reduce((sum, a, j) => sum + a * x[j], 0));
    return Array.from({ length: n }, (_, j) => residual.reduce((sum, value, i) => sum + A[i][j] * value, 0));
  };
  for (let round = 0; round < 3 * n; round++) {
    const w = slope();
    let next = -1;
    for (let j = 0; j < n; j++) if (!passive.includes(j) && w[j] > 1e-12 && (next < 0 || w[j] > w[next])) next = j;
    if (next < 0) break;
    passive.push(next);
    for (let inner = 0; inner < 3 * n; inner++) {
      const z = leastSquares(A, b, passive);
      if (z.every((value) => value > 0)) {
        passive.forEach((j, k) => (x[j] = z[k]));
        break;
      }
      let alpha = Infinity;
      passive.forEach((j, k) => {
        if (z[k] <= 0) alpha = Math.min(alpha, x[j] / (x[j] - z[k]));
      });
      passive.forEach((j, k) => (x[j] += alpha * (z[k] - x[j])));
      for (let k = passive.length - 1; k >= 0; k--)
        if (x[passive[k]] <= 1e-15) (x[passive[k]] = 0), passive.splice(k, 1);
    }
  }
  return x;
}

/** The ball's Prony terms at temperature T, from the DMA series alone. */
function terms(T) {
  const tc = impactTime(T),
    lo = Math.max(2 * DT, tc / 300),
    hi = 300 * tc,
    count = Math.ceil(2 * Math.log10(hi / lo)) + 1,
    times = [...Array.from({ length: count }, (_, k) => lo * (hi / lo) ** (k / (count - 1))), 1e4 * tc],
    shifted = TAU.map((time) => time * shift(T)),
    rows = [],
    b = [];
  for (let k = 0; k < 80; k++) {
    const w = (0.01 / tc) * 1e4 ** (k / 79),
      [storage, loss] = gstar(shifted, G, w),
      scale = Math.hypot(GINF + storage, loss),
      x = times.map((time) => w * time);
    rows.push(x.map((v) => (v * v) / (1 + v * v) / scale));
    b.push(storage / scale);
    rows.push(x.map((v) => v / (1 + v * v) / scale));
    b.push(loss / scale);
  }
  const strengths = nnls(rows, b);
  return {
    tc,
    series: times.flatMap((time, k) => (strengths[k] > 0 ? [{ strength: strengths[k] / GINF, time }] : [])),
  };
}

function sphere(r, w, h) {
  const positions = [0, r, 0],
    indices = [],
    at = (ix, iy) => (iy === 0 ? 0 : iy === h ? 1 + (h - 1) * w : 1 + (iy - 1) * w + (ix % w));
  for (let iy = 1; iy < h; iy++)
    for (let ix = 0; ix < w; ix++) {
      const phi = (2 * Math.PI * ix) / w,
        th = (Math.PI * iy) / h;
      positions.push(-r * Math.cos(phi) * Math.sin(th), r * Math.cos(th), r * Math.sin(phi) * Math.sin(th));
    }
  positions.push(0, -r, 0);
  for (let iy = 0; iy < h; iy++)
    for (let ix = 0; ix < w; ix++) {
      const [a, b, c, d] = [at(ix + 1, iy), at(ix, iy), at(ix, iy + 1), at(ix + 1, iy + 1)];
      if (iy !== 0) indices.push(a, b, d);
      if (iy !== h - 1) indices.push(b, c, d);
    }
  return { positions, indices };
}

/** The balls of these temperatures dropped together, one thread each: their restitution, the rebound speed of the
 * centre of mass over the impact speed when the ball leaves the floor, as Diani et al. read it (when the floor's
 * reaction returns to zero): every particle clear of the floor for 10 steps running, within two of Hertz's times. */
async function bounce(temps) {
  const physics = new Physics(null, { gravity: [0, 0, 0], fixedTimestep: DT * SUBSTEPS });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.05, 0],
    colliders: { shape: 'box', halfExtents: [2, 0.05, 0.1], friction: 0 },
  });
  const soft = await SoftBodies.attach(physics, { substeps: SUBSTEPS, iterations: 2, threads: temps.length });
  const nu = (3 * B - 2 * GINF) / (2 * (3 * B + GINF)),
    size = (2 * R) / 8,
    mesh = sphere(R, 192, 96);
  let end = 0;
  const bodies = temps.map((T, k) => {
    const { tc, series } = terms(T);
    end = Math.max(end, 2 * tc);
    const material = Object.assign(new CellMaterial(), {
      youngsModulus: 2 * GINF * (1 + nu),
      poissonRatio: nu,
      density: RHO,
      deformationDamping: 0,
      elasticDampingRatio: 0,
      relaxation: series,
    });
    const body = soft.create(
      SoftBodyDesc.volume(mesh, {
        tier: 'cells',
        cellSize: size,
        refine: { at: [0, -R, 0], cellSize: size / 4 },
        material,
        density: RHO,
        radius: 1e-6,
      })
        .setGravityScale(0)
        .setCanSleep(false)
        .setLinearDamping(0)
        .setTranslation([k * 0.06, R + 2e-6, 0]),
    );
    for (let i = 0; i < body.numParticles(); i++) body.setParticleVelocity(i, [0, -V0, 0]);
    return body;
  });
  const clear = bodies.map(() => 0);
  for (let time = 0; time < end && clear.some((steps) => steps < 10); time += DT * SUBSTEPS) {
    physics.step();
    bodies.forEach((body, k) => {
      const p = body.particlePositions();
      let lowest = Infinity;
      for (let i = 1; i < p.length; i += 3) lowest = Math.min(lowest, p[i]);
      clear[k] = time > 0 && lowest > 2e-6 ? clear[k] + 1 : 0;
    });
  }
  assert.ok(
    clear.every((steps) => steps >= 10),
    `every ball left the floor (${clear})`,
  );
  const out = bodies.map((body) => {
    const v = body.particleVelocities(),
      m = body.masses;
    let s = 0,
      n = 0;
    for (let i = 0; i < v.length / 3; i++) {
      s += m[i] * v[3 * i + 1];
      n += m[i];
    }
    return s / n / V0;
  });
  physics.dispose();
  return out;
}

const bounced = new Map();
const GROUPS = [
  ['the glassy side, 20 to 73 C', [20.4, 29.5, 40.6, 51.6, 62.3, 67.6, 72.9]],
  ['the glass transition, 78 to 94 C', [78.1, 84.4, 88.5, 93.6]],
  ['the rubbery side, 99 to 114 C', [98.7, 103.8, 113.9]],
  ['rubbery, 124 to 144 C', [123.9, 133.9, 143.8]],
  ['rubbery, 154 to 193 C', [153.7, 163.6, 193.4]],
];
for (const [name, temps] of GROUPS)
  test(`Diani's ball bounces: ${name}`, async (t) => {
    const e = await bounce(temps);
    t.diagnostic(temps.map((T, k) => `${T} C ${e[k].toFixed(4)}`).join(', '));
    temps.forEach((T, k) => {
      bounced.set(T, e[k]);
      assert.ok(e[k] > 0 && e[k] < 1, `${T} C: restitution ${e[k]}`);
    });
  });

test("the ball is at least as close to Diani's measurements as their finite element model", () => {
  const fe = D.finiteElement,
    at = (T) => {
      const k = fe.findIndex(([t]) => t >= T);
      const [[t0, e0], [t1, e1]] = [fe[k - 1], fe[k]];
      return e0 + ((e1 - e0) * (T - t0)) / (t1 - t0);
    };
  const rows = D.measured.filter(([T]) => T >= fe[0][0] && T <= fe[fe.length - 1][0]);
  assert.equal(rows.length, 14);
  const score = (model) => {
    const misses = rows.map(([T, e]) => Math.abs(model(T) - e));
    return { rms: Math.sqrt(misses.reduce((s, d) => s + d * d, 0) / misses.length), worst: Math.max(...misses) };
  };
  const theirs = score(at),
    ours = score((T) => bounced.get(T));
  const report = [...bounced].map(([T, e]) => `${T}:${e.toFixed(3)}`).join(' ');
  assert.ok(ours.rms <= theirs.rms, `RMS ${ours.rms.toFixed(4)} against their ${theirs.rms.toFixed(4)} (${report})`);
  assert.ok(
    ours.worst <= theirs.worst,
    `worst ${ours.worst.toFixed(4)} against their ${theirs.worst.toFixed(4)} (${report})`,
  );
});
