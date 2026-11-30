// The flame volume's field on the CPU (KB-VFX-FLAMELOOK1), through the twin of the shader's `zone()` in
// flame-zone-twin.js: the skin an optically thick flame shows spans a spread of temperatures like a measured front's,
// its foot is ragged, and the twin still matches what the shader writes. The real-GPU half is flame-check's skin step.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  flowFrame,
  surfaceFlame,
  skinSamples,
  rampKelvin,
  zone,
  FOOT_DEPTH,
} from "./flame-zone-twin.js";

const source = readFileSync(
  new URL("../src/flame.ts", import.meta.url),
  "utf8",
);
const AIR = 300;
// Riggan et al. (2004): over 90% of the radiant energy at 830 to 1,440 K, an excess over the air of 2.15 to 1.
const MEASURED_RATIO = (1440 - AIR) / (830 - AIR);

/** The 5th to 95th percentile excess-temperature ratio of what the continuous zone (under 0.4 L) shows. */
function skinRatio(overrides) {
  const ks = [];
  for (const time of [0, 0.7, 1.9, 3.3])
    for (const seed of [0, 0.37])
      for (const s of skinSamples(
        { ...surfaceFlame({ time, seed }), ...overrides },
        { n: 24 },
      ))
        if (s.h < 0.4) ks.push(rampKelvin(s.seen));
  ks.sort((a, b) => a - b);
  const at = (p) => ks[Math.floor(p * (ks.length - 1))];
  return {
    ratio: (at(0.95) - AIR) / (at(0.05) - AIR),
    count: ks.length,
    low: at(0.05),
    high: at(0.95),
  };
}

test("the shader still writes the expressions the twin mirrors", () => {
  for (const expression of [
    "let skin=0.57*vnoise3(p+vec3f(41.3,5.9,23.7))+0.29*vnoise3(p*2.03+vec3f(8.1,29.3,3.3))+0.14*vnoise3(p*4.07+vec3f(19.9,13.1,37.7));",
    "let heat=clamp(2.0*v+0.55-${HEAT_FALL}*(1.0-mccaffrey(h))+${SKIN_SPREAD}*mccaffrey(h)*(smoothstep(0.3,0.7,skin)-0.5)*2.0,0.0,1.0);",
    // The twin's time is the pixel's (`now`: the clock, spread over the shutter slice, KB-VFX-FLAMESMEAR1).
    "let drift=0.5*u.turn.z*now+4.1*u.look.w;",
    "let lam=0.43*L+0.16;let gx=0.5+0.5*cos(6.2832*(q.x/lam+0.5*vnoise3(vec3f(q.x/lam*0.5+11.3,drift,27.9))));let gz=0.5+0.5*cos(6.2832*(q.z/lam+0.5*vnoise3(vec3f(q.z/lam*0.5+11.3,drift,61.7))));",
    "let e=vec2f(u.shape.x,u.shape.y)-abs(q.xz);",
    "let trough=max(mix(smoothstep(0.4,0.8,u.shape.y/u.shape.x)*(2.0*gz-1.0),smoothstep(0.4,0.8,u.shape.x/u.shape.y)*(2.0*gx-1.0),smoothstep(-0.15*lam,0.15*lam,e.x-e.y)),0.0)*(1.0-smoothstep(0.4,0.8,min(u.shape.x,u.shape.y)/max(u.shape.x,u.shape.y))*smoothstep(${FOOT_DEPTH[0]}*lam,${FOOT_DEPTH[1]}*lam,min(e.x,e.y)));",
    `const FOOT_DEPTH = [${FOOT_DEPTH.map((x) => x.toFixed(1)).join(", ")}];`,
    // footDepths adds up opacity as the march does.
    "let a=1.0-exp(-z.x*(0.2+0.8*z.y)*k*dt);",
    "let density=smoothstep(0.0,0.03,v)*smoothstep(0.0,0.08,h+0.3*(n-0.5)-${FOOT_LIFT}*trough);",
    "let l=vec3f(u.shape.z,1.0,u.shape.w);let a=normalize(l);let b1=normalize(vec3f(1.0,-u.shape.z,0.0));let b2=cross(b1,a);",
    "let w=vec3f(q.x+u.shape.z*q.y,q.y,q.z+u.shape.w*q.y);",
    "return vec3f(dot(w,b1),dot(w,a)-length(l)*rise,dot(w,b2));",
    "let f=flowFrame(q,rise);",
    "let warp=vec3f(vnoise3(vec3f(f.x/s,f.y/(2.2*s),f.z/s)+vec3f(31.7,0.0,7.3)),0.0,vnoise3(vec3f(f.x/s,f.y/(2.2*s),f.z/s)+vec3f(2.9,0.0,43.1)))-vec3f(0.5,0.0,0.5);",
    "let p=vec3f(f.x/s+1.4*warp.x,f.y/(2.6*s),f.z/s+1.4*warp.z);",
    "var v=inner+amp*(n-0.5)*2.0-0.55*smoothstep(0.45,1.55,h)+0.25;",
  ])
    assert.ok(source.includes(expression), `flame.ts writes ${expression}`);
  assert.match(source, /const SKIN_SPREAD = 1\.0;/);
  assert.match(source, /const FOOT_LIFT = 0\.25;/);
  assert.match(source, /const HEAT_FALL = 1\.56;/);
});

test("an optically thick flame shows a spread of temperatures like a measured front (KB-VFX-FLAMELOOK1)", () => {
  const before = skinRatio({ skinSpread: 0 }),
    after = skinRatio({});
  assert.ok(
    after.count > 600,
    `the continuous zone has skin to measure: ${after.count}`,
  );
  // Without the skin noise every visible point of the continuous zone reads nearly one temperature (ratio 1.2).
  assert.ok(
    before.ratio < 1.3,
    `the old field's skin was one temperature: ${JSON.stringify(before)}`,
  );
  assert.ok(
    after.ratio >= 0.85 * MEASURED_RATIO,
    `the skin's excess temperature spans near the measured ${MEASURED_RATIO.toFixed(2)}: ${JSON.stringify(after)}`,
  );
  // The hot end still reaches the core (the brightest pixel is the core gas's colour) and the cool end stays a flame.
  assert.ok(
    after.high >= 2150 && after.low >= 1100,
    `the spread stays between a flame and its core: ${JSON.stringify(after)}`,
  );
});

/**
 * The share of columns where a ray at 0.06 flame lengths, straight through the whole flame along its z axis (`along`
 * "z") or x axis ("x"), meets no flame: the ground shows there under the flame.
 */
function open(footLift, { fp, L, along = "z", seeds = [0, 0.37] } = {}) {
  let gaps = 0,
    rays = 0;
  for (const time of [0, 0.9, 2.1, 3.4])
    for (const seed of seeds) {
      const u = { ...surfaceFlame({ time, seed, fp, L }), footLift },
        across = along === "z" ? u.sx : u.sy,
        depth = along === "z" ? u.sy : u.sx;
      for (let i = 0; i < 80; i++) {
        const a = -0.8 * across + (1.6 * across * (i + 0.5)) / 80;
        let hit = false;
        for (
          let d = depth + 0.3 * u.L;
          d > -depth - 0.3 * u.L && !hit;
          d -= 0.02 * u.L
        )
          hit =
            zone(along === "z" ? [a, 0.06 * u.L, d] : [d, 0.06 * u.L, a], u)
              .density > 0.5;
        rays++;
        if (!hit) gaps++;
      }
    }
  return gaps / rays;
}

test("a front's foot is ragged: the ground shows under troughs along the line", () => {
  const straight = open(0),
    ragged = open(0.25);
  assert.equal(
    straight,
    0,
    "the old foot was one unbroken wall along the front",
  );
  assert.ok(
    ragged >= 0.1 && ragged <= 0.5,
    `the ground shows under part of the front: ${ragged.toFixed(3)}`,
  );
});

/**
 * Per ray, how deep (m) past the flame's outer edge (the footprint and 0.12 L round it) a level ray at `h` flame lengths
 * goes before the flame's accumulated opacity reaches one half, Infinity when it passes through: the shader's
 * 1 - exp(-density (0.2 + 0.8 heat) k dt) per step, k the default FLAME_ABSORPTION 2.5 per metre. `az` is the ray's
 * azimuth from the x axis in degrees; N parallel rays span the middle 80 percent of the narrower side.
 */
function footDepths({ fp, L, az, time, seed, footGrid, footNoise, N = 60, h = 0.06 }) {
  const u = { ...surfaceFlame({ time, seed, fp, L }), footGrid, footNoise },
    a = (az * Math.PI) / 180,
    d = [Math.cos(a), Math.sin(a)],
    ox = u.sx + 0.12 * L,
    oz = u.sy + 0.12 * L,
    R = Math.hypot(ox, oz) + 0.1,
    w = Math.min(u.sx, u.sy),
    dt = 0.02 * L,
    out = [];
  for (let i = 0; i < N; i++) {
    const off = -0.8 * w + (1.6 * w * (i + 0.5)) / N;
    let trans = 1,
      entry = null,
      depth = Infinity;
    for (let t = -R; t < R; t += dt) {
      const x = -d[1] * off + d[0] * t,
        z = d[0] * off + d[1] * t;
      if (Math.abs(x) > ox || Math.abs(z) > oz) continue;
      entry ??= t;
      const f = zone([x, h * L, z], u);
      if (f.density > 0) trans *= Math.exp(-f.density * (0.2 + 0.8 * f.heat) * 2.5 * dt);
      if (trans < 0.5) {
        depth = t - entry;
        break;
      }
    }
    out.push(depth);
  }
  return out;
}

test("a burning lot's foot notches show the flame behind, square on and along a 45 degree ray (KB-VFX-FLAMELOOK1)", () => {
  // The town-street lot, 8.4 m square under a 10 m flame. The foot's troughs once came from both axes everywhere
  // (max of the x and z sets): square on, a ray passed through the whole lot under a lift; along a diagonal it met a
  // grid of lifted and unlifted posts. Each point now takes the troughs of the lot's nearest edge, fading inward, so a
  // notch at the edge shows the lot's flame behind it (the manager's ruling (b), 2026-11-30). Every ray adds up the
  // flame's opacity, as the shader does, rather than asking whether one point is dense.
  const lot = { fp: [8.4, 8.4], L: 10 },
    lam = 0.43 * lot.L + 0.16;
  const sample = (az, extra = {}) => {
    const all = [];
    for (let t = 0; t < 12; t++)
      for (let k = 0; k < 8; k++)
        all.push(...footDepths({ ...lot, az, time: t * 0.37, seed: k * 0.173, ...extra }));
    return {
      through: all.filter((x) => x === Infinity).length / all.length,
      notched: all.filter((x) => x >= 0.25 * lam).length / all.length,
    };
  };
  const grid = sample(0, { footGrid: true });
  assert.ok(grid.through > 0.3, `the grid let a square-on ray through the whole lot: ${grid.through.toFixed(2)}`);
  for (const az of [0, 90, 45]) {
    const { through, notched } = sample(az);
    assert.ok(through <= 0.08, `at ${az} degrees the flame behind a notch fills it: ${through.toFixed(3)} through`);
    assert.ok(
      notched >= 0.35,
      `at ${az} degrees the foot is notched: ${notched.toFixed(2)} of rays go a quarter wavelength in before the flame`,
    );
  }
});

test("a burning lot's foot breaks every wavelength Finney et al. measured, at every moment (KB-VFX-FLAMELOOK1)", () => {
  // Peaks and troughs along a front's base repeat at lambda = 0.43 L + 0.16 m (Finney et al. 2015, PNAS 112(32),
  // Fig. 1I, R^2 0.90). Value noise a quarter flame length across left the 8.4 m lot (L 10 m) closed at its edge over
  // most of its width at many moments: the town-street shot's flat foot in frame 0. The longest run of rays that meet
  // the flame within a quarter wavelength of its edge, at 12 times and 8 seeds, in flame lengths:
  const lot = { fp: [8.4, 8.4], L: 10 },
    lam = 0.43 * lot.L + 0.16,
    width = 1.6 * 4.2;
  const runs = (az, footNoise) => {
    const r = [];
    for (let t = 0; t < 12; t++)
      for (let k = 0; k < 8; k++) {
        const ds = footDepths({ ...lot, az, time: t * 0.37, seed: k * 0.173, footNoise });
        let run = 0,
          best = 0;
        for (const x of ds) {
          run = x < 0.25 * lam ? run + 1 : 0;
          best = Math.max(best, run);
        }
        r.push((best * width) / ds.length / lot.L);
      }
    return r.sort((a, b) => a - b);
  };
  const p90 = (r) => r[Math.floor(0.9 * (r.length - 1))];
  for (const az of [0, 90, 45]) {
    const before = runs(az, true),
      after = runs(az, false);
    assert.ok(p90(before) > 0.6, `at ${az} degrees the old foot was closed across the lot: ${p90(before).toFixed(2)} L`);
    assert.ok(
      p90(after) <= 0.35,
      `at ${az} degrees, nine moments in ten the longest closed run is under 0.35 flame lengths: ${p90(after).toFixed(2)} L`,
    );
  }
});

/** World correlation length (m, autocorrelation 0.5) of the tongue noise along the direction d through a flame leaning lx. */
function correlation(u, lx, d) {
  const step = 0.05,
    runs = [];
  for (let c = 0; c < 40; c++) {
    const y0 = 2 + (c % 5) * 0.6,
      z0 = -3 + Math.floor(c / 5) * 0.8,
      row = [];
    for (let k = -80; k < 80; k++) {
      const W = [lx * y0 + d[0] * k * step, y0 + d[1] * k * step, z0];
      row.push(zone([W[0] - lx * W[1], W[1], W[2]], u).n);
    }
    runs.push(row);
  }
  const all = runs.flat().filter((x) => x !== undefined),
    mean = all.reduce((x, y) => x + y) / all.length,
    vr = all.reduce((x, y) => x + (y - mean) ** 2, 0) / all.length;
  for (let l = 0; l < 120; l++) {
    let s = 0,
      c = 0;
    for (const r of runs)
      for (let k = 0; k + l < r.length; k++)
        if (r[k] !== undefined && r[k + l] !== undefined) {
          s += (r[k] - mean) * (r[k + l] - mean);
          c++;
        }
    if (s / c / vr < 0.5) return l * step;
  }
  return 120 * step;
}

test("a leaning flame's tongues keep their shape in the wind (KB-VFX-FLAMELOOK1)", () => {
  // The flow frame moves no distances: it only turns the leaning flame's world (before the yaw) onto its axis.
  const lean = [2.5, -0.8],
    world = (q) => [q[0] + lean[0] * q[1], q[1], q[2] + lean[1] * q[1]],
    pts = [
      [0.3, 2, -1.1],
      [-2, 5.5, 0.7],
      [1.4, 0.2, 3],
    ];
  for (const p of pts)
    for (const r of pts) {
      const wp = world(p),
        wr = world(r),
        fp = flowFrame(p, lean, 0),
        fr = flowFrame(r, lean, 0);
      assert.ok(
        Math.abs(
          Math.hypot(wp[0] - wr[0], wp[1] - wr[1], wp[2] - wr[2]) -
            Math.hypot(fp[0] - fr[0], fp[1] - fr[1], fp[2] - fr[2]),
        ) < 1e-9,
      );
    }
  // Its along axis is the flame's: a point up the axis moves only along it, by the axis's length.
  const up = flowFrame([0, 1, 0], lean, 0);
  assert.ok(Math.abs(up[0]) < 1e-12 && Math.abs(up[2]) < 1e-12);
  assert.ok(Math.abs(up[1] - Math.hypot(lean[0], 1, lean[1])) < 1e-12);
  // Upright it is the local frame, so an upright flame draws as before.
  assert.deepEqual(flowFrame([0.4, 1.3, -2], [0, 0], 0.5), [0.4, 0.8, -2]);
  // The tongue noise's world correlation lengths along and across the axis: drawn in the local frame, a lean of 2.5
  // made them 6 m by 0.4 m, 15 to 1 against 1.8 upright (the town-street fronts' streaks).
  const aspect = (lx) => {
    const u = surfaceFlame({ L: 10, fp: [8.4, 8.4], lean: [lx, 0], time: 0.7 }),
      n = Math.hypot(lx, 1),
      m = Math.hypot(1, lx);
    return correlation(u, lx, [lx / n, 1 / n, 0]) / correlation(u, lx, [1 / m, -lx / m, 0]);
  };
  const upright = aspect(0);
  for (const lx of [1, 2.5]) {
    const leaning = aspect(lx);
    assert.ok(
      leaning <= 1.25 * upright && leaning >= 0.75 * upright,
      `at a lean of ${lx} the tongues are ${leaning.toFixed(2)} to 1 (upright ${upright.toFixed(2)})`,
    );
  }
});
